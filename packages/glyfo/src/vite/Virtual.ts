import path from 'node:path';

export const VIRTUAL_FONTS_CSS_ID = 'virtual:glyfo/fonts.css';
export const VIRTUAL_MANIFEST_ID = 'virtual:glyfo/manifest';
export const VIRTUAL_INTERNAL_SNAPSHOT_ID = 'virtual:glyfo/internal-snapshot';

export const RESOLVED_DEV_FONTS_CSS_ID = '\0virtual:glyfo/fonts.css';
export const RESOLVED_DEV_FONTS_CSS_URL_ID = '\0glyfo:dev-fonts-css-url.js';
export const RESOLVED_PROD_FONTS_MARKER_ID = '\0glyfo:fonts-marker.js';
export const RESOLVED_PROD_FONTS_CSS_URL_ID = '\0glyfo:prod-fonts-css-url.js';
export const RESOLVED_SSR_FONTS_NOOP_ID = '\0glyfo:ssr-fonts-noop.js';
export const RESOLVED_MANIFEST_ID = '\0glyfo:manifest.js';
export const RESOLVED_INTERNAL_SNAPSHOT_ID = '\0glyfo:internal-snapshot.js';

export const DEV_FONT_PREFIX = '@glyfo/fonts/';
export const DEV_CSS_PATH = '@glyfo/fonts.css';

export type FontMimeType = 'font/woff2' | 'font/ttf' | 'font/otf';
export type FontRole = 'single' | 'critical';

export interface FontAsset {
  readonly family: string;
  readonly weight: string;
  readonly style: string;
  readonly role: FontRole;
  readonly href: string;
  readonly type: FontMimeType;
  readonly preload: boolean;
  readonly tags: readonly string[];
  readonly unicodeRange?: string;
}

export interface PreloadFilter {
  readonly family?: string | readonly string[];
  readonly weight?: string | number | readonly (string | number)[];
  readonly style?: string | readonly string[];
  readonly role?: FontRole | readonly FontRole[];
  readonly tag?: string | readonly string[];
  readonly preload?: 'configured' | 'all';
}

export interface FontPreloadLink {
  readonly rel: 'preload';
  readonly as: 'font';
  readonly href: string;
  readonly type: FontMimeType;
  readonly crossOrigin: 'anonymous';
}

export interface FontSnapshot {
  readonly version: 1;
  readonly mode: 'dev' | 'prod';
  readonly cssHref: string | null;
  readonly fonts: readonly FontAsset[];
  readonly variables: Readonly<Record<string, `--${string}`>>;
  readonly devServerId?: string;
}

export interface BundleChunkLike {
  readonly type: 'chunk';
  readonly fileName: string;
  readonly isEntry: boolean;
  readonly imports: readonly string[];
  readonly moduleIds: readonly string[];
  readonly code?: string;
  readonly viteMetadata?: {
    readonly importedCss: Set<string>;
    readonly importedAssets: Set<string>;
  };
}

export interface BundleAssetLike {
  readonly type: 'asset';
  readonly fileName: string;
  readonly name?: string | undefined;
  readonly names?: readonly string[] | undefined;
  readonly originalFileName?: string | null | undefined;
  readonly originalFileNames?: readonly string[] | undefined;
  readonly source: string | Uint8Array;
}

export type BundleEntryLike = BundleChunkLike | BundleAssetLike;

export interface ClientVirtualUsage {
  readonly markerChunks: readonly BundleChunkLike[];
  readonly staticEntryChunks: readonly BundleChunkLike[];
  readonly lazyOnlyMarkerChunks: readonly BundleChunkLike[];
  readonly urlChunks: readonly BundleChunkLike[];
  readonly urlStaticEntryChunks: readonly BundleChunkLike[];
  readonly manifestChunks: readonly BundleChunkLike[];
  readonly hasSnapshotImport: boolean;
  readonly hasSideEffectImport: boolean;
  readonly hasUrlImport: boolean;
  readonly hasManifestImport: boolean;
  readonly hasAnyVirtualImport: boolean;
}

export function stripQuery(id: string): string {
  const idx = id.indexOf('?');
  return idx === -1 ? id : id.slice(0, idx);
}

export function splitIdAndQuery(id: string): { readonly base: string; readonly query: string } {
  const idx = id.indexOf('?');
  if (idx === -1) {
    return { base: id, query: '' };
  }
  return { base: id.slice(0, idx), query: id.slice(idx) };
}

