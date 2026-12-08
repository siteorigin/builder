/**
 * The open project's pinned notes (#770), moved out of the Controller (#3716): their store, the changes the host and a
 * live session's guests make to them, and the notes the assistant reads and adds.
 */
import { homedir } from 'node:os';
import type { ElementRef } from '@shared/types';
import { notePlaceLabel, notePreviewPaths } from '@shared/noteHandoff';
import { ProjectSession } from '../project/session';
import { MAX_MESSAGE_LENGTH } from '@shared/live/limits';
import type { RpcError } from '@shared/live/messages';
import { scrubHostPaths } from '@shared/live/snapshot';
import type { LiveNotesAnswer } from '../live/host';
import { makeNote, NoteMoves, notePlace, NotesStore, type NotesChange } from '../project/notes';
import {
  fitNotePlace,
  NOTE_DRAFT_SCHEMA,
  NOTE_ID_RE,
  type GuestNotes,
  type LiveNote,
  type LiveNoteResult,
  type LiveNotes,
  type NoteAuthorRole,
  type NoteDraft,
  type NotesChangedEvent
} from '@shared/live/notes';
import type { ControllerContext, Coordinators } from './context';

/** Why a read-only project's notes are not changed. */
const READ_ONLY_NOTES = 'This project is open read-only, so its notes can’t be changed.';

/** The open project's pinned notes, for the host, its guests and the assistant. */
export class PinnedNotes {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** The open project's pinned notes (#770), for the session they were read in. */
  notesStore: { session: ProjectSession; store: NotesStore } | null = null;

  /** The notes of the project open in the opening `key`, while it is not closing. */
  private notesIn(key: unknown): { session: ProjectSession; store: NotesStore } | null {
    const s = typeof key === 'string' ? this.peers.lifecycle.openedAs(key) : null;
    if (!s) return null;
    if (this.notesStore?.session !== s)
      this.notesStore = { session: s, store: new NotesStore(s.local('notes.json'), (fn) => s.whileOwner(fn)) };
    return this.notesStore;
  }

  /** The project's notes, newest first, in the opening `key`; null when that is not the project open. */
  async listNotes(key: unknown): Promise<LiveNotes | null> {
    const held = this.notesIn(key);
    if (!held) return null;
    const notes = await held.store.list().catch(() => null);
    return notes && this.notesHeld(key, held) ? { notes: [...notes], guestNotes: this.context.live.guestNotes } : null;
  }

  /**
   * The notes as a live session's guests read them (#2188): with where each is, in words, as the project names it now,
   * since a guest in the browser has none of the project to name it from.
   */
  async guestNotes(key: string): Promise<GuestNotes | null> {
    const held = this.notesIn(key);
    const notes = await this.listNotes(key);
    // Named from the project the notes were read from, while it is still the one open.
    if (!notes || !held || !this.notesHeld(key, held)) return null;
    const state = held.session.state;
    const places: Record<string, string> = {};
    for (const note of notes.notes) places[note.id] = fitNotePlace(notePlaceLabel(state, note));
    return { ...notes, places, paths: notePreviewPaths(state, notes.notes) };
  }

  /** Whether the notes read for an opening are still that opening's, and it is still the one open. */
  private notesHeld(key: unknown, held: { session: ProjectSession; store: NotesStore }): boolean {
    return this.notesStore === held && typeof key === 'string' && this.peers.lifecycle.openedAs(key) === held.session;
  }

  /** Leave a note of the host's own, in the opening `key`. */
  addNote(key: unknown, draft: unknown): Promise<LiveNoteResult> {
    const parsed = NOTE_DRAFT_SCHEMA.safeParse(draft);
    if (!parsed.success) return Promise.resolve({ ok: false, message: 'That note cannot be left.' });
    return this.hostNoteChange(key, (s, store) => this.addNoteTo(s, store, parsed.data, { name: 'Host', role: 'host' }));
  }

  resolveNote(key: unknown, id: unknown, resolved: unknown): Promise<LiveNoteResult> {
    if (typeof id !== 'string' || !NOTE_ID_RE.test(id) || typeof resolved !== 'boolean')
      return Promise.resolve({ ok: false, message: 'That note cannot be found.' });
    return this.hostNoteChange(key, (_s, store) => store.resolve(id, resolved));
  }

  /** Edit the text of a note the host wrote (#4036); a guest's note is never rewritten. */
  editNote(key: unknown, id: unknown, text: unknown): Promise<LiveNoteResult> {
    if (typeof id !== 'string' || !NOTE_ID_RE.test(id)) return Promise.resolve({ ok: false, message: 'That note cannot be found.' });
    return this.hostNoteChange(key, (_s, store) => store.edit(id, text));
  }

  /** Delete a note; `onlyResolved`, only while it is still resolved as the delete is made (Clear resolved, #4033). */
  deleteNote(key: unknown, id: unknown, onlyResolved?: unknown): Promise<LiveNoteResult> {
    if (typeof id !== 'string' || !NOTE_ID_RE.test(id)) return Promise.resolve({ ok: false, message: 'That note cannot be found.' });
    return this.hostNoteChange(key, (_s, store) => store.delete(id, undefined, onlyResolved === true));
  }

