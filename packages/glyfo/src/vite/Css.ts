import path from 'node:path';

import type * as UnicodeRange from '../core/UnicodeRange.ts';
import * as Virtual from './Virtual.ts';

export type Format = 'woff2' | 'truetype' | 'opentype';

export interface Descriptors {
  readonly family: string;
  readonly weight?: string | number;
  readonly style?: string;
  readonly display?: string;
}

export interface FontFace extends Descriptors {
  readonly url: string;
  readonly format: Format;
  readonly unicodeRange?: string;
}

export interface FallbackFontFace {
  readonly family: string;
  readonly localNames: readonly string[];
  readonly weight?: string | number;
  readonly style?: string;
  readonly unicodeRange?: string;
  readonly sizeAdjust: number;
  readonly ascentOverride: number;
  readonly descentOverride: number;
  readonly lineGapOverride: number;
}

export interface CustomPropertyStack {
  readonly variable: `--${string}`;
  readonly families: readonly string[];
}

export interface OrderableFontFaceEntry {
  readonly faceIndex: number;
  readonly family: string;
  readonly weight?: string | number;
  readonly style?: string;
  readonly role: 'single' | 'critical' | 'lazy';
  readonly unicodeRange?: string;
}

const VALID_FONT_DISPLAY = new Set(['auto', 'block', 'swap', 'fallback', 'optional']);
const UNSAFE_CSS_DESCRIPTOR_RE = /[;{}<>"'\\\0]|\/\*|\*\//;
const SAFE_CUSTOM_PROPERTY_RE = /^--[\p{L}\p{M}\p{N}_-]+$/u;

function hasBalancedDelimiters(value: string): boolean {
  const stack: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charAt(i);
    if (ch === '(') {
      stack.push(')');
    } else if (ch === '[') {
      stack.push(']');
    } else if (ch === ')' || ch === ']') {
      if (stack.pop() !== ch) {
        return false;
      }
    }
  }
  return stack.length === 0;
}

function isSafeDescriptorValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !UNSAFE_CSS_DESCRIPTOR_RE.test(value) &&
    hasBalancedDelimiters(value)
  );
}

export function validateDescriptors(input: Descriptors): void {
  if (input.weight !== undefined) {
    if (typeof input.weight === 'number') {
      if (!Number.isFinite(input.weight)) {
        throw new Error(
          `[glyfo] Invalid font-weight descriptor for "${input.family}": expected a finite number.`,
        );
      }
    } else if (!isSafeDescriptorValue(input.weight)) {
      throw new Error(
        `[glyfo] Invalid font-weight descriptor for "${input.family}": "${String(input.weight)}".`,
      );
    }
  }

  if (input.style !== undefined && !isSafeDescriptorValue(input.style)) {
    throw new Error(
      `[glyfo] Invalid font-style descriptor for "${input.family}": "${String(input.style)}".`,
    );
  }

  if (
    input.display !== undefined &&
    (typeof input.display !== 'string' || !VALID_FONT_DISPLAY.has(input.display))
  ) {
    throw new Error(
      `[glyfo] Invalid font-display descriptor for "${input.family}": "${String(input.display)}".`,
    );
  }
}

export function validateCustomPropertyName(
  value: unknown,
  family?: string,
): asserts value is `--${string}` {
  const ctx = family !== undefined ? ` for "${family}"` : '';
  if (typeof value !== 'string' || !SAFE_CUSTOM_PROPERTY_RE.test(value)) {
    throw new Error(
      `[glyfo] Invalid CSS custom property name${ctx}: "${String(value)}". Expected a valid CSS identifier starting with "--".`,
    );
  }
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`[glyfo] Invalid CSS percentage override value: ${value}.`);
  }
  const fixed = value.toFixed(4);
  const trimmed = fixed.replace(/\.?0+$/, '');
  return `${trimmed.length === 0 ? '0' : trimmed}%`;
}

export function escape(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\a ')
    .replaceAll('\r', '\\d ')
    .replaceAll('\f', '\\c ')
    .replaceAll('\0', '\\fffd ')
    .replaceAll('<', '\\3c ')
    .replaceAll('>', '\\3e ');
}

export function unicodeRange(range: UnicodeRange.Input): string {
  return typeof range === 'string' ? range : range.join(', ');
}

export function fontFace(input: FontFace): string {
  validateDescriptors(input);
  const lines = [
    '@font-face {',
    `  font-family: "${escape(input.family)}";`,
    `  src: url("${escape(input.url)}") format("${input.format}");`,
    `  font-weight: ${input.weight ?? '400'};`,
    `  font-style: ${input.style ?? 'normal'};`,
    `  font-display: ${input.display ?? 'swap'};`,
  ];
  const trimmedRange = input.unicodeRange?.trim();
  if (trimmedRange !== undefined && trimmedRange.length > 0) {
    lines.push(`  unicode-range: ${trimmedRange};`);
  }
  lines.push('}');
  return lines.join('\n');
}

