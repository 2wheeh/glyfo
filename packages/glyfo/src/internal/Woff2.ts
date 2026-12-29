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

interface RawWoff2PrepExports {
  readonly memory: { readonly buffer: ArrayBuffer };
  _initialize(): void;
  malloc(size: number): number;
  free(ptr: number): void;
  glyfo_prepare_woff2(dataPtr: number, length: number): number;
}

interface WasmGlobal {
  readonly WebAssembly: {
    instantiate(
      bytes: Uint8Array,
      imports: Record<string, Record<string, (...args: never[]) => unknown>>,
    ): Promise<{ readonly instance: { readonly exports: unknown } }>;
  };
}

let woff2PrepPromise: Promise<RawWoff2PrepExports> | undefined;

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

function resolvePrepWasmUrl(): URL {
  const candidates: readonly URL[] = [
    new URL('./wasm/woff2_prep.wasm', import.meta.url),
    new URL('../../../../native/woff2-prep/pkg/woff2_prep.wasm', import.meta.url),
  ];

  for (const candidate of candidates) {
    if (existsSync(fileURLToPath(candidate))) {
      return candidate;
    }
  }

  throw new Error('Compiled woff2-prep WASM artifact not found. Run "pnpm build:wasm" first.');
}

async function loadPrepExports(): Promise<RawWoff2PrepExports> {
  if (woff2PrepPromise === undefined) {
    woff2PrepPromise = (async (): Promise<RawWoff2PrepExports> => {
      const wasmBytes = await readFile(resolvePrepWasmUrl());
      const { WebAssembly: wasm } = globalThis as unknown as WasmGlobal;
      const { instance } = await wasm.instantiate(wasmBytes, {
        env: {
          emscripten_notify_memory_growth() {
            // Memory views are created fresh from `memory.buffer` after each WASM call.
          },
        },
      });
      const exports = instance.exports as RawWoff2PrepExports;
      exports._initialize();
      return exports;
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

  const exports = await loadPrepExports();
  const inPtr = exports.malloc(sfntBytes.byteLength) >>> 0;
  if (inPtr === 0) {
    throw new Error(`Failed to allocate ${sfntBytes.byteLength} bytes in woff2-prep WASM memory.`);
  }

  let resPtr = 0;
  try {
    new Uint8Array(exports.memory.buffer, inPtr, sfntBytes.byteLength).set(sfntBytes);
    resPtr = exports.glyfo_prepare_woff2(inPtr, sfntBytes.byteLength) >>> 0;
  } finally {
    exports.free(inPtr);
  }

  if (resPtr === 0) {
    throw new Error('Failed to prepare WOFF2 tables from SFNT input.');
  }

  try {
    // Re-read `memory.buffer` after WASM calls because `memory.grow` detaches prior views.
    const buffer = exports.memory.buffer;
    const view = new DataView(buffer);
    const headerLen = view.getUint32(resPtr, true);
    const tablesLen = view.getUint32(resPtr + 4, true);
    const headerStart = resPtr + 8;
    const tablesStart = headerStart + headerLen;
    const tablesEnd = tablesStart + tablesLen;

    if (headerLen < 48 || tablesEnd > buffer.byteLength) {
      throw new Error('woff2-prep returned an invalid prepared buffer descriptor.');
    }

    const mem = new Uint8Array(buffer);
    return {
      headerAndDir: mem.slice(headerStart, tablesStart),
      transformedTables: tablesLen > 0 ? mem.slice(tablesStart, tablesEnd) : new Uint8Array(0),
    };
  } finally {
    exports.free(resPtr);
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
