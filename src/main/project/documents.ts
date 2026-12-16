import { promises as fs, existsSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AssetsDoc,
  AuthorsDoc,
  Collection,
  CollectionDoc,
  ComponentDefinition,
  EntryDoc,
  NodeTree,
  PageDoc,
  ProjectBriefDoc,
  ProjectHandoverDoc,
  ProjectManifest,
  ProjectTasksDoc,
  ProjectState,
  PublishedDoc,
  SiteDoc,
  SourceDoc,
  ThemeLock,
  TokensDoc
} from '@shared/types';
import { BRIEF_FILE, BRIEF_FIELDS, briefFilled, briefText } from '@shared/brief';
import { HANDOVER_FILE, handoverNote, handoverPublication } from '@shared/handover-note';
import { tasksDocProblem } from '@shared/task-schemas';
import { TASKS_FILE } from '@shared/tasks';
import { PUBLISHED_FILE, publishedDocProblem } from '@shared/published';
import { authorsDocProblem } from '@shared/author-schemas';
import { AUTHORS_FILE } from '@shared/authors';
import { WORDPRESS_MIGRATION_FILE, wordpressMigrationDocProblem, type WordpressMigrationDoc } from '@shared/wordpress-migration';
import { isCollectionId, isEntryId } from '@shared/collections';
import { CONVERTER_FILE, isSourceId, MAX_CONVERTER, sourceDocProblem } from '@shared/sources';
import { shopifyConnectionProblem } from '@shared/shopify/connection';
import { SCHEMA_VERSION } from '@shared/types';
import { formatRefusal, isOtherFormat } from '@shared/format';
import { FolderPass, inBatches, passPerTurn, readIfExists, safeJoinLooking, toJson } from './fsutil';
import { perf } from '../perf';
import { isFrozenThrough } from '@shared/frozen';
import { settleOldUrls } from '@engine/old-urls';
import { sameValue } from '@shared/same';
import { canonicalJson } from '@shared/starter-parts';
import type { CloudCopy } from '@shared/api';

export const MANIFEST_FILE = 'siteorigin.project.json';
export const DOC_DIR = 'siteorigin';
export const ASSETS_DOC = `${DOC_DIR}/assets.json`;

/** Only these project-relative paths are canonical documents; recovery and history may write nothing else. */
export const CUSTOM_SOURCE_RE = /^src\/lib\/siteorigin\/custom\/[A-Za-z0-9_-]+\.svelte$/;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
export function isCanonicalPath(p: string): boolean {
  return (
    p === MANIFEST_FILE ||
    /^siteorigin\/(site|tokens|assets|theme-lock|brief|tasks|handover|published|authors|wordpress-migration)\.json$/.test(p) ||
    /^siteorigin\/pages\/[A-Za-z0-9_-]+\.json$/.test(p) ||
    /^siteorigin\/components\/[A-Za-z0-9][A-Za-z0-9._-]*\/component\.json$/.test(p) ||
    collectionPathOf(p) !== null ||
    sourcePathOf(p) !== null ||
    converterPathOf(p) !== null ||
    CUSTOM_SOURCE_RE.test(p)
  );
}

/**
 * The format `text`, to be written as the canonical document at `path`, declares when it is not the one this app reads:
 * what an interrupted save or sync would put there. Null for anything else, a text that is no document included.
 */
export function foreignFormat(path: string, text: string): number | null {
  if (!isCanonicalPath(path) || !path.endsWith('.json')) return null;
  try {
    const version = (JSON.parse(text) as { schemaVersion?: unknown } | null)?.schemaVersion;
    return isOtherFormat(version) ? version : null;
  } catch {
    return null;
  }
}

export function sourceDocPath(sourceId: string): string {
  return `${DOC_DIR}/sources/${sourceId}/source.json`;
}

/** The source whose settings document `p` is, or null for any other path. Only well-formed IDs match. */
export function sourcePathOf(p: string): string | null {
  const m = /^siteorigin\/sources\/([^/]+)\/source\.json$/.exec(p);
  return m && isSourceId(m[1]) ? m[1] : null;
}

/** A source's converter module, beside its settings. */
export function converterDocPath(sourceId: string): string {
  return `${DOC_DIR}/sources/${sourceId}/${CONVERTER_FILE}`;
}

/** The source whose converter module `p` is, or null for any other path. */
export function converterPathOf(p: string): string | null {
  const m = /^siteorigin\/sources\/([^/]+)\/converter\.mjs$/.exec(p);
  return m && isSourceId(m[1]) ? m[1] : null;
}

/** A source's settings as source.json keeps them: its converter only named, its text in its own file. */
export function storedSourceDoc(doc: SourceDoc): SourceDoc {
  return doc.converter ? { ...doc, converter: { file: doc.converter.file } } : doc;
}

/**
 * Sources from their documents, by path, settings parsed: each converter's text joined from its own file (a converter
 * whose file is not there has no text, which its source's diagnostics report). Any other path is skipped.
 */
export function sourcesFromDocs(docs: Iterable<[string, string]>): Record<string, SourceDoc> {
  const all = new Map(docs);
  const out: Record<string, SourceDoc> = {};
  for (const [path, text] of [...all].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const id = sourcePathOf(path);
    if (id === null) continue;
    const doc = JSON.parse(text) as SourceDoc;
    const code = all.get(converterDocPath(id));
    out[id] = doc.converter ? { ...doc, converter: { file: doc.converter.file, ...(code !== undefined ? { code } : {}) } } : doc;
  }
  return out;
}

export function collectionDocPath(collectionId: string): string {
  return `${DOC_DIR}/collections/${collectionId}/collection.json`;
}

export function entryDocPath(collectionId: string, entryId: string): string {
  return `${DOC_DIR}/collections/${collectionId}/entries/${entryId}.json`;
}

/**
 * An entry's file in a collection's folder on disk, or null when it has none: while one is there its settings stay, as
 * an entry without its collection stops the project opening (#6486). A folder that cannot be read just now is an error,
 * never taken for an empty one.
 */
export async function entryOnDisk(dir: string, collectionId: string): Promise<string | null> {
  const names = await fs
    .readdir(join(dir, DOC_DIR, 'collections', collectionId, 'entries'))
    .catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? [] : Promise.reject(e)));
  for (const name of names) {
    const path = `${DOC_DIR}/collections/${collectionId}/entries/${name}`;
    if (collectionPathOf(path)?.entryId !== undefined) return path;
  }
  return null;
}

/**
 * The collection (and, for an entry's file, the entry) a document path holds, or null for any other path. Only
 * well-formed IDs match, so a path from a journal or a saved version can never reach outside its folder.
 */
export function collectionPathOf(p: string): { collectionId: string; entryId?: string } | null {
  const m = /^siteorigin\/collections\/([^/]+)\/(?:collection\.json|entries\/([^/]+)\.json)$/.exec(p);
  if (!m || !isCollectionId(m[1])) return null;
  if (m[2] === undefined) return { collectionId: m[1] };
  return isEntryId(m[2]) ? { collectionId: m[1], entryId: m[2] } : null;
}

