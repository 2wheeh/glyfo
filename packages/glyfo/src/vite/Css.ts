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
  readonly unicodeRange?: UnicodeRange.Input;
}

export function formatUnicodeRange(range: UnicodeRange.Input): string {
  return typeof range === 'string' ? range : range.join(', ');
}

export function renderFontFace(input: FontFaceInput): string {
  const lines = [
    '@font-face {',
    `  font-family: ${JSON.stringify(input.family)};`,
    `  src: url("${input.url}") format("${input.format}");`,
    `  font-weight: ${input.weight ?? '400'};`,
    `  font-style: ${input.style ?? 'normal'};`,
    `  font-display: ${input.display ?? 'swap'};`,
  ];
  if (input.unicodeRange !== undefined) {
    lines.push(`  unicode-range: ${formatUnicodeRange(input.unicodeRange)};`);
  }
  lines.push('}');
  return lines.join('\n');
}

export function injectStylesheetLink(html: string, href: string): string {
  const linkTag = `    <link rel="stylesheet" crossorigin href="${href}">\n`;
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${linkTag}  </head>`);
  }
  return `${linkTag}${html}`;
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
