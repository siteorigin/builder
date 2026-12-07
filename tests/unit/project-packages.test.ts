/**
 * A project's npm packages (#1480): which a change asks npm for (registry packages only, by name with an optional
 * version, the website's own tools never), how npm's refusals are told, what the Packages list shows, and that npm
 * works a change out in a private copy of the package files, never in the project.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '1.0.0' },
  utilityProcess: {}
}));

/** npm, as far as working out a change can tell: each run recorded, with its folder's files as npm found them. */
const npm = vi.hoisted(() => ({
  runs: [] as Array<{ args: string[]; cwd: string; found: Record<string, string | null> }>,
  result: { code: 0, stderr: '' },
  write: null as null | ((cwd: string) => void),
  hold: false,
  killed: 0
}));
vi.mock('node:child_process', async (importOriginal) => {
  const { EventEmitter } = await import('node:events');
  const fs = await import('node:fs');
  const path = await import('node:path');
  return {
    ...(await importOriginal<typeof import('node:child_process')>()),
    spawn: (_cmd: string, args: string[], opts: { cwd: string }) => {
      const read = (f: string) => (fs.existsSync(path.join(opts.cwd, f)) ? fs.readFileSync(path.join(opts.cwd, f), 'utf8') : null);
      npm.runs.push({
        args,
        cwd: opts.cwd,
        found: { 'package.json': read('package.json'), 'package-lock.json': read('package-lock.json'), '.npmrc': read('.npmrc') }
      });
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: () => {
          npm.killed++;
          setTimeout(() => child.emit('close', null), 0);
          return true;
        }
      });
      if (!npm.hold)
        setTimeout(() => {
          if (npm.result.code === 0) npm.write?.(opts.cwd);
          if (npm.result.stderr) child.stderr.emit('data', npm.result.stderr);
          child.emit('close', npm.result.code);
        }, 0);
      return child;
    }
  };
});

const { resolvePackageFiles } = await import('../../src/main/runtime/manager');
const { STARTER_PACKAGES, WEBSITE_TOOL_PACKAGES, declaredVersion, listPackages, packageFailure, packageRequest, placeOf } =
  await import('../../src/main/runtime/packages');

const starter = join(__dirname, '../../templates/sveltekit-brochure/files');
const STARTER_PKG = readFileSync(join(starter, 'package.json'), 'utf8');
const pkgWith = (extra: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(STARTER_PKG), ...extra });

let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'so-packages-'));
  env.userData = join(root, 'userData');
  mkdirSync(env.userData);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  Object.assign(npm, { runs: [], result: { code: 0, stderr: '' }, write: null, hold: false, killed: 0 });
});

