/**
 * Native binaries kept once per Mac (#3436). macOS checks a native binary the first time anything loads it, through
 * syspolicyd: about 240 ms for Rolldown's 18 MB binding on an M4 Max, one check at a time for the whole system, and
 * never finishing while syspolicyd is stuck (#3433). It remembers the check per file on disk (per inode): a hard link to
 * a binary it has checked loads without a new check, where a clone or a copy of it is checked again.
 *
 * So each `.node` file npm installs into a project's tools is kept in the app's store, once for its package, version and
 * content, and the project's node_modules holds a hard link to that one file: a second project from the same lock, a
 * reinstall, a repair and a read-only preview's private copy all load the binary macOS has already checked. The stored
 * file is the store's own copy (never the file npm wrote, which something may still have open) with no write permission
 * for anyone, so nothing writing through one project's path can change what every other project loads; npm, which
 * removes a package's files before it writes new ones, only drops that project's link.
 *
 * A project the store cannot link into (another volume) keeps its own copy, as before. Stored binaries no project links
 * to any more are left in place. Nothing here depends on Electron, so it is unit tested directly.
 */
import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants, promises as fs, type Stats } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';

/** The store's folder in the app's data folder: on macOS only, the one system that checks a binary on its first load. */
export function nativeStore(userData: string, platform: NodeJS.Platform = process.platform): string | null {
  return platform === 'darwin' ? join(userData, 'native-binaries') : null;
}

/**
 * Every native module npm wrote into `dir`'s node_modules, relative to `dir`, in the order of their paths, as the lock
 * lists packages (a scoped build tool's binding before the file watcher's). Only its own folders are looked in, never
 * one a link leads to: npm links a package of the author's own (`file:../addon`) to where it is, which is not the
 * tools'. A walk a level at a time, a few folders at once, which on a large node_modules takes a fifth of the time a
 * recursive listing does.
 */
export async function nativeModules(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (let level = ['node_modules']; level.length;) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 32)
      await Promise.all(
        level.slice(i, i + 32).map(async (rel) => {
          for (const e of await fs.readdir(join(dir, rel), { withFileTypes: true }).catch(() => [])) {
            const r = join(rel, e.name);
            if (e.isDirectory()) next.push(r);
            else if (e.name.endsWith('.node')) found.push(r);
          }
        })
      );
    level = next;
  }
  return found.sort();
}

/** What became of each native module, relative to the project: linked to a stored copy (`added` when it was stored now), or left as npm wrote it. */
export interface SharedNatives {
  linked: string[];
  added: string[];
  own: string[];
}

/**
 * Link each native module in `dir`'s node_modules to its copy in `store`, storing a copy of the ones the store does not
 * have yet. A module stays as npm wrote it when it cannot be shared: `dir` is on another volume than the store, it has no
 * package to name it by, the stored copy is not what its name says, a link cannot be made, or `mayWrite`, asked before
 * each is put in place, says no (the project taken over, or its setup called off). Never throws.
 */
export async function shareNatives(
  dir: string,
  store: string,
  mayWrite: () => Promise<boolean> = async () => true
): Promise<SharedNatives> {
  const shared: SharedNatives = { linked: [], added: [], own: [] };
  const files = await nativeModules(dir);
  if (!files.length) return shared;
  const tools = join(dir, 'node_modules');
  const usable = await (async () => {
    // Never through a link: the tools are the project's own folder, and the store is the app's.
    if (!(await realFolder(tools))) return false;
    await fs.mkdir(store, { recursive: true });
    if (!(await realFolder(store))) return false;
    // A hard link cannot cross volumes.
    return (await fs.stat(store)).dev === (await fs.stat(tools)).dev;
  })().catch(() => false);
  for (const rel of files)
    shared[usable ? await share(join(dir, rel), tools, store, mayWrite).catch((): Outcome => 'own') : 'own'].push(rel);
  return shared;
}

type Outcome = keyof SharedNatives;

async function share(file: string, tools: string, store: string, mayWrite: () => Promise<boolean>): Promise<Outcome> {
  if (!(await fs.lstat(file)).isFile()) return 'own';
  const pkg = await packageOf(file, tools);
  if (!pkg) return 'own';
  const { hash, stat } = await fingerprint(file);
  const entry = join(store, entryName(pkg, hash));
  const held = await fs.lstat(entry).catch(() => null);
  if (held && held.dev === stat.dev && held.ino === stat.ino) return 'linked';
  // Not a file of the store's own (a link, which macOS would follow): the project keeps its own.
  if (held && !held.isFile()) return 'own';
  const added = !held && (await storeCopy(file, entry, hash, stat.size));
  return (await linkFrom(entry, file, hash, stat, mayWrite)) ? (added ? 'added' : 'linked') : 'own';
}

