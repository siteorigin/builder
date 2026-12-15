/**
 * The site's documents as SiteOrigin Studio last saved them (#6376), kept so that opening the project can tell which
 * went missing while it was closed: a post, a page, a component or a collection whose file a sync left out, or that was
 * moved away, would otherwise open as if it had never been there, and the next backup would be made without it. So
 * would the project's brief, to-do list, welcome note or author directory (#6483), each of which is no file while it is
 * empty: one missing would open as if cleared.
 *
 * The record names each page, component definition, collection's settings and entry, and each of those four, with the
 * hash of its text, each text stored in History's blob store (and kept there by a sweep while the record names it). It
 * is written whenever the project is swept (as it opens, at least every 25 saves, and whenever History lets a step go)
 * and as it closes. What it holds is checked against History, so a document History made, changed, removed, undid or
 * redid since the record was written is taken as History has it: a document removed in SiteOrigin Studio stays
 * removed, however long ago the record was written. A document removed with the siteorigin command-line tool since is
 * taken as removed on purpose.
 *
 * An opening holds each document missing as a conflict with the version last saved (session-conflicts.ts): the editor
 * shows it as it was, and Project health puts it back or keeps it deleted. A backup made while any is held counts it
 * among the files it was made without (controller/backups.ts), so the last backup that has it is kept.
 *
 * The record is the project's local state (`.siteorigin/`): never part of a version, an export or a snapshot.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { AUTHORS_FILE } from '@shared/authors';
import { BRIEF_FILE } from '@shared/brief';
import { HANDOVER_FILE } from '@shared/handover-note';
import { TASKS_FILE } from '@shared/tasks';
import { collectionPathOf } from './documents';
import type { HistoryFile } from './session-types';
import { sha } from './fsutil';

/** The record's file in the project's local folder. */
export const SAVED_DOCUMENTS_FILE = 'saved-documents.json';

/** Why a document missing as the project opened is held (Project health shows it with the conflict). */
export const MISSING_AT_OPEN = 'Deleted outside SiteOrigin Studio while the project was closed.';

const PAGE_DOC = /^siteorigin\/pages\/[A-Za-z0-9_-]+\.json$/;
const COMPONENT_DOC = /^siteorigin\/components\/[A-Za-z0-9][A-Za-z0-9._-]*\/component\.json$/;
const HASH = /^[a-f0-9]{64}$/;

/**
 * The project's own notes the record keeps (#6483), each by the name the editor knows it by. Each is no file while it
 * is empty, so one missing reads as cleared: the author's tasks, brief, welcome note or the authors its posts credit.
 */
const NOTE_NAMES: Readonly<Record<string, string>> = {
  [BRIEF_FILE]: 'the project brief',
  [TASKS_FILE]: 'the to-do list',
  [HANDOVER_FILE]: 'the welcome note',
  [AUTHORS_FILE]: 'the author directory'
};

/** Whether `path` is one of the project's notes the record keeps: its brief, to-do list, welcome note or authors. */
export function isRecordedNote(path: string): boolean {
  return Object.hasOwn(NOTE_NAMES, path);
}

/**
 * Whether the record keeps `path`: a page, a component's definition, a collection's settings or an entry, or the
 * project's brief, to-do list, welcome note or author directory.
 */
export function isRecordedPath(path: string): boolean {
  return isRecordedNote(path) || PAGE_DOC.test(path) || COMPONENT_DOC.test(path) || collectionPathOf(path) !== null;
}

/** The record, as written to SAVED_DOCUMENTS_FILE. */
export interface SavedDocuments {
  /** The project's revision as it was written. */
  revision: number;
  /** The revision History's file was last written at as the record was written (HistoryFile.revision, #6532), or null for none. */
  listed: number | null;
  /**
   * In a session that opened without History's file (#6424), the revision of the one that may come back, or null: found at
   * just that revision it is the project's again, though the session has written later ones since.
   */
  awaited: number | null;
  /**
   * In a session that opened with no list any was known of, the recorded documents it removed, or null in any other: a list
   * that comes tells of every other document missing, as one whose file had yet to come too.
   */
  removed: string[] | null;
  /**
   * The documents that records which came back in this one's place name, and the project has not: each with the hash of its
   * text. Opening keeps that text as a saved copy once it is there (cameBack), and decides nothing else by it.
   */
  came: Record<string, string>;
  /** The IDs of History's applied steps as it was written, oldest first. */
  applied: string[];
  /** The siteorigin command-line tool's last change as it was written (its journal's last transaction), if any. */
  cli: string | null;
  /** Each recorded document's path, with the hash of its text. */
  docs: Record<string, string>;
}

