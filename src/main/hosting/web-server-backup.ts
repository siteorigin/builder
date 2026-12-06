/**
 * A local copy of the files a publish to the author's own web server is about to replace that Builder didn't put
 * there (#2659): an old site's pages and its `.htaccess`, taken before anything on the server changes. It goes in the
 * app's data folder (`userData/web-server-backups/`), outside every project, so no export, snapshot or publish
 * carries it, readable by the user's account alone. Each backup is a folder of its own, named for the server and the
 * time, holding the files at the paths they had in the server folder: uploaded back as it is, it restores them.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import type { WebServerBackup } from '@shared/hosting';

/** The folder in the app's data folder the backups go in. */
export const WEB_SERVER_BACKUPS_DIR = 'web-server-backups';

/** A path below the server folder as the upload names one: forward slashes, no empty, `.` or `..` part. */
const relOk = (p: string) =>
  p.length > 0 &&
  p.length <= 1024 &&
  !p.includes('\\') &&
  !p.includes('\0') &&
  p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');

/** Names Windows keeps for devices, whatever follows their first dot. */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?$/i;

/**
 * A server file's name as this disk can hold it. Anywhere but Windows, the name itself. Windows refuses `<>:"|?*` and
 * control characters, drops a trailing dot or space, keeps device names (`con`, `nul.txt`, `conin$`), and reads `a:b` as a
 * hidden stream of `a`: each such character is written as `%` and its code (and `%` itself, so the name reads back
 * as one), and a device name gets a `%` after its first part. A Linux server's `what?.html` then fails no publish.
 */
export function backupName(name: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return name;
  // eslint-disable-next-line no-control-regex
  let out = name.replace(/[%<>:"|?*\u0000-\u001F]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  out = out.replace(/[. ]+$/, (tail) => [...tail].map((c) => (c === '.' ? '%2E' : '%20')).join(''));
  if (DEVICE.test(out)) out = out.replace(/^([^.]*)/, '$1%');
  return out;
}

/** A name for the backup's folder: the server's host as letters, digits, dots and hyphens, and the time. */
function folderName(host: string, now: Date): string {
  const safe =
    host
      .toLowerCase()
      .replace(/[^a-z0-9.-]+/g, '-')
      .replace(/^[.-]+|[.-]+$/g, '')
      .slice(0, 80) || 'server';
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')
    .replace('T', '-');
  return `${safe}-${stamp}-${randomBytes(3).toString('hex')}`;
}

/**
 * Keep `files` (each by its path below the server folder) in a new folder under `root`: written into a hidden partial
 * folder first and renamed into place once every file is there, so a backup that is listed is whole. Folders are 0700
 * and files 0600. Throws when any file can't be written; nothing partial is left behind. With `into`, the files are
 * added to that backup instead, any it holds already left as they are.
 */
export async function writeWebServerBackup(
  root: string,
  host: string,
  files: readonly { path: string; bytes: Buffer }[],
  now = new Date(),
  into?: WebServerBackup,
  platform: NodeJS.Platform = process.platform
): Promise<WebServerBackup> {
  for (const f of files) if (!relOk(f.path)) throw new Error(`${f.path} is not a path a backup keeps`);
  // More files for a backup this publish already made (a reconnect found more to replace): added beside the others.
  if (into) {
    for (const f of files) await keep(into.path, f, platform);
    return { path: into.path, files: into.files + files.length };
  }
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const name = folderName(host, now);
  const partial = join(root, `.${name}.partial`);
  const done = join(root, name);
  await fs.mkdir(partial, { mode: 0o700 });
  try {
    for (const f of files) await keep(partial, f, platform);
    await fs.rename(partial, done);
  } catch (e) {
    await fs.rm(partial, { recursive: true, force: true }).catch(() => undefined);
    throw e;
  }
  return { path: done, files: files.length };
}

/**
 * Write `f` below `dir` at its path, never over a file already there: two server names this disk takes as one (a
 * Linux server's `.htaccess` and `.HTACCESS` on a Mac) keep both, the second with a number after its name. Each part
 * of the path is named as this disk can hold it (backupName).
 */
async function keep(dir: string, f: { path: string; bytes: Buffer }, platform: NodeJS.Platform): Promise<void> {
  const to = join(dir, ...f.path.split('/').map((part) => backupName(part, platform)));
  await fs.mkdir(dirname(to), { recursive: true, mode: 0o700 });
  for (let n = 1; n <= 100; n++) {
    try {
      await fs.writeFile(n === 1 ? to : `${to} (${n})`, f.bytes, { mode: 0o600, flag: 'wx' });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error(`${f.path} could not be kept beside the files of the same name`);
}
