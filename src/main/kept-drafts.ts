/**
 * Text typed but not yet in its project (#3839), kept on this computer only: in the app's own data folder, never in the
 * project, its website, its exported site or its saved versions. The editor keeps each draft here every second or so
 * while it is typed, and drops it once it is committed or discarded, so a crash of the editor or its preview, or the
 * app being killed, loses at most the last moment of typing: the next opening of the project offers the rest back.
 *
 * One file per working copy of a project, named from its folder and its project ID together: two copies of a folder
 * (same ID, other folder) never see each other's drafts, nor does another project later made in the same folder. The
 * store knows nothing of what a draft is for (its `kind` and `data` are the editor's); it keeps each one whole, bounded,
 * newest version only, and never lets an older version or a late write bring back one already dropped.
 *
 * Written as temporary file and rename without a flush to the disk: what is written survives the app being killed or
 * crashing (it is with the system), and only a crash of the computer itself can lose the last moment of it, which keeps
 * typing from flushing the disk every second.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { KEPT_DRAFT_BYTES } from '@shared/api';
import { atomicWrite, RenameConflict } from './project/fsutil';

/** One draft as it is kept. */
export interface KeptDraftRecord {
  /** Names the draft for as long as it is kept: the same draft written again replaces it. */
  id: string;
  /** What it is for, as the editor names it (`canvas-text`). */
  kind: string;
  /** Its version: a write of an older or the same version than the one kept, or dropped, changes nothing. */
  seq: number;
  /** When it was kept (ms since the epoch). */
  at: number;
  /** The editor's own record of it. */
  data: unknown;
}

/** A working copy of a project, as the store names its file. */
export interface KeptProject {
  /** The project's folder, as it was opened. */
  dir: string;
  /** Its manifest's project ID. */
  projectId: string;
}

export interface KeptDraftLimits {
  /** How many drafts one project keeps: the oldest goes first. */
  drafts: number;
  /** The largest draft kept, its data as JSON in UTF-8 bytes. */
  bytes: number;
}

export const KEPT_DRAFT_LIMITS: KeptDraftLimits = { drafts: 32, bytes: KEPT_DRAFT_BYTES };

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const KIND = /^[a-z][a-z0-9-]{0,39}$/;

/** The name a project's drafts are kept under: no folder name reaches the file system. */
export const keptDraftsKey = (p: KeptProject) =>
  createHash('sha256').update(`kept-drafts\n${p.dir}\n${p.projectId}`).digest('hex').slice(0, 40);

/** A draft as the editor sends it, checked: null when it is not one the store keeps. */
export function readDraft(v: unknown, limits: KeptDraftLimits = KEPT_DRAFT_LIMITS): KeptDraftRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.id !== 'string' || !ID.test(r.id) || typeof r.kind !== 'string' || !KIND.test(r.kind)) return null;
  if (typeof r.seq !== 'number' || !Number.isSafeInteger(r.seq) || r.seq < 0) return null;
  const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : Date.now();
  let json: string | undefined;
  try {
    json = JSON.stringify(r.data);
  } catch {
    return null;
  }
  if (json === undefined || Buffer.byteLength(json, 'utf8') > limits.bytes) return null;
  return { id: r.id, kind: r.kind, seq: r.seq, at, data: JSON.parse(json) as unknown };
}

interface Kept {
  project: KeptProject;
  drafts: Map<string, KeptDraftRecord>;
  /** The newest version of each draft dropped, so a write of it still on its way never brings it back. */
  dropped: Map<string, number>;
  /**
   * Read from the file before the first change: once it has worked, again on the next call while it has not (#6495). A
   * file that could not be read is never written over, since that would lose the drafts in it.
   */
  loaded: Promise<void> | null;
  /** Versions a move is taking out of the file right now: a write does not read them back from it. */
  removing: Map<string, number>;
  /** The file has been read (or found missing): until then nothing is put and no write is made. */
  ready: boolean;
  /** The file is behind what is kept: a write is wanted. */
  dirty: boolean;
  /** The writes, one at a time and in order. */
  writes: Promise<void>;
  /** Writes asked for and not finished. */
  pending: number;
}

/**
 * Only the latest few drops are remembered: a write on its way arrives within moments of the drop it follows. While the
 * file is still to be read, every one is kept, since each may name a draft in it.
 */
