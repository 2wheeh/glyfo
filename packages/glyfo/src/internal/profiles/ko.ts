import type * as Chunking from '../../core/Chunking.ts';
import { KO_KS_RANKED_CHARS } from './ko-data.ts';

const KO_KS_RANKED_CODEPOINTS: readonly number[] = Array.from(
  KO_KS_RANKED_CHARS,
  (ch) => ch.codePointAt(0) as number,
);

export const KO_PROFILE: Chunking.Profile = {
  id: 'ko',
  version: '1',
  tiers: [
    {
      id: 'latin-basic',
      kind: 'group',
      ranges: ['U+0020-007E', 'U+00A0'],
      atomic: true,
    },
    {
      id: 'hangul-conjoining-jamo',
      kind: 'group',
      ranges: ['U+1100-11FF', 'U+A960-A97F', 'U+D7B0-D7FF'],
      atomic: true,
    },
    {
      id: 'ko-aux',
      kind: 'group',
      ranges: ['U+3131-3163', 'U+20A9', 'U+3000-303F', 'U+2000-206F', 'U+FF00-FFEF'],
    },
    {
      id: 'latin-ext',
      kind: 'group',
      ranges: ['U+00A1-00FF', 'U+0100-024F'],
    },
    {
      id: 'ko-ks',
      kind: 'ranked',
      codepoints: KO_KS_RANKED_CODEPOINTS,
      sizes: [300, 450, 450, 575, 575],
    },
    {
      id: 'ko-hangul-tail',
      kind: 'ranges',
      ranges: 'U+AC00-D7A3',
      size: 735,
    },
  ],
  fallbackSize: 1024,
};
