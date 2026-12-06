/**
 * Where a project's website tools live (#3819): one contract names the install that serves a project, where its caches
 * go and who owns it, and the preview's worker runs on the tools it names rather than the project's own node_modules.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  placeTools,
  privateInstall,
  projectTools,
  toolsIdentity,
  toolsLocation,
  toolsRun,
  VITE_CACHE
} from '../../src/main/runtime/project-tools';
import { crossDriveFile, crossDriveImport, crossDrivePlugin, externalTools } from '../../src/runtime/policy';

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
      view: join(at, 'node_modules'),
      viteCache: join(at, '.svelte-kit', 'cache', 'vite')
    });
    // What a worker is told: the cache relative to the project, as Vite resolves it from its root.
    expect(toolsRun(at)).toEqual({ root: at, viteCache: VITE_CACHE });
    expect(toolsLocation(at).viteCache.startsWith(toolsLocation(at).modules)).toBe(false);
    const other = join('/elsewhere', 'second site');
    expect(toolsLocation(other)).toMatchObject({
      project: other,
      root: other,
      modules: join(other, 'node_modules'),
      viteCache: join(other, '.svelte-kit', 'cache', 'vite')
    });
    expect(toolsRun(other)).toEqual({ root: other, viteCache: VITE_CACHE });
  });

  it('names an install outside the project while it is placed there (#3824): its root, packages and commands, never the project’s to change', () => {
    const at = resolve('/work', 'site');
    const store = resolve('/Users', 'me', 'Library', 'Website Tools', 'install a');
    const release = placeTools(at, store);
    try {
      expect(toolsLocation(at)).toEqual({
        project: at,
        root: store,
        modules: join(store, 'node_modules'),
        bin: join(store, 'node_modules', '.bin'),
        placement: 'external',
        owner: 'external',
        // The project still finds its packages in its own node_modules, and keeps its own cache.
        view: join(at, 'node_modules'),
        viteCache: join(at, '.svelte-kit', 'cache', 'vite')
      });
      expect(toolsRun(at)).toEqual({ root: store, viteCache: VITE_CACHE });
      // Only that project: another, or a copy of it, is served by its own until placed too.
      expect(toolsLocation(resolve('/work', 'other')).placement).toBe('project');
      const copy = resolve('/staging', 'project');
      const releaseCopy = placeTools(copy, store);
      expect(toolsRun(copy).root).toBe(store);
      releaseCopy();
      expect(toolsRun(copy).root).toBe(copy);
      // Placed again, the latest placement serves until released, then the one before it again; each release ends only
      // its own placement, once.
      const other = resolve('/other store');
      const again = placeTools(at, other);
      expect(toolsLocation(at).root).toBe(other);
      again();
      again();
      expect(toolsLocation(at).root).toBe(store);
      const third = placeTools(at, other);
      release();
      expect(toolsLocation(at).root).toBe(other);
      third();
    } finally {
      release();
    }
    expect(toolsLocation(at)).toMatchObject({ root: at, placement: 'project', owner: 'project' });
    // Tools in the project, or the project itself, are never placed outside it: a folder in it named `..tools` is in it.
    expect(() => placeTools(at, at)).toThrow(/outside its folder/);
    expect(() => placeTools(at, join(at, 'tools'))).toThrow(/outside its folder/);
    expect(() => placeTools(at, join(at, '..tools'))).toThrow(/outside its folder/);
    // Beside it is outside it, whatever the name.
    placeTools(at, resolve('/work', 'site tools'))();
  });

  it('lets the preview serve an install outside the project by its real path, and nothing for one inside it', () => {
    const project = folder('so-tools-project-', {
      'package.json': '{}',
      'node_modules/vite/package.json': '{}',
      '..tools/node_modules/vite/package.json': '{}'
    });
    const store = folder('so tools store ', { 'node_modules/vite/package.json': '{}' });
    expect(externalTools(project, project)).toBeNull();
    expect(externalTools(project, join(project, '..tools'))).toBeNull();
    expect(externalTools(project, store)).toBe(realpathSync(join(store, 'node_modules')));
    // Reached through a link, it is served where it really is.
    const linked = join(folder('so tools link ', {}), 'store');
    symlinkSync(store, linked, 'junction');
    expect(externalTools(project, linked)).toBe(realpathSync(join(store, 'node_modules')));
    expect(externalTools(project, linked)).not.toContain(linked);
    // Nothing installed there, nothing to serve.
    expect(externalTools(project, join(store, 'missing'))).toBeNull();
  });

  it('reads an import SvelteKit writes across Windows drives as the path it names, and nothing else', () => {
    const site = 'D:/site';
    const error = 'C:/tools/node_modules/@sveltejs/kit/src/runtime/components/svelte-5/error.svelte';
    // The browser's import, relative to its generated files, and the server's, from the project's root.
    expect(crossDriveImport(`./${error}`, site)).toBe(error);
    expect(crossDriveImport(`/${error}`, site)).toBe(error);
    expect(crossDriveImport(`../../${error}`, 'D:\\site')).toBe(error);
    // A path on the project's own drive is no such import, nor one from a project with no drive at all.
    expect(crossDriveImport('./D:/generated/config.js', site)).toBeNull();
    expect(crossDriveImport('./d:/generated/config.js', site)).toBeNull();
    expect(crossDriveImport(`./${error}`, '/work/site')).toBeNull();
    for (const id of ['./nodes/0.js', '../../src/routes/+page.svelte', 'C:/tools/x.js', '/@fs/C:/tools/x.js', './a:b.js', 'svelte'])
      expect(crossDriveImport(id, site), id).toBeNull();
  });

  it('reads a request for a file on another Windows drive than the project’s as that file, and nothing else', () => {
    const site = 'D:/site';
    expect(crossDriveFile('/@fs/C:/so%20tools/node_modules/pkg/font.woff2?v=1', site)).toBe('C:/so tools/node_modules/pkg/font.woff2');
    expect(crossDriveFile('/@fs/c:/tools/node_modules/pkg/logo.svg#x', site)).toBe('c:/tools/node_modules/pkg/logo.svg');
    for (const url of [
      '/@fs/D:/site/x.png',
      '/@fs/C:/tools/node_modules/pkg//siteorigin/brief.json',
      '/@fs/C:/tools/node_modules/pkg/',
      '/@fs/C:/tools/node_modules/../../secret.txt',
      '/@fs/C:/tools/node_modules/pkg/..%5C..%5Csecret.txt',
      '/@fs/C:/tools/node_modules/%2E%2E/secret.txt',
      '/@fs/C:/tools/node_modules/./pkg/x.png',
      '/@fs/C:/tools/node_modules/pkg/x.png%00.txt',
      '/@fs/C:/tools/node_modules/pkg/C:x.png',
      '/@fs/C:/tools/%E0%A4%A.png',
      '/@fs/tools/x.png',
      '/C:/tools/x.png',
      '/src/x.png'
    ])
      expect(crossDriveFile(url, site), url).toBeNull();
    expect(crossDriveFile('/@fs/C:/tools/x.png', '/work/site')).toBeNull();
  });

  describe('the preview’s plugin for tools on another Windows drive', () => {
    type Middleware = (
      req: { method: string; url: string; originalUrl?: string },
      res: PassThrough & { setHeader: (n: string, v: unknown) => void },
      next: () => void
    ) => void;
    /** The plugin as a preview server of the project `site` runs it on `platform`: what it resolves, and what it serves. */
    function run(platform: NodeJS.Platform, allowed: (file: string) => boolean, site = 'D:/site', base = '/') {
      const clientConfig = { consumer: 'client' };
      const plugin = crossDrivePlugin(
        site,
        (config, file) => {
          expect(config).toBe(clientConfig);
          return allowed(file);
        },
        platform
      );
      const used: Middleware[] = [];
      const server = {
        middlewares: { use: (m: Middleware) => used.push(m) },
        config: { base, server: { headers: { 'X-Preview': 'yes' } } },
        environments: { client: { config: clientConfig } }
      };
      const post = (plugin.configureServer as (s: unknown) => (() => void) | undefined)(server);
      post?.();
      const resolveId = plugin.resolveId as (this: unknown, id: string, importer: string | undefined, options: object) => unknown;
      const resolved: Array<[string, unknown]> = [];
      const context = { resolve: (file: string, _importer: unknown, options: unknown) => (resolved.push([file, options]), { id: file }) };
      const serve = (url: string, method = 'GET') =>
        new Promise<{ next: boolean; headers: Record<string, unknown>; body: string }>((done) => {
          const headers: Record<string, unknown> = {};
          const res = Object.assign(new PassThrough(), { setHeader: (n: string, v: unknown) => (headers[n] = v) });
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => done({ next: false, headers, body: Buffer.concat(chunks).toString() }));
          used[0]({ method, url: '/tools/x', originalUrl: url }, res, () => done({ next: true, headers, body: '' }));
        });
      const resolveFrom = (id: string, importer: string | undefined) => resolveId.call(context, id, importer, { ssr: false });
      return {
        used,
        resolve: (id: string) => resolveFrom(id, `${site}/.svelte-kit/generated/client/app.js`),
        resolveFrom,
        resolved,
        serve
      };
    }

    it('does nothing on any other platform', () => {
      const { used, resolve: resolveIt } = run('linux', () => true);
      expect(used).toEqual([]);
      expect(resolveIt('./C:/tools/x.svelte')).toBeNull();
    });

    it('resolves SvelteKit’s cross-drive imports as the files they name, and leaves every other import to Vite', () => {
      const { resolve: resolveIt, resolveFrom, resolved } = run('win32', () => true);
      expect(resolveIt('./C:/tools/node_modules/@sveltejs/kit/x.svelte')).toEqual({ id: 'C:/tools/node_modules/@sveltejs/kit/x.svelte' });
      expect(resolved).toEqual([['C:/tools/node_modules/@sveltejs/kit/x.svelte', { ssr: false, skipSelf: true }]]);
      // The server's form is SvelteKit's own load, which no module imports: Vite names the project's index.html as
      // its importer, in either spelling.
      expect(resolveFrom('/C:/tools/node_modules/@sveltejs/kit/error.svelte', undefined)).toEqual({
        id: 'C:/tools/node_modules/@sveltejs/kit/error.svelte'
      });
      expect(resolveFrom('/C:/tools/node_modules/@sveltejs/kit/layout.svelte', 'D:\\site\\index.html')).toEqual({
        id: 'C:/tools/node_modules/@sveltejs/kit/layout.svelte'
      });
      expect(resolveFrom('/C:/tools/node_modules/@sveltejs/kit/layout.svelte', 'd:/site/index.html')).toEqual({
        id: 'C:/tools/node_modules/@sveltejs/kit/layout.svelte'
      });
      expect(resolveFrom('/C:/tools/node_modules/@sveltejs/kit/layout.svelte', 'D:/site/web/index.html')).toEqual({
        id: 'C:/tools/node_modules/@sveltejs/kit/layout.svelte'
      });
      expect(resolveFrom('/C:/config.js', 'D:/site/src/routes/+page.svelte')).toBeNull();
      expect(resolveIt('./D:/generated/config.js')).toBeNull();
      expect(resolveIt('./nodes/0.js')).toBeNull();
    });

    it('serves a file on the tools’ drive only where Vite’s own rules allow it, where it really is too, and passes on everything else', async () => {
      const windows = process.platform === 'win32';
      const here = process.cwd();
      // The tools, at a path as Windows writes it: on Windows the temporary folder's own; elsewhere under a folder named
      // like a drive, which a relative path reads so from the folder the test runs in.
      const base = folder('so cross drive ', {});
      const at = windows ? base : join(base, 'C:');
      const root = windows ? base.replaceAll('\\', '/') : 'C:';
      // As a browser asks for it: each step of the path encoded.
      const fs = (path: string) =>
        `/@fs/${path
          .split('/')
          .map((part, i) => (i === 0 ? part : encodeURIComponent(part)))
          .join('/')}`;
      for (const [rel, body] of Object.entries({ 'tools/node_modules/pkg/font.woff2': 'woff2 bytes', 'tools/secret.txt': 'secret' })) {
        mkdirSync(dirname(join(at, rel)), { recursive: true });
        writeFileSync(join(at, rel), body);
      }
      const site = windows && root[0].toUpperCase() === 'D' ? 'E:/site' : 'D:/site';
      const allowedIn = [`${root}/tools/node_modules/`, `${realpathSync.native(join(at, 'tools', 'node_modules')).replaceAll('\\', '/')}/`];
      if (!windows) process.chdir(base);
      try {
        const asked: string[] = [];
        const { serve } = run('win32', (file) => (asked.push(file), allowedIn.some((a) => file.startsWith(a))), site);
        const font = await serve(fs(`${root}/tools/node_modules/pkg/font.woff2`));
        expect(font).toMatchObject({ next: false, body: 'woff2 bytes' });
        expect(font.headers).toMatchObject({ 'Content-Type': 'font/woff2', 'Content-Length': 11, 'X-Preview': 'yes' });
        expect(asked).toContain(`${root}/tools/node_modules/pkg/font.woff2`);
        expect((await serve(fs(`${root}/tools/node_modules/pkg/font.woff2`), 'HEAD')).body).toBe('');
        expect(await serve(fs(`${root}/tools/secret.txt`))).toMatchObject({ next: true });
        expect(await serve(fs(`${root}/tools/node_modules/pkg/missing.woff2`))).toMatchObject({ next: true });
        expect(await serve(fs(`${root}/tools/node_modules/pkg`))).toMatchObject({ next: true });
        expect(await serve(fs(`${root}/tools/node_modules/pkg/font.woff2`), 'POST')).toMatchObject({ next: true });
        expect(await serve(`/@fs/${site}/x.png`)).toMatchObject({ next: true });
        // A site served under a base path asks with it.
        const under = run('win32', (file) => allowedIn.some((a) => file.startsWith(a)), site, '/demo/');
        expect(await under.serve(`/demo${fs(`${root}/tools/node_modules/pkg/font.woff2`)}`)).toMatchObject({
          next: false,
          body: 'woff2 bytes'
        });
        if (!windows) {
          // A link in an allowed folder, named as a font, to a file outside it: never served.
          symlinkSync(join(at, 'tools', 'secret.txt'), join(at, 'tools', 'node_modules', 'pkg', 'secret.woff2'));
          expect(await serve(fs(`${root}/tools/node_modules/pkg/secret.woff2`))).toMatchObject({ next: true });
        }
      } finally {
        process.chdir(here);
      }
    });
  });

  it('identifies an install by its lock, platform and architecture, whatever the project is called', () => {
    const a = toolsIdentity(renamed('first-site'), { platform: 'darwin', arch: 'arm64' });
    const b = toolsIdentity(renamed('another-site'), { platform: 'darwin', arch: 'arm64' });
    expect(a).not.toBeNull();
    expect(b).toEqual(a);
    // The same lock written in another key order is the same lock.
    const reordered = JSON.parse(renamed('first-site'));
    expect(
      toolsIdentity(
        JSON.stringify({
          packages: reordered.packages,
          lockfileVersion: reordered.lockfileVersion,
          requires: reordered.requires,
          name: 'x'
        }),
        { platform: 'darwin', arch: 'arm64' }
      )
    ).toEqual(a);
    expect(toolsIdentity(renamed('first-site'), { platform: 'linux', arch: 'arm64' })!.key).not.toBe(a!.key);
    expect(toolsIdentity(renamed('first-site'), { platform: 'darwin', arch: 'x64' })!.key).not.toBe(a!.key);
    expect(toolsIdentity(renamed('first-site'), { platform: 'linux', arch: 'arm64' })!.lock).toBe(a!.lock);
    // Another package's bytes, or a package the project asks for, is another install.
    const changed = JSON.parse(starterLock);
    changed.packages['node_modules/vite'].integrity = 'sha512-' + Buffer.alloc(64, 1).toString('base64');
    expect(toolsIdentity(JSON.stringify(changed), { platform: 'darwin', arch: 'arm64' })!.key).not.toBe(a!.key);
    const asked = JSON.parse(starterLock);
    asked.packages[''].dependencies = { zod: '^4.0.0' };
    expect(toolsIdentity(JSON.stringify(asked), { platform: 'darwin', arch: 'arm64' })!.key).not.toBe(a!.key);
    // Nested keys in another order are the same lock too; the project's own version is no part of it.
    const nested = JSON.parse(renamed('first-site'));
    nested.version = '9.9.9';
    nested.packages[''].version = '9.9.9';
    nested.packages['node_modules/vite'] = Object.fromEntries(Object.entries(nested.packages['node_modules/vite']).reverse());
    expect(toolsIdentity(JSON.stringify(nested), { platform: 'darwin', arch: 'arm64' })).toEqual(a);
    // On Linux, the C library npm picked native packages for is part of it.
    const gnu = toolsIdentity(starterLock, { platform: 'linux', arch: 'x64', libc: 'glibc' })!;
    expect(gnu.libc).toBe('glibc');
    expect(toolsIdentity(starterLock, { platform: 'linux', arch: 'x64', libc: 'musl' })!.key).not.toBe(gnu.key);
    expect(toolsIdentity(starterLock, { platform: 'linux', arch: 'x64' })!.key).not.toBe(gnu.key);
    // A lock that does not say what the project asks for (no root entry) identifies nothing.
    expect(toolsIdentity('{"lockfileVersion":3,"packages":{}}')).toBeNull();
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
    for (const spec of [
      'file:../shared',
      'link:../shared',
      './vendor/lib',
      '../lib.tgz',
      '/abs/lib',
      '~/lib',
      'C:\\lib',
      'file:vendor/lib-1.0.0.tgz',
      'git+file:///work/vendor/lib',
      'vendor.tgz',
      'lib-1.0.0.tar.gz',
      'workspace:*'
    ])
      expect(privateInstall(JSON.stringify({ name: 'site', dependencies: { lib: spec } }), starterLock), spec).toBe('local-packages');
    // Registry, Git and remote packages could be installed anywhere.
    for (const spec of ['^1.2.3', '~1.2.3', 'owner/repo.tgz', 'latest', 'npm:other@1', 'github:owner/repo', 'https://example.com/lib.tgz'])
      expect(privateInstall(JSON.stringify({ name: 'site', dependencies: { lib: spec } }), starterLock), spec).toBeNull();
    // An override from a folder, at any depth.
    expect(privateInstall(JSON.stringify({ name: 'site', overrides: { parent: { child: 'file:../child' } } }), starterLock)).toBe(
      'local-packages'
    );
    expect(
      privateInstall(JSON.stringify({ name: 'site', overrides: { parent: { child: '1.2.3' }, other: '$parent' } }), starterLock)
    ).toBeNull();
    // The lock says so too, for a package only it names: linked, kept outside node_modules, or from a file or path.
    expect(privateInstall(starterPackage, lockWith({ 'node_modules/lib': { resolved: 'packages/lib', link: true } }))).toBe(
      'local-packages'
    );
    expect(privateInstall(starterPackage, lockWith({ 'packages/lib': { version: '1.0.0' } }))).toBe('local-packages');
    expect(
      privateInstall(
        starterPackage,
        lockWith({ 'node_modules/lib': { version: '1.0.0', resolved: '../vendor.tgz', integrity: 'sha512-x' } })
      )
    ).toBe('local-packages');
    expect(privateInstall(starterPackage, lockWith({}, { devDependencies: { lib: 'file:../lib' } }))).toBe('local-packages');
    expect(
      privateInstall(
        starterPackage,
        lockWith({ 'node_modules/lib': { version: '1.0.0', resolved: 'file:vendor/lib-1.0.0.tgz', integrity: 'sha512-x' } })
      )
    ).toBe('local-packages');
    expect(
      privateInstall(starterPackage, lockWith({ 'node_modules/lib': { version: '1.0.0', dependencies: { inner: 'file:../inner' } } }))
    ).toBe('local-packages');
  });

  it('reads what it says of a project from the project, or from its package files as already read', async () => {
    const dir = folder('so-tools-', { 'package.json': starterPackage, 'package-lock.json': renamed('my-site') });
    const tools = await projectTools(dir);
    expect(tools).toMatchObject({ ...toolsLocation(dir), private: null });
    expect(tools.identity).toEqual(toolsIdentity(starterLock));
    expect((await projectTools(dir, { 'package.json': JSON.stringify({ name: 'x', workspaces: [] }) })).private).toBe('workspaces');
    expect((await projectTools(dir, { 'package-lock.json': null })).identity).toBeNull();
    expect((await projectTools(dir, {}, { platform: 'linux', arch: 'x64', libc: 'musl' })).identity).toEqual(
      toolsIdentity(starterLock, { platform: 'linux', arch: 'x64', libc: 'musl' })
    );
    // What is on disk is what it reads: a manifest with workspaces, and npm's shrinkwrap in place of the lock.
    const kept = folder('so-tools-', {
      'package.json': { name: 'site', workspaces: ['packages/*'] },
      'package-lock.json': renamed('my-site'),
      'npm-shrinkwrap.json': { lockfileVersion: 3, packages: { '': { name: 'site' }, 'node_modules/x': { version: '1.0.0' } } }
    });
    const tools2 = await projectTools(kept);
    expect(tools2.private).toBe('workspaces');
    expect(tools2.identity).toEqual(toolsIdentity(readFileSync(join(kept, 'npm-shrinkwrap.json'), 'utf8')));
    expect(tools2.identity).not.toEqual(toolsIdentity(starterLock));
  });
});

