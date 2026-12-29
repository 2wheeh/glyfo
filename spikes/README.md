# `glyfo` / `skera-wasm` Spikes Index

This branch (`spikes`) coordinates 8 focused technical spikes (Waves 1–4) executed on dedicated `spike/*` branches and merged back with `--no-ff`. `main` remains clean and untouched.

For the consolidated scorecard, findings, and confirmed `glyfo` architecture decisions, see [SUMMARY.md](./SUMMARY.md).

## Shared Environment

- **Font Corpus (gitignored, read-only):** `/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts`
  - Generated via `node scripts/fetch-fonts.mjs`
  - Inventory and SHA-256 checksums: `/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts/manifest.json`
- **Browser Verification:** Use `playwright-core` (not `playwright`) with:
  - `executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'`
- **Rust / Node / Bun:** `rustc 1.93.1` (`wasm32-unknown-unknown`), `wasm-pack 0.15.2`, `wasm-opt 134` (`binaryen`), Node `v24.11.0`, `pnpm 10.34.9`, Bun `1.3.9`.

## Spikes

| Wave | Branch | Directory | Goal |
| --- | --- | --- | --- |
| 1 | `spike/1-wasm-ots` | `spikes/spike-1-wasm-ots/` | Go/No-Go: `skera` WASM build, binary size, CJK corpus, Chrome OTS & rendering, 20MB+ memory stress |
| 1 | `spike/2-woff2-bench` | `spikes/spike-2-woff2-bench/` | `wawoff2` vs `ttf2woff2` vs `cn-font-split`, `FontCache` reuse, Node/Bun `worker_threads` scaling, Chrome OTS |
| 2 | `spike/4-static-extract` | `spikes/spike-4-static-extract/` | Static character extraction: source scan vs Vite `generateBundle` scan & CSS hash rewrite |
| 2 | `spike/6-vite-dx` | `spikes/spike-6-vite-dx/` | Vite plugin DX patterns, dev/build parity, `base`, `cssCodeSplit`, disk cache, Vite 6/7/8 matrix |
| 3 | `spike/3-metadata-instancing` | `spikes/spike-3-metadata-instancing/` | `read-fonts`/`skrifa` metadata & CLS fallback CSS, `skera` vs `skeravar` variable instancing |
| 3 | `spike/5-unicode-partition` | `spikes/spike-5-unicode-partition/` | Korean `unicode-range` partitioning simulation vs Google Fonts / `cn-font-split`, `SubsetChunkPlan` |
| 4 | `spike/7-woff2-input` | `spikes/spike-7-woff2-input/` | `.woff2` input roundtrip via `wuff` WASM, Chrome OTS, perf/memory, pre-subsetted diagnostics |
| 4 | `spike/7-static-vite-integration` | `spikes/spike-7-static-vite-integration/` | Static extraction × Vite 7/8 pipeline (Approach A vs B), manifest, immutable hash, SSR, `renderBuiltUrl` |

## Standard `REPORT.md` Structure

Each spike directory contains:
- `results.json` — structured machine-readable measurements
- `REPORT.md` — concise engineering report covering:
  1. Verdict / Pass-Fail Summary
  2. Environment & Exact Versions
  3. Methodology & Reproducible Commands
  4. Measured Results (tables)
  5. Pitfalls / Edge Cases Found
  6. Recommendation for MVP

Do **not** commit `node_modules/`, `target/`, `pkg/`, `dist/`, `out/`, `tmp/`, or font/WASM binaries (`.ttf`, `.otf`, `.woff2`, `.wasm`).
