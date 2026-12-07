/**
 * The dictation models on this computer (#4535): each tier's files in a folder of its own under the app's data folder,
 * downloaded from the pinned addresses in shared/dictation.ts and checked against their exact size and SHA-256 before
 * they take their real name. A file being fetched is kept beside them as `<name>.part`, so a download that was cancelled,
 * failed or cut short by quitting carries on from where it stopped: the bytes already there are hashed again, and the
 * rest is asked for with a Range request. A server that sends the whole file instead starts it again from nothing.
 *
 * Only a file whose size and digest matched ever has its real name, which starts with the digest it was checked against
 * (storedName), so a tier is ready when every one of its files is there at its exact size, and a model pinned again to
 * other bytes of the same name and size is never taken for the one on disk. Before a model is loaded its files are
 * hashed again, once a run for each file as it is on disk (verified), so bytes damaged since never reach the engine:
 * a file that no longer matches is deleted, for the next download to fetch again. One download runs at a time:
 * starting another tier's pauses the one running.
 *
 * No electron import: the caller passes the fetch to use (Electron's net.fetch in the app, which follows the system's
 * proxy settings), so this is tested against a local server.
 */
import { createHash, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DICTATION_TIER_INFO,
  DICTATION_TIERS,
  tierBytes,
  type DictationFile,
  type DictationModelStatus,
  type DictationTier
} from '@shared/dictation';

export type ModelFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

export interface DictationModelsOptions {
  /** The folder every tier's folder is kept in. */
  root: string;
  fetch: ModelFetch;
  /** A tier's status changed (progress included, at most every `progressMs`). */
  onChange?: (tier: DictationTier, status: DictationModelStatus) => void;
  /** Each tier's files; the pinned ones unless a test names others. */
  files?: Partial<Record<DictationTier, readonly DictationFile[]>>;
  progressMs?: number;
}

/** How a download ended: done, paused (cancelled or replaced by another), or failed with a message to show. */
export type DownloadOutcome = { ok: true } | { ok: false; paused: true } | { ok: false; paused?: false; message: string };

/** A download stopped on purpose: by pause, remove, another tier's download or quitting. */
class Stopped extends Error {}

/** Why a file could not be fetched, in words for the author. */
export class DownloadProblem extends Error {}

const PART = '.part';
/** A stored model file's name: the start of a digest, then a model file's own name, and `.part` while it is fetched. */
const STORED = /^[0-9a-f]{16}-(.+?)(?:\.part)?$/;

/** The name a checked file is kept under in its tier's folder: the start of its digest, then its own name. */
export const storedName = (f: DictationFile): string => `${f.sha256.slice(0, 16)}-${f.name}`;

async function sizeOf(path: string): Promise<number | null> {
  try {
    const s = await stat(path);
    return s.isFile() ? s.size : null;
  } catch {
    return null;
  }
}

/** Feed the first `bytes` of `path` to `hash`. */
function hashFile(path: string, hash: Hash, bytes: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (bytes === 0) return resolve();
    const s = createReadStream(path, { start: 0, end: bytes - 1 });
    s.on('data', (chunk) => hash.update(chunk));
    s.on('error', reject);
    s.on('end', resolve);
  });
}

/** What went wrong, said for the author: the network, the disk, or the file itself. */
export function downloadMessage(e: unknown): string {
  if (e instanceof DownloadProblem) return e.message;
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOSPC') return 'There isn’t enough free disk space for the model.';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'The model couldn’t be saved in the app’s data folder.';
  return 'The model couldn’t be downloaded. Check your internet connection and try again.';
}

