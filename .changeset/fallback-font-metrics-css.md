---
'glyfo': minor
---

Added opt-in CLS fallback font metric CSS generation (`fallback`) to `glyfo/vite` and the `Fallback` core API (`measure`, `detect`, `calculate`, `compute`, `fromSession`, `familyName`, `variableName`). Supports `fallback: true` automatic script detection from emitted glyph coverage, explicit `'ko'` / `'ja'` / `'latin'` presets (or ordered preset arrays such as `['ko', 'ja']`), built-in Korean/Japanese/Latin system font reference metrics, script-segmented `unicode-range` calibration, `:root` family stack custom properties, and disk-cached source measurements.

```diff
 glyfo({
+  fallback: true,
   fonts: [
     {
       family: 'Pretendard',
       src: 'src/assets/PretendardVariable.ttf',
       weight: '100 900',
     },
   ],
 })
```
