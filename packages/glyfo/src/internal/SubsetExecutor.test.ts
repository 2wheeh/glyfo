import { afterEach, describe, expect, it } from 'vite-plus/test';

import { createTempDirTracker } from '../../test/fixtures.ts';
import type * as Font from '../core/Font.ts';
import { SubsetExecutor } from './SubsetExecutor.ts';

const { makeTempDir, cleanup } = createTempDirTracker('glyfo-executor-');

afterEach(cleanup);

function makeFakeWoff2(seed: number): Uint8Array {
  return new Uint8Array([0x77, 0x4f, 0x46, 0x32, seed & 0xff, (seed >> 8) & 0xff, 0, 1]);
}

function makeFakeSession(options: {
  readonly onSubset: (
    subsetOpts: Font.subset.Options,
  ) => Promise<Font.subset.Result> | Font.subset.Result;
  readonly onFree: () => void;
}): Font.Session {
  return {
    inputFormat: 'woff2',
    mappedCodepoints: () => new Uint32Array(),
    metadata: () => {
      throw new Error('not used');
    },
    glyphAdvances: () => [],
    subset: (subsetOpts: Font.subset.Options = {}) => Promise.resolve(options.onSubset(subsetOpts)),
    free: () => options.onFree(),
    [Symbol.dispose]: () => options.onFree(),
  } as unknown as Font.Session;
}

function makeDiagnostics(codepoints: readonly number[], outputBytes: number): Font.Diagnostics {
  return {
    requestedCount: codepoints.length,
    excludedByFaceRangeCount: 0,
    matchedCount: codepoints.length,
    missingCount: 0,
    missingRatio: 0,
    missingCodepoints: [],
    missingCodepointsTruncated: false,
    mappedCount: 10,
    inputFormat: 'woff2',
    outputFormat: 'woff2',
    inputBytes: 100,
    decodedSfntBytes: 200,
    subsetSfntBytes: 120,
    outputBytes,
    emptySubset: codepoints.length === 0,
    warning: codepoints.length === 0 ? 'Empty request: 0 codepoints requested.' : null,
  };
}

