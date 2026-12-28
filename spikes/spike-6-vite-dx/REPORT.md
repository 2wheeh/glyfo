# Spike 6 Report — Vite DX Patterns, `dev`/`build`/`base`/`cssCodeSplit`, Disk Cache & Vite 6/7/8 Matrix

## 1. Verdict / Pass-Fail Summary

**Overall Verdict: GO — all 3 DX patterns pass across Vite 6, 7, and 8 (Rolldown)**

| Suite | Scope | Measured Result | Verdict |
| --- | --- | --- | --- |
| Suite 1: `dev` vs `build` parity | All 3 patterns on Vite 7.3.8 + Chrome `159.0.8154.113` | Identical `font-family` (`TestPretendard` / `TestPretendardSideEffect`), **0–0.23 ms** dev hook overhead, 0 404s, 0 OTS errors, 0 `.ttf` left in `dist/` | **PASS** |
| Suite 2: `base` paths | `base: '/subpath/'` and `base: './'` across all 3 patterns | Every emitted `@font-face` `url(...)` starts cleanly with `/subpath/` (no `//`) or valid relative `./...`, 0 404s, 0 OTS errors in Chrome | **PASS** |
| Suite 3: `cssCodeSplit` | `true` vs `false` on lazy-route fixtures (`import('./LazyPage.js')`) | 2 CSS files (`true`) vs 1 CSS file (`false`), **exact 1 `@font-face` per family** in every mode (zero duplication) | **PASS** |
| Suite 4: Disk cache | Content-addressed cache invalidation + E2E Vite 7 build | Unit: **6,140.32 ms → 1.03 ms (5,950.2×)**; E2E build: **4,335.53 ms → 10.70 ms (405.19×)**; all 4 invalidation axes + canonicalization pass | **PASS** |
| Suite 5: Vite 6 / 7 / 8 matrix | All 3 patterns (`dev`, `build`, `base: '/subpath/'`) + bundler probe | **9/9 pattern×version cells PASS** (`vite@6.4.6`, `vite@7.3.8`, `vite@8.4.6`), 0 warnings, 0 OTS errors | **PASS** |

---

## 2. Environment & Exact Versions

