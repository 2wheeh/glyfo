import crypto from 'node:crypto';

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

/**
 * Decodes JS unicode escapes (\u{XXXXX}, surrogate pairs \uD800-\uDBFF\uDC00-\uDFFF,
 * BMP \uXXXX, and \xXX) with preceding-backslash parity checks.
 * Returns { codepoints: Set<number>, stats: object, warnings: string[] }.
 */
export function decodeJsUnicodeEscapes(text, { includeDoubleEscaped = true } = {}) {
  const codepoints = new Set();
  const warnings = [];
  const stats = {
    astral: 0,
    surrogatePairs: 0,
    bmp: 0,
    hex2: 0,
    doubleEscapedBmp: 0,
    rejectedSurrogates: 0,
    outOfRange: 0,
  };

  // Strict single-escaped pass (odd backslash count before \)
  const re =
    /\\(?:u\{([0-9A-Fa-f]{1,6})\}|u([0-9A-Fa-f]{4})(?:\\u([0-9A-Fa-f]{4}))?|x([0-9A-Fa-f]{2}))/g;

  let m;
  while ((m = re.exec(text)) !== null) {
    const bsCount = countPrecedingBackslashes(text, m.index);
    const isOddEscape = bsCount % 2 === 0; // m[0] starts with the escape backslash itself

    if (!isOddEscape) {
      // Double-escaped sequence such as JSON.parse('"\\uD6C8\\uBBFC"')
      if (includeDoubleEscaped && m[2]) {
        const hi = parseInt(m[2], 16);
        if (m[3]) {
          const lo = parseInt(m[3], 16);
          if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
            const combined = 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00);
            if (isRenderableCodepoint(combined)) {
              codepoints.add(combined);
              stats.surrogatePairs++;
            }
            continue;
          }
          // Not a valid pair: rewind so second \uXXXX is visited
          re.lastIndex = m.index + 6;
        }
        if (isRenderableCodepoint(hi)) {
          codepoints.add(hi);
          stats.doubleEscapedBmp++;
        } else if (hi >= 0xd800 && hi <= 0xdfff) {
          stats.rejectedSurrogates++;
        }
      }
      continue;
    }

    if (m[1] !== undefined) {
      const cp = parseInt(m[1], 16);
      if (cp > 0x10ffff) {
        stats.outOfRange++;
        warnings.push(`Rejected out-of-range JS escape \\u{${m[1]}}`);
      } else if (cp >= 0xd800 && cp <= 0xdfff) {
        stats.rejectedSurrogates++;
        warnings.push(`Rejected surrogate JS escape \\u{${m[1]}}`);
      } else if (isRenderableCodepoint(cp)) {
        codepoints.add(cp);
        stats.astral++;
      }
    } else if (m[2] !== undefined) {
      const hi = parseInt(m[2], 16);
      if (m[3] !== undefined) {
        const lo = parseInt(m[3], 16);
        if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
          const combined = 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00);
          if (isRenderableCodepoint(combined)) {
            codepoints.add(combined);
            stats.surrogatePairs++;
          }
          continue;
        }
        // Not a surrogate pair; rewind so the second \uXXXX is processed independently.
        re.lastIndex = m.index + 6;
      }
      if (hi >= 0xd800 && hi <= 0xdfff) {
        stats.rejectedSurrogates++;
        warnings.push(`Rejected lone surrogate JS escape \\u${m[2]}`);
      } else if (isRenderableCodepoint(hi)) {
        codepoints.add(hi);
        stats.bmp++;
      }
    } else if (m[4] !== undefined) {
      const cp = parseInt(m[4], 16);
      if (isRenderableCodepoint(cp)) {
        codepoints.add(cp);
        stats.hex2++;
      }
    }
  }

  return { codepoints, stats, warnings };
}

/**
 * Decodes CSS Syntax Level 3 hex escapes: \[0-9A-Fa-f]{1,6} followed by optional single whitespace.
 * Returns { codepoints: Set<number>, stats: object, warnings: string[] }.
 */
