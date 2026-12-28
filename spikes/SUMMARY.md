# `skera-wasm` Spikes 1–6 Summary & MVP Recommendations

> All 6 spikes were executed in parallel waves from the `spikes` umbrella branch, preserved on individual `spike/*` branches, and merged back with `--no-ff`. `main` (`9386156`) remains untouched.

## Executive Go / No-Go Scorecard

| Spike | Branch | Commit | Verdict | Headline Measured Result | Report |
| --- | --- | --- | --- | --- | --- |
| **1. `skera` WASM & CJK OTS** | `spike/1-wasm-ots` | `9bdb110` | **GO** | `skera 0.10.0` WASM `852.7 KB` raw (`248.9 KB` br-11); **6/6** corpus + **2/2** 20MB+ stress Chrome OTS PASS; **5/5** VF/OT features PASS; `30.3 MiB` plateaus at `32.13 MiB` (0 B leak) | [REPORT.md](./spike-1-wasm-ots/REPORT.md) · [results.json](./spike-1-wasm-ots/results.json) |
| **2. WOFF2 Bench & Workers** | `spike/2-woff2-bench` | `846ad3e` | **PASS** | `skera` is **1.4%** (`34.5 ms`), WOFF2 q=11 is **98.6%** (`2,377 ms`); Node 8w 100-chunk: **447 ms** (`ttf2woff2 q=11`) / **582 ms** (`wawoff2`, `989 KB` vs `cn-font-split` `1,842 KB`); static 1-chunk: **3.3–153 ms**; **26/26** Chrome OTS PASS | [REPORT.md](./spike-2-woff2-bench/REPORT.md) · [results.json](./spike-2-woff2-bench/results.json) |
| **3. Metadata, CLS & Instancing** | `spike/3-metadata-instancing` | `7029bc0` | **Conditional GO** | Metadata WASM `93.9 KB` (`38.1 KB` br-11); Hangul-weighted fallback CSS: **0 px** Δ / `0.000000` CLS (`OS/2.xAvgCharWidth` regressed `+879%`); `skeravar 1.1.0` WASM `1.29 MB`: **-32.15%** (`400:700`) / **-64.46%** (`400`) on TTF VF, **FAIL on CFF2 VF** | [REPORT.md](./spike-3-metadata-instancing/REPORT.md) · [results.json](./spike-3-metadata-instancing/results.json) |
| **4. Static Extraction Timing** | `spike/4-static-extract` | `caa9c5c` | **PASS** | `generateBundle` (`enforce: 'post'`, `order: 'post'`): `100` Hangul cp (**0-cp diff** Vite 7 vs 8) vs A1 `336` (**+236%** bloat) & A2 `203` (**+103%** bloat); Tarjan-SCC CSS/JS hash rewrite: **0** broken / **0** stale refs | [REPORT.md](./spike-4-static-extract/REPORT.md) · [results.json](./spike-4-static-extract/results.json) |
| **5. CJK Partitioning & ChunkPlan** | `spike/5-unicode-partition` | `187e23f` | **PASS** | Exact `skera+wawoff2` across 10 Korean samples: `S2-Balanced` (62 chunks) **11.3 req / 186.00 KB** (**-53.4%** vs `cn-font-split` `399.23 KB`, **-71.4%** vs `S1-100` `650.92 KB`); `Static-Oracle` **1 req / 24.39 KB**; `SubsetChunkPlan` TS + 8/8 tests PASS | [REPORT.md](./spike-5-unicode-partition/REPORT.md) · [results.json](./spike-5-unicode-partition/results.json) |
| **6. Vite DX & Vite 6/7/8 Matrix** | `spike/6-vite-dx` | `1f0d703` | **PASS** | **9/9 PASS** across Vite `6.4.6` / `7.3.8` / `8.4.6` (`rolldown@1.6.0` + `lightningcss`) × 3 DX patterns; `dev`/`build` parity (~0 ms dev overhead); `base` & `cssCodeSplit` PASS; disk cache **405×** E2E build speedup (`4,335 ms → 10.70 ms`) | [REPORT.md](./spike-6-vite-dx/REPORT.md) · [results.json](./spike-6-vite-dx/results.json) |

---

## Key Technical Findings by Spike

