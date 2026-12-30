import { createHash } from 'node:crypto';

import {
  expandPresetCandidates,
  getBuiltinFacesForFamily,
  getBuiltinFamilyDisplayName,
  VALID_PRESETS,
  type Preset as InternalPreset,
} from '../internal/fallback/presets.ts';
import {
  CALIBRATION_CODEPOINTS,
  CALIBRATION_INDEX,
  CALIBRATION_SAMPLES,
  COVERAGE_INTERVALS,
  isHangulScript,
  isHanScript,
  isJapaneseKanaScript,
  isLatinDetectionChar,
  isPrivateUse,
  MIN_CALIBRATION_MATCHED_GLYPHS,
  MIN_CALIBRATION_WEIGHT_RATIO,
  SAMPLE_REVISION,
  type ScriptGroup,
} from '../internal/fallback/samples.ts';
import * as RangeIntervals from '../internal/RangeIntervals.ts';
import * as Scalar from '../internal/Scalar.ts';
import type * as Font from './Font.ts';
import type * as UnicodeRange from './UnicodeRange.ts';

export type Preset = InternalPreset;
export type Selection = 'auto' | Preset | readonly Preset[];
export type { ScriptGroup };

export const CALIBRATION_REVISION = SAMPLE_REVISION;

export interface ReferenceFace {
  readonly familyId: string;
  readonly displayName: string;
  readonly localNames: readonly string[];
  readonly weight: number;
  readonly style: 'normal' | 'italic';
  readonly unitsPerEm: number;
  readonly groups: readonly ScriptGroup[];
  /**
   * Unscaled advance widths aligned to `CALIBRATION_CODEPOINTS` (or keyed by codepoint via
   * `Fallback.fromSession()`).
   */
  readonly advances: readonly (number | null)[];
}

export interface Measurements {
  readonly sampleRevision: string;
  readonly metrics: Font.Metrics;
  readonly names: Font.Names;
  readonly axes: readonly Font.VariationAxis[];
  readonly advances: readonly Font.GlyphAdvance[];
}

export interface ScriptCounts {
  readonly ko: number;
  readonly ja: number;
  readonly latin: number;
  readonly han: number;
}

export type Detection =
  | {
      readonly kind: 'matched';
      readonly presets: readonly [Preset, ...Preset[]];
      readonly reason: 'coverage' | 'regional-name';
      readonly counts: ScriptCounts;
    }
  | {
      readonly kind: 'skipped';
      readonly reason: 'insufficient-coverage' | 'unsupported-region' | 'probable-icon';
      readonly counts: ScriptCounts;
    };

export interface DetectOptions {
  /** Whole-source mapped codepoints (sorted or unsorted). */
  readonly mappedCodepoints: Uint32Array | readonly number[];
  /** Optional emitted codepoints (intersected with `mappedCodepoints`). Omit to use whole source. */
  readonly codepoints?: Iterable<number>;
  /** Optional face `unicode-range` restriction. */
  readonly unicodeRange?: UnicodeRange.Input;
}

export interface Options {
  readonly preset?: Selection;
  readonly fonts?: readonly ReferenceFace[];
}

export interface CalculateOptions extends Options {
  readonly family: string;
  readonly weight?: string | number;
  readonly style?: string;
  readonly unicodeRange?: UnicodeRange.Input;
  /** Required when `preset` is `'auto'` (or omitted). */
  readonly mappedCodepoints?: Uint32Array | readonly number[];
  /** Optional emitted codepoints used when `preset` is `'auto'`. */
  readonly codepoints?: Iterable<number>;
}

export interface ComputeOptions extends Omit<CalculateOptions, 'mappedCodepoints'> {
  readonly mappedCodepoints?: Uint32Array | readonly number[];
}

export interface FromSessionOptions {
  readonly familyId: string;
  readonly displayName: string;
  readonly localNames: readonly string[];
  readonly weight?: number;
  readonly style?: 'normal' | 'italic';
  readonly groups: readonly ScriptGroup[];
}

export interface Adjustment {
  readonly familyId: string;
  readonly fallbackFamily: string;
  readonly localNames: readonly string[];
  readonly weight: string | number;
  readonly style: string;
  readonly scriptGroup: ScriptGroup;
  readonly unicodeRange: string;
  readonly sizeAdjust: number;
  readonly ascentOverride: number;
  readonly descentOverride: number;
  readonly lineGapOverride: number;
  readonly matchedSamples: number;
  readonly totalSamples: number;
  readonly widthCalibrated: boolean;
  readonly diagnostics: readonly string[];
}