/**
 * Put a copy of `file` (whose sha256 is `hash`) in the store as `entry`: a file of the store's own, so nothing that had
 * the project's file open can write to it, read-only, and only once its bytes are checked. Whether it was stored now;
 * one stored meanwhile by another install is kept.
 */
async function storeCopy(file: string, entry: string, hash: string, size: number): Promise<boolean> {
  await fs.mkdir(dirname(entry), { recursive: true });
  const next = join(dirname(entry), `.${hash}-${randomBytes(6).toString('hex')}`);
  try {
    await fs.copyFile(file, next, fsConstants.COPYFILE_EXCL);
    const copied = await fingerprint(next);
    if (copied.hash !== hash || copied.stat.size !== size) return false;
    await fs.chmod(next, readOnly(copied.stat.mode));
    await fs.link(next, entry);
    return true;
  } catch {
    return false;
  } finally {
    await fs.rm(next, { force: true }).catch(() => undefined);
  }
}

/**
 * Put a link to `entry` where `file` is, in one rename, once the very file linked is checked to be the binary its name
 * says and `file` is still the one that was read (`was`): the project has its own file or the stored one, never neither,
 * and never one that changed under it. `mayWrite` is asked before anything is written beside it.
 */
async function linkFrom(entry: string, file: string, hash: string, was: Stats, mayWrite: () => Promise<boolean>): Promise<boolean> {
  const next = join(dirname(file), `.${basename(file)}-${randomBytes(6).toString('hex')}`);
  try {
    const held = await fs.lstat(entry);
    if (!held.isFile() || !(await mayWrite())) return false;
    await fs.link(entry, next);
    const linked = await fingerprint(next);
    // The stored file itself, never what a link put in its place meanwhile leads to.
    if (linked.stat.ino !== held.ino || linked.hash !== hash || linked.stat.size !== was.size) return false;
    // Made writable since it was stored: nothing changed in it (its bytes are checked), and it is read-only again.
    if (linked.stat.mode & 0o222) await fs.chmod(next, readOnly(linked.stat.mode));
    // Looked at last, right before it is replaced.
    const now = await fs.lstat(file);
    if (now.ino !== was.ino || now.size !== was.size || now.mtimeMs !== was.mtimeMs) return false;
    await fs.rename(next, file);
    return true;
  } catch {
    return false;
  } finally {
    await fs.rm(next, { force: true }).catch(() => undefined);
  }
}

/** A file's mode with no write permission for anyone. */
const readOnly = (mode: number) => (mode & 0o555) | 0o444;

/** A file's sha256 and the stat of the file that was read, from one open of it. */
async function fingerprint(file: string): Promise<{ hash: string; stat: Stats }> {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk as Buffer);
    return { hash: hash.digest('hex'), stat };
  } finally {
    await handle.close();
  }
}

/**
 * The stored copy's file name: a digest of its package, version and content, which no two of them share however they
 * are spelled (two versions apart only in case, on a disk that ignores case) and which is never too long for one name.
 * The package and version go before it only for a person reading the folder.
 */
function entryName(pkg: { name: string; version: string }, hash: string): string {
  const label = `${pkg.name}@${pkg.version}`
    .replace('/', '+')
    .replace(/[^A-Za-z0-9._@+-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 100);
  return `${label}.${createHash('sha256')
    .update(JSON.stringify([pkg.name, pkg.version, hash]))
    .digest('hex')}.node`;
}

/** The package a native module belongs to: the nearest package.json above it that names one, within its node_modules. */
async function packageOf(file: string, tools: string): Promise<{ name: string; version: string } | null> {
  for (let dir = dirname(file); dir.startsWith(tools + sep) && basename(dir) !== 'node_modules'; dir = dirname(dir)) {
    const text = await fs.readFile(join(dir, 'package.json'), 'utf8').catch(() => null);
    if (text === null) continue;
    let pkg: { name?: unknown; version?: unknown };
    try {
      pkg = JSON.parse(text);
    } catch {
      return null;
    }
    // A folder's own settings (`{ "type": "module" }`) name no package: the one above does.
    if (pkg?.name === undefined) continue;
    const { name, version } = pkg;
    return typeof name === 'string' && typeof version === 'string' && name && version ? { name, version } : null;
  }
  return null;
}

/** Whether `p` is a folder itself, not a link to one. */
async function realFolder(p: string): Promise<boolean> {
  return (await fs.lstat(p).catch(() => null))?.isDirectory() ?? false;
}
