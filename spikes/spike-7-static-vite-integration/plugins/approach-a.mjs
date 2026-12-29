import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  findManifestKey,
  replaceAssetHash,
  resolveBuiltAssetUrl,
  stripTrailingViteHash,
} from './core/built-url.mjs';
import { scanFinalBundle } from './core/extractor.mjs';
import {
  DEFAULT_WOFF2_CACHE_DIR,
  sha256Hex,
  subsetToWoff2,
} from './core/font-engine.mjs';

function asUtf8(source) {
  return typeof source === 'string' ? source : Buffer.from(source).toString('utf8');
}

function asBytes(source) {
  return typeof source === 'string' ? Buffer.from(source, 'utf8') : Buffer.from(source);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceFilenameRefs(content, oldFileName, newFileName) {
  const oldBase = path.posix.basename(oldFileName);
  const newBase = path.posix.basename(newFileName);

  let next = content.split(oldFileName).join(newFileName);
  if (oldBase !== oldFileName) {
    next = next.split(`./${oldBase}`).join(`./${newBase}`);
    next = next.split(oldBase).join(newBase);
  }
  return next;
}

function replaceRefWithToken(content, oldFileName, token) {
  const oldBase = path.posix.basename(oldFileName);
  let next = content.split(oldFileName).join(`__SKERA_FULL_${token}__`);
  if (oldBase !== oldFileName) {
    next = next.split(`./${oldBase}`).join(`__SKERA_REL_${token}__`);
    next = next.split(oldBase).join(`__SKERA_BASE_${token}__`);
  }
  return next;
}

function resolveRefToken(content, token, newFileName) {
  const newBase = path.posix.basename(newFileName);
  return content
    .split(`__SKERA_FULL_${token}__`)
    .join(newFileName)
    .split(`__SKERA_REL_${token}__`)
    .join(`./${newBase}`)
    .split(`__SKERA_BASE_${token}__`)
    .join(newBase);
}

/**
 * Proxy-safe asset replacement for Vite 8 Rolldown bundle objects.
 * Never mutates `asset.source` directly; deletes old entry and re-emits via `this.emitFile`.
 */
function replaceAssetViaEmit(ctx, bundle, fileName, newSource) {
  delete bundle[fileName];
  ctx.emitFile({
    type: 'asset',
    fileName,
    source: newSource,
  });
}

function rewriteManifestObject(manifest, fileRenameMap, fontRenameMap) {
  const allFileRenames = new Map([...fontRenameMap, ...fileRenameMap]);
  const updated = {};
  const manifestKeyRenames = new Map();

  // Check if any manifest key itself matches an old chunk/asset path (e.g. `_shared-HASH.js` or asset src)
  for (const oldKey of Object.keys(manifest)) {
    const cleanOld = oldKey.startsWith('_') ? oldKey.slice(1) : oldKey;
    for (const [oldFile, newFile] of allFileRenames.entries()) {
      const oldBase = path.posix.basename(oldFile);
      const newBase = path.posix.basename(newFile);
      if (oldKey === oldFile) {
        manifestKeyRenames.set(oldKey, newFile);
      } else if (oldKey.startsWith('_') && cleanOld === oldBase) {
        manifestKeyRenames.set(oldKey, `_${newBase}`);
      }
    }
  }

  for (const [key, entry] of Object.entries(manifest)) {
    const nextKey = manifestKeyRenames.get(key) || key;
    const nextEntry = { ...entry };

    if (typeof nextEntry.file === 'string' && allFileRenames.has(nextEntry.file)) {
      nextEntry.file = allFileRenames.get(nextEntry.file);
    }
    if (Array.isArray(nextEntry.css)) {
      nextEntry.css = nextEntry.css.map((c) => allFileRenames.get(c) || c);
    }
    if (Array.isArray(nextEntry.assets)) {
      nextEntry.assets = nextEntry.assets.map((a) => allFileRenames.get(a) || a);
    }
    if (Array.isArray(nextEntry.imports)) {
      nextEntry.imports = nextEntry.imports.map((imp) => manifestKeyRenames.get(imp) || imp);
    }
    if (Array.isArray(nextEntry.dynamicImports)) {
      nextEntry.dynamicImports = nextEntry.dynamicImports.map(
        (imp) => manifestKeyRenames.get(imp) || imp,
      );
    }

    updated[nextKey] = nextEntry;
  }

  return updated;
}

/**
 * Rewrites CSS `@font-face` `url(...)` and `format(...)` references (quote-agnostic and
 * allowing zero whitespace before `format(` for Vite 8 LightningCSS).
 */
function rewriteCssFontUrls(cssText, cssFileName, fontReplacements, resolvedConfig) {
  let next = cssText;
  let changed = false;

  for (const rep of fontReplacements) {
    const oldBase = path.posix.basename(rep.oldFileName);
    const re = new RegExp(
      `url\\(\\s*(['"]?)([^)'"]*?${escapeRegExp(oldBase)})\\1\\s*\\)(\\s*format\\(\\s*['"]?(?:truetype|opentype|ttf|otf)['"]?\\s*\\))?`,
      'gi',
    );
    const builtUrl = resolveBuiltAssetUrl(resolvedConfig, rep.newFileName, {
      hostId: cssFileName,
      hostType: 'css',
      type: 'asset',
      ssr: false,
    });
    if (typeof builtUrl !== 'string') {
      throw new Error(`Unsupported renderBuiltUrl runtime object for CSS font URL: ${rep.newFileName}`);
    }

    next = next.replace(re, () => {
      changed = true;
      return `url("${builtUrl}") format("woff2")`;
    });
  }

  return { css: next, changed };
}

/**
 * Approach A: Existing CSS Mutation + Tarjan-SCC Reverse-Topological Rehashing + Manifest Sync.
 * Uses `delete bundle[old]` + `this.emitFile(...)` everywhere for Vite 8 Rolldown Proxy safety.
 */
export function createApproachAPlugin({
  extraChars = '',
  unicodeRanges = [],
  cacheDir = DEFAULT_WOFF2_CACHE_DIR,
  onReport = () => {},
} = {}) {
  let resolvedConfig = null;
  let lastReport = null;
  let pendingManifestSync = null;

  return {
    name: 'spike7-approach-a-css-mutate-scc',
    apply: 'build',
    enforce: 'post',

    configResolved(cfg) {
      resolvedConfig = cfg;
    },

    generateBundle: {
      order: 'post',
      async handler(_outputOptions, bundle) {
        const startedAt = performance.now();
        const manifestKey = findManifestKey(bundle);
        const manifestPresentInPostGenerateBundle = Boolean(manifestKey);

        // 1. Post-treeshake final bundle character extraction
        const extraction = scanFinalBundle(bundle, { extraChars, unicodeRanges });

        // 2. Replace .ttf/.otf assets with subsetted hashed .woff2
        const fontAssets = Object.entries(bundle).filter(
          ([fileName, item]) => item.type === 'asset' && /\.(ttf|otf)$/i.test(fileName),
        );
        const fontReplacements = [];
        const fontRenameMap = new Map();
        const subsetCache = new Map();
        const subsetInfos = [];

        for (const [ttfFileName, ttfAsset] of fontAssets) {
          const originalBytes = asBytes(ttfAsset.source);
          const fontKey = sha256Hex(originalBytes);
          let subsetRes = subsetCache.get(fontKey);
          if (!subsetRes) {
            subsetRes = await subsetToWoff2({
              fontBytes: originalBytes,
              codepoints: extraction.codepoints,
              cacheDir,
            });
            subsetCache.set(fontKey, subsetRes);
          }

          const dir = path.posix.dirname(ttfFileName);
          const ext = path.posix.extname(ttfFileName);
          const stem = stripTrailingViteHash(path.posix.basename(ttfFileName, ext));
          const woff2FileName = path.posix.join(
            dir === '.' ? '' : dir,
            `${stem}-${subsetRes.shortHash}.woff2`,
          );

          if (!bundle[woff2FileName]) {
            this.emitFile({
              type: 'asset',
              fileName: woff2FileName,
              source: subsetRes.bytes,
            });
          }
          delete bundle[ttfFileName];

          fontReplacements.push({ oldFileName: ttfFileName, newFileName: woff2FileName });
          fontRenameMap.set(ttfFileName, woff2FileName);
          subsetInfos.push({
            oldFileName: ttfFileName,
            newFileName: woff2FileName,
            sha256: subsetRes.sha256,
            shortHash: subsetRes.shortHash,
            inputBytes: subsetRes.inputBytes,
            subsetTtfBytes: subsetRes.subsetTtfBytes,
            outputBytes: subsetRes.outputBytes,
            requestedCodepoints: subsetRes.requestedCodepoints,
            coveredCodepoints: subsetRes.coveredCodepoints,
            coveredCodepointList: subsetRes.coveredCodepointList,
            engine: subsetRes.engine,
            hit: subsetRes.hit,
            durationMs: subsetRes.durationMs,
          });
        }

        // 3. Rewrite CSS assets in memory (never mutating Rolldown Proxy objects)
        const mutatedSources = new Map();
        const dirtyKeys = new Set();
        for (const [fileName, entry] of Object.entries(bundle)) {
          if (entry.type !== 'asset' || !fileName.endsWith('.css')) continue;
          const originalCss = asUtf8(entry.source);
          const { css, changed } = rewriteCssFontUrls(
            originalCss,
            fileName,
            fontReplacements,
            resolvedConfig,
          );
          if (changed) {
            mutatedSources.set(fileName, css);
            dirtyKeys.add(fileName);
          }
        }

        // Helper reading updated text if already mutated in memory
        const readEntryText = (key) => {
          if (mutatedSources.has(key)) return mutatedSources.get(key);
          const entry = bundle[key];
          return entry.type === 'chunk' ? entry.code : asUtf8(entry.source);
        };

        // 4. Compute transitive reverse-dependency closure (excluding .html / .json / .map)
        let closurePasses = 0;
        let expanded = true;
        while (expanded) {
          closurePasses++;
          expanded = false;
          const knownBases = Array.from(dirtyKeys).map((k) => path.posix.basename(k));
          for (const [key, entry] of Object.entries(bundle)) {
            if (dirtyKeys.has(key)) continue;
            const ext = path.posix.extname(key).toLowerCase();
            if (!['.js', '.mjs', '.cjs', '.css'].includes(ext)) continue;
            const text = entry.type === 'chunk' ? entry.code : asUtf8(entry.source);
            if (knownBases.some((b) => text.includes(b))) {
              dirtyKeys.add(key);
              expanded = true;
            }
          }
        }

        const orderedDirty = Array.from(dirtyKeys).sort();
        const edges = new Map();
        for (const oldKey of orderedDirty) {
          const text = readEntryText(oldKey);
          const outDeps = [];
          for (const depKey of orderedDirty) {
            if (depKey === oldKey) continue;
            const depBase = path.posix.basename(depKey);
            if (text.includes(depKey) || text.includes(depBase)) {
              outDeps.push(depKey);
            }
          }
          edges.set(oldKey, outDeps);
        }

        // 5. Tarjan SCC reverse-topological rehashing
        let nextIndex = 0;
        const indices = new Map();
        const lowlink = new Map();
        const onStack = new Set();
        const tarjanStack = [];
        const sccs = [];

        const strongConnect = (v) => {
          indices.set(v, nextIndex);
          lowlink.set(v, nextIndex);
          nextIndex++;
          tarjanStack.push(v);
          onStack.add(v);

          for (const w of edges.get(v) || []) {
            if (!indices.has(w)) {
              strongConnect(w);
              lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
            } else if (onStack.has(w)) {
              lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
            }
          }

          if (lowlink.get(v) === indices.get(v)) {
            const comp = [];
            let w;
            do {
              w = tarjanStack.pop();
              onStack.delete(w);
              comp.push(w);
            } while (w !== v);
            sccs.push(comp.sort());
          }
        };

        for (const node of orderedDirty) {
          if (!indices.has(node)) strongConnect(node);
        }

        const cyclicGraphDetected = sccs.some((c) => c.length > 1);
        const keyMapping = new Map();
        const finalTexts = new Map();

        for (const comp of sccs) {
          const compSet = new Set(comp);
          const compTokens = new Map(comp.map((k, idx) => [k, `SCC_${idx}`]));
          const normInComp = new Map();

          for (const oldKey of comp) {
            let text = readEntryText(oldKey);
            for (const depKey of edges.get(oldKey) || []) {
              if (compSet.has(depKey)) {
                text = replaceRefWithToken(text, depKey, compTokens.get(depKey));
              } else {
                text = replaceFilenameRefs(text, depKey, keyMapping.get(depKey).newKey);
              }
            }
            normInComp.set(oldKey, text);
            const newHash = sha256Hex(Buffer.from(text, 'utf8'), 8);
            const newKey = replaceAssetHash(oldKey, newHash);
            keyMapping.set(oldKey, { newKey, newHash });
          }

          for (const oldKey of comp) {
            let text = normInComp.get(oldKey);
            for (const [depKey, token] of compTokens.entries()) {
              text = resolveRefToken(text, token, keyMapping.get(depKey).newKey);
            }
            finalTexts.set(oldKey, text);
          }
        }

        // 6. Delete dirty assets/chunks (+ sourcemaps) and re-emit via this.emitFile
        const fileRenameMap = new Map();
        const renameLog = [];
        const pendingDeletes = [];
        const pendingEmits = [];

        for (const oldKey of orderedDirty) {
          const entry = bundle[oldKey];
          const { newKey, newHash } = keyMapping.get(oldKey);
          let finalText = finalTexts.get(oldKey);

          const oldMapKey = `${oldKey}.map`;
          const newMapKey = `${newKey}.map`;
          if (bundle[oldMapKey]) {
            finalText = finalText
              .split(path.posix.basename(oldMapKey))
              .join(path.posix.basename(newMapKey));
            const mapSource = asUtf8(bundle[oldMapKey].source)
              .split(path.posix.basename(oldKey))
              .join(path.posix.basename(newKey));
            pendingDeletes.push(oldMapKey);
            pendingEmits.push({ fileName: newMapKey, source: mapSource });
            renameLog.push({ oldKey: oldMapKey, newKey: newMapKey, kind: 'sourcemap' });
          }

          pendingDeletes.push(oldKey);
          pendingEmits.push({ fileName: newKey, source: Buffer.from(finalText, 'utf8') });
          fileRenameMap.set(oldKey, newKey);
          renameLog.push({
            oldKey,
            newKey,
            kind: entry.type === 'chunk' ? 'js' : path.posix.extname(oldKey).slice(1),
            contentHash: newHash,
          });
        }

        for (const oldKey of pendingDeletes) {
          delete bundle[oldKey];
        }
        for (const asset of pendingEmits) {
          this.emitFile({
            type: 'asset',
            fileName: asset.fileName,
            source: asset.source,
          });
        }

        // 7. Update remaining non-dirty HTML / JS / CSS entries (Proxy-safe for assets)
        const newlyEmittedKeys = new Set(pendingEmits.map((a) => a.fileName));
        const htmlUpdates = [];
        const nonDirtyChunkUpdates = [];
        const orderedRenames = Array.from(fileRenameMap.entries());
        const htmlEntriesToReplace = [];

        for (const [key, entry] of Object.entries(bundle)) {
          if (newlyEmittedKeys.has(key)) continue;
          if (manifestKey && key === manifestKey) continue;
          const ext = path.posix.extname(key).toLowerCase();
          if (!['.html', '.htm', '.js', '.mjs', '.cjs', '.css'].includes(ext)) continue;

          const content = entry.type === 'chunk' ? entry.code : asUtf8(entry.source);
          let updated = content;
          for (const [oldKey, newKey] of orderedRenames) {
            updated = replaceFilenameRefs(updated, oldKey, newKey);
          }
          // Also check direct font refs (e.g. <link rel="preload" href="...ttf">)
          for (const [oldFont, newFont] of fontRenameMap.entries()) {
            updated = replaceFilenameRefs(updated, oldFont, newFont);
          }

          if (updated !== content) {
            if (entry.type === 'chunk') {
              entry.code = updated;
              if (entry.viteMetadata?.importedCss) {
                for (const [oldKey, newKey] of orderedRenames) {
                  if (entry.viteMetadata.importedCss.has(oldKey)) {
                    entry.viteMetadata.importedCss.delete(oldKey);
                    entry.viteMetadata.importedCss.add(newKey);
                  }
                }
              }
              if (entry.viteMetadata?.importedAssets) {
                for (const [oldFont, newFont] of fontRenameMap.entries()) {
                  if (entry.viteMetadata.importedAssets.has(oldFont)) {
                    entry.viteMetadata.importedAssets.delete(oldFont);
                    entry.viteMetadata.importedAssets.add(newFont);
                  }
                }
              }
              nonDirtyChunkUpdates.push(key);
            } else {
              htmlEntriesToReplace.push({ key, updated });
            }
          }
        }

        for (const { key, updated } of htmlEntriesToReplace) {
          replaceAssetViaEmit(this, bundle, key, updated);
          htmlUpdates.push(key);
        }

        // 8. Sync `.vite/manifest.json` (in generateBundle if already emitted, else writeBundle fallback)
        let manifestSyncStage = 'none';
        let manifestUpdated = false;
        if (manifestKey && bundle[manifestKey]) {
          const manifestObj = JSON.parse(asUtf8(bundle[manifestKey].source));
          const synced = rewriteManifestObject(manifestObj, fileRenameMap, fontRenameMap);
          replaceAssetViaEmit(this, bundle, manifestKey, JSON.stringify(synced, null, 2));
          manifestSyncStage = 'generateBundle';
          manifestUpdated = true;
        } else if (resolvedConfig?.build?.manifest) {
          pendingManifestSync = { fileRenameMap, fontRenameMap };
          manifestSyncStage = 'writeBundle-pending';
        }

        lastReport = {
          approach: 'A',
          manifestPresentInPostGenerateBundle,
          manifestKey,
          manifestSyncStage,
          manifestUpdated,
          htmlUpdates,
          nonDirtyChunkUpdates,
          extraction: {
            durationMs: extraction.durationMs,
            scannedFiles: extraction.scannedFiles,
            totalCodepoints: extraction.codepoints.length,
            hangulCount: extraction.hangulCount,
            codepoints: extraction.codepoints,
            warnings: extraction.warnings,
          },
          subsetInfos,
          closurePasses,
          dirtyClosure: orderedDirty,
          cyclicGraphDetected,
          sccs,
          renameLog,
          totalPluginMs: Number((performance.now() - startedAt).toFixed(3)),
        };

        if (manifestSyncStage !== 'writeBundle-pending') {
          onReport(lastReport);
        }
      },
    },

    writeBundle() {
      if (!pendingManifestSync || !lastReport) return;
      const outDir = path.resolve(resolvedConfig.root, resolvedConfig.build.outDir);
      const manifestSetting = resolvedConfig.build.manifest;
      const manifestRel =
        typeof manifestSetting === 'string' ? manifestSetting : '.vite/manifest.json';
      const manifestAbs = path.join(outDir, manifestRel);
      if (fs.existsSync(manifestAbs)) {
        const raw = JSON.parse(fs.readFileSync(manifestAbs, 'utf8'));
        const synced = rewriteManifestObject(
          raw,
          pendingManifestSync.fileRenameMap,
          pendingManifestSync.fontRenameMap,
        );
        fs.writeFileSync(manifestAbs, JSON.stringify(synced, null, 2));
        lastReport.manifestSyncStage = 'writeBundle-fallback';
        lastReport.manifestUpdated = true;
        lastReport.manifestKey = manifestRel;
      } else {
        lastReport.manifestSyncStage = 'writeBundle-missing';
      }
      pendingManifestSync = null;
      onReport(lastReport);
    },
  };
}
