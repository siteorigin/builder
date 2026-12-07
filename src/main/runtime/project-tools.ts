/**
 * Where a project's website tools live (#3819): the one place that answers, for a project, which install serves it,
 * where its writable caches go, and who owns the install while it is set up or cancelled. The preview, read-only
 * staging, builds, the project's own `npm test` and package changes all ask here rather than assuming
 * `<project>/node_modules`, so the tools can later move out of the project (a shared store, tools shipped with the app)
 * without each of them changing.
 *
 * By default a project's tools are its own install, in its own folder, as `npm ci` makes it there. An install kept
 * outside the project (placeTools: the shared store, #3826) serves it through a folder of links of its own, its view
 * (tools-view.ts), and is the project's to use, never to change. A project with workspaces or packages from its own
 * folders (`file:`, `link:`) keeps a private install wherever the others go, since npm resolves those from the project
 * itself.
 *
 * Nothing here depends on Electron, so it is unit tested directly and the preview's worker can import its types.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Vite's cache, relative to the project it runs for: never inside the tools, so it stays the project's wherever they
 * are, and in the preview's own output folder, which no cloud drive syncs, no export carries and the preview may serve
 * (the optimized dependencies the browser loads).
 */
export const VITE_CACHE = '.svelte-kit/cache/vite';

/** Where a project's website tools are, and what owns them. */
export interface ToolsLocation {
  /** The project the tools serve: its package files and source, and the folder its tools run in. */
  project: string;
  /** The folder the tools are installed into, holding the package files npm installs from: what packages resolve from. */
  root: string;
  /** The installed packages, `<root>/node_modules`. */
  modules: string;
  /** The installed packages' commands, which a script of the project runs by name. */
  bin: string;
  /** Where the install is kept: in the project's own folder, or outside it (placeTools). */
  placement: 'project' | 'external';
  /**
   * Who may change the install. An install in the project is the project's: it is changed only under the project's own
   * lock claim (a session's `mayWrite` and `whileOwner`), and one being made beside a new project (stageDependencies) is
   * that stage's until it moves in under the same claim. One outside it is never the project's to change: nothing a
   * project does (a setup, a repair, its marker) installs, unmarks or removes anything of it.
   */
  owner: 'project' | 'external';
  /**
   * The project's `node_modules`, where its config, its code and the tools running for it find its packages: the
   * install's own when it is in the project; for one outside it, a folder of the project's own that links to each of
   * the install's packages (tools-view.ts), so what tools write there stays the project's.
   */
  view: string;
  /** Vite's cache for this project (VITE_CACHE), never inside the tools. */
  viteCache: string;
}

/**
 * The projects, and private copies of them, served by an install outside them (placeTools), by folder: each placement
 * in force until released, the latest serving.
 */
const placed = new Map<string, Array<{ root: string }>>();
const placeKey = (dir: string) => (process.platform === 'win32' ? resolve(dir).toLowerCase() : resolve(dir));

