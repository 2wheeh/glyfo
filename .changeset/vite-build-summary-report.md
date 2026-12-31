---
'glyfo': minor
---

`glyfo/vite`: Added an opt-in `report` option (`true | 'summary' | 'verbose'`) to print a structured production build summary showing per-face input/output WOFF2 sizes, savings, missing codepoints, split chunk coverage, disk cache hits/misses, extracted Unicode script breakdown, and (in `'verbose'` mode) top non-ASCII chunk contributors without affecting emitted assets or hashes.

```diff
 glyfo({
+  report: 'verbose',
   fonts: [
     {
       family: 'Pretendard',
       src: 'src/assets/PretendardVariable.ttf',
       weight: '100 900',
     },
   ],
 })
```
