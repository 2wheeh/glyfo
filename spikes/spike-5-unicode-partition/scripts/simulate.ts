import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSubsetChunkPlan,
  parseUnicodeRange,
  renderFontFaceCss,
  type SubsetChunkPlan,
} from '../src/chunk-plan.js';
import { extractMappedCodepoints } from '../src/cmap.js';
import {
  HANGUL_FREQUENCY_METHODOLOGY,
  HANGUL_SYLLABLE_END,
  HANGUL_SYLLABLE_START,
  getHangulTier,
} from '../src/hangul-freq.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPIKE_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(SPIKE_DIR, '../..');
const SAMPLES_DIR = path.join(SPIKE_DIR, 'samples');
const DATA_DIR = path.join(SPIKE_DIR, 'data');
const TMP_DIR = path.join(SPIKE_DIR, 'tmp');
const TMP_PKG_DIR = path.join(TMP_DIR, 'pkg');
const TMP_TARGET_DIR = path.join(TMP_DIR, 'target');
const TMP_CN_FONT_SPLIT_DIR = path.join(TMP_DIR, 'cn-font-split');

const SPIKE1_CRATE_DIR = path.join(REPO_ROOT, 'spikes/spike-1-wasm-ots/crate');
const FIXTURES_DIR = '/Users/wonhee/Projects/2wheeh/skera-wasm/.fixtures/fonts';
const PRETENDARD_TTF = path.join(FIXTURES_DIR, 'Pretendard-Regular.ttf');
const NOTO_OTF = path.join(FIXTURES_DIR, 'NotoSansCJKkr-Regular.otf');

const GOOGLE_FONTS_URL =
  'https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400&display=swap';
const CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface SkeraWasmModule {
  subset(fontBytes: Uint8Array, codepoints: Uint32Array): Uint8Array;
}

interface Wawoff2Module {
  compress(buffer: Uint8Array): Promise<Uint8Array>;
}

interface ParsedCssSlice {
  index: number;
  comment: string | null;
  url: string;
  unicodeRange: string;
  codepoints: number[];
  bytes?: number;
}

interface StatsSummary {
  mean: number;
  median: number;
  p90: number;
  min: number;
  max: number;
}

interface RegressionResult {
  block: string;
  sourceFont: string;
  note: string;
  points: Array<{ glyphCount: number; sfntBytes: number; woff2Bytes: number }>;
  overheadBytes: number;
  bytesPerGlyph: number;
  r2: number;
  maeBytes: number;
  mapePct: number;
}

type CalibBlock = 'ascii-latin' | 'hangul' | 'kana' | 'symbols-jamo';

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isControlChar(cp: number): boolean {
  return cp < 0x20 || (cp >= 0x7f && cp <= 0x9f);
}

function classifyCalibrationBlock(cp: number): CalibBlock {
  if (cp <= 0x052f || (cp >= 0x1d00 && cp <= 0x1fff) || (cp >= 0x2c60 && cp <= 0x2c7f) || (cp >= 0xa720 && cp <= 0xa7ff)) {
    return 'ascii-latin';
  }
  if (cp >= HANGUL_SYLLABLE_START && cp <= HANGUL_SYLLABLE_END) {
    return 'hangul';
  }
  if ((cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff)) {
    return 'kana';
  }
  return 'symbols-jamo';
}

function classifySampleScript(cp: number): string {
  if (cp <= 0x007f) return 'ascii';
  if (cp >= HANGUL_SYLLABLE_START && cp <= HANGUL_SYLLABLE_END) return 'hangulSyllable';
  if ((cp >= 0x3130 && cp <= 0x318f) || (cp >= 0x1100 && cp <= 0x11ff)) return 'hangulJamo';
  if (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2fa1f)
  ) {
    return 'hanja';
  }
  if ((cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff)) return 'kana';
  if ((cp >= 0x3000 && cp <= 0x303f) || (cp >= 0xff00 && cp <= 0xffef)) return 'cjkPunctFullwidth';
  return 'punctSymbolsOther';
}

function summarizeNumbers(values: readonly number[]): StatsSummary {
  if (values.length === 0) {
    return { mean: 0, median: 0, p90: 0, min: 0, max: 0 };
  }
  const sorted = values.slice().sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const percentile = (p: number): number => {
    if (sorted.length === 1) return sorted[0];
    const idx = p * (sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    const frac = idx - lo;
    return sorted[lo] * (1 - frac) + sorted[hi] * frac;
  };
  return {
    mean: round(sum / sorted.length, 2),
    median: round(percentile(0.5), 2),
    p90: round(percentile(0.9), 2),
    min: round(sorted[0], 2),
    max: round(sorted[sorted.length - 1], 2),
  };
}

function computeLinearRegression(
  xs: readonly number[],
  ys: readonly number[],
): { intercept: number; slope: number; r2: number; mae: number; mapePct: number } {
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - meanX) * (ys[i] - meanY);
    den += (xs[i] - meanX) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  const intercept = meanY - slope * meanX;

  let ssRes = 0;
  let ssTot = 0;
  let absErr = 0;
  let absPctErr = 0;
  for (let i = 0; i < n; i++) {
    const pred = intercept + slope * xs[i];
    const err = ys[i] - pred;
    ssRes += err * err;
    ssTot += (ys[i] - meanY) ** 2;
    absErr += Math.abs(err);
    absPctErr += ys[i] > 0 ? Math.abs(err) / ys[i] : 0;
  }
  const r2 = ssTot === 0 ? 1 : 1 - ssRes / ssTot;
  return {
    intercept,
    slope,
    r2,
    mae: absErr / n,
    mapePct: (absPctErr / n) * 100,
  };
}

