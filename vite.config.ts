import { defineConfig } from 'vite-plus';

export default defineConfig({
  fmt: {
    singleQuote: true,
    semi: true,
    sortPackageJson: true,
    ignorePatterns: [
      'target/**',
      '**/dist/**',
      '**/pkg/**',
      '**/CHANGELOG.md',
      '.cache/**',
      '.fixtures/**',
      'spikes/**',
    ],
  },
  lint: {
    plugins: ['typescript'],
    categories: {
      correctness: 'error',
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
    ignorePatterns: [
      'target/**',
      '**/dist/**',
      '**/pkg/**',
      '.cache/**',
      '.fixtures/**',
      'spikes/**',
    ],
    overrides: [
      {
        files: ['**/*.test.ts', '**/*.spec.ts'],
        plugins: ['vitest'],
      },
      {
        files: ['scripts/**/*.mts'],
        rules: {
          'no-console': 'off',
        },
      },
    ],
  },
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['packages/*/src/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'wasm',
          include: ['packages/*/test/**/*.test.ts'],
          exclude: ['packages/*/test/pack.test.ts', 'packages/*/test/e2e/**'],
        },
      },
      {
        test: {
          name: 'pack',
          include: ['packages/*/test/pack.test.ts'],
        },
      },
      {
        test: {
          name: 'e2e',
          include: ['packages/*/test/e2e/**/*.test.ts'],
          globalSetup: ['./packages/glyfo/test/e2e/globalSetup.ts'],
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
