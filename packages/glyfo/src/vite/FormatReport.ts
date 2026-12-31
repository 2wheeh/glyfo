import path from 'node:path';

import type * as CodepointExtraction from '../internal/CodepointExtraction.ts';
import type * as ScriptBreakdown from '../internal/ScriptBreakdown.ts';
import type * as BuildReport from './BuildReport.ts';

const MAX_LINE_WIDTH = 80;
const INDENT = '  ';
const DEFAULT_COL_GAP = '  ';
const COMPACT_COL_GAP = ' ';
const MAX_LABEL_COL_WIDTH = 24;
const MIN_LABEL_COL_WIDTH = 10;
const FOOTER_KEY_WIDTH = 12;
const MAX_CONTRIBUTORS = 10;

let intFormatter: Intl.NumberFormat | null = null;
let graphemeSegmenter: Intl.Segmenter | null = null;

const ZERO_WIDTH_GRAPHEME_RE =
  /^[\p{Control}\p{Default_Ignorable_Code_Point}\p{General_Category=Nonspacing_Mark}\p{General_Category=Enclosing_Mark}]+$/u;
const EMOJI_WIDE_RE = /\p{Emoji_Presentation}/u;
const EXTENDED_PICTOGRAPHIC_RE = /\p{Extended_Pictographic}/u;
const REGIONAL_INDICATOR_PAIR_RE = /^\p{Regional_Indicator}{2}$/u;

type Align = 'left' | 'right';

interface TableColumn {
  readonly header: string;
  readonly align: Align;
  readonly values: readonly string[];
}

function getGraphemeSegmenter(): Intl.Segmenter {
  graphemeSegmenter ??= new Intl.Segmenter('en', { granularity: 'grapheme' });
  return graphemeSegmenter;
}

function getIntFormatter(): Intl.NumberFormat {
  intFormatter ??= new Intl.NumberFormat('en-US');
  return intFormatter;
}

function isEastAsianWide(cp: number): boolean {
  if (cp < 0x1100) {
    return false;
  }
  return (
    cp <= 0x115f ||
    cp === 0x231a ||
    cp === 0x231b ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x23e9 && cp <= 0x23ec) ||
    cp === 0x23f0 ||
    cp === 0x23f3 ||
    cp === 0x25fd ||
    cp === 0x25fe ||
    cp === 0x2614 ||
    cp === 0x2615 ||
    (cp >= 0x2630 && cp <= 0x2637) ||
    (cp >= 0x2648 && cp <= 0x2653) ||
    cp === 0x267f ||
    (cp >= 0x268a && cp <= 0x268f) ||
    cp === 0x2693 ||
    cp === 0x26a1 ||
    cp === 0x26aa ||
    cp === 0x26ab ||
    cp === 0x26bd ||
    cp === 0x26be ||
    cp === 0x26c4 ||
    cp === 0x26c5 ||
    cp === 0x26ce ||
    cp === 0x26d4 ||
    cp === 0x26ea ||
    cp === 0x26f2 ||
    cp === 0x26f3 ||
    cp === 0x26f5 ||
    cp === 0x26fa ||
    cp === 0x26fd ||
    cp === 0x2705 ||
    cp === 0x270a ||
    cp === 0x270b ||
    cp === 0x2728 ||
    cp === 0x274c ||
    cp === 0x274e ||
    (cp >= 0x2753 && cp <= 0x2755) ||
    cp === 0x2757 ||
    (cp >= 0x2795 && cp <= 0x2797) ||
    cp === 0x27b0 ||
    cp === 0x27bf ||
    cp === 0x2b1b ||
    cp === 0x2b1c ||
    cp === 0x2b50 ||
    cp === 0x2b55 ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97c) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x16fe0 && cp <= 0x16fe4) ||
    cp === 0x16ff0 ||
    cp === 0x16ff1 ||
    (cp >= 0x17000 && cp <= 0x187f7) ||
    (cp >= 0x18800 && cp <= 0x18cd5) ||
    (cp >= 0x18cff && cp <= 0x18d08) ||
    (cp >= 0x1aff0 && cp <= 0x1aff3) ||
    (cp >= 0x1aff5 && cp <= 0x1affb) ||
    cp === 0x1affd ||
    cp === 0x1affe ||
    (cp >= 0x1b000 && cp <= 0x1b122) ||
    cp === 0x1b132 ||
    (cp >= 0x1b150 && cp <= 0x1b152) ||
    cp === 0x1b155 ||
    (cp >= 0x1b164 && cp <= 0x1b167) ||
    (cp >= 0x1b170 && cp <= 0x1b2fb) ||
    (cp >= 0x1d300 && cp <= 0x1d356) ||
    (cp >= 0x1d360 && cp <= 0x1d376) ||
    cp === 0x1f004 ||
    cp === 0x1f0cf ||
    cp === 0x1f18e ||
    (cp >= 0x1f191 && cp <= 0x1f19a) ||
    (cp >= 0x1f200 && cp <= 0x1f202) ||
    (cp >= 0x1f210 && cp <= 0x1f23b) ||
    (cp >= 0x1f240 && cp <= 0x1f248) ||
    cp === 0x1f250 ||
    cp === 0x1f251 ||
    (cp >= 0x1f260 && cp <= 0x1f265) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f680 && cp <= 0x1f6ff) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x1fa70 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x30000 && cp <= 0x3fffd)
  );
}

