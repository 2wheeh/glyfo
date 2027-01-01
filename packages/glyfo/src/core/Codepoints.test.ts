import { describe, expect, it } from 'vite-plus/test';

import * as Codepoints from './Codepoints.ts';

function toChars(codepoints: readonly number[]): string {
  return String.fromCodePoint(...codepoints);
}

describe('Codepoints.extract', () => {
  it('strips HTML, CSS, and JS/TS comments while preserving strings, regexes, and templates', () => {
    const result = Codepoints.extract([
      {
        fileName: 'index.html',
        content: '<!-- 주석제외 --><p>안녕</p>',
      },
      {
        fileName: 'styles.css',
        content: '/* 스타일주석 */ .a::before { content: "/*유지*/별"; }',
      },
      {
        fileName: 'app.ts',
        content: [
          '// 라인주석',
          '/* 블록주석 */',
          'const url = "https://예시";',
          'const re = /가\\/나/g;',
          'const tpl = `템플릿 ${`중첩 ${/* 내부주석 */ "값"}`}`;',
          'const ratio = 10 / 2; // 나눗셈뒤주석',
        ].join('\n'),
      },
    ]);

    expect(result.scannedFiles).toEqual(['app.ts', 'index.html', 'styles.css']);
    const chars = toChars(result.codepoints);
    for (const ch of '안녕유지별예시가나템플릿중첩값') {
      expect(chars).toContain(ch);
    }
    for (const ch of '석제외타일라블록눗셈뒤') {
      expect(chars).not.toContain(ch);
    }
    expect(result.warnings).toEqual([]);
  });

  it('decodes JS unicode escapes including surrogate pairs and double-escaped sequences', () => {
    const result = Codepoints.extract([
      {
        fileName: 'bundle.js',
        content:
          'const a = "\\uAC00\\u{1F600}\\uD83D\\uDE01\\x41"; const b = "\\\\uB098"; const bad = "\\uD800\\u{110000}";',
      },
    ]);

    expect(result.codepoints).toContain(0xac00);
    expect(result.codepoints).toContain(0x1f600);
    expect(result.codepoints).toContain(0x1f601);
    expect(result.codepoints).toContain(0x0041);
    expect(result.codepoints).toContain(0xb098);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('out-of-range');
  });

  it('silently skips lone JS surrogates while preserving valid pairs', () => {
    const result = Codepoints.extract([
      {
        fileName: 'bundle.js',
        content:
          'const re = /[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]/; const s = "\\uD800\\uD800\\u{DFFF}\\uD83D\\uDE00";',
      },
    ]);

    expect(result.warnings).toEqual([]);
    expect(result.codepoints).toContain(0x1f600);
    expect(result.codepoints.some((cp) => cp >= 0xd800 && cp <= 0xdfff)).toBe(false);
  });

  it('decodes CSS escapes and ignores escaped backslashes', () => {
    const result = Codepoints.extract([
      {
        fileName: 'icons.css',
        content:
          '.star::before{content:"\\2605\\ac00 X"} .lit::before{content:"\\\\2606"} .bad{content:"\\D800 \\110000"}',
      },
    ]);

    expect(result.codepoints).toContain(0x2605);
    expect(result.codepoints).toContain(0xac00);
    expect(result.codepoints).not.toContain(0x2606);
    expect(result.warnings).toHaveLength(2);
  });

  it('decodes HTML numeric and common named entities', () => {
    const result = Codepoints.extract([
      {
        fileName: 'index.html',
        content: '&#xAC00;&#45208;&mdash;&nbsp;&copy;&#xD800;&#x110000;',
      },
    ]);

    expect(result.codepoints).toContain(0xac00);
    expect(result.codepoints).toContain(0xb098);
    expect(result.codepoints).toContain(0x2014);
    expect(result.codepoints).toContain(0x00a0);
    expect(result.codepoints).toContain(0x00a9);
    expect(result.warnings).toHaveLength(2);
  });

  it('handles Uint8Array sources, skips unsupported extensions, merges extraChars and filters controls', () => {
    const encoder = new TextEncoder();
    const result = Codepoints.extract(
      [
        { fileName: 'entry.js', content: encoder.encode('const s = "가";') },
        { fileName: 'manifest.json', content: '{"ignored":"한"}' },
        { fileName: 'app.js.map', content: '{"mappings":"글"}' },
        { fileName: 'logo.png', content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
      ],
      {
        extraChars: '😀\uD800',
        unicodeRanges: ['U+0000-0021'],
      },
    );

    expect(result.scannedFiles).toEqual(['entry.js']);
    expect(result.codepoints).toContain(0xac00);
    expect(result.codepoints).toContain(0x1f600);
    expect(result.codepoints).toContain(0x0020);
    expect(result.codepoints).toContain(0x0021);
    expect(result.codepoints).not.toContain(0x0000);
    expect(result.codepoints).not.toContain(0x000a);
    expect(result.codepoints).not.toContain('한'.codePointAt(0));
    expect(result.codepoints).not.toContain('글'.codePointAt(0));
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('lone high surrogate');
  });
});