- **OS / Runtime:** `darwin-arm64`, Node `v24.11.0`, `pnpm 10.34.9`, Bun `1.3.9`
- **Browser:** Google Chrome `159.0.8154.113` via `playwright-core 1.66.1` (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`)
- **Vite Matrix (installed via pnpm aliases):**
  - `vite6`: `vite@6.4.6` (`rollup@4.71.1`, default CSS minifier: `esbuild`)
  - `vite7`: `vite@7.3.8` (`rollup@4.71.1`, default CSS minifier: `esbuild`)
  - `vite8`: `vite@8.4.6` (`rolldown@1.6.0`, default CSS minifier: `lightningcss`)
- **WOFF2 Emitter:** `wawoff2 2.0.1` (used strictly to emit genuine, OTS-valid `.woff2` bytes so Chrome `document.fonts.load(...)` validates real font payloads with zero OTS errors; MVP will swap this call for `skera-wasm` + WOFF2 encoder per Spikes 1–2)
- **Fixture Font (read-only):** `/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts/Pretendard-Regular.ttf` (`2,725,828 B` → `765,612 B` WOFF2)

---

## 3. Methodology & Reproducible Commands

- **Core helper (`plugins/core/subset-cache.mjs`):**
  - Content-addressed disk cache at `node_modules/.cache/skera-wasm/<key>.woff2`.
  - Key formula: `sha256(sha256(fontBytes) + "\0" + normalizedSortedHexCodepoints + "\0" + canonicalJson(pluginOptions) + "\0" + pluginVersion)`.
  - Atomic writes via temp file + `fs.renameSync`, magic header validation (`wOF2` = `0x774F4632`).
  - `mutateTtfHeadTimestamp()` edits `head.modified` (+1 s) and recomputes both the `head` table checksum and `head.checkSumAdjustment`, producing a valid SFNT TTF derived strictly from the fixture font for cache-invalidation testing without copying or bundling binaries.
- **3 plugin prototypes (`plugins/`):**
  - **Pattern 1 (`pattern1-css-intercept.mjs`):** `enforce: 'post'`, zero-overhead passthrough in `vite dev`. In `vite build` `generateBundle`, intercepts emitted `.ttf`/`.otf` assets, emits `.woff2` via `this.emitFile` + `this.getFileName`, deletes the raw font asset, rewrites CSS `url(...)` + `format(...)`, rehashes and re-emits modified `.css` via `delete` + `this.emitFile`, and propagates CSS renames to `.html` assets and `.js` chunks (incl. `chunk.viteMetadata.importedCss`).
  - **Pattern 2 (`pattern2-query-virtual.mjs`):** `enforce: 'pre'`. Intercepts `*.ttf?subset` (supporting both side-effect imports and named `{ fontFamily }` imports) and returns a virtual JS module (`\0skera-font-js/<token>.js`) that imports a virtual CSS module (`\0skera-font-css/<token>.css`). Registers `@skera-cache` alias pointing to `cacheDir` so Vite's native CSS pipeline handles hashing, `base`, `renderBuiltUrl`, and `cssCodeSplit`. In `vite dev`, serves raw `.ttf` via middleware at `/@skera-fonts/<token>.ttf`.
  - **Pattern 3 (`pattern3-config-declarative.mjs`):** Config-declarative `fontSubset({ fonts: [...] })`. Registers `@skera-cache` alias and injects `import 'virtual:skera-declared-fonts.css';` via `transformIndexHtml` (`order: 'pre'`, `injectTo: 'head-prepend'`). Serves raw `.ttf` via middleware in `dev` and cached `.woff2` via `@skera-cache` in `build`.
- **Fixture apps (`fixtures/`):** Each pattern has a minimal app (`index.html`, `src/style.css`, `src/main.js`) plus a dynamic lazy route (`import('./LazyPage.js')` with `src/lazy.css`) to test `cssCodeSplit`. Pattern 2 imports the same `fontFamily` in both `main.js` and `LazyPage.js` plus a separate side-effect import `TestPretendardSideEffect`. All `index.html` files include `<link rel="icon" href="data:," />` to avoid browser `/favicon.ico` 404 noise.
- **Verification runner (`scripts/verify-matrix.mjs`):** Executes Suites 1–5 against real Google Chrome via `playwright-core` and writes structured output to `results.json`.

### Reproducible Commands

```bash
cd spikes/spike-6-vite-dx
pnpm install
node scripts/verify-matrix.mjs
```

---

## 4. Measured Results

### 4.1 DX Friction & Ergonomics Comparison (Patterns 1–3)

| Dimension | Pattern 1: CSS Auto-Intercept | Pattern 2: Query Import / Virtual Module | Pattern 3: Config Declarative |
| --- | --- | --- | --- |
| User setup | Standard `@font-face` in CSS; zero JS changes | JS/TS import `?subset&family=...` (side-effect or `{ fontFamily }`) | Declare `fonts: [...]` in `vite.config.ts` |
| TypeScript autocomplete / typo safety | Low (string `font-family` in CSS) | High (`export const fontFamily`) | Medium (typed config; CSS still uses string) |
| Migration friction for existing apps | **Lowest** (drop-in for existing CSS) | Medium (requires JS imports) | Low–Medium (move `@font-face` to config) |
| Works with Vite's native `base` & `renderBuiltUrl` | Requires manual `generateBundle` URL/hash rewrite + HTML/JS rename propagation | **Native** (via `@skera-cache` alias inside virtual `.css`) | **Native** (via `@skera-cache` alias inside virtual `.css`) |
| `cssCodeSplit` safety | Safe after rename propagation to `__vite__mapDeps` & `importedCss` | **Native** (Vite deduplicates virtual CSS module across entry & lazy chunks) | **Native** (single virtual CSS module injected into entry HTML) |
| `vite dev` overhead | **True zero** (raw `/@fs/...ttf` passthrough) | ~0.12 ms virtual module load + raw middleware | ~0.08 ms virtual module load + raw middleware |
| Per-font static extraction readiness | Natural CSS-asset mapping, needs post-bundle hash cascade | Explicit JS module graph edge per font | Centralized manifest, easiest to configure `unicode-range`/weights |
| Implementation complexity | **High** (bundle mutation, regex for LightningCSS/esbuild quoting, hash cascade) | **Low** (virtual JS → virtual CSS + alias) | **Low** (`transformIndexHtml` → virtual CSS + alias) |

### 4.2 Suite 1 — `dev` vs `build` Parity (Vite 7.3.8, Chrome `159.0.8154.113`)

| Pattern | `dev` `font-family` | `build` `font-family` | Parity | Dev Hook Overhead | Dev Middleware Hits / ms | Build ms (warm cache) | CSS Hash Mutated | `.ttf` in `dist/` | OTS / 404 Errors |
| --- | --- | --- | --- | ---: | ---: | ---: | --- | ---: | ---: |
| Pattern 1 (CSS) | `TestPretendard, sans-serif` | `TestPretendard, sans-serif` | Exact | `0 ms` | `1` / `0.533 ms` | `64.86 ms` | Yes (`index-Dol46AtH.css` → `index-c487a02c.css`) | `0` | `0 / 0` |
| Pattern 2 (Query) | `TestPretendard, sans-serif` + `TestPretendardSideEffect, sans-serif` | Identical | Exact | `0.116 ms` | `2` / `3.493 ms` | `22.76 ms` | Native (`index-Bv9hFgpk.css`) | `0` | `0 / 0` |
| Pattern 3 (Config) | `TestPretendard, sans-serif` | `TestPretendard, sans-serif` | Exact | `0.081 ms` | `1` / `0.786 ms` | `28.27 ms` | Native (`index-CwSS2H64.css`) | `0` | `0 / 0` |

### 4.3 Suite 2 — `base: '/subpath/'` and `base: './'` (Vite 7.3.8)

| Pattern | `base: '/subpath/'` Emitted `@font-face` URL(s) | No `//` | `base: './'` Emitted `@font-face` URL(s) | Mounted at `/nested/app/` | Chrome OTS / 404 |
| --- | --- | --- | --- | --- | --- |
| Pattern 1 (CSS) | `/subpath/assets/Pretendard-4r4eAJJ-.woff2` | Yes | `./Pretendard-4r4eAJJ-.woff2` | 200 OK (`font/woff2`) | `0 / 0` |
| Pattern 2 (Query) | `/subpath/assets/<sha256>-4r4eAJJ-.woff2` (×2 faces, 1 file) | Yes | `./<sha256>-4r4eAJJ-.woff2` (×2 faces, 1 file) | 200 OK (`font/woff2`) | `0 / 0` |
| Pattern 3 (Config) | `/subpath/assets/<sha256>-4r4eAJJ-.woff2` | Yes | `./<sha256>-4r4eAJJ-.woff2` | 200 OK (`font/woff2`) | `0 / 0` |

*(Note: Patterns 2 and 3 currently emit the full 64-char cache key as the asset stem; MVP should set a clean human-readable stem or short hash prefix before emitting to `@skera-cache`.)*

### 4.4 Suite 3 — CSS Code Splitting (`cssCodeSplit: true` vs `false`, Vite 7.3.8)

| Pattern | Mode | CSS Files | WOFF2 Files | Total `@font-face` | Per-Family Count | Duplicate? | Chrome Loaded (Heading + Lazy) |
| --- | --- | ---: | ---: | ---: | --- | --- | --- |
| Pattern 1 (CSS) | `true` | `2` | `1` | `1` | `{"TestPretendard": 1}` | No | Pass |
| Pattern 1 (CSS) | `false` | `1` | `1` | `1` | `{"TestPretendard": 1}` | No | Pass |
| Pattern 2 (Query) | `true` | `2` | `1` | `2` | `{"TestPretendardSideEffect": 1, "TestPretendard": 1}` | No | Pass |
| Pattern 2 (Query) | `false` | `1` | `1` | `2` | `{"TestPretendardSideEffect": 1, "TestPretendard": 1}` | No | Pass |
| Pattern 3 (Config) | `true` | `2` | `1` | `1` | `{"TestPretendard": 1}` | No | Pass |
| Pattern 3 (Config) | `false` | `1` | `1` | `1` | `{"TestPretendard": 1}` | No | Pass |

Even when Pattern 2's `LazyPage.js` re-imports the exact same `@fonts/Pretendard-Regular.ttf?subset&family=TestPretendard` module as `main.js`, Vite deduplicates the virtual CSS module into `assets/index-Bv9hFgpk.css` so `LazyPage-BA31xdTo.css` contains zero duplicate `@font-face` blocks.

### 4.5 Suite 4 — Disk Cache Invalidation & Speedup (`node_modules/.cache/skera-wasm/`)

**Unit invalidation checks (isolated `node_modules/.cache/skera-wasm-test/`, 2,725,828 B TTF → 765,612 B WOFF2):**

| Case | Cache Hit | Key Prefix (16 hex) | Matches Base? | Duration ms | Encode ms | Speedup / Check |
| --- | --- | --- | --- | ---: | ---: | --- |
| 1. Cold build (creates cache) | `false` | `195b76abb5dc2939` | base | `6,140.32` | `6,137.95` | Valid `wOF2` |
| 2. Warm build (identical inputs) | `true` | `195b76abb5dc2939` | Yes | `1.03` | `0.00` | **5,950.2×** |
| 2b. Canonicalization (unsorted/dup cp & key order) | `true` | `195b76abb5dc2939` | Yes | `0.96` | `0.00` | Hit on same key |
| 3. Mutated font bytes (`head.modified` +1 s) | `false` | `901697d3a09e2ecb` | **No** (invalidated) | `4,261.99` | — | Valid `wOF2` |
| 4. Changed codepoints (`U+AC00` → `U+AC01`) | `false` | `4ca804c023f0d627` | **No** (invalidated) | `4,248.10` | — | Valid `wOF2` |
| 5. Changed plugin options (`hinting: true → false`) | `false` | `e11de89937172f5f` | **No** (invalidated) | `4,358.58` | — | Valid `wOF2` |
| 6. Changed plugin version (`0.1.0 → 0.2.0`) | `false` | `841ff2f6295293c3` | **No** (invalidated) | `4,337.36` | — | Valid `wOF2` |

**End-to-end Vite 7 build (Pattern 1, `node_modules/.cache/skera-wasm/`, key `f84e825360012edc`):**

| Metric | Cold Build | Warm Build | Speedup |
| --- | ---: | ---: | ---: |
| Total `vite build` time | `4,335.53 ms` | `10.70 ms` | **405.19×** |
| Plugin `generateBundle` cache call | `4,319.149 ms` | `1.102 ms` | **3,919.4×** |

### 4.6 Suite 5 — Vite 6 / 7 / 8 (Rolldown) Compatibility Matrix

| Vite Version | Bundler | Default CSS Minifier | Pattern 1 (CSS) | Pattern 2 (Query) | Pattern 3 (Config) | Warm Build ms (P1 / P2 / P3) |
| --- | --- | --- | --- | --- | --- | --- |
| `vite@6.4.6` | `rollup@4.71.1` | `esbuild` | **PASS** (dev/build/subpath) | **PASS** (dev/build/subpath) | **PASS** (dev/build/subpath) | `23.83 / 28.48 / 21.97` |
| `vite@7.3.8` | `rollup@4.71.1` | `esbuild` | **PASS** (dev/build/subpath) | **PASS** (dev/build/subpath) | **PASS** (dev/build/subpath) | `17.78 / 30.98 / 32.03` |
| `vite@8.4.6` | `rolldown@1.6.0` | `lightningcss` | **PASS** (dev/build/subpath) | **PASS** (dev/build/subpath) | **PASS** (dev/build/subpath) | `18.22 / 21.56 / 33.96` |

**Concrete Rollup 4.71.1 (Vite 6/7) vs Rolldown 1.6.0 (Vite 8) differences observed in `probe`:**

| Behavior | Vite 6.4.6 / 7.3.8 (`rollup@4.71.1`) | Vite 8.4.6 (`rolldown@1.6.0`) | Impact on Font Plugin |
| --- | --- | --- | --- |
| Asset object keys | `fileName, name, names, needsCodeReference, originalFileName, originalFileNames, source, type` | `fileName, immutable, name, names, originalFileName, originalFileNames, source, type, viteMetadata` | `needsCodeReference` removed; `immutable` & `viteMetadata` added |
| `asset.source` descriptor | Own **data** property (`writable: true`, `configurable: true`) | **Accessor** descriptor on Proxy (`get: fn`, `set: undefined`, `writable: undefined`, `configurable: true`); `html.source = ...` still works via Proxy `set` trap | **Do not rely on `writable` or direct mutation.** Use `delete bundle[old]` + `this.emitFile(...)` for renamed/replaced assets |
| `generateBundle` key order | Entry CSS precedes lazy CSS | `assets/LazyPage-*.css` precedes `assets/index-*.css` | Never assume the first `.css` entry in `bundle` is the entry stylesheet |
| Minified `@font-face` spacing | `url(/subpath/assets/...) format("truetype")` (space before `format(`) | `url(/subpath/assets/...)format("truetype")` (**no space** before `format(`) | Regexes matching `url(...)\s+format(...)` will **break silently** on Vite 8 — always use `\s*` |
| CSS declaration ordering | Preserves source order (`font-family; font-size; color`) | LightningCSS reorders properties (`color; font-family; font-size`) | Avoid order-sensitive CSS string checks |
| Hook order & APIs | `configResolved → buildStart → load → transform → generateBundle`; `this.getFileName(refId)` works; `importedCss` is `Set`; `renderBuiltUrl` called 5× | Identical for tested hooks & APIs | Virtual CSS (`\0...css`), `@skera-cache` alias, and `transformIndexHtml` work seamlessly in Vite 8 |

---

## 5. Pitfalls / Edge Cases Found

1. **Vite 8 LightningCSS removes whitespace before `format(...)`:** Pattern 1 regexes must allow `\s*` between `url(...)` and `format(...)`, and allow optional/single/double quotes on both `url(...)` and `format(...)`.
2. **Vite 8 Rolldown asset objects expose getter-only descriptors via a Proxy:** `Object.getOwnPropertyDescriptor(asset, 'source')` reports `writable: undefined, set: undefined` on `.css`, `.ttf`, and `.html` assets. Always prefer `delete bundle[fileName]` + `this.emitFile(...)` when renaming/replacing CSS assets (and keep a fallback guard for HTML updates) instead of assuming plain Rollup objects.
3. **Vite 8 `bundle` iteration order differs from Rollup:** Lazy chunk CSS (`LazyPage-*.css`) appeared before entry CSS (`index-*.css`) in `Object.entries(bundle)`. Scan every `.css` asset in `bundle` rather than stopping at the first match.
4. **`base: './'` relative CSS URLs:** Under `base: './'`, Vite emits `url(./Pretendard-xxx.woff2)` inside `assets/index-*.css` instead of `url(/assets/Pretendard-xxx.woff2)`. Pattern 1 must check both the full bundle path (`assets/...`) and `path.posix.relative(dirname(css), fontFile)` / basename so `./` builds keep relative URLs.
5. **CSS hash cascade in Pattern 1:** Rewriting a `.css` asset inside `generateBundle` invalidates its content hash. Renaming `index-<old>.css` → `index-<new>.css` requires updating every referencing `.html` asset, `.js` chunk (`__vite__mapDeps` for split CSS), and `chunk.viteMetadata.importedCss` entry.
6. **Vite dev server `fs.allow` for fonts outside project root:** Reading fonts via `@fonts` alias outside the Vite `root` requires `server.fs.allow` to include the font directory (otherwise Vite dev blocks the request with 403). Note: middleware-served `/@skera-fonts/*` (Patterns 2 & 3) bypasses `fs.allow` checks, whereas Pattern 1's `/@fs/...` relies on Vite's `fs.allow`.
7. **Full-key cache filenames in Patterns 2 & 3:** Pointing `url('@skera-cache/<64-char-sha256>.woff2')` yields readable-but-long emitted filenames like `<64-char-sha256>-4r4eAJJ-.woff2`. Naming cache entries `<stem>-<key.slice(0,12)>.woff2` (or keeping a `<stem>` symlink/copy) keeps `dist/assets/` concise.
8. **Chrome `/favicon.ico` 404 noise in verification harnesses:** Missing favicon causes Chrome to emit a console error that looks like a failed asset load unless fixtures include `<link rel="icon" href="data:," />` or test assertions filter `/favicon.ico`.

---

## 6. Recommendation for MVP

1. **Primary MVP API — Pattern 3 (`fontSubset({ fonts: [...] })`) + Pattern 2 (`?subset` query import) built on a single virtual-CSS core:**
   - Both delegate `.woff2` emission, content hashing, `base: '/subpath/'`, `base: './'`, `renderBuiltUrl`, and `cssCodeSplit` deduplication natively to Vite's own asset pipeline across **Vite 6, 7, and 8 (Rolldown)** with zero brittle `generateBundle` regexes or CSS hash-cascade patching.
   - Keep **Pattern 3** as the recommended default in docs (minimal config, centralized font manifest for `unicode-range` partitioning & fallback metrics from Spikes 3/5) and **Pattern 2** as the companion typed JS/TS import API (`import { fontFamily } from './Font.ttf?subset'`).
2. **Optional / Phase 2 — Pattern 1 (CSS Auto-Intercept):**
   - High DX familiarity for brownfield apps, but requires post-bundle CSS rewriting, rename cascading to HTML/JS/`viteMetadata.importedCss`, and ongoing maintenance against LightningCSS/Rolldown formatting quirks. If shipped later, enforce `delete` + `this.emitFile` (never direct `asset.source` mutation) and `\s*` + quote-agnostic `url(...)`/`format(...)` parsing.
3. **Disk Cache Contract:**
   - Store under `node_modules/.cache/skera-wasm/` using `sha256(fontBytesHash + sortedUniqueCodepoints + canonicalPluginOptions + pluginVersion)`.
   - Use atomic temp-file + rename writes and verify `wOF2` magic before serving a hit.
   - Use a short readable filename (e.g. `<family-stem>-<key12>.woff2`) in the emitted alias directory so production asset names stay short without losing content-addressability.
4. **Vite 6–8 Compatibility Contract:**
   - Support `vite: "^6.0.0 || ^7.0.0 || ^8.0.0"` in `peerDependencies`.
   - Run CI smoke tests against both `rollup` (Vite 6/7) and `rolldown` + `lightningcss` (Vite 8), covering `dev`, `build`, `base: '/subpath/'`, `base: './'`, and `cssCodeSplit: true/false`.
