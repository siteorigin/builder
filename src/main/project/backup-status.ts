/**
 * Whether a project's folder has a copy off this computer (#5514), as far as can be told from this computer alone: the
 * folder sits in a Git repository with a remote elsewhere, or inside a cloud drive's synced folder. Neither says the
 * copy is up to date (a push or an upload may be waiting), only that one is kept there.
 *
 * Builder's own Git (the saved versions in `.siteorigin/versions.git`) and a Git publication (`.siteorigin/remote.json`,
 * which carries the website, not the editable project's drafts) are not copies of the editable project, so neither
 * counts.
 *
 * No electron import: everything this reads is passed in or read from the folder, so it is tested on its own.
 */
import * as nodeFs from 'node:fs';
import { promises as fs } from 'node:fs';
import git from 'isomorphic-git';
import { hostname, networkInterfaces } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import type { OffMachineCopy } from '@shared/backup';

/** This computer, as detection reads it: passed in by tests. */
export interface Machine {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
}

export const thisMachine = (): Machine => ({
  platform: process.platform,
  home: process.env.HOME ?? process.env.USERPROFILE ?? '',
  env: process.env
});

/** The folder, with its links resolved where it can be, so a path through a link is compared as the place it is. */
async function real(path: string): Promise<string> {
  return fs.realpath(path).catch(() => resolve(path));
}

/** Whether `path` is `root` or inside it, compared by whole folder names (and, on Windows and macOS, by case). */
export function isWithin(path: string, root: string, platform: NodeJS.Platform): boolean {
  const fold = (p: string) => (platform === 'linux' ? p : p.toLowerCase());
  const s = platform === 'win32' ? '\\' : '/';
  const r = fold(root.replace(/[\\/]+$/, ''));
  const p = fold(path);
  return r !== '' && (p === r || p.startsWith(r + s) || (platform === 'win32' && p.startsWith(r + '/')));
}

/** Dropbox's own record of where its folders are (`info.json`), as each platform keeps it. */
function dropboxInfoFiles(m: Machine): string[] {
  if (m.platform === 'win32')
    return [m.env.APPDATA, m.env.LOCALAPPDATA].filter((d): d is string => !!d).map((d) => join(d, 'Dropbox', 'info.json'));
  return m.home ? [join(m.home, '.dropbox', 'info.json')] : [];
}

async function dropboxRoots(m: Machine): Promise<string[]> {
  const roots: string[] = [];
  for (const file of dropboxInfoFiles(m)) {
    try {
      const info = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, { path?: unknown } | undefined>;
      for (const account of Object.values(info ?? {}))
        if (account && typeof account.path === 'string' && isAbsolute(account.path)) roots.push(account.path);
    } catch {
      // No Dropbox here, or a record that can't be read: nothing found by it.
    }
  }
  return roots;
}

/** The providers macOS's File Provider folders (`~/Library/CloudStorage/<Provider>-<account>`) are named for. */
const CLOUD_STORAGE: Array<[RegExp, string]> = [
  [/^Dropbox/i, 'Dropbox'],
  [/^OneDrive/i, 'OneDrive'],
  [/^GoogleDrive/i, 'Google Drive'],
  [/^Box/i, 'Box'],
  [/^iCloud/i, 'iCloud Drive']
];

/**
 * The cloud drive whose synced folder holds `path`, by name, or null: iCloud Drive and the File Provider folders on
 * macOS, OneDrive's folders on Windows, and Dropbox's folders wherever its record says they are. A folder merely called
 * "Dropbox" or "Documents" is not taken as synced: only a drive's own record of its folder counts.
 */
export async function syncedProvider(path: string, m: Machine = thisMachine()): Promise<string | null> {
  const at = await real(path);
  const within = (root: string) => isWithin(at, root, m.platform);
  if (m.platform === 'darwin' && m.home) {
    if (within(join(m.home, 'Library', 'Mobile Documents'))) return 'iCloud Drive';
    const storage = join(m.home, 'Library', 'CloudStorage');
    if (within(storage)) {
      const folder = at.slice(storage.length + 1).split(sep)[0] ?? '';
      if (folder) return CLOUD_STORAGE.find(([re]) => re.test(folder))?.[1] ?? folder.replace(/-.*$/, '');
    }
  }
  if (m.platform === 'win32')
    for (const key of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
      const root = m.env[key];
      if (root && isAbsolute(root) && within(root)) return 'OneDrive';
    }
  for (const root of await dropboxRoots(m)) if (within(await real(root))) return 'Dropbox';
  return null;
}

/** Whether a remote's address reaches another computer: not a folder on this one, nor this computer by its own name. */
/** The names and addresses this computer answers to, so a Git server on it isn't taken for one elsewhere. */
function thisComputer(): { names: string[]; addresses: string[] } {
  const name = hostname().toLowerCase();
  const addresses = Object.values(networkInterfaces())
    .flat()
    .map((a) => a?.address.toLowerCase().replace(/%.*$/, ''))
    .filter((a): a is string => !!a);
  return { names: [name, name.replace(/\.local$/, ''), `${name.replace(/\.local$/, '')}.local`], addresses };
}

