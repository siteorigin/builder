/**
 * A website built as a Node.js server (#1481, shared/deploy-target.ts): its export checks adapter-node's layout (pages
 * in prerendered/, files in client/, each under the site's base path), opens its pages on the server the build wrote,
 * its API endpoints answering, and delivers the server ready to start. A static website whose build stops at an
 * endpoint says why and how to go on. The build is a stand-in, as in export-page-check-browser.test.ts; the server is the
 * stand-in's handler.js, served by the app's own runtime/serve-built.ts in this process instead of a worker.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { geotaggedJpeg } from './fixtures/photos';

import { writeAdapterNodeBuild } from './fixtures/fake-adapter-node';
import { isPagesRouteGate, isWorkerGate, PAGES_GATE_FILE } from '../../src/main/password-gate-worker';
import { partOf } from './controller-parts';
import type { EditOperation } from '@shared/ops';

const env = vi.hoisted(() => ({
  userData: '',
  served: [] as string[],
  serverWork: [] as Array<{ cwd: string; dir: string }>,
  unstartable: false,
  handoff: false as boolean | 'bypass',
  oldAddress: 'redirected' as 'redirected' | 'missing' | 'elsewhere' | 'queryless' | 'temporary' | 'page',
  /** A static build writes each page's server node and client script, as SvelteKit does (#5516). */
  nodes: false
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => undefined }
}));

const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
        .sort()
    : [];

/**
 * The stand-in server, under the base path: the one endpoint, the prerendered pages, then the files, then each route
 * module's permanent redirect as SvelteKit answers it (`redirects`: the decoded address without its trailing slash,
 * with the module's Location, whether the query goes along, and the status it answers with).
 */
const handlerJs = (
  base: string,
  redirects: Record<string, { location: string; query: boolean; status: number }>
) => `import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = dirname(fileURLToPath(import.meta.url));
const REDIRECTS = ${JSON.stringify(redirects)};
export const handler = (req, res, next) => {
	const url = new URL(req.url, 'http://x');
	if (url.pathname === ${JSON.stringify(`${base}/api/hello`)}) {
		res.setHeader('content-type', 'application/json');
		return res.end(JSON.stringify({ hello: url.searchParams.get('name') ?? 'world', origin: process.env.ORIGIN }));
	}
	for (const root of ['prerendered', 'client']) {
		let p = join(dir, root, decodeURIComponent(url.pathname));
		if (url.pathname.endsWith('/')) p = join(p, 'index.html');
		if (existsSync(p) && statSync(p).isFile()) {
			res.setHeader('content-type', p.endsWith('.html') ? 'text/html' : 'application/octet-stream');
			return res.end(readFileSync(p));
		}
	}
	const moved = REDIRECTS[decodeURIComponent(url.pathname).replace(/\\/$/, '')];
	if (moved) {
		res.statusCode = moved.status;
		res.setHeader('location', moved.location + (moved.query ? url.search : ''));
		return res.end();
	}
	next();
};
`;

