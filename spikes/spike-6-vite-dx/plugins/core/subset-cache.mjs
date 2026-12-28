import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

export const FIXTURES_DIR = '/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts';
export const PRETENDARD_TTF = path.join(FIXTURES_DIR, 'Pretendard-Regular.ttf');
export const DEFAULT_PLUGIN_VERSION = '0.1.0-spike6';
export const SPIKE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DEFAULT_CACHE_DIR = path.join(SPIKE_DIR, 'node_modules/.cache/skera-wasm');

let cachedWawoff2 = null;
function getWawoff2() {
  if (!cachedWawoff2) {
    cachedWawoff2 = require('wawoff2');
  }
  return cachedWawoff2;
}

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function canonicalJson(value) {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    const entries = [];
    for (const key of keys) {
      if (value[key] === undefined) continue;
      entries.push(`${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    }
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

export function normalizeCodepoints(codepoints) {
  if (!codepoints) return 'ALL';
  const arr = Array.from(codepoints);
  if (arr.length === 0) return 'ALL';
  const uniqueSorted = Array.from(new Set(arr)).sort((a, b) => a - b);
  return uniqueSorted.map((cp) => cp.toString(16)).join(',');
}

export function computeCacheKey({
  fontBytes,
  codepoints = null,
  pluginOptions = {},
  pluginVersion = DEFAULT_PLUGIN_VERSION,
}) {
  const fontBytesHash = sha256Hex(fontBytes);
  const cpSegment = normalizeCodepoints(codepoints);
  const optsSegment = canonicalJson(pluginOptions ?? {});
  const verSegment = String(pluginVersion ?? DEFAULT_PLUGIN_VERSION);
  const key = sha256Hex(`${fontBytesHash}\0${cpSegment}\0${optsSegment}\0${verSegment}`);
  return {
    key,
    fontBytesHash,
    cpSegment,
    optsSegment,
    verSegment,
  };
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

export async function subsetAndCacheFont({
  fontPath,
  fontBytes,
  codepoints = null,
  pluginOptions = {},
  pluginVersion = DEFAULT_PLUGIN_VERSION,
  cacheDir = DEFAULT_CACHE_DIR,
}) {
  const startedAt = performance.now();
  const sourceBytes = fontBytes
    ? Buffer.isBuffer(fontBytes)
      ? fontBytes
      : Buffer.from(fontBytes)
    : fs.readFileSync(fontPath);

  const { key, fontBytesHash } = computeCacheKey({
    fontBytes: sourceBytes,
    codepoints,
    pluginOptions,
    pluginVersion,
  });
  const cachePath = path.join(cacheDir, `${key}.woff2`);

  if (fs.existsSync(cachePath)) {
    const cachedBytes = fs.readFileSync(cachePath);
    const validWoff2Magic = hasWoff2Magic(cachedBytes);
    if (!validWoff2Magic) {
      throw new Error(`Corrupted WOFF2 cache entry (invalid magic): ${cachePath}`);
    }
    const durationMs = performance.now() - startedAt;
    return {
      key,
      fontBytesHash,
      cachePath,
      hit: true,
      durationMs,
      encodeMs: 0,
      bytes: cachedBytes,
      inputBytes: sourceBytes.byteLength,
      outputBytes: cachedBytes.byteLength,
      validWoff2Magic,
    };
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const encodeStartedAt = performance.now();
  const wawoff2 = getWawoff2();
  const compressed = await wawoff2.compress(sourceBytes);
  const encodeMs = performance.now() - encodeStartedAt;
  const outputBuffer = Buffer.from(compressed);

  const validWoff2Magic = hasWoff2Magic(outputBuffer);
  if (!validWoff2Magic) {
    throw new Error('wawoff2 produced output without wOF2 magic header');
  }

  const tmpPath = `${cachePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmpPath, outputBuffer);
  fs.renameSync(tmpPath, cachePath);

  const durationMs = performance.now() - startedAt;
  return {
    key,
    fontBytesHash,
    cachePath,
    hit: false,
    durationMs,
    encodeMs,
    bytes: outputBuffer,
    inputBytes: sourceBytes.byteLength,
    outputBytes: outputBuffer.byteLength,
    validWoff2Magic,
  };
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
 * Mutates the OpenType `head.modified` timestamp and updates both the `head`
 * table directory checksum and `head.checkSumAdjustment`, producing a valid
 * SFNT TTF with a distinct SHA-256 hash derived strictly from the input font.
 */
export function mutateTtfHeadTimestamp(ttfBytes, deltaSeconds = 1) {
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

  // head.modified is an 8-byte signed big-endian LONGDATETIME at offset 28
  const currentModified = buf.readBigInt64BE(headOffset + 28);
  buf.writeBigInt64BE(currentModified + BigInt(deltaSeconds), headOffset + 28);

  // Zero checkSumAdjustment (offset 8) before recomputing checksums
  buf.writeUInt32BE(0, headOffset + 8);

  const headChecksum = calcTableChecksum(buf, headOffset, headLength);
  buf.writeUInt32BE(headChecksum, headRecordOffset + 4);

  const wholeFontSum = calcTableChecksum(buf, 0, buf.length);
  const adjustment = (0xb1b0afba - wholeFontSum) >>> 0;
  buf.writeUInt32BE(adjustment, headOffset + 8);

  return buf;
}

export function createDevFontMiddleware(fontMap, getBase, onRequest) {
  return function skeraDevFontMiddleware(req, res, next) {
    const reqUrl = (req.url || '').split('?')[0];
    const base = normalizeBasePrefix(getBase ? getBase() : '/');
    const marker = `${base}@skera-fonts/`;
    let rel = null;
    if (reqUrl.startsWith(marker)) {
      rel = reqUrl.slice(marker.length);
    } else if (reqUrl.startsWith('/@skera-fonts/')) {
      rel = reqUrl.slice('/@skera-fonts/'.length);
    }
    if (!rel) {
      return next();
    }

    const startedAt = performance.now();
    const token = rel.replace(/\.(ttf|otf|woff2)$/i, '');
    const entry = fontMap.get(token);
    if (!entry || !fs.existsSync(entry.fontPath)) {
      return next();
    }

    const ext = path.extname(entry.fontPath).toLowerCase();
    const contentType =
      ext === '.otf' ? 'font/otf' : ext === '.woff2' ? 'font/woff2' : 'font/ttf';
    const data = fs.readFileSync(entry.fontPath);
    res.statusCode = 200;
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(data.byteLength));
    res.setHeader('Cache-Control', 'no-store');
    res.end(data);

    if (onRequest) {
      onRequest({
        token,
        url: req.url,
        bytes: data.byteLength,
        durationMs: performance.now() - startedAt,
      });
    }
  };
}

export function normalizeBasePrefix(base) {
  if (!base || base === './' || base === '.') {
    return '/';
  }
  let out = base;
  if (!out.startsWith('/')) {
    out = `/${out}`;
  }
  if (!out.endsWith('/')) {
    out = `${out}/`;
  }
  return out;
}
