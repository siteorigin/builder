/**
 * What an install or removal of a theme leaves while it runs (install-file.ts), and putting it right at startup when
 * the app stopped in the middle of one. Apart from the installer, so loading the themes at startup (installed.ts)
 * reads no archive code and none of the export and engine modules behind it.
 *
 * It is also where the earlier releases of installed themes are kept for the projects that adopted them (#5350): a
 * release replaced by a newer one is moved to `.releases/<id>/<digest>/<id>` inside the themes folder, a dot-name a scan
 * of the folder never reads as a theme of its own (loader.ts scanPacks reads the kept ones from it by name).
 */
import { promises as fs } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readRegularBytes } from '../regular-file';

/** Where an installed release is moved while another takes its place: found again at startup if the app stopped. */
export const asideName = (id: string) => `.old-${id}-${randomBytes(6).toString('hex')}`;

/** The folder, inside the themes folder, that holds the earlier releases kept for projects (#5350). */
export const KEPT_RELEASES = '.releases';

/** A theme's ID, as the folders of its kept releases are named. */
const KEPT_ID = /^[a-z][a-z0-9-]{0,39}$/;
/** A release's digest: the SHA-256 of its `pack.json`, as its kept folder is named. */
export const DIGEST_RE = /^[0-9a-f]{64}$/;

/** The folder a kept release of `id` with this digest is in: named for its ID, as every release folder is. */
export const keptReleaseDir = (userDir: string, id: string, digest: string) => join(userDir, KEPT_RELEASES, id, digest, id);

/** The most a `pack.json` may be (loader.ts LIMITS.manifestBytes), read whole only to name its digest. */
const MANIFEST_BYTES = 16 * 1024 * 1024;

/** The digest of the release in `dir` (the SHA-256 of its `pack.json`), or null when it has none that can be read. */
export async function releaseDigest(dir: string): Promise<string | null> {
  const bytes = await readRegularBytes(join(dir, 'pack.json'), MANIFEST_BYTES).catch(() => null);
  return bytes ? createHash('sha256').update(bytes).digest('hex') : null;
}

/** Whether something is at `path`, a link included. */
const there = (path: string) =>
  fs.lstat(path).then(
    () => true,
    () => false
  );

/** Whether `path` is a folder itself, never a link to one. */
const isFolder = (path: string) =>
  fs.lstat(path).then(
    (st) => st.isDirectory(),
    () => false
  );

/**
 * Whether the kept store's folders down to `id`'s are folders of the themes folder's own, never links that would take a
 * move or a deletion somewhere else: each one there must be a folder, and one not there yet is made.
 */
async function storeFolders(userDir: string, id: string, make: boolean): Promise<boolean> {
  for (const dir of [join(userDir, KEPT_RELEASES), join(userDir, KEPT_RELEASES, id)]) {
    if (await isFolder(dir)) continue;
    if (!make || (await there(dir))) return false;
    await fs.mkdir(dir);
  }
  return true;
}

/**
 * Keep the release in `dir` (a release of `id` moved aside, or staged) as the release with `digest`, for the projects
 * that adopted it: moved into its folder. Whatever is in its folder already makes way for it, the same release kept
 * there before included: a copy with the same manifest may have damaged files, and the one in `dir` has just loaded (or
 * been verified). True once it is kept, false when it is no release that can be kept; an error (the store not a folder
 * of its own, or not written) leaves `dir` as it was.
 */
export async function keepRelease(userDir: string, id: string, dir: string, digest: string): Promise<boolean> {
  if (!KEPT_ID.test(id) || !DIGEST_RE.test(digest)) return false;
  if (!(await storeFolders(userDir, id, true))) throw new Error('The folder kept for earlier theme releases is not a folder.');
  const slot = join(userDir, KEPT_RELEASES, id, digest);
  const dest = keptReleaseDir(userDir, id, digest);
  if (await there(slot)) {
    const gone = join(userDir, `.gone-${randomBytes(6).toString('hex')}`);
    await fs.rename(slot, gone);
    await fs.rm(gone, { recursive: true, force: true });
  }
  await fs.mkdir(slot);
  await fs.rename(dir, dest);
  return true;
}

