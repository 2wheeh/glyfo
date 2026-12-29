import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
const INPUTS_DIR = path.join(TMP_DIR, 'inputs');
const FONTS_DIR = '/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts';
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OFFICIAL_PRETENDARD_URL =
  'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/packages/pretendard/dist/web/variable/woff2/PretendardVariable.woff2';
const OFFICIAL_PRETENDARD_EXPECTED_BYTES = 2057688;

const SAMPLE_TEXT = '안녕하세요 가나다라마바사 0123456789 Hello World -> !== === fi fl AV To';
const OTS_ERROR_RE = /Failed to decode downloaded font|OTS|Sanitizer/i;

const CORPUS_FONTS = [
  {
    id: 'Pretendard-Regular',
    woff2Filename: 'Pretendard-Regular.woff2',
    sourceFixture: 'Pretendard-Regular.ttf',
    category: 'TrueType static',
    isVariable: false,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic', 'tnum', 'kern'],
  },
  {
    id: 'PretendardVariable',
    woff2Filename: 'PretendardVariable.woff2',
    sourceFixture: 'PretendardVariable.ttf',
    category: 'TrueType Variable (corpus)',
    isVariable: true,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic', 'variable-wght'],
  },
  {
    id: 'PretendardVariable-official',
    woff2Filename: 'PretendardVariable-official.woff2',
    sourceUrl: OFFICIAL_PRETENDARD_URL,
    expectedBytes: OFFICIAL_PRETENDARD_EXPECTED_BYTES,
    category: 'TrueType Variable (official v1.3.9 CDN)',
    isVariable: true,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic', 'variable-wght'],
  },
  {
    id: 'NotoSansCJKkr-Regular',
    woff2Filename: 'NotoSansCJKkr-Regular.woff2',
    sourceFixture: 'NotoSansCJKkr-Regular.otf',
    category: 'CID-keyed CFF OpenType (16 MB)',
    isVariable: false,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic'],
  },
  {
    id: 'SourceHanSansKR-VF',
    woff2Filename: 'SourceHanSansKR-VF.woff2',
    sourceFixture: 'SourceHanSansKR-VF.otf',
    category: 'CFF2 Variable KR',
    isVariable: true,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic', 'variable-wght'],
  },
  {
    id: 'FiraCode-Regular',
    woff2Filename: 'FiraCode-Regular.woff2',
    sourceFixture: 'FiraCode-Regular.ttf',
    category: 'TrueType static (liga/calt/tnum)',
    isVariable: false,
    renderText: '0123456789 Hello World -> !== ===',
    checks: ['basic', 'ligatures'],
  },
];

const STRESS_FONTS = [
  {
    id: 'SourceHanSans-VF',
    woff2Filename: 'SourceHanSans-VF.woff2',
    sourceFixture: 'SourceHanSans-VF.otf',
    category: 'CFF2 Variable Pan-CJK (30.3 MiB)',
    isVariable: true,
    renderText: '안녕하세요 가나다라마바사 0123456789 Hello World',
    checks: ['basic', 'variable-wght'],
  },
  {
    id: 'SF-Pro',
    woff2Filename: 'SF-Pro.woff2',
    sourceFixture: 'SF-Pro.ttf',
    category: 'TrueType Variable (22.1 MiB)',
    isVariable: true,
    renderText: '0123456789 Hello World -> !== === fi fl AV To',
    checks: ['basic', 'variable-wght'],
  },
];

function uniqueCodepoints(text) {
  return Uint32Array.from([...new Set([...text].map((ch) => ch.codePointAt(0)))].sort((a, b) => a - b));
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function hasWoff2Magic(bytes) {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x77 &&
    bytes[1] === 0x4f &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x32
  );
}

function parseSfntTableHashes(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 12) return { magic: null, tableCount: 0, tables: {} };
  const magic = buf.subarray(0, 4).toString('hex');
  const numTables = buf.readUInt16BE(4);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    if (off + 16 > buf.length) break;
    const tag = buf.subarray(off, off + 4).toString('ascii');
    const checksum = buf.readUInt32BE(off + 4).toString(16).padStart(8, '0');
    const offset = buf.readUInt32BE(off + 8);
    const length = buf.readUInt32BE(off + 12);
    const slice = offset + length <= buf.length ? buf.subarray(offset, offset + length) : Buffer.alloc(0);
    tables[tag] = {
      length,
      checksum,
      sha256: sha256(slice),
    };
  }
  return { magic, tableCount: numTables, tables };
}

