import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import {
  SPIKE_DIR,
  PRETENDARD_TTF,
  NOTO_OTF,
  buildStatic500Codepoints,
  hasWoff2Magic,
  loadWasm,
  loadWawoff2,
  mean,
  median,
  mergeResultsJson,
  partitionIntoChunks,
  round,
} from './lib/workloads.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const WORKER_PATH = path.join(path.dirname(__filename), 'worker.mjs');

const args = new Set(process.argv.slice(2));
const workersOnly = args.has('--workers-only');
const cacheWorkerArg = process.argv.find((a) => a.startsWith('--cache-worker='));
const isBun = typeof globalThis.Bun !== 'undefined';
const runtimeName = isBun ? 'bun' : 'node';
const runtimeVersion = isBun ? globalThis.Bun.version : process.version;

// ---------------------------------------------------------------------------
// Isolated subprocess helper for FontCache vs subset_uncached memory & speed
// ---------------------------------------------------------------------------
if (cacheWorkerArg) {
  const mode = cacheWorkerArg.split('=')[1];
  const isNoto = mode.endsWith('-noto');
  const isCached = mode.startsWith('cached');
  const fontPath = isNoto ? NOTO_OTF : PRETENDARD_TTF;
  const chunkCount = isNoto ? 20 : 100;

  const fontBytes = new Uint8Array(fs.readFileSync(fontPath));
  const wasm = loadWasm();
  const mapped = wasm.list_mapped_codepoints(fontBytes);
  const chunks = partitionIntoChunks(mapped, chunkCount);

  if (globalThis.gc) globalThis.gc();
  const wasmMemBeforeBytes = wasm.wasm_memory_bytes();
  const rssBeforeBytes = process.memoryUsage().rss;
  let rssPeakBytes = rssBeforeBytes;

  const hash = crypto.createHash('sha256');
  let totalSfntBytes = 0;
  let cacheConstructMs = 0;

  const tTotalStart = performance.now();
  let cache = null;
  if (isCached) {
    const t0 = performance.now();
    cache = new wasm.FontCache(fontBytes);
    cacheConstructMs = performance.now() - t0;
  }

  const tLoopStart = performance.now();
  for (let i = 0; i < chunks.length; i++) {
    const sfnt = isCached
      ? cache.subset(chunks[i])
      : wasm.subset_uncached(fontBytes, chunks[i]);
    totalSfntBytes += sfnt.byteLength;
    hash.update(sfnt);
    const rssNow = process.memoryUsage().rss;
    if (rssNow > rssPeakBytes) rssPeakBytes = rssNow;
  }
  const subsetCallsMs = performance.now() - tLoopStart;
  const totalMs = performance.now() - tTotalStart;

  const wasmMemAfterBytes = wasm.wasm_memory_bytes();
  const rssAfterBytes = process.memoryUsage().rss;
  if (cache) cache.free();

  process.stdout.write(
    JSON.stringify({
      mode,
      font: path.basename(fontPath),
      chunkCount,
      cacheConstructMs: round(cacheConstructMs, 3),
      subsetCallsMs: round(subsetCallsMs, 3),
      totalMs: round(totalMs, 3),
      totalSfntBytes,
      sha256: hash.digest('hex'),
      wasmMemBeforeBytes,
      wasmMemAfterBytes,
      wasmMemDeltaBytes: wasmMemAfterBytes - wasmMemBeforeBytes,
      rssBeforeBytes,
      rssAfterBytes,
      rssPeakBytes,
      rssDeltaBytes: rssAfterBytes - rssBeforeBytes,
      rssPeakDeltaBytes: rssPeakBytes - rssBeforeBytes,
    })
  );
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function measureFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const buf = fs.readFileSync(filePath);
  const gzip9 = zlib.gzipSync(buf, { level: 9 });
  return {
    path: path.relative(SPIKE_DIR, filePath),
    bytes: buf.length,
    kb: round(buf.length / 1024, 2),
    gzip9Bytes: gzip9.length,
    gzip9Kb: round(gzip9.length / 1024, 2),
  };
}

