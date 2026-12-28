import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as buildVite8 } from 'vite';
import reactVite8 from '@vitejs/plugin-react';
import { build as buildVite7 } from 'vite7';
import reactVite7 from 'plugin-react-v5';
import {
  decodeCssEscapes,
  decodeJsUnicodeEscapes,
  isHangulCodepoint,
  mergeCodepoints,
  readTtfCmapCodepoints,
  sha256Hex,
  stripCommentsLexer,
} from '../plugins/extractors.mjs';
import { scanSourceDirectory } from '../plugins/source-scan.mjs';
import { createSpike4Plugin } from '../plugins/bundle-extract-plugin.mjs';
import { createHookOrderDiagnosticPlugin } from '../plugins/render-chunk-experiment.mjs';
import { SENTINELS, toCodepointSet } from './sentinels.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_ROOT = path.resolve(__dirname, '..');
const APP_ROOT = path.join(SPIKE_ROOT, 'app');
const OUT_ROOT = path.join(SPIKE_ROOT, 'out');
const FONTS_DIR = '/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts';
const PRETENDARD_PATH = path.join(FONTS_DIR, 'Pretendard-Regular.ttf');

fs.rmSync(OUT_ROOT, { recursive: true, force: true });
fs.mkdirSync(OUT_ROOT, { recursive: true });

function diffSet(a, b) {
  const out = [];
  for (const cp of a) if (!b.has(cp)) out.push(cp);
  return out;
}

function intersectSet(a, b) {
  const out = [];
  for (const cp of a) if (b.has(cp)) out.push(cp);
  return out;
}

function cpsToString(cps) {
  return cps.map((cp) => String.fromCodePoint(cp)).join('');
}

function checkBucket(codepointSet, sentinelStr) {
  const target = toCodepointSet(sentinelStr);
  const found = intersectSet(target, codepointSet);
  const missing = diffSet(target, codepointSet);
  return {
    expected: target.size,
    found: found.length,
    missing: missing.length,
    missingChars: cpsToString(missing),
    allPresent: missing.length === 0,
    nonePresent: found.length === 0,
  };
}

function walkFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

