import * as RangeIntervals from '../internal/RangeIntervals.ts';
import * as Scalar from '../internal/Scalar.ts';

export type Input = string | readonly string[];

/** Printable Basic Latin / ASCII characters (`U+0020-007E`). */
export const ascii = 'U+0020-007E';

/** Printable Basic Latin and Latin-1 Supplement characters (`U+0020-007E, U+00A0-00FF`). */
export const latin = `${ascii}, U+00A0-00FF`;

/** Modern Hangul Syllables block (`U+AC00-D7A3`). */
export const hangulSyllables = 'U+AC00-D7A3';

/** Modern Hangul Compatibility Jamo (`U+3131-3163`, ㄱ–ㅎ and ㅏ–ㅣ). */
export const hangulJamo = 'U+3131-3163';

/** Modern Hangul syllables and compatibility jamo (`U+AC00-D7A3, U+3131-3163`). */
export const hangul = `${hangulSyllables}, ${hangulJamo}`;

export function parse(input: Input): number[] {
  const intervals = RangeIntervals.parse(input);
  const result: number[] = [];
  for (const iv of intervals) {
    for (let cp = iv.start; cp <= iv.end; cp += 1) {
      result.push(cp);
    }
  }
  return result;
}

function formatHex(cp: number): string {
  return cp.toString(16).toUpperCase();
}

/**
 * Formats Unicode scalar codepoints as a compact, exact CSS `unicode-range` descriptor string
 * by collapsing consecutive scalars into `U+XXXX-YYYY` spans without bridging gaps.
 */
export function format(codepoints: Iterable<number>): string {
  const unique = new Set<number>();
  for (const cp of codepoints) {
    unique.add(Scalar.assertScalar(cp));
  }
  if (unique.size === 0) {
    return '';
  }

  const sorted = Array.from(unique).sort((a, b) => a - b);
  const tokens: string[] = [];
  let start = sorted[0] as number;
  let prev = start;

  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i] as number;
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    tokens.push(
      start === prev ? `U+${formatHex(start)}` : `U+${formatHex(start)}-${formatHex(prev)}`,
    );
    start = cur;
    prev = cur;
  }
  tokens.push(
    start === prev ? `U+${formatHex(start)}` : `U+${formatHex(start)}-${formatHex(prev)}`,
  );

  return tokens.join(',');
}
