import path from 'node:path';

import type * as UnicodeRange from '../core/UnicodeRange.ts';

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