// The website build without SvelteKit: each page module becomes its HTML file, where adapter-static or adapter-node
// writes it as the project's paths.json says. A static build of a project with an endpoint stops as adapter-static does.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  dependenciesReady: async () => true,
  buildProject: async (dir: string) => {
    const paths = JSON.parse(readFileSync(join(dir, 'src/lib/siteorigin/paths.json'), 'utf8')) as { base: string; deployTarget?: string };
    const node = paths.deployTarget === 'node';
    const endpoints = filesIn(join(dir, 'src/routes')).filter((f) => /\+server\.(js|ts)$/.test(f));
    if (!node && endpoints.length)
      return {
        ok: false,
        error: 'Encountered dynamic routes',
        logs: [
          '@sveltejs/adapter-static: all routes must be fully prerenderable, but found the following routes that are dynamic:',
          ...endpoints.map((f) => `  - src/routes/${dirname(f)}`),
          'You have the following options:'
        ]
      };
    const out = join(dir, 'build');
    const mount = paths.base.split('/').filter(Boolean);
    const pages = node ? join(out, 'prerendered', ...mount) : out;
    const assets = node ? join(out, 'client', ...mount) : out;
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), assets, { recursive: true });
    // A route that is not prerendered (an old address a Node.js server answers with a redirect) gets no file: its
    // module's redirect is answered by the server, as SvelteKit answers it.
    const redirects: Record<string, { location: string; query: boolean; status: number }> = {};
    const unprerendered = new Set<string>();
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.js'))) {
      const module = readFileSync(join(dir, 'src/routes', f), 'utf8');
      if (!module.includes('export const prerender = false;')) continue;
      // Answered other than as the module says, for the export's check of the server to find.
      if (env.oldAddress === 'page') continue;
      unprerendered.add(dirname(f));
      const [, location, rest] = /redirect\(301, ("(?:[^"\\]|\\.)*")(.*)\);/.exec(module)!;
      if (env.oldAddress !== 'missing')
        redirects[`${paths.base}/${dirname(f)}`] = {
          location: env.oldAddress === 'elsewhere' ? `${paths.base}/` : JSON.parse(location),
          query: rest.includes('url.search') && env.oldAddress !== 'queryless',
          status: env.oldAddress === 'temporary' ? 302 : 301
        };
    }
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.svelte'))) {
      if (unprerendered.has(dirname(f))) continue;
      const html = dirname(f).endsWith('.html') ? join(pages, dirname(f)) : join(pages, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      // A holding page (#2616) is built as one, loading SvelteKit's stylesheet from the root.
      const holding =
        readFileSync(join(dir, 'src/routes', f), 'utf8').includes('so-holding') ||
        filesIn(join(dir, 'src/routes')).some(
          (r) =>
            r.endsWith('+page.svelte') &&
            dirname(f).endsWith('.html') &&
            readFileSync(join(dir, 'src/routes', r), 'utf8').includes('so-holding')
        );
      writeFileSync(
        html,
        `<!doctype html><html><head><meta charset="utf-8">${holding ? `<link rel="stylesheet" href="${paths.base}/_app/immutable/assets/0.abc.css">` : ''}</head><body><main id="main">${holding ? '<section class="so-holding">' : ''}<p>Built ${f}</p></main></body></html>`
      );
    }
    if (!node && env.nodes) {
      const pagesDirs = filesIn(join(dir, 'src/routes'))
        .filter((f) => f.endsWith('+page.svelte') && !unprerendered.has(dirname(f)))
        .map((f) => (dirname(f) === '.' ? '' : `${dirname(f)}/`));
      pagesDirs.forEach((route, i) => {
        const script = `_app/immutable/nodes/${i + 2}.abc.js`;
        mkdirSync(join(assets, '_app/immutable/nodes'), { recursive: true });
        writeFileSync(join(assets, script), `export const words = ${JSON.stringify(`Built ${route}`)};`);
        mkdirSync(join(dir, '.svelte-kit/output/server/nodes'), { recursive: true });
        writeFileSync(
          join(dir, '.svelte-kit/output/server/nodes', `${i + 2}.js`),
          `export const index = ${i + 2};\nlet c;\nexport const component = async () => c ??= (await import('../entries/pages/${route}_page.svelte.js')).default;\nexport const imports = [${JSON.stringify(script)}];\nexport const stylesheets = [];\n`
        );
      });
    }
    if (node && env.handoff) {
      mkdirSync(join(assets, '_app', 'immutable', 'assets'), { recursive: true });
      writeFileSync(join(assets, '_app', 'immutable', 'assets', '0.abc.css'), 'main{color:red}');
      writeAdapterNodeBuild(out, paths.base, { bypass: env.handoff === 'bypass' });
    } else if (node) {
      mkdirSync(join(out, 'server'), { recursive: true });
      writeFileSync(join(out, 'server', 'index.js'), 'export const server = {};\n');
      writeFileSync(join(out, 'index.js'), `export * from './handler.js';\n`);
      writeFileSync(join(out, 'handler.js'), handlerJs(paths.base, redirects));
      if (existsSync(join(dir, 'pkg-photo.jpg')))
        cpSync(join(dir, 'pkg-photo.jpg'), join(assets, '_app', 'immutable', 'assets', 'pkg.abc.jpg'));
    }
    return { ok: true, logs: [] };
  },
  serveBuiltServer: async (dir: string, { cwd }: { cwd: string }) => {
    env.serverWork.push({ cwd, dir });
    if (env.unstartable) throw new Error('The website’s Node.js server could not start: Error: missing module');
    const { serveBuilt } = await import('../../src/runtime/serve-built');
    const { url, server } = await serveBuilt(dir);
    env.served.push(url);
    return {
      url,
      stop: async () => {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/stage')>()),
  KeptTools: class {
    take = async () => ({ keep: async () => undefined });
  }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { hashSitePassword } = await import('@shared/site-visibility');
const { installComponent, makeInstance } = await import('@engine/install');
const { withBuiltin } = await import('./helpers/builtin-form');
const { builtinFormRuntimeJs, isPagesFormWorker, pagesFormRoutesJson } = await import('@generator/builtin-forms');
type PageCheck = import('../../src/main/page-check').PageCheck;

/** A website export for Cloudflare Pages, which carries its password check (#3101). */
const PAGES = { cloudflarePages: true };
const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-export-node-${name}-`)));
  dirs.push(d);
  return d;
};
const origin = process.env.ORIGIN;
beforeEach(() => {
  env.userData = temp('userdata');
  env.served = [];
  env.serverWork = [];
  env.unstartable = false;
  env.handoff = false;
  env.oldAddress = 'redirected';
  env.nodes = false;
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  if (origin === undefined) delete process.env.ORIGIN;
  else process.env.ORIGIN = origin;
});

/** A business site, built as `target`, open in a controller whose page checks fetch each page and the endpoint. */
async function site(
  target: 'static' | 'node',
  opts: {
    base?: string;
    endpoint?: boolean;
    vercel?: boolean;
    draft?: boolean;
    lock?: string;
    manifest?: string;
    visibility?: 'coming-soon' | 'maintenance' | 'password';
    password?: string;
    /** A button on Home that calls this route of the site's API when clicked (#5392). */
    calls?: string;
    /** A contact form on Home that sends with the site's built-in form handler (#5503, #5509). */
    builtinForm?: boolean;
    /** The first page after Home asks for the password (#5515). */
    protect?: boolean;
  } = {}
) {
  const dir = temp('project');
  let state = createStarterState('business', 'Harbour Lane', false);
  if (opts.base) state.site.baseUrl = `https://harbour.example${opts.base}`;
  state = applyOperations(state, [
    { type: 'site.update', deployTarget: target },
    ...(opts.vercel ? [{ type: 'redirect.add' as const, from: '/old/', to: '/contact/' }] : [])
  ]).state;
  if (opts.visibility) state = applyOperations(state, [{ type: 'site.update', visibility: opts.visibility }]).state;
  if (opts.password) state = applyOperations(state, [{ type: 'site.update', password: await hashSitePassword(opts.password) }]).state;
  if (opts.draft)
    state = applyOperations(state, [
      { type: 'page.create', pageId: 'pg_staff001', title: 'Staff', route: '/staff/' },
      { type: 'page.update', pageId: 'pg_staff001', draft: true }
    ]).state;
  if (opts.protect) {
    const pageId = state.site.pageOrder.find((id) => id !== state.site.homePageId)!;
    state = applyOperations(state, [{ type: 'page.update', pageId, passwordProtected: true }]).state;
  }
  if (opts.calls) {
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    state = applyOperations(state, [
      { type: 'node.insert', owner, primitive: 'button', newNodeId: 'n_check', text: 'Check stock' },
      { type: 'node.setContent', owner, nodeId: 'n_check', field: 'clickAction', value: { kind: 'api', route: opts.calls } }
    ] as EditOperation[]).state;
  }
  if (opts.builtinForm) {
    const id = installComponent(state, 'contact.form');
    state.components[id] = { ...withBuiltin(state.components[id]), id };
    const node = makeInstance(state.components[id], { provider: 'builtin', formName: 'contact' });
    const home = state.pages[state.site.homePageId];
    home.nodes[node.id] = node;
    home.rootIds.push(node.id);
  }
  await (await ProjectSession.create(dir, state)).close();
  if (opts.manifest) writeFileSync(join(dir, 'package.json'), opts.manifest);
  if (opts.lock) {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'harbour', type: 'module', dependencies: { secretpkg: '1.0.0' } }));
    writeFileSync(join(dir, 'package-lock.json'), opts.lock);
  }
  if (opts.endpoint) {
    mkdirSync(join(dir, 'src/routes/api/hello'), { recursive: true });
    writeFileSync(
      join(dir, 'src/routes/api/hello/+server.js'),
      `import { json } from '@sveltejs/kit';\nexport const GET = () => json({ hello: 'world' });\n`
    );
  }
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  const asked: string[] = [];
  const answers: unknown[] = [];
  c.pageCheck = async (url, _signal, _until, status, cookie): Promise<PageCheck> => {
    asked.push(url);
    const at = new URL(url);
    // Opened with the cookie it is given, as the app's hidden window sets it (a Password protected site's session).
    const headers: Record<string, string> = cookie ? { cookie: `${cookie.name}=${cookie.value}` } : {};
    answers.push(await (await fetch(`${at.origin}${opts.base ?? ''}/api/hello?name=check`, { headers })).json().catch(() => null));
    const res = await fetch(url, { headers });
    return (status === undefined ? res.ok : res.status === status)
      ? { status: 'working' }
      : { status: 'error-page', heading: `Error ${res.status}`, cause: 'Not found', logged: [] };
  };
  return { c, dir, asked, answers };
}

