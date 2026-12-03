/**
 * Installing a theme from a file: a `.sopack` is a ZIP of one release folder (`<id>/pack.json`, its files, and
 * `pack.sig` when SiteOrigin signed it). The archive is untrusted: it is unpacked into a staging folder inside the
 * themes folder, loaded exactly as the app loads an installed theme (loader.ts, signing.ts), and only then put in
 * place, replacing an older release of the same theme in one rename. Removing a theme takes its folder away.
 */
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { BUNDLED_PACK_IDS, PACK_ID_RE, PACK_MANIFEST, comparePackVersions } from '@catalogue/pack';
import { extractEntries, readZipEntries, ZipError } from '../unzip';
import { loadPackDir, Refused } from './loader';

/** The file extension of a theme release. */
export const PACK_FILE_EXTENSION = '.sopack';

export type InstallResult = { ok: true; id: string; name: string; version: string; signed: boolean; replaced: string | null } | { ok: false; message: string };

/**
 * Install the release in `file` into `userDir` (the person's themes folder). `reviewed`: the code the app's own packs
 * ship, which an unsigned release may reuse unchanged. `installedVersion`: the version of the theme already there, if
 * any; an older release than it is refused (pass `allowDowngrade` to install it anyway).
 */
export async function installPackFile(file: string, userDir: string, reviewed: ReadonlySet<string>, installedVersion?: (id: string) => string | undefined, allowDowngrade = false): Promise<InstallResult> {
  let entries;
  try {
    entries = await readZipEntries(file);
  } catch (e) {
    return { ok: false, message: e instanceof ZipError ? `That file is not a theme: ${e.message}` : `That file could not be read: ${(e as Error).message}` };
  }
  // One folder at the top, named after the theme, holding its manifest.
  const tops = new Set(entries.map((e) => e.path.split('/')[0]).filter((t) => t && t !== '__MACOSX'));
  const [top] = tops;
  if (tops.size !== 1 || !PACK_ID_RE.test(top) || !entries.some((e) => e.path === `${top}/${PACK_MANIFEST}`))
    return { ok: false, message: `That file is not a theme release: a ${PACK_FILE_EXTENSION} file holds one folder, named after its theme, with ${PACK_MANIFEST} in it.` };
  if ((BUNDLED_PACK_IDS as readonly string[]).includes(top)) return { ok: false, message: `The theme "${top}" ships with SiteOrigin Builder, so it cannot be installed from a file.` };
  await fs.mkdir(userDir, { recursive: true });
  const staging = join(userDir, `.staging-${randomBytes(6).toString('hex')}`);
  const staged = join(staging, top);
  try {
    await fs.mkdir(staged, { recursive: true });
    await extractEntries(file, entries, `${top}/`, staged);
    let loaded;
    try {
      loaded = await loadPackDir(staged, { dir: userDir, source: 'user' }, reviewed);
    } catch (e) {
      return { ok: false, message: e instanceof Refused ? `The theme was not installed: ${e.message}` : `The theme could not be read: ${(e as Error).message}` };
    }
    const { pack } = loaded;
    const before = installedVersion?.(pack.id);
    if (before && !allowDowngrade && comparePackVersions(pack.version, before) < 0) return { ok: false, message: `${pack.name} ${before} is installed, which is newer than this file's ${pack.version}.` };
    const dest = join(userDir, pack.id);
    const old = join(userDir, `.old-${randomBytes(6).toString('hex')}`);
    const had = await fs.lstat(dest).then(() => true).catch(() => false);
    if (had) await fs.rename(dest, old);
    try {
      await fs.rename(staged, dest);
    } catch (e) {
      if (had) await fs.rename(old, dest).catch(() => undefined);
      throw e;
    }
    if (had) await fs.rm(old, { recursive: true, force: true });
    return { ok: true, id: pack.id, name: pack.name, version: pack.version, signed: !!pack.signed, replaced: before ?? (had ? '' : null) };
  } catch (e) {
    return { ok: false, message: `The theme could not be installed: ${(e as Error).message}` };
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Remove an installed theme's folder from `userDir`. Themes that ship with the app are not there to remove. */
export async function removeInstalledPack(id: string, userDir: string): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!PACK_ID_RE.test(id) || (BUNDLED_PACK_IDS as readonly string[]).includes(id)) return { ok: false, message: 'That theme ships with SiteOrigin Builder, so it cannot be removed.' };
  const dir = join(userDir, id);
  const st = await fs.lstat(dir).catch(() => null);
  if (!st?.isDirectory()) return { ok: false, message: 'That theme is not installed.' };
  const gone = join(userDir, `.old-${randomBytes(6).toString('hex')}`);
  await fs.rename(dir, gone);
  await fs.rm(gone, { recursive: true, force: true });
  return { ok: true };
}
