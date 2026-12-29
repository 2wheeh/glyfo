import { describe, expect, it } from 'vite-plus/test';

import * as Css from './Css.ts';

describe('Vite CSS helpers', () => {
  it('escapes strings, formats font-face rules, and resolves font formats', () => {
    expect(Css.escape('My "Font"\\</style>\n')).toBe('My \\"Font\\"\\\\\\3c /style\\3e \\a ');
    expect(Css.unicodeRange(['U+0041', 'U+AC00'])).toBe('U+0041, U+AC00');
    expect(Css.fontFormat('a.woff2')).toEqual({ contentType: 'font/woff2', format: 'woff2' });
    expect(Css.fontFormat('a.otf')).toEqual({ contentType: 'font/otf', format: 'opentype' });
    expect(Css.fontFormat('a.ttf')).toEqual({ contentType: 'font/ttf', format: 'truetype' });

    const rule = Css.fontFace({
      family: 'A</style>"B',
      url: 'https://cdn.example/a"b.woff2',
      format: 'woff2',
      unicodeRange: '   ',
    });
    expect(rule).toContain('font-family: "A\\3c /style\\3e \\"B";');
    expect(rule).toContain('src: url("https://cdn.example/a\\"b.woff2") format("woff2");');
    expect(rule).not.toContain('unicode-range');
  });

  it('validates font-face descriptors', () => {
    expect(() =>
      Css.validateDescriptors({
        family: 'Valid',
        weight: '100\n900',
        style: 'oblique\r\n10deg 20deg',
        display: 'optional',
      }),
    ).not.toThrow();
    expect(() =>
      Css.validateDescriptors({ family: 'ValidCalc', style: 'oblique calc(10deg + 5deg)' }),
    ).not.toThrow();

    const invalidCases: readonly [Css.Descriptors, RegExp][] = [
      [{ family: 'Bad', weight: Number.NaN }, /font-weight.*Bad/],
      [{ family: 'Bad', weight: Number.POSITIVE_INFINITY }, /font-weight.*Bad/],
      [{ family: 'Bad', weight: '400; color: red' }, /font-weight.*Bad/],
      [{ family: 'Bad', weight: '400 /* x */' }, /font-weight.*Bad/],
      [{ family: 'Bad', weight: '400\\' }, /font-weight.*Bad/],
      [{ family: 'Bad', style: 'oblique calc(10deg' }, /font-style.*Bad/],
      [{ family: 'Bad', style: 'oblique 10deg)' }, /font-style.*Bad/],
      [{ family: 'Bad', style: 'oblique calc([10deg)]' }, /font-style.*Bad/],
      [{ family: 'Bad', style: 'oblique "10deg' }, /font-style.*Bad/],
      [{ family: 'Bad', style: 'italic</style>' }, /font-style.*Bad/],
      [{ family: 'Bad', display: 'bogus' }, /font-display.*Bad/],
    ];
    for (const [input, pattern] of invalidCases) {
      expect(() => Css.validateDescriptors(input)).toThrow(pattern);
    }
  });
});
