/**
 * The work done on each file of a Git publication (publication.ts, #4288): its blob's name as Git gives it, and, when
 * asked, the search of its text for the user's secrets and for an address or setting that carries a password or token.
 * Pure and synchronous, with nothing of Electron's or the app's, so it runs the same on a task thread
 * (thread-tasks/publication-file.ts) as on the main process. These are a publication's own rules, which read addresses
 * and npm settings as well as the user's secrets: a website handed straight to a host is searched by
 * hosting/deploy-scan.ts's. Whether a file's name holds a secret is asked on the main process, before its bytes are read.
 */
import { createHash } from 'node:crypto';
// By relative path, so a test can run it in a real thread with no build (tests/unit/fixtures/thread-node-worker.ts).
import { holdsSecretValue, isSensitiveName } from '../shared/sources';
import type { Oid } from './git/protocol';

/** Git's name for a blob of these bytes. */
export function blobOid(bytes: Uint8Array): Oid {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}

/** Whether a file is text: it starts with UTF-16's byte order mark, or has no NUL in its first 8 KB (as Git tells them). */
export function isText(bytes: Uint8Array): boolean {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return true;
  return !bytes.subarray(0, 8000).includes(0);
}

/** A file's text: UTF-8, or UTF-16 when it starts with UTF-16's byte order mark; null for a binary file (isText). */
export function textOf(bytes: Uint8Array): string | null {
  if (!isText(bytes)) return null;
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff)
    return Buffer.from(b.subarray(2, 2 + ((b.length - 2) & ~1)))
      .swap16()
      .toString('utf16le');
  return b.toString('utf8');
}

/**
 * An address carrying a password or a token: `scheme://user:password@host` in any scheme (a lockfile's `resolved`
 * from a private registry, a database's connection string), and `https://token@host`, as a Git host takes an access
 * token. A username alone in another scheme (`git+ssh://git@github.com`) is no credential.
 */
const CREDENTIAL_URL =
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#@"'`<>\\]*:[^\s/?#@"'`<>\\]+@[^\s/?#@"'`<>\\]|\b(?:git\+)?https?:\/\/[^\s/?#@:"'`<>\\]+@[^\s/?#@"'`<>\\]/i;
/**
 * npm's credential settings (`_authToken`, `_auth`, `_password`) given a value, as an `.npmrc` copied into a file holds
 * them; a setting left empty or filled from the environment (`${NPM_TOKEN}`) holds none.
 */
