import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vite-plus/test';

import { Font, UnicodeRange } from '../../src/index.ts';
import { glyfo } from '../../src/vite/index.ts';
import { SYNTHETIC_WOFF2 } from '../fixtures.ts';
import {
  buildSpa,
  listFilesRecursive,
  loadVite,
  OTS_ERROR_RE,
  PRELOAD_WARN_RE,
  readFontAssets,
  scaleSfntMetricsForClsTest,
  startStaticServer,
  useE2eBrowser,
  useTempDirs,
  type ViteServerLike,
  withDevServer,
} from './helpers.ts';

const { makeTempDir } = useTempDirs();
const { getBrowser } = useE2eBrowser();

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
      const page = await getBrowser().newPage();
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
      const page = await getBrowser().newPage();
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
