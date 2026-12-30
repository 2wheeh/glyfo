import { BUILTIN_REFERENCE_FACES, type BuiltinReferenceFace } from './generated.ts';

export type Preset = 'ko' | 'ja' | 'latin';

export const VALID_PRESETS: ReadonlySet<string> = new Set<Preset>(['ko', 'ja', 'latin']);

export const PRIMARY_CANDIDATES: Readonly<Record<Preset, readonly string[]>> = {
  ko: ['apple-sd-gothic-neo', 'malgun-gothic'],
  ja: ['hiragino-sans', 'hiragino-kaku-pron', 'yu-gothic', 'meiryo'],
  latin: ['arial', 'helvetica', 'roboto'],
};

export const LATIN_BACKFILL_CANDIDATES: readonly string[] = ['roboto', 'arial'];

const FACES_BY_FAMILY = new Map<string, BuiltinReferenceFace[]>();
const DISPLAY_NAME_BY_FAMILY = new Map<string, string>();

for (const face of BUILTIN_REFERENCE_FACES) {
  let list = FACES_BY_FAMILY.get(face.familyId);
  if (list === undefined) {
    list = [];
    FACES_BY_FAMILY.set(face.familyId, list);
  }
  list.push(face);
  if (!DISPLAY_NAME_BY_FAMILY.has(face.familyId)) {
    DISPLAY_NAME_BY_FAMILY.set(face.familyId, face.displayName);
  }
}

export function getBuiltinFamilyDisplayName(familyId: string): string | undefined {
  return DISPLAY_NAME_BY_FAMILY.get(familyId);
}

export function getBuiltinFacesForFamily(familyId: string): readonly BuiltinReferenceFace[] {
  return FACES_BY_FAMILY.get(familyId) ?? [];
}

/**
 * Expands an ordered preset list into deduplicated reference family IDs, appending the implicit
 * Latin backfill (`Roboto`, `Arial`) at the tail only when `'latin'` is not explicitly included.
 */
export function expandPresetCandidates(presets: readonly Preset[]): readonly string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();

  for (const preset of presets) {
    for (const familyId of PRIMARY_CANDIDATES[preset]) {
      if (!seen.has(familyId)) {
        seen.add(familyId);
        ordered.push(familyId);
      }
    }
  }

  if (!presets.includes('latin')) {
    for (const familyId of LATIN_BACKFILL_CANDIDATES) {
      if (!seen.has(familyId)) {
        seen.add(familyId);
        ordered.push(familyId);
      }
    }
  }

  return ordered;
}
