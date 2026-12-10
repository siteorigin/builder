/**
 * The theme packs this run of the app uses: loaded at startup, while the first editor window loads and before anything
 * can open a project or read the catalogue (packs/gate.ts), from the releases in the app's resources, the development
 * folders the launch named (dev-packs.ts) and the person's `userData/packs` folder. Loaded again after a theme is
 * installed or removed, and when a theme author reloads the development folders.
 */
import { recoverInstalls } from './install-recovery';
import { join } from 'node:path';
import { findTheme, registerPacks, type ThemePack } from '@catalogue/index';
import { BUNDLED_PACK_IDS } from '@catalogue/pack';
import type { PackCatalogue } from '@shared/api';
import { clearPackFiles, packFileInfo, readPackFile, registerPackFiles } from './files';
import { packCode, resolvePacks, scanPacks, type FoundPack, type LoadedPack, type PackRoot } from './loader';

let catalogue: PackCatalogue = { packs: [], kept: [], refused: [], userDir: '', devDirs: [] };
/** The code the first-party releases bring, which an unsigned installed pack may reuse unchanged (loader.ts loadPacks). */
let shipped: ReadonlySet<string> = new Set();
/** The IDs of the app's own releases that loaded, which an installed release never takes (loader.ts ResolvedPacks). */
let committed: ReadonlySet<string> = new Set();
/** Each first-party release that loaded, and the code it brings: what `shipped` is made of. */
let reviewers: readonly Reviewer[] = [];

/** A first-party release that loaded: its ID, whether it is an installed one, and its code. */
interface Reviewer {
  id: string;
  installed: boolean;
  code: string[];
}

/** The first-party releases among those scanned that loaded, whichever release takes their ID (loader.ts resolvePacks). */
function reviewersOf(found: readonly FoundPack[]): Reviewer[] {
  return found.flatMap((f) =>
    f.loaded?.pack.firstParty ? [{ id: f.loaded.pack.id, installed: f.root.source === 'user', code: packCode(f.loaded.pack) }] : []
  );
}
/** The development folders as they were last read (#3781): what installing or removing a theme loads them as. */
let devScan: { dirs: string[]; found: FoundPack[] } | null = null;

/**
 * Where packs are read from: the app's own, its development fixtures, the development folders the launch named
 * (dev-packs.ts), then the person's. No installer carries the fixtures (electron-builder.yml), and a folder that is not
 * there holds no packs, so only a run from a checkout loads them: in a packaged app, a project that uses one has a
 * theme that is not installed, unless a development folder brings it.
 */
export function packRoots(resources: string, userData: string, devDirs: readonly string[] = []): PackRoot[] {
  return [
    ...bundledPackRoots(resources),
    ...devDirs.map((dir): PackRoot => ({ dir, source: 'dev' })),
    { dir: join(userData, 'packs'), source: 'user' }
  ];
}

/**
 * The folders a launch reads themes from, of `roots` (packRoots): the releases committed to a checkout only in an
 * automated launch (tests, the driver, screencasts) that doesn't ask to start without them (`skipBundled`,
 * SITEORIGIN_SKIP_BUNDLED_PACKS, #5060). A launch a person makes gets its themes from the theme catalogue, as a packaged
 * app (which carries none) does: what it shows and installs is what people get, and a committed release never keeps an
 * installed one from loading or updating.
 */
export function launchPackRoots(roots: readonly PackRoot[], launch: { automated: boolean; skipBundled?: boolean }): PackRoot[] {
  return launch.automated && !launch.skipBundled ? [...roots] : roots.filter((r) => r.source !== 'bundled');
}

/** The folders of the packs the app ships: Foundation's release, then the development fixtures'. */
export function bundledPackRoots(resources: string): PackRoot[] {
  return [
    { dir: join(resources, 'resources', 'packs'), source: 'bundled' },
    { dir: join(resources, 'resources', 'packs-dev'), source: 'bundled' }
  ];
}

/**
 * Make these the packs every lookup reads, with their files, and `kept` the earlier releases kept for the projects that
 * adopted them (#5350), found only by their exact release (themeRelease), files and all.
 */
function register(packs: LoadedPack[], kept: LoadedPack[] = []): void {
  clearPackFiles();
  registerPacks(
    packs.map((p) => p.pack),
    kept.map((p) => p.pack)
  );
  for (const p of packs) registerPackFiles(p.pack.id, p.files, p.pack.digest);
  // A kept copy of the release loaded under its ID is that release: its files are the loaded one's.
  for (const p of kept)
    if (!packs.some((c) => c.pack.id === p.pack.id && c.pack.digest === p.pack.digest))
      registerPackFiles(p.pack.id, p.files, p.pack.digest, false);
}

/** Packs loaded and checked, not yet the ones every lookup reads: `commitPacks` makes them so. */
export interface PreparedPacks {
  catalogue: PackCatalogue;
  packs: LoadedPack[];
  kept: LoadedPack[];
  shipped: ReadonlySet<string>;
  committed: ReadonlySet<string>;
  reviewers: readonly Reviewer[];
  dev: { dirs: string[]; found: FoundPack[] };
}

/**
 * Load every valid pack under these folders, without registering them. With `rescanDev: false` (a theme installed or
 * removed), the development folders' releases are the ones last read, so a release a theme author is part way through
 * rebuilding never takes the place of the one the open project uses: only their reload reads them again.
 */