  /** A note on its page, checked against the project as it is now, then kept. */
  addNoteTo(
    s: ProjectSession,
    store: NotesStore,
    draft: NoteDraft,
    author: { name: string; role: NoteAuthorRole },
    authorize?: () => string | null
  ): Promise<NotesChange> {
    const place = notePlace(s.state, draft);
    if (typeof place === 'string') return Promise.resolve({ ok: false, message: place });
    const note = makeNote(draft, place, author);
    if (typeof note === 'string') return Promise.resolve({ ok: false, message: note });
    return store.add(note, authorize).then((r) => (r.ok && author.role !== 'host' ? { ...r, added: note.id } : r));
  }

  /** Make a change to the notes of the opening `key`; once it is kept, the editor and the session's guests are told. */
  private async noteChange(
    key: string,
    change: (s: ProjectSession, store: NotesStore, authorize?: () => string | null) => Promise<NotesChange>,
    authorize?: () => string | null
  ): Promise<NotesChange> {
    const held = this.notesIn(key);
    if (!held) return { ok: false, message: 'The project is not open.', unavailable: true };
    if (held.session.readOnly) return { ok: false, message: READ_ONLY_NOTES };
    const result = await change(held.session, held.store, authorize);
    if (result.ok && this.notesHeld(key, held)) this.notesChanged(result.notes, result.added);
    return result;
  }

  private async hostNoteChange(
    key: unknown,
    change: (s: ProjectSession, store: NotesStore) => Promise<NotesChange>
  ): Promise<LiveNoteResult> {
    if (typeof key !== 'string') return { ok: false, message: 'The project is not open.' };
    const result = await this.noteChange(key, change);
    return result.ok ? { ok: true, notes: { notes: [...result.notes], guestNotes: this.context.live.guestNotes } } : result;
  }

  /** A guest's change, as the live session checked it; asked again (`check`) as its turn comes and before it is written. */
  async guestNoteChange(
    key: string,
    check: () => RpcError | null,
    change: (s: ProjectSession, store: NotesStore, authorize: () => string | null) => Promise<NotesChange>
  ): Promise<LiveNotesAnswer> {
    let refusal: RpcError | null = null;
    const authorize = () => {
      refusal = check();
      return refusal?.message ?? null;
    };
    const dir = this.context.session?.dir;
    const result = await this.noteChange(key, (s, store, a) => change(s, store, a!), authorize);
    if (result.ok) return { ok: true, notes: { notes: [...result.notes], guestNotes: this.context.live.guestNotes } };
    // What went wrong, in the words a guest acts on: its access, the project, a moment's trouble, or the note itself.
    const failed: RpcError =
      refusal ??
      (result.message === READ_ONLY_NOTES
        ? { code: 'READ_ONLY', message: result.message, recoverable: false }
        : result.unavailable
          ? { code: 'UNAVAILABLE', message: result.message, recoverable: true }
          : { code: 'INVALID_ARGUMENT', message: result.message, recoverable: false });
    // Whatever a guest is told names nothing of this computer.
    return {
      ok: false,
      error: { ...failed, message: scrubHostPaths(failed.message, dir ? [dir, homedir()] : [homedir()]).slice(0, MAX_MESSAGE_LENGTH) }
    };
  }

  /** History's pending note moves (#2000), made in order, one drain at a time (NoteMoves). */
  private readonly noteMoves = new NoteMoves();

  /** Make the note changes History moves over AI steps carry (#2000), for the project open in `session`. */
  notesFollow(session: ProjectSession): Promise<void> {
    const key = this.peers.lifecycle.workspaceKey;
    return this.noteMoves.drain(
      session,
      (move) =>
        key
          ? this.noteChange(key, (_s, store) => store.applyChanges(move.changes, move.direction))
          : Promise.resolve({ ok: false, message: '', unavailable: true }),
      () => this.context.session === session && !!key && this.peers.lifecycle.workspaceKey === key && !session.readOnly
    );
  }

  /** The notes of the project open in `session` as last read, without reading them: null until they are (#4040). */
  notesKnown(session: ProjectSession): readonly LiveNote[] | null {
    return this.notesStore?.session === session ? this.notesStore.store.known() : null;
  }

  /** The open project's notes as an AI request reads them (#2000), newest first; null when they cannot be read. */
  async notesForAi(): Promise<LiveNote[] | null> {
    return this.peers.lifecycle.workspaceKey ? ((await this.listNotes(this.peers.lifecycle.workspaceKey))?.notes ?? null) : null;
  }

  /**
   * A note an AI request pins for the host (#2000), checked against the project as it is now; it is kept only with
   * the request's History step. Why not, when it cannot be one.
   */
  noteForAi(draft: { pageId: string; target: ElementRef | null; text: string }): LiveNote | string {
    const s = this.context.session;
    if (!s || s.readOnly) return s ? READ_ONLY_NOTES : 'The project is not open.';
    const place = notePlace(s.state, draft);
    return typeof place === 'string' ? place : makeNote(draft, place, { name: 'AI', role: 'host' });
  }

  /** The notes changed: the editor is sent them, and the live session's guests are told. */
  private notesChanged(notes: readonly LiveNote[], added?: string): void {
    this.context.send('notes:changed', {
      notes: [...notes],
      guestNotes: this.context.live.guestNotes,
      ...(added ? { added } : {})
    } satisfies NotesChangedEvent);
    this.context.live.notesChanged();
  }
}
