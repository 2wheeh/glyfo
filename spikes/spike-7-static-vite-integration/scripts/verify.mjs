import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

import { createApproachAPlugin } from '../plugins/approach-a.mjs';
import { createApproachBPlugin } from '../plugins/approach-b.mjs';
import {
  DEFAULT_WOFF2_CACHE_DIR,
  FIXTURES_FONTS_DIR,
  PRETENDARD_TTF,
  SPIKE_DIR,
  ensureSkeraWasm,
  sha256Hex,
} from '../plugins/core/font-engine.mjs';
import { createManifestHookProbe } from '../plugins/core/manifest-probe.mjs';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);

const CHROME_EXECUTABLE = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OTS_ERROR_RE = /OTS|Failed to decode downloaded font|rejected by sanitizer|invalid sfnt|WOFF2/i;
const OUT_ROOT = path.join(SPIKE_DIR, 'out');
const RESULTS_PATH = path.join(SPIKE_DIR, 'results.json');
const SPA_FIXTURE = path.join(SPIKE_DIR, 'fixtures/spa-app');
const SSR_FIXTURE = path.join(SPIKE_DIR, 'fixtures/ssr-entry');
const CDN_PREFIX = 'https://cdn.example.com/static/';

const SENTINELS = {
  htmlOnly: '제목표시영역',
  mainJs: '안녕하세요반갑습니다',
  lazyJs: '지연패널로드완료',
  cssContent: '끝',
  extraB1: '0123456789가나다',
  extraB2: '0123456789가나다똠똡',
  extraB2Delta: '똠똡',
  deadCode: '끅늣댇땟뚸랃뢨',
  comments: '릫몺뮼벶붸뺪뾷',
  ssrTemplateOnly: '서버전용문자',
};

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
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function charSet(str) {
  return new Set(Array.from(str).map((ch) => ch.codePointAt(0)));
}

function assertDisjointSentinels() {
  const buckets = [
    ['htmlOnly', SENTINELS.htmlOnly],
    ['lazyJs', SENTINELS.lazyJs],
    ['cssContent', SENTINELS.cssContent],
    ['extraB2Delta', SENTINELS.extraB2Delta],
    ['deadCode', SENTINELS.deadCode],
    ['comments', SENTINELS.comments],
    ['ssrTemplateOnly', SENTINELS.ssrTemplateOnly],
  ];
  for (let i = 0; i < buckets.length; i++) {
    for (let j = i + 1; j < buckets.length; j++) {
      const a = charSet(buckets[i][1]);
      const b = charSet(buckets[j][1]);
      for (const cp of a) {
        assert(
          !b.has(cp),
          `Sentinel buckets "${buckets[i][0]}" and "${buckets[j][0]}" overlap on U+${cp.toString(16).toUpperCase()}`,
        );
      }
    }
  }
}

function listFilesRecursive(dir, baseDir = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, baseDir));
    } else {
      out.push(path.posix.join(...path.relative(baseDir, full).split(path.sep)));
    }
  }
  return out.sort();
}

function readPackageVersion(pkgName) {
  const pkgPath = require.resolve(`${pkgName}/package.json`, { paths: [SPIKE_DIR] });
  return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
}

async function loadVite(aliasName) {
  const pkgJsonPath = require.resolve(`${aliasName}/package.json`, { paths: [SPIKE_DIR] });
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  const pkgDir = path.dirname(pkgJsonPath);
  const entry = pkgJson.exports?.['.']?.import || pkgJson.module || 'dist/node/index.js';
  const entryUrl = new URL(`file://${path.resolve(pkgDir, typeof entry === 'string' ? entry : entry.default)}`);
  const mod = await import(entryUrl.href);

  let bundler = 'unknown';
  let bundlerVersion = 'unknown';
  const deps = { ...pkgJson.dependencies, ...pkgJson.optionalDependencies };
  const candidate = deps.rolldown ? 'rolldown' : deps.rollup ? 'rollup' : null;
  if (candidate) {
    bundler = candidate;
    try {
      const bp = require.resolve(`${candidate}/package.json`, { paths: [pkgDir] });
      bundlerVersion = JSON.parse(fs.readFileSync(bp, 'utf8')).version;
    } catch {
      bundlerVersion = String(deps[candidate]);
    }
  }
  const cssMinifier = deps.lightningcss ? 'lightningcss' : deps.esbuild ? 'esbuild' : 'unknown';

  return {
    alias: aliasName,
    version: pkgJson.version,
    bundler,
    bundlerVersion,
    cssMinifier,
    build: mod.build,
  };
}

function approachBFonts() {
  return [
    {
      family: 'SpikePretendard',
      src: PRETENDARD_TTF,
      weight: '400',
      style: 'normal',
      display: 'swap',
    },
    {
      family: 'SpikePretendardLazy',
      src: PRETENDARD_TTF,
      weight: '400',
      style: 'normal',
      display: 'swap',
    },
  ];
}

function makeAliases(fixtureDir, approach) {
  const suffix = approach === 'A' ? 'a' : 'b';
  return {
    '@fonts': FIXTURES_FONTS_DIR,
    '@app-styles': path.join(fixtureDir, `src/styles-${suffix}.css`),
    '@app-lazy-styles': path.join(fixtureDir, `src/lazy-${suffix}.css`),
  };
}

