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

function findStylesheetInsertIndex(html: string): number {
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

export function injectStylesheetLink(html: string, href: string): string {
  const linkTag = `    <link rel="stylesheet" crossorigin href="${escapeHtmlAttr(href)}">\n`;
  const pos = findStylesheetInsertIndex(html);
  return `${html.slice(0, pos)}${linkTag}${html.slice(pos)}`;
}

export function injectStyleBlock(html: string, css: string): string {
  const styleTag = `    <style data-glyfo-dev>\n${css}</style>\n`;
  const pos = findStylesheetInsertIndex(html);
  return `${html.slice(0, pos)}${styleTag}${html.slice(pos)}`;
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
