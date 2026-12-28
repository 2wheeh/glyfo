import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import wawoff2 from 'wawoff2';
import { computeFallbackMetrics, generateFallbackCss } from './css-fallback.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(SPIKE_DIR, 'out');
const TMP_DIR = path.join(SPIKE_DIR, 'tmp');
const FONTS_DIR = '/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts';
const APPLE_SD_PATH = '/System/Library/Fonts/AppleSDGothicNeo.ttc';
const ARIAL_PATH = '/System/Library/Fonts/Supplemental/Arial.ttf';
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OTS_ERROR_RE = /Failed to decode downloaded font|OTS|Sanitizer/i;
const FONT_DELAY_MS = 400;

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(TMP_DIR, { recursive: true });

const CORPUS_FONTS = [
  'Pretendard-Regular.ttf',
  'PretendardVariable.ttf',
  'NotoSansCJKkr-Regular.otf',
  'SourceHanSansKR-VF.otf',
  'FiraCode-Regular.ttf',
];

const ARTICLE_TITLE = '웹폰트 최적화와 한국어 CLS 제어를 위한 메타데이터 분석';
const ARTICLE_SUBTITLE = 'read-fonts, skrifa, 그리고 variable font instancing으로 살펴보는 실전 성능 가이드';
const ARTICLE_PARAGRAPHS = [
  '모던 웹 애플리케이션에서 한국어 웹폰트는 수 메가바이트에 달하는 용량 때문에 초기 렌더링 지연과 레이아웃 이동(CLS, Cumulative Layout Shift)을 동시에 유발합니다. 사용자가 페이지를 열고 첫 문장을 읽기 시작하는 순간 폴백 폰트가 웹폰트로 교체되면, 글자 폭과 행간 차이로 인해 문단 전체의 높이가 흔들리게 됩니다.',
  '기존 Fontaine 계열 도구는 OS/2 테이블의 xAvgCharWidth 값에 의존해 size-adjust 값을 계산하는 경우가 많습니다. 그러나 Pretendard처럼 라틴 문자와 한글을 함께 포함하는 CJK 하이브리드 폰트에서 Arial 같은 라틴 폴백을 대상으로 xAvgCharWidth를 그대로 나누면 180%가 넘는 비정상적인 배율이 도출되어 오히려 CLS가 크게 악화됩니다.',
  '이를 해결하기 위해 skrifa의 GlyphMetrics API를 활용해 대표 한글 음절과 빈도 가중 영문 알파벳의 실제 advance width 평균을 분리 측정합니다. macOS 환경에서는 Apple SD Gothic Neo와 Pretendard의 한글 평균 폭 비율을 계산해 size-adjust, ascent-override, descent-override, line-gap-override를 자동으로 생성할 수 있습니다.',
  'Variable font를 서브세팅할 때 skera 0.10.0은 아직 partial instancing을 지원하지 않지만, skeravar 1.1.0 포크는 TrueType glyf/gvar 기반의 PretendardVariable.ttf에서 wght=400:700 범위 제한과 wght=400 정적 고정을 모두 제공합니다. 불필요한 축 델타를 제거하면 WOFF2 파일 크기를 유의미하게 줄일 수 있습니다.',
  '반면 CFF2 기반의 SourceHanSansKR-VF.otf처럼 OpenType PostScript 외곽선을 사용하는 가변 폰트는 주의가 필요합니다. 서브세터가 CFF2 ItemVariationStore를 재정규화하지 않고 그대로 복사하면서 fvar만 축소하거나 제거하면 브라우저의 OTS 검증 실패 또는 잘못된 굵기 매핑이 발생할 수 있습니다.',
  '따라서 실서비스 MVP 파이프라인에서는 모든 폰트를 일괄 인스턴싱하기보다 아웃라인 포맷(glyf vs CFF2)을 먼저 판별하고, 검증된 TrueType 가변 폰트에만 partial instancing을 적용하는 전략이 안전합니다. 동시에 정적 빌드 시점에 한국어 가중 폴백 CSS를 자동 삽입하면 체감 로딩 품질을 크게 끌어올릴 수 있습니다.',
];
const ARTICLE_FOOTER = 'Summary: Measured in real Google Chrome with font-display: swap, 400ms webfont latency, and PerformanceObserver layout-shift buffering.';

const VERIFY_TEXT = '안녕하세요 가나다 0123 Hello';

function pctReduction(orig, next) {
  return Number((((orig - next) / orig) * 100).toFixed(2));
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

function build500Codepoints() {
  const set = new Set();
  // 1) All 95 printable ASCII characters (0x20..=0x7E)
  for (let cp = 0x20; cp <= 0x7e; cp++) {
    set.add(cp);
  }
  // 2) Required verification Hangul + high-frequency Hangul
  const seedHangul =
    '안녕하세요가나다라마바사아자차카타파하이것그수있하되의가를에은는로으로와과에서하고이다한할해합습니대한민서정사자전보시공제기인도일년월주말생각문장글자웹폰트성능최적화측정결과비교분석설계구현검증완료사용환경기반방식구조';
  for (const ch of seedHangul) {
    set.add(ch.codePointAt(0));
  }
  // 3) Pad deterministically with Hangul syllables starting at U+AC00 until exact count = 500
  let cp = 0xac00;
  while (set.size < 500 && cp <= 0xd7a3) {
    set.add(cp);
    cp += 1;
  }
  const arr = [...set].sort((a, b) => a - b);
  if (arr.length !== 500) {
    throw new Error(`Expected exactly 500 codepoints, got ${arr.length}`);
  }
  return Uint32Array.from(arr);
}

function collectArticleCodepoints() {
  const text = [ARTICLE_TITLE, ARTICLE_SUBTITLE, ...ARTICLE_PARAGRAPHS, ARTICLE_FOOTER].join(' ');
  const set = new Set();
  for (let cp = 0x20; cp <= 0x7e; cp++) {
    set.add(cp);
  }
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp >= 0x20) set.add(cp);
  }
  return Uint32Array.from([...set].sort((a, b) => a - b));
}

