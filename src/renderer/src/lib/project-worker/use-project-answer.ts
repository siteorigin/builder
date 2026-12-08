import { useEffect, useReducer, useRef } from 'react';
import { packsGeneration } from '@catalogue/index';
import type { ProjectState } from '@shared/types';
import { perfTimed } from '../perf';
import type { PerfWalk } from '@shared/perf-walks';
import { getState, useStore } from '../../store';
import { askFor, type AnswerKey, type AnswerSource } from './answer';
import { projectWorker } from './index';
import type { ProjectQuery } from './protocol';

/** The key of the project open in the editor now, as the project worker's copy follows it. */
const liveKey = (): AnswerKey | null => {
  const s = getState();
  return s.screen === 'editor' && s.snapshot?.workspaceKey
    ? { opening: s.snapshot.workspaceKey, state: s.snapshot.state, packs: packsGeneration() }
    : null;
};

const source: AnswerSource = { ask: (...args) => projectWorker.ask(...args), key: liveKey };

interface Held<Output> {
  /** The opening it was worked out for: null for a state the editor's store does not hold (a test's). */
  opening: string | null;
  state: ProjectState;
  packs: number;
  value: Output;
}

/**
 * `query`'s answer for `state`, worked out by the editor's project worker (#4301) so a walk of the whole site never
 * holds up the editor while someone edits.
 *
 * Once a surface holds an answer for the open project, each change of it (or of the themes loaded) is asked of the
 * worker, and the answer held shows until the new one comes, a moment later. With nothing held yet for this opening
 * (the surface's first showing), for a state the editor's store does not hold, or when the worker cannot answer, the
 * answer is `compute(state)` here, as it was before: never a blank or a zero standing in for one not yet known.
 */
export function useProjectAnswer<Output>(
  query: ProjectQuery<void, Output>,
  state: ProjectState,
  compute: (state: ProjectState) => Output,
  walk: PerfWalk
): Output;
/** With no project (a panel's render before it has one), no answer. */
export function useProjectAnswer<Output>(
  query: ProjectQuery<void, Output>,
  state: ProjectState | null,
  compute: (state: ProjectState) => Output,
  walk: PerfWalk
): Output | undefined;
export function useProjectAnswer<Output>(
  query: ProjectQuery<void, Output>,
  state: ProjectState | null,
  compute: (state: ProjectState) => Output,
  walk: PerfWalk
): Output | undefined {
  // A reload of the theme catalogue (#3781) changes no state, but the answer is read with the themes it brings.
  useStore((s) => s.packs);
  const packs = packsGeneration();
  const live = liveKey();
  const key: AnswerKey | null = live && state && live.state === state && live.packs === packs ? live : null;
  const held = useRef<Held<Output> | null>(null);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const work = (s: ProjectState): Held<Output> => ({
    opening: key?.opening ?? null,
    state: s,
    packs,
    value: perfTimed(walk, () => compute(s))
  });

  let h = state ? held.current : null;
  const exact = !!h && h.state === state && h.packs === packs;
  // Another state of the same opening: shown while the worker works out this one's.
  const showable = exact || (!!h && !!key && h.opening === key.opening);
  if (state && !showable) h = held.current = work(state);

  useEffect(() => {
    if (!key) return;
    const now = held.current;
    if (now && now.state === key.state && now.packs === key.packs) return;
    const ask = new AbortController();
    void askFor(source, query, key, ask.signal).then((outcome) => {
      if (!outcome || ask.signal.aborted) return;
      held.current = 'value' in outcome ? { ...key, value: outcome.value } : work(key.state);
      rerender();
    });
    return () => ask.abort();
    // The key is the state, the opening and the themes; `query` and `compute` are the surface's own, fixed for it.
  }, [key?.opening, key?.state, key?.packs]); // eslint-disable-line react-hooks/exhaustive-deps

  return h?.value;
}
