import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import wawoff2 from 'wawoff2';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(SPIKE_DIR, 'out');
const TMP_DIR = path.join(SPIKE_DIR, 'tmp');
const FONTS_DIR = '/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts';
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const SAMPLE_TEXT = '안녕하세요 가나다라마바사 0123456789 Hello World -> !== === fi fl AV To';
const OTS_ERROR_RE = /Failed to decode downloaded font|OTS|Sanitizer/i;

const CORPUS_FONTS = [
  {
    filename: 'Pretendard-Regular.ttf',
    category: 'TrueType static',
    isVariable: false,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic', 'tnum', 'kern'],
  },
  {
    filename: 'Pretendard-Regular.otf',
    category: 'OpenType CFF static',
    isVariable: false,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic'],
  },
  {
    filename: 'NotoSansCJKkr-Regular.otf',
    category: 'CID-keyed CFF OpenType (16 MB)',
    isVariable: false,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic'],
  },
  {
    filename: 'PretendardVariable.ttf',
    category: 'TrueType Variable',
    isVariable: true,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic', 'variable-wght'],
  },
  {
    filename: 'SourceHanSansKR-VF.otf',
    category: 'CFF2 Variable KR',
    isVariable: true,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic', 'variable-wght'],
  },
  {
    filename: 'FiraCode-Regular.ttf',
    category: 'TrueType static (liga/calt/tnum)',
    isVariable: false,
    renderText: '0123456789 Hello World -> !== ===',
    checks: ['basic', 'ligatures'],
  },
];

const STRESS_FONTS = [
  {
    filename: 'SourceHanSans-VF.otf',
    category: 'CFF2 Variable Pan-CJK (30.3 MiB)',
    isVariable: true,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic', 'variable-wght'],
  },
  {
    filename: 'SF-Pro.ttf',
    category: 'TrueType Variable (22.1 MiB)',
    isVariable: true,
    renderText: '0123456789 Hello World -> !== === fi fl AV To',
    checks: ['basic', 'variable-wght'],
  },
];

function uniqueCodepoints(text) {
  return Uint32Array.from([...new Set([...text].map((ch) => ch.codePointAt(0)))].sort((a, b) => a - b));
}

function parseSfntTables(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 12) return { magic: null, tables: [] };
  const magic = buf.subarray(0, 4).toString('hex');
  const numTables = buf.readUInt16BE(4);
  const tables = [];
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    if (off + 4 <= buf.length) {
      tables.push(buf.subarray(off, off + 4).toString('ascii'));
    }
  }
  return { magic, tables: tables.sort() };
}

function parseFeatureTags(bytes, tableTag) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 12) return [];
  const numTables = buf.readUInt16BE(4);
  let tbl = null;
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    if (buf.subarray(off, off + 4).toString('ascii') === tableTag) {
      const tOff = buf.readUInt32BE(off + 8);
      const tLen = buf.readUInt32BE(off + 12);
      tbl = buf.subarray(tOff, tOff + tLen);
      break;
    }
  }
  if (!tbl || tbl.length < 8) return [];
  const featOff = tbl.readUInt16BE(6);
  if (featOff + 2 > tbl.length) return [];
  const count = tbl.readUInt16BE(featOff);
  const set = new Set();
  for (let i = 0; i < count; i++) {
    const fOff = featOff + 2 + i * 6;
    if (fOff + 4 <= tbl.length) {
      set.add(tbl.subarray(fOff, fOff + 4).toString('ascii'));
    }
  }
  return [...set].sort();
}

function pctReduction(orig, next) {
  return Number((((orig - next) / orig) * 100).toFixed(2));
}

