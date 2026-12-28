# Spike 2 Report — WOFF2 Encoder Comparison, `FontCache` Reuse & Worker Scaling

## 1. Verdict / Pass-Fail Summary

**Overall Verdict: GO (with clear encoder & runtime recommendations)**

| Criterion | Target | Measured | Result |
| --- | --- | --- | --- |
| Static 1-chunk (500 cp, TTF & CFF) | `< 1,000 ms` | **3.33–153.01 ms** (TTF), **4.50–343.44 ms** (CID CFF) | **PASS** |
| Dynamic 100-chunk (multi-worker, Node v24) | `< a few seconds` | **23.88 ms** proc / **45.04 ms** total (`ttf2woff2` q=5, 4–8w); **413.73 ms** proc / **447.46 ms** total (`ttf2woff2` no-transform q=11, 8w); **518.26 ms** proc / **581.76 ms** total (`wawoff2`, 8w) | **PASS** |
| Dynamic 100-chunk (multi-worker, Bun 1.3.9) | `< a few seconds` | **235.33 ms** (`ttf2woff2` q=5, 1w); **1,007.35 ms** (`ttf2woff2` q=11, 4w); **1,348.26 ms** (`wawoff2`, 8w) — poor scaling & `Worker.terminate()` hang | **PASS (with caveats)** |
| Compression ratio vs `wawoff2` / `cn-font-split` | Competitive | `ttf2woff2` (`transform=true`, q=11): **988.86 KB** vs `wawoff2` **989.10 KB** (parity, -0.02%). `ttf2woff2` (`transform=false`, q=11): **1,143.68 KB** (+15.6% vs `wawoff2`). `ttf2woff2` (`transform=false`, q=5): **1,206.07 KB** (+21.9%). All beat `cn-font-split` default (**1,842.21 KB**, 71 chunks) by **34.5%–46.3%** | **PASS** |
| `FontCache` reuse speedup (vs `subset_uncached`) | Faster & parity | **1.18x** on `Pretendard-Regular.ttf` (100 calls, 2.66 MB): 82.61 ms → 69.95 ms (median of 5 pairs, exact SHA-256 parity). **1.03x** on `NotoSansCJKkr-Regular.otf` (20 calls, 16.4 MB): 333.63 ms → 323.67 ms. Zero extra WASM linear memory delta | **PASS** |
| Chrome OTS validation (`transform_glyf_loca` off & on) | 0 OTS errors | **26/26 passed**, 0 OTS errors in Chrome `159.0.8154.113` (including short-`loca` boundary `glyf=122,198 B`, 3,000-cp long-`loca`, full `Pretendard-Regular.ttf`, full `FiraCode-Regular.ttf`, CID CFF static) | **PASS** |

---

## 2. Environment & Exact Versions

