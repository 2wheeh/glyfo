import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { findManifestKey, resolveBuiltAssetUrl } from './core/built-url.mjs';
import { scanFinalBundle } from './core/extractor.mjs';
import {
  DEFAULT_WOFF2_CACHE_DIR,
  sha256Hex,
  subsetToWoff2,
} from './core/font-engine.mjs';

function asUtf8(source) {
  return typeof source === 'string' ? source : Buffer.from(source).toString('utf8');
}

function replaceAssetViaEmit(ctx, bundle, fileName, newSource) {
  delete bundle[fileName];
  ctx.emitFile({
    type: 'asset',
    fileName,
    source: newSource,
  });
}

function injectStylesheetIntoHtml(html, href) {
  const linkTag = `    <link rel="stylesheet" crossorigin href="${href}">\n`;
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${linkTag}  </head>`);
  }
  return `${linkTag}${html}`;
}

function manifestHasFile(manifestObj, fileName) {
  for (const entry of Object.values(manifestObj)) {
    if (entry.file === fileName) return true;
    if (Array.isArray(entry.css) && entry.css.includes(fileName)) return true;
    if (Array.isArray(entry.assets) && entry.assets.includes(fileName)) return true;
  }
  return false;
}

function patchManifestEntries(manifestObj, fontsCssFileName, woff2FileNames) {
  let patchedEntryCount = 0;
  const updated = {};
  for (const [key, entry] of Object.entries(manifestObj)) {
    if (entry.isEntry) {
      patchedEntryCount++;
      const css = Array.isArray(entry.css) ? [...entry.css] : [];
      if (!css.includes(fontsCssFileName)) {
        css.push(fontsCssFileName);
      }
      const assets = Array.isArray(entry.assets) ? [...entry.assets] : [];
      for (const wf of woff2FileNames) {
        if (!assets.includes(wf)) {
          assets.push(wf);
        }
      }
      updated[key] = { ...entry, css, assets };
    } else {
      updated[key] = entry;
    }
  }
  return { updated, patchedEntryCount };
}

/**
 * Approach B: Standalone CSS Emission (`assets/fonts-<hash>.css`) — Zero Existing CSS/JS Mutation.
 * Emits hashed `.woff2` + standalone `fonts-<hash>.css` and injects `<link rel="stylesheet">`
 * into HTML assets without mutating or renaming any existing CSS or JS chunks.
 */
export function createApproachBPlugin({
  fonts = [],
  extraChars = '',
  unicodeRanges = [],
  patchManifest = true,
  cacheDir = DEFAULT_WOFF2_CACHE_DIR,
  onReport = () => {},
} = {}) {
  let resolvedConfig = null;
  let lastReport = null;
  let pendingWriteBundleCheck = null;

  return {
    name: 'spike7-approach-b-standalone-css',
    apply: 'build',
    enforce: 'post',

    configResolved(cfg) {
      resolvedConfig = cfg;
    },

    generateBundle: {
      order: 'post',
      async handler(_outputOptions, bundle) {
        const startedAt = performance.now();
        const assetsDir = resolvedConfig?.build?.assetsDir || 'assets';
        const manifestKey = findManifestKey(bundle);
        const manifestPresentInPostGenerateBundle = Boolean(manifestKey);

        // 1. Post-treeshake final bundle character extraction
        const extraction = scanFinalBundle(bundle, { extraChars, unicodeRanges });

        // 2. Deduplicate font source paths and emit subsetted hashed `.woff2`
        const emittedBySrc = new Map();
        const subsetInfos = [];
        const emittedWoff2Files = [];

        for (const spec of fonts) {
          const absSrc = path.resolve(spec.src);
          if (emittedBySrc.has(absSrc)) continue;

          const subsetRes = await subsetToWoff2({
            fontPath: absSrc,
            codepoints: extraction.codepoints,
            cacheDir,
          });
          const stem = path.posix.basename(absSrc, path.posix.extname(absSrc));
          const woff2FileName = path.posix.join(assetsDir, `${stem}-${subsetRes.shortHash}.woff2`);

          if (!bundle[woff2FileName]) {
            this.emitFile({
              type: 'asset',
              fileName: woff2FileName,
              source: subsetRes.bytes,
            });
          }

          emittedBySrc.set(absSrc, { woff2FileName, subsetRes });
          emittedWoff2Files.push(woff2FileName);
          subsetInfos.push({
            src: absSrc,
            fileName: woff2FileName,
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

        // 3. Emit standalone `assets/fonts-<hash>.css` respecting `base` & `renderBuiltUrl`
        const cssHostPlaceholder = path.posix.join(assetsDir, 'fonts.css');
        const fontFaceBlocks = [];
        const cssFontUrls = [];

        for (const spec of fonts) {
          const absSrc = path.resolve(spec.src);
          const { woff2FileName } = emittedBySrc.get(absSrc);
          const resolvedUrl = resolveBuiltAssetUrl(resolvedConfig, woff2FileName, {
            hostId: cssHostPlaceholder,
            hostType: 'css',
            type: 'asset',
            ssr: false,
          });
          if (typeof resolvedUrl !== 'string') {
            throw new Error(
              `Unsupported renderBuiltUrl runtime object for standalone CSS font URL: ${woff2FileName}`,
            );
          }
          cssFontUrls.push({ family: spec.family, url: resolvedUrl, fileName: woff2FileName });
          fontFaceBlocks.push(
            [
              '@font-face {',
              `  font-family: ${JSON.stringify(spec.family)};`,
              `  src: url("${resolvedUrl}") format("woff2");`,
              `  font-weight: ${spec.weight ?? '400'};`,
              `  font-style: ${spec.style ?? 'normal'};`,
              `  font-display: ${spec.display ?? 'swap'};`,
              '}',
            ].join('\n'),
          );
        }

        const fontsCss = `${fontFaceBlocks.join('\n\n')}\n`;
        const fontsCssHash = sha256Hex(fontsCss, 8);
        const fontsCssFileName = path.posix.join(assetsDir, `fonts-${fontsCssHash}.css`);

        this.emitFile({
          type: 'asset',
          fileName: fontsCssFileName,
          source: fontsCss,
        });

        // 4. Inject `<link rel="stylesheet">` into HTML assets (ZERO mutation of existing CSS/JS!)
        const htmlEntries = Object.entries(bundle).filter(
          ([fileName, item]) => item.type === 'asset' && /\.(html|htm)$/i.test(fileName),
        );
        const htmlInjected = [];
        const htmlLinks = [];

        for (const [htmlFileName, htmlAsset] of htmlEntries) {
          const href = resolveBuiltAssetUrl(resolvedConfig, fontsCssFileName, {
            hostId: htmlFileName,
            hostType: 'html',
            type: 'asset',
            ssr: false,
          });
          if (typeof href !== 'string') {
            throw new Error(
              `Unsupported renderBuiltUrl runtime object for HTML link href: ${fontsCssFileName}`,
            );
          }
          const updatedHtml = injectStylesheetIntoHtml(asUtf8(htmlAsset.source), href);
          replaceAssetViaEmit(this, bundle, htmlFileName, updatedHtml);
          htmlInjected.push(htmlFileName);
          htmlLinks.push({ htmlFileName, href });
        }

        // 5. Observe & optionally patch `.vite/manifest.json`
        let rawManifestContainsFontsCss = null;
        let rawManifestContainsWoff2 = null;
        let manifestPatched = false;
        let manifestPatchStage = 'none';
        let patchedEntryCount = 0;
        let attachedToViteMetadata = false;

        if (manifestKey && bundle[manifestKey]) {
          const rawManifest = JSON.parse(asUtf8(bundle[manifestKey].source));
          rawManifestContainsFontsCss = manifestHasFile(rawManifest, fontsCssFileName);
          rawManifestContainsWoff2 = emittedWoff2Files.every((f) =>
            manifestHasFile(rawManifest, f),
          );

          if (patchManifest) {
            const { updated, patchedEntryCount: count } = patchManifestEntries(
              rawManifest,
              fontsCssFileName,
              emittedWoff2Files,
            );
            patchedEntryCount = count;
            replaceAssetViaEmit(this, bundle, manifestKey, JSON.stringify(updated, null, 2));
            manifestPatched = true;
            manifestPatchStage = 'generateBundle';
          } else {
            manifestPatchStage = 'unpatched';
          }
        } else if (resolvedConfig?.build?.manifest) {
          if (patchManifest) {
            // Attach to entry chunk viteMetadata BEFORE vite:manifest writes (if it runs later)
            for (const entry of Object.values(bundle)) {
              if (entry.type === 'chunk' && entry.isEntry && entry.viteMetadata) {
                entry.viteMetadata.importedCss?.add(fontsCssFileName);
                for (const wf of emittedWoff2Files) {
                  entry.viteMetadata.importedAssets?.add(wf);
                }
                attachedToViteMetadata = true;
                patchedEntryCount++;
              }
            }
          }
          pendingWriteBundleCheck = { fontsCssFileName, emittedWoff2Files, patchManifest };
          manifestPatchStage = 'writeBundle-pending';
        }

        lastReport = {
          approach: 'B',
          manifestPresentInPostGenerateBundle,
          manifestKey,
          rawManifestContainsFontsCss,
          rawManifestContainsWoff2,
          manifestPatched,
          manifestPatchStage,
          patchedEntryCount,
          attachedToViteMetadata,
          fontsCssFileName,
          fontsCssHash,
          fontsCssBytes: Buffer.byteLength(fontsCss, 'utf8'),
          emittedWoff2Files,
          cssFontUrls,
          htmlFilesInjected: htmlInjected,
          htmlLinks,
          existingCssMutatedCount: 0,
          existingJsMutatedCount: 0,
          extraction: {
            durationMs: extraction.durationMs,
            scannedFiles: extraction.scannedFiles,
            totalCodepoints: extraction.codepoints.length,
            hangulCount: extraction.hangulCount,
            codepoints: extraction.codepoints,
            warnings: extraction.warnings,
          },
          subsetInfos,
          totalPluginMs: Number((performance.now() - startedAt).toFixed(3)),
        };

        if (manifestPatchStage !== 'writeBundle-pending') {
          onReport(lastReport);
        }
      },
    },

    writeBundle() {
      if (!pendingWriteBundleCheck || !lastReport) return;
      const outDir = path.resolve(resolvedConfig.root, resolvedConfig.build.outDir);
      const manifestSetting = resolvedConfig.build.manifest;
      const manifestRel =
        typeof manifestSetting === 'string' ? manifestSetting : '.vite/manifest.json';
      const manifestAbs = path.join(outDir, manifestRel);
      const { fontsCssFileName, emittedWoff2Files, patchManifest } = pendingWriteBundleCheck;

      if (fs.existsSync(manifestAbs)) {
        const rawManifest = JSON.parse(fs.readFileSync(manifestAbs, 'utf8'));
        const hasCss = manifestHasFile(rawManifest, fontsCssFileName);
        const hasWoff2 = emittedWoff2Files.every((f) => manifestHasFile(rawManifest, f));
        lastReport.rawManifestContainsFontsCss = hasCss;
        lastReport.rawManifestContainsWoff2 = hasWoff2;
        lastReport.manifestKey = manifestRel;

        if (patchManifest && (!hasCss || !hasWoff2)) {
          const { updated, patchedEntryCount } = patchManifestEntries(
            rawManifest,
            fontsCssFileName,
            emittedWoff2Files,
          );
          fs.writeFileSync(manifestAbs, JSON.stringify(updated, null, 2));
          lastReport.manifestPatched = true;
          lastReport.manifestPatchStage = 'writeBundle-fallback';
          lastReport.patchedEntryCount = patchedEntryCount;
        } else if (patchManifest && hasCss && hasWoff2) {
          lastReport.manifestPatched = true;
          lastReport.manifestPatchStage = lastReport.attachedToViteMetadata
            ? 'viteMetadata-native-manifest'
            : 'native-manifest';
        } else {
          lastReport.manifestPatchStage = 'unpatched';
        }
      } else {
        lastReport.manifestPatchStage = 'writeBundle-missing';
      }

      pendingWriteBundleCheck = null;
      onReport(lastReport);
    },
  };
}
