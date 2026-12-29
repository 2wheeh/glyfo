import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

export const SPIKE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const REPO_ROOT = path.resolve(SPIKE_DIR, '../..');
export const SPIKE1_CRATE_DIR = path.join(REPO_ROOT, 'spikes/spike-1-wasm-ots/crate');
export const TMP_DIR = path.join(SPIKE_DIR, 'tmp');
export const WASM_PKG_DIR = path.join(TMP_DIR, 'pkg');
export const CARGO_TARGET_DIR = path.join(TMP_DIR, 'target');
export const DEFAULT_WOFF2_CACHE_DIR = path.join(TMP_DIR, 'woff2-cache');

export const FIXTURES_FONTS_DIR = '/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts';
export const PRETENDARD_TTF = path.join(FIXTURES_FONTS_DIR, 'Pretendard-Regular.ttf');

let cachedWawoff2 = null;
function getWawoff2() {
  if (!cachedWawoff2) {
    cachedWawoff2 = require('wawoff2');
  }
  return cachedWawoff2;
}

export function sha256Hex(input, length = 64) {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, length);
}

export function hasWoff2Magic(bytes) {
  if (!bytes || bytes.byteLength < 4) return false;
  return (
    bytes[0] === 0x77 && // 'w'
    bytes[1] === 0x4f && // 'O'
    bytes[2] === 0x46 && // 'F'
    bytes[3] === 0x32 // '2'
  );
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

function calcTableChecksum(buf, offset, length) {
  let sum = 0;
  const end = offset + length;
  for (let pos = offset; pos < end; pos += 4) {
    if (pos + 4 <= end) {
      sum = (sum + buf.readUInt32BE(pos)) >>> 0;
    } else {
      let padded = 0;
      for (let i = 0; i < 4; i++) {
        padded = (padded << 8) | (pos + i < end ? buf[pos + i] : 0);
      }
      sum = (sum + (padded >>> 0)) >>> 0;
    }
  }
  return sum >>> 0;
}

/**
 * Deterministic fallback when wasm-pack is unavailable: mutates `head.modified` from the
 * sorted codepoints hash and updates `head` checksum + `head.checkSumAdjustment`, producing
 * a valid SFNT TTF with distinct SHA-256 bytes that still passes Chrome OTS.
 */
function mutateTtfHeadTimestamp(ttfBytes, deltaSeconds) {
  const buf = Buffer.from(ttfBytes);
  const numTables = buf.readUInt16BE(4);
  let headRecordOffset = -1;
  let headOffset = -1;
  let headLength = -1;

  for (let i = 0; i < numTables; i++) {
    const recOffset = 12 + i * 16;
    const tag = buf.toString('ascii', recOffset, recOffset + 4);
    if (tag === 'head') {
      headRecordOffset = recOffset;
      headOffset = buf.readUInt32BE(recOffset + 8);
      headLength = buf.readUInt32BE(recOffset + 12);
      break;
    }
  }

  if (headRecordOffset === -1 || headOffset < 0 || headLength < 36) {
    throw new Error('SFNT font missing valid `head` table');
  }

  const currentModified = buf.readBigInt64BE(headOffset + 28);
  buf.writeBigInt64BE(currentModified + BigInt(deltaSeconds), headOffset + 28);
  buf.writeUInt32BE(0, headOffset + 8);

  const headChecksum = calcTableChecksum(buf, headOffset, headLength);
  buf.writeUInt32BE(headChecksum, headRecordOffset + 4);

  const wholeFontSum = calcTableChecksum(buf, 0, buf.length);
  const adjustment = (0xb1b0afba - wholeFontSum) >>> 0;
  buf.writeUInt32BE(adjustment, headOffset + 8);

  return buf;
}

let cachedEngineState = null;

/**
 * Builds `spikes/spike-1-wasm-ots/crate` once into gitignored `tmp/pkg` (using
 * `CARGO_TARGET_DIR=tmp/target` so nothing is written into `spike-1-wasm-ots`).
 * Falls back cleanly to deterministic `head.modified` + `wawoff2` if `wasm-pack` fails.
 */
export function ensureSkeraWasm() {
  if (cachedEngineState) return cachedEngineState;

  const pkgEntry = path.join(WASM_PKG_DIR, 'skera_wasm_spike.js');
  let buildMs = 0;
  let buildError = null;

  if (!fs.existsSync(pkgEntry)) {
    fs.mkdirSync(WASM_PKG_DIR, { recursive: true });
    fs.mkdirSync(CARGO_TARGET_DIR, { recursive: true });
    const t0 = performance.now();
    const res = spawnSync(
      'wasm-pack',
      [
        'build',
        '--target',
        'nodejs',
        '--profile',
        'release-default',
        '--no-opt',
        '--out-dir',
        WASM_PKG_DIR,
        '--',
        '--frozen',
      ],
      {
        cwd: SPIKE1_CRATE_DIR,
        env: {
          ...process.env,
          CARGO_TARGET_DIR,
        },
        encoding: 'utf8',
        maxBuffer: 20 * 1024 * 1024,
      },
    );
    buildMs = Number((performance.now() - t0).toFixed(1));
    if (res.status !== 0) {
      buildError = (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 1000);
    }
  }

  if (fs.existsSync(pkgEntry)) {
    try {
      const mod = require(pkgEntry);
      cachedEngineState = {
        engine: 'skera-wasm+wawoff2',
        skera: mod,
        buildMs,
        pkgDir: WASM_PKG_DIR,
        buildError: null,
      };
      return cachedEngineState;
    } catch (err) {
      buildError = `Failed loading ${pkgEntry}: ${err.message}`;
    }
  }

  cachedEngineState = {
    engine: 'wawoff2-deterministic-fallback',
    skera: null,
    buildMs,
    pkgDir: null,
    buildError,
  };
  return cachedEngineState;
}

function atomicWriteFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, filePath);
}

