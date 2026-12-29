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
  fontsCssFileName: string,
  woff2FileNames: readonly string[],
): ManifestMap {
  const updated: ManifestMap = {};
  for (const [key, entry] of Object.entries(manifest)) {
    if (entry.isEntry === true) {
      const css = Array.isArray(entry.css) ? [...entry.css] : [];
      if (!css.includes(fontsCssFileName)) {
        css.push(fontsCssFileName);
      }
      const assets = Array.isArray(entry.assets) ? [...entry.assets] : [];
      for (const wf of woff2FileNames) {
        if (!assets.includes(wf)) {
          assets.push(wf);
        }
      }
      updated[key] = { ...entry, css, assets };
    } else {
      updated[key] = entry;
    }
  }
  return updated;
}
