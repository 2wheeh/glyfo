import { describe, expect, it } from 'vite-plus/test';

import { glyfo } from './index.ts';

describe('glyfo Vite plugin stub', () => {
  it('returns the plugin stub with expected options type', () => {
    const options: glyfo.Options = { cwd: process.cwd() };
    expect(glyfo().name).toBe('glyfo');
    expect(glyfo(options).name).toBe('glyfo');
  });
});
