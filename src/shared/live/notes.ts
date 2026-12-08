import { z } from 'zod';
import { DISPLAY_NAME_MAX, MAX_ID_LENGTH, MAX_VIEWPORT_WIDTH, MIN_VIEWPORT_WIDTH } from './limits';
import { normalizeDisplayName } from './names';
import { ELEMENT_REF_SCHEMA, PREVIEW_PATH_SCHEMA } from './messages';

/**
 * Pinned notes (#770): short feedback a live session's participants leave on a page or an element of it ("Swap this
 * hero photo"), kept by the host as a checklist it resolves. Deliberately not a chat: each note is one short line, with
 * no replies, reactions or typing. The host keeps them in its project's local state (never in the site's documents or
 * its export) after the session ends. Imports nothing of the app, so the relay and the guests' viewer read it as it is.
 */

/** The most a note says, in characters (code points) once normalized. */
export const NOTE_TEXT_MAX = 280;
/** The most notes a project keeps, open and resolved. */
export const MAX_NOTES = 200;
/**
 * The most the whole list may hold as JSON, in UTF-8 bytes, so a guest's `notes.list` answer always fits in one frame
 * (MAX_FRAME_BYTES), with room for the frame around it however deep each note's element is.
 */
export const MAX_NOTES_BYTES = 512 * 1024;
/** The most notes one guest may leave in a session. */
export const GUEST_NOTE_LIMIT = 20;
/** Notes a guest may leave in a burst, and how often one more is allowed after. */
export const GUEST_NOTE_BURST = 3;
export const GUEST_NOTE_REFILL_MS = 15_000;

export const NOTE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Who left a note: the host, or a guest in the role it held then. */
export const NOTE_AUTHOR_ROLES = ['host', 'viewer', 'copy-editor', 'collaborator'] as const;
export type NoteAuthorRole = (typeof NOTE_AUTHOR_ROLES)[number];

/**
 * A note's text as it is kept: in Unicode normal form C, every run of spaces or line breaks made one space, trimmed,
 * 1 to NOTE_TEXT_MAX characters, with no controls or invisible characters. Null when nothing usable is left.
 */
export function normalizeNoteText(raw: unknown): string | null {
  return normalizeDisplayName(raw, NOTE_TEXT_MAX);
}

const noteText = z
  .string()
  .refine((s) => normalizeNoteText(s) === s, { message: `Must be 1 to ${NOTE_TEXT_MAX} characters, trimmed, with no control characters.` });
const authorName = z
  .string()
  .refine((s) => normalizeDisplayName(s, DISPLAY_NAME_MAX) === s, { message: `Must be 1 to ${DISPLAY_NAME_MAX} characters.` });
const pageId = z.string().min(1).max(MAX_ID_LENGTH);
/** The width, in CSS pixels, of the view a note was written in (#2188), as a live session's presence counts widths. */
const viewportWidth = z.number().int().min(MIN_VIEWPORT_WIDTH).max(MAX_VIEWPORT_WIDTH);

/** One note, as the host keeps it and every participant is shown it. */
export const NOTE_SCHEMA = z
  .object({
    id: z.string().regex(NOTE_ID_RE),
    text: noteText,
    authorName,
    authorRole: z.enum(NOTE_AUTHOR_ROLES),
    /** When it was left, in milliseconds since the epoch on the host's clock. */
    createdAt: z.number().int().nonnegative(),
    /** The page it is on, for a note on one of the site's pages. */
    pageId: pageId.optional(),
    /**
     * The collection it is on, for a note on a page a collection has (#2186): one of its entries (`entryId`), or its
     * index, the index's later pages and its archives all being the index's.
     */
    collectionId: pageId.optional(),
    entryId: pageId.optional(),
    /** The element it is pinned to, on its page or that page's header or footer; null for the page itself, and always null on a collection's page. */
    target: ELEMENT_REF_SCHEMA.nullable(),
    /**
     * The width of the view it was written in (#2188), so whoever opens it sees the layout it is about. Absent for a
     * note nobody wrote at a width of their own (one the AI pinned).
     */
    viewportWidth: viewportWidth.optional(),
    resolved: z.boolean()
  })
  .strict()
  .refine(
    (n) =>
      (n.pageId === undefined) !== (n.collectionId === undefined) &&
      (n.entryId === undefined || n.collectionId !== undefined) &&
      (n.target === null || n.pageId !== undefined),
    {
      message: 'A note is on a page, or on a collection’s index or one of its entries, and only a page’s note is pinned to an element.'
    }
  );
export type LiveNote = z.infer<typeof NOTE_SCHEMA>;

