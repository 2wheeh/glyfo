import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it, vi } from 'vite-plus/test';

import { Font } from '../../src/index.ts';
import { glyfo } from '../../src/vite/index.ts';
import { SYNTHETIC_WOFF2 } from '../fixtures.ts';
import {
  buildSpa,
  createSpaFixture,
  DEFAULT_FONTS,
  loadVite,
  readAllManifestEntries,
  readFontAssets,
  useTempDirs,
} from './helpers.ts';

const { makeTempDir } = useTempDirs();

describe('glyfo/vite E2E — multi-output builds', () => {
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
});
