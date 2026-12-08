import { resolve } from 'node:path';
import type { Plugin } from 'vite';

const SPAWN = '\0inline-project-worker';

/**
 * For a test that bundles part of the editor into one script for a page of its own: the editor's project worker
 * (#4277) built into that script, as Vite's inline worker, in place of the worker file the app serves beside it. The
 * worker is the app's own, every query in it; only where its script comes from differs. The worker as the app loads
 * it, under the editor's content security policy, is tested in project-worker-browser.test.ts.
 */
export const inlineProjectWorker = (): Plugin => ({
  name: 'inline-project-worker',
  enforce: 'pre',
  resolveId: (id, importer) =>
    id === './spawn' && importer && /[\\/]project-worker[\\/]index\.ts$/.test(importer) ? SPAWN : null,
  load: (id) =>
    id === SPAWN
      ? [
          `import ProjectWorker from ${JSON.stringify(`${resolve('src/renderer/src/lib/project-worker/project-state.worker.ts')}?worker&inline`)};`,
          "export const spawnProjectWorker = () => new ProjectWorker({ name: 'project-state' });"
        ].join('\n')
      : null
});