function computePredictionAccuracy(
  actuals: readonly number[],
  predictions: readonly number[],
): { count: number; r2: number; maeBytes: number; mapePct: number; maxErrorPct: number; totalActualKb: number; totalPredKb: number; ratioPredToActual: number } {
  const n = actuals.length;
  const meanY = actuals.reduce((a, b) => a + b, 0) / n;
  let ssRes = 0;
  let ssTot = 0;
  let absErr = 0;
  let absPctErr = 0;
  let maxErrorPct = 0;
  let sumActual = 0;
  let sumPred = 0;

  for (let i = 0; i < n; i++) {
    const y = actuals[i];
    const p = predictions[i];
    const err = y - p;
    ssRes += err * err;
    ssTot += (y - meanY) ** 2;
    absErr += Math.abs(err);
    const pct = y > 0 ? (Math.abs(err) / y) * 100 : 0;
    absPctErr += pct;
    if (pct > maxErrorPct) maxErrorPct = pct;
    sumActual += y;
    sumPred += p;
  }

  return {
    count: n,
    r2: round(ssTot === 0 ? 1 : 1 - ssRes / ssTot, 4),
    maeBytes: round(absErr / n, 1),
    mapePct: round(absPctErr / n, 2),
    maxErrorPct: round(maxErrorPct, 2),
    totalActualKb: round(sumActual / 1024, 2),
    totalPredKb: round(sumPred / 1024, 2),
    ratioPredToActual: round(sumActual > 0 ? sumPred / sumActual : 0, 4),
  };
}

function ensureSkeraWasm(): SkeraWasmModule {
  const jsPath = path.join(TMP_PKG_DIR, 'skera_wasm_spike.js');
  if (!fs.existsSync(jsPath)) {
    fs.mkdirSync(TMP_DIR, { recursive: true });
    console.log('[build] Building skera WASM from spike-1 crate into tmp/pkg (locked)...');
    const res = spawnSync(
      'wasm-pack',
      [
        'build',
        SPIKE1_CRATE_DIR,
        '--target',
        'nodejs',
        '--release',
        '--out-dir',
        TMP_PKG_DIR,
        '--',
        '--locked',
      ],
      {
        cwd: SPIKE_DIR,
        env: {
          ...process.env,
          CARGO_TARGET_DIR: TMP_TARGET_DIR,
        },
        stdio: 'inherit',
      },
    );
    if (res.status !== 0) {
      throw new Error(`wasm-pack build failed with exit code ${String(res.status)}`);
    }
  } else {
    console.log('[build] Reusing existing tmp/pkg/skera_wasm_spike.js');
  }
  return require(jsPath) as SkeraWasmModule;
}

function parseFontFaceCss(cssText: string): ParsedCssSlice[] {
  const slices: ParsedCssSlice[] = [];
  const blockRe = /(?:\/\*\s*([^*]+?)\s*\*\/\s*)?@font-face\s*\{([\s\S]*?)\}/g;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = blockRe.exec(cssText)) !== null) {
    const comment = match[1]?.trim() || null;
    const body = match[2];
    const urlMatch = body.match(/url\(\s*['"]?([^'")]+)['"]?\s*\)/);
    const urMatch = body.match(/unicode-range:\s*([^;]+);/i);
    if (!urlMatch || !urMatch) {
      continue;
    }
    const url = urlMatch[1].trim();
    const unicodeRange = urMatch[1].trim();
    const codepoints = parseUnicodeRange(unicodeRange);
    slices.push({
      index: index++,
      comment,
      url,
      unicodeRange,
      codepoints,
    });
  }

  return slices;
}

function countScripts(codepoints: readonly number[]): Record<string, number> {
  const counts: Record<string, number> = {
    ascii: 0,
    hangulSyllable: 0,
    hangulJamo: 0,
    hanja: 0,
    kana: 0,
    cjkPunctFullwidth: 0,
    punctSymbolsOther: 0,
  };
  for (const cp of codepoints) {
    counts[classifySampleScript(cp)]++;
  }
  return counts;
}

function buildEvenSample(sortedPool: readonly number[], size: number): number[] {
  const target = Math.min(size, sortedPool.length);
  if (target === sortedPool.length) return sortedPool.slice();
  const out: number[] = [];
  for (let i = 0; i < target; i++) {
    out.push(sortedPool[Math.floor((i * sortedPool.length) / target)]);
  }
  return out;
}

async function measureChunkWoff2(
  skera: SkeraWasmModule,
  wawoff2: Wawoff2Module,
  fontBytes: Uint8Array,
  codepoints: readonly number[],
): Promise<{ sfntBytes: number; woff2Bytes: number }> {
  const sfnt = skera.subset(fontBytes, new Uint32Array(codepoints));
  const woff2 = await wawoff2.compress(sfnt);
  return { sfntBytes: sfnt.byteLength, woff2Bytes: woff2.byteLength };
}

function predictChunkBytes(
  codepoints: readonly number[],
  models: Record<CalibBlock, RegressionResult>,
): number {
  const n = codepoints.length;
  if (n === 0) return 0;
  const counts: Record<CalibBlock, number> = {
    'ascii-latin': 0,
    hangul: 0,
    kana: 0,
    'symbols-jamo': 0,
  };
  for (const cp of codepoints) {
    counts[classifyCalibrationBlock(cp)]++;
  }
  let weightedOverhead = 0;
  let glyphBytes = 0;
  for (const [blk, cnt] of Object.entries(counts) as Array<[CalibBlock, number]>) {
    if (cnt === 0) continue;
    const m = models[blk];
    weightedOverhead += (cnt / n) * m.overheadBytes;
    glyphBytes += cnt * m.bytesPerGlyph;
  }
  return weightedOverhead + glyphBytes;
}

interface StrategyChunk {
  id: string;
  group: string;
  codepoints: number[];
  codepointSet: Set<number>;
  woff2Bytes: number;
}

