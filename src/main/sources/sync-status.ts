import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { SourceSyncResult, SourceSyncStatus } from '@shared/api';
import { sourceSyncFailureCode } from '@shared/sources';
import { readRegularFile } from '../packs/files';
import { MAX_VALIDATOR, validators } from './transport';
import { atomicWrite, toJson } from '../project/fsutil';

/**
 * How each external source's syncs in the editor last went (#1859), kept in the project's local state
 * (`.siteorigin/source-sync.json`): never in its documents, so no export, version or undo carries it, and a failed sync
 * still changes nothing in the project. Only the times, the last success's counts, a failure's code and the validators
 * the next sync asks the source with (#4558) are kept, never a failure's words or any record, which may name what the
 * source sent.
 */

export const SOURCE_SYNC_FILE = 'source-sync.json';

/** The most the file is read at: far past what one record per source takes. */
const MAX_FILE_BYTES = 256 * 1024;

const ISO = z
  .string()
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)));
const COUNT = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const COUNTS_SCHEMA = z
  .object({ created: COUNT, updated: COUNT, unchanged: COUNT, unpublished: COUNT, removed: COUNT, kept: COUNT, images: COUNT })
  .strict();
const CACHE_SCHEMA = z
  .object({
    etag: z.string().max(MAX_VALIDATOR).optional(),
    lastModified: z.string().max(40).optional(),
    basis: z.string().regex(/^[0-9a-f]{64}$/),
    records: COUNT
  })
  .strict();
const STATUS_SCHEMA = z
  .object({
    lastSuccessAt: ISO.optional(),
    lastCounts: COUNTS_SCHEMA.optional(),
    cache: CACHE_SCHEMA.optional(),
    lastFailure: z
      .object({ at: ISO, code: z.string().max(40) })
      .strict()
      .optional()
  })
  .strict();
const FILE_SCHEMA = z.object({ sources: z.record(z.string().max(64), STATUS_SCHEMA) }).strict();

/**
 * The statuses kept at `path`: none while there is no file, nor when what is there is not one this app wrote (a link,
 * too large, another shape), which the next sync writes over. A file there that cannot be read now (its permissions,
 * the disk) is `unread`: shown as none, and never written over, as it may hold other sources' statuses.
 */
export async function readSourceSyncStatus(path: string): Promise<{ statuses: Record<string, SourceSyncStatus>; unread?: true }> {
  let text: string;
  try {
    const dir = await fs.lstat(dirname(path)).catch(() => null);
    if (dir && !dir.isDirectory()) return { statuses: {}, unread: true };
    text = (await readRegularFile(path, MAX_FILE_BYTES)).toString('utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // Replaced while it was read: what is there now may be a file of statuses, so it is never written over.
    if (!code && /changed while/.test((e as Error).message)) return { statuses: {}, unread: true };
    // None yet, or not a file of statuses at all (a link, a folder, too large): the next sync writes a new one.
    return code && code !== 'ENOENT' && code !== 'ELOOP' ? { statuses: {}, unread: true } : { statuses: {} };
  }
  let read;
  try {
    read = FILE_SCHEMA.safeParse(JSON.parse(text));
  } catch {
    return { statuses: {} };
  }
  if (!read.success) return { statuses: {} };
  const statuses: Record<string, SourceSyncStatus> = {};
  for (const [id, status] of Object.entries(read.data.sources)) {
    if (id === '__proto__') continue;
    const { cache, ...rest } = status;
    // Validators that do not read as such are let go: the next sync reads the source whole.
    const valid = cache && validators(cache);
    const kept = cache && valid ? { cache: { basis: cache.basis, records: cache.records, ...valid } } : {};
    statuses[id] = {
      ...rest,
      ...kept,
      ...(status.lastFailure ? { lastFailure: { ...status.lastFailure, code: sourceSyncFailureCode(status.lastFailure.code) } } : {})
    };
  }
  return { statuses };
}

/** Write `statuses` whole at `path`, in place of what was there. Resolves with whether it was written. */
export async function writeSourceSyncStatus(path: string, statuses: Record<string, SourceSyncStatus>): Promise<boolean> {
  const dir = await fs.lstat(dirname(path)).catch(() => null);
  if (!dir?.isDirectory()) return false;
  return atomicWrite(path, toJson({ sources: statuses }));
}

/**
 * Whether a sync's result is one to keep: a sync that ran and ended, whether or not it brought anything in. One the
 * project's closing or a stop ended is not, nor one a cooldown kept from starting (#4558); the status from before it stands.
 */
export const keptSyncResult = (r: SourceSyncResult): boolean =>
  r.ok || (r.code !== 'closed' && r.code !== 'stopped' && r.code !== 'cooldown');

/** `statuses` as the editor is shown them: without what the next syncs ask their sources with (#4558). */
export function shownSyncStatus(statuses: Record<string, SourceSyncStatus>): Record<string, SourceSyncStatus> {
  const out: Record<string, SourceSyncStatus> = {};
  for (const [id, status] of Object.entries(statuses)) {
    const shown = { ...status };
    delete shown.cache;
    out[id] = shown;
  }
  return out;
}

/**
 * `statuses` with source `sourceId`'s sync ended at `at` with result `r`: a success is its new last success and clears
 * any failure, and keeps only the validators it read (#4558); a failure is kept beside the last success, which keeps
 * its validators. Statuses of sources the project no longer has (`known`) go.
 */
export function withSyncResult(
  statuses: Record<string, SourceSyncStatus>,
  known: ReadonlySet<string>,
  sourceId: string,
  r: SourceSyncResult,
  at: string
): Record<string, SourceSyncStatus> {
  const out: Record<string, SourceSyncStatus> = {};
  for (const [id, status] of Object.entries(statuses)) if (known.has(id) && id !== sourceId) out[id] = status;
  const was = Object.hasOwn(statuses, sourceId) ? statuses[sourceId] : {};
  out[sourceId] = r.ok
    ? {
        lastSuccessAt: at,
        lastCounts: {
          created: r.created,
          updated: r.updated,
          unchanged: r.unchanged,
          unpublished: r.unpublished,
          removed: r.removed,
          kept: r.kept,
          images: r.images
        },
        ...(r.cache ? { cache: r.cache } : {})
      }
    : {
        ...(was.lastSuccessAt ? { lastSuccessAt: was.lastSuccessAt } : {}),
        ...(was.lastCounts ? { lastCounts: was.lastCounts } : {}),
        ...(was.cache ? { cache: was.cache } : {}),
        lastFailure: { at, code: sourceSyncFailureCode(r.code) }
      };
  return out;
}
