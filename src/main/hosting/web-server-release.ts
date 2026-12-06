/**
 * Whether the Node.js app on a web server answers as the release just published there (#3340). Passenger, and
 * LiteSpeed's lsnode.js, restart an app at a request some time after its restart file changes, not at once, so until
 * then the release before answers, and the site can answer as it should while running it.
 *
 * Each publish names its release in the app's folder (NODE_APP_RELEASE_FILE): a key the app's folder keeps from one
 * publish to the next, and a value of the release's own. The startup file (server-build.ts, WEB_SERVER_STARTUP) reads
 * them once, before the server loads, and from then on answers a request that proves it holds the key, and only one, by
 * signing whether the release asked about is the one it runs. Nothing changes for anyone else: the answer they get is
 * the site's own, and neither the key nor a release's value ever goes over HTTP, only HMACs of them, each bound to a
 * fresh nonce so an answer can't be replayed, and a header reflected back can't pass as one.
 *
 * The startup file signs with the same steps as releaseAsk and releaseAnswer here, in plain JavaScript: a change to one
 * is a change to the other (tests/unit/hosting-server-build.test.ts runs both against each other).
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** What an app's folder names its release by: the key it keeps, and the release's own value, both in hex. */
export interface AppRelease {
  key: string;
  release: string;
}

/** The release file, as a publish writes it: the publish's ID too, so a later restart knows it is that publish's. */
export interface AppReleaseFile extends AppRelease {
  deployId: string;
}

const KEY_RE = /^[0-9a-f]{64}$/;
const RELEASE_RE = /^[0-9a-f]{32}$/;
const NONCE_RE = /^[0-9a-f]{32}$/;
const MAC_RE = /^[0-9a-f]{64}$/;
/** A publish's ID on a web server (web-server-host.ts). */
const DEPLOY_ID_RE = /^ws_[0-9a-f]{16}$/;

export const newReleaseKey = (): string => randomBytes(32).toString('hex');
export const newRelease = (): string => randomBytes(16).toString('hex');

/** The release file's text. */
export const releaseFileText = (file: AppReleaseFile): string =>
  `${JSON.stringify({ key: file.key, release: file.release, deployId: file.deployId })}\n`;

/** The release file read back, or null when it is not one a publish wrote (none, damaged, or written by hand). */
export function readReleaseFile(bytes: Buffer | null): AppReleaseFile | null {
  if (!bytes || bytes.length > 1024) return null;
  try {
    const v: unknown = JSON.parse(bytes.toString('utf8'));
    if (!v || typeof v !== 'object') return null;
    const { key, release, deployId } = v as Record<string, unknown>;
    return typeof key === 'string' &&
      KEY_RE.test(key) &&
      typeof release === 'string' &&
      RELEASE_RE.test(release) &&
      typeof deployId === 'string' &&
      DEPLOY_ID_RE.test(deployId)
      ? { key, release, deployId }
      : null;
  } catch {
    return null;
  }
}

/** An HMAC of `parts` with `key`, each step named by its first part, as the startup file computes it. */
const mac = (key: string, ...parts: string[]): string =>
  createHmac('sha256', Buffer.from(key, 'hex')).update(parts.join('\0')).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * One request's question to the app, for its release header: a fresh nonce, whether the app runs `asked.release` (as
 * an HMAC the app can match only by computing it from its own release), and the proof the asker holds the key. With
 * `answer`, what the app's signed reply means: `same`, `different`, or null when it is no reply of the app's to this
 * question (none, a header reflected back, or one from another key).
 */
export function releaseAsk(
  asked: AppRelease,
  nonce = randomBytes(16).toString('hex')
): { header: string; answer(reply: string | null): 'same' | 'different' | null } {
  if (!KEY_RE.test(asked.key) || !RELEASE_RE.test(asked.release) || !NONCE_RE.test(nonce)) throw new Error('Not a release to ask about.');
  const header = `${nonce}.${mac(asked.key, 'compare', nonce, asked.release)}.${mac(asked.key, 'ask', nonce)}`;
  const signed = { same: mac(asked.key, 'answer', nonce, 'same'), different: mac(asked.key, 'answer', nonce, 'different') };
  return {
    header,
    answer: (reply) => {
      const v = reply?.trim() ?? '';
      if (!MAC_RE.test(v)) return null;
      return same(v, signed.same) ? 'same' : same(v, signed.different) ? 'different' : null;
    }
  };
}

/**
 * The app's reply to a release header (`asked`), as the startup file makes it, for the release it runs (`own`): null
 * when the header doesn't prove it holds the key, which leaves the request as anyone's. The startup file's own copy is
 * the one that runs on the host; this one is the reference the tests hold it to.
 */
export function releaseAnswer(own: AppRelease, asked: string): string | null {
  const [nonce = '', compare = '', proof = ''] = asked.split('.');
  if (!NONCE_RE.test(nonce) || !MAC_RE.test(proof) || !same(proof, mac(own.key, 'ask', nonce))) return null;
  return mac(own.key, 'answer', nonce, same(compare, mac(own.key, 'compare', nonce, own.release)) ? 'same' : 'different');
}
