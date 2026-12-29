import path from 'node:path';
import { performance } from 'node:perf_hooks';

export function isRenderableCodepoint(cp) {
  if (!Number.isInteger(cp)) return false;
  if (cp < 0x20 || cp > 0x10ffff) return false;
  if (cp >= 0x7f && cp <= 0x9f) return false;
  if (cp >= 0xd800 && cp <= 0xdfff) return false;
  if (cp === 0xfeff) return false;
  return true;
}

export function isHangulCodepoint(cp) {
  return (
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x3130 && cp <= 0x318f)
  );
}

export function extractCodepointsFromString(text, target = new Set()) {
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (isRenderableCodepoint(cp)) {
      target.add(cp);
    }
  }
  return target;
}

function countPrecedingBackslashes(text, index) {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
    count++;
  }
  return count;
}

export function decodeJsUnicodeEscapes(text, { includeDoubleEscaped = true } = {}) {
  const codepoints = new Set();
  const warnings = [];
  const re =
    /\\(?:u\{([0-9A-Fa-f]{1,6})\}|u([0-9A-Fa-f]{4})(?:\\u([0-9A-Fa-f]{4}))?|x([0-9A-Fa-f]{2}))/g;

  let m;
  while ((m = re.exec(text)) !== null) {
    const bsCount = countPrecedingBackslashes(text, m.index);
    const isOddEscape = bsCount % 2 === 0;

    if (!isOddEscape) {
      if (includeDoubleEscaped && m[2]) {
        const hi = parseInt(m[2], 16);
        if (m[3]) {
          const lo = parseInt(m[3], 16);
          if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
            const combined = 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00);
            if (isRenderableCodepoint(combined)) codepoints.add(combined);
            continue;
          }
          re.lastIndex = m.index + 6;
        }
        if (isRenderableCodepoint(hi)) codepoints.add(hi);
      }
      continue;
    }

    if (m[1] !== undefined) {
      const cp = parseInt(m[1], 16);
      if (cp > 0x10ffff) {
        warnings.push(`Rejected out-of-range JS escape \\u{${m[1]}}`);
      } else if (cp >= 0xd800 && cp <= 0xdfff) {
        warnings.push(`Rejected surrogate JS escape \\u{${m[1]}}`);
      } else if (isRenderableCodepoint(cp)) {
        codepoints.add(cp);
      }
    } else if (m[2] !== undefined) {
      const hi = parseInt(m[2], 16);
      if (m[3] !== undefined) {
        const lo = parseInt(m[3], 16);
        if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
          const combined = 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00);
          if (isRenderableCodepoint(combined)) codepoints.add(combined);
          continue;
        }
        re.lastIndex = m.index + 6;
      }
      if (hi >= 0xd800 && hi <= 0xdfff) {
        warnings.push(`Rejected lone surrogate JS escape \\u${m[2]}`);
      } else if (isRenderableCodepoint(hi)) {
        codepoints.add(hi);
      }
    } else if (m[4] !== undefined) {
      const cp = parseInt(m[4], 16);
      if (isRenderableCodepoint(cp)) codepoints.add(cp);
    }
  }

  return { codepoints, warnings };
}

export function decodeCssEscapes(text) {
  const codepoints = new Set();
  const warnings = [];
  const re = /\\([0-9A-Fa-f]{1,6})(?:\r\n|[ \t\n\f\r])?/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const bsCount = countPrecedingBackslashes(text, m.index);
    if (bsCount % 2 !== 0) continue;

    const cp = parseInt(m[1], 16);
    if (cp > 0x10ffff) {
      warnings.push(`Rejected out-of-range CSS escape \\${m[1]}`);
    } else if (cp >= 0xd800 && cp <= 0xdfff) {
      warnings.push(`Rejected surrogate CSS escape \\${m[1]}`);
    } else if (isRenderableCodepoint(cp)) {
      codepoints.add(cp);
    }
  }
  return { codepoints, warnings };
}

export function decodeHtmlNumericEntities(text) {
  const codepoints = new Set();
  const re = /&#(?:x([0-9A-Fa-f]+)|([0-9]+));/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const cp = m[1] !== undefined ? parseInt(m[1], 16) : parseInt(m[2], 10);
    if (isRenderableCodepoint(cp)) codepoints.add(cp);
  }
  return codepoints;
}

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

