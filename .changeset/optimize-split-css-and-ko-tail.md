---
'glyfo': patch
---

Interleaved matching `unicode-range` `@font-face` declarations across non-competing split font faces in `glyfo/vite` so repeated descriptors stay within gzip's 32 KiB sliding window, and updated the built-in `'ko'` split profile (`ko-hangul-tail` size `735` to `736`, version `'2'`) to avoid emitting a 1–2 glyph orphan chunk at the end of the Hangul block for fonts with full Hangul coverage.
