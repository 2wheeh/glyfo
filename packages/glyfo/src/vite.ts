import type { Plugin } from 'vite';

export interface GlyfoViteOptions {
  readonly cwd?: string;
}

export function glyfo(_options: GlyfoViteOptions = {}): Plugin {
  return { name: 'glyfo' };
}