export function hasUrlQueryParam(query: string): boolean {
  if (query.length <= 1) {
    return false;
  }
  return new URLSearchParams(query.slice(1)).has('url');
}

export function toAsciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}

export function normalizeTags(tags: readonly string[] | undefined): string[] {
  if (tags === undefined || tags.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const key = toAsciiLower(trimmed);
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(trimmed);
    }
  }
  return normalized;
}

export function canonicalWeight(weight: string | number | undefined): string {
  if (weight === undefined) {
    return '400';
  }
  if (typeof weight === 'number') {
    return String(weight);
  }
  const normalized = weight.trim().replace(/\s+/g, ' ').toLowerCase();
  if (normalized === '' || normalized === 'normal') {
    return '400';
  }
  if (normalized === 'bold') {
    return '700';
  }
  return normalized;
}

export function canonicalStyle(style: string | undefined): string {
  if (style === undefined) {
    return 'normal';
  }
  const normalized = style.trim().replace(/\s+/g, ' ').toLowerCase();
  return normalized.length === 0 ? 'normal' : normalized;
}

export function parseWeightRange(value: string | number): readonly [number, number] | null {
  const normalized = canonicalWeight(value);
  const parts = normalized.split(' ');
  if (parts.length === 1) {
    const num = Number(parts[0]);
    return Number.isFinite(num) ? [num, num] : null;
  }
  if (parts.length === 2) {
    const min = Number(parts[0]);
    const max = Number(parts[1]);
    if (Number.isFinite(min) && Number.isFinite(max)) {
      return min <= max ? [min, max] : [max, min];
    }
  }
  return null;
}

export function weightsMatch(faceWeight: string, queryWeight: string | number): boolean {
  const faceRange = parseWeightRange(faceWeight);
  const queryRange = parseWeightRange(queryWeight);
  if (faceRange !== null && queryRange !== null) {
    return faceRange[0] <= queryRange[1] && queryRange[0] <= faceRange[1];
  }
  return canonicalWeight(faceWeight) === canonicalWeight(queryWeight);
}

export function stylesMatch(faceStyle: string, queryStyle: string): boolean {
  const canonicalFace = canonicalStyle(faceStyle);
  const canonicalQuery = canonicalStyle(queryStyle);
  if (canonicalFace === canonicalQuery) {
    return true;
  }
  if (canonicalQuery === 'oblique' && canonicalFace.startsWith('oblique ')) {
    return true;
  }
  return false;
}

function toArray<T>(value: T | readonly T[]): readonly T[] {
  return Array.isArray(value) ? (value as readonly T[]) : [value as T];
}

function matchesNonPreloadFilter(face: FontAsset, filter: PreloadFilter): boolean {
  if (filter.family !== undefined) {
    const families = toArray(filter.family).map((f) => toAsciiLower(f.trim()));
    if (!families.includes(toAsciiLower(face.family.trim()))) {
      return false;
    }
  }
  if (filter.weight !== undefined) {
    const weights = toArray(filter.weight);
    if (!weights.some((w) => weightsMatch(face.weight, w))) {
      return false;
    }
  }
  if (filter.style !== undefined) {
    const styles = toArray(filter.style);
    if (!styles.some((s) => stylesMatch(face.style, s))) {
      return false;
    }
  }
  if (filter.role !== undefined) {
    const roles = toArray(filter.role);
    if (!roles.includes(face.role)) {
      return false;
    }
  }
  if (filter.tag !== undefined) {
    const queryTags = toArray(filter.tag).map((t) => toAsciiLower(String(t).trim()));
    if (queryTags.length === 0 || face.tags.length === 0) {
      return false;
    }
    const faceTagsLower = face.tags.map((t) => toAsciiLower(t));
    if (!queryTags.some((qt) => qt.length > 0 && faceTagsLower.includes(qt))) {
      return false;
    }
  }
  return true;
}

export function filterPreloadLinks(
  snapshot: FontSnapshot,
  filter?: PreloadFilter,
  onWarn?: (message: string) => void,
): FontPreloadLink[] {
  const effectiveFilter = filter ?? {};
  const includeAll = effectiveFilter.preload === 'all';
  const matchedIgnoringPreload = snapshot.fonts.filter((face) =>
    matchesNonPreloadFilter(face, effectiveFilter),
  );
  const selected = includeAll
    ? matchedIgnoringPreload
    : matchedIgnoringPreload.filter((face) => face.preload);

  if (
    snapshot.mode === 'dev' &&
    filter !== undefined &&
    !includeAll &&
    selected.length === 0 &&
    matchedIgnoringPreload.length > 0 &&
    !snapshot.fonts.some((face) => face.preload)
  ) {
    onWarn?.(
      '[glyfo] preloadLinks(...) returned no links because no font faces have `preload: true` configured. Set `preload: true` on the faces you want to preload, or pass `{ preload: "all" }`.',
    );
  }

  const seenHrefs = new Set<string>();
  const links: FontPreloadLink[] = [];
  for (const face of selected) {
    if (seenHrefs.has(face.href)) {
      continue;
    }
    seenHrefs.add(face.href);
    links.push({
      rel: 'preload',
      as: 'font',
      href: face.href,
      type: face.type,
      crossOrigin: 'anonymous',
    });
  }
  return links;
}

