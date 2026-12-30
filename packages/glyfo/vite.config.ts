import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite-plus';

const pkgDir = path.dirname(fileURLToPath(import.meta.url));
const wasmPkgDir = path.resolve(pkgDir, '../../crates/glyfo-wasm/pkg');
const woff2PrepDir = path.resolve(pkgDir, '../../native/woff2-prep');
const woff2PrepPkgDir = path.join(woff2PrepDir, 'pkg');

const bundledArtifacts = [
  path.join(wasmPkgDir, 'glyfo_wasm.js'),
  path.join(wasmPkgDir, 'glyfo_wasm.d.ts'),
  path.join(wasmPkgDir, 'glyfo_wasm_bg.wasm'),
  path.join(woff2PrepPkgDir, 'woff2_prep.wasm'),
  path.join(woff2PrepDir, 'LICENSE'),
];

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
      neverBundle: ['vite'],
    },
    copy: [
      {
        from: bundledArtifacts,
        to: 'dist/wasm',
        flatten: true,
      },
      {
        from: path.join(pkgDir, 'src/vite/client.d.ts'),
        to: 'dist',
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
        const missing = bundledArtifacts.filter((filePath) => !existsSync(filePath));
        if (missing.length > 0) {
          throw new Error(
            `Missing compiled WASM artifacts: ${missing.join(', ')}. Run "pnpm build:wasm" first.`,
          );
        }
      },
    },
  },
});