function collectBinarySizes() {
  const withWoff2 = measureFile(path.join(SPIKE_DIR, 'pkg/spike2_woff2_bench_bg.wasm'));
  const withoutWoff2 = measureFile(path.join(SPIKE_DIR, 'pkg-no-woff2/spike2_woff2_bench_bg.wasm'));
  const wawoff2Compress = measureFile(
    path.join(SPIKE_DIR, 'node_modules/wawoff2/build/compress_binding.js')
  );
  const wawoff2Decompress = measureFile(
    path.join(SPIKE_DIR, 'node_modules/wawoff2/build/decompress_binding.js')
  );

  const ttf2woff2DeltaBytes =
    withWoff2 && withoutWoff2 ? withWoff2.bytes - withoutWoff2.bytes : null;
  const ttf2woff2DeltaGzip9Bytes =
    withWoff2 && withoutWoff2 ? withWoff2.gzip9Bytes - withoutWoff2.gzip9Bytes : null;

  return {
    skeraWithTtf2woff2: withWoff2,
    skeraWithoutTtf2woff2: withoutWoff2,
    ttf2woff2AddedBytes: ttf2woff2DeltaBytes,
    ttf2woff2AddedKb: ttf2woff2DeltaBytes !== null ? round(ttf2woff2DeltaBytes / 1024, 2) : null,
    ttf2woff2AddedGzip9Bytes: ttf2woff2DeltaGzip9Bytes,
    ttf2woff2AddedGzip9Kb:
      ttf2woff2DeltaGzip9Bytes !== null ? round(ttf2woff2DeltaGzip9Bytes / 1024, 2) : null,
    wawoff2CompressBindingJs: wawoff2Compress,
    wawoff2DecompressBindingJs: wawoff2Decompress,
    combinedSkeraPlusWawoff2Bytes:
      withoutWoff2 && wawoff2Compress ? withoutWoff2.bytes + wawoff2Compress.bytes : null,
    combinedSkeraPlusWawoff2Gzip9Bytes:
      withoutWoff2 && wawoff2Compress
        ? withoutWoff2.gzip9Bytes + wawoff2Compress.gzip9Bytes
        : null,
  };
}

function summarizeStaticRuns(label, runs, originalFontBytes) {
  const subsetTimes = runs.map((r) => r.subsetMs);
  const encodeTimes = runs.map((r) => r.encodeMs);
  const totalTimes = runs.map((r) => r.totalMs);
  const sfntBytes = runs[0].sfntBytes;
  const woff2Bytes = runs[0].woff2Bytes;
  const totalMedian = median(totalTimes);
  const subsetMedian = median(subsetTimes);
  const encodeMedian = median(encodeTimes);

  return {
    label,
    iterations: runs.length,
    subsetMsMedian: round(subsetMedian, 2),
    subsetMsMean: round(mean(subsetTimes), 2),
    encodeMsMedian: round(encodeMedian, 2),
    encodeMsMean: round(mean(encodeTimes), 2),
    totalMsMedian: round(totalMedian, 2),
    totalMsMean: round(mean(totalTimes), 2),
    subsetPct: totalMedian > 0 ? round((subsetMedian / totalMedian) * 100, 1) : null,
    encodePct: totalMedian > 0 ? round((encodeMedian / totalMedian) * 100, 1) : null,
    sfntBytes,
    sfntKb: round(sfntBytes / 1024, 2),
    woff2Bytes,
    woff2Kb: round(woff2Bytes / 1024, 2),
    ratioVsSfntPct: sfntBytes > 0 ? round((woff2Bytes / sfntBytes) * 100, 2) : null,
    ratioVsOriginalPct: round((woff2Bytes / originalFontBytes) * 100, 2),
    validMagic: runs.every((r) => r.validMagic),
  };
}

