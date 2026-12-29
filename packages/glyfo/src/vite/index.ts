import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Plugin, ResolvedConfig } from 'vite';

import * as Codepoints from '../core/Codepoints.ts';
import * as Font from '../core/Font.ts';
import * as UnicodeRange from '../core/UnicodeRange.ts';
import * as Css from './Css.ts';
import * as Manifest from './Manifest.ts';
import * as Url from './Url.ts';

const DEV_FONT_PREFIX = '@glyfo/fonts/';

type ResolvedFaceRange =
  | { readonly kind: 'omitted' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'active'; readonly key: string; readonly css: string };

interface HookEnvironment {
  readonly config: ResolvedConfig;
  manifest?: Manifest.ManifestMap;
}

interface DevFontEntry {
  readonly absPath: string;
  readonly contentType: string;
}

interface BuiltFace {
  readonly spec: glyfo.FontFace;
  readonly rangeInfo: ResolvedFaceRange;
  readonly woff2FileName: string;
  readonly preload: boolean;
}

interface OutputDirBuildState {
  readonly expectedOutputs: number;
  completedOutputs: number;
  writtenOutputs: number;
  hasHtml: boolean;
  hasEffectivePreload: boolean;
  readonly emittedWoff2Files: string[];
  readonly emittedWoff2Set: Set<string>;
  readonly emittedCssFiles: string[];
  readonly emittedCssSet: Set<string>;
  readonly deferredFallbackFaces: BuiltFace[];
  readonly deferredFallbackFaceKeys: Set<string>;
  deferredFallbackCssHostPlaceholder: string;
  deferredFallbackAssetsDir: string;
}

interface PendingManifestPatch {
  readonly manifestFileName: string;
  readonly fontsCssFileNames: readonly string[];
  readonly woff2FileNames: readonly string[];
}

function sha256Short(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex').slice(0, 8);
}

function devTokenForPath(absPath: string): string {
  return createHash('sha256').update(absPath).digest('hex').slice(0, 12);
}

function asUtf8(source: string | Uint8Array): string {
  return typeof source === 'string' ? source : Buffer.from(source).toString('utf8');
}

function resolveFaceUnicodeRange(range: UnicodeRange.Input | undefined): ResolvedFaceRange {
  if (range === undefined) {
    return { kind: 'omitted' };
  }
  const parsed = UnicodeRange.parse(range);
  if (parsed.length === 0) {
    return { kind: 'empty' };
  }
  return {
    kind: 'active',
    key: parsed.map((cp) => cp.toString(16)).join(','),
    css: Css.formatUnicodeRange(range).trim(),
  };
}

function mergeFeatures(
  pluginFeatures: readonly string[] | undefined,
  faceFeatures: readonly string[] | undefined,
): string[] {
  const merged = new Set<string>();
  if (pluginFeatures !== undefined) {
    for (const tag of pluginFeatures) {
      merged.add(tag);
    }
  }
  if (faceFeatures !== undefined) {
    for (const tag of faceFeatures) {
      merged.add(tag);
    }
  }
  return Array.from(merged).sort();
}

function resolveCacheOption(
  cache: boolean | Font.CacheOptions | undefined,
  root: string,
): false | Font.CacheOptions {
  if (cache === false) {
    return false;
  }
  const dir =
    typeof cache === 'object' && cache.dir !== undefined
      ? cache.dir
      : path.resolve(root, 'node_modules/.cache/glyfo');
  const version = typeof cache === 'object' ? cache.version : undefined;
  return version !== undefined ? { dir, version } : { dir };
}

function isServerEnvironment(config: ResolvedConfig): boolean {
  if ('consumer' in config && (config as { consumer?: unknown }).consumer === 'server') {
    return true;
  }
  return Boolean(config.build.ssr);
}

function getHookEnvironment(ctx: unknown): HookEnvironment | undefined {
  if (typeof ctx === 'object' && ctx !== null && 'environment' in ctx) {
    return (ctx as { environment?: HookEnvironment }).environment;
  }
  return undefined;
}

function resolveOutputDir(
  config: ResolvedConfig,
  outputOptions: { readonly dir?: string | undefined; readonly file?: string | undefined },
): string {
  if (outputOptions.dir !== undefined) {
    return path.resolve(outputOptions.dir);
  }
  if (outputOptions.file !== undefined) {
    return path.resolve(path.dirname(outputOptions.file));
  }
  return path.resolve(config.root, config.build.outDir);
}