export class DictationModels {
  readonly root: string;
  private readonly fetch: ModelFetch;
  private readonly onChange: (tier: DictationTier, status: DictationModelStatus) => void;
  private readonly files: Record<DictationTier, readonly DictationFile[]>;
  private readonly progressMs: number;
  /** The download running, if any. */
  private active: { tier: DictationTier; abort: AbortController; done: Promise<DownloadOutcome> } | null = null;
  /** Bytes the running download has on disk, for its progress. */
  private received = 0;
  /** Files hashed again this run and found to match, by path, with the size, time and inode they had then. */
  private checked = new Map<string, string>();
  /** Hashes running now, by path: a second start asking for the same file waits for the first's answer. */
  private hashing = new Map<string, Promise<boolean>>();

  constructor(opts: DictationModelsOptions) {
    this.root = opts.root;
    this.fetch = opts.fetch;
    this.onChange = opts.onChange ?? (() => {});
    this.files = Object.fromEntries(DICTATION_TIERS.map((t) => [t, opts.files?.[t] ?? DICTATION_TIER_INFO[t].files])) as Record<
      DictationTier,
      readonly DictationFile[]
    >;
    this.progressMs = opts.progressMs ?? 200;
  }

  /** The folder one tier's files are kept in. */
  folder(tier: DictationTier): string {
    return join(this.root, tier);
  }

  private total(tier: DictationTier): number {
    return this.files[tier] === DICTATION_TIER_INFO[tier].files ? tierBytes(tier) : this.files[tier].reduce((n, f) => n + f.bytes, 0);
  }

  /** How much of `tier` is on disk: its files that are complete, and every byte kept, partial files' included. */
  private async onDisk(tier: DictationTier): Promise<{ complete: number; received: number }> {
    let complete = 0;
    let received = 0;
    for (const f of this.files[tier]) {
      const path = join(this.folder(tier), storedName(f));
      if ((await sizeOf(path)) === f.bytes) {
        complete++;
        received += f.bytes;
      } else received += Math.min(f.bytes, (await sizeOf(path + PART)) ?? 0);
    }
    return { complete, received };
  }

  /** Where one tier's model is: being downloaded, ready, partly downloaded, or not at all. */
  async status(tier: DictationTier): Promise<DictationModelStatus> {
    const total = this.total(tier);
    if (this.active?.tier === tier) return { state: 'downloading', received: this.received, total };
    const { complete, received } = await this.onDisk(tier);
    if (complete === this.files[tier].length) return { state: 'ready' };
    return received > 0 ? { state: 'paused', received, total } : { state: 'none' };
  }

  async statuses(): Promise<Record<DictationTier, DictationModelStatus>> {
    const all = await Promise.all(DICTATION_TIERS.map((t) => this.status(t)));
    return Object.fromEntries(DICTATION_TIERS.map((t, i) => [t, all[i]])) as Record<DictationTier, DictationModelStatus>;
  }

  /**
   * One ready tier's files by role, or null while it is not ready. Each file is hashed again the first time it is asked
   * for as it is on disk; one that no longer matches is deleted, leaving the tier to be downloaded again.
   */
  async paths(tier: DictationTier): Promise<Record<DictationFile['role'], string> | null> {
    if ((await this.status(tier)).state !== 'ready') return null;
    let damaged = false;
    for (const f of this.files[tier]) if (!(await this.verified(f, join(this.folder(tier), storedName(f))))) damaged = true;
    if (damaged) {
      this.onChange(tier, await this.status(tier));
      return null;
    }
    return Object.fromEntries(this.files[tier].map((f) => [f.role, join(this.folder(tier), storedName(f))])) as Record<
      DictationFile['role'],
      string
    >;
  }

  /**
   * Whether the file at `path` is still the bytes `f` pins: hashed once for each size, time and inode it has, one hash
   * at a time for each path. A file that is gone, or changed while it was read, is not ready; only a file that was read
   * whole, unchanged, and did not match is deleted.
   */
  private verified(f: DictationFile, path: string): Promise<boolean> {
    const running = this.hashing.get(path);
    if (running) return running;
    const check = this.verify(f, path).finally(() => this.hashing.delete(path));
    this.hashing.set(path, check);
    return check;
  }

