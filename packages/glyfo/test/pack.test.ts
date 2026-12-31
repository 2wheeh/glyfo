import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vite-plus/test';

import { createTempDirTracker, SYNTHETIC_WOFF2 } from './fixtures.ts';

const execFileAsync = promisify(execFile);

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, '../../..');
const pkgDir = path.join(repoRoot, 'packages', 'glyfo');
const distEntry = path.join(pkgDir, 'dist', 'index.js');
const REQUIRED_WASM_FILES = [
  'glyfo_wasm.js',
  'glyfo_wasm.d.ts',
  'glyfo_wasm_bg.wasm',
  'woff2_prep.wasm',
  'LICENSE',
] as const;

const SMOKE_SCRIPT = `
import assert from 'node:assert/strict';
import * as Glyfo from 'glyfo';
import { Chunking, Codepoints, Fallback, Font, UnicodeRange } from 'glyfo';
import { glyfo } from 'glyfo/vite';

assert.deepEqual(Object.keys(Glyfo).sort(), ['Chunking', 'Codepoints', 'Fallback', 'Font', 'UnicodeRange']);
assert.equal(Fallback.variableName('Noto Sans KR'), '--glyfo-noto-sans-kr');
assert.equal(Fallback.familyName('Pretendard', 'malgun-gothic'), 'Pretendard Fallback Malgun Gothic');
assert.equal(UnicodeRange.ascii, 'U+0020-007E');
assert.equal(UnicodeRange.hangul, 'U+AC00-D7A3, U+3131-3163');
assert.deepEqual(UnicodeRange.parse('U+0041, U+AC00'), [0x0041, 0xac00]);
assert.equal(UnicodeRange.format([0xac00, 0x0041, 0x0042]), 'U+41-42,U+AC00');

const splitPlan = Chunking.plan({
  mappedCodepoints: [0x0041, 0x0042, 0xac00],
  profile: 'ko',
  criticalCodepoints: [0x0041],
});
assert.equal(splitPlan.chunks.at(-1)?.role, 'critical');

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
assert.equal(
  glyfo({
    fonts: [
      {
        family: 'Pretendard',
        display: 'swap',
        split: 'ko',
        faces: [{ src: 'fonts/pretendard-400.woff2', weight: 400, preload: true }],
      },
    ],
  }).name,
  'glyfo',
);
`;

const { makeTempDir, cleanup } = createTempDirTracker('glyfo-pack-test-');

afterEach(cleanup);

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
    const tgzName = tgzFiles[0] as string;

    await execFileAsync('tar', [
      '-xzf',
      path.join(packDir, tgzName),
      '-C',
      installedGlyfoDir,
      '--strip-components=1',
    ]);

    // Ensure the monorepo WASM build directories cannot be reached from the unpacked package.
    expect(existsSync(path.resolve(installedGlyfoDir, 'dist/../../../crates/glyfo-wasm/pkg'))).toBe(
      false,
    );
    expect(
      existsSync(path.resolve(installedGlyfoDir, 'dist/../../../../crates/glyfo-wasm/pkg')),
    ).toBe(false);
    expect(existsSync(path.resolve(installedGlyfoDir, 'dist/../../../native/woff2-prep/pkg'))).toBe(
      false,
    );
    expect(
      existsSync(path.resolve(installedGlyfoDir, 'dist/../../../../native/woff2-prep/pkg')),
    ).toBe(false);

    for (const file of REQUIRED_WASM_FILES) {
      const filePath = path.join(installedGlyfoDir, 'dist', 'wasm', file);
      expect((await stat(filePath)).size).toBeGreaterThan(0);
    }
    expect((await stat(path.join(installedGlyfoDir, 'dist', 'client.d.ts'))).size).toBeGreaterThan(
      0,
    );

    const packedPkgJson = JSON.parse(
      await readFile(path.join(installedGlyfoDir, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string>; exports?: Record<string, unknown> };
    expect(packedPkgJson.dependencies).toBeUndefined();
    expect(packedPkgJson.exports?.['./client']).toEqual({ types: './dist/client.d.ts' });

    await writeFile(
      path.join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'glyfo-pack-smoke', private: true, type: 'module' }, null, 2),
    );

    const smokePath = path.join(consumerDir, 'smoke.mjs');
    await writeFile(smokePath, SMOKE_SCRIPT);

    await execFileAsync(
      process.execPath,
      [smokePath, Buffer.from(SYNTHETIC_WOFF2).toString('base64')],
      { cwd: consumerDir },
    );

    // Verify `/// <reference types="glyfo/client" />` resolves cleanly under both Bundler and NodeNext.
    const clientTypesCheckPath = path.join(consumerDir, 'client-types.ts');
    await writeFile(
      clientTypesCheckPath,
      `/// <reference types="glyfo/client" />
import 'virtual:glyfo/fonts.css';
import fontsCssUrl from 'virtual:glyfo/fonts.css?url';
import { glyfo } from 'glyfo/vite';

declare module 'glyfo/vite' {
  namespace glyfo {
    interface FontFace {
      readonly customAugmentation?: string;
    }
  }
}

import {
  cssHref,
  fonts,
  preloadLinks,
  variables,
  type FontAsset,
  type FontPreloadLink,
  type PreloadFilter,
} from 'virtual:glyfo/manifest';

const groupedEntry: glyfo.FontFamily = {
  family: 'Poppins',
  display: 'swap',
  faces: [{ src: 'fonts/poppins-400.woff2', weight: 400, preload: true }],
};
const flatEntry: glyfo.FontFace = {
  family: 'Mono',
  src: 'fonts/mono-400.woff2',
  customAugmentation: 'ok',
};
const mixedFonts: readonly glyfo.FontEntry[] = [groupedEntry, flatEntry];
const plugin = glyfo({ fonts: mixedFonts });

const href: string = fontsCssUrl;
const maybeCssHref: string | null = cssHref;
const allFonts: readonly FontAsset[] = fonts;
const firstTags: readonly string[] | undefined = allFonts[0]?.tags;
const firstRange: string | undefined = allFonts[0]?.unicodeRange;
const cssVars: Readonly<Record<string, \`--\${string}\`>> = variables;
const filter: PreloadFilter = {
  family: ['Poppins', 'Pretendard'],
  weight: [400, '600'],
  style: 'normal',
  role: 'critical',
  tag: ['latin', 'cyrillic'],
  preload: 'configured',
};
const links: FontPreloadLink[] = preloadLinks(filter);
void [plugin, href, maybeCssHref, allFonts, firstTags, firstRange, cssVars, links];
`,
    );

    const tscBin = path.join(repoRoot, 'node_modules', '.bin', 'tsc');
    for (const [label, compilerOptions] of [
      ['bundler', { module: 'ESNext', moduleResolution: 'Bundler' }],
      ['nodenext', { module: 'NodeNext', moduleResolution: 'NodeNext' }],
    ] as const) {
      const tsconfigPath = path.join(consumerDir, `tsconfig.${label}.json`);
      await writeFile(
        tsconfigPath,
        JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2023',
              strict: true,
              noEmit: true,
              skipLibCheck: true,
              ...compilerOptions,
            },
            files: ['client-types.ts'],
          },
          null,
          2,
        ),
      );
      await execFileAsync(tscBin, ['-p', tsconfigPath], { cwd: consumerDir });
    }
  });
});