const NPM_CREDENTIAL =
  /(?:^|[\s"'{,;])(?:\/\/[^\s"']*:)?_(?:authToken|auth|password)\s*["']?\s*[=:]\s*["']?(?![\s"'$]|\{|process\.env\.\w|import\.meta\.env\.\w)[^\s"']{4,}/m;
/** A lockfile, whose addresses name where packages were installed from and never need a token in their query. */
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock)$/;
/** An address, and each `name=value` of its query. */
const ADDRESS = /(?:\b[a-z][a-z0-9+.-]*:)?\/\/[^\s"'`<>\\]+/gi;
const QUERY_PART = /[?&]([A-Za-z0-9_.%-]+)=([^&#]*)/g;
/**
 * Whether a query's value is one set down as it is, not one filled in later or shown as an example: `${TOKEN}`,
 * `{token}`, `<token>`, `YOUR_PASSWORD`, or too short to be a credential.
 */
const literalValue = (v: string) =>
  v.length >= 8 && !/^(?:\$|\{|<|%7B|%24|%3C)/i.test(v) && !/^[A-Z]+(?:_[A-Z]+)*$/.test(v) && !/^(?:x+|\*+|your[-_].*|example.*)$/i.test(v);
/**
 * Query names that only ever carry a credential, wherever an address is: a signed cloud storage link's, a client's
 * secret, a password. A page's own `key=` or `access_token=` is often a public one (a map's), so only a lockfile
 * is held to every name that may carry one.
 */
const CREDENTIAL_QUERY = new Set([
  'x-amz-credential',
  'x-amz-signature',
  'x-amz-security-token',
  'x-goog-credential',
  'x-goog-signature',
  'client_secret',
  'password',
  'passwd',
  'private_token'
]);
/** A lockfile query name that carries a credential (`access_token`, `apiKey`, `sig`), by its words: `cacheKey` is no key to anything. */
const LOCKFILE_WORDS = new Set([
  'token',
  'secret',
  'password',
  'passwd',
  'pwd',
  'auth',
  'authorization',
  'credential',
  'credentials',
  'bearer',
  'jwt',
  'signature',
  'sig'
]);
const lockfileCredential = (name: string) => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return (
    isSensitiveName(name) &&
    (words.some((w) => LOCKFILE_WORDS.has(w)) || ['key', 'apikey', 'api key', 'access key', 'private key'].includes(words.join(' ')))
  );
};
const decoded = (raw: string) => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

/** What searching a file's text found: one of the user's secrets, an address or setting with a credential, or neither. */
export type PublicationProblem = 'secret' | 'credential' | null;

/** What the text of the file at `path` holds, searched for the user's `secrets` (each long enough to look for). */
export function textProblem(path: string, bytes: Uint8Array, secrets: readonly string[]): PublicationProblem {
  const text = textOf(bytes);
  if (text === null) return null;
  if (secrets.length && holdsSecretValue(text, secrets)) return 'secret';
  // An address in JSON may have its slashes escaped (`https:\/\/`), and one in HTML its ampersands (`&amp;`), which
  // hides it, or the parts of its query, from a pattern for one.
  const plain = (text.includes('\\/') ? text.replace(/\\\//g, '/') : text).replace(/&(?:amp|#0*38|#x0*26);/gi, '&');
  const lockfile = LOCKFILE.test(path);
  // The query only: what follows `#` stays in the browser and is no part of the request.
  const queried = (address: string) => {
    const hash = address.indexOf('#');
    for (const m of (hash < 0 ? address : address.slice(0, hash)).matchAll(QUERY_PART)) {
      const name = decoded(m[1]);
      if (literalValue(decoded(m[2])) && (CREDENTIAL_QUERY.has(name.toLowerCase()) || (lockfile && lockfileCredential(name)))) return true;
    }
    return false;
  };
  // Each address in its turn, never all of them held at once.
  for (const [address] of plain.matchAll(ADDRESS)) if (queried(address)) return 'credential';
  return CREDENTIAL_URL.test(plain) || NPM_CREDENTIAL.test(plain) ? 'credential' : null;
}

/** One file's work, as a task thread (thread-tasks/publication-file.ts) or the main process does it. */
export interface PublicationFileInput {
  /** The file's bytes: the first `length` of them. */
  bytes: Uint8Array;
  length: number;
  /** Its path in the publication, which tells a lockfile from another file. */
  path: string;
  /** Whether its text is searched; when not, it is only named. */
  scan: boolean;
  /** The secrets to search it for, each long enough to look for. */
  secrets: readonly string[];
  /** The most bytes of text searched here: a text file larger is only named, and answered as unscanned. */
  maxText: number;
}

export interface PublicationFileOutput {
  oid: Oid;
  problem: PublicationProblem;
  /** A text file to be searched that was larger than `maxText`, so was only named. */
  unscanned: boolean;
}

/** Name a file's blob, and search its text unless only its name is wanted: the very bytes named are those searched. */
export function publicationFileWork(input: PublicationFileInput): PublicationFileOutput {
  const bytes = input.bytes.subarray(0, input.length);
  const oid = blobOid(bytes);
  if (!input.scan) return { oid, problem: null, unscanned: false };
  if (bytes.byteLength > input.maxText && isText(bytes)) return { oid, problem: null, unscanned: true };
  return { oid, problem: textProblem(input.path, bytes, input.secrets), unscanned: false };
}
