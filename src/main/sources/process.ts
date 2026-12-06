/** The sync worker's utility process, started for each sync (see client.ts), and the user's secret store. */
import { app, utilityProcess } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyncRunner } from './client';
import { createSecretStore } from './secrets';
import { createApprovalStore } from './approvals';
import { testHostsEnv } from './test-hosts';

/**
 * Only what a process needs to start and find its temporary folder: none of the app's own settings or keys, nor a
 * proxy's address, which may sign in. The secrets a sync needs are sent in its request, never set here.
 */
function workerEnv(): Record<string, string> {
  const env: Record<string, string> = { SITEORIGIN_SOURCE_SYNC: '1' };
  for (const k of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k]!;
  // Picture hosts a test serves on this computer: only an automated run installs any (test-hosts.ts).
  return { ...env, ...testHostsEnv(globalThis) };
}

export const sourceSyncRunner = createSyncRunner(() =>
  utilityProcess.fork(join(dirname(fileURLToPath(import.meta.url)), 'source-sync-worker.js'), [], {
    serviceName: 'SiteOrigin source sync',
    env: workerEnv(),
    stdio: 'ignore'
  })
);

/** Where syncs' pictures wait between the worker fetching them and the library taking them (spool.ts). */
export const sourceSpoolRoot = () => join(app.getPath('userData'), 'source-sync');

/** End every sync in progress (the project closed, or the app is quitting). */
export const stopSourceSyncs = () => sourceSyncRunner.stop();

/** The user's source secrets: `userData/source-secrets.json`, mode 0600. */
export const sourceSecrets = createSecretStore(() => join(app.getPath('userData'), 'source-secrets.json'));

/** The source settings the user approved to sign in with their secrets: `userData/source-approvals.json`. */
export const sourceApprovals = createApprovalStore(() => join(app.getPath('userData'), 'source-approvals.json'));

/**
 * The secrets and approvals of the project open in `project.dir`: its own folder's, never those of a copy of it in
 * another folder, which carries the same project ID (#1543). The folder is the real path the project was opened at
 * (every opening resolves it first), never resolved again: a link put in its place while it is open never turns it
 * into another folder's project.
 */
export function sourceStores(project: { readonly dir: string }) {
  return { secrets: sourceSecrets.in(project.dir), approvals: sourceApprovals.in(project.dir) };
}
