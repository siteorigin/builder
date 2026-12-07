/**
 * A task thread run from source with the theme pack tasks (tests/unit/pack-threads.test.ts), set up as thread-worker.ts
 * sets one up. The tasks import the app's path aliases, so the thread is started with tsx and TSX_TSCONFIG_PATH naming
 * the tsconfig that declares them.
 */
import { parentPort } from 'node:worker_threads';
import { serveTasks, silenceOutput } from '../../../src/main/thread-service';
import type { ThreadTask } from '../../../src/main/thread-protocol';
import packManifest from '../../../src/main/thread-tasks/pack-manifest';
import packFiles from '../../../src/main/thread-tasks/pack-files';

const tasks: Record<string, ThreadTask<never, unknown>> = { 'pack-manifest': packManifest, 'pack-files': packFiles };

silenceOutput();
serveTasks(parentPort!, (name) => (Object.hasOwn(tasks, name) ? Promise.resolve(tasks[name] as ThreadTask<unknown, unknown>) : undefined));
