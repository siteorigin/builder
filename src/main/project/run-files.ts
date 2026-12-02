/**
 * The project files an AI run may write besides its documents (#1974): the site's own API endpoints under
 * src/routes/api/, and the declarations of the environment variables they read (src/env-names.json and src/env.js).
 * They are plain developer files the generator never writes, so they are not canonical documents: the session records
 * what a run did to each beside its documents, so its History step, a rollback and a crash recovery take them back with
 * the documents. Nothing is followed through a link. Nothing here depends on Electron, so it is unit tested directly.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isApiEndpointFile, MAX_ENDPOINT_BYTES } from '@shared/endpoints';
import { ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import { atomicWrite, ensureDir, removeDurable, removeEmptyDirs, sha, syncDir } from './fsutil';
import { lookPlain } from './endpoints';

/** Whether an AI run may write `path` besides its documents. */
export const isRunFile = (path: unknown): path is string => typeof path === 'string' && (isApiEndpointFile(path) || path === ENV_NAMES_FILE || path === ENV_DECLARATIONS_FILE);

/** The largest run file read or written: an endpoint's limit, which the declarations never come near. */
const MAX_RUN_FILE = MAX_ENDPOINT_BYTES;

/**
 * The code of a read refused for what is at the path (a link or folder, a file too large, bytes that are not UTF-8
 * text): someone else's file, which no run wrote, as opposed to one that could not be read just now.
 */
export const RUN_FILE_REFUSED = 'RUN_FILE_REFUSED';
const refused = (message: string) => Object.assign(new Error(message), { code: RUN_FILE_REFUSED });

/**
 * A run file's text in the project at `dir`, or null when nothing is there. Throws for anything but a plain file
 * reached through plain folders (a link, a folder), one too large, or one whose bytes are not UTF-8 text, which
 * reading as text would change (all with RUN_FILE_REFUSED).
 */
/** What is at `path`, looked at part by part without following a link: one leading out of the project is someone else's. */
function look(dir: string, path: string): ReturnType<typeof lookPlain> {
  try {
    return lookPlain(dir, path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code && (e as NodeJS.ErrnoException).code !== 'EPATH') throw e;
    throw refused(`${path} is not a plain file in the project, so it is left as it is.`);
  }
}

export async function readRunFile(dir: string, path: string): Promise<string | null> {
  const { abs, kind } = look(dir, path);
  if (kind === 'missing') return null;
  if (kind === 'other') throw refused(`${path} is not a plain file in the project (it is a folder, or reached through a link), so it is left as it is.`);
  const st = await fs.stat(abs);
  if (st.size > MAX_RUN_FILE) throw refused(`${path} is too large to change here.`);
  const bytes = await fs.readFile(abs);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw refused(`${path} is not UTF-8 text, so it is left as it is.`);
  return text;
}

/** The hash a run file's text is recorded by: null for none. */
export const runFileHash = (text: string | null): string | null => (text === null ? null : sha(text));

/**
 * Put `text` at `abs` only where nothing is: a file that turned up meanwhile is never replaced. `last` is asked just
 * before it appears.
 */
async function createOnly(abs: string, text: string, last: () => Promise<boolean>): Promise<boolean> {
  const dir = dirname(abs);
  await ensureDir(dir);
  const tmp = join(dir, `.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const handle = await fs.open(tmp, 'wx');
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!(await last())) return false;
    try {
      // Whole before it appears, and never over another.
      await fs.link(tmp, abs);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return false;
      // A volume without links: made in place, never over a file there by then.
      if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV' && code !== 'ENOSYS') throw e;
      if (!(await last())) return false;
      const handle = await fs.open(abs, 'wx').catch((err: NodeJS.ErrnoException) => (err.code === 'EEXIST' ? null : Promise.reject(err)));
      if (!handle) return false;
      try {
        await handle.writeFile(text);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    await syncDir(dir);
    return true;
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

/**
 * Remove the file at `abs` only while it holds the text whose hash is `expected` (#3062): moved aside first, in one
 * step, and checked there, so another editor's save landing after the last look is never what goes. A save made since
 * is what it moved: put back, unless a newer one has taken its place, and nothing is removed.
 */
async function removeChecked(abs: string, expected: string | null, allowed: () => boolean): Promise<boolean> {
  const aside = join(dirname(abs), `.${basename(abs)}.removing-${randomBytes(6).toString('hex')}`);
  try {
    await fs.rename(abs, aside);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
  const moved = await fs.readFile(aside, 'utf8').catch(() => null);
  if (moved !== null && runFileHash(moved) === expected && allowed()) {
    await removeDurable(aside);
    return true;
  }
  // Back where it was, never over a file saved there since: that one is newer, and stays.
  try {
    await fs.link(aside, abs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') {
      await fs.rename(aside, abs);
      return false;
    }
  }
  await removeDurable(aside);
  return false;
}

/**
 * Put `next` in run file `path` (null removes it), only while it still holds the text whose hash is `expected` (null:
 * nothing there) and `allowed` says yes, both asked just before it is replaced. Says false, writing nothing, when it
 * does not, or when what is there is someone else's (RUN_FILE_REFUSED); a file that cannot be read just now throws, so
 * the caller tries again later rather than taking it for an outside edit. A removed endpoint's folders go with it once
 * empty, up to src/routes/api.
 */
export async function putRunFile(dir: string, path: string, expected: string | null, next: string | null, allowed: () => boolean = () => true): Promise<boolean> {
  let at: ReturnType<typeof lookPlain>;
  try {
    at = look(dir, path);
  } catch (e) {
    if ((e as { code?: unknown }).code === RUN_FILE_REFUSED) return false;
    throw e;
  }
  const { abs, kind } = at;
  if (kind === 'other') return false;
  // Asked again after the read, the last moment before the file is replaced.
  const unchanged = async () => {
    if (!allowed()) return false;
    const now = await readRunFile(dir, path).catch((e: unknown) => ((e as { code?: unknown }).code === RUN_FILE_REFUSED ? undefined : Promise.reject(e)));
    return now !== undefined && runFileHash(now) === expected && allowed();
  };
  if (!(await unchanged())) return false;
  if (next === null) {
    if (!(await removeChecked(abs, expected, allowed))) return false;
    if (isApiEndpointFile(path)) await removeEmptyDirs(dirname(abs), join(dir, 'src', 'routes', 'api'));
    return true;
  }
  if (expected === null) return createOnly(abs, next, unchanged);
  return atomicWrite(abs, next, { beforeReplace: unchanged, retryCheck: unchanged });
}