function inspectSkera010Evidence() {
  const regDir = path.join(process.env.HOME || '', '.cargo/registry/src');
  if (!existsSync(regDir)) return { found: false };
  const idxDirs = readdirSync(regDir).filter((d) => d.startsWith('index.crates.io-'));
  for (const idx of idxDirs) {
    const skeraDir = path.join(regDir, idx, 'skera-0.10.0', 'src');
    if (!existsSync(skeraDir)) continue;
    const fvarSrc = readFileSync(path.join(skeraDir, 'fvar.rs'), 'utf8').split('\n');
    const libSrc = readFileSync(path.join(skeraDir, 'lib.rs'), 'utf8').split('\n');
    const todoMatches = [];
    for (const [file, lines] of [
      ['src/fvar.rs', fvarSrc],
      ['src/lib.rs', libSrc],
    ]) {
      lines.forEach((line, i) => {
        if (/partial-instancing|when all axes are pinned|when instancing|dependencies for instancing/i.test(line)) {
          todoMatches.push({ file, line: i + 1, text: line.trim() });
        }
      });
    }
    const planNewStart = libSrc.findIndex((l) => l.includes('pub fn new('));
    const planNewSig =
      planNewStart >= 0
        ? libSrc
            .slice(planNewStart, planNewStart + 14)
            .map((l) => l.trim())
            .join(' ')
        : null;
    return {
      found: true,
      cratePath: path.join(regDir, idx, 'skera-0.10.0'),
      supportsInstancing: false,
      todoMatches,
      planNewHasVariationsParam: planNewSig ? /variation|instancing/i.test(planNewSig) : false,
      planNewSignature: planNewSig,
    };
  }
  return { found: false };
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildClsHtml({ title, fontFamilyStack, styleCss, lineHeight }) {
  const paragraphsHtml = ARTICLE_PARAGRAPHS.map((p, i) => `      <p data-p="${i}">${escapeHtml(p)}</p>`).join('\n');
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <title>CLS Test — ${escapeHtml(title)}</title>
  <script>
    window.__shifts = [];
    window.__cls = 0;
    try {
      const po = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput) {
            window.__cls += entry.value;
            window.__shifts.push({
              value: entry.value,
              startTime: entry.startTime,
              sources: (entry.sources || []).map((s) => ({
                node: s.node ? (s.node.tagName + (s.node.className ? '.' + s.node.className : '')) : null,
                prev: s.previousRect ? { y: s.previousRect.y, h: s.previousRect.height } : null,
                curr: s.currentRect ? { y: s.currentRect.y, h: s.currentRect.height } : null,
              })),
            });
          }
        }
      });
      po.observe({ type: 'layout-shift', buffered: true });
      window.__clsObserverActive = true;
    } catch (e) {
      window.__clsObserverActive = false;
      window.__clsObserverError = String(e);
    }
  </script>
  <style>
    ${styleCss}
    * { box-sizing: border-box; font-synthesis: none; }
    body {
      margin: 0;
      padding: 24px 16px 48px;
      background: #ffffff;
      color: #111111;
      font-family: ${fontFamilyStack};
      font-size: 18px;
      font-weight: 400;
      line-height: ${lineHeight};
    }
    article {
      max-width: 640px;
      margin: 0 auto;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 28px;
      font-weight: 400;
    }
    .subtitle {
      margin: 0 0 20px;
      color: #444444;
      font-size: 16px;
      font-weight: 400;
    }
    p {
      margin: 0 0 14px;
      font-weight: 400;
    }
    .summary-card {
      max-width: 640px;
      margin: 24px auto 0;
      padding: 16px 20px;
      border: 1px solid #d4d4d8;
      border-radius: 8px;
      background: #f4f4f5;
      font-size: 15px;
      font-weight: 400;
    }
  </style>
</head>
<body>
  <article id="article">
    <h1>${escapeHtml(ARTICLE_TITLE)}</h1>
    <div class="subtitle">${escapeHtml(ARTICLE_SUBTITLE)}</div>
${paragraphsHtml}
  </article>
  <footer class="summary-card" id="summary">${escapeHtml(ARTICLE_FOOTER)}</footer>
