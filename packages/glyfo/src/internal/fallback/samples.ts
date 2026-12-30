import { KO_KS_RANKED_CHARS } from '../profiles/ko-data.ts';
import * as RangeIntervals from '../RangeIntervals.ts';

export type ScriptGroup = 'latin' | 'ko' | 'ja';

export interface WeightedSample {
  readonly codepoint: number;
  readonly weight: number;
}

/**
 * Bump whenever calibration sample codepoints or weights change so cached source measurements
 * invalidate cleanly.
 */
export const SAMPLE_REVISION = '1';

/**
 * Minimum weighted coverage share (matched weight / total sample weight) and minimum matched
 * distinct sample glyphs required to compute a reliable horizontal `size-adjust`.
 */
export const MIN_CALIBRATION_WEIGHT_RATIO = 0.25;
export const MIN_CALIBRATION_MATCHED_GLYPHS = 8;

// Standard English prose letter + space + digit + common punctuation weights (scaled integers).
const LATIN_WEIGHTED_CHARS: readonly (readonly [string, number])[] = [
  [' ', 1800],
  ['e', 1270],
  ['t', 906],
  ['a', 817],
  ['o', 751],
  ['i', 697],
  ['n', 675],
  ['s', 633],
  ['h', 609],
  ['r', 599],
  ['d', 425],
  ['l', 403],
  ['c', 278],
  ['u', 276],
  ['m', 241],
  ['w', 236],
  ['f', 223],
  ['g', 202],
  ['y', 197],
  ['p', 193],
  ['b', 149],
  ['v', 98],
  ['k', 77],
  ['j', 15],
  ['x', 15],
  ['q', 10],
  ['z', 7],
  ['T', 90],
  ['A', 82],
  ['S', 63],
  ['H', 61],
  ['I', 70],
  ['N', 68],
  ['O', 75],
  ['R', 60],
  ['E', 127],
  ['C', 28],
  ['M', 24],
  ['P', 19],
  ['D', 43],
  ['B', 15],
  ['G', 20],
  ['L', 40],
  ['W', 24],
  ['F', 22],
  ['U', 28],
  ['Y', 20],
  ['K', 8],
  ['V', 10],
  ['J', 2],
  ['Q', 1],
  ['X', 2],
  ['Z', 1],
  ['0', 55],
  ['1', 55],
  ['2', 50],
  ['3', 45],
  ['4', 45],
  ['5', 45],
  ['6', 40],
  ['7', 40],
  ['8', 40],
  ['9', 40],
  ['.', 120],
  [',', 120],
  ['-', 60],
];

// Top 100 KS X 1001 Hangul syllables from the CC0 NSMC corpus (`ko-data.ts`), weighted by rank.
const KO_SAMPLE_COUNT = 100;

function buildKoSamples(): readonly WeightedSample[] {
  const result: WeightedSample[] = [];
  for (let i = 0; i < KO_SAMPLE_COUNT; i += 1) {
    const cp = KO_KS_RANKED_CHARS.codePointAt(i);
    if (cp === undefined) {
      break;
    }
    // Smooth Zipf decay matching Korean running-text frequency distribution.
    const weight = Math.max(10, Math.round(1000 / (i + 1) ** 0.65));
    result.push({ codepoint: cp, weight });
  }
  return result;
}

// Representative Japanese running-text sample: ~55% Hiragana, ~15% Katakana, ~30% frequent Joyo Kanji.
const JA_HIRAGANA_CHARS =
  'のにはをたがでてとしれさあるいもなっけこまりかうわそよすらせつぬひほめやゆろんぐ';
const JA_KATAKANA_CHARS = 'ーンス・トルイアクシリタロラカテフメコナポ'.replace('・', '');
const JA_KANJI_CHARS = '日一国人年大十二本中長出三同時政事自行社見月分議後前民生連五発間';

function buildJaSamples(): readonly WeightedSample[] {
  const result: WeightedSample[] = [];
  let idx = 0;
  for (const ch of JA_HIRAGANA_CHARS) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined) {
      result.push({ codepoint: cp, weight: Math.max(30, Math.round(220 / (idx + 1) ** 0.35)) });
      idx += 1;
    }
  }
  idx = 0;
  for (const ch of JA_KATAKANA_CHARS) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined) {
      result.push({ codepoint: cp, weight: Math.max(20, Math.round(90 / (idx + 1) ** 0.25)) });
      idx += 1;
    }
  }
  idx = 0;
  for (const ch of JA_KANJI_CHARS) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined) {
      result.push({ codepoint: cp, weight: Math.max(25, Math.round(115 / (idx + 1) ** 0.2)) });
      idx += 1;
    }
  }
  return result;
}

function buildLatinSamples(): readonly WeightedSample[] {
  return LATIN_WEIGHTED_CHARS.map(([ch, weight]) => ({
    codepoint: ch.codePointAt(0) as number,
    weight,
  }));
}

export const CALIBRATION_SAMPLES: Readonly<Record<ScriptGroup, readonly WeightedSample[]>> = {
  latin: buildLatinSamples(),
  ko: buildKoSamples(),
  ja: buildJaSamples(),
};