async function runViteBuild({
  vite,
  fixtureDir,
  outDir,
  approach,
  isSsrEntry = false,
  base = '/',
  manifest = true,
  useRenderBuiltUrl = false,
  extraChars = SENTINELS.extraB2,
  patchManifest = true,
  extraPlugins = [],
}) {
  fs.rmSync(outDir, { recursive: true, force: true });

  let report = null;
  const plugins = [...extraPlugins];

  if (approach === 'A') {
    plugins.push(
      createApproachAPlugin({
        extraChars,
        cacheDir: DEFAULT_WOFF2_CACHE_DIR,
        onReport: (r) => {
          report = r;
        },
      }),
    );
  } else if (approach === 'B') {
    plugins.push(
      createApproachBPlugin({
        fonts: approachBFonts(),
        extraChars,
        patchManifest,
        cacheDir: DEFAULT_WOFF2_CACHE_DIR,
        onReport: (r) => {
          report = r;
        },
      }),
    );
  }

  const config = {
    configFile: false,
    logLevel: 'silent',
    root: fixtureDir,
    base,
    resolve: {
      alias: makeAliases(fixtureDir, approach === 'B' ? 'B' : 'A'),
    },
    build: {
      outDir,
      emptyOutDir: true,
      manifest,
      minify: true,
      cssCodeSplit: true,
      assetsInlineLimit: 0,
      ...(isSsrEntry
        ? {
            rollupOptions: {
              input: path.join(fixtureDir, 'src/entry-app.ts'),
            },
          }
        : {}),
    },
    ...(useRenderBuiltUrl
      ? {
          experimental: {
            renderBuiltUrl: (filename) => `${CDN_PREFIX}${filename}`,
          },
        }
      : {}),
    plugins,
  };

  await vite.build(config);

  const files = listFilesRecursive(outDir);
  const fileHashes = {};
  for (const rel of files) {
    const buf = fs.readFileSync(path.join(outDir, rel));
    fileHashes[rel] = {
      bytes: buf.byteLength,
      sha256: sha256Hex(buf),
    };
  }

  const manifestPath = path.join(outDir, '.vite/manifest.json');
  const manifestObj = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : null;

  return { outDir, report, files, fileHashes, manifestObj };
}

function validateManifestIntegrity(distDir, manifestObj) {
  const brokenRefs = [];
  const entries = Object.entries(manifestObj || {});
  assert(manifestObj && entries.length > 0, `Missing or empty .vite/manifest.json in ${distDir}`);

  for (const [key, entry] of entries) {
    if (!entry.file || !fs.existsSync(path.join(distDir, entry.file))) {
      brokenRefs.push({ key, field: 'file', ref: entry.file });
    }
    for (const cssFile of entry.css || []) {
      if (!fs.existsSync(path.join(distDir, cssFile))) {
        brokenRefs.push({ key, field: 'css', ref: cssFile });
      }
    }
    for (const assetFile of entry.assets || []) {
      if (!fs.existsSync(path.join(distDir, assetFile))) {
        brokenRefs.push({ key, field: 'assets', ref: assetFile });
      }
    }
    for (const imp of entry.imports || []) {
      if (!manifestObj[imp]) {
        brokenRefs.push({ key, field: 'imports(missingKey)', ref: imp });
      } else if (!fs.existsSync(path.join(distDir, manifestObj[imp].file))) {
        brokenRefs.push({ key, field: 'imports(missingFile)', ref: manifestObj[imp].file });
      }
    }
    for (const dimp of entry.dynamicImports || []) {
      if (!manifestObj[dimp]) {
        brokenRefs.push({ key, field: 'dynamicImports(missingKey)', ref: dimp });
      } else if (!fs.existsSync(path.join(distDir, manifestObj[dimp].file))) {
        brokenRefs.push({ key, field: 'dynamicImports(missingFile)', ref: manifestObj[dimp].file });
      }
    }
  }

  const hasRawFonts = Object.values(manifestObj).some(
    (e) =>
      /\.(ttf|otf)$/i.test(e.file || '') ||
      (e.assets || []).some((a) => /\.(ttf|otf)$/i.test(a)),
  );

  return {
    pass: brokenRefs.length === 0 && !hasRawFonts,
    entryCount: entries.length,
    brokenRefs,
    hasRawFonts,
  };
}

function checkExtractionSentinels(report, { expectHtml = true, expectSsrTemplate = false } = {}) {
  const cpSet = new Set(report.extraction.codepoints);
  const subsetCovered = new Set(report.subsetInfos[0]?.coveredCodepointList || []);
  const checkStr = (s) => {
    const missingFromExtract = [];
    const missingFromCmap = [];
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (!cpSet.has(cp)) missingFromExtract.push(ch);
      if (!subsetCovered.has(cp)) missingFromCmap.push(ch);
    }
    return {
      presentInExtract: missingFromExtract.length === 0,
      presentInSubsetCmap: missingFromCmap.length === 0,
      missingFromExtract,
      missingFromCmap,
    };
  };

  const results = {
    htmlOnly: checkStr(SENTINELS.htmlOnly),
    mainJs: checkStr(SENTINELS.mainJs),
    lazyJs: checkStr(SENTINELS.lazyJs),
    cssContent: checkStr(SENTINELS.cssContent),
    extraB2Delta: checkStr(SENTINELS.extraB2Delta),
    deadCode: checkStr(SENTINELS.deadCode),
    comments: checkStr(SENTINELS.comments),
    ssrTemplateOnly: checkStr(SENTINELS.ssrTemplateOnly),
  };

  const deadCodeLeaked = Array.from(SENTINELS.deadCode).some((ch) =>
    cpSet.has(ch.codePointAt(0)),
  );
  const commentsLeaked = Array.from(SENTINELS.comments).some((ch) =>
    cpSet.has(ch.codePointAt(0)),
  );
  const ssrTemplateExtracted = Array.from(SENTINELS.ssrTemplateOnly).every((ch) =>
    cpSet.has(ch.codePointAt(0)),
  );

  const ok =
    (!expectHtml || results.htmlOnly.presentInSubsetCmap) &&
    results.mainJs.presentInSubsetCmap &&
    results.lazyJs.presentInSubsetCmap &&
    results.cssContent.presentInSubsetCmap &&
    !deadCodeLeaked &&
    !commentsLeaked &&
    (!expectSsrTemplate || ssrTemplateExtracted);

  return {
    pass: ok,
    deadCodeLeaked,
    commentsLeaked,
    ssrTemplateExtracted,
    details: results,
  };
}

