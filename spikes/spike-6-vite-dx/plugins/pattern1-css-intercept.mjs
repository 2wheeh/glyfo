import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_CACHE_DIR,
  DEFAULT_PLUGIN_VERSION,
  sha256Hex,
  subsetAndCacheFont,
} from './core/subset-cache.mjs';

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function deriveHashedCssFileName(oldFileName, updatedCss) {
  const newHash = sha256Hex(updatedCss).slice(0, 8);
  const ext = path.posix.extname(oldFileName);
  const base = oldFileName.slice(0, -ext.length);
  const hashSuffixRe = /-[A-Za-z0-9_-]{6,16}$/;
  if (hashSuffixRe.test(base)) {
    return `${base.replace(hashSuffixRe, `-${newHash}`)}${ext}`;
  }
  return `${base}-${newHash}${ext}`;
}

function sourceToString(source) {
  if (typeof source === 'string') return source;
  return Buffer.from(source).toString('utf8');
}

function replaceFontUrlAndFormat(css, candidatePaths, replacementPath) {
  let updated = css;
  let changed = false;

  for (const candidate of candidatePaths) {
    if (!candidate) continue;
    const escaped = escapeRegExp(candidate);
    // Match optional leading "./" or "/" before the candidate, quoted or unquoted in url(...),
    // and optional trailing format(...) with single/double/no quotes (LightningCSS strips quotes).
    const re = new RegExp(
      `url\\(\\s*(['"]?)([^)'"]*?)${escaped}\\1\\s*\\)(\\s*format\\(\\s*['"]?(?:truetype|opentype|ttf|otf)['"]?\\s*\\))?`,
      'gi',
    );
    updated = updated.replace(re, (_match, quote, prefix, formatClause) => {
      changed = true;
      const newUrl = `url(${quote}${prefix}${replacementPath}${quote})`;
      if (formatClause) {
        return `${newUrl} format("woff2")`;
      }
      return `${newUrl} format("woff2")`;
    });
  }

  return { css: updated, changed };
}

function safeReplaceAsset(ctx, bundle, fileName, newSource, diagnostics, label) {
  const existing = bundle[fileName];
  if (!existing) return false;
  try {
    const desc = Object.getOwnPropertyDescriptor(existing, 'source');
    const canAssign = desc ? desc.writable !== false || Boolean(desc.set) : Object.isExtensible(existing);
    if (!canAssign) {
      throw new TypeError(`${label} asset.source is not writable`);
    }
    existing.source = newSource;
    return false;
  } catch (err) {
    if (diagnostics) {
      diagnostics.usedEmitFileFallback = true;
      diagnostics.fallbackReasons.push(`${label}:${fileName}: ${err.message}`);
    }
    delete bundle[fileName];
    ctx.emitFile({
      type: 'asset',
      fileName,
      source: newSource,
    });
    return true;
  }
}

