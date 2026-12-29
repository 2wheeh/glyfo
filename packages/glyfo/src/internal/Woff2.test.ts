import { describe, expect, it } from 'vite-plus/test';

import * as Woff2 from './Woff2.ts';

function buildMinimalTtf(): Uint8Array {
  const head = Buffer.alloc(54);
  head.writeUInt32BE(0x00010000, 0);
  head.writeUInt32BE(0x5f0f3cf5, 12);
  head.writeUInt16BE(1000, 18);
  head.writeInt16BE(1000, 40);
  head.writeInt16BE(1000, 42);

  const hhea = Buffer.alloc(36);
  hhea.writeUInt32BE(0x00010000, 0);
  hhea.writeInt16BE(800, 4);
  hhea.writeInt16BE(-200, 6);
  hhea.writeUInt16BE(500, 10);
  hhea.writeUInt16BE(1, 34);

  const maxp = Buffer.alloc(32);
  maxp.writeUInt32BE(0x00010000, 0);
  maxp.writeUInt16BE(1, 4);

  const hmtx = Buffer.alloc(4);
  hmtx.writeUInt16BE(500, 0);

  const loca = Buffer.alloc(4);

  const glyf = Buffer.alloc(0);

  const post = Buffer.alloc(32);
  post.writeUInt32BE(0x00030000, 0);

  const tables: readonly (readonly [string, Buffer])[] = [
    ['glyf', glyf],
    ['head', head],
    ['hhea', hhea],
    ['hmtx', hmtx],
    ['loca', loca],
    ['maxp', maxp],
    ['post', post],
  ];

  const header = Buffer.alloc(12 + tables.length * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(tables.length, 4);
  let offset = header.length;
  const chunks: Buffer[] = [header];
  tables.forEach(([tag, data], idx) => {
    const recOff = 12 + idx * 16;
    header.write(tag, recOff, 'ascii');
    header.writeUInt32BE(offset, recOff + 8);
    header.writeUInt32BE(data.length, recOff + 12);
    const pad = (4 - (data.length % 4)) % 4;
    chunks.push(data, Buffer.alloc(pad));
    offset += data.length + pad;
  });

  return new Uint8Array(Buffer.concat(chunks));
}

describe('Woff2.encode', () => {
  it('compresses a minimal SFNT TTF into valid WOFF2 bytes', async () => {
    const output = await Woff2.encode(buildMinimalTtf());
    expect(output.byteLength).toBeGreaterThan(4);
    expect(Woff2.isWoff2(output)).toBe(true);
  });

  it('rejects too-short and already-WOFF2 inputs', async () => {
    await expect(Woff2.encode(new Uint8Array([0, 1]))).rejects.toThrow(/too short/i);
    await expect(Woff2.encode(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0]))).rejects.toThrow(
      /already in WOFF2/i,
    );
  });
});
