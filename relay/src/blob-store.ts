/**
 * Where a contributor mailbox keeps its attachments' sealed chunks (README.md, Contributor mailboxes): a private R2
 * bucket, `MAILBOX_BLOBS`, which only the mailbox's object reads and writes. Clients never reach it: every chunk goes up
 * and comes down through the mailbox's own HTTPS operations, so the bucket needs no public access, no CORS rule and no
 * credentials anywhere but the Worker's binding.
 *
 * Objects live under two prefixes, each with a lifecycle rule as a backstop for anything the mailbox fails to delete
 * itself: `staging/` (one day) for the chunks of an upload not yet committed, and `committed/` (30 days) for a
 * committed submission's attachments. The mailbox decides what may be read and when, in its own SQLite database; the
 * bucket's rules only bound how long a byte the mailbox has let go of can outlive it.
 *
 * The mailbox speaks to the bucket through this interface, so its tests and a relay without the binding can use the
 * in-memory store instead.
 */
export interface BlobStore {
  /** Store `bytes` under `key`, replacing anything there. */
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** The object's bytes, or the `length` bytes from `offset` within it; null when there is no such object. */
  get(key: string, range?: { offset: number; length: number }): Promise<Uint8Array | null>;
  /** Delete every key named. A key with no object is no error. At most DELETE_BATCH keys at once. */
  delete(keys: readonly string[]): Promise<void>;
}

/** The most keys one delete names: R2's own limit for one call. */
export const DELETE_BATCH = 1000;

/** The prefix of an upload's chunks until it is committed: its bucket's one-day lifecycle rule applies. */
export const STAGING_PREFIX = 'staging/';
/** The prefix of a committed submission's attachments: its bucket's 30-day lifecycle rule applies. */
export const COMMITTED_PREFIX = 'committed/';

/** What the mailbox uses of an R2 bucket binding (R2Bucket), named here so the module needs no Workers types. */
export interface R2BucketLike {
  put(key: string, value: Uint8Array): Promise<unknown>;
  get(key: string, options?: { range: { offset: number; length: number } }): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(keys: string[]): Promise<void>;
}

/** The mailbox's blob store on an R2 bucket binding. */
export function r2BlobStore(bucket: R2BucketLike): BlobStore {
  return {
    async put(key, bytes) {
      await bucket.put(key, bytes);
    },
    async get(key, range) {
      const object = await bucket.get(key, range ? { range } : undefined);
      return object ? new Uint8Array(await object.arrayBuffer()) : null;
    },
    async delete(keys) {
      if (keys.length > DELETE_BATCH) throw new Error(`At most ${DELETE_BATCH} keys are deleted at once.`);
      if (keys.length) await bucket.delete([...keys]);
    }
  };
}

/**
 * A blob store in memory, for tests: what it holds, and failures a test can switch on for each kind of call, so the
 * mailbox's retries can be driven without a bucket that fails on cue.
 */
export class MemoryBlobStore implements BlobStore {
  readonly objects = new Map<string, Uint8Array>();
  /** Calls that throw while set, as an unreachable bucket's would. */
  readonly failing = { put: false, get: false, delete: false };
  /** Every key a delete was asked for, in order, whether or not it failed. */
  readonly deleted: string[] = [];

  async put(key: string, bytes: Uint8Array): Promise<void> {
    if (this.failing.put) throw new Error('The blob store is unavailable.');
    this.objects.set(key, Uint8Array.from(bytes));
  }

  async get(key: string, range?: { offset: number; length: number }): Promise<Uint8Array | null> {
    if (this.failing.get) throw new Error('The blob store is unavailable.');
    const object = this.objects.get(key);
    if (!object) return null;
    if (!range) return Uint8Array.from(object);
    if (range.offset < 0 || range.length < 0 || range.offset + range.length > object.length)
      throw new Error('The range is not within the object.');
    return object.slice(range.offset, range.offset + range.length);
  }

  async delete(keys: readonly string[]): Promise<void> {
    if (keys.length > DELETE_BATCH) throw new Error(`At most ${DELETE_BATCH} keys are deleted at once.`);
    this.deleted.push(...keys);
    if (this.failing.delete) throw new Error('The blob store is unavailable.');
    for (const key of keys) this.objects.delete(key);
  }

  /** The keys held under `prefix`, sorted. */
  keys(prefix = ''): string[] {
    return [...this.objects.keys()].filter((key) => key.startsWith(prefix)).sort();
  }
}
