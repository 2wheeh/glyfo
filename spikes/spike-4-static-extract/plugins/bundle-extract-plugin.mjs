import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  createDeterministicSubsetStub,
  decodeCssEscapes,
  decodeHtmlNumericEntities,
  decodeJsUnicodeEscapes,
  extractCodepointsFromString,
  isHangulCodepoint,
  mergeCodepoints,
  readTtfCmapCodepoints,
  sha256Hex,
  stripCommentsLexer,
  summarizeCodepoints,
} from './extractors.mjs';
import { scanSourceDirectory } from './source-scan.mjs';

function asUtf8(source) {
  return typeof source === 'string' ? source : Buffer.from(source).toString('utf8');
}

function asBytes(source) {
  return typeof source === 'string' ? Buffer.from(source, 'utf8') : Buffer.from(source);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replaces the trailing Vite hash segment (e.g. `assets/index-AbCd1234.css` -> `assets/index-<newHash>.css`).
 * Falls back to inserting `-<newHash>` before extension if no hash suffix is present.
 */
function replaceAssetHash(fileName, newHash) {
  const ext = path.posix.extname(fileName);
  const withoutExt = fileName.slice(0, fileName.length - ext.length);
  // Match Vite's trailing 8-char base64url hash segment (which may contain '_' or '-')
  const viteHashMatch = /^(.*)-([A-Za-z0-9_-]{8})$/.exec(withoutExt);
  if (viteHashMatch && viteHashMatch[1].length > viteHashMatch[1].lastIndexOf('/') + 1) {
    return `${viteHashMatch[1]}-${newHash}${ext}`;
  }
  const dashIdx = withoutExt.lastIndexOf('-');
  if (dashIdx > withoutExt.lastIndexOf('/')) {
    return `${withoutExt.slice(0, dashIdx + 1)}${newHash}${ext}`;
  }
  return `${withoutExt}-${newHash}${ext}`;
}

function replaceFilenameRefs(content, oldFileName, newFileName) {
  const oldBase = path.posix.basename(oldFileName);
  const newBase = path.posix.basename(newFileName);

  // Replace full path first, then relative ./basename, then bare basename
  let next = content.split(oldFileName).join(newFileName);
  if (oldBase !== oldFileName) {
    next = next.split(`./${oldBase}`).join(`./${newBase}`);
    next = next.split(oldBase).join(newBase);
  }
  return next;
}

function replaceRefWithToken(content, oldFileName, token) {
  const oldBase = path.posix.basename(oldFileName);
  const fullToken = `__SKERA_FULL_${token}__`;
  const relToken = `__SKERA_REL_${token}__`;
  const baseToken = `__SKERA_BASE_${token}__`;

  let next = content.split(oldFileName).join(fullToken);
  if (oldBase !== oldFileName) {
    next = next.split(`./${oldBase}`).join(relToken);
    next = next.split(oldBase).join(baseToken);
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
 * Extracts codepoints from every emitted HTML, JS, and CSS file in a Rollup/Rolldown bundle.
 * Also tracks raw vs comment-stripped bundle metrics so surviving license/sourceMap comments are visible.
 */
export function scanBundle(bundle, { extraChars = '', unicodeRanges = [], stripSurvivingComments = false } = {}) {
  const startMs = performance.now();
  const extracted = new Set();
  const rawOnlyExtracted = new Set();
  const survivingComments = [];
  const fileMetrics = [];
  const escapeWarnings = [];
  const escapeStats = {
    jsAstral: 0,
    jsSurrogatePairs: 0,
    jsBmp: 0,
    jsDoubleEscapedBmp: 0,
    cssDecoded: 0,
  };
  const bundleKeys = Object.keys(bundle).sort();

  for (const [fileName, output] of Object.entries(bundle)) {
    const ext = path.posix.extname(fileName).toLowerCase();
    if (!['.html', '.htm', '.js', '.mjs', '.cjs', '.css'].includes(ext)) continue;

    const raw = output.type === 'chunk' ? output.code : asUtf8(output.source);
    const scannedText = stripSurvivingComments ? stripCommentsLexer(raw, ext, { keepLegalComments: false }) : raw;

    // Detect any comments remaining inside emitted bundle files (e.g. /*! @license */ or //# sourceMappingURL=)
    if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
      const legalMatches = raw.match(/\/\*![\s\S]*?\*\//g) || [];
      const smMatches = raw.match(/\/\/# sourceMappingURL=[^\n]*/g) || [];
      for (const c of legalMatches) survivingComments.push({ fileName, kind: 'legal', text: c });
      for (const c of smMatches) survivingComments.push({ fileName, kind: 'sourceMappingURL', text: c });
    } else if (ext === '.css') {
      const legalMatches = raw.match(/\/\*![\s\S]*?\*\//g) || [];
      const smMatches = raw.match(/\/\*# sourceMappingURL=[\s\S]*?\*\//g) || [];
      for (const c of legalMatches) survivingComments.push({ fileName, kind: 'legal', text: c });
      for (const c of smMatches) survivingComments.push({ fileName, kind: 'sourceMappingURL', text: c });
    }

    const before = extracted.size;
    extractCodepointsFromString(raw, rawOnlyExtracted);
    extractCodepointsFromString(scannedText, extracted);

    if (ext === '.css') {
      const res = decodeCssEscapes(scannedText);
      for (const cp of res.codepoints) extracted.add(cp);
      escapeStats.cssDecoded += res.stats.decoded;
      escapeWarnings.push(...res.warnings);
    } else if (ext === '.html' || ext === '.htm') {
      const res = decodeHtmlNumericEntities(scannedText);
      for (const cp of res) extracted.add(cp);
    } else {
      const res = decodeJsUnicodeEscapes(scannedText);
      for (const cp of res.codepoints) extracted.add(cp);
      escapeStats.jsAstral += res.stats.astral;
      escapeStats.jsSurrogatePairs += res.stats.surrogatePairs;
      escapeStats.jsBmp += res.stats.bmp;
      escapeStats.jsDoubleEscapedBmp += res.stats.doubleEscapedBmp;
      escapeWarnings.push(...res.warnings);
    }

    fileMetrics.push({
      file: fileName,
      type: output.type,
      bytes: Buffer.byteLength(raw, 'utf8'),
      addedCodepoints: extracted.size - before,
      hangulCount: [...extractCodepointsFromString(scannedText)].filter(isHangulCodepoint).length,
    });
  }

  const merged = mergeCodepoints({
    extracted,
    extraChars,
    unicodeRanges,
  });

  return {
    durationMs: +(performance.now() - startMs).toFixed(3),
    bundleKeys,
    fileMetrics,
    rawExtracted: extracted,
    rawSummary: summarizeCodepoints(extracted),
    withoutEscapeDecodeSummary: summarizeCodepoints(rawOnlyExtracted),
    merged,
    summary: summarizeCodepoints(merged.codepointSet),
    escapeStats,
    survivingComments,
    warnings: [...escapeWarnings, ...merged.warnings],
    errors: merged.errors,
  };
}

/**
 * Rewrites CSS url(...) references for each original TTF asset to the emitted WOFF2 asset
 * and normalizes format('truetype') -> format('woff2').
 */
function rewriteCssFontUrls(cssText, fontReplacements) {
  let next = cssText;
  let changed = false;

  for (const { oldFileName, newFileName } of fontReplacements) {
    const oldBase = path.posix.basename(oldFileName);
    const pattern = new RegExp(
      `url\\(\\s*(['"]?)([^)'"]*${escapeRegExp(oldBase)})\\1\\s*\\)(\\s*format\\(\\s*(['"]?)truetype\\4\\s*\\))?`,
      'gi',
    );
    next = next.replace(pattern, (full, quote, matchedUrl, _fmtClause) => {
      changed = true;
      const prefixIdx = matchedUrl.lastIndexOf(oldBase);
      const urlPrefix = matchedUrl.slice(0, prefixIdx);
      const newUrl = `${urlPrefix}${path.posix.basename(newFileName)}`;
      const q = quote || '';
      return `url(${q}${newUrl}${q}) format('woff2')`;
    });
  }

  return { css: next, changed };
}

/**
 * Placeholder-based graph-consistent hash rewrite for mutated CSS assets and affected JS chunks.
 * Solves cyclic chunk graphs (e.g. entry index.js <-> lazy LazyBanner.js) in one deterministic
 * pass — mirroring Rollup's internal `!~{...}~` hash placeholder strategy — so zero broken or
 * stale references can remain.
 */
function runCascadingHashRewrite(pluginCtx, bundle) {
  const renameLog = [];
  const dirtyKeys = new Set();

  // Seed with CSS assets mutated by font URL/format rewrite
  for (const [key, entry] of Object.entries(bundle)) {
    if (entry.type === 'asset' && key.endsWith('.css') && entry.__skeraMutated) {
      dirtyKeys.add(key);
      delete entry.__skeraMutated;
    }
  }
  if (dirtyKeys.size === 0) {
    return { passes: 0, dirtyClosure: [], cyclicGraphDetected: false, renameLog, converged: true };
  }

  // 1. Compute transitive reverse-dependency closure (stopping at unhashed .html files)
  let closurePasses = 0;
  let expanded = true;
  while (expanded) {
    closurePasses++;
    expanded = false;
    const knownBases = [...dirtyKeys].map((k) => path.posix.basename(k));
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

  const orderedDirty = [...dirtyKeys].sort();

  // 2. Build dependency edges among dirty nodes
  const edges = new Map();
  for (const oldKey of orderedDirty) {
    const entry = bundle[oldKey];
    const text = entry.type === 'chunk' ? entry.code : asUtf8(entry.source);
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

  // 3. Tarjan SCC so we hash leaves first (exact disk SHA-256) and substitute resolved dep
  //    hashes into downstream SCCs. Only intra-SCC (cyclic) edges use placeholders — matching
  //    Rollup's chunk hashing while guaranteeing B vs B2 changes downstream JS chunk hashes!
  let nextIndex = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const tarjanStack = [];
  const sccs = []; // emitted in reverse topological order (dependencies before dependents)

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
      const entry = bundle[oldKey];
      let text = entry.type === 'chunk' ? entry.code : asUtf8(entry.source);
      for (const depKey of edges.get(oldKey) || []) {
        if (compSet.has(depKey)) {
          // Intra-SCC cyclic edge: replace with deterministic placeholder
          text = replaceRefWithToken(text, depKey, compTokens.get(depKey));
        } else {
          // Cross-SCC edge: dependency hash is already finalized!
          text = replaceFilenameRefs(text, depKey, keyMapping.get(depKey).newKey);
        }
      }
      normInComp.set(oldKey, text);
      const newHash = sha256Hex(Buffer.from(text, 'utf8'), 8);
      const newKey = replaceAssetHash(oldKey, newHash);
      keyMapping.set(oldKey, { newKey, newHash });
    }

    // Resolve intra-SCC placeholders once every member of this SCC has its final hash
    for (const oldKey of comp) {
      let text = normInComp.get(oldKey);
      for (const [depKey, token] of compTokens.entries()) {
        text = resolveRefToken(text, token, keyMapping.get(depKey).newKey);
      }
      finalTexts.set(oldKey, text);
    }
  }

  // 4. Rename sourcemaps, delete old & emit new assets
  const pendingDeletes = [];
  const pendingEmits = [];

  for (const oldKey of orderedDirty) {
    const entry = bundle[oldKey];
    const { newKey, newHash } = keyMapping.get(oldKey);
    let finalText = finalTexts.get(oldKey);

    const oldMapKey = `${oldKey}.map`;
    const newMapKey = `${newKey}.map`;
    if (bundle[oldMapKey]) {
      const oldMapBase = path.posix.basename(oldMapKey);
      const newMapBase = path.posix.basename(newMapKey);
      finalText = finalText.split(oldMapBase).join(newMapBase);
      const mapSource = asUtf8(bundle[oldMapKey].source)
        .split(path.posix.basename(oldKey))
        .join(path.posix.basename(newKey));
      pendingDeletes.push(oldMapKey);
      pendingEmits.push({ fileName: newMapKey, source: mapSource });
      renameLog.push({ oldKey: oldMapKey, newKey: newMapKey, kind: 'sourcemap', pass: 1 });
    }

    pendingDeletes.push(oldKey);
    pendingEmits.push({ fileName: newKey, source: Buffer.from(finalText, 'utf8') });
    renameLog.push({
      oldKey,
      newKey,
      kind: entry.type === 'chunk' ? 'js' : path.posix.extname(oldKey).slice(1),
      pass: 1,
      contentHash: newHash,
    });
  }

  for (const oldKey of pendingDeletes) {
    delete bundle[oldKey];
  }
  for (const asset of pendingEmits) {
    pluginCtx.emitFile({
      type: 'asset',
      fileName: asset.fileName,
      source: asset.source,
    });
  }

  // 5. Update all remaining non-dirty entries (index.html, unaffected chunks/assets)
  const orderedRenames = renameLog.filter((r) => r.kind !== 'sourcemap');
  const newlyEmittedKeys = new Set(pendingEmits.map((a) => a.fileName));
  for (const [key, entry] of Object.entries(bundle)) {
    if (newlyEmittedKeys.has(key)) continue;
    const ext = path.posix.extname(key).toLowerCase();
    if (!['.html', '.htm', '.js', '.mjs', '.cjs', '.css', '.json'].includes(ext)) continue;

    const content = entry.type === 'chunk' ? entry.code : asUtf8(entry.source);
    let updated = content;
    for (const { oldKey, newKey } of orderedRenames) {
      updated = replaceFilenameRefs(updated, oldKey, newKey);
    }

    if (updated !== content) {
      if (entry.type === 'chunk') {
        entry.code = updated;
        if (entry.viteMetadata?.importedCss) {
          for (const { oldKey, newKey } of orderedRenames) {
            if (entry.viteMetadata.importedCss.has(oldKey)) {
              entry.viteMetadata.importedCss.delete(oldKey);
              entry.viteMetadata.importedCss.add(newKey);
            }
          }
        }
      } else {
        entry.source = updated;
      }
    }
  }

  return {
    passes: closurePasses,
    dirtyClosure: orderedDirty,
    cyclicGraphDetected,
    renameLog,
    converged: true,
  };
}

/**
 * Spike 4 Vite plugin supporting:
 * - mode: 'source-a1' | 'source-a2' | 'bundle-unfixed' | 'bundle-fixed'
 */
export function createSpike4Plugin({
  mode,
  appRoot,
  extraChars = '',
  unicodeRanges = [],
  fontMatch = 'Pretendard-Regular',
  stripBundleComments = false,
  onReport = () => {},
}) {
  return {
    name: `spike4-static-extract-${mode}`,
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const totalStart = performance.now();
        const initialBundleKeys = Object.keys(bundle).sort();
        const hasIndexHtmlInBundle = initialBundleKeys.includes('index.html');

        // 1. Extract codepoints according to mode
        let extraction;
        let bundleScanWithoutCommentStrip = null;
        if (mode === 'source-a1') {
          extraction = scanSourceDirectory({
            appRoot,
            stripComments: false,
            decodeEscapes: true,
            extraChars,
            unicodeRanges,
          });
        } else if (mode === 'source-a2') {
          extraction = scanSourceDirectory({
            appRoot,
            stripComments: true,
            decodeEscapes: true,
            extraChars,
            unicodeRanges,
          });
        } else {
          bundleScanWithoutCommentStrip = scanBundle(bundle, {
            extraChars,
            unicodeRanges,
            stripSurvivingComments: false,
          });
          extraction = stripBundleComments
            ? scanBundle(bundle, {
                extraChars,
                unicodeRanges,
                stripSurvivingComments: true,
              })
            : bundleScanWithoutCommentStrip;
        }

        // 2. Locate bundled .ttf font asset(s)
        const fontAssets = Object.entries(bundle).filter(
          ([fileName, item]) =>
            item.type === 'asset' &&
            fileName.toLowerCase().endsWith('.ttf') &&
            fileName.includes(fontMatch),
        );

        const fontReplacements = [];
        const subsetInfos = [];

        for (const [ttfFileName, ttfAsset] of fontAssets) {
          const originalBytes = asBytes(ttfAsset.source);
          const cmapSet = readTtfCmapCodepoints(originalBytes);
          const stub = createDeterministicSubsetStub(
            originalBytes,
            extraction.merged.codepoints,
            cmapSet,
          );
          const dir = path.posix.dirname(ttfFileName);
          const baseName = path.posix.basename(ttfFileName, path.posix.extname(ttfFileName));
          const cleanBase = baseName.replace(/-[A-Za-z0-9_-]{8}$/, '');
          const woff2FileName = path.posix.join(
            dir === '.' ? '' : dir,
            `${cleanBase}-${stub.contentHash}.woff2`,
          );

          this.emitFile({
            type: 'asset',
            fileName: woff2FileName,
            source: stub.bytes,
          });
          delete bundle[ttfFileName];

          fontReplacements.push({ oldFileName: ttfFileName, newFileName: woff2FileName });
          subsetInfos.push({
            oldFileName: ttfFileName,
            newFileName: woff2FileName,
            originalBytes: originalBytes.byteLength,
            cmapCount: cmapSet.size,
            stubBytes: stub.bytes.byteLength,
            contentHash: stub.contentHash,
            fontSha256: stub.fontSha256,
            codepointsSha256: stub.codepointsSha256,
            requestedCount: stub.requestedCount,
            coveredCount: stub.coveredCount,
          });
        }

        // 3. Rewrite CSS url(...) and format('truetype') -> format('woff2')
        const mutatedCssFiles = [];
        for (const [fileName, item] of Object.entries(bundle)) {
          if (item.type !== 'asset' || !fileName.endsWith('.css')) continue;
          const originalCss = asUtf8(item.source);
          const { css, changed } = rewriteCssFontUrls(originalCss, fontReplacements);
          if (changed) {
            item.source = css;
            item.__skeraMutated = true;
            mutatedCssFiles.push({
              fileName,
              oldHash: sha256Hex(originalCss, 8),
              newContentHash: sha256Hex(css, 8),
            });
          }
        }

        // 4. For fixed modes, recompute CSS hashes, rename, and cascade through HTML/JS/CSS
        let hashRewrite = { passes: 0, renameLog: [], converged: true };
        if (mode !== 'bundle-unfixed') {
          hashRewrite = runCascadingHashRewrite(this, bundle);
        } else {
          // Clean up internal marker before output
          for (const item of Object.values(bundle)) {
            if (item.__skeraMutated) delete item.__skeraMutated;
          }
        }

        const totalMs = +(performance.now() - totalStart).toFixed(3);
        onReport({
          mode,
          hasIndexHtmlInBundle,
          initialBundleKeys,
          finalBundleKeys: Object.keys(bundle).sort(),
          extraction,
          bundleScanWithoutCommentStrip,
          subsetInfos,
          mutatedCssFiles,
          hashRewrite,
          totalPluginMs: totalMs,
        });
      },
    },
  };
}
