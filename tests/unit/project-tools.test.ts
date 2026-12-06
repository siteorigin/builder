/**
 * Where a project's website tools live (#3819): one contract names the install that serves a project, where its caches
 * go and who owns it, and the preview's worker runs on the tools it names rather than the project's own node_modules.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { privateInstall, projectTools, toolsIdentity, toolsLocation, toolsRun, VITE_CACHE } from '../../src/main/runtime/project-tools';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A folder with `files` (path → contents; an object is written as JSON) under it. */
function folder(prefix: string, files: Record<string, unknown>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return root;
}

const starterLock = readFileSync(new URL('../../templates/sveltekit-brochure/files/package-lock.json', import.meta.url), 'utf8');
const starterPackage = readFileSync(new URL('../../templates/sveltekit-brochure/files/package.json', import.meta.url), 'utf8');

/** The starter's lock as a new project of `name` has it (creation renames the project in both places). */
function renamed(name: string): string {
  const lock = JSON.parse(starterLock);
  lock.name = name;
  lock.packages[''].name = name;
  return JSON.stringify(lock, null, 2);
}

describe('where a project’s tools are', () => {
  it('names today’s install: the project’s own, in its folder, owned by it, with Vite’s cache outside the tools', () => {
    const at = join('/work', 'site');
    expect(toolsLocation(at)).toEqual({
      project: at,
      root: at,
      modules: join(at, 'node_modules'),
      bin: join(at, 'node_modules', '.bin'),
      placement: 'project',
      owner: 'project',
      viteCache: join(at, '.svelte-kit', 'cache', 'vite')
    });
    // What a worker is told: the cache relative to the project, as Vite resolves it from its root.
    expect(toolsRun(at)).toEqual({ root: at, viteCache: VITE_CACHE });
    expect(toolsLocation(at).viteCache.startsWith(toolsLocation(at).modules)).toBe(false);
  });

  it('identifies an install by its lock, platform and architecture, whatever the project is called', () => {
    const a = toolsIdentity(renamed('first-site'), 'darwin', 'arm64');
    const b = toolsIdentity(renamed('another-site'), 'darwin', 'arm64');
    expect(a).not.toBeNull();
    expect(b).toEqual(a);
    // The same lock written in another key order is the same lock.
    const reordered = JSON.parse(renamed('first-site'));
    expect(toolsIdentity(JSON.stringify({ packages: reordered.packages, lockfileVersion: reordered.lockfileVersion, requires: reordered.requires, name: 'x' }), 'darwin', 'arm64')).toEqual(a);
    expect(toolsIdentity(renamed('first-site'), 'linux', 'arm64')!.key).not.toBe(a!.key);
    expect(toolsIdentity(renamed('first-site'), 'darwin', 'x64')!.key).not.toBe(a!.key);
    expect(toolsIdentity(renamed('first-site'), 'linux', 'arm64')!.lock).toBe(a!.lock);
    // Another package's bytes, or a package the project asks for, is another install.
    const changed = JSON.parse(starterLock);
    changed.packages['node_modules/vite'].integrity = 'sha512-' + Buffer.alloc(64, 1).toString('base64');
    expect(toolsIdentity(JSON.stringify(changed), 'darwin', 'arm64')!.key).not.toBe(a!.key);
    const asked = JSON.parse(starterLock);
    asked.packages[''].dependencies = { zod: '^4.0.0' };
    expect(toolsIdentity(JSON.stringify(asked), 'darwin', 'arm64')!.key).not.toBe(a!.key);
    // No lock, or none that names its packages: no install anyone else's could be.
    expect(toolsIdentity(null)).toBeNull();
    expect(toolsIdentity('not json')).toBeNull();
    expect(toolsIdentity('{"name":"site"}')).toBeNull();
  });

  it('keeps an install private to the project for workspaces and for packages from its own folders', () => {
    expect(privateInstall(starterPackage, starterLock)).toBeNull();
    expect(privateInstall(JSON.stringify({ name: 'site', workspaces: ['packages/*'] }), starterLock)).toBe('workspaces');
    const lockWith = (entries: Record<string, unknown>, root: Record<string, unknown> = {}) => {
      const lock = JSON.parse(starterLock);
      Object.assign(lock.packages, entries);
      Object.assign(lock.packages[''], root);
      return JSON.stringify(lock);
    };
    expect(privateInstall(starterPackage, lockWith({}, { workspaces: ['packages/*'] }))).toBe('workspaces');
    for (const spec of ['file:../shared', 'link:../shared', './vendor/lib', '../lib.tgz', '/abs/lib', '~/lib', 'C:\\lib', 'file:vendor/lib-1.0.0.tgz'])
      expect(privateInstall(JSON.stringify({ name: 'site', dependencies: { lib: spec } }), starterLock), spec).toBe('local-packages');
    // Registry, Git and remote packages could be installed anywhere.
    for (const spec of ['^1.2.3', '~1.2.3', 'latest', 'npm:other@1', 'github:owner/repo', 'https://example.com/lib.tgz'])
      expect(privateInstall(JSON.stringify({ name: 'site', dependencies: { lib: spec } }), starterLock), spec).toBeNull();
    // The lock says so too, for a package only it names.
    expect(privateInstall(starterPackage, lockWith({ 'node_modules/lib': { resolved: 'packages/lib', link: true }, 'packages/lib': { version: '1.0.0' } }))).toBe('local-packages');
    expect(privateInstall(starterPackage, lockWith({ 'node_modules/lib': { version: '1.0.0', resolved: 'file:vendor/lib-1.0.0.tgz', integrity: 'sha512-x' } }))).toBe('local-packages');
    expect(privateInstall(starterPackage, lockWith({ 'node_modules/lib': { version: '1.0.0', dependencies: { inner: 'file:../inner' } } }))).toBe('local-packages');
  });

  it('reads what it says of a project from the project, or from its package files as already read', async () => {
    const dir = folder('so-tools-', { 'package.json': starterPackage, 'package-lock.json': renamed('my-site') });
    const tools = await projectTools(dir);
    expect(tools).toMatchObject({ ...toolsLocation(dir), private: null });
    expect(tools.identity).toEqual(toolsIdentity(starterLock));
    expect((await projectTools(dir, { 'package.json': JSON.stringify({ name: 'x', workspaces: [] }) })).private).toBe('workspaces');
    expect((await projectTools(dir, { 'package-lock.json': null })).identity).toBeNull();
  });
});

