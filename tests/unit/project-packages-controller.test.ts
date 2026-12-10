/**
 * Project health's Packages (#1480): adding, updating and removing one of the open project's npm packages. npm works
 * the change out away from the project (faked here), so a change it refuses leaves the project and its preview as they
 * were; the two package files are then written together, trusted as the author made them, and the website tools set up
 * again for them before the preview starts again. A change is refused outside Developer mode, for build settings
 * changed outside the app, for a package code still imports, and once the project it was asked in has closed.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PackageChangeProgress } from '@shared/api';
import type { ProjectCheckRun } from '@shared/code-workspace';
import { IPC, type IpcChannel } from '@shared/ipc-contract';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => tmpdir(), getVersion: () => '0.0.0' },
  BrowserWindow: class {},
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  shell: {}
}));

/** What the author trusts, as the settings keep it, and whether Developer mode is on. */
const settings = vi.hoisted(() => ({ trusted: new Map<string, string>(), developerMode: true, trusts: 0, trustFails: 0 }));
// The registry is asked through safeFetch (#4573); the tests stand the network in with the global fetch they stub.
vi.mock('../../src/main/safe-fetch', async (original) => ({
  ...(await original<typeof import('../../src/main/safe-fetch')>()),
  safeFetch: async (url: string, options: { signal?: AbortSignal; post?: { body: string; type: string } }) => {
    const res = await (globalThis.fetch as (u: string, i: RequestInit) => Promise<Response>)(url, {
      signal: options.signal,
      ...(options.post ? { method: 'POST', body: options.post.body } : {})
    });
    return {
      ok: true,
      url,
      status: res.status,
      contentType: 'application/json',
      sniffed: 'text',
      size: 0,
      bytes: Buffer.from(await res.arrayBuffer()),
      redirected: false
    };
  }
}));

vi.mock('../../src/main/settings', () => ({
  addRecent: async () => undefined,
  setRecentThemeReleases: async () => undefined,
  renameRecent: async () => undefined,
  isTrusted: async (dir: string, hash: string) => settings.trusted.get(dir) === hash,
  trust: async (dir: string, hash: string) => {
    settings.trusts++;
    // Kept in memory before it is saved, as the real settings keep it: a save that fails leaves it trusted until a restart.
    settings.trusted.set(dir, hash);
    if (settings.trustFails > 0 && settings.trustFails--) throw new Error('EACCES: settings.json');
  },
  loadSettings: async () => ({ settings: { developerMode: settings.developerMode } })
}));

type Files = { 'package.json': string; 'package-lock.json': string };
/** npm, as far as a change to the packages can tell: it answers as the test says, and may be held until released. */
const npm = vi.hoisted(() => ({
  runs: [] as Array<{ command: string; options: string[]; spec: string; files: Record<string, unknown> }>,
  answer: null as null | ((files: Files, spec: string) => Files),
  fail: null as null | (Error & { code?: string }),
  hold: null as null | Promise<void>,
  aborted: 0,
  installs: 0,
  /** Runs while the tools are being set up, as the author can edit files meanwhile. */
  duringInstall: null as null | ((dir: string) => void),
  /** Setting the tools up fails (a download npm couldn't make), leaving them unset for the files. */
  installFails: false,
  installsAborted: 0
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
    npmCliPath: () => 'npm-cli.js',
    projectEnv: () => ({}),
    // Set up while the marker the install leaves is for the package files as they are, as the real check has it.
    dependenciesReady: async (dir: string) =>
      existsSync(marker(dir)) && JSON.parse(readFileSync(marker(dir), 'utf8')).lockHash === lockHash(dir),
    prepareDependencies: async (dir: string, onLine: (line: string) => void, signal?: AbortSignal) => {
      npm.installs++;
      onLine('npm warn deprecated old@1.0.0');
      npm.duringInstall?.(dir);
      // Stopped, npm's process is killed before it finishes: the tools are not marked set up.
      if (signal?.aborted) {
        npm.installsAborted++;
        throw new Error('Canceled');
      }
      if (npm.installFails) throw new Error('npm error network: the package could not be downloaded');
      mkdirSync(join(dir, '.siteorigin', 'cache'), { recursive: true });
      writeFileSync(marker(dir), JSON.stringify({ lockHash: lockHash(dir) }));
    },
    resolvePackageFiles: async (
      files: Files & Record<string, unknown>,
      command: string,
      options: string[],
      spec: string,
      signal?: AbortSignal,
      opts: { onLine?: (line: string) => void } = {}
    ) => {
      npm.runs.push({ command, options, spec, files });
      opts.onLine?.(`npm http fetch GET 200 https://me:hunter22@registry.example.com/zod?token=s3cret 12ms`);
      opts.onLine?.('added 1 package in 1s');
      // Stopped, it ends at once (npm's process is killed), held or not.
      if (npm.hold) await Promise.race([npm.hold, new Promise((stop) => signal?.addEventListener('abort', stop))]);
      if (signal?.aborted) {
        npm.aborted++;
        throw new Error('Canceled');
      }
      if (npm.fail) throw npm.fail;
      return npm.answer!(files, spec);
    },
    previewOutputReady: async () => {},
    stageDependencies: () => ({ adopt: async () => undefined, discard: async () => undefined }),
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
        this.tell({ state: 'idle' });
      }
    }
  };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { configHash: configHashOf } = await import('../../src/main/controller/shared');

const starter = join(__dirname, '../../templates/sveltekit-brochure/files');
const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-packages-${name}-`)));
  dirs.push(d);
  return d;
};

afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  settings.trusted.clear();
  sent.splice(0);
  Object.assign(settings, { developerMode: true, trusts: 0, trustFails: 0 });
  Object.assign(npm, {
    runs: [],
    answer: null,
    fail: null,
    hold: null,
    aborted: 0,
    installs: 0,
    duringInstall: null,
    installFails: false,
    installsAborted: 0
  });
});

const until = async (what: () => boolean) => {
  for (let i = 0; i < 300 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(what()).toBe(true);
};

/** What the editor was sent, by channel. */
const sent: Array<[string, unknown]> = [];
const editor = {
  isDestroyed: () => false,
  webContents: { isDestroyed: () => false, send: (channel: string, payload: unknown) => void sent.push([channel, payload]) }
};

/** A change to the packages as the dialog makes it (#4634): worked out for review, then applied as reviewed. */
async function changePackage(c: InstanceType<typeof Controller>, change: unknown, opening: string) {
  const r = await c.reviewPackageChange(change, opening, 'review');
  if (!r.ok || !r.review) return r;
  return c.applyPackageChange(opening, r.review.token, 'apply');
}

/** What npm makes of the files for `zod@4.1.0`: the dependency in package.json and the lock, as `--save-exact` saves it. */
const addZod = (files: Files): Files => {
  const pkg = JSON.parse(files['package.json']);
  pkg.dependencies = { ...pkg.dependencies, zod: '4.1.0' };
  const lock = JSON.parse(files['package-lock.json']);
  lock.packages[''].dependencies = { ...lock.packages[''].dependencies, zod: '4.1.0' };
  lock.packages['node_modules/zod'] = { version: '4.1.0', resolved: 'https://registry.npmjs.org/zod/-/zod-4.1.0.tgz', license: 'MIT' };
  return { 'package.json': `${JSON.stringify(pkg, null, 2)}\n`, 'package-lock.json': `${JSON.stringify(lock, null, 2)}\n` };
};

/**
 * A project made from the starter (`lock: false`, without its lock; `pkg` changing its package.json), trusted and open
 * with its preview ready.
 */
async function opened({
  lock = true,
  pkg,
  lockEdit
}: {
  lock?: boolean;
  pkg?: (manifest: Record<string, Record<string, string>>) => void;
  /** Changes made to its lock before it opens. */
  lockEdit?: (lock: { packages: Record<string, unknown> }) => void;
} = {}) {
  const dir = temp('project');
  const s = await ProjectSession.create(dir, createStarterState('blank', 'Tide Lines', false));
  await s.close();
  for (const f of lock ? ['package.json', 'package-lock.json'] : ['package.json']) copyFileSync(join(starter, f), join(dir, f));
  if (pkg) {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    pkg(manifest);
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, '\t')}\n`);
  }
  if (lockEdit) {
    const l = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    lockEdit(l);
    writeFileSync(join(dir, 'package-lock.json'), `${JSON.stringify(l, null, '\t')}\n`);
  }
  const c = new Controller(() => editor as never);
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await until(() => c.snapshot()?.runtime.state === 'ready');
  const opening = c.snapshot()!.workspaceKey;
  return { c, dir, opening, read: (f: string) => readFileSync(join(dir, f), 'utf8') };
}

