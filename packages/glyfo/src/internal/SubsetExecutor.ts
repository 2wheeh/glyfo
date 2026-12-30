import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';

import * as Fallback from '../core/Fallback.ts';
import * as Font from '../core/Font.ts';
import type * as UnicodeRange from '../core/UnicodeRange.ts';
import * as Cache from './Cache.ts';
import * as Policy from './Policy.ts';
import * as Scalar from './Scalar.ts';
import * as SessionAccess from './SessionAccess.ts';

export const DEFAULT_CONCURRENCY = Math.max(1, Math.min(4, availableParallelism()));

export interface FontCoverage {
  readonly mappedCodepoints: Uint32Array;
  readonly variationMappings: Uint32Array;
  readonly selectorsByBase: ReadonlyMap<number, readonly number[]>;
}

export interface SubsetJob {
  readonly absPath: string;
  readonly codepoints?: Iterable<number>;
  readonly extraChars?: string;
  readonly unicodeRanges?: UnicodeRange.Input;
  readonly faceUnicodeRange?: UnicodeRange.Input;
  readonly format?: Font.OutputFormat;
  readonly preserveAllFeatures?: boolean;
  readonly extraFeatures?: readonly string[];
  readonly wrapError?: (err: unknown) => Error;
}

export interface ExecutorOptions {
  readonly cache?: boolean | Font.CacheOptions;
  readonly concurrency?: number;
  readonly readFontBytes?: (absPath: string) => Promise<Uint8Array>;
  readonly openSession?: (fontBytes: Uint8Array, absPath: string) => Promise<Font.Session>;
  readonly readVariationMappings?: (session: Font.Session) => Uint32Array;
}

export interface ExecutorStats {
  readonly sessionsOpened: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly coverageCacheHits: number;
  readonly coverageCacheMisses: number;
  readonly measurementsCacheHits: number;
  readonly measurementsCacheMisses: number;
  readonly deduplicatedRequests: number;
}

interface SourceState {
  bytesPromise?: Promise<Uint8Array>;
  digestPromise?: Promise<string>;
  sessionPromise?: Promise<Font.Session>;
  coveragePromise?: Promise<FontCoverage>;
  measurementsPromise?: Promise<Fallback.Measurements>;
}

interface PhysicalTask {
  readonly physicalKey: string;
  readonly absPath: string;
  readonly effectiveCodepoints: readonly number[];
  readonly format: Font.OutputFormat;
  readonly preserveAllFeatures: boolean;
  readonly extraFeatures: readonly string[];
  readonly firstJobIndex: number;
  readonly wrapError: ((err: unknown) => Error) | undefined;
  cacheKey: string | null;
  result?: Font.subset.Result;
  hasError: boolean;
  error?: unknown;
}

interface PreparedJob {
  readonly physicalKey: string;
  readonly excludedByFaceRangeCount: number;
}

function buildSelectorsByBase(variationMappings: Uint32Array): Map<number, number[]> {
  const map = new Map<number, number[]>();
  for (let i = 0; i + 1 < variationMappings.length; i += 2) {
    const base = variationMappings[i] as number;
    const selector = variationMappings[i + 1] as number;
    if (!Scalar.isVariationSelector(selector)) {
      continue;
    }
    let list = map.get(base);
    if (list === undefined) {
      list = [selector];
      map.set(base, list);
    } else if (!list.includes(selector)) {
      list.push(selector);
    }
  }
  return map;
}

function buildCoverage(data: Cache.CoverageData): FontCoverage {
  return {
    mappedCodepoints: data.mappedCodepoints,
    variationMappings: data.variationMappings,
    selectorsByBase: buildSelectorsByBase(data.variationMappings),
  };
}

/**
 * Appends all valid variation selectors applicable to `baseCodepoints` so binary subsets preserve
 * `cmap` format 14/15 mappings for every base they own, without advertising selectors in CSS.
 */
export function attachApplicableVariationSelectors(
  coverage: FontCoverage,
  baseCodepoints: readonly number[],
): readonly number[] {
  if (coverage.selectorsByBase.size === 0 || baseCodepoints.length === 0) {
    return baseCodepoints;
  }
  const selectors = new Set<number>();
  for (const base of baseCodepoints) {
    const applicable = coverage.selectorsByBase.get(base);
    if (applicable !== undefined) {
      for (const sel of applicable) {
        selectors.add(sel);
      }
    }
  }
  if (selectors.size === 0) {
    return baseCodepoints;
  }
  return [...baseCodepoints, ...Array.from(selectors).sort((a, b) => a - b)];
}

function buildPhysicalKey(
  absPath: string,
  effectiveCodepoints: readonly number[],
  format: Font.OutputFormat,
  preserveAllFeatures: boolean,
  extraFeatures: readonly string[],
): string {
  const cpSegment = effectiveCodepoints.map((cp) => cp.toString(16)).join(',');
  return JSON.stringify([absPath, cpSegment, format, preserveAllFeatures, extraFeatures]);
}

