import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { ElementRef, ProjectState } from '@shared/types';
import { utf8Length } from '@shared/live/messages';
import { normalizeNoteText, NOTE_TEXT_MAX } from '@shared/live/note-text';
import {
  applyNoteChanges,
  MAX_NOTES,
  MAX_NOTES_BYTES,
  NOTE_SCHEMA,
  type LiveNote,
  type NoteAuthorRole,
  type NoteChange,
  type NoteDraft,
  type NotePlace
} from '@shared/live/notes';
import { noteTargetShown, placeAtPath } from '@shared/noteHandoff';
import { readRegularFile } from '../packs/files';
import { atomicWrite, toJson } from './fsutil';

/**
 * A project's pinned notes (#770), kept in its local state (`.siteorigin/notes.json`): never in the site's documents,
 * so no export or version carries them, and never anywhere but this computer. Read once, then kept; every change is
 * written whole, one at a time, and taken only once it is on disk.
 */

const FILE_SCHEMA = z.object({ notes: z.array(NOTE_SCHEMA).max(MAX_NOTES) }).strict();

/**
 * A change to the notes, or why it was not made (shown to whoever asked). `unavailable`: nothing was wrong with the
 * change; the notes could not be read or saved now.
 */
export type NotesChange = { ok: true; notes: readonly LiveNote[]; added?: string } | { ok: false; message: string; unavailable?: true };
/**
 * Asked as a change's turn comes, and again just before it is written: null while whoever asked may still make it, or
 * why not now (their access changed while it waited).
 */
export type NotesAuthorize = () => string | null;

export class NotesStore {
  private notes: readonly LiveNote[] | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  /**
   * `path` is the notes file; `whileOwner` runs a write only while this app still owns the project (the session's own
   * check), and says whether it ran.
   */
  constructor(
    readonly path: string,
    private readonly whileOwner: (fn: () => Promise<unknown>) => Promise<boolean>
  ) {}

  /** The notes as last read or kept, newest first; null until they are first read. */
  known(): readonly LiveNote[] | null {
    return this.notes;
  }

  /** The notes, newest first. A file that cannot be read is set aside, so the next note starts a new list. */
  list(): Promise<readonly LiveNote[]> {
    return this.turn(() => this.load());
  }

  /** Keep a new note, first in the list; refused once the project holds MAX_NOTES, or MAX_NOTES_BYTES of them. */
  add(note: LiveNote, authorize?: NotesAuthorize): Promise<NotesChange> {
    return this.change((notes) => {
      if (notes.length >= MAX_NOTES) return FULL;
      const next = [note, ...notes];
      return utf8Length(JSON.stringify(next)) > MAX_NOTES_BYTES ? FULL : next;
    }, authorize);
  }

  resolve(id: string, resolved: boolean, authorize?: NotesAuthorize): Promise<NotesChange> {
    return this.change(
      (notes) =>
        notes.some((n) => n.id === id) ? notes.map((n) => (n.id === id && n.resolved !== resolved ? { ...n, resolved } : n)) : GONE,
      authorize
    );
  }

  /**
   * Change a host's own note's text (#4036), in place: its id, place, width, author, date and resolved state stay. The
   * text is held to what a new note's is; a guest's note is never rewritten, nor is a change that would take the notes
   * past MAX_NOTES_BYTES. An unchanged text writes nothing.
   */
  edit(id: string, text: unknown, authorize?: NotesAuthorize): Promise<NotesChange> {
    const kept = normalizeNoteText(text);
    if (!kept) return Promise.resolve({ ok: false, message: noteTextRefusal(text) });
    return this.change((notes) => {
      const note = notes.find((n) => n.id === id);
      if (!note) return GONE;
      if (note.authorRole !== 'host') return 'A note a guest wrote can’t be edited.';
      if (note.text === kept) return notes;
      const next = notes.map((n) => (n === note ? { ...n, text: kept } : n));
      // Held to the cap, or to where the list already is when reopening notes has taken it a byte a note past it, so a
      // note can always be shortened. Counted in bytes: a longer text in fewer characters (an emoji) can be larger.
      return utf8Length(JSON.stringify(next)) > Math.max(MAX_NOTES_BYTES, utf8Length(JSON.stringify(notes)))
        ? 'This edit would make the project’s notes too large. Shorten the note and try again.'
        : next;
    }, authorize);
  }

  /**
   * Delete a note. `onlyResolved` (Clear resolved, #4033): only while it is still resolved as its turn comes, so a note
   * reopened since, or already gone, is left as it is, and that is no refusal.
   */
  delete(id: string, authorize?: NotesAuthorize, onlyResolved = false): Promise<NotesChange> {
    return this.change((notes) => {
      const note = notes.find((n) => n.id === id);
      if (onlyResolved && !note?.resolved) return notes;
      return note ? notes.filter((n) => n !== note) : GONE;
    }, authorize);
  }

