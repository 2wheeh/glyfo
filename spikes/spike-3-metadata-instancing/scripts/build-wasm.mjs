import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_DIR = path.resolve(__dirname, '..');
const TMP_DIR = path.join(SPIKE_DIR, 'tmp');

// Spike 1 baseline: skera 0.10.0 (same opt-level="z", lto=true, cgu=1, panic=abort, strip=true)
const SPIKE1_BASELINE = {
  preWasmOpt: { rawBytes: 910906, gzipBytes: 311393, brotliBytes: 247651 },
  postWasmOptOz: { rawBytes: 852740, gzipBytes: 312652, brotliBytes: 248921 },
};

mkdirSync(TMP_DIR, { recursive: true });

function measureSizes(filePath) {
  const buf = readFileSync(filePath);
  const gzip = zlib.gzipSync(buf, { level: 9 });
  const brotli = zlib.brotliCompressSync(buf, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
    },
  });
  return {
    rawBytes: buf.length,
    gzipBytes: gzip.length,
    brotliBytes: brotli.length,
  };
}

function deltaVs(actual, base) {
  const pct = (a, b) => Number((((a - b) / b) * 100).toFixed(2));
  return {
    rawDeltaBytes: actual.rawBytes - base.rawBytes,
    rawDeltaPct: pct(actual.rawBytes, base.rawBytes),
    gzipDeltaBytes: actual.gzipBytes - base.gzipBytes,
    gzipDeltaPct: pct(actual.gzipBytes, base.gzipBytes),
    brotliDeltaBytes: actual.brotliBytes - base.brotliBytes,
    brotliDeltaPct: pct(actual.brotliBytes, base.brotliBytes),
  };
}