/**
 * Collections from their documents, by path. Settings come first and entries after, whatever order the paths are
 * in, so an entry always finds its collection. An entry whose collection has no settings document is returned in
 * `orphans` instead.
 */
export function collectionsFromDocs(docs: Iterable<[string, unknown]>): {
  collections: Record<string, Collection>;
  orphans: string[];
  duplicates: string[];
} {
  const settings: Array<[string, CollectionDoc]> = [];
  const entries: Array<[string, string, EntryDoc]> = [];
  for (const [path, doc] of docs) {
    const at = collectionPathOf(path);
    if (!at) continue;
    if (at.entryId === undefined) settings.push([at.collectionId, doc as CollectionDoc]);
    else entries.push([path, at.collectionId, doc as EntryDoc]);
  }
  const collections: Record<string, Collection> = {};
  for (const [id, doc] of settings.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) collections[id] = { settings: doc, entries: {} };
  const orphans: string[] = [];
  const duplicates: string[] = [];
  const seen = new Set<string>();
  for (const [path, cid, entry] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!Object.hasOwn(collections, cid)) orphans.push(path);
    else collections[cid].entries[entry.id] = entry;
    // Entry IDs are unique across the project: links name no collection.
    const id = collectionPathOf(path)!.entryId!;
    if (seen.has(id)) duplicates.push(path);
    seen.add(id);
  }
  return { collections, orphans, duplicates };
}
export function isSafeId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_ID_RE.test(id) && !id.includes('..');
}

export function componentDocPath(id: string): string {
  return `${DOC_DIR}/components/${id}/component.json`;
}

/**
 * Each frozen document's text, kept while it is the very object it was: a document frozen through can never change
 * (the session freezes every state it holds, src/engine/draft.ts `frozen`), so the text of one that is the same object
 * is the same text. Any other document is serialized every time. A component is kept apart by whether its
 * text leaves its source out.
 */
const texts = new WeakMap<object, string>();
const withoutSource = new WeakMap<object, string>();
const sourceTexts = new WeakMap<object, string>();

function textOf(doc: object, kept: WeakMap<object, string> = texts, stored: () => unknown = () => doc): string {
  let text = kept.get(doc);
  if (text === undefined) {
    text = toJson(stored());
    if (isFrozenThrough(doc)) kept.set(doc, text);
    perf.count('docs.serialized');
  }
  return text;
}

/** Serialize the canonical documents. Keys are project-relative paths. */
export function stateToDocs(state: ProjectState): Map<string, string> {
  const docs = new Map<string, string>();
  docs.set(MANIFEST_FILE, textOf(state.manifest));
  docs.set(`${DOC_DIR}/site.json`, textOf(state.site));
  docs.set(`${DOC_DIR}/tokens.json`, textOf(state.tokens));
  docs.set(`${DOC_DIR}/assets.json`, textOf(state.assets));
  docs.set(`${DOC_DIR}/theme-lock.json`, textOf(state.themeLock));
  // Only while it holds something: an empty brief is no file.
  if (state.brief) docs.set(BRIEF_FILE, textOf(state.brief));
  // Only while it holds a task: an empty to-do list is no file.
  if (state.tasks) docs.set(TASKS_FILE, textOf(state.tasks));
  // Only while it holds a note.
  if (state.handover) docs.set(HANDOVER_FILE, textOf(state.handover));
  // Only once an export has delivered the website.
  if (state.published) docs.set(PUBLISHED_FILE, textOf(state.published));
  // Only while it holds a profile: an empty author directory is no file.
  if (state.authors) docs.set(AUTHORS_FILE, textOf(state.authors));
  // Only once a WordPress import recorded what it found, until the author clears it.
  if (state.wordpressMigration) docs.set(WORDPRESS_MIGRATION_FILE, textOf(state.wordpressMigration));
  for (const id of Object.keys(state.pages).sort()) docs.set(`${DOC_DIR}/pages/${id}.json`, textOf(state.pages[id]));
  for (const id of Object.keys(state.components).sort()) {
    const def = state.components[id];
    // Authored code components keep their source in the .svelte file; the manifest points to it.
    docs.set(componentDocPath(id), def.sourcePath ? textOf(def, withoutSource, () => ({ ...def, source: undefined })) : textOf(def));
    // Authored code is canonical too, so it is journaled and part of undo history.
    if (def.sourcePath && def.source !== undefined) docs.set(def.sourcePath, def.source);
  }
  for (const id of Object.keys(state.collections ?? {}).sort()) {
    const c = state.collections[id];
    docs.set(collectionDocPath(id), textOf(c.settings));
    for (const eid of Object.keys(c.entries).sort()) docs.set(entryDocPath(id, eid), textOf(c.entries[eid]));
  }
  for (const id of Object.keys(state.sources ?? {}).sort()) {
    const doc = state.sources![id];
    docs.set(
      sourceDocPath(id),
      textOf(doc, sourceTexts, () => storedSourceDoc(doc))
    );
    // A converter is the author's code, canonical as a component's is: journaled, and part of undo history.
    if (typeof doc.converter?.code === 'string') docs.set(converterDocPath(id), doc.converter.code);
  }
  return docs;
}

/**
 * `next`, rebuilt from document texts (an undo, a redo, a change made outside the app), with each document that is
 * the same as in `prev` taken from `prev`: the very object, as an edit keeps what it does not change, so what follows
 * it (the editor's copy, #967) need not take every document for a new one. A document is the same when every file it
 * is stored in reads the same (each state's `stateToDocs`, or the documents it was rebuilt from) and it is the same
 * value field for field (`sameValue`: a text cannot tell a number too large to store from null, nor a field holding
 * undefined from none), so the state is exactly the one rebuilt. A source is the same when its settings and, with a
 * converter, the converter's own file read the same.
 */
