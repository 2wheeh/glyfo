# `glyfo` / `skera-wasm` Spikes 1–7B Summary & Architecture Decisions

> All 8 spikes (Waves 1–4) were executed in parallel worktrees from the `spikes` umbrella branch, preserved on individual `spike/*` branches, and merged back with `--no-ff`. `main` (`9386156`) remains untouched.

## Executive Go / No-Go Scorecard

All verdicts are unified strictly to **`GO`** / **`Conditional GO`** / **`NO-GO`** (per-check outcomes inside individual reports use `PASS` / `FAIL`).

| Spike | Branch | Commit | Verdict | Headline Measured Result | Report |
| --- | --- | --- | --- | --- | --- |
| **1. `skera` WASM & CJK OTS** | `spike/1-wasm-ots` | `9bdb110` | **GO** | `skera 0.10.0` WASM `852.7 KB` raw (`248.9 KB` br-11); **6/6** corpus + **2/2** 20MB+ stress Chrome OTS PASS; **5/5** VF/OT features PASS; `30.3 MiB` plateaus at `32.13 MiB` (0 B leak) | [REPORT.md](./spike-1-wasm-ots/REPORT.md) · [results.json](./spike-1-wasm-ots/results.json) |
| **2. WOFF2 Bench & Workers** | `spike/2-woff2-bench` | `846ad3e` | **GO** | `skera` is **1.4%** (`34.5 ms`), WOFF2 q=11 is **98.6%** (`2,377 ms`); Node 8w 100-chunk: **447 ms** (`ttf2woff2 q=11`) / **582 ms** (`wawoff2`, `989 KB` vs `cn-font-split` `1,842 KB`); static 1-chunk: **3.3–153 ms**; **26/26** Chrome OTS PASS | [REPORT.md](./spike-2-woff2-bench/REPORT.md) · [results.json](./spike-2-woff2-bench/results.json) |
| **3. Metadata, CLS & Instancing** | `spike/3-metadata-instancing` | `7029bc0` | **Conditional GO** | Metadata WASM `93.9 KB` (`38.1 KB` br-11); Hangul-weighted fallback CSS: **0 px** Δ / `0.000000` CLS (`OS/2.xAvgCharWidth` regressed `+879%`); `skeravar 1.1.0` WASM `1.29 MB`: **-32.15%** (`400:700`) / **-64.46%** (`400`) on TTF VF, **FAIL on CFF2 VF** | [REPORT.md](./spike-3-metadata-instancing/REPORT.md) · [results.json](./spike-3-metadata-instancing/results.json) |
| **4. Static Extraction Timing** | `spike/4-static-extract` | `caa9c5c` | **GO** | `generateBundle` (`enforce: 'post'`, `order: 'post'`): `100` Hangul cp (**0-cp diff** Vite 7 vs 8) vs A1 `336` (**+236%** bloat) & A2 `203` (**+103%** bloat); extraction timing & escape/merge rules validated | [REPORT.md](./spike-4-static-extract/REPORT.md) · [results.json](./spike-4-static-extract/results.json) |
| **5. CJK Partitioning & ChunkPlan** | `spike/5-unicode-partition` | `187e23f` | **GO** | Exact `skera+wawoff2` across 10 Korean samples: `S2-Balanced` (62 chunks) **11.3 req / 186.00 KB** (**-53.4%** vs `cn-font-split` `399.23 KB`, **-71.4%** vs `S1-100` `650.92 KB`); `Static-Oracle` **1 req / 24.39 KB**; `SubsetChunkPlan` TS + 8/8 tests PASS | [REPORT.md](./spike-5-unicode-partition/REPORT.md) · [results.json](./spike-5-unicode-partition/results.json) |
| **6. Vite DX & Vite 6/7/8 Matrix** | `spike/6-vite-dx` | `1f0d703` | **GO** | **9/9 PASS** across Vite `6.4.6` / `7.3.8` / `8.4.6` (`rolldown@1.6.0` + `lightningcss`) × 3 DX patterns; `dev`/`build` parity (~0 ms dev overhead); `base` & `cssCodeSplit` PASS; disk cache **405×** E2E build speedup (`4,335 ms → 10.70 ms`) | [REPORT.md](./spike-6-vite-dx/REPORT.md) · [results.json](./spike-6-vite-dx/results.json) |
| **7A. `.woff2` Input Roundtrip (`wuff`)** | `spike/7-woff2-input` | `db7128e` | **GO** | `wuff 0.2.10` (`["brotli"]`) single WASM `1,083.1 KB` raw / `320.4 KB` br-11 (**-28.6% raw / -36.3% br-11** vs `wawoff2/decompress_binding.js`); **6/6** SHA-256 & 0-px parity + **2/2** stress Chrome OTS PASS (30.3 MiB `SourceHanSans-VF.woff2` OK vs `wawoff2` 5/5 fail); **7/7** pre-subsetted diagnostics PASS | [REPORT.md](./spike-7-woff2-input/REPORT.md) · [results.json](./spike-7-woff2-input/results.json) |
| **7B. Static × Vite Asset Pipeline** | `spike/7-static-vite-integration` | `063c8f2` | **Conditional GO** | **Approach B** (standalone `assets/fonts-<hash>.css` + manifest patch) **PASS** Suites 1/2/3/4A (`0` existing CSS/JS touched, `0` hash reuse); **Approach A** (SCC rehash) **FAIL** Suite 2 (intra-SCC `LazyPanel-*.js` hash reuse); SSR entry extracted **0/10** server-only chars | [REPORT.md](./spike-7-static-vite-integration/REPORT.md) · [results.json](./spike-7-static-vite-integration/results.json) |

