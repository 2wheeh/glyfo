import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright-core';
import {
  PRETENDARD_TTF,
  NOTO_OTF,
  FIRACODE_TTF,
  buildStatic500Codepoints,
  findShortLocaBoundarySubset,
  hasWoff2Magic,
  inspectSfnt,
  loadWasm,
  loadWawoff2,
  mergeResultsJson,
  partitionIntoChunks,
} from './lib/workloads.mjs';

const CHROME_EXECUTABLE = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OTS_ERROR_RE = /OTS|Failed to decode downloaded font|rejected by sanitizer|invalid sfnt|WOFF2/i;

function pickSampleText(codepoints) {
  const chars = [];
  for (let i = 0; i < codepoints.length && chars.length < 8; i++) {
    const cp = codepoints[i];
    if (cp >= 0x21 && cp <= 0x10ffff) {
      chars.push(String.fromCodePoint(cp));
    }
  }
  return chars.join('') || 'A';
}

async function generateCases() {
  const wasm = loadWasm();
  const wawoff2 = loadWawoff2();

  const pretendardBytes = new Uint8Array(fs.readFileSync(PRETENDARD_TTF));
  const notoBytes = new Uint8Array(fs.readFileSync(NOTO_OTF));
  const firaBytes = new Uint8Array(fs.readFileSync(FIRACODE_TTF));

  const pretendardCache = new wasm.FontCache(pretendardBytes);
  const notoCache = new wasm.FontCache(notoBytes);

  const mappedPretendard = wasm.list_mapped_codepoints(pretendardBytes);
  const mappedNoto = wasm.list_mapped_codepoints(notoBytes);
  const staticPretendard = buildStatic500Codepoints(mappedPretendard);
  const staticNoto = buildStatic500Codepoints(mappedNoto);
  const chunks100 = partitionIntoChunks(mappedPretendard, 100);
  const shortLocaBoundary = findShortLocaBoundarySubset(pretendardCache, mappedPretendard);
  const large3000Cps = mappedPretendard.slice(0, Math.min(3000, mappedPretendard.length));

  const sfnts = {
    pretendard_static_500: {
      bytes: pretendardCache.subset(staticPretendard.codepoints),
      sampleText: pickSampleText(staticPretendard.codepoints),
      workload: 'Pretendard static 500 cp',
    },
    pretendard_dyn_c0: {
      bytes: pretendardCache.subset(chunks100[0]),
      sampleText: pickSampleText(chunks100[0]),
      workload: 'Pretendard dynamic chunk 0',
    },
    pretendard_dyn_c25: {
      bytes: pretendardCache.subset(chunks100[25]),
      sampleText: pickSampleText(chunks100[25]),
      workload: 'Pretendard dynamic chunk 25',
    },
    pretendard_dyn_c50: {
      bytes: pretendardCache.subset(chunks100[50]),
      sampleText: pickSampleText(chunks100[50]),
      workload: 'Pretendard dynamic chunk 50',
    },
    pretendard_dyn_c75: {
      bytes: pretendardCache.subset(chunks100[75]),
      sampleText: pickSampleText(chunks100[75]),
      workload: 'Pretendard dynamic chunk 75',
    },
    pretendard_dyn_c99: {
      bytes: pretendardCache.subset(chunks100[99]),
      sampleText: pickSampleText(chunks100[99]),
      workload: 'Pretendard dynamic chunk 99',
    },
    pretendard_full: {
      bytes: pretendardBytes,
      sampleText: 'AB가나다',
      workload: 'Pretendard full TTF (2.6 MB)',
    },
    noto_cff_static_500: {
      bytes: notoCache.subset(staticNoto.codepoints),
      sampleText: pickSampleText(staticNoto.codepoints),
      workload: 'NotoSansCJKkr CFF static 500 cp',
    },
    pretendard_large_3000: {
      bytes: pretendardCache.subset(large3000Cps),
      sampleText: pickSampleText(large3000Cps),
      workload: 'Pretendard large 3000 cp subset',
    },
    firacode_full: {
      bytes: firaBytes,
      sampleText: 'Hello => !=',
      workload: 'FiraCode full TTF (283 KB)',
    },
  };

  if (shortLocaBoundary) {
    sfnts.pretendard_short_loca_boundary = {
      bytes: shortLocaBoundary.sfnt,
      sampleText: pickSampleText(shortLocaBoundary.codepoints),
      workload: `Pretendard short-loca boundary (${shortLocaBoundary.prefixLen} cp, glyf=${shortLocaBoundary.meta.glyfLength}B)`,
    };
  }

  // Also test Pretendard subset right below 131070 with non-contiguous Hangul glyphs (to see if bbox expansion triggers issue #30)
  const cases = [];

  async function addWawoff2(sfntKey) {
    const src = sfnts[sfntKey];
    const encoded = Buffer.from(await wawoff2.compress(src.bytes));
    cases.push({
      id: `wawoff2_${sfntKey}`,
      encoder: 'wawoff2',
      transformGlyfLoca: true,
      workload: src.workload,
      sampleText: src.sampleText,
      sfntMeta: inspectSfnt(src.bytes),
      woff2Bytes: encoded.length,
      validMagic: hasWoff2Magic(encoded),
      buffer: encoded,
    });
  }

  function addTtf2Woff2(sfntKey, transformGlyfLoca, quality = 11) {
    const src = sfnts[sfntKey];
    const prefix = transformGlyfLoca ? 't2w_transform' : 't2w_notransform';
    try {
      const encoded = Buffer.from(wasm.encode_woff2(src.bytes, transformGlyfLoca, quality));
      cases.push({
        id: `${prefix}_${sfntKey}`,
        encoder: 'ttf2woff2',
        transformGlyfLoca,
        quality,
        workload: src.workload,
        sampleText: src.sampleText,
        sfntMeta: inspectSfnt(src.bytes),
        woff2Bytes: encoded.length,
        validMagic: hasWoff2Magic(encoded),
        buffer: encoded,
      });
    } catch (err) {
      cases.push({
        id: `${prefix}_${sfntKey}`,
        encoder: 'ttf2woff2',
        transformGlyfLoca,
        quality,
        workload: src.workload,
        sampleText: src.sampleText,
        sfntMeta: inspectSfnt(src.bytes),
        woff2Bytes: 0,
        validMagic: false,
        encodeError: String(err),
        buffer: null,
      });
    }
  }

  const baseKeys = [
    'pretendard_static_500',
    'pretendard_dyn_c0',
    'pretendard_dyn_c25',
    'pretendard_dyn_c50',
    'pretendard_dyn_c75',
    'pretendard_dyn_c99',
    'pretendard_full',
    'noto_cff_static_500',
  ];

  for (const key of baseKeys) {
    await addWawoff2(key);
  }
  for (const key of baseKeys) {
    addTtf2Woff2(key, false, 11);
  }

  const transformKeys = [
    'pretendard_static_500',
    'pretendard_dyn_c0',
    'pretendard_dyn_c25',
    'pretendard_dyn_c50',
    'pretendard_dyn_c75',
    'pretendard_dyn_c99',
    ...(sfnts.pretendard_short_loca_boundary ? ['pretendard_short_loca_boundary'] : []),
    'pretendard_large_3000',
    'pretendard_full',
    'firacode_full',
  ];
  for (const key of transformKeys) {
    addTtf2Woff2(key, true, 11);
  }

  pretendardCache.free();
  notoCache.free();
  return { cases, shortLocaBoundaryMeta: shortLocaBoundary?.meta ?? null };
}

