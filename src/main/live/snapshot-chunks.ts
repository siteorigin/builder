import { MAX_SNAPSHOT_BYTES, MAX_SNAPSHOT_CHUNKS, SNAPSHOT_CHUNK_BYTES } from '@shared/live/limits';
import type { LiveSnapshotChunk } from '@shared/live/snapshot';

/**
 * A live snapshot too large for one frame, cut into parts and put back together (#3888). The host cuts its JSON's
 * UTF-8 bytes into SNAPSHOT_CHUNK_BYTES pieces, base64url encoded so each part's frame size is known before it is
 * written; the guest takes the parts strictly in order, into a buffer never larger than the snapshot each part says
 * it is, and reads the JSON only once the last has arrived. Anything that does not add up is refused: the guest then
 * gives up that snapshot and asks for the project again.
 */

const B64URL_RE = /^[A-Za-z0-9_-]*$/;

/** The base64url length of `bytes` bytes, unpadded. */
const encodedLength = (bytes: number) => Math.ceil((bytes * 4) / 3);

/** How many bytes part `seq` of a snapshot of `bytes` bytes in `count` parts holds: every part is full but the last. */
const pieceLength = (seq: number, count: number, bytes: number) =>
  seq < count - 1 ? SNAPSHOT_CHUNK_BYTES : bytes - (count - 1) * SNAPSHOT_CHUNK_BYTES;

/**
 * `value`'s JSON in parts, with `revision` on each, or null when it is larger than `limit` (at most MAX_SNAPSHOT_BYTES)
 * or JSON cannot hold it. A value that fits in one part still comes back as one: whether it needs parts at all is the
 * frame's to say.
 */
export function snapshotChunks(value: unknown, revision: number, limit = MAX_SNAPSHOT_BYTES): LiveSnapshotChunk[] | null {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return null;
  }
  return typeof text === 'string' ? snapshotChunksOf(text, revision, limit) : null;
}

/**
 * JSON already written, `text`, in parts as snapshotChunks makes them: for a snapshot whose JSON is kept to be sent
 * again (snapshot-wire.ts), so it is never written twice (#4296).
 */
export function snapshotChunksOf(text: string, revision: number, limit = MAX_SNAPSHOT_BYTES): LiveSnapshotChunk[] | null {
  const most = Math.min(limit, MAX_SNAPSHOT_BYTES);
  // Every UTF-16 unit is at least one byte, so a string longer than the limit is too large without encoding it.
  if (text.length > most) return null;
  // Counted before it is encoded, so one too large is never copied.
  const size = Buffer.byteLength(text, 'utf8');
  if (!size || size > most) return null;
  const bytes = Buffer.from(text, 'utf8');
  const count = Math.ceil(bytes.length / SNAPSHOT_CHUNK_BYTES);
  return Array.from({ length: count }, (_, seq) => ({
    kind: 'chunk',
    revision,
    seq,
    count,
    bytes: bytes.length,
    data: bytes.subarray(seq * SNAPSHOT_CHUNK_BYTES, (seq + 1) * SNAPSHOT_CHUNK_BYTES).toString('base64url')
  }));
}

/** Whether a payload or a result says it is a part of a snapshot, before it is checked: what it claims, not what it is. */
export const isChunkPayload = (value: unknown): boolean =>
  !!value && typeof value === 'object' && (value as { kind?: unknown }).kind === 'chunk';

/**
 * A part of a snapshot as it arrived, with its bytes, or null when it is not one: a revision, a count and a total that
 * agree with each other and the limits, a number within the count, and data that is exactly that part's bytes as
 * canonical unpadded base64url.
 */
export function readSnapshotChunk(value: unknown): (LiveSnapshotChunk & { piece: Buffer }) | null {
  if (!isChunkPayload(value)) return null;
  const { revision, seq, count, bytes, data } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(revision) || (revision as number) < 0) return null;
  if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > MAX_SNAPSHOT_CHUNKS) return null;
  if (!Number.isInteger(bytes) || (bytes as number) < 1 || (bytes as number) > MAX_SNAPSHOT_BYTES) return null;
  // The count is the one the total takes: no empty parts, and no more of them than it needs.
  if (Math.ceil((bytes as number) / SNAPSHOT_CHUNK_BYTES) !== count) return null;
  if (!Number.isInteger(seq) || (seq as number) < 0 || (seq as number) >= (count as number)) return null;
  const length = pieceLength(seq as number, count as number, bytes as number);
  if (typeof data !== 'string' || data.length !== encodedLength(length) || !B64URL_RE.test(data)) return null;
  const piece = Buffer.from(data, 'base64url');
  // Stray bits after the last byte give the same bytes another spelling: refused, so each part has one.
  if (piece.length !== length || piece.toString('base64url') !== data) return null;
  return { kind: 'chunk', revision: revision as number, seq: seq as number, count: count as number, bytes: bytes as number, data, piece };
}

export type AssemblyStep = { ok: true; done: false } | { ok: true; done: true; value: unknown } | { ok: false; reason: string };

/**
 * One snapshot's parts as they arrive, from its first. Each must be the next in order and agree with the first on the
 * revision, count and total; the buffer is the size the first part says, at most MAX_SNAPSHOT_BYTES. Once a part is
 * refused, or the last has been read, the assembly takes no more.
 */
export class SnapshotAssembly {
  readonly revision: number;
  readonly count: number;
  readonly bytes: number;
  private buffer: Buffer | null;
  private next = 0;

  /** An assembly begun by `first`, or null when it is no part, or not the first one. */
  static start(first: unknown): SnapshotAssembly | null {
    const chunk = readSnapshotChunk(first);
    return chunk && chunk.seq === 0 ? new SnapshotAssembly(chunk) : null;
  }

  private constructor(first: LiveSnapshotChunk) {
    this.revision = first.revision;
    this.count = first.count;
    this.bytes = first.bytes;
    this.buffer = Buffer.alloc(first.bytes);
  }

  /** Whether the assembly still takes parts: neither finished nor given up. */
  get open(): boolean {
    return this.buffer !== null;
  }

  /** Take the next part, the first included: when it is the last, the snapshot it completes, as JSON read back. */
  add(value: unknown): AssemblyStep {
    const buffer = this.buffer;
    if (!buffer) return { ok: false, reason: 'The snapshot is no longer being put together.' };
    const refuse = (reason: string): AssemblyStep => {
      this.buffer = null;
      return { ok: false, reason };
    };
    const chunk = readSnapshotChunk(value);
    if (!chunk) return refuse('A part of the snapshot could not be read.');
    if (chunk.revision !== this.revision || chunk.count !== this.count || chunk.bytes !== this.bytes)
      return refuse('A part of another snapshot arrived.');
    if (chunk.seq !== this.next) return refuse(`Part ${chunk.seq + 1} of the snapshot arrived when part ${this.next + 1} was due.`);
    chunk.piece.copy(buffer, chunk.seq * SNAPSHOT_CHUNK_BYTES);
    this.next++;
    if (this.next < this.count) return { ok: true, done: false };
    this.buffer = null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    } catch {
      return { ok: false, reason: 'The snapshot’s parts did not make a whole.' };
    }
    return { ok: true, done: true, value: parsed };
  }
}
