/// <reference types="vite/client" />
/**
 * A task thread (thread-pool.ts), built as out/main/thread-worker.js. Its tasks are the modules of thread-tasks/, each
 * built into a chunk of its own and loaded the first time it is asked for, so a thread holds only the tasks it has run,
 * and adding a task changes nothing here. A name that is not one of them is answered as an unknown task.
 */
import { parentPort } from 'node:worker_threads';
import type { ThreadTask } from './thread-protocol';
import { serveTasks, silenceConsole } from './thread-service';

const tasks = import.meta.glob<ThreadTask<unknown, unknown>>('./thread-tasks/*.ts', { import: 'default' });

if (parentPort) {
  silenceConsole();
  serveTasks(parentPort, (name) => {
    const key = `./thread-tasks/${name}.ts`;
    return Object.hasOwn(tasks, key) ? tasks[key]() : undefined;
  });
}
