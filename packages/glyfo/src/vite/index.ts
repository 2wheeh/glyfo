import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Plugin, ResolvedConfig } from 'vite';

import * as Codepoints from '../core/Codepoints.ts';
import * as Font from '../core/Font.ts';
import type * as UnicodeRange from '../core/UnicodeRange.ts';
import * as Css from './Css.ts';
import * as Manifest from './Manifest.ts';
import * as Url from './Url.ts';

const DEV_FONT_PREFIX = '@glyfo/fonts/';

function sha256Short(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex').slice(0, 8);
}

function devTokenForPath(absPath: string): string {
  return createHash('sha256').update(absPath).digest('hex').slice(0, 12);
}

function asUtf8(source: string | Uint8Array): string {
  return typeof source === 'string' ? source : Buffer.from(source).toString('utf8');
}

function canonicalRange(range: UnicodeRange.Input | undefined): string {
  if (range === undefined) {
    return '';
  }
  return typeof range === 'string' ? range : range.join(',');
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

interface DevFontEntry {
  readonly absPath: string;
  readonly contentType: string;
}

interface PendingManifestPatch {
  readonly manifestFileName: string;
  readonly fontsCssFileName: string;
  readonly woff2FileNames: readonly string[];
}

export function glyfo(options: glyfo.Options): Plugin {
  let resolvedConfig: ResolvedConfig | undefined;
  const devFontMap = new Map<string, DevFontEntry>();
  let pendingManifestPatch: PendingManifestPatch | null = null;

  return {
    name: 'glyfo',
    enforce: 'post',

    configResolved(config) {
      resolvedConfig = config;
      devFontMap.clear();
      pendingManifestPatch = null;

      for (const spec of options.fonts) {
        const absPath = path.resolve(config.root, spec.src);
        const ext = path.extname(absPath).toLowerCase();
        const token = devTokenForPath(absPath);
        const { contentType } = Css.fontMimeAndFormat(absPath);
        devFontMap.set(`${token}${ext}`, { absPath, contentType });
      }
    },

    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '';
        const reqPath = rawUrl.split('?')[0] ?? '';
        const devBase = Url.normalizeDevBase(resolvedConfig?.base);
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

        const entry = devFontMap.get(key);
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
      handler() {
        if (resolvedConfig === undefined || resolvedConfig.command !== 'serve') {
          return;
        }
        if (options.fonts.length === 0) {
          return;
        }

        const devBase = Url.normalizeDevBase(resolvedConfig.base);
        const blocks = options.fonts.map((spec) => {
          const absPath = path.resolve(resolvedConfig!.root, spec.src);
          const ext = path.extname(absPath).toLowerCase();
          const token = devTokenForPath(absPath);
          const { cssFormat } = Css.fontMimeAndFormat(absPath);
          return Css.renderFontFace({
            family: spec.family,
            url: `${devBase}${DEV_FONT_PREFIX}${token}${ext}`,
            format: cssFormat,
            ...(spec.weight !== undefined ? { weight: spec.weight } : {}),
            ...(spec.style !== undefined ? { style: spec.style } : {}),
            ...(spec.display !== undefined ? { display: spec.display } : {}),
            ...(spec.unicodeRange !== undefined ? { unicodeRange: spec.unicodeRange } : {}),
          });
        });

        return [
          {
            tag: 'style',
            attrs: { 'data-glyfo-dev': '' },
            children: `${blocks.join('\n\n')}\n`,
            injectTo: 'head-prepend',
          },
        ];
      },
    },

    generateBundle: {
      order: 'post',
      async handler(_outputOptions, bundle) {
        if (resolvedConfig === undefined || resolvedConfig.command !== 'build') {
          return;
        }
        if (options.fonts.length === 0 || Boolean(resolvedConfig.build.ssr)) {
          return;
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

        const assetsDir = resolvedConfig.build.assetsDir;
        const effectiveCache = resolveCacheOption(options.cache, resolvedConfig.root);
        const fontBytesCache = new Map<string, Uint8Array>();
        const subsetCache = new Map<string, string | null>();
        const emittedWoff2Files: string[] = [];
        const emittedWoff2Set = new Set<string>();
        const fontFaceBlocks: string[] = [];
        const cssHostPlaceholder = assetsDir
          ? path.posix.join(assetsDir, 'fonts.css')
          : 'fonts.css';

        for (const spec of options.fonts) {
          const absSrc = path.resolve(resolvedConfig.root, spec.src);
          const preserveAllFeatures =
            spec.preserveAllFeatures ?? options.preserveAllFeatures ?? false;
          const extraFeatures = mergeFeatures(options.extraFeatures, spec.extraFeatures);
          const dedupKey = JSON.stringify([
            absSrc,
            canonicalRange(spec.unicodeRange),
            preserveAllFeatures,
            extraFeatures,
          ]);

          let woff2FileName = subsetCache.get(dedupKey);
          if (woff2FileName === undefined) {
            let fontBytes = fontBytesCache.get(absSrc);
            if (fontBytes === undefined) {
              fontBytes = new Uint8Array(await readFile(absSrc));
              fontBytesCache.set(absSrc, fontBytes);
            }

            const result = await Font.subset(fontBytes, {
              codepoints: extraction.codepoints,
              ...(spec.unicodeRange !== undefined ? { faceUnicodeRange: spec.unicodeRange } : {}),
              format: 'woff2',
              preserveAllFeatures,
              extraFeatures,
              cache: effectiveCache,
            });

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
              if (!emittedWoff2Set.has(woff2FileName)) {
                emittedWoff2Set.add(woff2FileName);
                emittedWoff2Files.push(woff2FileName);
              }
            }
            subsetCache.set(dedupKey, woff2FileName);
          }

          if (woff2FileName === null) {
            continue;
          }

          const resolvedUrl = Url.resolveBuiltAssetUrl(resolvedConfig, woff2FileName, {
            hostId: cssHostPlaceholder,
            hostType: 'css',
          });
          fontFaceBlocks.push(
            Css.renderFontFace({
              family: spec.family,
              url: resolvedUrl,
              format: 'woff2',
              ...(spec.weight !== undefined ? { weight: spec.weight } : {}),
              ...(spec.style !== undefined ? { style: spec.style } : {}),
              ...(spec.display !== undefined ? { display: spec.display } : {}),
              ...(spec.unicodeRange !== undefined ? { unicodeRange: spec.unicodeRange } : {}),
            }),
          );
        }

        if (fontFaceBlocks.length === 0) {
          return;
        }

        const fontsCss = `${fontFaceBlocks.join('\n\n')}\n`;
        const fontsCssHash = sha256Short(fontsCss);
        const fontsCssFileName = assetsDir
          ? path.posix.join(assetsDir, `fonts-${fontsCssHash}.css`)
          : `fonts-${fontsCssHash}.css`;

        this.emitFile({
          type: 'asset',
          fileName: fontsCssFileName,
          source: fontsCss,
        });

        const htmlEntries = Object.entries(bundle).filter(
          ([fileName, item]) => item.type === 'asset' && /\.(html|htm)$/i.test(fileName),
        );
        for (const [htmlFileName, htmlAsset] of htmlEntries) {
          if (htmlAsset.type !== 'asset') {
            continue;
          }
          const href = Url.resolveBuiltAssetUrl(resolvedConfig, fontsCssFileName, {
            hostId: htmlFileName,
            hostType: 'html',
          });
          const updatedHtml = Css.injectStylesheetLink(asUtf8(htmlAsset.source), href);
          delete bundle[htmlFileName];
          this.emitFile({
            type: 'asset',
            fileName: htmlFileName,
            source: updatedHtml,
          });
        }

        if (options.manifest === false) {
          return;
        }
        const manifestFileName = Manifest.resolveManifestFileName(resolvedConfig.build.manifest);
        if (manifestFileName === null) {
          return;
        }

        const manifestAsset = bundle[manifestFileName];
        if (manifestAsset !== undefined && manifestAsset.type === 'asset') {
          const parsed = JSON.parse(asUtf8(manifestAsset.source)) as Manifest.ManifestMap;
          const patched = Manifest.patchManifest(parsed, fontsCssFileName, emittedWoff2Files);
          delete bundle[manifestFileName];
          this.emitFile({
            type: 'asset',
            fileName: manifestFileName,
            source: JSON.stringify(patched, null, 2),
          });
        } else {
          pendingManifestPatch = {
            manifestFileName,
            fontsCssFileName,
            woff2FileNames: emittedWoff2Files,
          };
        }
      },
    },

    async writeBundle() {
      if (pendingManifestPatch === null || resolvedConfig === undefined) {
        return;
      }
      const patch = pendingManifestPatch;
      pendingManifestPatch = null;

      const outDir = path.resolve(resolvedConfig.root, resolvedConfig.build.outDir);
      const manifestPath = path.join(outDir, patch.manifestFileName);
      if (!existsSync(manifestPath)) {
        return;
      }
      const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest.ManifestMap;
      const patched = Manifest.patchManifest(parsed, patch.fontsCssFileName, patch.woff2FileNames);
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
  }

  export interface Options {
    readonly fonts: readonly FontFace[];
    readonly extraChars?: string;
    readonly unicodeRanges?: UnicodeRange.Input;
    readonly preserveAllFeatures?: boolean;
    readonly extraFeatures?: readonly string[];
    readonly cache?: boolean | Font.CacheOptions;
    readonly manifest?: boolean;
  }
}
