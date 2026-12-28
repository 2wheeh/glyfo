# Spike 1 Report — `skera` WASM Build, CJK Corpus Chrome OTS & 20MB+ Memory Stress

## 1. Verdict / Pass-Fail Summary

**Verdict: GO**

`skera 0.10.0` compiles cleanly to `wasm32-unknown-unknown` with `rustc 1.93.1` + `wasm-pack 0.15.2`, shrinks to **852.7 KiB raw / 312.7 KiB gzip-9 / 248.9 KiB brotli-11** after size optimization and `wasm-opt -Oz`, subsets every font format in the CJK + variable + OpenType corpus in **2–13 ms**, passes **real Google Chrome 159 OTS sanitization with zero errors/warnings**, preserves variable axes and OpenType features, and handles **22–30 MiB** fonts across 15 consecutive iterations with **zero panics** and **flat WASM linear memory after iteration 1**.

| Gate | Result | Summary |
| --- | --- | --- |
| `skera 0.10.0` → `wasm32-unknown-unknown` build | **PASS** | Clean build, no patches or forks required |
| Size-optimized `.wasm` + `wasm-opt -Oz` | **PASS** | 852,740 B raw / 312,652 B gzip-9 / 248,921 B brotli-11 |
| Corpus Chrome OTS (`document.fonts.load` + CDP/console clean) | **PASS (6/6)** | All 6 corpus fonts loaded with 0 OTS/console/page errors |
| Corpus Canvas 2D ink & fallback diff | **PASS (6/6)** | Non-empty ink pixels and measurable diff vs `serif` |
| Variable `wght` axis (200 vs 800) | **PASS (2/2)** | `PretendardVariable.ttf` (2.155× ink) & `SourceHanSansKR-VF.otf` (3.168× ink) |
| `GSUB` ligatures (`liga`/`calt`) | **PASS (1/1)** | `FiraCode-Regular.ttf` `"-> !== ==="` diff = 6,410 px (7.15%) |
| `Pretendard-Regular.ttf` `tnum` & `kern` | **PASS (2/2)** | `tnum` delta = 0.0 px (vs 53.75 px off); `kern` delta = -9.25 px |
| 20MB+ memory stress (15 consecutive calls) | **PASS (2/2)** | 0 errors/panics; WASM linear memory plateaued on **iteration 1** |
| Bonus: stress font subsets in Chrome OTS + `wght` | **PASS (2/2)** | `SourceHanSans-VF.otf` & `SF-Pro.ttf` both OTS-clean and variable |

Structured measurements: [results.json](results.json)

---

## 2. Environment & Exact Versions

