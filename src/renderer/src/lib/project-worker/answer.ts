import type { ProjectState } from '@shared/types';
import { ProjectQueryError, type ProjectWorkerBridge } from './bridge';
import type { ProjectQuery } from './protocol';

/**
 * What a surface's answer from the project worker is the answer for (#4301): the opening of the project, its state
 * (the very object the editor's store holds) and the count of theme catalogues loaded. An answer held for one key is
 * never shown as another's, except for the moment a newer one is being worked out.
 */
export interface AnswerKey {
  opening: string;
  state: ProjectState;
  packs: number;
}

export const sameKey = (a: AnswerKey | null, b: AnswerKey | null): boolean =>
  !!a && !!b && a.opening === b.opening && a.state === b.state && a.packs === b.packs;

/** Where an answer comes from: the editor's project worker, and the key the open project has now (null: none open). */
export interface AnswerSource {
  ask: ProjectWorkerBridge['ask'];
  key(): AnswerKey | null;
}

/**
 * `query`'s answer for `key`, asked of the project worker until it comes, while `key` is still the open project's.
 *
 * A question the worker drops as stale is asked again only while the whole key still holds: the project's revision
 * moved with its state unchanged (an undo of nothing, a save), so the answer would still be this key's. Once the
 * state, the opening or the themes move on, the question belongs to the key after it and this one gives up.
 *
 * Null when the key stopped being the project's, the project closed, or `signal` was aborted; `{ failed }` when the
 * worker could not answer (the asker works it out another way).
 */
export async function askFor<Output>(
  source: AnswerSource,
  query: ProjectQuery<void, Output>,
  key: AnswerKey,
  signal: AbortSignal
): Promise<{ value: Output } | { failed: unknown } | null> {
  const current = () => !signal.aborted && sameKey(source.key(), key);
  while (current()) {
    try {
      const value = await source.ask(query, undefined, { signal });
      return current() ? { value } : null;
    } catch (e) {
      if (!current()) return null;
      if (e instanceof ProjectQueryError && e.reason === 'stale') continue;
      if (e instanceof ProjectQueryError && e.reason === 'closed') return null;
      return { failed: e };
    }
  }
  return null;
}
