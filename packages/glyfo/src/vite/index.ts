import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite';

import * as Chunking from '../core/Chunking.ts';
import * as Codepoints from '../core/Codepoints.ts';
import * as Fallback from '../core/Fallback.ts';
import * as Font from '../core/Font.ts';
import * as UnicodeRange from '../core/UnicodeRange.ts';
import * as RangeIntervals from '../internal/RangeIntervals.ts';
import {
  attachApplicableVariationSelectors,
  SubsetExecutor,
  type SubsetJob,
} from '../internal/SubsetExecutor.ts';
import * as Css from './Css.ts';
import * as Html from './Html.ts';
import * as Manifest from './Manifest.ts';
import * as Url from './Url.ts';

const DEV_FONT_PREFIX = '@glyfo/fonts/';

type ResolvedFaceRange =
  | { readonly kind: 'omitted' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'active'; readonly css: string };

interface HookEnvironment {
  readonly config: ResolvedConfig;
  manifest?: Manifest.ManifestMap;
}

interface DevFontEntry {
  readonly absPath: string;
  readonly contentType: string;
}

interface DevFontMeasurementEntry {
  readonly measurements: Fallback.Measurements;
  readonly mappedCodepoints: Uint32Array;
}

interface NormalizedFallbackOptions {
  readonly preset: 'auto' | readonly [Fallback.Preset, ...Fallback.Preset[]];
  readonly fonts?: readonly Fallback.ReferenceFace[];
  readonly variable?: `--${string}`;
}

type EmittedFontRole = 'single' | 'critical' | 'lazy';

type EmitPlanEntry =
  | { readonly kind: 'warning'; readonly message: string }
  | {
      readonly kind: 'emit';
      readonly faceIndex: number;
      readonly spec: glyfo.FontFace;
      readonly absSrc: string;
      readonly role: EmittedFontRole;
      readonly chunkId?: string;
      readonly cssUnicodeRange?: string;
      readonly chunkCssCodepoints?: readonly number[];
      readonly jobIndex: number;
    };

interface BuiltFace {
  readonly faceIndex: number;
  readonly spec: glyfo.FontFace;
  readonly cssUnicodeRange?: string;
  readonly woff2FileName: string;
  readonly role: EmittedFontRole;
  readonly preload: boolean;
}

interface AssembledFallbackCss {
  readonly fallbackFaceBlocks: readonly string[];
  readonly rootStacks: readonly Css.CustomPropertyStack[];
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
  readonly deferredExternalFaces: BuiltFace[];
  readonly deferredExternalFaceKeys: Set<string>;
  readonly deferredExternalFallbackBlocks: string[];
  readonly deferredExternalFallbackBlockSet: Set<string>;
  readonly deferredExternalRootStacks: Map<`--${string}`, string[]>;
  deferredExternalCssHostPlaceholder: string;
  deferredExternalAssetsDir: string;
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
  const intervals = RangeIntervals.parse(range);
  if (intervals.length === 0) {
    return { kind: 'empty' };
  }
  return {
    kind: 'active',
    css: Css.unicodeRange(range).trim(),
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
  format: Css.Format,
  unicodeRange: string | undefined,
): string {
  return Css.fontFace({
    family: spec.family,
    url,
    format,
    ...(spec.weight !== undefined ? { weight: spec.weight } : {}),
    ...(spec.style !== undefined ? { style: spec.style } : {}),
    ...(spec.display !== undefined ? { display: spec.display } : {}),
    ...(unicodeRange !== undefined ? { unicodeRange } : {}),
  });
}

function wrapFaceError(spec: glyfo.FontFace, absSrc: string, err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  return new Error(`[glyfo] Failed to process font "${spec.family}" (${absSrc}): ${message}`, {
    cause: err,
  });
}

interface NormalizedSplitOptions {
  readonly profile: Chunking.ProfileInput;
  readonly critical: boolean;
}

function resolveAndValidateSplitOption(
  pluginSplit: glyfo.SplitOptions | undefined,
  faceSplit: glyfo.SplitOptions | undefined,
): NormalizedSplitOptions | null {
  const effective: unknown = faceSplit !== undefined ? faceSplit : pluginSplit;
  if (effective === undefined || effective === false) {
    return null;
  }
  if (typeof effective === 'string') {
    Chunking.resolveProfile(effective as Chunking.BuiltinProfile);
    return {
      profile: effective as Chunking.BuiltinProfile,
      critical: true,
    };
  }
  if (typeof effective !== 'object' || effective === null || Array.isArray(effective)) {
    const described = Array.isArray(effective) ? 'array' : typeof effective;
    throw new Error(
      `Invalid split option: expected false, a built-in profile name ("ko" | "unicode"), or a { profile, critical? } object, received ${described}.`,
    );
  }
  const candidate = effective as Record<string, unknown>;
  if ('mode' in candidate) {
    throw new Error(
      'Invalid split option: `mode` is not supported; use `critical: true` (default) or `critical: false` instead.',
    );
  }
  if (!Object.hasOwn(candidate, 'profile') || candidate['profile'] === undefined) {
    if ('tiers' in candidate) {
      throw new Error(
        'Invalid split option: wrap custom Chunking.Profile objects as `{ profile: customProfile }`.',
      );
    }
    throw new Error('Invalid split option: `profile` is required.');
  }
  Chunking.resolveProfile(candidate['profile'] as Chunking.ProfileInput);
  const critical = candidate['critical'];
  if (critical !== undefined && typeof critical !== 'boolean') {
    throw new Error(
      `Invalid split option: \`critical\` must be a boolean, received ${typeof critical}.`,
    );
  }
  return {
    profile: candidate['profile'] as Chunking.ProfileInput,
    critical: critical ?? true,
  };
}

function toAsciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}

