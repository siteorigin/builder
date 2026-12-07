/**
 * A task thread run from source with the app's own tasks (tests/unit/web-page-threads.test.ts): set up as
 * thread-worker.ts sets one up, finding each task by its module's name in src/main/thread-tasks. The tasks import by the
 * app's aliases (@shared/…), which tsx reads from the tsconfig named by the thread's TSX_TSCONFIG_PATH.
 */
import { parentPort } from 'node:worker_threads';
import type { ThreadTask } from '../../../src/main/thread-protocol';
import { serveTasks, silenceOutput } from '../../../src/main/thread-service';

silenceOutput();
serveTasks(parentPort!, (name) =>
  /^[a-z][a-z0-9-]*$/.test(name)
    ? import(`../../../src/main/thread-tasks/${name}.ts`).then((m: { default: ThreadTask<unknown, unknown> }) => m.default)
    : undefined
);