function inspectCircularJsGraph(distDir, files) {
  const jsFiles = files.filter((f) => f.endsWith('.js') && f.startsWith('assets/'));
  const contents = new Map(
    jsFiles.map((f) => [f, fs.readFileSync(path.join(distDir, f), 'utf8')]),
  );

  const edges = {};
  const mutualPairs = [];

  for (const a of jsFiles) {
    const codeA = contents.get(a);
    edges[a] = [];
    for (const b of jsFiles) {
      if (a === b) continue;
      const baseB = path.posix.basename(b);
      if (codeA.includes(`./${baseB}`) || codeA.includes(`"${b}"`) || codeA.includes(`'${b}'`)) {
        edges[a].push(b);
      }
    }
  }

  for (let i = 0; i < jsFiles.length; i++) {
    for (let j = i + 1; j < jsFiles.length; j++) {
      const a = jsFiles[i];
      const b = jsFiles[j];
      if (edges[a].includes(b) && edges[b].includes(a)) {
        mutualPairs.push([a, b]);
      }
    }
  }

  return {
    jsFiles,
    edges,
    mutualPairs,
    hasMutualCycle: mutualPairs.length > 0,
  };
}

function extractCssUrls(cssText) {
  const urls = [];
  const re = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;
  let m;
  while ((m = re.exec(cssText)) !== null) {
    urls.push(m[2]);
  }
  return urls;
}

function extractHtmlAssetRefs(htmlText) {
  const refs = [];
  const re = /(?:href|src)\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(htmlText)) !== null) {
    const val = m[1];
    if (val.startsWith('data:')) continue;
    refs.push(val);
  }
  return refs;
}

function computeBlastRadius(b1, b2) {
  const allPaths = Array.from(new Set([...b1.files, ...b2.files])).sort();
  const changedAll = [];
  const removed = [];
  const added = [];
  const modifiedInPlace = [];

  for (const rel of allPaths) {
    const h1 = b1.fileHashes[rel]?.sha256 ?? null;
    const h2 = b2.fileHashes[rel]?.sha256 ?? null;
    if (h1 === h2) continue;
    changedAll.push(rel);
    if (h1 && !h2) removed.push(rel);
    else if (!h1 && h2) added.push(rel);
    else modifiedInPlace.push(rel);
  }

  const categorize = (rel) => {
    if (rel.endsWith('.woff2')) return 'woff2';
    if (rel.endsWith('.css')) return 'css';
    if (rel.endsWith('.js')) return 'js';
    if (rel.endsWith('.html')) return 'html';
    if (rel.endsWith('manifest.json')) return 'manifest';
    return 'other';
  };

  // Count distinct logical assets under assets/ that changed between B1 and B2
  const changedAssetsByType = { woff2: [], css: [], js: [], other: [] };
  const seenAddedByStem = new Set();
  for (const rel of added) {
    if (!rel.startsWith('assets/')) continue;
    const cat = categorize(rel);
    if (cat === 'woff2' || cat === 'css' || cat === 'js') {
      changedAssetsByType[cat].push(rel);
      seenAddedByStem.add(rel);
    } else {
      changedAssetsByType.other.push(rel);
    }
  }
  for (const rel of modifiedInPlace) {
    if (!rel.startsWith('assets/')) continue;
    const cat = categorize(rel);
    if (cat === 'woff2' || cat === 'css' || cat === 'js') {
      changedAssetsByType[cat].push(rel);
    } else {
      changedAssetsByType.other.push(rel);
    }
  }

  const existingCssChanged = changedAssetsByType.css.filter(
    (f) => !/^assets\/fonts-[a-f0-9]+\.css$/i.test(f),
  );
  const existingJsChanged = changedAssetsByType.js;

  return {
    b1FileCount: b1.files.length,
    b2FileCount: b2.files.length,
    changedTotalFiles: added.length + modifiedInPlace.length,
    removedFiles: removed,
    addedFiles: added,
    modifiedInPlaceFiles: modifiedInPlace,
    changedHashedAssetsCount:
      changedAssetsByType.woff2.length +
      changedAssetsByType.css.length +
      changedAssetsByType.js.length +
      changedAssetsByType.other.length,
    changedWoff2Count: changedAssetsByType.woff2.length,
    changedCssCount: changedAssetsByType.css.length,
    changedJsCount: changedAssetsByType.js.length,
    changedExistingCssCount: existingCssChanged.length,
    changedExistingJsCount: existingJsChanged.length,
    changedAssetsByType,
  };
}

function startStaticServer(distDir, mountPrefix = '/', syntheticHtml = null) {
  const normPrefix =
    mountPrefix === '/' ? '/' : mountPrefix.endsWith('/') ? mountPrefix : `${mountPrefix}/`;

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];

      if (syntheticHtml !== null && (reqPath === normPrefix || reqPath === `${normPrefix}index.html`)) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(syntheticHtml);
        return;
      }

      if (!reqPath.startsWith(normPrefix)) {
        res.statusCode = 404;
        res.end(`Not under mountPrefix ${normPrefix}: ${reqPath}`);
        return;
      }

      let rel = reqPath.slice(normPrefix.length);
      if (!rel || rel.endsWith('/')) rel += 'index.html';
      const target = path.join(distDir, rel);
      if (!target.startsWith(distDir) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.statusCode = 404;
        res.end(`Not Found: ${rel}`);
        return;
      }

      const ext = path.extname(target).toLowerCase();
      res.statusCode = 200;
      res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
      res.end(fs.readFileSync(target));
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