describe('a website built as a Node.js server', () => {
  it('checks its pages on the server it built, with its endpoints answering, and delivers it ready to start', async () => {
    const { c, asked, answers } = await site('node', { base: '/harbour', endpoint: true, vercel: true });
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('as a Node.js server'), nodeServer: true });
    expect(r.pagesWorker).toBeUndefined();
    // Every page was opened under the base path, on the built server, which answered the endpoint as itself.
    expect(asked.length).toBeGreaterThan(1);
    expect(asked.every((u) => new URL(u).pathname.startsWith('/harbour/'))).toBe(true);
    expect(env.served).toHaveLength(1);
    expect(answers[0]).toEqual({ hello: 'check', origin: env.served[0] });
    // The check's server is gone once the export is done.
    await expect(fetch(env.served[0])).rejects.toThrow();
    // adapter-node's layout, with what starts it.
    expect(existsSync(join(dest, 'prerendered/harbour/index.html'))).toBe(true);
    expect(existsSync(join(dest, 'prerendered/harbour/contact/index.html'))).toBe(true);
    expect(existsSync(join(dest, 'prerendered/harbour/404.html'))).toBe(true);
    expect(existsSync(join(dest, 'client/harbour/robots.txt'))).toBe(true);
    expect(existsSync(join(dest, 'handler.js'))).toBe(true);
    const pkg = JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8'));
    expect(pkg).toMatchObject({
      private: true,
      type: 'module',
      scripts: { start: 'node index.js' },
      engines: { node: expect.any(String) }
    });
    expect(pkg.dependencies).toBeUndefined();
    expect(readFileSync(join(dest, 'README.md'), 'utf8')).toContain('node index.js');
    // No host's redirect rules, nor a page at the old address: the server answers it with a permanent redirect, which
    // the export asked of it.
    expect(existsSync(join(dest, 'vercel.json'))).toBe(false);
    expect(filesIn(dest).some((f) => f.endsWith('_redirects'))).toBe(false);
    expect(existsSync(join(dest, 'prerendered/harbour/old/index.html'))).toBe(false);
    expect(readFileSync(join(dest, 'README.md'), 'utf8')).toContain('permanent redirect (HTTP 301)');
    // Started where it is published: guidance, and no preview of its own.
    expect(r.hosting).toContain('node index.js');
    expect(r.previewUrl).toBeUndefined();
    expect(c.snapshot()!.recentExports[0]).toMatchObject({ kind: 'site', path: dest });
    expect(c.snapshot()!.recentExports[0].previewUrl).toBeUndefined();
  });

  it('can check the built server when the system temporary folder is too long for a Windows worker', async () => {
    const { c, answers } = await site('node', { endpoint: true });
    const dest = join(temp('out'), 'server');
    const deep = join(temp('temp'), 'Client projects/'.repeat(20), 'Scratch');
    mkdirSync(deep, { recursive: true });
    try {
      for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, deep);
      expect(tmpdir().length).toBeGreaterThan(259);
      const result = await c.buildStaticTo(dest);
      expect(result.ok, result.message).toBe(true);
      expect(answers[0]).toMatchObject({ hello: 'check' });
      expect(env.serverWork).toHaveLength(1);
      const [{ cwd, dir }] = env.serverWork;
      expect(cwd.length).toBeLessThan(259);
      // A sibling of the staged project, never the build that the author receives.
      expect(dirname(cwd)).toBe(dirname(dirname(dir)));
      expect(cwd).not.toBe(dirname(dir));
      expect(existsSync(cwd)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('stops, delivering nothing, when its server cannot be started to check its pages', async () => {
    const { c } = await site('node');
    env.unstartable = true;
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({ ok: false, message: 'The website’s Node.js server could not be started to check its pages.' });
    expect(r.warnings.join('\n')).toContain('missing module');
    expect(existsSync(dest)).toBe(false);
  });

  it('stops for an image its build brought in with photo details, which it cannot rewrite in a server that has measured its files', async () => {
    const { c, dir } = await site('node');
    writeFileSync(join(dir, 'pkg-photo.jpg'), geotaggedJpeg());
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('_app/immutable/assets/pkg.abc.jpg');
    expect(r.message).toContain('Node.js server');
    expect(existsSync(dest)).toBe(false);
  });
});

describe('a Node.js server in Maintenance (#2617)', () => {
  it('answers every address with HTTP 503 and the holding page, as checked before it is delivered', async () => {
    env.handoff = true;
    const { c, asked } = await site('node', { base: '/harbour', endpoint: true, visibility: 'maintenance' });
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('as a Node.js server') });
    // The holding page alone was opened, expecting the 503 it answers with.
    expect(asked.map((u) => new URL(u).pathname)).toEqual(['/harbour/']);
    expect(readFileSync(join(dest, 'adapter-node.js'), 'utf8')).toContain('Maintenance is on');
    expect(existsSync(join(dest, 'adapter-node-site.js'))).toBe(true);
    // Started where it is delivered, it answers the home page, an endpoint and a missing address alike.
    const { serveBuilt } = await import('../../src/runtime/serve-built');
    const { url, server } = await serveBuilt(dest);
    try {
      for (const path of ['/harbour/', '/harbour/api/hello', '/harbour/nowhere/']) {
        const res = await fetch(url + path);
        expect([path, res.status, res.headers.get('retry-after')]).toEqual([path, 503, '3600']);
        expect(await res.text()).toContain('class="so-holding"');
      }
      expect((await fetch(`${url}/harbour/_app/immutable/assets/0.abc.css`)).status).toBe(200);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('stops, delivering nothing, when the server is not built as adapter-node builds it', async () => {
    const { c } = await site('node', { base: '/harbour', visibility: 'maintenance' });
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({
      ok: false,
      message: expect.stringContaining('Maintenance is on, but the website’s Node.js server is not built as SiteOrigin Studio expects')
    });
    expect(existsSync(dest)).toBe(false);
  });

  it('stops, delivering nothing, when its server still answers the holding page with 200, even with no browser to open it', async () => {
    env.handoff = 'bypass';
    const { c } = await site('node', { base: '/harbour', visibility: 'maintenance' });
    c.pageCheck = null;
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({
      ok: false,
      message:
        'Maintenance is on, but the website’s Node.js server answers /harbour/ with HTTP 200 instead of HTTP 503 with Retry-After and the holding page, so it wasn’t exported. Export again.'
    });
    expect(existsSync(dest)).toBe(false);
  });

  it('leaves Coming soon answering as it is built', async () => {
    env.handoff = true;
    const { c, asked } = await site('node', { base: '/harbour', visibility: 'coming-soon' });
    const dest = join(temp('out'), 'server');
    expect(await c.buildStaticTo(dest)).toMatchObject({ ok: true });
    expect(asked.map((u) => new URL(u).pathname)).toEqual(['/harbour/']);
    expect(existsSync(join(dest, 'adapter-node-site.js'))).toBe(false);
  });
});

describe('a Node.js server that is Password protected (#2618)', () => {
  it('asks every visitor for the password, as checked before it is delivered, its pages opened behind it', async () => {
    env.handoff = true;
    const { c, asked } = await site('node', { base: '/harbour', endpoint: true, visibility: 'password', password: 'harbour-pass' });
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining('as a Node.js server') });
    // The whole website was opened, each page as a visitor who gave the password.
    expect(asked.length).toBeGreaterThan(1);
    expect(readFileSync(join(dest, 'adapter-node.js'), 'utf8')).toContain('Password protected is on');
    const settings = readFileSync(join(dest, 'siteorigin-password.json'), 'utf8');
    expect(settings).not.toContain('harbour-pass');
    // Its README and the export say where the password comes from and how to change it.
    expect(readFileSync(join(dest, 'README.md'), 'utf8')).toContain('## Password');
    expect(readFileSync(join(dest, 'README.md'), 'utf8')).toContain(
      'To change the password, set a new one in SiteOrigin Studio and export the site again'
    );
    expect(r.hosting).toContain('siteorigin-password.json');
    const { serveBuilt } = await import('../../src/runtime/serve-built');
    const { url, server } = await serveBuilt(dest);
    try {
      for (const path of ['/harbour/', '/harbour/contact/', '/harbour/api/hello', '/harbour/nowhere/'])
        expect([path, (await fetch(url + path)).status]).toEqual([path, 401]);
      const unlocked = await fetch(`${url}/harbour/_siteorigin/unlock`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'next=%2Fharbour%2Fcontact%2F&password=harbour-pass'
      });
      expect([unlocked.status, unlocked.headers.get('location')]).toEqual([303, '/harbour/contact/']);
      const cookie = unlocked.headers.get('set-cookie')!.split(';')[0];
      expect((await fetch(`${url}/harbour/contact/`, { headers: { cookie } })).status).toBe(200);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('stops, delivering nothing, while no password is set, on a Node.js server or a static website exported for Cloudflare Pages', async () => {
    env.handoff = true;
    const unset = await site('node', { visibility: 'password' });
    const dest = join(temp('out'), 'server');
    expect(await unset.c.buildStaticTo(dest)).toMatchObject({
      ok: false,
      message:
        'Password protected is on, but no password is set, so the site wasn’t exported. Set one under Site visibility, then export again.'
    });
    expect(existsSync(dest)).toBe(false);
    for (const ctl of controllers.splice(0)) await ctl.close();
    // A static website exported for any host is left to that host's own protection (#2620), below.
    const plain = await site('static', { visibility: 'password' });
    const files = join(temp('out'), 'site');
    expect(await plain.c.buildStaticTo(files, 'folder', undefined, undefined, PAGES)).toMatchObject({
      ok: false,
      message:
        'Password protected is on, but no password is set, so the site wasn’t exported. Set one under Site visibility, then export again.'
    });
    expect(existsSync(files)).toBe(false);
  });

  it('exports a static website for Cloudflare Pages with the check Pages runs in front of it (#2619, #3101)', async () => {
    const { c } = await site('static', { visibility: 'password', password: 'harbour-pass' });
    const dest = join(temp('out'), 'site');
    const r = await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES);
    // Said of the files themselves, so the receipt sends them to Pages alone (#6840).
    expect(r).toMatchObject({ ok: true, pagesWorker: true });
    expect(existsSync(join(dest, 'index.html'))).toBe(true);
    const gate = readFileSync(join(dest, PAGES_GATE_FILE), 'utf8');
    expect(isWorkerGate(gate)).toBe(true);
    // The note the preview is checked for below.
    expect(gate).toMatch(/^\/\/ Written by SiteOrigin Studio: Password protected is on/);
    expect(gate).not.toContain('harbour-pass');
    // The author is told where it works, how to set the project up, and what it costs.
    const note = r.notes?.find((n) => n.message.includes('_worker.js'))?.message;
    expect(note).toContain('asks for the password on Cloudflare Pages, and nowhere else');
    expect(note).toContain('Fail closed');
    expect(note).toContain('100,000 requests a day');
    // Its preview never serves the check, which Pages never serves either: it holds the key sessions are signed with.
    for (const path of ['_worker.js', '_WORKER.JS', '/_worker.js', '%2F_worker.js', 'x/../_worker.js', 'x/%2E%2E/_worker.js']) {
      const res = await fetch(`${r.previewUrl}${path}`);
      expect([path, (await res.text()).includes('Written by SiteOrigin Studio')]).toEqual([path, false]);
    }
    expect((await fetch(`${r.previewUrl}_worker.js`)).status).toBe(404);
    expect((await fetch(r.previewUrl!)).status).toBe(200);
  });

  it('stops, delivering nothing, when its server still sends a page without the password, even with no browser to open it', async () => {
    env.handoff = 'bypass';
    const { c } = await site('node', { base: '/harbour', visibility: 'password', password: 'harbour-pass' });
    c.pageCheck = null;
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({
      ok: false,
      message:
        'Password protected is on, but the website’s Node.js server answers /harbour/ with HTTP 200 instead of HTTP 401 and the lock page to a visitor without the password, so it wasn’t exported. Export again.'
    });
    expect(existsSync(dest)).toBe(false);
  });

  it('never updates in place a folder whose server asks no password, which may still be sending its pages', async () => {
    env.handoff = true;
    const { c } = await site('node', { base: '/harbour' });
    const dest = join(temp('out'), 'server');
    expect(await c.buildStaticTo(dest)).toMatchObject({ ok: true });
    expect(
      (await c.apply({ operations: [{ type: 'site.update', visibility: 'password', password: await hashSitePassword('harbour-pass') }] }))
        .ok
    ).toBe(true);
    expect(await c.buildStaticTo(dest)).toMatchObject({
      ok: false,
      message: expect.stringContaining('this folder holds a website that doesn’t ask for the password')
    });
    expect(existsSync(join(dest, 'siteorigin-password.json'))).toBe(false);
    // A new folder takes it; once it holds a protected server, that folder is updated in place.
    const fresh = join(temp('out'), 'server');
    expect(await c.buildStaticTo(fresh)).toMatchObject({ ok: true });
    expect(await c.buildStaticTo(fresh)).toMatchObject({ ok: true, message: expect.stringContaining('Updated the website folder') });
  });

  it('updates a folder for Cloudflare Pages in place, unless it holds a file Pages would route by around the check (#2619)', async () => {
    const { c } = await site('static');
    const dest = join(temp('out'), 'site');
    expect(await c.buildStaticTo(dest)).toMatchObject({ ok: true });
    expect(
      (await c.apply({ operations: [{ type: 'site.update', visibility: 'password', password: await hashSitePassword('harbour-pass') }] }))
        .ok
    ).toBe(true);
    // The author's own file beside the website, which an update in place keeps.
    writeFileSync(join(dest, '_routes.json'), '{"version":1,"include":[],"exclude":["/*"]}');
    expect(await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES)).toMatchObject({
      ok: false,
      message: expect.stringContaining('this folder holds _routes.json')
    });
    expect(existsSync(join(dest, PAGES_GATE_FILE))).toBe(false);
    rmSync(join(dest, '_routes.json'));
    // Nor a _redirects of its own, which the website has none to replace, that would show a private file at a lock page file's address.
    expect(existsSync(join(dest, '_redirects'))).toBe(false);
    writeFileSync(join(dest, '_redirects'), '/favicon.svg /private.pdf 200\n');
    expect(await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES)).toMatchObject({
      ok: false,
      message: expect.stringContaining('this folder’s _redirects has a rule that shows one address’s content at another')
    });
    rmSync(join(dest, '_redirects'));
    expect(await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES)).toMatchObject({
      ok: true,
      message: expect.stringContaining('Updated the website folder')
    });
    expect(isWorkerGate(readFileSync(join(dest, PAGES_GATE_FILE), 'utf8'))).toBe(true);
    // Updated for any host, a check changed since is never kept: the update stops, changing nothing (#3101).
    const gate = readFileSync(join(dest, PAGES_GATE_FILE), 'utf8');
    writeFileSync(join(dest, PAGES_GATE_FILE), `${gate}// edited\n`);
    expect(await c.buildStaticTo(dest)).toMatchObject({
      ok: false,
      message: expect.stringContaining(`still holds the ${PAGES_GATE_FILE} exported for Cloudflare Pages, changed since`)
    });
    expect(readFileSync(join(dest, PAGES_GATE_FILE), 'utf8')).toBe(`${gate}// edited\n`);
    // As it was exported, the check goes, with the password's hash and the session key it holds.
    writeFileSync(join(dest, PAGES_GATE_FILE), gate);
    expect(await c.buildStaticTo(dest)).toMatchObject({ ok: true, message: expect.stringContaining('Updated the website folder') });
    expect(existsSync(join(dest, PAGES_GATE_FILE))).toBe(false);
  });

  it('stops, delivering nothing, when the server is not built as adapter-node builds it', async () => {
    const { c } = await site('node', { base: '/harbour', visibility: 'password', password: 'harbour-pass' });
    const dest = join(temp('out'), 'server');
    expect(await c.buildStaticTo(dest)).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        'Password protected is on, but the website’s Node.js server is not built as SiteOrigin Studio expects'
      )
    });
    expect(existsSync(dest)).toBe(false);
  });
});

