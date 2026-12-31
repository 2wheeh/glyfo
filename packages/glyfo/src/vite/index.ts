import { createHash, randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite';

import * as Chunking from '../core/Chunking.ts';
import * as Fallback from '../core/Fallback.ts';
import * as Font from '../core/Font.ts';
import * as UnicodeRange from '../core/UnicodeRange.ts';
import * as CodepointExtraction from '../internal/CodepointExtraction.ts';
import * as RangeIntervals from '../internal/RangeIntervals.ts';
import * as ScriptBreakdown from '../internal/ScriptBreakdown.ts';
import {
  attachApplicableVariationSelectors,
  SubsetExecutor,
  type SubsetJob,
} from '../internal/SubsetExecutor.ts';
import * as BuildReport from './BuildReport.ts';
import * as Css from './Css.ts';
import * as Fonts from './Fonts.ts';
import * as FormatReport from './FormatReport.ts';
import * as Html from './Html.ts';
import * as Manifest from './Manifest.ts';
import * as Url from './Url.ts';
import * as Virtual from './Virtual.ts';

type ResolvedFaceRange =
  | { readonly kind: 'omitted' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'active'; readonly css: string };

interface HookEnvironment {
  readonly name?: string;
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

interface DevServerState {
  readonly id: string;
  revision: number;
  readonly measurementCache: Map<string, Promise<DevFontMeasurementEntry>>;
  attachedServerKey: object | null;
  cachedSnapshotKey: string | null;
  cachedSnapshotPromise: Promise<DevFontSnapshot> | null;
}

interface DevFontSnapshot {
  readonly css: string;
  readonly snapshot: Virtual.FontSnapshot;
}

interface BuildRunBridge {
  clientSnapshot: Virtual.FontSnapshot | null;
  clientCompleted: boolean;
  readonly pendingSnapshotBuilders: (() => Virtual.FontSnapshot)[];
}

interface ClientSnapshotBuildState {
  readonly snapshotId: string;
  readonly syntheticAbsPath: string;
  readonly snapshotFileName: string;
  readonly earlyProcessedCountByOutputDir: Map<string, number>;
}

interface MutableBundlerOptions {
  plugins?: unknown;
}

interface MutableBuildConfig {
  readonly ssr?: unknown;
  rolldownOptions?: MutableBundlerOptions;
  rollupOptions?: MutableBundlerOptions;
}

interface ConfigWithEnvironments {
  readonly environments?: Record<
    string,
    {
      readonly consumer?: unknown;
      readonly build?: MutableBuildConfig;
    }
  >;
}

interface ModuleNodeLike {
  readonly id?: string | null;
  readonly url?: string;
  readonly importedModules?: ReadonlySet<ModuleNodeLike>;
}

interface ModuleGraphLike {
  readonly idToModuleMap?: ReadonlyMap<string, ModuleNodeLike>;
  readonly urlToModuleMap?: ReadonlyMap<string, ModuleNodeLike>;
  invalidateModule(mod: ModuleNodeLike): void;
}

interface DevServerWithEnvironments {
  readonly environments?: Record<
    string,
    {
      readonly config?: ResolvedConfig;
      readonly moduleGraph?: ModuleGraphLike;
      readonly hot?: {
        send(payload: { readonly type: 'full-reload'; readonly path?: string }): void;
      };
    }
  >;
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
      readonly chunkCssCodepointCount?: number;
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

interface OutputDirReportState {
  readonly expectedOutputs: number;
  completedOutputs: number;
  flushed: boolean;
  environment: string;
  readonly outputDirLabel?: string;
  cacheEnabled: boolean;
  readonly emittedWoff2Set: Set<string>;
  readonly outputs: BuildReport.OutputReportData[];
  statsDelta: BuildReport.ExecutorStatsDelta;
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

function isServerEnvironment(
  config: Pick<ResolvedConfig, 'build'> & { readonly consumer?: unknown },
): boolean {
  if ('consumer' in config && config.consumer === 'server') {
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

function countExpectedReportOutputsForDir(config: ResolvedConfig, targetDir: string): number {
  const buildConfig = config.build as {
    readonly lib?:
      | false
      | {
          readonly formats?: readonly string[];
        };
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
  if (Array.isArray(output) && output.length > 0) {
    return countExpectedOutputsForDir(config, targetDir);
  }
  if (buildConfig.lib) {
    const singleOutput =
      output !== undefined && !Array.isArray(output)
        ? (output as { readonly dir?: string | undefined; readonly file?: string | undefined })
        : {};
    if (resolveOutputDir(config, singleOutput) === targetDir) {
      const formats = buildConfig.lib.formats;
      if (Array.isArray(formats) && formats.length > 0) {
        return formats.length;
      }
      return 2;
    }
  }
  return 1;
}

function countDistinctOutputDirs(config: ResolvedConfig): number {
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
  if (!Array.isArray(output) || output.length <= 1) {
    return 1;
  }
  const dirs = new Set<string>();
  for (const entry of output) {
    dirs.add(resolveOutputDir(config, entry));
  }
  return Math.max(dirs.size, 1);
}

function normalizePathWithExistingRealpath(target: string): string {
  const resolved = path.resolve(target);
  const direct = tryRealpath(resolved);
  if (direct !== null) {
    return direct;
  }
  const parent = path.dirname(resolved);
  if (parent === resolved) {
    return resolved;
  }
  return path.join(normalizePathWithExistingRealpath(parent), path.basename(resolved));
}

function formatOutputDirLabel(config: ResolvedConfig, outputDir: string): string {
  const normalizedRoot = normalizePathWithExistingRealpath(config.root);
  const normalizedOutput = normalizePathWithExistingRealpath(outputDir);
  const rel = path.relative(normalizedRoot, normalizedOutput).replaceAll('\\', '/');
  if (rel.length === 0) {
    return '.';
  }
  return rel;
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
  minify = false,
): string {
  const allBlocks = [...primaryBlocks, ...fallbackCss.fallbackFaceBlocks];
  if (fallbackCss.rootStacks.length > 0) {
    allBlocks.push(Css.rootCustomProperties(fallbackCss.rootStacks));
  }
  const formatted = `${allBlocks.join('\n\n')}\n`;
  return minify ? Css.minify(formatted) : formatted;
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

  const shouldMinify = config.build.cssMinify !== false;
  const source = appendFallbackCssBlocks(fontFaceBlocks, fallbackCss, shouldMinify);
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

function buildVariablesRecord(fallbackCss: AssembledFallbackCss): Record<string, `--${string}`> {
  const variables: Record<string, `--${string}`> = {};
  for (const stack of fallbackCss.rootStacks) {
    const primaryFamily = stack.families[0];
    if (primaryFamily !== undefined) {
      variables[primaryFamily] = stack.variable;
    }
  }
  return variables;
}

function buildProdFontSnapshot(
  config: ResolvedConfig,
  builtFaces: readonly BuiltFace[],
  fallbackCss: AssembledFallbackCss,
  emittedExternal: {
    readonly fileName: string;
    readonly cssUrlsByFileName: Map<string, Set<string>>;
  } | null,
): Virtual.FontSnapshot {
  const htmlHost = { hostId: 'index.html', hostType: 'html' as const };
  const cssHref =
    emittedExternal !== null
      ? Url.resolveBuiltAssetUrl(config, emittedExternal.fileName, htmlHost)
      : null;
  const hasCustomRenderBuiltUrl = typeof config.experimental?.renderBuiltUrl === 'function';
  const resolvedUrlByFileName = new Map<string, string>();

  const fonts: Virtual.FontAsset[] = [];
  for (const face of builtFaces) {
    if (face.role === 'lazy') {
      continue;
    }
    let resolvedHref = resolvedUrlByFileName.get(face.woff2FileName);
    if (resolvedHref === undefined) {
      const htmlFontUrl = Url.resolveBuiltAssetUrl(config, face.woff2FileName, htmlHost);
      resolvedHref = htmlFontUrl;
      if (hasCustomRenderBuiltUrl && emittedExternal !== null && cssHref !== null) {
        const cssUrls = emittedExternal.cssUrlsByFileName.get(face.woff2FileName);
        if (cssUrls !== undefined && cssUrls.size === 1) {
          const cssFontUrl = cssUrls.values().next().value as string;
          const reconciled = Url.reconcileExternalPreloadUrl(
            'index.html',
            cssHref,
            cssFontUrl,
            htmlFontUrl,
          );
          if (reconciled.kind === 'resolved') {
            resolvedHref = reconciled.url;
          }
        }
      }
      resolvedUrlByFileName.set(face.woff2FileName, resolvedHref);
    }
    fonts.push({
      family: face.spec.family,
      weight: Virtual.canonicalWeight(face.spec.weight),
      style: Virtual.canonicalStyle(face.spec.style),
      role: face.role,
      href: resolvedHref,
      type: 'font/woff2',
      preload: face.preload,
      tags: Virtual.normalizeTags(face.spec.tags),
      ...(face.cssUnicodeRange !== undefined ? { unicodeRange: face.cssUnicodeRange } : {}),
    });
  }

  return {
    version: 1,
    mode: 'prod',
    cssHref,
    fonts,
    variables: buildVariablesRecord(fallbackCss),
  };
}

function mergeFontSnapshots(
  existing: Virtual.FontSnapshot | null,
  incoming: Virtual.FontSnapshot,
): Virtual.FontSnapshot {
  if (existing === null) {
    return incoming;
  }
  const snapshotFaceKey = (f: Virtual.FontAsset): string =>
    JSON.stringify([
      f.family,
      f.weight,
      f.style,
      f.role,
      f.href,
      f.type,
      f.preload,
      f.tags,
      f.unicodeRange ?? null,
    ]);
  const seen = new Set(existing.fonts.map(snapshotFaceKey));
  const fonts = [...existing.fonts];
  for (const face of incoming.fonts) {
    const key = snapshotFaceKey(face);
    if (!seen.has(key)) {
      seen.add(key);
      fonts.push(face);
    }
  }
  return {
    version: 1,
    mode: 'prod',
    cssHref: incoming.cssHref ?? existing.cssHref,
    fonts,
    variables: { ...existing.variables, ...incoming.variables },
  };
}

function createEmptyProdSnapshot(): Virtual.FontSnapshot {
  return {
    version: 1,
    mode: 'prod',
    cssHref: null,
    fonts: [],
    variables: {},
  };
}

const DEV_VIRTUAL_BASE_IDS = new Set([
  Virtual.RESOLVED_DEV_FONTS_CSS_ID,
  Virtual.RESOLVED_DEV_FONTS_CSS_URL_ID,
  Virtual.RESOLVED_MANIFEST_ID,
  Virtual.RESOLVED_INTERNAL_SNAPSHOT_ID,
]);

function collectDevModuleGraphs(server: ViteDevServer): ModuleGraphLike[] {
  const graphs: ModuleGraphLike[] = [];
  const seen = new Set<object>();
  const addGraph = (graph: unknown): void => {
    if (typeof graph === 'object' && graph !== null && !seen.has(graph)) {
      seen.add(graph);
      graphs.push(graph as ModuleGraphLike);
    }
  };
  addGraph(server.moduleGraph);
  const envs = (server as unknown as DevServerWithEnvironments).environments;
  if (envs !== undefined) {
    for (const env of Object.values(envs)) {
      addGraph(env.moduleGraph);
    }
  }
  return graphs;
}

function devHtmlImportsVirtualCss(server: ViteDevServer, html: string): boolean {
  if (html.includes(Virtual.DEV_CSS_PATH) || html.includes(Virtual.VIRTUAL_FONTS_CSS_ID)) {
    return true;
  }
  const scriptSrcs = Virtual.extractHtmlScriptSrcs(html);
  if (scriptSrcs.length === 0) {
    return false;
  }
  const devBase = Url.normalizeDevBase(server.config.base);
  const graphs = collectDevModuleGraphs(server);
  const visited = new Set<ModuleNodeLike>();
  const queue: ModuleNodeLike[] = [];

  for (const rawSrc of scriptSrcs) {
    const clean = rawSrc.split('?')[0]?.split('#')[0] ?? '';
    const candidates = new Set<string>([clean]);
    if (devBase !== '/' && clean.startsWith(devBase)) {
      candidates.add(`/${clean.slice(devBase.length)}`);
    }
    for (const graph of graphs) {
      const byUrl = graph.urlToModuleMap;
      if (byUrl === undefined) {
        continue;
      }
      for (const candidate of candidates) {
        const mod = byUrl.get(candidate);
        if (mod !== undefined && !visited.has(mod)) {
          visited.add(mod);
          queue.push(mod);
        }
      }
    }
  }

  while (queue.length > 0) {
    const current = queue.shift() as ModuleNodeLike;
    const modId = current.id;
    if (typeof modId === 'string') {
      const baseId = Virtual.stripQuery(modId);
      if (
        baseId === Virtual.RESOLVED_DEV_FONTS_CSS_ID ||
        baseId === Virtual.RESOLVED_DEV_FONTS_CSS_URL_ID
      ) {
        return true;
      }
    }
    if (current.importedModules !== undefined) {
      for (const imported of current.importedModules) {
        if (!visited.has(imported)) {
          visited.add(imported);
          queue.push(imported);
        }
      }
    }
  }

  return false;
}

function invalidateDevVirtualModules(server: ViteDevServer): void {
  const graphs = collectDevModuleGraphs(server);
  let hasNonCssVirtual = false;
  let cssModuleToReload: ModuleNodeLike | undefined;

  for (const graph of graphs) {
    const byId = graph.idToModuleMap;
    if (byId === undefined) {
      continue;
    }
    for (const [id, mod] of byId.entries()) {
      const base = Virtual.stripQuery(id);
      if (!DEV_VIRTUAL_BASE_IDS.has(base)) {
        continue;
      }
      graph.invalidateModule(mod);
      if (base === Virtual.RESOLVED_DEV_FONTS_CSS_ID) {
        if (cssModuleToReload === undefined && id === Virtual.RESOLVED_DEV_FONTS_CSS_ID) {
          cssModuleToReload = mod;
        }
      } else {
        hasNonCssVirtual = true;
      }
    }
  }

  if (hasNonCssVirtual) {
    const envs = (server as unknown as DevServerWithEnvironments).environments;
    const clientHot = envs?.['client']?.hot;
    if (clientHot !== undefined) {
      clientHot.send({ type: 'full-reload', path: '*' });
    } else if (typeof server.ws?.send === 'function') {
      server.ws.send({ type: 'full-reload', path: '*' });
    }
  } else if (cssModuleToReload !== undefined && typeof server.reloadModule === 'function') {
    void server.reloadModule(cssModuleToReload as never).catch(() => undefined);
  }
}

interface BundleHookContext {
  warn(message: string): void;
  emitFile(asset: {
    readonly type: 'asset';
    readonly fileName: string;
    readonly name?: string;
    readonly originalFileName?: string | null;
    readonly source: string | Uint8Array;
  }): string;
  readonly environment?: HookEnvironment;
}

function wrapFamilyGroupError(family: string, err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  return new Error(`[glyfo] Invalid font family "${family}": ${message}`, {
    cause: err,
  });
}

function validateResolvedGroupDefaults(groups: readonly Fonts.ResolvedFontGroup[]): void {
  for (const group of groups) {
    const { family, defaults } = group;
    Css.validateDescriptors({
      family,
      ...(defaults.weight !== undefined ? { weight: defaults.weight } : {}),
      ...(defaults.style !== undefined ? { style: defaults.style } : {}),
      ...(defaults.display !== undefined ? { display: defaults.display } : {}),
    });
    try {
      if (defaults.unicodeRange !== undefined) {
        resolveFaceUnicodeRange(defaults.unicodeRange);
      }
      if (defaults.split !== undefined) {
        resolveAndValidateSplitOption(undefined, defaults.split);
      }
      if (defaults.fallback !== undefined) {
        resolveAndValidateFallbackOption(undefined, defaults.fallback, family);
      }
    } catch (err) {
      throw wrapFamilyGroupError(family, err);
    }
  }
}

export function glyfo(options: glyfo.Options): Plugin {
  let fallbackConfig: ResolvedConfig | undefined;
  const devStateByConfig = new WeakMap<object, DevServerState>();

  function resolveConfiguredFonts(): Fonts.ResolvedFontEntries {
    Fonts.validatePluginOptions(options);
    return Fonts.resolveEntries(options.fonts);
  }
  const devStateByRoot = new Map<string, DevServerState>();
  const buildStateByScope = new WeakMap<object, Map<string, OutputDirBuildState>>();
  const reportStateByScope = new WeakMap<object, Map<string, OutputDirReportState>>();
  const pendingByScope = new WeakMap<object, Map<string, PendingManifestPatch>>();
  const executorByScope = new WeakMap<object, SubsetExecutor>();
  const clientSnapshotStateByScope = new WeakMap<object, ClientSnapshotBuildState>();
  const bridgeByRoot = new Map<string, BuildRunBridge>();
  const installedBundlers = new WeakSet<object>();
  // Key dev server state by `server.watcher` (shared across the Vite Proxy in
  // configureServer and the underlying server passed to transformIndexHtml).
  const devStateByWatcher = new WeakMap<object, DevServerState>();
  const activeExecutors = new Set<{
    readonly scope: object;
    readonly executor: SubsetExecutor;
  }>();

  function createDevServerState(attachedServerKey: object | null = null): DevServerState {
    return {
      id: randomBytes(6).toString('hex'),
      revision: 0,
      measurementCache: new Map(),
      attachedServerKey,
      cachedSnapshotKey: null,
      cachedSnapshotPromise: null,
    };
  }

  function getOrCreateDevStateForConfig(config: ResolvedConfig): DevServerState {
    const byConfig = devStateByConfig.get(config);
    if (byConfig !== undefined) {
      return byConfig;
    }
    const rootKey = path.resolve(config.root);
    let state = devStateByRoot.get(rootKey);
    if (state === undefined) {
      state = createDevServerState(null);
      devStateByRoot.set(rootKey, state);
    }
    devStateByConfig.set(config, state);
    return state;
  }

  function getDevServerState(server: ViteDevServer): DevServerState {
    const key: object = server.watcher ?? server;
    const existing = devStateByWatcher.get(key);
    if (existing !== undefined) {
      return existing;
    }

    const rootKey = path.resolve(server.config.root);
    const fromConfig = devStateByConfig.get(server.config);
    if (fromConfig !== undefined && fromConfig.attachedServerKey === null) {
      fromConfig.attachedServerKey = key;
      devStateByWatcher.set(key, fromConfig);
      devStateByRoot.set(rootKey, fromConfig);
      return fromConfig;
    }

    const fromRoot = devStateByRoot.get(rootKey);
    if (fromRoot !== undefined && fromRoot.attachedServerKey === null) {
      fromRoot.attachedServerKey = key;
      devStateByWatcher.set(key, fromRoot);
      devStateByConfig.set(server.config, fromRoot);
      return fromRoot;
    }

    const fresh = createDevServerState(key);
    devStateByWatcher.set(key, fresh);
    devStateByConfig.set(server.config, fresh);
    devStateByRoot.set(rootKey, fresh);
    return fresh;
  }

  function getOrCreateBridge(root: string): BuildRunBridge {
    const rootKey = path.resolve(root);
    let bridge = bridgeByRoot.get(rootKey);
    if (bridge === undefined) {
      bridge = {
        clientSnapshot: null,
        clientCompleted: false,
        pendingSnapshotBuilders: [],
      };
      bridgeByRoot.set(rootKey, bridge);
    }
    return bridge;
  }

  function resolveBridgeSnapshot(bridge: BuildRunBridge): Virtual.FontSnapshot | null {
    if (bridge.pendingSnapshotBuilders.length > 0) {
      const builders = bridge.pendingSnapshotBuilders.splice(0);
      for (const build of builders) {
        bridge.clientSnapshot = mergeFontSnapshots(bridge.clientSnapshot, build());
      }
    }
    return bridge.clientSnapshot;
  }

  function createClientSnapshotState(config: ResolvedConfig): ClientSnapshotBuildState {
    const snapshotId = randomBytes(6).toString('hex');
    const assetsDir = config.build.assetsDir;
    const fileName = `glyfo-meta-${snapshotId}.js`;
    const snapshotFileName = assetsDir ? path.posix.join(assetsDir, fileName) : fileName;
    const syntheticAbsPath = path.resolve(config.root, `__glyfo_snapshot_${snapshotId}__.js`);
    return {
      snapshotId,
      syntheticAbsPath,
      snapshotFileName,
      earlyProcessedCountByOutputDir: new Map(),
    };
  }

  function getOrCreateClientSnapshotState(
    scope: object,
    config: ResolvedConfig,
  ): ClientSnapshotBuildState {
    let state = clientSnapshotStateByScope.get(scope);
    if (state === undefined) {
      state = createClientSnapshotState(config);
      clientSnapshotStateByScope.set(scope, state);
    }
    return state;
  }

  function loadDevFontInfo(
    devState: DevServerState,
    absPath: string,
  ): Promise<DevFontMeasurementEntry> {
    const cache = devState.measurementCache;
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

  function createDevFontSnapshot(
    activeConfig: ResolvedConfig,
    devState: DevServerState,
  ): Promise<DevFontSnapshot> {
    const effectiveBase = activeConfig.base ?? fallbackConfig?.base;
    const cacheKey = `${devState.revision}\0${effectiveBase ?? ''}`;
    if (devState.cachedSnapshotKey === cacheKey && devState.cachedSnapshotPromise !== null) {
      return devState.cachedSnapshotPromise;
    }

    const promise = (async (): Promise<DevFontSnapshot> => {
      const { faces: fonts, groups } = resolveConfiguredFonts();
      if (fonts.length === 0) {
        return {
          css: '',
          snapshot: {
            version: 1,
            mode: 'dev',
            cssHref: null,
            fonts: [],
            variables: {},
            devServerId: devState.id,
          },
        };
      }

      validateResolvedGroupDefaults(groups);

      const devBase = Url.normalizeDevBase(effectiveBase);
      const revSuffix = devState.revision > 0 ? `?v=${devState.revision}` : '';

      const validatedDevFaces: {
        readonly spec: glyfo.FontFace;
        readonly absSrc: string;
        readonly rangeInfo: ResolvedFaceRange;
        readonly split: NormalizedSplitOptions | null;
        readonly fallback: NormalizedFallbackOptions | null;
      }[] = [];

      for (const spec of fonts) {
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
          validatedDevFaces.push({ spec, absSrc, rangeInfo, split, fallback });
        } catch (err) {
          throw wrapFaceError(spec, absSrc, err);
        }
      }

      const variableByFamily = resolveFamilyVariables(validatedDevFaces);
      const allDeclaredFamilies = new Set(validatedDevFaces.map((face) => face.spec.family));

      const primaryBlocks: string[] = [];
      const activeFallbackInputs: LogicalFallbackInput[] = [];
      const manifestFonts: Virtual.FontAsset[] = [];

      for (const face of validatedDevFaces) {
        if (face.rangeInfo.kind === 'empty') {
          continue;
        }
        const ext = path.extname(face.absSrc).toLowerCase();
        const token = devTokenForPath(face.absSrc);
        const { contentType, format } = Css.fontFormat(face.absSrc);
        const href = `${devBase}${Virtual.DEV_FONT_PREFIX}${token}${ext}${revSuffix}`;
        const activeRangeCss = face.rangeInfo.kind === 'active' ? face.rangeInfo.css : undefined;
        primaryBlocks.push(renderSpecFontFace(face.spec, href, format, activeRangeCss));
        if (face.fallback !== null) {
          activeFallbackInputs.push({
            spec: face.spec,
            absSrc: face.absSrc,
            fallback: face.fallback,
          });
        }
        if (face.split === null || face.split.critical) {
          manifestFonts.push({
            family: face.spec.family,
            weight: Virtual.canonicalWeight(face.spec.weight),
            style: Virtual.canonicalStyle(face.spec.style),
            role: face.split !== null ? 'critical' : 'single',
            href,
            type: contentType,
            preload: face.spec.preload ?? options.preload ?? false,
            tags: Virtual.normalizeTags(face.spec.tags),
            ...(activeRangeCss !== undefined ? { unicodeRange: activeRangeCss } : {}),
          });
        }
      }

      if (primaryBlocks.length === 0) {
        return {
          css: '',
          snapshot: {
            version: 1,
            mode: 'dev',
            cssHref: null,
            fonts: [],
            variables: {},
            devServerId: devState.id,
          },
        };
      }

      const logger = activeConfig.logger ?? fallbackConfig?.logger;
      const fallbackCss =
        activeFallbackInputs.length > 0
          ? await assembleFallbackCss(
              activeFallbackInputs,
              allDeclaredFamilies,
              variableByFamily,
              {
                getMeasurements: async (absSrc) =>
                  (await loadDevFontInfo(devState, absSrc)).measurements,
                getMappedCodepoints: async (absSrc) =>
                  (await loadDevFontInfo(devState, absSrc)).mappedCodepoints,
              },
              (msg) => logger?.warn(msg),
            )
          : { fallbackFaceBlocks: [], rootStacks: [] };

      const css = appendFallbackCssBlocks(primaryBlocks, fallbackCss);
      const cssHref = `${devBase}${Virtual.DEV_CSS_PATH}${revSuffix}`;
      return {
        css,
        snapshot: {
          version: 1,
          mode: 'dev',
          cssHref,
          fonts: manifestFonts,
          variables: buildVariablesRecord(fallbackCss),
          devServerId: devState.id,
        },
      };
    })().catch((err) => {
      if (devState.cachedSnapshotPromise === promise) {
        devState.cachedSnapshotKey = null;
        devState.cachedSnapshotPromise = null;
      }
      throw err;
    });

    devState.cachedSnapshotKey = cacheKey;
    devState.cachedSnapshotPromise = promise;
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

  function finalizeManifest(
    ctx: BundleHookContext,
    scope: object,
    activeConfig: ResolvedConfig,
    env: HookEnvironment | undefined,
    outputDir: string,
    bundle: Record<string, Virtual.BundleEntryLike>,
    dirState: OutputDirBuildState,
    isLastOutput: boolean,
  ): void {
    const cleanupIfNonWritingFinal = (): void => {
      if (isLastOutput && activeConfig.build.write === false) {
        buildStateByScope.get(scope)?.delete(outputDir);
        pendingByScope.get(scope)?.delete(outputDir);
      }
    };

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
      ctx.emitFile({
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
  }

  function flushBuildReportIfReady(
    scope: object,
    activeConfig: ResolvedConfig,
    outputDir: string,
  ): void {
    const reportLevel = BuildReport.resolveReportOption(options.report);
    if (reportLevel === null) {
      return;
    }
    const reportByDir = reportStateByScope.get(scope);
    const reportState = reportByDir?.get(outputDir);
    if (
      reportState === undefined ||
      reportState.flushed ||
      reportState.completedOutputs < reportState.expectedOutputs
    ) {
      return;
    }
    reportState.flushed = true;
    reportByDir?.delete(outputDir);
    if (reportState.outputs.length === 0) {
      return;
    }
    const report = BuildReport.finalizeDirectoryReport({
      environment: reportState.environment,
      ...(reportState.outputDirLabel !== undefined
        ? { outputDirLabel: reportState.outputDirLabel }
        : {}),
      level: reportLevel,
      cacheEnabled: reportState.cacheEnabled,
      outputs: reportState.outputs,
      uniqueWoff2Count: reportState.emittedWoff2Set.size,
      stats: reportState.statsDelta,
    });
    const formatted = FormatReport.formatBuildReport(report);
    if (formatted.length > 0) {
      const logger = activeConfig.logger ?? fallbackConfig?.logger;
      logger?.info(formatted);
    }
  }

  async function processClientBundle(
    ctx: BundleHookContext,
    outputOptions: { readonly dir?: string | undefined; readonly file?: string | undefined },
    bundle: Record<string, Virtual.BundleEntryLike>,
    phase: 'register' | 'post',
    usage: Virtual.ClientVirtualUsage,
    snapState: ClientSnapshotBuildState | undefined,
  ): Promise<void> {
    const env = getHookEnvironment(ctx);
    const activeConfig = env?.config ?? fallbackConfig;
    if (activeConfig === undefined || activeConfig.command !== 'build') {
      return;
    }
    if (isServerEnvironment(activeConfig)) {
      return;
    }

    const scope: object = env ?? activeConfig;
    const bridge = getOrCreateBridge(activeConfig.root);
    const outputDir = resolveOutputDir(activeConfig, outputOptions);
    const activeSnapState = snapState ?? getOrCreateClientSnapshotState(scope, activeConfig);

    const markRegisterProcessed = (): void => {
      if (phase !== 'register') {
        return;
      }
      const prev = activeSnapState.earlyProcessedCountByOutputDir.get(outputDir) ?? 0;
      activeSnapState.earlyProcessedCountByOutputDir.set(outputDir, prev + 1);
    };

    const recordOutputSnapshot = (buildSnapshot: () => Virtual.FontSnapshot): void => {
      bridge.pendingSnapshotBuilders.push(buildSnapshot);
      bridge.clientCompleted = true;
      if (usage.hasSnapshotImport) {
        const resolved = resolveBridgeSnapshot(bridge) ?? createEmptyProdSnapshot();
        if (bundle[activeSnapState.snapshotFileName] === undefined) {
          ctx.emitFile({
            type: 'asset',
            fileName: activeSnapState.snapshotFileName,
            name: path.posix.basename(activeSnapState.snapshotFileName),
            source: Virtual.renderSnapshotModuleCode(resolved),
          });
        }
      }
    };

    const { faces: fonts, groups } = resolveConfiguredFonts();
    if (fonts.length === 0) {
      if (usage.hasAnyVirtualImport) {
        recordOutputSnapshot(createEmptyProdSnapshot);
        markRegisterProcessed();
      }
      return;
    }

    const reportLevel = BuildReport.resolveReportOption(options.report);

    try {
      validateResolvedGroupDefaults(groups);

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

      for (let faceIndex = 0; faceIndex < fonts.length; faceIndex += 1) {
        const spec = fonts[faceIndex] as glyfo.FontFace;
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

      let reportState: OutputDirReportState | undefined;
      if (reportLevel !== null) {
        let reportByDir = reportStateByScope.get(scope);
        if (reportByDir === undefined) {
          reportByDir = new Map();
          reportStateByScope.set(scope, reportByDir);
        }
        reportState = reportByDir.get(outputDir);
        if (
          reportState === undefined ||
          reportState.completedOutputs >= reportState.expectedOutputs
        ) {
          const distinctDirs = countDistinctOutputDirs(activeConfig);
          reportState = {
            expectedOutputs: countExpectedReportOutputsForDir(activeConfig, outputDir),
            completedOutputs: 0,
            flushed: false,
            environment: env?.name ?? 'client',
            ...(distinctDirs > 1
              ? { outputDirLabel: formatOutputDirLabel(activeConfig, outputDir) }
              : {}),
            cacheEnabled: true,
            emittedWoff2Set: new Set(),
            outputs: [],
            statsDelta: BuildReport.emptyStatsDelta(),
          };
          reportByDir.set(outputDir, reportState);
        }
      }

      const allEntryChunks: Virtual.BundleChunkLike[] = [];
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk' && item.isEntry) {
          allEntryChunks.push(item);
        }
      }

      const effectiveInjectHtml = options.injectHtml !== false;
      const shouldInjectHtmlAsset = (htmlFileName: string, htmlSource: string): boolean => {
        if (!effectiveInjectHtml) {
          return false;
        }
        if (options.injectHtml === true) {
          return true;
        }
        if (!usage.hasAnyVirtualImport) {
          return true;
        }
        const linkedByUrl = usage.urlStaticEntryChunks.some((entry) =>
          Virtual.htmlReferencesEntryFile(
            htmlSource,
            htmlFileName,
            entry.fileName,
            activeConfig.base,
          ),
        );
        if (linkedByUrl) {
          return usage.staticEntryChunks.some((entry) =>
            Virtual.htmlReferencesEntryFile(
              htmlSource,
              htmlFileName,
              entry.fileName,
              activeConfig.base,
            ),
          );
        }
        return allEntryChunks.some((entry) =>
          Virtual.htmlReferencesEntryFile(
            htmlSource,
            htmlFileName,
            entry.fileName,
            activeConfig.base,
          ),
        );
      };

      const htmlEntries = Object.entries(bundle).filter(
        ([fileName, item]) => item.type === 'asset' && /\.(html|htm)$/i.test(fileName),
      );
      const injectableHtmlEntries = htmlEntries.filter(
        ([fileName, item]) =>
          item.type === 'asset' && shouldInjectHtmlAsset(fileName, asUtf8(item.source)),
      );
      if (injectableHtmlEntries.length > 0) {
        dirState.hasHtml = true;
        dirState.deferredExternalFaces.length = 0;
        dirState.deferredExternalFaceKeys.clear();
        dirState.deferredExternalFallbackBlocks.length = 0;
        dirState.deferredExternalFallbackBlockSet.clear();
        dirState.deferredExternalRootStacks.clear();
      }

      const needsBundleExtraction = validatedFaces.some(
        (face) => face.rangeInfo.kind !== 'empty' && (face.split === null || face.split.critical),
      );

      let extractedCodepoints: readonly number[] = [];
      let scannedFileCount = 0;
      let extractionAttribution: CodepointExtraction.ExtractionAttribution | undefined;
      if (needsBundleExtraction) {
        const sources: CodepointExtraction.ExtractionSource[] = [];
        const snapshotFileToStrip = usage.hasSnapshotImport
          ? activeSnapState.snapshotFileName
          : null;
        for (const [fileName, item] of Object.entries(bundle)) {
          if (item.type === 'chunk') {
            const rawCode = item.code ?? '';
            sources.push({
              fileName,
              content:
                snapshotFileToStrip !== null
                  ? Virtual.stripSnapshotImportSpecifiers(rawCode, snapshotFileToStrip)
                  : rawCode,
            });
          } else {
            sources.push({
              fileName,
              content: item.source,
            });
          }
        }

        const extraction = CodepointExtraction.extract(sources, {
          ...(options.extraChars !== undefined ? { extraChars: options.extraChars } : {}),
          ...(options.unicodeRanges !== undefined ? { unicodeRanges: options.unicodeRanges } : {}),
          ...(reportLevel === 'verbose' ? { trackAttribution: true } : {}),
        });
        for (const warning of extraction.warnings) {
          ctx.warn(`[glyfo] ${warning}`);
        }
        extractedCodepoints = extraction.codepoints;
        scannedFileCount = extraction.scannedFiles.length;
        extractionAttribution = extraction.attribution;
      }

      const assetsDir = activeConfig.build.assetsDir;
      const effectiveCache = resolveCacheOption(options.cache, activeConfig.root);
      const executor = getOrCreateScopeExecutor(scope, effectiveCache);
      const executorStatsBefore = reportLevel !== null ? executor.stats : null;

      interface SplitFaceReportAcc {
        readonly faceIndex: number;
        readonly spec: glyfo.FontFace;
        readonly srcBasename: string;
        readonly profileId: string;
        readonly criticalMode: 'enabled' | 'disabled';
        skipReason?: 'empty-range' | 'empty-coverage' | 'empty-subset';
        inputBytes: number | null;
        criticalBytes: number | null;
        hasCriticalMatch: boolean;
        readonly emittedBytesByFile: Map<string, number>;
        chunkCount: number;
        coveredCount: number;
        cachedChunkCount: number;
        totalChunkCount: number;
      }

      const singleReportByFaceIndex =
        reportLevel !== null ? new Map<number, BuildReport.SingleFaceRow>() : null;
      const splitReportByFaceIndex =
        reportLevel !== null ? new Map<number, SplitFaceReportAcc>() : null;

      const planEntries: EmitPlanEntry[] = [];
      const jobs: SubsetJob[] = [];

      for (const face of validatedFaces) {
        const srcBasename = path.posix.basename(face.absSrc.replaceAll('\\', '/'));

        if (face.rangeInfo.kind === 'empty') {
          planEntries.push({
            kind: 'warning',
            message: `[glyfo] ${face.spec.family}: Empty unicodeRange; skipping font face.`,
          });
          if (singleReportByFaceIndex !== null && face.split === null) {
            singleReportByFaceIndex.set(face.faceIndex, {
              kind: 'single',
              faceIndex: face.faceIndex,
              family: face.spec.family,
              weight: Virtual.canonicalWeight(face.spec.weight),
              style: Virtual.canonicalStyle(face.spec.style),
              srcBasename,
              status: 'skipped',
              skipReason: 'empty-range',
              inputBytes: null,
              outputBytes: null,
              matchedCount: 0,
              missingCount: 0,
              excludedByFaceRangeCount: 0,
              cache: null,
            });
          } else if (splitReportByFaceIndex !== null && face.split !== null) {
            splitReportByFaceIndex.set(face.faceIndex, {
              faceIndex: face.faceIndex,
              spec: face.spec,
              srcBasename,
              profileId: Chunking.resolveProfile(face.split.profile).id,
              criticalMode: face.split.critical ? 'enabled' : 'disabled',
              skipReason: 'empty-range',
              inputBytes: null,
              criticalBytes: null,
              hasCriticalMatch: false,
              emittedBytesByFile: new Map(),
              chunkCount: 0,
              coveredCount: 0,
              cachedChunkCount: 0,
              totalChunkCount: 0,
            });
          }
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
            ...(face.rangeInfo.kind === 'active' ? { cssUnicodeRange: face.rangeInfo.css } : {}),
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
          if (splitReportByFaceIndex !== null) {
            splitReportByFaceIndex.set(face.faceIndex, {
              faceIndex: face.faceIndex,
              spec: face.spec,
              srcBasename,
              profileId: plan.profileId,
              criticalMode: face.split.critical ? 'enabled' : 'disabled',
              skipReason: 'empty-coverage',
              inputBytes: null,
              criticalBytes: null,
              hasCriticalMatch: false,
              emittedBytesByFile: new Map(),
              chunkCount: 0,
              coveredCount: 0,
              cachedChunkCount: 0,
              totalChunkCount: 0,
            });
          }
          continue;
        }

        if (splitReportByFaceIndex !== null) {
          splitReportByFaceIndex.set(face.faceIndex, {
            faceIndex: face.faceIndex,
            spec: face.spec,
            srcBasename,
            profileId: plan.profileId,
            criticalMode: face.split.critical ? 'enabled' : 'disabled',
            inputBytes: null,
            criticalBytes: null,
            hasCriticalMatch: false,
            emittedBytesByFile: new Map(),
            chunkCount: 0,
            coveredCount: 0,
            cachedChunkCount: 0,
            totalChunkCount: 0,
          });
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
            chunkCssCodepointCount: chunk.cssCodepoints.length,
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
      const cssHostPlaceholder = assetsDir ? path.posix.join(assetsDir, 'fonts.css') : 'fonts.css';

      for (const entry of planEntries) {
        if (entry.kind === 'warning') {
          ctx.warn(entry.message);
          continue;
        }

        const result = results[entry.jobIndex];
        if (result === undefined) {
          continue;
        }

        if (result.diagnostics.warning !== null) {
          ctx.warn(`[glyfo] ${entry.spec.family}: ${result.diagnostics.warning}`);
        }

        const posixSrc = entry.absSrc.replaceAll('\\', '/');
        const srcBasename = path.posix.basename(posixSrc);

        if (entry.role === 'single') {
          if (result.diagnostics.emptySubset) {
            if (singleReportByFaceIndex !== null) {
              singleReportByFaceIndex.set(entry.faceIndex, {
                kind: 'single',
                faceIndex: entry.faceIndex,
                family: entry.spec.family,
                weight: Virtual.canonicalWeight(entry.spec.weight),
                style: Virtual.canonicalStyle(entry.spec.style),
                srcBasename,
                status: 'skipped',
                skipReason: 'empty-subset',
                inputBytes: result.diagnostics.inputBytes,
                outputBytes: null,
                matchedCount: 0,
                missingCount: result.diagnostics.missingCount,
                excludedByFaceRangeCount: result.diagnostics.excludedByFaceRangeCount,
                cache: null,
              });
            }
            continue;
          }
        } else {
          const splitAcc = splitReportByFaceIndex?.get(entry.faceIndex);
          if (splitAcc !== undefined) {
            if (splitAcc.inputBytes === null) {
              splitAcc.inputBytes = result.diagnostics.inputBytes;
            }
            splitAcc.totalChunkCount += 1;
            if (result.fromCache) {
              splitAcc.cachedChunkCount += 1;
            }
          }
          if (result.diagnostics.emptySubset) {
            continue;
          }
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

        const stem = path.posix.basename(posixSrc, path.posix.extname(posixSrc));
        const hash = sha256Short(result.bytes);
        const fileName = `${stem}-${hash}.woff2`;
        const woff2FileName = assetsDir ? path.posix.join(assetsDir, fileName) : fileName;

        if (entry.role === 'single' && singleReportByFaceIndex !== null) {
          singleReportByFaceIndex.set(entry.faceIndex, {
            kind: 'single',
            faceIndex: entry.faceIndex,
            family: entry.spec.family,
            weight: Virtual.canonicalWeight(entry.spec.weight),
            style: Virtual.canonicalStyle(entry.spec.style),
            srcBasename,
            status: 'emitted',
            inputBytes: result.diagnostics.inputBytes,
            outputBytes: result.diagnostics.outputBytes,
            matchedCount: result.diagnostics.matchedCount,
            missingCount: result.diagnostics.missingCount,
            excludedByFaceRangeCount: result.diagnostics.excludedByFaceRangeCount,
            cache: effectiveCache === false ? 'off' : result.fromCache ? 'hit' : 'miss',
            woff2FileName,
          });
        } else if (entry.role !== 'single') {
          const splitAcc = splitReportByFaceIndex?.get(entry.faceIndex);
          if (splitAcc !== undefined) {
            splitAcc.emittedBytesByFile.set(woff2FileName, result.bytes.byteLength);
            splitAcc.chunkCount += 1;
            splitAcc.coveredCount += entry.chunkCssCodepointCount ?? 0;
            if (entry.role === 'critical') {
              splitAcc.hasCriticalMatch = true;
              splitAcc.criticalBytes = result.bytes.byteLength;
            }
          }
        }

        if (!emittedInOutputSet.has(woff2FileName)) {
          emittedInOutputSet.add(woff2FileName);
          if (bundle[woff2FileName] === undefined) {
            ctx.emitFile({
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
              (msg) => ctx.warn(msg),
            )
          : { fallbackFaceBlocks: [], rootStacks: [] };

      if (reportLevel !== null && reportState !== undefined && executorStatsBefore !== null) {
        const statsDelta = BuildReport.diffExecutorStats(executorStatsBefore, executor.stats);
        reportState.statsDelta = BuildReport.addStatsDelta(reportState.statsDelta, statsDelta);
        reportState.cacheEnabled = effectiveCache !== false;
        reportState.environment = env?.name ?? 'client';
        for (const woff2File of emittedInOutputSet) {
          if (woff2File.endsWith('.woff2')) {
            reportState.emittedWoff2Set.add(woff2File);
          }
        }

        const singleFaces: BuildReport.SingleFaceRow[] = [];
        const splitFaces: BuildReport.SplitFaceRow[] = [];
        for (const face of validatedFaces) {
          if (face.split === null) {
            const row = singleReportByFaceIndex?.get(face.faceIndex);
            if (row !== undefined) {
              singleFaces.push(row);
            }
          } else {
            const acc = splitReportByFaceIndex?.get(face.faceIndex);
            if (acc !== undefined) {
              const skipped = acc.skipReason !== undefined || acc.chunkCount === 0;
              let totalBytes = 0;
              for (const size of acc.emittedBytesByFile.values()) {
                totalBytes += size;
              }
              const skipReason =
                acc.skipReason ?? (acc.chunkCount === 0 ? 'empty-subset' : undefined);
              splitFaces.push({
                kind: 'split',
                faceIndex: acc.faceIndex,
                family: acc.spec.family,
                weight: Virtual.canonicalWeight(acc.spec.weight),
                style: Virtual.canonicalStyle(acc.spec.style),
                srcBasename: acc.srcBasename,
                profileId: acc.profileId,
                criticalMode: acc.criticalMode,
                status: skipped ? 'skipped' : 'emitted',
                ...(skipReason !== undefined ? { skipReason } : {}),
                inputBytes: acc.inputBytes,
                criticalBytes: skipped ? null : acc.criticalBytes,
                hasCriticalMatch: !skipped && acc.hasCriticalMatch,
                totalBytes: skipped ? null : totalBytes,
                chunkCount: skipped ? 0 : acc.chunkCount,
                coveredCount: skipped ? 0 : acc.coveredCount,
                cachedChunkCount: acc.cachedChunkCount,
                totalChunkCount: acc.totalChunkCount,
                cacheEnabled: effectiveCache !== false,
                emittedFileNames: skipped ? [] : Array.from(acc.emittedBytesByFile.keys()).sort(),
              });
            }
          }
        }

        reportState.outputs.push({
          extraction: {
            performed: needsBundleExtraction,
            codepointCount: extractedCodepoints.length,
            scannedFileCount,
            scripts: needsBundleExtraction ? ScriptBreakdown.summarize(extractedCodepoints) : [],
            ...(extractionAttribution !== undefined ? { attribution: extractionAttribution } : {}),
          },
          singleFaces,
          splitFaces,
        });
        reportState.completedOutputs += 1;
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
      const virtualForcesExternalCss = usage.hasSideEffectImport || usage.hasUrlImport;
      const wantsInline =
        options.inlineCss === true && !virtualForcesExternalCss && effectiveInjectHtml;
      const cspNonce = getCspNonce(activeConfig);
      const shouldMinifyCss = activeConfig.build.cssMinify !== false;

      const emitAsStyleCss =
        usage.hasSideEffectImport &&
        activeConfig.build.cssCodeSplit === false &&
        !Virtual.hasExistingStyleCssAsset(bundle);

      const recordEmittedCss = (fileName: string, source: string, asStyleCss = false): void => {
        if (!emittedInOutputSet.has(fileName)) {
          emittedInOutputSet.add(fileName);
          if (bundle[fileName] === undefined) {
            ctx.emitFile(
              asStyleCss
                ? {
                    type: 'asset',
                    fileName,
                    name: 'style.css',
                    originalFileName: 'style.css',
                    source,
                  }
                : {
                    type: 'asset',
                    fileName,
                    source,
                  },
            );
          }
        }
        if (!dirState.emittedCssSet.has(fileName)) {
          dirState.emittedCssSet.add(fileName);
          dirState.emittedCssFiles.push(fileName);
        }
      };

      const warnHtmlLessClientBuild = (inlinedFallback: boolean): void => {
        if (options.injectHtml === false) {
          return;
        }
        const warnPreload = dirState.hasEffectivePreload && !usage.hasManifestImport;
        if (inlinedFallback && warnPreload) {
          ctx.warn(
            "[glyfo] No HTML assets found in this client build. Emitting an external font stylesheet and skipping font preload links (use `import { preloadLinks } from 'virtual:glyfo/manifest'` in SSR frameworks).",
          );
        } else if (inlinedFallback) {
          ctx.warn(
            '[glyfo] inlineCss is enabled, but this client build contains no HTML assets. Emitting an external font stylesheet instead.',
          );
        } else if (warnPreload) {
          ctx.warn(
            "[glyfo] preload is enabled, but this client build contains no HTML assets; skipping font preload links (use `import { preloadLinks } from 'virtual:glyfo/manifest'` in SSR frameworks).",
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

      let emittedForSnapshot: {
        readonly fileName: string;
        readonly cssUrlsByFileName: Map<string, Set<string>>;
      } | null = null;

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
        emittedForSnapshot = emitted;
        recordEmittedCss(emitted.fileName, emitted.source);
        warnHtmlLessClientBuild(true);
      };

      if (usage.hasSideEffectImport) {
        for (const lazyChunk of usage.lazyOnlyMarkerChunks) {
          ctx.warn(
            `[glyfo] "virtual:glyfo/fonts.css" was only imported in dynamically imported chunk "${lazyChunk.fileName}". Import "virtual:glyfo/fonts.css" statically from your root layout or entry module so framework CSS metadata is registered safely.`,
          );
        }
      }

      if (builtFaces.length === 0) {
        if (isLastOutput && !dirState.hasHtml && dirState.deferredExternalFaces.length > 0) {
          flushDeferredExternal();
        } else {
          recordOutputSnapshot(createEmptyProdSnapshot);
          if (phase === 'register') {
            markRegisterProcessed();
            return;
          }
          if (dirState.emittedWoff2Files.length === 0) {
            flushBuildReportIfReady(scope, activeConfig, outputDir);
            if (isLastOutput && activeConfig.build.write === false) {
              stateByDir.delete(outputDir);
              pendingByScope.get(scope)?.delete(outputDir);
            }
            return;
          }
        }
      } else if (wantsInline && injectableHtmlEntries.length > 0) {
        for (const [htmlFileName, htmlAsset] of injectableHtmlEntries) {
          if (htmlAsset.type !== 'asset') {
            continue;
          }
          const htmlSource = asUtf8(htmlAsset.source);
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
          const updatedHtml = Html.injectHead(htmlSource, {
            kind: 'style',
            css: appendFallbackCssBlocks(fontFaceBlocks, fallbackCss, shouldMinifyCss),
            preloads,
            ...(cspNonce !== undefined ? { cspNonce } : {}),
          });
          delete bundle[htmlFileName];
          ctx.emitFile({
            type: 'asset',
            fileName: htmlFileName,
            source: updatedHtml,
          });
        }
        recordOutputSnapshot(() =>
          buildProdFontSnapshot(activeConfig, builtFaces, fallbackCss, null),
        );
      } else if (wantsInline) {
        if (!dirState.hasHtml) {
          recordDeferredExternalFaces(builtFaces, fallbackCss);
          if (isLastOutput) {
            flushDeferredExternal();
          }
        }
        const capturedEmitted = emittedForSnapshot;
        recordOutputSnapshot(() =>
          buildProdFontSnapshot(activeConfig, builtFaces, fallbackCss, capturedEmitted),
        );
      } else {
        if (options.inlineCss === true) {
          if (virtualForcesExternalCss) {
            ctx.warn(
              '[glyfo] inlineCss is enabled, but virtual CSS modules require an external stylesheet. Emitting an external font stylesheet instead.',
            );
          } else if (options.injectHtml === false) {
            ctx.warn(
              '[glyfo] inlineCss is enabled, but injectHtml is false. Emitting an external font stylesheet instead.',
            );
          }
        }

        const emitted = renderExternalFontCss(
          activeConfig,
          builtFaces,
          fallbackCss,
          cssHostPlaceholder,
          assetsDir,
        );
        emittedForSnapshot = emitted;
        recordEmittedCss(emitted.fileName, emitted.source, emitAsStyleCss);

        if (usage.hasSideEffectImport) {
          for (const entryChunk of usage.staticEntryChunks) {
            entryChunk.viteMetadata?.importedCss.add(emitted.fileName);
          }
        }

        const hasCustomRenderBuiltUrl =
          typeof activeConfig.experimental?.renderBuiltUrl === 'function';
        const warnedPreloadMismatch = new Set<string>();

        for (const [htmlFileName, htmlAsset] of injectableHtmlEntries) {
          if (htmlAsset.type !== 'asset') {
            continue;
          }
          const htmlSource = asUtf8(htmlAsset.source);
          const htmlHost = { hostId: htmlFileName, hostType: 'html' as const };
          const stylesheetHref = Url.resolveBuiltAssetUrl(activeConfig, emitted.fileName, htmlHost);

          const preloads: string[] = [];
          for (const fileName of preloadFileNames) {
            const cssUrls = emitted.cssUrlsByFileName.get(fileName);
            if (cssUrls !== undefined && cssUrls.size > 1) {
              if (!warnedPreloadMismatch.has(fileName)) {
                warnedPreloadMismatch.add(fileName);
                ctx.warn(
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
                  ctx.warn(
                    `[glyfo] Skipping preload for "${fileName}": ${reconciled.reason}. Ensure experimental.renderBuiltUrl resolves HTML and CSS font URLs to the same target.`,
                  );
                }
                continue;
              }
            }

            preloads.push(preloadHref);
          }

          const updatedHtml = Html.injectHead(htmlSource, {
            kind: 'stylesheet',
            href: stylesheetHref,
            preloads,
            ...(cspNonce !== undefined ? { cspNonce } : {}),
          });
          delete bundle[htmlFileName];
          ctx.emitFile({
            type: 'asset',
            fileName: htmlFileName,
            source: updatedHtml,
          });
        }

        if (injectableHtmlEntries.length === 0 && isLastOutput && !dirState.hasHtml) {
          warnHtmlLessClientBuild(false);
        }

        const capturedEmitted = emittedForSnapshot;
        recordOutputSnapshot(() =>
          buildProdFontSnapshot(activeConfig, builtFaces, fallbackCss, capturedEmitted),
        );
      }

      if (phase === 'register') {
        markRegisterProcessed();
        return;
      }

      finalizeManifest(ctx, scope, activeConfig, env, outputDir, bundle, dirState, isLastOutput);
      flushBuildReportIfReady(scope, activeConfig, outputDir);
    } catch (err) {
      await disposeScopeExecutor(scope);
      throw err;
    }
  }

  function createRegisterPlugin(): Plugin {
    return {
      name: 'glyfo:register',

      outputOptions(outputOptions) {
        const env = getHookEnvironment(this);
        const activeConfig = env?.config ?? fallbackConfig;
        if (
          activeConfig === undefined ||
          activeConfig.command !== 'build' ||
          isServerEnvironment(activeConfig)
        ) {
          return outputOptions;
        }
        const scope: object = env ?? activeConfig;
        const prevPaths = outputOptions.paths;
        outputOptions.paths = (id: string) => {
          const current = clientSnapshotStateByScope.get(scope);
          if (current !== undefined && id === current.syntheticAbsPath) {
            return current.snapshotFileName;
          }
          if (typeof prevPaths === 'function') {
            return prevPaths(id);
          }
          if (prevPaths !== undefined && prevPaths !== null && Object.hasOwn(prevPaths, id)) {
            return prevPaths[id] as string;
          }
          return id;
        };
        return outputOptions;
      },

      async generateBundle(outputOptions, bundle) {
        const env = getHookEnvironment(this);
        const activeConfig = env?.config ?? fallbackConfig;
        if (
          activeConfig === undefined ||
          activeConfig.command !== 'build' ||
          isServerEnvironment(activeConfig)
        ) {
          return;
        }
        const scope: object = env ?? activeConfig;
        const snapState = clientSnapshotStateByScope.get(scope);
        const typedBundle = bundle as unknown as Record<string, Virtual.BundleEntryLike>;
        const usage = Virtual.analyzeClientBundleVirtualUsage(
          typedBundle,
          snapState?.snapshotFileName ?? null,
        );
        if (!usage.hasAnyVirtualImport) {
          return;
        }
        await processClientBundle(
          this as unknown as BundleHookContext,
          outputOptions,
          typedBundle,
          'register',
          usage,
          snapState,
        );
      },
    };
  }

  return {
    name: 'glyfo',
    enforce: 'post',
    sharedDuringBuild: true,

    configResolved(config) {
      resolveConfiguredFonts();
      BuildReport.resolveReportOption(options.report);
      fallbackConfig = config;
      const envConfig = config as unknown as ConfigWithEnvironments;
      if (config.command !== 'build') {
        const rootKey = path.resolve(config.root);
        const existing = devStateByRoot.get(rootKey);
        const devState =
          existing !== undefined && existing.attachedServerKey === null
            ? existing
            : createDevServerState(null);
        devStateByConfig.set(config, devState);
        devStateByRoot.set(rootKey, devState);
        if (envConfig.environments !== undefined) {
          for (const envEntry of Object.values(envConfig.environments)) {
            devStateByConfig.set(envEntry, devState);
          }
        }
        return;
      }

      const clientBuildConfigs: MutableBuildConfig[] = [];
      if (envConfig.environments !== undefined) {
        for (const envEntry of Object.values(envConfig.environments)) {
          if (
            envEntry.build !== undefined &&
            !isServerEnvironment({
              build: envEntry.build as ResolvedConfig['build'],
              consumer: envEntry.consumer,
            })
          ) {
            clientBuildConfigs.push(envEntry.build);
          }
        }
      }
      if (clientBuildConfigs.length === 0 && !isServerEnvironment(config)) {
        clientBuildConfigs.push(config.build as unknown as MutableBuildConfig);
      }

      for (const buildCfg of clientBuildConfigs) {
        const bundler = buildCfg.rolldownOptions ?? buildCfg.rollupOptions;
        if (bundler === undefined || installedBundlers.has(bundler)) {
          continue;
        }
        installedBundlers.add(bundler);
        const registerPlugin = createRegisterPlugin();
        const prev = bundler.plugins;
        if (prev === undefined || prev === null) {
          bundler.plugins = [registerPlugin];
        } else if (Array.isArray(prev)) {
          bundler.plugins = [...prev, registerPlugin];
        } else {
          bundler.plugins = [prev, registerPlugin];
        }
      }
    },

    buildStart() {
      const env = getHookEnvironment(this);
      const activeConfig = env?.config ?? fallbackConfig;
      if (
        activeConfig === undefined ||
        activeConfig.command !== 'build' ||
        isServerEnvironment(activeConfig)
      ) {
        return;
      }
      const scope: object = env ?? activeConfig;
      clientSnapshotStateByScope.set(scope, createClientSnapshotState(activeConfig));
      const bridge = getOrCreateBridge(activeConfig.root);
      bridge.clientSnapshot = null;
      bridge.clientCompleted = false;
      bridge.pendingSnapshotBuilders.length = 0;
    },

    resolveId: {
      order: 'pre',
      handler(source, _importer, resolveOpts) {
        const env = getHookEnvironment(this);
        const activeConfig = env?.config ?? fallbackConfig;
        const isBuild = activeConfig?.command === 'build';
        const isSsr =
          resolveOpts?.ssr === true ||
          (activeConfig !== undefined && isServerEnvironment(activeConfig));
        const { base, query } = Virtual.splitIdAndQuery(source);

        if (base === Virtual.VIRTUAL_FONTS_CSS_ID || base === Virtual.RESOLVED_DEV_FONTS_CSS_ID) {
          if (Virtual.hasUrlQueryParam(query)) {
            return isBuild
              ? Virtual.RESOLVED_PROD_FONTS_CSS_URL_ID
              : Virtual.RESOLVED_DEV_FONTS_CSS_URL_ID;
          }
          if (!isBuild) {
            return `${Virtual.RESOLVED_DEV_FONTS_CSS_ID}${query}`;
          }
          return isSsr ? Virtual.RESOLVED_SSR_FONTS_NOOP_ID : Virtual.RESOLVED_PROD_FONTS_MARKER_ID;
        }

        if (base === Virtual.VIRTUAL_MANIFEST_ID || base === Virtual.RESOLVED_MANIFEST_ID) {
          return !isBuild && query.length > 0
            ? `${Virtual.RESOLVED_MANIFEST_ID}${query}`
            : Virtual.RESOLVED_MANIFEST_ID;
        }

        if (
          base === Virtual.VIRTUAL_INTERNAL_SNAPSHOT_ID ||
          base === Virtual.RESOLVED_INTERNAL_SNAPSHOT_ID
        ) {
          if (!isBuild) {
            return `${Virtual.RESOLVED_INTERNAL_SNAPSHOT_ID}${query}`;
          }
          if (isSsr) {
            return Virtual.RESOLVED_INTERNAL_SNAPSHOT_ID;
          }
          const scope: object = env ?? (activeConfig as object);
          const snapState = getOrCreateClientSnapshotState(scope, activeConfig as ResolvedConfig);
          return {
            id: snapState.syntheticAbsPath,
            external: 'relative',
            moduleSideEffects: false,
          };
        }

        if (
          base === Virtual.RESOLVED_DEV_FONTS_CSS_URL_ID ||
          base === Virtual.RESOLVED_PROD_FONTS_MARKER_ID ||
          base === Virtual.RESOLVED_PROD_FONTS_CSS_URL_ID ||
          base === Virtual.RESOLVED_SSR_FONTS_NOOP_ID
        ) {
          return source;
        }

        return null;
      },
    },

    load: {
      order: 'pre',
      async handler(id, loadOpts) {
        const env = getHookEnvironment(this);
        const activeConfig = env?.config ?? fallbackConfig;
        const isBuild = activeConfig?.command === 'build';
        const isSsr =
          loadOpts?.ssr === true ||
          (activeConfig !== undefined && isServerEnvironment(activeConfig));
        const base = Virtual.stripQuery(id);

        if (base === Virtual.RESOLVED_DEV_FONTS_CSS_ID) {
          if (activeConfig === undefined) {
            return '';
          }
          const devState = getOrCreateDevStateForConfig(activeConfig);
          return (await createDevFontSnapshot(activeConfig, devState)).css;
        }

        if (base === Virtual.RESOLVED_DEV_FONTS_CSS_URL_ID) {
          if (activeConfig === undefined) {
            return Virtual.renderDevCssUrlModuleCode(null);
          }
          const devState = getOrCreateDevStateForConfig(activeConfig);
          return Virtual.renderDevCssUrlModuleCode(
            (await createDevFontSnapshot(activeConfig, devState)).snapshot.cssHref,
          );
        }

        if (base === Virtual.RESOLVED_PROD_FONTS_MARKER_ID) {
          return { code: '', moduleSideEffects: 'no-treeshake' };
        }

        if (base === Virtual.RESOLVED_SSR_FONTS_NOOP_ID) {
          return 'export {};\n';
        }

        if (base === Virtual.RESOLVED_PROD_FONTS_CSS_URL_ID) {
          return Virtual.renderProdCssUrlModuleCode();
        }

        if (base === Virtual.RESOLVED_MANIFEST_ID) {
          return Virtual.renderManifestModuleCode(isBuild ? 'prod' : 'dev');
        }

        if (base === Virtual.RESOLVED_INTERNAL_SNAPSHOT_ID) {
          if (!isBuild) {
            if (activeConfig === undefined) {
              return Virtual.renderSnapshotModuleCode({
                version: 1,
                mode: 'dev',
                cssHref: null,
                fonts: [],
                variables: {},
              });
            }
            const devState = getOrCreateDevStateForConfig(activeConfig);
            return Virtual.renderSnapshotModuleCode(
              (await createDevFontSnapshot(activeConfig, devState)).snapshot,
            );
          }
          if (isSsr) {
            const bridge =
              activeConfig !== undefined ? getOrCreateBridge(activeConfig.root) : undefined;
            if (bridge?.clientCompleted === true) {
              const resolved = resolveBridgeSnapshot(bridge);
              if (resolved !== null) {
                return Virtual.renderSnapshotModuleCode(resolved);
              }
            }
            if (resolveConfiguredFonts().faces.length === 0) {
              return Virtual.renderSnapshotModuleCode(createEmptyProdSnapshot());
            }
            throw new Error(
              '[glyfo] Cannot load virtual font metadata in an SSR build before the client build has completed. Ensure the client environment builds before SSR (the default in Vite buildApp, TanStack Start, React Router v7, and SolidStart).',
            );
          }
        }

        return null;
      },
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
      if (scope !== undefined) {
        buildStateByScope.delete(scope);
        pendingByScope.delete(scope);
        reportStateByScope.delete(scope);
      }
      await disposeScopeExecutor(scope);
    },

    async closeBundle() {
      const env = getHookEnvironment(this);
      const activeConfig = env?.config ?? fallbackConfig;
      const scope: object | undefined = env ?? activeConfig;
      if (scope !== undefined) {
        buildStateByScope.delete(scope);
        pendingByScope.delete(scope);
        reportStateByScope.delete(scope);
      }
      await disposeScopeExecutor(scope);
    },

    configureServer(server) {
      const rootKey = path.resolve(server.config.root);
      const prevRootState = devStateByRoot.get(rootKey);
      const serverDevState = getDevServerState(server);
      const replacedPreExistingState =
        prevRootState !== undefined && prevRootState !== serverDevState;

      const envs = (server as unknown as DevServerWithEnvironments).environments;
      if (envs !== undefined) {
        for (const envEntry of Object.values(envs)) {
          if (envEntry.config !== undefined) {
            devStateByConfig.set(envEntry.config, serverDevState);
          }
        }
      }
      if (replacedPreExistingState) {
        invalidateDevVirtualModules(server);
      }

      const serverFontMap = new Map<string, DevFontEntry>();
      const watchedAliasesToCacheKeys = new Map<string, Set<string>>();
      const existedAtStartup = new Set<string>();
      const addedWatchPaths = new Set<string>();

      for (const spec of resolveConfiguredFonts().faces) {
        const absPath = path.resolve(server.config.root, spec.src);
        const ext = path.extname(absPath).toLowerCase();
        const token = devTokenForPath(absPath);
        const { contentType } = Css.fontFormat(absPath);
        serverFontMap.set(`${token}${ext}`, { absPath, contentType });

        if (existsSync(absPath)) {
          existedAtStartup.add(absPath);
        }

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

      if (watchedAliasesToCacheKeys.size > 0) {
        const invalidateDevFont = (
          event: 'change' | 'unlink' | 'add',
          changedPath: string,
        ): void => {
          const resolved = path.resolve(changedPath);
          const real = tryRealpath(resolved);
          const devState = getDevServerState(server);
          const matchedKeys = new Set<string>();
          for (const candidate of real !== null && real !== resolved
            ? [resolved, real]
            : [resolved]) {
            const keys = watchedAliasesToCacheKeys.get(candidate);
            if (keys !== undefined) {
              for (const cacheKey of keys) {
                matchedKeys.add(cacheKey);
              }
            }
          }
          let matched = false;
          for (const cacheKey of matchedKeys) {
            if (event === 'add' && existedAtStartup.delete(cacheKey)) {
              continue;
            }
            existedAtStartup.delete(cacheKey);
            matched = true;
            devState.measurementCache.delete(cacheKey);
          }
          if (matched) {
            devState.revision += 1;
            devState.cachedSnapshotKey = null;
            devState.cachedSnapshotPromise = null;
            invalidateDevVirtualModules(server);
          }
        };
        server.watcher.on('change', (changedPath: string) =>
          invalidateDevFont('change', changedPath),
        );
        server.watcher.on('unlink', (changedPath: string) =>
          invalidateDevFont('unlink', changedPath),
        );
        server.watcher.on('add', (changedPath: string) => invalidateDevFont('add', changedPath));
      }

      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? '';
        const reqPath = rawUrl.split('?')[0] ?? '';
        const devBase = Url.normalizeDevBase(server.config.base);
        const baseCssMarker = `${devBase}${Virtual.DEV_CSS_PATH}`;
        const rootCssMarker = `/${Virtual.DEV_CSS_PATH}`;

        if (reqPath === baseCssMarker || reqPath === rootCssMarker) {
          createDevFontSnapshot(server.config, getDevServerState(server)).then(
            ({ css }) => {
              const bytes = Buffer.from(css, 'utf8');
              res.statusCode = 200;
              res.setHeader('Content-Type', 'text/css; charset=utf-8');
              res.setHeader('Content-Length', String(bytes.byteLength));
              res.setHeader('Cache-Control', 'no-store');
              res.end(bytes);
            },
            (err: unknown) => {
              next(err);
            },
          );
          return;
        }

        const baseMarker = `${devBase}${Virtual.DEV_FONT_PREFIX}`;
        const rootMarker = `/${Virtual.DEV_FONT_PREFIX}`;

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
        if (options.injectHtml === false) {
          return;
        }
        if (ctx.server === undefined || resolveConfiguredFonts().faces.length === 0) {
          return;
        }
        if (options.injectHtml !== true && devHtmlImportsVirtualCss(ctx.server, html)) {
          return;
        }

        const { css } = await createDevFontSnapshot(
          ctx.server.config,
          getDevServerState(ctx.server),
        );
        if (css.length === 0) {
          return;
        }

        return Html.injectHead(html, {
          kind: 'style',
          css,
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
        if (isServerEnvironment(activeConfig)) {
          return;
        }

        const scope: object = env ?? activeConfig;
        const typedBundle = bundle as unknown as Record<string, Virtual.BundleEntryLike>;
        const ctx = this as unknown as BundleHookContext;
        const snapState = clientSnapshotStateByScope.get(scope);
        const usage = Virtual.analyzeClientBundleVirtualUsage(
          typedBundle,
          snapState?.snapshotFileName ?? null,
        );
        const outputDir = resolveOutputDir(activeConfig, outputOptions);
        const earlyCount = snapState?.earlyProcessedCountByOutputDir.get(outputDir) ?? 0;

        if (snapState !== undefined && earlyCount > 0 && usage.hasAnyVirtualImport) {
          if (earlyCount <= 1) {
            snapState.earlyProcessedCountByOutputDir.delete(outputDir);
          } else {
            snapState.earlyProcessedCountByOutputDir.set(outputDir, earlyCount - 1);
          }
          try {
            const dirState = buildStateByScope.get(scope)?.get(outputDir);
            if (dirState !== undefined) {
              const isLastOutput = dirState.completedOutputs >= dirState.expectedOutputs;
              finalizeManifest(
                ctx,
                scope,
                activeConfig,
                env,
                outputDir,
                typedBundle,
                dirState,
                isLastOutput,
              );
              flushBuildReportIfReady(scope, activeConfig, outputDir);
            }
          } catch (err) {
            await disposeScopeExecutor(scope);
            throw err;
          }
          return;
        }

        await processClientBundle(ctx, outputOptions, typedBundle, 'post', usage, snapState);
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

  export type ReportOptions = BuildReport.ReportOption;

  export type FontDisplay = 'auto' | 'block' | 'swap' | 'fallback' | 'optional';

  export interface FontFaceOptions {
    readonly weight?: string | number;
    readonly style?: string;
    readonly display?: FontDisplay;
    readonly unicodeRange?: UnicodeRange.Input;
    readonly preserveAllFeatures?: boolean;
    readonly extraFeatures?: readonly string[];
    readonly preload?: boolean;
    readonly tags?: readonly string[];
    readonly split?: SplitOptions;
    readonly fallback?: FallbackOptions;
  }

  export interface FontFace extends FontFaceOptions {
    readonly family: string;
    readonly src: string;
    readonly faces?: never;
  }

  export interface FontFamilyFace extends FontFaceOptions {
    readonly src: string;
    readonly family?: never;
    readonly faces?: never;
  }

  export interface FontFamily extends FontFaceOptions {
    readonly family: string;
    readonly faces: readonly FontFamilyFace[];
    readonly src?: never;
  }

  export type FontEntry = FontFace | FontFamily;

  export interface Options {
    readonly fonts: readonly FontEntry[];
    readonly extraChars?: string;
    readonly unicodeRanges?: UnicodeRange.Input;
    readonly preserveAllFeatures?: boolean;
    readonly extraFeatures?: readonly string[];
    readonly preload?: boolean;
    readonly inlineCss?: boolean;
    readonly injectHtml?: boolean;
    readonly cache?: boolean | Font.CacheOptions;
    readonly manifest?: boolean;
    readonly split?: SplitOptions;
    readonly fallback?: FallbackOptions;
    readonly report?: ReportOptions;
  }
}
