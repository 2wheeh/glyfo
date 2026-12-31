import { describe, expect, it, vi } from 'vite-plus/test';

import * as Virtual from './Virtual.ts';

function makeSnapshot(overrides: Partial<Virtual.FontSnapshot> = {}): Virtual.FontSnapshot {
  return {
    version: 1,
    mode: 'prod',
    cssHref: '/assets/fonts-12345678.css',
    variables: {
      Pretendard: '--glyfo-pretendard',
    },
    fonts: [
      {
        family: 'Poppins',
        weight: '400',
        style: 'normal',
        role: 'single',
        href: '/assets/poppins-400.woff2',
        type: 'font/woff2',
        preload: true,
        tags: ['Latin'],
        unicodeRange: 'U+0020-007E',
      },
      {
        family: 'Poppins',
        weight: '500',
        style: 'normal',
        role: 'single',
        href: '/assets/poppins-500.woff2',
        type: 'font/woff2',
        preload: false,
        tags: ['Latin'],
      },
      {
        family: 'Poppins',
        weight: '600',
        style: 'normal',
        role: 'single',
        href: '/assets/poppins-600.woff2',
        type: 'font/woff2',
        preload: true,
        tags: ['Latin', 'Extended'],
      },
      {
        family: 'Pretendard',
        weight: '100 900',
        style: 'normal',
        role: 'critical',
        href: '/assets/pretendard-var.woff2',
        type: 'font/woff2',
        preload: true,
        tags: ['ko'],
        unicodeRange: 'U+AC00',
      },
      {
        family: 'Display',
        weight: '700',
        style: 'oblique 10deg 20deg',
        role: 'single',
        href: '/assets/display-oblique.woff2',
        type: 'font/woff2',
        preload: false,
        tags: [],
      },
    ],
    ...overrides,
  };
}

async function importRenderedManifest(
  snapshot: Virtual.FontSnapshot,
  mode: 'dev' | 'prod' = snapshot.mode,
): Promise<{
  readonly fonts: readonly Virtual.FontAsset[];
  readonly cssHref: string | null;
  readonly variables: Readonly<Record<string, `--${string}`>>;
  readonly preloadLinks: (filter?: Virtual.PreloadFilter) => Virtual.FontPreloadLink[];
}> {
  const snapshotDataUrl = `data:text/javascript;base64,${Buffer.from(
    Virtual.renderSnapshotModuleCode(snapshot),
    'utf8',
  ).toString('base64')}`;
  const manifestCode = Virtual.renderManifestModuleCode(mode).replace(
    JSON.stringify(Virtual.VIRTUAL_INTERNAL_SNAPSHOT_ID),
    JSON.stringify(snapshotDataUrl),
  );
  const manifestDataUrl = `data:text/javascript;base64,${Buffer.from(manifestCode, 'utf8').toString(
    'base64',
  )}`;
  return (await import(/* @vite-ignore */ manifestDataUrl)) as {
    readonly fonts: readonly Virtual.FontAsset[];
    readonly cssHref: string | null;
    readonly variables: Readonly<Record<string, `--${string}`>>;
    readonly preloadLinks: (filter?: Virtual.PreloadFilter) => Virtual.FontPreloadLink[];
  };
}

