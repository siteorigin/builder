/**
 * The main process's side of reading an archive's pictures when the author clicks Import (#4283): a ZIP file, a
 * Duplicator backup (its ZIP file or DupArchive) or an All-in-One WP Migration backup is opened, its password checked,
 * and each picture decompressed and decrypted in the import reader's own process (worker.ts), never here, so a large
 * backup can't hold the editor up. Like the review's read it is pulled a picture at a time: the reader writes the one
 * picture asked for into a private folder made for the import, which is read back here and removed before the next is
 * asked for, so no more than one picture is ever held at once. The reader is ended when the import closes the
 * pictures, when a request is not answered within `requestMs`, and when the project no longer wants it (`stop()`).
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { readRegularBytes } from '../regular-file';
import type { PictureBytes, PictureReader } from './pictures';
import type { PictureOrigin } from './source';

/** Where pictures are that the import reader opens: an archive's, never a folder's, which is read where it is. */
export type ArchiveOrigin = Extract<PictureOrigin, { kind: 'zip' | 'wpress' }>;

/** Whether `origin`'s pictures are in an archive, read in the import reader. */
export const isArchiveOrigin = (origin: PictureOrigin): origin is ArchiveOrigin => origin.kind === 'zip' || origin.kind === 'wpress';

/** What the main process asks the import reader for while an import reads an archive's pictures. */
export type PictureRequest =
  /** Open the archive `origin` records, with `password` when it is protected, writing what is read into `staging`. */
  | { id: number; open: { origin: ArchiveOrigin; password?: string; staging: string } }
  /** Write the picture at `path` into `staging` as file `n`, only when it is the one the review found (`stamp`). */
  | { id: number; read: { path: string; stamp?: string; maxBytes: number; n: number } };

/** The import reader's answers to a PictureRequest. */
export type PictureReply =
  /** The archive is open, or the picture is written: its name as the archive spells it. */
  { id: number; ok: true; name?: string } | { id: number; ok: false; error: string };

/**
 * How long one request may take: opening an archive (its password checked) or reading one picture of at most
 * MAX_PICTURE_BYTES takes seconds. A reader still saying it is alive is not enough, since one waiting on a disk that
 * stopped answering is alive too: a request not answered by then is taken as stuck, and its reader is ended.
 */
export const PICTURE_REQUEST_MS = 120_000;

/** The import reader's process as the picture client uses it: Electron's UtilityProcess, or a stand-in in tests. */
export interface PictureHandle {
  postMessage(message: PictureRequest): void;
  on(event: 'message', listener: (message: PictureReply) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  on(event: 'error' | 'spawn', listener: () => void): unknown;
  kill(): boolean;
}

export interface ArchivePictures {
  /**
   * The pictures of the archive `origin` records, opened in an import reader of their own: with `password` when it is
   * protected, the one its review was read with, each picture read back through a private folder made inside `root`
   * (the folder reviews are kept in, whose leftovers a later run sweeps). Rejects as opening it here would (the archive
   * changed after the review, the password is wrong, it is damaged), with a reason the author can read.
   */
  open(origin: ArchiveOrigin, password: string | undefined, root: string): Promise<PictureReader>;
  /** End every archive's reader; whatever each was asked rejects, and each opened reader reads nothing more. */
  stop(): void;
}

const isName = (name: unknown): name is string => typeof name === 'string' && name !== '' && name.length <= 1024 && !/[/\\\0]/.test(name);

/** How long a reader that was ended is waited for to exit before its folder is removed anyway. */
const EXIT_WAIT_MS = 2_000;

/**
 * Remove the picture read back at `file`, true once it is gone (or never was): tried again for a while, since a file
 * another program has open a moment (a virus scanner on Windows) can't be removed until it lets go.
 */
async function removeStaged(file: string): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.unlink(file);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return true;
      if (attempt >= 5) return false;
    }
    await new Promise((done) => setTimeout(done, 100 * (attempt + 1)));
  }
}

