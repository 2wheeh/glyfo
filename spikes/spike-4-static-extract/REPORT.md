# Spike 4 Report — Character Extraction Timing: Source Scan vs Vite `generateBundle`

## 1. Verdict / Pass-Fail Summary

**Overall Verdict: GO — Use `generateBundle` (`enforce: 'post'`, `order: 'post'`) + SCC placeholder-based hash rewrite.**

| Criterion | Target | Measured | Result |
| --- | --- | --- | --- |
| Live coverage (HTML, UI, used i18n, CSS escapes, JS escapes, `extraChars`, `unicodeRanges`) | 100% captured across A1, A2, B | **100%** in A1, A2, B (Vite 8 & Vite 7), and B-stripped | **PASS** |
| Bloat elimination: A1 vs A2 vs B | Quantify comment, dead-code & unused-i18n bloat | **A1**: +236 Hangul (**+236.00%**), +209 total (**+92.07%**) vs B. **A2**: +103 Hangul (**+103.00%**), +76 total (**+33.48%**) vs B. **B**: **0** comment / dead-code / unused-i18n Hangul chars | **PASS** |
| Escape decoding & merge policy | JS (`\uXXXX`, `\u{XXXXX}`, pairs), CSS hex+ws, HTML entities, sorted dedupe, invalid range rejection | All valid cases decoded; 6/6 invalid ranges rejected; lone surrogates rejected; spanning range `U+D7F0-E005` stripped surrogates with warning | **PASS** |
| Stale CSS hash pitfall reproduced | Confirm mutating `cssAsset.source` leaves stale hash | Unfixed B vs B2 changed `.woff2` & CSS bytes while keeping identical CSS filenames on **both** Vite 8 (Rolldown) & Vite 7 (Rollup) | **PASS** |
| Fixed CSS/JS hash rewrite (incl. cyclic chunks & sourcemaps) | Zero broken refs, zero stale refs, zero leftover `.ttf`, CSS filename hash === disk SHA-256 | **PASS** on Vite 8 (Rolldown `1.6.0`), Vite 8 `sourcemap: true`, and Vite 7 (Rollup `4.71.1`); 0 stale refs, 0 broken refs | **PASS** |
| Vite 8 (Rolldown) vs Vite 7 (Rollup) parity | Compare extraction sets & hook ordering | **Exact 0-codepoint diff** between Vite 8 and Vite 7; identical hook timing (`index.html` appears only in `generateBundle` `order: 'post'`) | **PASS** |

---

## 2. Environment & Exact Versions

- **Runtime / Package Manager:** Node `v24.11.0`, `pnpm 10.34.9`, `darwin-arm64`
- **Bundlers (primary + parity):**
  - `vite 8.4.6` (`rolldown 1.6.0`, `lightningcss 1.33.0`, `@vitejs/plugin-react 6.4.0`)
  - `vite7` alias: `vite 7.3.8` (`rollup 4.71.1`, `esbuild 0.28.2`, `plugin-react-v5` -> `@vitejs/plugin-react 5.2.0`)
- **App Stack:** `react 19.3.1`, `react-dom 19.3.1`, `typescript 5.9.3`, `@types/react 19.3.4`, `@types/react-dom 19.3.0`
- **Font Fixture (read-only, not committed):**
  - Path: `/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts/Pretendard-Regular.ttf`
  - Size: `2,725,828` bytes
  - SHA-256: `6d0af5258997aec7354a6e340fc2325ba321c410ca48b3af858c8c3d6e92a324`
  - Mapped `cmap` codepoints (pure-JS Format 12 reader): **14,336**
- **Subset Asset Payload:** Clearly labeled deterministic content-hashed stub (`SKERA_SPIKE4_DETERMINISTIC_WOFF2_STUB_V1`) derived from `fontSha256` + sorted `cmap`-filtered codepoints. Real `skera-wasm`/`wawoff2` binary encoding was already benchmarked in Spikes 1 & 2; this stub guarantees byte/hash changes whenever extracted codepoints change while keeping Spike 4 self-contained with zero WASM build step.

---

## 3. Methodology & Reproducible Commands

Sample app in [app/](./app/) uses 10 mutually disjoint Hangul sentinel buckets (verified programmatically in [scripts/test.mjs](./scripts/test.mjs)):