function defaultReadVariationMappings(session: Font.Session): Uint32Array {
  return SessionAccess.getRawSession(session).variation_mappings();
}

export class SubsetExecutor {
  readonly #cacheDir: string | null;
  readonly #cacheVersion: string | undefined;
  readonly #concurrency: number;
  readonly #readFontBytes: (absPath: string) => Promise<Uint8Array>;
  readonly #openSession: (fontBytes: Uint8Array, absPath: string) => Promise<Font.Session>;
  readonly #readVariationMappings: (session: Font.Session) => Uint32Array;
  readonly #sources = new Map<string, SourceState>();
  readonly #completedPhysical = new Map<string, Font.subset.Result>();
  readonly #activeOperations = new Set<Promise<unknown>>();

  #disposed = false;
  #sessionsOpened = 0;
  #cacheHits = 0;
  #cacheMisses = 0;
  #coverageCacheHits = 0;
  #coverageCacheMisses = 0;
  #measurementsCacheHits = 0;
  #measurementsCacheMisses = 0;
  #deduplicatedRequests = 0;

  constructor(options: ExecutorOptions = {}) {
    if (options.cache) {
      this.#cacheDir = Cache.resolveDir(options.cache);
      this.#cacheVersion = options.cache === true ? undefined : options.cache.version;
    } else {
      this.#cacheDir = null;
      this.#cacheVersion = undefined;
    }

    const requestedConcurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    if (!Number.isInteger(requestedConcurrency) || requestedConcurrency < 1) {
      throw new RangeError(
        `Invalid SubsetExecutor concurrency: ${requestedConcurrency} (expected positive integer).`,
      );
    }
    this.#concurrency = requestedConcurrency;
    this.#readFontBytes =
      options.readFontBytes ?? (async (absPath) => new Uint8Array(await readFile(absPath)));
    this.#openSession = options.openSession ?? ((bytes) => Font.open(bytes));
    this.#readVariationMappings = options.readVariationMappings ?? defaultReadVariationMappings;
  }

  get stats(): ExecutorStats {
    return {
      sessionsOpened: this.#sessionsOpened,
      cacheHits: this.#cacheHits,
      cacheMisses: this.#cacheMisses,
      coverageCacheHits: this.#coverageCacheHits,
      coverageCacheMisses: this.#coverageCacheMisses,
      measurementsCacheHits: this.#measurementsCacheHits,
      measurementsCacheMisses: this.#measurementsCacheMisses,
      deduplicatedRequests: this.#deduplicatedRequests,
    };
  }

