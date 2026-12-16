/**
 * A project's view of website tools kept outside it (project-tools.ts, placement `external`): its own `node_modules`
 * folder, holding a link to each package at the top of the install (a junction on Windows, which needs no privilege and
 * reaches another drive). Everything that looks for the project's packages as Node does then finds them, each at its one
 * real place in the install: the project's config as Vite bundles it, its source as Vite resolves it, its server code
 * as SvelteKit leaves it to Node, a build's bundler, the project's own tests.
 *
 * The folder itself is the project's, so what tools write into a project's node_modules stays in the project, never in
 * the install other projects use: Vite's bundle of the config (`.vite-temp`), SvelteKit's generated types (`$app`).
 * It holds no `.bin`: npm run by hand in the project moves a package's commands aside there before it replaces the
 * package, which through a link would move the install's own. Commands are run from the install's (ToolsLocation.bin).
 * npm run there replaces each link with the package it installs (a link has no digest to match the lock's) and removes
 * links by their own path, never what they lead to; so does removing the folder.
 *
 * Nothing here depends on Electron, so it is unit tested directly.
 */
import { promises as fs, realpathSync, type Dirent } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { ToolsLocation } from './project-tools';
import { STORE_FOLDER } from './tools-store';

/** What the view leaves out: npm's own files and folders (`.bin`, `.package-lock.json`), tools' caches, SvelteKit's `$app`. */
const ownName = (name: string) => name.startsWith('.') || name.startsWith('$');

// The install can have linked scopes. In the project's own view a linked scope is a link to
// replace, never a folder to list.
async function withScopes(dir: string, install: boolean) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  // Ordinary packages need no I/O here. Batch just the scopes, in the same order as their entries.
  const scopes = entries.filter((entry) => entry.name.startsWith('@') && (entry.isDirectory() || (install && entry.isSymbolicLink())));
  const children = new Map<Dirent, Dirent[]>();
  const list = (entry: Dirent) => fs.readdir(join(dir, entry.name), { withFileTypes: true });
  for await (const [scope, files] of readInOrder(scopes, list)) children.set(scope, files);
  return entries.map((entry) => [entry, children.get(entry) ?? []] as const);
}

/** The packages at the top of the install's real `modules`, as the view links them: name (`@scope/name` for one in a scope) to folder. */
async function packagesOf(modules: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const [entry, children] of await withScopes(modules, true)) {
    if (ownName(entry.name) || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
    if (!entry.name.startsWith('@')) {
      found.set(entry.name, join(modules, entry.name));
      continue;
    }
    for (const child of children)
      if (!ownName(child.name) && (child.isDirectory() || child.isSymbolicLink()))
        found.set(`${entry.name}/${child.name}`, join(modules, entry.name, child.name));
  }
  return found;
}

const windows = process.platform === 'win32';
/** A link's target, as written, in one spelling: Windows writes a junction's with a trailing separator, in any case. */
const spelled = (path: string) => {
  const p = resolve(path.replace(/^\\\\\?\\/, ''));
  return windows ? p.toLowerCase() : p;
};

/** What is at `path`: a link and where it leads (from the link's own folder), a folder, or something else; null for nothing. */
async function entryAt(path: string): Promise<{ link: string } | 'folder' | 'other' | null> {
  const st = await fs.lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (!st) return null;
  if (st.isSymbolicLink()) return { link: resolve(dirname(path), (await fs.readlink(path)).replace(/^\\\\\?\\/, '')) };
  return st.isDirectory() ? 'folder' : 'other';
}