describe('Vite virtual module helpers', () => {
  it('parses virtual module IDs and query strings accurately', () => {
    expect(Virtual.splitIdAndQuery('virtual:glyfo/fonts.css')).toEqual({
      base: 'virtual:glyfo/fonts.css',
      query: '',
    });
    expect(Virtual.splitIdAndQuery('virtual:glyfo/fonts.css?url&t=42')).toEqual({
      base: 'virtual:glyfo/fonts.css',
      query: '?url&t=42',
    });
    expect(Virtual.stripQuery('\0virtual:glyfo/fonts.css?direct')).toBe(
      '\0virtual:glyfo/fonts.css',
    );
    expect(Virtual.hasUrlQueryParam('?url')).toBe(true);
    expect(Virtual.hasUrlQueryParam('?url&t=123')).toBe(true);
    expect(Virtual.hasUrlQueryParam('?direct')).toBe(false);
    expect(Virtual.hasUrlQueryParam('')).toBe(false);
  });

  it('canonicalizes and matches weights (including variable ranges), styles, and tags', () => {
    expect(Virtual.canonicalWeight(undefined)).toBe('400');
    expect(Virtual.canonicalWeight('normal')).toBe('400');
    expect(Virtual.canonicalWeight('BOLD')).toBe('700');
    expect(Virtual.canonicalWeight('100   900')).toBe('100 900');

    expect(Virtual.weightsMatch('400', 400)).toBe(true);
    expect(Virtual.weightsMatch('400', 'normal')).toBe(true);
    expect(Virtual.weightsMatch('700', 'bold')).toBe(true);
    expect(Virtual.weightsMatch('500', 400)).toBe(false);
    expect(Virtual.weightsMatch('100 900', 600)).toBe(true);
    expect(Virtual.weightsMatch('100 900', '400 700')).toBe(true);
    expect(Virtual.weightsMatch('100 400', 700)).toBe(false);

    expect(Virtual.stylesMatch('normal', 'NORMAL')).toBe(true);
    expect(Virtual.stylesMatch('oblique 10deg 20deg', 'oblique')).toBe(true);
    expect(Virtual.stylesMatch('oblique 10deg 20deg', 'italic')).toBe(false);

    expect(Virtual.normalizeTags(undefined)).toEqual([]);
    expect(Virtual.normalizeTags([' Latin ', '', 'latin', 'Cyrillic', 'CYRILLIC', '  '])).toEqual([
      'Latin',
      'Cyrillic',
    ]);
  });

  it('filters preloadLinks with configured defaults, tags, explicit all escape hatch, and deduplication', () => {
    const snapshot = makeSnapshot();

    // Default: only preload: true faces
    expect(Virtual.filterPreloadLinks(snapshot).map((l) => l.href)).toEqual([
      '/assets/poppins-400.woff2',
      '/assets/poppins-600.woff2',
      '/assets/pretendard-var.woff2',
    ]);

    // Family filter respects preload: true (weight 500 is NOT leaked!)
    expect(Virtual.filterPreloadLinks(snapshot, { family: 'poppins' }).map((l) => l.href)).toEqual([
      '/assets/poppins-400.woff2',
      '/assets/poppins-600.woff2',
    ]);

    // Weight 500 is not configured for preload -> [] unless preload: 'all'
    expect(Virtual.filterPreloadLinks(snapshot, { family: 'Poppins', weight: 500 })).toEqual([]);
    expect(
      Virtual.filterPreloadLinks(snapshot, { family: 'Poppins', weight: 500, preload: 'all' }),
    ).toEqual([
      {
        rel: 'preload',
        as: 'font',
        href: '/assets/poppins-500.woff2',
        type: 'font/woff2',
        crossOrigin: 'anonymous',
      },
    ]);

    // Tag filtering (case-insensitive, OR within array, AND with family, empty tag/face.tags -> [])
    expect(
      Virtual.filterPreloadLinks(snapshot, { family: 'Poppins', tag: 'extended' }).map(
        (l) => l.href,
      ),
    ).toEqual(['/assets/poppins-600.woff2']);
    expect(
      Virtual.filterPreloadLinks(snapshot, { tag: ['extended', 'KO'] }).map((l) => l.href),
    ).toEqual(['/assets/poppins-600.woff2', '/assets/pretendard-var.woff2']);
    expect(Virtual.filterPreloadLinks(snapshot, { tag: [] })).toEqual([]);
    expect(Virtual.filterPreloadLinks(snapshot, { tag: '   ' })).toEqual([]);
    expect(
      Virtual.filterPreloadLinks(snapshot, { family: 'Display', tag: 'latin', preload: 'all' }),
    ).toEqual([]);

    // Variable font weight range matching & role filtering
    expect(
      Virtual.filterPreloadLinks(snapshot, { weight: 600, role: 'critical' }).map((l) => l.href),
    ).toEqual(['/assets/pretendard-var.woff2']);

    // Oblique style matching under preload: 'all'
    expect(
      Virtual.filterPreloadLinks(snapshot, { style: 'oblique', preload: 'all' }).map((l) => l.href),
    ).toEqual(['/assets/display-oblique.woff2']);

    // Empty array filters match nothing
    expect(Virtual.filterPreloadLinks(snapshot, { family: [] })).toEqual([]);
    expect(Virtual.filterPreloadLinks(snapshot, { weight: [] })).toEqual([]);

    // Deduplicates identical hrefs while preserving declaration order
    const dupSnapshot = makeSnapshot({
      fonts: [
        {
          family: 'A',
          weight: '400',
          style: 'normal',
          role: 'single',
          href: '/assets/shared.woff2',
          type: 'font/woff2',
          preload: true,
          tags: [],
        },
        {
          family: 'B',
          weight: '700',
          style: 'normal',
          role: 'single',
          href: '/assets/shared.woff2',
          type: 'font/woff2',
          preload: true,
          tags: [],
        },
      ],
    });
    expect(Virtual.filterPreloadLinks(dupSnapshot)).toHaveLength(1);
  });

  it('keeps rendered virtual:glyfo/manifest runtime module in parity, omits dev warnings in prod, and warns once per dev server', async () => {
    const prodCode = Virtual.renderManifestModuleCode('prod');
    expect(prodCode).not.toContain('glyfo.devPreloadWarned');
    expect(prodCode).not.toContain('warnOnceInDev');
    expect(prodCode).not.toContain('returned no links because no font faces');

    const devCode = Virtual.renderManifestModuleCode('dev');
    expect(devCode).toContain('glyfo.devPreloadWarned');

    const prodSnapshot = makeSnapshot();
    const prodMod = await importRenderedManifest(prodSnapshot, 'prod');
    expect(prodMod.cssHref).toBe(prodSnapshot.cssHref);
    expect(prodMod.variables).toEqual(prodSnapshot.variables);
    expect(prodMod.fonts).toEqual(prodSnapshot.fonts);
    expect(prodMod.preloadLinks({ family: ['Poppins'] })).toEqual(
      Virtual.filterPreloadLinks(prodSnapshot, { family: ['Poppins'] }),
    );
    expect(prodMod.preloadLinks({ family: 'Poppins', tag: ['extended'] })).toEqual(
      Virtual.filterPreloadLinks(prodSnapshot, { family: 'Poppins', tag: ['extended'] }),
    );
    expect(prodMod.preloadLinks({ family: 'Poppins', weight: 500, preload: 'all' })).toEqual(
      Virtual.filterPreloadLinks(prodSnapshot, { family: 'Poppins', weight: 500, preload: 'all' }),
    );

    const noPreloadDevSnapshot = makeSnapshot({
      mode: 'dev',
      devServerId: 'test-server-unique-1',
      fonts: [
        {
          family: 'Poppins',
          weight: '400',
          style: 'normal',
          role: 'single',
          href: '/@glyfo/fonts/abc.ttf',
          type: 'font/ttf',
          preload: false,
          tags: ['latin'],
        },
      ],
    });
    const devMod = await importRenderedManifest(noPreloadDevSnapshot, 'dev');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      // No filter passed -> no warning
      expect(devMod.preloadLinks()).toEqual([]);
      expect(warnSpy).not.toHaveBeenCalled();

      // Explicit filter matching unconfigured face -> warns once per server
      expect(devMod.preloadLinks({ family: 'Poppins' })).toEqual([]);
      expect(devMod.preloadLinks({ family: 'Poppins' })).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain('preload: true');

      // preload: 'all' returns the dev face with original MIME type
      expect(devMod.preloadLinks({ family: 'Poppins', tag: 'latin', preload: 'all' })).toEqual([
        {
          rel: 'preload',
          as: 'font',
          href: '/@glyfo/fonts/abc.ttf',
          type: 'font/ttf',
          crossOrigin: 'anonymous',
        },
      ]);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('analyzes static entry reachability, lazy-only markers, and nested snapshot imports', () => {
    const bundle: Record<string, Virtual.BundleEntryLike> = {
      'assets/entry.js': {
        type: 'chunk',
        fileName: 'assets/entry.js',
        isEntry: true,
        imports: ['assets/shared.js'],
        moduleIds: ['src/main.ts'],
      },
      'assets/shared.js': {
        type: 'chunk',
        fileName: 'assets/shared.js',
        isEntry: false,
        imports: [],
        moduleIds: ['src/layout.ts', Virtual.RESOLVED_PROD_FONTS_MARKER_ID],
      },
      'assets/chunks/lazy.js': {
        type: 'chunk',
        fileName: 'assets/chunks/lazy.js',
        isEntry: false,
        imports: ['../glyfo-meta-abc.js'],
        moduleIds: ['src/lazy.ts', Virtual.RESOLVED_PROD_FONTS_MARKER_ID],
      },
      'assets/style-123.css': {
        type: 'asset',
        fileName: 'assets/style-123.css',
        name: 'style.css',
        source: 'body{}',
      },
    };

    const usage = Virtual.analyzeClientBundleVirtualUsage(bundle, 'assets/glyfo-meta-abc.js');
    expect(usage.hasSideEffectImport).toBe(true);
    expect(usage.staticEntryChunks.map((c) => c.fileName)).toEqual(['assets/entry.js']);
    expect(usage.lazyOnlyMarkerChunks.map((c) => c.fileName)).toEqual(['assets/chunks/lazy.js']);
    expect(usage.hasSnapshotImport).toBe(true);
    expect(Virtual.hasExistingStyleCssAsset(bundle)).toBe(true);
  });

  it('matches HTML script tags to entry chunk filenames across bases and relative paths', () => {
    const rootHtml =
      '<html><head><script type="module" src="/sub/assets/entry-1.js"></script></head></html>';
    expect(
      Virtual.htmlReferencesEntryFile(rootHtml, 'index.html', 'assets/entry-1.js', '/sub/'),
    ).toBe(true);
    expect(
      Virtual.htmlReferencesEntryFile(rootHtml, 'index.html', 'assets/other-2.js', '/sub/'),
    ).toBe(false);

    const nestedHtml =
      '<html><head><script type="module" src="../assets/entry-1.js"></script></head></html>';
    expect(
      Virtual.htmlReferencesEntryFile(nestedHtml, 'nested/page.html', 'assets/entry-1.js', './'),
    ).toBe(true);
  });

  it('strips random snapshot import specifiers before codepoint extraction without breaking JS syntax', () => {
    const code = `import r from "../glyfo-meta-a1b2c3d4e5f6.js";const u='./assets/glyfo-meta-a1b2c3d4e5f6.js';console.log("1234",r.cssHref,u);`;
    const stripped = Virtual.stripSnapshotImportSpecifiers(
      code,
      'assets/glyfo-meta-a1b2c3d4e5f6.js',
    );
    expect(stripped).toBe(`import r from "";const u="";console.log("1234",r.cssHref,u);`);
    expect(stripped).not.toContain('a1b2c3d4e5f6');
  });
});