export function renderSnapshotModuleCode(snapshot: FontSnapshot): string {
  return `export default ${JSON.stringify(snapshot)};\n`;
}

export function renderProdCssUrlModuleCode(): string {
  return `import snapshot from ${JSON.stringify(VIRTUAL_INTERNAL_SNAPSHOT_ID)};\nexport default snapshot.cssHref ?? '';\n`;
}

export function renderDevCssUrlModuleCode(cssHref: string | null): string {
  return `export default ${JSON.stringify(cssHref ?? '')};\n`;
}

export function renderManifestModuleCode(mode: 'dev' | 'prod'): string {
  const devWarnHelper =
    mode === 'dev'
      ? `
const WARN_SYMBOL = Symbol.for('glyfo.devPreloadWarned');

function warnOnceInDev(serverId, message) {
  const store = (globalThis[WARN_SYMBOL] ??= new Set());
  const key = serverId ?? '__default__';
  if (store.has(key)) return;
  store.add(key);
  console.warn(message);
}
`
      : '';

  const devWarnCheck =
    mode === 'dev'
      ? `
  if (
    filter !== undefined &&
    !includeAll &&
    selected.length === 0 &&
    matchedIgnoringPreload.length > 0 &&
    !snapshot.fonts.some((face) => face.preload)
  ) {
    warnOnceInDev(
      snapshot.devServerId,
      '[glyfo] preloadLinks(...) returned no links because no font faces have \`preload: true\` configured. Set \`preload: true\` on the faces you want to preload, or pass \`{ preload: "all" }\`.',
    );
  }
`
      : '';

  return `import snapshot from ${JSON.stringify(VIRTUAL_INTERNAL_SNAPSHOT_ID)};
${devWarnHelper}
function toAsciiLower(value) {
  return String(value).replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}

function canonicalWeight(weight) {
  if (weight === undefined) return '400';
  if (typeof weight === 'number') return String(weight);
  const normalized = String(weight).trim().replace(/\\s+/g, ' ').toLowerCase();
  if (normalized === '' || normalized === 'normal') return '400';
  if (normalized === 'bold') return '700';
  return normalized;
}

function canonicalStyle(style) {
  if (style === undefined) return 'normal';
  const normalized = String(style).trim().replace(/\\s+/g, ' ').toLowerCase();
  return normalized.length === 0 ? 'normal' : normalized;
}

function parseWeightRange(value) {
  const normalized = canonicalWeight(value);
  const parts = normalized.split(' ');
  if (parts.length === 1) {
    const num = Number(parts[0]);
    return Number.isFinite(num) ? [num, num] : null;
  }
  if (parts.length === 2) {
    const min = Number(parts[0]);
    const max = Number(parts[1]);
    if (Number.isFinite(min) && Number.isFinite(max)) {
      return min <= max ? [min, max] : [max, min];
    }
  }
  return null;
}

function weightsMatch(faceWeight, queryWeight) {
  const faceRange = parseWeightRange(faceWeight);
  const queryRange = parseWeightRange(queryWeight);
  if (faceRange !== null && queryRange !== null) {
    return faceRange[0] <= queryRange[1] && queryRange[0] <= faceRange[1];
  }
  return canonicalWeight(faceWeight) === canonicalWeight(queryWeight);
}

function stylesMatch(faceStyle, queryStyle) {
  const canonicalFace = canonicalStyle(faceStyle);
  const canonicalQuery = canonicalStyle(queryStyle);
  if (canonicalFace === canonicalQuery) return true;
  if (canonicalQuery === 'oblique' && canonicalFace.startsWith('oblique ')) return true;
  return false;
}

function toArray(value) {
  return Array.isArray(value) ? value : [value];
}

function matchesNonPreloadFilter(face, filter) {
  if (filter.family !== undefined) {
    const families = toArray(filter.family).map((f) => toAsciiLower(String(f).trim()));
    if (!families.includes(toAsciiLower(face.family.trim()))) return false;
  }
  if (filter.weight !== undefined) {
    const weights = toArray(filter.weight);
    if (!weights.some((w) => weightsMatch(face.weight, w))) return false;
  }
  if (filter.style !== undefined) {
    const styles = toArray(filter.style);
    if (!styles.some((s) => stylesMatch(face.style, s))) return false;
  }
  if (filter.role !== undefined) {
    const roles = toArray(filter.role);
    if (!roles.includes(face.role)) return false;
  }
  if (filter.tag !== undefined) {
    const queryTags = toArray(filter.tag).map((t) => toAsciiLower(String(t).trim()));
    if (queryTags.length === 0 || face.tags.length === 0) return false;
    const faceTagsLower = face.tags.map((t) => toAsciiLower(t));
    if (!queryTags.some((qt) => qt.length > 0 && faceTagsLower.includes(qt))) return false;
  }
  return true;
}

export const fonts = snapshot.fonts;
export const cssHref = snapshot.cssHref;
export const variables = snapshot.variables;

export function preloadLinks(filter) {
  const effectiveFilter = filter ?? {};
  const includeAll = effectiveFilter.preload === 'all';
  const matchedIgnoringPreload = snapshot.fonts.filter((face) =>
    matchesNonPreloadFilter(face, effectiveFilter),
  );
  const selected = includeAll
    ? matchedIgnoringPreload
    : matchedIgnoringPreload.filter((face) => face.preload);
${devWarnCheck}
  const seenHrefs = new Set();
  const links = [];
  for (const face of selected) {
    if (seenHrefs.has(face.href)) continue;
    seenHrefs.add(face.href);
    links.push({
      rel: 'preload',
      as: 'font',
      href: face.href,
      type: face.type,
      crossOrigin: 'anonymous',
    });
  }
  return links;
}
`;
}

