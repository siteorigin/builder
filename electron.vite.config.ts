import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import { normalizePath } from 'vite';
import react from '@vitejs/plugin-react';
import type * as Notices from './build/notices.cjs';
import type * as OneByte from './build/one-byte.cjs';
import { readBuildStamp } from './src/main/build-info';
import { browserBundlePlugin } from './scripts/browser-bundle';
import { helpCataloguePlugin } from './scripts/help-build';
import { editorCspPlugin } from './src/shared/editor-csp';
import { editorWorkerBuild } from './src/shared/editor-workers';

// Each build records the packages compiled into it, for the app's third-party notices (build/notices.cjs).
const { bundledPackagesPlugin } = createRequire(import.meta.url)('./build/notices.cjs') as typeof Notices;
const notices = (target: 'main' | 'preload' | 'renderer') => bundledPackagesPlugin(target, resolve('.tmp/notices', `${target}.json`));
const rendererNotices = notices('renderer');
// Every script is written in characters V8 holds one byte each, or the build fails (build/one-byte.cjs): a single wide
// character makes V8 hold the whole script's source two bytes per character for as long as it runs (#1043).
const { oneByteScriptsPlugin } = createRequire(import.meta.url)('./build/one-byte.cjs') as typeof OneByte;
const oneByte = { charset: 'ascii' } as const;

// Each build says which commit it was made from and when (src/main/build-info.ts), for About and bug reports.
const stamp = readBuildStamp((args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));

/** The sync an exported project runs (scripts/sync-cli.ts), shipped beside the main process for the export to copy. */
const syncCli = () => ({
  name: 'siteorigin-sync-cli',
  async generateBundle(this: { emitFile(f: { type: 'asset'; fileName: string; source: string }): string }) {
    const { buildSyncCli } = await import('./scripts/sync-cli');
    this.emitFile({ type: 'asset', fileName: 'sync-sources.mjs', source: await buildSyncCli() });
  }
});

/** The project CLI (#4576, scripts/sync-cli.ts), shipped beside the main process and unpacked from the archive to be run with Node. */
const projectCli = () => ({
  name: 'siteorigin-project-cli',
  async generateBundle(this: { emitFile(f: { type: 'asset'; fileName: string; source: string }): string }) {
    const { buildProjectCli } = await import('./scripts/sync-cli');
    this.emitFile({ type: 'asset', fileName: 'siteorigin.mjs', source: await buildProjectCli() });
  }
});

/**
 * Studio Help (#5789, scripts/help-build.ts): every main build, dev included, checks and compiles `documentation/` and
 * writes it as data into out/main/help/, which the package's `out/**` carries, so each build ships its own checkout's Help.
 */
const help = helpCataloguePlugin();

const alias = {
  '@shared': resolve('src/shared'),
  '@engine': resolve('src/engine'),
  '@generator': resolve('src/generator'),
  '@pipeline': resolve('src/pipeline'),
  '@catalogue': resolve('src/catalogue'),
  '@agent': resolve('src/agent'),
  '@runtime': resolve('src/runtime')
};

// The main process and its task threads can hash with Node, including the full Help index on
// first search. Match the resolved file so relative imports inside shared code take the same path
// as @shared/sha256. The renderer, preload and website keep the portable implementation.
const sharedSha = normalizePath(resolve('src/shared/sha256.ts'));
const nodeSha = {
  name: 'siteorigin-node-sha256',
  enforce: 'pre' as const,
  load(id: string) {
    if (id === sharedSha) return "export { sha256Hex } from '../main/sha256'";
  }
};

export default defineConfig({
  main: {
    resolve: { alias },
    define: { __BUILD_COMMIT__: JSON.stringify(stamp.commit), __BUILD_DATE__: JSON.stringify(stamp.builtAt) },
    plugins: [nodeSha, browserBundlePlugin(), notices('main'), syncCli(), projectCli(), help, oneByteScriptsPlugin('main')],
    build: {
      externalizeDeps: { exclude: ['zod'] },
      // Node has to read the whole main script even when it can reuse compiled code. As in the renderer, keep
      // function and class names so errors in a packaged build still say which operation failed.
      minify: 'oxc',
      rollupOptions: {
        input: {
          // The entry (package.json main): Node's compile cache, then index.
          boot: resolve('src/main/boot.ts'),
          index: resolve('src/main/index.ts'),
          'runtime-worker': resolve('src/runtime/worker.ts'),
          'media-worker': resolve('src/main/project/media-worker.ts'),
          'tools-worker': resolve('src/main/runtime/tools-worker.ts'),
          'compile-worker': resolve('src/main/compile-worker.ts'),
          'posts-import-worker': resolve('src/main/posts-import/worker.ts'),
          'dictation-worker': resolve('src/main/dictation/worker.ts'),
          'source-sync-worker': resolve('src/main/sources/worker.ts'),
          'git-worker': resolve('src/main/git/worker.ts'),
          'code-intel-worker': resolve('src/main/code-intel/worker.ts'),
          // The main process's task threads (src/main/thread-pool.ts); each task is a chunk of its own, loaded on use.
          'thread-worker': resolve('src/main/thread-worker.ts')
        },
        output: {
          keepNames: true,
          ...oneByte,
          // The static report follows boot.mjs and index.js together. Other .js entries are the workers.
          entryFileNames: (chunk) => (chunk.name === 'boot' ? '[name].mjs' : '[name].js'),
          comments: { legal: true, annotation: true, jsdoc: false }
        }
      }
    }
  },
  preload: {
    resolve: { alias },
    plugins: [notices('preload'), oneByteScriptsPlugin('preload')],
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs', ...oneByte }
      }
    }
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias: { ...alias, '@renderer': resolve('src/renderer/src') } },
    plugins: [react(), editorCspPlugin(), rendererNotices, oneByteScriptsPlugin('renderer')],
    // The editor's workers (the project worker, #4277): module workers from its own origin, their packages among the
    // editor's notices, and held to one byte a character as its other scripts are.
    worker: editorWorkerBuild(() => [rendererNotices.worker(), oneByteScriptsPlugin('renderer')]),
    build: {
      // The editor's scripts are minified (#958), keeping every function's and class's name, so a stack trace from a
      // packaged build still names what failed. Its stylesheets are minified by Lightning CSS for the Chromium this
      // Electron runs (electron-vite's renderer target), so nothing is rewritten for an older browser.
      minify: 'oxc',
      cssMinify: 'lightningcss',
      rollupOptions: { input: { index: resolve('src/renderer/index.html') }, output: { keepNames: true, ...oneByte } }
    }
  }
});