- `htmlOnly` (7): `index.html` `<title>` & `<meta name="description">`
- `unusedI18nOnly` (47): unreferenced keys in `app/src/i18n/ko.json`
- `deadImportedOnly` (29): `deadDevBanner` (guarded by `if (import.meta.env.DEV)`) + `/*#__PURE__*/ pureUnusedDiagnostic()` imported in `App.tsx`
- `deadUnrefOnly` (27): `unreferencedLegacyManual` in `app/src/unused.ts` (never imported)
- `licenseCommentOnly` (8): `/*! @license 저법칙 끅늣댇땟뚸 */` in `app/src/escape-cases.ts`
- `commentOnly` (125): `//`, `/* */`, `/** JSDoc */`, and nested template expression comment in `app/src/escape-cases.ts`
- `cssEscapeOnly` (1): `content: "\00D759 ";` (`흙`) in `app/src/styles.css` (alongside `"★"`, `"\2605"`, `"\AC00"`, `"\00B098 "`, `"\b2e4\2022"`)
- `jsEscapeOnly` (3): `'\uD7A3'` (`힣`) and `JSON.parse('"\\uD6C8\\uBBFC"')` (`훈민`), plus `'\u{1F600}'` (`😀`) and `'\uD83D\uDE80'` (`🚀`)
- `extraCharsB2Only` (2): `"똠똡"` added in B2 variant (`extraChars: "0123456789가나다똠똡"` vs B `"0123456789가나다"`)
- `unicodeRangeHangulOnly` (16): `U+AC01-AC10` (`각갂갃간갅갆갇갈갉갊갋갌갍갎갏감`) from `unicodeRanges: ["U+0020-007E", "U+AC00-AC10"]`
- Lazy route split: `React.lazy(() => import('./components/LazyBanner'))` with `LazyBanner.css` also referencing `@fonts/Pretendard-Regular.ttf` to force an async CSS asset referenced in the entry JS preload table (`__vite__mapDeps`).

### Reproducible Commands

```bash
cd spikes/spike-4-static-extract
pnpm install
pnpm run typecheck
pnpm test
```

All build outputs write to `out/` (gitignored). Full machine-readable measurements are recorded in [results.json](./results.json).

---

## 4. Measured Results

### 4.1 Extraction Comparison (A1 vs A2 vs B)

| Approach | Extract Time | Build Time | Total cp | `Pretendard` cmap Mapped | Hangul cp | Extra Total vs B | Extra Hangul vs B | Total Bloat % | Hangul Bloat % |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **A1** Raw Source Scan | 0.714 ms | 149.25 ms | 436 | 434 (+100.93%) | 336 | +209 | +236 | **+92.07%** | **+236.00%** |
| **A2** Comment-Stripped Source Scan | 1.187 ms | 48.71 ms | 303 | 301 (+39.35%) | 203 | +76 | +103 | **+33.48%** | **+103.00%** |
| **B** `generateBundle` (Vite 8 Rolldown) | 15.429 ms | 75.18 ms | **227** | **216** (0%) | **100** | 0 | 0 | 0% | 0% |
| **B** `generateBundle` (Vite 8, comments stripped) | 32.616 ms | 89.35 ms | 227 | 216 (0%) | 100 | 0 | 0 | 0% | 0% |
| **B** `generateBundle` (Vite 7 Rollup) | 10.938 ms | 225.78 ms | **227** | **216** (0%) | **100** | 0 | 0 | 0% | 0% |

*Real glyph bloat (filtered against `Pretendard-Regular.ttf` `cmap`, 14,336 mapped codepoints):* **A1** maps **434** glyphs (+218 / **+100.93%** vs B), **A2** maps **301** glyphs (+85 / **+39.35%** vs B), and **B** maps **216** glyphs.

*Raw codepoints before merging `extraChars` + `unicodeRanges`:* A1 = 415 (320 Hangul, 2 astral), A1 without escape decode = 405 (313 Hangul, 0 astral), B (Vite 8 & 7) = 211 (84 Hangul, 2 astral), B without escape decode = 182 (82 Hangul, 2 astral).

### 4.2 Exact Bloat & Delta Breakdown (Reconciled to 0 Codepoints)

