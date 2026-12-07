import type { LiveNote } from '@shared/live/notes';
import { dismissToast, getState, setState, toastWithId } from '../store';
import { hasRoom, liveFor } from './live-session';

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

function wording(notes: readonly LiveNote[]): string {
  if (notes.length === 1) return `${notes[0].authorName} left a note: “${preview(notes[0].text)}”`;
  // Counted without names: two guests may go by one name, which would read as one person's notes.
  return `${notes.length} new guest notes`;
}

export function noteNotices() {
  /** The notice last shown, the notes it is about and the session they were left in. */
  let shown: { toast: number; ids: string[]; runId: string } | null = null;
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
    /** A guest left the note `added`, one of `notes`: say so, while there is a session and Notes & tasks is closed. */
    arrived(notes: readonly LiveNote[], added: string) {
      const note = notes.find((n) => n.id === added);
      const s = getState();
      if (!note || note.resolved || note.authorRole === 'host') return;
      const live = liveFor(s.live, s.snapshot?.workspaceKey);
      if (s.notesOpen || !hasRoom(live)) return;
      const still = shown?.runId === live.runId && s.toasts.some((t) => t.id === shown!.toast) ? shown.ids : [];
      const about = [note, ...notes.filter((n) => still.includes(n.id) && !n.resolved)];
      dismiss();
      const id = toastWithId(wording(about), 'info');
      setState({ toasts: getState().toasts.map((t) => (t.id === id ? { ...t, guestNotes: true as const } : t)) });
      shown = { toast: id, ids: about.map((n) => n.id), runId: live.runId };
    }
  };
}
