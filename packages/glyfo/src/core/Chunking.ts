import { KO_PROFILE } from '../internal/profiles/ko.ts';
import { UNICODE_PROFILE } from '../internal/profiles/unicode.ts';
import * as RangeIntervals from '../internal/RangeIntervals.ts';
import * as Scalar from '../internal/Scalar.ts';
import type * as UnicodeRange from './UnicodeRange.ts';

export type BuiltinProfile = 'unicode' | 'ko';

export type ProfileInput = BuiltinProfile | Profile;

export type ChunkRole = 'critical' | 'lazy';

export type Tier =
  | {
      readonly id?: string;
      readonly kind: 'group';
      readonly ranges: UnicodeRange.Input;
      readonly atomic?: boolean;
    }
  | {
      readonly id?: string;
      readonly kind: 'ranked';
      readonly codepoints: readonly number[];
      readonly sizes: readonly number[];
    }
  | {
      readonly id?: string;
      readonly kind: 'ranges';
      readonly ranges: UnicodeRange.Input;
      readonly size: number;
    };

export interface Profile {
  readonly id: string;
  readonly version: string;
  readonly tiers: readonly Tier[];
  readonly fallbackSize: number;
}

export interface Chunk {
  readonly id: string;
  readonly role: ChunkRole;
  readonly binaryCodepoints: readonly number[];
  readonly cssCodepoints: readonly number[];
}

export interface Plan {
  readonly profileId: string;
  readonly profileVersion: string;
  readonly chunks: readonly Chunk[];
  readonly criticalConsumedAll: boolean;
}

const BUILTIN_PROFILES: Readonly<Record<BuiltinProfile, Profile>> = {
  unicode: UNICODE_PROFILE,
  ko: KO_PROFILE,
};

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`Invalid chunking ${label}: ${value} (expected positive integer).`);
  }
}

function validateProfile(profile: Profile): void {
  if (typeof profile !== 'object' || profile === null) {
    throw new Error(
      'Invalid chunking profile: expected a built-in profile name or profile object.',
    );
  }
  if (typeof profile.id !== 'string' || profile.id.trim().length === 0) {
    throw new Error('Invalid chunking profile: `id` must be a non-empty string.');
  }
  if (typeof profile.version !== 'string' || profile.version.trim().length === 0) {
    throw new Error(
      `Invalid chunking profile "${profile.id}": \`version\` must be a non-empty string.`,
    );
  }
  if (!Array.isArray(profile.tiers)) {
    throw new Error(`Invalid chunking profile "${profile.id}": \`tiers\` must be an array.`);
  }
  assertPositiveInt(profile.fallbackSize, `profile "${profile.id}" fallbackSize`);

  for (let i = 0; i < profile.tiers.length; i += 1) {
    const tier = profile.tiers[i] as Tier;
    const label = tier.id ?? `tier[${i}]`;
    if (tier.kind === 'group') {
      RangeIntervals.parse(tier.ranges);
    } else if (tier.kind === 'ranges') {
      RangeIntervals.parse(tier.ranges);
      assertPositiveInt(tier.size, `profile "${profile.id}" ${label}.size`);
    } else if (tier.kind === 'ranked') {
      if (!Array.isArray(tier.sizes) || tier.sizes.length === 0) {
        throw new Error(
          `Invalid chunking profile "${profile.id}": ${label}.sizes must be a non-empty array.`,
        );
      }
      if (!Array.isArray(tier.codepoints)) {
        throw new Error(
          `Invalid chunking profile "${profile.id}": ${label}.codepoints must be an array.`,
        );
      }
      for (const size of tier.sizes) {
        assertPositiveInt(size, `profile "${profile.id}" ${label}.sizes`);
      }
      const seen = new Set<number>();
      for (const cp of tier.codepoints) {
        Scalar.assertScalar(cp);
        if (seen.has(cp)) {
          throw new Error(
            `Invalid chunking profile "${profile.id}": duplicate codepoint U+${cp.toString(16).toUpperCase()} in ${label}.codepoints.`,
          );
        }
        seen.add(cp);
      }
    } else {
      throw new Error(`Invalid chunking profile "${profile.id}": unknown tier kind.`);
    }
  }
}

export function resolveProfile(profile: ProfileInput): Profile {
  if (typeof profile === 'string') {
    if (!Object.hasOwn(BUILTIN_PROFILES, profile)) {
      throw new Error(
        `Unknown built-in chunking profile: "${String(profile)}" (expected "unicode" or "ko").`,
      );
    }
    return BUILTIN_PROFILES[profile];
  }
  validateProfile(profile);
  return profile;
}

interface StablePartitionEntry {
  readonly id: string;
  readonly codepoints: readonly number[];
}

function sliceFixed(
  codepoints: readonly number[],
  chunkSize: number,
  baseId: string,
  out: StablePartitionEntry[],
): void {
  let part = 0;
  for (let i = 0; i < codepoints.length; i += chunkSize) {
    out.push({
      id: `${baseId}-${part}`,
      codepoints: codepoints.slice(i, i + chunkSize),
    });
    part += 1;
  }
}

/**
 * Plans deterministic font chunks for `mappedCodepoints`.
 *
 * - Tiers are evaluated in order with first-tier ownership for overlapping ranges.
 * - Ranked tiers preserve frequency order across the eligible mapped subset, slicing with
 *   `sizes` and repeating the final size once exhausted.
 * - When `criticalCodepoints` is omitted, empty, or disjoint from eligible mapped coverage,
 *   only fixed `lazy` chunks are returned.
 * - Otherwise, atomic `group` tiers promote their entire unclaimed eligible group into
 *   `critical` when any member intersects `criticalCodepoints`, lazy chunks keep stable
 *   `binaryCodepoints` (`P[i]`) with disjoint `cssCodepoints` (`P[i] - C`), and a trailing
 *   `critical` chunk owns `C`.
 * - Variation selectors are excluded from CSS chunk partitions so they are preserved only
 *   alongside their owning base codepoints in binary subset requests.
 */
