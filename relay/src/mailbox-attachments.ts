import { concat, digest64, newId, sha256, toBase64Url, type Bytes } from '../../src/shared/editorial/bytes';
import type { Receipt, UploadStatus } from '../../src/shared/editorial/mailbox';
import { DELETE_BATCH, type BlobStore } from './blob-store';
import {
  refuse,
  type ChunkPlace,
  type CheckedProof,
  type MailboxStore,
  type Outcome,
  type StagedChunk,
  type UploadRef
} from './mailbox-store';

/** How long a client is told to wait before trying again when the blob store could not be reached, in seconds. */
const STORAGE_RETRY_AFTER = 5;
/** How long a client is told to wait before trying again while another request does the same work, in seconds. */
const BUSY_RETRY_AFTER = 2;

const unavailable = () => refuse(503, 'storage_unavailable', { retryAfter: STORAGE_RETRY_AFTER });

/**
 * A mailbox's attachments in its blob store (blob-store.ts): the writes, reads and deletions that wait on the store,
 * around the mailbox store's transactions that decide each of them (mailbox-store.ts). The store's SQLite database is
 * the truth; the blob store holds bytes the database names, and nothing is ever readable that the database does not
 * point to.
 *
 * - A chunk is written under a key the database journalled first, and taken into its upload only once written.
 * - A commit reads every chunk back, checks each one's size and digest and each attachment's digest as its envelope
 *   signed it, writes each attachment as one object while its upload is still open, and only then queues the
 *   submission, in one transaction.
 * - One request at a time commits an upload, or writes any one of its chunks: another for the same work while it is
 *   under way is refused at once, to try again shortly (upload_busy), so racing requests never write more copies than
 *   one would, and none waits holding a proof that could lapse. (Each attempt's keys are its own and the database
 *   decides between them, so this bounds storage; it is not what keeps them correct.)
 * - A read is served only for a submission its reader may see, before its deadline.
 * - Deletion is a queue in the database: whatever let objects go queued them in the same transaction, and drain()
 *   deletes them, putting off each one's next try before it starts, so one that fails or never reports back is tried
 *   again by the mailbox's alarm.
 *
 * Time is read from `now`, so tests drive the clock.
 */
export class MailboxAttachments {
  /** Keys being written right now, which a deletion leaves for later: a delete racing its own write could lose. */
  private readonly writing = new Set<string>();
  /** The commits and chunk writes under way, by upload and by chunk: another request for one is refused meanwhile. */
  private readonly busy = new Set<string>();