export function fallbackFontFace(input: FallbackFontFace): string {
  validateDescriptors({
    family: input.family,
    ...(input.weight !== undefined ? { weight: input.weight } : {}),
    ...(input.style !== undefined ? { style: input.style } : {}),
  });
  if (input.localNames.length === 0) {
    throw new Error(
      `[glyfo] Fallback @font-face "${input.family}" requires at least one local() font name.`,
    );
  }
  const localSrc = input.localNames.map((name) => `local("${escape(name)}")`).join(', ');
  const lines = [
    '@font-face {',
    `  font-family: "${escape(input.family)}";`,
    `  src: ${localSrc};`,
    `  font-weight: ${input.weight ?? '400'};`,
    `  font-style: ${input.style ?? 'normal'};`,
  ];
  const trimmedRange = input.unicodeRange?.trim();
  if (trimmedRange !== undefined && trimmedRange.length > 0) {
    lines.push(`  unicode-range: ${trimmedRange};`);
  }
  lines.push(
    `  size-adjust: ${formatPercent(input.sizeAdjust)};`,
    `  ascent-override: ${formatPercent(input.ascentOverride)};`,
    `  descent-override: ${formatPercent(input.descentOverride)};`,
    `  line-gap-override: ${formatPercent(input.lineGapOverride)};`,
    '}',
  );
  return lines.join('\n');
}

export function rootCustomProperties(entries: readonly CustomPropertyStack[]): string {
  if (entries.length === 0) {
    return '';
  }
  const lines = [':root {'];
  for (const entry of entries) {
    validateCustomPropertyName(entry.variable);
    const stack = entry.families.map((fam) => `"${escape(fam)}"`).join(', ');
    lines.push(`  ${entry.variable}: ${stack};`);
  }
  lines.push('}');
  return lines.join('\n');
}

export function minify(css: string): string {
  let out = '';
  let inQuote: '"' | "'" | null = null;
  let pendingSpace = false;

  for (let i = 0; i < css.length; i += 1) {
    const ch = css.charAt(i);

    if (inQuote !== null) {
      out += ch;
      if (ch === '\\' && i + 1 < css.length) {
        i += 1;
        out += css.charAt(i);
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (pendingSpace) {
        out += ' ';
        pendingSpace = false;
      }
      inQuote = ch;
      out += ch;
      continue;
    }

    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === '\f') {
      if (out.length > 0) {
        const last = out.charAt(out.length - 1);
        if (last !== '{' && last !== '}' && last !== ':' && last !== ';' && last !== ',') {
          pendingSpace = true;
        }
      }
      continue;
    }

    if (ch === '{' || ch === '}' || ch === ':' || ch === ';' || ch === ',') {
      pendingSpace = false;
      if (ch === '}' && out.endsWith(';')) {
        out = out.slice(0, -1);
      }
      out += ch;
      continue;
    }

    if (pendingSpace) {
      out += ' ';
      pendingSpace = false;
    }
    out += ch;
  }

  return out;
}

export type MimeType = 'font/woff2' | 'font/ttf' | 'font/otf';

const CSS_WS_TRIM_RE = /^[ \t\n\r\f]+|[ \t\n\r\f]+$/g;
const CSS_WS_RUN_RE = /[ \t\n\r\f]+/g;

function isAsciiOnly(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) {
      return false;
    }
  }
  return true;
}

function parseSafeCssStyle(value: string | undefined): 'normal' | 'italic' | null {
  if (value === undefined) {
    return 'normal';
  }
  if (!isAsciiOnly(value)) {
    return null;
  }
  const normalized = Virtual.toAsciiLower(value.replace(CSS_WS_TRIM_RE, ''));
  if (normalized === 'normal' || normalized === 'italic') {
    return normalized;
  }
  return null;
}

function stylesOverlap(a: string | undefined, b: string | undefined): boolean {
  const sa = parseSafeCssStyle(a);
  const sb = parseSafeCssStyle(b);
  if (sa === null || sb === null) {
    return true;
  }
  return sa === sb;
}

