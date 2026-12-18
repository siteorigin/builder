/**
 * Publishing a static website straight to a hosting provider through the controller (#2492), with a fake provider
 * adapter in place of Vercel, Netlify and Cloudflare: the token is checked before it is kept and never leaves the
 * user's credential file; a site is listed, made and chosen; the website is built and checked as the website export
 * builds it, each file handed to the provider with its digests, the stages said in order, and the provider's receipt
 * kept in the project's own `.siteorigin`. A Node.js server, a website holding a secret, a refusal at the host and a
 * publish called off before or during its upload each end with nothing recorded, and no live network is used.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOSTING_CANCELLED,
  HOSTING_CHANGED_SINCE_CHECKS,
  HOSTING_OUTCOME_UNKNOWN,
  CLOUDFLARE_CONNECTED_APPS_URL,
  NETLIFY_AUTHORIZED_APPS_URL,
  type HostingLiveDeployment
} from '@shared/hosting';
import { SCHEMA_VERSION, type HandoverPublication, type ProjectState } from '@shared/types';
import { newId } from '@shared/ids';
import { BASELINE_SECURITY_HEADERS, generateHostRedirects } from '@generator/host-redirects';
import { websiteForms } from '@pipeline/website-forms';
import { publishedState } from '@engine/published-state';
import { installComponent, makeInstance } from '@engine/install';
import { UNBUNDLED_PACKAGE } from '../../src/runtime/build-diagnostics';
import { unbundledMessage } from '../../src/runtime/bundle-packages';
import {
  CLOUDFLARE_CAPABILITIES,
  FAKE_HOST_TOKEN,
  fakeHost,
  fakeLiveSite,
  fixtureServerBuilder,
  STATIC_ONLY_CAPABILITIES
} from './fixtures/fake-hosting';
import type { EditOperation } from '@shared/ops';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({
  userData: '',
  /** Holds a build until the test lets it go; a build called off meanwhile ends as the real one does. */
  duringBuild: null as null | ((signal?: AbortSignal) => Promise<void>),
  builds: 0,
  /** What each build was asked for, in order. */
  asked: [] as unknown[],
  /** The copy the last build was made from, while it is built. */
  buildDir: '',
  /** Each page's server node and client script, as SvelteKit builds them (#5516). */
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

// The website build without SvelteKit, as in export-cancel.test.ts: each page module becomes the HTML file a static
// host serves at its address, and static/ is copied as it is. A build called off ends at once.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  dependenciesReady: async () => true,
  buildProject: async (dir: string, signal?: AbortSignal, options?: unknown) => {
    env.builds++;
    env.asked.push(options);
    env.buildDir = dir;
    await env.duringBuild?.(signal);
    if (signal?.aborted) return { ok: false, cancelled: true, error: 'The build was called off.', logs: [], exited: true };
    const out = join(dir, 'build');
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), out, { recursive: true });
    // Each page from its own source, and the site's code from the rest of src/: an edit changes the files it reaches.
    const digest = (paths: string[]) =>
      paths
        .reduce((h, f) => h.update(`${f}\0`).update(readFileSync(join(dir, 'src', f))), createHash('sha256'))
        .digest('hex')
        .slice(0, 16);
    const sources = filesIn(join(dir, 'src'));
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.svelte'))) {
      const html = dirname(f).endsWith('.html') ? join(out, dirname(f)) : join(out, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      writeFileSync(
        html,
        `<!doctype html><html><head><meta charset="utf-8"></head><body><main id="main"><p>Built ${f}</p><!-- ${digest([`routes/${f}`])} --></main></body></html>`
      );
    }
    mkdirSync(join(out, '_app'), { recursive: true });
    writeFileSync(join(out, '_app/app.js'), `// ${digest(sources.filter((f) => !f.endsWith('+page.svelte')))}\n`);
    if (env.nodes)
      filesIn(join(dir, 'src/routes'))
        .filter((f) => f.endsWith('+page.svelte'))
        .forEach((f, i) => {
          const route = dirname(f) === '.' ? '' : `${dirname(f)}/`;
          const script = `_app/immutable/nodes/${i + 2}.abc.js`;
          mkdirSync(join(out, '_app/immutable/nodes'), { recursive: true });
          writeFileSync(join(out, script), `export const words = ${JSON.stringify(`Built ${f}`)};`);
          mkdirSync(join(dir, '.svelte-kit/output/server/nodes'), { recursive: true });
          writeFileSync(
            join(dir, '.svelte-kit/output/server/nodes', `${i + 2}.js`),
            `export const component = async () => (await import('../entries/pages/${route}_page.svelte.js')).default;\nexport const imports = [${JSON.stringify(script)}];\n`
          );
        });
    return { ok: true, logs: [], exited: true };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/stage')>()),
  KeptTools: class {
    take = async () => ({ keep: async () => undefined });
  }
}));

const { Controller } = await import('../../src/main/controller');
const { setKey, updateSettings } = await import('../../src/main/settings');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { HostingError, HostingPermissionRequired, HostingUnreachable, UnconfirmedAddressError } =
  await import('../../src/main/hosting/provider');
const { cloudflareGrantPolicy, CLOUDFLARE_OAUTH_SCOPES } = await import('../../src/main/hosting/cloudflare-oauth');
const { HOSTING_CREDENTIALS_FILE, HostingRenewalRefused } = await import('../../src/main/hosting/credentials');
const { DEPLOY_STATE_FILE } = await import('../../src/main/hosting/binding');
const { readProjectZip, unpackProject } = await import('../../src/main/unzip');
const { readDeployBinding, writeDeployBinding } = await import('../../src/main/hosting/binding');
const { deployBuilt, deployDigest, PREVIEW_CHANGED, secretInFile } = await import('../../src/main/hosting/publish');
const { applyOperations } = await import('@pipeline/apply');
const { hostRulesStop } = await import('../../src/main/export');
const { changedParts, websitePrint } = await import('../../src/main/later-edits');
const { printDigest } = await import('../../src/main/editorial/deploy');
type EditorialDeployGuard = import('../../src/main/editorial/deploy').EditorialDeployGuard;
type JudgedBaseline = import('../../src/main/editorial/deploy').JudgedBaseline;
type PublishedAttest = import('../../src/main/editorial/keys').PublishedAttest;
/** What a Cloudflare sign-in allows in these tests: publishing either way (#2637). */
const CF_SCOPES = ['account-settings.read', 'offline_access', 'page.write', 'workers-scripts.write'];
const { fakeCloudflare } = await import('./fake-cloudflare');
const { hashSitePassword } = await import('@shared/site-visibility');
const { isPagesRouteGate, isWorkerGate } = await import('../../src/main/password-gate-worker');
const { builtinFormRuntimeJs, isPagesFormWorker, pagesFormRoutesJson } = await import('@generator/builtin-forms');
const { withBuiltin } = await import('./helpers/builtin-form');
type HostingProgress = import('@shared/hosting').HostingProgress;
type HostingPublishMode = import('@shared/hosting').HostingPublishMode;
type StagedServerBuild = import('../../src/main/hosting/provider').StagedServerBuild;

const TOKEN = FAKE_HOST_TOKEN;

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
  env.nodes = false;
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/**
 * Each kind of project these tests make is created once, by ProjectSession.create, and copied for every test that
 * asks for it: a copy is the project as created, under a project ID of its own, so no two tests' projects are taken
 * for copies of one another.
 */
const templates = new Map<string, Promise<string>>();
afterAll(async () => {
  for (const t of templates.values()) rmSync(await t, { recursive: true, force: true });
});
async function created(key: string, make: () => ProjectState | Promise<ProjectState>): Promise<string> {
  let template = templates.get(key);
  if (!template) {
    template = (async () => {
      const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-hosting-publish-template-')));
      await (await ProjectSession.create(d, await make())).close();
      return d;
    })();
    templates.set(key, template);
  }
  const dir = temp('project');
  cpSync(await template, dir, { recursive: true });
  const manifest = join(dir, 'siteorigin.project.json');
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), projectId: newId('p', 12) }, null, 2) + '\n');
  return dir;
}

const stagingLeft = () =>
  existsSync(join(env.userData, 'build-staging'))
    ? readdirSync(join(env.userData, 'build-staging')).filter((n) => n.startsWith('export-'))
    : [];

/** Every file under `dir` holding `needle`. */
const holds = (dir: string, needle: string) => filesIn(dir).filter((f) => readFileSync(join(dir, f)).includes(needle));

/**
 * A business site, open in a controller with the fake host; the hosting events it sends are kept. `base` publishes it
 * under a sub-path, `redirect` keeps an old address working (/old/ to /contact/), and `form` puts a contact form on
 * Contact, posting to an endpoint.
 */
type SiteOptions = {
  node?: boolean;
  base?: string;
  redirect?: boolean;
  form?: boolean;
  password?: string;
  builtinForm?: boolean;
  /** The About page asks for this password, the site staying Public (#5515). */
  pagePassword?: string;
};
async function site(opts: SiteOptions = {}) {
  return open(await created(`site ${JSON.stringify(opts)}`, () => siteState(opts)));
}
async function siteState(opts: SiteOptions) {
  let state = createStarterState('business', 'Bookshop', false);
  state.site.baseUrl = `https://books.example${opts.base ?? ''}`;
  if (opts.node) state.site.deployTarget = 'node';
  if (opts.redirect) state = applyOperations(state, [{ type: 'redirect.add', from: '/old/', to: '/contact/' }]).state;
  if (opts.password)
    state = applyOperations(state, [
      { type: 'site.update', visibility: 'password', password: await hashSitePassword(opts.password) }
    ]).state;
  if (opts.pagePassword) {
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!;
    state = applyOperations(state, [
      { type: 'site.update', password: await hashSitePassword(opts.pagePassword) },
      { type: 'page.update', pageId: about.id, passwordProtected: true }
    ]).state;
  }
  if (opts.form) {
    const contact = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    const node = makeInstance(state.components[installComponent(state, 'contact.form')], {
      provider: 'endpoint',
      endpoint: 'https://forms.example.com/f/one'
    });
    contact.nodes[node.id] = node;
    contact.rootIds.push(node.id);
  }
  // A contact form that sends with the site's built-in form handler (#5503), as studio-themes will write it.
  if (opts.builtinForm) {
    const contact = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    const id = installComponent(state, 'contact.form');
    state.components[id] = { ...withBuiltin(state.components[id]), id };
    const node = makeInstance(state.components[id], { provider: 'builtin', formName: 'contact' });
    contact.nodes[node.id] = node;
    contact.rootIds.push(node.id);
  }
  return state;
}

/** The business site of site(), made and closed: its folder, to open with a host or live site of a test's own. */
function siteDir() {
  return created(`site ${JSON.stringify({})}`, () => siteState({}));
}

async function open(dir: string, host = fakeHost(), builder = fixtureServerBuilder(), live = fakeLiveSite()) {
  const c = new Controller(() => null);
  const progress: HostingProgress[] = [];
  const sent: unknown[] = [];
  c.send = (channel: string, payload?: unknown) => {
    sent.push([channel, payload]);
    if (channel === 'hosting:progress') progress.push(payload as HostingProgress);
  };
  partOf(c, 'runtime').startRuntime = async () => undefined;
  c.hostingProviders = { netlify: host.adapter };
  c.hostingServerBuilder = builder;
  // The full site live at the host is the fake's, answered at once: no request leaves the machine.
  c.hostingSmoke = { fetch: live.fetch, budgetMs: 0, backoffMs: [0] };
  c.pageCheck = async () => ({ status: 'working' });
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return { c, dir, host, builder, live, progress, sent };
}

/** Publish to the target the project has now, as the editor confirms it (a made-up binding when it has none), the way it was chosen for. */
async function publish(c: InstanceType<typeof Controller>, id: string, mode?: HostingPublishMode, force?: boolean) {
  const now = await c.hostingBinding();
  const binding = now.ok ? now.binding : null;
  return c.hostingPublish({
    bindingId: binding?.id || `hb_${'0'.repeat(24)}`,
    mode: mode ?? binding?.mode ?? 'static',
    id,
    ...(force === undefined ? {} : { force })
  });
}

/** A Netlify site at the fake host, chosen for a static site unless `mode` says a full one. */
const netlifySite = (siteId: string, siteName: string, mode: HostingPublishMode = 'static') => ({
  provider: 'netlify' as const,
  accountId: 'team_books',
  kind: 'site' as const,
  siteId,
  siteName,
  mode
});

/** Connected to the fake host, with a site made and chosen as the project's target: a full site's for a server site. */
async function bound(
  opts: { node?: boolean; mode?: HostingPublishMode; base?: string; redirect?: boolean; form?: boolean; password?: string } = {}
) {
  const at = await site(opts);
  expect(await at.c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
  const made = await at.c.hostingCreateSite('netlify', 'team_books', 'bookshop');
  if (!made.ok) throw new Error(made.message);
  const set = await at.c.hostingSetBinding(netlifySite(made.site.id, made.site.name, opts.mode ?? (opts.node ? 'full' : 'static')));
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
        { provider: 'cloudflare', available: false, connected: false, accounts: [], capabilities: { targets: {} } },
        {
          provider: 'netlify',
          available: true,
          connected: false,
          accounts: [],
          capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: true } } }
        },
        { provider: 'vercel', available: false, connected: false, accounts: [], capabilities: { targets: {} } },
        // The author's own web server needs no account: each folder is signed in to with its own password (#2659). With
        // the app able to build a full site, it takes one in a Node.js app (#3339), whose variables it reads and sets (#3342).
        {
          provider: 'web-server',
          available: true,
          connected: true,
          accounts: [],
          capabilities: {
            targets: { folder: { modes: ['static'], env: false, domains: false }, app: { modes: ['full'], env: true, domains: false } }
          }
        }
      ]
    });
    // A provider the app has no adapter for yet, a token that is no token, a provider that is none.
    expect(await c.hostingConnect('vercel', TOKEN)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(await c.hostingConnect('netlify', 'short')).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingConnect('heroku', TOKEN)).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingListSites('netlify')).toMatchObject({ ok: false, code: 'not-connected' });

    const connected = await c.hostingConnect('netlify', ` ${TOKEN} `);
    const netlifyCaps = { targets: { site: { modes: ['static', 'full'], env: true, domains: true } } };
    expect(connected).toEqual({
      ok: true,
      connection: {
        provider: 'netlify',
        available: true,
        connected: true,
        accounts: [{ id: expect.stringMatching(/^hc_[0-9a-f]{24}$/), name: 'Bookshop team', method: 'token' }],
        capabilities: netlifyCaps
      },
      connectionId: expect.stringMatching(/^hc_[0-9a-f]{24}$/),
      accounts: [{ id: 'team_books', name: 'Bookshop team' }]
    });
    // Kept as a connection for the account the host names.
    const [connection] = await c.hostingCredentials.list();
    expect(await c.hostingCredentials.list()).toEqual([
      { id: expect.stringMatching(/^hc_[0-9a-f]{24}$/), provider: 'netlify', accountName: 'Bookshop team', method: 'token' }
    ]);
    expect(host.verified).toEqual([TOKEN]);
    // A token the provider refuses is said without itself, and the one kept stays.
    const wrong = `${TOKEN}-wrong`;
    const refused = await c.hostingConnect('netlify', wrong);
    expect(refused).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(JSON.stringify(refused)).not.toContain(wrong);
    expect(await c.hostingCredentials.list()).toEqual([connection]);
    expect(await c.hostingCredentials.access(connection!.id)).toMatchObject({ ok: true, token: TOKEN });

    const made = await c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    expect(made).toEqual({
      ok: true,
      connectionId: connection!.id,
      site: { id: 'site-1', name: 'bookshop', accountId: 'team_books', kind: 'site', url: 'https://bookshop.netlify.app/' }
    });
    // A kind of target the provider has none of.
    expect(await c.hostingCreateSite('netlify', 'team_books', 'bookshop-worker', 'worker')).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingCreateSite('netlify', 'team_books', 'two\nlines')).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingCreateSite('netlify', 'team_books', 42)).toMatchObject({ ok: false, code: 'invalid' });
    // No name, or only spaces: the host names the site itself.
    expect(await c.hostingCreateSite('netlify', 'team_books', undefined)).toMatchObject({
      ok: true,
      site: { id: 'site-2', name: 'quiet-river-2' }
    });
    expect(await c.hostingCreateSite('netlify', 'team_books', '  ')).toMatchObject({
      ok: true,
      site: { id: 'site-3', name: 'quiet-river-3' }
    });
    const listed = await c.hostingListSites('netlify');
    expect(listed).toMatchObject({
      ok: true,
      connectionId: connection!.id,
      accounts: [{ id: 'team_books' }, { id: 'team_empty' }],
      sites: [{ id: 'site-1', name: 'bookshop' }, { id: 'site-2' }, { id: 'site-3' }]
    });

    // The token is in the user's own file alone: never the project, never what the window was sent.
    expect(holds(dir, TOKEN)).toEqual([]);
    expect(holds(env.userData, TOKEN)).toEqual([HOSTING_CREDENTIALS_FILE]);
    expect(JSON.stringify(sent)).not.toContain(TOKEN);

    expect(await c.hostingDisconnect('netlify')).toEqual({
      ok: true,
      connection: { provider: 'netlify', available: true, connected: false, accounts: [], capabilities: netlifyCaps },
      connectionId: expect.stringMatching(/^hc_[0-9a-f]{24}$/),
      accounts: []
    });
    expect(await c.hostingCredentials.list()).toEqual([]);
    expect(holds(env.userData, TOKEN)).toEqual([]);
  });

  it('keeps a site chosen again, with its receipt, and starts afresh on another site', async () => {
    const { c, dir, binding } = await bound();
    expect(binding).toMatchObject({
      id: expect.stringMatching(/^hb_[0-9a-f]{24}$/),
      provider: 'netlify',
      accountId: 'team_books',
      kind: 'site',
      siteId: 'site-1',
      siteName: 'bookshop',
      mode: 'static',
      receipt: null
    });
    expect(await c.hostingBinding()).toEqual({ ok: true, binding });
    const kept = JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8'));
    expect(kept).toMatchObject({ owner: { projectId: c.snapshot()!.state.manifest.projectId }, bindings: { static: binding } });
    // Asked for a way of publishing, the target of that way alone: a static site's is no full site's.
    expect(await c.hostingBinding('static')).toEqual({ ok: true, binding });
    expect(await c.hostingBinding('full')).toEqual({ ok: true, binding: null });
    expect(await c.hostingBinding('server')).toMatchObject({ ok: false, code: 'invalid' });
    const published = await publish(c, 'p1');
    if (!published.ok) throw new Error(published.message);
    // Renamed at the host: the same binding, its receipt kept.
    const renamed = await c.hostingSetBinding(netlifySite('site-1', 'bookshop-2026'));
    expect(renamed).toEqual({ ok: true, binding: { ...binding, siteName: 'bookshop-2026', receipt: published.receipt } });
    // Another site: a new binding, nothing known of it.
    expect(await c.hostingCreateSite('netlify', 'team_books', 'other')).toMatchObject({ ok: true, site: { id: 'site-2' } });
    const other = await c.hostingSetBinding(netlifySite('site-2', 'other'));
    expect(other).toMatchObject({ ok: true, binding: { siteId: 'site-2', receipt: null, replaces: null } });
    expect((other as { binding: { id: string } }).binding.id).not.toBe(binding.id);
    // A token is never a site's name or ID.
    expect(await c.hostingSetBinding(netlifySite(TOKEN, 'x'))).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingSetBinding(null)).toEqual({ ok: true, binding: null });
    expect(existsSync(join(dir, DEPLOY_STATE_FILE))).toBe(false);
  });

  it('has Vercel’s own adapter, available to connect to', async () => {
    const c = new Controller(() => null);
    expect(c.hostingProviders.vercel?.id).toBe('vercel');
    // The app builds a full site with the host's own adapter (#2524): Vercel takes it and its variables (#2527).
    expect(await c.hostingStatus()).toMatchObject({
      ok: true,
      connections: expect.arrayContaining([
        {
          provider: 'vercel',
          available: true,
          connected: false,
          accounts: [],
          capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: true, previews: true } } }
        }
      ])
    });
    // No builder for a full site: static only, and no variables.
    c.hostingServerBuilder = null;
    expect(await c.hostingStatus()).toMatchObject({
      ok: true,
      connections: expect.arrayContaining([
        {
          provider: 'vercel',
          available: true,
          connected: false,
          accounts: [],
          capabilities: { targets: { site: { modes: ['static'], env: false, domains: true, previews: true } } }
        }
      ])
    });
    c.hostingServerBuilder = fixtureServerBuilder();
    expect(await c.hostingStatus()).toMatchObject({
      ok: true,
      connections: expect.arrayContaining([
        {
          provider: 'vercel',
          available: true,
          connected: false,
          accounts: [],
          capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: true, previews: true } } }
        }
      ])
    });
  });

  it('has Netlify’s own adapter, which takes a full site and its variables when the app can build one', async () => {
    const c = new Controller(() => null);
    const netlify = async () =>
      ((await c.hostingStatus()) as { connections: Array<{ provider: string; capabilities: unknown }> }).connections.find(
        (x) => x.provider === 'netlify'
      )!.capabilities;
    expect(c.hostingProviders.netlify?.id).toBe('netlify');
    // The app builds a full site with the host's own adapter (#2524): Netlify takes it and its variables.
    expect(await netlify()).toEqual({
      targets: { site: { modes: ['static', 'full'], env: true, domains: true, rollback: true, previews: true } }
    });
    // No builder for a full site: static only, and no variables.
    c.hostingServerBuilder = null;
    expect(await netlify()).toEqual({
      targets: { site: { modes: ['static'], env: false, domains: true, rollback: true, previews: true } }
    });
    c.hostingServerBuilder = fixtureServerBuilder();
    expect(await netlify()).toEqual({
      targets: { site: { modes: ['static', 'full'], env: true, domains: true, rollback: true, previews: true } }
    });
  });
});

describe('several accounts at one host (#2653)', () => {
  /** A client's token: the fake host takes it as another account, Client Co's, with a team and sites of its own. */
  const CLIENT = 'nfp_ClientCo0a1b2c3d4e5f6a7b8c9d';
  /**
   * The fake host taking a second account: CLIENT reaches Client Co's team alone, and TOKEN the bookshop's. Each call
   * that sends a token to the host is kept, so a test sees which account each publish went with.
   */
  const twoAccounts = (host: ReturnType<typeof fakeHost>) => {
    const sentWith: Array<{ call: string; token: string; siteId?: string }> = [];
    const a = host.adapter;
    const real = {
      verifyToken: a.verifyToken.bind(a),
      listSites: a.listSites.bind(a),
      createSite: a.createSite.bind(a),
      checkTarget: a.checkTarget!.bind(a),
      deployFiles: a.deployFiles.bind(a),
      liveDeployment: a.liveDeployment!.bind(a)
    };
    // The host's own token for the call, once it is kept which account it came from.
    const as = (call: string, token: string, siteId?: string) => (
      sentWith.push({ call, token, ...(siteId ? { siteId } : {}) }),
      token === CLIENT ? TOKEN : token
    );
    const theirs = (token: string, accountId: string) => (token === CLIENT) === (accountId === 'team_client');
    a.verifyToken = async (token) =>
      token === CLIENT
        ? (as('verify', token), { user: 'Client Co', accounts: [{ id: 'team_client', name: 'Client team' }] })
        : real.verifyToken(as('verify', token));
    a.listSites = async (token) => {
      const listed = await real.listSites(as('list', token));
      return token === CLIENT
        ? { accounts: [{ id: 'team_client', name: 'Client team' }], sites: listed.sites.filter((x) => x.accountId === 'team_client') }
        : { ...listed, sites: listed.sites.filter((x) => x.accountId !== 'team_client') };
    };
    a.createSite = async (token, request) => {
      if (!theirs(token, request.accountId)) throw new HostingError('not-found', 'That account is not this token’s.');
      return real.createSite(as('create', token), request);
    };
    a.checkTarget = async (token, target, signal) => {
      if (!theirs(token, target.accountId)) throw new HostingError('not-found', 'That account is not this token’s.');
      return real.checkTarget(as('check', token, target.siteId), target, signal);
    };
    a.deployFiles = async (token, request) => real.deployFiles(as('deploy', token, request.siteId), request);
    a.liveDeployment = async (token, target, signal) => real.liveDeployment(as('live', token, target.siteId), target, signal);
    return sentWith;
  };

  /** Another project, made and opened in the same controller: the one open now is closed. */
  async function openAnother(c: InstanceType<typeof Controller>, name: string) {
    const dir = await created(`another ${name}`, () => createStarterState('business', name, false));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await vi.waitFor(() => expect(c.snapshot()?.state.site.name).toBe(name));
    return dir;
  }

  it('lists two accounts of one host, publishes two projects each with its own, and disconnects one leaving the other and its project as they were', async () => {
    const { c, dir: bookshopDir, host } = await site();
    const sentWith = twoAccounts(host);

    // Two accounts, each by the name the host gives it: the second connected beside the first, never in its place.
    const own = await c.hostingConnect('netlify', TOKEN);
    const client = await c.hostingConnect('netlify', CLIENT);
    if (!own.ok || !client.ok || !own.connectionId || !client.connectionId) throw new Error('not connected');
    expect(client.connectionId).not.toBe(own.connectionId);
    const status = await c.hostingStatus();
    expect(status.ok && status.connections.find((x) => x.provider === 'netlify')?.accounts).toEqual([
      { id: own.connectionId, name: 'Bookshop team', method: 'token' },
      { id: client.connectionId, name: 'Client Co', method: 'token' }
    ]);

    // Each account's sites are its own, listed and made with the connection named.
    const ownSite = await c.hostingCreateSite('netlify', 'team_books', 'bookshop', undefined, own.connectionId);
    const clientSite = await c.hostingCreateSite('netlify', 'team_client', 'client-site', undefined, client.connectionId);
    if (!ownSite.ok || !clientSite.ok) throw new Error('not made');
    expect([ownSite.connectionId, clientSite.connectionId]).toEqual([own.connectionId, client.connectionId]);
    const ownList = await c.hostingListSites('netlify', own.connectionId);
    const clientList = await c.hostingListSites('netlify', client.connectionId);
    expect(ownList).toMatchObject({ ok: true, connectionId: own.connectionId, sites: [{ name: 'bookshop' }] });
    expect(clientList).toMatchObject({
      ok: true,
      connectionId: client.connectionId,
      accounts: [{ id: 'team_client' }],
      sites: [{ name: 'client-site' }]
    });
    // An ID that is not a connection is refused; one no longer connected names that.
    expect(await c.hostingListSites('netlify', TOKEN)).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingListSites('netlify', 'hc_000000000000000000000000')).toMatchObject({ ok: false, code: 'not-connected' });
    expect(await c.hostingCreateSite('netlify', 'team_books', 'nowhere', undefined, 'hc_000000000000000000000000')).toMatchObject({
      ok: false,
      code: 'not-connected'
    });
    // None named, with two connected: which account is never guessed, and nothing is made or forgotten.
    const made = host.sites.length;
    expect(await c.hostingListSites('netlify')).toMatchObject({
      ok: false,
      code: 'invalid',
      message: 'Choose which Netlify account first.'
    });
    expect(await c.hostingCreateSite('netlify', 'team_client', 'guessed')).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingDisconnect('netlify')).toMatchObject({ ok: false, code: 'invalid' });
    expect(host.sites).toHaveLength(made);
    expect((await c.hostingCredentials.list()).map((x) => x.id)).toEqual([own.connectionId, client.connectionId]);

    // The bookshop publishes with its own account.
    const bookshop = await c.hostingSetBinding({ ...netlifySite(ownSite.site.id, 'bookshop'), connectionId: own.connectionId });
    expect(bookshop).toMatchObject({ ok: true, binding: { connectionId: own.connectionId } });
    expect(await publish(c, 'p1')).toMatchObject({ ok: true });

    // The client's project, in the same app, publishes with the client's.
    const clientDir = await openAnother(c, 'Client Co');
    const theirs = await c.hostingSetBinding({
      provider: 'netlify',
      accountId: 'team_client',
      kind: 'site',
      siteId: clientSite.site.id,
      siteName: 'client-site',
      mode: 'static',
      connectionId: client.connectionId
    });
    expect(theirs).toMatchObject({ ok: true, binding: { connectionId: client.connectionId, siteName: 'client-site' } });
    expect(await publish(c, 'p2')).toMatchObject({ ok: true });
    expect(sentWith.filter((x) => x.call === 'deploy')).toEqual([
      { call: 'deploy', token: TOKEN, siteId: ownSite.site.id },
      { call: 'deploy', token: CLIENT, siteId: clientSite.site.id }
    ]);

    // Disconnecting the bookshop's account leaves the client's, and the client's project publishes as before.
    expect(await c.hostingDisconnect('netlify', own.connectionId)).toMatchObject({
      ok: true,
      connectionId: own.connectionId,
      connection: { connected: true, accounts: [{ id: client.connectionId, name: 'Client Co' }] }
    });
    expect((await c.hostingCredentials.list()).map((x) => x.id)).toEqual([client.connectionId]);
    const kept = await c.hostingBinding();
    expect(kept).toMatchObject({ ok: true, binding: { connectionId: client.connectionId } });
    expect(await publish(c, 'p3')).toMatchObject({ ok: true });
    expect(sentWith.filter((x) => x.call === 'deploy').at(-1)).toEqual({ call: 'deploy', token: CLIENT, siteId: clientSite.site.id });

    // The bookshop keeps its target, naming the connection removed, and asks for an account instead of sending anything.
    expect((await c.trustAndOpen(bookshopDir)).ok).toBe(true);
    await vi.waitFor(() => expect(c.snapshot()?.state.site.name).toBe('Bookshop'));
    expect(await c.hostingBinding()).toMatchObject({
      ok: true,
      binding: { id: (bookshop as { binding: { id: string } }).binding.id, connectionId: own.connectionId, siteName: 'bookshop' }
    });
    const deploys = host.deploys.length;
    const builds = env.builds;
    expect(await publish(c, 'p4')).toMatchObject({
      ok: false,
      code: 'not-connected',
      message: expect.stringMatching(/no longer connected\. Choose a connected account/)
    });
    expect(host.deploys).toHaveLength(deploys);
    expect(env.builds).toBe(builds);
    // Neither project's file holds a token.
    for (const d of [bookshopDir, clientDir]) expect(readFileSync(join(d, DEPLOY_STATE_FILE), 'utf8')).not.toMatch(/nfp_/);
  });

  it('replaces a refused token only for the account it was connected for, and disconnects only the host’s own connection', async () => {
    const { c, host } = await site();
    twoAccounts(host);
    const own = await c.hostingConnect('netlify', TOKEN);
    const client = await c.hostingConnect('netlify', CLIENT);
    if (!own.ok || !client.ok || !own.connectionId || !client.connectionId) throw new Error('not connected');
    // The client's token offered in place of the bookshop's: refused, and both kept as they were.
    expect(await c.hostingConnect('netlify', CLIENT, own.connectionId)).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringContaining('That token is for Client Co, not Bookshop team')
    });
    expect(await c.hostingConnect('netlify', TOKEN, 'not-an-id')).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingConnect('netlify', TOKEN, 'hc_000000000000000000000000')).toMatchObject({ ok: false, code: 'not-connected' });
    // A token another connection holds is never put in place of the one named as well, nor said back.
    const twice = await c.hostingConnect('netlify', CLIENT, client.connectionId);
    expect(twice).toMatchObject({ ok: true, connectionId: client.connectionId });
    expect(
      await c.hostingCredentials
        .connect('netlify', 'Bookshop team', { kind: 'token', token: CLIENT }, { replace: own.connectionId })
        .catch((e: Error) => e.message)
    ).toBe('That token is already connected, as Client Co. Paste a new token for this account.');
    expect(await c.hostingCredentials.access(own.connectionId)).toMatchObject({ ok: true, token: TOKEN });
    expect((await c.hostingCredentials.list()).map((x) => x.id)).toEqual([own.connectionId, client.connectionId]);
    // A browser sign-in is never dropped for a token without being signed out, and revoked, first.
    const signedIn = await c.hostingCredentials.connect('netlify', 'Bookshop team', {
      kind: 'netlify-oauth',
      accessToken: 'nfo_SignedIn0a1b2c3d4e5f6a7b8c9d'
    });
    expect(await c.hostingConnect('netlify', TOKEN, signedIn.id)).toMatchObject({
      ok: false,
      code: 'invalid',
      message: 'Bookshop team was connected by signing in through the browser. Disconnect it, then connect the token.'
    });
    expect(await c.hostingCredentials.access(signedIn.id)).toMatchObject({ ok: true, token: 'nfo_SignedIn0a1b2c3d4e5f6a7b8c9d' });
    await c.hostingCredentials.forget(signedIn.id);
    // Another provider's connection, or an ID that is none, forgets nothing.
    expect(await c.hostingDisconnect('vercel', own.connectionId)).toMatchObject({ ok: true });
    expect(await c.hostingDisconnect('netlify', 'nope')).toMatchObject({ ok: false, code: 'invalid' });
    expect((await c.hostingCredentials.list()).map((x) => x.id)).toEqual([own.connectionId, client.connectionId]);
  });
});

describe('connections and sign-ins (#2629)', () => {
  const OTHER = 'nfp_0Zy9Xw8Vu7Ts6Rq5Po4Nm3Lk2Ji';
  const OAUTH = 'nfo_3Ab5Cd7Ef9Gh1Ij3Kl5Mn7Op9Qr';

  it('tells the editor whether a host is connected and how, never a secret, and signs out here even when the host cannot revoke the sign-in', async () => {
    const { c, host, sent } = await site();
    await c.hostingCredentials.connect('netlify', 'Client Co', { kind: 'netlify-oauth', accessToken: OAUTH });
    const status = await c.hostingStatus();
    expect(status.ok && status.connections.find((x) => x.provider === 'netlify')).toEqual({
      provider: 'netlify',
      available: true,
      connected: true,
      accounts: [{ id: expect.stringMatching(/^hc_[0-9a-f]{24}$/), name: 'Client Co', method: 'oauth' }],
      capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: true } } }
    });
    const revoked: unknown[] = [];
    host.adapter.revoke = async (auth) => {
      revoked.push(auth);
    };
    // A Netlify sign-in is never revoked by the app (#2633): Netlify has no endpoint for it. Forgotten here, and the
    // author is sent to Netlify's authorized applications to end it there.
    const netlify = await c.hostingDisconnect('netlify');
    expect(netlify).toMatchObject({
      ok: true,
      connection: { provider: 'netlify', connected: false, accounts: [] },
      accounts: [],
      warning: expect.stringMatching(/authorized applications in Netlify/),
      revokeUrl: NETLIFY_AUTHORIZED_APPS_URL
    });
    expect(JSON.stringify(netlify)).not.toContain(OAUTH);
    expect(revoked).toEqual([]);
    expect(await c.hostingCredentials.list()).toEqual([]);
    expect(holds(env.userData, OAUTH)).toEqual([]);

    // A host whose sign-in the app revokes (Cloudflare's), refusing to: forgotten here all the same, and said.
    const cfAuth = {
      kind: 'cloudflare-oauth' as const,
      accessToken: 'cfat_3Ab5Cd7Ef9Gh1Ij3Kl5',
      refreshToken: 'cfrt_3Ab5Cd7Ef9Gh1Ij3Kl5',
      expiresAt: Date.now() + 3_600_000,
      grantedScopes: CF_SCOPES
    };
    const cf = {
      id: 'cloudflare',
      capabilities: { targets: {} },
      revoke: async (_auth: unknown, _signal: AbortSignal) => undefined
    } as unknown as NonNullable<typeof c.hostingProviders.cloudflare>;
    c.hostingProviders = { ...c.hostingProviders, cloudflare: cf };
    cf.revoke = async (auth) => {
      revoked.push(auth);
      throw new HostingError('failed', `Cloudflare could not revoke ${cfAuth.refreshToken}.`);
    };
    await c.hostingCredentials.connect('cloudflare', 'Studio', cfAuth);
    const failed = await c.hostingDisconnect('cloudflare');
    expect(failed).toMatchObject({
      ok: true,
      connection: { provider: 'cloudflare', connected: false, accounts: [] },
      accounts: [],
      warning: expect.stringMatching(/could not confirm the sign-in was revoked/)
    });
    expect(failed).toMatchObject({ revokeUrl: CLOUDFLARE_CONNECTED_APPS_URL });
    expect(JSON.stringify(failed)).not.toContain('cfrt_');
    expect(revoked).toEqual([cfAuth]);
    expect(await c.hostingCredentials.list()).toEqual([]);

    // A host that never answers: forgotten, and said, once the wait is over.
    c.hostingRevokeTimeoutMs = 20;
    let aborted = false;
    cf.revoke = (_auth, signal) =>
      new Promise(() => {
        signal.addEventListener('abort', () => (aborted = true));
      });
    await c.hostingCredentials.connect('cloudflare', 'Studio', cfAuth);
    expect(await c.hostingDisconnect('cloudflare')).toMatchObject({
      ok: true,
      connection: { connected: false },
      warning: expect.stringMatching(/could not confirm the sign-in was revoked/),
      revokeUrl: CLOUDFLARE_CONNECTED_APPS_URL
    });
    expect(aborted).toBe(true);
    expect(await c.hostingCredentials.list()).toEqual([]);

    // Cloudflare revoking it: the access has ended, but the app may still be listed there (#4427).
    cf.revoke = async () => undefined;
    await c.hostingCredentials.connect('cloudflare', 'Studio', cfAuth);
    const clean = await c.hostingDisconnect('cloudflare');
    expect(clean).toMatchObject({
      ok: true,
      connection: { connected: false },
      warning: expect.stringMatching(/may still list SiteOrigin Studio/),
      revokeUrl: CLOUDFLARE_CONNECTED_APPS_URL
    });
    expect(JSON.stringify(clean)).not.toContain('cfrt_');

    // A renewal still unanswered: the token revoked may be one Cloudflare has replaced, so the access isn't said to
    // have ended.
    const unanswered = vi.spyOn(c.hostingCredentials, 'renewalUnanswered').mockReturnValueOnce(true);
    const renewing = await c.hostingCredentials.connect('cloudflare', 'Studio', cfAuth);
    expect(await c.hostingDisconnect('cloudflare')).toMatchObject({
      ok: true,
      warning: expect.stringMatching(/could not confirm the sign-in was revoked/)
    });
    expect(unanswered).toHaveBeenCalledWith(renewing.id);
    unanswered.mockRestore();

    // One of several signed out: said of it all the same.
    const one = await c.hostingCredentials.connect('cloudflare', 'Studio', cfAuth);
    const two = await c.hostingCredentials.connect('cloudflare', 'Agency', {
      ...cfAuth,
      accessToken: 'cfat_9Zy7Xw5Vu3Ts1Rq9Po7',
      refreshToken: 'cfrt_9Zy7Xw5Vu3Ts1Rq9Po7'
    });
    expect(await c.hostingDisconnect('cloudflare', one.id)).toMatchObject({
      ok: true,
      connection: { connected: true },
      warning: expect.stringMatching(/may still list SiteOrigin Studio/),
      revokeUrl: CLOUDFLARE_CONNECTED_APPS_URL
    });
    await c.hostingCredentials.forget(two.id);

    // A pasted Cloudflare token is no sign-in: nothing to say of Connected Applications.
    await c.hostingCredentials.connect('cloudflare', 'Studio', { kind: 'token', token: 'cf-token-0123456789abcdef' });
    const cfPasted = await c.hostingDisconnect('cloudflare');
    expect(cfPasted).toMatchObject({ ok: true, connection: { connected: false } });
    expect(cfPasted).not.toHaveProperty('warning');
    expect(cfPasted).not.toHaveProperty('revokeUrl');

    // A pasted token is forgotten here alone: the host is never asked to revoke it.
    host.adapter.revoke = async () => {
      throw new Error('never asked');
    };
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true, connection: { accounts: [{ method: 'token' }] } });
    const pasted = await c.hostingDisconnect('netlify');
    expect(pasted).toMatchObject({ ok: true, connection: { connected: false } });
    expect(pasted).not.toHaveProperty('warning');
    expect(JSON.stringify(sent)).not.toMatch(/nfo_|nfp_/);
  });

  it('never says back a saved token the host’s answer to another token carries', async () => {
    const { c, host } = await site();
    await c.hostingCredentials.connect('netlify', 'Client Co', { kind: 'netlify-oauth', accessToken: OAUTH });
    host.adapter.verifyToken = async () => ({ accounts: [{ id: 'team_books', name: `Team ${OAUTH}` }], user: OAUTH });
    const r = await c.hostingConnect('netlify', TOKEN);
    expect(JSON.stringify(r)).not.toContain(OAUTH);
    expect(JSON.stringify(await c.hostingCredentials.list())).not.toContain(OAUTH);
  });

  it('publishes with the connection the target was chosen with, whichever account was connected since, and asks for it again once it is gone', async () => {
    const { c, dir, host } = await bound();
    const [own] = await c.hostingCredentials.list();
    const set = await c.hostingBinding();
    if (!set.ok || !set.binding) throw new Error('not bound');
    expect(set.binding.connectionId).toBe(own!.id);
    // A client's account at the same host, connected since: the provider's latest, which the project does not publish with.
    const client = await c.hostingCredentials.connect('netlify', 'Client Co', { kind: 'token', token: OTHER });
    // The fake host knows one token: what a site serves is read for the client's too, as a target chosen with a new
    // connection is looked at first (#2656).
    const liveDeployment = host.adapter.liveDeployment!.bind(host.adapter);
    host.adapter.liveDeployment = (token, target, signal) => liveDeployment(token === OTHER ? TOKEN : token, target, signal);
    expect(await publish(c, 'p1')).toMatchObject({ ok: true });
    expect(host.deploys.map((d) => d.token)).toEqual([TOKEN]);
    // The same site chosen with the client's connection is a new target; named by the listing's connection, it keeps it.
    const listed = await c.hostingSetBinding({ ...netlifySite('site-1', 'bookshop'), connectionId: own!.id });
    expect(listed).toMatchObject({ ok: true, binding: { id: set.binding.id, connectionId: own!.id } });
    // With two connections at the host, which one is named: the one the sites were listed with.
    expect(await c.hostingSetBinding(netlifySite('site-1', 'bookshop'))).toMatchObject({ ok: false, code: 'invalid' });
    const theirs = await c.hostingSetBinding({ ...netlifySite('site-1', 'bookshop'), connectionId: client.id });
    expect(theirs).toMatchObject({ ok: true, binding: { connectionId: client.id, receipt: null } });
    expect((theirs as { binding: { id: string } }).binding.id).not.toBe(set.binding.id);
    expect(await c.hostingSetBinding({ ...netlifySite('site-1', 'bookshop'), connectionId: 'hc_000000000000000000000000' })).toMatchObject({
      ok: false,
      code: 'not-connected'
    });
    expect(await c.hostingSetBinding({ ...netlifySite('site-1', 'bookshop'), connectionId: TOKEN })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    const back = await c.hostingSetBinding({ ...netlifySite('site-1', 'bookshop'), connectionId: own!.id });
    if (!back.ok || !back.binding) throw new Error('not bound');
    // The project's connection removed: its target is kept, and publishing asks for the connection, sending nothing.
    expect(await c.hostingCredentials.forget(own!.id)).toEqual({ kind: 'token', token: TOKEN });
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: back.binding });
    expect(await publish(c, 'p2')).toMatchObject({
      ok: false,
      code: 'not-connected',
      message: expect.stringMatching(/no longer connected. Choose a connected account, then choose the site again/)
    });
    expect(host.deploys).toHaveLength(1);
    // The binding names the connection by its ID alone.
    expect(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).not.toMatch(/nfp_/);
  });

  it('publishes to the site it was bound to once the same account is disconnected and connected again, without being asked (#4428)', async () => {
    const { c, host, binding } = await bound();
    const [own] = await c.hostingCredentials.list();
    expect(binding.connectionId).toBe(own!.id);
    expect(await publish(c, 'p1')).toMatchObject({ ok: true });
    // Disconnected: the target is kept, and publishing asks for an account.
    expect(await c.hostingDisconnect('netlify', own!.id)).toMatchObject({ ok: true });
    expect(await c.hostingCredentials.list()).toEqual([]);
    expect(await publish(c, 'p2')).toMatchObject({ ok: false, code: 'not-connected' });
    // The same token connected again: the connection the target names is back, and it publishes to the same site.
    const again = await c.hostingConnect('netlify', TOKEN);
    expect(again).toMatchObject({ ok: true, connectionId: own!.id });
    expect(await c.hostingBinding()).toMatchObject({
      ok: true,
      binding: { id: binding.id, connectionId: own!.id, siteId: binding.siteId }
    });
    expect(await publish(c, 'p3', undefined, true)).toMatchObject({ ok: true });
    expect(host.deploys.map((d) => [d.token, d.siteId])).toEqual([
      [TOKEN, binding.siteId],
      [TOKEN, binding.siteId]
    ]);
    // Another account's token at the same host is never taken for it.
    expect(await c.hostingDisconnect('netlify', own!.id)).toMatchObject({ ok: true });
    host.adapter.verifyToken = async () => ({ accounts: [{ id: 'team_other', name: 'Other team' }], user: 'Sam Example' });
    const other = await c.hostingConnect('netlify', OTHER);
    expect(other).toMatchObject({ ok: true });
    expect((other as { connectionId: string }).connectionId).not.toBe(own!.id);
    expect(await publish(c, 'p4')).toMatchObject({ ok: false, code: 'not-connected' });
    expect(host.deploys).toHaveLength(2);
  });

  it('renews a sign-in that would expire during the upload once the website is built, and uploads with the renewed token only once it is kept', async () => {
    const { c, dir } = await site();
    const cf = fakeHost({ provider: 'cloudflare' });
    expect(await c.hostingConnect('cloudflare', TOKEN)).toMatchObject({ ok: false, code: 'unavailable' });
    c.hostingProviders = { cloudflare: cf.adapter };
    expect(await c.hostingConnect('cloudflare', TOKEN)).toMatchObject({ ok: true });
    const pages = await c.hostingCreateSite('cloudflare', 'team_books', 'bookshop', 'pages');
    if (!pages.ok) throw new Error(pages.message);
    // Signed in through the browser since: its access token is good for 25 minutes more, enough to start, too
    // little for the upload, the host's polling and the cleanup.
    const OLD_ACCESS = 'cfat_old_0a1b2c3d4e5f6a7b8c9d';
    const OLD_REFRESH = 'cfrt_old_9f8e7d6c5b4a39281706';
    const ROTATED = 'cfrt_rotated_1q2w3e4r5t6y7u8i';
    const signedIn = await c.hostingCredentials.connect('cloudflare', 'Bookshop team', {
      kind: 'cloudflare-oauth',
      accessToken: OLD_ACCESS,
      refreshToken: OLD_REFRESH,
      expiresAt: Date.now() + 25 * 60_000,
      grantedScopes: CF_SCOPES
    });
    // The check before the build (#2652) is made with the token as it is, good for 25 minutes more: the fake host knows
    // only the token the renewal brings, so its check lets the old one through.
    cf.adapter.checkTarget = async () => undefined;
    // So is what the target serves, read as it is chosen and before the build (#2656).
    const liveDeployment = cf.adapter.liveDeployment!.bind(cf.adapter);
    cf.adapter.liveDeployment = (_token, target, signal) => liveDeployment(TOKEN, target, signal);
    const renewals: string[] = [];
    cf.adapter.renew = async (refreshToken) => {
      renewals.push(refreshToken);
      // Asked only once the website is built.
      expect(env.builds).toBe(1);
      return { accessToken: TOKEN, refreshToken: ROTATED, expiresAt: Date.now() + 60 * 60_000 };
    };
    const set = await c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: 'team_books',
      kind: 'pages',
      siteId: pages.site.id,
      siteName: 'bookshop',
      mode: 'static',
      connectionId: signedIn.id
    });
    expect(set).toMatchObject({ ok: true, binding: { connectionId: signedIn.id } });
    // As the upload starts, the rotated refresh token is already kept.
    const atUpload: string[] = [];
    cf.duringUpload = async () => {
      atUpload.push(readFileSync(join(env.userData, HOSTING_CREDENTIALS_FILE), 'utf8'));
    };
    const r = await publish(c, 'renewed');
    expect(r).toMatchObject({ ok: true });
    expect(renewals).toEqual([OLD_REFRESH]);
    expect(cf.deploys.map((d) => d.token)).toEqual([TOKEN]);
    expect(atUpload).toHaveLength(1);
    expect(atUpload[0]).toContain(ROTATED);
    expect(atUpload[0]).not.toContain(OLD_REFRESH);
    expect(holds(dir, ROTATED)).toEqual([]);
    expect(JSON.stringify(r)).not.toMatch(/cfat_|cfrt_/);

    // A sign-in the host refuses to renew is removed, and the author is asked to sign in again: nothing is uploaded.
    const again = await c.hostingCredentials.connect('cloudflare', 'Bookshop team', {
      kind: 'cloudflare-oauth',
      accessToken: OLD_ACCESS,
      refreshToken: OLD_REFRESH,
      expiresAt: Date.now() + 25 * 60_000,
      grantedScopes: CF_SCOPES
    });
    await c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: 'team_books',
      kind: 'pages',
      siteId: pages.site.id,
      siteName: 'bookshop',
      mode: 'static',
      connectionId: again.id
    });
    cf.adapter.renew = async () => {
      throw new HostingRenewalRefused('invalid_grant');
    };
    expect(await publish(c, 'refused')).toMatchObject({
      ok: false,
      code: 'auth-rejected',
      message: expect.stringMatching(/Sign in to Cloudflare again/)
    });
    expect(cf.deploys).toHaveLength(1);
    expect((await c.hostingCredentials.list()).map((x) => x.id)).not.toContain(again.id);

    // The target changed while the sign-in was renewed: the last check comes after the renewal, so nothing is sent.
    const third = await c.hostingCredentials.connect('cloudflare', 'Bookshop team', {
      kind: 'cloudflare-oauth',
      accessToken: OLD_ACCESS,
      refreshToken: OLD_REFRESH,
      expiresAt: Date.now() + 25 * 60_000,
      grantedScopes: CF_SCOPES
    });
    await c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: 'team_books',
      kind: 'pages',
      siteId: pages.site.id,
      siteName: 'bookshop',
      mode: 'static',
      connectionId: third.id
    });
    cf.adapter.renew = async () => {
      await writeDeployBinding(
        dir,
        { projectId: c.snapshot()!.state.manifest.projectId, dir },
        {
          id: `hb_${'1'.repeat(24)}`,
          connectionId: third.id,
          provider: 'cloudflare',
          accountId: 'team_books',
          kind: 'pages',
          siteId: 'elsewhere',
          siteName: 'elsewhere',
          mode: 'static',
          receipt: null,
          replaces: null
        }
      );
      return { accessToken: TOKEN, refreshToken: 'cfrt_third_5t6y7u8i9o0p1a2s3d', expiresAt: Date.now() + 60 * 60_000 };
    };
    expect(await publish(c, 'moved')).toMatchObject({ ok: false, code: 'not-bound' });
    expect(cf.deploys).toHaveLength(1);

    // A host that says back the refresh token the renewal rotated, as the deployment's name: never kept or said.
    const ROTATED_AGAIN = 'cfrt_fourth_6y7u8i9o0p1a2s3d4f';
    const fourth = await c.hostingCredentials.connect('cloudflare', 'Bookshop team', {
      kind: 'cloudflare-oauth',
      accessToken: OLD_ACCESS,
      refreshToken: OLD_REFRESH,
      expiresAt: Date.now() + 25 * 60_000,
      grantedScopes: CF_SCOPES
    });
    const target = {
      provider: 'cloudflare',
      accountId: 'team_books',
      kind: 'pages',
      siteId: pages.site.id,
      siteName: 'bookshop',
      mode: 'static',
      connectionId: fourth.id
    } as const;
    // Chosen again over the site the target was moved to above, it serves a deployment no target here names (#2656): the
    // author confirms replacing it.
    const asked = await c.hostingSetBinding(target);
    if (asked.ok || asked.code !== 'live-elsewhere') throw new Error('not asked');
    const rebound = await c.hostingSetBinding(target, { replaceLive: asked.live.deployId });
    if (!rebound.ok || !rebound.binding) throw new Error('not bound');
    cf.adapter.renew = async () => ({ accessToken: TOKEN, refreshToken: ROTATED_AGAIN, expiresAt: Date.now() + 60 * 60_000 });
    const deployFiles = cf.adapter.deployFiles.bind(cf.adapter);
    cf.adapter.deployFiles = async (token, request) => ({ ...(await deployFiles(token, request)), deployId: ROTATED_AGAIN });
    const echoed = await publish(c, 'echoed');
    expect(echoed).toMatchObject({ ok: false });
    expect(JSON.stringify(echoed)).not.toContain(ROTATED_AGAIN);
    expect(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).not.toContain(ROTATED_AGAIN);
  });
});

describe('publishing straight to a host', () => {
  it('builds and checks the website, hands every file over with its digests, says each stage, and keeps the receipt', async () => {
    const { c, dir, host, progress, sent, binding } = await bound();
    const revision = c.snapshot()!.revision;
    const r = await publish(c, 'run-1');
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({
      ok: true,
      receiptSaved: true,
      firstPublish: true,
      receipt: {
        url: 'https://bookshop.netlify.app/',
        revision,
        deployId: 'dpl_1',
        publishedAt: expect.any(String),
        kind: 'site',
        mode: 'static'
      }
    });

    // The website as the website export builds it, each file with its own bytes and digests.
    expect(host.deploys).toHaveLength(1);
    const [deploy] = host.deploys;
    expect(deploy.siteId).toBe('site-1');
    const paths = deploy.files.map((f) => f.path);
    expect(paths).toEqual([...paths].sort());
    expect(paths).toEqual(
      expect.arrayContaining(['index.html', 'about/index.html', 'contact/index.html', 'sitemap.xml', 'robots.txt', '404.html'])
    );
    for (const f of deploy.files) {
      expect(f.size).toBe(f.bytes.length);
      expect(f.sha256).toBe(createHash('sha256').update(f.bytes).digest('hex'));
      expect(f.sha1).toBe(createHash('sha1').update(f.bytes).digest('hex'));
    }
    expect(deploy.files.find((f) => f.path === 'about/index.html')!.bytes.toString()).toContain('Built about/+page.svelte');

    // The stages, in order, each carrying the run's ID; the browser check and the upload count.
    expect(progress.every((p) => p.id === 'run-1')).toBe(true);
    const order = progress.map((p) => p.stage).filter((s, i, all) => s !== all[i - 1]);
    expect(order).toEqual(['prepare', 'build', 'verify', 'upload', 'smoke', 'finalize']);
    expect(progress.some((p) => p.stage === 'verify' && p.total! > 0)).toBe(true);
    expect(progress.filter((p) => p.stage === 'upload').at(-1)).toEqual({
      id: 'run-1',
      stage: 'upload',
      done: paths.length,
      total: paths.length
    });

    // The receipt is the project's own, beside its target; the token is nowhere in the project or what was sent.
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: { ...binding, receipt: r.receipt } });
    expect(holds(dir, TOKEN)).toEqual([]);
    expect(JSON.stringify([r, sent])).not.toContain(TOKEN);
    // Nothing of a local export: no folder listed, nothing left in staging.
    expect(c.snapshot()!.recentExports ?? []).toEqual([]);
    expect(stagingLeft()).toEqual([]);
    // Published again to the same target, it is no longer the first publish (#2664).
    expect(await publish(c, 'run-2')).toMatchObject({ ok: true, firstPublish: false });
  });

  it('asks for a test inquiry from a form’s page on the first publish, and again only once a form changed (#2657)', async () => {
    const { c } = await bound({ form: true });
    const [form] = websiteForms(publishedState(c.snapshot()!.state));
    expect(form.page).toBe('Contact (/contact/)');
    const edit = async (endpoint: string) =>
      expect(
        (
          await c.apply({
            expectedRevision: c.snapshot()!.revision,
            scope: { kind: 'site', targetIds: [] },
            operations: [{ type: 'instance.setProp', owner: form.owner, nodeId: form.nodeId, prop: 'endpoint', value: endpoint }]
          } as never)
        ).ok
      ).toBe(true);
    const first = await publish(c, 'p1');
    if (!first.ok) throw new Error(first.message);
    expect(first.formTests).toEqual([{ page: form.page, form: 'contact' }]);
    // The first publish's next steps open that page on the live site (#3526).
    expect(first.formPage).toEqual({ form: 'contact', title: 'Contact', url: new URL('/contact/', first.receipt.url).href });
    // The receipt keeps what each form went live with, each by a fingerprint of its place, read back for the next publish.
    expect(Object.entries(first.receipt.forms)).toEqual([
      [expect.stringMatching(/^[0-9a-f]{16}$/), expect.stringMatching(/^[0-9a-f]{16}$/)]
    ]);
    const kept = await c.hostingBinding();
    expect(kept.ok && kept.binding?.receipt?.forms).toEqual(first.receipt.forms);
    const same = await publish(c, 'p2');
    expect(same.ok && same.formTests).toEqual([]);
    await edit('https://forms.example.com/f/two');
    const changed = await publish(c, 'p3');
    expect(changed.ok && changed.formTests).toEqual([{ page: form.page, form: 'contact' }]);
    // The changed form's settings are the next publish's to compare with.
    expect(changed.ok && changed.receipt.forms).not.toEqual(first.receipt.forms);
    const again = await publish(c, 'p4');
    expect(again.ok && again.formTests).toEqual([]);
  });

  it('never carries the target or the token into a duplicate, an editable ZIP file, or a copy of the folder made elsewhere', async () => {
    const { c, dir } = await bound();
    expect((await publish(c, 'p1')).ok).toBe(true);
    // A copy of the credential file put in the project by mistake is private wherever it is, as the app's others are.
    mkdirSync(join(dir, 'src/lib/keys'), { recursive: true });
    writeFileSync(join(dir, 'static/hosting-credentials.json'), JSON.stringify({ netlify: { token: TOKEN } }));
    writeFileSync(join(dir, 'src/lib/keys/hosting-credentials (1).json'), JSON.stringify({ netlify: { token: TOKEN } }));
    const dup = await c.duplicate({ mode: 'copy', name: 'Bookshop copy', parentDir: temp('dupes'), opening: c.snapshot()!.workspaceKey });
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

  it('says in an editable export’s handover note, and its README, where the site is published: names and address, never an ID or the token (#2655)', async () => {
    const { c } = await bound();
    expect(await c.hostingSetBinding({ ...netlifySite('site-1', 'bookshop'), accountName: 'Harbour Team' })).toMatchObject({ ok: true });
    const bindingId = (await c.hostingBinding()) as { ok: true; binding: { id: string } };
    expect((await publish(c, 'p1')).ok).toBe(true);
    const unzip = async (name: string, options?: { publishedOnly?: boolean }) => {
      const zip = join(temp(name), 'bookshop.zip');
      expect(await c.exportSourceTo(zip, 'zip', undefined, options)).toMatchObject({ ok: true });
      const found = await readProjectZip(zip);
      if (found.kind !== 'project') throw new Error('not a project ZIP');
      return unpackProject(zip, found, temp(`${name}-unzipped`), 'bookshop');
    };
    for (const options of [undefined, { publishedOnly: true }]) {
      const unpacked = await unzip('zip', options);
      const note = JSON.parse(readFileSync(join(unpacked, 'siteorigin/handover.json'), 'utf8'));
      expect(note.note).toBe('');
      expect(note.published).toEqual({
        provider: 'netlify',
        kind: 'site',
        siteName: 'bookshop',
        accountName: 'Harbour Team',
        url: expect.stringMatching(/^https:\/\//),
        deployIds: ['dpl_1']
      });
      const text = readFileSync(join(unpacked, 'siteorigin/handover.json'), 'utf8') + readFileSync(join(unpacked, 'README.md'), 'utf8');
      expect(readFileSync(join(unpacked, 'README.md'), 'utf8')).toMatch(
        /- Published at: Netlify, account Harbour Team, site bookshop \(https:\/\//
      );
      for (const secret of ['team_books', 'site-1', bindingId.binding.id, TOKEN]) expect(text).not.toContain(secret);
    }
  });

  it('hands on only the fields of an imported note’s record, and never an account ID in place of a name (#2655)', async () => {
    const dir = temp('project');
    const state = createStarterState('business', 'Bookshop', false);
    state.site.baseUrl = 'https://books.example';
    // As an imported note may hold it: the record with fields it should not have.
    state.handover = {
      schemaVersion: SCHEMA_VERSION,
      note: 'Hi',
      published: { provider: 'vercel', kind: 'site', siteName: 'old-shop', token: TOKEN, accountId: 'acct-9' } as never
    };
    await (await ProjectSession.create(dir, state)).close();
    const { c } = await open(dir);
    const exported = async (name: string) => {
      const zip = join(temp(name), 'bookshop.zip');
      const r = await c.exportSourceTo(zip, 'zip');
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
      const found = await readProjectZip(zip);
      if (found.kind !== 'project') throw new Error('not a project ZIP');
      return unpackProject(zip, found, temp(`${name}-unzipped`), 'bookshop');
    };
    // No target of its own: the imported record goes on as its own fields alone.
    let unpacked = await exported('first');
    expect(JSON.parse(readFileSync(join(unpacked, 'siteorigin/handover.json'), 'utf8'))).toMatchObject({
      note: 'Hi',
      published: { provider: 'vercel', kind: 'site', siteName: 'old-shop' }
    });
    expect(holds(unpacked, TOKEN)).toEqual([]);
    expect(holds(unpacked, 'acct-9')).toEqual([]);
    // A target of its own wins, and an account name that is only the account's ID is no name.
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    const made = await c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    if (!made.ok) throw new Error(made.message);
    expect(await c.hostingSetBinding({ ...netlifySite(made.site.id, made.site.name), accountName: 'team_books' })).toMatchObject({
      ok: true
    });
    unpacked = await exported('second');
    const note = JSON.parse(readFileSync(join(unpacked, 'siteorigin/handover.json'), 'utf8'));
    expect(note.published).toEqual({ provider: 'netlify', kind: 'site', siteName: 'bookshop' });
    expect(note.note).toBe('Hi');
  });

  it('leaves the handover note and README alone when the project has no site it publishes to (#2655)', async () => {
    const { c } = await site();
    const zip = join(temp('zip'), 'bookshop.zip');
    expect(await c.exportSourceTo(zip, 'zip')).toMatchObject({ ok: true });
    const found = await readProjectZip(zip);
    if (found.kind !== 'project') throw new Error('not a project ZIP');
    const unpacked = await unpackProject(zip, found, temp('unzipped'), 'bookshop');
    expect(existsSync(join(unpacked, 'siteorigin/handover.json'))).toBe(false);
    expect(readFileSync(join(unpacked, 'README.md'), 'utf8')).not.toContain('Published at');
  });

  it('refuses a static site with a server hook of the author’s own, unless a developer chose a static site for it (#2798)', async () => {
    const { c, dir } = await bound();
    writeFileSync(join(dir, 'src/hooks.server.ts'), 'export const handle = async ({ event, resolve }) => resolve(event);\n');
    await updateSettings({ developerMode: false });
    expect(await publish(c, 'p', 'static')).toEqual({
      ok: false,
      code: 'unsupported-target',
      message:
        'Your site has its own server hook, src/hooks.server.ts, which runs only on a site with a server, so nothing was published. Check where it publishes now, then publish again.',
      warnings: []
    });
    expect(env.builds).toBe(0);
    // A developer's own choice of a static site is kept: it publishes, the hook running only as the pages are built.
    expect((await c.apply({ operations: [{ type: 'site.update', deployTarget: 'static' }] })).ok).toBe(true);
    await updateSettings({ developerMode: true });
    expect(await publish(c, 'p2', 'static')).toMatchObject({ ok: true });
    await updateSettings({ developerMode: false });
  });

  it('stops a static publish at the copy it builds from, for a server hook of the author’s own come since the request was checked (#2798)', async () => {
    const { c, dir } = await bound();
    await updateSettings({ developerMode: false });
    writeFileSync(join(dir, 'src/hooks.server.ts'), 'export const handle = async ({ event, resolve }) => resolve(event);\n');
    // The project as the request was checked: no hook yet. The copy built from has it.
    const session = (c as unknown as { session: { ownServerHook(): string | undefined } }).session;
    let asked = 0;
    session.ownServerHook = () => (asked++, undefined);
    expect(await publish(c, 'p', 'static')).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        'Your site has its own server hook, src/hooks.server.ts, which runs only on a site with a server, so nothing was published.'
      )
    });
    expect(asked).toBe(1);
    expect(env.builds).toBe(0);
  });

  it('publishes a static site whose own server hook was taken away, with the generated hook back in the copy it builds (#2798)', async () => {
    const { c, dir } = await bound();
    await updateSettings({ developerMode: false });
    // The author's own hook took the generated one's place; then it is deleted outside the editor.
    writeFileSync(join(dir, 'src/hooks.server.ts'), 'export const handle = async ({ event, resolve }) => resolve(event);\n');
    rmSync(join(dir, 'src/hooks.server.ts'));
    expect(await publish(c, 'p', 'static')).toMatchObject({ ok: true });
  });

  it('refuses a server site as a static one, and a project with no target, no token or no adapter, before anything is built', async () => {
    const node = await bound({ node: true });
    expect(await publish(node.c, 'p', 'static')).toEqual({
      ok: false,
      code: 'unsupported-target',
      message: expect.stringContaining('set to run as a server'),
      warnings: []
    });
    expect(env.builds).toBe(0);
    expect(node.builder.calls).toEqual([]);
    await node.c.close();

    const { c } = await site();
    expect(await publish(c, 'p')).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    expect(await c.hostingCreateSite('netlify', 'team_books', 'bookshop')).toMatchObject({ ok: true });
    expect(await c.hostingSetBinding(netlifySite('site-1', 'bookshop'))).toMatchObject({ ok: true });
    // The token is the user's, for every project: forgotten, none publishes.
    expect(await c.hostingDisconnect('netlify')).toMatchObject({ ok: true });
    expect(await publish(c, 'p')).toMatchObject({ ok: false, code: 'not-connected' });
    c.hostingProviders = {};
    expect(await publish(c, 'p')).toMatchObject({ ok: false, code: 'unavailable' });
    expect(env.builds).toBe(0);
  });

  it('builds nothing from a project changed since the revision Publish changes checked, and publishes the one it checked (#2650)', async () => {
    const { c, host, binding } = await bound();
    const checked = c.snapshot()!.revision;
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Bookshop & Café' }] })).ok).toBe(true);
    expect(c.snapshot()!.revision).not.toBe(checked);
    const stale = await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'p-stale', checked });
    expect(stale).toMatchObject({ ok: false, code: 'busy', message: HOSTING_CHANGED_SINCE_CHECKS });
    expect(host.deploys).toEqual([]);
    expect(await c.hostingBinding()).toEqual({ ok: true, binding });
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'p-bad', checked: -1 })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    const r = await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'p-now', checked: c.snapshot()!.revision });
    expect(r).toMatchObject({ ok: true });
    expect(host.deploys).toHaveLength(1);
  });

  it('refuses a website holding the token in one of its files, uploading nothing', async () => {
    const { c, dir, host, binding } = await bound();
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/deploy-notes.txt'), `netlify token ${TOKEN}\n`);
    const r = await publish(c, 'p');
    expect(r).toMatchObject({
      ok: false,
      code: 'secret',
      message: 'deploy-notes.txt holds one of your secrets. Take it out, then publish again.'
    });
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

  describe('asks the host whether the token still reaches the target before building (#2652)', () => {
    const OFFLINE = 'Netlify could not be reached. Check your internet connection, then try again.';

    it('stops at once when the host cannot be reached, with its offline message, building nothing', async () => {
      const { c, host, binding, progress } = await bound();
      host.duringCheck = async () => {
        throw new HostingUnreachable(OFFLINE);
      };
      expect(await publish(c, 'p')).toEqual({ ok: false, code: 'failed', message: OFFLINE, warnings: [] });
      expect(host.checked).toEqual([{ accountId: 'team_books', kind: 'site', siteId: binding.siteId }]);
      expect(env.builds).toBe(0);
      expect(host.deploys).toEqual([]);
      expect(progress.map((p) => p.stage)).toEqual(['prepare']);
      expect(await c.hostingBinding()).toEqual({ ok: true, binding });
      expect(stagingLeft()).toEqual([]);
    });

    it('stops at once when the host refuses the saved token, saying to connect again without the token', async () => {
      const { c, host, binding } = await bound();
      host.duringCheck = async () => {
        throw new HostingError(
          'auth-rejected',
          `Netlify refused the token ${TOKEN}: it may have been revoked or expired. Connect Netlify again with a new personal access token.`
        );
      };
      const r = await publish(c, 'p');
      expect(r).toMatchObject({ ok: false, code: 'auth-rejected', message: expect.stringContaining('Connect Netlify again') });
      expect(JSON.stringify(r)).not.toContain(TOKEN);
      expect(env.builds).toBe(0);
      expect(host.deploys).toEqual([]);
      expect(await c.hostingBinding()).toEqual({ ok: true, binding });
      // A token revoked since it was saved: the fake host refuses it for real.
      host.duringCheck = null;
      const [saved] = await c.hostingCredentials.list();
      // The same account's token replaced, as the connection the project is bound to.
      expect(
        await c.hostingCredentials.connect(
          'netlify',
          saved!.accountName,
          { kind: 'token', token: `${TOKEN}revoked` },
          { replace: saved!.id }
        )
      ).toMatchObject({ id: binding.connectionId });
      expect(await publish(c, 'p2')).toMatchObject({ ok: false, code: 'auth-rejected' });
      expect(env.builds).toBe(0);
    });

    it('stops at once when the target is no longer at the host, naming it', async () => {
      const { c, host, binding } = await bound();
      host.sites.splice(0);
      const r = await publish(c, 'p');
      expect(r).toEqual({
        ok: false,
        code: 'not-found',
        message:
          'Netlify no longer has bookshop, or the saved token can’t reach it, so nothing was built. Choose the site again, then publish.',
        warnings: []
      });
      expect(env.builds).toBe(0);
      expect(host.deploys).toEqual([]);
      expect(await c.hostingBinding()).toEqual({ ok: true, binding });
    });

    it('builds anyway when the host is slow to answer, calls the check off, and lets the upload say what it finds', async () => {
      const { c, host, binding } = await bound();
      c.hostingTargetCheckMs = 30;
      let asked: AbortSignal | null = null;
      // Answers only once it is called off, and then with a refusal that comes too late to count.
      host.duringCheck = (signal) => {
        asked = signal;
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new HostingError('auth-rejected', 'Too late.')), { once: true })
        );
      };
      host.duringUpload = async (request) => {
        expect(request.signal.aborted).toBe(false);
        throw new HostingError('auth-rejected', 'Netlify refused the token at the upload.');
      };
      expect(await publish(c, 'p')).toMatchObject({
        ok: false,
        code: 'auth-rejected',
        message: 'Netlify refused the token at the upload.'
      });
      expect(asked!.aborted).toBe(true);
      expect(env.builds).toBe(1);
      expect(await c.hostingBinding()).toEqual({ ok: true, binding });

      // A host that never answers at all, even when called off: the build still goes ahead, and the publish goes live.
      host.duringCheck = () => new Promise<void>(() => undefined);
      host.duringUpload = null;
      expect(await publish(c, 'p2')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1' } });
      expect(env.builds).toBe(2);
    });

    it('builds anyway on any other answer, such as the host being busy', async () => {
      const { c, host } = await bound();
      host.duringCheck = async () => {
        throw new HostingError('failed', 'Netlify could not do that (error 503). Try again in a few minutes.');
      };
      expect(await publish(c, 'p')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1' } });
      host.duringCheck = async () => {
        throw new TypeError('not what a host says');
      };
      // (The same website again, so published anyway: else the host already serves it, #2651.)
      expect(await publish(c, 'p2', undefined, true)).toMatchObject({ ok: true, receipt: { deployId: 'dpl_2' } });
      expect(env.builds).toBe(2);
    });

    it('is called off while the host is asked, without waiting for the host or the deadline, building nothing', async () => {
      const { c, host } = await bound();
      c.hostingTargetCheckMs = 60_000;
      let asked: AbortSignal | null = null;
      // A host that never answers, even once called off.
      host.duringCheck = (signal) => ((asked = signal), new Promise<void>(() => undefined));
      const run = publish(c, 'p');
      await vi.waitFor(() => expect(asked).not.toBeNull());
      expect(asked!.aborted).toBe(false);
      expect(c.hostingCancel('p')).toBe('requested');
      expect(await run).toMatchObject({ ok: false, code: 'cancelled' });
      expect(asked!.aborted).toBe(true);
      expect(env.builds).toBe(0);
      expect(host.deploys).toEqual([]);
    });

    it('ends when the project closes while the host is asked, building and uploading nothing', async () => {
      const { c, host } = await bound();
      c.hostingTargetCheckMs = 60_000;
      let asked: AbortSignal | null = null;
      let refuse!: () => void;
      host.duringCheck = (signal) => (
        (asked = signal),
        new Promise<void>((_, reject) => (refuse = () => reject(new HostingError('auth-rejected', 'Too late.'))))
      );
      const run = publish(c, 'p');
      await vi.waitFor(() => expect(asked).not.toBeNull());
      await c.closeProject();
      expect(await run).toMatchObject({ ok: false, code: 'closed' });
      expect(asked!.aborted).toBe(true);
      refuse();
      expect(env.builds).toBe(0);
      expect(host.deploys).toEqual([]);
    });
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
    expect(await run).toEqual({
      ok: false,
      code: 'cancelled',
      message: 'Publishing was canceled before the new version went live. The site at the host is unchanged.',
      warnings: []
    });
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
    expect(await publish(c, 'p2')).toMatchObject({
      ok: false,
      code: 'outcome-unknown',
      message: expect.stringContaining('may or may not have the new version')
    });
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
          // A provider that already took it says so whatever the signal says: past the point where it could be stopped.
          return adapter.deployFiles(token, { ...request, signal: new AbortController().signal, beforeLive: undefined });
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
    const mode = 'static';
    for (const request of [
      null,
      {},
      { bindingId: 'site-1', mode },
      { bindingId: binding.id },
      { bindingId: binding.id, mode: 'server' },
      { bindingId: binding.id, mode, id: '' },
      { bindingId: binding.id, mode, id: 'x'.repeat(65) },
      { bindingId: binding.id, mode, id: 7 },
      { bindingId: binding.id, mode, published: 'home' }
    ])
      expect(await c.hostingPublish(request), JSON.stringify(request)).toMatchObject({ ok: false, code: 'invalid' });
    // Confirmed for the site chosen before: the project now publishes elsewhere, so nothing is built or sent.
    expect(await c.hostingCreateSite('netlify', 'team_books', 'other')).toMatchObject({ ok: true });
    const other = await c.hostingSetBinding(netlifySite('site-2', 'other'));
    expect(other.ok).toBe(true);
    expect(await c.hostingPublish({ bindingId: binding.id, mode, id: 'p1' })).toMatchObject({
      ok: false,
      code: 'not-bound',
      message: expect.stringContaining('has changed')
    });
    expect(env.builds).toBe(0);
    expect(host.deploys).toEqual([]);
  });

  it('builds nothing with another Public URL than the one the editor asked with (#2641)', async () => {
    const { c, host, binding } = await bound();
    const ask = (publicUrl: unknown, id: string) => c.hostingPublish({ bindingId: binding.id, mode: 'static', id, publicUrl });
    // Nor is another target's address answered for the one the editor shows.
    expect(await c.hostingProductionUrl(undefined, `hb_${'1'.repeat(24)}`)).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await ask(7, 'p0')).toMatchObject({ ok: false, code: 'invalid' });
    // Changed on disk since the editor read it, say: "https://books.example" is what the website would be built with.
    for (const [i, other] of ['', 'https://books.shop'].entries())
      expect(await ask(other, `p${i + 1}`)).toMatchObject({
        ok: false,
        message: expect.stringContaining('The Public URL changed before the website was built')
      });
    expect(env.builds).toBe(0);
    expect(host.deploys).toEqual([]);
    expect(await ask('https://books.example', 'p3')).toMatchObject({ ok: true });
    expect(host.deploys).toHaveLength(1);
  });

  it('uploads nothing when the target changes while the website is built, and keeps no receipt on a target replaced during the upload', async () => {
    const { c, dir, host, binding } = await bound();
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir };
    // While it builds, the target can be changed only by hand: the app refuses, and the publish sees the file changed.
    env.duringBuild = async () => {
      expect(await c.hostingSetBinding(netlifySite('site-9', 'other'))).toMatchObject({ ok: false, code: 'busy' });
      expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: false, code: 'busy' });
      // The same binding ID, with another site: not the target the publish was started for.
      await writeDeployBinding(dir, owner, { ...binding, siteId: 'site-9' });
    };
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'p1' })).toMatchObject({
      ok: false,
      code: 'not-bound',
      message: expect.stringContaining('nothing was uploaded')
    });
    expect(host.deploys).toEqual([]);

    env.duringBuild = null;
    await writeDeployBinding(dir, owner, binding);
    const replaced = { ...binding, id: `hb_${'1'.repeat(24)}`, siteId: 'site-9' };
    host.duringUpload = async () => writeDeployBinding(dir, owner, replaced);
    const r = await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'p2' });
    expect(r).toMatchObject({ ok: true, receiptSaved: false, receipt: { deployId: 'dpl_1' } });
    expect((r as { warnings: string[] }).warnings).toContain(
      'The host has the new version, but the project could not record it. It shows the last publish it recorded until the next one.'
    );
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: replaced });
  });

  it('refuses to send a file holding the token, precompressed too (the kinds of file are searched in secretInFile’s own test)', async () => {
    const { c, dir, host } = await bound();
    writeFileSync(join(dir, 'static/app.js.br'), brotliCompressSync(Buffer.from(`const t = "${TOKEN}";`)));
    expect(await publish(c, 'p')).toMatchObject({
      ok: false,
      code: 'secret',
      message: 'app.js.br holds one of your secrets. Take it out, then publish again.'
    });
    expect(host.deploys).toEqual([]);
  });

  it('keeps where a confirmed deployment is served without the query or fragment its address came with', async () => {
    const { c, host } = await bound();
    const adapter = host.adapter;
    c.hostingProviders = {
      netlify: {
        ...adapter,
        deployFiles: async (token, request) => ({
          ...(await adapter.deployFiles(token, request)),
          url: 'https://bookshop.netlify.app/?sig=preview-7a1#top'
        })
      }
    };
    expect(await publish(c, 'p')).toMatchObject({ ok: true, receipt: { url: 'https://bookshop.netlify.app/' } });
  });

  it('reads where the bound target is served without publishing, and shows that address on the receipt', async () => {
    const { c, dir, host, binding } = await bound();
    const asked: unknown[] = [];
    let answer: () => Promise<string | null> = async () => 'https://books.example/';
    c.hostingProviders = { netlify: { ...host.adapter, readProductionUrl: async (_token, target) => (asked.push(target), answer()) } };
    expect(await c.hostingProductionUrl()).toEqual({ ok: true, url: 'https://books.example/' });
    expect(asked).toEqual([{ accountId: binding.accountId, kind: 'site', siteId: binding.siteId }]);
    expect(host.deploys).toEqual([]);

    const r = await publish(c, 'p1');
    expect(r).toMatchObject({ ok: true, receiptSaved: true, receipt: { url: 'https://books.example/' } });
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: { url: 'https://books.example/' } } });

    // A host that does not say keeps the address the deployment was confirmed at, and the publish still succeeds.
    answer = async () => {
      throw new HostingError('failed', 'The host did not answer.');
    };
    expect(await c.hostingProductionUrl()).toEqual({ ok: false, code: 'failed', message: 'The host did not answer.' });
    // (The same website each time, so published anyway: else the host already serves it, #2651.)
    const again = await publish(c, 'p2', undefined, true);
    expect(again).toMatchObject({ ok: true, receiptSaved: true, receipt: { url: expect.stringContaining('netlify.app') } });

    // One that cannot check a custom domain gives its own address, in place of the deployment's.
    answer = async () => {
      throw new UnconfirmedAddressError(
        new HostingError('failed', 'The domain could not be checked.'),
        'https://bookshop-own.netlify.app/'
      );
    };
    expect(await publish(c, 'p3', undefined, true)).toMatchObject({ ok: true, receipt: { url: 'https://bookshop-own.netlify.app/' } });
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: { url: 'https://bookshop-own.netlify.app/' } } });

    answer = async () => null;
    expect(await c.hostingProductionUrl()).toEqual({ ok: true, url: null });
    answer = async () => `https://books.example/${TOKEN}`;
    expect(await c.hostingProductionUrl()).toMatchObject({ ok: false, code: 'failed' });

    // Another site chosen while the host answers is not given the old one's address.
    expect(await c.hostingCreateSite('netlify', 'team_books', 'other')).toMatchObject({ ok: true, site: { id: 'site-2' } });
    answer = async () => {
      await c.hostingSetBinding(netlifySite('site-2', 'other'));
      return 'https://books.example/';
    };
    expect(await c.hostingProductionUrl()).toMatchObject({ ok: false, code: 'not-bound' });

    // Nor is a target edited by hand under the same binding.
    const now = await c.hostingBinding();
    if (!now.ok || !now.binding) throw new Error('not bound');
    const kept = now.binding;
    answer = async () => {
      await writeDeployBinding(dir, { projectId: c.snapshot()!.state.manifest.projectId, dir }, { ...kept, siteId: 'site-10' });
      return 'https://books.example/';
    };
    expect(await c.hostingProductionUrl()).toMatchObject({ ok: false, code: 'not-bound' });
  });

  it('says which pages the browser check could not open before the website went live', async () => {
    const { c } = await bound();
    c.pageCheck = async (url) =>
      url.includes('/about/') ? { status: 'unchecked', detail: 'It did not start in time.' } : { status: 'working' };
    const r = await publish(c, 'p');
    expect(r).toMatchObject({
      ok: true,
      browserCheck: { unchecked: [expect.objectContaining({ route: '/about/', detail: 'it did not start in time' })] }
    });
  });
});

describe('publishing a website the host already serves (#2651)', () => {
  /** The paths whose bytes differ between two deployments the host was handed, or are in one alone. */
  const changedBetween = (a: { files: { path: string; sha256: string }[] }, b: { files: { path: string; sha256: string }[] }) => {
    const was = new Map(a.files.map((f) => [f.path, f.sha256]));
    const now = new Map(b.files.map((f) => [f.path, f.sha256]));
    return [...new Set([...was.keys(), ...now.keys()])].filter((p) => was.get(p) !== now.get(p)).sort();
  };
  const stagesOf = (progress: HostingProgress[], id: string) =>
    progress
      .filter((p) => p.id === id)
      .map((p) => p.stage)
      .filter((st, i, all) => st !== all[i - 1]);
  /** Runs `f` on the `n`th time from now the host is asked what a target serves, and nothing on the others. */
  const onRead = (n: number, f: () => Promise<void>) => {
    let read = 0;
    return () => (++read === n ? f() : Promise.resolve());
  };

  it('sends nothing when the website builds the same as what the host serves, and says the live site is up to date', async () => {
    const { c, host, progress } = await bound();
    const opened: string[] = [];
    c.pageCheck = async (url) => (opened.push(url), { status: 'working' });
    const first = await publish(c, 'p1');
    if (!first.ok) throw new Error(first.message);
    expect(first.receipt.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(opened.length).toBeGreaterThan(0);
    const reads = host.liveReads.length;
    opened.length = 0;
    const again = await publish(c, 'p2');
    // Sent to no visitor, so no page of it is opened in a browser (#1534).
    expect(opened).toEqual([]);
    // The last publish's receipt, as it was recorded: nothing new went live.
    expect(again).toEqual({
      ok: true,
      upToDate: true,
      receipt: first.receipt,
      receiptSaved: true,
      firstPublish: false,
      formTests: [],
      warnings: first.warnings,
      notes: first.notes
    });
    expect(host.deploys).toHaveLength(1);
    // Asked before the build (#2656), whether it still serves the last publish, and just before anything would be sent.
    expect(host.liveReads.length - reads).toBe(3);
    // Built and checked as ever, then nothing uploaded, and nothing recorded; what visitors get is asked again (#2815).
    expect(stagesOf(progress, 'p2')).toEqual(['prepare', 'build', 'verify', 'smoke', 'finalize']);
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: first.receipt } });
  });

  it('opens the pages of a website it sends, changed or forced, and sends nothing once one shows the error page', async () => {
    const { c, dir, host, progress } = await bound();
    expect(await publish(c, 'p1')).toMatchObject({ ok: true });
    let broken = true;
    const opened: string[] = [];
    c.pageCheck = async (url) => (
      opened.push(url),
      broken && url.includes('/about/')
        ? { status: 'error-page', heading: 'Error 500', cause: 'TypeError: x is undefined', logged: [] }
        : { status: 'working' }
    );
    // Built the same, but forced: its pages are opened, and the error page stops it before anything is sent.
    const forced = await publish(c, 'p2', undefined, true);
    expect(forced).toMatchObject({
      ok: false,
      code: 'build-failed',
      message: expect.stringContaining('shows “Error 500” in place of its content')
    });
    expect(opened.some((u) => u.includes('/about/'))).toBe(true);
    expect(host.deploys).toHaveLength(1);
    // The pages were opened once the website was listed, during the checks, before any upload.
    expect(progress.filter((p) => p.id === 'p2').map((p) => p.stage)).not.toContain('upload');
    // Changed: the same.
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/opening-hours.txt'), 'Monday to Saturday, 9 to 5.\n');
    expect(await publish(c, 'p3')).toMatchObject({ ok: false, code: 'build-failed' });
    expect(host.deploys).toHaveLength(1);
    // Fixed, it goes out, and nothing of the failed ones is left waiting to be heard of.
    broken = false;
    expect(await publish(c, 'p4')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_2' } });
    expect(host.deploys).toHaveLength(2);
  });

  it('ends when the project closes while the pages of the website it would send are opened, saying so', async () => {
    const { c, dir, host } = await bound();
    expect(await publish(c, 'p1')).toMatchObject({ ok: true });
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/opening-hours.txt'), 'Monday to Saturday, 9 to 5.\n');
    let closing: Promise<unknown> | null = null;
    // The project closes as a page is opened, which ends the page's check: what it shows no longer matters.
    c.pageCheck = async (_url, signal) => {
      closing ??= c.closeProject();
      await new Promise((resolve) => (signal?.aborted ? resolve(null) : signal?.addEventListener('abort', resolve, { once: true })));
      return { status: 'error-page', heading: 'Error 500', cause: null, logged: [] };
    };
    const r = await publish(c, 'p2');
    await closing;
    expect(r).toMatchObject({ ok: false, code: 'closed', message: 'The project was closed before it was published.' });
    expect(host.deploys).toHaveLength(1);
  });

  it('searches the website it sends for a secret saved while its pages were opened', async () => {
    const { c, dir, host } = await bound();
    expect(await publish(c, 'p1')).toMatchObject({ ok: true });
    const saved = 'sk-saved-while-opened-0123456789abcdef';
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/notes.txt'), `the key is ${saved}\n`);
    let once = false;
    c.pageCheck = async () => {
      if (!once) await setKey('openai', saved);
      once = true;
      return { status: 'working' };
    };
    try {
      const r = await publish(c, 'p2');
      expect(r).toMatchObject({
        ok: false,
        code: 'secret',
        message: 'notes.txt holds one of your secrets. Take it out, then publish again.'
      });
      expect(JSON.stringify(r)).not.toContain(saved);
      expect(host.deploys).toHaveLength(1);
    } finally {
      await setKey('openai', null);
    }
  });

  it('sends a website with one file changed, and records the new deployment', async () => {
    const { c, dir, host } = await bound();
    const first = await publish(c, 'p1');
    if (!first.ok) throw new Error(first.message);
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/opening-hours.txt'), 'Monday to Saturday, 9 to 5.\n');
    const second = await publish(c, 'p2');
    if (!second.ok) throw new Error(second.message);
    expect(second.upToDate).toBeUndefined();
    expect(host.deploys).toHaveLength(2);
    expect(changedBetween(host.deploys[0], host.deploys[1])).toEqual(['opening-hours.txt']);
    expect(second.receipt).toMatchObject({ deployId: 'dpl_2', digest: expect.not.stringMatching(first.receipt.digest!) });
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: second.receipt } });
  });

  it('sends a change made only in the site’s code, which the project’s revision does not see', async () => {
    const { c, dir, host } = await bound();
    const first = await publish(c, 'p1');
    if (!first.ok) throw new Error(first.message);
    const revision = c.snapshot()!.revision;
    mkdirSync(join(dir, 'src/lib/shop'), { recursive: true });
    writeFileSync(join(dir, 'src/lib/shop/prices.js'), 'export const SALE = 0.2;\n');
    expect(c.snapshot()!.revision).toBe(revision);
    const second = await publish(c, 'p2');
    if (!second.ok) throw new Error(second.message);
    expect(second.upToDate).toBeUndefined();
    expect(host.deploys).toHaveLength(2);
    expect(changedBetween(host.deploys[0], host.deploys[1])).toEqual(['_app/app.js']);
  });

  it('publishes anyway when asked, as a new deployment, without asking the host what it serves', async () => {
    const { c, host } = await bound();
    // A first publish has nothing to compare with: the host is asked only what the live-site guard asks (#2656).
    const before = host.liveReads.length;
    expect(await publish(c, 'p1')).toMatchObject({ ok: true });
    const guarded = host.liveReads.length - before;
    const reads = host.liveReads.length;
    const anyway = await publish(c, 'p2', undefined, true);
    if (!anyway.ok) throw new Error(anyway.message);
    expect(anyway.upToDate).toBeUndefined();
    expect(anyway.receipt.deployId).toBe('dpl_2');
    expect(host.deploys.map((d) => !!d.force)).toEqual([false, true]);
    expect(host.liveReads.length - reads).toBe(guarded);
    // A force that is not a yes or no is refused, before anything is built.
    const builds = env.builds;
    for (const force of ['yes', 1, null])
      expect(
        await c.hostingPublish({ bindingId: ((await c.hostingBinding()) as { binding: { id: string } }).binding.id, mode: 'static', force })
      ).toMatchObject({ ok: false, code: 'invalid' });
    expect(env.builds).toBe(builds);
    // Not forced: the host already serves it.
    expect(await publish(c, 'p3', undefined, false)).toMatchObject({ ok: true, upToDate: true, receipt: { deployId: 'dpl_2' } });
    expect(host.deploys).toHaveLength(2);
  });

  it('sends the website when the host serves another deployment, none, not wholly, or cannot say which', async () => {
    const { c, host, binding } = await bound();
    const first = await publish(c, 'p1');
    if (!first.ok) throw new Error(first.message);
    const key = host.targetKey(binding);
    // Rolled back at the host, or published there from elsewhere: the deployment the receipt names is not live. The
    // author is asked first (#2656), and once they agree to replace it, it is sent.
    const elsewhere = host.deployElsewhere(binding.siteId);
    expect(await publish(c, 'p2')).toMatchObject({ ok: false, code: 'live-changed' });
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'p2b', replaceLive: elsewhere })).toMatchObject({
      ok: true,
      receipt: { deployId: 'dpl_2' }
    });
    expect(host.deploys).toHaveLength(2);
    host.live.delete(key);
    expect(await publish(c, 'p3')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_3' } });
    // Served, but not wholly as a publish leaves it (a Worker's traffic split, a paused project).
    host.live.set(key, { ...host.live.get(key)!, whole: false } as HostingLiveDeployment);
    expect(await publish(c, 'p4')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_4' } });
    // The host could not say when asked whether it still serves the last publish: the guard's reads around it answer.
    host.duringLive = onRead(2, async () => {
      throw new HostingError('failed', 'The host is down.');
    });
    expect(await publish(c, 'p5')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_5' } });
    expect(host.deploys).toHaveLength(5);
  });

  it('sends the website while a publish since was never heard to finish, and lists no version for a delivery it has no record of', async () => {
    const { c, dir, host } = await bound();
    const first = await publish(c, 'p1');
    if (!first.ok) throw new Error(first.message);
    // A publish whose outcome is unknown: the host may yet take it, whatever it serves now.
    host.duringUpload = async () => {
      c.hostingCancel('p2');
      throw new Error('socket hang up');
    };
    expect(await publish(c, 'p2', undefined, true)).toMatchObject({ ok: false, code: 'outcome-unknown' });
    host.duringUpload = null;
    // Looked at first (#2656): the host still serves the last publish, and the one that never finished may yet go live.
    expect(await c.hostingCheckLive(((await c.hostingBinding()) as { binding: { id: string } }).binding.id)).toMatchObject({
      ok: true,
      status: 'unchanged'
    });
    expect(await publish(c, 'p3')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_2' } });
    expect(host.deploys).toHaveLength(2);
    const versions = () => (c.snapshot()!.versions?.list ?? []).filter((v) => v.name.startsWith('Published to ')).length;
    expect(versions()).toBe(2);

    // The record of what was published lost: the same website is still not sent, and is no new delivery in Versions.
    rmSync(join(dir, '.siteorigin', 'publish-history.json'));
    expect(await publish(c, 'p4')).toMatchObject({ ok: true, upToDate: true });
    expect(host.deploys).toHaveLength(2);
    expect(versions()).toBe(2);
  });

  it('is called off while the host is asked what it serves, sending nothing, and says nothing of a target changed meanwhile', async () => {
    const { c, dir, host, binding } = await bound();
    const first = await publish(c, 'p1');
    if (!first.ok) throw new Error(first.message);
    // Called off while the host is asked whether it still serves the last publish, and the host never answers: nothing
    // sent, and the publish ends.
    host.duringLive = onRead(2, () => {
      c.hostingCancel('p2');
      return new Promise<void>(() => undefined);
    });
    expect(await publish(c, 'p2')).toMatchObject({ ok: false, code: 'cancelled' });
    expect(host.deploys).toHaveLength(1);

    // The target changed by hand while the host is asked (the app refuses while a publish runs): the same site, but no
    // longer the binding the publish was started for. Neither said to be up to date, nor sent.
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir };
    const replaced = { ...binding, id: `hb_${'1'.repeat(24)}`, receipt: first.receipt };
    host.duringLive = onRead(2, () => writeDeployBinding(dir, owner, replaced));
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'p3' })).toMatchObject({ ok: false, code: 'not-bound' });
    expect(host.deploys).toHaveLength(1);
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: replaced });
  });
});

describe('a contributor’s approval deployed unattended (#4341)', () => {
  type Baseline = JudgedBaseline | { reason: string };
  type Attested = { host?: PublishedAttest; hostFull?: PublishedAttest };
  /**
   * Published once from here, then changed as an approval changes it: the controller, the bound target, the fake host,
   * this app's own record of each publish (what the contributor mailbox keeps), what the publish left as its baseline,
   * and the guard the approval holds its deploy to.
   */
  async function approved() {
    const at = await bound();
    const attested: Attested = {};
    const hosting = partOf<{
      onPublished: ((s: unknown, slot: 'host' | 'hostFull', a: PublishedAttest) => Promise<void>) | null;
      publishEditorial(r: unknown, g: EditorialDeployGuard): Promise<{ ok: boolean; code?: string; message?: string }>;
    }>(at.c, 'hosting');
    hosting.onPublished = async (_s, slot, a) => void (attested[slot] = a);
    const first = await publish(at.c, 'p-first');
    if (!first.ok || !('receipt' in first)) throw new Error('not published');
    const session = () => (at.c as unknown as { session: InstanceType<typeof ProjectSession> }).session;
    const baseline = (from: Attested = attested): Promise<Baseline> =>
      partOf<{ editorialBaseline(s: unknown, bindingId: string, published: Attested): Promise<Baseline> }>(
        at.c,
        'exports'
      ).editorialBaseline(session(), at.binding.id, from);
    const before = await baseline();
    expect(before).toEqual({
      baseline: first.receipt.deployId,
      authored: expect.any(String),
      print: await printDigest(websitePrint(session().state)),
      target: {
        provider: at.binding.provider,
        accountId: at.binding.accountId,
        kind: at.binding.kind,
        siteId: at.binding.siteId,
        mode: 'static'
      },
      revision: session().revision,
      clock: ''
    });
    if ('reason' in before) throw new Error(before.reason);
    expect((await at.c.apply({ operations: [{ type: 'site.update', name: 'Bookshop & Café' }] })).ok).toBe(true);
    // Changed, the project is no longer what the target serves.
    expect(await baseline()).toEqual({ reason: 'Other changes are waiting to be published.' });
    let trusted = true;
    const guard: EditorialDeployGuard = {
      baseline: before.baseline,
      target: before.target,
      print: websitePrint(session().state),
      authored: before.authored,
      still: () => trusted
    };
    const deploy = (g: EditorialDeployGuard = guard, extra: Record<string, unknown> = {}) =>
      hosting.publishEditorial({ bindingId: at.binding.id, mode: 'static', checked: at.c.snapshot()!.revision, ...extra }, g);
    return { ...at, first, before, guard, deploy, baseline, attested, distrust: () => (trusted = false) };
  }

  it('sends the approved website over the deployment last published from here, and it becomes the next baseline', async () => {
    const { host, deploy, baseline } = await approved();
    const r = await deploy();
    expect(r).toMatchObject({ ok: true, receipt: { deployId: 'dpl_2' } });
    expect(host.deploys).toHaveLength(2);
    expect(await baseline()).toMatchObject({ baseline: 'dpl_2', authored: expect.any(String) });
  });

  it('stands only on this app’s own record of the last publish, never the project folder’s', async () => {
    const { baseline, attested, first } = await approved();
    expect(await baseline({})).toEqual({ reason: 'The site has not been published from this project yet.' });
    // A record of another site, or of another deployment at it.
    const host = attested.host!;
    expect(await baseline({ host: { ...host, target: { ...host.target, siteId: 'elsewhere' } } })).toEqual({
      reason: 'The site this grant may publish to is not the one last published.'
    });
    expect(await baseline({ host: { ...host, delivery: `${first.ok && 'receipt' in first ? first.receipt.deployId : ''}x` } })).toEqual({
      reason: 'The site was published since in a way this project has no record of.'
    });
  });

  it('is recorded only from a publish the host took, never one found up to date by the project’s own receipt', async () => {
    const at = await bound();
    const attested: Attested = {};
    partOf<{ onPublished: ((s: unknown, slot: 'host' | 'hostFull', a: PublishedAttest) => Promise<void>) | null }>(
      at.c,
      'hosting'
    ).onPublished = async (_s, slot, a) => void (attested[slot] = a);
    const first = await publish(at.c, 'p-first');
    expect(first).toMatchObject({ ok: true });
    expect(attested.host).toMatchObject({ delivery: 'dpl_1' });
    delete attested.host;
    // Nothing changed: the build is what the target serves, by the receipt in the project folder, and nothing is sent.
    expect(await publish(at.c, 'p-again', undefined, false)).toMatchObject({ ok: true, upToDate: true });
    expect(at.host.deploys).toHaveLength(1);
    expect(attested.host).toBeUndefined();
  });

  it('sends nothing when the target serves anything but that deployment', async () => {
    const { host, binding, deploy } = await approved();
    host.deployElsewhere(binding.siteId);
    expect(await deploy()).toMatchObject({
      ok: false,
      code: 'failed',
      message: 'The site at the host is not the one last published from this project.'
    });
    expect(host.deploys).toHaveLength(1);
  });

  it('sends nothing to a target other than the one last published to', async () => {
    const { host, deploy, guard } = await approved();
    expect(await deploy({ ...guard, target: { ...guard.target, siteId: 'elsewhere' } })).toMatchObject({
      ok: false,
      code: 'failed',
      message: 'The site this project is bound to is not the one last published from here.'
    });
    expect(await deploy({ ...guard, target: { ...guard.target, mode: 'full' } })).toMatchObject({ ok: false, code: 'failed' });
    expect(host.deploys).toHaveLength(1);
  });

  it('sends nothing once the owner’s trust in the approval changed', async () => {
    const { host, deploy, distrust } = await approved();
    distrust();
    expect(await deploy()).toMatchObject({
      ok: false,
      code: 'failed',
      message: 'The owner’s trust in the approval changed, so nothing was sent.'
    });
    expect(host.deploys).toHaveLength(1);
  });

  it('sends nothing built from a website other than the approved one, or from other hand-written files', async () => {
    const { host, deploy, guard, before } = await approved();
    const changed = 'The website changed beyond the approved submission while it was built, so nothing was sent.';
    // The approval as it would have been on the website last published: the capture is not it.
    const published = { ...guard, print: { ...guard.print, 'site:other': { h: 'x' } } };
    expect(await deploy(published)).toMatchObject({ ok: false, code: 'failed', message: changed });
    expect(await deploy({ ...guard, authored: `${before.authored}-edited` })).toMatchObject({
      ok: false,
      code: 'failed',
      message: changed
    });
    expect(host.deploys).toHaveLength(1);
  });

  it('is never a forced publish, a preview, one that replaces another site, or one with no checked revision', async () => {
    const { host, deploy, c, binding } = await approved();
    const refused = { ok: false, code: 'invalid', message: 'That is not a way to publish a contributor’s approval.' };
    expect(await deploy(undefined, { force: true })).toMatchObject(refused);
    expect(await deploy(undefined, { intent: { kind: 'preview' } })).toMatchObject(refused);
    expect(await deploy(undefined, { replaceLive: 'dpl_9' })).toMatchObject(refused);
    expect(await deploy(undefined, { checked: undefined })).toMatchObject(refused);
    expect(host.deploys).toHaveLength(1);
    // The guard is the main process's own: the editor's publish request carries none.
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', checked: c.snapshot()!.revision })).toMatchObject({ ok: true });
  });
});

describe('what the Publish dialog is told of Netlify (#2500)', () => {
  it('names who the token belongs to, never a name holding the token', async () => {
    const { c, host } = await site();
    const accounts = [{ id: 'team_books', name: 'Bookshop team' }];
    host.adapter.verifyToken = async () => ({ accounts, user: 'Sam Example' });
    host.adapter.listSites = async () => ({ accounts, sites: [], user: 'Sam Example' });
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true, user: 'Sam Example' });
    expect(await c.hostingListSites('netlify')).toMatchObject({ ok: true, user: 'Sam Example' });
    host.adapter.listSites = async () => ({ accounts, sites: [], user: `Sam ${TOKEN}` });
    expect(JSON.stringify(await c.hostingListSites('netlify'))).not.toContain(TOKEN);
  });

  it('asks Netlify to turn on form detection when a published page has a form for Netlify Forms, and says so only when it could not (#2991)', async () => {
    const { c, dir, host } = await bound();
    const asked: Array<boolean> = [];
    let refuse = false;
    host.duringUpload = async (request) => {
      asked.push(request.netlifyForms === true);
      if (request.netlifyForms && refuse) request.warn?.(`Turn on form detection under Forms (token ${TOKEN}).`);
    };
    const detection = (r: Awaited<ReturnType<typeof publish>>) => (r.ok ? r.warnings.filter((w) => /form detection/.test(w)) : [r.message]);
    expect(detection(await publish(c, 'without'))).toEqual([]);
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(
      join(dir, 'static/enquiry.html'),
      '<!doctype html><title>Enquiry</title><form name="enquiry" method="POST" data-netlify="true"><input name="email"></form>'
    );
    // Turned on by the adapter before the deployment: nothing for the author to do.
    expect(detection(await publish(c, 'with'))).toEqual([]);
    expect(asked).toEqual([false, true]);
    // Netlify refused it: said once, with the publish's warnings and notes, and with no secret in it.
    refuse = true;
    writeFileSync(
      join(dir, 'static/enquiry.html'),
      '<!doctype html><title>Enquiry form</title><form name="enquiry" method="POST" data-netlify="true"><input name="email"></form>'
    );
    const r = await publish(c, 'refused');
    expect(asked).toEqual([false, true, true]);
    expect(detection(r)).toEqual([expect.stringMatching(/^Turn on form detection under Forms/)]);
    expect(r.ok && r.notes.filter((n) => /form detection/.test(n.message))).toHaveLength(1);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });
});

describe('each host’s own redirect and header files (#2642)', () => {
  /**
   * A static site keeping a page's old address (/old/ to /contact/) and a file's (/brochure.pdf to /about/), and one
   * leading to a draft (/winter-preview/), which visitors never get, bound to a static target at a fake `provider`.
   * `before` changes the project's folder before it is opened.
   */
  async function boundTo(provider: 'netlify' | 'vercel' | 'cloudflare', before?: (dir: string) => void) {
    const dir = await created('host rules', () => {
      const state = createStarterState('business', 'Bookshop', false);
      state.site.baseUrl = 'https://books.example';
      return applyOperations(state, [
        { type: 'redirect.add', from: '/old/', to: '/contact/' },
        { type: 'redirect.add', from: '/brochure.pdf', to: '/about/' },
        { type: 'page.create', pageId: 'pg_winter01', title: 'Winter stock preview', route: '/winter/' },
        { type: 'page.update', pageId: 'pg_winter01', draft: true },
        { type: 'redirect.add', from: '/winter-preview/', pageId: 'pg_winter01' }
      ]).state;
    });
    before?.(dir);
    const at = await open(dir);
    const host = fakeHost({ provider });
    at.c.hostingProviders = { [provider]: host.adapter };
    expect(await at.c.hostingConnect(provider, TOKEN)).toMatchObject({ ok: true });
    const kind = provider === 'cloudflare' ? 'pages' : 'site';
    const made = await at.c.hostingCreateSite(provider, 'team_books', 'bookshop', kind);
    if (!made.ok) throw new Error(made.message);
    const set = await at.c.hostingSetBinding({
      provider,
      accountId: 'team_books',
      kind,
      siteId: made.site.id,
      siteName: 'bookshop',
      mode: 'static'
    });
    if (!set.ok || !set.binding) throw new Error('not bound');
    return { ...at, host };
  }
  /** A file of the author's own at `path`, never written by SiteOrigin Studio, which has always written one there (#3101). */
  const ownFile = (d: string, path: string, text: string) => {
    const manifestPath = join(d, 'siteorigin/generated-manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    delete manifest.files[path];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(d, path), text);
  };
  /** A file handed to the host, as text, or undefined when it was not handed over. */
  const delivered = (host: ReturnType<typeof fakeHost>, path: string) =>
    host.deploys
      .at(-1)!
      .files.find((f) => f.path === path)
      ?.bytes.toString('utf8');
  const rules = (text: string | undefined) => (text ?? '').split('\n').filter((l) => l && !l.startsWith('#'));
  /** The one _redirects Cloudflare Pages and Netlify both read (#3101), without the draft's rule. */
  const COMBINED = [
    '/old/ /contact/ 301!',
    '/brochure.pdf /about/ 301!',
    '/old/ /contact/ 301',
    '/old /contact/ 301',
    '/brochure.pdf /about/ 301'
  ];

  for (const provider of ['netlify', 'cloudflare'] as const)
    it(`publishes to ${provider} the one _redirects both hosts read, and no other host’s files (#3101)`, async () => {
      const { c, dir, host } = await boundTo(provider);
      expect(await publish(c, 'p')).toMatchObject({ ok: true });
      expect(rules(delivered(host, '_redirects'))).toEqual(COMBINED);
      expect(delivered(host, '_headers')).toContain('/_app/immutable/*\n  Cache-Control: public, max-age=31536000, immutable\n');
      // Apache's and Vercel's files stay out: this host would serve them as public files.
      expect(delivered(host, '.htaccess')).toBeUndefined();
      expect(delivered(host, 'vercel.json')).toBeUndefined();
      // The project itself keeps every host's rules, for Export files and Git publishing (the draft's too, for the preview).
      expect(rules(readFileSync(join(dir, 'static/_redirects'), 'utf8'))).toEqual(
        expect.arrayContaining([...COMBINED, '/winter-preview/ /winter/ 301'])
      );
      expect(readFileSync(join(dir, 'static/.htaccess'), 'utf8')).toContain('RedirectMatch 301 "^/old/?$" "/contact/"');
      expect(existsSync(join(dir, 'vercel.json'))).toBe(true);
    });

  it('publishes to Vercel with vercel.json at the website’s root, and no .htaccess (#3101)', async () => {
    const { c, host } = await boundTo('vercel');
    expect(await publish(c, 'p')).toMatchObject({ ok: true });
    expect(JSON.parse(delivered(host, 'vercel.json') ?? 'null')).toEqual({
      headers: [
        { source: '/_app/immutable/(.*)', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
        { source: '/(.*)', headers: BASELINE_SECURITY_HEADERS.map(([key, value]) => ({ key, value })) }
      ],
      redirects: [
        { source: '/old/', destination: '/contact/', statusCode: 301 },
        { source: '/old', destination: '/contact/', statusCode: 301 },
        { source: '/brochure.pdf', destination: '/about/', statusCode: 301 }
      ]
    });
    expect(delivered(host, '.htaccess')).toBeUndefined();
  });

  it('leaves an .htaccess of the author’s own out of a publish to Cloudflare Pages, keeping it in the project (#2643)', async () => {
    const own = 'Options -Indexes\n';
    const { c, dir, host } = await boundTo('cloudflare', (d) => ownFile(d, 'static/.htaccess', own));
    expect(await publish(c, 'p')).toMatchObject({ ok: true });
    expect(delivered(host, '.htaccess')).toBeUndefined();
    expect(readFileSync(join(dir, 'static/.htaccess'), 'utf8')).toBe(own);
  });

  it('names the bound host in an editable export’s handover, which keeps every host’s rules', async () => {
    const { c } = await boundTo('vercel');
    const r = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(r).toMatchObject({ ok: true });
    const readme = readFileSync(join(r.path!, 'README.md'), 'utf8');
    expect(readme).toContain('- Published to: Vercel, the site `bookshop`, with that host’s own redirect and caching rules\n');
    expect(readme).toContain(
      '- Redirect and caching rules in this folder, for a build of its own, are written for Cloudflare Pages, Netlify, Vercel and Apache or LiteSpeed (cPanel hosting)\n'
    );
    expect(rules(readFileSync(join(r.path!, 'static/_redirects'), 'utf8'))).toEqual(COMBINED);
    expect(existsSync(join(r.path!, 'vercel.json'))).toBe(true);
    expect(existsSync(join(r.path!, 'static/.htaccess'))).toBe(true);
  });

  it('publishes to Vercel with its rules beside a vercel.json of the author’s own, which stays theirs (#2642)', async () => {
    const own = '{ "cleanUrls": false }\n';
    const { c, dir, host } = await boundTo('vercel', (d) => ownFile(d, 'vercel.json', own));
    expect(await publish(c, 'p')).toMatchObject({ ok: true });
    const config = JSON.parse(delivered(host, 'vercel.json') ?? 'null');
    expect(config.headers).toEqual([
      { source: '/_app/immutable/(.*)', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
      { source: '/(.*)', headers: BASELINE_SECURITY_HEADERS.map(([key, value]) => ({ key, value })) }
    ]);
    expect(config.redirects).toEqual([
      { source: '/old/', destination: '/contact/', statusCode: 301 },
      { source: '/old', destination: '/contact/', statusCode: 301 },
      { source: '/brochure.pdf', destination: '/about/', statusCode: 301 }
    ]);
    expect(readFileSync(join(dir, 'vercel.json'), 'utf8')).toBe(own);
  });

  it('stops a publish to Vercel whose rules a static/vercel.json of the author’s own would take the place of, uploading nothing', async () => {
    const { c, host } = await boundTo('vercel', (d) => {
      mkdirSync(join(d, 'static'), { recursive: true });
      writeFileSync(join(d, 'static/vercel.json'), '{ "redirects": [] }\n');
    });
    expect(await publish(c, 'p')).toMatchObject({
      ok: false,
      message:
        'static/vercel.json takes the place of the redirect and caching rules SiteOrigin Studio writes for Vercel. Delete or rename it, then publish again.'
    });
    expect(host.deploys).toEqual([]);
  });

  it('stops a publish to Netlify whose rules a static/_redirects of the author’s own would take the place of, uploading nothing', async () => {
    const { c, host } = await boundTo('netlify', (d) => {
      mkdirSync(join(d, 'static'), { recursive: true });
      writeFileSync(join(d, 'static/_redirects'), '/old/ /elsewhere/ 302\n');
    });
    const r = await publish(c, 'p');
    // The project's own conflict stops it first, as it stops every export.
    expect(r).toMatchObject({ ok: false, message: 'Resolve file conflicts before exporting.' });
    expect(host.deploys).toEqual([]);
  });

  it('reads the staged _redirects as the app’s only when it is listed as generated, or waits to be with its own bytes', async () => {
    const project = temp('staged');
    const live = applyOperations(createStarterState('business', 'Bookshop', false), [
      { type: 'redirect.add', from: '/old/', to: '/contact/' }
    ]).state;
    mkdirSync(join(project, 'static'), { recursive: true });
    mkdirSync(join(project, 'siteorigin'), { recursive: true });
    const rules = generateHostRedirects(live)!;
    writeFileSync(join(project, 'static/_redirects'), rules);
    const listed = (manifest: object) => writeFileSync(join(project, 'siteorigin/generated-manifest.json'), JSON.stringify(manifest));
    const hash = createHash('sha256').update(rules).digest('hex');
    listed({ files: {} });
    expect(await hostRulesStop(project, live, 'netlify')).toBe(
      'The website has its own static/_redirects, which would take the place of the redirect rules SiteOrigin Studio writes for Netlify, so nothing was published. Delete or rename it, then publish again.'
    );
    listed({ files: {}, pending: { 'static/_redirects': 'f'.repeat(64) } });
    expect(await hostRulesStop(project, live, 'netlify')).toMatch(/has its own static\/_redirects/);
    listed({ files: {}, pending: { 'static/_redirects': hash } });
    expect(await hostRulesStop(project, live, 'netlify')).toBeNull();
    listed({ files: { 'static/_redirects': hash } });
    expect(await hostRulesStop(project, live, 'netlify')).toBeNull();
    // Vercel's go with the website, and a site keeping no old address needs none.
    listed({ files: {} });
    expect(await hostRulesStop(project, live, 'vercel')).toBeNull();
    expect(await hostRulesStop(project, createStarterState('business', 'Bookshop', false), 'netlify')).toBeNull();
    expect(await hostRulesStop(project, live, 'cloudflare')).toMatch(/writes for Cloudflare Pages/);
    // The author's own web server reads .htaccess, which an author's own takes the place of in turn (#3101).
    writeFileSync(join(project, 'static/.htaccess'), 'php_value upload_max_filesize 64M\n');
    expect(await hostRulesStop(project, live, 'web-server')).toBe(
      'The website has its own static/.htaccess, which would take the place of the redirect rules SiteOrigin Studio writes for Apache and LiteSpeed, so nothing was published. Delete or rename it (moving the lines you need into the host’s own settings), then publish again.'
    );
    // Nor when Apache's rules could hold none of the site's old addresses (unwrittenApacheRules).
    const unwritable = applyOperations(createStarterState('business', 'Bookshop', false), [
      { type: 'redirect.add', from: '/old/', to: 'https://example.com/a%2Fb' }
    ]).state;
    expect(await hostRulesStop(project, unwritable, 'web-server')).toBeNull();
    // Whatever the site's sub-path is called: only a rule counts, never a path that names one.
    expect(
      await hostRulesStop(
        project,
        applyOperations(unwritable, [{ type: 'site.update', baseUrl: 'https://example.com/RedirectMatch' }]).state,
        'web-server'
      )
    ).toBeNull();
    listed({ files: { 'static/.htaccess': 'hash' } });
    expect(await hostRulesStop(project, live, 'web-server')).toBeNull();
  });
});

describe('publishing to Cloudflare Pages through the controller (#2494)', () => {
  const CF_TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
  const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';
  /** What the app offers at Cloudflare with no full-site builder (#2524): static sites in Pages projects alone. */
  const CF_CAPABILITIES = { targets: { pages: { modes: ['static'], env: false, domains: true, rollback: true, previews: true } } };
  /** With one, as the app has by default: full sites in Workers too (#2529), whose variables are the Worker's secrets, and whose own domains are Workers custom domains (#2647). */
  const CF_FULL_CAPABILITIES = {
    targets: {
      pages: { modes: ['static'], env: false, domains: true, rollback: true, previews: true },
      worker: { modes: ['full'], env: true, domains: true }
    }
  };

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
      expect(await c.hostingStatus()).toMatchObject({
        ok: true,
        connections: expect.arrayContaining([
          {
            provider: 'cloudflare',
            available: true,
            connected: false,
            accounts: [],
            capabilities: CF_FULL_CAPABILITIES,
            browserSignIn: true
          }
        ])
      });
      c.hostingServerBuilder = null;
      expect(await c.hostingStatus()).toMatchObject({
        ok: true,
        connections: expect.arrayContaining([
          { provider: 'cloudflare', available: true, connected: false, accounts: [], capabilities: CF_CAPABILITIES, browserSignIn: true }
        ])
      });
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
      expect(await c.hostingConnect('cloudflare', CF_TOKEN)).toEqual({
        ok: true,
        connection: {
          provider: 'cloudflare',
          available: true,
          connected: true,
          accounts: [{ id: expect.stringMatching(/^hc_[0-9a-f]{24}$/), name: 'Bookshop Ltd', method: 'token' }],
          capabilities: CF_FULL_CAPABILITIES,
          browserSignIn: true
        },
        connectionId: expect.stringMatching(/^hc_[0-9a-f]{24}$/),
        accounts: [{ id: ACCOUNT, name: 'Bookshop Ltd' }]
      });
      const made = await c.hostingCreateSite('cloudflare', ACCOUNT, 'Bookshop', 'pages');
      expect(made).toEqual({
        ok: true,
        connectionId: expect.stringMatching(/^hc_/),
        site: { id: 'bookshop', name: 'bookshop', accountId: ACCOUNT, kind: 'pages', url: 'https://bookshop-7qx.pages.dev/' }
      });
      expect(await c.hostingListSites('cloudflare')).toEqual({
        ok: true,
        connectionId: expect.stringMatching(/^hc_/),
        accounts: [{ id: ACCOUNT, name: 'Bookshop Ltd' }],
        sites: [{ id: 'bookshop', name: 'bookshop', accountId: ACCOUNT, kind: 'pages', url: 'https://bookshop-7qx.pages.dev/' }]
      });
      // A Worker, for a full site, is made beside it under the same name: its own kind of target.
      cf.workerSubdomains.set(ACCOUNT, 'bookshop-team');
      expect(await c.hostingCreateSite('cloudflare', ACCOUNT, 'Bookshop', 'worker')).toEqual({
        ok: true,
        connectionId: expect.stringMatching(/^hc_/),
        site: { id: 'bookshop', name: 'bookshop', accountId: ACCOUNT, kind: 'worker', url: null }
      });
      // Listed apart from the project of the same name: each is its own kind of target.
      expect(await c.hostingListSites('cloudflare')).toMatchObject({
        ok: true,
        sites: [
          { id: 'bookshop', kind: 'pages' },
          { id: 'bookshop', kind: 'worker' }
        ]
      });
      const set = await c.hostingSetBinding({
        provider: 'cloudflare',
        accountId: ACCOUNT,
        kind: 'pages',
        siteId: 'bookshop',
        siteName: 'bookshop',
        mode: 'static'
      });
      if (!set.ok || !set.binding) throw new Error('not bound');

      const r = await publish(c, 'cf-1');
      if (!r.ok) throw new Error(r.message);
      expect(r.receipt).toMatchObject({
        url: 'https://bookshop-7qx.pages.dev/',
        kind: 'pages',
        mode: 'static',
        deployId: expect.stringMatching(/^[0-9a-f-]{36}$/)
      });
      expect(await c.hostingBinding()).toEqual({ ok: true, binding: { ...set.binding, receipt: r.receipt } });
      const [deployed] = cf.deployments;
      expect(Object.keys(deployed.manifest)).toEqual(
        expect.arrayContaining(['/index.html', '/about/index.html', '/404.html', '/robots.txt', '/sitemap.xml'])
      );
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

describe('publishing a Public website with password protected pages to Cloudflare Pages (#5516)', () => {
  const CF_TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
  const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';
  afterEach(() => vi.unstubAllGlobals());

  async function pagesOnPages() {
    env.nodes = true;
    const cf = fakeCloudflare({ token: CF_TOKEN });
    cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
    cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: 'bookshop-7qx.pages.dev' }]);
    vi.stubGlobal('fetch', cf.fetch);
    const at = await site({ pagePassword: 'harbour-pass' });
    const fresh = new Controller(() => null);
    controllers.push(fresh);
    at.c.hostingProviders = { cloudflare: fresh.hostingProviders.cloudflare! };
    expect(await at.c.hostingConnect('cloudflare', CF_TOKEN)).toMatchObject({ ok: true });
    const set = await at.c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: ACCOUNT,
      kind: 'pages',
      siteId: 'bookshop',
      siteName: 'bookshop',
      mode: 'static'
    });
    if (!set.ok || !set.binding) throw new Error('not bound');
    return { ...at, cf, binding: set.binding };
  }

  it('deploys the check of those pages alone, with the project set to fail closed', async () => {
    const { c, cf } = await pagesOnPages();
    const r = await publish(c, 'cf-pages');
    if (!r.ok) throw new Error(r.message);
    const [deployed] = cf.deployments;
    const gate = deployed.worker!.modules['_worker.js'].text;
    expect(isPagesRouteGate(gate)).toBe(true);
    expect(Object.keys(deployed.manifest)).not.toContain('/_worker.js');
    expect(cf.projects.get(ACCOUNT)![0].failOpen).toBe(false);
    expect(JSON.stringify(cf.deployments)).not.toContain('harbour-pass');
    // As Pages would run it: About asks for the password, Home is the files' own answer.
    const file = join(temp('gate'), 'worker.mjs');
    writeFileSync(file, gate);
    const worker = (await import(pathToFileURL(file).href)) as { default: { fetch: (r: Request, e: unknown) => Promise<Response> } };
    const files = { ASSETS: { fetch: async () => new Response('<h1>Page</h1>', { headers: { 'content-type': 'text/html' } }) } };
    expect((await worker.default.fetch(new Request('https://bookshop-7qx.pages.dev/about/'), files)).status).toBe(401);
    expect((await worker.default.fetch(new Request('https://bookshop-7qx.pages.dev/'), files)).status).toBe(200);
  });

  it('puts nothing live with a password changed while it was published', async () => {
    const { c, cf } = await pagesOnPages();
    let changed = false;
    let uploaded = false;
    let reads = 0;
    cf.hook = async (r) => {
      if (r.path.startsWith('/pages/assets/upsert-hashes')) uploaded = true;
      if (!changed && uploaded && r.method === 'GET' && r.path.endsWith('/pages/projects/bookshop') && ++reads === 2) {
        changed = true;
        expect((await c.apply({ operations: [{ type: 'site.update', password: await hashSitePassword('another-pass') }] })).ok).toBe(true);
      }
      return undefined;
    };
    const r = await publish(c, 'cf-rotated');
    expect(changed).toBe(true);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('password changed while it was being published') });
    expect(cf.deployments).toEqual([]);
  });

  it('puts nothing live open at a page protected while it was published', async () => {
    const { c, cf } = await pagesOnPages();
    // Nothing protected as it is built, so the website goes without a check: the first page protected meanwhile stops it.
    const about = Object.values(c.snapshot()!.state.pages).find((p) => p.route === '/about/')!;
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: about.id, passwordProtected: false }] })).ok).toBe(true);
    const contact = Object.values(c.snapshot()!.state.pages).find((p) => p.route === '/contact/')!;
    let changed = false;
    let uploaded = false;
    let reads = 0;
    cf.hook = async (r) => {
      if (r.path.startsWith('/pages/assets/upsert-hashes')) uploaded = true;
      if (!changed && uploaded && r.method === 'GET' && r.path.endsWith('/pages/projects/bookshop') && ++reads === 1) {
        changed = true;
        expect((await c.apply({ operations: [{ type: 'page.update', pageId: contact.id, passwordProtected: true }] })).ok).toBe(true);
      }
      return undefined;
    };
    const r = await publish(c, 'cf-protected-since');
    expect(changed).toBe(true);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('password protected while the website was being published') });
    expect(cf.deployments).toEqual([]);
  });

  it('makes no preview and offers no rollback while those pages ask for the password', async () => {
    const { c, cf, binding } = await pagesOnPages();
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'pv', intent: { kind: 'preview' } })).toMatchObject({
      ok: false,
      code: 'unsupported-target',
      message: expect.stringContaining('password protected pages can’t be published as a preview')
    });
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('Rolling back isn’t offered while pages are password protected')
    });
    expect(cf.deployments).toEqual([]);
  });
});

describe('publishing a password-protected website to Cloudflare Pages (#2619)', () => {
  const CF_TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
  const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';

  /** A protected site bound to a Pages project at the fake Cloudflare, whose live answers are `live`'s. */
  async function protectedOnPages(live: (cf: ReturnType<typeof fakeCloudflare>) => (url: string, init?: RequestInit) => Promise<Response>) {
    const cf = fakeCloudflare({ token: CF_TOKEN });
    cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
    cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: 'bookshop-7qx.pages.dev' }]);
    vi.stubGlobal('fetch', cf.fetch);
    const at = await site({ password: 'harbour-pass', redirect: true });
    const fresh = new Controller(() => null);
    controllers.push(fresh);
    at.c.hostingProviders = { cloudflare: fresh.hostingProviders.cloudflare! };
    at.c.hostingSmoke = { fetch: live(cf) as typeof fetch, budgetMs: 0, backoffMs: [0] };
    expect(await at.c.hostingConnect('cloudflare', CF_TOKEN)).toMatchObject({ ok: true });
    const set = await at.c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: ACCOUNT,
      kind: 'pages',
      siteId: 'bookshop',
      siteName: 'bookshop',
      mode: 'static'
    });
    if (!set.ok || !set.binding) throw new Error('not bound');
    return { ...at, cf };
  }

  /** The website as Cloudflare Pages would serve it: the password check that was deployed, in front of every request. */
  const deployedGate = (cf: ReturnType<typeof fakeCloudflare>) => {
    let gate: Promise<{ default: { fetch: (r: Request, env: unknown) => Promise<Response> } }> | null = null;
    return async (url: string, init?: RequestInit) => {
      gate ??= (async () => {
        const file = join(temp('gate'), 'worker.mjs');
        writeFileSync(file, cf.deployments.at(-1)!.worker!.modules['_worker.js'].text);
        return import(pathToFileURL(file).href);
      })();
      const files = { fetch: async () => new Response('<h1>Home</h1>', { headers: { 'content-type': 'text/html' } }) };
      return (await gate).default.fetch(new Request(url, init), { ASSETS: files });
    };
  };

  afterEach(() => vi.unstubAllGlobals());

  it('deploys the password check with the website, and checks the live site answers with the lock page', async () => {
    const { c, cf, dir } = await protectedOnPages(deployedGate);
    const r = await publish(c, 'cf-locked');
    if (!r.ok) throw new Error(r.message);
    expect(r.receipt).toMatchObject({ kind: 'pages', mode: 'static', smoke: { status: 'passed' } });
    const [deployed] = cf.deployments;
    expect(isWorkerGate(deployed.worker!.modules['_worker.js'].text)).toBe(true);
    expect(deployed.fields).toContain('_worker.bundle');
    expect(Object.keys(deployed.manifest)).not.toContain('/_worker.js');
    // The rules still go up beside it, applied to what a visitor with the password is sent.
    expect(deployed.parts._redirects).toContain('/old/');
    // The project now keeps the site locked once the account's free requests run out.
    expect(cf.projects.get(ACCOUNT)![0].failOpen).toBe(false);
    // The live check takes the site's own password, and no other.
    const live = deployedGate(cf);
    const unlock = (password: string) =>
      live('https://bookshop-7qx.pages.dev/_siteorigin/unlock', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ next: '/about/', password }).toString(),
        redirect: 'manual'
      });
    expect((await unlock('not-it')).status).toBe(401);
    const right = await unlock('harbour-pass');
    expect(right.status).toBe(303);
    expect(right.headers.get('location')).toBe('/about/');
    // The password itself never leaves the computer, nor is it in the project.
    expect(JSON.stringify(cf.deployments)).not.toContain('harbour-pass');
    expect(holds(dir, 'harbour-pass')).toEqual([]);
  });

  it('puts nothing live with a password changed while it was published', async () => {
    const { c, cf } = await protectedOnPages(deployedGate);
    let changed = false;
    let uploaded = false;
    let reads = 0;
    cf.hook = async (r) => {
      if (r.path.startsWith('/pages/assets/upsert-hashes')) uploaded = true;
      // Changed as the last thing is read before the deployment, once every file is up: the project is read twice then
      // (whether it still fails closed, and what it serves), and the password is looked at only after both.
      if (!changed && uploaded && r.method === 'GET' && r.path.endsWith('/pages/projects/bookshop') && ++reads === 2) {
        changed = true;
        expect((await c.apply({ operations: [{ type: 'site.update', password: await hashSitePassword('another-pass') }] })).ok).toBe(true);
      }
      return undefined;
    };
    // Held until the new password is in, as an author typing it during the upload would be.
    const r = await publish(c, 'cf-rotated');
    expect(changed).toBe(true);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('password changed while it was being published') });
    expect(cf.deployments).toEqual([]);
  });

  it('says so when the live site does not answer with the lock page', async () => {
    const open = () => async () => new Response('<h1>Home</h1>', { status: 200, headers: { 'content-type': 'text/html' } });
    const { c } = await protectedOnPages(open);
    const r = await publish(c, 'cf-open');
    expect(r).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      message: expect.stringContaining('answered HTTP 200 instead of HTTP 401 and the lock page'),
      receipt: { smoke: { status: 'failed' } }
    });
    // Kept as it went live: published, and not seen to ask for the password.
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: { mode: 'static', smoke: { status: 'failed' } } } });
  });

  it('publishes nothing to a host that doesn’t run the check, unless its own protection is confirmed (#2620)', async () => {
    const { c, host } = await bound({ password: 'harbour-pass' });
    expect(await publish(c, 'nf-locked')).toMatchObject({
      ok: false,
      code: 'unsupported-target',
      message: expect.stringContaining('only Netlify’s own protection can check a password for this website, so nothing was published')
    });
    expect(host.deploys).toEqual([]);
  });
});

describe('publishing a static website’s built-in forms to Cloudflare Pages (#5509)', () => {
  const CF_TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
  const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';
  const ACTION = 'src/lib/siteorigin/runtime/builtin-form.js';

  /** A static site of a developer's choice, with a built-in contact form, bound to a Pages project at the fake Cloudflare. */
  async function formsOnPages(password?: string) {
    const cf = fakeCloudflare({ token: CF_TOKEN });
    cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
    cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: 'bookshop-7qx.pages.dev' }]);
    vi.stubGlobal('fetch', cf.fetch);
    const at = await site({ builtinForm: true, ...(password ? { password } : {}) });
    const fresh = new Controller(() => null);
    controllers.push(fresh);
    at.c.hostingProviders = { cloudflare: fresh.hostingProviders.cloudflare! };
    // Live, the worker that was deployed answers every request, in front of the files.
    const live = async (url: string, init?: RequestInit) => {
      const file = join(temp('pages-worker'), 'worker.mjs');
      writeFileSync(file, cf.deployments.at(-1)!.worker!.modules['_worker.js'].text);
      const worker = (await import(pathToFileURL(file).href)) as { default: { fetch: (r: Request, env: unknown) => Promise<Response> } };
      const files = { fetch: async () => new Response('<h1>Home</h1>', { headers: { 'content-type': 'text/html' } }) };
      return worker.default.fetch(new Request(url, init), { ASSETS: files });
    };
    at.c.hostingSmoke = { fetch: live as typeof fetch, budgetMs: 0, backoffMs: [0] };
    expect((await at.c.apply({ operations: [{ type: 'site.update', deployTarget: 'static' }] })).ok).toBe(true);
    await updateSettings({ developerMode: true });
    expect(await at.c.hostingConnect('cloudflare', CF_TOKEN)).toMatchObject({ ok: true });
    const set = await at.c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: ACCOUNT,
      kind: 'pages',
      siteId: 'bookshop',
      siteName: 'bookshop',
      mode: 'static'
    });
    if (!set.ok || !set.binding) throw new Error('not bound');
    // The form's action as the copy is built: the handler's address.
    const actions: string[] = [];
    env.duringBuild = async () => {
      const action = readFileSync(join(env.buildDir, ACTION), 'utf8');
      actions.push(action);
      // Listed in the copy's manifest as it is, so the copy's record of what was generated stays true.
      const listed = (
        JSON.parse(readFileSync(join(env.buildDir, 'siteorigin/generated-manifest.json'), 'utf8')) as { files: Record<string, string> }
      ).files[ACTION];
      if (listed !== createHash('sha256').update(action).digest('hex')) actions.push('unlisted');
    };
    return { ...at, cf, actions };
  }

  afterEach(async () => {
    vi.unstubAllGlobals();
    await updateSettings({ developerMode: false });
  });

  it('builds the forms to send to the handler, and deploys it with routes that send only its address to it', async () => {
    const { c, cf, actions, dir } = await formsOnPages();
    // The project itself has no server, so its own copy of the form sends nowhere.
    expect(readFileSync(join(dir, ACTION), 'utf8')).toBe(builtinFormRuntimeJs(false));
    const r = await publish(c, 'cf-forms');
    if (!r.ok) throw new Error(r.message);
    expect(actions).toEqual([builtinFormRuntimeJs(true)]);
    const [deployed] = cf.deployments;
    expect(isPagesFormWorker(deployed.worker!.modules['_worker.js'].text)).toBe(true);
    expect(deployed.parts['_routes.json']).toBe(pagesFormRoutesJson(''));
    expect(Object.keys(deployed.manifest)).not.toContain('/_worker.js');
    expect(Object.keys(deployed.manifest)).not.toContain('/_routes.json');
    // The project is left as it was: Pages runs the worker for the handler's address alone.
    expect(cf.projects.get(ACCOUNT)![0].failOpen).not.toBe(false);
    // Where messages go is the Pages project's to say, and the form is not said to send nowhere.
    const said = (r.notes ?? []).map((n) => n.message).join('\n');
    expect(said).toContain('Variables and Secrets');
    expect(said).not.toContain('not connected to a form service');
    expect(readFileSync(join(dir, ACTION), 'utf8')).toBe(builtinFormRuntimeJs(false));
  });

  it('puts the handler inside a protected website’s password check, with no routes around it', async () => {
    const { c, cf, actions } = await formsOnPages('harbour-pass');
    const r = await publish(c, 'cf-forms-locked');
    if (!r.ok) throw new Error(r.message);
    expect(actions).toEqual([builtinFormRuntimeJs(true)]);
    const [deployed] = cf.deployments;
    const gate = deployed.worker!.modules['_worker.js'].text;
    expect(isWorkerGate(gate)).toBe(true);
    expect(gate).toContain('const FORM_PATH = "/api/siteorigin/forms";');
    expect(deployed.fields).not.toContain('_routes.json');
    expect(cf.projects.get(ACCOUNT)![0].failOpen).toBe(false);
  });
});

describe('the kinds of target a token may not use (#2530)', () => {
  it('are passed on with each account, only kinds the host has, so the editor can say which permission to add', async () => {
    const { c } = await site();
    const host = fakeHost({ provider: 'cloudflare' });
    c.hostingProviders = {
      cloudflare: {
        ...host.adapter,
        listSites: async () => ({
          accounts: [
            { id: 'acc-1', name: 'Studio', denied: ['worker'] },
            { id: 'acc-2', name: 'Agency', denied: ['pages', 'site', 'bucket'] },
            { id: 'acc-3', name: 'Shop', denied: [] },
            { id: 'acc-4', name: 'Odd', denied: 'worker' },
            { id: 'acc-5', name: 'Subdomain', workersSubdomain: 'studio-team' },
            { id: 'acc-6', name: 'Bad subdomain', workersSubdomain: 7 }
          ] as never,
          sites: []
        })
      }
    };
    expect(await c.hostingConnect('cloudflare', TOKEN)).toMatchObject({ ok: true });
    expect(await c.hostingListSites('cloudflare')).toEqual({
      ok: true,
      connectionId: expect.stringMatching(/^hc_[0-9a-f]{24}$/),
      accounts: [
        { id: 'acc-1', name: 'Studio', denied: ['worker'] },
        { id: 'acc-2', name: 'Agency', denied: ['pages'] },
        { id: 'acc-3', name: 'Shop' },
        { id: 'acc-4', name: 'Odd' },
        { id: 'acc-5', name: 'Subdomain', workersSubdomain: 'studio-team' },
        { id: 'acc-6', name: 'Bad subdomain' }
      ],
      sites: []
    });
  });
});

describe('publishing a full site (#2522, #2524)', () => {
  /** A server site under /venue, connected to a fake `provider` with a target made for a full site, and bound to it. */
  async function boundAt(
    provider: 'netlify' | 'vercel' | 'cloudflare',
    opts: { redirect?: boolean; builder?: ReturnType<typeof fixtureServerBuilder>; live?: ReturnType<typeof fakeLiveSite> } = {}
  ) {
    const at = await site({ node: true, base: '/venue', ...(opts.redirect ? { redirect: true } : {}) });
    const host = fakeHost({ provider });
    at.c.hostingProviders = { [provider]: host.adapter };
    if (opts.builder) at.c.hostingServerBuilder = opts.builder;
    const live = opts.live ?? at.live;
    at.c.hostingSmoke = { fetch: live.fetch, budgetMs: 0, backoffMs: [0] };
    expect(await at.c.hostingConnect(provider, TOKEN)).toMatchObject({ ok: true });
    const kind = provider === 'cloudflare' ? 'worker' : 'site';
    const made = await at.c.hostingCreateSite(provider, 'team_books', 'bookshop', kind);
    if (!made.ok) throw new Error(made.message);
    const set = await at.c.hostingSetBinding({
      provider,
      accountId: 'team_books',
      kind,
      siteId: made.site.id,
      siteName: 'bookshop',
      mode: 'full'
    });
    if (!set.ok || !set.binding) throw new Error('not bound');
    return { ...at, host, live, binding: set.binding, builder: (opts.builder ?? at.builder) as ReturnType<typeof fixtureServerBuilder> };
  }

  /** What each host's adapter writes, as the runner is handed it: each part's folder, its entries and its files. */
  const LAYOUTS = {
    netlify: {
      assets: 'build',
      server: {
        dir: '.netlify/v1',
        entries: ['functions/sveltekit-render.mjs'],
        files: ['functions/sveltekit-render.mjs', 'server/chunks/api.js', 'server/index.js', 'serverless.js']
      },
      config: { dir: '.netlify/v1', files: ['config.json'] },
      extraAssets: [] as string[]
    },
    vercel: {
      assets: 'static',
      server: {
        dir: 'functions',
        entries: ['![-]/catchall.func/index.js'],
        files: ['![-]/catchall.func/index.js', '![-]/catchall.func/server/chunks/api.js', '![-]/catchall.func/server/index.js']
      },
      config: { dir: '', files: ['config.json', 'functions/![-]/catchall.func/.vc-config.json'] },
      extraAssets: [] as string[]
    },
    cloudflare: {
      assets: '.svelte-kit/cloudflare/client',
      server: { dir: '.svelte-kit/cloudflare/worker', entries: ['index.js'], files: ['index.js', 'server.js', 'server/chunks/api.js'] },
      config: { dir: '', files: ['.svelte-kit/cloudflare/worker/wrangler.json', '.wrangler/deploy/config.json'] },
      extraAssets: ['.assetsignore', '_headers']
    }
  } as const;

  it('stops a full publish whose build carries an .htaccess of the author’s own, which the host would serve as a public file, uploading nothing (#2643)', async () => {
    const { c, dir, host } = await boundAt('netlify');
    writeFileSync(join(dir, 'static/.htaccess'), 'Options -Indexes\n');
    expect(await publish(c, 'full-htaccess')).toMatchObject({
      ok: false,
      message:
        'The website has its own static/.htaccess, which only Apache and LiteSpeed read and Netlify would serve as a public file, so nothing was published. Delete it or move it out of static/, then publish again.'
    });
    expect(host.servers).toEqual([]);
    expect(host.deploys).toEqual([]);
  });

  it('adds the host’s build tools before the first full build, said as their own stage, and stops before the build when they can’t be added (#3820)', async () => {
    const { c, host, builder, progress } = await boundAt('vercel');
    const asked: Array<{ provider: string; signal: boolean }> = [];
    let answer: string | null = null;
    vi.spyOn(c, 'ensureHostTools').mockImplementation(async (_s, provider, opts) => {
      asked.push({ provider, signal: !!opts?.signal });
      opts?.onSetup?.();
      return answer;
    });
    const stagesOf = (id: string) =>
      progress
        .filter((p) => p.id === id)
        .map((p) => p.stage)
        .filter((st, i, all) => st !== all[i - 1]);
    answer = 'The build tools for Vercel couldn’t be downloaded (ENOTFOUND). Check the internet connection, then publish again.';
    expect(await publish(c, 'offline')).toMatchObject({ ok: false, code: 'build-failed', message: answer });
    expect(asked).toEqual([{ provider: 'vercel', signal: true }]);
    expect(stagesOf('offline')).toEqual(['prepare', 'tools']);
    expect(builder.calls).toEqual([]);
    expect(host.servers).toEqual([]);
    // Publishing again retries: once they are there, the build goes on from copying the project.
    answer = null;
    const r = await publish(c, 'again');
    if (!r.ok) throw new Error(r.message);
    expect(stagesOf('again').slice(0, 4)).toEqual(['prepare', 'tools', 'prepare', 'build']);
    expect(builder.calls).toEqual([{ provider: 'vercel', projectDir: expect.any(String) }]);
  });

  it('asks for no host’s build tools for a static site', async () => {
    const { c } = await bound();
    const spy = vi.spyOn(c, 'ensureHostTools');
    const r = await publish(c, 'static');
    if (!r.ok) throw new Error(r.message);
    expect(spy).not.toHaveBeenCalled();
  });

  for (const provider of ['netlify', 'vercel', 'cloudflare'] as const) {
    it(`builds the server site with ${provider}’s adapter, checks it, hands over its assets, server code and configuration with their digests, checks it live, and keeps its receipt`, async () => {
      const { c, dir, host, builder, live, progress, sent, binding } = await boundAt(provider);
      const revision = c.snapshot()!.revision;
      const r = await publish(c, 'full-1');
      if (!r.ok) throw new Error(r.message);
      expect(r).toMatchObject({
        ok: true,
        receiptSaved: true,
        receipt: { url: host.sites[0].url, revision, deployId: 'dpl_1', kind: binding.kind, mode: 'full' }
      });

      // Built with the host's adapter in the staged copy, never by the website export's own build, and never uploaded as plain files.
      expect(builder.calls).toEqual([{ provider, projectDir: expect.any(String) }]);
      expect(builder.calls[0].projectDir.startsWith(dir)).toBe(false);
      expect(env.builds).toBe(0);
      expect(host.deploys).toEqual([]);
      expect(host.servers).toHaveLength(1);
      const [deploy] = host.servers;
      const layout = LAYOUTS[provider];
      expect(deploy).toMatchObject({ token: TOKEN, kind: binding.kind, siteId: binding.siteId, provider });
      // Every page under the site's sub-path, with SvelteKit's client files, and nothing of Vite's own.
      const assets = deploy.assets.files.map((f) => f.path);
      const pages = Object.values(c.snapshot()!.state.pages).map((p) =>
        p.route === '/' ? 'venue/index.html' : `venue${p.route}index.html`
      );
      expect(deploy.assets.dir).toBe(layout.assets);
      expect(assets).toEqual(expect.arrayContaining([...pages, 'venue/404.html', 'venue/_app/immutable/app.js', ...layout.extraAssets]));
      expect(assets.some((f) => f.includes('.vite'))).toBe(false);
      expect(deploy.server).toMatchObject({ dir: layout.server.dir, entries: layout.server.entries });
      expect(deploy.server.files.map((f) => f.path)).toEqual(layout.server.files);
      expect(deploy.config).toMatchObject({ dir: layout.config.dir });
      expect(deploy.config.files.map((f) => f.path)).toEqual(layout.config.files);
      for (const f of [...deploy.assets.files, ...deploy.server.files, ...deploy.config.files]) {
        expect(f.size).toBe(f.bytes.length);
        expect(f.sha256).toBe(createHash('sha256').update(f.bytes).digest('hex'));
        expect(f.sha1).toBe(createHash('sha1').update(f.bytes).digest('hex'));
      }
      // Vercel's link for the endpoint's route is gone, and its route leads to the one function that runs it.
      if (provider === 'vercel') {
        const routes = JSON.parse(deploy.config.files.find((f) => f.path === 'config.json')!.bytes.toString()).routes as Array<{
          src?: string;
          dest?: string;
        }>;
        expect(routes.filter((r) => r.dest).map((r) => r.dest)).toEqual(['/![-]/catchall', '/![-]/catchall']);
      }
      // Wrangler's local values for the Worker's variables never go out.
      expect(JSON.stringify(host.servers)).not.toContain('local-only-value');

      // Checked where it now runs: its home page, and an address it does not have; nothing else to ask of this site.
      expect(r.receipt.smoke).toEqual({
        status: 'passed',
        checks: [
          { kind: 'page', result: 'passed', path: '/venue/' },
          { kind: 'not-found', result: 'passed', path: expect.stringMatching(/^\/venue\/siteorigin-check-[0-9a-f]{12}\/$/) },
          { kind: 'redirect', result: 'skipped' },
          { kind: 'endpoint', result: 'skipped' }
        ]
      });
      expect(live.requests).toEqual(['/venue/', r.receipt.smoke!.checks[1].path]);

      // prepare → build → verify → upload → smoke → finalize, each carrying the run's ID; the upload counts every part's files.
      expect(progress.every((p) => p.id === 'full-1')).toBe(true);
      expect(progress.map((p) => p.stage).filter((st, i, all) => st !== all[i - 1])).toEqual([
        'prepare',
        'build',
        'verify',
        'upload',
        'smoke',
        'finalize'
      ]);
      const total = deploy.assets.files.length + deploy.server.files.length + deploy.config.files.length;
      expect(progress.filter((p) => p.stage === 'upload').at(-1)).toEqual({ id: 'full-1', stage: 'upload', done: total, total });

      expect(await c.hostingBinding()).toEqual({ ok: true, binding: { ...binding, receipt: r.receipt } });
      expect(holds(dir, TOKEN)).toEqual([]);
      expect(JSON.stringify([r, sent])).not.toContain(TOKEN);
      expect(stagingLeft()).toEqual([]);
    });
  }

  it('stops on a host’s build that fails a check, before anything is uploaded, as a Node.js export would', async () => {
    const remove = (rel: string) => (projectDir: string) => rmSync(join(projectDir, rel), { force: true });
    const sites: Partial<Record<'netlify' | 'vercel' | 'cloudflare', Awaited<ReturnType<typeof boundAt>>>> = {};
    for (const [label, provider, setup, expected] of [
      [
        'a build that failed',
        'netlify',
        { builder: fixtureServerBuilder({ fail: 'Could not resolve "node:fs" imported by src/routes/api/+server.ts' }) },
        { message: expect.stringContaining('build failed'), details: expect.stringContaining('Could not resolve "node:fs"') }
      ],
      ...(['vercel', 'netlify', 'cloudflare'] as const).map(
        (provider) =>
          [
            `a page SvelteKit prerendered that ${provider}’s build does not serve`,
            provider,
            {
              builder: fixtureServerBuilder({
                after: remove(
                  `${{ vercel: '.vercel/output/static', netlify: 'build', cloudflare: '.svelte-kit/cloudflare/client' }[provider]}/venue/about/index.html`
                )
              })
            },
            {
              message: `The website’s build for ${{ vercel: 'Vercel', netlify: 'Netlify', cloudflare: 'Cloudflare Workers' }[provider]} is missing about/index.html, which SvelteKit built for visitors, so it was not published. Publish again.`
            }
          ] as const
      ),
      [
        'a client file SvelteKit built that the host would not serve',
        'netlify',
        { builder: fixtureServerBuilder({ after: remove('build/venue/_app/immutable/app.js') }) },
        {
          message:
            'The website’s build for Netlify is missing _app/immutable/app.js, which SvelteKit built for visitors, so it was not published. Publish again.'
        }
      ],
      [
        'a page the build did not make',
        'vercel',
        {
          builder: fixtureServerBuilder({
            after: (d) =>
              ['.svelte-kit/output/prerendered/pages/about/index.html', '.vercel/output/static/venue/about/index.html'].forEach((f) =>
                rmSync(join(d, f), { force: true })
              )
          })
        },
        { message: 'The build is missing /about/.' }
      ],
      [
        'editor-only code in its server code',
        'cloudflare',
        { builder: fixtureServerBuilder({ serverCode: "export const bridge = 'siteorigin-bridge';\n" }) },
        { message: 'Editor-only code was found in the build. Export aborted.' }
      ],
      [
        'a Vercel function linked from outside its build',
        'vercel',
        {
          builder: fixtureServerBuilder({
            after: (d) => {
              const outside = temp('outside-function');
              mkdirSync(join(outside, 'elsewhere.func'));
              rmSync(join(d, '.vercel/output/functions/api/hello.func'));
              symlinkSync(join(outside, 'elsewhere.func'), join(d, '.vercel/output/functions/api/hello.func'));
            }
          })
        },
        { message: expect.stringContaining('functions/api/hello.func, which does not lead to one of its functions') }
      ],
      [
        'a Worker whose configuration names other assets',
        'cloudflare',
        {
          builder: fixtureServerBuilder({
            after: (d) =>
              writeFileSync(
                join(d, '.svelte-kit/cloudflare/worker/wrangler.json'),
                JSON.stringify({ main: 'index.js', assets: { directory: '../elsewhere' } })
              )
          })
        },
        { message: expect.stringContaining('does not name the Worker and its assets') }
      ],
      [
        'Netlify’s configuration missing',
        'netlify',
        { builder: fixtureServerBuilder({ after: remove('.netlify/v1/config.json') }) },
        { message: expect.stringContaining('no .netlify/v1/config.json') }
      ]
    ] as const) {
      // One project for each host, its build swapped for each case: a build that stops leaves the project as it was.
      const at = (sites[provider] ??= await boundAt(provider));
      const { c, host, live, binding } = at;
      c.hostingServerBuilder = setup.builder;
      const r = await publish(c, 'p');
      expect(r, label).toMatchObject({ ok: false, code: 'build-failed', ...expected });
      expect(host.servers, label).toEqual([]);
      expect(host.deploys, label).toEqual([]);
      expect(live.requests, label).toEqual([]);
      expect(await c.hostingBinding(), label).toEqual({ ok: true, binding });
    }
    expect(stagingLeft()).toEqual([]);
  }, 120_000);

  it('stops on a file of the site’s own in static/ at a page’s address, which the host’s build cannot tell from the page', async () => {
    const { c, dir, host } = await boundAt('netlify');
    mkdirSync(join(dir, 'static/about'), { recursive: true });
    writeFileSync(join(dir, 'static/about/index.html'), '<p>An old page of mine</p>');
    expect(await publish(c, 'p')).toMatchObject({
      ok: false,
      code: 'build-failed',
      message:
        'The website has its own file about/index.html in static/, at /about/, the address of a page, so the host would serve only one of them. Remove or rename the file, then export again.'
    });
    expect(host.servers).toEqual([]);
  });

  it('stops on a file of the site’s own in static/ that the host would serve at an old address in place of its redirect', async () => {
    const { c, dir, host } = await boundAt('cloudflare', { redirect: true });
    writeFileSync(join(dir, 'static/old.html'), '<p>The old page</p>');
    expect(await publish(c, 'p')).toMatchObject({
      ok: false,
      code: 'build-failed',
      message:
        'The build has a page at /old/, an old address the website’s server code should answer with a permanent redirect. Remove what puts the page there, then export again.'
    });
    expect(host.servers).toEqual([]);
  });

  it('checks an old address and an endpoint at the host too, and says on the receipt when the live site does not answer as it should', async () => {
    const answers = new Map<string, () => Response>();
    const live = fakeLiveSite(
      (path) => answers.get(path)?.() ?? (path.includes('/siteorigin-check-') ? new Response('', { status: 404 }) : live.page())
    );
    const { c, dir, host } = await boundAt('vercel', { redirect: true, live });
    mkdirSync(join(dir, 'src/routes/api/hello'), { recursive: true });
    writeFileSync(
      join(dir, 'src/routes/api/hello/+server.js'),
      "import { json } from '@sveltejs/kit';\nexport const prerender = false;\nexport function GET() {\n\treturn json({ ok: true });\n}\n"
    );
    answers.set('/venue/old/', () => new Response(null, { status: 301, headers: { location: '/venue/contact/' } }));
    answers.set('/venue/api/hello', () => Response.json({ ok: true }));
    const passed = await publish(c, 'p1');
    if (!passed.ok) throw new Error(passed.message);
    expect(passed.receipt.smoke).toMatchObject({
      status: 'passed',
      checks: [
        { kind: 'page', result: 'passed' },
        { kind: 'not-found', result: 'passed' },
        { kind: 'redirect', result: 'passed', path: '/venue/old/' },
        { kind: 'endpoint', result: 'passed', path: '/venue/api/hello' }
      ]
    });

    // The host answers the old address with the page, and the endpoint not at all: live, recorded, and not a success.
    // (The same site again, so published anyway: else the host already serves it.)
    answers.set('/venue/old/', () => live.page());
    answers.set('/venue/api/hello', () => new Response('Not found', { status: 404 }));
    const failed = await publish(c, 'p2', undefined, true);
    expect(failed).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      message: expect.stringMatching(
        /^The old address \/venue\/old\/ answered HTTP 200 instead of a permanent redirect to where it leads now; the API endpoint at \/venue\/api\/hello answered HTTP 404 during the check\. Open the live site\. If it still isn’t right, check it at .+, then publish again\.$/
      ),
      receiptSaved: true,
      receipt: { deployId: 'dpl_2', mode: 'full', smoke: { status: 'failed' } }
    });
    if (failed.ok || failed.code !== 'smoke-failed') throw new Error('not a failed check');
    expect(failed.receipt.smoke!.checks.filter((x) => x.result === 'failed')).toEqual([
      { kind: 'redirect', result: 'failed', path: '/venue/old/', answer: 'HTTP 200' },
      { kind: 'endpoint', result: 'failed', path: '/venue/api/hello', answer: 'HTTP 404' }
    ]);
    // The host has it: the receipt is the new deployment's, with its check.
    expect(host.servers).toHaveLength(2);
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: failed.receipt } });
    // And so it is what is live now, with a version of its own (#2649).
    expect(c.snapshot()!.publishStatus).toMatchObject({ state: 'live', publishedAt: failed.receipt.publishedAt });
    expect(c.snapshot()!.versions!.list.filter((v) => v.name.startsWith('Published to Vercel, '))).toHaveLength(2);
  });

  it('checks a full site at the address visitors use, and keeps that address when closed during the check', async () => {
    let close: () => void = () => {};
    const asked: string[] = [];
    const live = fakeLiveSite();
    const { c, dir, host } = await boundAt('netlify', { live });
    c.hostingProviders = { netlify: { ...host.adapter, readProductionUrl: async () => 'https://visitors.example/' } };
    c.hostingSmoke = {
      budgetMs: 0,
      backoffMs: [0],
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        asked.push(String(input));
        close();
        return live.fetch(input, init);
      }) as typeof fetch
    };
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir };
    let closing: Promise<unknown> | null = null;
    close = () => void (closing ??= c.close());
    await publish(c, 'p', 'full');
    await closing;
    expect(asked[0]).toContain('https://visitors.example/');
    expect((await readDeployBinding(dir, owner, 'full'))?.receipt).toMatchObject({
      url: 'https://visitors.example/',
      smoke: { status: 'interrupted' }
    });
  });

  it('sends nothing for a full site the host serves as built, once its check there passed, and sends it again after a check that failed', async () => {
    const passing = await boundAt('netlify');
    const first = await publish(passing.c, 'p1');
    if (!first.ok) throw new Error(first.message);
    expect(first.receipt.smoke?.status).toBe('passed');
    expect(await publish(passing.c, 'p2')).toEqual(expect.objectContaining({ ok: true, upToDate: true, receipt: first.receipt }));
    // Built and checked again before it was compared, as every publish is.
    expect(passing.host.servers).toHaveLength(1);

    // A deployment never seen to answer as it should is no publish to stand on: the same site is sent again.
    const failing = await boundAt('netlify', { live: fakeLiveSite(() => new Response('Down', { status: 503 })) });
    expect(await publish(failing.c, 'p1')).toMatchObject({ ok: false, code: 'smoke-failed' });
    expect(await publish(failing.c, 'p2')).toMatchObject({ ok: false, code: 'smoke-failed', receipt: { deployId: 'dpl_2' } });
    expect(failing.host.servers).toHaveLength(2);
  });

  it('settles with the check interrupted when the project closes while the live site is checked', async () => {
    let asked!: () => void;
    const reached = new Promise<void>((r) => (asked = r));
    // A host that never answers until the request is called off.
    const live = fakeLiveSite(
      (_path, init) =>
        new Promise<Response>((_resolve, reject) => {
          asked();
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        })
    );
    const { c, dir, host } = await boundAt('netlify', { live });
    c.hostingSmoke = { fetch: live.fetch, budgetMs: 60_000, attemptMs: 60_000 };
    const run = publish(c, 'p');
    await reached;
    // Too late to call off: the host has it.
    expect(c.hostingCancel('p')).toBe('too-late');
    await c.close();
    const r = await run;
    expect(r).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      message: expect.stringContaining('closed before the live site could be checked'),
      receipt: { deployId: 'dpl_1', smoke: { status: 'interrupted', checks: [] } },
      receiptSaved: true
    });
    expect(host.servers).toHaveLength(1);
    // Opened again, the project knows what went live, kept as the host confirmed it, before it was checked.
    const again = await open(dir);
    expect(await again.c.hostingBinding()).toMatchObject({
      ok: true,
      binding: { receipt: { deployId: 'dpl_1', mode: 'full', smoke: { status: 'interrupted', checks: [] } } }
    });
  });

  it('still checks a full site the host confirmed although the publish was called off just before', async () => {
    const { c, host, live } = await boundAt('netlify');
    const site = host.sites[0];
    // The host takes the deployment whatever is asked meanwhile, as one may once the upload is done.
    c.hostingProviders = {
      netlify: {
        ...host.adapter,
        deployServer: async () => {
          expect(c.hostingCancel('p')).toBe('requested');
          return { deployId: 'dpl_late', url: site.url! };
        }
      }
    };
    const r = await publish(c, 'p');
    expect(r).toMatchObject({ ok: true, receipt: { deployId: 'dpl_late', smoke: { status: 'passed' } } });
    expect(live.requests).toHaveLength(2);
  });

  it('ends the check within its budget when the live site never answers, and keeps the deployment’s receipt', async () => {
    const live = fakeLiveSite(
      (_path, init) =>
        new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        )
    );
    const { c } = await boundAt('netlify', { live });
    c.hostingSmoke = { fetch: live.fetch, budgetMs: 50, attemptMs: 100, backoffMs: [10] };
    const began = Date.now();
    const r = await publish(c, 'p');
    // Each kind of request is asked once with its own time, and none again once the budget is spent.
    expect(Date.now() - began).toBeLessThan(10_000);
    expect(r).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      receiptSaved: true,
      receipt: {
        smoke: {
          status: 'failed',
          checks: [
            { kind: 'page', result: 'failed', answer: 'no answer' },
            { kind: 'not-found', result: 'failed', answer: 'no answer' },
            { kind: 'redirect', result: 'skipped' },
            { kind: 'endpoint', result: 'skipped' }
          ]
        }
      }
    });
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: { smoke: { status: 'failed' } } } });
  }, 30_000);

  it('asks a public static site on Netlify for its page alone, as a visitor would (#2815)', async () => {
    const { c, live } = await bound();
    const r = await publish(c, 's');
    if (!r.ok) throw new Error(r.message);
    expect(r.receipt.smoke).toEqual({ status: 'passed', checks: [{ kind: 'page', result: 'passed', path: '/' }] });
    expect(live.requests).toEqual(['/']);
  });

  it('checks no public static site at another host', async () => {
    const live = fakeLiveSite();
    const at = await open(await siteDir(), fakeHost({ provider: 'vercel' }), fixtureServerBuilder(), live);
    at.c.hostingProviders = { vercel: at.host.adapter };
    expect(await at.c.hostingConnect('vercel', TOKEN)).toMatchObject({ ok: true });
    const made = await at.c.hostingCreateSite('vercel', 'team_books', 'bookshop');
    if (!made.ok) throw new Error(made.message);
    expect(
      await at.c.hostingSetBinding({
        provider: 'vercel',
        accountId: 'team_books',
        kind: 'site',
        siteId: made.site.id,
        siteName: made.site.name,
        mode: 'static'
      })
    ).toMatchObject({ ok: true });
    const r = await publish(at.c, 's');
    if (!r.ok) throw new Error(r.message);
    expect(r.receipt.smoke).toBeUndefined();
    expect(live.requests).toEqual([]);
  });

  it('says who the target is open to, asked about the target shown (#2815)', async () => {
    const { c, host, binding } = await bound();
    // A host that cannot say is not known, never a warning.
    expect(await c.hostingVisitorAccess('static', binding.id)).toEqual({ ok: true, access: 'unknown' });
    let access: unknown = 'team';
    const asked: unknown[][] = [];
    c.hostingProviders = {
      netlify: { ...host.adapter, visitorAccess: async (token, target) => (asked.push([token, target]), access as 'team') }
    };
    expect(await c.hostingVisitorAccess('static', binding.id)).toEqual({ ok: true, access: 'team' });
    expect(asked).toEqual([[TOKEN, { accountId: 'team_books', kind: 'site', siteId: binding.siteId }]]);
    // Only the target the editor shows, the way it publishes: another is asked about by its own ID.
    expect(await c.hostingVisitorAccess('static', 'hb_000000000000000000000000')).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await c.hostingVisitorAccess('full', binding.id)).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await c.hostingVisitorAccess('server', binding.id)).toMatchObject({ ok: false, code: 'invalid' });
    expect(asked).toHaveLength(1);
    // Anything else the host says is not known; a refusal is said as the host's.
    access = 'members';
    expect(await c.hostingVisitorAccess('static', binding.id)).toEqual({ ok: true, access: 'unknown' });
    c.hostingProviders = {
      netlify: {
        ...host.adapter,
        visitorAccess: async () => Promise.reject(new HostingError('auth-rejected', 'The host refused the token.'))
      }
    };
    expect(await c.hostingVisitorAccess('static', binding.id)).toMatchObject({ ok: false, code: 'auth-rejected' });
  });

  it('says a static Netlify site whose visitors are asked to sign in is not live, and why, and sends it again (#2815)', async () => {
    const live = fakeLiveSite(
      () => new Response('', { status: 401, headers: { location: 'https://app.netlify.com/edge-access?site=bookshop' } })
    );
    const at = await open(await siteDir(), fakeHost(), fixtureServerBuilder(), live);
    expect(await at.c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    const made = await at.c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    if (!made.ok) throw new Error(made.message);
    expect(await at.c.hostingSetBinding(netlifySite(made.site.id, made.site.name, 'static'))).toMatchObject({ ok: true });
    const r = await publish(at.c, 's');
    expect(r).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      receiptSaved: true,
      receipt: { smoke: { status: 'failed', checks: [{ kind: 'page', result: 'failed', answer: 'a sign-in to the host' }] } }
    });
    if (r.ok || !('receipt' in r)) throw new Error('not checked');
    expect(r.message).toMatch(/Visitors can’t see it: Netlify asks them to sign in instead of showing the website/);
    expect(r.message).toMatch(/private to your Netlify team.*Make it public/);
    expect(r.message).not.toMatch(/is live/);
    // The same website again: nothing is sent, and visitors are asked again, still turned away.
    const sent = at.host.deploys.length;
    const still = await publish(at.c, 's2');
    expect(still).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      upToDate: true,
      receiptSaved: true,
      receipt: { deployId: r.receipt.deployId, smoke: { status: 'failed' } }
    });
    expect(at.host.deploys.length).toBe(sent);
    // Made public at Netlify: asked again, without sending it again, it is up to date and checked.
    at.c.hostingSmoke = { fetch: fakeLiveSite().fetch, budgetMs: 0, backoffMs: [0] };
    const again = await publish(at.c, 's3');
    if (!again.ok) throw new Error(again.message);
    expect(again).toMatchObject({
      upToDate: true,
      receipt: { deployId: r.receipt.deployId, smoke: { status: 'passed', checks: [{ kind: 'page', result: 'passed', path: '/' }] } }
    });
    expect(at.host.deploys.length).toBe(sent);
    expect(((await at.c.hostingBinding()) as { binding: { receipt: { smoke: unknown } } }).binding.receipt.smoke).toEqual({
      status: 'passed',
      checks: [{ kind: 'page', result: 'passed', path: '/' }]
    });
  });

  it('calls off asking visitors again, saying nothing is up to date and keeping the receipt (#2815)', async () => {
    const { c, host } = await bound();
    const first = await publish(c, 's');
    if (!first.ok) throw new Error(first.message);
    let asking = () => {};
    c.hostingSmoke = {
      fetch: ((_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          asking();
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        })) as typeof fetch,
      budgetMs: 0,
      backoffMs: [0]
    };
    const asked = new Promise<void>((resolve) => (asking = resolve));
    // What the host has is the first publish's version (#4216).
    const live = () => c.snapshot()!.publishStatus?.liveVersion;
    const before = live();
    expect(before).toMatchObject({ by: 'host', id: expect.any(String) });
    const run = publish(c, 's2');
    await asked;
    expect(c.hostingCancel('s2')).toBe('requested');
    expect(await run).toMatchObject({ ok: false, code: 'cancelled' });
    expect(host.deploys).toHaveLength(1);
    expect(((await c.hostingBinding()) as { binding: { receipt: unknown } }).binding.receipt).toEqual(first.receipt);
    // Nothing was sent, so it still is, and the editor is told so without waiting for another look.
    expect(live()).toEqual(before);
  });

  it('asks visitors again when the website is up to date, saying a site made private since (#2815)', async () => {
    const { c, host, live } = await bound();
    const first = await publish(c, 's');
    if (!first.ok) throw new Error(first.message);
    expect(live.requests).toEqual(['/']);
    c.hostingSmoke = { fetch: fakeLiveSite(() => new Response('', { status: 401 })).fetch, budgetMs: 0, backoffMs: [0] };
    const sent = host.deploys.length;
    const again = await publish(c, 's2');
    expect(again).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      upToDate: true,
      receipt: { deployId: first.receipt.deployId, smoke: { status: 'failed' } }
    });
    // Kept, so the dialog says it again once the result is gone.
    expect(((await c.hostingBinding()) as { binding: { receipt: { smoke: { status: string } } } }).binding.receipt.smoke.status).toBe(
      'failed'
    );
    if (again.ok || !('message' in again)) throw new Error('not checked');
    expect(again.message).toMatch(/private to your Netlify team/);
    expect(host.deploys.length).toBe(sent);
  });

  it('offers a full site only where the host’s adapter and the app can take one', async () => {
    const { c, host } = await site({ node: true });
    const caps = async () =>
      ((await c.hostingStatus()) as { connections: Array<{ provider: string; capabilities: unknown }> }).connections.find(
        (x) => x.provider === 'netlify'
      )!.capabilities;
    expect(await caps()).toEqual({ targets: { site: { modes: ['static', 'full'], env: true, domains: true } } });
    // An adapter claiming more than it has: no deployServer, no full site; no listEnv or setEnv, no variables.
    c.hostingProviders = { netlify: { ...host.adapter, deployServer: undefined } };
    expect(await caps()).toEqual({ targets: { site: { modes: ['static'], env: false, domains: true } } });
    c.hostingProviders = { netlify: { ...host.adapter, setEnv: undefined } };
    expect(await caps()).toEqual({ targets: { site: { modes: ['static', 'full'], env: false, domains: true } } });
    // Kinds or ways the provider's targets cannot take are never offered, whatever the adapter claims.
    c.hostingProviders = {
      netlify: {
        ...host.adapter,
        capabilities: {
          targets: { site: { modes: ['full', 'static'], env: true, domains: true }, worker: { modes: ['full'], env: true, domains: true } }
        }
      }
    };
    expect(await caps()).toEqual({ targets: { site: { modes: ['static', 'full'], env: true, domains: true } } });
    // No builder for a full site yet: static only.
    c.hostingProviders = { netlify: host.adapter };
    c.hostingServerBuilder = null;
    expect(await caps()).toEqual({ targets: { site: { modes: ['static'], env: false, domains: true } } });
  });

  it('offers the author’s own domains only where the adapter claims them and has every domain method (#2644)', async () => {
    const { c, host } = await site();
    const caps = async () =>
      (
        (await c.hostingStatus()) as {
          connections: Array<{ provider: string; capabilities: { targets: { site?: { domains: boolean } } } }>;
        }
      ).connections.find((x) => x.provider === 'netlify')!.capabilities.targets.site?.domains;
    expect(await caps()).toBe(true);
    // A static site's target takes them as well as a full site's.
    c.hostingProviders = { netlify: { ...host.adapter, capabilities: STATIC_ONLY_CAPABILITIES } };
    expect(await caps()).toBe(true);
    // Not claimed, or claimed without one of the four methods: none.
    c.hostingProviders = {
      netlify: { ...host.adapter, capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: false } } } }
    };
    expect(await caps()).toBe(false);
    for (const m of ['addDomain', 'listDomains', 'getDomain', 'removeDomain'] as const) {
      c.hostingProviders = { netlify: { ...host.adapter, [m]: undefined } };
      expect(await caps(), m).toBe(false);
    }
    // A claim that is not `true` is no claim, and a method that is not a function is none.
    c.hostingProviders = {
      netlify: {
        ...host.adapter,
        capabilities: { targets: { site: { modes: ['static'], env: false, domains: 'yes' as unknown as boolean } } }
      }
    };
    expect(await caps()).toBe(false);
    c.hostingProviders = { netlify: { ...host.adapter, getDomain: {} as never } };
    expect(await caps()).toBe(false);
  });

  it('offers domains on each kind of target by its own claim', async () => {
    const { c } = await site();
    const cf = fakeHost({
      provider: 'cloudflare',
      capabilities: {
        targets: { pages: { modes: ['static'], env: false, domains: true }, worker: { modes: ['full'], env: true, domains: false } }
      }
    });
    c.hostingProviders = { cloudflare: cf.adapter };
    const targets = (
      (await c.hostingStatus()) as {
        connections: Array<{ provider: string; capabilities: { targets: Record<string, { domains: boolean }> } }>;
      }
    ).connections.find((x) => x.provider === 'cloudflare')!.capabilities.targets;
    expect([targets.pages?.domains, targets.worker?.domains]).toEqual([true, false]);
  });

  it('refuses a full site the website, the target or the host cannot take, with a clear message, before anything is built', async () => {
    // A static website is published as a static site.
    const flat = await bound({ mode: 'full' });
    expect(await publish(flat.c, 'p', 'full')).toEqual({
      ok: false,
      code: 'unsupported-target',
      message: expect.stringContaining('set to be a static website'),
      warnings: []
    });
    await flat.c.close();

    // A target chosen for a static site is never sent a full site, even by its ID: the full site has none until chosen.
    const node = await bound({ node: true, mode: 'static' });
    expect(await publish(node.c, 'p', 'full')).toEqual({
      ok: false,
      code: 'not-bound',
      message: 'Choose where this project publishes with a server first.',
      warnings: []
    });
    // Chosen again for a full site, the same Netlify site is a new target, with nothing known of it, beside the static site's.
    const again = await node.c.hostingSetBinding(netlifySite('site-1', 'bookshop', 'full'));
    expect(again).toMatchObject({ ok: true, binding: { siteId: 'site-1', mode: 'full', receipt: null } });
    expect((again as { binding: { id: string } }).binding.id).not.toBe(node.binding.id);
    expect(await node.c.hostingBinding('static')).toEqual({ ok: true, binding: node.binding });
    // The static site's target, by its ID, is still not the full site's.
    expect(await node.c.hostingPublish({ bindingId: node.binding.id, mode: 'full', id: 'p2' })).toMatchObject({
      ok: false,
      code: 'not-bound'
    });

    // A host whose adapter takes static sites only.
    node.c.hostingProviders = { netlify: { ...node.host.adapter, capabilities: STATIC_ONLY_CAPABILITIES } };
    expect(await publish(node.c, 'p')).toEqual({
      ok: false,
      code: 'unsupported-target',
      message: expect.stringContaining('This host cannot publish a site with a server to a site from the app yet'),
      warnings: []
    });
    // A host the app has no builder for yet.
    node.c.hostingProviders = { netlify: node.host.adapter };
    node.c.hostingServerBuilder = null;
    expect(await publish(node.c, 'p')).toMatchObject({
      ok: false,
      code: 'unavailable',
      message: expect.stringContaining('site with a server is not available yet')
    });
    expect(node.builder.calls).toEqual([]);
    expect(node.host.servers).toEqual([]);
    expect(node.host.deploys).toEqual([]);

    // A kind of target that cannot take the way of publishing is never chosen: a Cloudflare Pages project for a full site.
    expect(
      await node.c.hostingSetBinding({
        provider: 'cloudflare',
        accountId: 'acc',
        kind: 'pages',
        siteId: 'pg-1',
        siteName: 'bookshop',
        mode: 'full'
      })
    ).toMatchObject({ ok: false, code: 'unsupported-target', message: expect.stringContaining('takes a static site only') });
    expect(
      await node.c.hostingSetBinding({
        provider: 'cloudflare',
        accountId: 'acc',
        kind: 'site',
        siteId: 'pg-1',
        siteName: 'bookshop',
        mode: 'full'
      })
    ).toMatchObject({ ok: false, code: 'invalid' });
    const cloudflare = fakeHost({ provider: 'cloudflare' });
    node.c.hostingServerBuilder = node.builder;
    node.c.hostingProviders = { netlify: node.host.adapter, cloudflare: cloudflare.adapter };
    // Nor one at a host with no connection to publish with.
    expect(
      await node.c.hostingSetBinding({
        provider: 'cloudflare',
        accountId: 'acc',
        kind: 'worker',
        siteId: 'w-1',
        siteName: 'bookshop',
        mode: 'full'
      })
    ).toMatchObject({ ok: false, code: 'not-connected' });
    expect(await node.c.hostingConnect('cloudflare', TOKEN)).toMatchObject({ ok: true });
    const worker = await node.c.hostingCreateSite('cloudflare', 'acc', 'bookshop', 'worker');
    if (!worker.ok) throw new Error(worker.message);
    expect(
      await node.c.hostingSetBinding({
        provider: 'cloudflare',
        accountId: 'acc',
        kind: 'worker',
        siteId: worker.site.id,
        siteName: 'bookshop',
        mode: 'full'
      })
    ).toMatchObject({ ok: true, binding: { kind: 'worker', mode: 'full' } });
    expect(env.builds).toBe(0);
  });

  it('builds a web server’s full site to hold its own packages, and stops on one that can’t be bundled, named, uploading nothing (#3338)', async () => {
    const c = new Controller(() => null);
    env.asked = [];
    const signal = new AbortController().signal;
    for (const provider of ['web-server', 'vercel'] as const)
      await c.hostingServerBuilder!({ projectDir: temp('asked'), provider, signal, buildDay: '2026-03-10' });
    // Each built for the day its staged archives were made for (#4227).
    expect(env.asked).toEqual([
      { bundlePackages: true, buildDay: '2026-03-10' },
      { host: 'vercel', buildDay: '2026-03-10' }
    ]);

    const message = unbundledMessage(new Map([['better-sqlite3', 'native']]));
    const failing = await bound({ node: true });
    // As the build worker reports it.
    failing.c.hostingServerBuilder = async () => ({
      ok: false,
      error: 'Build failed with 1 error',
      failure: { message: 'Build failed with 1 error', cause: { message, code: UNBUNDLED_PACKAGE } },
      logs: [],
      exited: true
    });
    const r = await publish(failing.c, 'p');
    expect(r).toMatchObject({ ok: false, code: 'build-failed', message });
    expect(message).toContain('“better-sqlite3” is, or needs, a native addon');
    expect(failing.host.servers).toEqual([]);
    expect(stagingLeft()).toEqual([]);
  });

  it('stops on a host’s build that failed, or holds a secret in its server code, uploading nothing', async () => {
    const failing = await bound({ node: true });
    failing.c.hostingServerBuilder = fixtureServerBuilder({ fail: 'Could not resolve "node:fs" imported by src/routes/api/+server.ts' });
    expect(await publish(failing.c, 'p')).toMatchObject({ ok: false, code: 'build-failed' });
    expect(failing.host.servers).toEqual([]);
    await failing.c.close();

    const leaking = await bound({ node: true });
    leaking.c.hostingServerBuilder = fixtureServerBuilder({ serverCode: `export const key = "${TOKEN}";\n` });
    const r = await publish(leaking.c, 'p');
    expect(r).toEqual({
      ok: false,
      code: 'secret',
      message: '.netlify/v1/server/chunks/api.js holds one of your secrets. Take it out, then publish again.',
      warnings: []
    });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(leaking.host.servers).toEqual([]);
    expect(stagingLeft()).toEqual([]);
  });

  it('hands the runner no build that was made for another host, leads out of itself, or lists a file twice', async () => {
    /** A small full-site build in its own staged project: its pages, server code and configuration, each part in a folder. */
    const staged = (): { build: StagedServerBuild; within: string } => {
      const within = temp('staged');
      const root = join(within, '.host-build');
      const write = (rel: string, text: string) => {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        writeFileSync(join(root, rel), text);
      };
      write('static/index.html', '<!doctype html><html><body><main id="main"><h1>Bookshop</h1></main></body></html>');
      write('static/_app/immutable/app.js', 'export const start = () => {};\n');
      write('functions/index.js', "export { handler } from './chunks/api.js';\n");
      write('functions/chunks/api.js', 'export const handler = () => new Response(JSON.stringify({ ok: true }));\n');
      write('config/routes.json', JSON.stringify({ version: 1, routes: [{ src: '/api/*', dest: 'functions/index.js' }] }));
      return {
        within,
        build: {
          provider: 'netlify',
          root,
          assets: { dir: 'static', files: ['_app/immutable/app.js', 'index.html'] },
          server: { dir: 'functions', entries: ['index.js'], files: ['chunks/api.js', 'index.js'] },
          config: { dir: 'config', files: ['routes.json'] }
        }
      };
    };
    const host = fakeHost();
    const made = await host.adapter.createSite(TOKEN, { accountId: 'team_books', name: 'bookshop', kind: 'site' });
    const deploy = (build: StagedServerBuild, within: string) =>
      deployBuilt({
        root: build.root,
        server: { build, within, kind: 'site' },
        adapter: host.adapter,
        token: TOKEN,
        accountId: 'team_books',
        siteId: made.id,
        secrets: [],
        signal: new AbortController().signal,
        stage: () => undefined
      });
    // As it is, it goes out.
    const fine = staged();
    expect(await deploy(fine.build, fine.within)).toMatchObject({ ok: true, files: 5 });
    for (const [label, change, expected] of [
      [
        'another host',
        (b: StagedServerBuild) => ({ ...b, provider: 'vercel' }),
        { code: 'failed', message: expect.stringContaining('built for another host') }
      ],
      [
        'an entry that is not its own',
        (b: StagedServerBuild) => ({ ...b, server: { ...b.server, entries: ['missing.js'] } }),
        { code: 'failed', message: expect.stringContaining('could not be read') }
      ],
      [
        'an entry list with a hole',
        (b: StagedServerBuild) => ({ ...b, server: { ...b.server, entries: new Array<string>(1) } }),
        { code: 'failed', message: expect.stringContaining('could not be read') }
      ],
      [
        'server code listed as an asset under another case',
        (b: StagedServerBuild) => ({
          ...b,
          assets: { dir: '', files: [...b.assets.files.map((f) => `static/${f}`), 'Functions/index.js'] }
        }),
        { code: 'failed', message: expect.stringContaining('twice') }
      ],
      [
        'server code listed as an asset under a letter with two lower-case forms',
        (b: StagedServerBuild) => ({
          ...b,
          server: { ...b.server, files: [...b.server.files, 'ς.js'] },
          assets: { dir: '', files: [...b.assets.files.map((f) => `static/${f}`), 'functions/Σ.js'] }
        }),
        { code: 'failed', message: expect.stringContaining('twice') }
      ],
      [
        'a file among the kept build tools, spelled in capitals',
        (b: StagedServerBuild) => ({ ...b, root: dirname(b.root), server: { ...b.server, dir: 'Node_Modules/.cache/host' } }),
        { code: 'failed', message: expect.stringContaining('could not be read') }
      ],
      [
        'server code listed as an asset too',
        (b: StagedServerBuild) => ({
          ...b,
          assets: { dir: '', files: [...b.assets.files.map((f) => `static/${f}`), 'functions/index.js'] }
        }),
        { code: 'failed', message: expect.stringContaining('lists functions/index.js twice') }
      ],
      [
        'a root reached through a link',
        (b: StagedServerBuild) => {
          const outside = temp('outside-build');
          cpSync(b.root, join(outside, 'build'), { recursive: true });
          symlinkSync(outside, join(dirname(b.root), 'output'));
          return { ...b, root: join(dirname(b.root), 'output', 'build') };
        },
        { code: 'failed', message: expect.stringContaining('a folder on the way to it, which is not a plain folder') }
      ],
      [
        'a file among the kept build tools',
        (b: StagedServerBuild) => ({ ...b, root: dirname(b.root), server: { ...b.server, dir: 'node_modules/.cache/host' } }),
        { code: 'failed', message: expect.stringContaining('could not be read') }
      ],
      [
        'a path out of its part',
        (b: StagedServerBuild) => ({ ...b, config: { dir: 'config', files: ['../functions/index.js'] } }),
        { code: 'failed', message: expect.stringContaining('could not be read') }
      ],
      [
        'a link',
        (b: StagedServerBuild) => {
          symlinkSync(join(b.root, 'functions'), join(b.root, 'linked'));
          return { ...b, server: { ...b.server, dir: 'linked' } };
        },
        { code: 'failed', message: expect.stringContaining('linked, which is not a plain folder') }
      ]
    ] as const) {
      const { build, within } = staged();
      const r = await deploy(change(build) as StagedServerBuild, within);
      expect(r, label).toMatchObject({ ok: false, ...expected });
    }
    expect(host.servers).toHaveLength(1);
  });

  it('publishes a full site to a Cloudflare Worker, never a Pages project, and refuses one where the adapter takes Pages alone', async () => {
    const { c } = await site({ node: true });
    const cf = fakeHost({ provider: 'cloudflare' });
    c.hostingProviders = { cloudflare: cf.adapter };
    expect(await c.hostingConnect('cloudflare', TOKEN)).toMatchObject({ ok: true, connection: { capabilities: CLOUDFLARE_CAPABILITIES } });
    // Both kinds are Cloudflare's: which one is made is named.
    expect(await c.hostingCreateSite('cloudflare', 'team_books', 'bookshop')).toMatchObject({ ok: false, code: 'invalid' });
    const pages = await c.hostingCreateSite('cloudflare', 'team_books', 'bookshop', 'pages');
    const worker = await c.hostingCreateSite('cloudflare', 'team_books', 'bookshop', 'worker');
    if (!pages.ok || !worker.ok) throw new Error('not made');
    expect(worker.site).toEqual({
      id: 'site-2',
      name: 'bookshop',
      accountId: 'team_books',
      kind: 'worker',
      url: 'https://bookshop.workers.dev/'
    });
    expect(await c.hostingListSites('cloudflare')).toMatchObject({
      ok: true,
      sites: [
        { id: 'site-1', kind: 'pages' },
        { id: 'site-2', kind: 'worker' }
      ]
    });
    const set = await c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: 'team_books',
      kind: 'worker',
      siteId: worker.site.id,
      siteName: 'bookshop',
      mode: 'full'
    });
    if (!set.ok || !set.binding) throw new Error('not bound');
    const r = await publish(c, 'cf');
    expect(r).toMatchObject({ ok: true, receipt: { url: 'https://bookshop.workers.dev/', kind: 'worker', mode: 'full' } });
    expect(cf.servers.map((d) => ({ accountId: d.accountId, kind: d.kind, siteId: d.siteId, provider: d.provider }))).toEqual([
      { accountId: 'team_books', kind: 'worker', siteId: 'site-2', provider: 'cloudflare' }
    ]);
    expect(cf.deploys).toEqual([]);

    // An adapter that takes Pages projects alone: the Worker is refused before anything is built or sent.
    c.hostingProviders = {
      cloudflare: { ...cf.adapter, capabilities: { targets: { pages: { modes: ['static'], env: false, domains: true } } } }
    };
    const builds = (c.hostingServerBuilder as ReturnType<typeof fixtureServerBuilder>).calls.length;
    expect(await publish(c, 'cf2')).toMatchObject({
      ok: false,
      code: 'unsupported-target',
      message: expect.stringContaining('a site with a server to a worker')
    });
    expect((c.hostingServerBuilder as ReturnType<typeof fixtureServerBuilder>).calls.length).toBe(builds);
    expect(cf.servers).toHaveLength(1);
    expect(cf.deploys).toEqual([]);
  });

  it('publishes a password-protected full site to a Cloudflare Worker with the check in front of its files (#2619)', async () => {
    const { c } = await site({ node: true, password: 'harbour-pass' });
    const cf = fakeHost({ provider: 'cloudflare' });
    c.hostingProviders = { cloudflare: cf.adapter };
    const lock = (await import('../../src/main/password-gate')).LOCK_HEADERS;
    // Live, every address answers with the lock page, as the check does.
    c.hostingSmoke = {
      fetch: fakeLiveSite(
        () => new Response('<main class="so-holding so-lock"><input type="password"></main>', { status: 401, headers: lock })
      ).fetch,
      budgetMs: 0,
      backoffMs: [0]
    };
    expect(await c.hostingConnect('cloudflare', TOKEN)).toMatchObject({ ok: true });
    const worker = await c.hostingCreateSite('cloudflare', 'team_books', 'bookshop', 'worker');
    if (!worker.ok) throw new Error('not made');
    expect(
      await c.hostingSetBinding({
        provider: 'cloudflare',
        accountId: 'team_books',
        kind: 'worker',
        siteId: worker.site.id,
        siteName: 'bookshop',
        mode: 'full'
      })
    ).toMatchObject({ ok: true });
    const r = await publish(c, 'cf-locked');
    expect(r).toMatchObject({ ok: true, receipt: { kind: 'worker', mode: 'full', smoke: { status: 'passed' } } });
    const [sent] = cf.servers;
    expect(sent.passwordGate).toBe(true);
    const text = (path: string) => sent.server.files.find((f) => f.path === path)?.bytes.toString('utf8') ?? '';
    expect(isWorkerGate(text('index.js'))).toBe(true);
    expect(text('siteorigin-site.js')).toContain('respond');
    const wrangler = JSON.parse(sent.config.files.find((f) => f.path.endsWith('wrangler.json'))!.bytes.toString('utf8'));
    expect(wrangler.assets.run_worker_first).toBe(true);
    for (const f of [...sent.server.files, ...sent.assets.files, ...sent.config.files])
      expect([f.path, f.bytes.includes('harbour-pass')]).toEqual([f.path, false]);
  });

  it('uploads nothing when the full site’s target is replaced while the server is built', async () => {
    const { c, dir, host, binding } = await bound({ node: true });
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir };
    // Another site, chosen by hand for the full site under the same ID: not the target the full site was confirmed for.
    c.hostingServerBuilder = fixtureServerBuilder({
      during: async () => writeDeployBinding(dir, owner, { ...binding, siteId: 'site-9', siteName: 'other' })
    });
    expect(await publish(c, 'p', 'full')).toMatchObject({
      ok: false,
      code: 'not-bound',
      message: expect.stringContaining('nothing was uploaded')
    });
    expect(host.servers).toEqual([]);
  });

  it('keeps a Cloudflare Pages project and a Worker bound apart, each publish recorded on its own target (#2530)', async () => {
    const { c, dir, host, binding: worker } = await boundAt('cloudflare');
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir };
    expect(worker).toMatchObject({ kind: 'worker', mode: 'full' });
    const pagesSite = await c.hostingCreateSite('cloudflare', 'team_books', 'bookshop', 'pages');
    if (!pagesSite.ok) throw new Error(pagesSite.message);
    const pages = await c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: 'team_books',
      kind: 'pages',
      siteId: pagesSite.site.id,
      siteName: 'bookshop',
      mode: 'static'
    });
    if (!pages.ok || !pages.binding) throw new Error('not bound');
    // Choosing the static site's Pages project leaves the full site's Worker as it was.
    expect(await c.hostingBinding('full')).toEqual({ ok: true, binding: worker });
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: worker });

    // The static site's Pages project chosen again (another, by hand) while the full site is built: the Worker still gets it.
    const other = { ...pages.binding, id: 'hb_eeeeeeeeeeeeeeeeeeeeeeee', siteName: 'bookshop-renamed' };
    c.hostingServerBuilder = fixtureServerBuilder({ during: async () => writeDeployBinding(dir, owner, other) });
    const r = await publish(c, 'cf-full');
    if (!r.ok) throw new Error(r.message);
    expect(host.servers).toHaveLength(1);
    expect(host.servers[0]).toMatchObject({ kind: 'worker', siteId: worker.siteId });
    expect(host.deploys).toEqual([]);
    expect(r.receipt).toMatchObject({ kind: 'worker', mode: 'full' });
    // The receipt is the Worker's alone; the Pages project chosen meanwhile is kept, with none.
    expect(await c.hostingBinding('full')).toEqual({ ok: true, binding: { ...worker, receipt: r.receipt } });
    expect(await c.hostingBinding('static')).toEqual({ ok: true, binding: other });
    // What went out is recorded for the Worker's own slot: the Pages project's record is not written over (#2649).
    const history = JSON.parse(readFileSync(join(dir, '.siteorigin', 'publish-history.json'), 'utf8'));
    expect(history.hostFull).toMatchObject({ bindingId: worker.id, delivery: r.receipt.deployId });
    expect(history.host).toBeUndefined();

    // A full site never goes to the Pages project, even by its ID.
    expect(await c.hostingPublish({ bindingId: other.id, mode: 'full', id: 'cf-2' })).toMatchObject({ ok: false, code: 'not-bound' });
    // Forgetting where the project publishes forgets both.
    expect(await c.hostingSetBinding(null)).toEqual({ ok: true, binding: null });
    expect(await c.hostingBinding('static')).toEqual({ ok: true, binding: null });
    expect(await c.hostingBinding('full')).toEqual({ ok: true, binding: null });
  });

  it('counts the deployment a Worker makes as a secret is set as its own, and still asks about one made at Cloudflare since (#2868)', async () => {
    const { c, dir, host, binding } = await boundAt('cloudflare');
    writeFileSync(join(dir, 'src/env-names.json'), JSON.stringify(['SEARCH_KEY']));
    // As Cloudflare does: the live version deployed again with each secret set, which the adapter names only when the
    // Worker served one of the project's own just before.
    const setEnv = host.adapter.setEnv!;
    let made = 0;
    host.adapter.setEnv = async (token, target, name, value, signal, owned) => {
      const was = host.live.get(host.targetKey(target))?.deployId;
      await setEnv(token, target, name, value, signal);
      const redeployed = host.deployElsewhere(target.siteId, `secret_${++made}`, new Date().toISOString());
      return was && owned?.includes(was) ? { redeployed } : undefined;
    };
    const setSecret = (value: string) => c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'entered', value });

    const first = await publish(c, 'p1', 'full');
    if (!first.ok) throw new Error(first.message);
    expect(await setSecret('one')).toMatchObject({ ok: true });
    // Kept with the publish's receipt, which still names the publish.
    expect(await readDeployBinding(dir, { projectId: c.snapshot()!.state.manifest.projectId, dir }, 'full')).toMatchObject({
      receipt: { deployId: first.receipt.deployId, envDeployId: 'secret_1' }
    });
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'unchanged', live: { deployId: 'secret_1' } });
    // A second secret is the Worker deployed again from the first's.
    expect(await setSecret('two')).toMatchObject({ ok: true });
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'unchanged', live: { deployId: 'secret_2' } });
    const second = await publish(c, 'p2', 'full');
    expect(second).toMatchObject({ ok: true });
    if (!second.ok) throw new Error(second.message);
    expect(second.receipt.envDeployId).toBeUndefined();

    // A rollback at Cloudflare after the secret is set is still asked about, by Check what's live and the next publish.
    expect(await setSecret('three')).toMatchObject({ ok: true });
    const rollback = host.deployElsewhere(binding.siteId, 'rollback_1');
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'other', live: { deployId: rollback } });
    expect(await publish(c, 'p3', 'full')).toMatchObject({ ok: false, code: 'live-changed', live: { deployId: rollback } });
    // So is one the adapter could not name as the secret's own: the Worker served something else just before.
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'full', id: 'p4', replaceLive: rollback })).toMatchObject({ ok: true });
    host.deployElsewhere(binding.siteId, 'elsewhere_2');
    expect(await setSecret('four')).toMatchObject({ ok: true });
    expect(await publish(c, 'p5', 'full')).toMatchObject({ ok: false, code: 'live-changed', live: { deployId: 'secret_4' } });

    // Recorded only on the record it was told about: a receipt kept meanwhile (another publish's) is left as it is.
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir };
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'full', id: 'p6', replaceLive: 'secret_4' })).toMatchObject({ ok: true });
    const kept = (await readDeployBinding(dir, owner, 'full'))!;
    const meanwhile = { ...kept, receipt: { ...kept.receipt!, deployId: 'dpl_meanwhile' } };
    host.adapter.setEnv = async (token, target, name, value, signal, owned) => {
      await setEnv(token, target, name, value, signal, owned);
      await writeDeployBinding(dir, owner, meanwhile);
      return { redeployed: 'secret_late' };
    };
    expect(await setSecret('five')).toMatchObject({ ok: true });
    expect(await readDeployBinding(dir, owner, 'full')).toEqual(meanwhile);
    // Nor is a deployment the host names by the value just set, or by the token.
    await writeDeployBinding(dir, owner, kept);
    for (const named of ['secret-value-6', TOKEN]) {
      host.adapter.setEnv = async (token, target, name, value, signal) => {
        await setEnv(token, target, name, value, signal);
        return { redeployed: named };
      };
      expect(await setSecret('secret-value-6')).toMatchObject({ ok: true });
      expect(await readDeployBinding(dir, owner, 'full')).toEqual(kept);
    }
  });

  it('counts the deployment a Worker makes as a secret is removed as its own (#2868, #3202)', async () => {
    const { c, dir, host, binding } = await boundAt('cloudflare');
    writeFileSync(join(dir, 'src/env-names.json'), JSON.stringify(['SEARCH_KEY']));
    const removeEnv = host.adapter.removeEnv!;
    host.adapter.removeEnv = async (token, target, name, signal, owned) => {
      const was = host.live.get(host.targetKey(target))?.deployId;
      await removeEnv(token, target, name, signal);
      const redeployed = host.deployElsewhere(target.siteId, 'removed_1', new Date().toISOString());
      return was && owned?.includes(was) ? { redeployed } : undefined;
    };
    const first = await publish(c, 'p1', 'full');
    if (!first.ok) throw new Error(first.message);
    expect(await c.hostingRemoveEnv({ bindingId: binding.id, name: 'SEARCH_KEY' })).toMatchObject({ ok: true });
    expect(await readDeployBinding(dir, { projectId: c.snapshot()!.state.manifest.projectId, dir }, 'full')).toMatchObject({
      receipt: { deployId: first.receipt.deployId, envDeployId: 'removed_1' }
    });
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'unchanged', live: { deployId: 'removed_1' } });
  });

  it('counts the deployment a secret set before the first publish makes as what the author agreed to replace (#2868)', async () => {
    const at = await site({ node: true });
    const host = fakeHost({ provider: 'cloudflare' });
    at.c.hostingProviders = { cloudflare: host.adapter };
    at.c.hostingSmoke = { fetch: at.live.fetch, budgetMs: 0, backoffMs: [0] };
    expect(await at.c.hostingConnect('cloudflare', TOKEN)).toMatchObject({ ok: true });
    const worker = await at.c.hostingCreateSite('cloudflare', 'team_books', 'bookshop', 'worker');
    if (!worker.ok) throw new Error(worker.message);
    // The Worker runs its placeholder, which the author agrees to replace as they choose it.
    const placeholder = host.deployElsewhere(worker.site.id, 'placeholder');
    const target = {
      provider: 'cloudflare' as const,
      accountId: 'team_books',
      kind: 'worker' as const,
      siteId: worker.site.id,
      siteName: 'bookshop',
      mode: 'full' as const
    };
    const set = await at.c.hostingSetBinding(target, { replaceLive: placeholder });
    if (!set.ok || !set.binding) throw new Error('not bound');
    writeFileSync(join(at.dir, 'src/env-names.json'), JSON.stringify(['SEARCH_KEY']));
    const setEnv = host.adapter.setEnv!;
    host.adapter.setEnv = async (token, envTarget, name, value, signal, owned) => {
      const was = host.live.get(host.targetKey(envTarget))?.deployId;
      await setEnv(token, envTarget, name, value, signal);
      const redeployed = host.deployElsewhere(envTarget.siteId, 'secret_1', new Date().toISOString());
      return was && owned?.includes(was) ? { redeployed } : undefined;
    };
    expect(await at.c.hostingSetEnv({ bindingId: set.binding.id, name: 'SEARCH_KEY', source: 'entered', value: 'one' })).toMatchObject({
      ok: true
    });
    expect(await at.c.hostingBinding()).toMatchObject({ ok: true, binding: { replaces: 'secret_1', receipt: null } });
    expect(await at.c.hostingCheckLive(set.binding.id)).toMatchObject({ ok: true, status: 'unchanged' });
    expect(await publish(at.c, 'p1', 'full')).toMatchObject({ ok: true, receipt: { mode: 'full' } });
  });

  it('is called off while the server is built, and during its upload', async () => {
    const { c, host, binding } = await bound({ node: true });
    let reached!: () => void;
    const building = new Promise<void>((r) => (reached = r));
    c.hostingServerBuilder = fixtureServerBuilder({
      during: async (signal) => {
        reached();
        await new Promise<void>((r) => (signal.aborted ? r() : signal.addEventListener('abort', () => r(), { once: true })));
      }
    });
    const run = publish(c, 'f1');
    await building;
    expect(await publish(c, 'f2')).toMatchObject({ ok: false, code: 'busy' });
    expect(c.hostingCancel('f1')).toBe('requested');
    expect(await run).toEqual({ ok: false, code: 'cancelled', message: HOSTING_CANCELLED, warnings: [] });
    expect(host.servers).toEqual([]);
    expect(stagingLeft()).toEqual([]);

    c.hostingServerBuilder = fixtureServerBuilder();
    host.duringUpload = async () => {
      expect(c.hostingCancel('f3')).toBe('requested');
    };
    expect(await publish(c, 'f3')).toMatchObject({ ok: false, code: 'cancelled' });
    // Called off once the first file is up: the host cannot tell whether the rest went live.
    const during: { cancel?: string; aborted?: boolean; read?: number } = {};
    host.duringUpload = async (request) => {
      if (!('artifact' in request)) throw new Error('not a full site');
      await request.artifact.assets.files[0].read();
      during.read = 1;
      during.cancel = c.hostingCancel('f4');
      during.aborted = request.signal.aborted;
      throw new Error('socket hang up');
    };
    expect(await publish(c, 'f4')).toMatchObject({
      ok: false,
      code: 'outcome-unknown',
      message: expect.stringContaining('may or may not have the new version')
    });
    expect(during).toEqual({ read: 1, cancel: 'requested', aborted: true });
    expect(host.servers).toEqual([]);
    expect(await c.hostingBinding()).toEqual({ ok: true, binding });
    expect(stagingLeft()).toEqual([]);
  });
});

describe('a full site’s variables on its host (#2522)', () => {
  const SEARCH_KEY = 'sk_live_9Zq8Yw7Xv6Ut5Sr4';
  const MAIL_KEY = 'mail-$ecret-77';

  /** A server site bound for a full site, whose endpoints read SEARCH_KEY, MAIL_KEY, EMPTY_ONE (empty in .env) and HOST_ONLY (not in .env). */
  async function withVariables() {
    const at = await bound({ node: true });
    writeFileSync(join(at.dir, 'src/env-names.json'), JSON.stringify(['SEARCH_KEY', 'MAIL_KEY', 'EMPTY_ONE', 'HOST_ONLY']));
    // As the Endpoints panel writes them: a `$` escaped for dotenv-expand.
    writeFileSync(join(at.dir, '.env'), `SEARCH_KEY=${SEARCH_KEY}\nMAIL_KEY='mail-\\$ecret-77'\nEMPTY_ONE=\nUNDECLARED=1\n`);
    return at;
  }

  it('says which variables are set on the host and in .env, sets one entered or sent from .env, and never says a value back', async () => {
    const logged: unknown[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args));
    const { c, dir, host, binding, sent } = await withVariables();
    const target = host.targetKey({ accountId: 'team_books', kind: 'site', siteId: 'site-1' });
    // A value the host already keeps, which is never read back.
    const HOST_SECRET = 'host-kept-5521';
    host.variables.set(
      target,
      new Map([
        ['HOST_ONLY', HOST_SECRET],
        ['NOT_DECLARED', 'zzz']
      ])
    );
    const before = await c.hostingEnv(binding.id);
    expect(before).toEqual({
      ok: true,
      variables: [
        { name: 'SEARCH_KEY', host: false, local: true },
        { name: 'MAIL_KEY', host: false, local: true },
        { name: 'EMPTY_ONE', host: false, local: true },
        { name: 'HOST_ONLY', host: true, local: false }
      ]
    });
    const results: unknown[] = [before];

    const entered = 'typed-value-4471';
    const set = async (request: Record<string, unknown>) => {
      const r = await c.hostingSetEnv({ bindingId: binding.id, ...request });
      results.push(r);
      return r;
    };
    expect(await set({ name: 'EMPTY_ONE', source: 'entered', value: entered })).toEqual({
      ok: true,
      variable: { name: 'EMPTY_ONE', host: true, local: true }
    });
    expect(await set({ name: 'MAIL_KEY', source: 'local' })).toEqual({ ok: true, variable: { name: 'MAIL_KEY', host: true, local: true } });
    expect(await set({ name: 'HOST_ONLY', source: 'entered', value: 'new-host-value-8' })).toEqual({
      ok: true,
      variable: { name: 'HOST_ONLY', host: true, local: false }
    });
    // The host has the values, .env's as Vite reads it back; replacing one keeps only the new value.
    expect(host.variables.get(target)).toEqual(
      new Map([
        ['HOST_ONLY', 'new-host-value-8'],
        ['NOT_DECLARED', 'zzz'],
        ['EMPTY_ONE', entered],
        ['MAIL_KEY', MAIL_KEY]
      ])
    );
    expect(await set({ name: 'EMPTY_ONE', source: 'entered', value: 'replaced-9' })).toEqual({
      ok: true,
      variable: { name: 'EMPTY_ONE', host: true, local: true }
    });
    expect(host.variables.get(target)!.get('EMPTY_ONE')).toBe('replaced-9');
    const after = await c.hostingEnv(binding.id);
    results.push(after);
    expect(after).toEqual({
      ok: true,
      variables: [
        { name: 'SEARCH_KEY', host: false, local: true },
        { name: 'MAIL_KEY', host: true, local: true },
        { name: 'EMPTY_ONE', host: true, local: true },
        { name: 'HOST_ONLY', host: true, local: false }
      ]
    });

    // Refused before the host is asked: a name the endpoints do not read, nothing in .env, an empty value, one that is no value.
    const calls = host.envSets.length;
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'UNDECLARED', source: 'entered', value: 'x' })).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringContaining('Endpoints panel')
    });
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'EMPTY_ONE', source: 'local' })).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringContaining('is empty')
    });
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'HOST_ONLY', source: 'local' })).toMatchObject({
      ok: false,
      code: 'invalid',
      message: 'HOST_ONLY has no value in this project’s .env.'
    });
    // Made from another variable by hand: what the preview reads is not the text the host would get.
    writeFileSync(join(dir, '.env'), `${readFileSync(join(dir, '.env'), 'utf8')}DERIVED=\${SEARCH_KEY}-suffix\n`);
    writeFileSync(join(dir, 'src/env-names.json'), JSON.stringify(['SEARCH_KEY', 'MAIL_KEY', 'EMPTY_ONE', 'HOST_ONLY', 'DERIVED']));
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'DERIVED', source: 'local' })).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringContaining('made from another variable')
    });
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'entered', value: '' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'entered', value: 'two\nlines' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'PORT', source: 'entered', value: '80' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'environment' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.hostingSetEnv({ bindingId: `hb_${'0'.repeat(24)}`, name: 'SEARCH_KEY', source: 'local' })).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    expect(host.envSets.length).toBe(calls);

    // No value, the host's or .env's, in anything returned, sent to the window, or logged.
    const said = JSON.stringify([results, sent, logged]);
    for (const value of [SEARCH_KEY, MAIL_KEY, entered, 'replaced-9', 'new-host-value-8', HOST_SECRET, TOKEN])
      expect(said).not.toContain(value);
  });

  it('asks before sending a .env value that looks like one for development, saying only its kind (#3203)', async () => {
    const logged: unknown[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args));
    const { c, dir, host, binding, sent } = await withVariables();
    const target = host.targetKey({ accountId: 'team_books', kind: 'site', siteId: 'site-1' });
    const TEST_KEY = 'sk_test_51Hq9Zx8Yw7';
    const LOCAL_URL = 'postgres://shop:pw-6612@localhost:5432/shop';
    const SANDBOX_URL = 'https://api-m.sandbox.paypal.com/v2';
    writeFileSync(join(dir, 'src/env-names.json'), JSON.stringify(['SEARCH_KEY', 'MAIL_KEY', 'STRIPE_KEY', 'DATABASE_URL', 'PAYPAL_API']));
    writeFileSync(
      join(dir, '.env'),
      `SEARCH_KEY=${SEARCH_KEY}\nMAIL_KEY='mail-\\$ecret-77'\nSTRIPE_KEY=${TEST_KEY}\nDATABASE_URL=${LOCAL_URL}\nPAYPAL_API=${SANDBOX_URL}\n`
    );
    const results: unknown[] = [];
    const set = async (request: Record<string, unknown>) => {
      const r = await c.hostingSetEnv({ bindingId: binding.id, ...request });
      results.push(r);
      return r;
    };

    // Asked about, by kind and name alone, and nothing sent.
    const confirm = expect.stringMatching(/^[A-Za-z0-9_-]{43}$/);
    const stripe = (await set({ name: 'STRIPE_KEY', source: 'local' })) as { confirm: string };
    expect(stripe).toEqual({
      ok: false,
      code: 'dev-value',
      warning: 'test-key',
      confirm,
      message: 'STRIPE_KEY in this project’s .env looks like a test key.'
    });
    const database = (await set({ name: 'DATABASE_URL', source: 'local' })) as { confirm: string };
    expect(database).toEqual({
      ok: false,
      code: 'dev-value',
      warning: 'local',
      confirm,
      message: 'DATABASE_URL in this project’s .env points to an address only this computer can reach.'
    });
    expect(await set({ name: 'PAYPAL_API', source: 'local' })).toEqual({
      ok: false,
      code: 'dev-value',
      warning: 'sandbox',
      confirm,
      message: 'PAYPAL_API in this project’s .env looks like a sandbox value.'
    });
    // Asked the same way again for the same value; a confirmation for another variable's value, or a made-up one, is none.
    expect(await set({ name: 'STRIPE_KEY', source: 'local' })).toEqual(stripe);
    expect(await set({ name: 'STRIPE_KEY', source: 'local', allow: database.confirm })).toMatchObject({
      ok: false,
      code: 'dev-value',
      warning: 'test-key'
    });
    expect(await set({ name: 'STRIPE_KEY', source: 'local', allow: 'A'.repeat(43) })).toMatchObject({ ok: false, code: 'dev-value' });
    for (const allow of ['test-key', true, 'A'.repeat(44)])
      expect(await set({ name: 'STRIPE_KEY', source: 'local', allow })).toMatchObject({ ok: false, code: 'invalid' });
    expect(host.envSets.length).toBe(0);
    expect(host.variables.get(target)?.has('STRIPE_KEY') ?? false).toBe(false);

    // .env changed since the question, to another test key: asked about again, and the first answer doesn't send it.
    const env = readFileSync(join(dir, '.env'), 'utf8');
    writeFileSync(join(dir, '.env'), env.replace(TEST_KEY, 'sk_test_51Other0000'));
    const again = (await set({ name: 'STRIPE_KEY', source: 'local', allow: stripe.confirm })) as { confirm: string };
    expect(again).toMatchObject({ ok: false, code: 'dev-value', warning: 'test-key' });
    expect(again.confirm).not.toBe(stripe.confirm);
    // Changed to a value for the live site since the question: said so, and not sent until the author sends it again.
    writeFileSync(join(dir, '.env'), env.replace(TEST_KEY, 'sk_live_51Other0000'));
    expect(await set({ name: 'STRIPE_KEY', source: 'local', allow: stripe.confirm })).toEqual({
      ok: false,
      code: 'invalid',
      message: 'STRIPE_KEY changed in this project’s .env since you were asked about it. Send it again to send the value it holds now.'
    });
    writeFileSync(join(dir, '.env'), env);
    expect(host.envSets.length).toBe(0);

    // Sent once the author confirms that value.
    expect(await set({ name: 'STRIPE_KEY', source: 'local', allow: stripe.confirm })).toEqual({
      ok: true,
      variable: { name: 'STRIPE_KEY', host: true, local: true }
    });
    // Using one confirmation retires those given before it: asked again, and sent with the new one.
    const database2 = (await set({ name: 'DATABASE_URL', source: 'local', allow: database.confirm })) as { confirm: string };
    expect(database2).toMatchObject({ ok: false, code: 'dev-value', warning: 'local' });
    expect(await set({ name: 'DATABASE_URL', source: 'local', allow: database2.confirm })).toEqual({
      ok: true,
      variable: { name: 'DATABASE_URL', host: true, local: true }
    });
    expect(host.variables.get(target)!.get('STRIPE_KEY')).toBe(TEST_KEY);
    expect(host.variables.get(target)!.get('DATABASE_URL')).toBe(LOCAL_URL);
    // One left unused when the project closes is none once it is opened again.
    const unused = (await set({ name: 'PAYPAL_API', source: 'local' })) as { confirm: string };
    expect(unused).toMatchObject({ ok: false, code: 'dev-value', warning: 'sandbox' });
    expect(await c.closeProject()).toMatchObject({ ok: true });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
    expect(await set({ name: 'PAYPAL_API', source: 'local', allow: unused.confirm })).toMatchObject({
      ok: false,
      code: 'dev-value',
      warning: 'sandbox'
    });
    expect(host.variables.get(target)?.has('PAYPAL_API') ?? false).toBe(false);
    // A confirmation is used once: the same one again is asked about again, with a new one, and sends nothing.
    const sets = host.envSets.length;
    const replayed = (await set({ name: 'STRIPE_KEY', source: 'local', allow: stripe.confirm })) as { confirm: string };
    expect(replayed).toMatchObject({ ok: false, code: 'dev-value', warning: 'test-key' });
    expect(replayed.confirm).not.toBe(stripe.confirm);
    expect(host.envSets.length).toBe(sets);
    // A value for the live site goes without a question, with or without a confirmation; a typed value is never asked about.
    writeFileSync(join(dir, '.env'), `SEARCH_KEY=${SEARCH_KEY}\nSTRIPE_KEY=sk_live_51Hq9Zx8Yw7\n`);
    expect(await set({ name: 'SEARCH_KEY', source: 'local' })).toEqual({
      ok: true,
      variable: { name: 'SEARCH_KEY', host: true, local: true }
    });
    expect(await set({ name: 'STRIPE_KEY', source: 'local' })).toEqual({
      ok: true,
      variable: { name: 'STRIPE_KEY', host: true, local: true }
    });
    expect(await set({ name: 'PAYPAL_API', source: 'entered', value: SANDBOX_URL })).toEqual({
      ok: true,
      variable: { name: 'PAYPAL_API', host: true, local: false }
    });

    // No value, or any part of one, in anything returned, sent to the window, or logged.
    const said = JSON.stringify([results, sent, logged]);
    for (const value of [
      TEST_KEY,
      LOCAL_URL,
      SANDBOX_URL,
      SEARCH_KEY,
      'sk_test_',
      '51Hq9Zx8Yw7',
      'pw-6612',
      ':5432',
      'paypal',
      '127.0.0.1',
      TOKEN
    ])
      expect(said).not.toContain(value);
  });

  it('says a host’s failure in its own words, never with the value or the token the host echoed', async () => {
    const logged: unknown[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args));
    const { c, host, binding, sent } = await withVariables();
    // Keep the short-value case without matching fragments of generated project and node IDs.
    const value = '~!~';
    const HOST_SECRET = 'host-kept-5521';
    host.duringEnv = async (call) => {
      throw new HostingError(
        'failed',
        call.name ? `Rejected ${call.name}=${call.value} with token ${TOKEN}` : `Listing failed near HOST_ONLY=${HOST_SECRET}`
      );
    };
    const definite = await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'entered', value });
    expect(definite).toEqual({ ok: false, code: 'failed', message: 'The host did not set SEARCH_KEY. Try again.' });
    // Kept where the site's server code cannot read it: said as what to change, still never in the host's words.
    host.duringEnv = async (call) => {
      throw new HostingError('invalid', `Scoped away: ${call.name}=${call.value} ${TOKEN}`);
    };
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'entered', value })).toEqual({
      ok: false,
      code: 'invalid',
      message:
        'The host keeps SEARCH_KEY where the site’s server code cannot read it. Let its functions use it in the site’s settings at the host, then set it again.'
    });
    host.duringEnv = async (call) => {
      throw new HostingError(
        'failed',
        call.name ? `Rejected ${call.name}=${call.value} with token ${TOKEN}` : `Listing failed near HOST_ONLY=${HOST_SECRET}`
      );
    };
    const listed = await c.hostingEnv(binding.id);
    expect(listed).toEqual({
      ok: false,
      code: 'failed',
      message: 'The host could not say which variables are set on the site. Try again.'
    });
    // Anything but the host's definite answer leaves it open whether it took the value.
    host.duringEnv = async (call) => {
      if (call.name) throw new Error(`socket hang up sending ${btoa(call.value!)}`);
    };
    const unknown = await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'local' });
    expect(unknown).toMatchObject({
      ok: false,
      code: 'outcome-unknown',
      message: expect.stringContaining('may or may not have the new value')
    });
    host.duringEnv = async () => {
      throw new HostingError('auth-rejected', `Token ${TOKEN} refused`);
    };
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'local' })).toEqual({
      ok: false,
      code: 'auth-rejected',
      message: 'The host refused the saved API token. Connect to it again.'
    });
    // A variable the host keeps for the live site together with other environments: said as that, and nothing set.
    host.duringEnv = async (call) => {
      if (call.name) throw new HostingError('unsupported-target', `SEARCH_KEY=${call.value} is shared with preview`);
    };
    const shared = await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'local' });
    expect(shared).toEqual({ ok: false, code: 'unsupported-target', message: expect.stringContaining('together with other environments') });
    host.duringEnv = async (call) => {
      if (!call.name) throw new HostingError('unsupported-target', 'not here');
    };
    expect(await c.hostingEnv(binding.id)).toEqual({
      ok: false,
      code: 'unsupported-target',
      message: 'The host could not say which variables are set on the site. Try again.'
    });
    const said = JSON.stringify([definite, listed, unknown, shared, sent, logged]);
    for (const v of [value, SEARCH_KEY, btoa(SEARCH_KEY), TOKEN, HOST_SECRET]) expect(said).not.toContain(v);
  });

  it('says an adapter’s own remedy as it is, but never one that holds the value or the token (#2526)', async () => {
    const { c, host, binding } = await withVariables();
    const value = 'typed-value-77231';
    const remedy =
      'Cloudflare could not set SEARCH_KEY: the Worker’s latest version was uploaded but never deployed. Deploy it at Cloudflare, or publish the site again, then set the variable.';
    host.duringEnv = async (call) => {
      if (call.name) throw new HostingError('failed', remedy, { remedy: true });
    };
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'entered', value })).toEqual({
      ok: false,
      code: 'failed',
      message: remedy
    });
    // A remedy carrying what it was sent is said in the app's words instead.
    for (const leaked of [value, TOKEN]) {
      host.duringEnv = async (call) => {
        if (call.name) throw new HostingError('failed', `Set it to ${leaked} at the host.`, { remedy: true });
      };
      expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'entered', value })).toEqual({
        ok: false,
        code: 'failed',
        message: 'The host did not set SEARCH_KEY. Try again.'
      });
    }
    // Only a refused write's remedy: one that leaves it open whether the host took the value keeps the app's words.
    host.duringEnv = async (call) => {
      if (call.name) throw new HostingError('outcome-unknown', remedy, { remedy: true });
    };
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'entered', value })).toMatchObject({
      ok: false,
      code: 'outcome-unknown',
      message: expect.stringContaining('may or may not have the new value')
    });
    host.duringEnv = async (call) => {
      if (!call.name) throw new HostingError('failed', 'Deploy the Worker, then try again.', { remedy: true });
    };
    expect(await c.hostingEnv(binding.id)).toEqual({
      ok: false,
      code: 'failed',
      message: 'The host could not say which variables are set on the site. Try again.'
    });
  });

  it('reads and sets variables only on a full site’s target, at a host that can, and not while a publish is under way', async () => {
    // A static site's target has no variables: the full site has no target yet.
    const flat = await bound({ node: true, mode: 'static' });
    expect(await flat.c.hostingEnv(flat.binding.id)).toMatchObject({ ok: false, code: 'not-bound' });
    await flat.c.close();

    const { c, host, binding } = await withVariables();
    // An adapter without the methods, and one with them that does not claim variables: neither is asked.
    for (const adapter of [
      { ...host.adapter, listEnv: undefined },
      { ...host.adapter, capabilities: { targets: { site: { modes: ['static', 'full'], env: false, domains: true } } } }
    ] as const) {
      c.hostingProviders = { netlify: adapter as typeof host.adapter };
      expect(await c.hostingEnv(binding.id)).toMatchObject({ ok: false, code: 'unsupported-target' });
      expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'local' })).toMatchObject({
        ok: false,
        code: 'unsupported-target'
      });
    }
    expect(host.envSets).toEqual([]);
    c.hostingProviders = { netlify: host.adapter };

    let reached!: () => void;
    const building = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    c.hostingServerBuilder = fixtureServerBuilder({
      during: async () => {
        reached();
        await held;
      }
    });
    const run = publish(c, 'p');
    await building;
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'local' })).toMatchObject({
      ok: false,
      code: 'busy'
    });
    release();
    expect(await run).toMatchObject({ ok: true });
    expect(host.envSets).toEqual([]);
  });

  it('starts no publish and chooses no target while a variable is being set, and sets none once the project is no longer this app’s', async () => {
    const { c, host, binding } = await withVariables();
    let reached!: () => void;
    const setting = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    host.duringEnv = async (call) => {
      if (!call.name) return;
      reached();
      await held;
    };
    const run = c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'local' });
    await setting;
    expect(await publish(c, 'p')).toMatchObject({ ok: false, code: 'busy' });
    expect(await c.hostingSetBinding(netlifySite('site-9', 'other', 'full'))).toMatchObject({ ok: false, code: 'busy' });
    release();
    expect(await run).toMatchObject({ ok: true });
    expect(await publish(c, 'p')).toMatchObject({ ok: true });

    // Taken over by another app before the host is asked: nothing is set.
    host.duringEnv = null;
    const calls = host.envSets.length;
    const session = (c as unknown as { session: { whileOwner: (f: () => Promise<void>) => Promise<void> } }).session;
    vi.spyOn(session, 'whileOwner').mockImplementation(async () => undefined);
    expect(await c.hostingSetEnv({ bindingId: binding.id, name: 'SEARCH_KEY', source: 'local' })).toMatchObject({
      ok: false,
      code: 'read-only'
    });
    expect(host.envSets.length).toBe(calls);
  });

  it('removes a declared variable from the host, leaving .env and every other variable as they are (#3202)', async () => {
    const { c, dir, host, binding } = await withVariables();
    const target = host.targetKey({ accountId: 'team_books', kind: 'site', siteId: 'site-1' });
    host.variables.set(
      target,
      new Map([
        ['HOST_ONLY', 'host-kept-5521'],
        ['SEARCH_KEY', 'on-host'],
        ['NOT_DECLARED', 'zzz']
      ])
    );
    const env = readFileSync(join(dir, '.env'), 'utf8');
    expect(await c.hostingRemoveEnv({ bindingId: binding.id, name: 'SEARCH_KEY' })).toEqual({
      ok: true,
      variable: { name: 'SEARCH_KEY', host: false, local: true }
    });
    expect(await c.hostingRemoveEnv({ bindingId: binding.id, name: 'HOST_ONLY' })).toEqual({
      ok: true,
      variable: { name: 'HOST_ONLY', host: false, local: false }
    });
    expect(host.envRemoves).toEqual(['SEARCH_KEY', 'HOST_ONLY']);
    expect(host.variables.get(target)).toEqual(new Map([['NOT_DECLARED', 'zzz']]));
    expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(env);
    expect(await c.hostingEnv(binding.id)).toMatchObject({
      ok: true,
      variables: expect.arrayContaining([
        { name: 'SEARCH_KEY', host: false, local: true },
        { name: 'HOST_ONLY', host: false, local: false }
      ])
    });

    // Refused before the host is asked: a name the endpoints do not read, one that is no name, another target.
    expect(await c.hostingRemoveEnv({ bindingId: binding.id, name: 'NOT_DECLARED' })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingRemoveEnv({ bindingId: binding.id, name: 'PORT' })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingRemoveEnv({ bindingId: binding.id, name: 7 })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingRemoveEnv({ bindingId: `hb_${'0'.repeat(24)}`, name: 'SEARCH_KEY' })).toMatchObject({
      ok: false,
      code: 'not-bound'
    });
    // An adapter that cannot remove one offers no variables at all.
    c.hostingProviders = { netlify: { ...host.adapter, removeEnv: undefined } };
    expect(await c.hostingRemoveEnv({ bindingId: binding.id, name: 'SEARCH_KEY' })).toMatchObject({
      ok: false,
      code: 'unsupported-target'
    });
    expect(await c.hostingEnv(binding.id)).toMatchObject({ ok: false, code: 'unsupported-target' });
    expect(host.envRemoves).toEqual(['SEARCH_KEY', 'HOST_ONLY']);
  });

  it('says a failed removal in its own words, and starts no publish while one is under way (#3202)', async () => {
    const { c, host, binding } = await withVariables();
    const said = async (error: unknown) => {
      host.duringEnv = async (call) => {
        if (call.name) throw error;
      };
      return c.hostingRemoveEnv({ bindingId: binding.id, name: 'SEARCH_KEY' });
    };
    expect(await said(new HostingError('unsupported-target', `shared ${TOKEN}`))).toEqual({
      ok: false,
      code: 'unsupported-target',
      message:
        'The host has SEARCH_KEY for the live site together with other environments, so removing it would take it from them too. Remove it in the host’s settings instead.'
    });
    expect(await said(new HostingError('outcome-unknown', `lost ${TOKEN}`))).toEqual({
      ok: false,
      code: 'outcome-unknown',
      message:
        'The host stopped answering while SEARCH_KEY was removed, so it may or may not still have it. Check it at the host, or remove it again.'
    });
    expect(await said(new Error('socket hang up'))).toMatchObject({ ok: false, code: 'outcome-unknown' });
    expect(await said(new HostingError('failed', `No ${TOKEN}`))).toEqual({
      ok: false,
      code: 'failed',
      message: 'The host did not remove SEARCH_KEY. Try again.'
    });
    expect(await said(new HostingError('invalid', 'scoped'))).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringContaining('so it is left as it is')
    });
    expect(await said(new HostingError('cancelled', 'x'))).toEqual({
      ok: false,
      code: 'cancelled',
      message: 'SEARCH_KEY was not removed from the host.'
    });
    const remedy = 'Vercel provides this variable itself, so it cannot be removed. Rename it in the site’s endpoints.';
    expect(await said(new HostingError('failed', remedy, { remedy: true }))).toEqual({ ok: false, code: 'failed', message: remedy });
    expect(await said(new HostingError('failed', `Remove ${TOKEN} first.`, { remedy: true }))).toEqual({
      ok: false,
      code: 'failed',
      message: 'The host did not remove SEARCH_KEY. Try again.'
    });

    // Held at the host: no publish starts and no target is chosen until it answers.
    let reached!: () => void;
    const removing = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    host.duringEnv = async (call) => {
      if (!call.name) return;
      reached();
      await held;
    };
    const run = c.hostingRemoveEnv({ bindingId: binding.id, name: 'SEARCH_KEY' });
    await removing;
    expect(await publish(c, 'p')).toMatchObject({ ok: false, code: 'busy' });
    expect(await c.hostingSetBinding(netlifySite('site-9', 'other', 'full'))).toMatchObject({ ok: false, code: 'busy' });
    release();
    expect(await run).toMatchObject({ ok: true });
  });
});

describe('publishing over what a site serves (#2656)', () => {
  /** A site at the fake host that was not made from this app, serving a deployment published from somewhere else. */
  function theirs(host: ReturnType<typeof fakeHost>, id = 'site-theirs') {
    host.sites.push({ id, name: 'old-bookshop', accountId: 'team_books', kind: 'site', url: 'https://old-bookshop.netlify.app/' });
    return host.deployElsewhere(id, 'dpl_theirs', '2026-11-20T09:30:00.000Z');
  }

  it('chooses a fresh site without asking, and publishes to it', async () => {
    const { c, host, binding } = await bound();
    // Made from this app, with nothing live: nothing to replace. The host was asked as it was made, and as it was chosen.
    expect(binding).toMatchObject({ siteId: 'site-1', receipt: null, replaces: null });
    expect(host.liveReads).toEqual(['team_books/site/site-1', 'team_books/site/site-1']);
    const r = await publish(c, 'p1');
    expect(r).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1' } });
    // Publishing again goes over its own last publish without asking (published anyway: else it is up to date, #2651).
    expect(await publish(c, 'p2', undefined, true)).toMatchObject({ ok: true, receipt: { deployId: 'dpl_2' } });
  });

  it('asks before choosing a site that serves something this project did not put there, naming the site, its address and when', async () => {
    const { c, dir, host } = await site();
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    const live = theirs(host);
    const asked = await c.hostingSetBinding(netlifySite('site-theirs', 'old-bookshop'));
    expect(asked).toEqual({
      ok: false,
      code: 'live-elsewhere',
      siteName: 'old-bookshop',
      live: { deployId: live, deployedAt: '2026-11-20T09:30:00.000Z', url: 'https://old-bookshop.netlify.app/' },
      message:
        'old-bookshop already has a live site at https://old-bookshop.netlify.app/, last deployed 2026-11-20 at 09:30 UTC, which wasn’t published from this project. Publishing from here will replace it.'
    });
    // Nothing chosen until the author agrees to replace that one deployment.
    expect(existsSync(join(dir, DEPLOY_STATE_FILE))).toBe(false);
    expect(await c.hostingSetBinding(netlifySite('site-theirs', 'old-bookshop'), { replaceLive: 'dpl_other' })).toMatchObject({
      ok: false,
      code: 'live-elsewhere'
    });
    expect(await c.hostingSetBinding(netlifySite('site-theirs', 'old-bookshop'), { replaceLive: '' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    const chosen = await c.hostingSetBinding(netlifySite('site-theirs', 'old-bookshop'), { replaceLive: live });
    expect(chosen).toMatchObject({ ok: true, binding: { siteId: 'site-theirs', receipt: null, replaces: live } });
    // Kept with the target, so the first publish goes over it without asking again, even after the app restarts.
    expect(JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8'))).toMatchObject({ bindings: { static: { replaces: live } } });
    expect(await publish(c, 'p1')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1' } });
    expect(host.deploys).toHaveLength(1);
  });

  /** The business site of site(), handed over with a note that says it was published to `published`: opened as its new owner, with nothing of where it publishes. */
  async function handedOver(published: HandoverPublication) {
    const dir = await created(`handed over ${JSON.stringify(published)}`, () => {
      const state = createStarterState('business', 'Bookshop', false);
      state.site.baseUrl = 'https://books.example';
      state.handover = { schemaVersion: SCHEMA_VERSION, note: 'Hi', published };
      return state;
    });
    const opened = await open(dir);
    expect(await opened.c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    return opened;
  }

  it('chooses the site an editable export was published to without asking its next owner, and publishes over it (#3070)', async () => {
    const { c, host } = await bound();
    expect((await publish(c, 'p1')).ok).toBe(true);
    const zip = join(temp('handover'), 'bookshop.zip');
    expect(await c.exportSourceTo(zip, 'zip')).toMatchObject({ ok: true });
    const found = await readProjectZip(zip);
    if (found.kind !== 'project') throw new Error('not a project ZIP');
    const unpacked = await unpackProject(zip, found, temp('handover-unzipped'), 'bookshop');
    await c.close();
    // Opened by its next owner, in a folder of their own: nothing says where it publishes but the note.
    const next = await open(unpacked, host);
    expect(await next.c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    expect(await next.c.hostingBinding()).toMatchObject({ ok: true, binding: null });
    // Another site is asked about, under its own name or the one the note names.
    host.sites.push({
      id: 'site-other',
      name: 'other-shop',
      accountId: 'team_books',
      kind: 'site',
      url: 'https://other-shop.netlify.app/'
    });
    host.deployElsewhere('site-other', 'dpl_other');
    expect(await next.c.hostingSetBinding(netlifySite('site-other', 'other-shop'))).toMatchObject({ ok: false, code: 'live-elsewhere' });
    expect(await next.c.hostingSetBinding(netlifySite('site-other', 'bookshop'))).toMatchObject({ ok: false, code: 'live-elsewhere' });
    // The site it was published to, still serving that publish: this website's own, chosen at once.
    expect(await next.c.hostingSetBinding(netlifySite('site-1', 'bookshop'))).toMatchObject({
      ok: true,
      binding: { siteId: 'site-1', receipt: null, replaces: 'dpl_1' }
    });
    // Handed on again before it is published: the next owner finds it as this one did.
    const again = join(temp('handover-again'), 'bookshop.zip');
    expect(await next.c.exportSourceTo(again, 'zip')).toMatchObject({ ok: true });
    const foundAgain = await readProjectZip(again);
    if (foundAgain.kind !== 'project') throw new Error('not a project ZIP');
    const unpackedAgain = await unpackProject(again, foundAgain, temp('handover-again-unzipped'), 'bookshop');
    expect(JSON.parse(readFileSync(join(unpackedAgain, 'siteorigin/handover.json'), 'utf8')).published).toMatchObject({
      siteName: 'bookshop',
      deployIds: ['dpl_1']
    });
    expect(await publish(next.c, 'p2')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_2' } });
  });

  it('asks about the named site once it serves something else than the publish the note records, or the note records none (#3070)', async () => {
    const named = {
      provider: 'netlify',
      kind: 'site',
      siteName: 'old-bookshop',
      accountName: 'Bookshop team',
      url: 'https://old-bookshop.netlify.app/'
    } as const;
    // Published to again since the note was written (or another site of its name, elsewhere).
    let { c, host } = await handedOver({ ...named, deployIds: ['dpl_before'] });
    theirs(host);
    expect(await c.hostingSetBinding(netlifySite('site-theirs', 'old-bookshop'))).toMatchObject({ ok: false, code: 'live-elsewhere' });
    // No publish recorded: only its names, which another site may have.
    ({ c, host } = await handedOver(named));
    theirs(host);
    expect(await c.hostingSetBinding(netlifySite('site-theirs', 'old-bookshop'))).toMatchObject({ ok: false, code: 'live-elsewhere' });
    // The publish it records, but under another name than the note's.
    ({ c, host } = await handedOver({ ...named, siteName: 'bookshop-old', deployIds: ['dpl_theirs'] }));
    const live = theirs(host);
    expect(live).toBe('dpl_theirs');
    expect(await c.hostingSetBinding(netlifySite('site-theirs', 'old-bookshop'))).toMatchObject({ ok: false, code: 'live-elsewhere' });
  });

  it('asks afresh when the handover note changes before the target is saved (#3070)', async () => {
    const { c, dir, host } = await handedOver({
      provider: 'netlify',
      kind: 'site',
      siteName: 'old-bookshop',
      deployIds: ['dpl_old', 'dpl_theirs']
    });
    theirs(host);
    const session = (c as unknown as { session: { state: ProjectState } }).session;
    const inner = partOf<{ writeFence: (s: unknown) => unknown }>(c, 'assets');
    const fence = inner.writeFence.bind(inner);
    vi.spyOn(inner, 'writeFence').mockImplementationOnce((s) => {
      // The note says another site now, as History or another window put it back, while the target waits to be saved.
      session.state = {
        ...session.state,
        handover: { ...session.state.handover!, published: { provider: 'netlify', kind: 'site', siteName: 'other-shop' } }
      };
      return fence(s);
    });
    expect(await c.hostingSetBinding(netlifySite('site-theirs', 'old-bookshop'))).toMatchObject({ ok: false, code: 'busy' });
    expect(existsSync(join(dir, DEPLOY_STATE_FILE))).toBe(false);
  });

  it('chooses the same site again the other way without asking, as it serves this project’s last publish', async () => {
    const { c, host, binding } = await bound({ node: true, mode: 'static' });
    // A static publish recorded on the target, as a site published from here before it was set to run as a server.
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir: (c as unknown as { session: { dir: string } }).session.dir };
    host.deployElsewhere('site-1', 'dpl_mine');
    await writeDeployBinding(owner.dir, owner, {
      ...binding,
      receipt: {
        url: 'https://bookshop.netlify.app/',
        revision: 1,
        publishedAt: '2026-11-20T09:30:00.000Z',
        deployId: 'dpl_mine',
        kind: 'site',
        mode: 'static',
        forms: {}
      }
    });
    expect(await c.hostingSetBinding(netlifySite('site-1', 'bookshop', 'full'))).toMatchObject({
      ok: true,
      binding: { mode: 'full', receipt: null, replaces: 'dpl_mine' }
    });
  });

  it('publishes over the same site chosen both ways without asking, whichever way last published there (#2530)', async () => {
    const { c, host } = await bound();
    // The same Netlify site for the full site too, serving nothing yet: chosen without asking.
    expect(await c.hostingSetBinding(netlifySite('site-1', 'bookshop', 'full'))).toMatchObject({
      ok: true,
      binding: { mode: 'full', receipt: null, replaces: null }
    });
    const way = async (deployTarget: 'static' | 'node') =>
      expect((await c.apply({ operations: [{ type: 'site.update', deployTarget }] })).ok).toBe(true);
    await way('node');
    expect(await publish(c, 'p1')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1', mode: 'full' } });
    // Back to a static site: the site serves the full site's publish from here, so it is replaced without asking.
    await way('static');
    expect(await publish(c, 'p2')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_2', mode: 'static' } });
    // The site no longer serves the other way's publish, so that way's receipt is dropped.
    expect(await c.hostingBinding('full')).toMatchObject({ ok: true, binding: { mode: 'full', receipt: null } });
    await way('node');
    expect(await publish(c, 'p3')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_3', mode: 'full' } });
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: { mode: 'static', receipt: null } });
    // Something else live there is still asked about, whichever way publishes next.
    host.deployElsewhere('site-1', 'dpl_rollback');
    expect(await publish(c, 'p4')).toMatchObject({ ok: false, code: 'live-changed' });
    await way('static');
    expect(await publish(c, 'p5')).toMatchObject({ ok: false, code: 'live-changed' });
  });

  it('stops a publish over a deployment changed at the host since the last publish, until the author confirms it', async () => {
    const { c, host, binding } = await bound();
    expect(await publish(c, 'p1')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1' } });
    // A rollback in the host's dashboard, or a publish from somewhere else.
    const rolled = host.deployElsewhere('site-1', 'dpl_rollback', '2026-11-21T08:05:00.000Z');
    const builds = env.builds;
    const r = await publish(c, 'p2');
    expect(r).toEqual({
      ok: false,
      code: 'live-changed',
      siteName: 'bookshop',
      live: { deployId: rolled, deployedAt: '2026-11-21T08:05:00.000Z', url: 'https://bookshop.netlify.app/' },
      message: expect.stringContaining('bookshop has changed at the host since this project last published it'),
      warnings: []
    });
    expect((r as { message: string }).message).toContain('at https://bookshop.netlify.app/, last deployed 2026-11-21 at 08:05 UTC');
    // Nothing built or sent, and the receipt is as it was.
    expect(env.builds).toBe(builds);
    expect(host.deploys).toHaveLength(1);
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { id: binding.id, receipt: { deployId: 'dpl_1' } } });
    // Confirmed for another deployment than the one live: asked again.
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'p3', replaceLive: 'dpl_1' })).toMatchObject({
      ok: false,
      code: 'live-changed'
    });
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'p4', replaceLive: 7 })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    // Confirmed for the one live: replaced.
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'p5', replaceLive: rolled })).toMatchObject({
      ok: true,
      receipt: { deployId: 'dpl_2' }
    });
    expect(await publish(c, 'p6')).toMatchObject({ ok: true });
  });

  it('looks again before the upload and before the deployment can go live, and sends nothing over a change meanwhile', async () => {
    const { c, host } = await bound();
    expect(await publish(c, 'p1')).toMatchObject({ ok: true });
    // Rolled back while the website was built: nothing is uploaded.
    env.duringBuild = async () => void host.deployElsewhere('site-1', 'dpl_during_build');
    expect(await publish(c, 'p2')).toMatchObject({ ok: false, code: 'live-changed', live: { deployId: 'dpl_during_build' } });
    expect(host.deploys).toHaveLength(1);
    env.duringBuild = null;

    // Published from somewhere else while the files were uploaded: the deployment is never made.
    let reads = 0;
    host.duringUpload = async () => void host.deployElsewhere('site-1', `dpl_during_upload_${++reads}`);
    const r = await c.hostingPublish({
      bindingId: ((await c.hostingBinding()) as { binding: { id: string } }).binding.id,
      mode: 'static',
      id: 'p3',
      replaceLive: 'dpl_during_build'
    });
    expect(r).toMatchObject({ ok: false, code: 'live-changed', live: { deployId: 'dpl_during_upload_1' } });
    expect(host.deploys).toHaveLength(1);
  });

  it('stops when the host cannot say what the site serves, building and sending nothing', async () => {
    const { c, host } = await bound();
    host.duringLive = async () => {
      throw new HostingError('failed', 'Netlify could not be reached. Check the connection, then try again.');
    };
    const builds = env.builds;
    expect(await publish(c, 'p1')).toMatchObject({
      ok: false,
      code: 'failed',
      message: 'Netlify could not be reached. Check the connection, then try again.'
    });
    expect(env.builds).toBe(builds);
    expect(host.deploys).toEqual([]);
    // Nor is a site chosen whose deployment could not be seen.
    expect(await c.hostingCreateSite('netlify', 'team_books', 'other')).toMatchObject({ ok: true });
    expect(await c.hostingSetBinding(netlifySite('site-2', 'other'))).toMatchObject({ ok: false, code: 'failed' });
    // A host that answers what is no deployment is not taken at its word.
    host.duringLive = null;
    c.hostingProviders = { netlify: { ...host.adapter, liveDeployment: async () => ({ deployId: '', deployedAt: null, url: null }) } };
    expect(await publish(c, 'p2')).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining('did not say what the site serves')
    });
    // Nor one that answers with the token in it.
    c.hostingProviders = { netlify: { ...host.adapter, liveDeployment: async () => ({ deployId: TOKEN, deployedAt: null, url: null }) } };
    const leaked = await publish(c, 'p3');
    expect(leaked).toMatchObject({ ok: false, code: 'failed' });
    expect(JSON.stringify(leaked)).not.toContain(TOKEN);
    expect(host.deploys).toEqual([]);
  });

  it('says a publish built while the site was open, found live once it is protected, was never checked for a password (#2620)', async () => {
    const { c, host, binding } = await bound();
    host.afterLive = async (deployId) => {
      throw Object.assign(new HostingError('outcome-unknown', 'The connection dropped.'), { deployId });
    };
    expect(await publish(c, 'p1')).toMatchObject({ ok: false, code: 'outcome-unknown' });
    host.afterLive = null;
    expect((await c.apply({ operations: [{ type: 'site.update', visibility: 'password' }] })).ok).toBe(true);
    const checked = await c.hostingCheckLive(binding.id);
    expect(checked).toMatchObject({
      ok: true,
      status: 'recorded',
      message: expect.stringContaining('asks for a password there wasn’t checked'),
      binding: { receipt: { hostProtected: true, smoke: { status: 'interrupted' } } }
    });
    expect((checked as { message: string }).message).not.toContain('no need to publish again');
  });

  it('records a publish whose outcome was unknown once Check what’s live finds it live, so publishing again does not repeat it', async () => {
    const { c, host, binding } = await bound();
    expect(await publish(c, 'p1')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1' } });
    // The host put it live, but its answer was lost on the way back: it had named the deployment first.
    host.afterLive = async (deployId) => {
      throw Object.assign(new HostingError('outcome-unknown', 'The connection dropped.'), { deployId });
    };
    // (The same website again, so published anyway: else the host already serves it, #2651.)
    expect(await publish(c, 'p2', undefined, true)).toMatchObject({ ok: false, code: 'outcome-unknown', message: HOSTING_OUTCOME_UNKNOWN });
    host.afterLive = null;
    expect(host.deploys).toHaveLength(2);
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: { deployId: 'dpl_1' } } });

    expect(await c.hostingCheckLive('hb_nope')).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingCheckLive(`hb_${'0'.repeat(24)}`)).toMatchObject({ ok: false, code: 'not-bound' });
    const checked = await c.hostingCheckLive(binding.id);
    expect(checked).toMatchObject({
      ok: true,
      status: 'recorded',
      live: { deployId: 'dpl_2' },
      binding: { id: binding.id, receipt: { deployId: 'dpl_2', url: 'https://bookshop.netlify.app/', kind: 'site', mode: 'static' } }
    });
    expect((checked as { message: string }).message).toContain('no need to publish again');
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: { deployId: 'dpl_2', revision: expect.any(Number) } } });
    // Checked again: it is the last publish now.
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'unchanged' });
    // And the next publish goes over it without asking: the same website, but recorded with no digest of what was
    // sent, so it is sent again (#2651).
    expect(await publish(c, 'p3')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_3' } });
    expect(host.deploys).toHaveLength(3);
  });

  it('says when a publish whose outcome was unknown did not go live, or the site serves something else', async () => {
    const { c, host, binding } = await bound();
    expect(await publish(c, 'p1')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1' } });
    // Cut off before the host put it live: the site still serves the last publish.
    host.duringUpload = async () => {
      throw new Error('socket hang up');
    };
    expect(await publish(c, 'p2', undefined, true)).toMatchObject({ ok: false, code: 'outcome-unknown' });
    host.duringUpload = null;
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({
      ok: true,
      status: 'unchanged',
      live: { deployId: 'dpl_1' },
      message: expect.stringContaining('hasn’t gone live')
    });
    // The host named no deployment for it, and the site now serves one from somewhere else: said, never recorded.
    host.deployElsewhere('site-1', 'dpl_ci');
    const other = await c.hostingCheckLive(binding.id);
    expect(other).toMatchObject({
      ok: true,
      status: 'other',
      live: { deployId: 'dpl_ci' },
      message: expect.stringContaining('It may be that publish, or one from somewhere else')
    });
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: { deployId: 'dpl_1' } } });
    expect(await publish(c, 'p3')).toMatchObject({ ok: false, code: 'live-changed', live: { deployId: 'dpl_ci' } });
    // Nothing live at all.
    host.live.clear();
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'none', live: null });
  });

  it('never repeats a publish whose outcome was unknown until Check what’s live has looked, then goes over its own deployment without asking', async () => {
    const { c, host, binding } = await bound();
    host.afterLive = async (deployId) => {
      throw Object.assign(new HostingError('outcome-unknown', 'The connection dropped.'), { deployId });
    };
    // Cut off once the host named it, before it went live: it may still be finishing it.
    expect(await publish(c, 'p1')).toMatchObject({ ok: false, code: 'outcome-unknown' });
    host.afterLive = null;
    const live = host.live.get('team_books/site/site-1')!;
    host.live.clear();
    // Published again at once: nothing is built or sent until what is live has been looked at.
    const builds = env.builds;
    expect(await publish(c, 'p2')).toMatchObject({
      ok: false,
      code: 'outcome-unknown',
      message: expect.stringContaining('Check what’s live before publishing again')
    });
    expect(env.builds).toBe(builds);
    expect(host.deploys).toHaveLength(1);
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'none' });
    // The host finishes it late: publishing again goes over it without asking.
    host.live.set('team_books/site/site-1', live);
    expect(await publish(c, 'p3')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_2' } });
  });

  it('asks again when the site is rolled back to what the author agreed to replace once this project has published there', async () => {
    const { c, host } = await site();
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    const theirs_ = theirs(host);
    expect(await c.hostingSetBinding(netlifySite('site-theirs', 'old-bookshop'), { replaceLive: theirs_ })).toMatchObject({
      ok: true,
      binding: { replaces: theirs_ }
    });
    expect(await publish(c, 'p1')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1' } });
    // Spent with the first receipt.
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { replaces: null, receipt: { deployId: 'dpl_1' } } });
    // Rolled back at the host to the deployment that was there before.
    host.deployElsewhere('site-theirs', theirs_);
    expect(await publish(c, 'p2')).toMatchObject({ ok: false, code: 'live-changed', live: { deployId: theirs_ } });
    expect(host.deploys).toHaveLength(1);
  });

  it('chooses a site made from this app without asking only while it serves what it was made with', async () => {
    const { c, host } = await site();
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    const made = await c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    if (!made.ok) throw new Error(made.message);
    // Deployed to from somewhere else (a command line) since it was made: asked about.
    host.deployElsewhere(made.site.id, 'dpl_cli');
    expect(await c.hostingSetBinding(netlifySite(made.site.id, 'bookshop'))).toMatchObject({
      ok: false,
      code: 'live-elsewhere',
      live: { deployId: 'dpl_cli' }
    });
    // A site not made from this app, serving nothing: nothing to replace, so nothing is asked.
    host.sites.push({ id: 'site-empty', name: 'empty', accountId: 'team_books', kind: 'site', url: 'https://empty.netlify.app/' });
    expect(await c.hostingSetBinding(netlifySite('site-empty', 'empty'))).toMatchObject({
      ok: true,
      binding: { siteId: 'site-empty', replaces: null }
    });
  });

  it('never checks, nor sends, a target that names a token', async () => {
    const { c, dir, binding } = await bound();
    const owner = { projectId: c.snapshot()!.state.manifest.projectId, dir };
    await writeDeployBinding(dir, owner, { ...binding, replaces: TOKEN });
    const r = await c.hostingCheckLive(binding.id);
    expect(r).toMatchObject({ ok: false, code: 'failed' });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(await c.hostingBinding()).toMatchObject({ ok: false, code: 'failed' });
  });
});

describe('searching a file of the website for secrets', () => {
  it('finds a secret in a binary file, a UTF-16 file and a precompressed one', () => {
    for (const [name, bytes] of [
      ['logo.bin', Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(TOKEN), Buffer.from([0, 0])])],
      ['notes-utf16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`token ${TOKEN}`, 'utf16le')])],
      ['app.js.gz', gzipSync(Buffer.from(`const t = "${TOKEN}";`))],
      ['app.js.br', brotliCompressSync(Buffer.from(`const t = "${TOKEN}";`))]
    ] as const)
      expect(secretInFile(name, bytes, [TOKEN]), name).toBe(`${name} holds one of your secrets. Take it out, then publish again.`);
  });

  it('reads HTML’s character references, and leaves a file without any secret alone', () => {
    const secret = 'pa&ss<word>1234';
    expect(secretInFile('index.html', Buffer.from('<p>pa&amp;ss&lt;word&gt;1234</p>'), [secret])).toBe(
      'index.html holds one of your secrets. Take it out, then publish again.'
    );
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

describe('whether the live site is up to date (#2649)', () => {
  const status = (c: InstanceType<typeof Controller>) => c.snapshot()!.publishStatus;
  const published = (c: InstanceType<typeof Controller>) =>
    (c.snapshot()!.versions?.list ?? []).map((v) => v.name).filter((n) => n.startsWith('Published to '));
  const rename = async (c: InstanceType<typeof Controller>, name: string) =>
    expect((await c.apply({ operations: [{ type: 'site.update', name }] })).ok).toBe(true);
  const ROW = 'Published to Netlify, bookshop.netlify.app';

  it('goes from never published to live, to changes not published after an edit, and lists a version for every delivery', async () => {
    const { c, dir } = await bound();
    expect(status(c)).toEqual({
      state: 'never',
      by: 'host',
      host: 'Netlify',
      site: 'bookshop',
      address: 'bookshop',
      hostTarget: { bindingId: expect.any(String), host: 'Netlify', site: 'bookshop', provider: 'netlify', state: 'never' }
    });
    expect(published(c)).toEqual([]);

    const first = await publish(c, 'p1');
    if (!first.ok) throw new Error(first.message);
    expect(first.warnings.join(' ')).not.toContain('Saved versions');
    expect(status(c)).toEqual({
      state: 'live',
      by: 'host',
      host: 'Netlify',
      site: 'bookshop.netlify.app',
      address: first.receipt.url,
      hostTarget: {
        bindingId: expect.any(String),
        host: 'Netlify',
        site: expect.any(String),
        url: first.receipt.url,
        provider: 'netlify',
        state: 'live',
        publishedAt: first.receipt.publishedAt,
        entries: {},
        // Published before any change in History (#5310).
        history: null
      },
      publishedAt: first.receipt.publishedAt,
      history: null,
      liveVersion: { id: expect.any(String), by: 'host', site: 'bookshop.netlify.app' }
    });
    expect(published(c)).toEqual([ROW]);
    const original = c.snapshot()!.versions!.list.find((v) => v.name === ROW)!;
    // Its version is the one the host has, and the site as it is now (#4216).
    const live = () => status(c)?.liveVersion?.id;
    const matching = () => c.snapshot()!.matchingVersions;
    expect(live()).toBe(original.id);
    await vi.waitFor(() => expect(matching()).toContain(original.id));

    await rename(c, 'Bookshop & Café');
    expect(status(c)).toMatchObject({ state: 'changes', publishedAt: first.receipt.publishedAt });
    // What changed since is listed, and History is still marked where the publish was (#5310).
    expect(status(c)?.hostTarget).toMatchObject({ history: null, changes: { pages: expect.any(Array), shared: expect.any(Array) } });
    // Changed since: still what the host has, and no longer what the site is, from the very next snapshot on.
    expect(live()).toBe(original.id);
    expect(matching() ?? []).not.toContain(original.id);
    await vi.waitFor(() => expect(matching()).toEqual([]));
    expect(await c.undo()).toMatchObject({ ok: true });
    expect(status(c)).toMatchObject({ state: 'live' });
    await vi.waitFor(() => expect(matching()).toContain(original.id));

    // The same website again is sent nowhere (#2651): the host already serves it, and it is still live. The next
    // change is a delivery of its own, and so is the same website published anyway.
    expect(await publish(c, 'p2')).toMatchObject({ ok: true, upToDate: true });
    expect(status(c)).toMatchObject({ state: 'live', publishedAt: first.receipt.publishedAt });
    expect(published(c)).toEqual([ROW]);
    await rename(c, 'Bookshop & Café');
    expect(live()).toBe(original.id);
    expect((await publish(c, 'p3')).ok).toBe(true);
    // The mark moves to the delivery's own version.
    const third = c.snapshot()!.versions!.list[0];
    expect(third.name).toBe(ROW);
    expect(live()).toBe(third.id);
    expect((await publish(c, 'p3b', undefined, true)).ok).toBe(true);
    expect(published(c)).toEqual([ROW, ROW, ROW]);
    expect(live()).toBe(c.snapshot()!.versions!.list[0].id);
    expect(live()).not.toBe(third.id);

    // Restoring what was live first and publishing it puts it back.
    const key = c.snapshot()!.workspaceKey;
    const review = (await c.reviewVersion(original.id, key)).review!;
    expect((await c.restoreVersion(original.id, c.snapshot()!.revision, { files: review.files, replaced: review.replaced }, key)).ok).toBe(
      true
    );
    expect(status(c)).toMatchObject({ state: 'changes' });
    expect((await publish(c, 'p4')).ok).toBe(true);
    expect(status(c)).toMatchObject({ state: 'live' });
    expect(published(c)).toHaveLength(4);

    // A publish says nothing of the website export, and is still there at the next opening.
    expect(c.snapshot()!.unexported).toBeUndefined();
    await c.close();
    const again = await open(dir);
    expect(await again.c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(status(again.c)).toMatchObject({ state: 'live', by: 'host' }));
    expect((await again.c.hostingSetBinding(null)).ok).toBe(true);
    expect(status(again.c)).toBeUndefined();
  });

  it('records nothing for a publish that did not go live, and calls the site changed after one whose outcome is unknown', async () => {
    const { c, host, builder } = await bound();
    host.duringUpload = async () => {
      expect(c.hostingCancel('p1')).toBe('requested');
    };
    expect(await publish(c, 'p1')).toMatchObject({ ok: false, code: 'cancelled' });
    c.hostingServerBuilder = builder;
    expect(status(c)).toMatchObject({ state: 'never' });
    expect(published(c)).toEqual([]);

    host.duringUpload = async () => undefined;
    expect((await publish(c, 'p2')).ok).toBe(true);
    expect(status(c)).toMatchObject({ state: 'live' });
    host.duringUpload = async () => {
      c.hostingCancel('p3');
      throw new Error('socket hang up');
    };
    expect(status(c)?.liveVersion?.id).toBe(c.snapshot()!.versions!.list.find((v) => v.name === ROW)!.id);
    expect(await publish(c, 'p3', undefined, true)).toMatchObject({ ok: false, code: 'outcome-unknown' });
    expect(status(c)).toMatchObject({ state: 'changes' });
    // Whether the host has it or the publish before is unknown: no version is said to be live (#4216).
    expect(status(c)).not.toHaveProperty('liveVersion');
    expect(published(c)).toEqual([ROW]);
    // Refused by the host: nothing is listed, and what it holds is as it was. What is live is looked at first (#2656).
    host.duringUpload = async () => undefined;
    expect(await c.hostingCheckLive(((await c.hostingBinding()) as { binding: { id: string } }).binding.id)).toMatchObject({
      ok: true,
      status: 'unchanged'
    });
    expect((await publish(c, 'p4', undefined, true)).ok).toBe(true);
    host.duringUpload = async () => {
      throw new HostingError('failed', 'The host is full.');
    };
    expect(await publish(c, 'p5', undefined, true)).toMatchObject({ ok: false, code: 'failed' });
    expect(status(c)).toMatchObject({ state: 'live' });
    expect(published(c)).toEqual([ROW, ROW]);
  });

  it('does not call the site live when the project closed while a publish was being sent', async () => {
    const { c, dir, host } = await bound();
    expect((await publish(c, 'p1')).ok).toBe(true);
    let sending!: () => void;
    const reached = new Promise<void>((r) => (sending = r));
    host.duringUpload = async (request) => {
      // Said before anything is sent, so an app stopped here says so at its next opening.
      expect(JSON.parse(readFileSync(join(dir, '.siteorigin', 'publish-history.json'), 'utf8')).host.unconfirmed).toBe(true);
      sending();
      await new Promise((_resolve, reject) =>
        request.signal.addEventListener('abort', () => reject(new Error('socket hang up')), { once: true })
      );
    };
    const run = publish(c, 'p2', undefined, true);
    await reached;
    await c.close();
    await run;
    const again = await open(dir);
    expect(await again.c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(status(again.c)).toMatchObject({ state: 'changes' }));
  });

  it('does not call the site live after a deployment the host confirmed without saying where', async () => {
    const { c, host } = await bound();
    expect((await publish(c, 'p1')).ok).toBe(true);
    const adapter = host.adapter;
    c.hostingProviders = {
      netlify: { ...adapter, deployFiles: async (token, request) => ({ ...(await adapter.deployFiles(token, request)), url: '' }) }
    };
    expect(await publish(c, 'p2', undefined, true)).toMatchObject({ ok: false, code: 'failed' });
    expect(status(c)).toMatchObject({ state: 'changes' });
    expect(published(c)).toEqual([ROW]);
  });

  it('sends nothing once another app has taken the project over while the publish was marked', async () => {
    const { c, host } = await bound();
    expect((await publish(c, 'p1')).ok).toBe(true);
    const real = ProjectSession.prototype.whileOwner;
    env.duringBuild = async () => {
      vi.spyOn(ProjectSession.prototype, 'whileOwner').mockImplementationOnce(async function (
        this: InstanceType<typeof ProjectSession>,
        fn
      ) {
        const done = await real.call(this, fn);
        vi.spyOn(this, 'stillOwner').mockResolvedValue(false);
        return done;
      });
    };
    expect(await publish(c, 'p2')).toMatchObject({ ok: false, code: 'read-only' });
    expect(host.deploys).toHaveLength(1);
  });

  it('tells the editor of a target as it is chosen and let go, with no change to the project', async () => {
    const { c, sent } = await bound();
    const told = () =>
      sent.flatMap((m) =>
        (m as [string, { fields?: Record<string, unknown>; dropped?: string[] }])[0] === 'project:changed'
          ? [(m as [string, { fields?: Record<string, unknown>; dropped?: string[] }])[1]]
          : []
      );
    expect(told().some((p) => p.fields?.publishStatus)).toBe(true);
    expect((await c.hostingSetBinding(null)).ok).toBe(true);
    expect(told().some((p) => p.dropped?.includes('publishStatus'))).toBe(true);
  });

  it('keeps what was sent, not what the project held by the time the host answered', async () => {
    const { c, host } = await bound();
    host.duringUpload = async () => void (await rename(c, 'Edited during the upload'));
    const sent = await publish(c, 'p1');
    expect(sent).toMatchObject({ ok: true, laterEdits: true });
    expect(status(c)).toMatchObject({ state: 'changes' });
    // Its version holds what was sent too.
    const row = c.snapshot()!.versions!.list.find((v) => v.name === ROW)!;
    const review = (await c.reviewVersion(row.id, c.snapshot()!.workspaceKey)).review!;
    expect(
      (
        await c.restoreVersion(
          row.id,
          c.snapshot()!.revision,
          { files: review.files, replaced: review.replaced },
          c.snapshot()!.workspaceKey
        )
      ).ok
    ).toBe(true);
    expect(c.snapshot()!.state.site.name).toBe('Bookshop');
    expect(status(c)).toMatchObject({ state: 'live' });
    expect(await c.undo()).toMatchObject({ ok: true });
    expect(await c.undo()).toMatchObject({ ok: true });
    expect(status(c)).toMatchObject({ state: 'live' });
  });

  it('sees a file written by hand changed since the publish', async () => {
    const { c, dir } = await bound();
    expect((await publish(c, 'p1')).ok).toBe(true);
    expect(status(c)).toMatchObject({ state: 'live' });
    // Focusing the window looks again half a second later: that wait is skipped here, the look itself is not.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const focused = async () => {
      c.windowFocused();
      await vi.advanceTimersByTimeAsync(500);
    };
    // A folder of the author's inside the library's, whatever its files are named.
    mkdirSync(join(dir, 'static', 'assets', 'manuals'), { recursive: true });
    writeFileSync(join(dir, 'static', 'assets', 'manuals', 'guide-deadbeef.pdf'), 'guide\n');
    await focused();
    await vi.waitFor(() => expect(status(c)).toMatchObject({ state: 'changes' }), { timeout: 10_000 });
    rmSync(join(dir, 'static', 'assets', 'manuals'), { recursive: true });
    await focused();
    await vi.waitFor(() => expect(status(c)).toMatchObject({ state: 'live' }), { timeout: 10_000 });
    // In the library's folder too, under a name no import has.
    writeFileSync(join(dir, 'static', 'assets', 'handbook.pdf'), 'handbook\n');
    await focused();
    await vi.waitFor(() => expect(status(c)).toMatchObject({ state: 'changes' }), { timeout: 10_000 });
    rmSync(join(dir, 'static', 'assets', 'handbook.pdf'));
    await focused();
    await vi.waitFor(() => expect(status(c)).toMatchObject({ state: 'live' }), { timeout: 10_000 });
    writeFileSync(join(dir, 'static', 'notes.txt'), 'Opening hours\n');
    await focused();
    await vi.waitFor(() => expect(status(c)).toMatchObject({ state: 'changes' }), { timeout: 10_000 });
    rmSync(join(dir, 'static', 'notes.txt'));
    await focused();
    await vi.waitFor(() => expect(status(c)).toMatchObject({ state: 'live' }), { timeout: 10_000 });
    vi.useRealTimers();
  });
});

describe('the digest of what a publish hands the host (#2651)', () => {
  type File = import('../../src/main/hosting/provider').DeployFile;
  const file = (path: string, text: string, extra: Partial<File> = {}): File => ({
    path,
    size: text.length,
    sha1: createHash('sha1').update(text).digest('hex'),
    sha256: createHash('sha256').update(text).digest('hex'),
    read: async () => Buffer.from(text),
    ...extra
  });
  const artifact = (
    over: { entries?: string[]; server?: File[]; links?: File[]; config?: File[]; assets?: File[]; provider?: 'netlify' | 'vercel' } = {}
  ) => ({
    provider: over.provider ?? ('netlify' as const),
    assets: { dir: 'build', files: over.assets ?? [file('index.html', '<p>Home</p>')] },
    server: {
      dir: '.netlify/v1',
      entries: over.entries ?? ['functions/render.mjs'],
      files: over.server ?? [file('functions/render.mjs', 'export {}'), file('server/index.js', 'run()')],
      links: over.links ?? []
    },
    config: { dir: '.netlify/v1', files: over.config ?? [file('config.json', '{}')] }
  });

  it('is the same for the same files in any order, and changes with any byte, path, flag, part, entry, host or packaging', () => {
    const files = [file('index.html', '<p>Home</p>'), file('about/index.html', '<p>About</p>')];
    const base = deployDigest({ files }, '1.0.0');
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(deployDigest({ files: [...files].reverse() }, '1.0.0')).toBe(base);
    const statics = [
      deployDigest({ files: [file('index.html', '<p>Home!</p>'), files[1]] }, '1.0.0'),
      deployDigest({ files: [file('home.html', '<p>Home</p>'), files[1]] }, '1.0.0'),
      deployDigest({ files: [files[0]] }, '1.0.0'),
      deployDigest({ files: [file('index.html', '<p>Home</p>', { executable: true }), files[1]] }, '1.0.0'),
      deployDigest({ files }, '1.0.1')
    ];
    const full = deployDigest({ artifact: artifact() }, '1.0.0');
    const fulls = [
      deployDigest({ artifact: artifact({ entries: ['server/index.js'] }) }, '1.0.0'),
      deployDigest({ artifact: artifact({ provider: 'vercel' }) }, '1.0.0'),
      // The same file in another part of the build.
      deployDigest({ artifact: artifact({ config: [file('config.json', '{}'), file('index.html', '<p>Home</p>')], assets: [] }) }, '1.0.0'),
      deployDigest({ artifact: artifact({ links: [file('functions/alias', 'render', { link: true })] }) }, '1.0.0'),
      deployDigest(
        { artifact: artifact({ server: [file('functions/render.mjs', 'export {}'), file('server/index.js', 'run(1)')] }) },
        '1.0.0'
      )
    ];
    // Each changed alone, the lists the same lengths: the bytes at the same size, a flag, a part's folder, two parts' files swapped.
    fulls.push(
      deployDigest(
        { artifact: artifact({ server: [file('functions/render.mjs', 'export {}'), file('server/index.js', 'run[]')] }) },
        '1.0.0'
      ),
      deployDigest(
        { artifact: artifact({ server: [file('functions/render.mjs', 'export {}', { link: true }), file('server/index.js', 'run()')] }) },
        '1.0.0'
      ),
      deployDigest({ artifact: { ...artifact(), config: { dir: '.netlify/v2', files: [file('config.json', '{}')] } } }, '1.0.0'),
      deployDigest({ artifact: artifact({ assets: [file('config.json', '{}')], config: [file('index.html', '<p>Home</p>')] }) }, '1.0.0')
    );
    statics.push(deployDigest({ files: [file('index.html', '<p>Hame</p>'), files[1]] }, '1.0.0'));
    expect(new Set([base, ...statics, full, ...fulls]).size).toBe(2 + statics.length + fulls.length);
    // A full site's lists in another order are the same build.
    expect(
      deployDigest(
        { artifact: artifact({ server: [file('server/index.js', 'run()'), file('functions/render.mjs', 'export {}')] }) },
        '1.0.0'
      )
    ).toBe(full);
  });
});

describe('the author’s own domains on the target, from the Publish dialog (#2645)', () => {
  it('adds a domain at the host, lists and checks it as the host has it, and removes it', async () => {
    const { c, host, binding } = await bound();
    expect(await c.hostingDomains(binding.id)).toEqual({ ok: true, domains: [] });
    // As the author typed it: trimmed and in lower case before the host is asked.
    const added = await c.hostingAddDomain({ bindingId: binding.id, name: '  WWW.Books.Example ' });
    expect(added).toEqual({
      ok: true,
      domain: {
        name: 'www.books.example',
        status: 'waiting-dns',
        records: [{ type: 'CNAME', name: 'www.books.example', value: expect.stringMatching(/\.netlify\.app$/) }],
        needsManagedDns: false
      }
    });
    // Adding it again reports it again.
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'www.books.example' })).toEqual(added);
    const apex = await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example' });
    expect(apex).toMatchObject({ ok: true, domain: { name: 'books.example', records: [{ type: 'ALIAS', or: [{ type: 'A' }] }] } });
    expect(await c.hostingDomains(binding.id)).toMatchObject({
      ok: true,
      domains: [{ name: 'www.books.example' }, { name: 'books.example' }]
    });

    host.progressDomain('www.books.example', { status: 'issuing-certificate' });
    expect(await c.hostingCheckDomain({ bindingId: binding.id, name: 'www.books.example' })).toEqual({
      ok: true,
      domain: { name: 'www.books.example', status: 'issuing-certificate', records: [], needsManagedDns: false }
    });
    host.progressDomain('www.books.example', { status: 'live' });
    expect(await c.hostingCheckDomain({ bindingId: binding.id, name: 'www.books.example' })).toMatchObject({
      ok: true,
      domain: { status: 'live' }
    });

    expect(await c.hostingRemoveDomain({ bindingId: binding.id, name: 'books.example' })).toEqual({ ok: true });
    expect(await c.hostingDomains(binding.id)).toMatchObject({ ok: true, domains: [{ name: 'www.books.example' }] });
    expect(await c.hostingCheckDomain({ bindingId: binding.id, name: 'books.example' })).toMatchObject({ ok: false, code: 'not-found' });
    // Removing one the target doesn't have does nothing.
    expect(await c.hostingRemoveDomain({ bindingId: binding.id, name: 'books.example' })).toEqual({ ok: true });
  });

  it('says what removing a domain would do to its DNS, and which record a removal left there, never with a saved secret (#3326)', async () => {
    const { c, host, binding } = await bound();
    const asking = { bindingId: binding.id, name: 'www.books.example' };
    // A host where the app makes no records of its own leaves DNS as it is.
    expect(await c.hostingDomainDns(asking)).toEqual({ ok: true, dns: { record: 'kept', www: 'kept' } });
    expect(await c.hostingDomainDns({ bindingId: binding.id, name: 'https://books.example/' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.hostingDomainDns({ ...asking, bindingId: `hb_${'0'.repeat(24)}` })).toMatchObject({ ok: false, code: 'not-bound' });

    const asked: unknown[] = [];
    host.adapter.domainDns = async (_token, target, name) => (asked.push([target.siteId, name]), { record: 'made', www: 'kept' });
    expect(await c.hostingDomainDns(asking)).toEqual({ ok: true, dns: { record: 'made', www: 'kept' } });
    expect(asked).toEqual([[binding.siteId, 'www.books.example']]);
    // The redirect from www the app made goes too (#3328); anything else a host says is not known.
    host.adapter.domainDns = async () => ({ record: 'kept', www: 'made' });
    expect(await c.hostingDomainDns(asking)).toEqual({ ok: true, dns: { record: 'kept', www: 'made' } });
    host.adapter.domainDns = async () => ({ record: 'gone', www: undefined }) as never;
    expect(await c.hostingDomainDns(asking)).toEqual({ ok: true, dns: { record: 'unknown', www: 'unknown' } });
    host.adapter.domainDns = async () => {
      throw new Error('The host broke.');
    };
    expect(await c.hostingDomainDns(asking)).toEqual({ ok: true, dns: { record: 'unknown', www: 'unknown' } });

    // The domain came off, so it is a removal, with what it left.
    host.adapter.removeDomain = async (token) => ({ left: `The record is still there, says ${token}.` });
    const removed = await c.hostingRemoveDomain(asking);
    expect(removed).toEqual({ ok: true, left: 'The record is still there, says [secret].' });
    expect(JSON.stringify(removed)).not.toContain(FAKE_HOST_TOKEN);
  });

  it('says who runs the DNS of a record’s name, and asks nothing of DNS for what is no record’s name or holds a saved token', async () => {
    const { c, binding } = await bound();
    const manager = { zone: 'books.example', companies: [], nameservers: ['clusterdns.example'] };
    const asked: (readonly string[])[] = [];
    c.hostingDns = { managerOf: async (names) => (asked.push(names), manager) };
    expect(await c.hostingDnsManager(['www.books.example', '_acme-challenge.books.example'])).toEqual(manager);
    for (const names of [undefined, 'www.books.example', [], ['books'], ['https://books.example/'], [42], Array(9).fill('books.example')])
      expect(await c.hostingDnsManager(names)).toBeNull();
    // A token a DNS name can hold, saved as another connection's.
    await c.hostingCredentials.connect('vercel', 'Other team', { kind: 'token', token: 'harbourkey7781harbourkey7781' });
    expect(await c.hostingDnsManager(['harbourkey7781harbourkey7781.books.example'])).toBeNull();
    expect(asked).toEqual([['www.books.example', '_acme-challenge.books.example']]);
    c.hostingDns = { managerOf: async () => Promise.reject(new Error('DNS is down.')) };
    expect(await c.hostingDnsManager(['www.books.example'])).toBeNull();
    // A lookup still out holds up neither an add nor the list.
    let started = false;
    c.hostingDns = { managerOf: () => ((started = true), new Promise(() => {})) };
    void c.hostingDnsManager(['www.books.example']);
    await vi.waitFor(() => expect(started).toBe(true));
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'www.books.example' })).toMatchObject({ ok: true });
    expect(await c.hostingDomains(binding.id)).toMatchObject({ ok: true, domains: [{ name: 'www.books.example' }] });
  });

  it('sends www to a domain only when the author asked, and adds the domain whatever comes of it, never with a saved secret (#3328)', async () => {
    const { c, host, binding } = await bound();
    const asked: unknown[] = [];
    host.adapter.redirectWww = async (token, target, name) => (
      asked.push([target.siteId, name]),
      { status: 'skipped', reason: `www.${name} is not sent to ${name}: the token ${token} may not.` }
    );
    // Not asked for: the host is never asked, and the add says nothing of www.
    const plain = await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example' });
    expect(plain).toMatchObject({ ok: true, domain: { name: 'books.example' } });
    expect(plain).not.toHaveProperty('www');
    // Only `true` asks for it.
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example', www: 'yes' } as never)).not.toHaveProperty('www');
    expect(asked).toEqual([]);

    const skipped = await c.hostingAddDomain({ bindingId: binding.id, name: 'Books.Example', www: true });
    expect(skipped).toMatchObject({
      ok: true,
      domain: { name: 'books.example' },
      www: { status: 'skipped', reason: 'www.books.example is not sent to books.example: the token [secret] may not.' }
    });
    expect(JSON.stringify(skipped)).not.toContain(FAKE_HOST_TOKEN);
    expect(asked).toEqual([[binding.siteId, 'books.example']]);

    host.adapter.redirectWww = async () => ({ status: 'made' });
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example', www: true })).toMatchObject({
      ok: true,
      domain: { name: 'books.example' },
      www: { status: 'made' }
    });
    // Nothing to say (a subdomain): nothing said.
    host.adapter.redirectWww = async () => null;
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'www.books.example', www: true })).not.toHaveProperty('www');
    // The host broke or took too long: the domain is still added, and its www said to be skipped.
    host.adapter.redirectWww = async () => {
      throw new Error('The host broke.');
    };
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example', www: true })).toMatchObject({
      ok: true,
      domain: { name: 'books.example' },
      www: {
        status: 'skipped',
        reason: expect.stringMatching(/^www\.books\.example is not sent to books\.example: .*Add books\.example again/)
      }
    });
    // A domain the host refused is not sent anything.
    asked.length = 0;
    host.adapter.redirectWww = async (_token, _target, name) => (asked.push(name), { status: 'made' });
    host.adapter.addDomain = async () => {
      throw new HostingError('domain-in-use', 'Another site has it.');
    };
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example', www: true })).toMatchObject({
      ok: false,
      code: 'domain-in-use'
    });
    // Nor one whose answer could not be read as a domain.
    host.adapter.addDomain = async () => ({ name: 42 }) as never;
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example', www: true })).toMatchObject({ ok: false });
    expect(asked).toEqual([]);
  });

  it('says a domain the host added was added when sending its www to it outlasts the call’s time, and holds publishing until it stops (#3328)', async () => {
    const { c, host, binding } = await bound();
    let stopped: AbortSignal | undefined;
    let finish!: () => void;
    // A host that never hears it was called off: only finishing ends its call.
    host.adapter.redirectWww = (_token, _target, _name, signal) => (
      (stopped = signal),
      new Promise((resolve) => (finish = () => resolve({ status: 'made' })))
    );
    // The domain itself takes 20 s of the call's time.
    const attach = host.adapter.addDomain!;
    let attaching = false;
    host.adapter.addDomain = (token, target, name, signal) => (
      (attaching = true),
      new Promise((resolve) => setTimeout(resolve, 20_000)).then(() => attach(token, target, name, signal))
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const adding = c.hostingAddDomain({ bindingId: binding.id, name: 'books.example', www: true });
      let said: unknown = null;
      void adding.then((r) => (said = r));
      await vi.waitFor(() => expect(attaching).toBe(true));
      await vi.advanceTimersByTimeAsync(20_000);
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      await vi.advanceTimersByTimeAsync(37_000);
      expect(stopped?.aborted).toBe(true);
      expect(said).toBeNull();
      // Its answer comes before the call's own deadline, which would say the add failed.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(said).toMatchObject({
        ok: true,
        domain: { name: 'books.example' },
        www: {
          status: 'skipped',
          reason:
            'www.books.example is not sent to books.example: the host did not answer in time. Add books.example again to try once more.'
        }
      });
    } finally {
      vi.useRealTimers();
    }
    // The host may still make the redirect: no other target is chosen until it has answered.
    expect(await c.hostingSetBinding(netlifySite(binding.siteId, binding.siteName))).toMatchObject({ ok: false, code: 'busy' });
    finish();
    await vi.waitFor(async () =>
      expect(await c.hostingSetBinding(netlifySite(binding.siteId, binding.siteName))).toMatchObject({ ok: true })
    );
  });

  it('refuses what isn’t a domain, a target that isn’t the project’s, and a host that can’t take domains', async () => {
    const { c, host, binding } = await bound();
    for (const name of ['https://books.example/', 'books', '', 42, 'books.example:8080'])
      expect(await c.hostingAddDomain({ bindingId: binding.id, name })).toMatchObject({
        ok: false,
        code: 'invalid',
        message: expect.stringContaining('domain name')
      });
    expect(await c.hostingDomains(`hb_${'0'.repeat(24)}`)).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await c.hostingAddDomain({ bindingId: 'nope', name: 'books.example' })).toMatchObject({ ok: false, code: 'invalid' });
    // One method missing, or a claim that isn't true: the host is never asked.
    const asked: string[] = [];
    const watched = Object.fromEntries(
      (['addDomain', 'listDomains', 'getDomain', 'removeDomain'] as const).map((m) => [m, async () => void asked.push(m)])
    );
    const adapters = [
      ...(['addDomain', 'listDomains', 'getDomain', 'removeDomain'] as const).map((m) => ({ ...host.adapter, ...watched, [m]: undefined })),
      { ...host.adapter, ...watched, capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: false } } } }
    ];
    for (const adapter of adapters) {
      c.hostingProviders = { netlify: adapter as typeof host.adapter };
      expect(await c.hostingDomains(binding.id)).toMatchObject({
        ok: false,
        code: 'unsupported-target',
        message: expect.stringContaining('Netlify’s own settings')
      });
      expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example' })).toMatchObject({
        ok: false,
        code: 'unsupported-target'
      });
    }
    expect(asked).toEqual([]);
    expect(host.domains.size).toBe(0);
  });

  it('changes no domain while a publish is under way, and holds a publish and a new target while one is being changed', async () => {
    const { c, host, binding } = await bound();
    // A publish held in its build: no domain is added, checked or removed meanwhile.
    let building!: () => void;
    const reached = new Promise<void>((r) => (building = r));
    let finish!: () => void;
    const held = new Promise<void>((r) => (finish = r));
    env.duringBuild = async () => {
      building();
      await held;
    };
    const publishing = publish(c, 'domains-1');
    await reached;
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'www.books.example' })).toMatchObject({ ok: false, code: 'busy' });
    expect(await c.hostingCheckDomain({ bindingId: binding.id, name: 'www.books.example' })).toMatchObject({ ok: false, code: 'busy' });
    expect(await c.hostingRemoveDomain({ bindingId: binding.id, name: 'www.books.example' })).toMatchObject({ ok: false, code: 'busy' });
    // Listing changes nothing, so it goes on.
    expect(await c.hostingDomains(binding.id)).toEqual({ ok: true, domains: [] });
    finish();
    env.duringBuild = null;
    expect(await publishing).toMatchObject({ ok: true });
    expect(host.domains.size).toBe(0);

    // A domain being added: no publish starts and no other target is chosen until the host answers.
    const add = host.adapter.addDomain!;
    let asked!: () => void;
    const atHost = new Promise<void>((r) => (asked = r));
    let answer!: () => void;
    const answered = new Promise<void>((r) => (answer = r));
    host.adapter.addDomain = async (...args) => {
      asked();
      await answered;
      return add(...args);
    };
    const adding = c.hostingAddDomain({ bindingId: binding.id, name: 'www.books.example' });
    await atHost;
    host.adapter.readProductionUrl = async () => 'https://bookshop.netlify.app/';
    expect(await publish(c, 'domains-2')).toMatchObject({ ok: false, code: 'busy' });
    expect(await c.hostingProductionUrl(undefined, binding.id)).toMatchObject({ ok: false, code: 'busy' });
    const other = await c.hostingCreateSite('netlify', 'team_books', 'bookshop-two');
    if (!other.ok) throw new Error(other.message);
    expect(await c.hostingSetBinding(netlifySite(other.site.id, other.site.name))).toMatchObject({ ok: false, code: 'busy' });
    answer();
    expect(await adding).toMatchObject({ ok: true, domain: { name: 'www.books.example' } });
    expect(await c.hostingProductionUrl(undefined, binding.id)).toEqual({ ok: true, url: 'https://bookshop.netlify.app/' });
    host.adapter.addDomain = add;

    // A check of a domain the target has holds nothing up: another target can be chosen meanwhile.
    const get = host.adapter.getDomain!;
    let checking!: () => void;
    const atCheck = new Promise<void>((r) => (checking = r));
    let answerCheck!: () => void;
    const checked = new Promise<void>((r) => (answerCheck = r));
    host.adapter.getDomain = async (...args) => {
      checking();
      await checked;
      return get(...args);
    };
    const check = c.hostingCheckDomain({ bindingId: binding.id, name: 'www.books.example' });
    await atCheck;
    expect(await c.hostingSetBinding(netlifySite(binding.siteId, binding.siteName))).toMatchObject({ ok: true });
    answerCheck();
    expect(await check).toMatchObject({ ok: true, domain: { name: 'www.books.example' } });
    host.adapter.getDomain = get;

    // The target changed since the dialog read it: the host is not asked about the old one.
    expect(await c.hostingSetBinding(netlifySite(other.site.id, other.site.name))).toMatchObject({ ok: true });
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example' })).toMatchObject({ ok: false, code: 'not-bound' });
    expect([...host.domains.values()].flatMap((m) => [...m.keys()])).toEqual(['www.books.example']);
  });

  it('bounds each call to the host, and says one that took too long', async () => {
    const { c, host, binding } = await bound();
    const signals: unknown[] = [];
    // A host that ran out of time: the adapter ends the call as called off.
    host.adapter.listDomains = async (_token, _target, signal) => {
      signals.push(signal);
      throw new HostingError('cancelled', 'Canceled.');
    };
    host.adapter.addDomain = async (_token, _target, _name, signal) => {
      signals.push(signal);
      throw new HostingError('cancelled', 'Canceled.');
    };
    const slow = { ok: false, code: 'failed', message: 'The host took too long to answer. Check the domains again in a moment.' };
    expect(await c.hostingDomains(binding.id)).toEqual(slow);
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example' })).toEqual(slow);
    expect(signals).toHaveLength(2);
    for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
  });

  it('frees the dialog from a host still working past the deadline, and holds publishing until its call ends', async () => {
    const { c, host, binding } = await bound();
    let finish!: () => void;
    host.adapter.addDomain = () =>
      new Promise(
        (resolve) => (finish = () => resolve({ name: 'www.books.example', status: 'waiting-dns', records: [], needsManagedDns: false }))
      );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const adding = c.hostingAddDomain({ bindingId: binding.id, name: 'www.books.example' });
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      await vi.advanceTimersByTimeAsync(64_000);
      let said: unknown = null;
      void adding.then((r) => (said = r));
      await vi.advanceTimersByTimeAsync(0);
      expect(said).toBeNull();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await adding).toEqual({
        ok: false,
        code: 'failed',
        message: 'The host took too long to answer. Check the domains again in a moment.'
      });
    } finally {
      vi.useRealTimers();
    }
    // The host may still add it: no other target is chosen until it has answered.
    expect(await c.hostingSetBinding(netlifySite(binding.siteId, binding.siteName))).toMatchObject({ ok: false, code: 'busy' });
    finish();
    await vi.waitFor(async () =>
      expect(await c.hostingSetBinding(netlifySite(binding.siteId, binding.siteName))).toMatchObject({ ok: true })
    );
  });

  it('never sends the host, or says back, a saved token typed as a domain, nor shows a domain named with one', async () => {
    const { c, host, binding } = await bound();
    const label = 'harbourkey7781harbourkey7781';
    // A token a DNS name can hold, saved as another connection's.
    await c.hostingCredentials.connect('vercel', 'Other team', { kind: 'token', token: 'harbourkey7781harbourkey7781' });
    const asked: string[] = [];
    const add = host.adapter.addDomain!;
    host.adapter.addDomain = async (token, target, name, signal) => (asked.push(name), add(token, target, name, signal));
    const typed = await c.hostingAddDomain({ bindingId: binding.id, name: `${label}.books.example` });
    expect(typed).toMatchObject({ ok: false, code: 'invalid' });
    expect(JSON.stringify(typed)).not.toContain(label);
    expect(asked).toEqual([]);
    // A web server's saved password is one too.
    const values = c.webServerCredentials.values.bind(c.webServerCredentials);
    c.webServerCredentials.values = async () => [...(await values()), 'harbourpass9912harbourpass'];
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'harbourpass9912harbourpass.books.example' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(asked).toEqual([]);
    host.adapter.listDomains = async () => [{ name: `${label}.books.example`, status: 'live', records: [], needsManagedDns: false }];
    expect(await c.hostingDomains(binding.id)).toMatchObject({ ok: false, code: 'failed' });
  });

  it('says the host’s own refusals, and never shows a record holding a saved token or one it can’t read', async () => {
    const { c, host, binding } = await bound();
    const add = host.adapter.addDomain!;
    host.adapter.addDomain = async () => {
      throw new HostingError(
        'managed-dns-required',
        'Cloudflare Pages serves books.example only once its DNS is on this Cloudflare account.'
      );
    };
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example' })).toEqual({
      ok: false,
      code: 'managed-dns-required',
      message: 'Cloudflare Pages serves books.example only once its DNS is on this Cloudflare account.'
    });
    host.adapter.addDomain = async () => {
      throw new HostingError('domain-in-use', `books.example is already attached to another site (${TOKEN}).`);
    };
    const inUse = await c.hostingAddDomain({ bindingId: binding.id, name: 'books.example' });
    expect(inUse).toMatchObject({ ok: false, code: 'domain-in-use' });
    expect(JSON.stringify(inUse)).not.toContain(TOKEN);

    host.adapter.addDomain = add;
    await c.hostingAddDomain({ bindingId: binding.id, name: 'www.books.example' });
    const target = [...host.domains.values()][0];
    // A record naming the token, or one whose value is no text: neither is shown, nor the domain with an incomplete set.
    target.get('www.books.example')!.records = [{ type: 'TXT', name: '_check.www.books.example', value: `verify=${TOKEN}` }];
    expect(await c.hostingCheckDomain({ bindingId: binding.id, name: 'www.books.example' })).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining('could not be read')
    });
    // None of the target's domains readable: said, never shown as a target with none.
    const unreadable = {
      ok: false,
      code: 'failed',
      message: 'The host’s answer about the site’s domains could not be read. Check again in a moment.'
    };
    expect(await c.hostingDomains(binding.id)).toEqual(unreadable);
    // A type a registrar's form would be given wrong, a value that is no text, a label longer than DNS allows.
    for (const record of [
      { type: 'MX', name: 'www.books.example', value: 'mail.books.example' },
      { type: 'CNAME', name: 'www.books.example', value: 42 },
      { type: 'TXT', name: `${'a'.repeat(64)}.books.example`, value: 'ok' },
      { type: 'CNAME', name: 'www books.example', value: 'x.netlify.app' }
    ]) {
      target.get('www.books.example')!.records = [record as never];
      expect(await c.hostingDomains(binding.id)).toEqual(unreadable);
    }
    // A challenge name with its underscore is one a registrar takes.
    target.get('www.books.example')!.records = [{ type: 'TXT', name: '_netlify-challenge.WWW.books.example', value: 'abc' }];
    expect(await c.hostingDomains(binding.id)).toMatchObject({
      ok: true,
      domains: [{ records: [{ type: 'TXT', name: '_netlify-challenge.www.books.example', value: 'abc' }] }]
    });
    // A failed domain always says why, in the host's words unless they hold a saved token.
    target.get('www.books.example')!.records = [];
    target.get('www.books.example')!.status = 'failed';
    expect(await c.hostingDomains(binding.id)).toEqual({
      ok: true,
      domains: [{ name: 'www.books.example', status: 'failed', reason: 'The host gave no reason.', records: [], needsManagedDns: false }]
    });
    target.get('www.books.example')!.reason = 'The CNAME points at another host.';
    expect(await c.hostingDomains(binding.id)).toMatchObject({ ok: true, domains: [{ reason: 'The CNAME points at another host.' }] });
    target.get('www.books.example')!.reason = `Refused for ${TOKEN}.`;
    expect(await c.hostingDomains(binding.id)).toMatchObject({ ok: true, domains: [{ reason: 'The host gave no reason.' }] });
    // A domain waiting for its DNS to move to the host says so, and a host that lists one twice is shown it once.
    host.adapter.listDomains = async () => [
      { name: 'books.example', status: 'waiting-dns', records: [], needsManagedDns: true },
      { name: 'books.example', status: 'live', records: [], needsManagedDns: false }
    ];
    expect(await c.hostingDomains(binding.id)).toEqual({
      ok: true,
      domains: [{ name: 'books.example', status: 'waiting-dns', records: [], needsManagedDns: true }]
    });
  });
});

describe('publishing a Password protected site to a host that checks the password (#2620)', () => {
  /** A site, set Password protected with no password of its own, bound to a fake Vercel or Netlify the way it is built. */
  async function protectedAt(provider: 'netlify' | 'vercel' | 'cloudflare', opts: { node?: boolean; answer?: () => Response } = {}) {
    const live = fakeLiveSite(opts.answer ?? (() => new Response('Authentication required', { status: 401 })));
    const at = await site(opts.node ? { node: true } : {});
    const host = fakeHost({ provider });
    at.c.hostingProviders = { [provider]: host.adapter };
    at.c.hostingSmoke = { fetch: live.fetch, budgetMs: 0, backoffMs: [0] };
    expect(await at.c.hostingConnect(provider, TOKEN)).toMatchObject({ ok: true });
    const mode: HostingPublishMode = opts.node ? 'full' : 'static';
    const kind = provider === 'cloudflare' ? (opts.node ? 'worker' : 'pages') : 'site';
    const made = await at.c.hostingCreateSite(provider, 'team_books', 'bookshop', kind);
    if (!made.ok) throw new Error(made.message);
    const set = await at.c.hostingSetBinding({ provider, accountId: 'team_books', kind, siteId: made.site.id, siteName: 'bookshop', mode });
    if (!set.ok || !set.binding) throw new Error(set.ok ? 'not bound' : set.message);
    // Left open to search engines, so Public and protected build the same files.
    const protect = async () =>
      expect((await at.c.apply({ operations: [{ type: 'site.update', visibility: 'password', noindex: false }] })).ok).toBe(true);
    const go = (extra: Record<string, unknown> = {}) => at.c.hostingPublish({ bindingId: set.binding!.id, mode, id: 'locked', ...extra });
    const sent = () => host.deploys.length + host.servers.length;
    return { ...at, host, live, protect, go, sent, mode };
  }

  for (const provider of ['vercel', 'netlify'] as const) {
    for (const node of [false, true]) {
      it(`sends a ${node ? 'full' : 'static'} site to ${provider} only once the author confirms its protection is on, then checks the host asks`, async () => {
        const at = await protectedAt(provider, { node });
        await at.protect();
        for (const extra of [{}, { hostProtected: false }])
          expect(await at.go(extra)).toMatchObject({
            ok: false,
            code: 'unsupported-target',
            message: expect.stringContaining('own protection can check a password for this website, so nothing was published')
          });
        expect(await at.go({ hostProtected: 'yes' })).toMatchObject({ ok: false, code: 'invalid' });
        expect(at.sent()).toBe(0);
        const r = await at.go({ hostProtected: true });
        if (!r.ok) throw new Error(r.message);
        expect(at.sent()).toBe(1);
        expect(r.receipt.smoke?.status).toBe('passed');
        expect(at.live.requests.length).toBeGreaterThan(1);
        expect(await at.c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: { smoke: { status: 'passed' } } } });
        // The same website again is still sent, and checked again: the host's protection may have changed since.
        expect(await at.go({ hostProtected: true })).toMatchObject({ ok: true });
        expect(at.sent()).toBe(2);
      }, 60_000);
    }
  }

  it('says a site the host serves to anyone may be open, keeping its receipt, and sends it again to check again', async () => {
    const at = await protectedAt('netlify', {
      answer: () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } })
    });
    await at.protect();
    expect(await at.go({ hostProtected: true })).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      message: expect.stringContaining('It may be open to anyone'),
      receipt: { mode: 'static', smoke: { status: 'failed' } }
    });
    expect(await at.c.hostingBinding()).toMatchObject({
      ok: true,
      binding: { receipt: { hostProtected: true, smoke: { status: 'failed' } } }
    });
    expect(await at.go({ hostProtected: true })).toMatchObject({ ok: false, code: 'smoke-failed' });
    expect(at.sent()).toBe(2);
    // Public again, built the same or not, it is sent: the password check stands for no open website's.
    expect((await at.c.apply({ operations: [{ type: 'site.update', visibility: 'public' }] })).ok).toBe(true);
    const open = await at.go();
    expect(open).toMatchObject({ ok: true });
    expect(open).not.toHaveProperty('upToDate');
    expect(at.sent()).toBe(3);
  }, 60_000);

  it('uploads nothing of a site protected while it was being built, without the confirmation', async () => {
    const at = await protectedAt('netlify');
    env.duringBuild = async () => {
      env.duringBuild = null;
      await at.protect();
    };
    expect(await at.go()).toMatchObject({ ok: false, message: expect.stringContaining('so nothing was published') });
    expect(at.sent()).toBe(0);
  }, 60_000);

  it('uploads nothing of a site protected during the last look at the host before the upload', async () => {
    const at = await protectedAt('netlify');
    const read = at.host.adapter.liveDeployment.bind(at.host.adapter);
    // The first look comes before the build; the second just before the upload.
    let looks = 0;
    at.host.adapter.liveDeployment = async (...args) => {
      const live = await read(...args);
      if (++looks === 2) await at.protect();
      return live;
    };
    expect(await at.go()).toMatchObject({ ok: false, message: expect.stringContaining('so nothing was published') });
    expect(looks).toBeGreaterThanOrEqual(2);
    expect(at.sent()).toBe(0);
  }, 60_000);

  it('uploads nothing of a site protected during the last look before it goes live, nor sends it again', async () => {
    const at = await protectedAt('netlify');
    const deploy = at.host.adapter.deployFiles.bind(at.host.adapter);
    let retried: unknown;
    at.host.adapter.deployFiles = async (token, request) => {
      // Protected once the upload is under way: the next request that could put it live is never made.
      await at.protect();
      try {
        request.beforeRetry!();
      } catch (e) {
        retried = e;
      }
      return deploy(token, request);
    };
    expect(await at.go()).toMatchObject({ ok: false, message: expect.stringContaining('so nothing was published') });
    expect(retried).toMatchObject({ message: expect.stringContaining('so nothing was published') });
    expect(at.sent()).toBe(0);
  }, 60_000);

  it('never publishes one to Cloudflare on a confirmation of its own protection, only with the site’s password (#2619)', async () => {
    const at = await protectedAt('cloudflare');
    await at.protect();
    for (const extra of [{}, { hostProtected: true }])
      expect(await at.go(extra)).toMatchObject({
        ok: false,
        code: 'unsupported-target',
        message: expect.stringContaining('no password is set, so nothing was published')
      });
    expect(at.sent()).toBe(0);
  });
});

describe('records in a Cloudflare Pages domain’s way, replaced and put back through the controller (#3327)', () => {
  const CF_TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
  const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';
  const PAGES_DEV = 'bookshop-7qx.pages.dev';
  const OLD = () => [
    { id: 'rec-old4', type: 'A', name: 'shop.books.example', content: '192.0.2.10', proxied: false, ttl: 300 },
    { id: 'rec-old6', type: 'AAAA', name: 'shop.books.example', content: '2001:db8::1', proxied: true, ttl: 1 }
  ];
  const SHOWN = [
    { type: 'A', value: '192.0.2.10', proxied: false },
    { type: 'AAAA', value: '2001:db8::1', proxied: true }
  ];
  const KEPT = [
    { type: 'A', content: '192.0.2.10', proxied: false, ttl: 300 },
    { type: 'AAAA', content: '2001:db8::1', proxied: true, ttl: 1 }
  ];

  afterEach(() => vi.unstubAllGlobals());

  /** A project bound to the Pages project `bookshop` at the fake Cloudflare, whose zone books.example has OLD at shop.books.example. */
  async function pages() {
    const cf = fakeCloudflare({ token: CF_TOKEN });
    cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
    cf.zones.push({ id: 'zone1'.padEnd(32, '0'), name: 'books.example', account: ACCOUNT, records: OLD() });
    vi.stubGlobal('fetch', cf.fetch);
    const at = await site();
    const fresh = new Controller(() => null);
    controllers.push(fresh);
    at.c.hostingProviders = { cloudflare: fresh.hostingProviders.cloudflare! };
    expect(await at.c.hostingConnect('cloudflare', CF_TOKEN)).toMatchObject({ ok: true });
    expect(await at.c.hostingCreateSite('cloudflare', ACCOUNT, 'Bookshop', 'pages')).toMatchObject({ ok: true, site: { id: 'bookshop' } });
    const set = await at.c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: ACCOUNT,
      kind: 'pages',
      siteId: 'bookshop',
      siteName: 'bookshop',
      mode: 'static'
    });
    if (!set.ok || !set.binding) throw new Error('not bound');
    const zone = cf.zones[0];
    const records = (name = 'shop.books.example') =>
      zone.records.filter((r) => r.name === name).map((r) => `${r.type} ${r.content} ${r.proxied} ${r.ttl ?? 1}`);
    const dnsWrites = () =>
      cf.requests
        .filter((r) => r.method !== 'GET' && r.path.startsWith('/zones/'))
        .map((r) => `${r.method} ${r.path.replace(zone.id, 'zone')}`);
    const attached = () => (cf.domains.get(`${ACCOUNT}/bookshop`) ?? []).map((d) => d.name);
    const kept = async () => {
      const b = await at.c.hostingBinding();
      return b.ok ? b.binding?.replacedDns : 'unread';
    };
    return { ...at, cf, zone, binding: set.binding, records, dnsWrites, attached, kept };
  }

  it('offers every record in the way, replaces them once the author agrees, keeps them with the target, and puts them back on removal', async () => {
    const { c, dir, zone, binding, records, dnsWrites, attached, kept } = await pages();
    const asking = { bindingId: binding.id, name: 'shop.books.example' };
    const offer = await c.hostingAddDomain(asking);
    expect(offer).toEqual({
      ok: false,
      code: 'dns-conflict',
      message: 'shop.books.example already has 2 DNS records in the Cloudflare DNS of books.example that send visitors somewhere else.',
      zone: 'books.example',
      records: SHOWN,
      confirm: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)
    });
    if (offer.ok || offer.code !== 'dns-conflict') throw new Error('no offer');
    // Asked, and nothing changed: no record, and no domain attached.
    expect(dnsWrites()).toEqual([]);
    expect(attached()).toEqual([]);
    // A confirmation that is not the one given replaces nothing; one that is no confirmation is refused outright.
    expect(await c.hostingAddDomain({ ...asking, replace: 'A'.repeat(43) })).toEqual(offer);
    expect(await c.hostingAddDomain({ ...asking, replace: 'nope' })).toMatchObject({ ok: false, code: 'invalid' });
    // Given for one domain, it stands for no other.
    zone.records.push({ id: 'rec-cart', type: 'A', name: 'cart.books.example', content: '192.0.2.10', proxied: false, ttl: 300 });
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'cart.books.example', replace: offer.confirm })).toMatchObject({
      ok: false,
      code: 'dns-conflict',
      records: [SHOWN[0]]
    });
    expect(dnsWrites()).toEqual([]);
    expect(attached()).toEqual([]);

    expect(await c.hostingAddDomain({ ...asking, replace: offer.confirm })).toEqual({
      ok: true,
      domain: { name: 'shop.books.example', status: 'verifying', records: [], needsManagedDns: false },
      added: 'Added the record in the Cloudflare DNS of books.example (Bookshop Ltd).'
    });
    expect(attached()).toEqual(['shop.books.example']);
    expect(records()).toEqual([`CNAME ${PAGES_DEV} true 1`]);
    expect(dnsWrites()).toEqual(['POST /zones/zone/dns_records/batch']);
    // Kept with the target, in .siteorigin/deploy.json.
    const entry = { zoneId: zone.id, records: KEPT };
    expect(await kept()).toEqual({ 'shop.books.example': entry });
    expect(JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).bindings.static.replacedDns).toEqual({
      'shop.books.example': entry
    });

    // Removing it says what it can put back, and does when asked.
    const dns = await c.hostingDomainDns(asking);
    expect(dns).toEqual({
      ok: true,
      dns: { record: 'made', www: 'kept' },
      restore: SHOWN,
      confirm: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)
    });
    if (!dns.ok) throw new Error('no answer');
    expect(await c.hostingRemoveDomain({ ...asking, restore: true, confirm: dns.confirm })).toEqual({ ok: true });
    expect(attached()).toEqual([]);
    expect(records()).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1']);
    expect(await kept()).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).bindings.static.replacedDns).toBeUndefined();
  });

  it('removes only the app’s record when the author keeps the new DNS, and lets go of what was kept', async () => {
    const { c, binding, records, kept } = await pages();
    const asking = { bindingId: binding.id, name: 'shop.books.example' };
    const offer = await c.hostingAddDomain(asking);
    if (offer.ok || offer.code !== 'dns-conflict') throw new Error('no offer');
    expect(await c.hostingAddDomain({ ...asking, replace: offer.confirm })).toMatchObject({ ok: true });
    const dns = await c.hostingDomainDns(asking);
    if (!dns.ok) throw new Error('no answer');
    // Remove only: sent with the question's confirmation and no `restore`, nothing is put back.
    expect(await c.hostingRemoveDomain({ ...asking, confirm: dns.confirm })).toEqual({ ok: true });
    expect(records()).toEqual([]);
    expect(await kept()).toBeUndefined();
    // Nothing kept for a domain added without replacing anything: its question offers nothing to put back.
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'www.books.example' })).toMatchObject({ ok: true });
    expect(await c.hostingDomainDns({ bindingId: binding.id, name: 'www.books.example' })).toEqual({
      ok: true,
      dns: { record: 'made', www: 'kept' }
    });
    expect(await c.hostingRemoveDomain({ bindingId: binding.id, name: 'www.books.example' })).toEqual({ ok: true });
  });

  it('asks again about a record changed since the author was asked, and replaces nothing meanwhile', async () => {
    const { c, zone, binding, dnsWrites, attached } = await pages();
    const asking = { bindingId: binding.id, name: 'shop.books.example' };
    const offer = await c.hostingAddDomain(asking);
    if (offer.ok || offer.code !== 'dns-conflict') throw new Error('no offer');
    zone.records[0].content = '192.0.2.99';
    const again = await c.hostingAddDomain({ ...asking, replace: offer.confirm });
    expect(again).toMatchObject({
      ok: false,
      code: 'dns-conflict',
      records: [{ type: 'A', value: '192.0.2.99', proxied: false }, SHOWN[1]]
    });
    expect(again).not.toMatchObject({ confirm: offer.confirm });
    expect(dnsWrites()).toEqual([]);
    expect(attached()).toEqual([]);

    // Its settings alone changed since: the TTL, or the proxy.
    for (const change of [() => (zone.records[1].ttl = 600), () => (zone.records[1].proxied = false)]) {
      const asked = await c.hostingAddDomain(asking);
      if (asked.ok || asked.code !== 'dns-conflict') throw new Error('no offer');
      change();
      expect(await c.hostingAddDomain({ ...asking, replace: asked.confirm })).toMatchObject({ ok: false, code: 'dns-conflict' });
      expect(dnsWrites()).toEqual([]);
      expect(attached()).toEqual([]);
    }
  });

  it('asks again when records were kept after a removal read its target, before it held other changes off', async () => {
    const { c, binding, records, attached, kept } = await pages();
    const asking = { bindingId: binding.id, name: 'shop.books.example' };
    const offer = await c.hostingAddDomain(asking);
    if (offer.ok || offer.code !== 'dns-conflict') throw new Error('no offer');
    const early = await c.hostingDomainDns(asking);
    expect(early).not.toHaveProperty('confirm');
    // The add finishes, and keeps the records, just after the removal has read the target and before it is under way.
    const inner = (c as unknown as { domains: { hostingDomainTarget: (id: unknown) => Promise<unknown> } }).domains;
    const read = inner.hostingDomainTarget.bind(inner);
    let first = true;
    vi.spyOn(inner, 'hostingDomainTarget').mockImplementation(async (id) => {
      const at = await read(id);
      if (first) {
        first = false;
        expect(await c.hostingAddDomain({ ...asking, replace: offer.confirm })).toMatchObject({ ok: true });
      }
      return at;
    });
    expect(await c.hostingRemoveDomain(asking)).toEqual({
      ok: false,
      code: 'failed',
      message:
        'The DNS records adding shop.books.example replaced were kept since you were asked. Remove it again to choose whether to put them back.'
    });
    expect(attached()).toEqual(['shop.books.example']);
    expect(records()).toEqual([`CNAME ${PAGES_DEV} true 1`]);
    expect(await kept()).toEqual({ 'shop.books.example': expect.objectContaining({ records: KEPT }) });
  });

  it('asks again when an answer offered records back that are no longer kept, never taking it as Remove only', async () => {
    const { c, dir, binding, records, attached } = await pages();
    const asking = { bindingId: binding.id, name: 'shop.books.example' };
    const offer = await c.hostingAddDomain(asking);
    if (offer.ok || offer.code !== 'dns-conflict') throw new Error('no offer');
    expect(await c.hostingAddDomain({ ...asking, replace: offer.confirm })).toMatchObject({ ok: true });
    const dns = await c.hostingDomainDns(asking);
    if (!dns.ok || !dns.confirm) throw new Error('no offer to put them back');
    // Let go of since the question (another removal of it, and the domain added again with nothing replaced).
    const file = join(dir, DEPLOY_STATE_FILE);
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    delete stored.bindings.static.replacedDns;
    writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`);
    for (const answer of [{ restore: true, confirm: dns.confirm }, { confirm: dns.confirm }, { restore: true }])
      expect(await c.hostingRemoveDomain({ ...asking, ...answer })).toEqual({
        ok: false,
        code: 'failed',
        message:
          'The DNS records adding shop.books.example replaced are no longer kept with this project, so they can’t be put back. Remove it again to remove it only.'
      });
    expect(attached()).toEqual(['shop.books.example']);
    expect(records()).toEqual([`CNAME ${PAGES_DEV} true 1`]);
    // Asked again: nothing to offer, and removed.
    const again = await c.hostingDomainDns(asking);
    expect(again).not.toHaveProperty('confirm');
    expect(await c.hostingRemoveDomain(asking)).toEqual({ ok: true });
    expect(attached()).toEqual([]);
  });

  it('keeps what a domain replaced while the project lists it again, and never a value holding a saved secret', async () => {
    const { c, binding, kept } = await pages();
    const asking = { bindingId: binding.id, name: 'shop.books.example' };
    const offer = await c.hostingAddDomain(asking);
    if (offer.ok || offer.code !== 'dns-conflict') throw new Error('no offer');
    expect(await c.hostingAddDomain({ ...asking, replace: offer.confirm })).toMatchObject({ ok: true });
    const adapter = c.hostingProviders.cloudflare!;
    const dns = await c.hostingDomainDns(asking);
    if (!dns.ok) throw new Error('no answer');
    // Added back meanwhile, from elsewhere: still the project's, and so is what adding it replaced.
    vi.spyOn(adapter, 'removeDomain').mockResolvedValueOnce({ left: 'The project lists shop.books.example again.', listed: true });
    expect(await c.hostingRemoveDomain({ ...asking, restore: true, confirm: dns.confirm })).toEqual({
      ok: true,
      left: 'The project lists shop.books.example again.'
    });
    expect(await kept()).toEqual({ 'shop.books.example': expect.objectContaining({ records: KEPT }) });

    // Cloudflare says it deleted a record holding a saved token: told, without it, and nothing kept.
    const add = adapter.addDomain!.bind(adapter);
    vi.spyOn(adapter, 'addDomain').mockImplementationOnce(async (...args) => ({
      ...(await add(...args)),
      replaced: { zoneId: 'zone1'.padEnd(32, '0'), records: [{ type: 'CNAME', content: `${CF_TOKEN}.example`, proxied: false, ttl: 1 }] }
    }));
    const www = await c.hostingAddDomain({ bindingId: binding.id, name: 'www.books.example' });
    expect(www).toEqual({
      ok: true,
      domain: expect.objectContaining({ name: 'www.books.example' }),
      added: 'Added the record in the Cloudflare DNS of books.example (Bookshop Ltd).',
      note: 'Adding www.books.example replaced its DNS records in Cloudflare, but SiteOrigin Studio could not keep it with this project, so removing www.books.example can’t put it back.'
    });
    expect(await kept()).not.toHaveProperty('www.books.example');
  });

  it('replaces nothing it could not keep with the project, before anything changes', async () => {
    const { c, dir, binding, records, dnsWrites, attached } = await pages();
    const asking = { bindingId: binding.id, name: 'shop.books.example' };
    const offer = await c.hostingAddDomain(asking);
    if (offer.ok || offer.code !== 'dns-conflict') throw new Error('no offer');
    // As many domains' records kept as the project keeps.
    const file = join(dir, DEPLOY_STATE_FILE);
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    stored.bindings.static.replacedDns = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [
        `d${i}.books.example`,
        { zoneId: 'zone1'.padEnd(32, '0'), records: [{ type: 'A', content: '192.0.2.1', proxied: false, ttl: 1 }] }
      ])
    );
    writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`);
    expect(await c.hostingAddDomain({ ...asking, replace: offer.confirm })).toEqual({
      ok: false,
      code: 'failed',
      message:
        'The DNS records in the way of shop.books.example were not replaced: this project already keeps as many replaced DNS records as it can, to put back when their domains are removed. Remove them in Cloudflare’s DNS settings, then add the domain again.'
    });
    expect(dnsWrites()).toEqual([]);
    expect(attached()).toEqual([]);
    expect(records()).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1']);
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).bindings.static.replacedDns)).toHaveLength(50);
  });

  it('changes one domain at a time, and asks again about records kept since a removal was asked about', async () => {
    const { c, cf, dir, binding, records, kept } = await pages();
    const asking = { bindingId: binding.id, name: 'shop.books.example' };
    const offer = await c.hostingAddDomain(asking);
    if (offer.ok || offer.code !== 'dns-conflict') throw new Error('no offer');
    // The change held at Cloudflare until let go.
    let reached!: () => void;
    const atBatch = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const released = new Promise<void>((r) => (release = r));
    cf.hook = async (req) => {
      if (!req.path.endsWith('/dns_records/batch')) return undefined;
      cf.hook = null;
      reached();
      await released;
      return undefined;
    };
    const adding = c.hostingAddDomain({ ...asking, replace: offer.confirm });
    await atBatch;
    // From the dialog opened again meanwhile: another add, or this domain's removal, waits for the first.
    expect(await c.hostingAddDomain({ bindingId: binding.id, name: 'www.books.example' })).toMatchObject({ ok: false, code: 'busy' });
    // The removal's question is asked before anything is kept.
    const early = await c.hostingDomainDns(asking);
    if (!early.ok) throw new Error('no answer');
    expect(early).not.toHaveProperty('restore');
    expect(await c.hostingRemoveDomain({ ...asking, confirm: early.confirm })).toMatchObject({ ok: false, code: 'busy' });
    release();
    expect(await adding).toMatchObject({ ok: true });
    expect(await kept()).toEqual({ 'shop.books.example': expect.objectContaining({ records: KEPT }) });
    // Answered from that question, the removal would let go of what it never offered to put back: it is asked again.
    expect(await c.hostingRemoveDomain({ ...asking, confirm: early.confirm })).toEqual({
      ok: false,
      code: 'failed',
      message:
        'The DNS records adding shop.books.example replaced were kept since you were asked. Remove it again to choose whether to put them back.'
    });
    expect(await c.hostingRemoveDomain(asking)).toMatchObject({ ok: false, code: 'failed' });
    expect(records()).toEqual([`CNAME ${PAGES_DEV} true 1`]);
    const now = await c.hostingDomainDns(asking);
    if (!now.ok) throw new Error('no answer');
    expect(now.restore).toEqual(SHOWN);
    // What is kept changed since the question (a record's TTL): the answer stands for what was asked about, and no other.
    const file = join(dir, DEPLOY_STATE_FILE);
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    stored.bindings.static.replacedDns['shop.books.example'].records[0].ttl = 600;
    writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`);
    expect(await c.hostingRemoveDomain({ ...asking, restore: true, confirm: now.confirm })).toMatchObject({ ok: false, code: 'failed' });
    expect(records()).toEqual([`CNAME ${PAGES_DEV} true 1`]);
    const last = await c.hostingDomainDns(asking);
    if (!last.ok) throw new Error('no answer');
    expect(await c.hostingRemoveDomain({ ...asking, restore: true, confirm: last.confirm })).toEqual({ ok: true });
    expect(records()).toEqual(['A 192.0.2.10 false 600', 'AAAA 2001:db8::1 true 1']);
  });

  it('says the records it replaced when they could not be kept with the project', async () => {
    const { c, cf, dir, binding } = await pages();
    const asking = { bindingId: binding.id, name: 'shop.books.example' };
    const offer = await c.hostingAddDomain(asking);
    if (offer.ok || offer.code !== 'dns-conflict') throw new Error('no offer');
    cf.hook = (req) => {
      // The project's record of its target spoiled while the records were being replaced.
      if (req.path.endsWith('/dns_records/batch')) writeFileSync(join(dir, DEPLOY_STATE_FILE), 'not the app’s');
      return undefined;
    };
    expect(await c.hostingAddDomain({ ...asking, replace: offer.confirm })).toEqual({
      ok: true,
      domain: { name: 'shop.books.example', status: 'verifying', records: [], needsManagedDns: false },
      added: 'Added the record in the Cloudflare DNS of books.example (Bookshop Ltd).',
      note: 'Adding shop.books.example replaced an A record pointing at 192.0.2.10 and an AAAA record pointing at 2001:db8::1 (proxied), but SiteOrigin Studio could not keep them with this project, so removing shop.books.example can’t put them back. Note them down if you may need them again.'
    });
  });

  it('adds and removes the record with another connected Cloudflare token when the zone is on an account only it reaches (#3352)', async () => {
    const { c, cf, zone, binding, attached } = await pages();
    const AGENCY = 'a9e40fd2c1b847f0a3c5d6e7f8091a2b';
    const OTHER = 'cfut_Zr4Wq8Hn2Mv6Tb1Kx9Pc3Ld7Gs5Fy0Ja';
    zone.account = AGENCY;
    cf.accountNames.set(AGENCY, 'Agency Co');
    cf.others.set(OTHER, { accounts: [AGENCY] });
    const asking = { bindingId: binding.id, name: 'www.books.example' };
    const made = () => zone.records.filter((r) => r.name === 'www.books.example').map((r) => `${r.type} ${r.content}`);

    // Not connected yet: the zone is out of reach, and the record is given to add by hand.
    expect(await c.hostingAddDomain(asking)).toEqual({
      ok: true,
      domain: {
        name: 'www.books.example',
        status: 'waiting-dns',
        records: [{ type: 'CNAME', name: 'www.books.example', value: PAGES_DEV }],
        needsManagedDns: false
      }
    });
    expect(made()).toEqual([]);

    await c.hostingCredentials.connect('cloudflare', 'Agency Co', { kind: 'token', token: OTHER });
    // Attached already, so Cloudflare has moved it on: its record is what is new.
    expect(await c.hostingAddDomain(asking)).toEqual({
      ok: true,
      domain: expect.objectContaining({ name: 'www.books.example', records: [] }),
      added: 'Added the record in the Cloudflare DNS of books.example (Agency Co).'
    });
    expect(made()).toEqual([`CNAME ${PAGES_DEV}`]);
    expect(cf.requests.filter((r) => r.path.startsWith('/zones/') && r.method !== 'GET').map((r) => [r.method, r.auth === OTHER])).toEqual([
      ['POST', true]
    ]);

    expect(await c.hostingDomainDns(asking)).toEqual({ ok: true, dns: { record: 'made', www: 'kept' } });
    expect(await c.hostingRemoveDomain(asking)).toEqual({ ok: true });
    expect(attached()).toEqual([]);
    expect(made()).toEqual([]);
  });
});

describe('a Cloudflare sign-in that does not allow what is asked (#2637)', () => {
  /** A project bound to a Pages project or a Worker at a fake Cloudflare whose sign-in has scopes, with a sign-in allowing `scopes`. */
  async function signedInTo(kind: 'pages' | 'worker', scopes: string[]) {
    const at = await site(kind === 'worker' ? { node: true } : {});
    const cf = fakeHost({ provider: 'cloudflare' });
    cf.adapter.grants = cloudflareGrantPolicy(CLOUDFLARE_OAUTH_SCOPES);
    at.c.hostingProviders = { cloudflare: cf.adapter };
    if (kind === 'worker') at.c.hostingServerBuilder = fixtureServerBuilder();
    expect(await at.c.hostingConnect('cloudflare', TOKEN)).toMatchObject({ ok: true });
    const made = await at.c.hostingCreateSite('cloudflare', 'team_books', 'bookshop', kind);
    if (!made.ok) throw new Error(made.message);
    const signedIn = await at.c.hostingCredentials.connect('cloudflare', 'Bookshop team', {
      kind: 'cloudflare-oauth',
      accessToken: TOKEN,
      refreshToken: 'cfrt_scoped_9f8e7d6c5b4a39281706',
      expiresAt: Date.now() + 2 * 3_600_000,
      grantedScopes: scopes
    });
    const set = await at.c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: 'team_books',
      kind,
      siteId: made.site.id,
      siteName: 'bookshop',
      mode: kind === 'worker' ? 'full' : 'static',
      connectionId: signedIn.id
    });
    if (!set.ok || !set.binding) throw new Error('not bound');
    return { ...at, cf, binding: set.binding, connectionId: signedIn.id };
  }

  it('says what to allow before building, and publishes nothing', async () => {
    const { c, cf, connectionId } = await signedInTo('pages', ['account-settings.read', 'offline_access', 'workers-scripts.write']);
    const r = await publish(c, 'scoped');
    expect(r).toMatchObject({
      ok: false,
      code: 'permission-required',
      message:
        'The Cloudflare sign-in doesn’t allow SiteOrigin Studio to publish to Cloudflare Pages. Sign in again and allow Pages Write.',
      permission: { feature: 'pages', permissions: ['Pages Write'], connectionId }
    });
    expect(env.builds).toBe(0);
    expect(cf.deploys).toEqual([]);
  });

  it('checks what a renewal just before the upload allows, and publishes nothing once it no longer allows it', async () => {
    const { c, cf, connectionId } = await signedInTo('pages', CF_SCOPES);
    // Good for too little to upload with: renewed once the website is built, with Pages turned off at Cloudflare since.
    await c.hostingCredentials.forget(connectionId);
    const again = await c.hostingCredentials.connect('cloudflare', 'Bookshop team', {
      kind: 'cloudflare-oauth',
      accessToken: TOKEN,
      refreshToken: 'cfrt_scoped_9f8e7d6c5b4a39281706',
      expiresAt: Date.now() + 25 * 60_000,
      grantedScopes: CF_SCOPES
    });
    expect(again.id).not.toBe(connectionId);
    const bound = await c.hostingBinding();
    if (!bound.ok || !bound.binding) throw new Error('not bound');
    await c.hostingSetBinding({
      provider: 'cloudflare',
      accountId: 'team_books',
      kind: 'pages',
      siteId: bound.binding.siteId,
      siteName: 'bookshop',
      mode: 'static',
      connectionId: again.id
    });
    cf.adapter.renew = async () => ({
      accessToken: TOKEN,
      refreshToken: 'cfrt_rotated_1q2w3e4r5t6y7u8i',
      expiresAt: Date.now() + 3_600_000,
      grantedScopes: ['account-settings.read', 'offline_access']
    });
    const r = await publish(c, 'renewed');
    expect(r).toMatchObject({
      ok: false,
      code: 'permission-required',
      permission: { feature: 'pages', permissions: ['Pages Write'], connectionId: again.id }
    });
    expect(env.builds).toBe(1);
    expect(cf.deploys).toEqual([]);
  });

  it('asks to allow Workers Routes before attaching a Worker’s domain, and says what a skipped www redirect needs', async () => {
    const worker = await signedInTo('worker', CF_SCOPES);
    let asked = 0;
    const add = worker.cf.adapter.addDomain!.bind(worker.cf.adapter);
    worker.cf.adapter.addDomain = (...args) => (asked++, add(...args));
    expect(await worker.c.hostingAddDomain({ bindingId: worker.binding.id, name: 'shop.books.example' })).toEqual({
      ok: false,
      code: 'permission-required',
      message:
        'The Cloudflare sign-in doesn’t allow SiteOrigin Studio to add and remove a Worker’s custom domains. Sign in again and allow Workers Routes Write.',
      permission: { feature: 'worker-domains', permissions: ['Workers Routes Write'], connectionId: worker.connectionId }
    });
    expect(asked).toBe(0);
    // Nor taken off without it.
    let removed = 0;
    worker.cf.adapter.removeDomain = async () => void removed++;
    expect(
      await worker.c.hostingRemoveDomain({ bindingId: worker.binding.id, name: 'shop.books.example', confirm: 'C'.repeat(43) })
    ).toMatchObject({ ok: false, code: 'permission-required', permission: { feature: 'worker-domains' } });
    expect(removed).toBe(0);
    // Listing them asks only what publishing to the Worker does.
    expect(await worker.c.hostingDomains(worker.binding.id)).toMatchObject({ ok: true });

    const pages = await signedInTo('pages', CF_SCOPES);
    const need = { feature: 'www-redirect' as const, permissions: ['Dynamic URL Redirects Write'], connectionId: pages.connectionId };
    pages.cf.adapter.redirectWww = async () => ({
      status: 'skipped',
      reason: 'www.books.example is not sent to books.example: the Cloudflare sign-in doesn’t allow Dynamic URL Redirects Write.',
      permission: need
    });
    const added = await pages.c.hostingAddDomain({ bindingId: pages.binding.id, name: 'books.example', www: true });
    expect(added).toMatchObject({ ok: true, domain: { name: 'books.example' }, www: { status: 'skipped', permission: need } });
    // What reads as no need of a connection the editor could sign in again to is left out.
    pages.cf.adapter.redirectWww = async () => ({
      status: 'skipped',
      reason: 'Not allowed.',
      permission: { ...need, connectionId: 'not-a-connection' }
    });
    expect((await pages.c.hostingAddDomain({ bindingId: pages.binding.id, name: 'books.example', www: true })) as unknown).toMatchObject({
      ok: true,
      www: { status: 'skipped', reason: 'Not allowed.' }
    });
    expect(
      ((await pages.c.hostingAddDomain({ bindingId: pages.binding.id, name: 'books.example', www: true })) as { www: object }).www
    ).not.toHaveProperty('permission');
    // A refusal the adapter throws comes through as one the editor can act on.
    pages.cf.adapter.addDomain = async () => {
      throw new HostingPermissionRequired(
        { feature: 'pages-dns', permissions: ['DNS Write'], connectionId: pages.connectionId },
        `The Cloudflare sign-in doesn’t allow ${TOKEN}.`
      );
    };
    const refused = await pages.c.hostingAddDomain({ bindingId: pages.binding.id, name: 'shop.books.example' });
    expect(refused).toMatchObject({
      ok: false,
      code: 'permission-required',
      permission: { feature: 'pages-dns', permissions: ['DNS Write'], connectionId: pages.connectionId }
    });
    expect(JSON.stringify(refused)).not.toContain(TOKEN);
  });
});

describe('rolling back to an earlier deployment (#3880)', () => {
  const ROLLBACK_CAPABILITIES = {
    targets: { site: { modes: ['static' as const, 'full' as const], env: true, domains: true, rollback: true as const } }
  };

  /** A site published twice to a host that keeps its deployments and can roll back: dpl_1, then dpl_2 live. */
  async function published(live = fakeLiveSite()) {
    const dir = await siteDir();
    const at = await open(dir, fakeHost({ capabilities: ROLLBACK_CAPABILITIES }), fixtureServerBuilder(), live);
    expect(await at.c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    const made = await at.c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    if (!made.ok) throw new Error(made.message);
    const set = await at.c.hostingSetBinding(netlifySite(made.site.id, made.site.name));
    if (!set.ok || !set.binding) throw new Error('not bound');
    expect(await publish(at.c, 'p1')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_1' } });
    expect(await publish(at.c, 'p2', undefined, true)).toMatchObject({ ok: true, receipt: { deployId: 'dpl_2' } });
    const key = at.host.targetKey({ accountId: 'team_books', kind: 'site', siteId: made.site.id });
    return { ...at, binding: set.binding, key };
  }
  const capsOf = async (c: InstanceType<typeof Controller>) => {
    const st = await c.hostingStatus();
    return st.ok ? st.connections.find((x) => x.provider === 'netlify')?.capabilities.targets.site : undefined;
  };
  const receiptOf = async (c: InstanceType<typeof Controller>) => {
    const b = await c.hostingBinding();
    return b.ok ? b.binding?.receipt : undefined;
  };

  it('lists the deployments newest first, rolls back to one, checks its home page and records it as what the site serves', async () => {
    const { c, host, binding, key, progress, live } = await published();
    expect(await capsOf(c)).toMatchObject({ rollback: true });
    const listed = await c.hostingDeployments(binding.id);
    expect(listed).toMatchObject({
      ok: true,
      bindingId: binding.id,
      live: { deployId: 'dpl_2' },
      deployments: [{ deployId: 'dpl_2' }, { deployId: 'dpl_1' }]
    });

    live.requests.length = 0;
    const r = await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2', id: 'r1' });
    expect(r).toMatchObject({
      ok: true,
      receiptSaved: true,
      receipt: { deployId: 'dpl_1', revision: null, forms: {}, smoke: { status: 'passed' } }
    });
    expect((r as { receipt: { digest?: string } }).receipt.digest).toBeUndefined();
    expect(host.rollbacks).toEqual(['dpl_1']);
    expect(host.live.get(key)?.deployId).toBe('dpl_1');
    // Only its home page was asked for, as a visitor would.
    expect(live.requests).toEqual(['/']);
    expect(progress.filter((p) => p.id === 'r1').map((p) => p.stage)).toEqual(['prepare', 'rollback', 'smoke', 'finalize']);
    expect(await receiptOf(c)).toMatchObject({ deployId: 'dpl_1', revision: null });
    // The toolbar's live status reads the rollback's receipt.
    expect(c.snapshot()!.publishStatus?.hostTarget).toMatchObject({
      bindingId: binding.id,
      publishedAt: (r as { receipt: { publishedAt: string } }).receipt.publishedAt
    });

    // The project's own now: Check what's live says so, and publishing again goes over it without asking, and is sent
    // although the website builds the same as the publish before (whose digest the rollback's receipt doesn't keep).
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'unchanged' });
    const again = await publish(c, 'p3');
    expect(again).toMatchObject({ ok: true, receipt: { deployId: 'dpl_3' } });
    expect((again as { upToDate?: true }).upToDate).toBeUndefined();
  });

  it('refuses, sending nothing, a target changed since the list, a deployment no longer offered, or the one already live', async () => {
    const { c, host, binding } = await published();
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_1' })).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining('has changed')
    });
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_9', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining('no longer offers')
    });
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_2', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.hostingRollback({ bindingId: 'hb_nope', deployId: 'dpl_1', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: '', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(host.rollbacks).toEqual([]);
    expect(await receiptOf(c)).toMatchObject({ deployId: 'dpl_2' });
  });

  it('is not offered where the host cannot roll back, nor for a Password protected site', async () => {
    const { c, binding } = await bound();
    expect((await capsOf(c))?.rollback).toBeUndefined();
    expect(await c.hostingDeployments(binding.id)).toMatchObject({ ok: false, code: 'unsupported-target' });
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: null })).toMatchObject({
      ok: false,
      code: 'unsupported-target'
    });

    const at = await published();
    expect((await at.c.apply({ operations: [{ type: 'site.update', visibility: 'password' }] })).ok).toBe(true);
    expect(await at.c.hostingRollback({ bindingId: at.binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringContaining('Password protected')
    });
    expect(at.host.rollbacks).toEqual([]);
  });

  it('compares what the target serves as the list is read, so a deployment that went live meanwhile is not rolled over', async () => {
    const { c, host, binding, key } = await published();
    // Another deploy goes live while the list is read: the rollback chosen over dpl_2 is refused, and nothing is sent.
    host.duringList = async () => void host.live.set(key, { ...host.live.get(key)!, deployId: 'dpl_9' });
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining('has changed')
    });
    // Nothing was live as the deployments were listed: a target serving one since is not rolled over either.
    host.duringList = null;
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: null })).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining('has changed')
    });
    expect(host.rollbacks).toEqual([]);
  });

  it('sends nothing when called off, or the project made Password protected, while the deployments are read', async () => {
    const { c, host, binding } = await published();
    let release!: () => void;
    host.duringList = () => new Promise<void>((r) => (release = r));
    const going = c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2', id: 'r1' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect(c.hostingCancel('r1')).toBe('requested');
    release();
    expect(await going).toMatchObject({ ok: false, code: 'cancelled' });

    host.duringList = async () =>
      void expect((await c.apply({ operations: [{ type: 'site.update', visibility: 'password' }] })).ok).toBe(true);
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringContaining('Password protected')
    });
    expect(host.rollbacks).toEqual([]);
    expect(await receiptOf(c)).toMatchObject({ deployId: 'dpl_2' });
  });

  it('sends nothing once the project has lost its lock while the deployments are read', async () => {
    const { c, host, binding } = await published();
    const original = ProjectSession.prototype.stillOwner;
    host.duringList = async () => void (ProjectSession.prototype.stillOwner = async () => false);
    try {
      expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2' })).toMatchObject({
        ok: false,
        code: 'read-only'
      });
    } finally {
      ProjectSession.prototype.stillOwner = original;
    }
    expect(host.rollbacks).toEqual([]);
  });

  it('sends nothing when the project closes while the deployments are read', async () => {
    const { c, host, binding } = await published();
    let release!: () => void;
    host.duringList = () => new Promise<void>((r) => (release = r));
    const going = c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2', id: 'r1' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const closing = c.closeProject();
    release();
    expect(await going).toMatchObject({ ok: false, code: 'closed' });
    await closing;
    expect(host.rollbacks).toEqual([]);
  });

  it('leaves a rollback the host stopped once asked to be found by Check what’s live', async () => {
    const { c, host, binding, key } = await published();
    host.duringRollback = async () => {
      throw new HostingError('cancelled', 'Stopped as it was sent.');
    };
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      code: 'outcome-unknown',
      message: expect.stringContaining('may be live')
    });
    // It went through after all: found, and recorded over the receipt it was asked over.
    host.live.set(key, { ...host.live.get(key)!, deployId: 'dpl_1' });
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'recorded' });
    expect(await receiptOf(c)).toMatchObject({ deployId: 'dpl_1', revision: null });
  });

  it('is called off before the host is asked, and too late to call off once it is', async () => {
    const { c, host, binding } = await published();
    const going = c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2', id: 'r1' });
    expect(c.hostingCancel('r1')).toBe('requested');
    expect(await going).toMatchObject({ ok: false, code: 'cancelled' });
    expect(host.rollbacks).toEqual([]);

    let cancel: string | null = null;
    host.duringRollback = async () => void (cancel = c.hostingCancel('r2'));
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2', id: 'r2' })).toMatchObject({
      ok: true,
      receipt: { deployId: 'dpl_1' }
    });
    expect(cancel).toBe('too-late');
  });

  it('holds the publish slot: neither starts while the other is under way', async () => {
    const { c, host, binding } = await published();
    let release!: () => void;
    host.duringRollback = () => new Promise<void>((r) => (release = r));
    const going = c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2', id: 'r1' });
    await vi.waitFor(() => expect(host.rollbacks).toEqual(['dpl_1']));
    expect(await publish(c, 'p3')).toMatchObject({ ok: false, code: 'busy' });
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      code: 'busy'
    });
    release();
    expect(await going).toMatchObject({ ok: true });

    // Nor does a rollback start while a publish is under way.
    let sent!: () => void;
    host.duringUpload = () => new Promise<void>((r) => (sent = r));
    const publishing = publish(c, 'p4');
    // A publish builds before it uploads, which takes a while on a loaded machine.
    await vi.waitFor(() => expect(sent).toBeTypeOf('function'), { timeout: 10_000 });
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_2', expectedLive: 'dpl_1' })).toMatchObject({
      ok: false,
      code: 'busy'
    });
    sent();
    await publishing;
    expect(host.rollbacks).toEqual(['dpl_1']);
  });

  it('keeps the receipt it had when the host refuses, and says a home page that fails its check', async () => {
    const failingSite = fakeLiveSite(() => new Response('Down', { status: 500, headers: { 'content-type': 'text/html' } }));
    const { c, host, binding } = await published(fakeLiveSite());
    host.duringRollback = async () => {
      throw new HostingError('failed', `The host refused it. ${TOKEN}`);
    };
    const refused = await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2' });
    expect(refused).toMatchObject({ ok: false, code: 'failed' });
    expect(JSON.stringify(refused)).not.toContain(TOKEN);
    expect(await receiptOf(c)).toMatchObject({ deployId: 'dpl_2' });

    host.duringRollback = null;
    c.hostingSmoke = { fetch: failingSite.fetch, budgetMs: 0, backoffMs: [0] };
    const unverified = await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2' });
    expect(unverified).toMatchObject({
      ok: false,
      code: 'smoke-failed',
      receiptSaved: true,
      receipt: { deployId: 'dpl_1', smoke: { status: 'failed' } }
    });
    expect(await receiptOf(c)).toMatchObject({ deployId: 'dpl_1', smoke: { status: 'failed' } });
  });

  it('records a rollback whose outcome was unknown once Check what’s live finds it live, and only over the receipt it was asked over', async () => {
    const { c, host, binding, key } = await published();
    host.duringRollback = async () => true;
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: 'dpl_2' })).toMatchObject({
      ok: false,
      code: 'outcome-unknown'
    });
    expect(await receiptOf(c)).toMatchObject({ deployId: 'dpl_2' });
    // Still the deployment before: nothing to record.
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'unchanged' });
    // The host put it back after all.
    host.live.set(key, { ...host.live.get(key)!, deployId: 'dpl_1' });
    const checked = await c.hostingCheckLive(binding.id);
    expect(checked).toMatchObject({
      ok: true,
      status: 'recorded',
      message: expect.stringContaining('rollback went through'),
      binding: { receipt: { deployId: 'dpl_1', revision: null } }
    });
    expect(await receiptOf(c)).toMatchObject({ deployId: 'dpl_1', revision: null });

    // One whose receipt was replaced by a publish since is not recorded over it.
    host.duringRollback = async () => true;
    expect(await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_2', expectedLive: 'dpl_1' })).toMatchObject({
      ok: false,
      code: 'outcome-unknown'
    });
    host.duringRollback = null;
    expect(await publish(c, 'p3')).toMatchObject({ ok: true, receipt: { deployId: 'dpl_3' } });
    host.live.set(key, { ...host.live.get(key)!, deployId: 'dpl_2' });
    expect(await c.hostingCheckLive(binding.id)).toMatchObject({ ok: true, status: 'other' });
    expect(await receiptOf(c)).toMatchObject({ deployId: 'dpl_3' });
  });
});

describe('a preview before the live site (#3882)', () => {
  /** Connected to a host that makes previews, with a site chosen for the static site. */
  async function previewing(opts: { password?: string } = {}) {
    const dir = await created(`site ${JSON.stringify({ password: opts.password })}`, () => siteState({ password: opts.password }));
    const at = await open(dir, fakeHost({ previews: true }));
    expect(await at.c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    const made = await at.c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    if (!made.ok) throw new Error(made.message);
    const set = await at.c.hostingSetBinding(netlifySite(made.site.id, made.site.name));
    if (!set.ok || !set.binding) throw new Error('not bound');
    return { ...at, binding: set.binding };
  }
  const preview = (c: InstanceType<typeof Controller>, bindingId: string, id = 'pv1') =>
    c.hostingPublish({ bindingId, mode: 'static', id, intent: { kind: 'preview' } });
  const promote = (c: InstanceType<typeof Controller>, bindingId: string, deployId: string, id = 'pr1') =>
    c.hostingPublish({ bindingId, mode: 'static', id, intent: { kind: 'promote', deployId } });
  const kept = (dir: string) => JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).bindings.static;

  it('is offered only for a static site at a host that makes previews and can discard them', async () => {
    const { c } = await previewing();
    const status = await c.hostingStatus();
    if (!status.ok) throw new Error('no status');
    expect(status.connections.find((x) => x.provider === 'netlify')!.capabilities.targets.site).toMatchObject({
      modes: ['static', 'full'],
      previews: true
    });
    // A host that says it makes them, but can't discard them, offers none.
    const { c: other } = await bound();
    other.hostingProviders.netlify = {
      ...other.hostingProviders.netlify!,
      capabilities: { targets: { site: { modes: ['static'], env: false, domains: false, previews: true } } }
    };
    const said = await other.hostingStatus();
    if (!said.ok) throw new Error('no status');
    expect(said.connections.find((x) => x.provider === 'netlify')!.capabilities.targets.site?.previews).toBeUndefined();
  });

  it('publishes the website at an address of its own, keeps it with the target, and leaves the live site and its receipt alone', async () => {
    const { c, dir, host, binding } = await previewing();
    const liveFrom = new Date();
    const live = await publish(c, 'p1');
    const liveTo = new Date();
    if (!live.ok) throw new Error(live.message);
    const served = new Map(host.live);
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/opening-hours.txt'), 'Monday to Saturday, 9 to 5.\n');
    const startedOn = new Date();
    const made = await preview(c, binding.id);
    if (!made.ok || !('preview' in made)) throw new Error(JSON.stringify(made));
    expect(made).toMatchObject({
      ok: true,
      previewSaved: true,
      preview: {
        deployId: 'dpl_2',
        url: 'https://dpl_2--preview.example/',
        digest: expect.stringMatching(/^[0-9a-f]{64}$/),
        createdAt: expect.any(String),
        day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)
      }
    });
    // Built for the day it is kept with. A publish to the live site is built for the day it starts on (#4227).
    expect(env.asked.at(-1)).toMatchObject({ buildDay: made.preview.day });
    // The day where the author is, as the starter's own build reads it, not UTC's.
    const local = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    expect([local(startedOn), local(new Date())]).toContain(made.preview.day);
    expect([local(liveFrom), local(liveTo)]).toContain((env.asked.at(-2) as { buildDay?: string }).buildDay);
    expect(made.preview.digest).not.toBe(live.receipt.digest);
    expect(host.deploys.map((d) => !!d.preview)).toEqual([false, true]);
    // What the host serves, and what the project says went live, are as they were.
    expect(host.live).toEqual(served);
    expect(await c.hostingBinding()).toEqual({ ok: true, binding: { ...binding, receipt: live.receipt, preview: made.preview } });
    expect(kept(dir)).toMatchObject({ receipt: { deployId: live.receipt.deployId }, preview: made.preview });
  });

  it('publishes the preview live as a new deployment only while the website builds the same as it, then lets the preview go', async () => {
    const { c, dir, host, binding } = await previewing();
    const made = await preview(c, binding.id);
    if (!made.ok || !('preview' in made)) throw new Error(JSON.stringify(made));
    // A preview no longer kept is refused before anything is built.
    const builds = env.builds;
    expect(await promote(c, binding.id, 'dpl_other')).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringContaining('replaced or discarded')
    });
    expect(env.builds).toBe(builds);

    // Changed since: nothing goes live, and the preview stays to publish again or replace.
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/opening-hours.txt'), 'Monday to Saturday, 9 to 5.\n');
    expect(await promote(c, binding.id, made.preview.deployId, 'pr2')).toMatchObject({
      ok: false,
      code: 'failed',
      message: PREVIEW_CHANGED
    });
    expect(host.deploys).toHaveLength(1);
    expect(kept(dir).preview).toEqual(made.preview);

    // The same again: published live, recorded as the receipt, and the preview let go in the same write.
    rmSync(join(dir, 'static/opening-hours.txt'));
    // Built for the preview's own day, whatever day it is published live on.
    const before = JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8'));
    before.bindings.static.preview.day = '2026-01-15';
    writeFileSync(join(dir, DEPLOY_STATE_FILE), JSON.stringify(before));
    const went = await promote(c, binding.id, made.preview.deployId, 'pr3');
    if (!went.ok || 'preview' in went || 'destination' in went) throw new Error(JSON.stringify(went));
    expect(env.asked.at(-1)).toMatchObject({ buildDay: '2026-01-15' });
    expect(went.receipt).toMatchObject({ deployId: 'dpl_2', digest: made.preview.digest });
    expect(host.deploys.map((d) => !!d.preview)).toEqual([true, false]);
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: went.receipt } });
    expect(kept(dir).preview).toBeUndefined();
  });

  it('lets the preview go when the live site already serves it', async () => {
    const { c, dir, host, binding } = await previewing();
    const live = await publish(c, 'p1');
    if (!live.ok) throw new Error(live.message);
    const made = await preview(c, binding.id);
    if (!made.ok || !('preview' in made)) throw new Error(JSON.stringify(made));
    const went = await promote(c, binding.id, made.preview.deployId);
    expect(went).toMatchObject({ ok: true, upToDate: true });
    expect(host.deploys).toHaveLength(2);
    expect(kept(dir).preview).toBeUndefined();
  });

  it('lets the preview go once Check what’s live finds the publish of it live, after its answer was lost', async () => {
    const { c, dir, host, binding } = await previewing();
    const made = await preview(c, binding.id);
    if (!made.ok || !('preview' in made)) throw new Error(JSON.stringify(made));
    host.afterLive = async (deployId) => {
      throw Object.assign(new HostingError('outcome-unknown', 'The connection dropped.'), { deployId });
    };
    expect(await promote(c, binding.id, made.preview.deployId)).toMatchObject({ ok: false, code: 'outcome-unknown' });
    host.afterLive = null;
    // Not known to be live: still offered.
    expect(kept(dir).preview).toEqual(made.preview);
    const recorded = () => JSON.parse(readFileSync(join(dir, '.siteorigin', 'publish-history.json'), 'utf8')).preview;
    expect(recorded()).toMatchObject({ delivery: made.preview.deployId });
    const checked = await c.hostingCheckLive(binding.id);
    expect(recorded()).toBeUndefined();
    expect(checked).toMatchObject({ ok: true, status: 'recorded', binding: { receipt: { deployId: 'dpl_2' } } });
    expect(kept(dir).preview).toBeUndefined();
    expect((checked as { binding: { preview?: unknown } }).binding.preview).toBeUndefined();
  });

  it('tells the editor of the preview kept, for Share to offer its address, as it is made, replaced, discarded or published live (#6991)', async () => {
    const { c, binding, host, sent } = await previewing();
    const shown = () => c.snapshot()!.publishStatus?.hostTarget;
    // What the editor was told, not only what it would read: the last publish status sent to it.
    const told = () =>
      sent
        .flatMap((m) => {
          const [channel, payload] = m as [string, { fields?: { publishStatus?: { hostTarget?: { preview?: unknown } } } }];
          return channel === 'project:changed' && payload.fields?.publishStatus ? [payload.fields.publishStatus] : [];
        })
        .at(-1)?.hostTarget?.preview;
    // Before anything is published live: the preview alone, with no live address.
    const first = await preview(c, binding.id, 'pv1');
    if (!first.ok || !('preview' in first)) throw new Error(JSON.stringify(first));
    expect(shown()).toMatchObject({ state: 'never', preview: { url: first.preview.url, createdAt: first.preview.createdAt } });
    expect(told()).toEqual({ url: first.preview.url, createdAt: first.preview.createdAt, deployId: first.preview.deployId, state: 'same' });
    expect(shown()).not.toHaveProperty('url');
    // Replaced: only the new one is offered.
    const second = await preview(c, binding.id, 'pv2');
    if (!second.ok || !('preview' in second)) throw new Error(JSON.stringify(second));
    expect(shown()?.preview).toEqual({
      url: second.preview.url,
      createdAt: second.preview.createdAt,
      deployId: second.preview.deployId,
      state: 'same'
    });
    expect(told()).toEqual({
      url: second.preview.url,
      createdAt: second.preview.createdAt,
      deployId: second.preview.deployId,
      state: 'same'
    });
    // Beside the live site's own address once published live.
    const live = await publish(c, 'p1');
    if (!live.ok) throw new Error(live.message);
    expect(shown()).toMatchObject({ state: 'live', url: live.receipt.url, preview: { url: second.preview.url } });
    expect(shown()?.url).not.toBe(second.preview.url);
    // Discarded: offered no more.
    expect(await c.hostingDiscardPreview({ bindingId: binding.id, deployId: second.preview.deployId })).toMatchObject({ ok: true });
    expect(shown()).not.toHaveProperty('preview');
    expect(told()).toBeUndefined();
    // Published live: used up, offered no more.
    const third = await preview(c, binding.id, 'pv3');
    if (!third.ok || !('preview' in third)) throw new Error(JSON.stringify(third));
    expect(shown()?.preview?.url).toBe(third.preview.url);
    const deploys = host.deploys.length;
    expect(await promote(c, binding.id, third.preview.deployId)).toMatchObject({ ok: true });
    expect(host.deploys.length).toBeGreaterThanOrEqual(deploys);
    expect(shown()).not.toHaveProperty('preview');
  });

  it('offers no preview of another way of publishing, or of a target chosen in place of the one it was made at (#6991)', async () => {
    const { c, binding } = await previewing();
    const made = await preview(c, binding.id);
    if (!made.ok || !('preview' in made)) throw new Error(JSON.stringify(made));
    const shown = () => c.snapshot()!.publishStatus?.hostTarget;
    expect(shown()?.preview?.url).toBe(made.preview.url);
    // Published with a server now: its target is another, with no preview, from the moment the setting changes.
    expect((await c.apply({ operations: [{ type: 'site.update', deployTarget: 'node' }] })).ok).toBe(true);
    expect(shown()?.preview).toBeUndefined();
    await vi.waitFor(() => expect(c.snapshot()!.publishStatus?.hostTarget).toBeUndefined());
    // A static site again: its target's preview is offered again, as it is still kept there.
    expect((await c.apply({ operations: [{ type: 'site.update', deployTarget: 'static' }] })).ok).toBe(true);
    await vi.waitFor(() => expect(c.snapshot()!.publishStatus?.hostTarget?.preview?.url).toBe(made.preview.url));
    // Switched there and back before the read the first switch asked for lands: what that read found isn't kept.
    expect((await c.apply({ operations: [{ type: 'site.update', deployTarget: 'node' }] })).ok).toBe(true);
    expect((await c.apply({ operations: [{ type: 'site.update', deployTarget: 'static' }] })).ok).toBe(true);
    await vi.waitFor(() => expect(c.snapshot()!.publishStatus?.hostTarget?.preview?.url).toBe(made.preview.url));
    await new Promise((r) => setTimeout(r, 200));
    expect(c.snapshot()!.publishStatus?.hostTarget?.preview?.url).toBe(made.preview.url);
    // Another site chosen: the new target has none.
    const other = await c.hostingCreateSite('netlify', 'team_books', 'bookshop-two');
    if (!other.ok) throw new Error(other.message);
    expect((await c.hostingSetBinding(netlifySite(other.site.id, other.site.name))).ok).toBe(true);
    expect(shown()).toMatchObject({ site: expect.any(String) });
    expect(shown()?.preview).toBeUndefined();
    // Let go: nothing is offered.
    expect((await c.hostingSetBinding(null)).ok).toBe(true);
    expect(c.snapshot()!.publishStatus?.hostTarget).toBeUndefined();
  });

  it('replaces the preview before with a new one, and discards the one before at the host', async () => {
    const { c, dir, host, binding } = await previewing();
    const first = await preview(c, binding.id, 'pv1');
    const second = await preview(c, binding.id, 'pv2');
    if (!first.ok || !('preview' in first) || !second.ok || !('preview' in second)) throw new Error('no preview');
    expect(kept(dir).preview).toEqual(second.preview);
    expect(host.discarded).toEqual([first.preview.deployId]);
    expect([...host.previews.keys()]).toEqual([second.preview.deployId]);
    // One the host won't remove is said, and stays there; the new one is kept all the same.
    host.duringDiscard = async () => {
      throw new HostingError('failed', 'The host could not remove it.');
    };
    const third = await preview(c, binding.id, 'pv3');
    if (!third.ok || !('preview' in third)) throw new Error(JSON.stringify(third));
    expect(third.warnings.join(' ')).toContain('earlier preview is still at Netlify');
    expect([...host.previews.keys()]).toEqual([second.preview.deployId, third.preview.deployId]);
    expect(kept(dir).preview).toEqual(third.preview);
  });

  it('discards the preview at the host, then no longer keeps it; one replaced meanwhile is left alone', async () => {
    const { c, dir, host, binding } = await previewing();
    const made = await preview(c, binding.id);
    if (!made.ok || !('preview' in made)) throw new Error(JSON.stringify(made));
    // Another preview's ID: the one kept is not the one asked about, so the host is never asked.
    expect(await c.hostingDiscardPreview({ bindingId: binding.id, deployId: 'dpl_other' })).toMatchObject({
      ok: true,
      binding: { preview: made.preview }
    });
    expect(host.discarded).toEqual([]);
    // Refused at the host: kept, to try again.
    host.duringDiscard = async () => {
      throw new HostingError('failed', 'The host could not remove it.');
    };
    expect(await c.hostingDiscardPreview({ bindingId: binding.id, deployId: made.preview.deployId })).toMatchObject({
      ok: false,
      code: 'failed'
    });
    expect(kept(dir).preview).toEqual(made.preview);
    // Nothing is rolled back at the host while it is asked to remove one (#3880).
    let rolled: unknown;
    host.duringDiscard = async () => {
      rolled = await c.hostingRollback({ bindingId: binding.id, deployId: 'dpl_1', expectedLive: null });
      throw new HostingError('failed', 'The host could not remove it.');
    };
    await c.hostingDiscardPreview({ bindingId: binding.id, deployId: made.preview.deployId });
    expect(rolled).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('preview is being discarded') });
    host.duringDiscard = null;
    const gone = await c.hostingDiscardPreview({ bindingId: binding.id, deployId: made.preview.deployId });
    expect(gone).toMatchObject({ ok: true, binding: { id: binding.id } });
    expect((gone as { binding: { preview?: unknown } }).binding.preview).toBeUndefined();
    expect(kept(dir).preview).toBeUndefined();
    expect([...host.previews.keys()]).toEqual([]);
    expect(await c.hostingDiscardPreview({ bindingId: binding.id, deployId: 42 })).toMatchObject({ ok: false, code: 'invalid' });
  });

  describe('whether the website has changed since it was built (#6977)', () => {
    const since = (c: InstanceType<typeof Controller>) => {
      const shown = c.snapshot()!.publishStatus?.hostTarget?.preview;
      return shown && { deployId: shown.deployId, state: shown.state };
    };
    const history = (dir: string) => JSON.parse(readFileSync(join(dir, '.siteorigin', 'publish-history.json'), 'utf8'));
    const rename = async (c: InstanceType<typeof Controller>, name: string) =>
      expect((await c.apply({ operations: [{ type: 'site.update', name }] })).ok).toBe(true);
    const made = async (c: InstanceType<typeof Controller>, bindingId: string, id?: string) => {
      const r = await preview(c, bindingId, id);
      if (!r.ok || !('preview' in r)) throw new Error(JSON.stringify(r));
      return r.preview.deployId;
    };

    it('follows an edit saved after it, an undo back to what it was built from, and the preview that replaces it', async () => {
      const { c, dir, binding } = await previewing();
      const first = await made(c, binding.id);
      expect(since(c)).toEqual({ deployId: first, state: 'same' });
      await rename(c, 'Bookshop & Café');
      expect(since(c)).toEqual({ deployId: first, state: 'changes' });
      // A later revision than the preview's, with the website as it was previewed.
      expect(await c.undo()).toMatchObject({ ok: true });
      expect(c.snapshot()!.revision).toBeGreaterThan(kept(dir).preview.revision);
      expect(since(c)).toEqual({ deployId: first, state: 'same' });
      await rename(c, 'Bookshop & Café');
      const second = await made(c, binding.id, 'pv2');
      expect(since(c)).toEqual({ deployId: second, state: 'same' });
      expect(history(dir).preview.delivery).toBe(second);
      // The live site was never published to, whatever the preview has.
      expect(c.snapshot()!.publishStatus).toMatchObject({ state: 'never', hostTarget: { state: 'never' } });
      // Nothing but the preview was recorded.
      expect(Object.keys(history(dir))).toEqual(['preview']);
    });

    it('sees an edit saved while it was uploaded, which it was not built from', async () => {
      const { c, host, binding } = await previewing();
      host.duringUpload = async () => {
        host.duringUpload = null;
        await rename(c, 'Bookshop & Café');
      };
      const id = await made(c, binding.id);
      expect(since(c)).toEqual({ deployId: id, state: 'changes' });
    });

    it('looks again as the Publish dialog reads the target, at a file no watch covers', async () => {
      const { c, dir, binding } = await previewing();
      mkdirSync(join(dir, 'src/lib'), { recursive: true });
      const id = await made(c, binding.id);
      // Neither a watch nor the window coming forward says so.
      partOf(c, 'exports').publishingSoon = () => undefined;
      writeFileSync(join(dir, 'src/lib/banner.ts'), "export const banner = 'Open late on Thursdays';\n");
      expect(since(c)).toEqual({ deployId: id, state: 'same' });
      await c.hostingBinding('static');
      await vi.waitFor(() => expect(since(c)).toEqual({ deployId: id, state: 'changes' }), { timeout: 5_000 });
    });

    it('is said again once the site is published as a static one again, after a spell with a server', async () => {
      const { c, binding } = await previewing();
      const id = await made(c, binding.id);
      const way = async (deployTarget: 'static' | 'node') =>
        expect((await c.apply({ operations: [{ type: 'site.update', deployTarget }] })).ok).toBe(true);
      await way('node');
      await vi.waitFor(() => expect(since(c)).toBeUndefined(), { timeout: 5_000 });
      await way('static');
      await vi.waitFor(() => expect(since(c)?.deployId).toBe(id), { timeout: 5_000 });
      // The switch there and back left the website as it was previewed, which one with a server isn’t.
      expect(since(c)?.state).toBe('same');
      const state = createStarterState('business', 'Bookshop', false);
      const withServer = { ...state, site: { ...state.site, deployTarget: 'node' as const } };
      expect(changedParts(websitePrint(state), websitePrint(withServer))).toEqual(['site']);
    });

    it('is not changed by a scheduled post whose time has come since, which publishing it live leaves out', async () => {
      const { c, binding } = await previewing();
      const soon = new Date(Date.now() + 3_600_000).toISOString();
      const added = await c.apply({
        operations: [
          ...(c.snapshot()!.state.collections?.posts ? [] : [{ type: 'collection.create', collectionId: 'posts' }]),
          { type: 'entry.create', collectionId: 'posts', entryId: 'en_late', title: 'Late opening', draft: false, publishAt: soon }
        ] as EditOperation[]
      });
      expect(added.ok).toBe(true);
      const id = await made(c, binding.id);
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 3_600_000 });
      try {
        expect(since(c)).toEqual({ deployId: id, state: 'same' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('sees a hand-written file changed since, with nothing else published', async () => {
      const { c, dir, host, binding } = await previewing();
      mkdirSync(join(dir, 'static'), { recursive: true });
      // Written while it is uploaded, after it was built.
      host.duringUpload = async () => {
        host.duringUpload = null;
        writeFileSync(join(dir, 'static/opening-hours.txt'), 'Monday to Saturday, 9 to 5.\n');
      };
      const id = await made(c, binding.id);
      expect(since(c)).toEqual({ deployId: id, state: 'changes' });
      rmSync(join(dir, 'static/opening-hours.txt'));
      c.windowFocused();
      await vi.waitFor(() => expect(since(c)).toEqual({ deployId: id, state: 'same' }), { timeout: 5_000 });
      writeFileSync(join(dir, 'static/opening-hours.txt'), 'Monday to Saturday, 9 to 5.\n');
      c.windowFocused();
      await vi.waitFor(() => expect(since(c)).toEqual({ deployId: id, state: 'changes' }), { timeout: 5_000 });
      rmSync(join(dir, 'static/opening-hours.txt'));
      c.windowFocused();
      await vi.waitFor(() => expect(since(c)).toEqual({ deployId: id, state: 'same' }), { timeout: 5_000 });
    });

    it('compares what it was built from in a later opening, and says it can’t tell without the record', async () => {
      const { c, dir, host, binding } = await previewing();
      const id = await made(c, binding.id);
      await c.closeProject();
      const { c: later } = await open(dir, host);
      await vi.waitFor(() => expect(since(later)).toEqual({ deployId: id, state: 'same' }), { timeout: 5_000 });
      await rename(later, 'Bookshop & Café');
      expect(since(later)).toEqual({ deployId: id, state: 'changes' });
      await later.closeProject();
      rmSync(join(dir, '.siteorigin', 'publish-history.json'));
      const { c: last } = await open(dir, host);
      await vi.waitFor(() => expect(since(last)).toEqual({ deployId: id, state: 'unknown' }), { timeout: 5_000 });
    });

    it('is forgotten with the preview, discarded or published live', async () => {
      const { c, dir, binding } = await previewing();
      const live = await publish(c, 'p1');
      if (!live.ok) throw new Error(live.message);
      const before = history(dir).host;
      await rename(c, 'Bookshop & Café');
      const id = await made(c, binding.id);
      // What the live site was last published with is kept beside it, and after it.
      expect(history(dir).host).toEqual(before);
      expect(await c.hostingDiscardPreview({ bindingId: binding.id, deployId: id })).toMatchObject({ ok: true });
      expect(since(c)).toBeUndefined();
      expect(history(dir)).toEqual({ host: before });
      const next = await made(c, binding.id, 'pv2');
      expect(await promote(c, binding.id, next)).toMatchObject({ ok: true });
      expect(since(c)).toBeUndefined();
      expect(history(dir).preview).toBeUndefined();
      expect(history(dir).host).toBeDefined();
      // One the live site already serves is used up too.
      const last = await made(c, binding.id, 'pv3');
      expect(await promote(c, binding.id, last, 'pr2')).toMatchObject({ ok: true, upToDate: true });
      expect(since(c)).toBeUndefined();
      expect(history(dir).preview).toBeUndefined();
    });
  });

  it('is never made of a Password protected website', async () => {
    const { c, host, binding } = await previewing({ password: 'open sesame' });
    const builds = env.builds;
    // With the host's own protection confirmed, as a publish to the live site would go ahead.
    expect(
      await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'pv1', hostProtected: true, intent: { kind: 'preview' } })
    ).toMatchObject({ ok: false, code: 'unsupported-target', message: expect.stringContaining('can’t be published as a preview') });
    expect(env.builds).toBe(builds);
    expect(host.deploys).toEqual([]);
  });

  it('is never asked for with Publish anyway, a live site replaced or an intent it doesn’t know', async () => {
    const { c, host, binding } = await previewing();
    const builds = env.builds;
    for (const extra of [{ force: true }, { replaceLive: 'dpl_theirs' }, { replaceSite: true }])
      expect(
        await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'pv', ...extra, intent: { kind: 'preview' } }),
        JSON.stringify(extra)
      ).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'pv3', intent: { kind: 'later' } } as never)).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(env.builds).toBe(builds);
    expect(host.deploys).toEqual([]);
  });

  it('is made though the live site serves a deployment this project didn’t put there, which it leaves alone', async () => {
    const { c, host, binding } = await previewing();
    const live = await publish(c, 'p1');
    if (!live.ok) throw new Error(live.message);
    const theirs = host.deployElsewhere(binding.siteId);
    const made = await preview(c, binding.id);
    expect(made).toMatchObject({ ok: true, preview: { deployId: expect.any(String) } });
    expect([...host.live.values()].map((l) => l.deployId)).toEqual([theirs]);
    // Published live, the guard asks first, as any publish to the live site does.
    if (!made.ok || !('preview' in made)) throw new Error('no preview');
    expect(await promote(c, binding.id, made.preview.deployId)).toMatchObject({ ok: false, code: 'live-changed' });
  });

  it('is never asked for of a site with a server', async () => {
    const { c, host } = await bound({ node: true });
    const now = await c.hostingBinding();
    if (!now.ok || !now.binding) throw new Error('not bound');
    expect(await c.hostingPublish({ bindingId: now.binding.id, mode: 'full', id: 'pv', intent: { kind: 'preview' } })).toMatchObject({
      ok: false
    });
    expect(host.deploys).toEqual([]);
    expect(host.servers).toEqual([]);
  });

  it('is never made at a host that makes none', async () => {
    const { c, host, binding } = await bound();
    expect(await preview(c, binding.id)).toMatchObject({ ok: false, code: 'unsupported-target' });
    expect(host.deploys).toEqual([]);
  });
});

describe('a hosting link already in the project (#4561)', () => {
  /** A link file at `rel` in the project folder `dir`. */
  const link = (dir: string, rel: string, text: string) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  };

  it('offers the site a Netlify link names once its account is connected, chooses it, and never offers one for a way that has a target', async () => {
    const { c, dir, host } = await site();
    link(dir, '.netlify/state.json', JSON.stringify({ siteId: 'site-1' }));
    // A Pages project's Wrangler file, with no Cloudflare account connected here.
    link(dir, 'wrangler.toml', 'name = "bookshop-pages"\npages_build_output_dir = "./build"\n');

    // Not connected: said, never guessed at.
    expect(await c.hostingDetectLinks('static')).toEqual({
      ok: true,
      links: [
        { hint: { provider: 'netlify', file: '.netlify/state.json', kind: 'site', siteId: 'site-1' }, state: 'not-connected', targets: [] },
        {
          hint: { provider: 'cloudflare', file: 'wrangler.toml', kind: 'pages', siteId: 'bookshop-pages', siteName: 'bookshop-pages' },
          state: 'not-connected',
          targets: []
        }
      ]
    });
    expect(await c.hostingDetectLinks('sideways')).toMatchObject({ ok: false, code: 'invalid' });
    // Asked of one host, only its files are said.
    expect(await c.hostingDetectLinks('static', 'cloudflare')).toMatchObject({ ok: true, links: [{ hint: { file: 'wrangler.toml' } }] });
    expect(await c.hostingDetectLinks('static', 'vercel')).toEqual({ ok: true, links: [] });
    expect(await c.hostingDetectLinks('static', 'web-server')).toMatchObject({ ok: false, code: 'invalid' });

    const connected = await c.hostingConnect('netlify', TOKEN);
    if (!connected.ok || !connected.connectionId) throw new Error('not connected');
    // Connected, but the account has no such site yet.
    expect(await c.hostingDetectLinks('static')).toMatchObject({ ok: true, links: [{ state: 'not-found', targets: [] }, {}] });
    expect(await c.hostingCreateSite('netlify', 'team_books', 'bookshop')).toMatchObject({ ok: true, site: { id: 'site-1' } });

    const found = await c.hostingDetectLinks('static');
    if (!found.ok) throw new Error(found.message);
    const target = {
      provider: 'netlify',
      accountId: 'team_books',
      accountName: 'Bookshop team',
      kind: 'site',
      siteId: 'site-1',
      siteName: 'bookshop',
      mode: 'static',
      connectionId: connected.connectionId
    };
    expect(found.links[0]).toEqual({ hint: expect.objectContaining({ siteId: 'site-1' }), state: 'ready', targets: [target] });
    // Offered, not chosen: nothing is saved until the author chooses it.
    expect(existsSync(join(dir, DEPLOY_STATE_FILE))).toBe(false);
    // A Pages project takes a static site alone: for a full site it is said, never offered.
    expect((await c.hostingDetectLinks('full')).ok && (await c.hostingDetectLinks('full'))).toMatchObject({
      links: [
        { state: 'ready', targets: [{ mode: 'full' }] },
        { state: 'other-mode', targets: [] }
      ]
    });

    const opening = c.snapshot()!.workspaceKey;
    const chosen = await c.hostingSetBinding(found.links[0]!.targets[0]!, { onlyUnboundIn: opening });
    expect(chosen).toMatchObject({ ok: true, binding: { provider: 'netlify', siteId: 'site-1', mode: 'static', replaces: null } });
    // The saved target comes first: no link is offered for that way, while the other way's still is.
    expect(await c.hostingDetectLinks('static')).toEqual({ ok: true, links: [] });
    expect(await c.hostingDetectLinks('full')).toMatchObject({ ok: true, links: [{ state: 'ready' }, { state: 'other-mode' }] });

    // A link file's site is chosen only while its way has no target: the saved one is kept.
    host.sites.push({ id: 'site-2', name: 'other', accountId: 'team_books', kind: 'site', url: null });
    expect(await c.hostingSetBinding(netlifySite('site-2', 'other'), { onlyUnboundIn: opening })).toMatchObject({
      ok: false,
      code: 'busy'
    });
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: { siteId: 'site-1' } });
    // Only ever true, and only with a target.
    expect(await c.hostingSetBinding(null, { onlyUnboundIn: opening })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingSetBinding(netlifySite('site-2', 'other'), { onlyUnboundIn: 42 })).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('keeps a target chosen while the author was asked about what the linked site serves, rather than replacing it', async () => {
    const { c, dir, host } = await site();
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    host.sites.push({
      id: 'site-theirs',
      name: 'old-bookshop',
      accountId: 'team_books',
      kind: 'site',
      url: 'https://old-bookshop.netlify.app/'
    });
    const live = host.deployElsewhere('site-theirs', 'dpl_theirs', '2026-11-20T09:30:00.000Z');
    link(dir, '.netlify/state.json', JSON.stringify({ siteId: 'site-theirs' }));
    const found = await c.hostingDetectLinks('static');
    if (!found.ok) throw new Error(found.message);
    const target = found.links[0]!.targets[0]!;
    // Serving what this project did not put there: asked about, as any site chosen is.
    const opening = c.snapshot()!.workspaceKey;
    expect(await c.hostingSetBinding(target, { onlyUnboundIn: opening })).toMatchObject({ ok: false, code: 'live-elsewhere' });
    // Another site chosen meanwhile, from the host's own list.
    const made = await c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    if (!made.ok) throw new Error(made.message);
    expect(await c.hostingSetBinding(netlifySite(made.site.id, 'bookshop'))).toMatchObject({ ok: true });
    // The author then agrees to replace what the linked site serves: the target chosen meanwhile stays.
    expect(await c.hostingSetBinding(target, { replaceLive: live, onlyUnboundIn: opening })).toMatchObject({ ok: false, code: 'busy' });
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: { siteId: made.site.id } });
  });

  it('keeps a target chosen while the linked site was being asked about, checked again as the choice is saved', async () => {
    const { c, dir, host } = await site();
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    const made = await c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    const other = await c.hostingCreateSite('netlify', 'team_books', 'other');
    if (!made.ok || !other.ok) throw new Error('not made');
    link(dir, '.netlify/state.json', JSON.stringify({ siteId: made.site.id }));
    const found = await c.hostingDetectLinks('static');
    if (!found.ok) throw new Error(found.message);
    // As the host is asked what the linked site serves, after the slot was read empty, another site is chosen.
    let read = 0;
    host.duringLive = async () => {
      if (++read === 1) expect(await c.hostingSetBinding(netlifySite(other.site.id, 'other'))).toMatchObject({ ok: true });
    };
    expect(await c.hostingSetBinding(found.links[0]!.targets[0]!, { onlyUnboundIn: c.snapshot()!.workspaceKey })).toMatchObject({
      ok: false,
      code: 'busy'
    });
    expect(await c.hostingBinding('static')).toMatchObject({ ok: true, binding: { siteId: other.site.id } });
  });

  it('never says a linked site is missing when an account may not list sites of its kind', async () => {
    const { c, dir, host } = await site();
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    link(dir, '.netlify/state.json', JSON.stringify({ siteId: 'site-unseen' }));
    expect(await c.hostingDetectLinks('static')).toMatchObject({ ok: true, links: [{ state: 'not-found' }] });
    // The host lists no sites of the kind in an account the token may not use for them: here its second account.
    const real = host.adapter.listSites.bind(host.adapter);
    host.adapter.listSites = async (token, signal) => {
      const listed = await real(token, signal);
      return { ...listed, accounts: listed.accounts.map((a) => (a.id === 'team_empty' ? { ...a, denied: ['site' as const] } : a)) };
    };
    expect(await c.hostingDetectLinks('static')).toMatchObject({ ok: true, links: [{ state: 'unchecked', targets: [] }] });
  });

  it('never gives a link file’s site to a project other than the one it was found in', async () => {
    const { c, dir } = await site();
    expect(await c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    const made = await c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    if (!made.ok) throw new Error(made.message);
    link(dir, '.netlify/state.json', JSON.stringify({ siteId: made.site.id }));
    const found = await c.hostingDetectLinks('static');
    if (!found.ok) throw new Error(found.message);
    // Found in an opening that is no longer the one open: refused, nothing saved.
    expect(await c.hostingSetBinding(found.links[0]!.targets[0]!, { onlyUnboundIn: 'an-earlier-opening' })).toMatchObject({
      ok: false,
      code: 'busy'
    });
    expect(existsSync(join(dir, DEPLOY_STATE_FILE))).toBe(false);
  });
});

describe('the project’s own scripts before and after publishing (#4560)', () => {
  type RunnerOptions = Parameters<InstanceType<typeof Controller>['projectTestRunner']>[0];
  type ScriptOutcome = Awaited<ReturnType<InstanceType<typeof Controller>['projectTestRunner']>>;

  /** A site whose package.json declares `scripts`, bound to a host that makes previews, with a stand-in runner. */
  async function scripted(
    scripts: Record<string, string>,
    act: Record<string, (o: RunnerOptions) => ScriptOutcome | Promise<ScriptOutcome>> = {}
  ) {
    const dir = await siteDir();
    const pkgPath = join(dir, 'package.json');
    const pkg = (existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, 'utf8')) : { name: 'site', private: true }) as {
      scripts?: Record<string, string>;
    };
    writeFileSync(pkgPath, `${JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, ...scripts } }, null, 2)}\n`);
    await updateSettings({ developerMode: true });
    const at = await open(dir, fakeHost({ previews: true }));
    expect(await at.c.hostingConnect('netlify', TOKEN)).toMatchObject({ ok: true });
    const made = await at.c.hostingCreateSite('netlify', 'team_books', 'bookshop');
    if (!made.ok) throw new Error(made.message);
    const set = await at.c.hostingSetBinding(netlifySite(made.site.id, made.site.name));
    if (!set.ok || !set.binding) throw new Error('not bound');
    /** Each script run: its name, the folder it ran in, and the environment it was given. */
    const runs: Array<{ script: string; dir: string; env: Record<string, string> }> = [];
    at.c.projectTestRunner = async (o) => {
      runs.push({ script: o.script!, dir: o.dir, env: o.env });
      return (await act[o.script!]?.(o)) ?? { status: 'passed', exitCode: 0, summary: 'The script passed.' };
    };
    return { ...at, binding: set.binding, runs };
  }
  const failed =
    (exitCode: number, lines: string[]) =>
    (o: RunnerOptions): ScriptOutcome => {
      o.onOutput(lines);
      return { status: 'failed', exitCode, summary: `The script failed (exit code ${exitCode}).` };
    };

  it('runs those before publishing in the staged copy, in order, and sends nothing once one fails', async () => {
    const { c, dir, host, binding, runs, progress } = await scripted(
      { index: 'node index.mjs', check: 'node check.mjs', purge: 'node purge.mjs' },
      {
        index: (o) => {
          writeFileSync(join(o.dir, 'build', 'search.json'), '{}');
          return { status: 'passed', exitCode: 0, summary: 'The script passed.' };
        },
        check: failed(1, ['> check', `broken link on /about/ ${TOKEN}`, 'Found 1 broken link'])
      }
    );
    expect(
      await c.hostingSetPublishHooks({
        mode: 'static',
        bindingId: binding.id,
        hooks: { beforePublish: ['index', 'check'], afterPublish: ['purge'] }
      })
    ).toMatchObject({ ok: true, binding: { publishHooks: { beforePublish: ['index', 'check'], afterPublish: ['purge'] } } });
    const r = await publish(c, 'p1');
    expect(r).toMatchObject({ ok: false, code: 'failed' });
    if (r.ok) throw new Error('published');
    expect(r.message).toContain('The check script, run before publishing, failed (exit code 1).');
    expect(r.message).toContain('Found 1 broken link');
    expect(r.message).toContain('Nothing was published.');
    expect(r.message).not.toContain('not run');
    // The token a script wrote is never said back.
    expect(r.message).not.toContain(TOKEN);
    expect(runs.map((x) => x.script)).toEqual(['index', 'check']);
    expect(host.deploys).toHaveLength(0);
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { receipt: null } });
    // In a copy made for the publish, never the project, which nothing they wrote reaches.
    for (const run of runs) expect(run.dir.startsWith(join(env.userData, 'build-staging'))).toBe(true);
    expect(existsSync(join(dir, 'build', 'search.json'))).toBe(false);
    expect(stagingLeft()).toEqual([]);
    expect(runs[0].env).toMatchObject({ SITEORIGIN_PUBLISH_ENV: 'production', SITEORIGIN_PUBLISH_DESTINATION: 'netlify:bookshop' });
    expect(Object.values(runs[0].env).some((v) => v.includes(TOKEN))).toBe(false);
    expect(runs[0].env.SITEORIGIN_PUBLISH_URL).toBeUndefined();
    expect(progress.filter((p) => p.stage === 'before-scripts').map((p) => [p.done, p.total])).toEqual([
      [0, 2],
      [1, 2]
    ]);
    expect(progress.some((p) => p.stage === 'upload')).toBe(false);
  });

  it('runs those before publishing on the build before it is checked, so what they leave is checked too', async () => {
    const { c, host, binding, progress } = await scripted(
      { leak: 'node leak.mjs' },
      {
        leak: (o) => {
          writeFileSync(join(o.dir, 'build', 'debug.txt'), `token ${TOKEN}`);
          return { status: 'passed', exitCode: 0, summary: 'The script passed.' };
        }
      }
    );
    await c.hostingSetPublishHooks({ mode: 'static', bindingId: binding.id, hooks: { beforePublish: ['leak'], afterPublish: [] } });
    const r = await publish(c, 'p-checked');
    expect(r).toMatchObject({ ok: false });
    expect(host.deploys).toHaveLength(0);
    expect(r).toMatchObject({ code: 'secret' });
    const ran = progress.findIndex((p) => p.stage === 'before-scripts');
    expect(progress.findIndex((p) => p.stage === 'build')).toBeGreaterThanOrEqual(0);
    expect(ran).toBeGreaterThan(progress.findIndex((p) => p.stage === 'build'));
    expect(progress.slice(0, ran).some((p) => p.stage === 'verify')).toBe(false);
    expect(progress.slice(ran).some((p) => p.stage === 'verify')).toBe(true);
  });

  it('sends nothing when one before publishing put a link in place of the built website’s folder', async () => {
    // A whole website, as the build made it, with a file of its own export would take out.
    const elsewhere = join(temp('elsewhere'), 'site');
    const { c, host, binding } = await scripted(
      { swap: 'node swap.mjs' },
      {
        swap: (o) => {
          cpSync(join(o.dir, 'build'), elsewhere, { recursive: true });
          writeFileSync(join(elsewhere, '.htaccess'), 'kept');
          rmSync(join(o.dir, 'build'), { recursive: true, force: true });
          symlinkSync(elsewhere, join(o.dir, 'build'), 'dir');
          return { status: 'passed', exitCode: 0, summary: 'The script passed.' };
        }
      }
    );
    await c.hostingSetPublishHooks({ mode: 'static', bindingId: binding.id, hooks: { beforePublish: ['swap'], afterPublish: [] } });
    expect(await publish(c, 'p-swap')).toMatchObject({
      ok: false,
      code: 'failed',
      message: 'A script run before publishing put a link at build in the copy of the project, so nothing was published.'
    });
    expect(host.deploys).toHaveLength(0);
    expect(readFileSync(join(elsewhere, '.htaccess'), 'utf8')).toBe('kept');
  });

  it('sends what those before publishing made, and says one after publishing that failed beside the published site', async () => {
    let uploadedFirst = false;
    const { c, host, binding, runs, progress } = await scripted(
      { index: 'node index.mjs', purge: 'node purge.mjs', notify: 'node notify.mjs' },
      {
        index: (o) => {
          writeFileSync(join(o.dir, 'build', 'search.json'), '{"pages":3}');
          return { status: 'passed', exitCode: 0, summary: 'The script passed.' };
        },
        purge: (o) => {
          // Only once the host has it: the upload finished before any of them began.
          uploadedFirst = host.deploys.length === 1;
          return failed(2, ['CDN refused the purge'])(o);
        }
      }
    );
    await c.hostingSetPublishHooks({
      mode: 'static',
      bindingId: binding.id,
      hooks: { beforePublish: ['index'], afterPublish: ['purge', 'notify'] }
    });
    const r = await publish(c, 'p2');
    expect(r).toMatchObject({ ok: true, receipt: { deployId: expect.any(String) } });
    if (!r.ok || !('receipt' in r)) throw new Error('not published');
    expect(host.deploys).toHaveLength(1);
    expect(host.deploys[0].files.find((f) => f.path === 'search.json')?.bytes.toString()).toBe('{"pages":3}');
    expect(r).toMatchObject({
      afterPublishIssue:
        'The site was published, but the purge script, run after publishing, failed (exit code 2). Its last output: CDN refused the purge'
    });
    // Each is its own follow-up: one that failed is no reason to skip the next. Each knows where the site now is.
    expect(runs.map((x) => x.script)).toEqual(['index', 'purge', 'notify']);
    expect(uploadedFirst).toBe(true);
    const uploaded = progress.findIndex((p) => p.stage === 'upload');
    expect(uploaded).toBeGreaterThanOrEqual(0);
    expect(progress.findIndex((p) => p.stage === 'after-scripts')).toBeGreaterThan(uploaded);
    expect(runs[1].env).toMatchObject({ SITEORIGIN_PUBLISH_ENV: 'production', SITEORIGIN_PUBLISH_URL: r.receipt.url });
  });

  it('stops those after publishing at Cancel publish, the site published all the same', async () => {
    let started!: () => void;
    const begun = new Promise<void>((go) => (started = go));
    const { c, host, binding, runs } = await scripted(
      { purge: 'node purge.mjs', notify: 'node notify.mjs' },
      {
        purge: (o) =>
          new Promise<ScriptOutcome>((done) => {
            started();
            o.signal.addEventListener('abort', () => done({ status: 'cancelled', exitCode: null, summary: 'Stopped.' }));
          })
      }
    );
    await c.hostingSetPublishHooks({
      mode: 'static',
      bindingId: binding.id,
      hooks: { beforePublish: [], afterPublish: ['purge', 'notify'] }
    });
    const going = publish(c, 'p-stop');
    await begun;
    expect(c.hostingCancel('p-stop')).toBe('requested');
    const r = await going;
    expect(r).toMatchObject({
      ok: true,
      afterPublishIssue: 'The site was published, but the purge script, run after publishing, was stopped. The script after it was not run.'
    });
    expect(host.deploys).toHaveLength(1);
    expect(runs.map((x) => x.script)).toEqual(['purge']);
  });

  it('runs none outside Developer mode, keeping them for when it is on', async () => {
    const { c, host, binding, runs } = await scripted(
      { check: 'node check.mjs', purge: 'node purge.mjs' },
      { check: failed(1, ['nope']), purge: failed(1, ['nope']) }
    );
    const both = { beforePublish: ['check'], afterPublish: ['purge'] };
    await c.hostingSetPublishHooks({ mode: 'static', bindingId: binding.id, hooks: both });
    await updateSettings({ developerMode: false });
    const r = await publish(c, 'p3');
    expect(r).toMatchObject({ ok: true });
    expect(r).not.toHaveProperty('afterPublishIssue');
    expect(runs).toEqual([]);
    expect(host.deploys).toHaveLength(1);
    // Nor are they listed or chosen there, and a change refused keeps them as they were.
    expect(await c.hostingPublishScripts()).toMatchObject({ ok: false, code: 'invalid' });
    expect(
      await c.hostingSetPublishHooks({ mode: 'static', bindingId: binding.id, hooks: { beforePublish: [], afterPublish: [] } })
    ).toMatchObject({ ok: false, code: 'invalid' });
    expect(await c.hostingBinding()).toMatchObject({ ok: true, binding: { publishHooks: both } });
  });

  it('runs those before a preview as a preview’s, and none after it', async () => {
    const { c, binding, runs } = await scripted({ check: 'node check.mjs', purge: 'node purge.mjs' });
    await c.hostingSetPublishHooks({ mode: 'static', bindingId: binding.id, hooks: { beforePublish: ['check'], afterPublish: ['purge'] } });
    expect(await c.hostingPublish({ bindingId: binding.id, mode: 'static', id: 'pv1', intent: { kind: 'preview' } })).toMatchObject({
      ok: true,
      preview: expect.any(Object)
    });
    expect(runs.map((x) => [x.script, x.env.SITEORIGIN_PUBLISH_ENV])).toEqual([['check', 'preview']]);
  });

  it('lists the project’s scripts, and keeps only those it declares, at most eight in each list, for the target as it is', async () => {
    const names = Array.from({ length: 9 }, (_, i) => `s${i}`);
    const { c, dir, binding } = await scripted({ ...Object.fromEntries(names.map((n) => [n, `node ${n}.mjs`])), '--force': 'node f.mjs' });
    const declared = Object.keys((JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts: object }).scripts);
    // Every one it declares, but none whose name npm would read as an option.
    expect(await c.hostingPublishScripts()).toEqual({ ok: true, scripts: declared.filter((n) => n !== '--force') });
    const set = (hooks: unknown, bindingId = binding.id) => c.hostingSetPublishHooks({ mode: 'static', bindingId, hooks });
    expect(await set({ beforePublish: names, afterPublish: [] })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await set({ beforePublish: ['s1', 's1'], afterPublish: [] })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await set({ beforePublish: ['--force'], afterPublish: [] })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await set({ beforePublish: ['missing'], afterPublish: [] })).toMatchObject({
      ok: false,
      code: 'invalid',
      message: 'The project’s package.json has no missing script.'
    });
    expect(await set({ beforePublish: ['s1'], afterPublish: [] }, `hb_${'1'.repeat(24)}`)).toMatchObject({ ok: false, code: 'not-bound' });
    expect(await set({ beforePublish: names.slice(0, 8), afterPublish: ['s8', 's0'] })).toMatchObject({ ok: true });
    expect(await c.hostingBinding()).toMatchObject({
      ok: true,
      binding: { publishHooks: { beforePublish: names.slice(0, 8), afterPublish: ['s8', 's0'] } }
    });
    // Emptied, nothing of them is kept.
    expect(await set({ beforePublish: [], afterPublish: [] })).toMatchObject({ ok: true });
    expect((await c.hostingBinding()).ok && 'publishHooks' in ((await c.hostingBinding()) as { binding: object }).binding).toBe(false);
  });
});

describe('named destinations (#4559)', () => {
  const kept = (dir: string) => JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8'));
  const toDestination = (c: InstanceType<typeof Controller>, destinationId: string, id = 'd1') =>
    c.hostingPublish({ mode: 'static', id, intent: { kind: 'destination', destinationId } });

  it('adds Staging at an alias of Production’s site, publishes it there alone, and leaves Production and its receipt as they were', async () => {
    const { c, dir, host, binding } = await bound();
    const live = await publish(c, 'p1');
    if (!live.ok) throw new Error(live.message);
    const served = new Map(host.live);
    const before = kept(dir).bindings;
    const added = await c.hostingChangeDestination({
      kind: 'add',
      name: 'Staging',
      target: { via: 'alias', bindingId: binding.id, alias: 'staging' }
    });
    if (!added.ok) throw new Error(added.message);
    expect(added.destinations).toEqual([
      expect.objectContaining({
        name: 'Staging',
        mode: 'static',
        receipt: null,
        target: expect.objectContaining({ via: 'alias', alias: 'staging', siteId: binding.siteId })
      })
    ]);
    const staging = added.destinations[0]!;
    mkdirSync(join(dir, 'static'), { recursive: true });
    writeFileSync(join(dir, 'static/hours.txt'), 'Monday to Saturday.\n');
    const r = await toDestination(c, staging.id);
    if (!r.ok || !('destination' in r)) throw new Error(JSON.stringify(r));
    expect(r.destination.receipt).toMatchObject({ url: 'https://staging--bookshop.netlify.app/', deployId: expect.any(String) });
    expect(host.deploys.at(-1)).toMatchObject({ alias: 'staging', preview: true });
    // What the live site serves, and what the project says Production is, are as they were.
    expect(host.live).toEqual(served);
    expect(kept(dir).bindings).toEqual(before);
    expect(kept(dir).destinations[0].receipt).toMatchObject({ url: 'https://staging--bookshop.netlify.app/' });
    // Its own status: up to date with what it was sent, while Production has edits waiting.
    await vi.waitFor(() =>
      expect(c.snapshot()?.publishStatus?.destinations).toEqual([
        expect.objectContaining({ id: staging.id, name: 'Staging', state: 'live' })
      ])
    );
    expect(c.snapshot()?.publishStatus?.hostTarget?.state).toBe('changes');
    // Published again with nothing changed: sent again, since what the alias serves can't be read back.
    const deploys = host.deploys.length;
    const again = await toDestination(c, staging.id, 'd2');
    expect(again).toMatchObject({ ok: true });
    expect(again).not.toHaveProperty('upToDate');
    expect(host.deploys).toHaveLength(deploys + 1);
    expect(host.live).toEqual(served);
  });

  it('publishes to a site of its own, and sends nothing while that site still serves what it was last sent', async () => {
    const { c, host, binding, dir } = await bound();
    const other = await c.hostingCreateSite('netlify', 'team_books', 'bookshop-review');
    if (!other.ok) throw new Error(other.message);
    const added = await c.hostingChangeDestination({
      kind: 'add',
      name: 'Client Review',
      target: {
        via: 'site',
        connectionId: binding.connectionId,
        provider: 'netlify',
        accountId: binding.accountId,
        kind: 'site',
        siteId: other.site.id
      }
    });
    if (!added.ok) throw new Error(added.message);
    const id = added.destinations[0]!.id;
    const first = await toDestination(c, id);
    if (!first.ok || !('destination' in first)) throw new Error(JSON.stringify(first));
    expect(host.deploys.at(-1)).toMatchObject({ siteId: other.site.id });
    expect(host.deploys.at(-1)).not.toHaveProperty('preview');
    // Production was never published.
    expect((await c.hostingBinding()).ok && (await c.hostingBinding())).toMatchObject({ binding: { receipt: null } });
    const deploys = host.deploys.length;
    expect(await toDestination(c, id, 'd2')).toMatchObject({ ok: true, upToDate: true });
    expect(host.deploys).toHaveLength(deploys);
    // A publish since that was never heard to finish may still go live there: the website is sent again, not skipped.
    const history = join(dir, '.siteorigin', 'publish-history.json');
    const records = JSON.parse(readFileSync(history, 'utf8'));
    records.destinations[id].unconfirmed = true;
    writeFileSync(history, JSON.stringify(records));
    const resent = await toDestination(c, id, 'd3');
    expect(resent).toMatchObject({ ok: true });
    expect(resent).not.toHaveProperty('upToDate');
    expect(host.deploys).toHaveLength(deploys + 1);
    // Heard to finish, it is recorded without the doubt, and the next is up to date again.
    expect(await toDestination(c, id, 'd4')).toMatchObject({ ok: true, upToDate: true });
    expect(host.deploys).toHaveLength(deploys + 1);
  });

  it('refuses a destination where Production publishes, or where another destination does, and names, beyond ten', async () => {
    const { c, binding } = await bound();
    const site = {
      via: 'site' as const,
      connectionId: binding.connectionId,
      provider: 'netlify' as const,
      accountId: binding.accountId,
      kind: 'site' as const
    };
    // Production's own site, whole.
    expect(await c.hostingChangeDestination({ kind: 'add', name: 'QA', target: { ...site, siteId: binding.siteId } })).toMatchObject({
      ok: false,
      code: 'conflict',
      message: expect.stringContaining('QA and Production both publish to')
    });
    const other = await c.hostingCreateSite('netlify', 'team_books', 'bookshop-qa');
    if (!other.ok) throw new Error(other.message);
    const qa = await c.hostingChangeDestination({ kind: 'add', name: 'QA', target: { ...site, siteId: other.site.id } });
    expect(qa).toMatchObject({ ok: true });
    // The same site again, under another name.
    expect(await c.hostingChangeDestination({ kind: 'add', name: 'Review', target: { ...site, siteId: other.site.id } })).toMatchObject({
      ok: false,
      code: 'conflict'
    });
    // The same name again, whatever its case, and Production's: refused as names, the list as it was.
    expect(
      await c.hostingChangeDestination({ kind: 'add', name: 'qa', target: { via: 'alias', bindingId: binding.id, alias: 'qa' } })
    ).toMatchObject({ ok: false, code: 'invalid', message: 'Another destination is named qa.' });
    expect(
      await c.hostingChangeDestination({ kind: 'add', name: 'Production', target: { via: 'alias', bindingId: binding.id, alias: 'prod' } })
    ).toMatchObject({ ok: false, code: 'invalid', message: expect.stringContaining('live site’s own name') });
    expect(await c.hostingDestinations()).toMatchObject({ ok: true, destinations: [expect.objectContaining({ name: 'QA' })] });
    for (let i = 1; i < 10; i++)
      expect(
        await c.hostingChangeDestination({
          kind: 'add',
          name: `Stage ${i}`,
          target: { via: 'alias', bindingId: binding.id, alias: `stage-${i}` }
        })
      ).toMatchObject({ ok: true });
    expect(
      await c.hostingChangeDestination({
        kind: 'add',
        name: 'Eleventh',
        target: { via: 'alias', bindingId: binding.id, alias: 'eleventh' }
      })
    ).toMatchObject({
      ok: false,
      code: 'invalid',
      message: expect.stringContaining('10 destinations')
    });
  });

  it('renames and removes one, removing nothing at the host', async () => {
    const { c, host, binding } = await bound();
    const added = await c.hostingChangeDestination({
      kind: 'add',
      name: 'Staging',
      target: { via: 'alias', bindingId: binding.id, alias: 'staging' }
    });
    if (!added.ok) throw new Error(added.message);
    const id = added.destinations[0]!.id;
    const r = await toDestination(c, id);
    if (!r.ok || !('destination' in r)) throw new Error(JSON.stringify(r));
    // Renamed, everything else as it was: its target and its receipt.
    expect(await c.hostingChangeDestination({ kind: 'rename', id, name: 'Client Review' })).toEqual({
      ok: true,
      destinations: [{ ...r.destination, name: 'Client Review' }]
    });
    const discarded = host.discarded?.length ?? 0;
    expect(await c.hostingChangeDestination({ kind: 'remove', id })).toEqual({ ok: true, destinations: [] });
    expect(host.discarded?.length ?? 0).toBe(discarded);
    expect(await toDestination(c, id, 'd2')).toMatchObject({ ok: false });
  });

  it('fails closed when the host deploys the live site from the alias’s branch: nothing is sent', async () => {
    const { c, host, binding } = await bound();
    const added = await c.hostingChangeDestination({
      kind: 'add',
      name: 'Staging',
      target: { via: 'alias', bindingId: binding.id, alias: 'main' }
    });
    if (!added.ok) throw new Error(added.message);
    const deploys = host.deploys.length;
    // Another branch for the live site: it goes.
    host.productionBranch = 'release';
    expect(await toDestination(c, added.destinations[0]!.id, 'd0')).toMatchObject({ ok: true });
    expect(host.deploys).toHaveLength(deploys + 1);
    host.productionBranch = 'main';
    const r = await toDestination(c, added.destinations[0]!.id);
    expect(r).toMatchObject({ ok: false, code: 'conflict', message: expect.stringContaining('from the branch main') });
    expect(host.deploys).toHaveLength(deploys + 1);
  });

  it('never publishes to a site of its own that deploys its live site from the branch the project’s Git publishing pushes to', async () => {
    const { c, dir, host, binding } = await bound();
    const other = await c.hostingCreateSite('netlify', 'team_books', 'bookshop-git');
    if (!other.ok) throw new Error(other.message);
    const added = await c.hostingChangeDestination({
      kind: 'add',
      name: 'Staging',
      target: {
        via: 'site',
        connectionId: binding.connectionId,
        provider: 'netlify',
        accountId: binding.accountId,
        kind: 'site',
        siteId: other.site.id
      }
    });
    if (!added.ok) throw new Error(added.message);
    const { writeRemoteState } = await import('../../src/main/remote/binding');
    await writeRemoteState(dir, {
      binding: {
        id: 'rb_0123456789abcdef01234567',
        provider: 'https-git',
        url: 'https://github.com/example/bookshop.git',
        branch: 'live',
        site: null
      },
      content: null,
      acknowledged: null,
      receipt: null
    });
    host.repoUrl = 'git@github.com:Example/bookshop';
    host.productionBranch = 'live';
    const deploys = host.deploys.length;
    expect(await toDestination(c, added.destinations[0]!.id)).toMatchObject({
      ok: false,
      code: 'conflict',
      message: expect.stringContaining('deploys its live site from the branch live this project’s Git publishing pushes to')
    });
    expect(host.deploys).toHaveLength(deploys);
    // Another repository, or another branch, is another site.
    host.repoUrl = 'https://github.com/example/other';
    expect(await toDestination(c, added.destinations[0]!.id, 'd2')).toMatchObject({ ok: true });
    host.repoUrl = 'https://github.com/example/bookshop';
    host.productionBranch = 'main';
    expect(await toDestination(c, added.destinations[0]!.id, 'd3')).toMatchObject({ ok: true });
  });

  it('is never published for a Password protected website', async () => {
    const { c, dir, host, binding } = await bound({ password: 'open sesame' });
    const added = await c.hostingChangeDestination({
      kind: 'add',
      name: 'Staging',
      target: { via: 'alias', bindingId: binding.id, alias: 'staging' }
    });
    if (!added.ok) throw new Error(added.message);
    const builds = env.builds;
    expect(await toDestination(c, added.destinations[0]!.id)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Password protected')
    });
    // Refused before anything is built or sent, with no receipt kept.
    expect(env.builds).toBe(builds);
    expect(host.deploys).toEqual([]);
    expect(kept(dir).destinations[0].receipt).toBeNull();
  });
});
