// The packaged app carries the website starter's tools as an installed tree (build/starter-toolchain.cjs, #3827): npm is
// told the platform, processor and (on Linux) C library it installs for, the tree must be what the lock installs on that
// computer, native bindings included, and it may hold no symbolic links, which the macOS signature and update zip would
// carry. npm itself is replaced here by a fake that lays out a tree from the real starter lock, so nothing is downloaded.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  allows,
  cpusFor,
  fits,
  hasNativeFile,
  installArgs,
  installToolchain,
  mergeTree,
  nativesFor,
  treeProblems,
  treeSize
} from '../../build/starter-toolchain.cjs';

const STARTER = join(__dirname, '..', '..', 'templates', 'sveltekit-brochure', 'files');
type Locked = { version?: string; os?: string[]; cpu?: string[]; libc?: string[]; optional?: boolean };
const lock = JSON.parse(readFileSync(join(STARTER, 'package-lock.json'), 'utf8')) as { packages: Record<string, Locked> };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'so-toolchain-test-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The value of `--name=value` among npm's arguments. */
const flag = (args: string[], name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** Writes `body` at `rel` under the test folder. */
function write(rel: string, body: string) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), body);
}

/**
 * Whether npm puts a locked package on the computer its arguments name. Written out here as npm-install-checks decides
 * it for the starter's lock (exact names, a libc list read only on Linux), not through the module's own `fits`.
 */
function npmInstalls(pkg: Locked, args: string[]): boolean {
  const os = flag(args, 'os')!;
  const cpu = flag(args, 'cpu')!;
  const libc = flag(args, 'libc');
  return (!pkg.os || pkg.os.includes(os)) && (!pkg.cpu || pkg.cpu.includes(cpu)) && (!pkg.libc || (!!libc && pkg.libc.includes(libc)));
}

type Call = { args: string[]; cwd: string };

/**
 * A fake npm: lays out every package of the lock in `cwd` that installs for the arguments' computer, at its locked
 * version (with a `.node` file for a native one), leaving out the locations in `skip`, as npm does with an optional
 * package it could not fetch. Fills the cache it is given, and records each call.
 */
function fakeNpm(calls: Call[], skip: string[] = []) {
  return (args: string[], cwd: string) => {
    calls.push({ args, cwd });
    const cache = flag(args, 'cache')!;
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, 'entry'), 'cached');
    for (const [location, pkg] of Object.entries(lock.packages)) {
      if (!location || skip.includes(location) || !npmInstalls(pkg, args)) continue;
      const at = join(cwd, ...location.split('/'));
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, 'package.json'), JSON.stringify({ name: location.replace(/^.*node_modules\//, ''), version: pkg.version }));
      if (pkg.os || pkg.cpu) writeFileSync(join(at, `${flag(args, 'cpu')}.node`), 'native');
    }
    writeFileSync(join(cwd, 'node_modules', '.package-lock.json'), '{}');
  };
}

const tree = () => join(dir, 'tree');
const install = (platform: string, arch: string, run: (args: string[], cwd: string) => void) =>
  installToolchain({ npmCli: 'npm-cli.js', starter: STARTER, dest: tree(), platform, arch, run });

/** The `so-toolchain-` folders left in the temporary folder. */
const workFolders = () => readdirSync(tmpdir()).filter((n) => n.startsWith('so-toolchain-') && !n.startsWith('so-toolchain-test-'));

describe('installArgs', () => {
  it('installs from the lock for the target, with no scripts, no command links, every kind of dependency and its own cache', () => {
    for (const [platform, cpu] of [
      ['darwin', 'arm64'],
      ['win32', 'x64']
    ]) {
      const args = installArgs({ platform, cpu, cache: '/c' });
      expect(args[0]).toBe('ci');
      expect(args).toEqual(
        expect.arrayContaining([
          '--ignore-scripts',
          '--no-bin-links',
          '--include=dev',
          '--include=optional',
          '--include=peer',
          '--cache=/c',
          `--os=${platform}`,
          `--cpu=${cpu}`
        ])
      );
      expect(flag(args, 'libc')).toBeUndefined();
    }
  });

  it('names glibc for Linux, which npm cannot tell on a build machine of another platform', () => {
    expect(flag(installArgs({ platform: 'linux', cpu: 'x64', cache: '/c' }), 'libc')).toBe('glibc');
  });
});