describe('changing the project’s npm packages (#1480)', () => {
  it('adds a package: both package files written as npm made them, trusted, and the tools set up again before the preview restarts', async () => {
    const { c, dir, opening, read } = await opened();
    const installs = npm.installs;
    npm.answer = addZod;
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    const r = await changePackage(c, { add: 'zod@4.1.0' }, opening);
    expect(r).toEqual({ ok: true, message: 'Added “zod” 4.1.0.', undo: expect.any(String) });
    // npm was asked for a registry install pinned to the version it gets, from the project's files as they were.
    expect(npm.runs).toHaveLength(1);
    expect(npm.runs[0]).toMatchObject({
      command: 'install',
      options: ['--save-exact', '--save-prod'],
      spec: 'zod@4.1.0',
      files: { 'package.json': before.pkg, 'package-lock.json': before.lock, '.npmrc': null }
    });
    const expected = addZod({ 'package.json': before.pkg, 'package-lock.json': before.lock });
    expect(read('package.json')).toBe(expected['package.json']);
    expect(read('package-lock.json')).toBe(expected['package-lock.json']);
    // The new files are what is trusted (the preview started again on them), and the tools were set up for them.
    expect(npm.installs).toBe(installs + 1);
    expect(existsSync(join(dir, '.siteorigin', 'cache', 'deps.json'))).toBe(true);
    expect(c.snapshot()?.runtime.state).toBe('ready');
    // Listed with what package.json asks for.
    const list = await c.projectPackages();
    expect(list.locked).toBeNull();
    expect(list.packages.find((p) => p.name === 'zod')).toMatchObject({ wanted: '4.1.0', section: 'dependencies', tool: false });
    expect(list.packages.filter((p) => p.tool).map((p) => p.name)).toEqual([
      '@sveltejs/adapter-node',
      '@sveltejs/adapter-static',
      '@sveltejs/kit',
      '@sveltejs/vite-plugin-svelte',
      'rolldown',
      'svelte',
      'vite'
    ]);
    // A developer's code may now import it, as saved and as the code editor checks it.
    const source = `<script>\n\timport { z } from 'zod';\n\tconst name = z.string().parse('Hi');\n</script>\n\n<p>{name}</p>\n`;
    const saved = await c.session!.apply(
      { operations: [{ type: 'component.createCode', name: 'Greeting', source }] },
      { label: 'Create Greeting', codeAllowed: true }
    );
    expect(saved).toMatchObject({ ok: true });
  });

  it('leaves the project and its preview as they were when npm refuses the change', async () => {
    const { c, opening, read } = await opened();
    const installs = npm.installs;
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    npm.fail = Object.assign(new Error('Installing dependencies failed (exit 1). npm error 404 Not Found'), { code: 'E404' });
    const r = await changePackage(c, { add: 'zodd' }, opening);
    expect(r).toEqual({ ok: false, message: 'npm has no package called “zodd”. Check its name, then try again.' });
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    expect(npm.installs).toBe(installs);
    expect(c.snapshot()?.runtime.state).toBe('ready');
  });

  it('refuses a change outside Developer mode, to the website’s own tools, and to build settings changed outside the app', async () => {
    const { c, dir, opening } = await opened();
    settings.developerMode = false;
    expect((await changePackage(c, { add: 'zod' }, opening)).message).toMatch(/Developer mode/);
    expect((await c.projectPackages()).locked).toMatch(/Developer mode/);
    settings.developerMode = true;
    expect((await changePackage(c, { add: 'svelte@latest' }, opening)).message).toMatch(/one of the website’s own tools/);
    expect((await changePackage(c, { remove: 'vite' }, opening)).message).toMatch(/one of the website’s own tools/);
    expect((await changePackage(c, { add: 'github:sveltejs/svelte' }, opening)).message).toMatch(/isn’t a package from npm/);
    expect((await changePackage(c, { remove: 'zod' }, opening)).message).toBe('The project doesn’t have the package “zod”.');
    // Settings edited elsewhere: reviewed on reopening, never changed further (nor trusted) from here.
    writeFileSync(join(dir, 'vite.config.js'), 'export default {};\n');
    const trusts = settings.trusts;
    expect((await changePackage(c, { add: 'zod' }, opening)).message).toMatch(/build settings changed outside SiteOrigin Builder/);
    expect((await c.projectPackages()).locked).toMatch(/build settings changed outside SiteOrigin Builder/);
    expect(npm.runs).toEqual([]);
    expect(settings.trusts).toBe(trusts);
  });

  it('writes nothing when the build settings change while npm works the change out, and trusts nothing new', async () => {
    const { c, dir, opening, read } = await opened();
    npm.answer = addZod;
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    const before = read('package.json');
    const trusts = settings.trusts;
    const changing = changePackage(c, { add: 'zod@4.1.0' }, opening);
    await until(() => npm.runs.length === 1);
    writeFileSync(join(dir, 'vite.config.js'), 'export default { plugins: [] };\n');
    release();
    expect((await changing).message).toMatch(/build settings changed while the package was being worked out/);
    expect(read('package.json')).toBe(before);
    expect(settings.trusts).toBe(trusts);
  });

  for (const [what, file] of [
    ['package.json', 'package.json'],
    ['the npm settings', '.npmrc']
  ] as const)
    it(`writes nothing over ${what} edited outside the app while npm works the change out`, async () => {
      const { c, dir, opening, read } = await opened();
      npm.answer = addZod;
      let release = () => {};
      npm.hold = new Promise<void>((r) => (release = r));
      // The npm settings were there already: what they say changed, not whether there are any.
      if (file === '.npmrc') writeFileSync(join(dir, '.npmrc'), 'registry=https://registry.npmjs.org/\n');
      const edited =
        file === 'package.json'
          ? read('package.json').replace('"private": true', '"private": true, "description": "mine"')
          : 'registry=https://registry.example.com/\n';
      const changing = changePackage(c, { add: 'zod@4.1.0' }, opening);
      await until(() => npm.runs.length === 1);
      writeFileSync(join(dir, file), edited);
      const lock = read('package-lock.json');
      release();
      expect((await changing).message).toMatch(/changed while the package was being worked out/);
      expect(read(file)).toBe(edited);
      expect(read('package-lock.json')).toBe(lock);
    });

  it('refuses a change npm reports done but did not make, and one Developer mode was turned off for meanwhile', async () => {
    const { c, opening, read } = await opened();
    const before = read('package.json');
    // npm settings of the author's own (save=false) leave the files as they were, and npm still succeeds.
    npm.answer = (files) => files;
    expect(await changePackage(c, { add: 'zod' }, opening)).toEqual({
      ok: false,
      message: 'npm didn’t change the project’s package files for “zod”, so nothing was changed. Check the project’s npm settings (.npmrc).'
    });
    npm.answer = addZod;
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    const changing = changePackage(c, { add: 'zod@4.1.0' }, opening);
    await until(() => npm.runs.length === 2);
    settings.developerMode = false;
    release();
    expect((await changing).message).toBe('Developer mode was turned off, so the project’s packages were not changed.');
    expect(read('package.json')).toBe(before);
  });

  it('refuses an update npm settings would move to another part of package.json', async () => {
    const { c, dir, opening, read } = await opened();
    const pkg = JSON.parse(read('package.json'));
    writeFileSync(
      join(dir, 'package.json'),
      `${JSON.stringify({ ...pkg, peerDependencies: { three: '0.170.0' }, peerDependenciesMeta: { three: { optional: true } } }, null, 2)}\n`
    );
    // Trusted as the author would trust it on reopening.
    const { createHash } = await import('node:crypto');
    const config = ['package.json', 'package-lock.json', 'vite.config.js', 'vite.config.ts', 'svelte.config.js'].map((f) =>
      existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : ''
    );
    settings.trusted.set(dir, createHash('sha256').update(config.join('\n--\n')).digest('hex'));
    const before = read('package.json');
    // `save-prod` in the author's npm settings: the optional peer becomes a dependency.
    npm.answer = (files) => {
      const next = JSON.parse(files['package.json']);
      delete next.peerDependencies;
      delete next.peerDependenciesMeta;
      next.dependencies = { three: '0.171.0' };
      return { 'package.json': JSON.stringify(next), 'package-lock.json': files['package-lock.json'] };
    };
    expect((await changePackage(c, { add: 'three@latest' }, opening)).message).toMatch(
      /npm would move “three” to another part of package\.json/
    );
    // Kept optional, it is updated.
    npm.answer = (files) => ({
      'package.json': files['package.json'].replace('"three": "0.170.0"', '"three": "0.171.0"'),
      'package-lock.json': files['package-lock.json']
    });
    expect(await changePackage(c, { add: 'three@latest' }, opening)).toMatchObject({ ok: true, message: 'Updated “three” 0.171.0.' });
    expect(read('package.json')).toBe(before.replace('"three": "0.170.0"', '"three": "0.171.0"'));
  });

  it('stops the preview at the trust check when the build settings change while the tools are set up for a new package', async () => {
    const { c, dir, opening } = await opened();
    npm.answer = addZod;
    npm.duringInstall = (d) => writeFileSync(join(d, 'vite.config.js'), 'export default { plugins: [] };\n');
    // The setup fails at the trust check, and the files are never put back over the settings changed meanwhile.
    expect(await changePackage(c, { add: 'zod@4.1.0' }, opening)).toEqual({
      ok: false,
      message: expect.stringMatching(
        /website tools couldn’t be set up for the change[\s\S]*weren’t put back over them[\s\S]*package\.json and package-lock\.json still differ/
      ),
      stillDiffer: ['package.json', 'package-lock.json']
    });
    expect(c.snapshot()?.runtime).toMatchObject({
      state: 'error',
      message: expect.stringMatching(/build settings changed outside SiteOrigin Builder/)
    });
    expect(existsSync(join(dir, 'vite.config.js'))).toBe(true);
  });

  it('starts the preview of a project whose lock npm writes as it sets the tools up, with no review asked', async () => {
    npm.duringInstall = (d) => {
      if (!existsSync(join(d, 'package-lock.json'))) copyFileSync(join(starter, 'package-lock.json'), join(d, 'package-lock.json'));
    };
    const { c, read } = await opened({ lock: false });
    expect(c.snapshot()?.runtime.state).toBe('ready');
    expect(read('package-lock.json')).toBe(readFileSync(join(starter, 'package-lock.json'), 'utf8'));
    // The lock is trusted with the package.json it was made from: starting again asks for no review either.
    await c.startRuntime();
    expect(c.snapshot()?.runtime.state).toBe('ready');
  });

  it('refuses a removal when code importing the package is saved while npm works it out', async () => {
    const { c, opening, read } = await opened();
    npm.answer = addZod;
    expect((await changePackage(c, { add: 'zod@4.1.0' }, opening)).ok).toBe(true);
    npm.answer = (files) => {
      const pkg = JSON.parse(files['package.json']);
      delete pkg.dependencies;
      return { 'package.json': `${JSON.stringify(pkg, null, 2)}\n`, 'package-lock.json': files['package-lock.json'] };
    };
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    const removing = changePackage(c, { remove: 'zod' }, opening);
    await until(() => npm.runs.length === 2);
    const source = `<script>\n\timport { z } from 'zod';\n</script>\n\n<p>{String(z)}</p>\n`;
    expect(
      await c.session!.apply(
        { operations: [{ type: 'component.createCode', name: 'Late', source }] },
        { label: 'Create Late', codeAllowed: true }
      )
    ).toMatchObject({ ok: true });
    release();
    expect(await removing).toEqual({
      ok: false,
      message: '“zod” is still used by the code component “Late”. Remove that use first.'
    });
    expect(JSON.parse(read('package.json')).dependencies).toEqual({ zod: '4.1.0' });
  });

  it('refuses to remove a package an endpoint, a stylesheet or a script uses, naming each place (#4633)', async () => {
    const { c, dir, opening, read } = await opened();
    npm.answer = addZod;
    expect((await changePackage(c, { add: 'zod@4.1.0' }, opening)).ok).toBe(true);
    mkdirSync(join(dir, 'src/routes/api/orders'), { recursive: true });
    writeFileSync(
      join(dir, 'src/routes/api/orders/+server.ts'),
      `import { z } from 'zod/mini';\nexport const GET = () => new Response(String(z));\n`
    );
    writeFileSync(join(dir, 'src/zod.css'), `@import 'zod/styles.css';\n`);
    const pkg = JSON.parse(read('package.json'));
    pkg.scripts.schema = 'zod --emit';
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, '\t')}\n`);
    settings.trusted.set(dir, await configHashOf(dir));
    const r = await changePackage(c, { remove: 'zod' }, opening);
    expect(r).toEqual({
      ok: false,
      message:
        '“zod” is still used by the “schema” script in package.json, src/routes/api/orders/+server.ts and src/zod.css. Remove those uses first.'
    });
    expect(npm.runs).toHaveLength(1);
    expect(JSON.parse(read('package.json')).dependencies).toEqual({ zod: '4.1.0' });
    // Package Details is told each spot.
    const usage = await c.packageUsage(opening, 'zod');
    expect(usage).toMatchObject({ ok: true, usage: { name: 'zod', complete: true } });
    expect(usage.ok && usage.usage.spots.map((s) => [s.file, s.line, s.kind, s.subpath])).toEqual([
      ['package.json', expect.any(Number), 'script', null],
      ['src/routes/api/orders/+server.ts', 1, 'import', 'mini'],
      ['src/zod.css', 1, 'css', 'styles.css']
    ]);
    expect(await c.packageUsage('another-opening', 'zod')).toMatchObject({ ok: false });
    expect(await c.packageUsage(opening, '../zod')).toMatchObject({ ok: false });
  });

  it('refuses a removal when a helper using the package is written while npm works it out (#4633)', async () => {
    const { c, dir, opening, read } = await opened();
    npm.answer = addZod;
    expect((await changePackage(c, { add: 'zod@4.1.0' }, opening)).ok).toBe(true);
    npm.answer = (files) => {
      const p = JSON.parse(files['package.json']);
      delete p.dependencies;
      return { 'package.json': `${JSON.stringify(p, null, 2)}\n`, 'package-lock.json': files['package-lock.json'] };
    };
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    const removing = changePackage(c, { remove: 'zod' }, opening);
    await until(() => npm.runs.length === 2);
    writeFileSync(join(dir, 'src/lib/schema.js'), `export const s = await import('zod');\n`);
    release();
    expect(await removing).toEqual({ ok: false, message: '“zod” is still used by src/lib/schema.js. Remove that use first.' });
    expect(JSON.parse(read('package.json')).dependencies).toEqual({ zod: '4.1.0' });
  });

  it('refuses to remove a package a code component imports, naming it, and removes it once nothing does', async () => {
    const { c, opening, read } = await opened();
    npm.answer = addZod;
    expect((await changePackage(c, { add: 'zod@4.1.0' }, opening)).ok).toBe(true);
    const source = `<script>\n\timport { z } from 'zod';\n</script>\n\n<p>{String(z)}</p>\n`;
    expect(
      await c.session!.apply(
        { operations: [{ type: 'component.createCode', name: 'Schema', source }] },
        { label: 'Create Schema', codeAllowed: true }
      )
    ).toMatchObject({ ok: true });
    const r = await changePackage(c, { remove: 'zod' }, opening);
    expect(r).toEqual({ ok: false, message: '“zod” is still used by the code component “Schema”. Remove that use first.' });
    expect(npm.runs).toHaveLength(1);
    // Its import gone, it goes.
    const def = Object.values(c.session!.state.components).find((d) => d.name === 'Schema')!;
    expect(
      await c.session!.apply(
        { operations: [{ type: 'component.updateSource', definitionId: def.id, source: '<p>Plain</p>\n' }] },
        { label: 'Edit Schema', codeAllowed: true }
      )
    ).toMatchObject({ ok: true });
    npm.answer = (files) => {
      const pkg = JSON.parse(files['package.json']);
      delete pkg.dependencies;
      return { 'package.json': `${JSON.stringify(pkg, null, 2)}\n`, 'package-lock.json': files['package-lock.json'] };
    };
    expect(await changePackage(c, { remove: 'zod' }, opening)).toMatchObject({ ok: true, message: 'Removed “zod”.' });
    expect(npm.runs[1]).toMatchObject({ command: 'uninstall', options: [], spec: 'zod' });
    expect(JSON.parse(read('package.json')).dependencies).toBeUndefined();
  });

  it('stops npm and writes nothing when the project closes while the change is worked out, or was asked in an opening since closed', async () => {
    const { c, dir, opening, read } = await opened();
    npm.answer = addZod;
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    const before = read('package.json');
    const changing = changePackage(c, { add: 'zod' }, opening);
    await until(() => npm.runs.length === 1);
    // Closing waits for the change, which it stops: npm is never let go.
    await c.close();
    expect(await changing).toEqual({ ok: false, message: 'The project was closed before its packages could be changed.' });
    expect(npm.aborted).toBe(1);
    release();
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before);
    expect(await changePackage(c, { add: 'zod' }, opening)).toEqual({
      ok: false,
      message: 'The project was closed before its packages could be changed.'
    });
    // Opened again, it is another opening: a change asked in the one before changes nothing.
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready');
    expect(c.snapshot()!.workspaceKey).not.toBe(opening);
    expect(await changePackage(c, { add: 'zod' }, opening)).toEqual({
      ok: false,
      message: 'The project was closed before its packages could be changed.'
    });
    expect(npm.runs).toHaveLength(1);
  });
});

/** What npm makes of the files for `zod@5.0.0`, over the 4.1.0 addZod gives. */
const updateZod = (files: Files): Files => {
  const lock = JSON.parse(files['package-lock.json']);
  lock.packages[''].dependencies.zod = '5.0.0';
  lock.packages['node_modules/zod'].version = '5.0.0';
  return {
    'package.json': files['package.json'].replace('"zod": "4.1.0"', '"zod": "5.0.0"'),
    'package-lock.json': `${JSON.stringify(lock, null, 2)}\n`
  };
};

/** Zod as the website tools would set it up, its `exports` naming each path a project may import. */
const setUpZod = (dir: string, version: string, exports: Record<string, string>) => {
  const at = join(dir, 'node_modules', 'zod');
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'package.json'), JSON.stringify({ name: 'zod', version, exports }));
  for (const file of new Set(Object.values(exports))) writeFileSync(join(at, file), 'export const z = {};\n');
};

/** The packages:progress events sent for the work named `id`. */
const progressOf = (id: string) =>
  sent
    .filter(([channel, p]) => channel === 'packages:progress' && (p as PackageChangeProgress).id === id)
    .map(([, p]) => p as PackageChangeProgress);

describe('reviewing, following, checking and rolling back a change to the packages (#4634)', () => {
  it('works a change out for review without touching the project, and makes it only once, as reviewed', async () => {
    const { c, opening, read } = await opened();
    npm.answer = addZod;
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    const installs = npm.installs;
    const trusts = settings.trusts;
    const r = await c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r1');
    expect(r).toEqual({
      ok: true,
      review: {
        token: expect.any(String),
        title: 'Add “zod”',
        diff: [
          {
            name: 'zod',
            change: 'added',
            section: 'dependencies',
            wantedBefore: null,
            wantedAfter: '4.1.0',
            resolvedBefore: null,
            resolvedAfter: '4.1.0',
            major: false
          }
        ]
      }
    });
    // Nothing of the project changed: its files, its trust, its tools, its preview.
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    expect(npm.installs).toBe(installs);
    expect(settings.trusts).toBe(trusts);
    expect(c.snapshot()?.runtime.state).toBe('ready');
    // A token it never gave is refused; its own makes the change once, with no second run of npm.
    expect((await c.applyPackageChange(opening, 'not-it', 'a0')).message).toMatch(/no longer waiting to be made/);
    const made = await c.applyPackageChange(opening, r.review!.token, 'a1');
    expect(made).toMatchObject({ ok: true, message: 'Added “zod” 4.1.0.' });
    expect(npm.runs).toHaveLength(1);
    expect(read('package.json')).toBe(addZod({ 'package.json': before.pkg, 'package-lock.json': before.lock })['package.json']);
    expect((await c.applyPackageChange(opening, r.review!.token, 'a2')).message).toMatch(/no longer waiting to be made/);
  });

  it('lets a review go when the dialog says so, and reviews nothing for a change npm makes no difference with', async () => {
    const { c, opening } = await opened();
    npm.answer = addZod;
    const r = await c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r1');
    c.cancelPackageChange(opening);
    expect((await c.applyPackageChange(opening, r.review!.token, 'a1')).message).toMatch(/no longer waiting to be made/);
    // Made, then asked for again: npm makes no difference, so there is nothing to review.
    expect(
      await c.applyPackageChange(opening, (await c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r2')).review!.token, 'a2')
    ).toMatchObject({
      ok: true
    });
    npm.answer = (files) => files;
    const runs = npm.runs.length;
    expect(await c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r3')).toEqual({
      ok: true,
      message: 'The project already has that version of “zod”.'
    });
    expect(npm.runs).toHaveLength(runs + 1);
  });

  it('sends each step with npm’s output cleaned of secrets', async () => {
    const { c, opening } = await opened();
    npm.answer = addZod;
    const r = await c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r1');
    await c.applyPackageChange(opening, r.review!.token, 'a1');
    const review = progressOf('r1');
    expect(review[0]).toMatchObject({ opening, phase: 'resolving', step: 1, total: 3, cancellable: true });
    const applying = progressOf('a1');
    expect(applying.map((p) => p.phase).filter((p, i, all) => all.indexOf(p) === i)).toEqual(['installing', 'verifying']);
    expect(applying.find((p) => p.phase === 'verifying')).toMatchObject({ step: 3, total: 3 });
    // npm's lines come as they are written (the last of them when the step ends), never with what a web address carries.
    expect(review.at(-1)!.log).toBe('npm http fetch GET 200 https://…@registry.example.com/zod?… 12ms\nadded 1 package in 1s');
    expect(applying.at(-1)!.log).toContain('npm warn deprecated old@1.0.0');
    const log = [...review, ...applying].map((p) => p.log).join('\n');
    expect(log).not.toMatch(/hunter22|s3cret|me:/);
  });

  it('stops npm when the author cancels while the change is worked out, changing nothing', async () => {
    const { c, opening, read } = await opened();
    npm.answer = addZod;
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    const before = read('package.json');
    const reviewing = c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r1');
    await until(() => npm.runs.length === 1);
    // Another's id stops nothing.
    c.cancelPackageChange(opening, 'someone-else');
    await new Promise((r) => setTimeout(r, 20));
    expect(npm.aborted).toBe(0);
    c.cancelPackageChange(opening, 'r1');
    expect(await reviewing).toEqual({ ok: false, message: 'Stopped. Nothing was changed.' });
    expect(npm.aborted).toBe(1);
    release();
    expect(read('package.json')).toBe(before);
    expect(c.snapshot()?.runtime.state).toBe('ready');
  });

  it('puts the files back and sets the tools up again when the author cancels while the tools are set up', async () => {
    const { c, opening, read } = await opened();
    npm.answer = addZod;
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    const r = await c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r1');
    const installs = npm.installs;
    npm.duringInstall = () => {
      npm.duringInstall = null;
      c.cancelPackageChange(opening, 'a1');
    };
    expect(await c.applyPackageChange(opening, r.review!.token, 'a1')).toEqual({
      ok: false,
      message: 'Stopped. The package files were put back as they were.',
      rolledBack: true
    });
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    // The setup for the new files was stopped, then the tools were set up for the old ones again, and trusted as they were.
    expect(npm.installsAborted).toBe(1);
    expect(npm.installs).toBe(installs + 2);
    expect(progressOf('a1').some((p) => p.phase === 'restoring' && !p.cancellable)).toBe(true);
    expect(c.snapshot()?.runtime.state).toBe('ready');
    expect((await c.projectPackages()).locked).toBeNull();
  });

  it('rolls an update back when the code components’ imports no longer find what they import', async () => {
    const { c, dir, opening, read } = await opened();
    npm.answer = addZod;
    // Zod 4 exports `zod/v4`; 5 doesn't. Neither exports `zod/v3`.
    const zodAsDeclared = (d: string) => {
      const version = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')).dependencies.zod as string;
      setUpZod(d, version, version === '4.1.0' ? { '.': './index.js', './v4': './v4.js' } : { '.': './index.js' });
    };
    npm.duringInstall = zodAsDeclared;
    expect((await changePackage(c, { add: 'zod@4.1.0' }, opening)).ok).toBe(true);
    for (const [name, path] of [
      ['Schema', 'zod/v4'],
      ['Old', 'zod/v3']
    ]) {
      const source = `<script>\n\timport { z } from '${path}';\n</script>\n\n<p>{String(z)}</p>\n`;
      expect(
        await c.session!.apply(
          { operations: [{ type: 'component.createCode', name, source }] },
          { label: `Create ${name}`, codeAllowed: true }
        )
      ).toMatchObject({ ok: true });
    }
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    // Its next major version no longer exports a path the code imports; the import broken before the change isn't its doing.
    npm.answer = updateZod;
    const r = await c.reviewPackageChange({ add: 'zod@latest' }, opening, 'r1');
    expect(r.review?.diff).toEqual([expect.objectContaining({ name: 'zod', change: 'changed', wantedAfter: '5.0.0', major: true })]);
    const made = await c.applyPackageChange(opening, r.review!.token, 'a1');
    expect(made).toEqual({
      ok: false,
      message:
        'The code components’ imports were checked against the change, and some no longer work. The package files were put back as they were.',
      rolledBack: true,
      problems: ['“Schema” imports “zod/v4”, which the project’s packages don’t have now.']
    });
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    // The tools were set up for the files put back, and the import finds its file again.
    expect(JSON.parse(readFileSync(join(dir, 'node_modules', 'zod', 'package.json'), 'utf8'))).toMatchObject({
      version: '4.1.0',
      exports: { './v4': './v4.js' }
    });
    expect(c.snapshot()?.runtime.state).toBe('ready');
  });

  it('rolls the last change back at a click, once, and never over package files edited since', async () => {
    const { c, dir, opening, read } = await opened();
    npm.answer = addZod;
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    const made = await changePackage(c, { add: 'zod@4.1.0' }, opening);
    expect(made).toMatchObject({ ok: true, undo: expect.any(String) });
    const undo = (made as { undo: string }).undo;
    expect(await c.rollbackPackageChange(opening, undo, 'b1')).toEqual({
      ok: true,
      message: 'Rolled the change back: the package files are as they were.',
      rolledBack: true
    });
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    expect((await c.projectPackages()).locked).toBeNull();
    // The rollback set the tools up for the files it put back, itself.
    expect(progressOf('b1').some((p) => p.phase === 'restoring' && p.log.includes('npm warn deprecated old@1.0.0'))).toBe(true);
    expect(c.snapshot()?.runtime.state).toBe('ready');
    expect((await c.rollbackPackageChange(opening, undo, 'b2')).message).toMatch(/can no longer be rolled back/);
    // Changed again, then package.json edited outside the app: the edit is kept, and what still differs is named.
    const again = (await changePackage(c, { add: 'zod@4.1.0' }, opening)) as { undo: string };
    const edited = read('package.json').replace('"private": true', '"private": true, "description": "mine"');
    writeFileSync(join(dir, 'package.json'), edited);
    expect(await c.rollbackPackageChange(opening, again.undo, 'b3')).toEqual({
      ok: false,
      message: expect.stringMatching(
        /weren’t put back over them\. package\.json and package-lock\.json still differ from before the change\./
      ),
      stillDiffer: ['package.json', 'package-lock.json']
    });
    expect(read('package.json')).toBe(edited);
  });

  it('updates the packages chosen as one change, each to the exact version chosen, and refuses any it can’t (#4632)', async () => {
    const { c, opening, read } = await opened({
      pkg: (m) => {
        m.dependencies = { ...m.dependencies, zod: '4.1.0', marked: '^9.0.0', formatter: 'npm:actual-formatter@^1.0.0' };
        m.devDependencies = { ...m.devDependencies, 'my-dev': '1.0.0' };
      }
    });
    for (const [update, message] of [
      [['svelte@5.99.0'], /website’s own tools/],
      [['formatter@2.0.0'], /isn’t one of the project’s packages from npm/],
      [['left-pad@1.3.0'], /isn’t one of the project’s packages from npm/],
      [['zod@^4.2.0'], /names no exact version/],
      [['zod@latest'], /names no exact version/],
      [['zod@4.2.0', 'zod@4.3.0'], /named twice/],
      [[], /Choose the packages/]
    ] as const)
      expect(await c.reviewPackageChange({ update }, opening, 'r0')).toMatchObject({ ok: false, message: expect.stringMatching(message) });
    expect(npm.runs).toEqual([]);
    const bump =
      (to: Record<string, string>) =>
      (files: Files): Files => {
        const pkg = JSON.parse(files['package.json']);
        const lock = JSON.parse(files['package-lock.json']);
        for (const [name, version] of Object.entries(to)) {
          for (const section of ['dependencies', 'devDependencies']) if (pkg[section]?.[name]) pkg[section][name] = version;
          lock.packages[`node_modules/${name}`] = { version, resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz` };
        }
        return { 'package.json': `${JSON.stringify(pkg, null, 2)}\n`, 'package-lock.json': `${JSON.stringify(lock, null, 2)}\n` };
      };
    // npm settles on another version than one chosen: nothing is offered to apply.
    npm.answer = bump({ zod: '4.2.0', marked: '15.0.0' });
    expect(await c.reviewPackageChange({ update: ['zod@4.2.0', 'marked@16.0.0'] }, opening, 'r1')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/didn’t settle on “marked” 16\.0\.0/)
    });
    npm.answer = bump({ zod: '4.2.0', marked: '16.0.0' });
    const runs = npm.runs.length;
    const r = await c.reviewPackageChange({ update: ['zod@4.2.0', 'marked@16.0.0'] }, opening, 'r2');
    expect(npm.runs).toHaveLength(runs + 1);
    // One resolution of every version chosen, each kept where package.json has it.
    expect(npm.runs.at(-1)).toEqual(
      expect.objectContaining({ command: 'install', options: ['--save-exact'], spec: ['zod@4.2.0', 'marked@16.0.0'] })
    );
    expect(r.review?.title).toBe('Update 2 packages');
    expect(r.review?.diff.map((d) => [d.name, d.wantedBefore, d.wantedAfter, d.resolvedAfter])).toEqual([
      ['marked', '^9.0.0', '16.0.0', '16.0.0'],
      ['zod', '4.1.0', '4.2.0', '4.2.0']
    ]);
    expect(await c.applyPackageChange(opening, r.review!.token, 'a1')).toMatchObject({ ok: true, message: 'Updated 2 packages.' });
    expect(JSON.parse(read('package.json')).dependencies).toMatchObject({ zod: '4.2.0', marked: '16.0.0' });
  });

  it('puts the files back when saving them as trusted fails, before anything runs from them', async () => {
    const { c, opening, read } = await opened();
    npm.answer = addZod;
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    const r = await c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r1');
    const installs = npm.installs;
    settings.trustFails = 1;
    expect(await c.applyPackageChange(opening, r.review!.token, 'a1')).toEqual({
      ok: false,
      message: 'Saving the new package files as trusted failed. The package files were put back as they were.',
      rolledBack: true
    });
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    // No tools were ever set up for the new files.
    expect(npm.installs).toBe(installs + 1);
    expect((await c.projectPackages()).locked).toBeNull();
  });

  it('stops a change still being worked out when Packages closes, and lets one waiting for review go', async () => {
    const { c, opening } = await opened();
    npm.answer = addZod;
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    const reviewing = c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r1');
    await until(() => npm.runs.length === 1);
    c.cancelPackageChange(opening);
    expect(await reviewing).toEqual({ ok: false, message: 'Stopped. Nothing was changed.' });
    expect(npm.aborted).toBe(1);
    release();
  });

  it('refuses package work while other package work runs', async () => {
    const { c, opening } = await opened();
    npm.answer = addZod;
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    const first = c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r1');
    await until(() => npm.runs.length === 1);
    expect(await c.reviewPackageChange({ add: 'zod@4.1.0' }, opening, 'r2')).toEqual({
      ok: false,
      message: 'The project’s packages are already being changed. Wait for that to finish, then try again.'
    });
    release();
    expect((await first).ok).toBe(true);
  });
});