export function decodeCssEscapes(text) {
  const codepoints = new Set();
  const warnings = [];
  const stats = {
    decoded: 0,
    rejectedSurrogates: 0,
    outOfRange: 0,
  };

  const re = /\\([0-9A-Fa-f]{1,6})(?:\r\n|[ \t\n\f\r])?/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const bsCount = countPrecedingBackslashes(text, m.index);
    if (bsCount % 2 !== 0) continue; // escaped backslash, not a CSS hex escape

    const cp = parseInt(m[1], 16);
    if (cp > 0x10ffff) {
      stats.outOfRange++;
      warnings.push(`Rejected out-of-range CSS escape \\${m[1]}`);
    } else if (cp >= 0xd800 && cp <= 0xdfff) {
      stats.rejectedSurrogates++;
      warnings.push(`Rejected surrogate CSS escape \\${m[1]}`);
    } else if (isRenderableCodepoint(cp)) {
      codepoints.add(cp);
      stats.decoded++;
    }
  }

  return { codepoints, stats, warnings };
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

function stripCssComments(code, { keepLegalComments = false } = {}) {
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
      const isLegal = code[i + 2] === '!';
      const end = code.indexOf('*/', i + 2);
      const commentEnd = end === -1 ? n : end + 2;
      if (keepLegalComments && isLegal) {
        out += code.slice(i, commentEnd);
      } else {
        out += ' ';
      }
      i = commentEnd;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function stripJsLikeComments(code, { keepLegalComments = false, jsxSafe = false } = {}) {
  let out = '';
  let i = 0;
  const n = code.length;
  // mode stack: 'code' | 'template'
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
        recordToken('number', '`'); // template literal acts as expression value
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

    // Comments
    if (ch === '/' && next === '/') {
      const end = code.indexOf('\n', i + 2);
      i = end === -1 ? n : end;
      continue;
    }
    if (ch === '/' && next === '*') {
      const isLegal = code[i + 2] === '!';
      const end = code.indexOf('*/', i + 2);
      const commentEnd = end === -1 ? n : end + 2;
      if (keepLegalComments && isLegal) {
        out += code.slice(i, commentEnd);
      } else {
        out += ' ';
      }
      i = commentEnd;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'") {
      // Optional JSX apostrophe safeguard: if a single quote appears inside a word or JSX text
      // without a closing quote on the same line, treat it as a literal character.
      if (jsxSafe && ch === "'") {
        let j = i + 1;
        let closedOnLine = false;
        while (j < n && code[j] !== '\n') {
          if (code[j] === '\\') {
            j += 2;
            continue;
          }
          if (code[j] === "'") {
            closedOnLine = true;
            break;
          }
          j++;
        }
        if (!closedOnLine) {
          out += ch;
          i++;
          continue;
        }
      }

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

    // Template literal start
    if (ch === '`') {
      out += ch;
      inTemplate = true;
      i++;
      continue;
    }

    // Regex literal vs division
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

    // Track braces inside template ${ ... } expressions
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

    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(code[j])) j++;
      const word = code.slice(i, j);
      out += word;
      recordToken(REGEX_PRECEDING_KEYWORDS.has(word) ? 'keyword' : 'ident', word);
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9A-Fa-fxXbBoO._]/.test(code[j])) j++;
      const num = code.slice(i, j);
      out += num;
      recordToken('number', num);
      i = j;
      continue;
    }

    // Whitespace
    if (/\s/.test(ch)) {
      out += ch;
      i++;
      continue;
    }

    // Multi-char ++/-- punctuation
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

export function stripCommentsLexer(code, ext, options = {}) {
  const normalized = ext.toLowerCase();
  if (normalized === '.html' || normalized === '.htm') return stripHtmlComments(code);
  if (normalized === '.css') return stripCssComments(code, options);
  if (normalized === '.json') return code;
  if (
    normalized === '.js' ||
    normalized === '.mjs' ||
    normalized === '.cjs' ||
    normalized === '.ts' ||
    normalized === '.mts' ||
    normalized === '.cts' ||
    normalized === '.jsx' ||
    normalized === '.tsx'
  ) {
    return stripJsLikeComments(code, {
      ...options,
      jsxSafe: normalized === '.jsx' || normalized === '.tsx',
    });
  }
  return code;
}

