import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    entry: {
      index: 'src/index.ts',
      vite: 'src/vite.ts',
    },
    format: ['esm'],
    dts: true,
    sourcemap: true,
    clean: true,
    fixedExtension: false,
    deps: {
      neverBundle: ['vite'],
    },
  },
});
