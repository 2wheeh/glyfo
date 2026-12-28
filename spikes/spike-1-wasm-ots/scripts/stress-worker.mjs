import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import wawoff2 from 'wawoff2';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(SPIKE_DIR, 'out');
const FONTS_DIR = '/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts';

const SAMPLE_TEXT = '안녕하세요 가나다라마바사 0123456789 Hello World -> !== === fi fl AV To';
const ITERATIONS = 15;

function uniqueCodepoints(text) {
  return Uint32Array.from([...new Set([...text].map((ch) => ch.codePointAt(0)))].sort((a, b) => a - b));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function readMem(wasm) {
  const mem = process.memoryUsage();
  return {
    wasmMemoryBytes: wasm.wasm_memory().buffer.byteLength,
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    externalBytes: mem.external,
    arrayBuffersBytes: mem.arrayBuffers,
  };
}

function validateSfntMagic(bytes) {
  if (bytes.length < 12) return { valid: false, magic: null };
  const magic = Buffer.from(bytes.subarray(0, 4)).toString('hex');
  const valid = magic === '00010000' || magic === '4f54544f' || magic === '74727565';
  return { valid, magic };
}

async function main() {
  const fontFilename = process.argv[2];
  if (!fontFilename) {
    throw new Error('Usage: node --expose-gc scripts/stress-worker.mjs <fontFilename>');
  }

  const require = createRequire(import.meta.url);
  const wasm = require(path.join(SPIKE_DIR, 'crate', 'pkg', 'skera_wasm_spike.js'));

  const fontPath = path.join(FONTS_DIR, fontFilename);
  const fontBytes = new Uint8Array(readFileSync(fontPath));
  const codepoints = uniqueCodepoints(SAMPLE_TEXT);

  global.gc?.();
  const baseline = readMem(wasm);

  const iterations = [];
  let lastSubset = null;
  let errors = 0;

  for (let i = 1; i <= ITERATIONS; i++) {
    const t0 = performance.now();
    let subsetBytes;
    let error = null;
    try {
      subsetBytes = wasm.subset(fontBytes, codepoints);
    } catch (err) {
      errors += 1;
      error = String(err);
    }
    const durationMs = Number((performance.now() - t0).toFixed(2));
    const sfntCheck = subsetBytes ? validateSfntMagic(subsetBytes) : { valid: false, magic: null };
    const snap = readMem(wasm);

    iterations.push({
      iteration: i,
      durationMs,
      outputBytes: subsetBytes ? subsetBytes.byteLength : 0,
      sfntValid: sfntCheck.valid,
      sfntMagic: sfntCheck.magic,
      error,
      ...snap,
    });

    lastSubset = subsetBytes;
    subsetBytes = null;
  }

  const lastSubsetCopy = lastSubset ? new Uint8Array(lastSubset) : null;
  lastSubset = null;
  global.gc?.();
  const postLoop = readMem(wasm);

  // Encode WOFF2 only AFTER postLoop snapshot so wawoff2 allocations do not contaminate WASM stress metrics.
  let woff2 = null;
  if (lastSubsetCopy && lastSubsetCopy.byteLength > 0) {
    mkdirSync(OUT_DIR, { recursive: true });
    const stem = path.basename(fontFilename, path.extname(fontFilename));
    const outPath = path.join(OUT_DIR, `${stem}.subset.woff2`);
    const t0 = performance.now();
    const woff2Bytes = Buffer.from(await wawoff2.compress(lastSubsetCopy));
    const encodeMs = Number((performance.now() - t0).toFixed(2));
    writeFileSync(outPath, woff2Bytes);
    woff2 = {
      filename: `${stem}.subset.woff2`,
      magic: woff2Bytes.subarray(0, 4).toString('ascii'),
      bytes: woff2Bytes.byteLength,
      encodeMs,
    };
  }

  const peakWasmMemoryBytes = Math.max(...iterations.map((x) => x.wasmMemoryBytes));
  const peakRssBytes = Math.max(...iterations.map((x) => x.rssBytes));
  const peakHeapUsedBytes = Math.max(...iterations.map((x) => x.heapUsedBytes));

  const finalWasmMemoryBytes = iterations[iterations.length - 1].wasmMemoryBytes;
  let plateauIteration = iterations.length;
  for (let i = 0; i < iterations.length; i++) {
    if (iterations.slice(i).every((x) => x.wasmMemoryBytes === finalWasmMemoryBytes)) {
      plateauIteration = iterations[i].iteration;
      break;
    }
  }

  const durations = iterations.map((x) => x.durationMs);
  const iter2Mem = iterations.length >= 2 ? iterations[1].wasmMemoryBytes : baseline.wasmMemoryBytes;
  const result = {
    font: fontFilename,
    originalBytes: fontBytes.byteLength,
    codepointCount: codepoints.length,
    iterationsRequested: ITERATIONS,
    iterationsCompleted: iterations.length,
    errors,
    panics: 0,
    baseline,
    iterations,
    postLoop,
    peak: {
      wasmMemoryBytes: peakWasmMemoryBytes,
      rssBytes: peakRssBytes,
      heapUsedBytes: peakHeapUsedBytes,
    },
    plateauIteration,
    growthAfterIter1Bytes: finalWasmMemoryBytes - iterations[0].wasmMemoryBytes,
    growthAfterIter2Bytes: finalWasmMemoryBytes - iter2Mem,
    stabilized: plateauIteration <= 3 && finalWasmMemoryBytes - iter2Mem === 0,
    timings: {
      iter1Ms: durations[0],
      minMs: Math.min(...durations),
      medianMs: Number(median(durations).toFixed(2)),
      meanMs: Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(2)),
      maxMs: Math.max(...durations),
    },
    lastSubsetBytes: lastSubsetCopy ? lastSubsetCopy.byteLength : 0,
    woff2,
  };

  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
