/**
 * A page of the preview asks the editor before it reloads for a change (#6937, runtime/bridge/reload-hold.js). The
 * change can be one the editor has not heard of yet: its files reach the preview before its snapshot reaches the
 * editor. So the answer waits until the editor shows the project as it is in the main process, where a change counts
 * before any of its files is written.
 */
import { api, getState, useStore } from '../store';

/** How long the editor's snapshot is waited for: less than the page waits for its answer (ANSWER_MS in the bridge). */
const SNAPSHOT_MS = 6000;

/** Resolves once what the editor shows, its effects included, is the project as it is now. */
export async function caughtUp(): Promise<void> {
  const key = getState().snapshot?.workspaceKey;
  const revision = await api.project.revision().catch(() => null);
  /** The snapshot is there, or is another project's by now, which this revision says nothing about. */
  const there = () => {
    const now = getState().snapshot;
    return typeof revision !== 'number' || now?.workspaceKey !== key || (now?.revision ?? 0) >= revision;
  };
  if (!there())
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        off();
        resolve();
      };
      const off = useStore.subscribe(() => there() && done());
      const timer = setTimeout(done, SNAPSHOT_MS);
    });
  // The store renders, and runs the effects of that render, in the task that changed it: after it, they have run.
  await new Promise((resolve) => setTimeout(resolve));
}