export function shareUnchanged(
  prev: ProjectState,
  prevDocs: Map<string, string>,
  next: ProjectState,
  nextDocs: Map<string, string>
): ProjectState {
  const same = (...paths: string[]) => paths.every((p) => nextDocs.has(p) && nextDocs.get(p) === prevDocs.get(p));
  const has = <T>(rec: Record<string, T> | undefined, k: string): rec is Record<string, T> => !!rec && Object.hasOwn(rec, k);
  /** A record of documents, each kept where it is the same, and the record itself when all are, in the same order. */
  const record = <T>(a: Record<string, T> | undefined, b: Record<string, T>, keep: (id: string, x: T, y: T) => T): Record<string, T> => {
    const out: Record<string, T> = {};
    const before = a ? Object.keys(a) : [];
    const after = Object.keys(b);
    let all = !!a && before.length === after.length;
    for (const id of after) {
      const kept = has(a, id) ? keep(id, a[id], b[id]) : b[id];
      if (!has(a, id) || kept !== a[id]) all = false;
      out[id] = kept;
    }
    return all && before.every((k, i) => k === after[i]) ? a! : out;
  };
  /** `a` where it is `b`'s very value and its files read the same, else `b`. */
  const keep = <T>(a: T, b: T, ...paths: string[]): T => (same(...paths) && sameValue(a, b) ? a : b);
  const out: ProjectState = { ...next };
  const single = <
    K extends
      | 'manifest'
      | 'site'
      | 'tokens'
      | 'assets'
      | 'themeLock'
      | 'brief'
      | 'tasks'
      | 'handover'
      | 'published'
      | 'authors'
      | 'wordpressMigration'
  >(
    k: K,
    path: string
  ) => {
    if (next[k] !== undefined && prev[k] !== undefined) out[k] = keep(prev[k], next[k], path);
  };
  single('manifest', MANIFEST_FILE);
  single('site', `${DOC_DIR}/site.json`);
  single('tokens', `${DOC_DIR}/tokens.json`);
  single('assets', `${DOC_DIR}/assets.json`);
  single('themeLock', `${DOC_DIR}/theme-lock.json`);
  single('brief', BRIEF_FILE);
  single('tasks', TASKS_FILE);
  single('handover', HANDOVER_FILE);
  single('published', PUBLISHED_FILE);
  single('authors', AUTHORS_FILE);
  single('wordpressMigration', WORDPRESS_MIGRATION_FILE);
  out.pages = record(prev.pages, next.pages, (id, a, b) => keep(a, b, `${DOC_DIR}/pages/${id}.json`));
  out.components = record(prev.components, next.components, (id, a, b) =>
    keep(a, b, componentDocPath(id), ...(b.sourcePath && b.source !== undefined ? [b.sourcePath] : []))
  );
  out.collections = record(prev.collections, next.collections ?? {}, (id, a, b) => {
    const settings = keep(a.settings, b.settings, collectionDocPath(id));
    const entries = record(a.entries, b.entries, (eid, x, y) => keep(x, y, entryDocPath(id, eid)));
    if (settings === a.settings && entries === a.entries && Object.keys(a).length === Object.keys(b).length) return a;
    return { ...b, settings, entries };
  });
  if (next.sources)
    out.sources = record(prev.sources, next.sources, (id, a, b) =>
      keep(a, b, sourceDocPath(id), ...(typeof b.converter?.code === 'string' ? [converterDocPath(id)] : []))
    );
  return out;
}

/** Source files authored by the user (project code components) also belong to the canonical state. */
export function stateToAuthoredSources(state: ProjectState): Map<string, string> {
  const out = new Map<string, string>();
  for (const def of Object.values(state.components)) if (def.sourcePath && def.source !== undefined) out.set(def.sourcePath, def.source);
  return out;
}

/** The project file that stopped a read, and one plain sentence naming it and saying why. */
export interface DamagedFile {
  file: string;
  reason: string;
}

export class ProjectFormatError extends Error {
  constructor(
    message: string,
    public readonly damaged?: DamagedFile
  ) {
    super(message);
  }
}

/**
 * A project whose documents each read but refer to one another wrongly (a page the page order lists is gone, a section
 * whose definition isn't installed): no one file stopped it opening, and it is offered its saved versions all the same
 * (#6377).
 */
export class InconsistentProjectError extends ProjectFormatError {}

/** Why a file whose text is not JSON could not be read, in place of the parser's own words. */
export const NOT_JSON = 'it is incomplete or damaged (not valid JSON)';

/** The sentence naming a file that could not be read and why. */
export const couldNotRead = (rel: string, why: string) => `Could not read ${rel}: ${why.replace(/[.\s]+$/, '')}.`;

/** A stop at one file: `message` is that sentence unless the file's own check words it. */
function damagedFile(file: string, message: string, reason = message): ProjectFormatError {
  return new ProjectFormatError(message, { file, reason });
}

/** A file that cannot be read, for the reason `why`. */
const unreadable = (rel: string, why: string) => damagedFile(rel, couldNotRead(rel, why));

const NOT_A_DOCUMENT = 'it does not hold a project document';

/** Whether parsed JSON is the object every project document is. */
const isDocument = (doc: unknown) => !!doc && typeof doc === 'object' && !Array.isArray(doc);

/** Reads one canonical document's file (`abs`, at project-relative `rel`): its text, or null when it cannot be read. */
export type DocReader = (abs: string, rel: string) => Promise<string | null>;

/**
 * The first canonical document on disk declaring a format this app does not read, skipping documents that cannot be
 * read. Reading the project stops at its first broken document, so one of another format later in the folder needs
 * this to be seen at all. `read` reads each document (the session keeps what it reads for the open that follows).
 */
export async function foreignDocument(dir: string, read: DocReader = readDoc): Promise<{ path: string; version: number } | null> {
  const paths = [
    MANIFEST_FILE,
    ...['site', 'tokens', 'assets', 'theme-lock', 'brief', 'tasks', 'handover', 'authors', 'wordpress-migration'].map(
      (d) => `${DOC_DIR}/${d}.json`
    )
  ];
  const names = async (rel: string) => (existsSync(join(dir, rel)) ? (await fs.readdir(join(dir, rel)).catch(() => [])).sort() : []);
  for (const f of await names(`${DOC_DIR}/pages`)) if (f.endsWith('.json')) paths.push(`${DOC_DIR}/pages/${f}`);
  for (const d of await names(`${DOC_DIR}/components`)) if (!d.startsWith('.')) paths.push(componentDocPath(d));
  for (const c of await names(`${DOC_DIR}/collections`)) {
    if (!isCollectionId(c)) continue;
    paths.push(collectionDocPath(c));
    for (const f of await names(`${DOC_DIR}/collections/${c}/entries`))
      if (f.endsWith('.json') && isEntryId(f.slice(0, -5))) paths.push(entryDocPath(c, f.slice(0, -5)));
  }
  for (const d of await names(`${DOC_DIR}/sources`)) if (isSourceId(d)) paths.push(sourceDocPath(d));
  // Each document is judged on its own, so they are read a few at a time. The paths of each few are checked together,
  // one after another before any is read, as ever: the folders on the way are looked at once for those few (FolderPass),
  // each document's own file every time.
  const passes = passPerTurn();
  const found = await inBatches(paths, async (rel) => {
    try {
      const v = (JSON.parse((await read(safeJoinLooking(dir, rel, passes()).abs, rel)) ?? 'null') as { schemaVersion?: unknown } | null)
        ?.schemaVersion;
      return isOtherFormat(v) ? { path: rel, version: v } : null;
    } catch {
      // Unreadable or not a document: the normal read reports it.
      return null;
    }
  });
  return found.find((f) => f !== null) ?? null;
}

