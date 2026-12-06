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
import { atomicWrite } from './project/fsutil';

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
  /** Read from the file: once, before the first change. */
  loaded: Promise<void> | null;
  /** The file is behind what is kept: a write is wanted. */
  dirty: boolean;
  /** The writes, one at a time and in order. */
  writes: Promise<void>;
  /** Writes asked for and not finished. */
  pending: number;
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
        dirty: false,
        writes: Promise.resolve(),
        pending: 0
      };
      this.projects.set(key, k);
    }
    if (!k.loaded) {
      const into = k;
      k.loaded = this.read(key, project).then((found) => {
        // Changes made while the file was read are newer than it.
        for (const d of found) if (!into.drafts.has(d.id) && (into.dropped.get(d.id) ?? -1) < d.seq) into.drafts.set(d.id, d);
      });
    }
    return k;
  }

  /** The drafts in the project's file; a file that is not one of the store's (cut short, another project's) is none. */
  private async read(key: string, project: KeptProject): Promise<KeptDraftRecord[]> {
    let text: string;
    try {
      // A file larger than every draft a project keeps is not one of the store's.
      if ((await fs.stat(this.file(key))).size > this.limits.drafts * this.limits.bytes + 64 * 1024) return [];
      text = await fs.readFile(this.file(key), 'utf8');
    } catch {
      return [];
    }
    try {
      const v = JSON.parse(text) as { dir?: unknown; projectId?: unknown; drafts?: unknown };
      if (v.dir !== project.dir || v.projectId !== project.projectId || !Array.isArray(v.drafts)) return [];
      return v.drafts.map((d) => readDraft(d, this.limits)).filter((d): d is KeptDraftRecord => !!d);
    } catch {
      return [];
    }
  }

  /** Write the project's drafts as they are once the writes before have finished; none left removes its file. */
  private write(k: Kept): Promise<void> {
    k.dirty = true;
    k.pending++;
    const key = keptDraftsKey(k.project);
    const done = () => void k.pending--;
    k.writes = k.writes.then(async () => {
      // A later change's write, queued behind this one, writes the same: only the first of them does.
      if (!k.dirty) return;
      k.dirty = false;
      const drafts = [...k.drafts.values()];
      try {
        if (!drafts.length) await fs.rm(this.file(key), { force: true });
        else
          await atomicWrite(this.file(key), JSON.stringify({ dir: k.project.dir, projectId: k.project.projectId, drafts }), {
            durable: false,
            mode: 0o600
          });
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
    return [...k.drafts.values()].sort((a, b) => a.at - b.at);
  }

  /** Counted from the moment it is asked for (before its project's file is read) until it has finished. */
  private track<T>(op: Promise<T>): Promise<T> {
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
    if ((k.drafts.get(d.id)?.seq ?? -1) >= d.seq || (k.dropped.get(d.id) ?? -1) >= d.seq) return false;
    k.drafts.delete(d.id);
    k.drafts.set(d.id, d);
    // The oldest go first, beyond what one project keeps.
    for (const old of [...k.drafts.values()].sort((a, b) => a.at - b.at).slice(0, Math.max(0, k.drafts.size - this.limits.drafts)))
      k.drafts.delete(old.id);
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
    // Only the latest few are remembered: a write on its way arrives within moments of the drop it follows.
    if (k.dropped.size > 256) k.dropped.delete(k.dropped.keys().next().value!);
    const d = k.drafts.get(id);
    if (!d || d.seq > limit) return;
    k.drafts.delete(id);
    await this.write(k).catch(() => undefined);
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