</body>
</html>`;
}

function startServer({ outDir, clsPages }) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const urlPath = reqUrl.pathname;

      if (urlPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (urlPath === '/blank.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>Verify</title></head><body></body></html>');
        return;
      }
      if (urlPath.startsWith('/cls/')) {
        const key = `${decodeURIComponent(urlPath.slice(5))}|${reqUrl.searchParams.get('lh') || 'normal'}`;
        const html = clsPages.get(key);
        if (!html) {
          res.writeHead(404);
          res.end('Unknown CLS case');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      if (urlPath.startsWith('/fonts/')) {
        const name = path.basename(urlPath);
        const delayMs = Number(reqUrl.searchParams.get('delay') || '0');
        const filePath = path.join(outDir, name);
        let data;
        try {
          data = readFileSync(filePath);
        } catch {
          res.writeHead(404);
          res.end('Font not found');
          return;
        }
        const send = () => {
          res.writeHead(200, {
            'Content-Type': 'font/woff2',
            'Cache-Control': 'no-store',
            'Content-Length': data.length,
          });
          res.end(data);
        };
        if (delayMs > 0) {
          setTimeout(send, delayMs);
        } else {
          send();
        }
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function runLocalFontSanityCheck(browser, baseUrl) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(`${baseUrl}/blank.html`, { waitUntil: 'load' });
    return await page.evaluate(() => {
      const tests = [
        {
          label: 'Apple SD Gothic Neo (system name)',
          css: `@font-face { font-family: 'TestApple1'; src: local('Apple SD Gothic Neo'); size-adjust: 100%; }`,
          plain: `'Apple SD Gothic Neo', serif`,
          local: `'TestApple1', serif`,
          text: '안녕하세요 가나다라마바사 Hello World 123',
        },
        {
          label: 'Apple SD Gothic Neo Regular (full name)',
          css: `@font-face { font-family: 'TestApple2'; src: local('Apple SD Gothic Neo Regular'); size-adjust: 100%; }`,
          plain: `'Apple SD Gothic Neo', serif`,
          local: `'TestApple2', serif`,
          text: '안녕하세요 가나다라마바사 Hello World 123',
        },
        {
          label: 'AppleSDGothicNeo-Regular (PostScript name)',
          css: `@font-face { font-family: 'TestApple3'; src: local('AppleSDGothicNeo-Regular'); size-adjust: 100%; }`,
          plain: `'Apple SD Gothic Neo', serif`,
          local: `'TestApple3', serif`,
          text: '안녕하세요 가나다라마바사 Hello World 123',
        },
        {
          label: 'Arial',
          css: `@font-face { font-family: 'TestArial'; src: local('Arial'); size-adjust: 100%; }`,
          plain: `'Arial', serif`,
          local: `'TestArial', serif`,
          text: 'The quick brown fox jumps over the lazy dog 0123456789',
        },
      ];
      const style = document.createElement('style');
      style.textContent = tests.map((t) => t.css).join('\n');
      document.head.appendChild(style);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      return tests.map((t) => {
        ctx.font = `24px ${t.plain}`;
        const plainWidth = Number(ctx.measureText(t.text).width.toFixed(3));
        ctx.font = `24px ${t.local}`;
        const localWidth = Number(ctx.measureText(t.text).width.toFixed(3));
        ctx.font = `24px serif`;
        const serifWidth = Number(ctx.measureText(t.text).width.toFixed(3));
        return {
          label: t.label,
          plainWidth,
          localWidth,
          serifWidth,
          diffPx: Number(Math.abs(plainWidth - localWidth).toFixed(3)),
          matchesPlain: Math.abs(plainWidth - localWidth) < 0.01 && Math.abs(localWidth - serifWidth) > 0.1,
        };
      });
    });
  } finally {
    await context.close();
  }
}

async function runClsCase(browser, baseUrl, caseId, lineHeight) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  try {
    const t0 = Date.now();
    await page.goto(`${baseUrl}/cls/${encodeURIComponent(caseId)}?lh=${encodeURIComponent(lineHeight)}`, {
      waitUntil: 'domcontentloaded',
    });

    const before = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const article = document.getElementById('article');
      const summary = document.getElementById('summary');
      const paras = [...article.querySelectorAll('p')].map((p) => {
        const rect = p.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(p);
        const lineRects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
        const distinctLines = new Set(lineRects.map((r) => Math.round(r.top))).size;
        return { height: Number(rect.height.toFixed(2)), lines: distinctLines };
      });
      const loadedFamilies = [...document.fonts]
        .filter((f) => f.status === 'loaded')
        .map((f) => f.family.replace(/['"]/g, ''));
      return {
        articleHeight: Number(article.getBoundingClientRect().height.toFixed(2)),
        summaryTop: Number(summary.getBoundingClientRect().top.toFixed(2)),
        paragraphs: paras,
        loadedAtBefore: loadedFamilies,
      };
    });

    const after = await page.evaluate(async () => {
      await document.fonts.ready;
      const fontReadyAtMs = performance.now();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 150));
      const article = document.getElementById('article');
      const summary = document.getElementById('summary');
      const paras = [...article.querySelectorAll('p')].map((p) => {
        const rect = p.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(p);
        const lineRects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
        const distinctLines = new Set(lineRects.map((r) => Math.round(r.top))).size;
        return { height: Number(rect.height.toFixed(2)), lines: distinctLines };
      });
      const faceStatuses = [...document.fonts].map((f) => ({
        family: f.family,
        weight: f.weight,
        status: f.status,
      }));
      return {
        articleHeight: Number(article.getBoundingClientRect().height.toFixed(2)),
        summaryTop: Number(summary.getBoundingClientRect().top.toFixed(2)),
        paragraphs: paras,
        clsScore: Number(window.__cls.toFixed(6)),
        shiftEntryCount: window.__shifts.length,
        shiftEntries: window.__shifts,
        clsObserverActive: window.__clsObserverActive,
        faceStatuses,
        fontReadyAtMs: Number(fontReadyAtMs.toFixed(1)),
      };
    });

    const totalElapsedMs = Date.now() - t0;
    const paragraphsWithLineWrapChange = before.paragraphs.filter(
      (bp, i) => bp.lines !== after.paragraphs[i].lines,
    ).length;
    const paragraphsWithHeightChange = before.paragraphs.filter(
      (bp, i) => Math.abs(bp.height - after.paragraphs[i].height) > 0.5,
    ).length;
    const lineDeltaSummary = before.paragraphs.map((bp, i) => ({
      p: i,
      beforeLines: bp.lines,
      afterLines: after.paragraphs[i].lines,
      beforeHeightPx: bp.height,
      afterHeightPx: after.paragraphs[i].height,
      heightDeltaPx: Number((after.paragraphs[i].height - bp.height).toFixed(2)),
    }));

    return {
      caseId,
      lineHeight,
      clsScore: after.clsScore,
      shiftEntryCount: after.shiftEntryCount,
      clsObserverActive: after.clsObserverActive,
      articleHeightBeforePx: before.articleHeight,
      articleHeightAfterPx: after.articleHeight,
      articleHeightDeltaPx: Number((after.articleHeight - before.articleHeight).toFixed(2)),
      articleHeightAbsDeltaPx: Number(Math.abs(after.articleHeight - before.articleHeight).toFixed(2)),
      summaryTopBeforePx: before.summaryTop,
      summaryTopAfterPx: after.summaryTop,
      summaryTopDeltaPx: Number((after.summaryTop - before.summaryTop).toFixed(2)),
      paragraphsWithLineWrapChange,
      paragraphsWithHeightChange,
      totalParagraphs: before.paragraphs.length,
      webfontLoadedBeforeMeasure: before.loadedAtBefore.includes('Pretendard'),
      webfontLoadedAfter: after.faceStatuses.some((f) => f.family.replace(/['"]/g, '') === 'Pretendard' && f.status === 'loaded'),
      fontReadyAtMs: after.fontReadyAtMs,
      totalElapsedMs,
      consoleErrors,
      pageErrors,
      paragraphDetails: lineDeltaSummary,
      shiftEntries: after.shiftEntries,
    };
  } finally {
    await context.close();
  }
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
        return { sizeMismatch: true, diffPixels: a.width * a.height, diffRatio: 1, inkA: 0, inkB: 0 };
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

async function verifyFontWeightsInChrome(browser, baseUrl, woff2Filename, weightDescriptor = '100 900') {
  const context = await browser.newContext({ viewport: { width: 1200, height: 600 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Log.enable');

  const consoleMessages = [];
  const pageErrors = [];
  const cdpLogs = [];

  page.on('console', (msg) => {
    consoleMessages.push({ type: msg.type(), text: msg.text() });
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  cdp.on('Log.entryAdded', (ev) => {
    cdpLogs.push({ source: ev.entry.source, level: ev.entry.level, text: ev.entry.text });
  });

  try {
    await page.goto(`${baseUrl}/blank.html`, { waitUntil: 'load' });
    const fontUrl = `${baseUrl}/fonts/${woff2Filename}`;
    await page.addStyleTag({
      content: `
        @font-face {
          font-family: "InstTest";
          src: url("${fontUrl}") format("woff2");
          font-weight: ${weightDescriptor};
          font-style: normal;
          font-display: block;
        }
        * { box-sizing: border-box; font-synthesis: none; }
        body { margin: 16px; background: #fff; color: #000; }
        .probe {
          display: block;
          font-family: "InstTest", serif;
          font-size: 48px;
          line-height: 92px;
          height: 92px;
          padding: 0 16px;
          background: #fff;
          color: #000;
          white-space: nowrap;
        }
      `,
    });

    let loadError = null;
    let loadStatuses = [];
    try {
      const info = await page.evaluate(async (text) => {
        const res = [];
        for (const w of [200, 400, 700, 900]) {
          const loaded = await document.fonts.load(`${w} 48px "InstTest"`, text);
          res.push({ weight: w, loadedCount: loaded.length, statuses: loaded.map((f) => f.status) });
        }
        await document.fonts.ready;
        return res;
      }, VERIFY_TEXT);
      loadStatuses = info;
    } catch (err) {
      loadError = String(err);
    }

    const otsErrors = [
      ...consoleMessages.filter((m) => OTS_ERROR_RE.test(m.text)).map((m) => m.text),
      ...cdpLogs.filter((l) => OTS_ERROR_RE.test(l.text)).map((l) => l.text),
    ];
    const consoleErrors = consoleMessages.filter((m) => m.type === 'error').map((m) => m.text);
    const cdpErrors = cdpLogs.filter((l) => l.level === 'error').map((l) => l.text);

    const canvasResults = {};
    const domPngs = {};
    const weights = [200, 400, 700, 900];

    if (!loadError) {
      const canvasData = await page.evaluate((text) => {
        const out = {};
        for (const w of [200, 400, 700, 900]) {
          const c = document.createElement('canvas');
          c.width = 900;
          c.height = 100;
          const ctx = c.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = '#000000';
          ctx.font = `${w} 48px "InstTest", serif`;
          ctx.textBaseline = 'middle';
          ctx.fillText(text, 20, 50);
          const measuredWidth = Number(ctx.measureText(text).width.toFixed(2));
          const data = ctx.getImageData(0, 0, c.width, c.height).data;
          let ink = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) ink += 1;
          }
          out[w] = { ink, measuredWidth, dataUrl: c.toDataURL('image/png') };
        }
        return out;
      }, VERIFY_TEXT);

      for (const w of weights) {
        const pngBuf = Buffer.from(canvasData[w].dataUrl.split(',')[1], 'base64');
        canvasResults[w] = {
          ink: canvasData[w].ink,
          measuredWidth: canvasData[w].measuredWidth,
          png: pngBuf,
        };
      }

      // DOM screenshots
      await page.evaluate((text) => {
        document.body.innerHTML = '';
        for (const w of [200, 400, 700, 900]) {
          const d = document.createElement('div');
          d.className = 'probe';
          d.id = `w-${w}`;
          d.style.fontWeight = String(w);
          d.style.width = '900px';
          d.textContent = text;
          document.body.appendChild(d);
        }
      }, VERIFY_TEXT);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      for (const w of weights) {
        domPngs[w] = await page.locator(`#w-${w}`).screenshot();
      }
    }

    const pairwiseCanvas = {};
    const pairwiseDom = {};
    if (!loadError) {
      for (const [a, b] of [
        [200, 400],
        [400, 700],
        [700, 900],
        [200, 900],
      ]) {
        const dc = await diffPngBuffers(page, canvasResults[a].png, canvasResults[b].png);
        const dd = await diffPngBuffers(page, domPngs[a], domPngs[b]);
        pairwiseCanvas[`${a}_vs_${b}`] = { diffPixels: dc.diffPixels, diffRatio: dc.diffRatio };
        pairwiseDom[`${a}_vs_${b}`] = { diffPixels: dd.diffPixels, diffRatio: dd.diffRatio };
      }
    }

    return {
      woff2Filename,
      loadSucceeded: !loadError && loadStatuses.every((s) => s.loadedCount > 0 && s.statuses.every((st) => st === 'loaded')),
      loadError,
      loadStatuses,
      otsClean: otsErrors.length === 0 && consoleErrors.length === 0 && pageErrors.length === 0 && cdpErrors.length === 0,
      otsErrors,
      consoleErrors,
      pageErrors,
      cdpErrors,
      weights: loadError
        ? null
        : Object.fromEntries(
            weights.map((w) => [w, { canvasInk: canvasResults[w].ink, canvasWidth: canvasResults[w].measuredWidth }]),
          ),
      pairwiseCanvas,
      pairwiseDom,
      png400Canvas: loadError ? null : canvasResults[400].png,
      png400Dom: loadError ? null : domPngs[400],
    };
  } finally {
    await context.close();
  }
}

