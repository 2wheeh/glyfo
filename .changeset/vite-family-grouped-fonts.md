---
'glyfo': minor
---

`glyfo/vite`: Added support for family-grouped `FontFamily` entries in `options.fonts` alongside existing flat `FontFace` entries so multi-weight families can declare shared `display`, `unicodeRange`, `split`, `fallback`, `preload`, `tags`, and OpenType feature options once. Per-face options override family-group defaults, which override plugin-level options identically in dev and production builds (with `extraFeatures` on the resolved face still merged with plugin-level `extraFeatures`).

```diff
 glyfo({
   fonts: [
-    { family: 'Poppins', src: 'src/assets/fonts/poppins-400.woff2', weight: 400, display: 'swap', unicodeRange: UnicodeRange.latin, preload: true },
-    { family: 'Poppins', src: 'src/assets/fonts/poppins-600.woff2', weight: 600, display: 'swap', unicodeRange: UnicodeRange.latin, preload: true },
+    {
+      family: 'Poppins',
+      display: 'swap',
+      unicodeRange: UnicodeRange.latin,
+      faces: [
+        { src: 'src/assets/fonts/poppins-400.woff2', weight: 400, preload: true },
+        { src: 'src/assets/fonts/poppins-600.woff2', weight: 600, preload: true },
+      ],
+    },
   ],
 })
```
