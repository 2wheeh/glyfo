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

const VALID_FONT_DISPLAY = new Set(['auto', 'block', 'swap', 'fallback', 'optional']);
const UNSAFE_CSS_DESCRIPTOR_RE = /[;{}<>"'\\\0]|\/\*|\*\//;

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

export function fontFormat(filePath: string): {
  readonly contentType: string;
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
