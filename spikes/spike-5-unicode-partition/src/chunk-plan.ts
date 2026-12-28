import { createHash } from 'node:crypto';
import {
  classifyCodepoint,
  getHangulFrequencyRank,
  type ScriptGroup,
} from './hangul-freq.js';

export type ChunkMode = 'static' | 'dynamic';
export type PartitionStrategy =
  | 'naive-unicode'
  | 'hangul-frequency'
  | 'google-inspired';
export type DynamicPreset = 'fine' | 'balanced' | 'coarse';

export interface SubsetChunk {
  /** Zero-based index in CSS declaration order (cold-to-hot for dynamic). */
  index: number;
  /** Stable identifier within the plan (e.g. `static-0`, `hangul-ksx1001-high-0`). */
  id: string;
  /** Script / tier group or `'static'` / `'unicode-range'`. */
  group: ScriptGroup | 'static' | 'unicode-range';
  /** Strictly ascending, deduplicated Unicode scalar values in this chunk. */
  codepoints: number[];
  /** Canonical CSS `unicode-range` descriptor string. */
  unicodeRange: string;
  /** Truncated SHA-256 hex digest (12 chars) of canonical chunk codepoints. */
  contentHash: string;
  /** Deterministic emitted asset filename. */
  fileName: string;
}

export interface SubsetChunkPlan {
  version: 1;
  mode: ChunkMode;
  strategy: PartitionStrategy | 'static';
  preset?: DynamicPreset;
  totalCodepoints: number;
  chunkCount: number;
  chunks: SubsetChunk[];
  /** Deterministic SHA-256 hex digest (64 chars) covering plan inputs & parameters. */
  cacheKey: string;
}

export interface BaseChunkPlanOptions {
  /** Input Unicode scalar values (duplicates & unsorted order are normalized). */
  codepoints: Iterable<number>;
  /** Output filename prefix (defaults to `'font'`). */
  fontBaseName?: string;
  /** Output font file extension without dot (defaults to `'woff2'`). */
  format?: 'woff2' | 'woff' | 'ttf' | 'otf';
  /** Optional build/encoder fingerprint folded into `cacheKey` (e.g. skera/brotli config). */
  pipelineFingerprint?: string;
}

export interface StaticChunkPlanOptions extends BaseChunkPlanOptions {
  mode: 'static';
}

export interface DynamicChunkPlanOptions extends BaseChunkPlanOptions {
  mode: 'dynamic';
  strategy: PartitionStrategy;
  /** Used by `'naive-unicode'` strategy (defaults to `100`). */
  targetChunkCount?: number;
  /** Used by `'hangul-frequency'` strategy (defaults to `'balanced'`). */
  preset?: DynamicPreset;
  /** Optional per-group max chunk size overrides for `'hangul-frequency'`. */
  chunkSizeOverrides?: Partial<Record<ScriptGroup, number>>;
}

export type ChunkPlanOptions = StaticChunkPlanOptions | DynamicChunkPlanOptions;

export interface RenderFontFaceCssOptions {
  fontFamily: string;
  /** Base URL prefix joined with `chunk.fileName` (e.g. `'/assets/fonts/'`). */
  baseUrl?: string;
  /** Custom URL resolver overriding `baseUrl`. */
  resolveUrl?: (chunk: SubsetChunk) => string;
  fontWeight?: string | number;
  fontStyle?: string;
  fontDisplay?: 'auto' | 'block' | 'swap' | 'fallback' | 'optional';
  sizeAdjust?: string;
  ascentOverride?: string;
  descentOverride?: string;
  lineGapOverride?: string;
  includeComments?: boolean;
}

export interface ChunkPlanValidationResult {
  valid: boolean;
  errors: string[];
  totalChunkCodepoints: number;
  duplicateCodepoints: number[];
  missingCodepoints: number[];
  extraCodepoints: number[];
}

const UNICODE_MAX = 0x10ffff;

