import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';

/**
 * What a project's folder holds that the app can make again, kept out of a cloud drive's reach (macOS).
 *
 * Projects live in Documents by default, which iCloud syncs on many Macs ("Desktop & Documents Folders"), as it can
 * Dropbox, OneDrive or Google Drive. Synced, `node_modules` is thousands of files uploaded for nothing, and once the
 * drive frees space it leaves them in the cloud only: every file the preview then loads waits on a download of its
 * own, and its start stalls at "creating the server" with nothing said. So the tools are checked for files left in
 * the cloud only (set up again when they have any), and marked never to be synced, which keeps them on this Mac. So is
 * every other folder the app generates (keepGeneratedLocal): the project's own sources are what a drive is there for.
 */
export interface CloudFiles {
  /** Whether any file under `dir` is in the cloud only (`SF_DATALESS`): reading it would download it first. */
  cloudOnly(dir: string): Promise<boolean>;
  /** Mark each of `dirs` never to be synced, and so never left in the cloud only: whether they all are now. */
  keepLocal(...dirs: string[]): Promise<boolean>;
}

/** The extended attribute macOS's file provider (iCloud Drive and the drives built on it) leaves unsynced. */
export const SYNC_IGNORE_ATTRIBUTE = 'com.apple.fileprovider.ignore#P';

/** Long enough for find to walk a large `node_modules` (about 70ms for 14,000 files); a stalled one says nothing. */
const LIMIT_MS = 5000;

const run = (cmd: string, args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    execFile(cmd, args, { timeout: LIMIT_MS, encoding: 'utf8' }, (error, stdout) => resolve({ ok: !error, out: String(stdout ?? '') }));
  });

const darwin: CloudFiles = {
  // find reads each file's flags without opening it, so it downloads nothing; it stops at the first one found.
  cloudOnly: async (dir) => (await run('/usr/bin/find', [dir, '-flags', '+dataless', '-print', '-quit'])).out.trim() !== '',
  // -s: a link is marked itself, never what it points at.
  keepLocal: async (...dirs) => (await run('/usr/bin/xattr', ['-w', '-s', SYNC_IGNORE_ATTRIBUTE, '1', ...dirs])).ok
};

const elsewhere: CloudFiles = { cloudOnly: async () => false, keepLocal: async () => false };

let current: CloudFiles = process.platform === 'darwin' ? darwin : elsewhere;

export const cloudFiles = (): CloudFiles => current;

/**
 * The folders of a project the app generates and can make again. Of `.wrangler` only what a build writes: the rest holds
 * the local data of the project's Cloudflare bindings.
 */
export const GENERATED_FOLDERS = ['node_modules', '.svelte-kit', '.siteorigin/cache', 'build', '.vercel/output', '.netlify/v1', '.wrangler/deploy'];

/** Whether `path`, under `dir`, is there as a folder with no link on the way to it. */
async function realFolder(dir: string, path: string): Promise<boolean> {
  let at = dir;
  for (const part of path.split('/')) {
    at = join(at, part);
    if (!(await fs.lstat(at).catch(() => null))?.isDirectory()) return false;
  }
  return true;
}

/**
 * The generated folders `dir` has now, marked never to be synced. Marked every time they are found: a build, or a tool
 * run outside the app, may have made one afresh. A mark covers whatever is written into its folder later. Never throws.
 * Nothing here is synchronous: looking inside a folder a drive left in the cloud only can wait on the network.
 */
export async function keepGeneratedLocal(dir: string): Promise<void> {
  const there = await Promise.all(GENERATED_FOLDERS.map((path) => realFolder(dir, path)));
  const found = GENERATED_FOLDERS.filter((_, i) => there[i]).map((path) => join(dir, path));
  if (found.length) await current.keepLocal(...found).catch(() => false);
}

/** Tests: stand in for the platform's checks; null puts them back. */
export function setCloudFiles(files: CloudFiles | null): void {
  current = files ?? (process.platform === 'darwin' ? darwin : elsewhere);
}

/** The macOS checks themselves, whatever the platform the tests run on stands in with. */
export const darwinCloudFiles = darwin;
