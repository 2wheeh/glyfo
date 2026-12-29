import path from 'node:path';

import * as Comments from '../internal/Comments.ts';
import * as Escapes from '../internal/Escapes.ts';
import * as Scalar from '../internal/Scalar.ts';
import * as UnicodeRange from './UnicodeRange.ts';

const utf8Decoder = new TextDecoder('utf-8');

const HTML_EXTS = new Set(['.html', '.htm']);
const CSS_EXTS = new Set(['.css']);
const JS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx']);

export interface Source {
  readonly fileName: string;
  readonly content: string | Uint8Array;
}

function asUtf8(content: string | Uint8Array): string {
  return typeof content === 'string' ? content : utf8Decoder.decode(content);
}

export function extract(sources: Iterable<Source>, options: extract.Options = {}): extract.Result {
  const codepointSet = new Set<number>();
  const scannedFiles: string[] = [];
  const warnings: string[] = [];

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

    Scalar.collectFromString(cleaned, codepointSet);
    if (isCss) {
      Escapes.decodeCss(cleaned, codepointSet, warnings);
    } else if (isHtml) {
      Escapes.decodeHtml(cleaned, codepointSet, warnings);
    } else {
      Escapes.decodeJs(cleaned, codepointSet, warnings);
    }

    scannedFiles.push(source.fileName);
  }

  if (options.extraChars !== undefined && options.extraChars.length > 0) {
    Scalar.collectExtraChars(options.extraChars, codepointSet, warnings);
  }

  if (options.unicodeRanges !== undefined) {
    for (const cp of UnicodeRange.parse(options.unicodeRanges)) {
      if (Scalar.isRenderable(cp)) {
        codepointSet.add(cp);
      }
    }
  }

  return {
    codepoints: Array.from(codepointSet).sort((a, b) => a - b),
    scannedFiles: scannedFiles.sort(),
    warnings,
  };
}

export declare namespace extract {
  export interface Options {
    readonly extraChars?: string;
    readonly unicodeRanges?: UnicodeRange.Input;
  }

  export interface Result {
    readonly codepoints: number[];
    readonly scannedFiles: string[];
    readonly warnings: string[];
  }
}