async function benchStaticFont(label, fontBytes, codepoints, wasm, wawoff2, iterations, isCff) {
  const cache = new wasm.FontCache(fontBytes);
  const results = [];

  const configs = [
    { name: 'wawoff2', kind: 'wawoff2' },
    { name: 'ttf2woff2_no_transform_q5', kind: 't2w', transform: false, quality: 5 },
    { name: 'ttf2woff2_no_transform_q8', kind: 't2w', transform: false, quality: 8 },
    { name: 'ttf2woff2_no_transform_q11', kind: 't2w', transform: false, quality: 11 },
  ];
  if (!isCff) {
    configs.push(
      { name: 'ttf2woff2_transform_q5', kind: 't2w', transform: true, quality: 5 },
      { name: 'ttf2woff2_transform_q8', kind: 't2w', transform: true, quality: 8 },
      { name: 'ttf2woff2_transform_q11', kind: 't2w', transform: true, quality: 11 },
      { name: 'ttf2woff2_fused_no_transform_q5', kind: 'fused', transform: false, quality: 5 },
      { name: 'ttf2woff2_fused_no_transform_q11', kind: 'fused', transform: false, quality: 11 }
    );
  }

  for (const cfg of configs) {
    // 1 warmup call
    if (cfg.kind === 'wawoff2') {
      const s = cache.subset(codepoints);
      await wawoff2.compress(s);
    } else if (cfg.kind === 't2w') {
      const s = cache.subset(codepoints);
      wasm.encode_woff2(s, cfg.transform, cfg.quality);
    } else {
      cache.subset_to_woff2(codepoints, cfg.transform, cfg.quality);
    }

    const runs = [];
    for (let i = 0; i < iterations; i++) {
      if (cfg.kind === 'wawoff2') {
        const t0 = performance.now();
        const sfnt = cache.subset(codepoints);
        const t1 = performance.now();
        const woff2 = await wawoff2.compress(sfnt);
        const t2 = performance.now();
        runs.push({
          subsetMs: t1 - t0,
          encodeMs: t2 - t1,
          totalMs: t2 - t0,
          sfntBytes: sfnt.byteLength,
          woff2Bytes: woff2.byteLength,
          validMagic: hasWoff2Magic(woff2),
        });
      } else if (cfg.kind === 't2w') {
        const t0 = performance.now();
        const sfnt = cache.subset(codepoints);
        const t1 = performance.now();
        const woff2 = wasm.encode_woff2(sfnt, cfg.transform, cfg.quality);
        const t2 = performance.now();
        runs.push({
          subsetMs: t1 - t0,
          encodeMs: t2 - t1,
          totalMs: t2 - t0,
          sfntBytes: sfnt.byteLength,
          woff2Bytes: woff2.byteLength,
          validMagic: hasWoff2Magic(woff2),
        });
      } else {
        const t0 = performance.now();
        const woff2 = cache.subset_to_woff2(codepoints, cfg.transform, cfg.quality);
        const t1 = performance.now();
        runs.push({
          subsetMs: 0,
          encodeMs: 0,
          totalMs: t1 - t0,
          sfntBytes: 0,
          woff2Bytes: woff2.byteLength,
          validMagic: hasWoff2Magic(woff2),
        });
      }
    }
    const summary = summarizeStaticRuns(cfg.name, runs, fontBytes.byteLength);
    if (cfg.kind === 'fused') {
      summary.subsetPct = null;
      summary.encodePct = null;
      summary.ratioVsSfntPct = null;
      summary.note = 'Fused Rust subset+encode (no intermediate JS SFNT copy)';
    }
    results.push(summary);
    console.log(
      `[static:${label}] ${cfg.name.padEnd(32)} total=${summary.totalMsMedian}ms (sub=${summary.subsetMsMedian}ms, enc=${summary.encodeMsMedian}ms) woff2=${summary.woff2Kb}KB`
    );
  }

  cache.free();
  return results;
}