const PRESET_CHUNK_SIZES: Record<DynamicPreset, Record<ScriptGroup, number>> = {
  fine: {
    'hangul-ksx1001-high': 100,
    'hangul-ksx1001-mid': 110,
    'hangul-ksx1001-low': 120,
    'hangul-extended': 150,
    hanja: 150,
    'latin-basic': 200,
    'latin-ext': 200,
    'hangul-jamo': 100,
    kana: 200,
    'cjk-punct-fullwidth': 200,
    'symbols-ui': 150,
    'greek-cyrillic': 250,
    'symbols-other': 200,
  },
  balanced: {
    'hangul-ksx1001-high': 250,
    'hangul-ksx1001-mid': 200,
    'hangul-ksx1001-low': 215,
    'hangul-extended': 250,
    hanja: 250,
    'latin-basic': 200,
    'latin-ext': 300,
    'hangul-jamo': 100,
    kana: 250,
    'cjk-punct-fullwidth': 250,
    'symbols-ui': 200,
    'greek-cyrillic': 350,
    'symbols-other': 300,
  },
  coarse: {
    'hangul-ksx1001-high': 500,
    'hangul-ksx1001-mid': 350,
    'hangul-ksx1001-low': 425,
    'hangul-extended': 400,
    hanja: 400,
    'latin-basic': 250,
    'latin-ext': 400,
    'hangul-jamo': 150,
    kana: 300,
    'cjk-punct-fullwidth': 300,
    'symbols-ui': 350,
    'greek-cyrillic': 500,
    'symbols-other': 450,
  },
};

/**
 * Cold-to-hot CSS `@font-face` declaration order (matching CSS Fonts Level 4 /
 * Google Fonts convention: hottest chunks emitted last so they take precedence
 * if any external overlapping ranges are appended).
 */
const GROUP_DECLARATION_ORDER: readonly ScriptGroup[] = [
  'symbols-other',
  'greek-cyrillic',
  'latin-ext',
  'hanja',
  'kana',
  'cjk-punct-fullwidth',
  'symbols-ui',
  'hangul-jamo',
  'hangul-extended',
  'hangul-ksx1001-low',
  'hangul-ksx1001-mid',
  'hangul-ksx1001-high',
  'latin-basic',
];

function assertValidCodepoint(cp: number): void {
  if (
    typeof cp !== 'number' ||
    !Number.isInteger(cp) ||
    cp < 0 ||
    cp > UNICODE_MAX ||
    (cp >= 0xd800 && cp <= 0xdfff)
  ) {
    throw new RangeError(`Invalid Unicode scalar value: ${String(cp)}`);
  }
}

function normalizeCodepoints(codepoints: Iterable<number>): number[] {
  const unique = new Set<number>();
  for (const cp of codepoints) {
    assertValidCodepoint(cp);
    unique.add(cp);
  }
  return Array.from(unique).sort((a, b) => a - b);
}

function formatHex(cp: number): string {
  return cp.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Format an iterable of Unicode scalar values into a canonical CSS `unicode-range`
 * descriptor (sorted, deduplicated, contiguous runs merged, uppercase hex).
 */
export function formatUnicodeRange(codepoints: Iterable<number>): string {
  const sorted = normalizeCodepoints(codepoints);
  if (sorted.length === 0) return '';

  const parts: string[] = [];
  let start = sorted[0];
  let end = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    const cp = sorted[i];
    if (cp === end + 1) {
      end = cp;
    } else {
      parts.push(
        start === end
          ? `U+${formatHex(start)}`
          : `U+${formatHex(start)}-${formatHex(end)}`,
      );
      start = cp;
      end = cp;
    }
  }
  parts.push(
    start === end
      ? `U+${formatHex(start)}`
      : `U+${formatHex(start)}-${formatHex(end)}`,
  );

  return parts.join(', ');
}

