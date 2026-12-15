/**
 * Opening a project for editing: its lock (taking it, the heartbeat that keeps it, checking it is still this app's,
 * giving it up), the read of its folder, and the local folders it needs. ProjectSession delegates each of these to
 * the function of the same name here, handing itself over as the host: serialization, revision order and the commit
 * pipeline stay the session's.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { eachAtMost, ensureDir, FolderPass, inBatches, safeJoinLooking, syncDir, toJson } from './fsutil';
import { type DocReader, MANIFEST_FILE } from './documents';
import { lookAt, stampOf } from './stable-read';
import { type ScannedDoc, settledReader } from './settled-scan';
import { makeLocalFolder } from '../runtime/cloud-files';
import { projectDisplayName } from '@shared/project-name';
import type { ProjectState } from '@shared/types';
import { otherProjectIn, replacedInfo } from './replaced-project';
import type { ActiveRunInfo, ReadOnlyInfo } from './session-types';
import { HISTORY_RETURNED, LIST_UNREAD, LOCAL_DIR } from './session-shared';
import type { OwnList } from './own-list';
import {
  claimLock,
  createExclusive,
  judgeLock,
  LOCK_HEARTBEAT_MS,
  lockGeneration,
  type LockSeen,
  NO_LOCK,
  OWNER_CLAIM_GRACE_MS,
  parseLock,
  ProjectLockedError,
  readLock,
  removeClaims,
  removeIfUnchanged,
  sameLock,
  strictLockVerdict
} from './project-lock';

/** Why a project whose folder went while it was open is read-only. */
const FOLDER_GONE: ReadOnlyInfo = {
  reason:
    'The project folder is gone: it was moved, renamed or deleted, so it is read-only here. Close the project, then open it from where it is now.',
  preview: 'There is no preview: the project folder is gone.',
  canUnlock: false
};

/** The project in this session's folder, when it is a different one from the session's own (#6368). */
async function otherProjectHere(session: LockHost): Promise<{ name: string } | null> {
  // An opening that lost its lock before reading the project has no ID to compare.
  const mine = (session.state as ProjectState | undefined)?.manifest.projectId;
  return mine ? otherProjectIn(session.dir, mine) : null;
}

/**
 * A different project found in this session's folder (#6368): the session is made what a folder gone makes it,
 * read-only for good and saying why, so it never writes again, never reads the other project as its own, and has
 * nothing to unlock. A lock of its own still in the folder (the files were replaced around it) is taken out under the
 * claim, as closing would, so the other project is not left locked.
 */
export async function noteReplaced(session: LockHost, other: string, claimed = !!session.fence?.claimed) {
  if (session.folderGone) return;
  session.folderGone = true;
  session.readOnly = replacedInfo(other, projectDisplayName(session.state));
  session.stopHeartbeat();
  if (session.lockState === 'held' && claimed) {
    const lockPath = session.local('lock.json');
    const seen = await readLock(lockPath).catch(() => null);
    if (seen && parseLock(seen.text)?.token === session.lockToken) await removeIfUnchanged(lockPath, seen).catch(() => undefined);
  }
  if (session.lockState === 'held') session.lockState = 'released';
  session.lockToken = null;
  // As for a takeover: whatever is writing into the folder, or running there, stops.
  session.emit('lock-lost');
  session.emit('history');
}

/**
 * What opening and locking a project needs of the project session: ProjectSession itself, as its delegates hand it
 * over (session.ts checks that it has each of these).
 */
export interface LockHost {
  readonly activeRun: ActiveRunInfo | null;
  checkFolder: () => Promise<boolean>;
  checkLock: (claimed?: boolean, beat?: boolean) => Promise<'mine' | 'lost' | 'unknown'>;
  claimMutex: Promise<void>;
  readonly dir: string;
  emit: (eventName: string | symbol, ...args: unknown[]) => boolean;
  fence: { claimed: boolean } | null;
  enteringFence: Promise<void> | null;
  folderGone: boolean;
  heartbeat: NodeJS.Timeout | null;
  lastBeat: number;
  listStillOwn: () => Promise<boolean>;
  lockStillMine: () => Promise<boolean>;
  keepAtReturn: () => void;
  local: (...parts: string[]) => string;
  noteReplaced: (other: string, claimed?: boolean) => Promise<void>;
  lockOwner: string | null;
  lockState: 'none' | 'held' | 'released';
  lockToken: string | null;
  /** History's list, in a session that opened without one (#6424). */
  readonly ownList: OwnList | null;
  readOnly: ReadOnlyInfo | null;
  refreshLock: () => Promise<'mine' | 'lost' | 'unknown'>;
  scanned: Map<string, ScannedDoc> | null;
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  readonly settleMs: number;
  readonly state: ProjectState;
  startHeartbeat: () => void;
  stopHeartbeat: () => void;
  withOwnClaim: <T>(fn: (claimed: boolean) => Promise<T>) => Promise<T>;
}