function graphemeWidth(segment: string): number {
  if (segment.length === 0) {
    return 0;
  }
  if (segment.length === 1) {
    const code = segment.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) {
      return 1;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      return 0;
    }
  }
  const cp = segment.codePointAt(0);
  if (cp === undefined) {
    return 0;
  }
  // Treat Hangul fillers (U+115F, U+3164) as East Asian Wide (matching ICU), even though they are
  // also Default_Ignorable_Code_Point.
  if (cp === 0x115f || cp === 0x3164) {
    return 2;
  }
  if (ZERO_WIDTH_GRAPHEME_RE.test(segment)) {
    return 0;
  }
  if (
    EMOJI_WIDE_RE.test(segment) ||
    REGIONAL_INDICATOR_PAIR_RE.test(segment) ||
    (EXTENDED_PICTOGRAPHIC_RE.test(segment) &&
      (segment.includes('\ufe0f') || segment.includes('\u200d')))
  ) {
    return 2;
  }
  return isEastAsianWide(cp) ? 2 : 1;
}

function splitGraphemes(value: string): string[] {
  const segments: string[] = [];
  for (const part of getGraphemeSegmenter().segment(value)) {
    segments.push(part.segment);
  }
  return segments;
}

export function displayWidth(value: string): number {
  let width = 0;
  for (const part of getGraphemeSegmenter().segment(value)) {
    width += graphemeWidth(part.segment);
  }
  return width;
}

function padCell(value: string, width: number, align: Align): string {
  const pad = Math.max(0, width - displayWidth(value));
  if (pad === 0) {
    return value;
  }
  return align === 'right' ? `${' '.repeat(pad)}${value}` : `${value}${' '.repeat(pad)}`;
}

function truncateEnd(value: string, maxWidth: number): string {
  if (maxWidth <= 0) {
    return '';
  }
  if (displayWidth(value) <= maxWidth) {
    return value;
  }
  if (maxWidth === 1) {
    return '…';
  }
  let out = '';
  let width = 0;
  const limit = maxWidth - 1;
  for (const part of getGraphemeSegmenter().segment(value)) {
    const w = graphemeWidth(part.segment);
    if (width + w > limit) {
      break;
    }
    out += part.segment;
    width += w;
  }
  return `${out.trimEnd()}…`;
}

function truncateWithProfileTag(base: string, profileId: string, maxWidth: number): string {
  if (profileId.length === 0) {
    return truncateEnd(base, maxWidth);
  }
  const fullSuffix = ` [${profileId}]`;
  const full = `${base}${fullSuffix}`;
  if (displayWidth(full) <= maxWidth) {
    return full;
  }

  // Reserve a compact bracketed profile suffix so long custom profile IDs never vanish.
  const minBaseBudget = Math.min(6, Math.max(2, Math.floor(maxWidth * 0.45)));
  const maxSuffixWidth = maxWidth - minBaseBudget;
  if (maxSuffixWidth < 4) {
    return truncateEnd(full, maxWidth);
  }

  let effectiveSuffix = fullSuffix;
  if (displayWidth(effectiveSuffix) > maxSuffixWidth) {
    // Format as " [<truncated>]" where " []" takes 3 columns.
    const innerBudget = maxSuffixWidth - 3;
    effectiveSuffix = ` [${truncateEnd(profileId, innerBudget)}]`;
  }

  const baseBudget = maxWidth - displayWidth(effectiveSuffix);
  if (baseBudget <= 0) {
    return truncateEnd(full, maxWidth);
  }
  return `${truncateEnd(base, baseBudget)}${effectiveSuffix}`;
}

