/**
 * Constants and small helpers ProjectSession (session.ts) shares with the modules it delegates to (session-*.ts), kept
 * here so none of them imports session.ts.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { NOTE_CHANGE_SCHEMA } from '@shared/live/notes';
import { ASSET_TOKEN_RE } from './asset-files';
import { CUSTOM_DIR } from '@shared/component-paths';
import { SERVER_HEADERS_FILE, VERCEL_CONFIG_FILE } from '@generator/host-redirects';
import { readIfExists, toJson } from './fsutil';
import { DOC_DIR, foreignFormat, ProjectFormatError } from './documents';
import { heldAsMedia } from './versions';
import type { HistoryEntry, HistoryFile, PendingNotes } from './session-types';
import type { ToolError } from '@shared/ops';
import type { FileText } from '@shared/api';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { Diagnostic } from '@pipeline/validate';
import { browserGlobalLine } from '../codecheck';
import { formatRefusal } from '@shared/format';
import { join } from 'node:path';

export const LOCAL_DIR = '.siteorigin';

/** The files at a project's top that build its website, besides its documents. */
export const BUILD_FILES = new Set([
  'package.json',
  'package-lock.json',
  'jsconfig.json',
  'vite.config.js',
  'vite.config.ts',
  'svelte.config.js',
  VERCEL_CONFIG_FILE,
  SERVER_HEADERS_FILE
]);

/** A file directly in the library's folder, where imports go. */
const LIBRARY_FOLDER_FILE = /^static\/assets\/[^/]+$/;

/**
 * Whether a project file a snapshot takes can be one of the website's written by hand: source that is no authored
 * component (a document holds those), a public file, or a file that builds the website. A file in the library's folder
 * named as the app names an import is the library's, kept there for Undo once removed; any other there is the author's.
 */
export const writtenByHand = (path: string) =>
  BUILD_FILES.has(path) ||
  (path.startsWith('src/') && !path.startsWith(`${CUSTOM_DIR}/`)) ||
  (heldAsMedia(path) && !(LIBRARY_FOLDER_FILE.test(path) && ASSET_TOKEN_RE.test(path)));

export const UNSETTLED =
  'An earlier save did not finish, so nothing more is saved until it is finished: choose Retry in Project health, or close and reopen the project.';

export const LOCK_UNCHECKED = 'The project lock could not be checked, so nothing was changed. Try again.';

/** A page's document path, capturing the page ID. */
export const PAGE_DOC = new RegExp(`^${DOC_DIR}/pages/([^/]+)\\.json$`);

/**
 * The manifest's fields saved outside History: how the working copy opens for editing (Content mode, #2403), whether
 * its writer updates the live site (#3069), and the project's own name (#4144). A step is told apart from the manifest it left without them, and puts back
 * a manifest that keeps them as they are now, so turning one on never stops an earlier rename being undone.
 */
export const OUTSIDE_HISTORY = ['editingMode', 'publishPostsLive', 'workingCopyName'] as const;

export const historyManifest = (text: string): Record<string, unknown> => {
  const m = JSON.parse(text) as Record<string, unknown>;
  for (const k of OUTSIDE_HISTORY) delete m[k];
  return m;
};

