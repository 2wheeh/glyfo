import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it, vi } from 'vite-plus/test';

import { Fallback, Font, UnicodeRange } from '../../src/index.ts';
import { glyfo } from '../../src/vite/index.ts';
import { SYNTHETIC_WOFF2 } from '../fixtures.ts';
import {
  buildSpa,
  createDeferred,
  createSpaFixture,
  DEFAULT_FONTS,
  loadVite,
  OTS_ERROR_RE,
  pretendardPath,
  readFontAssets,
  readManifestEntry,
  scaleSfntMetricsForClsTest,
  startStaticServer,
  useE2eBrowser,
  useTempDirs,
  withTimeout,
} from './helpers.ts';

const { makeTempDir } = useTempDirs();
const { getBrowser } = useE2eBrowser();

describe('glyfo/vite E2E — metric-adjusted fallback CSS', () => {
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
      const page = await getBrowser().newPage({ viewport: { width: 800, height: 900 } });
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
      const page = await getBrowser().newPage();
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
