import type * as UnicodeRange from '../core/UnicodeRange.ts';

export interface RangeInterval {
  readonly start: number;
  readonly end: number;
}

function parseSingleToken(rawToken: string): RangeInterval | { readonly error: string } {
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

/**
 * Parses CSS `unicode-range` input into sorted, merged, surrogate-free scalar intervals.
 */
export function parse(input: UnicodeRange.Input): RangeInterval[] {
  const entries = typeof input === 'string' ? [input] : input;
  const raw: RangeInterval[] = [];
  const errors: string[] = [];

  for (const entry of entries) {
    for (const part of entry.split(',')) {
      const parsed = parseSingleToken(part);
      if ('error' in parsed) {
        errors.push(parsed.error);
        continue;
      }
      // Discard wholly-surrogate wildcard intervals and split intervals crossing U+D800-DFFF.
      if (parsed.start >= 0xd800 && parsed.end <= 0xdfff) {
        continue;
      }
      if (parsed.start < 0xd800 && parsed.end > 0xdfff) {
        raw.push({ start: parsed.start, end: 0xd7ff });
        raw.push({ start: 0xe000, end: parsed.end });
      } else if (parsed.start < 0xd800 && parsed.end >= 0xd800) {
        raw.push({ start: parsed.start, end: 0xd7ff });
      } else if (parsed.start <= 0xdfff && parsed.end > 0xdfff) {
        raw.push({ start: 0xe000, end: parsed.end });
      } else {
        raw.push(parsed);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid unicodeRanges:\n- ${errors.join('\n- ')}`);
  }

  if (raw.length <= 1) {
    return raw;
  }

  raw.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: RangeInterval[] = [raw[0] as RangeInterval];
  for (let i = 1; i < raw.length; i += 1) {
    const next = raw[i] as RangeInterval;
    const prev = merged[merged.length - 1] as RangeInterval;
    if (next.start <= prev.end + 1) {
      merged[merged.length - 1] = {
        start: prev.start,
        end: Math.max(prev.end, next.end),
      };
    } else {
      merged.push(next);
    }
  }
  return merged;
}

/**
 * Binary-searches sorted merged intervals for membership of a single Unicode scalar.
 */
export function contains(intervals: readonly RangeInterval[], cp: number): boolean {
  let lo = 0;
  let hi = intervals.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const iv = intervals[mid] as RangeInterval;
    if (cp < iv.start) {
      hi = mid - 1;
    } else if (cp > iv.end) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

/**
 * Intersects two sorted, merged scalar interval arrays in O(n + m) without expanding scalars.
 */
export function intersect(
  a: readonly RangeInterval[],
  b: readonly RangeInterval[],
): RangeInterval[] {
  const result: RangeInterval[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ivA = a[i] as RangeInterval;
    const ivB = b[j] as RangeInterval;
    const start = Math.max(ivA.start, ivB.start);
    const end = Math.min(ivA.end, ivB.end);
    if (start <= end) {
      result.push({ start, end });
    }
    if (ivA.end < ivB.end) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return result;
}

function formatHex(cp: number): string {
  return cp.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Formats sorted, merged scalar intervals into a CSS `unicode-range` descriptor string.
 */
export function format(intervals: readonly RangeInterval[]): string {
  if (intervals.length === 0) {
    return '';
  }
  return intervals
    .map((iv) =>
      iv.start === iv.end
        ? `U+${formatHex(iv.start)}`
        : `U+${formatHex(iv.start)}-${formatHex(iv.end)}`,
    )
    .join(', ');
}
