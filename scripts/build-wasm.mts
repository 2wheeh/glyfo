import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { buildWoff2Wasm } from './build-woff2-wasm.mts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CRATE_DIR = path.join(REPO_ROOT, 'crates', 'glyfo-wasm');
const DEFAULT_OUT_DIR = path.join(CRATE_DIR, 'pkg');
const WASM_OPT_FLAGS = ['-Oz', '--enable-bulk-memory', '--enable-nontrapping-float-to-int'];
const EXPECTED_FILES = ['glyfo_wasm.js', 'glyfo_wasm.d.ts', 'glyfo_wasm_bg.wasm'] as const;

function parseOutDir(argv: readonly string[]): string {
  let outDir = DEFAULT_OUT_DIR;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir') {
      const value = argv[i + 1];
      if (!value) {
        throw new Error('Missing value for --out-dir');
      }
      outDir = path.resolve(REPO_ROOT, value);
      i += 1;
    } else if (arg?.startsWith('--out-dir=')) {
      const value = arg.slice('--out-dir='.length);
      if (!value) {
        throw new Error('Missing value for --out-dir=');
      }
      outDir = path.resolve(REPO_ROOT, value);
    } else {
      throw new Error(`Unknown argument: ${arg ?? ''}`);
    }
  }
  return outDir;
}

function run(command: string, args: readonly string[], cwd: string): void {
  const startedAt = performance.now();
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
  });
  const elapsedMs = (performance.now() - startedAt).toFixed(1);
  if (result.error) {
    throw new Error(`Failed to execute ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with code ${result.status}`);
  }
  console.log(`${command} finished in ${elapsedMs} ms`);
}

function measureSizes(filePath: string): {
  readonly raw: number;
  readonly gzip: number;
  readonly brotli: number;
} {
  const bytes = readFileSync(filePath);
  const gzip = zlib.gzipSync(bytes, { level: 9 });
  const brotli = zlib.brotliCompressSync(bytes, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
    },
  });
  return {
    raw: bytes.length,
    gzip: gzip.length,
    brotli: brotli.length,
  };
}

const outDir = parseOutDir(process.argv.slice(2));
const wasmPackOutDir = path.relative(CRATE_DIR, outDir) || '.';
const wasmPath = path.join(outDir, 'glyfo_wasm_bg.wasm');

run(
  'wasm-pack',
  ['build', '--target', 'web', '--release', '--no-pack', '--out-dir', wasmPackOutDir],
  CRATE_DIR,
);

for (const file of EXPECTED_FILES) {
  const fullPath = path.join(outDir, file);
  if (!existsSync(fullPath)) {
    throw new Error(`Expected wasm-pack output not found at ${fullPath}`);
  }
}

const preOpt = measureSizes(wasmPath);
run('wasm-opt', [...WASM_OPT_FLAGS, wasmPath, '-o', wasmPath], REPO_ROOT);

if (statSync(wasmPath).size === 0) {
  throw new Error(`Optimized wasm output is empty at ${wasmPath}`);
}

const postOpt = measureSizes(wasmPath);
console.log(
  `glyfo_wasm_bg.wasm (pre-opt):  ${preOpt.raw} B raw / ${preOpt.gzip} B gzip-9 / ${preOpt.brotli} B br-11`,
);
console.log(
  `glyfo_wasm_bg.wasm (post-opt): ${postOpt.raw} B raw / ${postOpt.gzip} B gzip-9 / ${postOpt.brotli} B br-11`,
);

await buildWoff2Wasm();