/** Remove the link at `path`, when a link is still there: gone already (another refresh), nothing is wrong. */
async function unlinkLink(path: string): Promise<void> {
  const found = await entryAt(path);
  if (found !== null && typeof found !== 'object')
    throw new ToolsViewError(`This project’s node_modules folder has its own ${path}, so it can’t use the website tools kept outside it.`);
  if (found)
    await fs.unlink(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
}

// Independent package reads can overlap. Consume them in directory order, including failures, so a
// conflicting package still stops a refresh before anything is written. Drain each group on errors too.
const VIEW_READS = 16;
async function* readInOrder<T, R>(items: readonly T[], read: (item: T) => Promise<R>) {
  for (let i = 0; i < items.length; i += VIEW_READS) {
    const block = items.slice(i, i + VIEW_READS);
    const results = await Promise.allSettled(block.map(read));
    for (const [n, result] of results.entries()) {
      if (result.status === 'rejected') throw result.reason;
      yield [block[n], result.value] as const;
    }
  }
}

/** Link `path` to `target`, unless another refresh made that very link first. */
async function makeLink(target: string, path: string): Promise<void> {
  try {
    await fs.symlink(target, path, windows ? 'junction' : 'dir');
  } catch (e) {
    const found = (e as NodeJS.ErrnoException).code === 'EEXIST' ? await entryAt(path) : null;
    if (!found || typeof found !== 'object' || spelled(found.link) !== spelled(target)) throw e;
  }
}

/** Thrown when a project's node_modules holds packages of its own, which the view never replaces. */
export class ToolsViewError extends Error {}

const occupied = (view: string, name: string) =>
  new ToolsViewError(
    `This project’s node_modules folder has its own copy of ${name}, so it can’t use the website tools kept outside it. Remove ${join(view, ...name.split('/'))} to use them.`
  );

/**
 * What makes `tools`' view link to its install: links to make (name to target), entries to remove first (links only,
 * by name), and scope folders to make. Throws ToolsViewError where the project has something of its own in the way.
 */
async function differences(tools: ToolsLocation): Promise<{ make: Map<string, string>; remove: string[]; scopes: Set<string> }> {
  const wanted = await packagesOf(await fs.realpath(tools.modules));
  const there = await entryAt(tools.view);
  if (there !== null && there !== 'folder')
    throw new ToolsViewError(
      `This project’s node_modules is not a folder of its own, so it can’t use the website tools kept outside it. Remove ${tools.view} to use them.`
    );
  const make = new Map<string, string>();
  const remove = new Set<string>();
  const scopes = new Set<string>();
  const at = (name: string) => (there === null ? Promise.resolve(null) : entryAt(join(tools.view, ...name.split('/'))));
  const wantedScopes = new Set([...wanted.keys()].filter((n) => n.includes('/')).map((n) => n.slice(0, n.indexOf('/'))));
  // Each scope is a folder of the view's own: a link in its place goes, and its packages are linked anew.
  for await (const [scope, found] of readInOrder([...wantedScopes], at)) {
    if (found === 'folder') continue;
    if (found === 'other') throw occupied(tools.view, scope);
    if (found) remove.add(scope);
    scopes.add(scope);
  }
  // All scopes have been checked before inspecting a single package under one. Never look
  // through a scope whose link will be replaced by a folder.
  const packageAt = ([name]: [string, string]) =>
    name.includes('/') && scopes.has(name.slice(0, name.indexOf('/'))) ? Promise.resolve(null) : at(name);
  for await (const [[name, target], found] of readInOrder([...wanted], packageAt)) {
    if (found === 'folder' || found === 'other') throw occupied(tools.view, name);
    if (found && spelled(found.link) === spelled(target)) continue;
    if (found) remove.add(name);
    make.set(name, target);
  }
  // Links to packages the install no longer has, at the top or in a scope. Only links: anything else is the project's.
  if (there === 'folder')
    for (const [entry, children] of await withScopes(tools.view, false)) {
      if (ownName(entry.name)) continue;
      if (entry.isSymbolicLink() && !wanted.has(entry.name) && !wantedScopes.has(entry.name)) remove.add(entry.name);
      else
        for (const child of children)
          if (child.isSymbolicLink() && !wanted.has(`${entry.name}/${child.name}`)) remove.add(`${entry.name}/${child.name}`);
    }
  return { make, remove: [...remove], scopes };
}

/** Whether `tools`' view links to every package of its install and nothing else: always, for tools in the project. */
export async function toolsViewCurrent(tools: ToolsLocation): Promise<boolean> {
  if (tools.placement === 'project') return true;
  try {
    const { make, remove } = await differences(tools);
    return make.size === 0 && remove.length === 0;
  } catch {
    return false;
  }
}

/** Where a link of a view leads: into the packages of an entry of a store of website tools (tools-store.ts), any app's. */
const STORE_PACKAGES = new RegExp(`[\\\\/]${STORE_FOLDER}[\\\\/]entries[\\\\/][0-9a-f]{64}[\\\\/]node_modules[\\\\/]`, 'i');

/**
 * Whether the folder `view` holds nothing but links leading into the packages of a store's entry (and, in a scope's
 * folder, such links), beside what tools write there (`.vite-temp`, `$app`): a view of installs kept in this app's
 * store or another's (a profile of its own, one moved since), or an empty folder; never packages of the project's own
 * nor links of another package manager's (pnpm's lead into the project's own `.pnpm`). This app's store is also known
 * by its folders `stores` (as written, and as it really is, which the links name: it may be a link to a folder of
 * another name). A folder that cannot be read throws: it says nothing either way.
 */
export async function isToolsView(view: string, stores: readonly string[] = []): Promise<boolean> {
  const entries = stores.map((root) => spelled(join(root, 'entries')) + sep);
  const leadsIn = async (path: string) => {
    const target = resolve(dirname(path), (await fs.readlink(path)).replace(/^\\\\\?\\/, ''));
    return STORE_PACKAGES.test(target) || entries.some((root) => spelled(target).startsWith(root));
  };
  // One task per entry at the top, including the packages of a scope. Inspect its own
  // children in order so even a view full of scopes has at most VIEW_READS reads in flight.
  const leadsIntoStore = async (entry: Dirent) => {
    if (ownName(entry.name)) return true;
    const path = join(view, entry.name);
    if (entry.isSymbolicLink()) return leadsIn(path);
    if (!entry.isDirectory() || !entry.name.startsWith('@')) return false;
    for (const child of await fs.readdir(path, { withFileTypes: true }))
      if (!ownName(child.name) && (!child.isSymbolicLink() || !(await leadsIn(join(path, child.name))))) return false;
    return true;
  };
  const items = await fs.readdir(view, { withFileTypes: true });
  for await (const [, valid] of readInOrder(items, leadsIntoStore)) if (!valid) return false;
  return true;
}

/** Where `dir` really is, links resolved; as written when it cannot be read. */
const realFolder = (dir: string) => {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
};

/** The refresh of each view under way (linkTools), by its real path. */
const refreshing = new Map<string, Promise<void>>();

/**
 * Make `tools`' view link to every package of its install, and to nothing else: links missing or leading elsewhere are
 * made again, and links to packages the install no longer has go. Nothing that is not a link is ever replaced or
 * removed (ToolsViewError). Nothing to do for tools in the project. `mayWrite`, when given, is asked just before the
 * first change, once any refresh ahead of this one has ended; it throws to change nothing.
 */
export function linkTools(tools: ToolsLocation, mayWrite?: () => Promise<void>): Promise<void> {
  if (tools.placement === 'project') return Promise.resolve();
  // One refresh of a view at a time in this app, each from what the last left, however its folder is reached.
  const key = spelled(join(realFolder(dirname(tools.view)), basename(tools.view)));
  const next = (refreshing.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => refresh(tools, mayWrite));
  refreshing.set(key, next);
  void next
    .finally(() => {
      if (refreshing.get(key) === next) refreshing.delete(key);
    })
    .catch(() => undefined);
  return next;
}

async function refresh(tools: ToolsLocation, mayWrite?: () => Promise<void>): Promise<void> {
  const { make, remove, scopes } = await differences(tools);
  await mayWrite?.();
  await fs.mkdir(tools.view, { recursive: true });
  for (const name of remove) await unlinkLink(join(tools.view, ...name.split('/')));
  for (const scope of scopes) await fs.mkdir(join(tools.view, scope), { recursive: true });
  for (const [name, target] of make) await makeLink(target, join(tools.view, ...name.split('/')));
  // A scope left with none of the install's packages, and nothing of the project's.
  for (const name of remove) {
    const slash = name.indexOf('/');
    if (slash > 0) await fs.rmdir(join(tools.view, name.slice(0, slash))).catch(() => undefined);
  }
}