function parseSafeIntegerWeightRange(
  value: string | number | undefined,
): readonly [number, number] | null {
  if (value === undefined) {
    return [400, 400];
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1 && value <= 1000 ? [value, value] : null;
  }
  if (!isAsciiOnly(value)) {
    return null;
  }
  const normalized = Virtual.toAsciiLower(
    value.replace(CSS_WS_TRIM_RE, '').replace(CSS_WS_RUN_RE, ' '),
  );
  if (normalized === 'normal') {
    return [400, 400];
  }
  if (normalized === 'bold') {
    return [700, 700];
  }
  const parts = normalized.split(' ');
  if (parts.length === 1) {
    const token = parts[0] as string;
    if (!/^\d+$/.test(token)) {
      return null;
    }
    const num = Number(token);
    return Number.isInteger(num) && num >= 1 && num <= 1000 ? [num, num] : null;
  }
  if (parts.length === 2) {
    const minToken = parts[0] as string;
    const maxToken = parts[1] as string;
    if (!/^\d+$/.test(minToken) || !/^\d+$/.test(maxToken)) {
      return null;
    }
    const min = Number(minToken);
    const max = Number(maxToken);
    if (Number.isInteger(min) && Number.isInteger(max) && min >= 1 && max <= 1000 && min <= max) {
      return [min, max];
    }
  }
  return null;
}

function weightsOverlap(a: string | number | undefined, b: string | number | undefined): boolean {
  const ra = parseSafeIntegerWeightRange(a);
  const rb = parseSafeIntegerWeightRange(b);
  if (ra === null || rb === null) {
    return true;
  }
  return ra[0] <= rb[1] && rb[0] <= ra[1];
}

function familiesMayMatch(a: string, b: string): boolean {
  if (a === b) {
    return true;
  }
  // Full Unicode case folding (CSS Fonts §5.1) can equate distinct non-ASCII strings (e.g. ẞς/ßσ)
  // and ASCII-to-non-ASCII pairs (e.g. STRASSE/Straße, K/K). Only treat distinct family names as
  // provably disjoint when both are pure ASCII and differ under ASCII lowercasing.
  if (isAsciiOnly(a) && isAsciiOnly(b)) {
    return Virtual.toAsciiLower(a) === Virtual.toAsciiLower(b);
  }
  return true;
}

function facesCompete(
  a: Pick<OrderableFontFaceEntry, 'family' | 'weight' | 'style'>,
  b: Pick<OrderableFontFaceEntry, 'family' | 'weight' | 'style'>,
): boolean {
  if (!familiesMayMatch(a.family, b.family)) {
    return false;
  }
  return stylesOverlap(a.style, b.style) && weightsOverlap(a.weight, b.weight);
}

interface FaceRun<T extends OrderableFontFaceEntry> {
  readonly faceIndex: number;
  readonly isSplit: boolean;
  readonly head: T;
  readonly items: T[];
  readonly ranges: Set<string>;
}

type OrderSlot<T extends OrderableFontFaceEntry> =
  | { readonly kind: 'single'; readonly run: FaceRun<T> }
  | {
      readonly kind: 'cohort';
      readonly runs: FaceRun<T>[];
      readonly ranges: Set<string>;
    };

function appendInterleavedCohortRuns<T extends OrderableFontFaceEntry>(
  runs: readonly FaceRun<T>[],
  out: T[],
): void {
  if (runs.length === 0) {
    return;
  }
  if (runs.length === 1) {
    for (const item of (runs[0] as FaceRun<T>).items) {
      out.push(item);
    }
    return;
  }

  const lastPosByRun: Map<string, number>[] = runs.map((run) => {
    const map = new Map<string, number>();
    for (let i = 0; i < run.items.length; i += 1) {
      const range = run.items[i]?.unicodeRange ?? '';
      if (range.length > 0) {
        map.set(range, i);
      }
    }
    return map;
  });

  const cursors = runs.map(() => 0);
  const targetLength = out.length + runs.reduce((sum, run) => sum + run.items.length, 0);

  while (out.length < targetLength) {
    let chosenRunIdx = -1;
    let firstUnexhaustedIdx = -1;

    for (let r = 0; r < runs.length; r += 1) {
      const run = runs[r] as FaceRun<T>;
      const cursor = cursors[r] as number;
      if (cursor >= run.items.length) {
        continue;
      }
      if (firstUnexhaustedIdx === -1) {
        firstUnexhaustedIdx = r;
      }
      const headKey = run.items[cursor]?.unicodeRange ?? '';
      if (headKey.length === 0) {
        chosenRunIdx = r;
        break;
      }
      let blocked = false;
      for (let otherIdx = 0; otherIdx < runs.length; otherIdx += 1) {
        if (otherIdx === r) {
          continue;
        }
        const other = runs[otherIdx] as FaceRun<T>;
        const otherCursor = cursors[otherIdx] as number;
        if (otherCursor >= other.items.length) {
          continue;
        }
        const otherHead = other.items[otherCursor]?.unicodeRange ?? '';
        if (otherHead === headKey) {
          continue;
        }
        const otherLastPos = lastPosByRun[otherIdx]?.get(headKey);
        if (otherLastPos !== undefined && otherLastPos > otherCursor) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        chosenRunIdx = r;
        break;
      }
    }

    if (chosenRunIdx === -1) {
      chosenRunIdx = firstUnexhaustedIdx;
    }

    const chosenRun = runs[chosenRunIdx] as FaceRun<T>;
    const chosenCursor = cursors[chosenRunIdx] as number;
    const chosenKey = chosenRun.items[chosenCursor]?.unicodeRange ?? '';

    if (chosenKey.length === 0) {
      out.push(chosenRun.items[chosenCursor] as T);
      cursors[chosenRunIdx] = chosenCursor + 1;
      continue;
    }

    for (let r = 0; r < runs.length; r += 1) {
      const run = runs[r] as FaceRun<T>;
      const cursor = cursors[r] as number;
      if (cursor < run.items.length && (run.items[cursor]?.unicodeRange ?? '') === chosenKey) {
        out.push(run.items[cursor] as T);
        cursors[r] = cursor + 1;
      }
    }
  }
}

