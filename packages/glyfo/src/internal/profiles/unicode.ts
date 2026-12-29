import type * as Chunking from '../../core/Chunking.ts';

export const UNICODE_PROFILE: Chunking.Profile = {
  id: 'unicode',
  version: '1',
  tiers: [
    {
      id: 'latin-basic',
      kind: 'group',
      ranges: ['U+0020-007E', 'U+00A0'],
      atomic: true,
    },
    {
      id: 'latin-ext',
      kind: 'group',
      ranges: ['U+00A1-00FF', 'U+0100-024F'],
    },
    {
      id: 'hangul-conjoining-jamo',
      kind: 'group',
      ranges: ['U+1100-11FF', 'U+A960-A97F', 'U+D7B0-D7FF'],
      atomic: true,
    },
    {
      id: 'cjk-aux',
      kind: 'ranges',
      ranges: ['U+2000-206F', 'U+3000-318E', 'U+FF00-FFEF'],
      size: 512,
    },
    {
      id: 'hangul',
      kind: 'ranges',
      ranges: 'U+AC00-D7A3',
      size: 768,
    },
  ],
  fallbackSize: 1024,
};
