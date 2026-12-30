#!/usr/bin/env node
/**
 * Maintainer-only generator for `packages/glyfo/src/internal/fallback/generated.ts`.
 *
 * Extracts verified OpenType `name` (Full Name ID 4, PostScript Name ID 6, Version ID 5),
 * `head.unitsPerEm`, and unscaled `hmtx` advance widths across `CALIBRATION_CODEPOINTS` from:
 * - macOS system fonts (Apple SD Gothic Neo, Helvetica, Arial, Hiragino Sans, Hiragino Kaku Gothic ProN)
 * - Microsoft Office / Windows fonts (Malgun Gothic, Yu Gothic, Meiryo)
 * - Official Apache-2.0 Google Fonts Roboto TTFs (pinned commit, cached in `.cache/fallback-fonts`)
 *
 * Supports both standalone SFNT (`.ttf`/`.otf`) and TrueType Collections (`.ttc`).
 *
 * Run: `node scripts/generate-fallback-presets.mts`
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CALIBRATION_CODEPOINTS,
  SAMPLE_REVISION,
  type ScriptGroup,
} from '../packages/glyfo/src/internal/fallback/samples.ts';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const cacheDir = path.join(repoRoot, '.cache', 'fallback-fonts');
const outFile = path.join(
  repoRoot,
  'packages',
  'glyfo',
  'src',
  'internal',
  'fallback',
  'generated.ts',
);

const ROBOTO_COMMIT = '38062f4b4a0be4346d07a928408da21602545e9e';

interface TableEntry {
  readonly offset: number;
  readonly length: number;
}

interface ParsedSfntFace {
  readonly faceIndex: number;
  readonly unitsPerEm: number;
  readonly weightClass: number | null;
  readonly fullName: string | null;
  readonly fullNameKo: string | null;
  readonly fullNameJa: string | null;
  readonly postscriptName: string | null;
  readonly version: string | null;
  readonly advanceOf: (cp: number) => number | null;
}

function readTag(buf: Uint8Array, offset: number): string {
  return String.fromCharCode(
    buf[offset] ?? 0,
    buf[offset + 1] ?? 0,
    buf[offset + 2] ?? 0,
    buf[offset + 3] ?? 0,
  );
}

function decodeUtf16Be(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const codeUnit = ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0);
    out += String.fromCharCode(codeUnit);
  }
  return out;
}

function decodeMacRoman(bytes: Uint8Array): string {
  // Sufficient for ASCII full/PostScript names on platform 1.
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function parseSfntAt(buf: Uint8Array, faceOffset: number, faceIndex: number): ParsedSfntFace {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const numTables = view.getUint16(faceOffset + 4, false);
  const tables = new Map<string, TableEntry>();
  for (let i = 0; i < numTables; i += 1) {
    const rec = faceOffset + 12 + i * 16;
    const tag = readTag(buf, rec);
    const offset = view.getUint32(rec + 8, false);
    const length = view.getUint32(rec + 12, false);
    tables.set(tag, { offset, length });
  }

  const head = tables.get('head');
  const hhea = tables.get('hhea');
  const hmtx = tables.get('hmtx');
  const maxp = tables.get('maxp');
  const cmap = tables.get('cmap');
  if (!head || !hhea || !hmtx || !maxp || !cmap) {
    throw new Error(`SFNT face ${faceIndex} missing required tables.`);
  }

  const unitsPerEm = view.getUint16(head.offset + 18, false);
  const numberOfHMetrics = view.getUint16(hhea.offset + 34, false);
  const numGlyphs = view.getUint16(maxp.offset + 4, false);

  const os2 = tables.get('OS/2');
  const weightClass =
    os2 !== undefined && os2.length >= 6 ? view.getUint16(os2.offset + 4, false) : null;

  // Parse `name` table for ID 4 (Full Name), ID 5 (Version), ID 6 (PostScript Name).
  let fullEn: string | null = null;
  let fullFallback: string | null = null;
  let fullKo: string | null = null;
  let fullJa: string | null = null;
  let psEn: string | null = null;
  let psFallback: string | null = null;
  let verEn: string | null = null;
  let verFallback: string | null = null;

  const nameTable = tables.get('name');
  if (nameTable !== undefined) {
    const count = view.getUint16(nameTable.offset + 2, false);
    const stringOffset = nameTable.offset + view.getUint16(nameTable.offset + 4, false);
    for (let i = 0; i < count; i += 1) {
      const rec = nameTable.offset + 6 + i * 12;
      const platformId = view.getUint16(rec, false);
      const encodingId = view.getUint16(rec + 2, false);
      const languageId = view.getUint16(rec + 4, false);
      const nameId = view.getUint16(rec + 6, false);
      const len = view.getUint16(rec + 8, false);
      const off = view.getUint16(rec + 10, false);
      if (nameId !== 4 && nameId !== 5 && nameId !== 6) {
        continue;
      }
      const rawBytes = buf.subarray(stringOffset + off, stringOffset + off + len);
      let text: string;
      if (platformId === 3 || platformId === 0) {
        text = decodeUtf16Be(rawBytes);
      } else if (platformId === 1 && encodingId === 0) {
        text = decodeMacRoman(rawBytes);
      } else {
        continue;
      }
      text = text.replaceAll('\0', '').trim();
      if (text.length === 0) {
        continue;
      }
      const isWinEn = platformId === 3 && languageId === 0x0409;
      const isWinKo = platformId === 3 && languageId === 0x0412;
      const isWinJa = platformId === 3 && languageId === 0x0411;
      const isNeutralEn =
        (platformId === 1 && languageId === 0) || (platformId === 0 && languageId === 0);

      if (nameId === 4) {
        if (isWinEn && fullEn === null) fullEn = text;
        else if (isWinKo && fullKo === null) fullKo = text;
        else if (isWinJa && fullJa === null) fullJa = text;
        else if (isNeutralEn && fullFallback === null) fullFallback = text;
      } else if (nameId === 6) {
        if (isWinEn && psEn === null) psEn = text;
        else if (isNeutralEn && psFallback === null) psFallback = text;
      } else if (nameId === 5) {
        if (isWinEn && verEn === null) verEn = text;
        else if (isNeutralEn && verFallback === null) verFallback = text;
      }
    }
  }

  // Parse `cmap`: prefer Format 12 (Unicode full), fallback to Format 4 (BMP).
  const cmapNumSubtables = view.getUint16(cmap.offset + 2, false);
  let fmt12Offset: number | null = null;
  let fmt4Offset: number | null = null;
  for (let i = 0; i < cmapNumSubtables; i += 1) {
    const rec = cmap.offset + 4 + i * 8;
    const platformId = view.getUint16(rec, false);
    const encodingId = view.getUint16(rec + 2, false);
    const subOffset = cmap.offset + view.getUint32(rec + 4, false);
    const format = view.getUint16(subOffset, false);
    const isUnicode =
      platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10));
    if (!isUnicode) {
      continue;
    }
    if (format === 12 && fmt12Offset === null) {
      fmt12Offset = subOffset;
    } else if (format === 4 && fmt4Offset === null) {
      fmt4Offset = subOffset;
    }
  }

  const mapCodepoint = (cp: number): number | null => {
    if (fmt12Offset !== null) {
      const nGroups = view.getUint32(fmt12Offset + 12, false);
      let lo = 0;
      let hi = nGroups - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const gOff = fmt12Offset + 16 + mid * 12;
        const start = view.getUint32(gOff, false);
        const end = view.getUint32(gOff + 4, false);
        if (cp < start) {
          hi = mid - 1;
        } else if (cp > end) {
          lo = mid + 1;
        } else {
          const startGid = view.getUint32(gOff + 8, false);
          return startGid + (cp - start);
        }
      }
      return null;
    }
    if (fmt4Offset !== null && cp <= 0xffff) {
      const segCount = view.getUint16(fmt4Offset + 6, false) >>> 1;
      const endCodesOff = fmt4Offset + 14;
      const startCodesOff = endCodesOff + segCount * 2 + 2;
      const idDeltasOff = startCodesOff + segCount * 2;
      const idRangeOffsetsOff = idDeltasOff + segCount * 2;
      for (let i = 0; i < segCount; i += 1) {
        const endCode = view.getUint16(endCodesOff + i * 2, false);
        if (cp > endCode) continue;
        const startCode = view.getUint16(startCodesOff + i * 2, false);
        if (cp < startCode) return null;
        const idDelta = view.getInt16(idDeltasOff + i * 2, false);
        const rangeOffsetPos = idRangeOffsetsOff + i * 2;
        const idRangeOffset = view.getUint16(rangeOffsetPos, false);
        if (idRangeOffset === 0) {
          const gid = (cp + idDelta) & 0xffff;
          return gid === 0 ? null : gid;
        }
        const glyphIdAddr = rangeOffsetPos + idRangeOffset + (cp - startCode) * 2;
        const rawGid = view.getUint16(glyphIdAddr, false);
        if (rawGid === 0) return null;
        return (rawGid + idDelta) & 0xffff;
      }
    }
    return null;
  };

  const advanceOf = (cp: number): number | null => {
    const gid = mapCodepoint(cp);
    if (gid === null || gid === 0 || gid >= numGlyphs) {
      return null;
    }
    if (gid < numberOfHMetrics) {
      return view.getUint16(hmtx.offset + gid * 4, false);
    }
    return view.getUint16(hmtx.offset + (numberOfHMetrics - 1) * 4, false);
  };

  return {
    faceIndex,
    unitsPerEm,
    weightClass,
    fullName: fullEn ?? fullFallback,
    fullNameKo: fullKo,
    fullNameJa: fullJa,
    postscriptName: psEn ?? psFallback,
    version: verEn ?? verFallback,
    advanceOf,
  };
}

function parseFontFile(buf: Uint8Array): ParsedSfntFace[] {
  const tag = readTag(buf, 0);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (tag === 'ttcf') {
    const numFonts = view.getUint32(8, false);
    const faces: ParsedSfntFace[] = [];
    for (let i = 0; i < numFonts; i += 1) {
      const offset = view.getUint32(12 + i * 4, false);
      faces.push(parseSfntAt(buf, offset, i));
    }
    return faces;
  }
  return [parseSfntAt(buf, 0, 0)];
}

async function fetchOrReadCachedRoboto(fileName: string): Promise<Uint8Array> {
  await mkdir(cacheDir, { recursive: true });
  const localPath = path.join(cacheDir, `${ROBOTO_COMMIT.slice(0, 12)}-${fileName}`);
  if (existsSync(localPath)) {
    return new Uint8Array(await readFile(localPath));
  }
  const url = `https://raw.githubusercontent.com/googlefonts/roboto-2/${ROBOTO_COMMIT}/src/hinted/${fileName}`;
  console.log(`Downloading ${url}...`);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  await writeFile(localPath, bytes);
  return bytes;
}

interface TargetSpec {
  readonly familyId: string;
  readonly displayName: string;
  readonly weight: number;
  readonly style: 'normal' | 'italic';
  readonly groups: readonly ScriptGroup[];
  readonly source:
    | {
        readonly kind: 'file';
        readonly filePath: string;
        readonly matchPs: string;
        readonly sourceLabel: string;
      }
    | { readonly kind: 'roboto'; readonly fileName: string; readonly matchPs: string };
  readonly extraLocalNames?: readonly string[];
}

const TARGETS: readonly TargetSpec[] = [
  // Korean
  {
    familyId: 'apple-sd-gothic-neo',
    displayName: 'Apple SD Gothic Neo',
    weight: 400,
    style: 'normal',
    groups: ['ko', 'latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/AppleSDGothicNeo.ttc',
      matchPs: 'AppleSDGothicNeo-Regular',
      sourceLabel: 'macOS AppleSDGothicNeo.ttc',
    },
  },
  {
    familyId: 'apple-sd-gothic-neo',
    displayName: 'Apple SD Gothic Neo',
    weight: 700,
    style: 'normal',
    groups: ['ko', 'latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/AppleSDGothicNeo.ttc',
      matchPs: 'AppleSDGothicNeo-Bold',
      sourceLabel: 'macOS AppleSDGothicNeo.ttc',
    },
  },
  {
    familyId: 'malgun-gothic',
    displayName: 'Malgun Gothic',
    weight: 400,
    style: 'normal',
    groups: ['ko', 'latin'],
    source: {
      kind: 'file',
      filePath: '/Applications/Microsoft Word.app/Contents/Resources/DFonts/malgun.ttf',
      matchPs: 'MalgunGothic',
      sourceLabel: 'Microsoft malgun.ttf',
    },
    extraLocalNames: ['맑은 고딕'],
  },
  {
    familyId: 'malgun-gothic',
    displayName: 'Malgun Gothic',
    weight: 700,
    style: 'normal',
    groups: ['ko', 'latin'],
    source: {
      kind: 'file',
      filePath: '/Applications/Microsoft Word.app/Contents/Resources/DFonts/malgunbd.ttf',
      matchPs: 'MalgunGothicBold',
      sourceLabel: 'Microsoft malgunbd.ttf',
    },
    extraLocalNames: ['맑은 고딕 Bold', '맑은 고딕 굵게'],
  },
  // Latin
  {
    familyId: 'arial',
    displayName: 'Arial',
    weight: 400,
    style: 'normal',
    groups: ['latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/Supplemental/Arial.ttf',
      matchPs: 'ArialMT',
      sourceLabel: 'macOS Supplemental Arial.ttf',
    },
  },
  {
    familyId: 'arial',
    displayName: 'Arial',
    weight: 700,
    style: 'normal',
    groups: ['latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
      matchPs: 'Arial-BoldMT',
      sourceLabel: 'macOS Supplemental Arial Bold.ttf',
    },
  },
  {
    familyId: 'arial',
    displayName: 'Arial',
    weight: 400,
    style: 'italic',
    groups: ['latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/Supplemental/Arial Italic.ttf',
      matchPs: 'Arial-ItalicMT',
      sourceLabel: 'macOS Supplemental Arial Italic.ttf',
    },
  },
  {
    familyId: 'arial',
    displayName: 'Arial',
    weight: 700,
    style: 'italic',
    groups: ['latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/Supplemental/Arial Bold Italic.ttf',
      matchPs: 'Arial-BoldItalicMT',
      sourceLabel: 'macOS Supplemental Arial Bold Italic.ttf',
    },
  },
  {
    familyId: 'helvetica',
    displayName: 'Helvetica',
    weight: 400,
    style: 'normal',
    groups: ['latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/Helvetica.ttc',
      matchPs: 'Helvetica',
      sourceLabel: 'macOS Helvetica.ttc',
    },
  },
  {
    familyId: 'helvetica',
    displayName: 'Helvetica',
    weight: 700,
    style: 'normal',
    groups: ['latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/Helvetica.ttc',
      matchPs: 'Helvetica-Bold',
      sourceLabel: 'macOS Helvetica.ttc',
    },
  },
  {
    familyId: 'helvetica',
    displayName: 'Helvetica',
    weight: 400,
    style: 'italic',
    groups: ['latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/Helvetica.ttc',
      matchPs: 'Helvetica-Oblique',
      sourceLabel: 'macOS Helvetica.ttc',
    },
  },
  {
    familyId: 'helvetica',
    displayName: 'Helvetica',
    weight: 700,
    style: 'italic',
    groups: ['latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/Helvetica.ttc',
      matchPs: 'Helvetica-BoldOblique',
      sourceLabel: 'macOS Helvetica.ttc',
    },
  },
  {
    familyId: 'roboto',
    displayName: 'Roboto',
    weight: 400,
    style: 'normal',
    groups: ['latin'],
    source: { kind: 'roboto', fileName: 'Roboto-Regular.ttf', matchPs: 'Roboto-Regular' },
    extraLocalNames: ['Roboto'],
  },
  {
    familyId: 'roboto',
    displayName: 'Roboto',
    weight: 700,
    style: 'normal',
    groups: ['latin'],
    source: { kind: 'roboto', fileName: 'Roboto-Bold.ttf', matchPs: 'Roboto-Bold' },
  },
  {
    familyId: 'roboto',
    displayName: 'Roboto',
    weight: 400,
    style: 'italic',
    groups: ['latin'],
    source: { kind: 'roboto', fileName: 'Roboto-Italic.ttf', matchPs: 'Roboto-Italic' },
  },
  {
    familyId: 'roboto',
    displayName: 'Roboto',
    weight: 700,
    style: 'italic',
    groups: ['latin'],
    source: { kind: 'roboto', fileName: 'Roboto-BoldItalic.ttf', matchPs: 'Roboto-BoldItalic' },
  },
  // Japanese
  {
    familyId: 'hiragino-sans',
    displayName: 'Hiragino Sans',
    weight: 400,
    style: 'normal',
    groups: ['ja', 'latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc',
      matchPs: 'HiraginoSans-W3',
      sourceLabel: 'macOS Hiragino Sans W3.ttc',
    },
  },
  {
    familyId: 'hiragino-sans',
    displayName: 'Hiragino Sans',
    weight: 700,
    style: 'normal',
    groups: ['ja', 'latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc',
      matchPs: 'HiraginoSans-W6',
      sourceLabel: 'macOS Hiragino Sans W6.ttc',
    },
  },
  {
    familyId: 'hiragino-kaku-pron',
    displayName: 'Hiragino Kaku Gothic ProN',
    weight: 400,
    style: 'normal',
    groups: ['ja', 'latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc',
      matchPs: 'HiraKakuProN-W3',
      sourceLabel: 'macOS Hiragino Sans W3.ttc',
    },
  },
  {
    familyId: 'hiragino-kaku-pron',
    displayName: 'Hiragino Kaku Gothic ProN',
    weight: 700,
    style: 'normal',
    groups: ['ja', 'latin'],
    source: {
      kind: 'file',
      filePath: '/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc',
      matchPs: 'HiraKakuProN-W6',
      sourceLabel: 'macOS Hiragino Sans W6.ttc',
    },
  },
  {
    familyId: 'yu-gothic',
    displayName: 'Yu Gothic',
    weight: 400,
    style: 'normal',
    groups: ['ja', 'latin'],
    source: {
      kind: 'file',
      filePath: '/Applications/Microsoft Word.app/Contents/Resources/DFonts/YuGothR.ttc',
      matchPs: 'YuGothic-Regular',
      sourceLabel: 'Microsoft YuGothR.ttc',
    },
  },
  {
    familyId: 'yu-gothic',
    displayName: 'Yu Gothic',
    weight: 700,
    style: 'normal',
    groups: ['ja', 'latin'],
    source: {
      kind: 'file',
      filePath: '/Applications/Microsoft Word.app/Contents/Resources/DFonts/YuGothB.ttc',
      matchPs: 'YuGothic-Bold',
      sourceLabel: 'Microsoft YuGothB.ttc',
    },
  },
  {
    familyId: 'meiryo',
    displayName: 'Meiryo',
    weight: 400,
    style: 'normal',
    groups: ['ja', 'latin'],
    source: {
      kind: 'file',
      filePath: '/Applications/Microsoft Word.app/Contents/Resources/DFonts/meiryo.ttc',
      matchPs: 'Meiryo',
      sourceLabel: 'Microsoft meiryo.ttc',
    },
  },
  {
    familyId: 'meiryo',
    displayName: 'Meiryo',
    weight: 700,
    style: 'normal',
    groups: ['ja', 'latin'],
    source: {
      kind: 'file',
      filePath: '/Applications/Microsoft Word.app/Contents/Resources/DFonts/meiryob.ttc',
      matchPs: 'Meiryo-Bold',
      sourceLabel: 'Microsoft meiryob.ttc',
    },
  },
];

async function main(): Promise<void> {
  const fileCache = new Map<
    string,
    { readonly sha256: string; readonly faces: readonly ParsedSfntFace[] }
  >();

  async function loadFaces(spec: TargetSpec['source']) {
    const key = spec.kind === 'file' ? spec.filePath : `roboto:${spec.fileName}`;
    const existing = fileCache.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const bytes =
      spec.kind === 'file'
        ? new Uint8Array(await readFile(spec.filePath))
        : await fetchOrReadCachedRoboto(spec.fileName);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const faces = parseFontFile(bytes);
    const entry = { sha256, faces };
    fileCache.set(key, entry);
    return entry;
  }

  const records: string[] = [];
  const provenanceLines: string[] = [];

  for (const target of TARGETS) {
    const { sha256, faces } = await loadFaces(target.source);
    const face = faces.find((f) => f.postscriptName === target.source.matchPs);
    if (face === undefined) {
      const available = faces
        .map((f) => `${f.faceIndex}:${f.postscriptName ?? '?'} (${f.fullName ?? '?'})`)
        .join(', ');
      throw new Error(
        `Could not find PostScript name "${target.source.matchPs}" for ${target.familyId}. Available: ${available}`,
      );
    }

    const localNamesSet = new Set<string>();
    if (face.fullName !== null) localNamesSet.add(face.fullName);
    if (face.postscriptName !== null) localNamesSet.add(face.postscriptName);
    if (face.fullNameKo !== null) localNamesSet.add(face.fullNameKo);
    if (face.fullNameJa !== null) localNamesSet.add(face.fullNameJa);
    for (const extra of target.extraLocalNames ?? []) {
      localNamesSet.add(extra);
    }
    const localNames = Array.from(localNamesSet);
    const advances = CALIBRATION_CODEPOINTS.map((cp) => face.advanceOf(cp));
    const mappedCount = advances.filter((v) => v !== null).length;

    const sourceLabel =
      target.source.kind === 'file'
        ? target.source.sourceLabel
        : `googlefonts/roboto-2@${ROBOTO_COMMIT.slice(0, 12)}/${target.source.fileName}`;
    provenanceLines.push(
      `// - ${target.familyId} (${target.weight} ${target.style}): ${sourceLabel} [face ${face.faceIndex}, upm=${face.unitsPerEm}, mapped=${mappedCount}/${CALIBRATION_CODEPOINTS.length}, ps=${face.postscriptName}, ver=${face.version ?? 'unknown'}, sha256=${sha256.slice(0, 16)}]`,
    );

    records.push(
      `  {\n` +
        `    familyId: ${JSON.stringify(target.familyId)},\n` +
        `    displayName: ${JSON.stringify(target.displayName)},\n` +
        `    localNames: ${JSON.stringify(localNames)},\n` +
        `    weight: ${target.weight},\n` +
        `    style: ${JSON.stringify(target.style)},\n` +
        `    unitsPerEm: ${face.unitsPerEm},\n` +
        `    groups: ${JSON.stringify(target.groups)},\n` +
        `    advances: [${advances.map((v) => (v === null ? 'null' : String(v))).join(', ')}],\n` +
        `  },`,
    );
  }

  const output = [
    '// AUTO-GENERATED by scripts/generate-fallback-presets.mts — DO NOT EDIT MANUALLY.',
    '//',
    `// Calibration sample revision: ${SAMPLE_REVISION} (${CALIBRATION_CODEPOINTS.length} codepoints)`,
    '// Provenance:',
    ...provenanceLines,
    '',
    "import type { ScriptGroup } from './samples.ts';",
    '',
    'export interface BuiltinReferenceFace {',
    '  readonly familyId: string;',
    '  readonly displayName: string;',
    '  readonly localNames: readonly string[];',
    '  readonly weight: number;',
    "  readonly style: 'normal' | 'italic';",
    '  readonly unitsPerEm: number;',
    '  readonly groups: readonly ScriptGroup[];',
    '  readonly advances: readonly (number | null)[];',
    '}',
    '',
    'export const BUILTIN_REFERENCE_FACES: readonly BuiltinReferenceFace[] = [',
    ...records,
    '];',
    '',
  ].join('\n');

  await writeFile(outFile, output, 'utf8');
  console.log(`Generated ${outFile} (${TARGETS.length} reference faces).`);
}

await main();
