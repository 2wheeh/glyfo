import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_DIR = path.resolve(__dirname, '..');
const CRATE_DIR = path.join(SPIKE_DIR, 'crate');
const TMP_DIR = path.join(SPIKE_DIR, 'tmp');
const PKG_DEFAULT_DIR = path.join(TMP_DIR, 'pkg-default');
const PKG_PROBE_DIR = path.join(TMP_DIR, 'pkg-wasmpack-opt-probe');
const PKG_FINAL_DIR = path.join(CRATE_DIR, 'pkg');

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

function runWasmPack(args, { allowFailure = false } = {}) {
  const startedAt = performance.now();
  const res = spawnSync('wasm-pack', args, {
    cwd: CRATE_DIR,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  const durationMs = Number((performance.now() - startedAt).toFixed(1));
  if (res.status !== 0 && !allowFailure) {
    process.stderr.write(res.stdout || '');
    process.stderr.write(res.stderr || '');
    throw new Error(`wasm-pack ${args.join(' ')} failed with exit code ${res.status}`);
  }
  return {
    command: `wasm-pack ${args.join(' ')}`,
    status: res.status,
    durationMs,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
  };
}

function runWasmOpt(inputPath, outputPath, extraFlags) {
  const args = ['-Oz', ...extraFlags, inputPath, '-o', outputPath];
  const startedAt = performance.now();
  const res = spawnSync('wasm-opt', args, {
    cwd: SPIKE_DIR,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  const durationMs = Number((performance.now() - startedAt).toFixed(1));
  return {
    command: `wasm-opt ${args.join(' ')}`,
    status: res.status,
    durationMs,
    stderr: (res.stderr || '').trim(),
  };
}

console.log('=== Stage (a): Default release profile (opt-level=3, lto=false, codegen-units=16, panic=unwind, strip=none) ===');
rmSync(PKG_DEFAULT_DIR, { recursive: true, force: true });
const defaultBuild = runWasmPack([
  'build',
  '--target',
  'nodejs',
  '--profile',
  'release-default',
  '--no-opt',
  '--out-dir',
  PKG_DEFAULT_DIR,
]);
const defaultWasmPath = path.join(PKG_DEFAULT_DIR, 'skera_wasm_spike_bg.wasm');
const defaultSizes = measureSizes(defaultWasmPath);
console.log('Default release:', defaultSizes, `(${defaultBuild.durationMs} ms)`);

console.log('\n=== Probe: wasm-pack built-in wasm-opt on release-default (no wasm-opt=false metadata) ===');
rmSync(PKG_PROBE_DIR, { recursive: true, force: true });
const wasmPackOptProbe = runWasmPack(
  [
    'build',
    '--target',
    'nodejs',
    '--profile',
    'release-default',
    '--out-dir',
    PKG_PROBE_DIR,
  ],
  { allowFailure: true },
);
console.log('wasm-pack opt probe exit code:', wasmPackOptProbe.status);
if (wasmPackOptProbe.status !== 0) {
  console.log('stderr:', wasmPackOptProbe.stderr.slice(0, 1200));
} else {
  console.log('wasm-pack built-in wasm-opt succeeded:', measureSizes(path.join(PKG_PROBE_DIR, 'skera_wasm_spike_bg.wasm')));
}

console.log('\n=== Stage (b): Size-optimized release profile (opt-level="z", lto=true, codegen-units=1, panic=abort, strip=true, wasm-opt=false) ===');
rmSync(PKG_FINAL_DIR, { recursive: true, force: true });
const sizeOptBuild = runWasmPack([
  'build',
  '--target',
  'nodejs',
  '--release',
  '--out-dir',
  './pkg',
]);
const finalWasmPath = path.join(PKG_FINAL_DIR, 'skera_wasm_spike_bg.wasm');
const preOptWasmPath = path.join(TMP_DIR, 'sizeopt-pre-wasmopt.wasm');
copyFileSync(finalWasmPath, preOptWasmPath);
const sizeOptSizes = measureSizes(preOptWasmPath);
console.log('Size-opt (pre wasm-opt):', sizeOptSizes, `(${sizeOptBuild.durationMs} ms)`);

console.log('\n=== Probe: bare wasm-opt -Oz (no --enable-* flags) on Rust 1.93.1 output ===');
const bareProbeOut = path.join(TMP_DIR, 'probe-bare.wasm');
const bareProbe = runWasmOpt(preOptWasmPath, bareProbeOut, []);
console.log('Bare wasm-opt -Oz exit code:', bareProbe.status);
if (bareProbe.stderr) {
  console.log('Bare wasm-opt -Oz stderr:\n' + bareProbe.stderr.slice(0, 1500));
}

console.log('\n=== Stage (c): Find minimal required --enable-* flags for wasm-opt -Oz ===');
const candidateFlags = [
  '--enable-bulk-memory',
  '--enable-nontrapping-float-to-int',
  '--enable-sign-ext',
  '--enable-mutable-globals',
  '--enable-reference-types',
  '--enable-multivalue',
  '--enable-extended-const',
  '--enable-simd',
];

const probeLog = [];
let workingFlags = null;
const testOut = path.join(TMP_DIR, 'probe-flags.wasm');

if (bareProbe.status === 0) {
  workingFlags = [];
  probeLog.push({ flags: [], status: 0, stderr: bareProbe.stderr });
} else {
  probeLog.push({ flags: [], status: bareProbe.status, stderr: bareProbe.stderr });
  const progressive = [];
  for (const flag of candidateFlags) {
    progressive.push(flag);
    const res = runWasmOpt(preOptWasmPath, testOut, progressive);
    probeLog.push({ flags: [...progressive], status: res.status, stderr: res.stderr });
    console.log(`  try [${progressive.join(' ')}] -> exit ${res.status}`);
    if (res.status === 0) {
      workingFlags = [...progressive];
      break;
    }
  }
}

if (!workingFlags) {
  throw new Error('Could not find working wasm-opt flag combination');
}

// Minimize the flag set by dropping each flag one at a time
const minimalFlags = [];
let remaining = [...workingFlags];
for (let i = 0; i < workingFlags.length; i++) {
  const flag = workingFlags[i];
  const withoutFlag = remaining.filter((f) => f !== flag);
  const res = runWasmOpt(preOptWasmPath, testOut, withoutFlag);
  if (res.status === 0) {
    console.log(`  drop optional flag: ${flag}`);
    remaining = withoutFlag;
  } else {
    minimalFlags.push(flag);
  }
}

console.log('Minimal required wasm-opt flags:', minimalFlags.join(' ') || '(none)');

const finalOptRun = runWasmOpt(preOptWasmPath, finalWasmPath, minimalFlags);
if (finalOptRun.status !== 0) {
  throw new Error(`Final wasm-opt failed: ${finalOptRun.stderr}`);
}
const postOptSizes = measureSizes(finalWasmPath);
console.log('Final (post wasm-opt -Oz):', postOptSizes, `(${finalOptRun.durationMs} ms)`);

// Also check wasm-opt -Oz with --all-features for comparison? No, stick to minimal flags.
const wasmOptVersion = execFileSync('wasm-opt', ['--version'], { encoding: 'utf8' }).trim();
const wasmPackVersion = execFileSync('wasm-pack', ['--version'], { encoding: 'utf8' }).trim();
const rustcVersion = execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim();

const cargoLock = readFileSync(path.join(CRATE_DIR, 'Cargo.lock'), 'utf8');
function getLockedVersion(pkgName) {
  const re = new RegExp(`name = "${pkgName}"\\nversion = "([^"]+)"`);
  const m = cargoLock.match(re);
  return m ? m[1] : null;
}

const report = {
  generatedAt: new Date().toISOString(),
  toolchain: {
    rustc: rustcVersion,
    wasmPack: wasmPackVersion,
    wasmOpt: wasmOptVersion,
    crates: {
      skera: getLockedVersion('skera'),
      readFonts: getLockedVersion('read-fonts'),
      writeFonts: getLockedVersion('write-fonts'),
      skrifa: getLockedVersion('skrifa'),
      wasmBindgen: getLockedVersion('wasm-bindgen'),
    },
  },
  probes: {
    wasmPackBuiltInOpt: {
      command: wasmPackOptProbe.command,
      status: wasmPackOptProbe.status,
      durationMs: wasmPackOptProbe.durationMs,
      stderr: wasmPackOptProbe.stderr,
      sizes: wasmPackOptProbe.status === 0
        ? measureSizes(path.join(PKG_PROBE_DIR, 'skera_wasm_spike_bg.wasm'))
        : null,
    },
    bareWasmOptOz: {
      command: bareProbe.command,
      status: bareProbe.status,
      stderr: bareProbe.stderr,
    },
    flagDiscovery: probeLog,
  },
  stages: {
    defaultRelease: {
      profile: 'release-default (opt-level=3, lto=false, codegen-units=16, panic=unwind, strip=none)',
      buildDurationMs: defaultBuild.durationMs,
      ...defaultSizes,
    },
    sizeOptPreWasmOpt: {
      profile: 'release (opt-level="z", lto=true, codegen-units=1, panic=abort, strip=true, wasm-opt=false)',
      buildDurationMs: sizeOptBuild.durationMs,
      ...sizeOptSizes,
    },
    sizeOptPostWasmOpt: {
      profile: `wasm-opt -Oz ${minimalFlags.join(' ')}`.trim(),
      wasmOptFlags: minimalFlags,
      wasmOptDurationMs: finalOptRun.durationMs,
      ...postOptSizes,
    },
  },
};

writeFileSync(path.join(TMP_DIR, 'wasm-sizes.json'), JSON.stringify(report, null, 2) + '\n');
console.log('\nSaved tmp/wasm-sizes.json');