  constructor(
    private readonly store: MailboxStore,
    private readonly blobs: BlobStore,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** One chunk of an open upload, from its device (its proof verified): stored, or why not. */
  async putChunk(proof: CheckedProof, ref: UploadRef & ChunkPlace, frame: Bytes): Promise<Outcome<UploadStatus>> {
    const arrived = { bytes: frame.length, digest: await digest64(frame) };
    return this.exclusively(`chunk ${ref.uploadId} ${ref.attachmentId} ${ref.index}`, () => this.putChunkNow(proof, ref, frame, arrived));
  }

  private async putChunkNow(
    proof: CheckedProof,
    ref: UploadRef & ChunkPlace,
    frame: Bytes,
    arrived: { bytes: number; digest: string }
  ): Promise<Outcome<UploadStatus>> {
    const target = this.store.chunkTarget(proof, ref, arrived, newId(), this.now());
    if (!target.ok) return target;
    if ('stored' in target.body) return { ok: true, status: 200, body: target.body.stored };
    const { target: where } = target.body;
    if (!(await this.write(where.key, frame))) return unavailable();
    return this.store.adoptChunk(where, arrived, this.now());
  }

  /**
   * Commit an upload, for its device (its proof verified): read back and check every chunk, write each attachment as
   * one object, and queue the submission. Chunks that are missing or not what arrived are let go, to be sent again,
   * and the commit refused; one the blob store could not be reached for leaves the upload as it was.
   */
  async commit(proof: CheckedProof, ref: UploadRef): Promise<Outcome<Receipt>> {
    return this.exclusively(`commit ${ref.uploadId}`, () => this.commitNow(proof, ref));
  }

  private async commitNow(proof: CheckedProof, ref: UploadRef): Promise<Outcome<Receipt>> {
    const planned = this.store.commitPlan(proof, ref, newId(), this.now());
    if (!planned.ok) return planned;
    if ('receipt' in planned.body) return { ok: true, status: 200, body: planned.body.receipt };
    const { plan } = planned.body;
    const keys = plan.attachments.map((a) => a.key);
    // The blob store could not be reached: whatever this attempt wrote is let go, and the upload stays as it was. If
    // the upload was queued or ended meanwhile, that is the answer instead.
    const giveUp = () => {
      const after = this.store.dropCommit(plan, this.now());
      return !after.ok && after.status === 409 ? unavailable() : after;
    };
    const bad: StagedChunk[] = [];
    for (const attachment of plan.attachments) {
      const frames: Bytes[] = [];
      const digests: Bytes[] = [];
      for (const chunk of attachment.chunks) {
        let bytes: Bytes | null;
        try {
          bytes = (await this.blobs.get(chunk.key)) as Bytes | null;
        } catch (error) {
          console.error('Could not read an attachment’s chunk', error);
          return giveUp();
        }
        const digest = bytes ? await sha256(bytes) : null;
        if (!bytes || !digest || bytes.length !== chunk.bytes || toBase64Url(digest) !== chunk.digest) bad.push(chunk);
        else {
          frames.push(bytes);
          digests.push(digest);
        }
      }
      if (frames.length < attachment.chunks.length) continue;
      // Each chunk is what arrived; together they must be what the writer's device signed. If they are not, the
      // envelope cannot say which one is wrong, so the attachment is sent again whole.
      if ((await digest64(concat(...digests))) !== attachment.descriptor.cipherDigest) {
        bad.push(...attachment.chunks);
        continue;
      }
      // Once anything is to be sent again, the rest is only checked, so the writer learns all of it at once.
      if (bad.length) continue;
      // Written only while the upload is open, checked in the same turn as the write is tracked (write() adds it to
      // `writing` before its first await): its key cannot be claimed for deletion before the write lands.
      if (!this.store.commitOpen(plan, this.now())) return this.store.dropCommit(plan, this.now());
      if (!(await this.write(attachment.key, concat(...frames)))) return giveUp();
    }
    if (bad.length) return this.store.invalidate(plan, bad, keys, this.now());
    return this.store.finishCommit(plan, this.now());
  }

  /** One chunk of one of a submission's attachments, for a reader who may see it (its proof verified). */
  async readChunk(proof: CheckedProof, queue: 'inbox' | 'review', seq: number, place: ChunkPlace): Promise<Outcome<{ frame: string }>> {
    const source = this.store.chunkSource(proof, queue, seq, place, this.now());
    if (!source.ok) return source;
    const { key, offset, length, expiresAt } = source.body;
    let bytes: Uint8Array | null;
    try {
      bytes = await this.blobs.get(key, { offset, length });
    } catch (error) {
      console.error('Could not read an attachment', error);
      return unavailable();
    }
    // Its deadline may have passed while the read was on its way: nothing is served from then on.
    if (!bytes || bytes.length !== length || this.now() >= expiresAt) return refuse(404, 'not_found');
    return { ok: true, status: 200, body: { frame: toBase64Url(bytes) } };
  }

  /**
   * Delete every object due for deletion, a batch at a time, until none is due or the blob store fails. Each batch is
   * claimed (its next try put off) before the call, so whatever is not reported deleted is tried again later, by the
   * alarm. Never throws.
   */
  async drain(): Promise<void> {
    for (;;) {
      const claimed = this.store.claimDeletions(this.now(), DELETE_BATCH);
      if (!claimed.length) return;
      // A key still being written is left to its next try: deleting it before the write lands would leave the write.
      const keys = claimed.filter((key) => !this.writing.has(key));
      try {
        await this.blobs.delete(keys);
      } catch (error) {
        console.error('Could not delete a mailbox’s attachments', error);
        return;
      }
      this.store.deleted(keys);
      if (claimed.length < DELETE_BATCH) return;
    }
  }

  /**
   * Run `work` unless other work under `name` is under way, which refuses it. Taken in the same turn as `work` checks
   * the request (its proof and its upload), so a request that is refused there holds nothing.
   */
  private async exclusively<T>(name: string, work: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
    if (this.busy.has(name)) return refuse(409, 'upload_busy', { retryAfter: BUSY_RETRY_AFTER });
    this.busy.add(name);
    try {
      return await work();
    } finally {
      this.busy.delete(name);
    }
  }

  /** Write one object, tracked while it is on its way; false when the blob store could not take it. */
  private async write(key: string, bytes: Uint8Array): Promise<boolean> {
    this.writing.add(key);
    try {
      await this.blobs.put(key, bytes);
      return true;
    } catch (error) {
      console.error('Could not write an attachment', error);
      this.store.abandon([key], this.now());
      return false;
    } finally {
      this.writing.delete(key);
    }
  }
}
