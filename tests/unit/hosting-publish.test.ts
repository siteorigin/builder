/**
 * Publishing a static website straight to a hosting provider through the controller (#2492), with a fake provider
 * adapter in place of Vercel, Netlify and Cloudflare: the token is checked before it is kept and never leaves the
 * user's credential file; a site is listed, made and chosen; the website is built and checked as the website export
 * builds it, each file handed to the provider with its digests, the stages said in order, and the provider's receipt
 * kept in the project's own `.siteorigin`. A Node.js server, a website holding a secret, a refusal at the host and a
 * publish called off before or during its upload each end with nothing recorded, and no live network is used.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
  userData: '',
  /** Holds a build until the test lets it go; a build called off meanwhile ends as the real one does. */
  duringBuild: null as null | ((signal?: AbortSignal) => Promise<void>),
  builds: 0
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
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/')).sort() : [];

// The website build without SvelteKit, as in export-cancel.test.ts: each page module becomes the HTML file a static
// host serves at its address, and static/ is copied as it is. A build called off ends at once.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  dependenciesReady: async () => true,
  buildProject: async (dir: string, signal?: AbortSignal) => {
    env.builds++;
    await env.duringBuild?.(signal);
    if (signal?.aborted) return { ok: false, cancelled: true, error: 'The build was called off.', logs: [], exited: true };
    const out = join(dir, 'build');
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), out, { recursive: true });
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.svelte'))) {
      const html = dirname(f).endsWith('.html') ? join(out, dirname(f)) : join(out, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      writeFileSync(html, `<!doctype html><html><head><meta charset="utf-8"></head><body><main id="main"><p>Built ${f}</p></main></body></html>`);
    }
    return { ok: true, logs: [], exited: true };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => ({ ...(await original<typeof import('../../src/main/runtime/stage')>()), KeptTools: class { take = async () => ({ keep: async () => undefined }); } }));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { HostingError } = await import('../../src/main/hosting/provider');
const { HOSTING_CREDENTIALS_FILE } = await import('../../src/main/hosting/credentials');
const { DEPLOY_STATE_FILE } = await import('../../src/main/hosting/binding');
const { readProjectZip, unpackProject } = await import('../../src/main/unzip');
const { writeDeployBinding } = await import('../../src/main/hosting/binding');
const { secretInFile } = await import('../../src/main/hosting/publish');
const { createCloudflarePagesAdapter } = await import('../../src/main/hosting/cloudflare');
const { fakeCloudflare } = await import('./fake-cloudflare');
type HostingProviderAdapter = import('../../src/main/hosting/provider').HostingProviderAdapter;
type DeployRequest = import('../../src/main/hosting/provider').DeployRequest;
type HostingProgress = import('@shared/hosting').HostingProgress;
type HostingSite = import('@shared/hosting').HostingSite;

const TOKEN = 'nfp_7Hq2Lx9Vb4Nc6Md8Kf1Jg3Ps5Rt';

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-hosting-publish-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.duringBuild = null;
  env.builds = 0;
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const stagingLeft = () => (existsSync(join(env.userData, 'build-staging')) ? readdirSync(join(env.userData, 'build-staging')).filter((n) => n.startsWith('export-')) : []);

/** Every file under `dir` holding `needle`. */
const holds = (dir: string, needle: string) => filesIn(dir).filter((f) => readFileSync(join(dir, f)).includes(needle));

