import { collectExtraChars, isRenderableCodepoint, parseUnicodeRanges } from './extract.ts';
import type {
  OutputFormat,
  RawRustSubsetDiagnostics,
  SubsetDiagnostics,
  SubsetOptions,
} from './types.ts';

export function validateScalarCodepoint(cp: number): number {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    throw new RangeError(`Invalid Unicode scalar codepoint: ${String(cp)}`);
  }
  return cp;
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

export interface ResolvedCodepoints {
  readonly effectiveCodepoints: number[];
  readonly excludedByFaceRangeCount: number;
}

export function resolveRequestedCodepoints(options: SubsetOptions): ResolvedCodepoints {
  const requested = new Set<number>();

  if (options.codepoints !== undefined) {
    for (const cp of options.codepoints) {
      requested.add(validateScalarCodepoint(cp));
    }
  }

  if (options.extraChars !== undefined && options.extraChars.length > 0) {
    collectExtraChars(options.extraChars, requested, []);
  }

  if (options.unicodeRanges !== undefined) {
    for (const cp of parseUnicodeRanges(options.unicodeRanges)) {
      if (isRenderableCodepoint(cp)) {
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

  const faceRangeSet = new Set(parseUnicodeRanges(options.faceUnicodeRange));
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

export function buildDiagnostics(
  raw: RawRustSubsetDiagnostics,
  context: {
    readonly excludedByFaceRangeCount: number;
    readonly outputFormat: OutputFormat;
    readonly outputBytes: number;
  },
): SubsetDiagnostics {
  const warning =
    raw.requestedCount === 0 && context.excludedByFaceRangeCount > 0
      ? `Empty face unicode-range intersection: 0/${context.excludedByFaceRangeCount} requested codepoints matched faceUnicodeRange.`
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
