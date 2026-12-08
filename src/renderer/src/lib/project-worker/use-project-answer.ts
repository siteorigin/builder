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

/** A surface's answer: none while the first is worked out, and whether it is the project's as it stands now. */
export interface ProjectAnswer<Output> {
  value: Output | undefined;
  /** False while the answer shown is an earlier state's (or there is none yet) and the worker works out this one's. */
  current: boolean;
}

/**
 * `query`'s answer for `state`, worked out by the editor's project worker (#4301) so a walk of the whole site never
 * holds up the editor, whether the surface is first shown or the project is being edited.
 *
 * Each change of the open project (or of the themes loaded) is asked of the worker. The answer held shows until the new
 * one comes, a moment later, marked not current; on the surface's first showing there is none until then. The editor
 * works the answer out itself, as before, only for a state its store does not hold (a test's, a panel's own) with no
 * answer held for the project open, and when the worker cannot answer.
 */
export function useProjectAnswer<Output>(
  query: ProjectQuery<void, Output>,
  state: ProjectState | null,
  compute: (state: ProjectState) => Output,
  walk: PerfWalk
): ProjectAnswer<Output> {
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
  let exact = !!h && h.state === state && h.packs === packs && (!key || h.opening === key.opening);
  // An answer for the project open, while its next is worked out; also what a hidden panel's held-back state shows.
  const sameOpening = !!h && !!live && h.opening === live.opening;
  if (state && !exact && !sameOpening) {
    if (key) h = null;
    else {
      h = held.current = work(state);
      exact = true;
    }
  }


  useEffect(() => {
    if (!key) return;
    const now = held.current;
    if (now && now.opening === key.opening && now.state === key.state && now.packs === key.packs) return;
    const ask = new AbortController();
    void askFor(source, query, key, ask.signal).then((outcome) => {
      if (!outcome || ask.signal.aborted) return;
      held.current = 'value' in outcome ? { ...key, value: outcome.value } : work(key.state);
      rerender();
    });
    return () => ask.abort();
    // The key is the state, the opening and the themes; `query` and `compute` are the surface's own, fixed for it.
  }, [key?.opening, key?.state, key?.packs]); // eslint-disable-line react-hooks/exhaustive-deps

  return { value: h?.value, current: exact };
}