describe('SubsetExecutor', () => {
  it('reuses a single lazy session per source, deduplicates requests, and opens zero sessions on cache hits', async () => {
    const cacheDir = await makeTempDir();
    const readCounts = new Map<string, number>();
    const openCounts = new Map<string, number>();
    let freedCount = 0;

    const createExecutor = () =>
      new SubsetExecutor({
        cache: { dir: cacheDir, version: 'v1' },
        concurrency: 2,
        readFontBytes: async (absPath) => {
          readCounts.set(absPath, (readCounts.get(absPath) ?? 0) + 1);
          return new TextEncoder().encode(`font:${absPath}`);
        },
        openSession: async (_bytes, absPath) => {
          openCounts.set(absPath, (openCounts.get(absPath) ?? 0) + 1);
          return makeFakeSession({
            onSubset: (opts) => {
              const cps = Array.from(opts.codepoints ?? []);
              const bytes = makeFakeWoff2(cps[0] ?? 0);
              return {
                bytes,
                format: opts.format ?? 'woff2',
                fromCache: false,
                cacheKey: null,
                diagnostics: makeDiagnostics(cps, bytes.byteLength),
              };
            },
            onFree: () => {
              freedCount += 1;
            },
          });
        },
      });

    // Cold run: 3 faces sharing 1 source font (2 distinct face ranges + 1 duplicate).
    const cold = createExecutor();
    let coldResults: Font.subset.Result[];
    try {
      coldResults = await cold.runBatch([
        { absPath: '/fonts/a.ttf', codepoints: [0x0041, 0xac00], faceUnicodeRange: 'U+0041' },
        { absPath: '/fonts/a.ttf', codepoints: [0x0041, 0xac00], faceUnicodeRange: 'U+AC00' },
        { absPath: '/fonts/a.ttf', codepoints: [0x0041, 0xac00], faceUnicodeRange: 'U+0041' },
      ]);
    } finally {
      await cold.dispose();
    }

    expect(coldResults).toHaveLength(3);
    expect(coldResults.every((r) => !r.fromCache)).toBe(true);
    expect(readCounts.get('/fonts/a.ttf')).toBe(1);
    expect(openCounts.get('/fonts/a.ttf')).toBe(1);
    expect(freedCount).toBe(1);
    expect(cold.stats).toEqual({
      sessionsOpened: 1,
      cacheHits: 0,
      cacheMisses: 2,
      deduplicatedRequests: 1,
    });

    // Warm run with additional unrelated characters outside each faceUnicodeRange:
    // cache keys must still hit, zero sessions opened, and excludedByFaceRangeCount updated accurately.
    openCounts.clear();
    const warm = createExecutor();
    let warmResults: Font.subset.Result[];
    try {
      warmResults = await warm.runBatch([
        {
          absPath: '/fonts/a.ttf',
          codepoints: [0x0041, 0xac00, 0x0042, 0x0043],
          faceUnicodeRange: 'U+0041',
        },
        {
          absPath: '/fonts/a.ttf',
          codepoints: [0x0041, 0xac00, 0x0042, 0x0043, 0x0044],
          faceUnicodeRange: 'U+AC00',
        },
      ]);
    } finally {
      await warm.dispose();
    }

    expect(warmResults.every((r) => r.fromCache)).toBe(true);
    expect(warmResults[0]?.diagnostics.excludedByFaceRangeCount).toBe(3);
    expect(warmResults[1]?.diagnostics.excludedByFaceRangeCount).toBe(4);
    expect(openCounts.size).toBe(0);
    expect(warm.stats).toEqual({
      sessionsOpened: 0,
      cacheHits: 2,
      cacheMisses: 0,
      deduplicatedRequests: 0,
    });
  });

  it('enforces bounded concurrency and preserves declaration order', async () => {
    let active = 0;
    let maxActive = 0;

    const executor = new SubsetExecutor({
      cache: false,
      concurrency: 2,
      readFontBytes: async (absPath) => new TextEncoder().encode(absPath),
      openSession: async () =>
        makeFakeSession({
          onSubset: async (opts) => {
            const cps = Array.from(opts.codepoints ?? []);
            const cp = cps[0] ?? 0;
            active += 1;
            maxActive = Math.max(maxActive, active);
            // Reverse completion delays so later jobs finish before earlier ones.
            await new Promise((resolve) => setTimeout(resolve, (0x0046 - cp) * 10));
            active -= 1;
            const bytes = makeFakeWoff2(cp);
            return {
              bytes,
              format: 'woff2',
              fromCache: false,
              cacheKey: null,
              diagnostics: makeDiagnostics(cps, bytes.byteLength),
            };
          },
          onFree: () => {},
        }),
    });

    try {
      const results = await executor.runBatch([
        { absPath: '/fonts/a.ttf', codepoints: [0x0041] },
        { absPath: '/fonts/a.ttf', codepoints: [0x0042] },
        { absPath: '/fonts/a.ttf', codepoints: [0x0043] },
        { absPath: '/fonts/a.ttf', codepoints: [0x0044] },
        { absPath: '/fonts/a.ttf', codepoints: [0x0045] },
      ]);
      expect(maxActive).toBe(2);
      expect(results.map((r) => r.bytes[4])).toEqual([0x41, 0x42, 0x43, 0x44, 0x45]);
    } finally {
      await executor.dispose();
    }
  });

  it('drains in-flight work before throwing and disposes opened sessions on failure', async () => {
    let inFlightCompleted = false;
    let freed = false;

    const executor = new SubsetExecutor({
      cache: false,
      concurrency: 2,
      readFontBytes: async (absPath) => new TextEncoder().encode(absPath),
      openSession: async () =>
        makeFakeSession({
          onSubset: async (opts) => {
            const cp = Array.from(opts.codepoints ?? [])[0] ?? 0;
            if (cp === 0x0042) {
              throw new Error('boom on second job');
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
            inFlightCompleted = true;
            const bytes = makeFakeWoff2(cp);
            return {
              bytes,
              format: 'woff2',
              fromCache: false,
              cacheKey: null,
              diagnostics: makeDiagnostics([cp], bytes.byteLength),
            };
          },
          onFree: () => {
            expect(inFlightCompleted).toBe(true);
            freed = true;
          },
        }),
    });

    let caught: unknown;
    try {
      await executor.runBatch([
        { absPath: '/fonts/a.ttf', codepoints: [0x0041] },
        {
          absPath: '/fonts/a.ttf',
          codepoints: [0x0042],
          wrapError: (err) => new Error(`wrapped: ${(err as Error).message}`, { cause: err }),
        },
        { absPath: '/fonts/a.ttf', codepoints: [0x0043] },
      ]);
    } catch (err) {
      caught = err;
    } finally {
      await executor.dispose();
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('wrapped: boom on second job');
    expect(inFlightCompleted).toBe(true);
    expect(freed).toBe(true);
  });

  it('prevents session leaks on concurrent dispose and preserves undefined rejections', async () => {
    const cacheDir = await makeTempDir();
    let opened = 0;
    let freed = 0;

    const executor = new SubsetExecutor({
      cache: { dir: cacheDir },
      readFontBytes: async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return new TextEncoder().encode('concurrent-dispose-font');
      },
      openSession: async () => {
        opened += 1;
        return makeFakeSession({
          onSubset: (opts) => {
            const cps = Array.from(opts.codepoints ?? []);
            const bytes = makeFakeWoff2(cps[0] ?? 0);
            return {
              bytes,
              format: 'woff2',
              fromCache: false,
              cacheKey: null,
              diagnostics: makeDiagnostics(cps, bytes.byteLength),
            };
          },
          onFree: () => {
            freed += 1;
          },
        });
      },
    });

    const batchPromise = executor.runBatch([{ absPath: '/fonts/race.ttf', codepoints: [0x0041] }]);
    const disposePromise = executor.dispose();
    await Promise.allSettled([batchPromise, disposePromise]);
    expect(freed).toBe(opened);

    // Rejecting with `undefined` must still invoke wrapError rather than losing error context.
    const undefExec = new SubsetExecutor({
      cache: false,
      readFontBytes: () => Promise.reject(undefined),
    });
    let caughtUndef: unknown;
    try {
      await undefExec.runBatch([
        {
          absPath: '/fonts/undef.ttf',
          codepoints: [0x0041],
          wrapError: (err) => new Error(`wrapped-undef:${String(err)}`),
        },
      ]);
    } catch (err) {
      caughtUndef = err;
    } finally {
      await undefExec.dispose();
    }
    expect(caughtUndef).toBeInstanceOf(Error);
    expect((caughtUndef as Error).message).toBe('wrapped-undef:undefined');
  });
});
