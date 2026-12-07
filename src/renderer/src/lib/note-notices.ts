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

/** A note the notice is about, and the guest who left it. */
type Said = { note: LiveNote; guestId: string };

/**
 * The notice's words. Authors are named as Share names them ("Ann (2)"), those who have left after those still there,
 * all in one pass so no two ever read alike.
 */
function wording(said: readonly Said[], participants: Parameters<typeof distinctNames>[0]): string {
  const here = new Set(participants.map((p) => p.guestId));
  const authors = new Map(said.map((x) => [x.guestId, x.note.authorName]));
  const gone = [...authors].filter(([id]) => !here.has(id)).map(([guestId, displayName]) => ({ guestId, displayName }));
  const names = distinctNames([...participants, ...gone]);
  // One name for each guest, not for each spelling: two going by one name are two.
  const named = [...authors.keys()].map((id) => names.get(id)!);
  if (said.length === 1) return `${named[0]} left a note: “${preview(said[0].note.text)}”`;
  return `${said.length} new notes from ${namesOf(named)}`;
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
      const about = [{ note, guestId }, ...still];
      dismiss();
      const id = toastWithId(wording(about, live.participants), 'info');
      setState({ toasts: getState().toasts.map((t) => (t.id === id ? { ...t, guestNotes: true as const } : t)) });
      shown = { toast: id, said: about, runId: live.runId };
    }
  };
}
