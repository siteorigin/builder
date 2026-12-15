/**
 * The one sync of an external source under way in this editor (#3064), whoever asked for it: the note under a synced
 * collection's head, the collection's menu, or the toast a saved source's settings leave. It is kept in the store's
 * `sourceSyncing`, so Content says it is syncing however it was started, and what it changed is said once, only in the
 * project it was asked in.
 */
import type { SourceDoc } from '@shared/types';
import { sourceFingerprint, syncCooldownMessage, withdrawnEntries } from '@shared/sources';
import { useEffect, useState } from 'react';
import type { SourceSyncResult, SourceWithdrawal } from '@shared/api';
import {
  api,
  confirmDialog,
  dismissToast,
  getState,
  setState,
  toast,
  toastWithId,
  useStore,
  withdrawConfirm,
  type ConfirmRequest,
  type Toast
} from '../store';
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

/** A source that sent no records (#6231): the question before its entries go, named so a project closing takes it back. */
const WITHDRAWAL_KEY = 'source-withdrawal';

/** What syncing source `name` into `collection` would take offline, for the author to allow (#6231). */
export function withdrawalQuestion(
  name: string,
  collection: string,
  w: SourceWithdrawal
): Omit<ConfirmRequest, 'resolve' | 'id' | 'remember'> {
  const deletes = w.removal === 'remove';
  const one = w.entries === 1;
  const more = w.entries - w.titles.length;
  const titles = [...w.titles.map((t) => `“${t}”`), ...(more > 0 ? [`${more} more`] : [])];
  const named = titles.length > 1 ? `${titles.slice(0, -1).join(', ')} and ${titles.at(-1)}` : titles[0];
  const live = w.published === w.entries ? (one ? 'It is' : 'They are') : `Of these, ${w.published} ${w.published === 1 ? 'is' : 'are'}`;
  return {
    title: deletes ? `Delete ${withdrawnEntries(w)}?` : `Take ${withdrawnEntries(w)} offline?`,
    body: `“${name}” answered, but sent no records. Nothing has changed yet.`,
    subject: collection,
    tone: deletes ? 'danger' : 'caution',
    icon: deletes ? 'delete' : 'warning',
    details: [
      {
        kind: 'lose',
        text: `${deletes ? `Deletes ${named}` : `Turns ${named} into ${one ? 'a draft' : 'drafts'}`}.${w.published ? ` ${live} published now, and ${w.published === 1 ? 'leaves' : 'leave'} the website when you next publish it.` : ''}`
      },
      { kind: 'risk', text: 'A changed filter or a problem at the source can look like this. If so, keep them and sync again later.' },
      {
        kind: 'note',
        text: `Undo doesn’t take back a sync. ${one ? 'It comes' : 'They come'} back if the source sends ${one ? 'its record' : 'their records'} again.`
      }
    ],
    confirmLabel: deletes ? (one ? 'Delete entry' : 'Delete entries') : one ? 'Make it a draft' : 'Make them drafts',
    cancelLabel: one ? 'Keep entry' : 'Keep entries',
    key: WITHDRAWAL_KEY
  };
}

/** Whether the author allows what a sync of `name` was held on (#6231): asked only while its project stays open. */
async function allowWithdrawal(opening: string, collectionId: string, name: string, w: SourceWithdrawal): Promise<boolean> {
  if (getState().snapshot?.workspaceKey !== opening) return false;
  const collections = getState().snapshot?.state.collections ?? {};
  const collection = Object.hasOwn(collections, collectionId) ? collections[collectionId].settings.name : name;
  const stop = useStore.subscribe((s) => void (s.snapshot?.workspaceKey !== opening && withdrawConfirm(WITHDRAWAL_KEY)));
  try {
    return (await confirmDialog(withdrawalQuestion(name, collection, w))) === true && getState().snapshot?.workspaceKey === opening;
  } finally {
    stop();
  }
}

/**
 * Sync source `sourceId` into collection `collectionId` now, and say what changed. One sync at a time. A source that
 * sent nothing, whose entries would all go, changes nothing until the author allows it (#6231).
 */
export async function syncSourceNow(collectionId: string, sourceId: string, name: string): Promise<void> {
  const opening = getState().snapshot?.workspaceKey;
  // One at a time in a project: a sync of a project closed since, still ending, holds no other project back.
  if (!opening || getState().sourceSyncing?.opening === opening) return;
  // Not again so soon (#4558): said, and the source is not asked, nor its failure's toast taken down.
  const cooldown = Object.hasOwn(getState().sourceSyncCooldowns, sourceId) ? getState().sourceSyncCooldowns[sourceId] : undefined;
  if (cooldown && cooldown.opening === opening && cooldown.until > Date.now())
    return void toast(syncCooldownMessage(name, (cooldown.until - Date.now()) / 1000), 'info');
  const earlier = failures.get(sourceId);
  if (earlier !== undefined) dismissToast(earlier);
  failures.delete(sourceId);
  const run = { opening, collectionId, sourceId };
  const ask = (...allow: [string?]): Promise<SourceSyncResult> =>
    api.project.syncSource(sourceId, opening, ...allow).catch((e: Error) => ({ ok: false as const, message: e.message }));
  setState({ sourceSyncing: run });
  let r: SourceSyncResult;
  try {
    r = await ask();
    keepCooldown(opening, sourceId, r.cooldownUntil);
    // Asked again when what would go is no longer what was allowed. The sync stays under way while it is asked, so no
    // other starts; kept, the collection's note says the source sent nothing and its entries are as they were.
    while (!r.ok && r.withdrawal) {
      if (!(await allowWithdrawal(opening, collectionId, name, r.withdrawal))) return;
      r = await ask(r.withdrawal.token);
      keepCooldown(opening, sourceId, r.cooldownUntil);
    }
  } finally {
    // Only this run's own slot is cleared: never one a later sync holds.
    if (getState().sourceSyncing === run) setState({ sourceSyncing: null });
  }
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
