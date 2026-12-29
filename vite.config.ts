import { defineConfig } from 'vite-plus';

export default defineConfig({
  fmt: {
    singleQuote: true,
    semi: true,
    sortPackageJson: true,
    ignorePatterns: ['target/**', '**/dist/**', '**/pkg/**', '.fixtures/**', 'spikes/**'],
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
    ignorePatterns: ['target/**', '**/dist/**', '**/pkg/**', '.fixtures/**', 'spikes/**'],
    overrides: [
      {
        files: ['**/*.test.ts', '**/*.spec.ts'],
        plugins: ['vitest'],
      },
      {
        files: ['scripts/**/*.mjs'],
        rules: {
          'no-console': 'off',
        },
      },
    ],
  },
  test: {
    include: ['packages/*/src/**/*.test.ts'],
  },
});
