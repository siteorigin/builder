import { promises as fs } from 'node:fs';
import { RESPONSIVE_SCOPES } from '@shared/responsive-scopes';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { ExportFormat, ExportNote, RecentExport } from '@shared/api';
import type { ExportedForms } from '@shared/first-steps-record';
import type { WebsitePrint } from './later-edits';
import { readRegularFile } from './packs/files';
import { atomicWrite, toJson } from './project/fsutil';

/**
 * The project's exports from this computer (#2137), kept in its local state (`.siteorigin/export-history.json`), so
 * Recent exports and what changed since the website was last exported are still there when the author comes back to
 * the project weeks later. Never in its documents, so no version, copy for a collaborator or undo carries it: another
 * computer's exports went to folders this one does not have.
 */

export const EXPORT_HISTORY_FILE = 'export-history.json';

/** How many exports are kept, newest first. */
export const KEPT_EXPORTS = 10;

/** The most the file is read at: far past ten exports and the print of a website of thousands of pages. */
const MAX_FILE_BYTES = 16 * 1024 * 1024;

/** The website as it was last delivered from this computer: when, where, and the print of what it was built from. */
export interface WebsiteBaseline {
  exportedAt: string;
  path: string;
  format: ExportFormat;
  revision: number;
  print: WebsitePrint;
  /** Where its contact and signup forms send (pipeline/visitor-action exportedPrints): none for a holding page (#6859). */
  forms: ExportedForms;
  /** It delivered the holding page alone (Coming soon or Maintenance), so no post is in the files (#5709). */
  holding?: true;
  /**
   * Every export made before this time is missing a library file or endpoint it has (#6865): a change the exports'
   * digests leave out, seen by then against the website export before it.
   */
  outdatedBefore?: string;
}

export interface ExportHistory {
  /** Newest first, as Recent exports lists them, without what belonged to the opening that made them (a preview). */
  exports: RecentExport[];
  website?: WebsiteBaseline;
}

const ISO = z
  .string()
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)));
const PATH = z.string().min(1).max(4096);
const FORMAT = z.enum(['folder', 'zip']);
/** The most notes an export keeps: past what any export says, so a file of more is not one this app wrote. */
const KEPT_NOTES = 500;
const ID = z.string().min(1).max(200);
const OWNER = z.object({ kind: z.enum(['page', 'shell', 'component', 'template', 'archive']), id: ID }).strict();
const FIELD = z.string().min(1).max(100);
/** Where a note's fix is, as the editor follows it (EditorDestination): each kind with what it needs to be followed. */
const DESTINATION = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('form'),
      owner: OWNER,
      nodeId: ID,
      setting: z.enum(['connection', 'service', 'turnstile', 'fieldKeys', 'fieldChoices', 'formName']),
      itemId: ID.optional()
    })
    .strict(),
  z.object({ kind: z.literal('site'), field: FIELD, from: z.string().min(1).max(2000).optional() }).strict(),
  z.object({ kind: z.literal('siteSection'), section: z.literal('site-shopify') }).strict(),
  z.object({ kind: z.literal('pageSeo'), pageId: ID, field: FIELD }).strict(),
  z
    .object({ kind: z.literal('entry'), collectionId: ID, entryId: ID, field: FIELD, picture: z.number().int().nonnegative().optional() })
    .strict(),
  z.object({ kind: z.literal('element'), owner: OWNER, nodeId: ID, entryId: ID.optional() }).strict(),
  z.object({ kind: z.literal('colors'), scheme: z.enum(['light', 'dark']), token: ID.optional() }).strict(),
  z
    .object({
      kind: z.literal('prop'),
      owner: OWNER,
      nodeId: ID,
      prop: ID,
      itemId: ID.optional(),
      field: ID.optional(),
      control: z.enum(['alt', 'text', 'replace']).optional()
    })
    .strict(),
  z
    .object({
      kind: z.literal('style'),
      owner: OWNER,
      nodeId: ID,
      partId: ID.optional(),
      prop: z.enum(['color', 'background']).optional(),
      scope: z.enum(RESPONSIVE_SCOPES).optional()
    })
    .strict()
]);
const WORDS = z.string().max(2000).optional();
const NOTE = z.object({
  message: z.string().max(20_000),
  destination: z.unknown().optional(),
  // A form note's words in parts (#5946), which say it briefly on an earlier export (#6865).
  place: WORDS,
  subject: WORDS,
  cause: WORDS,
  remedy: WORDS,
  beforeSharing: z.literal(true).optional()
});
const EXPORT = z
  .object({
    kind: z.enum(['site', 'source']),
    format: FORMAT,
    path: PATH,
    revision: z.number().int().nonnegative(),
    exportedAt: ISO,
    notes: z.array(z.unknown()).optional(),
    netlifyForms: z.boolean().optional(),
    laterEdits: z.literal(true).optional(),
    privateNotes: z.literal(true).optional(),
    publishedOnly: z.literal(true).optional(),
    server: z.literal(true).optional(),
    holding: z.literal(true).optional(),
    sum: z.string().max(64).optional(),
    sampleContacts: z.array(z.string().max(500)).max(50).optional()
  })
  .strict();
