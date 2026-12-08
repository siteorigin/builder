/**
 * Adding a package the code imports and the project lacks, from the problem that says so (#4633): a Developer-mode
 * quick action that adds it in place, as Packages does, so the code being written stays open and unsaved work is kept.
 */
import { useRef, useState } from 'react';
import { api, useStore } from '../store';
import { staleProjectIndex } from './project-index';

/** A package being added, or what came of it. */
export type AddingPackage = { name: string; working: boolean; ok?: boolean; message?: string };

export interface AddPackage {
  /** Whether a package can be added from here: Developer mode is on and the project open can be changed. */
  can: boolean;
  adding: AddingPackage | null;
  add: (name: string) => Promise<boolean>;
}

/** The quick action, with `onAdded` run once a package is added (the problems it settles go, the code is checked again). */
export function useAddPackage(onAdded?: (name: string) => void): AddPackage {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const can = useStore((s) => !!s.settings?.developerMode && !!s.snapshot && !s.snapshot.readOnly);
  const [adding, setAdding] = useState<AddingPackage | null>(null);
  // Held from the click, before React shows it: a second click meanwhile adds nothing more.
  const working = useRef(false);
  const add = async (name: string) => {
    if (!opening || !can || working.current) return false;
    working.current = true;
    setAdding({ name, working: true });
    let ok = false;
    try {
      // Worked out and applied as reviewed (#4634): the quick action is the author's own ask, so there is nothing to look over.
      const id = `add-package-${name}`;
      const reviewed = await api.project.reviewPackageChange({ add: name }, opening, id);
      const r = reviewed.ok && reviewed.review ? await api.project.applyPackageChange(opening, reviewed.review.token, id) : reviewed;
      ok = r.ok;
      setAdding({ name, working: false, ok, message: r.message ?? (ok ? `Added “${name}”.` : 'Nothing was changed.') });
    } catch (e) {
      setAdding({ name, working: false, ok: false, message: (e as Error).message || String(e) });
    } finally {
      working.current = false;
    }
    if (ok) {
      // The code editors' completions offer the packages package.json declares: they list them again.
      staleProjectIndex();
      onAdded?.(name);
    }
    return ok;
  };
  return { can: can && !!opening, adding, add };
}