function canonicalCssWeightKey(weight: string | number): string {
  if (typeof weight === 'number') {
    return String(weight);
  }
  const normalized = weight.trim().replace(/\s+/g, ' ').toLowerCase();
  if (normalized === 'normal') {
    return '400';
  }
  if (normalized === 'bold') {
    return '700';
  }
  return normalized;
}

function canonicalCssStyleKey(style: string): string {
  return style.trim().replace(/\s+/g, ' ').toLowerCase();
}

function tryRealpath(filePath: string): string | null {
  try {
    return realpathSync(filePath);
  } catch {
    return null;
  }
}

function resolveAndValidateFallbackOption(
  pluginFallback: glyfo.FallbackOptions | undefined,
  faceFallback: glyfo.FallbackOptions | undefined,
  family: string,
): NormalizedFallbackOptions | null {
  const effective: unknown = faceFallback !== undefined ? faceFallback : pluginFallback;
  if (effective === undefined || effective === false) {
    return null;
  }
  if (effective === true) {
    return { preset: 'auto' };
  }
  if (effective === 'auto') {
    throw new Error(
      'Invalid fallback option: use `fallback: true` or `fallback: { preset: "auto" }` instead of string `"auto"`.',
    );
  }
  if (typeof effective === 'string' || Array.isArray(effective)) {
    return {
      preset: Fallback.normalizeSelection(effective as Fallback.Selection),
    };
  }
  if (typeof effective !== 'object' || effective === null) {
    throw new Error(
      `Invalid fallback option: expected boolean, a preset ("ko" | "ja" | "latin"), a preset array, or a { preset?, fonts?, variable? } object, received ${typeof effective}.`,
    );
  }

  const candidate = effective as Record<string, unknown>;
  const preset = Fallback.normalizeSelection(candidate['preset'] as Fallback.Selection | undefined);

  let fonts: readonly Fallback.ReferenceFace[] | undefined;
  if (candidate['fonts'] !== undefined) {
    if (!Array.isArray(candidate['fonts']) || candidate['fonts'].length === 0) {
      throw new Error(
        'Invalid fallback option: `fonts` must be a non-empty array of ReferenceFace objects.',
      );
    }
    Fallback.validateCustomFonts(candidate['fonts'] as readonly Fallback.ReferenceFace[]);
    fonts = candidate['fonts'] as readonly Fallback.ReferenceFace[];
  }

  let variable: `--${string}` | undefined;
  if (candidate['variable'] !== undefined) {
    Css.validateCustomPropertyName(candidate['variable'], family);
    variable = candidate['variable'];
  }

  return {
    preset,
    ...(fonts !== undefined ? { fonts } : {}),
    ...(variable !== undefined ? { variable } : {}),
  };
}

function resolveFamilyVariables(
  faces: readonly {
    readonly spec: glyfo.FontFace;
    readonly fallback: NormalizedFallbackOptions | null;
  }[],
): Map<string, `--${string}`> {
  const explicitByFamily = new Map<string, `--${string}`>();
  const familiesWithFallback = new Set<string>();

  for (const face of faces) {
    if (face.fallback === null) {
      continue;
    }
    familiesWithFallback.add(face.spec.family);
    if (face.fallback.variable !== undefined) {
      const existing = explicitByFamily.get(face.spec.family);
      if (existing !== undefined && existing !== face.fallback.variable) {
        throw new Error(
          `[glyfo] Conflicting fallback CSS custom property names for font family "${face.spec.family}": "${existing}" vs "${face.fallback.variable}".`,
        );
      }
      explicitByFamily.set(face.spec.family, face.fallback.variable);
    }
  }

  const resolvedByFamily = new Map<string, `--${string}`>();
  const ownerByVariable = new Map<string, string>();
  for (const family of familiesWithFallback) {
    const variable = explicitByFamily.get(family) ?? Fallback.variableName(family);
    Css.validateCustomPropertyName(variable, family);
    const existingOwner = ownerByVariable.get(variable);
    if (existingOwner !== undefined && existingOwner !== family) {
      throw new Error(
        `[glyfo] Fallback CSS custom property collision: families "${existingOwner}" and "${family}" both resolve to "${variable}". Specify an explicit \`fallback: { variable: '--...' }\` to disambiguate.`,
      );
    }
    ownerByVariable.set(variable, family);
    resolvedByFamily.set(family, variable);
  }
  return resolvedByFamily;
}

interface LogicalFallbackInput {
  readonly spec: glyfo.FontFace;
  readonly absSrc: string;
  readonly fallback: NormalizedFallbackOptions | null;
  readonly emittedCodepoints?: Iterable<number>;
}

