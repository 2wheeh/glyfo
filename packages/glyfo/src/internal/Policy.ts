import type * as Font from '../core/Font.ts';
import * as UnicodeRange from '../core/UnicodeRange.ts';
import * as Scalar from './Scalar.ts';

export interface RawRustDiagnostics {
  readonly requestedCount: number;
  readonly matchedCount: number;
  readonly missingCount: number;
  readonly missingRatio: number;
  readonly missingCodepoints: readonly number[];
  readonly missingCodepointsTruncated: boolean;
  readonly mappedCount: number;
  readonly inputFormat: Font.InputFormat;
  readonly inputBytes: number;
  readonly decodedSfntBytes: number;
  readonly subsetSfntBytes: number;
  readonly emptySubset: boolean;
  readonly warning: string | null;
}

export interface ResolvedCodepoints {
  readonly effectiveCodepoints: number[];
  readonly excludedByFaceRangeCount: number;
}

export function validateFeatureTags(extraFeatures?: readonly string[]): string[] {
  if (extraFeatures === undefined || extraFeatures.length === 0) {
    return [];
  }

  const tags = new Set<string>();
  for (const tag of extraFeatures) {
    let valid = tag.length === 4;
    if (valid) {
      for (let i = 0; i < 4; i += 1) {
        const code = tag.charCodeAt(i);
        if (code < 0x20 || code > 0x7e) {
          valid = false;
          break;
        }
      }
    }
    if (!valid) {
      throw new Error(
        `Invalid OpenType feature tag: \`${tag}\` (expected 4 printable ASCII bytes)`,
      );
    }
    tags.add(tag);
  }

  return Array.from(tags).sort();
}

export function resolveCodepoints(options: Font.subset.Options): ResolvedCodepoints {
  const requested = new Set<number>();

  if (options.codepoints !== undefined) {
    for (const cp of options.codepoints) {
      requested.add(Scalar.assertScalar(cp));
    }
  }

  if (options.extraChars !== undefined && options.extraChars.length > 0) {
    Scalar.collectExtraChars(options.extraChars, requested, []);
  }

  if (options.unicodeRanges !== undefined) {
    for (const cp of UnicodeRange.parse(options.unicodeRanges)) {
      if (Scalar.isRenderable(cp)) {
        requested.add(cp);
      }
    }
  }

  if (options.faceUnicodeRange === undefined) {
    return {
      effectiveCodepoints: Array.from(requested).sort((a, b) => a - b),
      excludedByFaceRangeCount: 0,
    };
  }

  const faceRangeSet = new Set(UnicodeRange.parse(options.faceUnicodeRange));
  const effective: number[] = [];
  for (const cp of requested) {
    if (faceRangeSet.has(cp)) {
      effective.push(cp);
    }
  }
  effective.sort((a, b) => a - b);

  return {
    effectiveCodepoints: effective,
    excludedByFaceRangeCount: requested.size - effective.length,
  };
}

function formatEmptyFaceRangeWarning(excludedByFaceRangeCount: number): string {
  return `Empty face unicode-range intersection: 0/${excludedByFaceRangeCount} requested codepoints matched faceUnicodeRange.`;
}

export function buildDiagnostics(
  raw: RawRustDiagnostics,
  context: {
    readonly excludedByFaceRangeCount: number;
    readonly outputFormat: Font.OutputFormat;
    readonly outputBytes: number;
  },
): Font.Diagnostics {
  const warning =
    raw.requestedCount === 0 && context.excludedByFaceRangeCount > 0
      ? formatEmptyFaceRangeWarning(context.excludedByFaceRangeCount)
      : raw.warning;

  return {
    requestedCount: raw.requestedCount,
    excludedByFaceRangeCount: context.excludedByFaceRangeCount,
    matchedCount: raw.matchedCount,
    missingCount: raw.missingCount,
    missingRatio: raw.missingRatio,
    missingCodepoints: raw.missingCodepoints,
    missingCodepointsTruncated: raw.missingCodepointsTruncated,
    mappedCount: raw.mappedCount,
    inputFormat: raw.inputFormat,
    outputFormat: context.outputFormat,
    inputBytes: raw.inputBytes,
    decodedSfntBytes: raw.decodedSfntBytes,
    subsetSfntBytes: raw.subsetSfntBytes,
    outputBytes: context.outputBytes,
    emptySubset: raw.emptySubset,
    warning,
  };
}

export function toCanonicalCacheDiagnostics(diagnostics: Font.Diagnostics): Font.Diagnostics {
  if (diagnostics.excludedByFaceRangeCount === 0) {
    return diagnostics;
  }
  return {
    ...diagnostics,
    excludedByFaceRangeCount: 0,
  };
}

export function applyExcludedByFaceRangeCount(
  diagnostics: Font.Diagnostics,
  excludedByFaceRangeCount: number,
): Font.Diagnostics {
  const warning =
    diagnostics.requestedCount === 0 && excludedByFaceRangeCount > 0
      ? formatEmptyFaceRangeWarning(excludedByFaceRangeCount)
      : diagnostics.warning;

  if (
    diagnostics.excludedByFaceRangeCount === excludedByFaceRangeCount &&
    diagnostics.warning === warning
  ) {
    return diagnostics;
  }

  return {
    ...diagnostics,
    excludedByFaceRangeCount,
    warning,
  };
}