function parseSingleUnicodeRangeToken(rawToken) {
  const token = rawToken.trim();
  if (!token) return { error: 'Empty unicode range token' };
  const match = /^U\+([0-9A-Fa-f?]{1,6})(?:-([0-9A-Fa-f]{1,6}))?$/i.exec(token);
  if (!match) {
    return { error: `Invalid unicode-range syntax: "${token}"` };
  }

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

/**
 * Merges extracted codepoints + extraChars + unicodeRanges into a sorted, deduplicated array.
 * Rejects/reports invalid ranges and handles surrogates safely.
 */
export function mergeCodepoints({
  extracted = new Set(),
  extraChars = '',
  unicodeRanges = [],
  strict = false,
} = {}) {
  const warnings = [];
  const errors = [];
  const merged = new Set();

  let extractedCount = 0;
  for (const cp of extracted) {
    if (isRenderableCodepoint(cp)) {
      if (!merged.has(cp)) extractedCount++;
      merged.add(cp);
    } else if (cp >= 0xd800 && cp <= 0xdfff) {
      warnings.push(`Skipped surrogate codepoint U+${cp.toString(16).toUpperCase()} from extracted set`);
    }
  }

  // Handle extraChars code unit by code unit to detect lone surrogates explicitly
  const extraSet = new Set();
  for (let i = 0; i < extraChars.length; i++) {
    const cu = extraChars.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const nextCu = i + 1 < extraChars.length ? extraChars.charCodeAt(i + 1) : 0;
      if (nextCu >= 0xdc00 && nextCu <= 0xdfff) {
        const cp = 0x10000 + ((cu - 0xd800) << 10) + (nextCu - 0xdc00);
        if (isRenderableCodepoint(cp)) {
          extraSet.add(cp);
          merged.add(cp);
        }
        i++;
      } else {
        const msg = `Rejected lone high surrogate U+${cu.toString(16).toUpperCase()} in extraChars`;
        warnings.push(msg);
        if (strict) errors.push(msg);
      }
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      const msg = `Rejected lone low surrogate U+${cu.toString(16).toUpperCase()} in extraChars`;
      warnings.push(msg);
      if (strict) errors.push(msg);
    } else if (isRenderableCodepoint(cu)) {
      extraSet.add(cu);
      merged.add(cu);
    }
  }

  const rangeSet = new Set();
  for (const entry of unicodeRanges) {
    const parts = String(entry).split(',');
    for (const part of parts) {
      const parsed = parseSingleUnicodeRangeToken(part);
      if (parsed.error) {
        errors.push(parsed.error);
        continue;
      }
      const { start, end } = parsed;
      if (start >= 0xd800 && end <= 0xdfff) {
        errors.push(
          `Rejected pure surrogate unicode range: "${part.trim()}" (U+D800-DFFF is invalid)`,
        );
        continue;
      }
      let skippedSurrogates = 0;
      for (let cp = start; cp <= end; cp++) {
        if (cp >= 0xd800 && cp <= 0xdfff) {
          skippedSurrogates++;
          continue;
        }
        if (isRenderableCodepoint(cp)) {
          rangeSet.add(cp);
          merged.add(cp);
        }
      }
      if (skippedSurrogates > 0) {
        warnings.push(
          `Excluded ${skippedSurrogates} surrogate codepoints from range "${part.trim()}"`,
        );
      }
    }
  }

  if (strict && errors.length > 0) {
    throw new Error(`mergeCodepoints strict validation failed:\n- ${errors.join('\n- ')}`);
  }

  const codepoints = Array.from(merged).sort((a, b) => a - b);
  return {
    codepoints,
    codepointSet: merged,
    warnings,
    errors,
    stats: {
      extractedUnique: extractedCount,
      extraCharsUnique: extraSet.size,
      unicodeRangesUnique: rangeSet.size,
      totalUnique: codepoints.length,
      hangulUnique: codepoints.filter(isHangulCodepoint).length,
    },
  };
}

/**
 * Pure-JS SFNT cmap reader (Format 12 + Format 4) returning Set<number> of mapped codepoints.
 */
