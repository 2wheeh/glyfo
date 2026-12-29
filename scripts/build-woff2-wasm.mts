import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Pinned upstream google/woff2 archive (update these two constants together on upgrades).
const WOFF2_COMMIT = '116d85cea28f27754acda0d0469ff8c0cc92e593';
const WOFF2_TARBALL_SHA256 = '980241b0fedf5ce34e665a54cf8571185cc2522984f59b285b99667c0339da26';
const WOFF2_ARCHIVE_URL = `https://github.com/google/woff2/archive/${WOFF2_COMMIT}.tar.gz`;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(REPO_ROOT, 'native', 'woff2-prep', 'pkg');
const CACHE_ROOT = path.join(REPO_ROOT, '.cache');
const WOFF2_CACHE_DIR = path.join(CACHE_ROOT, `woff2-${WOFF2_COMMIT}`);
const WOFF2_SRC_DIR = path.join(WOFF2_CACHE_DIR, 'src');
const EMSDK_IMAGE = process.env['GLYFO_EMSDK_IMAGE'] || 'emscripten/emsdk:4.0.9';
const EXPECTED_FILES = ['woff2_prep.mjs', 'woff2_prep.wasm'] as const;
const UPSTREAM_CPP_FILES = [
  'font.cc',
  'glyph.cc',
  'normalize.cc',
  'table_tags.cc',
  'transform.cc',
  'variable_length.cc',
  'woff2_common.cc',
] as const;

const IS_WINDOWS = process.platform === 'win32';
const LOCAL_EMXX = IS_WINDOWS ? 'em++.bat' : 'em++';

function hasCommand(command: string, args: readonly string[], shell = false): boolean {
  const result = spawnSync(command, args, { stdio: 'ignore', shell });
  return !result.error && result.status === 0;
}

async function fetchArchiveWithRetry(url: string, maxAttempts = 3): Promise<Buffer> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(url, { redirect: 'follow' });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await delay(attempt * 750);
      }
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Failed to download ${url} after ${maxAttempts} attempts: ${detail}`);
}

async function ensureUpstreamWoff2Sources(): Promise<void> {
  if (existsSync(WOFF2_SRC_DIR)) {
    console.log(`Using cached google/woff2 sources at .cache/woff2-${WOFF2_COMMIT}/src`);
    return;
  }

  console.log(`Downloading google/woff2 (${WOFF2_COMMIT.slice(0, 12)})...`);
  const tarballBytes = await fetchArchiveWithRetry(WOFF2_ARCHIVE_URL);
  const actualSha256 = createHash('sha256').update(tarballBytes).digest('hex');
  if (actualSha256 !== WOFF2_TARBALL_SHA256) {
    throw new Error(
      `SHA-256 mismatch for google/woff2 archive: expected ${WOFF2_TARBALL_SHA256}, got ${actualSha256}`,
    );
  }

  mkdirSync(CACHE_ROOT, { recursive: true });
  const tmpDir = mkdtempSync(path.join(CACHE_ROOT, `woff2-${WOFF2_COMMIT}.`));
  try {
    const tar = spawnSync(
      'tar',
      ['-xzf', '-', '--strip-components=1', '-C', tmpDir, `woff2-${WOFF2_COMMIT}/src`],
      { input: tarballBytes, stdio: ['pipe', 'inherit', 'inherit'] },
    );
    if (tar.error || tar.status !== 0) {
      throw new Error(`tar extraction failed: ${tar.error?.message ?? `exit ${tar.status}`}`);
    }
    try {
      renameSync(tmpDir, WOFF2_CACHE_DIR);
    } catch (err) {
      // Accept an already-populated cache directory if a concurrent build won the rename race.
      if (!existsSync(WOFF2_SRC_DIR)) {
        throw err;
      }
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log(`Verified SHA-256 and cached google/woff2 at .cache/woff2-${WOFF2_COMMIT}/src`);
}

export async function buildWoff2Wasm(): Promise<void> {
  await ensureUpstreamWoff2Sources();
  mkdirSync(OUT_DIR, { recursive: true });

  const relSrcDir = `.cache/woff2-${WOFF2_COMMIT}/src`;
  const emxxArgs = [
    '-std=c++17',
    '-Oz',
    '-fno-exceptions',
    '-fno-rtti',
    `-I${relSrcDir}`,
    'native/woff2-prep/src/prepare_woff2.cc',
    ...UPSTREAM_CPP_FILES.map((file) => `${relSrcDir}/${file}`),
    '-o',
    'native/woff2-prep/pkg/woff2_prep.mjs',
    '-sWASM=1',
    '-sMODULARIZE=1',
    '-sEXPORT_ES6=1',
    '-sEXPORT_NAME=createWoff2Prep',
    '-sENVIRONMENT=web',
    '-sFILESYSTEM=0',
    '-sALLOW_MEMORY_GROWTH=1',
    '-sINITIAL_MEMORY=4194304',
    '-sSTACK_SIZE=131072',
    '-sSUPPORT_LONGJMP=0',
    '-sNO_EXIT_RUNTIME=1',
    '-sASSERTIONS=0',
    '-sINCOMING_MODULE_JS_API=wasmBinary',
    '-sEXPORTED_FUNCTIONS=_malloc,_free,_glyfo_prepare_woff2,_glyfo_prepare_result_free',
    '-sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU32',
  ];

  const useLocal = hasCommand(LOCAL_EMXX, ['--version'], IS_WINDOWS);
  if (!useLocal && !hasCommand('docker', ['info'])) {
    throw new Error('Unable to build woff2-prep WASM: neither "em++" nor Docker was found.');
  }
  const command = useLocal ? LOCAL_EMXX : 'docker';
  const args = useLocal
    ? emxxArgs
    : ['run', '--rm', '-v', `${REPO_ROOT}:/work`, '-w', '/work', EMSDK_IMAGE, 'em++', ...emxxArgs];
  const spawnOptions: SpawnSyncOptions = {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    ...(useLocal && IS_WINDOWS ? { shell: true } : {}),
  };

  const startedAt = performance.now();
  const result = spawnSync(command, args, spawnOptions);
  if (result.error || result.status !== 0) {
    throw new Error(`${command} failed: ${result.error?.message ?? `exit ${result.status}`}`);
  }
  console.log(
    `woff2-prep (${command}) finished in ${(performance.now() - startedAt).toFixed(1)} ms`,
  );

  for (const file of EXPECTED_FILES) {
    const fullPath = path.join(OUT_DIR, file);
    if (!existsSync(fullPath) || statSync(fullPath).size === 0) {
      throw new Error(`Expected woff2-prep output missing or empty at ${fullPath}`);
    }
    console.log(`${file}: ${statSync(fullPath).size} B`);
  }
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await buildWoff2Wasm();
}
