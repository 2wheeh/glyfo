<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/2wheeh/glyfo/main/assets/logo-lockup-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/2wheeh/glyfo/main/assets/logo-lockup-light.svg" />
    <img src="https://raw.githubusercontent.com/2wheeh/glyfo/main/assets/logo-lockup-light.svg" alt="glyfo" height="44" />
  </picture>
</p>

Fontations-powered web font optimizer (`skera` + `wuff` + `read-fonts`/`skrifa` WASM, transform-only `woff2` WASM, and native `node:zlib` Brotli compression) and Vite 6/7/8 plugin.

## Requirements

- Node.js `^22.18.0 || ^24.11.0 || >=26.0.0`
- Vite `^6.0.0 || ^7.0.0 || ^8.0.0` (optional peer dependency for `glyfo/vite`)

## Install

```bash
pnpm add -D glyfo
```

## Vite Plugin (`glyfo/vite`)

```ts
import { defineConfig } from 'vite';
import { UnicodeRange } from 'glyfo';
import { glyfo } from 'glyfo/vite';

export default defineConfig({
  plugins: [
    glyfo({
      fonts: [
        {
          family: 'Poppins',
          display: 'swap',
          unicodeRange: [UnicodeRange.latin, 'U+2000-206F'],
          faces: [
            { src: 'src/assets/fonts/poppins-400.woff2', weight: 400, preload: true },
            { src: 'src/assets/fonts/poppins-600.woff2', weight: 600, preload: true },
          ],
        },
        {
          family: 'Pretendard',
          src: 'src/assets/PretendardVariable.ttf',
          weight: '100 900',
          display: 'swap',
          split: 'ko', // or { profile: 'ko', critical: false } for large multi-route SPAs
          fallback: 'ko', // or true to auto-detect 'ko' / 'ja' / 'latin' from emitted glyphs
          preload: true,
        },
      ],
      inlineCss: true,
    }),
  ],
});
```

### Options

| Option                | Type                                                                               | Default     | Description                                                                                                                                                                                                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fonts`               | `FontEntry[]`                                                                      | required    | Flat `FontFace` entries (`family`, `src`, optional face options) or family-grouped `FontFamily` entries (`family`, shared defaults, non-empty `faces`). Precedence: `face` > `family group` > `plugin options` (`extraFeatures` on the resolved face still merges with plugin-level `extraFeatures`). |
| `split`               | `false \| 'ko' \| 'unicode' \| { profile, critical? }`                             | `undefined` | Opt-in `unicode-range` chunk splitting (`critical` defaults to `true`; set `critical: false` for fixed chunks only). Overridable per face.                                                                                                                                                            |
| `fallback`            | `boolean \| 'ko' \| 'ja' \| 'latin' \| Preset[] \| { preset?, fonts?, variable? }` | `false`     | Opt-in CLS fallback `@font-face` metric overrides and `:root` custom property stack (e.g. `var(--glyfo-pretendard)`). Overridable per face.                                                                                                                                                           |
| `extraChars`          | `string`                                                                           | `undefined` | Extra characters added to bundle extraction.                                                                                                                                                                                                                                                          |
| `unicodeRanges`       | `string \| string[]`                                                               | `undefined` | CSS `U+...` ranges added to bundle extraction (`UnicodeRange` presets). For `split`, use `font.unicodeRange` to cap coverage instead.                                                                                                                                                                 |
| `preserveAllFeatures` | `boolean`                                                                          | `false`     | Retain all OpenType layout features instead of the default web subset.                                                                                                                                                                                                                                |
| `extraFeatures`       | `string[]`                                                                         | `[]`        | Additional 4-byte OpenType feature tags to keep (e.g. `['ss02']`).                                                                                                                                                                                                                                    |
| `preload`             | `boolean`                                                                          | `false`     | Preload single and `critical` `.woff2` files in production HTML (lazy split chunks excluded; overridable per face).                                                                                                                                                                                   |
| `inlineCss`           | `boolean`                                                                          | `false`     | Inline `@font-face` rules in `<style data-glyfo>` per production HTML asset instead of `assets/fonts-<hash>.css`.                                                                                                                                                                                     |
| `injectHtml`          | `boolean`                                                                          | `undefined` | Control automatic HTML `<link>` / `<style>` injection and dev `transformIndexHtml` (`undefined`: auto-detects virtual CSS usage; `false`: disable; `true`: force).                                                                                                                                    |
| `cache`               | `boolean \| { dir?: string; version?: string }`                                    | `true`      | Content-addressed disk cache under `node_modules/.cache/glyfo`.                                                                                                                                                                                                                                       |
| `manifest`            | `boolean`                                                                          | `true`      | Patch `.vite/manifest.json` entry `css`/`assets` when `build.manifest` is enabled.                                                                                                                                                                                                                    |
| `report`              | `boolean \| 'summary' \| 'verbose'`                                                | `false`     | Opt-in production build summary showing per-face sizes, cache status, extracted script breakdown, and (`'verbose'`) top non-ASCII chunk contributors.                                                                                                                                                 |

- Production builds emit hashed `.woff2` files and `assets/fonts-<hash>.css` (or inline `<style data-glyfo>` when `inlineCss: true`), respecting `base`, `experimental.renderBuiltUrl`, and `html.cspNonce`. Dev mode serves original fonts with `Cache-Control: no-store`.
- When `fallback` is enabled, reference the generated `:root` stack variable in your stylesheet so browsers use the metric-adjusted fallback before the web font finishes loading:
  ```css
  body {
    font-family: var(--glyfo-pretendard), sans-serif;
  }
  ```
- With `split`, `critical` extracts from the **entire client bundle** (not per-route/above-the-fold)—use `{ profile: 'ko', critical: false }` for large multi-route SPAs, and cap coverage with per-face `font.unicodeRange` rather than `unicodeRanges` (which pulls characters into `critical`).

### Vite SSR Meta-Frameworks (TanStack Start, React Router v7, SolidStart)

For HTML-less client/SSR builds, import `glyfo`'s virtual modules from your root route or entry module (e.g., `__root.tsx` rather than shared components or providers, so Storybook/Vitest unit tests stay isolated) and reference the `glyfo/client` ambient types:

```tsx
/// <reference types="glyfo/client" />
import 'virtual:glyfo/fonts.css';
import { preloadLinks } from 'virtual:glyfo/manifest';