/**
 * Reorders `@font-face` entries for emission so non-competing split faces (e.g. multiple static
 * weights of a split CJK family) emit matching `unicode-range` blocks adjacent to each other.
 *
 * Grouping identical `unicode-range` descriptors within gzip's 32 KiB sliding window sharply
 * reduces compressed stylesheet size without changing CSS cascade semantics:
 * - Single-subset faces stay untouched in declaration order.
 * - Chunk order within each face (lazy chunks → critical last) is strictly preserved.
 * - Relative order between any faces with the same family and overlapping weight/style is never inverted.
 */
export function orderFontFaceEntries<T extends OrderableFontFaceEntry>(entries: readonly T[]): T[] {
  if (entries.length <= 1) {
    return [...entries];
  }

  const runs: FaceRun<T>[] = [];
  let splitRunCount = 0;

  for (const entry of entries) {
    const isSplit = entry.role !== 'single';
    const prev = runs[runs.length - 1];
    if (prev !== undefined && prev.faceIndex === entry.faceIndex && prev.isSplit === isSplit) {
      prev.items.push(entry);
      if (entry.unicodeRange !== undefined && entry.unicodeRange.length > 0) {
        prev.ranges.add(entry.unicodeRange);
      }
    } else {
      const ranges = new Set<string>();
      if (entry.unicodeRange !== undefined && entry.unicodeRange.length > 0) {
        ranges.add(entry.unicodeRange);
      }
      runs.push({
        faceIndex: entry.faceIndex,
        isSplit,
        head: entry,
        items: [entry],
        ranges,
      });
      if (isSplit) {
        splitRunCount += 1;
      }
    }
  }

  if (splitRunCount <= 1) {
    return [...entries];
  }

  const slots: OrderSlot<T>[] = [];

  for (const run of runs) {
    if (!run.isSplit) {
      slots.push({ kind: 'single', run });
      continue;
    }

    let targetSlot: Extract<OrderSlot<T>, { readonly kind: 'cohort' }> | null = null;
    for (let s = 0; s < slots.length; s += 1) {
      const slot = slots[s] as OrderSlot<T>;
      if (slot.kind !== 'cohort') {
        continue;
      }
      let sharesRange = false;
      for (const range of run.ranges) {
        if (slot.ranges.has(range)) {
          sharesRange = true;
          break;
        }
      }
      if (!sharesRange) {
        continue;
      }

      let blockedByBarrier = false;
      for (let k = s; k < slots.length && !blockedByBarrier; k += 1) {
        const later = slots[k] as OrderSlot<T>;
        if (later.kind === 'single') {
          if (facesCompete(run.head, later.run.head)) {
            blockedByBarrier = true;
          }
        } else {
          for (const existing of later.runs) {
            if (facesCompete(run.head, existing.head)) {
              blockedByBarrier = true;
              break;
            }
          }
        }
      }

      if (!blockedByBarrier) {
        targetSlot = slot;
        break;
      }
    }

    if (targetSlot !== null) {
      targetSlot.runs.push(run);
      for (const range of run.ranges) {
        targetSlot.ranges.add(range);
      }
    } else {
      slots.push({
        kind: 'cohort',
        runs: [run],
        ranges: new Set(run.ranges),
      });
    }
  }

  const ordered: T[] = [];
  for (const slot of slots) {
    if (slot.kind === 'single') {
      for (const item of slot.run.items) {
        ordered.push(item);
      }
    } else {
      appendInterleavedCohortRuns(slot.runs, ordered);
    }
  }
  return ordered;
}

export function fontFormat(filePath: string): {
  readonly contentType: MimeType;
  readonly format: Format;
} {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.woff2') {
    return { contentType: 'font/woff2', format: 'woff2' };
  }
  if (ext === '.otf') {
    return { contentType: 'font/otf', format: 'opentype' };
  }
  return { contentType: 'font/ttf', format: 'truetype' };
}
