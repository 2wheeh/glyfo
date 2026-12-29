import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants } from 'node:zlib';

const brotliCompressAsync = promisify(brotliCompress);

export interface EncoderConfig {
  readonly revision: number;
  readonly backend: 'node-brotli';
  readonly quality: number;
  readonly mode: 'font';
  readonly transform: 'glyf-loca-v1';
}

export const ENCODER_CONFIG: EncoderConfig = {
  revision: 1,
  backend: 'node-brotli',
  quality: 10,
  mode: 'font',
  transform: 'glyf-loca-v1',
};

export interface PreparedWoff2 {
  readonly headerAndDir: Uint8Array;
  readonly transformedTables: Uint8Array;
}

interface RawWoff2PrepModule {
  readonly HEAPU8: Uint8Array;
  readonly HEAPU32: Uint32Array;
  _malloc(size: number): number;
  _free(ptr: number): void;
  _glyfo_prepare_woff2(dataPtr: number, length: number): number;
  _glyfo_prepare_result_free(resultPtr: number): void;
}

interface RawWoff2PrepFactoryModule {
  default(options: { readonly wasmBinary: Uint8Array }): Promise<RawWoff2PrepModule>;
}

let woff2PrepPromise: Promise<RawWoff2PrepModule> | undefined;

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

function resolvePrepWasmPaths(): { readonly jsUrl: URL; readonly wasmUrl: URL } {
  const candidates: readonly { readonly jsUrl: URL; readonly wasmUrl: URL }[] = [
    {
      jsUrl: new URL('./wasm/woff2_prep.mjs', import.meta.url),
      wasmUrl: new URL('./wasm/woff2_prep.wasm', import.meta.url),
    },
    {
      jsUrl: new URL('../../../../native/woff2-prep/pkg/woff2_prep.mjs', import.meta.url),
      wasmUrl: new URL('../../../../native/woff2-prep/pkg/woff2_prep.wasm', import.meta.url),
    },
  ];

  for (const candidate of candidates) {
    if (
      existsSync(fileURLToPath(candidate.jsUrl)) &&
      existsSync(fileURLToPath(candidate.wasmUrl))
    ) {
      return candidate;
    }
  }

  throw new Error('Compiled woff2-prep WASM artifact not found. Run "pnpm build:wasm" first.');
}

async function loadPrepModule(): Promise<RawWoff2PrepModule> {
  if (woff2PrepPromise === undefined) {
    woff2PrepPromise = (async (): Promise<RawWoff2PrepModule> => {
      const { jsUrl, wasmUrl } = resolvePrepWasmPaths();
      const [factoryMod, wasmBytes] = await Promise.all([
        import(/* @vite-ignore */ jsUrl.href) as Promise<RawWoff2PrepFactoryModule>,
        readFile(wasmUrl),
      ]);
      return await factoryMod.default({ wasmBinary: wasmBytes });
    })().catch((err: unknown) => {
      woff2PrepPromise = undefined;
      throw toError(err);
    });
  }
  return woff2PrepPromise;
}

export function isWoff2(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x77 && // 'w'
    bytes[1] === 0x4f && // 'O'
    bytes[2] === 0x46 && // 'F'
    bytes[3] === 0x32 // '2'
  );
}

export function isSfnt(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) {
    return false;
  }
  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  const b3 = bytes[3];

  // TrueType 0x00010000
  if (b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) {
    return true;
  }
  // 'OTTO' (CFF/CFF2)
  if (b0 === 0x4f && b1 === 0x54 && b2 === 0x54 && b3 === 0x4f) {
    return true;
  }
  // 'true' (Apple TrueType)
  if (b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65) {
    return true;
  }
  // 'typ1' (Type 1 SFNT)
  if (b0 === 0x74 && b1 === 0x79 && b2 === 0x70 && b3 === 0x31) {
    return true;
  }
  return false;
}

export async function prepareWoff2(sfntBytes: Uint8Array): Promise<PreparedWoff2> {
  if (sfntBytes.byteLength < 12) {
    throw new Error(
      `Cannot prepare WOFF2: SFNT input too short (${sfntBytes.byteLength} bytes; expected at least 12 bytes).`,
    );
  }

  const mod = await loadPrepModule();
  const inPtr = mod._malloc(sfntBytes.byteLength);
  if (inPtr === 0) {
    throw new Error(`Failed to allocate ${sfntBytes.byteLength} bytes in woff2-prep WASM memory.`);
  }

  let resPtr = 0;
  try {
    mod.HEAPU8.set(sfntBytes, inPtr);
    resPtr = mod._glyfo_prepare_woff2(inPtr, sfntBytes.byteLength);
  } finally {
    mod._free(inPtr);
  }

  if (resPtr === 0) {
    throw new Error('Failed to prepare WOFF2 tables from SFNT input.');
  }

  try {
    const structBase = resPtr >>> 2;
    const headerPtr = mod.HEAPU32[structBase] ?? 0;
    const headerLen = mod.HEAPU32[structBase + 1] ?? 0;
    const tablesPtr = mod.HEAPU32[structBase + 2] ?? 0;
    const tablesLen = mod.HEAPU32[structBase + 3] ?? 0;

    if (headerPtr === 0 || headerLen < 48 || (tablesLen > 0 && tablesPtr === 0)) {
      throw new Error('woff2-prep returned an invalid prepared buffer descriptor.');
    }

    // Copy into JS-owned buffers before freeing WASM memory or awaiting async Brotli.
    const headerAndDir = mod.HEAPU8.slice(headerPtr, headerPtr + headerLen);
    const transformedTables =
      tablesLen > 0 ? mod.HEAPU8.slice(tablesPtr, tablesPtr + tablesLen) : new Uint8Array(0);

    return { headerAndDir, transformedTables };
  } finally {
    mod._glyfo_prepare_result_free(resPtr);
  }
}

export async function encode(sfntBytes: Uint8Array): Promise<Uint8Array> {
  if (sfntBytes.byteLength < 4) {
    throw new Error(
      `Cannot encode WOFF2: SFNT input too short (${sfntBytes.byteLength} bytes; expected at least 4 bytes).`,
    );
  }
  if (isWoff2(sfntBytes)) {
    throw new Error('Cannot encode WOFF2: input is already in WOFF2 format.');
  }

  const { headerAndDir, transformedTables } = await prepareWoff2(sfntBytes);
  const compressed = await brotliCompressAsync(transformedTables, {
    params: {
      [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_FONT,
      [zlibConstants.BROTLI_PARAM_QUALITY]: ENCODER_CONFIG.quality,
      [zlibConstants.BROTLI_PARAM_SIZE_HINT]: transformedTables.byteLength,
    },
  });

  const unpaddedLength = headerAndDir.byteLength + compressed.byteLength;
  const totalLength = (unpaddedLength + 3) & ~3;
  // Uint8Array allocation zero-fills trailing 4-byte alignment padding bytes.
  const output = new Uint8Array(totalLength);
  output.set(headerAndDir, 0);
  output.set(compressed, headerAndDir.byteLength);

  const headerView = new DataView(output.buffer, output.byteOffset, output.byteLength);
  headerView.setUint32(8, totalLength, false);
  headerView.setUint32(20, compressed.byteLength, false);

  if (!isWoff2(output)) {
    throw new Error('WOFF2 encoder produced output without a valid wOF2 magic header.');
  }
  return output;
}
