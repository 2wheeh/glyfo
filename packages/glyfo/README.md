# glyfo

Fontations-powered web font optimizer (`skera` + `wuff` + `read-fonts`/`skrifa` WASM, transform-only `woff2` WASM, and native `node:zlib` Brotli compression) and Vite 6/7/8 plugin.

## Requirements

- Node.js `^22.18.0 || ^24.11.0 || >=26.0.0`
- Vite `^6.0.0 || ^7.0.0 || ^8.0.0` (optional peer dependency for `glyfo/vite`)

## Install

```bash
pnpm add -D glyfo
```

## Vite Plugin (`glyfo/vite`)

```ts
import { defineConfig } from 'vite';
import { UnicodeRange } from 'glyfo';
import { glyfo } from 'glyfo/vite';

export default defineConfig({
  plugins: [
    glyfo({
      fonts: [
        {
          family: 'Pretendard',
          src: 'src/assets/PretendardVariable.ttf',
          weight: '100 900',
          display: 'swap',
          preload: true,
        },
      ],
      extraChars: '0123456789',
      unicodeRanges: [UnicodeRange.ascii],
      inlineCss: true,
    }),
  ],
});
```

### Options

| Option                | Type                                            | Default     | Description                                                                                                                                       |
| --------------------- | ----------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fonts`               | `FontFace[]`                                    | required    | Font faces (`family`, `src`, optional `weight`, `style`, `display`, `unicodeRange`, `preserveAllFeatures`, `extraFeatures`, `preload`).           |
| `extraChars`          | `string`                                        | `undefined` | Extra characters always included alongside extracted bundle text.                                                                                 |
| `unicodeRanges`       | `string \| string[]`                            | `undefined` | CSS-style `U+...` ranges always included (also available as `UnicodeRange` presets: `ascii`, `latin`, `hangulSyllables`, `hangulJamo`, `hangul`). |
| `preserveAllFeatures` | `boolean`                                       | `false`     | Retain all OpenType layout features instead of the default web subset.                                                                            |
| `extraFeatures`       | `string[]`                                      | `[]`        | Additional 4-byte OpenType feature tags to keep (e.g. `['ss02']`).                                                                                |
| `preload`             | `boolean`                                       | `false`     | Inject `<link rel="preload" as="font" type="font/woff2" crossorigin>` for emitted fonts in production HTML (overridable per `FontFace`).          |
| `inlineCss`           | `boolean`                                       | `false`     | Embed generated `@font-face` rules in `<style data-glyfo>` per production HTML asset instead of emitting `assets/fonts-<hash>.css`.               |
| `cache`               | `boolean \| { dir?: string; version?: string }` | `true`      | Content-addressed disk cache under `node_modules/.cache/glyfo`.                                                                                   |
| `manifest`            | `boolean`                                       | `true`      | Patch `.vite/manifest.json` entry `css`/`assets` when `build.manifest` is enabled.                                                                |

Production builds emit hashed `.woff2` files and (by default) a standalone `assets/fonts-<hash>.css` linked from HTML assets without mutating existing JS or CSS chunks, respecting `base`, `experimental.renderBuiltUrl`, and `html.cspNonce`. Set `preload: true` (globally or per face) to start downloading critical `.woff2` files during HTML parsing, and/or `inlineCss: true` to embed `@font-face` blocks directly in `<head>` (falling back to external CSS with a warning when a client build contains no HTML assets). Note that strict CSP deployments using `inlineCss: true` require `html.cspNonce` or matching style hashes, and external CSS preload reconciliation assumes `experimental.renderBuiltUrl` resolves HTML and CSS hosts to the same deployed asset (without an HTML `<base href>` or stylesheet redirect altering resolution at runtime). Dev mode serves original fonts with `Cache-Control: no-store` and matching `@font-face` rules.

## Programmatic API (`glyfo`)

```ts
import { Codepoints, Font, UnicodeRange } from 'glyfo';

const { codepoints } = Codepoints.extract([
  { fileName: 'app.js', content: 'const text = "안녕하세요";' },
]);
const result = await Font.subset(fontBytes, { codepoints, format: 'woff2', cache: true });

const session = await Font.open(result.bytes);
try {
  console.log(session.metadata());
  console.log(session.glyphAdvances(UnicodeRange.parse('U+AC00')));
} finally {
  session.free();
}
```
