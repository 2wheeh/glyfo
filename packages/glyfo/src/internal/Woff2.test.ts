import { describe, expect, it } from 'vite-plus/test';

import * as Woff2 from './Woff2.ts';

describe('Woff2 guards', () => {
  it('rejects too-short and already-WOFF2 inputs', async () => {
    await expect(Woff2.encode(new Uint8Array([0, 1]))).rejects.toThrow(/too short/i);
    await expect(Woff2.encode(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0]))).rejects.toThrow(
      /already in WOFF2/i,
    );
    await expect(Woff2.prepareWoff2(new Uint8Array([0, 1, 2, 3]))).rejects.toThrow(/too short/i);
  });

  it('exposes canonical opinionated encoder configuration for cache identity', () => {
    expect(Woff2.ENCODER_CONFIG).toEqual({
      revision: 1,
      backend: 'node-brotli',
      quality: 10,
      mode: 'font',
      transform: 'glyf-loca-v1',
    });
  });
});