function truncateMiddle(value: string, maxWidth: number): string {
  if (maxWidth <= 0) {
    return '';
  }
  if (displayWidth(value) <= maxWidth) {
    return value;
  }
  if (maxWidth === 1) {
    return '…';
  }
  const graphemes = splitGraphemes(value);
  const target = maxWidth - 1;
  const leftBudget = Math.floor(target * 0.45);
  const rightBudget = target - leftBudget;

  let left = '';
  let leftW = 0;
  for (const seg of graphemes) {
    const w = graphemeWidth(seg);
    if (leftW + w > leftBudget) {
      break;
    }
    left += seg;
    leftW += w;
  }

  let right = '';
  let rightW = 0;
  for (let i = graphemes.length - 1; i >= 0; i -= 1) {
    const seg = graphemes[i] as string;
    const w = graphemeWidth(seg);
    if (rightW + w > rightBudget) {
      break;
    }
    right = `${seg}${right}`;
    rightW += w;
  }

  return `${left}…${right}`;
}

function clampLine(line: string): string {
  return displayWidth(line) <= MAX_LINE_WIDTH ? line : truncateEnd(line, MAX_LINE_WIDTH);
}

function formatInt(value: number): string {
  return getIntFormatter().format(value);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1000) {
    return `${bytes} B`;
  }
  if (bytes < 999_950) {
    return `${(bytes / 1000).toFixed(1)} kB`;
  }
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

function formatDelta(inputBytes: number, outputBytes: number): string {
  if (inputBytes <= 0) {
    return '—';
  }
  const pct = ((outputBytes - inputBytes) / inputBytes) * 100;
  const rounded = Math.round(pct * 10) / 10;
  if (rounded === 0) {
    return '0.0%';
  }
  return rounded > 0 ? `+${rounded.toFixed(1)}%` : `${rounded.toFixed(1)}%`;
}

function formatWeight(weight: string): string {
  const parts = weight.split(' ');
  if (parts.length === 2) {
    return `${parts[0]}–${parts[1]}`;
  }
  return weight;
}

function baseFaceLabel(row: {
  readonly family: string;
  readonly weight: string;
  readonly style: string;
}): string {
  const weight = formatWeight(row.weight);
  return row.style !== 'normal'
    ? `${row.family} ${weight} ${row.style}`
    : `${row.family} ${weight}`;
}

function buildRowLabels(
  rows: readonly {
    readonly family: string;
    readonly weight: string;
    readonly style: string;
    readonly srcBasename: string;
  }[],
): string[] {
  const counts = new Map<string, number>();
  const bases = rows.map((row) => {
    const label = baseFaceLabel(row);
    counts.set(label, (counts.get(label) ?? 0) + 1);
    return label;
  });

  return rows.map((row, index) => {
    const base = bases[index] as string;
    if ((counts.get(base) ?? 0) <= 1) {
      return base;
    }
    const stem = path.posix.basename(row.srcBasename, path.posix.extname(row.srcBasename));
    return stem.length > 0 ? `${base} (${stem})` : base;
  });
}

function renderTable(
  firstColHeader: string,
  firstColValues: readonly string[],
  otherCols: readonly TableColumn[],
  formatFirstCell: (value: string, maxWidth: number) => string,
  maxFirstColCap = MAX_LABEL_COL_WIDTH,
): string[] {
  const otherWidths = otherCols.map((col) => {
    let w = displayWidth(col.header);
    for (const v of col.values) {
      w = Math.max(w, displayWidth(v));
    }
    return w;
  });

  const otherSum = otherWidths.reduce((sum, w) => sum + w, 0);
  const defaultFixed = INDENT.length + otherSum + DEFAULT_COL_GAP.length * otherCols.length;
  const colGap =
    MAX_LINE_WIDTH - defaultFixed >= MIN_LABEL_COL_WIDTH ? DEFAULT_COL_GAP : COMPACT_COL_GAP;
  const fixedWidth = INDENT.length + otherSum + colGap.length * otherCols.length;
  const rawAvailable = MAX_LINE_WIDTH - fixedWidth;
  const firstCap = rawAvailable <= 0 ? 1 : Math.min(maxFirstColCap, rawAvailable);

  const formattedFirst = firstColValues.map((v) => formatFirstCell(v, firstCap));
  let firstWidth = Math.min(firstCap, displayWidth(firstColHeader));
  for (const v of formattedFirst) {
    firstWidth = Math.max(firstWidth, displayWidth(v));
  }
  firstWidth = Math.min(firstCap, Math.max(firstWidth, displayWidth(firstColHeader)));

  const headerParts = [
    padCell(truncateEnd(firstColHeader, firstWidth), firstWidth, 'left'),
    ...otherCols.map((col, i) => padCell(col.header, otherWidths[i] as number, col.align)),
  ];
  const headerLine = clampLine(`${INDENT}${headerParts.join(colGap)}`);
  const dividerWidth = Math.max(1, displayWidth(headerLine) - INDENT.length);
  const dividerLine = `${INDENT}${'─'.repeat(dividerWidth)}`;

  const lines = [headerLine, dividerLine];
  for (let rowIdx = 0; rowIdx < formattedFirst.length; rowIdx += 1) {
    const rowParts = [
      padCell(formattedFirst[rowIdx] as string, firstWidth, 'left'),
      ...otherCols.map((col, colIdx) =>
        padCell(col.values[rowIdx] as string, otherWidths[colIdx] as number, col.align),
      ),
    ];
    lines.push(clampLine(`${INDENT}${rowParts.join(colGap).trimEnd()}`));
  }
  return lines;
}

