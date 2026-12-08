/**
 * A project's own npm packages (#1480): the ones its package.json declares, as Project health lists them, and what a
 * change to them asks of npm. Only packages from the npm registry are added, by name with an optional version, range
 * or tag; the website's own tools (WEBSITE_TOOL_PACKAGES: the starter's, and a host's build tools once added) are
 * listed but never changed here.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { PackageWarning, ProjectPackage } from '@shared/api';
import { declaredPackages, PACKAGE_SECTIONS, packageOf } from '../codecheck';
import { NETWORK_CODES } from './availability';
import { NPM_STALLED } from './npm-run';
import { npmModule } from './manager';
import { toolsLocation } from './project-tools';
import { HOST_TOOL_PINS, STARTER_PACKAGES, WEBSITE_TOOL_PACKAGES } from '@shared/starter-packages';

export { STARTER_PACKAGES, WEBSITE_TOOL_PACKAGES };

type Section = ProjectPackage['section'];

/** A package.json's sections of packages, by name; empty when it can't be read. */
function sections(packageJson: string | null): Partial<Record<Section, Record<string, unknown>>> {
  let pkg: unknown;
  try {
    pkg = packageJson ? JSON.parse(packageJson) : null;
  } catch {
    return {};
  }
  const out: Partial<Record<Section, Record<string, unknown>>> = {};
  if (!pkg || typeof pkg !== 'object') return out;
  for (const section of PACKAGE_SECTIONS) {
    const deps = (pkg as Record<string, unknown>)[section];
    if (deps && typeof deps === 'object' && !Array.isArray(deps)) out[section] = deps as Record<string, unknown>;
  }
  return out;
}

/** Where npm counts a package named in several sections: an optional one is also listed as a dependency (npm's own order). */
const SECTION_ORDER: readonly Section[] = ['devDependencies', 'optionalDependencies', 'dependencies', 'peerDependencies'];
/** The section of package.json that declares `name`, as npm counts it, or null when none does. */
const sectionOf = (deps: ReturnType<typeof sections>, name: string): Section | null =>
  SECTION_ORDER.find((s) => !!deps[s] && Object.hasOwn(deps[s]!, name)) ?? null;

/** What a package's own package.json says, as far as Packages reads it (#4631). */
interface Manifest {
  version?: unknown;
  description?: unknown;
  license?: unknown;
  homepage?: unknown;
  repository?: unknown;
  scripts?: unknown;
  engines?: unknown;
  peerDependencies?: unknown;
  peerDependenciesMeta?: unknown;
  gypfile?: unknown;
}

interface Semver {
  satisfies(version: string, range: string, opts?: { includePrerelease?: boolean; loose?: boolean }): boolean;
  validRange(range: string, opts?: { loose?: boolean }): string | null;
  valid(version: string, opts?: { loose?: boolean }): string | null;
}

/** The scripts npm runs as a package is installed, which SiteOrigin Builder never lets it run (`--ignore-scripts`). */
export const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall'] as const;

const text = (v: unknown, max = 500): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** `v` as an `https:` web address, or null: never anything a link should not open. */
export function webAddress(v: unknown): string | null {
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
 * Where a package's source is, from its `repository` (`git+https://github.com/a/b.git`, `github:a/b`, `a/b`, or an
 * object with a `url`), as an `https:` web address, or null.
 */