/**
 * The kept releases in the themes folder: each one's ID, digest and folder, as their folders name them. Whether the
 * release in a folder is the one its name says is the loader's to check.
 */
export async function keptReleaseFolders(userDir: string): Promise<{ id: string; digest: string; dir: string }[]> {
  const out: { id: string; digest: string; dir: string }[] = [];
  const root = join(userDir, KEPT_RELEASES);
  // Folders only, never links: a link would take collection's deletions outside the themes folder.
  const folders = async (dir: string) =>
    (await isFolder(dir))
      ? (await fs.readdir(dir, { withFileTypes: true }).catch(() => []))
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
          .sort()
      : [];
  for (const id of await folders(root)) {
    if (!KEPT_ID.test(id)) continue;
    for (const digest of await folders(join(root, id)))
      if (DIGEST_RE.test(digest)) out.push({ id, digest, dir: keptReleaseDir(userDir, id, digest) });
  }
  return out;
}

/** Move `path` out of the way, then delete it: a removal stopped in the middle never leaves half of it that reads as whole. */
async function away(userDir: string, path: string): Promise<void> {
  const gone = join(userDir, `.gone-${randomBytes(6).toString('hex')}`);
  await fs.rename(path, gone);
  await fs.rm(gone, { recursive: true, force: true });
}

/**
 * Delete the releases of `id` moved aside for the next load to keep (recoverInstalls), as removing the theme does
 * before its own folder goes: none is then put back in its place.
 */
export async function dropAsidesOf(userDir: string, id: string): Promise<void> {
  if (!KEPT_ID.test(id)) return;
  const aside = new RegExp(`^\\.old-${id}-[0-9a-f]{12}$`);
  for (const name of await fs.readdir(userDir).catch(() => [] as string[])) if (aside.test(name)) await away(userDir, join(userDir, name));
}

/** Let every release of `id` kept for projects go, as removing the theme does: never through a link in the store. */
export async function dropKeptReleasesOf(userDir: string, id: string): Promise<void> {
  if (!KEPT_ID.test(id)) return;
  // The theme's folder in the store is renamed as an entry (a link is moved, never followed), once the store is a folder.
  const kept = join(userDir, KEPT_RELEASES, id);
  if ((await isFolder(join(userDir, KEPT_RELEASES))) && (await there(kept))) await away(userDir, kept);
}

/** Where a kept release's digest folder records since when no project has needed it, beside the release's own folder. */
const UNNEEDED = 'unneeded-since';

/**
 * Since when the kept release of `id` with `digest` has been unneeded (kept-releases.ts): the time recorded first, or
 * `now`, recorded now, when none is. An error (the store not a folder of its own) rejects, and nothing goes on it.
 */
export async function unneededSince(userDir: string, id: string, digest: string, now: number): Promise<number> {
  if (!KEPT_ID.test(id) || !DIGEST_RE.test(digest)) throw new Error('That is no kept release.');
  const dir = join(userDir, KEPT_RELEASES, id, digest);
  if (!(await storeFolders(userDir, id, false)) || !(await isFolder(dir)))
    throw new Error('The folder kept for earlier theme releases is not a folder.');
  const file = join(dir, UNNEEDED);
  const recorded = Number((await readRegularBytes(file, 64).catch(() => null))?.toString('utf8'));
  if (Number.isSafeInteger(recorded) && recorded > 0 && recorded <= now) return recorded;
  // Anything else there (a damaged record, a link) goes first, and the record is made new, never written through a link.
  await fs.rm(file, { force: true });
  await fs.writeFile(file, String(now), { flag: 'wx' });
  return now;
}

/** A kept release needed again: the time it was first found unneeded goes, so its grace starts afresh next time. */
export async function clearUnneeded(userDir: string, id: string, digest: string): Promise<void> {
  if (!KEPT_ID.test(id) || !DIGEST_RE.test(digest) || !(await storeFolders(userDir, id, false))) return;
  await fs.rm(join(userDir, KEPT_RELEASES, id, digest, UNNEEDED), { force: true });
}