describe('which packages npm puts on a computer', () => {
  it("are Rolldown's and Lightning CSS's bindings for each release target, and fsevents on a Mac", () => {
    const names = (platform: string, arch: string) =>
      nativesFor(lock, platform, cpusFor(arch))
        .map((l) => l.replace(/^node_modules\//, ''))
        .sort();
    expect(names('darwin', 'arm64')).toEqual(['@rolldown/binding-darwin-arm64', 'fsevents', 'lightningcss-darwin-arm64']);
    expect(names('darwin', 'x64')).toEqual(['@rolldown/binding-darwin-x64', 'fsevents', 'lightningcss-darwin-x64']);
    expect(names('win32', 'x64')).toEqual(['@rolldown/binding-win32-x64-msvc', 'lightningcss-win32-x64-msvc']);
    expect(names('linux', 'x64')).toEqual(['@rolldown/binding-linux-x64-gnu', 'lightningcss-linux-x64-gnu']);
    expect(names('darwin', 'universal')).toEqual([
      '@rolldown/binding-darwin-arm64',
      '@rolldown/binding-darwin-x64',
      'fsevents',
      'lightningcss-darwin-arm64',
      'lightningcss-darwin-x64'
    ]);
  });

  it("reads a package's os, cpu and libc lists as npm does", () => {
    expect(allows(undefined, 'linux')).toBe(true);
    expect(allows(['darwin', 'linux'], 'linux')).toBe(true);
    expect(allows(['darwin'], 'linux')).toBe(false);
    expect(allows('linux', 'linux')).toBe(true);
    expect(allows(['any'], 'freebsd')).toBe(true);
    expect(allows(['!win32'], 'linux')).toBe(true);
    expect(allows(['!linux'], 'linux')).toBe(false);
    // An exclusion wins over a match, and a list of exclusions alone allows the rest.
    expect(allows(['linux', '!linux'], 'linux')).toBe(false);
    expect(allows(['!win32', '!darwin'], 'linux')).toBe(true);
    expect(allows(['!win32', 'darwin'], 'linux')).toBe(false);
  });

  it('checks a libc list against glibc on Linux, and keeps a package with one off other platforms', () => {
    expect(fits({ libc: ['glibc'] }, 'linux', 'x64')).toBe(true);
    expect(fits({ libc: ['musl'] }, 'linux', 'x64')).toBe(false);
    expect(fits({ libc: ['glibc'] }, 'darwin', 'arm64')).toBe(false);
    expect(fits({ os: ['linux'], cpu: ['arm64'] }, 'linux', 'x64')).toBe(false);
    // A libc-only binding counts as native wherever it fits.
    expect(nativesFor({ packages: { '': {}, 'node_modules/gnu-only': { libc: ['glibc'] } } }, 'linux', ['x64'])).toEqual([
      'node_modules/gnu-only'
    ]);
  });
});

describe('installToolchain', () => {
  it('installs the starter for the target into the tree and gives back its packages and size', () => {
    const calls: Call[] = [];
    const { packages, size } = install('win32', 'x64', fakeNpm(calls));

    expect(calls).toHaveLength(1);
    expect(calls[0].cwd).toBe(tree());
    expect(calls[0].args).toEqual(installArgs({ platform: 'win32', cpu: 'x64', cache: flag(calls[0].args, 'cache')! }));
    // npm's cache is a temporary one, gone afterwards, never the app's resources.
    const cache = flag(calls[0].args, 'cache')!;
    expect(cache.startsWith(tree())).toBe(false);
    expect(existsSync(cache)).toBe(false);
    expect(existsSync(dirname(cache))).toBe(false);
    for (const f of ['package.json', 'package-lock.json'])
      expect(readFileSync(join(tree(), f), 'utf8')).toBe(readFileSync(join(STARTER, f), 'utf8'));
    expect(packages).toContain(join(tree(), 'node_modules', '@sveltejs', 'kit'));
    expect(packages).toContain(join(tree(), 'node_modules', 'lightningcss-win32-x64-msvc'));
    expect(size).toEqual(treeSize(tree()));
  });

  it('names glibc to npm for a Linux app', () => {
    const calls: Call[] = [];
    install('linux', 'x64', fakeNpm(calls));
    expect(flag(calls[0].args, 'libc')).toBe('glibc');
    expect(existsSync(join(tree(), 'node_modules', '@rolldown', 'binding-linux-x64-gnu', 'package.json'))).toBe(true);
  });

  it('replaces a tree an earlier build left', () => {
    write('tree/stale.txt', 'old');
    write('tree/node_modules/stale/package.json', '{}');
    install('linux', 'x64', fakeNpm([]));
    expect(existsSync(join(tree(), 'stale.txt'))).toBe(false);
    expect(existsSync(join(tree(), 'node_modules', 'stale'))).toBe(false);
  });

  it('fails when npm skipped a native binding, as it does with an optional package it could not fetch, and leaves no tree', () => {
    expect(() => install('darwin', 'arm64', fakeNpm([], ['node_modules/@rolldown/binding-darwin-arm64']))).toThrow(
      /node_modules\/@rolldown\/binding-darwin-arm64 is missing/
    );
    expect(existsSync(tree())).toBe(false);
  });

  it('accepts an optional package npm left out that is no native binding for this computer', () => {
    // The WebAssembly binding's runtime is optional and comes only with that binding, which no release target installs.
    expect(() => install('darwin', 'arm64', fakeNpm([], ['node_modules/@emnapi/core']))).not.toThrow();
  });

  it('fails on a required package missing or at another version than the lock', () => {
    const run = fakeNpm([]);
    expect(() => install('linux', 'x64', fakeNpm([], ['node_modules/vite']))).toThrow(/node_modules\/vite is missing/);
    expect(() =>
      install('linux', 'x64', (args, cwd) => {
        run(args, cwd);
        writeFileSync(join(cwd, 'node_modules', 'svelte', 'package.json'), JSON.stringify({ name: 'svelte', version: '0.0.1' }));
      })
    ).toThrow(/node_modules\/svelte is 0\.0\.1, not the locked /);
  });

  it("fails when a binding's package is there without its native file", () => {
    const run = fakeNpm([]);
    expect(() =>
      install('darwin', 'arm64', (args, cwd) => {
        run(args, cwd);
        rmSync(join(cwd, 'node_modules', 'fsevents', 'arm64.node'));
      })
    ).toThrow(/node_modules\/fsevents has no native file/);
  });

  it('fails on a symbolic link anywhere in the tree', () => {
    const run = fakeNpm([]);
    expect(() =>
      install('linux', 'x64', (args, cwd) => {
        run(args, cwd);
        symlinkSync('../svelte', join(cwd, 'node_modules', 'svelte-alias'));
      })
    ).toThrow(/symbolic links: node_modules[\\/]svelte-alias/);
    expect(existsSync(tree())).toBe(false);
  });

  it('removes its temporary folder and the part-made tree when npm fails', () => {
    const before = workFolders();
    expect(() =>
      install('linux', 'x64', (args, cwd) => {
        fakeNpm([])(args, cwd);
        throw new Error('npm ci failed');
      })
    ).toThrow('npm ci failed');
    expect(existsSync(tree())).toBe(false);
    expect(workFolders()).toEqual(before);
  });

  it('installs both processors of a universal Mac app into one tree, without the record of only the first', () => {
    const calls: Call[] = [];
    install('darwin', 'universal', fakeNpm(calls));

    expect(calls.map((c) => flag(c.args, 'cpu'))).toEqual(['arm64', 'x64']);
    expect(calls[0].cwd).toBe(tree());
    expect(calls[1].cwd).not.toBe(tree());
    for (const [name, cpu] of [
      ['@rolldown/binding-darwin-arm64', 'arm64'],
      ['@rolldown/binding-darwin-x64', 'x64'],
      ['lightningcss-darwin-arm64', 'arm64'],
      ['lightningcss-darwin-x64', 'x64']
    ]) {
      expect(existsSync(join(tree(), 'node_modules', ...name.split('/'), `${cpu}.node`)), name).toBe(true);
    }
    expect(existsSync(join(tree(), 'node_modules', '.package-lock.json'))).toBe(false);
  });
});

describe('mergeTree', () => {
  it('copies in whole only the packages, scoped and nested, that the tree lacks', () => {
    write('a/node_modules/shared/package.json', '{"name":"shared"}');
    write('a/node_modules/.package-lock.json', '{}');
    write('b/node_modules/shared/package.json', '{"name":"shared","other":true}');
    write('b/node_modules/@s/only-b/package.json', '{"name":"@s/only-b"}');
    write('b/node_modules/@s/only-b/lib/binding.node', 'native b');
    write('b/node_modules/shared/node_modules/nested/package.json', '{"name":"nested"}');

    const added = mergeTree(join(dir, 'b'), join(dir, 'a'));

    expect(added.sort()).toEqual(['node_modules/@s/only-b', 'node_modules/shared/node_modules/nested']);
    expect(readFileSync(join(dir, 'a/node_modules/shared/package.json'), 'utf8')).toBe('{"name":"shared"}');
    expect(readFileSync(join(dir, 'a/node_modules/@s/only-b/lib/binding.node'), 'utf8')).toBe('native b');
    expect(readFileSync(join(dir, 'a/node_modules/shared/node_modules/nested/package.json'), 'utf8')).toBe('{"name":"nested"}');
    expect(existsSync(join(dir, 'a/node_modules/.package-lock.json'))).toBe(false);
  });

  it('keeps npm’s record when it adds nothing', () => {
    write('a/node_modules/x/package.json', '{}');
    write('a/node_modules/.package-lock.json', '{}');
    write('b/node_modules/x/package.json', '{}');
    expect(mergeTree(join(dir, 'b'), join(dir, 'a'))).toEqual([]);
    expect(existsSync(join(dir, 'a/node_modules/.package-lock.json'))).toBe(true);
  });
});

describe('the checks on a tree', () => {
  it('treats a folder without a manifest as missing, and finds a native file in a subfolder of its package only', () => {
    install('linux', 'x64', fakeNpm([]));
    expect(treeProblems(tree(), lock, 'linux', ['x64'])).toEqual([]);
    rmSync(join(tree(), 'node_modules', 'vite', 'package.json'));
    expect(treeProblems(tree(), lock, 'linux', ['x64'])).toEqual(['node_modules/vite is missing']);
    // Another processor's bindings are missing from this tree.
    expect(treeProblems(tree(), lock, 'linux', ['arm64'])).toEqual(
      expect.arrayContaining([
        'node_modules/@rolldown/binding-linux-arm64-gnu is missing',
        'node_modules/lightningcss-linux-arm64-gnu is missing'
      ])
    );

    write('pkg/package.json', '{}');
    write('pkg/node_modules/dep/dep.node', 'native of a nested package');
    expect(hasNativeFile(join(dir, 'pkg'))).toBe(false);
    write('pkg/prebuilds/linux-x64/pkg.node', 'native');
    expect(hasNativeFile(join(dir, 'pkg'))).toBe(true);
  });

  it('counts the bytes and files of a tree, not following links', () => {
    write('sized/a.txt', '12345');
    write('sized/sub/b.txt', '123');
    symlinkSync('a.txt', join(dir, 'sized', 'link'));
    const link = lstatSync(join(dir, 'sized', 'link')).size;
    expect(treeSize(join(dir, 'sized'))).toEqual({ bytes: 8 + link, files: 3 });
  });
});