export async function preparePacks(roots: PackRoot[], opts: { rescanDev?: boolean } = {}): Promise<PreparedPacks> {
  for (const r of roots) if (r.source === 'user') await recoverInstalls(r.dir);
  const devDirs = roots.filter((r) => r.source === 'dev').map((r) => r.dir);
  // A folder read last time is not read again; one left out since (linked elsewhere) is dropped, and one not read yet is.
  const last = opts.rescanDev === false ? devScan : null;
  const read = await scanPacks(roots.filter((r) => r.source !== 'dev' || !last?.dirs.includes(r.dir)));
  const devKept = last ? last.found.filter((f) => devDirs.includes(f.root.dir)) : [];
  const order = (f: FoundPack) => (f.root.source === 'dev' ? devDirs.indexOf(f.root.dir) : -1);
  const found = [
    ...read.filter((f) => f.root.source !== 'dev'),
    ...[...read.filter((f) => f.root.source === 'dev'), ...devKept].sort((a, b) => order(a) - order(b))
  ];
  const { packs, kept, keptRefused, refused, shipped: code, committed: own } = resolvePacks(found);
  const userDir = roots.find((r) => r.source === 'user')?.dir ?? '';
  // No theme is needed to run the app (#5060): a fresh install has none, so a theme that is not there is never damage.
  for (const r of refused) console.warn(`Theme pack refused (${r.dir}): ${r.reason}`);
  // A kept release that doesn't load is no theme of its own: collection lets it go (keptReleasesToDrop).
  for (const r of keptRefused) console.warn(`Kept theme release refused (${r.dir}): ${r.reason}`);
  return {
    catalogue: { packs: packs.map((p) => p.pack), kept: kept.map((p) => p.pack), refused, userDir, devDirs },
    packs,
    kept,
    shipped: code,
    committed: own,
    reviewers: reviewersOf(found),
    dev: { dirs: devDirs, found: found.filter((f) => f.root.source === 'dev') }
  };
}

/** Make prepared packs the ones every lookup reads. */
export function commitPacks(prepared: PreparedPacks): PackCatalogue {
  register(prepared.packs, prepared.kept);
  shipped = prepared.shipped;
  committed = prepared.committed;
  reviewers = prepared.reviewers;
  devScan = prepared.dev;
  catalogue = prepared.catalogue;
  return catalogue;
}

/** Load and register every valid pack under these folders (`opts` as preparePacks takes them). */
export async function loadInstalledPacks(roots: PackRoot[], opts: { rescanDev?: boolean } = {}): Promise<PackCatalogue> {
  return commitPacks(await preparePacks(roots, opts));
}

/**
 * Load and register the packs the app ships, from the releases under `resources` (a checkout, or a packaged app's
 * resources), as the app loads them at startup but without anyone's own packs: what tests and scripts use the themes
 * through. A release that does not load is an error here, never a theme quietly missing.
 */
export async function loadBundledPacks(resources: string): Promise<ThemePack[]> {
  const found = await scanPacks(bundledPackRoots(resources));
  const { packs, refused, shipped: code, committed: own } = resolvePacks(found);
  if (refused.length) throw new Error(`The bundled theme packs do not load: ${refused.map((r) => `${r.dir}: ${r.reason}`).join(' ')}`);
  if (!packs.some((p) => !p.pack.devOnly)) throw new Error(`No bundled theme pack is under ${join(resources, 'resources', 'packs')}.`);
  const missing = BUNDLED_PACK_IDS.filter((id) => !packs.some((p) => p.pack.id === id));
  if (missing.length) throw new Error(`The bundled theme packs ${missing.join(', ')} are missing from ${join(resources, 'resources')}.`);
  register(packs);
  shipped = code;
  committed = own;
  reviewers = reviewersOf(found);
  devScan = null;
  catalogue = { packs: packs.map((p) => p.pack), kept: [], refused: [], userDir: '', devDirs: [] };
  return packs.map((p) => p.pack);
}

/** The loaded packs, for the editor window. */
export function installedCatalogue(): PackCatalogue {
  return catalogue;
}

/**
 * The code the first-party releases bring, which an unsigned theme installed from a file may reuse unchanged: the app's
 * own releases' and the SiteOrigin-signed installed ones', also while another release takes their ID.
 */
export function shippedPackCode(): ReadonlySet<string> {
  return shipped;
}

/** The IDs of the app's own releases that loaded, also while a development release stands in for one of them. */
export function committedPackIds(): ReadonlySet<string> {
  return committed;
}

/**
 * The code that stays reviewed once the installed release of `id` is replaced or removed: every first-party release's
 * but that one's (an unsigned theme that reuses code only it brings would no longer load, loader.ts reusesBeyond).
 */
export function reviewedWithout(id: string): ReadonlySet<string> {
  return new Set(reviewers.flatMap((r) => (r.installed && r.id === id ? [] : r.code)));
}

/** A preview image or a site kit's cover of a loaded pack, as a data URL the editor can show under its content security policy. */
export async function packPreview(packId: unknown, file: unknown, release?: unknown): Promise<string | null> {
  if (typeof packId !== 'string' || typeof file !== 'string' || !/^(previews|covers)\//.test(file) || !packFileInfo(packId, file))
    return null;
  // Asked for one release (its digest) while another has been loaded since (#3781): the asker has the wrong one.
  const digest = findTheme(packId)?.digest;
  if (digest && typeof release === 'string' && release !== digest) return null;
  try {
    return `data:image/webp;base64,${(await readPackFile(packId, file)).toString('base64')}`;
  } catch {
    return null;
  }
}
