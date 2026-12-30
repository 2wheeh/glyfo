import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chromium, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { type Chunking, Codepoints, Fallback, Font, UnicodeRange } from '../src/index.ts';
import * as SessionAccess from '../src/internal/SessionAccess.ts';
import { glyfo } from '../src/vite/index.ts';
import { createTempDirTracker, hasWoff2Magic, SYNTHETIC_WOFF2 } from './fixtures.ts';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../../..');
const pretendardPath = path.join(repoRoot, '.fixtures', 'fonts', 'PretendardVariable.ttf');
const OTS_ERROR_RE = /OTS|Failed to decode downloaded font|rejected by sanitizer|invalid sfnt/i;
const PRELOAD_WARN_RE = /preloaded using link preload|credentials mode|CORS/i;
const DEFAULT_FONTS: readonly glyfo.FontFace[] = [
  { family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' },
];

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
};

function buildSyntheticNominalAndFormat14UvsSfnt(baseSfnt: Uint8Array): Uint8Array {
  const view = new DataView(baseSfnt.buffer, baseSfnt.byteOffset, baseSfnt.byteLength);
  const numTables = view.getUint16(4, false);
  const tables: { readonly tag: string; data: Uint8Array }[] = [];
  for (let i = 0; i < numTables; i += 1) {
    const rec = 12 + i * 16;
    const tag = Buffer.from(baseSfnt.subarray(rec, rec + 4)).toString('ascii');
    const offset = view.getUint32(rec + 8, false);
    const length = view.getUint32(rec + 12, false);
    tables.push({ tag, data: baseSfnt.slice(offset, offset + length) });
  }

  // Format 12: A-B -> 1..2, 가 -> 3, nominal VS U+FE00 -> 4, 😀 -> 4; Format 14: (A, U+FE00) -> 2.
  const groups: readonly (readonly [number, number, number])[] = [
    [0x0041, 0x0042, 1],
    [0xac00, 0xac00, 3],
    [0xfe00, 0xfe00, 4],
    [0x1f600, 0x1f600, 4],
  ];
  const fmt12 = Buffer.alloc(16 + groups.length * 12);
  fmt12.writeUInt16BE(12, 0);
  fmt12.writeUInt32BE(fmt12.length, 4);
  fmt12.writeUInt32BE(groups.length, 12);
  groups.forEach(([s, e, g], i) => {
    fmt12.writeUInt32BE(s, 16 + i * 12);
    fmt12.writeUInt32BE(e, 20 + i * 12);
    fmt12.writeUInt32BE(g, 24 + i * 12);
  });

  const fmt14 = Buffer.from([
    0, 14, 0, 0, 0, 30, 0, 0, 0, 1, 0x00, 0xfe, 0x00, 0, 0, 0, 0, 0, 0, 0, 21, 0, 0, 0, 1, 0x00,
    0x00, 0x41, 0, 2,
  ]);
  const cmapHeader = Buffer.alloc(20);
  cmapHeader.writeUInt16BE(2, 2);
  cmapHeader.writeUInt16BE(4, 6);
  cmapHeader.writeUInt32BE(20, 8);
  cmapHeader.writeUInt16BE(5, 14);
  cmapHeader.writeUInt32BE(20 + fmt12.length, 16);
  const newCmap = new Uint8Array(Buffer.concat([cmapHeader, fmt12, fmt14]));

  for (const t of tables) {
    if (t.tag === 'cmap') {
      t.data = newCmap;
    }
  }
  tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const header = Buffer.alloc(12 + tables.length * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(tables.length, 4);
  let offset = header.length;
  const parts: Uint8Array[] = [header];
  tables.forEach((t, i) => {
    header.write(t.tag, 12 + i * 16, 'ascii');
    header.writeUInt32BE(offset, 20 + i * 16);
    header.writeUInt32BE(t.data.byteLength, 24 + i * 16);
    const pad = (4 - (t.data.byteLength % 4)) % 4;
    parts.push(t.data, ...(pad > 0 ? [new Uint8Array(pad)] : []));
    offset += t.data.byteLength + pad;
  });
  return new Uint8Array(Buffer.concat(parts));
}

interface ViteServerLike {
  listen(): Promise<void>;
  close(): Promise<void>;
  resolvedUrls: { local: string[]; network: string[] } | null;
  transformRequest(url: string, options?: { ssr?: boolean }): Promise<{ code: string } | null>;
  ssrLoadModule(url: string): Promise<Record<string, unknown>>;
  watcher: { emit(event: string, filePath: string): void };
}

interface ViteBuilderLike {
  environments: Record<string, { manifest?: Record<string, ManifestEntry> }>;
  build(environment: { manifest?: Record<string, ManifestEntry> }): Promise<unknown>;
  buildApp(): Promise<void>;
}

interface ViteApi {
  build(config: Record<string, unknown>): Promise<unknown>;
  createServer(config: Record<string, unknown>): Promise<ViteServerLike>;
  createBuilder(config: Record<string, unknown>): Promise<ViteBuilderLike>;
}

interface BuildSpaOptions {
  readonly fonts?: readonly glyfo.FontFace[];
  readonly extraChars?: string;
  readonly preload?: boolean;
  readonly inlineCss?: boolean;
  readonly cache?: boolean | Font.CacheOptions;
  readonly base?: string;
  readonly manifest?: boolean;
  readonly html?: Record<string, unknown>;
  readonly experimental?: Record<string, unknown>;
  readonly rollupOptions?: Record<string, unknown>;
  readonly plugins?: readonly unknown[];
}

interface StaticServerOptions {
  readonly cors?: boolean;
  readonly onRequest?: (reqUrl: string, relPath: string) => void;
  readonly holdRequest?: (relPath: string) => Promise<void> | undefined;
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

function createDeferred(): Deferred {
  let resolveFn: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve: () => resolveFn?.(),
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out after ${ms}ms waiting for ${label}`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

interface VerifyInChromeOptions {
  readonly waitForLazy?: boolean;
  readonly cdnDistDir?: string;
  readonly cdnPrefix?: string;
  readonly expectCompatMode?: string;
  readonly sampleText?: string;
}

interface ManifestEntry {
  readonly file: string;
  readonly isEntry?: boolean;
  readonly css?: readonly string[];
  readonly assets?: readonly string[];
}

function findChromeExecutable(): string {
  const candidates = [
    process.env['GLYFO_CHROME_PATH'],
    process.env['CHROME_PATH'],
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.length > 0 && existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    'No Chrome/Chromium binary found for E2E tests. Set GLYFO_CHROME_PATH or CHROME_PATH.',
  );
}

async function loadVite(
  alias: 'vite6' | 'vite7' | 'vite8',
  expectedMajor: string,
): Promise<ViteApi> {
  const rootRequire = createRequire(path.join(repoRoot, 'package.json'));
  const pkgJsonPath = rootRequire.resolve(`${alias}/package.json`);
  const pkgJson = JSON.parse(await readFile(pkgJsonPath, 'utf8')) as {
    version: string;
    module?: string;
    exports?: { '.'?: string | { import?: string | { default?: string } } };
  };
  if (!pkgJson.version.startsWith(`${expectedMajor}.`)) {
    throw new Error(`Expected ${alias} to resolve to ${expectedMajor}.x, got ${pkgJson.version}`);
  }

  const pkgDir = path.dirname(pkgJsonPath);
  const dotExport = pkgJson.exports?.['.'];
  const relEntry =
    typeof dotExport === 'string'
      ? dotExport
      : typeof dotExport?.import === 'string'
        ? dotExport.import
        : (dotExport?.import?.default ?? pkgJson.module ?? 'dist/node/index.js');

  const mod = (await import(
    /* @vite-ignore */ pathToFileURL(path.resolve(pkgDir, relEntry)).href
  )) as {
    build: ViteApi['build'];
    createServer: ViteApi['createServer'];
    createBuilder: ViteApi['createBuilder'];
  };
  return {
    build: mod.build,
    createServer: mod.createServer,
    createBuilder: mod.createBuilder,
  };
}

async function createSpaFixture(rootDir: string): Promise<void> {
  await Promise.all([
    mkdir(path.join(rootDir, 'src'), { recursive: true }),
    mkdir(path.join(rootDir, 'fonts'), { recursive: true }),
  ]);

  await Promise.all([
    writeFile(path.join(rootDir, 'fonts', 'GlyfoTest.woff2'), SYNTHETIC_WOFF2),
    writeFile(
      path.join(rootDir, 'index.html'),
      `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <title>A</title>
  </head>
  <body>
    <h1 class="title">A</h1>
    <span class="badge"></span>
    <div id="app"></div>
    <div id="lazy"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`,
    ),
    writeFile(
      path.join(rootDir, 'src', 'styles.css'),
      `.title {
  font-family: 'GlyfoTest', sans-serif;
  font-size: 24px;
}
.badge::after {
  content: 'B';
  font-family: 'GlyfoTest', sans-serif;
}
`,
    ),
    writeFile(path.join(rootDir, 'src', 'unused.ts'), `export const deadCode = '😀';\n`),
    writeFile(
      path.join(rootDir, 'src', 'LazyPanel.ts'),
      `import { formatLabel } from './main.ts';

export function mountLazy(el: HTMLElement): void {
  el.textContent = formatLabel('A');
}
`,
    ),
    writeFile(
      path.join(rootDir, 'src', 'main.ts'),
      `// Comment containing emoji that must not be extracted: 😀
import './styles.css';

export function formatLabel(prefix: string): string {
  return \`\${prefix}가\`;
}

const app = document.getElementById('app');
if (app) {
  app.textContent = formatLabel('');
}

const lazy = document.getElementById('lazy');
if (lazy) {
  void import('./LazyPanel.ts').then((mod) => {
    mod.mountLazy(lazy);
  });
}
`,
    ),
  ]);
}

async function listFilesRecursive(dir: string, baseDir = dir): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(full, baseDir)));
    } else {
      out.push(path.posix.join(...path.relative(baseDir, full).split(path.sep)));
    }
  }
  return out.sort();
}

async function startStaticServer(
  distDir: string,
  basePrefix = '/',
  options: StaticServerOptions = {},
): Promise<{ readonly origin: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? '/';
    const rawPath = rawUrl.split('?')[0] ?? '/';
    let relPath = rawPath;
    if (basePrefix !== '/' && rawPath.startsWith(basePrefix)) {
      relPath = `/${rawPath.slice(basePrefix.length)}`;
    } else if (basePrefix !== '/') {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }

    if (relPath === '/') {
      relPath = '/index.html';
    }
    const target = path.resolve(distDir, relPath.slice(1));
    if (!target.startsWith(path.resolve(distDir))) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }

    options.onRequest?.(rawUrl, relPath);

    const serve = async (): Promise<void> => {
      const hold = options.holdRequest?.(relPath);
      if (hold !== undefined) {
        await hold;
      }
      const bytes = await readFile(target);
      const ext = path.extname(target).toLowerCase();
      res.statusCode = 200;
      res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
      if (options.cors === true) {
        res.setHeader('Access-Control-Allow-Origin', '*');
      }
      res.end(bytes);
    };

    void serve().catch(() => {
      if (!res.headersSent) {
        res.statusCode = 404;
        res.end('Not found');
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });

  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      }),
  };
}

let browser: Browser;
const { makeTempDir, cleanup } = createTempDirTracker('glyfo-e2e-', { resolveRealpath: true });

beforeAll(async () => {
  browser = await chromium.launch({
    executablePath: findChromeExecutable(),
    headless: true,
    args: process.platform === 'linux' ? ['--no-sandbox', '--disable-setuid-sandbox'] : [],
  });
});

afterEach(cleanup);

afterAll(async () => {
  await browser?.close();
});

async function buildSpa(
  vite: ViteApi,
  rootDir: string,
  outDir: string,
  options: BuildSpaOptions = {},
): Promise<void> {
  const buildConfig: Record<string, unknown> = {
    outDir,
    emptyOutDir: true,
    ...(options.manifest !== undefined ? { manifest: options.manifest } : {}),
    ...(options.rollupOptions !== undefined ? { rollupOptions: options.rollupOptions } : {}),
  };
  const plugins = options.plugins ?? [
    glyfo({
      fonts: options.fonts ?? DEFAULT_FONTS,
      cache: options.cache ?? false,
      ...(options.extraChars !== undefined ? { extraChars: options.extraChars } : {}),
      ...(options.preload !== undefined ? { preload: options.preload } : {}),
      ...(options.inlineCss !== undefined ? { inlineCss: options.inlineCss } : {}),
    }),
  ];
  await vite.build({
    configFile: false,
    root: rootDir,
    logLevel: 'silent',
    ...(options.base !== undefined ? { base: options.base } : {}),
    ...(options.html !== undefined ? { html: options.html } : {}),
    ...(options.experimental !== undefined ? { experimental: options.experimental } : {}),
    build: buildConfig,
    plugins,
  });
}

async function readFontAssets(distDir: string): Promise<{
  files: string[];
  woff2Files: string[];
  woff2: string | undefined;
  fontsCss: string | undefined;
}> {
  const files = await listFilesRecursive(distDir);
  const woff2Files = files.filter((f) => f.endsWith('.woff2'));
  return {
    files,
    woff2Files,
    woff2: woff2Files[0],
    fontsCss: files.find((f) => /^assets\/fonts-.*\.css$/.test(f)),
  };
}

async function readManifestEntry(distDir: string): Promise<ManifestEntry | undefined> {
  return (await readAllManifestEntries(distDir))[0];
}

async function readAllManifestEntries(distDir: string): Promise<ManifestEntry[]> {
  const manifest = JSON.parse(
    await readFile(path.join(distDir, '.vite', 'manifest.json'), 'utf8'),
  ) as Record<string, ManifestEntry>;
  return Object.values(manifest).filter((item) => item.isEntry === true);
}

async function withDevServer(
  vite: ViteApi,
  rootDir: string,
  config: Record<string, unknown>,
  fn: (localUrl: string) => Promise<void>,
): Promise<void> {
  const server = await vite.createServer({
    configFile: false,
    root: rootDir,
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
    ...config,
  });
  await server.listen();
  try {
    const localUrl = server.resolvedUrls?.local[0];
    expect(localUrl).toBeDefined();
    await fn(localUrl as string);
  } finally {
    await server.close();
  }
}

async function verifyDistInChrome(
  distDir: string,
  fontQuery: string,
  options: VerifyInChromeOptions & { readonly basePrefix?: string } = {},
): Promise<void> {
  const basePrefix = options.basePrefix ?? '/';
  const server = await startStaticServer(distDir, basePrefix);
  try {
    const url = basePrefix === '/' ? server.origin : `${server.origin}${basePrefix}`;
    await verifyInChrome(url, fontQuery, options);
  } finally {
    await server.close();
  }
}

