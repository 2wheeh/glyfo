import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_DIR = path.resolve(__dirname, '..');
const CRATE_DIR = path.join(SPIKE_DIR, 'crate');
const TMP_DIR = path.join(SPIKE_DIR, 'tmp');
const PKG_WOFF2_DIR = path.join(CRATE_DIR, 'pkg');
const PKG_WOFF1_WOFF2_DIR = path.join(TMP_DIR, 'pkg-woff1-woff2');
const WASM_OPT_FLAGS = ['--enable-bulk-memory', '--enable-nontrapping-float-to-int'];

const SPIKE_1_BASELINE = {
  sizeOptPreWasmOpt: {
    rawBytes: 910906,
    gzipBytes: 311393,
    brotliBytes: 247651,
  },
  sizeOptPostWasmOpt: {
    rawBytes: 852740,
    gzipBytes: 312652,
    brotliBytes: 248921,
  },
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

function diffSizes(a, b) {
  return {
    rawBytes: a.rawBytes - b.rawBytes,
    rawPct: Number((((a.rawBytes - b.rawBytes) / b.rawBytes) * 100).toFixed(2)),
    gzipBytes: a.gzipBytes - b.gzipBytes,
    gzipPct: Number((((a.gzipBytes - b.gzipBytes) / b.gzipBytes) * 100).toFixed(2)),
    brotliBytes: a.brotliBytes - b.brotliBytes,
    brotliPct: Number((((a.brotliBytes - b.brotliBytes) / b.brotliBytes) * 100).toFixed(2)),
  };
}

function runWasmPack(args) {
  const startedAt = performance.now();
  const res = spawnSync('wasm-pack', args, {
    cwd: CRATE_DIR,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  const durationMs = Number((performance.now() - startedAt).toFixed(1));
  if (res.status !== 0) {
    process.stderr.write(res.stdout || '');
    process.stderr.write(res.stderr || '');
    throw new Error(`wasm-pack ${args.join(' ')} failed with exit code ${res.status}`);
  }
  return {
    command: `wasm-pack ${args.join(' ')}`,
    durationMs,
  };
}

function runWasmOpt(inputPath, outputPath) {
  const args = ['-Oz', ...WASM_OPT_FLAGS, inputPath, '-o', outputPath];
  const startedAt = performance.now();
  const res = spawnSync('wasm-opt', args, {
    cwd: SPIKE_DIR,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  const durationMs = Number((performance.now() - startedAt).toFixed(1));
  if (res.status !== 0) {
    process.stderr.write(res.stderr || '');
    throw new Error(`wasm-opt ${args.join(' ')} failed with exit code ${res.status}`);
  }
  return {
    command: `wasm-opt ${args.join(' ')}`,
    durationMs,
  };
}

function getLockedVersion(cargoLock, pkgName) {
  const re = new RegExp(`name = "${pkgName}"\\nversion = "([^"]+)"`);
  const m = cargoLock.match(re);
  return m ? m[1] : null;
}

console.log('=== Variant 1: WOFF2-only (wuff default-features=false, features=["brotli"]) ===');
rmSync(PKG_WOFF2_DIR, { recursive: true, force: true });
const woff2Build = runWasmPack(['build', '--target', 'nodejs', '--release', '--out-dir', './pkg']);
const woff2FinalWasm = path.join(PKG_WOFF2_DIR, 'skera_woff2_spike_bg.wasm');
const woff2PreOptWasm = path.join(TMP_DIR, 'woff2-only-pre-opt.wasm');
copyFileSync(woff2FinalWasm, woff2PreOptWasm);
const woff2PreOptSizes = measureSizes(woff2PreOptWasm);
const woff2Opt = runWasmOpt(woff2PreOptWasm, woff2FinalWasm);
const woff2PostOptSizes = measureSizes(woff2FinalWasm);
console.log('WOFF2-only pre-opt:', woff2PreOptSizes, `(${woff2Build.durationMs} ms)`);
console.log('WOFF2-only post-opt:', woff2PostOptSizes, `(${woff2Opt.durationMs} ms)`);

console.log('\n=== Variant 2: WOFF1+WOFF2 (wuff features=["brotli", "z"]) ===');
rmSync(PKG_WOFF1_WOFF2_DIR, { recursive: true, force: true });
const woff1Build = runWasmPack([
  'build',
  '--target',
  'nodejs',
  '--release',
  '--out-dir',
  PKG_WOFF1_WOFF2_DIR,
  '--',
  '--features',
  'woff1',
]);
const woff1FinalWasm = path.join(PKG_WOFF1_WOFF2_DIR, 'skera_woff2_spike_bg.wasm');
const woff1PreOptWasm = path.join(TMP_DIR, 'woff1-woff2-pre-opt.wasm');
copyFileSync(woff1FinalWasm, woff1PreOptWasm);
const woff1PreOptSizes = measureSizes(woff1PreOptWasm);
const woff1Opt = runWasmOpt(woff1PreOptWasm, woff1FinalWasm);
const woff1PostOptSizes = measureSizes(woff1FinalWasm);
console.log('WOFF1+WOFF2 pre-opt:', woff1PreOptSizes, `(${woff1Build.durationMs} ms)`);
console.log('WOFF1+WOFF2 post-opt:', woff1PostOptSizes, `(${woff1Opt.durationMs} ms)`);

const woff1DeltaPreOpt = diffSizes(woff1PreOptSizes, woff2PreOptSizes);
const woff1DeltaPostOpt = diffSizes(woff1PostOptSizes, woff2PostOptSizes);
if (woff1DeltaPostOpt.rawBytes <= 0) {
  throw new Error(`Expected WOFF1+WOFF2 to exceed WOFF2-only post-opt size, got delta=${woff1DeltaPostOpt.rawBytes}`);
}

const wawoff2BuildDir = path.join(SPIKE_DIR, 'node_modules', 'wawoff2', 'build');
const wawoff2Files = readdirSync(wawoff2BuildDir).sort();
const wawoff2DecompressPath = path.join(wawoff2BuildDir, 'decompress_binding.js');
const wawoff2CompressPath = path.join(wawoff2BuildDir, 'compress_binding.js');
const wawoff2DecompressSizes = measureSizes(wawoff2DecompressPath);
const wawoff2CompressSizes = measureSizes(wawoff2CompressPath);
const wawoff2AllFiles = Object.fromEntries(
  wawoff2Files.map((file) => {
    const full = path.join(wawoff2BuildDir, file);
    return [file, measureSizes(full)];
  }),
);

console.log('\n=== wawoff2 build artifacts ===');
console.log('Files:', wawoff2Files);
console.log('decompress_binding.js:', wawoff2DecompressSizes);
console.log('compress_binding.js:', wawoff2CompressSizes);

const woff2DeltaVsSpike1PostOpt = diffSizes(woff2PostOptSizes, SPIKE_1_BASELINE.sizeOptPostWasmOpt);
const woff2DeltaVsSpike1PreOpt = diffSizes(woff2PreOptSizes, SPIKE_1_BASELINE.sizeOptPreWasmOpt);
const woff1DeltaVsSpike1PostOpt = diffSizes(woff1PostOptSizes, SPIKE_1_BASELINE.sizeOptPostWasmOpt);
const wuffAddedVsWawoff2DecompressPostOpt = diffSizes(woff2DeltaVsSpike1PostOpt, wawoff2DecompressSizes);

console.log('\n=== Key Deltas (post wasm-opt -Oz) ===');
console.log('WOFF2-only vs Spike 1 baseline:', woff2DeltaVsSpike1PostOpt);
console.log('WOFF1+WOFF2 vs WOFF2-only (WOFF1 cost):', woff1DeltaPostOpt);
console.log('WOFF1+WOFF2 vs Spike 1 baseline:', woff1DeltaVsSpike1PostOpt);
console.log('Added wuff (WOFF2-only) minus wawoff2 decompress_binding.js:', wuffAddedVsWawoff2DecompressPostOpt);

const cargoLock = readFileSync(path.join(CRATE_DIR, 'Cargo.lock'), 'utf8');
const report = {
  generatedAt: new Date().toISOString(),
  toolchain: {
    rustc: execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim(),
    wasmPack: execFileSync('wasm-pack', ['--version'], { encoding: 'utf8' }).trim(),
    wasmOpt: execFileSync('wasm-opt', ['--version'], { encoding: 'utf8' }).trim(),
    wasmOptFlags: WASM_OPT_FLAGS,
    crates: {
      skera: getLockedVersion(cargoLock, 'skera'),
      readFonts: getLockedVersion(cargoLock, 'read-fonts'),
      writeFonts: getLockedVersion(cargoLock, 'write-fonts'),
      skrifa: getLockedVersion(cargoLock, 'skrifa'),
      wuff: getLockedVersion(cargoLock, 'wuff'),
      brotliDecompressor: getLockedVersion(cargoLock, 'brotli-decompressor'),
      flate2: getLockedVersion(cargoLock, 'flate2'),
      wasmBindgen: getLockedVersion(cargoLock, 'wasm-bindgen'),
      serde: getLockedVersion(cargoLock, 'serde'),
      serdeJson: getLockedVersion(cargoLock, 'serde_json'),
    },
  },
  spike1Baseline: SPIKE_1_BASELINE,
  variants: {
    woff2Only: {
      features: 'wuff ["brotli"] (default-features = false)',
      build: woff2Build,
      opt: woff2Opt,
      preOpt: woff2PreOptSizes,
      postOpt: woff2PostOptSizes,
    },
    woff1AndWoff2: {
      features: 'wuff ["brotli", "z"] (--features woff1)',
      build: woff1Build,
      opt: woff1Opt,
      preOpt: woff1PreOptSizes,
      postOpt: woff1PostOptSizes,
    },
  },
  wawoff2: {
    files: wawoff2Files,
    allFiles: wawoff2AllFiles,
    decompressBindingJs: wawoff2DecompressSizes,
    compressBindingJs: wawoff2CompressSizes,
  },
  deltas: {
    woff2OnlyVsSpike1PreOpt: woff2DeltaVsSpike1PreOpt,
    woff2OnlyVsSpike1PostOpt: woff2DeltaVsSpike1PostOpt,
    woff1AndWoff2VsSpike1PostOpt: woff1DeltaVsSpike1PostOpt,
    woff1SupportPreOpt: woff1DeltaPreOpt,
    woff1SupportPostOpt: woff1DeltaPostOpt,
    wuffDeltaMinusWawoff2DecompressPostOpt: {
      rawBytes: woff2DeltaVsSpike1PostOpt.rawBytes - wawoff2DecompressSizes.rawBytes,
      gzipBytes: woff2DeltaVsSpike1PostOpt.gzipBytes - wawoff2DecompressSizes.gzipBytes,
      brotliBytes: woff2DeltaVsSpike1PostOpt.brotliBytes - wawoff2DecompressSizes.brotliBytes,
    },
    combinedSpike1PlusWawoff2DecompressPostOpt: {
      rawBytes: SPIKE_1_BASELINE.sizeOptPostWasmOpt.rawBytes + wawoff2DecompressSizes.rawBytes,
      gzipBytes: SPIKE_1_BASELINE.sizeOptPostWasmOpt.gzipBytes + wawoff2DecompressSizes.gzipBytes,
      brotliBytes: SPIKE_1_BASELINE.sizeOptPostWasmOpt.brotliBytes + wawoff2DecompressSizes.brotliBytes,
    },
    woff2OnlyVsSpike1PlusWawoff2DecompressPostOpt: diffSizes(woff2PostOptSizes, {
      rawBytes: SPIKE_1_BASELINE.sizeOptPostWasmOpt.rawBytes + wawoff2DecompressSizes.rawBytes,
      gzipBytes: SPIKE_1_BASELINE.sizeOptPostWasmOpt.gzipBytes + wawoff2DecompressSizes.gzipBytes,
      brotliBytes: SPIKE_1_BASELINE.sizeOptPostWasmOpt.brotliBytes + wawoff2DecompressSizes.brotliBytes,
    }),
  },
};

writeFileSync(path.join(TMP_DIR, 'wasm-sizes.json'), JSON.stringify(report, null, 2) + '\n');
console.log('\nSaved tmp/wasm-sizes.json');