/**
 * Parse a CSS `unicode-range` descriptor string into sorted, deduplicated
 * Unicode scalar values. Supports singletons (`U+0041`), ranges (`U+AC00-D7A3`),
 * and wildcard tokens (`U+04??`).
 */
export function parseUnicodeRange(unicodeRange: string): number[] {
  const trimmed = unicodeRange.trim();
  if (!trimmed) return [];

  const result = new Set<number>();
  for (const rawToken of trimmed.split(',')) {
    const token = rawToken.trim();
    if (!token) continue;
    if (!/^U\+/i.test(token)) {
      throw new RangeError(`Invalid unicode-range token: "${token}"`);
    }
    const body = token.slice(2);
    let start: number;
    let end: number;

    if (body.includes('?')) {
      if (!/^[0-9a-fA-F]+\?+$/.test(body)) {
        throw new RangeError(`Invalid wildcard unicode-range token: "${token}"`);
      }
      start = Number.parseInt(body.replace(/\?/g, '0'), 16);
      end = Number.parseInt(body.replace(/\?/g, 'F'), 16);
    } else if (body.includes('-')) {
      const [lo, hi, ...rest] = body.split('-');
      if (
        rest.length > 0 ||
        !/^[0-9a-fA-F]+$/.test(lo) ||
        !/^[0-9a-fA-F]+$/.test(hi)
      ) {
        throw new RangeError(`Invalid range unicode-range token: "${token}"`);
      }
      start = Number.parseInt(lo, 16);
      end = Number.parseInt(hi, 16);
      if (start > end) {
        throw new RangeError(`Reversed unicode-range token: "${token}"`);
      }
    } else {
      if (!/^[0-9a-fA-F]+$/.test(body)) {
        throw new RangeError(`Invalid singleton unicode-range token: "${token}"`);
      }
      start = Number.parseInt(body, 16);
      end = start;
    }

    const clampedEnd = Math.min(end, UNICODE_MAX);
    for (let cp = start; cp <= clampedEnd; cp++) {
      if (cp < 0xd800 || cp > 0xdfff) {
        result.add(cp);
      }
    }
  }

  return Array.from(result).sort((a, b) => a - b);
}

function splitBalanced(items: number[], maxChunkSize: number): number[][] {
  if (items.length === 0) return [];
  const chunkCount = Math.ceil(items.length / maxChunkSize);
  return splitEvenly(items, chunkCount);
}

function splitEvenly(items: number[], chunkCount: number): number[][] {
  if (items.length === 0) return [];
  const count = Math.min(chunkCount, items.length);
  const chunks: number[][] = [];
  for (let i = 0; i < count; i++) {
    const start = Math.floor((i * items.length) / count);
    const end = Math.floor(((i + 1) * items.length) / count);
    if (end > start) {
      chunks.push(items.slice(start, end));
    }
  }
  return chunks;
}

function hashCodepoints(codepoints: readonly number[]): string {
  const hash = createHash('sha256');
  hash.update(codepoints.join(','));
  return hash.digest('hex').slice(0, 12);
}

function computePlanCacheKey(
  payload: Record<string, unknown>,
  chunks: readonly SubsetChunk[],
): string {
  const hash = createHash('sha256');
  hash.update(
    JSON.stringify({
      version: 1,
      ...payload,
      chunks: chunks.map((c) => ({
        id: c.id,
        group: c.group,
        contentHash: c.contentHash,
      })),
    }),
  );
  return hash.digest('hex');
}

function finalizeChunk(
  index: number,
  id: string,
  group: SubsetChunk['group'],
  rawCodepoints: number[],
  fontBaseName: string,
  format: string,
): SubsetChunk {
  const codepoints = rawCodepoints.slice().sort((a, b) => a - b);
  const contentHash = hashCodepoints(codepoints);
  return {
    index,
    id,
    group,
    codepoints,
    unicodeRange: formatUnicodeRange(codepoints),
    contentHash,
    fileName: `${fontBaseName}.${id}.${contentHash}.${format}`,
  };
}

