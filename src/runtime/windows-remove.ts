import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type RemoveFs = Pick<typeof fs, 'lstatSync' | 'readdirSync' | 'unlinkSync' | 'rmSync' | 'rmdirSync'>;

/**
 * In Electron's Node on Windows, a synchronous recursive removal (`fs.rmSync`, `fs.rmdirSync`) goes through a directory
 * junction and deletes what it leads to, in any process of the app, even when the junction is the path removed. A
 * project's `node_modules` is junctions into the website tools every project shares (main/runtime/tools-view.ts), and
 * Vite, SvelteKit and a project's adapter remove folders this way in the preview and build process. Node's own build and
 * the asynchronous `fs.rm` remove the junction alone, so these removals are done here instead, one entry at a time, a
 * link as itself: the faulty one is never given a tree. What cannot be removed fails the removal, nothing followed.
 */
function remove(path: string, real: RemoveFs, options: fs.RmOptions): void {
  // `lstat` says which reparse points are links: Windows also marks a cloud drive's own files and folders as reparse
  // points, which are not links.
  const st = real.lstatSync(path);
  if (st.isSymbolicLink() || !st.isDirectory()) return retried(() => real.unlinkSync(path), options);
  for (const name of real.readdirSync(path)) {
    try {
      remove(join(path, name), real, options);
    } catch (e) {
      // Gone meanwhile is already removed.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  retried(() => real.rmdirSync(path), options);
}

/** What Node's own removal tries again for, as far as `maxRetries` allows: something else has the file just now. */
const BUSY = new Set(['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EPERM']);

function retried(step: () => void, { maxRetries = 0, retryDelay = 100 }: fs.RmOptions): void {
  for (let tried = 1; ; tried++) {
    try {
      return step();
    } catch (e) {
      if (tried > maxRetries || !BUSY.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, tried * retryDelay);
    }
  }
}

/**
 * The path as one absolute string: a trailing separator would have `lstat` follow a link. Empty stays empty, for the
 * real removal to refuse: resolved, it would be the working folder.
 */
function asPath(path: fs.PathLike): string {
  const text = path instanceof URL ? fileURLToPath(path) : typeof path === 'string' ? path : Buffer.from(path).toString();
  return text && resolve(text);
}

export function removeKeepingTargets(path: fs.PathLike, options: fs.RmOptions | undefined, real: RemoveFs): void {
  const at = options?.recursive ? asPath(path) : '';
  if (!options || !at) return real.rmSync(path, options);
  try {
    remove(at, real, options);
  } catch (e) {
    if (!options.force || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

export function removeFolderKeepingTargets(path: fs.PathLike, options: fs.RmDirOptions | undefined, real: RemoveFs): void {
  const asked = options as fs.RmOptions | undefined;
  const at = asked?.recursive ? asPath(path) : '';
  const st = at ? real.lstatSync(at, { throwIfNoEntry: false }) : undefined;
  // Only a folder, or a link to one, is this removal's to take: anything else fails as it did.
  if (!asked || !st || !(st.isDirectory() || st.isSymbolicLink())) return real.rmdirSync(path, options);
  remove(at, real, asked);
}

/** On Windows, have this process's synchronous removals leave what its links lead to. Once is enough. */
export function keepLinkTargetsOnRemove(platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'win32' || (fs.rmSync as { keepsTargets?: true }).keepsTargets) return;
  const real: RemoveFs = {
    lstatSync: fs.lstatSync.bind(fs) as typeof fs.lstatSync,
    readdirSync: fs.readdirSync.bind(fs) as typeof fs.readdirSync,
    unlinkSync: fs.unlinkSync.bind(fs),
    rmSync: fs.rmSync.bind(fs),
    rmdirSync: fs.rmdirSync.bind(fs)
  };
  const rm = (path: fs.PathLike, options?: fs.RmOptions) => removeKeepingTargets(path, options, real);
  fs.rmSync = Object.assign(rm, { keepsTargets: true as const });
  fs.rmdirSync = (path: fs.PathLike, options?: fs.RmDirOptions) => removeFolderKeepingTargets(path, options, real);
  // ESM's named imports of node:fs read the module object as it was: bring them up to date.
  syncBuiltinESMExports();
}
