import path from 'node:path';

import type { ExtractOptions, ExtractResult, ExtractSource } from './types.ts';

const utf8Decoder = new TextDecoder('utf-8');

const HTML_EXTS = new Set(['.html', '.htm']);
const CSS_EXTS = new Set(['.css']);
const JS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx']);

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'typeof',
  'void',
  'delete',
  'in',
  'instanceof',
  'of',
  'await',
  'yield',
  'new',
  'else',
  'do',
  'export',
  'default',
  'extends',
]);

const HTML_NAMED_ENTITIES: Readonly<Record<string, number>> = {
  nbsp: 0x00a0,
  ndash: 0x2013,
  mdash: 0x2014,
  lsquo: 0x2018,
  rsquo: 0x2019,
  ldquo: 0x201c,
  rdquo: 0x201d,
  hellip: 0x2026,
  copy: 0x00a9,
  reg: 0x00ae,
  trade: 0x2122,
  middot: 0x00b7,
  bull: 0x2022,
  times: 0x00d7,
  divide: 0x00f7,
};

export function isRenderableCodepoint(cp: number): boolean {
  if (!Number.isInteger(cp)) {
    return false;
  }
  if (cp < 0x20 || cp > 0x10ffff) {
    return false;
  }
  if (cp >= 0x7f && cp <= 0x9f) {
    return false;
  }
  if (cp >= 0xd800 && cp <= 0xdfff) {
    return false;
  }
  if (cp === 0xfeff) {
    return false;
  }
  return true;
}

function isSurrogate(cp: number): boolean {
  return cp >= 0xd800 && cp <= 0xdfff;
}

function countPrecedingBackslashes(text: string, index: number): number {
  let count = 0;
  for (let i = index - 1; i >= 0 && text.charAt(i) === '\\'; i -= 1) {
    count += 1;
  }
  return count;
}

function addCodepointsFromString(text: string, target: Set<number>): void {
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && isRenderableCodepoint(cp)) {
      target.add(cp);
    }
  }
}

export function collectExtraChars(
  extraChars: string,
  target: Set<number>,
  warnings: string[],
): void {
  for (let i = 0; i < extraChars.length; i += 1) {
    const cu = extraChars.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const nextCu = i + 1 < extraChars.length ? extraChars.charCodeAt(i + 1) : 0;
      if (nextCu >= 0xdc00 && nextCu <= 0xdfff) {
        const cp = 0x10000 + ((cu - 0xd800) << 10) + (nextCu - 0xdc00);
        if (isRenderableCodepoint(cp)) {
          target.add(cp);
        }
        i += 1;
      } else {
        warnings.push(`Rejected lone high surrogate U+${cu.toString(16).toUpperCase()}`);
      }
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      warnings.push(`Rejected lone low surrogate U+${cu.toString(16).toUpperCase()}`);
    } else if (isRenderableCodepoint(cu)) {
      target.add(cu);
    }
  }
}

