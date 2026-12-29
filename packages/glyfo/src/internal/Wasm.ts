import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import type * as Font from '../core/Font.ts';
import * as Policy from './Policy.ts';
import * as Woff2 from './Woff2.ts';

interface RawSubsetOutput {
  take_sfnt_bytes(): Uint8Array;
  take_diagnostics_json(): string;
  free(): void;
}

export interface RawSession {
  input_format(): string;
  mapped_codepoints(): Uint32Array;
  variation_mappings(): Uint32Array;
  metadata_json(): string;
  glyph_advances_json(codepoints: Uint32Array): string;
  subset(codepoints: Uint32Array, options_json?: string | null): RawSubsetOutput;
  free(): void;
}

export interface RawModule {
  default(arg: { module_or_path: Uint8Array }): Promise<unknown>;
  FontSession: new (font_bytes: Uint8Array) => RawSession;
}

export interface SubsetCall {
  readonly effectiveCodepoints: readonly number[];
  readonly excludedByFaceRangeCount: number;
  readonly format: Font.OutputFormat;
  readonly preserveAllFeatures: boolean;
  readonly extraFeatures: readonly string[];
}

let wasmModulePromise: Promise<RawModule> | undefined;

function resolveWasmPaths(): { readonly jsUrl: URL; readonly wasmUrl: URL } {
  const candidates: readonly { readonly jsUrl: URL; readonly wasmUrl: URL }[] = [
    {
      jsUrl: new URL('./wasm/glyfo_wasm.js', import.meta.url),
      wasmUrl: new URL('./wasm/glyfo_wasm_bg.wasm', import.meta.url),
    },
    {
      jsUrl: new URL('../../../../crates/glyfo-wasm/pkg/glyfo_wasm.js', import.meta.url),
      wasmUrl: new URL('../../../../crates/glyfo-wasm/pkg/glyfo_wasm_bg.wasm', import.meta.url),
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

export function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export function parseInputFormat(raw: string): Font.InputFormat {
  if (raw === 'sfnt' || raw === 'woff2') {
    return raw;
  }
  throw new Error(`Unexpected font input format from WASM core: ${raw}`);
}

export async function load(): Promise<RawModule> {
  if (wasmModulePromise === undefined) {
    wasmModulePromise = (async (): Promise<RawModule> => {
      const { jsUrl, wasmUrl } = resolveWasmPaths();
      const [mod, wasmBytes] = await Promise.all([
        import(/* @vite-ignore */ jsUrl.href) as Promise<RawModule>,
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

export async function executeSubset(
  raw: RawSession,
  call: SubsetCall,
): Promise<Font.subset.Result> {
  const optionsJson = JSON.stringify({
    preserveAllFeatures: call.preserveAllFeatures,
    extraFeatures: call.extraFeatures,
  });

  let output: RawSubsetOutput;
  try {
    output = raw.subset(new Uint32Array(call.effectiveCodepoints), optionsJson);
  } catch (err) {
    throw toError(err);
  }

  let sfntBytes: Uint8Array;
  let rawDiag: Policy.RawRustDiagnostics;
  try {
    sfntBytes = output.take_sfnt_bytes();
    rawDiag = JSON.parse(output.take_diagnostics_json()) as Policy.RawRustDiagnostics;
  } finally {
    output.free();
  }

  const bytes =
    !rawDiag.emptySubset && call.format === 'woff2' ? await Woff2.encode(sfntBytes) : sfntBytes;
  const diagnostics = Policy.buildDiagnostics(rawDiag, {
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