const PART = z
  .object({
    h: z.string().max(64),
    n: z.string().max(2000).optional(),
    c: z.string().max(200).optional(),
    f: z.literal(true).optional(),
    held: z.literal(true).optional()
  })
  .strict();
const WEBSITE = z
  .object({
    exportedAt: ISO,
    path: PATH,
    format: FORMAT,
    revision: z.number().int().nonnegative(),
    print: z.record(z.string().max(512), PART),
    forms: z
      .object({
        contact: z.string().optional(),
        signup: z.string().optional(),
        host: z.literal('cloudflare').optional(),
        reach: z.array(z.string()).optional()
      })
      .strict(),
    holding: z.literal(true).optional(),
    outdatedBefore: ISO.optional()
  })
  .strict();
const FILE_SCHEMA = z.object({ exports: z.array(z.unknown()).max(KEPT_EXPORTS), website: z.unknown().optional() }).strict();

/**
 * The notes an export kept, as the editor can show them: the first few, each with its words, and with where to fix it
 * only when that is a place the editor can follow. A note this app did not write is left out, never the export.
 */
function readNotes(notes: readonly unknown[]): ExportNote[] {
  return notes.slice(0, KEPT_NOTES).flatMap((n): ExportNote[] => {
    const note = NOTE.safeParse(n);
    if (!note.success) return [];
    const { message, destination: to, place, subject, cause, remedy, beforeSharing } = note.data;
    const destination = to === undefined ? null : DESTINATION.safeParse(to);
    return [
      {
        message,
        ...(destination?.success ? { destination: destination.data as ExportNote['destination'] } : {}),
        ...(place !== undefined ? { place } : {}),
        ...(subject !== undefined ? { subject } : {}),
        ...(cause !== undefined ? { cause } : {}),
        ...(remedy !== undefined ? { remedy } : {}),
        ...(beforeSharing ? { beforeSharing } : {})
      }
    ];
  });
}

const EMPTY: ExportHistory = { exports: [] };

/**
 * The history kept at `path`: none while there is no file, nor when what is there is not one this app wrote (a link,
 * too large, another shape), which the next export writes over. A file there that cannot be read now (its permissions,
 * the disk) is `unread`: shown as none, and never written over.
 */
export async function readExportHistory(path: string): Promise<{ history: ExportHistory; unread?: true }> {
  let text: string;
  try {
    const dir = await fs.lstat(dirname(path)).catch(() => null);
    if (dir && !dir.isDirectory()) return { history: EMPTY, unread: true };
    text = (await readRegularFile(path, MAX_FILE_BYTES)).toString('utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (!code && /changed while/.test((e as Error).message)) return { history: EMPTY, unread: true };
    return code && code !== 'ENOENT' && code !== 'ELOOP' ? { history: EMPTY, unread: true } : { history: EMPTY };
  }
  let read;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
    read = FILE_SCHEMA.safeParse(raw);
  } catch {
    return { history: EMPTY };
  }
  if (!read.success) return { history: EMPTY };
  // Each export, and the last website export, read on its own: one this app did not write leaves out only itself.
  const exports = read.data.exports.flatMap((e): RecentExport[] => {
    const one = EXPORT.safeParse(e);
    if (!one.success) return [];
    const { notes, ...rest } = one.data;
    return [{ ...rest, ...(notes ? { notes: readNotes(notes) } : {}) }];
  });
  const website = read.data.website === undefined ? null : WEBSITE.safeParse(read.data.website);
  // A part named `__proto__` is no part of a print this app writes: the print is left out, as one never made.
  const print = (raw as { website?: { print?: object } }).website?.print;
  if (!website?.success || (print && Object.hasOwn(print, '__proto__'))) return { history: { exports } };
  return { history: { exports, website: website.data as WebsiteBaseline } };
}

/** Write `history` whole at `path`, in place of what was there. Resolves with whether it was written. */
export async function writeExportHistory(path: string, history: ExportHistory): Promise<boolean> {
  const dir = await fs.lstat(dirname(path)).catch(() => null);
  if (!dir?.isDirectory()) return false;
  // A link there is no history of this app's (readExportHistory): it is replaced, never written through.
  return atomicWrite(path, toJson({ exports: keptExports(history.exports), ...(history.website ? { website: history.website } : {}) }), {
    replaceEntry: true
  });
}

/** The exports as they are kept: the newest few, without the opening's preview or the browser check it reruns. */
export function keptExports(exports: readonly RecentExport[]): RecentExport[] {
  return exports.slice(0, KEPT_EXPORTS).map(({ previewUrl: _preview, browserCheck: _check, notes, ...kept }) => {
    void [_preview, _check];
    return { ...kept, ...(notes ? { notes: notes.slice(0, KEPT_NOTES) } : {}) };
  });
}
