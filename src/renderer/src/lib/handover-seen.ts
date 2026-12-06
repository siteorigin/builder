/**
 * Which handover notes (#2406) have been seen on this computer: written here, or shown here as the welcome card. Kept
 * in this app's own storage, never in the project, so a project handed on (a ZIP file, a copied folder) greets its
 * recipient once, and never greets its author with their own note. A note is known by its text's key
 * (handoverNoteKey), so the same note in a copy of the project is not shown again, and a rewritten one is.
 */
import { handoverNoteKey, handoverPublication, handoverSeenText } from '@shared/handover-note';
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
  rememberKey(key);
}

function rememberKey(key: string): void {
  const keys = seenKeys().filter((k) => k !== key);
  keys.push(key);
  try {
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify(keys.slice(-MAX_SEEN)));
  } catch {
    // Storage full or unavailable: the card may be shown again, which is all that is lost.
  }
}

/** Remember `doc` as seen here: its note, and where it says the site is published (#2655). */
export function markHandoverDocSeen(doc: ProjectHandoverDoc | undefined): void {
  const text = handoverSeenText(doc);
  if (text.trim()) rememberKey(handoverNoteKey(text));
}

/** Whether `doc` is one to greet the author with: it holds a note or a published site, not yet seen here. */
export function handoverUnseen(doc: ProjectHandoverDoc | undefined): boolean {
  const text = handoverSeenText(doc);
  return !!(text.trim() || handoverPublication(doc)) && !seenKeys().includes(handoverNoteKey(text));
}

/**
 * The welcome card a project opening on this computer shows (#2406): its note, when it has one not seen here, and the
 * opening is the author's own project (not a live session's) with no other dialog up. Null otherwise.
 */
export function handoverCardOnOpen(
  snap: { workspaceKey: string; state: { handover?: ProjectHandoverDoc } },
  opts: { remote: boolean; dialogOpen: boolean }
): { kind: 'handover'; opening: string } | null {
  if (opts.remote || opts.dialogOpen || !handoverUnseen(snap.state.handover)) return null;
  return { kind: 'handover', opening: snap.workspaceKey };
}