export function remoteHost(url: string, self: { names: string[]; addresses: string[] } = thisComputer()): string | null {
  const u = url.trim();
  if (!u || u.startsWith('/') || u.startsWith('.') || u.startsWith('~') || /^file:/i.test(u) || /^[a-z]:/i.test(u) || u.startsWith('\\\\'))
    return null;
  let host: string | null = null;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(u);
  if (scheme) host = scheme[1]!;
  else {
    // scp-like: `git@github.com:owner/repo.git`, `host:path`.
    const scp = /^(?:[^@/]+@)?([^:/]+):/.exec(u);
    if (scp) host = scp[1]!;
  }
  if (!host) return null;
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0.0.0.0' || /^127\./.test(h)) return null;
  // This computer by its own name or address on the network: a copy there is no copy off it.
  if (self.names.includes(h) || self.addresses.includes(h)) return null;
  return h;
}

/** The remotes in a Git config file's text (`[remote "origin"] url = …`): each fetch address, by the remote's name. */
export function remoteUrls(config: string): Array<{ name: string; url: string }> {
  const urls: Array<{ name: string; url: string }> = [];
  let remote: string | null = null;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const section = /^\[\s*([^\s\]"]+)(?:\s+"([^"]*)")?\s*\]/.exec(line);
    if (section) {
      remote = section[1]!.toLowerCase() === 'remote' ? (section[2] ?? null) : null;
      continue;
    }
    if (remote === null) continue;
    // Where it is fetched from, which its remote-tracking branches say what it holds of; a separate push address
    // (`pushurl`) is not what they were read from.
    const kv = /^(url)\s*=\s*(.*)$/i.exec(line);
    if (kv) urls.push({ name: remote, url: kv[2]!.replace(/^"(.*)"$/, '$1') });
  }
  return urls;
}

/** The Git repository a folder is checked in under: its working tree's top, its Git directory, and its common one. */
interface GitPlace {
  top: string;
  gitdir: string;
  common: string;
}

/**
 * The Git repository holding `dir`: `.git` in it or the nearest folder above, or the repository a linked worktree's
 * `.git` file names (its own Git directory, and the common one its config and refs are in). Null when it is in none.
 */
async function gitPlace(dir: string): Promise<GitPlace | null> {
  let at = await real(dir);
  const top = parse(at).root;
  for (;;) {
    const dotGit = join(at, '.git');
    const st = await fs.lstat(dotGit).catch(() => null);
    if (st?.isDirectory()) return { top: at, gitdir: dotGit, common: dotGit };
    if (st?.isFile()) {
      const text = await fs.readFile(dotGit, 'utf8').catch(() => '');
      const named = /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim();
      if (!named) return null;
      const gitdir = resolve(at, named);
      const common = (await fs.readFile(join(gitdir, 'commondir'), 'utf8').catch(() => '')).trim();
      return { top: at, gitdir, common: common ? resolve(gitdir, common) : gitdir };
    }
    if (at === top) return null;
    at = dirname(at);
  }
}

/** How many of a remote's branches are looked in for the project: its default and a few more, never a scan of hundreds. */
const BRANCHES_LOOKED_AT = 4;
/** A repository whose packed history is larger than this isn't read for the project: it would hold the app up. */
const PACKS_READ_AT_MOST = 256 * 1024 * 1024;

async function packedSize(common: string): Promise<number> {
  const dir = join(common, 'objects', 'pack');
  let total = 0;
  for (const name of await fs.readdir(dir).catch(() => [] as string[]))
    if (name.endsWith('.pack')) total += (await fs.stat(join(dir, name)).catch(() => null))?.size ?? 0;
  return total;
}

/**
 * Whether the remote `remote` holds this project, as far as this repository knows: one of its remote-tracking branches
 * (what was last pushed to or fetched from it, its default first) has, at the project's path, a manifest with this
 * project's ID and every document opening it needs beside it. Nothing is asked of the remote itself.
 */
async function remoteHolds(place: GitPlace, remote: string, path: string, projectId: string): Promise<boolean> {
  // Objects read once for every branch looked at.
  const opts = { fs: nodeFs, dir: place.top, gitdir: place.common, cache: {} };
  const at = (file: string) => (path ? `${path}/${file}` : file);
  const all = (await git.listBranches({ ...opts, remote }).catch(() => [] as string[])).filter((b) => b !== 'HEAD');
  const head = await git.resolveRef({ ...opts, ref: `refs/remotes/${remote}/HEAD`, depth: 2 }).catch(() => null);
  const first = head?.startsWith(`refs/remotes/${remote}/`) ? head.slice(`refs/remotes/${remote}/`.length) : null;
  const branches = first && all.includes(first) ? [first, ...all.filter((b) => b !== first)] : all;
  for (const branch of branches.slice(0, BRANCHES_LOOKED_AT)) {
    const oid = await git.resolveRef({ ...opts, ref: `refs/remotes/${remote}/${branch}` }).catch(() => null);
    if (!oid) continue;
    const manifest = await git.readBlob({ ...opts, oid, filepath: at('siteorigin.project.json') }).catch(() => null);
    if (!manifest) continue;
    let id: unknown;
    try {
      id = (JSON.parse(Buffer.from(manifest.blob).toString('utf8')) as { projectId?: unknown }).projectId;
    } catch {
      continue;
    }
    if (id !== projectId) continue;
    // Every document opening the project needs (documents.ts, readProject), its Home page among them: a commit of some
    // of it can't be opened.
    if (await opensAt(opts, oid, at)) return true;
  }
  return false;
}

/** Whether the commit `oid` has, under `at`, every document the project can't open without, and the Home page its site names. */
async function opensAt(
  opts: { fs: typeof nodeFs; dir: string; gitdir: string; cache: object },
  oid: string,
  at: (file: string) => string
): Promise<boolean> {
  for (const doc of NEEDED_DOCUMENTS) if (!(await git.readBlob({ ...opts, oid, filepath: at(doc) }).catch(() => null))) return false;
  const site = await git.readBlob({ ...opts, oid, filepath: at('siteorigin/site.json') }).catch(() => null);
  let home: unknown;
  try {
    home = (JSON.parse(Buffer.from(site!.blob).toString('utf8')) as { homePageId?: unknown }).homePageId;
  } catch {
    return false;
  }
  if (typeof home !== 'string' || !home || home.includes('/')) return false;
  return !!(await git.readBlob({ ...opts, oid, filepath: at(`siteorigin/pages/${home}.json`) }).catch(() => null));
}

/** The documents a project can't open without (readProject): a remote that lacks one holds no editable project. */
const NEEDED_DOCUMENTS = ['siteorigin/site.json', 'siteorigin/tokens.json', 'siteorigin/assets.json'];

/**
 * The host of a remote elsewhere that holds the project, or null: the Git repository the project's folder is in has a
 * remote on another computer, and what it last pushed to or fetched from that remote has the project in it. Whether
 * the latest changes are pushed is not said.
 */
export async function gitRemoteHost(dir: string): Promise<string | null> {
  const place = await gitPlace(dir);
  if (!place) return null;
  const text = await fs.readFile(join(place.common, 'config'), 'utf8').catch(() => '');
  const rel = relative(place.top, await real(dir))
    .split(sep)
    .join('/');
  const remotes = remoteUrls(text).filter((r) => remoteHost(r.url));
  if (!remotes.length) return null;
  const projectId = await fs
    .readFile(join(dir, 'siteorigin.project.json'), 'utf8')
    .then((t) => (JSON.parse(t) as { projectId?: unknown }).projectId)
    .catch(() => null);
  if (typeof projectId !== 'string' || (await packedSize(place.common)) > PACKS_READ_AT_MOST) return null;
  const tried = new Set<string>();
  for (const { name, url } of remotes) {
    if (tried.has(name)) continue;
    tried.add(name);
    if (await remoteHolds(place, name, rel, projectId)) return remoteHost(url);
  }
  return null;
}

/** The copies off this computer the project's folder has (OffMachineCopy). A check that fails finds nothing. */
export async function offMachineCopies(dir: string, m: Machine = thisMachine()): Promise<OffMachineCopy[]> {
  const [host, provider] = await Promise.all([gitRemoteHost(dir).catch(() => null), syncedProvider(dir, m).catch(() => null)]);
  return [...(host ? [{ kind: 'git' as const, host }] : []), ...(provider ? [{ kind: 'synced' as const, provider }] : [])];
}

/**
 * Whether two folders are on the same disk (the same device), so a copy on one is lost with the other; null when either
 * can't be looked at, so nothing is claimed either way.
 */
export async function sameDisk(a: string, b: string): Promise<boolean | null> {
  const [x, y] = await Promise.all([fs.stat(a).catch(() => null), fs.stat(b).catch(() => null)]);
  if (!x || !y) return null;
  if (x.dev === y.dev) return true;
  // Two volumes sharing one store of space (APFS volumes in one container, say, as on a Mac's own disk) are on the same
  // drive however they are numbered: they report the same size and, read at once, the same free space.
  const [p, q] = await Promise.all([fs.statfs(a).catch(() => null), fs.statfs(b).catch(() => null)]);
  if (!p || !q) return false;
  const total = p.blocks * p.bsize;
  return (
    p.type === q.type &&
    total > 0 &&
    total === q.blocks * q.bsize &&
    Math.abs(p.bfree * p.bsize - q.bfree * q.bsize) <= Math.max(64 * 1024 * 1024, total * 0.0005)
  );
}