/**
 * Collect the kept releases (#5350): of the `folders` kept, those `unneeded` now go once they have been unneeded for
 * `graceMs`, and a withdrawn one at once; every other one is needed again, and its grace starts afresh the next time it
 * isn't. A release whose record can't be read or made stays. True when any went.
 */
export async function dropUnneededKept(
  userDir: string,
  c: {
    folders: readonly { id: string; digest: string }[];
    unneeded: readonly { id: string; digest: string }[];
    revoked: (digest: string) => boolean;
    now: number;
    graceMs: number;
  }
): Promise<boolean> {
  const pin = (r: { id: string; digest: string }) => `${r.id}\n${r.digest}`;
  const going = new Set(c.unneeded.map(pin));
  const warn = (e: unknown) => console.warn(`A kept theme release could not be collected: ${(e as Error).message}`);
  let dropped = false;
  for (const f of c.folders) {
    if (!going.has(pin(f))) {
      await clearUnneeded(userDir, f.id, f.digest).catch(warn);
      continue;
    }
    const since = c.revoked(f.digest) ? -Infinity : await unneededSince(userDir, f.id, f.digest, c.now).catch(() => c.now);
    if (c.now - since < c.graceMs) continue;
    await dropKeptRelease(userDir, f.id, f.digest).then(() => (dropped = true), warn);
  }
  return dropped;
}

/**
 * Let a kept release go (#5350): its digest's folder is moved out of the way first, so a removal the app stops in the
 * middle of never leaves half a release that reads as one, then deleted.
 */
export async function dropKeptRelease(userDir: string, id: string, digest: string): Promise<void> {
  if (!KEPT_ID.test(id) || !DIGEST_RE.test(digest)) return;
  const dir = join(userDir, KEPT_RELEASES, id, digest);
  if (!(await storeFolders(userDir, id, false)) || !(await there(dir))) return;
  const gone = join(userDir, `.gone-${randomBytes(6).toString('hex')}`);
  await fs.rename(dir, gone);
  await fs.rm(gone, { recursive: true, force: true });
  // A theme with no kept release left keeps no folder for them.
  await fs.rmdir(join(userDir, KEPT_RELEASES, id)).catch(() => undefined);
}

/**
 * Put right what an install or removal the app stopped in the middle of left: a release moved aside whose
 * replacement never arrived goes back, one whose replacement did is kept for the projects that adopted it (#5350), and
 * staging folders and removals are cleared. Run before loading.
 */
export async function recoverInstalls(userDir: string): Promise<void> {
  const names = await fs.readdir(userDir).catch(() => [] as string[]);
  for (const name of names) {
    const aside = /^\.old-([a-z][a-z0-9-]{0,39})-[0-9a-f]{12}$/.exec(name);
    const dir = join(userDir, name);
    if (aside && !names.includes(aside[1]) && !(await fs.lstat(join(userDir, aside[1])).catch(() => null)))
      await fs.rename(dir, join(userDir, aside[1])).catch(() => undefined);
    else if (aside) {
      // Replaced: kept as the release it is, for collection (app/themes.ts) to let go once no project needs it. One with no
      // manifest goes; one whose manifest can't be read now, or that couldn't be kept now (the store couldn't be
      // written), is tried again at the next load.
      const digest = await releaseDigest(dir);
      // No manifest is one that isn't there (or isn't a file), never one a read failed to reach this time.
      const manifest = digest
        ? null
        : await fs.lstat(join(dir, 'pack.json')).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? 'none' : 'unknown'));
      const noManifest = manifest === 'none' || (typeof manifest === 'object' && manifest !== null && !manifest.isFile());
      const kept = digest ? await keepRelease(userDir, aside[1], dir, digest).catch(() => null) : noManifest ? false : null;
      if (kept === false) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    } else if (name.startsWith('.staging-') || name.startsWith('.gone-'))
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
