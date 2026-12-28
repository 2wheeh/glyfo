import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  decodeCssEscapes,
  decodeHtmlNumericEntities,
  decodeJsUnicodeEscapes,
  extractCodepointsFromString,
  mergeCodepoints,
  stripCommentsLexer,
  summarizeCodepoints,
} from './extractors.mjs';

const SUPPORTED_EXTS = new Set([
  '.html',
  '.htm',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.css',
  '.json',
]);

function collectFiles(rootDir) {
  const results = [];
  const indexHtml = path.join(rootDir, 'index.html');
  if (fs.existsSync(indexHtml)) results.push(indexHtml);

  const srcDir = path.join(rootDir, 'src');
  if (!fs.existsSync(srcDir)) return results;

  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out') continue;
        walk(fullPath);
      } else if (SUPPORTED_EXTS.has(path.extname(entry.name).toLowerCase())) {
        results.push(fullPath);
      }
    }
  };
  walk(srcDir);
  return results;
}

export function scanSourceDirectory({
  appRoot,
  stripComments = false,
  decodeEscapes = true,
  extraChars = '',
  unicodeRanges = [],
}) {
  const startMs = performance.now();
  const files = collectFiles(appRoot);
  const extracted = new Set();
  const fileMetrics = [];
  const escapeWarnings = [];
  const escapeStats = {
    jsAstral: 0,
    jsSurrogatePairs: 0,
    jsBmp: 0,
    jsDoubleEscapedBmp: 0,
    cssDecoded: 0,
  };

  for (const filePath of files) {
    const ext = path.extname(filePath).toLowerCase();
    const raw = fs.readFileSync(filePath, 'utf8');
    const text = stripComments ? stripCommentsLexer(raw, ext) : raw;

    const beforeSize = extracted.size;
    extractCodepointsFromString(text, extracted);

    if (decodeEscapes) {
      if (ext === '.css') {
        const res = decodeCssEscapes(text);
        for (const cp of res.codepoints) extracted.add(cp);
        escapeStats.cssDecoded += res.stats.decoded;
        escapeWarnings.push(...res.warnings);
      } else if (ext === '.html' || ext === '.htm') {
        const res = decodeHtmlNumericEntities(text);
        for (const cp of res) extracted.add(cp);
      } else if (ext !== '.json') {
        const res = decodeJsUnicodeEscapes(text);
        for (const cp of res.codepoints) extracted.add(cp);
        escapeStats.jsAstral += res.stats.astral;
        escapeStats.jsSurrogatePairs += res.stats.surrogatePairs;
        escapeStats.jsBmp += res.stats.bmp;
        escapeStats.jsDoubleEscapedBmp += res.stats.doubleEscapedBmp;
        escapeWarnings.push(...res.warnings);
      }
    }

    fileMetrics.push({
      file: path.relative(appRoot, filePath),
      rawBytes: Buffer.byteLength(raw, 'utf8'),
      scannedBytes: Buffer.byteLength(text, 'utf8'),
      addedCodepoints: extracted.size - beforeSize,
    });
  }

  const merged = mergeCodepoints({
    extracted,
    extraChars,
    unicodeRanges,
  });
  const durationMs = +(performance.now() - startMs).toFixed(3);

  return {
    durationMs,
    fileCount: files.length,
    fileMetrics,
    rawExtracted: extracted,
    rawSummary: summarizeCodepoints(extracted),
    merged,
    summary: summarizeCodepoints(merged.codepointSet),
    escapeStats,
    warnings: [...escapeWarnings, ...merged.warnings],
    errors: merged.errors,
  };
}
