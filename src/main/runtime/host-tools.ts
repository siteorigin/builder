/**
 * A host's build tools (#3820): the packages a site with a server needs to be built for Vercel, Netlify or Cloudflare
 * (the starter's vite.config.js imports that host's SvelteKit adapter only for its build), added to a project that
 * lacks them before its first build for that host. A new project carries none of them (#3823); each comes at the
 * version SiteOrigin Builder pins (HOST_TOOL_VERSIONS), as a development dependency. Static websites and the Node.js
 * server need none.
 */
import { HOSTING_PROVIDER_LABELS, type HostingProviderId } from '@shared/hosting';
import { NETWORK_CODES } from './availability';
import { declaredVersion } from './packages';
import { HOST_TOOL_PINS, HOST_TOOL_VERSIONS, PUBLIC_NPM_REGISTRY as PUBLIC_REGISTRY } from '@shared/starter-packages';

/** The packages `provider`'s build of a site with a server needs, or none when it builds with what every project has. */
export const hostToolsOf = (provider: HostingProviderId): readonly string[] =>
  Object.keys((HOST_TOOL_VERSIONS as Partial<Record<HostingProviderId, Record<string, string>>>)[provider] ?? {});

/** Which of `provider`'s build tools `packageJson` declares in none of its sections, in their order. */
export function missingHostTools(packageJson: string | null, provider: HostingProviderId): string[] {
  return hostToolsOf(provider).filter((name) => declaredVersion(packageJson, name) === null);
}

/** One exact SemVer version, as `--save-exact` pins one (semver.org's grammar). */
const EXACT_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/**
 * What npm is asked to install for `names`: each at the exact version `pins` (SiteOrigin Builder's, HOST_TOOL_PINS) gives.
 * Throws when one has no exact version there, which only a broken app package could do.
 */
export function hostToolSpecs(names: readonly string[], pins: Readonly<Record<string, string>> = HOST_TOOL_PINS): string[] {
  return names.map((name) => {
    const version = Object.hasOwn(pins, name) ? pins[name] : undefined;
    if (!version || !EXACT_VERSION.test(version)) throw new Error(`SiteOrigin Builder has no version of ${name} to add.`);
    return `${name}@${version}`;
  });
}

/** The sections of package.json that declare packages, with the one that marks peers optional. */
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta'] as const;

