/**
 * Installing a theme release from the catalogue (#4987): the release a person chose, or a project pins, named by its
 * theme, version and manifest digest. Its record in the newest index the app verified (theme-catalogue.ts) says where
 * its `.sopack` is published and the size and SHA-256 it must have. The archive is downloaded into the themes folder,
 * held to that size as it arrives and checked against that hash once it has, then installed through the same staged
 * path as a file a person picks (install-file.ts), which must find the very release the record names, signed by
 * SiteOrigin. The catalogue is asked again just before the release goes in place, so an index accepted meanwhile that
 * withdrew it, or one that has expired, stops it. Whatever fails or is canceled leaves nothing behind.
 *
 * No Electron import: the caller passes the catalogue, the fetch, the folder and the guards, so a test drives it.
 */
import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { comparePackVersions, type ThemePack } from '@catalogue/pack';
import type { ThemeInstallFailure, ThemeInstallProgress, ThemeInstallRequest, ThemeInstallResult } from '@catalogue/theme-catalogue';
import type { SafeFetch } from '../safe-fetch';
import { installPackFile, PACK_FILE_EXTENSION, type InstallOptions } from './install-file';
import type { ThemeCatalogue } from './theme-catalogue';

/** How long one archive's download may take, its wait for a turn included. */
export const ARCHIVE_FETCH_TIMEOUT_MS = 10 * 60_000;
/** The least time between two reports of a download's progress. */
export const PROGRESS_INTERVAL_MS = 100;