describe('what a change to the packages asks of npm (#1480)', () => {
  it('installs a registry package by name, with a version, range or tag, pinned to the version it gets', () => {
    const pkg = pkgWith({
      dependencies: { zod: '4.1.0' },
      devDependencies: { ...JSON.parse(STARTER_PKG).devDependencies, chartist: '1.0.0' }
    });
    expect(packageRequest({ add: '  canvas-confetti ' }, pkg)).toEqual({
      ok: true,
      verb: 'add',
      name: 'canvas-confetti',
      command: 'install',
      options: ['--save-exact', '--save-prod'],
      spec: 'canvas-confetti'
    });
    expect(packageRequest({ add: '@scope/charts@^2' }, pkg)).toMatchObject({
      ok: true,
      verb: 'add',
      name: '@scope/charts',
      spec: '@scope/charts@^2'
    });
    // One the project has is updated where package.json keeps it: npm, told no section, keeps it there.
    expect(packageRequest({ add: 'zod@latest' }, pkg)).toMatchObject({
      ok: true,
      verb: 'update',
      options: ['--save-exact'],
      spec: 'zod@latest'
    });
    expect(packageRequest({ add: 'chartist@1.1.0' }, pkg)).toMatchObject({
      ok: true,
      verb: 'update',
      options: ['--save-exact'],
      spec: 'chartist@1.1.0'
    });
    expect(packageRequest({ remove: 'chartist' }, pkg)).toEqual({
      ok: true,
      verb: 'remove',
      name: 'chartist',
      command: 'uninstall',
      options: [],
      spec: 'chartist'
    });
    // npm's own section options can't be combined (an optional peer has none of its own): none is given for an update.
    const more = pkgWith({
      optionalDependencies: { fsevents: '2.3.3' },
      peerDependencies: { leaflet: '1.9.4', three: '0.170.0' },
      peerDependenciesMeta: { three: { optional: true } }
    });
    for (const name of ['fsevents', 'leaflet', 'three'])
      expect(packageRequest({ add: `${name}@latest` }, more)).toMatchObject({ verb: 'update', options: ['--save-exact'] });
    // Optional, it is optional wherever else npm lists it too.
    const both = pkgWith({ dependencies: { fsevents: '2.3.3' }, optionalDependencies: { fsevents: '2.3.3' } });
    expect(placeOf(both, 'fsevents')).toBe('optionalDependencies');
    expect(placeOf(pkgWith({ optionalDependencies: { fsevents: '2.3.4' } }), 'fsevents')).toBe('optionalDependencies');
  });

  it('keeps an optional peer optional, as the bundled npm saves an update told no section', () => {
    const npmRequire = createRequire(join(__dirname, '../../node_modules/npm/package.json'));
    const { add } = npmRequire('@npmcli/arborist/lib/add-rm-pkg-deps.js') as {
      add: (o: {
        pkg: Record<string, unknown>;
        add: Array<{ name: string; rawSpec: string }>;
        saveType?: string;
      }) => Record<string, Record<string, unknown>>;
    };
    const pkg = {
      peerDependencies: { three: '0.170.0' },
      peerDependenciesMeta: { three: { optional: true } },
      devDependencies: { chartist: '1.0.0' }
    };
    const saved = add({
      pkg: structuredClone(pkg),
      add: [
        { name: 'three', rawSpec: '0.171.0' },
        { name: 'chartist', rawSpec: '1.1.0' }
      ]
    });
    expect(saved.peerDependencies).toEqual({ three: '0.171.0' });
    expect(saved.peerDependenciesMeta).toEqual({ three: { optional: true } });
    expect(saved.devDependencies).toEqual({ chartist: '1.1.0' });
    expect(saved.dependencies).toBeUndefined();
  });

  it('refuses anything but a registry package, the website’s own tools, and removing one the project does not have', () => {
    const pkg = pkgWith({ dependencies: { zod: '4.1.0' } });
    for (const add of [
      'demo@ .',
      'demo@ ./x',
      'github:sveltejs/svelte',
      'file:../secrets',
      '../x',
      '/etc',
      'https://example.com/x.tgz',
      'zod@npm:evil@1',
      'git+ssh://git@github.com/a/b.git',
      'a b',
      '@scope',
      'node:fs',
      '-g',
      `${'a'.repeat(300)}`
    ])
      expect(packageRequest({ add }, pkg)).toMatchObject({ ok: false, message: expect.stringMatching(/isn’t a package from npm/) });
    for (const blank of ['', '   '])
      expect(packageRequest({ add: blank }, pkg)).toEqual({ ok: false, message: 'Type the name of a package, such as zod or zod@4.1.0.' });
    for (const name of [
      'svelte',
      'vite',
      '@sveltejs/kit',
      '@sveltejs/adapter-static',
      '@sveltejs/adapter-node',
      '@sveltejs/adapter-vercel',
      '@sveltejs/adapter-netlify',
      '@sveltejs/adapter-cloudflare',
      'wrangler',
      '@sveltejs/vite-plugin-svelte'
    ]) {
      expect(packageRequest({ add: `${name}@latest` }, pkg)).toMatchObject({
        ok: false,
        message: expect.stringMatching(/one of the website’s own tools/)
      });
      expect(packageRequest({ remove: name }, pkg)).toMatchObject({
        ok: false,
        message: expect.stringMatching(/one of the website’s own tools/)
      });
    }
    expect(packageRequest({ remove: 'lodash' }, pkg)).toEqual({ ok: false, message: 'The project doesn’t have the package “lodash”.' });
    expect(packageRequest({ remove: '../zod' }, pkgWith({ dependencies: { '../zod': '1' } }))).toMatchObject({ ok: false });
    for (const odd of [null, 'zod', 7, { add: 7 }, { remove: ['zod'] }, {}]) expect(packageRequest(odd, pkg).ok).toBe(false);
  });

  it('keeps the website’s own tools the starter is made with', () => {
    expect([...STARTER_PACKAGES].sort()).toEqual(Object.keys(JSON.parse(STARTER_PKG).devDependencies).sort());
  });

  it('makes a new project with only what its preview and a static or Node.js build need, and keeps a host’s tools once added (#3823)', async () => {
    const hostTools = ['@sveltejs/adapter-cloudflare', '@sveltejs/adapter-netlify', '@sveltejs/adapter-vercel', 'wrangler'];
    expect([...STARTER_PACKAGES].sort()).toEqual([
      '@sveltejs/adapter-node',
      '@sveltejs/adapter-static',
      '@sveltejs/kit',
      '@sveltejs/vite-plugin-svelte',
      'rolldown',
      'svelte',
      'vite'
    ]);
    expect([...WEBSITE_TOOL_PACKAGES].sort()).toEqual([...STARTER_PACKAGES, ...hostTools].sort());
    // Added for Cloudflare: listed among the website's tools, and refused by name like the starter's.
    const pkg = JSON.parse(STARTER_PKG);
    const added = JSON.stringify({
      ...pkg,
      devDependencies: {
        ...pkg.devDependencies,
        '@sveltejs/adapter-cloudflare': '9.0.1',
        wrangler: '4.171.0',
        '@sveltejs/adapter-vercel': '7.0.5',
        '@sveltejs/adapter-netlify': '7.1.1'
      }
    });
    const list = await listPackages(join(root, 'none'), added);
    expect(list.filter((p) => p.tool).map((p) => p.name)).toEqual([
      '@sveltejs/adapter-cloudflare',
      '@sveltejs/adapter-netlify',
      '@sveltejs/adapter-node',
      '@sveltejs/adapter-static',
      '@sveltejs/adapter-vercel',
      '@sveltejs/kit',
      '@sveltejs/vite-plugin-svelte',
      'rolldown',
      'svelte',
      'vite',
      'wrangler'
    ]);
    for (const name of hostTools) {
      expect(packageRequest({ remove: name }, added)).toMatchObject({
        ok: false,
        message: expect.stringMatching(/first time the site is published to its host/)
      });
      expect(packageRequest({ add: name }, STARTER_PKG)).toMatchObject({
        ok: false,
        message: expect.stringMatching(/one of the website’s own tools/)
      });
    }
  });

  it('makes a new project without Vitest, which its first test brings as one of its own packages (#3821)', () => {
    const pkg = JSON.parse(STARTER_PKG) as { scripts: Record<string, string>; devDependencies: Record<string, string> };
    expect(pkg.scripts.test).toBeUndefined();
    expect(pkg.devDependencies.vitest).toBeUndefined();
    const lock = JSON.parse(readFileSync(join(starter, 'package-lock.json'), 'utf8')) as { packages: Record<string, unknown> };
    expect(Object.keys(lock.packages).filter((p) => /(^|\/)node_modules\/(vitest|@vitest\/)/.test(p))).toEqual([]);
    expect(STARTER_PACKAGES.has('vitest')).toBe(false);
    // Once added, it is the project's to update or remove.
    expect(
      packageRequest({ add: 'vitest@5.1.1' }, pkgWith({ devDependencies: { ...JSON.parse(STARTER_PKG).devDependencies, vitest: '5.1.1' } }))
    ).toMatchObject({ ok: true, verb: 'update' });
  });

  it('says what npm refused in the author’s terms', () => {
    const add = packageRequest({ add: 'zod@9' }, STARTER_PKG) as Extract<ReturnType<typeof packageRequest>, { ok: true }>;
    const fail = (code: string | undefined, message = 'Installing dependencies failed (exit 1). npm error something') =>
      packageFailure(add, Object.assign(new Error(message), { code }));
    expect(fail('E404')).toBe('npm has no package called “zod”. Check its name, then try again.');
    expect(fail('ETARGET')).toBe('“zod” has no version that matches “9”. Check the version, or leave it out to get the latest.');
    expect(fail('ENOTFOUND')).toBe('The npm registry couldn’t be reached (ENOTFOUND). Check the internet connection, then try again.');
    expect(fail('ERESOLVE', 'Installing dependencies failed (exit 1). npm error peer svelte@4')).toBe(
      '“zod” doesn’t fit with the project’s other packages: npm error peer svelte@4'
    );
    expect(fail(undefined)).toBe('npm couldn’t add “zod”: npm error something');
    const remove = packageRequest({ remove: 'zod' }, pkgWith({ dependencies: { zod: '4.1.0' } })) as Extract<
      ReturnType<typeof packageRequest>,
      { ok: true }
    >;
    expect(
      packageFailure(remove, Object.assign(new Error('Installing dependencies failed (exit 1). npm error EACCES'), { code: 'EACCES' }))
    ).toBe('npm couldn’t remove “zod”: npm error EACCES');
  });
});