function canStartRegex(lastSigType, lastSigValue) {
  if (!lastSigType) return true;
  if (lastSigType === 'keyword') return true;
  if (lastSigType === 'ident' || lastSigType === 'number' || lastSigType === 'regex') {
    return false;
  }
  if (lastSigType === 'punct') {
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
  return true;
}

function stripHtmlComments(code) {
  return code.replace(/<!--[\s\S]*?-->/g, '');
}

function stripCssComments(code) {
  let out = '';
  let i = 0;
  const n = code.length;
  let quote = null;

  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];

    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < n) {
        out += code[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      out += ' ';
      i = end === -1 ? n : end + 2;
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

function stripJsLikeComments(code) {
  let out = '';
  let i = 0;
  const n = code.length;
  const templateBraceStack = [];
  let inTemplate = false;
  let lastSigType = null;
  let lastSigValue = '';

  const recordToken = (type, value) => {
    lastSigType = type;
    lastSigValue = value;
  };

  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];

    if (inTemplate) {
      if (ch === '\\' && i + 1 < n) {
        out += ch + code[i + 1];
        i += 2;
        continue;
      }
      if (ch === '`') {
        out += ch;
        inTemplate = false;
        recordToken('number', '`');
        i++;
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
      i++;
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
      i++;
      while (i < n) {
        const sc = code[i];
        out += sc;
        if (sc === '\\' && i + 1 < n) {
          out += code[i + 1];
          i += 2;
          continue;
        }
        i++;
        if (sc === quote) break;
      }
      recordToken('ident', quote);
      continue;
    }

    if (ch === '`') {
      out += ch;
      inTemplate = true;
      i++;
      continue;
    }

    if (ch === '/' && canStartRegex(lastSigType, lastSigValue)) {
      let j = i + 1;
      let inCharClass = false;
      let closed = false;
      while (j < n && code[j] !== '\n' && code[j] !== '\r') {
        const rc = code[j];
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
          j++;
          break;
        }
        j++;
      }
      if (closed) {
        while (j < n && /[a-zA-Z]/.test(code[j])) j++;
        out += code.slice(i, j);
        i = j;
        recordToken('regex', '/re/');
        continue;
      }
    }

    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1]++;
      } else if (ch === '}') {
        if (templateBraceStack[templateBraceStack.length - 1] === 0) {
          templateBraceStack.pop();
          out += ch;
          inTemplate = true;
          i++;
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1]--;
      }
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(code[j])) j++;
      const word = code.slice(i, j);
      out += word;
      recordToken(REGEX_PRECEDING_KEYWORDS.has(word) ? 'keyword' : 'ident', word);
      i = j;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9A-Fa-fxXbBoO._]/.test(code[j])) j++;
      const num = code.slice(i, j);
      out += num;
      recordToken('number', num);
      i = j;
      continue;
    }

    if (/\s/.test(ch)) {
      out += ch;
      i++;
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
    i++;
  }
  return out;
}

export function stripCommentsLexer(code, ext) {
  const normalized = ext.toLowerCase();
  if (normalized === '.html' || normalized === '.htm') return stripHtmlComments(code);
  if (normalized === '.css') return stripCssComments(code);
  if (normalized === '.js' || normalized === '.mjs' || normalized === '.cjs') {
    return stripJsLikeComments(code);
  }
  return code;
}

function parseSingleUnicodeRangeToken(rawToken) {
  const token = rawToken.trim();
  if (!token) return { error: 'Empty unicode range token' };
  const match = /^U\+([0-9A-Fa-f?]{1,6})(?:-([0-9A-Fa-f]{1,6}))?$/i.exec(token);
  if (!match) return { error: `Invalid unicode-range syntax: "${token}"` };

  const [, startRaw, endRaw] = match;
  if (startRaw.includes('?')) {
    if (endRaw !== undefined) {
      return { error: `Wildcard cannot be combined with range end: "${token}"` };
    }
    const qIdx = startRaw.indexOf('?');
    if (!/^\?+$/.test(startRaw.slice(qIdx))) {
      return { error: `Wildcard '?' must only appear at trailing positions: "${token}"` };
    }
    const start = parseInt(startRaw.replace(/\?/g, '0'), 16);
    const end = parseInt(startRaw.replace(/\?/g, 'F'), 16);
    if (start > 0x10ffff || end > 0x10ffff) {
      return { error: `Unicode range exceeds U+10FFFF: "${token}"` };
    }
    return { start, end };
  }

  const start = parseInt(startRaw, 16);
  const end = endRaw !== undefined ? parseInt(endRaw, 16) : start;
  if (start > 0x10ffff || end > 0x10ffff) {
    return { error: `Unicode range exceeds U+10FFFF: "${token}"` };
  }
  if (start > end) {
    return { error: `Unicode range start exceeds end (${startRaw} > ${endRaw}): "${token}"` };
  }
  return { start, end };
}

