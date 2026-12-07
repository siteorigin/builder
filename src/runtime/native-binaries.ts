/**
 * The native binaries a preview start loads before Vite's JavaScript (#3439). Importing Vite loads two: Rolldown's
 * binding, then the file watcher's fsevents (macOS). On macOS the first load of a binary waits on the system's security
 * check of it (syspolicyd), which for a file npm has just written takes a few hundred milliseconds, and which, stuck,
 * never ends. Loaded first, as a step of their own, a start held up there says so, apart from loading Vite.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** What the binaries are looked for in: these packages' optional dependencies, each a dependency of the one before. */
const OWNERS = ['vite', 'rolldown'] as const;

/** A machine, as npm judges a package's `os` and `cpu` against it. */
export interface Machine {
  platform: string;
  arch: string;
}

/** `name`'s folder as Node resolves a package from `from`: the nearest node_modules above holding it, or null. */
function packageDir(name: string, from: string): string | null {
  for (let dir = from; ;) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) {
      try {
        return realpathSync(candidate);
      } catch {
        // Gone meanwhile (an install under way): what is missing is Vite's own load to report.
        return null;
      }
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

type Manifest = {
  main?: unknown;
  dependencies?: unknown;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: unknown;
  os?: unknown;
  cpu?: unknown;
  libc?: unknown;
};

/** Whether `m` names `name` among what it depends on. */
function dependsOn(m: Manifest | null, name: string): boolean {
  return [m?.dependencies, m?.optionalDependencies, m?.peerDependencies].some(
    (deps) => !!deps && typeof deps === 'object' && Object.hasOwn(deps, name)
  );
}

function manifest(dir: string): Manifest | null {
  try {
    const m = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as unknown;
    return m && typeof m === 'object' ? (m as Manifest) : null;
  } catch {
    return null;
  }
}

/** Whether a list npm reads (`os`, `cpu`) lets `value` in: none, a match, or negations only that do not name it. */
function allows(list: unknown, value: string): boolean {
  if (!Array.isArray(list) || !list.length) return true;
  const names = list.filter((n): n is string => typeof n === 'string');
  if (names.includes(`!${value}`)) return false;
  return names.includes(value) || names.every((n) => n.startsWith('!'));
}

/** Built for `machine`. One built for a C library is not taken: which one is a Linux question, and the start asks only on macOS. */
function fits(m: Manifest, machine: Machine): boolean {
  return allows(m.os, machine.platform) && allows(m.cpu, machine.arch) && !(Array.isArray(m.libc) && m.libc.length);
}

/**
 * The native binaries importing the project's Vite loads, in `dir`, by their real paths, in the order Vite loads them:
 * the `.node` files of Vite's and then Rolldown's installed optional dependencies built for this machine (fsevents, and
 * Rolldown's binding). Nothing that cannot be read: what is missing is Vite's own load to report.
 */
export function viteNativeBinaries(dir: string, machine: Machine = { platform: process.platform, arch: process.arch }): string[] {
  const files: string[] = [];
  let from = dir;
  const owners: Array<{ name: string; dir: string }> = [];
  for (const name of OWNERS) {
    // Only what the one before depends on: a Rolldown beside a Vite that does not use it is never loaded by it.
    if (owners.length && !dependsOn(manifest(owners[owners.length - 1].dir), name)) break;
    const found = packageDir(name, from);
    if (!found) break;
    owners.push({ name, dir: found });
    from = found;
  }
  for (const owner of owners.reverse()) {
    for (const dep of Object.keys(manifest(owner.dir)?.optionalDependencies ?? {}).sort()) {
      const found = packageDir(dep, owner.dir);
      const m = found && manifest(found);
      if (!found || !m || !fits(m, machine)) continue;
      // A binding package's entry is its binary (Rolldown's); a package whose entry is code loads the binary beside it
      // (fsevents').
      let names: string[];
      try {
        names = typeof m.main === 'string' && m.main.endsWith('.node') ? [m.main] : readdirSync(found).filter((n) => n.endsWith('.node'));
      } catch {
        continue;
      }
      for (const n of names.sort()) {
        try {
          const file = realpathSync(join(found, n));
          if (!files.includes(file)) files.push(file);
        } catch {
          /* gone meanwhile */
        }
      }
    }
  }
  return files;
}