async function verifyInChrome(
  url: string,
  fontQuery: string,
  options: VerifyInChromeOptions = {},
): Promise<void> {
  const page = await browser.newPage();
  const failedResponses: string[] = [];
  const failedRequests: string[] = [];
  const pageErrors: string[] = [];
  const otsMessages: string[] = [];

  page.on('response', (res) => {
    if (res.status() >= 400) {
      failedResponses.push(`${res.status()} ${res.url()}`);
    }
  });
  page.on('requestfailed', (req) => {
    failedRequests.push(`${req.failure()?.errorText ?? 'unknown'} ${req.url()}`);
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('console', (msg) => {
    if ((msg.type() === 'error' || msg.type() === 'warning') && OTS_ERROR_RE.test(msg.text())) {
      otsMessages.push(`${msg.type()}: ${msg.text()}`);
    }
  });

  if (options.cdnDistDir !== undefined && options.cdnPrefix !== undefined) {
    const cdnDistDir = options.cdnDistDir;
    const cdnPrefix = options.cdnPrefix;
    await page.route(`${cdnPrefix}**`, async (route) => {
      const reqUrl = route.request().url();
      const rel = reqUrl.slice(cdnPrefix.length).split('?')[0] ?? '';
      const target = path.resolve(cdnDistDir, rel);
      try {
        const body = await readFile(target);
        const ext = path.extname(target).toLowerCase();
        await route.fulfill({
          status: 200,
          body,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
          },
        });
      } catch {
        await route.fulfill({ status: 404, body: 'Not found' });
      }
    });
  }

  try {
    await page.goto(url, { waitUntil: 'networkidle' });
    if (options.waitForLazy) {
      await page.waitForFunction(() => {
        const doc = (
          globalThis as unknown as {
            document: { getElementById(id: string): { textContent: string | null } | null };
          }
        ).document;
        return doc.getElementById('lazy')?.textContent === 'A가';
      });
    }
    const check = await page.evaluate(
      async ({ query, sampleText }): Promise<{ statuses: string[]; compatMode: string }> => {
        const doc = (
          globalThis as unknown as {
            document: {
              compatMode: string;
              fonts: { load(q: string, text?: string): Promise<Array<{ status: string }>> };
            };
          }
        ).document;
        const faces =
          sampleText === undefined
            ? await doc.fonts.load(query)
            : await doc.fonts.load(query, sampleText);
        return {
          statuses: faces.map((face) => face.status),
          compatMode: doc.compatMode,
        };
      },
      { query: fontQuery, sampleText: options.sampleText },
    );

    expect(check.statuses.length).toBeGreaterThan(0);
    expect(check.statuses.every((status) => status === 'loaded')).toBe(true);
    expect(
      options.expectCompatMode === undefined || check.compatMode === options.expectCompatMode,
    ).toBe(true);
    expect(failedResponses).toEqual([]);
    expect(failedRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(otsMessages).toEqual([]);
  } finally {
    await page.close();
  }
}

async function verifyPreloadBeforeStylesheet(options: {
  readonly pageUrl: string;
  readonly expectedFontHref: string;
  readonly fontQuery: string;
  readonly sampleText: string;
  readonly fontRequested: Deferred;
  readonly holdCss: Deferred;
  readonly onReleaseCss: () => void;
  readonly wasFontRequestedWhileCssHeld: () => boolean;
  readonly getFontRequests: () => readonly string[];
  readonly expectedFontRequestUrls: readonly string[];
}): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const failedResponses: string[] = [];
  const failedRequests: string[] = [];
  const pageErrors: string[] = [];
  const badConsole: string[] = [];
  page.on('response', (res) => {
    if (res.status() >= 400) {
      failedResponses.push(`${res.status()} ${res.url()}`);
    }
  });
  page.on('requestfailed', (req) => {
    failedRequests.push(`${req.failure()?.errorText ?? 'unknown'} ${req.url()}`);
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('console', (msg) => {
    if (
      (msg.type() === 'error' || msg.type() === 'warning') &&
      (OTS_ERROR_RE.test(msg.text()) || PRELOAD_WARN_RE.test(msg.text()))
    ) {
      badConsole.push(`${msg.type()}: ${msg.text()}`);
    }
  });

  try {
    const navPromise = page.goto(options.pageUrl, { waitUntil: 'load' });
    // Prevent unhandled rejection if waiting for the preload times out before navPromise settles.
    void navPromise.catch(() => undefined);
    try {
      await withTimeout(options.fontRequested.promise, 5000, 'preloaded .woff2 request');
    } finally {
      options.onReleaseCss();
      options.holdCss.resolve();
    }
    await navPromise;
    await page.waitForLoadState('networkidle');

    const result = await page.evaluate(
      async ({ expectedHref, fontQuery, sampleText }) => {
        const g = globalThis as unknown as {
          document: {
            querySelectorAll(sel: string): ArrayLike<{
              getAttribute(name: string): string | null;
              href: string;
            }>;
            fonts: { load(q: string, text?: string): Promise<Array<{ status: string }>> };
          };
          performance: {
            getEntriesByName(name: string, type: string): Array<{ initiatorType?: string }>;
          };
        };
        const links = Array.from(g.document.querySelectorAll('link[rel="preload"][as="font"]')).map(
          (el) => ({
            type: el.getAttribute('type'),
            crossorigin: el.getAttribute('crossorigin'),
            nonce: el.getAttribute('nonce'),
            href: el.href,
          }),
        );
        const faces = await g.document.fonts.load(fontQuery, sampleText);
        const initiators = g.performance
          .getEntriesByName(expectedHref, 'resource')
          .map((entry) => entry.initiatorType ?? '');
        return {
          links,
          statuses: faces.map((f) => f.status),
          initiators,
        };
      },
      {
        expectedHref: options.expectedFontHref,
        fontQuery: options.fontQuery,
        sampleText: options.sampleText,
      },
    );

    expect(options.wasFontRequestedWhileCssHeld()).toBe(true);
    expect(result.links).toEqual([
      {
        type: 'font/woff2',
        crossorigin: '',
        nonce: null,
        href: options.expectedFontHref,
      },
    ]);
    expect(result.statuses.length).toBeGreaterThan(0);
    expect(result.statuses.every((s) => s === 'loaded')).toBe(true);
    expect(result.initiators).toContain('link');
    expect(options.getFontRequests()).toEqual(options.expectedFontRequestUrls);
    expect(failedResponses).toEqual([]);
    expect(failedRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(badConsole).toEqual([]);
  } finally {
    await context.close();
  }
}

describe('glyfo/vite E2E', () => {
  describe.each([
    ['vite6', '6'],
    ['vite7', '7'],
    ['vite8', '8'],
  ] as const)('%s compatibility matrix', (alias, expectedMajor) => {
    it('extracts post-treeshake chars, leaves baseline JS/CSS untouched, patches manifest, and passes Chrome OTS', async () => {
      const vite = await loadVite(alias, expectedMajor);
      const rootDir = await makeTempDir();
      const cacheDir = path.join(rootDir, 'cache');
      const baselineDir = path.join(rootDir, 'dist-baseline');
      const distDir = path.join(rootDir, 'dist');
      await createSpaFixture(rootDir);

      // Baseline build without glyfo verifies zero JS/CSS mutation when plugin is enabled.
      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: {
          outDir: baselineDir,
          emptyOutDir: true,
        },
      });

      await buildSpa(vite, rootDir, distDir, {
        manifest: true,
        cache: { dir: cacheDir },
      });

      const baselineAssets = (await listFilesRecursive(baselineDir)).filter((f) =>
        f.startsWith('assets/'),
      );
      const { files, woff2: woff2File, fontsCss: fontsCssFile } = await readFontAssets(distDir);
      expect(woff2File).toBeDefined();
      expect(woff2File).toMatch(/^assets\/GlyfoTest-[0-9a-f]{8}\.woff2$/);
      expect(fontsCssFile).toBeDefined();
      expect(fontsCssFile).toMatch(/^assets\/fonts-[0-9a-f]{8}\.css$/);

      const pluginAssets = files.filter(
        (f) => f.startsWith('assets/') && f !== woff2File && f !== fontsCssFile,
      );
      expect(pluginAssets).toEqual(baselineAssets);
      for (const asset of baselineAssets) {
        expect(await readFile(path.join(distDir, asset))).toEqual(
          await readFile(path.join(baselineDir, asset)),
        );
      }

      const woff2Bytes = await readFile(path.join(distDir, woff2File as string));
      expect(hasWoff2Magic(woff2Bytes)).toBe(true);

      const session = await Font.open(woff2Bytes);
      try {
        expect(Array.from(session.mappedCodepoints())).toEqual([0x0041, 0x0042, 0xac00]);
      } finally {
        session.free();
      }

      const html = await readFile(path.join(distDir, 'index.html'), 'utf8');
      expect(html).toContain(`<link rel="stylesheet" crossorigin href="/${fontsCssFile}">`);
      expect(html).not.toContain('rel="preload"');

      const entry = await readManifestEntry(distDir);
      expect(entry).toBeDefined();
      expect(entry?.css).toContain(fontsCssFile);
      expect(entry?.assets).toContain(woff2File);
      for (const ref of [entry!.file, ...(entry?.css ?? []), ...(entry?.assets ?? [])]) {
        expect(existsSync(path.join(distDir, ref))).toBe(true);
      }

      await verifyDistInChrome(distDir, '24px "GlyfoTest"', {
        waitForLazy: true,
        expectCompatMode: 'CSS1Compat',
      });
    });

    it('preloads fonts before external CSS resolves across root, subpath, and cross-origin CDN', async () => {
      const vite = await loadVite(alias, expectedMajor);
      const rootDir = await makeTempDir();
      await createSpaFixture(rootDir);

      // 1. Root base ('/') with held fonts-*.css to prove preload breaks CSS discovery waterfall.
      const rootDist = path.join(rootDir, 'dist-root');
      await buildSpa(vite, rootDir, rootDist, {
        preload: true,
        manifest: true,
      });
      const { woff2: rootWoff2, fontsCss: rootFontsCss } = await readFontAssets(rootDist);
      expect(rootWoff2).toBeDefined();
      expect(rootFontsCss).toBeDefined();

      const rootHtml = await readFile(path.join(rootDist, 'index.html'), 'utf8');
      const expectedPreloadTag = `<link rel="preload" as="font" type="font/woff2" crossorigin href="/${rootWoff2}">`;
      const expectedSheetTag = `<link rel="stylesheet" crossorigin href="/${rootFontsCss}">`;
      expect(rootHtml).toContain(expectedPreloadTag);
      expect(rootHtml.indexOf(expectedPreloadTag)).toBeLessThan(rootHtml.indexOf(expectedSheetTag));

      const holdRootCss = createDeferred();
      const rootFontRequested = createDeferred();
      const rootFontReqs: string[] = [];
      let rootCssReleased = false;
      let rootFontWhileHeld = false;

      const rootServer = await startStaticServer(rootDist, '/', {
        onRequest(reqUrl, relPath) {
          if (relPath.endsWith('.woff2')) {
            rootFontReqs.push(reqUrl);
            if (!rootCssReleased) {
              rootFontWhileHeld = true;
            }
            rootFontRequested.resolve();
          }
        },
        holdRequest(relPath) {
          return relPath === `/${rootFontsCss}` ? holdRootCss.promise : undefined;
        },
      });
      try {
        await verifyPreloadBeforeStylesheet({
          pageUrl: rootServer.origin,
          expectedFontHref: `${rootServer.origin}/${rootWoff2}`,
          fontQuery: '24px "GlyfoTest"',
          sampleText: 'A',
          fontRequested: rootFontRequested,
          holdCss: holdRootCss,
          onReleaseCss: () => {
            rootCssReleased = true;
          },
          wasFontRequestedWhileCssHeld: () => rootFontWhileHeld,
          getFontRequests: () => rootFontReqs,
          expectedFontRequestUrls: [`/${rootWoff2}`],
        });
      } finally {
        await rootServer.close();
      }

      // 2. Subpath base ('/subpath/') with face-level preload override and held stylesheet proof.
      const subpathDist = path.join(rootDir, 'dist-subpath');
      await buildSpa(vite, rootDir, subpathDist, {
        base: '/subpath/',
        fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2', preload: true }],
      });
      const { woff2: subpathWoff2, fontsCss: subpathFontsCss } = await readFontAssets(subpathDist);
      expect(subpathWoff2).toBeDefined();
      expect(subpathFontsCss).toBeDefined();
      expect(await readFile(path.join(subpathDist, 'index.html'), 'utf8')).toContain(
        `<link rel="preload" as="font" type="font/woff2" crossorigin href="/subpath/${subpathWoff2}">`,
      );
      const holdSubpathCss = createDeferred();
      const subpathFontRequested = createDeferred();
      const subpathFontReqs: string[] = [];
      let subpathCssReleased = false;
      let subpathFontWhileHeld = false;

      const subpathServer = await startStaticServer(subpathDist, '/subpath/', {
        onRequest(reqUrl, relPath) {
          if (relPath.endsWith('.woff2')) {
            subpathFontReqs.push(reqUrl);
            if (!subpathCssReleased) {
              subpathFontWhileHeld = true;
            }
            subpathFontRequested.resolve();
          }
        },
        holdRequest(relPath) {
          return relPath === `/${subpathFontsCss}` ? holdSubpathCss.promise : undefined;
        },
      });
      try {
        await verifyPreloadBeforeStylesheet({
          pageUrl: `${subpathServer.origin}/subpath/`,
          expectedFontHref: `${subpathServer.origin}/subpath/${subpathWoff2}`,
          fontQuery: '24px "GlyfoTest"',
          sampleText: 'A',
          fontRequested: subpathFontRequested,
          holdCss: holdSubpathCss,
          onReleaseCss: () => {
            subpathCssReleased = true;
          },
          wasFontRequestedWhileCssHeld: () => subpathFontWhileHeld,
          getFontRequests: () => subpathFontReqs,
          expectedFontRequestUrls: [`/subpath/${subpathWoff2}`],
        });
      } finally {
        await subpathServer.close();
      }

      // 3. Real second-origin CORS CDN server with experimental.renderBuiltUrl + held stylesheet proof.
      const cdnDist = path.join(rootDir, 'dist-cdn');
      const holdCdnCss = createDeferred();
      const cdnFontRequested = createDeferred();
      const cdnFontReqs: string[] = [];
      let cdnCssReleased = false;
      let cdnFontWhileHeld = false;
      let cdnFontsCssPath = '';

      const cdnServer = await startStaticServer(cdnDist, '/', {
        cors: true,
        onRequest(reqUrl, relPath) {
          if (relPath.endsWith('.woff2')) {
            cdnFontReqs.push(reqUrl);
            if (!cdnCssReleased) {
              cdnFontWhileHeld = true;
            }
            cdnFontRequested.resolve();
          }
        },
        holdRequest(relPath) {
          return cdnFontsCssPath.length > 0 && relPath === `/${cdnFontsCssPath}`
            ? holdCdnCss.promise
            : undefined;
        },
      });
      const appServer = await startStaticServer(cdnDist, '/');
      try {
        await buildSpa(vite, rootDir, cdnDist, {
          preload: true,
          experimental: {
            renderBuiltUrl(filename: string) {
              return `${cdnServer.origin}/${filename}`;
            },
          },
        });
        const { woff2: cdnWoff2, fontsCss: cdnFontsCss } = await readFontAssets(cdnDist);
        expect(cdnWoff2).toBeDefined();
        expect(cdnFontsCss).toBeDefined();
        cdnFontsCssPath = cdnFontsCss as string;
        expect(await readFile(path.join(cdnDist, 'index.html'), 'utf8')).toContain(
          `<link rel="preload" as="font" type="font/woff2" crossorigin href="${cdnServer.origin}/${cdnWoff2}">`,
        );

        await verifyPreloadBeforeStylesheet({
          pageUrl: appServer.origin,
          expectedFontHref: `${cdnServer.origin}/${cdnWoff2}`,
          fontQuery: '24px "GlyfoTest"',
          sampleText: 'A',
          fontRequested: cdnFontRequested,
          holdCss: holdCdnCss,
          onReleaseCss: () => {
            cdnCssReleased = true;
          },
          wasFontRequestedWhileCssHeld: () => cdnFontWhileHeld,
          getFontRequests: () => cdnFontReqs,
          expectedFontRequestUrls: [`/${cdnWoff2}`],
        });
      } finally {
        await appServer.close();
        await cdnServer.close();
      }
    });

    it('supports inlineCss (with and without preload) across relative base and nested MPA HTML', async () => {
      const vite = await loadVite(alias, expectedMajor);
      const rootDir = await makeTempDir();
      await createSpaFixture(rootDir);

      // Add a nested MPA page where the font is declared but initially unused until JS applies it.
      await mkdir(path.join(rootDir, 'nested'), { recursive: true });
      await writeFile(
        path.join(rootDir, 'src', 'nested.ts'),
        `const el = document.getElementById('nested-title');\nif (el) { el.textContent = 'A'; }\n`,
      );
      await writeFile(
        path.join(rootDir, 'nested', 'page.html'),
        `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <title>Nested</title>
  </head>
  <body>
    <h1 id="nested-title">A</h1>
    <script type="module" src="/src/nested.ts"></script>
  </body>
</html>
`,
      );

      // 1. inlineCss: true + preload: true + base: './' + nested MPA + manifest
      const inlinePreloadDist = path.join(rootDir, 'dist-inline-preload');
      await buildSpa(vite, rootDir, inlinePreloadDist, {
        base: './',
        inlineCss: true,
        preload: true,
        manifest: true,
        rollupOptions: {
          input: {
            main: path.join(rootDir, 'index.html'),
            nested: path.join(rootDir, 'nested', 'page.html'),
          },
        },
      });

      const { woff2: mpaWoff2, fontsCss: mpaFontsCss } = await readFontAssets(inlinePreloadDist);
      expect(mpaWoff2).toBeDefined();
      expect(mpaFontsCss).toBeUndefined();

      const rootHtml = await readFile(path.join(inlinePreloadDist, 'index.html'), 'utf8');
      const nestedHtml = await readFile(
        path.join(inlinePreloadDist, 'nested', 'page.html'),
        'utf8',
      );
      expect(rootHtml).toContain(
        `<link rel="preload" as="font" type="font/woff2" crossorigin href="./${mpaWoff2}">`,
      );
      expect(rootHtml).toContain('<style data-glyfo>');
      expect(rootHtml).toContain(`url("./${mpaWoff2}")`);
      expect(rootHtml).not.toContain('data-glyfo-dev');

      expect(nestedHtml).toContain(
        `<link rel="preload" as="font" type="font/woff2" crossorigin href="../${mpaWoff2}">`,
      );
      expect(nestedHtml).toContain('<style data-glyfo>');
      expect(nestedHtml).toContain(`url("../${mpaWoff2}")`);

      const entries = await readAllManifestEntries(inlinePreloadDist);
      expect(entries.length).toBeGreaterThanOrEqual(2);
      for (const entry of entries) {
        expect(entry.assets).toContain(mpaWoff2);
        expect((entry.css ?? []).some((f) => /fonts-.*\.css$/.test(f))).toBe(false);
        for (const ref of [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])]) {
          expect(existsSync(path.join(inlinePreloadDist, ref))).toBe(true);
        }
      }

      // Verify nested page preloads before font usage and does not double-fetch once applied.
      const nestedFontReqs: string[] = [];
      const mpaServer = await startStaticServer(inlinePreloadDist, '/', {
        onRequest(reqUrl, relPath) {
          if (relPath.endsWith('.woff2')) {
            nestedFontReqs.push(reqUrl);
          }
        },
      });
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await page.goto(`${mpaServer.origin}/nested/page.html`, { waitUntil: 'networkidle' });
        expect(nestedFontReqs).toEqual([`/${mpaWoff2}`]);

        const statuses = await page.evaluate(async () => {
          const doc = (
            globalThis as unknown as {
              document: {
                getElementById(id: string): { style: { fontFamily: string } } | null;
                fonts: { load(q: string, text?: string): Promise<Array<{ status: string }>> };
              };
            }
          ).document;
          const heading = doc.getElementById('nested-title');
          if (heading) {
            heading.style.fontFamily = '"GlyfoTest", sans-serif';
          }
          const faces = await doc.fonts.load('24px "GlyfoTest"', 'A');
          return faces.map((f) => f.status);
        });
        expect(statuses.length).toBeGreaterThan(0);
        expect(statuses.every((s) => s === 'loaded')).toBe(true);
        expect(nestedFontReqs).toEqual([`/${mpaWoff2}`]);
      } finally {
        await context.close();
        await mpaServer.close();
      }

      await verifyDistInChrome(inlinePreloadDist, '24px "GlyfoTest"', {
        waitForLazy: true,
        sampleText: 'A',
      });

      // 2. inlineCss: true without preload
      const inlineOnlyDist = path.join(rootDir, 'dist-inline-only');
      await buildSpa(vite, rootDir, inlineOnlyDist, {
        inlineCss: true,
      });
      const { fontsCss: inlineOnlyCss } = await readFontAssets(inlineOnlyDist);
      expect(inlineOnlyCss).toBeUndefined();
      const inlineOnlyHtml = await readFile(path.join(inlineOnlyDist, 'index.html'), 'utf8');
      expect(inlineOnlyHtml).toContain('<style data-glyfo>');
      expect(inlineOnlyHtml).not.toContain('rel="preload"');

      await verifyDistInChrome(inlineOnlyDist, '24px "GlyfoTest"', {
        waitForLazy: true,
        sampleText: 'A',
      });
    });

    it.each([false, true])(
      'isolates client and SSR environments in createBuilder (sharedConfigBuild=%s)',
      async (sharedConfigBuild) => {
        const vite = await loadVite(alias, expectedMajor);
        const rootDir = await makeTempDir();
        const clientDist = path.join(rootDir, 'dist-client');
        const ssrDist = path.join(rootDir, 'dist-ssr');
        await createSpaFixture(rootDir);
        await writeFile(
          path.join(rootDir, 'src', 'entry-server.ts'),
          `export function render(): string { return '<div>A가</div>'; }\n`,
        );

        const builder = await vite.createBuilder({
          configFile: false,
          root: rootDir,
          logLevel: 'silent',
          builder: { sharedConfigBuild },
          environments: {
            client: {
              consumer: 'client',
              build: { outDir: clientDist, emptyOutDir: true, manifest: true },
            },
            ssr: {
              consumer: 'server',
              build: {
                outDir: ssrDist,
                emptyOutDir: true,
                ssr: true,
                rollupOptions: { input: path.join(rootDir, 'src', 'entry-server.ts') },
              },
            },
          },
          plugins: [
            glyfo({
              fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
              cache: false,
            }),
          ],
        });
        await builder.buildApp();

        const { woff2: clientWoff2, fontsCss: clientFontsCss } = await readFontAssets(clientDist);
        expect(clientWoff2).toBeDefined();
        expect(clientFontsCss).toBeDefined();

        const { woff2Files: ssrWoff2Files, fontsCss: ssrFontsCss } = await readFontAssets(ssrDist);
        expect(ssrWoff2Files).toEqual([]);
        expect(ssrFontsCss).toBeUndefined();

        const diskEntry = await readManifestEntry(clientDist);
        expect(diskEntry?.css).toContain(clientFontsCss);
        expect(diskEntry?.assets).toContain(clientWoff2);

        const memEntry = Object.values(builder.environments['client']?.manifest ?? {}).find(
          (item) => item.isEntry === true,
        );
        expect(
          expectedMajor !== '8' ||
            Boolean(
              memEntry?.css?.includes(clientFontsCss as string) &&
              memEntry?.assets?.includes(clientWoff2 as string),
            ),
        ).toBe(true);
      },
    );
  });

  it('busts only font asset hashes without mutating JS/CSS chunks and reuses disk cache', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    const cacheDir = path.join(rootDir, 'cache');
    const out1 = path.join(rootDir, 'dist-1');
    const out2 = path.join(rootDir, 'dist-2');
    const out3 = path.join(rootDir, 'dist-3');
    await createSpaFixture(rootDir);

    const runBuild = (outDir: string, extraChars: string) =>
      buildSpa(vite, rootDir, outDir, { extraChars, cache: { dir: cacheDir } });

    await runBuild(out1, '');
    const cacheEntries1 = (await readdir(cacheDir)).filter((name) => name.endsWith('.glyfo'));
    expect(cacheEntries1).toHaveLength(1);
    const cacheFile1 = path.join(cacheDir, cacheEntries1[0] as string);
    const statBefore = await stat(cacheFile1);

    await runBuild(out2, '😀');
    await runBuild(out3, '');
    const statAfter = await stat(cacheFile1);
    // Unchanged inode and mtime confirm the warm build did not rewrite the existing cache entry.
    expect(statAfter.ino).toBe(statBefore.ino);
    expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs);

    const snapshot = async (dir: string) => {
      const { files, woff2, fontsCss } = await readFontAssets(dir);
      const untouched = files.filter(
        (f) => f.startsWith('assets/') && f !== woff2 && f !== fontsCss,
      );
      const untouchedBytes = new Map<string, Buffer>();
      for (const file of untouched) {
        untouchedBytes.set(file, await readFile(path.join(dir, file)));
      }
      return { woff2: woff2 as string, fontsCss: fontsCss as string, untouched, untouchedBytes };
    };

    const s1 = await snapshot(out1);
    const s2 = await snapshot(out2);
    const s3 = await snapshot(out3);

    expect(s1.untouched).toEqual(s2.untouched);
    for (const file of s1.untouched) {
      expect(s2.untouchedBytes.get(file)).toEqual(s1.untouchedBytes.get(file));
    }
    expect(s2.woff2).not.toBe(s1.woff2);
    expect(s2.fontsCss).not.toBe(s1.fontsCss);

    const s2Session = await Font.open(await readFile(path.join(out2, s2.woff2)));
    try {
      expect(Array.from(s2Session.mappedCodepoints())).toEqual([0x0041, 0x0042, 0xac00, 0x1f600]);
    } finally {
      s2Session.free();
    }

    expect(s3.woff2).toBe(s1.woff2);
    expect(s3.fontsCss).toBe(s1.fontsCss);
    expect(await readFile(path.join(out3, s3.woff2))).toEqual(
      await readFile(path.join(out1, s1.woff2)),
    );
    expect((await readdir(cacheDir)).filter((name) => name.endsWith('.glyfo'))).toHaveLength(2);
  });

  it('supports base subpath, relative base, and experimental.renderBuiltUrl CDN builds', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    // Subpath base
    const subpathDist = path.join(rootDir, 'dist-subpath');
    await buildSpa(vite, rootDir, subpathDist, { base: '/subpath/', manifest: true });

    const { woff2: subpathWoff2, fontsCss: subpathCss } = await readFontAssets(subpathDist);
    expect(await readFile(path.join(subpathDist, 'index.html'), 'utf8')).toContain(
      `/subpath/${subpathCss}`,
    );
    expect(await readFile(path.join(subpathDist, subpathCss as string), 'utf8')).toContain(
      `url("/subpath/${subpathWoff2}")`,
    );
    const subpathEntry = await readManifestEntry(subpathDist);
    expect(subpathEntry?.css).toContain(subpathCss);
    expect(subpathEntry?.assets).toContain(subpathWoff2);

    await verifyDistInChrome(subpathDist, '24px "GlyfoTest"', {
      basePrefix: '/subpath/',
      waitForLazy: true,
    });

    // Relative base
    const relDist = path.join(rootDir, 'dist-rel');
    await buildSpa(vite, rootDir, relDist, { base: './' });
    const { woff2: relWoff2Path, fontsCss: relCss } = await readFontAssets(relDist);
    const relWoff2 = path.posix.basename(relWoff2Path as string);
    expect(await readFile(path.join(relDist, 'index.html'), 'utf8')).toContain(`./${relCss}`);
    expect(await readFile(path.join(relDist, relCss as string), 'utf8')).toContain(
      `url("./${relWoff2}")`,
    );

    // CDN renderBuiltUrl
    const cdnPrefix = 'https://cdn.example.com/static/';
    const cdnDist = path.join(rootDir, 'dist-cdn');
    await buildSpa(vite, rootDir, cdnDist, {
      manifest: true,
      experimental: {
        renderBuiltUrl(filename: string) {
          return `${cdnPrefix}${filename}`;
        },
      },
    });
    const { woff2: cdnWoff2, fontsCss: cdnCss } = await readFontAssets(cdnDist);
    expect(await readFile(path.join(cdnDist, 'index.html'), 'utf8')).toContain(
      `${cdnPrefix}${cdnCss}`,
    );
    expect(await readFile(path.join(cdnDist, cdnCss as string), 'utf8')).toContain(
      `url("${cdnPrefix}${cdnWoff2}")`,
    );
    const cdnEntry = await readManifestEntry(cdnDist);
    expect(cdnEntry?.css).toContain(cdnCss);
    expect(cdnEntry?.assets).toContain(cdnWoff2);

    await verifyDistInChrome(cdnDist, '24px "GlyfoTest"', {
      waitForLazy: true,
      cdnDistDir: cdnDist,
      cdnPrefix,
    });
  });

  it('serves raw fonts in vite dev with matching font-family declarations', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    await withDevServer(
      vite,
      rootDir,
      { base: '/subpath/', plugins: [glyfo({ fonts: DEFAULT_FONTS })] },
      async (localUrl) => {
        const htmlRes = await fetch(localUrl);
        expect(htmlRes.status).toBe(200);
        const html = await htmlRes.text();
        expect(html).toContain('<style data-glyfo-dev');

        const match = /url\("([^"]*@glyfo\/fonts\/[^"]+)"\)/.exec(html);
        expect(match?.[1]).toBeDefined();
        const fontUrl = new URL(match?.[1] as string, localUrl).href;

        const fontRes = await fetch(fontUrl);
        expect(fontRes.status).toBe(200);
        expect(fontRes.headers.get('content-type')).toBe('font/woff2');
        expect(fontRes.headers.get('cache-control')).toBe('no-store');
        expect(new Uint8Array(await fontRes.arrayBuffer())).toEqual(SYNTHETIC_WOFF2);

        await verifyInChrome(localUrl, '24px "GlyfoTest"', { waitForLazy: true });
      },
    );
  });

  it('narrows faces by unicodeRange and skips empty faces', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    const distDir = path.join(rootDir, 'dist');
    const warnings: string[] = [];
    await createSpaFixture(rootDir);

    await buildSpa(vite, rootDir, distDir, {
      rollupOptions: {
        onwarn(warning: { message: string }) {
          warnings.push(warning.message);
        },
      },
      fonts: [
        {
          family: 'ActiveRange',
          src: 'fonts/GlyfoTest.woff2',
          unicodeRange: 'U+0041-0042, U+AC00',
        },
        {
          family: 'EmptyRange',
          src: 'fonts/GlyfoTest.woff2',
          unicodeRange: 'U+1F600',
        },
      ],
    });

    const { woff2Files, fontsCss } = await readFontAssets(distDir);
    const cssText = await readFile(path.join(distDir, fontsCss as string), 'utf8');

    expect(woff2Files).toHaveLength(1);
    expect(cssText).toContain('font-family:"ActiveRange"');
    expect(cssText).toContain('unicode-range:U+0041-0042,U+AC00');
    expect(cssText).not.toContain('EmptyRange');
    expect(warnings.some((msg) => msg.includes('EmptyRange'))).toBe(true);
  });

  it('keeps empty unicodeRange distinct from omitted range for repeated sources in both orders', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    const orders = [
      [
        { family: 'Empty', src: 'fonts/GlyfoTest.woff2', unicodeRange: [] as string[] },
        { family: 'Full', src: 'fonts/GlyfoTest.woff2' },
      ],
      [
        { family: 'Full', src: 'fonts/GlyfoTest.woff2' },
        { family: 'Empty', src: 'fonts/GlyfoTest.woff2', unicodeRange: [] as string[] },
      ],
    ];

    for (const [idx, fonts] of orders.entries()) {
      const distDir = path.join(rootDir, `dist-order-${idx}`);
      await buildSpa(vite, rootDir, distDir, { fonts });
      const { woff2Files, fontsCss } = await readFontAssets(distDir);
      expect(woff2Files).toHaveLength(1);
      const cssText = await readFile(path.join(distDir, fontsCss as string), 'utf8');
      expect(cssText).toContain('font-family:"Full"');
      expect(cssText).not.toContain('Empty');
      expect(cssText).not.toContain('unicode-range');
    }

    await expect(
      buildSpa(vite, rootDir, path.join(rootDir, 'dist-invalid-range'), {
        fonts: [{ family: 'Bad', src: 'fonts/GlyfoTest.woff2', unicodeRange: '' }],
      }),
    ).rejects.toThrow(/Invalid unicodeRanges/);

    await withDevServer(
      vite,
      rootDir,
      {
        plugins: [
          glyfo({
            fonts: [{ family: 'Bad', src: 'fonts/GlyfoTest.woff2', unicodeRange: '' }],
          }),
        ],
      },
      async (localUrl) => {
        const res = await fetch(localUrl);
        expect(res.status).toBe(500);
      },
    );
  });

  it('handles omitted </head> and $& CDN URLs in Chrome standards mode', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    const distDir = path.join(rootDir, 'dist');
    const cdnPrefix = 'https://cdn.example/a$&b/';
    await createSpaFixture(rootDir);
    await writeFile(
      path.join(rootDir, 'index.html'),
      `<!DOCTYPE html><html><title>A</title><body><h1 class="title">A</h1><span class="badge"></span><div id="app"></div><div id="lazy"></div><script type="module" src="/src/main.ts"></script></body></html>`,
    );

    await buildSpa(vite, rootDir, distDir, {
      experimental: {
        renderBuiltUrl(filename: string) {
          return `${cdnPrefix}${filename}`;
        },
      },
    });

    const { fontsCss } = await readFontAssets(distDir);
    const html = await readFile(path.join(distDir, 'index.html'), 'utf8');
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('href="https://cdn.example/a$&amp;b/');
    expect(html).toContain(fontsCss);

    await verifyDistInChrome(distDir, '24px "GlyfoTest"', {
      waitForLazy: true,
      cdnDistDir: distDir,
      cdnPrefix,
      expectCompatMode: 'CSS1Compat',
    });
  });

  it('escapes </style> in dev font-family and includes face context on subset errors', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);
    await writeFile(path.join(rootDir, 'fonts', 'broken.woff2'), Buffer.from('not-a-font'));

    await withDevServer(
      vite,
      rootDir,
      {
        plugins: [
          glyfo({
            fonts: [{ family: 'Evil</style>', src: 'fonts/GlyfoTest.woff2' }],
          }),
        ],
      },
      async (localUrl) => {
        const html = await (await fetch(localUrl)).text();
        const styleMatch = /<style data-glyfo-dev[^>]*>([\s\S]*?)<\/style>/.exec(html);
        expect(styleMatch?.[1]).toBeDefined();
        const styleBody = styleMatch?.[1] as string;
        expect(styleBody).toContain('Evil');
        expect(styleBody).toContain('src: url(');
        expect(html).not.toContain('Evil</style>');
      },
    );

    await expect(
      buildSpa(vite, rootDir, path.join(rootDir, 'dist-err'), {
        fonts: [
          { family: 'Good', src: 'fonts/GlyfoTest.woff2' },
          { family: 'BrokenFace', src: 'fonts/broken.woff2' },
        ],
      }),
    ).rejects.toThrow(/BrokenFace.*broken\.woff2/);
  });

  it('preserves $& in dev without <head> and isolates reused plugin instances', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    const distDir = path.join(rootDir, 'dist-reused');
    await createSpaFixture(rootDir);

    // P2: dev injection with omitted <head> preserves '$&' verbatim, and reusing one plugin
    // instance across createServer() and build() must not leak dev styles into dist HTML.
    await writeFile(
      path.join(rootDir, 'index.html'),
      `<!DOCTYPE html><html><title>A</title><body><h1 class="title">A</h1><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>`,
    );
    const sharedPlugin = glyfo({
      fonts: [{ family: 'A$&B', src: 'fonts/GlyfoTest.woff2' }],
      cache: false,
    });

    await withDevServer(vite, rootDir, { plugins: [sharedPlugin] }, async (localUrl) => {
      const devHtml = await (await fetch(localUrl)).text();
      expect(devHtml.startsWith('<!DOCTYPE html>')).toBe(true);
      expect(devHtml).toContain('font-family: "A$&B";');
      expect(devHtml).not.toContain('A<html>B');
    });

    await buildSpa(vite, rootDir, distDir, { plugins: [sharedPlugin] });
    const builtHtml = await readFile(path.join(distDir, 'index.html'), 'utf8');
    expect(builtHtml).not.toContain('data-glyfo-dev');
    expect(builtHtml).not.toContain('/@glyfo/fonts/');
    expect(builtHtml).toContain('<link rel="stylesheet" crossorigin href="/assets/fonts-');
  });

  it.skipIf(!existsSync(pretendardPath))(
    'subsets PretendardVariable (small, 679-glyph short-loca overflow, and 2,000-glyph) and passes Chrome OTS',
    async () => {
      const vite = await loadVite('vite8', '8');
      const pretendardBytes = await readFile(pretendardPath);
      const makeHangul = (count: number): string =>
        Array.from({ length: count }, (_, i) => String.fromCodePoint(0xac00 + i)).join('');

      const cases: readonly {
        readonly name: string;
        readonly body: string;
        readonly unicodeRange?: string;
        readonly sampleText?: string;
        readonly maxBytes: number;
        readonly verifyMapped: (mapped: Uint32Array) => boolean;
      }[] = [
        {
          name: 'small',
          body: '안녕하세요 글리포',
          maxBytes: 50_000,
          verifyMapped: (mapped) => {
            const set = new Set(mapped);
            return Array.from('안녕하세요글리포').every((ch) =>
              set.has(ch.codePointAt(0) as number),
            );
          },
        },
        {
          name: 'loca-679',
          body: makeHangul(679),
          unicodeRange: UnicodeRange.hangul,
          sampleText: '가',
          maxBytes: 150_000,
          verifyMapped: (mapped) => mapped.length === 679,
        },
        {
          name: 'large-2000',
          body: makeHangul(2000),
          unicodeRange: UnicodeRange.hangul,
          sampleText: '가',
          maxBytes: 400_000,
          verifyMapped: (mapped) => mapped.length === 2000,
        },
      ];

      for (const tc of cases) {
        const rootDir = await makeTempDir();
        const distDir = path.join(rootDir, `dist-${tc.name}`);

        await Promise.all([
          mkdir(path.join(rootDir, 'src'), { recursive: true }),
          mkdir(path.join(rootDir, 'fonts'), { recursive: true }),
        ]);
        await Promise.all([
          writeFile(path.join(rootDir, 'fonts', 'PretendardVariable.ttf'), pretendardBytes),
          writeFile(
            path.join(rootDir, 'index.html'),
            `<!doctype html><html lang="ko"><head><meta charset="UTF-8" /><title>Pretendard</title></head><body><h1 class="title">${tc.body}</h1><script type="module" src="/src/main.ts"></script></body></html>`,
          ),
          writeFile(
            path.join(rootDir, 'src', 'styles.css'),
            `.title { font-family: 'Pretendard', sans-serif; font-weight: 700; font-size: 28px; }\n`,
          ),
          writeFile(path.join(rootDir, 'src', 'main.ts'), `import './styles.css';\n`),
        ]);

        await buildSpa(vite, rootDir, distDir, {
          fonts: [
            {
              family: 'Pretendard',
              src: 'fonts/PretendardVariable.ttf',
              weight: '100 900',
              ...(tc.unicodeRange !== undefined ? { unicodeRange: tc.unicodeRange } : {}),
            },
          ],
          cache: false,
        });

        const { woff2: woff2File } = await readFontAssets(distDir);
        const woff2Bytes = await readFile(path.join(distDir, woff2File as string));
        expect(hasWoff2Magic(woff2Bytes)).toBe(true);
        expect(woff2Bytes.byteLength).toBeLessThan(tc.maxBytes);

        const session = await Font.open(woff2Bytes);
        try {
          expect(tc.verifyMapped(session.mappedCodepoints())).toBe(true);
        } finally {
          session.free();
        }

        await verifyDistInChrome(
          distDir,
          '700 28px "Pretendard"',
          tc.sampleText !== undefined ? { sampleText: tc.sampleText } : {},
        );
      }
    },
  );

  it('deduplicates preloads across duplicate/empty faces in both orders without mutating asset hashes', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    const noPreloadDist = path.join(rootDir, 'dist-no-preload');
    const orderADist = path.join(rootDir, 'dist-order-a');
    const orderBDist = path.join(rootDir, 'dist-order-b');

    await buildSpa(vite, rootDir, noPreloadDist, {
      fonts: [
        { family: 'FaceOne', src: 'fonts/GlyfoTest.woff2', preload: false },
        { family: 'FaceTwo', src: 'fonts/GlyfoTest.woff2', preload: false },
      ],
    });
    await buildSpa(vite, rootDir, orderADist, {
      fonts: [
        { family: 'FaceOne', src: 'fonts/GlyfoTest.woff2', preload: false },
        { family: 'FaceTwo', src: 'fonts/GlyfoTest.woff2', preload: true },
        {
          family: 'EmptyPreload',
          src: 'fonts/GlyfoTest.woff2',
          unicodeRange: 'U+1F600',
          preload: true,
        },
      ],
    });
    await buildSpa(vite, rootDir, orderBDist, {
      fonts: [
        { family: 'FaceOne', src: 'fonts/GlyfoTest.woff2', preload: true },
        { family: 'FaceTwo', src: 'fonts/GlyfoTest.woff2', preload: false },
        {
          family: 'EmptyPreload',
          src: 'fonts/GlyfoTest.woff2',
          unicodeRange: [],
          preload: true,
        },
      ],
    });

    const baseAssets = await readFontAssets(noPreloadDist);
    const aAssets = await readFontAssets(orderADist);
    const bAssets = await readFontAssets(orderBDist);

    // Toggling preload never changes emitted .woff2 or external fonts-*.css hashes.
    expect(aAssets.woff2).toBe(baseAssets.woff2);
    expect(aAssets.fontsCss).toBe(baseAssets.fontsCss);
    expect(bAssets.woff2).toBe(baseAssets.woff2);
    expect(bAssets.fontsCss).toBe(baseAssets.fontsCss);

    for (const dir of [orderADist, orderBDist]) {
      const html = await readFile(path.join(dir, 'index.html'), 'utf8');
      const preloadMatches = html.match(/<link rel="preload" as="font"[^>]*>/g) ?? [];
      expect(preloadMatches).toHaveLength(1);
      expect(preloadMatches[0]).toContain(`href="/${baseAssets.woff2}"`);
    }
  });

  it('handles HTML-less client builds with warnings, external CSS fallback, and valid manifest', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    const runHtmlLess = async (
      name: string,
      opts: { preload?: boolean; inlineCss?: boolean },
    ): Promise<{ distDir: string; warnings: string[] }> => {
      const distDir = path.join(rootDir, `dist-${name}`);
      const warnings: string[] = [];
      await buildSpa(vite, rootDir, distDir, {
        manifest: true,
        ...opts,
        rollupOptions: {
          input: path.join(rootDir, 'src', 'main.ts'),
          onwarn(warning: { message: string }) {
            warnings.push(warning.message);
          },
        },
      });
      return { distDir, warnings };
    };

    const both = await runHtmlLess('both', { inlineCss: true, preload: true });
    expect(
      both.warnings.filter(
        (w) =>
          w.includes(
            'No HTML assets found in this client build. Emitting an external font stylesheet',
          ) && w.includes("import { preloadLinks } from 'virtual:glyfo/manifest'"),
      ),
    ).toHaveLength(1);
    const bothAssets = await readFontAssets(both.distDir);
    expect(bothAssets.woff2).toBeDefined();
    expect(bothAssets.fontsCss).toBeDefined();
    const bothEntry = await readManifestEntry(both.distDir);
    expect(bothEntry?.css).toContain(bothAssets.fontsCss);
    expect(bothEntry?.assets).toContain(bothAssets.woff2);

    const inlineOnly = await runHtmlLess('inline', { inlineCss: true });
    expect(
      inlineOnly.warnings.some((w) =>
        w.includes('inlineCss is enabled, but this client build contains no HTML assets'),
      ),
    ).toBe(true);
    expect((await readFontAssets(inlineOnly.distDir)).fontsCss).toBeDefined();

    const preloadOnly = await runHtmlLess('preload', { preload: true });
    expect(
      preloadOnly.warnings.some(
        (w) =>
          w.includes('preload is enabled, but this client build contains no HTML assets') &&
          w.includes("import { preloadLinks } from 'virtual:glyfo/manifest'"),
      ),
    ).toBe(true);
    expect((await readFontAssets(preloadOnly.distDir)).fontsCss).toBeDefined();
  });

  it('reconciles or safely skips preloads for host-sensitive renderBuiltUrl callbacks', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    // 1. Host-sensitive callback serving CSS fonts from a CDN origin reconciles preload to CDN.
    const reconciledDist = path.join(rootDir, 'dist-reconciled');
    const holdReconciledCss = createDeferred();
    const reconciledFontRequested = createDeferred();
    const cdnFontReqs: string[] = [];
    const appFontReqs: string[] = [];
    let reconciledCssReleased = false;
    let reconciledFontWhileHeld = false;
    let reconciledFontsCssPath = '';

    const cdnServer = await startStaticServer(reconciledDist, '/', {
      cors: true,
      onRequest(reqUrl, relPath) {
        if (relPath.endsWith('.woff2')) {
          cdnFontReqs.push(reqUrl);
          if (!reconciledCssReleased) {
            reconciledFontWhileHeld = true;
          }
          reconciledFontRequested.resolve();
        }
      },
    });
    const appServer = await startStaticServer(reconciledDist, '/', {
      onRequest(reqUrl, relPath) {
        if (relPath.endsWith('.woff2')) {
          appFontReqs.push(reqUrl);
        }
      },
      holdRequest(relPath) {
        return reconciledFontsCssPath.length > 0 && relPath === `/${reconciledFontsCssPath}`
          ? holdReconciledCss.promise
          : undefined;
      },
    });

    try {
      await buildSpa(vite, rootDir, reconciledDist, {
        preload: true,
        experimental: {
          renderBuiltUrl(filename: string, { hostType }: { hostType: string }) {
            if (hostType === 'css') {
              return `${cdnServer.origin}/${filename}`;
            }
            return `/${filename}`;
          },
        },
      });
      const { woff2, fontsCss } = await readFontAssets(reconciledDist);
      expect(woff2).toBeDefined();
      expect(fontsCss).toBeDefined();
      reconciledFontsCssPath = fontsCss as string;
      const html = await readFile(path.join(reconciledDist, 'index.html'), 'utf8');
      expect(html).toContain(
        `<link rel="preload" as="font" type="font/woff2" crossorigin href="${cdnServer.origin}/${woff2}">`,
      );

      await verifyPreloadBeforeStylesheet({
        pageUrl: appServer.origin,
        expectedFontHref: `${cdnServer.origin}/${woff2}`,
        fontQuery: '24px "GlyfoTest"',
        sampleText: 'A',
        fontRequested: reconciledFontRequested,
        holdCss: holdReconciledCss,
        onReleaseCss: () => {
          reconciledCssReleased = true;
        },
        wasFontRequestedWhileCssHeld: () => reconciledFontWhileHeld,
        getFontRequests: () => cdnFontReqs,
        expectedFontRequestUrls: [`/${woff2}`],
      });
      expect(appFontReqs).toEqual([]);
    } finally {
      await appServer.close();
      await cdnServer.close();
    }

    // 2. Unreconcilable relative mismatch warns once and skips preload rather than double-fetching.
    const mismatchDist = path.join(rootDir, 'dist-mismatch');
    const warnings: string[] = [];
    await buildSpa(vite, rootDir, mismatchDist, {
      base: './',
      preload: true,
      rollupOptions: {
        onwarn(warning: { message: string }) {
          warnings.push(warning.message);
        },
      },
      experimental: {
        renderBuiltUrl(filename: string, { hostType }: { hostType: string }) {
          if (hostType === 'css') {
            return `./custom/${path.posix.basename(filename)}`;
          }
          if (filename.endsWith('.css')) {
            return { relative: true };
          }
          return `/${filename}`;
        },
      },
    });
    const mismatchHtml = await readFile(path.join(mismatchDist, 'index.html'), 'utf8');
    expect(mismatchHtml).not.toContain('rel="preload"');
    expect(warnings.some((w) => w.includes('Skipping preload'))).toBe(true);
  });

  it('honors html.cspNonce on production styles/stylesheets, omits nonce on preloads, and keeps dev unchanged', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    const sharedPlugin = glyfo({
      fonts: DEFAULT_FONTS,
      preload: true,
      inlineCss: true,
      cache: false,
    });

    await withDevServer(
      vite,
      rootDir,
      {
        html: { cspNonce: '__DEV_NONCE__' },
        plugins: [sharedPlugin],
      },
      async (localUrl) => {
        const devHtml = await (await fetch(localUrl)).text();
        expect(devHtml).toContain('data-glyfo-dev');
        expect(devHtml).not.toContain('rel="preload"');
        expect(devHtml).not.toContain('<style data-glyfo>');
        // Ensure nonce is not duplicated on the dev style tag.
        const styleTagMatch = /<style\b[^>]*data-glyfo-dev[^>]*>/.exec(devHtml);
        expect(styleTagMatch?.[0]).toBeDefined();
        expect((styleTagMatch?.[0].match(/\bnonce=/g) ?? []).length).toBeLessThanOrEqual(1);
      },
    );

    // Reusing the same plugin instance for a production build emits inline CSS + preload with nonce.
    const inlineDist = path.join(rootDir, 'dist-inline-nonce');
    await buildSpa(vite, rootDir, inlineDist, {
      html: { cspNonce: '__PROD_NONCE__' },
      plugins: [sharedPlugin],
    });
    const inlineHtml = await readFile(path.join(inlineDist, 'index.html'), 'utf8');
    expect(inlineHtml).toContain('<style data-glyfo nonce="__PROD_NONCE__">');
    expect(inlineHtml).not.toContain('data-glyfo-dev');
    const inlinePreloadTag = /<link rel="preload" as="font"[^>]*>/.exec(inlineHtml)?.[0];
    expect(inlinePreloadTag).toBeDefined();
    expect(inlinePreloadTag).not.toContain('nonce=');

    // External CSS + preload with cspNonce
    const extDist = path.join(rootDir, 'dist-ext-nonce');
    await buildSpa(vite, rootDir, extDist, {
      preload: true,
      html: { cspNonce: '__PROD_NONCE__' },
    });
    const extHtml = await readFile(path.join(extDist, 'index.html'), 'utf8');
    expect(extHtml).toContain(
      '<link rel="stylesheet" crossorigin nonce="__PROD_NONCE__" href="/assets/fonts-',
    );
    const extPreloadTag = /<link rel="preload" as="font"[^>]*>/.exec(extHtml)?.[0];
    expect(extPreloadTag).toBeDefined();
    expect(extPreloadTag).not.toContain('nonce=');
  });

  it('rejects unsafe font-face descriptors in both dev and production builds', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    const badFonts: readonly glyfo.FontFace[] = [
      {
        family: 'BadWeight',
        src: 'fonts/GlyfoTest.woff2',
        weight: '400; color: red',
      },
    ];

    await expect(
      buildSpa(vite, rootDir, path.join(rootDir, 'dist-bad-desc'), {
        fonts: badFonts,
        inlineCss: true,
      }),
    ).rejects.toThrow(/Invalid font-weight descriptor.*BadWeight/);

    await withDevServer(
      vite,
      rootDir,
      { plugins: [glyfo({ fonts: badFonts })] },
      async (localUrl) => {
        const res = await fetch(localUrl);
        expect(res.status).toBe(500);
      },
    );
  });

  it('respects explicit per-face preload: false opt-out and reuses inline renderBuiltUrl per HTML asset', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    // 1. Global preload: true with two distinct surviving subsets, one explicitly opting out.
    const optOutDist = path.join(rootDir, 'dist-opt-out');
    await buildSpa(vite, rootDir, optOutDist, {
      preload: true,
      fonts: [
        { family: 'KeepPreload', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+0041' },
        {
          family: 'SkipPreload',
          src: 'fonts/GlyfoTest.woff2',
          unicodeRange: 'U+0042',
          preload: false,
        },
      ],
    });
    const { woff2Files } = await readFontAssets(optOutDist);
    expect(woff2Files).toHaveLength(2);
    const optOutHtml = await readFile(path.join(optOutDist, 'index.html'), 'utf8');
    const optOutLinks = optOutHtml.match(/<link rel="preload" as="font"[^>]*>/g) ?? [];
    expect(optOutLinks).toHaveLength(1);

    // 2. Inline MPA with counting renderBuiltUrl verifies 1 resolution per unique woff2 per HTML.
    await mkdir(path.join(rootDir, 'nested'), { recursive: true });
    await writeFile(
      path.join(rootDir, 'nested', 'page.html'),
      `<!doctype html><html><head><title>Nested</title></head><body><p>A</p><script type="module" src="/src/main.ts"></script></body></html>`,
    );
    const inlineCountDist = path.join(rootDir, 'dist-inline-count');
    const countsByHost = new Map<string, number>();
    await buildSpa(vite, rootDir, inlineCountDist, {
      inlineCss: true,
      preload: true,
      fonts: [
        { family: 'AliasOne', src: 'fonts/GlyfoTest.woff2' },
        { family: 'AliasTwo', src: 'fonts/GlyfoTest.woff2' },
      ],
      rollupOptions: {
        input: {
          main: path.join(rootDir, 'index.html'),
          nested: path.join(rootDir, 'nested', 'page.html'),
        },
      },
      experimental: {
        renderBuiltUrl(filename: string, { hostId }: { hostId: string }) {
          if (filename.endsWith('.woff2')) {
            const key = `${hostId}:${filename}`;
            const next = (countsByHost.get(key) ?? 0) + 1;
            countsByHost.set(key, next);
            return `/${filename}?call=${next}`;
          }
          return `/${filename}`;
        },
      },
    });

    expect(Array.from(countsByHost.values())).toEqual([1, 1]);
    for (const htmlFile of ['index.html', 'nested/page.html']) {
      const html = await readFile(path.join(inlineCountDist, htmlFile), 'utf8');
      expect(html).toContain('?call=1">');
      expect(html).not.toContain('?call=2');
    }

    // 3. Stateful renderBuiltUrl in external CSS mode preserves per-face resolution and skips
    // ambiguous preloads when distinct CSS URLs exist for one emitted file.
    const statefulDist = path.join(rootDir, 'dist-stateful');
    const statefulWarnings: string[] = [];
    let cssCall = 0;
    await buildSpa(vite, rootDir, statefulDist, {
      preload: true,
      fonts: [
        { family: 'AliasOne', src: 'fonts/GlyfoTest.woff2' },
        { family: 'AliasTwo', src: 'fonts/GlyfoTest.woff2' },
      ],
      rollupOptions: {
        onwarn(warning: { message: string }) {
          statefulWarnings.push(warning.message);
        },
      },
      experimental: {
        renderBuiltUrl(filename: string, { hostType }: { hostType: string }) {
          if (hostType === 'css' && filename.endsWith('.woff2')) {
            cssCall += 1;
            return `/${filename}?v=${cssCall}`;
          }
          return `/${filename}`;
        },
      },
    });
    const { fontsCss: statefulCss } = await readFontAssets(statefulDist);
    const statefulCssText = await readFile(path.join(statefulDist, statefulCss as string), 'utf8');
    expect(statefulCssText).toContain('?v=1');
    expect(statefulCssText).toContain('?v=2');
    const statefulHtml = await readFile(path.join(statefulDist, 'index.html'), 'utf8');
    expect(statefulHtml).not.toContain('rel="preload"');
    expect(statefulWarnings.some((w) => w.includes('multiple distinct CSS URLs'))).toBe(true);
  });

  it('coordinates multi-output builds without spurious fallback CSS or dropped manifest fonts', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    const runMultiOutput = async (
      name: string,
      formats: readonly ('es' | 'cjs')[],
      htmlFormat: 'es' | null,
    ): Promise<{ distDir: string; warnings: string[] }> => {
      const distDir = path.join(rootDir, `dist-multi-${name}`);
      const warnings: string[] = [];
      await buildSpa(vite, rootDir, distDir, {
        manifest: true,
        rollupOptions: {
          input: path.join(rootDir, 'src', 'main.ts'),
          output: formats.map((format) => ({
            format,
            entryFileNames: `assets/[name]-${format}.js`,
            chunkFileNames: `assets/[name]-${format}-[hash].js`,
          })),
          onwarn(warning: { message: string }) {
            warnings.push(warning.message);
          },
        },
        plugins: [
          {
            name: 'emit-single-output-html',
            generateBundle(
              this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): void },
              outputOptions: { format?: string },
            ) {
              if (htmlFormat !== null && outputOptions.format === htmlFormat) {
                this.emitFile({
                  type: 'asset',
                  fileName: 'index.html',
                  source:
                    '<!doctype html><html><head><title>😀</title></head><body><h1>A</h1></body></html>',
                });
              }
            },
          },
          glyfo({
            fonts: DEFAULT_FONTS,
            inlineCss: true,
            preload: true,
            cache: false,
          }),
        ],
      });
      return { distDir, warnings };
    };

    // Both output orders (HTML in first output and HTML in second output) inline cleanly without
    // emitting a fallback external stylesheet and retain all emitted .woff2 files in the manifest.
    for (const [name, formats] of [
      ['html-first', ['es', 'cjs'] as const],
      ['html-second', ['cjs', 'es'] as const],
    ] as const) {
      const { distDir, warnings } = await runMultiOutput(name, formats, 'es');
      const { woff2Files, fontsCss } = await readFontAssets(distDir);
      expect(fontsCss).toBeUndefined();
      expect(woff2Files.length).toBeGreaterThanOrEqual(2);
      expect(warnings.some((w) => w.includes('No HTML assets'))).toBe(false);

      const html = await readFile(path.join(distDir, 'index.html'), 'utf8');
      expect(html).toContain('<style data-glyfo>');
      const htmlFontMatch = /href="\/(assets\/GlyfoTest-[0-9a-f]{8}\.woff2)"/.exec(html);
      expect(htmlFontMatch?.[1]).toBeDefined();

      const entries = await readAllManifestEntries(distDir);
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(entry.assets).toContain(htmlFontMatch?.[1]);
        for (const wf of woff2Files) {
          expect(entry.assets).toContain(wf);
        }
        expect((entry.css ?? []).some((f) => /fonts-.*\.css$/.test(f))).toBe(false);
      }
    }

    // When neither output contains HTML, fallback emits external CSS referencing ALL outputs'
    // distinct surviving subsets and warns exactly once.
    const noHtmlDistinctDist = path.join(rootDir, 'dist-multi-no-html-distinct');
    const noHtmlWarnings: string[] = [];
    await buildSpa(vite, rootDir, noHtmlDistinctDist, {
      manifest: true,
      rollupOptions: {
        input: path.join(rootDir, 'src', 'main.ts'),
        output: [
          { format: 'es', entryFileNames: 'assets/main-es.js' },
          { format: 'cjs', entryFileNames: 'assets/main-cjs.js' },
        ],
        onwarn(warning: { message: string }) {
          noHtmlWarnings.push(warning.message);
        },
      },
      plugins: [
        {
          name: 'emit-es-only-asset',
          generateBundle(
            this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): void },
            outputOptions: { format?: string },
          ) {
            if (outputOptions.format === 'es') {
              this.emitFile({
                type: 'asset',
                fileName: 'assets/es-only.css',
                source: '.es::after { content: "😀"; }',
              });
            }
          },
        },
        glyfo({
          fonts: [
            { family: 'EmojiFace', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+1F600' },
            { family: 'LatinFace', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+0041' },
          ],
          inlineCss: true,
          preload: true,
          cache: false,
        }),
      ],
    });
    const { fontsCss: fallbackCss, woff2Files: fallbackWoff2s } =
      await readFontAssets(noHtmlDistinctDist);
    expect(fallbackCss).toBeDefined();
    expect(fallbackWoff2s).toHaveLength(2);
    expect(noHtmlWarnings.filter((w) => w.includes('No HTML assets'))).toHaveLength(1);
    const fallbackCssText = await readFile(
      path.join(noHtmlDistinctDist, fallbackCss as string),
      'utf8',
    );
    expect(fallbackCssText).toContain('font-family:"EmojiFace"');
    expect(fallbackCssText).toContain('font-family:"LatinFace"');
    for (const wf of fallbackWoff2s) {
      expect(fallbackCssText).toContain(`url("/${wf}")`);
    }
    const fallbackEntries = await readAllManifestEntries(noHtmlDistinctDist);
    for (const entry of fallbackEntries) {
      expect(entry.css).toContain(fallbackCss);
      for (const wf of fallbackWoff2s) {
        expect(entry.assets).toContain(wf);
      }
    }

    // Consecutive write: false builds on the same builder must reset per-output state cleanly
    // so an earlier HTML build never leaks hasHtml or stale fonts into a later HTML-less build.
    let emitHtmlPass = true;
    const writeFalseDist = path.join(rootDir, 'dist-write-false');
    const writeFalseWarnings: string[] = [];
    const builder = await vite.createBuilder({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      environments: {
        client: {
          consumer: 'client',
          build: {
            outDir: writeFalseDist,
            write: false,
            manifest: true,
            rollupOptions: {
              input: path.join(rootDir, 'src', 'main.ts'),
              onwarn(warning: { message: string }) {
                writeFalseWarnings.push(warning.message);
              },
            },
          },
        },
      },
      plugins: [
        {
          name: 'toggle-html-asset',
          generateBundle(this: {
            emitFile(file: { type: 'asset'; fileName: string; source: string }): void;
          }) {
            if (emitHtmlPass) {
              this.emitFile({
                type: 'asset',
                fileName: 'index.html',
                source: '<!doctype html><html><head></head><body>😀</body></html>',
              });
            }
          },
        },
        glyfo({
          fonts: DEFAULT_FONTS,
          inlineCss: true,
          preload: true,
          cache: false,
        }),
      ],
    });

    const clientEnv = builder.environments['client'];
    expect(clientEnv).toBeDefined();

    await builder.build(clientEnv!);
    const pass1Entry = Object.values(clientEnv?.manifest ?? {}).find(
      (item) => item.isEntry === true,
    );
    expect(pass1Entry?.assets?.length).toBe(1);
    const pass1Font = pass1Entry?.assets?.[0] as string;
    expect((pass1Entry?.css ?? []).some((f) => /fonts-.*\.css$/.test(f))).toBe(false);

    emitHtmlPass = false;
    await builder.build(clientEnv!);
    const pass2Entry = Object.values(clientEnv?.manifest ?? {}).find(
      (item) => item.isEntry === true,
    );
    expect(pass2Entry?.assets?.length).toBe(1);
    expect(pass2Entry?.assets?.[0]).not.toBe(pass1Font);
    expect((pass2Entry?.css ?? []).some((f) => /fonts-.*\.css$/.test(f))).toBe(true);
    expect(writeFalseWarnings.some((w) => w.includes('No HTML assets'))).toBe(true);
  });

  it('preserves declaration-order warnings and reuses a single Font.Session across multi-output builds', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    const distDir = path.join(rootDir, 'dist');

    await Promise.all([
      mkdir(path.join(rootDir, 'src'), { recursive: true }),
      mkdir(path.join(rootDir, 'fonts'), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(path.join(rootDir, 'fonts', 'GlyfoTest.woff2'), SYNTHETIC_WOFF2),
      writeFile(path.join(rootDir, 'src', 'main.ts'), `export const text = 'A가';\n`),
      writeFile(
        path.join(rootDir, 'index.html'),
        `<!doctype html><html><head><meta charset="UTF-8"></head><body><p>A</p><script type="module" src="/src/main.ts"></script></body></html>`,
      ),
    ]);

    // 1) Warning order: unmatched first face warning must precede empty unicodeRange second face warning.
    const warnings: string[] = [];
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: {
        outDir: distDir,
        emptyOutDir: true,
        rollupOptions: {
          onwarn(warning: { readonly message: string }) {
            warnings.push(warning.message);
          },
        },
      },
      plugins: [
        glyfo({
          fonts: [
            { family: 'FirstUnmatched', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+4E00' },
            { family: 'SecondEmpty', src: 'fonts/GlyfoTest.woff2', unicodeRange: [] },
          ],
          cache: false,
        }),
      ],
    });
    const glyfoWarnings = warnings.filter((w) => w.startsWith('[glyfo]'));
    expect(glyfoWarnings.length).toBeGreaterThanOrEqual(2);
    expect(glyfoWarnings[0]).toContain('FirstUnmatched');
    expect(glyfoWarnings[1]).toContain('SecondEmpty');

    // 2) Multi-output Rollup build (ES + CJS) opens Font.Session at most once per source font.
    const openSpy = vi.spyOn(Font.Session, 'open');
    try {
      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: {
          outDir: path.join(rootDir, 'dist-multi'),
          emptyOutDir: true,
          lib: {
            entry: path.join(rootDir, 'src', 'main.ts'),
            formats: ['es', 'cjs'],
          },
        },
        plugins: [
          glyfo({
            fonts: [{ family: 'GlyfoMulti', src: 'fonts/GlyfoTest.woff2' }],
            cache: false,
          }),
        ],
      });
      expect(openSpy).toHaveBeenCalledTimes(1);
    } finally {
      openSpy.mockRestore();
    }

    // 3) Failure after runBatch() (e.g. inside renderBuiltUrl for emitted .woff2) must still dispose opened sessions.
    const failOpenSpy = vi.spyOn(Font.Session, 'open');
    const freeSpy = vi.spyOn(Font.Session.prototype, 'free');
    try {
      await expect(
        vite.build({
          configFile: false,
          root: rootDir,
          logLevel: 'silent',
          experimental: {
            renderBuiltUrl(filename: string) {
              if (filename.endsWith('.woff2')) {
                throw new Error('renderBuiltUrl boom');
              }
              return { relative: true };
            },
          },
          build: {
            outDir: path.join(rootDir, 'dist-render-fail'),
            emptyOutDir: true,
          },
          plugins: [
            glyfo({
              fonts: [{ family: 'GlyfoFail', src: 'fonts/GlyfoTest.woff2' }],
              cache: false,
            }),
          ],
        }),
      ).rejects.toThrow(/renderBuiltUrl boom/);
      expect(failOpenSpy).toHaveBeenCalledTimes(1);
      expect(freeSpy).toHaveBeenCalledTimes(1);
    } finally {
      failOpenSpy.mockRestore();
      freeSpy.mockRestore();
    }

    // 4) Downstream plugin failure during watch builds (Vite 7) must dispose sessions on closeWatcher().
    const vite7 = await loadVite('vite7', '7');
    const watchOpenSpy = vi.spyOn(Font.Session, 'open');
    const watchFreeSpy = vi.spyOn(Font.Session.prototype, 'free');
    try {
      const watcher = (await vite7.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: {
          outDir: path.join(rootDir, 'dist-watch-fail'),
          emptyOutDir: true,
          watch: {},
        },
        plugins: [
          glyfo({
            fonts: [{ family: 'GlyfoWatch', src: 'fonts/GlyfoTest.woff2' }],
            cache: false,
          }),
          {
            name: 'downstream-fail',
            enforce: 'post',
            generateBundle: {
              order: 'post',
              handler() {
                throw new Error('downstream generateBundle failure');
              },
            },
          },
        ],
      })) as {
        on(event: 'event', cb: (ev: { readonly code: string }) => void): void;
        close(): Promise<void>;
      };

      await new Promise<void>((resolve) => {
        watcher.on('event', (ev) => {
          if (ev.code === 'ERROR' || ev.code === 'END') {
            resolve();
          }
        });
      });
      await watcher.close();
      expect(watchOpenSpy).toHaveBeenCalledTimes(1);
      expect(watchFreeSpy).toHaveBeenCalledTimes(1);
    } finally {
      watchOpenSpy.mockRestore();
      watchFreeSpy.mockRestore();
    }
  });

  it('splits into stable lazy + critical chunks, verifies Chrome lazy fetches, copy-edit stability, and preload/inlineCss', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    const cacheDir = path.join(rootDir, '.glyfo-cache');
    const dist1 = path.join(rootDir, 'dist-1');
    const dist2 = path.join(rootDir, 'dist-2');

    const customProfile: Chunking.Profile = {
      id: 'synthetic-3chunk',
      version: '1',
      tiers: [
        { id: 'latin', kind: 'group', ranges: 'U+0041-0042' },
        { id: 'cjk', kind: 'group', ranges: 'U+AC00' },
        { id: 'emoji', kind: 'group', ranges: 'U+1F600' },
      ],
      fallbackSize: 8,
    };

    await Promise.all([
      mkdir(path.join(rootDir, 'src'), { recursive: true }),
      mkdir(path.join(rootDir, 'fonts'), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(path.join(rootDir, 'fonts', 'GlyfoTest.woff2'), SYNTHETIC_WOFF2),
      writeFile(
        path.join(rootDir, 'src', 'styles.css'),
        `body, #ugc { font-family: 'GlyfoSplit', sans-serif; font-size: 20px; }\n`,
      ),
      writeFile(path.join(rootDir, 'src', 'main.ts'), `import './styles.css';\n`),
      writeFile(
        path.join(rootDir, 'index.html'),
        `<!doctype html><html><head><meta charset="UTF-8"><title>Split</title></head><body><p>A</p><div id="ugc"></div><script type="module" src="/src/main.ts"></script></body></html>`,
      ),
    ]);

    const sharedOptions: glyfo.Options = {
      split: { profile: customProfile },
      preload: true,
      fonts: [
        { family: 'GlyfoSplit', src: 'fonts/GlyfoTest.woff2' },
        { family: 'GlyfoSingle', src: 'fonts/GlyfoTest.woff2', split: false, preload: false },
      ],
      cache: { dir: cacheDir },
      manifest: true,
    };

    await buildSpa(vite, rootDir, dist1, { plugins: [glyfo(sharedOptions)], manifest: true });

    const assets1 = await readFontAssets(dist1);
    const css1 = await readFile(path.join(dist1, assets1.fontsCss as string), 'utf8');
    const html1 = await readFile(path.join(dist1, 'index.html'), 'utf8');
    const splitRules1 = (css1.match(/@font-face\{[^}]*\}/g) ?? []).filter((b) =>
      b.includes('font-family:"GlyfoSplit"'),
    );
    const extractUrl = (rule: string): string => /url\("([^"]+)"\)/.exec(rule)?.[1] as string;
    const cjkUrl1 = extractUrl(
      splitRules1.find((b) => b.includes('unicode-range:U+AC00')) as string,
    );
    const emojiUrl1 = extractUrl(
      splitRules1.find((b) => b.includes('unicode-range:U+1F600')) as string,
    );
    const critUrl1 = extractUrl(splitRules1.at(-1) as string);
    expect(splitRules1.at(-1)).toContain('U+41');
    expect(splitRules1.at(-1)).not.toContain('U+AC00');

    // preload: true must preload ONLY the critical chunk, never lazy split chunks.
    const preloads1 = Array.from(
      html1.matchAll(/<link rel="preload"[^>]*href="([^"]+)"/g),
      (m) => m[1],
    );
    expect(preloads1).toEqual([critUrl1]);

    // Verify exact lazy fetches in Chrome without over-fetching on document.fonts.load().
    const server = await startStaticServer(dist1, '/');
    const page = await browser.newPage();
    const fetchedWoff2: string[] = [];
    const errors: string[] = [];
    page.on('response', (res) => {
      if (res.status() >= 400) errors.push(`${res.status()} ${res.url()}`);
      if (res.url().endsWith('.woff2')) fetchedWoff2.push(new URL(res.url()).pathname);
    });
    page.on('console', (msg) => {
      if ((msg.type() === 'error' || msg.type() === 'warning') && OTS_ERROR_RE.test(msg.text())) {
        errors.push(msg.text());
      }
    });
    const loadText = (text: string) =>
      page.evaluate(async (t) => {
        const d = (
          globalThis as unknown as {
            document: {
              getElementById(id: string): { textContent: string | null } | null;
              fonts: { load(q: string, text?: string): Promise<unknown> };
            };
          }
        ).document;
        const el = d.getElementById('ugc');
        if (el !== null) el.textContent = t;
        await d.fonts.load('400 20px "GlyfoSplit"', t);
      }, text);

    try {
      await page.goto(server.origin, { waitUntil: 'networkidle' });
      expect(fetchedWoff2).toEqual([critUrl1]);
      await loadText('A');
      expect(fetchedWoff2).toEqual([critUrl1]);
      await loadText('가');
      expect(fetchedWoff2).toEqual([critUrl1, cjkUrl1]);
      await loadText('😀');
      expect(fetchedWoff2).toEqual([critUrl1, cjkUrl1, emojiUrl1]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
      await server.close();
    }

    // Copy edit ("A" -> "A가"): critical hash changes, untouched lazy chunk keeps identical hash,
    // inlineCss + preload still preloads only critical, and split: false emits 1 rule.
    await writeFile(
      path.join(rootDir, 'index.html'),
      `<!doctype html><html><head><meta charset="UTF-8"><title>Split</title></head><body><p>A가</p><script type="module" src="/src/main.ts"></script></body></html>`,
    );
    await buildSpa(vite, rootDir, dist2, {
      plugins: [glyfo({ ...sharedOptions, inlineCss: true })],
      manifest: true,
    });
    const assets2 = await readFontAssets(dist2);
    expect(assets2.fontsCss).toBeUndefined();
    const html2 = await readFile(path.join(dist2, 'index.html'), 'utf8');
    const css2 = /<style data-glyfo>([\s\S]*?)<\/style>/.exec(html2)?.[1] ?? '';
    const splitRules2 = (css2.match(/@font-face\{[^}]*\}/g) ?? []).filter((b) =>
      b.includes('font-family:"GlyfoSplit"'),
    );
    expect(splitRules2.some((b) => b.includes('unicode-range:U+AC00'))).toBe(false);
    expect(extractUrl(splitRules2.find((b) => b.includes('U+1F600')) as string)).toBe(emojiUrl1);
    const critUrl2 = extractUrl(splitRules2.at(-1) as string);
    expect(critUrl2).not.toBe(critUrl1);
    expect(
      Array.from(html2.matchAll(/<link rel="preload"[^>]*href="([^"]+)"/g), (m) => m[1]),
    ).toEqual([critUrl2]);
    expect(
      (css2.match(/@font-face\{[^}]*\}/g) ?? []).filter((b) =>
        b.includes('font-family:"GlyfoSingle"'),
      ),
    ).toHaveLength(1);
    const entry2 = await readManifestEntry(dist2);
    for (const wf of assets2.woff2Files) expect(entry2?.assets).toContain(wf);
  });

  it('handles string shorthand, critical: false (skips extraction & preload), face overrides, warnings, validation, and UVS', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await Promise.all([
      mkdir(path.join(rootDir, 'src'), { recursive: true }),
      mkdir(path.join(rootDir, 'fonts'), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(path.join(rootDir, 'fonts', 'GlyfoTest.woff2'), SYNTHETIC_WOFF2),
      writeFile(path.join(rootDir, 'src', 'main.ts'), `export const v = 1;\n`),
      writeFile(
        path.join(rootDir, 'index.html'),
        `<!doctype html><html><head><meta charset="UTF-8"></head><body><p>A</p><script type="module" src="/src/main.ts"></script></body></html>`,
      ),
    ]);

    // 1) critical: false skips bundle extraction and emits zero preload links.
    const extractSpy = vi.spyOn(Codepoints, 'extract');
    try {
      await buildSpa(vite, rootDir, path.join(rootDir, 'dist-fixed'), {
        plugins: [
          glyfo({
            split: { profile: 'unicode', critical: false },
            preload: true,
            fonts: [
              { family: 'FixedLatin', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+0041-0042' },
              { family: 'FixedHangul', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+AC00' },
            ],
            cache: false,
          }),
        ],
      });
      expect(extractSpy).not.toHaveBeenCalled();
    } finally {
      extractSpy.mockRestore();
    }
    const fixedHtml = await readFile(path.join(rootDir, 'dist-fixed', 'index.html'), 'utf8');
    expect(fixedHtml).not.toContain('rel="preload"');

    // 2) Face-level shorthand split: 'ko' overrides plugin critical: false back to critical: true.
    await buildSpa(vite, rootDir, path.join(rootDir, 'dist-override'), {
      plugins: [
        glyfo({
          split: { profile: 'unicode', critical: false },
          preload: true,
          fonts: [
            { family: 'FixedFace', src: 'fonts/GlyfoTest.woff2' },
            { family: 'CritOverride', src: 'fonts/GlyfoTest.woff2', split: 'ko' },
          ],
          cache: false,
        }),
      ],
    });
    const overrideHtml = await readFile(path.join(rootDir, 'dist-override', 'index.html'), 'utf8');
    const overridePreloads = Array.from(
      overrideHtml.matchAll(/<link rel="preload"[^>]*href="([^"]+)"/g),
      (m) => m[1],
    );
    expect(overridePreloads).toHaveLength(1);

    // 3) String shorthand split: 'ko' warnings (criticalConsumedAll + empty split coverage) in order.
    const warnings: string[] = [];
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: {
        outDir: path.join(rootDir, 'dist-warn'),
        emptyOutDir: true,
        rollupOptions: { onwarn: (w: { readonly message: string }) => warnings.push(w.message) },
      },
      plugins: [
        glyfo({
          split: 'ko',
          fonts: [
            { family: 'ConsumedAll', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+0041' },
            { family: 'EmptySplit', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+4E00' },
          ],
          cache: false,
        }),
      ],
    });
    const glyfoWarnings = warnings.filter((w) => w.startsWith('[glyfo]'));
    expect(glyfoWarnings[0]).toContain('ConsumedAll');
    expect(glyfoWarnings[0]).toContain('critical: false');
    expect(glyfoWarnings[1]).toContain('EmptySplit');
    expect(glyfoWarnings[1]).toContain('Empty split coverage');

    // 4) Runtime validation rejects invalid split shapes, non-boolean critical, legacy mode, bare profile, and bad unicodeRange.
    const bareProfile: Chunking.Profile = { id: 'bare', version: '1', tiers: [], fallbackSize: 8 };
    for (const [badOpts, pattern] of [
      [
        {
          split: true as unknown as glyfo.SplitOptions,
          fonts: [{ family: 'BadSplit', src: 'fonts/GlyfoTest.woff2' }],
        },
        /Failed to process font "BadSplit"/,
      ],
      [
        {
          split: 'constructor' as unknown as glyfo.SplitOptions,
          fonts: [{ family: 'BadBuiltin', src: 'fonts/GlyfoTest.woff2' }],
        },
        /Unknown built-in chunking profile/,
      ],
      [
        {
          split: { profile: 'ko', mode: 'static' } as unknown as glyfo.SplitOptions,
          fonts: [{ family: 'BadMode', src: 'fonts/GlyfoTest.woff2' }],
        },
        /`mode` is not supported/,
      ],
      [
        {
          split: { profile: 'ko', critical: 'yes' } as unknown as glyfo.SplitOptions,
          fonts: [{ family: 'BadCrit', src: 'fonts/GlyfoTest.woff2' }],
        },
        /`critical` must be a boolean/,
      ],
      [
        {
          split: bareProfile as unknown as glyfo.SplitOptions,
          fonts: [{ family: 'BadBare', src: 'fonts/GlyfoTest.woff2' }],
        },
        /wrap custom Chunking\.Profile/,
      ],
      [
        {
          fonts: [
            { family: 'BadRange', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'NOT_A_RANGE' },
          ],
        },
        /Failed to process font "BadRange"/,
      ],
    ] as const) {
      await expect(
        buildSpa(vite, rootDir, path.join(rootDir, 'dist-err'), {
          plugins: [glyfo({ ...badOpts, cache: false })],
        }),
      ).rejects.toThrow(pattern);
    }

    // 5) Real WASM UVS font: U+FE00 stays out of CSS while critical binary preserves (A, U+FE00)
    //    across cold and warm (.glycov) builds with 0 Font.Session opens on warm rebuild.
    const baseSfnt = (
      await Font.subset(SYNTHETIC_WOFF2, {
        codepoints: [0x0041, 0x0042, 0xac00, 0x1f600],
        format: 'sfnt',
      })
    ).bytes;
    await writeFile(
      path.join(rootDir, 'fonts', 'UvsFont.ttf'),
      buildSyntheticNominalAndFormat14UvsSfnt(baseSfnt),
    );
    const uvsPluginOpts: glyfo.Options = {
      split: 'unicode',
      fonts: [{ family: 'UvsFace', src: 'fonts/UvsFont.ttf' }],
      cache: { dir: path.join(rootDir, '.uvs-cache') },
    };
    await buildSpa(vite, rootDir, path.join(rootDir, 'dist-uvs-cold'), {
      plugins: [glyfo(uvsPluginOpts)],
    });
    const uvsAssets = await readFontAssets(path.join(rootDir, 'dist-uvs-cold'));
    const uvsCss = await readFile(
      path.join(rootDir, 'dist-uvs-cold', uvsAssets.fontsCss as string),
      'utf8',
    );
    expect(uvsCss).not.toMatch(/FE00/i);
    const uvsUrls = Array.from(uvsCss.matchAll(/url\("([^"]+\.woff2)"\)/g), (m) => m[1] as string);
    const reopened = await Font.open(
      await readFile(path.join(rootDir, 'dist-uvs-cold', (uvsUrls.at(-1) as string).slice(1))),
    );
    try {
      expect(Array.from(SessionAccess.getRawSession(reopened).variation_mappings())).toEqual([
        0x0041, 0xfe00,
      ]);
    } finally {
      reopened.free();
    }

    const openSpy = vi.spyOn(Font.Session, 'open');
    try {
      await buildSpa(vite, rootDir, path.join(rootDir, 'dist-uvs-warm'), {
        plugins: [glyfo(uvsPluginOpts)],
      });
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
    }
  });

  it('emits metric-adjusted fallback CSS across build, inline, split, dev, and warm cache with zero regressions', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    // 1) Disabled fallback produces byte-for-byte identical CSS to omitted fallback.
    const distNone = path.join(rootDir, 'dist-fb-none');
    const distFalse = path.join(rootDir, 'dist-fb-false');
    await buildSpa(vite, rootDir, distNone, {
      plugins: [glyfo({ fonts: DEFAULT_FONTS, cache: false })],
    });
    await buildSpa(vite, rootDir, distFalse, {
      plugins: [glyfo({ fonts: DEFAULT_FONTS, fallback: false, cache: false })],
    });
    const assetsNone = await readFontAssets(distNone);
    const assetsFalse = await readFontAssets(distFalse);
    expect(assetsFalse.fontsCss).toBe(assetsNone.fontsCss);
    expect(assetsFalse.woff2).toEqual(assetsNone.woff2);
    expect(await readFile(path.join(distFalse, assetsFalse.fontsCss as string), 'utf8')).toBe(
      await readFile(path.join(distNone, assetsNone.fontsCss as string), 'utf8'),
    );

    // 2) External CSS with fallback: 'ko' emits fallback @font-face + :root stack without altering WOFF2 hash or manifest assets.
    const distKo = path.join(rootDir, 'dist-fb-ko');
    await buildSpa(vite, rootDir, distKo, {
      manifest: true,
      plugins: [glyfo({ fonts: DEFAULT_FONTS, fallback: 'ko', preload: true, cache: false })],
    });
    const assetsKo = await readFontAssets(distKo);
    expect(assetsKo.woff2).toEqual(assetsNone.woff2);
    const koCss = await readFile(path.join(distKo, assetsKo.fontsCss as string), 'utf8');
    expect(koCss).toContain('font-family:"GlyfoTest Fallback Apple SD Gothic Neo"');
    expect(koCss).toContain('font-family:"GlyfoTest Fallback Malgun Gothic"');
    expect(koCss).toContain('font-family:"GlyfoTest Fallback Roboto"');
    expect(koCss).toContain('font-family:"GlyfoTest Fallback Arial"');
    expect(koCss).toContain('size-adjust:');
    expect(koCss).toContain('ascent-override:');
    expect(koCss).toContain('descent-override:');
    expect(koCss).toContain('line-gap-override:');
    expect(koCss).toContain(
      '--glyfo-glyfotest:"GlyfoTest","GlyfoTest Fallback Apple SD Gothic Neo","GlyfoTest Fallback Malgun Gothic","GlyfoTest Fallback Roboto","GlyfoTest Fallback Arial"',
    );
    const koHtml = await readFile(path.join(distKo, 'index.html'), 'utf8');
    // Preloads only target real WOFF2 files, never local() fallback names.
    expect(koHtml.match(/rel="preload"/g)?.length).toBe(1);
    const manifestEntry = await readManifestEntry(distKo);
    expect(manifestEntry?.assets).toEqual([assetsKo.woff2]);

    // 3) Split + fallback emits fallback rules ONCE per logical face (not multiplied by chunk count).
    const distSplit = path.join(rootDir, 'dist-fb-split');
    await buildSpa(vite, rootDir, distSplit, {
      plugins: [glyfo({ fonts: DEFAULT_FONTS, split: 'ko', fallback: true, cache: false })],
    });
    const assetsSplit = await readFontAssets(distSplit);
    const splitCss = await readFile(path.join(distSplit, assetsSplit.fontsCss as string), 'utf8');
    // Primary @font-face has >= 2 split chunks, while Apple SD Gothic Neo has exactly 2 script rules (ko + latin).
    expect(splitCss.match(/font-family:"GlyfoTest"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(splitCss.match(/font-family:"GlyfoTest Fallback Apple SD Gothic Neo"/g)?.length).toBe(2);

    // 4) Inline CSS embeds fallback rules and :root custom property directly inside <style data-glyfo>.
    const distInline = path.join(rootDir, 'dist-fb-inline');
    await buildSpa(vite, rootDir, distInline, {
      plugins: [
        glyfo({
          fonts: DEFAULT_FONTS,
          inlineCss: true,
          fallback: { preset: ['ko', 'ja'], variable: '--font-custom' },
          cache: false,
        }),
      ],
    });
    const inlineHtml = await readFile(path.join(distInline, 'index.html'), 'utf8');
    expect(inlineHtml).toContain('<style data-glyfo>');
    expect(inlineHtml).toContain(
      '--font-custom:"GlyfoTest","GlyfoTest Fallback Apple SD Gothic Neo","GlyfoTest Fallback Malgun Gothic","GlyfoTest Fallback Hiragino Sans","GlyfoTest Fallback Hiragino Kaku Gothic ProN","GlyfoTest Fallback Yu Gothic","GlyfoTest Fallback Meiryo","GlyfoTest Fallback Roboto","GlyfoTest Fallback Arial"',
    );

    // 5) Same-family multi-face merge combines distinct script faces into one :root stack.
    const distMerged = path.join(rootDir, 'dist-fb-merged');
    await buildSpa(vite, rootDir, distMerged, {
      plugins: [
        glyfo({
          fonts: [
            {
              family: 'Body',
              src: 'fonts/GlyfoTest.woff2',
              unicodeRange: UnicodeRange.latin,
              fallback: 'latin',
            },
            {
              family: 'Body',
              src: 'fonts/GlyfoTest.woff2',
              unicodeRange: UnicodeRange.hangul,
              fallback: 'ko',
            },
          ],
          cache: false,
        }),
      ],
    });
    const mergedAssets = await readFontAssets(distMerged);
    const mergedCss = await readFile(
      path.join(distMerged, mergedAssets.fontsCss as string),
      'utf8',
    );
    expect(mergedCss).toContain(
      '--glyfo-body:"Body","Body Fallback Arial","Body Fallback Helvetica","Body Fallback Roboto","Body Fallback Apple SD Gothic Neo","Body Fallback Malgun Gothic"',
    );

    // 6) Auto-detect skip emits primary-only :root custom property safeguard + warning.
    const skipWarnings: string[] = [];
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: {
        outDir: path.join(rootDir, 'dist-fb-skip'),
        emptyOutDir: true,
        rollupOptions: {
          onwarn: (w: { readonly message: string }) => skipWarnings.push(w.message),
        },
      },
      plugins: [
        glyfo({
          // Only emoji U+1F600 survives -> 0 ko/ja/latin/han -> skipped('insufficient-coverage').
          extraChars: '😀',
          fonts: [
            {
              family: 'EmojiOnly',
              src: 'fonts/GlyfoTest.woff2',
              unicodeRange: 'U+1F600',
              fallback: true,
            },
          ],
          cache: false,
        }),
      ],
    });
    const skipAssets = await readFontAssets(path.join(rootDir, 'dist-fb-skip'));
    const skipCss = await readFile(
      path.join(rootDir, 'dist-fb-skip', skipAssets.fontsCss as string),
      'utf8',
    );
    expect(skipCss).toContain('--glyfo-emojionly:"EmojiOnly"');
    expect(skipWarnings.some((w) => w.includes('Skipped automatic fallback'))).toBe(true);

    // 7) Warm rebuild with fallback: true (including an empty-subset face) opens 0 Font.Session instances.
    const cacheDir = path.join(rootDir, '.fb-cache');
    const cachedOpts: glyfo.Options = {
      fonts: [
        ...DEFAULT_FONTS,
        { family: 'EmptyRangeFace', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+4E00' },
      ],
      fallback: true,
      cache: { dir: cacheDir },
    };
    await buildSpa(vite, rootDir, path.join(rootDir, 'dist-fb-cold'), {
      plugins: [glyfo(cachedOpts)],
    });
    const openSpy = vi.spyOn(Font.Session, 'open');
    try {
      await buildSpa(vite, rootDir, path.join(rootDir, 'dist-fb-warm'), {
        plugins: [glyfo(cachedOpts)],
      });
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
    }

    // 8) Dev server injects fallback CSS into <style data-glyfo-dev>, caches across requests,
    //    and invalidates cached measurements when the font file changes on disk.
    const devFontPath = path.join(rootDir, 'fonts', 'DevMutable.ttf');
    const baseDevSfnt = (
      await Font.subset(SYNTHETIC_WOFF2, { codepoints: [0x0041, 0x0042, 0xac00], format: 'sfnt' })
    ).bytes;
    await writeFile(devFontPath, baseDevSfnt);

    const devServer = await vite.createServer({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0 },
      plugins: [
        glyfo({
          fonts: [{ family: 'DevMutable', src: 'fonts/DevMutable.ttf' }],
          fallback: 'ko',
        }),
      ],
    });
    await devServer.listen();
    try {
      const localUrl = devServer.resolvedUrls?.local[0] as string;
      const res1 = await fetch(localUrl);
      expect(res1.status).toBe(200);
      const html1 = await res1.text();
      expect(html1).toContain('<style data-glyfo-dev>');
      expect(html1).toContain('font-family: "DevMutable Fallback Apple SD Gothic Neo";');
      expect(html1).toContain('--glyfo-devmutable:');

      const devOpenSpy = vi.spyOn(Font.Session, 'open');
      try {
        const res2 = await fetch(localUrl);
        expect(res2.status).toBe(200);
        expect(await res2.text()).toBe(html1);
        expect(devOpenSpy).not.toHaveBeenCalled();

        // Replace font on disk with scaled vertical metrics and trigger watcher invalidation.
        const tallerDevSfnt = scaleSfntMetricsForClsTest(baseDevSfnt, 1, 1.4);
        await writeFile(devFontPath, tallerDevSfnt);
        (devServer as unknown as { watcher: { emit(ev: string, p: string): void } }).watcher.emit(
          'change',
          devFontPath,
        );

        const res3 = await fetch(localUrl);
        expect(res3.status).toBe(200);
        const html3 = await res3.text();
        expect(devOpenSpy).toHaveBeenCalledTimes(1);
        expect(html3).not.toBe(html1);
      } finally {
        devOpenSpy.mockRestore();
      }
    } finally {
      await devServer.close();
    }

    // 9) Validation errors for invalid fallback options, variable collisions, and case-insensitive family collisions.
    for (const [badOpts, pattern] of [
      [
        { fonts: DEFAULT_FONTS, fallback: 'auto' as unknown as glyfo.FallbackOptions },
        /use `fallback: true`/,
      ],
      [
        { fonts: DEFAULT_FONTS, fallback: [] as unknown as glyfo.FallbackOptions },
        /at least one preset/,
      ],
      [
        { fonts: DEFAULT_FONTS, fallback: ['ko', 'ko'] as unknown as glyfo.FallbackOptions },
        /Duplicate fallback preset/,
      ],
      [
        { fonts: DEFAULT_FONTS, fallback: ['auto', 'ko'] as unknown as glyfo.FallbackOptions },
        /"auto" cannot be combined/,
      ],
      [
        {
          fonts: DEFAULT_FONTS,
          fallback: { preset: 'latin', variable: '--foo:red' as `--${string}` },
        },
        /Invalid CSS custom property/,
      ],
      [
        {
          fonts: [
            {
              family: 'SameFam',
              src: 'fonts/GlyfoTest.woff2',
              fallback: { preset: 'latin', variable: '--font-a' },
            },
            {
              family: 'SameFam',
              src: 'fonts/GlyfoTest.woff2',
              fallback: { preset: 'latin', variable: '--font-b' },
            },
          ],
        },
        /Conflicting fallback CSS custom property/,
      ],
      [
        {
          fonts: [
            { family: 'Foo Bar', src: 'fonts/GlyfoTest.woff2', fallback: 'latin' },
            { family: 'Foo-Bar', src: 'fonts/GlyfoTest.woff2', fallback: 'latin' },
          ],
        },
        /Fallback CSS custom property collision/,
      ],
      [
        {
          fonts: [
            { family: 'Body', src: 'fonts/GlyfoTest.woff2', fallback: 'latin' },
            { family: 'body fallback arial', src: 'fonts/GlyfoTest.woff2' },
          ],
        },
        /collides with a configured target font family/,
      ],
    ] as const) {
      await expect(
        buildSpa(vite, rootDir, path.join(rootDir, 'dist-fb-err'), {
          plugins: [glyfo({ ...badOpts, cache: false })],
        }),
      ).rejects.toThrow(pattern);
    }
  });

  it('measurably reduces font-swap CLS in headless Chrome and passes CSSOM validation', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();

    // Locate an installed host system TTF so this benchmark runs deterministically on both macOS and Linux CI.
    const hostFontCandidates: readonly {
      readonly path: string;
      readonly localNames: readonly string[];
    }[] = [
      { path: '/System/Library/Fonts/Supplemental/Arial.ttf', localNames: ['Arial', 'ArialMT'] },
      {
        path: '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
        localNames: ['DejaVu Sans', 'DejaVuSans'],
      },
      {
        path: '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
        localNames: ['Liberation Sans', 'LiberationSans'],
      },
      {
        path: '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
        localNames: ['FreeSans'],
      },
      {
        path: '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
        localNames: ['Noto Sans', 'NotoSans-Regular'],
      },
    ];
    const hostFont = hostFontCandidates.find((c) => existsSync(c.path));
    if (hostFont === undefined) {
      throw new Error('No installed host sans-serif TTF found for deterministic Chrome CLS test.');
    }

    const hostBytes = new Uint8Array(await readFile(hostFont.path));
    const hostSession = await Font.open(hostBytes);
    let hostRef: Fallback.ReferenceFace;
    try {
      hostRef = Fallback.fromSession(hostSession, {
        familyId: 'host-sans',
        displayName: 'Host Sans',
        localNames: hostFont.localNames,
        weight: 400,
        style: 'normal',
        groups: ['latin'],
      });
    } finally {
      hostSession.free();
    }

    // Create a valid OTS-passing target TTF with deliberately wider advances (1.38x) and taller vertical metrics (1.30x)
    // so an unadjusted font swap produces a large, guaranteed non-zero CLS.
    const scaledTargetTtf = scaleSfntMetricsForClsTest(hostBytes, 1.38, 1.3);

    await Promise.all([
      mkdir(path.join(rootDir, 'src'), { recursive: true }),
      mkdir(path.join(rootDir, 'fonts'), { recursive: true }),
    ]);
    await writeFile(path.join(rootDir, 'fonts', 'WideTarget.ttf'), scaledTargetTtf);

    const paragraph =
      'Typography metrics control line wrapping and vertical rhythm across responsive web layouts. ' +
      'When a webfont swaps in after initial paint, mismatched advance widths and ascender ratios ' +
      'reflow multi-line paragraphs and shift subsequent content down the viewport. ' +
      'Metric-adjusted fallback declarations keep the initial layout geometry closely aligned.';

    const writeFixtureHtml = async (fontStackCss: string): Promise<void> => {
      await writeFile(
        path.join(rootDir, 'index.html'),
        `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>CLS Test</title>
    <style>
      body { margin: 0; padding: 16px; }
      #box { width: 320px; font-size: 20px; line-height: normal; font-family: ${fontStackCss}; }
      #after { margin-top: 12px; height: 120px; background: #2255aa; color: #fff; }
    </style>
  </head>
  <body>
    <div id="box">${paragraph}</div>
    <div id="after">Following section</div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`,
      );
      await writeFile(path.join(rootDir, 'src', 'main.ts'), `export const ready = true;\n`);
    };

    const distBaseline = path.join(rootDir, 'dist-cls-baseline');
    const distAdjusted = path.join(rootDir, 'dist-cls-adjusted');

    await writeFixtureHtml(`"WideTarget", "${hostFont.localNames[0]}", sans-serif`);
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: { outDir: distBaseline, emptyOutDir: true },
      plugins: [
        glyfo({
          fonts: [{ family: 'WideTarget', src: 'fonts/WideTarget.ttf', display: 'swap' }],
          cache: false,
        }),
      ],
    });

    await writeFixtureHtml(`var(--glyfo-widetarget), sans-serif`);
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: { outDir: distAdjusted, emptyOutDir: true },
      plugins: [
        glyfo({
          fonts: [
            {
              family: 'WideTarget',
              src: 'fonts/WideTarget.ttf',
              display: 'swap',
              fallback: { preset: 'latin', fonts: [hostRef] },
            },
          ],
          cache: false,
        }),
      ],
    });

    const measureSwapCls = async (distDir: string) => {
      const woff2Requested = createDeferred();
      const releaseWoff2 = createDeferred();
      const server = await startStaticServer(distDir, '/', {
        holdRequest: (relPath) => {
          if (relPath.endsWith('.woff2')) {
            woff2Requested.resolve();
            return releaseWoff2.promise;
          }
          return undefined;
        },
      });
      const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
      const otsErrors: string[] = [];
      page.on('console', (msg) => {
        if ((msg.type() === 'error' || msg.type() === 'warning') && OTS_ERROR_RE.test(msg.text())) {
          otsErrors.push(msg.text());
        }
      });
      try {
        await page.addInitScript(`
          window.__shifts = [];
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) {
                window.__shifts.push(entry.value);
              }
            }
          }).observe({ type: 'layout-shift', buffered: true });
        `);

        await page.goto(server.origin, { waitUntil: 'domcontentloaded' });
        await withTimeout(woff2Requested.promise, 10_000, 'WOFF2 request');
        await page.evaluate(
          `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
        );

        const before = (await page.evaluate(`({
          boxHeight: document.getElementById('box')?.getBoundingClientRect().height ?? 0,
          afterTop: document.getElementById('after')?.getBoundingClientRect().top ?? 0,
        })`)) as { readonly boxHeight: number; readonly afterTop: number };

        releaseWoff2.resolve();
        await page.evaluate(
          `document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))`,
        );

        const after = (await page.evaluate(`(() => {
          const shifts = window.__shifts ?? [];
          const totalCls = shifts.reduce((sum, v) => sum + v, 0);
          const fallbackRules = [];
          for (const sheet of Array.from(document.styleSheets)) {
            for (const rule of Array.from(sheet.cssRules)) {
              if (rule instanceof CSSFontFaceRule && rule.style.cssText.includes('size-adjust')) {
                fallbackRules.push(rule.cssText);
              }
            }
          }
          const loadedFamilies = Array.from(document.fonts)
            .filter((f) => f.status === 'loaded')
            .map((f) => f.family.replace(/^["']|["']$/g, ''));
          return {
            boxHeight: document.getElementById('box')?.getBoundingClientRect().height ?? 0,
            afterTop: document.getElementById('after')?.getBoundingClientRect().top ?? 0,
            totalCls,
            fallbackRules,
            loadedFamilies,
          };
        })()`)) as {
          readonly boxHeight: number;
          readonly afterTop: number;
          readonly totalCls: number;
          readonly fallbackRules: readonly string[];
          readonly loadedFamilies: readonly string[];
        };

        expect(otsErrors).toEqual([]);
        expect(after.loadedFamilies).toContain('WideTarget');
        return {
          totalCls: after.totalCls,
          finalBoxHeight: after.boxHeight,
          heightDelta: Math.abs(after.boxHeight - before.boxHeight),
          afterTopDelta: Math.abs(after.afterTop - before.afterTop),
          fallbackRules: after.fallbackRules,
        };
      } finally {
        releaseWoff2.resolve();
        await page.close();
        await server.close();
      }
    };

    const baseline = await measureSwapCls(distBaseline);
    const adjusted = await measureSwapCls(distAdjusted);

    // Final layout geometry after swap must match across both builds (confirming target font rendered).
    expect(adjusted.finalBoxHeight).toBeCloseTo(baseline.finalBoxHeight, 1);

    // Mandatory non-zero baseline check + substantial CLS & geometry shift reduction.
    expect(baseline.totalCls).toBeGreaterThan(0.02);
    expect(baseline.afterTopDelta).toBeGreaterThan(15);
    expect(adjusted.fallbackRules.length).toBeGreaterThanOrEqual(1);
    expect(adjusted.fallbackRules[0]).toContain('size-adjust:');
    expect(adjusted.fallbackRules[0]).toContain('ascent-override:');
    expect(adjusted.fallbackRules[0]).toContain('descent-override:');
    expect(adjusted.fallbackRules[0]).toContain('line-gap-override:');
    expect(adjusted.totalCls).toBeLessThan(baseline.totalCls * 0.35);
    expect(adjusted.afterTopDelta).toBeLessThan(baseline.afterTopDelta * 0.35);
  });

  it.skipIf(!existsSync(pretendardPath))(
    'validates Pretendard Variable Korean/Japanese fallback presets in headless Chrome CSSOM',
    async () => {
      const vite = await loadVite('vite8', '8');
      const rootDir = await makeTempDir();
      await mkdir(path.join(rootDir, 'src'), { recursive: true });
      await writeFile(path.join(rootDir, 'src', 'main.ts'), `export const ready = true;\n`);

      const koParagraph =
        '웹 폰트 로딩 시 발생하는 레이아웃 시프트(CLS)를 줄이기 위해 메트릭 보정 폴백 폰트를 생성합니다. ' +
        'Pretendard Variable과 Apple SD Gothic Neo 및 Malgun Gothic의 글리프 폭과 수직 메트릭 차이를 ' +
        'size-adjust, ascent-override, descent-override, line-gap-override로 정밀하게 보정합니다. ' +
        'Mixed Korean and English text 2026 verifies dual-script calibration.';

      await writeFile(
        path.join(rootDir, 'index.html'),
        `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <title>Pretendard CLS</title>
    <style>
      body { margin: 0; padding: 16px; }
      #box { width: 340px; font-size: 18px; line-height: normal; font-family: var(--glyfo-pretendard), sans-serif; }
      #after { margin-top: 12px; height: 100px; background: #116644; }
    </style>
  </head>
  <body>
    <div id="box">${koParagraph}</div>
    <div id="after">Next</div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`,
      );

      const distKoReal = path.join(rootDir, 'dist-cls-ko-real');
      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: { outDir: distKoReal, emptyOutDir: true },
        plugins: [
          glyfo({
            fonts: [
              {
                family: 'Pretendard',
                src: pretendardPath,
                weight: '100 900',
                fallback: ['ko', 'ja'],
              },
            ],
            cache: false,
          }),
        ],
      });

      const server = await startStaticServer(distKoReal, '/');
      const page = await browser.newPage();
      const otsErrors: string[] = [];
      page.on('console', (msg) => {
        if ((msg.type() === 'error' || msg.type() === 'warning') && OTS_ERROR_RE.test(msg.text())) {
          otsErrors.push(msg.text());
        }
      });
      try {
        await page.goto(server.origin, { waitUntil: 'networkidle' });
        await page.evaluate(`document.fonts.ready`);
        const fallbackRules = (await page.evaluate(`(() => {
          const rules = [];
          for (const sheet of Array.from(document.styleSheets)) {
            for (const rule of Array.from(sheet.cssRules)) {
              if (rule instanceof CSSFontFaceRule && rule.style.cssText.includes('size-adjust')) {
                rules.push(rule.cssText);
              }
            }
          }
          return rules;
        })()`)) as readonly string[];

        expect(otsErrors).toEqual([]);
        expect(fallbackRules.length).toBeGreaterThanOrEqual(8);
        expect(fallbackRules.some((r) => r.includes('Apple SD Gothic Neo'))).toBe(true);
        expect(fallbackRules.some((r) => r.includes('Hiragino Sans'))).toBe(true);
      } finally {
        await page.close();
        await server.close();
      }
    },
  );
});

describe('glyfo/vite virtual CSS and SSR meta-framework integration (#33)', () => {
  interface CapturedStartManifest {
    entryCss: string[];
    entryImports: string[];
  }

  function createStartCapturePlugin(captured: CapturedStartManifest): Record<string, unknown> {
    // Mirrors @tanstack/start-plugin-core's `tanstack-start:start-manifest-capture-client-build`:
    // enforce: 'post' with a normal-order generateBundle copying chunk.viteMetadata.importedCss.
    return {
      name: 'tanstack-start:start-manifest-capture-client-build',
      enforce: 'post',
      generateBundle(
        this: { readonly environment?: { readonly name?: string } },
        _opts: unknown,
        bundle: Record<
          string,
          {
            type: string;
            isEntry?: boolean;
            imports?: readonly string[];
            viteMetadata?: { importedCss?: Set<string> };
          }
        >,
      ) {
        if (this.environment?.name !== undefined && this.environment.name !== 'client') {
          return;
        }
        captured.entryCss = [];
        captured.entryImports = [];
        for (const item of Object.values(bundle)) {
          if (item.type === 'chunk' && item.isEntry === true) {
            captured.entryCss.push(...Array.from(item.viteMetadata?.importedCss ?? []));
            captured.entryImports.push(...(item.imports ?? []));
          }
        }
      },
    };
  }

  describe.each([
    ['vite6', '6'],
    ['vite7', '7'],
    ['vite8', '8'],
  ] as const)('%s SSR & virtual modules matrix', (alias, expectedMajor) => {
    it('registers virtual:glyfo/fonts.css before Start capture regardless of plugin order or cssCodeSplit, keeps JS/CSS hashes stable, and hydrates client/SSR manifest in Chrome', async () => {
      const vite = await loadVite(alias, expectedMajor);
      const rootDir = await makeTempDir();
      await mkdir(path.join(rootDir, 'src'), { recursive: true });
      await mkdir(path.join(rootDir, 'fonts'), { recursive: true });

      // Build distinct synthetic WOFF2 files for Poppins 400/500/600 and Pretendard 400
      const baseTtf = (
        await Font.subset(SYNTHETIC_WOFF2, {
          codepoints: [0x0041, 0x0042, 0xac00],
          format: 'sfnt',
        })
      ).bytes;
      const poppins400 = (
        await Font.subset(scaleSfntMetricsForClsTest(baseTtf, 1.0, 1.0), {
          codepoints: [0x0041, 0x0042],
          format: 'woff2',
        })
      ).bytes;
      const poppins500 = (
        await Font.subset(scaleSfntMetricsForClsTest(baseTtf, 1.05, 1.0), {
          codepoints: [0x0041, 0x0042],
          format: 'woff2',
        })
      ).bytes;
      const poppins600 = (
        await Font.subset(scaleSfntMetricsForClsTest(baseTtf, 1.1, 1.0), {
          codepoints: [0x0041, 0x0042],
          format: 'woff2',
        })
      ).bytes;

      await Promise.all([
        writeFile(path.join(rootDir, 'fonts', 'poppins-400.woff2'), poppins400),
        writeFile(path.join(rootDir, 'fonts', 'poppins-500.woff2'), poppins500),
        writeFile(path.join(rootDir, 'fonts', 'poppins-600.woff2'), poppins600),
        writeFile(path.join(rootDir, 'fonts', 'pretendard-400.woff2'), SYNTHETIC_WOFF2),
        writeFile(path.join(rootDir, 'src', 'app.css'), `.app-shell { color: #111; }\n`),
        writeFile(
          path.join(rootDir, 'src', 'root-side-effect.ts'),
          `import './app.css';
import 'virtual:glyfo/fonts.css';
export const copy = 'A가';
`,
        ),
        writeFile(
          path.join(rootDir, 'src', 'root-fonts-only.ts'),
          `import 'virtual:glyfo/fonts.css';
export const copy = 'A가';
`,
        ),
        writeFile(
          path.join(rootDir, 'src', 'root-full.ts'),
          `import './app.css';
import 'virtual:glyfo/fonts.css';
import { cssHref, fonts, preloadLinks, variables } from 'virtual:glyfo/manifest';

export const copy = 'AB가';

export function getHead(pathname: string) {
  const isEn = pathname.startsWith('/en');
  return {
    cssHref,
    fonts,
    variables,
    links: preloadLinks({
      family: isEn ? ['Poppins'] : ['Poppins', 'Pretendard'],
    }),
  };
}

if (typeof window !== 'undefined') {
  (window as unknown as { __GLYFO_CLIENT_HEAD__?: unknown }).__GLYFO_CLIENT_HEAD__ = getHead(
    window.location.pathname,
  );
}
`,
        ),
        writeFile(
          path.join(rootDir, 'src', 'entry-server.ts'),
          `import { getHead } from './root-full.ts';

export function render(pathname: string, capturedCss: readonly string[]) {
  const head = getHead(pathname);
  const preloadTags = head.links
    .map(
      (link) =>
        \`<link rel="\${link.rel}" as="\${link.as}" type="\${link.type}" crossorigin="\${link.crossOrigin}" href="\${link.href}">\`,
    )
    .join('\\n');
  const cssTags = capturedCss
    .map((file) => \`<link rel="stylesheet" crossorigin href="/\${file}">\`)
    .join('\\n');
  return {
    head,
    html: \`<!doctype html>
<html lang="\${pathname.startsWith('/en') ? 'en' : 'ko'}">
  <head>
    <meta charset="UTF-8" />
    \${preloadTags}
    \${cssTags}
  </head>
  <body>
    <h1 style="font-family: Poppins, sans-serif">AB</h1>
    <p style="font-family: var(--glyfo-pretendard), sans-serif">가</p>
  </body>
</html>\`,
  };
}
`,
        ),
      ]);

      const testFonts: readonly glyfo.FontFace[] = [
        { family: 'Poppins', src: 'fonts/poppins-400.woff2', weight: 400, preload: true },
        { family: 'Poppins', src: 'fonts/poppins-500.woff2', weight: 500 },
        { family: 'Poppins', src: 'fonts/poppins-600.woff2', weight: 600, preload: true },
        {
          family: 'Pretendard',
          src: 'fonts/pretendard-400.woff2',
          weight: 400,
          split: 'ko',
          fallback: 'ko',
          preload: true,
        },
      ];

      // 1) Verify both plugin orders ([glyfo, start] and [start, glyfo]) and both cssCodeSplit settings,
      // plus zero JS/app-CSS hash mutation on side-effect-only builds.
      for (const glyfoFirst of [true, false]) {
        for (const cssCodeSplit of [true, false]) {
          const captured: CapturedStartManifest = { entryCss: [], entryImports: [] };
          const startPlugin = createStartCapturePlugin(captured);
          const glyfoPlugin = glyfo({ fonts: testFonts, cache: false });
          const outDir = path.join(
            rootDir,
            `dist-order-${glyfoFirst ? 'before' : 'after'}-split-${String(cssCodeSplit)}`,
          );
          await vite.build({
            configFile: false,
            root: rootDir,
            logLevel: 'silent',
            build: {
              outDir,
              emptyOutDir: true,
              cssCodeSplit,
              manifest: true,
              rollupOptions: { input: path.join(rootDir, 'src', 'root-side-effect.ts') },
            },
            plugins: glyfoFirst ? [glyfoPlugin, startPlugin] : [startPlugin, glyfoPlugin],
          });

          const { fontsCss, files } = await readFontAssets(outDir);
          expect(fontsCss).toBeDefined();
          expect(captured.entryCss).toContain(fontsCss);
          // Side-effect-only build emits NO glyfo-meta snapshot module.
          expect(files.some((f) => f.includes('glyfo-meta-'))).toBe(false);
        }
      }

      // 2) Verify side-effect-only build does not alter unrelated JS/CSS filenames when font changes.
      const stability1 = path.join(rootDir, 'dist-stable-1');
      const stability2 = path.join(rootDir, 'dist-stable-2');
      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: {
          outDir: stability1,
          emptyOutDir: true,
          rollupOptions: { input: path.join(rootDir, 'src', 'root-side-effect.ts') },
        },
        plugins: [glyfo({ fonts: testFonts, extraChars: '', cache: false })],
      });
      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: {
          outDir: stability2,
          emptyOutDir: true,
          rollupOptions: { input: path.join(rootDir, 'src', 'root-side-effect.ts') },
        },
        plugins: [glyfo({ fonts: testFonts, extraChars: 'B', cache: false })],
      });
      const nonFontFiles1 = (await listFilesRecursive(stability1)).filter(
        (f) => !f.endsWith('.woff2') && !/^assets\/fonts-.*\.css$/.test(f),
      );
      const nonFontFiles2 = (await listFilesRecursive(stability2)).filter(
        (f) => !f.endsWith('.woff2') && !/^assets\/fonts-.*\.css$/.test(f),
      );
      expect(nonFontFiles2).toEqual(nonFontFiles1);

      // 3) Verify cssCodeSplit: false with fonts-only entry registers style.css in manifest.
      const fontsOnlyDist = path.join(rootDir, 'dist-fonts-only');
      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: {
          outDir: fontsOnlyDist,
          emptyOutDir: true,
          cssCodeSplit: false,
          manifest: true,
          rollupOptions: { input: path.join(rootDir, 'src', 'root-fonts-only.ts') },
        },
        plugins: [glyfo({ fonts: testFonts, cache: false })],
      });
      const fontsOnlyManifest = JSON.parse(
        await readFile(path.join(fontsOnlyDist, '.vite', 'manifest.json'), 'utf8'),
      ) as Record<string, { file: string }>;
      const { fontsCss: fontsOnlyCss } = await readFontAssets(fontsOnlyDist);
      expect(fontsOnlyManifest['style.css']?.file).toBe(fontsOnlyCss);

      // 4) Full Client -> SSR createBuilder (sharedConfigBuild=true and false), Start capture,
      // prerendered / and /en HTML, and Headless Chrome OTS + hydration verification.
      let chromeClientDist = '';
      let chromeClientFiles: string[] = [];
      let chromeKoRendered:
        | {
            head: {
              cssHref: string | null;
              fonts: readonly { family: string; weight: string; role: string; href: string }[];
              variables: Record<string, string>;
              links: readonly {
                rel: string;
                as: string;
                href: string;
                type: string;
                crossOrigin: string;
              }[];
            };
            html: string;
          }
        | undefined;
      let chromeEnRendered: typeof chromeKoRendered;

      for (const sharedConfigBuild of [true, false]) {
        const clientDist = path.join(rootDir, `dist-ssr-client-${String(sharedConfigBuild)}`);
        const ssrDist = path.join(rootDir, `dist-ssr-server-${String(sharedConfigBuild)}`);
        const captured: CapturedStartManifest = { entryCss: [], entryImports: [] };

        const builder = await vite.createBuilder({
          configFile: false,
          root: rootDir,
          logLevel: 'silent',
          builder: { sharedConfigBuild },
          environments: {
            client: {
              consumer: 'client',
              build: {
                outDir: clientDist,
                emptyOutDir: true,
                manifest: true,
                rollupOptions: { input: path.join(rootDir, 'src', 'root-full.ts') },
              },
            },
            ssr: {
              consumer: 'server',
              build: {
                outDir: ssrDist,
                emptyOutDir: true,
                ssr: true,
                rollupOptions: { input: path.join(rootDir, 'src', 'entry-server.ts') },
              },
            },
          },
          plugins: [createStartCapturePlugin(captured), glyfo({ fonts: testFonts, cache: false })],
        });
        await builder.buildApp();

        const { fontsCss: clientFontsCss, files: clientFiles } = await readFontAssets(clientDist);
        expect(clientFontsCss).toBeDefined();
        expect(captured.entryCss).toContain(clientFontsCss);
        const metaFile = clientFiles.find((f) => /^assets\/glyfo-meta-[0-9a-f]+\.js$/.test(f));
        expect(metaFile).toBeDefined();
        expect(captured.entryImports).toContain(metaFile);

        // Verify .vite/manifest.json has zero dangling import references and all referenced files exist
        const parsedManifest = JSON.parse(
          await readFile(path.join(clientDist, '.vite', 'manifest.json'), 'utf8'),
        ) as Record<string, { file: string; imports?: readonly string[] }>;
        for (const entry of Object.values(parsedManifest)) {
          expect(existsSync(path.join(clientDist, entry.file))).toBe(true);
          for (const imp of entry.imports ?? []) {
            expect(parsedManifest[imp]).toBeDefined();
            expect(existsSync(path.join(clientDist, parsedManifest[imp]!.file))).toBe(true);
          }
        }

        // Load built SSR entry and prerender `/` and `/en`
        const ssrFiles = await listFilesRecursive(ssrDist);
        const ssrEntry = ssrFiles.find((f) => f.endsWith('.js') || f.endsWith('.mjs'));
        expect(ssrEntry).toBeDefined();
        const ssrMod = (await import(
          /* @vite-ignore */ `${pathToFileURL(path.join(ssrDist, ssrEntry as string)).href}?t=${Date.now()}`
        )) as {
          render(
            pathname: string,
            capturedCss: readonly string[],
          ): NonNullable<typeof chromeKoRendered>;
        };

        const koRendered = ssrMod.render('/', captured.entryCss);
        const enRendered = ssrMod.render('/en', captured.entryCss);

        expect(koRendered.head.cssHref).toBe(`/${clientFontsCss}`);
        expect(koRendered.head.variables).toEqual({ Pretendard: '--glyfo-pretendard' });
        // `/` preloads Poppins 400/600 + Pretendard critical (3 links — NO weight 500, NO lazy chunks!)
        expect(koRendered.head.links).toHaveLength(3);
        expect(koRendered.head.links.some((l) => l.href.includes('poppins-400'))).toBe(true);
        expect(koRendered.head.links.some((l) => l.href.includes('poppins-500'))).toBe(false);
        expect(koRendered.head.links.some((l) => l.href.includes('poppins-600'))).toBe(true);
        expect(koRendered.head.links.some((l) => l.href.includes('pretendard-400'))).toBe(true);
        expect(
          koRendered.head.fonts.every((f) => f.role === 'single' || f.role === 'critical'),
        ).toBe(true);

        // `/en` preloads ONLY Poppins 400/600 (2 links — NO Pretendard, NO weight 500!)
        expect(enRendered.head.links).toHaveLength(2);
        expect(enRendered.head.links.every((l) => l.href.includes('poppins-'))).toBe(true);
        expect(enRendered.head.links.some((l) => l.href.includes('poppins-500'))).toBe(false);

        if (sharedConfigBuild) {
          chromeClientDist = clientDist;
          chromeClientFiles = clientFiles;
          chromeKoRendered = koRendered;
          chromeEnRendered = enRendered;
        }
      }

      // Prerender `/` and `/en` into clientDist and verify real browser hydration + Chrome OTS!
      const clientEntryJs = chromeClientFiles.find(
        (f) => f.startsWith('assets/') && f.endsWith('.js') && !f.includes('glyfo-meta-'),
      );
      expect(clientEntryJs).toBeDefined();
      const withClientScript = (html: string): string =>
        html.replace('</body>', `<script type="module" src="/${clientEntryJs}"></script></body>`);
      await writeFile(
        path.join(chromeClientDist, 'index.html'),
        withClientScript(chromeKoRendered!.html),
      );
      await mkdir(path.join(chromeClientDist, 'en'), { recursive: true });
      await writeFile(
        path.join(chromeClientDist, 'en', 'index.html'),
        withClientScript(chromeEnRendered!.html),
      );

      const server = await startStaticServer(chromeClientDist, '/');
      const page = await browser.newPage();
      const failed: string[] = [];
      const badConsole: string[] = [];
      page.on('response', (res) => {
        if (res.status() >= 400) failed.push(`${res.status()} ${res.url()}`);
      });
      page.on('pageerror', (err) => failed.push(err.message));
      page.on('console', (msg) => {
        if (
          (msg.type() === 'error' || msg.type() === 'warning') &&
          (OTS_ERROR_RE.test(msg.text()) || PRELOAD_WARN_RE.test(msg.text()))
        ) {
          badConsole.push(msg.text());
        }
      });
      try {
        await page.goto(server.origin, { waitUntil: 'networkidle' });
        const clientKoHead = await page.evaluate(async () => {
          const g = globalThis as unknown as {
            __GLYFO_CLIENT_HEAD__?: unknown;
            document: {
              fonts: { load(q: string, t?: string): Promise<Array<{ status: string }>> };
            };
          };
          const loaded = await g.document.fonts.load('400 16px "Pretendard"', '가');
          return { head: g.__GLYFO_CLIENT_HEAD__, statuses: loaded.map((f) => f.status) };
        });
        expect(clientKoHead.head).toEqual(chromeKoRendered!.head);
        expect(clientKoHead.statuses.length).toBeGreaterThan(0);
        expect(clientKoHead.statuses.every((s) => s === 'loaded')).toBe(true);

        await page.goto(`${server.origin}/en/index.html`, { waitUntil: 'networkidle' });
        const clientEnHead = await page.evaluate(async () => {
          const g = globalThis as unknown as {
            __GLYFO_CLIENT_HEAD__?: unknown;
            document: {
              fonts: { load(q: string, t?: string): Promise<Array<{ status: string }>> };
            };
          };
          const loaded = await g.document.fonts.load('400 16px "Poppins"', 'AB');
          return { head: g.__GLYFO_CLIENT_HEAD__, statuses: loaded.map((f) => f.status) };
        });
        expect(clientEnHead.head).toEqual(chromeEnRendered!.head);
        expect(clientEnHead.statuses.length).toBeGreaterThan(0);
        expect(clientEnHead.statuses.every((s) => s === 'loaded')).toBe(true);

        expect(failed).toEqual([]);
        expect(badConsole).toEqual([]);
      } finally {
        await page.close();
        await server.close();
      }
    });

    it('resolves nested chunk snapshot imports with subpath base and virtual:glyfo/fonts.css?url without dangling manifest entries', async () => {
      const vite = await loadVite(alias, expectedMajor);
      const rootDir = await makeTempDir();
      await mkdir(path.join(rootDir, 'src', 'nested'), { recursive: true });
      await mkdir(path.join(rootDir, 'fonts'), { recursive: true });

      await Promise.all([
        writeFile(path.join(rootDir, 'fonts', 'GlyfoTest.woff2'), SYNTHETIC_WOFF2),
        writeFile(
          path.join(rootDir, 'src', 'nested', 'lazy-meta.ts'),
          `import fontsCssUrl from 'virtual:glyfo/fonts.css?url';
import { preloadLinks } from 'virtual:glyfo/manifest';
export function readLazyMeta() {
  return { fontsCssUrl, links: preloadLinks() };
}
`,
        ),
        writeFile(
          path.join(rootDir, 'src', 'entry-client.ts'),
          `import fontsCssUrl from 'virtual:glyfo/fonts.css?url';
export const copy = 'A가';
export async function boot() {
  const lazy = await import('./nested/lazy-meta.ts');
  return { entryUrl: fontsCssUrl, lazy: lazy.readLazyMeta() };
}
if (typeof window !== 'undefined') {
  void boot().then((res) => {
    (window as unknown as { __GLYFO_SUB_RES__?: unknown }).__GLYFO_SUB_RES__ = res;
  });
}
`,
        ),
        writeFile(
          path.join(rootDir, 'src', 'entry-server.ts'),
          `import fontsCssUrl from 'virtual:glyfo/fonts.css?url';
import { preloadLinks } from 'virtual:glyfo/manifest';
export function getSsrMeta() {
  return { fontsCssUrl, links: preloadLinks() };
}
`,
        ),
      ]);

      const clientDist = path.join(rootDir, 'dist-client');
      const ssrDist = path.join(rootDir, 'dist-ssr');
      const builder = await vite.createBuilder({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        base: '/sub/',
        environments: {
          client: {
            consumer: 'client',
            build: {
              outDir: clientDist,
              emptyOutDir: true,
              manifest: true,
              rollupOptions: {
                input: path.join(rootDir, 'src', 'entry-client.ts'),
                output: {
                  entryFileNames: '[name].js',
                  chunkFileNames: 'assets/chunks/[name]-[hash].js',
                },
              },
            },
          },
          ssr: {
            consumer: 'server',
            build: {
              outDir: ssrDist,
              emptyOutDir: true,
              ssr: true,
              rollupOptions: { input: path.join(rootDir, 'src', 'entry-server.ts') },
            },
          },
        },
        plugins: [
          glyfo({
            fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2', preload: true }],
            cache: false,
          }),
        ],
      });
      await builder.buildApp();

      const { fontsCss, woff2, files } = await readFontAssets(clientDist);
      expect(fontsCss).toBeDefined();
      expect(woff2).toBeDefined();
      const metaFile = files.find((f) => /^assets\/glyfo-meta-[0-9a-f]+\.js$/.test(f));
      expect(metaFile).toBeDefined();

      // Verify root entry uses ./assets/glyfo-meta-*.js and manifest has zero dangling entries.
      const entryCode = await readFile(path.join(clientDist, 'entry-client.js'), 'utf8');
      expect(entryCode).toContain(`./${metaFile}`);
      const parsedManifest = JSON.parse(
        await readFile(path.join(clientDist, '.vite', 'manifest.json'), 'utf8'),
      ) as Record<string, { file: string; imports?: readonly string[] }>;
      for (const entry of Object.values(parsedManifest)) {
        expect(existsSync(path.join(clientDist, entry.file))).toBe(true);
        for (const imp of entry.imports ?? []) {
          expect(parsedManifest[imp]).toBeDefined();
          expect(existsSync(path.join(clientDist, parsedManifest[imp]!.file))).toBe(true);
        }
      }

      // Load SSR bundle and compare URLs under /sub/
      const ssrFiles = await listFilesRecursive(ssrDist);
      const ssrEntry = ssrFiles.find((f) => f.endsWith('.js') || f.endsWith('.mjs')) as string;
      const ssrMod = (await import(
        /* @vite-ignore */ `${pathToFileURL(path.join(ssrDist, ssrEntry)).href}?t=${Date.now()}`
      )) as {
        getSsrMeta(): { fontsCssUrl: string; links: readonly { href: string }[] };
      };
      const ssrMeta = ssrMod.getSsrMeta();
      expect(ssrMeta.fontsCssUrl).toBe(`/sub/${fontsCss}`);
      expect(ssrMeta.links).toEqual([
        {
          rel: 'preload',
          as: 'font',
          href: `/sub/${woff2}`,
          type: 'font/woff2',
          crossOrigin: 'anonymous',
        },
      ]);

      // Execute root entry + nested lazy chunk in Headless Chrome under /sub/!
      await writeFile(
        path.join(clientDist, 'index.html'),
        `<!doctype html><html><head><link rel="stylesheet" crossorigin href="${ssrMeta.fontsCssUrl}"></head><body><script type="module" src="/sub/entry-client.js"></script></body></html>`,
      );
      const server = await startStaticServer(clientDist, '/sub/');
      const page = await browser.newPage();
      const failed: string[] = [];
      page.on('response', (res) => {
        if (res.status() >= 400) failed.push(`${res.status()} ${res.url()}`);
      });
      page.on('pageerror', (err) => failed.push(err.message));
      try {
        await page.goto(`${server.origin}/sub/`, { waitUntil: 'networkidle' });
        await page.waitForFunction(
          () =>
            (globalThis as unknown as { __GLYFO_SUB_RES__?: unknown }).__GLYFO_SUB_RES__ !==
            undefined,
        );
        const clientRes = await page.evaluate(
          () => (globalThis as unknown as { __GLYFO_SUB_RES__?: unknown }).__GLYFO_SUB_RES__,
        );
        expect(clientRes).toEqual({
          entryUrl: ssrMeta.fontsCssUrl,
          lazy: ssrMeta,
        });
        expect(failed).toEqual([]);
      } finally {
        await page.close();
        await server.close();
      }
    });

    it('serves virtual CSS, ?url middleware, dev manifest MIME types, and HMR font updates in dev SSR', async () => {
      const vite = await loadVite(alias, expectedMajor);
      const rootDir = await makeTempDir();
      await mkdir(path.join(rootDir, 'fonts'), { recursive: true });

      const ttfV1 = (
        await Font.subset(SYNTHETIC_WOFF2, {
          codepoints: [0x0041, 0x0042, 0xac00],
          format: 'sfnt',
        })
      ).bytes;
      const ttfPath = path.join(rootDir, 'fonts', 'DevFont.ttf');
      await writeFile(ttfPath, ttfV1);
      await writeFile(path.join(rootDir, 'fonts', 'LazyOnly.woff2'), SYNTHETIC_WOFF2);

      const server = await vite.createServer({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        base: '/dev-app/',
        server: { host: '127.0.0.1', port: 0 },
        plugins: [
          glyfo({
            fonts: [
              {
                family: 'DevFont',
                src: 'fonts/DevFont.ttf',
                weight: 400,
                fallback: 'ko',
                preload: true,
              },
              {
                family: 'LazyOnly',
                src: 'fonts/LazyOnly.woff2',
                split: { profile: 'ko', critical: false },
                preload: true,
              },
            ],
            cache: false,
          }),
        ],
      });
      await server.listen();
      try {
        const localUrl = server.resolvedUrls?.local[0] as string;

        // 1) Dev virtual CSS queries (?direct, ?inline, plain) and ?url
        const cssMod = await server.transformRequest('virtual:glyfo/fonts.css');
        const cssDirect = await server.transformRequest('virtual:glyfo/fonts.css?direct');
        const cssInline = await server.transformRequest('virtual:glyfo/fonts.css?inline');
        expect(cssMod?.code).toContain('DevFont');
        expect(cssDirect?.code).toContain('@font-face');
        expect(cssDirect?.code).toContain('--glyfo-devfont');
        expect(cssInline?.code).toContain('@font-face');

        const ssrUrlMod = await server.ssrLoadModule('virtual:glyfo/fonts.css?url');
        expect(ssrUrlMod['default']).toBe('/dev-app/@glyfo/fonts.css');

        // 2) HTTP fetch /dev-app/@glyfo/fonts.css middleware
        const cssResp = await fetch(new URL('@glyfo/fonts.css', localUrl));
        expect(cssResp.status).toBe(200);
        expect(cssResp.headers.get('content-type')).toContain('text/css');
        expect(cssResp.headers.get('cache-control')).toBe('no-store');
        const cssBodyV1 = await cssResp.text();
        expect(cssBodyV1).toContain('font-family: "DevFont"');
        expect(cssBodyV1).toContain('size-adjust:');

        // 3) SSR dev manifest exposes original font/ttf MIME, variables, and excludes critical:false faces
        const manifestV1 = await server.ssrLoadModule('virtual:glyfo/manifest');
        expect(manifestV1['cssHref']).toBe('/dev-app/@glyfo/fonts.css');
        expect(manifestV1['variables']).toEqual({ DevFont: '--glyfo-devfont' });
        const devFonts = manifestV1['fonts'] as readonly {
          family: string;
          type: string;
          href: string;
          role: string;
        }[];
        expect(devFonts).toHaveLength(1);
        expect(devFonts[0]?.family).toBe('DevFont');
        expect(devFonts[0]?.type).toBe('font/ttf');
        expect(devFonts[0]?.role).toBe('single');
        const preloadFn = manifestV1['preloadLinks'] as (
          filter?: Record<string, unknown>,
        ) => readonly { href: string; type: string }[];
        expect(preloadFn()).toEqual([
          {
            rel: 'preload',
            as: 'font',
            href: devFonts[0]?.href,
            type: 'font/ttf',
            crossOrigin: 'anonymous',
          },
        ]);

        // 4) Edit font on disk -> watcher invalidates fallback cache + virtual modules + bumps ?v=N
        // (Linux inotify may fire its own 'change' event on writeFile in addition to manual emit.)
        const ttfV2 = scaleSfntMetricsForClsTest(ttfV1, 1.35, 1.25);
        await writeFile(ttfPath, ttfV2);
        server.watcher.emit('change', ttfPath);

        const ssrUrlModV2 = await server.ssrLoadModule('virtual:glyfo/fonts.css?url');
        const cssUrlV2 = ssrUrlModV2['default'] as string;
        expect(cssUrlV2).toMatch(/^\/dev-app\/@glyfo\/fonts\.css\?v=[1-9]\d*$/);
        expect(cssUrlV2).not.toBe(ssrUrlMod['default']);
        const revQuery = cssUrlV2.slice(cssUrlV2.indexOf('?'));

        const cssBodyV2 = await (
          await fetch(new URL(`@glyfo/fonts.css${revQuery}`, localUrl))
        ).text();
        expect(cssBodyV2).toContain(revQuery);
        expect(cssBodyV2).not.toBe(cssBodyV1);

        const manifestV2 = await server.ssrLoadModule('virtual:glyfo/manifest');
        expect(manifestV2['cssHref']).toBe(cssUrlV2);
      } finally {
        await server.close();
      }
    });
  });

  it('supports injectHtml control, MPA ?url isolation, inlineCss virtual warning, and lazy-only virtual CSS warning', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await mkdir(path.join(rootDir, 'src'), { recursive: true });
    await mkdir(path.join(rootDir, 'fonts'), { recursive: true });
    await writeFile(path.join(rootDir, 'fonts', 'GlyfoTest.woff2'), SYNTHETIC_WOFF2);

    // 1) injectHtml: false disables both dev transformIndexHtml and prod HTML injection
    await writeFile(
      path.join(rootDir, 'index.html'),
      `<!doctype html><html><head><title>A</title></head><body><script type="module" src="/src/plain.ts"></script></body></html>`,
    );
    await writeFile(path.join(rootDir, 'src', 'plain.ts'), `export const text = 'A가';\n`);

    await withDevServer(
      vite,
      rootDir,
      {
        plugins: [
          glyfo({
            fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
            injectHtml: false,
          }),
        ],
      },
      async (localUrl) => {
        const html = await (await fetch(localUrl)).text();
        expect(html).not.toContain('data-glyfo-dev');
      },
    );

    const noInjectDist = path.join(rootDir, 'dist-no-inject');
    await buildSpa(vite, rootDir, noInjectDist, {
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          injectHtml: false,
          cache: false,
        }),
      ],
    });
    const noInjectHtml = await readFile(path.join(noInjectDist, 'index.html'), 'utf8');
    expect(noInjectHtml).not.toContain('fonts-');
    expect((await readFontAssets(noInjectDist)).fontsCss).toBeDefined();

    // 2) SPA importing virtual:glyfo/fonts.css gets exactly one <link rel="stylesheet">,
    // and inlineCss: true warns & falls back to external stylesheet.
    await writeFile(
      path.join(rootDir, 'src', 'spa-virtual.ts'),
      `import 'virtual:glyfo/fonts.css';\nexport const text = 'A가';\n`,
    );
    await writeFile(
      path.join(rootDir, 'spa-virtual.html'),
      `<!doctype html><html><head><title>A</title></head><body><script type="module" src="/src/spa-virtual.ts"></script></body></html>`,
    );
    const spaVirtualWarnings: string[] = [];
    const spaVirtualDist = path.join(rootDir, 'dist-spa-virtual');
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: {
        outDir: spaVirtualDist,
        emptyOutDir: true,
        rollupOptions: {
          input: path.join(rootDir, 'spa-virtual.html'),
          onwarn(warning: { message: string }) {
            spaVirtualWarnings.push(warning.message);
          },
        },
      },
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          inlineCss: true,
          cache: false,
        }),
      ],
    });
    const spaVirtualHtml = await readFile(path.join(spaVirtualDist, 'spa-virtual.html'), 'utf8');
    expect(spaVirtualHtml.match(/rel="stylesheet"/g)).toHaveLength(1);
    expect(spaVirtualHtml).not.toContain('data-glyfo');
    expect(
      spaVirtualWarnings.some((w) =>
        w.includes('inlineCss is enabled, but virtual CSS modules require an external stylesheet'),
      ),
    ).toBe(true);

    // 3) MPA: pageA uses virtual:glyfo/fonts.css?url (consumer owns link), pageB uses neither (auto-injected!)
    await writeFile(
      path.join(rootDir, 'src', 'page-a.ts'),
      `import cssUrl from 'virtual:glyfo/fonts.css?url';\nconsole.log('A가', cssUrl);\n`,
    );
    await writeFile(path.join(rootDir, 'src', 'page-b.ts'), `console.log('A가');\n`);
    await writeFile(
      path.join(rootDir, 'page-a.html'),
      `<!doctype html><html><head><title>A</title></head><body><script type="module" src="/src/page-a.ts"></script></body></html>`,
    );
    await writeFile(
      path.join(rootDir, 'page-b.html'),
      `<!doctype html><html><head><title>B</title></head><body><script type="module" src="/src/page-b.ts"></script></body></html>`,
    );
    const mpaDist = path.join(rootDir, 'dist-mpa');
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: {
        outDir: mpaDist,
        emptyOutDir: true,
        rollupOptions: {
          input: {
            a: path.join(rootDir, 'page-a.html'),
            b: path.join(rootDir, 'page-b.html'),
          },
        },
      },
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          cache: false,
        }),
      ],
    });
    const pageAHtml = await readFile(path.join(mpaDist, 'page-a.html'), 'utf8');
    const pageBHtml = await readFile(path.join(mpaDist, 'page-b.html'), 'utf8');
    expect(pageAHtml).not.toContain('rel="stylesheet"');
    expect(pageBHtml).toContain('rel="stylesheet"');

    // 4) Lazy-only dynamic import of virtual:glyfo/fonts.css warns and does not mutate lazy chunk metadata
    await writeFile(
      path.join(rootDir, 'src', 'lazy-css.ts'),
      `import 'virtual:glyfo/fonts.css';\nexport const lazyText = 'A가';\n`,
    );
    await writeFile(
      path.join(rootDir, 'src', 'lazy-entry.ts'),
      `console.log(() => import('./lazy-css.ts'));\n`,
    );
    const lazyWarnings: string[] = [];
    const lazyCaptured: string[] = [];
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: {
        outDir: path.join(rootDir, 'dist-lazy-only'),
        emptyOutDir: true,
        rollupOptions: {
          input: path.join(rootDir, 'src', 'lazy-entry.ts'),
          onwarn(warning: { message: string }) {
            lazyWarnings.push(warning.message);
          },
        },
      },
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          cache: false,
        }),
        {
          name: 'inspect-lazy-css',
          enforce: 'post',
          generateBundle(
            _opts: unknown,
            bundle: Record<
              string,
              { type: string; isEntry?: boolean; viteMetadata?: { importedCss?: Set<string> } }
            >,
          ) {
            for (const item of Object.values(bundle)) {
              if (item.type === 'chunk') {
                lazyCaptured.push(...Array.from(item.viteMetadata?.importedCss ?? []));
              }
            }
          },
        },
      ],
    });
    expect(
      lazyWarnings.some((w) => w.includes('only imported in dynamically imported chunk')),
    ).toBe(true);
    expect(lazyCaptured).toEqual([]);
  });

  it('handles repeated rebuilds without stale snapshots, SSR-before-client errors, empty font snapshots, and CDN renderBuiltUrl', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await mkdir(path.join(rootDir, 'src'), { recursive: true });
    await mkdir(path.join(rootDir, 'fonts'), { recursive: true });
    await writeFile(path.join(rootDir, 'fonts', 'GlyfoTest.woff2'), SYNTHETIC_WOFF2);
    await writeFile(
      path.join(rootDir, 'src', 'client.ts'),
      `import { cssHref, preloadLinks } from 'virtual:glyfo/manifest';\nconsole.log('A', cssHref, preloadLinks());\n`,
    );
    await writeFile(
      path.join(rootDir, 'src', 'server.ts'),
      `import { cssHref, preloadLinks } from 'virtual:glyfo/manifest';\nexport function info() { return { cssHref, links: preloadLinks() }; }\n`,
    );
    await writeFile(
      path.join(rootDir, 'src', 'server-side-effect.ts'),
      `import 'virtual:glyfo/fonts.css';\nexport const ok = true;\n`,
    );

    // 1) Reused plugin across two Client->SSR builds reflects updated font hash on build #2
    const sharedPlugin = glyfo({
      fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2', preload: true }],
      cache: false,
    });
    const runBuilder = async (tag: string) => {
      const cDist = path.join(rootDir, `dist-c-${tag}`);
      const sDist = path.join(rootDir, `dist-s-${tag}`);
      const builder = await vite.createBuilder({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        environments: {
          client: {
            consumer: 'client',
            build: {
              outDir: cDist,
              emptyOutDir: true,
              rollupOptions: { input: path.join(rootDir, 'src', 'client.ts') },
            },
          },
          ssr: {
            consumer: 'server',
            build: {
              outDir: sDist,
              emptyOutDir: true,
              ssr: true,
              rollupOptions: { input: path.join(rootDir, 'src', 'server.ts') },
            },
          },
        },
        plugins: [sharedPlugin],
      });
      await builder.buildApp();
      const ssrFile = (await listFilesRecursive(sDist)).find(
        (f) => f.endsWith('.js') || f.endsWith('.mjs'),
      ) as string;
      const mod = (await import(
        /* @vite-ignore */ `${pathToFileURL(path.join(sDist, ssrFile)).href}?t=${tag}`
      )) as {
        info(): { cssHref: string; links: readonly { href: string }[] };
      };
      return mod.info();
    };

    const run1 = await runBuilder('1');
    // Identical rebuild keeps WOFF2 and CSS hashes identical (random snapshot ID must not leak into Codepoints.extract).
    const run1Repeat = await runBuilder('1b');
    expect(run1Repeat.cssHref).toBe(run1.cssHref);
    expect(run1Repeat.links).toEqual(run1.links);

    await writeFile(
      path.join(rootDir, 'src', 'client.ts'),
      `import { cssHref, preloadLinks } from 'virtual:glyfo/manifest';\nconsole.log('AB가', cssHref, preloadLinks());\n`,
    );
    const run2 = await runBuilder('2');
    expect(run2.cssHref).not.toBe(run1.cssHref);
    expect(run2.links[0]?.href).not.toBe(run1.links[0]?.href);

    // 2) SSR-before-client throws actionable error when importing virtual:glyfo/manifest,
    // while side-effect virtual:glyfo/fonts.css in SSR succeeds without prior client build.
    await expect(
      vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: {
          outDir: path.join(rootDir, 'dist-ssr-only-fail'),
          emptyOutDir: true,
          ssr: true,
          rollupOptions: { input: path.join(rootDir, 'src', 'server.ts') },
        },
        plugins: [
          glyfo({
            fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
            cache: false,
          }),
        ],
      }),
    ).rejects.toThrow(/before the client build has completed/);

    await expect(
      vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: {
          outDir: path.join(rootDir, 'dist-ssr-only-ok'),
          emptyOutDir: true,
          ssr: true,
          rollupOptions: { input: path.join(rootDir, 'src', 'server-side-effect.ts') },
        },
        plugins: [
          glyfo({
            fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
            cache: false,
          }),
        ],
      }),
    ).resolves.toBeDefined();

    // 3) Empty fonts: [] with virtual:glyfo/manifest still emits valid empty snapshot .js
    const emptyClientDist = path.join(rootDir, 'dist-empty-c');
    const emptySsrDist = path.join(rootDir, 'dist-empty-s');
    const emptyBuilder = await vite.createBuilder({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      environments: {
        client: {
          consumer: 'client',
          build: {
            outDir: emptyClientDist,
            emptyOutDir: true,
            rollupOptions: { input: path.join(rootDir, 'src', 'client.ts') },
          },
        },
        ssr: {
          consumer: 'server',
          build: {
            outDir: emptySsrDist,
            emptyOutDir: true,
            ssr: true,
            rollupOptions: { input: path.join(rootDir, 'src', 'server.ts') },
          },
        },
      },
      plugins: [glyfo({ fonts: [], cache: false })],
    });
    await emptyBuilder.buildApp();
    const emptyFiles = await listFilesRecursive(emptyClientDist);
    const emptyMetaFile = emptyFiles.find((f) => /^assets\/glyfo-meta-[0-9a-f]+\.js$/.test(f));
    expect(emptyMetaFile).toBeDefined();
    const emptySsrFile = (await listFilesRecursive(emptySsrDist)).find(
      (f) => f.endsWith('.js') || f.endsWith('.mjs'),
    ) as string;
    const emptySsrMod = (await import(
      /* @vite-ignore */ `${pathToFileURL(path.join(emptySsrDist, emptySsrFile)).href}?t=empty`
    )) as {
      info(): { cssHref: string | null; links: readonly unknown[] };
    };
    expect(emptySsrMod.info()).toEqual({ cssHref: null, links: [] });

    // 4) Host-sensitive CDN experimental.renderBuiltUrl reconciles virtual:glyfo/manifest URLs
    const cdnClientDist = path.join(rootDir, 'dist-cdn-c');
    const cdnSsrDist = path.join(rootDir, 'dist-cdn-s');
    const cdnBuilder = await vite.createBuilder({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      experimental: {
        renderBuiltUrl(filename: string, { hostType }: { hostType: string }) {
          if (hostType === 'css') {
            return `https://cdn.example.com/static/${filename}`;
          }
          return `https://cdn.example.com/static/${filename}`;
        },
      },
      environments: {
        client: {
          consumer: 'client',
          build: {
            outDir: cdnClientDist,
            emptyOutDir: true,
            rollupOptions: { input: path.join(rootDir, 'src', 'client.ts') },
          },
        },
        ssr: {
          consumer: 'server',
          build: {
            outDir: cdnSsrDist,
            emptyOutDir: true,
            ssr: true,
            rollupOptions: { input: path.join(rootDir, 'src', 'server.ts') },
          },
        },
      },
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2', preload: true }],
          cache: false,
        }),
      ],
    });
    await cdnBuilder.buildApp();
    const { fontsCss: cdnCss, woff2: cdnWoff2 } = await readFontAssets(cdnClientDist);
    const cdnSsrFile = (await listFilesRecursive(cdnSsrDist)).find(
      (f) => f.endsWith('.js') || f.endsWith('.mjs'),
    ) as string;
    const cdnSsrMod = (await import(
      /* @vite-ignore */ `${pathToFileURL(path.join(cdnSsrDist, cdnSsrFile)).href}?t=cdn`
    )) as {
      info(): { cssHref: string; links: readonly { href: string }[] };
    };
    const cdnInfo = cdnSsrMod.info();
    expect(cdnInfo.cssHref).toBe(`https://cdn.example.com/static/${cdnCss}`);
    expect(cdnInfo.links[0]?.href).toBe(`https://cdn.example.com/static/${cdnWoff2}`);
  });

  it('serves real dev snapshots before configureServer (Cloudflare/Vitest), memoizes fallback warnings, and invalidates on font HMR', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await mkdir(path.join(rootDir, 'fonts'), { recursive: true });

    const ttfV1 = (
      await Font.subset(SYNTHETIC_WOFF2, {
        codepoints: [0x0041, 0x0042, 0xac00],
        format: 'sfnt',
      })
    ).bytes;
    const ttfPath = path.join(rootDir, 'fonts', 'EarlyDev.ttf');
    await writeFile(ttfPath, ttfV1);

    const warnLogs: string[] = [];
    const customLogger = {
      info: () => undefined,
      warn: (msg: string) => {
        warnLogs.push(msg);
      },
      warnOnce: (msg: string) => {
        warnLogs.push(msg);
      },
      error: () => undefined,
      clearScreen: () => undefined,
      hasErrorLogged: () => false,
      hasWarned: false,
    };

    let earlyManifest: Record<string, unknown> | undefined;
    let earlyCssCode = '';
    const earlyBootPlugin = {
      name: 'cloudflare-like-early-boot',
      enforce: 'pre' as const,
      async configureServer(srv: ViteServerLike) {
        // Simulates @cloudflare/vite-plugin starting workerd and loading virtual modules
        // BEFORE glyfo's enforce:'post' configureServer has executed.
        earlyManifest = await srv.ssrLoadModule('virtual:glyfo/manifest');
        earlyCssCode = (await srv.transformRequest('virtual:glyfo/fonts.css?direct'))?.code ?? '';
      },
    };

    const server = await vite.createServer({
      configFile: false,
      root: rootDir,
      customLogger,
      server: { host: '127.0.0.1', port: 0 },
      plugins: [
        earlyBootPlugin,
        glyfo({
          fonts: [
            {
              family: 'EarlyDev',
              src: 'fonts/EarlyDev.ttf',
              weight: '100 900',
              unicodeRange: UnicodeRange.latin,
              fallback: 'latin',
              preload: true,
              tags: ['Latin', ' latin '],
            },
          ],
          cache: false,
        }),
      ],
    });
    await server.listen();
    try {
      const localUrl = server.resolvedUrls?.local[0] as string;

      // Early load() before glyfo.configureServer must return real populated dev metadata!
      expect(earlyManifest?.['cssHref']).toBe('/@glyfo/fonts.css');
      const earlyFonts = earlyManifest?.['fonts'] as readonly {
        family: string;
        tags: readonly string[];
        unicodeRange?: string;
        href: string;
      }[];
      expect(earlyFonts).toHaveLength(1);
      expect(earlyFonts[0]?.family).toBe('EarlyDev');
      expect(earlyFonts[0]?.tags).toEqual(['Latin']);
      expect(earlyFonts[0]?.unicodeRange).toBe(UnicodeRange.latin);
      expect(earlyCssCode).toContain('font-family: "EarlyDev"');

      const warnCountAfterBoot = warnLogs.filter((w) => w.includes('[glyfo]')).length;
      expect(warnCountAfterBoot).toBeGreaterThan(0);

      // Repeated reads across load(), HTTP middleware, and SSR must reuse memoized snapshot
      // so fallback calibration warnings do NOT repeat on subsequent requests.
      await server.ssrLoadModule('virtual:glyfo/manifest');
      await server.transformRequest('virtual:glyfo/fonts.css');
      const cssResp1 = await fetch(new URL('@glyfo/fonts.css', localUrl));
      expect(cssResp1.status).toBe(200);
      const cssBody1 = await cssResp1.text();
      await fetch(new URL('@glyfo/fonts.css', localUrl));
      const warnCountBeforeEdit = warnLogs.filter((w) => w.includes('[glyfo]')).length;
      expect(warnCountBeforeEdit).toBe(warnCountAfterBoot);

      // Font edit invalidates the memoized snapshot and refreshes metrics/revision
      await writeFile(ttfPath, scaleSfntMetricsForClsTest(ttfV1, 1.35, 1.25));
      server.watcher.emit('change', ttfPath);
      const afterManifest = await server.ssrLoadModule('virtual:glyfo/manifest');
      const nextCssHref = afterManifest['cssHref'] as string;
      expect(nextCssHref).toMatch(/^\/@glyfo\/fonts\.css\?v=[1-9]\d*$/);
      const cssBody2 = await (await fetch(new URL(nextCssHref.slice(1), localUrl))).text();
      expect(cssBody2).not.toBe(cssBody1);
    } finally {
      await server.close();
    }

    // Vitest-like lifecycle: configResolved -> resolveId/load with NO configureServer ever called.
    const vitestPlugin = glyfo({
      fonts: [{ family: 'EarlyDev', src: 'fonts/EarlyDev.ttf', preload: true, tags: ['latin'] }],
      cache: false,
    });
    const configResolved =
      typeof vitestPlugin.configResolved === 'function'
        ? vitestPlugin.configResolved
        : vitestPlugin.configResolved?.handler;
    const loadHook =
      typeof vitestPlugin.load === 'function' ? vitestPlugin.load : vitestPlugin.load?.handler;
    expect(configResolved).toBeDefined();
    expect(loadHook).toBeDefined();
    await configResolved?.call(
      {} as never,
      {
        command: 'serve',
        root: rootDir,
        base: '/',
        logger: customLogger,
      } as never,
    );
    const vitestSnapCode = await loadHook?.call({} as never, '\0glyfo:internal-snapshot.js', {
      ssr: true,
    } as never);
    expect(typeof vitestSnapCode).toBe('string');
    const parsedVitestSnap = JSON.parse(
      (vitestSnapCode as string).replace(/^export default /, '').replace(/;\n$/, ''),
    ) as {
      cssHref: string | null;
      fonts: readonly { family: string; tags: readonly string[] }[];
    };
    expect(parsedVitestSnap.cssHref).toBe('/@glyfo/fonts.css');
    expect(parsedVitestSnap.fonts).toHaveLength(1);
    expect(parsedVitestSnap.fonts[0]?.family).toBe('EarlyDev');
    expect(parsedVitestSnap.fonts[0]?.tags).toEqual(['latin']);
  });

  it.each([
    ['vite6', '6'],
    ['vite7', '7'],
    ['vite8', '8'],
  ] as const)(
    '%s emits ?url-only fonts/CSS/snapshot.js in glyfo:register for downstream SW plugins and skips unlinked offline.html',
    async (alias, expectedMajor) => {
      const vite = await loadVite(alias, expectedMajor);
      const rootDir = await makeTempDir();
      await mkdir(path.join(rootDir, 'src'), { recursive: true });
      await mkdir(path.join(rootDir, 'fonts'), { recursive: true });
      await writeFile(path.join(rootDir, 'fonts', 'GlyfoTest.woff2'), SYNTHETIC_WOFF2);
      await writeFile(
        path.join(rootDir, 'src', 'app-url-only.ts'),
        `import fontsCssUrl from 'virtual:glyfo/fonts.css?url';\nconsole.log('A가', fontsCssUrl);\n`,
      );
      await writeFile(path.join(rootDir, 'src', 'plain-mpa.ts'), `console.log('A가');\n`);
      await writeFile(
        path.join(rootDir, 'plain.html'),
        `<!doctype html><html><head><title>Plain</title></head><body><script type="module" src="/src/plain-mpa.ts"></script></body></html>`,
      );

      const offlineHtmlOriginal = `<!doctype html><html><head><title>Offline</title></head><body><h1>Offline</h1></body></html>`;
      const downstreamSaw: string[] = [];

      const distDir = path.join(rootDir, 'dist-sw');
      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: {
          outDir: distDir,
          emptyOutDir: true,
          manifest: true,
          rollupOptions: {
            input: {
              app: path.join(rootDir, 'src', 'app-url-only.ts'),
              plain: path.join(rootDir, 'plain.html'),
            },
          },
        },
        plugins: [
          {
            name: 'emit-standalone-offline-html',
            generateBundle(this: {
              emitFile: (asset: { type: 'asset'; fileName: string; source: string }) => string;
            }) {
              this.emitFile({
                type: 'asset',
                fileName: 'offline.html',
                source: offlineHtmlOriginal,
              });
            },
          },
          {
            name: 'downstream-sw-manifest',
            enforce: 'post',
            generateBundle(_opts: unknown, bundle: Record<string, unknown>) {
              downstreamSaw.push(...Object.keys(bundle));
            },
          },
          glyfo({
            fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2', preload: true }],
            cache: false,
          }),
        ],
      });

      const { fontsCss, woff2, files } = await readFontAssets(distDir);
      expect(fontsCss).toBeDefined();
      expect(woff2).toBeDefined();
      const metaFile = files.find((f) => /^assets\/glyfo-meta-[0-9a-f]+\.js$/.test(f));
      expect(metaFile).toBeDefined();

      // Downstream normal-order enforce:'post' SW plugin saw CSS, WOFF2, AND glyfo-meta-*.js!
      expect(downstreamSaw).toContain(fontsCss);
      expect(downstreamSaw).toContain(woff2);
      expect(downstreamSaw).toContain(metaFile);

      // Standalone offline.html (no client entry <script src>) must NOT be mutated!
      expect(await readFile(path.join(distDir, 'offline.html'), 'utf8')).toBe(offlineHtmlOriginal);
      // Plain MPA entry HTML still receives automatic stylesheet injection!
      const plainHtml = await readFile(path.join(distDir, 'plain.html'), 'utf8');
      expect(plainHtml).toContain(`/${fontsCss}`);

      // Verify manifest integrity (zero dangling imports)
      const parsedManifest = JSON.parse(
        await readFile(path.join(distDir, '.vite', 'manifest.json'), 'utf8'),
      ) as Record<string, { file: string; imports?: readonly string[] }>;
      for (const entry of Object.values(parsedManifest)) {
        expect(existsSync(path.join(distDir, entry.file))).toBe(true);
        for (const imp of entry.imports ?? []) {
          expect(parsedManifest[imp]).toBeDefined();
          expect(existsSync(path.join(distDir, parsedManifest[imp]!.file))).toBe(true);
        }
      }
    },
  );

  it('supports FontFace.tags, FontAsset.unicodeRange, PreloadFilter.tag, prod dev-code stripping, and cssMinify control', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await mkdir(path.join(rootDir, 'src'), { recursive: true });
    await mkdir(path.join(rootDir, 'fonts'), { recursive: true });

    const baseTtf = (
      await Font.subset(SYNTHETIC_WOFF2, {
        codepoints: [0x0041, 0x0042, 0xac00],
        format: 'sfnt',
      })
    ).bytes;
    const sliceA = (
      await Font.subset(scaleSfntMetricsForClsTest(baseTtf, 1.0, 1.0), {
        codepoints: [0x0041, 0x0042],
        format: 'woff2',
      })
    ).bytes;
    const sliceB = (
      await Font.subset(scaleSfntMetricsForClsTest(baseTtf, 1.08, 1.0), {
        codepoints: [0x0041, 0x0042, 0xac00],
        format: 'woff2',
      })
    ).bytes;

    await Promise.all([
      writeFile(path.join(rootDir, 'fonts', 'geist-latin.woff2'), sliceA),
      writeFile(path.join(rootDir, 'fonts', 'geist-ko.woff2'), sliceB),
      writeFile(
        path.join(rootDir, 'src', 'client-tags.ts'),
        `import 'virtual:glyfo/fonts.css';
import { fonts, preloadLinks } from 'virtual:glyfo/manifest';
console.log('AB가', fonts, preloadLinks({ family: 'Geist', tag: 'latin' }));
`,
      ),
      writeFile(
        path.join(rootDir, 'src', 'server-tags.ts'),
        `import { fonts, preloadLinks } from 'virtual:glyfo/manifest';
export function inspect() {
  return {
    fonts,
    latinOnly: preloadLinks({ family: 'Geist', tag: 'LATIN' }),
    bothSlices: preloadLinks({ family: 'Geist', tag: ['latin', 'ko'] }),
    emptyTag: preloadLinks({ family: 'Geist', tag: [] }),
  };
}
`,
      ),
    ]);

    const fontsConfig: readonly glyfo.FontFace[] = [
      {
        family: 'Geist',
        src: 'fonts/geist-latin.woff2',
        weight: '100 900',
        style: 'oblique 10deg',
        unicodeRange: UnicodeRange.latin,
        preload: true,
        tags: ['Latin', ' latin ', ''],
      },
      {
        family: 'Geist',
        src: 'fonts/geist-ko.woff2',
        weight: '100 900',
        split: 'ko',
        preload: true,
        tags: ['ko'],
      },
    ];

    // 1) Default prod build (cssMinify enabled)
    const minClientDist = path.join(rootDir, 'dist-min-c');
    const minSsrDist = path.join(rootDir, 'dist-min-s');
    const minBuilder = await vite.createBuilder({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      environments: {
        client: {
          consumer: 'client',
          build: {
            outDir: minClientDist,
            emptyOutDir: true,
            rollupOptions: { input: path.join(rootDir, 'src', 'client-tags.ts') },
          },
        },
        ssr: {
          consumer: 'server',
          build: {
            outDir: minSsrDist,
            emptyOutDir: true,
            ssr: true,
            rollupOptions: { input: path.join(rootDir, 'src', 'server-tags.ts') },
          },
        },
      },
      plugins: [glyfo({ fonts: fontsConfig, cache: false })],
    });
    await minBuilder.buildApp();

    // Verify minified CSS preserves weight range, oblique angle, and strips newlines/indent
    const { fontsCss: minCssFile, files: minClientFiles } = await readFontAssets(minClientDist);
    expect(minCssFile).toBeDefined();
    const minCssText = await readFile(path.join(minClientDist, minCssFile as string), 'utf8');
    expect(minCssText).not.toContain('\n');
    expect(minCssText).toContain('font-weight:100 900');
    expect(minCssText).toContain('font-style:oblique 10deg');
    expect(minCssText).toContain('@font-face{font-family:"Geist";');

    // Verify prod client & SSR bundles strip dev warning runtime code
    const clientJsFiles = minClientFiles.filter((f) => f.endsWith('.js'));
    for (const jsFile of clientJsFiles) {
      const code = await readFile(path.join(minClientDist, jsFile), 'utf8');
      expect(code).not.toContain('glyfo.devPreloadWarned');
      expect(code).not.toContain('returned no links because no font faces');
    }
    const ssrFile = (await listFilesRecursive(minSsrDist)).find(
      (f) => f.endsWith('.js') || f.endsWith('.mjs'),
    ) as string;
    const ssrRawCode = await readFile(path.join(minSsrDist, ssrFile), 'utf8');
    expect(ssrRawCode).not.toContain('glyfo.devPreloadWarned');
    expect(ssrRawCode).not.toContain('returned no links because no font faces');

    // Verify tags, unicodeRange (both single & split critical), and tag filtering
    const ssrMod = (await import(
      /* @vite-ignore */ `${pathToFileURL(path.join(minSsrDist, ssrFile)).href}?t=tags`
    )) as {
      inspect(): {
        fonts: readonly {
          family: string;
          role: string;
          tags: readonly string[];
          unicodeRange?: string;
          href: string;
        }[];
        latinOnly: readonly { href: string }[];
        bothSlices: readonly { href: string }[];
        emptyTag: readonly { href: string }[];
      };
    };
    const res = ssrMod.inspect();
    expect(res.fonts).toHaveLength(2);
    expect(res.fonts[0]?.tags).toEqual(['Latin']);
    expect(res.fonts[0]?.unicodeRange).toBe(UnicodeRange.latin);
    expect(res.fonts[1]?.role).toBe('critical');
    expect(res.fonts[1]?.tags).toEqual(['ko']);
    expect(res.fonts[1]?.unicodeRange).toBeDefined();
    expect(res.latinOnly).toHaveLength(1);
    expect(res.latinOnly[0]?.href).toContain('geist-latin-');
    expect(res.bothSlices).toHaveLength(2);
    expect(res.emptyTag).toEqual([]);

    // 2) cssMinify: false preserves pretty-printed multi-line CSS
    const unminDist = path.join(rootDir, 'dist-unmin');
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: {
        outDir: unminDist,
        emptyOutDir: true,
        cssMinify: false,
        rollupOptions: { input: path.join(rootDir, 'src', 'client-tags.ts') },
      },
      plugins: [glyfo({ fonts: fontsConfig, cache: false })],
    });
    const { fontsCss: unminCssFile } = await readFontAssets(unminDist);
    const unminCssText = await readFile(path.join(unminDist, unminCssFile as string), 'utf8');
    expect(unminCssText).toContain('@font-face {\n  font-family: "Geist";');
  });
});