### Spike 1 — `skera` WASM Build & CJK OTS (`spike/1-wasm-ots`, **GO**)
- **WASM sizes (`skera 0.10.0`, `read-fonts 0.47.0`, `wasm-bindgen 0.2.131`, `rustc 1.93.1`):**
  - Default release: `1,796,548 B` raw / `542,694 B` gzip-9 / `389,309 B` brotli-11
  - Size-opt pre-`wasm-opt` (`opt-level="z"`, `lto`, `codegen-units=1`, `panic="abort"`, `strip`): `910,906 B` raw / `311,393 B` gzip-9 / `247,651 B` brotli-11
  - Post `wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int`: **`852,740 B`** raw (`-6.39%`) / `312,652 B` gzip-9 / `248,921 B` brotli-11
- **Rust 1.93 pitfall:** Bare `wasm-opt -Oz` exits `1`; must pass `--enable-bulk-memory --enable-nontrapping-float-to-int`.
- **Chrome `159.0.8154.113` OTS & rendering:**
  - **6/6 corpus PASS** (TTF static, CFF OTF, 16 MB CID-keyed CFF, TTF VF, CFF2 VF, `FiraCode-Regular.ttf`), 0 OTS/console errors.
  - **5/5 variable/OpenType feature survival PASS** (`PretendardVariable.ttf` `wght` 200→800 ink `2.155×`, `SourceHanSansKR-VF.otf` `wght` 200→800 ink `3.168×`, `FiraCode` `liga`/`calt` 6,410 px diff, `Pretendard` `tnum` & `kern`).
  - Explicit web-font feature list beat `IntSet::all()`, which added `+3.6 to +6.6 KB` (`+47.7% to +90.5%`) WOFF2 on the 39-codepoint sample.
- **20MB+ memory stress (15 consecutive calls):**
  - `SourceHanSans-VF.otf` (`30.3 MiB`): WASM memory `1.13 → 32.13 MiB` plateau at iter 1 (**0 B growth** iters 2–15), RSS peak `216.1 MiB`, `3.92 ms` median.
  - `SF-Pro.ttf` (`22.1 MiB`): WASM memory `1.13 → 24.88 MiB` plateau at iter 1 (**0 B growth** iters 2–15), RSS peak `179.1 MiB`, `2.85 ms` median.

### Spike 2 — WOFF2 Encoders, `FontCache`, Workers & Chrome OTS (`spike/2-woff2-bench`, **PASS**)
- **WASM delta (`wasm-opt -O3`):** `skera` only `1,531.04 KB` vs `skera + ttf2woff2` `2,510.59 KB` (**+979.55 KB** raw / **+534.23 KB** gzip-9). `wawoff2/build/compress_binding.js` is `926.41 KB` (`369.43 KB` gzip-9).
- **Static 1-chunk (500 cp, `Pretendard-Regular.ttf`):**
  - `wawoff2`: `153.01 ms` (sub `1.79` / enc `151.21`), **`43.29 KB`**
  - `ttf2woff2` `no_transform`: q=5 `5.47 ms` (`53.22 KB`), q=8 `6.93 ms` (`53.04 KB`), q=11 `107.93 ms` (`49.97 KB`)
  - `ttf2woff2` `transform`: q=5 `3.33 ms` (`45.71 KB`), q=11 `87.67 ms` (`43.31 KB`)
- **Dynamic 100-chunk (`Pretendard-Regular.ttf`, 14,336 cp, 1T):**
  - `skera` subset is only **`34.48 ms` (1.4%)**; WOFF2 Brotli q=11 encode dominates at **`2,376.83 ms` (98.6%)**.
  - `wawoff2`: `2,411.71 ms`, **`989.10 KB`** (vs `cn-font-split` v8.0.0 native: `280.81 ms`, 71 chunks, **`1,842.21 KB`**).
  - `ttf2woff2` `no_transform` q=5: **`81.31 ms`** (`1,206.07 KB`); q=11: `2,335.24 ms` (`1,143.68 KB`).
