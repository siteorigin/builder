/**
 * The personal library (#372), listed for the project open now, for the panels that show it (Insert, Components): asked
 * for whenever the panel shows, and again after each change to the library or to the project's theme and its
 * installed components. Whether each would bring code depends on the theme, so a list is shown only for the opening
 * and the theme it was worked out for: never one asked for before another project opened.
 */
import { useEffect, useState } from 'react';
import type { SavedComponent } from '@shared/api';
import { api, useStore } from '../store';

export interface SavedLibrary {
  opening: string;
  theme: string;
  list: SavedComponent[];
}

const NONE: SavedComponent[] = [];

/** The library as last listed while `open`, and the saved components it holds for the project and theme shown now (none until then). */
export function useSavedLibrary(open: boolean): { library: SavedLibrary | null; saved: SavedComponent[] } {
  const snap = useStore((s) => s.snapshot);
  const opening = snap?.workspaceKey;
  const themeKey = snap ? JSON.stringify([snap.state.site.themeId, snap.state.themeLock]) : '';
  const libraryVersion = useStore((s) => s.libraryVersion);
  const [library, setLibrary] = useState<SavedLibrary | null>(null);
  useEffect(() => {
    if (!open || !opening) return;
    let live = true;
    api.project.savedComponents(opening).then(
      (list) => live && setLibrary({ opening, theme: themeKey, list }),
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [open, opening, themeKey, libraryVersion]);
  const saved = library && library.opening === opening && library.theme === themeKey ? library.list : NONE;
  return { library, saved };
}
