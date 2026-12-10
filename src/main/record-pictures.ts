/**
 * Pictures a structured collection's import gives by their web addresses (#5394), downloaded before the import changes
 * anything: each through downloadRemoteImage (safeFetch, so never from this computer or the local network at any hop,
 * and no larger than the library's largest picture), a few at a time, into a private folder of the import's own. Held
 * on disk rather than in memory, however many there are, until the import adds them to the library; and every address
 * that failed is known at once, for the review to name them all.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadRemoteImage, platformFetchImage } from './remote-image';
import type { ImageFetcher } from './sources/run';

/** How many pictures are fetched at once. */
export const RECORD_PICTURE_CONCURRENCY = 4;
/** The most bytes all of one import's pictures may hold, and the longest their downloads may take. */
export const MAX_RECORD_PICTURE_BYTES = 1024 * 1024 * 1024;
export const RECORD_PICTURE_DEADLINE_MS = 15 * 60_000;

/** A picture downloaded into the import's folder: its file there, and the name the library gives it. */
export interface StagedPicture {
  path: string;
  name: string;
}

/**
 * What downloading an import's pictures came to: each address's file, or why it has none; or why the downloads stopped
 * as a whole (called off, too many bytes, too long), when they did.
 */
export interface StagedPictures {
  staged: Map<string, StagedPicture>;
  failed: Map<string, string>;
  stopped?: 'canceled' | 'too-large' | 'too-long';
}

export interface RecordPictureOptions {
  fetchImage?: ImageFetcher;
  /** How long one picture may take (downloadRemoteImage's own limit, unless a test sets one). */
  timeoutMs?: number;
  deadlineMs?: number;
  maxBytes?: number;
}

/**
 * Download the pictures at `urls` into `dir` (a folder only the import uses), a few at a time, until `signal` calls
 * them off. Once the pictures add up to more than an import downloads, or take longer, the rest are called off too.
 */
export async function stageRecordPictures(
  urls: readonly string[],
  dir: string,
  signal: AbortSignal,
  opts: RecordPictureOptions = {}
): Promise<StagedPictures> {
  const out: StagedPictures = { staged: new Map(), failed: new Map() };
  const halt = new AbortController();
  const deadline = setTimeout(() => stop('too-long'), opts.deadlineMs ?? RECORD_PICTURE_DEADLINE_MS);
  const stop = (why: NonNullable<StagedPictures['stopped']>) => {
    out.stopped ??= why;
    halt.abort();
  };
  const onCancel = () => stop('canceled');
  signal.addEventListener('abort', onCancel, { once: true });
  if (signal.aborted) onCancel();
  const ended = AbortSignal.any([signal, halt.signal]);
  const maxBytes = opts.maxBytes ?? MAX_RECORD_PICTURE_BYTES;
  let bytes = 0;
  const count = (n: number) => {
    bytes += n;
    if (bytes > maxBytes) stop('too-large');
  };
  // Every answer counts as it arrives, chunk by chunk, a picture or not: a page, a file of another kind or one cut off
  // as too large is downloaded all the same.
  const fetcher = opts.fetchImage ?? platformFetchImage;
  const fetchImage: ImageFetcher = async (url, most, sig, check, _sink, own) => {
    const chunks: Uint8Array[] = [];
    const got = await fetcher(
      url,
      most,
      sig,
      check,
      async (chunk) => {
        count(chunk.byteLength);
        if (halt.signal.aborted) throw new Error('Canceled');
        chunks.push(chunk);
      },
      own
    );
    // A fetcher that answers with the bytes rather than giving them to the sink (a test's).
    if (got.bytes) {
      if (!chunks.length) count(got.bytes.byteLength);
      return got;
    }
    return { mime: got.mime, bytes: Buffer.concat(chunks) };
  };
  let next = 0;
  const worker = async () => {
    while (next < urls.length && !ended.aborted) {
      const i = next++;
      const url = urls[i];
      const got = await downloadRemoteImage(url, {
        signal: ended,
        fetchImage,
        ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {})
      });
      if (ended.aborted) return;
      if (!got.ok) {
        out.failed.set(url, got.message);
        continue;
      }
      const path = join(dir, `${i + 1}${got.ext}`);
      try {
        await writeFile(path, got.bytes, { flag: 'wx', mode: 0o600 });
        out.staged.set(url, { path, name: `${got.stem}${got.ext}` });
      } catch {
        // This computer's doing (a full disk), never the host's.
        out.failed.set(url, 'it could not be saved on this computer');
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(RECORD_PICTURE_CONCURRENCY, urls.length) }, worker));
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', onCancel);
  }
  return out;
}
