import { getHashes } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/** A package `npm ci` fetches: where it goes in the project, and the digest it is fetched (or found in a cache) by. */
export interface LockedPackage {
  location: string;
  integrity?: string;
  /**
   * A binary built for particular CPUs, one of several a tool picks from (a build tool's native part): npm skips such
   * an optional package silently when its fetch fails, and the tool then cannot run. A package bound only to an
   * operating system (macOS's `fsevents`) is an optional extra the tools work without.
   */
  native?: boolean;
}

/** Whether the website tools a project needs are all in the npm caches, so setting them up needs no network. */
export interface ToolsAvailability {
  /** Every package setup installs here is already on this computer: setup downloads nothing. */
  offline: boolean;
  /** How many of those packages would be downloaded (0 when `offline`). */
  missing: number;
  /** How many packages setup installs on this computer. */
  needed: number;
}

/** The C library npm judges this computer's native packages by (Linux only), as the npm in `npmDir` detects it. */
export function npmLibc(npmDir: string): string | undefined {
  if (process.platform !== 'linux') return undefined;
  const { currentEnv } = createRequire(join(npmDir, 'package.json'))('npm-install-checks');
  return currentEnv.libc(process.platform) ?? undefined;
}

/** A platform other than this computer's, for tests; npm judges this computer's own by default. */
export interface Platform {
  os?: string;
  cpu?: string;
  libc?: string;
}

interface IdealNode {
  location: string;
  integrity?: string | null;
  package: { cpu?: unknown };
  isProjectRoot?: boolean;
  isLink?: boolean;
  inBundle?: boolean;
  inert?: boolean;
}

/**
 * The registry packages `npm ci` installs into `dir` on this computer, worked out by the npm that runs the install and
 * the way `npm ci` works them out: its ideal tree from the lock, with optional packages for other platforms (and what
 * only they need) left out. Nothing is written or run: like `npm ci` it never loads the project's `.npm-extension`, and
 * with npm's own defaults it never clones a git dependency or fetches a remote tarball. Offline, a lock that does not
 * settle the tree by itself fails here instead of asking the registry. `cache` is the npm cache folder npm will use.
 */
export async function lockedPackages(npmDir: string, dir: string, platform: Platform = {}, cache?: string): Promise<LockedPackage[]> {
  const npmRequire = createRequire(join(npmDir, 'package.json'));
  const Arborist = npmRequire('@npmcli/arborist');
  const npmVersion: string = npmRequire('./package.json').version;
  const arb = new Arborist({
    path: dir,
    offline: true,
    npmVersion,
    packageLock: true,
    save: false,
    ignoreExtension: true,
    allowGit: 'none',
    allowRemote: 'none',
    ...(cache ? { cache: join(cache, '_cacache') } : {}),
    ...platform
  });
  const tree: { inventory: Map<string, IdealNode> } = await arb.buildIdealTree();
  return [...tree.inventory.values()]
    .filter((n) => !n.isProjectRoot && !n.isLink && !n.inBundle && !n.inert)
    .map((n) => ({ location: n.location, integrity: n.integrity ?? undefined, native: !!n.package.cpu }));
}

