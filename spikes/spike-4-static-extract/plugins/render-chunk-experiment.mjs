/**
 * Diagnostic plugin that logs exact hook invocation order and bundle contents
 * at renderChunk, generateBundle (default), and generateBundle (order: 'post').
 */
export function createHookOrderDiagnosticPlugin(events) {
  return [
    {
      name: 'spike4-hook-order-default',
      apply: 'build',
      renderChunk(code, chunk) {
        events.push({
          hook: 'renderChunk',
          order: 'default',
          chunk: chunk.fileName,
          codeBytes: code.length,
          hasMapDeps: code.includes('__vite__mapDeps'),
          hasCssRef: /\.css\b/.test(code),
          hasTtfRef: /\.ttf\b/.test(code),
        });
        return null;
      },
      generateBundle(_options, bundle) {
        events.push({
          hook: 'generateBundle',
          order: 'default',
          keys: Object.keys(bundle).sort(),
          hasIndexHtml: 'index.html' in bundle,
          cssFiles: Object.keys(bundle).filter((k) => k.endsWith('.css')).sort(),
          ttfFiles: Object.keys(bundle).filter((k) => k.endsWith('.ttf')).sort(),
        });
      },
    },
    {
      name: 'spike4-hook-order-post',
      apply: 'build',
      enforce: 'post',
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          events.push({
            hook: 'generateBundle',
            order: 'post',
            keys: Object.keys(bundle).sort(),
            hasIndexHtml: 'index.html' in bundle,
            cssFiles: Object.keys(bundle).filter((k) => k.endsWith('.css')).sort(),
            ttfFiles: Object.keys(bundle).filter((k) => k.endsWith('.ttf')).sort(),
          });
        },
      },
    },
  ];
}