interface RawChunk {
  id: string;
  group: SubsetChunk['group'];
  codepoints: number[];
}

function buildGroupBuckets(sortedCodepoints: readonly number[]): Map<ScriptGroup, number[]> {
  const buckets = new Map<ScriptGroup, number[]>();
  for (const cp of sortedCodepoints) {
    const group = classifyCodepoint(cp);
    let list = buckets.get(group);
    if (!list) {
      list = [];
      buckets.set(group, list);
    }
    list.push(cp);
  }
  return buckets;
}

function sortByHangulRank(cps: number[]): number[] {
  return cps.slice().sort((a, b) => {
    const ra = getHangulFrequencyRank(a) ?? Number.MAX_SAFE_INTEGER;
    const rb = getHangulFrequencyRank(b) ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return a - b;
  });
}

function partitionHangulFrequency(
  sortedCodepoints: readonly number[],
  preset: DynamicPreset,
  overrides?: Partial<Record<ScriptGroup, number>>,
): RawChunk[] {
  const sizes: Record<ScriptGroup, number> = { ...PRESET_CHUNK_SIZES[preset] };
  if (overrides) {
    for (const [key, val] of Object.entries(overrides) as Array<
      [ScriptGroup, number | undefined]
    >) {
      if (val !== undefined) {
        if (!Number.isInteger(val) || val < 1) {
          throw new RangeError(
            `chunkSizeOverrides.${key} must be a positive integer, got ${String(val)}`,
          );
        }
        sizes[key] = val;
      }
    }
  }

  const buckets = buildGroupBuckets(sortedCodepoints);
  const rawChunks: RawChunk[] = [];

  for (const group of GROUP_DECLARATION_ORDER) {
    const items = buckets.get(group);
    if (!items || items.length === 0) continue;

    const ordered =
      group === 'hangul-ksx1001-high' ||
      group === 'hangul-ksx1001-mid' ||
      group === 'hangul-ksx1001-low'
        ? sortByHangulRank(items)
        : items;

    const slices = splitBalanced(ordered, sizes[group]);
    // Emit hottest slices last within each frequency tier so CSS reverse-order
    // declaration places highest-frequency syllables closest to the bottom.
    const isFreqTier =
      group === 'hangul-ksx1001-high' ||
      group === 'hangul-ksx1001-mid' ||
      group === 'hangul-ksx1001-low';
    const emitted = isFreqTier ? slices.slice().reverse() : slices;

    for (let i = 0; i < emitted.length; i++) {
      rawChunks.push({
        id: `${group}-${i}`,
        group,
        codepoints: emitted[i],
      });
    }
  }

  return rawChunks;
}

/**
 * Google Fonts-inspired progressive hot-to-cold tiering:
 * - Isolated `latin-basic` (1 chunk)
 * - Top 150 hottest KS X 1001 syllables -> 1 hot chunk
 * - Ranks 150..499 (350 syllables) -> 3 chunks (~117 each)
 * - Ranks 500..1499 (1,000 syllables) -> 8 chunks (125 each)
 * - Ranks 1500..2349 (850 syllables) -> 6 chunks (~142 each)
 * - Extended Hangul -> chunks of ~180
 * - Other scripts isolated by block
 */
