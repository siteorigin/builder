/**
 * The security check of a project's packages (#4632), without `npm audit`, which sends npm the whole dependency tree
 * with the project's own name and settings: only the names and versions package-lock.json resolves from the public npm
 * registry are sent to its bulk advisories endpoint, and nothing else of the project. A package from anywhere else (a
 * private registry, a folder, a Git repository, one of the project's own workspaces) is never named to it, only counted.
 */
import type { PackageAdvisory, AdvisorySeverity, AdvisorySkips } from '@shared/api';
import { packageOf } from '../codecheck';
import { npmModule } from './manager';
import { fetchRegistryJson, registryName, RegistryError, type Fetcher } from './package-registry';

export const ADVISORIES = 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk';
/** The registry's answer, read no further than this. */
const ADVISORIES_MAX = 4 * 1024 * 1024;
const ADVISORIES_MS = 30_000;
/** The most packages named in one check: a lock with more is checked no further, and says so. */
const ADVISORY_PACKAGES_MAX = 5000;

/** Severities, most severe first. */
const SEVERITIES: readonly AdvisorySeverity[] = ['critical', 'high', 'moderate', 'low', 'info'];

/** What a check sends: each public package's versions, by name; and what it leaves out, counted. */
interface AdvisoryQuery {
  packages: Record<string, string[]>;
  skipped: AdvisorySkips;
  /** Packages past ADVISORY_PACKAGES_MAX, left out. */
  over: number;
}

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * A workspace pattern as package.json declares it (`packages/*`, `apps/**`, `!packages/private`), as a test of a
 * folder's path; `**` stands for any number of folders, none included.
 */
function workspacePattern(glob: string): RegExp {
  const parts = glob.replace(/^!/, '').replace(/^\.\//, '').replace(/\/+$/, '').split('/');
  const body = parts
    .map((part, i) => {
      const last = i === parts.length - 1;
      if (part === '**') return last ? '.*' : '(?:[^/]+/)*';
      const one = part
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '[^/]*')
        .replace(/\?/g, '[^/]');
      return last ? one : `${one}/`;
    })
    .join('');
  return new RegExp(`^${body}$`);
}

/** Whether `folder` is one of the workspaces `globs` declare: matched by one, and by none that leaves it out. */
function isWorkspace(folder: string, globs: readonly string[]): boolean {
  let member = false;
  for (const glob of globs) if (workspacePattern(glob).test(folder)) member = !glob.startsWith('!');
  return member;
}

/** A lock entry's path: the package folder it installs, under a `node_modules` folder, by the name it is installed as. */
const INSTALLED = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/;

/**
 * The registries npm settings (each an .npmrc's text: the project's, the author's own) send packages to instead of the
 * public one: every package (`all`), or a scope's. npm can record the public registry's addresses in the lock for a
 * package it fetched from one of these, so the lock alone never says such a package is public.
 */
export interface RegistryOverrides {
  all: boolean;
  scopes: Set<string>;
}

/** Whether `value` names the public registry itself, as npm reads a registry setting. */
function isPublicRegistry(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname === 'registry.npmjs.org' && !u.port && (u.pathname === '/' || u.pathname === '');
  } catch {
    // An address that isn't one (an environment variable npm fills in) may be anywhere.
    return false;
  }
}

/**
 * A key or value of npm's settings as npm reads it (the `ini` format): trimmed, unquoted, an unquoted one cut at a
 * comment, and each `${VAR}` filled in from `env`. Null when a variable isn't set: what npm would read can't be told.
 */