describe('a Password protected static website exported for any host (#2620, #3101)', () => {
  it('is exported whole with no gate, a password it kept from a Node.js server left out, saying the host must check one', async () => {
    const { c } = await site('static', { vercel: true, visibility: 'password', password: 'harbour-pass' });
    const dest = join(temp('out'), 'files');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({ ok: true, passwordUnchecked: true });
    expect(r.pagesWorker).toBeUndefined();
    const note = r.notes!.find((n) => n.message.startsWith('Password protected is on'))!;
    expect(note).toEqual({
      message:
        'Password protected is on, but these files check no password: anyone who can reach them can open the site. A static website is plain files, so it can’t check a password. Turn on password protection at your host, export the website for Cloudflare Pages, or build the site as a Node.js server.',
      destination: { kind: 'site', field: 'visibility' }
    });
    const files = filesIn(dest);
    expect(files.some((f) => f.endsWith('about/index.html'))).toBe(true);
    expect(files.filter((f) => /adapter-node|siteorigin-password|_worker\.js|middleware/.test(f))).toEqual([]);
    const { hash } = c.snapshot()!.state.site.password!;
    expect(files.filter((f) => readFileSync(join(dest, f), 'utf8').includes(hash))).toEqual([]);
    // Every host's rules go with it (#3101), .htaccess among them.
    expect(files).toEqual(expect.arrayContaining(['_redirects', '_headers', '.htaccess', 'vercel.json']));
    // With no password set at all, too.
    expect((await c.apply({ operations: [{ type: 'site.update', password: null }] })).ok).toBe(true);
    expect(await c.buildStaticTo(join(temp('out'), 'unset'))).toMatchObject({ ok: true });
    // Updated in place as any website folder is: no server is expected there.
    expect(await c.buildStaticTo(dest)).toMatchObject({ ok: true, message: expect.stringContaining('Updated the website folder') });
  });
});

