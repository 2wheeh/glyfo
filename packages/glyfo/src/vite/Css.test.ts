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

  it('formats fallback @font-face rules and :root custom properties with escaping and validation', () => {
    expect(Css.formatPercent(0)).toBe('0%');
    expect(Css.formatPercent(100)).toBe('100%');
    expect(Css.formatPercent(99.91424)).toBe('99.9142%');
    expect(Css.formatPercent(95.3)).toBe('95.3%');
    expect(() => Css.formatPercent(-1)).toThrow(/Invalid CSS percentage/);

    const fallbackRule = Css.fallbackFontFace({
      family: 'Brand</style> Fallback Apple',
      localNames: ['Apple SD Gothic Neo Regular', 'AppleSDGothicNeo-Regular'],
      weight: 400,
      style: 'normal',
      unicodeRange: 'U+AC00-D7A3',
      sizeAdjust: 99.91424,
      ascentOverride: 95.2966,
      descentOverride: 24.1418,
      lineGapOverride: 0,
    });
    expect(fallbackRule).toContain('font-family: "Brand\\3c /style\\3e  Fallback Apple";');
    expect(fallbackRule).toContain(
      'src: local("Apple SD Gothic Neo Regular"), local("AppleSDGothicNeo-Regular");',
    );
    expect(fallbackRule).toContain('size-adjust: 99.9142%;');
    expect(fallbackRule).toContain('ascent-override: 95.2966%;');
    expect(fallbackRule).toContain('descent-override: 24.1418%;');
    expect(fallbackRule).toContain('line-gap-override: 0%;');

    const rootCss = Css.rootCustomProperties([
      {
        variable: '--glyfo-pretendard',
        families: ['Pretendard', 'Pretendard Fallback Apple SD Gothic Neo'],
      },
    ]);
    expect(rootCss).toBe(
      ':root {\n  --glyfo-pretendard: "Pretendard", "Pretendard Fallback Apple SD Gothic Neo";\n}',
    );

    expect(() => Css.validateCustomPropertyName('--glyfo-프리텐다드')).not.toThrow();
    expect(() => Css.validateCustomPropertyName('--font_body-2')).not.toThrow();
    expect(() => Css.validateCustomPropertyName('no-prefix')).toThrow(
      /Invalid CSS custom property/,
    );
    expect(() => Css.validateCustomPropertyName('--bad;color:red')).toThrow(
      /Invalid CSS custom property/,
    );
    expect(() => Css.validateCustomPropertyName('--foo:red')).toThrow(
      /Invalid CSS custom property/,
    );
    expect(() => Css.validateCustomPropertyName('--body.main')).toThrow(
      /Invalid CSS custom property/,
    );
    expect(() => Css.validateCustomPropertyName('--body!important')).toThrow(
      /Invalid CSS custom property/,
    );
    expect(() => Css.validateCustomPropertyName('--body+bar')).toThrow(
      /Invalid CSS custom property/,
    );
    expect(() => Css.validateCustomPropertyName('--body\x01bar')).toThrow(
      /Invalid CSS custom property/,
    );
    expect(() => Css.validateCustomPropertyName('--bad space')).toThrow(
      /Invalid CSS custom property/,
    );
  });

  it('minifies generated CSS while preserving value spaces and quoted strings', () => {
    const css = [
      Css.fontFace({
        family: 'Pretendard  Variable',
        url: './Pretendard-12345678.woff2',
        format: 'woff2',
        weight: '100 900',
        style: 'oblique 10deg 20deg',
        display: 'swap',
        unicodeRange: 'U+0041-0042, U+AC00',
      }),
      Css.fallbackFontFace({
        family: 'Pretendard Fallback Apple SD Gothic Neo',
        localNames: ['Apple SD Gothic Neo Regular', 'AppleSDGothicNeo-Regular'],
        weight: '100 900',
        style: 'oblique calc(10deg + 5deg)',
        unicodeRange: 'U+AC00-D7A3, U+3131-3163',
        sizeAdjust: 99.9142,
        ascentOverride: 95.3,
        descentOverride: 24.1,
        lineGapOverride: 0,
      }),
      Css.rootCustomProperties([
        {
          variable: '--glyfo-pretendard',
          families: ['Pretendard  Variable', 'Pretendard Fallback Apple SD Gothic Neo'],
        },
      ]),
    ].join('\n\n');

    const minified = Css.minify(`${css}\n`);
    expect(minified).not.toContain('\n');
    expect(minified).toContain(
      '@font-face{font-family:"Pretendard  Variable";src:url("./Pretendard-12345678.woff2") format("woff2");font-weight:100 900;font-style:oblique 10deg 20deg;font-display:swap;unicode-range:U+0041-0042,U+AC00}',
    );
    expect(minified).toContain(
      'src:local("Apple SD Gothic Neo Regular"),local("AppleSDGothicNeo-Regular");font-weight:100 900;font-style:oblique calc(10deg + 5deg);unicode-range:U+AC00-D7A3,U+3131-3163;',
    );
    expect(minified).toContain(
      ':root{--glyfo-pretendard:"Pretendard  Variable","Pretendard Fallback Apple SD Gothic Neo"}',
    );
  });
});
