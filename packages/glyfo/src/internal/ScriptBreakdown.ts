export type ScriptBucket =
  | 'latin'
  | 'ko'
  | 'han'
  | 'kana'
  | 'devanagari'
  | 'cyrillic'
  | 'arabic'
  | 'greek'
  | 'hebrew'
  | 'thai'
  | 'bengali'
  | 'tamil'
  | 'telugu'
  | 'kannada'
  | 'malayalam'
  | 'gujarati'
  | 'gurmukhi'
  | 'armenian'
  | 'georgian'
  | 'myanmar'
  | 'khmer'
  | 'ethiopic'
  | 'common'
  | 'other';

export interface ScriptCount {
  readonly script: ScriptBucket;
  readonly count: number;
}

const SCRIPT_ORDER: readonly ScriptBucket[] = [
  'latin',
  'ko',
  'han',
  'kana',
  'devanagari',
  'cyrillic',
  'arabic',
  'greek',
  'hebrew',
  'thai',
  'bengali',
  'tamil',
  'telugu',
  'kannada',
  'malayalam',
  'gujarati',
  'gurmukhi',
  'armenian',
  'georgian',
  'myanmar',
  'khmer',
  'ethiopic',
  'common',
  'other',
];

const SCRIPT_RANK = new Map<ScriptBucket, number>(
  SCRIPT_ORDER.map((script, index) => [script, index]),
);

const SCRIPT_RULES: readonly (readonly [ScriptBucket, RegExp])[] = [
  ['latin', /^\p{Script=Latin}$/u],
  ['ko', /^\p{Script=Hangul}$/u],
  ['han', /^\p{Script=Han}$/u],
  ['kana', /^[\p{Script=Hiragana}\p{Script=Katakana}]$/u],
  ['common', /^[\p{Script=Common}\p{Script=Inherited}]$/u],
  ['devanagari', /^\p{Script=Devanagari}$/u],
  ['cyrillic', /^\p{Script=Cyrillic}$/u],
  ['arabic', /^\p{Script=Arabic}$/u],
  ['greek', /^\p{Script=Greek}$/u],
  ['hebrew', /^\p{Script=Hebrew}$/u],
  ['thai', /^\p{Script=Thai}$/u],
  ['bengali', /^\p{Script=Bengali}$/u],
  ['tamil', /^\p{Script=Tamil}$/u],
  ['telugu', /^\p{Script=Telugu}$/u],
  ['kannada', /^\p{Script=Kannada}$/u],
  ['malayalam', /^\p{Script=Malayalam}$/u],
  ['gujarati', /^\p{Script=Gujarati}$/u],
  ['gurmukhi', /^\p{Script=Gurmukhi}$/u],
  ['armenian', /^\p{Script=Armenian}$/u],
  ['georgian', /^\p{Script=Georgian}$/u],
  ['myanmar', /^\p{Script=Myanmar}$/u],
  ['khmer', /^\p{Script=Khmer}$/u],
  ['ethiopic', /^\p{Script=Ethiopic}$/u],
];

export function isNonAscii(cp: number): boolean {
  return cp > 0x7f;
}

export function classify(cp: number): ScriptBucket {
  if (cp <= 0x7f) {
    if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) {
      return 'latin';
    }
    return 'common';
  }
  if (cp >= 0xac00 && cp <= 0xd7a3) {
    return 'ko';
  }
  const ch = String.fromCodePoint(cp);
  for (const [bucket, re] of SCRIPT_RULES) {
    if (re.test(ch)) {
      return bucket;
    }
  }
  return 'other';
}

function tailOrder(script: ScriptBucket): number {
  if (script === 'common') {
    return 1;
  }
  if (script === 'other') {
    return 2;
  }
  return 0;
}

/**
 * Classifies distinct codepoints into mutually exclusive Unicode script buckets.
 * Named scripts are ordered by count descending (deterministic tie-break); `common`
 * (`Script=Common`/`Inherited`) and `other` always appear last. Zero-count buckets are omitted.
 */
export function summarize(codepoints: Iterable<number>): ScriptCount[] {
  const unique =
    codepoints instanceof Set ? (codepoints as ReadonlySet<number>) : new Set(codepoints);
  const counts = new Map<ScriptBucket, number>();

  for (const cp of unique) {
    const bucket = classify(cp);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }

  return Array.from(counts.entries())
    .map(([script, count]) => ({ script, count }))
    .sort((a, b) => {
      const tailDiff = tailOrder(a.script) - tailOrder(b.script);
      if (tailDiff !== 0) {
        return tailDiff;
      }
      if (b.count !== a.count) {
        return b.count - a.count;
      }
      return (SCRIPT_RANK.get(a.script) ?? 999) - (SCRIPT_RANK.get(b.script) ?? 999);
    });
}
