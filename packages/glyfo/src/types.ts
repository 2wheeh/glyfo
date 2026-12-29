export type InputFormat = 'sfnt' | 'woff2';
export type OutputFormat = 'woff2' | 'sfnt';
export type OutlineFormat = 'glyf' | 'cff' | 'cff2' | 'unknown';

export interface FontNames {
  readonly family: string | null;
  readonly familyKo: string | null;
  readonly subfamily: string | null;
  readonly fullName: string | null;
  readonly postscriptName: string | null;
}

export interface FontMetrics {
  readonly unitsPerEm: number;
  readonly ascent: number;
  readonly descent: number;
  readonly lineGap: number;
  readonly weightClass: number | null;
  readonly widthClass: number | null;
  readonly isItalic: boolean;
  readonly isMonospace: boolean;
  readonly useTypoMetrics: boolean;
}

export interface VariationAxis {
  readonly tag: string;
  readonly minValue: number;
  readonly defaultValue: number;
  readonly maxValue: number;
}

export interface FontMetadata {
  readonly format: OutlineFormat;
  readonly glyphCount: number;
  readonly names: FontNames;
  readonly metrics: FontMetrics;
  readonly axes: readonly VariationAxis[];
}

export interface GlyphAdvance {
  readonly codepoint: number;
  readonly advanceWidth: number | null;
}

export interface CacheOptions {
  readonly dir?: string;
  readonly version?: string;
}

export interface ExtractSource {
  readonly fileName: string;
  readonly content: string | Uint8Array;
}

export interface ExtractOptions {
  readonly extraChars?: string;
  readonly unicodeRanges?: string | readonly string[];
}

export interface ExtractResult {
  readonly codepoints: number[];
  readonly scannedFiles: string[];
  readonly warnings: string[];
}

export interface SubsetOptions {
  readonly codepoints?: Iterable<number>;
  readonly extraChars?: string;
  readonly unicodeRanges?: string | readonly string[];
  readonly faceUnicodeRange?: string | readonly string[];
  readonly format?: OutputFormat;
  readonly preserveAllFeatures?: boolean;
  readonly extraFeatures?: readonly string[];
  readonly cache?: boolean | CacheOptions;
}

export interface SubsetDiagnostics {
  readonly requestedCount: number;
  readonly excludedByFaceRangeCount: number;
  readonly matchedCount: number;
  readonly missingCount: number;
  readonly missingRatio: number;
  readonly missingCodepoints: readonly number[];
  readonly missingCodepointsTruncated: boolean;
  readonly mappedCount: number;
  readonly inputFormat: InputFormat;
  readonly outputFormat: OutputFormat;
  readonly inputBytes: number;
  readonly decodedSfntBytes: number;
  readonly subsetSfntBytes: number;
  readonly outputBytes: number;
  readonly emptySubset: boolean;
  readonly warning: string | null;
}

export interface SubsetResult {
  readonly bytes: Uint8Array;
  readonly format: OutputFormat;
  readonly fromCache: boolean;
  readonly cacheKey: string | null;
  readonly diagnostics: SubsetDiagnostics;
}

/** @internal */
export interface RawRustSubsetDiagnostics {
  readonly requestedCount: number;
  readonly matchedCount: number;
  readonly missingCount: number;
  readonly missingRatio: number;
  readonly missingCodepoints: readonly number[];
  readonly missingCodepointsTruncated: boolean;
  readonly mappedCount: number;
  readonly inputFormat: InputFormat;
  readonly inputBytes: number;
  readonly decodedSfntBytes: number;
  readonly subsetSfntBytes: number;
  readonly emptySubset: boolean;
  readonly warning: string | null;
}