function setting(raw: string, env: NodeJS.ProcessEnv): string | null {
  let v = raw.trim();
  const quoted = /^(['"])(.*)\1$/.exec(v);
  if (quoted) {
    v = quoted[2];
    // A double-quoted one is read as JSON, escapes and all.
    if (quoted[1] === '"')
      try {
        v = String(JSON.parse(`"${quoted[2]}"`));
      } catch {
        /* read as it stands, as npm does */
      }
  } else {
    const comment = v.search(/(?<!\\)[;#]/);
    if (comment !== -1) v = v.slice(0, comment);
  }
  let unset = false;
  v = v.trim().replace(/\$\{([^}]*)\}/g, (_, name: string) => {
    const optional = name.endsWith('?');
    const value = env[optional ? name.slice(0, -1) : name];
    if (value === undefined && !optional) unset = true;
    return value ?? '';
  });
  return unset ? null : v;
}

/**
 * The registries npm settings send packages to instead of the public one (#4632): from each .npmrc's text (`npmrcs`:
 * the project's, the author's own) and the `npm_config_*` variables of `env`, the environment npm runs in. `scope=` makes a scope's registry every
 * unscoped package's too; which source's `scope` npm takes is never guessed, so a scope set anywhere to a registry of
 * its own counts for every package. A setting that can't be read for certain (a variable that isn't set) is taken as
 * sending every package elsewhere.
 */
export function registryOverrides(npmrcs: ReadonlyArray<string | null>, env: NodeJS.ProcessEnv = {}): RegistryOverrides {
  const settings: Array<[string | null, string | null]> = [];
  for (const text of npmrcs)
    for (const raw of (text ?? '').split(/\r\n|\r|\n/)) {
      const line = raw.trim();
      // Comments, and a registry's own settings (`//host/:_authToken=…`), which never choose one.
      if (!line || line.startsWith(';') || line.startsWith('#') || line.startsWith('//')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      settings.push([setting(line.slice(0, eq), env)?.toLowerCase() ?? null, setting(line.slice(eq + 1), env)]);
    }
  // npm reads `_` in a variable's name as `-`, and fills in the variables its value names.
  for (const [k, v] of Object.entries(env))
    if (typeof v === 'string' && /^npm_config_/i.test(k) && !/^npm_config__*\/\//i.test(k))
      settings.push([k.slice('npm_config_'.length).toLowerCase().replace(/_/g, '-'), setting(JSON.stringify(v), env)]);
  const out: RegistryOverrides = { all: false, scopes: new Set() };
  const scopes = new Set<string>();
  for (const [key, value] of settings) {
    if (key === null) {
      // A key npm fills in can be any registry setting.
      out.all = true;
      continue;
    }
    if (key === 'scope') {
      if (value === null) out.all = true;
      else if (value) scopes.add((value.startsWith('@') ? value : `@${value}`).toLowerCase());
    }
    const m = /^(@[^:\s]+:)?registry$/.exec(key);
    if (!m || (value !== null && isPublicRegistry(value))) continue;
    if (m[1]) out.scopes.add(m[1].slice(0, -1));
    else out.all = true;
  }
  if ([...scopes].some((s) => out.scopes.has(s))) out.all = true;
  return out;
}

const NO_OVERRIDES: RegistryOverrides = { all: false, scopes: new Set() };

/**
 * Where a lock entry says `name` (its real name) came from: the public registry only when its `resolved` is that
 * registry's own tarball of `name`, at an address with no credentials or query, and npm settings (`overrides`) send
 * neither every package nor its scope elsewhere. Missing, it can't be told.
 */
export function provenance(
  entry: Record<string, unknown>,
  name: string,
  overrides: RegistryOverrides = NO_OVERRIDES
): keyof AdvisorySkips | 'public' {
  if (entry.link === true) return 'local';
  const resolved = typeof entry.resolved === 'string' ? entry.resolved : null;
  if (resolved === null) return 'unverified';
  if (/^(?:git\+|git:|github:|gitlab:|bitbucket:|gist:|ssh:|git@)/i.test(resolved)) return 'git';
  if (!/^https?:\/\//i.test(resolved)) return 'local';
  let u: URL;
  try {
    u = new URL(resolved);
  } catch {
    return 'unverified';
  }
  if (u.protocol !== 'https:' || u.hostname !== 'registry.npmjs.org') return 'private';
  if (u.port || u.username || u.password || u.search || u.hash) return 'unverified';
  if (!u.pathname.startsWith(`/${name}/-/`)) return 'unverified';
  const scope = name.startsWith('@') ? name.slice(0, name.indexOf('/')).toLowerCase() : null;
  return overrides.all || (scope !== null && overrides.scopes.has(scope)) ? 'private' : 'public';
}

/** The real name a lock entry installed at `path` has: its own `name` (an alias's), else the folder it is installed as. */
export function lockedName(path: string, entry: Record<string, unknown>): string | null {
  const m = INSTALLED.exec(path);
  if (!m) return null;
  return typeof entry.name === 'string' ? entry.name : m[1];
}

/** The `packages` map of a package-lock.json (npm 7's format or later), or a RegistryError saying why there is none. */
export function lockPackages(lock: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(lock);
  } catch {
    throw new RegistryError('package-lock.json can’t be read, so the project’s packages weren’t checked.', false);
  }
  const packages = record(parsed).packages;
  if (!packages || typeof packages !== 'object' || Array.isArray(packages))
    throw new RegistryError(
      'package-lock.json is in an older format that doesn’t list the packages set up. Reinstall the website tools, then check again.',
      false
    );
  return packages as Record<string, unknown>;
}

/**
 * What the security check of `lock` (a package-lock.json) sends: the real name and exact version of every package it
 * resolves from the public registry's own tarballs, nested ones included, each pair once, unless npm settings
 * (`overrides`) send it to another registry. Everything else is counted by where it came from and never named. Throws
 * when the lock can't be read.
 */
export function advisoryQuery(lock: string, overrides: RegistryOverrides = NO_OVERRIDES): AdvisoryQuery {
  const packages = lockPackages(lock);
  const semver = npmModule<{ valid(v: string): string | null }>('semver');
  const skipped: AdvisorySkips = { private: 0, local: 0, git: 0, workspace: 0, unverified: 0 };
  // Folders the lock installs from outside node_modules: the project's own workspaces when its root declares any, else
  // folders it depends on by path. Each is counted once, its link in node_modules with it.
  const folders = new Set(Object.keys(packages).filter((path) => path !== '' && !INSTALLED.test(path)));
  const root = record(packages['']);
  const declared = Array.isArray(root.workspaces) ? root.workspaces : record(root.workspaces).packages;
  const globs = (Array.isArray(declared) ? declared : []).filter((p): p is string => typeof p === 'string');
  for (const folder of folders) skipped[isWorkspace(folder, globs) ? 'workspace' : 'local']++;
  const found = new Map<string, Set<string>>();
  let count = 0;
  let over = 0;
  for (const [path, raw] of Object.entries(packages)) {
    const entry = record(raw);
    const name = lockedName(path, entry);
    if (name === null) continue;
    if (entry.link === true) {
      const target = typeof entry.resolved === 'string' ? entry.resolved : '';
      if (!folders.has(target)) skipped.local++;
      continue;
    }
    const version = typeof entry.version === 'string' ? entry.version : '';
    // Only what the registry can have: a real package name, at an exact version.
    if (packageOf(name) !== name || !registryName(name) || !semver.valid(version)) {
      skipped.unverified++;
      continue;
    }
    const origin = provenance(entry, name, overrides);
    if (origin !== 'public') {
      skipped[origin]++;
      continue;
    }
    const versions = found.get(name) ?? new Set<string>();
    if (versions.has(version)) continue;
    if (count >= ADVISORY_PACKAGES_MAX) {
      over++;
      continue;
    }
    count++;
    versions.add(version);
    found.set(name, versions);
  }
  const out: Record<string, string[]> = {};
  for (const name of [...found.keys()].sort()) out[name] = [...found.get(name)!].sort();
  return { packages: out, skipped, over };
}

const text = (v: unknown, max = 300): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** `v` as a link to an advisory: an `https:` address with no user name or password, or null. */
function advisoryLink(v: unknown): string | null {
  const t = text(v, 2000);
  if (!t) return null;
  try {
    const u = new URL(t);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * The advisories in the registry's answer to `sent` (by name, each a list), for the packages and versions sent
 * alone: anything it says of another package is passed over. Each is matched to the versions sent that its range
 * takes. One it can't read (no severity it names, no range semver reads) is counted in `unreadable`, never shown as
 * about every version. Most severe first, then by name.
 */
export function readAdvisories(answer: unknown, sent: Record<string, string[]>): { advisories: PackageAdvisory[]; unreadable: number } {
  const semver = npmModule<{
    satisfies(v: string, r: string, o?: { includePrerelease?: boolean }): boolean;
    validRange(r: string): string | null;
  }>('semver');
  const out: PackageAdvisory[] = [];
  let unreadable = 0;
  for (const [name, list] of Object.entries(record(answer))) {
    if (!Object.hasOwn(sent, name)) continue;
    if (!Array.isArray(list)) {
      unreadable++;
      continue;
    }
    for (const raw of list.slice(0, 100)) {
      const a = record(raw);
      const severity = text(a.severity, 20)?.toLowerCase() as AdvisorySeverity | undefined;
      const range = text(a.vulnerable_versions, 500);
      if (!severity || !SEVERITIES.includes(severity) || !range || !semver.validRange(range)) {
        unreadable++;
        continue;
      }
      const versions = sent[name].filter((v) => semver.satisfies(v, range, { includePrerelease: true }));
      if (!versions.length) continue;
      const id = typeof a.id === 'number' || typeof a.id === 'string' ? String(a.id).slice(0, 100) : null;
      out.push({ name, versions, severity, title: text(a.title) ?? 'Security advisory', url: advisoryLink(a.url), range, id });
    }
  }
  const rank = (s: AdvisorySeverity) => SEVERITIES.indexOf(s);
  out.sort((x, y) => rank(x.severity) - rank(y.severity) || (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  return { advisories: out, unreadable };
}

/** The most bytes a check's request may be. */
const QUERY_MAX = 1024 * 1024;

/**
 * The advisories the public registry has for `query`'s packages (#4632): one request, with nothing but their names and
 * versions. Nothing is sent for none.
 */
export async function fetchAdvisories(
  query: AdvisoryQuery,
  fetcher?: Fetcher,
  signal?: AbortSignal
): Promise<{ advisories: PackageAdvisory[]; unreadable: number }> {
  if (!Object.keys(query.packages).length) return { advisories: [], unreadable: 0 };
  const body = JSON.stringify(query.packages);
  if (Buffer.byteLength(body) > QUERY_MAX) throw new RegistryError('The project has more packages than one security check sends.', false);
  const answer = await fetchRegistryJson(
    ADVISORIES,
    { maxBytes: ADVISORIES_MAX, ms: ADVISORIES_MS, what: 'security advisories', post: body },
    fetcher,
    signal
  );
  if (!answer || typeof answer !== 'object' || Array.isArray(answer))
    throw new RegistryError('The npm registry sent security advisories Packages can’t read.', false);
  return readAdvisories(answer, query.packages);
}
