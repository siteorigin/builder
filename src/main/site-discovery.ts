/**
 * The sites a folder holds further down (#4563): a folder dropped on the window, or handed to the app by the system,
 * that is neither a project nor a website itself is looked through for the SiteOrigin Builder projects and plain static
 * websites (#4562) inside it, for the author to choose one. The walk is bounded, by depth, by how many folders and
 * entries it reads and by time, so a home folder or a whole disk is never read through: when a limit is reached, or a
 * folder can't be read, the answer says that only part of the folder was looked through. Nothing is changed.
 *
 * A project or a website found is not looked inside (a project's own pages, or a website's sections, are not sites of
 * their own), nor is a website SiteOrigin Builder exported (its `_app` beside its home page), whose every section is
 * a folder with a home page in it. Hidden folders and installed packages are passed over.
 */
import { promises as fs } from 'node:fs';
import { basename, join, sep } from 'node:path';
import type { DiscoveredSite, SiteDiscovery } from '@shared/api';
import { MANIFEST_FILE } from './project/documents';
import { projectName } from './near-project';
import { websiteStart } from './website-start';

export interface DiscoveryLimits {
  /** How many folders down from the one given are looked in: 1 is its own entries' folders only. */
  depth: number;
  /** The most folders read. */
  folders: number;
  /** The most entries read across every folder. */
  entries: number;
  /** The most sites found before the walk stops. */
  sites: number;
  /** How long the walk may take, in milliseconds. */
  ms: number;
}

export const DISCOVERY_LIMITS: DiscoveryLimits = { depth: 3, folders: 400, entries: 20_000, sites: 50, ms: 4000 };
/** The most entries read in any one folder, so one huge folder never takes what the rest are looked through with. */
const FOLDER_ENTRIES = 2000;

/** Folders no site is kept in, and that can be huge: installed packages, and a site's version control and caches. */
const PASSED_OVER = new Set(['node_modules', 'bower_components', '__pycache__', 'vendor']);
/** A home page at a folder's top, as staticSiteIndex reads one. */
const INDEX_PAGE = /^index\.html?$/i;

const isDirectory = async (p: string) => (await fs.stat(p).catch(() => null))?.isDirectory() === true;

/**
 * The projects and websites inside `root` (never `root` itself), nearest first then by name, and whether only part of
 * `root` was looked through. Throws only when `root` itself can't be read, with the system's own reason.
 */
export async function discoverSites(
  root: string,
  opts: { limits?: Partial<DiscoveryLimits>; signal?: AbortSignal; now?: () => number } = {}
): Promise<SiteDiscovery> {
  const limits = { ...DISCOVERY_LIMITS, ...opts.limits };
  const now = opts.now ?? Date.now;
  const until = now() + limits.ms;
  const found: Array<DiscoveredSite & { depth: number }> = [];
  // Folders reached by more than one way (a link to a folder beside it, a loop of links) are looked in once.
  const realRoot = await fs.realpath(root).catch(() => root);
  const seen = new Set<string>([realRoot]);
  // A link is followed only to a folder inside the one given: what is offered is always in the folder dropped.
  const inside = (real: string) => real.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep);
  let partial = false;
  let folders = 0;
  let entries = 0;
  // Breadth first, so every nearer folder is looked in before a limit is reached deeper down.
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  for (let i = 0; i < queue.length; i++) {
    if (opts.signal?.aborted) return { folder: root, found: [], partial: true };
    if (folders >= limits.folders || entries >= limits.entries || found.length >= limits.sites || now() > until) {
      partial = true;
      break;
    }
    const { dir, depth } = queue[i];
    folders++;
    let top: { names: string[]; folders: string[]; complete: boolean };
    try {
      top = await readTop(dir, Math.min(FOLDER_ENTRIES, limits.entries - entries));
    } catch (e) {
      // The folder given was asked about: why it can't be read is said as the system says it.
      if (depth === 0) throw e;
      partial = true;
      continue;
    }
    entries += top.names.length;
    if (!top.complete) partial = true;
    if (depth > 0) {
      const site = await siteAt(dir, top.names);
      if (site === 'unknown') partial = true;
      if (site === 'unknown' || site === 'export') continue;
      if (site) {
        found.push({ ...site, depth });
        continue;
      }
    }
    if (!top.folders.length) continue;
    // Folders below the deepest level looked in are left unread: there may be sites in them.
    if (depth >= limits.depth) {
      partial = true;
      continue;
    }
    for (const child of top.folders) {
      if (opts.signal?.aborted) return { folder: root, found: [], partial: true };
      if (now() > until) {
        partial = true;
        break;
      }
      const real = await fs.realpath(child).catch(() => null);
      if (real === null || seen.has(real) || !inside(real) || !(await isDirectory(real))) continue;
      seen.add(real);
      queue.push({ dir: child, depth: depth + 1 });
    }
  }
  found.sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name) || a.dir.localeCompare(b.dir));
  return { folder: root, found: found.map(({ kind, dir, name }) => ({ kind, dir, name })), partial };
}

/**
 * A folder's top: every name in it, the folders (and links) among them that could hold a site, by path in name order,
 * and whether it was read whole (at most `max` entries are).
 */
async function readTop(dir: string, max: number): Promise<{ names: string[]; folders: string[]; complete: boolean }> {
  const names: string[] = [];
  const folders: string[] = [];
  let complete = true;
  const handle = await fs.opendir(dir);
  try {
    for await (const e of handle) {
      if (names.length >= max) {
        complete = false;
        break;
      }
      names.push(e.name);
      if (e.name.startsWith('.') || PASSED_OVER.has(e.name.toLowerCase())) continue;
      if (e.isDirectory() || e.isSymbolicLink()) folders.push(join(dir, e.name));
    }
  } catch {
    complete = false;
  } finally {
    await handle.close().catch(() => undefined);
  }
  folders.sort((a, b) => a.localeCompare(b));
  return { names, folders, complete };
}

/**
 * What the folder at `dir`, whose top holds `names`, is: a project or a website, with its name; `export` for a website
 * SiteOrigin Builder exported, or `unknown` when a project's manifest there can't be read; null for any other folder,
 * which is looked into.
 */
async function siteAt(dir: string, names: string[]): Promise<DiscoveredSite | 'export' | 'unknown' | null> {
  if (names.includes(MANIFEST_FILE)) {
    const name = await projectName(dir);
    if (name === undefined) return 'unknown';
    if (name !== null) return { kind: 'project', dir, name };
  }
  if (!names.some((n) => INDEX_PAGE.test(n))) return null;
  if (names.includes('_app') && (await isDirectory(join(dir, '_app')))) return 'export';
  const website = await websiteStart(dir, { kind: 'static-site' }).catch(() => null);
  if (!website) return null;
  return { kind: 'website', dir, name: website.siteName ?? basename(dir) };
}