interface SampleEvaluation {
  sample: string;
  triggeredChunks: number;
  triggeredChunkIds: string[];
  transferredBytes: number;
  transferredKb: number;
  usefulGlyphs: number;
  fetchedGlyphs: number;
  efficiencyPct: number;
  overfetchRatio: number;
  uncoveredMappedGlyphs: number;
}

interface StrategyResult {
  name: string;
  description: string;
  sizeSource: string;
  totalChunks: number;
  totalBuildBytes: number;
  totalBuildKb: number;
  cssBytes: number;
  cssKb: number;
  perSample: SampleEvaluation[];
  summary: {
    triggeredChunks: StatsSummary;
    transferredKb: StatsSummary;
    efficiencyPct: StatsSummary;
    overfetchRatio: StatsSummary;
  };
}

/**
 * Simulate browser `@font-face` matching under CSS Fonts Level 4 reverse-order
 * rule: iterate declared chunks from LAST to FIRST and assign each mapped sample
 * codepoint to the first matching chunk.
 */
function evaluateStrategy(
  name: string,
  description: string,
  sizeSource: string,
  cssText: string,
  chunks: readonly StrategyChunk[],
  samples: readonly {
    name: string;
    mappedCodepoints: number[];
  }[],
): StrategyResult {
  const totalBuildBytes = chunks.reduce((acc, c) => acc + c.woff2Bytes, 0);
  const cssBytes = Buffer.byteLength(cssText, 'utf8');

  const perSample: SampleEvaluation[] = samples.map((sample) => {
    const triggeredIndices = new Set<number>();
    let uncoveredMappedGlyphs = 0;

    for (const cp of sample.mappedCodepoints) {
      let matched = false;
      for (let i = chunks.length - 1; i >= 0; i--) {
        if (chunks[i].codepointSet.has(cp)) {
          triggeredIndices.add(i);
          matched = true;
          break;
        }
      }
      if (!matched) {
        uncoveredMappedGlyphs++;
      }
    }

    const sortedTriggered = Array.from(triggeredIndices).sort((a, b) => a - b);
    let transferredBytes = 0;
    let fetchedGlyphs = 0;
    for (const idx of sortedTriggered) {
      transferredBytes += chunks[idx].woff2Bytes;
      fetchedGlyphs += chunks[idx].codepoints.length;
    }
    const usefulGlyphs = sample.mappedCodepoints.length - uncoveredMappedGlyphs;
    const efficiencyPct = fetchedGlyphs > 0 ? (usefulGlyphs / fetchedGlyphs) * 100 : 100;
    const overfetchRatio = usefulGlyphs > 0 ? fetchedGlyphs / usefulGlyphs : 1;

    return {
      sample: sample.name,
      triggeredChunks: sortedTriggered.length,
      triggeredChunkIds: sortedTriggered.map((i) => chunks[i].id),
      transferredBytes,
      transferredKb: round(transferredBytes / 1024, 2),
      usefulGlyphs,
      fetchedGlyphs,
      efficiencyPct: round(efficiencyPct, 2),
      overfetchRatio: round(overfetchRatio, 2),
      uncoveredMappedGlyphs,
    };
  });

  return {
    name,
    description,
    sizeSource,
    totalChunks: chunks.length,
    totalBuildBytes,
    totalBuildKb: round(totalBuildBytes / 1024, 2),
    cssBytes,
    cssKb: round(cssBytes / 1024, 2),
    perSample,
    summary: {
      triggeredChunks: summarizeNumbers(perSample.map((s) => s.triggeredChunks)),
      transferredKb: summarizeNumbers(perSample.map((s) => s.transferredKb)),
      efficiencyPct: summarizeNumbers(perSample.map((s) => s.efficiencyPct)),
      overfetchRatio: summarizeNumbers(perSample.map((s) => s.overfetchRatio)),
    },
  };
}

