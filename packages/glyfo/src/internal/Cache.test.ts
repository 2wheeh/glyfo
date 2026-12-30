import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vite-plus/test';

import { createTempDirTracker } from '../../test/fixtures.ts';
import type * as Font from '../core/Font.ts';
import * as Cache from './Cache.ts';
import * as Woff2 from './Woff2.ts';

function makeDiagnostics(overrides: Partial<Font.Diagnostics> = {}): Font.Diagnostics {
  return {
    requestedCount: 2,
    excludedByFaceRangeCount: 0,
    matchedCount: 2,
    missingCount: 0,
    missingRatio: 0,
    missingCodepoints: [],
    missingCodepointsTruncated: false,
    mappedCount: 4,
    inputFormat: 'woff2',
    outputFormat: 'woff2',
    inputBytes: 100,
    decodedSfntBytes: 200,
    subsetSfntBytes: 120,
    outputBytes: 8,
    emptySubset: false,
    warning: null,
    ...overrides,
  };
}

const { makeTempDir, cleanup } = createTempDirTracker('glyfo-cache-');

afterEach(cleanup);

describe('Cache', () => {
  it('computes canonical keys sensitive to inputs and options', () => {
    const fontBytes = new Uint8Array([1, 2, 3, 4]);
    const base = {
      fontBytes,
      codepoints: [0xac00, 0x0041, 0x0041],
      format: 'woff2' as const,
      preserveAllFeatures: false,
      extraFeatures: ['ss02', 'liga', 'ss02'],
      version: '1.0.0',
    };

    const key = Cache.computeKey(base);
    expect(
      Cache.computeKey({
        ...base,
        codepoints: [0x0041, 0xac00],
        extraFeatures: ['liga', 'ss02'],
      }),
    ).toBe(key);

    // Precomputed fontDigest produces the exact same key as fontBytes.
    expect(
      Cache.computeKey({
        fontDigest: Cache.hashBytes(fontBytes),
        codepoints: base.codepoints,
        format: base.format,
        preserveAllFeatures: base.preserveAllFeatures,
        extraFeatures: base.extraFeatures,
        version: base.version,
      }),
    ).toBe(key);

    expect(Cache.computeKey({ ...base, fontBytes: new Uint8Array([1, 2, 3, 5]) })).not.toBe(key);
    expect(Cache.computeKey({ ...base, codepoints: [0x0041] })).not.toBe(key);
    expect(Cache.computeKey({ ...base, format: 'sfnt' })).not.toBe(key);
    expect(Cache.computeKey({ ...base, preserveAllFeatures: true })).not.toBe(key);
    expect(Cache.computeKey({ ...base, extraFeatures: ['liga'] })).not.toBe(key);
    expect(Cache.computeKey({ ...base, version: '2.0.0' })).not.toBe(key);

    // WOFF2 keys depend on resolved encoder configuration; SFNT keys exclude it.
    expect(
      Cache.computeKey({
        ...base,
        woff2Encoder: { ...Woff2.ENCODER_CONFIG },
      }),
    ).toBe(key);
    expect(
      Cache.computeKey({
        ...base,
        woff2Encoder: { ...Woff2.ENCODER_CONFIG, revision: Woff2.ENCODER_CONFIG.revision + 1 },
      }),
    ).not.toBe(key);
    expect(
      Cache.computeKey({
        ...base,
        woff2Encoder: { ...Woff2.ENCODER_CONFIG, quality: 9 },
      }),
    ).not.toBe(key);

    const sfntBase = { ...base, format: 'sfnt' as const };
    const sfntKey = Cache.computeKey(sfntBase);
    expect(
      Cache.computeKey({
        ...sfntBase,
        woff2Encoder: { ...Woff2.ENCODER_CONFIG, revision: 99, quality: 5 },
      }),
    ).toBe(sfntKey);
  });

  it('roundtrips woff2 and sfnt entries atomically with no leftover temp files', async () => {
    const dir = await makeTempDir();

    const woff2Bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);
    const woff2Diag = makeDiagnostics({ outputFormat: 'woff2', outputBytes: woff2Bytes.length });
    await Cache.write(dir, 'k-woff2', woff2Bytes, woff2Diag);

    const sfntBytes = new Uint8Array([0x00, 0x01, 0x00, 0x00, 5, 6, 7, 8]);
    const sfntDiag = makeDiagnostics({ outputFormat: 'sfnt', outputBytes: sfntBytes.length });
    await Cache.write(dir, 'k-sfnt', sfntBytes, sfntDiag);

    expect((await readdir(dir)).sort()).toEqual(['k-sfnt.glyfo', 'k-woff2.glyfo']);

    const woff2Hit = await Cache.read(dir, 'k-woff2');
    expect(woff2Hit).toEqual({
      status: 'hit',
      bytes: woff2Bytes,
      diagnostics: woff2Diag,
    });

    const sfntHit = await Cache.read(dir, 'k-sfnt');
    expect(sfntHit).toEqual({
      status: 'hit',
      bytes: sfntBytes,
      diagnostics: sfntDiag,
    });
  });

  it('returns miss for absent files', async () => {
    const dir = await makeTempDir();
    expect(await Cache.read(dir, 'missing')).toEqual({ status: 'miss' });
  });

  it('detects and removes corrupted cache files', async () => {
    const dir = await makeTempDir();

    // Wrong envelope magic
    await writeFile(path.join(dir, 'bad-magic.glyfo'), Buffer.from('BAD!12345678'));
    expect(await Cache.read(dir, 'bad-magic')).toEqual({ status: 'corrupted' });

    // Wrong schema version
    const wrongVer = Buffer.alloc(12);
    wrongVer.write('GLYF', 0, 'ascii');
    wrongVer[4] = 99;
    await writeFile(path.join(dir, 'bad-ver.glyfo'), wrongVer);
    expect(await Cache.read(dir, 'bad-ver')).toEqual({ status: 'corrupted' });

    // Truncated metadata length
    const trunc = Buffer.alloc(10);
    trunc.write('GLYF', 0, 'ascii');
    trunc[4] = 1;
    trunc.writeUInt32BE(500, 5);
    await writeFile(path.join(dir, 'trunc.glyfo'), trunc);
    expect(await Cache.read(dir, 'trunc')).toEqual({ status: 'corrupted' });

    // Invalid JSON metadata
    const badJsonPayload = Buffer.from('{oops');
    const badJson = Buffer.alloc(9 + badJsonPayload.length);
    badJson.write('GLYF', 0, 'ascii');
    badJson[4] = 1;
    badJson.writeUInt32BE(badJsonPayload.length, 5);
    badJsonPayload.copy(badJson, 9);
    await writeFile(path.join(dir, 'bad-json.glyfo'), badJson);
    expect(await Cache.read(dir, 'bad-json')).toEqual({ status: 'corrupted' });

    // Valid envelope but mismatched outputBytes
    const validBytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);
    await Cache.write(dir, 'bad-len', validBytes, makeDiagnostics({ outputBytes: 99 }));
    expect(await Cache.read(dir, 'bad-len')).toEqual({ status: 'corrupted' });

    // Valid envelope and length but invalid inner wOF2 magic
    const notWoff2 = new Uint8Array([0, 0, 0, 0, 1, 2, 3, 4]);
    await Cache.write(
      dir,
      'bad-font',
      notWoff2,
      makeDiagnostics({ outputFormat: 'woff2', outputBytes: notWoff2.length }),
    );
    expect(await Cache.read(dir, 'bad-font')).toEqual({ status: 'corrupted' });

    // Corrupt file should have been unlinked.
    expect(await readdir(dir)).toEqual([]);
  });

  it('roundtrips coverage cache entries and self-heals corrupted coverage files', async () => {
    const dir = await makeTempDir();
    const key = Cache.computeCoverageKey(Cache.hashBytes(new Uint8Array([1, 2, 3])), 'v1');
    expect(await Cache.readCoverage(dir, key)).toEqual({ status: 'miss' });

    const coverage: Cache.CoverageData = {
      mappedCodepoints: new Uint32Array([0x0041, 0x4e00, 0xac00, 0x1f600]),
      variationMappings: new Uint32Array([0x0041, 0xfe0f, 0x4e00, 0xe0100]),
    };
    await Cache.writeCoverage(dir, key, coverage);

    const hit = await Cache.readCoverage(dir, key);
    expect(hit).toEqual({ status: 'hit', coverage });

    // Single-byte payload tampering must fail checksum verification and self-heal.
    const covPath = path.join(dir, `${key}.glycov`);
    const validRaw = await readFile(covPath);
    const tampered = Buffer.from(validRaw);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0x01;
    await writeFile(covPath, tampered);
    expect(await Cache.readCoverage(dir, key)).toEqual({ status: 'corrupted' });
    expect(await readdir(dir)).toEqual([]);

    // Non-strictly-increasing nominal mappings, unmapped bases, and invalid selectors must be rejected.
    await Cache.writeCoverage(dir, key, {
      mappedCodepoints: new Uint32Array([0x0041, 0x0041]),
      variationMappings: new Uint32Array([]),
    });
    expect(await Cache.readCoverage(dir, key)).toEqual({ status: 'corrupted' });

    await Cache.writeCoverage(dir, key, {
      mappedCodepoints: new Uint32Array([0x0041]),
      variationMappings: new Uint32Array([0x4e00, 0xe0100]),
    });
    expect(await Cache.readCoverage(dir, key)).toEqual({ status: 'corrupted' });

    await Cache.writeCoverage(dir, key, {
      mappedCodepoints: new Uint32Array([0x0041]),
      variationMappings: new Uint32Array([0x0041, 0x0042]),
    });
    expect(await Cache.readCoverage(dir, key)).toEqual({ status: 'corrupted' });

    // Corrupt file length / magic must self-heal.
    await writeFile(covPath, Buffer.from('BAD!'));
    expect(await Cache.readCoverage(dir, key)).toEqual({ status: 'corrupted' });
    expect(await readdir(dir)).toEqual([]);
  });

  it('roundtrips measurements cache atomically and self-heals corrupted entries', async () => {
    const dir = await makeTempDir();
    const digest = Cache.hashBytes(new Uint8Array([9, 8, 7]));
    const key1 = Cache.computeMeasurementsKey(digest, '1', 'v1');
    const key2 = Cache.computeMeasurementsKey(digest, '2', 'v1');
    const key3 = Cache.computeMeasurementsKey(digest, '1', 'v2');
    expect(key1).not.toBe(key2);
    expect(key1).not.toBe(key3);

    expect(await Cache.readMeasurements(dir, key1)).toEqual({ status: 'miss' });

    const sample = {
      sampleRevision: '1',
      metrics: {
        unitsPerEm: 1000,
        ascent: 952,
        descent: -241,
        lineGap: 0,
        weightClass: 400,
        widthClass: 5,
        isItalic: false,
        isMonospace: false,
        useTypoMetrics: true,
      },
      names: {
        family: 'Pretendard',
        familyKo: '프리텐다드',
        subfamily: 'Regular',
        fullName: 'Pretendard Regular',
        postscriptName: 'Pretendard-Regular',
      },
      axes: [{ tag: 'wght', minValue: 45, defaultValue: 400, maxValue: 920 }],
      advances: [
        { codepoint: 0x0041, advanceWidth: 640 },
        { codepoint: 0xac00, advanceWidth: 864 },
        { codepoint: 0x3042, advanceWidth: null },
      ],
    };

    await Cache.writeMeasurements(dir, key1, sample);
    expect(await Cache.readMeasurements(dir, key1)).toEqual({
      status: 'hit',
      measurements: sample,
    });

    const filePath = path.join(dir, `${key1}.glymet`);
    const raw = await readFile(filePath);
    const tampered = Buffer.from(raw);
    tampered[tampered.byteLength - 1] = (tampered[tampered.byteLength - 1] ?? 0) ^ 0xff;
    await writeFile(filePath, tampered);
    expect(await Cache.readMeasurements(dir, key1)).toEqual({ status: 'corrupted' });
    expect(await Cache.readMeasurements(dir, key1)).toEqual({ status: 'miss' });
  });
});