function countExpectedOutputsForDir(config: ResolvedConfig, targetDir: string): number {
  const buildConfig = config.build as {
    readonly rolldownOptions?: {
      readonly output?:
        | { readonly dir?: string | undefined; readonly file?: string | undefined }
        | readonly { readonly dir?: string | undefined; readonly file?: string | undefined }[];
    };
    readonly rollupOptions?: {
      readonly output?:
        | { readonly dir?: string | undefined; readonly file?: string | undefined }
        | readonly { readonly dir?: string | undefined; readonly file?: string | undefined }[];
    };
  };
  const output = buildConfig.rolldownOptions?.output ?? buildConfig.rollupOptions?.output;
  if (!Array.isArray(output) || output.length === 0) {
    return 1;
  }
  let count = 0;
  for (const entry of output) {
    if (resolveOutputDir(config, entry) === targetDir) {
      count += 1;
    }
  }
  return Math.max(count, 1);
}

function getCspNonce(config: ResolvedConfig): string | undefined {
  const htmlConfig = config.html as { readonly cspNonce?: unknown } | undefined;
  return typeof htmlConfig?.cspNonce === 'string' && htmlConfig.cspNonce.length > 0
    ? htmlConfig.cspNonce
    : undefined;
}

function renderSpecFontFace(
  spec: glyfo.FontFace,
  url: string,
  format: Css.CssFontFormat,
  rangeInfo: ResolvedFaceRange,
): string {
  return Css.renderFontFace({
    family: spec.family,
    url,
    format,
    ...(spec.weight !== undefined ? { weight: spec.weight } : {}),
    ...(spec.style !== undefined ? { style: spec.style } : {}),
    ...(spec.display !== undefined ? { display: spec.display } : {}),
    ...(rangeInfo.kind === 'active' ? { unicodeRange: rangeInfo.css } : {}),
  });
}

function renderExternalFontCss(
  config: ResolvedConfig,
  builtFaces: readonly BuiltFace[],
  cssHostPlaceholder: string,
  assetsDir: string,
): {
  readonly fileName: string;
  readonly source: string;
  readonly cssUrlsByFileName: Map<string, Set<string>>;
} {
  const cssHost = { hostId: cssHostPlaceholder, hostType: 'css' as const };
  const cssUrlsByFileName = new Map<string, Set<string>>();
  const fontFaceBlocks: string[] = [];

  // Resolve per surviving face in external mode to preserve pre-existing callback invocation
  // behavior and output hashes even for stateful experimental.renderBuiltUrl callbacks.
  for (const face of builtFaces) {
    const cssUrl = Url.resolveBuiltAssetUrl(config, face.woff2FileName, cssHost);
    let urls = cssUrlsByFileName.get(face.woff2FileName);
    if (urls === undefined) {
      urls = new Set<string>();
      cssUrlsByFileName.set(face.woff2FileName, urls);
    }
    urls.add(cssUrl);
    fontFaceBlocks.push(renderSpecFontFace(face.spec, cssUrl, 'woff2', face.rangeInfo));
  }

  const source = `${fontFaceBlocks.join('\n\n')}\n`;
  const hash = sha256Short(source);
  const fileName = assetsDir
    ? path.posix.join(assetsDir, `fonts-${hash}.css`)
    : `fonts-${hash}.css`;
  return { fileName, source, cssUrlsByFileName };
}

function syncInMemoryManifest(
  env: HookEnvironment | undefined,
  fontsCssFileNames: readonly string[],
  woff2FileNames: readonly string[],
): void {
  if (env?.manifest === undefined) {
    return;
  }
  const patched = Manifest.patchManifest(
    env.manifest,
    fontsCssFileNames.length > 0 ? fontsCssFileNames : null,
    woff2FileNames,
  );
  Object.assign(env.manifest, patched);
}

