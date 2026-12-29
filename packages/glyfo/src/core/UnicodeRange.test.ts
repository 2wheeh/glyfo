import { describe, expect, it } from 'vite-plus/test';

import * as UnicodeRange from './UnicodeRange.ts';

describe('UnicodeRange.parse', () => {
  it('parses single, range, wildcard, comma-separated, and lowercase tokens and skips surrogates', () => {
    expect(UnicodeRange.parse('u+0041, U+0043-0044, U+005?')).toEqual([
      0x0041,
      0x0043,
      0x0044,
      ...Array.from({ length: 16 }, (_, i) => 0x0050 + i),
    ]);

    const crossingSurrogates = UnicodeRange.parse(['U+D7FF-E000']);
    expect(crossingSurrogates).toEqual([0xd7ff, 0xe000]);
  });

  it('rejects malformed or invalid unicode ranges', () => {
    for (const invalid of [
      '',
      '0041',
      'U+4??-4FF',
      'U+4?F',
      'U+0050-0040',
      'U+110000',
      'U+D800-DFFF',
    ]) {
      expect(() => UnicodeRange.parse(invalid)).toThrow(/Invalid unicodeRanges/);
    }
  });
});