describe('what a website export’s result says about where its files can go (#6840)', () => {
  it('names the subfolder the site is served from, and a _worker.js of the project’s own', async () => {
    const { c, dir } = await site('static', { base: '/studio' });
    const plain = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(plain).toMatchObject({ ok: true, basePath: '/studio' });
    expect(plain.ownWorker).toBeUndefined();
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/_worker.js'), 'export default { fetch: () => new Response("mine") };\n');
    const own = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(own).toMatchObject({ ok: true, ownWorker: true });
    expect(own.pagesWorker).toBeUndefined();
  });
});

describe('a static website with built-in forms exported for Cloudflare Pages (#5509)', () => {
  const ACTION = 'src/lib/siteorigin/runtime/builtin-form.js';

  it('goes with the handler its forms send to and the routes that run it there, and without them for any other host', async () => {
    const { c, dir } = await site('static', { builtinForm: true });
    const dest = join(temp('out'), 'site');
    const r = await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES);
    // The handler alone is as much Pages' own as the password check (#6840).
    expect(r).toMatchObject({ ok: true, pagesWorker: true });
    expect(isPagesFormWorker(readFileSync(join(dest, PAGES_GATE_FILE), 'utf8'))).toBe(true);
    expect(readFileSync(join(dest, '_routes.json'), 'utf8')).toBe(pagesFormRoutesJson(''));
    const said = r.notes!.map((n) => n.message).join('\n');
    expect(said).toContain('Variables and Secrets');
    expect(said).toContain('upload the whole folder to a Pages project');
    expect(said).not.toContain('not connected to a form service');
    // The project's own copy of the form still sends nowhere: it has no server, and goes nowhere by itself.
    expect(readFileSync(join(dir, ACTION), 'utf8')).toBe(builtinFormRuntimeJs(false));
    // Exported for Cloudflare Pages again, the folder is updated in place; for any other host, both go.
    expect(await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES)).toMatchObject({
      ok: true,
      message: expect.stringContaining('Updated the website folder')
    });
    const other = await c.buildStaticTo(dest);
    expect(other).toMatchObject({ ok: true, message: expect.stringContaining('Updated the website folder') });
    expect(other.pagesWorker).toBeUndefined();
    expect(existsSync(join(dest, PAGES_GATE_FILE))).toBe(false);
    expect(existsSync(join(dest, '_routes.json'))).toBe(false);
    expect(other.notes!.map((n) => n.message).join('\n')).toContain('not connected to a form service');
  });

  it('never updates a folder whose routes would send pages around a password check added since', async () => {
    const { c } = await site('static', { builtinForm: true });
    const dest = join(temp('out'), 'site');
    expect(await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES)).toMatchObject({ ok: true });
    expect(
      (await c.apply({ operations: [{ type: 'site.update', visibility: 'password', password: await hashSitePassword('harbour-pass') }] }))
        .ok
    ).toBe(true);
    expect(await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES)).toMatchObject({
      ok: false,
      message: expect.stringContaining('this folder holds _routes.json')
    });
    expect(isPagesFormWorker(readFileSync(join(dest, PAGES_GATE_FILE), 'utf8'))).toBe(true);
    // A new folder takes it: the check, with the handler inside it, and no routes around it.
    const fresh = join(temp('out'), 'site');
    expect(await c.buildStaticTo(fresh, 'folder', undefined, undefined, PAGES)).toMatchObject({ ok: true });
    const gate = readFileSync(join(fresh, PAGES_GATE_FILE), 'utf8');
    expect(isWorkerGate(gate)).toBe(true);
    expect(gate).toContain('const FORM_PATH = "/api/siteorigin/forms";');
    expect(existsSync(join(fresh, '_routes.json'))).toBe(false);
  });

  it('never keeps routes changed since, which Pages would route the website by', async () => {
    const { c } = await site('static', { builtinForm: true });
    const dest = join(temp('out'), 'site');
    expect(await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES)).toMatchObject({ ok: true });
    writeFileSync(join(dest, '_routes.json'), '{"version":1,"include":["/*"],"exclude":[]}\n');
    expect(await c.buildStaticTo(dest)).toMatchObject({
      ok: false,
      message: expect.stringContaining('still holds the _routes.json exported for Cloudflare Pages, changed since')
    });
    expect(existsSync(join(dest, PAGES_GATE_FILE))).toBe(true);
    expect(readFileSync(join(dest, '_routes.json'), 'utf8')).toBe('{"version":1,"include":["/*"],"exclude":[]}\n');
  });

  it('refuses a website with a _worker.js of its own, delivering nothing', async () => {
    const { c, dir } = await site('static', { builtinForm: true });
    mkdirSync(join(dir, 'static'), { recursive: true });
    // The author's own, and one that claims to be the handler: neither goes out in its place.
    for (const own of [
      'export default { fetch: () => new Response("mine") };\n',
      "// Written by SiteOrigin Studio: the site's built-in forms send to this worker on Cloudflare Pages.\n"
    ]) {
      writeFileSync(join(dir, 'static/_worker.js'), own);
      const dest = join(temp('out'), 'site');
      expect(await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES)).toMatchObject({
        ok: false,
        message: expect.stringContaining('has its own _worker.js (in static/)')
      });
      expect(existsSync(dest)).toBe(false);
    }
  });
});

