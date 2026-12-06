/**
 * Constants and small helpers ProjectSession (session.ts) shares with the modules it delegates to (session-*.ts), kept
 * here so none of them imports session.ts.
 */
import { randomBytes } from 'node:crypto';
import { NOTE_CHANGE_SCHEMA } from '@shared/live/notes';
import { ASSET_TOKEN_RE } from './asset-files';
import { CUSTOM_DIR } from '@generator/index';
import { SERVER_HEADERS_FILE, VERCEL_CONFIG_FILE } from '@generator/host-redirects';
import { toJson } from './fsutil';
import { DOC_DIR } from './documents';
import { heldAsMedia } from './versions';
import type { HistoryEntry, PendingNotes } from './session-types';

export const LOCAL_DIR = '.siteorigin';

/** The files at a project's top that build its website, besides its documents. */
export const BUILD_FILES = new Set(['package.json', 'package-lock.json', 'jsconfig.json', 'vite.config.js', 'vite.config.ts', 'svelte.config.js', VERCEL_CONFIG_FILE, SERVER_HEADERS_FILE]);

/** A file directly in the library's folder, where imports go. */
const LIBRARY_FOLDER_FILE = /^static\/assets\/[^/]+$/;

/**
 * Whether a project file a snapshot takes can be one of the website's written by hand: source that is no authored
 * component (a document holds those), a public file, or a file that builds the website. A file in the library's folder
 * named as the app names an import is the library's, kept there for Undo once removed; any other there is the author's.
 */
export const writtenByHand = (path: string) =>
  BUILD_FILES.has(path) || (path.startsWith('src/') && !path.startsWith(`${CUSTOM_DIR}/`)) || (heldAsMedia(path) && !(LIBRARY_FOLDER_FILE.test(path) && ASSET_TOKEN_RE.test(path)));

export const UNSETTLED = 'An earlier save did not finish, so nothing more is saved until the project is closed and reopened.';

export const LOCK_UNCHECKED = 'The project lock could not be checked, so nothing was changed. Try again.';

/** A page's document path, capturing the page ID. */
export const PAGE_DOC = new RegExp(`^${DOC_DIR}/pages/([^/]+)\\.json$`);

/**
 * The manifest's fields saved outside History: how the working copy opens for editing (Content mode, #2403) and whether
 * its writer updates the live site (#3069). A step is told apart from the manifest it left without them, and puts back
 * a manifest that keeps them as they are now, so turning one on never stops an earlier rename being undone.
 */
export const OUTSIDE_HISTORY = ['editingMode', 'publishPostsLive'] as const;

export const historyManifest = (text: string): Record<string, unknown> => {
  const m = JSON.parse(text) as Record<string, unknown>;
  for (const k of OUTSIDE_HISTORY) delete m[k];
  return m;
};

/** Whether two JSON values are the same document, key order aside: a null is never an absent key. */
export const sameDocument = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameDocument(v, b[i]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && sameDocument((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

export class DiskConflictError extends Error {
  constructor(public path: string) {
    super(`${path} was changed outside SiteOrigin Builder. Your edit was not saved so the external change is kept.`);
  }
}

/** Validation codes that make a project unsafe to generate from. */
export const FATAL_CODES = new Set(['HOME_MISSING', 'PAGE_MISSING', 'PAGE_ORPHAN', 'ROUTE_INVALID', 'ROUTE_DUPLICATE', 'HOME_ROUTE', 'REDIRECT_INVALID', 'REDIRECT_TARGET', 'NODE_MISSING', 'NODE_SHARED', 'DEF_MISSING']);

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
