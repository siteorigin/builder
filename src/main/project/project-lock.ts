/**
 * The project lock: the lock file a project open for editing holds, how a lock is judged stale, claimed and taken over,
 * and the errors an open fails with when it cannot have the project.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { sha, toJson } from './fsutil';
import { ProjectFormatError } from './documents';

/** How often an open project refreshes its lock, and how long an unrefreshed lock is still trusted. */
export const LOCK_HEARTBEAT_MS = 30_000;
export const LOCK_STALE_MS = 2 * 60_000;

/** The project is open in another live SiteOrigin Studio (on this or another computer). */
export class ProjectLockedError extends ProjectFormatError {
  constructor(
    message: string,
    public readonly owner: LockOwner
  ) {
    super(message);
  }
}

export interface LockOwner {
  host: string;
  since?: string;
  /** Identifies this acquisition of the lock, so an unlock takes over exactly the owner that was shown. */
  token?: string;
}

/** Why a project is open read-only. */
/** The project's theme pack is not available here, so it opens read-only (see themePinProblem). */
export class ThemeUnavailableError extends ProjectFormatError {
  constructor(message: string) {
    super(message);
  }
}

/**
 * History's file is there but can't be read just now (#6424), or is an earlier list than the one last saved (#6532): the
 * project opens read-only instead, so no change is made that its steps don't know of.
 */
export class HistoryUnavailableError extends ProjectFormatError {}

// ---------------------------------------------------------------------------
// Project lock
// ---------------------------------------------------------------------------

export interface LockFile {
  pid?: number;
  host?: string;
  instance?: string;
  token?: string;
  started?: string;
}
export interface LockSeen {
  text: string;
  mtimeMs: number;
}

/** An unreadable lock is most likely one being written; it is only stale once it has stayed that way this long. */
const UNREADABLE_LOCK_STALE_MS = 10_000;
/** How long an unlock waits for the owner's own claim before taking it as left by a crash part way through a command. */
export const OWNER_CLAIM_GRACE_MS = 5_000;
/** The generation shown for a project with no lock at all: an unlock then only creates one, never replaces one. */
export const NO_LOCK = 'none';

/**
 * What this app has seen of locks it could not judge by its own clock, with when it first saw each unchanged
 * (on this process's monotonic clock). Another computer's clock may be minutes or hours away from this one, so its
 * lock times are never compared with this clock; only whether they change.
 */
const sightings = new Map<string, { key: string; since: number }>();
function unchangedFor(path: string, seen: LockSeen): number {
  const key = `${seen.mtimeMs}\0${seen.text}`;
  const now = performance.now();
  const prior = sightings.get(path);
  if (prior?.key === key) return now - prior.since;
  sightings.set(path, { key, since: now });
  return 0;
}

export function parseLock(text: string): LockFile | null {
  try {
    const l = JSON.parse(text) as unknown;
    return l && typeof l === 'object' && !Array.isArray(l) ? (l as LockFile) : null;
  } catch {
    return null;
  }
}

/** The lock's content and time, read through one handle so they belong to the same file. */
export async function readLock(path: string): Promise<LockSeen | null> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(path, 'r');
    const st = await handle.stat();
    return { text: await handle.readFile('utf8'), mtimeMs: st.mtimeMs };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export const sameLock = (a: LockSeen | null, b: LockSeen) => !!a && a.text === b.text && a.mtimeMs === b.mtimeMs;

export async function createExclusive(path: string, body: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(path, 'wx');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
  try {
    await handle.writeFile(body);
  } catch (e) {
    // Never leave behind an empty file that others would take for a live lock or claim.
    await handle.close().catch(() => undefined);
    await fs.rm(path, { force: true }).catch(() => undefined);
    throw e;
  }
  await handle.close();
  return true;
}

/** Which acquisition of the lock this is: its token, or for a lock without one, its exact content. */
export function lockGeneration(seen: LockSeen): string {
  const token = parseLock(seen.text)?.token;
  return typeof token === 'string' && /^[a-f0-9]{1,64}$/.test(token) ? token : sha(seen.text).slice(0, 16);
}

