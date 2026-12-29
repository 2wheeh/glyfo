import { describe, expect, it } from 'vite-plus/test';

import { buildDiagnostics, resolveRequestedCodepoints, validateFeatureTags } from './policy.ts';
import type { RawRustSubsetDiagnostics } from './types.ts';
import { glyfo } from './vite.ts';

function makeRawDiagnostics(
  overrides: Partial<RawRustSubsetDiagnostics> = {},
): RawRustSubsetDiagnostics {
  return {
    requestedCount: 0,
    matchedCount: 0,
    missingCount: 0,
    missingRatio: 0,
    missingCodepoints: [],
    missingCodepointsTruncated: false,
    mappedCount: 4,
    inputFormat: 'woff2',
    inputBytes: 100,
    decodedSfntBytes: 200,
    subsetSfntBytes: 0,
    emptySubset: true,
    warning: 'Empty request: 0 codepoints requested.',
    ...overrides,
  };
}

describe('policy', () => {
  it('validates, deduplicates, and sorts OpenType feature tags', () => {
    expect(validateFeatureTags()).toEqual([]);
    expect(validateFeatureTags(['ss02', 'liga', 'ss02'])).toEqual(['liga', 'ss02']);

    for (const bad of ['bad', 'toolong', 'a\nb ', '한글AB']) {
      expect(() => validateFeatureTags([bad])).toThrow(/Invalid OpenType feature tag/);
    }
  });

  it('merges explicit codepoints, extraChars, unicodeRanges, and intersects faceUnicodeRange', () => {
    const resolved = resolveRequestedCodepoints({
      codepoints: [0x0042, 0x0041, 0x0041],
      extraChars: '가😀',
      unicodeRanges: ['U+0000-0020', 'U+0043'],
      faceUnicodeRange: 'U+0041-0042, U+AC00',
    });

    expect(resolved.effectiveCodepoints).toEqual([0x0041, 0x0042, 0xac00]);
    expect(resolved.excludedByFaceRangeCount).toBe(3);
  });

  it('rejects invalid explicit scalar codepoints', () => {
    for (const bad of [-1, 1.5, 0xd800, 0xdfff, 0x110000, Number.NaN]) {
      expect(() => resolveRequestedCodepoints({ codepoints: [bad] })).toThrow(RangeError);
    }
  });

  it('formats empty faceUnicodeRange intersection diagnostics clearly', () => {
    const diag = buildDiagnostics(makeRawDiagnostics(), {
      excludedByFaceRangeCount: 3,
      outputFormat: 'woff2',
      outputBytes: 0,
    });

    expect(diag.excludedByFaceRangeCount).toBe(3);
    expect(diag.outputFormat).toBe('woff2');
    expect(diag.outputBytes).toBe(0);
    expect(diag.warning).toBe(
      'Empty face unicode-range intersection: 0/3 requested codepoints matched faceUnicodeRange.',
    );
  });

  it('keeps the Vite plugin stub intact', () => {
    expect(glyfo().name).toBe('glyfo');
  });
});
