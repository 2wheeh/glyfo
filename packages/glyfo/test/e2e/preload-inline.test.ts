import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import { glyfo } from '../../src/vite/index.ts';
import {
  buildSpa,
  createDeferred,
  createSpaFixture,
  DEFAULT_FONTS,
  loadVite,
  readAllManifestEntries,
  readFontAssets,
  readManifestEntry,
  startStaticServer,
  useE2eBrowser,
  useTempDirs,
  VITE_VERSIONS,
  withDevServer,
} from './helpers.ts';

const { makeTempDir } = useTempDirs();
const { getBrowser, verifyDistInChrome, verifyPreloadBeforeStylesheet } = useE2eBrowser();

describe('glyfo/vite E2E — preload & inlineCss', () => {
  describe.each(VITE_VERSIONS)('%s compatibility matrix', (alias, expectedMajor) => {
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
      const context = await getBrowser().newContext();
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
  });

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
});