function partitionGoogleInspired(sortedCodepoints: readonly number[]): RawChunk[] {
  const buckets = buildGroupBuckets(sortedCodepoints);
  const rawChunks: RawChunk[] = [];

  const nonHangulSizes: Record<Exclude<ScriptGroup,
    | 'hangul-ksx1001-high'
    | 'hangul-ksx1001-mid'
    | 'hangul-ksx1001-low'
    | 'hangul-extended'
  >, number> = {
    'symbols-other': 220,
    'greek-cyrillic': 300,
    'latin-ext': 250,
    hanja: 200,
    kana: 200,
    'cjk-punct-fullwidth': 200,
    'symbols-ui': 180,
    'hangul-jamo': 100,
    'latin-basic': 250,
  };

  for (const group of GROUP_DECLARATION_ORDER) {
    const items = buckets.get(group);
    if (!items || items.length === 0) continue;

    if (group === 'hangul-ksx1001-high') {
      const ranked = sortByHangulRank(items);
      const hotTop = ranked.filter((cp) => (getHangulFrequencyRank(cp) ?? 9999) < 150);
      const hotRest = ranked.filter((cp) => {
        const r = getHangulFrequencyRank(cp) ?? 9999;
        return r >= 150 && r < 500;
      });
      const restSlices = splitBalanced(hotRest, 117).reverse();
      const slices = [...restSlices, ...(hotTop.length > 0 ? [hotTop] : [])];
      for (let i = 0; i < slices.length; i++) {
        rawChunks.push({ id: `${group}-${i}`, group, codepoints: slices[i] });
      }
      continue;
    }

    if (group === 'hangul-ksx1001-mid') {
      const ranked = sortByHangulRank(items);
      const slices = splitBalanced(ranked, 125).reverse();
      for (let i = 0; i < slices.length; i++) {
        rawChunks.push({ id: `${group}-${i}`, group, codepoints: slices[i] });
      }
      continue;
    }

    if (group === 'hangul-ksx1001-low') {
      const ranked = sortByHangulRank(items);
      const slices = splitBalanced(ranked, 142).reverse();
      for (let i = 0; i < slices.length; i++) {
        rawChunks.push({ id: `${group}-${i}`, group, codepoints: slices[i] });
      }
      continue;
    }

    if (group === 'hangul-extended') {
      const slices = splitBalanced(items, 180);
      for (let i = 0; i < slices.length; i++) {
        rawChunks.push({ id: `${group}-${i}`, group, codepoints: slices[i] });
      }
      continue;
    }

    const slices = splitBalanced(items, nonHangulSizes[group]);
    for (let i = 0; i < slices.length; i++) {
      rawChunks.push({ id: `${group}-${i}`, group, codepoints: slices[i] });
    }
  }

  return rawChunks;
}

/**
 * Build a unified, deterministic `SubsetChunkPlan` supporting both `static`
 * (1 chunk) and `dynamic` (N `unicode-range` chunks) modes.
 */
