/**
 * The one sync of an external source under way in this editor (#3064), whoever asked for it: the note under a synced
 * collection's head, the collection's menu, or the toast a saved source's settings leave. It is kept in the store's
 * `sourceSyncing`, so Content says it is syncing however it was started, and what it changed is said once, only in the
 * project it was asked in.
 */
import type { SourceDoc } from '@shared/types';
import { sourceFingerprint, syncCooldownMessage } from '@shared/sources';
import { useEffect, useState } from 'react';
import { api, dismissToast, getState, setState, toast, toastWithId, useStore, type Toast } from '../store';
import { syncSummary } from './sources';

/** Keep when source `sourceId` may be synced again from project opening `opening` (#4558), as the main process said. */
function keepCooldown(opening: string, sourceId: string, until: number | undefined) {
  if (until === undefined || !Number.isFinite(until)) return;
  const all = getState().sourceSyncCooldowns;
  const now = Date.now();
  // Only cooldowns still running are kept: one from an opening closed since never holds a source back.
  const kept = Object.fromEntries(Object.entries(all).filter(([id, c]) => id !== sourceId && c.until > now));
  setState({ sourceSyncCooldowns: { ...kept, [sourceId]: { opening, until } } });
}

/**
 * The whole seconds left before source `sourceId` may be synced from the editor again (#4558), counting down once a
 * second while there are any: 0 once it may. The timer goes when the cooldown ends, the source or opening changes, or
 * the component goes.
 */
export function useSyncCooldown(sourceId: string | undefined): number {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const cooldown = useStore((s) =>
    sourceId && Object.hasOwn(s.sourceSyncCooldowns, sourceId) ? s.sourceSyncCooldowns[sourceId] : undefined
  );
  const until = cooldown && cooldown.opening === opening ? cooldown.until : 0;
  const left = () => Math.max(0, Math.ceil((until - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Each tick lands as a whole second runs out, so the last ends as the cooldown does.
    // One reading of the clock decides both what shows and whether to tick again, so it never stops on a second left.
    const tick = () => {
      const rest = until - Date.now();
      setSeconds(Math.max(0, Math.ceil(rest / 1000)));
      if (rest > 0) timer = setTimeout(tick, rest % 1000 || 1000);
    };
    tick();
    return () => clearTimeout(timer);
    // `left` reads only `until`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [until]);
  return seconds;
}

/** The failure toast each source's last sync left, so a later sync of that source takes it down (#3149). */
const failures = new Map<string, number>();

/** Sync source `sourceId` into collection `collectionId` now, and say what changed. One sync at a time. */
export async function syncSourceNow(collectionId: string, sourceId: string, name: string): Promise<void> {
  const opening = getState().snapshot?.workspaceKey;
  // One at a time in a project: a sync of a project closed since, still ending, holds no other project back.
  if (!opening || getState().sourceSyncing?.opening === opening) return;
  // Not again so soon (#4558): said, and the source is not asked, nor its failure's toast taken down.
  const cooldown = Object.hasOwn(getState().sourceSyncCooldowns, sourceId) ? getState().sourceSyncCooldowns[sourceId] : undefined;
  if (cooldown && cooldown.opening === opening && cooldown.until > Date.now())
    return void toast(syncCooldownMessage(name, (cooldown.until - Date.now()) / 1000), 'info');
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
  keepCooldown(opening, sourceId, r.cooldownUntil);
  // Said only in the project it was asked in, never into another opened since.
  if (getState().snapshot?.workspaceKey !== opening) return;
  if (r.ok) toast(syncSummary(name, r), 'info');
  // Not synced again so soon (#4558): nothing failed, so the source's failure, if any, stays as it was said.
  else if (r.code === 'cooldown') toast(r.message, 'info');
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