export interface Result {
  readonly presets: readonly Preset[];
  readonly detection: Detection | null;
  readonly fallbackFamilies: readonly string[];
  readonly adjustments: readonly Adjustment[];
  readonly diagnostics: readonly string[];
}

type RegionalTag = 'ko' | 'ja' | 'unsupported';

const ICON_NAME_RE =
  /(?:^|[\s_-])(?:icons?|symbols?|glyphs?|octicon|fontawesome|icomoon|remixicon|lucide|phosphor|feather)(?:$|[\s_-])|(?:Material(?:Icons|Symbols)|FontAwesome|IcoMoon)/i;

// Case-sensitive for short 2-letter regional codes (JP/KR/SC/TC/HK) to avoid false matches
// in words like "Script", "Basic", "Kraft", or lowercase "-sc"/"-tc" tags.
const REGION_UNSUPPORTED_RE =
  /(?:^|[^A-Za-z])(?:SC|TC|HK|CHS|CHT)(?:$|[^A-Za-z])|CJK(?:sc|tc|hk)|(?:Sans|Serif|Mono|Gothic|Hei|Song)(?:SC|TC|HK)(?:$|[^A-Za-z0-9])/;
const REGION_UNSUPPORTED_PHRASE_RE = /\b(?:Simplified|Traditional)\s*Chinese\b/i;
const REGION_JP_RE =
  /(?:^|[^A-Za-z])(?:JP|JPN)(?:$|[^A-Za-z])|CJKjp|(?:Sans|Serif|Mono|Gothic|Mincho|Pretendard|ProN?)(?:JP)(?:$|[^A-Za-z0-9])|\bJapanese\b/;
const REGION_KR_RE =
  /(?:^|[^A-Za-z])(?:KR|KOR)(?:$|[^A-Za-z])|CJKkr|(?:Sans|Serif|Mono|Gothic|Batang|Dotum)(?:KR)(?:$|[^A-Za-z0-9])|\bKorean\b/;

function detectRegionalMetadata(names: Font.Names): RegionalTag | null {
  const fields = [names.family, names.fullName, names.postscriptName].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  if (fields.length === 0) {
    return null;
  }
  const combined = fields.join(' | ');
  if (REGION_UNSUPPORTED_RE.test(combined) || REGION_UNSUPPORTED_PHRASE_RE.test(combined)) {
    return 'unsupported';
  }
  const hasJp = REGION_JP_RE.test(combined);
  const hasKr = REGION_KR_RE.test(combined);
  if (hasJp && !hasKr) {
    return 'ja';
  }
  if (hasKr && !hasJp) {
    return 'ko';
  }
  return null;
}

function isProbableIconFont(
  names: Font.Names,
  mappedCodepoints: Uint32Array | readonly number[],
): boolean {
  const total = mappedCodepoints.length;
  if (total === 0) {
    return false;
  }
  let puaCount = 0;
  for (let i = 0; i < total; i += 1) {
    if (isPrivateUse(mappedCodepoints[i] as number)) {
      puaCount += 1;
    }
  }
  const puaRatio = puaCount / total;
  const fields = [names.family, names.fullName, names.postscriptName].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  const hasIconName = fields.some((field) => ICON_NAME_RE.test(field));
  if (hasIconName && puaRatio >= 0.5) {
    return true;
  }
  // Extremely PUA-dominated fonts (>= 95% PUA) with no standard text coverage are icon/symbol fonts.
  return puaCount > 0 && puaRatio >= 0.95 && total >= 16;
}

export function isPreset(value: unknown): value is Preset {
  return typeof value === 'string' && VALID_PRESETS.has(value);
}

/**
 * Validates and normalizes a `Selection` input (`'auto'`, `'ko'`, `['ko', 'ja']`).
 */