async function assembleFallbackCss(
  survivingFaces: readonly LogicalFallbackInput[],
  allDeclaredFamilies: ReadonlySet<string>,
  variableByFamily: ReadonlyMap<string, `--${string}`>,
  loaders: {
    readonly getMeasurements: (absSrc: string) => Promise<Fallback.Measurements>;
    readonly getMappedCodepoints: (absSrc: string) => Promise<Uint32Array>;
  },
  warn: (message: string) => void,
): Promise<AssembledFallbackCss> {
  const allDeclaredFamiliesLower = new Set(
    Array.from(allDeclaredFamilies, (family) => toAsciiLower(family)),
  );
  const fallbackFamilyOwner = new Map<
    string,
    { readonly targetFamily: string; readonly familyId: string; readonly fallbackFamily: string }
  >();
  const fallbackFaceBlocks: string[] = [];
  const ruleKeyToBlock = new Map<string, string>();
  const warnedRuleConflict = new Set<string>();
  const stacksByFamily = new Map<string, string[]>();

  for (const face of survivingFaces) {
    if (face.fallback === null) {
      continue;
    }

    let stack = stacksByFamily.get(face.spec.family);
    if (stack === undefined) {
      stack = [face.spec.family];
      stacksByFamily.set(face.spec.family, stack);
    }

    let result: Fallback.Result;
    try {
      const measurements = await loaders.getMeasurements(face.absSrc);
      const mappedCodepoints =
        face.fallback.preset === 'auto'
          ? await loaders.getMappedCodepoints(face.absSrc)
          : undefined;
      result = Fallback.calculate(measurements, {
        family: face.spec.family,
        ...(face.spec.weight !== undefined ? { weight: face.spec.weight } : {}),
        ...(face.spec.style !== undefined ? { style: face.spec.style } : {}),
        ...(face.spec.unicodeRange !== undefined ? { unicodeRange: face.spec.unicodeRange } : {}),
        preset: face.fallback.preset,
        ...(face.fallback.fonts !== undefined ? { fonts: face.fallback.fonts } : {}),
        ...(mappedCodepoints !== undefined ? { mappedCodepoints } : {}),
        ...(face.emittedCodepoints !== undefined ? { codepoints: face.emittedCodepoints } : {}),
      });
    } catch (err) {
      throw wrapFaceError(face.spec, face.absSrc, err);
    }

    if (result.detection?.kind === 'skipped') {
      warn(`[glyfo] ${face.spec.family}: Skipped automatic fallback (${result.detection.reason}).`);
    }

    const familyIdsByFallbackName = new Map<string, Set<string>>();
    for (const adj of result.adjustments) {
      const key = toAsciiLower(adj.fallbackFamily);
      let ids = familyIdsByFallbackName.get(key);
      if (ids === undefined) {
        ids = new Set();
        familyIdsByFallbackName.set(key, ids);
      }
      ids.add(adj.familyId);
    }

    for (const fallbackFamily of result.fallbackFamilies) {
      const normalizedKey = toAsciiLower(fallbackFamily);
      if (allDeclaredFamiliesLower.has(normalizedKey)) {
        throw new Error(
          `[glyfo] Generated fallback font family "${fallbackFamily}" collides with a configured target font family.`,
        );
      }
      const ids = familyIdsByFallbackName.get(normalizedKey);
      if (ids !== undefined && ids.size > 1) {
        throw new Error(
          `[glyfo] Generated fallback font family "${fallbackFamily}" is claimed by multiple reference IDs (${Array.from(ids).join(', ')}). Use distinct \`displayName\` values.`,
        );
      }
      const currentFamilyId = ids?.values().next().value ?? '';
      const existingOwner = fallbackFamilyOwner.get(normalizedKey);
      if (
        existingOwner !== undefined &&
        (toAsciiLower(existingOwner.targetFamily) !== toAsciiLower(face.spec.family) ||
          existingOwner.familyId !== currentFamilyId)
      ) {
        throw new Error(
          `[glyfo] Generated fallback font family "${fallbackFamily}" collides with "${existingOwner.fallbackFamily}" owned by "${existingOwner.targetFamily}" (${existingOwner.familyId}).`,
        );
      }
      if (existingOwner === undefined) {
        fallbackFamilyOwner.set(normalizedKey, {
          targetFamily: face.spec.family,
          familyId: currentFamilyId,
          fallbackFamily,
        });
      }
      if (!stack.includes(fallbackFamily)) {
        stack.push(fallbackFamily);
      }
    }

    for (const adj of result.adjustments) {
      if (!adj.widthCalibrated) {
        for (const diag of adj.diagnostics) {
          if (diag.startsWith('Insufficient ')) {
            warn(`[glyfo] ${face.spec.family}: ${diag}`);
          }
        }
      }
      const block = Css.fallbackFontFace({
        family: adj.fallbackFamily,
        localNames: adj.localNames,
        weight: adj.weight,
        style: adj.style,
        unicodeRange: adj.unicodeRange,
        sizeAdjust: adj.sizeAdjust,
        ascentOverride: adj.ascentOverride,
        descentOverride: adj.descentOverride,
        lineGapOverride: adj.lineGapOverride,
      });
      const ruleKey = JSON.stringify([
        toAsciiLower(adj.fallbackFamily),
        canonicalCssWeightKey(adj.weight),
        canonicalCssStyleKey(adj.style),
        adj.unicodeRange,
      ]);
      const existing = ruleKeyToBlock.get(ruleKey);
      if (existing === undefined) {
        ruleKeyToBlock.set(ruleKey, block);
        fallbackFaceBlocks.push(block);
      } else if (existing !== block && !warnedRuleConflict.has(ruleKey)) {
        warnedRuleConflict.add(ruleKey);
        warn(
          `[glyfo] ${face.spec.family}: Overlapping fallback rule for "${adj.fallbackFamily}" (${String(adj.weight)} ${adj.style}, ${adj.unicodeRange}) with differing metrics; keeping the first declared face's calibration.`,
        );
      }
    }
  }

  const rootStacks: Css.CustomPropertyStack[] = [];
  for (const [family, families] of stacksByFamily) {
    const variable = variableByFamily.get(family);
    if (variable !== undefined) {
      rootStacks.push({ variable, families });
    }
  }

  return { fallbackFaceBlocks, rootStacks };
}

