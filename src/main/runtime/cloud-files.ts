import { execFile } from 'node:child_process';

/**
 * A project's website tools kept out of a cloud drive's reach (macOS).
 *
 * Projects live in Documents by default, which iCloud syncs on many Macs ("Desktop & Documents Folders"), as it can
 * Dropbox, OneDrive or Google Drive. Synced, `node_modules` is thousands of files uploaded for nothing, and once the
 * drive frees space it leaves them in the cloud only: every file the preview then loads waits on a download of its
 * own, and its start stalls at "creating the server" with nothing said. So the tools are checked for files left in
 * the cloud only (set up again when they have any), and marked never to be synced, which keeps them on this Mac.
 */
export interface CloudFiles {
  /** Whether any file under `dir` is in the cloud only (`SF_DATALESS`): reading it would download it first. */
  cloudOnly(dir: string): Promise<boolean>;
  /** Mark `dir` never to be synced, and so never left in the cloud only: whether it now is. */
  keepLocal(dir: string): Promise<boolean>;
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
  keepLocal: async (dir) => (await run('/usr/bin/xattr', ['-w', SYNC_IGNORE_ATTRIBUTE, '1', dir])).ok
};

const elsewhere: CloudFiles = { cloudOnly: async () => false, keepLocal: async () => false };

let current: CloudFiles = process.platform === 'darwin' ? darwin : elsewhere;

export const cloudFiles = (): CloudFiles => current;

/** Tests: stand in for the platform's checks; null puts them back. */
export function setCloudFiles(files: CloudFiles | null): void {
  current = files ?? (process.platform === 'darwin' ? darwin : elsewhere);
}

/** The macOS checks themselves, whatever the platform the tests run on stands in with. */
export const darwinCloudFiles = darwin;