function trimDropped(k: Kept) {
  if (!k.ready) return;
  while (k.dropped.size > 256) k.dropped.delete(k.dropped.keys().next().value!);
}

export class KeptDraftStore {
  private projects = new Map<string, Kept>();
  /** Puts and drops from the moment they are asked for until their write has finished: close and quit wait for them. */
  private ops = new Set<Promise<unknown>>();

  constructor(
    private root: string,
    private limits: KeptDraftLimits = KEPT_DRAFT_LIMITS
  ) {}

  private file(key: string) {
    return join(this.root, `${key}.json`);
  }

  private kept(project: KeptProject): Kept {
    const key = keptDraftsKey(project);
    let k = this.projects.get(key);
    if (!k) {
      k = {
        project: { dir: project.dir, projectId: project.projectId },
        drafts: new Map(),
        dropped: new Map(),
        loaded: null,
        ready: false,
        dirty: false,
        removing: new Map(),
        writes: Promise.resolve(),
        pending: 0
      };
      this.projects.set(key, k);
    }
    if (!k.loaded) {
      const into = k;
      // With drops made while the file could not be read, counted as under way, so that closing or quitting waits for
      // what it writes. Otherwise nothing waits on it but the puts and drops that are already counted.
      k.loaded = this.track(
        (async () => {
          // A moment's failure (a disk or a permission briefly withheld) is tried again at once.
          const found = (await this.read(key, project)) ?? (await this.read(key, project));
          if (!found) {
            // Nothing is known of what the file keeps: the next call reads it again, and nothing writes over it meanwhile.
            into.loaded = null;
            return;
          }
          into.ready = true;
          // Drafts dropped while the file could not be read stay dropped, in the file too.
          let gone = false;
          for (const d of found) {
            if ((into.dropped.get(d.id) ?? -1) >= d.seq) gone = true;
            else if (!into.drafts.has(d.id)) into.drafts.set(d.id, d);
          }
          if (gone) void this.write(into).catch(() => undefined);
        })(),
        k.dropped.size > 0
      );
    }
    return k;
  }

  /**
   * The drafts in the project's file; none when it has none (no file, or one that is not the store's: cut short,
   * another project's). Null when it could not be read, so what it keeps is not known.
   */
  private async read(key: string, project: KeptProject): Promise<KeptDraftRecord[] | null> {
    let text: string;
    try {
      // A file larger than every draft a project keeps is not one of the store's.
      if ((await fs.stat(this.file(key))).size > this.limits.drafts * this.limits.bytes + 64 * 1024) return [];
      text = await fs.readFile(this.file(key), 'utf8');
    } catch (e) {
      return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? [] : null;
    }
    try {
      const v = JSON.parse(text) as { dir?: unknown; projectId?: unknown; drafts?: unknown };
      if (v.dir !== project.dir || v.projectId !== project.projectId || !Array.isArray(v.drafts)) return [];
      return v.drafts.map((d) => readDraft(d, this.limits)).filter((d): d is KeptDraftRecord => !!d);
    } catch {
      return [];
    }
  }

  /** The oldest go first, beyond what one project keeps: counted as dropped, so the file never brings them back. */
  private trim(k: Kept) {
    for (const old of [...k.drafts.values()].sort((a, b) => a.at - b.at).slice(0, Math.max(0, k.drafts.size - this.limits.drafts))) {
      k.drafts.delete(old.id);
      const was = k.dropped.get(old.id) ?? -1;
      k.dropped.delete(old.id);
      k.dropped.set(old.id, Math.max(was, old.seq));
    }
  }

  /** The project's file as it is now (which file, its size and times), or none; throws when that cannot be known. */
  private async stamp(key: string): Promise<string> {
    try {
      const st = await fs.stat(this.file(key), { bigint: true });
      return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return 'none';
      throw e;
    }
  }

