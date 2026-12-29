export function isSurrogate(cp: number): boolean {
  return cp >= 0xd800 && cp <= 0xdfff;
}

export function isVariationSelector(cp: number): boolean {
  return (
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef) ||
    (cp >= 0x180b && cp <= 0x180d) ||
    cp === 0x180f
  );
}

export function isRenderable(cp: number): boolean {
  if (!Number.isInteger(cp)) {
    return false;
  }
  if (cp < 0x20 || cp > 0x10ffff) {
    return false;
  }
  if (cp >= 0x7f && cp <= 0x9f) {
    return false;
  }
  if (isSurrogate(cp)) {
    return false;
  }
  if (cp === 0xfeff) {
    return false;
  }
  return true;
}

export function assertScalar(cp: number): number {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff || isSurrogate(cp)) {
    throw new RangeError(`Invalid Unicode scalar codepoint: ${String(cp)}`);
  }
  return cp;
}

export function collectFromString(text: string, target: Set<number>): void {
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && isRenderable(cp)) {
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
        if (isRenderable(cp)) {
          target.add(cp);
        }
        i += 1;
      } else {
        warnings.push(`Rejected lone high surrogate U+${cu.toString(16).toUpperCase()}`);
      }
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      warnings.push(`Rejected lone low surrogate U+${cu.toString(16).toUpperCase()}`);
    } else if (isRenderable(cu)) {
      target.add(cu);
    }
  }
}
