import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type * as Font from '../core/Font.ts';
import * as Woff2 from './Woff2.ts';

export const VERSION = '0.1.0';
const CACHE_SCHEMA_VERSION = 1;
const ENVELOPE_MAGIC_0 = 0x47; // 'G'
const ENVELOPE_MAGIC_1 = 0x4c; // 'L'
const ENVELOPE_MAGIC_2 = 0x59; // 'Y'
const ENVELOPE_MAGIC_3 = 0x46; // 'F'
const ENVELOPE_HEADER_BYTES = 9;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export type KeyInput = (
  | { readonly fontDigest: string; readonly fontBytes?: undefined }
  | { readonly fontBytes: Uint8Array; readonly fontDigest?: undefined }
) & {
  readonly codepoints: readonly number[];
  readonly format: Font.OutputFormat;
  readonly preserveAllFeatures: boolean;
  readonly extraFeatures: readonly string[];
  readonly woff2Encoder?: Woff2.EncoderConfig;
  readonly version?: string;
};

export type ReadResult =
  | { readonly status: 'hit'; readonly bytes: Uint8Array; readonly diagnostics: Font.Diagnostics }
  | { readonly status: 'miss' }
  | { readonly status: 'corrupted' };

export function hashBytes(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function resolveDir(cache: true | Font.CacheOptions): string {
  if (cache !== true && cache.dir !== undefined) {
    return path.resolve(cache.dir);
  }
  return path.resolve(process.cwd(), 'node_modules/.cache/glyfo');
}

export function computeKey(input: KeyInput): string {
  const fontHash = input.fontDigest ?? hashBytes(input.fontBytes);
  const cpSegment = Array.from(new Set(input.codepoints))
    .sort((a, b) => a - b)
    .map((cp) => cp.toString(16))
    .join(',');
  const optsSegment = JSON.stringify({
    ...(input.format === 'woff2' ? { encoder: input.woff2Encoder ?? Woff2.ENCODER_CONFIG } : {}),
    extraFeatures: Array.from(new Set(input.extraFeatures)).sort(),
    format: input.format,
    preserveAllFeatures: input.preserveAllFeatures,
  });
  const verSegment = `${CACHE_SCHEMA_VERSION}:${input.version ?? VERSION}`;
  return hashBytes(`${fontHash}\0${cpSegment}\0${optsSegment}\0${verSegment}`);
}

function isValidDiagnostics(value: unknown): value is Font.Diagnostics {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  const isNumber = (key: string): boolean =>
    typeof obj[key] === 'number' && Number.isFinite(obj[key]);
  const isBoolean = (key: string): boolean => typeof obj[key] === 'boolean';
  const isFormat = (key: string): boolean => obj[key] === 'woff2' || obj[key] === 'sfnt';
  const missingCodepoints = obj['missingCodepoints'];
  const warning = obj['warning'];

  return (
    isNumber('requestedCount') &&
    isNumber('excludedByFaceRangeCount') &&
    isNumber('matchedCount') &&
    isNumber('missingCount') &&
    isNumber('missingRatio') &&
    Array.isArray(missingCodepoints) &&
    missingCodepoints.every((cp) => typeof cp === 'number' && Number.isInteger(cp)) &&
    isBoolean('missingCodepointsTruncated') &&
    isNumber('mappedCount') &&
    isFormat('inputFormat') &&
    isFormat('outputFormat') &&
    isNumber('inputBytes') &&
    isNumber('decodedSfntBytes') &&
    isNumber('subsetSfntBytes') &&
    isNumber('outputBytes') &&
    isBoolean('emptySubset') &&
    (warning === null || typeof warning === 'string')
  );
}

async function bestEffortUnlink(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch {
    // Ignore cleanup errors on corrupted cache entries.
  }
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

export async function read(cacheDir: string, key: string): Promise<ReadResult> {
  const cachePath = path.join(cacheDir, `${key}.glyfo`);
  let raw: Buffer;
  try {
    raw = await readFile(cachePath);
  } catch (err) {
    if (isEnoent(err)) {
      return { status: 'miss' };
    }
    throw err;
  }

  if (
    raw.byteLength < ENVELOPE_HEADER_BYTES ||
    raw[0] !== ENVELOPE_MAGIC_0 ||
    raw[1] !== ENVELOPE_MAGIC_1 ||
    raw[2] !== ENVELOPE_MAGIC_2 ||
    raw[3] !== ENVELOPE_MAGIC_3 ||
    raw[4] !== CACHE_SCHEMA_VERSION
  ) {
    await bestEffortUnlink(cachePath);
    return { status: 'corrupted' };
  }

  const metaLen = raw.readUInt32BE(5);
  const metaEnd = ENVELOPE_HEADER_BYTES + metaLen;
  if (metaEnd > raw.byteLength) {
    await bestEffortUnlink(cachePath);
    return { status: 'corrupted' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decoder.decode(raw.subarray(ENVELOPE_HEADER_BYTES, metaEnd)));
  } catch {
    await bestEffortUnlink(cachePath);
    return { status: 'corrupted' };
  }

  if (!isValidDiagnostics(parsed)) {
    await bestEffortUnlink(cachePath);
    return { status: 'corrupted' };
  }

  const payload = raw.subarray(metaEnd);
  if (parsed.outputBytes !== payload.byteLength) {
    await bestEffortUnlink(cachePath);
    return { status: 'corrupted' };
  }

  if (!parsed.emptySubset) {
    const validMagic =
      parsed.outputFormat === 'woff2' ? Woff2.isWoff2(payload) : Woff2.isSfnt(payload);
    if (!validMagic) {
      await bestEffortUnlink(cachePath);
      return { status: 'corrupted' };
    }
  }

  const bytes = new Uint8Array(payload.byteLength);
  bytes.set(payload);

  return {
    status: 'hit',
    bytes,
    diagnostics: parsed,
  };
}

export async function write(
  cacheDir: string,
  key: string,
  bytes: Uint8Array,
  diagnostics: Font.Diagnostics,
): Promise<void> {
  await mkdir(cacheDir, { recursive: true });

  const metaBytes = utf8Encoder.encode(JSON.stringify(diagnostics));
  const envelope = Buffer.allocUnsafe(
    ENVELOPE_HEADER_BYTES + metaBytes.byteLength + bytes.byteLength,
  );
  envelope[0] = ENVELOPE_MAGIC_0;
  envelope[1] = ENVELOPE_MAGIC_1;
  envelope[2] = ENVELOPE_MAGIC_2;
  envelope[3] = ENVELOPE_MAGIC_3;
  envelope[4] = CACHE_SCHEMA_VERSION;
  envelope.writeUInt32BE(metaBytes.byteLength, 5);
  envelope.set(metaBytes, ENVELOPE_HEADER_BYTES);
  envelope.set(bytes, ENVELOPE_HEADER_BYTES + metaBytes.byteLength);

  const cachePath = path.join(cacheDir, `${key}.glyfo`);
  const tmpPath = `${cachePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;

  try {
    await writeFile(tmpPath, envelope);
    await rename(tmpPath, cachePath);
  } catch (err) {
    await bestEffortUnlink(tmpPath);
    throw err;
  }
}