async function benchDynamic100SingleThread(fontBytes, chunks, wasm, wawoff2) {
  const cache = new wasm.FontCache(fontBytes);
  const configs = [
    { name: 'wawoff2', kind: 'wawoff2' },
    { name: 'ttf2woff2_no_transform_q5', kind: 't2w', transform: false, quality: 5 },
    { name: 'ttf2woff2_no_transform_q8', kind: 't2w', transform: false, quality: 8 },
    { name: 'ttf2woff2_no_transform_q11', kind: 't2w', transform: false, quality: 11 },
    { name: 'ttf2woff2_transform_q5', kind: 't2w', transform: true, quality: 5 },
    { name: 'ttf2woff2_transform_q11', kind: 't2w', transform: true, quality: 11 },
  ];

  const results = [];
  for (const cfg of configs) {
    // Warmup
    const ws = cache.subset(chunks[0]);
    if (cfg.kind === 'wawoff2') await wawoff2.compress(ws);
    else wasm.encode_woff2(ws, cfg.transform, cfg.quality);

    let sumSubsetMs = 0;
    let sumEncodeMs = 0;
    let totalSfntBytes = 0;
    let totalWoff2Bytes = 0;
    let validMagicCount = 0;

    const wallStart = performance.now();
    for (let i = 0; i < chunks.length; i++) {
      const t0 = performance.now();
      const sfnt = cache.subset(chunks[i]);
      const t1 = performance.now();
      const woff2 =
        cfg.kind === 'wawoff2'
          ? await wawoff2.compress(sfnt)
          : wasm.encode_woff2(sfnt, cfg.transform, cfg.quality);
      const t2 = performance.now();
      sumSubsetMs += t1 - t0;
      sumEncodeMs += t2 - t1;
      totalSfntBytes += sfnt.byteLength;
      totalWoff2Bytes += woff2.byteLength;
      if (hasWoff2Magic(woff2)) validMagicCount++;
    }
    const wallMs = performance.now() - wallStart;
    const sumTotal = sumSubsetMs + sumEncodeMs;
    const entry = {
      label: cfg.name,
      chunks: chunks.length,
      wallMs: round(wallMs, 2),
      subsetMs: round(sumSubsetMs, 2),
      encodeMs: round(sumEncodeMs, 2),
      subsetPct: sumTotal > 0 ? round((sumSubsetMs / sumTotal) * 100, 1) : 0,
      encodePct: sumTotal > 0 ? round((sumEncodeMs / sumTotal) * 100, 1) : 0,
      totalSfntBytes,
      totalSfntKb: round(totalSfntBytes / 1024, 2),
      totalWoff2Bytes,
      totalWoff2Kb: round(totalWoff2Bytes / 1024, 2),
      avgChunkWoff2Kb: round(totalWoff2Bytes / chunks.length / 1024, 2),
      ratioVsSfntPct: round((totalWoff2Bytes / totalSfntBytes) * 100, 2),
      ratioVsOriginalPct: round((totalWoff2Bytes / fontBytes.byteLength) * 100, 2),
      validMagicCount,
    };
    results.push(entry);
    console.log(
      `[dynamic-100:1T] ${cfg.name.padEnd(28)} wall=${entry.wallMs}ms (sub=${entry.subsetMs}ms ${entry.subsetPct}%, enc=${entry.encodeMs}ms ${entry.encodePct}%) woff2=${entry.totalWoff2Kb}KB (${entry.ratioVsSfntPct}% of SFNT)`
    );
  }
  cache.free();
  return results;
}

async function benchCnFontSplitBaseline(fontBytes) {
  const outDir = path.join(SPIKE_DIR, 'tmp/cn-font-split');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const pkgJson = JSON.parse(
    fs.readFileSync(path.join(SPIKE_DIR, 'node_modules/cn-font-split/package.json'), 'utf8')
  );
  const { fontSplit } = await import('cn-font-split');

  const options = {
    input: fontBytes,
    outDir,
    silent: true,
    reporter: false,
    testHtml: false,
  };

  const t0 = performance.now();
  await fontSplit(options);
  const wallMs = performance.now() - t0;

  const files = fs.readdirSync(outDir);
  const woff2Files = files.filter((f) => f.endsWith('.woff2'));
  let totalWoff2Bytes = 0;
  for (const f of woff2Files) {
    totalWoff2Bytes += fs.statSync(path.join(outDir, f)).size;
  }

  // Also test single-threaded mode for an apples-to-apples 1-thread reference
  const outDir1T = path.join(SPIKE_DIR, 'tmp/cn-font-split-1t');
  fs.rmSync(outDir1T, { recursive: true, force: true });
  fs.mkdirSync(outDir1T, { recursive: true });
  const t1 = performance.now();
  await fontSplit({
    input: fontBytes,
    outDir: outDir1T,
    silent: true,
    reporter: false,
    testHtml: false,
    multiThreads: false,
  });
  const wallMs1T = performance.now() - t1;
  const woff2Files1T = fs.readdirSync(outDir1T).filter((f) => f.endsWith('.woff2'));
  let totalWoff2Bytes1T = 0;
  for (const f of woff2Files1T) {
    totalWoff2Bytes1T += fs.statSync(path.join(outDir1T, f)).size;
  }

  const res = {
    version: pkgJson.version,
    defaultMultiThread: {
      wallMs: round(wallMs, 2),
      chunkCount: woff2Files.length,
      totalWoff2Bytes,
      totalWoff2Kb: round(totalWoff2Bytes / 1024, 2),
      avgChunkKb: woff2Files.length ? round(totalWoff2Bytes / woff2Files.length / 1024, 2) : 0,
      ratioVsOriginalPct: round((totalWoff2Bytes / fontBytes.byteLength) * 100, 2),
    },
    singleThread: {
      wallMs: round(wallMs1T, 2),
      chunkCount: woff2Files1T.length,
      totalWoff2Bytes: totalWoff2Bytes1T,
      totalWoff2Kb: round(totalWoff2Bytes1T / 1024, 2),
      avgChunkKb: woff2Files1T.length
        ? round(totalWoff2Bytes1T / woff2Files1T.length / 1024, 2)
        : 0,
      ratioVsOriginalPct: round((totalWoff2Bytes1T / fontBytes.byteLength) * 100, 2),
    },
    optionsUsed: { silent: true, reporter: false, testHtml: false, multiThreads: 'default & false' },
  };
  console.log(
    `[cn-font-split v${res.version}] default=${res.defaultMultiThread.wallMs}ms chunks=${res.defaultMultiThread.chunkCount} total=${res.defaultMultiThread.totalWoff2Kb}KB | 1T=${res.singleThread.wallMs}ms`
  );
  return res;
}