function startStaticServer(outDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (urlPath === '/blank.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>OTS Verify</title></head><body></body></html>');
        return;
      }
      if (urlPath.startsWith('/fonts/')) {
        const name = path.basename(urlPath);
        const filePath = path.join(outDir, name);
        try {
          const data = readFileSync(filePath);
          res.writeHead(200, {
            'Content-Type': 'font/woff2',
            'Cache-Control': 'no-store',
            'Content-Length': data.length,
          });
          res.end(data);
        } catch {
          res.writeHead(404);
          res.end('Not Found');
        }
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function diffPngBuffers(page, pngA, pngB) {
  return page.evaluate(
    async ({ b64A, b64B }) => {
      async function decode(b64) {
        const res = await fetch(`data:image/png;base64,${b64}`);
        const blob = await res.blob();
        const bmp = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bmp, 0, 0);
        const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
        bmp.close();
        return { width: canvas.width, height: canvas.height, data };
      }
      const a = await decode(b64A);
      const b = await decode(b64B);
      if (a.width !== b.width || a.height !== b.height) {
        return { width: a.width, height: a.height, sizeMismatch: true, diffPixels: a.width * a.height, diffRatio: 1 };
      }
      let diffPixels = 0;
      let inkA = 0;
      let inkB = 0;
      const total = a.width * a.height;
      for (let i = 0; i < a.data.length; i += 4) {
        const aDark = a.data[i] < 245 || a.data[i + 1] < 245 || a.data[i + 2] < 245;
        const bDark = b.data[i] < 245 || b.data[i + 1] < 245 || b.data[i + 2] < 245;
        if (aDark) inkA += 1;
        if (bDark) inkB += 1;
        if (
          Math.abs(a.data[i] - b.data[i]) > 2 ||
          Math.abs(a.data[i + 1] - b.data[i + 1]) > 2 ||
          Math.abs(a.data[i + 2] - b.data[i + 2]) > 2 ||
          Math.abs(a.data[i + 3] - b.data[i + 3]) > 2
        ) {
          diffPixels += 1;
        }
      }
      return {
        width: a.width,
        height: a.height,
        totalPixels: total,
        inkA,
        inkB,
        diffPixels,
        diffRatio: Number((diffPixels / total).toFixed(6)),
      };
    },
    { b64A: pngA.toString('base64'), b64B: pngB.toString('base64') },
  );
}

