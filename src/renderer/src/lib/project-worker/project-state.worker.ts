/**
 * The editor's project worker (#4277): a module worker from the editor's own origin, started by bridge.ts the first
 * time an open project is asked a question, that holds a copy of the project's state and the editor's themes and
 * answers the questions in queries/ (mirror.ts). Each question's answer is a module of its own there, found by name
 * when the editor is built, so a surface adds its question without touching this file or any list of them.
 */
// What the engine reads a component's script with.
import '../script-parser';
import { registerPacks } from '@catalogue/index';
import { createMirror } from './mirror';
import type { FromWorker, QueryHandler, ToWorker } from './protocol';

declare global {
  interface ImportMeta {
    /** Vite's: every module the pattern names, by its path, loaded with this one. */
    glob<T>(pattern: string, options: { eager: true; import: 'default' }): Record<string, T>;
  }
}

/** The worker's own scope, as far as this uses it. */
const scope = globalThis as unknown as {
  postMessage(message: FromWorker): void;
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
  onmessageerror: (() => void) | null;
};

// A task of its own after anything already waiting, a cancel or a change from the editor among it, with none of a
// timer's delay (which grows once timers nest).
const channel = new MessageChannel();
let next: (() => void) | null = null;
channel.port1.onmessage = () => {
  const fn = next;
  next = null;
  fn?.();
};

const mirror = createMirror(
  Object.values(import.meta.glob<QueryHandler>('./queries/*.worker-query.ts', { eager: true, import: 'default' })),
  {
    post: (message) => scope.postMessage(message),
    install: registerPacks,
    later: (fn) => {
      next = fn;
      channel.port2.postMessage(null);
    },
    now: () => performance.now()
  }
);

scope.onmessage = (event) => mirror.receive(event.data);
// A message from the editor that could not be read here (a change it no longer has, or a question it will never see
// answered): the editor is told so, and ends this worker for another.
scope.onmessageerror = () => scope.postMessage({ kind: 'lost', message: 'A message from the editor could not be read.' });
