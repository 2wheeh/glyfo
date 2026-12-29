import * as Cache from '../internal/Cache.ts';
import * as Policy from '../internal/Policy.ts';
import * as Scalar from '../internal/Scalar.ts';
import * as SessionAccess from '../internal/SessionAccess.ts';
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

export class Session implements Disposable {
  readonly inputFormat: InputFormat;
  #raw: Wasm.RawSession;
  #fontDigest: string | null;
  #disposed = false;

  private constructor(raw: Wasm.RawSession, inputFormat: InputFormat, fontDigest: string | null) {
    this.#raw = raw;
    this.inputFormat = inputFormat;
    this.#fontDigest = fontDigest;
    SessionAccess.register(this, raw);
  }

  static async open(fontBytes: Uint8Array): Promise<Session> {
    // Snapshot public input bytes synchronously before any async boundary so later
    // in-place caller mutations can never desync the cached digest from decoded bytes.
    const pendingDigest = SessionAccess.takePendingDigest(fontBytes);
    const immutableBytes = pendingDigest === undefined ? new Uint8Array(fontBytes) : fontBytes;
    const fontDigest =
      pendingDigest === undefined ? Cache.hashBytes(immutableBytes) : pendingDigest;
    const mod = await Wasm.load();
    let raw: Wasm.RawSession;
    try {
      raw = new mod.FontSession(immutableBytes);
    } catch (err) {
      throw Wasm.toError(err);
    }
    return new Session(raw, Wasm.parseInputFormat(raw.input_format()), fontDigest);
  }

  #assertAlive(): Wasm.RawSession {
    if (this.#disposed) {
      throw new Error('Font.Session has been disposed.');
    }
    return this.#raw;
  }

  #requireFontDigest(): string {
    if (this.#fontDigest === null) {
      throw new Error('Disk caching is unavailable on an unhashed internal Font.Session.');
    }
    return this.#fontDigest;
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
    this.#assertAlive();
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
        fontDigest: this.#requireFontDigest(),
        codepoints: effectiveCodepoints,
        format,
        preserveAllFeatures,
        extraFeatures,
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
          diagnostics: Policy.applyExcludedByFaceRangeCount(
            cached.diagnostics,
            excludedByFaceRangeCount,
          ),
        };
      }
    }

    // Re-check liveness after async cache lookup so disposal during Cache.read()
    // fails cleanly instead of dereferencing a freed WASM session pointer.
    const raw = this.#assertAlive();
    const result = await Wasm.executeSubset(raw, {
      effectiveCodepoints,
      excludedByFaceRangeCount,
      format,
      preserveAllFeatures,
      extraFeatures,
    });

    if (cacheDir !== null && cacheKey !== null && !result.diagnostics.emptySubset) {
      await Cache.write(
        cacheDir,
        cacheKey,
        result.bytes,
        Policy.toCanonicalCacheDiagnostics(result.diagnostics),
      );
    }

    return {
      ...result,
      fromCache: false,
      cacheKey,
    };
  }

  free(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    SessionAccess.unregister(this);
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
  // Snapshot caller bytes via `new Uint8Array(...)` (not `.slice()`, which returns a shared view
  // on Node.js `Buffer`) before any async cache/WASM work.
  const snapshot = new Uint8Array(fontBytes);
  const format = options.format ?? 'woff2';
  const preserveAllFeatures = options.preserveAllFeatures ?? false;
  const extraFeatures = Policy.validateFeatureTags(options.extraFeatures);
  const { effectiveCodepoints, excludedByFaceRangeCount } = Policy.resolveCodepoints(options);

  const cacheOption = options.cache;
  let cacheDir: string | null = null;
  let cacheKey: string | null = null;
  let fontDigest: string | null = null;

  if (cacheOption) {
    cacheDir = Cache.resolveDir(cacheOption);
    fontDigest = Cache.hashBytes(snapshot);
    const keyInput: Cache.KeyInput = {
      fontDigest,
      codepoints: effectiveCodepoints,
      format,
      preserveAllFeatures,
      extraFeatures,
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
        diagnostics: Policy.applyExcludedByFaceRangeCount(
          cached.diagnostics,
          excludedByFaceRangeCount,
        ),
      };
    }
  }

  SessionAccess.setPendingDigest(snapshot, fontDigest);
  let session: Session;
  try {
    session = await open(snapshot);
  } finally {
    SessionAccess.takePendingDigest(snapshot);
  }
  let result: subset.Result;
  try {
    result = await Wasm.executeSubset(SessionAccess.getRawSession(session), {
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
    await Cache.write(
      cacheDir,
      cacheKey,
      result.bytes,
      Policy.toCanonicalCacheDiagnostics(result.diagnostics),
    );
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