/** Is a process on this computer alive? Only "no such process" says it is gone; a refusal (another user's) is alive. */
function processAlive(pid: unknown): boolean {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export function judgeLock(
  path: string,
  seen: LockSeen,
  instanceId: string,
  force: boolean | string
): { stale: boolean; owner: LockOwner; generation: string } {
  const l = parseLock(seen.text);
  const generation = lockGeneration(seen);
  const owner: LockOwner = l
    ? { host: l.host === hostname() ? 'this computer' : String(l.host || 'another computer'), since: l.started, token: generation }
    : { host: 'another computer', token: generation };
  // An unlock takes over the generation the user was shown, and nothing else: not a newer owner, not this app's own.
  if (typeof force === 'string') return { stale: generation === force, owner, generation };
  if (force === true) return { stale: true, owner, generation };
  // Unreadable: possibly another opener between creating the file and writing it.
  if (!l) return { stale: unchangedFor(path, seen) > UNREADABLE_LOCK_STALE_MS, owner, generation };
  if (l.instance === instanceId) return { stale: true, owner, generation };
  // A process on this computer that is gone holds nothing. Otherwise (a live process, perhaps a reused PID, or
  // another computer, or this one under an old name) the lock is stale only once it has stopped changing for long
  // enough on this app's own clock: lock times are never compared with it.
  if (l.host === hostname() && !processAlive(l.pid)) return { stale: true, owner, generation };
  return { stale: unchangedFor(path, seen) > LOCK_STALE_MS, owner, generation };
}

/**
 * As judgeLock, for a lock taken only to change a project that is not open (ProjectSession.whileLocked): only one an app
 * on this computer left behind when it went is stale. This app's own (an opening of the same folder under way, a preview
 * started for it), one that cannot be read, and any other app's, however quiet, are never taken.
 */
export function strictLockVerdict(
  path: string,
  seen: LockSeen,
  instanceId: string
): { stale: boolean; owner: LockOwner; generation: string } {
  const judged = judgeLock(path, seen, instanceId, false);
  const l = parseLock(seen.text);
  return { ...judged, stale: !!l && l.instance !== instanceId && l.host === hostname() && !processAlive(l.pid) };
}

/**
 * Remove a lock or claim file only if it is still exactly what was seen: it is moved aside first, and anything else
 * found there (created exclusively since) goes straight back.
 */
export async function removeIfUnchanged(path: string, seen: LockSeen): Promise<boolean> {
  const aside = `${path}.${randomBytes(4).toString('hex')}.stale`;
  try {
    await fs.rename(path, aside);
  } catch {
    return false;
  }
  const moved = sameLock(await readLock(aside).catch(() => null), seen);
  if (!moved) await fs.link(aside, path).catch(() => undefined);
  await fs.rm(aside, { force: true });
  return moved;
}

/**
 * Claim one generation of the lock: its owner holds the claim while it writes, a taker while it takes over, and only
 * one claim can be live. Claims are numbered files (lock.json.<generation>.claim.<n>), each created exclusively; the
 * highest is the live one. A claim left by an app that stopped part way is never moved or deleted by anyone else:
 * once it is judged dead it is passed over by exclusively creating the next number, so two claimants can never both
 * win, and each claimant only ever removes its own file. `holder` is the claimant's own lock token. Waits up to
 * `waitMs` for a live claim. A claim is dead once its process is provably gone, once it has not changed for the stale
 * period, or once one that names no one, or (`ownerGone`, an unlock) one the owner of that generation left, has sat
 * unchanged for longer than any command takes.
 */
export async function claimLock(
  lockPath: string,
  generation: string,
  opts: { holder: string; waitMs?: number; ownerGone?: boolean }
): Promise<string | null> {
  const dir = dirname(lockPath);
  const prefix = `${basename(lockPath)}.${generation}.claim.`;
  const body = toJson({ pid: process.pid, host: hostname(), holder: opts.holder, started: new Date().toISOString() });
  const until = performance.now() + (opts.waitMs ?? 0);
  const dead = (path: string, seen: LockSeen, l = parseLock(seen.text) as (LockFile & { holder?: unknown }) | null) =>
    (l?.host === hostname() && !processAlive(l.pid)) ||
    ((!l || (opts.ownerGone && l.holder === generation)) && unchangedFor(path, seen) > OWNER_CLAIM_GRACE_MS) ||
    unchangedFor(path, seen) > LOCK_STALE_MS;
  for (;;) {
    const taken = (await fs.readdir(dir).catch(() => [] as string[]))
      .filter((f) => f.startsWith(prefix))
      .map((f) => Number(f.slice(prefix.length)))
      .filter((n) => Number.isInteger(n) && n > 0);
    const top = taken.length ? Math.max(...taken) : 0;
    let next = top + 1;
    if (top) {
      const path = join(dir, `${prefix}${top}`);
      const seen = await readLock(path).catch(() => null);
      if (!seen)
        next = top; // released just now: that number is free again
      else {
        // A claim that says nothing (empty or torn) names no one: its maker stopped between creating and writing it,
        // or is only slow, which the checks after making a claim catch. An unlock passes over it as over the owner's
        // own, and so does anyone else (#6473).
        if (!dead(path, seen)) next = 0;
      }
    }
    const mine = join(dir, `${prefix}${next}`);
    if (next && (await createExclusive(mine, body))) {
      // Checked both ways, so a claim judged dead that was only slow (stopped between creating and writing it) and its
      // successor never both go on (#6473): a claimant whose claim has been passed over since gives it up, and one that
      // passed over a claim gives up its own when that claim has changed since it was judged.
      const names = await fs.readdir(dir).catch(() => null);
      const higher = !names || names.some((f) => f.startsWith(prefix) && Number(f.slice(prefix.length)) > next);
      // Each claim before it: gone is let go of by its maker; one that cannot be read is not known to be dead.
      let moved = false;
      for (const f of names ?? []) {
        if (moved || !f.startsWith(prefix) || !(Number(f.slice(prefix.length)) < next)) continue;
        const seen = await readLock(join(dir, f)).catch(() => undefined);
        moved = seen === undefined || (seen !== null && !dead(join(dir, f), seen));
      }
      if (!higher && !moved) return mine;
      await fs.rm(mine, { force: true }).catch(() => undefined);
    }
    if (performance.now() >= until) return null;
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** Claims on a generation that has just been replaced are of no further use to anyone. */
export async function removeClaims(lockPath: string, generation: string) {
  const dir = dirname(lockPath);
  const prefix = `${basename(lockPath)}.${generation}.claim.`;
  for (const f of await fs.readdir(dir).catch(() => [] as string[]))
    if (f.startsWith(prefix)) await fs.rm(join(dir, f), { force: true }).catch(() => undefined);
}
