import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CRATE_DIR = path.join(REPO_ROOT, 'crates', 'glyfo-wasm');
const PKG_DIR = path.join(CRATE_DIR, 'pkg');
const WASM_PATH = path.join(PKG_DIR, 'glyfo_wasm_bg.wasm');
const WASM_OPT_FLAGS = ['-Oz', '--enable-bulk-memory', '--enable-nontrapping-float-to-int'];

function run(command, args, cwd) {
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

function measureSizes(filePath) {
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

run('wasm-pack', ['build', '--target', 'nodejs', '--release', '--out-dir', 'pkg'], CRATE_DIR);

if (!existsSync(WASM_PATH)) {
  throw new Error(`Expected wasm output not found at ${WASM_PATH}`);
}

const preOpt = measureSizes(WASM_PATH);
run('wasm-opt', [...WASM_OPT_FLAGS, WASM_PATH, '-o', WASM_PATH], REPO_ROOT);

if (statSync(WASM_PATH).size === 0) {
  throw new Error(`Optimized wasm output is empty at ${WASM_PATH}`);
}

const postOpt = measureSizes(WASM_PATH);
console.log(
  `glyfo_wasm_bg.wasm (pre-opt):  ${preOpt.raw} B raw / ${preOpt.gzip} B gzip-9 / ${preOpt.brotli} B br-11`,
);
console.log(
  `glyfo_wasm_bg.wasm (post-opt): ${postOpt.raw} B raw / ${postOpt.gzip} B gzip-9 / ${postOpt.brotli} B br-11`,
);
