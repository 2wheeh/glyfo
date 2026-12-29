import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vite-plus/test';

import { Font, UnicodeRange } from '../src/index.ts';
import { SubsetExecutor } from '../src/internal/SubsetExecutor.ts';
import * as Wasm from '../src/internal/Wasm.ts';
import * as Woff2 from '../src/internal/Woff2.ts';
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

interface SfntGlyfInspection {
  readonly indexToLocFormat: number;
  readonly headFlagsBit11: boolean;
  readonly glyfLen: number;
  readonly firstFlagOffsets: readonly number[];
  readonly overlapSimpleCount: number;
}

function inspectSfntGlyf(sfnt: Uint8Array): SfntGlyfInspection {
  const view = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const numTables = view.getUint16(4, false);
  const tables = new Map<string, { readonly offset: number; readonly length: number }>();
  for (let i = 0; i < numTables; i += 1) {
    const off = 12 + i * 16;
    const tag = String.fromCharCode(
      sfnt[off] ?? 0,
      sfnt[off + 1] ?? 0,
      sfnt[off + 2] ?? 0,
      sfnt[off + 3] ?? 0,
    );
    tables.set(tag, {
      offset: view.getUint32(off + 8, false),
      length: view.getUint32(off + 12, false),
    });
  }

  const head = tables.get('head');
  const glyf = tables.get('glyf');
  const loca = tables.get('loca');
  const maxp = tables.get('maxp');
  if (!head || !glyf || !loca || !maxp) {
    throw new Error('SFNT is missing required head/glyf/loca/maxp tables');
  }

  const indexToLocFormat = view.getInt16(head.offset + 50, false);
  const headFlags = view.getUint16(head.offset + 16, false);
  const numGlyphs = view.getUint16(maxp.offset + 4, false);
  const readLocaOffset = (gid: number): number =>
    indexToLocFormat === 0
      ? view.getUint16(loca.offset + gid * 2, false) * 2
      : view.getUint32(loca.offset + gid * 4, false);

  const firstFlagOffsets: number[] = [];
  for (let gid = 0; gid < numGlyphs; gid += 1) {
    const start = readLocaOffset(gid);
    const end = readLocaOffset(gid + 1);
    if (end <= start) {
      continue;
    }
    const nContours = view.getInt16(glyf.offset + start, false);
    if (nContours > 0) {
      const instrLenOff = glyf.offset + start + 10 + nContours * 2;
      const instrLen = view.getUint16(instrLenOff, false);
      firstFlagOffsets.push(instrLenOff + 2 + instrLen);
    }
  }

  return {
    indexToLocFormat,
    headFlagsBit11: (headFlags & (1 << 11)) !== 0,
    glyfLen: glyf.length,
    firstFlagOffsets,
    overlapSimpleCount: firstFlagOffsets.filter((off) => ((sfnt[off] ?? 0) & 0x40) !== 0).length,
  };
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

    // Unrelated codepoints excluded by faceUnicodeRange must not bust the cache,
    // while each call still reports its own accurate excludedByFaceRangeCount.
    const rangedCold = await Font.subset(SYNTHETIC_WOFF2, {
      codepoints: [0x0042, 0x0041, 0x005a],
      faceUnicodeRange: 'U+0042',
      cache: { dir: cacheDir, version: 'v1' },
    });
    expect(rangedCold.fromCache).toBe(false);
    expect(rangedCold.diagnostics.excludedByFaceRangeCount).toBe(2);

    const rangedWarm = await Font.subset(SYNTHETIC_WOFF2, {
      codepoints: [0x0042, 0xac00, 0x005a, 0x0059],
      faceUnicodeRange: 'U+0042',
      cache: { dir: cacheDir, version: 'v1' },
    });
    expect(rangedWarm.fromCache).toBe(true);
    expect(rangedWarm.cacheKey).toBe(rangedCold.cacheKey);
    expect(rangedWarm.diagnostics.excludedByFaceRangeCount).toBe(3);

    // Font.Session.subset() also honors disk caching and shares cache entries with Font.subset().
    const session = await Font.open(SYNTHETIC_WOFF2);
    try {
      const fromSession = await session.subset({
        codepoints: [0x0042, 0x0041],
        faceUnicodeRange: 'U+0042',
        cache: { dir: cacheDir, version: 'v1' },
      });
      expect(fromSession.fromCache).toBe(true);
      expect(fromSession.cacheKey).toBe(rangedCold.cacheKey);
      expect(fromSession.diagnostics.excludedByFaceRangeCount).toBe(1);
    } finally {
      session.free();
    }

    // Disposing a session while a cached subset lookup is pending must fail cleanly
    // instead of calling into a freed WASM session pointer.
    const coldCacheDir = await makeTempDir();
    const raceSession = await Font.open(SYNTHETIC_WOFF2);
    const pendingSubset = raceSession.subset({
      codepoints: [0x0041],
      cache: { dir: coldCacheDir },
    });
    raceSession.free();
    await expect(pendingSubset).rejects.toThrow(/disposed/);

    // Mutating the caller's equal-length Uint8Array or Node.js Buffer in place before Font.open()
    // or Font.subset() resolves must not desync cached bytes from the original font digest.
    const fontABytes = (
      await Font.subset(SYNTHETIC_WOFF2, { codepoints: [0x0041], format: 'sfnt' })
    ).bytes;
    const fontBBytes = (
      await Font.subset(SYNTHETIC_WOFF2, { codepoints: [0x0042], format: 'sfnt' })
    ).bytes;
    expect(fontABytes.byteLength).toBe(fontBBytes.byteLength);

    for (const makeMutable of [
      () => new Uint8Array(fontABytes),
      () => Buffer.from(fontABytes),
    ] as const) {
      // 1) Font.open() with immediate mutation before the open promise resolves.
      const mutCacheDir = await makeTempDir();
      const openBuf = makeMutable();
      const openPromise = Font.open(openBuf);
      openBuf.set(fontBBytes);
      const mutSession = await openPromise;
      try {
        const resA = await mutSession.subset({
          codepoints: [0x0041, 0x0042],
          cache: { dir: mutCacheDir },
        });
        const reopenedA = await Font.open(resA.bytes);
        try {
          expect(Array.from(reopenedA.mappedCodepoints())).toEqual([0x0041]);
        } finally {
          reopenedA.free();
        }
        const resB = await Font.subset(fontBBytes, {
          codepoints: [0x0041, 0x0042],
          cache: { dir: mutCacheDir },
        });
        expect(resB.fromCache).toBe(false);
        expect(resB.cacheKey).not.toBe(resA.cacheKey);
      } finally {
        mutSession.free();
      }

      // 2) One-shot Font.subset() with immediate mutation before cache lookup completes.
      const oneshotCacheDir = await makeTempDir();
      const subsetBuf = makeMutable();
      const subsetPromise = Font.subset(subsetBuf, {
        codepoints: [0x0041, 0x0042],
        cache: { dir: oneshotCacheDir },
      });
      subsetBuf.set(fontBBytes);
      const oneshotA = await subsetPromise;
      const reopenedOneA = await Font.open(oneshotA.bytes);
      try {
        expect(Array.from(reopenedOneA.mappedCodepoints())).toEqual([0x0041]);
      } finally {
        reopenedOneA.free();
      }
      const oneshotB = await Font.subset(fontBBytes, {
        codepoints: [0x0041, 0x0042],
        cache: { dir: oneshotCacheDir },
      });
      expect(oneshotB.fromCache).toBe(false);
      expect(oneshotB.cacheKey).not.toBe(oneshotA.cacheKey);
    }

    // SubsetExecutor reuses a single session on cold multi-face misses and opens zero on warm hits.
    const fontPath = path.join(cacheDir, 'synthetic.woff2');
    await writeFile(fontPath, SYNTHETIC_WOFF2);
    const execCacheDir = path.join(cacheDir, 'exec-cache');

    const coldExec = new SubsetExecutor({ cache: { dir: execCacheDir } });
    try {
      const results = await coldExec.runBatch([
        { absPath: fontPath, codepoints: ALL_CODEPOINTS, faceUnicodeRange: 'U+0041' },
        { absPath: fontPath, codepoints: ALL_CODEPOINTS, faceUnicodeRange: 'U+AC00' },
      ]);
      expect(results.every((r) => !r.fromCache && hasWoff2Magic(r.bytes))).toBe(true);
      expect(coldExec.stats.sessionsOpened).toBe(1);
    } finally {
      await coldExec.dispose();
    }

    const warmExec = new SubsetExecutor({ cache: { dir: execCacheDir } });
    try {
      const results = await warmExec.runBatch([
        { absPath: fontPath, codepoints: [...ALL_CODEPOINTS, 0x005a], faceUnicodeRange: 'U+0041' },
        { absPath: fontPath, codepoints: [...ALL_CODEPOINTS, 0x005a], faceUnicodeRange: 'U+AC00' },
      ]);
      expect(results.every((r) => r.fromCache)).toBe(true);
      expect(warmExec.stats.sessionsOpened).toBe(0);
    } finally {
      await warmExec.dispose();
    }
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

  it('prepares WOFF2 tables, patches header lengths with zero padding, and preserves OVERLAP_SIMPLE', async () => {
    const sfnt = (
      await Font.subset(SYNTHETIC_WOFF2, { codepoints: ALL_CODEPOINTS, format: 'sfnt' })
    ).bytes;

    const prepared = await Woff2.prepareWoff2(sfnt);
    expect(Woff2.isWoff2(prepared.headerAndDir)).toBe(true);
    expect(prepared.headerAndDir.byteLength).toBeGreaterThanOrEqual(48);
    expect(prepared.transformedTables.byteLength).toBeGreaterThan(0);

    const prepView = new DataView(
      prepared.headerAndDir.buffer,
      prepared.headerAndDir.byteOffset,
      prepared.headerAndDir.byteLength,
    );
    expect(prepView.getUint32(8, false)).toBe(0); // length placeholder
    expect(prepView.getUint32(16, false)).toBeGreaterThan(0); // totalSfntSize
    expect(prepView.getUint32(20, false)).toBe(0); // totalCompressedSize placeholder

    const encoded = await Woff2.encode(sfnt);
    expect(encoded.byteLength % 4).toBe(0);
    const encView = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    expect(encView.getUint32(8, false)).toBe(encoded.byteLength);
    const compressedLen = encView.getUint32(20, false);
    const unpaddedEnd = prepared.headerAndDir.byteLength + compressedLen;
    const padding = encoded.byteLength - unpaddedEnd;
    expect(padding).toBeGreaterThanOrEqual(0);
    expect(padding).toBeLessThan(4);
    for (let i = unpaddedEnd; i < encoded.byteLength; i += 1) {
      expect(encoded[i]).toBe(0);
    }

    // Reject TTC collections cleanly without trapping WASM.
    await expect(
      Woff2.prepareWoff2(Buffer.from('ttcf\x00\x01\x00\x00\x00\x00\x00\x01')),
    ).rejects.toThrow(/Failed to prepare WOFF2/);

    // Preserve OVERLAP_SIMPLE (simple-glyph flag bit 6) across WOFF2 encode/decode.
    const withOverlap = new Uint8Array(sfnt);
    const flagOffsets = inspectSfntGlyf(withOverlap).firstFlagOffsets;
    expect(flagOffsets.length).toBeGreaterThan(0);
    for (const flagOff of flagOffsets) {
      withOverlap[flagOff] = (withOverlap[flagOff] ?? 0) | 0x40;
    }

    const overlapWoff2 = await Woff2.encode(withOverlap);
    const overlapRoundtrip = await Font.subset(overlapWoff2, {
      codepoints: ALL_CODEPOINTS,
      format: 'sfnt',
    });
    const afterOverlap = inspectSfntGlyf(overlapRoundtrip.bytes);
    expect(afterOverlap.headFlagsBit11).toBe(true);
    expect(afterOverlap.overlapSimpleCount).toBe(flagOffsets.length);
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

  it.skipIf(!existsSync(pretendardPath))(
    'handles PretendardVariable 679-glyph short-loca overflow and preserves OVERLAP_SIMPLE on 2,000 Hangul glyphs',
    async () => {
      const fontBytes = await readFile(pretendardPath);
      const session = await Font.open(fontBytes);
      try {
        // 679 consecutive Hangul glyphs trigger short->long loca promotion during WOFF2 normalization.
        const cps679 = Array.from({ length: 679 }, (_, i) => 0xac00 + i);
        const sfnt679 = await session.subset({ codepoints: cps679, format: 'sfnt' });
        const sfnt679Info = inspectSfntGlyf(sfnt679.bytes);
        expect(sfnt679Info.indexToLocFormat).toBe(0);
        expect(sfnt679Info.glyfLen).toBeLessThan(131_070);

        const woff2_679 = await session.subset({ codepoints: cps679, format: 'woff2' });
        expect(hasWoff2Magic(woff2_679.bytes)).toBe(true);
        const reopened679 = await Font.open(woff2_679.bytes);
        try {
          expect(reopened679.mappedCodepoints()).toHaveLength(679);
        } finally {
          reopened679.free();
        }

        // 2,000 consecutive Hangul glyphs must preserve OVERLAP_SIMPLE across WOFF2 encode/decode.
        const cps2000 = Array.from({ length: 2000 }, (_, i) => 0xac00 + i);
        const sfnt2000 = await session.subset({ codepoints: cps2000, format: 'sfnt' });
        const sfnt2000Info = inspectSfntGlyf(sfnt2000.bytes);
        expect(sfnt2000Info.overlapSimpleCount).toBe(2000);

        const woff2_2000 = await session.subset({ codepoints: cps2000, format: 'woff2' });
        const roundtrip2000 = await Font.subset(woff2_2000.bytes, {
          codepoints: cps2000,
          format: 'sfnt',
        });
        const roundtrip2000Info = inspectSfntGlyf(roundtrip2000.bytes);
        expect(roundtrip2000Info.headFlagsBit11).toBe(true);
        expect(roundtrip2000Info.overlapSimpleCount).toBe(2000);
      } finally {
        session.free();
      }
    },
  );
});