function runCachingSubprocess(mode) {
  const stdout = execFileSync(process.execPath, [__filename, `--cache-worker=${mode}`], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

function benchCaching() {
  function runPairSet(label, uncachedMode, cachedMode, pairs) {
    const uncachedRuns = [];
    const cachedRuns = [];
    for (let i = 0; i < pairs; i++) {
      // Alternate order to avoid systematic thermal/frequency bias
      if (i % 2 === 0) {
        uncachedRuns.push(runCachingSubprocess(uncachedMode));
        cachedRuns.push(runCachingSubprocess(cachedMode));
      } else {
        cachedRuns.push(runCachingSubprocess(cachedMode));
        uncachedRuns.push(runCachingSubprocess(uncachedMode));
      }
    }
    const refHash = uncachedRuns[0].sha256;
    const refBytes = uncachedRuns[0].totalSfntBytes;
    const parityVerified = [...uncachedRuns, ...cachedRuns].every(
      (r) => r.sha256 === refHash && r.totalSfntBytes === refBytes
    );
    if (!parityVerified) {
      throw new Error(`Caching parity mismatch in ${label}!`);
    }

    const uncachedTotalMed = round(median(uncachedRuns.map((r) => r.totalMs)), 3);
    const cachedTotalMed = round(median(cachedRuns.map((r) => r.totalMs)), 3);
    const cachedCallsMed = round(median(cachedRuns.map((r) => r.subsetCallsMs)), 3);
    const cachedConstructMed = round(median(cachedRuns.map((r) => r.cacheConstructMs)), 3);
    const res = {
      pairs,
      parityVerified,
      totalSfntBytes: refBytes,
      sha256: refHash,
      uncachedMedianTotalMs: uncachedTotalMed,
      cachedMedianConstructMs: cachedConstructMed,
      cachedMedianCallsMs: cachedCallsMed,
      cachedMedianTotalMs: cachedTotalMed,
      uncachedWasmMemDeltaBytes: Math.round(median(uncachedRuns.map((r) => r.wasmMemDeltaBytes))),
      cachedWasmMemDeltaBytes: Math.round(median(cachedRuns.map((r) => r.wasmMemDeltaBytes))),
      uncachedRssDeltaBytes: Math.round(median(uncachedRuns.map((r) => r.rssDeltaBytes))),
      cachedRssDeltaBytes: Math.round(median(cachedRuns.map((r) => r.rssDeltaBytes))),
      speedupSubsetOnly: round(uncachedTotalMed / cachedCallsMed, 2),
      speedupWithCacheConstruct: round(uncachedTotalMed / cachedTotalMed, 2),
      savedMs: round(uncachedTotalMed - cachedTotalMed, 3),
      uncachedRuns,
      cachedRuns,
    };
    console.log(
      `[caching:${label} x${pairs}] uncachedMed=${res.uncachedMedianTotalMs}ms cachedMed=${res.cachedMedianTotalMs}ms (construct=${res.cachedMedianConstructMs}ms, calls=${res.cachedMedianCallsMs}ms) speedup=${res.speedupWithCacheConstruct}x (${res.speedupSubsetOnly}x calls-only) wasmMemDelta=${Math.round(res.cachedWasmMemDeltaBytes / 1024)}KB vs ${Math.round(res.uncachedWasmMemDeltaBytes / 1024)}KB`
    );
    return res;
  }

  const pretendard = runPairSet('Pretendard 100 calls', 'uncached', 'cached', 5);
  const noto = runPairSet('NotoOTF 20 calls', 'uncached-noto', 'cached-noto', 3);

  return { pretendard100Calls: pretendard, noto20Calls: noto };
}

async function runWorkerPool(fontBytes, chunks, modeCfg, workerCount) {
  const spawnStart = performance.now();
  const workers = [];
  const workerInitTimes = [];

  try {
    const readyPromises = [];
    for (let i = 0; i < workerCount; i++) {
      const w = new Worker(WORKER_PATH, {
        workerData: {
          fontBytes,
          mode: modeCfg.mode,
          transformGlyfLoca: modeCfg.transformGlyfLoca ?? false,
          quality: modeCfg.quality ?? 11,
        },
      });
      workers.push(w);
      readyPromises.push(
        new Promise((resolve, reject) => {
          const onMsg = (msg) => {
            if (msg && msg.type === 'ready') {
              w.off('message', onMsg);
              w.off('error', onErr);
              workerInitTimes.push(msg.initMs);
              resolve();
            }
          };
          const onErr = (err) => {
            w.off('message', onMsg);
            reject(err);
          };
          w.on('message', onMsg);
          w.on('error', onErr);
        })
      );
    }
    await Promise.all(readyPromises);
    const spawnAndInitMs = performance.now() - spawnStart;

    let nextIdx = 0;
    let completed = 0;
    let sumSubsetMs = 0;
    let sumEncodeMs = 0;
    let totalSfntBytes = 0;
    let totalWoff2Bytes = 0;
    let verifiedMagicCount = 0;

    const processStart = performance.now();
    await new Promise((resolve, reject) => {
      let failed = false;

      const dispatch = (w) => {
        if (failed) return;
        if (nextIdx >= chunks.length) return;
        const id = nextIdx++;
        w.postMessage({ type: 'job', id, codepoints: chunks[id] });
      };

      for (const w of workers) {
        w.on('message', (msg) => {
          if (failed || msg.type !== 'result') return;
          sumSubsetMs += msg.subsetMs;
          sumEncodeMs += msg.encodeMs;
          totalSfntBytes += msg.sfntBytes;
          totalWoff2Bytes += msg.woff2Bytes;
          if (msg.validMagic) verifiedMagicCount++;
          completed++;
          if (completed === chunks.length) {
            resolve();
          } else {
            dispatch(w);
          }
        });
        w.on('error', (err) => {
          if (failed) return;
          failed = true;
          reject(err);
        });
        dispatch(w);
      }
    });
    const processMs = performance.now() - processStart;
    const sumTotal = sumSubsetMs + sumEncodeMs;

    return {
      workers: workerCount,
      ok: true,
      spawnAndInitMs: round(spawnAndInitMs, 2),
      maxWorkerInitMs: round(Math.max(...workerInitTimes), 2),
      processMs: round(processMs, 2),
      totalWithSpawnMs: round(spawnAndInitMs + processMs, 2),
      sumSubsetMs: round(sumSubsetMs, 2),
      sumEncodeMs: round(sumEncodeMs, 2),
      subsetPct: sumTotal > 0 ? round((sumSubsetMs / sumTotal) * 100, 1) : null,
      encodePct: sumTotal > 0 ? round((sumEncodeMs / sumTotal) * 100, 1) : null,
      totalSfntKb: round(totalSfntBytes / 1024, 2),
      totalWoff2Kb: round(totalWoff2Bytes / 1024, 2),
      verifiedMagicCount,
    };
  } finally {
    // Graceful shutdown via message + exit event avoids a Bun 1.3.9 quirk where
    // Worker.terminate() can leave a pending promise that triggers early beforeExit(0).
    await Promise.all(
      workers.map(
        (w) =>
          new Promise((resolve) => {
            let settled = false;
            const done = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              resolve();
            };
            w.once('exit', done);
            const timer = setTimeout(() => {
              w.terminate().catch(() => {}).finally(done);
            }, 1500);
            try {
              w.postMessage({ type: 'shutdown' });
            } catch {
              w.terminate().catch(() => {}).finally(done);
            }
          })
      )
    );
  }
}

async function benchMultiWorker(fontBytes, chunks) {
  const modes = [
    { name: 'wawoff2', mode: 'wawoff2' },
    { name: 'ttf2woff2_no_transform_q11', mode: 'ttf2woff2', transformGlyfLoca: false, quality: 11 },
    { name: 'ttf2woff2_no_transform_q5', mode: 'ttf2woff2', transformGlyfLoca: false, quality: 5 },
  ];
  const workerCounts = [1, 4, 8];
  const byMode = {};

  for (const modeCfg of modes) {
    const entries = [];
    let baseProcessMs = null;
    let baseTotalMs = null;

    for (const count of workerCounts) {
      try {
        const res = await runWorkerPool(fontBytes, chunks, modeCfg, count);
        if (count === 1) {
          baseProcessMs = res.processMs;
          baseTotalMs = res.totalWithSpawnMs;
        }
        res.speedupVs1WorkerProcess =
          baseProcessMs ? round(baseProcessMs / res.processMs, 2) : null;
        res.speedupVs1WorkerTotal =
          baseTotalMs ? round(baseTotalMs / res.totalWithSpawnMs, 2) : null;
        entries.push(res);
        console.log(
          `[worker:${runtimeName}] ${modeCfg.name.padEnd(28)} w=${count} init=${res.spawnAndInitMs}ms proc=${res.processMs}ms total=${res.totalWithSpawnMs}ms speedup=${res.speedupVs1WorkerProcess}x/${res.speedupVs1WorkerTotal}x magic=${res.verifiedMagicCount}/100 woff2=${res.totalWoff2Kb}KB`
        );
      } catch (err) {
        const errMsg = err && err.stack ? err.stack : String(err);
        entries.push({ workers: count, ok: false, error: errMsg });
        console.error(`[worker:${runtimeName}] ${modeCfg.name} w=${count} FAILED: ${err.message || err}`);
      }
    }
    byMode[modeCfg.name] = entries;
  }

  return {
    runtime: runtimeName,
    version: runtimeVersion,
    cpuCores: os.cpus().length,
    modes: byMode,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  console.log(`=== Spike 2 Benchmark (${runtimeName} ${runtimeVersion}, ${os.cpus().length} logical CPUs) ===`);

  const pretendardBytes = new Uint8Array(fs.readFileSync(PRETENDARD_TTF));
  const wasmLoadStart = performance.now();
  const wasm = loadWasm();
  const wasmLoadMs = performance.now() - wasmLoadStart;

  const mappedPretendard = wasm.list_mapped_codepoints(pretendardBytes);
  const chunks100 = partitionIntoChunks(mappedPretendard, 100);
  console.log(
    `Loaded Pretendard-Regular.ttf (${round(pretendardBytes.byteLength / 1024, 1)} KB), mapped codepoints=${mappedPretendard.length}, chunks=100`
  );

  if (workersOnly) {
    const mw = await benchMultiWorker(pretendardBytes, chunks100);
    mergeResultsJson({
      multiWorker: {
        [runtimeName]: mw,
      },
    });
    console.log(`Merged multiWorker.${runtimeName} into results.json`);
    return;
  }

  const notoBytes = new Uint8Array(fs.readFileSync(NOTO_OTF));
  const mappedNoto = wasm.list_mapped_codepoints(notoBytes);
  const staticPretendard = buildStatic500Codepoints(mappedPretendard);
  const staticNoto = buildStatic500Codepoints(mappedNoto);

  const wawoff2LoadStart = performance.now();
  const wawoff2 = loadWawoff2();
  const tinyCache = new wasm.FontCache(pretendardBytes);
  const tinySfnt = tinyCache.subset(new Uint32Array([0x41]));
  await wawoff2.compress(tinySfnt);
  const wawoff2InitAndWarmMs = performance.now() - wawoff2LoadStart;
  tinyCache.free();

  console.log(
    `Static 500cp Pretendard: total=${staticPretendard.codepoints.length} (ASCII=${staticPretendard.asciiCount}, Hangul=${staticPretendard.hangulCount}, other=${staticPretendard.otherCount})`
  );
  console.log(
    `Static 500cp NotoOTF: total=${staticNoto.codepoints.length} (ASCII=${staticNoto.asciiCount}, Hangul=${staticNoto.hangulCount}, other=${staticNoto.otherCount})`
  );

  const binarySizes = collectBinarySizes();
  console.log(
    `Binary sizes: with ttf2woff2=${binarySizes.skeraWithTtf2woff2?.kb}KB (gz=${binarySizes.skeraWithTtf2woff2?.gzip9Kb}KB), without=${binarySizes.skeraWithoutTtf2woff2?.kb}KB (gz=${binarySizes.skeraWithoutTtf2woff2?.gzip9Kb}KB), delta=+${binarySizes.ttf2woff2AddedKb}KB (gz=+${binarySizes.ttf2woff2AddedGzip9Kb}KB), wawoff2 compress_binding.js=${binarySizes.wawoff2CompressBindingJs?.kb}KB (gz=${binarySizes.wawoff2CompressBindingJs?.gzip9Kb}KB)`
  );

  const staticPretendardResults = await benchStaticFont(
    'Pretendard-TTF',
    pretendardBytes,
    staticPretendard.codepoints,
    wasm,
    wawoff2,
    5,
    false
  );
  const staticNotoResults = await benchStaticFont(
    'NotoSansCJKkr-OTF',
    notoBytes,
    staticNoto.codepoints,
    wasm,
    wawoff2,
    3,
    true
  );

  const dynamic100 = await benchDynamic100SingleThread(
    pretendardBytes,
    chunks100,
    wasm,
    wawoff2
  );

  const cnFontSplitBaseline = await benchCnFontSplitBaseline(pretendardBytes);
  const caching = benchCaching();
  const multiWorker = await benchMultiWorker(pretendardBytes, chunks100);

  const pkgMeta = JSON.parse(fs.readFileSync(path.join(SPIKE_DIR, 'package.json'), 'utf8'));
  const results = {
    meta: {
      timestamp: new Date().toISOString(),
      platform: `${os.platform()}-${os.arch()}`,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      cpuCores: os.cpus().length,
      nodeVersion: process.version,
      dependencies: pkgMeta.dependencies,
      pretendardBytes: pretendardBytes.byteLength,
      pretendardMappedCodepoints: mappedPretendard.length,
      notoBytes: notoBytes.byteLength,
      notoMappedCodepoints: mappedNoto.length,
      wasmLoadMs: round(wasmLoadMs, 2),
      wawoff2InitAndWarmMs: round(wawoff2InitAndWarmMs, 2),
    },
    binarySizes,
    static1Chunk: {
      pretendard500: {
        composition: {
          total: staticPretendard.codepoints.length,
          ascii: staticPretendard.asciiCount,
          hangul: staticPretendard.hangulCount,
          other: staticPretendard.otherCount,
        },
        runs: staticPretendardResults,
      },
      notoCff500: {
        composition: {
          total: staticNoto.codepoints.length,
          ascii: staticNoto.asciiCount,
          hangul: staticNoto.hangulCount,
          other: staticNoto.otherCount,
        },
        runs: staticNotoResults,
      },
    },
    dynamic100Chunks: {
      font: 'Pretendard-Regular.ttf',
      chunkCount: 100,
      mappedCodepoints: mappedPretendard.length,
      minChunkSize: Math.min(...chunks100.map((c) => c.length)),
      maxChunkSize: Math.max(...chunks100.map((c) => c.length)),
      singleThreaded: dynamic100,
    },
    cnFontSplitBaseline,
    caching,
    multiWorker: {
      [runtimeName]: multiWorker,
    },
  };

  mergeResultsJson(results);
  console.log(`Wrote results to ${path.join(SPIKE_DIR, 'results.json')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