export function sourceAddress(repository: unknown): string | null {
  const raw = text(typeof repository === 'object' && repository ? (repository as { url?: unknown }).url : repository, 2000);
  if (!raw) return null;
  const shorthand = /^(?:(github|gitlab|bitbucket):)?([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(raw);
  if (shorthand) {
    const host = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' }[shorthand[1] ?? 'github']!;
    return `https://${host}/${shorthand[2]}/${shorthand[3]}`;
  }
  const url = raw
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^ssh:\/\/git@/, 'https://')
    .replace(/^git@([^:/]+):/, 'https://$1/')
    .replace(/\.git$/, '');
  return webAddress(url);
}

/** A package's license, from `license` (a string, or the older `{ type }`). */
export const licenseOf = (license: unknown): string | null =>
  text(typeof license === 'object' && license ? (license as { type?: unknown }).type : license, 200);

/** Whether a package's `scripts` asks npm to run any install script. */
export const hasInstallScripts = (scripts: unknown): boolean =>
  !!scripts && typeof scripts === 'object' && INSTALL_SCRIPTS.some((k) => text((scripts as Record<string, unknown>)[k]) !== null);

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * What may stop `manifest` (a package set up in the project) working (#4631): each package it needs alongside it (its
 * required peers, and its optional ones that are there) missing or at a version its range doesn't take, as `installed`
 * finds them set up, and a Node.js (`node`, the one the website tools run on) its `engines.node` doesn't take. A range
 * semver can't read is passed over, never warned of.
 */
export function packageWarnings(
  manifest: Manifest,
  installed: (name: string) => string | null,
  node: string,
  semver: Semver
): PackageWarning[] {
  const warnings: PackageWarning[] = [];
  const meta = record(manifest.peerDependenciesMeta);
  for (const [peer, range] of Object.entries(record(manifest.peerDependencies))) {
    if (typeof range !== 'string' || packageOf(peer) !== peer) continue;
    const have = installed(peer);
    if (have === null) {
      if (record(meta[peer]).optional !== true) warnings.push({ kind: 'peer', peer, wants: range, installed: null });
      continue;
    }
    // As npm itself checks a peer (Arborist's dep-valid): loosely, any version for `*`, a prerelease only when named.
    const loose = { loose: true };
    if (range.trim() === '' || range.trim() === '*' || !semver.validRange(range, loose) || !semver.valid(have, loose)) continue;
    if (!semver.satisfies(have, range, loose)) warnings.push({ kind: 'peer', peer, wants: range, installed: have });
  }
  const engine = record(manifest.engines).node;
  if (typeof engine === 'string' && semver.validRange(engine) && !semver.satisfies(node, engine, { includePrerelease: true }))
    warnings.push({ kind: 'engines', wants: engine, node });
  return warnings;
}

/**
 * The packages `packageJson` (the project's in `dir`) declares, each with the version set up in its website tools, or
 * null when it is not set up there, and what that version says of itself and may need (#4631), read from the tools
 * alone. The project's own come first, by name, then the website's tools.
 */
export async function listPackages(dir: string, packageJson: string | null, node = process.versions.node): Promise<ProjectPackage[]> {
  const deps = sections(packageJson);
  const list: ProjectPackage[] = [];
  const { modules } = toolsLocation(dir);
  // Each package's manifest is read once, a peer's too (hoisted beside the packages that need it).
  const read = new Map<string, Promise<Manifest | null>>();
  const manifest = (name: string) => {
    let got = read.get(name);
    if (!got) {
      got = fs
        .readFile(join(modules, name, 'package.json'), 'utf8')
        .then((t) => record(JSON.parse(t)) as Manifest)
        .catch(() => null);
      read.set(name, got);
    }
    return got;
  };
  const versionOf = (m: Manifest | null) => (typeof m?.version === 'string' ? m.version : null);
  // npm runs `node-gyp rebuild` for a package with a binding.gyp and no install script of its own, unless it opts out.
  const nativeBuild = (name: string, m: Manifest) =>
    m.gypfile === true ||
    (m.gypfile !== false &&
      fs.access(join(modules, name, 'binding.gyp')).then(
        () => true,
        () => false
      ));
  const semver = npmModule<Semver>('semver');
  for (const section of PACKAGE_SECTIONS)
    for (const [name, wanted] of Object.entries(deps[section] ?? {})) {
      // A name npm would never install (one that climbs out of node_modules, say) is not looked for there.
      if (packageOf(name) !== name || list.some((p) => p.name === name)) continue;
      const m = await manifest(name);
      const installed = versionOf(m);
      const peers = new Map<string, string | null>();
      for (const peer of Object.keys(record(m?.peerDependencies)))
        if (packageOf(peer) === peer) peers.set(peer, versionOf(await manifest(peer)));
      list.push({
        name,
        wanted: typeof wanted === 'string' ? wanted : '',
        section,
        installed,
        tool: WEBSITE_TOOL_PACKAGES.has(name),
        description: m ? text(m.description) : null,
        license: m ? licenseOf(m.license) : null,
        homepage: m ? webAddress(m.homepage) : null,
        repository: m ? sourceAddress(m.repository) : null,
        installScripts: !!m && (hasInstallScripts(m.scripts) || (await nativeBuild(name, m))),
        warnings: m && installed ? packageWarnings(m, (peer) => peers.get(peer) ?? null, node, semver) : []
      });
    }
  return list.sort((a, b) => Number(a.tool) - Number(b.tool) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The version (or range) `packageJson` asks for of `name`, or null when it does not declare it. */
export function declaredVersion(packageJson: string | null, name: string): string | null {
  const deps = sections(packageJson);
  const section = sectionOf(deps, name);
  const wanted = section ? deps[section]![name] : null;
  return typeof wanted === 'string' ? wanted : null;
}

/**
 * Where `packageJson` keeps `name`: its section, and whether a peer is optional (`peerDependencies?`), or null when it
 * does not declare it. An update leaves this as it was.
 */
export function placeOf(packageJson: string | null, name: string): string | null {
  const section = sectionOf(sections(packageJson), name);
  if (!section) return null;
  let optional = false;
  try {
    const meta = (JSON.parse(packageJson ?? '') as { peerDependenciesMeta?: Record<string, { optional?: unknown } | undefined> })
      .peerDependenciesMeta;
    optional =
      section === 'peerDependencies' && !!meta && typeof meta === 'object' && Object.hasOwn(meta, name) && meta[name]?.optional === true;
  } catch {
    /* unread, as sections() has it */
  }
  return optional ? `${section}?` : section;
}

/** What npm is asked to do for one change to a project's packages, or why the change is refused. */
export type PackageRequest =
  | { ok: true; verb: 'add' | 'update' | 'remove'; name: string; command: 'install' | 'uninstall'; options: string[]; spec: string }
  | { ok: false; message: string };

interface ParsedSpec {
  type: string;
  name?: string | null;
  rawSpec: string;
}

const EXAMPLE = 'such as zod or zod@4.1.0';

/** `spec` as npm reads it, when it names a package from the registry by a valid name (a version, range or tag), else null. */
function registrySpec(spec: string): ParsedSpec | null {
  if (spec.length > 256) return null;
  let parsed: ParsedSpec;
  try {
    parsed = npmModule<(spec: string) => ParsedSpec>('npm-package-arg')(spec);
  } catch {
    return null;
  }
  const name = parsed.name ?? '';
  if (!['range', 'version', 'tag'].includes(parsed.type) || !name || packageOf(name) !== name) return null;
  return npmModule<(n: string) => { validForOldPackages: boolean }>('validate-npm-package-name')(name).validForOldPackages ? parsed : null;
}

/**
 * Whether package.json's `wanted` for `name` asks the registry for it by version, range or tag: an alias
 * (`npm:other@1`), a folder, a tarball or a Git address has no latest version there to update to.
 */
export const isRegistrySpec = (name: string, wanted: string): boolean => registrySpec(`${name}@${wanted}`) !== null;

/**
 * What npm is asked to do for `change` (from the editor, so checked as it comes) to the packages `packageJson`
 * declares: install a registry package, by name with an optional version, range or tag, keeping one the project has
 * in its section of package.json and pinning the version it gets; or uninstall one the project declares.
 */
export function packageRequest(change: unknown, packageJson: string | null): PackageRequest {
  const deps = sections(packageJson);
  const own = (name: string) =>
    STARTER_PACKAGES.has(name)
      ? `“${name}” is one of the website’s own tools, which SiteOrigin Builder keeps at the version the site was made with.`
      : Object.hasOwn(HOST_TOOL_PINS, name)
        ? `“${name}” is one of the website’s own tools, which SiteOrigin Builder adds at the version it needs the first time the site is published to its host.`
        : null;
  const c = (change && typeof change === 'object' ? change : {}) as Partial<Record<'add' | 'remove', unknown>>;
  if (typeof c.add === 'string') {
    const raw = c.add.trim();
    if (!raw) return { ok: false, message: `Type the name of a package, ${EXAMPLE}.` };
    const parsed = registrySpec(raw);
    const version = parsed?.rawSpec.trim() ?? '';
    const spec = parsed?.name ? (version && version !== '*' ? `${parsed.name}@${version}` : parsed.name) : '';
    // What npm is given is checked as npm will read it, not only as it was typed (`demo@ .` would be `demo@.`, a folder).
    const given = spec ? registrySpec(spec) : null;
    if (!parsed?.name || given?.name !== parsed.name)
      return { ok: false, message: `“${raw}” isn’t a package from npm. Type a package’s name, with a version if you like, ${EXAMPLE}.` };
    const name = parsed.name;
    const refused = own(name);
    if (refused) return { ok: false, message: refused };
    const section = sectionOf(deps, name);
    // A new package is a dependency. One the project has stays where package.json keeps it (an optional peer stays an
    // optional peer), as npm keeps it when told no section; its save options can't be combined.
    return {
      ok: true,
      verb: section ? 'update' : 'add',
      name,
      command: 'install',
      options: ['--save-exact', ...(section ? [] : ['--save-prod'])],
      spec
    };
  }
  if (typeof c.remove === 'string') {
    const name = c.remove;
    const refused = own(name);
    if (refused) return { ok: false, message: refused };
    if (packageOf(name) !== name || !sectionOf(deps, name))
      return { ok: false, message: `The project doesn’t have the package “${name}”.` };
    return { ok: true, verb: 'remove', name, command: 'uninstall', options: [], spec: name };
  }
  return { ok: false, message: `Type the name of a package, ${EXAMPLE}.` };
}

/** What to tell the author when npm could not work out a change (`e`, from resolvePackageFiles). */
export function packageFailure(req: Extract<PackageRequest, { ok: true }>, e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  const detail = ((e as Error | null)?.message ?? String(e)).replace(/^Installing dependencies failed \(exit [^)]*\)\.\s*/, '').trim();
  if (code === 'E404') return `npm has no package called “${req.name}”. Check its name, then try again.`;
  if (code === 'ETARGET')
    return `“${req.name}” has no version that matches “${req.spec.slice(req.name.length + 1)}”. Check the version, or leave it out to get the latest.`;
  if (code === NPM_STALLED)
    return `npm stopped making progress while it worked out the change, so it was stopped. Check the internet connection, then try again.`;
  if (typeof code === 'string' && NETWORK_CODES.includes(code))
    return `The npm registry couldn’t be reached (${code}). Check the internet connection, then try again.`;
  if (code === 'ERESOLVE') return `“${req.name}” doesn’t fit with the project’s other packages: ${detail}`;
  return `npm couldn’t ${req.verb} “${req.name}”${detail ? `: ${detail}` : '.'}`;
}

/** One package npm is asked to change. */
export type PackageAsk = Extract<PackageRequest, { ok: true }>;

/** The most packages one batch update names (#4632). */
const UPDATE_MAX = 500;

/**
 * What npm is asked to do for `change` (packageRequest), or for `{ update: [...] }` (#4632): the project's own
 * packages named (never a website tool), each updated to the exact version given (`zod@4.1.0`), where package.json
 * keeps it, as one change (`batch`). Or why the change is refused.
 */
export function packageAsks(
  change: unknown,
  packageJson: string | null
): { ok: true; reqs: PackageAsk[]; batch: boolean } | { ok: false; message: string } {
  const update = change && typeof change === 'object' ? (change as { update?: unknown }).update : undefined;
  if (update !== undefined) {
    if (!Array.isArray(update) || !update.length || update.length > UPDATE_MAX || update.some((u) => typeof u !== 'string'))
      return { ok: false, message: 'Choose the packages to update.' };
    const reqs: PackageAsk[] = [];
    for (const spec of update as string[]) {
      const req = packageRequest({ add: spec }, packageJson);
      if (!req.ok) return req;
      // An exact version, as the check found it: never a range or tag npm could settle another way.
      if (registrySpec(req.spec)?.type !== 'version')
        return { ok: false, message: `“${spec.slice(0, 100)}” names no exact version to update to.` };
      const wanted = declaredVersion(packageJson, req.name) ?? '';
      // Only a package the project has, asked of the registry by version, range or tag, each once.
      if (req.verb !== 'update' || !isRegistrySpec(req.name, wanted))
        return { ok: false, message: `“${req.name}” isn’t one of the project’s packages from npm, so it can’t be updated here.` };
      if (reqs.some((r) => r.name === req.name)) return { ok: false, message: `“${req.name}” is named twice.` };
      reqs.push(req);
    }
    return { ok: true, reqs, batch: true };
  }
  const req = packageRequest(change, packageJson);
  return req.ok ? { ok: true, reqs: [req], batch: false } : req;
}

/** What to tell the author when npm could not work out an update of several packages (`e`, from resolvePackageFiles, #4632). */
export function batchFailure(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  const detail = ((e as Error | null)?.message ?? String(e)).replace(/^Installing dependencies failed \(exit [^)]*\)\.\s*/, '').trim();
  if (code === NPM_STALLED)
    return `npm stopped making progress while it worked out the change, so it was stopped. Check the internet connection, then try again.`;
  if (typeof code === 'string' && NETWORK_CODES.includes(code))
    return `The npm registry couldn’t be reached (${code}). Check the internet connection, then try again.`;
  if (code === 'ERESOLVE') return `The versions chosen don’t fit with the project’s packages: ${detail}`;
  return `npm couldn’t update the project’s packages${detail ? `: ${detail}` : '.'}`;
}