describe('a Public static website with password protected pages exported for Cloudflare Pages (#5516)', () => {
  it('goes with the check of those pages alone, and without it for any other host', async () => {
    env.nodes = true;
    const { c } = await site('static', { protect: true, password: 'harbour-pass' });
    const state = c.snapshot()!.state;
    const page = state.pages[state.site.pageOrder.find((id) => id !== state.site.homePageId)!];
    const dest = join(temp('out'), 'site');
    const r = await c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES);
    expect(r).toMatchObject({ ok: true });
    const gate = readFileSync(join(dest, PAGES_GATE_FILE), 'utf8');
    expect(isPagesRouteGate(gate)).toBe(true);
    expect(isWorkerGate(gate)).toBe(false);
    expect(gate).not.toContain('harbour-pass');
    // It guards the page's address and the script its words are built into, and nothing else of the site.
    const dirOf = page.route.replace(/^\/+|\/+$/g, '');
    const index = filesIn(join(dest, '_app/immutable/nodes')).find((f) =>
      readFileSync(join(dest, '_app/immutable/nodes', f), 'utf8').includes(`Built ${dirOf}/`)
    )!;
    const worker = (await import(pathToFileURL(join(dest, PAGES_GATE_FILE)).href + `?${Math.random()}`)) as {
      default: { fetch: (r: Request, env: unknown) => Promise<Response> };
    };
    const asked: string[] = [];
    const files = { ASSETS: { fetch: async (q: Request) => (asked.push(new URL(q.url).pathname), new Response('file')) } };
    for (const path of [page.route, `${page.route}index.html`, `/_app/immutable/nodes/${index}`])
      expect([path, (await worker.default.fetch(new Request(`https://harbour.pages.dev${path}`), files)).status]).toEqual([path, 401]);
    expect(asked).toEqual([]);
    expect((await worker.default.fetch(new Request('https://harbour.pages.dev/'), files)).status).toBe(200);
    expect(asked).toEqual(['/']);
    const note = r.notes?.find((n) => n.message.includes('_worker.js'))?.message;
    expect(note).toContain('asks for the password at their addresses on Cloudflare Pages');
    expect(note).toContain('Fail closed');
    // Exported for any other host, the files carry no check.
    const other = join(temp('out'), 'plain');
    expect(await c.buildStaticTo(other)).toMatchObject({ ok: true });
    expect(existsSync(join(other, PAGES_GATE_FILE))).toBe(false);
  });

  it('stops, delivering nothing, while no password is set, or when a protected page’s script can’t be found', async () => {
    env.nodes = true;
    const unset = await site('static', { protect: true });
    const dest = join(temp('out'), 'site');
    expect(await unset.c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Some pages are password protected, but no password is set')
    });
    expect(existsSync(dest)).toBe(false);
    for (const ctl of controllers.splice(0)) await ctl.close();
    env.nodes = false;
    const unbuilt = await site('static', { protect: true, password: 'harbour-pass' });
    expect(await unbuilt.c.buildStaticTo(dest, 'folder', undefined, undefined, PAGES)).toMatchObject({
      ok: false,
      message: expect.stringContaining('could not be added')
    });
    expect(existsSync(dest)).toBe(false);
  });
});