async function main() {
  console.log('=== Loading WASM modules ===');
  const wasmSizes = JSON.parse(readFileSync(path.join(TMP_DIR, 'wasm-sizes.json'), 'utf8'));
  const metadataWasm = require(path.join(SPIKE_DIR, 'crate/pkg/spike3_metadata_wasm.js'));
  const skeravarWasm = require(path.join(SPIKE_DIR, 'crate-skeravar/pkg/spike3_skeravar_wasm.js'));

  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  let server = null;

  try {
    const chromeVersion = browser.version();
    console.log('Chrome version:', chromeVersion);

    // ------------------------------------------------------------------
    // PART A: Task 1 Metadata Extraction
    // ------------------------------------------------------------------
    console.log('\n=== Part A: Metadata Extraction (read-fonts + skrifa) ===');
    const corpusMetadata = {};
    for (const filename of CORPUS_FONTS) {
      const fullPath = path.join(FONTS_DIR, filename);
      const bytes = readFileSync(fullPath);
      const t0 = performance.now();
      const meta = JSON.parse(metadataWasm.extract_metadata(bytes, 0));
      const extractMs = Number((performance.now() - t0).toFixed(2));
      corpusMetadata[filename] = { fileSizeBytes: bytes.length, extractMs, ...meta };
      console.log(
        `  ${filename}: fmt=${meta.format} upem=${meta.head.unitsPerEm} wt=${meta.os2?.usWeightClass} useTypo=${meta.os2?.fsSelection?.useTypoMetrics} xAvg=${meta.os2?.xAvgCharWidth} latinW=${meta.glyphAdvanceMetrics.latinWeightedEn.meanUnits} hangul=${meta.glyphAdvanceMetrics.hangulCommon.meanUnits} var=${meta.fvar.isVariable} (${extractMs} ms)`,
      );
    }

    const fallbackMetadata = {};
    for (const [key, fontPath, idx] of [
      ['AppleSDGothicNeo.ttc#0', APPLE_SD_PATH, 0],
      ['Arial.ttf', ARIAL_PATH, 0],
    ]) {
      const bytes = readFileSync(fontPath);
      const t0 = performance.now();
      const meta = JSON.parse(metadataWasm.extract_metadata(bytes, idx));
      const extractMs = Number((performance.now() - t0).toFixed(2));
      fallbackMetadata[key] = { path: fontPath, fileSizeBytes: bytes.length, extractMs, ...meta };
      console.log(
        `  ${key}: fmt=${meta.format} upem=${meta.head.unitsPerEm} wt=${meta.os2?.usWeightClass} useTypo=${meta.os2?.fsSelection?.useTypoMetrics} xAvg=${meta.os2?.xAvgCharWidth} latinW=${meta.glyphAdvanceMetrics.latinWeightedEn.meanUnits} hangul=${meta.glyphAdvanceMetrics.hangulCommon.meanUnits} (${extractMs} ms)`,
      );
    }

    // ------------------------------------------------------------------
    // PART B: Task 2 CLS Fallback CSS + Real Chrome FOUT Measurement
    // ------------------------------------------------------------------
    console.log('\n=== Part B: Generating CLS Fallback CSS & Subset ===');
    const pretendardMeta = corpusMetadata['Pretendard-Regular.ttf'];
    const appleMeta = fallbackMetadata['AppleSDGothicNeo.ttc#0'];
    const arialMeta = fallbackMetadata['Arial.ttf'];

    const appleStrategies = {
      hangul: computeFallbackMetrics(pretendardMeta, appleMeta, 'hangul'),
      latin: computeFallbackMetrics(pretendardMeta, appleMeta, 'latin'),
      mixed_ko_en: computeFallbackMetrics(pretendardMeta, appleMeta, 'mixed_ko_en'),
      os2_xAvgCharWidth: computeFallbackMetrics(pretendardMeta, appleMeta, 'os2_xAvgCharWidth'),
    };
    const arialStrategies = {
      latin: computeFallbackMetrics(pretendardMeta, arialMeta, 'latin'),
      os2_xAvgCharWidth: computeFallbackMetrics(pretendardMeta, arialMeta, 'os2_xAvgCharWidth'),
    };

    console.log('  Apple SD Gothic Neo strategies:', {
      hangul: appleStrategies.hangul.sizeAdjustPct + '%',
      latin: appleStrategies.latin.sizeAdjustPct + '%',
      mixed: appleStrategies.mixed_ko_en.sizeAdjustPct + '%',
      naiveOs2: appleStrategies.os2_xAvgCharWidth.sizeAdjustPct + '%',
    });
    console.log('  Arial strategies:', {
      latin: arialStrategies.latin.sizeAdjustPct + '%',
      naiveOs2: arialStrategies.os2_xAvgCharWidth.sizeAdjustPct + '%',
    });

    // Subset Pretendard-Regular.ttf for the article page
    const articleCodepoints = collectArticleCodepoints();
    const pretendardBytes = readFileSync(path.join(FONTS_DIR, 'Pretendard-Regular.ttf'));
    const tSub0 = performance.now();
    const articleSfnt = skeravarWasm.subset_and_instance(pretendardBytes, articleCodepoints, false, '');
    const articleSubsetMs = Number((performance.now() - tSub0).toFixed(2));
    const tWoff0 = performance.now();
    const articleWoff2 = await wawoff2.compress(articleSfnt);
    const articleWoff2Ms = Number((performance.now() - tWoff0).toFixed(2));
    const articleWoff2Name = 'pretendard-article.woff2';
    writeFileSync(path.join(OUT_DIR, articleWoff2Name), articleWoff2);
    console.log(
      `  Article subset: ${articleCodepoints.length} codepoints -> ${articleSfnt.length} B SFNT (${articleSubsetMs} ms) -> ${articleWoff2.length} B WOFF2 (${articleWoff2Ms} ms)`,
    );

    const fontUrlDelayed = `/fonts/${articleWoff2Name}?delay=${FONT_DELAY_MS}`;
    const generatedCssSamples = {
      appleHangul: generateFallbackCss({
        webfontFamily: 'Pretendard',
        webfontUrl: fontUrlDelayed,
        fallbackFamilyName: 'Pretendard Fallback Hangul',
        localSrcNames: ['Apple SD Gothic Neo Regular', 'Apple SD Gothic Neo'],
        metrics: appleStrategies.hangul,
      }),
      appleLatin: generateFallbackCss({
        webfontFamily: 'Pretendard',
        webfontUrl: fontUrlDelayed,
        fallbackFamilyName: 'Pretendard Fallback Latin',
        localSrcNames: ['Apple SD Gothic Neo Regular', 'Apple SD Gothic Neo'],
        metrics: appleStrategies.latin,
      }),
      appleMixed: generateFallbackCss({
        webfontFamily: 'Pretendard',
        webfontUrl: fontUrlDelayed,
        fallbackFamilyName: 'Pretendard Fallback Mixed',
        localSrcNames: ['Apple SD Gothic Neo Regular', 'Apple SD Gothic Neo'],
        metrics: appleStrategies.mixed_ko_en,
      }),
      arialLatin: generateFallbackCss({
        webfontFamily: 'Pretendard',
        webfontUrl: fontUrlDelayed,
        fallbackFamilyName: 'Pretendard Fallback Arial Latin',
        localSrcNames: ['Arial'],
        metrics: arialStrategies.latin,
      }),
      arialNaiveOs2: generateFallbackCss({
        webfontFamily: 'Pretendard',
        webfontUrl: fontUrlDelayed,
        fallbackFamilyName: 'Pretendard Fallback Arial Naive',
        localSrcNames: ['Arial'],
        metrics: arialStrategies.os2_xAvgCharWidth,
      }),
    };

    const webfontOnlyCss = [
      `@font-face {`,
      `  font-family: 'Pretendard';`,
      `  src: url('${fontUrlDelayed}') format('woff2');`,
      `  font-weight: 400;`,
      `  font-style: normal;`,
      `  font-display: swap;`,
      `}`,
    ].join('\n');

    const clsCaseDefs = [
      { id: 'case-a-plain-apple', title: 'Case A: Plain Apple SD Gothic Neo', stack: `'Pretendard', 'Apple SD Gothic Neo', sans-serif`, css: webfontOnlyCss },
      { id: 'case-b-apple-hangul', title: 'Case B: Apple SD Gothic Neo (Hangul-weighted)', stack: `'Pretendard', 'Pretendard Fallback Hangul', sans-serif`, css: generatedCssSamples.appleHangul },
      { id: 'case-b-apple-latin', title: 'Case B-Latin: Apple SD Gothic Neo (Latin-weighted)', stack: `'Pretendard', 'Pretendard Fallback Latin', sans-serif`, css: generatedCssSamples.appleLatin },
      { id: 'case-b-apple-mixed', title: 'Case B-Mixed: Apple SD Gothic Neo (Mixed Ko/En)', stack: `'Pretendard', 'Pretendard Fallback Mixed', sans-serif`, css: generatedCssSamples.appleMixed },
      { id: 'case-c-plain-arial', title: 'Case C: Plain Arial', stack: `'Pretendard', 'Arial', sans-serif`, css: webfontOnlyCss },
      { id: 'case-d-arial-latin', title: 'Case D: Arial (skrifa Latin-weighted)', stack: `'Pretendard', 'Pretendard Fallback Arial Latin', sans-serif`, css: generatedCssSamples.arialLatin },
      { id: 'case-d-arial-naive', title: 'Case D-Naive: Arial (OS/2 xAvgCharWidth)', stack: `'Pretendard', 'Pretendard Fallback Arial Naive', sans-serif`, css: generatedCssSamples.arialNaiveOs2 },
    ];

    const clsPages = new Map();
    for (const lh of ['normal', '1.6']) {
      for (const c of clsCaseDefs) {
        clsPages.set(
          `${c.id}|${lh}`,
          buildClsHtml({ title: `${c.title} (lh=${lh})`, fontFamilyStack: c.stack, styleCss: c.css, lineHeight: lh }),
        );
      }
    }

    const started = await startServer({ outDir: OUT_DIR, clsPages });
    server = started.server;
    const baseUrl = started.baseUrl;

    console.log('\n=== Sanity checking local() font resolution in Chrome ===');
    const localSanity = await runLocalFontSanityCheck(browser, baseUrl);
    for (const s of localSanity) {
      console.log(`  ${s.label}: plain=${s.plainWidth} local=${s.localWidth} serif=${s.serifWidth} matchesPlain=${s.matchesPlain}`);
    }

    console.log('\n=== Running Real Chrome FOUT CLS Measurements (400ms delay) ===');
    const clsMeasurements = {};
    for (const lh of ['normal', '1.6']) {
      clsMeasurements[lh] = {};
      console.log(`  -- line-height: ${lh} --`);
      for (const c of clsCaseDefs) {
        const res = await runClsCase(browser, baseUrl, c.id, lh);
        clsMeasurements[lh][c.id] = res;
        console.log(
          `    ${c.id}: CLS=${res.clsScore} shifts=${res.shiftEntryCount} h=${res.articleHeightBeforePx}->${res.articleHeightAfterPx} (Δ=${res.articleHeightDeltaPx}px) wrapChanges=${res.paragraphsWithLineWrapChange}/${res.totalParagraphs} webBefore=${res.webfontLoadedBeforeMeasure} webAfter=${res.webfontLoadedAfter}`,
        );
      }
    }

    const computeReductions = (lhObj) => {
      const pct = (base, next) => (base > 0 ? Number((((base - next) / base) * 100).toFixed(2)) : null);
      const a = lhObj['case-a-plain-apple'];
      const c = lhObj['case-c-plain-arial'];
      return {
        appleHangulVsPlain: {
          clsReductionPct: pct(a.clsScore, lhObj['case-b-apple-hangul'].clsScore),
          heightDeltaReductionPct: pct(a.articleHeightAbsDeltaPx, lhObj['case-b-apple-hangul'].articleHeightAbsDeltaPx),
        },
        appleLatinVsPlain: {
          clsReductionPct: pct(a.clsScore, lhObj['case-b-apple-latin'].clsScore),
          heightDeltaReductionPct: pct(a.articleHeightAbsDeltaPx, lhObj['case-b-apple-latin'].articleHeightAbsDeltaPx),
        },
        appleMixedVsPlain: {
          clsReductionPct: pct(a.clsScore, lhObj['case-b-apple-mixed'].clsScore),
          heightDeltaReductionPct: pct(a.articleHeightAbsDeltaPx, lhObj['case-b-apple-mixed'].articleHeightAbsDeltaPx),
        },
        arialLatinVsPlain: {
          clsReductionPct: pct(c.clsScore, lhObj['case-d-arial-latin'].clsScore),
          heightDeltaReductionPct: pct(c.articleHeightAbsDeltaPx, lhObj['case-d-arial-latin'].articleHeightAbsDeltaPx),
        },
        arialNaiveVsPlain: {
          clsReductionPct: pct(c.clsScore, lhObj['case-d-arial-naive'].clsScore),
          heightDeltaReductionPct: pct(c.articleHeightAbsDeltaPx, lhObj['case-d-arial-naive'].articleHeightAbsDeltaPx),
        },
      };
    };

    // ------------------------------------------------------------------
    // PART C: Task 3 Variable Font Instancing (skera vs skeravar)
    // ------------------------------------------------------------------
    console.log('\n=== Part C: Variable Font Instancing (PretendardVariable.ttf) ===');
    const skera010Evidence = inspectSkera010Evidence();
    console.log('  skera 0.10.0 supportsInstancing:', skera010Evidence.supportsInstancing, 'matches:', skera010Evidence.todoMatches?.length);

    const codepoints500 = build500Codepoints();
    const pvBytes = readFileSync(path.join(FONTS_DIR, 'PretendardVariable.ttf'));
    const pvVariants = [];
    const chromeVerifyPage = await browser.newPage();
    const pvFull400Pngs = {};

    const specs = [
      { id: 'full-var', charset: 'full', keepAll: true, spec: '', mode: 'Full variable (wght 100..900)' },
      { id: 'full-partial-400-700', charset: 'full', keepAll: true, spec: 'wght=400:700', mode: 'Partial (wght=400:700)' },
      { id: 'full-static-400', charset: 'full', keepAll: true, spec: 'wght=400', mode: 'Static pin (wght=400)' },
      { id: 'sub500-var', charset: 'subset500', keepAll: false, spec: '', mode: 'Full variable (wght 100..900)' },
      { id: 'sub500-partial-400-700', charset: 'subset500', keepAll: false, spec: 'wght=400:700', mode: 'Partial (wght=400:700)' },
      { id: 'sub500-static-400', charset: 'subset500', keepAll: false, spec: 'wght=400', mode: 'Static pin (wght=400)' },
    ];

    const baseBytesByCharset = {};

    for (const s of specs) {
      const t0 = performance.now();
      const outSfnt = skeravarWasm.subset_and_instance(
        pvBytes,
        s.keepAll ? new Uint32Array(0) : codepoints500,
        s.keepAll,
        s.spec,
      );
      const subsetInstanceMs = Number((performance.now() - t0).toFixed(2));
      const ttfName = `pv-${s.id}.ttf`;
      const woff2Name = `pv-${s.id}.woff2`;
      writeFileSync(path.join(OUT_DIR, ttfName), outSfnt);

      const tW = performance.now();
      const outWoff2 = await wawoff2.compress(outSfnt);
      const wawoff2Ms = Number((performance.now() - tW).toFixed(2));
      writeFileSync(path.join(OUT_DIR, woff2Name), outWoff2);

      if (!baseBytesByCharset[s.charset]) {
        baseBytesByCharset[s.charset] = { sfnt: outSfnt.length, woff2: outWoff2.length };
      }

      const tables = parseSfntTables(outSfnt);
      const outMeta = JSON.parse(metadataWasm.extract_metadata(outSfnt, 0));

      const chromeCheck = await verifyFontWeightsInChrome(browser, baseUrl, woff2Name, '100 900');

      let staticVsFull400 = null;
      if (s.spec === '') {
        pvFull400Pngs[s.charset] = { canvas: chromeCheck.png400Canvas, dom: chromeCheck.png400Dom };
      } else if (s.spec === 'wght=400' && pvFull400Pngs[s.charset] && chromeCheck.png400Canvas) {
        const dc = await diffPngBuffers(chromeVerifyPage, pvFull400Pngs[s.charset].canvas, chromeCheck.png400Canvas);
        const dd = await diffPngBuffers(chromeVerifyPage, pvFull400Pngs[s.charset].dom, chromeCheck.png400Dom);
        staticVsFull400 = {
          canvasDiffPixels: dc.diffPixels,
          canvasDiffRatio: dc.diffRatio,
          domDiffPixels: dd.diffPixels,
          domDiffRatio: dd.diffRatio,
        };
      }

      const { png400Canvas, png400Dom, ...chromeClean } = chromeCheck;
      const entry = {
        id: s.id,
        charset: s.charset,
        spec: s.spec || '(none)',
        mode: s.mode,
        originalBytes: pvBytes.length,
        sfntBytes: outSfnt.length,
        woff2Bytes: outWoff2.length,
        sfntReductionVsOriginalPct: pctReduction(pvBytes.length, outSfnt.length),
        woff2ReductionVsOriginalPct: pctReduction(pvBytes.length, outWoff2.length),
        sfntReductionVsFullVarPct: pctReduction(baseBytesByCharset[s.charset].sfnt, outSfnt.length),
        woff2ReductionVsFullVarPct: pctReduction(baseBytesByCharset[s.charset].woff2, outWoff2.length),
        subsetInstanceMs,
        wawoff2Ms,
        tables: tables.tables,
        hasFvar: tables.tables.includes('fvar'),
        hasGvar: tables.tables.includes('gvar'),
        hasAvar: tables.tables.includes('avar'),
        hasHvar: tables.tables.includes('HVAR'),
        hasMvar: tables.tables.includes('MVAR'),
        glyphCount: outMeta.glyphCount,
        postFvar: outMeta.fvar,
        chrome: chromeClean,
        staticVsFull400,
      };
      pvVariants.push(entry);

      const inks = chromeClean.weights
        ? `200:${chromeClean.weights[200].canvasInk} 400:${chromeClean.weights[400].canvasInk} 700:${chromeClean.weights[700].canvasInk} 900:${chromeClean.weights[900].canvasInk}`
        : 'ERR';
      console.log(
        `  ${s.id}: TTF=${outSfnt.length} B (${entry.sfntReductionVsFullVarPct}% vs var) WOFF2=${outWoff2.length} B (${entry.woff2ReductionVsFullVarPct}% vs var) inst=${subsetInstanceMs}ms woff2=${wawoff2Ms}ms OTS=${chromeClean.otsClean} fvar=${entry.hasFvar} inks=[${inks}]`,
      );
      if (chromeClean.pairwiseCanvas) {
        console.log(
          `    diffs(canvas): 200v400=${chromeClean.pairwiseCanvas['200_vs_400']?.diffPixels} 400v700=${chromeClean.pairwiseCanvas['400_vs_700']?.diffPixels} 700v900=${chromeClean.pairwiseCanvas['700_vs_900']?.diffPixels}`,
        );
      }
      if (staticVsFull400) {
        console.log(
          `    static400 vs fullVar400: canvasDiff=${staticVsFull400.canvasDiffPixels} domDiff=${staticVsFull400.domDiffPixels}`,
        );
      }
    }

    // ------------------------------------------------------------------
    // PART D: SourceHanSansKR-VF.otf (CFF2 VF) in skeravar
    // ------------------------------------------------------------------
    console.log('\n=== Part D: CFF2 Variable Font Test (SourceHanSansKR-VF.otf, 500-char subset) ===');
    const shsBytes = readFileSync(path.join(FONTS_DIR, 'SourceHanSansKR-VF.otf'));
    const cff2Variants = [];
    const shsSpecs = [
      { id: 'shs-sub500-var', spec: '', mode: 'Full variable (none)' },
      { id: 'shs-sub500-partial-400-700', spec: 'wght=400:700', mode: 'Partial (wght=400:700)' },
      { id: 'shs-sub500-static-400', spec: 'wght=400', mode: 'Static pin (wght=400)' },
    ];
    let shsBase = null;
    for (const s of shsSpecs) {
      try {
        const t0 = performance.now();
        const outSfnt = skeravarWasm.subset_and_instance(shsBytes, codepoints500, false, s.spec);
        const subsetInstanceMs = Number((performance.now() - t0).toFixed(2));
        const otfName = `${s.id}.otf`;
        const woff2Name = `${s.id}.woff2`;
        writeFileSync(path.join(OUT_DIR, otfName), outSfnt);

        const tW = performance.now();
        const outWoff2 = await wawoff2.compress(outSfnt);
        const wawoff2Ms = Number((performance.now() - tW).toFixed(2));
        writeFileSync(path.join(OUT_DIR, woff2Name), outWoff2);

        if (!shsBase) shsBase = { sfnt: outSfnt.length, woff2: outWoff2.length };
        const tables = parseSfntTables(outSfnt);
        let postFvar = null;
        let metadataError = null;
        try {
          const outMeta = JSON.parse(metadataWasm.extract_metadata(outSfnt, 0));
          postFvar = outMeta.fvar;
        } catch (err) {
          metadataError = String(err);
        }

        const chromeCheck = await verifyFontWeightsInChrome(browser, baseUrl, woff2Name, '100 900');
        const { png400Canvas, png400Dom, ...chromeClean } = chromeCheck;
        const entry = {
          id: s.id,
          spec: s.spec || '(none)',
          mode: s.mode,
          status: 'ok',
          originalBytes: shsBytes.length,
          sfntBytes: outSfnt.length,
          woff2Bytes: outWoff2.length,
          sfntReductionVsFullVarPct: pctReduction(shsBase.sfnt, outSfnt.length),
          woff2ReductionVsFullVarPct: pctReduction(shsBase.woff2, outWoff2.length),
          subsetInstanceMs,
          wawoff2Ms,
          tables: tables.tables,
          hasCff2: tables.tables.includes('CFF2'),
          hasFvar: tables.tables.includes('fvar'),
          hasAvar: tables.tables.includes('avar'),
          hasHvar: tables.tables.includes('HVAR'),
          postFvar,
          metadataError,
          chrome: chromeClean,
        };
        cff2Variants.push(entry);
        const inks = chromeClean.weights
          ? `200:${chromeClean.weights[200].canvasInk} 400:${chromeClean.weights[400].canvasInk} 700:${chromeClean.weights[700].canvasInk} 900:${chromeClean.weights[900].canvasInk}`
          : 'ERR';
        console.log(
          `  ${s.id}: OTF=${outSfnt.length} B WOFF2=${outWoff2.length} B CFF2=${entry.hasCff2} fvar=${entry.hasFvar} avar=${entry.hasAvar} HVAR=${entry.hasHvar} OTS=${chromeClean.otsClean} load=${chromeClean.loadSucceeded} inks=[${inks}]`,
        );
        if (chromeClean.otsErrors.length > 0) console.log('    OTS errors:', chromeClean.otsErrors);
        if (chromeClean.loadError) console.log('    Load error:', chromeClean.loadError);
      } catch (err) {
        console.log(`  ${s.id}: FAILED -> ${String(err)}`);
        cff2Variants.push({
          id: s.id,
          spec: s.spec || '(none)',
          mode: s.mode,
          status: 'error',
          error: String(err),
        });
      }
    }

    await chromeVerifyPage.close();

    // Also capture npm package versions
    const pkgLock = readFileSync(path.join(SPIKE_DIR, 'pnpm-lock.yaml'), 'utf8');
    const getNpmVer = (name) => {
      const m = pkgLock.match(new RegExp(`${name}@([0-9]+\\.[0-9]+\\.[0-9]+)`));
      return m ? m[1] : null;
    };

    const results = {
      generatedAt: new Date().toISOString(),
      environment: {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        pnpm: execFileSync('pnpm', ['--version'], { encoding: 'utf8' }).trim(),
        chrome: chromeVersion,
        chromePath: CHROME_PATH,
        npmPackages: {
          'playwright-core': getNpmVer('playwright-core'),
          wawoff2: getNpmVer('wawoff2'),
        },
        ...wasmSizes.toolchain,
      },
      wasmBuilds: wasmSizes,
      task1Metadata: {
        corpusFonts: corpusMetadata,
        systemFallbacks: fallbackMetadata,
      },
      task2Cls: {
        delayMs: FONT_DELAY_MS,
        articleCodepointCount: articleCodepoints.length,
        articleSfntBytes: articleSfnt.length,
        articleWoff2Bytes: articleWoff2.length,
        articleSubsetMs,
        articleWoff2Ms,
        fallbackStrategies: {
          appleSdGothicNeo: appleStrategies,
          arial: arialStrategies,
        },
        generatedCss: generatedCssSamples,
        localFontSanityCheck: localSanity,
        measurements: clsMeasurements,
        reductions: {
          normal: computeReductions(clsMeasurements.normal),
          '1.6': computeReductions(clsMeasurements['1.6']),
        },
      },
      task3Instancing: {
        skera010Evidence,
        subset500CodepointCount: codepoints500.length,
        verifyText: VERIFY_TEXT,
        pretendardVariable: pvVariants,
        sourceHanSansKrVfCff2: cff2Variants,
      },
    };

    writeFileSync(path.join(SPIKE_DIR, 'results.json'), JSON.stringify(results, null, 2) + '\n');
    console.log('\nSaved spikes/spike-3-metadata-instancing/results.json');
  } finally {
    if (server) server.close();
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