function getVersion(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8' }).trim();
  } catch {
    return 'unavailable';
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(TMP_DIR, { recursive: true });

  const skera = ensureSkeraWasm();
  const wawoff2 = require('wawoff2') as Wawoff2Module;

  console.log('[font] Reading Pretendard-Regular.ttf...');
  const pretendardBytes = new Uint8Array(fs.readFileSync(PRETENDARD_TTF));
  const pretendardMapped = extractMappedCodepoints(pretendardBytes);
  if (pretendardMapped.length !== 14336) {
    throw new Error(
      `Expected 14,336 mapped codepoints in Pretendard-Regular.ttf, got ${pretendardMapped.length}`,
    );
  }
  const pretendardSet = new Set(pretendardMapped);

  // -------------------------------------------------------------------------
  // 1. Load & analyze 10 Korean web text samples
  // -------------------------------------------------------------------------
  console.log('[samples] Analyzing 10 Korean web text samples...');
  const sampleFiles = fs
    .readdirSync(SAMPLES_DIR)
    .filter((f) => f.endsWith('.txt'))
    .sort();
  if (sampleFiles.length !== 10) {
    throw new Error(`Expected 10 sample files, found ${sampleFiles.length}`);
  }

  const samples = sampleFiles.map((fileName) => {
    const raw = fs.readFileSync(path.join(SAMPLES_DIR, fileName), 'utf8');
    const allChars = Array.from(raw);
    const nonControlChars = allChars.filter((ch) => !isControlChar(ch.codePointAt(0)!));
    const uniqueSet = new Set<number>();
    for (const ch of nonControlChars) {
      uniqueSet.add(ch.codePointAt(0)!);
    }
    const uniqueCodepoints = Array.from(uniqueSet).sort((a, b) => a - b);
    const mappedCodepoints = uniqueCodepoints.filter((cp) => pretendardSet.has(cp));
    const unmappedCodepoints = uniqueCodepoints.filter((cp) => !pretendardSet.has(cp));

    let hangulTokens = 0;
    let hangulTokensTier1 = 0;
    let hangulTokensKsx = 0;
    let hangulUnique = 0;
    let hangulUniqueTier1 = 0;
    let hangulUniqueKsx = 0;
    let hangulUniqueExtended = 0;

    for (const ch of nonControlChars) {
      const cp = ch.codePointAt(0)!;
      const tier = getHangulTier(cp);
      if (tier) {
        hangulTokens++;
        if (tier === 'hangul-ksx1001-high') hangulTokensTier1++;
        if (tier !== 'hangul-extended') hangulTokensKsx++;
      }
    }
    for (const cp of uniqueCodepoints) {
      const tier = getHangulTier(cp);
      if (tier) {
        hangulUnique++;
        if (tier === 'hangul-ksx1001-high') hangulUniqueTier1++;
        if (tier !== 'hangul-extended') hangulUniqueKsx++;
        else hangulUniqueExtended++;
      }
    }

    return {
      name: fileName.replace(/\.txt$/, ''),
      fileName,
      totalChars: allChars.length,
      nonControlChars: nonControlChars.length,
      uniqueCodepointsCount: uniqueCodepoints.length,
      mappedUniqueCodepointsCount: mappedCodepoints.length,
      unmappedUniqueCodepointsCount: unmappedCodepoints.length,
      unmappedPreview: unmappedCodepoints.slice(0, 20).map((cp) => String.fromCodePoint(cp)).join(''),
      scriptBreakdownUnique: countScripts(uniqueCodepoints),
      hangulCoverage: {
        tokenCount: hangulTokens,
        uniqueCount: hangulUnique,
        uniqueExtendedCount: hangulUniqueExtended,
        tier1TokenPct: hangulTokens > 0 ? round((hangulTokensTier1 / hangulTokens) * 100, 1) : 0,
        ksx1001TokenPct: hangulTokens > 0 ? round((hangulTokensKsx / hangulTokens) * 100, 1) : 0,
        tier1UniquePct: hangulUnique > 0 ? round((hangulUniqueTier1 / hangulUnique) * 100, 1) : 0,
        ksx1001UniquePct: hangulUnique > 0 ? round((hangulUniqueKsx / hangulUnique) * 100, 1) : 0,
      },
      mappedCodepoints,
    };
  });

  // -------------------------------------------------------------------------
  // 2. Baseline A: Live Google Fonts Noto Sans KR
  // -------------------------------------------------------------------------
  console.log('[baseline-a] Fetching live Google Fonts Noto Sans KR CSS...');
  const gfRes = await fetch(GOOGLE_FONTS_URL, {
    headers: { 'User-Agent': CHROME_UA },
  });
  if (!gfRes.ok) {
    throw new Error(`Google Fonts fetch failed: ${gfRes.status} ${gfRes.statusText}`);
  }
  const googleCss = await gfRes.text();
  if (!googleCss.includes('@font-face') || !googleCss.includes('unicode-range') || !googleCss.includes('.woff2')) {
    throw new Error('Google Fonts response missing @font-face / unicode-range / woff2 entries');
  }
  const googleRawSlices = parseFontFaceCss(googleCss);
  const googleCoveredSet = new Set<number>();
  const googleProjectedSlices: Array<{
    index: number;
    comment: string | null;
    url: string;
    unicodeRange: string;
    originalCount: number;
    pretendardOverlapCount: number;
    pretendardCodepoints: number[];
    skipped: boolean;
    scriptBreakdown: Record<string, number>;
  }> = [];

  for (const slice of googleRawSlices) {
    const overlap = slice.codepoints.filter((cp) => pretendardSet.has(cp));
    for (const cp of overlap) googleCoveredSet.add(cp);
    googleProjectedSlices.push({
      index: slice.index,
      comment: slice.comment,
      url: slice.url,
      unicodeRange: slice.unicodeRange,
      originalCount: slice.codepoints.length,
      pretendardOverlapCount: overlap.length,
      pretendardCodepoints: overlap,
      skipped: overlap.length === 0,
      scriptBreakdown: countScripts(slice.codepoints),
    });
  }

  const googleActiveSlices = googleProjectedSlices.filter((s) => !s.skipped);
  const googleSkippedSlices = googleProjectedSlices.filter((s) => s.skipped);
  const pretendardUncoveredByGoogle = pretendardMapped.filter((cp) => !googleCoveredSet.has(cp));

  fs.writeFileSync(
    path.join(DATA_DIR, 'google-fonts-kr-ranges.json'),
    `${JSON.stringify(
      {
        fetchedAt: new Date().toISOString(),
        url: GOOGLE_FONTS_URL,
        userAgent: CHROME_UA,
        totalGoogleSlices: googleRawSlices.length,
        activePretendardSlices: googleActiveSlices.length,
        skippedEmptySlices: googleSkippedSlices.length,
        pretendardCodepointsCovered: googleCoveredSet.size,
        pretendardCodepointsUncovered: pretendardUncoveredByGoogle.length,
        slices: googleProjectedSlices.map(({ pretendardCodepoints, ...rest }) => ({
          ...rest,
          pretendardCodepointsHex: pretendardCodepoints.map((cp) =>
            cp.toString(16).toUpperCase().padStart(4, '0'),
          ),
        })),
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `[baseline-a] Saved ${googleRawSlices.length} Google slices (${googleActiveSlices.length} active on Pretendard, ${googleSkippedSlices.length} skipped, ${pretendardUncoveredByGoogle.length} Pretendard cps uncovered)`,
  );

  // -------------------------------------------------------------------------
  // 3. Baseline B: cn-font-split v8 actual build
  // -------------------------------------------------------------------------
  console.log('[baseline-b] Running cn-font-split v8 on Pretendard-Regular.ttf...');
  fs.rmSync(TMP_CN_FONT_SPLIT_DIR, { recursive: true, force: true });
  fs.mkdirSync(TMP_CN_FONT_SPLIT_DIR, { recursive: true });
  const cnPkg = JSON.parse(
    fs.readFileSync(path.join(SPIKE_DIR, 'node_modules/cn-font-split/package.json'), 'utf8'),
  ) as { version: string };
  const { fontSplit } = await import('cn-font-split');

  const cnStart = performance.now();
  await fontSplit({
    input: pretendardBytes,
    outDir: TMP_CN_FONT_SPLIT_DIR,
    silent: true,
    reporter: false,
    testHtml: false,
  });
  const cnWallMs = round(performance.now() - cnStart, 1);

  const cnFiles = fs.readdirSync(TMP_CN_FONT_SPLIT_DIR);
  const cnCssFile = cnFiles.find((f) => f.endsWith('.css'));
  if (!cnCssFile) {
    throw new Error(`No CSS file emitted by cn-font-split in ${TMP_CN_FONT_SPLIT_DIR}`);
  }
  const cnCssText = fs.readFileSync(path.join(TMP_CN_FONT_SPLIT_DIR, cnCssFile), 'utf8');
  const cnParsedSlices = parseFontFaceCss(cnCssText);
  const cnWoff2Files = new Set(cnFiles.filter((f) => f.endsWith('.woff2')));
  const accountedFiles = new Set<string>();

  const cnSlicesWithBytes = cnParsedSlices.map((slice) => {
    const fileName = path.basename(slice.url.replace(/^\.\//, ''));
    const fullPath = path.join(TMP_CN_FONT_SPLIT_DIR, fileName);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Missing cn-font-split woff2 file referenced in CSS: ${fileName}`);
    }
    accountedFiles.add(fileName);
    const bytes = fs.statSync(fullPath).size;
    return {
      index: slice.index,
      fileName,
      unicodeRange: slice.unicodeRange,
      codepointCount: slice.codepoints.length,
      codepoints: slice.codepoints,
      bytes,
      scriptBreakdown: countScripts(slice.codepoints),
    };
  });

  if (accountedFiles.size !== cnWoff2Files.size) {
    throw new Error(
      `cn-font-split woff2 mismatch: CSS references ${accountedFiles.size}, disk has ${cnWoff2Files.size}`,
    );
  }

  fs.writeFileSync(
    path.join(DATA_DIR, 'cn-font-split-ranges.json'),
    `${JSON.stringify(
      {
        version: cnPkg.version,
        wallMs: cnWallMs,
        cssFile: cnCssFile,
        cssBytes: Buffer.byteLength(cnCssText, 'utf8'),
        chunkCount: cnSlicesWithBytes.length,
        totalWoff2Bytes: cnSlicesWithBytes.reduce((acc, s) => acc + s.bytes, 0),
        slices: cnSlicesWithBytes.map(({ codepoints, ...rest }) => ({
          ...rest,
          codepointsHex: codepoints.map((cp) => cp.toString(16).toUpperCase().padStart(4, '0')),
        })),
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `[baseline-b] cn-font-split v${cnPkg.version}: ${cnSlicesWithBytes.length} chunks, ${round(
      cnSlicesWithBytes.reduce((a, s) => a + s.bytes, 0) / 1024,
      2,
    )} KB total (${cnWallMs} ms)`,
  );

  // -------------------------------------------------------------------------
  // 4. Real WOFF2 byte calibration (skera WASM + wawoff2)
  // -------------------------------------------------------------------------
  console.log('[calibration] Measuring per-script WOFF2 byte curves...');
  const pools: Record<CalibBlock, number[]> = {
    'ascii-latin': [],
    hangul: [],
    kana: [],
    'symbols-jamo': [],
  };
  for (const cp of pretendardMapped) {
    pools[classifyCalibrationBlock(cp)].push(cp);
  }

  const targetSizes: Record<CalibBlock, number[]> = {
    'ascii-latin': [30, 80, 150, 250, 400],
    hangul: [30, 80, 150, 250, 400],
    kana: [30, 80, 150, 184],
    'symbols-jamo': [30, 80, 150, 250, 400],
  };

  const calibrationModels = {} as Record<CalibBlock, RegressionResult>;
  for (const block of ['ascii-latin', 'hangul', 'kana', 'symbols-jamo'] as const) {
    const sizes = targetSizes[block];
    const points: Array<{ glyphCount: number; sfntBytes: number; woff2Bytes: number }> = [];
    for (const sz of sizes) {
      const subsetCps = buildEvenSample(pools[block], sz);
      const { sfntBytes, woff2Bytes } = await measureChunkWoff2(
        skera,
        wawoff2,
        pretendardBytes,
        subsetCps,
      );
      points.push({ glyphCount: subsetCps.length, sfntBytes, woff2Bytes });
    }
    const reg = computeLinearRegression(
      points.map((p) => p.glyphCount),
      points.map((p) => p.woff2Bytes),
    );
    calibrationModels[block] = {
      block,
      sourceFont: 'Pretendard-Regular.ttf',
      note: `Measured pool size: ${pools[block].length} mapped codepoints`,
      points,
      overheadBytes: round(reg.intercept, 1),
      bytesPerGlyph: round(reg.slope, 2),
      r2: round(reg.r2, 4),
      maeBytes: round(reg.mae, 1),
      mapePct: round(reg.mapePct, 2),
    };
    console.log(
      `  [${block}] overhead=${round(reg.intercept, 1)} B, ${round(reg.slope, 2)} B/glyph, R²=${round(reg.r2, 4)}, MAPE=${round(reg.mapePct, 2)}%`,
    );
  }

  // Supplemental Hanja reference on NotoSansCJKkr-Regular.otf (Pretendard has 0 Hanja)
  console.log('[calibration] Measuring supplemental Hanja curve on NotoSansCJKkr-Regular.otf...');
  const notoBytes = new Uint8Array(fs.readFileSync(NOTO_OTF));
  const notoMapped = extractMappedCodepoints(notoBytes);
  const notoHanjaPool = notoMapped.filter((cp) => cp >= 0x4e00 && cp <= 0x9fff);
  const hanjaPoints: Array<{ glyphCount: number; sfntBytes: number; woff2Bytes: number }> = [];
  for (const sz of [30, 80, 150, 250, 400]) {
    const subsetCps = buildEvenSample(notoHanjaPool, sz);
    const { sfntBytes, woff2Bytes } = await measureChunkWoff2(skera, wawoff2, notoBytes, subsetCps);
    hanjaPoints.push({ glyphCount: subsetCps.length, sfntBytes, woff2Bytes });
  }
  const hanjaReg = computeLinearRegression(
    hanjaPoints.map((p) => p.glyphCount),
    hanjaPoints.map((p) => p.woff2Bytes),
  );
  const hanjaReference: RegressionResult = {
    block: 'hanja',
    sourceFont: 'NotoSansCJKkr-Regular.otf (CID CFF supplemental reference)',
    note: `Pretendard-Regular.ttf maps 0 Hanja codepoints; measured ${notoHanjaPool.length} CJK Unified Ideographs in NotoSansCJKkr-Regular.otf for reference only.`,
    points: hanjaPoints,
    overheadBytes: round(hanjaReg.intercept, 1),
    bytesPerGlyph: round(hanjaReg.slope, 2),
    r2: round(hanjaReg.r2, 4),
    maeBytes: round(hanjaReg.mae, 1),
    mapePct: round(hanjaReg.mapePct, 2),
  };
  console.log(
    `  [hanja (Noto CFF ref)] overhead=${round(hanjaReg.intercept, 1)} B, ${round(hanjaReg.slope, 2)} B/glyph, R²=${round(hanjaReg.r2, 4)}, MAPE=${round(hanjaReg.mapePct, 2)}%`,
  );

  // -------------------------------------------------------------------------
  // 5. Build & actually subset+encode all strategy chunks (skera + wawoff2)
  // -------------------------------------------------------------------------
  const planConfigs: Array<{
    name: string;
    description: string;
    plan: SubsetChunkPlan;
  }> = [
    {
      name: 'S1-60',
      description: 'Naive Unicode-order split into 60 even chunks',
      plan: buildSubsetChunkPlan({
        mode: 'dynamic',
        strategy: 'naive-unicode',
        targetChunkCount: 60,
        codepoints: pretendardMapped,
      }),
    },
    {
      name: 'S1-100',
      description: 'Naive Unicode-order split into 100 even chunks',
      plan: buildSubsetChunkPlan({
        mode: 'dynamic',
        strategy: 'naive-unicode',
        targetChunkCount: 100,
        codepoints: pretendardMapped,
      }),
    },
    {
      name: 'S1-120',
      description: 'Naive Unicode-order split into 120 even chunks',
      plan: buildSubsetChunkPlan({
        mode: 'dynamic',
        strategy: 'naive-unicode',
        targetChunkCount: 120,
        codepoints: pretendardMapped,
      }),
    },
    {
      name: 'S2-Fine',
      description: 'Script-block + KS X 1001 frequency tiering (fine: ~100–150 glyphs/chunk)',
      plan: buildSubsetChunkPlan({
        mode: 'dynamic',
        strategy: 'hangul-frequency',
        preset: 'fine',
        codepoints: pretendardMapped,
      }),
    },
    {
      name: 'S2-Balanced',
      description: 'Script-block + KS X 1001 frequency tiering (balanced: ~200–250 glyphs/chunk)',
      plan: buildSubsetChunkPlan({
        mode: 'dynamic',
        strategy: 'hangul-frequency',
        preset: 'balanced',
        codepoints: pretendardMapped,
      }),
    },
    {
      name: 'S2-Coarse',
      description: 'Script-block + KS X 1001 frequency tiering (coarse: ~350–500 glyphs/chunk)',
      plan: buildSubsetChunkPlan({
        mode: 'dynamic',
        strategy: 'hangul-frequency',
        preset: 'coarse',
        codepoints: pretendardMapped,
      }),
    },
    {
      name: 'S2-GoogleInspired',
      description: 'Progressive hot-to-cold tiering (isolated ASCII + 150-syllable hot Hangul chunk + progressive tail)',
      plan: buildSubsetChunkPlan({
        mode: 'dynamic',
        strategy: 'google-inspired',
        codepoints: pretendardMapped,
      }),
    },
  ];

  const allMeasuredActuals: number[] = [];
  const allMeasuredPreds: number[] = [];
  const strategyResults: StrategyResult[] = [];
  const strategyChunkMetadata: Record<
    string,
    Array<{ id: string; group: string; glyphCount: number; woff2Bytes: number; predictedBytes: number }>
  > = {};

  for (const cfg of planConfigs) {
    console.log(`[measure] ${cfg.name} (${cfg.plan.chunkCount} chunks)...`);
    const measuredChunks: StrategyChunk[] = [];
    const metaRows: Array<{
      id: string;
      group: string;
      glyphCount: number;
      woff2Bytes: number;
      predictedBytes: number;
    }> = [];

    for (const chunk of cfg.plan.chunks) {
      const { woff2Bytes } = await measureChunkWoff2(
        skera,
        wawoff2,
        pretendardBytes,
        chunk.codepoints,
      );
      const predictedBytes = predictChunkBytes(chunk.codepoints, calibrationModels);
      allMeasuredActuals.push(woff2Bytes);
      allMeasuredPreds.push(predictedBytes);
      measuredChunks.push({
        id: chunk.id,
        group: chunk.group,
        codepoints: chunk.codepoints,
        codepointSet: new Set(chunk.codepoints),
        woff2Bytes,
      });
      metaRows.push({
        id: chunk.id,
        group: chunk.group,
        glyphCount: chunk.codepoints.length,
        woff2Bytes,
        predictedBytes: round(predictedBytes, 1),
      });
    }

    strategyChunkMetadata[cfg.name] = metaRows;
    const cssText = renderFontFaceCss(cfg.plan, {
      fontFamily: 'Pretendard',
      fontDisplay: 'swap',
      fontWeight: 400,
    });
    strategyResults.push(
      evaluateStrategy(
        cfg.name,
        cfg.description,
        'actual skera WASM + wawoff2',
        cssText,
        measuredChunks,
        samples,
      ),
    );
  }

  // Baseline A: Google Fonts Noto Sans KR slices projected onto Pretendard (actual skera + wawoff2)
  console.log(
    `[measure] Baseline-A-GoogleFonts (${googleActiveSlices.length} active slices on Pretendard)...`,
  );
  const gfMeasuredChunks: StrategyChunk[] = [];
  const gfModelChunks: StrategyChunk[] = [];
  const gfActuals: number[] = [];
  const gfPreds: number[] = [];

  for (const s of googleActiveSlices) {
    const { woff2Bytes } = await measureChunkWoff2(
      skera,
      wawoff2,
      pretendardBytes,
      s.pretendardCodepoints,
    );
    const predBytes = predictChunkBytes(s.pretendardCodepoints, calibrationModels);
    gfActuals.push(woff2Bytes);
    gfPreds.push(predBytes);
    gfMeasuredChunks.push({
      id: `google-${s.index}`,
      group: s.comment || 'korean-slice',
      codepoints: s.pretendardCodepoints,
      codepointSet: new Set(s.pretendardCodepoints),
      woff2Bytes,
    });
    gfModelChunks.push({
      id: `google-${s.index}`,
      group: s.comment || 'korean-slice',
      codepoints: s.pretendardCodepoints,
      codepointSet: new Set(s.pretendardCodepoints),
      woff2Bytes: Math.round(predBytes),
    });
  }

  strategyResults.push(
    evaluateStrategy(
      'Baseline-A-GoogleFonts',
      'Live Google Fonts Noto Sans KR slices projected onto Pretendard (CSS Fonts L4 reverse-order matching)',
      'actual skera WASM + wawoff2 (projected)',
      googleCss,
      gfMeasuredChunks,
      samples,
    ),
  );
  const gfModelEval = evaluateStrategy(
    'Baseline-A-GoogleFonts-Model',
    'Live Google Fonts Noto Sans KR slices projected onto Pretendard (linear calibration model)',
    'linear calibration model',
    googleCss,
    gfModelChunks,
    samples,
  );

  // Baseline B: cn-font-split v8 actual slices (both ACTUAL .woff2 bytes and encoder-normalized skera+wawoff2 bytes)
  console.log(
    `[measure] Baseline-B-CnFontSplit (${cnSlicesWithBytes.length} chunks, actual + skera-normalized)...`,
  );
  const cnActualChunks: StrategyChunk[] = [];
  const cnSkeraChunks: StrategyChunk[] = [];
  const cnDiskBytesList: number[] = [];
  const cnSkeraBytesList: number[] = [];
  const cnPredBytesList: number[] = [];

  for (const s of cnSlicesWithBytes) {
    const { woff2Bytes: skeraWoff2Bytes } = await measureChunkWoff2(
      skera,
      wawoff2,
      pretendardBytes,
      s.codepoints,
    );
    const predBytes = predictChunkBytes(s.codepoints, calibrationModels);
    cnDiskBytesList.push(s.bytes);
    cnSkeraBytesList.push(skeraWoff2Bytes);
    cnPredBytesList.push(predBytes);
    allMeasuredActuals.push(skeraWoff2Bytes);
    allMeasuredPreds.push(predBytes);

    const cpSet = new Set(s.codepoints);
    cnActualChunks.push({
      id: `cn-${s.index}`,
      group: 'cn-font-split',
      codepoints: s.codepoints,
      codepointSet: cpSet,
      woff2Bytes: s.bytes,
    });
    cnSkeraChunks.push({
      id: `cn-${s.index}`,
      group: 'cn-font-split',
      codepoints: s.codepoints,
      codepointSet: cpSet,
      woff2Bytes: skeraWoff2Bytes,
    });
  }

  strategyResults.push(
    evaluateStrategy(
      'Baseline-B-CnFontSplit',
      `cn-font-split v${cnPkg.version} actual emitted chunks and actual .woff2 disk sizes`,
      `actual cn-font-split v${cnPkg.version} .woff2`,
      cnCssText,
      cnActualChunks,
      samples,
    ),
  );
  strategyResults.push(
    evaluateStrategy(
      'Baseline-B-CnFontSplit-SkeraNorm',
      `cn-font-split v${cnPkg.version} actual unicode-range slices re-encoded via skera+wawoff2 (encoder-normalized)`,
      'actual skera WASM + wawoff2 (encoder-normalized)',
      cnCssText,
      cnSkeraChunks,
      samples,
    ),
  );

  // Static 1-chunk oracle (lower bound: exact subset of each sample's mapped codepoints)
  console.log('[measure] Static-Oracle (exact 1-chunk subset per sample)...');
  const oraclePerSample: SampleEvaluation[] = [];
  for (const sample of samples) {
    const { woff2Bytes } = await measureChunkWoff2(
      skera,
      wawoff2,
      pretendardBytes,
      sample.mappedCodepoints,
    );
    oraclePerSample.push({
      sample: sample.name,
      triggeredChunks: 1,
      triggeredChunkIds: ['static-0'],
      transferredBytes: woff2Bytes,
      transferredKb: round(woff2Bytes / 1024, 2),
      usefulGlyphs: sample.mappedCodepoints.length,
      fetchedGlyphs: sample.mappedCodepoints.length,
      efficiencyPct: 100,
      overfetchRatio: 1,
      uncoveredMappedGlyphs: 0,
    });
  }
  const staticOracle: StrategyResult = {
    name: 'Static-Oracle',
    description: 'Exact 1-chunk static subset of each individual sample (theoretical lower bound for 1-page app)',
    sizeSource: 'actual skera WASM + wawoff2',
    totalChunks: 1,
    totalBuildBytes: 0,
    totalBuildKb: 0,
    cssBytes: 0,
    cssKb: 0,
    perSample: oraclePerSample,
    summary: {
      triggeredChunks: summarizeNumbers(oraclePerSample.map((s) => s.triggeredChunks)),
      transferredKb: summarizeNumbers(oraclePerSample.map((s) => s.transferredKb)),
      efficiencyPct: summarizeNumbers(oraclePerSample.map((s) => s.efficiencyPct)),
      overfetchRatio: summarizeNumbers(oraclePerSample.map((s) => s.overfetchRatio)),
    },
  };

  // Cross-checks
  const crossCheckModelVsAllSkera = computePredictionAccuracy(
    allMeasuredActuals,
    allMeasuredPreds,
  );
  const crossCheckModelVsCnSkera = computePredictionAccuracy(
    cnSkeraBytesList,
    cnPredBytesList,
  );
  const crossCheckModelVsGoogleSkera = computePredictionAccuracy(gfActuals, gfPreds);
  const crossCheckCnDiskVsSkera = computePredictionAccuracy(
    cnDiskBytesList,
    cnSkeraBytesList,
  );

  // Print compact console summary
  console.log('\n=== Strategy Comparison (mean / p90) ===');
  for (const r of [...strategyResults, staticOracle]) {
    console.log(
      `${r.name.padEnd(34)} chunks=${String(r.totalChunks).padStart(3)} build=${String(r.totalBuildKb).padStart(7)}KB css=${String(r.cssKb).padStart(5)}KB | req=${r.summary.triggeredChunks.mean}/${r.summary.triggeredChunks.p90} | transfer=${r.summary.transferredKb.mean}/${r.summary.transferredKb.p90}KB | eff=${r.summary.efficiencyPct.mean}%`,
    );
  }
  console.log('\n=== Calibration Cross-Checks ===');
  console.log('Model vs all skera+wawoff2 chunks (S1/S2/cn-slices):', crossCheckModelVsAllSkera);
  console.log('Model vs Google Fonts skera+wawoff2 slices:', crossCheckModelVsGoogleSkera);
  console.log('cn-font-split actual disk vs skera+wawoff2:', crossCheckCnDiskVsSkera);

  // Save results.json
  const results = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      rustc: getVersion('rustc', ['--version']),
      wasmPack: getVersion('wasm-pack', ['--version']),
      pnpm: getVersion('pnpm', ['--version']),
      bun: getVersion('bun', ['--version']),
      cnFontSplit: cnPkg.version,
      wawoff2: (
        JSON.parse(
          fs.readFileSync(path.join(SPIKE_DIR, 'node_modules/wawoff2/package.json'), 'utf8'),
        ) as { version: string }
      ).version,
      typescript: (
        JSON.parse(
          fs.readFileSync(path.join(SPIKE_DIR, 'node_modules/typescript/package.json'), 'utf8'),
        ) as { version: string }
      ).version,
      fontFixture: {
        path: PRETENDARD_TTF,
        bytes: pretendardBytes.byteLength,
        mappedCodepoints: pretendardMapped.length,
        hanjaMappedCodepoints: 0,
      },
    },
    methodology: {
      hangulFrequency: HANGUL_FREQUENCY_METHODOLOGY,
      browserMatching:
        'CSS Fonts Level 4 reverse-order @font-face matching (last declared rule wins for overlapping ranges such as Google Fonts latin + #119..#117).',
      controlCharFiltering:
        'C0 (U+0000..U+001F) and C1 (U+007F..U+009F) control characters excluded before computing sample unique codepoints.',
      percentileMethod: 'Linear interpolation (R-7 quantile) across N = 10 samples.',
    },
    baselines: {
      googleFontsKr: {
        url: GOOGLE_FONTS_URL,
        totalGoogleSlices: googleRawSlices.length,
        activePretendardSlices: googleActiveSlices.length,
        skippedEmptySlices: googleSkippedSlices.length,
        pretendardCodepointsCovered: googleCoveredSet.size,
        pretendardCodepointsUncovered: pretendardUncoveredByGoogle.length,
        modelEvaluationMeanKb: gfModelEval.summary.transferredKb.mean,
        modelEvaluationP90Kb: gfModelEval.summary.transferredKb.p90,
      },
      cnFontSplit: {
        version: cnPkg.version,
        wallMs: cnWallMs,
        chunkCount: cnSlicesWithBytes.length,
        totalWoff2Kb: round(cnSlicesWithBytes.reduce((a, s) => a + s.bytes, 0) / 1024, 2),
        cssKb: round(Buffer.byteLength(cnCssText, 'utf8') / 1024, 2),
      },
    },
    calibration: {
      pretendardModels: calibrationModels,
      hanjaInPretendard: {
        mappedCodepoints: 0,
        note: 'Pretendard-Regular.ttf maps zero Hanja (CJK Unified/Compat Ideographs).',
      },
      hanjaSupplementalReference: hanjaReference,
      crossChecks: {
        modelVsAllSkeraChunks: crossCheckModelVsAllSkera,
        modelVsCnFontSplitSkera: crossCheckModelVsCnSkera,
        modelVsGoogleFontsSkera: crossCheckModelVsGoogleSkera,
        cnFontSplitDiskVsSkera: crossCheckCnDiskVsSkera,
      },
    },
    samples: samples.map(({ mappedCodepoints, ...rest }) => rest),
    strategies: strategyResults,
    staticOracle,
    chunkStats: strategyChunkMetadata,
  };

  const resultsPath = path.join(SPIKE_DIR, 'results.json');
  fs.writeFileSync(resultsPath, `${JSON.stringify(results, null, 2)}\n`);
  console.log(`\n[done] Wrote ${resultsPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
