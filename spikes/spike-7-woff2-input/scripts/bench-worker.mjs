import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_DIR = path.resolve(__dirname, '..');
const SAMPLE_TEXT = '안녕하세요 가나다라마바사 0123456789 Hello World -> !== === fi fl AV To';

function uniqueCodepoints(text) {
  return Uint32Array.from([...new Set([...text].map((ch) => ch.codePointAt(0)))].sort((a, b) => a - b));
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2))
    : Number(sorted[mid].toFixed(2));
}

function mean(values) {
  if (values.length === 0) return null;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2));
}

function readMem(wasm) {
  const mem = process.memoryUsage();
  return {
    wasmMemoryBytes: wasm ? wasm.wasm_memory().buffer.byteLength : null,
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    externalBytes: mem.external,
    arrayBuffersBytes: mem.arrayBuffers,
  };
}

function validateSfntMagic(bytes) {
  if (!bytes || bytes.length < 12) return { valid: false, magic: null };
  const magic = Buffer.from(bytes.buffer, bytes.byteOffset, 4).toString('hex');
  const valid = magic === '00010000' || magic === '4f54544f' || magic === '74727565';
  return { valid, magic };
}

function summarizeDurations(items) {
  const valid = items.filter((x) => !x.error).map((x) => x.durationMs);
  const warm = items.slice(1).filter((x) => !x.error).map((x) => x.durationMs);
  return {
    coldMs: items.length > 0 && !items[0].error ? items[0].durationMs : null,
    warmMedianMs: median(warm),
    medianMs: median(valid),
    meanMs: mean(valid),
    minMs: valid.length > 0 ? Math.min(...valid) : null,
    maxMs: valid.length > 0 ? Math.max(...valid) : null,
  };
}

async function runDecodeWuff(woff2Path, iterations) {
  const require = createRequire(import.meta.url);
  const tLoad0 = performance.now();
  const wasm = require(path.join(SPIKE_DIR, 'crate', 'pkg', 'skera_woff2_spike.js'));
  const moduleLoadMs = Number((performance.now() - tLoad0).toFixed(2));

  const woff2Bytes = new Uint8Array(readFileSync(woff2Path));
  global.gc?.();
  const baseline = readMem(wasm);

  const runs = [];
  let errors = 0;
  for (let i = 1; i <= iterations; i++) {
    let decoded = null;
    let error = null;
    const t0 = performance.now();
    try {
      decoded = wasm.decode_woff2(woff2Bytes);
    } catch (err) {
      errors += 1;
      error = err?.message ? `${err.name || 'Error'}: ${err.message}` : String(err);
    }
    const durationMs = Number((performance.now() - t0).toFixed(2));
    const sfntCheck = validateSfntMagic(decoded);
    const snap = readMem(wasm);
    runs.push({
      iteration: i,
      durationMs,
      outputBytes: decoded ? decoded.byteLength : 0,
      sfntValid: sfntCheck.valid,
      sfntMagic: sfntCheck.magic,
      error,
      ...snap,
    });
    decoded = null;
  }

  global.gc?.();
  const postLoop = readMem(wasm);

  return {
    mode: 'decode-wuff',
    woff2Path: path.basename(woff2Path),
    inputBytes: woff2Bytes.byteLength,
    moduleLoadMs,
    iterationsRequested: iterations,
    errors,
    baseline,
    runs,
    postLoop,
    timings: summarizeDurations(runs),
    peak: {
      wasmMemoryBytes: Math.max(...runs.map((r) => r.wasmMemoryBytes ?? 0)),
      rssBytes: Math.max(...runs.map((r) => r.rssBytes)),
      heapUsedBytes: Math.max(...runs.map((r) => r.heapUsedBytes)),
      arrayBuffersBytes: Math.max(...runs.map((r) => r.arrayBuffersBytes)),
    },
    outputBytes: runs.find((r) => !r.error)?.outputBytes ?? 0,
    firstError: runs.find((r) => r.error)?.error ?? null,
  };
}

