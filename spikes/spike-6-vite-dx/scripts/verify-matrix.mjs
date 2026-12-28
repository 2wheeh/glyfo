import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

import {
  DEFAULT_CACHE_DIR,
  DEFAULT_PLUGIN_VERSION,
  FIXTURES_DIR,
  PRETENDARD_TTF,
  SPIKE_DIR,
  hasWoff2Magic,
  mutateTtfHeadTimestamp,
  subsetAndCacheFont,
} from '../plugins/core/subset-cache.mjs';
import { fontSubsetCssIntercept } from '../plugins/pattern1-css-intercept.mjs';
import { fontSubsetQueryVirtual } from '../plugins/pattern2-query-virtual.mjs';
import { fontSubset } from '../plugins/pattern3-config-declarative.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);

const CHROME_EXECUTABLE = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OTS_ERROR_RE = /OTS|Failed to decode downloaded font|rejected by sanitizer|invalid sfnt|WOFF2/i;
const OUT_ROOT = path.join(SPIKE_DIR, 'out');
const RESULTS_PATH = path.join(SPIKE_DIR, 'results.json');

const PATTERN_SPECS = [
  {
    id: 'pattern1-css',
    label: 'Pattern 1 (CSS Auto-Intercept)',
    fixtureDir: path.join(SPIKE_DIR, 'fixtures/pattern1-css'),
    expectedFamilies: ['TestPretendard'],
    checkSideEffect: false,
    createPlugin: (opts) => fontSubsetCssIntercept(opts),
  },
  {
    id: 'pattern2-query',
    label: 'Pattern 2 (Query Import / Virtual Module)',
    fixtureDir: path.join(SPIKE_DIR, 'fixtures/pattern2-query'),
    expectedFamilies: ['TestPretendard', 'TestPretendardSideEffect'],
    checkSideEffect: true,
    createPlugin: (opts) => fontSubsetQueryVirtual(opts),
  },
  {
    id: 'pattern3-config',
    label: 'Pattern 3 (Config Declarative)',
    fixtureDir: path.join(SPIKE_DIR, 'fixtures/pattern3-config'),
    expectedFamilies: ['TestPretendard'],
    checkSideEffect: false,
    createPlugin: (opts) =>
      fontSubset({
        fonts: [
          {
            family: 'TestPretendard',
            src: PRETENDARD_TTF,
            weight: '400',
            style: 'normal',
            display: 'swap',
          },
        ],
        ...opts,
      }),
  },
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

function listFilesRecursive(dir, baseDir = dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, baseDir));
    } else {
      results.push(path.posix.join(...path.relative(baseDir, full).split(path.sep)));
    }
  }
  return results.sort();
}

