/**
 * A host's build tools added before a site's first build for that host (#3820): npm works out the missing packages
 * away from the project (faked here) at the versions SiteOrigin Studio pins, the package files are written together and
 * trusted, and the website tools are set up for them. A new project has none of them (#3823); one that has them is left
 * exactly as it is; one offline is told so, and publishing again retries, the download included when the files had
 * already been written.
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => tmpdir(), getVersion: () => '0.0.0' },
  BrowserWindow: class {},
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  shell: {}
}));

const settings = vi.hoisted(() => ({ trusted: new Map<string, string>(), trusts: 0 }));
vi.mock('../../src/main/settings', () => ({
  addRecent: async () => undefined,
  setRecentThemeReleases: async () => undefined,
  renameRecent: async () => undefined,
  isTrusted: async (dir: string, hash: string) => settings.trusted.get(dir) === hash,
  trust: async (dir: string, hash: string) => {
    settings.trusts++;
    settings.trusted.set(dir, hash);
  },
  // Developer mode is off: adding a host's tools never asks for it.
  loadSettings: async () => ({ settings: { developerMode: false } })
}));

type Files = { 'package.json': string; 'package-lock.json': string };
const npm = vi.hoisted(() => ({
  runs: [] as Array<{
    command: string;
    options: string[];
    spec: string | readonly string[];
    files: Record<string, unknown>;
    publicRegistry?: boolean;
  }>,
  answer: null as null | ((files: Files, spec: string | readonly string[]) => Files),
  fail: null as null | (Error & { code?: string }),
  /** The next installs fail with this, one each. */
  installFails: [] as Array<Error & { code?: string }>,
  hold: null as null | Promise<void>,
  installs: 0,
  /** A failing install writes the packages first (a later download failed), rather than nothing. */
  partial: false,
  /** Runs as the preview stops. */
  onStop: null as null | (() => void),
  /** Where npm says each package it adds comes from. */
  registry: 'https://registry.npmjs.org/'
}));
vi.mock('../../src/main/runtime/manager', async () => {
  const { existsSync, mkdirSync, readFileSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { createRequire } = await import('node:module');
  const { createHash } = await import('node:crypto');
  const marker = (dir: string) => join(dir, '.siteorigin', 'cache', 'deps.json');
  const read = (dir: string, f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');
  const lockHash = (dir: string) =>
    createHash('sha256')
      .update(read(dir, 'package-lock.json') + read(dir, 'package.json'))
      .digest('hex');
  return {
    nativeCheckStuck: () => false,
    dependenciesReady: async (dir: string) =>
      existsSync(marker(dir)) && JSON.parse(readFileSync(marker(dir), 'utf8')).lockHash === lockHash(dir),
    // Installs every package package.json declares into node_modules, as far as a package.json each.
    prepareDependencies: async (dir: string) => {
      npm.installs++;
      if (existsSync(marker(dir))) writeFileSync(marker(dir), '{}');
      const failure = npm.installFails.shift();
      if (failure && !npm.partial) throw failure;
      const pkg = JSON.parse(read(dir, 'package.json'));
      for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
        mkdirSync(join(dir, 'node_modules', name), { recursive: true });
        writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
      }
      if (failure) throw failure;
      mkdirSync(join(dir, '.siteorigin', 'cache'), { recursive: true });
      writeFileSync(marker(dir), JSON.stringify({ lockHash: lockHash(dir) }));
    },
    resolvePackageFiles: async (
      files: Files & Record<string, unknown>,
      command: string,
      options: string[],
      spec: string | readonly string[],
      signal?: AbortSignal,
      opts?: { publicRegistry?: boolean }
    ) => {
      npm.runs.push({ command, options, spec, files, publicRegistry: opts?.publicRegistry });
      if (npm.hold) await Promise.race([npm.hold, new Promise((stop) => signal?.addEventListener('abort', stop))]);
      if (signal?.aborted) throw new Error('Canceled');
      if (npm.fail) throw npm.fail;
      return npm.answer!(files, spec);
    },
    previewOutputReady: async () => {},
    stageDependencies: () => ({ adopt: async () => undefined, discard: async () => undefined }),
    seedUnderWay: () => false,
    starterTools: async () => 'local',
    buildProject: async () => ({ ok: true, logs: [], exited: true }),
    npmModule: (name: string) => createRequire(join(process.cwd(), 'node_modules', 'npm', 'package.json'))(name),
    DevServer: class {
      status: { state: string; url?: string } = { state: 'idle' };
      url: string | null = null;
      exited = Promise.resolve();
      private statusFns: Array<(s: unknown) => void> = [];
      constructor(readonly dir: string) {}
      onStatus(fn: (s: unknown) => void) {
        this.statusFns.push(fn);
      }
      onPublished() {}
      onGone() {}
      setShopView() {
        return true;
      }
      notifyRevision() {}
      async hold() {
        return () => {};
      }
      private tell(status: { state: string; url?: string }) {
        this.status = status;
        for (const fn of this.statusFns) fn(status);
      }
      async start() {
        this.tell({ state: 'starting' });
        this.url = 'http://127.0.0.1:9';
        this.tell({ state: 'ready', url: this.url });
      }
      async stop() {
        npm.onStop?.();
        this.tell({ state: 'idle' });
      }
    }
  };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { HOST_TOOL_PINS } = await import('@shared/starter-packages');

const starter = join(__dirname, '../../templates/sveltekit-brochure/files');
const pinned = HOST_TOOL_PINS;
const reference = readFileSync(join(__dirname, '../../templates/sveltekit-brochure/host-tools/package-lock.json'), 'utf8');
const { seededHostToolsLock } = await import('../../src/main/runtime/host-tools');
const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];

afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  settings.trusted.clear();
  settings.trusts = 0;
  Object.assign(npm, {
    runs: [],
    answer: null,
    fail: null,
    installFails: [],
    hold: null,
    installs: 0,
    partial: false,
    onStop: null,
    registry: 'https://registry.npmjs.org/'
  });
});

