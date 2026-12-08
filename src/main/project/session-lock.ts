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
import { perf } from '../perf';
import { handleStamp, lookAt, readTextAt, stampOf, statTrusted } from './stable-read';
import { makeLocalFolder } from '../runtime/cloud-files';
import type { ReadOnlyInfo } from './session-types';
import { LOCAL_DIR } from './session-shared';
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

/**
 * What opening and locking a project needs of the project session: ProjectSession itself, as its delegates hand it
 * over (session.ts checks that it has each of these).
 */
export interface LockHost {
  checkFolder: () => Promise<boolean>;
  checkLock: (claimed?: boolean, beat?: boolean) => Promise<'mine' | 'lost' | 'unknown'>;
  claimMutex: Promise<void>;
  readonly dir: string;
  emit: (eventName: string | symbol, ...args: unknown[]) => boolean;
  fence: { claimed: boolean } | null;
  folderGone: boolean;
  heartbeat: NodeJS.Timeout | null;
  lastBeat: number;
  local: (...parts: string[]) => string;
  lockOwner: string | null;
  lockState: 'none' | 'held' | 'released';
  lockToken: string | null;
  readOnly: ReadOnlyInfo | null;
  refreshLock: () => Promise<'mine' | 'lost' | 'unknown'>;
  scanned: Map<string, ScannedDoc> | null;
  serialize: <T>(fn: () => Promise<T>, writes?: boolean) => Promise<T>;
  readonly settleMs: number;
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

/** A document's text as the format scan read it, with the stat of the file it was read from (stampOf). */
export interface ScannedDoc {
  text: string;
  stamp: string;
}

/**
 * How long a file must have been left alone before its stat alone is trusted to show a later change: well past the
 * coarsest timestamps (two seconds on FAT), so a change in the same tick as the last one is never missed.
 */
export const SETTLE_MS = 3000;

/** How much of the documents' text a warm start's format scan keeps for the open that may follow (KeptScan). */
export const KEPT_SCAN_BYTES = 16 * 1024 * 1024;

/**
 * The texts a warm start's format scan read from settled files (#4400), kept for the open that takes over its lease so
 * that open need not read them again: at most `cap` bytes of them, and nothing at all once that is passed. Given to one
 * open at most (`take`), and dropped as soon as the warm start ends without one, so Welcome holds none once the pointer
 * has moved on.
 */
export class KeptScan {
  private docs: Map<string, ScannedDoc> | null = new Map();
  private bytes = 0;
  /** As ProjectSession.settleMs: how long a file must have been left alone for its text to be kept. */
  settleMs = SETTLE_MS;
  constructor(private readonly cap = KEPT_SCAN_BYTES) {}

  /** The scan's reader, keeping here what it reads from settled files. */
  reader(): DocReader {
    return settledReader(this.settleMs, (rel, doc, bytes) => this.keep(rel, doc, bytes));
  }

  /** Keep one document's text, unless this has been dropped or taken, or keeping it would pass the cap. */
  keep(rel: string, doc: ScannedDoc, bytes: number): void {
    if (!this.docs) return;
    this.bytes += bytes;
    if (this.bytes > this.cap) return this.drop();
    this.docs.set(rel, doc);
  }

  /** The texts kept, handed over once: null after that, after a drop, or when the scan passed the cap. */
  take(): Map<string, ScannedDoc> | null {
    const docs = this.docs;
    this.docs = null;
    return docs;
  }

  drop(): void {
    this.docs = null;
    this.bytes = 0;
  }

  /** How many texts are kept now (for the tests). */
  get size(): number {
    return this.docs?.size ?? 0;
  }
}

/**
 * A format scan's reader: each document read through one handle, its text passed to `keep` when its stat can stand for
 * it (statTrusted, `settleMs`). A document in `held` (an earlier scan's, KeptScan) whose file a new handle still finds
 * with the stat its text was read under is not read again: that text stands for the file still, and is kept again.
 */
export function settledReader(
  settleMs: number,
  keep: (rel: string, doc: ScannedDoc, bytes: number) => void,
  held?: Map<string, ScannedDoc> | null
): DocReader {
  return async (abs, rel) => {
    const was = held?.get(rel);
    if (was) {
      held!.delete(rel);
      // Through a handle, as the read was: opening it is what makes a network drive look at the file again (NFS's
      // close-to-open), where a stat by path may answer from what it cached, and its stat has the read's form.
      if ((await handleStamp(abs)) === was.stamp) {
        perf.count('docs.reused');
        keep(rel, was, was.text.length);
        return was.text;
      }
    }
    const started = Date.now();
    const read = await readTextAt(abs);
    if (!read) return null;
    perf.count('files.read');
    perf.count('docs.read');
    // Only a file left alone long enough that a later change cannot share its timestamps (statTrusted).
    if (read.st && statTrusted(read.st, started, settleMs)) keep(rel, { text: read.text, stamp: stampOf(read.st) }, Number(read.st.size));
    return read.text;
  };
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
      return new ProjectLockedError(`This project is already open in SiteOrigin Builder on ${verdict.owner.host}.`, verdict.owner);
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
 * says yes. A takeover found here makes the session read-only at once; anything inconclusive says no.
 *
 * Inside a command (or while one runs), that command's claim on the lock generation covers the check. Called from
 * outside one (the preview, an export, the workspace save), it holds the claim just for the check.
 */
export async function stillOwner(session: LockHost): Promise<boolean> {
  if (session.readOnly) return false;
  if (session.lockState === 'none') return true;
  if (session.lockState !== 'held') return false;
  // Only the command itself, or the heartbeat, moves the lock's time.
  if (session.fence) return (await session.checkLock(session.fence.claimed, false)) === 'mine';
  return (await session.withOwnClaim((claimed) => session.checkLock(claimed, false))) === 'mine';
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
              // There is nowhere to make a claim in a folder that is gone.
              if (await session.checkFolder()) return null;
              throw e;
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
  return session.withOwnClaim(async (claimed) => {
    session.fence = { claimed };
    try {
      return await fn();
    } finally {
      session.fence = null;
    }
  });
}

/**
 * Whether the project folder is gone: moved, renamed or deleted while open. Once found gone, this session never writes
 * again (that would make a folder at the old address) and is read-only, saying why, even if the folder comes back.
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
    session.stopHeartbeat();
    session.lockState = 'released';
    session.lockToken = null;
    session.readOnly = {
      reason: seen
        ? 'Another SiteOrigin Builder took over this project, so it is read-only here. Close and reopen it to edit.'
        : 'This project’s lock was removed, so it is read-only here. Unlock it to edit.',
      canUnlock: true,
      lockToken: seen ? lockGeneration(seen) : NO_LOCK
    };
    session.emit('lock-lost');
    session.emit('history');
    return 'lost';
  }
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