export function glyfo(options: glyfo.Options): Plugin {
  let fallbackConfig: ResolvedConfig | undefined;
  const buildStateByScope = new WeakMap<object, Map<string, OutputDirBuildState>>();
  const pendingByScope = new WeakMap<object, Map<string, PendingManifestPatch>>();

  return {
    name: 'glyfo',
    enforce: 'post',

    configResolved(config) {
      fallbackConfig = config;
    },

    configureServer(server) {
      const serverFontMap = new Map<string, DevFontEntry>();
      for (const spec of options.fonts) {
        const absPath = path.resolve(server.config.root, spec.src);
        const ext = path.extname(absPath).toLowerCase();
        const token = devTokenForPath(absPath);
        const { contentType } = Css.fontMimeAndFormat(absPath);
        serverFontMap.set(`${token}${ext}`, { absPath, contentType });
      }

      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '';
        const reqPath = rawUrl.split('?')[0] ?? '';
        const devBase = Url.normalizeDevBase(server.config.base);
        const baseMarker = `${devBase}${DEV_FONT_PREFIX}`;
        const rootMarker = `/${DEV_FONT_PREFIX}`;

        let key: string | undefined;
        if (reqPath.startsWith(baseMarker)) {
          key = reqPath.slice(baseMarker.length);
        } else if (reqPath.startsWith(rootMarker)) {
          key = reqPath.slice(rootMarker.length);
        }
        if (key === undefined) {
          next();
          return;
        }

        const entry = serverFontMap.get(key);
        if (entry === undefined) {
          next();
          return;
        }

        readFile(entry.absPath).then(
          (bytes) => {
            res.statusCode = 200;
            res.setHeader('Content-Type', entry.contentType);
            res.setHeader('Content-Length', String(bytes.byteLength));
            res.setHeader('Cache-Control', 'no-store');
            res.end(bytes);
          },
          (err: unknown) => {
            next(err);
          },
        );
      });
    },

    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        if (ctx.server === undefined || options.fonts.length === 0) {
          return;
        }

        const activeConfig = ctx.server.config;
        const devBase = Url.normalizeDevBase(activeConfig.base);
        const blocks: string[] = [];
        for (const spec of options.fonts) {
          Css.validateFontFaceDescriptors(spec);
          const rangeInfo = resolveFaceUnicodeRange(spec.unicodeRange);
          if (rangeInfo.kind === 'empty') {
            continue;
          }
          const absPath = path.resolve(activeConfig.root, spec.src);
          const ext = path.extname(absPath).toLowerCase();
          const token = devTokenForPath(absPath);
          const { cssFormat } = Css.fontMimeAndFormat(absPath);
          blocks.push(
            renderSpecFontFace(
              spec,
              `${devBase}${DEV_FONT_PREFIX}${token}${ext}`,
              cssFormat,
              rangeInfo,
            ),
          );
        }

        if (blocks.length === 0) {
          return;
        }

        return Css.injectStyleBlock(html, `${blocks.join('\n\n')}\n`);
      },
    },

    generateBundle: {
      order: 'post',
      async handler(outputOptions, bundle) {
        const env = getHookEnvironment(this);
        const activeConfig = env?.config ?? fallbackConfig;
        if (activeConfig === undefined || activeConfig.command !== 'build') {
          return;
        }
        if (options.fonts.length === 0 || isServerEnvironment(activeConfig)) {
          return;
        }

        const scope: object = env ?? activeConfig;
        const outputDir = resolveOutputDir(activeConfig, outputOptions);
        let stateByDir = buildStateByScope.get(scope);
        if (stateByDir === undefined) {
          stateByDir = new Map();
          buildStateByScope.set(scope, stateByDir);
        }
        let dirState = stateByDir.get(outputDir);
        if (dirState === undefined || dirState.completedOutputs >= dirState.expectedOutputs) {
          pendingByScope.get(scope)?.delete(outputDir);
          dirState = {
            expectedOutputs: countExpectedOutputsForDir(activeConfig, outputDir),
            completedOutputs: 0,
            writtenOutputs: 0,
            hasHtml: false,
            hasEffectivePreload: false,
            emittedWoff2Files: [],
            emittedWoff2Set: new Set(),
            emittedCssFiles: [],
            emittedCssSet: new Set(),
            deferredFallbackFaces: [],
            deferredFallbackFaceKeys: new Set(),
            deferredFallbackCssHostPlaceholder: '',
            deferredFallbackAssetsDir: '',
          };
          stateByDir.set(outputDir, dirState);
        }

        // Detect HTML presence synchronously before any async work so concurrent multi-output
        // builds share HTML awareness across outputs targeting the same destination directory.
        const htmlEntries = Object.entries(bundle).filter(
          ([fileName, item]) => item.type === 'asset' && /\.(html|htm)$/i.test(fileName),
        );
        if (htmlEntries.length > 0) {
          dirState.hasHtml = true;
          dirState.deferredFallbackFaces.length = 0;
          dirState.deferredFallbackFaceKeys.clear();
        }

        const sources: Codepoints.Source[] = [];
        for (const [fileName, item] of Object.entries(bundle)) {
          sources.push({
            fileName,
            content: item.type === 'chunk' ? item.code : item.source,
          });
        }

        const extraction = Codepoints.extract(sources, {
          ...(options.extraChars !== undefined ? { extraChars: options.extraChars } : {}),
          ...(options.unicodeRanges !== undefined ? { unicodeRanges: options.unicodeRanges } : {}),
        });
        for (const warning of extraction.warnings) {
          this.warn(`[glyfo] ${warning}`);
        }

        const assetsDir = activeConfig.build.assetsDir;
        const effectiveCache = resolveCacheOption(options.cache, activeConfig.root);
        const fontBytesCache = new Map<string, Uint8Array>();
        const subsetCache = new Map<string, string | null>();
        const builtFaces: BuiltFace[] = [];
        const cssHostPlaceholder = assetsDir
          ? path.posix.join(assetsDir, 'fonts.css')
          : 'fonts.css';

        for (const spec of options.fonts) {
          Css.validateFontFaceDescriptors(spec);
          const absSrc = path.resolve(activeConfig.root, spec.src);
          const rangeInfo = resolveFaceUnicodeRange(spec.unicodeRange);
          if (rangeInfo.kind === 'empty') {
            this.warn(`[glyfo] ${spec.family}: Empty unicodeRange; skipping font face.`);
            continue;
          }

          const preserveAllFeatures =
            spec.preserveAllFeatures ?? options.preserveAllFeatures ?? false;
          const extraFeatures = mergeFeatures(options.extraFeatures, spec.extraFeatures);
          const dedupKey = JSON.stringify([
            absSrc,
            rangeInfo.kind === 'omitted' ? null : rangeInfo.key,
            preserveAllFeatures,
            extraFeatures,
          ]);

          let woff2FileName = subsetCache.get(dedupKey);
          if (woff2FileName === undefined) {
            let result: Font.subset.Result;
            try {
              let fontBytes = fontBytesCache.get(absSrc);
              if (fontBytes === undefined) {
                fontBytes = new Uint8Array(await readFile(absSrc));
                fontBytesCache.set(absSrc, fontBytes);
              }

              result = await Font.subset(fontBytes, {
                codepoints: extraction.codepoints,
                ...(spec.unicodeRange !== undefined ? { faceUnicodeRange: spec.unicodeRange } : {}),
                format: 'woff2',
                preserveAllFeatures,
                extraFeatures,
                cache: effectiveCache,
              });
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              throw new Error(
                `[glyfo] Failed to process font "${spec.family}" (${absSrc}): ${message}`,
                { cause: err },
              );
            }

            if (result.diagnostics.warning !== null) {
              this.warn(`[glyfo] ${spec.family}: ${result.diagnostics.warning}`);
            }

            if (result.diagnostics.emptySubset) {
              woff2FileName = null;
            } else {
              const posixSrc = absSrc.replaceAll('\\', '/');
              const stem = path.posix.basename(posixSrc, path.posix.extname(posixSrc));
              const hash = sha256Short(result.bytes);
              const fileName = `${stem}-${hash}.woff2`;
              woff2FileName = assetsDir ? path.posix.join(assetsDir, fileName) : fileName;

              if (bundle[woff2FileName] === undefined) {
                this.emitFile({
                  type: 'asset',
                  fileName: woff2FileName,
                  source: result.bytes,
                });
              }
              if (!dirState.emittedWoff2Set.has(woff2FileName)) {
                dirState.emittedWoff2Set.add(woff2FileName);
                dirState.emittedWoff2Files.push(woff2FileName);
              }
            }
            subsetCache.set(dedupKey, woff2FileName);
          }

          if (woff2FileName === null) {
            continue;
          }

          const preload = spec.preload ?? options.preload ?? false;
          builtFaces.push({ spec, rangeInfo, woff2FileName, preload });
        }

        const preloadFileNames = new Set<string>();
        for (const face of builtFaces) {
          if (face.preload) {
            preloadFileNames.add(face.woff2FileName);
          }
        }
        if (preloadFileNames.size > 0) {
          dirState.hasEffectivePreload = true;
        }

        dirState.completedOutputs += 1;
        const isLastOutput = dirState.completedOutputs >= dirState.expectedOutputs;
        const wantsInline = options.inlineCss === true;
        const cspNonce = getCspNonce(activeConfig);

        const recordEmittedCss = (fileName: string, source: string): void => {
          if (bundle[fileName] === undefined) {
            this.emitFile({
              type: 'asset',
              fileName,
              source,
            });
          }
          if (!dirState.emittedCssSet.has(fileName)) {
            dirState.emittedCssSet.add(fileName);
            dirState.emittedCssFiles.push(fileName);
          }
        };

        const warnHtmlLessClientBuild = (inlinedFallback: boolean): void => {
          if (inlinedFallback && dirState.hasEffectivePreload) {
            this.warn(
              '[glyfo] No HTML assets found in this client build. Emitting an external font stylesheet and skipping font preload links.',
            );
          } else if (inlinedFallback) {
            this.warn(
              '[glyfo] inlineCss is enabled, but this client build contains no HTML assets. Emitting an external font stylesheet instead.',
            );
          } else if (dirState.hasEffectivePreload) {
            this.warn(
              '[glyfo] preload is enabled, but this client build contains no HTML assets; skipping font preload links.',
            );
          }
        };

        const recordDeferredFallbackFaces = (faces: readonly BuiltFace[]): void => {
          dirState.deferredFallbackCssHostPlaceholder = cssHostPlaceholder;
          dirState.deferredFallbackAssetsDir = assetsDir;
          for (const face of faces) {
            const key = JSON.stringify([
              face.spec.family,
              face.spec.weight ?? null,
              face.spec.style ?? null,
              face.spec.display ?? null,
              face.rangeInfo.kind === 'active' ? face.rangeInfo.key : null,
              face.woff2FileName,
            ]);
            if (!dirState.deferredFallbackFaceKeys.has(key)) {
              dirState.deferredFallbackFaceKeys.add(key);
              dirState.deferredFallbackFaces.push(face);
            }
          }
        };

        const flushDeferredFallback = (): void => {
          if (dirState.deferredFallbackFaces.length === 0) {
            return;
          }
          const faces = [...dirState.deferredFallbackFaces];
          dirState.deferredFallbackFaces.length = 0;
          dirState.deferredFallbackFaceKeys.clear();
          const emitted = renderExternalFontCss(
            activeConfig,
            faces,
            dirState.deferredFallbackCssHostPlaceholder || cssHostPlaceholder,
            dirState.deferredFallbackAssetsDir,
          );
          recordEmittedCss(emitted.fileName, emitted.source);
          warnHtmlLessClientBuild(true);
        };

        const cleanupIfNonWritingFinal = (): void => {
          if (isLastOutput && activeConfig.build.write === false) {
            stateByDir.delete(outputDir);
            pendingByScope.get(scope)?.delete(outputDir);
          }
        };

        if (builtFaces.length === 0) {
          if (isLastOutput && !dirState.hasHtml && dirState.deferredFallbackFaces.length > 0) {
            flushDeferredFallback();
          } else if (dirState.emittedWoff2Files.length === 0) {
            cleanupIfNonWritingFinal();
            return;
          }
        } else if (wantsInline && htmlEntries.length > 0) {
          for (const [htmlFileName, htmlAsset] of htmlEntries) {
            if (htmlAsset.type !== 'asset') {
              continue;
            }
            const host = { hostId: htmlFileName, hostType: 'html' as const };
            const urlByFileName = new Map<string, string>();
            for (const face of builtFaces) {
              if (!urlByFileName.has(face.woff2FileName)) {
                urlByFileName.set(
                  face.woff2FileName,
                  Url.resolveBuiltAssetUrl(activeConfig, face.woff2FileName, host),
                );
              }
            }

            const seenPreloadUrls = new Set<string>();
            const preloadTags: string[] = [];
            for (const fileName of preloadFileNames) {
              const href = urlByFileName.get(fileName);
              if (href !== undefined && !seenPreloadUrls.has(href)) {
                seenPreloadUrls.add(href);
                preloadTags.push(Css.renderPreloadLink(href));
              }
            }

            const fontFaceBlocks = builtFaces.map((face) =>
              renderSpecFontFace(
                face.spec,
                urlByFileName.get(face.woff2FileName) as string,
                'woff2',
                face.rangeInfo,
              ),
            );
            const styleMarkup = Css.renderStyleBlock(`${fontFaceBlocks.join('\n\n')}\n`, {
              dev: false,
              ...(cspNonce !== undefined ? { cspNonce } : {}),
            });
            const updatedHtml = Css.injectHeadMarkup(
              asUtf8(htmlAsset.source),
              `${preloadTags.join('')}${styleMarkup}`,
            );
            delete bundle[htmlFileName];
            this.emitFile({
              type: 'asset',
              fileName: htmlFileName,
              source: updatedHtml,
            });
          }
        } else if (wantsInline) {
          if (!dirState.hasHtml) {
            recordDeferredFallbackFaces(builtFaces);
            if (isLastOutput) {
              flushDeferredFallback();
            }
          }
        } else {
          const emitted = renderExternalFontCss(
            activeConfig,
            builtFaces,
            cssHostPlaceholder,
            assetsDir,
          );
          recordEmittedCss(emitted.fileName, emitted.source);

          const hasCustomRenderBuiltUrl =
            typeof activeConfig.experimental?.renderBuiltUrl === 'function';
          const warnedPreloadMismatch = new Set<string>();

          for (const [htmlFileName, htmlAsset] of htmlEntries) {
            if (htmlAsset.type !== 'asset') {
              continue;
            }
            const htmlHost = { hostId: htmlFileName, hostType: 'html' as const };
            const stylesheetHref = Url.resolveBuiltAssetUrl(
              activeConfig,
              emitted.fileName,
              htmlHost,
            );

            const seenPreloadUrls = new Set<string>();
            const preloadTags: string[] = [];
            for (const fileName of preloadFileNames) {
              const cssUrls = emitted.cssUrlsByFileName.get(fileName);
              if (cssUrls !== undefined && cssUrls.size > 1) {
                if (!warnedPreloadMismatch.has(fileName)) {
                  warnedPreloadMismatch.add(fileName);
                  this.warn(
                    `[glyfo] Skipping preload for "${fileName}": experimental.renderBuiltUrl produced multiple distinct CSS URLs for the same asset.`,
                  );
                }
                continue;
              }

              const htmlFontUrl = Url.resolveBuiltAssetUrl(activeConfig, fileName, htmlHost);
              let preloadHref = htmlFontUrl;
              if (hasCustomRenderBuiltUrl && cssUrls !== undefined && cssUrls.size === 1) {
                const cssFontUrl = cssUrls.values().next().value as string;
                const reconciled = Url.reconcileExternalPreloadUrl(
                  htmlFileName,
                  stylesheetHref,
                  cssFontUrl,
                  htmlFontUrl,
                );
                if (reconciled.kind === 'resolved') {
                  preloadHref = reconciled.url;
                } else {
                  if (!warnedPreloadMismatch.has(fileName)) {
                    warnedPreloadMismatch.add(fileName);
                    this.warn(
                      `[glyfo] Skipping preload for "${fileName}": ${reconciled.reason}. Ensure experimental.renderBuiltUrl resolves HTML and CSS font URLs to the same target.`,
                    );
                  }
                  continue;
                }
              }

              if (!seenPreloadUrls.has(preloadHref)) {
                seenPreloadUrls.add(preloadHref);
                preloadTags.push(Css.renderPreloadLink(preloadHref));
              }
            }

            const stylesheetTag = Css.renderStylesheetLink(stylesheetHref, cspNonce);
            const updatedHtml = Css.injectHeadMarkup(
              asUtf8(htmlAsset.source),
              `${preloadTags.join('')}${stylesheetTag}`,
            );
            delete bundle[htmlFileName];
            this.emitFile({
              type: 'asset',
              fileName: htmlFileName,
              source: updatedHtml,
            });
          }

          if (htmlEntries.length === 0 && isLastOutput && !dirState.hasHtml) {
            warnHtmlLessClientBuild(false);
          }
        }

        if (options.manifest === false || dirState.emittedWoff2Files.length === 0) {
          cleanupIfNonWritingFinal();
          return;
        }

        syncInMemoryManifest(env, dirState.emittedCssFiles, dirState.emittedWoff2Files);

        const manifestFileName = Manifest.resolveManifestFileName(activeConfig.build.manifest);
        if (manifestFileName === null) {
          cleanupIfNonWritingFinal();
          return;
        }

        const manifestAsset = bundle[manifestFileName];
        if (isLastOutput && manifestAsset !== undefined && manifestAsset.type === 'asset') {
          const parsed = JSON.parse(asUtf8(manifestAsset.source)) as Manifest.ManifestMap;
          const patched = Manifest.patchManifest(
            parsed,
            dirState.emittedCssFiles.length > 0 ? dirState.emittedCssFiles : null,
            dirState.emittedWoff2Files,
          );
          delete bundle[manifestFileName];
          this.emitFile({
            type: 'asset',
            fileName: manifestFileName,
            source: JSON.stringify(patched, null, 2),
          });
          pendingByScope.get(scope)?.delete(outputDir);
        } else if (activeConfig.build.write !== false) {
          let byDir = pendingByScope.get(scope);
          if (byDir === undefined) {
            byDir = new Map();
            pendingByScope.set(scope, byDir);
          }
          byDir.set(outputDir, {
            manifestFileName,
            fontsCssFileNames: [...dirState.emittedCssFiles],
            woff2FileNames: [...dirState.emittedWoff2Files],
          });
        }
        cleanupIfNonWritingFinal();
      },
    },

    async writeBundle(outputOptions) {
      const env = getHookEnvironment(this);
      const activeConfig = env?.config ?? fallbackConfig;
      if (activeConfig === undefined) {
        return;
      }

      const scope: object = env ?? activeConfig;
      const outputDir = resolveOutputDir(activeConfig, outputOptions);
      const stateByDir = buildStateByScope.get(scope);
      const dirState = stateByDir?.get(outputDir);
      if (dirState !== undefined) {
        dirState.writtenOutputs += 1;
        if (dirState.writtenOutputs < dirState.expectedOutputs) {
          return;
        }
        stateByDir?.delete(outputDir);
      }

      const byDir = pendingByScope.get(scope);
      if (byDir === undefined) {
        return;
      }

      const patch = byDir.get(outputDir);
      if (patch === undefined) {
        return;
      }
      byDir.delete(outputDir);

      const cssFiles = dirState !== undefined ? dirState.emittedCssFiles : patch.fontsCssFileNames;
      const woff2Files = dirState !== undefined ? dirState.emittedWoff2Files : patch.woff2FileNames;

      syncInMemoryManifest(env, cssFiles, woff2Files);

      const manifestPath = path.join(outputDir, patch.manifestFileName);
      if (!existsSync(manifestPath)) {
        return;
      }
      const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest.ManifestMap;
      const patched = Manifest.patchManifest(
        parsed,
        cssFiles.length > 0 ? cssFiles : null,
        woff2Files,
      );
      await writeFile(manifestPath, JSON.stringify(patched, null, 2));
    },
  };
}

export declare namespace glyfo {
  export interface FontFace {
    readonly family: string;
    readonly src: string;
    readonly weight?: string | number;
    readonly style?: string;
    readonly display?: 'auto' | 'block' | 'swap' | 'fallback' | 'optional';
    readonly unicodeRange?: UnicodeRange.Input;
    readonly preserveAllFeatures?: boolean;
    readonly extraFeatures?: readonly string[];
    readonly preload?: boolean;
  }

  export interface Options {
    readonly fonts: readonly FontFace[];
    readonly extraChars?: string;
    readonly unicodeRanges?: UnicodeRange.Input;
    readonly preserveAllFeatures?: boolean;
    readonly extraFeatures?: readonly string[];
    readonly preload?: boolean;
    readonly inlineCss?: boolean;
    readonly cache?: boolean | Font.CacheOptions;
    readonly manifest?: boolean;
  }
}
