// Where a project's files written by hand can be (#2649), found as a snapshot's listing finds them (listSnapshotFiles),
// without looking anywhere else: the publish status asks on every focus and every change on disk.
import { promises as fs, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { foldName, snapshotPlace } from './snapshot-inventory';

/** The top-level folders whose files can be written by hand: the site's source and its public files. */
const OWN = new Set(['src', 'static']);

/**
 * The files a snapshot takes (listSnapshotFiles) among the top-level files of the project at `root` named in `top`
 * and everything in its src/ and static/ folders, by project path: those `wanted` takes, and how many were looked at
 * (`seen`). The folders are read, and each entry is the kind its folder says it is: no file is looked at apart. A
 * folder is skipped as the snapshot's walk skips it: another repository's (a `.git` of its own, or a bare repository's
 * shape), one a snapshot holds nothing of (private, a cache), and those `prune` names. A link is no file of it, and a
 * name that is not valid text is left out. Throws when a folder can't be read, as when it is gone since it was listed.
 */
export async function projectFilesIn(
  root: string,
  top: ReadonlySet<string>,
  wanted: (path: string) => boolean,
  prune: (dir: string) => boolean = () => false
): Promise<{ paths: string[]; seen: number }> {
  const paths: string[] = [];
  let seen = 0;
  const file = (rel: string) => {
    seen++;
    if (wanted(rel)) paths.push(rel);
  };
  const walk = async (rel: string, abs: string) => {
    let entries: Dirent<Buffer>[];
    try {
      entries = await fs.readdir(abs, { withFileTypes: true, encoding: 'buffer' });
    } catch (e) {
      // Gone since its folder was read: no part of the project as it is now.
      if ((await fs.lstat(abs).catch(() => null)) === null) return;
      throw e;
    }
    const list = named(entries);
    // A folder with a `.git` of its own (a submodule, a nested checkout) is another repository's work.
    if (list.some((e) => foldName(e.name) === '.git')) return;
    // Nor a bare repository's folder: its objects hold whatever it ever held. Its folders are looked up as the disk
    // finds them (`Objects` on a disk that ignores case), as the snapshot's walk does.
    const dir = async (name: string) => (await fs.lstat(join(abs, name)).catch(() => null))?.isDirectory();
    if (list.some((e) => e.name === 'HEAD') && (await dir('objects')) && (await dir('refs')) && (await bareHead(abs))) return;
    for (const { entry, name, valid } of list) {
      if (!valid) continue;
      const r = `${rel}/${name}`;
      // A folder a snapshot looks in (snapshot-inventory's folderKept): one where a file could be taken, which inside
      // src/ and static/ is one no part of whose path leaves everything under it out.
      if (entry.isDirectory()) {
        if (snapshotPlace(`${r}/a`).kind === 'tree' && !prune(r)) await walk(r, join(abs, name));
      } else if (entry.isFile() && snapshotPlace(r).kind === 'tree') file(r);
    }
  };
  for (const { entry, name, valid } of named(await fs.readdir(root, { withFileTypes: true, encoding: 'buffer' }))) {
    if (!valid) continue;
    if (entry.isFile() && top.has(name) && snapshotPlace(name).kind === 'tree') file(name);
    else if (entry.isDirectory() && OWN.has(name)) await walk(name, join(root, name));
  }
  return { paths, seen };
}

/** A folder's entries with their names as text, and whether a name is valid text (else it can't be looked up by it). */
function named(entries: Dirent<Buffer>[]): Array<{ entry: Dirent<Buffer>; name: string; valid: boolean }> {
  return entries.map((entry) => {
    const name = entry.name.toString('utf8');
    return { entry, name, valid: Buffer.from(name, 'utf8').equals(entry.name) };
  });
}

/** Whether the HEAD in `abs` reads as a repository's: a branch it is on, or a commit. */
async function bareHead(abs: string): Promise<boolean> {
  return /^(ref: refs\/|[0-9a-f]{40})/.test(await fs.readFile(join(abs, 'HEAD'), 'utf8').catch(() => ''));
}
