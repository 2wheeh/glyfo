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

export function stripHtml(code: string): string {
  return code.replace(/<!--[\s\S]*?-->/g, '');
}

export function stripCss(code: string): string {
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

export function stripJs(code: string): string {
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
