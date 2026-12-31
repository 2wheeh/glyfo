import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it, vi } from 'vite-plus/test';

import { type Chunking, Codepoints, Font } from '../../src/index.ts';
import * as SessionAccess from '../../src/internal/SessionAccess.ts';
import { glyfo } from '../../src/vite/index.ts';
import { SYNTHETIC_WOFF2 } from '../fixtures.ts';
import {
  buildSpa,
  loadVite,
  OTS_ERROR_RE,
  readFontAssets,
  readManifestEntry,
  startStaticServer,
  useE2eBrowser,
  useTempDirs,
} from './helpers.ts';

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

const { makeTempDir } = useTempDirs();
const { getBrowser } = useE2eBrowser();

describe('glyfo/vite E2E — unicode-range chunk splitting', () => {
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
    const page = await getBrowser().newPage();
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
        `<!doctype html><html><head><meta charset="UTF-8"></head><body><p>AB</p><script type="module" src="/src/main.ts"></script></body></html>`,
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

  it('interleaves multi-weight split @font-face rules by unicode-range in external and inline CSS', async () => {
    const vite = await loadVite('vite8', '8');
    const rootDir = await makeTempDir();
    const customProfile: Chunking.Profile = {
      id: 'multi-weight-3chunk',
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
      writeFile(path.join(rootDir, 'src', 'main.ts'), `export const v = 1;\n`),
      writeFile(
        path.join(rootDir, 'index.html'),
        `<!doctype html><html><head><meta charset="UTF-8"></head><body><p>AB</p><script type="module" src="/src/main.ts"></script></body></html>`,
      ),
    ]);

    const pluginOpts: glyfo.Options = {
      split: { profile: customProfile },
      preload: true,
      cache: false,
      fonts: [
        { family: 'MultiWeight', src: 'fonts/GlyfoTest.woff2', weight: 400 },
        { family: 'MultiWeight', src: 'fonts/GlyfoTest.woff2', weight: 500, preload: false },
        { family: 'MultiWeight', src: 'fonts/GlyfoTest.woff2', weight: 600 },
      ],
    };

    const parseRulePairs = (css: string): [string, string][] =>
      (css.match(/@font-face\{[^}]*\}/g) ?? []).map((rule) => [
        /font-weight:([^;}]+)/.exec(rule)?.[1] ?? '',
        /unicode-range:([^;}]+)/.exec(rule)?.[1] ?? '',
      ]);

    const expectedPairs: [string, string][] = [
      ['400', 'U+AC00'],
      ['500', 'U+AC00'],
      ['600', 'U+AC00'],
      ['400', 'U+1F600'],
      ['500', 'U+1F600'],
      ['600', 'U+1F600'],
      ['400', 'U+41-42'],
      ['500', 'U+41-42'],
      ['600', 'U+41-42'],
    ];

    const distExt = path.join(rootDir, 'dist-ext');
    await buildSpa(vite, rootDir, distExt, { plugins: [glyfo(pluginOpts)] });
    const extAssets = await readFontAssets(distExt);
    const extCss = await readFile(path.join(distExt, extAssets.fontsCss as string), 'utf8');
    expect(parseRulePairs(extCss)).toEqual(expectedPairs);

    const extRules = extCss.match(/@font-face\{[^}]*\}/g) ?? [];
    const extCritUrl = /url\("([^"]+)"\)/.exec(extRules.at(-1) ?? '')?.[1];
    expect(extCritUrl).toBeDefined();

    const extHtml = await readFile(path.join(distExt, 'index.html'), 'utf8');
    const extPreloads = Array.from(
      extHtml.matchAll(/<link rel="preload"[^>]*href="([^"]+)"/g),
      (m) => m[1],
    );
    expect(extPreloads).toEqual([extCritUrl]);

    const distInline = path.join(rootDir, 'dist-inline');
    await buildSpa(vite, rootDir, distInline, {
      plugins: [glyfo({ ...pluginOpts, inlineCss: true })],
    });
    const inlineHtml = await readFile(path.join(distInline, 'index.html'), 'utf8');
    const inlineCss = /<style data-glyfo>([\s\S]*?)<\/style>/.exec(inlineHtml)?.[1] ?? '';
    expect(parseRulePairs(inlineCss)).toEqual(expectedPairs);
  });
});
