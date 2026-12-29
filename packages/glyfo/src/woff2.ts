import { createRequire } from 'node:module';

interface Wawoff2Module {
  compress(input: Uint8Array): Uint8Array;
}

const require = createRequire(import.meta.url);
let cachedWawoff2: Wawoff2Module | undefined;

function getWawoff2(): Wawoff2Module {
  if (cachedWawoff2 === undefined) {
    cachedWawoff2 = require('wawoff2') as Wawoff2Module;
  }
  return cachedWawoff2;
}

export function hasWoff2Magic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x77 && // 'w'
    bytes[1] === 0x4f && // 'O'
    bytes[2] === 0x46 && // 'F'
    bytes[3] === 0x32 // '2'
  );
}

export function hasSfntMagic(bytes: Uint8Array): boolean {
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

export async function encodeWoff2(sfntBytes: Uint8Array): Promise<Uint8Array> {
  if (sfntBytes.byteLength < 4) {
    throw new Error(
      `Cannot encode WOFF2: SFNT input too short (${sfntBytes.byteLength} bytes; expected at least 4 bytes).`,
    );
  }
  if (hasWoff2Magic(sfntBytes)) {
    throw new Error('Cannot encode WOFF2: input is already in WOFF2 format.');
  }

  const wawoff2 = getWawoff2();
  const compressed = await Promise.resolve(wawoff2.compress(sfntBytes));
  const output = new Uint8Array(compressed.byteLength);
  output.set(compressed);

  if (!hasWoff2Magic(output)) {
    throw new Error('wawoff2 produced output without a valid wOF2 magic header.');
  }
  return output;
}
