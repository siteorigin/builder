/**
 * The project files an AI run may write besides its documents (#1974): the site's own API endpoints under
 * src/routes/api/, and the declarations of the environment variables they read (src/env-names.json and src/env.js).
 * They are plain developer files the generator never writes, so they are not canonical documents: the session records
 * what a run did to each beside its documents, so its History step, a rollback and a crash recovery take them back with
 * the documents. Nothing is followed through a link. Nothing here depends on Electron, so it is unit tested directly.
 */
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { isApiEndpointFile, MAX_ENDPOINT_BYTES } from '@shared/endpoints';
import { ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import { atomicWrite, removeEmptyDirs, sha } from './fsutil';
import { lookPlain } from './endpoints';

/** Whether an AI run may write `path` besides its documents. */
export const isRunFile = (path: unknown): path is string => typeof path === 'string' && (isApiEndpointFile(path) || path === ENV_NAMES_FILE || path === ENV_DECLARATIONS_FILE);

/** The largest run file read or written: an endpoint's limit, which the declarations never come near. */
const MAX_RUN_FILE = MAX_ENDPOINT_BYTES;

/**
 * A run file's text in the project at `dir`, or null when nothing is there. Throws for anything but a plain file
 * reached through plain folders (a link, a folder), or one too large.
 */
export async function readRunFile(dir: string, path: string): Promise<string | null> {
  const { abs, kind } = lookPlain(dir, path);
  if (kind === 'missing') return null;
  if (kind === 'other') throw new Error(`${path} is not a plain file in the project (it is a folder, or reached through a link), so it is left as it is.`);
  const st = await fs.stat(abs);
  if (st.size > MAX_RUN_FILE) throw new Error(`${path} is too large to change here.`);
  return fs.readFile(abs, 'utf8');
}

/** The hash a run file's text is recorded by: null for none. */
export const runFileHash = (text: string | null): string | null => (text === null ? null : sha(text));

/**
 * Put `next` in run file `path` (null removes it), only while it still holds the text whose hash is `expected` (null:
 * nothing there), checked just before it is replaced. Says false, writing nothing, when it does not. A removed
 * endpoint's folders go with it once empty, up to src/routes/api.
 */
export async function putRunFile(dir: string, path: string, expected: string | null, next: string | null): Promise<boolean> {
  const { abs, kind } = lookPlain(dir, path);
  if (kind === 'other') return false;
  const unchanged = async () => {
    try {
      return runFileHash(await readRunFile(dir, path)) === expected;
    } catch {
      return false;
    }
  };
  if (!(await unchanged())) return false;
  if (next === null) {
    await fs.rm(abs, { force: true });
    if (isApiEndpointFile(path)) await removeEmptyDirs(dirname(abs), join(dir, 'src', 'routes', 'api'));
    return true;
  }
  return atomicWrite(abs, next, { beforeReplace: unchanged, retryCheck: unchanged });
}