describe('the Packages list (#1480)', () => {
  it('lists every package the project declares, its own first, with the version set up in its tools', async () => {
    const dir = join(root, 'project');
    const pkg = pkgWith({
      dependencies: { zod: '4.1.0', '@scope/charts': '^2.0.0' },
      optionalDependencies: { fsevents: '2.3.3' },
      peerDependencies: { leaflet: '1.9.4' }
    });
    mkdirSync(join(dir, 'node_modules', '@scope', 'charts'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', '@scope', 'charts', 'package.json'), JSON.stringify({ version: '2.3.1' }));
    mkdirSync(join(dir, 'node_modules', 'svelte'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'svelte', 'package.json'), JSON.stringify({ version: '5.59.1' }));
    const list = await listPackages(dir, pkg);
    const none = { description: null, license: null, homepage: null, repository: null, installScripts: false, warnings: [] };
    expect(list.slice(0, 4)).toEqual([
      { name: '@scope/charts', wanted: '^2.0.0', section: 'dependencies', installed: '2.3.1', tool: false, ...none },
      { name: 'fsevents', wanted: '2.3.3', section: 'optionalDependencies', installed: null, tool: false, ...none },
      { name: 'leaflet', wanted: '1.9.4', section: 'peerDependencies', installed: null, tool: false, ...none },
      { name: 'zod', wanted: '4.1.0', section: 'dependencies', installed: null, tool: false, ...none }
    ]);
    expect(list.slice(4).map((p) => [p.name, p.tool, p.installed])).toEqual([
      ['@sveltejs/adapter-node', true, null],
      ['@sveltejs/adapter-static', true, null],
      ['@sveltejs/kit', true, null],
      ['@sveltejs/vite-plugin-svelte', true, null],
      ['rolldown', true, null],
      ['svelte', true, '5.59.1'],
      ['vite', true, null]
    ]);
    expect(await listPackages(dir, 'not json')).toEqual([]);
    expect(await listPackages(dir, pkgWith({ dependencies: { '../../etc': '1' } }))).toHaveLength(STARTER_PACKAGES.size);
    expect(declaredVersion(pkg, 'leaflet')).toBe('1.9.4');
    expect(declaredVersion(pkg, 'lodash')).toBeNull();
  });

  /** Set up `name` in the project's tools in `dir`, with `manifest` as its package.json. */
  const setUp = (dir: string, name: string, manifest: Record<string, unknown>) => {
    mkdirSync(join(dir, 'node_modules', name), { recursive: true });
    writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify(manifest));
  };

  it('says what each package set up says of itself: its description, licence, website, source and install scripts (#4631)', async () => {
    const dir = join(root, 'project');
    setUp(dir, '@scope/charts', {
      version: '2.3.1',
      description: '  Charts for Svelte.  ',
      license: { type: 'MIT' },
      homepage: 'https://charts.example/docs',
      repository: { type: 'git', url: 'git+https://github.com/scope/charts.git' },
      scripts: { postinstall: 'node build.js', test: 'vitest' }
    });
    setUp(dir, 'zod', {
      version: '4.1.0',
      license: 'MIT',
      homepage: 'javascript:alert(1)',
      repository: 'colinhacks/zod',
      scripts: { test: 'x' }
    });
    setUp(dir, 'leaflet', { version: '1.9.4', homepage: 'http://leafletjs.com', repository: 'git@github.com:Leaflet/Leaflet.git' });
    // A native build is an install script too: npm runs node-gyp for a binding.gyp.
    setUp(dir, 'native', { version: '1.0.0' });
    writeFileSync(join(dir, 'node_modules', 'native', 'binding.gyp'), '{}');
    setUp(dir, 'gyp', { version: '1.0.0', gypfile: true, scripts: { preinstall: '' } });
    // One that opts out of the native build npm would otherwise run.
    setUp(dir, 'no-gyp', { version: '1.0.0', gypfile: false });
    writeFileSync(join(dir, 'node_modules', 'no-gyp', 'binding.gyp'), '{}');
    const list = await listPackages(
      dir,
      pkgWith({
        dependencies: { zod: '4.1.0', '@scope/charts': '^2.0.0', leaflet: '1.9.4', native: '1.0.0', gyp: '1.0.0', 'no-gyp': '1.0.0' }
      })
    );
    const of = (name: string) => list.find((p) => p.name === name)!;
    expect(of('@scope/charts')).toMatchObject({
      description: 'Charts for Svelte.',
      license: 'MIT',
      homepage: 'https://charts.example/docs',
      repository: 'https://github.com/scope/charts',
      installScripts: true
    });
    // Never a link that isn't a web page over HTTPS.
    expect(of('zod')).toMatchObject({
      description: null,
      license: 'MIT',
      homepage: null,
      repository: 'https://github.com/colinhacks/zod',
      installScripts: false
    });
    expect(of('leaflet')).toMatchObject({ homepage: null, repository: 'https://github.com/Leaflet/Leaflet', installScripts: false });
    expect(of('native').installScripts).toBe(true);
    expect(of('gyp').installScripts).toBe(true);
    expect(of('no-gyp').installScripts).toBe(false);
  });

  it('warns of a missing or mismatched peer and of a Node.js the package doesn’t take, from the tools alone (#4631)', async () => {
    const dir = join(root, 'project');
    setUp(dir, 'svelte', { version: '5.59.1' });
    // Hoisted beside the package that needs it, though the project doesn't declare it.
    setUp(dir, '@floating-ui/dom', { version: '1.6.0' });
    setUp(dir, 'svelte-charts', {
      version: '1.0.0',
      peerDependencies: { svelte: '^4.0.0', '@floating-ui/dom': '^1.5.0', d3: '^7.0.0', 'chart.js': '^4.0.0', tippy: '^6.0.0' },
      peerDependenciesMeta: { 'chart.js': { optional: true }, tippy: { optional: true } },
      engines: { node: '>=99' }
    });
    setUp(dir, 'tippy', { version: '5.0.0' });
    setUp(dir, 'fine', {
      version: '1.0.0',
      peerDependencies: { svelte: '^5.0.0 || ^5.60.0-next.1', odd: 'not a range!', any: '*' },
      engines: { node: '>=18' }
    });
    setUp(dir, 'any', { version: '0.0.1-alpha' });
    // A prerelease meets a range only when the range names one, as npm checks a peer.
    setUp(dir, 'next-peer', { version: '1.0.0', peerDependencies: { kit: '^2.0.0' } });
    setUp(dir, 'kit', { version: '2.1.0-next.1' });
    setUp(dir, 'odd', { version: '1.0.0' });
    // Not set up: nothing of it can be checked.
    const pkg = pkgWith({ dependencies: { 'svelte-charts': '1.0.0', fine: '1.0.0', 'not-there': '1.0.0', 'next-peer': '1.0.0' } });
    const list = await listPackages(dir, pkg, '24.11.0');
    const of = (name: string) => list.find((p) => p.name === name)!;
    expect(of('svelte-charts').warnings).toEqual([
      { kind: 'peer', peer: 'svelte', wants: '^4.0.0', installed: '5.59.1' },
      { kind: 'peer', peer: 'd3', wants: '^7.0.0', installed: null },
      // An optional peer that is there must still fit; one that isn't, needn't be.
      { kind: 'peer', peer: 'tippy', wants: '^6.0.0', installed: '5.0.0' },
      { kind: 'engines', wants: '>=99', node: '24.11.0' }
    ]);
    expect(of('fine').warnings).toEqual([]);
    expect(of('next-peer').warnings).toEqual([{ kind: 'peer', peer: 'kit', wants: '^2.0.0', installed: '2.1.0-next.1' }]);
    expect(of('not-there').warnings).toEqual([]);
    // The Node.js checked is the one the website tools run on (this app's), when not named.
    expect((await listPackages(dir, pkg)).find((p) => p.name === 'fine')!.warnings).toEqual([]);
  });
});

describe('working a change out away from the project (#1480)', () => {
  const files = () => ({
    'package.json': STARTER_PKG,
    'package-lock.json': readFileSync(join(starter, 'package-lock.json'), 'utf8'),
    '.npmrc': 'registry=https://registry.example.com/\n'
  });

  it('runs npm on a private copy of the package files, with the project’s npm settings, for the lock alone', async () => {
    npm.write = (cwd) => {
      writeFileSync(join(cwd, 'package.json'), '{"changed":true}');
      writeFileSync(join(cwd, 'package-lock.json'), '{"lock":true}');
    };
    const out = await resolvePackageFiles(files(), 'install', ['--save-exact', '--save-prod'], 'zod@4.1.0');
    expect(out).toEqual({ 'package.json': '{"changed":true}', 'package-lock.json': '{"lock":true}' });
    expect(npm.runs).toHaveLength(1);
    const run = npm.runs[0];
    expect(run.found).toEqual(files());
    // Nothing is left of the copy.
    expect(existsSync(run.cwd)).toBe(false);
    // Node's own options (NPM_NODE_ARGS), npm's script, then npm's arguments.
    expect(run.args[0]).toBe('--use-system-ca');
    const args = run.args.slice(2);
    expect(args[0]).toBe('install');
    // The same settings as the install that follows (so its lock is the one `npm ci` installs), the change saved and
    // made for real whatever the author's npm settings say, and what the registry has now.
    for (const flag of [
      '--package-lock-only',
      '--prefer-online',
      '--prefer-offline=false',
      '--save=true',
      '--dry-run=false',
      '--ignore-scripts',
      '--install-strategy=hoisted',
      '--include=dev',
      '--include=optional',
      '--include=peer',
      `--os=${process.platform}`,
      `--cpu=${process.arch}`,
      '--save-exact',
      '--save-prod'
    ])
      expect(args).toContain(flag);
    expect(args).not.toContain('--prefer-offline');
    // The package is given last, after `--`, so nothing in it is ever read as a setting.
    expect(args.slice(-2)).toEqual(['--', 'zod@4.1.0']);
    expect(args.indexOf('--save-prod')).toBeLessThan(args.indexOf('--'));
  });

  it('reads no npm settings at all for a host’s build tools, which are worked out from the public registry (#3820)', async () => {
    // The settings npm is given, as npm finds them: read as it runs.
    const given: Record<string, string> = {};
    npm.write = (cwd) => {
      for (const f of readdirSync(cwd)) if (f.startsWith('.siteorigin-')) given[f] = readFileSync(join(cwd, f), 'utf8');
    };
    const npmrc =
      'registry=https://registry.example.com/\n@sveltejs:registry=https://npm.example.com/\n//npm.example.com/:_authToken=secret\nhttps-proxy=http://proxy.example.com:8080\ncafile=/etc/ca.pem\nlegacy-peer-deps=true\nreplace-registry-host=always\n';
    await resolvePackageFiles(
      { ...files(), '.npmrc': npmrc },
      'install',
      ['--save-dev', '--save-exact'],
      ['@sveltejs/adapter-cloudflare@9.0.1', 'wrangler@4.168.0'],
      undefined,
      { publicRegistry: true }
    );
    const run = npm.runs[0];
    // The project's .npmrc is left behind; this computer's user and global settings are replaced by two files of the
    // app's (npm refuses one file loaded as both), which keep only the network and peer settings, never a registry or a credential.
    expect(run.found['.npmrc']).toBeNull();
    const args = run.args.slice(1);
    const user = args.find((a) => a.startsWith('--userconfig='))!.slice('--userconfig='.length);
    const global = args.find((a) => a.startsWith('--globalconfig='))!.slice('--globalconfig='.length);
    expect(user.startsWith(run.cwd) && global.startsWith(run.cwd)).toBe(true);
    expect(user).not.toBe(global);
    expect(given['.siteorigin-global-npmrc']).toBe('');
    expect(given['.siteorigin-user-npmrc'].split('\n').slice(-3)).toEqual([
      'https-proxy=http://proxy.example.com:8080',
      'cafile=/etc/ca.pem',
      'legacy-peer-deps=true'
    ]);
    expect(given['.siteorigin-user-npmrc']).not.toMatch(/registry|_authToken|secret/);
    expect(args).toContain('--registry=https://registry.npmjs.org/');
    expect(args.indexOf('--registry=https://registry.npmjs.org/')).toBeLessThan(args.indexOf('--'));
    expect(args.slice(-3)).toEqual(['--', '@sveltejs/adapter-cloudflare@9.0.1', 'wrangler@4.168.0']);
  });

  it('passes npm’s refusal on with its code, and leaves no copy behind', async () => {
    npm.result = { code: 1, stderr: 'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/zodd\n' };
    const failed = await resolvePackageFiles(files(), 'install', [], 'zodd').catch((e: Error & { code?: string }) => e);
    expect(failed).toMatchObject({ code: 'E404' });
    expect(existsSync(npm.runs[0].cwd)).toBe(false);
  });

  it('needs nothing new from the registry to remove a package', async () => {
    npm.write = () => undefined;
    await resolvePackageFiles(files(), 'uninstall', [], 'zod');
    expect(npm.runs[0].args.slice(1)).toEqual(
      expect.arrayContaining(['uninstall', '--package-lock-only', '--prefer-offline', '--save=true', '--dry-run=false'])
    );
    expect(npm.runs[0].args).not.toContain('--prefer-online');
  });

  it('starts no npm once already stopped', async () => {
    const abort = new AbortController();
    abort.abort();
    expect(await resolvePackageFiles(files(), 'install', [], 'zod', abort.signal).catch((e: Error) => e)).toMatchObject({
      message: 'Canceled'
    });
    expect(npm.runs).toEqual([]);
  });

  it('stops npm when asked to', async () => {
    npm.hold = true;
    const abort = new AbortController();
    const resolving = resolvePackageFiles(files(), 'uninstall', [], 'zod', abort.signal).catch((e: Error) => e);
    for (let i = 0; i < 100 && !npm.runs.length; i++) await new Promise((r) => setTimeout(r, 5));
    abort.abort();
    expect(await resolving).toMatchObject({ message: 'Canceled' });
    expect(npm.killed).toBe(1);
    expect(existsSync(npm.runs[0].cwd)).toBe(false);
  });
});
