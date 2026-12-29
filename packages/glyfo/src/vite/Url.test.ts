import { describe, expect, it } from 'vite-plus/test';

import {
  computeRelativeUrl,
  normalizeBase,
  normalizeDevBase,
  reconcileExternalPreloadUrl,
  resolveBuiltAssetUrl,
} from './Url.ts';

describe('Vite URL helpers', () => {
  it('normalizes build and dev base paths', () => {
    expect(normalizeBase(undefined)).toBe('/');
    expect(normalizeBase('/')).toBe('/');
    expect(normalizeBase('subpath')).toBe('/subpath/');
    expect(normalizeBase('/subpath')).toBe('/subpath/');
    expect(normalizeBase('https://cdn.example.com/static')).toBe('https://cdn.example.com/static/');

    expect(normalizeDevBase(undefined)).toBe('/');
    expect(normalizeDevBase('')).toBe('/');
    expect(normalizeDevBase('.')).toBe('/');
    expect(normalizeDevBase('./')).toBe('/');
    expect(normalizeDevBase('/subpath/')).toBe('/subpath/');
  });

  it('computes relative asset URLs from HTML and CSS hosts', () => {
    expect(computeRelativeUrl('index.html', 'assets/fonts-abc.css')).toBe('./assets/fonts-abc.css');
    expect(computeRelativeUrl('assets/fonts.css', 'assets/font-abc.woff2')).toBe(
      './font-abc.woff2',
    );
    expect(computeRelativeUrl('nested/page.html', 'assets/fonts-abc.css')).toBe(
      '../assets/fonts-abc.css',
    );
  });

  it('resolves built URLs via renderBuiltUrl with fallback to base', () => {
    const cssHost = { hostId: 'assets/fonts.css', hostType: 'css' as const };
    const htmlHost = { hostId: 'index.html', hostType: 'html' as const };
    const nestedHtmlHost = { hostId: 'nested/page.html', hostType: 'html' as const };
    type RenderBuiltUrl = NonNullable<
      Parameters<typeof resolveBuiltAssetUrl>[0]['experimental']
    >['renderBuiltUrl'];
    const resolve = (
      base: string,
      renderBuiltUrl: NonNullable<RenderBuiltUrl>,
      host: { hostId: string; hostType: 'css' | 'html' },
      fileName = 'assets/font.woff2',
    ) => resolveBuiltAssetUrl({ base, experimental: { renderBuiltUrl } }, fileName, host);

    expect(resolve('/subpath/', (fileName) => `https://cdn.example.com/${fileName}`, cssHost)).toBe(
      'https://cdn.example.com/assets/font.woff2',
    );
    expect(resolve('/subpath/', () => ({ relative: true }), cssHost)).toBe('./font.woff2');
    expect(resolve('/subpath/', () => undefined, htmlHost, '/assets/font.woff2')).toBe(
      '/subpath/assets/font.woff2',
    );
    expect(() => resolve('/', () => ({ runtime: 'window.__cdn' }), cssHost)).toThrow(
      /runtime expression/i,
    );

    // Explicit relative: false honors base directly instead of host-relative paths.
    expect(resolve('./', () => ({ relative: false }), nestedHtmlHost)).toBe('./assets/font.woff2');
    expect(resolve('./', () => ({ relative: false }), cssHost)).toBe('./assets/font.woff2');
    expect(resolve('', () => ({ relative: false }), nestedHtmlHost)).toBe('assets/font.woff2');
  });

  it('encodes unsafe asset filename characters in fallback URLs', () => {
    expect(
      resolveBuiltAssetUrl({ base: '/subpath/' }, 'assets/My "Font" #1.woff2', {
        hostId: 'assets/fonts.css',
        hostType: 'css',
      }),
    ).toBe('/subpath/assets/My%20%22Font%22%20%231.woff2');
  });

  it('reconciles external CSS font URLs with HTML preload candidates safely', () => {
    // Matching same-origin root, subpath, relative MPA, and CDN URLs preserve the HTML candidate.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '/assets/fonts-a.css',
        '/assets/F-1.woff2',
        '/assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: '/assets/F-1.woff2' });

    expect(
      reconcileExternalPreloadUrl(
        'nested/page.html',
        '../assets/fonts-a.css',
        './F-1.woff2',
        '../assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: '../assets/F-1.woff2' });

    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        'https://cdn.example.com/assets/fonts-a.css?v=1',
        'https://cdn.example.com/assets/F-1.woff2?v=2#frag',
        'https://cdn.example.com/assets/F-1.woff2?v=2#frag',
      ),
    ).toEqual({ kind: 'resolved', url: 'https://cdn.example.com/assets/F-1.woff2?v=2#frag' });

    // Host-sensitive renderBuiltUrl pointing CSS to CDN while HTML points to local path.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '/assets/fonts-a.css',
        'https://cdn.example.com/assets/F-1.woff2?v=1#hash',
        '/assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: 'https://cdn.example.com/assets/F-1.woff2?v=1#hash' });

    // Stylesheet hosted on CDN with relative CSS font URL resolves to the CDN target.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        'https://cdn.example.com/static/assets/fonts-a.css',
        './F-1.woff2',
        '/assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: 'https://cdn.example.com/static/assets/F-1.woff2' });

    // Protocol-relative authority retains '//' instead of baking in 'https:'.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '//cdn.example.com/assets/fonts-a.css',
        './F-1.woff2?v=1',
        '/assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: '//cdn.example.com/assets/F-1.woff2?v=1' });

    // Protocol-relative with explicit default port round-trips safely across both probes.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '//cdn.example.com:443/assets/fonts-a.css',
        './F-1.woff2',
        '/assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: '//cdn.example.com:443/assets/F-1.woff2' });

    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '//cdn.example.com:80/assets/fonts-a.css',
        './F-1.woff2',
        '/assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: '//cdn.example.com:80/assets/F-1.woff2' });

    // Empty query and fragment delimiters are preserved verbatim during reconstruction.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        './assets/fonts-a.css',
        '/fonts/F-1.woff2?',
        './assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: '/fonts/F-1.woff2?' });

    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '//cdn.example.com/assets/fonts-a.css',
        './F-1.woff2#',
        '/assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: '//cdn.example.com/assets/F-1.woff2#' });

    // Relative stylesheet + root-absolute CSS font URL resolves cleanly to the root-absolute path.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        './assets/fonts-a.css',
        '/fonts/F-1.woff2?q=1',
        './assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: '/fonts/F-1.woff2?q=1' });

    // Root-absolute stylesheet + relative CSS font URL resolves to the stylesheet directory.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '/cdn-proxy/fonts-a.css',
        './F-1.woff2',
        '/assets/F-1.woff2',
      ),
    ).toEqual({ kind: 'resolved', url: '/cdn-proxy/F-1.woff2' });

    // Deployment-independence check: relative CSS target must not falsely match root-absolute HTML target.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        './assets/fonts-a.css',
        './F-1.woff2',
        '/assets/F-1.woff2',
      ).kind,
    ).toBe('mismatch');

    // Deep parent traversals (including backslashes) must never clamp both probes to origin root.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '../../../shared/fonts.css',
        './A.woff2',
        '/shared/A.woff2',
      ).kind,
    ).toBe('mismatch');

    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '..\\..\\..\\..\\shared\\fonts.css',
        './A.woff2',
        '/other/A.woff2',
      ).kind,
    ).toBe('mismatch');

    // Escaping relative stylesheet cannot be safely reconstructed as root-relative.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '../outside/fonts-a.css',
        './F-1.woff2',
        '/outside/F-1.woff2',
      ).kind,
    ).toBe('mismatch');

    // Non-HTTP(S) schemes are rejected.
    expect(
      reconcileExternalPreloadUrl(
        'index.html',
        '/assets/fonts-a.css',
        'data:font/woff2;base64,AAAA',
        '/assets/F-1.woff2',
      ).kind,
    ).toBe('mismatch');
  });
});
