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
import { toJson } from '../project/fsutil';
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

export const lockPathOf = (dir: string) => join(dir, LOCAL_DIR, 'lock.json');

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
  await fs.mkdir(join(dir, LOCAL_DIR), { recursive: true });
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
    const seen = await readLock(path);
    if (!seen) continue; // let go of meanwhile
    const verdict = strictLockVerdict(path, seen, instance);
    if (!verdict.stale) throw new CliError('LOCKED', lockedMessage(verdict.owner.host));
    // Left by a process on this computer that is gone: taken over as the app takes one, under that generation's claim.
    const claim = await claimLock(path, verdict.generation, { holder: token, waitMs: Math.max(0, deadline - performance.now()) });
    if (!claim) continue;
    try {
      if (!sameLock(await readLock(path), seen)) continue;
      if ((await removeIfUnchanged(path, seen)) && (await createExclusive(path, body))) {
        await removeClaims(path, verdict.generation);
        taken = true;
      }
    } finally {
      await fs.rm(claim, { force: true }).catch(() => undefined);
    }
  }
  if (!taken) throw new CliError('LOCKED', lockedMessage('this computer'));
  // Our own generation's claim, held for the whole write: a takeover waits for it.
  const claim = await claimLock(path, token, { holder: token, waitMs: 1000 });
  if (!claim) {
    await release({ path, token, claim: '' });
    throw new CliError('LOCKED', lockedMessage('this computer'));
  }
  return { path, token, claim };
}

/** Is the lock still this process's own? */
export async function stillHeld(held: Pick<Held, 'path' | 'token'>): Promise<boolean> {
  const seen = await readLock(held.path).catch(() => null);
  return !!seen && parseLock(seen.text)?.token === held.token;
}

async function release(held: Held): Promise<void> {
  if (held.claim) await fs.rm(held.claim, { force: true }).catch(() => undefined);
  const seen: LockSeen | null = await readLock(held.path).catch(() => null);
  // Never another's: a lock taken over meanwhile stays its new owner's.
  if (seen && parseLock(seen.text)?.token === held.token) await removeIfUnchanged(held.path, seen).catch(() => undefined);
}

/**
 * Run `write` holding the project's lock, then let it go. `write` is given a check to make before each step that
 * changes a file: false once the lock is no longer this process's.
 */
export async function withProjectLock<T>(dir: string, write: (owned: () => Promise<boolean>) => Promise<T>): Promise<T> {
  const held = await acquire(dir);
  try {
    return await write(() => stillHeld(held));
  } finally {
    await release(held);
  }
}
