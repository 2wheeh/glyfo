# Spike 7A Report — `.woff2` Input Roundtrip Verification (`WOFF2 → wuff WASM → skera → WOFF2 → Chrome OTS`)

## 1. Verdict / Pass-Fail Summary

**Verdict: GO**

Pure-Rust `wuff 0.2.10` (`default-features = false, features = ["brotli"]`) compiles cleanly into the same `wasm32-unknown-unknown` binary as `skera 0.10.0`, producing a **single self-contained WASM module** that is **smaller** than pairing Spike 1's `.wasm` with `wawoff2/build/decompress_binding.js` (**−92,319 B raw / −24,822 B gzip-9 / −40,685 B brotli-11**). Across all 6 corpus `.woff2` inputs (including the official `PretendardVariable.woff2` v1.3.9 CDN release) and both 20 MiB+ stress inputs, `wuff → skera → wawoff2` achieved **100% Chrome 159 OTS pass**, **byte-exact subset parity** and **0 px visual diff** against `wawoff2.decompress()` (including `wght 200/400/800` `gvar` alignment), **plateaued WASM linear memory on iteration 1** under `FontSession` reuse, and decoded the **30.3 MiB `SourceHanSans-VF.woff2`** where `wawoff2.decompress()` failed **5/5** with `ConvertWOFF2ToTTF failed`.

| Gate | Result | Summary |
| --- | --- | --- |
| `wuff 0.2.10` + `skera 0.10.0` WASM build (`wasm-opt -Oz`) | **PASS** | `1,083,105 B` raw / `421,543 B` gzip-9 / `320,418 B` brotli-11 (WOFF2-only) |
| WOFF1+WOFF2 feature delta (`wuff/z` / `flate2`) | **PASS** | `+25,278 B` raw (`+2.33%`) / `+9,459 B` gzip-9 / `+8,247 B` brotli-11 |
| Pipeline W (`wuff`) Chrome OTS (6 corpus `.woff2`) | **PASS (6/6)** | 0 OTS / console / CDP / page errors |
| Pipeline R (`wawoff2.decompress`) Chrome OTS (6 corpus `.woff2`) | **PASS (6/6)** | 0 OTS / console / CDP / page errors |
| Subset SFNT & WOFF2 SHA-256 parity (W vs R) | **PASS (6/6)** | 6/6 byte-identical subset SFNT & WOFF2; 0 differing tables on decoded SFNTs |
| Chrome pixel diff parity (W vs R, incl. `wght 200/400/800`) | **PASS (6/6)** | `0 px` diff across all weights on every font |
| Variable `wght` & OpenType feature survival (Pipeline W) | **PASS (6/6)** | `PretendardVariable` (corpus + official), `SourceHanSansKR-VF`, `FiraCode` `liga`/`calt`, `Pretendard` `tnum`/`kern` |
| 20 MiB+ stress decode & Chrome OTS (`SourceHanSans-VF`, `SF-Pro`) | **PASS (2/2)** | `wuff` 0 errors, `FontSession` plateau iter 1, OTS + `wght` PASS (`wawoff2.decompress` failed `SourceHanSans-VF` 5/5) |
| Pre-subsetted `.woff2` re-input & diagnostics (7 cases) | **PASS (7/7)** | Exact `missingCount`/`missingRatio`/`warning`, safe empty-intersection & corrupt-input handling, re-input Chrome OTS PASS |

Structured measurements: [results.json](results.json)

---

## 2. Environment & Exact Versions