---

## Confirmed Product, Monorepo & Publishing Architecture (`glyfo`)

- **Brand & Packages**
  - Product / monorepo name: **`glyfo`** (npm `glyfo`, `vite-plugin-glyfo`, and `skera-wasm` reserved).
  - Final monorepo layout (`pnpm workspace` + `changesets`):
    - **`crates/glyfo/`** — pure Rust core (`rlib`, no `wasm-bindgen`). Holds font subsetting, `wuff` decoding, `read-fonts`/`skrifa` metadata extraction, and future native CLI (`bin`) / Rust facade API. **Sole `crates.io` publish target** once a minimal working `0.1.0` exists (no empty placeholder crate).
    - **`crates/glyfo-wasm/`** — thin `wasm-bindgen` adapter (`cdylib`, `publish = false`). Calls `crates/glyfo` to produce the single `.wasm` binary consumed by `packages/glyfo`.
    - **`packages/glyfo/`** — npm `glyfo`. Bundles the built `.wasm`, TS core (extraction, `SubsetChunkPlan`, CJK CLS fallback CSS, WOFF2 orchestration, disk cache), and Vite plugin (`glyfo/vite`).
    - **`packages/vite-plugin-glyfo/`** — *(optional)* thin re-export wrapper for `glyfo/vite`.
- **Publishing & Dependency Boundary**
  - **MVP npm release:** Ships `glyfo` (+ optional `vite-plugin-glyfo`). The reserved npm `skera-wasm` package is **not** forced as an internal dependency of `glyfo` (kept separate for a potential pure 1:1 `skera` binding if ever needed).
  - **External low-level WASM:** Publish as `@glyfo/wasm` or `glyfo-wasm` only if external demand arises.
  - **`crates.io`:** `glyfo-wasm` stays `publish = false`; publish only `glyfo` when a working CLI/library (`0.1.0`) is ready (scenarios: `cargo install glyfo` native CLI with `rayon` + multi-threaded `ttf2woff2`, Rust web-font optimization facade crate, ecosystem brand consistency).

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

### Spike 2 — WOFF2 Encoders, `FontCache`, Workers & Chrome OTS (`spike/2-woff2-bench`, **GO**)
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

### Spike 4 — Static Character Extraction Timing (`spike/4-static-extract`, **GO**)
- **Accuracy & bloat across Vite 7 (Rollup `4.71.1`) and Vite 8 (Rolldown `1.6.0`):**
  - **A1 (raw source scan):** `436` total / `434` cmap / `336` Hangul cp (**+236.00%** Hangul bloat: 125 comments + 8 license + 47 unused `ko.json` + 29 tree-shaken imports + 27 unreferenced exports).
  - **A2 (comment-stripped source scan):** `303` total / `301` cmap / `203` Hangul cp (**+103.00%** Hangul bloat from unused i18n and dead code).
  - **B (`generateBundle`, `enforce: 'post'` + `order: 'post'`):** **`227` total / `216` cmap / `100` Hangul cp** (**0-cp difference** between Vite 7 and Vite 8).