function buildCalibrationCodepoints(): readonly number[] {
  const set = new Set<number>();
  for (const group of ['latin', 'ko', 'ja'] as const) {
    for (const sample of CALIBRATION_SAMPLES[group]) {
      set.add(sample.codepoint);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

export const CALIBRATION_CODEPOINTS: readonly number[] = buildCalibrationCodepoints();

export const CALIBRATION_INDEX: ReadonlyMap<number, number> = new Map(
  CALIBRATION_CODEPOINTS.map((cp, idx) => [cp, idx]),
);

const SHARED_CJK_RANGE =
  'U+3000-303F, U+3400-4DBF, U+4E00-9FFF, U+F900-FAFF, U+FF00-FFEF, ' +
  'U+20000-2A6DF, U+2A700-2B73F, U+2B740-2B81F, U+2B820-2CEAF, U+2CEB0-2EBEF, U+2F800-2FA1F, U+30000-323AF';

export const COVERAGE_INTERVALS: Readonly<
  Record<ScriptGroup, readonly RangeIntervals.RangeInterval[]>
> = {
  latin: RangeIntervals.parse(
    'U+0020-007E, U+00A0-024F, U+0300-036F, U+1E00-1EFF, U+2000-206F, U+20A0-20CF',
  ),
  ko: RangeIntervals.parse(
    `U+1100-11FF, U+3130-318F, U+A960-A97F, U+AC00-D7A3, U+D7B0-D7FF, ${SHARED_CJK_RANGE}`,
  ),
  ja: RangeIntervals.parse(`U+3040-30FF, U+31F0-31FF, ${SHARED_CJK_RANGE}`),
};

// Script-letter detection predicates (Unicode Script membership; excludes Common punctuation
// such as U+00D7 ×, U+00F7 ÷, U+30FB ・, U+FF65 ･ so a single punctuation char never triggers).

export function isHangulScript(cp: number): boolean {
  return (
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul Syllables
    (cp >= 0x1100 && cp <= 0x11ff) || // Hangul Jamo
    (cp >= 0x3131 && cp <= 0x318e && cp !== 0x3164) || // Hangul Compatibility Jamo (excludes U+3164 filler)
    (cp >= 0xa960 && cp <= 0xa97c) || // Hangul Jamo Extended-A
    (cp >= 0xd7b0 && cp <= 0xd7c6) || // Hangul Jamo Extended-B (vowels)
    (cp >= 0xd7cb && cp <= 0xd7fb) || // Hangul Jamo Extended-B (trailing)
    (cp >= 0xffa1 && cp <= 0xffbe) || // Halfwidth Hangul letters
    (cp >= 0xffc2 && cp <= 0xffc7) ||
    (cp >= 0xffca && cp <= 0xffcf) ||
    (cp >= 0xffd2 && cp <= 0xffd7) ||
    (cp >= 0xffda && cp <= 0xffdc)
  );
}

export function isJapaneseKanaScript(cp: number): boolean {
  // Exclude U+3099-309C (Inherited/Common marks), U+30A0 (Common ゠), U+30FB (Common ・),
  // U+30FC (Common ー — prolonged sound mark is Script=Common), U+FF65 (Common ･), U+FF70 (Common ｰ).
  return (
    (cp >= 0x3041 && cp <= 0x3096) || // Hiragana letters
    (cp >= 0x309d && cp <= 0x309f) || // Hiragana iteration / digraph
    (cp >= 0x30a1 && cp <= 0x30fa) || // Katakana letters
    (cp >= 0x30fd && cp <= 0x30ff) || // Katakana iteration / digraph
    (cp >= 0x31f0 && cp <= 0x31ff) || // Katakana Phonetic Extensions
    (cp >= 0xff66 && cp <= 0xff6f) || // Halfwidth Katakana small letters + wo
    (cp >= 0xff71 && cp <= 0xff9d) // Halfwidth Katakana letters (excludes FF70, FF9E-FF9F marks)
  );
}

export function isHanScript(cp: number): boolean {
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Unified Ideographs Extension A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility Ideographs
    (cp >= 0x20000 && cp <= 0x2a6df) || // Extension B
    (cp >= 0x2a700 && cp <= 0x2b73f) || // Extension C
    (cp >= 0x2b740 && cp <= 0x2b81f) || // Extension D
    (cp >= 0x2b820 && cp <= 0x2ceaf) || // Extension E
    (cp >= 0x2ceb0 && cp <= 0x2ebef) || // Extension F
    (cp >= 0x2f800 && cp <= 0x2fa1f) || // CJK Compatibility Ideographs Supplement
    (cp >= 0x30000 && cp <= 0x323af) // Extension G/H
  );
}

export function isLatinDetectionChar(cp: number): boolean {
  // ASCII digits + ASCII letters + Latin-1 letters (excluding × U+00D7 and ÷ U+00F7) +
  // Latin Extended-A/B + Latin Extended Additional.
  if (cp >= 0x0030 && cp <= 0x0039) {
    return true;
  }
  if ((cp >= 0x0041 && cp <= 0x005a) || (cp >= 0x0061 && cp <= 0x007a)) {
    return true;
  }
  if (cp >= 0x00c0 && cp <= 0x024f) {
    return cp !== 0x00d7 && cp !== 0x00f7;
  }
  return cp >= 0x1e00 && cp <= 0x1eff;
}

export function isPrivateUse(cp: number): boolean {
  return (
    (cp >= 0xe000 && cp <= 0xf8ff) ||
    (cp >= 0xf0000 && cp <= 0xffffd) ||
    (cp >= 0x100000 && cp <= 0x10fffd)
  );
}