function normalizeChunkImportTarget(chunkFileName: string, importSpec: string): string {
  if (importSpec.startsWith('./') || importSpec.startsWith('../')) {
    const chunkDir = path.posix.dirname(chunkFileName);
    return path.posix.normalize(
      chunkDir === '.' ? importSpec : path.posix.join(chunkDir, importSpec),
    );
  }
  return importSpec;
}

export function chunkImportsTarget(chunk: BundleChunkLike, targetFileName: string): boolean {
  for (const imp of chunk.imports) {
    if (
      imp === targetFileName ||
      normalizeChunkImportTarget(chunk.fileName, imp) === targetFileName
    ) {
      return true;
    }
  }
  return false;
}

function findStaticEntryReachability(
  chunksByFileName: ReadonlyMap<string, BundleChunkLike>,
  targetFileNames: ReadonlySet<string>,
): {
  readonly entries: BundleChunkLike[];
  readonly reachedTargets: Set<string>;
} {
  const entries: BundleChunkLike[] = [];
  const reachedTargets = new Set<string>();
  if (targetFileNames.size === 0) {
    return { entries, reachedTargets };
  }

  for (const chunk of chunksByFileName.values()) {
    if (!chunk.isEntry) {
      continue;
    }
    const visited = new Set<string>([chunk.fileName]);
    const queue: BundleChunkLike[] = [chunk];
    let reachesTarget = false;
    while (queue.length > 0) {
      const current = queue.shift() as BundleChunkLike;
      if (targetFileNames.has(current.fileName)) {
        reachesTarget = true;
        reachedTargets.add(current.fileName);
      }
      for (const imp of current.imports) {
        const normalized = normalizeChunkImportTarget(current.fileName, imp);
        const next = chunksByFileName.get(imp) ?? chunksByFileName.get(normalized);
        if (next !== undefined && !visited.has(next.fileName)) {
          visited.add(next.fileName);
          queue.push(next);
        }
      }
    }
    if (reachesTarget) {
      entries.push(chunk);
    }
  }

  return { entries, reachedTargets };
}

