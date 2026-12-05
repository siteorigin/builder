/**
 * The native binaries a preview start loads before Vite's JavaScript (#3439). Importing Vite loads two: Rolldown's
 * binding, then the file watcher's fsevents (macOS). On macOS the first load of a binary waits on the system's security
 * check of it (syspolicyd), which for a file npm has just written takes a few hundred milliseconds, and which, stuck,
 * never ends. Loaded first, as a step of their own, a start held up there says so, apart from loading Vite.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** What the binaries are looked for in: these packages' optional dependencies, each found from the one before. */
const OWNERS = ['vite', 'rolldown'] as const;

/** A machine, as npm judges a package's `os`, `cpu` and `libc` against it. */
export interface Machine {
  platform: string;
  arch: string;
  /** Linux only: the C library, `glibc` or `musl`, asked only when a package names one. */
  libc?: () => string | undefined;
}

/** `name`'s folder as Node resolves a package from `from`: the nearest node_modules above holding it, or null. */
function packageDir(name: string, from: string): string | null {
  for (let dir = from; ; ) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

type Manifest = { optionalDependencies?: Record<string, string>; os?: string[]; cpu?: string[]; libc?: string[] };

function manifest(dir: string): Manifest | null {
  try {
    const m = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as unknown;
    return m && typeof m === 'object' ? (m as Manifest) : null;
  } catch {
    return null;
  }
}

/** Whether a list npm reads (`os`, `cpu`, `libc`) lets `value` in: none, a match, or no `!value` among negations only. */
function allows(list: unknown, value: string | undefined): boolean {
  if (!Array.isArray(list) || !list.length) return true;
  if (value === undefined) return false;
  const names = list.filter((n): n is string => typeof n === 'string');
  if (names.includes(`!${value}`)) return false;
  return names.includes(value) || names.every((n) => n.startsWith('!'));
}

function fits(m: Manifest, machine: Machine): boolean {
  if (!allows(m.os, machine.platform) || !allows(m.cpu, machine.arch)) return false;
  return !Array.isArray(m.libc) || !m.libc.length || machine.platform !== 'linux' || allows(m.libc, machine.libc?.());
}

/** The C library Node runs on here (Linux): glibc when the report names its version, otherwise musl. */
function libc(): string | undefined {
  try {
    const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
    return header?.glibcVersionRuntime ? 'glibc' : 'musl';
  } catch {
    return undefined;
  }
}

/**
 * The native binaries importing the project's Vite loads, in `dir`, by their real paths, in the order Vite loads them:
 * the `.node` files of Vite's and then Rolldown's installed optional dependencies built for this machine (fsevents, and
 * Rolldown's binding). Nothing that cannot be read: what is missing is Vite's own load to report.
 */
export function viteNativeBinaries(dir: string, machine: Machine = { platform: process.platform, arch: process.arch, libc }): string[] {
  const files: string[] = [];
  let from = dir;
  const owners: Array<{ name: string; dir: string }> = [];
  for (const name of OWNERS) {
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
      let names: string[];
      try {
        names = readdirSync(found);
      } catch {
        continue;
      }
      for (const n of names.filter((n) => n.endsWith('.node')).sort()) {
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
