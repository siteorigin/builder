/**
 * The app's task threads (thread-pool.ts): one pool for the whole main process, as many threads as the computer has
 * cores to spare beside the main process's own, and at most four (the build checks' utility processes are sized the
 * same way, compile-client.ts). None starts until a task is asked for.
 *
 * A task is a module of its own in thread-tasks/, found by its name there (thread-worker.ts), so adding one changes no
 * shared list. Its caller names its type, never importing its code into the main process:
 *
 *     const sum = await runThreadTask<typeof import('./thread-tasks/handshake').default>('handshake', {
 *       bytes: 2 * bytes.byteLength,
 *       prepare: () => ({ value: { bytes }, transfer: [bytes] })
 *     });
 */
import { app } from 'electron';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { createThreadPool, spawnThread } from './thread-pool';

// From the app's own folder, not this module's: built, this code may be in a shared chunk in out/main/chunks.
const pool = createThreadPool(() => spawnThread(join(app.getAppPath(), 'out', 'main', 'thread-worker.js')), {
  size: Math.max(1, Math.min(4, availableParallelism() - 1))
});

export const runThreadTask = pool.run;

/** End the threads that have nothing to do now (thread-pool.ts trim). */
export const trimThreadPool = (): void => pool.trim();

/** End the threads and refuse every task (the app is quitting). */
export const stopThreadPool = (): void => pool.stop();
