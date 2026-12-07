import type { WorkerLike } from './bridge';

/**
 * A new project worker. Written out as the build looks for it: the worker is built as a module of the editor's own and
 * served from the editor's origin (the development server, or app://editor), under the editor's content security policy
 * (shared/editor-workers.ts).
 */
export const spawnProjectWorker = (): WorkerLike =>
  new Worker(new URL('./project-state.worker.ts', import.meta.url), { type: 'module', name: 'project-state' }) as unknown as WorkerLike;