export async function leaseLock(session: LockHost, instanceId: string): Promise<boolean> {
  const lockPath = session.local('lock.json');
  if (
    !(await fs.lstat(session.local()).then(
      (st) => st.isDirectory(),
      () => false
    ))
  )
    return false;
  const token = randomBytes(8).toString('hex');
  const body = toJson({ pid: process.pid, host: hostname(), instance: instanceId, token, started: new Date().toISOString() });
  if (!(await createExclusive(lockPath, body))) return false;
  session.lockOwner = instanceId;
  session.lockToken = token;
  session.lockState = 'held';
  session.startHeartbeat();
  return true;
}

/**
 * Whether the lock file still names this session's acquisition, read without taking its claim: a quick look, so a
 * lease notices an unlock from another app between heartbeats. No answer it gives is acted on as ownership.
 */
export async function lockReadsMine(session: LockHost): Promise<boolean> {
  if (session.lockState !== 'held') return false;
  const seen = await readLock(session.local('lock.json')).catch(() => null);
  return !!seen && parseLock(seen.text)?.token === session.lockToken;
}

/**
 * How the open's format scan reads each document: through one handle, keeping the text when its stat can stand for it,
 * and taking a warm start's text (`held`, #4400) in place of a read while its file is unchanged.
 */
export function scanReader(session: LockHost, held?: Map<string, ScannedDoc> | null): DocReader {
  const scanned = new Map<string, ScannedDoc>();
  session.scanned = scanned;
  return settledReader(session.settleMs, (rel, doc) => scanned.set(rel, doc), held);
}

/**
 * The format scan's texts that still stand for their files, by project-relative path: each file's stat is the one
 * its text was read under, so it holds those bytes still. A file replaced or changed since (by recovery, by another
 * app) is read again, as is one whose stat cannot be compared (on Windows, a handle's and a path's differ in form).
 */
export async function stillScanned(session: LockHost): Promise<Map<string, string>> {
  const scanned = [...(session.scanned ?? [])];
  session.scanned = null;
  // Checked as reading it would be: a folder swapped for a link since is read, and refused, as before. The folders on
  // the way are checked once for every file, each file's own stat taken by that check when it saw a file of its own
  // there with no link on the way, and nothing is kept when a folder it trusted changed by the end (FolderPass).
  const pass = new FolderPass();
  const now = await inBatches(scanned, ([rel]) => {
    try {
      const { abs, st } = safeJoinLooking(session.dir, rel, pass);
      return st ?? (st === null ? ('missing' as const) : lookAt(abs));
    } catch {
      return 'failed' as const;
    }
  });
  if (!pass.stillOwn()) return new Map();
  const out = new Map<string, string>();
  scanned.forEach(([rel, { text, stamp }], i) => {
    const st = now[i];
    if (typeof st === 'object' && stampOf(st) === stamp) out.set(rel, text);
  });
  return out;
}

export async function ensureLocalDirs(session: LockHost) {
  // The cache, made here when it is not there, is marked never to be synced by a cloud drive before anything is
  // written into it. One there already is left as it is (cloud-files.ts, #3437).
  await ensureDir(session.local());
  await makeLocalFolder(session.dir, `${LOCAL_DIR}/cache`);
  // Recorded durably: a journal written later relies on the blobs folder being there after a power loss. Each is
  // flushed even when it exists, since an app that stopped part way may have created it, or a file in it, without.
  for (const d of ['history/blobs', 'sessions', 'cache/dev', 'recovery']) await ensureDir(session.local(d));
  // Flushed together: each must be on disk before anything relies on it (recovery, a journal), not before the others,
  // and all have settled before this returns, failed or not.
  const flushed = [session.dir, session.local(), session.local('history'), session.local('history', 'blobs'), session.local('sessions')];
  await eachAtMost(flushed.length, flushed, (d) => syncDir(d));
}

