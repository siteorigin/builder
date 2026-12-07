/**
 * What the main process and the code intelligence worker (worker.ts, #4627) say to each other. Every request names the
 * project's folder and one question; the worker answers each request once, by its `id`.
 */
import type { CodeIntelAnswer, CodeIntelQuery } from '@shared/code-intel';

export interface CodeIntelRequest {
  id: number;
  /** The project's folder, as the editor opened it. */
  project: string;
  query: CodeIntelQuery;
}

export type CodeIntelWorkerReply = { id: number; ok: true; answer: CodeIntelAnswer } | { id: number; ok: false; message: string };
