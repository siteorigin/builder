/**
 * The work done on each file of a website before it is handed to a host (publish.ts, #4285): its digests, and the
 * search of its bytes for the user's secrets, as text in every form a secret can be written and, for a precompressed
 * file, as what it unpacks to. Pure and synchronous, with nothing of Electron's or the app's, so it runs the same on
 * a task thread (thread-tasks/deploy-file.ts) as on the main process. Whether a file's name holds a secret is asked
 * on the main process (publish.ts), before its bytes are read.
 */
import { createHash } from 'node:crypto';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
// By relative path, so a test can run it in a real thread with no build (tests/unit/fixtures/thread-node-worker.ts).
import { decodeEntities } from '../../shared/html-entities';
import { holdsSecretValue } from '../../shared/sources';

/** The most a compressed file of the website is read to once unpacked, to be searched. */
export const MAX_UNPACKED = 64 * 1024 * 1024;

export const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const sha1Of = (bytes: Uint8Array): string => createHash('sha1').update(bytes).digest('hex');

const asBuffer = (bytes: Uint8Array): Buffer =>
  Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** The text in `bytes`, as UTF-8 or as UTF-16 with its byte order mark; null for a file that is not text. */
function textOf(bytes: Buffer): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return Buffer.from(bytes.subarray(2, 2 + ((bytes.length - 2) & ~1)))
      .swap16()
      .toString('utf16le');
  return bytes.subarray(0, 8000).includes(0) ? null : bytes.toString('utf8');
}

/** Whether `path` names a precompressed file (`.gz`, `.br`, as SvelteKit's precompress writes them). */
export const isPrecompressed = (path: string): boolean => /\.(gz|br)$/i.test(path);

/** The errors of data that is not gzip or Brotli after all (or is cut short): the only ones that leave it unpacked. */
const NOT_COMPRESSED = /^(Z_DATA_ERROR|Z_BUF_ERROR|Z_NEED_DICT|ERR__ERROR_FORMAT_|ERR__ERROR_DICTIONARY_NOT_SET)/;

/**
 * What a precompressed file of the website holds: null when it is not compressed after all, `too-large` when it
 * unpacks to more than `limit` bytes. Any other failure (memory running out, say) throws: the file is never taken for
 * one that is not compressed because it could not be unpacked here.
 */
function unpacked(path: string, bytes: Buffer, limit: number): Buffer | 'too-large' | null {
  try {
    if (/\.gz$/i.test(path)) return gunzipSync(bytes, { maxOutputLength: limit });
    if (/\.br$/i.test(path)) return brotliDecompressSync(bytes, { maxOutputLength: limit });
  } catch (e) {
    const code = String((e as NodeJS.ErrnoException)?.code ?? '');
    if (code === 'ERR_BUFFER_TOO_LARGE') return 'too-large';
    if (NOT_COMPRESSED.test(code)) return null;
    throw e;
  }
  return null;
}

/** What searching a file's bytes found: `held` (a secret), `too-large` (unpacks past the limit), or null (clean). */
export type ContentVerdict = 'held' | 'too-large' | null;

/**
 * Whether the bytes of the file at `path` hold one of `values`: in its text (UTF-8 or UTF-16, and with HTML's
 * character references read), its raw bytes, or what it unpacks to (up to `limit` bytes) when it is precompressed.
 * `searched` is how many bytes were searched, for the perf counters.
 */
export function contentSecret(
  path: string,
  bytes: Uint8Array,
  values: readonly string[],
  limit = MAX_UNPACKED
): { verdict: ContentVerdict; searched: number } {
  let searched = 0;
  if (!values.length) return { verdict: null, searched };
  const holds = (b: Buffer): boolean => {
    searched += b.length;
    if (values.some((v) => b.includes(v))) return true;
    const text = textOf(b);
    return text !== null && (holdsSecretValue(text, values) || (text.includes('&') && holdsSecretValue(decodeEntities(text), values)));
  };
  const buf = asBuffer(bytes);
  if (holds(buf)) return { verdict: 'held', searched };
  // One not compressed after all is searched as its raw bytes alone (above); one too large to search is not published.
  const inner = unpacked(path, buf, limit);
  if (inner === 'too-large') return { verdict: 'too-large', searched };
  return { verdict: inner && holds(inner) ? 'held' : null, searched };
}

/** What the listing knew of a path's contents the last time it was listed (DeployMemo): their SHA-256, SHA-1, and whether they were found clean of the same set of secrets. */
export interface DeployFileHint {
  sha256: string;
  sha1: string | null;
  clean: boolean;
}

/** One file's work, as a task thread (thread-tasks/deploy-file.ts) or the main process does it. */
export interface DeployFileInput {
  /** The file's bytes: the first `length` of them. */
  bytes: Uint8Array;
  length: number;
  /** Its path as it is searched (its part's folder and its path in it). */
  path: string;
  /** The secrets to search it for; none, and it is only hashed. */
  values: readonly string[];
  /** The most a precompressed file is unpacked to, to be searched. */
  limit: number;
  /** Whether its SHA-1 is wanted. */
  sha1: boolean;
  hint: DeployFileHint | null;
}

export interface DeployFileOutput {
  sha256: string;
  sha1: string | null;
  /** Whether the SHA-1 was worked out here, rather than taken from the hint. */
  sha1Hashed: boolean;
  /** Whether the bytes were searched, rather than known clean from the hint. */
  scanned: boolean;
  verdict: ContentVerdict;
  /** How many bytes were searched, for the perf counters. */
  searchedBytes: number;
}

/**
 * Hash a file, and search it for the secrets unless the hint says these very bytes were found clean of them at this
 * path; its SHA-1 is taken from the hint when the bytes are those it names.
 */
export function deployFileWork(input: DeployFileInput): DeployFileOutput {
  const bytes = input.bytes.subarray(0, input.length);
  const sha256 = sha256Of(bytes);
  const known = input.hint?.sha256 === sha256 ? input.hint : null;
  let sha1: string | null = null;
  let sha1Hashed = false;
  if (input.sha1) {
    sha1 = known?.sha1 ?? null;
    if (sha1 === null) {
      sha1 = sha1Of(bytes);
      sha1Hashed = true;
    }
  }
  if (!input.values.length || known?.clean) return { sha256, sha1, sha1Hashed, scanned: false, verdict: null, searchedBytes: 0 };
  const { verdict, searched } = contentSecret(input.path, bytes, input.values, input.limit);
  return { sha256, sha1, sha1Hashed, scanned: true, verdict, searchedBytes: searched };
}