function decodeJsUnicodeEscapes(text: string, target: Set<number>, warnings: string[]): void {
  const re =
    /\\(?:u\{([0-9A-Fa-f]{1,6})\}|u([0-9A-Fa-f]{4})(?:\\u([0-9A-Fa-f]{4}))?|x([0-9A-Fa-f]{2}))/g;

  for (;;) {
    const match = re.exec(text);
    if (match === null) {
      break;
    }

    const bsCount = countPrecedingBackslashes(text, match.index);
    const isUnescaped = bsCount % 2 === 0;
    const braced = match[1];
    const hiHex = match[2];
    const loHex = match[3];
    const byteHex = match[4];

    if (!isUnescaped) {
      // Handle double-escaped \\uXXXX sequences embedded inside JSON/template strings.
      if (hiHex !== undefined) {
        const hi = Number.parseInt(hiHex, 16);
        if (loHex !== undefined) {
          const lo = Number.parseInt(loHex, 16);
          if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
            const combined = 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00);
            if (isRenderableCodepoint(combined)) {
              target.add(combined);
            }
            continue;
          }
          re.lastIndex = match.index + 6;
        }
        if (isRenderableCodepoint(hi)) {
          target.add(hi);
        }
      }
      continue;
    }

    if (braced !== undefined) {
      const cp = Number.parseInt(braced, 16);
      if (cp > 0x10ffff) {
        warnings.push(`Rejected out-of-range JS escape \\u{${braced}}`);
      } else if (isSurrogate(cp)) {
        warnings.push(`Rejected surrogate JS escape \\u{${braced}}`);
      } else if (isRenderableCodepoint(cp)) {
        target.add(cp);
      }
    } else if (hiHex !== undefined) {
      const hi = Number.parseInt(hiHex, 16);
      if (loHex !== undefined) {
        const lo = Number.parseInt(loHex, 16);
        if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
          const combined = 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00);
          if (isRenderableCodepoint(combined)) {
            target.add(combined);
          }
          continue;
        }
        re.lastIndex = match.index + 6;
      }
      if (isSurrogate(hi)) {
        warnings.push(`Rejected lone surrogate JS escape \\u${hiHex}`);
      } else if (isRenderableCodepoint(hi)) {
        target.add(hi);
      }
    } else if (byteHex !== undefined) {
      const cp = Number.parseInt(byteHex, 16);
      if (isRenderableCodepoint(cp)) {
        target.add(cp);
      }
    }
  }
}

function decodeCssEscapes(text: string, target: Set<number>, warnings: string[]): void {
  const re = /\\([0-9A-Fa-f]{1,6})(?:\r\n|[ \t\n\f\r])?/g;
  for (;;) {
    const match = re.exec(text);
    if (match === null) {
      break;
    }
    if (countPrecedingBackslashes(text, match.index) % 2 !== 0) {
      continue;
    }
    const hex = match[1];
    if (hex === undefined) {
      continue;
    }
    const cp = Number.parseInt(hex, 16);
    if (cp > 0x10ffff) {
      warnings.push(`Rejected out-of-range CSS escape \\${hex}`);
    } else if (isSurrogate(cp)) {
      warnings.push(`Rejected surrogate CSS escape \\${hex}`);
    } else if (isRenderableCodepoint(cp)) {
      target.add(cp);
    }
  }
}

function decodeHtmlEntities(text: string, target: Set<number>, warnings: string[]): void {
  const numericRe = /&#(?:x([0-9A-Fa-f]+)|([0-9]+));/g;
  for (;;) {
    const match = numericRe.exec(text);
    if (match === null) {
      break;
    }
    const hex = match[1];
    const dec = match[2];
    const raw = hex !== undefined ? `&#x${hex};` : `&#${dec ?? ''};`;
    const cp = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? '', 10);
    if (cp > 0x10ffff) {
      warnings.push(`Rejected out-of-range HTML entity ${raw}`);
    } else if (isSurrogate(cp)) {
      warnings.push(`Rejected surrogate HTML entity ${raw}`);
    } else if (isRenderableCodepoint(cp)) {
      target.add(cp);
    }
  }

  const namedRe = /&([A-Za-z]+);/g;
  for (;;) {
    const match = namedRe.exec(text);
    if (match === null) {
      break;
    }
    const name = match[1];
    if (name === undefined) {
      continue;
    }
    const cp = HTML_NAMED_ENTITIES[name.toLowerCase()];
    if (cp !== undefined && isRenderableCodepoint(cp)) {
      target.add(cp);
    }
  }
}

type SigTokenType = 'keyword' | 'ident' | 'number' | 'regex' | 'punct';

function canStartRegex(lastSigType: SigTokenType | null, lastSigValue: string): boolean {
  if (lastSigType === null || lastSigType === 'keyword') {
    return true;
  }
  if (lastSigType === 'ident' || lastSigType === 'number' || lastSigType === 'regex') {
    return false;
  }
  if (
    lastSigValue === ')' ||
    lastSigValue === ']' ||
    lastSigValue === '}' ||
    lastSigValue === '++' ||
    lastSigValue === '--'
  ) {
    return false;
  }
  return true;
}

function stripHtmlComments(code: string): string {
  return code.replace(/<!--[\s\S]*?-->/g, '');
}