/** What npm makes of the files for `vitest@5.1.1` saved as a dev dependency: in package.json and the lock. */
const addVitest = (files: Files): Files => {
  const pkg = JSON.parse(files['package.json']);
  pkg.devDependencies = { ...pkg.devDependencies, vitest: '5.1.1' };
  const lock = JSON.parse(files['package-lock.json']);
  lock.packages[''].devDependencies = { ...lock.packages[''].devDependencies, vitest: '5.1.1' };
  lock.packages['node_modules/vitest'] = {
    version: '5.1.1',
    resolved: 'https://registry.npmjs.org/vitest/-/vitest-5.1.1.tgz',
    dev: true,
    license: 'MIT'
  };
  return { 'package.json': `${JSON.stringify(pkg, null, '\t')}\n`, 'package-lock.json': `${JSON.stringify(lock, null, '\t')}\n` };
};

/** The test check once it has ended. */
async function testRun(c: InstanceType<typeof Controller>, opening: string, runId: string): Promise<ProjectCheckRun> {
  for (let i = 0; i < 300; i++) {
    const run = (await c.projectChecks(opening)).find((r) => r.runId === runId);
    if (run && run.status !== 'running') return run;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('the test run never ended');
}

describe('Vitest, given to a project with its first test (#3821)', () => {
  it('sets Vitest up when the code workspace makes the first test, then runs it; Project health lists it before and after', async () => {
    const { c, dir, opening, read } = await opened();
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    expect(JSON.parse(before.pkg).scripts.test).toBeUndefined();
    expect((await c.projectPackages()).packages.some((p) => p.name === 'vitest')).toBe(false);
    npm.answer = addVitest;
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    const installs = npm.installs;
    const making = c.createCodeFile(opening, 'src/lib/helpers.test.ts');
    await until(() => npm.runs.length === 1);
    // The file is made, and npm works Vitest in, pinned, as a dev dependency, with the script that runs it.
    expect(existsSync(join(dir, 'src/lib/helpers.test.ts'))).toBe(true);
    expect(npm.runs[0]).toMatchObject({
      command: 'install',
      options: ['--save-exact', '--save-dev'],
      spec: 'vitest@5.1.1',
      files: { 'package-lock.json': before.lock }
    });
    const asked = JSON.parse(npm.runs[0].files['package.json'] as string);
    expect(asked.scripts).toEqual({ ...JSON.parse(before.pkg).scripts, test: 'vitest run' });
    expect((npm.runs[0].files['package.json'] as string).startsWith('{\n\t"name"')).toBe(true);
    expect(read('package.json')).toBe(before.pkg);
    release();
    expect(await making).toEqual({ ok: true, path: 'src/lib/helpers.test.ts' });
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts.test).toBe('vitest run');
    expect(pkg.devDependencies.vitest).toBe('5.1.1');
    expect(JSON.parse(read('package-lock.json')).packages['node_modules/vitest'].version).toBe('5.1.1');
    // Installed with the preview's own progress, trusted as written, and listed as one of the project's own.
    expect(npm.installs).toBe(installs + 1);
    expect(c.snapshot()?.runtime.state).toBe('ready');
    const list = await c.projectPackages();
    expect(list.locked).toBeNull();
    expect(list.packages.find((p) => p.name === 'vitest')).toMatchObject({ wanted: '5.1.1', section: 'devDependencies', tool: false });
    // A second test needs nothing more, and the tests run.
    expect(await c.createCodeFile(opening, 'src/lib/more.spec.ts')).toEqual({ ok: true, path: 'src/lib/more.spec.ts' });
    expect(npm.runs).toHaveLength(1);
    let runs = 0;
    c.projectTestRunner = async () => (runs++, { status: 'passed', exitCode: 0, summary: 'The tests passed.' });
    const started = await c.runProjectCheck(opening, 'test');
    const done = await testRun(c, opening, started.ok ? started.run.runId : '');
    expect(done, done.summary).toMatchObject({ status: 'passed' });
    expect(runs).toBe(1);
  });

  it('sets Vitest up when Run tests finds a test made outside the app, saying so before the tests’ own output', async () => {
    const { c, dir, opening, read } = await opened();
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'tests', 'hello.spec.ts'), "import { expect, it } from 'vitest';\nit('adds', () => expect(1 + 1).toBe(2));\n");
    npm.answer = addVitest;
    c.projectTestRunner = async (opts) => (
      opts.onOutput(['✓ tests/hello.spec.ts (1 test)']),
      { status: 'passed', exitCode: 0, summary: 'The tests passed.' }
    );
    const started = await c.runProjectCheck(opening, 'test');
    const run = await testRun(c, opening, started.ok ? started.run.runId : '');
    expect(run).toMatchObject({ status: 'passed' });
    expect(run.lines).toEqual([
      'Setting up Vitest to run the project’s tests…',
      'Added Vitest 5.1.1 and the test script "vitest run" to package.json.',
      '',
      '✓ tests/hello.spec.ts (1 test)'
    ]);
    expect(npm.runs).toHaveLength(1);
    expect(JSON.parse(read('package.json')).scripts.test).toBe('vitest run');
  });

  it('installs nothing for a project with no test, one with a test script of its own, or one with a Vitest of its own', async () => {
    const plain = await opened();
    const started = await plain.c.runProjectCheck(plain.opening, 'test');
    expect(await testRun(plain.c, plain.opening, started.ok ? started.run.runId : '')).toMatchObject({
      status: 'not-started',
      summary: expect.stringMatching(/^No test files were found/)
    });
    // A file that is not a test brings nothing.
    expect(await plain.c.createCodeFile(plain.opening, 'src/lib/helpers.ts')).toEqual({ ok: true, path: 'src/lib/helpers.ts' });
    await plain.c.close();
    const own = await opened({ pkg: (m) => void (m.scripts.test = 'node --test') });
    const ownPkg = own.read('package.json');
    expect(await own.c.createCodeFile(own.opening, 'src/lib/a.test.js')).toEqual({ ok: true, path: 'src/lib/a.test.js' });
    expect(own.read('package.json')).toBe(ownPkg);
    // Its runner is not Vitest: the new test starts empty rather than importing a package the project doesn't have.
    expect(own.read('src/lib/a.test.js')).toBe('');
    await own.c.close();
    // Vitest at the version the author chose: only the script that runs it is added.
    const chosen = await opened({ pkg: (m) => void (m.devDependencies.vitest = '^5.0.0') });
    const lock = chosen.read('package-lock.json');
    expect(await chosen.c.createCodeFile(chosen.opening, 'src/lib/a.test.ts')).toEqual({ ok: true, path: 'src/lib/a.test.ts' });
    const pkg = JSON.parse(chosen.read('package.json'));
    expect(pkg.scripts.test).toBe('vitest run');
    expect(pkg.devDependencies.vitest).toBe('^5.0.0');
    expect(chosen.read('package-lock.json')).toBe(lock);
    expect(chosen.read('src/lib/a.test.ts')).toContain("from 'vitest'");
    expect(npm.runs).toEqual([]);
  });

  it('keeps the test made and the package files as they were when npm can’t reach the registry', async () => {
    const { c, dir, opening, read } = await opened();
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    npm.fail = Object.assign(new Error('Installing dependencies failed (exit 1). npm error network'), { code: 'ENOTFOUND' });
    const made = await c.createCodeFile(opening, 'src/lib/helpers.test.ts');
    expect(made).toMatchObject({
      ok: true,
      path: 'src/lib/helpers.test.ts',
      warning: expect.stringContaining('The npm registry couldn’t be reached (ENOTFOUND)')
    });
    expect(existsSync(join(dir, 'src/lib/helpers.test.ts'))).toBe(true);
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    expect(c.snapshot()?.runtime.state).toBe('ready');
  });

  it('writes nothing when the test run is stopped while npm works Vitest in, or the project closes', async () => {
    const { c, dir, opening, read } = await opened();
    writeFileSync(join(dir, 'src', 'a.test.ts'), "import { it } from 'vitest';\nit('runs', () => {});\n");
    const before = { pkg: read('package.json'), lock: read('package-lock.json') };
    npm.answer = addVitest;
    let release = () => {};
    npm.hold = new Promise<void>((r) => (release = r));
    let runs = 0;
    c.projectTestRunner = async () => (runs++, { status: 'passed', exitCode: 0, summary: '' });
    const started = await c.runProjectCheck(opening, 'test');
    const runId = started.ok ? started.run.runId : '';
    await until(() => npm.runs.length === 1);
    // While npm works, the run says what it is doing.
    expect((await c.projectChecks(opening)).find((r) => r.runId === runId)).toMatchObject({
      status: 'running',
      lines: ['Setting up Vitest to run the project’s tests…']
    });
    await c.stopProjectCheck(opening, runId);
    expect(await testRun(c, opening, runId)).toMatchObject({ status: 'cancelled' });
    expect(npm.aborted).toBe(1);
    expect(read('package.json')).toBe(before.pkg);
    expect(read('package-lock.json')).toBe(before.lock);
    expect(runs).toBe(0);
    // Again, and the project closes meanwhile.
    const again = await c.runProjectCheck(opening, 'test');
    expect(again.ok).toBe(true);
    await until(() => npm.runs.length === 2);
    await c.close();
    release();
    expect(npm.aborted).toBe(2);
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before.pkg);
    expect(readFileSync(join(dir, 'package-lock.json'), 'utf8')).toBe(before.lock);
    expect(runs).toBe(0);
  });

  it('says so, at Create and at Run tests, when Vitest is added but the website tools can’t be set up for it', async () => {
    const { c, dir, opening, read } = await opened();
    const other = await opened();
    npm.answer = addVitest;
    npm.installFails = true;
    const made = await c.createCodeFile(opening, 'src/lib/helpers.test.ts');
    expect(made).toMatchObject({
      ok: true,
      path: 'src/lib/helpers.test.ts',
      warning: expect.stringContaining('the website tools couldn’t be set up for it yet')
    });
    // The package files changed as npm worked them out: the tools are set up for them once the download can be made.
    expect(JSON.parse(read('package.json')).devDependencies.vitest).toBe('5.1.1');
    // A test found outside the app in a project in the same state: the run says why it can't start.
    writeFileSync(join(other.dir, 'src', 'b.test.ts'), '');
    let runs = 0;
    other.c.projectTestRunner = async () => (runs++, { status: 'passed', exitCode: 0, summary: '' });
    const started = await other.c.runProjectCheck(other.opening, 'test');
    expect(await testRun(other.c, other.opening, started.ok ? started.run.runId : '')).toMatchObject({
      status: 'not-started',
      summary: expect.stringContaining('the website tools couldn’t be set up for it yet')
    });
    expect(runs).toBe(0);
    expect(existsSync(join(dir, 'src/lib/helpers.test.ts'))).toBe(true);
  });

  it('sets Vitest up when a file is renamed into the project’s first test', async () => {
    const { c, dir, opening, read } = await opened();
    writeFileSync(join(dir, 'src', 'lib', 'helpers.ts'), 'export const one = 1;\n');
    npm.answer = addVitest;
    const hash = createHash('sha256').update('export const one = 1;\n').digest('hex');
    expect(await c.renameCodeFile(opening, 'src/lib/helpers.ts', 'src/lib/helpers.spec.js', hash)).toMatchObject({ ok: true });
    expect(npm.runs).toHaveLength(1);
    expect(JSON.parse(read('package.json')).scripts.test).toBe('vitest run');
  });
});

