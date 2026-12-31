import path from 'node:path';

import * as UnicodeRange from '../core/UnicodeRange.ts';
import * as Comments from './Comments.ts';
import * as Escapes from './Escapes.ts';
import * as Scalar from './Scalar.ts';
import * as ScriptBreakdown from './ScriptBreakdown.ts';

const utf8Decoder = new TextDecoder('utf-8');

const HTML_EXTS = new Set(['.html', '.htm']);
const CSS_EXTS = new Set(['.css']);
const JS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx']);

const EXTRA_CHARS_OWNER = '\0extraChars';
const UNICODE_RANGES_OWNER = '\0unicodeRanges';

export interface ExtractionSource {
  readonly fileName: string;
  readonly content: string | Uint8Array;
}

export interface ExtractionOptions {
  readonly extraChars?: string;
  readonly unicodeRanges?: UnicodeRange.Input;
  readonly trackAttribution?: boolean;
}

export interface SourceContribution {
  readonly source: string;
  readonly nonAsciiCount: number;
  readonly exclusiveNonAsciiCount: number;
  readonly totalCount: number;
  readonly exclusiveTotalCount: number;
  readonly nonAsciiScripts: readonly ScriptBreakdown.ScriptCount[];
}

export interface ConfiguredAdditionContribution {
  readonly kind: 'extraChars' | 'unicodeRanges';
  readonly distinctCount: number;
  readonly exclusiveCount: number;
}

export interface ExtractionAttribution {
  readonly files: readonly SourceContribution[];
  readonly additions: readonly ConfiguredAdditionContribution[];
}

export interface ExtractionResult {
  readonly codepoints: number[];
  readonly scannedFiles: string[];
  readonly warnings: string[];
  readonly attribution?: ExtractionAttribution;
}

function asUtf8(content: string | Uint8Array): string {
  return typeof content === 'string' ? content : utf8Decoder.decode(content);
}

function recordOwnership(
  ownerByCodepoint: Map<number, string | null>,
  codepoints: Iterable<number>,
  owner: string,
): void {
  for (const cp of codepoints) {
    const existing = ownerByCodepoint.get(cp);
    if (existing === undefined) {
      ownerByCodepoint.set(cp, owner);
    } else if (existing !== owner) {
      ownerByCodepoint.set(cp, null);
    }
  }
}