function resolveDistRef(distDir, fromFile, rawRef) {
  const cleanRef = rawRef.split('#')[0].split('?')[0];
  if (!cleanRef || /^(https?:|data:|mailto:|#)/i.test(cleanRef)) return null;
  if (cleanRef.startsWith('/')) {
    return cleanRef.slice(1);
  }
  const fromDir = path.posix.dirname(fromFile);
  return path.posix.normalize(path.posix.join(fromDir === '.' ? '' : fromDir, cleanRef));
}

function verifyDistIntegrity(distDir, { expectValidCssHashes = true, expectNoTtf = true } = {}) {
  const files = walkFiles(distDir);
  const fileSet = new Set(files);
  const ttfFiles = files.filter((f) => f.toLowerCase().endsWith('.ttf'));
  const woff2Files = files.filter((f) => f.toLowerCase().endsWith('.woff2'));
  const cssFiles = files.filter((f) => f.endsWith('.css'));
  const jsFiles = files.filter((f) => f.endsWith('.js'));
  const htmlFiles = files.filter((f) => f.endsWith('.html'));

  const issues = [];
  if (expectNoTtf && ttfFiles.length > 0) {
    issues.push(`Leftover TTF files in dist: ${ttfFiles.join(', ')}`);
  }

  // 1. Check CSS url(...) references, format('woff2'), and CSS content hash
  const cssChecks = [];
  for (const cssFile of cssFiles) {
    const cssText = fs.readFileSync(path.join(distDir, cssFile), 'utf8');
    const diskHash = sha256Hex(Buffer.from(cssText, 'utf8'), 8);
    const nameMatch = /-([A-Za-z0-9_-]{8})\.css$/.exec(cssFile);
    const filenameHash = nameMatch ? nameMatch[1] : null;
    const hashMatchesDisk = filenameHash === diskHash;

    if (expectValidCssHashes && !hashMatchesDisk) {
      issues.push(`CSS hash mismatch for ${cssFile}: filename=${filenameHash}, disk=${diskHash}`);
    }

    const urlRe = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;
    const urlRefs = [];
    let m;
    while ((m = urlRe.exec(cssText)) !== null) {
      const target = resolveDistRef(distDir, cssFile, m[2]);
      const exists = target ? fileSet.has(target) : true;
      const isWoff2 = target ? target.endsWith('.woff2') : false;
      urlRefs.push({ raw: m[2], resolved: target, exists, isWoff2 });
      if (target && !exists) issues.push(`Broken CSS url() in ${cssFile}: ${m[2]} -> ${target}`);
      if (target && !isWoff2) issues.push(`Non-WOFF2 CSS url() in ${cssFile}: ${m[2]}`);
    }

    const hasTruetypeFormat = /format\(\s*(['"]?)truetype\1\s*\)/i.test(cssText);
    if (hasTruetypeFormat) {
      issues.push(`Leftover format('truetype') in ${cssFile}`);
    }

    cssChecks.push({ cssFile, filenameHash, diskHash, hashMatchesDisk, urlRefs, hasTruetypeFormat });
  }

  // 2. Check index.html <link href> and <script src>
  const htmlRefs = [];
  for (const htmlFile of htmlFiles) {
    const html = fs.readFileSync(path.join(distDir, htmlFile), 'utf8');
    const attrRe = /<(?:link|script)\b[^>]*?\b(?:href|src)=["']([^"']+)["'][^>]*>/gi;
    let m;
    while ((m = attrRe.exec(html)) !== null) {
      const target = resolveDistRef(distDir, htmlFile, m[1]);
      const exists = target ? fileSet.has(target) : true;
      htmlRefs.push({ raw: m[1], resolved: target, exists });
      if (target && !exists) issues.push(`Broken HTML ref in ${htmlFile}: ${m[1]} -> ${target}`);
    }
  }

  // 3. Check JS asset/preload references (assets/*.css, assets/*.js, ./chunk.js, sourceMappingURL)
  const jsRefs = [];
  for (const jsFile of jsFiles) {
    const js = fs.readFileSync(path.join(distDir, jsFile), 'utf8');
    // Match quoted asset paths and relative chunk imports
    const refRe = /["']((?:\.\/|\/)?(?:assets\/)?[A-Za-z0-9_.-]+\.(?:css|js|woff2|ttf))["']/g;
    let m;
    while ((m = refRe.exec(js)) !== null) {
      const raw = m[1];
      // Ignore bare non-path strings like "react.js" unless they start with ./, /, or assets/
      if (!raw.startsWith('./') && !raw.startsWith('/') && !raw.startsWith('assets/')) continue;
      const target = resolveDistRef(distDir, jsFile, raw);
      const exists = target ? fileSet.has(target) : true;
      jsRefs.push({ jsFile, raw, resolved: target, exists });
      if (target && !exists) issues.push(`Broken JS ref in ${jsFile}: ${raw} -> ${target}`);
    }

    const smMatch = /\/\/# sourceMappingURL=([^\s]+)/.exec(js);
    if (smMatch) {
      const target = resolveDistRef(distDir, jsFile, smMatch[1]);
      const exists = target ? fileSet.has(target) : true;
      jsRefs.push({ jsFile, raw: smMatch[1], resolved: target, exists, kind: 'sourceMappingURL' });
      if (target && !exists) issues.push(`Broken sourceMappingURL in ${jsFile}: ${smMatch[1]} -> ${target}`);
    }
  }

  return {
    files,
    ttfFiles,
    woff2Files,
    cssFiles,
    jsFiles,
    htmlFiles,
    cssChecks,
    htmlRefs,
    jsRefs,
    issues,
    ok: issues.length === 0,
  };
}

function getStaleRefCheck(distDirA, distDirB) {
  const filesA = walkFiles(distDirA).filter((f) => f.endsWith('.woff2') || f.endsWith('.css') || (f.endsWith('.js') && f.startsWith('assets/')));
  const filesB = walkFiles(distDirB);
  const textFilesB = filesB.filter((f) => /\.(html|css|js|json|map)$/.test(f));

  const staleHits = [];
  for (const oldFile of filesA) {
    if (filesB.includes(oldFile)) continue; // unchanged file name
    const oldBase = path.posix.basename(oldFile);
    for (const f of textFilesB) {
      const text = fs.readFileSync(path.join(distDirB, f), 'utf8');
      if (text.includes(oldBase)) {
        staleHits.push({ oldRef: oldBase, foundIn: f });
      }
    }
  }
  return staleHits;
}

async function runBuild({ viteImpl, reactImpl, outDir, plugins, sourcemap = false, logLevel = 'silent' }) {
  const start = performance.now();
  await viteImpl({
    root: APP_ROOT,
    base: './',
    logLevel,
    resolve: {
      alias: {
        '@fonts': FONTS_DIR,
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
      assetsInlineLimit: 0,
      sourcemap,
      cssCodeSplit: true,
    },
    plugins: [reactImpl(), ...plugins],
  });
  return +(performance.now() - start).toFixed(2);
}

function computeBloat(candidateSet, baselineSet) {
  const candHangul = [...candidateSet].filter(isHangulCodepoint);
  const baseHangul = [...baselineSet].filter(isHangulCodepoint);
  const extraTotal = candidateSet.size - baselineSet.size;
  const extraHangul = candHangul.length - baseHangul.length;
  return {
    totalCodepoints: candidateSet.size,
    hangulCodepoints: candHangul.length,
    extraTotalVsB: extraTotal,
    extraHangulVsB: extraHangul,
    totalBloatPctVsB: +(((extraTotal) / baselineSet.size) * 100).toFixed(2),
    hangulBloatPctVsB: +(((extraHangul) / baseHangul.length) * 100).toFixed(2),
  };
}

function auditSentinelCoverage(codepointSet) {
  return {
    htmlOnly: checkBucket(codepointSet, SENTINELS.htmlOnly),
    unusedI18nOnly: checkBucket(codepointSet, SENTINELS.unusedI18nOnly),
    deadImportedOnly: checkBucket(codepointSet, SENTINELS.deadImportedOnly),
    deadUnrefOnly: checkBucket(codepointSet, SENTINELS.deadUnrefOnly),
    licenseCommentOnly: checkBucket(codepointSet, SENTINELS.licenseCommentOnly),
    commentOnly: checkBucket(codepointSet, SENTINELS.commentOnly),
    cssEscapeOnly: checkBucket(codepointSet, SENTINELS.cssEscapeOnly),
    jsEscapeOnly: checkBucket(codepointSet, SENTINELS.jsEscapeOnly),
    extraCharsB2Only: checkBucket(codepointSet, SENTINELS.extraCharsB2Only),
    unicodeRangeHangulOnly: checkBucket(codepointSet, SENTINELS.unicodeRangeHangulOnly),
    requiredLiterals: checkBucket(codepointSet, SENTINELS.requiredLiterals.join('')),
    requiredUiWords: checkBucket(codepointSet, SENTINELS.requiredUiWords.join('')),
    requiredPreservedStrings: checkBucket(codepointSet, SENTINELS.requiredPreservedStrings.join('')),
  };
}

function inspectMinifiedJsFalsePositives(distDir, baselineA2StripComments) {
  const jsFiles = walkFiles(distDir).filter((f) => f.endsWith('.js'));
  const hangulInJs = new Set();
  const nonAsciiInJs = new Set();
  let legalCommentCount = 0;
  let legalCommentSamples = [];
  let sourceMappingUrlCount = 0;
  let asciiIdentCharHits = 0;
  const reactLibStrings = [];

  for (const jf of jsFiles) {
    const code = fs.readFileSync(path.join(distDir, jf), 'utf8');
    for (const ch of code) {
      const cp = ch.codePointAt(0);
      if (isHangulCodepoint(cp)) hangulInJs.add(cp);
      if (cp > 0x7f) nonAsciiInJs.add(cp);
    }
    const legals = code.match(/\/\*![\s\S]*?\*\//g) || [];
    legalCommentCount += legals.length;
    for (const l of legals) {
      legalCommentSamples.push({ file: jf, snippet: l.slice(0, 140) });
    }
    const sm = code.match(/\/\/# sourceMappingURL=[^\n]*/g) || [];
    sourceMappingUrlCount += sm.length;
    if (code.includes('react.dev/errors')) reactLibStrings.push('react.dev/errors');
    if (code.includes('__vite__mapDeps')) reactLibStrings.push('__vite__mapDeps');
    if (/const |let |function /.test(code)) asciiIdentCharHits++;
  }

  return {
    jsFileCount: jsFiles.length,
    hangulCountInJs: hangulInJs.size,
    nonAsciiCountInJs: nonAsciiInJs.size,
    legalCommentCount,
    legalCommentSamples,
    sourceMappingUrlCount,
    foundRuntimeScaffoldStrings: [...new Set(reactLibStrings)],
    jsContainsAsciiKeywords: asciiIdentCharHits > 0,
    note:
      baselineA2StripComments,
  };
}

// ============================================================================
// 1. Font Fixture & Sentinel Disjointness & Unit Tests
// ============================================================================
console.log('1) Checking font fixture, sentinels, and unit tests...');
const fontBytes = fs.readFileSync(PRETENDARD_PATH);
const fontSha256 = sha256Hex(fontBytes, 64);
const cmapSet = readTtfCmapCodepoints(fontBytes);
assert.equal(fontBytes.byteLength, 2725828, 'Unexpected Pretendard-Regular.ttf byte size');
assert.equal(cmapSet.size, 14336, `Expected 14336 cmap codepoints, got ${cmapSet.size}`);

// Verify exclusive sentinel sets are mutually disjoint and meet minimums
const exclusiveBuckets = {
  htmlOnly: toCodepointSet(SENTINELS.htmlOnly),
  unusedI18nOnly: toCodepointSet(SENTINELS.unusedI18nOnly),
  deadImportedOnly: toCodepointSet(SENTINELS.deadImportedOnly),
  deadUnrefOnly: toCodepointSet(SENTINELS.deadUnrefOnly),
  licenseCommentOnly: toCodepointSet(SENTINELS.licenseCommentOnly),
  commentOnly: toCodepointSet(SENTINELS.commentOnly),
  cssEscapeOnly: toCodepointSet(SENTINELS.cssEscapeOnly),
  jsEscapeOnly: toCodepointSet(SENTINELS.jsEscapeOnly),
  extraCharsB2Only: toCodepointSet(SENTINELS.extraCharsB2Only),
  unicodeRangeHangulOnly: toCodepointSet(SENTINELS.unicodeRangeHangulOnly),
};
assert.ok(exclusiveBuckets.commentOnly.size >= 100, `commentOnly too small: ${exclusiveBuckets.commentOnly.size}`);
assert.ok(exclusiveBuckets.unusedI18nOnly.size >= 30, `unusedI18nOnly too small: ${exclusiveBuckets.unusedI18nOnly.size}`);
assert.ok(exclusiveBuckets.deadImportedOnly.size >= 15, `deadImportedOnly too small: ${exclusiveBuckets.deadImportedOnly.size}`);
assert.ok(exclusiveBuckets.deadUnrefOnly.size >= 15, `deadUnrefOnly too small: ${exclusiveBuckets.deadUnrefOnly.size}`);

const bucketNames = Object.keys(exclusiveBuckets);
for (let i = 0; i < bucketNames.length; i++) {
  for (let j = i + 1; j < bucketNames.length; j++) {
    const overlap = intersectSet(exclusiveBuckets[bucketNames[i]], exclusiveBuckets[bucketNames[j]]);
    assert.equal(
      overlap.length,
      0,
      `Sentinel overlap between ${bucketNames[i]} and ${bucketNames[j]}: ${cpsToString(overlap)}`,
    );
  }
}

// Unit test: stripCommentsLexer
const sampleLexerInput = [
  '// line comment 한글제거',
  '/* block comment 주석제거 */',
  'const u1 = "https://example.com/a//b";',
  "const u2 = 'prefix /* not a comment */ suffix';",
  "const u3 = 'escaped quote \\' // still string';",
  'const tpl = `hello ${name} // not comment /* also not */ ${/* inner comment 랒럔 */ `nested // ${1 + 2}`}`;',
  'const r1 = /\\/\\/test\\//g;',
  'const r2 = /[/]test/;',
  'const div = 100 / 4 / 5;',
].join('\n');
const stripped = stripCommentsLexer(sampleLexerInput, '.ts');
assert.ok(!stripped.includes('한글제거'), 'line comment not stripped');
assert.ok(!stripped.includes('주석제거'), 'block comment not stripped');
assert.ok(!stripped.includes('랒럔'), 'comment inside nested template expression not stripped');
assert.ok(stripped.includes('https://example.com/a//b'), 'URL corrupted');
assert.ok(stripped.includes('prefix /* not a comment */ suffix'), 'block comment token in string corrupted');
assert.ok(stripped.includes("escaped quote \\' // still string"), 'escaped quote string corrupted');
assert.ok(stripped.includes('// not comment /* also not */'), 'template literal text corrupted');
assert.ok(stripped.includes('`nested // ${1 + 2}`'), 'nested template corrupted');
assert.ok(stripped.includes('/\\/\\/test\\//g'), 'regex literal corrupted');
assert.ok(stripped.includes('/[/]test/'), 'regex char-class corrupted');
assert.ok(stripped.includes('100 / 4 / 5'), 'division expression corrupted');

// Unit test: JSX apostrophe safety
const jsxSample = `<p>It's safe // remove-me\n<span>keep</span></p>`;
const strippedJsx = stripCommentsLexer(jsxSample, '.tsx');
assert.ok(!strippedJsx.includes('remove-me'), 'JSX line comment not stripped after apostrophe');
assert.ok(strippedJsx.includes('<span>keep</span>'), 'JSX text swallowed by apostrophe');

// Unit test: JS escape decoding
const jsEscTest = decodeJsUnicodeEscapes(
  String.raw`'\uAC00\uB098\uB2E4' '\u{1F600}' '\uD83D\uDE80' '\uD800' '\u{110000}' JSON.parse('"\\uD6C8\\uBBFC"')`,
);
for (const ch of '가나다😀🚀훈민') {
  assert.ok(jsEscTest.codepoints.has(ch.codePointAt(0)), `Missing decoded JS escape char: ${ch}`);
}
assert.equal(jsEscTest.stats.rejectedSurrogates, 1, 'Expected 1 rejected lone surrogate in JS test');
assert.equal(jsEscTest.stats.outOfRange, 1, 'Expected 1 out-of-range JS escape');

// Verify strict single-escape parity (when includeDoubleEscaped=false) does NOT decode \\uD6C8
const jsEscStrict = decodeJsUnicodeEscapes(String.raw`JSON.parse('"\\uD6C8"')`, { includeDoubleEscaped: false });
assert.ok(!jsEscStrict.codepoints.has(0xd6c8), 'Strict parity must ignore even-backslash \\\\uD6C8');

// Unit test: CSS escape decoding
const cssEscTest = decodeCssEscapes(
  String.raw`content:"★"; content:"\2605"; content:"\AC00"; content:"\00B098 "; content:"\00D759 "; content:"\b2e4\2022"; content:"\D800"; content:"\110000"; content:"\\AC01";`,
);
for (const ch of '★가나흙다•') {
  assert.ok(cssEscTest.codepoints.has(ch.codePointAt(0)), `Missing decoded CSS escape char: ${ch}`);
}
assert.ok(!cssEscTest.codepoints.has(0xac01), 'Escaped backslash \\\\AC01 should not decode');
assert.equal(cssEscTest.stats.rejectedSurrogates, 1, 'Expected 1 rejected surrogate in CSS test');
assert.equal(cssEscTest.stats.outOfRange, 1, 'Expected 1 out-of-range CSS escape');

// Unit test: mergeCodepoints
const validMerge = mergeCodepoints({
  extracted: new Set([0xac00, 0x0041]),
  extraChars: '0123456789가나다😀\uD800',
  unicodeRanges: ['U+0020-007E', 'U+AC00-AC10', 'U+D7F0-E005', 'U+260?'],
});
assert.equal(validMerge.errors.length, 0, `Unexpected valid merge errors: ${validMerge.errors}`);
assert.ok(validMerge.warnings.length >= 2, 'Expected warnings for lone surrogate & spanning range');
assert.ok(validMerge.codepointSet.has(0x1f600), 'extraChars astral char missing');
assert.ok(validMerge.codepointSet.has(0x2605), 'wildcard U+260? missing U+2605');
assert.ok(!validMerge.codepointSet.has(0xd800), 'surrogate U+D800 leaked into merged set');
assert.ok(!validMerge.codepointSet.has(0xdfff), 'surrogate U+DFFF leaked into merged set');
// Verify sorted & deduplicated
for (let i = 1; i < validMerge.codepoints.length; i++) {
  assert.ok(validMerge.codepoints[i] > validMerge.codepoints[i - 1], 'Merged codepoints not strictly sorted');
}

const invalidMerge = mergeCodepoints({
  unicodeRanges: [
    'AC00-AC10', // missing U+
    'U+GGGG', // bad hex
    'U+A?00', // non-trailing ?
    'U+AC10-AC00', // start > end
    'U+110000', // > U+10FFFF
    'U+D800-DFFF', // pure surrogate range
  ],
});
assert.equal(invalidMerge.errors.length, 6, `Expected 6 invalid range errors, got ${invalidMerge.errors.length}: ${invalidMerge.errors.join('; ')}`);

// Check A1 without escape decoding diagnostic
const a1NoEscape = scanSourceDirectory({
  appRoot: APP_ROOT,
  stripComments: false,
  decodeEscapes: false,
  extraChars: SENTINELS.extraCharsB1,
  unicodeRanges: SENTINELS.unicodeRanges,
});
assert.ok(!a1NoEscape.merged.codepointSet.has('흙'.codePointAt(0)), 'Without escape decoding, CSS-only 흙 must be missing');
assert.ok(!a1NoEscape.merged.codepointSet.has('힣'.codePointAt(0)), 'Without escape decoding, JS-only 힣 must be missing');

// Verify source-level preservation of comment-like strings in A2
const a2Direct = scanSourceDirectory({
  appRoot: APP_ROOT,
  stripComments: true,
  decodeEscapes: true,
  extraChars: SENTINELS.extraCharsB1,
  unicodeRanges: SENTINELS.unicodeRanges,
});
const escapeCasesStripped = stripCommentsLexer(
  fs.readFileSync(path.join(APP_ROOT, 'src/escape-cases.ts'), 'utf8'),
  '.ts',
);
for (const token of SENTINELS.requiredPreservedStrings) {
  assert.ok(escapeCasesStripped.includes(token), `A2 lexer corrupted preserved string: ${token}`);
}
assert.ok(escapeCasesStripped.includes('/\\/\\/test\\//g'), 'A2 lexer corrupted regexSlash');
assert.ok(escapeCasesStripped.includes('/[/]test/'), 'A2 lexer corrupted regexCharClass');
assert.ok(escapeCasesStripped.includes('100 / 4 / 5'), 'A2 lexer corrupted divisionResult');
assert.ok(!a2Direct.merged.codepointSet.has('랒'.codePointAt(0)), 'Nested template comment char 랒 leaked into A2');

// ============================================================================
// 2. Vite 8 (Rolldown) Build Matrix
// ============================================================================
console.log('2) Running Vite 8 (Rolldown) build matrix...');
const vite8Reports = {};
const runMatrix = async (key, { viteImpl, reactImpl, mode, extraChars, sourcemap = false, stripBundleComments = false }) => {
  const outDir = path.join(OUT_ROOT, `dist-${key}`);
  let report = null;
  const buildMs = await runBuild({
    viteImpl,
    reactImpl,
    outDir,
    sourcemap,
    plugins: [
      createSpike4Plugin({
        mode,
        appRoot: APP_ROOT,
        extraChars,
        unicodeRanges: SENTINELS.unicodeRanges,
        stripBundleComments,
        onReport: (r) => {
          report = r;
        },
      }),
    ],
  });
  const integrity = verifyDistIntegrity(outDir, {
    expectValidCssHashes: mode !== 'bundle-unfixed',
    expectNoTtf: true,
  });
  return { key, outDir, buildMs, report, integrity };
};

vite8Reports.a1 = await runMatrix('a1', { viteImpl: buildVite8, reactImpl: reactVite8, mode: 'source-a1', extraChars: SENTINELS.extraCharsB1 });
vite8Reports.a2 = await runMatrix('a2', { viteImpl: buildVite8, reactImpl: reactVite8, mode: 'source-a2', extraChars: SENTINELS.extraCharsB1 });
vite8Reports.bUnfixed = await runMatrix('b-unfixed', { viteImpl: buildVite8, reactImpl: reactVite8, mode: 'bundle-unfixed', extraChars: SENTINELS.extraCharsB1 });
vite8Reports.b2Unfixed = await runMatrix('b2-unfixed', { viteImpl: buildVite8, reactImpl: reactVite8, mode: 'bundle-unfixed', extraChars: SENTINELS.extraCharsB2 });
vite8Reports.bFixed = await runMatrix('b-fixed', { viteImpl: buildVite8, reactImpl: reactVite8, mode: 'bundle-fixed', extraChars: SENTINELS.extraCharsB1 });
vite8Reports.b2Fixed = await runMatrix('b2-fixed', { viteImpl: buildVite8, reactImpl: reactVite8, mode: 'bundle-fixed', extraChars: SENTINELS.extraCharsB2 });
vite8Reports.bFixedStripped = await runMatrix('b-fixed-stripped', { viteImpl: buildVite8, reactImpl: reactVite8, mode: 'bundle-fixed', extraChars: SENTINELS.extraCharsB1, stripBundleComments: true });
vite8Reports.bSourcemap = await runMatrix('b-sourcemap', { viteImpl: buildVite8, reactImpl: reactVite8, mode: 'bundle-fixed', extraChars: SENTINELS.extraCharsB1, sourcemap: true });

// Hook-order diagnostic (Vite 8)
const vite8HookEvents = [];
await runBuild({
  viteImpl: buildVite8,
  reactImpl: reactVite8,
  outDir: path.join(OUT_ROOT, 'dist-hook-order'),
  plugins: [createHookOrderDiagnosticPlugin(vite8HookEvents)],
});

// ============================================================================
// 3. Vite 7 (Rollup) Parity Matrix
// ============================================================================
console.log('3) Running Vite 7 (Rollup) parity matrix...');
const vite7Reports = {};
vite7Reports.bUnfixed = await runMatrix('v7-b-unfixed', { viteImpl: buildVite7, reactImpl: reactVite7, mode: 'bundle-unfixed', extraChars: SENTINELS.extraCharsB1 });
vite7Reports.b2Unfixed = await runMatrix('v7-b2-unfixed', { viteImpl: buildVite7, reactImpl: reactVite7, mode: 'bundle-unfixed', extraChars: SENTINELS.extraCharsB2 });
vite7Reports.bFixed = await runMatrix('v7-b-fixed', { viteImpl: buildVite7, reactImpl: reactVite7, mode: 'bundle-fixed', extraChars: SENTINELS.extraCharsB1 });
vite7Reports.b2Fixed = await runMatrix('v7-b2-fixed', { viteImpl: buildVite7, reactImpl: reactVite7, mode: 'bundle-fixed', extraChars: SENTINELS.extraCharsB2 });

const vite7HookEvents = [];
await runBuild({
  viteImpl: buildVite7,
  reactImpl: reactVite7,
  outDir: path.join(OUT_ROOT, 'dist-v7-hook-order'),
  plugins: [createHookOrderDiagnosticPlugin(vite7HookEvents)],
});

// ============================================================================
// 4. Assertions — Codepoint Accuracy, Bloat, Stale Hash, Fixed Rewrite
// ============================================================================
console.log('4) Asserting codepoint sets, bloat metrics, and hash-rewrite integrity...');
const setA1 = vite8Reports.a1.report.extraction.merged.codepointSet;
const setA2 = vite8Reports.a2.report.extraction.merged.codepointSet;
const setB = vite8Reports.bFixed.report.extraction.merged.codepointSet;
const setB2 = vite8Reports.b2Fixed.report.extraction.merged.codepointSet;
const setBStripped = vite8Reports.bFixedStripped.report.extraction.merged.codepointSet;
const setV7B = vite7Reports.bFixed.report.extraction.merged.codepointSet;

const covA1 = auditSentinelCoverage(setA1);
const covA2 = auditSentinelCoverage(setA2);
const covB = auditSentinelCoverage(setB);
const covB2 = auditSentinelCoverage(setB2);
const covBStripped = auditSentinelCoverage(setBStripped);
const covV7B = auditSentinelCoverage(setV7B);

// All approaches capture live UI, HTML, used i18n, CSS escapes, JS escapes, unicodeRanges
for (const [name, cov] of [
  ['A1', covA1],
  ['A2', covA2],
  ['B (Vite 8)', covB],
  ['B2 (Vite 8)', covB2],
  ['B-stripped (Vite 8)', covBStripped],
  ['B (Vite 7)', covV7B],
]) {
  assert.ok(cov.htmlOnly.allPresent, `${name} missing htmlOnly: ${cov.htmlOnly.missingChars}`);
  assert.ok(cov.cssEscapeOnly.allPresent, `${name} missing cssEscapeOnly: ${cov.cssEscapeOnly.missingChars}`);
  assert.ok(cov.jsEscapeOnly.allPresent, `${name} missing jsEscapeOnly: ${cov.jsEscapeOnly.missingChars}`);
  assert.ok(cov.requiredLiterals.allPresent, `${name} missing requiredLiterals: ${cov.requiredLiterals.missingChars}`);
  assert.ok(cov.requiredUiWords.allPresent, `${name} missing requiredUiWords: ${cov.requiredUiWords.missingChars}`);
  assert.ok(cov.unicodeRangeHangulOnly.allPresent, `${name} missing unicodeRangeHangulOnly: ${cov.unicodeRangeHangulOnly.missingChars}`);
}

// B2 must contain mutated extraChars sentinel; B must not
assert.ok(covB.extraCharsB2Only.nonePresent, 'B should not contain B2-only extraChars');
assert.ok(covB2.extraCharsB2Only.allPresent, 'B2 must contain B2-only extraChars');

// A1 captures comments + license + unused i18n + dead code (imported & unref)
assert.ok(covA1.commentOnly.allPresent, `A1 expected all commentOnly, missing ${covA1.commentOnly.missingChars}`);
assert.ok(covA1.licenseCommentOnly.allPresent, 'A1 expected licenseCommentOnly');
assert.ok(covA1.unusedI18nOnly.allPresent, 'A1 expected unusedI18nOnly');
assert.ok(covA1.deadImportedOnly.allPresent, 'A1 expected deadImportedOnly');
assert.ok(covA1.deadUnrefOnly.allPresent, 'A1 expected deadUnrefOnly');

// A2 strips comments + license comments, still captures unused i18n + dead code
assert.ok(covA2.commentOnly.nonePresent, `A2 leaked commentOnly (${covA2.commentOnly.found}/${covA2.commentOnly.expected})`);
assert.ok(covA2.licenseCommentOnly.nonePresent, 'A2 leaked licenseCommentOnly');
assert.ok(covA2.unusedI18nOnly.allPresent, 'A2 expected unusedI18nOnly');
assert.ok(covA2.deadImportedOnly.allPresent, 'A2 expected deadImportedOnly');
assert.ok(covA2.deadUnrefOnly.allPresent, 'A2 expected deadUnrefOnly');

// B eliminates comments, unused i18n, dead imported, AND dead unref (both Vite 8 & Vite 7!)
for (const [label, cov] of [['Vite 8 B', covB], ['Vite 7 B', covV7B]]) {
  assert.ok(cov.commentOnly.nonePresent, `${label} leaked commentOnly`);
  assert.ok(cov.unusedI18nOnly.nonePresent, `${label} leaked unusedI18nOnly (${cov.unusedI18nOnly.found})`);
  assert.ok(cov.deadImportedOnly.nonePresent, `${label} leaked deadImportedOnly (${cov.deadImportedOnly.found})`);
  assert.ok(cov.deadUnrefOnly.nonePresent, `${label} leaked deadUnrefOnly (${cov.deadUnrefOnly.found})`);
}

// B-stripped eliminates surviving /*! @license */ comments too
assert.ok(covBStripped.licenseCommentOnly.nonePresent, 'B-stripped should eliminate surviving license comment chars');

// Verify unfixed stale-hash pitfall on BOTH Vite 8 and Vite 7
function verifyUnfixedPitfall(label, r1, r2) {
  assert.notEqual(
    r1.integrity.woff2Files[0],
    r2.integrity.woff2Files[0],
    `${label}: woff2 filename must differ between B and B2`,
  );
  assert.deepEqual(
    r1.integrity.cssFiles,
    r2.integrity.cssFiles,
    `${label}: unfixed CSS filenames should stay STALE (identical) despite content change`,
  );
  const anyStale = r1.integrity.cssChecks.some((c) => !c.hashMatchesDisk);
  assert.ok(anyStale, `${label}: expected unfixed CSS filename hash != disk content hash`);
  return {
    bWoff2: r1.integrity.woff2Files,
    b2Woff2: r2.integrity.woff2Files,
    bCss: r1.integrity.cssChecks.map((c) => ({ file: c.cssFile, filenameHash: c.filenameHash, diskHash: c.diskHash })),
    b2Css: r2.integrity.cssChecks.map((c) => ({ file: c.cssFile, filenameHash: c.filenameHash, diskHash: c.diskHash })),
    staleHashConfirmed: anyStale,
  };
}

const pitfallV8 = verifyUnfixedPitfall('Vite 8 unfixed', vite8Reports.bUnfixed, vite8Reports.b2Unfixed);
const pitfallV7 = verifyUnfixedPitfall('Vite 7 unfixed', vite7Reports.bUnfixed, vite7Reports.b2Unfixed);

// Verify fixed cascading hash rewrite on BOTH Vite 8 and Vite 7
function verifyFixedRewrite(label, r1, r2) {
  assert.ok(r1.integrity.ok, `${label} B integrity failed:\n${r1.integrity.issues.join('\n')}`);
  assert.ok(r2.integrity.ok, `${label} B2 integrity failed:\n${r2.integrity.issues.join('\n')}`);
  assert.equal(r1.integrity.woff2Files.length, 1, `${label} B expected 1 woff2`);
  assert.equal(r2.integrity.woff2Files.length, 1, `${label} B2 expected 1 woff2`);
  assert.notEqual(r1.integrity.woff2Files[0], r2.integrity.woff2Files[0], `${label} woff2 hash must change`);

  // Every CSS file (both entry and lazy CSS!) must have a different filename between B and B2
  const bCssSet = new Set(r1.integrity.cssFiles);
  for (const cssFile of r2.integrity.cssFiles) {
    assert.ok(!bCssSet.has(cssFile), `${label}: CSS filename did not change between B and B2: ${cssFile}`);
  }

  // Entry JS referencing lazy CSS via __vite__mapDeps must also have changed hash
  const bJsSet = new Set(r1.integrity.jsFiles);
  const changedJs = r2.integrity.jsFiles.filter((f) => !bJsSet.has(f));
  assert.ok(changedJs.length >= 1, `${label}: expected entry JS chunk hash to cascade after lazy CSS rename`);

  // Zero stale references to B's old filenames anywhere in B2's dist
  const staleRefs = getStaleRefCheck(r1.outDir, r2.outDir);
  assert.equal(staleRefs.length, 0, `${label}: found stale refs in B2: ${JSON.stringify(staleRefs)}`);

  return {
    bWoff2: r1.integrity.woff2Files,
    b2Woff2: r2.integrity.woff2Files,
    bCss: r1.integrity.cssChecks.map((c) => ({ file: c.cssFile, filenameHash: c.filenameHash, diskHash: c.diskHash })),
    b2Css: r2.integrity.cssChecks.map((c) => ({ file: c.cssFile, filenameHash: c.filenameHash, diskHash: c.diskHash })),
    bJs: r1.integrity.jsFiles,
    b2Js: r2.integrity.jsFiles,
    changedJs,
    bPasses: r1.report.hashRewrite.passes,
    b2Passes: r2.report.hashRewrite.passes,
    bRenameLog: r1.report.hashRewrite.renameLog,
    staleRefCount: staleRefs.length,
    integrityOk: true,
  };
}

const fixedV8 = verifyFixedRewrite('Vite 8 fixed', vite8Reports.bFixed, vite8Reports.b2Fixed);
const fixedV7 = verifyFixedRewrite('Vite 7 fixed', vite7Reports.bFixed, vite7Reports.b2Fixed);

// Verify sourcemap build integrity (including .map renaming!)
assert.ok(
  vite8Reports.bSourcemap.integrity.ok,
  `Vite 8 sourcemap integrity failed:\n${vite8Reports.bSourcemap.integrity.issues.join('\n')}`,
);

// Measure bloat metrics (vs Vite 8 B-fixed)
const bloatA1 = computeBloat(setA1, setB);
const bloatA2 = computeBloat(setA2, setB);
const bloatB = computeBloat(setB, setB);
const bloatBStripped = computeBloat(setBStripped, setBStripped);
const bloatV7B = computeBloat(setV7B, setV7B);

// Bloat deltas between Vite 8 B and B-stripped (license comment)
const licenseOnlyExtra = diffSet(setB, setBStripped).filter(isHangulCodepoint);
const v8VsV7Diff = {
  onlyInVite8: cpsToString(diffSet(setB, setV7B)),
  onlyInVite7: cpsToString(diffSet(setV7B, setB)),
  onlyInVite8Hangul: cpsToString(diffSet(setB, setV7B).filter(isHangulCodepoint)),
  onlyInVite7Hangul: cpsToString(diffSet(setV7B, setB).filter(isHangulCodepoint)),
};

const jsFalsePositiveAuditV8 = inspectMinifiedJsFalsePositives(
  vite8Reports.bFixed.outDir,
  'Raw generateBundle scan retains /*! @license */ comments, runtime scaffold strings, and JS keywords/identifiers.',
);
const jsFalsePositiveAuditV7 = inspectMinifiedJsFalsePositives(
  vite7Reports.bFixed.outDir,
  'Vite 7 (Rollup) minified JS false-positive audit.',
);
const jsFalsePositiveAuditV8Sourcemap = inspectMinifiedJsFalsePositives(
  vite8Reports.bSourcemap.outDir,
  'With sourcemap: true, //# sourceMappingURL= comments appear in JS.',
);

const results = {
  timestamp: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    vite8: JSON.parse(fs.readFileSync(path.join(SPIKE_ROOT, 'node_modules/vite/package.json'), 'utf8')).version,
    vite7: JSON.parse(fs.readFileSync(path.join(SPIKE_ROOT, 'node_modules/vite7/package.json'), 'utf8')).version,
    pluginReactV6: JSON.parse(fs.readFileSync(path.join(SPIKE_ROOT, 'node_modules/@vitejs/plugin-react/package.json'), 'utf8')).version,
    pluginReactV5: JSON.parse(fs.readFileSync(path.join(SPIKE_ROOT, 'node_modules/plugin-react-v5/package.json'), 'utf8')).version,
    react: JSON.parse(fs.readFileSync(path.join(SPIKE_ROOT, 'node_modules/react/package.json'), 'utf8')).version,
    typescript: JSON.parse(fs.readFileSync(path.join(SPIKE_ROOT, 'node_modules/typescript/package.json'), 'utf8')).version,
    font: {
      path: PRETENDARD_PATH,
      bytes: fontBytes.byteLength,
      sha256: fontSha256,
      cmapCodepoints: cmapSet.size,
    },
    subsetPayloadMode: 'deterministic-content-hashed-stub (SKERA_SPIKE4_DETERMINISTIC_WOFF2_STUB_V1)',
  },
  sentinelCounts: Object.fromEntries(Object.entries(exclusiveBuckets).map(([k, s]) => [k, s.size])),
  approaches: {
    A1_rawSource: {
      buildMs: vite8Reports.a1.buildMs,
      extractMs: vite8Reports.a1.report.extraction.durationMs,
      coveredCount: vite8Reports.a1.report.subsetInfos[0]?.coveredCount ?? null,
      metrics: bloatA1,
      metricsVsBStripped: computeBloat(setA1, setBStripped),
      rawSummaryBeforeMerge: vite8Reports.a1.report.extraction.rawSummary,
      withoutEscapeDecodeSummary: a1NoEscape.rawSummary,
      sentinels: covA1,
      escapeStats: vite8Reports.a1.report.extraction.escapeStats,
      mergeStats: vite8Reports.a1.report.extraction.merged.stats,
      integrityOk: vite8Reports.a1.integrity.ok,
    },
    A2_commentStrippedSource: {
      buildMs: vite8Reports.a2.buildMs,
      extractMs: vite8Reports.a2.report.extraction.durationMs,
      coveredCount: vite8Reports.a2.report.subsetInfos[0]?.coveredCount ?? null,
      metrics: bloatA2,
      metricsVsBStripped: computeBloat(setA2, setBStripped),
      rawSummaryBeforeMerge: vite8Reports.a2.report.extraction.rawSummary,
      sentinels: covA2,
      escapeStats: vite8Reports.a2.report.extraction.escapeStats,
      mergeStats: vite8Reports.a2.report.extraction.merged.stats,
      integrityOk: vite8Reports.a2.integrity.ok,
    },
    B_generateBundle_vite8: {
      buildMs: vite8Reports.bFixed.buildMs,
      extractMs: vite8Reports.bFixed.report.extraction.durationMs,
      coveredCount: vite8Reports.bFixed.report.subsetInfos[0]?.coveredCount ?? null,
      metrics: bloatB,
      metricsVsBStripped: computeBloat(setB, setBStripped),
      rawSummaryBeforeMerge: vite8Reports.bFixed.report.extraction.rawSummary,
      withoutEscapeDecodeSummary: vite8Reports.bFixed.report.extraction.withoutEscapeDecodeSummary,
      sentinels: covB,
      escapeStats: vite8Reports.bFixed.report.extraction.escapeStats,
      mergeStats: vite8Reports.bFixed.report.extraction.merged.stats,
      survivingComments: vite8Reports.bFixed.report.extraction.survivingComments,
      bundleFilesScanned: vite8Reports.bFixed.report.extraction.fileMetrics,
      hasIndexHtmlInBundle: vite8Reports.bFixed.report.hasIndexHtmlInBundle,
      integrityOk: vite8Reports.bFixed.integrity.ok,
    },
    B_generateBundle_vite8_strippedComments: {
      buildMs: vite8Reports.bFixedStripped.buildMs,
      extractMs: vite8Reports.bFixedStripped.report.extraction.durationMs,
      coveredCount: vite8Reports.bFixedStripped.report.subsetInfos[0]?.coveredCount ?? null,
      metrics: bloatBStripped,
      rawSummaryBeforeMerge: vite8Reports.bFixedStripped.report.extraction.rawSummary,
      sentinels: covBStripped,
      licenseOnlyHangulRemoved: cpsToString(licenseOnlyExtra),
      licenseOnlyHangulRemovedCount: licenseOnlyExtra.length,
      integrityOk: vite8Reports.bFixedStripped.integrity.ok,
    },
    B_generateBundle_vite7: {
      buildMs: vite7Reports.bFixed.buildMs,
      extractMs: vite7Reports.bFixed.report.extraction.durationMs,
      coveredCount: vite7Reports.bFixed.report.subsetInfos[0]?.coveredCount ?? null,
      metrics: bloatV7B,
      rawSummaryBeforeMerge: vite7Reports.bFixed.report.extraction.rawSummary,
      withoutEscapeDecodeSummary: vite7Reports.bFixed.report.extraction.withoutEscapeDecodeSummary,
      sentinels: covV7B,
      escapeStats: vite7Reports.bFixed.report.extraction.escapeStats,
      mergeStats: vite7Reports.bFixed.report.extraction.merged.stats,
      survivingComments: vite7Reports.bFixed.report.extraction.survivingComments,
      hasIndexHtmlInBundle: vite7Reports.bFixed.report.hasIndexHtmlInBundle,
      integrityOk: vite7Reports.bFixed.integrity.ok,
    },
  },
  vite8VsVite7Diff: v8VsV7Diff,
  cssHashRewrite: {
    vite8UnfixedPitfall: pitfallV8,
    vite8Fixed: fixedV8,
    vite8SourcemapIntegrityOk: vite8Reports.bSourcemap.integrity.ok,
    vite8SourcemapRenames: vite8Reports.bSourcemap.report.hashRewrite.renameLog,
    vite7UnfixedPitfall: pitfallV7,
    vite7Fixed: fixedV7,
  },
  hookOrderDiagnostics: {
    vite8: vite8HookEvents,
    vite7: vite7HookEvents,
  },
  mergePolicyTests: {
    validMergeWarnings: validMerge.warnings,
    validMergeErrorCount: validMerge.errors.length,
    invalidMergeErrors: invalidMerge.errors,
  },
  falsePositiveAudit: {
    vite8: jsFalsePositiveAuditV8,
    vite8Sourcemap: jsFalsePositiveAuditV8Sourcemap,
    vite7: jsFalsePositiveAuditV7,
  },
};

fs.writeFileSync(path.join(SPIKE_ROOT, 'results.json'), JSON.stringify(results, null, 2) + '\n', 'utf8');

console.log('\nALL ASSERTIONS PASSED!');
console.log(JSON.stringify({
  sentinelCounts: results.sentinelCounts,
  A1: bloatA1,
  A2: bloatA2,
  B_vite8: bloatB,
  B_vite8_stripped: {
    total: setBStripped.size,
    hangul: [...setBStripped].filter(isHangulCodepoint).length,
    licenseRemoved: licenseOnlyExtra.length,
  },
  B_vite7: bloatV7B,
  v8VsV7Diff,
  pitfallV8Stale: pitfallV8.staleHashConfirmed,
  pitfallV7Stale: pitfallV7.staleHashConfirmed,
  fixedV8Passes: fixedV8.bPasses,
  fixedV7Passes: fixedV7.bPasses,
  vite8IndexHtmlInGenerateBundle: vite8Reports.bFixed.report.hasIndexHtmlInBundle,
  vite7IndexHtmlInGenerateBundle: vite7Reports.bFixed.report.hasIndexHtmlInBundle,
  vite8SurvivingComments: vite8Reports.bFixed.report.extraction.survivingComments.length,
  vite7SurvivingComments: vite7Reports.bFixed.report.extraction.survivingComments.length,
}, null, 2));