/** The record of the documents hashed in `hashes` (path to the hash of its text, any other document passed over). */
export function savedDocumentsOf(
  hashes: ReadonlyMap<string, string>,
  history: HistoryFile,
  revision: number,
  listed: number | null,
  awaited: number | null,
  removed: string[] | null,
  came: Record<string, string>,
  cli: string | null
): SavedDocuments {
  const docs: Record<string, string> = {};
  for (const path of [...hashes.keys()].filter(isRecordedPath).sort()) docs[path] = hashes.get(path)!;
  return { revision, listed, awaited, removed, came, applied: history.entries.slice(0, history.cursor).map((e) => e.id), cli, docs };
}

/** `raw` as documents' paths, each with the hash of its text, or null when it is not that. */
function hashesOf(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const good = Object.entries(raw).every(([path, hash]) => isRecordedPath(path) && typeof hash === 'string' && HASH.test(hash));
  return good ? { ...(raw as Record<string, string>) } : null;
}

/** The record stored as `text`, or null when there is none or it is not one this app wrote. */
export function readSavedDocuments(text: string | null | undefined): SavedDocuments | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const { revision, listed, awaited, removed, came, applied, cli, docs } = (raw ?? {}) as Partial<Record<keyof SavedDocuments, unknown>>;
  const whole = (r: unknown): r is number => Number.isSafeInteger(r) && (r as number) >= 0;
  if (!whole(revision) || ![listed, awaited].every((r) => r === null || whole(r))) return null;
  if (!Array.isArray(applied) || !applied.every((id) => typeof id === 'string')) return null;
  if (removed !== null && !(Array.isArray(removed) && removed.every((path) => typeof path === 'string'))) return null;
  if (cli !== null && typeof cli !== 'string') return null;
  const kept = hashesOf(docs);
  const others = hashesOf(came);
  if (!kept || !others) return null;
  return {
    revision,
    listed: listed as number | null,
    awaited: awaited as number | null,
    removed: removed as string[] | null,
    came: others,
    applied: applied as string[],
    cli: cli as string | null,
    docs: kept
  };
}

/**
 * The revision of the latest list the project is known to have had, or -1 for none: the awaited one is, while an earlier
 * list it took the place of is back instead of it.
 */
export function latestListed(record: SavedDocuments | null): number {
  return Math.max(record?.listed ?? -1, record?.awaited ?? -1);
}

/**
 * Whether History's file, read as written at revision `listed` (historyRevision), is an earlier list than the one the
 * record was written after (#6532): one a sync has not caught up with yet, say. Every write of History's file records
 * the project's revision as it stands, which never goes back, so only an earlier list was written at an earlier one. The
 * one a session that opened without a list was waiting for (`awaited`, #6424) is the project's whenever it comes back.
 */
export function historyBehind(record: SavedDocuments | null, listed: number): boolean {
  return listed < latestListed(record) && listed !== record?.listed && listed !== record?.awaited;
}

/**
 * Whether it is one the project goes on from all the same though a later one is known: that one may come back in turn,
 * at this opening or any after it, until a list later still is written.
 */
export function laterAwaited(record: SavedDocuments | null, listed: number): boolean {
  return listed < latestListed(record) && !historyBehind(record, listed);
}

/** Whether `history`, at `revision`, is the very list the record was written beside: the same steps applied in it too. */
export function listedBeside(record: SavedDocuments, history: HistoryFile, revision: number | null): boolean {
  const applied = history.entries.slice(0, history.cursor).map((e) => e?.id);
  return revision === record.listed && applied.length === record.applied.length && applied.every((id, i) => id === record.applied[i]);
}

/**
 * Whether `history` has none of the steps the record was written after, in a record of a session no list was known of:
 * it is another's then, whatever else came with it. One with a later save of the project's own has them, or most.
 */
export function strangerTo(record: SavedDocuments, history: HistoryFile): boolean {
  const steps = new Set(history.entries.map((e) => e?.id));
  return !!record.removed && steps.size > 0 && record.applied.length > 0 && !record.applied.some((id) => steps.has(id));
}

/**
 * As expectedDocuments, for a list that knows nothing of the steps the record was written after (lost, and back since, or
 * null for none there): those the record names, and where no list was known of before (`removed`), any other this one has.
 */
export function expectedBeside(record: SavedDocuments, history: HistoryFile | null): Map<string, string> {
  const out = history && record.removed ? expectedDocuments(null, history) : new Map<string, string>();
  for (const path of record.removed ?? []) out.delete(path);
  for (const [path, hash] of Object.entries(record.docs)) out.set(path, hash);
  return out;
}

/**
 * The recorded documents the project has saved, each with the hash of its text as last saved: those `record` names,
 * taken as History has them wherever a step of History moved since it was written (made or changed since, redone or
 * undone since). With no record, those History has as there. None when History no longer has the last step the record
 * was written after: undone and let go since (a crash before the record caught up), it took with it what became of its
 * documents, so nothing can say which are missing.
 */
