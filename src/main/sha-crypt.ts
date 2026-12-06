/**
 * SHA-512 `crypt()` (`$6$`, Ulrich Drepper's "Unix crypt using SHA-256 and SHA-512"), as glibc and PHP's `crypt()`
 * make it: what a password-protected DupArchive (#3711) keeps in its header to tell its password. Only checking a
 * password against a hash is needed, so only that is here. The number of rounds comes from the hash, which comes from
 * an untrusted file: it is held to MAX_ROUNDS, so a hash can't make a check run for minutes, and a check gives way to
 * other work every YIELD_ROUNDS rounds, so the main process (which checks it again for an import's pictures) never
 * stalls on it.
 *
 * Nothing here depends on Electron, so it is unit tested directly.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

/** The rounds a hash names when it names none, and the fewest and most it may name. */
const DEFAULT_ROUNDS = 5000;
const MIN_ROUNDS = 1000;
/** The spec allows up to 999,999,999; Duplicator writes 50,000. Past this a hash is taken as no hash Import checks. */
export const MAX_ROUNDS = 5_000_000;
/** How many rounds a check runs before it gives way to other work. */
const YIELD_ROUNDS = 5000;
/** The longest salt the spec reads: a longer one is cut to this. */
const MAX_SALT = 16;
/** crypt's own base-64 alphabet. */
const ALPHABET = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** The order the 64 bytes of the last digest are written in, three at a time (the last alone). */
const ORDER = [
  [0, 21, 42],
  [22, 43, 1],
  [44, 2, 23],
  [3, 24, 45],
  [25, 46, 4],
  [47, 5, 26],
  [6, 27, 48],
  [28, 49, 7],
  [50, 8, 29],
  [9, 30, 51],
  [31, 52, 10],
  [53, 11, 32],
  [12, 33, 54],
  [34, 55, 13],
  [56, 14, 35],
  [15, 36, 57],
  [37, 58, 16],
  [59, 17, 38],
  [18, 39, 60],
  [40, 61, 19],
  [62, 20, 41]
];

/** A `$6$` hash taken apart: its rounds (and whether it named them), its salt, and its 86-character digest. */
interface Parsed {
  rounds: number;
  named: boolean;
  salt: string;
  digest: string;
}

/** `hash` taken apart, or null when it is no SHA-512 crypt hash this checks (another scheme, or too many rounds). */
function parse(hash: string): Parsed | null {
  const m = /^\$6\$(?:rounds=(\d{1,10})\$)?([^$]*)\$([./0-9A-Za-z]{86})$/.exec(hash);
  if (!m) return null;
  const named = m[1] !== undefined;
  const asked = named ? Number(m[1]) : DEFAULT_ROUNDS;
  if (asked > MAX_ROUNDS) return null;
  return { rounds: Math.max(MIN_ROUNDS, asked), named, salt: m[2].slice(0, MAX_SALT), digest: m[3] };
}

const sha512 = (...parts: Buffer[]) => {
  const h = createHash('sha512');
  for (const p of parts) h.update(p);
  return h.digest();
};

/** `length` bytes of `digest` repeated, as the spec extends a 64-byte digest to a key's or salt's length. */
function repeated(digest: Buffer, length: number): Buffer {
  const out = Buffer.alloc(length);
  for (let at = 0; at < length; at += digest.length) digest.copy(out, at, 0, Math.min(digest.length, length - at));
  return out;
}

/**
 * The 86 characters of the spec's final digest for `password`, `salt` and `rounds`, as the generator's result: it yields
 * every YIELD_ROUNDS rounds, so its caller can give way to other work between them.
 */
function* digestOf(password: Buffer, salt: Buffer, rounds: number): Generator<void, string> {
  const b = sha512(password, salt, password);
  const a = createHash('sha512').update(password).update(salt).update(repeated(b, password.length));
  for (let n = password.length; n > 0; n >>= 1) a.update(n & 1 ? b : password);
  const da = a.digest();
  const dp = createHash('sha512');
  for (let i = 0; i < password.length; i++) dp.update(password);
  const p = repeated(dp.digest(), password.length);
  const ds = createHash('sha512');
  for (let i = 0; i < 16 + da[0]; i++) ds.update(salt);
  const s = repeated(ds.digest(), salt.length);
  let c = da;
  for (let i = 0; i < rounds; i++) {
    if (i && i % YIELD_ROUNDS === 0) yield;
    const h = createHash('sha512');
    h.update(i & 1 ? p : c);
    if (i % 3) h.update(s);
    if (i % 7) h.update(p);
    h.update(i & 1 ? c : p);
    c = h.digest();
  }
  let out = '';
  const put = (value: number, chars: number) => {
    for (let i = 0; i < chars; i++, value >>= 6) out += ALPHABET[value & 63];
  };
  for (const [x, y, z] of ORDER) put((c[x] << 16) | (c[y] << 8) | c[z], 4);
  put(c[63], 2);
  return out;
}

/** The generator `run`'s result, run straight through. */
function finish<T>(run: Generator<void, T>): T {
  for (;;) {
    const step = run.next();
    if (step.done) return step.value;
  }
}

/** Whether `hash` is a SHA-512 crypt hash this can check: `$6$`, with no more than MAX_ROUNDS rounds. */
export const isShaCrypt = (hash: string): boolean => parse(hash) !== null;

/**
 * Whether `password` is the one SHA-512 crypt hash `hash` was made from, as PHP's `hash_equals($hash, crypt($password,
 * …))` tells it, giving way to other work as it goes. False for a hash isShaCrypt refuses.
 */
export async function shaCryptMatches(password: string, hash: string): Promise<boolean> {
  const parsed = parse(hash);
  if (!parsed) return false;
  const run = digestOf(Buffer.from(password, 'utf8'), Buffer.from(parsed.salt, 'utf8'), parsed.rounds);
  let step = run.next();
  for (; !step.done; step = run.next()) await new Promise<void>((resolve) => setImmediate(resolve));
  const made = Buffer.from(step.value, 'latin1');
  const kept = Buffer.from(parsed.digest, 'latin1');
  return made.length === kept.length && timingSafeEqual(made, kept);
}

/** The SHA-512 crypt hash of `password` with `salt` and `rounds`, as `crypt()` writes it: for tests, which build archives. */
export function shaCrypt(password: string, salt: string, rounds = DEFAULT_ROUNDS): string {
  const s = salt.slice(0, MAX_SALT);
  const r = Math.min(Math.max(MIN_ROUNDS, rounds), 999_999_999);
  return `$6$rounds=${r}$${s}$${finish(digestOf(Buffer.from(password, 'utf8'), Buffer.from(s, 'utf8'), r))}`;
}
