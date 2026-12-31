# glyfo

## 0.2.1

### Patch Changes

- [#47](https://github.com/2wheeh/glyfo/pull/47) [`06872c5`](https://github.com/2wheeh/glyfo/commit/06872c5a439136adb746527586e0062f6cbfad3d) Thanks [@2wheeh](https://github.com/2wheeh)! - Interleaved matching `unicode-range` `@font-face` declarations across non-competing split font faces in `glyfo/vite` so repeated descriptors stay within gzip's 32 KiB sliding window, and updated the built-in `'ko'` split profile (`ko-hangul-tail` size `735` to `736`, version `'2'`) to avoid emitting a 1–2 glyph orphan chunk at the end of the Hangul block for fonts with full Hangul coverage.

## 0.2.0

### Minor Changes

- [#46](https://github.com/2wheeh/glyfo/pull/46) [`e6980d7`](https://github.com/2wheeh/glyfo/commit/e6980d762ed0a9d16aeeb93ca5c2a6bc99e992b8) Thanks [@2wheeh](https://github.com/2wheeh)! - `glyfo/vite`: Added an opt-in `report` option (`true | 'summary' | 'verbose'`) to print a structured production build summary showing per-face input/output WOFF2 sizes, savings, missing codepoints, split chunk coverage, disk cache hits/misses, extracted Unicode script breakdown, and (in `'verbose'` mode) top non-ASCII chunk contributors without affecting emitted assets or hashes.
  
  ```diff
   glyfo({
  +  report: 'verbose',
     fonts: [
       {
         family: 'Pretendard',
         src: 'src/assets/PretendardVariable.ttf',
         weight: '100 900',
       },
     ],
   })
  ```

- [#38](https://github.com/2wheeh/glyfo/pull/38) [`c06d079`](https://github.com/2wheeh/glyfo/commit/c06d079eefda28d7e173b801c53fdd3c60e3e9dc) Thanks [@2wheeh](https://github.com/2wheeh)! - `glyfo/vite`: Added virtual module support for Vite SSR meta-frameworks (`virtual:glyfo/fonts.css`, `virtual:glyfo/fonts.css?url`, and `virtual:glyfo/manifest`), `FontFace.tags` / `PreloadFilter.tag` for script-slice filtering, an optional `injectHtml` plugin option, production CSS minification (`build.cssMinify !== false`), and ambient `glyfo/client` TypeScript declarations. Entry chunks importing `virtual:glyfo/fonts.css` automatically register the hashed font stylesheet in `chunk.viteMetadata.importedCss` in production and serve live dev CSS in SSR dev, while `virtual:glyfo/manifest` exposes `fonts` (with `tags` and `unicodeRange`), `cssHref`, `variables`, and `preloadLinks(filter?)` for conditional per-route/per-locale font preloading across client and SSR builds.
  
  ```tsx
  /// <reference types="glyfo/client" />
  import 'virtual:glyfo/fonts.css';
  import { preloadLinks } from 'virtual:glyfo/manifest';
  
  export const Route = createRootRoute({
    head: ({ matches }) => ({
      links: preloadLinks({
        family: matches.at(-1)?.pathname.startsWith('/en') ? ['Poppins'] : ['Poppins', 'Pretendard'],
      }),
    }),
  });
  ```

## 0.1.0

### Minor Changes

- [#28](https://github.com/2wheeh/glyfo/pull/28) [`14d7bfd`](https://github.com/2wheeh/glyfo/commit/14d7bfddb26eb196f1eecfc0a7f13914d912a6e7) Thanks [@2wheeh](https://github.com/2wheeh)! - Added opt-in CLS fallback font metric CSS generation (`fallback`) to `glyfo/vite` and the `Fallback` core API (`measure`, `detect`, `calculate`, `compute`, `fromSession`, `familyName`, `variableName`). Supports `fallback: true` automatic script detection from emitted glyph coverage, explicit `'ko'` / `'ja'` / `'latin'` presets (or ordered preset arrays such as `['ko', 'ja']`), built-in Korean/Japanese/Latin system font reference metrics, script-segmented `unicode-range` calibration, `:root` family stack custom properties, and disk-cached source measurements.
  
  ```diff
   glyfo({
  +  fallback: true,
     fonts: [
       {
         family: 'Pretendard',
         src: 'src/assets/PretendardVariable.ttf',
         weight: '100 900',
       },
     ],
   })
  ```

- [#10](https://github.com/2wheeh/glyfo/pull/10) [`2905fa3`](https://github.com/2wheeh/glyfo/commit/2905fa351120cc1f3b95f06dff0b94f944ff7cff) Thanks [@2wheeh](https://github.com/2wheeh)! - Added initial release of `glyfo`, a Fontations-powered WebAssembly font subsetter (`Font`, `Codepoints`, `UnicodeRange`) and Vite 6/7/8 plugin (`glyfo/vite`) for automatic `.ttf`, `.otf`, and `.woff2` subsetting, hashed `@font-face` emission, manifest patching, and dev-server font serving.
  
  ```ts
  import { defineConfig } from 'vite';
  import { UnicodeRange } from 'glyfo';
  import { glyfo } from 'glyfo/vite';
  
  export default defineConfig({
    plugins: [
      glyfo({
        fonts: [{ family: 'Pretendard', src: 'src/assets/PretendardVariable.ttf' }],
        unicodeRanges: [UnicodeRange.ascii],
      }),
    ],
  });
  ```

- [#25](https://github.com/2wheeh/glyfo/pull/25) [`7d1f442`](https://github.com/2wheeh/glyfo/commit/7d1f4424743e54cca5c334a7cd044d21dd50d9dd) Thanks [@2wheeh](https://github.com/2wheeh)! - Added opt-in `unicode-range` chunk splitting (`split`) to `glyfo/vite` with built-in `'ko'` (Korean KS X 1001 frequency-ranked) and `'unicode'` profiles, optional bundle-derived `critical` extraction (enabled by default, disable with `{ profile, critical: false }`), extensible `Chunking` planning primitives, and `UnicodeRange.format`.
  
  ```diff
   glyfo({
  +  split: 'ko',
     fonts: [
       {
         family: 'Pretendard',
         src: 'src/assets/PretendardVariable.ttf',
         weight: '100 900',
       },
     ],
   })
  ```

- [#27](https://github.com/2wheeh/glyfo/pull/27) [`6af8bb9`](https://github.com/2wheeh/glyfo/commit/6af8bb9fa0ac74e9a0524fffa888e91bcc11e426) Thanks [@2wheeh](https://github.com/2wheeh)! - `glyfo/vite`: Added opt-in `preload` (at both plugin and `FontFace` level) to inject `<link rel="preload" as="font" type="font/woff2" crossorigin>` tags and `inlineCss` to embed generated `@font-face` rules in `<style data-glyfo>` per production HTML asset, respecting `base`, `experimental.renderBuiltUrl`, `html.cspNonce`, and `.vite/manifest.json`.
  
  ```diff
   glyfo({
     fonts: [
       {
         family: 'Pretendard',
         src: 'src/assets/PretendardVariable.ttf',
         weight: '100 900',
  +      preload: true,
       },
     ],
  +  inlineCss: true,
   })
  ```

### Patch Changes

- [#23](https://github.com/2wheeh/glyfo/pull/23) [`3359274`](https://github.com/2wheeh/glyfo/commit/335927456e709322dd2fee9cdf7eef60780f01f7) Thanks [@2wheeh](https://github.com/2wheeh)! - Replaced `wawoff2` with a transform-only WOFF2 WebAssembly preprocessor paired with native `node:zlib` Brotli compression (quality 10), removing all runtime npm dependencies, preserving `OVERLAP_SIMPLE` glyph flags, and cutting large cold-build WOFF2 encoding times by over 60%.

- [#24](https://github.com/2wheeh/glyfo/pull/24) [`53b0c57`](https://github.com/2wheeh/glyfo/commit/53b0c572a0ae52d2fa3ba8aa8171419b217d326e) Thanks [@2wheeh](https://github.com/2wheeh)! - Reused a single lazy `Font.Session` per source font with bounded concurrency in `glyfo/vite`, enabled disk caching in `Font.Session.subset`, and excluded `excludedByFaceRangeCount` from cache keys so unrelated characters outside a face's `unicodeRange` no longer invalidate cached subsets.