export interface CatalogueInstallOptions {
  catalogue: Pick<ThemeCatalogue, 'ready' | 'release'>;
  fetch: SafeFetch;
  /** The person's themes folder. */
  userDir: string;
  /** The code of the first-party releases (installPackFile's `reviewed`). */
  reviewed: ReadonlySet<string>;
  /** The guards and context the file installer takes, as the caller sets them for every install. */
  install?: Pick<InstallOptions, 'committed' | 'reviewedWithout' | 'installedVersion' | 'inUse' | 'whileQuiet' | 'keepUnloaded'>;
  /** Cancels the install, up to the moment the release goes in place. */
  signal?: AbortSignal;
  /** Where the install has got to: the download's bytes, at most every PROGRESS_INTERVAL_MS, then the install. */
  onProgress?: (progress: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'>) => void;
  /** A clock in milliseconds, for spacing the progress reports. */
  now?: () => number;
  timeoutMs?: number;
  /**
   * The release of a theme loaded now that this install would only stand in for, if any (ThemeInstallRequest.ifMissing,
   * #4991, and `update`, #4997): given, one it names is kept, and none of the catalogue, the network or the themes folder
   * is touched.
   */
  loaded?: (id: string) => { id: string; name: string; version: string } | undefined;
}

/**
 * What an update a person asked for (ThemeInstallRequest.update, #4997) finds when its turn comes, from the themes
 * loaded then: `keep` when the release installed in the person's themes folder is at the version asked for or a newer
 * one (installed from a file meanwhile), so nothing is downloaded and none replaced: the same version under another
 * digest is another release, which a project may pin. `refuse`, with why, when none is installed there any longer
 * (removed while it waited), so none is installed in its place, or when the one there is not SiteOrigin's own
 * (`firstParty`): an unsigned release under the theme's ID is someone's own theme, which the catalogue's never replaces.
 * Null to go on with the update.
 */
export function updateTurn<P extends Pick<ThemePack, 'id' | 'version' | 'source' | 'firstParty'>>(
  packs: readonly P[],
  want: Pick<ThemeInstallRequest, 'theme' | 'version'>
): { refuse: string } | { keep: P } | null {
  const installed = packs.find((p) => p.id === want.theme && p.source === 'user');
  if (!installed) return { refuse: 'The theme was not updated: it is no longer installed.' };
  if (comparePackVersions(installed.version, want.version) >= 0) return { keep: installed };
  if (installed.firstParty !== true)
    return {
      refuse: 'The theme was not updated: the release installed isn’t SiteOrigin’s, so the theme catalog’s release doesn’t replace it.'
    };
  return null;
}

const CANCELED = { ok: false as const, canceled: true as const, message: 'Canceled.' };
const fail = (reason: ThemeInstallFailure, message: string) => ({ ok: false as const, reason, message });

/** Write every byte of `chunk` at the handle's position. */
async function writeAll(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  for (let at = 0; at < chunk.byteLength;) at += (await handle.write(chunk, at, chunk.byteLength - at)).bytesWritten;
}

/** Download the release `want` names from the catalogue and install it. */
export async function installCatalogueRelease(
  want: Pick<ThemeInstallRequest, 'theme' | 'version' | 'digest'>,
  opts: CatalogueInstallOptions
): Promise<ThemeInstallResult> {
  const { catalogue, userDir, reviewed, install = {}, signal, onProgress } = opts;
  const now = opts.now ?? (() => performance.now());
  if (signal?.aborted) return CANCELED;
  const there = opts.loaded?.(want.theme);
  if (there) return { ok: true, id: there.id, name: there.name, version: there.version, replaced: null, already: true };
  await catalogue.ready();
  if (signal?.aborted) return CANCELED;
  const found = catalogue.release(want);
  if (!found.ok) return fail(found.code, found.reason);
  const { archive } = found.release;
  // In the themes folder under a staging name, so a launch after the app stopped part way clears it (recoverInstalls).
  const file = join(userDir, `.staging-${randomBytes(6).toString('hex')}${PACK_FILE_EXTENSION}`);
  let handle: FileHandle | null = null;
  /** The write under way: a canceled fetch can end before its last piece has reached the disk. */
  let writing: Promise<void> = Promise.resolve();
  try {
    await fs.mkdir(userDir, { recursive: true });
    handle = await fs.open(file, 'wx');
    const out = handle;
    const hash = createHash('sha256');
    let received = 0;
    let reported = -Infinity;
    /** The bytes the last report said had arrived. */
    let told = 0;
    const tell = () => {
      told = received;
      onProgress?.({ phase: 'downloading', received, total: archive.size });
    };
    tell();
    const r = await opts.fetch(archive.url, {
      // More than the record says is refused as it arrives, before it is all on disk.
      maxBytes: archive.size,
      timeoutMs: opts.timeoutMs ?? ARCHIVE_FETCH_TIMEOUT_MS,
      signal,
      httpsOnly: true,
      accept: 'application/zip, application/octet-stream',
      sink: async (chunk) => {
        received += chunk.byteLength;
        hash.update(chunk);
        const write = writeAll(out, chunk);
        writing = write.catch(() => undefined);
        await write;
        const at = now();
        if (at - reported >= PROGRESS_INTERVAL_MS) {
          reported = at;
          tell();
        }
      }
    });
    await writing;
    if (!r.ok) {
      if (r.code === 'cancelled' || signal?.aborted) return CANCELED;
      if (r.code === 'too-large')
        return fail('too-large', 'The theme was not installed: its download is larger than the theme catalog says it is.');
      return fail('download', `The theme could not be downloaded. ${r.message}`);
    }
    // The last of it, which the spacing of the reports may have held back.
    if (told !== received) tell();
    if (received !== archive.size)
      return fail('size', 'The theme was not installed: its download is not the size the theme catalog says it is.');
    if (hash.digest('hex') !== archive.sha256)
      return fail('hash', 'The theme was not installed: its download is not the file the theme catalog names.');
    await out.close();
    handle = null;
    if (signal?.aborted) return CANCELED;
    onProgress?.({ phase: 'installing', received, total: archive.size });
    const done = await installPackFile(file, userDir, reviewed, {
      ...install,
      expected: { id: want.theme, version: want.version, digest: want.digest },
      requireSigned: true,
      origin: 'catalog',
      signal,
      // The newest index verified by now, at this moment: still offered, not withdrawn, not expired.
      recheck: () => {
        const again = catalogue.release(want);
        return again.ok ? null : { reason: again.code, message: again.reason };
      }
    });
    if (done.ok) return { ok: true, id: done.id, name: done.name, version: done.version, replaced: done.replaced };
    if (done.canceled) return CANCELED;
    return fail(done.reason ?? 'failed', done.message);
  } catch (e) {
    if (signal?.aborted) return CANCELED;
    return fail('failed', `The theme could not be installed: ${(e as Error).message}`);
  } finally {
    await writing;
    await handle?.close().catch(() => undefined);
    await fs.rm(file, { force: true }).catch(() => undefined);
  }
}