export function fontSubsetCssIntercept(options = {}) {
  const {
    cacheDir = DEFAULT_CACHE_DIR,
    codepoints = null,
    pluginOptions = {},
    pluginVersion = DEFAULT_PLUGIN_VERSION,
    onDiagnostics = null,
  } = options;

  let command = 'serve';
  let diagnostics = null;

  return {
    name: 'skera-pattern1-css-intercept',
    enforce: 'post',

    configResolved(resolved) {
      command = resolved.command;
      diagnostics = {
        plugin: 'pattern1-css-intercept',
        command,
        devTransformCalls: 0,
        devTransformOverheadMs: 0,
        devMiddlewareHits: 0,
        devMiddlewareOverheadMs: 0,
        hookOrder: ['configResolved'],
        ttfAssets: [],
        cssRenames: {},
        htmlUpdates: [],
        jsChunkUpdates: [],
        cacheEvents: [],
        usedEmitFileFallback: false,
        fallbackReasons: [],
        bundleAssetShape: null,
      };
      if (onDiagnostics) {
        onDiagnostics(diagnostics);
      }
    },

    configureServer(server) {
      if (!diagnostics) return;
      diagnostics.hookOrder.push('configureServer');
      // Passive timing observer only — raw font requests pass directly through Vite dev server.
      server.middlewares.use((req, _res, next) => {
        const reqUrl = (req.url || '').split('?')[0];
        if (/\.(ttf|otf)$/i.test(reqUrl)) {
          const t0 = performance.now();
          diagnostics.devMiddlewareHits += 1;
          next();
          diagnostics.devMiddlewareOverheadMs += performance.now() - t0;
          return;
        }
        next();
      });
    },

    async generateBundle(_outputOptions, bundle) {
      if (command !== 'build') return;
      diagnostics.hookOrder.push('generateBundle');

      const bundleEntries = Object.entries(bundle);
      const fontAssets = bundleEntries.filter(
        ([fileName, item]) => item.type === 'asset' && /\.(ttf|otf)$/i.test(fileName),
      );

      if (fontAssets.length === 0) return;

      const fontReplacements = [];
      for (const [ttfFileName, asset] of fontAssets) {
        const sourceDesc = Object.getOwnPropertyDescriptor(asset, 'source');
        if (!diagnostics.bundleAssetShape) {
          diagnostics.bundleAssetShape = {
            keys: Object.keys(asset).sort(),
            sourceType: typeof asset.source,
            sourceConstructor: asset.source?.constructor?.name ?? null,
            sourceWritable: sourceDesc ? sourceDesc.writable : null,
            hasName: 'name' in asset,
            hasNames: 'names' in asset,
            hasOriginalFileName: 'originalFileName' in asset,
            hasOriginalFileNames: 'originalFileNames' in asset,
          };
        }

        const fontBytes = Buffer.from(asset.source);
        const cacheRes = await subsetAndCacheFont({
          fontBytes,
          codepoints,
          pluginOptions,
          pluginVersion,
          cacheDir,
        });

        diagnostics.cacheEvents.push({
          ttfFileName,
          key: cacheRes.key,
          hit: cacheRes.hit,
          durationMs: Number(cacheRes.durationMs.toFixed(3)),
          encodeMs: Number(cacheRes.encodeMs.toFixed(3)),
          inputBytes: cacheRes.inputBytes,
          outputBytes: cacheRes.outputBytes,
          validWoff2Magic: cacheRes.validWoff2Magic,
        });

        const stem = path.posix
          .basename(ttfFileName, path.posix.extname(ttfFileName))
          .replace(/-[A-Za-z0-9_-]{6,16}$/, '');
        const refId = this.emitFile({
          type: 'asset',
          name: `${stem}.woff2`,
          source: cacheRes.bytes,
        });
        const woff2FileName = this.getFileName(refId);

        delete bundle[ttfFileName];

        fontReplacements.push({
          ttfFileName,
          woff2FileName,
          ttfBaseName: path.posix.basename(ttfFileName),
          woff2BaseName: path.posix.basename(woff2FileName),
        });
        diagnostics.ttfAssets.push({
          from: ttfFileName,
          to: woff2FileName,
          outputBytes: cacheRes.outputBytes,
        });
      }

      const cssRenames = new Map();
      const cssEntries = Object.entries(bundle).filter(
        ([fileName, item]) => item.type === 'asset' && fileName.endsWith('.css'),
      );

      for (const [cssFileName, cssAsset] of cssEntries) {
        const cssDir = path.posix.dirname(cssFileName);
        let updatedCss = sourceToString(cssAsset.source);
        let cssChanged = false;

        for (const rep of fontReplacements) {
          const relFromCss = path.posix.relative(cssDir, rep.ttfFileName);
          const relWoff2FromCss = path.posix.relative(cssDir, rep.woff2FileName);

          // Try exact full bundle path first (e.g. "assets/Font-abc.ttf") so "/subpath/assets/..."
          // and "/assets/..." keep their prefix, then relative path from CSS dir (e.g. "./Font-abc.ttf"
          // or "Font-abc.ttf" for base: './').
          const fullPass = replaceFontUrlAndFormat(updatedCss, [rep.ttfFileName], rep.woff2FileName);
          if (fullPass.changed) {
            updatedCss = fullPass.css;
            cssChanged = true;
          } else {
            const relCandidates = [relFromCss, rep.ttfBaseName];
            const relPass = replaceFontUrlAndFormat(
              updatedCss,
              relCandidates,
              relWoff2FromCss.startsWith('.') ? relWoff2FromCss : relWoff2FromCss,
            );
            if (relPass.changed) {
              updatedCss = relPass.css;
              cssChanged = true;
            }
          }
        }

        if (cssChanged) {
          const newCssFileName = deriveHashedCssFileName(cssFileName, updatedCss);
          // Always delete + emitFile for renamed CSS assets (avoids mutating frozen Rolldown objects).
          delete bundle[cssFileName];
          this.emitFile({
            type: 'asset',
            fileName: newCssFileName,
            source: updatedCss,
          });
          cssRenames.set(cssFileName, newCssFileName);
          diagnostics.cssRenames[cssFileName] = newCssFileName;
        }
      }

      if (cssRenames.size === 0) return;

      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'asset' && fileName.endsWith('.html')) {
          let html = sourceToString(item.source);
          let changed = false;
          for (const [oldCss, newCss] of cssRenames.entries()) {
            const oldBase = path.posix.basename(oldCss);
            const newBase = path.posix.basename(newCss);
            if (html.includes(oldCss)) {
              html = html.split(oldCss).join(newCss);
              changed = true;
            } else if (html.includes(oldBase)) {
              html = html.split(oldBase).join(newBase);
              changed = true;
            }
          }
          if (changed) {
            safeReplaceAsset(this, bundle, fileName, html, diagnostics, 'html');
            diagnostics.htmlUpdates.push(fileName);
          }
        } else if (item.type === 'chunk') {
          let code = item.code;
          let changed = false;
          for (const [oldCss, newCss] of cssRenames.entries()) {
            const oldBase = path.posix.basename(oldCss);
            const newBase = path.posix.basename(newCss);
            if (code.includes(oldCss)) {
              code = code.split(oldCss).join(newCss);
              changed = true;
            } else if (code.includes(oldBase)) {
              code = code.split(oldBase).join(newBase);
              changed = true;
            }
            if (item.viteMetadata?.importedCss?.has(oldCss)) {
              item.viteMetadata.importedCss.delete(oldCss);
              item.viteMetadata.importedCss.add(newCss);
            }
          }
          if (changed) {
            item.code = code;
            diagnostics.jsChunkUpdates.push(fileName);
          }
        }
      }
    },
  };
}
