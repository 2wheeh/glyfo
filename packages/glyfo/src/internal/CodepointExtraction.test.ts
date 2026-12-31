import { describe, expect, it } from 'vite-plus/test';

import * as CodepointExtraction from './CodepointExtraction.ts';

describe('CodepointExtraction', () => {
  it('omits attribution when trackAttribution is disabled and matches identical codepoints/warnings when enabled', () => {
    const sources: CodepointExtraction.ExtractionSource[] = [
      { fileName: 'index.html', content: '<p>Hello 안녕 &#xD800;</p>' },
      { fileName: 'assets/zh_CN-Bh2m.js', content: 'export const t = "中文漢字測試\\uD800";' },
    ];

    const withoutAttr = CodepointExtraction.extract(sources, {
      extraChars: '₩\uD800',
      unicodeRanges: 'U+0020-0022',
    });
    const withAttr = CodepointExtraction.extract(sources, {
      extraChars: '₩\uD800',
      unicodeRanges: 'U+0020-0022',
      trackAttribution: true,
    });

    expect(withoutAttr.attribution).toBeUndefined();
    expect(withAttr.codepoints).toEqual(withoutAttr.codepoints);
    expect(withAttr.scannedFiles).toEqual(withoutAttr.scannedFiles);
    expect(withAttr.warnings).toEqual(withoutAttr.warnings);
    expect(withAttr.attribution).toBeDefined();
  });

  it('ranks non-ASCII contributors deterministically and independently of input order', () => {
    const sourcesA: CodepointExtraction.ExtractionSource[] = [
      { fileName: 'assets/ascii-only.js', content: 'export const x = "hello world 123";' },
      { fileName: 'assets/shared-ko.js', content: 'export const a = "가나다";' },
      { fileName: 'assets/settings-Cm.js', content: 'export const b = "가나다라마";' },
      { fileName: 'assets/zh_CN-Bh2m.js', content: 'export const c = "漢字中文測試";' },
      { fileName: 'assets/hi_IN-Qk4p.js', content: 'export const d = "कखगघ";' },
    ];
    const sourcesB = [...sourcesA].reverse();

    const resA = CodepointExtraction.extract(sourcesA, {
      extraChars: '가₩€',
      unicodeRanges: 'U+20A9, U+20AC, U+00A9', // ₩, €, ©
      trackAttribution: true,
    });
    const resB = CodepointExtraction.extract(sourcesB, {
      extraChars: '가₩€',
      unicodeRanges: 'U+20A9, U+20AC, U+00A9',
      trackAttribution: true,
    });

    expect(resA.attribution).toEqual(resB.attribution);

    const files = resA.attribution?.files ?? [];
    expect(files.map((f) => f.source)).toEqual([
      'assets/zh_CN-Bh2m.js',
      'assets/hi_IN-Qk4p.js',
      'assets/settings-Cm.js',
      'assets/shared-ko.js',
    ]);
    // zh_CN: 6 han, all 6 exclusive
    expect(files[0]).toMatchObject({
      source: 'assets/zh_CN-Bh2m.js',
      nonAsciiCount: 6,
      exclusiveNonAsciiCount: 6,
      nonAsciiScripts: [{ script: 'han', count: 6 }],
    });
    // hi_IN: 4 devanagari, all 4 exclusive
    expect(files[1]).toMatchObject({
      source: 'assets/hi_IN-Qk4p.js',
      nonAsciiCount: 4,
      exclusiveNonAsciiCount: 4,
      nonAsciiScripts: [{ script: 'devanagari', count: 4 }],
    });
    // settings-Cm: 5 ko (가나다 shared with shared-ko, 라마 exclusive = 2)
    expect(files[2]).toMatchObject({
      source: 'assets/settings-Cm.js',
      nonAsciiCount: 5,
      exclusiveNonAsciiCount: 2,
    });
    // shared-ko: 3 ko, 0 exclusive (all shared with settings-Cm)
    expect(files[3]).toMatchObject({
      source: 'assets/shared-ko.js',
      nonAsciiCount: 3,
      exclusiveNonAsciiCount: 0,
    });

    // extraChars has 가 (shared with bundle), ₩ and € (shared with unicodeRanges) -> 0 exclusive
    // unicodeRanges has ₩, € (shared with extraChars), © (exclusive) -> 1 exclusive
    expect(resA.attribution?.additions).toEqual([
      { kind: 'extraChars', distinctCount: 3, exclusiveCount: 0 },
      { kind: 'unicodeRanges', distinctCount: 3, exclusiveCount: 1 },
    ]);
  });

  it('merges duplicate fileName sources without self-competition', () => {
    const res = CodepointExtraction.extract(
      [
        { fileName: 'app.js', content: 'const a = "가";' },
        { fileName: 'app.js', content: 'const b = "가나";' },
      ],
      { trackAttribution: true },
    );

    expect(res.attribution?.files).toEqual([
      {
        source: 'app.js',
        nonAsciiCount: 2,
        exclusiveNonAsciiCount: 2,
        totalCount: expect.any(Number),
        exclusiveTotalCount: expect.any(Number),
        nonAsciiScripts: [{ script: 'ko', count: 2 }],
      },
    ]);
  });
});