/** Whether `path` is `dir` or inside it, both absolute: a folder named `..tools` in it is inside. */
function within(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Serve `dir` (a project, or a private copy of one) from the install at `root`, a folder outside it holding the package
 * files the install was made from and its `node_modules`, until the release this returns is called. What the shared
 * store (#3826) will say of a project it serves; a copy of such a project (a read-only preview's, a build's) is served
 * from the same install while it is used. Placed again before that, the latest placement serves until released, and
 * then the one before it again.
 */
export function placeTools(dir: string, root: string): () => void {
  const at = resolve(root);
  if (within(resolve(dir), at)) throw new Error('Website tools kept outside a project must be outside its folder.');
  const entry = { root: at };
  const key = placeKey(dir);
  placed.set(key, [...(placed.get(key) ?? []), entry]);
  return () => {
    const left = (placed.get(key) ?? []).filter((e) => e !== entry);
    if (left.length) placed.set(key, left);
    else placed.delete(key);
  };
}

/** How many placements (placeTools) of projects, or private copies of them, are on the install at `root` now. */
export function toolsUses(root: string): number {
  const at = placeKey(root);
  let uses = 0;
  for (const entries of placed.values()) uses += entries.filter((e) => placeKey(e.root) === at).length;
  return uses;
}

/** Where `project`'s website tools are. Reads nothing, so every path may ask it. */
export function toolsLocation(project: string): ToolsLocation {
  const view = join(project, 'node_modules');
  const viteCache = join(project, ...VITE_CACHE.split('/'));
  const external = placed.get(placeKey(project))?.at(-1);
  if (!external)
    return { project, root: project, modules: view, bin: join(view, '.bin'), placement: 'project', owner: 'project', view, viteCache };
  const modules = join(external.root, 'node_modules');
  return { project, root: external.root, modules, bin: join(modules, '.bin'), placement: 'external', owner: 'external', view, viteCache };
}

/**
 * What a process that runs a project's tools (the preview's server, a build) is told of them, as it is sent to it.
 * `viteCache` is relative to the project, as Vite resolves its `cacheDir` from its root: the worker runs from the
 * project's real path, which may be spelled otherwise than the editor's.
 */
export interface ToolsRun {
  root: string;
  viteCache: string;
}

/** What the process running `project`'s tools is told of them. */
export function toolsRun(project: string): ToolsRun {
  return { root: toolsLocation(project).root, viteCache: VITE_CACHE };
}

/** A computer, as npm picks the packages a lock installs on it: on Linux, also by its C library. */
export interface ToolsMachine {
  platform: string;
  arch: string;
  libc?: string;
}

/** Which install serves a project: one made from the same lock, for the same kind of computer, is the same. */
export interface ToolsIdentity {
  /** The digest of the lock, the project's own name and version in it left out (each new project is named after its folder). */
  lock: string;
  platform: string;
  arch: string;
  /** The C library npm picked native packages for, on Linux. */
  libc?: string;
  /** All of them as one key. */
  key: string;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** `value` as JSON with every object's keys in order, so the same lock written in another order is the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

const parse = (text: string | null | undefined): Record<string, unknown> | null => {
  if (typeof text !== 'string') return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const HERE: ToolsMachine = { platform: process.platform, arch: process.arch };

/**
 * The identity of the install `lock` (the lock's text) makes on `machine`, or null without a lock that names its
 * packages and what the project itself asks for (its root entry). Only the project's own name and version are left
 * out: every package's name, version, digest, source and place count, as do the dependencies the project asks for.
 */
export function toolsIdentity(lock: string | null | undefined, machine: ToolsMachine = HERE): ToolsIdentity | null {
  const parsed = parse(lock);
  const packages = record(parsed?.packages);
  const rootEntry = record(packages?.['']);
  if (!parsed || !packages || !rootEntry) return null;
  const { name: _name, version: _version, ...rest } = parsed;
  const { name: _rootName, version: _rootVersion, ...root } = rootEntry;
  const digest = sha(canonical({ ...rest, packages: { ...packages, '': root } }));
  const { platform, arch, libc } = machine;
  return { lock: digest, platform, arch, ...(libc ? { libc } : {}), key: sha(`${digest}\0${platform}\0${arch}\0${libc ?? ''}`) };
}

/** Why a project's tools must be its own install in its own folder. */
export type PrivateInstall = 'workspaces' | 'local-packages';

const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;
/**
 * A package spec npm takes from a folder or file on this computer: `file:`, `link:`, a local Git repository, a path
 * (`~/` too; a bare `~` is a range), or a tarball named by its file alone (`vendor.tgz`). `workspace:` is another
 * package manager's, and a project with it is kept to itself all the same.
 */
const LOCAL_SPEC = /^(file:|link:|git\+file:|workspace:|\.\.?([/\\]|$)|~?[/\\]|[a-z]:[/\\])/i;
/** A protocol (`npm:`, `https:`, `git+ssh:`), never a Windows drive letter. */
const PROTOCOL = /^[a-z][a-z0-9+.-]+:/i;
// A tarball's bare name has no folder in it: `owner/repo.tgz` is a GitHub shorthand.
const localSpec = (spec: string) =>
  LOCAL_SPEC.test(spec) || (!PROTOCOL.test(spec) && !/[/\\]/.test(spec) && /\.(tgz|tar\.gz|tar)$/i.test(spec));

/** Whether any spec in `value` (a dependency list, or overrides at any depth) is a local one. */
function hasLocal(value: unknown): boolean {
  if (typeof value === 'string') return localSpec(value.trim());
  const map = record(value);
  return !!map && Object.values(map).some(hasLocal);
}

/**
 * Whether the project with `packageJson` and `lock` must keep a private install in its own folder, and why: workspaces,
 * or packages from its own folders or files (a `file:` or `link:` dependency or override, a local tarball or Git
 * repository, a linked package), which npm resolves from the project. Null when the install could be kept anywhere.
 */
export function privateInstall(packageJson: string | null | undefined, lock: string | null | undefined): PrivateInstall | null {
  const pkg = parse(packageJson);
  const packages = record(parse(lock)?.packages);
  if (pkg?.workspaces !== undefined || record(packages?.[''])?.workspaces !== undefined) return 'workspaces';
  if (pkg && (DEPENDENCY_SECTIONS.some((section) => hasLocal(pkg[section])) || hasLocal(pkg.overrides))) return 'local-packages';
  for (const [location, value] of Object.entries(packages ?? {})) {
    const entry = record(value);
    if (!entry) continue;
    if (DEPENDENCY_SECTIONS.some((section) => hasLocal(entry[section]))) return 'local-packages';
    if (location === '') continue;
    const resolved = typeof entry.resolved === 'string' ? entry.resolved.trim() : null;
    // A place outside node_modules is a folder of the project's own; a source with no protocol is a path.
    if (
      entry.link === true ||
      !location.startsWith('node_modules/') ||
      (resolved !== null && (localSpec(resolved) || !PROTOCOL.test(resolved)))
    )
      return 'local-packages';
  }
  return null;
}

/** Everything the contract says of a project's tools: where they are, which install serves it, and whether it must stay private. */
export interface ProjectTools extends ToolsLocation {
  /** Null without a lock that names its packages: such an install is never anyone else's. */
  identity: ToolsIdentity | null;
  /** Why the install must stay in the project, or null when it could be kept anywhere. */
  private: PrivateInstall | null;
}

/** The package files of a project as already read, so the contract need not read them again. */
export interface ToolsPackageFiles {
  'package.json'?: string | null;
  'package-lock.json'?: string | null;
  /** npm's other lock, which it installs from in place of package-lock.json when a project has one. */
  'npm-shrinkwrap.json'?: string | null;
}

/** What the contract says of `project`'s tools on `machine`, from `files` when given, else read from the project. */
export async function projectTools(project: string, files: ToolsPackageFiles = {}, machine: ToolsMachine = HERE): Promise<ProjectTools> {
  const read = (name: keyof ToolsPackageFiles) =>
    files[name] !== undefined ? Promise.resolve(files[name] ?? null) : fs.readFile(join(project, name), 'utf8').catch(() => null);
  const [packageJson, packageLock, shrinkwrap] = await Promise.all([
    read('package.json'),
    read('package-lock.json'),
    read('npm-shrinkwrap.json')
  ]);
  const lock = shrinkwrap ?? packageLock;
  return { ...toolsLocation(project), identity: toolsIdentity(lock, machine), private: privateInstall(packageJson, lock) };
}
