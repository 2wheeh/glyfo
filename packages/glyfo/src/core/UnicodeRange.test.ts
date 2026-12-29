import { describe, expect, it } from 'vite-plus/test';

import * as Scalar from '../internal/Scalar.ts';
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

    // Wholly-surrogate wildcard ranges must expand to empty rather than leaking surrogate code points.
    expect(UnicodeRange.parse('U+D8??')).toEqual([]);
    expect(UnicodeRange.parse('U+DF??')).toEqual([]);
    expect(UnicodeRange.format(UnicodeRange.parse('U+D8??'))).toBe('');
    expect(UnicodeRange.parse('U+D7FF, U+D8??, U+E000')).toEqual([0xd7ff, 0xe000]);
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

describe('UnicodeRange presets', () => {
  it('exposes renderable CSS unicode-range strings and keeps parse strictly CSS syntax', () => {
    expect(UnicodeRange.ascii).toBe('U+0020-007E');
    expect(UnicodeRange.latin).toBe('U+0020-007E, U+00A0-00FF');
    expect(UnicodeRange.hangulSyllables).toBe('U+AC00-D7A3');
    expect(UnicodeRange.hangulJamo).toBe('U+3131-3163');
    expect(UnicodeRange.hangul).toBe('U+AC00-D7A3, U+3131-3163');

    const ascii = UnicodeRange.parse(UnicodeRange.ascii);
    expect(ascii).toHaveLength(95);
    expect(ascii[0]).toBe(0x0020);
    expect(ascii.at(-1)).toBe(0x007e);

    const latin = UnicodeRange.parse(UnicodeRange.latin);
    const latinSet = new Set(latin);
    expect(latin).toHaveLength(191);
    for (const cp of ascii) {
      expect(latinSet.has(cp)).toBe(true);
    }
    expect(latinSet.has(0x001f)).toBe(false);
    expect(latinSet.has(0x007f)).toBe(false);
    expect(latinSet.has(0x009f)).toBe(false);
    expect(latinSet.has(0x00a0)).toBe(true);
    expect(latinSet.has(0x00ff)).toBe(true);

    const syllables = UnicodeRange.parse(UnicodeRange.hangulSyllables);
    expect(syllables).toHaveLength(11_172);
    expect(syllables[0]).toBe(0xac00);
    expect(syllables.at(-1)).toBe(0xd7a3);

    const jamo = UnicodeRange.parse(UnicodeRange.hangulJamo);
    const jamoSet = new Set(jamo);
    expect(jamo).toHaveLength(51);
    expect(jamo[0]).toBe(0x3131);
    expect(jamo.at(-1)).toBe(0x3163);
    expect(jamoSet.has(0x3130)).toBe(false);
    expect(jamoSet.has(0x3164)).toBe(false);
    expect(jamoSet.has(0x318f)).toBe(false);

    const hangul = UnicodeRange.parse(UnicodeRange.hangul);
    expect(hangul).toHaveLength(11_223);
    expect(hangul).toEqual(
      UnicodeRange.parse([UnicodeRange.hangulSyllables, UnicodeRange.hangulJamo]),
    );

    for (const preset of [
      UnicodeRange.ascii,
      UnicodeRange.latin,
      UnicodeRange.hangulSyllables,
      UnicodeRange.hangulJamo,
      UnicodeRange.hangul,
    ]) {
      expect(UnicodeRange.parse(preset).every((cp) => Scalar.isRenderable(cp))).toBe(true);
    }

    for (const name of ['ascii', 'latin', 'hangul']) {
      expect(() => UnicodeRange.parse(name)).toThrow(/Invalid unicodeRanges/);
    }
  });
});

describe('UnicodeRange.format', () => {
  it('collapses consecutive scalars without bridging gaps and roundtrips with parse', () => {
    expect(UnicodeRange.format([])).toBe('');
    expect(UnicodeRange.format([0x0041])).toBe('U+41');
    expect(UnicodeRange.format([0xac02, 0xac00, 0xac01, 0xac00, 0xac05, 0xac06])).toBe(
      'U+AC00-AC02,U+AC05-AC06',
    );

    const scattered = [0x0020, 0x0021, 0x0041, 0xac00, 0xac01, 0xac03, 0x1f600];
    const formatted = UnicodeRange.format(scattered);
    expect(formatted).toBe('U+20-21,U+41,U+AC00-AC01,U+AC03,U+1F600');
    expect(UnicodeRange.parse(formatted)).toEqual(scattered);

    expect(() => UnicodeRange.format([0xd800])).toThrow(RangeError);
    expect(() => UnicodeRange.format([-1])).toThrow(RangeError);
  });
});
