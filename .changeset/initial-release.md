---
'glyfo': minor
---

Added initial release of `glyfo`, a Fontations-powered WebAssembly font subsetter (`Font`, `Codepoints`, `UnicodeRange`) and Vite 6/7/8 plugin (`glyfo/vite`) for automatic `.ttf`, `.otf`, and `.woff2` subsetting, hashed `@font-face` emission, manifest patching, and dev-server font serving.

```ts
import { defineConfig } from 'vite';
import { UnicodeRange } from 'glyfo';
import { glyfo } from 'glyfo/vite';

export default defineConfig({
  plugins: [
    glyfo({
      fonts: [{ family: 'Pretendard', src: 'src/assets/PretendardVariable.ttf' }],
      unicodeRanges: [UnicodeRange.ascii],
    }),
  ],
});
```