/** A fake Netlify: one team, the sites made in it, and each deployment it was handed, with every file's bytes. */
function fakeHost() {
  const sites: HostingSite[] = [];
  const deploys: Array<{ token: string; siteId: string; files: Array<{ path: string; size: number; sha1: string; sha256: string; bytes: Buffer }> }> = [];
  const host = {
    sites,
    deploys,
    verified: [] as string[],
    /** Runs as the upload starts, before any file is read: a test holds or fails the upload here. */
    duringUpload: null as null | ((request: DeployRequest) => Promise<void>),
    adapter: {
      id: 'netlify',
      async verifyToken(token) {
        host.verified.push(token);
        if (token !== TOKEN) throw new HostingError('auth-rejected', `Netlify refused the token ${token}.`);
        return { accounts: [{ id: 'team_books', name: 'Bookshop team' }] };
      },
      async listSites(token) {
        if (token !== TOKEN) throw new HostingError('auth-rejected', 'Netlify refused the token.');
        return { accounts: [{ id: 'team_books', name: 'Bookshop team' }, { id: 'team_empty', name: 'No sites yet' }], sites: [...sites] };
      },
      async createSite(token, { accountId, name }) {
        if (token !== TOKEN) throw new HostingError('auth-rejected', 'Netlify refused the token.');
        // Without a name, one the host chooses.
        const named = name ?? `quiet-river-${sites.length + 1}`;
        const site = { id: `site-${sites.length + 1}`, name: named, accountId, url: `https://${named}.netlify.app/` };
        sites.push(site);
        return site;
      },
      async deployFiles(token, request) {
        await host.duringUpload?.(request);
        const files = [];
        for (const [i, f] of request.files.entries()) {
          if (request.signal.aborted) throw new HostingError('cancelled', 'Called off.');
          files.push({ path: f.path, size: f.size, sha1: f.sha1, sha256: f.sha256, bytes: await f.read() });
          request.onProgress?.(i + 1, request.files.length);
        }
        deploys.push({ token, siteId: request.siteId, files });
        const site = sites.find((s) => s.id === request.siteId);
        return { deployId: `dpl_${deploys.length}`, url: site?.url ?? 'https://unknown.netlify.app/' };
      }
    } as HostingProviderAdapter
  };
  return host;
}

/** A business site, open in a controller with the fake host; the hosting events it sends are kept. */
async function site(opts: { node?: boolean } = {}) {
  const dir = temp('project');
  const state = createStarterState('business', 'Bookshop', false);
  state.site.baseUrl = 'https://books.example';
  if (opts.node) state.site.deployTarget = 'node';
  await (await ProjectSession.create(dir, state)).close();
  return open(dir);
}

async function open(dir: string, host = fakeHost()) {
  const c = new Controller(() => null);
  const progress: HostingProgress[] = [];
  const sent: unknown[] = [];
  c.send = (channel: string, payload?: unknown) => {
    sent.push([channel, payload]);
    if (channel === 'hosting:progress') progress.push(payload as HostingProgress);
  };
  c.startRuntime = async () => undefined;
  c.hostingProviders = { netlify: host.adapter };
  c.pageCheck = async () => ({ status: 'working' });
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return { c, dir, host, progress, sent };
}

/** Publish to the target the project has now, as the editor confirms it (a made-up binding when it has none). */
async function publish(c: InstanceType<typeof Controller>, id: string) {
  const now = await c.hostingBinding();
  return c.hostingPublish({ bindingId: (now.ok && now.binding?.id) || `hb_${'0'.repeat(24)}`, id });
}

