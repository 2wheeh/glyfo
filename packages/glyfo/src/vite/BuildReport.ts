import type * as CodepointExtraction from '../internal/CodepointExtraction.ts';
import type * as ScriptBreakdown from '../internal/ScriptBreakdown.ts';
import type { ExecutorStats } from '../internal/SubsetExecutor.ts';

export type ReportOption = boolean | 'summary' | 'verbose';
export type ReportLevel = 'summary' | 'verbose';

export interface ExecutorStatsDelta {
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly coverageCacheHits: number;
  readonly coverageCacheMisses: number;
  readonly measurementsCacheHits: number;
  readonly measurementsCacheMisses: number;
  readonly deduplicatedRequests: number;
}

export interface ExtractionSummary {
  readonly performed: boolean;
  readonly codepointCount: number;
  readonly scannedFileCount: number;
  readonly scripts: readonly ScriptBreakdown.ScriptCount[];
  readonly attribution?: CodepointExtraction.ExtractionAttribution;
}

export interface SingleFaceRow {
  readonly kind: 'single';
  readonly faceIndex: number;
  readonly family: string;
  readonly weight: string;
  readonly style: string;
  readonly srcBasename: string;
  readonly status: 'emitted' | 'skipped';
  readonly skipReason?: 'empty-range' | 'empty-subset';
  readonly inputBytes: number | null;
  readonly outputBytes: number | null;
  readonly matchedCount: number;
  readonly missingCount: number;
  readonly excludedByFaceRangeCount: number;
  readonly cache: 'hit' | 'miss' | 'off' | null;
  readonly woff2FileName?: string;
}

export interface SplitFaceRow {
  readonly kind: 'split';
  readonly faceIndex: number;
  readonly family: string;
  readonly weight: string;
  readonly style: string;
  readonly srcBasename: string;
  readonly profileId: string;
  readonly criticalMode: 'enabled' | 'disabled';
  readonly status: 'emitted' | 'skipped';
  readonly skipReason?: 'empty-range' | 'empty-coverage' | 'empty-subset';
  readonly inputBytes: number | null;
  readonly criticalBytes: number | null;
  readonly hasCriticalMatch: boolean;
  readonly totalBytes: number | null;
  readonly chunkCount: number;
  readonly coveredCount: number;
  readonly cachedChunkCount: number;
  readonly totalChunkCount: number;
  readonly cacheEnabled: boolean;
  readonly emittedFileNames: readonly string[];
}

export interface OutputReportData {
  readonly extraction: ExtractionSummary;
  readonly singleFaces: readonly SingleFaceRow[];
  readonly splitFaces: readonly SplitFaceRow[];
}

export interface BuildReport {
  readonly environment: string;
  readonly outputDirLabel?: string;
  readonly level: ReportLevel;
  readonly cacheEnabled: boolean;
  readonly outputs: readonly OutputReportData[];
  readonly uniqueWoff2Count: number;
  readonly stats: ExecutorStatsDelta;
}

export function resolveReportOption(option: unknown): ReportLevel | null {
  if (option === undefined || option === false) {
    return null;
  }
  if (option === true || option === 'summary') {
    return 'summary';
  }
  if (option === 'verbose') {
    return 'verbose';
  }
  const described = Array.isArray(option)
    ? 'array'
    : typeof option === 'string'
      ? JSON.stringify(option)
      : typeof option;
  throw new Error(
    `[glyfo] Invalid report option: expected boolean, "summary", or "verbose", received ${described}.`,
  );
}

export function emptyStatsDelta(): ExecutorStatsDelta {
  return {
    cacheHits: 0,
    cacheMisses: 0,
    coverageCacheHits: 0,
    coverageCacheMisses: 0,
    measurementsCacheHits: 0,
    measurementsCacheMisses: 0,
    deduplicatedRequests: 0,
  };
}

export function diffExecutorStats(before: ExecutorStats, after: ExecutorStats): ExecutorStatsDelta {
  return {
    cacheHits: Math.max(0, after.cacheHits - before.cacheHits),
    cacheMisses: Math.max(0, after.cacheMisses - before.cacheMisses),
    coverageCacheHits: Math.max(0, after.coverageCacheHits - before.coverageCacheHits),
    coverageCacheMisses: Math.max(0, after.coverageCacheMisses - before.coverageCacheMisses),
    measurementsCacheHits: Math.max(0, after.measurementsCacheHits - before.measurementsCacheHits),
    measurementsCacheMisses: Math.max(
      0,
      after.measurementsCacheMisses - before.measurementsCacheMisses,
    ),
    deduplicatedRequests: Math.max(0, after.deduplicatedRequests - before.deduplicatedRequests),
  };
}

export function addStatsDelta(a: ExecutorStatsDelta, b: ExecutorStatsDelta): ExecutorStatsDelta {
  return {
    cacheHits: a.cacheHits + b.cacheHits,
    cacheMisses: a.cacheMisses + b.cacheMisses,
    coverageCacheHits: a.coverageCacheHits + b.coverageCacheHits,
    coverageCacheMisses: a.coverageCacheMisses + b.coverageCacheMisses,
    measurementsCacheHits: a.measurementsCacheHits + b.measurementsCacheHits,
    measurementsCacheMisses: a.measurementsCacheMisses + b.measurementsCacheMisses,
    deduplicatedRequests: a.deduplicatedRequests + b.deduplicatedRequests,
  };
}

export function finalizeDirectoryReport(input: {
  readonly environment: string;
  readonly outputDirLabel?: string;
  readonly level: ReportLevel;
  readonly cacheEnabled: boolean;
  readonly outputs: readonly OutputReportData[];
  readonly uniqueWoff2Count: number;
  readonly stats: ExecutorStatsDelta;
}): BuildReport {
  const uniqueOutputs: OutputReportData[] = [];
  const seenKeys = new Set<string>();
  for (const output of input.outputs) {
    const key = JSON.stringify(output);
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      uniqueOutputs.push(output);
    }
  }

  return {
    environment: input.environment,
    ...(input.outputDirLabel !== undefined ? { outputDirLabel: input.outputDirLabel } : {}),
    level: input.level,
    cacheEnabled: input.cacheEnabled,
    outputs: uniqueOutputs,
    uniqueWoff2Count: input.uniqueWoff2Count,
    stats: input.stats,
  };
}