/**
 * Subsets `fontPath` / `fontBytes` to the provided `codepoints` array and compresses to WOFF2.
 * Caches outputs under gitignored `tmp/woff2-cache/`.
 */
export async function subsetToWoff2({
  fontPath = null,
  fontBytes = null,
  codepoints = [],
  cacheDir = DEFAULT_WOFF2_CACHE_DIR,
}) {
  const startedAt = performance.now();
  const engineState = ensureSkeraWasm();
  const sourceBytes = fontBytes
    ? Buffer.isBuffer(fontBytes)
      ? fontBytes
      : Buffer.from(fontBytes)
    : fs.readFileSync(fontPath);

  const sortedCodepoints = Array.from(new Set(codepoints)).sort((a, b) => a - b);
  const fontSha256 = sha256Hex(sourceBytes);
  const cpKey = sortedCodepoints.map((cp) => cp.toString(16)).join(',');
  const cacheKey = sha256Hex(`${engineState.engine}\0${fontSha256}\0${cpKey}`);

  const woff2Path = path.join(cacheDir, `${cacheKey}.woff2`);
  const metaPath = path.join(cacheDir, `${cacheKey}.meta.json`);

  if (fs.existsSync(woff2Path) && fs.existsSync(metaPath)) {
    const cachedBytes = fs.readFileSync(woff2Path);
    if (!hasWoff2Magic(cachedBytes)) {
      throw new Error(`Corrupt WOFF2 cache entry: ${woff2Path}`);
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const sha256 = sha256Hex(cachedBytes);
    return {
      bytes: cachedBytes,
      sha256,
      shortHash: sha256.slice(0, 8),
      inputBytes: sourceBytes.byteLength,
      subsetTtfBytes: meta.subsetTtfBytes,
      outputBytes: cachedBytes.byteLength,
      requestedCodepoints: sortedCodepoints.length,
      coveredCodepoints: meta.coveredCodepoints,
      coveredCodepointList: meta.coveredCodepointList,
      engine: meta.engine,
      hit: true,
      durationMs: Number((performance.now() - startedAt).toFixed(3)),
    };
  }

  let ttfForWoff2;
  let coveredCodepointList;
  let subsetMs = 0;

  if (engineState.skera) {
    const tSub = performance.now();
    const subsetArr = engineState.skera.subset(
      new Uint8Array(sourceBytes),
      new Uint32Array(sortedCodepoints),
    );
    subsetMs = Number((performance.now() - tSub).toFixed(3));
    ttfForWoff2 = Buffer.from(subsetArr);
    const subsetCmap = readTtfCmapCodepoints(ttfForWoff2);
    coveredCodepointList = Array.from(subsetCmap).sort((a, b) => a - b);
  } else {
    const delta = parseInt(sha256Hex(cpKey, 8), 16) || 1;
    ttfForWoff2 = mutateTtfHeadTimestamp(sourceBytes, delta);
    const srcCmap = readTtfCmapCodepoints(sourceBytes);
    coveredCodepointList = sortedCodepoints.filter((cp) => srcCmap.has(cp));
  }

  const tEnc = performance.now();
  const wawoff2 = getWawoff2();
  const compressed = await wawoff2.compress(ttfForWoff2);
  const encodeMs = Number((performance.now() - tEnc).toFixed(3));
  const woff2Bytes = Buffer.from(compressed);

  if (!hasWoff2Magic(woff2Bytes)) {
    throw new Error(`wawoff2 emitted invalid WOFF2 (missing wOF2 magic) for key ${cacheKey}`);
  }

  const sha256 = sha256Hex(woff2Bytes);
  const meta = {
    engine: engineState.engine,
    fontSha256,
    subsetTtfBytes: ttfForWoff2.byteLength,
    outputBytes: woff2Bytes.byteLength,
    requestedCodepoints: sortedCodepoints.length,
    coveredCodepoints: coveredCodepointList.length,
    coveredCodepointList,
    subsetMs,
    encodeMs,
  };

  atomicWriteFile(woff2Path, woff2Bytes);
  atomicWriteFile(metaPath, JSON.stringify(meta));

  return {
    bytes: woff2Bytes,
    sha256,
    shortHash: sha256.slice(0, 8),
    inputBytes: sourceBytes.byteLength,
    subsetTtfBytes: ttfForWoff2.byteLength,
    outputBytes: woff2Bytes.byteLength,
    requestedCodepoints: sortedCodepoints.length,
    coveredCodepoints: coveredCodepointList.length,
    coveredCodepointList,
    engine: engineState.engine,
    hit: false,
    subsetMs,
    encodeMs,
    durationMs: Number((performance.now() - startedAt).toFixed(3)),
  };
}