function renderSingleTable(rows: readonly BuildReport.SingleFaceRow[]): string[] {
  const labels = buildRowLabels(rows);
  const hasAnyMissing = rows.some((row) => row.status === 'emitted' && row.missingCount > 0);

  const cols: TableColumn[] = [
    {
      header: 'Input',
      align: 'right',
      values: rows.map((row) => (row.inputBytes !== null ? formatBytes(row.inputBytes) : '—')),
    },
    {
      header: 'Output',
      align: 'right',
      values: rows.map((row) =>
        row.status === 'emitted' && row.outputBytes !== null ? formatBytes(row.outputBytes) : '—',
      ),
    },
    {
      header: 'Delta',
      align: 'right',
      values: rows.map((row) =>
        row.status === 'skipped'
          ? 'skipped'
          : row.inputBytes !== null && row.outputBytes !== null
            ? formatDelta(row.inputBytes, row.outputBytes)
            : '—',
      ),
    },
    {
      header: 'Chars',
      align: 'right',
      values: rows.map((row) => (row.status === 'emitted' ? formatInt(row.matchedCount) : '—')),
    },
  ];

  if (hasAnyMissing) {
    cols.push({
      header: 'Missing',
      align: 'right',
      values: rows.map((row) =>
        row.status === 'emitted' && row.missingCount > 0 ? formatInt(row.missingCount) : '—',
      ),
    });
  }

  cols.push({
    header: 'Cache',
    align: 'left',
    values: rows.map((row) => (row.status === 'emitted' && row.cache !== null ? row.cache : '—')),
  });

  return renderTable('Face', labels, cols, truncateEnd);
}

function renderSplitTable(rows: readonly BuildReport.SplitFaceRow[]): string[] {
  const distinctProfiles = new Set(rows.map((row) => row.profileId));
  const mixedProfiles = distinctProfiles.size > 1;
  const singleProfile = distinctProfiles.size === 1 ? (rows[0]?.profileId ?? '') : '';
  const header = mixedProfiles ? 'Split' : `Split (${singleProfile})`;
  const baseLabels = buildRowLabels(rows);

  const labelEntries = rows.map((row, index) => ({
    base: baseLabels[index] as string,
    profileId: mixedProfiles ? row.profileId : '',
  }));

  const cols: TableColumn[] = [
    {
      header: 'Input',
      align: 'right',
      values: rows.map((row) => (row.inputBytes !== null ? formatBytes(row.inputBytes) : '—')),
    },
    {
      header: 'Critical',
      align: 'right',
      values: rows.map((row) => {
        if (row.status === 'skipped') {
          return '—';
        }
        if (row.criticalMode === 'disabled') {
          return 'off';
        }
        if (!row.hasCriticalMatch || row.criticalBytes === null) {
          return '0';
        }
        return formatBytes(row.criticalBytes);
      }),
    },
    {
      header: 'Total',
      align: 'right',
      values: rows.map((row) =>
        row.status === 'skipped'
          ? 'skipped'
          : row.totalBytes !== null
            ? formatBytes(row.totalBytes)
            : '—',
      ),
    },
    {
      header: 'Chunks',
      align: 'right',
      values: rows.map((row) => (row.status === 'emitted' ? formatInt(row.chunkCount) : '—')),
    },
    {
      header: 'Chars',
      align: 'right',
      values: rows.map((row) => (row.status === 'emitted' ? formatInt(row.coveredCount) : '—')),
    },
    {
      header: 'Cache',
      align: 'left',
      values: rows.map((row) => {
        if (row.status === 'skipped') {
          return '—';
        }
        if (!row.cacheEnabled) {
          return 'off';
        }
        return `${row.cachedChunkCount}/${row.totalChunkCount}`;
      }),
    },
  ];

  return renderTable(
    header,
    labelEntries.map((entry) => `${entry.base}\0${entry.profileId}`),
    cols,
    (encoded, maxWidth) => {
      const sep = encoded.indexOf('\0');
      const base = sep === -1 ? encoded : encoded.slice(0, sep);
      const profileId = sep === -1 ? '' : encoded.slice(sep + 1);
      return truncateWithProfileTag(base, profileId, maxWidth);
    },
  );
}