export function plan(options: plan.Options): Plan {
  const profile = resolveProfile(options.profile);

  const faceIntervals =
    options.faceUnicodeRange !== undefined ? RangeIntervals.parse(options.faceUnicodeRange) : null;

  const eligibleSet = new Set<number>();
  for (const cp of options.mappedCodepoints) {
    const scalar = Scalar.assertScalar(cp);
    if (Scalar.isVariationSelector(scalar)) {
      continue;
    }
    if (faceIntervals === null || RangeIntervals.contains(faceIntervals, scalar)) {
      eligibleSet.add(scalar);
    }
  }

  if (eligibleSet.size === 0) {
    return {
      profileId: profile.id,
      profileVersion: profile.version,
      chunks: [],
      criticalConsumedAll: false,
    };
  }

  const eligibleSorted = Array.from(eligibleSet).sort((a, b) => a - b);
  const remaining = new Set<number>(eligibleSorted);
  const stableChunks: StablePartitionEntry[] = [];
  const atomicGroups: (readonly number[])[] = [];

  for (let tierIdx = 0; tierIdx < profile.tiers.length; tierIdx += 1) {
    const tier = profile.tiers[tierIdx] as Tier;
    const baseId = tier.id ?? `tier-${tierIdx}`;

    if (tier.kind === 'group') {
      const intervals = RangeIntervals.parse(tier.ranges);
      const matched: number[] = [];
      for (const cp of remaining) {
        if (RangeIntervals.contains(intervals, cp)) {
          matched.push(cp);
        }
      }
      if (matched.length > 0) {
        for (const cp of matched) {
          remaining.delete(cp);
        }
        stableChunks.push({ id: baseId, codepoints: matched });
        if (tier.atomic === true) {
          atomicGroups.push(matched);
        }
      }
    } else if (tier.kind === 'ranked') {
      const matchedRanked: number[] = [];
      for (const cp of tier.codepoints) {
        if (remaining.has(cp)) {
          matchedRanked.push(cp);
          remaining.delete(cp);
        }
      }
      if (matchedRanked.length > 0) {
        let cursor = 0;
        let part = 0;
        while (cursor < matchedRanked.length) {
          const size =
            tier.sizes[Math.min(part, tier.sizes.length - 1)] ??
            (tier.sizes[tier.sizes.length - 1] as number);
          const slice = matchedRanked.slice(cursor, cursor + size).sort((a, b) => a - b);
          stableChunks.push({ id: `${baseId}-${part}`, codepoints: slice });
          cursor += size;
          part += 1;
        }
      }
    } else {
      const intervals = RangeIntervals.parse(tier.ranges);
      const matched: number[] = [];
      for (const cp of remaining) {
        if (RangeIntervals.contains(intervals, cp)) {
          matched.push(cp);
        }
      }
      if (matched.length > 0) {
        for (const cp of matched) {
          remaining.delete(cp);
        }
        sliceFixed(matched, tier.size, baseId, stableChunks);
      }
    }
  }

  if (remaining.size > 0) {
    sliceFixed(Array.from(remaining), profile.fallbackSize, 'fallback', stableChunks);
  }

  const criticalSet = new Set<number>();
  if (options.criticalCodepoints !== undefined) {
    for (const cp of options.criticalCodepoints) {
      const scalar = Scalar.assertScalar(cp);
      if (eligibleSet.has(scalar)) {
        criticalSet.add(scalar);
      }
    }
  }

  if (criticalSet.size === 0) {
    return {
      profileId: profile.id,
      profileVersion: profile.version,
      chunks: stableChunks.map((entry) => ({
        id: entry.id,
        role: 'lazy',
        binaryCodepoints: entry.codepoints,
        cssCodepoints: entry.codepoints,
      })),
      criticalConsumedAll: false,
    };
  }

  // Promote any atomic shaping group whose mapped, face-eligible members intersect critical.
  for (const group of atomicGroups) {
    if (group.some((cp) => criticalSet.has(cp))) {
      for (const cp of group) {
        criticalSet.add(cp);
      }
    }
  }

  const chunks: Chunk[] = [];
  for (const entry of stableChunks) {
    const cssCodepoints = entry.codepoints.filter((cp) => !criticalSet.has(cp));
    if (cssCodepoints.length === 0) {
      continue;
    }
    chunks.push({
      id: entry.id,
      role: 'lazy',
      binaryCodepoints: entry.codepoints,
      cssCodepoints,
    });
  }

  const criticalSorted = Array.from(criticalSet).sort((a, b) => a - b);
  chunks.push({
    id: 'critical',
    role: 'critical',
    binaryCodepoints: criticalSorted,
    cssCodepoints: criticalSorted,
  });

  return {
    profileId: profile.id,
    profileVersion: profile.version,
    chunks,
    criticalConsumedAll: criticalSorted.length === eligibleSet.size,
  };
}

export declare namespace plan {
  export interface Options {
    readonly mappedCodepoints: Iterable<number>;
    readonly profile: ProfileInput;
    readonly criticalCodepoints?: Iterable<number>;
    readonly faceUnicodeRange?: UnicodeRange.Input;
  }
}
