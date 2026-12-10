import type { ThemePack } from '@catalogue/index';
import { applyState } from '@shared/project-feed';
import type { ProjectState } from '@shared/types';
import { sameStamp, type FromWorker, type QueryHandler, type Stamp, type ToWorker } from './protocol';

/**
 * The project worker's side (#4277), apart from the worker itself so it is tested on its own: the copy of the project
 * it holds, kept up to date from the editor's changes, and the questions it is answering.
 *
 * A question is answered in parts of a few milliseconds (`SLICE_MS`), a step of each question still open in turn, with a
 * task of its own between parts: a change of the project or a cancel waiting meanwhile is taken first.
 * A question asked of a copy the worker no longer holds is dropped where it stands, unanswered: the editor no longer
 * waits for it (bridge.ts).
 */

/** How long one part of the answering runs before anything else waiting is let in. */
export const SLICE_MS = 8;

export interface MirrorHost {
  post(message: FromWorker): void;
  /**
   * The editor's themes, as the catalogue every question reads from now on, with the earlier releases kept for projects
   * (#5350), which a section placed from one is read against (#5352).
   */
  install(packs: ThemePack[], kept: ThemePack[]): void;
  /** `fn` in a task of its own, after anything already waiting. */
  later(fn: () => void): void;
  now(): number;
}

export interface Mirror {
  receive(message: ToWorker): void;
}

interface Job {
  id: number;
  stamp: Stamp;
  steps: Generator<unknown, unknown, void>;
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createMirror(handlers: Iterable<QueryHandler>, host: MirrorHost, sliceMs = SLICE_MS): Mirror {
  const byId = new Map<string, QueryHandler>();
  for (const h of handlers) {
    if (byId.has(h.id)) throw new Error(`Two answers to the question "${h.id}".`);
    byId.set(h.id, h);
  }
  let held: { stamp: Stamp; state: ProjectState } | null = null;
  const jobs = new Map<number, Job>();
  let scheduled = false;

  const current = (stamp: Stamp) => held !== null && sameStamp(held.stamp, stamp);
  /** A question let go: whatever it was holding open is closed (its `finally` runs). */
  const close = (job: Job) => {
    jobs.delete(job.id);
    try {
      job.steps.return(undefined);
    } catch {
      // Closing it is all that is wanted of it.
    }
  };
  const dropStale = () => {
    for (const job of [...jobs.values()]) if (!current(job.stamp)) close(job);
  };
  const lose = (message: string) => {
    held = null;
    for (const job of [...jobs.values()]) close(job);
    host.post({ kind: 'lost', message });
  };
  const settle = (job: Job, done: { value: unknown } | { error: unknown }) => {
    jobs.delete(job.id);
    if ('error' in done) {
      host.post({ kind: 'failed', id: job.id, stamp: job.stamp, message: messageOf(done.error) });
      return;
    }
    try {
      host.post({ kind: 'answer', id: job.id, stamp: job.stamp, value: done.value });
    } catch (e) {
      // An answer that cannot be sent (a function in it, say) is said to have failed instead.
      host.post({ kind: 'failed', id: job.id, stamp: job.stamp, message: messageOf(e) });
    }
  };

  const work = () => {
    scheduled = false;
    const until = host.now() + sliceMs;
    // A step at a time, each question in turn, the clock read after every step: however many questions are open, a
    // part runs no longer than SLICE_MS past its last step. The turn carries on into the next part where it stopped.
    do {
      const job = jobs.values().next().value;
      if (!job) break;
      jobs.delete(job.id);
      jobs.set(job.id, job);
      if (!current(job.stamp)) {
        close(job);
        continue;
      }
      let step: IteratorResult<unknown, unknown>;
      try {
        step = job.steps.next();
      } catch (e) {
        settle(job, { error: e });
        continue;
      }
      if (step.done) settle(job, { value: step.value });
    } while (jobs.size && host.now() < until);
    kick();
  };
  const kick = () => {
    if (scheduled || !jobs.size) return;
    scheduled = true;
    host.later(work);
  };

  return {
    receive(m) {
      switch (m.kind) {
        case 'seed':
          host.install(m.packs, m.kept ?? []);
          held = { stamp: m.stamp, state: m.state };
          dropStale();
          return;
        case 'patch': {
          if (!held || held.stamp.seq !== m.base || held.stamp.opening !== m.stamp.opening) {
            lose(`The project's change (${m.stamp.seq}) was made from a copy (${m.base}) the worker does not hold.`);
            return;
          }
          let state = held.state;
          try {
            if (m.state) state = applyState(held.state, m.state);
          } catch (e) {
            lose(messageOf(e));
            return;
          }
          if (m.packs) host.install(m.packs, m.kept ?? []);
          held = { stamp: m.stamp, state };
          dropStale();
          return;
        }
        case 'query': {
          const handler = byId.get(m.query);
          if (!handler) {
            host.post({ kind: 'failed', id: m.id, stamp: m.stamp, message: `The project worker does not answer "${m.query}".` });
            return;
          }
          // Asked of a copy since replaced, or after the copy was lost: the editor no longer waits for it.
          if (!held || !current(m.stamp)) return;
          const job: Job = { id: m.id, stamp: m.stamp, steps: undefined as never };
          try {
            job.steps = handler.run(m.input, { state: held.state, opening: held.stamp.opening });
          } catch (e) {
            settle(job, { error: e });
            return;
          }
          jobs.set(m.id, job);
          kick();
          return;
        }
        case 'cancel': {
          const job = jobs.get(m.id);
          if (job) close(job);
          return;
        }
      }
    }
  };
}
