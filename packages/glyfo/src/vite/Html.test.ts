import { describe, expect, it } from 'vite-plus/test';

import * as Html from './Html.ts';

describe('Vite HTML head injection', () => {
  it('injects stylesheet links safely across doctype, comments, raw text, and $& URLs', () => {
    const standard = Html.injectHead(
      '<!doctype html><html><head><title>A</title></head><body>Hi</body></html>',
      { kind: 'stylesheet', href: '/assets/fonts.css' },
    );
    expect(standard).toContain(
      '<link rel="stylesheet" crossorigin href="/assets/fonts.css">\n</head>',
    );

    const omittedHeadClose = Html.injectHead(
      '<!DOCTYPE html><html><title>A</title><body>ABC</body></html>',
      { kind: 'stylesheet', href: '/assets/fonts.css' },
    );
    expect(omittedHeadClose.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(omittedHeadClose.indexOf('<link')).toBeLessThan(omittedHeadClose.indexOf('<body>'));

    const trickyHead = Html.injectHead(
      '<!doctype html><html><head><!-- </head> --><script>const x = "</head>";</script></head><body>Hi</body></html>',
      {
        kind: 'stylesheet',
        href: 'https://cdn.example/a$&b?x=1&y="2"',
        cspNonce: 'n"1&<2>',
      },
    );
    const linkIdx = trickyHead.indexOf('<link');
    expect(linkIdx).toBeGreaterThan(trickyHead.indexOf('</script>'));
    expect(linkIdx).toBeLessThan(trickyHead.lastIndexOf('</head>'));
    expect(trickyHead).toContain(
      'nonce="n&quot;1&amp;&lt;2&gt;" href="https://cdn.example/a$&amp;b?x=1&amp;y=&quot;2&quot;"',
    );

    // Unquoted attribute ending in '/' must not make HTML5 raw-text elements self-closing.
    const unquotedSlash = Html.injectHead(
      '<!doctype html><html><head><script data-dir=/foo/>const end = "</head>";</script></head><body>Hi</body></html>',
      { kind: 'stylesheet', href: '/assets/fonts.css' },
    );
    expect(unquotedSlash.indexOf('<link')).toBeGreaterThan(unquotedSlash.indexOf('</script>'));
    expect(unquotedSlash.indexOf('<link')).toBeLessThan(unquotedSlash.lastIndexOf('</head>'));
  });

  it('deduplicates preloads, orders them before styles, applies CSP nonces, and guards </style>', () => {
    const devStyle = Html.injectHead('<!DOCTYPE html><html><title>A</title><body>A</body></html>', {
      kind: 'style',
      css: '@font-face {\n  font-family: "A$&B";\n}\n',
      dev: true,
    });
    expect(devStyle.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(devStyle).toContain('<style data-glyfo-dev>\n@font-face {\n  font-family: "A$&B";\n}\n');
    expect(devStyle).not.toContain('A<html>B');

    const prodHtml = Html.injectHead(
      '<!doctype html><html><head><title>T</title></head><body>Hi</body></html>',
      {
        kind: 'style',
        css: '@font-face { font-family: "A$&B"; }\n',
        preloads: [
          'https://cdn.example/a$&b?x=1&y="2"',
          'https://cdn.example/a$&b?x=1&y="2"',
          '/assets/second.woff2',
        ],
        cspNonce: '__NONCE__',
      },
    );
    const preloadTags = prodHtml.match(/<link rel="preload"[^>]*>/g) ?? [];
    expect(preloadTags).toEqual([
      '<link rel="preload" as="font" type="font/woff2" crossorigin href="https://cdn.example/a$&amp;b?x=1&amp;y=&quot;2&quot;">',
      '<link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/second.woff2">',
    ]);
    expect(prodHtml).toContain('<style data-glyfo nonce="__NONCE__">');
    expect(prodHtml).not.toContain('data-glyfo-dev');
    expect(prodHtml.indexOf('rel="preload"')).toBeLessThan(prodHtml.indexOf('<style data-glyfo'));
    expect(prodHtml.indexOf('</style>')).toBeLessThan(prodHtml.indexOf('</head>'));

    const doc = '<!doctype html><html><head></head><body></body></html>';
    for (const badCss of ['body { content: "</StYlE >"; }', 'body { content: "</style/"; }']) {
      expect(() => Html.injectHead(doc, { kind: 'style', css: badCss })).toThrow(/<\/style>/);
    }
    expect(() =>
      Html.injectHead(doc, { kind: 'style', css: 'body { content: "</stylex>"; }' }),
    ).not.toThrow();
  });
});