async function main() {
  const { cases, shortLocaBoundaryMeta } = await generateCases();
  const bufferById = new Map(cases.filter((c) => c.buffer).map((c) => [c.id, c.buffer]));

  const server = http.createServer((req, res) => {
    const url = req.url || '/';
    if (url === '/' || url === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="probe"></div></body></html>');
      return;
    }
    const m = url.match(/^\/fonts\/([^/?]+)\.woff2$/);
    if (m && bufferById.has(m[1])) {
      const buf = bufferById.get(m[1]);
      res.writeHead(200, {
        'Content-Type': 'font/woff2',
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
      });
      res.end(buf);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const browser = await chromium.launch({
    executablePath: CHROME_EXECUTABLE,
    headless: true,
  });

  const results = [];
  try {
    const chromeVersion = browser.version();
    console.log(`=== Chrome OTS Check (Chrome ${chromeVersion}) ===`);

    const context = await browser.newContext();
    const page = await context.newPage();

    let consoleMessages = [];
    let pageErrors = [];
    page.on('console', (msg) => {
      consoleMessages.push(`[${msg.type()}] ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await page.goto(baseUrl, { waitUntil: 'load' });

    for (const c of cases) {
      if (!c.buffer) {
        results.push({
          id: c.id,
          encoder: c.encoder,
          transformGlyfLoca: c.transformGlyfLoca,
          workload: c.workload,
          woff2Bytes: 0,
          validMagic: false,
          sfntMeta: c.sfntMeta,
          pass: false,
          faceStatus: 'encode-error',
          loadError: c.encodeError,
          consoleMessages: [],
          otsErrors: [c.encodeError],
        });
        console.log(`[FAIL-ENCODE] ${c.id}: ${c.encodeError}`);
        continue;
      }

      consoleMessages = [];
      pageErrors = [];

      const evalRes = await page.evaluate(
        async ({ id, sampleText }) => {
          const family = `ots_test_${id}`;
          const probe = document.getElementById('probe');
          try {
            const face = new FontFace(family, `url(/fonts/${id}.woff2)`);
            const loaded = await face.load();
            document.fonts.add(loaded);
            probe.style.fontFamily = `"${family}"`;
            probe.textContent = sampleText;
            const check = document.fonts.check(`16px "${family}"`, sampleText[0] || 'A');
            return { ok: true, faceStatus: loaded.status, fontCheck: check, loadError: null };
          } catch (err) {
            return {
              ok: false,
              faceStatus: 'error',
              fontCheck: false,
              loadError: err && err.message ? err.message : String(err),
            };
          }
        },
        { id: c.id, sampleText: c.sampleText }
      );

      // Allow any async Blink OTS console warnings/errors to flush
      await page.waitForTimeout(50);

      const allMsgs = [...consoleMessages, ...pageErrors];
      const otsErrors = allMsgs.filter((m) => OTS_ERROR_RE.test(m));
      const pass = evalRes.ok && evalRes.faceStatus === 'loaded' && otsErrors.length === 0;

      const row = {
        id: c.id,
        encoder: c.encoder,
        transformGlyfLoca: c.transformGlyfLoca,
        workload: c.workload,
        woff2Bytes: c.woff2Bytes,
        validMagic: c.validMagic,
        sfntMeta: {
          flavor: c.sfntMeta?.flavor ?? null,
          numGlyphs: c.sfntMeta?.numGlyphs ?? null,
          indexToLocFormat: c.sfntMeta?.indexToLocFormat ?? null,
          glyfLength: c.sfntMeta?.glyfLength ?? null,
        },
        pass,
        faceStatus: evalRes.faceStatus,
        fontCheck: evalRes.fontCheck,
        loadError: evalRes.loadError,
        consoleMessages: allMsgs,
        otsErrors,
      };
      results.push(row);

      const locaLabel =
        row.sfntMeta.indexToLocFormat === null
          ? 'n/a'
          : row.sfntMeta.indexToLocFormat === 0
            ? 'short(0)'
            : 'long(1)';
      console.log(
        `[${pass ? 'PASS' : 'FAIL'}] ${c.id.padEnd(46)} woff2=${String(Math.round(c.woff2Bytes / 1024) + 'KB').padStart(7)} loca=${locaLabel.padEnd(8)} glyf=${String(row.sfntMeta.glyfLength ?? 'n/a').padStart(7)}${evalRes.loadError ? ` err=${evalRes.loadError}` : ''}${otsErrors.length ? ` ots=${JSON.stringify(otsErrors)}` : ''}`
      );
    }

    const passed = results.filter((r) => r.pass).length;
    const failed = results.length - passed;
    console.log(`\nSummary: ${passed}/${results.length} passed, ${failed} failed.`);

    mergeResultsJson({
      ots: {
        chromeVersion,
        executablePath: CHROME_EXECUTABLE,
        shortLocaBoundaryMeta,
        totalCases: results.length,
        passedCount: passed,
        failedCount: failed,
        cases: results,
      },
    });
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
