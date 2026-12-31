<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/logo-lockup-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/logo-lockup-light.svg" />
    <img src="./assets/logo-lockup-light.svg" alt="glyfo" height="44" />
  </picture>
</p>

Fast, Fontations-powered web font subsetter and Vite plugin (`skera` + `wuff` + `read-fonts`/`skrifa` WebAssembly core paired with transform-only `woff2` WASM preprocessing and native Node.js `node:zlib` Brotli compression).

## Installation

```bash
pnpm add -D glyfo
```

For Vite plugin usage, Vite `6`, `7`, or `8` is supported as an optional peer dependency.

## Vite Plugin (`glyfo/vite`)

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { glyfo } from 'glyfo/vite';

export default defineConfig({
  plugins: [
    glyfo({
      split: 'ko', // or { profile: 'ko', critical: false } for large multi-route SPAs
      fallback: true, // auto-detects 'ko' / 'ja' / 'latin' from emitted glyphs, or pin 'ko' | ['ko', 'ja']
      fonts: [
        {
          family: 'Pretendard',
          src: 'src/assets/PretendardVariable.ttf',
          weight: '100 900',
          preload: true,
        },
      ],
      inlineCss: true,
      cache: true,
      manifest: true,
    }),
  ],
});
```

### How It Works

- **Build (`generateBundle` `order: 'post'`):** Extracts codepoints from the final tree-shaken HTML, JS, and CSS bundle, subsets each declared face (`.ttf`, `.otf`, or `.woff2`, configured as flat `FontFace` entries or family-grouped `FontFamily` entries with `face` > `family group` > `plugin options` precedence, while `extraFeatures` on the resolved face still merges with plugin-level `extraFeatures`) into a hashed `.woff2`, and emits a standalone `assets/fonts-<hash>.css` injected into HTML assets via `<link rel="stylesheet" crossorigin href="...">`. Opt-in `preload` (plugin-level, family-level, or per-face) injects `<link rel="preload" as="font" type="font/woff2" crossorigin href="...">`, and `inlineCss: true` embeds `@font-face` rules directly in `<style data-glyfo>` per HTML asset instead of emitting an external stylesheet. Existing JS and CSS chunks are never mutated or rehashed.
- **Manifest, CSP & URLs:** Respects `base` (`'/'`, `'/subpath/'`, `'./'`), `experimental.renderBuiltUrl`, and `html.cspNonce` for CSS font URLs, preload links, and inline/external style tags. When `build.manifest` is enabled, `.vite/manifest.json` entry `css` (when external CSS is emitted) and `assets` arrays are patched while remaining bundle-relative.
- **Dev Server (`vite dev`):** Serves raw font files from `/@glyfo/fonts/...` and dev CSS from `/@glyfo/fonts.css` (`Cache-Control: no-store`), injecting matching `@font-face` declarations via `<style data-glyfo-dev>` for SPAs or directly through `virtual:glyfo/fonts.css` / `virtual:glyfo/fonts.css?url` for SSR dev.
- **Chunk Splitting (`split`):** Opt into `unicode-range` splitting via `split: 'ko' | 'unicode' | { profile, critical?: boolean } | false` (overridable per face). By default (`critical: true`), stable lazy chunks pair with a bundle-extracted critical subset (`preload` targets only critical); `critical` is extracted from the entire client bundle (not per-route), so large multi-route SPAs can use `{ profile: 'ko', critical: false }`. To cap split coverage, use `font.unicodeRange` rather than `unicodeRanges` (which pulls characters into `critical`).
- **CLS Fallback Metrics (`fallback`):** Opt into metric-adjusted fallback `@font-face` rules (`size-adjust`, `ascent-override`, `descent-override`, `line-gap-override`) and `:root` family stack custom properties (e.g. `font-family: var(--glyfo-pretendard), sans-serif;`) via `fallback: true | 'ko' | 'ja' | 'latin' | readonly Preset[] | { preset?, fonts?, variable? } | false` (overridable per face). Built-in presets cover Korean (`Apple SD Gothic Neo`, `Malgun Gothic`), Japanese (`Hiragino Sans`, `Hiragino Kaku Gothic ProN`, `Yu Gothic`, `Meiryo`), and Latin (`Arial`, `Helvetica`, `Roboto`), with script-segmented `unicode-range` calibration and disk-cached source measurements.
- **SSR Meta-Frameworks (`virtual:glyfo/*`):** Import `virtual:glyfo/fonts.css` (registers the hashed stylesheet in entry chunk `viteMetadata.importedCss` in prod and Vite's dev CSS module graph in dev), `virtual:glyfo/fonts.css?url`, and `virtual:glyfo/manifest` (`fonts`, `cssHref`, `variables`, `preloadLinks(filter?)`) for per-route/per-locale preloading in TanStack Start, React Router v7, SolidStart, and other client-first Vite SSR setups. Reference ambient types via `/// <reference types="glyfo/client" />` and optionally control HTML injection via `injectHtml?: boolean`.
- **Build Diagnostics (`report`):** Opt into compact build summaries via `report: true | 'summary' | 'verbose'` to inspect per-face input/output WOFF2 sizes, savings, missing codepoints, split chunk coverage, cache hits/misses, extracted Unicode script breakdown, and (in `'verbose'` mode) top non-ASCII contributing chunks and configured additions without affecting emitted assets or hashes.

## Programmatic API (`glyfo`)

```ts
import { Codepoints, Font, UnicodeRange } from 'glyfo';

const { codepoints } = Codepoints.extract(
  [{ fileName: 'index.html', content: '<p>안녕하세요</p>' }],
  {
    extraChars: '!',
    unicodeRanges: UnicodeRange.ascii,
  },
);

const result = await Font.subset(fontBytes, {
  codepoints,
  faceUnicodeRange: [UnicodeRange.ascii, UnicodeRange.hangul],
  format: 'woff2',
  cache: true,
});

const session = await Font.open(result.bytes);
try {
  const metadata = session.metadata();
  const advances = session.glyphAdvances(UnicodeRange.parse('U+0041, U+AC00'));
} finally {
  session.free();
}
```

Built-in CSS `unicode-range` presets and formatting are exported from `UnicodeRange` (`ascii`, `latin`, `hangulSyllables`, `hangulJamo`, `hangul`, `parse`, `format`), pure chunk planning primitives are exported from `Chunking` (`plan`, `resolveProfile`), and CLS fallback metric calculation/detection utilities are exported from `Fallback` (`measure`, `detect`, `calculate`, `compute`, `fromSession`, `familyName`, `variableName`).

## Monorepo Structure

- `crates/glyfo/` — Pure Rust font decoding, validation, metadata, and `skera` subsetting core.
- `crates/glyfo-wasm/` — Thin `wasm-bindgen` wrapper compiled into a `.wasm` bundle.
- `native/woff2-prep/` — Transform-only WOFF2 preprocessor compiled from upstream `google/woff2` (without Brotli).
- `packages/glyfo/` — Published `glyfo` npm package (`glyfo` core API + `glyfo/vite` plugin, zero runtime dependencies, embedding `dist/wasm/`).

## Workspace Commands

```bash
pnpm build:wasm   # Build glyfo-wasm (Rust/wasm-opt) and woff2-prep (Emscripten or Docker)
pnpm check        # Format check, lint, and typecheck via Vite+
pnpm test         # Run unit and WASM integration Vitest projects
pnpm build        # Bundle packages/glyfo and run publint + attw
pnpm test:pack    # Smoke test the packed .tgz tarball in isolation
pnpm test:e2e     # Run Vite 6/7/8 + Headless Chrome OTS E2E tests
```
