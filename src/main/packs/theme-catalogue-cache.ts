/**
 * The theme catalogue's saved copy (#4985): the last index the app verified, exactly as it was fetched, and what the
 * app remembers of every index it accepted (CatalogueIndexSeen: the highest sequence and the releases and revocations
 * they named), in one file in `userData` written in one step, so the copy and its history never part. Each catalogue
 * has a file of its own (catalogueCacheFile), so a launch pointed at another catalogue never leaves a history behind
 * that refuses the production one afterwards (#5136).
 *
 * Reading it trusts nothing: the service checks the saved file again against the history saved with it before it
 * shows anything from it (theme-catalogue.ts). A record that can't be read is treated as none, and the next index
 * that verifies takes its place.
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { z } from 'zod';
import { atomicWrite } from '../project/fsutil';
import { CATALOGUE_INDEX_LIMITS, type CatalogueIndexSeen } from './catalogue-index';

/** The saved copy's file name in `userData` for the catalogue whose index is at `url`: one file per catalogue. */
export function catalogueCacheFile(url: string): string {
  return `theme-catalog-${createHash('sha256').update(url).digest('hex').slice(0, 16)}.json`;
}

/** The most the saved record may be: the signed file as base64, and the history beside it. */
export const CATALOGUE_CACHE_MAX_BYTES = 2 * CATALOGUE_INDEX_LIMITS.bytes + 8 * 1024 * 1024;

export interface ThemeCatalogueCacheRecord {
  /** What the app remembers of the indexes it accepted (VerifiedCatalogueIndex.seen). */
  seen: CatalogueIndexSeen;
  /** The last index accepted, while the app has one it can show. */
  copy?: {
    /** The signed index file exactly as fetched, base64. */
    file: string;
    /** The address it was fetched from. */
    url: string;
    /** The reply's ETag, sent back as If-None-Match to the same address. */
    etag?: string;
    /** When it was fetched, and when the catalogue last confirmed it (a 304 confirms without fetching), ISO 8601. */
    fetchedAt: string;
    checkedAt: string;
  };
}

/** Where the saved copy is kept: the file in `userData`, or memory for a launch that keeps nothing. */
export interface ThemeCatalogueStore {
  /** The saved record; null when there is none, or none that can be read (`problem` says why, for the log). */
  read(): Promise<{ record: ThemeCatalogueCacheRecord | null; problem?: string }>;
  /** Replace the saved record, in one step. */
  write(record: ThemeCatalogueCacheRecord): Promise<void>;
}

const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
const instant = z
  .string()
  .max(40)
  .refine((s) => Number.isFinite(Date.parse(s)), 'is not a date');
/** An ETag as safeFetch keeps one: an entity tag of at most 128 characters. */
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]*"$/;

const recordSchema = z.strictObject({
  seen: z.strictObject({
    sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    digest: SHA256,
    releases: z.record(z.string().regex(/^[^@\s]{1,100}@[^@\s]{1,64}$/), SHA256),
    revoked: z.array(SHA256)
  }),
  copy: z
    .strictObject({
      file: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/),
      url: z.string().max(2048),
      etag: z.string().max(128).regex(ETAG).optional(),
      fetchedAt: instant,
      checkedAt: instant
    })
    .optional()
});

/** The saved record in `file`, written with atomicWrite, and never one larger than `maxBytes`. */
export function fileCatalogueStore(
  file: string,
  { maxBytes = CATALOGUE_CACHE_MAX_BYTES }: { maxBytes?: number } = {}
): ThemeCatalogueStore {
  return {
    async read() {
      let text: string;
      try {
        const info = await stat(file);
        if (info.size > maxBytes) return { record: null, problem: 'The saved theme catalog is too large to read.' };
        text = await readFile(file, 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { record: null };
        return { record: null, problem: `The saved theme catalog could not be read: ${(e as Error).message}` };
      }
      return parseCatalogueCache(text);
    },
    async write(record) {
      const text = JSON.stringify(record);
      // One the next launch would set aside is never written: the record already saved, and its history, stay instead.
      if (Buffer.byteLength(text) > maxBytes) throw new Error('The theme catalog is too large to save.');
      await atomicWrite(file, text, { mode: 0o600, replaceEntry: true });
    }
  };
}

/** A store that keeps the record in memory only: a test's fixture, which leaves nothing behind. */
export function memoryCatalogueStore(initial: ThemeCatalogueCacheRecord | null = null): ThemeCatalogueStore & {
  record: ThemeCatalogueCacheRecord | null;
} {
  const store = {
    record: initial,
    read: async () => ({ record: store.record }),
    write: async (record: ThemeCatalogueCacheRecord) => {
      store.record = structuredClone(record);
    }
  };
  return store;
}

/** A saved record's text read back, or why it can't be. */
export function parseCatalogueCache(text: string): { record: ThemeCatalogueCacheRecord | null; problem?: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { record: null, problem: 'The saved theme catalog is not JSON.' };
  }
  const parsed = recordSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      record: null,
      problem: `The saved theme catalog is malformed at ${issue.path.join('.') || 'the top level'}: ${issue.message}`
    };
  }
  return { record: parsed.data };
}