/** A document of another format is refused, never read as this one. */
function refuseOtherFormat(rel: string, doc: unknown): void {
  const v = (doc as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (isOtherFormat(v)) throw new ProjectFormatError(formatRefusal(rel, v));
}

/** As refuseOtherFormat, for a document that must also name its format: one that names none is damaged. */
function checkFormat(rel: string, doc: unknown): void {
  refuseOtherFormat(rel, doc);
  if (typeof (doc as { schemaVersion?: unknown }).schemaVersion !== 'number') throw damagedFile(rel, `${rel} has no schema version.`);
}

/** A canonical document's text from the project folder, counted (src/shared/perf.ts) when it was there to read. */
async function readDoc(abs: string): Promise<string | null> {
  const text = await readIfExists(abs);
  if (text !== null) perf.count('docs.read');
  return text;
}

export async function isBuilderProject(dir: string): Promise<boolean> {
  return existsSync(join(dir, MANIFEST_FILE));
}

export interface ReadOptions {
  /**
   * Documents to use instead of what is on disk (null = absent). A file in conflict is read as the
   * version SiteOrigin Studio holds, while the external version stays untouched on disk.
   */
  overlay?: Map<string, string | null>;
  /** Read these documents and nothing from the folder (a saved version): a document not here is absent. */
  only?: Map<string, string>;
  /**
   * Texts of documents in the folder, by project-relative path, known to be what their files hold now (the format
   * scan's, still standing for their files): used instead of reading those files again. Which documents there are is
   * still read from the folder, and any other document from its file.
   */
  known?: Map<string, string>;
}

export async function readState(dir: string, opts: ReadOptions = {}): Promise<ProjectState> {
  return (await readProject(dir, opts)).state;
}

export interface ReadProject {
  state: ProjectState;
  /** The exact text each document was parsed from, by project-relative path. */
  raw: Map<string, string>;
  /** The cloud drives' conflict copies found beside the documents (#3836): left where they are, and read as none. */
  cloudCopies: CloudCopy[];
}

/**
 * What a cloud drive puts after a name for its conflict copy of a file or folder: iCloud's number from 2 (`home 2`),
 * Google Drive's number in brackets (`home (1)`), Dropbox's note (`home (conflicted copy)`, `home (Greg's conflicted
 * copy 2026-12-01)`) and OneDrive's computer name (`home-LAPTOP`).
 */
/** What a page's ID, and so its file's name, may be. */
const PAGE_ID_RE = /^[A-Za-z0-9_-]+$/;

const CLOUD_COPY_SUFFIX = /^(?: (?:[2-9]|[1-9][0-9]+)| \([1-9][0-9]*\)| \([^()]*conflicted copy[^()]*\)|-[A-Za-z0-9][A-Za-z0-9-]*)$/i;

/**
 * Whether the file at the canonical-looking path `path` belongs to a cloud drive's conflict copy, as reading the project
 * takes it (`read` reads a project file): a page or component of this format named for the ID it stores
 * (`home-LAPTOP.json` storing `home`), or the settings or an entry of a copied collection folder.
 */
export async function isCloudCopyDocument(path: string, read: (path: string) => Promise<string | null>): Promise<boolean> {
  const at =
    /^siteorigin\/(?:pages\/([^/]+)\.json|components\/([^/]+)\/component\.json|collections\/([^/]+)\/(?:collection\.json|entries\/[^/]+\.json))$/.exec(
      path
    );
  if (!at) return false;
  const name = at[1] ?? at[2] ?? at[3];
  const text = await read(at[3] === undefined ? path : collectionDocPath(at[3]));
  if (text === null) return false;
  try {
    const doc = JSON.parse(text) as { id?: unknown; schemaVersion?: unknown } | null;
    const valid =
      at[1] !== undefined ? PAGE_ID_RE.test(String(doc?.id)) : at[2] !== undefined ? isSafeId(doc?.id) : isCollectionId(doc?.id);
    return doc?.schemaVersion === SCHEMA_VERSION && valid && doc.id !== name && isCloudCopyName(name, doc.id);
  } catch {
    return false;
  }
}

/** Whether `name` (a file's without `.json`, or a folder's) is a cloud drive's conflict copy of the document `id`. */
export function isCloudCopyName(name: string, id: unknown): boolean {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    name.length > id.length &&
    name.startsWith(id) &&
    CLOUD_COPY_SUFFIX.test(name.slice(id.length))
  );
}

/**
 * The project's single documents whose conflict copies are looked for (#6446), each by its file's name. The records the
 * app keeps for itself beside them (the theme lock, the exported addresses, what a WordPress import found) are not: they
 * hold nothing the author wrote.
 */
const COPIED_DOCUMENTS = ['site', 'tokens', 'assets', 'brief', 'tasks', 'handover', 'authors'];

/**
 * The single document the file `name` in `siteorigin/` is named as a cloud drive's conflict copy of, or null
 * (`site (1).json` for `siteorigin/site.json`). These documents store no ID to tell a copy by, so a computer's name
 * counts only with a capital in it (`site-MOUNTAIN-PC.json`, `site-Saras-MacBook.json`): `site-backup.json` is a file of
 * the author's own.
 */
export function copiedDocumentPath(name: string): string | null {
  if (!name.endsWith('.json')) return null;
  const stem = name.slice(0, -'.json'.length);
  const id = COPIED_DOCUMENTS.find((d) => isCloudCopyName(stem, d));
  return id === undefined || /^-[^A-Z]*$/.test(stem.slice(id.length)) ? null : `${DOC_DIR}/${id}.json`;
}

const isText = (v: unknown): v is string => typeof v === 'string';
const isTree = (v: unknown) => isDocument(v) && isDocument((v as NodeTree).nodes) && Array.isArray((v as NodeTree).rootIds);

/** Whether `doc`, of this format, is a document `original` could be, with something of the author's in it. */
function isWholeDocument(original: string, doc: unknown): boolean {
  switch (original) {
    case `${DOC_DIR}/site.json`: {
      const site = siteDoc(doc as SiteDoc);
      return (
        [site.name, site.language, site.description, site.homePageId, site.themeId].every(isText) &&
        Array.isArray(site.pageOrder) &&
        site.pageOrder.every(isText) &&
        isDocument(site.shell) &&
        isTree(site.shell.header) &&
        isTree(site.shell.footer)
      );
    }
    case `${DOC_DIR}/tokens.json`: {
      const tokens = doc as TokensDoc;
      return (
        isDocument(tokens.overrides) &&
        Array.isArray(tokens.custom) &&
        tokens.custom.every((t) => isDocument(t) && isText(t.id)) &&
        (tokens.darkOverrides === undefined || isDocument(tokens.darkOverrides))
      );
    }
    case ASSETS_DOC: {
      const { assets } = doc as AssetsDoc;
      return (
        isDocument(assets) &&
        Object.entries(assets).every(
          ([id, a]) =>
            isDocument(a) &&
            a.id === id &&
            [a.name, a.file, a.mime, a.hash, a.kind].every(isText) &&
            a.file.startsWith('static/') &&
            (a.variants === undefined || (Array.isArray(a.variants) && a.variants.every((v) => isDocument(v) && isText(v.file))))
        )
      );
    }
    case BRIEF_FILE: {
      const brief = briefDoc(doc);
      return BRIEF_FIELDS.some((f) => briefFilled(briefText(brief, f)));
    }
    case TASKS_FILE:
      return tasksDoc(doc).items.length > 0;
    case HANDOVER_FILE:
      // A cleared note is a change too: the app keeps the file while it says where the site is published.
      return handoverNote(handoverDoc(doc)).trim() !== '' || handoverPublication(doc as ProjectHandoverDoc) !== null;
    case AUTHORS_FILE:
      return Object.keys(authorsDoc(doc).authors).length > 0;
    default:
      return false;
  }
}

