#!/usr/bin/env node
/**
 * Generates `packages/glyfo/src/internal/profiles/ko-data.ts` deterministically from:
 * 1. Exact KS X 1001 Hangul syllables (EUC-KR rows 0xB0..0xC8, cols 0xA1..0xFE — 2,350 syllables).
 * 2. Naver Sentiment Movie Corpus v1.0 (`e9t/nsmc`, pinned commit, CC0 1.0 Universal),
 *    counting NFC-normalized occurrences of KS X 1001 syllables in descending frequency order
 *    with ascending Unicode scalar tie-breaking.
 *
 * Run: `node scripts/generate-ko-profile.mts`
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const cacheDir = path.join(repoRoot, '.cache', 'ko-corpus');
const outFile = path.join(
  repoRoot,
  'packages',
  'glyfo',
  'src',
  'internal',
  'profiles',
  'ko-data.ts',
);

const CORPUS_COMMIT = 'cc0670e872d4ac27bfe36c87456783004b39ef6c';
const CORPUS_URL = `https://raw.githubusercontent.com/e9t/nsmc/${CORPUS_COMMIT}/ratings.txt`;
const CORPUS_CACHE_FILE = path.join(cacheDir, `nsmc-ratings-${CORPUS_COMMIT.slice(0, 12)}.txt`);
const EXPECTED_KS_COUNT = 2350;
const EXPECTED_KS_SHA256 = '03d207c29b02e9ef5d23d03336178080585edc82eeacb36c6a2932a6791b081b';
const EXPECTED_CORPUS_SHA256 = '7d1d8e66323eb5a64feb2e299178f58827d8302111c434195dfeef48506e1256';

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function generateKsX1001HangulSyllables(): number[] {
  const decoder = new TextDecoder('euc-kr', { fatal: true });
  const bytes = new Uint8Array(2);
  const syllables: number[] = [];
  const seen = new Set<number>();

  for (let lead = 0xb0; lead <= 0xc8; lead += 1) {
    for (let trail = 0xa1; trail <= 0xfe; trail += 1) {
      bytes[0] = lead;
      bytes[1] = trail;
      const decoded = decoder.decode(bytes);
      const cp = decoded.codePointAt(0);
      if (cp === undefined || decoded.length !== 1 || cp < 0xac00 || cp > 0xd7a3) {
        throw new Error(
          `Unexpected EUC-KR decode at 0x${lead.toString(16)}${trail.toString(16)}: "${decoded}"`,
        );
      }
      if (seen.has(cp)) {
        throw new Error(`Duplicate KS X 1001 syllable U+${cp.toString(16).toUpperCase()}`);
      }
      seen.add(cp);
      syllables.push(cp);
    }
  }

  if (syllables.length !== EXPECTED_KS_COUNT) {
    throw new Error(`Expected ${EXPECTED_KS_COUNT} KS X 1001 syllables, got ${syllables.length}`);
  }
  return syllables;
}

async function loadCorpusBytes(): Promise<Uint8Array> {
  if (existsSync(CORPUS_CACHE_FILE)) {
    const cached = new Uint8Array(await readFile(CORPUS_CACHE_FILE));
    if (sha256Hex(cached) === EXPECTED_CORPUS_SHA256) {
      return cached;
    }
  }

  console.log(`Downloading CC0 Korean corpus from ${CORPUS_URL}...`);
  const res = await fetch(CORPUS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch corpus (${res.status} ${res.statusText}): ${CORPUS_URL}`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const digest = sha256Hex(bytes);
  if (digest !== EXPECTED_CORPUS_SHA256) {
    throw new Error(`Corpus SHA-256 mismatch: expected ${EXPECTED_CORPUS_SHA256}, got ${digest}`);
  }
  await mkdir(cacheDir, { recursive: true });
  await writeFile(CORPUS_CACHE_FILE, bytes);
  return bytes;
}

function formatStringLines(chars: string, lineWidth = 80): string {
  const lines: string[] = [];
  for (let i = 0; i < chars.length; i += lineWidth) {
    lines.push(`  '${chars.slice(i, i + lineWidth)}'`);
  }
  return lines.join(' +\n');
}

async function main(): Promise<void> {
  const ksSyllables = generateKsX1001HangulSyllables();
  const ksDigest = sha256Hex(ksSyllables.map((cp) => cp.toString(16)).join(','));
  if (ksDigest !== EXPECTED_KS_SHA256) {
    throw new Error(`KS X 1001 digest mismatch: expected ${EXPECTED_KS_SHA256}, got ${ksDigest}`);
  }

  const corpusBytes = await loadCorpusBytes();
  const corpusSha256 = sha256Hex(corpusBytes);
  if (corpusSha256 !== EXPECTED_CORPUS_SHA256) {
    throw new Error(
      `Corpus SHA-256 mismatch: expected ${EXPECTED_CORPUS_SHA256}, got ${corpusSha256}`,
    );
  }
  const text = new TextDecoder('utf-8').decode(corpusBytes);

  const counts = new Map<number, number>();
  for (const cp of ksSyllables) {
    counts.set(cp, 0);
  }

  let totalSyllableTokens = 0;
  let totalKsTokens = 0;
  const lines = text.split('\n');
  // Skip header row (`id\tdocument\tlabel`).
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined || line.length === 0) {
      continue;
    }
    const firstTab = line.indexOf('\t');
    const lastTab = line.lastIndexOf('\t');
    const doc = firstTab !== -1 && lastTab > firstTab ? line.slice(firstTab + 1, lastTab) : line;
    const normalized = doc.normalize('NFC');
    for (const ch of normalized) {
      const cp = ch.codePointAt(0);
      if (cp === undefined || cp < 0xac00 || cp > 0xd7a3) {
        continue;
      }
      totalSyllableTokens += 1;
      const prev = counts.get(cp);
      if (prev !== undefined) {
        counts.set(cp, prev + 1);
        totalKsTokens += 1;
      }
    }
  }

  const ranked = [...ksSyllables].sort((a, b) => {
    const diff = (counts.get(b) ?? 0) - (counts.get(a) ?? 0);
    return diff !== 0 ? diff : a - b;
  });

  const observedKsCount = ranked.filter((cp) => (counts.get(cp) ?? 0) > 0).length;
  const top300Tokens = ranked.slice(0, 300).reduce((sum, cp) => sum + (counts.get(cp) ?? 0), 0);
  const top1000Tokens = ranked.slice(0, 1000).reduce((sum, cp) => sum + (counts.get(cp) ?? 0), 0);

  const rankedChars = ranked.map((cp) => String.fromCodePoint(cp)).join('');
  const rankedDigest = sha256Hex(rankedChars);

  const output = `// AUTO-GENERATED by scripts/generate-ko-profile.mts — DO NOT EDIT MANUALLY.
//
// Membership: KS X 1001 Hangul syllables (EUC-KR 0xB0A1..0xC8FE, ${EXPECTED_KS_COUNT} syllables)
//   KS membership SHA-256: ${ksDigest}
// Ranking corpus: Naver Sentiment Movie Corpus v1.0 (e9t/nsmc @ ${CORPUS_COMMIT}, CC0 1.0 Universal)
//   Corpus SHA-256: ${corpusSha256}
//   Total NFC Hangul syllable tokens: ${totalSyllableTokens} (KS coverage: ${((totalKsTokens / totalSyllableTokens) * 100).toFixed(3)}%)
//   Observed KS syllables: ${observedKsCount}/${EXPECTED_KS_COUNT}
//   Top 300 share: ${((top300Tokens / totalKsTokens) * 100).toFixed(2)}% | Top 1,000 share: ${((top1000Tokens / totalKsTokens) * 100).toFixed(2)}%
//   Ranked string SHA-256: ${rankedDigest}

export const KO_KS_SYLLABLE_COUNT = ${EXPECTED_KS_COUNT};
export const KO_KS_RANKED_SHA256 =
  '${rankedDigest}';

export const KO_KS_RANKED_CHARS =
${formatStringLines(rankedChars)};
`;

  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, output, 'utf8');

  console.log(`Wrote ${path.relative(repoRoot, outFile)}`);
  console.log(`KS digest:      ${ksDigest}`);
  console.log(`Corpus SHA-256: ${corpusSha256}`);
  console.log(`Observed KS:    ${observedKsCount}/${EXPECTED_KS_COUNT}`);
  console.log(`Total tokens:   ${totalSyllableTokens} (KS: ${totalKsTokens})`);
  console.log(`Top 300 share:  ${((top300Tokens / totalKsTokens) * 100).toFixed(2)}%`);
  console.log(`Top 1000 share: ${((top1000Tokens / totalKsTokens) * 100).toFixed(2)}%`);
  console.log(`Top 20 chars:   ${rankedChars.slice(0, 20)}`);
}

await main();
