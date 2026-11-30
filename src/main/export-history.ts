import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { ExportFormat, RecentExport } from '@shared/api';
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
}

export interface ExportHistory {
  /** Newest first, as Recent exports lists them, without what belonged to the opening that made them (a preview). */
  exports: RecentExport[];
  website?: WebsiteBaseline;
}

const ISO = z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)));
const PATH = z.string().min(1).max(4096);
const FORMAT = z.enum(['folder', 'zip']);
const NOTE = z.object({ message: z.string().max(20_000), destination: z.object({ kind: z.string() }).passthrough().optional() }).strict();
const EXPORT = z
  .object({
    kind: z.enum(['site', 'source']),
    format: FORMAT,
    path: PATH,
    revision: z.number().int().nonnegative(),
    exportedAt: ISO,
    notes: z.array(NOTE).max(500).optional(),
    netlifyForms: z.boolean().optional(),
    laterEdits: z.literal(true).optional()
  })
  .strict();
const PART = z.object({ h: z.string().max(64), n: z.string().max(2000).optional(), c: z.string().max(200).optional(), f: z.literal(true).optional() }).strict();
const FILE_SCHEMA = z
  .object({
    exports: z.array(EXPORT).max(KEPT_EXPORTS),
    website: z.object({ exportedAt: ISO, path: PATH, format: FORMAT, revision: z.number().int().nonnegative(), print: z.record(z.string().max(400), PART) }).strict().optional()
  })
  .strict();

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
  const { exports, website } = read.data;
  // A part named `__proto__` is no part of a print this app writes: the print is left out, as one never made.
  const print = (raw as { website?: { print?: object } }).website?.print;
  if (print && Object.hasOwn(print, '__proto__')) return { history: { exports: exports as RecentExport[] } };
  return { history: { exports: exports as RecentExport[], ...(website ? { website: website as WebsiteBaseline } : {}) } };
}

/** Write `history` whole at `path`, in place of what was there. Resolves with whether it was written. */
export async function writeExportHistory(path: string, history: ExportHistory): Promise<boolean> {
  const dir = await fs.lstat(dirname(path)).catch(() => null);
  if (!dir?.isDirectory()) return false;
  return atomicWrite(path, toJson({ exports: keptExports(history.exports), ...(history.website ? { website: history.website } : {}) }));
}

/** The exports as they are kept: the newest few, without the opening's preview or the browser check it reruns. */
export function keptExports(exports: readonly RecentExport[]): RecentExport[] {
  return exports.slice(0, KEPT_EXPORTS).map(({ previewUrl: _preview, browserCheck: _check, ...kept }) => {
    void [_preview, _check];
    return kept;
  });
}
