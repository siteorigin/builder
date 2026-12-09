/**
 * Installing a theme from a file: a `.sopack` is a ZIP of one release folder (`<id>/pack.json`, its files, and
 * `pack.sig` when SiteOrigin signed it). The archive is untrusted: it is unpacked into a staging folder inside the
 * themes folder, loaded exactly as the app loads an installed theme (loader.ts, signing.ts), and only then put in
 * place, replacing an older release of the same theme in one rename. Removing a theme takes its folder away.
 */
import { promises as fs } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join, relative, sep } from 'node:path';
import { BUNDLED_PACK_IDS, PACK_ID_RE, PACK_MANIFEST, comparePackVersions, type ThemePack } from '@catalogue/pack';
import type { ThemeInstallFailure } from '@catalogue/theme-catalogue';
import { extractEntries, readZipEntries, ZipError } from '../unzip';
import { INSTALL_ORIGIN_FILE, LIMITS, loadPackDir, packCode, Refused, reusesBeyond } from './loader';
import { PACK_SIGNATURE, checkPackSignature } from './signing';
import { asideName } from './install-recovery';
import { readRegularBytes } from '../regular-file';

export interface InstallOptions {
  /**
   * The IDs of the app's own releases that loaded (loader.ts ResolvedPacks.committed), which take precedence over an
   * installed release with the same ID: one of them is not installed, since it would never load.
   */
  committed?: ReadonlySet<string>;
  /**
   * The code that stays reviewed once the installed release of `id` is replaced (installed.ts reviewedWithout). An
   * unsigned release that reuses code only the release it replaces brings is refused: once in place it would not load.
   */
  reviewedWithout?: (id: string) => ReadonlySet<string>;
  /** The version of the theme already installed, if any; an older release than it is refused. */
  installedVersion?: (id: string) => string | undefined;
  allowDowngrade?: boolean;
  /**
   * Why the theme cannot be replaced now (the open project uses it, or reuses code only the release being replaced
   * brings), or null. `reviewed`: the code reviewed once the new release is in place, when `reviewedWithout` is given.
   */
  inUse?: (id: string, reviewed?: ReadonlySet<string>) => string | null;
  /**
   * The release the archive must be (#4987): a catalogue install names the theme, version and manifest digest of the
   * release its record describes, and anything else is refused before it is put in place.
   */
  expected?: { id: string; version: string; digest: string };
  /** Refuse a release without a valid signature by a key this app trusts, before it is loaded. */
  requireSigned?: boolean;
  /** How the release came (ThemePack.installOrigin, #4989), recorded with it: a file a person chose unless given. */
  origin?: NonNullable<ThemePack['installOrigin']>;
  /** Stops the install, up to the moment the release is put in place: after that it finishes, or is put back. */
  signal?: AbortSignal;
  /**
   * Asked last, after every wait and just before the release is put in place: why it may no longer be (a catalogue
   * index accepted meanwhile withdrew it), or null.
   */
  recheck?: (pack: ThemePack) => { reason: ThemeInstallFailure; message: string } | null;
  /**
   * Never put the release in place of something in its folder that is not the installed release (`installedVersion`
   * names none): a copy that did not load, or whatever else is there, asked as the release goes in place. A live
   * session's guest installs so (#4995): what it is given never replaces what the person has.
   */
  keepUnloaded?: boolean;
  /**
   * Runs the last checks and the swap (and whatever the caller adds after it), for the caller to hold off edits of the
   * open project meanwhile, so a change to the themes it uses lands before the guard looks or after the swap.
   */
  whileQuiet?: (swap: () => Promise<InstallResult>) => Promise<InstallResult>;
}

/** Every file under `dir`, as paths relative to it with forward slashes. */
async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true }))
    if (!e.isDirectory()) out.push(relative(dir, join(e.parentPath, e.name)).split(sep).join('/'));
  return out;
}

/** The file extension of a theme release. */
export const PACK_FILE_EXTENSION = '.sopack';

export type InstallResult =
  | { ok: true; id: string; name: string; version: string; signed: boolean; replaced: string | null }
  | { ok: false; message: string; reason?: ThemeInstallFailure; canceled?: true };

const refuse = (reason: ThemeInstallFailure, message: string) => ({ ok: false as const, reason, message });
/** The most a `pack.sig` holds: a key ID and an Ed25519 signature, as JSON (the loader reads no more of it either). */
const MAX_SIGNATURE_BYTES = 4096;
const CANCELED = { ok: false as const, canceled: true as const, message: 'Canceled.' };

/**
 * Why the release in `dir` is not one SiteOrigin signed, read before the loader runs, so an unsigned or wrongly signed
 * release says so rather than failing on the code it brings; or why it is not the release `digest` names. Null when it
 * is both.
 */
