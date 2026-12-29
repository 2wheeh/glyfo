import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vite-plus/test';

import { computeCacheKey, readCacheEntry, writeCacheEntry } from './cache.ts';
import type { SubsetDiagnostics } from './types.ts';

function makeDiagnostics(overrides: Partial<SubsetDiagnostics> = {}): SubsetDiagnostics {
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

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'glyfo-cache-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('cache', () => {
  it('computes canonical keys sensitive to inputs and options', () => {
    const base = {
      fontBytes: new Uint8Array([1, 2, 3, 4]),
      codepoints: [0xac00, 0x0041, 0x0041],
      format: 'woff2' as const,
      preserveAllFeatures: false,
      extraFeatures: ['ss02', 'liga', 'ss02'],
      excludedByFaceRangeCount: 0,
      version: '1.0.0',
    };

    const key = computeCacheKey(base);
    expect(
      computeCacheKey({
        ...base,
        codepoints: [0x0041, 0xac00],
        extraFeatures: ['liga', 'ss02'],
      }),
    ).toBe(key);

    expect(computeCacheKey({ ...base, fontBytes: new Uint8Array([1, 2, 3, 5]) })).not.toBe(key);
    expect(computeCacheKey({ ...base, codepoints: [0x0041] })).not.toBe(key);
    expect(computeCacheKey({ ...base, format: 'sfnt' })).not.toBe(key);
    expect(computeCacheKey({ ...base, preserveAllFeatures: true })).not.toBe(key);
    expect(computeCacheKey({ ...base, extraFeatures: ['liga'] })).not.toBe(key);
    expect(computeCacheKey({ ...base, excludedByFaceRangeCount: 1 })).not.toBe(key);
    expect(computeCacheKey({ ...base, version: '2.0.0' })).not.toBe(key);
  });

  it('roundtrips woff2 and sfnt entries atomically with no leftover temp files', async () => {
    const dir = await makeTempDir();

    const woff2Bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);
    const woff2Diag = makeDiagnostics({ outputFormat: 'woff2', outputBytes: woff2Bytes.length });
    await writeCacheEntry(dir, 'k-woff2', woff2Bytes, woff2Diag);

    const sfntBytes = new Uint8Array([0x00, 0x01, 0x00, 0x00, 5, 6, 7, 8]);
    const sfntDiag = makeDiagnostics({ outputFormat: 'sfnt', outputBytes: sfntBytes.length });
    await writeCacheEntry(dir, 'k-sfnt', sfntBytes, sfntDiag);

    expect((await readdir(dir)).sort()).toEqual(['k-sfnt.glyfo', 'k-woff2.glyfo']);

    const woff2Hit = await readCacheEntry(dir, 'k-woff2');
    expect(woff2Hit).toEqual({
      status: 'hit',
      bytes: woff2Bytes,
      diagnostics: woff2Diag,
    });

    const sfntHit = await readCacheEntry(dir, 'k-sfnt');
    expect(sfntHit).toEqual({
      status: 'hit',
      bytes: sfntBytes,
      diagnostics: sfntDiag,
    });
  });

  it('returns miss for absent files', async () => {
    const dir = await makeTempDir();
    expect(await readCacheEntry(dir, 'missing')).toEqual({ status: 'miss' });
  });

  it('detects and removes corrupted cache files', async () => {
    const dir = await makeTempDir();

    // Wrong envelope magic
    await writeFile(path.join(dir, 'bad-magic.glyfo'), Buffer.from('BAD!12345678'));
    expect(await readCacheEntry(dir, 'bad-magic')).toEqual({ status: 'corrupted' });

    // Wrong schema version
    const wrongVer = Buffer.alloc(12);
    wrongVer.write('GLYF', 0, 'ascii');
    wrongVer[4] = 99;
    await writeFile(path.join(dir, 'bad-ver.glyfo'), wrongVer);
    expect(await readCacheEntry(dir, 'bad-ver')).toEqual({ status: 'corrupted' });

    // Truncated metadata length
    const trunc = Buffer.alloc(10);
    trunc.write('GLYF', 0, 'ascii');
    trunc[4] = 1;
    trunc.writeUInt32BE(500, 5);
    await writeFile(path.join(dir, 'trunc.glyfo'), trunc);
    expect(await readCacheEntry(dir, 'trunc')).toEqual({ status: 'corrupted' });

    // Invalid JSON metadata
    const badJsonPayload = Buffer.from('{oops');
    const badJson = Buffer.alloc(9 + badJsonPayload.length);
    badJson.write('GLYF', 0, 'ascii');
    badJson[4] = 1;
    badJson.writeUInt32BE(badJsonPayload.length, 5);
    badJsonPayload.copy(badJson, 9);
    await writeFile(path.join(dir, 'bad-json.glyfo'), badJson);
    expect(await readCacheEntry(dir, 'bad-json')).toEqual({ status: 'corrupted' });

    // Valid envelope but mismatched outputBytes
    const validBytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]);
    await writeCacheEntry(dir, 'bad-len', validBytes, makeDiagnostics({ outputBytes: 99 }));
    expect(await readCacheEntry(dir, 'bad-len')).toEqual({ status: 'corrupted' });

    // Valid envelope and length but invalid inner wOF2 magic
    const notWoff2 = new Uint8Array([0, 0, 0, 0, 1, 2, 3, 4]);
    await writeCacheEntry(
      dir,
      'bad-font',
      notWoff2,
      makeDiagnostics({ outputFormat: 'woff2', outputBytes: notWoff2.length }),
    );
    expect(await readCacheEntry(dir, 'bad-font')).toEqual({ status: 'corrupted' });

    // Corrupt file should have been unlinked.
    expect(await readdir(dir)).toEqual([]);

    // Sanity check that a valid entry survives untouched.
    await writeCacheEntry(
      dir,
      'good',
      validBytes,
      makeDiagnostics({ outputFormat: 'woff2', outputBytes: validBytes.length }),
    );
    const saved = await readFile(path.join(dir, 'good.glyfo'));
    expect(saved.byteLength).toBeGreaterThan(9);
  });
});