describe('the preview worker’s tools', () => {
  it('loads Vite from the install the editor names, and gives it the project’s own cache, for a preview and a build', async () => {
    // A project with nothing installed in it, and its tools elsewhere: a Vite that says what it was asked.
    const project = folder('so-tools-project-', { 'package.json': { name: 'site', type: 'module' }, 'siteorigin/site.json': { homePageId: 'home' }, 'siteorigin/pages/home.json': { route: '/' } });
    const tools = folder('so-tools-install-', {
      'package.json': { name: 'site', type: 'module' },
      'node_modules/vite/package.json': { name: 'vite', version: '0.0.0-test', type: 'module', main: 'index.js' },
      'node_modules/vite/index.js': `export const version = 'test';
export async function resolveConfig(config) { globalThis.__asked = { as: 'serve', root: config.root, cacheDir: config.cacheDir, from: import.meta.url }; throw new Error('the test Vite stops here'); }
export async function createBuilder(config) { globalThis.__asked = { as: 'build', root: config.root, cacheDir: config.cacheDir, from: import.meta.url }; return { buildApp: async () => {} }; }
`
    });
    const posted: Array<{ type: string; ok?: boolean; message?: string; error?: string }> = [];
    let deliver: (ev: { data: unknown }) => void = () => undefined;
    const cwd = process.cwd();
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    Object.defineProperty(process, 'parentPort', {
      configurable: true,
      value: { on: (_e: string, cb: typeof deliver) => (deliver = cb), postMessage: (m: (typeof posted)[number]) => posted.push(m) }
    });
    const asked = () => (globalThis as { __asked?: { as: string; root: string; cacheDir: string; from: string } }).__asked;
    try {
      await import('../../src/runtime/worker');
      const run = { root: tools, viteCache: VITE_CACHE };
      deliver({ data: { type: 'start', dir: project, tools: run } });
      await vi.waitFor(() => expect(posted.find((m) => m.type === 'start-failed')).toBeTruthy(), { timeout: 10_000 });
      expect(posted.find((m) => m.type === 'start-failed')?.message).toMatch(/the test Vite stops here/);
      expect(asked()).toMatchObject({ as: 'serve', root: project, cacheDir: VITE_CACHE });
      expect(asked()!.from).toContain(tools);
      delete (globalThis as { __asked?: unknown }).__asked;
      deliver({ data: { type: 'build', dir: project, tools: run } });
      await vi.waitFor(() => expect(posted.find((m) => m.type === 'built')).toBeTruthy(), { timeout: 10_000 });
      expect(posted.find((m) => m.type === 'built')).toMatchObject({ ok: true });
      expect(asked()).toMatchObject({ as: 'build', root: project, cacheDir: VITE_CACHE });
      expect(asked()!.from).toContain(tools);
      // A message that does not say where the tools are is refused, never taken to mean the project's own.
      posted.splice(0);
      deliver({ data: { type: 'build', dir: project } });
      await vi.waitFor(() => expect(posted.find((m) => m.type === 'built')).toBeTruthy(), { timeout: 10_000 });
      expect(posted.find((m) => m.type === 'built')).toMatchObject({ ok: false, error: expect.stringMatching(/where the website tools are/) });
    } finally {
      process.chdir(cwd);
      delete (process as { parentPort?: unknown }).parentPort;
      delete (globalThis as { __asked?: unknown }).__asked;
    }
  });
});