/**
 * What a conflict copy of the single document `original` holds, from its file's `text`; null when that is no whole
 * document of this format, or one with nothing in it (an emptied brief).
 */
export function copiedDocument<T = unknown>(original: string, text: string): T | null {
  try {
    const doc: unknown = JSON.parse(text);
    return isDocument(doc) && (doc as { schemaVersion?: unknown }).schemaVersion === SCHEMA_VERSION && isWholeDocument(original, doc)
      ? (doc as T)
      : null;
  } catch {
    return null;
  }
}

/** What two versions of a single document are told apart by: what the author wrote, whatever order its fields are in. */
function documentContent(original: string, doc: unknown): string {
  // Where the site was published is the app's own record beside the note, and a brief's field left out reads as empty.
  if (original === HANDOVER_FILE) return handoverNote(doc as ProjectHandoverDoc);
  if (original === BRIEF_FILE) return canonicalJson(BRIEF_FIELDS.map((f) => briefText(doc as ProjectBriefDoc, f)));
  return canonicalJson(doc);
}

/** The project's documents. A document of any other format stops the read: none is converted. */
export async function readProject(dir: string, opts: ReadOptions = {}): Promise<ReadProject> {
  const readWith = async (pass?: FolderPass): Promise<ReadProject> => {
    const raw = new Map<string, string>();
    const cloudCopies: CloudCopy[] = [];
    const state = await readStoredState(dir, opts, raw, cloudCopies, pass);
    // A Public URL changed on disk (by hand, or by a merge) moves the imported old addresses as one changed here does.
    if (!opts.only) settleOldUrls(state, { read: true });
    return { state, raw, cloudCopies };
  };
  // The folders on the way to the documents are checked once for the whole read, each document's own file every time.
  // Should a folder it trusted have changed by the end, whatever the read came to is dropped and it is made again with
  // every path checked on its own (FolderPass).
  const pass = new FolderPass();
  let read: ReadProject | undefined;
  let failure: { error: unknown } | undefined;
  try {
    read = await readWith(pass);
  } catch (error) {
    failure = { error };
  }
  if (!pass.stillOwn()) return readWith();
  if (failure) throw failure.error;
  return read!;
}

