import { describe, expect, it } from 'vite-plus/test';

import { BUILTIN_REFERENCE_FACES } from '../internal/fallback/generated.ts';
import { expandPresetCandidates } from '../internal/fallback/presets.ts';
import {
  CALIBRATION_CODEPOINTS,
  CALIBRATION_SAMPLES,
  SAMPLE_REVISION,
} from '../internal/fallback/samples.ts';
import * as Fallback from './Fallback.ts';
import type * as Font from './Font.ts';

function makeMeasurements(options: {
  readonly unitsPerEm?: number;
  readonly ascent?: number;
  readonly descent?: number;
  readonly lineGap?: number;
  readonly family?: string | null;
  readonly familyKo?: string | null;
  readonly fullName?: string | null;
  readonly postscriptName?: string | null;
  readonly axes?: readonly Font.VariationAxis[];
  readonly advanceFn?: (cp: number) => number | null;
}): Fallback.Measurements {
  const advanceFn = options.advanceFn ?? ((cp) => (cp < 0x0250 ? 500 : 900));
  return {
    sampleRevision: SAMPLE_REVISION,
    metrics: {
      unitsPerEm: options.unitsPerEm ?? 1000,
      ascent: options.ascent ?? 900,
      descent: options.descent ?? -200,
      lineGap: options.lineGap ?? 0,
      weightClass: 400,
      widthClass: 5,
      isItalic: false,
      isMonospace: false,
      useTypoMetrics: true,
    },
    names: {
      family: options.family ?? 'TestFont',
      familyKo: options.familyKo ?? null,
      subfamily: 'Regular',
      fullName: options.fullName ?? 'TestFont Regular',
      postscriptName: options.postscriptName ?? 'TestFont-Regular',
    },
    axes: options.axes ?? [],
    advances: CALIBRATION_CODEPOINTS.map((codepoint) => ({
      codepoint,
      advanceWidth: advanceFn(codepoint),
    })),
  };
}

function makeCustomRef(options: {
  readonly familyId?: string;
  readonly displayName?: string;
  readonly weight?: number;
  readonly style?: 'normal' | 'italic';
  readonly unitsPerEm?: number;
  readonly groups?: readonly Fallback.ScriptGroup[];
  readonly advanceFn?: (cp: number) => number | null;
}): Fallback.ReferenceFace {
  const advanceFn = options.advanceFn ?? ((cp) => (cp < 0x0250 ? 450 : 850));
  return {
    familyId: options.familyId ?? 'custom-ref',
    displayName: options.displayName ?? 'Custom Ref',
    localNames: [options.displayName ?? 'Custom Ref'],
    weight: options.weight ?? 400,
    style: options.style ?? 'normal',
    unitsPerEm: options.unitsPerEm ?? 1000,
    groups: options.groups ?? ['latin'],
    advances: CALIBRATION_CODEPOINTS.map((cp) => advanceFn(cp)),
  };
}

function codepointsFrom(text: string): number[] {
  return Array.from(text, (ch) => ch.codePointAt(0) as number);
}

