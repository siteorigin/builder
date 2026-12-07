/**
 * A task thread run from source (tests/unit/thread-worker.test.ts): set up as thread-worker.ts sets one up, with the
 * app's own service and handshake task, and tasks of the tests' own in place of the built thread-tasks/ folder.
 */
import { parentPort } from 'node:worker_threads';
import { serveTasks, silenceConsole } from '../../../src/main/thread-service';
import handshake from '../../../src/main/thread-tasks/handshake';
import type { ThreadTask } from '../../../src/main/thread-protocol';

const tasks: Record<string, ThreadTask<never, unknown>> = {
  handshake,
  env: () => ({ value: Object.keys(process.env) }),
  /** Busy for a minute, unless the thread is ended. */
  spin: () => {
    const end = Date.now() + 60_000;
    while (Date.now() < end);
    return { value: 'spun' };
  },
  throws: () => {
    throw Object.assign(new Error('the secret is hunter2'), { secret: 'hunter2' });
  },
  hostile: () => {
    throw {
      get message(): string {
        throw new Error('hunter2');
      }
    };
  },
  uncloneable: () => ({ value: () => 'hunter2' }),
  log: () => {
    console.log('hunter2');
    console.error('hunter2');
    return { value: 'logged' };
  }
};

silenceConsole();
serveTasks(parentPort!, (name) => (Object.hasOwn(tasks, name) ? Promise.resolve(tasks[name] as ThreadTask<unknown, unknown>) : undefined));
