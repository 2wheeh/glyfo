import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_CACHE_DIR,
  DEFAULT_PLUGIN_VERSION,
  createDevFontMiddleware,
  normalizeBasePrefix,
  sha256Hex,
  subsetAndCacheFont,
} from './core/subset-cache.mjs';

const VIRTUAL_DECLARED_CSS = 'virtual:skera-declared-fonts.css';
const RESOLVED_DECLARED_CSS = '\0skera-declared-fonts.css';

export function fontSubset(options = {}) {
  const {
    fonts = [],
    cacheDir = DEFAULT_CACHE_DIR,
    codepoints = null,
    pluginOptions = {},
    pluginVersion = DEFAULT_PLUGIN_VERSION,
    onDiagnostics = null,
  } = options;

  let command = 'serve';
  let base = '/';
  const devFontMap = new Map();
  let diagnostics = null;

  return {
    name: 'skera-pattern3-config-declarative',

    config() {
      return {
        resolve: {
          alias: {
            '@skera-cache': cacheDir,
          },
        },
      };
    },

    configResolved(resolved) {
      command = resolved.command;
      base = resolved.base || '/';
      diagnostics = {
        plugin: 'pattern3-config-declarative',
        command,
        base,
        fontCount: fonts.length,
        hookOrder: ['configResolved'],
        devLoadOverheadMs: 0,
        devMiddlewareHits: 0,
        devMiddlewareOverheadMs: 0,
        cacheEvents: [],
      };
      if (onDiagnostics) {
        onDiagnostics(diagnostics);
      }
    },

    configureServer(server) {
      if (diagnostics) diagnostics.hookOrder.push('configureServer');
      server.middlewares.use(
        createDevFontMiddleware(
          devFontMap,
          () => base,
          (info) => {
            if (diagnostics) {
              diagnostics.devMiddlewareHits += 1;
              diagnostics.devMiddlewareOverheadMs += info.durationMs;
            }
          },
        ),
      );
    },

    transformIndexHtml: {
      order: 'pre',
      handler() {
        if (diagnostics) diagnostics.hookOrder.push('transformIndexHtml');
        return [
          {
            tag: 'script',
            attrs: { type: 'module' },
            children: `import '${VIRTUAL_DECLARED_CSS}';`,
            injectTo: 'head-prepend',
          },
        ];
      },
    },

    resolveId(source) {
      if (source === VIRTUAL_DECLARED_CSS) {
        return RESOLVED_DECLARED_CSS;
      }
      return null;
    },

    async load(id) {
      if (id !== RESOLVED_DECLARED_CSS) return null;
      const startedAt = performance.now();
      const blocks = [];

      for (const spec of fonts) {
        const {
          family,
          src,
          weight = '400',
          style = 'normal',
          display = 'swap',
        } = spec;
        const fontPath = path.resolve(src);
        const token = sha256Hex(JSON.stringify([fontPath, family, weight, style, display])).slice(
          0,
          12,
        );

        if (command === 'serve') {
          const ext = path.extname(fontPath).toLowerCase();
          const format = ext === '.otf' ? 'opentype' : ext === '.woff2' ? 'woff2' : 'truetype';
          devFontMap.set(token, { fontPath, family, weight, style, display });
          const devBase = normalizeBasePrefix(base);
          blocks.push(
            [
              '@font-face {',
              `  font-family: ${JSON.stringify(family)};`,
              `  src: url('${devBase}@skera-fonts/${token}${ext}') format('${format}');`,
              `  font-weight: ${weight};`,
              `  font-style: ${style};`,
              `  font-display: ${display};`,
              '}',
            ].join('\n'),
          );
          continue;
        }

        const cacheRes = await subsetAndCacheFont({
          fontPath,
          codepoints,
          pluginOptions,
          pluginVersion,
          cacheDir,
        });
        if (diagnostics) {
          diagnostics.cacheEvents.push({
            token,
            family,
            key: cacheRes.key,
            hit: cacheRes.hit,
            durationMs: Number(cacheRes.durationMs.toFixed(3)),
            encodeMs: Number(cacheRes.encodeMs.toFixed(3)),
            inputBytes: cacheRes.inputBytes,
            outputBytes: cacheRes.outputBytes,
            validWoff2Magic: cacheRes.validWoff2Magic,
          });
        }
        blocks.push(
          [
            '@font-face {',
            `  font-family: ${JSON.stringify(family)};`,
            `  src: url('@skera-cache/${cacheRes.key}.woff2') format('woff2');`,
            `  font-weight: ${weight};`,
            `  font-style: ${style};`,
            `  font-display: ${display};`,
            '}',
          ].join('\n'),
        );
      }

      if (command === 'serve' && diagnostics) {
        diagnostics.devLoadOverheadMs += performance.now() - startedAt;
      }

      return `${blocks.join('\n\n')}\n`;
    },
  };
}
