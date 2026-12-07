import { createHash } from 'node:crypto';

import type { Plugin } from 'vite';

/**
 * Dev: electron-vite restarts the app after every main-process rebuild
 * (and reloads the page after every preload rebuild), even when the build
 * came out the same, as it does for edits to renderer-only plugin files
 * (the main process imports every plugin). This skips that when nothing
 * in the output changed.
 */
export const skipUnchangedRebuild = (): Plugin => {
  let lastDigest: string | undefined;
  let changed = true;
  return {
    name: 'skip-unchanged-rebuild',
    configResolved(config) {
      const watcher = config.plugins.find(
        (plugin) => plugin.name === 'vite:electron-watcher',
      );
      const original = watcher?.closeBundle;
      if (!watcher || typeof original !== 'function') return;
      let first = true;
      (watcher as { closeBundle: typeof original }).closeBundle = function (
        this: unknown,
        ...args: unknown[]
      ) {
        if (!first && !changed) return;
        first = false;
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      } as typeof original;
    },
    generateBundle(_options, bundle) {
      const hash = createHash('sha1');
      for (const name of Object.keys(bundle).sort()) {
        const file = bundle[name];
        hash.update(name);
        hash.update(file.type === 'chunk' ? file.code : file.source);
      }
      const digest = hash.digest('hex');
      changed = digest !== lastDigest;
      lastDigest = digest;
    },
  };
};