export function normalizeSelection(
  selection: Selection | undefined,
): 'auto' | readonly [Preset, ...Preset[]] {
  if (selection === undefined || selection === 'auto') {
    return 'auto';
  }
  if (typeof selection === 'string') {
    if (!isPreset(selection)) {
      throw new Error(
        `Invalid fallback preset "${String(selection)}": expected "auto", "ko", "ja", or "latin".`,
      );
    }
    return [selection];
  }
  if (!Array.isArray(selection)) {
    throw new Error(
      `Invalid fallback preset: expected "auto", a preset name ("ko" | "ja" | "latin"), or a preset array.`,
    );
  }
  if (selection.length === 0) {
    throw new Error(
      'Invalid fallback preset array: expected at least one preset ("ko" | "ja" | "latin"); use `fallback: false` to disable.',
    );
  }
  const seen = new Set<Preset>();
  const normalized: Preset[] = [];
  for (const item of selection) {
    if (item === 'auto') {
      throw new Error(
        'Invalid fallback preset array: "auto" cannot be combined with explicit presets.',
      );
    }
    if (!isPreset(item)) {
      throw new Error(
        `Invalid fallback preset "${String(item)}": expected "ko", "ja", or "latin".`,
      );
    }
    if (seen.has(item)) {
      throw new Error(`Duplicate fallback preset "${item}" in preset array.`);
    }
    seen.add(item);
    normalized.push(item);
  }
  return normalized as [Preset, ...Preset[]];
}

/**
 * Formats the deterministic generated fallback `font-family` name for a target family and
 * built-in reference ID (e.g. `'malgun-gothic'`) or `ReferenceFace`.
 */
export function familyName(
  targetFamily: string,
  reference: string | Pick<ReferenceFace, 'displayName'>,
): string {
  const display =
    typeof reference === 'string'
      ? (getBuiltinFamilyDisplayName(reference) ?? reference)
      : reference.displayName;
  return `${targetFamily} Fallback ${display}`;
}

/**
 * Formats the deterministic CSS custom property name for a target font family
 * (e.g. `'Noto Sans KR'` → `'--glyfo-noto-sans-kr'`, `'프리텐다드'` → `'--glyfo-프리텐다드'`).
 */
export function variableName(targetFamily: string): `--${string}` {
  const slug = targetFamily
    .normalize('NFC')
    .replace(/[A-Z]/g, (ch) => ch.toLowerCase())
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');

  if (slug.length === 0) {
    const digest = createHash('sha256').update(targetFamily).digest('hex').slice(0, 8);
    return `--glyfo-font-${digest}`;
  }
  return `--glyfo-${slug}`;
}

/**
 * Extracts source font metadata and calibration glyph advances from an open `Font.Session`.
 */
export function measure(session: Font.Session): Measurements {
  const meta = session.metadata();
  const advances = session.glyphAdvances(CALIBRATION_CODEPOINTS);
  return {
    sampleRevision: SAMPLE_REVISION,
    metrics: meta.metrics,
    names: meta.names,
    axes: meta.axes,
    advances,
  };
}

/**
 * Builds a custom `ReferenceFace` from an open `Font.Session` so callers and tests can supply
 * deterministic custom fallback fonts through the same engine.
 */
export function fromSession(session: Font.Session, options: FromSessionOptions): ReferenceFace {
  const meta = session.metadata();
  const face: ReferenceFace = {
    familyId: options.familyId,
    displayName: options.displayName,
    localNames: [...options.localNames],
    weight: options.weight ?? meta.metrics.weightClass ?? 400,
    style: options.style ?? (meta.metrics.isItalic ? 'italic' : 'normal'),
    unitsPerEm: meta.metrics.unitsPerEm,
    groups: [...options.groups],
    advances: session.glyphAdvances(CALIBRATION_CODEPOINTS).map((entry) => entry.advanceWidth),
  };
  validateCustomFonts([face]);
  return face;
}

function buildMappedSet(mapped: Uint32Array | readonly number[]): Set<number> {
  const set = new Set<number>();
  for (let i = 0; i < mapped.length; i += 1) {
    const cp = mapped[i] as number;
    if (!Scalar.isVariationSelector(cp)) {
      set.add(cp);
    }
  }
  return set;
}

/**
 * Automatically detects which fallback presets should be activated based on effective emitted
 * glyph coverage (≥ 1 distinct character per script, sorted by descending CJK count).
 */
