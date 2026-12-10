import type { ThemePack } from '@catalogue/index';
import { diffState } from '@shared/project-feed';
import type { ProjectState } from '@shared/types';
import { sameStamp, type FromWorker, type ProjectQuery, type Stamp, type ToWorker } from './protocol';

/**
 * The editor's side of its project worker (#4277), apart from the store and the worker itself so it is tested on its
 * own (index.ts puts it together).
 *
 * Nothing starts until a question is asked while a project is open in the editor: never on Welcome, and never for a
 * project nobody asks about. The first question starts a worker for that opening and hands it the project's state and
 * the editor's themes. From then on, each time the editor's store holds another state, the worker is sent what changed
 * since the state it was last sent, a document at a time (shared/project-feed.ts diffState): the editor's copy keeps
 * every document a change did not touch, so this is the change however it reached the editor (a patch, patches read
 * after a page's first copy, the whole project sent again, a guest's copy from a live session, which shares nothing and
 * so goes whole). History, Project health and the rest of the snapshot never go.
 *
 * Once the project closes, the editor goes back to Welcome or another opening is shown, the worker is ended at once,
 * every question still waiting is answered with `closed`, and nothing of the project is kept here: the next question
 * starts another worker.
 */

/** A worker as the bridge uses it: the browser's `Worker`, or a test's. */
export interface WorkerLike {
  postMessage(message: ToWorker): void;
  terminate(): void;
  onmessage: ((event: { data: FromWorker }) => void) | null;
  /** Its script could not load or threw: an ErrorEvent, whose message says why when the script is the editor's own. */
  onerror: ((event: { message?: string; preventDefault?(): void }) => void) | null;
  onmessageerror: (() => void) | null;
}

/** The open project as the editor holds it: its snapshot, as far as the worker needs it. */
export interface OpenProject {
  workspaceKey: string;
  revision: number;
  state: ProjectState;
}

/** What the bridge reads of the editor. */
export interface BridgeEditor {
  /** The project open in the editor, or null: on Welcome, and from the moment it closes. */
  project(): OpenProject | null;
  /** `listener` called after every change to the editor's store, until what this returns is called. */
  subscribe(listener: () => void): () => void;
  /**
   * How many theme catalogues the editor has loaded (packsGeneration), the themes now loaded, and the earlier releases
   * kept beside them (#5350).
   */
  packs(): { generation: number; list(): ThemePack[]; kept?(): ThemePack[] };
  /** A new worker of the editor's. */
  spawn(): WorkerLike;
}

/**
 * Why a question got no answer: the project closed (or another was shown) first, the project changed before the answer
 * came (ask again of the project as it is now), or the worker could not answer it.
 */
