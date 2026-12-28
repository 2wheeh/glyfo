/**
 * Pure TypeScript SFNT `cmap` parser (Format 4 and Format 12).
 *
 * Extracts all mapped Unicode scalar values (excluding `.notdef` / gid 0,
 * out-of-range glyph IDs >= `maxp.numGlyphs`, and UTF-16 surrogates).
 */

const UNICODE_MAX = 0x10ffff;

function isSurrogate(cp: number): boolean {
  return cp >= 0xd800 && cp <= 0xdfff;
}

function readTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

interface CmapCandidate {
  priority: number;
  format: 4 | 12;
  offset: number;
}

function collectFormat4(
  view: DataView,
  subtableOffset: number,
  numGlyphs: number,
  out: Set<number>,
): void {
  const segCountX2 = view.getUint16(subtableOffset + 6, false);
  const segCount = segCountX2 >>> 1;
  const endCodeOffset = subtableOffset + 14;
  // +2 bytes reservedPad between endCode and startCode
  const startCodeOffset = endCodeOffset + segCount * 2 + 2;
  const idDeltaOffset = startCodeOffset + segCount * 2;
  const idRangeOffsetBase = idDeltaOffset + segCount * 2;

  for (let i = 0; i < segCount; i++) {
    const start = view.getUint16(startCodeOffset + i * 2, false);
    if (start === 0xffff) {
      break;
    }
    const end = view.getUint16(endCodeOffset + i * 2, false);
    const idDelta = view.getInt16(idDeltaOffset + i * 2, false);
    const rangeOffsetPos = idRangeOffsetBase + i * 2;
    const rangeOffset = view.getUint16(rangeOffsetPos, false);

    if (rangeOffset === 0) {
      for (let cp = start; cp <= end; cp++) {
        if (isSurrogate(cp)) continue;
        const gid = (cp + idDelta) & 0xffff;
        if (gid !== 0 && gid < numGlyphs) {
          out.add(cp);
        }
      }
    } else {
      for (let cp = start; cp <= end; cp++) {
        if (isSurrogate(cp)) continue;
        const glyphIndexOffset = rangeOffsetPos + rangeOffset + (cp - start) * 2;
        if (glyphIndexOffset + 2 > view.byteLength) {
          break;
        }
        let gid = view.getUint16(glyphIndexOffset, false);
        if (gid !== 0) {
          gid = (gid + idDelta) & 0xffff;
        }
        if (gid !== 0 && gid < numGlyphs) {
          out.add(cp);
        }
      }
    }
  }
}

function collectFormat12(
  view: DataView,
  subtableOffset: number,
  numGlyphs: number,
  out: Set<number>,
): void {
  const numGroups = view.getUint32(subtableOffset + 12, false);
  const groupsOffset = subtableOffset + 16;

  for (let i = 0; i < numGroups; i++) {
    const gOff = groupsOffset + i * 12;
    if (gOff + 12 > view.byteLength) {
      break;
    }
    let start = view.getUint32(gOff, false);
    let end = Math.min(view.getUint32(gOff + 4, false), UNICODE_MAX);
    let gid = view.getUint32(gOff + 8, false);

    if (gid === 0) {
      if (start >= end) continue;
      start += 1;
      gid += 1;
    }
    if (gid >= numGlyphs) {
      continue;
    }
    const maxOffset = numGlyphs - 1 - gid;
    if (end - start > maxOffset) {
      end = Math.min(UNICODE_MAX, start + maxOffset);
    }
    for (let cp = start; cp <= end; cp++) {
      if (!isSurrogate(cp)) {
        out.add(cp);
      }
    }
  }
}

/**
 * Extract all mapped Unicode codepoints from an SFNT (`.ttf` / `.otf`) binary.
 * Returns a strictly ascending, deduplicated array of codepoints.
 */
export function extractMappedCodepoints(fontBytes: Uint8Array): number[] {
  const view = new DataView(fontBytes.buffer, fontBytes.byteOffset, fontBytes.byteLength);
  if (view.byteLength < 12) {
    throw new Error('Invalid SFNT binary: too short for offset table');
  }

  const sfntVersion = view.getUint32(0, false);
  if (sfntVersion === 0x74746366 /* 'ttcf' */) {
    throw new Error('TTC font collections are not supported by extractMappedCodepoints');
  }

  const numTables = view.getUint16(4, false);
  let cmapOffset = -1;
  let maxpOffset = -1;

  for (let i = 0; i < numTables; i++) {
    const recOff = 12 + i * 16;
    if (recOff + 16 > view.byteLength) {
      throw new Error('Invalid SFNT binary: truncated table directory');
    }
    const tag = readTag(view, recOff);
    const offset = view.getUint32(recOff + 8, false);
    if (tag === 'cmap') cmapOffset = offset;
    else if (tag === 'maxp') maxpOffset = offset;
  }

  if (cmapOffset < 0) {
    throw new Error('Invalid SFNT binary: missing cmap table');
  }

  const numGlyphs =
    maxpOffset >= 0 && maxpOffset + 6 <= view.byteLength
      ? view.getUint16(maxpOffset + 4, false)
      : 0x10000;

  const numRecords = view.getUint16(cmapOffset + 2, false);
  let best: CmapCandidate | null = null;

  for (let i = 0; i < numRecords; i++) {
    const recOff = cmapOffset + 4 + i * 8;
    if (recOff + 8 > view.byteLength) break;
    const platformId = view.getUint16(recOff, false);
    const subOffset = cmapOffset + view.getUint32(recOff + 4, false);
    if (subOffset + 2 > view.byteLength) continue;

    const format = view.getUint16(subOffset, false);
    if (format !== 4 && format !== 12) continue;

    const isUnicodeOrWindows = platformId === 0 || platformId === 3;
    const priority =
      format === 12
        ? isUnicodeOrWindows
          ? 4
          : 2
        : isUnicodeOrWindows
          ? 3
          : 1;

    if (!best || priority > best.priority) {
      best = { priority, format, offset: subOffset };
    }
  }

  if (!best) {
    throw new Error('No supported Format 4 or Format 12 cmap subtable found');
  }

  const codepoints = new Set<number>();
  if (best.format === 12) {
    collectFormat12(view, best.offset, numGlyphs, codepoints);
  } else {
    collectFormat4(view, best.offset, numGlyphs, codepoints);
  }

  return Array.from(codepoints).sort((a, b) => a - b);
}
