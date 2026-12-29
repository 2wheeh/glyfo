import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite-plus';

const pkgDir = path.dirname(fileURLToPath(import.meta.url));
const wasmPkgDir = path.resolve(pkgDir, '../../crates/glyfo-wasm/pkg');
const wasmArtifacts = ['glyfo_wasm.js', 'glyfo_wasm.d.ts', 'glyfo_wasm_bg.wasm'] as const;

export default defineConfig({
  pack: {
    entry: {
      index: 'src/index.ts',
      vite: 'src/vite/index.ts',
    },
    format: ['esm'],
    dts: true,
    sourcemap: true,
    clean: true,
    fixedExtension: false,
    deps: {
      neverBundle: ['vite', 'wawoff2'],
    },
    copy: [
      {
        from: wasmArtifacts.map((file) => path.join(wasmPkgDir, file)),
        to: 'dist/wasm',
        flatten: true,
      },
    ],
    publint: {
      level: 'error',
    },
    attw: {
      profile: 'esm-only',
      level: 'error',
    },
    hooks: {
      'build:prepare'() {
        const missing = wasmArtifacts.filter((file) => !existsSync(path.join(wasmPkgDir, file)));
        if (missing.length > 0) {
          throw new Error(
            `Missing compiled WASM artifacts in ${wasmPkgDir}: ${missing.join(', ')}. Run "pnpm build:wasm" first.`,
          );
        }
      },
    },
  },
});