export function expectedDocuments(record: SavedDocuments | null, history: HistoryFile): Map<string, string> {
  const out = new Map(Object.entries(record?.docs ?? {}));
  const then = new Set(record?.applied ?? []);
  const since = record?.revision ?? -1;
  const entries = history.entries.filter((e) => !!e && typeof e.docs === 'object' && e.docs !== null);
  const last = record?.applied.at(-1);
  if (last !== undefined && !entries.some((e) => e.id === last)) return new Map();
  const cursor = Math.max(0, Math.min(history.cursor, entries.length));
  // Each document as History leaves it now: the version before the first step undone, which Undo put back whatever
  // changed it outside the app before that step, else the last applied step's version (null: not there).
  const now = new Map<string, string | null>();
  for (let i = 0; i < cursor; i++) for (const [path, d] of Object.entries(entries[i].docs)) now.set(path, d?.after ?? null);
  for (let i = entries.length - 1; i >= cursor; i--)
    for (const [path, d] of Object.entries(entries[i].docs)) now.set(path, d?.before ?? null);
  // The documents of every step that moved since: applied now but not then (made or redone since), applied both times
  // but carried on since (a step joined by later edits), or applied then and undone since (with no record, any undone).
  const moved = new Set<string>();
  entries.forEach((e, i) => {
    const changed = i < cursor ? !then.has(e.id) || e.revision > since : !record || then.has(e.id);
    if (changed) for (const path of Object.keys(e.docs)) moved.add(path);
  });
  for (const path of moved) {
    if (!isRecordedPath(path)) continue;
    const hash = now.get(path);
    if (typeof hash === 'string' && HASH.test(hash)) out.set(path, hash);
    else out.delete(path);
  }
  return out;
}

/** The command-line tool's journal of changes, as far as this needs it (project-cli/transaction.ts readHistory). */
export interface CliJournal {
  lastTransactionId: string | null;
  entries: ReadonlyArray<{ id: string; files: ReadonlyArray<{ path: string; beforeSha256?: string | null; afterSha256: string | null }> }>;
}

/** The recorded documents the applied steps of `history` leave removed. */
export function clearedBy(history: HistoryFile): Set<string> {
  const out = new Set<string>();
  for (const e of history.entries.slice(0, history.cursor))
    for (const [path, d] of Object.entries(e?.docs ?? {})) {
      if (d?.after === null && isRecordedPath(path)) out.add(path);
      else out.delete(path);
    }
  return out;
}

/**
 * Those of `came` (SavedDocuments) to keep a copy of where missing: all but any a step of `history` left removed, one undone made
 * (Redo makes it again), or the command-line tool removed with that very text.
 */
export function cameBack(came: Readonly<Record<string, string>>, history: HistoryFile, journal: CliJournal | null): Map<string, string> {
  const gone = clearedBy(history);
  const undone = new Set<string>();
  for (const e of history.entries.slice(history.cursor))
    for (const [path, d] of Object.entries(e?.docs ?? {})) {
      if (d?.before === null && !undone.has(path)) gone.add(path);
      undone.add(path);
    }
  const texts = new Map<string, string | null>();
  for (const e of journal?.entries ?? []) for (const f of e.files) if (f.afterSha256 === null) texts.set(f.path, f.beforeSha256 ?? null);
  return new Map(Object.entries(came).filter(([path, hash]) => !gone.has(path) && texts.get(path) !== hash));
}

/**
 * The documents the siteorigin command-line tool removed, and left removed, since its change `since` (the record's
 * `cli`): each a change made on purpose, never one to put back. Every change the journal still has counts when `since`
 * is not among them.
 */
export function removedWithCli(journal: CliJournal | null, since: string | null): Set<string> {
  const removed = new Set<string>();
  if (!journal || journal.lastTransactionId === since) return removed;
  const at = since === null ? -1 : journal.entries.findIndex((e) => e.id === since);
  for (const e of journal.entries.slice(at + 1))
    for (const f of e.files) {
      if (f.afterSha256 === null) removed.add(f.path);
      else removed.delete(f.path);
    }
  return removed;
}

/**
 * Which of `paths` (project-relative) have no file in the project folder `dir`: each folder is listed once. A folder that
 * can't be listed for any reason but its absence is listed again, and a second failure is thrown (#6469): taken for
 * holding them, a document missing from it would open as never there, and the record and the last backup that has it
 * would be made without it.
 */
