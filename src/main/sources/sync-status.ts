import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { SourceSyncResult, SourceSyncStatus } from '@shared/api';
import { sourceSyncFailureCode } from '@shared/sources';
import { readRegularFile } from '../packs/files';
import { atomicWrite, toJson } from '../project/fsutil';

/**
 * How each external source's syncs in the editor last went (#1859), kept in the project's local state
 * (`.siteorigin/source-sync.json`): never in its documents, so no export, version or undo carries it, and a failed sync
 * still changes nothing in the project. Only the times and a failure's code are kept, never its words, which may name
 * what the source sent.
 */

export const SOURCE_SYNC_FILE = 'source-sync.json';

/** The most the file is read at: far past what one record per source takes. */
const MAX_FILE_BYTES = 256 * 1024;

const ISO = z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)));
const STATUS_SCHEMA = z
  .object({
    lastSuccessAt: ISO.optional(),
    lastFailure: z.object({ at: ISO, code: z.string().max(40) }).strict().optional()
  })
  .strict();
const FILE_SCHEMA = z.object({ sources: z.record(z.string().max(64), STATUS_SCHEMA) }).strict();

/**
 * The statuses kept at `path`: none while there is no file, nor when what is there is not one this app wrote (a link,
 * too large, another shape), which the next sync writes over.
 */
export async function readSourceSyncStatus(path: string): Promise<Record<string, SourceSyncStatus>> {
  try {
    const dir = await fs.lstat(dirname(path)).catch(() => null);
    if (dir && !dir.isDirectory()) return {};
    const read = FILE_SCHEMA.safeParse(JSON.parse((await readRegularFile(path, MAX_FILE_BYTES)).toString('utf8')));
    if (!read.success) return {};
    const out: Record<string, SourceSyncStatus> = {};
    for (const [id, status] of Object.entries(read.data.sources)) {
      if (id === '__proto__') continue;
      out[id] = status.lastFailure ? { ...status, lastFailure: { ...status.lastFailure, code: sourceSyncFailureCode(status.lastFailure.code) } } : status;
    }
    return out;
  } catch {
    return {};
  }
}

/** Write `statuses` whole at `path`, in place of what was there. Resolves with whether it was written. */
export async function writeSourceSyncStatus(path: string, statuses: Record<string, SourceSyncStatus>): Promise<boolean> {
  const dir = await fs.lstat(dirname(path)).catch(() => null);
  if (!dir?.isDirectory()) return false;
  return atomicWrite(path, toJson({ sources: statuses }));
}

/**
 * Whether a sync's result is one to keep: a sync that ran and ended, whether or not it brought anything in. One the
 * project's closing or a stop ended is not; the status from before it stands.
 */
export const keptSyncResult = (r: SourceSyncResult): boolean => r.ok || (r.code !== 'closed' && r.code !== 'stopped');

/**
 * `statuses` with source `sourceId`'s sync ended at `at` with result `r`: a success is its new last success and clears
 * any failure; a failure is kept beside the last success. Statuses of sources the project no longer has (`known`) go.
 */
export function withSyncResult(statuses: Record<string, SourceSyncStatus>, known: ReadonlySet<string>, sourceId: string, r: SourceSyncResult, at: string): Record<string, SourceSyncStatus> {
  const out: Record<string, SourceSyncStatus> = {};
  for (const [id, status] of Object.entries(statuses)) if (known.has(id) && id !== sourceId) out[id] = status;
  const was = Object.hasOwn(statuses, sourceId) ? statuses[sourceId] : {};
  out[sourceId] = r.ok ? { lastSuccessAt: at } : { ...(was.lastSuccessAt ? { lastSuccessAt: was.lastSuccessAt } : {}), lastFailure: { at, code: sourceSyncFailureCode(r.code) } };
  return out;
}
