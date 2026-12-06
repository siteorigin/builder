/**
 * Copies of text typed but not saved yet (#3838; see shared/draft-copies), on this computer only: in the app's own data
 * folder, never in a project, its website or its exported site. One file per project, named from a hash of its folder
 * (as the file system resolves it) and its project ID, so a copy is offered only to the project it was typed in, and
 * never to another project made later in the same folder. The file is readable by this user account alone, written
 * whole and durably, and removed once nothing is left in it.
 *
 * The editor reads the project's copies once as it opens it, and is given a writer token then: each write after that
 * replaces the whole set with what the editor holds now, in order, and a write with an older token (an editor that has
 * since stopped and been loaded again) or an older number is dropped, so a late one never brings back a copy that was
 * saved or discarded. Writes queued for one file go as one, the newest.
 */
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { DRAFT_COPY_LIMITS, readDraftCopies, type DraftCopy } from '@shared/draft-copies';
import { atomicWrite, removeDurable } from './project/fsutil';

/** The project an opening names, when it is the local project open now and can be written. */
export interface DraftCopyProject {
  dir: string;
  projectId: string;
}

export interface DraftCopiesOptions {
  /** The folder the files go in (the app's data folder's `editor-drafts`). */
  root: () => string;
  /** The project `opening` names, when it is still the one open and writable; null otherwise. */
  project: (opening: unknown) => DraftCopyProject | null;
}

/** What the editor reads as it opens a project: the copies kept for it, and the token its writes carry. */
export interface DraftCopiesRead {
  token: string;
  copies: DraftCopy[];
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** The file a project's copies are kept in: no folder name or project ID reaches the file system. */
export async function draftCopyFile(root: string, project: DraftCopyProject): Promise<string> {
  const dir = await fs.realpath(project.dir).catch(() => project.dir);
  return join(root, `${sha(`editor-drafts\n${dir}\n${project.projectId}`).slice(0, 40)}.json`);
}

/** The file's copies, or none: one that is not there, too large, or not as written reads as nothing kept. */
async function readCopies(file: string, projectId: string): Promise<DraftCopy[]> {
  try {
    const st = await fs.stat(file);
    if (!st.isFile() || st.size > DRAFT_COPY_LIMITS.bytes * 2) return [];
    const v = JSON.parse(await fs.readFile(file, 'utf8')) as { projectId?: unknown; copies?: unknown };
    return v && v.projectId === projectId ? (readDraftCopies(v.copies) ?? []) : [];
  } catch {
    return [];
  }
}

export function createDraftCopies(opts: DraftCopiesOptions) {
  /** The writer the editor was given last: its token, the opening and file it writes, and the last write it made. */
  let writer: { token: string; opening: string; projectId: string; file: string; seq: number } | null = null;
  /** Per file: the newest set waiting to be written, and the write under way. */
  const queues = new Map<string, { next: DraftCopy[] | null; running: Promise<void> | null }>();

  const writeNow = async (file: string, projectId: string, copies: DraftCopy[]) => {
    if (!copies.length) return removeDurable(file);
    await fs.mkdir(opts.root(), { recursive: true, mode: 0o700 });
    await atomicWrite(file, JSON.stringify({ projectId, copies }), { mode: 0o600, durable: true, named: true });
  };

  /** Queue `copies` as the file's whole content; resolves once that set, or a newer one, is on disk. */
  const enqueue = (file: string, projectId: string, copies: DraftCopy[]): Promise<void> => {
    let q = queues.get(file);
    if (!q) queues.set(file, (q = { next: null, running: null }));
    q.next = copies;
    const queue = q;
    queue.running ??= (async () => {
      try {
        while (queue.next) {
          const next = queue.next;
          queue.next = null;
          // A write that fails leaves the file as it was; the next set the editor sends tries again.
          await writeNow(file, projectId, next).catch(() => undefined);
        }
      } finally {
        queue.running = null;
        if (queues.get(file) === queue && !queue.next) queues.delete(file);
      }
    })();
    return queue.running;
  };

  /** Resolves once nothing is waiting to be written to `file`. */
  const settled = async (file: string) => {
    for (let q = queues.get(file); q?.running; q = queues.get(file)) await q.running;
  };

  /** Temporary files a write that never finished left beside `file`. */
  const sweep = async (file: string) => {
    const name = basename(file);
    const left = await fs.readdir(opts.root()).catch(() => [] as string[]);
    await Promise.all(left.filter((f) => f.startsWith(`.${name}.`) && f.endsWith('.tmp')).map((f) => fs.rm(join(opts.root(), f), { force: true })));
  };

  return {
    /** The copies kept for the project `opening` names, and a token for the writes that follow; null when it is not the
     *  local project open now. Any earlier token stops counting. */
    async list(opening: unknown): Promise<DraftCopiesRead | null> {
      const project = opts.project(opening);
      if (!project || typeof opening !== 'string') return null;
      const file = await draftCopyFile(opts.root(), project);
      await settled(file);
      // The project may have closed while its file was found.
      if (opts.project(opening)?.projectId !== project.projectId) return null;
      await sweep(file);
      const copies = await readCopies(file, project.projectId);
      const token = randomUUID();
      writer = { token, opening, projectId: project.projectId, file, seq: 0 };
      return { token, copies };
    },

    /** Replace the project's copies with `copies`. Refused (false) for another opening, a token not the newest, a number
     *  not above the last write's, or a set that is not well formed. */
    keep(opening: unknown, token: unknown, seq: unknown, copies: unknown): Promise<boolean> {
      const w = writer;
      if (!w || token !== w.token || opening !== w.opening || typeof seq !== 'number' || !Number.isInteger(seq) || seq <= w.seq) return Promise.resolve(false);
      if (opts.project(opening)?.projectId !== w.projectId) return Promise.resolve(false);
      const read = readDraftCopies(copies);
      if (!read) return Promise.resolve(false);
      w.seq = seq;
      return enqueue(w.file, w.projectId, read).then(() => true);
    },

    /** Resolves once every write queued so far is on disk (tests, and quitting). */
    async flush(): Promise<void> {
      await Promise.all([...queues.keys()].map(settled));
    }
  };
}
