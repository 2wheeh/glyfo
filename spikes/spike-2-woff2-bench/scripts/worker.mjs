import { parentPort, workerData } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { hasWoff2Magic, loadWasm, loadWawoff2 } from './lib/workloads.mjs';

const initStart = performance.now();
const wasm = loadWasm();
const cache = new wasm.FontCache(new Uint8Array(workerData.fontBytes));

let wawoff2 = null;
if (workerData.mode === 'wawoff2') {
  wawoff2 = loadWawoff2();
  // Warm up Emscripten runtime once so job timings reflect steady-state compression
  const tiny = cache.subset(new Uint32Array([0x41]));
  await wawoff2.compress(tiny);
}

const initMs = performance.now() - initStart;
parentPort.postMessage({ type: 'ready', initMs });

parentPort.on('message', async (msg) => {
  if (msg.type === 'shutdown') {
    cache.free();
    process.exit(0);
  }
  if (msg.type !== 'job') return;

  const { id, codepoints } = msg;
  const cps = codepoints instanceof Uint32Array ? codepoints : new Uint32Array(codepoints);

  let subsetMs = 0;
  let encodeMs = 0;
  let sfntBytes = 0;
  let woff2Bytes = 0;
  let validMagic = false;

  if (workerData.mode === 'wawoff2') {
    const t0 = performance.now();
    const sfnt = cache.subset(cps);
    const t1 = performance.now();
    const woff2 = await wawoff2.compress(sfnt);
    const t2 = performance.now();
    subsetMs = t1 - t0;
    encodeMs = t2 - t1;
    sfntBytes = sfnt.byteLength;
    woff2Bytes = woff2.byteLength;
    validMagic = hasWoff2Magic(woff2);
  } else if (workerData.mode === 'ttf2woff2') {
    const t0 = performance.now();
    const sfnt = cache.subset(cps);
    const t1 = performance.now();
    const woff2 = wasm.encode_woff2(sfnt, workerData.transformGlyfLoca, workerData.quality);
    const t2 = performance.now();
    subsetMs = t1 - t0;
    encodeMs = t2 - t1;
    sfntBytes = sfnt.byteLength;
    woff2Bytes = woff2.byteLength;
    validMagic = hasWoff2Magic(woff2);
  } else if (workerData.mode === 'ttf2woff2-fused') {
    const t0 = performance.now();
    const woff2 = cache.subset_to_woff2(cps, workerData.transformGlyfLoca, workerData.quality);
    const t1 = performance.now();
    subsetMs = 0;
    encodeMs = t1 - t0;
    sfntBytes = 0;
    woff2Bytes = woff2.byteLength;
    validMagic = hasWoff2Magic(woff2);
  } else {
    throw new Error(`Unknown worker mode: ${workerData.mode}`);
  }

  parentPort.postMessage({
    type: 'result',
    id,
    subsetMs,
    encodeMs,
    sfntBytes,
    woff2Bytes,
    validMagic,
  });
});