const until = async (what: () => boolean) => {
  for (let i = 0; i < 300 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(what()).toBe(true);
};

const editor = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: () => undefined } };

/** What npm makes of the files for `specs`: each package in devDependencies, exactly, and in the lock. */
const addAll = (files: Files, specs: string | readonly string[]): Files => {
  const pkg = JSON.parse(files['package.json']);
  const lock = JSON.parse(files['package-lock.json']);
  for (const spec of typeof specs === 'string' ? [specs] : specs) {
    const at = spec.lastIndexOf('@');
    const [name, version] = [spec.slice(0, at), spec.slice(at + 1)];
    pkg.devDependencies = { ...pkg.devDependencies, [name]: version };
    lock.packages[''].devDependencies = { ...lock.packages[''].devDependencies, [name]: version };
    lock.packages[`node_modules/${name}`] = {
      version,
      resolved: `${npm.registry}${name}/-/${name.split('/').pop()}-${version}.tgz`,
      integrity: `sha512-${name}`,
      dev: true
    };
  }
  return { 'package.json': `${JSON.stringify(pkg, null, '\t')}\n`, 'package-lock.json': `${JSON.stringify(lock, null, '\t')}\n` };
};

/**
 * A project made from the starter, which has no host's tools (#3823), trusted and open; `equipped` with every host's
 * already added, as npm would have added them.
 */
async function opened({ equipped = false } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-host-tools-')));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('blank', 'Tide Lines', true));
  await s.close();
  for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(starter, f), join(dir, f));
  if (equipped) {
    const files = addAll(
      {
        'package.json': readFileSync(join(dir, 'package.json'), 'utf8'),
        'package-lock.json': readFileSync(join(dir, 'package-lock.json'), 'utf8')
      },
      Object.entries(HOST_TOOL_PINS).map(([name, version]) => `${name}@${version}`)
    );
    for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
  }
  const c = new Controller(() => editor as never);
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await until(() => c.snapshot()?.runtime.state === 'ready');
  return { c, dir, s: c.session!, read: (f: string) => readFileSync(join(dir, f), 'utf8') };
}

