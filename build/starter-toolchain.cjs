// Installs the website starter's tools into the packaged app as a ready tree (build/after-pack.cjs, #3827).
//
// The starter's package.json and lock (templates/sveltekit-brochure/files) are installed with the app's own npm into
// `<resources>/starter-toolchain`, for the platform and processor the app is packaged for: every package the lock puts
// on that computer, its native bindings included. Installed files, unlike the tarballs of an npm cache, are what
// electron-builder signs: on macOS it signs every native binary in the bundle with the app's identity, so Apple's notary
// accepts them and nothing is left out (scripts/release/verify-macos.sh checks each one). The app copies the tree into
// its shared store of website tools for a project with the starter's lock, with no npm and no network (#3828,
// src/main/runtime/manager.ts, installShipped).
//
// The install runs no package scripts and links no commands: a `.bin` link is a symbolic link, which macOS code
// signing and the update zip both have to carry, and nothing runs the tools by command name from here.
const { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join, relative, sep } = require('node:path');
const { tmpdir } = require('node:os');
const { findLinks } = require('./copy-npm.cjs');
const { packagesUnder } = require('./notices.cjs');

/** The tree's folder in the app's resources. */
const TOOLCHAIN_DIR = 'starter-toolchain';

/** The C library a Linux app's tools are installed for: the release builds' (glibc), named so a cross build gets it too. */
const LINUX_LIBC = 'glibc';

/** The processors an app for `arch` runs on: both for a universal Mac app. */
function cpusFor(arch) {
  return arch === 'universal' ? ['arm64', 'x64'] : [arch];
}

/**
 * npm's arguments for installing the starter's tools for `platform` and `cpu`, with `cache` as its cache. Development
 * dependencies, optional ones (the native bindings) and peers are included whatever the build's environment says (the
 * starter's tools are all development ones), and on Linux the C library is named, since npm can't tell it on a build
 * machine of another platform.
 */
function installArgs({ platform, cpu, cache }) {
  return [
    'ci',
    '--ignore-scripts',
    '--no-bin-links',
    '--include=dev',
    '--include=optional',
    '--include=peer',
    '--no-audit',
    '--no-fund',
    '--loglevel=error',
    `--cache=${cache}`,
    `--os=${platform}`,
    `--cpu=${cpu}`,
    ...(platform === 'linux' ? [`--libc=${LINUX_LIBC}`] : [])
  ];
}

/**
 * Whether a package's `os`, `cpu` or `libc` list lets it install on `value`, as npm reads one (npm-install-checks): `any`
 * allows all, a `!name` excludes that one, and a list of only exclusions allows the rest.
 */
function allows(list, value) {
  if (list === undefined || list === null) return true;
  const entries = typeof list === 'string' ? [list] : list;
  if (entries.length === 1 && entries[0] === 'any') return true;
  let negated = 0;
  let match = false;
  for (const entry of entries) {
    if (entry.startsWith('!')) {
      negated += 1;
      if (entry.slice(1) === value) return false;
    } else match = match || entry === value;
  }
  return match || negated === entries.length;
}

/**
 * Whether npm installs a locked package on a `platform` computer with a `cpu` processor. A `libc` list is checked against
 * glibc on Linux, and keeps the package off every other platform, where npm knows no C library.
 */
function fits(pkg, platform, cpu) {
  const libcOk = !pkg.libc || (platform === 'linux' && allows(pkg.libc, LINUX_LIBC));
  return allows(pkg.os, platform) && allows(pkg.cpu, cpu) && libcOk;
}

/**
 * The locations of the platform-bound packages (an `os`, `cpu` or `libc` field) that `lock` installs on a `platform`
 * computer with any of `cpus`: the native bindings.
 */
function nativesFor(lock, platform, cpus) {
  return Object.entries(lock.packages ?? {})
    .filter(([location, pkg]) => location && (pkg.os || pkg.cpu || pkg.libc) && cpus.some((cpu) => fits(pkg, platform, cpu)))
    .map(([location]) => location);
}

/** Whether the package folder at `dir` holds a native module (a `.node` file), its own nested packages left out. */
function hasNativeFile(dir) {
  return readdirSync(dir, { withFileTypes: true }).some(
    (e) => (e.isFile() && e.name.endsWith('.node')) || (e.isDirectory() && e.name !== 'node_modules' && hasNativeFile(join(dir, e.name)))
  );
}

