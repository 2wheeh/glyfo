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

function parseSingleToken(rawToken: string): { start: number; end: number } | { error: string } {
  const token = rawToken.trim();
  if (token.length === 0) {
    return { error: 'Empty unicode range token' };
  }
  const match = /^U\+([0-9A-Fa-f?]{1,6})(?:-([0-9A-Fa-f]{1,6}))?$/i.exec(token);
  const startRaw = match?.[1];
  if (match === null || startRaw === undefined) {
    return { error: `Invalid unicode-range syntax: "${token}"` };
  }

  const endRaw = match[2];
  if (startRaw.includes('?')) {
    if (endRaw !== undefined) {
      return { error: `Wildcard cannot be combined with range end: "${token}"` };
    }
    const qIdx = startRaw.indexOf('?');
    if (!/^\?+$/.test(startRaw.slice(qIdx))) {
      return { error: `Wildcard '?' must only appear at trailing positions: "${token}"` };
    }
    const start = Number.parseInt(startRaw.replaceAll('?', '0'), 16);
    const end = Number.parseInt(startRaw.replaceAll('?', 'F'), 16);
    if (start > 0x10ffff || end > 0x10ffff) {
      return { error: `Unicode range exceeds U+10FFFF: "${token}"` };
    }
    return { start, end };
  }

  const start = Number.parseInt(startRaw, 16);
  const end = endRaw !== undefined ? Number.parseInt(endRaw, 16) : start;
  if (start > 0x10ffff || end > 0x10ffff) {
    return { error: `Unicode range exceeds U+10FFFF: "${token}"` };
  }
  if (start > end) {
    return { error: `Unicode range start exceeds end (${startRaw} > ${endRaw}): "${token}"` };
  }
  if (start >= 0xd800 && end <= 0xdfff) {
    return { error: `Rejected pure surrogate unicode range: "${token}"` };
  }
  return { start, end };
}

export function parse(input: Input): number[] {
  const entries = typeof input === 'string' ? [input] : input;
  const result = new Set<number>();
  const errors: string[] = [];

  for (const entry of entries) {
    for (const part of entry.split(',')) {
      const parsed = parseSingleToken(part);
      if ('error' in parsed) {
        errors.push(parsed.error);
        continue;
      }
      for (let cp = parsed.start; cp <= parsed.end; cp += 1) {
        if (Scalar.isSurrogate(cp)) {
          continue;
        }
        result.add(cp);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid unicodeRanges:\n- ${errors.join('\n- ')}`);
  }

  return Array.from(result).sort((a, b) => a - b);
}