- **`FontCache` reuse (`FontRef` zero-copy):** `Pretendard-Regular.ttf` (100 calls) `82.61 → 69.95 ms` (**1.18×**); `NotoSansCJKkr-Regular.otf` (20 calls) `333.63 → 323.67 ms` (**1.03×**). Identical linear memory growth.
- **Multi-worker scaling (`node:worker_threads`, 100 chunks, `processMs / totalWithSpawnMs`):**
  - **Node `v24.11.0`:** 8w `wawoff2` **`518.26 / 581.76 ms`** (`4.68×`); 8w `ttf2woff2 no_transform q=11` **`413.73 / 447.46 ms`** (`5.72×`); 8w `q=5` **`23.88 / 67.05 ms`**.
  - **Bun `1.3.9`:** 8w `wawoff2` `1,348.26 / 1,635.72 ms` (`1.87×`); 8w `q=11` `1,344.43 / 1,422.55 ms` (`2.11×`); `q=5` regressed (`520.30 ms`). Bun quirks: `Worker.terminate()` hangs (workaround: `{ type: 'shutdown' }` → `process.exit(0)` + await `'exit'`), plus multi-worker WASM contention.
- **Chrome OTS:** **26/26 PASS** (including `transform_glyf_loca: true` boundary tests), **but keep `transform_glyf_loca: false` as default** until upstream `ttf2woff2` issue #30 (short-`loca` overflow > 131,070 B) is resolved.

### Spike 3 — `read-fonts`/`skrifa` Metadata, CLS Fallback & Variable Instancing (`spike/3-metadata-instancing`, **Conditional GO**)
- **Metadata WASM:** `93,931 B` raw / `45,088 B` gzip-9 / `38,096 B` brotli-11; extracts all 5 corpus fonts + `AppleSDGothicNeo.ttc#0` + `Arial.ttf` in `0.09–8.54 ms`.
- **CLS fallback CSS (`Pretendard-Regular.ttf`, Chrome, 400 ms delay, `font-display: swap`):**
  - Hangul-weighted `skrifa` advance width vs `Apple SD Gothic Neo` (`size-adjust: 99.91%`, `ascent-override: 95.25%`, `descent-override: 24.14%`, `line-gap-override: 0.00%`): **`0.000000` CLS**, height Δ `+1 px → 0 px` (**-100%**).
  - Naive `OS/2.xAvgCharWidth` on `Arial` (`187.28%`): regressed CLS to **`0.098458` (+879%)** / **`0.104955` (+559%)**.
  - `Case B-Latin` (`105.88%` on `Apple SD Gothic Neo`) also regressed to CLS `0.025–0.036`.
  - **macOS `local()` pitfall:** `local('Apple SD Gothic Neo')` fell back to `serif`; must emit exact Full/PostScript names (`local('Apple SD Gothic Neo Regular')`, `local('AppleSDGothicNeo-Regular')`).