export async function absentFiles(dir: string, paths: readonly string[]): Promise<string[]> {
  const byFolder = new Map<string, string[]>();
  for (const path of paths) {
    const folder = path.slice(0, path.lastIndexOf('/'));
    const inside = byFolder.get(folder);
    if (inside) inside.push(path);
    else byFolder.set(folder, [path]);
  }
  const absent: string[] = [];
  for (const [folder, inside] of byFolder) {
    const list = () =>
      fs.readdir(join(dir, folder)).then(
        (names) => new Set(names),
        (e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return new Set<string>();
          throw e;
        }
      );
    const names = await list().catch(list);
    for (const path of inside) if (!names.has(path.slice(folder.length + 1))) absent.push(path);
  }
  return absent.sort();
}

/**
 * A held document's name as the author knows it: an entry's or page's title, a component's or collection's name, or
 * what the project's note is ("the to-do list").
 */
function nameOf(path: string, text: string): string {
  if (isRecordedNote(path)) return NOTE_NAMES[path];
  try {
    const doc = JSON.parse(text) as { title?: unknown; name?: unknown } | null;
    const name = collectionPathOf(path)?.entryId !== undefined || PAGE_DOC.test(path) ? doc?.title : doc?.name;
    if (typeof name === 'string' && name.trim()) return `“${name.trim()}”`;
  } catch {
    /* named by its path */
  }
  return path;
}

/** `name` as it begins a sentence: a note's name ("the to-do list") capitalised, a title or path as it is. */
const opening = (name: string) => (name.startsWith('the ') ? `T${name.slice(1)}` : name);

/** `names` as a sentence's list: "A", "A and B", "A, B and C", or the first three and how many more. */
function listed(names: string[]): string {
  if (names.length <= 3) return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  const more = names.length - 3;
  return `${names.slice(0, 3).join(', ')} and ${more} more`;
}

/**
 * What the opening says of the documents it found missing: those held with the version last saved (`held`, path and
 * text), and how many of them could not be held because that version is gone from History's store (`lost`).
 */
export function missingNote(held: ReadonlyArray<{ path: string; text: string }>, lost: number): string {
  const notes: string[] = [];
  if (held.length) {
    const one = held.length === 1;
    const names = listed(held.map((h) => nameOf(h.path, h.text)));
    notes.push(
      `${one ? `${opening(names)} was` : `${held.length} documents SiteOrigin Studio had saved were`} missing from the project folder when it opened${one ? ', though SiteOrigin Studio had saved it' : `: ${names}`}. ${one ? 'It is' : 'They are'} kept as last saved until you choose in Project health: put ${one ? 'it' : 'them'} back, or keep ${one ? 'it' : 'them'} deleted if ${one ? 'it was' : 'they were'} removed on purpose. Until then, automatic backups keep the last backup that has ${one ? 'it' : 'them'}.`
    );
  }
  if (lost) {
    const one = lost === 1;
    const which = held.length ? (one ? 'Another document' : `${lost} other documents`) : one ? 'A document' : `${lost} documents`;
    notes.push(
      `${which} SiteOrigin Studio had saved ${one ? 'was' : 'were'} missing ${held.length ? 'too' : 'from the project folder when it opened'}, and no copy of ${one ? 'it' : 'them'} was left in History. An older backup may still have ${one ? 'it' : 'them'}.`
    );
  }
  return notes.join(' ');
}

/** The ID of the saved copy made of the text hashed `hash` of `path` (session-conflicts.ts saveCopies): the same each time. */
export const copyId = (path: string, hash: string): string => sha(`${path}\n${hash}`).slice(0, 16);

/**
 * What opening says of the documents only a record that came back names (SavedDocuments.came): those it kept a saved copy
 * of, and how many it could not yet (the text is not there, or can't be copied just now). Null for none.
 */
export function copiedNote(copied: ReadonlyArray<{ path: string; text: string }>, waiting: number): string | null {
  const notes: string[] = [];
  if (copied.length) {
    const one = copied.length === 1;
    const names = listed(copied.map((c) => nameOf(c.path, c.text)));
    notes.push(
      `${one ? `${opening(names)} is` : `${copied.length} documents SiteOrigin Studio had saved are`} not in the project folder${one ? ', though SiteOrigin Studio had saved it' : `: ${names}`}. ${one ? 'Its text is' : 'Their text is'} kept under Saved copies in Project health.`
    );
  }
  if (waiting) {
    const one = waiting === 1;
    const which = copied.length ? (one ? 'Another document' : `${waiting} other documents`) : one ? 'A document' : `${waiting} documents`;
    notes.push(
      `${which} SiteOrigin Studio had saved ${one ? 'is' : 'are'} not in the project folder, and no copy of ${one ? 'its' : 'their'} text could be kept yet. SiteOrigin Studio tries again each time the project opens.`
    );
  }
  return notes.join(' ') || null;
}