export function analyzeClientBundleVirtualUsage(
  bundle: Readonly<Record<string, BundleEntryLike>>,
  snapshotFileName: string | null,
): ClientVirtualUsage {
  const chunksByFileName = new Map<string, BundleChunkLike>();
  const markerChunks: BundleChunkLike[] = [];
  const urlChunks: BundleChunkLike[] = [];
  const manifestChunks: BundleChunkLike[] = [];
  let hasSnapshotImport = false;

  for (const item of Object.values(bundle)) {
    if (item.type !== 'chunk') {
      continue;
    }
    chunksByFileName.set(item.fileName, item);
    if (item.moduleIds.includes(RESOLVED_PROD_FONTS_MARKER_ID)) {
      markerChunks.push(item);
    }
    if (item.moduleIds.includes(RESOLVED_PROD_FONTS_CSS_URL_ID)) {
      urlChunks.push(item);
    }
    if (item.moduleIds.includes(RESOLVED_MANIFEST_ID)) {
      manifestChunks.push(item);
    }
    if (snapshotFileName !== null && chunkImportsTarget(item, snapshotFileName)) {
      hasSnapshotImport = true;
    }
  }

  const markerFileSet = new Set(markerChunks.map((c) => c.fileName));
  const markerReach = findStaticEntryReachability(chunksByFileName, markerFileSet);
  const lazyOnlyMarkerChunks = markerChunks.filter(
    (chunk) => !markerReach.reachedTargets.has(chunk.fileName),
  );

  const urlFileSet = new Set(urlChunks.map((c) => c.fileName));
  const urlReach = findStaticEntryReachability(chunksByFileName, urlFileSet);

  const hasSideEffectImport = markerChunks.length > 0;
  const hasUrlImport = urlChunks.length > 0;
  const hasManifestImport = manifestChunks.length > 0;

  return {
    markerChunks,
    staticEntryChunks: markerReach.entries,
    lazyOnlyMarkerChunks,
    urlChunks,
    urlStaticEntryChunks: urlReach.entries,
    manifestChunks,
    hasSnapshotImport,
    hasSideEffectImport,
    hasUrlImport,
    hasManifestImport,
    hasAnyVirtualImport:
      hasSideEffectImport || hasUrlImport || hasManifestImport || hasSnapshotImport,
  };
}

export function hasExistingStyleCssAsset(
  bundle: Readonly<Record<string, BundleEntryLike>>,
): boolean {
  for (const item of Object.values(bundle)) {
    if (item.type !== 'asset') {
      continue;
    }
    if (
      item.fileName === 'style.css' ||
      item.name === 'style.css' ||
      item.originalFileName === 'style.css' ||
      item.names?.includes('style.css') === true ||
      item.originalFileNames?.includes('style.css') === true
    ) {
      return true;
    }
  }
  return false;
}

const SCRIPT_SRC_RE = /<script\b[^>]*\bsrc=(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi;

export function extractHtmlScriptSrcs(html: string): string[] {
  const srcs: string[] = [];
  SCRIPT_SRC_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCRIPT_SRC_RE.exec(html)) !== null) {
    const raw = match[1] ?? match[2] ?? match[3];
    if (raw !== undefined && raw.length > 0) {
      srcs.push(raw);
    }
  }
  return srcs;
}

export function htmlReferencesEntryFile(
  html: string,
  htmlFileName: string,
  entryFileName: string,
  base: string,
): boolean {
  const cleanEntry = entryFileName.replace(/^\/+/, '');
  const htmlDir = path.posix.dirname(htmlFileName || 'index.html');
  const cleanBase =
    base === '' || base === '.' || base === './' ? '' : base.replace(/^\/+|\/+$/g, '');

  for (const rawSrc of extractHtmlScriptSrcs(html)) {
    let pathname = rawSrc.split('?')[0]?.split('#')[0] ?? '';
    if (/^https?:\/\//i.test(pathname) || pathname.startsWith('//')) {
      try {
        pathname = new URL(pathname, 'https://glyfo.invalid').pathname;
      } catch {
        continue;
      }
    }
    if (pathname.startsWith('./') || pathname.startsWith('../')) {
      const resolved = path.posix.normalize(
        htmlDir === '.' ? pathname : path.posix.join(htmlDir, pathname),
      );
      if (resolved === cleanEntry) {
        return true;
      }
    } else {
      const trimmed = pathname.replace(/^\/+/, '');
      if (trimmed === cleanEntry) {
        return true;
      }
      if (cleanBase.length > 0 && trimmed === `${cleanBase}/${cleanEntry}`) {
        return true;
      }
    }
  }
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function stripSnapshotImportSpecifiers(code: string, snapshotFileName: string): string {
  const basename = path.posix.basename(snapshotFileName);
  if (basename.length === 0 || !code.includes(basename)) {
    return code;
  }
  const re = new RegExp(`(['"])[^'"\\r\\n]*${escapeRegExp(basename)}\\1`, 'g');
  return code.replace(re, '""');
}