/** A package's entry in a lock (`packages` of package-lock.json, or of npm's own record of what it installed). */
export interface LockEntry {
  version?: unknown;
  integrity?: unknown;
  resolved?: unknown;
  patched?: unknown;
  link?: unknown;
  optional?: unknown;
  devOptional?: unknown;
  os?: unknown;
  cpu?: unknown;
  libc?: unknown;
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta'] as const;

const readJson = async (path: string): Promise<Record<string, unknown> | null> => {
  try {
    const value: unknown = JSON.parse(await fs.readFile(path, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** The same dependency list (or other map), whatever order its names are in; none and an empty one are the same. */
const sameDependencies = (a: unknown, b: unknown): boolean => {
  const entries = (v: unknown) =>
    v === undefined || v === null || typeof v === 'object'
      ? JSON.stringify(Object.entries((v ?? {}) as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
      : JSON.stringify(v);
  return entries(a) === entries(b);
};

/** Whether `lock` (a package lock, parsed) is for the dependencies `pkg` (package.json, parsed) asks for, as the lock's own root lists them. */
export function lockAsAsked(pkg: Record<string, unknown> | null, lock: Record<string, unknown> | null): boolean {
  const locked = lock?.packages as Record<string, unknown> | undefined;
  if (!pkg || !locked || typeof locked !== 'object') return false;
  const root = (locked[''] ?? {}) as Record<string, unknown>;
  return DEPENDENCY_FIELDS.every((field) => sameDependencies(pkg[field], root[field]));
}

/**
 * The same package as the lock's: its version, digest and patches, and, for one with no digest (a git commit), where it
 * came from. A digest settles the contents whatever address the lock fetches them from (another registry mirror).
 */
export const samePackage = (installed: LockEntry, locked: LockEntry): boolean =>
  installed.version === locked.version &&
  (installed.integrity ?? null) === (locked.integrity ?? null) &&
  sameDependencies(installed.patched, locked.patched) &&
  (installed.integrity !== undefined || installed.resolved === locked.resolved);

/**
 * Whether the website tools in `dir` (the folder they are installed in, with the package files they were installed
 * from: a project's toolsLocation().root) are a whole install of its lock as it is now, told from npm's own record of what
 * it installed there (`node_modules/.package-lock.json`), with no record of the app's (#3434). npm writes that record
 * last, once every package is in place, and `npm ci` removes it before it removes anything else, so tools an install
 * left part done have none (setup removes it too before it runs npm). The tools pass only when:
 * - the lock is what package.json asks for (the packages it names, as the lock's own root lists them);
 * - every package npm installed is the lock's own (samePackage), and still in place at that version;
 * - every package of the lock npm did not install is optional, and no native tool this computer needs (`native`).
 * A lock with linked packages (workspaces, `file:` folders) is never told this way, nor a node_modules that is a link:
 * those are set up again, as without the record. `npmDir` is the npm that installs the tools.
 */
export async function installedForLock(npmDir: string, dir: string): Promise<boolean> {
  const modules = join(dir, 'node_modules');
  if (
    !(await fs.lstat(modules).then(
      (s) => s.isDirectory(),
      () => false
    ))
  )
    return false;
  // The lock npm installs from: a shrinkwrap when there is one (projectTools).
  const [pkg, shrinkwrap, packageLock, record] = await Promise.all([
    readJson(join(dir, 'package.json')),
    readJson(join(dir, 'npm-shrinkwrap.json')),
    readJson(join(dir, 'package-lock.json')),
    readJson(join(modules, '.package-lock.json'))
  ]);
  const lock = shrinkwrap ?? packageLock;
  const locked = lock?.packages as Record<string, LockEntry> | undefined;
  const installed = record?.packages as Record<string, LockEntry> | undefined;
  if (!pkg || !locked || typeof locked !== 'object' || !installed || typeof installed !== 'object') return false;
  if (!lockAsAsked(pkg, lock)) return false;
  const inModules = (location: string) =>
    location.startsWith('node_modules/') && !location.split('/').some((part) => part === '..' || part === '.' || part === '');
  for (const [location, entry] of Object.entries(locked)) {
    if (location === '') continue;
    if (!entry || typeof entry !== 'object' || entry.link || !inModules(location)) return false;
  }
  for (const [location, entry] of Object.entries(installed)) {
    const want = locked[location];
    if (!want || !entry || typeof entry !== 'object' || entry.link || !samePackage(entry, want)) return false;
  }
  const { checkPlatform } = createRequire(join(npmDir, 'package.json'))('npm-install-checks') as {
    checkPlatform: (target: object, force: boolean, environment: object) => void;
  };
  const libc = npmLibc(npmDir);
  const here = (entry: LockEntry) => {
    try {
      checkPlatform({ os: entry.os, cpu: entry.cpu, libc: entry.libc }, false, {
        os: process.platform,
        cpu: process.arch,
        ...(libc ? { libc } : {})
      });
      return true;
    } catch {
      return false;
    }
  };
  for (const [location, entry] of Object.entries(locked)) {
    if (location === '' || location in installed) continue;
    // Only a package optional on every path to it: one also needed by a dev tool (`devOptional`) is installed with them.
    if (entry.optional !== true) return false;
    if (entry.cpu && here(entry)) return false;
  }
  // Every package npm installed still in place, at its version.
  const manifests = await Promise.all(Object.keys(installed).map((location) => readJson(join(dir, location, 'package.json'))));
  return Object.values(installed).every(
    (entry, i) => manifests[i] !== null && (entry.version === undefined || manifests[i]!.version === entry.version)
  );
}

// The digest npm reads a package from is the strongest one its integrity lists that this Node can compute (ssri's
// `pickAlgorithm`, which drops the others and ranks any it does not know below these).
const PRIORITY = ['md5', 'whirlpool', 'sha1', 'sha224', 'sha256', 'sha384', 'sha512'];
const HASHES = new Set(getHashes());

/**
 * Where an integrity's content lives inside an npm cache (`<cache>/_cacache`, cacache's content-v2 layout), one path
 * per digest of its strongest algorithm. npm installs a locked package from the cache by this digest alone.
 */
export function contentPaths(cache: string, integrity: string): string[] {
  const digests = integrity
    .trim()
    .split(/\s+/)
    .map((s) => /^([a-z0-9]+)-([A-Za-z0-9+/=]+)(\?.*)?$/i.exec(s))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ algorithm: m[1].toLowerCase(), hex: Buffer.from(m[2], 'base64').toString('hex') }))
    .filter((d) => HASHES.has(d.algorithm));
  if (!digests.length) return [];
  const strongest = digests.reduce((best, d) => (PRIORITY.indexOf(d.algorithm) > PRIORITY.indexOf(best.algorithm) ? d : best)).algorithm;
  return digests
    .filter((d) => d.algorithm === strongest && d.hex)
    .map((d) => join(cache, '_cacache', 'content-v2', d.algorithm, d.hex.slice(0, 2), d.hex.slice(2, 4), d.hex.slice(4)));
}

/** Which of the packages are missing from every one of the given npm caches. */
export function cacheCoverage(packages: LockedPackage[], caches: string[]): ToolsAvailability {
  // A package with no integrity cannot be found in a cache: npm asks the registry for it.
  const missing = packages.filter(
    (p) => !p.integrity || !caches.some((c) => contentPaths(c, p.integrity!).some((path) => existsSync(path)))
  ).length;
  return { offline: missing === 0, missing, needed: packages.length };
}

/**
 * npm failures that mean the registry could not be reached: offline, no DNS, a refused, dropped or stalled connection
 * (npm reports a stalled request as `EIDLETIMEOUT`, or as `FETCH_ERROR` with "network timeout").
 */
export const NETWORK_CODES = [
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
  'EIDLETIMEOUT',
  'FETCH_ERROR',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'ECONNABORTED'
];

/**
 * Of the native tools among the packages, those npm has not put into the project: an optional package it could not
 * fetch is skipped without failing the install, and a build tool without its native part does not run.
 */
export function nativeNotInstalled(dir: string, packages: LockedPackage[]): LockedPackage[] {
  return packages.filter((p) => p.native && !existsSync(join(dir, p.location, 'package.json')));
}

/** The error code npm printed for a failed run (`npm error code ENOTFOUND`), if it printed one. */
export function npmErrorCode(stderr: string): string | undefined {
  return /^npm (?:error|ERR!) code (\S+)/m.exec(stderr)?.[1];
}

/** Setting up the website tools needed a download, and the registry could not be reached. */
export class ToolsDownloadError extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message);
    this.name = 'ToolsDownloadError';
  }
}
