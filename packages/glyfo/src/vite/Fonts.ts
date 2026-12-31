import * as Policy from '../internal/Policy.ts';
import type { glyfo } from './index.ts';

type ExactKeyMap<T extends object> = { readonly [K in keyof T]-?: true };

const SHARED_OPTION_KEY_MAP: ExactKeyMap<glyfo.FontFaceOptions> = {
  weight: true,
  style: true,
  display: true,
  unicodeRange: true,
  preserveAllFeatures: true,
  extraFeatures: true,
  preload: true,
  tags: true,
  split: true,
  fallback: true,
};

type SharedOptionKey = keyof glyfo.FontFaceOptions;
const SHARED_OPTION_KEYS = Object.keys(SHARED_OPTION_KEY_MAP) as readonly SharedOptionKey[];

export interface ResolvedFontGroup {
  readonly family: string;
  readonly defaults: glyfo.FontFaceOptions;
}

export interface ResolvedFontEntries {
  readonly faces: readonly glyfo.FontFace[];
  readonly groups: readonly ResolvedFontGroup[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function describeValueType(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
}

function validateBooleanOption(value: unknown, optionName: string, context: string): void {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new Error(
      `[glyfo] Invalid \`${optionName}\` option ${context}: expected a boolean, received ${describeValueType(value)}.`,
    );
  }
}

function validateStringArrayOption(value: unknown, optionName: string, context: string): void {
  if (value === undefined) {
    return;
  }
  if (!Array.isArray(value)) {
    throw new Error(
      `[glyfo] Invalid \`${optionName}\` option ${context}: expected an array of strings, received ${describeValueType(value)}.`,
    );
  }
  for (let i = 0; i < value.length; i += 1) {
    if (typeof value[i] !== 'string') {
      throw new Error(
        `[glyfo] Invalid \`${optionName}\` option ${context}: expected all elements to be strings, received ${describeValueType(value[i])} at index ${i}.`,
      );
    }
  }
}

function validateExtraFeaturesOption(value: unknown, context: string): void {
  validateStringArrayOption(value, 'extraFeatures', context);
  if (value === undefined) {
    return;
  }
  try {
    Policy.validateFeatureTags(value as readonly string[]);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[glyfo] Invalid \`extraFeatures\` option ${context}: ${message}`, {
      cause: err,
    });
  }
}

function validateSharedOptionValues(raw: Record<string, unknown>, context: string): void {
  validateBooleanOption(raw['preload'], 'preload', context);
  validateBooleanOption(raw['preserveAllFeatures'], 'preserveAllFeatures', context);
  validateStringArrayOption(raw['tags'], 'tags', context);
  validateExtraFeaturesOption(raw['extraFeatures'], context);
}

export function validatePluginOptions(
  options: Pick<glyfo.Options, 'preload' | 'preserveAllFeatures' | 'extraFeatures'>,
): void {
  validateBooleanOption(options.preload, 'preload', 'in plugin options');
  validateBooleanOption(options.preserveAllFeatures, 'preserveAllFeatures', 'in plugin options');
  validateExtraFeaturesOption(options.extraFeatures, 'in plugin options');
}

function pickSharedOptions(
  primary: glyfo.FontFaceOptions,
  inherited?: glyfo.FontFaceOptions,
): glyfo.FontFaceOptions {
  const result: Record<string, unknown> = {};
  const primaryRecord = primary as Readonly<Record<string, unknown>>;
  const inheritedRecord = inherited as Readonly<Record<string, unknown>> | undefined;

  for (const key of SHARED_OPTION_KEYS) {
    const value = primaryRecord[key] !== undefined ? primaryRecord[key] : inheritedRecord?.[key];
    if (value !== undefined) {
      result[key] = value;
    }
  }

  return result as glyfo.FontFaceOptions;
}

export function resolveEntries(entries: readonly glyfo.FontEntry[]): ResolvedFontEntries {
  if (!Array.isArray(entries)) {
    throw new Error(
      '[glyfo] Invalid fonts option: expected an array of font face or family entries.',
    );
  }

  const faces: glyfo.FontFace[] = [];
  const groups: ResolvedFontGroup[] = [];

  for (let index = 0; index < entries.length; index += 1) {
    const entry: unknown = entries[index];
    if (!isRecord(entry)) {
      throw new Error(`[glyfo] Invalid font entry at index ${index}: expected an object.`);
    }

    const family = entry['family'];
    if (!isNonEmptyString(family)) {
      throw new Error(
        `[glyfo] Invalid font entry at index ${index}: \`family\` must be a non-empty string.`,
      );
    }

    const hasSrc = entry['src'] !== undefined;
    const hasFaces = entry['faces'] !== undefined;

    if (hasSrc && hasFaces) {
      throw new Error(
        `[glyfo] Invalid font entry for "${family}" at index ${index}: specify either \`src\` (flat face) or \`faces\` (family group), not both.`,
      );
    }
    if (!hasSrc && !hasFaces) {
      throw new Error(
        `[glyfo] Invalid font entry for "${family}" at index ${index}: expected either \`src\` (flat face) or \`faces\` (family group).`,
      );
    }

    if (hasSrc) {
      const src = entry['src'];
      if (!isNonEmptyString(src)) {
        throw new Error(
          `[glyfo] Invalid font entry for "${family}" at index ${index}: \`src\` must be a non-empty string.`,
        );
      }
      validateSharedOptionValues(entry, `for font "${family}" at index ${index}`);
      faces.push({
        family,
        src,
        ...pickSharedOptions(entry as unknown as glyfo.FontFaceOptions),
      });
      continue;
    }

    const rawFaces = entry['faces'];
    if (!Array.isArray(rawFaces) || rawFaces.length === 0) {
      throw new Error(
        `[glyfo] Invalid font family "${family}" at index ${index}: \`faces\` must be a non-empty array.`,
      );
    }

    validateSharedOptionValues(entry, `in font family "${family}" at index ${index}`);
    const groupDefaults = pickSharedOptions(entry as unknown as glyfo.FontFaceOptions);
    groups.push({ family, defaults: groupDefaults });

    for (let childIndex = 0; childIndex < rawFaces.length; childIndex += 1) {
      const child: unknown = rawFaces[childIndex];
      if (!isRecord(child)) {
        throw new Error(
          `[glyfo] Invalid face at index ${childIndex} in font family "${family}": expected an object.`,
        );
      }
      if (child['family'] !== undefined) {
        throw new Error(
          `[glyfo] Invalid face at index ${childIndex} in font family "${family}": nested faces must not specify \`family\`.`,
        );
      }
      if (child['faces'] !== undefined) {
        throw new Error(
          `[glyfo] Invalid face at index ${childIndex} in font family "${family}": nested \`faces\` groups are not supported.`,
        );
      }
      const childSrc = child['src'];
      if (!isNonEmptyString(childSrc)) {
        throw new Error(
          `[glyfo] Invalid face at index ${childIndex} in font family "${family}": \`src\` must be a non-empty string.`,
        );
      }
      validateSharedOptionValues(
        child,
        `for face at index ${childIndex} in font family "${family}"`,
      );
      faces.push({
        family,
        src: childSrc,
        ...pickSharedOptions(child as unknown as glyfo.FontFaceOptions, groupDefaults),
      });
    }
  }

  return { faces, groups };
}

export function resolve(entries: readonly glyfo.FontEntry[]): glyfo.FontFace[] {
  return [...resolveEntries(entries).faces];
}