function formatKeyValueWrapped(key: string, items: readonly string[], separator: string): string[] {
  const prefix = `${INDENT}${padCell(key, FOOTER_KEY_WIDTH, 'left')}`;
  const continuationPrefix = ' '.repeat(INDENT.length + FOOTER_KEY_WIDTH);
  const maxContentWidth = MAX_LINE_WIDTH - INDENT.length - FOOTER_KEY_WIDTH;

  const lines: string[] = [];
  let current = '';

  for (const item of items) {
    if (current.length === 0) {
      current = displayWidth(item) <= maxContentWidth ? item : truncateEnd(item, maxContentWidth);
      continue;
    }
    const candidate = `${current}${separator}${item}`;
    if (displayWidth(candidate) <= maxContentWidth) {
      current = candidate;
    } else {
      lines.push(clampLine(`${lines.length === 0 ? prefix : continuationPrefix}${current}`));
      current = displayWidth(item) <= maxContentWidth ? item : truncateEnd(item, maxContentWidth);
    }
  }
  if (current.length > 0) {
    lines.push(clampLine(`${lines.length === 0 ? prefix : continuationPrefix}${current}`));
  }
  return lines;
}

function formatKeyValue(key: string, value: string): string {
  return clampLine(`${INDENT}${padCell(key, FOOTER_KEY_WIDTH, 'left')}${value}`);
}

function formatContributorScripts(scripts: readonly ScriptBreakdown.ScriptCount[]): string {
  if (scripts.length === 0) {
    return '—';
  }
  const top = scripts.slice(0, 2).map((entry) => `${entry.script} ${formatInt(entry.count)}`);
  const rest = scripts.length - top.length;
  const text = rest > 0 ? `${top.join(', ')} +${rest}` : top.join(', ');
  return truncateEnd(text, 24);
}

function renderContributorsSection(
  attribution: CodepointExtraction.ExtractionAttribution,
): string[] {
  const lines: string[] = [];

  if (attribution.files.length > 0) {
    const shown = attribution.files.slice(0, MAX_CONTRIBUTORS);
    lines.push('');
    lines.push(`${INDENT}Top non-ASCII contributors`);
    lines.push(
      ...renderTable(
        'Source',
        shown.map((entry) => entry.source),
        [
          {
            header: 'Scripts',
            align: 'left',
            values: shown.map((entry) => formatContributorScripts(entry.nonAsciiScripts)),
          },
          {
            header: 'Exclusive',
            align: 'right',
            values: shown.map((entry) =>
              entry.exclusiveNonAsciiCount > 0 ? formatInt(entry.exclusiveNonAsciiCount) : '—',
            ),
          },
          {
            header: 'Total',
            align: 'right',
            values: shown.map((entry) => formatInt(entry.nonAsciiCount)),
          },
        ],
        truncateMiddle,
        34,
      ),
    );
    const remaining = attribution.files.length - shown.length;
    if (remaining > 0) {
      lines.push(
        clampLine(
          `${INDENT}… and ${formatInt(remaining)} more ${remaining === 1 ? 'file' : 'files'}`,
        ),
      );
    }
  }

  if (attribution.additions.length > 0) {
    lines.push('');
    lines.push(`${INDENT}Configured additions`);
    lines.push(
      ...renderTable(
        'Source',
        attribution.additions.map((entry) => entry.kind),
        [
          {
            header: 'Distinct',
            align: 'right',
            values: attribution.additions.map((entry) => formatInt(entry.distinctCount)),
          },
          {
            header: 'Exclusive',
            align: 'right',
            values: attribution.additions.map((entry) =>
              entry.exclusiveCount > 0 ? formatInt(entry.exclusiveCount) : '—',
            ),
          },
        ],
        truncateEnd,
        24,
      ),
    );
  }

  return lines;
}