async function verifyFontInChrome(browser, baseUrl, fontSpec, woff2Filename) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Log.enable');

  const consoleMessages = [];
  const pageErrors = [];
  const cdpLogs = [];

  page.on('console', (msg) => {
    consoleMessages.push({ type: msg.type(), text: msg.text() });
  });
  page.on('pageerror', (err) => {
    pageErrors.push(String(err));
  });
  cdp.on('Log.entryAdded', (ev) => {
    cdpLogs.push({
      source: ev.entry.source,
      level: ev.entry.level,
      text: ev.entry.text,
      url: ev.entry.url || null,
    });
  });

  try {
    await page.goto(`${baseUrl}/blank.html`, { waitUntil: 'load' });
    const fontUrl = `${baseUrl}/fonts/${woff2Filename}`;
    const weightDescriptor = fontSpec.isVariable ? 'font-weight: 100 900;' : 'font-weight: 400;';

    await page.addStyleTag({
      content: `
        @font-face {
          font-family: "TestFont";
          src: url("${fontUrl}") format("woff2");
          ${weightDescriptor}
          font-style: normal;
          font-display: block;
        }
        * {
          box-sizing: border-box;
          font-synthesis: none;
        }
        body {
          margin: 16px;
          background: #ffffff;
          color: #000000;
        }
      `,
    });

    const loadDescriptor = fontSpec.isVariable ? '400 48px "TestFont"' : '48px "TestFont"';
    const loadInfo = await page.evaluate(
      async ({ descriptor, text, isVariable }) => {
        const faces = await document.fonts.load(descriptor, text);
        const allFaces = [...document.fonts].map((f) => ({
          family: f.family,
          weight: f.weight,
          style: f.style,
          status: f.status,
        }));
        let varFaces = [];
        if (isVariable) {
          const w200 = await document.fonts.load('200 48px "TestFont"', text);
          const w800 = await document.fonts.load('800 48px "TestFont"', text);
          varFaces = [...w200, ...w800].map((f) => ({
            family: f.family,
            weight: f.weight,
            status: f.status,
          }));
        }
        await document.fonts.ready;
        return {
          loadedCount: faces.length,
          allLoaded: faces.length > 0 && faces.every((f) => f.status === 'loaded'),
          statuses: faces.map((f) => f.status),
          allFaces,
          varFaces,
        };
      },
      { descriptor: loadDescriptor, text: fontSpec.renderText, isVariable: fontSpec.isVariable },
    );

    // Basic glyph rendering + fallback comparison on Canvas 2D
    const basicRender = await page.evaluate((text) => {
      function render(fontSpec) {
        const c = document.createElement('canvas');
        c.width = 1300;
        c.height = 140;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.fillStyle = '#000000';
        ctx.font = fontSpec;
        ctx.textBaseline = 'middle';
        const metrics = ctx.measureText(text);
        ctx.fillText(text, 20, 70);
        const img = ctx.getImageData(0, 0, c.width, c.height).data;
        let inkPixels = 0;
        for (let i = 0; i < img.length; i += 4) {
          if (img[i] < 245 || img[i + 1] < 245 || img[i + 2] < 245) inkPixels += 1;
        }
        return { img, inkPixels, width: Number(metrics.width.toFixed(2)), total: c.width * c.height };
      }

      const test = render('48px "TestFont", serif');
      const fallback = render('48px serif');
      let diffPixels = 0;
      for (let i = 0; i < test.img.length; i += 4) {
        if (
          Math.abs(test.img[i] - fallback.img[i]) > 2 ||
          Math.abs(test.img[i + 1] - fallback.img[i + 1]) > 2 ||
          Math.abs(test.img[i + 2] - fallback.img[i + 2]) > 2
        ) {
          diffPixels += 1;
        }
      }
      return {
        text,
        inkPixels: test.inkPixels,
        fallbackInkPixels: fallback.inkPixels,
        diffPixels,
        diffRatio: Number((diffPixels / test.total).toFixed(6)),
        measuredWidth: test.width,
        fallbackWidth: fallback.width,
        passed: test.inkPixels > 0 && diffPixels > 0,
      };
    }, fontSpec.renderText);

    const featureChecks = {};

    // Variable font wght axis check (200 vs 800)
    if (fontSpec.checks.includes('variable-wght')) {
      const sampleVarText = fontSpec.filename === 'SF-Pro.ttf' ? 'Hello World 0123' : '안녕하세요 Hello 0123';
      const canvasCheck = await page.evaluate((text) => {
        function renderWeight(weight) {
          const c = document.createElement('canvas');
          c.width = 1000;
          c.height = 160;
          const ctx = c.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = '#000000';
          ctx.font = `${weight} 64px "TestFont"`;
          ctx.textBaseline = 'middle';
          const m = ctx.measureText(text);
          ctx.fillText(text, 20, 80);
          const data = ctx.getImageData(0, 0, c.width, c.height).data;
          let inkPixels = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) inkPixels += 1;
          }
          return { data, inkPixels, width: Number(m.width.toFixed(2)), total: c.width * c.height };
        }
        const r200 = renderWeight(200);
        const r800 = renderWeight(800);
        let diffPixels = 0;
        for (let i = 0; i < r200.data.length; i += 4) {
          if (
            Math.abs(r200.data[i] - r800.data[i]) > 2 ||
            Math.abs(r200.data[i + 1] - r800.data[i + 1]) > 2 ||
            Math.abs(r200.data[i + 2] - r800.data[i + 2]) > 2
          ) {
            diffPixels += 1;
          }
        }
        return {
          text,
          inkPixels200: r200.inkPixels,
          inkPixels800: r800.inkPixels,
          inkRatio800To200: r200.inkPixels > 0 ? Number((r800.inkPixels / r200.inkPixels).toFixed(3)) : null,
          width200: r200.width,
          width800: r800.width,
          diffPixels,
          diffRatio: Number((diffPixels / r200.total).toFixed(6)),
          passed: diffPixels > 0 && r800.inkPixels > r200.inkPixels,
        };
      }, sampleVarText);

      // Also confirm via DOM screenshots with font-synthesis: none
      await page.setContent(`
        <style>
          @font-face {
            font-family: "TestFont";
            src: url("${fontUrl}") format("woff2");
            font-weight: 100 900;
            font-style: normal;
            font-display: block;
          }
          .sample {
            font-family: "TestFont";
            font-size: 64px;
            line-height: 1.4;
            width: 900px;
            height: 110px;
            padding: 10px 20px;
            background: #fff;
            color: #000;
            font-synthesis: none;
            white-space: nowrap;
          }
        </style>
        <div id="w200" class="sample" style="font-weight: 200">${sampleVarText}</div>
        <div id="w800" class="sample" style="font-weight: 800">${sampleVarText}</div>
      `);
      await page.evaluate(() => document.fonts.ready);
      const png200 = await page.locator('#w200').screenshot();
      const png800 = await page.locator('#w800').screenshot();
      const domDiff = await diffPngBuffers(page, png200, png800);

      featureChecks.variableWght = {
        ...canvasCheck,
        domScreenshotDiff: domDiff,
        passed: canvasCheck.passed && domDiff.diffPixels > 0 && domDiff.inkB > domDiff.inkA,
      };
    }

    // FiraCode GSUB ligatures check (liga/calt on vs off)
    if (fontSpec.checks.includes('ligatures')) {
      await page.setContent(`
        <style>
          @font-face {
            font-family: "TestFont";
            src: url("${fontUrl}") format("woff2");
            font-weight: 400;
            font-style: normal;
            font-display: block;
          }
          .lig {
            font-family: "TestFont";
            font-size: 64px;
            line-height: 1.4;
            width: 650px;
            height: 110px;
            padding: 10px 20px;
            background: #fff;
            color: #000;
            font-synthesis: none;
            white-space: nowrap;
          }
        </style>
        <div id="lig-on" class="lig" style='font-feature-settings: "liga" 1, "calt" 1;'>-&gt; !== ===</div>
        <div id="lig-off" class="lig" style='font-feature-settings: "liga" 0, "calt" 0;'>-&gt; !== ===</div>
      `);
      await page.evaluate(() => document.fonts.ready);
      const pngOn = await page.locator('#lig-on').screenshot();
      const pngOff = await page.locator('#lig-off').screenshot();
      const diff = await diffPngBuffers(page, pngOn, pngOff);
      featureChecks.ligatures = {
        text: '-> !== ===',
        ...diff,
        passed: diff.diffPixels > 0,
      };
    }

    // Pretendard tnum & kern checks
    if (fontSpec.checks.includes('tnum') || fontSpec.checks.includes('kern')) {
      await page.setContent(`
        <style>
          @font-face {
            font-family: "TestFont";
            src: url("${fontUrl}") format("woff2");
            font-weight: 400;
            font-style: normal;
            font-display: block;
          }
          .row {
            margin-bottom: 12px;
            background: #fff;
          }
          .m {
            display: inline-block;
            font-family: "TestFont";
            font-size: 64px;
            line-height: 1.2;
            color: #000;
            background: #fff;
            font-synthesis: none;
            white-space: pre;
          }
          .box {
            display: block;
            width: 360px;
            height: 90px;
            padding: 6px 12px;
            font-family: "TestFont";
            font-size: 64px;
            line-height: 1.2;
            color: #000;
            background: #fff;
            font-synthesis: none;
            white-space: pre;
          }
        </style>
        <div class="row"><span id="t1-on" class="m" style='font-feature-settings: "tnum" 1;'>11111</span></div>
        <div class="row"><span id="t8-on" class="m" style='font-feature-settings: "tnum" 1;'>88888</span></div>
        <div class="row"><span id="t1-off" class="m" style='font-feature-settings: "tnum" 0;'>11111</span></div>
        <div class="row"><span id="t8-off" class="m" style='font-feature-settings: "tnum" 0;'>88888</span></div>
        <div id="t1-box-on" class="box" style='font-feature-settings: "tnum" 1;'>11111</div>
        <div id="t1-box-off" class="box" style='font-feature-settings: "tnum" 0;'>11111</div>
        <div class="row"><span id="k-on" class="m" style='font-kerning: normal; font-feature-settings: "kern" 1;'>AV To</span></div>
        <div class="row"><span id="k-off" class="m" style='font-kerning: none; font-feature-settings: "kern" 0;'>AV To</span></div>
        <div id="k-box-on" class="box" style='font-kerning: normal; font-feature-settings: "kern" 1;'>AV To</div>
        <div id="k-box-off" class="box" style='font-kerning: none; font-feature-settings: "kern" 0;'>AV To</div>
      `);
      await page.evaluate(() => document.fonts.ready);

      const widths = await page.evaluate(() => {
        const w = (id) => Number(document.getElementById(id).getBoundingClientRect().width.toFixed(3));
        return {
          w11111_tnum1: w('t1-on'),
          w88888_tnum1: w('t8-on'),
          w11111_tnum0: w('t1-off'),
          w88888_tnum0: w('t8-off'),
          widthKernOn: w('k-on'),
          widthKernOff: w('k-off'),
        };
      });

      const tnumDiff = await diffPngBuffers(
        page,
        await page.locator('#t1-box-on').screenshot(),
        await page.locator('#t1-box-off').screenshot(),
      );
      const kernDiff = await diffPngBuffers(
        page,
        await page.locator('#k-box-on').screenshot(),
        await page.locator('#k-box-off').screenshot(),
      );

      if (fontSpec.checks.includes('tnum')) {
        const onDelta = Number(Math.abs(widths.w11111_tnum1 - widths.w88888_tnum1).toFixed(3));
        const offDelta = Number(Math.abs(widths.w11111_tnum0 - widths.w88888_tnum0).toFixed(3));
        featureChecks.tnum = {
          w11111_tnum1: widths.w11111_tnum1,
          w88888_tnum1: widths.w88888_tnum1,
          onDeltaPx: onDelta,
          w11111_tnum0: widths.w11111_tnum0,
          w88888_tnum0: widths.w88888_tnum0,
          offDeltaPx: offDelta,
          screenshotDiff11111: tnumDiff,
          passed: onDelta < 0.5 && offDelta > 1.0 && tnumDiff.diffPixels > 0,
        };
      }

      if (fontSpec.checks.includes('kern')) {
        const deltaPx = Number((widths.widthKernOn - widths.widthKernOff).toFixed(3));
        featureChecks.kern = {
          text: 'AV To',
          widthKernOn: widths.widthKernOn,
          widthKernOff: widths.widthKernOff,
          deltaPx,
          screenshotDiff: kernDiff,
          passed: widths.widthKernOn < widths.widthKernOff && kernDiff.diffPixels > 0,
        };
      }
    }

    // Wait briefly for any late CDP Log.entryAdded messages
    await page.waitForTimeout(100);

    const otsConsoleMatches = consoleMessages.filter((m) => OTS_ERROR_RE.test(m.text));
    const otsCdpMatches = cdpLogs.filter((l) => OTS_ERROR_RE.test(l.text));
    const consoleErrors = consoleMessages.filter((m) => m.type === 'error');
    const cdpErrors = cdpLogs.filter((l) => l.level === 'error');

    const otsPassed =
      loadInfo.allLoaded &&
      otsConsoleMatches.length === 0 &&
      otsCdpMatches.length === 0 &&
      pageErrors.length === 0 &&
      consoleErrors.length === 0 &&
      cdpErrors.length === 0;

    return {
      font: fontSpec.filename,
      woff2Filename,
      loadInfo,
      otsPassed,
      otsIssues: [...otsConsoleMatches.map((m) => m.text), ...otsCdpMatches.map((l) => l.text)],
      consoleMessages,
      cdpLogs,
      pageErrors,
      basicRender,
      featureChecks,
    };
  } finally {
    await context.close();
  }
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const require = createRequire(import.meta.url);
  const wasm = require(path.join(SPIKE_DIR, 'crate', 'pkg', 'skera_wasm_spike.js'));
  const wasmSizes = JSON.parse(readFileSync(path.join(TMP_DIR, 'wasm-sizes.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(path.join(FONTS_DIR, 'manifest.json'), 'utf8'));
  const codepoints = uniqueCodepoints(SAMPLE_TEXT);

  console.log(`Sample text (${codepoints.length} unique codepoints): ${SAMPLE_TEXT}`);

  // === Part A: 6-Font Corpus Subsetting + WOFF2 Encoding ===
  console.log('\n=== Part A: Corpus Subsetting & WOFF2 Encoding ===');
  const corpusResults = [];

  for (const spec of CORPUS_FONTS) {
    const fontPath = path.join(FONTS_DIR, spec.filename);
    const fontBytes = new Uint8Array(readFileSync(fontPath));
    const stem = path.basename(spec.filename, path.extname(spec.filename));
    const woff2Filename = `${stem}.subset.woff2`;

    // Default explicit web-font feature list
    const tSub0 = performance.now();
    const subsetSfnt = wasm.subset(fontBytes, codepoints);
    const subsetMs = Number((performance.now() - tSub0).toFixed(2));

    const sfntInfo = parseSfntTables(subsetSfnt);
    const subsetGsubFeatures = parseFeatureTags(subsetSfnt, 'GSUB');
    const subsetGposFeatures = parseFeatureTags(subsetSfnt, 'GPOS');

    const tEnc0 = performance.now();
    const woff2Bytes = Buffer.from(await wawoff2.compress(subsetSfnt));
    const woff2EncodeMs = Number((performance.now() - tEnc0).toFixed(2));
    const woff2Magic = woff2Bytes.subarray(0, 4).toString('ascii');
    if (woff2Magic !== 'wOF2') {
      throw new Error(`Invalid wOFF2 magic for ${spec.filename}: ${woff2Magic}`);
    }
    writeFileSync(path.join(OUT_DIR, woff2Filename), woff2Bytes);

    // Comparison: IntSet::all() for layout_features
    const tAll0 = performance.now();
    const allFeatSfnt = wasm.subset_with_all_features(fontBytes, codepoints);
    const allFeatSubsetMs = Number((performance.now() - tAll0).toFixed(2));
    const allFeatGsub = parseFeatureTags(allFeatSfnt, 'GSUB');
    const allFeatGpos = parseFeatureTags(allFeatSfnt, 'GPOS');
    const tAllEnc0 = performance.now();
    const allFeatWoff2 = Buffer.from(await wawoff2.compress(allFeatSfnt));
    const allFeatWoff2EncodeMs = Number((performance.now() - tAllEnc0).toFixed(2));

    const entry = {
      filename: spec.filename,
      category: spec.category,
      isVariable: spec.isVariable,
      originalBytes: fontBytes.byteLength,
      subsetSfntBytes: subsetSfnt.byteLength,
      subsetWoff2Bytes: woff2Bytes.byteLength,
      woff2Filename,
      woff2Magic,
      sfntReductionPct: pctReduction(fontBytes.byteLength, subsetSfnt.byteLength),
      woff2ReductionPct: pctReduction(fontBytes.byteLength, woff2Bytes.byteLength),
      subsetMs,
      woff2EncodeMs,
      sfntMagic: sfntInfo.magic,
      tables: sfntInfo.tables,
      gsubFeatures: subsetGsubFeatures,
      gposFeatures: subsetGposFeatures,
      allFeaturesComparison: {
        subsetSfntBytes: allFeatSfnt.byteLength,
        subsetWoff2Bytes: allFeatWoff2.byteLength,
        sfntDeltaBytes: allFeatSfnt.byteLength - subsetSfnt.byteLength,
        woff2DeltaBytes: allFeatWoff2.byteLength - woff2Bytes.byteLength,
        subsetMs: allFeatSubsetMs,
        woff2EncodeMs: allFeatWoff2EncodeMs,
        gsubFeatures: allFeatGsub,
        gposFeatures: allFeatGpos,
      },
    };

    corpusResults.push(entry);
    console.log(
      `  ${spec.filename}: ${(entry.originalBytes / 1024).toFixed(1)} KiB -> SFNT ${(entry.subsetSfntBytes / 1024).toFixed(1)} KiB (${entry.sfntReductionPct}%), WOFF2 ${(entry.subsetWoff2Bytes / 1024).toFixed(1)} KiB (${entry.woff2ReductionPct}%) [all-feat WOFF2 delta: +${entry.allFeaturesComparison.woff2DeltaBytes} B] (${subsetMs}ms + ${woff2EncodeMs}ms)`,
    );
  }

  // === Part C: 20MB+ Memory Stress Test (isolated worker processes) ===
  console.log('\n=== Part C: 20MB+ Memory Stress Test (15 iterations each, isolated Node process) ===');
  const stressResults = [];
  for (const spec of STRESS_FONTS) {
    console.log(`  running stress-worker.mjs for ${spec.filename}...`);
    const out = execFileSync(
      process.execPath,
      ['--expose-gc', path.join(__dirname, 'stress-worker.mjs'), spec.filename],
      { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 },
    );
    const parsed = JSON.parse(out);
    stressResults.push(parsed);
    console.log(
      `  ${spec.filename}: ${parsed.iterationsCompleted}/${parsed.iterationsRequested} ok, errors=${parsed.errors}, wasmMem iter1=${(parsed.iterations[0].wasmMemoryBytes / 1048576).toFixed(1)}MiB peak=${(parsed.peak.wasmMemoryBytes / 1048576).toFixed(1)}MiB post=${(parsed.postLoop.wasmMemoryBytes / 1048576).toFixed(1)}MiB plateauIter=${parsed.plateauIteration}, rssPeak=${(parsed.peak.rssBytes / 1048576).toFixed(1)}MiB, iter1=${parsed.timings.iter1Ms}ms median=${parsed.timings.medianMs}ms`,
    );
  }

  // === Part B: Real Chrome OTS & Rendering Verification ===
  console.log('\n=== Part B: Real Chrome OTS & Rendering Verification ===');
  const { server, baseUrl } = await startStaticServer(OUT_DIR);
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox'],
  });

  const chromeVersion = browser.version();
  const corpusOtsResults = [];
  const stressOtsResults = [];

  try {
    for (const spec of CORPUS_FONTS) {
      const stem = path.basename(spec.filename, path.extname(spec.filename));
      const res = await verifyFontInChrome(browser, baseUrl, spec, `${stem}.subset.woff2`);
      corpusOtsResults.push(res);
      const fcSummary = Object.entries(res.featureChecks)
        .map(([k, v]) => `${k}=${v.passed ? 'PASS' : 'FAIL'}`)
        .join(', ');
      console.log(
        `  [CORPUS] ${spec.filename}: OTS=${res.otsPassed ? 'PASS' : 'FAIL'} render=${res.basicRender.passed ? 'PASS' : 'FAIL'} (ink=${res.basicRender.inkPixels}, diff=${res.basicRender.diffPixels})${fcSummary ? ` [${fcSummary}]` : ''}${res.otsIssues.length ? ` issues=${JSON.stringify(res.otsIssues)}` : ''}`,
      );
    }

    for (const spec of STRESS_FONTS) {
      const stem = path.basename(spec.filename, path.extname(spec.filename));
      const res = await verifyFontInChrome(browser, baseUrl, spec, `${stem}.subset.woff2`);
      stressOtsResults.push(res);
      const fcSummary = Object.entries(res.featureChecks)
        .map(([k, v]) => `${k}=${v.passed ? 'PASS' : 'FAIL'}`)
        .join(', ');
      console.log(
        `  [STRESS BONUS] ${spec.filename}: OTS=${res.otsPassed ? 'PASS' : 'FAIL'} render=${res.basicRender.passed ? 'PASS' : 'FAIL'} (ink=${res.basicRender.inkPixels}, diff=${res.basicRender.diffPixels})${fcSummary ? ` [${fcSummary}]` : ''}`,
      );
    }
  } finally {
    await browser.close();
    server.close();
  }

  // Merge corpus + OTS results cleanly
  const corpus = corpusResults.map((c, idx) => ({
    ...c,
    chrome: corpusOtsResults[idx],
  }));

  const pkgJson = JSON.parse(readFileSync(path.join(SPIKE_DIR, 'package.json'), 'utf8'));
  const wawoff2Pkg = JSON.parse(readFileSync(path.join(SPIKE_DIR, 'node_modules/wawoff2/package.json'), 'utf8'));
  const pwPkg = JSON.parse(readFileSync(path.join(SPIKE_DIR, 'node_modules/playwright-core/package.json'), 'utf8'));
  const pnpmVersion = execFileSync('pnpm', ['--version'], { encoding: 'utf8' }).trim();
  const bunVersion = (() => {
    try {
      return execFileSync('bun', ['--version'], { encoding: 'utf8' }).trim();
    } catch {
      return null;
    }
  })();

  const corpusOtsPassed = corpusOtsResults.filter((r) => r.otsPassed).length;
  const corpusRenderPassed = corpusOtsResults.filter((r) => r.basicRender.passed).length;
  const featureChecksAll = corpusOtsResults.flatMap((r) =>
    Object.entries(r.featureChecks).map(([name, val]) => ({ font: r.font, check: name, passed: val.passed })),
  );
  const featureChecksPassed = featureChecksAll.filter((c) => c.passed).length;
  const stressAllOk = stressResults.every((s) => s.errors === 0 && s.iterationsCompleted === 15 && s.stabilized);
  const stressOtsPassed = stressOtsResults.filter((r) => r.otsPassed).length;
  const stressRenderPassed = stressOtsResults.filter((r) => r.basicRender.passed).length;

  const overallGo =
    corpusOtsPassed === CORPUS_FONTS.length &&
    corpusRenderPassed === CORPUS_FONTS.length &&
    featureChecksPassed === featureChecksAll.length &&
    stressAllOk &&
    stressOtsPassed === STRESS_FONTS.length &&
    stressRenderPassed === STRESS_FONTS.length;

  const results = {
    spike: 'spike-1-wasm-ots',
    generatedAt: new Date().toISOString(),
    verdict: overallGo ? 'GO' : 'NO-GO',
    summary: {
      corpusOtsPassed: `${corpusOtsPassed}/${CORPUS_FONTS.length}`,
      corpusRenderPassed: `${corpusRenderPassed}/${CORPUS_FONTS.length}`,
      featureChecksPassed: `${featureChecksPassed}/${featureChecksAll.length}`,
      featureChecks: featureChecksAll,
      stressStabilized: stressAllOk,
      stressBonusOtsPassed: `${stressOtsPassed}/${STRESS_FONTS.length}`,
      stressBonusRenderPassed: `${stressRenderPassed}/${STRESS_FONTS.length}`,
      wasmFinalRawBytes: wasmSizes.stages.sizeOptPostWasmOpt.rawBytes,
      wasmFinalGzipBytes: wasmSizes.stages.sizeOptPostWasmOpt.gzipBytes,
      wasmFinalBrotliBytes: wasmSizes.stages.sizeOptPostWasmOpt.brotliBytes,
    },
    environment: {
      os: `${process.platform} ${process.arch}`,
      node: process.version,
      pnpm: pnpmVersion,
      bun: bunVersion,
      chrome: chromeVersion,
      chromeExecutable: CHROME_PATH,
      ...wasmSizes.toolchain,
      npmPackages: {
        wawoff2: wawoff2Pkg.version,
        playwrightCore: pwPkg.version,
        declaredDeps: pkgJson.dependencies,
      },
      fontCorpusDir: FONTS_DIR,
      fontCorpusGeneratedAt: manifest.generatedAt,
    },
    skeraConfig: {
      flags: 'SubsetFlags::SUBSET_FLAGS_DEFAULT (0x0000)',
      dropTables: 'skera::DEFAULT_DROP_TABLES (morx, mort, kerx, kern, JSTF, DSIG, EBDT, EBLC, EBSC, SVG , PCLT, LTSH, Feat, Glat, Gloc, Silf, Sill)',
      layoutScripts: 'IntSet::all()',
      layoutFeaturesDefault: 'skera::DEFAULT_LAYOUT_FEATURES + [liga, calt, tnum, kern, ccmp, locl, mark, mkmk, ss01]',
      layoutFeaturesAllMode: 'IntSet::all()',
      nameIds: '[0, 1, 2, 3, 4, 5, 6, 16, 17, 25] (+ skera NameIdClosure for STAT/fvar/CPAL/GSUB/GPOS)',
      nameLanguages: ['0x0409 (en-US)', '0x0412 (ko-KR)'],
      sampleText: SAMPLE_TEXT,
      sampleCodepointCount: codepoints.length,
    },
    wasmBuild: wasmSizes,
    corpus,
    stressTests: stressResults,
    stressFontOts: stressOtsResults,
  };

  const resultsPath = path.join(SPIKE_DIR, 'results.json');
  writeFileSync(resultsPath, JSON.stringify(results, null, 2) + '\n');
  console.log(`\nWrote ${resultsPath}`);
  console.log(`VERDICT: ${results.verdict}`);
  console.log('SUMMARY:', JSON.stringify(results.summary, null, 2));

  if (!overallGo) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