  private async verify(f: DictationFile, path: string): Promise<boolean> {
    const stampOf = async () => {
      const s = await stat(path);
      return s.isFile() && s.size === f.bytes ? `${s.size}:${s.mtimeMs}:${s.ino}` : null;
    };
    try {
      const stamp = await stampOf();
      if (!stamp) return false;
      if (this.checked.get(path) === stamp) return true;
      const hash = createHash('sha256');
      await hashFile(path, hash, f.bytes);
      // Replaced or written to while it was read: what was read says nothing about the file there now.
      if ((await stampOf()) !== stamp) return false;
      if (hash.digest('hex') === f.sha256) {
        this.checked.set(path, stamp);
        return true;
      }
      this.checked.delete(path);
      await rm(path, { force: true });
      return false;
    } catch {
      return false;
    }
  }

  /** Whether `tier` is being downloaded now. */
  downloading(tier: DictationTier): boolean {
    return this.active?.tier === tier;
  }

  /**
   * Download `tier`, or carry on with what an earlier download left. Asked again while it runs, the same download is
   * answered; asked while another tier downloads, that one is paused first.
   */
  download(tier: DictationTier): Promise<DownloadOutcome> {
    if (this.active?.tier === tier) return this.active.done;
    const before = this.active ? this.stop() : Promise.resolve();
    const abort = new AbortController();
    const done = before.then(() => this.run(tier, abort.signal));
    const entry = { tier, abort, done };
    this.active = entry;
    this.received = 0;
    void done.then(async () => {
      if (this.active === entry) this.active = null;
      this.onChange(tier, await this.status(tier));
    });
    return done;
  }

  /** Stop the running download, keeping what it has: its tier is left paused, to be resumed. */
  async pause(tier: DictationTier): Promise<void> {
    if (this.active?.tier === tier) await this.stop();
  }

  /** Stop whatever download is running (quitting), keeping what it has. */
  async stop(): Promise<void> {
    const running = this.active;
    if (!running) return;
    running.abort.abort(new Stopped());
    await running.done;
  }

  /** Delete `tier`'s files, stopping its download first. */
  async remove(tier: DictationTier): Promise<void> {
    await this.pause(tier);
    await rm(this.folder(tier), { recursive: true, force: true });
    this.onChange(tier, await this.status(tier));
  }