/** Where a note is: a page and, when pinned to one, an element of it; or a collection's index, or one of its entries (#2186). */
export type NotePlace = { pageId: string; target: LiveNote['target'] } | { collectionId: string; entryId?: string; target: null };

/** The project's notes, newest first, and whether the host lets guests leave notes now. */
export interface LiveNotes {
  notes: LiveNote[];
  guestNotes: boolean;
}

/** The notes as the editor is sent them when they change (`notes:changed`). */
export interface NotesChangedEvent extends LiveNotes {
  /** The note a guest just left, when that is the change (#4038): the host is told of it. */
  added?: string;
}

export const NOTES_SCHEMA = z.object({ notes: z.array(NOTE_SCHEMA).max(MAX_NOTES), guestNotes: z.boolean() }).strict();

/** The most a place's name says in a guest's list of notes (GuestNotes), in characters, ellipsis included. */
export const NOTE_PLACE_MAX = 128;

/**
 * The notes as a live session's guests read them (`notes.list`): with where each is, in words, by its ID (#2188), as
 * the host's project names it now. A guest in the browser has none of the project to name a page or element from, so
 * the host names them; read again after every change, a renamed page or element is named anew.
 */
export interface GuestNotes extends LiveNotes {
  places: Record<string, string>;
  /**
   * Where each note's page is in the preview (#4039), by its ID, for a note whose page, entry or collection index the
   * preview still shows: a guest in the browser goes there when it clicks the note. A note with none stays readable.
   */
  paths: Record<string, string>;
}

/** The longest address a note's page is given to guests at (GuestNotes `paths`): a longer one is left out. */
export const NOTE_PATH_MAX = 256;

export const GUEST_NOTES_SCHEMA = z
  .object({
    notes: z.array(NOTE_SCHEMA).max(MAX_NOTES),
    guestNotes: z.boolean(),
    places: z.record(z.string().regex(NOTE_ID_RE), z.string().min(1).max(NOTE_PLACE_MAX)),
    paths: z.record(
      z.string().regex(NOTE_ID_RE),
      PREVIEW_PATH_SCHEMA.refine((path) => path.length <= NOTE_PATH_MAX)
    )
  })
  .strict();

/** Whether `value` is the notes as a guest is given them. */
export function isGuestNotes(value: unknown): value is GuestNotes {
  return GUEST_NOTES_SCHEMA.safeParse(value).success;
}

/** A place's name cut to fit NOTE_PLACE_MAX, whole characters only, with an ellipsis where it was cut. */
export function fitNotePlace(label: string): string {
  if (label.length <= NOTE_PLACE_MAX) return label;
  let out = '';
  for (const c of label) {
    if (out.length + c.length > NOTE_PLACE_MAX - 1) break;
    out += c;
  }
  return `${out}…`;
}

/**
 * A note being left: its text (normalized by whoever keeps it), and where, as exactly one of a page, an address or a
 * collection's entry. A guest in the browser knows only the address its preview shows (`previewPath`), which the host
 * finds the page for; an editor names the page and, when one is selected, the element, or the entry the Posts workspace
 * shows (#4035), which is never pinned to an element. Who left it, and when, the keeper decides.
 */
export const NOTE_DRAFT_SCHEMA = z
  .object({
    // A little longer than a note may be, so text that normalizes down to one (spaces run together) is not refused.
    text: z.string().max(NOTE_TEXT_MAX * 4),
    pageId: pageId.optional(),
    previewPath: PREVIEW_PATH_SCHEMA.optional(),
    collectionId: pageId.optional(),
    entryId: pageId.optional(),
    target: ELEMENT_REF_SCHEMA.nullable().optional(),
    /** The width of the view it is written in (#2188). */
    viewportWidth: viewportWidth.optional()
  })
  .strict()
  .refine(
    (d) =>
      [d.pageId, d.previewPath, d.entryId].filter((v) => v !== undefined).length === 1 &&
      (d.collectionId === undefined) === (d.entryId === undefined) &&
      (d.entryId === undefined || !d.target),
    { message: 'Name the page the note is on, its address, or its collection’s entry, and an element only on a page.' }
  );
export type NoteDraft = z.infer<typeof NOTE_DRAFT_SCHEMA>;

/**
 * What a call that changes the notes answers: that it was made, with the notes as they are now when they could be read
 * as well, or why nothing changed.
 */
export type LiveNoteResult = { ok: true; notes?: LiveNotes } | { ok: false; message: string };

/**
 * A guest's change to the notes is answered with only this: the notes themselves can be most of a frame, and every
 * guest is told of the change (NOTES_CHANGED) and reads them again, this one too.
 */