async function readStoredState(
  dir: string,
  opts: ReadOptions,
  raw: Map<string, string>,
  cloudCopies: CloudCopy[],
  pass?: FolderPass
): Promise<ProjectState> {
  const only = opts.only;
  // Reading only given documents, every other document counts as absent, whatever the folder holds.
  const overlay: Map<string, string | null> = only ?? opts.overlay ?? new Map<string, string | null>();
  const text = async (rel: string): Promise<string | null> => {
    let t: string | null = null;
    if (overlay.has(rel)) t = overlay.get(rel)!;
    else if (!only) {
      // Checked first even for a known text: one is used only where its file could be read, inside the project with no
      // link leading out of it.
      const { abs } = safeJoinLooking(dir, rel, pass);
      t = opts.known?.get(rel) ?? (await readDoc(abs));
    }
    if (t !== null) raw.set(rel, t);
    return t;
  };
  const exists = (rel: string) => (overlay.has(rel) ? overlay.get(rel) !== null : !only && existsSync(join(dir, rel)));
  /** Directory entries on disk, plus overlay documents in that folder, minus overlay deletions. */
  const list = async (rel: string, pick: (overlayPath: string) => string | null): Promise<string[]> => {
    const names = new Set(!only && existsSync(join(dir, rel)) ? await fs.readdir(join(dir, rel)) : []);
    for (const [p, c] of overlay) {
      const name = pick(p);
      if (name !== null && c !== null) names.add(name);
    }
    return [...names].sort();
  };
  const manifestText = await text(MANIFEST_FILE);
  if (manifestText === null)
    throw new ProjectFormatError('This folder is not a SiteOrigin Studio project (siteorigin.project.json is missing).');
  let manifest: ProjectManifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    throw damagedFile(
      MANIFEST_FILE,
      'siteorigin.project.json is not valid JSON, so the project was not opened. If it was copied or downloaded, it may be incomplete: replace it with a complete copy, or choose another project. The folder was not changed.',
      couldNotRead(MANIFEST_FILE, NOT_JSON)
    );
  }
  if (!isDocument(manifest)) throw unreadable(MANIFEST_FILE, NOT_A_DOCUMENT);
  checkFormat(MANIFEST_FILE, manifest);
  if (!isSafeId(manifest.projectId)) throw damagedFile(MANIFEST_FILE, 'siteorigin.project.json has an invalid project ID.');
  // `unchecked`: whatever the file holds, for a document whose own check says what is wrong with it.
  const load = async <T>(rel: string, unchecked = false): Promise<T> => {
    let t: string | null;
    try {
      t = await text(rel);
    } catch (e) {
      // The fault kept, so an opening can tell a file it could not read from one that is damaged (#6469).
      throw Object.assign(unreadable(rel, (e as Error).message), { cause: e });
    }
    if (t === null) throw unreadable(rel, exists(rel) ? 'the file could not be opened' : 'the file is missing');
    let doc: unknown;
    try {
      doc = JSON.parse(t);
    } catch {
      throw unreadable(rel, NOT_JSON);
    }
    if (!unchecked && !isDocument(doc)) throw unreadable(rel, NOT_A_DOCUMENT);
    // Judged before anything reads its shape, which another format may not share.
    if (!unchecked) checkFormat(rel, doc);
    else refuseOtherFormat(rel, doc);
    return doc as T;
  };
  /** The ID a document stores, or null when its file holds no document with one: never a reason to stop the read. */
  const storedId = async (rel: string): Promise<unknown> => {
    try {
      const doc: unknown = JSON.parse((await text(rel)) ?? 'null');
      return isDocument(doc) ? (doc as { id?: unknown }).id : null;
    } catch {
      return null;
    }
  };
  /**
   * A cloud drive's conflict copy (#3836): a file or folder named for the document whose ID it stores, plus what the
   * drive adds to a copy's name, beside that document. Left where it is and read as no document, so the project opens
   * with the original. One whose original has gone since (removed after the drive made the copy) is a copy still,
   * listed as such: its name says what it is a copy of, and the file stays as it is for the author to put back or set
   * aside. Anything else that does not match its ID still stops the read.
   */
  const cloudCopy = (path: string, original: string, kind: CloudCopy['kind'], read: string[], originalThere: boolean) => {
    for (const rel of read) raw.delete(rel);
    cloudCopies.push({ path, original, kind, ...(originalThere ? {} : { originalMissing: true as const }) });
  };
  const site = siteDoc(await load<SiteDoc>(`${DOC_DIR}/site.json`));
  const tokens = await load<TokensDoc>(`${DOC_DIR}/tokens.json`);
  const assets = await load<AssetsDoc>(`${DOC_DIR}/assets.json`);
  const themeLock = exists(`${DOC_DIR}/theme-lock.json`)
    ? await load<ThemeLock>(`${DOC_DIR}/theme-lock.json`)
    : { schemaVersion: SCHEMA_VERSION, theme: { id: site.themeId, version: '0.0.0' }, components: {} };
  const pages: Record<string, PageDoc> = {};
  const pageFiles = await list(`${DOC_DIR}/pages`, (p) => p.match(/^siteorigin\/pages\/([^/]+\.json)$/)?.[1] ?? null);
  for (const f of pageFiles) {
    if (!f.endsWith('.json') || !exists(`${DOC_DIR}/pages/${f}`)) continue;
    const p = await load<PageDoc>(`${DOC_DIR}/pages/${f}`);
    const pageThere = pageFiles.includes(`${p.id}.json`) && exists(`${DOC_DIR}/pages/${p.id}.json`);
    if (p.id !== f.slice(0, -5) && PAGE_ID_RE.test(String(p.id)) && isCloudCopyName(f.slice(0, -5), p.id)) {
      cloudCopy(`${DOC_DIR}/pages/${f}`, `${DOC_DIR}/pages/${p.id}.json`, 'page', [`${DOC_DIR}/pages/${f}`], pageThere);
      continue;
    }
    if (!isDocument(p.nodes) || !Array.isArray(p.rootIds))
      throw unreadable(`${DOC_DIR}/pages/${f}`, 'its page content is missing or damaged');
    if (!PAGE_ID_RE.test(String(p.id)) || p.id !== f.slice(0, -5))
      throw damagedFile(`${DOC_DIR}/pages/${f}`, `${DOC_DIR}/pages/${f} has a mismatched id "${p.id}".`);
    pages[p.id] = p;
  }
  const components: Record<string, ComponentDefinition> = {};
  const sourcePaths = new Set<string>();
  const componentFolders = await list(
    `${DOC_DIR}/components`,
    (p) => p.match(/^siteorigin\/components\/([^/]+)\/component\.json$/)?.[1] ?? null
  );
  for (const d of componentFolders) {
    if (d.startsWith('.')) continue;
    // A folder left behind by an interrupted delete is not a component.
    if (!exists(`${DOC_DIR}/components/${d}/component.json`)) continue;
    const def = await load<ComponentDefinition>(`${DOC_DIR}/components/${d}/component.json`);
    const componentThere = isSafeId(def.id) && componentFolders.includes(def.id) && exists(componentDocPath(def.id));
    if (def.id !== d && isSafeId(def.id) && isCloudCopyName(d, def.id)) {
      cloudCopy(
        `${DOC_DIR}/components/${d}`,
        `${DOC_DIR}/components/${def.id}`,
        'component',
        [`${DOC_DIR}/components/${d}/component.json`],
        componentThere
      );
      continue;
    }
    if (!isSafeId(def.id) || def.id !== d)
      throw damagedFile(`${DOC_DIR}/components/${d}/component.json`, `${DOC_DIR}/components/${d} has a mismatched id "${def.id}".`);
    if (def.sourcePath !== undefined) {
      if (def.kind !== 'code' || def.owner !== 'project' || !CUSTOM_SOURCE_RE.test(def.sourcePath) || sourcePaths.has(def.sourcePath))
        throw new ProjectFormatError(
          `Component "${def.name}" points to a source file outside src/lib/siteorigin/custom/ or shared with another component.`
        );
      sourcePaths.add(def.sourcePath);
      // A file that is not there reads as empty code: the session tells it from an empty file by `raw` (#1540).
      def.source = (await text(def.sourcePath)) ?? '';
    }
    components[def.id] = def;
  }
  // Collections: every folder with settings or entries, so an entry whose collection has gone is noticed.
  const collectionDocs: Array<[string, unknown]> = [];
  const folders = await list(`${DOC_DIR}/collections`, (p) => collectionPathOf(p)?.collectionId ?? null);
  for (const c of folders) {
    if (c.startsWith('.')) continue;
    const dir = `${DOC_DIR}/collections/${c}`;
    // A copy of a whole collection's folder, settings and entries together, is judged by its settings before its entries.
    const collectionThere = (id: unknown) =>
      isCollectionId(id) && folders.includes(id as string) && exists(collectionDocPath(id as string));
    const copyOf = (id: unknown) => id !== c && isCollectionId(id) && isCloudCopyName(c, id);
    if (!isCollectionId(c)) {
      if (exists(`${dir}/collection.json`)) {
        const id = await storedId(`${dir}/collection.json`);
        if (copyOf(id)) {
          cloudCopy(dir, `${DOC_DIR}/collections/${id}`, 'collection', [`${dir}/collection.json`], collectionThere(id));
          continue;
        }
        raw.delete(`${dir}/collection.json`);
      }
      // Anything else in the folder (a note, a stray file) is not the project's; settings under a name no collection
      // can have would be lost without a word, so they stop the read instead.
      if (exists(`${dir}/collection.json`))
        throw new ProjectFormatError(`${dir} is not a valid collection folder name (use lowercase letters, numbers and single hyphens).`);
      continue;
    }
    // A folder left behind by an interrupted delete holds neither. Its settings are read before its entries are looked
    // for: a copy of the folder is left as it is, whatever its entries folder holds.
    if (exists(collectionDocPath(c))) {
      const settings = await load<CollectionDoc>(collectionDocPath(c));
      if (copyOf(settings.id)) {
        cloudCopy(dir, `${DOC_DIR}/collections/${settings.id}`, 'collection', [collectionDocPath(c)], collectionThere(settings.id));
        continue;
      }
      if (settings.id !== c) throw damagedFile(collectionDocPath(c), `${collectionDocPath(c)} has a mismatched id "${settings.id}".`);
      collectionDocs.push([collectionDocPath(c), settings]);
    }
    const entryFiles = await list(`${dir}/entries`, (p) => {
      const at = collectionPathOf(p);
      return at?.collectionId === c && at.entryId !== undefined ? `${at.entryId}.json` : null;
    });
    for (const f of entryFiles) {
      if (f.startsWith('.') || !f.endsWith('.json')) continue;
      const eid = f.slice(0, -5);
      const path = `${dir}/entries/${f}`;
      if (!isEntryId(eid) && exists(path)) {
        const id = await storedId(path);
        // No entry can have a name a drive gives a copy (`en_…` with letters and numbers only), so one whose original has gone is a copy still.
        if (isEntryId(id) && isCloudCopyName(eid, id)) {
          cloudCopy(
            path,
            entryDocPath(c, id as string),
            'entry',
            [path],
            entryFiles.includes(`${id}.json`) && exists(entryDocPath(c, id as string))
          );
          continue;
        }
        raw.delete(path);
      }
      if (!isEntryId(eid)) throw damagedFile(path, `${path} is not named like an entry (en_ followed by letters and numbers).`);
      if (!exists(path)) continue;
      const entry = await load<EntryDoc>(path);
      if (entry.id !== eid) throw damagedFile(path, `${path} has a mismatched id "${entry.id}".`);
      collectionDocs.push([path, entry]);
    }
  }
  const { collections, orphans, duplicates } = collectionsFromDocs(collectionDocs);
  if (orphans.length)
    throw damagedFile(
      orphans[0],
      `${orphans[0]} belongs to a collection that has no collection.json. Restore that file, or move the entry out of the project.`
    );
  if (duplicates.length)
    throw damagedFile(
      duplicates[0],
      `${duplicates[0]} has the same entry ID as an entry of another collection. Entry IDs must be unique across the project.`
    );
  const state: ProjectState = { manifest, site, tokens, assets, themeLock, pages, components, collections };
  if (exists(BRIEF_FILE)) state.brief = briefDoc(await load<unknown>(BRIEF_FILE, true));
  if (exists(TASKS_FILE)) state.tasks = tasksDoc(await load<unknown>(TASKS_FILE, true));
  if (exists(HANDOVER_FILE)) state.handover = handoverDoc(await load<unknown>(HANDOVER_FILE, true));
  if (exists(PUBLISHED_FILE)) state.published = publishedDoc(await load<unknown>(PUBLISHED_FILE, true));
  if (exists(AUTHORS_FILE)) state.authors = authorsDoc(await load<unknown>(AUTHORS_FILE, true));
  if (exists(WORDPRESS_MIGRATION_FILE))
    state.wordpressMigration = wordpressMigrationDoc(await load<unknown>(WORDPRESS_MIGRATION_FILE, true));
  // External sources: each folder's settings, checked to hold no credential before anything else reads them.
  const sources: Record<string, SourceDoc> = {};
  for (const d of await list(`${DOC_DIR}/sources`, (p) => sourcePathOf(p))) {
    if (d.startsWith('.')) continue;
    const path = `${DOC_DIR}/sources/${d}/source.json`;
    // A folder left behind by an interrupted delete holds no settings.
    if (!exists(path)) continue;
    if (!isSourceId(d))
      throw new ProjectFormatError(
        `${DOC_DIR}/sources/${d} is not a valid source folder name (use lowercase letters, numbers and single hyphens).`
      );
    const stored = await loadQuiet(text, path);
    refuseOtherFormat(path, stored);
    const doc = sourceDoc(stored, path, d);
    if (doc.converter?.code !== undefined)
      throw damagedFile(path, `${path} cannot be used: its converter's code is kept in ${converterDocPath(d)}, not in its settings.`);
    if (doc.converter) {
      const code = await text(converterDocPath(d)).catch(() => {
        throw damagedFile(converterDocPath(d), `Could not read ${converterDocPath(d)}.`);
      });
      if (code !== null && code.length > MAX_CONVERTER)
        throw damagedFile(converterDocPath(d), `${converterDocPath(d)} is longer than ${MAX_CONVERTER} characters.`);
      // One that is missing is said by the source's diagnostics, and its syncs fail until it is back.
      sources[d] = code !== null ? { ...doc, converter: { file: doc.converter.file, code } } : doc;
    } else sources[d] = doc;
  }
  if (Object.keys(sources).length) state.sources = sources;
  if (!only) await findDocumentCopies(dir, state, cloudCopies, pass);
  return state;
}