export const Route = createRootRoute({
  head: ({ matches }) => {
    const isEn = matches.at(-1)?.pathname.startsWith('/en') ?? false;
    return {
      links: preloadLinks({
        family: isEn ? ['Poppins'] : ['Poppins', 'Pretendard'],
      }),
    };
  },
});
```

When a single family is split across script slices (for example `latin` / `latin-ext` / `cyrillic`), attach `tags` to each `FontFace` and filter with `tag`:

```ts
// vite.config.ts
glyfo({
  fonts: [
    {
      family: 'Geist',
      src: 'src/assets/geist-latin.woff2',
      weight: '100 900',
      unicodeRange: UnicodeRange.latin,
      preload: true,
      tags: ['latin'],
    },
    {
      family: 'Geist',
      src: 'src/assets/geist-cyrillic.woff2',
      weight: '100 900',
      unicodeRange: 'U+0301, U+0400-045F',
      preload: true,
      tags: ['cyrillic'],
    },
  ],
});

// __root.tsx
preloadLinks({ family: 'Geist', tag: isRussian ? ['latin', 'cyrillic'] : ['latin'] });
```

- `virtual:glyfo/fonts.css` (recommended default): registers the content-hashed stylesheet in entry chunk `viteMetadata.importedCss` in production (emitting **no** extra metadata `.js` module and keeping JS/CSS chunk hashes deterministic and unchanged across builds) and serves live dev `@font-face` + fallback CSS through Vite's module graph during `vite dev`. Import it statically from your root layout/entry (works regardless of plugin order relative to `tanstackStart()`). If you do not need conditional per-route preloading, prefer importing `virtual:glyfo/fonts.css` alone.
- `virtual:glyfo/fonts.css?url`: resolves to the public stylesheet URL (`/@glyfo/fonts.css` in dev, hashed `assets/fonts-<hash>.css` in prod) for frameworks that render `<link rel="stylesheet" href={fontsCss}>` explicitly in `head()`.
- `virtual:glyfo/manifest`: exposes `fonts`, `cssHref`, `variables`, and `preloadLinks(filter?)`.
  - `fonts` includes surviving `single` and `critical` faces (`lazy` split chunks are always excluded), along with normalized `tags` and `unicodeRange` when present.
  - `preloadLinks(filter?)` filters faces configured with `preload: true` by default (`preload: 'configured'`) so route/locale filters such as `{ family: 'Poppins' }` do not unexpectedly preload non-preloaded weights; pass `preload: 'all'` to include all surviving non-lazy faces. Supports `family`, `weight` (including variable font ranges), `style`, `role`, and `tag`.
  - On the client, `virtual:glyfo/fonts.css?url` and `virtual:glyfo/manifest` load resolved URLs from a per-build metadata module (`assets/glyfo-meta-<id>.js`, ~180 B/face, automatically included in `<link rel="modulepreload">` for direct entry imports in TanStack Start). Its per-build ID ensures immutable-cache safety, with the trade-off of one extra module request and new hashes on importing JS chunks per rebuild.
- Client-first SSR builds (the default in Vite `buildApp`, TanStack Start, React Router v7, and SolidStart) share resolved URLs between client and SSR builds automatically. Use an absolute `base` (such as `'/'` or `'/subpath/'`) for SSR apps with nested routes, set `injectHtml: false` in hybrid SPA/SSR setups to disable `transformIndexHtml` unconditionally, and alias `virtual:glyfo/*` to empty stubs in Vitest configs that disable app Vite plugins (e.g. via `lazyPlugins`).

## Programmatic API (`glyfo`)

```ts
import { Chunking, Codepoints, Fallback, Font, UnicodeRange } from 'glyfo';

const { codepoints } = Codepoints.extract([
  { fileName: 'app.js', content: 'const text = "안녕하세요";' },
]);
const result = await Font.subset(fontBytes, { codepoints, format: 'woff2', cache: true });

const session = await Font.open(fontBytes);
try {
  console.log(session.metadata());
  console.log(session.glyphAdvances(UnicodeRange.parse('U+AC00')));
  const plan = Chunking.plan({
    mappedCodepoints: session.mappedCodepoints(),
    profile: 'ko',
    criticalCodepoints: codepoints,
  });
  console.log(plan.chunks.map((c) => [c.id, UnicodeRange.format(c.cssCodepoints)]));
  const fallback = Fallback.compute(session, { family: 'Pretendard', preset: 'ko' });
  console.log(fallback.fallbackFamilies, fallback.adjustments);
} finally {
  session.free();
}
```
