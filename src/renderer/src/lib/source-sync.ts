/**
 * The one sync of an external source under way in this editor (#3064), whoever asked for it: the note under a synced
 * collection's head, the collection's menu, or the toast a saved source's settings leave. It is kept in the store's
 * `sourceSyncing`, so Content says it is syncing however it was started, and what it changed is said once, only in the
 * project it was asked in.
 */
import type { SourceDoc } from '@shared/types';
import { sourceFingerprint } from '@shared/sources';
import { api, dismissToast, getState, setState, toast, toastWithId, type Toast } from '../store';
import { syncSummary } from './sources';

/** The failure toast each source's last sync left, so a later sync of that source takes it down (#3149). */
const failures = new Map<string, number>();

/** Sync source `sourceId` into collection `collectionId` now, and say what changed. One sync at a time. */
export async function syncSourceNow(collectionId: string, sourceId: string, name: string): Promise<void> {
  const opening = getState().snapshot?.workspaceKey;
  // One at a time in a project: a sync of a project closed since, still ending, holds no other project back.
  if (!opening || getState().sourceSyncing?.opening === opening) return;
  const run = { opening, collectionId, sourceId };
  const earlier = failures.get(sourceId);
  if (earlier !== undefined) dismissToast(earlier);
  failures.delete(sourceId);
  setState({ sourceSyncing: run });
  let r: Awaited<ReturnType<typeof api.project.syncSource>>;
  try {
    r = await api.project.syncSource(sourceId, opening).catch((e: Error) => ({ ok: false as const, message: e.message }));
  } finally {
    // Only this run's own slot is cleared: never one a later sync holds.
    if (getState().sourceSyncing === run) setState({ sourceSyncing: null });
  }
  // Said only in the project it was asked in, never into another opened since.
  if (getState().snapshot?.workspaceKey !== opening) return;
  if (r.ok) toast(syncSummary(name, r), 'info');
  else failures.set(sourceId, toastWithId(r.message, 'error'));
}

/**
 * The Sync now a saved source's toast offers: it syncs only while the project it was saved in is open, and the source
 * there still has the settings saved, for the same collection (not detached, changed since, nor replaced).
 */
export function syncSavedAction(saved: SourceDoc, opening: string): Toast['action'] {
  const print = sourceFingerprint(saved);
  return {
    label: 'Sync now',
    opening,
    run: () => {
      const s = getState().snapshot;
      const now =
        s?.workspaceKey === opening && !s.readOnly && s.state.sources && Object.hasOwn(s.state.sources, saved.id)
          ? s.state.sources[saved.id]
          : undefined;
      if (!now || sourceFingerprint(now) !== print) return;
      if (getState().sourceSyncing?.opening === opening)
        return toast(`Another collection is syncing: sync “${now.name}” from its note once that is done.`, 'info');
      void syncSourceNow(now.collectionId, now.id, now.name);
    }
  };
}