describe('Fallback', () => {
  it('verifies built-in preset data integrity and expansion ordering', () => {
    expect(BUILTIN_REFERENCE_FACES.length).toBe(24);
    for (const face of BUILTIN_REFERENCE_FACES) {
      expect(face.unitsPerEm).toBeGreaterThan(0);
      expect(face.localNames.length).toBeGreaterThan(0);
      expect(face.advances.length).toBe(CALIBRATION_CODEPOINTS.length);
      for (const group of face.groups) {
        const samples = CALIBRATION_SAMPLES[group];
        const mapped = samples.filter((s) => {
          const idx = CALIBRATION_CODEPOINTS.indexOf(s.codepoint);
          return idx >= 0 && face.advances[idx] !== null;
        });
        expect(mapped.length).toBeGreaterThanOrEqual(samples.length * 0.9);
      }
    }

    expect(expandPresetCandidates(['latin'])).toEqual(['arial', 'helvetica', 'roboto']);
    expect(expandPresetCandidates(['ko'])).toEqual([
      'apple-sd-gothic-neo',
      'malgun-gothic',
      'roboto',
      'arial',
    ]);
    expect(expandPresetCandidates(['ja'])).toEqual([
      'hiragino-sans',
      'hiragino-kaku-pron',
      'yu-gothic',
      'meiryo',
      'roboto',
      'arial',
    ]);
    expect(expandPresetCandidates(['ko', 'ja'])).toEqual([
      'apple-sd-gothic-neo',
      'malgun-gothic',
      'hiragino-sans',
      'hiragino-kaku-pron',
      'yu-gothic',
      'meiryo',
      'roboto',
      'arial',
    ]);
    expect(expandPresetCandidates(['ja', 'ko'])).toEqual([
      'hiragino-sans',
      'hiragino-kaku-pron',
      'yu-gothic',
      'meiryo',
      'apple-sd-gothic-neo',
      'malgun-gothic',
      'roboto',
      'arial',
    ]);
    expect(expandPresetCandidates(['latin', 'ko'])).toEqual([
      'arial',
      'helvetica',
      'roboto',
      'apple-sd-gothic-neo',
      'malgun-gothic',
    ]);
    expect(expandPresetCandidates(['ko', 'latin'])).toEqual([
      'apple-sd-gothic-neo',
      'malgun-gothic',
      'arial',
      'helvetica',
      'roboto',
    ]);
  });

  it('computes exact weighted width ratios and vertical override compensation across differing UPMs', () => {
    // Target: UPM 1000, ascent 952, descent -241, lineGap 50, Latin advance 600 (0.6 em).
    // Fallback: UPM 2048, Latin advance 1024 (0.5 em). Expected scale = 0.6 / 0.5 = 1.2 (120%).
    const measurements = makeMeasurements({
      unitsPerEm: 1000,
      ascent: 952,
      descent: -241,
      lineGap: 50,
      advanceFn: (cp) => (cp < 0x0250 ? 600 : null),
    });
    const ref = makeCustomRef({
      unitsPerEm: 2048,
      groups: ['latin'],
      advanceFn: (cp) => (cp < 0x0250 ? 1024 : null),
    });

    const result = Fallback.calculate(measurements, {
      family: 'Brand',
      preset: 'latin',
      fonts: [ref],
    });
    expect(result.adjustments).toHaveLength(1);
    const adj = result.adjustments[0] as Fallback.Adjustment;
    expect(adj.widthCalibrated).toBe(true);
    expect(adj.sizeAdjust).toBeCloseTo(120, 6);

    // Core vertical compensation invariants: override * sizeAdjust === targetMetric / targetUpm.
    expect((adj.ascentOverride / 100) * (adj.sizeAdjust / 100)).toBeCloseTo(952 / 1000, 6);
    expect((adj.descentOverride / 100) * (adj.sizeAdjust / 100)).toBeCloseTo(241 / 1000, 6);
    expect((adj.lineGapOverride / 100) * (adj.sizeAdjust / 100)).toBeCloseTo(50 / 1000, 6);

    // Negative lineGap is clamped to 0% with diagnostic.
    const negGap = Fallback.calculate(makeMeasurements({ lineGap: -40, advanceFn: () => 500 }), {
      family: 'NegGap',
      preset: 'latin',
      fonts: [ref],
    });
    expect(negGap.adjustments[0]?.lineGapOverride).toBe(0);
    expect(negGap.diagnostics.some((d) => d.includes('negative lineGap'))).toBe(true);
  });

  it('falls back to vertical-only overrides (size-adjust: 100%) on insufficient sample overlap', () => {
    const measurements = makeMeasurements({
      unitsPerEm: 1000,
      ascent: 880,
      descent: -120,
      lineGap: 0,
      // Only 2 Latin glyphs mapped -> below MIN_CALIBRATION_MATCHED_GLYPHS.
      advanceFn: (cp) => (cp === 0x0041 || cp === 0x0065 ? 600 : null),
    });
    const ref = makeCustomRef({ groups: ['latin'], advanceFn: () => 500 });
    const result = Fallback.calculate(measurements, {
      family: 'Sparse',
      preset: 'latin',
      fonts: [ref],
    });
    const adj = result.adjustments[0] as Fallback.Adjustment;
    expect(adj.widthCalibrated).toBe(false);
    expect(adj.sizeAdjust).toBe(100);
    expect(adj.ascentOverride).toBeCloseTo(88, 6);
    expect(adj.descentOverride).toBeCloseTo(12, 6);
    expect(adj.lineGapOverride).toBe(0);
    expect(adj.diagnostics.some((d) => d.includes('Insufficient latin calibration overlap'))).toBe(
      true,
    );
  });

  it('handles variable weight ranges, static weights, italic styles, and unicodeRange intersection', () => {
    const measurements = makeMeasurements({
      axes: [{ tag: 'wght', minValue: 100, defaultValue: 400, maxValue: 900 }],
      advanceFn: (cp) => (cp < 0x0250 ? 500 : 900),
    });

    // Variable font '100 900' with ko preset emits discrete 400 and 700 anchors per family.
    const varKo = Fallback.calculate(measurements, {
      family: 'Pretendard',
      weight: '100 900',
      preset: 'ko',
    });
    expect(varKo.fallbackFamilies).toEqual([
      'Pretendard Fallback Apple SD Gothic Neo',
      'Pretendard Fallback Malgun Gothic',
      'Pretendard Fallback Roboto',
      'Pretendard Fallback Arial',
    ]);
    const appleRules = varKo.adjustments.filter((a) => a.familyId === 'apple-sd-gothic-neo');
    // 2 weights (400, 700) x 2 script groups (ko, latin) = 4 rules.
    expect(appleRules).toHaveLength(4);
    expect(appleRules.map((a) => `${a.weight}:${a.scriptGroup}`)).toEqual([
      '400:ko',
      '400:latin',
      '700:ko',
      '700:latin',
    ]);
    // Bold uses real Bold local face, Regular uses real Regular local face.
    expect(appleRules[0]?.localNames).toContain('AppleSDGothicNeo-Regular');
    expect(appleRules[2]?.localNames).toContain('AppleSDGothicNeo-Bold');

    // Custom reference with only Regular (400) never duplicates or invents a fake Bold.
    const singleRef = makeCustomRef({ weight: 400, groups: ['latin'] });
    const varSingleRef = Fallback.calculate(measurements, {
      family: 'SingleRef',
      weight: '100 900',
      preset: 'latin',
      fonts: [singleRef],
    });
    expect(varSingleRef.adjustments).toHaveLength(1);
    expect(varSingleRef.adjustments[0]?.weight).toBe(400);

    // Static SemiBold (600) preserves CSS font-weight: 600 while picking nearest Bold (700) ref.
    const semiBold = Fallback.calculate(measurements, {
      family: 'Semi',
      weight: 600,
      preset: 'latin',
    });
    const arialSemi = semiBold.adjustments.find((a) => a.familyId === 'arial');
    expect(arialSemi?.weight).toBe(600);
    expect(arialSemi?.localNames).toContain('Arial-BoldMT');

    // Static Italic picks real Italic local face for Latin.
    const italic = Fallback.calculate(measurements, {
      family: 'Inter',
      weight: 400,
      style: 'italic',
      preset: 'latin',
    });
    const arialItalic = italic.adjustments.find((a) => a.familyId === 'arial');
    expect(arialItalic?.style).toBe('italic');
    expect(arialItalic?.localNames).toContain('Arial-ItalicMT');

    // unicodeRange intersection drops non-overlapping groups and narrows ranges cleanly.
    const hangulOnly = Fallback.calculate(measurements, {
      family: 'HangulOnly',
      preset: 'ko',
      unicodeRange: 'U+AC00-D7A3',
    });
    expect(hangulOnly.adjustments.every((a) => a.scriptGroup === 'ko')).toBe(true);
    expect(hangulOnly.adjustments.every((a) => a.unicodeRange === 'U+AC00-D7A3')).toBe(true);
    // Roboto and Arial are Latin-only so they emit 0 rules when intersected with Hangul only.
    expect(hangulOnly.fallbackFamilies).toEqual([
      'HangulOnly Fallback Apple SD Gothic Neo',
      'HangulOnly Fallback Malgun Gothic',
    ]);
  });

  it('implements finalized emitted-coverage auto-detection with 1-char threshold, count priority, and guards', () => {
    const pretendardLike = makeMeasurements({ family: 'Pretendard', fullName: 'Pretendard' });
    const pretendardJpLike = makeMeasurements({
      family: 'Pretendard JP',
      fullName: 'Pretendard JP Regular',
      postscriptName: 'PretendardJP-Regular',
    });
    const pretendardMapped = new Uint32Array([
      ...codepointsFrom('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'),
      ...codepointsFrom('안녕하세요가나'),
      ...Array.from({ length: 200 }, (_, i) => 0xac00 + i),
      ...Array.from({ length: 40 }, (_, i) => 0x3041 + i),
    ]);

    // 1) Single-subset Korean + English (no Kana emitted) -> ['ko'] only (never ['ko', 'latin']).
    const singleKo = Fallback.detect(pretendardLike, {
      mappedCodepoints: pretendardMapped,
      codepoints: codepointsFrom('안녕하세요 Hello 123'),
    });
    expect(singleKo).toEqual({
      kind: 'matched',
      presets: ['ko'],
      reason: 'coverage',
      counts: { ko: 5, ja: 0, latin: 7, han: 0 },
    });

    // 2) Single emitted Hangul char activates ['ko'] while full source calibrates width.
    const oneHangul = Fallback.calculate(pretendardLike, {
      family: 'Pretendard',
      preset: 'auto',
      mappedCodepoints: pretendardMapped,
      codepoints: [0xac00],
    });
    expect(oneHangul.presets).toEqual(['ko']);
    expect(oneHangul.adjustments.find((a) => a.scriptGroup === 'ko')?.widthCalibrated).toBe(true);

    // 3) Split/dev (whole source): Pretendard AND Pretendard JP have Hangul > Kana -> ['ko', 'ja'].
    expect(Fallback.detect(pretendardLike, { mappedCodepoints: pretendardMapped })).toMatchObject({
      kind: 'matched',
      presets: ['ko', 'ja'],
      reason: 'coverage',
    });
    expect(Fallback.detect(pretendardJpLike, { mappedCodepoints: pretendardMapped })).toMatchObject(
      { kind: 'matched', presets: ['ko', 'ja'], reason: 'coverage' },
    );

    // 4) Kana > Hangul -> ['ja', 'ko'].
    expect(
      Fallback.detect(pretendardLike, {
        mappedCodepoints: pretendardMapped,
        codepoints: codepointsFrom('가あいう'),
      }),
    ).toMatchObject({ kind: 'matched', presets: ['ja', 'ko'], reason: 'coverage' });

    // 5) Positive tie (ko === ja > 0): regional metadata JP -> ['ja', 'ko'], neutral -> ['ko', 'ja'].
    expect(
      Fallback.detect(pretendardJpLike, {
        mappedCodepoints: pretendardMapped,
        codepoints: codepointsFrom('가나あい'),
      }),
    ).toMatchObject({ kind: 'matched', presets: ['ja', 'ko'], reason: 'regional-name' });
    expect(
      Fallback.detect(pretendardLike, {
        mappedCodepoints: pretendardMapped,
        codepoints: codepointsFrom('가나あい'),
      }),
    ).toMatchObject({ kind: 'matched', presets: ['ko', 'ja'], reason: 'coverage' });

    // 6) Common-script punctuation (×, ÷, ・, ･, space) never falsely activates Latin or Japanese.
    const punctMapped = new Uint32Array([0x0020, 0x00d7, 0x00f7, 0x30fb, 0xff65, 0x002e]);
    expect(Fallback.detect(pretendardLike, { mappedCodepoints: punctMapped })).toEqual({
      kind: 'skipped',
      reason: 'insufficient-coverage',
      counts: { ko: 0, ja: 0, latin: 0, han: 0 },
    });

    // 7) Han-only policy: KR -> ['ko'], JP -> ['ja'], neutral+Latin -> ['latin'], neutral-only -> skipped.
    const hanMapped = new Uint32Array([0x4e00, 0x4e01, 0x0041]);
    const krMeta = makeMeasurements({
      family: 'Noto Sans KR',
      postscriptName: 'NotoSansKR-Regular',
    });
    expect(
      Fallback.detect(krMeta, { mappedCodepoints: hanMapped, codepoints: [0x4e00] }),
    ).toMatchObject({ kind: 'matched', presets: ['ko'], reason: 'regional-name' });
    expect(
      Fallback.detect(pretendardJpLike, { mappedCodepoints: hanMapped, codepoints: [0x4e00] }),
    ).toMatchObject({ kind: 'matched', presets: ['ja'], reason: 'regional-name' });
    expect(
      Fallback.detect(pretendardLike, {
        mappedCodepoints: hanMapped,
        codepoints: [0x4e00, 0x0041],
      }),
    ).toMatchObject({ kind: 'matched', presets: ['latin'], reason: 'coverage' });
    expect(
      Fallback.detect(pretendardLike, { mappedCodepoints: hanMapped, codepoints: [0x4e00] }),
    ).toMatchObject({ kind: 'skipped', reason: 'insufficient-coverage' });

    // 8) Icon font guard: Material Symbols emitting only ASCII "home" is caught via whole-source PUA + icon name.
    const iconMeta = makeMeasurements({
      family: 'Material Symbols Outlined',
      fullName: 'Material Symbols Outlined',
      postscriptName: 'MaterialSymbolsOutlined-Regular',
    });
    const iconMapped = new Uint32Array([
      ...codepointsFrom('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'),
      ...Array.from({ length: 400 }, (_, i) => 0xe000 + i),
    ]);
    expect(
      Fallback.detect(iconMeta, {
        mappedCodepoints: iconMapped,
        codepoints: codepointsFrom('home'),
      }),
    ).toMatchObject({ kind: 'skipped', reason: 'probable-icon' });

    // Non-icon font with high PUA (like SF Pro ~81% PUA) is NOT falsely flagged as an icon font.
    const sfProMeta = makeMeasurements({ family: 'SF Pro', postscriptName: 'SFPro-Regular' });
    const sfProMapped = new Uint32Array([
      ...codepointsFrom('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'),
      ...Array.from({ length: 260 }, (_, i) => 0xe000 + i),
    ]);
    expect(
      Fallback.detect(sfProMeta, {
        mappedCodepoints: sfProMapped,
        codepoints: codepointsFrom('Hello'),
      }),
    ).toMatchObject({ kind: 'matched', presets: ['latin'] });

    // 9) SC/TC/HK guard: skips when CJK/Han/Kana is emitted, allows ['latin'] on pure Latin subset.
    const scMeta = makeMeasurements({
      family: 'Noto Sans SC',
      fullName: 'Noto Sans SC Regular',
      postscriptName: 'NotoSansSC-Regular',
    });
    const scMapped = new Uint32Array([0x0041, 0x3042, 0x4e2d]);
    expect(
      Fallback.detect(scMeta, { mappedCodepoints: scMapped, codepoints: [0x3042, 0x4e2d] }),
    ).toMatchObject({ kind: 'skipped', reason: 'unsupported-region' });
    expect(
      Fallback.detect(scMeta, { mappedCodepoints: scMapped, codepoints: [0x0041] }),
    ).toMatchObject({ kind: 'matched', presets: ['latin'] });

    // Word containing "Script" / "Basic" or lowercase "-sc"/"-tc" must NOT false-match SC/TC/HK.
    for (const safeName of [
      {
        family: 'Basic Script',
        fullName: 'Basic Script Regular',
        postscriptName: 'BasicScript-Regular',
      },
      {
        family: 'Pretendard-sc',
        fullName: 'Pretendard-sc Regular',
        postscriptName: 'Pretendard-sc',
      },
      { family: 'MyGothic-tc', fullName: 'MyGothic-tc Regular', postscriptName: 'MyGothic-tc' },
    ]) {
      expect(
        Fallback.detect(makeMeasurements(safeName), {
          mappedCodepoints: scMapped,
          codepoints: [0x3042],
        }),
      ).toMatchObject({ kind: 'matched', presets: ['ja'] });
    }

    // U+3164 (Hangul Filler) must not falsely activate Korean.
    expect(
      Fallback.detect(pretendardLike, { mappedCodepoints: new Uint32Array([0x3164]) }),
    ).toMatchObject({ kind: 'skipped', reason: 'insufficient-coverage' });

    // Supplementary Han (U+2000B) activates regional KR preset AND produces matching fallback CSS.
    const suppHanMapped = new Uint32Array([0x2000b]);
    const suppHanResult = Fallback.calculate(krMeta, {
      family: 'SuppHan',
      preset: 'auto',
      unicodeRange: 'U+2000B',
      mappedCodepoints: suppHanMapped,
      codepoints: [0x2000b],
    });
    expect(suppHanResult.presets).toEqual(['ko']);
    expect(suppHanResult.adjustments.length).toBeGreaterThan(0);
    expect(suppHanResult.adjustments[0]?.unicodeRange).toBe('U+2000B');

    // Narrow unicodeRange faces (digits-only, uppercase-only, katakana-only) calibrate over in-range samples.
    const digitsOnly = Fallback.calculate(pretendardLike, {
      family: 'Digits',
      preset: 'latin',
      unicodeRange: 'U+0030-0039',
    });
    expect(digitsOnly.adjustments[0]?.widthCalibrated).toBe(true);
    expect(digitsOnly.adjustments[0]?.totalSamples).toBe(10);

    const upperOnly = Fallback.calculate(pretendardLike, {
      family: 'Upper',
      preset: 'latin',
      unicodeRange: 'U+0041-005A',
    });
    expect(upperOnly.adjustments[0]?.widthCalibrated).toBe(true);
    expect(upperOnly.adjustments[0]?.totalSamples).toBe(26);

    const katakanaOnly = Fallback.calculate(pretendardLike, {
      family: 'Kana',
      preset: 'ja',
      unicodeRange: 'U+30A0-30FF',
    });
    expect(katakanaOnly.adjustments[0]?.widthCalibrated).toBe(true);
    expect(katakanaOnly.adjustments[0]?.matchedSamples).toBeGreaterThanOrEqual(8);

    // Case-insensitive CSS weight keywords ('BOLD') select the Bold reference face.
    const boldKw = Fallback.calculate(pretendardLike, {
      family: 'BoldKw',
      weight: 'BOLD',
      preset: 'latin',
    });
    expect(boldKw.adjustments.find((a) => a.familyId === 'arial')?.localNames).toContain(
      'Arial-BoldMT',
    );
  });

  it('normalizes names and rejects invalid selection inputs', () => {
    expect(Fallback.familyName('Pretendard', 'malgun-gothic')).toBe(
      'Pretendard Fallback Malgun Gothic',
    );
    expect(Fallback.variableName('Pretendard')).toBe('--glyfo-pretendard');
    expect(Fallback.variableName('Noto Sans KR')).toBe('--glyfo-noto-sans-kr');
    expect(Fallback.variableName('SF Pro Display')).toBe('--glyfo-sf-pro-display');
    expect(Fallback.variableName('프리텐다드')).toBe('--glyfo-프리텐다드');
    expect(Fallback.variableName('!!!')).toMatch(/^--glyfo-font-[0-9a-f]{8}$/);

    expect(() => Fallback.normalizeSelection([])).toThrow(/at least one preset/);
    expect(() => Fallback.normalizeSelection(['ko', 'ko'])).toThrow(/Duplicate fallback preset/);
    expect(() =>
      Fallback.normalizeSelection(['auto', 'ko'] as unknown as Fallback.Selection),
    ).toThrow(/"auto" cannot be combined/);
    expect(() => Fallback.normalizeSelection('zh' as unknown as Fallback.Selection)).toThrow(
      /Invalid fallback preset/,
    );
    expect(() =>
      Fallback.validateCustomFonts([{ ...makeCustomRef({}), localNames: [''] }]),
    ).toThrow(/localNames/);
    expect(() =>
      Fallback.validateCustomFonts([{ ...makeCustomRef({}), groups: ['latin', 'latin'] }]),
    ).toThrow(/duplicate script group/);
    expect(() =>
      Fallback.validateCustomFonts([{ ...makeCustomRef({}), weight: Number.NaN }]),
    ).toThrow(/weight/);
  });
});