export function detect(measurements: Measurements, options: DetectOptions): Detection {
  const rangeIntervals =
    options.unicodeRange !== undefined ? RangeIntervals.parse(options.unicodeRange) : null;

  const effectiveSet = new Set<number>();
  if (options.codepoints === undefined) {
    for (let i = 0; i < options.mappedCodepoints.length; i += 1) {
      const cp = options.mappedCodepoints[i] as number;
      if (Scalar.isVariationSelector(cp)) {
        continue;
      }
      if (rangeIntervals !== null && !RangeIntervals.contains(rangeIntervals, cp)) {
        continue;
      }
      effectiveSet.add(cp);
    }
  } else {
    const mappedSet = buildMappedSet(options.mappedCodepoints);
    for (const cp of options.codepoints) {
      if (Scalar.isVariationSelector(cp) || !mappedSet.has(cp)) {
        continue;
      }
      if (rangeIntervals !== null && !RangeIntervals.contains(rangeIntervals, cp)) {
        continue;
      }
      effectiveSet.add(cp);
    }
  }

  let ko = 0;
  let ja = 0;
  let latin = 0;
  let han = 0;

  for (const cp of effectiveSet) {
    if (isHangulScript(cp)) {
      ko += 1;
    } else if (isJapaneseKanaScript(cp)) {
      ja += 1;
    } else if (isHanScript(cp)) {
      han += 1;
    } else if (isLatinDetectionChar(cp)) {
      latin += 1;
    }
  }

  const counts: ScriptCounts = { ko, ja, latin, han };

  // 1. Guard probable icon/symbol fonts using whole-source coverage before range filtering.
  if (isProbableIconFont(measurements.names, options.mappedCodepoints)) {
    return { kind: 'skipped', reason: 'probable-icon', counts };
  }

  const region = detectRegionalMetadata(measurements.names);
  const hasCjkEvidence = ko > 0 || ja > 0 || han > 0;

  // 2. Guard explicitly SC/TC/HK-tagged fonts whenever CJK/Han/Kana/Hangul evidence is emitted.
  if (region === 'unsupported' && hasCjkEvidence) {
    return { kind: 'skipped', reason: 'unsupported-region', counts };
  }

  // 3. Hangul and/or Kana >= 1 distinct emitted codepoint.
  if (ko > 0 || ja > 0) {
    if (ko > 0 && ja > 0) {
      if (ko > ja) {
        return { kind: 'matched', presets: ['ko', 'ja'], reason: 'coverage', counts };
      }
      if (ja > ko) {
        return { kind: 'matched', presets: ['ja', 'ko'], reason: 'coverage', counts };
      }
      // Positive tie (ko === ja > 0): regional metadata → default 'ko'.
      if (region === 'ja') {
        return { kind: 'matched', presets: ['ja', 'ko'], reason: 'regional-name', counts };
      }
      return {
        kind: 'matched',
        presets: ['ko', 'ja'],
        reason: region === 'ko' ? 'regional-name' : 'coverage',
        counts,
      };
    }
    return {
      kind: 'matched',
      presets: ko > 0 ? ['ko'] : ['ja'],
      reason: 'coverage',
      counts,
    };
  }

  // 4. Han-only (ko === 0 && ja === 0 && han > 0): use recognized regional metadata if present.
  if (han > 0 && (region === 'ko' || region === 'ja')) {
    return { kind: 'matched', presets: [region], reason: 'regional-name', counts };
  }

  // 5. Latin-only (or neutral Han + Latin).
  if (latin > 0) {
    return { kind: 'matched', presets: ['latin'], reason: 'coverage', counts };
  }

  return { kind: 'skipped', reason: 'insufficient-coverage', counts };
}

interface TargetWeightSlot {
  readonly cssWeight: string | number;
  readonly referenceWeight: number;
  readonly isVariableApproximation: boolean;
}

function parseWeightSpec(weight: string | number | undefined):
  | { readonly kind: 'static'; readonly value: number; readonly raw: string | number }
  | {
      readonly kind: 'range';
      readonly min: number;
      readonly max: number;
      readonly raw: string;
    } {
  if (weight === undefined) {
    return { kind: 'static', value: 400, raw: 400 };
  }
  if (typeof weight === 'number') {
    return { kind: 'static', value: weight, raw: weight };
  }
  const trimmed = weight.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'normal') {
    return { kind: 'static', value: 400, raw: trimmed };
  }
  if (lower === 'bold') {
    return { kind: 'static', value: 700, raw: trimmed };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) {
    const parsed = Number(parts[0]);
    if (Number.isFinite(parsed)) {
      return { kind: 'static', value: parsed, raw: trimmed };
    }
  } else if (parts.length === 2) {
    const min = Number(parts[0]);
    const max = Number(parts[1]);
    if (Number.isFinite(min) && Number.isFinite(max)) {
      return {
        kind: 'range',
        min: Math.min(min, max),
        max: Math.max(min, max),
        raw: trimmed,
      };
    }
  }
  return { kind: 'static', value: 400, raw: trimmed };
}