async function signedReleaseProblem(dir: string, digest?: string): Promise<{ reason: ThemeInstallFailure; message: string } | null> {
  const st = await fs.lstat(join(dir, PACK_SIGNATURE)).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : e));
  if (st === null) return { reason: 'unsigned', message: 'The theme was not installed: SiteOrigin did not sign it.' };
  // Read only as far as a signature goes, as the loader reads it.
  if (st instanceof Error || !st.isFile() || st.size > MAX_SIGNATURE_BYTES)
    return { reason: 'signature', message: `The theme was not installed: its ${PACK_SIGNATURE} is not a signature.` };
  const manifest = await fs.readFile(join(dir, PACK_MANIFEST)).catch(() => null);
  if (!manifest) return { reason: 'refused', message: `The theme was not installed: its ${PACK_MANIFEST} could not be read.` };
  const sig = await readRegularBytes(join(dir, PACK_SIGNATURE), MAX_SIGNATURE_BYTES).then(
    (b) => b.toString('utf8'),
    () => null
  );
  if (sig === null) return { reason: 'signature', message: `The theme was not installed: its ${PACK_SIGNATURE} is not a signature.` };
  const checked = checkPackSignature(manifest, sig);
  if (!checked.ok) return { reason: 'signature', message: `The theme was not installed: ${checked.reason}` };
  if (digest !== undefined && createHash('sha256').update(manifest).digest('hex') !== digest)
    return { reason: 'mismatch', message: 'The theme was not installed: it is not the release the theme catalog names.' };
  return null;
}

/**
 * Install the release in `file` into `userDir` (the person's themes folder). `reviewed`: the code of the first-party
 * releases (loader.ts ResolvedPacks.shipped), which an unsigned release may reuse unchanged. A release SiteOrigin signed
 * may take the ID of a theme SiteOrigin publishes (BUNDLED_PACK_IDS), Foundation's included; an unsigned one never does.
 * `installedVersion`: the version of the theme already there, if any; an older release than it is refused (pass
 * `allowDowngrade` to install it anyway).
 */