export const NOTE_KEPT = { kept: true } as const;

/**
 * What guests are sent as `notes:changed` when the notes or Allow guest notes change: only that they did, so each asks
 * for the list (`notes.list`) when it wants it, rather than every guest being sent all of it on every change.
 */
export const NOTES_CHANGED = { kind: 'notes' } as const;

/** Whether `value` is a project's notes as they travel. */
export function isLiveNotes(value: unknown): value is LiveNotes {
  return NOTES_SCHEMA.safeParse(value).success;
}

/**
 * A change an AI request made to the notes (#2000), kept on its History step so Undo and Redo take it back and put it
 * back with the request's edits: a note it pinned, whole (Redo pins it again), or one it resolved or reopened.
 */
export const NOTE_CHANGE_SCHEMA = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pin'), note: NOTE_SCHEMA }).strict(),
  z.object({ kind: z.literal('resolve'), id: z.string().regex(NOTE_ID_RE), resolved: z.boolean() }).strict()
]);
export type NoteChange = z.infer<typeof NOTE_CHANGE_SCHEMA>;

/**
 * The notes with `changes` made (`forward`) or taken back (`back`, in reverse order). A note changed since by someone
 * else is left as it is: a pin is pinned again only while it is not there and taken back only while it is, and a note
 * is resolved or reopened only from the state the change left it in, so a note deleted meanwhile stays deleted. A pin
 * that would take the project past MAX_NOTES is not made.
 */
export function applyNoteChanges(
  notes: readonly LiveNote[],
  changes: readonly NoteChange[],
  direction: 'forward' | 'back'
): readonly LiveNote[] {
  let next = notes;
  for (const c of direction === 'forward' ? changes : [...changes].reverse()) {
    if (c.kind === 'pin') {
      const there = next.some((n) => n.id === c.note.id);
      if (direction === 'forward' && !there && next.length < MAX_NOTES) next = [c.note, ...next];
      // Taken back only as it was pinned: one someone resolved or reworded since is theirs now, and stays.
      else if (direction === 'back' && next.some((n) => n.id === c.note.id && n.resolved === c.note.resolved && n.text === c.note.text))
        next = next.filter((n) => n.id !== c.note.id);
    } else {
      const from = direction === 'forward' ? !c.resolved : c.resolved;
      if (next.some((n) => n.id === c.id && n.resolved === from)) next = next.map((n) => (n.id === c.id ? { ...n, resolved: !from } : n));
    }
  }
  return next;
}

/**
 * A note quoted in a request as feedback (#2000): who left it and in what role, then its words in curly quotes, with
 * any quote marks of their own made plain, and where it is pinned (`place`: the page and element, named as the
 * project names them, which a collaborator may have named). `withoutNoteFeedback` takes the whole quote back out of a
 * request, its author's name and place too, so nothing a participant wrote decides which tools the request is offered.
 */
export function quoteNoteFeedback(authorName: string, role: string, text: string, place?: string): string {
  // Quote marks made plain, so the quote ends where it should; an @ made plain, so it names no page or section.
  const plain = (t: string) => t.replace(/["“”]/g, "'").replace(/@/g, '(at)').replace(/\s+/g, ' ');
  // The place in brackets of its own, cut to fit them, so it is always taken out with the quote and nothing more is.
  const where = place ? [...plain(place).replace(/[[\]]/g, '')].slice(0, 300).join('') : '';
  return `Feedback note from ${plain(authorName)} (${role})${where ? `, pinned on [${where}]` : ''}: “${plain(text)}”`;
}

const QUOTED_FEEDBACK =
  /\bFeedback note from [^“”\n]{1,200}? \((?:host|viewer|copy editor|collaborator)\)(?:, pinned on \[[^[\]“”\n]{1,300}\])?: “[^”]*”/gu;
export function withoutNoteFeedback(text: string): string {
  return text.replace(QUOTED_FEEDBACK, '(quoted feedback)');
}

/** Notes as a plain-text checklist, open first and then resolved; `place` names where each is pinned (nothing when unknown). */
export function notesChecklist(notes: readonly LiveNote[], place: (n: LiveNote) => string | null): string {
  const line = (n: LiveNote) => {
    // On one line, whatever a page's name holds.
    const where = place(n)?.replace(/\s+/g, ' ').trim();
    return `- [${n.resolved ? 'x' : ' '}] ${n.text}${where ? ` (${where})` : ''}`;
  };
  return [...notes.filter((n) => !n.resolved), ...notes.filter((n) => n.resolved)].map(line).join('\n');
}