/**
 * Acquire the per-project process lock. Returns an error when another live app owns it.
 *
 * Ownership is a token, fresh for each acquisition, in lock.json. The name is only ever created exclusively, so two
 * openers can never both create it. Each lock generation has one claim file, created exclusively: the owner holds it
 * through every command that writes (so no takeover lands part way through one), and a taker holds it while it
 * checks the lock is still exactly what it judged, moves it aside, verifies what it moved and creates its own.
 * `force` takes over without the staleness check (the user's "Unlock"); given the generation the user was shown, it
 * takes over only that owner, so two Unlocks of one owner leave one successor rather than the second displacing it.
 * `strict` takes over only the lock of an app on this computer that is gone (strictLockVerdict).
 */
export async function acquireLock(
  session: LockHost,
  instanceId: string,
  force: boolean | string = false,
  strict = false
): Promise<ProjectLockedError | null> {
  const lockPath = session.local('lock.json');
  const token = randomBytes(8).toString('hex');
  const body = toJson({ pid: process.pid, host: hostname(), instance: instanceId, token, started: new Date().toISOString() });
  const take = async (retired?: string) => {
    session.lockOwner = instanceId;
    session.lockToken = token;
    session.lockState = 'held';
    session.startHeartbeat();
    if (retired) await removeClaims(lockPath, retired);
    return null;
  };
  // The owner holds the claim while it writes, and another taker while it takes over: both take moments. An unlock
  // says the owner is gone, so a claim the owner itself left (it stopped part way through a command) is passed
  // over once it has sat unchanged for longer than any command takes; a live owner's save finishes first.
  const unlocking = force !== false;
  const deadline = performance.now() + (unlocking ? OWNER_CLAIM_GRACE_MS + 3000 : 2000);
  for (let attempt = 0; attempt < 6 && performance.now() < deadline; attempt++) {
    if (await createExclusive(lockPath, body)) return take();
    const seen = await readLock(lockPath);
    if (!seen) continue; // released meanwhile
    const verdict = strict ? strictLockVerdict(lockPath, seen, instanceId) : judgeLock(lockPath, seen, instanceId, force);
    if (!verdict.stale)
      return new ProjectLockedError(`This project is already open in SiteOrigin Studio on ${verdict.owner.host}.`, verdict.owner);
    const claim = await claimLock(lockPath, verdict.generation, {
      holder: token,
      waitMs: Math.max(0, deadline - performance.now()),
      ownerGone: unlocking
    });
    if (!claim) continue;
    try {
      // Under the claim, the lock must still be the one judged: content, and time (a heartbeat changes only that).
      if (!sameLock(await readLock(lockPath), seen)) continue;
      if ((await removeIfUnchanged(lockPath, seen)) && (await createExclusive(lockPath, body))) return take(verdict.generation);
    } finally {
      await fs.rm(claim, { force: true }).catch(() => undefined);
    }
  }
  // Report whoever holds it now, so an unlock offered from here targets that owner.
  const now = await readLock(lockPath).catch(() => null);
  const owner = now ? judgeLock(lockPath, now, instanceId, false).owner : { host: 'another computer', token: NO_LOCK };
  return new ProjectLockedError('The project lock could not be acquired. Try again.', owner);
}

/**
 * Before a write: is this session still the lock's owner? Only a lock positively read back as this session's own
 * says yes. A takeover found here makes the session read-only at once; anything inconclusive says no. So does a History
 * list found back in a session that opened without one (listStillOwn).
 *
 * Inside a command (or while one runs), that command's claim on the lock generation covers the check. Called from
 * outside one (the preview, an export, the workspace save), it holds the claim just for the check.
 */
export async function stillOwner(session: LockHost): Promise<boolean> {
  // A check arriving as a command takes its claim can use it just like one arriving during the command.
  // Otherwise the check queues behind the entire write (a starting version, for example). Read the lock
  // afresh in either case, and take our own claim as usual if there is no longer a command running.
  if (session.enteringFence !== null) await session.enteringFence;
  if (session.readOnly) return false;
  if (session.lockState === 'none') return true;
  return (await session.lockStillMine()) && (await session.listStillOwn().catch(() => false));
}

/** Whether the lock, taken as the project opened, is still this session's: alone, whatever else made it read-only. */
export async function lockStillMine(session: LockHost): Promise<boolean> {
  if (session.lockState !== 'held') return false;
  // Only the command itself, or the heartbeat, moves the lock's time.
  const lock = session.fence
    ? await session.checkLock(session.fence.claimed, false)
    : await session.withOwnClaim((claimed) => session.checkLock(claimed, false));
  return lock === 'mine';
}