describe('looking packages up on the npm registry (#4631)', () => {
  it('asks nothing until the author allows it for the project, keeps that out of the project, and answers only the project asked in', async () => {
    const { c, dir, opening } = await opened();
    const fetches: string[] = [];
    let hold: Promise<void> | null = null;
    vi.stubGlobal('fetch', async (url: string) => {
      fetches.push(url);
      if (hold) await hold;
      return new Response(JSON.stringify({ objects: [{ package: { name: 'zod', version: '4.1.0' } }] }));
    });
    try {
      expect((await c.projectPackages()).registryAllowed).toBe(false);
      expect(await c.searchPackages(opening, 'zod')).toMatchObject({
        ok: false,
        retry: false,
        message: expect.stringMatching(/isn’t turned on/)
      });
      expect(await c.packageDetails(opening, 'zod', null)).toMatchObject({ ok: false, message: expect.stringMatching(/isn’t turned on/) });
      expect(fetches).toEqual([]);
      // Only for the project open now.
      expect(await c.setPackageRegistryConsent('another-opening', true)).toMatchObject({ ok: false, allowed: false });
      expect((await c.projectPackages()).registryAllowed).toBe(false);
      const before = readdirSync(dir).sort();
      expect(await c.setPackageRegistryConsent(opening, true)).toEqual({ ok: true, allowed: true });
      expect((await c.projectPackages()).registryAllowed).toBe(true);
      // Kept in the app's settings folder, never in the project.
      expect(readdirSync(dir).sort()).toEqual(before);
      expect(await c.searchPackages(opening, 'zod')).toEqual({ ok: true, value: [{ name: 'zod', version: '4.1.0', description: null }] });
      expect(fetches).toEqual(['https://registry.npmjs.org/-/v1/search?text=zod&size=10']);
      expect(await c.searchPackages('another-opening', 'zod')).toMatchObject({ ok: false, message: expect.stringMatching(/was closed/) });
      settings.developerMode = false;
      expect(await c.searchPackages(opening, 'zod')).toMatchObject({ ok: false, message: expect.stringMatching(/Developer mode/) });
      settings.developerMode = true;
      expect(fetches).toHaveLength(1);
      // Stopped when the dialog no longer wants the answer: the request itself is aborted.
      let release = () => {};
      let aborted = 0;
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        fetches.push(url);
        await new Promise<void>((r, reject) => {
          release = r;
          init.signal?.addEventListener('abort', () => (aborted++, reject(init.signal!.reason)));
        });
        return new Response(JSON.stringify({ objects: [{ package: { name: 'zod', version: '4.1.0' } }] }));
      });
      const stopped = c.searchPackages(opening, 'zod');
      await until(() => fetches.length === 2);
      c.cancelPackageLookups('another-opening');
      expect(aborted).toBe(0);
      c.cancelPackageLookups(opening);
      expect(await stopped).toMatchObject({ ok: false, retry: true });
      expect(aborted).toBe(1);
      // Taken back while the registry answers: the request is stopped, and no answer is given.
      const revoked = c.searchPackages(opening, 'zod');
      await until(() => fetches.length === 3);
      expect(await c.setPackageRegistryConsent(opening, false)).toEqual({ ok: true, allowed: false });
      expect(await revoked).toMatchObject({ ok: false });
      expect(aborted).toBe(2);
      expect((await c.projectPackages()).registryAllowed).toBe(false);
      // Taken back after the answer came but before it was given: still no answer.
      await c.setPackageRegistryConsent(opening, true);
      const late = c.searchPackages(opening, 'zod');
      await until(() => fetches.length === 4);
      const consentFile = join(tmpdir(), 'npm-registry-consent.json');
      writeFileSync(consentFile, JSON.stringify({ projects: [] }));
      release();
      expect(await late).toMatchObject({ ok: false, message: expect.stringMatching(/isn’t turned on/) });
      // An answer that comes once the project has closed is for no one.
      const projectId = c.snapshot()!.state.manifest.projectId;
      await c.setPackageRegistryConsent(opening, true);
      const closing = c.searchPackages(opening, 'zod');
      await until(() => fetches.length === 5);
      await c.closeProject();
      release();
      expect(await closing).toMatchObject({ ok: false });
      // Closing stops what was asked, never left to run on for a project no longer open.
      expect(aborted).toBe(3);
      // A copy of the project elsewhere (the same ID, another folder) is asked again.
      const copy = temp('copy');
      cpSync(dir, copy, { recursive: true });
      expect((await c.trustAndOpen(copy)).ok).toBe(true);
      expect(c.snapshot()?.state.manifest.projectId).toBe(projectId);
      expect((await c.projectPackages()).registryAllowed).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      writeFileSync(join(tmpdir(), 'npm-registry-consent.json'), JSON.stringify({ projects: [] }));
    }
  });

  it('gives no answer stopped while its consent was read the last time (#4631)', async () => {
    const { c, opening } = await opened();
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ objects: [{ package: { name: 'zod', version: '4.1.0' } }] })));
    const consent = (c as unknown as { lifecycle: { registryConsent: { allowed: (id: string) => Promise<boolean> } } }).lifecycle
      .registryConsent;
    const allowed = consent.allowed;
    try {
      let reads = 0;
      // The read after the answer: the lookup is stopped while it reads, and the consent read still says yes.
      consent.allowed = async () => {
        if (++reads === 2) c.cancelPackageLookups(opening);
        return true;
      };
      expect(await c.searchPackages(opening, 'zod')).toMatchObject({ ok: false, message: 'The lookup was stopped.' });
      reads = 0;
      consent.allowed = async () => {
        if (++reads === 2) await c.closeProject();
        return true;
      };
      expect(await c.searchPackages(opening, 'zod')).toMatchObject({ ok: false, message: expect.stringMatching(/was closed/) });
    } finally {
      consent.allowed = allowed;
      vi.unstubAllGlobals();
    }
  });

  it('says when the project’s npm settings name a registry of their own, which adds its packages (#4631)', async () => {
    const { c, dir } = await opened();
    expect((await c.projectPackages()).ownRegistry).toBe(false);
    writeFileSync(join(dir, '.npmrc'), 'save-exact=true\n');
    expect((await c.projectPackages()).ownRegistry).toBe(false);
    writeFileSync(join(dir, '.npmrc'), 'save-exact=true\n@acme:registry=https://npm.acme.test/\n');
    expect((await c.projectPackages()).ownRegistry).toBe(true);
  });
});