async function runDecodeWawoff2(woff2Path, iterations) {
  const woff2Bytes = new Uint8Array(readFileSync(woff2Path));
  global.gc?.();
  const baseline = readMem(null);

  const tLoad0 = performance.now();
  const wawoff2 = (await import('wawoff2')).default;
  const moduleLoadMs = Number((performance.now() - tLoad0).toFixed(2));

  const runs = [];
  let errors = 0;
  for (let i = 1; i <= iterations; i++) {
    let decoded = null;
    let error = null;
    const t0 = performance.now();
    try {
      decoded = await wawoff2.decompress(woff2Bytes);
    } catch (err) {
      errors += 1;
      error = err?.message ? `${err.name || 'Error'}: ${err.message}` : String(err);
    }
    const durationMs = Number((performance.now() - t0).toFixed(2));
    const sfntCheck = validateSfntMagic(decoded);
    const snap = readMem(null);
    runs.push({
      iteration: i,
      durationMs,
      outputBytes: decoded ? decoded.byteLength : 0,
      sfntValid: sfntCheck.valid,
      sfntMagic: sfntCheck.magic,
      error,
      ...snap,
    });
    decoded = null;
  }

  global.gc?.();
  const postLoop = readMem(null);

  return {
    mode: 'decode-wawoff2',
    woff2Path: path.basename(woff2Path),
    inputBytes: woff2Bytes.byteLength,
    moduleLoadMs,
    iterationsRequested: iterations,
    errors,
    baseline,
    runs,
    postLoop,
    timings: summarizeDurations(runs),
    peak: {
      wasmMemoryBytes: null,
      rssBytes: Math.max(...runs.map((r) => r.rssBytes)),
      heapUsedBytes: Math.max(...runs.map((r) => r.heapUsedBytes)),
      arrayBuffersBytes: Math.max(...runs.map((r) => r.arrayBuffersBytes)),
    },
    outputBytes: runs.find((r) => !r.error)?.outputBytes ?? 0,
    firstError: runs.find((r) => r.error)?.error ?? null,
  };
}

