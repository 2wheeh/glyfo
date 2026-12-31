---
'glyfo': minor
---

`glyfo/vite`: Added virtual module support for Vite SSR meta-frameworks (`virtual:glyfo/fonts.css`, `virtual:glyfo/fonts.css?url`, and `virtual:glyfo/manifest`), `FontFace.tags` / `PreloadFilter.tag` for script-slice filtering, an optional `injectHtml` plugin option, production CSS minification (`build.cssMinify !== false`), and ambient `glyfo/client` TypeScript declarations. Entry chunks importing `virtual:glyfo/fonts.css` automatically register the hashed font stylesheet in `chunk.viteMetadata.importedCss` in production and serve live dev CSS in SSR dev, while `virtual:glyfo/manifest` exposes `fonts` (with `tags` and `unicodeRange`), `cssHref`, `variables`, and `preloadLinks(filter?)` for conditional per-route/per-locale font preloading across client and SSR builds.

```tsx
/// <reference types="glyfo/client" />
import 'virtual:glyfo/fonts.css';
import { preloadLinks } from 'virtual:glyfo/manifest';

export const Route = createRootRoute({
  head: ({ matches }) => ({
    links: preloadLinks({
      family: matches.at(-1)?.pathname.startsWith('/en') ? ['Poppins'] : ['Poppins', 'Pretendard'],
    }),
  }),
});
```