| Component | Version / Value |
| --- | --- |
| OS / Arch | `darwin arm64` |
| `rustc` | `rustc 1.93.1 (01f6ddf75 2026-02-11)` (`wasm32-unknown-unknown`) |
| `wasm-pack` | `0.15.2` |
| `wasm-opt` (Binaryen) | `version 134` (`-Oz --enable-bulk-memory --enable-nontrapping-float-to-int`) |
| Node.js / pnpm / Bun | `v24.11.0` / `10.34.9` / `1.3.9` |
| Google Chrome | `159.0.8154.113` (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`) |
| Rust crates (locked) | `skera 0.10.0`, `read-fonts 0.47.0`, `write-fonts 0.56.0`, `skrifa 0.50.0`, `wuff 0.2.10`, `brotli-decompressor 6.4.2`, `flate2 1.2.0` (`woff1` build only), `wasm-bindgen 0.2.131`, `serde 1.0.230`, `serde_json 1.0.157` |
| npm packages | `wawoff2 2.0.1`, `playwright-core 1.66.1` |
| Font corpus (read-only) | `/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts` + official `PretendardVariable.woff2` v1.3.9 (`2,057,688 B` from jsDelivr CDN, gitignored under `tmp/inputs/`) |

---

## 3. Methodology & Reproducible Commands

### Crate API (`crate/Cargo.toml` & `crate/src/lib.rs`)

- **Magic detection**: `b"wOF2"` → `wuff::decompress_woff2`; `b"wOFF"` → `wuff::decompress_woff1` (only under `--features woff1`, rejected cleanly in WOFF2-only build); otherwise SFNT passthrough.
- **Exports**:
  - `decode_woff2(bytes: &[u8]) -> Result<Vec<u8>, JsValue>` (and `decode_woff1` under `--features woff1`) for isolated decode benchmarking.
  - `FontSession` — decodes WOFF2 **once** on construction, caches SFNT bytes for zero-copy `FontRef` reuse, exposes `was_woff2()`, `was_woff1()`, `input_bytes()`, `decoded_sfnt_bytes()`, `sfnt_bytes()`, `list_mapped_codepoints()`, `subset(codepoints)`, and `subset_with_diagnostics(codepoints)`.
  - `subset_with_diagnostics` returns `SubsetOutput` with `sfnt_bytes()` and `metadata_json()` (`requestedCount`, `matchedCount`, `missingCount`, `missingRatio`, `missingCodepoints` capped at 64, `missingCodepointsTruncated`, `mappedCount`, `wasWoff2`, `decodedSfntBytes`, `subsetSfntBytes`, `emptySubset`, `warning`).
- **Subsetting defaults**: identical to Spike 1 (`DEFAULT_DROP_TABLES`, `layout_scripts: IntSet::all()`, `DEFAULT_LAYOUT_FEATURES` + `liga`, `calt`, `tnum`, `kern`, `ccmp`, `locl`, `mark`, `mkmk`, `ss01`, `name_ids: 0..=6, 16, 17, 25`, `name_languages: 0x0409, 0x0412`).
- **Build profile**: `opt-level = "z"`, `lto = true`, `codegen-units = 1`, `panic = "abort"`, `strip = true`, `wasm-opt = false` in `Cargo.toml`, followed by explicit `wasm-opt -Oz --enable-bulk-memory --enable-nontrapping-float-to-int`.

### Sample String

39 unique codepoints:

```text
안녕하세요 가나다라마바사 0123456789 Hello World -> !== === fi fl AV To
```

### Reproducible Commands

```bash
cd spikes/spike-7-woff2-input
pnpm install
pnpm run build:wasm   # builds WOFF2-only & WOFF1+WOFF2 variants, runs wasm-opt -Oz, measures wawoff2 artifacts -> tmp/wasm-sizes.json
pnpm run verify       # prepares tmp/inputs/*.woff2, runs W vs R roundtrip, diagnostics, isolated bench workers, Chrome OTS -> results.json
```

---

## 4. Measured Results

### 4.1 WASM Binary Size Comparison

| Artifact | Stage | Raw (B) | Gzip-9 (B) | Brotli-11 (B) | Raw Δ vs Spike 1 |
| --- | --- | ---: | ---: | ---: | ---: |
| Spike 1 baseline (`skera` only) | pre-opt | 910,906 | 311,393 | 247,651 | — |
| Spike 1 baseline (`skera` only) | post `wasm-opt -Oz` | **852,740** | **312,652** | **248,921** | — |
| Spike 7A **WOFF2-only** (`wuff ["brotli"]` + `serde` + `cmap`) | pre-opt | 1,155,535 | 419,971 | 320,134 | +244,629 (+26.86%) |
| Spike 7A **WOFF2-only** (`wuff ["brotli"]` + `serde` + `cmap`) | post `wasm-opt -Oz` | **1,083,105** | **421,543** | **320,418** | **+230,365 (+27.01%)** |
| Spike 7A **WOFF1+WOFF2** (`wuff ["brotli", "z"]`) | pre-opt | 1,182,177 | 430,183 | 328,435 | +271,271 (+29.78%) |
| Spike 7A **WOFF1+WOFF2** (`wuff ["brotli", "z"]`) | post `wasm-opt -Oz` | **1,108,383** | **431,002** | **328,665** | **+255,643 (+29.98%)** |
| `wawoff2/build/decompress_binding.js` | npm pkg | 322,684 | 133,713 | 112,182 | — |
| `wawoff2/build/compress_binding.js` *(context)* | npm pkg | 948,640 | 378,301 | 332,380 | — |
| Spike 1 + `wawoff2` `decompress_binding.js` | combined | 1,175,424 | 446,365 | 361,103 | +322,684 (+37.84%) |

Key binary-size deltas (post `wasm-opt -Oz`):
- **WOFF1 (`wuff/z`, `flate2 1.2.0`) incremental cost**: **+25,278 B raw (+2.33%) / +9,459 B gzip-9 (+2.24%) / +8,247 B brotli-11 (+2.57%)** over WOFF2-only (`+26,642 B` raw pre-opt).
- **Added Spike 7A footprint vs `wawoff2/build/decompress_binding.js`**: even including `serde`/`serde_json` and the `cmap` scanner alongside `wuff` (`brotli-decompressor 6.4.2`), the WOFF2-only delta (`+230,365 B` raw / `+108,891 B` gzip-9 / `+71,497 B` brotli-11) is **−92,319 B raw (−28.61%) / −24,822 B gzip-9 (−18.56%) / −40,685 B brotli-11 (−36.27%)** smaller than `decompress_binding.js` alone (and **−7.85% raw / −5.56% gzip-9 / −11.27% brotli-11** smaller as a combined download).
- Just as in Spike 1, `wasm-opt -Oz` trims raw bytes by ~6.3% (`−72,430 B` WOFF2-only) while slightly growing gzip-9 (`+1,572 B`) and brotli-11 (`+284 B`).

### 4.2 Roundtrip Chrome OTS & Pipeline W vs R Comparison Matrix

| Font | Input WOFF2 (B) | Decoded SFNT W / R (B) | Decoded Tables Diff | Subset SFNT (B) | Subset WOFF2 (B) | Subset / WOFF2 Match | Chrome OTS W / R | W vs R Pixel Diff | Canvas Ink / Diff vs `serif` |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | ---: |
| `Pretendard-Regular` | 765,612 | 2,746,284 / 2,746,284 | 0 (byte-identical) | 14,200 | 6,488 | `true` / `true` | **PASS / PASS** | `wght400: 0 px` | 15,089 / 23,229 (12.76%) |
| `PretendardVariable` *(corpus)* | 2,057,544 | 6,759,764 / 6,759,764 | 0 (byte-identical) | 28,036 | 13,708 | `true` / `true` | **PASS / PASS** | `200/400/800: 0 px` | 15,084 / 23,227 (12.76%) |
| `PretendardVariable-official` *(v1.3.9 CDN)* | 2,057,688 | 6,759,764 / 6,759,776† | **0** (all 16 tables match) | 28,036 | 13,708 | `true` / `true` | **PASS / PASS** | `200/400/800: 0 px` | 15,084 / 23,227 (12.76%) |
| `NotoSansCJKkr-Regular` | 11,428,684 | 16,433,088 / 16,433,088 | 0 (byte-identical) | 8,248 | 5,576 | `true` / `true` | **PASS / PASS** | `wght400: 0 px` | 16,059 / 24,854 (13.66%) |
| `SourceHanSansKR-VF` | 3,633,240 | 8,891,720 / 8,891,720 | 0 (byte-identical) | 11,632 | 6,684 | `true` / `true` | **PASS / PASS** | `200/400/800: 0 px` | 13,744 / 23,504 (12.91%) |
| `FiraCode-Regular` | 103,240 | 289,600 / 289,600 | 0 (byte-identical) | 21,072 | 9,560 | `true` / `true` | **PASS / PASS** | `wght400: 0 px` | 10,836 / 15,614 (8.58%) |
| `SourceHanSans-VF` *(stress, 30.3 MiB)* | 14,285,816 | 31,778,556 / *failed* | — | 11,552 | 6,660 | — | **PASS** / *n/a* | — | 13,744 / 23,504 (12.91%) |
| `SF-Pro` *(stress, 22.1 MiB)* | 7,370,876 | 23,167,664 / 23,167,664 | — | 190,744 | 92,228 | — | **PASS** / *n/a* | — | 11,950 / 19,253 (10.58%) |
| `Pretendard-50char-reinput` *(diagnostics)* | 5,244 | 11,116 / — | — | 11,012 | 5,244 | — | **PASS** | — | 14,243 / 21,874 (12.02%) |

† `PretendardVariable-official.woff2`'s header declares `totalSfntSize = 6,759,776 B`, which is 12 B past the actual end of the last table (`6,759,764 B`). `wawoff2.decompress()` appends 12 trailing `0x00` padding bytes; `wuff` stops cleanly at `6,759,764 B`. Every SFNT header field and all 16 table directory entries, offsets, lengths, checksums, and SHA-256 hashes are **100% identical**, and both subset SFNT and final WOFF2 are SHA-256 identical.

### 4.3 Variable Axis (`gvar` / `CFF2`) & OpenType Feature Survival (Pipeline W)

| Font | Feature Check | Measured Result | Verdict |
| --- | --- | --- | --- |
| `PretendardVariable` *(corpus)* | `wght` 200 vs 800 (`font-synthesis: none`) | Canvas ink `7,791 → 16,793` (**2.155×**), diff `14,892 px` (9.31%); DOM diff `14,892 px` (12.19%); W vs R `0 px` at 200/400/800 | **PASS** |
| `PretendardVariable-official` *(CDN)* | `wght` 200 vs 800 (`font-synthesis: none`) | Canvas ink `7,791 → 16,793` (**2.155×**), diff `14,892 px` (9.31%); DOM diff `14,892 px` (12.19%); W vs R `0 px` at 200/400/800 | **PASS** |
| `SourceHanSansKR-VF` | `wght` 200 vs 800 (`font-synthesis: none`) | Canvas ink `5,167 → 16,370` (**3.168×**), diff `15,885 px` (9.93%); DOM diff `15,848 px` (12.97%); W vs R `0 px` at 200/400/800 | **PASS** |
| `SourceHanSans-VF` *(stress)* | `wght` 200 vs 800 (`font-synthesis: none`) | Canvas ink `5,167 → 16,370` (**3.168×**), diff `15,885 px` (9.93%); DOM diff `15,848 px` (12.97%) | **PASS** |
| `SF-Pro` *(stress)* | `wght` 200 vs 800 (`font-synthesis: none`) | Canvas ink `6,200 → 13,168` (**2.124×**), diff `13,175 px` (8.23%); DOM diff `13,175 px` (10.78%) | **PASS** |
| `FiraCode-Regular` | `liga`/`calt` on vs off (`"-> !== ==="`) | DOM diff `6,410 px` (7.15%); ink `4,762` (on) vs `2,639` (off) | **PASS** |
| `Pretendard-Regular` | `tnum` on vs off (`"11111"` vs `"88888"`) | `tnum: 1`: `196.563 vs 196.563 px` (**Δ = 0.000 px**); `tnum: 0`: `140.313 vs 194.063 px` (**Δ = 53.750 px**); diff `3,131 px` (7.92%) | **PASS** |
| `Pretendard-Regular` | `kern` on vs off (`"AV To"`) | `kern: 1`: `164.875 px` vs `kern: 0`: `174.125 px` (**Δ = −9.250 px**); diff `2,408 px` (6.09%) | **PASS** |

Retained OpenType tags matched Spike 1 exactly on every font:
- `Pretendard-*`: `GSUB` = `[calt, clig, dnom, frac, numr, ss01, tnum]`, `GPOS` = `[kern]`
- `NotoSansCJKkr-Regular` / `SourceHanSansKR-VF`: `GSUB` = `[calt, liga, locl]`, `GPOS` = `[kern]`
- `FiraCode-Regular`: `GSUB` = `[calt, dnom, frac, locl, numr, ss01]`, `GPOS` = `[]`

### 4.4 Decode Performance & Memory Peak (`node --expose-gc` Isolated Subprocesses)

#### Isolated Decode: `wuff` (`decode_woff2`) vs `wawoff2.decompress`

10 iterations per corpus font, 5 iterations per stress font:

| Font | Input WOFF2 (MiB) | Decoded SFNT (MiB) | `wuff` Cold / Med / Warm (ms) | `wawoff2` Cold / Med / Warm (ms) | `wuff` WASM Peak (MiB) | `wuff` RSS Peak (MiB) | `wawoff2` RSS Peak (MiB) | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `FiraCode-Regular` | 0.10 | 0.28 | 6.55 / 3.43 / 3.42 | 7.00 / 2.75 / 2.73 | 2.1 | 70.6 | 81.5 | 0 / 0 |
| `Pretendard-Regular` | 0.73 | 2.62 | 41.79 / 25.88 / 25.09 | 37.96 / 20.50 / 20.09 | 11.5 | 105.9 | 89.5 | 0 / 0 |
| `PretendardVariable` | 1.96 | 6.45 | 63.90 / 40.72 / 40.65 | 55.20 / 37.22 / 37.20 | 20.3 | 140.3 | 102.9 | 0 / 0 |
| `PretendardVariable-official` | 1.96 | 6.45 | 69.80 / 41.52 / 41.49 | 56.60 / 38.14 / 37.99 | 20.3 | 140.3 | 103.0 | 0 / 0 |
| `SourceHanSansKR-VF` | 3.46 | 8.48 | 65.91 / 41.11 / 40.65 | 68.05 / 48.27 / 48.20 | 26.4 | 147.0 | 115.3 | 0 / 0 |
| `NotoSansCJKkr-Regular` | 10.90 | 15.67 | 173.08 / 126.54 / 125.17 | 196.04 / 165.77 / 154.26 | 50.1 | 242.8 | 161.3 | 0 / 0 |
| `SF-Pro` *(stress)* | 7.03 | 22.09 | 186.55 / 123.14 / 122.03 | 165.02 / 123.13 / 122.85 | 62.3 | 230.3 | 156.9 | 0 / 0 |
| `SourceHanSans-VF` *(stress)* | 13.62 | 30.31 | **250.17 / 175.83 / 174.35** | **FAIL** | 80.3 | 322.0 | 199.1 | **0 / 5** (`ConvertWOFF2ToTTF failed`) |

Observations:
- On small/medium TTFs (0.1–2.0 MiB), `wuff` median decode is within `0.7–5.4 ms` (`1.09×–1.26×`) of Emscripten `wawoff2.decompress()`.
- On large CFF/CFF2 CJK fonts (`SourceHanSansKR-VF`, `NotoSansCJKkr-Regular`), `wuff` is **faster** (`1.17×` and `1.31×` median speedup).
- On `SourceHanSans-VF.woff2` (30.31 MiB decompressed SFNT, exceeding Google's 30 MiB `kDefaultMaxSize` limit in `wawoff2`), `wawoff2.decompress()` failed **5/5** while `wuff` (`MAX_OUTPUT_SIZE = 128 MiB`) succeeded **5/5** in `175.83 ms` median.
- Repeated `decode_woff2()` calls copy full SFNT buffers back across JS/WASM, inflating RSS in the isolated decode loop (e.g., `322.0 MiB` on `SourceHanSans-VF`). Keeping decoded SFNT inside WASM via `FontSession` removes this overhead.

#### `FontSession` Reuse (1 Decode + 15 Consecutive `subset()` Calls)

| Font | Mapped `cp` | Construct (ms) | Subset Iter 1 / Med (ms) | WASM Mem Base → Peak (MiB) | Plateau Iter | Growth After Iter 1 | RSS Base → Peak → PostFree (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `FiraCode-Regular` | 1,586 | 6.34 | 11.36 / 2.09 | 1.31 → 2.13 | **1** | **0 B** | 51.1 → 97.8 → 100.3 |
| `Pretendard-Regular` | 14,336 | 40.20 | 11.10 / 1.65 | 1.31 → 11.50 | **1** | **0 B** | 52.2 → 98.8 → 102.1 |
| `PretendardVariable` | 14,336 | 65.22 | 14.83 / 2.40 | 1.31 → 20.25 | **1** | **0 B** | 54.8 → 131.8 → 135.3 |
| `PretendardVariable-official` | 14,336 | 62.95 | 12.53 / 2.34 | 1.31 → 20.25 | **1** | **0 B** | 54.5 → 131.1 → 134.8 |
| `SourceHanSansKR-VF` | 23,185 | 62.52 | 12.48 / 1.49 | 1.31 → 26.44 | **1** | **0 B** | 57.6 → 133.1 → 138.5 |
| `NotoSansCJKkr-Regular` | 44,810 | 185.44 | 13.66 / 2.13 | 1.31 → 50.13 | **1** | **0 B** | 72.5 → 173.4 → 173.7 |
| `SF-Pro` *(stress)* | 9,116 | 179.83 | 11.91 / 1.86 | 1.31 → 62.25 | **1** | **0 B** | 64.8 → 171.0 → 173.5 |
| `SourceHanSans-VF` *(stress)* | 44,853 | 230.60 | 14.20 / 1.95 | 1.31 → 80.25 | **1** | **0 B** | 77.9 → 220.4 → 220.8 |

`FontSession` cut peak RSS sharply vs repeated `decode_woff2()` (`322.0 → 220.4 MiB` on `SourceHanSans-VF`, `242.8 → 173.4 MiB` on `NotoSansCJKkr-Regular`, `230.3 → 171.0 MiB` on `SF-Pro`) while achieving **0 B WASM memory growth** across all 15 subset iterations on **8/8** fonts.

### 4.5 Pre-Subsetted `.woff2` Re-Input & Edge-Case Diagnostics

Input: `Pretendard-50char-subset.woff2` (`5,244 B` WOFF2 → `11,116 B` SFNT, `50` mapped unique codepoints: `A-Z`, `0-9`, `안녕하세요가나다라마바사아자`).

| Case | Input / Request | `matched` / `missing` (`ratio`) | `missingCodepoints` | `emptySubset` / `subsetSfntBytes` | `warning` | Result |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Heavy miss | 200 req (50 match + 150 miss) | `50 / 150` (`0.75`) | 64 sample (`truncated: true`) | `false` / `11,012 B` (`5,244 B` WOFF2, Chrome OTS PASS) | `"Missing 150/200 requested codepoints (75.0%) ..."` | **PASS** |
| 2. Small miss | 55 req (50 match + 5 miss) | `50 / 5` (`0.0909`) | exact `[44033..44037]` (`truncated: false`) | `false` / `11,012 B` | `"Missing 5/55 requested codepoints (9.1%) ..."` | **PASS** |
| 3. Exact match | 50 req (50 match + 0 miss) | `50 / 0` (`0`) | `[]` (`truncated: false`) | `false` / `11,012 B` | `null` | **PASS** |
| 4. Empty intersection | 50 disjoint Hangul | `0 / 50` (`1.0`) | 50 (`truncated: false`) | `true` / `0 B` *(raw `subset()` probe: ok, `940 B`)* | `"Empty intersection: 0/50 requested codepoints matched ..."` | **PASS** |
| 5. Empty request | 0 req (`[]`) | `0 / 0` (`0`) | `[]` | `true` / `0 B` | `"Empty request: 0 codepoints requested."` | **PASS** |
| 6. SFNT passthrough | `Pretendard-Regular.ttf` (50 req) | `50 / 0` (`0`) | `[]` | `false` / `11,012 B` (`wasWoff2: false`, `decoded: 2,725,828 B`) | `null` | **PASS** |
| 7. Error handling | short / corrupt `wOF2` / bad magic / `wOFF` (WOFF2-only build) | — | — | rejected cleanly (no panic/trap) | exact JS error string | **PASS** |

---

## 5. Pitfalls / Edge Cases Found

1. **`wawoff2.decompress()` fails on 30 MiB+ fonts (`SourceHanSans-VF.woff2`):** Failed 5/5 with `Error: ConvertWOFF2ToTTF failed` on a `31,778,556 B` (`30.31 MiB`) SFNT; `wuff 0.2.10` (`MAX_OUTPUT_SIZE = 128 MiB`) handled it cleanly 5/5.
2. **Header `totalSfntSize` trailing padding mismatch (`PretendardVariable-official.woff2`):** Official v1.3.9 WOFF2 declares `totalSfntSize` 12 B past the last table end. `wawoff2` emits 12 zero-pad bytes; `wuff` trims cleanly to the real table end. Compare per-table hashes, not just full-file SHA-256, in regression tests.
3. **Avoid returning decoded SFNT buffers across the JS/WASM boundary in production:** Repeated `decode_woff2()` copies inflated peak RSS by ~60–102 MiB on large fonts compared to `FontSession` caching inside WASM.
4. **Raw `skera::subset_font()` succeeds on empty intersections (emitting a `940 B` stub font):** Guard with `cmap` intersection checks (as in `subset_with_diagnostics`) so users receive `emptySubset: true` and an actionable warning instead of emitting a useless `.notdef`-only webfont.
5. **WOFF2 decoding expands WASM linear memory to ~2.5–3× decoded SFNT size:** `SourceHanSans-VF` (`30.3 MiB` SFNT) peaked at `80.25 MiB` WASM linear memory (vs `32.13 MiB` for raw SFNT input in Spike 1) because `wuff` holds the compressed input, decompressed Brotli stream, and reconstructed SFNT concurrently during construction. Because WASM memory does not shrink, free short-lived worker instances if processing unusually huge Pan-CJK `.woff2` inputs in constrained CI containers.
6. **`wuff::WuffErr` exposes only `GenericError`:** Corrupt `wOF2` inputs return `"WuffErr::GenericError"` without detail; wrap with user-facing context (input file path, byte length, magic bytes) at the JS plugin layer.
7. **Always build WOFF1 separately as an opt-in feature flag** only if WOFF1 input is requested, though its marginal cost is tiny (`+25.3 KiB` raw / `+8.2 KiB` brotli-11).

---

## 6. Recommendation for MVP

1. **Adopt `wuff 0.2.10` (`default-features = false, features = ["brotli"]`) inside the single `skera` WASM module** instead of shipping `wawoff2/build/decompress_binding.js`. It is **smaller on disk and over the wire** (−92.3 KiB raw / −40.7 KiB brotli-11 vs `decompress_binding.js`), eliminates a separate Emscripten runtime for input decoding, matches `wawoff2.decompress()` **pixel-for-pixel (0 px diff)** and **subset-byte-for-byte (6/6)**, is **faster on large CJK CFF/CFF2 fonts**, and handles **30 MiB+ Pan-CJK fonts** that `wawoff2.decompress()` rejects.
2. **Ship WOFF2-only (`features = ["brotli"]`) by default**, optionally exposing WOFF1 (`features = ["brotli", "z"]`, `+8.2 KiB` brotli-11) only if user demand warrants legacy `.woff` input.
3. **Decode once per build asset with `FontSession`** so WOFF2 decompression, `cmap` indexing, and SFNT storage happen once inside WASM with zero-copy `FontRef` reuse across `unicode-range` chunks and minimal RSS overhead.
4. **Surface `cmap`-based missing-codepoint diagnostics as non-fatal build warnings** (and abort/skip emission cleanly on `emptySubset: true`) so developers accidentally feeding pre-subsetted `.woff2` files immediately see `missingCount`, `missingRatio`, and a sample of missing codepoints.
5. **Keep `wawoff2` (`compress_binding.js`) for WOFF2 output encoding** (per Spike 2) since `wuff` is decode-only.
