import { describe, expect, it } from 'vite-plus/test';

import {
  escapeCssString,
  injectHeadMarkup,
  injectStyleBlock,
  injectStylesheetLink,
  renderFontFace,
  renderPreloadLink,
  renderStyleBlock,
  renderStylesheetLink,
  validateFontFaceDescriptors,
} from './Css.ts';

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

  it('renders preload links, production inline styles, and CSP nonces in a single pass', () => {
    const preload = renderPreloadLink('https://cdn.example/a$&b?x=1&y="2"');
    expect(preload).toBe(
      '    <link rel="preload" as="font" type="font/woff2" crossorigin href="https://cdn.example/a$&amp;b?x=1&amp;y=&quot;2&quot;">\n',
    );
    expect(preload).not.toContain('nonce=');

    const stylesheetWithNonce = renderStylesheetLink('/assets/fonts.css', 'n"1&<2>');
    expect(stylesheetWithNonce).toBe(
      '    <link rel="stylesheet" crossorigin nonce="n&quot;1&amp;&lt;2&gt;" href="/assets/fonts.css">\n',
    );

    const prodStyle = renderStyleBlock('@font-face { font-family: "A$&B"; }\n', {
      dev: false,
      cspNonce: '__NONCE__',
    });
    expect(prodStyle).toContain('<style data-glyfo nonce="__NONCE__">');
    expect(prodStyle).not.toContain('data-glyfo-dev');

    const html = injectHeadMarkup(
      '<!doctype html><html><head><title>T</title></head><body>Hi</body></html>',
      `${preload}${prodStyle}`,
    );
    expect(html.indexOf('rel="preload"')).toBeLessThan(html.indexOf('<style data-glyfo'));
    expect(html.indexOf('</style>')).toBeLessThan(html.indexOf('</head>'));
    expect(html).toContain('font-family: "A$&B";');
  });

  it('validates font-face descriptors and guards inline style boundaries', () => {
    expect(() =>
      validateFontFaceDescriptors({
        family: 'Valid',
        weight: '100\n900',
        style: 'oblique\r\n10deg 20deg',
        display: 'optional',
      }),
    ).not.toThrow();
    expect(() =>
      validateFontFaceDescriptors({
        family: 'ValidCalc',
        style: 'oblique calc(10deg + 5deg)',
      }),
    ).not.toThrow();

    expect(() => validateFontFaceDescriptors({ family: 'Bad', weight: Number.NaN })).toThrow(
      /font-weight.*Bad/,
    );
    expect(() =>
      validateFontFaceDescriptors({ family: 'Bad', weight: Number.POSITIVE_INFINITY }),
    ).toThrow(/font-weight.*Bad/);
    expect(() => validateFontFaceDescriptors({ family: 'Bad', weight: '400; color: red' })).toThrow(
      /font-weight.*Bad/,
    );
    expect(() => validateFontFaceDescriptors({ family: 'Bad', weight: '400 /* x */' })).toThrow(
      /font-weight.*Bad/,
    );
    expect(() => validateFontFaceDescriptors({ family: 'Bad', weight: '400\\' })).toThrow(
      /font-weight.*Bad/,
    );
    expect(() =>
      validateFontFaceDescriptors({ family: 'Bad', style: 'oblique calc(10deg' }),
    ).toThrow(/font-style.*Bad/);
    expect(() => validateFontFaceDescriptors({ family: 'Bad', style: 'oblique 10deg)' })).toThrow(
      /font-style.*Bad/,
    );
    expect(() =>
      validateFontFaceDescriptors({ family: 'Bad', style: 'oblique calc([10deg)]' }),
    ).toThrow(/font-style.*Bad/);
    expect(() => validateFontFaceDescriptors({ family: 'Bad', style: 'oblique "10deg' })).toThrow(
      /font-style.*Bad/,
    );
    expect(() => validateFontFaceDescriptors({ family: 'Bad', style: 'italic</style>' })).toThrow(
      /font-style.*Bad/,
    );
    expect(() => validateFontFaceDescriptors({ family: 'Bad', display: 'bogus' })).toThrow(
      /font-display.*Bad/,
    );

    expect(() => renderStyleBlock('body { content: "</StYlE >"; }')).toThrow(/<\/style>/);
    expect(() => renderStyleBlock('body { content: "</style/"; }')).toThrow(/<\/style>/);
    expect(() => renderStyleBlock('body { content: "</stylex>"; }')).not.toThrow();
  });
});
