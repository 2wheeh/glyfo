import * as Scalar from './Scalar.ts';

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

function countPrecedingBackslashes(text: string, index: number): number {
  let count = 0;
  for (let i = index - 1; i >= 0 && text.charAt(i) === '\\'; i -= 1) {
    count += 1;
  }
  return count;
}

export function decodeJs(text: string, target: Set<number>, warnings: string[]): void {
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
            if (Scalar.isRenderable(combined)) {
              target.add(combined);
            }
            continue;
          }
          re.lastIndex = match.index + 6;
        }
        if (Scalar.isRenderable(hi)) {
          target.add(hi);
        }
      }
      continue;
    }

    if (braced !== undefined) {
      const cp = Number.parseInt(braced, 16);
      if (cp > 0x10ffff) {
        warnings.push(`Rejected out-of-range JS escape \\u{${braced}}`);
      } else if (Scalar.isSurrogate(cp)) {
        warnings.push(`Rejected surrogate JS escape \\u{${braced}}`);
      } else if (Scalar.isRenderable(cp)) {
        target.add(cp);
      }
    } else if (hiHex !== undefined) {
      const hi = Number.parseInt(hiHex, 16);
      if (loHex !== undefined) {
        const lo = Number.parseInt(loHex, 16);
        if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
          const combined = 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00);
          if (Scalar.isRenderable(combined)) {
            target.add(combined);
          }
          continue;
        }
        re.lastIndex = match.index + 6;
      }
      if (Scalar.isSurrogate(hi)) {
        warnings.push(`Rejected lone surrogate JS escape \\u${hiHex}`);
      } else if (Scalar.isRenderable(hi)) {
        target.add(hi);
      }
    } else if (byteHex !== undefined) {
      const cp = Number.parseInt(byteHex, 16);
      if (Scalar.isRenderable(cp)) {
        target.add(cp);
      }
    }
  }
}

export function decodeCss(text: string, target: Set<number>, warnings: string[]): void {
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
    } else if (Scalar.isSurrogate(cp)) {
      warnings.push(`Rejected surrogate CSS escape \\${hex}`);
    } else if (Scalar.isRenderable(cp)) {
      target.add(cp);
    }
  }
}

export function decodeHtml(text: string, target: Set<number>, warnings: string[]): void {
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
    } else if (Scalar.isSurrogate(cp)) {
      warnings.push(`Rejected surrogate HTML entity ${raw}`);
    } else if (Scalar.isRenderable(cp)) {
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
    if (cp !== undefined && Scalar.isRenderable(cp)) {
      target.add(cp);
    }
  }
}