export function buildSubsetChunkPlan(options: ChunkPlanOptions): SubsetChunkPlan {
  const fontBaseName = options.fontBaseName ?? 'font';
  const format = options.format ?? 'woff2';
  const pipelineFingerprint = options.pipelineFingerprint ?? 'default';

  const sortedCodepoints = normalizeCodepoints(options.codepoints);

  if (options.mode === 'static') {
    const chunks =
      sortedCodepoints.length === 0
        ? []
        : [finalizeChunk(0, 'static-0', 'static', sortedCodepoints, fontBaseName, format)];
    const cacheKey = computePlanCacheKey(
      {
        mode: 'static',
        strategy: 'static',
        fontBaseName,
        format,
        pipelineFingerprint,
        totalCodepoints: sortedCodepoints.length,
      },
      chunks,
    );
    return {
      version: 1,
      mode: 'static',
      strategy: 'static',
      totalCodepoints: sortedCodepoints.length,
      chunkCount: chunks.length,
      chunks,
      cacheKey,
    };
  }

  let rawChunks: RawChunk[];
  let preset: DynamicPreset | undefined;
  const cacheExtra: Record<string, unknown> = {};

  if (options.strategy === 'naive-unicode') {
    const targetChunkCount = options.targetChunkCount ?? 100;
    if (!Number.isInteger(targetChunkCount) || targetChunkCount < 1) {
      throw new RangeError(
        `targetChunkCount must be a positive integer, got ${String(targetChunkCount)}`,
      );
    }
    cacheExtra.targetChunkCount = targetChunkCount;
    const slices = splitEvenly(sortedCodepoints, targetChunkCount);
    rawChunks = slices.map((cps, i) => ({
      id: `unicode-${i}`,
      group: 'unicode-range',
      codepoints: cps,
    }));
  } else if (options.strategy === 'hangul-frequency') {
    preset = options.preset ?? 'balanced';
    cacheExtra.preset = preset;
    if (options.chunkSizeOverrides) {
      const sortedEntries = Object.entries(options.chunkSizeOverrides).sort(([a], [b]) =>
        a.localeCompare(b),
      );
      cacheExtra.chunkSizeOverrides = Object.fromEntries(sortedEntries);
    }
    rawChunks = partitionHangulFrequency(
      sortedCodepoints,
      preset,
      options.chunkSizeOverrides,
    );
  } else if (options.strategy === 'google-inspired') {
    rawChunks = partitionGoogleInspired(sortedCodepoints);
  } else {
    const exhaustive: never = options.strategy;
    throw new RangeError(`Unsupported partition strategy: ${String(exhaustive)}`);
  }

  const chunks = rawChunks.map((raw, index) =>
    finalizeChunk(index, raw.id, raw.group, raw.codepoints, fontBaseName, format),
  );

  const cacheKey = computePlanCacheKey(
    {
      mode: 'dynamic',
      strategy: options.strategy,
      ...cacheExtra,
      fontBaseName,
      format,
      pipelineFingerprint,
      totalCodepoints: sortedCodepoints.length,
    },
    chunks,
  );

  return {
    version: 1,
    mode: 'dynamic',
    strategy: options.strategy,
    ...(preset !== undefined ? { preset } : {}),
    totalCodepoints: sortedCodepoints.length,
    chunkCount: chunks.length,
    chunks,
    cacheKey,
  };
}

