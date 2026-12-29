---
'glyfo': minor
---

Added opt-in `unicode-range` chunk splitting (`split`) to `glyfo/vite` with built-in `'ko'` (Korean KS X 1001 frequency-ranked) and `'unicode'` profiles, optional bundle-derived `critical` extraction (enabled by default, disable with `{ profile, critical: false }`), extensible `Chunking` planning primitives, and `UnicodeRange.format`.

```diff
 glyfo({
+  split: 'ko',
   fonts: [
     {
       family: 'Pretendard',
       src: 'src/assets/PretendardVariable.ttf',
       weight: '100 900',
     },
   ],
 })
```
