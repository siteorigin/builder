/**
 * What the main process and the code intelligence worker (worker.ts, #4627) say to each other. Every request names the
 * project and one question; the worker answers each request once, by its `id`, and says first when it is about to
 * build the project's graph for it, which takes far longer than an answer from a graph already built.
 */
import type { CodeIntelAnswer, CodeIntelQuery } from '@shared/code-intel';
import type { CodeIntelProject } from './service';

export interface CodeIntelRequest {
  id: number;
  project: CodeIntelProject;
  query: CodeIntelQuery;
}

export type CodeIntelWorkerReply =
  | { id: number; ok: true; answer: CodeIntelAnswer }
  | { id: number; ok: false; message: string }
  /** The graph is being built for request `id`: its answer gets a worker's first question's time. */
  | { id: number; building: true };