function resolveTargetStyle(style: string | undefined): {
  readonly cssStyle: string;
  readonly referenceStyle: 'normal' | 'italic';
} {
  const trimmed = style?.trim() ?? 'normal';
  const lower = trimmed.toLowerCase();
  const isItalic = lower === 'italic' || lower.startsWith('oblique');
  return {
    cssStyle: trimmed,
    referenceStyle: isItalic ? 'italic' : 'normal',
  };
}

function pickNearestReference(
  candidates: readonly ReferenceFace[],
  targetWeight: number,
  targetStyle: 'normal' | 'italic',
): ReferenceFace | undefined {
  if (candidates.length === 0) {
    return undefined;
  }
  const styleMatched = candidates.filter((c) => c.style === targetStyle);
  const pool = styleMatched.length > 0 ? styleMatched : candidates;
  let best = pool[0] as ReferenceFace;
  let bestDist = Math.abs(best.weight - targetWeight);
  for (let i = 1; i < pool.length; i += 1) {
    const cur = pool[i] as ReferenceFace;
    const dist = Math.abs(cur.weight - targetWeight);
    if (dist < bestDist || (dist === bestDist && cur.weight < best.weight)) {
      best = cur;
      bestDist = dist;
    }
  }
  return best;
}

function resolveWeightSlots(
  weightSpec: ReturnType<typeof parseWeightSpec>,
  familyFaces: readonly ReferenceFace[],
  referenceStyle: 'normal' | 'italic',
  defaultWght: number | null,
): readonly { readonly slot: TargetWeightSlot; readonly reference: ReferenceFace }[] {
  const stylePool = familyFaces.filter((f) => f.style === referenceStyle);
  const pool = stylePool.length > 0 ? stylePool : familyFaces;
  if (pool.length === 0) {
    return [];
  }

  if (weightSpec.kind === 'static') {
    const ref = pickNearestReference(pool, weightSpec.value, referenceStyle);
    if (ref === undefined) {
      return [];
    }
    return [
      {
        slot: {
          cssWeight: weightSpec.raw,
          referenceWeight: ref.weight,
          isVariableApproximation: false,
        },
        reference: ref,
      },
    ];
  }

  // Variable range: emit discrete 400 and/or 700 anchors when covered and backed by real faces.
  const anchors: number[] = [];
  if (weightSpec.min <= 400 && weightSpec.max >= 400) {
    anchors.push(400);
  }
  if (weightSpec.min <= 700 && weightSpec.max >= 700) {
    anchors.push(700);
  }

  if (anchors.length > 0) {
    const result: { readonly slot: TargetWeightSlot; readonly reference: ReferenceFace }[] = [];
    const usedRefs = new Set<ReferenceFace>();
    for (const anchor of anchors) {
      const exact = pool.find((f) => f.weight === anchor);
      const ref = exact ?? pickNearestReference(pool, anchor, referenceStyle);
      if (ref === undefined || usedRefs.has(ref)) {
        continue;
      }
      usedRefs.add(ref);
      const isApprox = defaultWght !== null && Math.abs(anchor - defaultWght) > 1;
      result.push({
        slot: {
          cssWeight: anchor,
          referenceWeight: ref.weight,
          isVariableApproximation: isApprox,
        },
        reference: ref,
      });
    }
    if (result.length > 0) {
      return result;
    }
  }

  const midpoint = (weightSpec.min + weightSpec.max) / 2;
  const ref = pickNearestReference(pool, midpoint, referenceStyle);
  if (ref === undefined) {
    return [];
  }
  return [
    {
      slot: {
        cssWeight: weightSpec.raw,
        referenceWeight: ref.weight,
        isVariableApproximation: defaultWght !== null,
      },
      reference: ref,
    },
  ];
}

function buildTargetAdvanceMap(advances: readonly Font.GlyphAdvance[]): Map<number, number> {
  const map = new Map<number, number>();
  for (const entry of advances) {
    if (
      entry.advanceWidth !== null &&
      Number.isFinite(entry.advanceWidth) &&
      entry.advanceWidth > 0
    ) {
      map.set(entry.codepoint, entry.advanceWidth);
    }
  }
  return map;
}