/** Connected to the fake host, with a site made and chosen as the project's target. */
async function bound(opts: { node?: boolean } = {}) {
  const at = await site(opts);
  expect(await at.c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
  const made = await at.c.hostingCreateSite('netlify', 'team_books', 'bookshop');
  if (!made.ok) throw new Error(made.message);
  const set = await at.c.hostingSetBinding({ provider: 'netlify', accountId: 'team_books', siteId: made.site.id, siteName: made.site.name });
  if (!set.ok || !set.binding) throw new Error('not bound');
  return { ...at, binding: set.binding };
}

describe('connecting to a hosting provider', () => {
  it('has each provider’s own adapter: Vercel’s, Netlify’s and Cloudflare’s', () => {
    const c = new Controller(() => null);
    expect(Object.keys(c.hostingProviders).sort()).toEqual(['cloudflare', 'netlify', 'vercel']);
    expect(c.hostingProviders.netlify?.id).toBe('netlify');
    expect(c.hostingProviders.vercel?.id).toBe('vercel');
    expect(c.hostingProviders.cloudflare?.id).toBe('cloudflare');
  });

  it('keeps a token only once the provider accepts it, never says it back, and lists every account and its sites', async () => {
    const { c, dir, host, sent } = await site();
    expect(await c.hostingStatus()).toEqual({
      ok: true,
      connections: [
        { provider: 'vercel', available: false, connected: false },
        { provider: 'netlify', available: true, connected: false },
        { provider: 'cloudflare', available: false, connected: false }
      ]
    });
    // A provider the app has no adapter for yet, a token that is no token, a provider that is none.
    expect(await c.hostingConnect('vercel', TOKEN)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(await c.hostingConnect('netlify', 'short')).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingConnect('heroku', TOKEN)).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingListSites('netlify')).toMatchObject({ ok: false, code: 'not-connected' });

    const connected = await c.hostingConnect('netlify', ` ${TOKEN} `);
    expect(connected).toEqual({ ok: true, connection: { provider: 'netlify', available: true, connected: true }, accounts: [{ id: 'team_books', name: 'Bookshop team' }] });
    expect(host.verified).toEqual([TOKEN]);
    // A token the provider refuses is said without itself, and the one kept stays.
    const wrong = `${TOKEN}-wrong`;
    const refused = await c.hostingConnect('netlify', wrong);
    expect(refused).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(JSON.stringify(refused)).not.toContain(wrong);
    expect(await c.hostingCredentials.get('netlify')).toBe(TOKEN);

    const made = await c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    expect(made).toEqual({ ok: true, site: { id: 'site-1', name: 'bookshop', accountId: 'team_books', url: 'https://bookshop.netlify.app/' } });
    expect(await c.hostingCreateSite('netlify', 'team_books', 'two\nlines')).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingCreateSite('netlify', 'team_books', 42)).toMatchObject({ ok: false, code: 'invalid' });
    // No name, or only spaces: the host names the site itself.
    expect(await c.hostingCreateSite('netlify', 'team_books', undefined)).toMatchObject({ ok: true, site: { id: 'site-2', name: 'quiet-river-2' } });
    expect(await c.hostingCreateSite('netlify', 'team_books', '  ')).toMatchObject({ ok: true, site: { id: 'site-3', name: 'quiet-river-3' } });
    const listed = await c.hostingListSites('netlify');
    expect(listed).toMatchObject({ ok: true, accounts: [{ id: 'team_books' }, { id: 'team_empty' }], sites: [{ id: 'site-1', name: 'bookshop' }, { id: 'site-2' }, { id: 'site-3' }] });

    // The token is in the user's own file alone: never the project, never what the window was sent.
    expect(holds(dir, TOKEN)).toEqual([]);
    expect(holds(env.userData, TOKEN)).toEqual([HOSTING_CREDENTIALS_FILE]);
    expect(JSON.stringify(sent)).not.toContain(TOKEN);

    expect(await c.hostingDisconnect('netlify')).toEqual({ ok: true, connection: { provider: 'netlify', available: true, connected: false }, accounts: [] });
    expect(await c.hostingCredentials.get('netlify')).toBeNull();
    expect(holds(env.userData, TOKEN)).toEqual([]);
  });

  it('keeps a site chosen again, with its receipt, and starts afresh on another site', async () => {
    const { c, dir, binding } = await bound();
    expect(binding).toMatchObject({ id: expect.stringMatching(/^hb_[0-9a-f]{24}$/), provider: 'netlify', accountId: 'team_books', siteId: 'site-1', siteName: 'bookshop', receipt: null });
    expect(await c.hostingBinding()).toEqual({ ok: true, binding });
    const kept = JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8'));
    expect(kept).toMatchObject({ ...binding, owner: { projectId: c.snapshot()!.state.manifest.projectId } });
    const published = await publish(c, 'p1');
    if (!published.ok) throw new Error(published.message);
    // Renamed at the host: the same binding, its receipt kept.
    const renamed = await c.hostingSetBinding({ provider: 'netlify', accountId: 'team_books', siteId: 'site-1', siteName: 'bookshop-2026' });
    expect(renamed).toEqual({ ok: true, binding: { ...binding, siteName: 'bookshop-2026', receipt: published.receipt } });
    // Another site: a new binding, nothing known of it.
    const other = await c.hostingSetBinding({ provider: 'netlify', accountId: 'team_books', siteId: 'site-9', siteName: 'other' });
    expect(other).toMatchObject({ ok: true, binding: { siteId: 'site-9', receipt: null } });
    expect((other as { binding: { id: string } }).binding.id).not.toBe(binding.id);
    // A token is never a site's name or ID.
    expect(await c.hostingSetBinding({ provider: 'netlify', accountId: 'team_books', siteId: TOKEN, siteName: 'x' })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingSetBinding(null)).toEqual({ ok: true, binding: null });
    expect(existsSync(join(dir, DEPLOY_STATE_FILE))).toBe(false);
  });

  it('has Vercel’s own adapter, available to connect to', async () => {
    const c = new Controller(() => null);
    expect(c.hostingProviders.vercel?.id).toBe('vercel');
    expect(await c.hostingStatus()).toMatchObject({ ok: true, connections: expect.arrayContaining([{ provider: 'vercel', available: true, connected: false }]) });
  });
});

