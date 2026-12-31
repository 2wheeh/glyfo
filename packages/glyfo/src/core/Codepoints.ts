import * as CodepointExtraction from '../internal/CodepointExtraction.ts';
import type * as UnicodeRange from './UnicodeRange.ts';

export interface Source {
  readonly fileName: string;
  readonly content: string | Uint8Array;
}

export function extract(sources: Iterable<Source>, options: extract.Options = {}): extract.Result {
  const result = CodepointExtraction.extract(sources, {
    ...(options.extraChars !== undefined ? { extraChars: options.extraChars } : {}),
    ...(options.unicodeRanges !== undefined ? { unicodeRanges: options.unicodeRanges } : {}),
  });
  return {
    codepoints: result.codepoints,
    scannedFiles: result.scannedFiles,
    warnings: result.warnings,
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
