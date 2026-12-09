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
import {
  catalogueChoiceProblem,
  type ThemeInstallFailure,
  type ThemeInstallProgress,
  type ThemeInstallRequest,
  type ThemeInstallResult
} from '@catalogue/theme-catalogue';
import type { ThemePack } from '@catalogue/pack';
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
  install?: Pick<InstallOptions, 'committed' | 'reviewedWithout' | 'installedVersion' | 'inUse' | 'whileQuiet'>;
  /**
   * Only a listed release may go in place, as for a new project (#4991): one a newer index archived while it downloaded
   * is refused at the last check, though a project that pins it could still install it.
   */
  listed?: boolean;
  /** Cancels the install, up to the moment the release goes in place. */
  signal?: AbortSignal;
  /** Where the install has got to: the download's bytes, at most every PROGRESS_INTERVAL_MS, then the install. */
  onProgress?: (progress: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'>) => void;
  /** A clock in milliseconds, for spacing the progress reports. */
  now?: () => number;
  timeoutMs?: number;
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
      signal,
      // The newest index verified by now, at this moment: still offered, not withdrawn, not expired.
      recheck: () => {
        const again = catalogue.release(want);
        if (!again.ok) return { reason: again.code, message: again.reason };
        if (opts.listed && again.release.status !== 'listed')
          return {
            reason: 'withdrawn',
            message: 'This release of the theme is no longer offered for new projects. Choose the theme again.'
          };
        return null;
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

/**
 * Run an install from the catalogue (`install`) in its turn of the theme changes (`queue`, which runs one at a time),
 * saying it is queued first. Canceled before its turn, it answers at once, and the turn, when it comes, does nothing;
 * once its turn has come, a cancel is the install's own to answer, so what it downloaded is removed before it does.
 * `before`, asked once the turn has come, may answer in the install's place.
 */
export async function installInTurn(
  queue: <T>(run: () => Promise<T>) => Promise<T>,
  install: () => Promise<ThemeInstallResult>,
  opts: {
    signal: AbortSignal;
    onProgress: (progress: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'>) => void;
    before?: () => Promise<ThemeInstallResult | null>;
  }
): Promise<ThemeInstallResult> {
  const { signal, onProgress } = opts;
  let started = false;
  let stop: (() => void) | null = null;
  try {
    onProgress({ phase: 'queued', received: 0, total: 0 });
    const turn = queue(async (): Promise<ThemeInstallResult> => {
      started = true;
      // Canceled while it waited for its turn.
      if (signal.aborted) return CANCELED;
      const instead = await opts.before?.();
      if (instead) return instead;
      if (signal.aborted) return CANCELED;
      return install();
    });
    const canceledInQueue = new Promise<ThemeInstallResult>((resolve) => {
      stop = () => !started && resolve(CANCELED);
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    });
    return await Promise.race([turn, canceledInQueue]);
  } finally {
    if (stop) signal.removeEventListener('abort', stop);
  }
}

/**
 * What a new project's theme install from the catalogue (#4991) answers before anything is downloaded, in its turn of
 * the theme changes, or null to download it: the theme installed already, at any version (a file installed ahead of it,
 * say), is the one the project is made from; a release the catalogue can't install now is refused with why; and so is
 * a starter or style the release does not offer (catalogueChoiceProblem).
 */
export async function newProjectRelease(
  want: Pick<ThemeInstallRequest, 'theme' | 'version' | 'digest'> & { starter: string; variation?: string | null },
  opts: {
    installed: (id: string) => Pick<ThemePack, 'id' | 'name' | 'version'> | undefined;
    catalogue: Pick<ThemeCatalogue, 'ready' | 'release' | 'view'>;
  }
): Promise<ThemeInstallResult | null> {
  const there = opts.installed(want.theme);
  if (there) return { ok: true, id: there.id, name: there.name, version: there.version, replaced: null };
  await opts.catalogue.ready();
  const found = opts.catalogue.release(want);
  if (!found.ok) return fail(found.code, found.reason);
  const name = (await opts.catalogue.view()).themes.find((t) => t.id === want.theme)?.name ?? want.theme;
  const problem = catalogueChoiceProblem(found.release, want.starter, want.variation, name);
  return problem ? fail('missing', problem) : null;
}