describe('publishing straight to a host', () => {
  it('builds and checks the website, hands every file over with its digests, says each stage, and keeps the receipt', async () => {
    const { c, dir, host, progress, sent, binding } = await bound();
    const revision = c.snapshot()!.revision;
    const r = await publish(c, 'run-1');
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({ ok: true, receiptSaved: true, receipt: { url: 'https://bookshop.netlify.app/', revision, deployId: 'dpl_1', publishedAt: expect.any(String) } });

    // The website as the website export builds it, each file with its own bytes and digests.
    expect(host.deploys).toHaveLength(1);
    const [deploy] = host.deploys;
    expect(deploy.siteId).toBe('site-1');
    const paths = deploy.files.map((f) => f.path);
    expect(paths).toEqual([...paths].sort());
    expect(paths).toEqual(expect.arrayContaining(['index.html', 'about/index.html', 'contact/index.html', 'sitemap.xml', 'robots.txt', '404.html']));
    for (const f of deploy.files) {
      expect(f.size).toBe(f.bytes.length);
      expect(f.sha256).toBe(createHash('sha256').update(f.bytes).digest('hex'));
      expect(f.sha1).toBe(createHash('sha1').update(f.bytes).digest('hex'));
    }
    expect(deploy.files.find((f) => f.path === 'about/index.html')!.bytes.toString()).toContain('Built about/+page.svelte');

    // The stages, in order, each carrying the run's ID; the browser check and the upload count.
    expect(progress.every((p) => p.id === 'run-1')).toBe(true);
    const order = progress.map((p) => p.stage).filter((s, i, all) => s !== all[i - 1]);
    expect(order).toEqual(['prepare', 'build', 'verify', 'upload', 'finalize']);
    expect(progress.some((p) => p.stage === 'verify' && p.total! > 0)).toBe(true);
    expect(progress.filter((p) => p.stage === 'upload').at(-1)).toEqual({ id: 'run-1', stage: 'upload', done: paths.length, total: paths.length });

    // The receipt is the project's own, beside its target; the token is nowhere in the project or what was sent.
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: { ...binding, receipt: r.receipt } });
    expect(holds(dir, TOKEN)).toEqual([]);
    expect(JSON.stringify([r, sent])).not.toContain(TOKEN);
    // Nothing of a local export: no folder listed, nothing left in staging.
    expect(c.snapshot()!.recentExports ?? []).toEqual([]);
    expect(stagingLeft()).toEqual([]);
  });

  it('never carries the target or the token into a duplicate, an editable ZIP file, or a copy of the folder made elsewhere', async () => {
    const { c, dir } = await bound();
    expect((await publish(c, 'p1')).ok).toBe(true);
    // A copy of the credential file put in the project by mistake is private wherever it is, as the app's others are.
    mkdirSync(join(dir, 'src/lib/keys'), { recursive: true });
    writeFileSync(join(dir, 'static/hosting-credentials.json'), JSON.stringify({ netlify: { token: TOKEN } }));
    writeFileSync(join(dir, 'src/lib/keys/hosting-credentials (1).json'), JSON.stringify({ netlify: { token: TOKEN } }));
    const dup = await c.duplicate({ name: 'Bookshop copy', parentDir: temp('dupes'), opening: c.snapshot()!.workspaceKey });
    if (!dup.ok) throw new Error(dup.message);
    expect(existsSync(join(dup.dir, DEPLOY_STATE_FILE))).toBe(false);
    expect(holds(dup.dir, TOKEN)).toEqual([]);

    const zip = join(temp('zip'), 'bookshop.zip');
    expect(await c.exportSourceTo(zip, 'zip')).toMatchObject({ ok: true });
    const found = await readProjectZip(zip);
    if (found.kind !== 'project') throw new Error('not a project ZIP');
    expect(found.entries.some((e) => /deploy\.json|credential/i.test(e.path))).toBe(false);
    const unpacked = await unpackProject(zip, found, temp('unzipped'), 'bookshop');
    expect(existsSync(join(unpacked, DEPLOY_STATE_FILE))).toBe(false);
    expect(holds(unpacked, TOKEN)).toEqual([]);

    // A copy of the folder made outside the app carries the file, but publishes nowhere until a site is chosen for it.
    const copy = join(temp('finder'), 'Bookshop copy');
    cpSync(dir, copy, { recursive: true });
    rmSync(join(copy, '.siteorigin', 'lock.json'), { force: true });
    await c.close();
    const other = await open(copy);
    expect(existsSync(join(copy, DEPLOY_STATE_FILE))).toBe(true);
    expect(await other.c.hostingBinding()).toEqual({ ok: true, binding: null });
    expect(await publish(other.c, 'p2')).toMatchObject({ ok: false, code: 'not-bound' });
    expect(other.host.deploys).toEqual([]);
  });

  it('refuses a Node.js server, and a project with no target, no token or no adapter, before anything is built', async () => {
    const node = await bound({ node: true });
    expect(await publish(node.c, 'p')).toEqual({ ok: false, code: 'unsupported-target', message: expect.stringContaining('Node.js server'), warnings: [] });
    expect(env.builds).toBe(0);
    await node.c.close();

    const { c } = await site();
    expect(await publish(c, 'p')).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await c.hostingSetBinding({ provider: 'netlify', accountId: 'team_books', siteId: 'site-1', siteName: 'bookshop' })).toMatchObject({ ok: true });
    // The token is the user's, for every project: forgotten, none publishes.
    expect(await c.hostingDisconnect('netlify')).toMatchObject({ ok: true });
    expect(await publish(c, 'p')).toMatchObject({ ok: false, code: 'not-connected' });
    c.hostingProviders = {};
    expect(await publish(c, 'p')).toMatchObject({ ok: false, code: 'unavailable' });
    expect(env.builds).toBe(0);
  });

  it('refuses a website holding the token in one of its files, uploading nothing', async () => {
    const { c, dir, host, binding } = await bound();
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/deploy-notes.txt'), `netlify token ${TOKEN}\n`);
    const r = await publish(c, 'p');
    expect(r).toMatchObject({ ok: false, code: 'secret', message: 'deploy-notes.txt holds one of your secrets. Take it out, then publish again.' });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(host.deploys).toEqual([]);
    expect(await c.hostingBinding()).toEqual({ ok: true, binding });
  });

  it('says a refusal at the host without the token, and records nothing', async () => {
    const { c, host, binding, progress } = await bound();
    host.duringUpload = async () => {
      throw new HostingError('not-found', `The site site-1 is gone (token ${TOKEN}).`);
    };
    const r = await publish(c, 'p');
    expect(r).toMatchObject({ ok: false, code: 'not-found', message: expect.stringContaining('The site site-1 is gone') });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(await c.hostingBinding()).toEqual({ ok: true, binding });
    expect(progress.map((p) => p.stage)).not.toContain('finalize');
    expect(stagingLeft()).toEqual([]);
  });

  it('is called off before the upload: nothing is sent, nothing recorded, and a second publish meanwhile is refused', async () => {
    const { c, host, binding } = await bound();
    let reached!: () => void;
    const building = new Promise<void>((r) => (reached = r));
    env.duringBuild = async (signal) => {
      reached();
      await new Promise<void>((r) => (signal?.aborted ? r() : signal?.addEventListener('abort', () => r(), { once: true })));
    };
    const run = publish(c, 'p1');
    await building;
    expect(await publish(c, 'p2')).toMatchObject({ ok: false, code: 'busy' });
    expect(await c.hostingDisconnect('netlify')).toMatchObject({ ok: false, code: 'busy' });
    expect(c.hostingCancel('other')).toBe('not-found');
    expect(c.hostingCancel('p1')).toBe('requested');
    expect(await run).toEqual({ ok: false, code: 'cancelled', message: 'Publishing was canceled before the new version went live. The site at the host is unchanged.', warnings: [] });
    expect(host.deploys).toEqual([]);
    expect(await c.hostingBinding()).toEqual({ ok: true, binding });
    expect(c.hostingCancel('p1')).toBe('not-found');
    expect(stagingLeft()).toEqual([]);
  });

  it('is called off during the upload: cancelled when the adapter knows nothing went live, unknown when it cannot tell', async () => {
    const { c, host, binding } = await bound();
    host.duringUpload = async () => {
      expect(c.hostingCancel('p1')).toBe('requested');
    };
    expect(await publish(c, 'p1')).toMatchObject({ ok: false, code: 'cancelled' });
    host.duringUpload = async (request) => {
      c.hostingCancel('p2');
      expect(request.signal.aborted).toBe(true);
      throw new Error('socket hang up');
    };
    expect(await publish(c, 'p2')).toMatchObject({ ok: false, code: 'outcome-unknown', message: expect.stringContaining('may or may not have the new version') });
    expect(host.deploys).toEqual([]);
    expect(await c.hostingBinding()).toEqual({ ok: true, binding });
  });

  it('records a deployment the provider confirmed after the author asked to call it off', async () => {
    const { c, host, progress } = await bound();
    const adapter = host.adapter;
    c.hostingProviders = {
      netlify: {
        ...adapter,
        async deployFiles(token, request) {
          c.hostingCancel('p1');
          // A provider that already took it says so whatever the signal says.
          return adapter.deployFiles(token, { ...request, signal: new AbortController().signal });
        }
      }
    };
    const r = await publish(c, 'p1');
    expect(r).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1' } });
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: { deployId: 'dpl_1' } } });
    // Called off, it says nothing more of the upload; confirmed, it says it is being recorded.
    expect(progress.filter((p) => p.stage === 'upload').map((p) => p.done)).toEqual([0]);
    expect(progress.at(-1)).toEqual({ id: 'p1', stage: 'finalize' });
  });

  it('publishes only to the target the author confirmed, and refuses a request it cannot read', async () => {
    const { c, host, binding } = await bound();
    for (const request of [null, {}, { bindingId: 'site-1' }, { bindingId: binding.id, id: '' }, { bindingId: binding.id, id: 'x'.repeat(65) }, { bindingId: binding.id, id: 7 }, { bindingId: binding.id, published: 'home' }])
      expect(await c.hostingPublish(request), JSON.stringify(request)).toMatchObject({ ok: false, code: 'invalid' });
    // Confirmed for the site chosen before: the project now publishes elsewhere, so nothing is built or sent.
    const other = await c.hostingSetBinding({ provider: 'netlify', accountId: 'team_books', siteId: 'site-9', siteName: 'other' });
    expect(other.ok).toBe(true);
    expect(await c.hostingPublish({ bindingId: binding.id, id: 'p1' })).toMatchObject({ ok: false, code: 'not-bound', message: expect.stringContaining('has changed') });
    expect(env.builds).toBe(0);
    expect(host.deploys).toEqual([]);
  });

  it('uploads nothing when the target changes while the website is built, and keeps no receipt on a target replaced during the upload', async () => {
    const { c, dir, host, binding } = await bound();
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir };
    // While it builds, the target can be changed only by hand: the app refuses, and the publish sees the file changed.
    env.duringBuild = async () => {
      expect(await c.hostingSetBinding({ provider: 'netlify', accountId: 'team_books', siteId: 'site-9', siteName: 'other' })).toMatchObject({ ok: false, code: 'busy' });
      expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: false, code: 'busy' });
      // The same binding ID, with another site: not the target the publish was started for.
      await writeDeployBinding(dir, owner, { ...binding, siteId: 'site-9' });
    };
    expect(await c.hostingPublish({ bindingId: binding.id, id: 'p1' })).toMatchObject({ ok: false, code: 'not-bound', message: expect.stringContaining('nothing was uploaded') });
    expect(host.deploys).toEqual([]);

    env.duringBuild = null;
    await writeDeployBinding(dir, owner, binding);
    const replaced = { ...binding, id: `hb_${'1'.repeat(24)}`, siteId: 'site-9' };
    host.duringUpload = async () => writeDeployBinding(dir, owner, replaced);
    const r = await c.hostingPublish({ bindingId: binding.id, id: 'p2' });
    expect(r).toMatchObject({ ok: true, receiptSaved: false, receipt: { deployId: 'dpl_1' } });
    expect((r as { warnings: string[] }).warnings).toContain('The host has the new version, but the project could not record it. It shows the last publish it recorded until the next one.');
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: replaced });
  });

  it('refuses the token in a binary file, a UTF-16 file and a precompressed one', async () => {
    for (const [name, bytes] of [
      ['static/logo.bin', Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(TOKEN), Buffer.from([0, 0])])],
      ['static/notes-utf16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`token ${TOKEN}`, 'utf16le')])],
      ['static/app.js.gz', gzipSync(Buffer.from(`const t = "${TOKEN}";`))],
      ['static/app.js.br', brotliCompressSync(Buffer.from(`const t = "${TOKEN}";`))]
    ] as const) {
      const { c, dir, host } = await bound();
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), bytes);
      const r = await publish(c, 'p');
      expect(r, name).toMatchObject({ ok: false, code: 'secret', message: `${name.slice('static/'.length)} holds one of your secrets. Take it out, then publish again.` });
      expect(host.deploys).toEqual([]);
      await c.close();
    }
  });

  it('keeps where a confirmed deployment is served without the query or fragment its address came with', async () => {
    const { c, host } = await bound();
    const adapter = host.adapter;
    c.hostingProviders = { netlify: { ...adapter, deployFiles: async (token, request) => ({ ...(await adapter.deployFiles(token, request)), url: 'https://bookshop.netlify.app/?sig=preview-7a1#top' }) } };
    expect(await publish(c, 'p')).toMatchObject({ ok: true, receipt: { url: 'https://bookshop.netlify.app/' } });
  });

  it('says which pages the browser check could not open before the website went live', async () => {
    const { c } = await bound();
    c.pageCheck = async (url) => (url.includes('/about/') ? { status: 'unchecked', detail: 'It did not start in time.' } : { status: 'working' });
    const r = await publish(c, 'p');
    expect(r).toMatchObject({ ok: true, browserCheck: { unchecked: [expect.objectContaining({ route: '/about/', detail: 'it did not start in time' })] } });
  });
});

