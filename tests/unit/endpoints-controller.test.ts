/**
 * The Endpoints panel through the controller (#1481): only with Developer mode on, only in the opening it was asked
 * in, writing nothing in a project open only to look at, sending test requests to the project's own preview alone,
 * and starting the preview again after its environment changes; and its variables shared with external sources' secrets (#3045).
 */
import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

/** A stand-in for Electron's utility process that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showSaveDialog: async () => ({ canceled: true }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: async () => ({ response: 0 })
  },
  utilityProcess: { fork: () => new FakeWorker() }
}));

const { createStarterState } = await import('@catalogue/starters');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { updateSettings } = await import('../../src/main/settings');
const { createSecretStore } = await import('../../src/main/sources/secrets');

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const servers: Server[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-endpoints-ctl-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function opened(dir?: string) {
  const at = dir ?? temp('project');
  if (!dir) await (await ProjectSession.create(at, createStarterState('business', 'Harbour Lane', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  let restarts = 0;
  partOf(c, 'lifecycle').startRuntime = async () => void restarts++;
  controllers.push(c);
  expect((await c.trustAndOpen(at)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return { c, dir: at, opening: c.openingKey!, restarts: () => restarts };
}

describe('the Endpoints panel', () => {
  it('needs Developer mode, and the opening it was asked in', async () => {
    const { c, opening } = await opened();
    expect(await c.listEndpoints(opening)).toEqual({
      ok: false,
      message: 'API endpoints are custom code, which needs Developer mode. Turn it on in Settings.'
    });
    expect(await c.createEndpoint('/api/search', 'ts', opening)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Developer mode')
    });
    expect(await c.changeEndpointVariable({ name: 'KEY', declare: true }, opening)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Developer mode')
    });
    await updateSettings({ developerMode: true });
    expect(await c.listEndpoints(opening)).toEqual({ ok: true, endpoints: [] });
    expect(await c.listEndpoints('another opening')).toEqual({ ok: false, message: 'No project is open.' });
    expect(await c.createEndpoint('/api/search', 'ts', 'another opening')).toMatchObject({ ok: false, message: 'No project is open.' });
  });

  it('makes, reads and saves an endpoint in the project', async () => {
    await updateSettings({ developerMode: true });
    const { c, dir, opening } = await opened();
    const made = await c.createEndpoint('/api/search', 'js', opening);
    expect(made).toMatchObject({ ok: true, endpoint: { file: 'src/routes/api/search/+server.js', route: '/api/search' } });
    const read = await c.readEndpoint('src/routes/api/search/+server.js', opening);
    if (!read.ok) throw new Error(read.message);
    expect(
      await c.saveEndpoint('src/routes/api/search/+server.js', 'export const GET = () => new Response("hi");\n', read.hash, opening)
    ).toMatchObject({ ok: true, endpoint: { methods: ['GET'] } });
    expect(readFileSync(join(dir, 'src/routes/api/search/+server.js'), 'utf8')).toContain('"hi"');
    expect(await c.listEndpoints(opening)).toMatchObject({ ok: true, endpoints: [{ route: '/api/search', methods: ['GET'] }] });
    expect(await c.saveEndpoint('src/routes/+page.svelte', 'x', read.hash, opening)).toMatchObject({ ok: false });
  });

  it('names the endpoints a static website would stop at, with Developer mode off too, and for a full site as well (#2141, #2525)', async () => {
    await updateSettings({ developerMode: false });
    const { c, dir, opening } = await opened();
    mkdirSync(join(dir, 'src/routes/api/search'), { recursive: true });
    writeFileSync(join(dir, 'src/routes/api/search/+server.js'), 'export function GET() { return new Response("x"); }');
    expect(await c.staticExportEndpoints(opening)).toEqual({ ok: true, routes: ['/api/search'], complete: true });
    expect(await c.staticExportEndpoints('another opening')).toEqual({ ok: false, message: 'No project is open.' });
    expect((await c.apply({ operations: [{ type: 'site.update', deployTarget: 'node' }] })).ok).toBe(true);
    // Set to run as a server, it still names them: the Publish dialog says why Static site is unavailable.
    expect(await c.staticExportEndpoints(opening)).toEqual({ ok: true, routes: ['/api/search'], complete: true });
  });

  it('says which public variables .env gives a value, for a static website’s publish, with Developer mode off and never a value (#3041)', async () => {
    await updateSettings({ developerMode: false });
    const { c, dir, opening } = await opened();
    // None declared: nothing to review, and .env is not needed.
    expect(await c.publicEnv(opening)).toEqual({ ok: true, variables: [] });
    writeFileSync(join(dir, 'src/env-names.json'), JSON.stringify(['CRM_KEY', 'PUBLIC_MAP_KEY', 'PUBLIC_FEED_URL', 'PUBLIC_MADE']));
    writeFileSync(join(dir, '.env'), 'CRM_KEY=sk_live_secret\nPUBLIC_MAP_KEY=pk_123\nPUBLIC_MADE=${CRM_KEY}\n');
    const r = await c.publicEnv(opening);
    // Only the public ones, in order; one made from another variable is never built in, so it has no value here.
    expect(r).toEqual({
      ok: true,
      variables: [
        { name: 'PUBLIC_MAP_KEY', local: true },
        { name: 'PUBLIC_FEED_URL', local: false },
        { name: 'PUBLIC_MADE', local: false }
      ]
    });
    expect(JSON.stringify(r)).not.toMatch(/sk_live_secret|pk_123|CRM_KEY/);
    expect(await c.publicEnv('another opening')).toEqual({ ok: false, message: 'No project is open.' });
    // Held (Coming soon or Maintenance, #2616), the website is its holding page alone, built with none: nothing to
    // review, and a .env that can't be read stops nothing.
    expect((await c.apply({ operations: [{ type: 'site.update', visibility: 'maintenance' }] })).ok).toBe(true);
    rmSync(join(dir, '.env'));
    mkdirSync(join(dir, '.env'));
    expect(await c.publicEnv(opening)).toEqual({ ok: true, variables: [] });
    expect((await c.apply({ operations: [{ type: 'site.update', visibility: 'public' }] })).ok).toBe(true);
    expect(await c.publicEnv(opening)).toMatchObject({
      ok: false,
      message: expect.stringContaining('The site’s public variables could not be read.')
    });
  });

  it('names the project’s own server hook beside the endpoints, never the generated one every site has (#2798)', async () => {
    await updateSettings({ developerMode: false });
    const { c, dir, opening } = await opened();
    // The generated src/hooks.server.js is there, and is no server code of the author's.
    expect(existsSync(join(dir, 'src/hooks.server.js'))).toBe(true);
    expect(await c.staticExportEndpoints(opening)).toEqual({ ok: true, routes: [], complete: true });
    writeFileSync(join(dir, 'src/hooks.server.ts'), 'export const handle = async ({ event, resolve }) => resolve(event);\n');
    expect(await c.staticExportEndpoints(opening)).toEqual({ ok: true, routes: [], complete: true, hook: 'src/hooks.server.ts' });
    // Beside an endpoint that needs a server, both are named.
    mkdirSync(join(dir, 'src/routes/api/search'), { recursive: true });
    writeFileSync(join(dir, 'src/routes/api/search/+server.js'), 'export function GET() { return new Response("x"); }');
    expect(await c.staticExportEndpoints(opening)).toEqual({
      ok: true,
      routes: ['/api/search'],
      complete: true,
      hook: 'src/hooks.server.ts'
    });
  });

  it('deletes an endpoint the author has open, with the folders it leaves empty (#2141)', async () => {
    await updateSettings({ developerMode: false });
    const { c, dir, opening } = await opened();
    const file = 'src/routes/api/search/+server.js';
    expect(await c.deleteEndpoint(file, 'x', opening)).toMatchObject({ ok: false, message: expect.stringContaining('Developer mode') });
    await updateSettings({ developerMode: true });
    expect((await c.createEndpoint('/api/search', 'js', opening)).ok).toBe(true);
    const read = await c.readEndpoint(file, opening);
    if (!read.ok) throw new Error(read.message);
    expect(await c.deleteEndpoint(file, read.hash, 'another opening')).toEqual({ ok: false, message: 'No project is open.' });
    expect(await c.deleteEndpoint(file, read.hash, opening)).toEqual({ ok: true, removed: ['src/routes/api/search'] });
    expect(existsSync(join(dir, file))).toBe(false);
    expect(await c.listEndpoints(opening)).toEqual({ ok: true, endpoints: [] });
  });

  it('lands a new or saved endpoint through the preview’s hold, and answers once the preview runs it (#2234)', async () => {
    await updateSettings({ developerMode: true });
    const { c, dir, opening } = await opened();
    const file = 'src/routes/api/search/+server.ts';
    const events: string[] = [];
    // SvelteKit has the new route only a moment after Vite reports the files published: until then it is not found,
    // then SvelteKit answers OPTIONS with 405 and the endpoint's methods.
    let routed = false;
    const asked: string[] = [];
    const server = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      if (routed && req.url === '/api/search') {
        res.statusCode = 405;
        res.setHeader('allow', 'GET, HEAD, POST');
      } else res.statusCode = 404;
      events.push(`probe ${res.statusCode}`);
      res.end();
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const ctl = c as unknown as { dev: unknown };
    const lifecycle = partOf<{ early: unknown; publishedRevision: number | null; publishedTicket: number; publishMoved(): void }>(
      c,
      'lifecycle'
    );
    // The preview has started (startRuntime is stubbed here, so the opening's own hold is never handed over).
    lifecycle.early = null;
    let holding = 0;
    ctl.dev = {
      url,
      status: { state: 'ready', url },
      stop: async () => undefined,
      // Only the holds whose release names files are recorded: the session's own publications may hold too.
      hold: async () => {
        holding++;
        const taken = `hold ${existsSync(join(dir, file)) ? 'after' : 'before'} the file`;
        return (files: string[]) => {
          holding--;
          if (files.length) events.push(taken, `release ${files.join(',')} ${existsSync(join(dir, file)) ? 'after' : 'before'} the file`);
        };
      },
      notifyRevision: (revision: number, ticket: number) => {
        events.push('revision');
        // Vite takes the files a little later, and only then says the revision is published.
        setTimeout(() => {
          events.push('published');
          lifecycle.publishedRevision = Math.max(lifecycle.publishedRevision ?? 0, revision);
          lifecycle.publishedTicket = Math.max(lifecycle.publishedTicket, ticket);
          lifecycle.publishMoved();
          setTimeout(() => {
            events.push('routed');
            routed = true;
          }, 400);
        }, 30);
      }
    };
    try {
      const made = await c.createEndpoint('/api/search', 'ts', opening);
      expect(made).toMatchObject({ ok: true, endpoint: { file } });
      expect(events.slice(0, 4)).toEqual(['hold before the file', `release ${file} after the file`, 'revision', 'published']);
      // The route is asked for only once the preview has the files, and waited for while it is not found.
      const probes = events.slice(4, -2);
      expect(probes.length).toBeGreaterThan(0);
      expect(new Set(probes)).toEqual(new Set(['probe 404']));
      expect(events.slice(-2)).toEqual(['routed', 'probe 405']);
      // Asked without running the endpoint's own handlers.
      expect(new Set(asked)).toEqual(new Set(['OPTIONS /api/search']));
      expect(holding).toBe(0);
      events.length = 0;
      asked.length = 0;
      if (!made.ok) return;
      const saved = await c.saveEndpoint(file, 'export const GET = () => new Response("hi");\n', made.hash, opening);
      expect(saved).toMatchObject({ ok: true });
      // A save changes no route: the preview is waited for, its route list is not asked.
      expect(events).toEqual(['hold after the file', `release ${file} after the file`, 'revision', 'published']);
      expect(asked).toEqual([]);
      expect(holding).toBe(0);
      events.length = 0;
      // A save refused as a conflict changes nothing: its hold ends naming no file, and the preview is not waited for.
      expect(await c.saveEndpoint(file, 'x', made.hash, opening)).toMatchObject({ ok: false, conflict: true });
      expect(events).toEqual([]);
      expect(holding).toBe(0);
    } finally {
      ctl.dev = null;
    }
  });

  it('writes nothing in a project open only to look at, while still listing what it has', async () => {
    await updateSettings({ developerMode: true });
    const { c, dir, opening } = await opened();
    expect((await c.createEndpoint('/api/search', 'ts', opening)).ok).toBe(true);
    await c.close();
    // Another window holds the project, so this one opens it read-only.
    writeFileSync(
      join(dir, '.siteorigin/lock.json'),
      JSON.stringify({ pid: process.pid, host: hostname(), instance: 'another-window', started: new Date().toISOString() })
    );
    const viewer = await opened(dir);
    const before = viewer.restarts();
    expect(viewer.c.session?.readOnly).toBeTruthy();
    expect(await viewer.c.listEndpoints(viewer.opening)).toMatchObject({ ok: true, endpoints: [{ route: '/api/search' }] });
    expect(await viewer.c.createEndpoint('/api/other', 'ts', viewer.opening)).toMatchObject({ ok: false });
    const kept = await viewer.c.readEndpoint('src/routes/api/search/+server.ts', viewer.opening);
    if (!kept.ok) throw new Error(kept.message);
    expect(await viewer.c.deleteEndpoint('src/routes/api/search/+server.ts', kept.hash, viewer.opening)).toMatchObject({ ok: false });
    expect(existsSync(join(dir, 'src/routes/api/search/+server.ts'))).toBe(true);
    expect(await viewer.c.changeEndpointVariable({ name: 'KEY', declare: true }, viewer.opening)).toMatchObject({ ok: false });
    expect(existsSync(join(dir, 'src/routes/api/other'))).toBe(false);
    expect(existsSync(join(dir, 'src/env-names.json'))).toBe(false);
    expect(viewer.restarts()).toBe(before);
  });

  it('starts the preview again after a change to the environment, and never says a value', async () => {
    await updateSettings({ developerMode: true });
    const { c, dir, opening, restarts } = await opened();
    const before = restarts();
    const r = await c.changeEndpointVariable({ name: 'SEARCH_KEY', declare: true, value: 'sk_live_123' }, opening);
    expect(r).toEqual({
      ok: true,
      environment: {
        variables: [{ name: 'SEARCH_KEY', local: true, declared: true }],
        declarations: 'managed',
        sourceSecrets: { own: [], linked: [] }
      }
    });
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('SEARCH_KEY=sk_live_123\n');
    expect(restarts()).toBe(before + 1);
    // Nothing changed, nothing to start again for.
    await c.changeEndpointVariable({ name: 'SEARCH_KEY', declare: true }, opening);
    expect(restarts()).toBe(before + 1);
    expect(JSON.stringify(await c.endpointEnvironment(opening))).not.toContain('sk_live_123');
    // .env changed in another editor: the panel starts the preview again when asked, to read it.
    await c.reloadEndpointEnvironment(opening);
    await vi.waitFor(() => expect(restarts()).toBe(before + 2));
    expect(await c.reloadEndpointEnvironment('another opening')).toEqual({ ok: false, message: 'No project is open.' });
    expect(restarts()).toBe(before + 2);
  });

  it('adds a variable from a source secret only where none has a value, two at once included, and copies none where the project declares its own (#3045)', async () => {
    await updateSettings({ developerMode: true });
    const { c, dir, opening } = await opened();
    const projectId = c.session!.state.manifest.projectId;
    const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
    expect(await c.setSourceSecret('cms-token', 'tok-cms-first-1', opening)).toEqual({ ok: true });
    expect(await c.setSourceSecret('api-key', 'tok-api-first-1', opening)).toEqual({ ok: true });
    // Both asked at once, for one variable: the first gives it its value, the second is refused, and keeps its own.
    const both = await Promise.all([
      c.changeEndpointVariable({ name: 'SHARED_KEY', declare: true, fromSourceSecret: 'cms-token' }, opening),
      c.changeEndpointVariable({ name: 'SHARED_KEY', declare: true, fromSourceSecret: 'api-key' }, opening)
    ]);
    const won = both[0].ok ? 'cms-token' : 'api-key';
    const lost = won === 'cms-token' ? 'api-key' : 'cms-token';
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toEqual({
      ok: false,
      message: `SHARED_KEY already has a value here: give it ${lost}’s value with its Change value instead.`
    });
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(`SHARED_KEY=${won === 'cms-token' ? 'tok-cms-first-1' : 'tok-api-first-1'}\n`);
    expect(await secrets.entries(projectId)).toEqual(
      [
        { name: won, env: 'SHARED_KEY', problem: null },
        { name: lost, problem: null }
      ].sort((a, b) => a.name.localeCompare(b.name))
    );
    // Declarations of the project's own decide which variables are public: no source's value is given to one there,
    // added or rotated.
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'env.ts'), 'export const variables = {};\n');
    const own = 'This project declares its variables itself (in its own src/env.js or src/env.ts), which decides whether';
    expect(await c.changeEndpointVariable({ name: 'OTHER_KEY', declare: true, fromSourceSecret: lost }, opening)).toEqual({
      ok: false,
      message: expect.stringContaining(own)
    });
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(`SHARED_KEY=${won === 'cms-token' ? 'tok-cms-first-1' : 'tok-api-first-1'}\n`);
    // A new value typed for the shared secret is not a saved one copied: it goes to the variable, as one typed in the
    // Endpoints panel would.
    expect(await c.setSourceSecret(won, 'tok-rotated-here', opening)).toEqual({ ok: true });
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('SHARED_KEY=tok-rotated-here\n');
    expect(await secrets.resolve(projectId, [lost])).toEqual({ [lost]: lost === 'cms-token' ? 'tok-cms-first-1' : 'tok-api-first-1' });
  });

  it('gives a variable a source secret’s value and links the secret to it, so one rotation changes both and no value is said (#3045)', async () => {
    await updateSettings({ developerMode: true });
    const { c, dir, opening, restarts } = await opened();
    const projectId = c.session!.state.manifest.projectId;
    const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
    const kept = () => readFileSync(join(env.userData, 'source-secrets.json'), 'utf8');
    expect(await c.setSourceSecret('cms-token', 'tok-cms-first-1', opening)).toEqual({ ok: true });
    expect(await c.endpointEnvironment(opening)).toEqual({
      ok: true,
      environment: { variables: [], declarations: 'managed', sourceSecrets: { own: ['cms-token'], linked: [] } }
    });
    const before = restarts();
    // Copied in the main process: the value is never sent through the editor, and comes back in nothing it is told.
    const made = await c.changeEndpointVariable({ name: 'CMS_TOKEN', declare: true, fromSourceSecret: 'cms-token' }, opening);
    expect(made).toEqual({
      ok: true,
      environment: {
        variables: [{ name: 'CMS_TOKEN', local: true, declared: true }],
        declarations: 'managed',
        sourceSecrets: { own: [], linked: [{ name: 'cms-token', env: 'CMS_TOKEN' }] }
      }
    });
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('CMS_TOKEN=tok-cms-first-1\n');
    expect(restarts()).toBe(before + 1);
    // The credential is kept once, in .env: the source secret names the variable.
    expect(JSON.parse(kept())).toEqual({ [projectId]: { [dir]: { 'cms-token': { env: 'CMS_TOKEN' } } } });
    expect(await c.sourceSecretLinks(opening)).toEqual({
      links: [{ name: 'cms-token', env: 'CMS_TOKEN', problem: null }],
      variables: ['CMS_TOKEN']
    });
    expect(await c.sourceSecretNames(opening)).toEqual(['cms-token']);
    // Rotated in the Endpoints panel: the source signs in with the new value.
    await c.changeEndpointVariable({ name: 'CMS_TOKEN', value: 'tok-cms-second-2' }, opening);
    expect(await secrets.resolve(projectId, ['cms-token'])).toEqual({ 'cms-token': 'tok-cms-second-2' });
    // Rotated in Connect external source: the variable is given it, and the preview starts again to read it.
    const rotated = restarts();
    expect(await c.setSourceSecret('cms-token', 'abc', opening)).toEqual({ ok: false, message: 'A secret is at least 4 characters.' });
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('CMS_TOKEN=tok-cms-second-2\n');
    expect(restarts()).toBe(rotated);
    // Not while the preview reads the variable from a file in place of .env: the source would sign in with another value.
    writeFileSync(join(dir, '.env.development'), 'CMS_TOKEN=tok-for-the-preview\n');
    expect(await c.setSourceSecret('cms-token', 'tok-cms-not-this', opening)).toEqual({
      ok: false,
      message: expect.stringContaining('.env.development sets CMS_TOKEN too')
    });
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('CMS_TOKEN=tok-cms-second-2\n');
    rmSync(join(dir, '.env.development'));
    expect(await c.setSourceSecret('cms-token', '  tok-cms-third-3 ', opening)).toEqual({ ok: true });
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('CMS_TOKEN=tok-cms-third-3\n');
    expect(restarts()).toBe(before + 3);
    expect(kept()).not.toContain('tok-cms');
    // Its value cleared, the link stays, saying why the source cannot sign in, never as a saved secret.
    await c.changeEndpointVariable({ name: 'CMS_TOKEN', value: null }, opening);
    expect(await c.sourceSecretLinks(opening)).toEqual({
      links: [{ name: 'cms-token', env: 'CMS_TOKEN', problem: expect.stringContaining('which has no value on this computer') }],
      variables: []
    });
    expect(await c.sourceSecretNames(opening)).toEqual([]);
    // Linked only to a variable with a value it can sign in with, and only to a name a variable can have.
    expect(await c.setSourceSecret('api-key', 'tok-api-own-1', opening)).toEqual({ ok: true });
    expect(await c.linkSourceSecret('api-key', 'CMS_TOKEN', opening)).toEqual({
      ok: false,
      message: expect.stringContaining('which has no value on this computer')
    });
    expect(await c.linkSourceSecret('api-key', 'cms-token', opening)).toMatchObject({
      ok: false,
      message: expect.stringContaining('letters, numbers and underscores')
    });
    // Nor a public variable, whose value goes to every visitor (#3041).
    expect(await c.linkSourceSecret('api-key', 'PUBLIC_TOKEN', opening)).toMatchObject({
      ok: false,
      message: expect.stringContaining('sent to the browser')
    });
    await c.changeEndpointVariable({ name: 'CMS_TOKEN', value: 'tok-cms-fourth-4' }, opening);
    expect(await c.linkSourceSecret('api-key', 'CMS_TOKEN', opening)).toEqual({ ok: true });
    expect(await secrets.resolve(projectId, ['api-key', 'cms-token'])).toEqual({
      'api-key': 'tok-cms-fourth-4',
      'cms-token': 'tok-cms-fourth-4'
    });
    expect(kept()).not.toContain('tok-api-own-1');
    const linked = restarts();
    // Kept apart again: a copy of the value it had, which a later rotation leaves alone. Nothing for the preview to read.
    expect(await c.linkSourceSecret('api-key', null, opening)).toEqual({ ok: true });
    await c.changeEndpointVariable({ name: 'CMS_TOKEN', value: 'tok-cms-fifth-5' }, opening);
    expect(await secrets.resolve(projectId, ['api-key', 'cms-token'])).toEqual({
      'api-key': 'tok-cms-fourth-4',
      'cms-token': 'tok-cms-fifth-5'
    });
    expect(restarts()).toBe(linked + 1);
    // A secret already linked has no value of its own to give, and one not saved has none at all.
    expect(await c.changeEndpointVariable({ name: 'OTHER_TOKEN', declare: true, fromSourceSecret: 'cms-token' }, opening)).toEqual({
      ok: false,
      message: 'The source secret "cms-token" already takes its value from CMS_TOKEN.'
    });
    expect(await c.changeEndpointVariable({ name: 'OTHER_TOKEN', declare: true, fromSourceSecret: 'nothing' }, opening)).toMatchObject({
      ok: false
    });
    expect(
      await c.changeEndpointVariable({ name: 'OTHER_TOKEN', fromSourceSecret: 'api-key', value: 'x' } as never, opening)
    ).toMatchObject({ ok: false });
    // Nor to a variable the preview reads from a file in place of .env: the secret keeps its own value.
    writeFileSync(join(dir, '.env.local'), 'OTHER_TOKEN=tok-for-the-preview\n');
    expect(await c.changeEndpointVariable({ name: 'OTHER_TOKEN', declare: true, fromSourceSecret: 'api-key' }, opening)).toEqual({
      ok: false,
      message: expect.stringContaining('.env.local sets OTHER_TOKEN too')
    });
    rmSync(join(dir, '.env.local'));
    // Nor to a variable a public one is made from, whose value goes to browsers.
    writeFileSync(join(dir, '.env'), 'CMS_TOKEN=tok-cms-fifth-5\nVITE_SHOWN=${OTHER_TOKEN}\n');
    expect(await c.changeEndpointVariable({ name: 'OTHER_TOKEN', declare: true, fromSourceSecret: 'api-key' }, opening)).toEqual({
      ok: false,
      message:
        'VITE_SHOWN is made from OTHER_TOKEN, and a public variable’s value is sent to browsers, so "api-key" is not given to OTHER_TOKEN.'
    });
    writeFileSync(join(dir, '.env'), 'CMS_TOKEN=tok-cms-fifth-5\n');
    // Nor to a public variable itself (#3041): refused before the secret's value is written anywhere.
    expect(await c.changeEndpointVariable({ name: 'PUBLIC_TOKEN', declare: true, fromSourceSecret: 'api-key' }, opening)).toEqual({
      ok: false,
      message: expect.stringContaining('sent to the browser')
    });
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('CMS_TOKEN=tok-cms-fifth-5\n');
    // Nor, as a variable added, to one that already has a value: that is its own Change value.
    expect(await c.changeEndpointVariable({ name: 'CMS_TOKEN', declare: true, fromSourceSecret: 'api-key' }, opening)).toEqual({
      ok: false,
      message: 'CMS_TOKEN already has a value here: give it api-key’s value with its Change value instead.'
    });
    expect(await secrets.entries(projectId)).toEqual([
      { name: 'api-key', problem: null },
      { name: 'cms-token', env: 'CMS_TOKEN', problem: null }
    ]);
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('CMS_TOKEN=tok-cms-fifth-5\n');
    // A .env that cannot be read keeps the link as it is, rather than losing it.
    if (process.platform !== 'win32') {
      renameSync(join(dir, '.env'), join(dir, '.env.real'));
      symlinkSync(join(dir, '.env.real'), join(dir, '.env'));
      expect(await c.linkSourceSecret('cms-token', null, opening)).toEqual({
        ok: false,
        message: expect.stringContaining('could not be read')
      });
      expect(await secrets.entries(projectId)).toContainEqual(expect.objectContaining({ name: 'cms-token', env: 'CMS_TOKEN' }));
      rmSync(join(dir, '.env'));
      renameSync(join(dir, '.env.real'), join(dir, '.env'));
    }
    // With Developer mode off, nothing is linked and a linked value is not changed from the source, which can still keep a copy.
    await c.linkSourceSecret('api-key', 'CMS_TOKEN', opening);
    await updateSettings({ developerMode: false });
    expect(await c.sourceSecretLinks(opening)).toEqual({
      links: [
        { name: 'api-key', env: 'CMS_TOKEN', problem: null },
        { name: 'cms-token', env: 'CMS_TOKEN', problem: null }
      ],
      variables: null
    });
    expect(await c.linkSourceSecret('other', 'CMS_TOKEN', opening)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Developer mode')
    });
    expect(await c.setSourceSecret('cms-token', 'tok-cms-sixth-6', opening)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Developer mode')
    });
    expect(await c.linkSourceSecret('cms-token', null, opening)).toEqual({ ok: true });
    expect(await secrets.resolve(projectId, ['cms-token'])).toEqual({ 'cms-token': 'tok-cms-fifth-5' });
    // From another opening, nothing.
    expect(await c.sourceSecretLinks('another opening')).toEqual({ links: [], variables: null });
    expect(await c.linkSourceSecret('api-key', null, 'another opening')).toEqual({ ok: false, message: 'No project is open.' });
    expect(JSON.stringify(await c.sourceSecretLinks(opening))).not.toContain('tok-cms');
  });

  it('shows its links, and links, copies or changes nothing, in a project open only to look at (#3045)', async () => {
    await updateSettings({ developerMode: true });
    const { c, dir, opening } = await opened();
    expect((await c.changeEndpointVariable({ name: 'CMS_TOKEN', declare: true, value: 'tok-cms-first-1' }, opening)).ok).toBe(true);
    expect(await c.setSourceSecret('cms-token', 'tok-cms-own-1', opening)).toEqual({ ok: true });
    expect(await c.setSourceSecret('api-key', 'tok-api-own-1', opening)).toEqual({ ok: true });
    expect(await c.linkSourceSecret('cms-token', 'CMS_TOKEN', opening)).toEqual({ ok: true });
    await c.close();
    const kept = readFileSync(join(env.userData, 'source-secrets.json'), 'utf8');
    writeFileSync(
      join(dir, '.siteorigin/lock.json'),
      JSON.stringify({ pid: process.pid, host: hostname(), instance: 'another-window', started: new Date().toISOString() })
    );
    const viewer = await opened(dir);
    expect(viewer.c.session?.readOnly).toBeTruthy();
    expect(await viewer.c.sourceSecretLinks(viewer.opening)).toEqual({
      links: [{ name: 'cms-token', env: 'CMS_TOKEN', problem: null }],
      variables: null
    });
    expect(await viewer.c.linkSourceSecret('api-key', 'CMS_TOKEN', viewer.opening)).toMatchObject({ ok: false });
    expect(await viewer.c.linkSourceSecret('cms-token', null, viewer.opening)).toMatchObject({ ok: false });
    expect(await viewer.c.setSourceSecret('cms-token', 'tok-cms-rotated', viewer.opening)).toMatchObject({ ok: false });
    expect(await viewer.c.setSourceSecret('api-key', 'tok-api-rotated', viewer.opening)).toMatchObject({ ok: false });
    expect(
      await viewer.c.changeEndpointVariable({ name: 'API_KEY', declare: true, fromSourceSecret: 'api-key' }, viewer.opening)
    ).toMatchObject({ ok: false });
    expect(readFileSync(join(env.userData, 'source-secrets.json'), 'utf8')).toBe(kept);
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe('CMS_TOKEN=tok-cms-first-1\n');
  });

  it('sends a test request to the project’s own preview once it is running, and to nothing else', async () => {
    await updateSettings({ developerMode: true });
    const { c, opening } = await opened();
    expect(await c.sendEndpointRequest({ method: 'GET', path: '/api/hello' }, opening)).toEqual({
      ok: false,
      message: 'The preview is not running yet. Wait for it to start, then send the request again.'
    });
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ url: req.url, origin: req.headers.origin }));
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const held = c as unknown as { dev: unknown };
    held.dev = { url, stop: async () => undefined, status: { state: 'ready', url } };
    try {
      const r = await c.sendEndpointRequest({ method: 'GET', path: '/api/hello?name=ana' }, opening);
      expect(r).toMatchObject({ ok: true, status: 200 });
      if (r.ok) expect(JSON.parse(r.body)).toEqual({ url: '/api/hello?name=ana', origin: url });
      expect(await c.sendEndpointRequest({ method: 'GET', path: '/@fs/etc/passwd' }, opening)).toMatchObject({ ok: false });
      expect(await c.sendEndpointRequest({ method: 'GET', path: '/api/hello' }, 'another opening')).toEqual({
        ok: false,
        message: 'No project is open.'
      });
    } finally {
      held.dev = null;
    }
  });

  it('stops only the test request sent with the id given, one not under way yet included (#3056)', async () => {
    await updateSettings({ developerMode: true });
    const { c, opening } = await opened();
    // Answers once released, so a request stays under way.
    const waiting: Array<() => void> = [];
    const server = createServer((req, res) => waiting.push(() => res.end(req.url)));
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const held = c as unknown as { dev: unknown };
    held.dev = { url, stop: async () => undefined, status: { state: 'ready', url } };
    try {
      const b = c.sendEndpointRequest({ method: 'GET', path: '/api/b' }, opening, 'tester-b');
      await vi.waitFor(() => expect(waiting.length).toBe(1));
      // Another tester's id: B carries on.
      c.stopEndpointRequest('tester-a');
      waiting[0]();
      expect(await b).toMatchObject({ ok: true, status: 200, body: '/api/b' });
      // Stopped by its own id while its project is still being checked: it never starts.
      const d = c.sendEndpointRequest({ method: 'GET', path: '/api/d' }, opening, 'tester-d');
      c.stopEndpointRequest('tester-d');
      expect(await d).toEqual({ ok: false, message: 'The request was stopped.' });
      expect(waiting.length).toBe(1);
      // Two stopped before they start, one after the other: neither reaches the preview.
      const f = c.sendEndpointRequest({ method: 'POST', path: '/api/f' }, opening, 'tester-f');
      const g = c.sendEndpointRequest({ method: 'POST', path: '/api/g' }, opening, 'tester-g');
      c.stopEndpointRequest('tester-f');
      c.stopEndpointRequest('tester-g');
      expect(await f).toEqual({ ok: false, message: 'The request was stopped.' });
      expect(await g).toEqual({ ok: false, message: 'The request was stopped.' });
      expect(waiting.length).toBe(1);
      // A stop for a request already answered stops nothing later sent under another id.
      c.stopEndpointRequest('tester-b');
      // Under way, its own id stops it.
      const e = c.sendEndpointRequest({ method: 'GET', path: '/api/e' }, opening, 'tester-e');
      await vi.waitFor(() => expect(waiting.length).toBe(2));
      c.stopEndpointRequest('tester-e');
      expect(await e).toEqual({ ok: false, message: 'The request was stopped.' });
    } finally {
      waiting.forEach((done) => done());
      held.dev = null;
    }
  });
});
