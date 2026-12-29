import path from 'node:path';

/**
 * Resolves a built asset URL using Vite's `experimental.renderBuiltUrl` when configured,
 * otherwise falling back to `config.base` (supporting `'/'`, `'/subpath/'`, and `'./'`).
 */
export function resolveBuiltAssetUrl(
  resolvedConfig,
  assetFileName,
  { hostId = 'index.html', hostType = 'html', type = 'asset', ssr = false } = {},
) {
  const cleanAsset = assetFileName.replace(/^\/+/, '');
  const renderBuiltUrl = resolvedConfig?.experimental?.renderBuiltUrl;

  if (typeof renderBuiltUrl === 'function') {
    const res = renderBuiltUrl(cleanAsset, { hostId, hostType, type, ssr });
    if (typeof res === 'string') {
      return res;
    }
    if (res && typeof res === 'object' && res.relative) {
      return computeRelativeUrl(hostId, cleanAsset);
    }
    if (res && typeof res === 'object' && res.runtime) {
      return { runtime: res.runtime, unsupportedInStaticCssHtml: true };
    }
  }

  const base = resolvedConfig?.base ?? '/';
  if (base === './' || base === '.' || base === '') {
    return computeRelativeUrl(hostId, cleanAsset);
  }

  const normalizedBase = normalizeBase(base);
  return `${normalizedBase}${cleanAsset}`;
}

export function normalizeBase(base) {
  if (!base || base === '/') return '/';
  if (/^https?:\/\//i.test(base)) {
    return base.endsWith('/') ? base : `${base}/`;
  }
  let out = base;
  if (!out.startsWith('/')) out = `/${out}`;
  if (!out.endsWith('/')) out = `${out}/`;
  return out;
}

export function computeRelativeUrl(hostId, targetFileName) {
  const fromDir = path.posix.dirname(hostId || 'index.html');
  const rel = path.posix.relative(fromDir === '.' ? '' : fromDir, targetFileName);
  if (!rel) return './';
  if (rel.startsWith('./') || rel.startsWith('../')) return rel;
  return `./${rel}`;
}

/**
 * Replaces Vite's trailing 8-char base64url hash suffix (e.g. `assets/index-Ab_12-cd.css`),
 * preserving hyphens inside names like `Pretendard-Regular`.
 */
export function replaceAssetHash(fileName, newHash) {
  const ext = path.posix.extname(fileName);
  const withoutExt = fileName.slice(0, fileName.length - ext.length);
  const viteHashMatch = /^(.*)-([A-Za-z0-9_-]{8})$/.exec(withoutExt);
  if (viteHashMatch && viteHashMatch[1].length > viteHashMatch[1].lastIndexOf('/') + 1) {
    return `${viteHashMatch[1]}-${newHash}${ext}`;
  }
  return `${withoutExt}-${newHash}${ext}`;
}

export function stripTrailingViteHash(stem) {
  return stem.replace(/-[A-Za-z0-9_-]{8}$/, '');
}

export function findManifestKey(bundle) {
  return (
    Object.keys(bundle).find((k) => k === '.vite/manifest.json' || k.endsWith('/manifest.json')) ||
    null
  );
}