/**
 * Whether History's file may be written: in a session that opened without one (#6424), only while none but its own is
 * there. One that came back makes the session read-only at once, as a takeover does, so nothing is saved, collected or
 * recorded against a History that isn't the one on disk. One that can't be read to tell just now is thrown: the write it
 * was asked for fails, as on any fault of the disk, and is never taken for done.
 */
export async function listStillOwn(session: LockHost): Promise<boolean> {
  const look = (await session.ownList?.look()) ?? 'own';
  // Found back by another look meanwhile (the preview's, say), which may have read the file later than this one.
  if (session.ownList && session.readOnly) return false;
  if (look === 'unknown') throw new Error(LIST_UNREAD);
  if (look === 'back') {
    // An AI request at work ends without its checkpoint (abortRun), which its rollback puts back at the next opening.
    if (session.activeRun) session.keepAtReturn();
    session.readOnly = { reason: HISTORY_RETURNED, preview: HISTORY_RETURNED, canUnlock: false };
    session.emit('lock-lost');
    session.emit('history');
  }
  return look === 'own';
}

/** Run `fn` holding this lock generation's claim (`claimed`: it could be had), one user in this app at a time. */
export async function withOwnClaim<T>(session: LockHost, fn: (claimed: boolean) => Promise<T>): Promise<T> {
  const prior = session.claimMutex;
  let release!: () => void;
  session.claimMutex = new Promise<void>((r) => (release = r));
  await prior;
  try {
    const claim =
      session.lockState === 'held'
        ? await claimLock(session.local('lock.json'), session.lockToken!, { holder: session.lockToken!, waitMs: 1000 }).catch(
            async (e: unknown) => {
              // There is nowhere to make a claim in a folder that is gone, nor one to make in another project's (#6368),
              // which may hold none of this app's local folders.
              if (await session.checkFolder()) return null;
              const other = await otherProjectHere(session);
              if (!other) throw e;
              await session.noteReplaced(other.name);
              return null;
            }
          )
        : null;
    try {
      return await fn(!!claim);
    } finally {
      if (claim) await fs.rm(claim, { force: true }).catch(() => undefined);
    }
  } finally {
    release();
  }
}

/** Run `fn` holding this lock generation's claim, so no takeover can land part way through it. */
export async function fenced<T>(session: LockHost, fn: () => Promise<T>): Promise<T> {
  if (session.lockState !== 'held' || session.fence) return fn();
  let entered!: () => void;
  session.enteringFence = new Promise<void>((resolve) => (entered = resolve));
  try {
    return await session.withOwnClaim(async (claimed) => {
      session.fence = { claimed };
      session.enteringFence = null;
      entered();
      try {
        return await fn();
      } finally {
        session.fence = null;
      }
    });
  } finally {
    // A claim that threw before the command began must not strand a check.
    if (session.enteringFence !== null) {
      session.enteringFence = null;
      entered();
    }
  }
}

/**
 * Whether the project folder is gone: moved, renamed or deleted while open, or found holding a different project
 * (noteReplaced). Once found gone, this session never writes again (that would make a folder at the old address) and is
 * read-only, saying why, even if the folder comes back.
 */
export async function checkFolder(session: LockHost): Promise<boolean> {
  if (session.folderGone) return true;
  const missing = (path: string) =>
    fs.stat(path).then(
      () => false,
      (e: NodeJS.ErrnoException) => e.code === 'ENOENT' || e.code === 'ENOTDIR'
    );
  // While the lock is held, both of the project's own files are looked for: a manifest being replaced by another tool
  // never looks like the whole folder going, and an empty folder made again at the old address still does. Without
  // the lock (read-only, or taken over) there may rightly be no lock file, so only the folder says.
  const markers = session.lockState === 'held' ? [join(session.dir, MANIFEST_FILE), session.local('lock.json')] : [session.dir];
  if (!(await Promise.all(markers.map(missing))).every(Boolean)) return false;
  if (session.folderGone) return true;
  session.folderGone = true;
  session.stopHeartbeat();
  session.lockState = 'released';
  session.lockToken = null;
  session.readOnly = { ...FOLDER_GONE };
  // As for a takeover: whatever is writing into the folder, or running there, stops.
  session.emit('lock-lost');
  session.emit('history');
  return true;
}