function getLockedVersion(crateDir, pkgName) {
  try {
    const cargoLock = readFileSync(path.join(crateDir, 'Cargo.lock'), 'utf8');
    const re = new RegExp(`name = "${pkgName}"\\nversion = "([^"]+)"`);
    const m = cargoLock.match(re);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function runWasmOptWithFlags(inputPath, outputPath, extraFlags) {
  const args = ['-Oz', ...extraFlags, inputPath, '-o', outputPath];
  const startedAt = performance.now();
  const res = spawnSync('wasm-opt', args, {
    cwd: SPIKE_DIR,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  const durationMs = Number((performance.now() - startedAt).toFixed(1));
  return { status: res.status, durationMs, stderr: (res.stderr || '').trim(), command: `wasm-opt ${args.join(' ')}` };
}

function optimizeWasm(preOptPath, outPath) {
  const defaultFlags = ['--enable-bulk-memory', '--enable-nontrapping-float-to-int'];
  let res = runWasmOptWithFlags(preOptPath, outPath, defaultFlags);
  if (res.status === 0) {
    return { flags: defaultFlags, durationMs: res.durationMs, command: res.command };
  }
  const candidates = [
    '--enable-bulk-memory',
    '--enable-nontrapping-float-to-int',
    '--enable-sign-ext',
    '--enable-mutable-globals',
    '--enable-reference-types',
    '--enable-multivalue',
    '--enable-extended-const',
    '--enable-simd',
  ];
  const testOut = path.join(TMP_DIR, 'probe-flags.wasm');
  const flags = [];
  for (const f of candidates) {
    flags.push(f);
    res = runWasmOptWithFlags(preOptPath, testOut, flags);
    if (res.status === 0) {
      const finalRes = runWasmOptWithFlags(preOptPath, outPath, flags);
      if (finalRes.status !== 0) throw new Error(`wasm-opt failed: ${finalRes.stderr}`);
      return { flags, durationMs: finalRes.durationMs, command: finalRes.command };
    }
  }
  throw new Error(`Could not find working wasm-opt flags. Last stderr:\n${res.stderr}`);
}

function buildCrate({ label, dirName, wasmName, allowFailure = false }) {
  const crateDir = path.join(SPIKE_DIR, dirName);
  const pkgDir = path.join(crateDir, 'pkg');
  console.log(`\n=== Building ${label} (${dirName}) ===`);
  rmSync(pkgDir, { recursive: true, force: true });

  const startedAt = performance.now();
  const res = spawnSync('wasm-pack', ['build', '--target', 'nodejs', '--release', '--out-dir', './pkg'], {
    cwd: crateDir,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  const buildDurationMs = Number((performance.now() - startedAt).toFixed(1));

  if (res.status !== 0) {
    const combinedErr = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    console.error(`${label} wasm-pack failed (exit ${res.status}):\n${combinedErr.slice(0, 2000)}`);
    if (!allowFailure) {
      throw new Error(`${label} build failed with exit code ${res.status}`);
    }
    return {
      label,
      dirName,
      status: 'failed',
      exitCode: res.status,
      buildDurationMs,
      stderr: combinedErr,
    };
  }

  const finalWasmPath = path.join(pkgDir, wasmName);
  const preOptPath = path.join(TMP_DIR, `${wasmName}.pre-opt.wasm`);
  copyFileSync(finalWasmPath, preOptPath);

  const preSizes = measureSizes(preOptPath);
  const opt = optimizeWasm(preOptPath, finalWasmPath);
  const postSizes = measureSizes(finalWasmPath);

  console.log(`${label} pre-opt: `, preSizes, `(${buildDurationMs} ms)`);
  console.log(`${label} post-opt:`, postSizes, `[${opt.flags.join(' ')}] (${opt.durationMs} ms)`);

  return {
    label,
    dirName,
    status: 'ok',
    exitCode: 0,
    buildDurationMs,
    wasmOptFlags: opt.flags,
    wasmOptDurationMs: opt.durationMs,
    preWasmOpt: preSizes,
    postWasmOptOz: postSizes,
    crates: {
      readFonts: getLockedVersion(crateDir, 'read-fonts'),
      skrifa: getLockedVersion(crateDir, 'skrifa'),
      writeFonts: getLockedVersion(crateDir, 'write-fonts'),
      skeravar: getLockedVersion(crateDir, 'skeravar'),
      serde: getLockedVersion(crateDir, 'serde'),
      serdeJson: getLockedVersion(crateDir, 'serde_json'),
      wasmBindgen: getLockedVersion(crateDir, 'wasm-bindgen'),
    },
  };
}

const metadataCrate = buildCrate({
  label: 'spike3-metadata-wasm (read-fonts + skrifa + serde_json)',
  dirName: 'crate',
  wasmName: 'spike3_metadata_wasm_bg.wasm',
  allowFailure: false,
});

const skeravarCrate = buildCrate({
  label: 'spike3-skeravar-wasm (skeravar 1.1.0)',
  dirName: 'crate-skeravar',
  wasmName: 'spike3_skeravar_wasm_bg.wasm',
  allowFailure: true,
});

const report = {
  generatedAt: new Date().toISOString(),
  toolchain: {
    rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim(),
    wasmPack: execFileSync('wasm-pack', ['--version'], { encoding: 'utf8' }).trim(),
    wasmOpt: execFileSync('wasm-opt', ['--version'], { encoding: 'utf8' }).trim(),
    node: process.version,
  },
  spike1SkeraBaseline: SPIKE1_BASELINE,
  metadataCrate,
  skeravarCrate:
    skeravarCrate.status === 'ok'
      ? {
          ...skeravarCrate,
          deltaVsSpike1SkeraPreOpt: deltaVs(skeravarCrate.preWasmOpt, SPIKE1_BASELINE.preWasmOpt),
          deltaVsSpike1SkeraPostOpt: deltaVs(
            skeravarCrate.postWasmOptOz,
            SPIKE1_BASELINE.postWasmOptOz,
          ),
        }
      : skeravarCrate,
};

writeFileSync(path.join(TMP_DIR, 'wasm-sizes.json'), JSON.stringify(report, null, 2) + '\n');
console.log('\nSaved tmp/wasm-sizes.json');
