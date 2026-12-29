import path from 'node:path';

import type * as UnicodeRange from '../core/UnicodeRange.ts';

export type CssFontFormat = 'woff2' | 'truetype' | 'opentype';

export interface FontFaceInput {
  readonly family: string;
  readonly url: string;
  readonly format: CssFontFormat;
  readonly weight?: string | number;
  readonly style?: string;
  readonly display?: string;
  readonly unicodeRange?: string;
}

const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'title', 'textarea']);
const VALID_FONT_DISPLAY = new Set(['auto', 'block', 'swap', 'fallback', 'optional']);
const UNSAFE_CSS_DESCRIPTOR_RE = /[;{}<>"'\\\0]|\/\*|\*\//;
const CLOSING_STYLE_TAG_RE = /<\/style(?=[\s/>]|$)/i;

export interface FontFaceDescriptorsInput {
  readonly family: string;
  readonly weight?: string | number;
  readonly style?: string;
  readonly display?: string;
}

export interface StyleBlockOptions {
  readonly dev?: boolean;
  readonly cspNonce?: string;
}

function hasBalancedCssDelimiters(value: string): boolean {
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

function isSafeCssDescriptorValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !UNSAFE_CSS_DESCRIPTOR_RE.test(value) &&
    hasBalancedCssDelimiters(value)
  );
}

export function validateFontFaceDescriptors(input: FontFaceDescriptorsInput): void {
  if (input.weight !== undefined) {
    if (typeof input.weight === 'number') {
      if (!Number.isFinite(input.weight)) {
        throw new Error(
          `[glyfo] Invalid font-weight descriptor for "${input.family}": expected a finite number.`,
        );
      }
    } else if (!isSafeCssDescriptorValue(input.weight)) {
      throw new Error(
        `[glyfo] Invalid font-weight descriptor for "${input.family}": "${String(input.weight)}".`,
      );
    }
  }

  if (input.style !== undefined && !isSafeCssDescriptorValue(input.style)) {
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

export function escapeCssString(value: string): string {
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

export function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function formatUnicodeRange(range: UnicodeRange.Input): string {
  return typeof range === 'string' ? range : range.join(', ');
}

export function renderFontFace(input: FontFaceInput): string {
  validateFontFaceDescriptors(input);
  const lines = [
    '@font-face {',
    `  font-family: "${escapeCssString(input.family)}";`,
    `  src: url("${escapeCssString(input.url)}") format("${input.format}");`,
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

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < html.length; i += 1) {
    const ch = html.charAt(i);
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return html.length - 1;
}

function findRawTextEnd(html: string, start: number, tagName: string): number {
  const needle = `</${tagName}`;
  const lower = html.toLowerCase();
  let cursor = start;
  for (;;) {
    const idx = lower.indexOf(needle, cursor);
    if (idx === -1) {
      return html.length;
    }
    const after = html.charAt(idx + needle.length);
    if (after === '' || /[\s/>]/.test(after)) {
      return findTagEnd(html, idx + needle.length) + 1;
    }
    cursor = idx + needle.length;
  }
}

function findHeadInsertIndex(html: string): number {
  const n = html.length;
  let i = 0;
  let bodyStart = -1;
  let headOpenEnd = -1;
  let htmlOpenEnd = -1;
  let doctypeEnd = -1;

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      break;
    }

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }

    if (html.startsWith('<![CDATA[', lt)) {
      const end = html.indexOf(']]>', lt + 9);
      i = end === -1 ? n : end + 3;
      continue;
    }

    if (html.startsWith('<?', lt)) {
      const end = html.indexOf('?>', lt + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }

    if (html.startsWith('<!', lt)) {
      const end = html.indexOf('>', lt + 2);
      const next = end === -1 ? n : end + 1;
      if (doctypeEnd === -1 && /^<!doctype\b/i.test(html.slice(lt, next))) {
        doctypeEnd = next;
      }
      i = next;
      continue;
    }

    const isClose = html.charAt(lt + 1) === '/';
    const nameStart = isClose ? lt + 2 : lt + 1;
    let nameEnd = nameStart;
    while (nameEnd < n && /[A-Za-z0-9:-]/.test(html.charAt(nameEnd))) {
      nameEnd += 1;
    }
    if (nameEnd === nameStart) {
      i = lt + 1;
      continue;
    }

    const tagName = html.slice(nameStart, nameEnd).toLowerCase();
    const tagEnd = findTagEnd(html, nameEnd);
    const next = tagEnd + 1;

    if (isClose) {
      if (tagName === 'head') {
        return lt;
      }
      i = next;
      continue;
    }

    if (tagName === 'head' && headOpenEnd === -1) {
      headOpenEnd = next;
    } else if (tagName === 'body' && bodyStart === -1) {
      bodyStart = lt;
    } else if (tagName === 'html' && htmlOpenEnd === -1) {
      htmlOpenEnd = next;
    }

    if (RAW_TEXT_ELEMENTS.has(tagName)) {
      i = findRawTextEnd(html, next, tagName);
      continue;
    }

    i = next;
  }

  if (bodyStart !== -1) {
    return bodyStart;
  }
  if (headOpenEnd !== -1) {
    return headOpenEnd;
  }
  if (htmlOpenEnd !== -1) {
    return htmlOpenEnd;
  }
  if (doctypeEnd !== -1) {
    return doctypeEnd;
  }
  return 0;
}

function formatNonceAttr(cspNonce: string | undefined): string {
  return cspNonce !== undefined && cspNonce.length > 0
    ? ` nonce="${escapeHtmlAttr(cspNonce)}"`
    : '';
}

export function renderPreloadLink(href: string): string {
  return `    <link rel="preload" as="font" type="font/woff2" crossorigin href="${escapeHtmlAttr(href)}">\n`;
}

export function renderStylesheetLink(href: string, cspNonce?: string): string {
  return `    <link rel="stylesheet" crossorigin${formatNonceAttr(cspNonce)} href="${escapeHtmlAttr(href)}">\n`;
}

export function renderStyleBlock(css: string, options: StyleBlockOptions = {}): string {
  if (CLOSING_STYLE_TAG_RE.test(css)) {
    throw new Error('[glyfo] Generated inline CSS contains an unsafe </style> closing sequence.');
  }
  const marker = options.dev === true ? 'data-glyfo-dev' : 'data-glyfo';
  return `    <style ${marker}${formatNonceAttr(options.cspNonce)}>\n${css}</style>\n`;
}

export function injectHeadMarkup(html: string, markup: string): string {
  const pos = findHeadInsertIndex(html);
  return `${html.slice(0, pos)}${markup}${html.slice(pos)}`;
}

export function injectStylesheetLink(html: string, href: string, cspNonce?: string): string {
  return injectHeadMarkup(html, renderStylesheetLink(href, cspNonce));
}

export function injectStyleBlock(
  html: string,
  css: string,
  options: StyleBlockOptions = { dev: true },
): string {
  return injectHeadMarkup(html, renderStyleBlock(css, options));
}

export function fontMimeAndFormat(filePath: string): {
  readonly contentType: string;
  readonly cssFormat: CssFontFormat;
} {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.woff2') {
    return { contentType: 'font/woff2', cssFormat: 'woff2' };
  }
  if (ext === '.otf') {
    return { contentType: 'font/otf', cssFormat: 'opentype' };
  }
  return { contentType: 'font/ttf', cssFormat: 'truetype' };
}