  private async run(tier: DictationTier, signal: AbortSignal): Promise<DownloadOutcome> {
    const dir = this.folder(tier);
    const files = this.files[tier];
    const total = this.total(tier);
    let last = 0;
    let done = 0;
    // `have`: the bytes of the file being fetched that are on disk.
    const progress = (have: number, force = false) => {
      this.received = done + have;
      const now = Date.now();
      if (!force && now - last < this.progressMs) return;
      last = now;
      this.onChange(tier, { state: 'downloading', received: this.received, total });
    };
    try {
      this.received = (await this.onDisk(tier)).received;
      this.onChange(tier, { state: 'downloading', received: this.received, total });
      await mkdir(dir, { recursive: true });
      // A model file of another pin is never used, so it goes; anything else is left alone, a folder included.
      const keep = new Set(files.flatMap((f) => [storedName(f), storedName(f) + PART]));
      const modelNames = new Set(DICTATION_TIERS.flatMap((t) => [...this.files[t], ...DICTATION_TIER_INFO[t].files].map((f) => f.name)));
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const own = STORED.exec(entry.name);
        if (entry.isFile() && own && modelNames.has(own[1]!) && !keep.has(entry.name)) await rm(join(dir, entry.name), { force: true });
      }
      for (const f of files) {
        await this.fetchFile(f, dir, signal, progress);
        done += f.bytes;
      }
      return { ok: true };
    } catch (e) {
      if (signal.aborted) return { ok: false, paused: true };
      return { ok: false, message: downloadMessage(e) };
    }
  }

  /** Fetch one file into place, carrying on from its partial file, and check it before it takes its name. */
  private async fetchFile(
    f: DictationFile,
    dir: string,
    signal: AbortSignal,
    progress: (have: number, force?: boolean) => void
  ): Promise<void> {
    const final = join(dir, storedName(f));
    const part = final + PART;
    const finalSize = await sizeOf(final);
    if (finalSize === f.bytes) return;
    // A file at its real name but the wrong size was not written by this code: it is not trusted.
    if (finalSize !== null) await rm(final, { force: true });
    let have = (await sizeOf(part)) ?? 0;
    if (have > f.bytes) {
      await rm(part, { force: true });
      have = 0;
    }
    let hash = createHash('sha256');
    await hashFile(part, hash, have);
    progress(have, true);
    if (signal.aborted) throw new Stopped();
    if (have === f.bytes) return this.finish(f, part, final, hash, have);
    const res = await this.fetch(f.url, { headers: have > 0 ? { Range: `bytes=${have}-` } : {}, signal });
    if (res.status === 206 && have > 0) {
      // Only the rest of this very file: from the bytes kept to its last, of its exact size.
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range')?.trim() ?? '');
      if (!range || Number(range[1]) !== have || Number(range[2]) !== f.bytes - 1 || Number(range[3]) !== f.bytes) {
        await res.body?.cancel().catch(() => {});
        // The same request would be answered the same way: Retry starts this file again from nothing.
        await rm(part, { force: true });
        throw new DownloadProblem('The download server sent the model in a way that can’t be resumed. Try again.');
      }
    } else if (res.status === 200) {
      // The whole file (a server that ignores Range): what was kept is dropped, and the file starts again.
      if (have > 0) {
        have = 0;
        hash = createHash('sha256');
        progress(0, true);
      }
    } else {
      await res.body?.cancel().catch(() => {});
      throw new DownloadProblem(`The download server couldn’t send the model (error ${res.status}). Try again later.`);
    }
    if (!res.body) throw new DownloadProblem('The download server sent nothing. Try again later.');
    const handle = await open(part, have === 0 ? 'w' : 'a');
    const reader = res.body.getReader();
    try {
      for (;;) {
        if (signal.aborted) throw new Stopped();
        const { done, value } = await reader.read();
        if (done) break;
        if (have + value.byteLength > f.bytes) throw new DownloadProblem('The download server sent more than the model holds. Try again.');
        // A write can store less than it was given: what is counted and hashed is only ever what is on disk.
        for (let at = 0; at < value.byteLength;) {
          const { bytesWritten } = await handle.write(value, at, value.byteLength - at);
          if (!bytesWritten) throw new DownloadProblem('The model couldn’t be saved in the app’s data folder.');
          at += bytesWritten;
        }
        hash.update(value);
        have += value.byteLength;
        progress(have);
      }
    } finally {
      await handle.close();
      if (signal.aborted || have !== f.bytes) await reader.cancel().catch(() => {});
    }
    if (signal.aborted) throw new Stopped();
    // Cut short: what arrived is kept, and the next try carries on from it.
    if (have < f.bytes) throw new DownloadProblem('The download stopped before the model was complete. Try again to carry on.');
    progress(have, true);
    await this.finish(f, part, final, hash, have);
  }

  /** Check a complete partial file's digest, and give it its real name, or delete it when it is not the model. */
  private async finish(f: DictationFile, part: string, final: string, hash: Hash, have: number): Promise<void> {
    if (have !== f.bytes || (await sizeOf(part)) !== f.bytes || hash.digest('hex') !== f.sha256) {
      await rm(part, { force: true });
      throw new DownloadProblem('A downloaded model file didn’t match the one expected, so it was deleted. Try again.');
    }
    await rename(part, final);
    // Just checked: the first load needn't hash it again.
    const s = await stat(final);
    this.checked.set(final, `${s.size}:${s.mtimeMs}:${s.ino}`);
  }
}
