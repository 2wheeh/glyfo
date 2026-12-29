import { describe, expect, it } from 'vite-plus/test';

import { escapeCssString, injectStyleBlock, injectStylesheetLink, renderFontFace } from './Css.ts';

describe('Vite CSS and HTML helpers', () => {
  it('escapes CSS strings and omits empty unicode-range declarations', () => {
    expect(escapeCssString('My "Font"\\</style>\n')).toBe('My \\"Font\\"\\\\\\3c /style\\3e \\a ');

    const css = renderFontFace({
      family: 'A</style>"B',
      url: 'https://cdn.example/a"b.woff2',
      format: 'woff2',
      unicodeRange: '   ',
    });
    expect(css).toContain('font-family: "A\\3c /style\\3e \\"B";');
    expect(css).toContain('src: url("https://cdn.example/a\\"b.woff2") format("woff2");');
    expect(css).not.toContain('unicode-range');
  });

  it('injects stylesheet links safely across doctype, comments, raw text, and $& URLs', () => {
    const standard = injectStylesheetLink(
      '<!doctype html><html><head><title>A</title></head><body>Hi</body></html>',
      '/assets/fonts.css',
    );
    expect(standard).toContain(
      '<link rel="stylesheet" crossorigin href="/assets/fonts.css">\n</head>',
    );

    const omittedHeadClose = injectStylesheetLink(
      '<!DOCTYPE html><html><title>A</title><body>ABC</body></html>',
      '/assets/fonts.css',
    );
    expect(omittedHeadClose.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(omittedHeadClose.indexOf('<link')).toBeLessThan(omittedHeadClose.indexOf('<body>'));

    const trickyHead = injectStylesheetLink(
      '<!doctype html><html><head><!-- </head> --><script>const x = "</head>";</script></head><body>Hi</body></html>',
      'https://cdn.example/a$&b?x=1&y="2"',
    );
    const linkIdx = trickyHead.indexOf('<link');
    expect(linkIdx).toBeGreaterThan(trickyHead.indexOf('</script>'));
    expect(linkIdx).toBeLessThan(trickyHead.lastIndexOf('</head>'));
    expect(trickyHead).toContain('href="https://cdn.example/a$&amp;b?x=1&amp;y=&quot;2&quot;"');

    // Unquoted attribute ending in '/' must not make HTML5 raw-text elements self-closing.
    const unquotedSlashScript = injectStylesheetLink(
      '<!doctype html><html><head><script data-dir=/foo/>const end = "</head>";</script></head><body>Hi</body></html>',
      '/assets/fonts.css',
    );
    const slashLinkIdx = unquotedSlashScript.indexOf('<link');
    expect(slashLinkIdx).toBeGreaterThan(unquotedSlashScript.indexOf('</script>'));
    expect(slashLinkIdx).toBeLessThan(unquotedSlashScript.lastIndexOf('</head>'));

    // Style block injection preserves '$&' verbatim even when <head> is omitted.
    const devStyle = injectStyleBlock(
      '<!DOCTYPE html><html><title>A</title><body>A</body></html>',
      '@font-face {\n  font-family: "A$&B";\n}\n',
    );
    expect(devStyle.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(devStyle).toContain('font-family: "A$&B";');
    expect(devStyle).not.toContain('A<html>B');
  });
});