function extractFontFaceBlocks(cssText) {
  const blocks = [];
  const re = /@font-face\s*\{([^}]*)\}/gi;
  let match;
  while ((match = re.exec(cssText)) !== null) {
    const body = match[1];
    const familyMatch = body.match(/font-family\s*:\s*(['"]?)([^;'"]+)\1/i);
    const urls = [];
    const urlRe = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;
    let uMatch;
    while ((uMatch = urlRe.exec(body)) !== null) {
      urls.push(uMatch[2]);
    }
    blocks.push({
      family: familyMatch ? familyMatch[2].trim() : null,
      urls,
      raw: match[0],
    });
  }
  return blocks;
}

function inspectDistCss(distDir) {
  const files = listFilesRecursive(distDir);
  const cssFiles = files.filter((f) => f.endsWith('.css'));
  const fontFiles = files.filter((f) => /\.(ttf|otf|woff2)$/i.test(f));
  const ttfFiles = files.filter((f) => /\.(ttf|otf)$/i.test(f));
  const woff2Files = files.filter((f) => f.endsWith('.woff2'));

  const fontFaces = [];
  const familyCounts = {};
  for (const cssFile of cssFiles) {
    const cssText = fs.readFileSync(path.join(distDir, cssFile), 'utf8');
    const blocks = extractFontFaceBlocks(cssText);
    for (const block of blocks) {
      fontFaces.push({ cssFile, family: block.family, urls: block.urls });
      if (block.family) {
        familyCounts[block.family] = (familyCounts[block.family] || 0) + 1;
      }
    }
  }

  return {
    files,
    cssFiles,
    fontFiles,
    ttfFiles,
    woff2Files,
    fontFaces,
    familyCounts,
    totalFontFaceCount: fontFaces.length,
  };
}

function startStaticServer(distDir, mountPrefix = '/') {
  const normPrefix = mountPrefix === '/' ? '/' : mountPrefix.endsWith('/') ? mountPrefix : `${mountPrefix}/`;
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (normPrefix !== '/' && !urlPath.startsWith(normPrefix)) {
        res.statusCode = 404;
        res.end('Not mounted');
        return;
      }
      let relPath = normPrefix === '/' ? urlPath.slice(1) : urlPath.slice(normPrefix.length);
      if (!relPath || relPath.endsWith('/')) {
        relPath += 'index.html';
      }
      const target = path.resolve(distDir, relPath);
      if (!target.startsWith(path.resolve(distDir))) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.statusCode = 404;
        res.end(`Not Found: ${urlPath}`);
        return;
      }
      const ext = path.extname(target).toLowerCase();
      res.statusCode = 200;
      res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
      fs.createReadStream(target).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}${normPrefix}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function stripQuotes(family) {
  return family.replace(/^['"]|['"]$/g, '').trim();
}

function primaryFontFamily(computed) {
  return stripQuotes(computed.split(',')[0] || '');
}

async function verifyInChrome(browser, url, expectedFamilies, options = {}) {
  const { checkSideEffect = false } = options;
  const context = await browser.newContext();
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const otsErrors = [];
  const failedResponses = [];
  const fontResponses = [];

  page.on('console', (msg) => {
    const text = msg.text();
    if (OTS_ERROR_RE.test(text)) {
      otsErrors.push(text);
    }
    if (msg.type() === 'error') {
      consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => {
    const text = String(err);
    pageErrors.push(text);
    if (OTS_ERROR_RE.test(text)) {
      otsErrors.push(text);
    }
  });
  page.on('response', (res) => {
    const status = res.status();
    const resUrl = res.url();
    if (status >= 400) {
      failedResponses.push({ status, url: resUrl });
    }
    if (/\.(ttf|otf|woff2)(\?|$)/i.test(resUrl) || /@skera-fonts\//.test(resUrl)) {
      fontResponses.push({
        url: resUrl,
        status,
        contentType: res.headers()['content-type'] || null,
      });
    }
  });

  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForFunction(() => window.__APP_READY__ === true, null, { timeout: 15000 });

    const data = await page.evaluate(
      async ({ families, sideEffect }) => {
        const loaded = {};
        for (const fam of families) {
          const faces = await document.fonts.load(`16px "${fam}"`);
          loaded[fam] = {
            count: faces.length,
            statuses: faces.map((f) => f.status),
            families: faces.map((f) => f.family),
          };
        }
        await document.fonts.ready;

        const headingEl = document.querySelector('#heading');
        const lazyEl = document.querySelector('#lazy-section');
        const sideEl = sideEffect ? document.querySelector('#side-effect') : null;

        return {
          loaded,
          headingFontFamily: headingEl ? getComputedStyle(headingEl).fontFamily : null,
          lazyFontFamily: lazyEl ? getComputedStyle(lazyEl).fontFamily : null,
          sideEffectFontFamily: sideEl ? getComputedStyle(sideEl).fontFamily : null,
          allFontFaces: Array.from(document.fonts).map((f) => ({
            family: f.family,
            status: f.status,
            weight: f.weight,
            style: f.style,
          })),
          fontMeta: window.__FONT_META__ || null,
        };
      },
      { families: expectedFamilies, sideEffect: checkSideEffect },
    );

    const passed =
      failedResponses.length === 0 &&
      consoleErrors.length === 0 &&
      pageErrors.length === 0 &&
      otsErrors.length === 0 &&
      expectedFamilies.every((fam) => {
        const info = data.loaded[fam];
        return info && info.count > 0 && info.statuses.every((s) => s === 'loaded');
      });

    return {
      passed,
      url,
      headingFontFamily: data.headingFontFamily,
      headingPrimaryFamily: data.headingFontFamily ? primaryFontFamily(data.headingFontFamily) : null,
      lazyFontFamily: data.lazyFontFamily,
      lazyPrimaryFamily: data.lazyFontFamily ? primaryFontFamily(data.lazyFontFamily) : null,
      sideEffectFontFamily: data.sideEffectFontFamily,
      sideEffectPrimaryFamily: data.sideEffectFontFamily
        ? primaryFontFamily(data.sideEffectFontFamily)
        : null,
      loadedFonts: data.loaded,
      fontResponses,
      failedResponses,
      consoleErrors,
      pageErrors,
      otsErrors,
      fontMeta: data.fontMeta,
    };
  } finally {
    await context.close();
  }
}

function createSilentLogger(warnings) {
  return {
    hasWarned: false,
    info() {},
    warn(msg) {
      warnings.push(String(msg));
    },
    warnOnce(msg) {
      warnings.push(String(msg));
    },
    error(msg) {
      warnings.push(`ERROR: ${String(msg)}`);
    },
    clearScreen() {},
    hasErrorLogged() {
      return false;
    },
  };
}

function readBundlerInfo(alias) {
  const realDir = fs.realpathSync(path.join(SPIKE_DIR, 'node_modules', alias));
  const pkg = JSON.parse(fs.readFileSync(path.join(realDir, 'package.json'), 'utf8'));
  const siblingDir = path.dirname(realDir);
  const info = {
    alias,
    viteVersion: pkg.version,
    bundler: null,
    bundlerVersion: null,
    cssMinifierDefault: pkg.dependencies?.rolldown ? 'lightningcss' : 'esbuild',
  };
  for (const candidate of ['rolldown', 'rollup']) {
    const candPkgPath = path.join(siblingDir, candidate, 'package.json');
    if (fs.existsSync(candPkgPath)) {
      const bPkg = JSON.parse(fs.readFileSync(candPkgPath, 'utf8'));
      info.bundler = candidate;
      info.bundlerVersion = bPkg.version;
      break;
    }
  }
  return info;
}

async function runViteBuild({ viteMod, pattern, outDir, base = '/', cssCodeSplit = true, pluginOptions = {}, cacheDir = DEFAULT_CACHE_DIR, extraPlugins = [], renderBuiltUrl = undefined }) {
  fs.rmSync(outDir, { recursive: true, force: true });
  let diagnostics = null;
  const warnings = [];
  const plugin = pattern.createPlugin({
    cacheDir,
    pluginOptions,
    onDiagnostics: (d) => {
      diagnostics = d;
    },
  });

  const t0 = performance.now();
  await viteMod.build({
    configFile: false,
    root: pattern.fixtureDir,
    base,
    logLevel: 'warn',
    customLogger: createSilentLogger(warnings),
    resolve: {
      alias: {
        '@fonts': FIXTURES_DIR,
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
      cssCodeSplit,
      assetsInlineLimit: 0,
    },
    experimental: renderBuiltUrl ? { renderBuiltUrl } : undefined,
    plugins: [plugin, ...extraPlugins],
  });
  const buildMs = performance.now() - t0;

  return {
    buildMs: Number(buildMs.toFixed(2)),
    diagnostics,
    warnings,
    distInfo: inspectDistCss(outDir),
  };
}

async function runViteDev({ viteMod, pattern, base = '/', cacheDir = DEFAULT_CACHE_DIR }) {
  let diagnostics = null;
  const warnings = [];
  const plugin = pattern.createPlugin({
    cacheDir,
    onDiagnostics: (d) => {
      diagnostics = d;
    },
  });

  const server = await viteMod.createServer({
    configFile: false,
    root: pattern.fixtureDir,
    base,
    logLevel: 'warn',
    customLogger: createSilentLogger(warnings),
    resolve: {
      alias: {
        '@fonts': FIXTURES_DIR,
      },
    },
    server: {
      port: 0,
      host: '127.0.0.1',
      fs: {
        allow: [SPIKE_DIR, FIXTURES_DIR, pattern.fixtureDir],
      },
    },
    plugins: [plugin],
  });

  await server.listen();
  const addr = server.httpServer.address();
  const normBase = base === '/' || base === './' ? '/' : base.endsWith('/') ? base : `${base}/`;
  const url = `http://127.0.0.1:${addr.port}${normBase}`;
  return {
    server,
    url,
    warnings,
    getDiagnostics: () => diagnostics,
    close: () => server.close(),
  };
}

async function runSuite1DevBuildParity(vite7, browser) {
  console.log('\n=== Suite 1: dev vs build parity (Vite 7) ===');
  const results = {};

  for (const pattern of PATTERN_SPECS) {
    const devSession = await runViteDev({ viteMod: vite7, pattern });
    let devChrome;
    let devDiagnostics;
    try {
      devChrome = await verifyInChrome(browser, devSession.url, pattern.expectedFamilies, {
        checkSideEffect: pattern.checkSideEffect,
      });
      devDiagnostics = devSession.getDiagnostics();
    } finally {
      await devSession.close();
    }

    const outDir = path.join(OUT_ROOT, 'suite1', pattern.id);
    const buildRes = await runViteBuild({ viteMod: vite7, pattern, outDir });
    const staticSrv = await startStaticServer(outDir, '/');
    let buildChrome;
    try {
      buildChrome = await verifyInChrome(browser, staticSrv.url, pattern.expectedFamilies, {
        checkSideEffect: pattern.checkSideEffect,
      });
    } finally {
      await staticSrv.close();
    }

    const headingFamilyMatch = devChrome.headingPrimaryFamily === buildChrome.headingPrimaryFamily;
    const lazyFamilyMatch = devChrome.lazyPrimaryFamily === buildChrome.lazyPrimaryFamily;
    const sideEffectMatch =
      !pattern.checkSideEffect ||
      devChrome.sideEffectPrimaryFamily === buildChrome.sideEffectPrimaryFamily;
    const noTtfInDist = buildRes.distInfo.ttfFiles.length === 0;
    const hasWoff2InDist = buildRes.distInfo.woff2Files.length > 0;
    const cssHashMutated =
      pattern.id !== 'pattern1-css' || Object.keys(buildRes.diagnostics?.cssRenames || {}).length > 0;

    const passed =
      devChrome.passed &&
      buildChrome.passed &&
      headingFamilyMatch &&
      lazyFamilyMatch &&
      sideEffectMatch &&
      noTtfInDist &&
      hasWoff2InDist &&
      cssHashMutated;

    results[pattern.id] = {
      passed,
      label: pattern.label,
      parity: {
        headingFamilyMatch,
        lazyFamilyMatch,
        sideEffectMatch,
        devHeadingFamily: devChrome.headingFontFamily,
        buildHeadingFamily: buildChrome.headingFontFamily,
        devLazyFamily: devChrome.lazyFontFamily,
        buildLazyFamily: buildChrome.lazyFontFamily,
        devSideEffectFamily: devChrome.sideEffectFontFamily,
        buildSideEffectFamily: buildChrome.sideEffectFontFamily,
      },
      dev: {
        passed: devChrome.passed,
        overheadMs: Number(
          (
            (devDiagnostics?.devLoadOverheadMs || 0) +
            (devDiagnostics?.devTransformOverheadMs || 0)
          ).toFixed(3),
        ),
        middlewareHits: devDiagnostics?.devMiddlewareHits || 0,
        middlewareOverheadMs: Number((devDiagnostics?.devMiddlewareOverheadMs || 0).toFixed(3)),
        fontResponses: devChrome.fontResponses,
        failedResponses: devChrome.failedResponses,
        otsErrors: devChrome.otsErrors,
        consoleErrors: devChrome.consoleErrors,
        warnings: devSession.warnings,
      },
      build: {
        passed: buildChrome.passed,
        buildMs: buildRes.buildMs,
        noTtfInDist,
        hasWoff2InDist,
        cssHashMutated,
        cssRenames: buildRes.diagnostics?.cssRenames || {},
        htmlUpdates: buildRes.diagnostics?.htmlUpdates || [],
        jsChunkUpdates: buildRes.diagnostics?.jsChunkUpdates || [],
        distSummary: {
          cssFiles: buildRes.distInfo.cssFiles,
          woff2Files: buildRes.distInfo.woff2Files,
          ttfFiles: buildRes.distInfo.ttfFiles,
          fontFaces: buildRes.distInfo.fontFaces,
        },
        fontResponses: buildChrome.fontResponses,
        failedResponses: buildChrome.failedResponses,
        otsErrors: buildChrome.otsErrors,
        consoleErrors: buildChrome.consoleErrors,
        warnings: buildRes.warnings,
      },
    };

    console.log(
      `  [${passed ? 'PASS' : 'FAIL'}] ${pattern.id}: dev=${devChrome.headingPrimaryFamily} build=${buildChrome.headingPrimaryFamily} devOverhead=${results[pattern.id].dev.overheadMs}ms buildMs=${buildRes.buildMs}ms`,
    );
    assert(passed, `Suite 1 failed for ${pattern.id}`);
  }

  return results;
}

async function runSuite2BasePaths(vite7, browser) {
  console.log('\n=== Suite 2: base: "/subpath/" and "./" ===');
  const results = {
    subpath: {},
    relative: {},
  };

  for (const pattern of PATTERN_SPECS) {
    // base: '/subpath/'
    const subOut = path.join(OUT_ROOT, 'suite2-subpath', pattern.id);
    const subBuild = await runViteBuild({
      viteMod: vite7,
      pattern,
      outDir: subOut,
      base: '/subpath/',
    });
    const subUrls = subBuild.distInfo.fontFaces.flatMap((f) => f.urls);
    const allStartWithSubpath =
      subUrls.length > 0 &&
      subUrls.every((u) => u.startsWith('/subpath/') && !u.includes('//'));

    const subSrv = await startStaticServer(subOut, '/subpath/');
    let subChrome;
    try {
      subChrome = await verifyInChrome(browser, subSrv.url, pattern.expectedFamilies, {
        checkSideEffect: pattern.checkSideEffect,
      });
    } finally {
      await subSrv.close();
    }

    const subPassed =
      allStartWithSubpath && subChrome.passed && subBuild.distInfo.ttfFiles.length === 0;
    results.subpath[pattern.id] = {
      passed: subPassed,
      base: '/subpath/',
      urls: subUrls,
      allStartWithSubpath,
      noDoubleSlash: subUrls.every((u) => !u.includes('//')),
      chromePassed: subChrome.passed,
      fontResponses: subChrome.fontResponses,
      failedResponses: subChrome.failedResponses,
      otsErrors: subChrome.otsErrors,
      warnings: subBuild.warnings,
    };
    console.log(
      `  [${subPassed ? 'PASS' : 'FAIL'}] base='/subpath/' ${pattern.id}: urls=${JSON.stringify(subUrls)}`,
    );
    assert(subPassed, `Suite 2 /subpath/ failed for ${pattern.id}`);

    // base: './'
    const relOut = path.join(OUT_ROOT, 'suite2-relative', pattern.id);
    const relBuild = await runViteBuild({
      viteMod: vite7,
      pattern,
      outDir: relOut,
      base: './',
    });
    const relChecks = relBuild.distInfo.fontFaces.flatMap((f) =>
      f.urls.map((u) => {
        const isRelative = !u.startsWith('/') && !u.includes('//');
        const resolved = path.resolve(relOut, path.posix.dirname(f.cssFile), u);
        return {
          cssFile: f.cssFile,
          url: u,
          isRelative,
          targetExists: fs.existsSync(resolved),
        };
      }),
    );
    const allRelativeValid =
      relChecks.length > 0 && relChecks.every((c) => c.isRelative && c.targetExists);

    const relSrv = await startStaticServer(relOut, '/nested/app/');
    let relChrome;
    try {
      relChrome = await verifyInChrome(browser, relSrv.url, pattern.expectedFamilies, {
        checkSideEffect: pattern.checkSideEffect,
      });
    } finally {
      await relSrv.close();
    }

    const relPassed =
      allRelativeValid && relChrome.passed && relBuild.distInfo.ttfFiles.length === 0;
    results.relative[pattern.id] = {
      passed: relPassed,
      base: './',
      mountedAt: '/nested/app/',
      urlChecks: relChecks,
      allRelativeValid,
      chromePassed: relChrome.passed,
      fontResponses: relChrome.fontResponses,
      failedResponses: relChrome.failedResponses,
      otsErrors: relChrome.otsErrors,
      warnings: relBuild.warnings,
    };
    console.log(
      `  [${relPassed ? 'PASS' : 'FAIL'}] base='./' ${pattern.id}: urls=${JSON.stringify(relChecks.map((c) => c.url))}`,
    );
    assert(relPassed, `Suite 2 ./ failed for ${pattern.id}`);
  }

  return results;
}

async function runSuite3CssCodeSplit(vite7, browser) {
  console.log('\n=== Suite 3: cssCodeSplit true vs false ===');
  const results = {};

  for (const pattern of PATTERN_SPECS) {
    results[pattern.id] = {};
    for (const cssCodeSplit of [true, false]) {
      const modeKey = cssCodeSplit ? 'splitTrue' : 'splitFalse';
      const outDir = path.join(OUT_ROOT, 'suite3', pattern.id, modeKey);
      const buildRes = await runViteBuild({
        viteMod: vite7,
        pattern,
        outDir,
        cssCodeSplit,
      });
      const srv = await startStaticServer(outDir, '/');
      let chrome;
      try {
        chrome = await verifyInChrome(browser, srv.url, pattern.expectedFamilies, {
          checkSideEffect: pattern.checkSideEffect,
        });
      } finally {
        await srv.close();
      }

      const noDuplicates = pattern.expectedFamilies.every(
        (fam) => buildRes.distInfo.familyCounts[fam] === 1,
      );
      const allWoff2Exist = buildRes.distInfo.fontFaces.every((ff) =>
        ff.urls.every((u) => {
          const clean = u.replace(/^\//, '');
          return fs.existsSync(path.join(outDir, clean));
        }),
      );
      const passed =
        chrome.passed &&
        noDuplicates &&
        allWoff2Exist &&
        buildRes.distInfo.ttfFiles.length === 0;

      results[pattern.id][modeKey] = {
        passed,
        cssCodeSplit,
        cssFileCount: buildRes.distInfo.cssFiles.length,
        cssFiles: buildRes.distInfo.cssFiles,
        woff2Files: buildRes.distInfo.woff2Files,
        totalFontFaceCount: buildRes.distInfo.totalFontFaceCount,
        familyCounts: buildRes.distInfo.familyCounts,
        noDuplicates,
        allWoff2Exist,
        fontFaces: buildRes.distInfo.fontFaces,
        chromePassed: chrome.passed,
        headingPrimaryFamily: chrome.headingPrimaryFamily,
        lazyPrimaryFamily: chrome.lazyPrimaryFamily,
        failedResponses: chrome.failedResponses,
        otsErrors: chrome.otsErrors,
      };
      console.log(
        `  [${passed ? 'PASS' : 'FAIL'}] ${pattern.id} cssCodeSplit=${cssCodeSplit}: cssFiles=${buildRes.distInfo.cssFiles.length} @font-face=${buildRes.distInfo.totalFontFaceCount} familyCounts=${JSON.stringify(buildRes.distInfo.familyCounts)}`,
      );
      assert(passed, `Suite 3 failed for ${pattern.id} cssCodeSplit=${cssCodeSplit}`);
    }
  }

  return results;
}

async function runSuite4DiskCache(vite7) {
  console.log('\n=== Suite 4: Disk cache invalidation & speedup ===');
  const testCacheDir = path.join(SPIKE_DIR, 'node_modules/.cache/skera-wasm-test');
  fs.rmSync(testCacheDir, { recursive: true, force: true });

  const baseFontBytes = fs.readFileSync(PRETENDARD_TTF);
  const mutatedFontBytes = mutateTtfHeadTimestamp(baseFontBytes, 1);
  assert(
    Buffer.compare(baseFontBytes, mutatedFontBytes) !== 0,
    'Mutated font bytes must differ from original',
  );

  // 1. Cold build
  const r1 = await subsetAndCacheFont({
    fontBytes: baseFontBytes,
    codepoints: [0x41, 0x42, 0xac00],
    pluginOptions: { hinting: true, quality: 11 },
    pluginVersion: DEFAULT_PLUGIN_VERSION,
    cacheDir: testCacheDir,
  });
  assert(r1.hit === false && r1.validWoff2Magic && fs.existsSync(r1.cachePath), 'Step 1 cold miss failed');

  // 2. Warm build (identical inputs)
  const r2 = await subsetAndCacheFont({
    fontBytes: baseFontBytes,
    codepoints: [0x41, 0x42, 0xac00],
    pluginOptions: { hinting: true, quality: 11 },
    pluginVersion: DEFAULT_PLUGIN_VERSION,
    cacheDir: testCacheDir,
  });
  assert(r2.hit === true && r2.key === r1.key && hasWoff2Magic(r2.bytes), 'Step 2 warm hit failed');

  // 2b. Order-independence checks for codepoints & option keys
  const rPerm = await subsetAndCacheFont({
    fontBytes: baseFontBytes,
    codepoints: [0xac00, 0x42, 0x41, 0x41],
    pluginOptions: { quality: 11, hinting: true },
    pluginVersion: DEFAULT_PLUGIN_VERSION,
    cacheDir: testCacheDir,
  });
  assert(rPerm.hit === true && rPerm.key === r1.key, 'Canonicalization hit failed');

  // 3. Changing font bytes
  const r3 = await subsetAndCacheFont({
    fontBytes: mutatedFontBytes,
    codepoints: [0x41, 0x42, 0xac00],
    pluginOptions: { hinting: true, quality: 11 },
    pluginVersion: DEFAULT_PLUGIN_VERSION,
    cacheDir: testCacheDir,
  });
  assert(r3.hit === false && r3.key !== r1.key && r3.validWoff2Magic, 'Step 3 fontBytes invalidation failed');

  // 4. Changing codepoints
  const r4 = await subsetAndCacheFont({
    fontBytes: baseFontBytes,
    codepoints: [0x41, 0x42, 0xac01],
    pluginOptions: { hinting: true, quality: 11 },
    pluginVersion: DEFAULT_PLUGIN_VERSION,
    cacheDir: testCacheDir,
  });
  assert(r4.hit === false && r4.key !== r1.key && r4.validWoff2Magic, 'Step 4 codepoints invalidation failed');

  // 5. Changing plugin options
  const r5 = await subsetAndCacheFont({
    fontBytes: baseFontBytes,
    codepoints: [0x41, 0x42, 0xac00],
    pluginOptions: { hinting: false, quality: 11 },
    pluginVersion: DEFAULT_PLUGIN_VERSION,
    cacheDir: testCacheDir,
  });
  assert(r5.hit === false && r5.key !== r1.key && r5.validWoff2Magic, 'Step 5 options invalidation failed');

  // 6. Changing plugin version
  const r6 = await subsetAndCacheFont({
    fontBytes: baseFontBytes,
    codepoints: [0x41, 0x42, 0xac00],
    pluginOptions: { hinting: true, quality: 11 },
    pluginVersion: '0.2.0-spike6',
    cacheDir: testCacheDir,
  });
  assert(r6.hit === false && r6.key !== r1.key && r6.validWoff2Magic, 'Step 6 version invalidation failed');

  // End-to-end Vite build Cold vs Warm using default node_modules/.cache/skera-wasm
  fs.rmSync(DEFAULT_CACHE_DIR, { recursive: true, force: true });
  const p1 = PATTERN_SPECS[0];
  const e2eOut = path.join(OUT_ROOT, 'suite4-e2e');
  const coldBuild = await runViteBuild({
    viteMod: vite7,
    pattern: p1,
    outDir: e2eOut,
    cacheDir: DEFAULT_CACHE_DIR,
  });
  const warmBuild = await runViteBuild({
    viteMod: vite7,
    pattern: p1,
    outDir: e2eOut,
    cacheDir: DEFAULT_CACHE_DIR,
  });

  const coldEvent = coldBuild.diagnostics.cacheEvents[0];
  const warmEvent = warmBuild.diagnostics.cacheEvents[0];
  assert(coldEvent && coldEvent.hit === false, 'E2E cold build must be cache miss');
  assert(warmEvent && warmEvent.hit === true && warmEvent.key === coldEvent.key, 'E2E warm build must be cache hit');

  const coreSpeedup = Number((r1.durationMs / Math.max(r2.durationMs, 0.001)).toFixed(1));
  const e2eBuildSpeedup = Number((coldBuild.buildMs / Math.max(warmBuild.buildMs, 0.001)).toFixed(2));
  const e2eHookSpeedup = Number(
    (coldEvent.durationMs / Math.max(warmEvent.durationMs, 0.001)).toFixed(1),
  );

  // Clean up test-only cache dir, keep default cache populated if inspected
  fs.rmSync(testCacheDir, { recursive: true, force: true });

  const summary = {
    passed: true,
    cacheDir: path.relative(SPIKE_DIR, DEFAULT_CACHE_DIR),
    unitChecks: [
      {
        case: '1. Cold build (creates cache)',
        hit: r1.hit,
        key: r1.key.slice(0, 16),
        durationMs: Number(r1.durationMs.toFixed(2)),
        encodeMs: Number(r1.encodeMs.toFixed(2)),
        inputBytes: r1.inputBytes,
        outputBytes: r1.outputBytes,
        validWoff2Magic: r1.validWoff2Magic,
      },
      {
        case: '2. Warm build (cache hit)',
        hit: r2.hit,
        key: r2.key.slice(0, 16),
        sameKeyAsBase: r2.key === r1.key,
        durationMs: Number(r2.durationMs.toFixed(2)),
        encodeMs: Number(r2.encodeMs.toFixed(2)),
        speedupVsCold: `${coreSpeedup}x`,
      },
      {
        case: '2b. Canonicalization (unsorted/dup cp & key order)',
        hit: rPerm.hit,
        key: rPerm.key.slice(0, 16),
        sameKeyAsBase: rPerm.key === r1.key,
        durationMs: Number(rPerm.durationMs.toFixed(2)),
      },
      {
        case: '3. Mutated font bytes (head.modified +1s)',
        hit: r3.hit,
        key: r3.key.slice(0, 16),
        invalidated: r3.key !== r1.key,
        durationMs: Number(r3.durationMs.toFixed(2)),
        validWoff2Magic: r3.validWoff2Magic,
      },
      {
        case: '4. Changed codepoints (U+AC00 -> U+AC01)',
        hit: r4.hit,
        key: r4.key.slice(0, 16),
        invalidated: r4.key !== r1.key,
        durationMs: Number(r4.durationMs.toFixed(2)),
        validWoff2Magic: r4.validWoff2Magic,
      },
      {
        case: '5. Changed plugin options (hinting true -> false)',
        hit: r5.hit,
        key: r5.key.slice(0, 16),
        invalidated: r5.key !== r1.key,
        durationMs: Number(r5.durationMs.toFixed(2)),
        validWoff2Magic: r5.validWoff2Magic,
      },
      {
        case: '6. Changed plugin version (0.1.0 -> 0.2.0)',
        hit: r6.hit,
        key: r6.key.slice(0, 16),
        invalidated: r6.key !== r1.key,
        durationMs: Number(r6.durationMs.toFixed(2)),
        validWoff2Magic: r6.validWoff2Magic,
      },
    ],
    e2eViteBuild: {
      pattern: p1.id,
      coldBuildMs: coldBuild.buildMs,
      warmBuildMs: warmBuild.buildMs,
      buildSpeedup: `${e2eBuildSpeedup}x`,
      coldHookMs: coldEvent.durationMs,
      warmHookMs: warmEvent.durationMs,
      hookSpeedup: `${e2eHookSpeedup}x`,
      key: coldEvent.key.slice(0, 16),
      cacheEntryBytes: coldEvent.outputBytes,
    },
  };

  console.log(
    `  [PASS] Unit cache: cold=${r1.durationMs.toFixed(1)}ms warm=${r2.durationMs.toFixed(2)}ms (${coreSpeedup}x); all 4 invalidation axes verified`,
  );
  console.log(
    `  [PASS] E2E Vite 7 build: cold=${coldBuild.buildMs}ms warm=${warmBuild.buildMs}ms (${e2eBuildSpeedup}x), hook=${coldEvent.durationMs}ms -> ${warmEvent.durationMs}ms (${e2eHookSpeedup}x)`,
  );
  return summary;
}

async function runViteProbe(viteMod, alias) {
  const hookOrder = [];
  const renderBuiltUrlCalls = [];
  let probeCssRaw = null;
  let probeBundleKeyOrder = [];
  let bundleAssetShape = null;
  let importedCssShape = null;
  let getFileNameWorked = false;
  let cssSourceType = null;
  const warnings = [];

  const probePlugin = {
    name: 'skera-compat-probe',
    enforce: 'post',
    configResolved(cfg) {
      hookOrder.push(`configResolved(${cfg.command})`);
    },
    buildStart() {
      hookOrder.push('buildStart');
    },
    resolveId(id) {
      if (id.includes('style.css')) hookOrder.push('resolveId(style.css)');
      return null;
    },
    load(id) {
      if (id.includes('style.css')) hookOrder.push('load(style.css)');
      return null;
    },
    transform(_code, id) {
      if (id.includes('style.css')) hookOrder.push('transform(style.css)');
      return null;
    },
    generateBundle(_opts, bundle) {
      hookOrder.push('generateBundle');
      try {
        const ref = this.emitFile({ type: 'asset', name: 'probe.txt', source: 'ok' });
        const fn = this.getFileName(ref);
        getFileNameWorked = Boolean(fn);
        delete bundle[fn];
      } catch (err) {
        getFileNameWorked = `error:${err.message}`;
      }

      const bundleKeyOrder = Object.keys(bundle);
      probeBundleKeyOrder = bundleKeyOrder;
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'asset' && /\.(ttf|otf)$/i.test(fileName) && !bundleAssetShape) {
          const desc = Object.getOwnPropertyDescriptor(item, 'source');
          bundleAssetShape = {
            keys: Object.keys(item).sort(),
            sourceType: typeof item.source,
            sourceConstructor: item.source?.constructor?.name ?? null,
            sourceWritable: desc ? (desc.writable ?? null) : null,
            sourceHasGetter: desc ? typeof desc.get === 'function' : false,
            sourceHasSetter: desc ? typeof desc.set === 'function' : false,
            sourceConfigurable: desc ? desc.configurable : null,
            hasName: 'name' in item,
            hasNames: 'names' in item,
            hasOriginalFileName: 'originalFileName' in item,
            hasOriginalFileNames: 'originalFileNames' in item,
            hasImmutable: 'immutable' in item,
            hasNeedsCodeReference: 'needsCodeReference' in item,
            hasViteMetadata: 'viteMetadata' in item,
          };
        }
        if (item.type === 'asset' && fileName.endsWith('.css')) {
          const text =
            typeof item.source === 'string'
              ? item.source
              : Buffer.from(item.source).toString('utf8');
          if (text.includes('@font-face') && !probeCssRaw) {
            cssSourceType = typeof item.source;
            probeCssRaw = text;
          }
        }
        if (item.type === 'chunk' && item.viteMetadata?.importedCss && !importedCssShape) {
          const imported = item.viteMetadata.importedCss;
          importedCssShape = {
            type: imported?.constructor?.name ?? typeof imported,
            size: imported.size ?? imported.length ?? null,
          };
        }
      }
    },
  };

  const outDir = path.join(OUT_ROOT, 'suite5-probe', alias);
  await viteMod.build({
    configFile: false,
    root: PATTERN_SPECS[0].fixtureDir,
    base: '/subpath/',
    logLevel: 'warn',
    customLogger: createSilentLogger(warnings),
    resolve: {
      alias: { '@fonts': FIXTURES_DIR },
    },
    build: {
      outDir,
      emptyOutDir: true,
      assetsInlineLimit: 0,
    },
    experimental: {
      renderBuiltUrl(filename, ctx) {
        if (renderBuiltUrlCalls.length < 5) {
          renderBuiltUrlCalls.push({ filename, hostType: ctx.hostType, type: ctx.type });
        }
        return { relative: false };
      },
    },
    plugins: [probePlugin],
  });

  const fontFaceSnippet = probeCssRaw
    ? (probeCssRaw.match(/@font-face\s*\{[^}]*\}/i) || [null])[0]
    : null;

  return {
    hookOrder,
    bundleKeyOrder: probeBundleKeyOrder,
    bundleAssetShape,
    cssSourceType,
    importedCssShape,
    getFileNameWorked,
    renderBuiltUrlCallCount: renderBuiltUrlCalls.length,
    renderBuiltUrlSample: renderBuiltUrlCalls,
    fontFaceSnippet,
    urlIsQuoted: fontFaceSnippet ? /url\(['"]/.test(fontFaceSnippet) : null,
    formatIsQuoted: fontFaceSnippet ? /format\(['"]/.test(fontFaceSnippet) : null,
    hasSpaceBeforeFormat: fontFaceSnippet ? /\)\s+format\(/.test(fontFaceSnippet) : null,
    warnings,
  };
}

async function runSuite5ViteMatrix(viteMods, browser) {
  console.log('\n=== Suite 5: Vite 6 / 7 / 8 (Rolldown) Compatibility Matrix ===');
  const results = {};

  for (const alias of ['vite6', 'vite7', 'vite8']) {
    const viteMod = viteMods[alias];
    const info = readBundlerInfo(alias);
    console.log(`\n  --- ${alias}: vite@${info.viteVersion} (${info.bundler}@${info.bundlerVersion}) ---`);

    let probe;
    try {
      probe = await runViteProbe(viteMod, alias);
    } catch (err) {
      probe = { error: String(err) };
    }

    const patterns = {};
    for (const pattern of PATTERN_SPECS) {
      const entry = {
        dev: null,
        build: null,
        subpath: null,
        passed: false,
        quirks: [],
      };
      try {
        const devSession = await runViteDev({ viteMod, pattern });
        try {
          const devChrome = await verifyInChrome(browser, devSession.url, pattern.expectedFamilies, {
            checkSideEffect: pattern.checkSideEffect,
          });
          entry.dev = {
            passed: devChrome.passed,
            headingPrimaryFamily: devChrome.headingPrimaryFamily,
            lazyPrimaryFamily: devChrome.lazyPrimaryFamily,
            otsErrors: devChrome.otsErrors,
            failedResponses: devChrome.failedResponses,
            warnings: devSession.warnings,
          };
          if (devSession.warnings.length > 0) {
            entry.quirks.push(`dev warnings: ${devSession.warnings.join(' | ')}`);
          }
        } finally {
          await devSession.close();
        }

        const outDir = path.join(OUT_ROOT, 'suite5', alias, pattern.id);
        const buildRes = await runViteBuild({ viteMod, pattern, outDir });
        const srv = await startStaticServer(outDir, '/');
        try {
          const buildChrome = await verifyInChrome(browser, srv.url, pattern.expectedFamilies, {
            checkSideEffect: pattern.checkSideEffect,
          });
          entry.build = {
            passed:
              buildChrome.passed &&
              buildRes.distInfo.ttfFiles.length === 0 &&
              buildRes.distInfo.woff2Files.length > 0,
            buildMs: buildRes.buildMs,
            headingPrimaryFamily: buildChrome.headingPrimaryFamily,
            lazyPrimaryFamily: buildChrome.lazyPrimaryFamily,
            cssRenames: buildRes.diagnostics?.cssRenames || {},
            usedEmitFileFallback: buildRes.diagnostics?.usedEmitFileFallback || false,
            fallbackReasons: buildRes.diagnostics?.fallbackReasons || [],
            bundleAssetShape: buildRes.diagnostics?.bundleAssetShape || null,
            otsErrors: buildChrome.otsErrors,
            failedResponses: buildChrome.failedResponses,
            warnings: buildRes.warnings,
          };
          if (buildRes.warnings.length > 0) {
            entry.quirks.push(`build warnings: ${buildRes.warnings.join(' | ')}`);
          }
          if (buildRes.diagnostics?.usedEmitFileFallback) {
            entry.quirks.push(`emitFile fallback: ${buildRes.diagnostics.fallbackReasons.join('; ')}`);
          }
        } finally {
          await srv.close();
        }

        const subOut = path.join(OUT_ROOT, 'suite5-subpath', alias, pattern.id);
        const subBuild = await runViteBuild({
          viteMod,
          pattern,
          outDir: subOut,
          base: '/subpath/',
        });
        const subUrls = subBuild.distInfo.fontFaces.flatMap((f) => f.urls);
        const subSrv = await startStaticServer(subOut, '/subpath/');
        try {
          const subChrome = await verifyInChrome(browser, subSrv.url, pattern.expectedFamilies, {
            checkSideEffect: pattern.checkSideEffect,
          });
          const urlOk =
            subUrls.length > 0 && subUrls.every((u) => u.startsWith('/subpath/') && !u.includes('//'));
          entry.subpath = {
            passed: subChrome.passed && urlOk && subBuild.distInfo.ttfFiles.length === 0,
            urls: subUrls,
            urlOk,
            otsErrors: subChrome.otsErrors,
            failedResponses: subChrome.failedResponses,
          };
        } finally {
          await subSrv.close();
        }

        entry.passed = Boolean(entry.dev?.passed && entry.build?.passed && entry.subpath?.passed);
      } catch (err) {
        entry.error = String(err);
        entry.passed = false;
      }

      patterns[pattern.id] = entry;
      console.log(
        `    [${entry.passed ? 'PASS' : 'FAIL'}] ${alias} / ${pattern.id}: dev=${entry.dev?.passed} build=${entry.build?.passed} (${entry.build?.buildMs ?? 'n/a'}ms) subpath=${entry.subpath?.passed}${entry.error ? ` err=${entry.error}` : ''}`,
      );
    }

    const allPassed = Object.values(patterns).every((p) => p.passed);
    results[alias] = {
      ...info,
      allPassed,
      probe,
      patterns,
    };
  }

  return results;
}

async function main() {
  const startedAt = new Date().toISOString();
  const vite6 = await import('vite6');
  const vite7 = await import('vite7');
  const vite8 = await import('vite8');

  const browser = await chromium.launch({
    executablePath: CHROME_EXECUTABLE,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const chromeVersion = browser.version();
  console.log(`Chrome: ${chromeVersion}`);

  let results;
  try {
    const suite1 = await runSuite1DevBuildParity(vite7, browser);
    const suite2 = await runSuite2BasePaths(vite7, browser);
    const suite3 = await runSuite3CssCodeSplit(vite7, browser);
    const suite4 = await runSuite4DiskCache(vite7);
    const suite5 = await runSuite5ViteMatrix({ vite6, vite7, vite8 }, browser);

    results = {
      meta: {
        timestamp: startedAt,
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        chromeVersion,
        chromeExecutable: CHROME_EXECUTABLE,
        fixtureFont: PRETENDARD_TTF,
        fixtureFontBytes: fs.statSync(PRETENDARD_TTF).size,
        packages: {
          vite6: readBundlerInfo('vite6'),
          vite7: readBundlerInfo('vite7'),
          vite8: readBundlerInfo('vite8'),
          playwrightCore: JSON.parse(
            fs.readFileSync(path.join(SPIKE_DIR, 'node_modules/playwright-core/package.json'), 'utf8'),
          ).version,
          wawoff2: JSON.parse(
            fs.readFileSync(path.join(SPIKE_DIR, 'node_modules/wawoff2/package.json'), 'utf8'),
          ).version,
        },
      },
      suite1DevBuildParity: suite1,
      suite2BasePaths: suite2,
      suite3CssCodeSplit: suite3,
      suite4DiskCache: suite4,
      suite5ViteMatrix: suite5,
    };

    fs.writeFileSync(RESULTS_PATH, JSON.stringify(results, null, 2) + '\n', 'utf8');
    console.log(`\nWrote results to ${RESULTS_PATH}`);

    const allSuite5Passed = Object.values(suite5).every((v) => v.allPassed);
    if (!allSuite5Passed) {
      console.error('WARNING: One or more Vite 6/7/8 matrix checks failed.');
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
