/**
 * Where a project's website tools live (#3819): the one place that answers, for a project, which install serves it,
 * where its writable caches go, and who owns the install while it is set up or cancelled. The preview, read-only
 * staging, builds, the project's own `npm test` and package changes all ask here rather than assuming
 * `<project>/node_modules`, so the tools can later move out of the project (a shared store, tools shipped with the app)
 * without each of them changing.
 *
 * Today every project's tools are its own install, in its own folder, as `npm ci` makes it there. A project with
 * workspaces or packages from its own folders (`file:`, `link:`) keeps that private install wherever the others go,
 * since npm resolves those from the project itself.
 *
 * Nothing here depends on Electron, so it is unit tested directly and the preview's worker can import its types.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';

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
  /** Where the install is kept: in the project's own folder, the only place today. */
  placement: 'project';
  /**
   * Who owns the install while it is set up or cancelled. An install in the project is the project's: it is changed
   * only under the project's own lock claim (a session's `mayWrite` and `whileOwner`), and one being made beside a new
   * project (stageDependencies) is that stage's until it moves in under the same claim.
   */
  owner: 'project';
  /** Vite's cache for this project (VITE_CACHE), never inside the tools. */
  viteCache: string;
}

/** Where `project`'s website tools are. Reads nothing, so every path may ask it. */
export function toolsLocation(project: string): ToolsLocation {
  const modules = join(project, 'node_modules');
  return { project, root: project, modules, bin: join(modules, '.bin'), placement: 'project', owner: 'project', viteCache: join(project, ...VITE_CACHE.split('/')) };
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

/** Which install serves a project: one made from the same lock, for the same platform and architecture, is the same. */
export interface ToolsIdentity {
  /** The digest of the lock, the project's own name in it left out (each new project is named after its folder). */
  lock: string;
  platform: string;
  arch: string;
  /** All three as one key. */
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

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/**
 * The identity of the install `lock` (package-lock.json's text) makes on `platform` and `arch`, or null without a lock
 * that names its packages. Only the project's own name and version are left out: every package's name, version,
 * digest, source and place count, as do the dependencies the project asks for.
 */
export function toolsIdentity(lock: string | null | undefined, platform: string = process.platform, arch: string = process.arch): ToolsIdentity | null {
  const parsed = parse(lock);
  const packages = record(parsed?.packages);
  if (!parsed || !packages) return null;
  const { name: _name, version: _version, ...rest } = parsed;
  const { name: _rootName, version: _rootVersion, ...root } = record(packages['']) ?? {};
  const digest = sha(canonical({ ...rest, packages: { ...packages, '': root } }));
  return { lock: digest, platform, arch, key: sha(`${digest}\0${platform}\0${arch}`) };
}

/** Why a project's tools must be its own install in its own folder. */
export type PrivateInstall = 'workspaces' | 'local-packages';

const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;
/** A package spec npm takes from a folder or file on this computer: `file:`, `link:`, or a path (`~/` too; a bare `~` is a range). */
const LOCAL_SPEC = /^(file:|link:|\.\.?([/\\]|$)|~?[/\\]|[a-z]:[/\\])/i;

/**
 * Whether the project with `packageJson` and `lock` must keep a private install in its own folder, and why: workspaces,
 * or packages from its own folders or files (a `file:` or `link:` dependency, a local tarball, a linked package), which
 * npm resolves from the project. Null when the install could be kept anywhere.
 */
export function privateInstall(packageJson: string | null | undefined, lock: string | null | undefined): PrivateInstall | null {
  const pkg = parse(packageJson);
  const packages = record(parse(lock)?.packages);
  if (pkg?.workspaces !== undefined || record(packages?.[''])?.workspaces !== undefined) return 'workspaces';
  const local = (deps: unknown) => Object.values(record(deps) ?? {}).some((spec) => typeof spec === 'string' && LOCAL_SPEC.test(spec.trim()));
  if (pkg && DEPENDENCY_SECTIONS.some((section) => local(pkg[section]))) return 'local-packages';
  for (const [location, value] of Object.entries(packages ?? {})) {
    const entry = record(value);
    if (location === '' || !entry) continue;
    if (entry.link === true || !location.startsWith('node_modules/') || (typeof entry.resolved === 'string' && entry.resolved.startsWith('file:')) || DEPENDENCY_SECTIONS.some((section) => local(entry[section]))) return 'local-packages';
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
}

/** What the contract says of `project`'s tools, from `files` when given, else read from the project. */
export async function projectTools(project: string, files: ToolsPackageFiles = {}): Promise<ProjectTools> {
  const read = (name: keyof ToolsPackageFiles) => (files[name] !== undefined ? Promise.resolve(files[name] ?? null) : fs.readFile(join(project, name), 'utf8').catch(() => null));
  const [packageJson, lock] = await Promise.all([read('package.json'), read('package-lock.json')]);
  return { ...toolsLocation(project), identity: toolsIdentity(lock), private: privateInstall(packageJson, lock) };
}