export async function installPackFile(
  file: string,
  userDir: string,
  reviewed: ReadonlySet<string>,
  opts: InstallOptions = {}
): Promise<InstallResult> {
  const { committed, reviewedWithout, installedVersion, allowDowngrade = false, inUse, expected, requireSigned = false, signal } = opts;
  const { origin = 'file' } = opts;
  const { recheck, keepUnloaded = false, whileQuiet = (swap) => swap() } = opts;
  let entries;
  try {
    entries = await readZipEntries(file);
  } catch (e) {
    return refuse(
      'refused',
      e instanceof ZipError ? `That file is not a theme: ${e.message}` : `That file could not be read: ${(e as Error).message}`
    );
  }
  // One folder at the top, named after the theme, holding its manifest.
  const tops = new Set(entries.map((e) => e.path.split('/')[0]).filter((t) => t && t !== '__MACOSX'));
  const [top] = tops;
  if (tops.size !== 1 || !PACK_ID_RE.test(top) || !entries.some((e) => e.path === `${top}/${PACK_MANIFEST}`))
    return refuse(
      'refused',
      `That file is not a theme release: a ${PACK_FILE_EXTENSION} file holds one folder, named after its theme, with ${PACK_MANIFEST} in it.`
    );
  if (expected && top !== expected.id)
    return refuse(
      'mismatch',
      `The theme was not installed: it holds the theme "${top}", not the "${expected.id}" the theme catalog names.`
    );
  // Unpacked whole before it is checked: held to a theme's size, not a project's.
  if (entries.reduce((n, e) => n + (e.path.startsWith(`${top}/`) ? e.size : 0), 0) > LIMITS.packBytes)
    return refuse('refused', `That theme is larger than ${LIMITS.packBytes / 1024 ** 2} MB, the most a theme may be.`);
  await fs.mkdir(userDir, { recursive: true });
  const staging = join(userDir, `.staging-${randomBytes(6).toString('hex')}`);
  const staged = join(staging, top);
  /**
   * Set once the installed release starts to move: from then on the swap finishes or puts it back, whatever the signal
   * says, and a failure is reported as one, never as a cancel.
   */
  let swapping = false;
  /** The release, once it is in place: what a failure after that (registering the themes) says was installed. */
  let landed: { name: string; version: string } | null = null;
  try {
    await fs.mkdir(staged, { recursive: true });
    await extractEntries(file, entries, `${top}/`, staged, signal);
    if (requireSigned) {
      const problem = await signedReleaseProblem(staged, expected?.digest);
      if (signal?.aborted) return CANCELED;
      if (problem) return refuse(problem.reason, problem.message);
    }
    if (signal?.aborted) return CANCELED;
    let loaded;
    try {
      loaded = await loadPackDir(staged, { dir: userDir, source: 'user' }, reviewed);
    } catch (e) {
      if (signal?.aborted) return CANCELED;
      return refuse(
        'refused',
        e instanceof Refused ? `The theme was not installed: ${e.message}` : `The theme could not be read: ${(e as Error).message}`
      );
    }
    const { pack } = loaded;
    if (expected && (pack.id !== expected.id || pack.version !== expected.version || pack.digest !== expected.digest))
      return refuse('mismatch', 'The theme was not installed: it is not the release the theme catalog names.');
    if (requireSigned && !pack.signed) return refuse('unsigned', 'The theme was not installed: SiteOrigin did not sign it.');
    // Checked as the loader checks it (resolvePacks), against the release's verified signature.
    if (!pack.signed && BUNDLED_PACK_IDS.includes(pack.id))
      return refuse(
        'unsigned',
        `The theme was not installed: "${pack.id}" is the ID of a theme SiteOrigin publishes, so only a release SiteOrigin signed can be installed with it.`
      );
    if (committed?.has(pack.id))
      return refuse(
        'refused',
        `The theme was not installed: the release of "${pack.id}" committed to this copy of SiteOrigin Builder is used in place of an installed one.`
      );
    // Only the files the (signed) manifest lists are kept: anything else the archive carried goes.
    // Compared without case: on a volume that ignores it, the loader read a listed file under its own spelling.
    const listed = new Set([PACK_MANIFEST, PACK_SIGNATURE, ...loaded.files.keys()].map((f) => f.toLowerCase()));
    for (const rel of await filesUnder(staged)) if (!listed.has(rel.toLowerCase())) await fs.rm(join(staged, rel), { force: true });
    // Read again as the loader will once it is in place: a manifest or signature found under another spelling is gone now.
    if (requireSigned) {
      const pruned = await signedReleaseProblem(staged, expected?.digest);
      if (pruned) return refuse(pruned.reason, pruned.message);
    }
    // How it came, recorded with it, so it moves, goes back and is removed with the release. The prune took any file of
    // that name the archive carried; a folder of it is taken here.
    await fs.rm(join(staged, INSTALL_ORIGIN_FILE), { recursive: true, force: true });
    await fs.writeFile(join(staged, INSTALL_ORIGIN_FILE), origin, { flag: 'wx' });
    // What is reviewed once it is in place: the release it replaces no longer vouches for code, and a signed one does.
    const after = reviewedWithout && new Set([...reviewedWithout(pack.id), ...(pack.firstParty ? packCode(pack) : [])]);
    if (after && reusesBeyond(pack, after))
      return refuse(
        'refused',
        `The theme was not installed: it reuses code that only the installed release of "${pack.id}" brings, which it would replace.`
      );
    const before = installedVersion?.(pack.id);
    if (before && !allowDowngrade && comparePackVersions(pack.version, before) < 0)
      return refuse(
        'downgrade',
        `${pack.name} ${before} is installed, which is newer than this ${expected ? 'release' : "file's"} ${pack.version}.`
      );
    const dest = join(userDir, pack.id);
    const old = join(userDir, asideName(pack.id));
    return await whileQuiet(async (): Promise<InstallResult> => {
      const had = await fs
        .lstat(dest)
        .then(() => true)
        .catch(() => false);
      if (had && keepUnloaded && !installedVersion?.(pack.id))
        return refuse(
          'clash',
          `The theme was not installed: a copy of ${pack.name} that didn’t load is in its place. It was left as it is.`
        );
      // The installed release is moved aside first, so nothing is awaited between the last checks and the rename that
      // puts this one in place; refused there, it is put back.
      swapping = true;
      if (had) await fs.rename(dest, old);
      // What the project, the catalogue and the caller hold now, not what they held when the release was checked.
      const late = recheck?.(pack);
      const busy = late ? null : inUse?.(pack.id, after);
      const stop = signal?.aborted ? CANCELED : late ? refuse(late.reason, late.message) : busy ? refuse('in-use', busy) : null;
      if (stop) {
        if (had) await fs.rename(old, dest);
        return stop;
      }
      try {
        await fs.rename(staged, dest);
      } catch (e) {
        if (had) await fs.rename(old, dest).catch(() => undefined);
        throw e;
      }
      landed = { name: pack.name, version: pack.version };
      // In place now: a release moved aside that can't be deleted is cleared at the next load (recoverInstalls).
      if (had) await fs.rm(old, { recursive: true, force: true }).catch(() => undefined);
      return {
        ok: true,
        id: pack.id,
        name: pack.name,
        version: pack.version,
        signed: !!pack.signed,
        replaced: before ?? (had ? '' : null)
      };
    });
  } catch (e) {
    // Set in the swap, which TypeScript can't see from here.
    const placed = landed as { name: string; version: string } | null;
    if (signal?.aborted && !swapping) return CANCELED;
    if (placed)
      return refuse(
        'failed',
        `${placed.name} ${placed.version} was installed, but the themes could not be loaded again: ${(e as Error).message} Restart SiteOrigin Builder to use it.`
      );
    return refuse('failed', `The theme could not be installed: ${(e as Error).message}`);
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Remove an installed theme's folder from `userDir`, Foundation's as any other's. The app's own releases are not there
 * to remove.
 */
export async function removeInstalledPack(id: string, userDir: string): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!PACK_ID_RE.test(id)) return { ok: false, message: 'That theme is not installed.' };
  const dir = join(userDir, id);
  const st = await fs.lstat(dir).catch(() => null);
  if (!st?.isDirectory()) return { ok: false, message: 'That theme is not installed.' };
  const gone = join(userDir, `.gone-${randomBytes(6).toString('hex')}`);
  await fs.rename(dir, gone);
  await fs.rm(gone, { recursive: true, force: true });
  return { ok: true };
}
