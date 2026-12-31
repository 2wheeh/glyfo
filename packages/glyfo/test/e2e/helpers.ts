import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chromium, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, expect } from 'vite-plus/test';

import type { Font } from '../../src/index.ts';
import { glyfo } from '../../src/vite/index.ts';
import { createTempDirTracker, SYNTHETIC_WOFF2 } from '../fixtures.ts';
import { CHROME_WS_ENDPOINT_ENV, findChromeExecutable } from './globalSetup.ts';

const testDir = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(testDir, '../../../..');
export const pretendardPath = path.join(repoRoot, '.fixtures', 'fonts', 'PretendardVariable.ttf');
export const OTS_ERROR_RE =
  /OTS|Failed to decode downloaded font|rejected by sanitizer|invalid sfnt/i;
export const PRELOAD_WARN_RE = /preloaded using link preload|credentials mode|CORS/i;
export const DEFAULT_FONTS: readonly glyfo.FontFace[] = [
  { family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' },
];
export const VITE_VERSIONS = [
  ['vite6', '6'],
  ['vite7', '7'],
  ['vite8', '8'],
] as const;

export const MIME_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
};

export interface ViteServerLike {
  listen(): Promise<void>;
  close(): Promise<void>;
  resolvedUrls: { local: string[]; network: string[] } | null;
  transformRequest(url: string, options?: { ssr?: boolean }): Promise<{ code: string } | null>;
  ssrLoadModule(url: string): Promise<Record<string, unknown>>;
  watcher: { emit(event: string, filePath: string): void };
}

export interface ViteBuilderLike {
  environments: Record<string, { manifest?: Record<string, ManifestEntry> }>;
  build(environment: { manifest?: Record<string, ManifestEntry> }): Promise<unknown>;
  buildApp(): Promise<void>;
}

export interface ViteApi {
  build(config: Record<string, unknown>): Promise<unknown>;
  createServer(config: Record<string, unknown>): Promise<ViteServerLike>;
  createBuilder(config: Record<string, unknown>): Promise<ViteBuilderLike>;
}

export interface BuildSpaOptions {
  readonly fonts?: readonly glyfo.FontEntry[];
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

export interface StaticServerOptions {
  readonly cors?: boolean;
  readonly onRequest?: (reqUrl: string, relPath: string) => void;
  readonly holdRequest?: (relPath: string) => Promise<void> | undefined;
}

export interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

export interface VerifyInChromeOptions {
  readonly waitForLazy?: boolean;
  readonly cdnDistDir?: string;
  readonly cdnPrefix?: string;
  readonly expectCompatMode?: string;
  readonly sampleText?: string;
}

export interface VerifyPreloadBeforeStylesheetOptions {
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
}

export interface ManifestEntry {
  readonly file: string;
  readonly isEntry?: boolean;
  readonly css?: readonly string[];
  readonly assets?: readonly string[];
}

export function createDeferred(): Deferred {
  let resolveFn: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve: () => resolveFn?.(),
  };
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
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

export function useTempDirs(): { readonly makeTempDir: () => Promise<string> } {
  const { makeTempDir, cleanup } = createTempDirTracker('glyfo-e2e-', { resolveRealpath: true });
  afterEach(cleanup);
  return { makeTempDir };
}

export async function loadVite(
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

export async function createSpaFixture(rootDir: string): Promise<void> {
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

export async function listFilesRecursive(dir: string, baseDir = dir): Promise<string[]> {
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

export async function startStaticServer(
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

export async function buildSpa(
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

export async function readFontAssets(distDir: string): Promise<{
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

export async function readManifestEntry(distDir: string): Promise<ManifestEntry | undefined> {
  return (await readAllManifestEntries(distDir))[0];
}

export async function readAllManifestEntries(distDir: string): Promise<ManifestEntry[]> {
  const manifest = JSON.parse(
    await readFile(path.join(distDir, '.vite', 'manifest.json'), 'utf8'),
  ) as Record<string, ManifestEntry>;
  return Object.values(manifest).filter((item) => item.isEntry === true);
}

export async function withDevServer(
  vite: ViteApi,
  rootDir: string,
  config: Record<string, unknown>,
  fn: (localUrl: string, server: ViteServerLike) => Promise<void>,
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
    await fn(localUrl as string, server);
  } finally {
    await server.close();
  }
}

export function useE2eBrowser(): {
  readonly getBrowser: () => Browser;
  readonly verifyInChrome: (
    url: string,
    fontQuery: string,
    options?: VerifyInChromeOptions,
  ) => Promise<void>;
  readonly verifyDistInChrome: (
    distDir: string,
    fontQuery: string,
    options?: VerifyInChromeOptions & { readonly basePrefix?: string },
  ) => Promise<void>;
  readonly verifyPreloadBeforeStylesheet: (
    options: VerifyPreloadBeforeStylesheetOptions,
  ) => Promise<void>;
} {
  let browser: Browser | undefined;

  beforeAll(async () => {
    const wsEndpoint = process.env[CHROME_WS_ENDPOINT_ENV];
    browser =
      wsEndpoint !== undefined && wsEndpoint.length > 0
        ? await chromium.connect(wsEndpoint)
        : await chromium.launch({
            executablePath: findChromeExecutable(),
            headless: true,
            args: process.platform === 'linux' ? ['--no-sandbox', '--disable-setuid-sandbox'] : [],
          });
  });

  afterAll(async () => {
    await browser?.close();
    browser = undefined;
  });

  const getBrowser = (): Browser => {
    if (browser === undefined) {
      throw new Error('E2E browser not initialized. Ensure useE2eBrowser() runs in suite scope.');
    }
    return browser;
  };

  const verifyInChrome = async (
    url: string,
    fontQuery: string,
    options: VerifyInChromeOptions = {},
  ): Promise<void> => {
    const page = await getBrowser().newPage();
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
  };

  const verifyDistInChrome = async (
    distDir: string,
    fontQuery: string,
    options: VerifyInChromeOptions & { readonly basePrefix?: string } = {},
  ): Promise<void> => {
    const basePrefix = options.basePrefix ?? '/';
    const server = await startStaticServer(distDir, basePrefix);
    try {
      const url = basePrefix === '/' ? server.origin : `${server.origin}${basePrefix}`;
      await verifyInChrome(url, fontQuery, options);
    } finally {
      await server.close();
    }
  };

  const verifyPreloadBeforeStylesheet = async (
    options: VerifyPreloadBeforeStylesheetOptions,
  ): Promise<void> => {
    const context = await getBrowser().newContext();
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
          const links = Array.from(
            g.document.querySelectorAll('link[rel="preload"][as="font"]'),
          ).map((el) => ({
            type: el.getAttribute('type'),
            crossorigin: el.getAttribute('crossorigin'),
            nonce: el.getAttribute('nonce'),
            href: el.href,
          }));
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
  };

  return {
    getBrowser,
    verifyInChrome,
    verifyDistInChrome,
    verifyPreloadBeforeStylesheet,
  };
}

export function scaleSfntMetricsForClsTest(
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
