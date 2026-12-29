import { describe, expect, it } from 'vite-plus/test';

import { GLYFO_VERSION, getVersion } from './index.ts';
import { glyfo } from './vite.ts';

describe('glyfo scaffold', () => {
  it('exports the package version', () => {
    expect(getVersion()).toBe(GLYFO_VERSION);
  });

  it('returns the Vite plugin stub', () => {
    expect(glyfo().name).toBe('glyfo');
  });
});