/**
 * Add the conflict copies of the single documents (#6446) to `cloudCopies`: files beside them named as a drive names a
 * copy, each a whole document that says something else than the one in `state`. Nothing names these files as the
 * project's, so any other (damaged, of another format, the same as the original) is passed over and never stops the read.
 */
async function findDocumentCopies(dir: string, state: ProjectState, cloudCopies: CloudCopy[], pass?: FolderPass): Promise<void> {
  const held: Record<string, unknown> = {
    [`${DOC_DIR}/site.json`]: state.site,
    [`${DOC_DIR}/tokens.json`]: state.tokens,
    [ASSETS_DOC]: state.assets,
    [BRIEF_FILE]: state.brief,
    [TASKS_FILE]: state.tasks,
    [HANDOVER_FILE]: state.handover,
    [AUTHORS_FILE]: state.authors
  };
  const files = await fs.readdir(join(dir, DOC_DIR), { withFileTypes: true }).catch(() => []);
  for (const name of files
    .filter((f) => f.isFile())
    .map((f) => f.name)
    .sort()) {
    const original = copiedDocumentPath(name);
    if (original === null) continue;
    const path = `${DOC_DIR}/${name}`;
    const mine = held[original];
    try {
      const text = await readDoc(safeJoinLooking(dir, path, pass).abs);
      const doc = text === null ? null : copiedDocument(original, text);
      if (doc === null) continue;
      // No welcome note here and a cleared one there say the same.
      if ((mine !== undefined || original === HANDOVER_FILE) && documentContent(original, mine) === documentContent(original, doc))
        continue;
    } catch {
      continue;
    }
    cloudCopies.push({ path, original, kind: 'document', ...(mine === undefined ? { originalMissing: true as const } : {}) });
  }
}

/**
 * A stored source's settings, read without quoting a word of the file when it is damaged: the file may hold the very
 * credential it should only name.
 */
async function loadQuiet(text: (rel: string) => Promise<string | null>, rel: string): Promise<unknown> {
  let t: string | null;
  try {
    t = await text(rel);
  } catch {
    throw damagedFile(rel, `Could not read ${rel}.`);
  }
  if (t === null) throw unreadable(rel, 'the file is missing');
  try {
    return JSON.parse(t);
  } catch {
    throw damagedFile(rel, `Could not read ${rel}: it is not valid JSON.`);
  }
}

/**
 * A stored to-do list, checked whole (every task well formed, each ID once), or the project is not read. It is kept as
 * stored, so the session's copy of the file is the file, and an edit finds it unchanged.
 */
function tasksDoc(doc: unknown): ProjectTasksDoc {
  const problem = tasksDocProblem(doc);
  if (problem) throw damagedFile(TASKS_FILE, `${TASKS_FILE} ${problem}. Restore it from a copy, or correct it.`);
  return doc as ProjectTasksDoc;
}