  /**
   * Make an AI request's changes to the notes (#2000), or take them back, as its History step is kept, undone or
   * redone (applyNoteChanges): a note changed since by someone else stays as it is.
   */
  applyChanges(changes: readonly NoteChange[], direction: 'forward' | 'back'): Promise<NotesChange> {
    return this.change((notes) => {
      const next = applyNoteChanges(notes, changes, direction);
      return next.length > notes.length && utf8Length(JSON.stringify(next)) > MAX_NOTES_BYTES ? FULL : next;
    });
  }

  /** One change at a time, against the notes as the last one left them; nothing is kept that did not reach the disk. */
  private change(
    next: (notes: readonly LiveNote[]) => readonly LiveNote[] | string,
    authorize: NotesAuthorize = () => null
  ): Promise<NotesChange> {
    return this.turn(async (): Promise<NotesChange> => {
      const refused = authorize();
      if (refused) return { ok: false, message: refused };
      const notes = await this.load();
      await this.ownFolder();
      const changed = next(notes);
      if (typeof changed === 'string') return { ok: false, message: changed };
      // Nothing to write: resolving a note already resolved.
      if (changed.length === notes.length && changed.every((n, i) => n === notes[i])) return { ok: true, notes };
      let late: string | null = null;
      let replaced = false;
      try {
        const ran = await this.whileOwner(async () => {
          // Asked again with the project's lock held, the new file written and about to take the old one's place:
          // access taken away at any moment before then lands nothing, nor while a rename Windows refused waits to be
          // tried again.
          const stillAllowed = async () => {
            late = authorize();
            return !late;
          };
          replaced = await atomicWrite(this.path, toJson({ notes: changed }), { beforeReplace: stillAllowed, retryCheck: stillAllowed });
        });
        if (late) return { ok: false, message: late };
        if (!ran || !replaced) return { ok: false, message: 'The project’s notes can’t be saved right now.', unavailable: true };
      } catch (e) {
        // The file may or may not have been replaced: it is read again before the next change, never written over
        // from what was kept before.
        this.notes = null;
        throw e;
      }
      this.notes = changed;
      return { ok: true, notes: changed };
    }).catch((e: unknown): NotesChange => ({
      ok: false,
      message: `The project’s notes could not be saved: ${e instanceof Error ? e.message : String(e)}`,
      unavailable: true
    }));
  }

  /**
   * The notes' folder is the project's own: a `.siteorigin` that is a link (to another project's, say) is never read
   * or written through, so nothing of another project's notes reaches this one's guests.
   */
  private async ownFolder(): Promise<void> {
    const dir = await fs.lstat(dirname(this.path)).catch(() => null);
    if (dir && !dir.isDirectory()) throw new Error('The project’s local folder is not a plain folder, so its notes are not read.');
  }

  /** Whether what is at the notes' path is no file of notes at all: a link, something other than a file, or too large. */
  private async notNotes(): Promise<boolean> {
    const at = await fs.lstat(this.path).catch(() => null);
    return !!at && (!at.isFile() || at.size > MAX_FILE_BYTES);
  }

  private turn<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * The notes on disk: none while there is no file. A file that is not one this app wrote (a link, too large, not the
   * notes' shape) is set aside, kept for whoever wants it back, and the list starts again; one that cannot be set aside
   * is never taken for an empty list, so nothing is written over it.
   */
  private async load(): Promise<readonly LiveNote[]> {
    if (this.notes) return this.notes;
    await this.ownFolder();
    let text: string | null = null;
    let parsed: readonly LiveNote[] | null = null;
    try {
      // A plain file only, never followed through a link to someone else's: what is read is shown to guests.
      text = (await readRegularFile(this.path, MAX_FILE_BYTES)).toString('utf8');
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // None yet. Not kept as an empty list: a file put back meanwhile (by a sync, say) is read before the next change.
      if (code === 'ENOENT') return [];
      // A file that cannot be read now (its permissions, the disk) is left where it is, and so is one replaced while
      // it was read; only one that is not the notes at all (a link, too large, not a plain file) is set aside below.
      if (code || !(await this.notNotes())) throw e;
    }
    if (text !== null) {
      try {
        const read = FILE_SCHEMA.safeParse(JSON.parse(text));
        // Held to what a change may leave, so the list always fits in a guest's answer.
        // Reopening a resolved note adds a byte to it, so a list that reached the cap can grow past it by one a note.
        parsed = read.success && utf8Length(JSON.stringify(read.data.notes)) <= MAX_NOTES_BYTES + MAX_NOTES ? read.data.notes : null;
      } catch {
        parsed = null;
      }
    }
    if (parsed) return (this.notes = parsed);
    const aside = `${this.path.replace(/\.json$/, '')}-unreadable-${Date.now()}.json`;
    const moved = await this.whileOwner(() => fs.rename(this.path, aside)).catch(() => false);
    if (!moved) throw new Error('The project’s notes file could not be read.');
    return (this.notes = []);
  }
}

/** A History move's note changes still to make (ProjectSession's PendingNotes). */
export interface NoteMove {
  id: string;
  changes: NoteChange[];
  direction: 'forward' | 'back';
}

/**
 * Makes the note changes History moves over AI steps carry (#2000), then lets them go from History's record of what
 * is pending. That record is the queue, drained in order and one drain at a time, so a later move never overtakes an
 * earlier one; a move whose notes cannot be saved now holds back every move after it, for the next drain or reopening
 * to finish. A record that is not one this app wrote is let go of without being made.
 */
export class NoteMoves {
  private chain: Promise<void> = Promise.resolve();

