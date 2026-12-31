import { Console } from 'node:console';
import { Writable } from 'node:stream';

import { describe, expect, it } from 'vite-plus/test';

import * as BuildReport from './BuildReport.ts';
import * as FormatReport from './FormatReport.ts';

function nodeIcuLineWidth(line: string): number {
  let out = '';
  const probe = new Console(
    new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        out += chunk.toString();
        callback();
      },
    }),
  );
  const sentinel = 'X'.repeat(120);
  probe.table([{ v: line }, { v: sentinel }]);
  const tableLines = out.split('\n');
  const row0 = tableLines[3] ?? '';
  const cell0 = row0.split('│')[2] ?? '';
  // cell0 is ` '<line>'<pad> ` padded to match ` '<sentinel>' ` (120 display cols + 2 quotes + 2 spaces)
  const quotedLine = `'${line}'`;
  const padLen = cell0.length - 2 - quotedLine.length;
  return sentinel.length - padLen;
}

function assertMaxWidth80(formatted: string): void {
  for (const line of formatted.split('\n')) {
    expect(
      nodeIcuLineWidth(line),
      `Line exceeded 80 cols (Node ICU): "${line}"`,
    ).toBeLessThanOrEqual(80);
    expect(
      FormatReport.displayWidth(line),
      `Line exceeded 80 cols (FormatReport): "${line}"`,
    ).toBeLessThanOrEqual(80);
  }
}

describe('BuildReport.resolveReportOption', () => {
  it('normalizes valid values and rejects invalid values', () => {
    expect(BuildReport.resolveReportOption(undefined)).toBeNull();
    expect(BuildReport.resolveReportOption(false)).toBeNull();
    expect(BuildReport.resolveReportOption(true)).toBe('summary');
    expect(BuildReport.resolveReportOption('summary')).toBe('summary');
    expect(BuildReport.resolveReportOption('verbose')).toBe('verbose');

    expect(() => BuildReport.resolveReportOption('full')).toThrow(/Invalid report option/);
    expect(() => BuildReport.resolveReportOption(123)).toThrow(/Invalid report option/);
    expect(() => BuildReport.resolveReportOption({})).toThrow(/Invalid report option/);
  });
});

