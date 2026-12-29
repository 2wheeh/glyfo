import { describe, expect, it } from 'vite-plus/test';

import {
  computeRelativeUrl,
  normalizeBase,
  normalizeDevBase,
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
    expect(
      resolveBuiltAssetUrl(
        {
          base: '/subpath/',
          experimental: {
            renderBuiltUrl: (fileName) => `https://cdn.example.com/${fileName}`,
          },
        },
        'assets/font.woff2',
        { hostId: 'assets/fonts.css', hostType: 'css' },
      ),
    ).toBe('https://cdn.example.com/assets/font.woff2');

    expect(
      resolveBuiltAssetUrl(
        {
          base: '/subpath/',
          experimental: {
            renderBuiltUrl: () => ({ relative: true }),
          },
        },
        'assets/font.woff2',
        { hostId: 'assets/fonts.css', hostType: 'css' },
      ),
    ).toBe('./font.woff2');

    expect(
      resolveBuiltAssetUrl(
        {
          base: '/subpath/',
          experimental: {
            renderBuiltUrl: () => undefined,
          },
        },
        '/assets/font.woff2',
        { hostId: 'index.html', hostType: 'html' },
      ),
    ).toBe('/subpath/assets/font.woff2');

    expect(() =>
      resolveBuiltAssetUrl(
        {
          base: '/',
          experimental: {
            renderBuiltUrl: () => ({ runtime: 'window.__cdn' }),
          },
        },
        'assets/font.woff2',
        { hostId: 'assets/fonts.css', hostType: 'css' },
      ),
    ).toThrow(/runtime expression/i);

    // Explicit relative: false honors base directly instead of host-relative paths.
    expect(
      resolveBuiltAssetUrl(
        {
          base: './',
          experimental: {
            renderBuiltUrl: () => ({ relative: false }),
          },
        },
        'assets/font.woff2',
        { hostId: 'nested/page.html', hostType: 'html' },
      ),
    ).toBe('./assets/font.woff2');
    expect(
      resolveBuiltAssetUrl(
        {
          base: './',
          experimental: {
            renderBuiltUrl: () => ({ relative: false }),
          },
        },
        'assets/font.woff2',
        { hostId: 'assets/fonts.css', hostType: 'css' },
      ),
    ).toBe('./assets/font.woff2');
    expect(
      resolveBuiltAssetUrl(
        {
          base: '',
          experimental: {
            renderBuiltUrl: () => ({ relative: false }),
          },
        },
        'assets/font.woff2',
        { hostId: 'nested/page.html', hostType: 'html' },
      ),
    ).toBe('assets/font.woff2');
  });

  it('encodes unsafe asset filename characters in fallback URLs', () => {
    expect(
      resolveBuiltAssetUrl({ base: '/subpath/' }, 'assets/My "Font" #1.woff2', {
        hostId: 'assets/fonts.css',
        hostType: 'css',
      }),
    ).toBe('/subpath/assets/My%20%22Font%22%20%231.woff2');
  });
});
