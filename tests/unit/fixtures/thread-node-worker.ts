/**
 * A task thread run from source (tests/unit/thread-worker.test.ts, netlify-module-threads.test.ts): set up as
 * thread-worker.ts sets one up, with the app's own service, handshake, deploy-file, publication-file, module-loads,
 * export-clean, cloudflare-asset-key and worker-own-import tasks, and tasks of the tests' own in place of the built
 * thread-tasks/ folder. With SITEORIGIN_TEST_LOUD in its environment its output is left on, so a test can show the
 * silencing is what stops it.
 */
import { parentPort } from 'node:worker_threads';
import { serveTasks, silenceOutput } from '../../../src/main/thread-service';
import handshake from '../../../src/main/thread-tasks/handshake';
import deployFile from '../../../src/main/thread-tasks/deploy-file';
import publicationFile from '../../../src/main/thread-tasks/publication-file';
import moduleLoads from '../../../src/main/thread-tasks/module-loads';
import exportClean from '../../../src/main/thread-tasks/export-clean';
import cloudflareAssetKey from '../../../src/main/thread-tasks/cloudflare-asset-key';
import workerOwnImport from '../../../src/main/thread-tasks/worker-own-import';
import { dedicatedBytes, type ThreadTask } from '../../../src/main/thread-protocol';

/** The last output `keep` moved back, still held here. */
let kept: Uint8Array | null = null;

const tasks: Record<string, ThreadTask<never, unknown>> = {
  handshake,
  'deploy-file': deployFile,
  'publication-file': publicationFile,
  'module-loads': moduleLoads,
  'export-clean': exportClean,
  'cloudflare-asset-key': cloudflareAssetKey,
  'worker-own-import': workerOwnImport,
  keep: ({ bytes }: { bytes: Uint8Array }) => {
    kept = dedicatedBytes(bytes);
    return { value: kept, transfer: [kept] };
  },
  kept: () => ({ value: kept?.byteLength ?? null }),
  env: () => ({ value: Object.keys(process.env) }),
  /** Says it has started, then is busy for ten minutes unless its thread is ended. */
  spin: () => {
    parentPort!.postMessage({ started: 'spin' });
    const end = Date.now() + 600_000;
    while (Date.now() < end);
    return { value: 'spun' };
  },
  log: () => {
    console.log('hunter2 console.log');
    console.error('hunter2 console.error');
    process.stdout.write('hunter2 stdout\n');
    process.emitWarning('hunter2 warning');
    // A stream's last chunk goes past its write().
    process.stdout.end('hunter2 stdout end\n');
    return { value: 'logged' };
  }
};

if (!process.env.SITEORIGIN_TEST_LOUD) silenceOutput();
serveTasks(parentPort!, (name) => (Object.hasOwn(tasks, name) ? Promise.resolve(tasks[name] as ThreadTask<unknown, unknown>) : undefined));
