/**
 * Which handover notes (#2406) have been seen on this computer: written here, or shown here as the welcome card. Kept
 * in this app's own storage, never in the project, so a project handed on (a ZIP file, a copied folder) greets its
 * recipient once, and never greets its author with their own note. A note is known by its text's key
 * (handoverNoteKey), so the same note in a copy of the project is not shown again, and a rewritten one is.
 */
import { handoverNote, handoverNoteKey } from '@shared/handover-note';
import type { ProjectHandoverDoc } from '@shared/types';

const STORE_KEY = 'handover-notes-seen';
/**
 * The most notes remembered, the oldest forgotten first: far more than one computer will ever see (each is 28
 * characters), so an author's own note is never forgotten and shown to them as a welcome.
 */
const MAX_SEEN = 5000;

function seenKeys(): string[] {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** Remember `note` as seen here. Nothing is remembered for an empty note. */
export function markHandoverSeen(note: string): void {
  if (!note.trim()) return;
  const key = handoverNoteKey(note);
  const keys = seenKeys().filter((k) => k !== key);
  keys.push(key);
  try {
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify(keys.slice(-MAX_SEEN)));
  } catch {
    // Storage full or unavailable: the card may be shown again, which is all that is lost.
  }
}

/** Whether `doc`'s note is one to greet the author with: it holds a note, and that note has not been seen here. */
export function handoverUnseen(doc: ProjectHandoverDoc | undefined): boolean {
  const note = handoverNote(doc);
  return !!note.trim() && !seenKeys().includes(handoverNoteKey(note));
}

/**
 * The welcome card a project opening on this computer shows (#2406): its note, when it has one not seen here, and the
 * opening is the author's own project (not a live session's) with no other dialog up. Null otherwise.
 */
export function handoverCardOnOpen(snap: { workspaceKey: string; state: { handover?: ProjectHandoverDoc } }, opts: { remote: boolean; dialogOpen: boolean }): { kind: 'handover'; opening: string } | null {
  if (opts.remote || opts.dialogOpen || !handoverUnseen(snap.state.handover)) return null;
  return { kind: 'handover', opening: snap.workspaceKey };
}