describe('FormatReport.formatBuildReport', () => {
  it('renders mixed single and split tables cleanly within 80 columns', () => {
    const report: BuildReport.BuildReport = {
      environment: 'client',
      level: 'summary',
      cacheEnabled: true,
      uniqueWoff2Count: 14,
      stats: {
        cacheHits: 13,
        cacheMisses: 1,
        coverageCacheHits: 1,
        coverageCacheMisses: 0,
        measurementsCacheHits: 0,
        measurementsCacheMisses: 0,
        deduplicatedRequests: 2,
      },
      outputs: [
        {
          extraction: {
            performed: true,
            codepointCount: 1284,
            scannedFileCount: 37,
            scripts: [
              { script: 'han', count: 612 },
              { script: 'ko', count: 412 },
              { script: 'devanagari', count: 74 },
              { script: 'latin', count: 52 },
              { script: 'common', count: 134 },
            ],
          },
          singleFaces: [
            {
              kind: 'single',
              faceIndex: 0,
              family: 'Pretendard',
              weight: '100 900',
              style: 'normal',
              srcBasename: 'PretendardVariable.ttf',
              status: 'emitted',
              inputBytes: 4_820_000,
              outputBytes: 182_400,
              matchedCount: 1210,
              missingCount: 74,
              excludedByFaceRangeCount: 0,
              cache: 'hit',
              woff2FileName: 'assets/PretendardVariable-abc.woff2',
            },
            {
              kind: 'single',
              faceIndex: 1,
              family: 'Inter',
              weight: '400',
              style: 'normal',
              srcBasename: 'Inter.ttf',
              status: 'emitted',
              inputBytes: 312_000,
              outputBytes: 28_600,
              matchedCount: 94,
              missingCount: 0,
              excludedByFaceRangeCount: 0,
              cache: 'hit',
              woff2FileName: 'assets/Inter-def.woff2',
            },
            {
              kind: 'single',
              faceIndex: 2,
              family: 'Geist Mono',
              weight: '400',
              style: 'normal',
              srcBasename: 'GeistMono.ttf',
              status: 'skipped',
              skipReason: 'empty-subset',
              inputBytes: 218_400,
              outputBytes: null,
              matchedCount: 0,
              missingCount: 0,
              excludedByFaceRangeCount: 0,
              cache: null,
            },
          ],
          splitFaces: [
            {
              kind: 'split',
              faceIndex: 3,
              family: 'Noto Sans KR',
              weight: '400',
              style: 'normal',
              srcBasename: 'NotoSansKR-Regular.ttf',
              profileId: 'ko',
              criticalMode: 'enabled',
              status: 'emitted',
              inputBytes: 2_410_000,
              criticalBytes: 84_200,
              hasCriticalMatch: true,
              totalBytes: 2_580_000,
              chunkCount: 13,
              coveredCount: 11_408,
              cachedChunkCount: 12,
              totalChunkCount: 13,
              cacheEnabled: true,
              emittedFileNames: ['assets/NotoSansKR-1.woff2'],
            },
          ],
        },
      ],
    };

    const output = FormatReport.formatBuildReport(report);
    assertMaxWidth80(output);
    expect(output).not.toContain('→');
    expect(output).not.toContain('·');
    expect(output).toContain('[glyfo] client');
    expect(output).toContain('Pretendard 100–900');
    expect(output).toContain('-96.2%');
    expect(output).toContain('skipped');
    expect(output).toContain('Split (ko)');
    expect(output).toContain('Noto Sans KR 400');
    expect(output).toContain('12/13');
    expect(output).toContain('Extracted   1,284 codepoints (37 files)');
    expect(output).toContain('Scripts     han 612, ko 412, devanagari 74, latin 52, common 134');
    expect(output).toContain('Output      14 WOFF2 (13 hit, 1 miss, 2 reused)');
  });

  it('omits Missing column when all single faces have zero missing codepoints and handles cache off', () => {
    const report: BuildReport.BuildReport = {
      environment: 'client',
      level: 'summary',
      cacheEnabled: false,
      uniqueWoff2Count: 1,
      stats: {
        cacheHits: 0,
        cacheMisses: 1,
        coverageCacheHits: 0,
        coverageCacheMisses: 0,
        measurementsCacheHits: 0,
        measurementsCacheMisses: 0,
        deduplicatedRequests: 0,
      },
      outputs: [
        {
          extraction: {
            performed: true,
            codepointCount: 52,
            scannedFileCount: 1,
            scripts: [{ script: 'latin', count: 52 }],
          },
          singleFaces: [
            {
              kind: 'single',
              faceIndex: 0,
              family: 'Inter',
              weight: '400',
              style: 'italic',
              srcBasename: 'Inter-Italic.woff2',
              status: 'emitted',
              inputBytes: 100_000,
              outputBytes: 100_000,
              matchedCount: 52,
              missingCount: 0,
              excludedByFaceRangeCount: 0,
              cache: 'off',
            },
          ],
          splitFaces: [],
        },
      ],
    };

    const output = FormatReport.formatBuildReport(report);
    assertMaxWidth80(output);
    expect(output).not.toContain('Missing');
    expect(output).not.toContain('Split');
    expect(output).toContain('Inter 400 italic');
    expect(output).toContain('0.0%');
    expect(output).not.toContain('-0.0%');
    expect(output).toContain('off');
    expect(output).toContain('1 file)');
    expect(output).toContain('Output      1 WOFF2 (cache off)');
  });

  it('handles split-only mixed profiles, critical disabled vs no-match, and skipped extraction', () => {
    const report: BuildReport.BuildReport = {
      environment: 'client',
      level: 'summary',
      cacheEnabled: true,
      uniqueWoff2Count: 20,
      stats: {
        cacheHits: 20,
        cacheMisses: 0,
        coverageCacheHits: 2,
        coverageCacheMisses: 0,
        measurementsCacheHits: 0,
        measurementsCacheMisses: 0,
        deduplicatedRequests: 0,
      },
      outputs: [
        {
          extraction: {
            performed: false,
            codepointCount: 0,
            scannedFileCount: 0,
            scripts: [],
          },
          singleFaces: [],
          splitFaces: [
            {
              kind: 'split',
              faceIndex: 0,
              family: 'SuperLongKoreanVariableFontFamilyName',
              weight: '100 900',
              style: 'normal',
              srcBasename: 'SuperLong.ttf',
              profileId: 'ko',
              criticalMode: 'disabled',
              status: 'emitted',
              inputBytes: 4_000_000,
              criticalBytes: null,
              hasCriticalMatch: false,
              totalBytes: 4_100_000,
              chunkCount: 12,
              coveredCount: 11_172,
              cachedChunkCount: 12,
              totalChunkCount: 12,
              cacheEnabled: true,
              emittedFileNames: ['assets/SuperLong-1.woff2'],
            },
            {
              kind: 'split',
              faceIndex: 1,
              family: 'Noto Serif',
              weight: '400',
              style: 'normal',
              srcBasename: 'NotoSerif.ttf',
              profileId: 'unicode',
              criticalMode: 'enabled',
              status: 'emitted',
              inputBytes: 999_960,
              criticalBytes: null,
              hasCriticalMatch: false,
              totalBytes: 512,
              chunkCount: 8,
              coveredCount: 800,
              cachedChunkCount: 8,
              totalChunkCount: 8,
              cacheEnabled: true,
              emittedFileNames: ['assets/NotoSerif-1.woff2'],
            },
          ],
        },
      ],
    };

    const output = FormatReport.formatBuildReport(report);
    assertMaxWidth80(output);
    expect(output).not.toContain('Split (');
    expect(output).toContain('[ko]');
    expect(output).toContain('[unicode]');
    expect(output).toContain('… [ko]');
    expect(output).toContain('1.00 MB'); // 999_960 promoted to MB instead of 1000.0 kB
    expect(output).toContain('512 B');
    expect(output).toContain('Extracted   skipped');
    expect(output).not.toContain('Scripts');
  });

  it('disambiguates multi-slice faces with same family/weight/style and renders verbose contributors within 80 cols', () => {
    const contributors = Array.from({ length: 12 }, (_, idx) => ({
      source: `assets/locales/very-long-third-party-locale-bundle-${idx}-AbCd1234.js`,
      nonAsciiCount: 200 - idx * 10,
      exclusiveNonAsciiCount: 180 - idx * 10,
      totalCount: 260,
      exclusiveTotalCount: 180 - idx * 10,
      nonAsciiScripts: [
        { script: 'han' as const, count: 150 - idx * 5 },
        { script: 'ko' as const, count: 30 },
        { script: 'devanagari' as const, count: 20 },
      ],
    }));

    const report: BuildReport.BuildReport = {
      environment: 'client',
      level: 'verbose',
      cacheEnabled: true,
      uniqueWoff2Count: 2,
      stats: {
        cacheHits: 1,
        cacheMisses: 1,
        coverageCacheHits: 1,
        coverageCacheMisses: 1,
        measurementsCacheHits: 2,
        measurementsCacheMisses: 0,
        deduplicatedRequests: 0,
      },
      outputs: [
        {
          extraction: {
            performed: true,
            codepointCount: 2500,
            scannedFileCount: 40,
            scripts: [
              { script: 'han', count: 800 },
              { script: 'ko', count: 600 },
              { script: 'kana', count: 250 },
              { script: 'devanagari', count: 200 },
              { script: 'cyrillic', count: 150 },
              { script: 'arabic', count: 120 },
              { script: 'thai', count: 90 },
              { script: 'greek', count: 70 },
              { script: 'hebrew', count: 60 },
              { script: 'latin', count: 52 },
              { script: 'common', count: 100 },
              { script: 'other', count: 8 },
            ],
            attribution: {
              files: contributors,
              additions: [
                { kind: 'extraChars', distinctCount: 24, exclusiveCount: 10 },
                { kind: 'unicodeRanges', distinctCount: 128, exclusiveCount: 31 },
              ],
            },
          },
          singleFaces: [
            {
              kind: 'single',
              faceIndex: 0,
              family: '나눔고딕',
              weight: '400',
              style: 'normal',
              srcBasename: 'nanum-latin.woff2',
              status: 'emitted',
              inputBytes: 40_000,
              outputBytes: 12_000,
              matchedCount: 52,
              missingCount: 0,
              excludedByFaceRangeCount: 0,
              cache: 'hit',
            },
            {
              kind: 'single',
              faceIndex: 1,
              family: '나눔고딕',
              weight: '400',
              style: 'normal',
              srcBasename: 'nanum-korean.woff2',
              status: 'emitted',
              inputBytes: 400_000,
              outputBytes: 90_000,
              matchedCount: 600,
              missingCount: 0,
              excludedByFaceRangeCount: 0,
              cache: 'miss',
            },
          ],
          splitFaces: [],
        },
      ],
    };

    const output = FormatReport.formatBuildReport(report);
    assertMaxWidth80(output);
    expect(output).toContain('나눔고딕 400 (nanum-lat…');
    expect(output).toContain('나눔고딕 400 (nanum-kor…');
    expect(output).toContain('Top non-ASCII contributors');
    expect(output).toContain('… and 2 more files');
    expect(output).toContain('Configured additions');
    expect(output).toContain('extraChars');
    expect(output).toContain('unicodeRanges');
    expect(output).toContain('Metadata    coverage 1 hit, 1 miss; metrics 2 hit, 0 miss');
  });

  it('deduplicates identical multi-output records and labels genuinely distinct outputs', () => {
    const outputA: BuildReport.OutputReportData = {
      extraction: {
        performed: true,
        codepointCount: 10,
        scannedFileCount: 1,
        scripts: [{ script: 'latin', count: 10 }],
      },
      singleFaces: [
        {
          kind: 'single',
          faceIndex: 0,
          family: 'Inter',
          weight: '400',
          style: 'normal',
          srcBasename: 'Inter.ttf',
          status: 'emitted',
          inputBytes: 10_000,
          outputBytes: 2_000,
          matchedCount: 10,
          missingCount: 0,
          excludedByFaceRangeCount: 0,
          cache: 'miss',
        },
      ],
      splitFaces: [],
    };
    const outputB: BuildReport.OutputReportData = {
      ...outputA,
      extraction: {
        performed: true,
        codepointCount: 12,
        scannedFileCount: 1,
        scripts: [{ script: 'latin', count: 12 }],
      },
    };

    const deduped = BuildReport.finalizeDirectoryReport({
      environment: 'client',
      level: 'summary',
      cacheEnabled: true,
      outputs: [outputA, outputA],
      uniqueWoff2Count: 1,
      stats: BuildReport.emptyStatsDelta(),
    });
    expect(deduped.outputs).toHaveLength(1);
    expect(FormatReport.formatBuildReport(deduped)).not.toContain('Output 1/2');

    const distinct = BuildReport.finalizeDirectoryReport({
      environment: 'client',
      level: 'summary',
      cacheEnabled: true,
      outputs: [outputA, outputB],
      uniqueWoff2Count: 2,
      stats: BuildReport.emptyStatsDelta(),
    });
    expect(distinct.outputs).toHaveLength(2);
    const formatted = FormatReport.formatBuildReport(distinct);
    assertMaxWidth80(formatted);
    expect(formatted).toContain('Output 1/2');
    expect(formatted).toContain('Output 2/2');
  });

  it('enforces 80-column cap on adversarial emoji, supplementary kana, huge numbers, long env names, and preserves long profile tags', () => {
    const report: BuildReport.BuildReport = {
      environment: 'c'.repeat(75),
      outputDirLabel: 'dist/client-subpath',
      level: 'verbose',
      cacheEnabled: true,
      uniqueWoff2Count: 999_999,
      stats: {
        cacheHits: 123_456_789,
        cacheMisses: 98_765_432,
        coverageCacheHits: 12_345_678,
        coverageCacheMisses: 87_654_321,
        measurementsCacheHits: 11_111_111,
        measurementsCacheMisses: 22_222_222,
        deduplicatedRequests: 33_333_333,
      },
      outputs: [
        {
          extraction: {
            performed: true,
            codepointCount: 1_114_111,
            scannedFileCount: 99_999,
            scripts: [{ script: 'han', count: 50_000 }],
          },
          singleFaces: [],
          splitFaces: [
            {
              kind: 'split',
              faceIndex: 0,
              family: '😀'.repeat(20),
              weight: '400',
              style: 'normal',
              srcBasename: 'emoji.ttf',
              profileId: 'very-long-custom-korean-profile-name-v1',
              criticalMode: 'enabled',
              status: 'emitted',
              inputBytes: 987_654_321,
              criticalBytes: 123_456_789,
              hasCriticalMatch: true,
              totalBytes: 999_999_999,
              chunkCount: 12_345,
              coveredCount: 1_114_111,
              cachedChunkCount: 12_345,
              totalChunkCount: 12_345,
              cacheEnabled: true,
              emittedFileNames: ['assets/emoji-1.woff2'],
            },
            {
              kind: 'split',
              faceIndex: 1,
              family: '𛀀'.repeat(20),
              weight: '400',
              style: 'normal',
              srcBasename: 'kana.ttf',
              profileId: 'unicode',
              criticalMode: 'enabled',
              status: 'emitted',
              inputBytes: 123_456_789,
              criticalBytes: 12_345_678,
              hasCriticalMatch: true,
              totalBytes: 234_567_890,
              chunkCount: 1_000,
              coveredCount: 65_535,
              cachedChunkCount: 500,
              totalChunkCount: 1_000,
              cacheEnabled: true,
              emittedFileNames: ['assets/kana-1.woff2'],
            },
            {
              kind: 'split',
              faceIndex: 2,
              family: '☰'.repeat(20),
              weight: '400',
              style: 'normal',
              srcBasename: 'trigram.ttf',
              profileId: 'ko',
              criticalMode: 'enabled',
              status: 'emitted',
              inputBytes: 100_000,
              criticalBytes: 12_000,
              hasCriticalMatch: true,
              totalBytes: 90_000,
              chunkCount: 4,
              coveredCount: 200,
              cachedChunkCount: 4,
              totalChunkCount: 4,
              cacheEnabled: true,
              emittedFileNames: ['assets/trigram-1.woff2'],
            },
            {
              kind: 'split',
              faceIndex: 3,
              family: '⚊䷀𝌀'.repeat(10),
              weight: '400',
              style: 'normal',
              srcBasename: 'yijing.ttf',
              profileId: 'ko',
              criticalMode: 'enabled',
              status: 'emitted',
              inputBytes: 100_000,
              criticalBytes: 12_000,
              hasCriticalMatch: true,
              totalBytes: 90_000,
              chunkCount: 4,
              coveredCount: 200,
              cachedChunkCount: 4,
              totalChunkCount: 4,
              cacheEnabled: true,
              emittedFileNames: ['assets/yijing-1.woff2'],
            },
          ],
        },
      ],
    };

    const formatted = FormatReport.formatBuildReport(report);
    assertMaxWidth80(formatted);
    // Long custom profile ID should still render a truncated bracketed suffix rather than disappearing.
    expect(formatted).toMatch(/\[ver[^\]]*…\]/);
    expect(formatted).toContain('Metadata');
  });

  it('does not deduplicate distinct split outputs that differ only by emitted filenames', () => {
    const makeSplitOutput = (criticalFile: string): BuildReport.OutputReportData => ({
      extraction: {
        performed: true,
        codepointCount: 1,
        scannedFileCount: 1,
        scripts: [{ script: 'latin', count: 1 }],
      },
      singleFaces: [],
      splitFaces: [
        {
          kind: 'split',
          faceIndex: 0,
          family: 'GlyfoTest',
          weight: '400',
          style: 'normal',
          srcBasename: 'GlyfoTest.woff2',
          profileId: 'custom',
          criticalMode: 'enabled',
          status: 'emitted',
          inputBytes: 440,
          criticalBytes: 368,
          hasCriticalMatch: true,
          totalBytes: 760,
          chunkCount: 2,
          coveredCount: 4,
          cachedChunkCount: 0,
          totalChunkCount: 2,
          cacheEnabled: false,
          emittedFileNames: [criticalFile, 'assets/GlyfoTest-lazy.woff2'],
        },
      ],
    });

    const finalized = BuildReport.finalizeDirectoryReport({
      environment: 'client',
      level: 'summary',
      cacheEnabled: false,
      outputs: [
        makeSplitOutput('assets/GlyfoTest-aaa.woff2'),
        makeSplitOutput('assets/GlyfoTest-bbb.woff2'),
      ],
      uniqueWoff2Count: 3,
      stats: BuildReport.emptyStatsDelta(),
    });

    expect(finalized.outputs).toHaveLength(2);
    const formatted = FormatReport.formatBuildReport(finalized);
    assertMaxWidth80(formatted);
    expect(formatted).toContain('Output 1/2');
    expect(formatted).toContain('Output 2/2');
  });
});
