# Spike 3 Report — `read-fonts`/`skrifa` Metadata, CLS Fallback CSS & Variable Font Instancing

## 1. Verdict / Pass-Fail Summary

**Verdict: Conditional GO** — Ship `read-fonts` + `skrifa` metadata extraction + CJK-aware fallback CSS immediately; adopt **`skeravar 1.1.0` strictly gated to TrueType (`glyf`/`gvar`) variable fonts** while blocking/falling back for CFF2 variable fonts until `skeravar` fixes `head` bounding-box initialization and CFF2 `ItemVariationStore` instancing.

| Gate | Result | Summary |
| --- | --- | --- |
| `read-fonts 0.47.0` + `skrifa 0.50.0` metadata WASM crate | **PASS** | **93,931 B** raw / **45,088 B** gzip-9 / **38,096 B** brotli-11 post-`wasm-opt -Oz`; extracts all 5 corpus + 2 macOS fallback fonts (including `.ttc#0`) in **0.09–8.54 ms** |
| Auto-generated CJK-aware `@font-face` fallback CSS + Chrome CLS | **PASS (with key pitfalls)** | Hangul-weighted `Apple SD Gothic Neo` (`99.91%`): **0 px** height delta (**100%** reduction vs plain `1 px`), **0.000000** CLS; Latin-weighted on Korean fallback causes **0.025135–0.035597** CLS; naive `OS/2.xAvgCharWidth` on `Arial` (`187.28%`) explodes to **0.098458–0.104955** CLS (**6/6** paragraphs re-wrapped) |
| `skera 0.10.0` variable instancing check | **NO-GO (expected)** | Confirmed unimplemented: `src/fvar.rs:7` `//TODO: support partial-instancing`; `Plan::new` has no variation spec parameter |
| `skeravar 1.1.0` → `wasm32-unknown-unknown` build | **PASS** | Compiles cleanly with `default-features = false`; **1,288,842 B** raw post-`wasm-opt -Oz` (**+436,102 B / +51.14%** vs Spike 1's `skera 0.10.0` `852,740 B` baseline) |
| `PretendardVariable.ttf` (`glyf`/`gvar`) instancing + Chrome OTS | **PASS (6/6)** | All 6 variants pass Chrome 159 OTS with 0 errors; partial `wght=400:700` shrinks WOFF2 **29.39–32.15%**, static `wght=400` shrinks WOFF2 **60.72–64.46%**; exact Canvas + DOM pixel clamping verified (`0` diff) |
| `SourceHanSansKR-VF.otf` (`CFF2`) instancing + Chrome OTS | **FAIL (2/3)** | Uninstanced subset passes OTS (`load=true`), but **both** `wght=400:700` and `wght=400` **fail Chrome OTS** with `head: Bad x dimension in the font bounding box (32767, -32767)`; `CFF2` varstore is also copied verbatim without instancing |

Structured measurements: [results.json](results.json)

---

## 2. Environment & Exact Versions

| Component | Version / Value |
| --- | --- |
| OS / Arch | `darwin arm64` |
| `rustc` | `rustc 1.93.1 (01f6ddf75 2026-02-11)` (`wasm32-unknown-unknown`) |
| `wasm-pack` | `0.15.2` |
| `wasm-opt` (Binaryen) | `version 134` (`--enable-bulk-memory --enable-nontrapping-float-to-int`) |
| Node.js / pnpm | `v24.11.0` / `10.34.9` |
| Google Chrome | `159.0.8154.113` (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`) |
| Rust crates (`crate/`) | `read-fonts 0.47.0`, `skrifa 0.50.0`, `serde 1.0.230`, `serde_json 1.0.157`, `wasm-bindgen 0.2.131` |
| Rust crates (`crate-skeravar/`) | `skeravar 1.1.0` (`default-features = false`), `read-fonts 0.47.0`, `write-fonts 0.56.0`, `skrifa 0.50.0`, `wasm-bindgen 0.2.131` |
| npm packages | `playwright-core 1.66.1`, `wawoff2 2.0.1` |
| Font corpus (read-only) | `/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts` |
| System fallback fonts (read-only) | `/System/Library/Fonts/AppleSDGothicNeo.ttc` (face index `0`), `/System/Library/Fonts/Supplemental/Arial.ttf` |

---

## 3. Methodology & Reproducible Commands

- **`crate/` (`spike3-metadata-wasm`)**: Uses `FontRef::from_index(bytes, face_index)` so both single SFNTs and `.ttc` collections work. Extracts `name` (IDs `1, 2, 4, 16, 17` for exact `0x0409` / `0x0412` plus `skrifa::localized_strings` fallback), `head`, `OS/2`, `hhea`, `skrifa::metrics::Metrics` effective line metrics, `fvar` axes/named instances, and `skrifa::metrics::GlyphMetrics` advance-width means for:
  - `latinPlainAz` (`a..=z`, 26 chars)
  - `latinWeightedEn` (frequency-weighted `a..=z` + space, sum 1000)
  - `latinPangram` (`"The quick brown fox jumps over the lazy dog"`)
  - `hangulBasic14` (`"가나다라마바사아자차카타파하"`)
  - `hangulCommon` (90 unique high-frequency Hangul syllables)
  - `mixedKoEn` (`0.70 * hangulCommon + 0.20 * latinPlainAz + 0.10 * space`)
- **`scripts/css-fallback.mjs`**: Selects effective vertical metrics matching browser rules (`USE_TYPO_METRICS` -> `OS/2.typo`, else `hhea`), computes `size-adjust = (W_ratio / F_ratio) * 100`, and scales `ascent-override`, `descent-override`, and `line-gap-override` by `1 / (sizeAdjust / 100)`.
- **CLS test harness**: Subsets `Pretendard-Regular.ttf` to the article's **313** unique codepoints (`58,572 B` SFNT in `19.57 ms` → `26,520 B` WOFF2 in `135.48 ms`). Serves a 6-paragraph Korean + English article (`max-width: 640px`, `font-size: 18px`, `font-weight: 400`, `font-display: swap`) with **400 ms** delayed WOFF2 delivery, `PerformanceObserver({ type: 'layout-shift', buffered: true })` registered before body layout, and pre-/post-swap bounding-box + line-wrap measurements under both `line-height: normal` and `line-height: 1.6`.
- **`crate-skeravar/` (`spike3-skeravar-wasm`)**: Mirrors Spike 1's web-font subsetting policy (`DEFAULT_DROP_TABLES`, all scripts, `DEFAULT_LAYOUT_FEATURES` + `liga/calt/tnum/kern/ccmp/locl/mark/mkmk/ss01`, `name` IDs `0..=6, 16, 17, 25`, languages `0x0409`/`0x0412`) plus `skeravar::parse_instancing_spec`. Tests `PretendardVariable.ttf` (full charset & deterministic **500-codepoint** Korean+ASCII subset) and `SourceHanSansKR-VF.otf` (500-codepoint subset) across uninstanced, `wght=400:700`, and `wght=400`.
- **Chrome verification**: Renders `"안녕하세요 가나다 0123 Hello"` at weights `200`, `400`, `700`, `900` (`@font-face { font-weight: 100 900; }`, `font-synthesis: none`) on both Canvas 2D and integer-height `display: block` (`height: 92px`) DOM elements, checking OTS/CDP/console errors and pairwise pixel diffs.

```bash
cd spikes/spike-3-metadata-instancing
pnpm install
pnpm run build:wasm   # builds crate/ and crate-skeravar/ + runs wasm-opt -Oz -> tmp/wasm-sizes.json
pnpm run run          # runs Task 1, Task 2 (CLS), Task 3 (instancing + CFF2) -> results.json
```

---

## 4. Measured Results

### 4.1 Task 1 — Extracted Font Metadata (`read-fonts 0.47.0` + `skrifa 0.50.0`)

| Font | Fmt | Glyphs | UPEM | `name` ID 1 (`0x0409` / `0x0412` or fallback) | `usWeightClass` / `usWidthClass` | `USE_TYPO_METRICS` (eff. source) | `OS/2` typo (asc / desc / gap) | `hhea` (asc / desc / gap) | `OS/2` win (asc / desc) | `fvar` Axes (instances) | Extract (ms) |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- | --- | --- | ---: |
| `Pretendard-Regular.ttf` | `glyf` | 14,716 | 2048 | `Pretendard` / — | 400 / 5 | `true` (`OS/2.typo`) | 1949 / -494 / 0 | 1950 / -494 / 0 | 1949 / 494 | — (0) | 4.25 |
| `PretendardVariable.ttf` | `glyf` | 14,757 | 2048 | `Pretendard Variable` / — | 400 / 5 | `true` (`OS/2.typo`) | 1950 / -494 / 0 | 1950 / -494 / 0 | 1950 / 494 | `wght 45..930` (def `400`, 9) | 1.55 |
| `NotoSansCJKkr-Regular.otf` | `CFF ` | 65,535 | 1000 | `Noto Sans CJK KR` / `Noto Sans CJK KR` | 400 / 5 | `false` (`hhea`) | 880 / -120 / 0 | 1160 / -288 / 0 | 1160 / 288 | — (0) | 7.25 |
| `SourceHanSansKR-VF.otf` | `CFF2` | 24,973 | 1000 | `Source Han Sans KR VF` / `본고딕 KR VF` | **250** / 5 | `false` (`hhea`) | 880 / -120 / 0 | 1160 / -288 / 0 | 1160 / 288 | `wght 250..900` (def `250`, 7) | 1.07 |
| `FiraCode-Regular.ttf` | `glyf` | 2,030 | 1950 | `Fira Code` / — | 400 / 5 | `true` (`OS/2.typo`) | 1800 / -600 / 0 | 1800 / -600 / 0 | 1800 / 600 | — (0) | 0.09 |
| `AppleSDGothicNeo.ttc#0` | `CFF ` | 18,662 | 1000 | `Apple SD Gothic Neo` (Mac/fallback; ID 16 `0x0412`: `Apple SD 산돌고딕 Neo`) | 400 / 5 | `false` (`hhea`) | 900 / -300 / 0 | 900 / -300 / 0 | 900 / 300 | — (0) | 8.54 |
| `Arial.ttf` | `glyf` | 3,381 | 2048 | `Arial` / — | 400 / 5 | `false` (`hhea`) | 1491 / -431 / 307 | 1854 / -434 / 67 | 1854 / 434 | — (0) | 0.11 |

Note on `name` ID 17: `SourceHanSansKR-VF.otf` reports `ExtraLight` for both `0x0409` and `0x0412`, matching its default `wght=250` (`usWeightClass=250`, `fsSelection=0x0000`). `FiraCode-Regular.ttf` reports `isMonospace: true`.

#### Advance Width Comparison: `OS/2.xAvgCharWidth` vs `skrifa::GlyphMetrics`

| Font | UPEM | `OS/2.xAvgCharWidth` (units / em) | `latinPlainAz` (units / em) | `latinWeightedEn` (units / em) | `latinPangram` (units) | `hangulBasic14` / `hangulCommon` (units / em) | `space` (units) | `mixedKoEn` (units / em) | `xAvg / latinW` | `xAvg / hangul` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `Pretendard-Regular.ttf` | 2048 | 1693 (`0.82666`) | 1036.85 (`0.50627`) | 916.13 (`0.44733`) | 955.16 | 1770 (`0.86426`) | 514 | 1497.77 (`0.73133`) | **1.848×** | 0.9565× |
| `PretendardVariable.ttf` | 2048 | 1693 (`0.82666`) | 1036.85 (`0.50627`) | 916.13 (`0.44733`) | 955.16 | 1770 (`0.86426`) | 514 | 1497.77 (`0.73133`) | **1.848×** | 0.9565× |
| `NotoSansCJKkr-Regular.otf` | 1000 | 979 (`0.97900`) | 530.23 (`0.53023`) | 465.94 (`0.46594`) | 481.51 | 920 (`0.92000`) | 220 | 772.45 (`0.77245`) | **2.1011×** | 1.0641× |
| `SourceHanSansKR-VF.otf` | 1000 | 944 (`0.94400`) | 494.38 (`0.49438`) | 438.24 (`0.43824`) | 453.26 | 920 (`0.92000`) | 220 | 764.88 (`0.76488`) | **2.1541×** | 1.0261× |
| `FiraCode-Regular.ttf` | 1950 | 1200 (`0.61538`) | 1200 (`0.61538`) | 1200 (`0.61538`) | 1200 | — (0/90) | 1200 | — | 1.0000× | — |
| `AppleSDGothicNeo.ttc#0` | 1000 | 847 (`0.84700`) | 471.81 (`0.47181`) | 422.49 (`0.42249`) | 440.21 | 865 (`0.86500`) | 263 | 726.16 (`0.72616`) | **2.0048×** | 0.9792× |
| `Arial.ttf` | 2048 | 904 (`0.44141`) | 1002.58 (`0.48954`) | 904.46 (`0.44163`) | 942.44 | — (0/90) | 569 | — | 0.9995× | — |

Key finding: CJK fonts average `xAvgCharWidth` across all glyphs (dominated by full-width Hangul/Han), yielding **1.85×–2.15×** the font's actual weighted Latin width. Dividing Pretendard's `xAvgCharWidth / upem` (`0.82666`) by Arial's (`0.44141`) produces **`size-adjust: 187.28%`**, whereas `skrifa`'s Latin-weighted ratio yields **`101.29%`**.

### 4.2 Task 2 — Auto-Generated `@font-face` Fallback CSS & Real Chrome CLS

#### Computed Metric Overrides for `Pretendard-Regular.ttf` (`OS/2.typo`: `1949 / -494 / 0` over `2048`)

| Target Fallback | Strategy | `size-adjust` | `ascent-override` | `descent-override` | `line-gap-override` |
| --- | --- | ---: | ---: | ---: | ---: |
| `Apple SD Gothic Neo` | **Hangul (`hangulCommon`)** | **99.91%** | **95.25%** | **24.14%** | **0.00%** |
| `Apple SD Gothic Neo` | Mixed Ko/En (70/20/10) | 100.71% | 94.49% | 23.95% | 0.00% |
| `Apple SD Gothic Neo` | Latin (`latinWeightedEn`) | 105.88% | 89.88% | 22.78% | 0.00% |
| `Apple SD Gothic Neo` | Naive `OS/2.xAvgCharWidth` | 97.60% | — | — | — |
| `Arial` | `skrifa` Latin (`latinWeightedEn`) | 101.29% | 93.95% | 23.81% | 0.00% |
| `Arial` | Naive `OS/2.xAvgCharWidth` | **187.28%** | 50.82% | 12.88% | 0.00% |

Generated CSS (recommended macOS Hangul-weighted fallback + Latin-weighted cross-platform example):

```css
@font-face {
  font-family: 'Pretendard';
  src: url('/fonts/pretendard-article.woff2?delay=400') format('woff2');
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}

/* Hangul-weighted (recommended for Korean pages with CJK fallback) */
@font-face {
  font-family: 'Pretendard Fallback Hangul';
  src: local('Apple SD Gothic Neo Regular'), local('Apple SD Gothic Neo');
  size-adjust: 99.91%;
  ascent-override: 95.25%;
  descent-override: 24.14%;
  line-gap-override: 0.00%;
}

/* Latin-weighted (for Latin fallback — note mixed-script line-box union caveat below) */
@font-face {
  font-family: 'Pretendard Fallback Arial Latin';
  src: local('Arial');
  size-adjust: 101.29%;
  ascent-override: 93.95%;
  descent-override: 23.81%;
  line-gap-override: 0.00%;
}
```

#### Real Chrome `local()` Font Resolution Sanity Check

| `local(...)` Name Tested (`size-adjust: 100%`) | Plain Width (px) | `local()` Width (px) | `serif` Width (px) | Matches Plain? |
| --- | ---: | ---: | ---: | --- |
| `local('Apple SD Gothic Neo')` *(system name)* | 420.456 | 492.761 | 492.761 | **NO** (falls back to `serif`!) |
| `local('Apple SD Gothic Neo Regular')` *(full name)* | 420.456 | 420.456 | 492.761 | **YES** |
| `local('AppleSDGothicNeo-Regular')` *(PostScript)* | 420.456 | 420.456 | 492.761 | **YES** |
| `local('Arial')` | 615.047 | 615.047 | 657.506 | **YES** |

#### Real Chrome FOUT CLS Measurements (400 ms Delay, 1280×900, `webBefore=false` / `webAfter=true` on all 14 runs)

**`line-height: normal`** (measures combined line-box + line-wrap shift):

| Case | CLS Score | Shifts | Article Height (before → after) | Δ Height (px) | Summary Top (before → after) | Re-wrapped Paragraphs | vs Plain Baseline |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Case A: Plain `Apple SD Gothic Neo` | `0.000000` | 0 | 656 → 657 | +1.00 | 704 → 705 | 0 / 6 | baseline |
| **Case B: `Apple` (Hangul-weighted)** | **`0.000000`** | **0** | **657 → 657** | **0.00** | **705 → 705** | **0 / 6** | **height Δ -100%** |
| Case B-Mixed: `Apple` (70/20/10) | `0.000000` | 0 | 657 → 657 | 0.00 | 705 → 705 | 0 / 6 | height Δ -100% |
| Case B-Latin: `Apple` (Latin-weighted, 105.88%) | `0.025135` | 1 | 733 → 657 | -76.00 | 781 → 705 | 2 / 6 | worse (+75 px Δ) |
| Case C: Plain `Arial` | `0.010056` | 1 | 689 → 657 | -32.00 | 737 → 705 | 0 / 6 | baseline |
| Case D: `Arial` (`skrifa` Latin, 101.29%) | `0.019883` | 1 | 718 → 657 | -61.00 | 766 → 705 | 0 / 6 | CLS +97.72% (see pitfall #3) |
| Case D-Naive: `Arial` (`xAvgCharWidth`, 187.28%) | **`0.098458`** | 1 | 935 → 657 | -278.00 | 983 → 705 | **6 / 6** | **CLS +879.10% (9.8× worse)** |

**`line-height: 1.6`** (fixed line-height isolates horizontal line-wrap shift):

| Case | CLS Score | Shifts | Article Height (before → after) | Δ Height (px) | Re-wrapped Paragraphs | vs Plain Baseline |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Case A: Plain `Apple SD Gothic Neo` | `0.000000` | 0 | 861.52 → 861.52 | 0.00 | 0 / 6 | baseline |
| **Case B: `Apple` (Hangul-weighted)** | **`0.000000`** | **0** | **861.52 → 861.52** | **0.00** | **0 / 6** | **0 px** |
| Case B-Mixed: `Apple` (70/20/10) | `0.000000` | 0 | 861.52 → 861.52 | 0.00 | 0 / 6 | 0 px |
| Case B-Latin: `Apple` (Latin-weighted, 105.88%) | `0.035597` | 1 | 963.91 → 861.52 | -102.39 | 2 / 6 | worse |
| Case C: Plain `Arial` | `0.015922` | 1 | 906.31 → 861.52 | -44.79 | 0 / 6 | baseline |
| Case D: `Arial` (`skrifa` Latin, 101.29%) | `0.015574` | 1 | 906.31 → 861.52 | -44.79 | 0 / 6 | **CLS -2.19%** |
| Case D-Naive: `Arial` (`xAvgCharWidth`, 187.28%) | **`0.104955`** | 1 | 1191.08 → 861.52 | -329.56 | **6 / 6** | **CLS +559.18% (6.6× worse)** |

On macOS, `Pretendard-Regular` (`95.17% / 24.12% / 0%` = `119.29%`) and `Apple SD Gothic Neo` (`90% / 30% / 0%` = `120.0%`) already nearly match natively, so Case A only shifts by `1 px` (`CLS = 0`) and Case B eliminates even that `1 px` (`Δ = 0 px`). By contrast, applying a Latin-derived `size-adjust` (`105.88%`) to a Korean fallback creates **0.025–0.036** CLS and re-wraps 2/6 paragraphs; naive `OS/2.xAvgCharWidth` on `Arial` (`187.28%`) creates **0.098–0.105** CLS (at Google's "Needs Improvement" threshold of 0.1) and re-wraps all 6/6 paragraphs.

### 4.3 Task 3 — `skera 0.10.0` vs `skeravar 1.1.0` WASM Binary Size & Instancing

#### `skera 0.10.0` Instancing Status (Source Verification)

Official `skera 0.10.0` does **not** implement partial or full variable instancing:
- `src/fvar.rs:7`: `//TODO: support partial-instancing`
- `src/lib.rs:996`: `//TODO: skip fvar table when all axes are pinned`
- `src/lib.rs:1114`: `// TODO: when instancing, calculate delta value and set new varidx to NO_VARIATIONS_IDX if all axes are pinned`
- `src/lib.rs:1480`: `// TODO: add more tags with dependencies for instancing`
- `src/lib.rs:1505`: `//TODO: drop var tables during instancing when all axes are pinned`
- `Plan::new(...)` accepts only `input_gids, input_unicodes, font, flags, drop_tables, layout_scripts, layout_features, name_ids, name_languages` (no variation/instancing spec parameter).

#### WASM Binary Size Comparison (`opt-level="z"`, `lto=true`, `cgu=1`, `panic=abort`, `strip=true`)

| Crate | Stage | Raw (bytes) | Gzip-9 (bytes) | Brotli-11 (bytes) | Δ vs Spike 1 `skera` (raw / gzip / brotli) | Build / Opt (ms) |
| --- | --- | ---: | ---: | ---: | --- | ---: |
| `spike3-metadata-wasm` (`read-fonts`+`skrifa`+`serde_json`) | Pre `wasm-opt` | 100,077 | 45,654 | 38,568 | — | 18,548.9 |
| `spike3-metadata-wasm` | Post `wasm-opt -Oz` | **93,931** | **45,088** | **38,096** | — | 187.5 |
| Spike 1 `skera 0.10.0` *(baseline)* | Pre `wasm-opt` | 910,906 | 311,393 | 247,651 | baseline | 27,800 |
| Spike 1 `skera 0.10.0` *(baseline)* | Post `wasm-opt -Oz` | 852,740 | 312,652 | 248,921 | baseline | 1,000 |
| `spike3-skeravar-wasm` (`skeravar 1.1.0`, `default-features=false`) | Pre `wasm-opt` | 1,381,090 | **481,237** | **372,465** | +470,184 (+51.62%) / +169,844 (+54.54%) / +124,814 (+50.40%) | 29,495.8 |
| `spike3-skeravar-wasm` | Post `wasm-opt -Oz` | **1,288,842** | 488,801 | 379,743 | **+436,102 (+51.14%)** / +176,149 (+56.34%) / +130,822 (+52.56%) | 1,206.2 |

As in Spike 1, `wasm-opt -Oz` shrinks raw `.wasm` (`-92,248 B` / `-6.68%` for `skeravar`), while slightly growing gzip-9 (`+7,564 B`) and brotli-11 (`+7,278 B`). `metadata-wasm` shrank across all three metrics (`raw -6.14%`, `gzip -1.24%`, `brotli -1.22%`).

#### `PretendardVariable.ttf` Instancing Sizes (Original: `6,739,336 B`, `14,757` glyphs)

| Variant | Charset (glyphs) | Spec | TTF / SFNT (B) | WOFF2 (B) | TTF Red. vs Full Var | WOFF2 Red. vs Full Var | WOFF2 Red. vs Orig | `skeravar` (ms) | `wawoff2` (ms) | Post Tables / `fvar` |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `full-var` | Full (14,757) | `(none)` | 6,558,148 | 2,023,888 | 0.00% | 0.00% | 69.97% | 81.60 | 8,313.34 | `STAT, fvar, gvar` (`wght 45..930`, 9 inst) |
| `full-partial-400-700` | Full (14,757) | `wght=400:700` | 4,856,532 | 1,373,268 | **25.95%** | **32.15%** | 79.62% | 354.86 | 5,815.91 | `STAT, fvar, gvar` (`wght 400..700`, 4 inst) |
| `full-static-400` | Full (14,757) | `wght=400` | 2,950,432 | 719,204 | **55.01%** | **64.46%** | 89.33% | 212.35 | 2,674.99 | `STAT` only (no `fvar`/`gvar`) |
| `sub500-var` | 500 cp (615) | `(none)` | 222,956 | 91,272 | 0.00% | 0.00% | 98.65% | 5.26 | 350.61 | `STAT, fvar, gvar` (`wght 45..930`, 9 inst) |
| `sub500-partial-400-700` | 500 cp (615) | `wght=400:700` | 170,088 | 64,444 | **23.71%** | **29.39%** | 99.04% | 21.99 | 276.94 | `STAT, fvar, gvar` (`wght 400..700`, 4 inst) |
| `sub500-static-400` | 500 cp (615) | `wght=400` | 104,720 | 35,852 | **53.03%** | **60.72%** | 99.47% | 13.69 | 131.38 | `STAT` only (no `fvar`/`gvar`) |

#### Real Chrome 159 OTS & Weight-Clamping Verification (`PretendardVariable.ttf`, `font-synthesis: none`)

| Variant | OTS Clean | Load OK | Canvas Ink (`200 / 400 / 700 / 900`) | Canvas Diff (`200v400 / 400v700 / 700v900 / 200v900`) | DOM Diff (`200v400 / 400v700 / 700v900 / 200v900`) | `static400` vs `fullVar400` (Canvas / DOM) |
| --- | --- | --- | --- | --- | --- | --- |
| `full-var` | **PASS** | YES | 5,982 / 7,947 / 11,353 / 13,435 | 7,465 / 8,171 / 6,812 / 12,265 | 7,465 / 8,171 / 6,812 / 12,265 | — |
| `full-partial-400-700` | **PASS** | YES | 7,947 / 7,947 / 11,387 / 11,387 | **0** / 8,165 / **0** / 8,165 | **0** / 8,165 / **0** / 8,165 | — |
| `full-static-400` | **PASS** | YES | 7,947 / 7,947 / 7,947 / 7,947 | **0 / 0 / 0 / 0** | **0 / 0 / 0 / 0** | **0 / 0** |
| `sub500-var` | **PASS** | YES | 5,982 / 7,947 / 11,353 / 13,435 | 7,465 / 8,171 / 6,812 / 12,265 | 7,465 / 8,171 / 6,812 / 12,265 | — |
| `sub500-partial-400-700` | **PASS** | YES | 7,947 / 7,947 / 11,387 / 11,387 | **0** / 8,165 / **0** / 8,165 | **0** / 8,165 / **0** / 8,165 | — |
| `sub500-static-400` | **PASS** | YES | 7,947 / 7,947 / 7,947 / 7,947 | **0 / 0 / 0 / 0** | **0 / 0 / 0 / 0** | **0 / 0** |

Every single Canvas and DOM pixel-diff assertion passed identically with `0` OTS, console, page, or CDP errors. Notice `700` ink is `11,387` (vs `11,353` uninstanced) — a negligible 34 px delta from `gvar` tuple re-normalization (`F2Dot14` rounding) — while clamping at `200==400` and `900==700` and `static400==fullVar400` are all exact `0`-pixel diffs.

#### `SourceHanSansKR-VF.otf` (`CFF2` VF, Original `8,891,720 B`, 500-cp Subset)

| Variant | Spec | OTF (B) | WOFF2 (B) | `skeravar` (ms) | `wawoff2` (ms) | Variation Tables | `fvar` Axis | Chrome OTS | Exact Error |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- |
| `shs-sub500-var` | `(none)` | 128,276 | 49,920 | 9.51 | 237.34 | `CFF2, HVAR, STAT, VVAR, avar, fvar` | `wght 250..900` | **PASS** | *(none; inks `200:4010 / 400:7453 / 700:10993 / 900:13019`)* |
| `shs-sub500-partial-400-700` | `wght=400:700` | 127,476 | 49,800 | 11.27 | 209.63 | `CFF2, HVAR, STAT, avar, fvar` | `wght 400..700` | **FAIL** | `OTS parsing error: head: Bad x dimension in the font bounding box (32767, -32767)` |
| `shs-sub500-static-400` | `wght=400` | 122,556 | 48,916 | 4.41 | 177.20 | `CFF2, STAT` | *(dropped)* | **FAIL** | `OTS parsing error: head: Bad x dimension in the font bounding box (32767, -32767)` |

**Root cause confirmed in `skeravar 1.1.0` source:**
1. **`head` bounding-box corruption (`skeravar-1.1.0/src/head.rs:20-34, 66-123`)**: `HeadMaxpInfo::default()` initializes `x_min = i16::MAX (32767)`, `x_max = -32767`, `y_min = i16::MAX`, `y_max = -32767`. For CFF2 fonts (no `glyf`/`loca`), `get_instance_glyphs_contour_points` returns early without populating `head_maxp_info`, yet `impl Subset for Head` still overwrites `head`'s bounding box whenever `!plan.normalized_coords.is_empty()` — causing Chrome OTS to reject every instanced CFF2 font.
2. **No CFF2 outline instancing (`skeravar-1.1.0/src/cff/subset.rs:677-691`)**: `skeravar` copies the `CFF2` `ItemVariationStore` verbatim without instantiating or re-normalizing deltas (note the tiny 0.24% / 2.01% WOFF2 size drop — only `VVAR`/`HVAR`/`avar`/`fvar` shrunk or vanished). Even if `head` were patched, `wght=400:700` and `wght=400` on CFF2 fonts would remain corrupt/uninstanced.

---

## 5. Pitfalls / Edge Cases Found

1. **Naive `OS/2.xAvgCharWidth` breaks CJK → Latin fallback CSS:** CJK fonts include Hangul/Han in `xAvgCharWidth`, giving `Pretendard → Arial` a `187.28%` `size-adjust` and **0.098–0.105 CLS** (6/6 paragraphs re-wrapped, ~9.8× worse than plain Arial).
2. **Latin-weighted `size-adjust` breaks Korean fallbacks:** Using `latinWeightedEn` on `Apple SD Gothic Neo` (`105.88%`) creates **0.025–0.036 CLS** and re-wraps 2/6 paragraphs on a font that otherwise has `0.000` CLS.
3. **Mixed-script CSS line-box union under `line-height: normal`:** When `Arial` handles Latin glyphs (with `ascent-override: 93.95%`, `descent-override: 23.81%`, `line-gap-override: 0%` at `101.29%` → scaled `95.16% / 24.12%`) and unscaled `Apple SD Gothic Neo` (`90% / 30%`) handles Korean glyphs on the same line, Chrome sizes the line box to `max(95.16%, 90%) + max(24.12%, 30%) = 125.16%`, taller than plain `Pretendard` (`119.29%`) or `Arial + Apple` (`123.80%`). Under explicit `line-height: 1.6`, that line-box inflation disappears (`CLS` drops `-2.19%` vs plain Arial).
4. **macOS `src: local('Apple SD Gothic Neo')` fails silently in Chrome:** It does not match the Regular face and falls back to `serif` (`492.761 px` vs `420.456 px`). Always emit `local('Apple SD Gothic Neo Regular'), local('AppleSDGothicNeo-Regular')` (or include both before any generic alias).
5. **`USE_TYPO_METRICS = false` on Adobe/Google CJK fonts:** `NotoSansCJKkr-Regular.otf` and `SourceHanSansKR-VF.otf` both have `sTypo` (`880 / -120`, total `1000`) != `hhea` (`1160 / -288`, total `1448`) and `USE_TYPO_METRICS = false`. Reading `sTypo` unconditionally would understate line-box height by **44.80% em** (`100%` vs `144.8%`); always mirror browser selection (`USE_TYPO_METRICS` → `OS/2.typo`, else `hhea`).
6. **`SourceHanSansKR-VF.otf` defaults to `wght=250` (`ExtraLight`), not `400`:** `OS/2.usWeightClass = 250` and `name` ID 17 = `ExtraLight`; fallback/metric extraction tools should not assume default weight is `400`.
7. **`skeravar 1.1.0` adds +436 KiB raw (+51.14%) over `skera 0.10.0`:** Worth paying only if variable font instancing is enabled, or shipped as a lazy/optional WASM module.
8. **`skeravar 1.1.0` corrupts CFF2 variable fonts on instancing:** Fails Chrome OTS via uninitialized `head` bbox `(32767, -32767)` and leaves `CFF2` varstore uninstanced.
9. **DOM subpixel Y-rounding artifact in visual test harnesses:** Unrounded block heights (`91.1875 px`) shift the 4th stacked element by `+0.5625 px`, creating false ~3,736 px pixel diffs when comparing identical glyphs. Using integer `height: 92px; display: block;` eliminates the noise completely (`0` diff).

---

## 6. Recommendation for MVP

1. **Ship `read-fonts` + `skrifa` metadata extraction immediately** (either inside the core WASM bundle or as a ~94 KiB raw / 38 KiB brotli helper). Extract `USE_TYPO_METRICS`, `hhea` vs `OS/2.typo`, `fvar` axes/defaults, and `skrifa::GlyphMetrics` advance widths per script (`hangulCommon` + `latinWeightedEn`).
2. **Generate script-matched fallback CSS — never naive `OS/2.xAvgCharWidth`:**
   - For Korean/CJK fallback fonts (e.g., `Apple SD Gothic Neo`, `Malgun Gothic`), use **Hangul-weighted** (or mixed Ko/En) `size-adjust` and emit Full/PostScript names in `local(...)` (`local('Apple SD Gothic Neo Regular'), local('AppleSDGothicNeo-Regular')`).
   - Recommend explicit `line-height` (e.g., `1.5–1.6`) when pairing Latin fallback metrics with system CJK fonts to avoid the mixed-script line-box union expansion.
3. **Gate `skeravar 1.1.0` variable instancing behind outline format detection (`glyf`/`gvar` only):**
   - For **TrueType variable fonts (`PretendardVariable.ttf`)**, `skeravar 1.1.0` is production-ready in WASM: partial instancing (`wght=400:700`) cuts WOFF2 **29.4–32.2%** and static pinning (`wght=400`) cuts WOFF2 **60.7–64.5%** with 0 OTS errors and exact Chrome weight clamping.
   - For **CFF2 variable fonts (`SourceHanSansKR-VF.otf`)**, **reject or bypass instancing** (run subset-only without variation spec) until upstream `skeravar` fixes `head.rs` extrema handling and implements CFF2 `ItemVariationStore` instancing.
4. **Decide bundle split by feature flag:** Keep `skera 0.10.0` (853 KiB raw / 249 KiB brotli) as the lean default subsetter if users do not opt into instancing, or offer `skeravar 1.1.0` (+436 KiB raw / +131 KiB brotli) as the opt-in/Node build-time engine (where WASM download size is irrelevant and 60%+ font WOFF2 savings dominate).
