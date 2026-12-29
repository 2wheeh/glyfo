export interface ManifestEntry {
  file: string;
  isEntry?: boolean;
  css?: string[];
  assets?: string[];
  [key: string]: unknown;
}

export type ManifestMap = Record<string, ManifestEntry>;

export function resolveManifestFileName(
  manifestOption: boolean | string | undefined,
): string | null {
  if (!manifestOption) {
    return null;
  }
  return typeof manifestOption === 'string' ? manifestOption : '.vite/manifest.json';
}

export function patchManifest(
  manifest: ManifestMap,
  fontsCssFileNames: string | readonly string[] | null,
  woff2FileNames: readonly string[],
): ManifestMap {
  const cssToAdd =
    fontsCssFileNames === null
      ? []
      : typeof fontsCssFileNames === 'string'
        ? [fontsCssFileNames]
        : fontsCssFileNames;
  const updated: ManifestMap = {};
  for (const [key, entry] of Object.entries(manifest)) {
    if (entry.isEntry === true) {
      let nextCss = entry.css;
      if (cssToAdd.length > 0) {
        const css = Array.isArray(entry.css) ? [...entry.css] : [];
        for (const cssFile of cssToAdd) {
          if (!css.includes(cssFile)) {
            css.push(cssFile);
          }
        }
        nextCss = css;
      }
      const assets = Array.isArray(entry.assets) ? [...entry.assets] : [];
      for (const wf of woff2FileNames) {
        if (!assets.includes(wf)) {
          assets.push(wf);
        }
      }
      updated[key] = {
        ...entry,
        ...(nextCss !== undefined ? { css: nextCss } : {}),
        assets,
      };
    } else {
      updated[key] = entry;
    }
  }
  return updated;
}
