import path from 'node:path';

import type { ResolvedConfig } from 'vite';

export interface UrlConfig {
  readonly base: string;
  readonly experimental?: Pick<ResolvedConfig['experimental'], 'renderBuiltUrl'>;
}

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

function encodeAssetPath(assetPath: string): string {
  return assetPath.split('/').map(encodeURIComponent).join('/');
}

const PROBE_ORIGIN_HTTPS = 'https://glyfo.invalid';
const PROBE_ORIGIN_HTTP = 'http://glyfo-alt.invalid';

export type PreloadUrlReconciliation =
  | { readonly kind: 'resolved'; readonly url: string }
  | { readonly kind: 'mismatch'; readonly reason: string };

function isHttpProtocol(protocol: string): boolean {
  return protocol === 'http:' || protocol === 'https:';
}

function tryParseUrl(input: string, base: URL): URL | null {
  try {
    return new URL(input, base);
  } catch {
    return null;
  }
}

function urlTail(url: URL): string {
  return url.href.slice(url.origin.length);
}

function segmentCount(input: string): number {
  return input.split(/[/\\]/).length;
}

export function reconcileExternalPreloadUrl(
  htmlFileName: string,
  stylesheetHref: string,
  cssFontUrl: string,
  htmlFontUrl: string,
): PreloadUrlReconciliation {
  const encodedHtml = encodeAssetPath(htmlFileName.replace(/^\/+/, '') || 'index.html');
  // Sentinel prefix depth strictly exceeds the combined segment capacity of all supplied URLs,
  // ensuring relative parent traversals (`..`) can never clamp to origin root in either probe.
  const probeDepth =
    segmentCount(encodedHtml) +
    segmentCount(stylesheetHref) +
    segmentCount(cssFontUrl) +
    segmentCount(htmlFontUrl) +
    2;
  const probeBaseHttps = `${PROBE_ORIGIN_HTTPS}/${'__a__/'.repeat(probeDepth)}`;
  const probeBaseHttp = `${PROBE_ORIGIN_HTTP}/${'__x__/'.repeat(probeDepth + 1)}`;

  const docHttps = new URL(encodedHtml, probeBaseHttps);
  const docHttp = new URL(encodedHtml, probeBaseHttp);

  const sheetHttps = tryParseUrl(stylesheetHref, docHttps);
  const sheetHttp = tryParseUrl(stylesheetHref, docHttp);
  if (sheetHttps === null || sheetHttp === null) {
    return { kind: 'mismatch', reason: 'unable to resolve stylesheet URL' };
  }

  const cssTargetHttps = tryParseUrl(cssFontUrl, sheetHttps);
  const cssTargetHttp = tryParseUrl(cssFontUrl, sheetHttp);
  if (cssTargetHttps === null || cssTargetHttp === null) {
    return { kind: 'mismatch', reason: 'unable to resolve CSS font URL' };
  }
  if (!isHttpProtocol(cssTargetHttps.protocol) || !isHttpProtocol(cssTargetHttp.protocol)) {
    return {
      kind: 'mismatch',
      reason: `unsupported protocol "${cssTargetHttps.protocol}" for CSS font URL`,
    };
  }

  const htmlTargetHttps = tryParseUrl(htmlFontUrl, docHttps);
  const htmlTargetHttp = tryParseUrl(htmlFontUrl, docHttp);
  if (
    htmlTargetHttps !== null &&
    htmlTargetHttp !== null &&
    cssTargetHttps.href === htmlTargetHttps.href &&
    cssTargetHttp.href === htmlTargetHttp.href
  ) {
    return { kind: 'resolved', url: htmlFontUrl };
  }

  const hasCredentials =
    cssTargetHttps.username.length > 0 ||
    cssTargetHttps.password.length > 0 ||
    cssTargetHttp.username.length > 0 ||
    cssTargetHttp.password.length > 0;
  const cssTailHttps = hasCredentials ? '' : urlTail(cssTargetHttps);
  const cssTailHttp = hasCredentials ? '' : urlTail(cssTargetHttp);

  const candidates: string[] = [];
  if (cssTargetHttps.origin !== PROBE_ORIGIN_HTTPS && cssTargetHttp.origin !== PROBE_ORIGIN_HTTP) {
    if (cssTargetHttps.href === cssTargetHttp.href) {
      candidates.push(cssTargetHttps.href);
    } else if (
      !hasCredentials &&
      cssTargetHttps.protocol === 'https:' &&
      cssTargetHttp.protocol === 'http:' &&
      cssTailHttps === cssTailHttp
    ) {
      // Try both probe authorities so explicit default ports (e.g. //cdn:443 or //cdn:80)
      // that normalize away on only one scheme can still round-trip cleanly across both probes.
      candidates.push(`//${cssTargetHttp.host}${cssTailHttp}`);
      if (cssTargetHttps.host !== cssTargetHttp.host) {
        candidates.push(`//${cssTargetHttps.host}${cssTailHttps}`);
      }
    }
  } else if (
    !hasCredentials &&
    cssTargetHttps.origin === PROBE_ORIGIN_HTTPS &&
    cssTargetHttp.origin === PROBE_ORIGIN_HTTP &&
    cssTailHttps === cssTailHttp
  ) {
    candidates.push(cssTailHttps);
  }

  for (const candidate of candidates) {
    const checkHttps = tryParseUrl(candidate, docHttps);
    const checkHttp = tryParseUrl(candidate, docHttp);
    if (
      checkHttps !== null &&
      checkHttp !== null &&
      checkHttps.href === cssTargetHttps.href &&
      checkHttp.href === cssTargetHttp.href
    ) {
      return { kind: 'resolved', url: candidate };
    }
  }

  return {
    kind: 'mismatch',
    reason: `HTML preload URL "${htmlFontUrl}" does not match CSS font URL "${cssFontUrl}" from "${stylesheetHref}"`,
  };
}

export function resolveBuiltAssetUrl(
  config: UrlConfig,
  assetFileName: string,
  host: { readonly hostId: string; readonly hostType: 'html' | 'css' },
): string {
  const cleanAsset = assetFileName.replace(/^\/+/, '');
  const encodedAsset = encodeAssetPath(cleanAsset);
  const renderBuiltUrl = config.experimental?.renderBuiltUrl;

  let relative = config.base === '' || config.base === '.' || config.base === './';
  if (typeof renderBuiltUrl === 'function') {
    const resolved = renderBuiltUrl(cleanAsset, {
      hostId: host.hostId,
      hostType: host.hostType,
      type: 'asset',
      ssr: false,
    });
    if (typeof resolved === 'object' && resolved !== null) {
      if ('runtime' in resolved && resolved.runtime) {
        throw new Error(
          `Unsupported renderBuiltUrl runtime expression for static font asset: ${cleanAsset}`,
        );
      }
      if ('relative' in resolved && typeof resolved.relative === 'boolean') {
        relative = resolved.relative;
      }
    } else if (typeof resolved === 'string' && resolved.length > 0) {
      return resolved;
    }
  }

  if (relative) {
    return computeRelativeUrl(host.hostId, encodedAsset);
  }
  if (config.base === '') {
    return encodedAsset;
  }
  if (config.base === '.' || config.base === './') {
    return `./${encodedAsset}`;
  }
  return `${normalizeBase(config.base)}${encodedAsset}`;
}
