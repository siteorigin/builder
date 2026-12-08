/**
 * The check for updates of a project's own packages (#4632): each one's latest version on the public npm registry,
 * asked a few at a time within one overall budget, and how far it is from the version set up. A package that couldn't
 * be asked about is said so by name, never taken for one that is up to date.
 */
import type { PackageUpdate, PackageUpdateKind, PackageUpdatesCheck, ProjectPackage } from '@shared/api';
import { npmModule } from './manager';
import { lockedName, lockPackages, provenance, type RegistryOverrides } from './package-advisories';
import { fetchRegistryJson, RegistryError, type Fetcher } from './package-registry';
import { releaseLine } from './package-review';
import { isRegistrySpec, sourceAddress } from './packages';

/** Packages asked about at once, at most. */
export const UPDATE_CONCURRENCY = 4;
/** The whole check's time, at most. */
export const UPDATE_BUDGET_MS = 90_000;
/** One package's latest manifest, read no further than this, within this. */
const LATEST_MAX = 512 * 1024;
const LATEST_MS = 15_000;

interface Semver {
  valid(v: string): string | null;
  gt(a: string, b: string): boolean;
  minor(v: string): number;
  prerelease(v: string): ReadonlyArray<string | number> | null;
}

/**
 * How far `latest` is from `installed`, or null when it isn't newer: major when it leaves the line of releases
 * `installed` is on (across a major version, and below 1.0 a minor one, as npm's carets read them, packageDiff alike).
 */
export function updateKind(installed: string, latest: string): PackageUpdateKind | null {
  const semver = npmModule<Semver>('semver');
  if (!semver.valid(installed) || !semver.valid(latest) || !semver.gt(latest, installed)) return null;
  if (releaseLine(installed) !== releaseLine(latest)) return 'major';
  return semver.minor(installed) !== semver.minor(latest) ? 'minor' : 'patch';
}

/** Where a package's releases are told of: its GitHub repository's releases, else its versions on npm's website. */
export function releasesAddress(name: string, repository: unknown): string {
  const source = sourceAddress(repository);
  if (source) {
    const u = new URL(source);
    const [owner, repo] = u.pathname.split('/').filter(Boolean);
    if (u.hostname === 'github.com' && owner && repo) return `https://github.com/${owner}/${repo}/releases`;
  }
  return `https://www.npmjs.com/package/${name}?activeTab=versions`;
}

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * Which of `packages` a check asks about: the project's own, asked for from the registry by version, range or tag,
 * and set up at the version `lock` (package-lock.json) resolves from the public registry's own tarball of it, which npm
 * settings (`overrides`) send to no other registry. A
 * package from anywhere else is never named to the registry, and one whose lock and set-up versions differ is left
 * until the tools are set up again, so an update starts from the version the lock has.
 */
export function updatable(
  packages: readonly ProjectPackage[],
  lock: string | null,
  overrides?: RegistryOverrides
): { asked: ProjectPackage[]; skipped: number } {
  const own = packages.filter((p) => !p.tool);
  let locked: Record<string, unknown> = {};
  try {
    locked = lock ? lockPackages(lock) : {};
  } catch {
    /* none can be told from the lock: none is asked about */
  }
  const asked = own.filter((p) => {
    if (p.installed === null || !isRegistrySpec(p.name, p.wanted)) return false;
    const path = `node_modules/${p.name}`;
    const entry = locked[path];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const e = entry as Record<string, unknown>;
    return lockedName(path, e) === p.name && e.version === p.installed && provenance(e, p.name, overrides) === 'public';
  });
  return { asked, skipped: own.length - asked.length };
}

/**
 * Check `packages` (the project's, as listPackages lists them) for updates: each one's latest version asked of the
 * registry, UPDATE_CONCURRENCY at a time, all within `budgetMs`, stopped early by `signal`. A stop throws; running out of
 * time ends the check with what it has, the rest failed. `now` gives when it ended.
 */
export async function checkUpdates(
  packages: readonly ProjectPackage[],
  lock: string | null,
  {
    overrides,
    fetcher,
    signal,
    budgetMs = UPDATE_BUDGET_MS,
    concurrency = UPDATE_CONCURRENCY,
    now = Date.now
  }: {
    overrides?: RegistryOverrides;
    fetcher?: Fetcher;
    signal?: AbortSignal;
    budgetMs?: number;
    concurrency?: number;
    now?: () => number;
  } = {}
): Promise<PackageUpdatesCheck> {
  const which = updatable(packages, lock, overrides);
  const asked = which.asked;
  let skipped = which.skipped;
  const budget = AbortSignal.timeout(budgetMs);
  const both = signal ? AbortSignal.any([signal, budget]) : budget;
  const updates: PackageUpdate[] = [];
  const failed: PackageUpdatesCheck['failed'] = [];
  let current = 0;
  const queue = [...asked];
  const one = async (p: ProjectPackage) => {
    const manifest = record(
      await fetchRegistryJson(
        `https://registry.npmjs.org/${p.name.replace('/', '%2f')}/latest`,
        { maxBytes: LATEST_MAX, ms: LATEST_MS, what: `latest version of “${p.name}”` },
        fetcher,
        both
      )
    );
    const semver = npmModule<Semver>('semver');
    const latest = typeof manifest.version === 'string' ? manifest.version.slice(0, 100) : null;
    if (!latest || !semver.valid(latest) || manifest.name !== p.name)
      throw new RegistryError(`The npm registry sent a latest version of “${p.name}” Packages can’t read.`, false);
    // A prerelease tagged latest is no update to offer: the package is passed over.
    if (semver.prerelease(latest)?.length) return void skipped++;
    const kind = updateKind(p.installed!, latest);
    if (!kind) return void current++;
    updates.push({ name: p.name, installed: p.installed!, latest, kind, releases: releasesAddress(p.name, manifest.repository) });
  };
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      if (signal?.aborted) return;
      if (budget.aborted) {
        failed.push({ name: p.name, message: 'The check ran out of time before this package was asked about.' });
        continue;
      }
      try {
        await one(p);
      } catch (e) {
        if (signal?.aborted) return;
        failed.push({
          name: p.name,
          message: budget.aborted
            ? 'The check ran out of time before the npm registry answered for this package.'
            : (e as Error)?.message || 'The npm registry couldn’t be reached.'
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, asked.length)) }, worker));
  signal?.throwIfAborted();
  const order = { major: 0, minor: 1, patch: 2 };
  return {
    checkedAt: now(),
    updates: updates.sort((x, y) => order[x.kind] - order[y.kind] || (x.name < y.name ? -1 : 1)),
    current,
    failed: failed.sort((x, y) => (x.name < y.name ? -1 : 1)),
    skipped,
    timedOut: budget.aborted && failed.length > 0
  };
}