/** A project with zod from the public registry and a package from a registry of its own, both set up (#4632). */
async function withPackages() {
  const at = await opened({
    pkg: (m) => {
      m.dependencies = { ...m.dependencies, zod: '^4.1.0', '@acme/private': '1.0.0' };
    },
    lockEdit: (l) => {
      l.packages['node_modules/zod'] = { version: '4.1.0', resolved: 'https://registry.npmjs.org/zod/-/zod-4.1.0.tgz' };
      l.packages['node_modules/@acme/private'] = { version: '1.0.0', resolved: 'https://npm.acme.test/@acme/private/-/private-1.0.0.tgz' };
    }
  });
  for (const [name, version] of [
    ['zod', '4.1.0'],
    ['@acme/private', '1.0.0']
  ]) {
    mkdirSync(join(at.dir, 'node_modules', name), { recursive: true });
    writeFileSync(join(at.dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
  }
  return at;
}
const noConsent = () => {
  for (const f of ['npm-registry-consent.json', 'npm-advisories-consent.json'])
    writeFileSync(join(tmpdir(), f), JSON.stringify({ projects: [] }));
};

describe('checking the project’s packages for updates and advisories (#4632)', () => {
  it('checks for updates only once looking packages up is allowed, keeps the answer for the files it read, and forgets it when taken back', async () => {
    const { c, dir, opening } = await withPackages();
    const fetches: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      fetches.push(url);
      return new Response(JSON.stringify({ name: 'zod', version: '4.3.0', repository: 'github:colinhacks/zod' }));
    });
    try {
      expect(await c.checkPackageUpdates(opening)).toMatchObject({
        ok: false,
        retry: false,
        message: expect.stringMatching(/isn’t turned on/)
      });
      expect(fetches).toEqual([]);
      await c.setPackageRegistryConsent(opening, true);
      // A second ask while one runs joins it.
      const [r, again] = await Promise.all([c.checkPackageUpdates(opening), c.checkPackageUpdates(opening)]);
      expect(again).toBe(r);
      // The package from the project's own registry is never named to the public one.
      expect(fetches).toEqual(['https://registry.npmjs.org/zod/latest']);
      expect(r).toMatchObject({
        ok: true,
        value: {
          updates: [
            { name: 'zod', installed: '4.1.0', latest: '4.3.0', kind: 'minor', releases: 'https://github.com/colinhacks/zod/releases' }
          ],
          failed: [],
          skipped: 1,
          timedOut: false
        }
      });
      expect((await c.projectPackages()).updates).toEqual(r.ok && r.value);
      // Only for the package files it read.
      writeFileSync(join(dir, '.npmrc'), 'save-exact=true\n');
      expect((await c.projectPackages()).updates).toBeNull();
      rmSync(join(dir, '.npmrc'));
      expect((await c.projectPackages()).updates).not.toBeNull();
      // Taken back, it is forgotten, and not shown when allowed again.
      await c.setPackageRegistryConsent(opening, false);
      expect((await c.projectPackages()).updates).toBeNull();
      await c.setPackageRegistryConsent(opening, true);
      expect((await c.projectPackages()).updates).toBeNull();
      expect(await c.checkPackageUpdates('another-opening')).toMatchObject({ ok: false, message: expect.stringMatching(/was closed/) });
    } finally {
      vi.unstubAllGlobals();
      noConsent();
    }
  });

  it('sends nothing when the author’s own npm settings can’t be read, or send every package to another registry', async () => {
    const { c, opening } = await withPackages();
    const fetches: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      fetches.push(url);
      return new Response('{}');
    });
    const home = mkdtempSync(join(tmpdir(), 'so-home-'));
    // The home folder npm runs with (HOME), whatever else says where npm settings are.
    vi.stubEnv('HOME', home);
    vi.stubEnv('npm_config_userconfig', join(tmpdir(), 'so-no-such-npmrc'));
    try {
      await c.setPackageRegistryConsent(opening, true);
      await c.setPackageAdvisoryConsent(opening, true);
      // Settings that are there but can't be read are never taken for none.
      mkdirSync(join(home, '.npmrc'));
      for (const r of [await c.checkPackageAdvisories(opening), await c.checkPackageUpdates(opening)])
        expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/can’t be read/) });
      expect(fetches).toEqual([]);
      // Settings that send nothing elsewhere let both ask npm, from this home folder alone.
      rmSync(join(home, '.npmrc'), { recursive: true });
      writeFileSync(join(home, '.npmrc'), 'save-exact=true\n');
      expect(await c.checkPackageUpdates(opening)).toMatchObject({ ok: true });
      expect(fetches).toEqual(['https://registry.npmjs.org/zod/latest']);
      fetches.length = 0;
      // Settings sending every package to another registry keep every one from npm.
      rmSync(join(home, '.npmrc'));
      // A scope's registry npm reads from a quoted key may be any package's, so none is sent.
      writeFileSync(join(home, '.npmrc'), '"@acme:registry" = https://npm.acme.test/\n');
      const r = await c.checkPackageAdvisories(opening);
      expect(r).toMatchObject({ ok: true, value: { checked: 0, advisories: [] } });
      expect(await c.checkPackageUpdates(opening)).toMatchObject({ ok: true, value: { updates: [], failed: [] } });
      expect(fetches).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      noConsent();
    }
  });

  it('runs the security check only with its own consent, posting nothing but the lock’s public packages, and stops when taken back', async () => {
    const { c, dir, opening, read } = await withPackages();
    const posts: Array<{ url: string; method?: string; body: string }> = [];
    let hang = false;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      posts.push({ url, method: init.method, body: String(init.body) });
      if (hang)
        await new Promise((_r, reject) => init.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true }));
      return new Response(
        JSON.stringify({
          zod: [{ id: 9, severity: 'high', title: 'Bad parse', url: 'https://github.com/advisories/GHSA-9', vulnerable_versions: '<4.2.0' }]
        })
      );
    });
    try {
      // Looking packages up allowed is not the security check allowed.
      await c.setPackageRegistryConsent(opening, true);
      expect(await c.checkPackageAdvisories(opening)).toMatchObject({
        ok: false,
        message: expect.stringMatching(/security check isn’t turned on/)
      });
      expect(posts).toEqual([]);
      expect((await c.projectPackages()).advisoriesAllowed).toBe(false);
      const before = readdirSync(dir).sort();
      expect(await c.setPackageAdvisoryConsent(opening, true)).toEqual({ ok: true, allowed: true });
      expect(readdirSync(dir).sort()).toEqual(before);
      // Kept in a file of its own in the app's settings folder, readable by the author alone.
      const file = join(tmpdir(), 'npm-advisories-consent.json');
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(file, 'utf8')).projects).toHaveLength(1);
      // Nor does it need looking packages up.
      await c.setPackageRegistryConsent(opening, false);
      const r = await c.checkPackageAdvisories(opening);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({ url: 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', method: 'POST' });
      const sent = JSON.parse(posts[0].body) as Record<string, string[]>;
      expect(sent.zod).toEqual(['4.1.0']);
      expect(sent['@acme/private']).toBeUndefined();
      // Names and versions alone: nothing of the project itself.
      const root = (JSON.parse(read('package-lock.json')) as { packages: Record<string, { name?: string }> }).packages[''].name;
      if (root) expect(posts[0].body).not.toContain(`"${root}"`);
      expect(Object.values(sent).every((v) => Array.isArray(v) && v.every((x) => typeof x === 'string'))).toBe(true);
      expect(r).toMatchObject({
        ok: true,
        value: {
          advisories: [
            expect.objectContaining({ name: 'zod', severity: 'high', versions: ['4.1.0'], url: 'https://github.com/advisories/GHSA-9' })
          ],
          skipped: expect.objectContaining({ private: 1 }),
          unreadable: 0
        }
      });
      expect((await c.projectPackages()).advisories).toEqual(r.ok && r.value);
      // Taken back while it runs: the request is stopped, no answer is given, and the last one is forgotten.
      hang = true;
      const running = c.checkPackageAdvisories(opening);
      await until(() => posts.length === 2);
      expect(await c.setPackageAdvisoryConsent(opening, false)).toEqual({ ok: true, allowed: false });
      expect(await running).toMatchObject({ ok: false });
      expect(await c.projectPackages()).toMatchObject({ advisoriesAllowed: false, advisories: null });
      // Allowed again, the answer taken back is not shown again.
      await c.setPackageAdvisoryConsent(opening, true);
      expect((await c.projectPackages()).advisories).toBeNull();
      // Closing the project stops one running too.
      const closing = c.checkPackageAdvisories(opening);
      await until(() => posts.length === 3);
      await c.closeProject();
      expect(await closing).toMatchObject({ ok: false });
    } finally {
      vi.unstubAllGlobals();
      noConsent();
    }
  });
});

