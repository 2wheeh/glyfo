import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chromium, type Browser } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vite-plus/test';

import { Font } from '../src/index.ts';
import { glyfo } from '../src/vite/index.ts';
import { hasWoff2Magic, SYNTHETIC_WOFF2 } from './fixtures.ts';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../../..');
const pretendardPath = path.join(repoRoot, '.fixtures', 'fonts', 'PretendardVariable.ttf');
const OTS_ERROR_RE = /OTS|Failed to decode downloaded font|rejected by sanitizer|invalid sfnt/i;

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
};

interface ViteServerLike {
  listen(): Promise<void>;
  close(): Promise<void>;
  resolvedUrls: { local: string[]; network: string[] } | null;
}

interface ViteBuilderLike {
  environments: Record<string, { manifest?: Record<string, ManifestEntry> }>;
  buildApp(): Promise<void>;
}

interface ViteApi {
  readonly version: string;
  build(config: Record<string, unknown>): Promise<unknown>;
  createServer(config: Record<string, unknown>): Promise<ViteServerLike>;
  createBuilder(config: Record<string, unknown>): Promise<ViteBuilderLike>;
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
    version: pkgJson.version,
    build: mod.build,
    createServer: mod.createServer,
    createBuilder: mod.createBuilder,
  };
}

async function createSpaFixture(
  rootDir: string,
  options: { readonly fontBytes?: Uint8Array; readonly fontFileName?: string } = {},
): Promise<void> {
  const fontBytes = options.fontBytes ?? SYNTHETIC_WOFF2;
  const fontFileName = options.fontFileName ?? 'GlyfoTest.woff2';

  await Promise.all([
    mkdir(path.join(rootDir, 'src'), { recursive: true }),
    mkdir(path.join(rootDir, 'fonts'), { recursive: true }),
  ]);

  await Promise.all([
    writeFile(path.join(rootDir, 'fonts', fontFileName), fontBytes),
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
): Promise<{ readonly origin: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const rawPath = (req.url ?? '/').split('?')[0] ?? '/';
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

    readFile(target).then(
      (bytes) => {
        const ext = path.extname(target).toLowerCase();
        res.statusCode = 200;
        res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
        res.end(bytes);
      },
      () => {
        res.statusCode = 404;
        res.end('Not found');
      },
    );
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
const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'glyfo-e2e-')));
  tempDirs.push(dir);
  return dir;
}

beforeAll(async () => {
  browser = await chromium.launch({
    executablePath: findChromeExecutable(),
    headless: true,
    args: process.platform === 'linux' ? ['--no-sandbox', '--disable-setuid-sandbox'] : [],
  });
});

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

afterAll(async () => {
  await browser?.close();
});

