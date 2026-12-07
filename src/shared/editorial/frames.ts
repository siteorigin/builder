import { concat, copy, digest64, hkdfExpand, hkdfExtract, sha256, transcript, utf8, type Bytes, type EditorialCryptoKey } from './bytes';
import { CHUNK_BYTES, GCM_TAG_BYTES } from './limits';

/**
 * How a sealed message's streams are encrypted: its structured body and each attached picture, in chunks of
 * CHUNK_BYTES under AES-256-GCM. Every stream has a key of its own, derived from the message's fresh content key and
 * bound to the message's context and the stream's name, so the chunk counter alone makes each nonce unique under its
 * key. Each chunk's AAD names the message, the stream, the chunk's place, how many there are and the stream's length,
 * so a chunk can be neither moved, dropped, repeated, nor carried into another stream or message, and a stream cut
 * short or made longer never opens.
 */

/** Which stream of a message: its body, or one of its attachments. */
export type StreamRef = { kind: 'body' } | { kind: 'attachment'; attachmentId: string };

/** What a signed envelope says of one stream: its length, how many chunks it takes, their total size and their digest. */
export interface StreamDescriptor {
  plainBytes: number;
  totalChunks: number;
  cipherBytes: number;
  /** SHA-256 of the chunks' own SHA-256 digests one after another, so a relay can work it out as chunks arrive. */
  cipherDigest: string;
}

/** How many chunks a stream of `plainBytes` bytes takes. A stream is never empty. */
export const chunksFor = (plainBytes: number): number => Math.ceil(plainBytes / CHUNK_BYTES);

/** The size of chunk `index` of a stream, sealed: its share of the bytes and its tag. */
export function frameBytes(plainBytes: number, index: number): number {
  const total = chunksFor(plainBytes);
  if (!Number.isSafeInteger(index) || index < 0 || index >= total) return -1;
  return (index === total - 1 ? plainBytes - CHUNK_BYTES * (total - 1) : CHUNK_BYTES) + GCM_TAG_BYTES;
}

/** Whether a descriptor's numbers agree with each other: a non-empty stream, its chunk count and its sealed size. */
export function descriptorConsistent(d: Pick<StreamDescriptor, 'plainBytes' | 'totalChunks' | 'cipherBytes'>): boolean {
  return (
    Number.isSafeInteger(d.plainBytes) &&
    d.plainBytes > 0 &&
    d.totalChunks === chunksFor(d.plainBytes) &&
    d.cipherBytes === d.plainBytes + GCM_TAG_BYTES * d.totalChunks
  );
}

const STREAM_SALT = utf8('siteorigin-editorial/v1/streams');

/** A stream's own AES-256-GCM key: HKDF-SHA256 of the content key, bound to the message's context and the stream. */
async function streamKey(
  contentKey: Uint8Array,
  context: unknown,
  stream: StreamRef,
  usage: 'encrypt' | 'decrypt'
): Promise<EditorialCryptoKey> {
  if (!(contentKey instanceof Uint8Array) || contentKey.length !== 32) throw new Error('Not a 32-byte content key.');
  const prk = await hkdfExtract(STREAM_SALT, contentKey);
  const raw = await hkdfExpand(prk, transcript('stream-key', { context, stream }), 32);
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [usage]);
}

/** Chunk `index`'s nonce: eight zero bytes and the index, big-endian. Each stream key seals at most 2^32 chunks. */
function frameNonce(index: number): Bytes {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setUint32(8, index);
  return nonce;
}

const frameAad = (context: unknown, stream: StreamRef, index: number, totalChunks: number, plainBytes: number) =>
  transcript('frame', { context, stream, index, totalChunks, final: index === totalChunks - 1, plainBytes });

/** SHA-256 of each chunk's SHA-256, one after another: the digest a descriptor carries. */
async function framesDigest(frames: readonly Uint8Array[]): Promise<string> {
  const digests = await Promise.all(frames.map((f) => sha256(f)));
  return digest64(concat(...digests));
}

/** Seal one stream: its descriptor, and its chunks, each the chunk's ciphertext followed by its tag. */
export async function sealStream(
  contentKey: Uint8Array,
  context: unknown,
  stream: StreamRef,
  plaintext: Uint8Array
): Promise<{ descriptor: StreamDescriptor; frames: Bytes[] }> {
  if (!(plaintext instanceof Uint8Array) || plaintext.length === 0) throw new Error('A stream is never empty.');
  const key = await streamKey(contentKey, context, stream, 'encrypt');
  const plainBytes = plaintext.length;
  const totalChunks = chunksFor(plainBytes);
  const frames: Bytes[] = [];
  for (let i = 0; i < totalChunks; i++) {
    const chunk = copy(plaintext.subarray(i * CHUNK_BYTES, Math.min(plainBytes, (i + 1) * CHUNK_BYTES)));
    const params = {
      name: 'AES-GCM',
      iv: frameNonce(i),
      additionalData: frameAad(context, stream, i, totalChunks, plainBytes),
      tagLength: 8 * GCM_TAG_BYTES
    };
    frames.push(new Uint8Array(await crypto.subtle.encrypt(params, key, chunk)));
  }
  return {
    descriptor: {
      plainBytes,
      totalChunks,
      cipherBytes: plainBytes + GCM_TAG_BYTES * totalChunks,
      cipherDigest: await framesDigest(frames)
    },
    frames
  };
}

/**
 * Whether `frames` are the chunks a descriptor describes, by their count, each one's size and their digest, without
 * any key: what a relay checks before it counts a stream as received.
 */
export async function checkStreamFrames(descriptor: StreamDescriptor, frames: readonly Uint8Array[]): Promise<boolean> {
  if (!descriptorConsistent(descriptor) || !Array.isArray(frames) || frames.length !== descriptor.totalChunks) return false;
  // By index, so a chunk still missing from a sparse array counts as missing rather than being skipped.
  for (let i = 0; i < frames.length; i++) {
    const frame: unknown = frames[i];
    if (!(frame instanceof Uint8Array) || frame.length !== frameBytes(descriptor.plainBytes, i)) return false;
  }
  return (await framesDigest(frames)) === descriptor.cipherDigest;
}

/** The stream's bytes, or null unless every chunk is there, in order, the size and digest described, and opens. */
export async function openStream(
  contentKey: Uint8Array,
  context: unknown,
  stream: StreamRef,
  descriptor: StreamDescriptor,
  frames: readonly Uint8Array[]
): Promise<Bytes | null> {
  if (!(await checkStreamFrames(descriptor, frames))) return null;
  const key = await streamKey(contentKey, context, stream, 'decrypt');
  const { plainBytes, totalChunks } = descriptor;
  const out = new Uint8Array(plainBytes);
  for (let i = 0; i < totalChunks; i++) {
    const params = {
      name: 'AES-GCM',
      iv: frameNonce(i),
      additionalData: frameAad(context, stream, i, totalChunks, plainBytes),
      tagLength: 8 * GCM_TAG_BYTES
    };
    try {
      out.set(new Uint8Array(await crypto.subtle.decrypt(params, key, copy(frames[i]))), i * CHUNK_BYTES);
    } catch {
      return null;
    }
  }
  return out;
}