/**
 * A stored author directory (#4325), checked whole (every profile well formed under its own ID, each slug once), or the
 * project is not read. Kept as stored, as a to-do list is. Which library images the portraits name is Project health's
 * to say, as for the site's logo.
 */
function authorsDoc(doc: unknown): AuthorsDoc {
  const problem = authorsDocProblem(doc);
  if (problem) throw damagedFile(AUTHORS_FILE, `${AUTHORS_FILE} ${problem}. Restore it from a copy, or correct it.`);
  return doc as AuthorsDoc;
}

/** A stored WordPress migration record (#5770), checked whole, or the project is not read. Kept as stored. */
function wordpressMigrationDoc(doc: unknown): WordpressMigrationDoc {
  const problem = wordpressMigrationDocProblem(doc);
  if (problem) throw damagedFile(WORDPRESS_MIGRATION_FILE, `${WORDPRESS_MIGRATION_FILE} ${problem}. Restore it from a copy, or remove it.`);
  return doc as WordpressMigrationDoc;
}

/** A stored handover note (#2406), checked: its note is text, or the project is not read. Kept as stored. */
function handoverDoc(doc: unknown): ProjectHandoverDoc {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || typeof (doc as { note?: unknown }).note !== 'string')
    throw damagedFile(HANDOVER_FILE, `${HANDOVER_FILE} is not a handover note. Restore it from a copy, or remove it.`);
  if (typeof (doc as { schemaVersion?: unknown }).schemaVersion !== 'number')
    throw damagedFile(HANDOVER_FILE, `${HANDOVER_FILE} has no schema version. Restore it from a copy, or remove it.`);
  // Kept as stored: where the site is published is a record the note can do without, so one that is not as the app
  // writes it never stops the project (handoverPublication leaves it out where it is used, and an export re-emits only its own fields).
  return doc as ProjectHandoverDoc;
}

/** A stored record of exported addresses, checked: anything else stops the read. */
function publishedDoc(doc: unknown): PublishedDoc {
  const problem = publishedDocProblem(doc);
  if (problem)
    throw damagedFile(
      PUBLISHED_FILE,
      `${PUBLISHED_FILE} ${problem}. Restore it from a copy, or remove it: the pages’ old addresses are then kept working only from the next export.`
    );
  return doc as PublishedDoc;
}

/**
 * The stored site settings, with their Shopify connection checked (#3217): a private token written into it, or
 * anything else it cannot hold, stops the read before the project is shared, previewed or exported with it. No edit
 * writes the connection, so a hand edit is the only way such a value gets there.
 */
function siteDoc(site: SiteDoc): SiteDoc {
  const problem = site.shopify === undefined ? null : shopifyConnectionProblem(site.shopify);
  const file = `${DOC_DIR}/site.json`;
  if (problem)
    throw damagedFile(
      file,
      `${file} cannot be used: its Shopify connection is not one the website can use, as ${problem} Correct the connection, or remove it.`
    );
  return site;
}

/** A stored source's settings, checked: a credential written into them, or anything else they cannot hold, stops the read. */
function sourceDoc(doc: unknown, path: string, folder: string): SourceDoc {
  const problem = sourceDocProblem(doc, folder);
  if (problem) throw damagedFile(path, `${path} cannot be used: ${problem}`);
  return doc as SourceDoc;
}

/**
 * A stored brief, checked: each field is text when given, or the project is not read. It is kept as stored, a field
 * left out and all (read as empty), so the session's copy of the file is the file, and an edit finds it unchanged.
 */
function briefDoc(doc: unknown): ProjectBriefDoc {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc))
    throw damagedFile(BRIEF_FILE, `${BRIEF_FILE} is not a project brief. Restore it from a copy, or remove it to start the brief afresh.`);
  const d = doc as Record<string, unknown>;
  if (typeof d.schemaVersion !== 'number')
    throw damagedFile(BRIEF_FILE, `${BRIEF_FILE} has no schema version. Restore it from a copy, or remove it to start the brief afresh.`);
  for (const f of BRIEF_FIELDS)
    if (d[f] !== undefined && typeof d[f] !== 'string')
      throw damagedFile(BRIEF_FILE, `${BRIEF_FILE} has a ${f} that is not text. Restore it from a copy, or correct it.`);
  return d as unknown as ProjectBriefDoc;
}

/** Rebuild state from a document map (used by undo/redo). */
export function docsToState(docs: Map<string, string>, current: ProjectState): ProjectState {
  const parse = <T>(p: string): T | undefined => (docs.has(p) ? (JSON.parse(docs.get(p)!) as T) : undefined);
  const next: ProjectState = {
    manifest: parse('siteorigin.project.json') ?? current.manifest,
    site: parse('siteorigin/site.json') ?? current.site,
    tokens: parse('siteorigin/tokens.json') ?? current.tokens,
    assets: parse('siteorigin/assets.json') ?? current.assets,
    themeLock: parse('siteorigin/theme-lock.json') ?? current.themeLock,
    pages: {},
    components: {},
    collections: collectionsFromDocs([...docs].filter(([p]) => collectionPathOf(p)).map(([p, c]) => [p, JSON.parse(c)])).collections
  };
  // Sources the documents lack are none: a deleted one stays deleted across undo and redo.
  const sources = sourcesFromDocs([...docs].filter(([p]) => sourcePathOf(p) !== null || converterPathOf(p) !== null));
  if (Object.keys(sources).length) next.sources = sources;
  // A brief the documents lack is none: it is only a file while it holds something.
  const brief = parse<ProjectBriefDoc>(BRIEF_FILE);
  if (brief) next.brief = brief;
  // So is a to-do list: it is only a file while it holds a task.
  const tasks = parse<ProjectTasksDoc>(TASKS_FILE);
  if (tasks) next.tasks = tasks;
  // And a handover note: it is only a file while it holds one.
  const handover = parse<ProjectHandoverDoc>(HANDOVER_FILE);
  if (handover) next.handover = handover;
  const published = parse<PublishedDoc>(PUBLISHED_FILE);
  if (published) next.published = published;
  // An author directory the documents lack is none: it is only a file while it holds a profile.
  const authors = parse<AuthorsDoc>(AUTHORS_FILE);
  if (authors) next.authors = authors;
  // A migration record the documents lack is none: undoing the import that made it takes it away.
  const migration = parse<WordpressMigrationDoc>(WORDPRESS_MIGRATION_FILE);
  if (migration) next.wordpressMigration = migration;
  for (const [p, c] of docs) {
    const pm = p.match(/^siteorigin\/pages\/(.+)\.json$/);
    if (pm) next.pages[pm[1]] = JSON.parse(c);
    const cm = p.match(/^siteorigin\/components\/(.+)\/component\.json$/);
    if (cm) {
      const def = JSON.parse(c);
      if (def.sourcePath) def.source = docs.get(def.sourcePath) ?? current.components[def.id]?.source ?? '';
      next.components[def.id] = def;
    }
  }
  return next;
}
