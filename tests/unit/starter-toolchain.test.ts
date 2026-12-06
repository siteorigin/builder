// The packaged app carries the website starter's tools as an installed tree (build/starter-toolchain.cjs, #3827): npm is
// told the platform, processor and (on Linux) C library it installs for, the tree must hold every native binding the
// lock puts on that computer, and it may hold no symbolic links, which the macOS signature and update zip would carry.
// npm itself is replaced here by a fake that lays out a tree from the real starter lock, so nothing is downloaded.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allows, cpusFor, installArgs, installToolchain, mergeTree, missingFrom, nativesFor, treeSize } from '../../build/starter-toolchain.cjs';

const STARTER = join(__dirname, '..', '..', 'templates', 'sveltekit-brochure', 'files');
type Locked = { os?: string[]; cpu?: string[]; libc?: string[] };
const lock = JSON.parse(readFileSync(join(STARTER, 'package-lock.json'), 'utf8')) as { packages: Record<string, Locked> };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'so-toolchain-test-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The value of `--name=value` among npm's arguments. */
const flag = (args: string[], name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** Whether a locked package installs for npm's `--os`, `--cpu` and `--libc`, as npm decides it. */
function installs(pkg: Locked, args: string[]): boolean {
  const libc = flag(args, 'libc');
  return allows(pkg.os, flag(args, 'os')!) && allows(pkg.cpu, flag(args, 'cpu')!) && (!libc || allows(pkg.libc, libc));
}

/**
 * A fake npm: lays out every package of the lock in `cwd` that installs for the arguments' platform (each with a
 * `package.json`, and a `.node` file for a native one), leaving out the locations in `skip`, as npm does with an
 * optional package it could not fetch. Records each call.
 */
function fakeNpm(calls: { args: string[]; cwd: string }[], skip: string[] = []) {
  return (args: string[], cwd: string) => {
    calls.push({ args, cwd });
    for (const [location, pkg] of Object.entries(lock.packages)) {
      if (!location || skip.includes(location) || !installs(pkg, args)) continue;
      const at = join(cwd, ...location.split('/'));
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, 'package.json'), JSON.stringify({ name: location.replace(/^.*node_modules\//, ''), version: '1.0.0' }));
      if (pkg.os || pkg.cpu) writeFileSync(join(at, 'binding.node'), 'native');
    }
    writeFileSync(join(cwd, 'node_modules', '.package-lock.json'), '{}');
  };
}

const install = (platform: string, arch: string, run: ReturnType<typeof fakeNpm>) => installToolchain({ npmCli: 'npm-cli.js', starter: STARTER, dest: join(dir, 'tree'), platform, arch, run });

describe('installArgs', () => {
  it('installs from the lock for the target, with no scripts, no command links and its own cache', () => {
    const args = installArgs({ platform: 'darwin', cpu: 'arm64', cache: '/c' });
    expect(args[0]).toBe('ci');
    expect(args).toEqual(expect.arrayContaining(['--ignore-scripts', '--no-bin-links', '--include=dev', '--include=optional', '--include=peer', '--cache=/c', '--os=darwin', '--cpu=arm64']));
    expect(flag(args, 'libc')).toBeUndefined();
  });

  it('names glibc for Linux, which npm cannot tell on a build machine of another platform', () => {
    expect(flag(installArgs({ platform: 'linux', cpu: 'x64', cache: '/c' }), 'libc')).toBe('glibc');
  });
});

describe('the native bindings the lock puts on a computer', () => {
  it("are Rolldown's and Lightning CSS's for each release target, and fsevents on a Mac", () => {
    const names = (platform: string, arch: string) => nativesFor(lock, platform, cpusFor(arch)).map((l) => l.replace(/^node_modules\//, '')).sort();
    expect(names('darwin', 'arm64')).toEqual(['@rolldown/binding-darwin-arm64', 'fsevents', 'lightningcss-darwin-arm64']);
    expect(names('darwin', 'x64')).toEqual(['@rolldown/binding-darwin-x64', 'fsevents', 'lightningcss-darwin-x64']);
    expect(names('win32', 'x64')).toEqual(['@rolldown/binding-win32-x64-msvc', 'lightningcss-win32-x64-msvc']);
    expect(names('linux', 'x64')).toEqual(['@rolldown/binding-linux-x64-gnu', 'lightningcss-linux-x64-gnu']);
    expect(names('darwin', 'universal')).toEqual(['@rolldown/binding-darwin-arm64', '@rolldown/binding-darwin-x64', 'fsevents', 'lightningcss-darwin-arm64', 'lightningcss-darwin-x64']);
  });

  it("reads a package's os, cpu and libc lists as npm does", () => {
    expect(allows(undefined, 'linux')).toBe(true);
    expect(allows(['darwin', 'linux'], 'linux')).toBe(true);
    expect(allows(['darwin'], 'linux')).toBe(false);
    expect(allows(['!win32'], 'linux')).toBe(true);
    expect(allows(['!linux'], 'linux')).toBe(false);
  });
});

describe('installToolchain', () => {
  it('installs the starter for the target into the tree and gives back its packages and size', () => {
    const calls: { args: string[]; cwd: string }[] = [];
    const { packages, size } = install('win32', 'x64', fakeNpm(calls));

    expect(calls).toHaveLength(1);
    expect(calls[0].cwd).toBe(join(dir, 'tree'));
    expect(flag(calls[0].args, 'os')).toBe('win32');
    expect(flag(calls[0].args, 'cpu')).toBe('x64');
    // npm's cache is a temporary one, gone afterwards, never the app's resources.
    const cache = flag(calls[0].args, 'cache')!;
    expect(cache.startsWith(join(dir, 'tree'))).toBe(false);
    expect(existsSync(dirname(cache))).toBe(false);
    for (const f of ['package.json', 'package-lock.json']) expect(readFileSync(join(dir, 'tree', f), 'utf8')).toBe(readFileSync(join(STARTER, f), 'utf8'));
    expect(packages).toContain(join(dir, 'tree', 'node_modules', '@sveltejs', 'kit'));
    expect(packages).toContain(join(dir, 'tree', 'node_modules', 'lightningcss-win32-x64-msvc'));
    expect(size.files).toBeGreaterThan(packages.length);
  });

  it('replaces a tree an earlier build left', () => {
    mkdirSync(join(dir, 'tree', 'node_modules', 'stale'), { recursive: true });
    install('linux', 'x64', fakeNpm([]));
    expect(existsSync(join(dir, 'tree', 'node_modules', 'stale'))).toBe(false);
  });

  it('fails when npm skipped a native binding, as it does with an optional package it could not fetch', () => {
    expect(() => install('darwin', 'arm64', fakeNpm([], ['node_modules/@rolldown/binding-darwin-arm64']))).toThrow(/lacks node_modules\/@rolldown\/binding-darwin-arm64/);
  });

  it("fails when a binding's package is there without its native file", () => {
    const calls: { args: string[]; cwd: string }[] = [];
    const run = fakeNpm(calls);
    expect(() =>
      install('darwin', 'arm64', (args, cwd) => {
        run(args, cwd);
        rmSync(join(cwd, 'node_modules', 'fsevents', 'binding.node'));
      })
    ).toThrow(/node_modules\/fsevents has no native file/);
  });

  it('fails on a symbolic link in the tree', () => {
    const run = fakeNpm([]);
    expect(() =>
      install('linux', 'x64', (args, cwd) => {
        run(args, cwd);
        mkdirSync(join(cwd, 'node_modules', '.bin'));
        symlinkSync('../vite/bin/vite.js', join(cwd, 'node_modules', '.bin', 'vite'));
      })
    ).toThrow(/symbolic links: node_modules[\\/].bin[\\/]vite/);
  });

  it('installs both processors of a universal Mac app into one tree, without the record of only the first', () => {
    const calls: { args: string[]; cwd: string }[] = [];
    install('darwin', 'universal', fakeNpm(calls));

    expect(calls.map((c) => flag(c.args, 'cpu'))).toEqual(['arm64', 'x64']);
    for (const name of ['@rolldown/binding-darwin-arm64', '@rolldown/binding-darwin-x64', 'lightningcss-darwin-arm64', 'lightningcss-darwin-x64', 'fsevents']) {
      expect(existsSync(join(dir, 'tree', 'node_modules', ...name.split('/'), 'package.json')), name).toBe(true);
    }
    expect(existsSync(join(dir, 'tree', 'node_modules', '.package-lock.json'))).toBe(false);
  });
});

describe('mergeTree', () => {
  it('adds only the packages, scoped and nested, that the tree lacks', () => {
    const write = (rel: string, body: string) => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), body);
    };
    write('a/node_modules/shared/package.json', '{"name":"shared"}');
    write('b/node_modules/shared/package.json', '{"name":"shared","other":true}');
    write('b/node_modules/@s/only-b/package.json', '{"name":"@s/only-b"}');
    write('b/node_modules/shared/node_modules/nested/package.json', '{"name":"nested"}');

    const added = mergeTree(join(dir, 'b'), join(dir, 'a'));

    expect(added.sort()).toEqual(['node_modules/@s/only-b', 'node_modules/shared/node_modules/nested']);
    expect(readFileSync(join(dir, 'a/node_modules/shared/package.json'), 'utf8')).toBe('{"name":"shared"}');
  });
});

describe('missingFrom and treeSize', () => {
  it('names each binding not in the tree, and counts its files and bytes', () => {
    install('linux', 'x64', fakeNpm([]));
    expect(missingFrom(join(dir, 'tree'), lock, 'linux', ['x64'])).toEqual([]);
    expect(missingFrom(join(dir, 'tree'), lock, 'linux', ['arm64']).sort()).toEqual(['node_modules/@rolldown/binding-linux-arm64-gnu', 'node_modules/lightningcss-linux-arm64-gnu']);
    const { bytes, files } = treeSize(join(dir, 'tree'));
    expect(files).toBeGreaterThan(0);
    expect(bytes).toBeGreaterThan(0);
  });
});