describe('what a Node.js server goes out with', () => {
  it('its lockfile, when its server code imports packages, but never one naming an address with a token in it', async () => {
    const clean = JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/secretpkg': { resolved: 'https://registry.npmjs.org/secretpkg/-/secretpkg-1.0.0.tgz' } }
    });
    const ok = await site('node', { lock: clean });
    const dest = join(temp('out'), 'server');
    expect(await ok.c.buildStaticTo(dest)).toMatchObject({ ok: true });
    expect(readFileSync(join(dest, 'package-lock.json'), 'utf8')).toBe(clean);
    expect(readFileSync(join(dest, 'README.md'), 'utf8')).toContain('npm ci --omit=dev');
    for (const ctl of controllers.splice(0)) await ctl.close();
    const leaky = await site('node', {
      lock: JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/secretpkg': { resolved: 'https://ci:npm_abcdefghijklmnop@registry.example.com/secretpkg-1.0.0.tgz' } }
      })
    });
    const stopped = join(temp('out'), 'server');
    const r = await leaky.c.buildStaticTo(stopped);
    expect(r).toMatchObject({
      ok: false,
      message: expect.stringContaining('package-lock.json that names a package address with a password or token')
    });
    expect(existsSync(stopped)).toBe(false);
    for (const ctl of controllers.splice(0)) await ctl.close();
    // Without a lockfile, the manifest is checked the same way.
    for (const url of [
      'https://ci:npm_abcdefghijklmnop@registry.example.com/secretpkg-1.0.0.tgz',
      'https://registry.example.com/secretpkg-1.0.0.tgz?access_token=abcdefghijklmnop'
    ]) {
      const inManifest = await site('node', {
        manifest: JSON.stringify({ name: 'harbour', type: 'module', dependencies: { secretpkg: url } })
      });
      expect(await inManifest.c.buildStaticTo(join(temp('out'), 'server')), url).toMatchObject({
        ok: false,
        message: expect.stringContaining('package.json that names a package address')
      });
      for (const ctl of controllers.splice(0)) await ctl.close();
    }
  });
});

describe('the variables a Node.js server’s endpoints read (#3055)', () => {
  it('are named in its README, its .env.example and the receipt, never with a value, and left out when there are none', async () => {
    const { c, dir } = await site('node');
    writeFileSync(join(dir, 'src', 'env-names.json'), JSON.stringify(['SEARCH_API_KEY', 'MAIL_TOKEN']));
    writeFileSync(join(dir, '.env'), 'SEARCH_API_KEY=sk-live-secret\nMAIL_TOKEN=tok-secret\n');
    // The project's own template is private, as every .env file is: the export writes its own, from the names.
    writeFileSync(join(dir, '.env.example'), 'SEARCH_API_KEY=sentinel-value\n');
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({ ok: true });
    expect(
      readFileSync(join(dest, '.env.example'), 'utf8')
        .split('\n')
        .filter((l) => l && !l.startsWith('#'))
    ).toEqual(['SEARCH_API_KEY=', 'MAIL_TOKEN=']);
    const readme = readFileSync(join(dest, 'README.md'), 'utf8');
    expect(readme).toContain('- `SEARCH_API_KEY`');
    expect(readme).toContain('- `MAIL_TOKEN`');
    expect(r.hosting).toContain('SEARCH_API_KEY and MAIL_TOKEN');
    expect(r.hosting).toContain('.env.example');
    expect(existsSync(join(dest, '.env'))).toBe(false);
    for (const f of filesIn(dest)) expect(readFileSync(join(dest, f), 'latin1'), f).not.toMatch(/sk-live-secret|tok-secret|sentinel-value/);
    // Declared no more: an export into a new folder goes without the template.
    writeFileSync(join(dir, 'src', 'env-names.json'), '[]');
    const bare = join(temp('out'), 'server');
    const again = await c.buildStaticTo(bare);
    expect(again).toMatchObject({ ok: true });
    expect(existsSync(join(bare, '.env.example'))).toBe(false);
    expect(again.hosting).not.toContain('.env.example');
  });

  it('are not named while Coming soon is on, when the server has no endpoints of the author’s own to read them', async () => {
    const { c, dir } = await site('node', { visibility: 'coming-soon' });
    writeFileSync(join(dir, 'src', 'env-names.json'), JSON.stringify(['SEARCH_API_KEY']));
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({ ok: true });
    expect(existsSync(join(dest, '.env.example'))).toBe(false);
    expect(readFileSync(join(dest, 'README.md'), 'utf8')).not.toContain('SEARCH_API_KEY');
    expect(r.hosting).not.toContain('SEARCH_API_KEY');
  });
});