export class ProjectQueryError extends Error {
  constructor(
    readonly reason: 'closed' | 'stale' | 'failed',
    message: string
  ) {
    super(message);
    this.name = 'ProjectQueryError';
  }
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

const CLOSED = 'The project closed before its question was answered.';
const NO_PROJECT = 'No project is open to ask about.';
const STALE = 'The project changed before its question was answered.';

export interface ProjectWorkerBridge {
  /**
   * `query`'s answer from the project as the editor holds it now. Rejects with the signal's reason when it is aborted
   * first (and the worker stops working it out), and with a ProjectQueryError when the answer can no longer be the
   * project's.
   */
  ask<Input, Output>(query: ProjectQuery<Input, Output>, input: Input, options?: { signal?: AbortSignal }): Promise<Output>;
  /** Whether a worker is running now. */
  readonly running: boolean;
  /** End the worker now, if one runs, as a close does. */
  stop(): void;
}

interface Pending {
  stamp: Stamp;
  resolve(value: unknown): void;
  reject(error: unknown): void;
  /** Stops listening for the asker's abort. */
  release(): void;
}

interface Running {
  worker: WorkerLike;
  opening: string;
  /** The state the worker holds a copy of: the very one the editor held when it was sent. */
  sent: ProjectState;
  stamp: Stamp;
  pending: Map<number, Pending>;
  unsubscribe: () => void;
}

export function createProjectWorkerBridge(editor: BridgeEditor): ProjectWorkerBridge {
  let run: Running | null = null;
  /** Copies and questions are numbered across every worker, so no number names two of them. */
  let seq = 0;
  let ids = 0;

  const settle = (r: Running, id: number, outcome: { value: unknown } | { error: unknown }) => {
    const p = r.pending.get(id);
    if (!p) return;
    r.pending.delete(id);
    p.release();
    if ('error' in outcome) p.reject(outcome.error);
    else p.resolve(outcome.value);
  };
  const rejectAll = (r: Running, reason: ProjectQueryError['reason'], message: string, keep?: (p: Pending) => boolean) => {
    for (const [id, p] of [...r.pending]) if (!keep?.(p)) settle(r, id, { error: new ProjectQueryError(reason, message) });
  };

  const stop = (reason: 'closed' | 'failed' = 'closed', message = CLOSED) => {
    const r = run;
    if (!r) return;
    run = null;
    r.unsubscribe();
    r.worker.onmessage = r.worker.onerror = r.worker.onmessageerror = null;
    r.worker.terminate();
    rejectAll(r, reason, message);
  };

  /** The worker's copy brought up to the project the editor holds now, or the worker ended when none is open. */
  const sync = () => {
    const r = run;
    if (!r) return;
    const project = editor.project();
    if (!project || project.workspaceKey !== r.opening) {
      stop();
      return;
    }
    const packs = editor.packs();
    if (project.state === r.sent && project.revision === r.stamp.revision && packs.generation === r.stamp.packs) return;
    const stamp: Stamp = { opening: r.opening, seq: ++seq, revision: project.revision, packs: packs.generation };
    const state = project.state === r.sent ? undefined : diffState(r.sent, project.state);
    try {
      r.worker.postMessage({
        kind: 'patch',
        stamp,
        base: r.stamp.seq,
        ...(state ? { state } : {}),
        ...(packs.generation !== r.stamp.packs ? { packs: packs.list(), kept: packs.kept?.() ?? [] } : {})
      });
    } catch (e) {
      // A change that could not be sent (a state is plain data, so it never should) leaves the worker's copy behind
      // for good: it is ended, and the next question starts another.
      stop('failed', `The project's change could not be sent to its worker: ${messageOf(e)}`);
      return;
    }
    r.sent = project.state;
    r.stamp = stamp;
    // Questions asked of the copy before: their answers are no longer the project's.
    rejectAll(r, 'stale', STALE, (p) => sameStamp(p.stamp, stamp));
  };

  const start = (project: OpenProject): Running => {
    const packs = editor.packs();
    const stamp: Stamp = { opening: project.workspaceKey, seq: ++seq, revision: project.revision, packs: packs.generation };
    const worker = editor.spawn();
    const r: Running = {
      worker,
      opening: project.workspaceKey,
      sent: project.state,
      stamp,
      pending: new Map(),
      unsubscribe: () => undefined
    };
    run = r;
    worker.onmessage = ({ data }) => {
      if (run !== r) return;
      if (data.kind === 'lost') {
        stop('failed', `The project worker lost its copy of the project: ${data.message}`);
        return;
      }
      // Caught up with the store first, in case it moved on without this bridge hearing (a listener before it threw),
      // so an answer is only ever taken of the project the editor holds now.
      sync();
      if (run !== r) return;
      const p = r.pending.get(data.id);
      if (!p) return;
      // Worked out from a copy other than the one asked of, or one the editor has since moved on from.
      if (!sameStamp(data.stamp, p.stamp) || !sameStamp(data.stamp, r.stamp)) {
        settle(r, data.id, { error: new ProjectQueryError('stale', STALE) });
        return;
      }
      if (data.kind === 'answer') settle(r, data.id, { value: data.value });
      else settle(r, data.id, { error: new ProjectQueryError('failed', data.message) });
    };
    // The worker's script could not load or run, or a message could not be read: it is ended, and the next question
    // starts another.
    worker.onerror = (event) => {
      if (run !== r) return;
      event.preventDefault?.();
      stop('failed', `The project worker stopped${event.message ? `: ${event.message}` : '.'}`);
    };
    worker.onmessageerror = () => {
      if (run === r) stop('failed', 'The project worker sent an answer the editor could not read.');
    };
    try {
      worker.postMessage({ kind: 'seed', stamp, state: project.state, packs: packs.list(), kept: packs.kept?.() ?? [] });
    } catch (e) {
      stop('failed');
      throw e;
    }
    r.unsubscribe = editor.subscribe(sync);
    return r;
  };

  return {
    ask<Input, Output>(query: ProjectQuery<Input, Output>, input: Input, { signal }: { signal?: AbortSignal } = {}) {
      if (signal?.aborted) return Promise.reject(signal.reason);
      const project = editor.project();
      if (!project) return Promise.reject(new ProjectQueryError('closed', NO_PROJECT));
      // Caught up first: the store changes and the worker's copy with it, but a question asked as the store changes
      // (in another listener of it) could come before this bridge has heard.
      sync();
      let r: Running;
      try {
        r = run && run.opening === project.workspaceKey ? run : (stop(), start(project));
      } catch (e) {
        return Promise.reject(new ProjectQueryError('failed', `The project worker could not be started: ${messageOf(e)}`));
      }
      const id = ++ids;
      return new Promise<Output>((resolve, reject) => {
        // The question is being sent until postMessage returns: its input is read as it goes, and an abort then (from
        // a getter in it, say) settles it at once but sends its cancel only after it, so the cancel never goes first.
        let sending = true;
        let cancelled = false;
        const onAbort = () => {
          if (!r.pending.has(id)) return;
          settle(r, id, { error: signal!.reason });
          cancelled = true;
          if (!sending && run === r) r.worker.postMessage({ kind: 'cancel', id });
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        r.pending.set(id, {
          stamp: r.stamp,
          resolve: resolve as (value: unknown) => void,
          reject,
          release: () => signal?.removeEventListener('abort', onAbort)
        });
        try {
          r.worker.postMessage({ kind: 'query', id, stamp: r.stamp, query: query.id, input });
        } catch (e) {
          // An input that could not be sent (a function in it, say): nothing went, so there is nothing to cancel.
          settle(r, id, {
            error: new ProjectQueryError('failed', `The question could not be sent to the project worker: ${messageOf(e)}`)
          });
          return;
        } finally {
          sending = false;
        }
        if (cancelled && run === r) r.worker.postMessage({ kind: 'cancel', id });
      });
    },
    get running() {
      return run !== null;
    },
    stop: () => stop()
  };
}
