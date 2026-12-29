---
'glyfo': minor
---

`glyfo/vite`: Added opt-in `preload` (at both plugin and `FontFace` level) to inject `<link rel="preload" as="font" type="font/woff2" crossorigin>` tags and `inlineCss` to embed generated `@font-face` rules in `<style data-glyfo>` per production HTML asset, respecting `base`, `experimental.renderBuiltUrl`, `html.cspNonce`, and `.vite/manifest.json`.

```diff
 glyfo({
   fonts: [
     {
       family: 'Pretendard',
       src: 'src/assets/PretendardVariable.ttf',
       weight: '100 900',
+      preload: true,
     },
   ],
+  inlineCss: true,
 })
```
