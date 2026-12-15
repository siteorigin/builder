/**
 * Reading and replacing a project's npm files: its settings, its package.json and its lock, the last two always
 * together.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite, readIfExists, safeJoin, stageWrites, syncStaged } from '../project/fsutil';
import type { PackageFiles } from '../runtime/manager';
import type { ConfigFiles } from './shared';

/** A file's text, or null when there is none; one that is there but can't be read throws. */
export const readStrict = (path: string): Promise<string | null> =>
  fs.readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));

/** A project's own npm settings, or null when it has none; settings that are there but can't be read throw. */
export const readNpmrc = (dir: string): Promise<string | null> => readStrict(join(dir, '.npmrc'));

/**
 * Put a project's new package files in place together (#1480): both written out in full and flushed first, then the
 * lock and the manifest renamed over the old ones. `ready` is asked right before the first rename, and may refuse
 * (nothing is replaced); package.json must still be as it was right before the second, or the old lock goes back, so
 * the pair never disagree and an edit made meanwhile outside the app is never written over. Says whether they landed.
 */
export async function writePackageFiles(
  dir: string,
  files: PackageFiles,
  before: ConfigFiles,
  ready: () => Promise<boolean>
): Promise<boolean> {
  // Through safeJoin: a package file that is a link out of the project is refused, never written through (atomicWrite).
  const lockPath = safeJoin(dir, 'package-lock.json');
  const pkgPath = safeJoin(dir, 'package.json');
  const [lock, pkg] = await stageWrites(
    [
      { path: lockPath, data: files['package-lock.json'] },
      { path: pkgPath, data: files['package.json'] }
    ],
    { within: dir }
  );
  try {
    if (!(await lock.replace(ready))) return false;
    let landed = false;
    let failure: unknown = null;
    try {
      landed = await pkg.replace(async () => (await readIfExists(pkgPath)) === before['package.json']);
    } catch (e) {
      failure = e;
    }
    if (landed) {
      // Both are in place, whatever flushing their folder says: the change has landed.
      await syncStaged([lock, pkg]).catch(() => undefined);
      return true;
    }
    try {
      // Only the lock this wrote goes back, checked right before it does: one written meanwhile by someone else is theirs.
      const ours = async () => (await readStrict(lockPath)) === files['package-lock.json'];
      if (before['package-lock.json'] !== null)
        await atomicWrite(lockPath, before['package-lock.json'], { beforeReplace: ours, within: dir });
      else if (await ours()) await fs.rm(lockPath, { force: true });
    } catch (e) {
      throw new Error(
        `package-lock.json no longer matches package.json, and the old one couldn’t be put back (${(e as Error).message}). Reinstall the website tools once package.json is as you want it.`
      );
    }
    if (failure) throw failure;
    return false;
  } finally {
    await Promise.all([lock.discard(), pkg.discard()]);
  }
}