| Bucket | Sentinel Count | In A1 | In A2 | In B (Vite 8 & 7) |
| --- | ---: | :---: | :---: | :---: |
| `commentOnly` (`//`, `/* */`, `/** */`, nested `${}`) | 125 | 125/125 | **0/125** | **0/125** |
| `licenseCommentOnly` (`/*! @license */`) | 8 | 8/8 | **0/8** | **0/8** |
| `unusedI18nOnly` (`ko.json` unused keys) | 47 | 47/47 | 47/47 | **0/47** |
| `deadImportedOnly` (`import.meta.env.DEV` + `PURE`) | 29 | 29/29 | 29/29 | **0/29** |
| `deadUnrefOnly` (dead on disk) | 27 | 27/27 | 27/27 | **0/27** |
| **Sum of Hangul bloat vs B** | **236** | **+236** | **+103** | **0** |
| Double-escaped `\uXXXX` in `react-dom` XML regex (non-Hangul) | 27 | 0/27 | 0/27 | **27/27** |
| **Net total delta vs B** | — | **+209** | **+76** | **0** |

Every Hangul char in A1/A2 excess reconciles identically (`125 + 8 + 47 + 29 + 27 = 236` for A1; `47 + 29 + 27 = 103` for A2). The reason total bloat (`+209` / `+76`) is 27 lower than Hangul bloat (`+236` / `+103`) is that `react-dom`'s bundled attribute-name validation regex contains 27 unique double-escaped non-Hangul `\uXXXX` codepoints (`U+00C0`, `U+00D6`, ..., `U+FFFD`) not present in `app/src/`.

### 4.3 Escape Decoding & Merge Policy Verification

- **JS escapes (`decodeJsUnicodeEscapes`)**:
  - Source A1/A2: decoded `1` astral (`\u{1F600}`), `1` surrogate pair (`\uD83D\uDE80`), `4` BMP (`\uAC00\uB098\uB2E4`, `\uD7A3`), `2` double-escaped BMP (`JSON.parse('"\\uD6C8\\uBBFC"')` -> `훈민`).
  - Bundle B (Vite 8 & 7): minifiers constant-folded `\uAC00\uB098\uB2E4`, `\uD7A3`, `\u{1F600}`, `\uD83D\uDE80` to literal UTF-8, leaving `JSON.parse(\`"\\uD6C8\\uBBFC"\`)` double-escaped (plus 1 BMP escape and 49 double-escaped React regex hits = 51 `doubleEscapedBmp` matches total). Strict single-escape parity (`includeDoubleEscaped: false`) correctly ignores `\\uD6C8`, showing why a targeted/documented policy is needed for `JSON.parse` strings vs regex strings.
- **CSS escapes (`decodeCssEscapes`)**:
  - Source A1/A2: decoded 6 escapes (`\2605`, `\AC00`, `\00B098 `, `\00D759 `, `\b2e4`, `\2022`).
  - Bundle B (Vite 8 `lightningcss` & Vite 7 `esbuild`): **0** escapes left in emitted CSS because both minifiers unescape CSS `content:` rules to literal UTF-8 (`"★"`, `"가"`, `"나"`, `"흙"`, `"다•"`). Keep `decodeCssEscapes` enabled for `cssMinify: false` or preserved escapes.
- **Merge policy (`mergeCodepoints`)**:
  - Valid merge (`extraChars` + `unicodeRanges` + spanning `U+D7F0-E005` + wildcard `U+260?`): **0 errors**, **2 warnings** (lone high surrogate `U+D800` rejected; `2,048` surrogate codepoints excluded from `U+D7F0-E005`), strictly sorted & deduplicated.
  - Invalid ranges: **6/6 rejected** (`AC00-AC10` missing `U+`, `U+GGGG` bad hex, `U+A?00` non-trailing `?`, `U+AC10-AC00` start > end, `U+110000` > `U+10FFFF`, `U+D800-DFFF` pure surrogate range).
- **Lexer preservation (A2)**: URLs (`https://example.com/a//b`, `http://cdn.example.kr/v1//font`), comment-like strings (`'prefix /* not a comment */ suffix'`, `"inline // not a comment"`, `'escaped quote \' // still string'`), nested templates with inner real comment, regex literals (`/\/\/test\//g`, `/\/\*keep\*\//`, `/[/]test/`), division (`100 / 4 / 5`), and JSX apostrophe text (`<p>It's safe // remove-me`) all passed.

### 4.4 CSS Hash Mutation Pitfall vs SCC Placeholder Fix (B vs B2)

