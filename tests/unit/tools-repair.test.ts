/**
 * Website tools set up again at open are repaired in place (#3435): the npm the app ships, run for real, keeps every
 * package already installed as the lock says (the same files, so macOS never checks a native binary again), and
 * writes or removes only what differs. Tools without npm's record of an install finishing, as the app noted it (every
 * change the app makes removes both first), with a package installed at the version the lock names from other bytes
 * (which npm's comparison would keep), with a scope's folder linked elsewhere (which npm would remove packages through)
 * or with files a cloud drive left in the cloud only, are installed from nothing instead, as is everything after
 * Reinstall.
 *
 * The packages are local tarballs built here, so npm never reaches a registry, and npm reads no settings of this
 * computer's. A file kept in place is told from one written again by its inode, the original held open meanwhile so a
 * new file cannot be given the same one. A reinstall can reuse a native binary from the app’s store on macOS,
 * so tests for a fresh install track a JavaScript file in the package.
 */
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '1.0.0' },
  utilityProcess: {}
}));

const { dependenciesReady, prepareDependencies, unmarkTools } = await import('../../src/main/runtime/manager');
const { setCloudFiles } = await import('../../src/main/runtime/cloud-files');

const require = createRequire(import.meta.url);
const npmDir = dirname(require.resolve('npm/package.json'));
const npmCli = join(npmDir, 'bin', 'npm-cli.js');
const tar = createRequire(join(npmDir, 'package.json'))('tar') as { c: (opts: object, files: string[]) => void };

let root = '';
let project = '';
const drive = { cloudOnly: false, asked: [] as string[] };
const held: number[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'so-tools-repair-'));
  env.userData = join(root, 'userData');
  mkdirSync(env.userData);
  project = join(root, 'meadow-studio');
  mkdirSync(project);
  mkdirSync(join(root, 'packages'));
  // No cloud drive (unless a test says it left files in the cloud only): the marker is written as on any computer.
  drive.cloudOnly = false;
  drive.asked = [];
  setCloudFiles({
    cloudOnly: async (dir) => (drive.asked.push(dir), drive.cloudOnly),
    keepLocal: async () => false,
    marked: async () => null,
    cloudOnlyFiles: async () => [],
    download: async () => true
  });
  // npm reads no settings of this computer's: none in the home folder, none beside the npm that runs.
  vi.stubEnv('HOME', root);
  vi.stubEnv('npm_config_globalconfig', join(root, 'npmrc-global'));
  vi.stubEnv('npm_config_userconfig', join(root, 'npmrc-user'));
});
afterEach(() => {
  held.splice(0).forEach((fd) => closeSync(fd));
  vi.unstubAllEnvs();
  setCloudFiles(null);
  rmSync(root, { recursive: true, force: true });
});

/** A package as npm packs it, in a tarball beside the project; its dependency spec, relative to the project. */
const pack = (name: string, version: string, files: Record<string, string | Buffer> = {}, manifest: object = {}) => {
  const slug = `${name.replace('/', '-')}-${version}`;
  const src = join(root, 'sources', slug, 'package');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'package.json'), JSON.stringify({ name, version, main: 'index.js', ...manifest }));
  writeFileSync(join(src, 'index.js'), `module.exports = ${JSON.stringify(`${name}@${version}`)};\n`);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(src, file)), { recursive: true });
    writeFileSync(join(src, file), content);
  }
  tar.c({ gzip: true, file: join(root, 'packages', `${slug}.tgz`), cwd: dirname(src), sync: true, portable: true }, ['package']);
  return `file:../packages/${slug}.tgz`;
};

/** The tools the preview looks for (@sveltejs/kit), one with a native binary, and one that changes between locks. */
const tools = () => ({
  '@sveltejs/kit': pack('@sveltejs/kit', '2.0.0'),
  'native-tool': pack('native-tool', '1.0.0', { 'binding.node': randomBytes(4096) }),
  helper: pack('helper', '1.0.0')
});

/**
 * package.json with these dependencies, and the lock npm writes for it (offline: every package is a local tarball), as
 * the app changes a project's packages: worked out in a folder of their own, then written into the project. `here`
 * works them out in the project itself, as an author's own `npm install --package-lock-only` does, which also rewrites
 * npm's record of what is installed to say the new lock is.
 */