export function readTtfCmapCodepoints(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const numTables = view.getUint16(4, false);

  let cmapOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const recOff = 12 + i * 16;
    const tag = String.fromCharCode(
      buf[recOff],
      buf[recOff + 1],
      buf[recOff + 2],
      buf[recOff + 3],
    );
    if (tag === 'cmap') {
      cmapOffset = view.getUint32(recOff + 8, false);
      break;
    }
  }
  if (cmapOffset < 0) throw new Error('SFNT font missing cmap table');

  const numEnc = view.getUint16(cmapOffset + 2, false);
  let fmt12Offset = -1;
  let fmt4Offset = -1;
  for (let i = 0; i < numEnc; i++) {
    const recOff = cmapOffset + 4 + i * 8;
    const platformId = view.getUint16(recOff, false);
    const encodingId = view.getUint16(recOff + 2, false);
    const subOffset = cmapOffset + view.getUint32(recOff + 4, false);
    const format = view.getUint16(subOffset, false);

    if (
      format === 12 &&
      ((platformId === 3 && encodingId === 10) ||
        (platformId === 0 && (encodingId === 4 || encodingId === 3)))
    ) {
      fmt12Offset = subOffset;
    } else if (
      format === 4 &&
      ((platformId === 3 && encodingId === 1) || (platformId === 0 && encodingId === 3))
    ) {
      fmt4Offset = subOffset;
    }
  }

  const cps = new Set();
  if (fmt12Offset >= 0) {
    const numGroups = view.getUint32(fmt12Offset + 12, false);
    for (let g = 0; g < numGroups; g++) {
      const gOff = fmt12Offset + 16 + g * 12;
      const startChar = view.getUint32(gOff, false);
      const endChar = view.getUint32(gOff + 4, false);
      for (let cp = startChar; cp <= endChar; cp++) {
        cps.add(cp);
      }
    }
  }
  if (fmt4Offset >= 0 && cps.size === 0) {
    const segCount = view.getUint16(fmt4Offset + 6, false) / 2;
    const endCodeOff = fmt4Offset + 14;
    const startCodeOff = endCodeOff + segCount * 2 + 2;
    const idDeltaOff = startCodeOff + segCount * 2;
    const idRangeOff = idDeltaOff + segCount * 2;
    for (let s = 0; s < segCount; s++) {
      const endCode = view.getUint16(endCodeOff + s * 2, false);
      const startCode = view.getUint16(startCodeOff + s * 2, false);
      if (startCode === 0xffff && endCode === 0xffff) break;
      const idDelta = view.getInt16(idDeltaOff + s * 2, false);
      const rangeOffset = view.getUint16(idRangeOff + s * 2, false);
      for (let cp = startCode; cp <= endCode; cp++) {
        if (rangeOffset === 0) {
          const gid = (cp + idDelta) & 0xffff;
          if (gid !== 0) cps.add(cp);
        } else {
          const glyphIdxOff = idRangeOff + s * 2 + rangeOffset + (cp - startCode) * 2;
          let gid = view.getUint16(glyphIdxOff, false);
          if (gid !== 0) {
            gid = (gid + idDelta) & 0xffff;
            if (gid !== 0) cps.add(cp);
          }
        }
      }
    }
  }
  return cps;
}

export function sha256Hex(input, length = 64) {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, length);
}

/**
 * Produces clearly-labeled deterministic content-hashed bytes representing a subset WOFF2 asset.
 * (Spike 4 measures extraction timing & CSS/JS hash rewrite; real skera-wasm/wawoff2 encoding
 * was benchmarked in Spikes 1 & 2.)
 */
export function createDeterministicSubsetStub(originalFontBytes, sortedCodepoints, cmapSet = null) {
  const fontSha256 = sha256Hex(originalFontBytes, 64);
  const coveredCodepoints = cmapSet
    ? sortedCodepoints.filter((cp) => cmapSet.has(cp))
    : sortedCodepoints;
  const cpBuffer = Buffer.allocUnsafe(coveredCodepoints.length * 4);
  for (let i = 0; i < coveredCodepoints.length; i++) {
    cpBuffer.writeUInt32LE(coveredCodepoints[i], i * 4);
  }
  const codepointsSha256 = sha256Hex(cpBuffer, 64);
  const header = Buffer.from(
    JSON.stringify({
      format: 'SKERA_SPIKE4_DETERMINISTIC_WOFF2_STUB_V1',
      fontSha256,
      requestedCount: sortedCodepoints.length,
      coveredCount: coveredCodepoints.length,
      codepointsSha256,
    }) + '\n',
    'utf8',
  );
  const payload = Buffer.concat([header, cpBuffer]);
  const contentHash = sha256Hex(payload, 8);
  return {
    bytes: payload,
    contentHash,
    fontSha256,
    codepointsSha256,
    requestedCount: sortedCodepoints.length,
    coveredCount: coveredCodepoints.length,
  };
}

export function summarizeCodepoints(codepointSet) {
  let total = 0;
  let hangul = 0;
  let astral = 0;
  for (const cp of codepointSet) {
    total++;
    if (isHangulCodepoint(cp)) hangul++;
    if (cp > 0xffff) astral++;
  }
  return { total, hangul, astral };
}