| Variant | Bundler | `Pretendard-Regular` `.woff2` (B -> B2) | `LazyBanner.css` (filename vs disk SHA-256) | `index.css` (filename vs disk SHA-256) | `index.js` changed? | Stale Refs |
| --- | --- | --- | --- | --- | :---: | ---: |
| **Unfixed** | Vite 8 | `539596c0` -> `3ef43c98` | B: `DN88AFUY` vs `4d6b43f0` (**STALE**) <br> B2: `DN88AFUY` vs `64dcd139` (**STALE**) | B: `CcJgEtfH` vs `43bce899` (**STALE**) <br> B2: `CcJgEtfH` vs `764764be` (**STALE**) | No | Stale |
| **Fixed** | Vite 8 | `539596c0` -> `3ef43c98` | B: `4d6b43f0` === `4d6b43f0` <br> B2: `64dcd139` === `64dcd139` | B: `43bce899` === `43bce899` <br> B2: `764764be` === `764764be` | Yes (`67128bc5` -> `47e6ff89`) | **0** |
| **Unfixed** | Vite 7 | `539596c0` -> `3ef43c98` | B: `BFDBJfRw` vs `871eaf23` (**STALE**) <br> B2: `BFDBJfRw` vs `ed72dd3c` (**STALE**) | B: `Ck2ysNsP` vs `740be01f` (**STALE**) <br> B2: `Ck2ysNsP` vs `bd11b464` (**STALE**) | No | Stale |
| **Fixed** | Vite 7 | `539596c0` -> `3ef43c98` | B: `871eaf23` === `871eaf23` <br> B2: `ed72dd3c` === `ed72dd3c` | B: `740be01f` === `740be01f` <br> B2: `bd11b464` === `bd11b464` | Yes (`9a53cab1` -> `611ce614`) | **0** |

*Sourcemap build (Vite 8 `sourcemap: true`):* passed 100% integrity checks — both `.js.map` assets were renamed (`LazyBanner-DVPvCAon.js.map` -> `LazyBanner-89f042f1.js.map`, `index-D2OJ1Jt7.js.map` -> `index-82b55753.js.map`) with matching `//# sourceMappingURL=` comments and updated `"file"` fields inside the maps.

### 4.5 Hook Ordering: Why `renderChunk` Cannot Replace `generateBundle`

| Hook & Order | Vite 8 (Rolldown) | Vite 7 (Rollup) | Can see final CSS + `index.html` + `__vite__mapDeps`? |
| --- | --- | --- | :---: |
| `renderChunk` (`default`) | `chunk.fileName` = `assets/index-!~{000}~.js`, `hasMapDeps: false` | `chunk.fileName` = `assets/index-!~{001}~.js`, `hasMapDeps: false` | **No** |
| `generateBundle` (`default`) | Final `.js`/`.css`/`.ttf` present, **`hasIndexHtml: false`** | Final `.js`/`.css`/`.ttf` present, **`hasIndexHtml: false`** | **No** |
| `generateBundle` (`enforce: 'post'`, `order: 'post'`) | All `.js`/`.css`/`.ttf` + **`index.html` present** | All `.js`/`.css`/`.ttf` + **`index.html` present** | **Yes** |

### 4.6 Minified JS False-Positive Audit (`generateBundle`)

| Audit Item | Vite 8 (default) | Vite 8 (`sourcemap: true`) | Vite 7 (default) |
| --- | ---: | ---: | ---: |
| Emitted JS files | 2 (`~222 KB` total) | 2 | 2 (`~226 KB` total) |
| Unique Hangul chars in JS | 70 (all live app text) | 70 | 70 |
| Surviving `/*! @license */` comments | **0** | **0** | **0** |
| `//# sourceMappingURL=` comments | 0 | 2 | 0 |
| Runtime scaffold strings present | `react.dev/errors`, `__vite__mapDeps` | `react.dev/errors`, `__vite__mapDeps` | `react.dev/errors`, `__vite__mapDeps` |
| Double-escaped `react-dom` `\uXXXX` chars | 27 non-Hangul | 27 non-Hangul | 27 non-Hangul |

---

## 5. Pitfalls / Edge Cases Found