/** Keep the lock fresh, and notice when another app has taken it over (it was unlocked from elsewhere). */
export function startHeartbeat(session: LockHost) {
  session.stopHeartbeat();
  session.heartbeat = setInterval(() => void session.refreshLock().catch(() => undefined), LOCK_HEARTBEAT_MS);
  session.heartbeat.unref?.();
}

/**
 * Refresh the lock's time; if another app now owns it, stop writing and become read-only. It waits for a command
 * in progress (never for one that only reads, such as an export), so a long read never starves the heartbeat.
 */
export function refreshLock(session: LockHost): Promise<'mine' | 'lost' | 'unknown'> {
  return session.withOwnClaim((claimed) => session.checkLock(claimed, true));
}

/**
 * `claimed`: this generation's claim is held here, so no takeover can be part way through. `beat`: also move the
 * lock's time on, which is only safe while the claim is held by whoever is checking.
 */
export async function checkLock(session: LockHost, claimed = !!session.fence?.claimed, beat = true): Promise<'mine' | 'lost' | 'unknown'> {
  if (session.lockState !== 'held') return 'unknown';
  // Another app holds this generation's claim: it is taking the lock over right now.
  if (!claimed) return 'unknown';
  const lockPath = session.local('lock.json');
  let seen: LockSeen | null;
  try {
    seen = await readLock(lockPath);
  } catch {
    return 'unknown';
  }
  const l = seen && parseLock(seen.text);
  // No lock because there is no folder is not a lock someone removed. Either look may have found the folder gone,
  // here or elsewhere, which already settled what this session is.
  if (!seen) await session.checkFolder();
  if (session.lockState !== 'held') return 'unknown';
  // Unreadable is most likely a lock being written: not proof of another owner, and not proof of this one.
  if (seen && !l) return 'unknown';
  // Another owner, or none: with this generation's claim held here no takeover can be part way through, so a
  // missing lock was released by a successor (or deleted). Either way this session must not write again, and is
  // never the one to re-create it.
  if (!seen || l!.token !== session.lockToken) {
    // A different project put where this one was (#6368) is not this project's lock taken or removed: unlocking it
    // would edit the other project, and reading it would make it this one.
    const other = await otherProjectHere(session);
    if (session.lockState !== 'held') return 'unknown';
    if (other) {
      await session.noteReplaced(other.name);
      return 'lost';
    }
    session.stopHeartbeat();
    session.lockState = 'released';
    session.lockToken = null;
    session.readOnly = {
      reason: seen
        ? 'Another copy of SiteOrigin Studio took over this project, so it is read-only here. Close and reopen it to edit.'
        : 'This project’s lock was removed, so it is read-only here. Unlock it to edit.',
      canUnlock: true,
      lockToken: seen ? lockGeneration(seen) : NO_LOCK
    };
    session.emit('lock-lost');
    session.emit('history');
    return 'lost';
  }
  // Still this session's lock, but around a different project's files (#6368), looked for at each heartbeat: no more.
  const replaced = beat ? await otherProjectHere(session) : null;
  if (replaced && session.lockState === 'held') return (await session.noteReplaced(replaced.name, claimed), 'lost');
  // Only the time changes, never the content, and only under the claim, so a heartbeat never touches a lock that
  // replaced this one. Each beat is later than the last even if this computer's clock steps back.
  if (beat) {
    session.lastBeat = Math.max(Date.now(), session.lastBeat + 1000);
    const t = new Date(session.lastBeat);
    await fs.utimes(lockPath, t, t).catch(() => undefined);
  }
  // Closed meanwhile: no longer this session's to use.
  return session.lockState === 'held' ? 'mine' : 'unknown';
}

export function stopHeartbeat(session: LockHost) {
  if (session.heartbeat) clearInterval(session.heartbeat);
  session.heartbeat = null;
}

export async function releaseLock(session: LockHost) {
  session.stopHeartbeat();
  await session.serialize(async () => {
    if (session.lockState !== 'held') return;
    // Nothing after this may refresh or re-create the lock: a closed session never writes again.
    session.lockState = 'released';
    // Without the claim, a takeover is part way through: it replaces the lock itself.
    if (!session.fence?.claimed) return;
    const lockPath = session.local('lock.json');
    const seen = await readLock(lockPath).catch(() => null);
    if (seen && parseLock(seen.text)?.token === session.lockToken) await removeIfUnchanged(lockPath, seen);
  });
  session.lockToken = null;
}