describe('the IPC of Packages (#4631)', () => {
  // The browser tests stand in for the bridge, and the controller tests call the controller: a method wired to another
  // channel, or a channel the main process never handles, would pass them all.
  const main = readFileSync('src/main/index.ts', 'utf8');
  it.each([
    ['packages', 'controller.projectPackages()'],
    ['reviewPackageChange', 'controller.reviewPackageChange(change, opening, id)'],
    ['applyPackageChange', 'controller.applyPackageChange(opening, token, id)'],
    ['rollbackPackageChange', 'controller.rollbackPackageChange(opening, undo, id)'],
    ['cancelPackageChange', 'controller.cancelPackageChange(opening, id)'],
    ['setPackageRegistryConsent', 'controller.setPackageRegistryConsent(opening, allowed)'],
    ['searchPackages', 'controller.searchPackages(opening, query)'],
    ['packageDetails', 'controller.packageDetails(opening, name, version)'],
    ['cancelPackageLookups', 'controller.cancelPackageLookups(opening)'],
    ['checkPackageUpdates', 'controller.checkPackageUpdates(opening)'],
    ['checkPackageAdvisories', 'controller.checkPackageAdvisories(opening)'],
    ['setPackageAdvisoryConsent', 'controller.setPackageAdvisoryConsent(opening, allowed)'],
    ['cancelPackageChecks', 'controller.cancelPackageChecks(opening)'],
    ['packageUsage', 'controller.packageUsage(opening, name)']
  ])('project.%s invokes its own channel, which the main process hands to the controller', (method, call) => {
    // The preload builds each method from the contract (#4566), so the method's own channel is the contract's.
    expect(IPC[`project:${method}` as IpcChannel].api).toBe(`project.${method}`);
    const at = main.indexOf(`handle('project:${method}'`);
    expect(at).toBeGreaterThan(-1);
    expect(main.indexOf(`handle('project:${method}'`, at + 1)).toBe(-1);
    expect(main.slice(at).match(/^handle\([\s\S]*?\);/)?.[0]).toContain(call);
  });
});