async function verifyInChrome({
  browser,
  distDir,
  mountPrefix = '/',
  query = '',
  cdnPrefix = null,
  syntheticHtml = null,
}) {
  const srv = await startStaticServer(distDir, mountPrefix, syntheticHtml);
  const context = await browser.newContext();
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const badResponses = [];
  const otsErrors = [];
  const requestFailed = [];
  const cdnRequests = [];

  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error') {
      consoleErrors.push(text);
    }
    if (OTS_ERROR_RE.test(text)) {
      otsErrors.push(text);
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      badResponses.push({ url: res.url(), status: res.status() });
    }
  });
  page.on('requestfailed', (req) => {
    requestFailed.push({ url: req.url(), reason: req.failure()?.errorText || 'unknown' });
  });

  if (cdnPrefix) {
    await page.route(`${cdnPrefix}**`, async (route) => {
      const url = route.request().url();
      const rel = url.slice(cdnPrefix.length).split('?')[0];
      cdnRequests.push(rel);
      const abs = path.join(distDir, rel);
      if (!abs.startsWith(distDir) || !fs.existsSync(abs)) {
        await route.fulfill({
          status: 404,
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: `CDN 404: ${rel}`,
        });
        return;
      }
      const ext = path.extname(abs).toLowerCase();
      await route.fulfill({
        status: 200,
        headers: {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Access-Control-Allow-Origin': '*',
        },
        body: fs.readFileSync(abs),
      });
    });
  }

  try {
    await page.goto(`${srv.url}${query}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__SPIKE7_READY__ === true, null, { timeout: 10000 });

    const probe = await page.evaluate(async () => {
      const mainLoaded = await document.fonts.load(
        '400 16px "SpikePretendard"',
        '안녕하세요가나다똠똡',
      );
      const lazyLoaded = await document.fonts.load(
        '400 16px "SpikePretendardLazy"',
        '지연패널로드완료',
      );
      await document.fonts.ready;

      const lazyPanel = document.getElementById('lazy-panel');
      const lazyStyle = lazyPanel ? getComputedStyle(lazyPanel) : null;
      const afterStyle = lazyPanel ? getComputedStyle(lazyPanel, '::after') : null;
      const mainHeading = document.getElementById('main-heading');
      const mainStyle = mainHeading ? getComputedStyle(mainHeading) : null;
      const extraEl = document.getElementById('extra-sample');

      return {
        circularCount: window.__SPIKE7_CIRCULAR_COUNT__ ?? null,
        mainBadge: window.__SPIKE7_BADGE__ ?? null,
        mainText: mainHeading?.textContent ?? null,
        mainFontFamily: mainStyle?.fontFamily ?? null,
        extraText: extraEl?.textContent ?? null,
        lazyMounted: Boolean(lazyPanel),
        lazyText: lazyPanel?.textContent ?? null,
        lazyRegistryLen: lazyPanel?.dataset?.registryLen ?? null,
        lazyBg: lazyStyle?.backgroundColor ?? null,
        lazyBorderTopColor: lazyStyle?.borderTopColor ?? null,
        lazyAfterContent: afterStyle?.content ?? null,
        mainLoadedCount: mainLoaded.length,
        mainLoadedStatuses: mainLoaded.map((f) => ({ family: f.family, status: f.status })),
        lazyLoadedCount: lazyLoaded.length,
        lazyLoadedStatuses: lazyLoaded.map((f) => ({ family: f.family, status: f.status })),
        allFonts: Array.from(document.fonts).map((f) => ({
          family: f.family,
          status: f.status,
        })),
      };
    });

    const fontsLoadedOk =
      probe.mainLoadedCount > 0 &&
      probe.mainLoadedStatuses.every((f) => f.status === 'loaded') &&
      probe.lazyLoadedCount > 0 &&
      probe.lazyLoadedStatuses.every((f) => f.status === 'loaded');

    const lazyCssOk =
      probe.lazyMounted &&
      probe.lazyBg === 'rgb(240, 249, 255)' &&
      probe.lazyBorderTopColor === 'rgb(14, 165, 233)';

    const circularOk = probe.circularCount === 2 && probe.lazyRegistryLen === '2';

    const pass =
      fontsLoadedOk &&
      lazyCssOk &&
      circularOk &&
      badResponses.length === 0 &&
      consoleErrors.length === 0 &&
      pageErrors.length === 0 &&
      otsErrors.length === 0 &&
      requestFailed.length === 0;

    return {
      pass,
      fontsLoadedOk,
      lazyCssOk,
      circularOk,
      probe,
      consoleErrors,
      pageErrors,
      badResponses,
      otsErrors,
      requestFailed,
      cdnRequestsCount: cdnRequests.length,
      cdnFontRequests: cdnRequests.filter((r) => r.endsWith('.woff2')),
      cdnCssRequests: cdnRequests.filter((r) => r.endsWith('.css')),
    };
  } finally {
    await context.close();
    await srv.close();
  }
}

function buildSimulatedSsrHtml(manifestObj, cdnPrefix) {
  const entry = Object.values(manifestObj).find((e) => e.isEntry);
  if (!entry) return null;

  const cssLinks = (entry.css || [])
    .map((c) => `    <link rel="stylesheet" crossorigin href="${cdnPrefix}${c}">`)
    .join('\n');

  return `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" href="data:," />
    <title>SSR Shell</title>
${cssLinks}
  </head>
  <body>
    <header id="ssr-only-banner">${SENTINELS.ssrTemplateOnly}</header>
    <div id="app"></div>
    <script type="module" crossorigin src="${cdnPrefix}${entry.file}"></script>
  </body>
</html>`;
}

async function main() {
  assertDisjointSentinels();
  fs.rmSync(OUT_ROOT, { recursive: true, force: true });
  fs.mkdirSync(OUT_ROOT, { recursive: true });

  console.log('=== Initializing font engine (building spike-1 skera WASM into tmp/pkg if needed) ===');
  const engineInfo = ensureSkeraWasm();
  console.log(`Font engine: ${engineInfo.engine} (wasm buildMs=${engineInfo.buildMs})`);
  if (engineInfo.buildError) {
    console.log(`WASM build note: ${engineInfo.buildError}`);
  }

  const vite7 = await loadVite('vite7');
  const vite8 = await loadVite('vite8');
  const vites = [vite7, vite8];
  const chromeVersion = await (async () => {
    const b = await chromium.launch({ executablePath: CHROME_EXECUTABLE, headless: true });
    const v = b.version();
    await b.close();
    return v;
  })();

  const browser = await chromium.launch({ executablePath: CHROME_EXECUTABLE, headless: true });
  const results = {
    meta: {
      timestamp: new Date().toISOString(),
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      chromeVersion,
      playwrightCore: readPackageVersion('playwright-core'),
      wawoff2: readPackageVersion('wawoff2'),
      fontEngine: engineInfo.engine,
      wasmBuildMs: engineInfo.buildMs,
      wasmBuildError: engineInfo.buildError,
      fontFixture: PRETENDARD_TTF,
      sentinels: SENTINELS,
      vites: vites.map((v) => ({
        alias: v.alias,
        version: v.version,
        bundler: v.bundler,
        bundlerVersion: v.bundlerVersion,
        cssMinifier: v.cssMinifier,
      })),
    },
    preSuiteManifestProbe: {},
    suite1ManifestIntegrity: {},
    suite2CacheBustAndBlastRadius: {},
    suite3ChromeCircularAndLazy: {},
    suite4RenderBuiltUrlAndSsr: {
      spaRenderBuiltUrl: {},
      ssrHtmlLess: {},
    },
    summary: {},
  };

  try {
    // ------------------------------------------------------------------
    // Pre-Suite: Manifest Hook-Order Probe (vite7 & vite8)
    // ------------------------------------------------------------------
    console.log('\n=== Pre-Suite: Manifest Hook-Order Probe ===');
    for (const vite of vites) {
      results.preSuiteManifestProbe[vite.alias] = {};
      for (const scenario of [
        { id: 'spa-root', fixture: SPA_FIXTURE, isSsrEntry: false, base: '/', rbu: false },
        { id: 'spa-subpath', fixture: SPA_FIXTURE, isSsrEntry: false, base: '/subpath/', rbu: false },
        { id: 'spa-renderBuiltUrl', fixture: SPA_FIXTURE, isSsrEntry: false, base: '/', rbu: true },
        { id: 'ssr-renderBuiltUrl', fixture: SSR_FIXTURE, isSsrEntry: true, base: '/', rbu: true },
      ]) {
        const events = [];
        const probePlugins = createManifestHookProbe((rec) => events.push(rec));
        const res = await runViteBuild({
          vite,
          fixtureDir: scenario.fixture,
          outDir: path.join(OUT_ROOT, `probe-${vite.alias}-${scenario.id}`),
          approach: 'NONE',
          isSsrEntry: scenario.isSsrEntry,
          base: scenario.base,
          manifest: true,
          useRenderBuiltUrl: scenario.rbu,
          extraPlugins: probePlugins,
        });
        const postDefault = events.find((e) => e.hook === 'post-default');
        const postOrderPost = events.find((e) => e.hook === 'post-order-post');
        const writeBundleEvt = events.find((e) => e.hook === 'writeBundle');

        // Inspect native manifest strings for CDN prefix / subpath prefix
        const manifestStr = JSON.stringify(res.manifestObj || {});
        const nativeManifestHasCdnPrefix = manifestStr.includes(CDN_PREFIX);
        const nativeManifestHasSubpath = manifestStr.includes('/subpath/');

        // Check native CSS urls inside dist
        const cssFiles = res.files.filter((f) => f.endsWith('.css'));
        const nativeCssUrls = cssFiles.flatMap((cf) =>
          extractCssUrls(fs.readFileSync(path.join(res.outDir, cf), 'utf8')).map((u) => ({
            cssFile: cf,
            url: u,
          })),
        );

        results.preSuiteManifestProbe[vite.alias][scenario.id] = {
          postDefaultHasIndexHtml: postDefault?.hasIndexHtml ?? false,
          postDefaultHasManifest: postDefault?.hasManifest ?? false,
          postOrderPostHasIndexHtml: postOrderPost?.hasIndexHtml ?? false,
          postOrderPostHasManifest: postOrderPost?.hasManifest ?? false,
          writeBundleDiskManifestExists: writeBundleEvt?.diskManifestExists ?? false,
          manifestEmissionRelation: postOrderPost?.hasManifest
            ? 'BEFORE_generateBundle_order_post'
            : 'AFTER_generateBundle_order_post',
          nativeManifestHasCdnPrefix,
          nativeManifestHasSubpath,
          nativeCssUrls,
          nativeManifestSample: res.manifestObj,
        };
        console.log(
          `  ${vite.alias} [${scenario.id}]: postDefault(html=${postDefault?.hasIndexHtml}, manifest=${postDefault?.hasManifest}) | postOrderPost(html=${postOrderPost?.hasIndexHtml}, manifest=${postOrderPost?.hasManifest}) -> ${results.preSuiteManifestProbe[vite.alias][scenario.id].manifestEmissionRelation}`,
        );
      }
    }

    // ------------------------------------------------------------------
    // Suite 1: build.manifest: true Integrity (SPA, base='/' & '/subpath/')
    // ------------------------------------------------------------------
    console.log('\n=== Suite 1: Manifest Integrity & Post-Treeshake Accuracy ===');
    for (const vite of vites) {
      results.suite1ManifestIntegrity[vite.alias] = {};
      for (const approach of ['A', 'B']) {
        results.suite1ManifestIntegrity[vite.alias][approach] = {};
        for (const base of ['/', '/subpath/']) {
          const baseKey = base === '/' ? 'root' : 'subpath';
          const buildRes = await runViteBuild({
            vite,
            fixtureDir: SPA_FIXTURE,
            outDir: path.join(OUT_ROOT, `s1-${vite.alias}-${approach}-${baseKey}`),
            approach,
            base,
            manifest: true,
            extraChars: SENTINELS.extraB2,
          });
          const integrity = validateManifestIntegrity(buildRes.outDir, buildRes.manifestObj);
          const extractionCheck = checkExtractionSentinels(buildRes.report, { expectHtml: true });
          const rawFontFilesOnDisk = buildRes.files.filter((f) => /\.(ttf|otf)$/i.test(f));
          const pass = integrity.pass && extractionCheck.pass && rawFontFilesOnDisk.length === 0;

          results.suite1ManifestIntegrity[vite.alias][approach][baseKey] = {
            pass,
            integrity,
            extractionCheck,
            rawFontFilesOnDisk,
            scannedFiles: buildRes.report.extraction.scannedFiles,
            totalCodepoints: buildRes.report.extraction.totalCodepoints,
            hangulCount: buildRes.report.extraction.hangulCount,
            manifestSyncStage:
              buildRes.report.manifestSyncStage ?? buildRes.report.manifestPatchStage,
            manifestPresentInPostGenerateBundle:
              buildRes.report.manifestPresentInPostGenerateBundle,
            rawManifestContainsFontsCss: buildRes.report.rawManifestContainsFontsCss ?? null,
            rawManifestContainsWoff2: buildRes.report.rawManifestContainsWoff2 ?? null,
            manifestPatched: buildRes.report.manifestPatched ?? null,
            woff2SubsetSummary: buildRes.report.subsetInfos.map((s) => ({
              file: s.newFileName ?? s.fileName,
              inputBytes: s.inputBytes,
              subsetTtfBytes: s.subsetTtfBytes,
              outputBytes: s.outputBytes,
              coveredCodepoints: s.coveredCodepoints,
              engine: s.engine,
              sha256: s.sha256,
            })),
            manifest: buildRes.manifestObj,
          };
          console.log(
            `  ${vite.alias} Approach ${approach} base=${base}: ${pass ? 'PASS' : 'FAIL'} (brokenRefs=${integrity.brokenRefs.length}, rawFonts=${rawFontFilesOnDisk.length}, deadLeaked=${extractionCheck.deadCodeLeaked}, commentLeaked=${extractionCheck.commentsLeaked}, stage=${results.suite1ManifestIntegrity[vite.alias][approach][baseKey].manifestSyncStage})`,
          );
        }
      }
    }

    // ------------------------------------------------------------------
    // Suite 2: Immutable Cache-Busting (B1 vs B2) + Blast Radius
    // ------------------------------------------------------------------
    console.log('\n=== Suite 2: Immutable Cache-Busting (B1 vs B2) & Blast Radius ===');
    for (const vite of vites) {
      results.suite2CacheBustAndBlastRadius[vite.alias] = {};
      for (const approach of ['A', 'B']) {
        const b1 = await runViteBuild({
          vite,
          fixtureDir: SPA_FIXTURE,
          outDir: path.join(OUT_ROOT, `s2-${vite.alias}-${approach}-B1`),
          approach,
          base: '/',
          manifest: true,
          extraChars: SENTINELS.extraB1,
        });
        const b2 = await runViteBuild({
          vite,
          fixtureDir: SPA_FIXTURE,
          outDir: path.join(OUT_ROOT, `s2-${vite.alias}-${approach}-B2`),
          approach,
          base: '/',
          manifest: true,
          extraChars: SENTINELS.extraB2,
        });

        const blast = computeBlastRadius(b1, b2);
        const w1 = b1.report.subsetInfos[0];
        const w2 = b2.report.subsetInfos[0];
        const w1File = w1.newFileName ?? w1.fileName;
        const w2File = w2.newFileName ?? w2.fileName;
        const woff2Changed = w1.sha256 !== w2.sha256 && w1File !== w2File;

        const c1Set = new Set(w1.coveredCodepointList);
        const c2Set = new Set(w2.coveredCodepointList);
        const deltaOk = Array.from(SENTINELS.extraB2Delta).every((ch) => {
          const cp = ch.codePointAt(0);
          return !c1Set.has(cp) && c2Set.has(cp);
        });

        const b2Html = fs.readFileSync(path.join(b2.outDir, 'index.html'), 'utf8');
        const b2ManifestStr = JSON.stringify(b2.manifestObj);
        const staleInB2 = blast.removedFiles.filter(
          (oldFile) =>
            b2.files.includes(oldFile) ||
            b2Html.includes(path.posix.basename(oldFile)) ||
            b2ManifestStr.includes(path.posix.basename(oldFile)),
        );

        const immutableReusedHashedAssets = blast.modifiedInPlaceFiles.filter((f) =>
          f.startsWith('assets/'),
        );

        const approachBZeroExistingMutation =
          approach !== 'B' ||
          (blast.changedExistingCssCount === 0 && blast.changedExistingJsCount === 0);

        const pass =
          woff2Changed &&
          deltaOk &&
          blast.changedCssCount > 0 &&
          staleInB2.length === 0 &&
          immutableReusedHashedAssets.length === 0 &&
          approachBZeroExistingMutation;

        results.suite2CacheBustAndBlastRadius[vite.alias][approach] = {
          pass,
          woff2Changed,
          deltaOk,
          b1Woff2: { file: w1File, sha256: w1.sha256, bytes: w1.outputBytes, covered: w1.coveredCodepoints },
          b2Woff2: { file: w2File, sha256: w2.sha256, bytes: w2.outputBytes, covered: w2.coveredCodepoints },
          staleInB2,
          immutableReusedHashedAssets,
          approachBZeroExistingMutation,
          blastRadius: blast,
        };
        console.log(
          `  ${vite.alias} Approach ${approach}: ${pass ? 'PASS' : 'FAIL'} | blast hashed=${blast.changedHashedAssetsCount} (woff2=${blast.changedWoff2Count}, css=${blast.changedCssCount}, js=${blast.changedJsCount}; existingCss=${blast.changedExistingCssCount}, existingJs=${blast.changedExistingJsCount}) | stale=${staleInB2.length} | reusedHashed=${immutableReusedHashedAssets.length}`,
        );
      }
    }

    // ------------------------------------------------------------------
    // Suite 3: Lazy Import + Mutual Circular JS Import in Real Chrome
    // ------------------------------------------------------------------
    console.log('\n=== Suite 3: Lazy Import + Mutual Circular JS Import (Chrome) ===');
    for (const vite of vites) {
      results.suite3ChromeCircularAndLazy[vite.alias] = {};
      for (const approach of ['A', 'B']) {
        results.suite3ChromeCircularAndLazy[vite.alias][approach] = {};
        for (const base of ['/', '/subpath/']) {
          const baseKey = base === '/' ? 'root' : 'subpath';
          const distDir = path.join(OUT_ROOT, `s1-${vite.alias}-${approach}-${baseKey}`);
          const files = listFilesRecursive(distDir);
          const graph = inspectCircularJsGraph(distDir, files);
          const chromeRes = await verifyInChrome({
            browser,
            distDir,
            mountPrefix: base,
            query: `?extra=${encodeURIComponent(SENTINELS.extraB2Delta)}`,
          });
          const s1Rec = results.suite1ManifestIntegrity[vite.alias][approach][baseKey];
          const approachACycleDetected =
            approach !== 'A'
              ? null
              : Boolean(
                  fs.existsSync(distDir) &&
                    graph.hasMutualCycle,
                );
          const pass = graph.hasMutualCycle && chromeRes.pass;

          results.suite3ChromeCircularAndLazy[vite.alias][approach][baseKey] = {
            pass,
            circularGraph: graph,
            approachACycleDetected,
            chrome: chromeRes,
            manifestStage: s1Rec.manifestSyncStage,
          };
          console.log(
            `  ${vite.alias} Approach ${approach} base=${base}: ${pass ? 'PASS' : 'FAIL'} | mutualCycle=${graph.hasMutualCycle} | fontsOk=${chromeRes.fontsLoadedOk} | lazyCss=${chromeRes.lazyCssOk} | circularRun=${chromeRes.circularOk} | 404=${chromeRes.badResponses.length} | consoleErr=${chromeRes.consoleErrors.length} | otsErr=${chromeRes.otsErrors.length}`,
          );
        }
      }
    }

    // ------------------------------------------------------------------
    // Suite 4A: SPA + experimental.renderBuiltUrl (CDN URL)
    // ------------------------------------------------------------------
    console.log('\n=== Suite 4A: SPA + experimental.renderBuiltUrl (CDN URL) ===');
    for (const vite of vites) {
      results.suite4RenderBuiltUrlAndSsr.spaRenderBuiltUrl[vite.alias] = {};
      for (const approach of ['A', 'B']) {
        const buildRes = await runViteBuild({
          vite,
          fixtureDir: SPA_FIXTURE,
          outDir: path.join(OUT_ROOT, `s4a-${vite.alias}-${approach}`),
          approach,
          base: '/',
          manifest: true,
          useRenderBuiltUrl: true,
          extraChars: SENTINELS.extraB2,
        });
        const integrity = validateManifestIntegrity(buildRes.outDir, buildRes.manifestObj);
        const cssFiles = buildRes.files.filter((f) => f.endsWith('.css'));
        const cssUrls = cssFiles.flatMap((cf) =>
          extractCssUrls(fs.readFileSync(path.join(buildRes.outDir, cf), 'utf8')).map((url) => ({
            cssFile: cf,
            url,
          })),
        );
        const allCssUrlsUseCdn =
          cssUrls.length > 0 && cssUrls.every((entry) => entry.url.startsWith(CDN_PREFIX));

        const htmlText = fs.readFileSync(path.join(buildRes.outDir, 'index.html'), 'utf8');
        const htmlRefs = extractHtmlAssetRefs(htmlText);
        const allHtmlRefsUseCdn =
          htmlRefs.length > 0 && htmlRefs.every((r) => r.startsWith(CDN_PREFIX));

        const manifestStr = JSON.stringify(buildRes.manifestObj);
        const manifestContainsCdnPrefix = manifestStr.includes(CDN_PREFIX);

        const chromeRes = await verifyInChrome({
          browser,
          distDir: buildRes.outDir,
          mountPrefix: '/',
          query: `?extra=${encodeURIComponent(SENTINELS.extraB2Delta)}`,
          cdnPrefix: CDN_PREFIX,
        });

        const pass =
          integrity.pass && allCssUrlsUseCdn && allHtmlRefsUseCdn && chromeRes.pass;

        results.suite4RenderBuiltUrlAndSsr.spaRenderBuiltUrl[vite.alias][approach] = {
          pass,
          integrity,
          allCssUrlsUseCdn,
          cssUrls,
          allHtmlRefsUseCdn,
          htmlRefs,
          manifestContainsCdnPrefix,
          chrome: chromeRes,
        };
        console.log(
          `  ${vite.alias} Approach ${approach}: ${pass ? 'PASS' : 'FAIL'} | cssCdn=${allCssUrlsUseCdn} | htmlCdn=${allHtmlRefsUseCdn} | manifestHasCdn=${manifestContainsCdnPrefix} | chrome=${chromeRes.pass} | cdnReqs=${chromeRes.cdnRequestsCount}`,
        );
      }
    }

    // ------------------------------------------------------------------
    // Suite 4B: HTML-less JS Entry (SSR/Backend) + renderBuiltUrl
    // ------------------------------------------------------------------
    console.log('\n=== Suite 4B: HTML-less JS Entry (SSR/Backend) + renderBuiltUrl ===');
    for (const vite of vites) {
      results.suite4RenderBuiltUrlAndSsr.ssrHtmlLess[vite.alias] = {};
      for (const variant of [
        { id: 'A-manifest', approach: 'A', manifest: true, patchManifest: true },
        { id: 'A-no-manifest', approach: 'A', manifest: false, patchManifest: false },
        { id: 'B-manifest-unpatched', approach: 'B', manifest: true, patchManifest: false },
        { id: 'B-manifest-patched', approach: 'B', manifest: true, patchManifest: true },
        { id: 'B-no-manifest', approach: 'B', manifest: false, patchManifest: false },
      ]) {
        const buildRes = await runViteBuild({
          vite,
          fixtureDir: SSR_FIXTURE,
          outDir: path.join(OUT_ROOT, `s4b-${vite.alias}-${variant.id}`),
          approach: variant.approach,
          isSsrEntry: true,
          base: '/',
          manifest: variant.manifest,
          patchManifest: variant.patchManifest,
          useRenderBuiltUrl: true,
          extraChars: SENTINELS.extraB2,
        });

        const hasIndexHtml = buildRes.files.includes('index.html');
        assert(!hasIndexHtml, `SSR fixture must NOT emit index.html (${variant.id})`);

        const graph = inspectCircularJsGraph(buildRes.outDir, buildRes.files);
        const cssFiles = buildRes.files.filter((f) => f.endsWith('.css'));
        const cssUrls = cssFiles.flatMap((cf) =>
          extractCssUrls(fs.readFileSync(path.join(buildRes.outDir, cf), 'utf8')).map((url) => ({
            cssFile: cf,
            url,
          })),
        );
        const allCssUrlsUseCdn =
          cssUrls.length > 0 && cssUrls.every((entry) => entry.url.startsWith(CDN_PREFIX));

        const extractionCheck = checkExtractionSentinels(buildRes.report, {
          expectHtml: false,
          expectSsrTemplate: false,
        });

        const manifestIntegrity = variant.manifest
          ? validateManifestIntegrity(buildRes.outDir, buildRes.manifestObj)
          : null;

        let fontsCssDiscoverableInManifest = null;
        if (variant.manifest && variant.approach === 'B') {
          const fc = buildRes.report.fontsCssFileName;
          fontsCssDiscoverableInManifest = Object.values(buildRes.manifestObj).some(
            (e) => (e.css || []).includes(fc),
          );
        }

        let chromeRes = null;
        if (variant.manifest) {
          const ssrHtml = buildSimulatedSsrHtml(buildRes.manifestObj, CDN_PREFIX);
          chromeRes = await verifyInChrome({
            browser,
            distDir: buildRes.outDir,
            mountPrefix: '/',
            query: `?extra=${encodeURIComponent(SENTINELS.extraB2Delta)}`,
            cdnPrefix: CDN_PREFIX,
            syntheticHtml: ssrHtml,
          });
        }

        results.suite4RenderBuiltUrlAndSsr.ssrHtmlLess[vite.alias][variant.id] = {
          approach: variant.approach,
          manifestEnabled: variant.manifest,
          patchManifest: variant.patchManifest,
          hasIndexHtml,
          circularGraph: graph,
          allCssUrlsUseCdn,
          cssUrls,
          extractionCheck,
          ssrTemplateOnlyExtracted: extractionCheck.ssrTemplateExtracted,
          manifestIntegrity,
          manifestSyncStage:
            buildRes.report.manifestSyncStage ?? buildRes.report.manifestPatchStage,
          rawManifestContainsFontsCss: buildRes.report.rawManifestContainsFontsCss ?? null,
          rawManifestContainsWoff2: buildRes.report.rawManifestContainsWoff2 ?? null,
          fontsCssDiscoverableInManifest,
          fontsCssFileName: buildRes.report.fontsCssFileName ?? null,
          emittedCssFiles: cssFiles,
          emittedWoff2Files: buildRes.files.filter((f) => f.endsWith('.woff2')),
          chrome: chromeRes,
        };

        console.log(
          `  ${vite.alias} [${variant.id}]: cssCdn=${allCssUrlsUseCdn} | cycle=${graph.hasMutualCycle} | manifestOk=${manifestIntegrity?.pass ?? 'n/a'} | discoverFontsCss=${fontsCssDiscoverableInManifest ?? 'n/a'} | ssrTextExtracted=${extractionCheck.ssrTemplateExtracted} | chrome=${chromeRes?.pass ?? 'n/a'}`,
        );
      }
    }

    // ------------------------------------------------------------------
    // Re-check Approach A cyclicGraphDetected directly on Suite 3 rebuild?
    // Already recorded via static mutual-cycle check; also verify Approach A report flags!
    // ------------------------------------------------------------------
    for (const vite of vites) {
      const aRec = await runViteBuild({
        vite,
        fixtureDir: SPA_FIXTURE,
        outDir: path.join(OUT_ROOT, `cycle-check-${vite.alias}-A`),
        approach: 'A',
        base: '/',
        manifest: true,
        extraChars: SENTINELS.extraB2,
      });
      results.suite3ChromeCircularAndLazy[vite.alias].A.root.approachACycleDetected =
        aRec.report.cyclicGraphDetected;
      results.suite3ChromeCircularAndLazy[vite.alias].A.root.approachASccs = aRec.report.sccs;
      results.suite3ChromeCircularAndLazy[vite.alias].A.root.approachARenameLog =
        aRec.report.renameLog;
    }

    // Compute headline pass counts
    const s1AllPass = vites.every((v) =>
      ['A', 'B'].every((a) =>
        ['root', 'subpath'].every((b) => results.suite1ManifestIntegrity[v.alias][a][b].pass),
      ),
    );
    const s2AllPass = vites.every((v) =>
      ['A', 'B'].every((a) => results.suite2CacheBustAndBlastRadius[v.alias][a].pass),
    );
    const s3AllPass = vites.every((v) =>
      ['A', 'B'].every((a) =>
        ['root', 'subpath'].every((b) => results.suite3ChromeCircularAndLazy[v.alias][a][b].pass),
      ),
    );
    const s4aAllPass = vites.every((v) =>
      ['A', 'B'].every((a) => results.suite4RenderBuiltUrlAndSsr.spaRenderBuiltUrl[v.alias][a].pass),
    );
    const s4bPatchedPass = vites.every((v) => {
      const aOk = results.suite4RenderBuiltUrlAndSsr.ssrHtmlLess[v.alias]['A-manifest'].chrome?.pass;
      const bPatchedOk =
        results.suite4RenderBuiltUrlAndSsr.ssrHtmlLess[v.alias]['B-manifest-patched'].chrome?.pass;
      return Boolean(aOk && bPatchedOk);
    });
    const s4bUnpatchedBPass = vites.every((v) =>
      Boolean(
        results.suite4RenderBuiltUrlAndSsr.ssrHtmlLess[v.alias]['B-manifest-unpatched'].chrome?.pass,
      ),
    );
    const ssrTemplateExtractedAny = vites.some((v) =>
      Object.values(results.suite4RenderBuiltUrlAndSsr.ssrHtmlLess[v.alias]).some(
        (r) => r.ssrTemplateOnlyExtracted,
      ),
    );

    results.summary = {
      suite1AllPass: s1AllPass,
      suite2AllPass: s2AllPass,
      suite3AllPass: s3AllPass,
      suite4aSpaRenderBuiltUrlAllPass: s4aAllPass,
      suite4bSsrManifestPatchedAllPass: s4bPatchedPass,
      suite4bSsrUnpatchedBAllPass: s4bUnpatchedBPass,
      ssrTemplateExtractedAny,
    };

    fs.writeFileSync(RESULTS_PATH, JSON.stringify(results, null, 2));
    console.log('\n=== SUMMARY ===');
    console.log(JSON.stringify(results.summary, null, 2));
    console.log(`Wrote ${RESULTS_PATH}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
