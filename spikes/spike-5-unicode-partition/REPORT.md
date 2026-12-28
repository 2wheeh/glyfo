# Spike 5 Report — Korean/CJK `unicode-range` Partitioning Strategy Simulation & `SubsetChunkPlan`

## 1. Verdict / Pass-Fail Summary

**Verdict: GO — Ship `hangul-frequency` (`balanced` default, `fine` & `coarse` presets) with unified `SubsetChunkPlan`**

Across 10 realistic Korean web corpora (1,239–2,532 non-control chars each), **language-block + KS X 1001 frequency-tiered partitioning (`S2`)** cuts initial-render transferred bytes by **69%–76%** and HTTP requests by **63%–89%** compared to naive Unicode-order splitting (`S1`), **beats `cn-font-split` v8 by 53%–58% transferred KB** (with 2.4–3.0× higher glyph efficiency), and **comes within 9.1% of Google Fonts' live production `Noto Sans KR` slicing** (`S2-Fine`: **168.57 KB / 15.77% eff** vs Google Fonts: **154.52 KB / 15.72% eff**) while producing **38% smaller CSS** (59.26 KB vs 95.34 KB) and covering **100%** of Pretendard's 14,336 mapped codepoints (vs 1,316 uncovered by Google Fonts' `Noto Sans KR` ranges).

| Criterion | Result | Key Evidence |
| --- | --- | --- |
| 10 realistic Korean web corpora | **PASS** | `samples/01..10-*.txt` (1,239–2,532 chars, SaaS, blog, news, UI, e-commerce, legal, API docs, forum jamo, fintech, mixed CJK) |
| Live Google Fonts `Noto Sans KR` baseline | **PASS** | 124 slices fetched (`96` active on Pretendard, `28` skipped, `1,316` Pretendard cps uncovered); saved to `data/google-fonts-kr-ranges.json` |
| `cn-font-split` v8.0.0 actual baseline | **PASS** | 71 slices, **1,842.21 KB** actual `.woff2` disk sizes (`265 ms`); saved to `data/cn-font-split-ranges.json` |
| Pure-TS SFNT `cmap` parser parity | **PASS** | Exact **14,336** mapped codepoints on `Pretendard-Regular.ttf` (matches Spike 2 `read-fonts` count; excludes `U+0000` `.notdef`) |
| WOFF2 calibration + real chunk sizing | **PASS** | Within-block linear fits `R² = 0.9855–0.9978`; cross-block linear model fails (`R² = 0.0423`, `MAPE = 45.22%`), so all strategy results use **exact `skera + wawoff2` encoding** |
| Unified `SubsetChunkPlan` + tests | **PASS** | `pnpm run typecheck` (0 errors) and `pnpm test` (**8/8 passed**) |

**Recommended MVP default dynamic strategy:** `hangul-frequency` with **`preset: 'balanced'`** (**62 chunks**, mean **11.3 req / 186.00 KB / 13.35% eff**, p90 **13.4 req / 226.91 KB**), exposing **`'coarse'`** (**42 chunks**, **7.5 req / 187.76 KB** — lowest request count & CSS size) and **`'fine'`** (**101 chunks**, **18.5 req / 168.57 KB / 15.77% eff** — lowest dynamic bytes). When page text is statically known, `mode: 'static'` achieves **24.39 KB mean (1 req, 100% eff)** — **6.9×–7.7× smaller** than dynamic splitting.

Structured data: [results.json](results.json) · [google-fonts-kr-ranges.json](data/google-fonts-kr-ranges.json) · [cn-font-split-ranges.json](data/cn-font-split-ranges.json)

---

## 2. Environment & Exact Versions

| Component | Version / Value |
| --- | --- |
| Platform / Arch | `darwin-arm64` |
| Node.js / pnpm / Bun | `v24.11.0` / `10.34.9` / `1.3.9` |
| Rust / `wasm-pack` | `rustc 1.93.1 (01f6ddf75 2026-02-11)` / `wasm-pack 0.15.2` |
| npm packages | `cn-font-split 8.0.0`, `wawoff2 2.0.1`, `typescript 5.9.3`, `tsx 4.23.16`, `@types/node 22.20.8` |
| Primary fixture (read-only) | `Pretendard-Regular.ttf` (`2,725,828 B`, **14,336** mapped codepoints, **0** Hanja) |
| Supplemental Hanja fixture (read-only) | `NotoSansCJKkr-Regular.otf` (CID-keyed CFF, used **only** for Hanja calibration reference) |

---

## 3. Methodology & Reproducible Commands

- **Zero-leakage Korean frequency tiering ([hangul-freq.ts](src/hangul-freq.ts)):**
  - All **2,350** KS X 1001 Hangul syllables (`가`..`힝`) are decoded programmatically from EUC-KR (`0xB0..0xC8 × 0xA1..0xFE`) via `TextDecoder('euc-kr')`.
  - **Tier 1 (`hangul-ksx1001-high`, 500 syllables):** curated high-frequency modern Korean syllables (particles, endings, copula, core Sino-Korean & everyday/UI morphemes modeled on general NIKL/Sejong corpus distributions, independent of `samples/*.txt`), topped up to 500 by the Jamo unigram model.
  - **Tier 2 (`hangul-ksx1001-mid`, 1,000 syllables) & Tier 3 (`hangul-ksx1001-low`, 850 syllables):** curated upper-mid seed boost (`+0.85`) plus deterministic Jamo unigram log-probability model (`score(L) + score(V) + score(T)`).
  - **Extended Hangul (`hangul-extended`, 8,822 syllables):** remaining `U+AC00..D7A3` in codepoint order for compact tail `unicode-range` descriptors.
  - **Script isolation:** `latin-basic` (ASCII + common web punctuation `·`, `₩`, `“”`, `—`, `…`, `©`, `®`, `€`, `™`, etc.), `latin-ext`, `hangul-jamo`, `hanja`, `kana`, `cjk-punct-fullwidth`, `greek-cyrillic`, `symbols-ui`, and `symbols-other` (isolating Pretendard's 385 PUA glyphs).
- **WASM build isolation:** `scripts/simulate.ts` builds `spikes/spike-1-wasm-ots/crate` into gitignored `tmp/pkg` with `CARGO_TARGET_DIR=.../tmp/target` and `-- --locked`, leaving `spikes/spike-1-wasm-ots/` untouched.
- **Browser matching simulation:** Implements **CSS Fonts Level 4 reverse-order `@font-face` matching** (iterates declared chunks last-to-first so overlapping slices such as Google Fonts' `latin` + `#119..#117` or `cn-font-split`'s overlapping ranges behave exactly as Chrome resolves them).
- **Control characters & percentiles:** C0 (`U+0000..0x001F`) and C1 (`U+007F..0x009F`) are filtered out prior to sample analysis. `p90` uses R-7 linear interpolation across `N = 10` samples.

### Reproducible Commands

```bash
cd spikes/spike-5-unicode-partition
pnpm install
pnpm run typecheck
pnpm test
pnpm run simulate
```

---

## 4. Measured Results

### 4.1 10 Korean Web Text Sample Corpus Statistics

| Sample | Non-Ctrl Chars | Unique CPs | Mapped (Pretendard) | Unmapped | Unique Hangul (Ext) | Tier 1 Token Cov. | KS X 1001 Token Cov. | Jamo / Hanja / Kana (uniq) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `01-landing-page` | 1,843 | 361 | 361 | 0 | 290 (0) | 92.9% | 100.0% | 0 / 0 / 0 |
| `02-tech-blog` | 2,532 | 337 | 337 | 0 | 250 (0) | 93.8% | 100.0% | 0 / 0 / 0 |
| `03-news-article` | 1,418 | 323 | 323 | 0 | 261 (0) | 95.1% | 100.0% | 0 / 0 / 0 |
| `04-dashboard-ui` | 2,353 | 284 | 283 | 1 (`▾`) | 209 (0) | 91.1% | 100.0% | 0 / 0 / 0 |
| `05-ecommerce` | 1,818 | 363 | 363 | 0 | 296 (0) | 92.4% | 100.0% | 0 / 0 / 0 |
| `06-legal-tos` | 2,060 | 282 | 282 | 0 | 237 (0) | 95.0% | 100.0% | 0 / 0 / 0 |
| `07-api-docs` | 2,228 | 203 | 203 | 0 | 117 (0) | 95.1% | 100.0% | 0 / 0 / 0 |
| `08-community-forum` | 1,555 | 341 | 341 | 0 | 262 (4) | 87.0% | 99.5% | 12 / 0 / 0 |
| `09-fintech-ui` | 1,239 | 216 | 215 | 1 (`▾`) | 169 (0) | 92.7% | 100.0% | 0 / 0 / 0 |
| `10-mixed-cjk` | 1,506 | 390 | 340 | 50 (Hanja) | 233 (0) | 93.4% | 100.0% | 0 / 50 / 34 |

*(Note: Tier 1's 500 syllables alone cover **87.0%–95.1%** of all Hangul tokens across all 10 realistic corpora, and KS X 1001 covers **99.5%–100.0%** — with only colloquial `08-community-forum` hitting 4 extended syllables: `뷁`, `쀍`, `햏`, `뜌`.)*

### 4.2 WOFF2 Byte Calibration & Cross-Check Accuracy

Per-block OLS regression (`woff2Bytes = overheadBytes + bytesPerGlyph × glyphCount`) measured via `skera` WASM + `wawoff2`:

| Script Block | Source Font | Sample Sizes | Overhead (B) | B / Glyph | R² | MAE (B) | MAPE |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| `ascii-latin` | `Pretendard-Regular.ttf` | 30, 80, 150, 250, 400 | 2,495.7 | 58.00 | 0.9913 | 612.8 | 9.36% |
| `hangul` | `Pretendard-Regular.ttf` | 30, 80, 150, 250, 400 | 2,172.6 | 92.95 | 0.9928 | 957.1 | 8.57% |
| `kana` | `Pretendard-Regular.ttf` | 30, 80, 150, 184 | 1,412.0 | 70.26 | 0.9956 | 260.0 | 4.32% |
| `symbols-jamo` | `Pretendard-Regular.ttf` | 30, 80, 150, 250, 400 | 2,845.8 | 55.01 | 0.9855 | 764.3 | 9.98% |
| `hanja` *(ref)* | `NotoSansCJKkr-Regular.otf` (CID CFF) | 30, 80, 150, 250, 400 | 3,032.4 | 461.04 | 0.9978 | 2,451.0 | 4.71% |

*(Pretendard-Regular.ttf maps **0** Hanja codepoints; the `NotoSansCJKkr-Regular.otf` row is a supplemental CID CFF reference only.)*

**Cross-checks:**

| Comparison | Chunks | R² | MAE (B) | MAPE | Max Err | Total Actual KB | Total Pred KB | Ratio |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Linear model vs actual `skera+wawoff2` (S1/S2/`cn` slices) | 642 | 0.0423 | 5,570.8 | 45.22% | 232.78% | 8,290.20 | 11,733.13 | 1.415× |
| Linear model vs `cn-font-split` slices (`skera+wawoff2`) | 71 | 0.1730 | 9,215.5 | 45.14% | 68.89% | 1,488.70 | 2,127.66 | 1.429× |
| Linear model vs Google Fonts slices (`skera+wawoff2`) | 96 | -0.4232 | 3,988.2 | 40.61% | 108.35% | 975.01 | 1,342.44 | 1.377× |
| `cn-font-split` actual disk vs `skera+wawoff2` | 71 | 0.7388 | 5,098.6 | 16.74% | 60.87% | 1,842.21 | 1,488.70 | 0.808× |

**Why the linear model overpredicts by ~1.41× across real chunks:**
- Within each calibration pool, evenly spaced glyphs span diverse outlines and lose cross-glyph compression, inflating slope (e.g., `ascii-latin` blended ASCII with simpler Greek/Cyrillic, so `greek-cyrillic-2` is only `4,288 B` for 203 glyphs = **21.1 B/glyph** while `predicted = 14,270 B`, **3.33× high**; meanwhile `latin-basic-0` is `14,416 B` for 146 glyphs = **98.7 B/glyph**, **0.76× underpredicted**).
- For reference, the linear model estimated Google Fonts mean/p90 at **185.92 / 222.44 KB**, versus actual `skera+wawoff2` **154.52 / 189.76 KB** (+20% bias).
- Because `skera + wawoff2` runs fast in-process, **every strategy figure below uses exact measured WOFF2 bytes** (except `Baseline-B-CnFontSplit`, which reports actual `cn-font-split` `.woff2` disk sizes alongside an encoder-normalized row).

### 4.3 Full Strategy Comparison (10 Korean Web Samples)

| Strategy | Total Chunks | Build KB | CSS KB | Mean Req | Med Req | P90 Req | Mean KB | Med KB | P90 KB | Mean Eff % | P90 Eff % |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `S1-60` (naive Unicode) | 60 | 923.00 | 13.90 | 44.1 | 44.0 | 46.2 | 700.31 | 693.55 | 741.10 | 2.88% | 3.30% |
| `S1-100` (naive Unicode) | 100 | 991.82 | 21.88 | 63.1 | 64.0 | 68.3 | 650.92 | 656.64 | 707.51 | 3.35% | 3.74% |
| `S1-120` (naive Unicode) | 120 | 1,015.31 | 25.86 | 69.1 | 70.5 | 75.6 | 607.47 | 619.50 | 671.20 | 3.67% | 4.02% |
| **`S2-Fine`** (`hangul-frequency`) | 101 | 1,015.60 | 59.26 | 18.5 | 18.5 | 21.7 | **168.57** | 169.38 | **200.78** | **15.77%** | 17.90% |
| **`S2-Balanced`** (`hangul-frequency`) | 62 | 950.83 | 51.19 | **11.3** | 11.5 | **13.4** | **186.00** | 181.63 | **226.91** | 13.35% | 15.27% |
| **`S2-Coarse`** (`hangul-frequency`) | 42 | **911.43** | **46.79** | **7.5** | 8.0 | **9.3** | 187.76 | 183.49 | 233.73 | 12.56% | 15.48% |
| `S2-GoogleInspired` | 86 | 993.50 | 56.24 | 16.0 | 16.0 | 19.4 | 175.73 | 174.11 | 213.18 | 14.74% | 16.87% |
| `Baseline-A-GoogleFonts` *(projected)* | 96 | 975.01 | 95.34 | 15.5 | 15.0 | 21.1 | 154.52 | 153.52 | 189.76 | 15.72% | 20.17% |
| `Baseline-B-CnFontSplit` *(actual `.woff2`)* | 71 | 1,842.21 | 59.98 | 11.0 | 10.5 | 15.1 | 399.23 | 392.70 | 481.33 | 5.24% | 6.11% |
| `Baseline-B-CnFontSplit-SkeraNorm` | 71 | 1,488.70 | 59.98 | 11.0 | 10.5 | 15.1 | 298.02 | 294.84 | 355.28 | 5.24% | 6.11% |
| `Static-Oracle` *(1-chunk lower bound)* | 1 | — | — | 1.0 | 1.0 | 1.0 | 24.39 | 24.93 | 27.27 | 100.00% | 100.00% |

### 4.4 Per-Sample Highlights (Requests / Transferred KB)

| Sample | `S1-100` | `S2-Coarse` | `S2-Balanced` | `S2-Fine` | `S2-GoogleInsp.` | `GoogleFonts` | `cn-font-split` (actual) | `Static-Oracle` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `01-landing-page` | 62 / 636.9K | 8 / 209.5K | 13 / 220.9K | 21 / 193.7K | 18 / 200.5K | 16 / 173.0K | 11 / 406.7K | 1 / 27.1K |
| `03-news-article` | 61 / 630.6K | 6 / 158.6K | 10 / 169.1K | 16 / 144.0K | 15 / 164.8K | 13 / 125.7K | 9 / 349.7K | 1 / 25.7K |
| `04-dashboard-ui` | 61 / 629.3K | 6 / 143.4K | 9 / 144.4K | 15 / 133.2K | 12 / 125.8K | 14 / 152.5K | 12 / 427.7K | 1 / 24.3K |
| `07-api-docs` *(ASCII-heavy)* | 53 / 548.8K | **4 / 95.0K** | 7 / 112.5K | 11 / 95.3K | 10 / 103.4K | 11 / 130.2K | 7 / 288.7K | 1 / 18.3K |
| `08-community-forum` *(jamo + 4 ext)* | 68 / 704.9K | 12 / 298.0K | 17 / 281.2K | 28 / 264.3K | 23 / 261.5K | 21 / 202.9K | 16 / 551.5K | 1 / 26.5K |
| `09-fintech-ui` *(compact UI)* | 55 / 569.3K | 6 / 170.1K | 10 / 171.3K | 15 / 135.3K | 13 / 143.3K | 12 / 115.6K | 10 / 356.0K | 1 / 18.7K |
| `10-mixed-cjk` *(Kana + 50 Hanja)* | 68 / 701.2K | 8 / 181.8K | **11 / 174.8K** | 19 / 177.0K | 16 / 178.2K | 22 / 188.3K | 15 / 473.5K | 1 / 25.5K |

- **Where `S2` beats Google Fonts outright:** `04-dashboard-ui` (`S2-GoogleInspired`: 125.8K vs 152.5K, **-17.5%**), `07-api-docs` (`S2-Coarse`: **4 req / 95.0K** vs 11 req / 130.2K, **-27.0% KB / -64% req**), and `10-mixed-cjk` (`S2-Balanced`: **11 req / 174.8K** vs 22 req / 188.3K, **-7.2% KB / -50% req**).
- **Hardest workload:** `08-community-forum` (colloquial Korean + 12 jamo + 4 extended Hangul syllables `뷁, 쀍, 햏, 뜌`) triggers tail chunks across every strategy, highlighting the ~25–30% gap vs Google's real-corpus co-occurrence clustering (`202.9K` vs `S2-Fine` `264.3K`).

---

## 5. Pitfalls / Edge Cases Found

1. **`cn-font-split` v8.0.0 duplicates 13,650 codepoints across chunks:** Emitted 71 slices sum to **27,987** codepoints for a font with only **14,336** mapped glyphs (plus `U+0000` `.notdef`). Every Hangul slice repeats ~195 symbol/punctuation glyphs, and the final declared slice (`#70`) bundles **2,325 glyphs (160.8 KB)** including ASCII — triggered on **10/10** samples under CSS Fonts L4 reverse-order matching! Even after encoder-normalizing with `skera + wawoff2`, its total build is **1,488.70 KB** (+56.6% larger than `S2-Balanced`'s 950.83 KB).
2. **`Pretendard-Regular.ttf` maps 0 Hanja and 385 PUA glyphs:** Unmapped Hanja (50 chars in `10-mixed-cjk`) and `▾` (`U+25BE`, 1 char in `04-dashboard-ui` / `09-fintech-ui`) fall back cleanly to system fonts. Isolating PUA into `symbols-other` prevents standard pages from ever fetching them.
3. **Google Fonts `Noto Sans KR` overlaps slices & omits 1,316 Pretendard codepoints:** 252 codepoints appear in multiple Google slices (e.g. `latin` overlapping `#119..#117`), requiring **CSS Fonts Level 4 reverse-order matching** for accurate simulation. Google's CSS is also **95.34 KB uncompressed** (vs 46.79–59.26 KB for `S2`).
4. **C0/C1 control characters (`U+000D` `\r`, `\n`) must be excluded** before matching sample text against `unicode-range` blocks; otherwise stray control chars can artificially trigger the `latin` fallback slice.
5. **Linear bytes/glyph models break across heterogeneous CJK/Latin/Greek chunks:** Composite glyphs, outline complexity, and Brotli cross-glyph sharing create a 4.7× spread (`21 B/glyph` Greek/Cyrillic vs `99 B/glyph` basic Latin). Always report real encoded bytes when evaluating chunk plans.

---

## 6. Recommendation for MVP & `SubsetChunkPlan` Design

### Recommended Partitioning Defaults

| Use Case | Mode & Strategy | Chunks | Mean Req | Mean KB | Eff % |
| --- | --- | ---: | ---: | ---: | ---: |
| Statically known text (marketing, SSG, SPA shell) | `mode: 'static'` | 1 | **1.0** | **24.4** | **100%** |
| **Default dynamic CJK web app** | `dynamic` / `hangul-frequency` (`balanced`) | 62 | **11.3** | **186.0** | 13.4% |
| Low-request / minimal-CSS dynamic app | `dynamic` / `hangul-frequency` (`coarse`) | 42 | **7.5** | 187.8 | 12.6% |
| Lowest-bytes dynamic app (slow cellular) | `dynamic` / `hangul-frequency` (`fine`) | 101 | 18.5 | **168.6** | **15.8%** |

*(Future v1.1 enhancement: replacing the curated + Jamo-weight KS X 1001 ordering with an empirical NIKL/Sejong full-syllable frequency table — or optional co-occurrence clustering for Tier 1/2 — should close the remaining ~9% gap vs Google Fonts without inflating CSS size.)*

### Unified `SubsetChunkPlan` Architecture ([chunk-plan.ts](src/chunk-plan.ts))

- Single discriminated union (`StaticChunkPlanOptions | DynamicChunkPlanOptions`) passed to `buildSubsetChunkPlan(...)` returns a canonical `SubsetChunkPlan` (`version: 1`, `mode`, `strategy`, `preset?`, `totalCodepoints`, `chunkCount`, `chunks`, deterministic SHA-256 `cacheKey`).
- Every `SubsetChunk` carries sorted deduplicated `codepoints`, canonical merged `unicodeRange`, 12-char `contentHash`, and deterministic `fileName` (`<base>.<id>.<hash>.<ext>`).
- Companion helpers cover CSS emission (`renderFontFaceCss` with `font-display`, `size-adjust`, `ascent-override`, `descent-override`, `line-gap-override`, and custom `resolveUrl`), CSS `unicode-range` formatting/parsing (including wildcards), and structural verification (`validateChunkPlan` checking zero loss, zero overlap, ascending order, and range parity).
- Verified via [chunk-plan.test.ts](src/chunk-plan.test.ts): **8/8 tests passing**, covering KS X 1001 exactness (`500 + 1,000 + 850 + 8,822 = 11,172`), `Pretendard-Regular.ttf` 14,336 codepoint validation across all 7 strategy configs, determinism/`cacheKey` stability, empty/invalid input guards, and corruption detection.
