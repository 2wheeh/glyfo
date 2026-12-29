import fs from 'node:fs';
import path from 'node:path';
import { findManifestKey } from './built-url.mjs';

/**
 * Creates lightweight observer plugins that record exact hook ordering of Vite's internal
 * `vite:manifest` and `vite:build-html` plugins relative to `generateBundle` hooks.
 */
export function createManifestHookProbe(onRecord) {
  const events = [];
  let outDir = null;

  const snapshot = (hook, bundle) => {
    const keys = bundle ? Object.keys(bundle).sort() : [];
    const manifestKey = bundle ? findManifestKey(bundle) : null;
    let diskManifestExists = false;
    if (outDir) {
      diskManifestExists = fs.existsSync(path.join(outDir, '.vite/manifest.json'));
    }
    const rec = {
      hook,
      hasIndexHtml: keys.includes('index.html'),
      hasManifest: Boolean(manifestKey),
      manifestKey,
      diskManifestExists,
      bundleKeys: keys,
    };
    events.push(rec);
    if (onRecord) onRecord(rec, events);
  };

  return [
    {
      name: 'spike7-manifest-probe-post-default',
      apply: 'build',
      enforce: 'post',
      configResolved(cfg) {
        outDir = path.resolve(cfg.root, cfg.build.outDir);
      },
      generateBundle(_options, bundle) {
        snapshot('post-default', bundle);
      },
    },
    {
      name: 'spike7-manifest-probe-post-order-post',
      apply: 'build',
      enforce: 'post',
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          snapshot('post-order-post', bundle);
        },
      },
    },
    {
      name: 'spike7-manifest-probe-write-bundle',
      apply: 'build',
      enforce: 'post',
      writeBundle(_options, bundle) {
        snapshot('writeBundle', bundle);
      },
    },
  ];
}
