# `woff2-prep` (Transform-Only WOFF2 Preprocessor WASM)

Minimal C++ WebAssembly module compiled from upstream [`google/woff2`](https://github.com/google/woff2) (MIT license) that performs **WOFF2 preprocessing only**—without bundling Brotli in WASM:

- SFNT parsing and container normalization (`DSIG` removal, `head.flags` bit 11, checksum updates)
- Canonical TrueType glyph normalization and automatic short-to-long `loca` promotion
- WOFF2 `glyf`/`loca` table transformation with `OVERLAP_SIMPLE` bitmap preservation
- WOFF2 48-byte header and variable-length table directory serialization

The JS host (`packages/glyfo/src/internal/Woff2.ts`) compresses the returned transformed table stream asynchronously with Node.js's built-in native `node:zlib` (`BROTLI_MODE_FONT`, quality 10) and patches the final WOFF2 `length` and `totalCompressedSize` header fields.

## Upstream Source Fetch & Integrity

Upstream C++ sources are **not vendored** in this repository. Instead, `scripts/build-woff2-wasm.mts` fetches the pinned GitHub archive tarball, verifies its SHA-256 checksum, and caches the extracted `src/` directory under the gitignored `.cache/woff2-<commit>/` path:

- Repository: `https://github.com/google/woff2`
- Commit: `116d85cea28f27754acda0d0469ff8c0cc92e593`
- Tarball SHA-256: `980241b0fedf5ce34e665a54cf8571185cc2522984f59b285b99667c0339da26`
- License: MIT (preserved in `./LICENSE` for the compiled `woff2_prep.wasm` artifact)
- Scope: Only the transform/normalization source files under `src/` are compiled; Brotli encoder/decoder and WOFF2 decoder files are excluded.

To upgrade upstream `google/woff2`, update `WOFF2_COMMIT` and `WOFF2_TARBALL_SHA256` at the top of `scripts/build-woff2-wasm.mts`.

## Swappability

`packages/glyfo/src/internal/Woff2.ts` consumes this artifact through a single internal boundary:

```ts
prepareWoff2(sfntBytes: Uint8Array): Promise<{
  readonly headerAndDir: Uint8Array;
  readonly transformedTables: Uint8Array;
}>
```

This keeps the preprocessor cleanly decoupled so it can later be swapped to a pure-Rust implementation inside `crates/glyfo` without changing the public API or compression layer.
