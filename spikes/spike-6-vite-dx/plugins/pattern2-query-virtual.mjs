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

const VIRTUAL_CSS_PREFIX = 'virtual:skera-font-css/';
const RESOLVED_JS_PREFIX = '\0skera-font-js/';
const RESOLVED_CSS_PREFIX = '\0skera-font-css/';

export function fontSubsetQueryVirtual(options = {}) {
  const {
    cacheDir = DEFAULT_CACHE_DIR,
    codepoints = null,
    pluginOptions = {},
    pluginVersion = DEFAULT_PLUGIN_VERSION,
    onDiagnostics = null,
  } = options;

  let command = 'serve';
  let base = '/';
  const entries = new Map();
  const devFontMap = new Map();
  let diagnostics = null;

  return {
    name: 'skera-pattern2-query-virtual',
    enforce: 'pre',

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
        plugin: 'pattern2-query-virtual',
        command,
        base,
        hookOrder: ['configResolved'],
        resolvedVirtualIds: [],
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

    async resolveId(source, importer) {
      if (source.startsWith(VIRTUAL_CSS_PREFIX)) {
        const resolved = `${RESOLVED_CSS_PREFIX}${source.slice(VIRTUAL_CSS_PREFIX.length)}`;
        if (diagnostics && !diagnostics.resolvedVirtualIds.includes(resolved)) {
          diagnostics.resolvedVirtualIds.push(resolved);
        }
        return resolved;
      }

      const qIndex = source.indexOf('?');
      if (qIndex === -1) return null;

      const rawPath = source.slice(0, qIndex);
      const query = source.slice(qIndex + 1);
      const params = new URLSearchParams(query);
      if (!params.has('subset')) return null;

      const resolved = await this.resolve(rawPath, importer, { skipSelf: true });
      if (!resolved) {
        throw new Error(`Could not resolve font source "${rawPath}" from "${importer}"`);
      }

      const fontPath = resolved.id.split('?')[0];
      const stem = path.basename(fontPath, path.extname(fontPath));
      const family = params.get('family') || stem;
      const weight = params.get('weight') || '400';
      const style = params.get('style') || 'normal';
      const display = params.get('display') || 'swap';

      const token = sha256Hex(JSON.stringify([fontPath, family, weight, style, display])).slice(
        0,
        12,
      );
      entries.set(token, { fontPath, family, weight, style, display });
      return `${RESOLVED_JS_PREFIX}${token}.js`;
    },

    async load(id) {
      if (id.startsWith(RESOLVED_JS_PREFIX)) {
        const token = id.slice(RESOLVED_JS_PREFIX.length).replace(/\.js$/, '');
        const entry = entries.get(token);
        if (!entry) return null;
        return {
          code: [
            `import '${VIRTUAL_CSS_PREFIX}${token}.css';`,
            `export const fontFamily = ${JSON.stringify(entry.family)};`,
            `export default fontFamily;`,
            '',
          ].join('\n'),
          moduleSideEffects: true,
        };
      }

      if (id.startsWith(RESOLVED_CSS_PREFIX)) {
        const startedAt = performance.now();
        const token = id.slice(RESOLVED_CSS_PREFIX.length).replace(/\.css$/, '');
        const entry = entries.get(token);
        if (!entry) return null;

        if (command === 'serve') {
          const ext = path.extname(entry.fontPath).toLowerCase();
          const format = ext === '.otf' ? 'opentype' : ext === '.woff2' ? 'woff2' : 'truetype';
          devFontMap.set(token, entry);
          const devBase = normalizeBasePrefix(base);
          const css = [
            '@font-face {',
            `  font-family: ${JSON.stringify(entry.family)};`,
            `  src: url('${devBase}@skera-fonts/${token}${ext}') format('${format}');`,
            `  font-weight: ${entry.weight};`,
            `  font-style: ${entry.style};`,
            `  font-display: ${entry.display};`,
            '}',
            '',
          ].join('\n');
          if (diagnostics) {
            diagnostics.devLoadOverheadMs += performance.now() - startedAt;
          }
          return css;
        }

        const cacheRes = await subsetAndCacheFont({
          fontPath: entry.fontPath,
          codepoints,
          pluginOptions,
          pluginVersion,
          cacheDir,
        });
        if (diagnostics) {
          diagnostics.cacheEvents.push({
            token,
            family: entry.family,
            key: cacheRes.key,
            hit: cacheRes.hit,
            durationMs: Number(cacheRes.durationMs.toFixed(3)),
            encodeMs: Number(cacheRes.encodeMs.toFixed(3)),
            inputBytes: cacheRes.inputBytes,
            outputBytes: cacheRes.outputBytes,
            validWoff2Magic: cacheRes.validWoff2Magic,
          });
        }
        return [
          '@font-face {',
          `  font-family: ${JSON.stringify(entry.family)};`,
          `  src: url('@skera-cache/${cacheRes.key}.woff2') format('woff2');`,
          `  font-weight: ${entry.weight};`,
          `  font-style: ${entry.style};`,
          `  font-display: ${entry.display};`,
          '}',
          '',
        ].join('\n');
      }

      return null;
    },
  };
}
