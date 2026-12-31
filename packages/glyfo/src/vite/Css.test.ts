import { gzipSync } from 'node:zlib';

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

  it('interleaves non-competing split faces by unicode-range to cut gzip size without changing cascade order', () => {
    const mkEntry = (
      faceIndex: number,
      family: string,
      weight: string | number,
      style: string,
      role: 'single' | 'lazy' | 'critical',
      unicodeRange: string,
      id: string,
    ) => ({ faceIndex, family, weight, style, role, unicodeRange, id });

    // Single-subset faces stay untouched in declaration order.
    const singleOnly = [
      mkEntry(0, 'Poppins', 400, 'normal', 'single', 'U+20-7E', 'pop-400'),
      mkEntry(1, 'Poppins', 500, 'normal', 'single', 'U+20-7E', 'pop-500'),
      mkEntry(2, 'Pretendard', 400, 'normal', 'single', 'U+AC00-D7A3', 'pre-400'),
    ];
    expect(Css.orderFontFaceEntries(singleOnly).map((e) => e.id)).toEqual([
      'pop-400',
      'pop-500',
      'pre-400',
    ]);

    // Multi-weight split faces interleave matching unicode-range chunks while keeping single faces in place.
    const multiWeight = [
      mkEntry(0, 'Poppins', 400, 'normal', 'single', 'U+20-7E', 'pop-400'),
      mkEntry(1, 'Poppins', 600, 'normal', 'single', 'U+20-7E', 'pop-600'),
      mkEntry(2, 'Pretendard', 400, 'normal', 'lazy', 'U+AC01,U+AC04', 'pre-400-c0'),
      mkEntry(2, 'Pretendard', 400, 'normal', 'lazy', 'U+B000,U+B002', 'pre-400-c1'),
      mkEntry(2, 'Pretendard', 400, 'normal', 'critical', 'U+AC00', 'pre-400-crit'),
      mkEntry(3, 'Pretendard', 500, 'normal', 'lazy', 'U+AC01,U+AC04', 'pre-500-c0'),
      mkEntry(3, 'Pretendard', 500, 'normal', 'lazy', 'U+B000,U+B002', 'pre-500-c1'),
      mkEntry(3, 'Pretendard', 500, 'normal', 'critical', 'U+AC00', 'pre-500-crit'),
      mkEntry(4, 'Pretendard', 600, 'normal', 'lazy', 'U+AC01,U+AC04', 'pre-600-c0'),
      mkEntry(4, 'Pretendard', 600, 'normal', 'lazy', 'U+B000,U+B002', 'pre-600-c1'),
      mkEntry(4, 'Pretendard', 600, 'normal', 'critical', 'U+AC00', 'pre-600-crit'),
    ];
    expect(Css.orderFontFaceEntries(multiWeight).map((e) => e.id)).toEqual([
      'pop-400',
      'pop-600',
      'pre-400-c0',
      'pre-500-c0',
      'pre-600-c0',
      'pre-400-c1',
      'pre-500-c1',
      'pre-600-c1',
      'pre-400-crit',
      'pre-500-crit',
      'pre-600-crit',
    ]);

    // Asymmetric chunk sets (weight 500 has an extra leading chunk) re-sync on shared ranges.
    const asymmetric = [
      mkEntry(0, 'Pretendard', 400, 'normal', 'lazy', 'U+AC01', '400-shared'),
      mkEntry(0, 'Pretendard', 400, 'normal', 'critical', 'U+AC00', '400-crit'),
      mkEntry(1, 'Pretendard', 500, 'normal', 'lazy', 'U+3131', '500-extra'),
      mkEntry(1, 'Pretendard', 500, 'normal', 'lazy', 'U+AC01', '500-shared'),
      mkEntry(1, 'Pretendard', 500, 'normal', 'critical', 'U+AC00', '500-crit'),
    ];
    expect(Css.orderFontFaceEntries(asymmetric).map((e) => e.id)).toEqual([
      '500-extra',
      '400-shared',
      '500-shared',
      '400-crit',
      '500-crit',
    ]);

    // Competing faces (overlapping weight ranges) act as barriers so cascade precedence never flips.
    const competingBarrier = [
      mkEntry(0, 'Pretendard', 400, 'normal', 'lazy', 'U+AC01', '400-c0'),
      mkEntry(0, 'Pretendard', 400, 'normal', 'critical', 'U+AC00', '400-crit'),
      mkEntry(1, 'Pretendard', '100 900', 'normal', 'lazy', 'U+AC01', 'var-c0'),
      mkEntry(1, 'Pretendard', '100 900', 'normal', 'critical', 'U+AC00', 'var-crit'),
      mkEntry(2, 'Pretendard', 500, 'normal', 'lazy', 'U+AC01', '500-c0'),
      mkEntry(2, 'Pretendard', 500, 'normal', 'critical', 'U+AC00', '500-crit'),
    ];
    expect(Css.orderFontFaceEntries(competingBarrier).map((e) => e.id)).toEqual([
      '400-c0',
      '400-crit',
      'var-c0',
      'var-crit',
      '500-c0',
      '500-crit',
    ]);

    // Normal and italic of the same weight do not compete and can interleave; oblique stays conservative.
    const italicPair = [
      mkEntry(0, 'Pretendard', 400, 'normal', 'lazy', 'U+AC01', 'norm-c0'),
      mkEntry(0, 'Pretendard', 400, 'normal', 'critical', 'U+AC00', 'norm-crit'),
      mkEntry(1, 'Pretendard', 400, 'italic', 'lazy', 'U+AC01', 'ital-c0'),
      mkEntry(1, 'Pretendard', 400, 'italic', 'critical', 'U+AC00', 'ital-crit'),
    ];
    expect(Css.orderFontFaceEntries(italicPair).map((e) => e.id)).toEqual([
      'norm-c0',
      'ital-c0',
      'norm-crit',
      'ital-crit',
    ]);

    const obliquePair = [
      mkEntry(0, 'Pretendard', 400, 'normal', 'lazy', 'U+41', 'norm-a'),
      mkEntry(0, 'Pretendard', 400, 'normal', 'critical', 'U+42', 'norm-b'),
      mkEntry(1, 'Pretendard', 400, 'oblique 0deg', 'lazy', 'U+41,U+43', 'obl-ac'),
      mkEntry(1, 'Pretendard', 400, 'oblique 0deg', 'critical', 'U+42', 'obl-b'),
    ];
    expect(Css.orderFontFaceEntries(obliquePair).map((e) => e.id)).toEqual([
      'norm-a',
      'norm-b',
      'obl-ac',
      'obl-b',
    ]);

    // Unicode-equivalent family names (École/école, Straße/STRASSE, ẞς/ßσ) stay ordered as
    // competing faces, while distinct weights of the same non-ASCII family still interleave.
    for (const [famA, famB] of [
      ['École', 'école'],
      ['Straße', 'STRASSE'],
      ['ẞς', 'ßσ'],
    ] as const) {
      const unicodeFamilies = [
        mkEntry(0, famA, 400, 'normal', 'lazy', 'U+41', 'f1-a'),
        mkEntry(0, famA, 400, 'normal', 'lazy', 'U+42', 'f1-b'),
        mkEntry(0, famA, 400, 'normal', 'critical', 'U+43', 'f1-c'),
        mkEntry(1, famB, 400, 'normal', 'lazy', 'U+43-44', 'f2-cd'),
        mkEntry(1, famB, 400, 'normal', 'critical', 'U+42', 'f2-b'),
      ];
      expect(Css.orderFontFaceEntries(unicodeFamilies).map((e) => e.id)).toEqual([
        'f1-a',
        'f1-b',
        'f1-c',
        'f2-cd',
        'f2-b',
      ]);
    }

    const sameNonAsciiFamily = [
      mkEntry(0, '프리텐다드', 400, 'normal', 'lazy', 'U+AC01', 'ko-400-c0'),
      mkEntry(0, '프리텐다드', 400, 'normal', 'critical', 'U+AC00', 'ko-400-crit'),
      mkEntry(1, '프리텐다드', 500, 'normal', 'lazy', 'U+AC01', 'ko-500-c0'),
      mkEntry(1, '프리텐다드', 500, 'normal', 'critical', 'U+AC00', 'ko-500-crit'),
    ];
    expect(Css.orderFontFaceEntries(sameNonAsciiFamily).map((e) => e.id)).toEqual([
      'ko-400-c0',
      'ko-500-c0',
      'ko-400-crit',
      'ko-500-crit',
    ]);

    // Fractional weights (e.g. 400 vs 400.001), non-CSS numeric literals (0xFF), and non-CSS
    // whitespace (NBSP, VT) in weight/style descriptors are treated conservatively as competing.
    for (const trickyWeight of [
      400.001,
      '400.001',
      '0xFF',
      '700 400',
      '700\u00a0900',
      '700\u000b900',
    ] as const) {
      const trickyWeights = [
        mkEntry(0, 'Pretendard', 400, 'normal', 'lazy', 'U+41', 'w1-a'),
        mkEntry(0, 'Pretendard', 400, 'normal', 'lazy', 'U+42', 'w1-b'),
        mkEntry(0, 'Pretendard', 400, 'normal', 'critical', 'U+43', 'w1-c'),
        mkEntry(1, 'Pretendard', trickyWeight, 'normal', 'lazy', 'U+43-44', 'w2-cd'),
        mkEntry(1, 'Pretendard', trickyWeight, 'normal', 'critical', 'U+42', 'w2-b'),
      ];
      expect(Css.orderFontFaceEntries(trickyWeights).map((e) => e.id)).toEqual([
        'w1-a',
        'w1-b',
        'w1-c',
        'w2-cd',
        'w2-b',
      ]);
    }

    for (const trickyStyle of ['italic\u00a0', 'italic\u000b'] as const) {
      const trickyStyles = [
        mkEntry(0, 'Pretendard', 400, 'normal', 'lazy', 'U+41', 's1-a'),
        mkEntry(0, 'Pretendard', 400, 'normal', 'lazy', 'U+42', 's1-b'),
        mkEntry(0, 'Pretendard', 400, 'normal', 'critical', 'U+43', 's1-c'),
        mkEntry(1, 'Pretendard', 400, trickyStyle, 'lazy', 'U+43-44', 's2-cd'),
        mkEntry(1, 'Pretendard', 400, trickyStyle, 'critical', 'U+42', 's2-b'),
      ];
      expect(Css.orderFontFaceEntries(trickyStyles).map((e) => e.id)).toEqual([
        's1-a',
        's1-b',
        's1-c',
        's2-cd',
        's2-b',
      ]);
    }

    // Disjoint split families with no shared unicode-range stay in declared order.
    const disjointFamilies = [
      mkEntry(0, 'LatinSplit', 400, 'normal', 'lazy', 'U+20-7E', 'lat-c0'),
      mkEntry(1, 'HangulSplit', 400, 'normal', 'lazy', 'U+AC00-D7A3', 'han-c0'),
    ];
    expect(Css.orderFontFaceEntries(disjointFamilies).map((e) => e.id)).toEqual([
      'lat-c0',
      'han-c0',
    ]);

    // Multi-output deferred faces repeating faceIndex 0 after faceIndex 1 share ranges with output 1
    // yet must stay behind output 1's cohort because faceIndex 0 competes with itself.
    const multiOutput = [
      mkEntry(0, 'Pretendard', 400, 'normal', 'lazy', 'U+AC01', 'out1-400-c0'),
      mkEntry(0, 'Pretendard', 400, 'normal', 'critical', 'U+AC00', 'out1-400-crit'),
      mkEntry(1, 'Pretendard', 500, 'normal', 'lazy', 'U+AC01', 'out1-500-c0'),
      mkEntry(1, 'Pretendard', 500, 'normal', 'critical', 'U+AC00', 'out1-500-crit'),
      mkEntry(0, 'Pretendard', 400, 'normal', 'lazy', 'U+AC01,U+AC02', 'out2-400-c0'),
      mkEntry(0, 'Pretendard', 400, 'normal', 'critical', 'U+AC00', 'out2-400-crit'),
    ];
    expect(Css.orderFontFaceEntries(multiOutput).map((e) => e.id)).toEqual([
      'out1-400-c0',
      'out1-500-c0',
      'out1-400-crit',
      'out1-500-crit',
      'out2-400-c0',
      'out2-400-crit',
    ]);

    // Large custom profiles do not overflow the JS call stack when appending interleaved cohorts.
    const largeRunSize = 60_000;
    const largeCohort = [400, 500].flatMap((weight, faceIdx) =>
      Array.from({ length: largeRunSize }, (_, i) => ({
        faceIndex: faceIdx,
        family: 'Massive',
        weight,
        style: 'normal',
        role: (i === largeRunSize - 1 ? 'critical' : 'lazy') as 'lazy' | 'critical',
        unicodeRange: `U+${(i + 1).toString(16).toUpperCase()}`,
      })),
    );
    const orderedLarge = Css.orderFontFaceEntries(largeCohort);
    expect(orderedLarge).toHaveLength(largeRunSize * 2);
    expect(orderedLarge[0]?.weight).toBe(400);
    expect(orderedLarge[1]?.weight).toBe(500);
    expect(orderedLarge[orderedLarge.length - 1]?.role).toBe('critical');

    // Large split stylesheets (>32 KiB per weight) shrink dramatically under gzip when interleaved.
    const syntheticRanges = Array.from({ length: 16 }, (_, chunkIdx) => {
      const tokens = Array.from(
        { length: 420 },
        (__, k) => `U+${(0xac00 + chunkIdx * 500 + k * 2).toString(16).toUpperCase()}`,
      );
      return tokens.join(',');
    });
    const largeEntries = [400, 500, 600].flatMap((weight, faceIdx) =>
      syntheticRanges.map((unicodeRange, chunkIdx) => ({
        faceIndex: faceIdx,
        family: 'Pretendard',
        weight,
        style: 'normal',
        role: (chunkIdx === syntheticRanges.length - 1 ? 'critical' : 'lazy') as
          | 'lazy'
          | 'critical',
        unicodeRange,
        block: Css.minify(
          Css.fontFace({
            family: 'Pretendard',
            url: `/assets/pretendard-${weight}-c${chunkIdx}.woff2`,
            format: 'woff2',
            weight,
            unicodeRange,
          }),
        ),
      })),
    );
    const sequentialCss = largeEntries.map((e) => e.block).join('');
    const interleavedCss = Css.orderFontFaceEntries(largeEntries)
      .map((e) => e.block)
      .join('');
    expect(interleavedCss.length).toBe(sequentialCss.length);
    const seqGz = gzipSync(sequentialCss, { level: 9 }).byteLength;
    const intGz = gzipSync(interleavedCss, { level: 9 }).byteLength;
    expect(intGz).toBeLessThan(seqGz * 0.5);
  });
});