function stripCssComments(code: string): string {
  let out = '';
  let i = 0;
  const n = code.length;
  let quote: string | null = null;

  while (i < n) {
    const ch = code.charAt(i);
    const next = code.charAt(i + 1);

    if (quote !== null) {
      out += ch;
      if (ch === '\\' && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      out += ' ';
      i = end === -1 ? n : end + 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function stripJsLikeComments(code: string): string {
  let out = '';
  let i = 0;
  const n = code.length;
  const templateBraceStack: number[] = [];
  let inTemplate = false;
  let lastSigType: SigTokenType | null = null;
  let lastSigValue = '';

  const recordToken = (type: SigTokenType, value: string): void => {
    lastSigType = type;
    lastSigValue = value;
  };

  while (i < n) {
    const ch = code.charAt(i);
    const next = code.charAt(i + 1);

    if (inTemplate) {
      if (ch === '\\' && i + 1 < n) {
        out += ch + next;
        i += 2;
        continue;
      }
      if (ch === '`') {
        out += ch;
        inTemplate = false;
        recordToken('number', '`');
        i += 1;
        continue;
      }
      if (ch === '$' && next === '{') {
        out += '${';
        templateBraceStack.push(0);
        inTemplate = false;
        recordToken('punct', '{');
        i += 2;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      const end = code.indexOf('\n', i + 2);
      i = end === -1 ? n : end;
      continue;
    }

    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      out += ' ';
      i = end === -1 ? n : end + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const sc = code.charAt(i);
        out += sc;
        if (sc === '\\' && i + 1 < n) {
          out += code.charAt(i + 1);
          i += 2;
          continue;
        }
        i += 1;
        if (sc === quote) {
          break;
        }
      }
      recordToken('ident', quote);
      continue;
    }

    if (ch === '`') {
      out += ch;
      inTemplate = true;
      i += 1;
      continue;
    }

    if (ch === '/' && canStartRegex(lastSigType, lastSigValue)) {
      let j = i + 1;
      let inCharClass = false;
      let closed = false;
      while (j < n) {
        const rc = code.charAt(j);
        if (rc === '\n' || rc === '\r') {
          break;
        }
        if (rc === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (rc === '[') {
          inCharClass = true;
        } else if (rc === ']') {
          inCharClass = false;
        } else if (rc === '/' && !inCharClass) {
          closed = true;
          j += 1;
          break;
        }
        j += 1;
      }
      if (closed) {
        while (j < n && /[a-zA-Z]/.test(code.charAt(j))) {
          j += 1;
        }
        out += code.slice(i, j);
        i = j;
        recordToken('regex', '/re/');
        continue;
      }
    }

    if (templateBraceStack.length > 0) {
      const topIndex = templateBraceStack.length - 1;
      const depth = templateBraceStack[topIndex] ?? 0;
      if (ch === '{') {
        templateBraceStack[topIndex] = depth + 1;
      } else if (ch === '}') {
        if (depth === 0) {
          templateBraceStack.pop();
          out += ch;
          inTemplate = true;
          i += 1;
          continue;
        }
        templateBraceStack[topIndex] = depth - 1;
      }
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(code.charAt(j))) {
        j += 1;
      }
      const word = code.slice(i, j);
      out += word;
      recordToken(REGEX_PRECEDING_KEYWORDS.has(word) ? 'keyword' : 'ident', word);
      i = j;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9A-Fa-fxXbBoO._]/.test(code.charAt(j))) {
        j += 1;
      }
      const num = code.slice(i, j);
      out += num;
      recordToken('number', num);
      i = j;
      continue;
    }

    if (/\s/.test(ch)) {
      out += ch;
      i += 1;
      continue;
    }

    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      const op = ch + next;
      out += op;
      recordToken('punct', op);
      i += 2;
      continue;
    }

    out += ch;
    recordToken('punct', ch);
    i += 1;
  }

  return out;
}