describe('publishing to Cloudflare Pages through the controller (#2494)', () => {
  const CF_TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
  const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';

  it('is available in a new controller, without a request to Cloudflare', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: unknown) => {
      requests.push(String(input));
      throw new Error('No network in tests.');
    });
    try {
      const c = new Controller(() => null);
      controllers.push(c);
      expect(c.hostingProviders.cloudflare?.id).toBe('cloudflare');
      expect(await c.hostingStatus()).toMatchObject({ ok: true, connections: expect.arrayContaining([{ provider: 'cloudflare', available: true, connected: false }]) });
      expect(requests).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('connects, makes and chooses a project, and publishes the built website live at the project’s address', async () => {
    const cf = fakeCloudflare({ token: CF_TOKEN });
    cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
    // The adapter the app registers, its every request answered by the fake: none can reach the network.
    vi.stubGlobal('fetch', cf.fetch);
    const { c, dir, progress, sent } = await site();
    const fresh = new Controller(() => null);
    controllers.push(fresh);
    c.hostingProviders = { cloudflare: fresh.hostingProviders.cloudflare! };
    try {
      expect(await c.hostingConnect('cloudflare', CF_TOKEN)).toEqual({ ok: true, connection: { provider: 'cloudflare', available: true, connected: true }, accounts: [{ id: ACCOUNT, name: 'Bookshop Ltd' }] });
      const made = await c.hostingCreateSite('cloudflare', ACCOUNT, 'Bookshop');
      expect(made).toEqual({ ok: true, site: { id: 'bookshop', name: 'bookshop', accountId: ACCOUNT, url: 'https://bookshop-7qx.pages.dev/' } });
      expect(await c.hostingListSites('cloudflare')).toEqual({ ok: true, accounts: [{ id: ACCOUNT, name: 'Bookshop Ltd' }], sites: [{ id: 'bookshop', name: 'bookshop', accountId: ACCOUNT, url: 'https://bookshop-7qx.pages.dev/' }] });
      const set = await c.hostingSetBinding({ provider: 'cloudflare', accountId: ACCOUNT, siteId: 'bookshop', siteName: 'bookshop' });
      if (!set.ok || !set.binding) throw new Error('not bound');

      const r = await publish(c, 'cf-1');
      if (!r.ok) throw new Error(r.message);
      expect(r.receipt).toMatchObject({ url: 'https://bookshop-7qx.pages.dev/', deployId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      expect(await c.hostingBinding()).toEqual({ ok: true, binding: { ...set.binding, receipt: r.receipt } });
      const [deployed] = cf.deployments;
      expect(Object.keys(deployed.manifest)).toEqual(expect.arrayContaining(['/index.html', '/about/index.html', '/404.html', '/robots.txt', '/sitemap.xml']));
      expect(Object.keys(deployed.manifest).some((p) => p === '/_headers' || p === '/_redirects')).toBe(false);
      expect(deployed.parts._headers).toContain('Cache-Control');
      const uploads = progress.filter((p) => p.stage === 'upload');
      expect(uploads.at(-1)).toMatchObject({ done: uploads.at(-1)!.total });
      // The token went only in the Authorization header to Cloudflare's API, and is nowhere in the project or what the editor was sent.
      expect(cf.requests.every((q) => !q.path.includes(CF_TOKEN) && !JSON.stringify(q.json ?? null).includes(CF_TOKEN))).toBe(true);
      expect(holds(dir, CF_TOKEN)).toEqual([]);
      expect(JSON.stringify([r, sent])).not.toContain(CF_TOKEN);
      // Nor any upload token, nor in the deployment's own parts.
      for (const jwt of cf.jwts) expect(JSON.stringify([r, sent, await c.hostingBinding()])).not.toContain(jwt);
      expect(JSON.stringify(cf.deployments)).not.toContain(CF_TOKEN);
      // Counted as the files go, not only at the end.
      expect(uploads.some((p) => p.done! > 0 && p.done! < p.total!)).toBe(true);
      expect(stagingLeft()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('searching a file of the website for secrets', () => {
  it('reads HTML’s character references, and leaves a file without any secret alone', () => {
    const secret = 'pa&ss<word>1234';
    expect(secretInFile('index.html', Buffer.from('<p>pa&amp;ss&lt;word&gt;1234</p>'), [secret])).toBe('index.html holds one of your secrets. Take it out, then publish again.');
    expect(secretInFile('index.html', Buffer.from('<p>nothing here</p>'), [secret])).toBeNull();
    // A file that only looks compressed is searched as it is.
    expect(secretInFile('broken.js.gz', Buffer.from(`not gzip ${secret}`), [secret])).toMatch(/holds one of your secrets/);
    expect(secretInFile('broken.js.gz', Buffer.from('not gzip'), [secret])).toBeNull();
    // One too large to unpack and search is not published, whatever it holds.
    const huge = gzipSync(Buffer.alloc(65 * 1024 * 1024));
    expect(secretInFile('data.bin.gz', huge, [secret])).toMatch(/too much to search for your secrets/);
    expect(secretInFile(`files/${secret}.txt`, Buffer.from('x'), [secret])).toMatch(/named with one of your secrets/);
  });
});