const writePackageFiles = (dependencies: Record<string, string>, here = false) => {
  const at = here ? project : join(root, 'meadow-studio-packages');
  mkdirSync(at, { recursive: true });
  writeFileSync(
    join(at, 'package.json'),
    JSON.stringify({ name: 'meadow-studio', version: '0.0.1', private: true, dependencies }, null, 2)
  );
  if (!here) rmSync(join(at, 'package-lock.json'), { force: true });
  const made = spawnSync(
    process.execPath,
    [
      npmCli,
      'install',
      '--package-lock-only',
      '--ignore-scripts',
      '--offline',
      '--no-audit',
      '--no-fund',
      '--install-strategy=hoisted',
      `--cache=${join(root, 'lock-cache')}`
    ],
    {
      cwd: at,
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: root,
        npm_config_globalconfig: join(root, 'npmrc-global'),
        npm_config_userconfig: join(root, 'npmrc-user'),
        npm_config_update_notifier: 'false'
      }
    }
  );
  if (made.status !== 0) throw new Error(`npm could not write the lock: ${made.stderr}`);
  if (!here) for (const f of ['package.json', 'package-lock.json']) writeFileSync(join(project, f), readFileSync(join(at, f)));
};

const repair = (mayWrite?: () => Promise<boolean>) => prepareDependencies(project, () => undefined, undefined, mayWrite);
const at = (rel: string) => join(project, 'node_modules', rel);
const inode = (rel: string) => statSync(at(rel)).ino;
/** A file's inode, the file held open until the test ends. */
const hold = (rel: string) => {
  const fd = openSync(at(rel), 'r');
  held.push(fd);
  return fstatSync(fd).ino;
};
const marker = () => join(project, '.siteorigin', 'cache', 'deps.json');
/** npm's record of what it installed, and the app's note of it. */
const record = () => at('.package-lock.json');
const note = () => at('.siteorigin-tools.json');
const marks = () => [marker(), record(), note()].map((f) => (existsSync(f) ? readFileSync(f, 'utf8') : null));
const version = (name: string) => JSON.parse(readFileSync(at(`${name}/package.json`), 'utf8')).version;

/** The project's tools set up from nothing, as a new project's are, with its record of them. */
const setUp = async (dependencies: Record<string, string> = tools()) => {
  writePackageFiles(dependencies);
  await repair();
  expect(await dependenciesReady(project)).toBe(true);
  return dependencies;
};

