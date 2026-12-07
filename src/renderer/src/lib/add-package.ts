/**
 * Adding a package the code imports and the project lacks, from the problem that says so (#4633): a Developer-mode
 * quick action that adds it in place, as Packages does, so the code being written stays open and unsaved work is kept.
 */
import { useState } from 'react';
import { api, useStore } from '../store';

/** A package being added, or what came of it. */
export type AddingPackage = { name: string; working: boolean; ok?: boolean; message?: string };

export interface AddPackage {
  /** Whether a package can be added from here: Developer mode is on and the project open can be changed. */
  can: boolean;
  adding: AddingPackage | null;
  add: (name: string) => Promise<boolean>;
}

/** The quick action, with `onAdded` run once a package is added (the code is checked again). */
export function useAddPackage(onAdded?: () => void): AddPackage {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const can = useStore((s) => !!s.settings?.developerMode && !!s.snapshot && !s.snapshot.readOnly);
  const [adding, setAdding] = useState<AddingPackage | null>(null);
  const add = async (name: string) => {
    if (!opening || !can || adding?.working) return false;
    setAdding({ name, working: true });
    let ok = false;
    try {
      const r = await api.project.changePackage({ add: name }, opening);
      ok = r.ok;
      setAdding({ name, working: false, ok, message: r.message ?? (ok ? `Added “${name}”.` : 'Nothing was changed.') });
    } catch (e) {
      setAdding({ name, working: false, ok: false, message: (e as Error).message || String(e) });
    }
    if (ok) onAdded?.();
    return ok;
  };
  return { can: can && !!opening, adding, add };
}
