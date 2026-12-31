import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { Logger } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';

import { Font } from '../src/index.ts';
import * as FormatReport from '../src/vite/FormatReport.ts';
import { glyfo } from '../src/vite/index.ts';
import { createTempDirTracker, SYNTHETIC_WOFF2 } from './fixtures.ts';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../../..');

interface ViteApi {
  build(config: Record<string, unknown>): Promise<unknown>;
  createBuilder(config: Record<string, unknown>): Promise<{
    environments: Record<string, unknown>;
    build(environment: unknown): Promise<unknown>;
    buildApp(): Promise<void>;
  }>;
}

async function loadVite8(): Promise<ViteApi> {
  const rootRequire = createRequire(path.join(repoRoot, 'package.json'));
  const pkgJsonPath = rootRequire.resolve('vite8/package.json');
  const pkgJson = JSON.parse(await readFile(pkgJsonPath, 'utf8')) as {
    module?: string;
    exports?: { '.'?: string | { import?: string | { default?: string } } };
  };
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
  )) as ViteApi;
  return mod;
}

function createCaptureLogger(): {
  readonly logger: Logger;
  readonly infos: string[];
  readonly warns: string[];
} {
  const infos: string[] = [];
  const warns: string[] = [];
  const logger: Logger = {
    info(msg) {
      infos.push(msg);
    },
    warn(msg) {
      warns.push(msg);
    },
    warnOnce(msg) {
      warns.push(msg);
    },
    error() {},
    clearScreen() {},
    hasErrorLogged() {
      return false;
    },
    hasWarned: false,
  };
  return { logger, infos, warns };
}

function getGlyfoReports(infos: readonly string[]): string[] {
  return infos.filter((msg) => msg.startsWith('[glyfo] '));
}

function assertMaxWidth80(formatted: string): void {
  for (const line of formatted.split('\n')) {
    expect(FormatReport.displayWidth(line), `Line exceeded 80 cols: "${line}"`).toBeLessThanOrEqual(
      80,
    );
  }
}

async function listFilesRecursive(dir: string, prefix = ''): Promise<Map<string, Buffer>> {
  const entries = await readdir(dir, { withFileTypes: true });
  const map = new Map<string, Buffer>();
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const [k, v] of await listFilesRecursive(abs, rel)) {
        map.set(k, v);
      }
    } else {
      map.set(rel, await readFile(abs));
    }
  }
  return map;
}

async function createAppFixture(
  rootDir: string,
  files: Record<string, string | Uint8Array>,
): Promise<void> {
  await mkdir(path.join(rootDir, 'fonts'), { recursive: true });
  await writeFile(path.join(rootDir, 'fonts', 'GlyfoTest.woff2'), SYNTHETIC_WOFF2);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(rootDir, relPath);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
}

const { makeTempDir, cleanup } = createTempDirTracker('glyfo-report-test-');
afterEach(cleanup);