- **Variable font instancing (`skera 0.10.0` vs `skeravar 1.1.0`):**
  - Official `skera 0.10.0` does **not** implement instancing (`src/fvar.rs:7` `//TODO: support partial-instancing`).
  - `skeravar 1.1.0` (`default-features = false`) builds cleanly to `wasm32-unknown-unknown`: **`1,288,842 B`** raw (`+436,102 B / +51.14%` vs Spike 1's `852,740 B`).
  - **`PretendardVariable.ttf` (`glyf`/`gvar`) — 6/6 Chrome OTS PASS:**
    - Full charset: `wght=400:700` → WOFF2 **`-32.15%`** (`2.02 MB → 1.37 MB`); `wght=400` → WOFF2 **`-64.46%`** (`2.02 MB → 719 KB`).
    - 500-cp subset: `wght=400:700` → WOFF2 **`-29.39%`**; `wght=400` → WOFF2 **`-60.72%`**.
    - Clamping verified pixel-exact (`200 == 400`, `900 == 700`, `400 != 700` on partial; all equal on static).
  - **`SourceHanSansKR-VF.otf` (`CFF2` VF) — FAIL on instancing (1/3 PASS, 2/3 FAIL):**
    - Uninstanced subset passed Chrome OTS, but both `wght=400:700` and `wght=400` failed with `OTS parsing error: head: Bad x dimension in the font bounding box (32767, -32767)`. Root cause: `skeravar` overwrites `head` bbox from `HeadMaxpInfo::default()` when no `glyf`/`loca` exists and copies `CFF2` `ItemVariationStore` uninstanced. **Must strictly gate instancing to `glyf`+`gvar` fonts.**

### Spike 4 — Static Character Extraction Timing (`spike/4-static-extract`, **PASS**)
- **Accuracy & bloat across Vite 7 (Rollup `4.71.1`) and Vite 8 (Rolldown `1.6.0`):**
  - **A1 (raw source scan):** `436` total / `434` cmap / `336` Hangul cp (**+236.00%** Hangul bloat: 125 comments + 8 license + 47 unused `ko.json` + 29 tree-shaken imports + 27 unreferenced exports).
  - **A2 (comment-stripped source scan):** `303` total / `301` cmap / `203` Hangul cp (**+103.00%** Hangul bloat from unused i18n and dead code).
  - **B (`generateBundle`, `enforce: 'post'` + `order: 'post'`):** **`227` total / `216` cmap / `100` Hangul cp** (**0-cp difference** between Vite 7 and Vite 8).
- **Hook timing:** `index.html` is absent in `renderChunk` and default `generateBundle`; only appears under `enforce: 'post'` + `order: 'post'`.
- **CSS hash mutation pitfall & fix:** Mutating `cssAsset.source` leaves stale hashes in CSS filenames, `index.html`, and JS preloads on both Vite 7 & 8. **Tarjan-SCC reverse-topological placeholder rehashing** handles mutual JS import cycles (`index.js` ↔ `LazyBanner.js`) in one pass and passed on Vite 8, Vite 8 `sourcemap: true`, and Vite 7 (**0** broken / **0** stale refs).
- **Edge cases:** `lightningcss` & `esbuild` unescape CSS `content:` escapes before `generateBundle`; font hash cleanup regex must match `/-([A-Za-z0-9_-]{8})$/` (not `{8,}`) to preserve `-Regular`; dynamic runtime text requires explicit `extraChars` / `unicodeRanges`.

### Spike 5 — CJK `unicode-range` Partitioning & `SubsetChunkPlan` (`spike/5-unicode-partition`, **PASS**)
- **Exact `skera+wawoff2` measurements across 10 Korean web samples (`Pretendard-Regular.ttf`, 14,336 mapped cp):**
  - Naive `S1-100`: `63.1` mean req / `650.92 KB` (`3.35%` efficiency)
  - `S2-Fine` (101 chunks): `18.5 / 21.7` req / **`168.57 / 200.78 KB`** (`15.77%` eff)
  - **`S2-Balanced` (62 chunks, recommended default):** **`11.3 / 13.4` req / `186.00 / 226.91 KB`** (`13.35%` eff)
  - `S2-Coarse` (42 chunks): **`7.5 / 9.3` req** / `187.76 / 233.73 KB` (`12.56%` eff)
  - `Baseline-A-GoogleFonts` (96 active on Pretendard; 28 skipped, 1,316 cps uncovered): `15.5 / 21.1` req / `154.52 / 189.76 KB`
  - `Baseline-B-CnFontSplit` (71 actual `.woff2`): `11.0 / 15.1` req / **`399.23 / 481.33 KB`** (`5.24%` eff; duplicates 13,650 cps across slices and its 160.8 KB final slice triggers on 10/10 samples)
  - `Static-Oracle` (1 chunk): **`1.0` req / `24.39 / 27.27 KB`** (`100%` eff)
- **Unified interface:** `SubsetChunkPlan` (`src/chunk-plan.ts`) unifies `mode: 'static'` and `mode: 'dynamic'`; `tsc --noEmit` PASS and unit tests **8/8 PASS**.

### Spike 6 — Vite DX Patterns & Vite 6/7/8 Matrix (`spike/6-vite-dx`, **PASS**)
- **Compatibility matrix:** **9/9 PASS** across `vite6` (`6.4.6`, Rollup + esbuild), `vite7` (`7.3.8`, Rollup + esbuild), and `vite8` (`8.4.6`, `rolldown@1.6.0` + `lightningcss`) × all 3 DX patterns (CSS Auto-Intercept, Query Virtual Module, Config Declarative).
- **Vite 8 (`rolldown` + `lightningcss`) quirks:**
  - `asset.source` is exposed through a Proxy (`getOwnPropertyDescriptor` shows `{ get, set: undefined, writable: undefined }`): prefer `delete bundle[old]` + `this.emitFile(...)` instead of direct Rollup mutation.
  - Asset shape drops `needsCodeReference` and adds `immutable` + `viteMetadata`; bundle iteration order is reversed (`LazyPage-*.css` before `index-*.css`).
  - LightningCSS removes whitespace before `format(...)` (`url(...)format("truetype")`): CSS regexes must use `\s*` and stay quote-/order-agnostic.
- **Dev/Build parity, `base`, `cssCodeSplit`:** Identical `font-family` names across dev and build (`0–0.116 ms` dev overhead); `/subpath/` and `./` URLs verified live in Chrome; `cssCodeSplit: true` vs `false` both emit exactly 1 `@font-face` per family with zero duplication.
- **Disk cache (`node_modules/.cache/skera-wasm/`):** Unit cache `6,140 ms → 1.03 ms` (**5,950×**); end-to-end Vite 7 build `4,335.53 ms → 10.70 ms` (**405×**); all 4 invalidation axes (font bytes, codepoints, options, plugin version) verified.

---

## Recommended MVP Architecture & Phasing

### Phase 1 — Static Subset MVP
1. **Core Engine:** `skera 0.10.0` WASM (`opt-level="z"`, `lto`, `wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int`) with explicit web-font layout feature list (`DEFAULT_LAYOUT_FEATURES` + `liga`, `calt`, `tnum`, `kern`, `ccmp`, `locl`, `mark`, `mkmk`, `ss01`).
2. **WOFF2 Encoder:** Default to `wawoff2` for best compression (`989 KB` dynamic / `43.3 KB` static) and zero issue #30 risk, with optional pure-Rust `ttf2woff2` (`transform_glyf_loca: false` default) when avoiding Emscripten glue or prioritizing fast `q=5` dev/CI previews.
3. **Extraction & Asset Rewriting:** Vite `generateBundle` hook with `enforce: 'post'` + `order: 'post'`, Unicode escape decoding, mandatory `extraChars` / `unicodeRanges` merge policy, and Tarjan-SCC reverse-topological hash rewrite (`delete bundle[old]` + `this.emitFile(...)`) compatible across Vite 6, 7, and 8 (`rolldown` + `lightningcss`).
4. **DX Surface:** Primary API = **CSS Auto-Intercept** (zero-config migration for existing `@font-face`) + **Config Declarative** (`fontSubset({ fonts: [...] })`); secondary API = **`?subset` query virtual module** for JS-driven `fontFamily` bindings. Keep `vite dev` as raw font passthrough (~0 ms overhead).
5. **Caching:** Content-addressed disk cache at `node_modules/.cache/skera-wasm/` keyed by `sha256(fontBytesHash + sortedCodepoints + pluginOptions + pluginVersion)`.

### Phase 2 — Differentiation & Dynamic Splitting
1. **Metadata & CJK CLS Fallback CSS:** Bundle `read-fonts`/`skrifa` WASM (`~38 KB` brotli) to emit `size-adjust`, `ascent-override`, `descent-override`, and `line-gap-override` using **Hangul-weighted `skrifa` advance widths** for Korean fonts and exact PostScript/Full `local()` names. Never use raw `OS/2.xAvgCharWidth` against CJK fallbacks.
2. **Dynamic Splitting (`SubsetChunkPlan`):** Reuse the unified `static` / `dynamic` `SubsetChunkPlan` contract from Spike 5. Default dynamic preset to `hangul-frequency` (`balanced`, 62 chunks, 11.3 req / 186 KB), exposing `coarse` (42 chunks) and `fine` (101 chunks).
3. **Worker Pool:** `node:worker_threads` with 4–8 workers (sub-second 100-chunk dynamic builds on Node) using explicit `{ type: 'shutdown' }` graceful exit for Bun compatibility.
4. **Variable Instancing (Opt-in, Guarded):** Use `skeravar 1.1.0` (or upstream `skera` once instancing lands) **strictly gated to TrueType `glyf` + `gvar` variable fonts**; bypass/error clearly on `CFF2` variable fonts until CFF2 instancing and `head` bbox bugs are fixed upstream.