function parseSingleUnicodeRangeToken(
  rawToken: string,
): { start: number; end: number } | { error: string } {
  const token = rawToken.trim();
  if (token.length === 0) {
    return { error: 'Empty unicode range token' };
  }
  const match = /^U\+([0-9A-Fa-f?]{1,6})(?:-([0-9A-Fa-f]{1,6}))?$/i.exec(token);
  const startRaw = match?.[1];
  if (match === null || startRaw === undefined) {
    return { error: `Invalid unicode-range syntax: "${token}"` };
  }

  const endRaw = match[2];
  if (startRaw.includes('?')) {
    if (endRaw !== undefined) {
      return { error: `Wildcard cannot be combined with range end: "${token}"` };
    }
    const qIdx = startRaw.indexOf('?');
    if (!/^\?+$/.test(startRaw.slice(qIdx))) {
      return { error: `Wildcard '?' must only appear at trailing positions: "${token}"` };
    }
    const start = Number.parseInt(startRaw.replaceAll('?', '0'), 16);
    const end = Number.parseInt(startRaw.replaceAll('?', 'F'), 16);
    if (start > 0x10ffff || end > 0x10ffff) {
      return { error: `Unicode range exceeds U+10FFFF: "${token}"` };
    }
    return { start, end };
  }

  const start = Number.parseInt(startRaw, 16);
  const end = endRaw !== undefined ? Number.parseInt(endRaw, 16) : start;
  if (start > 0x10ffff || end > 0x10ffff) {
    return { error: `Unicode range exceeds U+10FFFF: "${token}"` };
  }
  if (start > end) {
    return { error: `Unicode range start exceeds end (${startRaw} > ${endRaw}): "${token}"` };
  }
  if (start >= 0xd800 && end <= 0xdfff) {
    return { error: `Rejected pure surrogate unicode range: "${token}"` };
  }
  return { start, end };
}

export function parseUnicodeRanges(input: string | readonly string[]): number[] {
  const entries = typeof input === 'string' ? [input] : input;
  const result = new Set<number>();
  const errors: string[] = [];

  for (const entry of entries) {
    for (const part of entry.split(',')) {
      const parsed = parseSingleUnicodeRangeToken(part);
      if ('error' in parsed) {
        errors.push(parsed.error);
        continue;
      }
      for (let cp = parsed.start; cp <= parsed.end; cp += 1) {
        if (isSurrogate(cp)) {
          continue;
        }
        result.add(cp);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid unicodeRanges:\n- ${errors.join('\n- ')}`);
  }

  return Array.from(result).sort((a, b) => a - b);
}

function asUtf8(content: string | Uint8Array): string {
  return typeof content === 'string' ? content : utf8Decoder.decode(content);
}

export function extractCodepoints(
  sources: Iterable<ExtractSource>,
  options: ExtractOptions = {},
): ExtractResult {
  const codepointSet = new Set<number>();
  const scannedFiles: string[] = [];
  const warnings: string[] = [];

  for (const source of sources) {
    const ext = path.posix.extname(source.fileName).toLowerCase();
    const isHtml = HTML_EXTS.has(ext);
    const isCss = CSS_EXTS.has(ext);
    const isJs = JS_EXTS.has(ext);
    if (!isHtml && !isCss && !isJs) {
      continue;
    }

    const raw = asUtf8(source.content);
    const cleaned = isHtml
      ? stripHtmlComments(raw)
      : isCss
        ? stripCssComments(raw)
        : stripJsLikeComments(raw);

    addCodepointsFromString(cleaned, codepointSet);
    if (isCss) {
      decodeCssEscapes(cleaned, codepointSet, warnings);
    } else if (isHtml) {
      decodeHtmlEntities(cleaned, codepointSet, warnings);
    } else {
      decodeJsUnicodeEscapes(cleaned, codepointSet, warnings);
    }

    scannedFiles.push(source.fileName);
  }

  if (options.extraChars !== undefined && options.extraChars.length > 0) {
    collectExtraChars(options.extraChars, codepointSet, warnings);
  }

  if (options.unicodeRanges !== undefined) {
    for (const cp of parseUnicodeRanges(options.unicodeRanges)) {
      if (isRenderableCodepoint(cp)) {
        codepointSet.add(cp);
      }
    }
  }

  return {
    codepoints: Array.from(codepointSet).sort((a, b) => a - b),
    scannedFiles: scannedFiles.sort(),
    warnings,
  };
}
