// Installs the website starter's tools into the packaged app as a ready tree (build/after-pack.cjs, #3827).
//
// The starter's package.json and lock (templates/sveltekit-brochure/files) are installed with the app's own npm into
// `<resources>/starter-toolchain`, for the platform and processor the app is packaged for: every package the lock puts
// on that computer, its native bindings included. Installed files, unlike the tarballs of an npm cache, are what
// electron-builder signs: on macOS it signs every native binary in the bundle with the app's identity, so Apple's notary
// accepts them and nothing is left out (scripts/release/verify-macos.sh checks each one). Nothing in the app reads the
// tree yet; setting a first project up from it is #3828.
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

/** Whether a package's `os`, `cpu` or `libc` list lets it install on `value`, as npm reads one ('!name' excludes). */
function allows(list, value) {
  if (!Array.isArray(list) || list.length === 0) return true;
  if (list.includes(`!${value}`)) return false;
  const wanted = list.filter((v) => !v.startsWith('!'));
  return wanted.length === 0 || wanted.includes(value);
}

/**
 * The locations of the platform-bound packages (an `os`, `cpu` or `libc` field) that `lock` installs on a `platform`
 * computer with any of `cpus` (and on Linux, glibc): the native bindings. npm fails an install that lacks any other
 * package, but skips an optional one it could not fetch, and these are all optional.
 */
function nativesFor(lock, platform, cpus) {
  return Object.entries(lock.packages ?? {})
    .filter(([location, pkg]) => location && (pkg.os || pkg.cpu || pkg.libc))
    .filter(([, pkg]) => allows(pkg.os, platform) && cpus.some((cpu) => allows(pkg.cpu, cpu)) && (platform !== 'linux' || allows(pkg.libc, LINUX_LIBC)))
    .map(([location]) => location);
}

/** The native bindings for this platform and processors (nativesFor) that the tree at `dir` lacks. */
function missingFrom(dir, lock, platform, cpus) {
  return nativesFor(lock, platform, cpus).filter((location) => !existsSync(join(dir, ...location.split('/'), 'package.json')));
}

/** Whether the package folder at `dir` holds a native module (a `.node` file), its own nested packages left out. */
function hasNativeFile(dir) {
  return readdirSync(dir, { withFileTypes: true }).some((e) => (e.isFile() && e.name.endsWith('.node')) || (e.isDirectory() && e.name !== 'node_modules' && hasNativeFile(join(dir, e.name))));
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
 * `platform` and `arch`, from a cache of its own that is removed afterwards. Fails when the tree lacks a native binding
 * the lock installs there, or its native file, or holds a symbolic link. Gives back the installed package folders (for the notices) and the tree's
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
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const missing = missingFrom(dest, lock, platform, cpus);
  if (missing.length) throw new Error(`The starter toolchain for ${platform}-${arch} lacks ${missing.join(', ')}: npm could not fetch them.`);
  // A binding's package without its binary would pass for installed and fail only when the tools load it.
  const empty = nativesFor(lock, platform, cpus).filter((location) => !hasNativeFile(join(dest, ...location.split('/'))));
  if (empty.length) throw new Error(`The starter toolchain for ${platform}-${arch} is incomplete: ${empty.map((l) => `${l} has no native file`).join(', ')}.`);
  const links = findLinks(dest);
  if (links.length) throw new Error(`The starter toolchain holds symbolic links: ${links.map((l) => relative(dest, l)).join(', ')}`);
  return { packages: packagesUnder(join(dest, 'node_modules')), size: treeSize(dest) };
}

module.exports = { TOOLCHAIN_DIR, LINUX_LIBC, cpusFor, installArgs, allows, nativesFor, missingFrom, hasNativeFile, mergeTree, treeSize, installToolchain };