export function extract(
  sources: Iterable<ExtractionSource>,
  options: ExtractionOptions = {},
): ExtractionResult {
  const codepointSet = new Set<number>();
  const scannedFiles: string[] = [];
  const warnings: string[] = [];
  const trackAttribution = options.trackAttribution === true;
  const perFileSets = trackAttribution ? new Map<string, Set<number>>() : null;

  for (const source of sources) {
    const ext = path.posix.extname(source.fileName).toLowerCase();
    const isHtml = HTML_EXTS.has(ext);
    const isCss = CSS_EXTS.has(ext);
    const isJs = JS_EXTS.has(ext);
    if (!isHtml && !isCss && !isJs) {
      continue;
    }

    const raw = asUtf8(source.content);
    const cleaned = isHtml
      ? Comments.stripHtml(raw)
      : isCss
        ? Comments.stripCss(raw)
        : Comments.stripJs(raw);

    let targetSet = codepointSet;
    if (perFileSets !== null) {
      let fileSet = perFileSets.get(source.fileName);
      if (fileSet === undefined) {
        fileSet = new Set<number>();
        perFileSets.set(source.fileName, fileSet);
      }
      targetSet = fileSet;
    }

    Scalar.collectFromString(cleaned, targetSet);
    if (isCss) {
      Escapes.decodeCss(cleaned, targetSet, warnings);
    } else if (isHtml) {
      Escapes.decodeHtml(cleaned, targetSet, warnings);
    } else {
      Escapes.decodeJs(cleaned, targetSet, warnings);
    }

    if (targetSet !== codepointSet) {
      for (const cp of targetSet) {
        codepointSet.add(cp);
      }
    }

    scannedFiles.push(source.fileName);
  }

  let extraCharsSet: Set<number> | null = null;
  if (options.extraChars !== undefined && options.extraChars.length > 0) {
    if (trackAttribution) {
      extraCharsSet = new Set<number>();
      Scalar.collectExtraChars(options.extraChars, extraCharsSet, warnings);
      for (const cp of extraCharsSet) {
        codepointSet.add(cp);
      }
    } else {
      Scalar.collectExtraChars(options.extraChars, codepointSet, warnings);
    }
  }

  let unicodeRangesSet: Set<number> | null = null;
  if (options.unicodeRanges !== undefined) {
    if (trackAttribution) {
      unicodeRangesSet = new Set<number>();
      for (const cp of UnicodeRange.parse(options.unicodeRanges)) {
        if (Scalar.isRenderable(cp)) {
          unicodeRangesSet.add(cp);
          codepointSet.add(cp);
        }
      }
    } else {
      for (const cp of UnicodeRange.parse(options.unicodeRanges)) {
        if (Scalar.isRenderable(cp)) {
          codepointSet.add(cp);
        }
      }
    }
  }

  const baseResult: ExtractionResult = {
    codepoints: Array.from(codepointSet).sort((a, b) => a - b),
    scannedFiles: scannedFiles.sort(),
    warnings,
  };

  if (perFileSets === null) {
    return baseResult;
  }

  const ownerByCodepoint = new Map<number, string | null>();
  for (const [fileName, fileSet] of perFileSets) {
    recordOwnership(ownerByCodepoint, fileSet, fileName);
  }
  if (extraCharsSet !== null) {
    recordOwnership(ownerByCodepoint, extraCharsSet, EXTRA_CHARS_OWNER);
  }
  if (unicodeRangesSet !== null) {
    recordOwnership(ownerByCodepoint, unicodeRangesSet, UNICODE_RANGES_OWNER);
  }

  const files: SourceContribution[] = [];
  for (const [fileName, fileSet] of perFileSets) {
    const nonAsciiSet = new Set<number>();
    let exclusiveNonAsciiCount = 0;
    let exclusiveTotalCount = 0;

    for (const cp of fileSet) {
      const isExclusive = ownerByCodepoint.get(cp) === fileName;
      if (isExclusive) {
        exclusiveTotalCount += 1;
      }
      if (ScriptBreakdown.isNonAscii(cp)) {
        nonAsciiSet.add(cp);
        if (isExclusive) {
          exclusiveNonAsciiCount += 1;
        }
      }
    }

    if (nonAsciiSet.size === 0) {
      continue;
    }

    files.push({
      source: fileName,
      nonAsciiCount: nonAsciiSet.size,
      exclusiveNonAsciiCount,
      totalCount: fileSet.size,
      exclusiveTotalCount,
      nonAsciiScripts: ScriptBreakdown.summarize(nonAsciiSet),
    });
  }

  files.sort((a, b) => {
    if (b.exclusiveNonAsciiCount !== a.exclusiveNonAsciiCount) {
      return b.exclusiveNonAsciiCount - a.exclusiveNonAsciiCount;
    }
    if (b.nonAsciiCount !== a.nonAsciiCount) {
      return b.nonAsciiCount - a.nonAsciiCount;
    }
    return a.source < b.source ? -1 : a.source > b.source ? 1 : 0;
  });

  const additions: ConfiguredAdditionContribution[] = [];
  if (extraCharsSet !== null && extraCharsSet.size > 0) {
    let exclusiveCount = 0;
    for (const cp of extraCharsSet) {
      if (ownerByCodepoint.get(cp) === EXTRA_CHARS_OWNER) {
        exclusiveCount += 1;
      }
    }
    additions.push({
      kind: 'extraChars',
      distinctCount: extraCharsSet.size,
      exclusiveCount,
    });
  }
  if (unicodeRangesSet !== null && unicodeRangesSet.size > 0) {
    let exclusiveCount = 0;
    for (const cp of unicodeRangesSet) {
      if (ownerByCodepoint.get(cp) === UNICODE_RANGES_OWNER) {
        exclusiveCount += 1;
      }
    }
    additions.push({
      kind: 'unicodeRanges',
      distinctCount: unicodeRangesSet.size,
      exclusiveCount,
    });
  }

  return {
    ...baseResult,
    attribution: {
      files,
      additions,
    },
  };
}
