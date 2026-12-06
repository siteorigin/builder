import type { LiveNotes } from '@shared/live/notes';
import { api, getState, setState, useStore } from '../store';

/**
 * The shown project's pinned notes (#770), kept read for the toolbar's Notes & tasks (lib/notes.ts has what it does with
 * them). Apart from it so the app's first screen loads without the editor's code.
 */

/** Read the shown project's notes again now (the Notes popover opening), while they are followed. */
export function refreshNotes(): void {
  reload?.();
}
let reload: (() => void) | null = null;

/**
 * Keep the shown project's notes read: whenever another project (or another opening of it) is shown, and whenever
 * its notes change. Returns the unsubscriber.
 */
export function followNotes(): () => void {
  let opening: string | null = null;
  let asked = 0;
  const load = (key: string) => {
    const ask = ++asked;
    void api.notes
      .list(key)
      .then((notes) => {
        if (ask === asked && opening === key && notes) setState({ notes: { ...notes, opening: key } });
      })
      .catch(() => undefined);
  };
  const follow = (key: string | null) => {
    if (key === opening) return;
    opening = key;
    asked++;
    setState({ notes: null, notesOpen: false, notesFocusRequest: null });
    if (key) load(key);
  };
  const offChanged = api.on('notes:changed', (notes: LiveNotes) => {
    if (!opening) return;
    // Newer than any list still being read: that answer, when it comes, is not taken over this.
    asked++;
    setState({ notes: { ...notes, opening } });
  });
  const offStore = useStore.subscribe((s) => follow(s.snapshot?.workspaceKey ?? null));
  follow(getState().snapshot?.workspaceKey ?? null);
  const again = () => opening && load(opening);
  reload = again;
  return () => {
    offChanged();
    offStore();
    asked++;
    if (reload === again) reload = null;
  };
}