/**
 * What the tree at `dir` lacks of what `lock` installs on a `platform` computer with `cpus`, one line each: a package
 * missing, one at another version than the lock's, or a native binding (nativesFor) without its native file. npm fails
 * an install without a required package, but leaves out an optional one it could not fetch as well as one for another
 * computer, so of the optional packages only the native bindings for this one must be there.
 */
function treeProblems(dir, lock, platform, cpus) {
  const natives = new Set(nativesFor(lock, platform, cpus));
  const problems = [];
  for (const [location, pkg] of Object.entries(lock.packages ?? {})) {
    if (!location || pkg.link) continue;
    const at = join(dir, ...location.split('/'));
    let installed = null;
    try {
      installed = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'));
    } catch {
      // Not installed, or not readable as installed.
    }
    if (!installed) {
      if (!(pkg.optional || pkg.devOptional) || natives.has(location)) problems.push(`${location} is missing`);
      continue;
    }
    if (pkg.version && installed.version !== pkg.version)
      problems.push(`${location} is ${installed.version}, not the locked ${pkg.version}`);
    if (natives.has(location) && !hasNativeFile(at)) problems.push(`${location} has no native file`);
  }
  return problems;
}

/**
 * Copies into the tree at `into` each package of the tree at `from` it lacks: a universal app's second processor brings
 * only its own bindings. npm's record of the install (node_modules/.package-lock.json) describes the first install alone
 * afterwards, so it is removed rather than left to vouch for a tree it doesn't describe.
 */
function mergeTree(from, into) {
  const added = [];
  const modules = join(from, 'node_modules');
  for (const dir of packagesUnder(modules)) {
    const location = relative(from, dir);
    const target = join(into, location);
    if (existsSync(target)) continue;
    cpSync(dir, target, { recursive: true });
    added.push(location.split(sep).join('/'));
  }
  if (added.length) rmSync(join(into, 'node_modules', '.package-lock.json'), { force: true });
  return added;
}

/** The size of the tree at `dir`: its bytes and files, links not followed. */
function treeSize(dir) {
  let bytes = 0;
  let files = 0;
  const visit = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) visit(path);
      else {
        bytes += lstatSync(path).size;
        files += 1;
      }
    }
  };
  visit(dir);
  return { bytes, files };
}

/**
 * Installs the starter at `starter` (its package.json and lock) into `dest` with the npm CLI at `npmCli`, for
 * `platform` and `arch`, from a cache of its own that is removed afterwards. Fails, leaving no tree, when the tree is not
 * what the lock installs there (treeProblems) or holds a symbolic link. Gives back the installed package folders (for the notices) and the tree's
 * size. `run(args, cwd)` runs npm; by default the CLI on this Node.
 */
function installToolchain({ npmCli, starter, dest, platform, arch, run }) {
  const runNpm = run ?? ((args, cwd) => execFileSync(process.execPath, [npmCli, ...args], { cwd, stdio: 'inherit' }));
  const lock = JSON.parse(readFileSync(join(starter, 'package-lock.json'), 'utf8'));
  const cpus = cpusFor(arch);
  const work = mkdtempSync(join(tmpdir(), 'so-toolchain-'));
  try {
    rmSync(dest, { recursive: true, force: true });
    cpus.forEach((cpu, i) => {
      const at = i === 0 ? dest : join(work, cpu);
      mkdirSync(at, { recursive: true });
      for (const f of ['package.json', 'package-lock.json']) cpSync(join(starter, f), join(at, f));
      runNpm(installArgs({ platform, cpu, cache: join(work, 'cache') }), at);
      if (at !== dest) mergeTree(at, dest);
    });
    const problems = treeProblems(dest, lock, platform, cpus);
    if (problems.length)
      throw new Error(`The starter toolchain for ${platform}-${arch} is not what its lock installs: ${problems.join('; ')}.`);
    const links = findLinks(dest);
    if (links.length) throw new Error(`The starter toolchain holds symbolic links: ${links.map((l) => relative(dest, l)).join(', ')}`);
    return { packages: packagesUnder(join(dest, 'node_modules')), size: treeSize(dest) };
  } catch (e) {
    // A part-made tree never stays in the app.
    rmSync(dest, { recursive: true, force: true });
    throw e;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

module.exports = {
  TOOLCHAIN_DIR,
  LINUX_LIBC,
  cpusFor,
  installArgs,
  allows,
  fits,
  nativesFor,
  hasNativeFile,
  treeProblems,
  mergeTree,
  treeSize,
  installToolchain
};
