/**
 * A project's own npm packages (#1480): the ones its package.json declares, as Project health lists them, and what a
 * change to them asks of npm. Only packages from the npm registry are added, by name with an optional version, range
 * or tag; the website's own tools (WEBSITE_TOOL_PACKAGES: the starter's, and a host's build tools once added) are
 * listed but never changed here.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { ProjectPackage } from '@shared/api';
import { PACKAGE_SECTIONS, packageOf } from '../codecheck';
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

/**
 * The packages `packageJson` (the project's in `dir`) declares, each with the version set up in its website tools, or
 * null when it is not set up there. The project's own come first, by name, then the website's tools.
 */
export async function listPackages(dir: string, packageJson: string | null): Promise<ProjectPackage[]> {
  const deps = sections(packageJson);
  const list: ProjectPackage[] = [];
  const { modules } = toolsLocation(dir);
  for (const section of PACKAGE_SECTIONS)
    for (const [name, wanted] of Object.entries(deps[section] ?? {})) {
      // A name npm would never install (one that climbs out of node_modules, say) is not looked for there.
      if (packageOf(name) !== name || list.some((p) => p.name === name)) continue;
      const installed = await fs
        .readFile(join(modules, name, 'package.json'), 'utf8')
        .then((t) => (JSON.parse(t) as { version?: unknown }).version)
        .catch(() => null);
      list.push({
        name,
        wanted: typeof wanted === 'string' ? wanted : '',
        section,
        installed: typeof installed === 'string' ? installed : null,
        tool: WEBSITE_TOOL_PACKAGES.has(name)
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
