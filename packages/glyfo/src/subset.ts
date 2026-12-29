import { computeCacheKey, readCacheEntry, resolveCacheDir, writeCacheEntry } from './cache.ts';
import { resolveRequestedCodepoints, validateFeatureTags } from './policy.ts';
import type { SubsetOptions, SubsetResult } from './types.ts';
import { executeSubset, FontSession, getRawSession } from './wasm.ts';

export async function subsetFont(
  fontBytes: Uint8Array,
  options: SubsetOptions = {},
): Promise<SubsetResult> {
  const format = options.format ?? 'woff2';
  const preserveAllFeatures = options.preserveAllFeatures ?? false;
  const extraFeatures = validateFeatureTags(options.extraFeatures);
  const { effectiveCodepoints, excludedByFaceRangeCount } = resolveRequestedCodepoints(options);

  const cacheOption = options.cache;
  let cacheDir: string | null = null;
  let cacheKey: string | null = null;

  if (cacheOption) {
    cacheDir = resolveCacheDir(cacheOption);
    const keyInput = {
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
    cacheKey = computeCacheKey(keyInput);

    const cached = await readCacheEntry(cacheDir, cacheKey);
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

  const session = await FontSession.open(fontBytes);
  let result: SubsetResult;
  try {
    result = await executeSubset(getRawSession(session), {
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
    await writeCacheEntry(cacheDir, cacheKey, result.bytes, result.diagnostics);
  }

  return {
    ...result,
    fromCache: false,
    cacheKey,
  };
}
