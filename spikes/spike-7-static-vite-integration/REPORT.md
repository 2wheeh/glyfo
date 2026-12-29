# Spike 7B Report — Static Extraction × Vite Asset Pipeline Integration

## 1. Verdict / Pass-Fail Summary

**Overall Verdict: `Conditional GO` — Ship Approach B (Config Declarative + Standalone CSS Emission) for HTML-based SPA/SSG in Phase 1; defer Approach A (Tarjan-SCC & Auto-Intercept) to Phase 2; scope HTML-less SSR to explicit `extraChars` / `unicodeRanges` or a separate prepass.**

Evaluated strictly against the 3 decision rules:

| Decision Rule | Observed Result | Outcome |
| --- | --- | --- |
| Approach B satisfies all → confirm Config Declarative + Standalone CSS Emission as Phase 1 primary API (defer Tarjan-SCC & Auto-Intercept) | On HTML-based SPA builds (**Suites 1, 2, 3, 4A**), Approach B passes **100%** on both Vite 7 and Vite 8 with **0** existing CSS/JS mutations, **0** immutable-hash reuse bugs, and **2-file** blast radius (vs Approach A's **5-file** blast radius + **1** immutable JS hash reuse defect). | **Confirmed for SPA/SSG** |
| Only Approach A satisfies → confirm Tarjan-SCC rehashing as core plugin responsibility | **False.** Approach A actually **failed Suite 2** on both Vite 7 & Vite 8 because single-pass Tarjan-SCC placeholder hashing kept `LazyPanel-*.js` at the same immutable filename while mutating its `./index-*.js` import bytes. | **Rejected** |
| Neither works generically on HTML-less entries → scope Phase 1 static mode to HTML-based SPA/SSG and separate SSR into explicit character input / separate prepass | **True.** Neither A nor B extracted server-template-only text (`서버전용문자`: **0/10** SSR builds); unpatched Approach B left `fonts-<hash>.css` absent from `.vite/manifest.json` (Chrome font load FAIL); without `build.manifest: true`, Approach B has no attachment point at all. | **Triggered** |

---

## 2. Environment & Exact Versions

- **OS / Runtime:** `darwin-arm64`, Node `v24.11.0`, `pnpm 10.34.9`, Bun `1.3.9` (installed)
- **Browser:** Google Chrome `159.0.8154.113` via `playwright-core 1.66.1` (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`)
- **Vite Matrix (`package.json` aliases, identical TS/ESM + CSS fixtures):**
  - `vite7`: `vite@7.3.8` (`rollup@4.71.1`, default CSS minifier: `esbuild`)
  - `vite8`: `vite@8.4.6` (`rolldown@1.6.0`, default CSS minifier: `lightningcss`)
- **Font Engine:** Real **`skera-wasm+wawoff2`** (`wawoff2 2.0.1`), compiling `spikes/spike-1-wasm-ots/crate` once into gitignored `tmp/pkg` using `CARGO_TARGET_DIR=tmp/target` (`20,597.5 ms` initial WASM build; `0 ms` warm reuse; zero writes outside `spikes/spike-7-static-vite-integration/`).
- **Fixture Font (read-only):** `/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts/Pretendard-Regular.ttf` (`2,725,828 B` → ~`30.8–31.3 KB` subset TTF → ~`12.8–13.2 KB` WOFF2, real `skera` subsetting verified via SFNT `cmap` + Chrome OTS).

---

## 3. Manifest Hook-Order Finding (`vite:manifest`)

Measured by `plugins/core/manifest-probe.mjs` across `spa-root`, `spa-subpath`, `spa-renderBuiltUrl`, and `ssr-renderBuiltUrl`:

| Vite Version | `generateBundle` (`enforce: 'post'`, default `order`) | `generateBundle` (`enforce: 'post'`, `order: 'post'`) | `writeBundle` disk `.vite/manifest.json` | Relation |
| --- | --- | --- | --- | --- |
| `vite@7.3.8` (`rollup@4.71.1`) | `html=true` (SPA) / `false` (SSR), **`manifest=false`** | `html=true` (SPA) / `false` (SSR), **`manifest=true`** | `true` | **`vite:manifest` runs BEFORE `generateBundle({ order: 'post' })`** |
| `vite@8.4.6` (`rolldown@1.6.0`) | `html=true` (SPA) / `false` (SSR), **`manifest=false`** | `html=true` (SPA) / `false` (SSR), **`manifest=true`** | `true` | **`vite:manifest` runs BEFORE `generateBundle({ order: 'post' })`** |

**Practical consequences:**
1. Both **Approach A** and **Approach B** see `.vite/manifest.json` already in `bundle` during `generateBundle({ enforce: 'post', order: 'post' })` on both Vite 7 and Vite 8 — so manifest sync/patching happens cleanly in-memory via Proxy-safe `delete bundle[manifestKey]` + `this.emitFile(...)` (`stage=generateBundle`, zero `writeBundle` fallback needed).
2. Because `vite:manifest` executes *before* `order: 'post'`, **raw Approach B assets** (`assets/fonts-<hash>.css` and `assets/Pretendard-Regular-<hash>.woff2`) emitted in `order: 'post'` are **not** automatically recorded in `.vite/manifest.json` (`rawManifestContainsFontsCss=false`, `rawManifestContainsWoff2=false` across both Vite 7 & 8).
3. Vite's **native** `.vite/manifest.json` stores bundle-relative paths (`assets/...`) and does **not** include `base: '/subpath/'` or `experimental.renderBuiltUrl` CDN prefixes (`nativeManifestHasSubpath=false`, `nativeManifestHasCdnPrefix=false` on both Vite 7 & 8). SSR/backend consumers are responsible for prepending `base` / CDN origin when rendering `<link>` and `<script>` tags.

---

## 4. Full Verification Matrix (Vite 7 vs Vite 8 × Approach A vs Approach B)

### 4.1 Suites 1–4A — SPA Fixture (`fixtures/spa-app/`, mutual circular `main.ts` ↔ `LazyPanel.ts`)

| Suite | Metric | Vite 7 — Approach A | Vite 7 — Approach B | Vite 8 — Approach A | Vite 8 — Approach B |
| --- | --- | --- | --- | --- | --- |
| **Suite 1: Manifest Integrity** (`base: '/'` & `'/subpath/'`) | Broken refs / raw `.ttf` on disk | `0` / `0` (**PASS**) | `0` / `0` (**PASS**) | `0` / `0` (**PASS**) | `0` / `0` (**PASS**) |
| | Manifest entries (root / subpath) | `3` / `3` (retains `.ttf` source key → `.woff2` `file`) | `2` / `2` (patched `entry.css` & `entry.assets`) | `3` / `3` (retains `.ttf` source key → `.woff2` `file`) | `2` / `2` (patched `entry.css` & `entry.assets`) |
| | Post-treeshake extraction | `120` cp / `33` Hangul (`dead=0`, `comment=0`) | `121` cp / `33` Hangul (`dead=0`, `comment=0`) | `120` cp / `33` Hangul (`dead=0`, `comment=0`) | `118` cp / `33` Hangul (`dead=0`, `comment=0`) |
| | WOFF2 payload (`Pretendard-Regular`) | `13,172 B` (`120` cmap cp) | `13,016 B` (`121` cmap cp) | `13,180 B` (`120` cmap cp) | `12,940 B` (`118` cmap cp) |
| **Suite 2: Cache-Busting (B1 vs B2 `extraChars`)** | WOFF2 hash + `똠똡` cmap delta | Changed (`f33437a3` → `1b6874d0`), delta OK | Changed (`276e843a` → `4aa57b95`), delta OK | Changed (`7d498b0c` → `f8d88535`), delta OK | Changed (`09096477` → `6bd7bcbe`), delta OK |
| | Stale removed refs in B2 | `0` | `0` | `0` | `0` |
| | **Immutable hashed asset reused with changed bytes** | **FAIL (`1`: `assets/LazyPanel-3fa54c1b.js`)** | **PASS (`0`)** | **FAIL (`1`: `assets/LazyPanel-8c073629.js`)** | **PASS (`0`)** |
| **Suite 3: Chrome Circular + Lazy** (`'/'` & `'/subpath/'`) | Mutual JS cycle surviving bundle | `true` (SCC detected: `true`) | `true` | `true` (SCC detected: `true`) | `true` |
| | `document.fonts.load` (main + lazy) | `loaded` / `loaded` | `loaded` / `loaded` | `loaded` / `loaded` | `loaded` / `loaded` |
| | Circular exec (`__SPIKE7_CIRCULAR_COUNT__`) & lazy CSS | `2` / `rgb(240, 249, 255)` | `2` / `rgb(240, 249, 255)` | `2` / `rgb(240, 249, 255)` | `2` / `rgb(240, 249, 255)` |
| | HTTP ≥400 / Console / OTS errors | `0 / 0 / 0` (**PASS**) | `0 / 0 / 0` (**PASS**) | `0 / 0 / 0` (**PASS**) | `0 / 0 / 0` (**PASS**) |
| **Suite 4A: SPA + `renderBuiltUrl`** (`https://cdn.example.com/static/`) | CSS `url(...)` & HTML `<link>`/`<script>` CDN prefix | `true` / `true` | `true` / `true` | `true` / `true` | `true` / `true` |
| | Manifest integrity / contains CDN prefix | **PASS** / `false` (native format) | **PASS** / `false` (native format) | **PASS** / `false` (native format) | **PASS** / `false` (native format) |
| | Chrome CDN requests / OTS / 404 | `5` / `0` / `0` (**PASS**) | `6` / `0` / `0` (**PASS**) | `5` / `0` / `0` (**PASS**) | `6` / `0` / `0` (**PASS**) |

*(The 1–3 non-Hangul codepoint difference across Vite 7/8 and A/B comes from minified JS/CSS punctuation/identifier variance; Hangul extraction is identically **33** codepoints across all 4 cells with **0** dead-code and **0** comment leakage.)*

### 4.2 Suite 4B — HTML-less JS Entry (`fixtures/ssr-entry/src/entry-app.ts`, NO `index.html`) + `renderBuiltUrl`

| Variant | Bundler | CSS CDN | Mutual Cycle | Manifest OK | `fonts-*.css` in Manifest | `서버전용문자` Extracted | Chrome (SSR Shell + CDN) |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: |
| `A-manifest` | Vite 7 / 8 | `true` | `true` | `true` | n/a | **`false`** | **PASS** |
| `A-no-manifest` | Vite 7 / 8 | `true` | `true` | n/a (no manifest) | n/a | **`false`** | n/a (no HTML/manifest) |
| `B-manifest-unpatched` | Vite 7 / 8 | `true` | `true` | `true` | **`false`** | **`false`** | **FAIL** (`fontsLoadedOk=false`) |
| `B-manifest-patched` | Vite 7 / 8 | `true` | `true` | `true` | **`true`** (patched) | **`false`** | **PASS** |
| `B-no-manifest` | Vite 7 / 8 | `true` | `true` | n/a (no manifest) | n/a | **`false`** | n/a (no HTML/manifest) |

---

## 5. Blast-Radius Comparison (B1 → B2 changing ONLY `extraChars`)

B1 uses `extraChars: "0123456789가나다"`; B2 uses `extraChars: "0123456789가나다똠똡"` (adding only `똠`, `똡`).

| Metric | Vite 7 — Approach A | Vite 7 — Approach B | Vite 8 — Approach A | Vite 8 — Approach B |
| --- | ---: | ---: | ---: | ---: |
| **Hashed `assets/*` changed** | **5** (`1` woff2 + `2` css + `2` js) | **2** (`1` woff2 + `1` css + `0` js) | **5** (`1` woff2 + `2` css + `2` js) | **2** (`1` woff2 + `1` css + `0` js) |
| Existing CSS files mutated/renamed | **2** | **0** | **2** | **0** |
| Existing JS chunks mutated/renamed | **2** | **0** | **2** | **0** |
| Total `dist/` files changed (incl. HTML & manifest) | **7** | **4** | **7** | **4** |
| Immutable `assets/*` reused with different bytes | **1** (`LazyPanel-3fa54c1b.js`) | **0** | **1** (`LazyPanel-8c073629.js`) | **0** |

**Exact changed filenames (B1 → B2):**
- **Vite 7 Approach A** (7 total / 5 hashed assets):
  - Removed: `assets/Pretendard-Regular-f33437a3.woff2`, `assets/LazyPanel-6589842b.css`, `assets/index-3a8988c6.css`, `assets/index-9cf9236d.js`
  - Added: `assets/Pretendard-Regular-1b6874d0.woff2`, `assets/LazyPanel-7556272f.css`, `assets/index-c9d746cb.css`, `assets/index-0daed7d7.js`
  - Modified in place: `index.html`, `.vite/manifest.json`, **`assets/LazyPanel-3fa54c1b.js`** *(bytes changed `./index-9cf9236d.js` → `./index-0daed7d7.js` under the SAME filename!)*
- **Vite 7 Approach B** (4 total / 2 hashed assets):
  - Removed: `assets/Pretendard-Regular-276e843a.woff2`, `assets/fonts-e73e5055.css`
  - Added: `assets/Pretendard-Regular-4aa57b95.woff2`, `assets/fonts-8714a5a2.css`
  - Modified in place: `index.html`, `.vite/manifest.json`
- **Vite 8 Approach A** (7 total / 5 hashed assets):
  - Removed: `assets/Pretendard-Regular-7d498b0c.woff2`, `assets/LazyPanel-43bf4251.css`, `assets/index-10807f6a.css`, `assets/index-f5affc64.js`
  - Added: `assets/Pretendard-Regular-f8d88535.woff2`, `assets/LazyPanel-4e05bd08.css`, `assets/index-dfdb055a.css`, `assets/index-bf180e36.js`
  - Modified in place: `index.html`, `.vite/manifest.json`, **`assets/LazyPanel-8c073629.js`** *(bytes changed `./index-f5affc64.js` → `./index-bf180e36.js` under the SAME filename!)*
- **Vite 8 Approach B** (4 total / 2 hashed assets):
  - Removed: `assets/Pretendard-Regular-09096477.woff2`, `assets/fonts-d2bc08b2.css`
  - Added: `assets/Pretendard-Regular-6bd7bcbe.woff2`, `assets/fonts-d44f5689.css`
  - Modified in place: `index.html`, `.vite/manifest.json`

---

## 6. Key Pitfalls & Findings

1. **Critical cache-busting bug in single-pass Tarjan-SCC placeholder rehashing (Approach A):**
   - `LazyPanel.js` and `index.js` form a 2-node SCC (`[["assets/LazyPanel-*.css"], ["assets/LazyPanel-*.js", "assets/index-*.js"], ["assets/index-*.css"]]`).
   - Because `LazyPanel.js` only references `index.js` (an intra-SCC edge replaced with a constant placeholder `__SKERA_FULL_SCC_*__`), `index.js` changes hash (due to its cross-SCC `LazyPanel-*.css` edge), **while `LazyPanel.js` keeps its exact B1 filename despite its emitted import changing**. Under `Cache-Control: immutable`, browsers/CDNs holding B1's `LazyPanel-*.js` would request deleted B1 `index-*.js` and 404.
   - Spike 4 missed this because it checked CSS hash freshness and `index.js` change, not whether every cyclic sibling chunk changed filename. Any future Phase 2 Approach A implementation **must** mix an SCC-wide combined digest into every member hash (which still keeps blast radius at **5** hashed assets vs Approach B's **2**).
2. **Approach B requires manifest patching for SSR / backend consumers:**
   - Because `vite:manifest` finishes before `generateBundle({ order: 'post' })`, standalone `assets/fonts-<hash>.css` and `.woff2` files are absent from the raw manifest (`B-manifest-unpatched` failed Chrome font loading in Suite 4B). Explicitly appending `fonts-<hash>.css` to `entry.css` and `.woff2` to `entry.assets` inside `generateBundle` fixed discovery cleanly on both Vite 7 and Vite 8.
3. **HTML-less SSR server-template text cannot be extracted from client bundles:**
   - Across all 10 SSR builds, `서버전용문자` (rendered by the simulated backend HTML shell) was never extracted (`ssrTemplateExtractedAny=false`). Even with manifest patching, HTML-less SSR builds require explicit `extraChars` / `unicodeRanges` or a separate template prepass.
4. **`experimental.renderBuiltUrl` works seamlessly in both CSS and HTML, while `.vite/manifest.json` stays bundle-relative:**
   - Applying `resolveBuiltAssetUrl(...)` to `@font-face` `url(...)` and injected `<link rel="stylesheet" crossorigin href="...">` produced valid `https://cdn.example.com/static/...` URLs with 0 CORS/OTS/404 errors in Chrome (using `Access-Control-Allow-Origin: *` on the CDN route). Approach B adds 1 extra CDN CSS request (`6` vs `5` total requests) for the standalone `fonts-<hash>.css`.
5. **Approach A leaves original `.ttf` path keys inside `.vite/manifest.json`:**
   - While `entry.file` correctly points to `assets/Pretendard-Regular-<hash>.woff2`, Vite's manifest entry key remains `../../../../../../../../Projects/2wheeh/skera-wasm/.fixtures/fonts/Pretendard-Regular.ttf`. Approach B avoids emitting raw `.ttf` manifest entries altogether (`2` entries vs `3`).
6. **Note on bundler detection in pnpm workspaces:**
   - `require.resolve('rolldown/package.json', { paths: [vite7PkgDir] })` resolves hoisted `rolldown` from `vite8` inside the pnpm workspace; always inspect `vite`'s own `package.json` `dependencies` (`rollup@^4.43.0` on Vite 7.3.8 vs `rolldown@~1.6.0` on Vite 8.4.6).

---

## 7. Explicit Phase 1 API Decision

1. **Primary Phase 1 API:** **Approach B — Config Declarative + Standalone CSS Emission (`assets/fonts-<hash>.css`)**
   - Emits hashed `.woff2` + standalone `assets/fonts-<hash>.css` in `generateBundle({ enforce: 'post', order: 'post' })`, respects `base` and `experimental.renderBuiltUrl`, injects `<link rel="stylesheet" crossorigin href="...">` into HTML assets, and patches `.vite/manifest.json` entry `css[]`/`assets[]` when `build.manifest: true`.
   - Zero mutation/renaming of existing CSS or JS chunks (**2** hashed assets changed vs **5**; **0** immutable-hash reuse bugs; works cleanly on both Rollup/Vite 7 and Rolldown/Vite 8 without Proxy mutation hazards).
2. **Deferred to Phase 2:** **Approach A (CSS Auto-Intercept + Tarjan-SCC Rehashing)**
   - Higher complexity, **2.5×** blast radius on this fixture (`5` vs `2` hashed assets), retains `.ttf` source keys in manifest, and requires fixing the intra-SCC immutable JS chunk hash reuse bug before shipping.
3. **Phase 1 Scope Boundary for SSR / HTML-less Apps:**
   - Scope Phase 1 **automatic static extraction** strictly to **HTML-based SPA/SSG builds** (`index.html`).
   - Separate HTML-less SSR/backend-rendered entries into **explicit `extraChars` / `unicodeRanges` input** (or a separate template/route prepass), optionally enabling manifest patching when `build.manifest: true` is present.

---

## 8. Reproducible Commands

```bash
cd spikes/spike-7-static-vite-integration
pnpm install
node scripts/verify.mjs
```

- First run compiles `spikes/spike-1-wasm-ots/crate` into gitignored `tmp/pkg` (using `CARGO_TARGET_DIR=tmp/target`) and populates `tmp/woff2-cache/`. Subsequent runs reuse both caches (~14 s full matrix including real Chrome).
- Structured results: [results.json](./results.json)
