/**
 * The temporary archives ZIP exports write beside their destination (#6373). A ZIP file is written in full under a
 * temporary name and renamed into place; an app that ends in between (a crash, a forced quit, a power cut) leaves that
 * archive there, a readable copy of the project as it was, drafts included. This computer records each one, in
 * userData, before the file is made, so what a run of the app left behind can be told from anything else: only a file
 * by the exact name recorded, that no export of this run is writing, is ever removed. One made by another computer or
 * another copy of the app sharing the folder is in no record here, and is left alone.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { atomicWrite } from './project/fsutil';
import { isMissing } from './project/stable-read';
import { namesList } from './site-folder-update';

const RECORD = 'zip-exports.json';
/** The name this module gives a temporary archive: the record is never trusted to name anything else. */
const TEMPORARY = /\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;

/** The archive about to be written couldn't be recorded, so it wasn't: one left behind could never be told from a file of the author's. */
export class ZipNotRecorded extends Error {
  constructor() {
    super(
      'SiteOrigin Studio couldn’t save the record it needs to clear an unfinished ZIP file, so nothing was exported. Check that this computer has free space, then export again.'
    );
  }
}

export class ZipLeftovers {
  /** The temporary archives exports of this run are writing now. */
  private readonly writing = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  /** `userData` is asked when needed: it may be set after this is made. */
  constructor(private readonly userData: () => string) {}

  /**
   * Run `write` with the temporary name the archive for `zipPath` is to be written under, recorded first. `write`
   * renames that file into place, or removes it. An archive that can't be recorded isn't written (ZipNotRecorded).
   */
  async during<T>(zipPath: string, write: (tmp: string) => Promise<T>): Promise<T> {
    const tmp = `${zipPath}.${randomUUID()}.tmp`;
    this.writing.add(tmp);
    try {
      await this.serial(async () => this.save([...(await this.read()), tmp])).catch(() => {
        throw new ZipNotRecorded();
      });
      return await write(tmp);
    } finally {
      this.writing.delete(tmp);
    }
  }

  /**
   * Remove the recorded archives no export is writing, and forget those that are gone: in `folder`, wherever they were
   * made (it may have been moved since), or each where it was made. Returns the ones still there because they couldn't
   * be removed, which stay recorded. It never fails what it follows, and holds up no export's record: a folder on a
   * drive that no longer answers is waited for outside the queue.
   */
  async clear(folder?: string): Promise<string[]> {
    const left: string[] = [];
    const gone = new Set<string>();
    const recorded = await this.serial(() => this.read()).catch(() => []);
    for (const tmp of recorded.filter((t) => !this.writing.has(t))) {
      const at = folder ? join(folder, basename(tmp)) : tmp;
      const is = await remove(at);
      if (is === 'left') left.push(at);
      // Missing, it is forgotten only by an export into the folder it was made in: elsewhere it may still be there, and
      // at launch an unmounted drive can look like an empty folder.
      else if (is === 'removed' || (is === 'gone' && folder && at === tmp)) gone.add(tmp);
    }
    // A record that can't be saved now names files already gone: the next look forgets them.
    if (gone.size) await this.serial(async () => this.save((await this.read()).filter((t) => !gone.has(t)))).catch(() => undefined);
    return left.sort();
  }

  private async read(): Promise<string[]> {
    let text: string;
    try {
      text = await fs.readFile(join(this.userData(), RECORD), 'utf8');
    } catch (e) {
      if (isMissing(e)) return [];
      throw e;
    }
    try {
      const raw: unknown = JSON.parse(text);
      return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string' && isAbsolute(p) && TEMPORARY.test(p)) : [];
    } catch {
      return [];
    }
  }

  private async save(paths: string[]): Promise<void> {
    await atomicWrite(join(this.userData(), RECORD), `${JSON.stringify(paths, null, 2)}\n`, { mode: 0o600 });
  }

  /** Changes to the record one at a time, so two exports never lose each other's. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** Remove the temporary archive at `path`: `away` when its folder can't be looked in now, `left` when it can't be removed. */
async function remove(path: string): Promise<'removed' | 'gone' | 'away' | 'left'> {
  try {
    // Never what something else put under the name.
    if (!(await fs.lstat(path)).isFile()) return 'gone';
  } catch (e) {
    const folder = isMissing(e) ? await fs.stat(dirname(path)).catch(() => null) : null;
    return folder?.isDirectory() ? 'gone' : 'away';
  }
  return fs.rm(path, { force: true }).then(
    () => 'removed',
    () => 'left'
  );
}

/** The export note naming the copies interrupted exports left that couldn't be removed (ZipLeftovers.clear). */
export function zipLeftoversNote(paths: string[]): string {
  const one = paths.length === 1;
  return `An earlier ZIP export stopped part way and left ${one ? 'a temporary copy' : 'temporary copies'} beside the ZIP file that SiteOrigin Studio couldn’t remove, which may hold earlier drafts: ${namesList(paths.map((p) => basename(p)))}. Delete ${one ? 'it' : 'them'} before handing over or syncing the folder.`;
}