describe('what a Node.js server must not answer', () => {
  it('stops for an endpoint of the developer’s own that can answer at a draft’s address, before anything is built', async () => {
    const { c, dir } = await site('node', { draft: true });
    mkdirSync(join(dir, 'src/routes/[section]'), { recursive: true });
    writeFileSync(join(dir, 'src/routes/[section]/+server.js'), 'export const GET = () => new Response("internal");\n');
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({
      ok: false,
      message:
        'The API endpoint src/routes/[section]/+server.js can answer at /staff/, the address of the draft Staff, so the Node.js server would publish it. Move the endpoint, or publish the draft, then export again.'
    });
    expect(env.served).toEqual([]);
    expect(existsSync(dest)).toBe(false);
  });

  it('stops for a button that calls an endpoint the site does not have, before anything is built (#5392)', async () => {
    const { c } = await site('node', { endpoint: true, calls: '/api/stock' });
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({
      ok: false,
      message:
        'Home: the “Check stock” button calls /api/stock, which none of the site’s API endpoints answers. Choose another endpoint for it in the Inspector, under When clicked, or add that endpoint, then export again.'
    });
    expect(existsSync(dest)).toBe(false);
    for (const ctl of controllers.splice(0)) await ctl.close();
    // The endpoint it calls is there: the site is built.
    const there = await site('node', { endpoint: true, calls: '/api/hello' });
    expect(await there.c.buildStaticTo(join(temp('out'), 'server'))).toMatchObject({ ok: true });
  });

  it('stops for a file of the site’s own the server would send at a page’s or an old address’s place', async () => {
    // Another spelling is another address to the server, whatever the disk compares.
    {
      const { c, dir } = await site('node');
      writeFileSync(join(dir, 'static', 'Contact.html'), '<p>another page</p>');
      expect((await c.buildStaticTo(join(temp('out'), 'server'))).ok).toBe(true);
      for (const ctl of controllers.splice(0)) await ctl.close();
    }
    for (const shadow of ['old.html', 'contact/index.html']) {
      const { c, dir } = await site('node', { vercel: true });
      mkdirSync(join(dir, 'static', shadow, '..'), { recursive: true });
      writeFileSync(join(dir, 'static', shadow), '<p>stale</p>');
      const dest = join(temp('out'), 'server');
      const r = await c.buildStaticTo(dest);
      expect(r.ok, shadow).toBe(false);
      expect(r.message).toContain(`file ${shadow} in static/`);
      expect(existsSync(dest)).toBe(false);
      for (const ctl of controllers.splice(0)) await ctl.close();
    }
  });
});

describe('the old addresses a Node.js server keeps', () => {
  it('stops, delivering nothing, when the server answers one with anything but its permanent redirect', async () => {
    const answers = {
      missing: 'HTTP 404',
      elsewhere: 'a redirect to /harbour/',
      queryless: 'a redirect to /harbour/contact/ without the query',
      temporary: 'HTTP 302'
    } as const;
    for (const [mode, answer] of Object.entries(answers) as Array<[keyof typeof answers, string]>) {
      const { c } = await site('node', { base: '/harbour', vercel: true });
      env.oldAddress = mode;
      const dest = join(temp('out'), 'server');
      const r = await c.buildStaticTo(dest);
      expect(r, mode).toMatchObject({
        ok: false,
        message: `The website’s Node.js server answers /old/, an old address, with ${answer} instead of a permanent redirect to /harbour/contact/. Move or remove what answers there (an API endpoint or a server hook of the project’s own), then export again.`
      });
      expect(existsSync(dest)).toBe(false);
      for (const ctl of controllers.splice(0)) await ctl.close();
    }
  });

  it('stops for a page built at one, which the server would send in place of the redirect', async () => {
    const { c } = await site('node', { base: '/harbour', vercel: true });
    env.oldAddress = 'page';
    const dest = join(temp('out'), 'server');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({
      ok: false,
      message:
        'The build has a page at /old/, an old address the Node.js server should answer with a permanent redirect. Remove what puts the page there, then export again.'
    });
    expect(env.served).toEqual([]);
    expect(existsSync(dest)).toBe(false);
  });
});

describe('a static website with an API endpoint', () => {
  it('says the build needs a server for the endpoint, naming it, and how to go on', async () => {
    const { c } = await site('static', { endpoint: true });
    const r = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(r.ok).toBe(false);
    expect(r.message).toBe(
      'The website is set to Static site, which cannot answer a page or API endpoint that needs a server: src/routes/api/hello. Choose Site with server under Deployment in Site settings (with Developer mode on) to publish it to a host or export it as a Node.js server, then publish or export again.'
    );
    expect(r.warnings[0]).toContain('export const prerender = true');
  });

  it('exports as before once the target is static and there is no endpoint, opening its pages from its folder', async () => {
    const { c, asked } = await site('static');
    const dest = join(temp('out'), 'site');
    const r = await c.buildStaticTo(dest);
    expect(r.ok).toBe(true);
    expect(env.served).toEqual([]);
    expect(asked.length).toBeGreaterThan(1);
    expect(existsSync(join(dest, 'index.html'))).toBe(true);
    expect(existsSync(join(dest, 'package.json'))).toBe(false);
    expect(r.previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  });
});