/** Whether two JSON values are the same document, key order aside: a null is never an absent key. */
export const sameDocument = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameDocument(v, b[i]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length &&
    ka.every((k) => Object.hasOwn(b, k) && sameDocument((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
};

export class DiskConflictError extends Error {
  constructor(public path: string) {
    super(`${path} was changed outside SiteOrigin Builder. Your edit was not saved so the external change is kept.`);
  }
}

/** Validation codes that make a project unsafe to generate from. */
export const FATAL_CODES = new Set([
  'HOME_MISSING',
  'PAGE_MISSING',
  'PAGE_ORPHAN',
  'ROUTE_INVALID',
  'ROUTE_DUPLICATE',
  'HOME_ROUTE',
  'REDIRECT_INVALID',
  'REDIRECT_TARGET',
  'NODE_MISSING',
  'NODE_SHARED',
  'DEF_MISSING'
]);

/** A held conflict is settled when the file on disk is Builder's version again: present or absent alike. */
export function settledOnDisk(path: string, disk: string | null, builder: string | null): boolean {
  return (disk === null) === (builder === null) && sameContent(path, disk, builder);
}

/** A pending note move's ID. */
export const pendingId = () => `n${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

/**
 * The note changes an AI step makes (#2000) as History moves over it the way `direction` says: the step's own changes
 * that way, the other way on a step that takes a run back (notesBack). None on a step without them, or whose record is
 * not one this app wrote.
 */
export function notesOf(entry: HistoryEntry, direction: 'forward' | 'back'): PendingNotes[] {
  const changes = Array.isArray(entry.notes) ? entry.notes.filter((c) => NOTE_CHANGE_SCHEMA.safeParse(c).success) : [];
  if (!changes.length) return [];
  return [{ id: pendingId(), changes, direction: entry.notesBack ? (direction === 'forward' ? 'back' : 'forward') : direction }];
}

/** Whether a document on disk says what the project holds: the same text, or for JSON the same value however it is laid out. */
export function sameContent(path: string, disk: string | null, expected: string | null): boolean {
  if (disk === expected) return true;
  if (path.endsWith('.json')) {
    if (disk === null) return expected === null || path === 'siteorigin/theme-lock.json';
    if (expected === null) return false;
    try {
      return toJson(JSON.parse(disk)) === toJson(JSON.parse(expected));
    } catch {
      return false;
    }
  }
  return (disk ?? '') === (expected ?? '');
}

/** A change its guard refused at the last moment (CommitOptions.guard): nothing of it was written. */
export class GuardRefusal extends Error {
  constructor(readonly refusal: ToolError) {
    super(refusal.message);
  }
}

/** A project code component with no file (#1540), as Project health and the export say it. */
export function missingCodeMessage(name: string, path: string): string {
  return `The code component “${name}” has no file at ${path}: it was moved or deleted outside SiteOrigin Builder. Put the file back, or remove the component and its placements.`;
}

/** What each code definition's source says of browser-only objects touched while its page renders (see browserGlobalLine), worked out once per definition. */
const browserGlobalLines = new WeakMap<ComponentDefinition, number | null>();

/**
 * The project's own code components that touch a browser-only object (window, document, localStorage) while their page
 * renders on the server (#2823): saving one is allowed, but the site cannot be prerendered while it does, so it stays in
 * Project health until the code uses it inside onMount or $effect, or behind a browser check. Placed or not, since
 * placing it is a click away. Theme components are the theme's to keep.
 */
export function browserGlobalDiagnostics(state: ProjectState): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const def of Object.values(state.components)) {
    if (def.kind !== 'code' || def.owner !== 'project' || typeof def.source !== 'string') continue;
    let line = browserGlobalLines.get(def);
    if (line === undefined) browserGlobalLines.set(def, (line = browserGlobalLine(def.source)));
    if (line === null) continue;
    out.push({
      severity: 'warning',
      code: 'CODE_BROWSER_GLOBAL',
      owner: { kind: 'component', id: def.id },
      message: `${def.name}: Its code uses a browser-only object (window, document, localStorage) on line ${line} while the page is built, so pages that show it cannot be prerendered. Use it inside onMount or $effect, or behind a typeof window check.`
    });
  }
  return out;
}

/** The refusal of an interrupted save another format made: replaying it here would write that format. */
export const foreignJournal = (version: number) =>
  new ProjectFormatError(`${formatRefusal('This project’s unfinished save', version)} Nothing was changed.`);

/**
 * Refuse an interrupted AI run whose rollback would write a document of another format: the project's files can have
 * been put back from elsewhere since the run stopped, and read as current while the versions it saved are not.
 */
export async function assertKnownRollback(dir: string) {
  const marker = await readIfExists(join(dir, LOCAL_DIR, 'sessions', 'active-run.json'));
  let paths: unknown;
  try {
    paths = marker ? (JSON.parse(marker) as { paths?: unknown } | null)?.paths : undefined;
  } catch {
    return; // recovery discards an unreadable marker
  }
  if (!paths || typeof paths !== 'object') return;
  for (const [path, d] of Object.entries(paths as Record<string, { before?: unknown } | null>)) {
    const blob = d?.before;
    if (typeof blob !== 'string' || !/^[a-f0-9]{64}$/.test(blob)) continue;
    const text = await readIfExists(join(dir, LOCAL_DIR, 'history', 'blobs', `${blob}.json`));
    // A version that is missing or damaged is held for the author by the recovery itself.
    const version = text === null ? null : foreignFormat(path, text);
    if (version !== null)
      throw new ProjectFormatError(`${formatRefusal(`This project’s unfinished AI change to ${path}`, version)} Nothing was changed.`);
  }
}

/** History with these note moves pending as well, after any still pending. */
export function withNotesPending(h: HistoryFile, pending: PendingNotes[] | undefined): HistoryFile {
  return pending?.length ? { ...h, notesPending: [...(Array.isArray(h.notesPending) ? h.notesPending : []), ...pending] } : h;
}

/** Compare disk content with the expected document, ignoring JSON formatting and treating a missing authored source as empty. */
/** The list of saved copies, in the recovery folder beside them. */
export const SAVED_COPIES = 'copies.json';

/** History as its file holds it, with the project's revision as it is written (HistoryFile.revision), when known. */
export function historyText(history: HistoryFile, revision: number | undefined): string {
  const { revision: _revision, ...rest } = history;
  return toJson(revision === undefined ? rest : { ...rest, revision });
}

/** The project's revision History recorded as it was written (HistoryFile.revision), or 0 when it recorded none. */
export function historyRevision(file: HistoryFile | null): number {
  const r = file?.revision;
  return Number.isSafeInteger(r) && r! >= 0 ? r! : 0;
}

/** A file's text, or null when it is not there. Any other failure to read it is thrown: never taken for no file. */
export function readPresent(path: string): Promise<string | null> {
  return fs.readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
}

/** The largest version shown as text when comparing or reading a saved copy. */
export const TEXT_LIMIT = 512 * 1024;

/** A version of a file as text to show, or why it is not shown: too large, or not text (a font, an image). */
export function textOf(content: string | Buffer): FileText {
  if (typeof content === 'string')
    return Buffer.byteLength(content) > TEXT_LIMIT ? { state: 'too-large' } : { state: 'text', text: content };
  if (content.length > TEXT_LIMIT) return { state: 'too-large' };
  const text = content.toString('utf8');
  if (content.includes(0) || !Buffer.from(text, 'utf8').equals(content)) return { state: 'binary' };
  return { state: 'text', text };
}
