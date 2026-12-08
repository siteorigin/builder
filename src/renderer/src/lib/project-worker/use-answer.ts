import { useEffect, useRef, useState } from 'react';
import { packsGeneration } from '@catalogue/index';
import type { ProjectState } from '@shared/types';
import { getState } from '../../store';
import { ProjectQueryError } from './bridge';
import { projectWorker } from './index';
import type { ProjectQuery } from './protocol';

/**
 * The project an answer of the project worker is about: the state, revision and opening the editor held when the
 * question was asked, and the themes it had loaded. An answer is the project's only while all of it still is.
 */
export interface AskedOf {
  state: ProjectState;
  revision: number;
  workspaceKey: string;
  packs: number;
}

/** The project the editor holds now, or null when none is open. */
export function askedOfNow(): AskedOf | null {
  const s = getState().snapshot;
  return s?.workspaceKey ? { state: s.state, revision: s.revision, workspaceKey: s.workspaceKey, packs: packsGeneration() } : null;
}

/** Whether `a` and `b` are the same project, as an answer reads it. */
export const sameProject = (a: Omit<AskedOf, 'packs'> | null | undefined, b: Omit<AskedOf, 'packs'> | null | undefined): boolean =>
  !!a && !!b && a.state === b.state && a.revision === b.revision && a.workspaceKey === b.workspaceKey;

/** Whether the editor still holds the project `of` names, its themes included. */
export const stillHeld = (of: AskedOf | null | undefined): boolean => {
  const now = askedOfNow();
  return !!of && sameProject(of, now) && of.packs === now!.packs;
};

/** An answer, or why there is none, for the question `key` named, of the project `of`. */
export type ProjectAnswer<Input, Output> = { key: string; input: Input; of: AskedOf } & (
  | { value: Output; failed?: undefined }
  | { value?: undefined; failed: string }
);

/**
 * The project worker's answer to `query` for `input` (#4299), asked again whenever `key` or the project shown (`shown`,
 * as the render read it) changes, the question before cancelled. The last answer stays until the next comes, so a
 * surface can keep showing it while it waits; whether it is the answer to the question asked now is the caller's to
 * check (`key`, and `sameProject` with the project it shows). An answer is taken only while the editor still holds the
 * very project it was asked of: one asked as the project changed is asked again. `input` null asks nothing.
 * `retry` asks again after a failure.
 */
export function useProjectAnswer<Input, Output>(
  query: ProjectQuery<Input, Output>,
  input: Input | null,
  key: string,
  shown: Omit<AskedOf, 'packs'> | null
): [ProjectAnswer<Input, Output> | null, () => void] {
  const [answer, setAnswer] = useState<ProjectAnswer<Input, Output> | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Read when the question is asked: `key` says when it changes.
  const inputRef = useRef(input);
  inputRef.current = input;
  const asking = input !== null;
  useEffect(() => {
    const asked = inputRef.current;
    if (asked === null || !shown) return;
    const of = askedOfNow();
    // The store has moved on since this render: the render it brings asks again.
    if (!of || !sameProject(of, shown)) return;
    const control = new AbortController();
    projectWorker.ask(query, asked, { signal: control.signal }).then(
      (value) => {
        if (control.signal.aborted) return;
        // The editor moved on as the answer came: the render that brings it asks again, and a change of themes alone here.
        if (!stillHeld(of)) return void (sameProject(of, askedOfNow()) && setAttempt((n) => n + 1));
        setAnswer({ key, input: asked, of, value });
      },
      (e: unknown) => {
        if (control.signal.aborted) return;
        if (e instanceof ProjectQueryError && e.reason === 'stale') return void setAttempt((n) => n + 1);
        // Closed: the dialog goes with the project.
        if (e instanceof ProjectQueryError && e.reason === 'closed') return;
        setAnswer({ key, input: asked, of, failed: e instanceof Error ? e.message : String(e) });
      }
    );
    return () => control.abort();
    // `shown`'s parts, not the object a render makes of them.
  }, [query, asking, key, shown?.state, shown?.revision, shown?.workspaceKey, attempt]);
  return [answer, () => setAttempt((n) => n + 1)];
}
