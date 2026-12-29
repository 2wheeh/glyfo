import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vite-plus/test';

import { SYNTHETIC_WOFF2 } from './fixtures.ts';

const execFileAsync = promisify(execFile);

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../../..');
const pkgDir = path.join(repoRoot, 'packages', 'glyfo');
const distEntry = path.join(pkgDir, 'dist', 'index.js');
const REQUIRED_WASM_FILES = ['glyfo_wasm.js', 'glyfo_wasm.d.ts', 'glyfo_wasm_bg.wasm'] as const;

const SMOKE_SCRIPT = `
import assert from 'node:assert/strict';
import * as Glyfo from 'glyfo';
import { Codepoints, Font, UnicodeRange } from 'glyfo';
import { glyfo } from 'glyfo/vite';

assert.deepEqual(Object.keys(Glyfo).sort(), ['Codepoints', 'Font', 'UnicodeRange']);
assert.deepEqual(UnicodeRange.parse('U+0041, U+AC00'), [0x0041, 0xac00]);

const extracted = Codepoints.extract([{ fileName: 'index.html', content: '<p>A가</p>' }]);
assert.ok(extracted.codepoints.includes(0x0041));
assert.ok(extracted.codepoints.includes(0xac00));

const font = new Uint8Array(Buffer.from(process.argv[2], 'base64'));
const result = await Font.subset(font, { extraChars: 'A가' });
assert.equal(result.format, 'woff2');
assert.equal(Buffer.from(result.bytes.subarray(0, 4)).toString('ascii'), 'wOF2');

const session = await Font.open(result.bytes);
try {
  assert.ok(session instanceof Font.Session);
  assert.deepEqual(Array.from(session.mappedCodepoints()), [0x0041, 0xac00]);
} finally {
  session.free();
}

assert.equal(glyfo({ fonts: [] }).name, 'glyfo');
`;

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'glyfo-pack-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('packed tarball smoke test', () => {
  it('packs glyfo and runs cleanly from an isolated consumer directory', async () => {
    if (!existsSync(distEntry)) {
      throw new Error(`Built package entry not found at ${distEntry}. Run "pnpm build" first.`);
    }

    const tmpRoot = await makeTempDir();
    const packDir = path.join(tmpRoot, 'tarballs');
    const consumerDir = path.join(tmpRoot, 'consumer');
    const nodeModulesDir = path.join(consumerDir, 'node_modules');
    const installedGlyfoDir = path.join(nodeModulesDir, 'glyfo');

    await Promise.all([
      mkdir(packDir, { recursive: true }),
      mkdir(installedGlyfoDir, { recursive: true }),
    ]);

    await execFileAsync('pnpm', ['--filter', 'glyfo', 'pack', '--pack-destination', packDir], {
      cwd: repoRoot,
    });

    const tgzFiles = (await readdir(packDir)).filter((name) => name.endsWith('.tgz'));
    expect(tgzFiles).toHaveLength(1);
    const tgzName = tgzFiles[0];
    expect(tgzName).toBeDefined();

    await execFileAsync('tar', [
      '-xzf',
      path.join(packDir, tgzName as string),
      '-C',
      installedGlyfoDir,
      '--strip-components=1',
    ]);

    // Ensure the monorepo WASM build directory cannot be reached from the unpacked package.
    expect(existsSync(path.resolve(installedGlyfoDir, 'dist/../../../crates/glyfo-wasm/pkg'))).toBe(
      false,
    );
    expect(
      existsSync(path.resolve(installedGlyfoDir, 'dist/../../../../crates/glyfo-wasm/pkg')),
    ).toBe(false);

    for (const file of REQUIRED_WASM_FILES) {
      const filePath = path.join(installedGlyfoDir, 'dist', 'wasm', file);
      expect(existsSync(filePath)).toBe(true);
      expect((await stat(filePath)).size).toBeGreaterThan(0);
    }

    const packedPkgJson = JSON.parse(
      await readFile(path.join(installedGlyfoDir, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };
    const wawoff2Spec = packedPkgJson.dependencies?.['wawoff2'];
    expect(typeof wawoff2Spec).toBe('string');
    expect(wawoff2Spec?.startsWith('catalog:')).toBe(false);

    const workspaceRequire = createRequire(path.join(pkgDir, 'package.json'));
    const wawoff2Dir = path.dirname(workspaceRequire.resolve('wawoff2/package.json'));

    await Promise.all([
      writeFile(
        path.join(consumerDir, 'package.json'),
        JSON.stringify({ name: 'glyfo-pack-smoke', private: true, type: 'module' }, null, 2),
      ),
      symlink(wawoff2Dir, path.join(nodeModulesDir, 'wawoff2')),
    ]);

    const smokePath = path.join(consumerDir, 'smoke.mjs');
    await writeFile(smokePath, SMOKE_SCRIPT);

    await execFileAsync(
      process.execPath,
      [smokePath, Buffer.from(SYNTHETIC_WOFF2).toString('base64')],
      { cwd: consumerDir },
    );
  });
});