function formatCssUrl(baseUrl: string, fileName: string): string {
  if (!baseUrl) return fileName;
  const trimmed = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${trimmed}${fileName}`;
}

function fontFormatToken(fileName: string): string {
  if (fileName.endsWith('.woff2')) return 'woff2';
  if (fileName.endsWith('.woff')) return 'woff';
  if (fileName.endsWith('.otf')) return 'opentype';
  return 'truetype';
}

/**
 * Render CSS `@font-face` rules for every chunk in a `SubsetChunkPlan`.
 */
export function renderFontFaceCss(
  plan: SubsetChunkPlan,
  options: RenderFontFaceCssOptions,
): string {
  if (plan.chunks.length === 0) return '';

  const baseUrl = options.baseUrl ?? '';
  const resolveUrl =
    options.resolveUrl ?? ((chunk: SubsetChunk) => formatCssUrl(baseUrl, chunk.fileName));
  const fontStyle = options.fontStyle ?? 'normal';
  const fontWeight = options.fontWeight ?? 400;
  const fontDisplay = options.fontDisplay ?? 'swap';
  const escapedFamily = options.fontFamily.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

  const blocks = plan.chunks.map((chunk) => {
    const lines: string[] = [];
    if (options.includeComments) {
      lines.push(
        `/* ${chunk.id} (${chunk.group}, ${chunk.codepoints.length} glyphs) */`,
      );
    }
    lines.push('@font-face {');
    lines.push(`  font-family: '${escapedFamily}';`);
    lines.push(`  font-style: ${fontStyle};`);
    lines.push(`  font-weight: ${fontWeight};`);
    lines.push(`  font-display: ${fontDisplay};`);
    if (options.sizeAdjust) lines.push(`  size-adjust: ${options.sizeAdjust};`);
    if (options.ascentOverride) lines.push(`  ascent-override: ${options.ascentOverride};`);
    if (options.descentOverride) lines.push(`  descent-override: ${options.descentOverride};`);
    if (options.lineGapOverride) lines.push(`  line-gap-override: ${options.lineGapOverride};`);
    const url = resolveUrl(chunk);
    const fmt = fontFormatToken(chunk.fileName);
    lines.push(`  src: url('${url}') format('${fmt}');`);
    lines.push(`  unicode-range: ${chunk.unicodeRange};`);
    lines.push('}');
    return lines.join('\n');
  });

  return `${blocks.join('\n')}\n`;
}

/**
 * Validate structural integrity of a `SubsetChunkPlan`:
 * - no empty chunks, consistent indices, canonical `unicodeRange`
 * - zero duplicate/overlapping codepoints across chunks
 * - exact 100% coverage of `expectedCodepoints` (when provided)
 */
export function validateChunkPlan(
  plan: SubsetChunkPlan,
  expectedCodepoints?: Iterable<number>,
): ChunkPlanValidationResult {
  const errors: string[] = [];
  const seen = new Set<number>();
  const duplicates = new Set<number>();
  let totalChunkCodepoints = 0;

  if (plan.chunkCount !== plan.chunks.length) {
    errors.push(
      `chunkCount mismatch: declared ${plan.chunkCount}, actual ${plan.chunks.length}`,
    );
  }
  if (plan.mode === 'static' && plan.chunks.length > 1) {
    errors.push(`static plan must have at most 1 chunk, got ${plan.chunks.length}`);
  }

  for (let i = 0; i < plan.chunks.length; i++) {
    const chunk = plan.chunks[i];
    if (chunk.index !== i) {
      errors.push(`chunk ${chunk.id} index mismatch: expected ${i}, got ${chunk.index}`);
    }
    if (chunk.codepoints.length === 0) {
      errors.push(`chunk ${chunk.id} is empty`);
    }

    for (let j = 0; j < chunk.codepoints.length; j++) {
      const cp = chunk.codepoints[j];
      try {
        assertValidCodepoint(cp);
      } catch {
        errors.push(`chunk ${chunk.id} contains invalid codepoint ${String(cp)}`);
        continue;
      }
      if (j > 0 && cp <= chunk.codepoints[j - 1]) {
        errors.push(`chunk ${chunk.id} codepoints are not strictly ascending`);
      }
      if (seen.has(cp)) {
        duplicates.add(cp);
      } else {
        seen.add(cp);
      }
      totalChunkCodepoints++;
    }

    try {
      const expectedRange = formatUnicodeRange(chunk.codepoints);
      if (chunk.unicodeRange !== expectedRange) {
        errors.push(`chunk ${chunk.id} unicodeRange does not match codepoints`);
      }
    } catch {
      errors.push(`chunk ${chunk.id} failed unicodeRange validation`);
    }
  }

  if (plan.totalCodepoints !== seen.size) {
    errors.push(
      `totalCodepoints mismatch: declared ${plan.totalCodepoints}, unique in chunks ${seen.size}`,
    );
  }

  const duplicateCodepoints = Array.from(duplicates).sort((a, b) => a - b);
  if (duplicateCodepoints.length > 0) {
    errors.push(
      `found ${duplicateCodepoints.length} duplicate/overlapping codepoints across chunks`,
    );
  }

  const missingCodepoints: number[] = [];
  const extraCodepoints: number[] = [];
  if (expectedCodepoints !== undefined) {
    const expected = new Set(normalizeCodepoints(expectedCodepoints));
    for (const cp of expected) {
      if (!seen.has(cp)) missingCodepoints.push(cp);
    }
    for (const cp of seen) {
      if (!expected.has(cp)) extraCodepoints.push(cp);
    }
    if (missingCodepoints.length > 0) {
      errors.push(`missing ${missingCodepoints.length} expected codepoints`);
    }
    if (extraCodepoints.length > 0) {
      errors.push(`found ${extraCodepoints.length} unexpected extra codepoints`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    totalChunkCodepoints,
    duplicateCodepoints,
    missingCodepoints,
    extraCodepoints,
  };
}