function formatOutputSummaryLines(report: BuildReport.BuildReport): string[] {
  const { stats } = report;
  const details: string[] = [];
  if (!report.cacheEnabled) {
    details.push('cache off');
    if (stats.deduplicatedRequests > 0) {
      details.push(`${formatInt(stats.deduplicatedRequests)} reused`);
    }
  } else {
    details.push(`${formatInt(stats.cacheHits)} hit`);
    details.push(`${formatInt(stats.cacheMisses)} miss`);
    if (stats.deduplicatedRequests > 0) {
      details.push(`${formatInt(stats.deduplicatedRequests)} reused`);
    }
  }
  const singleLine = `${formatInt(report.uniqueWoff2Count)} WOFF2 (${details.join(', ')})`;
  if (displayWidth(singleLine) <= MAX_LINE_WIDTH - INDENT.length - FOOTER_KEY_WIDTH) {
    return [formatKeyValue('Output', singleLine)];
  }
  return formatKeyValueWrapped(
    'Output',
    [`${formatInt(report.uniqueWoff2Count)} WOFF2`, ...details],
    ', ',
  );
}

function formatVerboseMetadataLines(report: BuildReport.BuildReport): string[] {
  if (report.level !== 'verbose' || !report.cacheEnabled) {
    return [];
  }
  const { stats } = report;
  const parts: string[] = [];
  if (stats.coverageCacheHits + stats.coverageCacheMisses > 0) {
    parts.push(
      `coverage ${formatInt(stats.coverageCacheHits)} hit, ${formatInt(stats.coverageCacheMisses)} miss`,
    );
  }
  if (stats.measurementsCacheHits + stats.measurementsCacheMisses > 0) {
    parts.push(
      `metrics ${formatInt(stats.measurementsCacheHits)} hit, ${formatInt(stats.measurementsCacheMisses)} miss`,
    );
  }
  if (parts.length === 0) {
    return [];
  }
  return formatKeyValueWrapped('Metadata', parts, '; ');
}

function formatHeaderLine(report: BuildReport.BuildReport): string {
  const base = `[glyfo] ${report.environment}`;
  if (report.outputDirLabel === undefined || report.outputDirLabel.length === 0) {
    return clampLine(base);
  }
  return clampLine(`${base} (${report.outputDirLabel})`);
}

export function formatBuildReport(report: BuildReport.BuildReport): string {
  if (report.outputs.length === 0) {
    return '';
  }

  const lines: string[] = [formatHeaderLine(report)];
  const multiOutput = report.outputs.length > 1;

  for (let i = 0; i < report.outputs.length; i += 1) {
    const output = report.outputs[i] as BuildReport.OutputReportData;
    if (multiOutput) {
      lines.push('');
      lines.push(clampLine(`${INDENT}Output ${i + 1}/${report.outputs.length}`));
    }

    if (output.singleFaces.length > 0) {
      lines.push('');
      lines.push(...renderSingleTable(output.singleFaces));
    }

    if (output.splitFaces.length > 0) {
      lines.push('');
      lines.push(...renderSplitTable(output.splitFaces));
    }

    lines.push('');
    if (output.extraction.performed) {
      const fileWord = output.extraction.scannedFileCount === 1 ? 'file' : 'files';
      lines.push(
        formatKeyValue(
          'Extracted',
          `${formatInt(output.extraction.codepointCount)} codepoints (${formatInt(output.extraction.scannedFileCount)} ${fileWord})`,
        ),
      );
      if (output.extraction.scripts.length > 0) {
        const items = output.extraction.scripts.map(
          (entry) => `${entry.script} ${formatInt(entry.count)}`,
        );
        lines.push(...formatKeyValueWrapped('Scripts', items, ', '));
      }
    } else {
      lines.push(formatKeyValue('Extracted', 'skipped'));
    }

    if (!multiOutput) {
      lines.push(...formatOutputSummaryLines(report));
      lines.push(...formatVerboseMetadataLines(report));
    }

    if (
      report.level === 'verbose' &&
      output.extraction.performed &&
      output.extraction.attribution !== undefined
    ) {
      lines.push(...renderContributorsSection(output.extraction.attribution));
    }
  }

  if (multiOutput) {
    lines.push('');
    lines.push(...formatOutputSummaryLines(report));
    lines.push(...formatVerboseMetadataLines(report));
  }

  return lines.join('\n');
}
