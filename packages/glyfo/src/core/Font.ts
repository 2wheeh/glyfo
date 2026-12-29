import * as Cache from '../internal/Cache.ts';
import * as Policy from '../internal/Policy.ts';
import * as Scalar from '../internal/Scalar.ts';
import * as Wasm from '../internal/Wasm.ts';
import type * as UnicodeRange from './UnicodeRange.ts';

export type InputFormat = 'sfnt' | 'woff2';
export type OutputFormat = 'woff2' | 'sfnt';
export type OutlineFormat = 'glyf' | 'cff' | 'cff2' | 'unknown';

export interface Names {
  readonly family: string | null;
  readonly familyKo: string | null;
  readonly subfamily: string | null;
  readonly fullName: string | null;
  readonly postscriptName: string | null;
}

export interface Metrics {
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

export interface Metadata {
  readonly format: OutlineFormat;
  readonly glyphCount: number;
  readonly names: Names;
  readonly metrics: Metrics;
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

export interface Diagnostics {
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

const rawSessionMap = new WeakMap<Session, Wasm.RawSession>();

function getRawSession(session: Session): Wasm.RawSession {
  const raw = rawSessionMap.get(session);
  if (raw === undefined) {
    throw new Error('Font.Session has been disposed.');
  }
  return raw;
}

export class Session implements Disposable {
  readonly inputFormat: InputFormat;
  #raw: Wasm.RawSession;
  #disposed = false;

  private constructor(raw: Wasm.RawSession, inputFormat: InputFormat) {
    this.#raw = raw;
    this.inputFormat = inputFormat;
    rawSessionMap.set(this, raw);
  }

  static async open(fontBytes: Uint8Array): Promise<Session> {
    const mod = await Wasm.load();
    let raw: Wasm.RawSession;
    try {
      raw = new mod.FontSession(fontBytes);
    } catch (err) {
      throw Wasm.toError(err);
    }
    return new Session(raw, Wasm.parseInputFormat(raw.input_format()));
  }

  #assertAlive(): Wasm.RawSession {
    if (this.#disposed) {
      throw new Error('Font.Session has been disposed.');
    }
    return this.#raw;
  }

  mappedCodepoints(): Uint32Array {
    return this.#assertAlive().mapped_codepoints();
  }

  metadata(): Metadata {
    const raw = this.#assertAlive();
    try {
      return JSON.parse(raw.metadata_json()) as Metadata;
    } catch (err) {
      throw Wasm.toError(err);
    }
  }

  glyphAdvances(codepoints: Iterable<number>): GlyphAdvance[] {
    const raw = this.#assertAlive();
    const validated: number[] = [];
    for (const cp of codepoints) {
      validated.push(Scalar.assertScalar(cp));
    }
    try {
      return JSON.parse(raw.glyph_advances_json(new Uint32Array(validated))) as GlyphAdvance[];
    } catch (err) {
      throw Wasm.toError(err);
    }
  }

  async subset(options: subset.Options = {}): Promise<subset.Result> {
    const raw = this.#assertAlive();
    const extraFeatures = Policy.validateFeatureTags(options.extraFeatures);
    const { effectiveCodepoints, excludedByFaceRangeCount } = Policy.resolveCodepoints(options);
    return Wasm.executeSubset(raw, {
      effectiveCodepoints,
      excludedByFaceRangeCount,
      format: options.format ?? 'woff2',
      preserveAllFeatures: options.preserveAllFeatures ?? false,
      extraFeatures,
    });
  }

  free(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    rawSessionMap.delete(this);
    this.#raw.free();
  }

  [Symbol.dispose](): void {
    this.free();
  }
}

export async function open(fontBytes: Uint8Array): Promise<Session> {
  return Session.open(fontBytes);
}

export async function subset(
  fontBytes: Uint8Array,
  options: subset.Options = {},
): Promise<subset.Result> {
  const format = options.format ?? 'woff2';
  const preserveAllFeatures = options.preserveAllFeatures ?? false;
  const extraFeatures = Policy.validateFeatureTags(options.extraFeatures);
  const { effectiveCodepoints, excludedByFaceRangeCount } = Policy.resolveCodepoints(options);

  const cacheOption = options.cache;
  let cacheDir: string | null = null;
  let cacheKey: string | null = null;

  if (cacheOption) {
    cacheDir = Cache.resolveDir(cacheOption);
    const keyInput: Cache.KeyInput = {
      fontBytes,
      codepoints: effectiveCodepoints,
      format,
      preserveAllFeatures,
      extraFeatures,
      excludedByFaceRangeCount,
      ...(cacheOption !== true && cacheOption.version !== undefined
        ? { version: cacheOption.version }
        : {}),
    };
    cacheKey = Cache.computeKey(keyInput);

    const cached = await Cache.read(cacheDir, cacheKey);
    if (cached.status === 'hit') {
      return {
        bytes: cached.bytes,
        format,
        fromCache: true,
        cacheKey,
        diagnostics: cached.diagnostics,
      };
    }
  }

  const session = await open(fontBytes);
  let result: subset.Result;
  try {
    result = await Wasm.executeSubset(getRawSession(session), {
      effectiveCodepoints,
      excludedByFaceRangeCount,
      format,
      preserveAllFeatures,
      extraFeatures,
    });
  } finally {
    session.free();
  }

  if (cacheDir !== null && cacheKey !== null && !result.diagnostics.emptySubset) {
    await Cache.write(cacheDir, cacheKey, result.bytes, result.diagnostics);
  }

  return {
    ...result,
    fromCache: false,
    cacheKey,
  };
}

export declare namespace subset {
  export interface Options {
    readonly codepoints?: Iterable<number>;
    readonly extraChars?: string;
    readonly unicodeRanges?: UnicodeRange.Input;
    readonly faceUnicodeRange?: UnicodeRange.Input;
    readonly format?: OutputFormat;
    readonly preserveAllFeatures?: boolean;
    readonly extraFeatures?: readonly string[];
    readonly cache?: boolean | CacheOptions;
  }

  export interface Result {
    readonly bytes: Uint8Array;
    readonly format: OutputFormat;
    readonly fromCache: boolean;
    readonly cacheKey: string | null;
    readonly diagnostics: Diagnostics;
  }
}