async function verifyInChrome(
  url: string,
  fontQuery: string,
  options: {
    readonly waitForLazy?: boolean;
    readonly cdnDistDir?: string;
    readonly cdnPrefix?: string;
    readonly expectCompatMode?: string;
  } = {},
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
      async (query): Promise<{ statuses: string[]; compatMode: string }> => {
        const doc = (
          globalThis as unknown as {
            document: {
              compatMode: string;
              fonts: { load(q: string): Promise<Array<{ status: string }>> };
            };
          }
        ).document;
        const faces = await doc.fonts.load(query);
        return {
          statuses: faces.map((face) => face.status),
          compatMode: doc.compatMode,
        };
      },
      fontQuery,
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

      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: {
          outDir: distDir,
          emptyOutDir: true,
          manifest: true,
        },
        plugins: [
          glyfo({
            fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
            cache: { dir: cacheDir },
          }),
        ],
      });

      const baselineAssets = (await listFilesRecursive(baselineDir)).filter((f) =>
        f.startsWith('assets/'),
      );
      const files = await listFilesRecursive(distDir);
      const woff2File = files.find((f) => /^assets\/GlyfoTest-[0-9a-f]{8}\.woff2$/.test(f));
      const fontsCssFile = files.find((f) => /^assets\/fonts-[0-9a-f]{8}\.css$/.test(f));
      expect(woff2File).toBeDefined();
      expect(fontsCssFile).toBeDefined();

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

      const manifest = JSON.parse(
        await readFile(path.join(distDir, '.vite', 'manifest.json'), 'utf8'),
      ) as Record<string, ManifestEntry>;
      const entry = Object.values(manifest).find((item) => item.isEntry === true);
      expect(entry).toBeDefined();
      expect(entry?.css).toContain(fontsCssFile);
      expect(entry?.assets).toContain(woff2File);
      for (const ref of [entry!.file, ...(entry?.css ?? []), ...(entry?.assets ?? [])]) {
        expect(existsSync(path.join(distDir, ref))).toBe(true);
      }

      const server = await startStaticServer(distDir);
      try {
        await verifyInChrome(server.origin, '24px "GlyfoTest"', {
          waitForLazy: true,
          expectCompatMode: 'CSS1Compat',
        });
      } finally {
        await server.close();
      }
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

        const clientFiles = await listFilesRecursive(clientDist);
        const clientWoff2 = clientFiles.find((f) => f.endsWith('.woff2'));
        const clientFontsCss = clientFiles.find((f) => /^assets\/fonts-.*\.css$/.test(f));
        expect(clientWoff2).toBeDefined();
        expect(clientFontsCss).toBeDefined();

        const ssrFiles = await listFilesRecursive(ssrDist);
        expect(ssrFiles.filter((f) => f.endsWith('.woff2'))).toEqual([]);
        expect(ssrFiles.filter((f) => /^assets\/fonts-.*\.css$/.test(f))).toEqual([]);

        const diskManifest = JSON.parse(
          await readFile(path.join(clientDist, '.vite', 'manifest.json'), 'utf8'),
        ) as Record<string, ManifestEntry>;
        const diskEntry = Object.values(diskManifest).find((item) => item.isEntry === true);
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

    const runBuild = async (outDir: string, extraChars: string): Promise<void> => {
      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: { outDir, emptyOutDir: true },
        plugins: [
          glyfo({
            fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
            extraChars,
            cache: { dir: cacheDir },
          }),
        ],
      });
    };

    await runBuild(out1, '');
    const cacheEntries1 = (await readdir(cacheDir)).filter((name) => name.endsWith('.glyfo'));
    expect(cacheEntries1).toHaveLength(1);
    const cacheFile1 = path.join(cacheDir, cacheEntries1[0] as string);
    const statBefore = await stat(cacheFile1);

    await runBuild(out2, '😀');
    await runBuild(out3, '');
    const statAfter = await stat(cacheFile1);
    // Unchanged inode and mtime prove the warm build served the entry from disk cache without rewriting it.
    expect(statAfter.ino).toBe(statBefore.ino);
    expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs);

    const snapshot = async (dir: string) => {
      const files = await listFilesRecursive(dir);
      const woff2 = files.find((f) => f.endsWith('.woff2')) as string;
      const fontsCss = files.find((f) => /^assets\/fonts-.*\.css$/.test(f)) as string;
      const untouched = files.filter(
        (f) => f.startsWith('assets/') && f !== woff2 && f !== fontsCss,
      );
      const untouchedBytes = new Map<string, Buffer>();
      for (const file of untouched) {
        untouchedBytes.set(file, await readFile(path.join(dir, file)));
      }
      return { woff2, fontsCss, untouched, untouchedBytes };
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
    await vite.build({
      configFile: false,
      root: rootDir,
      base: '/subpath/',
      logLevel: 'silent',
      build: { outDir: subpathDist, emptyOutDir: true, manifest: true },
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          cache: false,
        }),
      ],
    });

    const subpathFiles = await listFilesRecursive(subpathDist);
    const subpathWoff2 = subpathFiles.find((f) => f.endsWith('.woff2')) as string;
    const subpathCss = subpathFiles.find((f) => /^assets\/fonts-.*\.css$/.test(f)) as string;
    expect(await readFile(path.join(subpathDist, 'index.html'), 'utf8')).toContain(
      `/subpath/${subpathCss}`,
    );
    expect(await readFile(path.join(subpathDist, subpathCss), 'utf8')).toContain(
      `url("/subpath/${subpathWoff2}")`,
    );
    const subpathManifest = JSON.parse(
      await readFile(path.join(subpathDist, '.vite', 'manifest.json'), 'utf8'),
    ) as Record<string, ManifestEntry>;
    const subpathEntry = Object.values(subpathManifest).find((item) => item.isEntry === true);
    expect(subpathEntry?.css).toContain(subpathCss);
    expect(subpathEntry?.assets).toContain(subpathWoff2);

    const subpathServer = await startStaticServer(subpathDist, '/subpath/');
    try {
      await verifyInChrome(`${subpathServer.origin}/subpath/`, '24px "GlyfoTest"', {
        waitForLazy: true,
      });
    } finally {
      await subpathServer.close();
    }

    // Relative base
    const relDist = path.join(rootDir, 'dist-rel');
    await vite.build({
      configFile: false,
      root: rootDir,
      base: './',
      logLevel: 'silent',
      build: { outDir: relDist, emptyOutDir: true },
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          cache: false,
        }),
      ],
    });
    const relFiles = await listFilesRecursive(relDist);
    const relWoff2 = path.posix.basename(relFiles.find((f) => f.endsWith('.woff2')) as string);
    const relCss = relFiles.find((f) => /^assets\/fonts-.*\.css$/.test(f)) as string;
    expect(await readFile(path.join(relDist, 'index.html'), 'utf8')).toContain(`./${relCss}`);
    expect(await readFile(path.join(relDist, relCss), 'utf8')).toContain(`url("./${relWoff2}")`);

    // CDN renderBuiltUrl
    const cdnPrefix = 'https://cdn.example.com/static/';
    const cdnDist = path.join(rootDir, 'dist-cdn');
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      experimental: {
        renderBuiltUrl(filename: string) {
          return `${cdnPrefix}${filename}`;
        },
      },
      build: { outDir: cdnDist, emptyOutDir: true, manifest: true },
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          cache: false,
        }),
      ],
    });
    const cdnFiles = await listFilesRecursive(cdnDist);
    const cdnWoff2 = cdnFiles.find((f) => f.endsWith('.woff2')) as string;
    const cdnCss = cdnFiles.find((f) => /^assets\/fonts-.*\.css$/.test(f)) as string;
    expect(await readFile(path.join(cdnDist, 'index.html'), 'utf8')).toContain(
      `${cdnPrefix}${cdnCss}`,
    );
    expect(await readFile(path.join(cdnDist, cdnCss), 'utf8')).toContain(
      `url("${cdnPrefix}${cdnWoff2}")`,
    );
    const cdnManifest = JSON.parse(
      await readFile(path.join(cdnDist, '.vite', 'manifest.json'), 'utf8'),
    ) as Record<string, ManifestEntry>;
    const cdnEntry = Object.values(cdnManifest).find((item) => item.isEntry === true);
    expect(cdnEntry?.css).toContain(cdnCss);
    expect(cdnEntry?.assets).toContain(cdnWoff2);

    const cdnServer = await startStaticServer(cdnDist);
    try {
      await verifyInChrome(cdnServer.origin, '24px "GlyfoTest"', {
        waitForLazy: true,
        cdnDistDir: cdnDist,
        cdnPrefix,
      });
    } finally {
      await cdnServer.close();
    }
  });

  it('serves raw fonts in vite dev with matching font-family declarations', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);

    const server = await vite.createServer({
      configFile: false,
      root: rootDir,
      base: '/subpath/',
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0 },
      plugins: [glyfo({ fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }] })],
    });

    await server.listen();
    try {
      const localUrl = server.resolvedUrls?.local[0];
      expect(localUrl).toBeDefined();

      const htmlRes = await fetch(localUrl as string);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('<style data-glyfo-dev');

      const match = /url\("([^"]*@glyfo\/fonts\/[^"]+)"\)/.exec(html);
      expect(match?.[1]).toBeDefined();
      const fontUrl = new URL(match?.[1] as string, localUrl as string).href;

      const fontRes = await fetch(fontUrl);
      expect(fontRes.status).toBe(200);
      expect(fontRes.headers.get('content-type')).toBe('font/woff2');
      expect(fontRes.headers.get('cache-control')).toBe('no-store');
      expect(new Uint8Array(await fontRes.arrayBuffer())).toEqual(SYNTHETIC_WOFF2);

      await verifyInChrome(localUrl as string, '24px "GlyfoTest"', { waitForLazy: true });
    } finally {
      await server.close();
    }
  });

  it('narrows faces by unicodeRange and skips empty faces', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    const distDir = path.join(rootDir, 'dist');
    const warnings: string[] = [];
    await createSpaFixture(rootDir);

    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: {
        outDir: distDir,
        emptyOutDir: true,
        rollupOptions: {
          onwarn(warning: { message: string }) {
            warnings.push(warning.message);
          },
        },
      },
      plugins: [
        glyfo({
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
          cache: false,
        }),
      ],
    });

    const files = await listFilesRecursive(distDir);
    const woff2Files = files.filter((f) => f.endsWith('.woff2'));
    const fontsCss = files.find((f) => /^assets\/fonts-.*\.css$/.test(f)) as string;
    const cssText = await readFile(path.join(distDir, fontsCss), 'utf8');

    expect(woff2Files).toHaveLength(1);
    expect(cssText).toContain('font-family: "ActiveRange"');
    expect(cssText).toContain('unicode-range: U+0041-0042, U+AC00;');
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
      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: { outDir: distDir, emptyOutDir: true },
        plugins: [glyfo({ fonts, cache: false })],
      });
      const files = await listFilesRecursive(distDir);
      expect(files.filter((f) => f.endsWith('.woff2'))).toHaveLength(1);
      const fontsCss = files.find((f) => /^assets\/fonts-.*\.css$/.test(f)) as string;
      const cssText = await readFile(path.join(distDir, fontsCss), 'utf8');
      expect(cssText).toContain('font-family: "Full"');
      expect(cssText).not.toContain('Empty');
      expect(cssText).not.toContain('unicode-range');
    }

    await expect(
      vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: { outDir: path.join(rootDir, 'dist-invalid-range'), emptyOutDir: true },
        plugins: [
          glyfo({
            fonts: [{ family: 'Bad', src: 'fonts/GlyfoTest.woff2', unicodeRange: '' }],
            cache: false,
          }),
        ],
      }),
    ).rejects.toThrow(/Invalid unicodeRanges/);

    const devServer = await vite.createServer({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0 },
      plugins: [
        glyfo({
          fonts: [{ family: 'Bad', src: 'fonts/GlyfoTest.woff2', unicodeRange: '' }],
        }),
      ],
    });
    await devServer.listen();
    try {
      const res = await fetch(devServer.resolvedUrls?.local[0] as string);
      expect(res.status).toBe(500);
    } finally {
      await devServer.close();
    }
  });

  it('handles omitted </head>, comment </head>, and $& CDN URLs in Chrome standards mode', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    const distDir = path.join(rootDir, 'dist');
    const cdnPrefix = 'https://cdn.example/a$&b/';
    await createSpaFixture(rootDir);
    await writeFile(
      path.join(rootDir, 'index.html'),
      `<!DOCTYPE html><html><title>A</title><body><h1 class="title">A</h1><span class="badge"></span><div id="app"></div><div id="lazy"></div><script type="module" src="/src/main.ts"></script></body></html>`,
    );

    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      experimental: {
        renderBuiltUrl(filename: string) {
          return `${cdnPrefix}${filename}`;
        },
      },
      build: { outDir: distDir, emptyOutDir: true },
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          cache: false,
        }),
      ],
    });

    const files = await listFilesRecursive(distDir);
    const fontsCss = files.find((f) => /^assets\/fonts-.*\.css$/.test(f)) as string;
    const html = await readFile(path.join(distDir, 'index.html'), 'utf8');
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('href="https://cdn.example/a$&amp;b/');
    expect(html).toContain(fontsCss);

    const server = await startStaticServer(distDir);
    try {
      await verifyInChrome(server.origin, '24px "GlyfoTest"', {
        waitForLazy: true,
        cdnDistDir: distDir,
        cdnPrefix,
        expectCompatMode: 'CSS1Compat',
      });
    } finally {
      await server.close();
    }
  });

  it('escapes </style> in dev font-family and includes face context on subset errors', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);
    await writeFile(path.join(rootDir, 'fonts', 'broken.woff2'), Buffer.from('not-a-font'));

    const server = await vite.createServer({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0 },
      plugins: [
        glyfo({
          fonts: [{ family: 'Evil</style>', src: 'fonts/GlyfoTest.woff2' }],
        }),
      ],
    });
    await server.listen();
    try {
      const html = await (await fetch(server.resolvedUrls?.local[0] as string)).text();
      expect(html).toContain('font-family: "Evil\\3c /style\\3e ";');
      expect(html).not.toContain('font-family: "Evil</style>"');
    } finally {
      await server.close();
    }

    await expect(
      vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: { outDir: path.join(rootDir, 'dist-err'), emptyOutDir: true },
        plugins: [
          glyfo({
            fonts: [
              { family: 'Good', src: 'fonts/GlyfoTest.woff2' },
              { family: 'BrokenFace', src: 'fonts/broken.woff2' },
            ],
            cache: false,
          }),
        ],
      }),
    ).rejects.toThrow(/BrokenFace.*broken\.woff2/);
  });

  it('keeps unquoted slash script intact, preserves $& in dev without <head>, and isolates reused plugin instances', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    const distDir = path.join(rootDir, 'dist-reused');
    await createSpaFixture(rootDir);

    // P1: unquoted attribute ending in '/' must not terminate <script> scanning early.
    // Inject the inline script after vite:build-html so Vite's own headInjectRE does not mutate it first.
    const slashDist = path.join(rootDir, 'dist-slash-script');
    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: { outDir: slashDist, emptyOutDir: true },
      plugins: [
        {
          name: 'inject-unquoted-slash-script',
          enforce: 'post',
          generateBundle(
            this: { emitFile(asset: { type: 'asset'; fileName: string; source: string }): void },
            _opts: unknown,
            bundle: Record<string, { type: string; source?: unknown }>,
          ) {
            const htmlAsset = bundle['index.html'];
            if (htmlAsset?.type === 'asset') {
              const updated = String(htmlAsset.source).replace(
                '</head>',
                '<script data-dir=/foo/>window.__end = "</head>";</script></head>',
              );
              delete bundle['index.html'];
              this.emitFile({ type: 'asset', fileName: 'index.html', source: updated });
            }
          },
        },
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          cache: false,
        }),
      ],
    });
    const slashHtml = await readFile(path.join(slashDist, 'index.html'), 'utf8');
    const inlineScript = '<script data-dir=/foo/>window.__end = "</head>";</script>';
    const inlineEndIdx = slashHtml.indexOf(inlineScript);
    expect(inlineEndIdx).toBeGreaterThan(-1);
    const fontsLinkIdx = slashHtml.indexOf(
      '<link rel="stylesheet" crossorigin href="/assets/fonts-',
    );
    expect(fontsLinkIdx).toBeGreaterThan(inlineEndIdx + inlineScript.length - 1);
    expect(fontsLinkIdx).toBeLessThan(slashHtml.lastIndexOf('</head>'));
    const slashServer = await startStaticServer(slashDist);
    try {
      await verifyInChrome(slashServer.origin, '24px "GlyfoTest"', {
        waitForLazy: true,
        expectCompatMode: 'CSS1Compat',
      });
    } finally {
      await slashServer.close();
    }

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

    const devServer = await vite.createServer({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0 },
      plugins: [sharedPlugin],
    });
    await devServer.listen();
    try {
      const devHtml = await (await fetch(devServer.resolvedUrls?.local[0] as string)).text();
      expect(devHtml.startsWith('<!DOCTYPE html>')).toBe(true);
      expect(devHtml).toContain('font-family: "A$&B";');
      expect(devHtml).not.toContain('A<html>B');
    } finally {
      await devServer.close();
    }

    await vite.build({
      configFile: false,
      root: rootDir,
      logLevel: 'silent',
      build: { outDir: distDir, emptyOutDir: true },
      plugins: [sharedPlugin],
    });
    const builtHtml = await readFile(path.join(distDir, 'index.html'), 'utf8');
    expect(builtHtml).not.toContain('data-glyfo-dev');
    expect(builtHtml).not.toContain('/@glyfo/fonts/');
    expect(builtHtml).toContain('<link rel="stylesheet" crossorigin href="/assets/fonts-');
  });

  it.skipIf(!existsSync(pretendardPath))(
    'subsets local PretendardVariable.ttf and passes Chrome OTS',
    async () => {
      const vite = await loadVite('vite8', '8');
      const rootDir = await makeTempDir();
      const distDir = path.join(rootDir, 'dist');

      await Promise.all([
        mkdir(path.join(rootDir, 'src'), { recursive: true }),
        mkdir(path.join(rootDir, 'fonts'), { recursive: true }),
      ]);
      await Promise.all([
        writeFile(
          path.join(rootDir, 'fonts', 'PretendardVariable.ttf'),
          await readFile(pretendardPath),
        ),
        writeFile(
          path.join(rootDir, 'index.html'),
          `<!doctype html>
<html lang="ko">
  <head><meta charset="UTF-8" /><title>Pretendard</title></head>
  <body><h1 class="title">안녕하세요 글리포</h1><script type="module" src="/src/main.ts"></script></body>
</html>
`,
        ),
        writeFile(
          path.join(rootDir, 'src', 'styles.css'),
          `.title { font-family: 'Pretendard', sans-serif; font-weight: 700; font-size: 28px; }\n`,
        ),
        writeFile(path.join(rootDir, 'src', 'main.ts'), `import './styles.css';\n`),
      ]);

      await vite.build({
        configFile: false,
        root: rootDir,
        logLevel: 'silent',
        build: { outDir: distDir, emptyOutDir: true },
        plugins: [
          glyfo({
            fonts: [
              {
                family: 'Pretendard',
                src: 'fonts/PretendardVariable.ttf',
                weight: '100 900',
              },
            ],
            cache: false,
          }),
        ],
      });

      const files = await listFilesRecursive(distDir);
      const woff2File = files.find((f) => f.endsWith('.woff2')) as string;
      const woff2Bytes = await readFile(path.join(distDir, woff2File));
      expect(hasWoff2Magic(woff2Bytes)).toBe(true);
      expect(woff2Bytes.byteLength).toBeLessThan(50_000);

      const session = await Font.open(woff2Bytes);
      try {
        const mapped = new Set(session.mappedCodepoints());
        for (const ch of '안녕하세요글리포') {
          expect(mapped.has(ch.codePointAt(0) as number)).toBe(true);
        }
      } finally {
        session.free();
      }

      const server = await startStaticServer(distDir);
      try {
        await verifyInChrome(server.origin, '700 28px "Pretendard"');
      } finally {
        await server.close();
      }
    },
  );
});