export function validateCustomFonts(fonts: readonly ReferenceFace[]): void {
  if (!Array.isArray(fonts) || fonts.length === 0) {
    throw new Error('Invalid fallback `fonts` option: expected at least one ReferenceFace.');
  }
  for (const face of fonts) {
    if (typeof face !== 'object' || face === null) {
      throw new Error('Invalid ReferenceFace: expected an object.');
    }
    if (typeof face.familyId !== 'string' || face.familyId.trim().length === 0) {
      throw new Error('Invalid ReferenceFace: `familyId` must be a non-empty string.');
    }
    if (typeof face.displayName !== 'string' || face.displayName.trim().length === 0) {
      throw new Error(
        `Invalid ReferenceFace "${face.familyId}": \`displayName\` must be a non-empty string.`,
      );
    }
    if (
      !Array.isArray(face.localNames) ||
      face.localNames.length === 0 ||
      face.localNames.some((name: unknown) => typeof name !== 'string' || name.trim().length === 0)
    ) {
      throw new Error(
        `Invalid ReferenceFace "${face.familyId}": \`localNames\` must be a non-empty array of non-empty strings.`,
      );
    }
    if (typeof face.weight !== 'number' || !Number.isFinite(face.weight) || face.weight <= 0) {
      throw new Error(
        `Invalid ReferenceFace "${face.familyId}": \`weight\` must be a positive finite number.`,
      );
    }
    if (face.style !== 'normal' && face.style !== 'italic') {
      throw new Error(
        `Invalid ReferenceFace "${face.familyId}": \`style\` must be "normal" or "italic".`,
      );
    }
    if (
      typeof face.unitsPerEm !== 'number' ||
      !Number.isFinite(face.unitsPerEm) ||
      face.unitsPerEm <= 0
    ) {
      throw new Error(
        `Invalid ReferenceFace "${face.familyId}": \`unitsPerEm\` must be a positive finite number.`,
      );
    }
    if (!Array.isArray(face.groups) || face.groups.length === 0) {
      throw new Error(
        `Invalid ReferenceFace "${face.familyId}": \`groups\` must be a non-empty array.`,
      );
    }
    const seenGroups = new Set<string>();
    for (const g of face.groups) {
      if (g !== 'latin' && g !== 'ko' && g !== 'ja') {
        throw new Error(
          `Invalid ReferenceFace "${face.familyId}": unknown script group "${String(g)}".`,
        );
      }
      if (seenGroups.has(g)) {
        throw new Error(`Invalid ReferenceFace "${face.familyId}": duplicate script group "${g}".`);
      }
      seenGroups.add(g);
    }
    if (!Array.isArray(face.advances) || face.advances.length !== CALIBRATION_CODEPOINTS.length) {
      throw new Error(
        `Invalid ReferenceFace "${face.familyId}": expected ${CALIBRATION_CODEPOINTS.length} advances matching calibration sample revision ${SAMPLE_REVISION}.`,
      );
    }
  }
}

function groupCustomFaces(
  fonts: readonly ReferenceFace[],
): readonly { readonly familyId: string; readonly faces: readonly ReferenceFace[] }[] {
  const order: string[] = [];
  const byFamily = new Map<string, ReferenceFace[]>();
  for (const face of fonts) {
    let list = byFamily.get(face.familyId);
    if (list === undefined) {
      list = [];
      byFamily.set(face.familyId, list);
      order.push(face.familyId);
    }
    list.push(face);
  }
  return order.map((familyId) => ({
    familyId,
    faces: byFamily.get(familyId) as ReferenceFace[],
  }));
}

/**
 * Pure fallback metric override calculator. Accepts serialized `Measurements` so callers can
 * compute fallback descriptors without reopening a WASM `Font.Session`.
 */