describe('glyfo/vite build report integration', () => {
  it('emits byte-identical assets regardless of report level and stays silent when disabled', async () => {
    const vite = await loadVite8();
    const rootDir = await makeTempDir();
    await createAppFixture(rootDir, {
      'index.html': `<!doctype html><html><body><p>A가</p><script type="module" src="/src/main.ts"></script></body></html>`,
      'src/main.ts': `export const msg = "AB가";\n`,
    });

    const runBuild = async (outSubDir: string, report: glyfo.ReportOptions | undefined) => {
      const capture = createCaptureLogger();
      await vite.build({
        root: rootDir,
        configFile: false,
        customLogger: capture.logger,
        build: { outDir: outSubDir, minify: false },
        plugins: [
          glyfo({
            fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
            cache: false,
            ...(report !== undefined ? { report } : {}),
          }),
        ],
      });
      const files = await listFilesRecursive(path.join(rootDir, outSubDir));
      return { files, reports: getGlyfoReports(capture.infos) };
    };

    const off = await runBuild('dist-off', undefined);
    const summary = await runBuild('dist-summary', true);
    const verbose = await runBuild('dist-verbose', 'verbose');

    expect(off.reports).toEqual([]);
    expect(summary.reports).toHaveLength(1);
    expect(verbose.reports).toHaveLength(1);

    expect(Array.from(summary.files.keys()).sort()).toEqual(Array.from(off.files.keys()).sort());
    expect(Array.from(verbose.files.keys()).sort()).toEqual(Array.from(off.files.keys()).sort());
    for (const [name, bytes] of off.files) {
      expect(summary.files.get(name)?.equals(bytes)).toBe(true);
      expect(verbose.files.get(name)?.equals(bytes)).toBe(true);
    }
  });

  it('reports cold miss, warm hit without opening Font.Session, and cache off accurately', async () => {
    const vite = await loadVite8();
    const rootDir = await makeTempDir();
    const cacheDir = path.join(rootDir, '.glyfo-cache');
    await createAppFixture(rootDir, {
      'index.html': `<!doctype html><html><body><p>A가</p><script type="module" src="/src/main.ts"></script></body></html>`,
      'src/main.ts': `export const msg = "AB가";\n`,
    });

    const coldLogger = createCaptureLogger();
    await vite.build({
      root: rootDir,
      configFile: false,
      customLogger: coldLogger.logger,
      build: { outDir: 'dist-cold', minify: false },
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          cache: { dir: cacheDir },
          report: true,
        }),
      ],
    });
    const coldReports = getGlyfoReports(coldLogger.infos);
    expect(coldReports).toHaveLength(1);
    const coldText = coldReports[0] as string;
    assertMaxWidth80(coldText);
    expect(coldText).toContain('miss');
    expect(coldText).toContain('1 WOFF2 (0 hit, 1 miss)');

    const openSpy = vi.spyOn(Font, 'open');
    try {
      const warmLogger = createCaptureLogger();
      await vite.build({
        root: rootDir,
        configFile: false,
        customLogger: warmLogger.logger,
        build: { outDir: 'dist-warm', minify: false },
        plugins: [
          glyfo({
            fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
            cache: { dir: cacheDir },
            report: 'summary',
          }),
        ],
      });
      expect(openSpy).not.toHaveBeenCalled();
      const warmReports = getGlyfoReports(warmLogger.infos);
      expect(warmReports).toHaveLength(1);
      const warmText = warmReports[0] as string;
      assertMaxWidth80(warmText);
      expect(warmText).toContain('hit');
      expect(warmText).toContain('1 WOFF2 (1 hit, 0 miss)');
    } finally {
      openSpy.mockRestore();
    }

    const noCacheLogger = createCaptureLogger();
    await vite.build({
      root: rootDir,
      configFile: false,
      customLogger: noCacheLogger.logger,
      build: { outDir: 'dist-nocache', minify: false },
      plugins: [
        glyfo({
          fonts: [{ family: 'GlyfoTest', src: 'fonts/GlyfoTest.woff2' }],
          cache: false,
          report: true,
        }),
      ],
    });
    const noCacheText = getGlyfoReports(noCacheLogger.infos)[0] as string;
    assertMaxWidth80(noCacheText);
    expect(noCacheText).toContain('off');
    expect(noCacheText).toContain('1 WOFF2 (cache off)');
  });

  it('reports mixed single, split, skipped faces, deduplicated jobs, and verbose lazy contributors', async () => {
    const vite = await loadVite8();
    const rootDir = await makeTempDir();
    await createAppFixture(rootDir, {
      'index.html': `<!doctype html><html><body><p>A가</p><script type="module" src="/src/main.ts"></script></body></html>`,
      'src/main.ts': `const g = globalThis as Record<string, unknown>;\ng['loadZh'] = () => import('./zh_CN.ts').then((m) => console.log(m.zh));\ng['loadHi'] = () => import('./hi_IN.ts').then((m) => console.log(m.hi));\nconsole.log("AB가");\n`,
      'src/zh_CN.ts': `export const zh = "漢字中文測試";\n`,
      'src/hi_IN.ts': `export const hi = "कखगघ";\n`,
    });

    const capture = createCaptureLogger();
    await vite.build({
      root: rootDir,
      configFile: false,
      customLogger: capture.logger,
      build: { outDir: 'dist', minify: false },
      plugins: [
        glyfo({
          fonts: [
            { family: 'SinglePrimary', src: 'fonts/GlyfoTest.woff2' },
            { family: 'SingleDup', src: 'fonts/GlyfoTest.woff2' },
            { family: 'EmptyRange', src: 'fonts/GlyfoTest.woff2', unicodeRange: [] },
            { family: 'EmptySubset', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+9999' },
            { family: 'SplitFace', src: 'fonts/GlyfoTest.woff2', split: 'ko' },
          ],
          extraChars: '₩€',
          unicodeRanges: 'U+00A9',
          cache: { dir: path.join(rootDir, '.cache') },
          report: 'verbose',
        }),
      ],
    });

    const reports = getGlyfoReports(capture.infos);
    expect(reports).toHaveLength(1);
    const text = reports[0] as string;
    assertMaxWidth80(text);
    expect(text).not.toContain('→');
    expect(text).not.toContain('·');
    expect(text).toContain('SinglePrimary 400');
    expect(text).toContain('SingleDup 400');
    expect(text).toContain('EmptyRange 400');
    expect(text).toContain('EmptySubset 400');
    expect(text).toContain('skipped');
    expect(text).toContain('Split (ko)');
    expect(text).toContain('SplitFace 400');
    expect(text).toContain('reused');
    expect(text).toContain('han 6');
    expect(text).toContain('devanagari 4');
    expect(text).toContain('Top non-ASCII contributors');
    expect(text).toContain('zh_CN');
    expect(text).toContain('hi_IN');
    expect(text).toContain('Configured additions');
    expect(text).toContain('extraChars');
    expect(text).toContain('unicodeRanges');
    expect(text).toContain('Metadata    coverage');
  });

  it('reports skipped extraction for split critical: false and logs once for virtual SSR, write: false, empty-register, and lib multi-format builds', async () => {
    const vite = await loadVite8();

    // 1. split critical: false
    const lazyRoot = await makeTempDir();
    await createAppFixture(lazyRoot, {
      'index.html': `<!doctype html><html><body><p>A가</p><script type="module" src="/src/main.ts"></script></body></html>`,
      'src/main.ts': `export const x = "A가";\n`,
    });
    const lazyCapture = createCaptureLogger();
    await vite.build({
      root: lazyRoot,
      configFile: false,
      customLogger: lazyCapture.logger,
      build: { outDir: 'dist', write: false },
      plugins: [
        glyfo({
          fonts: [
            {
              family: 'LazyOnly',
              src: 'fonts/GlyfoTest.woff2',
              split: { profile: 'ko', critical: false },
            },
          ],
          cache: false,
          report: 'verbose',
        }),
      ],
    });
    const lazyReports = getGlyfoReports(lazyCapture.infos);
    expect(lazyReports).toHaveLength(1);
    expect(lazyReports[0]).toContain('Extracted   skipped');
    expect(lazyReports[0]).toContain('off');
    expect(lazyReports[0]).not.toContain('Top non-ASCII contributors');

    // 2. Virtual CSS + manifest SSR buildApp (register + post + server env) -> logs exactly once for client
    const ssrRoot = await makeTempDir();
    await createAppFixture(ssrRoot, {
      'src/entry-client.ts': `import 'virtual:glyfo/fonts.css';\nimport { fonts } from 'virtual:glyfo/manifest';\nconsole.log(fonts, "A가");\n`,
      'src/entry-server.ts': `import { cssHref, preloadLinks } from 'virtual:glyfo/manifest';\nexport function render() { return { cssHref, links: preloadLinks() }; }\n`,
    });
    const ssrCapture = createCaptureLogger();
    const builder = await vite.createBuilder({
      root: ssrRoot,
      configFile: false,
      customLogger: ssrCapture.logger,
      environments: {
        client: {
          build: {
            outDir: 'dist/client',
            rollupOptions: { input: path.join(ssrRoot, 'src/entry-client.ts') },
          },
        },
        ssr: {
          consumer: 'server',
          build: {
            ssr: true,
            outDir: 'dist/server',
            rollupOptions: { input: path.join(ssrRoot, 'src/entry-server.ts') },
          },
        },
      },
      plugins: [
        glyfo({
          fonts: [{ family: 'SsrFont', src: 'fonts/GlyfoTest.woff2', preload: true }],
          cache: false,
          report: true,
        }),
      ],
    });
    await builder.buildApp();
    const ssrReports = getGlyfoReports(ssrCapture.infos);
    expect(ssrReports).toHaveLength(1);
    expect(ssrReports[0]).toContain('[glyfo] client');
    expect(ssrReports[0]).toContain('SsrFont 400');

    // 3. Empty-face virtual register path -> logs skipped report once (regression for markRegisterProcessed double call)
    const emptyVirtualRoot = await makeTempDir();
    await createAppFixture(emptyVirtualRoot, {
      'src/entry.ts': `import 'virtual:glyfo/fonts.css';\nconsole.log("A");\n`,
    });
    const emptyCapture = createCaptureLogger();
    await vite.build({
      root: emptyVirtualRoot,
      configFile: false,
      customLogger: emptyCapture.logger,
      build: {
        outDir: 'dist',
        write: false,
        rollupOptions: { input: path.join(emptyVirtualRoot, 'src/entry.ts') },
      },
      plugins: [
        glyfo({
          fonts: [
            { family: 'SkippedVirtual', src: 'fonts/GlyfoTest.woff2', unicodeRange: 'U+0000-001F' },
          ],
          cache: false,
          report: true,
        }),
      ],
    });
    const emptyReports = getGlyfoReports(emptyCapture.infos);
    expect(emptyReports).toHaveLength(1);
    expect(emptyReports[0]).toContain('SkippedVirtual 400');
    expect(emptyReports[0]).toContain('skipped');

    // 4. Multi-format library build (build.lib.formats) -> logs once per outputDir
    const libRoot = await makeTempDir();
    await createAppFixture(libRoot, {
      'src/index.ts': `export const hello = "A가";\n`,
    });
    const libCapture = createCaptureLogger();
    const sharedPlugin = glyfo({
      fonts: [{ family: 'LibFont', src: 'fonts/GlyfoTest.woff2' }],
      cache: false,
      report: true,
    });
    await vite.build({
      root: libRoot,
      configFile: false,
      customLogger: libCapture.logger,
      build: {
        outDir: 'dist',
        lib: {
          entry: path.join(libRoot, 'src/index.ts'),
          name: 'GlyfoLib',
          formats: ['es', 'cjs'],
        },
      },
      plugins: [sharedPlugin],
    });
    expect(getGlyfoReports(libCapture.infos)).toHaveLength(1);

    // 5. Repeated build on the same plugin instance logs again cleanly
    await vite.build({
      root: libRoot,
      configFile: false,
      customLogger: libCapture.logger,
      build: {
        outDir: 'dist',
        lib: {
          entry: path.join(libRoot, 'src/index.ts'),
          name: 'GlyfoLib',
          formats: ['es', 'cjs'],
        },
      },
      plugins: [sharedPlugin],
    });
    expect(getGlyfoReports(libCapture.infos)).toHaveLength(2);

    // 6. Empty fonts array stays silent, and invalid report option rejects early
    const emptyFontsCapture = createCaptureLogger();
    await vite.build({
      root: lazyRoot,
      configFile: false,
      customLogger: emptyFontsCapture.logger,
      build: { outDir: 'dist-empty-fonts', write: false },
      plugins: [glyfo({ fonts: [], report: true })],
    });
    expect(getGlyfoReports(emptyFontsCapture.infos)).toEqual([]);

    await expect(
      vite.build({
        root: lazyRoot,
        configFile: false,
        customLogger: createCaptureLogger().logger,
        build: { outDir: 'dist-invalid', write: false },
        plugins: [
          glyfo({
            fonts: [],
            report: 'full' as unknown as glyfo.ReportOptions,
          }),
        ],
      }),
    ).rejects.toThrow(/Invalid report option/);
  });

  it('preserves lib multi-format inlineCss asset emission, resets state after failed multi-output builds, distinguishes multi-dir reports, and keeps distinct split outputs', async () => {
    const vite = await loadVite8();

    // 1. lib.formats + inlineCss + write: false emits identical outputs whether report is off or on
    const libRoot = await makeTempDir();
    await createAppFixture(libRoot, {
      'src/index.ts': `export const text = "A가";\n`,
    });
    const runLibInline = async (report: glyfo.ReportOptions | undefined) => {
      const capture = createCaptureLogger();
      const result = (await vite.build({
        root: libRoot,
        configFile: false,
        customLogger: capture.logger,
        build: {
          outDir: 'dist',
          write: false,
          lib: {
            entry: path.join(libRoot, 'src/index.ts'),
            name: 'GlyfoLib',
            formats: ['es', 'cjs'],
          },
        },
        plugins: [
          glyfo({
            fonts: [{ family: 'LibInline', src: 'fonts/GlyfoTest.woff2' }],
            inlineCss: true,
            cache: false,
            ...(report !== undefined ? { report } : {}),
          }),
        ],
      })) as {
        output: { type: string; fileName: string; source?: string | Uint8Array }[];
      }[];
      const assetsPerBundle = result.map((bundle) =>
        bundle.output
          .filter((item) => item.type === 'asset')
          .map((item) => ({
            fileName: item.fileName,
            bytes: Buffer.from(item.source ?? '').toString('base64'),
          }))
          .sort((a, b) => a.fileName.localeCompare(b.fileName)),
      );
      return {
        assetsPerBundle,
        cssCounts: result.map(
          (bundle) =>
            bundle.output.filter((item) => item.type === 'asset' && item.fileName.endsWith('.css'))
              .length,
        ),
        warnings: [...capture.warns],
        reports: getGlyfoReports(capture.infos),
      };
    };

    const libOff = await runLibInline(undefined);
    const libOn = await runLibInline(true);
    expect(libOff.cssCounts).toEqual([1, 1]);
    expect(libOn.assetsPerBundle).toEqual(libOff.assetsPerBundle);
    expect(libOff.warnings.filter((w) => w.includes('inlineCss'))).toHaveLength(2);
    expect(libOn.warnings).toEqual(libOff.warnings);
    expect(libOff.reports).toHaveLength(0);
    expect(libOn.reports).toHaveLength(1);

    // 2. Failed multi-output build on same builder environment does not contaminate retry report
    const retryRoot = await makeTempDir();
    await createAppFixture(retryRoot, {
      'src/entry.ts': `console.log("A");\n`,
    });
    let shouldFailSecond = true;
    let renderCount = 0;
    const retryCapture = createCaptureLogger();
    const retryBuilder = await vite.createBuilder({
      root: retryRoot,
      configFile: false,
      customLogger: retryCapture.logger,
      build: {
        outDir: 'dist',
        write: false,
        rollupOptions: {
          input: path.join(retryRoot, 'src/entry.ts'),
          output: [{ format: 'es' }, { format: 'cjs' }],
        },
      },
      plugins: [
        {
          name: 'fail-second-output-once',
          renderChunk(code: string) {
            renderCount += 1;
            if (shouldFailSecond && renderCount === 2) {
              shouldFailSecond = false;
              throw new Error('simulated second output failure');
            }
            return code;
          },
        },
        glyfo({
          fonts: [{ family: 'RetryFont', src: 'fonts/GlyfoTest.woff2' }],
          cache: false,
          report: true,
        }),
      ],
    });
    const clientEnv = retryBuilder.environments['client'];
    await expect(retryBuilder.build(clientEnv)).rejects.toThrow(/simulated second output failure/);
    expect(getGlyfoReports(retryCapture.infos)).toHaveLength(0);

    await writeFile(path.join(retryRoot, 'src/entry.ts'), `console.log("B");\n`);
    await retryBuilder.build(clientEnv);
    const retryReports = getGlyfoReports(retryCapture.infos);
    expect(retryReports).toHaveLength(1);
    expect(retryReports[0]).toContain('1 WOFF2');
    expect(retryReports[0]).not.toContain('2 WOFF2');

    // 3. Interleaved multi-directory outputs produce cleanly labeled distinct reports
    const multiDirRoot = await makeTempDir();
    await createAppFixture(multiDirRoot, {
      'src/entry.ts': `console.log("AB가");\n`,
    });
    const multiDirCapture = createCaptureLogger();
    await vite.build({
      root: multiDirRoot,
      configFile: false,
      customLogger: multiDirCapture.logger,
      build: {
        write: false,
        rollupOptions: {
          input: path.join(multiDirRoot, 'src/entry.ts'),
          output: [
            { dir: path.join(multiDirRoot, 'dist/a'), format: 'es' },
            { dir: path.join(multiDirRoot, 'dist/b'), format: 'es' },
            { dir: path.join(multiDirRoot, 'dist/a'), format: 'cjs' },
          ],
        },
      },
      plugins: [
        glyfo({
          fonts: [{ family: 'MultiDirFont', src: 'fonts/GlyfoTest.woff2' }],
          cache: false,
          report: true,
        }),
      ],
    });
    const multiDirReports = getGlyfoReports(multiDirCapture.infos);
    expect(multiDirReports).toHaveLength(2);
    expect(multiDirReports[0]).toContain('[glyfo] client (dist/b)');
    expect(multiDirReports[1]).toContain('[glyfo] client (dist/a)');
  });
});