function diffTableMaps(mapW, mapR) {
  const tagsW = Object.keys(mapW.tables);
  const tagsR = Object.keys(mapR.tables);
  const allTags = [...new Set([...tagsW, ...tagsR])].sort();
  const missingInW = [];
  const extraInW = [];
  const differingTables = [];

  for (const tag of allTags) {
    const w = mapW.tables[tag];
    const r = mapR.tables[tag];
    if (!w) {
      missingInW.push(tag);
    } else if (!r) {
      extraInW.push(tag);
    } else if (w.length !== r.length || w.sha256 !== r.sha256) {
      differingTables.push({
        tag,
        wLength: w.length,
        rLength: r.length,
        lengthDelta: w.length - r.length,
        wChecksum: w.checksum,
        rChecksum: r.checksum,
        wSha256: w.sha256.slice(0, 16),
        rSha256: r.sha256.slice(0, 16),
      });
    }
  }

  return {
    magicMatch: mapW.magic === mapR.magic,
    wMagic: mapW.magic,
    rMagic: mapR.magic,
    wTableCount: mapW.tableCount,
    rTableCount: mapR.tableCount,
    missingInW,
    extraInW,
    differingTables,
    allTablesByteIdentical:
      mapW.magic === mapR.magic &&
      missingInW.length === 0 &&
      extraInW.length === 0 &&
      differingTables.length === 0,
  };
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

function formatError(err) {
  return err?.message ? `${err.name || 'Error'}: ${err.message}` : String(err);
}

async function prepareInputWoff2(spec) {
  const destPath = path.join(INPUTS_DIR, spec.woff2Filename);
  if (existsSync(destPath)) {
    const existing = new Uint8Array(readFileSync(destPath));
    if (hasWoff2Magic(existing) && (!spec.expectedBytes || existing.byteLength === spec.expectedBytes)) {
      return {
        path: destPath,
        woff2Bytes: existing.byteLength,
        woff2Sha256: sha256(existing),
        sourceBytes: spec.sourceFixture ? readFileSync(path.join(FONTS_DIR, spec.sourceFixture)).byteLength : null,
        cached: true,
        prepareMs: 0,
      };
    }
  }

  const t0 = performance.now();
  let woff2Buf;
  let sourceBytes = null;
  if (spec.sourceUrl) {
    const res = await fetch(spec.sourceUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch ${spec.sourceUrl}: HTTP ${res.status}`);
    }
    woff2Buf = Buffer.from(await res.arrayBuffer());
    if (!hasWoff2Magic(woff2Buf)) {
      throw new Error(`Downloaded ${spec.woff2Filename} does not have wOF2 magic`);
    }
    if (spec.expectedBytes && woff2Buf.byteLength !== spec.expectedBytes) {
      throw new Error(
        `Unexpected byte size for ${spec.woff2Filename}: got ${woff2Buf.byteLength}, expected ${spec.expectedBytes}`,
      );
    }
  } else {
    const srcPath = path.join(FONTS_DIR, spec.sourceFixture);
    const srcBuf = readFileSync(srcPath);
    sourceBytes = srcBuf.byteLength;
    woff2Buf = Buffer.from(await wawoff2.compress(srcBuf));
    if (!hasWoff2Magic(woff2Buf)) {
      throw new Error(`wawoff2.compress output for ${spec.sourceFixture} does not have wOF2 magic`);
    }
  }
  const prepareMs = Number((performance.now() - t0).toFixed(2));
  writeFileSync(destPath, woff2Buf);
  return {
    path: destPath,
    woff2Bytes: woff2Buf.byteLength,
    woff2Sha256: sha256(woff2Buf),
    sourceBytes,
    cached: false,
    prepareMs,
  };
}

function runBenchWorker(mode, woff2Path, iterations, outWoff2Path = null) {
  const args = ['--expose-gc', path.join(__dirname, 'bench-worker.mjs'), mode, woff2Path, String(iterations)];
  if (outWoff2Path) args.push(outWoff2Path);
  const out = execFileSync(process.execPath, args, {
    encoding: 'utf8',
    maxBuffer: 40 * 1024 * 1024,
  });
  return JSON.parse(out);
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
        res.end('<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>Spike 7A OTS</title></head><body></body></html>');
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
          varFaces,
        };
      },
      { descriptor: loadDescriptor, text: fontSpec.renderText, isVariable: fontSpec.isVariable },
    );

    const basicRender = await page.evaluate((text) => {
      function render(fontStr) {
        const c = document.createElement('canvas');
        c.width = 1300;
        c.height = 140;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.fillStyle = '#000000';
        ctx.font = fontStr;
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

    if (fontSpec.checks.includes('variable-wght')) {
      const sampleVarText = fontSpec.id === 'SF-Pro' ? 'Hello World 0123' : '안녕하세요 Hello 0123';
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
          .row { margin-bottom: 12px; background: #fff; }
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
      font: fontSpec.id,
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

async function comparePipelinesVisually(browser, baseUrl, fontSpec, fileW, fileR) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 600 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(`${baseUrl}/blank.html`, { waitUntil: 'load' });
    const weights = fontSpec.isVariable ? [200, 400, 800] : [400];
    const weightDescriptor = fontSpec.isVariable ? 'font-weight: 100 900;' : 'font-weight: 400;';
    await page.setContent(`
      <style>
        @font-face {
          font-family: "FontW";
          src: url("${baseUrl}/fonts/${fileW}") format("woff2");
          ${weightDescriptor}
          font-style: normal;
          font-display: block;
        }
        @font-face {
          font-family: "FontR";
          src: url("${baseUrl}/fonts/${fileR}") format("woff2");
          ${weightDescriptor}
          font-style: normal;
          font-display: block;
        }
        .line {
          width: 1320px;
          height: 110px;
          padding: 12px 20px;
          font-size: 56px;
          line-height: 1.4;
          background: #fff;
          color: #000;
          font-synthesis: none;
          white-space: nowrap;
        }
      </style>
      ${weights
        .map(
          (w) => `
        <div id="w-${w}" class="line" style='font-family: "FontW"; font-weight: ${w};'>${fontSpec.renderText}</div>
        <div id="r-${w}" class="line" style='font-family: "FontR"; font-weight: ${w};'>${fontSpec.renderText}</div>
      `,
        )
        .join('')}
    `);
    await page.evaluate(
      async (ws) => {
        for (const w of ws) {
          await document.fonts.load(`${w} 56px "FontW"`);
          await document.fonts.load(`${w} 56px "FontR"`);
        }
        await document.fonts.ready;
      },
      weights,
    );

    const diffsByWeight = {};
    let allExact = true;
    for (const w of weights) {
      const pngW = await page.locator(`#w-${w}`).screenshot();
      const pngR = await page.locator(`#r-${w}`).screenshot();
      const diff = await diffPngBuffers(page, pngW, pngR);
      diffsByWeight[`wght${w}`] = diff;
      if (diff.diffPixels !== 0) allExact = false;
    }

    return {
      allExact,
      diffsByWeight,
    };
  } finally {
    await context.close();
  }
}

async function runDiagnosticsTests(wasm, pretendardWoff2Bytes) {
  const results = {};

  // Build exactly 50 unique mapped codepoints (A-Z: 26, 0-9: 10, Hangul: 14)
  const base50Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789안녕하세요가나다라마바사아자';
  const base50 = uniqueCodepoints(base50Chars);
  if (base50.length !== 50) {
    throw new Error(`Expected 50 unique codepoints, got ${base50.length}`);
  }

  const fullSession = new wasm.FontSession(pretendardWoff2Bytes);
  const fullMapped = Array.from(fullSession.list_mapped_codepoints());
  const subset50Sfnt = fullSession.subset(base50);
  fullSession.free();

  const subset50Woff2 = Buffer.from(await wawoff2.compress(subset50Sfnt));
  const subset50Path = path.join(INPUTS_DIR, 'Pretendard-50char-subset.woff2');
  writeFileSync(subset50Path, subset50Woff2);

  // Pick 150 codepoints that are in full Pretendard (or valid Hangul) but NOT in base50
  const base50Set = new Set(base50);
  const extra150 = fullMapped.filter((cp) => !base50Set.has(cp) && cp >= 0xac00 && cp <= 0xd7a3).slice(0, 150);
  if (extra150.length !== 150) {
    throw new Error(`Expected 150 missing Hangul codepoints, got ${extra150.length}`);
  }
  const req200 = Uint32Array.from([...base50, ...extra150].sort((a, b) => a - b));
  const extra5 = extra150.slice(0, 5);
  const req55 = Uint32Array.from([...base50, ...extra5].sort((a, b) => a - b));
  const disjoint50 = Uint32Array.from(extra150.slice(0, 50));

  const session50 = new wasm.FontSession(subset50Woff2);
  try {
    const mapped50 = Array.from(session50.list_mapped_codepoints());
    results.preSubsetInput = {
      woff2Filename: 'Pretendard-50char-subset.woff2',
      woff2Bytes: subset50Woff2.byteLength,
      decodedSfntBytes: session50.decoded_sfnt_bytes(),
      wasWoff2: session50.was_woff2(),
      mappedCount: mapped50.length,
    };

    // Case 1: 50 mapped + 150 missing = 200 requested
    const out200 = session50.subset_with_diagnostics(req200);
    const meta200 = JSON.parse(out200.metadata_json());
    const sfnt200 = out200.sfnt_bytes();
    out200.free();
    const reinputWoff2 = Buffer.from(await wawoff2.compress(sfnt200));
    writeFileSync(path.join(OUT_DIR, 'Pretendard-50char-reinput.woff2'), reinputWoff2);
    results.case1_200req_50match_150miss = {
      ...meta200,
      reencodedWoff2Bytes: reinputWoff2.byteLength,
      passed:
        meta200.requestedCount === 200 &&
        meta200.matchedCount === 50 &&
        meta200.missingCount === 150 &&
        Math.abs(meta200.missingRatio - 0.75) < 1e-9 &&
        meta200.missingCodepoints.length === 64 &&
        meta200.missingCodepointsTruncated === true &&
        meta200.wasWoff2 === true &&
        meta200.decodedSfntBytes > 0 &&
        meta200.subsetSfntBytes > 0 &&
        meta200.emptySubset === false &&
        typeof meta200.warning === 'string' &&
        meta200.warning.length > 0,
    };

    // Case 2: 50 mapped + 5 missing = 55 requested
    const out55 = session50.subset_with_diagnostics(req55);
    const meta55 = JSON.parse(out55.metadata_json());
    out55.free();
    const exactMatch5 =
      meta55.missingCodepoints.length === 5 &&
      extra5.every((cp, idx) => meta55.missingCodepoints[idx] === cp);
    results.case2_55req_50match_5miss = {
      ...meta55,
      exactMissingListMatched: exactMatch5,
      passed:
        meta55.requestedCount === 55 &&
        meta55.matchedCount === 50 &&
        meta55.missingCount === 5 &&
        exactMatch5 &&
        meta55.missingCodepointsTruncated === false &&
        typeof meta55.warning === 'string' &&
        meta55.warning.length > 0,
    };

    // Case 3: exact 50 mapped = 50 requested (no warning)
    const out50 = session50.subset_with_diagnostics(base50);
    const meta50 = JSON.parse(out50.metadata_json());
    out50.free();
    results.case3_50req_exact_match = {
      ...meta50,
      passed:
        meta50.requestedCount === 50 &&
        meta50.matchedCount === 50 &&
        meta50.missingCount === 0 &&
        meta50.missingRatio === 0 &&
        meta50.missingCodepoints.length === 0 &&
        meta50.emptySubset === false &&
        meta50.warning === null,
    };

    // Case 4: empty intersection (50 disjoint codepoints)
    const outDisjoint = session50.subset_with_diagnostics(disjoint50);
    const metaDisjoint = JSON.parse(outDisjoint.metadata_json());
    outDisjoint.free();
    let rawEmptySubsetProbe;
    try {
      const rawBytes = session50.subset(disjoint50);
      rawEmptySubsetProbe = { ok: true, outputBytes: rawBytes.byteLength };
    } catch (err) {
      rawEmptySubsetProbe = { ok: false, error: formatError(err) };
    }
    results.case4_empty_intersection = {
      ...metaDisjoint,
      rawSubsetProbe: rawEmptySubsetProbe,
      passed:
        metaDisjoint.requestedCount === 50 &&
        metaDisjoint.matchedCount === 0 &&
        metaDisjoint.missingCount === 50 &&
        metaDisjoint.missingRatio === 1 &&
        metaDisjoint.emptySubset === true &&
        metaDisjoint.subsetSfntBytes === 0 &&
        typeof metaDisjoint.warning === 'string' &&
        metaDisjoint.warning.length > 0,
    };

    // Case 5: empty request []
    const outEmptyReq = session50.subset_with_diagnostics(new Uint32Array(0));
    const metaEmptyReq = JSON.parse(outEmptyReq.metadata_json());
    outEmptyReq.free();
    results.case5_empty_request = {
      ...metaEmptyReq,
      passed:
        metaEmptyReq.requestedCount === 0 &&
        metaEmptyReq.matchedCount === 0 &&
        metaEmptyReq.missingCount === 0 &&
        metaEmptyReq.emptySubset === true &&
        typeof metaEmptyReq.warning === 'string' &&
        metaEmptyReq.warning.length > 0,
    };
  } finally {
    session50.free();
  }

  // Case 6: SFNT passthrough on Pretendard-Regular.ttf
  const rawTtf = new Uint8Array(readFileSync(path.join(FONTS_DIR, 'Pretendard-Regular.ttf')));
  const sfntSession = new wasm.FontSession(rawTtf);
  try {
    const outSfnt = sfntSession.subset_with_diagnostics(base50);
    const metaSfnt = JSON.parse(outSfnt.metadata_json());
    outSfnt.free();
    results.case6_sfnt_passthrough = {
      ...metaSfnt,
      inputTtfBytes: rawTtf.byteLength,
      passed:
        metaSfnt.wasWoff2 === false &&
        metaSfnt.decodedSfntBytes === rawTtf.byteLength &&
        metaSfnt.subsetSfntBytes > 0 &&
        metaSfnt.missingCount === 0,
    };
  } finally {
    sfntSession.free();
  }

  // Case 7: error handling (corrupt wOF2, invalid magic/short, wOFF on WOFF2-only build)
  const errCases = {};
  for (const [name, bytes] of [
    ['shortInput', new Uint8Array([0x77, 0x4f])],
    ['corruptWoff2', new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x02, 0x03])],
    ['invalidMagic', new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0x00, 0x00, 0x00])],
    ['woff1Rejected', new Uint8Array([0x77, 0x4f, 0x46, 0x46, 0x00, 0x01, 0x00, 0x00])],
  ]) {
    try {
      const s = new wasm.FontSession(bytes);
      s.free();
      errCases[name] = { rejected: false, error: null };
    } catch (err) {
      errCases[name] = { rejected: true, error: formatError(err) };
    }
  }
  results.case7_error_handling = {
    ...errCases,
    passed: Object.values(errCases).every((c) => c.rejected && typeof c.error === 'string' && c.error.length > 0),
  };

  results.allPassed = [
    results.case1_200req_50match_150miss.passed,
    results.case2_55req_50match_5miss.passed,
    results.case3_50req_exact_match.passed,
    results.case4_empty_intersection.passed,
    results.case5_empty_request.passed,
    results.case6_sfnt_passthrough.passed,
    results.case7_error_handling.passed,
  ].every(Boolean);

  return results;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(INPUTS_DIR, { recursive: true });

  const require = createRequire(import.meta.url);
  const wasm = require(path.join(SPIKE_DIR, 'crate', 'pkg', 'skera_woff2_spike.js'));
  const wasmSizes = JSON.parse(readFileSync(path.join(TMP_DIR, 'wasm-sizes.json'), 'utf8'));
  const codepoints = uniqueCodepoints(SAMPLE_TEXT);

  console.log(`Sample text (${codepoints.length} unique codepoints): ${SAMPLE_TEXT}`);

  // === Part 1: Prepare .woff2 inputs in tmp/inputs/ ===
  console.log('\n=== Part 1: Preparing .woff2 inputs (tmp/inputs/) ===');
  const preparedInputs = {};
  for (const spec of [...CORPUS_FONTS, ...STRESS_FONTS]) {
    const info = await prepareInputWoff2(spec);
    preparedInputs[spec.id] = info;
    console.log(
      `  ${spec.woff2Filename}: ${(info.woff2Bytes / 1024).toFixed(1)} KiB (${info.woff2Bytes.toLocaleString()} B)${info.cached ? ' [cached]' : ` [prepared in ${info.prepareMs} ms]`}`,
    );
  }

  // === Part 2: Dual-Pipeline Roundtrip (Pipeline W: wuff vs Pipeline R: wawoff2.decompress) ===
  console.log('\n=== Part 2: Dual-Pipeline Roundtrip (W = wuff, R = wawoff2.decompress) ===');
  const roundtrip = [];

  for (const spec of CORPUS_FONTS) {
    const inputPath = preparedInputs[spec.id].path;
    const woff2Bytes = new Uint8Array(readFileSync(inputPath));
    const fileW = `${spec.id}.pipeline-w.woff2`;
    const fileR = `${spec.id}.pipeline-r.woff2`;

    const entry = {
      id: spec.id,
      woff2Filename: spec.woff2Filename,
      category: spec.category,
      isVariable: spec.isVariable,
      inputWoff2Bytes: woff2Bytes.byteLength,
      inputWoff2Sha256: preparedInputs[spec.id].woff2Sha256,
      sourceBytes: preparedInputs[spec.id].sourceBytes,
      pipelineW: null,
      pipelineR: null,
      comparison: null,
    };

    let decodedW = null;
    let subsetSfntW = null;
    let subsetWoff2W = null;
    try {
      const tDec0 = performance.now();
      const sessionW = new wasm.FontSession(woff2Bytes);
      const sessionConstructMs = Number((performance.now() - tDec0).toFixed(2));
      try {
        decodedW = sessionW.sfnt_bytes();
        const tSub0 = performance.now();
        subsetSfntW = sessionW.subset(codepoints);
        const subsetMs = Number((performance.now() - tSub0).toFixed(2));
        const tEnc0 = performance.now();
        subsetWoff2W = Buffer.from(await wawoff2.compress(subsetSfntW));
        const encodeMs = Number((performance.now() - tEnc0).toFixed(2));
        writeFileSync(path.join(OUT_DIR, fileW), subsetWoff2W);

        entry.pipelineW = {
          ok: true,
          error: null,
          wasWoff2: sessionW.was_woff2(),
          decodedSfntBytes: decodedW.byteLength,
          decodedSfntSha256: sha256(decodedW),
          subsetSfntBytes: subsetSfntW.byteLength,
          subsetSfntSha256: sha256(subsetSfntW),
          subsetWoff2Filename: fileW,
          subsetWoff2Bytes: subsetWoff2W.byteLength,
          subsetWoff2Sha256: sha256(subsetWoff2W),
          gsubFeatures: parseFeatureTags(subsetSfntW, 'GSUB'),
          gposFeatures: parseFeatureTags(subsetSfntW, 'GPOS'),
          timings: { sessionConstructMs, subsetMs, encodeMs },
        };
      } finally {
        sessionW.free();
      }
    } catch (err) {
      entry.pipelineW = { ok: false, error: formatError(err) };
    }

    let decodedR = null;
    let subsetSfntR = null;
    let subsetWoff2R = null;
    try {
      const tDec0 = performance.now();
      decodedR = new Uint8Array(await wawoff2.decompress(woff2Bytes));
      const decompressMs = Number((performance.now() - tDec0).toFixed(2));
      const sessionR = new wasm.FontSession(decodedR);
      try {
        const tSub0 = performance.now();
        subsetSfntR = sessionR.subset(codepoints);
        const subsetMs = Number((performance.now() - tSub0).toFixed(2));
        const tEnc0 = performance.now();
        subsetWoff2R = Buffer.from(await wawoff2.compress(subsetSfntR));
        const encodeMs = Number((performance.now() - tEnc0).toFixed(2));
        writeFileSync(path.join(OUT_DIR, fileR), subsetWoff2R);

        entry.pipelineR = {
          ok: true,
          error: null,
          wasWoff2: sessionR.was_woff2(),
          decodedSfntBytes: decodedR.byteLength,
          decodedSfntSha256: sha256(decodedR),
          subsetSfntBytes: subsetSfntR.byteLength,
          subsetSfntSha256: sha256(subsetSfntR),
          subsetWoff2Filename: fileR,
          subsetWoff2Bytes: subsetWoff2R.byteLength,
          subsetWoff2Sha256: sha256(subsetWoff2R),
          gsubFeatures: parseFeatureTags(subsetSfntR, 'GSUB'),
          gposFeatures: parseFeatureTags(subsetSfntR, 'GPOS'),
          timings: { decompressMs, subsetMs, encodeMs },
        };
      } finally {
        sessionR.free();
      }
    } catch (err) {
      entry.pipelineR = { ok: false, error: formatError(err) };
    }

    if (entry.pipelineW.ok && entry.pipelineR.ok) {
      const mapW = parseSfntTableHashes(decodedW);
      const mapR = parseSfntTableHashes(decodedR);
      entry.comparison = {
        decodedSfntIdentical: entry.pipelineW.decodedSfntSha256 === entry.pipelineR.decodedSfntSha256,
        decodedSfntDeltaBytes: entry.pipelineW.decodedSfntBytes - entry.pipelineR.decodedSfntBytes,
        decodedTableDiff: diffTableMaps(mapW, mapR),
        subsetSfntIdentical: entry.pipelineW.subsetSfntSha256 === entry.pipelineR.subsetSfntSha256,
        subsetSfntDeltaBytes: entry.pipelineW.subsetSfntBytes - entry.pipelineR.subsetSfntBytes,
        subsetWoff2Identical: entry.pipelineW.subsetWoff2Sha256 === entry.pipelineR.subsetWoff2Sha256,
        subsetWoff2DeltaBytes: entry.pipelineW.subsetWoff2Bytes - entry.pipelineR.subsetWoff2Bytes,
      };
    }

    roundtrip.push(entry);
    console.log(
      `  ${spec.id}: W=${entry.pipelineW.ok ? `${entry.pipelineW.subsetWoff2Bytes}B` : `ERR(${entry.pipelineW.error})`} | R=${entry.pipelineR.ok ? `${entry.pipelineR.subsetWoff2Bytes}B` : `ERR(${entry.pipelineR.error})`}${
        entry.comparison
          ? ` | decMatch=${entry.comparison.decodedSfntIdentical} (diffTables=${entry.comparison.decodedTableDiff.differingTables.length}) | subSfntMatch=${entry.comparison.subsetSfntIdentical} | subWoff2Match=${entry.comparison.subsetWoff2Identical}`
          : ''
      }`,
    );
  }

  // === Part 3: Pre-Subsetted .woff2 Re-Input & Edge-Case Diagnostics ===
  console.log('\n=== Part 3: Pre-Subsetted .woff2 Re-Input & Diagnostics ===');
  const pretendardWoff2Bytes = new Uint8Array(readFileSync(preparedInputs['Pretendard-Regular'].path));
  const diagnostics = await runDiagnosticsTests(wasm, pretendardWoff2Bytes);
  console.log(
    `  allPassed=${diagnostics.allPassed} | case1(200)=${diagnostics.case1_200req_50match_150miss.passed} | case2(55)=${diagnostics.case2_55req_50match_5miss.passed} | case3(50)=${diagnostics.case3_50req_exact_match.passed} | case4(empty)=${diagnostics.case4_empty_intersection.passed} | case5(0)=${diagnostics.case5_empty_request.passed} | case6(sfnt)=${diagnostics.case6_sfnt_passthrough.passed} | case7(errs)=${diagnostics.case7_error_handling.passed}`,
  );

  // === Part 4: Isolated Performance & Memory Benchmarks (node --expose-gc subprocesses) ===
  console.log('\n=== Part 4: Isolated Decode Perf & Memory Stress Benchmarks ===');
  const benchmarks = [];
  for (const spec of [...CORPUS_FONTS, ...STRESS_FONTS]) {
    const isStress = STRESS_FONTS.some((s) => s.id === spec.id);
    const decodeIters = isStress ? 5 : 10;
    const inputPath = preparedInputs[spec.id].path;
    const stressOutPath = isStress ? path.join(OUT_DIR, `${spec.id}.pipeline-w.woff2`) : null;

    const wuffBench = runBenchWorker('decode-wuff', inputPath, decodeIters);
    const wawoff2Bench = runBenchWorker('decode-wawoff2', inputPath, decodeIters);
    const sessionBench = runBenchWorker('session-reuse', inputPath, 15, stressOutPath);

    benchmarks.push({
      id: spec.id,
      category: spec.category,
      isStress,
      inputWoff2Bytes: preparedInputs[spec.id].woff2Bytes,
      wuffDecode: wuffBench,
      wawoff2Decode: wawoff2Bench,
      sessionReuse: sessionBench,
    });

    console.log(
      `  ${spec.id}${isStress ? ' [STRESS]' : ''}: wuff cold/med=${wuffBench.timings.coldMs}/${wuffBench.timings.medianMs}ms (err=${wuffBench.errors}, wasmPeak=${(wuffBench.peak.wasmMemoryBytes / 1048576).toFixed(1)}MiB, rssPeak=${(wuffBench.peak.rssBytes / 1048576).toFixed(1)}MiB) | wawoff2 cold/med=${wawoff2Bench.timings.coldMs}/${wawoff2Bench.timings.medianMs}ms (err=${wawoff2Bench.errors}${wawoff2Bench.firstError ? `: ${wawoff2Bench.firstError}` : ''}, rssPeak=${(wawoff2Bench.peak.rssBytes / 1048576).toFixed(1)}MiB) | session plateauIter=${sessionBench.plateauIteration ?? 'ERR'} stabilized=${sessionBench.stabilized}`,
    );
  }

  // === Part 5: Real Chrome OTS & Rendering Verification ===
  console.log('\n=== Part 5: Real Chrome OTS, Feature & Pixel-Diff Verification ===');
  const { server, baseUrl } = await startStaticServer(OUT_DIR);
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox'],
  });
  const chromeVersion = browser.version();
  const visualDiffs = {};
  const stressOts = [];
  let reinputOts = null;

  try {
    for (let i = 0; i < CORPUS_FONTS.length; i++) {
      const spec = CORPUS_FONTS[i];
      const entry = roundtrip[i];

      if (entry.pipelineW?.ok) {
        entry.pipelineW.chrome = await verifyFontInChrome(browser, baseUrl, spec, entry.pipelineW.subsetWoff2Filename);
        const fc = Object.entries(entry.pipelineW.chrome.featureChecks)
          .map(([k, v]) => `${k}=${v.passed ? 'PASS' : 'FAIL'}`)
          .join(', ');
        console.log(
          `  [W] ${spec.id}: OTS=${entry.pipelineW.chrome.otsPassed ? 'PASS' : 'FAIL'} render=${entry.pipelineW.chrome.basicRender.passed ? 'PASS' : 'FAIL'}${fc ? ` [${fc}]` : ''}${entry.pipelineW.chrome.otsIssues.length ? ` issues=${JSON.stringify(entry.pipelineW.chrome.otsIssues)}` : ''}`,
        );
      }

      if (entry.pipelineR?.ok) {
        entry.pipelineR.chrome = await verifyFontInChrome(browser, baseUrl, spec, entry.pipelineR.subsetWoff2Filename);
        const fc = Object.entries(entry.pipelineR.chrome.featureChecks)
          .map(([k, v]) => `${k}=${v.passed ? 'PASS' : 'FAIL'}`)
          .join(', ');
        console.log(
          `  [R] ${spec.id}: OTS=${entry.pipelineR.chrome.otsPassed ? 'PASS' : 'FAIL'} render=${entry.pipelineR.chrome.basicRender.passed ? 'PASS' : 'FAIL'}${fc ? ` [${fc}]` : ''}${entry.pipelineR.chrome.otsIssues.length ? ` issues=${JSON.stringify(entry.pipelineR.chrome.otsIssues)}` : ''}`,
        );
      }

      if (entry.pipelineW?.ok && entry.pipelineR?.ok) {
        const diff = await comparePipelinesVisually(
          browser,
          baseUrl,
          spec,
          entry.pipelineW.subsetWoff2Filename,
          entry.pipelineR.subsetWoff2Filename,
        );
        visualDiffs[spec.id] = diff;
        const summary = Object.entries(diff.diffsByWeight)
          .map(([k, v]) => `${k}:${v.diffPixels}px`)
          .join(', ');
        console.log(`  [W vs R] ${spec.id}: allExact=${diff.allExact} (${summary})`);
      }
    }

    for (const spec of STRESS_FONTS) {
      const bench = benchmarks.find((b) => b.id === spec.id);
      const outFile = bench?.sessionReuse?.encodedWoff2?.filename;
      if (outFile) {
        const res = await verifyFontInChrome(browser, baseUrl, spec, outFile);
        stressOts.push(res);
        const fc = Object.entries(res.featureChecks)
          .map(([k, v]) => `${k}=${v.passed ? 'PASS' : 'FAIL'}`)
          .join(', ');
        console.log(
          `  [STRESS W] ${spec.id}: OTS=${res.otsPassed ? 'PASS' : 'FAIL'} render=${res.basicRender.passed ? 'PASS' : 'FAIL'}${fc ? ` [${fc}]` : ''}`,
        );
      }
    }

    reinputOts = await verifyFontInChrome(
      browser,
      baseUrl,
      {
        id: 'Pretendard-50char-reinput',
        isVariable: false,
        renderText: 'ABCXYZ 0123456789 안녕하세요 가나다라마바사',
        checks: ['basic'],
      },
      'Pretendard-50char-reinput.woff2',
    );
    console.log(
      `  [REINPUT 50-char] OTS=${reinputOts.otsPassed ? 'PASS' : 'FAIL'} render=${reinputOts.basicRender.passed ? 'PASS' : 'FAIL'}`,
    );
  } finally {
    await browser.close();
    server.close();
  }

  // === Summary & Verdict ===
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

  const pipelineWOtsPass = roundtrip.filter((r) => r.pipelineW?.chrome?.otsPassed).length;
  const pipelineROtsPass = roundtrip.filter((r) => r.pipelineR?.chrome?.otsPassed).length;
  const pipelineWRenderPass = roundtrip.filter((r) => r.pipelineW?.chrome?.basicRender?.passed).length;
  const pipelineWFeaturesAll = roundtrip.flatMap((r) =>
    Object.entries(r.pipelineW?.chrome?.featureChecks || {}).map(([name, v]) => ({
      font: r.id,
      check: name,
      passed: v.passed,
    })),
  );
  const pipelineWFeaturesPass = pipelineWFeaturesAll.filter((c) => c.passed).length;
  const visualExactCount = Object.values(visualDiffs).filter((d) => d.allExact).length;
  const stressOtsPass = stressOts.filter((r) => r.otsPassed).length;
  const stressFeaturesAll = stressOts.flatMap((r) =>
    Object.entries(r.featureChecks).map(([name, v]) => ({ font: r.font, check: name, passed: v.passed })),
  );
  const stressFeaturesPass = stressFeaturesAll.filter((c) => c.passed).length;
  const sessionAllStabilized = benchmarks.every((b) => b.sessionReuse.errors === 0 && b.sessionReuse.stabilized);
  const wuffDecodeAllOk = benchmarks.every((b) => b.wuffDecode.errors === 0);

  const fullGo =
    pipelineWOtsPass === CORPUS_FONTS.length &&
    pipelineROtsPass === CORPUS_FONTS.length &&
    pipelineWRenderPass === CORPUS_FONTS.length &&
    pipelineWFeaturesPass === pipelineWFeaturesAll.length &&
    visualExactCount === CORPUS_FONTS.length &&
    stressOtsPass === STRESS_FONTS.length &&
    stressFeaturesPass === stressFeaturesAll.length &&
    reinputOts?.otsPassed === true &&
    wuffDecodeAllOk &&
    sessionAllStabilized &&
    diagnostics.allPassed;

  const verdict = fullGo ? 'GO' : pipelineWOtsPass === CORPUS_FONTS.length && wuffDecodeAllOk ? 'Conditional GO' : 'NO-GO';

  const results = {
    spike: 'spike-7-woff2-input',
    generatedAt: new Date().toISOString(),
    verdict,
    summary: {
      corpusCount: CORPUS_FONTS.length,
      stressCount: STRESS_FONTS.length,
      pipelineWOtsPassed: `${pipelineWOtsPass}/${CORPUS_FONTS.length}`,
      pipelineROtsPassed: `${pipelineROtsPass}/${CORPUS_FONTS.length}`,
      pipelineWRenderPassed: `${pipelineWRenderPass}/${CORPUS_FONTS.length}`,
      pipelineWFeatureChecksPassed: `${pipelineWFeaturesPass}/${pipelineWFeaturesAll.length}`,
      pipelineWVsRVisualExact: `${visualExactCount}/${CORPUS_FONTS.length}`,
      stressOtsPassed: `${stressOtsPass}/${STRESS_FONTS.length}`,
      stressFeatureChecksPassed: `${stressFeaturesPass}/${stressFeaturesAll.length}`,
      reinputOtsPassed: reinputOts?.otsPassed === true,
      wuffDecodeAllOk,
      wawoff2DecodeErrors: benchmarks.filter((b) => b.wawoff2Decode.errors > 0).map((b) => ({
        id: b.id,
        errors: b.wawoff2Decode.errors,
        firstError: b.wawoff2Decode.firstError,
      })),
      sessionAllStabilized,
      diagnosticsAllPassed: diagnostics.allPassed,
    },
    environment: {
      platform: `${process.platform} ${process.arch}`,
      node: process.version,
      pnpm: pnpmVersion,
      bun: bunVersion,
      chrome: chromeVersion,
      chromePath: CHROME_PATH,
      npmPackages: {
        wawoff2: wawoff2Pkg.version,
        playwrightCore: pwPkg.version,
      },
      toolchain: wasmSizes.toolchain,
    },
    sampleText: SAMPLE_TEXT,
    sampleCodepoints: Array.from(codepoints),
    wasmSizes,
    preparedInputs,
    roundtrip,
    visualDiffs,
    stressOts,
    reinputOts,
    diagnostics,
    benchmarks,
  };

  const resultsPath = path.join(SPIKE_DIR, 'results.json');
  writeFileSync(resultsPath, JSON.stringify(results, null, 2) + '\n');
  console.log(`\nSaved ${resultsPath}`);
  console.log(`VERDICT: ${verdict}`);
  console.log(JSON.stringify(results.summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