  #assertAlive(): void {
    if (this.#disposed) {
      throw new Error('SubsetExecutor has been disposed.');
    }
  }

  #trackOperation<T>(promise: Promise<T>): Promise<T> {
    this.#activeOperations.add(promise);
    return promise.finally(() => {
      this.#activeOperations.delete(promise);
    });
  }

  #getSource(absPath: string): SourceState {
    let state = this.#sources.get(absPath);
    if (state === undefined) {
      state = {};
      this.#sources.set(absPath, state);
    }
    return state;
  }

  getBytes(absPath: string): Promise<Uint8Array> {
    this.#assertAlive();
    const state = this.#getSource(absPath);
    if (state.bytesPromise === undefined) {
      state.bytesPromise = this.#readFontBytes(absPath);
    }
    return state.bytesPromise;
  }

  getDigest(absPath: string): Promise<string> {
    this.#assertAlive();
    const state = this.#getSource(absPath);
    if (state.digestPromise === undefined) {
      state.digestPromise = this.getBytes(absPath).then((bytes) => Cache.hashBytes(bytes));
    }
    return state.digestPromise;
  }

  openSession(absPath: string): Promise<Font.Session> {
    this.#assertAlive();
    const state = this.#getSource(absPath);
    if (state.sessionPromise === undefined) {
      state.sessionPromise = this.getBytes(absPath).then(async (bytes) => {
        if (this.#disposed) {
          throw new Error('SubsetExecutor has been disposed.');
        }
        const digest = state.digestPromise !== undefined ? await state.digestPromise : null;
        if (this.#disposed) {
          throw new Error('SubsetExecutor has been disposed.');
        }
        SessionAccess.setPendingDigest(bytes, digest);
        let session: Font.Session;
        try {
          session = await this.#openSession(bytes, absPath);
        } finally {
          SessionAccess.takePendingDigest(bytes);
        }
        if (this.#disposed) {
          session.free();
          throw new Error('SubsetExecutor has been disposed.');
        }
        this.#sessionsOpened += 1;
        return session;
      });
    }
    return state.sessionPromise;
  }

  getCoverage(absPath: string): Promise<FontCoverage> {
    this.#assertAlive();
    const state = this.#getSource(absPath);
    if (state.coveragePromise === undefined) {
      state.coveragePromise = this.#trackOperation(this.#loadCoverage(absPath));
    }
    return state.coveragePromise;
  }

  async #loadCoverage(absPath: string): Promise<FontCoverage> {
    let coverageKey: string | null = null;
    if (this.#cacheDir !== null) {
      const fontDigest = await this.getDigest(absPath);
      this.#assertAlive();
      coverageKey = Cache.computeCoverageKey(fontDigest, this.#cacheVersion);
      const cached = await Cache.readCoverage(this.#cacheDir, coverageKey);
      if (cached.status === 'hit') {
        this.#coverageCacheHits += 1;
        return buildCoverage(cached.coverage);
      }
      this.#assertAlive();
    }

    this.#coverageCacheMisses += 1;
    const session = await this.openSession(absPath);
    this.#assertAlive();
    const data: Cache.CoverageData = {
      mappedCodepoints: session.mappedCodepoints(),
      variationMappings: this.#readVariationMappings(session),
    };

    if (this.#cacheDir !== null && coverageKey !== null) {
      await Cache.writeCoverage(this.#cacheDir, coverageKey, data);
    }

    return buildCoverage(data);
  }

  getMeasurements(absPath: string): Promise<Fallback.Measurements> {
    this.#assertAlive();
    const state = this.#getSource(absPath);
    if (state.measurementsPromise === undefined) {
      state.measurementsPromise = this.#trackOperation(this.#loadMeasurements(absPath));
    }
    return state.measurementsPromise;
  }

  async #loadMeasurements(absPath: string): Promise<Fallback.Measurements> {
    let measurementsKey: string | null = null;
    if (this.#cacheDir !== null) {
      const fontDigest = await this.getDigest(absPath);
      this.#assertAlive();
      measurementsKey = Cache.computeMeasurementsKey(
        fontDigest,
        Fallback.CALIBRATION_REVISION,
        this.#cacheVersion,
      );
      const cached = await Cache.readMeasurements(this.#cacheDir, measurementsKey);
      if (cached.status === 'hit') {
        this.#measurementsCacheHits += 1;
        return cached.measurements;
      }
      this.#assertAlive();
    }

    this.#measurementsCacheMisses += 1;
    const session = await this.openSession(absPath);
    this.#assertAlive();
    const measurements = Fallback.measure(session);

    if (this.#cacheDir !== null && measurementsKey !== null) {
      await Cache.writeMeasurements(this.#cacheDir, measurementsKey, measurements);
    }

    return measurements;
  }

  runBatch(jobs: readonly SubsetJob[]): Promise<Font.subset.Result[]> {
    this.#assertAlive();
    return this.#trackOperation(this.#executeBatch(jobs));
  }

  async #executeBatch(jobs: readonly SubsetJob[]): Promise<Font.subset.Result[]> {
    if (jobs.length === 0) {
      return [];
    }

    const prepared: PreparedJob[] = [];
    const uniqueTasks: PhysicalTask[] = [];
    const seenInBatch = new Map<string, PhysicalTask>();

    for (let i = 0; i < jobs.length; i += 1) {
      const job = jobs[i] as SubsetJob;
      try {
        const format = job.format ?? 'woff2';
        const preserveAllFeatures = job.preserveAllFeatures ?? false;
        const extraFeatures = Policy.validateFeatureTags(job.extraFeatures);
        const { effectiveCodepoints, excludedByFaceRangeCount } = Policy.resolveCodepoints({
          ...(job.codepoints !== undefined ? { codepoints: job.codepoints } : {}),
          ...(job.extraChars !== undefined ? { extraChars: job.extraChars } : {}),
          ...(job.unicodeRanges !== undefined ? { unicodeRanges: job.unicodeRanges } : {}),
          ...(job.faceUnicodeRange !== undefined ? { faceUnicodeRange: job.faceUnicodeRange } : {}),
        });

        const physicalKey = buildPhysicalKey(
          job.absPath,
          effectiveCodepoints,
          format,
          preserveAllFeatures,
          extraFeatures,
        );
        prepared.push({ physicalKey, excludedByFaceRangeCount });

        if (this.#completedPhysical.has(physicalKey) || seenInBatch.has(physicalKey)) {
          this.#deduplicatedRequests += 1;
          continue;
        }

        const task: PhysicalTask = {
          physicalKey,
          absPath: job.absPath,
          effectiveCodepoints,
          format,
          preserveAllFeatures,
          extraFeatures,
          firstJobIndex: i,
          wrapError: job.wrapError,
          cacheKey: null,
          hasError: false,
        };
        seenInBatch.set(physicalKey, task);
        uniqueTasks.push(task);
      } catch (err) {
        throw job.wrapError !== undefined ? job.wrapError(err) : err;
      }
    }

    const misses: PhysicalTask[] = [];

    // Phase 1: check disk cache before opening any Font.Session.
    if (this.#cacheDir !== null && uniqueTasks.length > 0) {
      const cacheDir = this.#cacheDir;
      await this.#runPool(uniqueTasks, async (task) => {
        const fontDigest = await this.getDigest(task.absPath);
        const cacheKey = Cache.computeKey({
          fontDigest,
          codepoints: task.effectiveCodepoints,
          format: task.format,
          preserveAllFeatures: task.preserveAllFeatures,
          extraFeatures: task.extraFeatures,
          ...(this.#cacheVersion !== undefined ? { version: this.#cacheVersion } : {}),
        });
        task.cacheKey = cacheKey;

        const cached = await Cache.read(cacheDir, cacheKey);
        if (cached.status === 'hit') {
          this.#cacheHits += 1;
          task.result = {
            bytes: cached.bytes,
            format: task.format,
            fromCache: true,
            cacheKey,
            diagnostics: cached.diagnostics,
          };
        }
      });

      this.#rethrowFirstError(uniqueTasks);
      for (const task of uniqueTasks) {
        if (task.result !== undefined) {
          this.#completedPhysical.set(task.physicalKey, task.result);
        } else {
          misses.push(task);
        }
      }
    } else {
      misses.push(...uniqueTasks);
    }

    // Phase 2: execute cache misses with lazy session reuse and bounded concurrency.
    if (misses.length > 0) {
      const cacheDir = this.#cacheDir;
      await this.#runPool(misses, async (task) => {
        const session = await this.openSession(task.absPath);
        const result = await session.subset({
          codepoints: task.effectiveCodepoints,
          format: task.format,
          preserveAllFeatures: task.preserveAllFeatures,
          extraFeatures: task.extraFeatures,
          cache: false,
        });

        this.#cacheMisses += 1;

        if (cacheDir !== null && task.cacheKey !== null) {
          await Cache.write(
            cacheDir,
            task.cacheKey,
            result.bytes,
            Policy.toCanonicalCacheDiagnostics(result.diagnostics),
          );
        }

        task.result = {
          ...result,
          fromCache: false,
          cacheKey: task.cacheKey,
        };
      });

      this.#rethrowFirstError(misses);
      for (const task of misses) {
        if (task.result !== undefined) {
          this.#completedPhysical.set(task.physicalKey, task.result);
        }
      }
    }

    // Phase 3: project request-specific diagnostics in exact declaration order.
    return prepared.map((item) => {
      const core = this.#completedPhysical.get(item.physicalKey);
      if (core === undefined) {
        throw new Error(`Missing subset result for physical key: ${item.physicalKey}`);
      }
      return {
        ...core,
        diagnostics: Policy.applyExcludedByFaceRangeCount(
          core.diagnostics,
          item.excludedByFaceRangeCount,
        ),
      };
    });
  }

  async #runPool(
    tasks: readonly PhysicalTask[],
    workerFn: (task: PhysicalTask) => Promise<void>,
  ): Promise<void> {
    let nextIndex = 0;
    let aborted = false;
    const workerCount = Math.min(this.#concurrency, tasks.length);

    const workers = Array.from({ length: workerCount }, async () => {
      while (!aborted) {
        const idx = nextIndex;
        if (idx >= tasks.length) {
          break;
        }
        nextIndex += 1;
        const task = tasks[idx] as PhysicalTask;
        try {
          await workerFn(task);
        } catch (err) {
          task.hasError = true;
          task.error = err;
          aborted = true;
        }
      }
    });

    await Promise.all(workers);
  }

  #rethrowFirstError(tasks: readonly PhysicalTask[]): void {
    let firstFailed: PhysicalTask | undefined;
    for (const task of tasks) {
      if (task.hasError) {
        if (firstFailed === undefined || task.firstJobIndex < firstFailed.firstJobIndex) {
          firstFailed = task;
        }
      }
    }
    if (firstFailed !== undefined) {
      throw firstFailed.wrapError !== undefined
        ? firstFailed.wrapError(firstFailed.error)
        : firstFailed.error;
    }
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    while (this.#activeOperations.size > 0) {
      await Promise.allSettled(Array.from(this.#activeOperations));
    }

    const sessionPromises: Promise<Font.Session>[] = [];
    for (const state of this.#sources.values()) {
      if (state.sessionPromise !== undefined) {
        sessionPromises.push(state.sessionPromise);
      }
    }
    this.#sources.clear();

    const settled = await Promise.allSettled(sessionPromises);
    for (const entry of settled) {
      if (entry.status === 'fulfilled') {
        entry.value.free();
      }
    }
  }
}