- **Hook timing:** `index.html` is absent in `renderChunk` and default `generateBundle`; only appears under `enforce: 'post'` + `order: 'post'`.
- **Edge cases:** `lightningcss` & `esbuild` unescape CSS `content:` escapes before `generateBundle`; font hash cleanup regex must match `/-([A-Za-z0-9_-]{8})$/` (not `{8,}`) to preserve `-Regular`; dynamic runtime text requires explicit `extraChars` / `unicodeRanges`. (See **Spike 7B** below for why standalone CSS emission replaced Approach A's Tarjan-SCC mutation for Phase 1.)

### Spike 5 — CJK `unicode-range` Partitioning & `SubsetChunkPlan` (`spike/5-unicode-partition`, **GO**)
- **Exact `skera+wawoff2` measurements across 10 Korean web samples (`Pretendard-Regular.ttf`, 14,336 mapped cp):**
  - Naive `S1-100`: `63.1` mean req / `650.92 KB` (`3.35%` efficiency)
  - `S2-Fine` (101 chunks): `18.5 / 21.7` req / **`168.57 / 200.78 KB`** (`15.77%` eff)
  - **`S2-Balanced` (62 chunks, recommended default):** **`11.3 / 13.4` req / `186.00 / 226.91 KB`** (`13.35%` eff)
  - `S2-Coarse` (42 chunks): **`7.5 / 9.3` req** / `187.76 / 233.73 KB` (`12.56%` eff)
  - `Baseline-A-GoogleFonts` (96 active on Pretendard; 28 skipped, 1,316 cps uncovered): `15.5 / 21.1` req / `154.52 / 189.76 KB`
  - `Baseline-B-CnFontSplit` (71 actual `.woff2`): `11.0 / 15.1` req / **`399.23 / 481.33 KB`** (`5.24%` eff; duplicates 13,650 cps across slices and its 160.8 KB final slice triggers on 10/10 samples)
  - `Static-Oracle` (1 chunk): **`1.0` req / `24.39 / 27.27 KB`** (`100%` eff)
- **Unified interface:** `SubsetChunkPlan` (`src/chunk-plan.ts`) unifies `mode: 'static'` and `mode: 'dynamic'`; `tsc --noEmit` PASS and unit tests **8/8 PASS**.

### Spike 6 — Vite DX Patterns & Vite 6/7/8 Matrix (`spike/6-vite-dx`, **GO**)
- **Compatibility matrix:** **9/9 PASS** across `vite6` (`6.4.6`, Rollup + esbuild), `vite7` (`7.3.8`, Rollup + esbuild), and `vite8` (`8.4.6`, `rolldown@1.6.0` + `lightningcss`) × all 3 DX patterns (CSS Auto-Intercept, Query Virtual Module, Config Declarative).
- **Vite 8 (`rolldown` + `lightningcss`) quirks:**
  - `asset.source` is exposed through a Proxy (`getOwnPropertyDescriptor` shows `{ get, set: undefined, writable: undefined }`): prefer `delete bundle[old]` + `this.emitFile(...)` instead of direct Rollup mutation.
  - Asset shape drops `needsCodeReference` and adds `immutable` + `viteMetadata`; bundle iteration order is reversed (`LazyPage-*.css` before `index-*.css`).
  - LightningCSS removes whitespace before `format(...)` (`url(...)format("truetype")`): CSS regexes must use `\s*` and stay quote-/order-agnostic.
- **Dev/Build parity, `base`, `cssCodeSplit`:** Identical `font-family` names across dev and build (`0–0.116 ms` dev overhead); `/subpath/` and `./` URLs verified live in Chrome; `cssCodeSplit: true` vs `false` both emit exactly 1 `@font-face` per family with zero duplication.
- **Disk cache (`node_modules/.cache/skera-wasm/`):** Unit cache `6,140 ms → 1.03 ms` (**5,950×**); end-to-end Vite 7 build `4,335.53 ms → 10.70 ms` (**405×**); all 4 invalidation axes (font bytes, codepoints, options, plugin version) verified.

### Spike 7A — `.woff2` Input Roundtrip via `wuff` WASM (`spike/7-woff2-input`, **GO**)
- **WASM sizes (post `wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int`):**
  - Spike 1 baseline (`skera` only): `852,740 B` raw / `312,652 B` gzip-9 / `248,921 B` brotli-11
  - WOFF2-only (`wuff 0.2.10` `["brotli"]` + `serde`/`serde_json` + `cmap`): **`1,083,105 B`** raw / `421,543 B` gzip-9 / `320,418 B` brotli-11 (**+230,365 B / +27.01% raw**)
  - WOFF1+WOFF2 (`wuff ["brotli", "z"]`): `1,108,383 B` raw / `431,002 B` gzip-9 / `328,665 B` brotli-11 (WOFF1 delta: **+25,278 B / +2.33% raw**)
  - `wawoff2/build/decompress_binding.js`: `322,684 B` raw / `133,713 B` gzip-9 / `112,182 B` brotli-11 → **net savings of −92,319 B raw (−28.61%) / −40,685 B brotli-11 (−36.27%)** vs shipping `decompress_binding.js`.
- **Chrome `159.0.8154.113` OTS & exact parity:**
  - Pipeline W (`WOFF2 → wuff → skera → wawoff2`): **6/6** corpus (incl. official `PretendardVariable.woff2` 2,057,688 B) + **2/2** stress (`SourceHanSans-VF`, `SF-Pro`) + pre-subsetted re-input **PASS** (0 OTS/console errors).
  - Subset SFNT & WOFF2 SHA-256 parity (W vs `wawoff2.decompress()`): **6/6 identical**; decoded table diffs: **0/6** (12 trailing `0x00` pad bytes only on official `PretendardVariable.woff2`); Chrome pixel diff: **6/6 exact `0 px`**; all `wght`, `liga`/`calt`, `tnum`/`kern` checks **PASS**.
- **Decode perf & memory (`node --expose-gc`):**
  - Median decode (`wuff` vs `wawoff2`): `FiraCode` `3.43 vs 2.75 ms`, `Pretendard-Regular` `25.88 vs 20.50 ms`, `PretendardVariable` `40.72 vs 37.22 ms`, `PretendardVariable-official` `41.52 vs 38.14 ms`, `SourceHanSansKR-VF` `41.11 vs 48.27 ms`, `NotoSansCJKkr-Regular` `126.54 vs 165.77 ms`.
  - Stress `SF-Pro.woff2` (`22.1 MiB` SFNT): `wuff` `123.14 ms` (0 err, `62.3 MiB` WASM / `230.3 MiB` RSS) vs `wawoff2` `123.13 ms` (0 err, `156.9 MiB` RSS).
  - Stress `SourceHanSans-VF.woff2` (`30.3 MiB` SFNT): `wuff` **`175.83 ms` (0 err, `80.3 MiB` WASM / `322.0 MiB` RSS)** vs `wawoff2` **5/5 FAIL (`Error: ConvertWOFF2ToTTF failed`)**.
  - `FontSession` reuse (15 `subset()` calls): **8/8** plateaued at iter 1 (**0 B growth** after iter 1).
- **Pre-subsetted diagnostics:** **7/7 PASS** (`200 req / 50 match / 150 miss`, `55/50/5`, exact `50/50` `warning: null`, empty intersection `0/50` `emptySubset: true`). Raw `skera::subset_font()` emits a `940 B` stub on empty intersection, proving the `cmap` guard is mandatory.

### Spike 7B — Static Extraction × Vite Asset Pipeline Integration (`spike/7-static-vite-integration`, **Conditional GO**)
- **Manifest hook order:** Vite's internal `vite:manifest` runs **before** `generateBundle({ enforce: 'post', order: 'post' })` on both Vite 7 (`7.3.8`, Rollup `4.71.1`) and Vite 8 (`8.4.6`, Rolldown `1.6.0`). Native `.vite/manifest.json` stays bundle-relative without `base` / `renderBuiltUrl` prefixes.
- **Approach B (Standalone `assets/fonts-<hash>.css` + manifest patch) vs Approach A (Existing CSS mutation + Tarjan-SCC):**
  - **Suite 1 (Manifest integrity & extraction):** Both **PASS** on Vite 7 & Vite 8 (`0` broken refs, `0` raw `.ttf`/`.otf`, `33` Hangul cp, `0` dead-code/comment leaks). Unpatched Approach B omits `fonts-<hash>.css` & `.woff2` from `.vite/manifest.json`; patching in `generateBundle` fixes it cleanly.
  - **Suite 2 (Immutable cache-busting, B1 → B2 `extraChars` `똠똡`):**
    - **Approach B: PASS** — only **2** hashed assets changed (`1` `.woff2` + `1` `fonts-<hash>.css`; **`0` existing CSS, `0` existing JS**), **`0` immutable-hash reuse**.
    - **Approach A: FAIL** — **5** hashed assets changed (`2.5×` blast radius) and **1 immutable JS chunk reused its B1 filename with modified bytes** (`LazyPanel-3fa54c1b.js` on Vite 7; `LazyPanel-8c073629.js` on Vite 8) due to single-pass Tarjan-SCC replacing the intra-SCC `./index-*.js` edge with a constant placeholder.
  - **Suite 3 (Lazy import + mutual cycle in Chrome):** Both **PASS** across `/` & `/subpath/` on Vite 7 & Vite 8 (`0` 404 / console / OTS errors).
  - **Suite 4A (SPA + CDN `renderBuiltUrl`) & 4B (HTML-less SSR entry `src/entry-app.ts`):** 4A **PASS** for both (`cssCdn=true`, `htmlCdn=true`). In 4B, `B-manifest-unpatched` failed discovery, `A-manifest` and `B-manifest-patched` passed via simulated SSR shell, **but `서버전용문자` was extracted in `0/10` SSR builds** across Vite 7 & Vite 8.

---

## Recommended MVP Architecture & Phasing (Updated Consensus)

### Phase 1 — Static Subset MVP (`glyfo` `0.1.0`)
1. **Single WASM Core (`crates/glyfo` → `crates/glyfo-wasm`):** Bundle `skera 0.10.0` + `read-fonts 0.47.0` + `skrifa 0.50.0` + **`wuff 0.2.10` (`default-features = false, features = ["brotli"]`)** (`opt-level="z"`, `lto`, `wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int`). Include automatic `wOF2` magic detection, `FontSession` 1-time decode reuse, `cmap` missing-codepoint ratio warnings (for already-subsetted npm `.woff2` inputs), and an empty-intersection guard. Use explicit web-font layout features (`DEFAULT_LAYOUT_FEATURES` + `liga`, `calt`, `tnum`, `kern`, `ccmp`, `locl`, `mark`, `mkmk`, `ss01`).
2. **WOFF2 Output Encoder:** Unify Phase 1 strictly on **`wawoff2`** (compress-only; web default output `.woff2`, keeping `.ttf`/`.otf` core/option extensibility). Defer `ttf2woff2`, `worker_threads`, and Bun tuning to Phase 2 dynamic splitting.
3. **Primary Vite API (`glyfo/vite`):** **Approach B — Config Declarative + Standalone `assets/fonts-<hash>.css` Emission** inside `generateBundle({ enforce: 'post', order: 'post' })` with `.vite/manifest.json` patching when `build.manifest: true`, supporting Vite 6/7/8 (`rolldown` + `lightningcss`), `base`, and `experimental.renderBuiltUrl`. Keep `vite dev` as raw passthrough (~0 ms overhead). **Defer CSS Auto-Intercept + Tarjan-SCC rehashing to Phase 2** (do not lock in prematurely).
4. **Static Charset Rule & Scope Boundary:**
   - Default global union formula: **`face.cmap ∩ face.unicodeRange ∩ (bundleChars ∪ extraChars ∪ unicodeRanges)`**.
   - Scope automatic static extraction strictly to **HTML-based SPA/SSG** (`index.html`). Separate HTML-less **SSR/backend-rendered entries** into explicit `extraChars` / `unicodeRanges` input or a dedicated prepass.
5. **Disk Cache:** Content-addressed cache under `node_modules/.cache/glyfo/` keyed by `sha256(fontBytesHash + sortedCodepoints + pluginOptions + pluginVersion)`.

### Phase 2 — Differentiation & Dynamic Splitting
1. **Metadata & CJK CLS Fallback CSS:** Emit `size-adjust`, `ascent-override`, `descent-override`, and `line-gap-override` from `read-fonts`/`skrifa` using **Hangul-weighted advance widths** for Korean fonts and exact PostScript/Full `local()` names (never raw `OS/2.xAvgCharWidth` against CJK fallbacks).
2. **Dynamic Splitting (`SubsetChunkPlan`) & Workers:** Reuse Spike 5's unified `static` / `dynamic` `SubsetChunkPlan` contract defaulting to `hangul-frequency` (`balanced`, 62 chunks, 11.3 req / 186 KB; exposing `coarse` / `fine`). Add `node:worker_threads` 4–8 worker pool (with explicit `{ type: 'shutdown' }` exit for Bun compatibility) and optional `ttf2woff2` (`transform_glyf_loca: false` default).
3. **Variable Instancing (Opt-in, Guarded):** Use `skeravar 1.1.0` (or upstream `skera` once instancing lands) **strictly gated to TrueType `glyf` + `gvar` variable fonts**; bypass/error clearly on `CFF2` variable fonts until CFF2 instancing and `head` bbox bugs are fixed upstream.
4. **CSS Auto-Intercept (Deferred):** Only adopt after fixing the intra-SCC immutable JS chunk hash reuse bug identified in Spike 7B Suite 2.
