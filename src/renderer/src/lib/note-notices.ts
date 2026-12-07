import type { LiveNote, NotesChangedEvent } from '@shared/live/notes';
import { dismissToast, getState, setState, toastWithId } from '../store';
import { distinctNames, hasRoom, liveFor, namesOf } from './live-session';

/**
 * The host's notice that a live session's guest left a note (#4038), for a host working with Notes & tasks closed. Only
 * the main process saying a guest just added one brings it, never notes being read or changed. Notes arriving while it
 * still shows join it, so a burst is one notice that counts them.
 */

/** The most of a note the notice quotes, in characters, ellipsis included. */
const PREVIEW_MAX = 60;

function preview(text: string): string {
  // By what is read as one character, so a joined emoji is never cut into another.
  const chars = Array.from(new Intl.Segmenter().segment(text), (c) => c.segment);
  if (chars.length <= PREVIEW_MAX) return text;
  const cut = chars.slice(0, PREVIEW_MAX - 1).join('');
  return `${cut.trimEnd()}…`;
}

/** A note the notice is about, and its author as the notice names them. */
type Said = { note: LiveNote; guestId: string; name: string };

function wording(said: readonly Said[]): string {
  if (said.length === 1) return `${said[0].name} left a note: “${preview(said[0].note.text)}”`;
  // One name for each guest, not for each spelling: two going by one name are two.
  const names = new Map(said.map((x) => [x.guestId, x.name]));
  return `${said.length} new notes from ${namesOf([...names.values()])}`;
}

export function noteNotices() {
  /** The notice last shown, what it is about and the session that was said in. */
  let shown: { toast: number; said: Said[]; runId: string } | null = null;
  const dismiss = () => {
    if (!shown) return;
    const { toast } = shown;
    // Forgotten first: dismissing changes the store, which can call back in here.
    shown = null;
    // Retired too, so one the pointer or focus is holding on screen goes as well.
    setState({ guestNotesRetired: toast });
    dismissToast(toast);
  };
  return {
    dismiss,
    /** A guest left a note, one of `notes`: say so, while there is a session and Notes & tasks is closed. */
    arrived(notes: readonly LiveNote[], { noteId, guestId }: NonNullable<NotesChangedEvent['added']>) {
      const note = notes.find((n) => n.id === noteId);
      const s = getState();
      if (!note || note.resolved || note.authorRole === 'host') return;
      const live = liveFor(s.live, s.snapshot?.workspaceKey);
      if (s.notesOpen || !hasRoom(live)) return;
      const before = shown?.runId === live.runId && s.toasts.some((t) => t.id === shown!.toast) ? shown.said : [];
      const still = before.flatMap((x) => {
        const now = notes.find((n) => n.id === x.note.id);
        return now && !now.resolved ? [{ ...x, note: now }] : [];
      });
      // Named as Share names them now ("Ann (2)"), all from one reading of the roster so no two read alike. One who
      // has left keeps the name the notice gave them, and it stays theirs.
      const here = new Set(live.participants.map((p) => p.guestId));
      const names = distinctNames(
        live.participants,
        still.filter((x) => !here.has(x.guestId)).map((x) => x.name)
      );
      const newest = { note, guestId, name: still.find((x) => x.guestId === guestId)?.name ?? note.authorName };
      const about = [newest, ...still].map((x) => ({ ...x, name: names.get(x.guestId) ?? x.name }));
      dismiss();
      const id = toastWithId(wording(about), 'info');
      setState({ toasts: getState().toasts.map((t) => (t.id === id ? { ...t, guestNotes: true as const } : t)) });
      shown = { toast: id, said: about, runId: live.runId };
    }
  };
}