describe('website tools set up again at open', () => {
  it('keep every package already installed as the lock says, and put back only the one missing', async () => {
    await setUp();
    const binding = hold('native-tool/binding.node');
    const kit = hold('@sveltejs/kit/index.js');
    // The marker went (a cloud drive renamed its folder, #3433), and so did a package.
    rmSync(marker());
    rmSync(at('helper'), { recursive: true });
    expect(await dependenciesReady(project)).toBe(false);

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(version('helper')).toBe('1.0.0');
    // The same files on disk: macOS has already checked this binary, and never checks it again.
    expect(inode('native-tool/binding.node')).toBe(binding);
    expect(inode('@sveltejs/kit/index.js')).toBe(kit);
    expect(drive.asked).toContain(join(project, 'node_modules'));
  });

  it('replace only the package the lock changed', async () => {
    const before = await setUp();
    const binding = hold('native-tool/binding.node');
    const helper = hold('helper/index.js');
    writePackageFiles({ ...before, helper: pack('helper', '2.0.0') });
    expect(await dependenciesReady(project)).toBe(false);

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(version('helper')).toBe('2.0.0');
    expect(inode('helper/index.js')).not.toBe(helper);
    expect(inode('native-tool/binding.node')).toBe(binding);
  });

  it('set up from nothing tools with a package the lock now names from other bytes at the same version (a local tarball packed again)', async () => {
    const before = await setUp();
    const nativePackage = hold('native-tool/index.js');
    // The same version packed again with other contents, and another package gone, so npm reads what is installed from
    // the packages themselves, which name only their version: npm's comparison would keep it.
    writePackageFiles({ ...before, helper: pack('helper', '1.0.0', { 'index.js': 'module.exports = "repacked";\n' }) });
    rmSync(at('@sveltejs/kit'), { recursive: true });

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(readFileSync(at('helper/index.js'), 'utf8')).toContain('repacked');
    expect(inode('native-tool/index.js')).not.toBe(nativePackage);
  });

  it('keep a package the lock now names from another address, with the same bytes (another mirror)', async () => {
    const before = await setUp();
    const binding = hold('native-tool/binding.node');
    const helper = hold('helper/index.js');
    copyFileSync(join(root, 'packages', 'helper-1.0.0.tgz'), join(root, 'packages', 'helper-copy-1.0.0.tgz'));
    writePackageFiles({ ...before, helper: 'file:../packages/helper-copy-1.0.0.tgz' });
    // npm's record still names the old address, at the same digest.
    const entry = (file: string) => JSON.parse(readFileSync(file, 'utf8')).packages['node_modules/helper'];
    expect(entry(record()).integrity).toBe(entry(join(project, 'package-lock.json')).integrity);
    expect(entry(record()).resolved).not.toBe(entry(join(project, 'package-lock.json')).resolved);
    rmSync(marker());

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(inode('helper/index.js')).toBe(helper);
    expect(inode('native-tool/binding.node')).toBe(binding);
  });

  it('repair in place tools set up for this very lock that lost a package the preview looks for', async () => {
    await setUp();
    const binding = hold('native-tool/binding.node');
    rmSync(at('@sveltejs/kit'), { recursive: true });
    expect(await dependenciesReady(project)).toBe(false);

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(inode('native-tool/binding.node')).toBe(binding);
  });

  it('remove a package the lock does not have', async () => {
    const before = await setUp({ ...tools(), extra: pack('extra', '1.0.0') });
    const binding = hold('native-tool/binding.node');
    const { extra: _extra, ...rest } = before;
    writePackageFiles(rest);
    // One the author put there themselves goes too, as npm ci would leave no trace of it.
    mkdirSync(at('stray'));
    writeFileSync(at('stray/package.json'), JSON.stringify({ name: 'stray', version: '1.0.0' }));

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(existsSync(at('extra'))).toBe(false);
    expect(existsSync(at('stray'))).toBe(false);
    expect(inode('native-tool/binding.node')).toBe(binding);
  });

  it('never mark a repair stopped part way as set up, and set up from nothing after one', async () => {
    const before = await setUp();
    writePackageFiles({ ...before, helper: pack('helper', '2.0.0') });
    // Taken over (or closed) once the tools are unmarked (asked before each of three removals): npm never gets to install.
    let asked = 0;
    await expect(repair(async () => ++asked <= 3)).rejects.toThrow('Canceled');
    expect(marks()).toEqual([null, null, null]);
    expect(await dependenciesReady(project)).toBe(false);
    // A package left part written looks whole to npm's comparison (its package.json is there): npm has no record of an
    // install finishing, so nothing is kept.
    // The installed binary may be a read-only link into the app's native store.
    rmSync(at('native-tool/binding.node'));
    writeFileSync(at('native-tool/binding.node'), '');
    const binding = hold('native-tool/binding.node');

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(version('helper')).toBe('2.0.0');
    expect(readFileSync(at('native-tool/binding.node')).length).toBe(4096);
    expect(inode('native-tool/binding.node')).not.toBe(binding);
  });

  it('change nothing in a project no longer this app’s to write', async () => {
    const before = await setUp();
    writePackageFiles({ ...before, helper: pack('helper', '2.0.0') });
    const was = marks();
    await expect(repair(async () => false)).rejects.toThrow('Canceled');
    expect(marks()).toEqual(was);
    expect(version('helper')).toBe('1.0.0');
  });

  it('set up from nothing tools whose npm record was rewritten without an install (npm install --package-lock-only in the project)', async () => {
    const before = await setUp();
    const nativePackage = hold('native-tool/index.js');
    pack('helper', '1.0.0', { 'index.js': 'module.exports = "repacked";\n' });
    renameSync(join(root, 'packages', 'helper-1.0.0.tgz'), join(root, 'packages', 'helper-repacked-1.0.0.tgz'));
    writePackageFiles({ ...before, helper: 'file:../packages/helper-repacked-1.0.0.tgz' }, true);
    // npm's record names the new bytes, which are not what is installed.
    const helper = (file: string) => JSON.parse(readFileSync(file, 'utf8')).packages['node_modules/helper'];
    expect(helper(record())).toMatchObject({
      version: '1.0.0',
      resolved: expect.stringContaining('repacked'),
      integrity: helper(join(project, 'package-lock.json')).integrity
    });
    expect(readFileSync(at('helper/index.js'), 'utf8')).not.toContain('repacked');
    // Nor is the record taken for the tools being set up, with the marker out of date for the new lock (#3434).
    expect(await dependenciesReady(project)).toBe(false);

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(readFileSync(at('helper/index.js'), 'utf8')).toContain('repacked');
    expect(inode('native-tool/index.js')).not.toBe(nativePackage);
  });

  it('set up from nothing, removing nothing through it, tools with a scope’s folder linked elsewhere', async () => {
    const before = await setUp({
      ...tools(),
      '@acme/widget': pack('@acme/widget', '1.0.0'),
      '@acme/gadget': pack('@acme/gadget', '1.0.0')
    });
    const nativePackage = hold('native-tool/index.js');
    // The scope's folder is a link to a folder of the project's own, and the lock no longer has one of its packages.
    renameSync(at('@acme'), join(project, 'vendor-acme'));
    symlinkSync(join('..', 'vendor-acme'), at('@acme'), 'dir');
    const { '@acme/gadget': _gadget, ...rest } = before;
    writePackageFiles(rest);

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(readFileSync(join(project, 'vendor-acme', 'gadget', 'index.js'), 'utf8')).toContain('@acme/gadget@1.0.0');
    expect(lstatSync(at('@acme')).isSymbolicLink()).toBe(false);
    expect(existsSync(at('@acme/gadget'))).toBe(false);
    expect(version('@acme/widget')).toBe('1.0.0');
    expect(inode('native-tool/index.js')).not.toBe(nativePackage);
  });

  it('set up from nothing, removing nothing through it, tools whose folder of commands is linked elsewhere', async () => {
    const cli = (name: string) => pack(name, '1.0.0', { 'cli.js': '#!/usr/bin/env node\n' }, { bin: { [name]: 'cli.js' } });
    const before = await setUp({ ...tools(), 'cli-tool': cli('cli-tool') });
    renameSync(at('.bin'), join(project, 'vendor-bin'));
    symlinkSync(join('..', 'vendor-bin'), at('.bin'), 'dir');
    const { 'cli-tool': _cli, ...rest } = before;
    writePackageFiles(rest);

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    // npm's command is a link, or on Windows a shim it writes.
    expect(lstatSync(join(project, 'vendor-bin', 'cli-tool')).isSymbolicLink()).toBe(process.platform !== 'win32');
    // The link itself went: no package left has a command.
    expect(existsSync(at('.bin'))).toBe(false);
  });

  it('set up from nothing, removing nothing of its own, tools with a package linked from elsewhere', async () => {
    for (const scoped of [false, true]) {
      await setUp();
      // A package of the project's own, with a package of its own installed, linked in by its author (npm link).
      const name = scoped ? '@acme/local-tool' : 'local-tool';
      const own = join(project, 'vendor', name);
      mkdirSync(join(own, 'node_modules', 'tool-dependency'), { recursive: true });
      writeFileSync(join(own, 'package.json'), JSON.stringify({ name, version: '1.0.0', dependencies: { 'tool-dependency': '1.0.0' } }));
      writeFileSync(
        join(own, 'node_modules', 'tool-dependency', 'package.json'),
        JSON.stringify({ name: 'tool-dependency', version: '1.0.0' })
      );
      mkdirSync(dirname(at(name)), { recursive: true });
      symlinkSync(own, at(name), 'dir');
      rmSync(marker());

      await repair();
      expect(await dependenciesReady(project)).toBe(true);
      expect(existsSync(join(own, 'node_modules', 'tool-dependency', 'package.json'))).toBe(true);
      expect(existsSync(at(name))).toBe(false);
      rmSync(join(project, 'vendor'), { recursive: true });
    }
  });

  it('set up from nothing tools that would lose a command the lock still has, shared with a package it drops', async () => {
    const cli = (name: string) =>
      pack(name, '1.0.0', { 'cli.js': `#!/usr/bin/env node\n// ${name}\n` }, { bin: { 'shared-cli': 'cli.js' } });
    const before = await setUp({ ...tools(), 'cli-a': cli('cli-a'), 'cli-b': cli('cli-b') });
    const nativePackage = hold('native-tool/index.js');
    // The command is the one package's: the lock drops that one, and keeps the other.
    // Which package it starts: where the link leads, or what npm's shim on Windows names.
    const command = at('.bin/shared-cli');
    const leadsTo = process.platform === 'win32' ? readFileSync(command, 'utf8') : readlinkSync(command);
    expect(leadsTo).toMatch(/cli-[ab]/);
    const owner = leadsTo.includes('cli-a') ? 'cli-a' : 'cli-b';
    const { [owner]: _owner, ...rest } = before;
    writePackageFiles(rest);

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(readFileSync(at('.bin/shared-cli'), 'utf8')).toContain(owner === 'cli-a' ? 'cli-b' : 'cli-a');
    expect(inode('native-tool/index.js')).not.toBe(nativePackage);
  });

  it('set up from nothing tools that would gain a command of the same name as one they keep', async () => {
    const cli = (name: string) =>
      pack(name, '1.0.0', { 'cli.js': `#!/usr/bin/env node\n// ${name}\n` }, { bin: { 'shared-cli': 'cli.js' } });
    const before = await setUp({ ...tools(), 'cli-a': cli('cli-a') });
    const nativePackage = hold('native-tool/index.js');
    // npm in place would refuse to link the new package's command over the kept one's (EEXIST).
    writePackageFiles({ ...before, 'cli-b': cli('cli-b') });

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(existsSync(at('.bin/shared-cli'))).toBe(true);
    expect(inode('native-tool/index.js')).not.toBe(nativePackage);
  });

  it('set up from nothing tools with files a cloud drive left in the cloud only, which npm would leave there', async () => {
    await setUp();
    const nativePackage = hold('native-tool/index.js');
    rmSync(marker());
    drive.cloudOnly = true;
    await repair();
    expect(inode('native-tool/index.js')).not.toBe(nativePackage);
    // Every file written afresh is on this computer.
    drive.cloudOnly = false;
    expect(await dependenciesReady(project)).toBe(true);
  });

  it('refuse a lock out of step with package.json as npm ci does, leaving the tools as they were', async () => {
    const before = await setUp();
    const binding = hold('native-tool/binding.node');
    rmSync(marker());
    // package.json asks for a package its lock does not have.
    const pkg = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
    pkg.dependencies = { ...before, extra: pack('extra', '1.0.0') };
    writeFileSync(join(project, 'package.json'), JSON.stringify(pkg, null, 2));

    await expect(repair()).rejects.toMatchObject({ code: 'EUSAGE' });
    expect(await dependenciesReady(project)).toBe(false);
    expect(existsSync(at('extra'))).toBe(false);
    expect(inode('native-tool/binding.node')).toBe(binding);
  });

  it('set up from nothing after Reinstall, even when its removal of the tools stopped part way', async () => {
    await setUp();
    const nativePackage = hold('native-tool/index.js');
    // Reinstall unmarks the tools, then removes them: stopped there, a package may be half removed.
    await unmarkTools(project, async () => {});
    expect(marks()).toEqual([null, null, null]);
    rmSync(at('helper/index.js'));
    expect(await dependenciesReady(project)).toBe(false);

    await repair();
    expect(await dependenciesReady(project)).toBe(true);
    expect(existsSync(at('helper/index.js'))).toBe(true);
    expect(inode('native-tool/index.js')).not.toBe(nativePackage);
  });
});