export function createArchivePictures(spawn: () => PictureHandle, opts: { requestMs?: number } = {}): ArchivePictures {
  const requestMs = opts.requestMs ?? PICTURE_REQUEST_MS;
  const live = new Set<() => void>();
  return {
    async open(origin, password, root) {
      let ended: Error | null = null;
      let finished: Promise<void> = Promise.resolve();
      let w: PictureHandle | undefined;
      let staging: string | undefined;
      let exited: Promise<void> = Promise.resolve();
      /** The request being answered: one at a time, in order. */
      let pending: { id: number; settle: (reply: Extract<PictureReply, { ok: boolean }> | Error) => void } | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      /** Rejects once it is ended, so nothing waits on its folder past that. */
      let halt!: (why: Error) => void;
      const halted = new Promise<never>((_, reject) => (halt = reject));
      halted.catch(() => undefined);
      /** End it for `why`: its reader ended, waited for, and its folder removed once it is gone (`finished`). */
      const end = (why: Error): Promise<void> => {
        if (ended) return finished;
        ended = why;
        halt(why);
        live.delete(stop);
        clearTimeout(timer);
        if (w) {
          const reader = w;
          try {
            // A process that has not started yet cannot be ended; end it as soon as it starts.
            if (!reader.kill()) reader.on('spawn', () => reader.kill());
          } catch {
            // Already gone.
          }
        }
        const p = pending;
        pending = null;
        p?.settle(why);
        const dir = staging;
        let waited: ReturnType<typeof setTimeout> | undefined;
        finished = Promise.race([exited, new Promise<void>((done) => (waited = setTimeout(done, EXIT_WAIT_MS)))]).then(() => {
          clearTimeout(waited);
          // A file the reader had open a moment ago may still be held while it ends (Windows refuses to remove one).
          if (dir) return fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
        });
        return finished;
      };
      const stop = () => void end(new Error('the import was stopped.'));
      // Stopped from here on, the folder still being made included: nothing is started for an import no one wants.
      live.add(stop);
      try {
        // A folder of its own, which only this user can read, for the one picture being read back at a time; where an
        // earlier run's left by a crash is swept (review-store.ts).
        await fs.mkdir(root, { recursive: true, mode: 0o700 });
        const made = await fs.mkdtemp(join(root, 'pictures-'));
        if (ended) {
          await fs.rm(made, { recursive: true, force: true }).catch(() => undefined);
          throw ended;
        }
        staging = made;
        w = spawn();
      } catch (e) {
        if (ended) throw ended;
        const why = new Error(`${origin.place} could not be opened: its reader did not start.`);
        await end(why);
        throw why;
      }
      const reader = w;
      exited = new Promise<void>((done) => reader.on('exit', () => done()));
      let ids = 0;
      let files = 0;
      reader.on('message', (m) => {
        if (!m || !pending || m.id !== pending.id) return;
        clearTimeout(timer);
        const p = pending;
        pending = null;
        p.settle(m.ok === true || m.ok === false ? m : new Error(`${origin.place} could not be read.`));
      });
      reader.on('exit', () => void end(new Error(`${origin.place} stopped being read: it may be damaged.`)));
      reader.on('error', () => void end(new Error(`${origin.place} stopped being read.`)));
      /** Ask the reader `body` and wait for its answer: an answer that is a refusal rejects with its reason. */
      const ask = (body: Record<string, unknown>) =>
        new Promise<Extract<PictureReply, { ok: true }>>((resolve, reject) => {
          if (ended) return reject(ended);
          const id = ++ids;
          pending = {
            id,
            settle: (r) => {
              if (r instanceof Error) reject(r);
              else if (r.ok) resolve(r);
              else reject(new Error(typeof r.error === 'string' && r.error ? r.error : `${origin.place} could not be read.`));
            }
          };
          timer = setTimeout(
            () => void end(new Error(`reading ${origin.place} took more than ${Math.round(requestMs / 1000)} seconds, so it was stopped.`)),
            requestMs
          );
          try {
            reader.postMessage({ id, ...body } as PictureRequest);
          } catch {
            void end(new Error(`${origin.place} could not be read: its reader did not start.`));
          }
        });
      // One request at a time, in the order asked: the next waits for the last to settle, whichever way it did.
      let queue: Promise<unknown> = Promise.resolve();
      const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
        const next = queue.then(run, run);
        queue = next.catch(() => undefined);
        return next;
      };
      try {
        await inTurn(() => ask({ open: { origin, ...(password === undefined ? {} : { password }), staging: staging! } }));
      } catch (e) {
        await end(e as Error);
        throw e;
      }
      return {
        read: (path, stamp, maxBytes) =>
          inTurn(async (): Promise<PictureBytes> => {
            const n = ++files;
            const file = join(staging!, String(n));
            let got: PictureBytes;
            try {
              const { name } = await ask({ read: { path, ...(stamp === undefined ? {} : { stamp }), maxBytes, n } });
              if (!isName(name)) throw new Error(`${origin.place} could not be read.`);
              // Never more than was asked for, nor through a link put in its place; and not waited on once stopped.
              const bytes = await Promise.race([
                readRegularBytes(file, maxBytes).catch(() => {
                  throw new Error(`${origin.place} could not be read.`);
                }),
                halted
              ]);
              got = { bytes, name };
            } finally {
              // Whatever was written for it, a part of it included, goes before the next is asked for. One that can't
              // be removed (held by another program) ends the reading, so a second picture never lies beside it.
              const removed = await Promise.race([removeStaged(file), halted.catch(() => true)]);
              // Not waited on: its folder is removed once the reader is gone, however long that takes.
              if (!removed) void end(new Error(`${origin.place} could not be read: a picture read from it could not be removed.`));
            }
            // Stopped or closed while it was read back: nothing more of it is taken.
            if (ended) throw ended;
            return got;
          }),
        close: () => end(new Error('the pictures were closed.'))
      };
    },
    stop() {
      for (const stop of [...live]) stop();
    }
  };
}