1. **Cyclic chunk graph breaks naive cascading hash loops:** `index.js` dynamically imports `LazyBanner.js`, and `LazyBanner.js` statically imports runtime helpers from `index.js`. A naive per-file cascading rehash loop **cannot converge** on this mutual cycle: on Vite 7 it left `index-3c53f4b8.js` with a mismatched content hash (`cdbf72db`), while on Vite 8 it left a **broken** `./LazyBanner-AI5ILDps.js` import inside `index-b2168c08.js`. Conversely, replacing *all* dirty refs with constant placeholders breaks downstream hash invalidation (so `index.js` would keep the same hash between B and B2). **Fix:** Tarjan SCC in reverse topological order — leaf CSS assets get exact disk SHA-256, downstream SCCs substitute finalized dep hashes, and only intra-SCC cyclic edges use placeholders.
2. **`generateBundle` default order misses `index.html`:** On both Vite 8 and Vite 7, `vite:build-html` emits `index.html` after default-order `generateBundle` hooks. Any plugin that omits `enforce: 'post'` + `order: 'post'` will neither extract `<title>`/`<meta>` Korean text nor rewrite `index.html`'s `<link>`/`<script>` asset hashes.
3. **Double-escaped `\uXXXX` false positives vs `JSON.parse` strings:** Decoding `\\uXXXX` captures `JSON.parse('"\\uD6C8\\uBBFC"')` (`훈민`), but also pulls 27 non-Hangul XML attribute regex characters from `react-dom`. Note that in a real font subsetter those extra codepoints are filtered by the font's `cmap` (only included if the font has glyphs for them), or double-escape decoding can be gated behind an option / restricted to `JSON.parse(...)` string literals.
4. **Vite hash suffix regex:** Vite's 8-char base64url hashes can contain `-` and `_`, so naive `lastIndexOf('-')` can corrupt filenames. Match `/-([A-Za-z0-9_-]{8})$/` first before falling back.
5. **License comments & `sourceMappingURL`:** Although OXC (Vite 8) and esbuild (Vite 7) stripped the module-level `/*! @license */` comment in this app's default build, third-party bundles configured with `legalComments: 'inline'` or `sourcemap: true` retain comments (`//# sourceMappingURL=`, `/*! ... */`). Running a fast comment strip pass inside `generateBundle` keeps extraction immune to those configs at negligible cost.
6. **JSX apostrophe pitfall in source lexers:** If a source-level comment stripper treats every `'` inside `.tsx` as a JS string delimiter, prose like `<p>It's safe</p>` swallows subsequent code. Requiring a closing quote on the same line in `.jsx`/`.tsx` prevents this — another reason to prefer `generateBundle` (already compiled to pure JS).
7. **Runtime/dynamic text cannot be extracted statically:** Values arriving from user input, API responses, or `Intl` formatting require explicit `extraChars` / `unicodeRanges` configuration.

---

## 6. Recommendation for MVP

1. **Adopt Approach B (`generateBundle` with `enforce: 'post'` and `generateBundle: { order: 'post' }`) as the sole MVP static-subset extraction path.** It eliminates 100% of comment, unused-i18n, and dead-code bloat (**236 Hangul chars / +236% eliminated vs raw source; 103 Hangul chars / +103% eliminated vs comment-stripped source**), runs in **~15 ms** on a React 19 bundle, sees `index.html` + final JS + CSS simultaneously, and behaves identically across Vite 8 (Rolldown) and Vite 7 (Rollup).
2. **Use Tarjan-SCC placeholder-based hash rewriting** whenever subsetting mutates CSS `url(...)` / `format('woff2')` inside `generateBundle`. Never mutate `cssAsset.source` in place without rehashing and cascading through `__vite__mapDeps`, chunk imports, `index.html`, and `.map` files.
3. **Keep escape decoders + strict merge policy:** Always run `decodeJsUnicodeEscapes` (documenting/gating `includeDoubleEscaped` for `JSON.parse` vs regex noise), `decodeCssEscapes` (for `cssMinify: false` safety), and `decodeHtmlNumericEntities`, then merge with `extraChars` and validated `unicodeRanges` (reject invalid syntax, strip surrogates, filter against real `cmap`).
4. **Do not build source-scan comment stripping (A2) for MVP** — it still carries +103% Hangul bloat from unused i18n and tree-shaken code, and adds JSX lexer edge cases. Keep source scanning only if a future pre-build dev-mode hint is requested.
5. **Strip surviving JS/CSS comments (`/*!`, `//# sourceMappingURL=`) during `generateBundle` scanning** as a cheap defense against `legalComments: 'inline'` and `sourcemap: true` configs.