  /**
   * Write the project's drafts as they are once the writes before have finished; none left removes its file. The file is
   * read again first and what it keeps that is not known here (it was missing or empty when first read and has come back
   * since, #6551) is kept too, unless dropped: a file that cannot be read is not written over, and one that changes
   * between being read and being replaced is read again.
   */
  private write(k: Kept): Promise<void> {
    k.dirty = true;
    k.pending++;
    const key = keptDraftsKey(k.project);
    const done = () => void k.pending--;
    k.writes = k.writes.then(async () => {
      // A later change's write, queued behind this one, writes the same: only the first of them does.
      if (!k.dirty) return;
      k.dirty = false;
      try {
        for (let tries = 1; ; tries++) {
          // What the file is as it is read: it must still be so just before it is replaced, or it is read again.
          const stamp = await this.stamp(key);
          const found = await this.read(key, k.project);
          if (!found) throw new Error('The kept drafts file could not be read.');
          let added = false;
          for (const d of found) {
            if ((k.dropped.get(d.id) ?? -1) >= d.seq || (k.removing.get(d.id) ?? -1) >= d.seq || (k.drafts.get(d.id)?.seq ?? -1) >= d.seq)
              continue;
            k.drafts.set(d.id, d);
            added = true;
          }
          if (added) this.trim(k);
          const drafts = [...k.drafts.values()];
          const onDisk = new Map(found.map((d) => [d.id, d.seq]));
          const unchanged = async () => (await this.stamp(key)) === stamp;
          const json = JSON.stringify({ dir: k.project.dir, projectId: k.project.projectId, drafts });
          // The file already keeps every version that would be written, and nothing else (a drop of a draft it never had).
          const same = onDisk.size === found.length && onDisk.size === drafts.length && drafts.every((d) => onDisk.get(d.id) === d.seq);
          // A rename held back for a moment (Windows) that meets a change gives up, and the file is read again too.
          const conflict = (e: unknown) => (e instanceof RenameConflict ? false : Promise.reject(e));
          if (
            same || !drafts.length
              ? (await unchanged()) && (same || (await fs.rm(this.file(key), { force: true }), true))
              : await atomicWrite(this.file(key), json, { durable: false, mode: 0o600, beforeReplace: unchanged }).catch(conflict)
          )
            break;
          if (tries >= 3) throw new Error('The kept drafts file kept changing while it was written.');
        }
        // Only once the file has none of the drafts dropped (and no later drop waits) are the oldest drops forgotten.
        if (!k.dirty) trimDropped(k);
      } catch (e) {
        // Tried again with the next change.
        k.dirty = true;
        throw e;
      }
    });
    k.writes.then(done, done);
    const ran = k.writes;
    // The next write follows this one whether or not it failed.
    k.writes = ran.catch(() => undefined);
    return ran;
  }

  /** The project's drafts, oldest first. */
  async list(project: KeptProject): Promise<KeptDraftRecord[]> {
    const k = this.kept(project);
    await k.loaded;
    if (!k.ready) return [];
    return [...k.drafts.values()].sort((a, b) => a.at - b.at);
  }

  /** Counted from the moment it is asked for (before its project's file is read) until it has finished. */
  private track<T>(op: Promise<T>, counted = true): Promise<T> {
    if (!counted) return op;
    this.ops.add(op);
    const done = () => void this.ops.delete(op);
    op.then(done, done);
    return op;
  }

  /** Keep a draft, replacing an older version of it. Resolves to whether this version is kept and written. */
  put(project: KeptProject, draft: unknown): Promise<boolean> {
    return this.track(this.putNow(project, draft));
  }

  private async putNow(project: KeptProject, draft: unknown): Promise<boolean> {
    const d = readDraft(draft, this.limits);
    if (!d) return false;
    const k = this.kept(project);
    await k.loaded;
    // Kept only once the file's own drafts are known, so that writing it keeps them too.
    if (!k.ready) return false;
    if ((k.drafts.get(d.id)?.seq ?? -1) >= d.seq || (k.dropped.get(d.id) ?? -1) >= d.seq) return false;
    k.drafts.delete(d.id);
    k.drafts.set(d.id, d);
    this.trim(k);
    try {
      await this.write(k);
    } catch {
      return false;
    }
    return k.drafts.get(d.id) === d;
  }

  /**
   * Drop a draft, up to version `upTo` (every version when not given): a newer version kept since (the same draft
   * typed again) stays. Resolves once the file no longer has it.
   */
  drop(project: KeptProject, id: string, upTo?: number): Promise<void> {
    return this.track(this.dropNow(project, id, upTo));
  }