const parsed = (text: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const entries = (pkg: Record<string, unknown>, section: string): Record<string, unknown> => {
  const v = pkg[section];
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
};

/**
 * Why npm's package files for adding `specs` (name@version, from hostToolSpecs) can't be written: one is not in
 * devDependencies at its version (the project's own npm settings can tell npm to save elsewhere, or change nothing),
 * or something the project declared changed or moved, in any section. Null when they are sound.
 */
export function hostToolsResolvedProblem(before: string, after: string, specs: readonly string[]): string | null {
  const had = parsed(before);
  const now = parsed(after);
  if (!had || !now) return 'The project’s package.json can’t be read.';
  const added = new Map(specs.map((spec) => [spec.slice(0, spec.lastIndexOf('@')), spec.slice(spec.lastIndexOf('@') + 1)]));
  for (const [name, version] of added)
    if (entries(now, 'devDependencies')[name] !== version)
      return 'npm didn’t add them to the project’s package files as asked. Check the project’s npm settings (.npmrc).';
  for (const section of SECTIONS) {
    const was = entries(had, section);
    const is = entries(now, section);
    for (const name of new Set([...Object.keys(was), ...Object.keys(is)])) {
      if (section === 'devDependencies' && added.has(name) && !Object.hasOwn(was, name)) continue;
      // npm drops a dependency also declared as an optional one, which wins (npm's own rule): it still installs as before.
      if (
        section === 'dependencies' &&
        !Object.hasOwn(is, name) &&
        Object.hasOwn(entries(had, 'optionalDependencies'), name) &&
        JSON.stringify(entries(now, 'optionalDependencies')[name]) === JSON.stringify(entries(had, 'optionalDependencies')[name])
      )
        continue;
      if (JSON.stringify(was[name]) !== JSON.stringify(is[name]))
        return `npm would also change “${name}”, so nothing was changed. Check the project’s npm settings (.npmrc).`;
    }
  }
  return null;
}

/**
 * Why npm's lock for adding `provider`'s build tools can't be trusted as written, or null. The lock is trusted without
 * the author reviewing it, so every package it adds or changes must come from the public npm registry, as the app's
 * starter's do, with the checksum npm verifies an install against: a registry named in the project's npm settings
 * (.npmrc), which the author never reviews, could otherwise serve other code at the same version.
 */
export function hostToolsLockProblem(provider: HostingProviderId, before: string, after: string): string | null {
  const had = entries(parsed(before) ?? {}, 'packages');
  const now = parsed(after);
  if (!now) return 'npm’s package-lock.json can’t be read.';
  // A lock with no list of its packages (lockfileVersion 1) can't be checked, so it is never trusted unreviewed.
  if (typeof now.lockfileVersion !== 'number' || now.lockfileVersion < 2 || !now.packages || typeof now.packages !== 'object')
    return `npm wrote a package-lock.json of an older kind, which can’t be checked, so the build tools for ${HOSTING_PROVIDER_LABELS[provider]} weren’t added automatically. Add ${hostToolsOf(provider).join(' and ')} to package.json yourself (npm install --save-dev), then review and trust the change when SiteOrigin Builder asks.`;
  for (const [path, entry] of Object.entries(entries(now, 'packages'))) {
    if (!path) continue;
    const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    const was = had[path] as Record<string, unknown> | undefined;
    if (was && was.resolved === e.resolved && was.integrity === e.integrity) continue;
    if (typeof e.resolved !== 'string' || !e.resolved.startsWith(PUBLIC_REGISTRY) || typeof e.integrity !== 'string' || !e.integrity)
      return `npm would get ${path.replace(/^.*node_modules\//, '')} from somewhere other than the public npm registry (the project’s or this computer’s npm settings name another), so the build tools for ${HOSTING_PROVIDER_LABELS[provider]} weren’t added automatically. Add ${hostToolsOf(provider).join(' and ')} to package.json yourself (npm install --save-dev), then review and trust the change when SiteOrigin Builder asks.`;
  }
  return null;
}

/** Whether two lock entries are the same package from the same place. */
const sameEntry = (a: unknown, b: unknown): boolean => {
  const x = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
  const y = (b && typeof b === 'object' ? b : {}) as Record<string, unknown>;
  return x.version === y.version && x.resolved === y.resolved && x.integrity === y.integrity;
};

/**
 * The project's lock (`projectLock`) with every package of `referenceLock` (templates/sveltekit-brochure/host-tools: the
 * starter with every host's tools, resolved together) at a place the project's lock has nothing, for npm to start from
 * when it adds a host's tools (#3823). npm keeps a locked package that still fits and drops the ones nothing needs, so
 * the tools come with the same packages under them as the reference has, whenever they are added, rather than
 * whatever the registry has newest that day (a newer Cloudflare Vite plugin, say, pins a Wrangler of its own, which
 * would be a second copy with its own workerd). A place under a package the project has at another version is left to
 * npm. A lock that can't be read, or holds no list of its packages, is returned as it is.
 */
export function seededHostToolsLock(projectLock: string, referenceLock: string): string {
  const project = parsed(projectLock);
  const reference = parsed(referenceLock);
  if (!project || !reference || typeof project.lockfileVersion !== 'number' || project.lockfileVersion < 2) return projectLock;
  const own = project.packages;
  if (!own || typeof own !== 'object' || Array.isArray(own)) return projectLock;
  const have = own as Record<string, unknown>;
  const theirs = entries(reference, 'packages');
  const seeded: Record<string, unknown> = { ...have };
  for (const [path, entry] of Object.entries(theirs)) {
    if (!path || Object.hasOwn(have, path) || !path.startsWith('node_modules/')) continue;
    // Every package this one sits under, which the project must have as the reference does.
    const parts = path.split('/node_modules/');
    const under = parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/node_modules/'));
    if (under.some((p) => Object.hasOwn(have, p) && !sameEntry(have[p], theirs[p]))) continue;
    seeded[path] = entry;
  }
  return `${JSON.stringify({ ...project, packages: seeded }, null, '\t')}\n`;
}

/** What the author is told when `provider`'s build tools could not be added or set up (`e`, from npm). */
export function hostToolsFailure(provider: HostingProviderId, e: unknown): string {
  const host = HOSTING_PROVIDER_LABELS[provider];
  const code = (e as { code?: unknown } | null)?.code;
  // The project's npm settings ask it to work offline (`offline=true`), and the tools are not in its cache.
  if (code === 'ENOTCACHED')
    return `The build tools for ${host} couldn’t be downloaded, because npm’s settings (the project’s .npmrc, or this computer’s) tell it to work offline. Turn that off, then publish again.`;
  if (typeof code === 'string' && NETWORK_CODES.includes(code))
    return `The build tools for ${host} couldn’t be downloaded (${code}). Check the internet connection, then publish again.`;
  const detail = ((e as Error | null)?.message ?? String(e)).replace(/^Installing dependencies failed \(exit [^)]*\)\.\s*/, '').trim();
  return `The build tools for ${host} couldn’t be added to the project${detail ? `: ${/[.!?]$/.test(detail) ? detail : `${detail}.`}` : '.'} Publish again to retry.`;
}