| Component | Version / Value |
| --- | --- |
| OS / Arch | `darwin arm64` |
| `rustc` | `rustc 1.93.1 (01f6ddf75 2026-02-11)` (`wasm32-unknown-unknown`) |
| `wasm-pack` | `0.15.2` |
| `wasm-opt` (Binaryen) | `version 134` |
| Node.js / pnpm / Bun | `v24.11.0` / `10.34.9` / `1.3.9` |
| Google Chrome | `159.0.8154.113` (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`) |
| Rust crates (locked) | `skera 0.10.0`, `read-fonts 0.47.0`, `write-fonts 0.56.0`, `skrifa 0.50.0`, `wasm-bindgen 0.2.131` |
| npm packages | `wawoff2 2.0.1`, `playwright-core 1.66.1` |
| Font corpus (read-only) | `/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts` (`manifest.json` generated `2026-12-28T16:42:35.574Z`) |

---

## 3. Methodology & Reproducible Commands

### Crate Configuration (`crate/Cargo.toml` & `crate/src/lib.rs`)

Exported `#[wasm_bindgen]` API:
- `subset(font_bytes: &[u8], codepoints: &[u32]) -> Result<Vec<u8>, JsValue>` — explicit web-font feature list
- `subset_with_all_features(font_bytes: &[u8], codepoints: &[u32]) -> Result<Vec<u8>, JsValue>` — `IntSet::all()` for `layout_features` (size/compatibility comparison)
- `wasm_memory() -> JsValue` — exposes `wasm_bindgen::memory()` for exact linear memory byte tracking

Exact `skera::Plan::new` defaults:
- `flags`: `SubsetFlags::SUBSET_FLAGS_DEFAULT` (`0x0000`)
- `drop_tables`: `skera::DEFAULT_DROP_TABLES` — `morx`, `mort`, `kerx`, `kern` (legacy table, not `GPOS`), `JSTF`, `DSIG`, `EBDT`, `EBLC`, `EBSC`, `SVG `, `PCLT`, `LTSH`, `Feat`, `Glat`, `Gloc`, `Silf`, `Sill`
- `layout_scripts`: `IntSet::<Tag>::all()`
- `layout_features`:
  - `subset()`: `skera::DEFAULT_LAYOUT_FEATURES` union `[liga, calt, tnum, kern, ccmp, locl, mark, mkmk, ss01]` (note: `tnum` and `ss01` are **not** in `DEFAULT_LAYOUT_FEATURES` and must be added explicitly)
  - `subset_with_all_features()`: `IntSet::<Tag>::all()`
- `name_ids`: `0..=6` plus `16`, `17`, `25` (`skera::Plan::new` also runs `nameid_closure` automatically for `STAT`, `fvar`, `CPAL`, `GSUB`, `GPOS`)
- `name_languages`: `0x0409` (`en-US`), `0x0412` (`ko-KR`)

Build profile keeps `[package.metadata.wasm-pack.profile.release] wasm-opt = false` so the pre-`wasm-opt` and post-`wasm-opt -Oz` stages are cleanly separated and reproducible.

### Sample String

39 unique codepoints:

```text
안녕하세요 가나다라마바사 0123456789 Hello World -> !== === fi fl AV To
```

### Reproducible Commands

```bash
cd spikes/spike-1-wasm-ots
pnpm install
pnpm run build:wasm   # builds stages (a), (b), probes wasm-opt flags, optimizes stage (c)
pnpm run verify       # subsets corpus, runs isolated 20MB+ stress workers, runs Chrome OTS + render checks, writes results.json
```

---

## 4. Measured Results

### 4.1 WASM Binary Size Progression

| Stage | Profile / Flags | Raw (bytes) | Raw (KiB) | Gzip-9 (bytes) | Brotli-11 (bytes) | Build / Opt Time |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| (a) Default release | `opt-level=3`, `lto=false`, `codegen-units=16`, `panic=unwind`, `strip=none`, `--no-opt` | 1,796,548 | 1,754.4 | 542,694 | 389,309 | 24.3 s |
| Probe: `wasm-pack` built-in opt | `release-default` without `wasm-opt = false` (exit 0) | 1,410,843 | 1,377.8 | 509,663 | 372,183 | 2.1 s (opt) |
| (b) Size-opt (pre `wasm-opt`) | `opt-level="z"`, `lto=true`, `codegen-units=1`, `panic=abort`, `strip=true`, `wasm-opt=false` | 910,906 | 889.6 | **311,393** | **247,651** | 27.8 s |
| (c) Post `wasm-opt -Oz` | `wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int` | **852,740** | **832.8** | 312,652 | 248,921 | 1.0 s |

**Key observation:** `wasm-opt -Oz` shrinks raw `.wasm` by **58,166 B (-6.39%)**, while gzip-9 grows by **+1,259 B (+0.40%)** and brotli-11 grows by **+1,270 B (+0.51%)**. For CDN-compressed browser distribution, stage (b) (`opt-level="z"` + LTO, no `wasm-opt`) is slightly smaller on the wire; for local Node/disk installs, stage (c) is smaller raw.

### 4.2 `wasm-opt 134` Flag Discovery (Rust 1.93.1 Output)

| Invocation | Exit | First Validation Error |
| --- | ---: | --- |
| `wasm-opt -Oz` (no flags) | 1 | `memory.copy operations require bulk memory operations [--enable-bulk-memory-opt]` |
| `wasm-opt -Oz --enable-bulk-memory` | 1 | `Unary operation requires additional features` (nontrapping float-to-int) |
| `wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int` | **0** | *(none — minimal required flag set)* |

Note: `wasm-pack 0.15.2`'s own built-in `wasm-opt` invocation succeeded (`exit 0`) on `release-default`, so explicit `wasm-opt = false` is mainly useful for deterministic flag control and separate pre/post-opt size measurement.

### 4.3 Corpus Subsetting & WOFF2 Encoding (Explicit Features vs `IntSet::all()`)

| Font | Category | Original (KiB) | Subset SFNT (KiB) | SFNT Red. | Subset WOFF2 (KiB) | WOFF2 Red. | `subset` (ms) | `wawoff2` (ms) | `IntSet::all()` WOFF2 Delta |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `Pretendard-Regular.ttf` | TrueType static | 2,661.9 | 13.9 | 99.48% | 6.3 | 99.76% | 12.52 | 41.28 | +3,612 B (+55.7%) |
| `Pretendard-Regular.otf` | OpenType CFF static | 1,537.5 | 13.8 | 99.10% | 7.1 | 99.54% | 5.17 | 21.18 | +3,812 B (+52.8%) |
| `NotoSansCJKkr-Regular.otf` | CID-keyed CFF OTF | 16,048.0 | 8.1 | 99.95% | 5.4 | 99.97% | 5.37 | 11.98 | +5,044 B (+90.5%) |
| `PretendardVariable.ttf` | TrueType Variable | 6,581.4 | 27.4 | 99.58% | 13.4 | 99.80% | 4.05 | 41.93 | +6,540 B (+47.7%) |
| `SourceHanSansKR-VF.otf` | CFF2 Variable KR | 8,683.3 | 11.4 | 99.87% | 6.5 | 99.92% | 3.20 | 13.76 | +5,808 B (+86.9%) |
| `FiraCode-Regular.ttf` | TrueType static (liga/calt) | 282.8 | 20.6 | 92.72% | 9.3 | 96.70% | 2.00 | 27.04 | +6,640 B (+69.5%) |

Retained OpenType features under explicit web-font mode:
- `Pretendard-Regular.ttf` / `.otf` / `PretendardVariable.ttf`: `GSUB` = `calt, clig, dnom, frac, numr, ss01, tnum`; `GPOS` = `kern` (drops `aalt`, `case`, `cv01..cv13`, `fwid`, `ordn`, `pnum`, `pwid`, `salt`, `sinf`, `ss02..ss08`, `subs`, `sups`, `zero`, `cpsp` unless opted in).
- `NotoSansCJKkr-Regular.otf` / `SourceHanSansKR-VF.otf`: `GSUB` = `calt, liga, locl`; `GPOS` = `kern` (drops `aalt`, `dlig`, `fwid`, `hwid`, `pwid`, `vert`, `vrt2`, `halt`, `palt`, `vpal` unless opted in).
- `FiraCode-Regular.ttf`: `GSUB` = `calt, dnom, frac, locl, numr, ss01`; `GPOS` = *(empty after subsetting)* (drops `aalt`, `case`, `cv03..cv23`, `onum`, `ordn`, `salt`, `sinf`, `ss02..ss10`, `subs`, `sups`, `zero`).

### 4.4 Real Chrome 159 OTS & Rendering Verification

| Font | Set | `document.fonts` | OTS / Console / CDP Errors | Canvas Ink px | Diff vs `serif` (px / ratio) | Width vs Fallback (px) | Feature Check |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| `Pretendard-Regular.ttf` | Corpus | `loaded` | 0 | 15,122 | 23,235 (12.77%) | 1,058.74 vs 1,200.23 | `tnum` PASS, `kern` PASS |
| `Pretendard-Regular.otf` | Corpus | `loaded` | 0 | 15,122 | 23,235 (12.77%) | 1,058.74 vs 1,200.23 | — |
| `NotoSansCJKkr-Regular.otf` | Corpus | `loaded` | 0 | 16,059 | 24,854 (13.66%) | 1,090.46 vs 1,200.23 | — |
| `PretendardVariable.ttf` | Corpus | `loaded` | 0 | 15,084 | 23,227 (12.76%) | 1,058.74 vs 1,200.23 | `wght` PASS |
| `SourceHanSansKR-VF.otf` | Corpus | `loaded` | 0 | 13,744 | 23,504 (12.91%) | 1,090.47 vs 1,200.23 | `wght` PASS |
| `FiraCode-Regular.ttf` | Corpus | `loaded` | 0 | 10,836 | 15,614 (8.58%) | 974.77 vs 870.93 | `liga`/`calt` PASS |
| `SourceHanSans-VF.otf` | Stress bonus | `loaded` | 0 | 13,744 | 23,504 (12.91%) | 1,090.47 vs 1,200.23 | `wght` PASS |
| `SF-Pro.ttf` | Stress bonus | `loaded` | 0 | 11,950 | 19,253 (10.58%) | 947.46 vs 1,135.98 | `wght` PASS |

### 4.5 Variable Axis & OpenType Feature Survival

| Font | Feature Check | Measured Result | Verdict |
| --- | --- | --- | --- |
| `PretendardVariable.ttf` | `wght` 200 vs 800 (`"안녕하세요 Hello 0123"`, `font-synthesis: none`) | Canvas ink: 7,791 → 16,793 (**2.155×**), diff = 14,892 px (9.31%); DOM screenshot diff = 14,892 px (12.19%) | **PASS** |
| `SourceHanSansKR-VF.otf` | `wght` 200 vs 800 (`"안녕하세요 Hello 0123"`, `font-synthesis: none`) | Canvas ink: 5,167 → 16,370 (**3.168×**), diff = 15,885 px (9.93%); DOM screenshot diff = 15,848 px (12.97%) | **PASS** |
| `SourceHanSans-VF.otf` *(bonus)* | `wght` 200 vs 800 (`"안녕하세요 Hello 0123"`) | Canvas ink: 5,167 → 16,370 (**3.168×**), diff = 15,885 px (9.93%) | **PASS** |
| `SF-Pro.ttf` *(bonus)* | `wght` 200 vs 800 (`"Hello World 0123"`) | Canvas ink: 6,200 → 13,168 (**2.124×**), diff = 13,175 px (8.23%) | **PASS** |
| `FiraCode-Regular.ttf` | `liga`/`calt` on vs off (`"-> !== ==="`) | DOM screenshot diff = **6,410 px (7.15%)**; ink 4,762 (on) vs 2,639 (off) | **PASS** |
| `Pretendard-Regular.ttf` | `tnum` on vs off (`"11111"` vs `"88888"`, 64px) | `tnum: 1`: 196.563 vs 196.563 px (**Δ = 0.000 px**); `tnum: 0`: 140.313 vs 194.063 px (**Δ = 53.750 px**); `"11111"` screenshot diff = 3,131 px (7.92%) | **PASS** |
| `Pretendard-Regular.ttf` | `kern` on vs off (`"AV To"`, 64px) | `kern: 1`: 164.875 px vs `kern: 0`: 174.125 px (**Δ = -9.250 px**); screenshot diff = 2,415 px (6.11%) | **PASS** |

### 4.6 20MB+ Font Memory Stress Test (15 Consecutive Calls, Isolated `node --expose-gc` Workers)

| Font | Input Size | Baseline WASM Mem | Iter 1 WASM Mem | Iter 2–15 WASM Mem | Peak WASM Mem | Post-Loop WASM Mem | Plateau Iter | JS `heapUsed` (base → post) | RSS (base → iter 1 → iter 15 → post) | Iter 1 / Median / Mean / Max (ms) | Subset SFNT / WOFF2 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `SourceHanSans-VF.otf` | 30.3 MiB (31,778,556 B) | 1.13 MiB | **32.13 MiB** | **32.13 MiB** | 32.13 MiB | 32.13 MiB | **1** | 6.40 → 6.65 MiB | 116.8 → 156.4 → 216.1 → 216.3 MiB | 21.15 / 3.92 / 5.05 / 21.15 | 11,552 B / 6,660 B (`wawoff2` 38.2 ms) |
| `SF-Pro.ttf` | 22.1 MiB (23,138,740 B) | 1.13 MiB | **24.88 MiB** | **24.88 MiB** | 24.88 MiB | 24.88 MiB | **1** | 6.40 → 6.64 MiB | 100.4 → 131.5 → 179.1 → 181.0 MiB | 17.51 / 2.85 / 4.18 / 17.51 | 190,744 B / 92,228 B (`wawoff2` 718.6 ms) |

- **Zero errors, zero panics** across all 30 stress calls (15 + 15).
- **Zero WASM linear memory growth after iteration 1** (`growthAfterIter1Bytes = 0`, `growthAfterIter2Bytes = 0`) for both fonts. `skera` reuses the freed allocator space cleanly across calls inside the single linear memory sized slightly above the input font (`input + ~2–3 MiB`).
- Note that `SF-Pro.ttf` subsetting produced a larger SFNT (186.3 KiB) and `wawoff2` took **718.62 ms** (compared to 12–42 ms on CJK/Pretendard subsets), confirming WOFF2 compression — not `skera` — is the CPU bottleneck.

---

## 5. Pitfalls / Edge Cases Found

1. **Bare `wasm-opt -Oz` fails on Rust 1.93.1 output:** Without `--enable-bulk-memory --enable-nontrapping-float-to-int`, Binaryen 134 rejects `memory.copy` and nontrapping float-to-int ops.
2. **`wasm-opt -Oz` slightly regresses compressed size:** Raw bytes dropped 6.39% (`910,906 → 852,740`), but gzip-9 grew `+1,259 B` and brotli-11 grew `+1,270 B`. Do not assume `-Oz` always wins on the wire without benchmarking compressed output.
3. **`tnum` and `ss01` are missing from `skera::DEFAULT_LAYOUT_FEATURES`:** If not added explicitly, tabular numerals and stylistic sets are pruned silently.
4. **Explicit feature list vs `IntSet::all()` adds +3.6 to +6.6 KiB WOFF2 even on a 39-codepoint subset:** At 6–13 KiB subsets, `IntSet::all()` nearly doubles WOFF2 payload (+48% to +91%). Also note that pruning `vert`/`vrt2`/`halt`/`palt`/`vpal` on CJK fonts or `cv*`/`ss02+` on coding fonts is a product decision; MVP should make feature allowlists configurable.
5. **Process RSS climbed across the 15-call tight stress loop even while WASM memory and JS heap stayed flat:** `SourceHanSans-VF.otf` RSS rose `156.4 → 216.1 MiB` and `SF-Pro.ttf` rose `131.5 → 179.1 MiB` (likely OS/V8 resident pages and transient `wasm-bindgen` typed-array copies across the JS/WASM boundary). Monitor RSS in longer worker-pool runs (Spike 2).
6. **`favicon.ico` 404 noise in headless Chrome verification:** Initial `verify.mjs` run flagged `Pretendard-Regular.ttf` solely because `/favicon.ico` returned 404 (zero OTS errors). Test harnesses must serve `204` for `/favicon.ico` and match OTS errors explicitly in addition to console/CDP errors.
7. **Always use `font-weight: 100 900` + `font-synthesis: none` for variable font checks:** Otherwise Chrome synthesizes faux bold or clamps weights, masking broken `fvar`/`gvar`/`CFF2` tables.
8. **WOFF2 compression dominates end-to-end latency on rich SFNTs:** `SF-Pro.ttf` subset took `2.85 ms` median in `skera` vs `718.62 ms` in `wawoff2`.
9. **Input font copied into WASM linear memory per call:** Current `subset(font_bytes, codepoints)` copies the entire 22–30 MiB font across the JS→WASM boundary on every invocation. Caching the parsed font buffer inside WASM (e.g., `FontCache` handle) should cut both `iter1`/per-call copy overhead and peak RSS for multi-chunk `unicode-range` splitting.

---

## 6. Recommendation for MVP

1. **Commit to `skera 0.10.0` (WASM) as the core subsetting engine.** All 8 tested fonts (TTF static, CFF static, 16 MiB CID CFF, TTF variable, CFF2 variable KR, 30.3 MiB Pan-CJK CFF2 variable, 22.1 MiB multi-axis SF-Pro variable, FiraCode ligatures) pass Chrome 159 OTS and render accurately.
2. **Ship explicit web-font `layout_features` by default (`DEFAULT_LAYOUT_FEATURES` + `tnum`, `ss01`, plus optional `palt`/`halt`/`vert` preset for CJK)** and expose a user override option (`layoutFeatures: 'default' | 'all' | string[]`) so developers who rely on `cv01..cv32`, `ss02+`, or vertical CJK layout can opt in without inflating everyone else's subsets by 50–90%.
3. **Pass `wasm-opt` flags explicitly if using post-processing** (`--enable-bulk-memory --enable-nontrapping-float-to-int`), and consider benchmarking stage (b) vs stage (c) in browser-served builds since gzip/brotli sizes slightly favor stage (b).
4. **Investigate a stateful WASM handle (`FontCache` / retained input buffer) and worker concurrency in Spike 2** to avoid re-copying 20–30 MiB fonts per `unicode-range` chunk, cap peak RSS, and parallelize WOFF2 encoding (which accounts for >75–99% of total runtime).
5. **Retain `name` IDs `0..=6, 16, 17, 25` + `0x0409`/`0x0412` and `DEFAULT_DROP_TABLES`** as the default web-font policy (`DSIG` and legacy `kern` dropped; `GPOS` `kern` preserved).