function scaleSfntMetricsForClsTest(
  ttfBytes: Uint8Array,
  widthScale: number,
  verticalScale: number,
): Uint8Array {
  const buf = Buffer.from(ttfBytes);
  const numTables = buf.readUInt16BE(4);
  const tables = new Map<
    string,
    { readonly recOff: number; readonly offset: number; readonly length: number }
  >();
  for (let i = 0; i < numTables; i += 1) {
    const recOff = 12 + i * 16;
    const tag = buf.subarray(recOff, recOff + 4).toString('ascii');
    tables.set(tag, {
      recOff,
      offset: buf.readUInt32BE(recOff + 8),
      length: buf.readUInt32BE(recOff + 12),
    });
  }

  const hhea = tables.get('hhea');
  const hmtx = tables.get('hmtx');
  const os2 = tables.get('OS/2');
  const head = tables.get('head');
  if (!hhea || !hmtx || !head) {
    throw new Error('Expected hhea, hmtx, and head tables in TTF fixture.');
  }

  const clampI16 = (v: number): number => Math.max(-32768, Math.min(32767, Math.round(v)));
  const clampU16 = (v: number): number => Math.max(0, Math.min(65535, Math.round(v)));

  // Scale hhea ascender / descender.
  const hheaAsc = buf.readInt16BE(hhea.offset + 4);
  const hheaDesc = buf.readInt16BE(hhea.offset + 6);
  buf.writeInt16BE(clampI16(hheaAsc * verticalScale), hhea.offset + 4);
  buf.writeInt16BE(clampI16(hheaDesc * verticalScale), hhea.offset + 6);

  // Scale hmtx horizontal advance widths.
  const numHMetrics = buf.readUInt16BE(hhea.offset + 34);
  let maxAdv = 0;
  for (let i = 0; i < numHMetrics; i += 1) {
    const advOff = hmtx.offset + i * 4;
    const scaled = clampU16(buf.readUInt16BE(advOff) * widthScale);
    buf.writeUInt16BE(scaled, advOff);
    if (scaled > maxAdv) maxAdv = scaled;
  }
  buf.writeUInt16BE(maxAdv, hhea.offset + 10);

  // Scale OS/2 vertical metrics when present.
  if (os2 !== undefined && os2.length >= 78) {
    buf.writeInt16BE(clampI16(buf.readInt16BE(os2.offset + 68) * verticalScale), os2.offset + 68);
    buf.writeInt16BE(clampI16(buf.readInt16BE(os2.offset + 70) * verticalScale), os2.offset + 70);
    buf.writeUInt16BE(clampU16(buf.readUInt16BE(os2.offset + 74) * verticalScale), os2.offset + 74);
    buf.writeUInt16BE(clampU16(buf.readUInt16BE(os2.offset + 76) * verticalScale), os2.offset + 76);
  }

  // Zero head.checkSumAdjustment before recomputing table and whole-font checksums.
  buf.writeUInt32BE(0, head.offset + 8);
  const tableChecksum = (offset: number, length: number): number => {
    let sum = 0;
    const padded = (length + 3) & ~3;
    for (let pos = 0; pos < padded; pos += 4) {
      const b0 = pos < length ? (buf[offset + pos] ?? 0) : 0;
      const b1 = pos + 1 < length ? (buf[offset + pos + 1] ?? 0) : 0;
      const b2 = pos + 2 < length ? (buf[offset + pos + 2] ?? 0) : 0;
      const b3 = pos + 3 < length ? (buf[offset + pos + 3] ?? 0) : 0;
      sum = (sum + (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)) >>> 0;
    }
    return sum;
  };
  for (const entry of tables.values()) {
    buf.writeUInt32BE(tableChecksum(entry.offset, entry.length), entry.recOff + 4);
  }
  const fullSum = tableChecksum(0, buf.length);
  buf.writeUInt32BE((0xb1b0afba - fullSum) >>> 0, head.offset + 8);
  return new Uint8Array(buf);
}
