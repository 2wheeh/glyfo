import type { Plugin } from 'vite';

import type { GlyfoOptions } from './index.ts';

export interface GlyfoViteOptions extends GlyfoOptions {}

export function glyfo(_options: GlyfoViteOptions = {}): Plugin {
  return { name: 'glyfo' };
}