- **Hardware / OS:** Apple M3 Pro (11 cores / 11 logical CPUs), `darwin-arm64`
- **Rust / WASM:** `rustc 1.93.1` (`wasm32-unknown-unknown`), `wasm-pack 0.15.2`, `wasm-opt version 134` (`binaryen`)
- **Runtimes / Package Manager:** Node `v24.11.0`, Bun `1.3.9`, `pnpm 10.34.9`
- **Browser:** Google Chrome `159.0.8154.113` via `playwright-core 1.66.1` (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`)
- **Crates:** `skera 0.10.0`, `read-fonts 0.47.0`, `ttf2woff2 0.14.1` (`default-features = false`), `wasm-bindgen 0.2.131`, `brotli 9.1.6` (transitive)
- **npm Packages:** `wawoff2 2.0.1`, `cn-font-split 8.0.0`, `playwright-core 1.66.1`
- **Fixtures (read-only from `/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts`):**
  - `Pretendard-Regular.ttf`: 2,725,828 B (2,661.9 KB), **14,336** mapped codepoints
  - `NotoSansCJKkr-Regular.otf`: 16,433,112 B (16,048.0 KB), **44,810** mapped codepoints (CID-keyed CFF)
  - `FiraCode-Regular.ttf`: 289,624 B (282.8 KB)

---

## 3. Methodology & Reproducible Commands

- **Rust crate (`crate/`):** Release profile `opt-level = 3`, `lto = true`, `codegen-units = 1`, `panic = "abort"`. Built with `wasm-pack build --target nodejs --release`, then post-processed with system `wasm-opt -O3 --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals`. `ttf2woff2` is gated behind the default Cargo feature `woff2` so binary size can be measured with and without it.
- **Workloads (`scripts/lib/workloads.mjs`):**
  - **Static (1 chunk):** 500 deterministic codepoints present in the font (95 printable ASCII `0x20..=0x7E` + 405 Hangul syllables prioritizing common Korean prose/UI characters).
  - **Dynamic (100 chunks):** All 14,336 mapped codepoints of `Pretendard-Regular.ttf` partitioned evenly (143–144 codepoints per chunk). Total subset SFNT across 100 chunks: **2,476.59 KB**.
- **Multi-worker pool (`scripts/worker.mjs`):** Dynamic work-stealing dispatch over `node:worker_threads`. Each worker loads the WASM module, instantiates `FontCache` once, warms `wawoff2` once (for `wawoff2` mode), and checks the `wOF2` header magic (`0x774F4632`) on all 100 outputs.
- **Caching benchmark:** Clean isolated Node subprocesses alternating `uncached` / `cached` pairs (5 pairs on `Pretendard-Regular.ttf` × 100 calls, 3 pairs on `NotoSansCJKkr-Regular.otf` × 20 calls) with SHA-256 byte-for-byte output parity checks.
- **Chrome OTS check (`scripts/check-ots.mjs`):** In-memory `.woff2` buffers served over `http://127.0.0.1:<port>/fonts/<id>.woff2`, loaded via `FontFace.load()` + `document.fonts.check(...)`, monitoring console messages for OTS / sanitizer errors.

### Reproducible Commands

```bash
cd spikes/spike-2-woff2-bench
pnpm install
pnpm run build:wasm
pnpm run build:wasm:no-woff2
node scripts/bench.mjs
bun scripts/bench.mjs --workers-only
node scripts/check-ots.mjs
```

---

## 4. Measured Results

### 4.1 WASM Binary Size (with vs without `ttf2woff2`)

| Artifact | Raw Bytes | Raw gzip-9 | `wasm-opt -O3` | `wasm-opt -O3` gzip-9 |
| --- | ---: | ---: | ---: | ---: |
| `skera` + `ttf2woff2` (`pkg/spike2_woff2_bench_bg.wasm`) | 2,875,986 B (2,808.6 KB) | 1,112,877 B | **2,570,847 B (2,510.6 KB)** | **1,088,637 B (1,063.1 KB)** |
| `skera` only (`pkg-no-woff2/spike2_woff2_bench_bg.wasm`) | 1,779,496 B (1,737.8 KB) | 567,015 B | **1,567,790 B (1,531.0 KB)** | **541,583 B (528.9 KB)** |
| `ttf2woff2` delta (incl. `brotli 9.1.6`) | +1,096,490 B | +545,862 B | **+1,003,057 B (+979.6 KB)** | **+547,054 B (+534.2 KB)** |
| `wawoff2/build/compress_binding.js` (inline base64 WASM) | — | — | 948,640 B (926.4 KB) | 378,301 B (369.4 KB) |
| Combined `skera`-only + `wawoff2` compress | — | — | 2,516,430 B (2,457.5 KB) | **919,884 B (898.3 KB)** |

`ttf2woff2` adds almost exactly **+1.00 MB raw (+547 KB gzip-9)** — nearly identical in raw size to `wawoff2`'s compress binding (`948 KB`), though `wawoff2` compresses smaller over gzip-9 (`919.9 KB` vs `1,088.6 KB` combined) because `compress_binding.js` is not carrying Brotli's large static dictionary in uncompressed Rust data tables identically. Note that `ttf2woff2` ships **one unified `.wasm`**, zero extra JS/Emscripten glue, and synchronous API calls.

*(Cold-start init measured separately: `wasmLoadMs = 4.79 ms`, `wawoff2InitAndWarmMs = 41.70 ms`.)*

### 4.2 Static 1-Chunk (500 Codepoints: 95 ASCII + 405 Hangul)

**`Pretendard-Regular.ttf` (SFNT subset: 89.61 KB, median of 5 iterations):**

| Encoder Mode | Subset ms | Encode ms | Total ms | Subset % | Encode % | WOFF2 KB | Ratio vs SFNT |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `wawoff2` | 1.79 | 151.21 | 153.01 | 1.2% | 98.8% | **43.29** | 48.31% |
| `ttf2woff2` (`transform=false`, q=5) | 1.54 | 3.85 | 5.47 | 28.2% | 70.4% | 53.22 | 59.40% |
| `ttf2woff2` (`transform=false`, q=8) | 1.49 | 5.51 | 6.93 | 21.6% | 79.5% | 53.04 | 59.20% |
| `ttf2woff2` (`transform=false`, q=11) | 1.49 | 106.46 | 107.93 | 1.4% | 98.6% | 49.97 | 55.77% |
| `ttf2woff2` (`transform=true`, q=5) | 1.28 | 2.05 | **3.33** | 38.4% | 61.6% | 45.71 | 51.02% |
| `ttf2woff2` (`transform=true`, q=8) | 1.31 | 2.64 | 3.97 | 32.9% | 66.6% | 45.80 | 51.12% |
| `ttf2woff2` (`transform=true`, q=11) | 1.45 | 86.22 | 87.67 | 1.7% | 98.3% | **43.31** | 48.33% |
| `ttf2woff2` fused `subset_to_woff2` (`transform=false`, q=5) | — | — | 3.81 | — | — | 53.22 | — |
| `ttf2woff2` fused `subset_to_woff2` (`transform=false`, q=11) | — | — | 108.38 | — | — | 49.97 | — |

**`NotoSansCJKkr-Regular.otf` (CID-keyed CFF, SFNT subset: 83.78 KB, median of 3 iterations):**

| Encoder Mode | Subset ms | Encode ms | Total ms | Subset % | Encode % | WOFF2 KB | Ratio vs SFNT |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `wawoff2` | 2.92 | 340.60 | 343.44 | 0.8% | 99.2% | 62.14 | 74.17% |
| `ttf2woff2` (`transform=false`, q=5) | 2.66 | 1.79 | **4.50** | 59.1% | 39.9% | 67.56 | 80.64% |
| `ttf2woff2` (`transform=false`, q=8) | 2.51 | 2.66 | 5.17 | 48.5% | 51.5% | 67.29 | 80.32% |
| `ttf2woff2` (`transform=false`, q=11) | 2.69 | 121.56 | 124.25 | 2.2% | 97.8% | **62.11** | 74.13% |

*(WOFF2 defines no transformation for `CFF`, so `ttf2woff2` stores CFF tables as-is + Brotli — matching `wawoff2` output size at q=11 while running **2.76x faster**.)*

### 4.3 Dynamic 100-Chunk Pipeline (Single-Threaded) & `cn-font-split` v8 Baseline

On `Pretendard-Regular.ttf` (14,336 codepoints, 100 even chunks, total SFNT **2,476.59 KB**):

| Pipeline | Wall ms | Subset ms (%) | Encode ms (%) | Chunks | Total WOFF2 KB | Avg Chunk KB | vs Original (2,661.9 KB) | vs SFNT |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `skera` + `wawoff2` | 2,411.71 | 34.48 (1.4%) | 2,376.83 (98.6%) | 100 | 989.10 | 9.89 | 37.16% | 39.94% |
| `skera` + `ttf2woff2` (`transform=false`, q=5) | **81.31** | 22.89 (28.2%) | 58.39 (71.8%) | 100 | 1,206.07 | 12.06 | 45.31% | 48.70% |
| `skera` + `ttf2woff2` (`transform=false`, q=8) | 114.91 | 23.44 (20.4%) | 91.44 (79.6%) | 100 | 1,201.84 | 12.02 | 45.15% | 48.53% |
| `skera` + `ttf2woff2` (`transform=false`, q=11) | 2,335.24 | 33.03 (1.4%) | 2,301.97 (98.6%) | 100 | 1,143.68 | 11.44 | 42.96% | 46.18% |
| `skera` + `ttf2woff2` (`transform=true`, q=5) | **84.05** | 22.94 (27.3%) | 61.09 (72.7%) | 100 | 1,036.81 | 10.37 | 38.95% | 41.86% |
| `skera` + `ttf2woff2` (`transform=true`, q=11) | 2,017.51 | 31.60 (1.6%) | 1,985.71 (98.4%) | 100 | **988.86** | 9.89 | 37.15% | 39.93% |
| **`cn-font-split` v8.0.0** (native, default multi-thread) | 280.81 | n/a | n/a | 71 | 1,842.21 | 25.95 | 69.21% | n/a |
| **`cn-font-split` v8.0.0** (native, `multiThreads: false`) | 304.81 | n/a | n/a | 71 | 1,842.21 | 25.95 | 69.21% | n/a |

**Key takeaway:** At Brotli quality 11, **WOFF2 encoding is 98.4%–98.6% of total runtime** while `skera` subsetting is only **1.4%–1.6% (~23–34 ms for all 100 chunks!)**. Lowering Brotli quality from `11` to `5` cuts total single-threaded runtime by **24–29x** (down to **81 ms**!) — **3.45x faster than native multi-threaded `cn-font-split` v8** — at a size cost of +5.4% vs q=11 (`transform=false`: 1,206 KB vs 1,144 KB) or +4.8% (`transform=true`: 1,037 KB vs 989 KB). Note: `cn-font-split` v8 produced 71 chunks totaling 1,842 KB (~1.86x larger than `wawoff2`/`ttf2woff2` q=11 here; likely due to `cn-font-split`'s own subsetting/layout-retention/encoder settings rather than pure Brotli alone).

### 4.4 `FontCache` Reuse vs `subset_uncached` (Isolated Subprocesses)

| Font & Workload | Uncached Median ms | Cached Construct ms | Cached Calls ms | Cached Total ms | Speedup (total / calls) | WASM Mem Delta (both) | RSS Delta (uncached / cached) | SHA-256 Parity |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `Pretendard-Regular.ttf` (100 calls, 5 pairs) | 82.611 | 0.102 | 69.831 | **69.954** | **1.18x / 1.18x** | +320 KB / +320 KB | +127.6 MB / +125.9 MB | Exact match |
| `NotoSansCJKkr-Regular.otf` (20 calls, 3 pairs) | 333.631 | 0.647 | 323.116 | **323.668** | **1.03x / 1.03x** | +6,976 KB / +6,976 KB | +122.9 MB / +123.6 MB | Exact match |

Why is the speedup **1.18x** (and not 10x)? On Apple M3 Pro unified memory, copying `2.66 MB × 100 = 266 MB` into WASM takes only ~12–13 ms total, and `skera::subset_font` (plus `Plan::new`) dominates the ~70 ms budget. Still, `FontCache` is practically free (`0.10–0.65 ms` to construct, **0 B** extra linear memory growth vs uncached), guarantees zero per-call input copies, and avoids repeated JS→WASM allocations (especially valuable on slower CPUs and in browsers/VMs with lower memory bandwidth). Note that `rssDelta` (~125 MB in both) reflects macOS/V8 transient heap pages touched while returning 100/20 `Uint8Array` SFNTs to JS and running the Node subprocess loop — WASM linear memory itself grew identically by only **320 KB** (`Pretendard`) and **6,976 KB** (`NotoOTF`).

### 4.5 Multi-Worker Scaling (`node:worker_threads`, 100 Chunks, `Pretendard-Regular.ttf`)

**Node `v24.11.0`:**

| Mode | Workers | Init ms | Process ms | Total ms | Speedup (proc / total) | Subset % / Encode % | Magic OK |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `wawoff2` | 1 | 34.30 | 2,425.92 | 2,460.22 | 1.00x / 1.00x | 1.4% / 98.6% | 100/100 |
| `wawoff2` | 4 | 95.02 | 632.41 | 727.43 | **3.84x** / 3.38x | 1.3% / 98.7% | 100/100 |
| `wawoff2` | 8 | 63.49 | **518.26** | **581.76** | **4.68x** / 4.23x | 3.2% / 96.8% | 100/100 |
| `ttf2woff2` (`no_transform`, q=11) | 1 | 21.12 | 2,365.17 | 2,386.29 | 1.00x / 1.00x | 1.4% / 98.6% | 100/100 |
| `ttf2woff2` (`no_transform`, q=11) | 4 | 20.71 | 614.46 | 635.17 | **3.85x** / 3.76x | 1.4% / 98.6% | 100/100 |
| `ttf2woff2` (`no_transform`, q=11) | 8 | 33.73 | **413.73** | **447.46** | **5.72x** / 5.33x | 1.9% / 98.1% | 100/100 |
| `ttf2woff2` (`no_transform`, q=5) | 1 | 17.82 | 84.32 | 102.15 | 1.00x / 1.00x | 28.6% / 71.4% | 100/100 |
| `ttf2woff2` (`no_transform`, q=5) | 4 | 19.82 | 25.22 | **45.04** | **3.34x** / 2.27x | 27.8% / 72.2% | 100/100 |
| `ttf2woff2` (`no_transform`, q=5) | 8 | 43.17 | **23.88** | 67.05 | **3.53x** / 1.52x | 29.1% / 70.9% | 100/100 |

**Bun `1.3.9`:**

| Mode | Workers | Init ms | Process ms | Total ms | Speedup (proc / total) | Subset % / Encode % | Magic OK |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `wawoff2` | 1 | 43.72 | 2,516.73 | 2,560.45 | 1.00x / 1.00x | 1.8% / 98.2% | 100/100 |
| `wawoff2` | 4 | 91.53 | 1,358.38 | 1,449.91 | 1.85x / 1.77x | 3.8% / 96.2% | 100/100 |
| `wawoff2` | 8 | 287.47 | 1,348.26 | 1,635.72 | 1.87x / 1.57x | 4.3% / 95.7% | 100/100 |
| `ttf2woff2` (`no_transform`, q=11) | 1 | 37.25 | 2,842.14 | 2,879.39 | 1.00x / 1.00x | 2.8% / 97.2% | 100/100 |
| `ttf2woff2` (`no_transform`, q=11) | 4 | 29.53 | **1,007.35** | **1,036.88** | 2.82x / 2.78x | 8.5% / 91.5% | 100/100 |
| `ttf2woff2` (`no_transform`, q=11) | 8 | 78.12 | 1,344.43 | 1,422.55 | 2.11x / 2.02x | 12.2% / 87.8% | 100/100 |
| `ttf2woff2` (`no_transform`, q=5) | 1 | 31.26 | **235.33** | **266.59** | 1.00x / 1.00x | 32.9% / 67.1% | 100/100 |
| `ttf2woff2` (`no_transform`, q=5) | 4 | 31.96 | 262.60 | 294.56 | 0.90x / 0.91x | 66.0% / 34.0% | 100/100 |
| `ttf2woff2` (`no_transform`, q=5) | 8 | 73.67 | 520.30 | 593.97 | **0.45x** / 0.45x | 40.6% / 59.4% | 100/100 |

Notice the dramatic runtime gap: Node `v24.11.0` scales near-linearly at 4 workers (**3.84x–3.85x** for q=11) and reaches **5.72x** at 8 workers (`413.73 ms` process / `447.46 ms` total). Under Bun `1.3.9`, `sumSubsetMs` explodes from `45–78 ms` (1w) to **`1,243–1,276 ms`** (8w) — severe multi-worker WASM/JSC contention — making `ttf2woff2` q=5 at 8 workers **21.8x slower than Node** (`520.30 ms` vs `23.88 ms`) and **2.2x slower than Bun 1 worker**.

### 4.6 Chrome OTS Compatibility (`Chrome 159.0.8154.113`)

**26/26 passed, 0 OTS errors** across all three encoder configurations:

| Encoder Config | Cases Tested | Key Subsets Covered | Result |
| --- | ---: | --- | --- |
| `wawoff2` | 8 | static 500 cp, dyn c0/c25/c50/c75/c99, full Pretendard (`loca=long`, 2,271,831 B `glyf`), Noto CFF static 500 cp | **8/8 PASS** |
| `ttf2woff2` (`transform_glyf_loca: false`, q=11) | 8 | same 8 workloads as `wawoff2` | **8/8 PASS** |
| `ttf2woff2` (`transform_glyf_loca: true`, q=11) | 10 | static 500 cp, dyn c0/c25/c50/c75/c99, **short-`loca` boundary (`1920 cp`, `loca=short(0)`, `glyf=122,198 B`)**, large 3,000 cp (`loca=long(1)`, `glyf=255,948 B`), full Pretendard, full `FiraCode-Regular.ttf` | **10/10 PASS** |

*(The single non-OTS console line `[error] Failed to load resource: 404` on the very first case `wawoff2_pretendard_static_500` was Chrome's automatic `/favicon.ico` request.)*

---

## 5. Pitfalls & Edge Cases Found

1. **`ttf2woff2` Cargo default features break `wasm32`:** `ttf2woff2 0.14.1` enables `cli` (`clap`) by default. You **must** specify `default-features = false` in `Cargo.toml`.
2. **`wasm-opt` compatibility with Rust 1.93:** Disable `wasm-pack`'s bundled `wasm-opt` (`[package.metadata.wasm-pack.profile.release] wasm-opt = false`) and invoke system `wasm-opt` (134) with `--enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals`.
3. **`ttf2woff2` issue #30 (`transform_glyf_loca: true`):** Even though all 10 `transform_glyf_loca: true` tests passed Chrome OTS (including our `122,198 B` short-`loca` subset), `ttf2woff2 0.14.1`'s own source (`src/woff2/encoder.rs`) explicitly warns that `transform_glyf_loca` is **disabled by default** because reconstructed glyph offsets can overflow short `loca` (`131,070 B`) when `head.indexToLocFormat == 0` (upstream issue #30). We did **not** test a synthetic worst-case font at `130,900–131,070 B` or all 100 dynamic chunks under `transform_glyf_loca: true`.
4. **Bun `1.3.9` `Worker.terminate()` silent hang:** Calling `await w.terminate()` after a worker runs multiple async/WASM jobs leaves a pending promise that never resolves, causing Bun to emit `beforeExit(0)` and silently drop subsequent benchmarks. Workaround: send an explicit `{ type: 'shutdown' }` message that calls `process.exit(0)` and await the `'exit'` event (with a timeout fallback to `w.terminate()`).
5. **Bun `1.3.9` multi-worker WASM contention:** Bun showed severe scaling regression with 4–8 workers (`sumSubsetMs` inflated ~16–18x at 8 workers). For Bun users, defaulting to fewer workers (e.g. `1–4` for q=11, `1` for q=5) or subprocess parallelism is far better than 8 `worker_threads`.
6. **Fused `subset_to_woff2` savings are modest at q=11:** Skipping the JS↔WASM intermediate SFNT copy saves ~1.6 ms on q=5 (5.47 ms → 3.81 ms, ~30%) because encoding is fast; at q=11 it is buried in Brotli noise (107.93 ms → 108.38 ms).
7. **Isolated single-shot caching measurements can mislead:** Initial single-run caching subprocesses showed `0.75x` due to OS frequency/scheduling noise; alternating 5 pairs gave the stable `1.18x` median (`Pretendard`) and `1.03x` (`NotoOTF`).
8. **`cn-font-split` v8 comparison nuance:** `cn-font-split` emitted 71 chunks (1,842.21 KB total) vs our 100 even-codepoint chunks (988.86–1,206.07 KB). It uses its own default chunking/subsetting profile and native Rust FFI (`koffi`), so its size figure is a reference baseline rather than an identical-chunk encoder-only delta.

---

## 6. Recommendation for MVP

1. **Primary encoder: `ttf2woff2` (`default-features = false`) inside the single WASM module — with configurable quality (`default: q=5` for dev/fast builds, `q=11` for production) and `transform_glyf_loca: false` by default until issue #30 is fixed upstream or guarded.**
   - **Size vs safety tradeoff:**
     - **Recommended for MVP production (smallest WOFF2, zero issue-#30 risk):** Use **`skera` + `ttf2woff2`** with **`quality = 5–7`** for dev/fast builds (**81 ms 1T / 45 ms 4-worker** for 100 chunks) and keep **`wawoff2`** (or `ttf2woff2` `transform_glyf_loca: true` **only when `indexToLocFormat == 1` OR `glyfLength` is well below the short-`loca` ceiling**, e.g. `< 100 KB`, verified by Chrome OTS tests on all chunks) for final q=11 production compression (**989 KB** vs 1,144 KB without transform, saving ~155 KB / 13.5% across a full CJK font).
     - **Simpler single-binary option:** Ship **only `skera` + `ttf2woff2`** (no `wawoff2` dependency at all, one 1.06 MB gzip-9 WASM), default `quality = 5` in dev, `quality = 11` in prod, and either keep `transform_glyf_loca: false` (accepting +15.6% WOFF2 size, still ~38% smaller than `cn-font-split` v8) or enable it behind a `glyfLength` / `indexToLocFormat` safety guard.
2. **Always use `FontCache` (`FontRef` reuse inside WASM):** Construction is ~0.1–0.65 ms, zero extra WASM linear memory delta, exact byte parity, and avoids copying the full font on every chunk (1.18x faster on M3 Pro; larger win on slower machines/browsers).
3. **Use a bounded `node:worker_threads` pool with graceful shutdown (`shutdown` message + `'exit'` event):**
   - **Node:** Pool size `min(max(1, cpuCores - 1), 8)` for q=11 (**447 ms** total including spawn for 100 chunks on 8 workers); `min(4, ...)` for q=5 (**45 ms** total — adding 8 workers hurts wall time due to spawn overhead).
   - **Bun:** Cap worker count (or prefer `1–4` workers) and never rely on `Worker.terminate()` resolving cleanly in Bun `1.3.9`.
4. **Never spend engineering effort optimizing `skera` subsetting before WOFF2 encoding:** At q=11, `skera` is **1.4%** of runtime and Brotli encoding is **98.6%**. Tuning Brotli quality (`q=5` vs `q=8` vs `q=11`) and worker pooling yields a **50x–100x** bigger real-world win than micro-optimizing `skera`.
