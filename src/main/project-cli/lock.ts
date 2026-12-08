/**
 * The project lock, as the CLI takes it to write (#4576): the same `.siteorigin/lock.json` the app holds while a
 * project is open, so the app never opens a project the CLI is writing and the CLI never writes one open in the app.
 * The CLI takes over only a lock left by a process on this computer that is gone (strictLockVerdict); any other, an
 * app's or another CLI's, however quiet, says the project is locked. While it writes it holds its own generation's
 * claim (project-lock.ts), so an Unlock in the app waits for the write to end before it takes the project.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { ensureDir, toJson } from '../project/fsutil';
import {
  claimLock,
  createExclusive,
  type LockSeen,
  parseLock,
  readLock,
  removeClaims,
  removeIfUnchanged,
  sameLock,
  strictLockVerdict
} from '../project/project-lock';
import { CliError } from './envelope';

/** The project's own local folder (LOCAL_DIR in session-shared.ts, which this light module does not import). */
export const LOCAL_DIR = '.siteorigin';

const LOCK_FILE = `${LOCAL_DIR}/lock.json`;
const lockPathOf = (dir: string) => join(dir, LOCK_FILE);

/**
 * The lock as `readLock` reads it, only ever from a file of the project's own: a lock file that is a link (to a file
 * outside the project, say) is never read through, as the journal's folders are not (transaction.ts).
 */
async function readOwnLock(path: string): Promise<LockSeen | null> {
  const st = await fs.lstat(path).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (st && !st.isFile())
    throw new CliError(
      'INVALID_PROJECT',
      `${LOCK_FILE} is not a file of the project's own (a link, say), so the CLI does not read it. Move it out of the project, then run this again.`,
      { paths: [LOCK_FILE] }
    );
  return readLock(path);
}

const lockedMessage = (host: string) =>
  `The project is open in SiteOrigin Builder or being changed by another command on ${host}, so nothing was changed. Close it there, then try again.`;

/** A lock this process holds, with its generation's claim. */
interface Held {
  path: string;
  token: string;
  claim: string;
}

async function acquire(dir: string): Promise<Held> {
  const path = lockPathOf(dir);
  await ensureDir(join(dir, LOCAL_DIR), { durable: true });
  const instance = `cli-${randomBytes(6).toString('hex')}`;
  const token = randomBytes(8).toString('hex');
  const body = toJson({ pid: process.pid, host: hostname(), instance, token, started: new Date().toISOString(), tool: 'siteorigin-cli' });
  const deadline = performance.now() + 2000;
  let taken = false;
  for (let attempt = 0; !taken && attempt < 6 && performance.now() < deadline; attempt++) {
    if (await createExclusive(path, body)) {
      taken = true;
      break;
    }
    const seen = await readOwnLock(path);
    if (!seen) continue; // let go of meanwhile
    const verdict = verdictOf(path, seen, instance);
    if (!verdict.stale) throw new CliError('LOCKED', lockedMessage(verdict.owner.host));
    // Left by a process on this computer that is gone: taken over as the app takes one, under that generation's claim.
    const claim = await claimLock(path, verdict.generation, { holder: token, waitMs: Math.max(0, deadline - performance.now()) });
    if (!claim) continue;
    try {
      if (!sameLock(await readOwnLock(path), seen)) continue;
      if ((await removeIfUnchanged(path, seen)) && (await createExclusive(path, body))) {
        await removeClaims(path, verdict.generation);
        taken = true;
      }
    } finally {
      await fs.rm(claim, { force: true }).catch(() => undefined);
    }
  }
  if (!taken) throw new CliError('LOCKED', lockedMessage('this computer'));
  // Our own generation's claim, held for the whole write: a takeover waits for it. A claim that cannot be made (a full
  // disk) lets go of the lock just made, which would otherwise outlive the command in a server that goes on running.
  const claim = await claimLock(path, token, { holder: token, waitMs: 1000 }).catch(async (e: unknown) => {
    await release({ path, token, claim: '' });
    throw e;
  });
  const held = { path, token, claim: claim ?? '' };
  // Taken over between creating the lock and claiming it (an Unlock in the app): the claim is of a lock no longer ours.
  if (!claim || !(await stillHeld(held))) {
    await release(held);
    throw new CliError('LOCKED', lockedMessage('this computer'));
  }
  return held;
}

/**
 * Who holds the project's lock now and is still there (a lock CLI writes would refuse as LOCKED), or null when no one
 * does: no lock, or one a process on this computer left behind.
 */
export async function liveLockHost(dir: string): Promise<string | null> {
  const path = lockPathOf(dir);
  const seen = await readOwnLock(path).catch(() => null);
  if (!seen) return null;
  const verdict = verdictOf(path, seen, `cli-${randomBytes(6).toString('hex')}`);
  return verdict.stale ? null : verdict.owner.host;
}

/** What the CLI says of a project whose lock someone else holds. */
export const lockedError = (host: string) => new CliError('LOCKED', lockedMessage(host));

/**
 * strictLockVerdict, and also a lock file that has held no owner for a minute: one a command was killed between
 * creating and writing (createExclusive writes it after making it), which no owner will ever come back to.
 */
function verdictOf(path: string, seen: LockSeen, instance: string) {
  const verdict = strictLockVerdict(path, seen, instance);
  if (!verdict.stale && !parseLock(seen.text) && Date.now() - seen.mtimeMs > UNWRITTEN_LOCK_MS) return { ...verdict, stale: true };
  return verdict;
}
const UNWRITTEN_LOCK_MS = 60_000;

/** How often a held lock and its claim are touched: well inside the five seconds an Unlock waits on a quiet owner's claim. */
const FRESH_MS = 1000;

/** Is the lock still this process's own? */
async function stillHeld(held: Pick<Held, 'path' | 'token'>): Promise<boolean> {
  const seen = await readOwnLock(held.path).catch(() => null);
  return !!seen && parseLock(seen.text)?.token === held.token;
}

async function release(held: Held): Promise<void> {
  // Let go of under the claim, so no takeover lands between the check and the removal; never another's lock.
  const seen: LockSeen | null = await readOwnLock(held.path).catch(() => null);
  if (seen && parseLock(seen.text)?.token === held.token) await removeIfUnchanged(held.path, seen).catch(() => undefined);
  if (held.claim) await fs.rm(held.claim, { force: true }).catch(() => undefined);
}

/**
 * Keep the lock and its claim visibly alive while the write runs: an app judges a lock or claim that stops changing
 * as left behind (an Unlock after five seconds of a quiet claim), so both are touched every FRESH_MS.
 */
function keepFresh(held: Held): () => Promise<void> {
  let busy: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    const now = new Date();
    busy = Promise.all([
      fs.utimes(held.claim, now, now).catch(() => undefined),
      stillHeld(held).then((mine) => (mine ? fs.utimes(held.path, now, now) : undefined))
    ]).catch(() => undefined);
  }, FRESH_MS);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await busy;
  };
}

/**
 * Run `write` holding the project's lock, then let it go. `write` is given a check to make before each step that
 * changes a file: false once the lock is no longer this process's.
 */
export async function withProjectLock<T>(dir: string, write: (owned: () => Promise<boolean>) => Promise<T>): Promise<T> {
  const held = await acquire(dir);
  const stop = keepFresh(held);
  try {
    return await write(() => stillHeld(held));
  } finally {
    await stop();
    await release(held);
  }
}
