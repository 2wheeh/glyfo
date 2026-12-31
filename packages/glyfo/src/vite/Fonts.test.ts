import { describe, expect, it } from 'vite-plus/test';

import * as UnicodeRange from '../core/UnicodeRange.ts';
import * as Fonts from './Fonts.ts';
import type { glyfo } from './index.ts';

describe('Fonts.resolve', () => {
  it('returns an empty array for empty font configs', () => {
    expect(Fonts.resolve([])).toEqual([]);
    expect(Fonts.resolveEntries([])).toEqual({ faces: [], groups: [] });
  });

  it('preserves flat FontFace entries with exact optional properties', () => {
    const flat: readonly glyfo.FontFace[] = [
      {
        family: 'Minimal',
        src: 'fonts/minimal.woff2',
      },
      {
        family: 'Full',
        src: 'fonts/full.woff2',
        weight: '100 900',
        style: 'italic',
        display: 'optional',
        unicodeRange: [UnicodeRange.latin, 'U+2000-206F'],
        preserveAllFeatures: true,
        extraFeatures: ['ss02', 'tnum'],
        preload: true,
        tags: ['latin'],
        split: { profile: 'ko', critical: false },
        fallback: { preset: 'ko', variable: '--font-full' },
      },
    ];

    const resolved = Fonts.resolve(flat);
    expect(resolved).toEqual(flat);
    expect(Object.keys(resolved[0] as glyfo.FontFace).sort()).toEqual(['family', 'src']);
  });

  it('expands family-grouped entries and applies per-face overrides over group defaults', () => {
    const entries: readonly glyfo.FontEntry[] = [
      {
        family: 'Poppins',
        display: 'swap',
        style: 'normal',
        weight: 400,
        unicodeRange: [UnicodeRange.latin, 'U+2000-206F'],
        preserveAllFeatures: true,
        extraFeatures: ['ss02'],
        preload: true,
        tags: ['latin'],
        split: 'ko',
        fallback: 'ko',
        faces: [
          { src: 'fonts/poppins-400.woff2' },
          {
            src: 'fonts/poppins-500.woff2',
            weight: 500,
            style: 'italic',
            display: 'fallback',
            unicodeRange: UnicodeRange.ascii,
            preserveAllFeatures: false,
            extraFeatures: ['tnum'],
            preload: false,
            tags: ['ascii'],
            split: false,
            fallback: false,
          },
          {
            src: 'fonts/poppins-600.woff2',
            weight: 600,
            unicodeRange: [],
            extraFeatures: [],
            tags: [],
            split: { profile: 'unicode', critical: false },
            fallback: { preset: 'latin', variable: '--font-poppins' },
          },
        ],
      },
    ];

    const { faces, groups } = Fonts.resolveEntries(entries);
    expect(groups).toEqual([
      {
        family: 'Poppins',
        defaults: {
          display: 'swap',
          style: 'normal',
          weight: 400,
          unicodeRange: [UnicodeRange.latin, 'U+2000-206F'],
          preserveAllFeatures: true,
          extraFeatures: ['ss02'],
          preload: true,
          tags: ['latin'],
          split: 'ko',
          fallback: 'ko',
        },
      },
    ]);
    expect(faces).toEqual([
      {
        family: 'Poppins',
        src: 'fonts/poppins-400.woff2',
        display: 'swap',
        style: 'normal',
        weight: 400,
        unicodeRange: [UnicodeRange.latin, 'U+2000-206F'],
        preserveAllFeatures: true,
        extraFeatures: ['ss02'],
        preload: true,
        tags: ['latin'],
        split: 'ko',
        fallback: 'ko',
      },
      {
        family: 'Poppins',
        src: 'fonts/poppins-500.woff2',
        display: 'fallback',
        style: 'italic',
        weight: 500,
        unicodeRange: UnicodeRange.ascii,
        preserveAllFeatures: false,
        extraFeatures: ['tnum'],
        preload: false,
        tags: ['ascii'],
        split: false,
        fallback: false,
      },
      {
        family: 'Poppins',
        src: 'fonts/poppins-600.woff2',
        display: 'swap',
        style: 'normal',
        weight: 600,
        unicodeRange: [],
        preserveAllFeatures: true,
        extraFeatures: [],
        preload: true,
        tags: [],
        split: { profile: 'unicode', critical: false },
        fallback: { preset: 'latin', variable: '--font-poppins' },
      },
    ]);
  });

  it('preserves declaration order across mixed flat entries and multiple family groups', () => {
    const entries: readonly glyfo.FontEntry[] = [
      { family: 'Mono', src: 'fonts/mono.woff2', weight: 400 },
      {
        family: 'Pretendard',
        display: 'swap',
        split: 'ko',
        fallback: 'ko',
        faces: [
          { src: 'fonts/pretendard-400.woff2', weight: 400, preload: true },
          { src: 'fonts/pretendard-700.woff2', weight: 700 },
        ],
      },
      {
        family: 'Pretendard',
        display: 'swap',
        style: 'italic',
        split: 'ko',
        faces: [{ src: 'fonts/pretendard-400-italic.woff2', weight: 400 }],
      },
      { family: 'Display', src: 'fonts/display.woff2', weight: 800, preload: true },
    ];

    expect(Fonts.resolve(entries)).toEqual([
      { family: 'Mono', src: 'fonts/mono.woff2', weight: 400 },
      {
        family: 'Pretendard',
        src: 'fonts/pretendard-400.woff2',
        weight: 400,
        display: 'swap',
        split: 'ko',
        fallback: 'ko',
        preload: true,
      },
      {
        family: 'Pretendard',
        src: 'fonts/pretendard-700.woff2',
        weight: 700,
        display: 'swap',
        split: 'ko',
        fallback: 'ko',
      },
      {
        family: 'Pretendard',
        src: 'fonts/pretendard-400-italic.woff2',
        weight: 400,
        style: 'italic',
        display: 'swap',
        split: 'ko',
      },
      { family: 'Display', src: 'fonts/display.woff2', weight: 800, preload: true },
    ]);
  });

  it('rejects invalid entries, ambiguous src+faces, empty groups, and malformed option types', () => {
    const cases: readonly [unknown, RegExp][] = [
      [null, /Invalid fonts option: expected an array/],
      ['not-an-array', /Invalid fonts option: expected an array/],
      [[null], /Invalid font entry at index 0: expected an object/],
      [[[]], /Invalid font entry at index 0: expected an object/],
      [[{ src: 'a.woff2' }], /Invalid font entry at index 0: `family` must be a non-empty string/],
      [
        [{ family: '   ', src: 'a.woff2' }],
        /Invalid font entry at index 0: `family` must be a non-empty string/,
      ],
      [
        [{ family: 'Poppins' }],
        /Invalid font entry for "Poppins" at index 0: expected either `src` \(flat face\) or `faces` \(family group\)/,
      ],
      [
        [{ family: 'Poppins', src: 'a.woff2', faces: [{ src: 'b.woff2' }] }],
        /Invalid font entry for "Poppins" at index 0: specify either `src` \(flat face\) or `faces` \(family group\), not both/,
      ],
      [
        [{ family: 'Poppins', src: '   ' }],
        /Invalid font entry for "Poppins" at index 0: `src` must be a non-empty string/,
      ],
      [
        [{ family: 'Poppins', src: 123 }],
        /Invalid font entry for "Poppins" at index 0: `src` must be a non-empty string/,
      ],
      [
        [{ family: 'Poppins', faces: [] }],
        /Invalid font family "Poppins" at index 0: `faces` must be a non-empty array/,
      ],
      [
        [{ family: 'Poppins', faces: 'not-array' }],
        /Invalid font family "Poppins" at index 0: `faces` must be a non-empty array/,
      ],
      [
        [{ family: 'Poppins', faces: [null] }],
        /Invalid face at index 0 in font family "Poppins": expected an object/,
      ],
      [
        [{ family: 'Poppins', faces: [{ src: 'a.woff2', family: 'Other' }] }],
        /Invalid face at index 0 in font family "Poppins": nested faces must not specify `family`/,
      ],
      [
        [{ family: 'Poppins', faces: [{ src: 'a.woff2', family: 'Poppins' }] }],
        /Invalid face at index 0 in font family "Poppins": nested faces must not specify `family`/,
      ],
      [
        [{ family: 'Poppins', faces: [{ src: 'a.woff2', faces: [] }] }],
        /Invalid face at index 0 in font family "Poppins": nested `faces` groups are not supported/,
      ],
      [
        [{ family: 'Poppins', faces: [{ weight: 400 }] }],
        /Invalid face at index 0 in font family "Poppins": `src` must be a non-empty string/,
      ],
      [
        [{ family: 'Poppins', faces: [{ src: '' }] }],
        /Invalid face at index 0 in font family "Poppins": `src` must be a non-empty string/,
      ],
      // Malformed shared option types on flat entries
      [
        [{ family: 'Poppins', src: 'a.woff2', preload: 'false' }],
        /Invalid `preload` option for font "Poppins" at index 0: expected a boolean, received string/,
      ],
      [
        [{ family: 'Poppins', src: 'a.woff2', preserveAllFeatures: 'false' }],
        /Invalid `preserveAllFeatures` option for font "Poppins" at index 0: expected a boolean, received string/,
      ],
      [
        [{ family: 'Poppins', src: 'a.woff2', tags: 'latin' }],
        /Invalid `tags` option for font "Poppins" at index 0: expected an array of strings, received string/,
      ],
      [
        [{ family: 'Poppins', src: 'a.woff2', tags: [123] }],
        /Invalid `tags` option for font "Poppins" at index 0: expected all elements to be strings, received number at index 0/,
      ],
      [
        [{ family: 'Poppins', src: 'a.woff2', extraFeatures: 'ss02' }],
        /Invalid `extraFeatures` option for font "Poppins" at index 0: expected an array of strings, received string/,
      ],
      [
        [{ family: 'Poppins', src: 'a.woff2', extraFeatures: ['BAD'] }],
        /Invalid `extraFeatures` option for font "Poppins" at index 0: Invalid OpenType feature tag/,
      ],
      // Malformed shared option types on family group defaults (even when overridden by child)
      [
        [{ family: 'Poppins', preload: 'false', faces: [{ src: 'a.woff2', preload: false }] }],
        /Invalid `preload` option in font family "Poppins" at index 0: expected a boolean, received string/,
      ],
      [
        [{ family: 'Poppins', tags: 'latin', faces: [{ src: 'a.woff2', tags: ['latin'] }] }],
        /Invalid `tags` option in font family "Poppins" at index 0: expected an array of strings, received string/,
      ],
      [
        [
          {
            family: 'Poppins',
            extraFeatures: ['BAD'],
            faces: [{ src: 'a.woff2', extraFeatures: ['ss02'] }],
          },
        ],
        /Invalid `extraFeatures` option in font family "Poppins" at index 0: Invalid OpenType feature tag/,
      ],
      // Malformed shared option types on nested child faces
      [
        [{ family: 'Poppins', faces: [{ src: 'a.woff2', preserveAllFeatures: 'yes' }] }],
        /Invalid `preserveAllFeatures` option for face at index 0 in font family "Poppins": expected a boolean, received string/,
      ],
      [
        [{ family: 'Poppins', faces: [{ src: 'a.woff2', tags: [null] }] }],
        /Invalid `tags` option for face at index 0 in font family "Poppins": expected all elements to be strings, received null at index 0/,
      ],
      [
        [{ family: 'Poppins', faces: [{ src: 'a.woff2', extraFeatures: ['BAD'] }] }],
        /Invalid `extraFeatures` option for face at index 0 in font family "Poppins": Invalid OpenType feature tag/,
      ],
    ];

    for (const [input, pattern] of cases) {
      expect(() => Fonts.resolve(input as readonly glyfo.FontEntry[])).toThrow(pattern);
    }

    expect(() => Fonts.validatePluginOptions({ preload: 'false' as unknown as boolean })).toThrow(
      /Invalid `preload` option in plugin options: expected a boolean, received string/,
    );
    expect(() =>
      Fonts.validatePluginOptions({ preserveAllFeatures: 1 as unknown as boolean }),
    ).toThrow(
      /Invalid `preserveAllFeatures` option in plugin options: expected a boolean, received number/,
    );
    expect(() => Fonts.validatePluginOptions({ extraFeatures: ['BAD'] })).toThrow(
      /Invalid `extraFeatures` option in plugin options: Invalid OpenType feature tag/,
    );
  });

  it('enforces discriminated FontEntry shapes at the TypeScript type level', () => {
    const validFlat: glyfo.FontEntry = { family: 'A', src: 'a.woff2' };
    const validGroup: glyfo.FontEntry = {
      family: 'B',
      display: 'swap',
      faces: [{ src: 'b.woff2', weight: 400 }],
    };

    // @ts-expect-error flat face cannot also specify faces
    const _hybridEntry: glyfo.FontEntry = {
      family: 'C',
      src: 'c.woff2',
      faces: [{ src: 'c2.woff2' }],
    };

    const _nestedFamily: glyfo.FontFamily = {
      family: 'D',
      // @ts-expect-error nested face cannot specify family
      faces: [{ family: 'D', src: 'd.woff2' }],
    };

    // @ts-expect-error entry must specify either src or faces
    const _missingBoth: glyfo.FontEntry = { family: 'E' };

    expect(Fonts.resolve([validFlat, validGroup])).toHaveLength(2);
    expect([_hybridEntry, _nestedFamily, _missingBoth]).toHaveLength(3);
  });
});
