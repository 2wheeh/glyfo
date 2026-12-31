import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vite-plus/test';

import { Font, UnicodeRange } from '../../src/index.ts';
import { glyfo } from '../../src/vite/index.ts';
import { hasWoff2Magic, SYNTHETIC_WOFF2 } from '../fixtures.ts';
import {
  buildSpa,
  createSpaFixture,
  DEFAULT_FONTS,
  listFilesRecursive,
  loadVite,
  pretendardPath,
  readFontAssets,
  readManifestEntry,
  useE2eBrowser,
  useTempDirs,
  VITE_VERSIONS,
  withDevServer,
} from './helpers.ts';

const { makeTempDir } = useTempDirs();
const { verifyDistInChrome, verifyInChrome } = useE2eBrowser();

describe('glyfo/vite E2E — build & dev', () => {
  describe.each(VITE_VERSIONS)('%s compatibility matrix', (alias, expectedMajor) => {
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

  it('supports family-grouped font entries with face > group > plugin precedence in dev and prod', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    await createSpaFixture(rootDir);
    await Promise.all([
      writeFile(path.join(rootDir, 'fonts', 'poppins-400.woff2'), SYNTHETIC_WOFF2),
      writeFile(path.join(rootDir, 'fonts', 'poppins-600.woff2'), SYNTHETIC_WOFF2),
      writeFile(path.join(rootDir, 'fonts', 'pretendard-400.woff2'), SYNTHETIC_WOFF2),
      writeFile(path.join(rootDir, 'fonts', 'pretendard-700.woff2'), SYNTHETIC_WOFF2),
      writeFile(path.join(rootDir, 'fonts', 'mono-400.woff2'), SYNTHETIC_WOFF2),
    ]);

    const groupedFonts: readonly glyfo.FontEntry[] = [
      {
        family: 'Poppins',
        display: 'optional',
        unicodeRange: [UnicodeRange.ascii, 'U+2000-206F'],
        split: false,
        fallback: false,
        preload: true,
        tags: ['latin'],
        faces: [
          { src: 'fonts/poppins-400.woff2', weight: 400 },
          {
            src: 'fonts/poppins-600.woff2',
            weight: 600,
            display: 'swap',
            preload: false,
            tags: ['latin-bold'],
          },
        ],
      },
      {
        family: 'Pretendard',
        display: 'swap',
        split: 'ko',
        fallback: 'ko',
        preload: false,
        faces: [
          { src: 'fonts/pretendard-400.woff2', weight: 400, preload: true, tags: ['ko'] },
          {
            src: 'fonts/pretendard-700.woff2',
            weight: 700,
            split: false,
            fallback: false,
          },
        ],
      },
      {
        family: 'Mono',
        src: 'fonts/mono-400.woff2',
        weight: 400,
      },
    ];

    const equivalentFlatFonts: readonly glyfo.FontFace[] = [
      {
        family: 'Poppins',
        src: 'fonts/poppins-400.woff2',
        weight: 400,
        display: 'optional',
        unicodeRange: [UnicodeRange.ascii, 'U+2000-206F'],
        split: false,
        fallback: false,
        preload: true,
        tags: ['latin'],
      },
      {
        family: 'Poppins',
        src: 'fonts/poppins-600.woff2',
        weight: 600,
        display: 'swap',
        unicodeRange: [UnicodeRange.ascii, 'U+2000-206F'],
        split: false,
        fallback: false,
        preload: false,
        tags: ['latin-bold'],
      },
      {
        family: 'Pretendard',
        src: 'fonts/pretendard-400.woff2',
        weight: 400,
        display: 'swap',
        split: 'ko',
        fallback: 'ko',
        preload: true,
        tags: ['ko'],
      },
      {
        family: 'Pretendard',
        src: 'fonts/pretendard-700.woff2',
        weight: 700,
        display: 'swap',
        split: false,
        fallback: false,
        preload: false,
      },
      {
        family: 'Mono',
        src: 'fonts/mono-400.woff2',
        weight: 400,
      },
    ];

    // Plugin-level defaults (split: 'unicode', fallback: 'latin', preload: true) are inherited by
    // Mono (flat), overridden by group options, and overridden again by per-face options.
    const pluginSharedDefaults = {
      split: 'unicode' as const,
      fallback: 'latin' as const,
      preload: true,
      cache: false,
    };

    const groupedDist = path.join(rootDir, 'dist-grouped');
    const flatDist = path.join(rootDir, 'dist-flat');

    await buildSpa(vite, rootDir, groupedDist, {
      plugins: [glyfo({ ...pluginSharedDefaults, fonts: groupedFonts })],
    });
    await buildSpa(vite, rootDir, flatDist, {
      plugins: [glyfo({ ...pluginSharedDefaults, fonts: equivalentFlatFonts })],
    });

    const groupedAssets = await readFontAssets(groupedDist);
    const flatAssets = await readFontAssets(flatDist);
    expect(groupedAssets.files).toEqual(flatAssets.files);
    expect(groupedAssets.fontsCss).toBe(flatAssets.fontsCss);

    const groupedCss = await readFile(path.join(groupedDist, groupedAssets.fontsCss!), 'utf8');
    const flatCss = await readFile(path.join(flatDist, flatAssets.fontsCss!), 'utf8');
    expect(groupedCss).toBe(flatCss);

    const groupedHtml = await readFile(path.join(groupedDist, 'index.html'), 'utf8');
    const flatHtml = await readFile(path.join(flatDist, 'index.html'), 'utf8');
    expect(groupedHtml).toBe(flatHtml);

    // Verify precedence outcomes in the emitted CSS and HTML:
    // - Poppins 400 inherits group display: optional & unicodeRange, preload: true, no fallback
    // - Poppins 600 overrides display: swap & preload: false
    // - Pretendard 400 inherits group split: 'ko' & fallback: 'ko', overrides preload: true
    // - Pretendard 700 overrides split: false & fallback: false, inherits group preload: false
    // - Mono inherits plugin split: 'unicode', fallback: 'latin', preload: true
    expect(groupedCss).toContain('font-family:"Poppins"');
    expect(groupedCss).toContain('font-display:optional');
    expect(groupedCss).toContain('unicode-range:U+0020-007E,U+2000-206F');
    expect(groupedCss).toContain('--glyfo-pretendard:');
    expect(groupedCss).toContain('--glyfo-mono:');
    expect(groupedCss).not.toContain('--glyfo-poppins:');
    expect(groupedCss).toMatch(/font-family:"Pretendard Fallback[^"]*"[^}]*font-weight:400/);
    expect(groupedCss).not.toMatch(/font-family:"Pretendard Fallback[^"]*"[^}]*font-weight:700/);

    const preloadMatches = Array.from(
      groupedHtml.matchAll(/<link rel="preload" as="font"[^>]*href="([^"]+)"/g),
      (m) => m[1] as string,
    );
    expect(preloadMatches.some((href) => href.includes('poppins-400-'))).toBe(true);
    expect(preloadMatches.some((href) => href.includes('poppins-600-'))).toBe(false);
    expect(preloadMatches.some((href) => href.includes('pretendard-400-'))).toBe(true);
    expect(preloadMatches.some((href) => href.includes('pretendard-700-'))).toBe(false);
    expect(preloadMatches.some((href) => href.includes('mono-400-'))).toBe(true);

    // Verify identical precedence and font serving in dev mode (including virtual:glyfo/manifest)
    await withDevServer(
      vite,
      rootDir,
      { plugins: [glyfo({ ...pluginSharedDefaults, fonts: groupedFonts })] },
      async (localUrl, server) => {
        const devCssRes = await fetch(`${localUrl}@glyfo/fonts.css`);
        expect(devCssRes.status).toBe(200);
        const devCss = await devCssRes.text();
        expect(devCss).toContain('font-family: "Poppins";');
        expect(devCss).toContain('font-display: optional;');
        expect(devCss).toContain('--glyfo-pretendard:');
        expect(devCss).toContain('--glyfo-mono:');
        expect(devCss).not.toContain('--glyfo-poppins:');

        const manifestMod = (await server.ssrLoadModule('virtual:glyfo/manifest')) as {
          readonly fonts: readonly {
            readonly family: string;
            readonly weight: string;
            readonly role: string;
            readonly href: string;
            readonly preload: boolean;
            readonly tags: readonly string[];
            readonly unicodeRange?: string;
          }[];
          readonly variables: Readonly<Record<string, string>>;
        };
        expect(
          manifestMod.fonts.map((f) => [f.family, f.weight, f.role, f.preload, f.tags]),
        ).toEqual([
          ['Poppins', '400', 'single', true, ['latin']],
          ['Poppins', '600', 'single', false, ['latin-bold']],
          ['Pretendard', '400', 'critical', true, ['ko']],
          ['Pretendard', '700', 'single', false, []],
          ['Mono', '400', 'critical', true, []],
        ]);
        expect(manifestMod.variables).toEqual({
          Pretendard: '--glyfo-pretendard',
          Mono: '--glyfo-mono',
        });

        for (const font of manifestMod.fonts) {
          const fontRes = await fetch(new URL(font.href, localUrl));
          expect(fontRes.status).toBe(200);
          expect(fontRes.headers.get('content-type')).toBe('font/woff2');
        }
      },
    );

    // Structural validation rejects malformed grouped entries and option types in both build and dev
    for (const [badOpts, pattern] of [
      [
        { fonts: [{ family: 'EmptyGroup', faces: [] }] },
        /Invalid font family "EmptyGroup" at index 0: `faces` must be a non-empty array/,
      ],
      [
        {
          fonts: [
            {
              family: 'Both',
              src: 'fonts/poppins-400.woff2',
              faces: [{ src: 'fonts/poppins-600.woff2' }],
            },
          ],
        },
        /specify either `src` \(flat face\) or `faces` \(family group\), not both/,
      ],
      [
        {
          fonts: [
            {
              family: 'NestedFamily',
              faces: [{ family: 'Other', src: 'fonts/poppins-400.woff2' }],
            },
          ],
        },
        /nested faces must not specify `family`/,
      ],
      [
        {
          fonts: [{ family: 'BadPreload', src: 'fonts/poppins-400.woff2', preload: 'false' }],
        },
        /Invalid `preload` option for font "BadPreload"/,
      ],
      [
        {
          fonts: [{ family: 'BadTags', src: 'fonts/poppins-400.woff2', tags: 'latin' }],
        },
        /Invalid `tags` option for font "BadTags"/,
      ],
      [
        {
          fonts: [{ family: 'BadFeature', src: 'fonts/poppins-400.woff2', extraFeatures: ['BAD'] }],
        },
        /Invalid `extraFeatures` option for font "BadFeature"/,
      ],
      [
        {
          extraFeatures: ['BAD'],
          fonts: [{ family: 'GoodFace', src: 'fonts/poppins-400.woff2' }],
        },
        /Invalid `extraFeatures` option in plugin options/,
      ],
    ] as const) {
      await expect(
        buildSpa(vite, rootDir, path.join(rootDir, 'dist-bad-group'), {
          plugins: [glyfo({ ...(badOpts as unknown as glyfo.Options), cache: false })],
        }),
      ).rejects.toThrow(pattern);

      await expect(
        vite.createServer({
          configFile: false,
          root: rootDir,
          logLevel: 'silent',
          server: { port: 0 },
          plugins: [glyfo({ ...(badOpts as unknown as glyfo.Options), cache: false })],
        }),
      ).rejects.toThrow(pattern);
    }

    // Invalid group defaults must still be rejected in both prod and dev even when every child
    // face overrides them with valid values.
    for (const [overriddenBadGroup, pattern] of [
      [
        {
          family: 'BadGroupDisplay',
          display: 'bogus',
          faces: [{ src: 'fonts/poppins-400.woff2', display: 'swap' }],
        },
        /Invalid font-display descriptor for "BadGroupDisplay"/,
      ],
      [
        {
          family: 'BadGroupSplit',
          split: 'BAD',
          faces: [{ src: 'fonts/poppins-400.woff2', split: false }],
        },
        /Invalid font family "BadGroupSplit"/,
      ],
      [
        {
          family: 'BadGroupRange',
          unicodeRange: '',
          faces: [{ src: 'fonts/poppins-400.woff2', unicodeRange: UnicodeRange.ascii }],
        },
        /Invalid font family "BadGroupRange"/,
      ],
    ] as const) {
      await expect(
        buildSpa(vite, rootDir, path.join(rootDir, 'dist-bad-group-default'), {
          plugins: [
            glyfo({
              fonts: [overriddenBadGroup as unknown as glyfo.FontEntry],
              cache: false,
            }),
          ],
        }),
      ).rejects.toThrow(pattern);

      await withDevServer(
        vite,
        rootDir,
        {
          plugins: [
            glyfo({
              fonts: [overriddenBadGroup as unknown as glyfo.FontEntry],
              cache: false,
            }),
          ],
        },
        async (localUrl) => {
          const res = await fetch(`${localUrl}@glyfo/fonts.css`);
          expect(res.status).toBe(500);
        },
      );
    }

    // Production virtual:glyfo/manifest preserves tags, preloadLinks filtering, and variables
    const ssrRoot = await makeTempDir();
    await createSpaFixture(ssrRoot);
    await Promise.all([
      writeFile(path.join(ssrRoot, 'fonts', 'poppins-400.woff2'), SYNTHETIC_WOFF2),
      writeFile(path.join(ssrRoot, 'fonts', 'poppins-600.woff2'), SYNTHETIC_WOFF2),
      writeFile(path.join(ssrRoot, 'fonts', 'pretendard-400.woff2'), SYNTHETIC_WOFF2),
      writeFile(
        path.join(ssrRoot, 'src', 'entry-client.ts'),
        `import 'virtual:glyfo/fonts.css';\nimport { fonts, preloadLinks, variables } from 'virtual:glyfo/manifest';\nconsole.log('A가', fonts.length, preloadLinks().length, variables);\n`,
      ),
      writeFile(
        path.join(ssrRoot, 'src', 'entry-server.ts'),
        `import { fonts, preloadLinks, variables } from 'virtual:glyfo/manifest';\nexport function snapshot() {\n  return { fonts, latinPreloads: preloadLinks({ tag: 'latin' }), koPreloads: preloadLinks({ tag: 'ko' }), variables };\n}\n`,
      ),
    ]);
    const ssrClientDist = path.join(ssrRoot, 'dist-client');
    const ssrServerDist = path.join(ssrRoot, 'dist-ssr');
    const ssrBuilder = await vite.createBuilder({
      configFile: false,
      root: ssrRoot,
      logLevel: 'silent',
      environments: {
        client: {
          consumer: 'client',
          build: {
            outDir: ssrClientDist,
            emptyOutDir: true,
            rollupOptions: { input: path.join(ssrRoot, 'src', 'entry-client.ts') },
          },
        },
        ssr: {
          consumer: 'server',
          build: {
            outDir: ssrServerDist,
            emptyOutDir: true,
            ssr: true,
            rollupOptions: { input: path.join(ssrRoot, 'src', 'entry-server.ts') },
          },
        },
      },
      plugins: [
        glyfo({
          cache: false,
          fonts: [
            {
              family: 'Poppins',
              preload: true,
              tags: ['latin'],
              faces: [
                { src: 'fonts/poppins-400.woff2', weight: 400 },
                {
                  src: 'fonts/poppins-600.woff2',
                  weight: 600,
                  preload: false,
                  tags: ['latin-bold'],
                },
              ],
            },
            {
              family: 'Pretendard',
              split: 'ko',
              fallback: 'ko',
              faces: [
                { src: 'fonts/pretendard-400.woff2', weight: 400, preload: true, tags: ['ko'] },
              ],
            },
          ],
        }),
      ],
    });
    await ssrBuilder.buildApp();
    const ssrEntryFile = (await listFilesRecursive(ssrServerDist)).find(
      (f) => f.endsWith('.js') || f.endsWith('.mjs'),
    ) as string;
    const ssrMod = (await import(
      /* @vite-ignore */ `${pathToFileURL(path.join(ssrServerDist, ssrEntryFile)).href}?t=grouped-prod-manifest`
    )) as {
      snapshot(): {
        readonly fonts: readonly {
          readonly family: string;
          readonly weight: string;
          readonly preload: boolean;
          readonly tags: readonly string[];
        }[];
        readonly latinPreloads: readonly { readonly href: string }[];
        readonly koPreloads: readonly { readonly href: string }[];
        readonly variables: Readonly<Record<string, string>>;
      };
    };
    const prodManifest = ssrMod.snapshot();
    expect(prodManifest.fonts.map((f) => [f.family, f.weight, f.preload, f.tags])).toEqual([
      ['Poppins', '400', true, ['latin']],
      ['Poppins', '600', false, ['latin-bold']],
      ['Pretendard', '400', true, ['ko']],
    ]);
    expect(prodManifest.latinPreloads).toHaveLength(1);
    expect(prodManifest.latinPreloads[0]?.href).toContain('poppins-400-');
    expect(prodManifest.koPreloads).toHaveLength(1);
    expect(prodManifest.koPreloads[0]?.href).toContain('pretendard-400-');
    expect(prodManifest.variables).toEqual({ Pretendard: '--glyfo-pretendard' });

    // Feature-policy precedence: preserveAllFeatures (face > group > plugin) and extraFeatures
    // (face replaces group, then merges additively with plugin extraFeatures) produce identical
    // subset cache keys to the equivalent flat configuration.
    const featureCacheDir = path.join(rootDir, 'feature-cache');
    await buildSpa(vite, rootDir, path.join(rootDir, 'dist-feature-flat'), {
      plugins: [
        glyfo({
          cache: { dir: featureCacheDir },
          preserveAllFeatures: true,
          extraFeatures: ['kern'],
          fonts: [
            {
              family: 'FeatA',
              src: 'fonts/poppins-400.woff2',
              preserveAllFeatures: true,
              extraFeatures: ['ss02'],
            },
            {
              family: 'FeatB',
              src: 'fonts/poppins-600.woff2',
              preserveAllFeatures: false,
              extraFeatures: ['tnum'],
            },
            {
              family: 'FeatC',
              src: 'fonts/mono-400.woff2',
              preserveAllFeatures: false,
              extraFeatures: [],
            },
          ],
        }),
      ],
    });
    const cacheFilesBefore = (await listFilesRecursive(featureCacheDir)).sort();
    expect(cacheFilesBefore.length).toBeGreaterThan(0);

    await buildSpa(vite, rootDir, path.join(rootDir, 'dist-feature-grouped'), {
      plugins: [
        glyfo({
          cache: { dir: featureCacheDir },
          preserveAllFeatures: true,
          extraFeatures: ['kern'],
          fonts: [
            {
              family: 'FeatGrouped',
              preserveAllFeatures: false,
              extraFeatures: ['ss02'],
              faces: [
                { src: 'fonts/poppins-400.woff2', preserveAllFeatures: true },
                { src: 'fonts/poppins-600.woff2', extraFeatures: ['tnum'] },
                { src: 'fonts/mono-400.woff2', extraFeatures: [] },
              ],
            },
          ],
        }),
      ],
    });
    // Zero new cache files means every grouped face resolved to the exact same
    // (preserveAllFeatures, extraFeatures) tuple as its flat counterpart.
    expect((await listFilesRecursive(featureCacheDir)).sort()).toEqual(cacheFilesBefore);

    // Reusing a single plugin instance reflects updated options.fonts across builds and dev runs.
    const mutableFonts: glyfo.FontEntry[] = [
      { family: 'FirstFamily', faces: [{ src: 'fonts/poppins-400.woff2', weight: 400 }] },
    ];
    const reusablePlugin = glyfo({ fonts: mutableFonts, cache: false });

    const firstDist = path.join(rootDir, 'dist-reuse-1');
    await buildSpa(vite, rootDir, firstDist, { plugins: [reusablePlugin] });
    const firstCss = await readFile(
      path.join(firstDist, (await readFontAssets(firstDist)).fontsCss!),
      'utf8',
    );
    expect(firstCss).toContain('font-family:"FirstFamily"');

    mutableFonts.splice(0, mutableFonts.length, {
      family: 'SecondFamily',
      faces: [{ src: 'fonts/poppins-600.woff2', weight: 600 }],
    });

    const secondDist = path.join(rootDir, 'dist-reuse-2');
    await buildSpa(vite, rootDir, secondDist, { plugins: [reusablePlugin] });
    const secondCss = await readFile(
      path.join(secondDist, (await readFontAssets(secondDist)).fontsCss!),
      'utf8',
    );
    expect(secondCss).toContain('font-family:"SecondFamily"');
    expect(secondCss).not.toContain('font-family:"FirstFamily"');

    await withDevServer(vite, rootDir, { plugins: [reusablePlugin] }, async (localUrl) => {
      const devCss = await (await fetch(`${localUrl}@glyfo/fonts.css`)).text();
      expect(devCss).toContain('font-family: "SecondFamily";');
      expect(devCss).not.toContain('font-family: "FirstFamily";');
    });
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
});