describe('the preview worker’s tools', () => {
  it('loads Vite from the install the editor names, and gives it the project’s own cache, for a preview and a build', async () => {
    // A project with nothing installed in it, and its tools elsewhere: a Vite that says what it was asked.
    const project = folder('so-tools-project-', {
      'package.json': { name: 'site', type: 'module' },
      'siteorigin/site.json': { homePageId: 'home' },
      'siteorigin/pages/home.json': { route: '/' }
    });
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
      // A cache other than the default, so nothing but what the editor said can pass.
      const run = { root: tools, viteCache: 'elsewhere/vite-cache' };
      deliver({ data: { type: 'start', dir: project, tools: run } });
      await vi.waitFor(() => expect(posted.find((m) => m.type === 'start-failed')).toBeTruthy(), { timeout: 10_000 });
      expect(posted.find((m) => m.type === 'start-failed')?.message).toMatch(/the test Vite stops here/);
      expect(asked()).toMatchObject({ as: 'serve', root: project, cacheDir: 'elsewhere/vite-cache' });
      expect(fileURLToPath(asked()!.from).startsWith(tools)).toBe(true);
      delete (globalThis as { __asked?: unknown }).__asked;
      deliver({ data: { type: 'build', dir: project, tools: run } });
      await vi.waitFor(() => expect(posted.find((m) => m.type === 'built')).toBeTruthy(), { timeout: 10_000 });
      expect(posted.find((m) => m.type === 'built')).toMatchObject({ ok: true });
      expect(asked()).toMatchObject({ as: 'build', root: project, cacheDir: 'elsewhere/vite-cache' });
      expect(fileURLToPath(asked()!.from).startsWith(tools)).toBe(true);
      // A message that does not say where the tools are is refused, never taken to mean the project's own.
      posted.splice(0);
      delete (globalThis as { __asked?: unknown }).__asked;
      deliver({ data: { type: 'start', dir: project } });
      await vi.waitFor(() => expect(posted.find((m) => m.type === 'start-failed')).toBeTruthy(), { timeout: 10_000 });
      expect(posted.find((m) => m.type === 'start-failed')?.message).toMatch(/where the website tools are/);
      expect(asked()).toBeUndefined();
      posted.splice(0);
      deliver({ data: { type: 'build', dir: project } });
      await vi.waitFor(() => expect(posted.find((m) => m.type === 'built')).toBeTruthy(), { timeout: 10_000 });
      expect(posted.find((m) => m.type === 'built')).toMatchObject({
        ok: false,
        error: expect.stringMatching(/where the website tools are/)
      });
    } finally {
      process.chdir(cwd);
      delete (process as { parentPort?: unknown }).parentPort;
      delete (globalThis as { __asked?: unknown }).__asked;
    }
  });
});
