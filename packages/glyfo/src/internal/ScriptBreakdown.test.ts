import { describe, expect, it } from 'vite-plus/test';

import * as ScriptBreakdown from './ScriptBreakdown.ts';

function toCodepoints(text: string): number[] {
  return Array.from(text, (ch) => ch.codePointAt(0) as number);
}

describe('ScriptBreakdown', () => {
  it('classifies ASCII, major scripts, common/inherited, and unclassified scripts', () => {
    expect(ScriptBreakdown.classify('A'.codePointAt(0) as number)).toBe('latin');
    expect(ScriptBreakdown.classify('z'.codePointAt(0) as number)).toBe('latin');
    expect(ScriptBreakdown.classify('é'.codePointAt(0) as number)).toBe('latin');
    expect(ScriptBreakdown.classify('0'.codePointAt(0) as number)).toBe('common');
    expect(ScriptBreakdown.classify(' '.codePointAt(0) as number)).toBe('common');
    expect(ScriptBreakdown.classify('.'.codePointAt(0) as number)).toBe('common');
    expect(ScriptBreakdown.classify(0x0301)).toBe('common'); // Combining Acute Accent (Inherited)
    expect(ScriptBreakdown.classify('가'.codePointAt(0) as number)).toBe('ko');
    expect(ScriptBreakdown.classify('ㄱ'.codePointAt(0) as number)).toBe('ko');
    expect(ScriptBreakdown.classify('漢'.codePointAt(0) as number)).toBe('han');
    expect(ScriptBreakdown.classify('あ'.codePointAt(0) as number)).toBe('kana');
    expect(ScriptBreakdown.classify('ア'.codePointAt(0) as number)).toBe('kana');
    expect(ScriptBreakdown.classify('क'.codePointAt(0) as number)).toBe('devanagari');
    expect(ScriptBreakdown.classify('Ж'.codePointAt(0) as number)).toBe('cyrillic');
    expect(ScriptBreakdown.classify('ع'.codePointAt(0) as number)).toBe('arabic');
    expect(ScriptBreakdown.classify('Ω'.codePointAt(0) as number)).toBe('greek');
    expect(ScriptBreakdown.classify('א'.codePointAt(0) as number)).toBe('hebrew');
    expect(ScriptBreakdown.classify('ก'.codePointAt(0) as number)).toBe('thai');
    expect(ScriptBreakdown.classify(0x16a0)).toBe('other'); // Runic Letter Fehu
  });

  it('orders named scripts by count descending with common and other last, deduplicating inputs', () => {
    const cps = [
      ...toCodepoints('aaabbb0123.,'),
      ...toCodepoints('가나다라마'),
      ...toCodepoints('漢字中文測試'),
      ...toCodepoints('नमस्ते'),
      0x16a0,
      0x16a1,
    ];

    const summary = ScriptBreakdown.summarize(cps);
    expect(summary).toEqual([
      { script: 'han', count: 6 },
      { script: 'devanagari', count: 6 },
      { script: 'ko', count: 5 },
      { script: 'latin', count: 2 },
      { script: 'common', count: 6 },
      { script: 'other', count: 2 },
    ]);
  });

  it('breaks ties deterministically among named scripts', () => {
    const summary = ScriptBreakdown.summarize(toCodepoints('A가漢あक'));
    expect(summary).toEqual([
      { script: 'latin', count: 1 },
      { script: 'ko', count: 1 },
      { script: 'han', count: 1 },
      { script: 'kana', count: 1 },
      { script: 'devanagari', count: 1 },
    ]);
  });

  it('returns empty array for empty input', () => {
    expect(ScriptBreakdown.summarize([])).toEqual([]);
  });
});