export function mergeCodepoints({ extracted = new Set(), extraChars = '', unicodeRanges = [] } = {}) {
  const warnings = [];
  const errors = [];
  const merged = new Set();

  for (const cp of extracted) {
    if (isRenderableCodepoint(cp)) merged.add(cp);
  }

  for (let i = 0; i < extraChars.length; i++) {
    const cu = extraChars.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const nextCu = i + 1 < extraChars.length ? extraChars.charCodeAt(i + 1) : 0;
      if (nextCu >= 0xdc00 && nextCu <= 0xdfff) {
        const cp = 0x10000 + ((cu - 0xd800) << 10) + (nextCu - 0xdc00);
        if (isRenderableCodepoint(cp)) merged.add(cp);
        i++;
      } else {
        warnings.push(`Rejected lone high surrogate U+${cu.toString(16).toUpperCase()}`);
      }
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      warnings.push(`Rejected lone low surrogate U+${cu.toString(16).toUpperCase()}`);
    } else if (isRenderableCodepoint(cu)) {
      merged.add(cu);
    }
  }

  for (const entry of unicodeRanges) {
    for (const part of String(entry).split(',')) {
      const parsed = parseSingleUnicodeRangeToken(part);
      if (parsed.error) {
        errors.push(parsed.error);
        continue;
      }
      const { start, end } = parsed;
      if (start >= 0xd800 && end <= 0xdfff) {
        errors.push(`Rejected pure surrogate unicode range: "${part.trim()}"`);
        continue;
      }
      for (let cp = start; cp <= end; cp++) {
        if (cp >= 0xd800 && cp <= 0xdfff) continue;
        if (isRenderableCodepoint(cp)) merged.add(cp);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid unicodeRanges:\n- ${errors.join('\n- ')}`);
  }

  const codepoints = Array.from(merged).sort((a, b) => a - b);
  return { codepoints, codepointSet: merged, warnings };
}

function asUtf8(source) {
  return typeof source === 'string' ? source : Buffer.from(source).toString('utf8');
}

const SCANNED_EXTS = new Set(['.html', '.htm', '.js', '.mjs', '.cjs', '.css']);

/**
 * Scans emitted HTML, JS, and CSS files in the final bundle (skipping `.json` manifests & `.map`).
 * Strips surviving legal/sourceMappingURL comments so extraction reflects rendered code/text only.
 */
export function scanFinalBundle(bundle, { extraChars = '', unicodeRanges = [] } = {}) {
  const startMs = performance.now();
  const extracted = new Set();
  const fileMetrics = [];
  const scannedFiles = [];
  const warnings = [];

  for (const [fileName, output] of Object.entries(bundle)) {
    const ext = path.posix.extname(fileName).toLowerCase();
    if (!SCANNED_EXTS.has(ext)) continue;

    const raw = output.type === 'chunk' ? output.code : asUtf8(output.source);
    const cleaned = stripCommentsLexer(raw, ext);

    const before = extracted.size;
    extractCodepointsFromString(cleaned, extracted);

    if (ext === '.css') {
      const res = decodeCssEscapes(cleaned);
      for (const cp of res.codepoints) extracted.add(cp);
      warnings.push(...res.warnings);
    } else if (ext === '.html' || ext === '.htm') {
      const res = decodeHtmlNumericEntities(cleaned);
      for (const cp of res) extracted.add(cp);
    } else {
      const res = decodeJsUnicodeEscapes(cleaned);
      for (const cp of res.codepoints) extracted.add(cp);
      warnings.push(...res.warnings);
    }

    const fileCps = extractCodepointsFromString(cleaned);
    scannedFiles.push(fileName);
    fileMetrics.push({
      file: fileName,
      type: output.type,
      bytes: Buffer.byteLength(raw, 'utf8'),
      addedCodepoints: extracted.size - before,
      hangulCount: Array.from(fileCps).filter(isHangulCodepoint).length,
    });
  }

  const merged = mergeCodepoints({ extracted, extraChars, unicodeRanges });
  const hangulCount = merged.codepoints.filter(isHangulCodepoint).length;

  return {
    durationMs: Number((performance.now() - startMs).toFixed(3)),
    codepoints: merged.codepoints,
    codepointSet: merged.codepointSet,
    hangulCount,
    scannedFiles: scannedFiles.sort(),
    fileMetrics,
    warnings: [...warnings, ...merged.warnings],
  };
}
