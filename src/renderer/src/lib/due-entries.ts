/**
 * Scheduled entries whose time has come (#5504), said once as a project opens: the site published to last doesn't have
 * them yet, and the next publish puts them there. The notice opens Publish, which says the same beside its button.
 */
import { useEffect } from 'react';
import { getState, toast, useStore } from '../store';
import { dueEntries, dueEntriesNotice } from './posts';
import { openPublishDialog } from './publish-changes';
import { isRemoteShell } from './remote-session';

/** The openings already told, so a status read again (or a new snapshot) never says it twice. */
const told = new Set<string>();

export function useDueEntriesNotice(opening: string | undefined): void {
  // Once the publish status is read: before that, what the last publish carried is not known.
  const statusRead = useStore((s) => s.snapshot?.publishStatus !== undefined);
  useEffect(() => {
    const s = getState();
    const snap = s.snapshot;
    if (!opening || !statusRead || !snap || snap.workspaceKey !== opening || told.has(opening)) return;
    told.add(opening);
    // Only whoever can publish the project is told: not a guest of a live session, nor a project open read-only.
    if (snap.readOnly || isRemoteShell(s)) return;
    const text = dueEntriesNotice(dueEntries(snap.state, snap.publishStatus));
    if (text) toast(text, 'info', { label: 'Publish…', run: () => openPublishDialog(), opening }, true);
  }, [opening, statusRead]);
}