describe('adding a host’s build tools before its first build (#3820)', () => {
  it('changes nothing in a project that already has every host’s tools', async () => {
    const { c, s, read } = await opened({ equipped: true });
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    const installs = npm.installs;
    const trusts = settings.trusts;
    let setups = 0;
    for (const host of ['vercel', 'netlify', 'cloudflare', 'web-server'] as const)
      expect(await c.ensureHostTools(s, host, { onSetup: () => setups++ })).toBeNull();
    expect(setups).toBe(0);
    expect(npm.runs).toEqual([]);
    expect(npm.installs).toBe(installs);
    expect(settings.trusts).toBe(trusts);
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    expect(c.snapshot()?.runtime.state).toBe('ready');
  });

  it('adds Cloudflare’s adapter and Wrangler at the pinned versions in one npm run, trusted, with the tools set up for them', async () => {
    const { c, dir, s, read } = await opened();
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    npm.answer = addAll;
    const installs = npm.installs;
    let setups = 0;
    expect(await c.ensureHostTools(s, 'cloudflare', { onSetup: () => setups++ })).toBeNull();
    expect(setups).toBe(1);
    expect(npm.runs).toHaveLength(1);
    // From the public registry alone (resolvePackageFiles keeps only the network settings of the project's .npmrc).
    // npm starts from the project's lock seeded with the reference's packages, so the tools come with the ones tested with them (#3823).
    const seeded = seededHostToolsLock(before.lock, reference);
    expect(seeded).not.toBe(before.lock);
    expect(JSON.parse(seeded).packages['node_modules/@cloudflare/vite-plugin']).toEqual(
      JSON.parse(reference).packages['node_modules/@cloudflare/vite-plugin']
    );
    expect(npm.runs[0]).toEqual({
      command: 'install',
      options: ['--save-dev', '--save-exact'],
      spec: [`@sveltejs/adapter-cloudflare@${pinned['@sveltejs/adapter-cloudflare']}`, `wrangler@${pinned.wrangler}`],
      files: { 'package.json': before.pkg, 'package-lock.json': seeded, '.npmrc': null },
      publicRegistry: true
    });
    const expected = addAll({ 'package.json': before.pkg, 'package-lock.json': seeded }, npm.runs[0].spec);
    expect(read('package.json')).toBe(expected['package.json']);
    expect(read('package-lock.json')).toBe(expected['package-lock.json']);
    // Set up for the new files before the build goes on: the adapter is there for it to copy.
    expect(npm.installs).toBe(installs + 1);
    expect(existsSync(join(dir, 'node_modules', '@sveltejs', 'adapter-cloudflare', 'package.json'))).toBe(true);
    // Trusted as written: the preview starts again on them, and a second build adds nothing.
    await until(() => c.snapshot()?.runtime.state === 'ready');
    expect(await c.ensureHostTools(s, 'cloudflare')).toBeNull();
    expect(npm.runs).toHaveLength(1);
    // Vercel's is another host's: added on its own when the site is built for Vercel.
    expect(await c.ensureHostTools(s, 'vercel')).toBeNull();
    expect(npm.runs.at(-1)?.spec).toEqual([`@sveltejs/adapter-vercel@${pinned['@sveltejs/adapter-vercel']}`]);
  });

  it('says offline clearly and changes nothing when npm can’t reach the registry; publishing again adds them', async () => {
    const { c, s, read } = await opened();
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    const installs = npm.installs;
    npm.fail = Object.assign(new Error('Installing dependencies failed (exit 1). npm error code ENOTFOUND'), { code: 'ENOTFOUND' });
    expect(await c.ensureHostTools(s, 'netlify')).toBe(
      'The build tools for Netlify couldn’t be downloaded (ENOTFOUND). Check the internet connection, then publish again.'
    );
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    expect(npm.installs).toBe(installs);
    expect(c.snapshot()?.runtime.state).toBe('ready');
    npm.fail = null;
    npm.answer = addAll;
    expect(await c.ensureHostTools(s, 'netlify')).toBeNull();
    expect(JSON.parse(read('package.json')).devDependencies['@sveltejs/adapter-netlify']).toBe(pinned['@sveltejs/adapter-netlify']);
  });

  it('sets the tools up again on the next publish when their download failed after the package files were written', async () => {
    const { c, dir, s, read } = await opened();
    npm.answer = addAll;
    npm.installFails = [Object.assign(new Error('Installing dependencies failed (exit 1). npm error network'), { code: 'EAI_AGAIN' })];
    expect(await c.ensureHostTools(s, 'vercel')).toBe(
      'The build tools for Vercel couldn’t be downloaded (EAI_AGAIN). Check the internet connection, then publish again.'
    );
    // The package files say they are added; the tools for them are not set up.
    expect(JSON.parse(read('package.json')).devDependencies['@sveltejs/adapter-vercel']).toBe(pinned['@sveltejs/adapter-vercel']);
    expect(existsSync(join(dir, 'node_modules', '@sveltejs', 'adapter-vercel'))).toBe(false);
    const installs = npm.installs;
    let setups = 0;
    expect(await c.ensureHostTools(s, 'vercel', { onSetup: () => setups++ })).toBeNull();
    // npm is not asked to work the files out again: they are set up as they are.
    expect(npm.runs).toHaveLength(1);
    expect(setups).toBe(1);
    expect(npm.installs).toBe(installs + 1);
    expect(existsSync(join(dir, 'node_modules', '@sveltejs', 'adapter-vercel', 'package.json'))).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready');
  });

  it('sets the tools up again when a setup that failed part way left the host’s packages behind', async () => {
    const { c, s, read } = await opened();
    npm.answer = addAll;
    npm.partial = true;
    npm.installFails = [Object.assign(new Error('Installing dependencies failed (exit 1). npm error workerd'), { code: 'ECONNRESET' })];
    expect(await c.ensureHostTools(s, 'cloudflare')).toMatch(/couldn’t be downloaded \(ECONNRESET\)/);
    expect(JSON.parse(read('package.json')).devDependencies.wrangler).toBe(pinned.wrangler);
    const installs = npm.installs;
    expect(await c.ensureHostTools(s, 'cloudflare')).toBeNull();
    expect(npm.runs).toHaveLength(1);
    expect(npm.installs).toBe(installs + 1);
    await until(() => c.snapshot()?.runtime.state === 'ready');
  });

  it('writes nothing when called off while the preview stops, after npm has worked the files out', async () => {
    const { c, s, read } = await opened();
    npm.answer = addAll;
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    const trusts = settings.trusts;
    const abort = new AbortController();
    npm.onStop = () => abort.abort();
    expect(await c.ensureHostTools(s, 'netlify', { signal: abort.signal })).toMatch(/called off/);
    expect(npm.runs).toHaveLength(1);
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    expect(settings.trusts).toBe(trusts);
    npm.onStop = null;
    await until(() => c.snapshot()?.runtime.state === 'ready');
  });

  it('adds nothing npm would get from another registry, which the author never reviewed', async () => {
    const { c, s, read } = await opened();
    npm.answer = addAll;
    npm.registry = 'https://npm.example.com/';
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    const installs = npm.installs;
    expect(await c.ensureHostTools(s, 'vercel')).toMatch(/somewhere other than the public npm registry/);
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    expect(npm.installs).toBe(installs);
  });

  it('for a Git push, adds only the package files, and leaves setting the tools up to the preview', async () => {
    const { c, s, read } = await opened();
    npm.answer = addAll;
    const installs = npm.installs;
    let setups = 0;
    expect(await c.ensureHostTools(s, 'netlify', { declareOnly: true, onSetup: () => setups++ })).toBeNull();
    expect(JSON.parse(read('package.json')).devDependencies['@sveltejs/adapter-netlify']).toBe(pinned['@sveltejs/adapter-netlify']);
    expect(setups).toBe(1);
    // The preview, started again behind it, sets them up.
    await until(() => npm.installs === installs + 1 && c.snapshot()?.runtime.state === 'ready');
    // A setup that failed is not retried for a push: the package files are what the host builds from.
    npm.installFails = [Object.assign(new Error('offline'), { code: 'ENOTFOUND' })];
    expect(await c.ensureHostTools(s, 'vercel', { declareOnly: true })).toBeNull();
    const runs = npm.runs.length;
    expect(await c.ensureHostTools(s, 'vercel', { declareOnly: true })).toBeNull();
    expect(npm.runs).toHaveLength(runs);
  });

  it('adds nothing to build settings changed outside the app, nor once called off', async () => {
    const { c, dir, s, read } = await opened();
    npm.answer = addAll;
    writeFileSync(join(dir, 'svelte.config.js'), 'export default {};\n');
    expect(await c.ensureHostTools(s, 'vercel')).toMatch(/build settings changed outside SiteOrigin Studio/);
    expect(npm.runs).toEqual([]);
    rmSync(join(dir, 'svelte.config.js'));
    const before = read('package.json');
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    const abort = new AbortController();
    const adding = c.ensureHostTools(s, 'vercel', { signal: abort.signal });
    await until(() => npm.runs.length === 1);
    abort.abort();
    expect(await adding).toMatch(/called off/);
    release();
    expect(read('package.json')).toBe(before);
  });

  it('refuses to add them to a read-only project', async () => {
    const { c, s, read } = await opened();
    const before = read('package.json');
    s.readOnly = { reason: 'Open elsewhere.' } as typeof s.readOnly;
    expect(await c.ensureHostTools(s, 'netlify')).toMatch(/read-only, so the build tools for Netlify can’t be added/);
    expect(npm.runs).toEqual([]);
    expect(read('package.json')).toBe(before);
    s.readOnly = null;
  });
});