  private async dropNow(project: KeptProject, id: string, upTo?: number): Promise<void> {
    if (typeof id !== 'string' || !ID.test(id)) return;
    const k = this.kept(project);
    await k.loaded;
    const limit = typeof upTo === 'number' && Number.isSafeInteger(upTo) ? upTo : Number.MAX_SAFE_INTEGER;
    const was = k.dropped.get(id) ?? -1;
    k.dropped.delete(id);
    k.dropped.set(id, Math.max(was, limit));
    // The file is read again before any change: the drop is applied to what it finds then.
    if (!k.ready) return;
    const d = k.drafts.get(id);
    if (d && d.seq > limit) return;
    // One not known here is written too: the file can have it (it came back since it was read, #6551), or a write that
    // failed before, taking a draft dropped meanwhile out of the file, is tried again.
    k.drafts.delete(id);
    await this.write(k).catch(() => undefined);
  }

  /**
   * The project's drafts kept in its folder `from`, moved with it to `to` (#6531): its own folder, moved or renamed and
   * found again. Only `ids` when given (a move undone). A draft `to` has a version of, or dropped, stays as it is in each
   * folder, so neither a move nor its undoing ever loses one; a drop counts up to its own version, as for a put. Resolves
   * to the IDs moved, and whether one newer than `to` has was left `behind` in `from`. Rejects, with every draft where it
   * was, when it could not be done: a file that could not be read or written, or more drafts together than one project
   * keeps (none is ever pushed out by a move).
   */
  move(from: KeptProject, to: KeptProject, ids?: readonly string[]): Promise<{ moved: string[]; behind: boolean }> {
    return this.track(this.moveNow(from, to, ids));
  }

  private async moveNow(from: KeptProject, to: KeptProject, ids?: readonly string[]): Promise<{ moved: string[]; behind: boolean }> {
    if (from.projectId !== to.projectId || keptDraftsKey(from) === keptDraftsKey(to)) return { moved: [], behind: false };
    const a = this.kept(from);
    const b = this.kept(to);
    await Promise.all([a.loaded, b.loaded]);
    if (!a.ready || !b.ready) throw new Error('The kept drafts could not be read.');
    const named = [...a.drafts.values()].filter((d) => (!ids || ids.includes(d.id)) && (b.dropped.get(d.id) ?? -1) < d.seq);
    const moving = named.filter((d) => !b.drafts.has(d.id));
    const behind = named.some((d) => b.drafts.has(d.id) && b.drafts.get(d.id)!.seq < d.seq);
    if (!moving.length) return { moved: [], behind };
    if (b.drafts.size + moving.length > this.limits.drafts) throw new Error('Too many drafts to keep together.');
    for (const d of moving) b.drafts.set(d.id, d);
    // Out of `to` again, but for a version kept there meanwhile.
    const unmove = () => moving.forEach((d) => b.drafts.get(d.id) === d && b.drafts.delete(d.id));
    try {
      await this.write(b);
    } catch (e) {
      unmove();
      throw e;
    }
    // Only what was moved leaves: a version kept in `from` meanwhile stays there.
    const left = moving.filter((d) => a.drafts.get(d.id) === d);
    for (const d of left) {
      a.drafts.delete(d.id);
      a.removing.set(d.id, d.seq);
    }
    try {
      await this.write(a);
      for (const d of left) if (a.removing.get(d.id) === d.seq) a.removing.delete(d.id);
    } catch (e) {
      for (const d of left) if (a.removing.get(d.id) === d.seq) a.removing.delete(d.id);
      // Still in `from`'s file: kept there alone, so no copy outlives the draft discarded in either folder.
      for (const d of left) if (!a.drafts.has(d.id)) a.drafts.set(d.id, d);
      unmove();
      // The file of `to` has them: taking them out must not read them back from it.
      for (const d of moving) if (!b.drafts.has(d.id)) b.removing.set(d.id, d.seq);
      await this.write(b).catch(() => undefined);
      for (const d of moving) if (b.removing.get(d.id) === d.seq) b.removing.delete(d.id);
      throw e;
    }
    return { moved: moving.map((d) => d.id), behind };
  }

  /** Resolves once every put and drop asked for so far has finished (closing a project, quitting). */
  async settled(): Promise<void> {
    while (this.ops.size) await Promise.allSettled([...this.ops]);
    await Promise.allSettled([...this.projects.values()].map((k) => k.writes));
  }

  /** Whether a put, a drop or a write is still to finish. */
  get busy(): boolean {
    return this.ops.size > 0 || [...this.projects.values()].some((k) => k.pending > 0);
  }
}
