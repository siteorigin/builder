/** The code intelligence worker's utility process (worker.ts), started with the first question (see client.ts). */
import { app, utilityProcess } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCodeIntelClient } from './client';

/**
 * Only what a process needs to find its temporary folder: none of the app's settings or keys, no PATH (the worker runs
 * no program), and nothing that would have Node load more code into it (NODE_OPTIONS, NODE_PATH).
 */
export function workerEnv(): Record<string, string> {
  const env: Record<string, string> = { SITEORIGIN_CODE_INTEL_WORKER: '1' };
  for (const k of ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k]!;
  // The packaged app's archive leaves out every .d.ts file, TypeScript's standard library among them: electron-builder.yml
  // copies it into the app's resources. A run from a checkout uses the package's own.
  if (app.isPackaged) env.SITEORIGIN_TS_LIB = join(process.resourcesPath, 'typescript', 'lib');
  return env;
}

export const codeIntelClient = createCodeIntelClient(() =>
  utilityProcess.fork(join(dirname(fileURLToPath(import.meta.url)), 'code-intel-worker.js'), [], {
    serviceName: 'SiteOrigin code intelligence',
    env: workerEnv(),
    stdio: 'ignore'
  })
);

/** End the worker (the app is quitting). */
export const stopCodeIntel = () => codeIntelClient.stop();
