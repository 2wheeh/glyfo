import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import {
  buildDiagnostics,
  resolveRequestedCodepoints,
  validateFeatureTags,
  validateScalarCodepoint,
} from './policy.ts';
import type {
  FontMetadata,
  GlyphAdvance,
  InputFormat,
  OutputFormat,
  RawRustSubsetDiagnostics,
  SubsetOptions,
  SubsetResult,
} from './types.ts';
import { encodeWoff2 } from './woff2.ts';

interface RawWasmSubsetOutput {
  sfnt_bytes(): Uint8Array;
  diagnostics_json(): string;
  free(): void;
}

export interface RawWasmFontSession {
  input_format(): string;
  mapped_codepoints(): Uint32Array;
  metadata_json(): string;
  glyph_advances_json(codepoints: Uint32Array): string;
  subset(codepoints: Uint32Array, options_json?: string | null): RawWasmSubsetOutput;
  free(): void;
}

interface RawWasmModule {
  default(arg: { module_or_path: Uint8Array }): Promise<unknown>;
  FontSession: new (font_bytes: Uint8Array) => RawWasmFontSession;
}

const rawSessionMap = new WeakMap<FontSession, RawWasmFontSession>();
let wasmModulePromise: Promise<RawWasmModule> | undefined;

function resolveWasmPaths(): { readonly jsUrl: URL; readonly wasmUrl: URL } {
  const candidates: readonly { readonly jsUrl: URL; readonly wasmUrl: URL }[] = [
    {
      jsUrl: new URL('./wasm/glyfo_wasm.js', import.meta.url),
      wasmUrl: new URL('./wasm/glyfo_wasm_bg.wasm', import.meta.url),
    },
    {
      jsUrl: new URL('../../../crates/glyfo-wasm/pkg/glyfo_wasm.js', import.meta.url),
      wasmUrl: new URL('../../../crates/glyfo-wasm/pkg/glyfo_wasm_bg.wasm', import.meta.url),
    },
  ];

  for (const candidate of candidates) {
    if (
      existsSync(fileURLToPath(candidate.jsUrl)) &&
      existsSync(fileURLToPath(candidate.wasmUrl))
    ) {
      return candidate;
    }
  }

  throw new Error('Compiled glyfo WASM artifact not found. Run "pnpm build:wasm" first.');
}

async function loadWasmModule(): Promise<RawWasmModule> {
  if (wasmModulePromise === undefined) {
    wasmModulePromise = (async (): Promise<RawWasmModule> => {
      const { jsUrl, wasmUrl } = resolveWasmPaths();
      const [mod, wasmBytes] = await Promise.all([
        import(/* @vite-ignore */ jsUrl.href) as Promise<RawWasmModule>,
        readFile(wasmUrl),
      ]);
      await mod.default({ module_or_path: wasmBytes });
      return mod;
    })().catch((err: unknown) => {
      wasmModulePromise = undefined;
      throw toError(err);
    });
  }
  return wasmModulePromise;
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

function parseInputFormat(raw: string): InputFormat {
  if (raw === 'sfnt' || raw === 'woff2') {
    return raw;
  }
  throw new Error(`Unexpected font input format from WASM core: ${raw}`);
}

export interface ResolvedSubsetCall {
  readonly effectiveCodepoints: readonly number[];
  readonly excludedByFaceRangeCount: number;
  readonly format: OutputFormat;
  readonly preserveAllFeatures: boolean;
  readonly extraFeatures: readonly string[];
}

export async function executeSubset(
  raw: RawWasmFontSession,
  call: ResolvedSubsetCall,
): Promise<SubsetResult> {
  const optionsJson = JSON.stringify({
    preserveAllFeatures: call.preserveAllFeatures,
    extraFeatures: call.extraFeatures,
  });

  let output: RawWasmSubsetOutput;
  try {
    output = raw.subset(new Uint32Array(call.effectiveCodepoints), optionsJson);
  } catch (err) {
    throw toError(err);
  }

  let sfntBytes: Uint8Array;
  let rawDiag: RawRustSubsetDiagnostics;
  try {
    sfntBytes = output.sfnt_bytes();
    rawDiag = JSON.parse(output.diagnostics_json()) as RawRustSubsetDiagnostics;
  } finally {
    output.free();
  }

  const bytes =
    !rawDiag.emptySubset && call.format === 'woff2' ? await encodeWoff2(sfntBytes) : sfntBytes;
  const diagnostics = buildDiagnostics(rawDiag, {
    excludedByFaceRangeCount: call.excludedByFaceRangeCount,
    outputFormat: call.format,
    outputBytes: bytes.byteLength,
  });

  return {
    bytes,
    format: call.format,
    fromCache: false,
    cacheKey: null,
    diagnostics,
  };
}

export function getRawSession(session: FontSession): RawWasmFontSession {
  const raw = rawSessionMap.get(session);
  if (raw === undefined) {
    throw new Error('FontSession has been disposed.');
  }
  return raw;
}

export class FontSession implements Disposable {
  readonly inputFormat: InputFormat;
  #raw: RawWasmFontSession;
  #disposed = false;

  private constructor(raw: RawWasmFontSession, inputFormat: InputFormat) {
    this.#raw = raw;
    this.inputFormat = inputFormat;
    rawSessionMap.set(this, raw);
  }

  static async open(fontBytes: Uint8Array): Promise<FontSession> {
    const mod = await loadWasmModule();
    let raw: RawWasmFontSession;
    try {
      raw = new mod.FontSession(fontBytes);
    } catch (err) {
      throw toError(err);
    }
    return new FontSession(raw, parseInputFormat(raw.input_format()));
  }

  #assertAlive(): RawWasmFontSession {
    if (this.#disposed) {
      throw new Error('FontSession has been disposed.');
    }
    return this.#raw;
  }

  mappedCodepoints(): Uint32Array {
    return this.#assertAlive().mapped_codepoints();
  }

  metadata(): FontMetadata {
    const raw = this.#assertAlive();
    try {
      return JSON.parse(raw.metadata_json()) as FontMetadata;
    } catch (err) {
      throw toError(err);
    }
  }

  glyphAdvances(codepoints: Iterable<number>): GlyphAdvance[] {
    const raw = this.#assertAlive();
    const validated: number[] = [];
    for (const cp of codepoints) {
      validated.push(validateScalarCodepoint(cp));
    }
    try {
      return JSON.parse(raw.glyph_advances_json(new Uint32Array(validated))) as GlyphAdvance[];
    } catch (err) {
      throw toError(err);
    }
  }

  async subset(options: SubsetOptions = {}): Promise<SubsetResult> {
    const raw = this.#assertAlive();
    const extraFeatures = validateFeatureTags(options.extraFeatures);
    const { effectiveCodepoints, excludedByFaceRangeCount } = resolveRequestedCodepoints(options);
    return executeSubset(raw, {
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