async function runSessionReuse(woff2Path, iterations, outWoff2Path) {
  const require = createRequire(import.meta.url);
  const tLoad0 = performance.now();
  const wasm = require(path.join(SPIKE_DIR, 'crate', 'pkg', 'skera_woff2_spike.js'));
  const moduleLoadMs = Number((performance.now() - tLoad0).toFixed(2));

  const woff2Bytes = new Uint8Array(readFileSync(woff2Path));
  const codepoints = uniqueCodepoints(SAMPLE_TEXT);

  global.gc?.();
  const baseline = readMem(wasm);

  let session = null;
  let constructError = null;
  const tC0 = performance.now();
  try {
    session = new wasm.FontSession(woff2Bytes);
  } catch (err) {
    constructError = err?.message ? `${err.name || 'Error'}: ${err.message}` : String(err);
  }
  const constructMs = Number((performance.now() - tC0).toFixed(2));
  const afterConstruct = readMem(wasm);

  if (!session) {
    return {
      mode: 'session-reuse',
      woff2Path: path.basename(woff2Path),
      inputBytes: woff2Bytes.byteLength,
      moduleLoadMs,
      constructMs,
      constructError,
      baseline,
      afterConstruct,
      errors: 1,
      stabilized: false,
    };
  }

  const wasWoff2 = session.was_woff2();
  const decodedSfntBytes = session.decoded_sfnt_bytes();
  const mappedCodepointCount = session.list_mapped_codepoints().length;

  const runs = [];
  let errors = 0;
  let lastSubset = null;
  for (let i = 1; i <= iterations; i++) {
    let subsetBytes = null;
    let error = null;
    const t0 = performance.now();
    try {
      subsetBytes = session.subset(codepoints);
    } catch (err) {
      errors += 1;
      error = err?.message ? `${err.name || 'Error'}: ${err.message}` : String(err);
    }
    const durationMs = Number((performance.now() - t0).toFixed(2));
    const sfntCheck = validateSfntMagic(subsetBytes);
    const snap = readMem(wasm);
    runs.push({
      iteration: i,
      durationMs,
      outputBytes: subsetBytes ? subsetBytes.byteLength : 0,
      sfntValid: sfntCheck.valid,
      sfntMagic: sfntCheck.magic,
      error,
      ...snap,
    });
    if (subsetBytes) {
      lastSubset = subsetBytes;
    }
    subsetBytes = null;
  }

  const lastSubsetCopy = lastSubset ? new Uint8Array(lastSubset) : null;
  lastSubset = null;
  session.free();
  session = null;
  global.gc?.();
  const postFree = readMem(wasm);

  let encodedWoff2 = null;
  if (outWoff2Path && lastSubsetCopy && lastSubsetCopy.byteLength > 0) {
    const wawoff2 = (await import('wawoff2')).default;
    mkdirSync(path.dirname(outWoff2Path), { recursive: true });
    const t0 = performance.now();
    const woff2Out = Buffer.from(await wawoff2.compress(lastSubsetCopy));
    const encodeMs = Number((performance.now() - t0).toFixed(2));
    writeFileSync(outWoff2Path, woff2Out);
    encodedWoff2 = {
      filename: path.basename(outWoff2Path),
      magic: woff2Out.subarray(0, 4).toString('ascii'),
      bytes: woff2Out.byteLength,
      encodeMs,
    };
  }

  const finalWasmMem = runs[runs.length - 1].wasmMemoryBytes;
  let plateauIteration = runs.length;
  for (let i = 0; i < runs.length; i++) {
    if (runs.slice(i).every((x) => x.wasmMemoryBytes === finalWasmMem)) {
      plateauIteration = runs[i].iteration;
      break;
    }
  }
  const iter2Mem = runs.length >= 2 ? runs[1].wasmMemoryBytes : baseline.wasmMemoryBytes;
  const growthAfterIter1Bytes = finalWasmMem - runs[0].wasmMemoryBytes;
  const growthAfterIter2Bytes = finalWasmMem - iter2Mem;

  return {
    mode: 'session-reuse',
    woff2Path: path.basename(woff2Path),
    inputBytes: woff2Bytes.byteLength,
    moduleLoadMs,
    constructMs,
    constructError: null,
    wasWoff2,
    decodedSfntBytes,
    mappedCodepointCount,
    codepointCount: codepoints.length,
    iterationsRequested: iterations,
    iterationsCompleted: runs.length,
    errors,
    baseline,
    afterConstruct,
    runs,
    postFree,
    plateauIteration,
    growthAfterIter1Bytes,
    growthAfterIter2Bytes,
    stabilized: plateauIteration <= 3 && growthAfterIter2Bytes === 0,
    peak: {
      wasmMemoryBytes: Math.max(afterConstruct.wasmMemoryBytes, ...runs.map((r) => r.wasmMemoryBytes)),
      rssBytes: Math.max(afterConstruct.rssBytes, ...runs.map((r) => r.rssBytes)),
      heapUsedBytes: Math.max(afterConstruct.heapUsedBytes, ...runs.map((r) => r.heapUsedBytes)),
      arrayBuffersBytes: Math.max(afterConstruct.arrayBuffersBytes, ...runs.map((r) => r.arrayBuffersBytes)),
    },
    subsetTimings: summarizeDurations(runs),
    lastSubsetBytes: lastSubsetCopy ? lastSubsetCopy.byteLength : 0,
    encodedWoff2,
  };
}

async function main() {
  const [mode, woff2Path, iterationsArg, outWoff2Path] = process.argv.slice(2);
  if (!mode || !woff2Path) {
    throw new Error('Usage: node --expose-gc scripts/bench-worker.mjs <decode-wuff|decode-wawoff2|session-reuse> <woff2Path> [iterations] [outWoff2Path]');
  }
  const iterations = iterationsArg ? Number(iterationsArg) : mode === 'session-reuse' ? 15 : 10;

  let result;
  if (mode === 'decode-wuff') {
    result = await runDecodeWuff(woff2Path, iterations);
  } else if (mode === 'decode-wawoff2') {
    result = await runDecodeWawoff2(woff2Path, iterations);
  } else if (mode === 'session-reuse') {
    result = await runSessionReuse(woff2Path, iterations, outWoff2Path || null);
  } else {
    throw new Error(`Unknown mode: ${mode}`);
  }

  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