function appendFallbackCssBlocks(
  primaryBlocks: readonly string[],
  fallbackCss: AssembledFallbackCss,
): string {
  const allBlocks = [...primaryBlocks, ...fallbackCss.fallbackFaceBlocks];
  if (fallbackCss.rootStacks.length > 0) {
    allBlocks.push(Css.rootCustomProperties(fallbackCss.rootStacks));
  }
  return `${allBlocks.join('\n\n')}\n`;
}

function renderExternalFontCss(
  config: ResolvedConfig,
  builtFaces: readonly BuiltFace[],
  fallbackCss: AssembledFallbackCss,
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
    fontFaceBlocks.push(renderSpecFontFace(face.spec, cssUrl, 'woff2', face.cssUnicodeRange));
  }

  const source = appendFallbackCssBlocks(fontFaceBlocks, fallbackCss);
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
  const executorByScope = new WeakMap<object, SubsetExecutor>();
  // Key dev measurement caches by `server.watcher` (shared across the Vite Proxy in
  // configureServer and the underlying server passed to transformIndexHtml).
  const devCacheByWatcher = new WeakMap<object, Map<string, Promise<DevFontMeasurementEntry>>>();
  const activeExecutors = new Set<{
    readonly scope: object;
    readonly executor: SubsetExecutor;
  }>();

  function getDevServerCache(server: ViteDevServer): Map<string, Promise<DevFontMeasurementEntry>> {
    const key: object = server.watcher ?? server;
    let cache = devCacheByWatcher.get(key);
    if (cache === undefined) {
      cache = new Map();
      devCacheByWatcher.set(key, cache);
    }
    return cache;
  }

  function loadDevFontInfo(
    server: ViteDevServer,
    absPath: string,
  ): Promise<DevFontMeasurementEntry> {
    const cache = getDevServerCache(server);
    const existing = cache.get(absPath);
    if (existing !== undefined) {
      return existing;
    }
    const promise = (async () => {
      const bytes = new Uint8Array(await readFile(absPath));
      const session = await Font.open(bytes);
      try {
        return {
          measurements: Fallback.measure(session),
          mappedCodepoints: session.mappedCodepoints(),
        };
      } finally {
        session.free();
      }
    })().catch((err) => {
      if (cache.get(absPath) === promise) {
        cache.delete(absPath);
      }
      throw err;
    });
    cache.set(absPath, promise);
    return promise;
  }

  async function disposeScopeExecutor(scope: object | undefined): Promise<void> {
    if (scope === undefined) {
      return;
    }
    const existing = executorByScope.get(scope);
    if (existing !== undefined) {
      executorByScope.delete(scope);
      for (const entry of activeExecutors) {
        if (entry.executor === existing) {
          activeExecutors.delete(entry);
        }
      }
      await existing.dispose();
    }
  }

  async function disposeAllExecutors(): Promise<void> {
    const entries = Array.from(activeExecutors);
    activeExecutors.clear();
    for (const entry of entries) {
      if (executorByScope.get(entry.scope) === entry.executor) {
        executorByScope.delete(entry.scope);
      }
    }
    await Promise.allSettled(entries.map((entry) => entry.executor.dispose()));
  }

  function getOrCreateScopeExecutor(
    scope: object,
    cache: false | Font.CacheOptions,
  ): SubsetExecutor {
    let executor = executorByScope.get(scope);
    if (executor === undefined) {
      executor = new SubsetExecutor({ cache });
      executorByScope.set(scope, executor);
      activeExecutors.add({ scope, executor });
    }
    return executor;
  }

  return {
    name: 'glyfo',
    enforce: 'post',

    configResolved(config) {
      fallbackConfig = config;
    },

    async watchChange() {
      const env = getHookEnvironment(this);
      const activeConfig = env?.config ?? fallbackConfig;
      const scope: object | undefined = env ?? activeConfig;
      if (scope !== undefined) {
        await disposeScopeExecutor(scope);
      } else {
        await disposeAllExecutors();
      }
    },

    async closeWatcher() {
      await disposeAllExecutors();
    },

    async buildEnd(err) {
      if (err === undefined) {
        return;
      }
      const env = getHookEnvironment(this);
      const activeConfig = env?.config ?? fallbackConfig;
      const scope: object | undefined = env ?? activeConfig;
      await disposeScopeExecutor(scope);
    },

    async closeBundle() {
      const env = getHookEnvironment(this);
      const activeConfig = env?.config ?? fallbackConfig;
      const scope: object | undefined = env ?? activeConfig;
      await disposeScopeExecutor(scope);
    },

    configureServer(server) {
      const serverFontMap = new Map<string, DevFontEntry>();
      const watchedAliasesToCacheKeys = new Map<string, Set<string>>();
      const addedWatchPaths = new Set<string>();

      for (const spec of options.fonts) {
        const absPath = path.resolve(server.config.root, spec.src);
        const ext = path.extname(absPath).toLowerCase();
        const token = devTokenForPath(absPath);
        const { contentType } = Css.fontFormat(absPath);
        serverFontMap.set(`${token}${ext}`, { absPath, contentType });

        // Only register filesystem watchers for fonts with fallback enabled.
        const effectiveFallback = spec.fallback !== undefined ? spec.fallback : options.fallback;
        if (effectiveFallback !== undefined && effectiveFallback !== false) {
          const registerAlias = (aliasPath: string): void => {
            let keys = watchedAliasesToCacheKeys.get(aliasPath);
            if (keys === undefined) {
              keys = new Set();
              watchedAliasesToCacheKeys.set(aliasPath, keys);
            }
            keys.add(absPath);
          };
          registerAlias(absPath);
          const real = tryRealpath(absPath);
          if (real !== null) {
            registerAlias(real);
          }
          if (!addedWatchPaths.has(absPath)) {
            addedWatchPaths.add(absPath);
            server.watcher.add(absPath);
          }
        }
      }

      if (watchedAliasesToCacheKeys.size > 0) {
        const invalidateDevFont = (changedPath: string): void => {
          const resolved = path.resolve(changedPath);
          const real = tryRealpath(resolved);
          const cache = getDevServerCache(server);
          for (const candidate of real !== null ? [resolved, real] : [resolved]) {
            const keys = watchedAliasesToCacheKeys.get(candidate);
            if (keys !== undefined) {
              for (const cacheKey of keys) {
                cache.delete(cacheKey);
              }
            }
          }
        };
        server.watcher.on('change', invalidateDevFont);
        server.watcher.on('unlink', invalidateDevFont);
        server.watcher.on('add', invalidateDevFont);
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
      async handler(html, ctx) {
        if (ctx.server === undefined || options.fonts.length === 0) {
          return;
        }

        const server = ctx.server;
        const activeConfig = server.config;
        const devBase = Url.normalizeDevBase(activeConfig.base);
        const validatedDevFaces: {
          readonly spec: glyfo.FontFace;
          readonly absSrc: string;
          readonly rangeInfo: ResolvedFaceRange;
          readonly fallback: NormalizedFallbackOptions | null;
        }[] = [];

        for (const spec of options.fonts) {
          Css.validateDescriptors(spec);
          const absSrc = path.resolve(activeConfig.root, spec.src);
          try {
            const rangeInfo = resolveFaceUnicodeRange(spec.unicodeRange);
            const fallback = resolveAndValidateFallbackOption(
              options.fallback,
              spec.fallback,
              spec.family,
            );
            validatedDevFaces.push({ spec, absSrc, rangeInfo, fallback });
          } catch (err) {
            throw wrapFaceError(spec, absSrc, err);
          }
        }

        const variableByFamily = resolveFamilyVariables(validatedDevFaces);
        const allDeclaredFamilies = new Set(validatedDevFaces.map((face) => face.spec.family));

        const primaryBlocks: string[] = [];
        const activeFallbackInputs: LogicalFallbackInput[] = [];
        for (const face of validatedDevFaces) {
          if (face.rangeInfo.kind === 'empty') {
            continue;
          }
          const ext = path.extname(face.absSrc).toLowerCase();
          const token = devTokenForPath(face.absSrc);
          const { format } = Css.fontFormat(face.absSrc);
          primaryBlocks.push(
            renderSpecFontFace(
              face.spec,
              `${devBase}${DEV_FONT_PREFIX}${token}${ext}`,
              format,
              face.rangeInfo.kind === 'active' ? face.rangeInfo.css : undefined,
            ),
          );
          if (face.fallback !== null) {
            activeFallbackInputs.push({
              spec: face.spec,
              absSrc: face.absSrc,
              fallback: face.fallback,
            });
          }
        }

        if (primaryBlocks.length === 0) {
          return;
        }

        const fallbackCss =
          activeFallbackInputs.length > 0
            ? await assembleFallbackCss(
                activeFallbackInputs,
                allDeclaredFamilies,
                variableByFamily,
                {
                  getMeasurements: async (absSrc) =>
                    (await loadDevFontInfo(server, absSrc)).measurements,
                  getMappedCodepoints: async (absSrc) =>
                    (await loadDevFontInfo(server, absSrc)).mappedCodepoints,
                },
                (msg) => activeConfig.logger.warn(msg),
              )
            : { fallbackFaceBlocks: [], rootStacks: [] };

        return Html.injectHead(html, {
          kind: 'style',
          css: appendFallbackCssBlocks(primaryBlocks, fallbackCss),
          dev: true,
        });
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
        try {
          const validatedFaces: {
            readonly faceIndex: number;
            readonly spec: glyfo.FontFace;
            readonly absSrc: string;
            readonly rangeInfo: ResolvedFaceRange;
            readonly split: NormalizedSplitOptions | null;
            readonly fallback: NormalizedFallbackOptions | null;
            readonly preserveAllFeatures: boolean;
            readonly extraFeatures: readonly string[];
          }[] = [];

          for (let faceIndex = 0; faceIndex < options.fonts.length; faceIndex += 1) {
            const spec = options.fonts[faceIndex] as glyfo.FontFace;
            Css.validateDescriptors(spec);
            const absSrc = path.resolve(activeConfig.root, spec.src);
            try {
              const rangeInfo = resolveFaceUnicodeRange(spec.unicodeRange);
              const split = resolveAndValidateSplitOption(options.split, spec.split);
              const fallback = resolveAndValidateFallbackOption(
                options.fallback,
                spec.fallback,
                spec.family,
              );
              const preserveAllFeatures =
                spec.preserveAllFeatures ?? options.preserveAllFeatures ?? false;
              const extraFeatures = mergeFeatures(options.extraFeatures, spec.extraFeatures);
              validatedFaces.push({
                faceIndex,
                spec,
                absSrc,
                rangeInfo,
                split,
                fallback,
                preserveAllFeatures,
                extraFeatures,
              });
            } catch (err) {
              throw wrapFaceError(spec, absSrc, err);
            }
          }

          const variableByFamily = resolveFamilyVariables(validatedFaces);
          const allDeclaredFamilies = new Set(validatedFaces.map((face) => face.spec.family));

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
              deferredExternalFaces: [],
              deferredExternalFaceKeys: new Set(),
              deferredExternalFallbackBlocks: [],
              deferredExternalFallbackBlockSet: new Set(),
              deferredExternalRootStacks: new Map(),
              deferredExternalCssHostPlaceholder: '',
              deferredExternalAssetsDir: '',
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
            dirState.deferredExternalFaces.length = 0;
            dirState.deferredExternalFaceKeys.clear();
            dirState.deferredExternalFallbackBlocks.length = 0;
            dirState.deferredExternalFallbackBlockSet.clear();
            dirState.deferredExternalRootStacks.clear();
          }

          const needsBundleExtraction = validatedFaces.some(
            (face) =>
              face.rangeInfo.kind !== 'empty' && (face.split === null || face.split.critical),
          );

          let extractedCodepoints: readonly number[] = [];
          if (needsBundleExtraction) {
            const sources: Codepoints.Source[] = [];
            for (const [fileName, item] of Object.entries(bundle)) {
              sources.push({
                fileName,
                content: item.type === 'chunk' ? item.code : item.source,
              });
            }

            const extraction = Codepoints.extract(sources, {
              ...(options.extraChars !== undefined ? { extraChars: options.extraChars } : {}),
              ...(options.unicodeRanges !== undefined
                ? { unicodeRanges: options.unicodeRanges }
                : {}),
            });
            for (const warning of extraction.warnings) {
              this.warn(`[glyfo] ${warning}`);
            }
            extractedCodepoints = extraction.codepoints;
          }

          const assetsDir = activeConfig.build.assetsDir;
          const effectiveCache = resolveCacheOption(options.cache, activeConfig.root);
          const executor = getOrCreateScopeExecutor(scope, effectiveCache);

          const planEntries: EmitPlanEntry[] = [];
          const jobs: SubsetJob[] = [];

          for (const face of validatedFaces) {
            if (face.rangeInfo.kind === 'empty') {
              planEntries.push({
                kind: 'warning',
                message: `[glyfo] ${face.spec.family}: Empty unicodeRange; skipping font face.`,
              });
              continue;
            }

            if (face.split === null) {
              const jobIndex = jobs.length;
              jobs.push({
                absPath: face.absSrc,
                codepoints: extractedCodepoints,
                ...(face.spec.unicodeRange !== undefined
                  ? { faceUnicodeRange: face.spec.unicodeRange }
                  : {}),
                format: 'woff2',
                preserveAllFeatures: face.preserveAllFeatures,
                extraFeatures: face.extraFeatures,
                wrapError: (err) => wrapFaceError(face.spec, face.absSrc, err),
              });
              planEntries.push({
                kind: 'emit',
                faceIndex: face.faceIndex,
                spec: face.spec,
                absSrc: face.absSrc,
                role: 'single',
                ...(face.rangeInfo.kind === 'active'
                  ? { cssUnicodeRange: face.rangeInfo.css }
                  : {}),
                jobIndex,
              });
              continue;
            }

            let plan: Chunking.Plan;
            let coverage: Awaited<ReturnType<SubsetExecutor['getCoverage']>>;
            try {
              coverage = await executor.getCoverage(face.absSrc);
              plan = Chunking.plan({
                mappedCodepoints: coverage.mappedCodepoints,
                profile: face.split.profile,
                ...(face.split.critical ? { criticalCodepoints: extractedCodepoints } : {}),
                ...(face.spec.unicodeRange !== undefined
                  ? { faceUnicodeRange: face.spec.unicodeRange }
                  : {}),
              });
            } catch (err) {
              throw wrapFaceError(face.spec, face.absSrc, err);
            }

            if (plan.chunks.length === 0) {
              planEntries.push({
                kind: 'warning',
                message: `[glyfo] ${face.spec.family}: Empty split coverage; skipping font face.`,
              });
              continue;
            }

            if (plan.criticalConsumedAll) {
              planEntries.push({
                kind: 'warning',
                message: `[glyfo] ${face.spec.family}: Critical subset consumed the entire eligible face; consider narrowing extraChars/unicodeRanges or setting split: { profile, critical: false }.`,
              });
            }

            for (const chunk of plan.chunks) {
              const binaryCodepoints = attachApplicableVariationSelectors(
                coverage,
                chunk.binaryCodepoints,
              );
              const cssUnicodeRange = UnicodeRange.format(chunk.cssCodepoints);
              const jobIndex = jobs.length;
              jobs.push({
                absPath: face.absSrc,
                codepoints: binaryCodepoints,
                format: 'woff2',
                preserveAllFeatures: face.preserveAllFeatures,
                extraFeatures: face.extraFeatures,
                wrapError: (err) => wrapFaceError(face.spec, face.absSrc, err),
              });
              planEntries.push({
                kind: 'emit',
                faceIndex: face.faceIndex,
                spec: face.spec,
                absSrc: face.absSrc,
                role: chunk.role,
                chunkId: chunk.id,
                cssUnicodeRange,
                ...(face.fallback?.preset === 'auto'
                  ? { chunkCssCodepoints: chunk.cssCodepoints }
                  : {}),
                jobIndex,
              });
            }
          }

          const results = await executor.runBatch(jobs);

          const builtFaces: BuiltFace[] = [];
          const survivingFaceIndices = new Set<number>();
          const splitCodepointsByFaceIndex = new Map<number, Set<number>>();
          const emittedInOutputSet = new Set<string>();
          const cssHostPlaceholder = assetsDir
            ? path.posix.join(assetsDir, 'fonts.css')
            : 'fonts.css';

          for (const entry of planEntries) {
            if (entry.kind === 'warning') {
              this.warn(entry.message);
              continue;
            }

            const result = results[entry.jobIndex];
            if (result === undefined) {
              continue;
            }

            if (result.diagnostics.warning !== null) {
              this.warn(`[glyfo] ${entry.spec.family}: ${result.diagnostics.warning}`);
            }

            if (result.diagnostics.emptySubset) {
              continue;
            }

            survivingFaceIndices.add(entry.faceIndex);
            if (entry.chunkCssCodepoints !== undefined) {
              let cpSet = splitCodepointsByFaceIndex.get(entry.faceIndex);
              if (cpSet === undefined) {
                cpSet = new Set();
                splitCodepointsByFaceIndex.set(entry.faceIndex, cpSet);
              }
              for (const cp of entry.chunkCssCodepoints) {
                cpSet.add(cp);
              }
            }

            const posixSrc = entry.absSrc.replaceAll('\\', '/');
            const stem = path.posix.basename(posixSrc, path.posix.extname(posixSrc));
            const hash = sha256Short(result.bytes);
            const fileName = `${stem}-${hash}.woff2`;
            const woff2FileName = assetsDir ? path.posix.join(assetsDir, fileName) : fileName;

            if (!emittedInOutputSet.has(woff2FileName)) {
              emittedInOutputSet.add(woff2FileName);
              if (bundle[woff2FileName] === undefined) {
                this.emitFile({
                  type: 'asset',
                  fileName: woff2FileName,
                  source: result.bytes,
                });
              }
            }
            if (!dirState.emittedWoff2Set.has(woff2FileName)) {
              dirState.emittedWoff2Set.add(woff2FileName);
              dirState.emittedWoff2Files.push(woff2FileName);
            }

            const wantsPreload = entry.spec.preload ?? options.preload ?? false;
            builtFaces.push({
              faceIndex: entry.faceIndex,
              spec: entry.spec,
              ...(entry.cssUnicodeRange !== undefined
                ? { cssUnicodeRange: entry.cssUnicodeRange }
                : {}),
              woff2FileName,
              role: entry.role,
              preload: wantsPreload && entry.role !== 'lazy',
            });
          }

          const survivingLogicalFallbackInputs: LogicalFallbackInput[] = [];
          for (const face of validatedFaces) {
            if (face.fallback === null || !survivingFaceIndices.has(face.faceIndex)) {
              continue;
            }
            const splitCps = splitCodepointsByFaceIndex.get(face.faceIndex);
            survivingLogicalFallbackInputs.push({
              spec: face.spec,
              absSrc: face.absSrc,
              fallback: face.fallback,
              emittedCodepoints: splitCps !== undefined ? splitCps : extractedCodepoints,
            });
          }

          const fallbackCss: AssembledFallbackCss =
            survivingLogicalFallbackInputs.length > 0
              ? await assembleFallbackCss(
                  survivingLogicalFallbackInputs,
                  allDeclaredFamilies,
                  variableByFamily,
                  {
                    getMeasurements: (absSrc) => executor.getMeasurements(absSrc),
                    getMappedCodepoints: async (absSrc) =>
                      (await executor.getCoverage(absSrc)).mappedCodepoints,
                  },
                  (msg) => this.warn(msg),
                )
              : { fallbackFaceBlocks: [], rootStacks: [] };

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
            if (!emittedInOutputSet.has(fileName)) {
              emittedInOutputSet.add(fileName);
              if (bundle[fileName] === undefined) {
                this.emitFile({
                  type: 'asset',
                  fileName,
                  source,
                });
              }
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

          const recordDeferredExternalFaces = (
            faces: readonly BuiltFace[],
            fbCss: AssembledFallbackCss,
          ): void => {
            dirState.deferredExternalCssHostPlaceholder = cssHostPlaceholder;
            dirState.deferredExternalAssetsDir = assetsDir;
            for (const face of faces) {
              const key = JSON.stringify([
                face.spec.family,
                face.spec.weight ?? null,
                face.spec.style ?? null,
                face.spec.display ?? null,
                face.cssUnicodeRange ?? null,
                face.woff2FileName,
              ]);
              if (!dirState.deferredExternalFaceKeys.has(key)) {
                dirState.deferredExternalFaceKeys.add(key);
                dirState.deferredExternalFaces.push(face);
              }
            }
            for (const block of fbCss.fallbackFaceBlocks) {
              if (!dirState.deferredExternalFallbackBlockSet.has(block)) {
                dirState.deferredExternalFallbackBlockSet.add(block);
                dirState.deferredExternalFallbackBlocks.push(block);
              }
            }
            for (const entry of fbCss.rootStacks) {
              let stack = dirState.deferredExternalRootStacks.get(entry.variable);
              if (stack === undefined) {
                stack = [];
                dirState.deferredExternalRootStacks.set(entry.variable, stack);
              }
              for (const family of entry.families) {
                if (!stack.includes(family)) {
                  stack.push(family);
                }
              }
            }
          };

          const flushDeferredExternal = (): void => {
            if (dirState.deferredExternalFaces.length === 0) {
              return;
            }
            const faces = [...dirState.deferredExternalFaces];
            const deferredFallbackCss: AssembledFallbackCss = {
              fallbackFaceBlocks: [...dirState.deferredExternalFallbackBlocks],
              rootStacks: Array.from(dirState.deferredExternalRootStacks.entries()).map(
                ([variable, families]) => ({ variable, families }),
              ),
            };
            dirState.deferredExternalFaces.length = 0;
            dirState.deferredExternalFaceKeys.clear();
            dirState.deferredExternalFallbackBlocks.length = 0;
            dirState.deferredExternalFallbackBlockSet.clear();
            dirState.deferredExternalRootStacks.clear();
            const emitted = renderExternalFontCss(
              activeConfig,
              faces,
              deferredFallbackCss,
              dirState.deferredExternalCssHostPlaceholder || cssHostPlaceholder,
              dirState.deferredExternalAssetsDir,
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
            if (isLastOutput && !dirState.hasHtml && dirState.deferredExternalFaces.length > 0) {
              flushDeferredExternal();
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

              const preloads: string[] = [];
              for (const fileName of preloadFileNames) {
                const href = urlByFileName.get(fileName);
                if (href !== undefined) {
                  preloads.push(href);
                }
              }

              const fontFaceBlocks = builtFaces.map((face) =>
                renderSpecFontFace(
                  face.spec,
                  urlByFileName.get(face.woff2FileName) as string,
                  'woff2',
                  face.cssUnicodeRange,
                ),
              );
              const updatedHtml = Html.injectHead(asUtf8(htmlAsset.source), {
                kind: 'style',
                css: appendFallbackCssBlocks(fontFaceBlocks, fallbackCss),
                preloads,
                ...(cspNonce !== undefined ? { cspNonce } : {}),
              });
              delete bundle[htmlFileName];
              this.emitFile({
                type: 'asset',
                fileName: htmlFileName,
                source: updatedHtml,
              });
            }
          } else if (wantsInline) {
            if (!dirState.hasHtml) {
              recordDeferredExternalFaces(builtFaces, fallbackCss);
              if (isLastOutput) {
                flushDeferredExternal();
              }
            }
          } else {
            const emitted = renderExternalFontCss(
              activeConfig,
              builtFaces,
              fallbackCss,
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

              const preloads: string[] = [];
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

                preloads.push(preloadHref);
              }

              const updatedHtml = Html.injectHead(asUtf8(htmlAsset.source), {
                kind: 'stylesheet',
                href: stylesheetHref,
                preloads,
                ...(cspNonce !== undefined ? { cspNonce } : {}),
              });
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
        } catch (err) {
          await disposeScopeExecutor(scope);
          throw err;
        }
      },
    },

    async writeBundle(outputOptions) {
      const env = getHookEnvironment(this);
      const activeConfig = env?.config ?? fallbackConfig;
      if (activeConfig === undefined) {
        return;
      }

      const scope: object = env ?? activeConfig;
      try {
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

        const cssFiles =
          dirState !== undefined ? dirState.emittedCssFiles : patch.fontsCssFileNames;
        const woff2Files =
          dirState !== undefined ? dirState.emittedWoff2Files : patch.woff2FileNames;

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
      } catch (err) {
        await disposeScopeExecutor(scope);
        throw err;
      }
    },
  };
}

export declare namespace glyfo {
  export type SplitOptions =
    | false
    | Chunking.BuiltinProfile
    | {
        readonly profile: Chunking.ProfileInput;
        /** Extract a bundle-derived critical subset. Defaults to true. */
        readonly critical?: boolean;
      };

  export type FallbackOptions =
    | boolean
    | Fallback.Preset
    | readonly Fallback.Preset[]
    | (Fallback.Options & {
        readonly variable?: `--${string}`;
      });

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
    readonly split?: SplitOptions;
    readonly fallback?: FallbackOptions;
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
    readonly split?: SplitOptions;
    readonly fallback?: FallbackOptions;
  }
}