  drain(
    history: { notesPending(): NoteMove[]; notesPendingUnreadable(): string[]; notesApplied(ids: readonly string[]): Promise<void> },
    apply: (move: NoteMove) => Promise<NotesChange>,
    current: () => boolean
  ): Promise<void> {
    const run = async () => {
      if (!current()) return;
      const done = history.notesPendingUnreadable();
      for (const move of history.notesPending()) {
        const result = await apply(move).catch((): NotesChange => ({ ok: false, message: '', unavailable: true }));
        if (!result.ok && result.unavailable) break;
        done.push(move.id);
      }
      if (done.length && current()) await history.notesApplied(done).catch(() => undefined);
    };
    return (this.chain = this.chain.then(run, run));
  }
}

/** Why a note's text is not one a note can hold. */
function noteTextRefusal(raw: unknown): string {
  return typeof raw === 'string' && raw.trim()
    ? `A note can be at most ${NOTE_TEXT_MAX} characters, with no control characters.`
    : 'Write something in the note first.';
}

const GONE = 'That note has already been deleted.';
/** The most the file may hold as it is written (indented), well past what MAX_NOTES_BYTES of notes takes. */
const MAX_FILE_BYTES = MAX_NOTES_BYTES * 2;
const FULL = 'This project has as many notes as it can keep. Delete some before adding more.';

/**
 * Where a note is: the page named, with the element it is pinned to; or for an address the preview showed (its query
 * and a trailing slash or none aside), whatever the site has there, as its website gives it out: a page, a
 * collection's entry, or its index or one of the index's later pages or archives, which are all the index's (#2186).
 * An element is kept only on its page, or in the shared header or footer it shows, and never on a collection's page,
 * which has none of the project's own elements. A collection's entry named by the editor that shows it (#4035) is
 * kept whatever its address, draft or none. Why not, when the place is none the project has.
 */
export function notePlace(state: ProjectState, draft: NoteDraft): NotePlace | string {
  const target = draft.target ?? null;
  const { collectionId, entryId } = draft;
  if (entryId !== undefined) {
    const collection =
      collectionId !== undefined && Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
    if (!collection || collectionId === undefined || !Object.hasOwn(collection.entries, entryId))
      return 'That entry is no longer in the site.';
    if (target) return 'A note on a collection’s entry cannot be pinned to something on it.';
    return { collectionId, entryId, target: null };
  }
  if (draft.pageId === undefined) {
    const at = draft.previewPath !== undefined ? placeAtPath(state, draft.previewPath) : undefined;
    if (!at) return 'Notes can be left on the site’s pages, and this is not one of them.';
    if ('collectionId' in at) return target ? 'A note on a collection’s page cannot be pinned to something on it.' : at;
    return pinned(state, at.pageId, target);
  }
  if (!Object.hasOwn(state.pages, draft.pageId)) return 'That page is no longer in the project.';
  return pinned(state, draft.pageId, target);
}

function pinned(state: ProjectState, pageId: string, target: ElementRef | null): NotePlace | string {
  if (target && !(target.owner.kind === 'page' && target.owner.id === pageId) && target.owner.kind !== 'shell')
    return 'A note can be pinned to something on its page, or in the header or footer.';
  // Pinned only to what the page shows now: a guest's preview may be older than the project (#2188). The element, not
  // the item of a list it is in: a list's rows may be made as the page is (a language switcher's links in a menu).
  if (target && !noteTargetShown(state, { pageId, target: { ...target, itemPath: undefined } }))
    return 'What the note is pinned to is no longer on that page. Pin it again, or leave it on the page.';
  return { pageId, target };
}

/** A new note from a draft whose place is checked, or why it cannot be one (its text). */
export function makeNote(
  draft: NoteDraft,
  place: NotePlace,
  author: { name: string; role: NoteAuthorRole },
  now = Date.now()
): LiveNote | string {
  const text = normalizeNoteText(draft.text);
  if (!text) return noteTextRefusal(draft.text);
  const note: LiveNote = {
    id: randomUUID(),
    text,
    authorName: author.name,
    authorRole: author.role,
    createdAt: now,
    ...('pageId' in place
      ? { pageId: place.pageId }
      : { collectionId: place.collectionId, ...(place.entryId !== undefined ? { entryId: place.entryId } : {}) }),
    target: place.target,
    ...(draft.viewportWidth !== undefined ? { viewportWidth: draft.viewportWidth } : {}),
    resolved: false
  };
  return NOTE_SCHEMA.safeParse(note).success ? note : 'That note cannot be kept.';
}
