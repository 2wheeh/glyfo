import { describe, expect, it } from 'vite-plus/test';

import { patchManifest } from './Manifest.ts';

describe('Vite manifest patching', () => {
  it('patches css and assets for entries without duplicating or mutating non-entries', () => {
    const input = {
      'index.html': {
        file: 'assets/index-1.js',
        isEntry: true,
        css: ['assets/index-1.css'],
      },
      'chunk.js': {
        file: 'assets/chunk-1.js',
      },
    };

    const patched = patchManifest(input, 'assets/fonts-abc.css', ['assets/F-1.woff2']);
    expect(patched['index.html']?.css).toEqual(['assets/index-1.css', 'assets/fonts-abc.css']);
    expect(patched['index.html']?.assets).toEqual(['assets/F-1.woff2']);
    expect(patched['chunk.js']).toEqual(input['chunk.js']);
  });

  it('omits css changes when fontsCssFileName is null while preserving existing css state', () => {
    const input = {
      'no-css.html': {
        file: 'assets/no-css.js',
        isEntry: true,
      },
      'with-css.html': {
        file: 'assets/with-css.js',
        isEntry: true,
        css: ['assets/app.css'],
        assets: ['assets/F-1.woff2'],
      },
    };

    const patched = patchManifest(input, null, ['assets/F-1.woff2', 'assets/F-2.woff2']);
    expect('css' in (patched['no-css.html'] ?? {})).toBe(false);
    expect(patched['no-css.html']?.assets).toEqual(['assets/F-1.woff2', 'assets/F-2.woff2']);
    expect(patched['with-css.html']?.css).toEqual(['assets/app.css']);
    expect(patched['with-css.html']?.assets).toEqual(['assets/F-1.woff2', 'assets/F-2.woff2']);

    const multiCss = patchManifest(
      input,
      ['assets/fonts-1.css', 'assets/fonts-2.css', 'assets/app.css'],
      ['assets/F-1.woff2'],
    );
    expect(multiCss['with-css.html']?.css).toEqual([
      'assets/app.css',
      'assets/fonts-1.css',
      'assets/fonts-2.css',
    ]);
  });
});
