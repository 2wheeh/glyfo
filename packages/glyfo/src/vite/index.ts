import type { Plugin } from 'vite';

export function glyfo(_options: glyfo.Options = {}): Plugin {
  return { name: 'glyfo' };
}

export declare namespace glyfo {
  export interface Options {
    readonly cwd?: string;
  }
}
