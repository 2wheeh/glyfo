import path from 'node:path';

import type { ResolvedConfig } from 'vite';

export function normalizeBase(base: string | undefined): string {
  if (!base || base === '/') {
    return '/';
  }
  if (/^https?:\/\//i.test(base)) {
    return base.endsWith('/') ? base : `${base}/`;
  }
  let normalized = base;
  if (!normalized.startsWith('/')) {
    normalized = `/${normalized}`;
  }
  if (!normalized.endsWith('/')) {
    normalized = `${normalized}/`;
  }
  return normalized;
}

export function normalizeDevBase(base: string | undefined): string {
  if (!base || base === '.' || base === './') {
    return '/';
  }
  return normalizeBase(base);
}

export function computeRelativeUrl(hostId: string, targetFileName: string): string {
  const fromDir = path.posix.dirname(hostId || 'index.html');
  const rel = path.posix.relative(fromDir === '.' ? '' : fromDir, targetFileName);
  if (rel.length === 0) {
    return './';
  }
  if (rel.startsWith('./') || rel.startsWith('../')) {
    return rel;
  }
  return `./${rel}`;
}

export interface UrlConfig {
  readonly base: string;
  readonly experimental?: Pick<ResolvedConfig['experimental'], 'renderBuiltUrl'>;
}

export function resolveBuiltAssetUrl(
  config: UrlConfig,
  assetFileName: string,
  host: { readonly hostId: string; readonly hostType: 'html' | 'css' },
): string {
  const cleanAsset = assetFileName.replace(/^\/+/, '');
  const renderBuiltUrl = config.experimental?.renderBuiltUrl;

  if (typeof renderBuiltUrl === 'function') {
    const resolved = renderBuiltUrl(cleanAsset, {
      hostId: host.hostId,
      hostType: host.hostType,
      type: 'asset',
      ssr: false,
    });
    if (typeof resolved === 'string') {
      return resolved;
    }
    if (resolved !== undefined) {
      if ('runtime' in resolved && resolved.runtime) {
        throw new Error(
          `Unsupported renderBuiltUrl runtime expression for static font asset: ${cleanAsset}`,
        );
      }
      if ('relative' in resolved && resolved.relative) {
        return computeRelativeUrl(host.hostId, cleanAsset);
      }
    }
  }

  const base = config.base;
  if (base === '' || base === '.' || base === './') {
    return computeRelativeUrl(host.hostId, cleanAsset);
  }
  return `${normalizeBase(base)}${cleanAsset}`;
}