export function calculate(measurements: Measurements, options: CalculateOptions): Result {
  if (measurements.sampleRevision !== SAMPLE_REVISION) {
    throw new Error(
      `Incompatible Measurements sample revision "${measurements.sampleRevision}": expected "${SAMPLE_REVISION}".`,
    );
  }
  const { metrics } = measurements;
  if (!Number.isFinite(metrics.unitsPerEm) || metrics.unitsPerEm <= 0) {
    throw new Error(
      `Invalid font metrics for "${options.family}": unitsPerEm must be a positive finite number.`,
    );
  }
  if (
    !Number.isFinite(metrics.ascent) ||
    !Number.isFinite(metrics.descent) ||
    !Number.isFinite(metrics.lineGap)
  ) {
    throw new Error(
      `Invalid font metrics for "${options.family}": ascent, descent, and lineGap must be finite numbers.`,
    );
  }

  const normalizedSelection = normalizeSelection(options.preset);
  if (options.fonts !== undefined) {
    validateCustomFonts(options.fonts);
  }

  let detection: Detection | null = null;
  let activePresets: readonly Preset[];
  const topDiagnostics: string[] = [];

  if (normalizedSelection === 'auto') {
    if (options.mappedCodepoints === undefined) {
      throw new Error(
        `Fallback auto-detection for "${options.family}" requires \`mappedCodepoints\`.`,
      );
    }
    detection = detect(measurements, {
      mappedCodepoints: options.mappedCodepoints,
      ...(options.codepoints !== undefined ? { codepoints: options.codepoints } : {}),
      ...(options.unicodeRange !== undefined ? { unicodeRange: options.unicodeRange } : {}),
    });
    if (detection.kind === 'skipped') {
      topDiagnostics.push(
        `Skipped automatic fallback for "${options.family}" (${detection.reason}).`,
      );
      return {
        presets: [],
        detection,
        fallbackFamilies: [],
        adjustments: [],
        diagnostics: topDiagnostics,
      };
    }
    activePresets = detection.presets;
  } else {
    activePresets = normalizedSelection;
  }

  // Allowed script groups for the active preset(s): CJK presets always include 'latin' too.
  const activeGroups = new Set<ScriptGroup>();
  for (const preset of activePresets) {
    activeGroups.add(preset);
    if (preset === 'ko' || preset === 'ja') {
      activeGroups.add('latin');
    }
  }

  const faceRangeIntervals =
    options.unicodeRange !== undefined ? RangeIntervals.parse(options.unicodeRange) : null;
  if (faceRangeIntervals !== null && faceRangeIntervals.length === 0) {
    return {
      presets: activePresets,
      detection,
      fallbackFamilies: [],
      adjustments: [],
      diagnostics: topDiagnostics,
    };
  }

  const candidateGroups: readonly {
    readonly familyId: string;
    readonly faces: readonly ReferenceFace[];
  }[] =
    options.fonts !== undefined
      ? groupCustomFaces(options.fonts)
      : expandPresetCandidates(activePresets).map((familyId) => ({
          familyId,
          faces: getBuiltinFacesForFamily(familyId),
        }));

  const targetAdvances = buildTargetAdvanceMap(measurements.advances);
  const weightSpec = parseWeightSpec(options.weight);
  const { cssStyle, referenceStyle } = resolveTargetStyle(options.style);
  const wghtAxis = measurements.axes.find((axis) => axis.tag === 'wght');
  const defaultWght = wghtAxis !== undefined ? wghtAxis.defaultValue : null;

  if (metrics.lineGap < 0) {
    topDiagnostics.push(
      `Font "${options.family}" reports negative lineGap (${metrics.lineGap}); clamped line-gap-override to 0%.`,
    );
  }
  if (wghtAxis !== undefined && weightSpec.kind === 'range') {
    topDiagnostics.push(
      `Variable font "${options.family}" calibrated from default wght instance (${wghtAxis.defaultValue}); non-default weights are approximate.`,
    );
  }

  const adjustments: Adjustment[] = [];
  const fallbackFamilies: string[] = [];
  const seenFallbackFamilies = new Set<string>();

  for (const group of candidateGroups) {
    const slots = resolveWeightSlots(weightSpec, group.faces, referenceStyle, defaultWght);
    for (const { slot, reference } of slots) {
      const generatedFamily = familyName(options.family, reference);
      for (const scriptGroup of reference.groups) {
        if (!activeGroups.has(scriptGroup)) {
          continue;
        }
        const groupIntervals = COVERAGE_INTERVALS[scriptGroup];
        const effectiveIntervals =
          faceRangeIntervals !== null
            ? RangeIntervals.intersect(groupIntervals, faceRangeIntervals)
            : groupIntervals;
        if (effectiveIntervals.length === 0) {
          continue;
        }

        const samples = CALIBRATION_SAMPLES[scriptGroup];
        let eligibleSamples = 0;
        let totalWeight = 0;
        let matchedWeight = 0;
        let matchedSamples = 0;
        let targetWeightedEm = 0;
        let fallbackWeightedEm = 0;

        for (const sample of samples) {
          if (
            faceRangeIntervals !== null &&
            !RangeIntervals.contains(faceRangeIntervals, sample.codepoint)
          ) {
            continue;
          }
          eligibleSamples += 1;
          totalWeight += sample.weight;
          const targetAdv = targetAdvances.get(sample.codepoint);
          const idx = CALIBRATION_INDEX.get(sample.codepoint);
          const refAdv = idx !== undefined ? (reference.advances[idx] ?? null) : null;
          if (
            targetAdv === undefined ||
            refAdv === null ||
            !Number.isFinite(refAdv) ||
            refAdv <= 0
          ) {
            continue;
          }
          matchedSamples += 1;
          matchedWeight += sample.weight;
          targetWeightedEm += sample.weight * (targetAdv / metrics.unitsPerEm);
          fallbackWeightedEm += sample.weight * (refAdv / reference.unitsPerEm);
        }

        const adjDiagnostics: string[] = [];
        const weightRatio = totalWeight > 0 ? matchedWeight / totalWeight : 0;
        const sufficient =
          matchedSamples >= MIN_CALIBRATION_MATCHED_GLYPHS &&
          weightRatio >= MIN_CALIBRATION_WEIGHT_RATIO &&
          targetWeightedEm > 0 &&
          fallbackWeightedEm > 0;

        let scale = 1;
        let widthCalibrated = false;
        if (sufficient) {
          scale = targetWeightedEm / fallbackWeightedEm;
          widthCalibrated = true;
        } else {
          adjDiagnostics.push(
            `Insufficient ${scriptGroup} calibration overlap for "${generatedFamily}" (${matchedSamples}/${eligibleSamples} glyphs, ${(weightRatio * 100).toFixed(1)}% weight); using size-adjust: 100% with vertical overrides.`,
          );
        }

        if (!Number.isFinite(scale) || scale <= 0) {
          throw new Error(
            `Invalid computed size-adjust scale (${scale}) for "${generatedFamily}" (${scriptGroup}).`,
          );
        }

        const sizeAdjust = 100 * scale;
        const ascentOverride = (100 * Math.max(0, metrics.ascent)) / (metrics.unitsPerEm * scale);
        const descentOverride = (100 * Math.abs(metrics.descent)) / (metrics.unitsPerEm * scale);
        const lineGapOverride = (100 * Math.max(0, metrics.lineGap)) / (metrics.unitsPerEm * scale);

        if (slot.isVariableApproximation) {
          adjDiagnostics.push(
            `Weight ${slot.cssWeight} uses default variation instance metrics (wght=${defaultWght}).`,
          );
        }

        if (!seenFallbackFamilies.has(generatedFamily)) {
          seenFallbackFamilies.add(generatedFamily);
          fallbackFamilies.push(generatedFamily);
        }

        adjustments.push({
          familyId: reference.familyId,
          fallbackFamily: generatedFamily,
          localNames: reference.localNames,
          weight: slot.cssWeight,
          style: cssStyle,
          scriptGroup,
          unicodeRange: RangeIntervals.format(effectiveIntervals),
          sizeAdjust,
          ascentOverride,
          descentOverride,
          lineGapOverride,
          matchedSamples,
          totalSamples: eligibleSamples,
          widthCalibrated,
          diagnostics: adjDiagnostics,
        });
      }
    }
  }

  return {
    presets: activePresets,
    detection,
    fallbackFamilies,
    adjustments,
    diagnostics: topDiagnostics,
  };
}

/**
 * Convenience helper that measures an open `Font.Session` and calculates fallback metric overrides.
 */
export function compute(session: Font.Session, options: ComputeOptions): Result {
  const measurements = measure(session);
  const needsCoverage = options.preset === undefined || options.preset === 'auto';
  const mappedCodepoints =
    options.mappedCodepoints ?? (needsCoverage ? session.mappedCodepoints() : undefined);
  return calculate(measurements, {
    ...options,
    ...(mappedCodepoints !== undefined ? { mappedCodepoints } : {}),
  });
}
