import type { LiveNote } from '@shared/live/notes';
import { dismissToast, getState, setState, toastWithId } from '../store';
import { hasRoom, liveFor, namesOf } from './live-session';

/**
 * The host's notice that a live session's guest left a note (#4038), for a host working with Notes & tasks closed. Only
 * the main process saying a guest just added one brings it, never notes being read or changed. Notes arriving while it
 * still shows join it, so a burst is one notice that counts them.
 */

/** The most of a note the notice quotes, in characters, ellipsis included. */
const PREVIEW_MAX = 60;

function preview(text: string): string {
  const chars = [...text];
  if (chars.length <= PREVIEW_MAX) return text;
  const cut = chars.slice(0, PREVIEW_MAX - 1).join('');
  return `${cut.trimEnd()}…`;
}

function wording(notes: readonly LiveNote[]): string {
  if (notes.length === 1) return `${notes[0].authorName} left a note: “${preview(notes[0].text)}”`;
  return `${notes.length} new notes from ${namesOf([...new Set(notes.map((n) => n.authorName))])}`;
}

export function noteNotices() {
  /** The notice last shown, and the notes it is about. */
  let shown: { toast: number; ids: string[] } | null = null;
  const dismiss = () => {
    if (!shown) return;
    const { toast } = shown;
    // Forgotten first: dismissing changes the store, which can call back in here.
    shown = null;
    dismissToast(toast);
  };
  return {
    dismiss,
    /** A guest left the note `added`, one of `notes`: say so, while there is a session and Notes & tasks is closed. */
    arrived(notes: readonly LiveNote[], added: string) {
      const note = notes.find((n) => n.id === added);
      const s = getState();
      if (!note || note.resolved || note.authorRole === 'host') return;
      if (s.notesOpen || !hasRoom(liveFor(s.live, s.snapshot?.workspaceKey))) return;
      const still = shown && s.toasts.some((t) => t.id === shown!.toast) ? shown.ids : [];
      const about = [note, ...notes.filter((n) => still.includes(n.id) && !n.resolved)];
      dismiss();
      const id = toastWithId(wording(about), 'info');
      setState({ toasts: getState().toasts.map((t) => (t.id === id ? { ...t, guestNotes: true as const } : t)) });
      shown = { toast: id, ids: about.map((n) => n.id) };
    }
  };
}
