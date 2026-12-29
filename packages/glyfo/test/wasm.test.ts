import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vite-plus/test';

import { Font, UnicodeRange } from '../src/index.ts';
import * as Wasm from '../src/internal/Wasm.ts';
import {
  ALL_CODEPOINTS,
  createTempDirTracker,
  hasWoff2Magic,
  SYNTHETIC_WOFF2,
} from './fixtures.ts';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../../..');
const wasmJsPath = path.join(repoRoot, 'crates', 'glyfo-wasm', 'pkg', 'glyfo_wasm.js');
const pretendardPath = path.join(repoRoot, '.fixtures', 'fonts', 'PretendardVariable.ttf');

function buildTruncatedMaxpSfnt(): Uint8Array {
  const head = Buffer.alloc(54);
  head.writeUInt16BE(1, 0);
  head.writeUInt32BE(0x5f0f3cf5, 12);
  head.writeUInt16BE(1000, 18);

  const tables: readonly (readonly [string, Buffer])[] = [
    ['head', head],
    ['maxp', Buffer.from([0x00, 0x01])],
  ];
  const header = Buffer.alloc(12 + tables.length * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(tables.length, 4);
  let offset = header.length;
  const chunks: Buffer[] = [header];
  tables.forEach(([tag, data], index) => {
    const recOff = 12 + index * 16;
    header.write(tag, recOff, 'ascii');
    header.writeUInt32BE(offset, recOff + 8);
    header.writeUInt32BE(data.length, recOff + 12);
    const pad = (4 - (data.length % 4)) % 4;
    chunks.push(data, Buffer.alloc(pad));
    offset += data.length + pad;
  });
  return new Uint8Array(Buffer.concat(chunks));
}

const { makeTempDir, cleanup } = createTempDirTracker('glyfo-wasm-test-');

afterEach(cleanup);

describe('WASM integration', () => {
  it('exposes the minimal compiled WASM export surface', async () => {
    if (!existsSync(wasmJsPath)) {
      throw new Error(`Compiled WASM JS glue not found at ${wasmJsPath}. Run "pnpm build:wasm".`);
    }
    const wasmMod = (await import(/* @vite-ignore */ pathToFileURL(wasmJsPath).href)) as Record<
      string,
      unknown
    >;
    expect(Object.keys(wasmMod).sort()).toEqual([
      'FontSession',
      'SubsetOutput',
      'default',
      'initSync',
    ]);
  });

  it('throws native Error instances and enforces one-shot destructive reads on raw SubsetOutput', async () => {
    const rawMod = await Wasm.load();

    let thrown: unknown;
    try {
      new rawMod.FontSession(new Uint8Array([0, 1, 2]));
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(/too short/i);

    const session = new rawMod.FontSession(SYNTHETIC_WOFF2);
    try {
      let subsetErr: unknown;
      try {
        session.subset(new Uint32Array([0x0041]), '{invalid json');
      } catch (err) {
        subsetErr = err;
      }
      expect(subsetErr).toBeInstanceOf(Error);
      expect((subsetErr as Error).message).toMatch(/Invalid subset options JSON/);

      const output = session.subset(new Uint32Array([0x0041]), '{}');
      try {
        const firstBytes = output.take_sfnt_bytes();
        expect(firstBytes.byteLength).toBeGreaterThan(0);
        expect(output.take_sfnt_bytes().byteLength).toBe(0);

        const firstDiagJson = output.take_diagnostics_json();
        expect(() => JSON.parse(firstDiagJson) as unknown).not.toThrow();
        expect(output.take_diagnostics_json()).toBe('');
      } finally {
        output.free();
      }
    } finally {
      session.free();
    }
  });

  it('opens Font.Session, inspects metadata/advances, reuses session, and disposes safely', async () => {
    const session = await Font.open(SYNTHETIC_WOFF2);
    expect(session).toBeInstanceOf(Font.Session);
    try {
      expect(session.inputFormat).toBe('woff2');
      expect(Array.from(session.mappedCodepoints())).toEqual(ALL_CODEPOINTS);
      const metadata: Font.Metadata = session.metadata();
      expect(metadata).toEqual({
        format: 'glyf',
        glyphCount: 5,
        names: {
          family: 'Glyfo Test',
          familyKo: '글리포 테스트',
          subfamily: 'Regular',
          fullName: 'Glyfo Test Regular',
          postscriptName: 'GlyfoTest-Regular',
        },
        metrics: {
          unitsPerEm: 1000,
          ascent: 800,
          descent: -200,
          lineGap: 0,
          weightClass: 400,
          widthClass: 5,
          isItalic: false,
          isMonospace: false,
          useTypoMetrics: true,
        },
        axes: [],
      });

      const advances = session.glyphAdvances([0x0041, 0xac00, 0x005a]);
      expect(advances).toEqual([
        { codepoint: 0x0041, advanceWidth: 650 },
        { codepoint: 0xac00, advanceWidth: 920 },
        { codepoint: 0x005a, advanceWidth: null },
      ]);

      const first = await session.subset({ codepoints: [0x0041], format: 'sfnt' });
      const second = await session.subset({ codepoints: [0xac00], format: 'sfnt' });
      expect(first.bytes.byteLength).toBeGreaterThan(0);
      expect(second.bytes.byteLength).toBeGreaterThan(0);
      expect(first.fromCache).toBe(false);
      expect(first.cacheKey).toBeNull();
    } finally {
      session.free();
      // Double free must be a safe no-op.
      session.free();
    }

    expect(() => session.mappedCodepoints()).toThrow(/disposed/);

    const directSession = await Font.Session.open(SYNTHETIC_WOFF2);
    expect(directSession).toBeInstanceOf(Font.Session);
    directSession[Symbol.dispose]();
    expect(() => directSession.metadata()).toThrow(/disposed/);
  });

  it('subsets to WOFF2 and SFNT with diagnostics, faceUnicodeRange, and re-subset warnings', async () => {
    const woff2Options: Font.subset.Options = { codepoints: [0x0041, 0xac00] };
    const woff2: Font.subset.Result = await Font.subset(SYNTHETIC_WOFF2, woff2Options);
    const woff2Diag: Font.Diagnostics = woff2.diagnostics;
    expect(woff2.format).toBe('woff2');
    expect(hasWoff2Magic(woff2.bytes)).toBe(true);
    expect(woff2Diag).toMatchObject({
      emptySubset: false,
      inputFormat: 'woff2',
      outputFormat: 'woff2',
      inputBytes: SYNTHETIC_WOFF2.byteLength,
      decodedSfntBytes: 1048,
      outputBytes: woff2.bytes.byteLength,
      matchedCount: 2,
      missingCount: 0,
      excludedByFaceRangeCount: 0,
      warning: null,
    });

    const reopened = await Font.open(woff2.bytes);
    try {
      expect(reopened.inputFormat).toBe('woff2');
      expect(Array.from(reopened.mappedCodepoints())).toEqual([0x0041, 0xac00]);
      expect(reopened.metadata().names.family).toBe('Glyfo Test');

      const reSubset = await reopened.subset({ codepoints: [0x0041, 0x0042, 0xac00] });
      expect(reSubset.diagnostics.mappedCount).toBe(2);
      expect(reSubset.diagnostics.missingCount).toBe(1);
      expect(reSubset.diagnostics.missingCodepoints).toEqual([0x0042]);
      expect(reSubset.diagnostics.warning).toMatch(/1\/3/);
    } finally {
      reopened.free();
    }

    const sfnt = await Font.subset(SYNTHETIC_WOFF2, {
      codepoints: [0x0041, 0xac00],
      format: 'sfnt',
    });
    expect(sfnt.format).toBe('sfnt');
    expect(hasWoff2Magic(sfnt.bytes)).toBe(false);
    expect(sfnt.diagnostics.outputBytes).toBe(sfnt.diagnostics.subsetSfntBytes);

    const many = [0x0041];
    for (let cp = 0x4e00; cp < 0x4e46; cp += 1) {
      many.push(cp);
    }
    const truncated = await Font.subset(SYNTHETIC_WOFF2, { codepoints: many });
    expect(truncated.diagnostics.missingCount).toBe(70);
    expect(truncated.diagnostics.missingCodepoints).toHaveLength(64);
    expect(truncated.diagnostics.missingCodepointsTruncated).toBe(true);

    const emptyReq = await Font.subset(SYNTHETIC_WOFF2, { codepoints: [] });
    expect(emptyReq.diagnostics.emptySubset).toBe(true);
    expect(emptyReq.bytes.byteLength).toBe(0);
    expect(emptyReq.diagnostics.warning).toBeTruthy();

    const narrowed = await Font.subset(SYNTHETIC_WOFF2, {
      codepoints: [0x0041, 0x0042, 0x005a],
      faceUnicodeRange: 'U+0041-0042',
    });
    expect(narrowed.diagnostics.excludedByFaceRangeCount).toBe(1);
    expect(narrowed.diagnostics.missingCount).toBe(0);
    expect(narrowed.diagnostics.warning).toBeNull();

    const emptyFaceRange = await Font.subset(SYNTHETIC_WOFF2, {
      codepoints: [0x0041],
      faceUnicodeRange: 'U+AC00',
    });
    expect(emptyFaceRange.diagnostics.emptySubset).toBe(true);
    expect(emptyFaceRange.diagnostics.excludedByFaceRangeCount).toBe(1);
    expect(emptyFaceRange.diagnostics.warning).toMatch(/faceUnicodeRange/);

    for (const badTag of ['bad', 'toolong', 'a\nb ', '한글AB']) {
      await expect(
        Font.subset(SYNTHETIC_WOFF2, { codepoints: [], extraFeatures: [badTag] }),
      ).rejects.toThrow(/Invalid OpenType feature tag/);
    }

    for (const bad of [-1, 1.5, 0xd800, 0xdfff, 0x110000, Number.NaN]) {
      await expect(Font.subset(SYNTHETIC_WOFF2, { codepoints: [bad] })).rejects.toThrow(RangeError);
    }
  });

  it('caches subsets on disk, invalidates on option changes, and self-heals corrupted entries', async () => {
    const cacheDir = await makeTempDir();
    const subsetCached = (overrides: Font.subset.Options = {}) =>
      Font.subset(SYNTHETIC_WOFF2, {
        codepoints: [0x0041, 0xac00],
        cache: { dir: cacheDir, version: 'v1' },
        ...overrides,
      });

    const cold = await subsetCached();
    expect(cold.fromCache).toBe(false);
    expect(cold.cacheKey).toBeTruthy();

    const warm = await subsetCached({ codepoints: [0xac00, 0x0041] });
    expect(warm.fromCache).toBe(true);
    expect(warm.cacheKey).toBe(cold.cacheKey);
    expect(warm.bytes).toEqual(cold.bytes);
    expect(warm.diagnostics).toEqual(cold.diagnostics);

    const invalidations: readonly Font.subset.Options[] = [
      { codepoints: [0x0041] },
      { format: 'sfnt' },
      { preserveAllFeatures: true },
      { cache: { dir: cacheDir, version: 'v2' } },
    ];
    for (const overrides of invalidations) {
      const miss = await subsetCached(overrides);
      expect(miss.fromCache).toBe(false);
      expect(miss.cacheKey).not.toBe(cold.cacheKey);
    }

    const customFeatures = await subsetCached({
      codepoints: [0xac00],
      preserveAllFeatures: false,
      extraFeatures: ['ss02', 'liga', 'ss02'],
    });
    expect(customFeatures.bytes.byteLength).toBeGreaterThan(0);
    const normalizedFeatures = await subsetCached({
      codepoints: [0xac00],
      preserveAllFeatures: false,
      extraFeatures: ['liga', 'ss02'],
    });
    expect(normalizedFeatures.cacheKey).toBe(customFeatures.cacheKey);
    expect(normalizedFeatures.fromCache).toBe(true);

    // Corrupt cached file and verify transparent rebuild + subsequent cache hit.
    await writeFile(path.join(cacheDir, `${cold.cacheKey}.glyfo`), Buffer.from('corrupt'));
    const rebuilt = await subsetCached();
    expect(rebuilt.fromCache).toBe(false);
    expect(rebuilt.bytes).toEqual(cold.bytes);

    const rewarmed = await subsetCached();
    expect(rewarmed.fromCache).toBe(true);
  });

  it('surfaces container and table errors cleanly without trapping the WASM runtime', async () => {
    const cases: readonly (readonly [Uint8Array, RegExp])[] = [
      [new Uint8Array([0, 1, 2]), /too short/i],
      [Buffer.from('wOFFxxxx'), /WOFF1/i],
      [Buffer.from('ttcf\x00\x01\x00\x00'), /Collection/i],
      [Buffer.from('wOF2broken'), /WOFF2/i],
      [buildTruncatedMaxpSfnt(), /`maxp`/],
    ];

    const WasmRuntimeError = (
      globalThis as unknown as { WebAssembly: { RuntimeError: new (message?: string) => Error } }
    ).WebAssembly.RuntimeError;

    for (const [bytes, pattern] of cases) {
      let caught: unknown;
      try {
        await Font.open(bytes);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(WasmRuntimeError);
      expect((caught as Error).message).toMatch(pattern);
    }

    const recovery = await Font.open(SYNTHETIC_WOFF2);
    try {
      expect(Array.from(recovery.mappedCodepoints())).toEqual(ALL_CODEPOINTS);
    } finally {
      recovery.free();
    }
  });

  it.skipIf(!existsSync(pretendardPath))(
    'covers all UnicodeRange presets on PretendardVariable.ttf without missing-glyph warnings',
    async () => {
      const fontBytes = await readFile(pretendardPath);
      const session = await Font.open(fontBytes);
      try {
        const mapped = new Set(session.mappedCodepoints());
        for (const preset of [
          UnicodeRange.ascii,
          UnicodeRange.latin,
          UnicodeRange.hangulSyllables,
          UnicodeRange.hangulJamo,
          UnicodeRange.hangul,
        ]) {
          expect(UnicodeRange.parse(preset).every((cp) => mapped.has(cp))).toBe(true);
        }

        const result = await session.subset({
          codepoints: UnicodeRange.parse([UnicodeRange.latin, UnicodeRange.hangul]),
          format: 'sfnt',
        });
        expect(result.diagnostics.missingCount).toBe(0);
        expect(result.diagnostics.matchedCount).toBe(191 + 11_223);
        expect(result.diagnostics.warning).toBeNull();
      } finally {
        session.free();
      }
    },
  );
});
