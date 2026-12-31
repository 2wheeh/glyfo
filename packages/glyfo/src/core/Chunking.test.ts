import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vite-plus/test';

import {
  KO_KS_RANKED_CHARS,
  KO_KS_RANKED_SHA256,
  KO_KS_SYLLABLE_COUNT,
} from '../internal/profiles/ko-data.ts';
import * as Chunking from './Chunking.ts';
import * as UnicodeRange from './UnicodeRange.ts';

function buildFullKoreanMapped(): number[] {
  return Array.from(
    new Set(
      UnicodeRange.parse([
        UnicodeRange.latin,
        UnicodeRange.hangul,
        'U+1100-1112',
        'U+20A9',
        'U+3000-301F',
        'U+4E00-4E1F',
      ]),
    ),
  ).sort((a, b) => a - b);
}

describe('Chunking', () => {
  it('validates the Korean KS X 1001 frequency table and fixed ko partitioning', () => {
    const chars = Array.from(KO_KS_RANKED_CHARS);
    expect(chars).toHaveLength(KO_KS_SYLLABLE_COUNT);
    expect(createHash('sha256').update(KO_KS_RANKED_CHARS).digest('hex')).toBe(KO_KS_RANKED_SHA256);

    const mapped = buildFullKoreanMapped();
    const plan = Chunking.plan({ mappedCodepoints: mapped, profile: 'ko' });

    expect(plan.profileId).toBe('ko');
    expect(plan.profileVersion).toBe('2');
    expect(plan.criticalConsumedAll).toBe(false);
    expect(
      plan.chunks.filter((c) => c.id.startsWith('ko-ks-')).map((c) => c.binaryCodepoints.length),
    ).toEqual([300, 450, 450, 575, 575]);

    const tailChunks = plan.chunks.filter((c) => c.id.startsWith('ko-hangul-tail-'));
    expect(tailChunks).toHaveLength(12);
    expect(tailChunks.map((c) => c.binaryCodepoints.length)).toEqual([
      736, 736, 736, 736, 736, 736, 736, 736, 736, 736, 736, 726,
    ]);
    expect(tailChunks.reduce((sum, c) => sum + c.binaryCodepoints.length, 0)).toBe(8822);

    const seen = new Set<number>();
    for (const chunk of plan.chunks) {
      expect(chunk.role).toBe('lazy');
      expect(chunk.cssCodepoints).toEqual(chunk.binaryCodepoints);
      for (const cp of chunk.cssCodepoints) {
        expect(seen.has(cp)).toBe(false);
        seen.add(cp);
      }
    }
    expect(Array.from(seen).sort((a, b) => a - b)).toEqual(mapped);
  });

  it('keeps lazy binaries invariant across copy edits with disjoint CSS and atomic promotion', () => {
    const mapped = buildFullKoreanMapped();
    const buildCopy = (text: string) =>
      Chunking.plan({
        mappedCodepoints: mapped,
        profile: 'ko',
        criticalCodepoints: Array.from(text, (ch) => ch.codePointAt(0) as number),
      });

    const planA = buildCopy('Hello 안녕하세요');
    const planB = buildCopy('Hello 글리포 반갑습니다');

    for (const plan of [planA, planB]) {
      expect(plan.chunks.at(-1)?.role).toBe('critical');
      const cssOwner = new Set<number>();
      for (const chunk of plan.chunks) {
        const binarySet = new Set(chunk.binaryCodepoints);
        for (const cp of chunk.cssCodepoints) {
          expect(binarySet.has(cp)).toBe(true);
          expect(cssOwner.has(cp)).toBe(false);
          cssOwner.add(cp);
        }
      }
      expect(Array.from(cssOwner).sort((a, b) => a - b)).toEqual(mapped);
    }

    // Atomic Basic Latin + NBSP promoted; Latin-1 Supplement and Conjoining Jamo not promoted.
    const critA = new Set(planA.chunks.at(-1)?.binaryCodepoints ?? []);
    expect([critA.has(0x0020), critA.has(0x007e), critA.has(0x00a0)]).toEqual([true, true, true]);
    expect([critA.has(0x00c0), critA.has(0x1100)]).toEqual([false, false]);
    expect(planA.chunks.some((c) => c.id === 'latin-basic')).toBe(false);

    const lazyOf = (p: Chunking.Plan) =>
      p.chunks.filter((c) => c.role === 'lazy').map((c) => [c.id, c.binaryCodepoints]);
    expect(lazyOf(planB)).toEqual(lazyOf(planA));
  });

  it('respects faceUnicodeRange ceiling, handles empty/disjoint/full critical, and custom profiles', () => {
    const mapped = buildFullKoreanMapped();

    const narrowed = Chunking.plan({
      mappedCodepoints: mapped,
      profile: 'ko',
      faceUnicodeRange: 'U+0041-0043, U+AC00-AC02',
      criticalCodepoints: [0x0041],
    });
    expect(narrowed.chunks.find((c) => c.role === 'critical')?.binaryCodepoints).toEqual([
      0x0041, 0x0042, 0x0043,
    ]);
    expect(narrowed.criticalConsumedAll).toBe(false);

    // Omitted, empty, or disjoint criticalCodepoints emit lazy chunks only.
    for (const criticalCodepoints of [undefined, [], [0x4e00]]) {
      const lazyOnly = Chunking.plan({
        mappedCodepoints: [0x0041, 0x0042, 0xac00],
        profile: 'unicode',
        ...(criticalCodepoints !== undefined ? { criticalCodepoints } : {}),
      });
      expect(lazyOnly.chunks.every((c) => c.role === 'lazy')).toBe(true);
      expect(lazyOnly.criticalConsumedAll).toBe(false);
    }

    const consumedAll = Chunking.plan({
      mappedCodepoints: [0x0041, 0x0042],
      profile: 'ko',
      criticalCodepoints: [0x0041],
    });
    expect(consumedAll.chunks).toHaveLength(1);
    expect(consumedAll.chunks[0]?.role).toBe('critical');
    expect(consumedAll.criticalConsumedAll).toBe(true);

    const customJa: Chunking.Profile = {
      id: 'ja-custom',
      version: '1',
      tiers: [
        { id: 'kana', kind: 'group', ranges: 'U+3041-3096' },
        { id: 'kanji-top', kind: 'ranked', codepoints: [0x65e5, 0x672c, 0x8a9e], sizes: [2] },
      ],
      fallbackSize: 4,
    };
    const jaPlan = Chunking.plan({
      mappedCodepoints: [0x0041, 0x3042, 0x3044, 0x65e5, 0x672c, 0x8a9e, 0x4e00],
      profile: customJa,
    });
    expect(jaPlan.chunks.map((c) => [c.id, c.binaryCodepoints])).toEqual([
      ['kana', [0x3042, 0x3044]],
      ['kanji-top-0', [0x65e5, 0x672c]],
      ['kanji-top-1', [0x8a9e]],
      ['fallback-0', [0x0041, 0x4e00]],
    ]);
  });

  it('strips variation selectors from CSS and rejects invalid profiles', () => {
    for (const criticalCodepoints of [undefined, [0x0041, 0xfe00]]) {
      const vsPlan = Chunking.plan({
        mappedCodepoints: [0x0041, 0xac00, 0xfe00, 0xe0100],
        profile: 'ko',
        ...(criticalCodepoints !== undefined ? { criticalCodepoints } : {}),
      });
      expect(vsPlan.chunks.flatMap((c) => c.cssCodepoints).sort((a, b) => a - b)).toEqual([
        0x0041, 0xac00,
      ]);
    }

    expect(() => Chunking.resolveProfile('ja' as unknown as Chunking.BuiltinProfile)).toThrow(
      /Unknown built-in chunking profile/,
    );
    expect(() =>
      Chunking.resolveProfile('constructor' as unknown as Chunking.BuiltinProfile),
    ).toThrow(/Unknown built-in chunking profile/);
    expect(() => Chunking.resolveProfile(null as unknown as Chunking.Profile)).toThrow(
      /Invalid chunking profile/,
    );
    expect(() =>
      Chunking.resolveProfile({
        id: 'dup',
        version: '1',
        tiers: [{ kind: 'ranked', codepoints: [0xac00, 0xac00], sizes: [1] }],
        fallbackSize: 10,
      }),
    ).toThrow(/duplicate codepoint/i);
    expect(() =>
      Chunking.resolveProfile({ id: 'bad-size', version: '1', tiers: [], fallbackSize: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      Chunking.resolveProfile({
        id: 'set-sizes',
        version: '1',
        tiers: [
          {
            kind: 'ranked',
            codepoints: [0xac00],
            sizes: new Set([1]) as unknown as readonly number[],
          },
        ],
        fallbackSize: 10,
      }),
    ).toThrow(/must be a non-empty array/);
  });
});
