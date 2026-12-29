---
'glyfo': patch
---

Replaced `wawoff2` with a transform-only WOFF2 WebAssembly preprocessor paired with native `node:zlib` Brotli compression (quality 10), removing all runtime npm dependencies, preserving `OVERLAP_SIMPLE` glyph flags, and cutting large cold-build WOFF2 encoding times by over 60%.
