/**
 * Publishing a full site to a Cloudflare Worker with static assets (#2529), against a fake of Cloudflare's API
 * (fake-cloudflare.ts) and no network: Workers are listed beside Pages projects and made under a name workers.dev
 * serves; adapter-cloudflare's build goes up as wrangler sends it (an upload session for the whole manifest, only the
 * files Cloudflare is missing, then the Worker's modules with `nodejs_compat`, deployed at once) and is followed until
 * the new version takes the traffic; a Node.js module Workers cannot run fails the publish naming the endpoint that uses
 * it; the Worker's secrets are listed by name, set one at a time and kept across a deployment; and cancelling, a
 * refusal or a lost answer at each step ends as the hosting contract (provider.ts) says, with no token or secret value
 * in anything the author is told.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetKey, createCloudflareAdapter, DEPLOY_WAIT_MS, type CloudflareOptions } from '../../src/main/hosting/cloudflare';
import {
  assetsIgnore,
  DEFAULT_COMPATIBILITY_DATE,
  importGraph,
  ownImport,
  serverPartOf,
  THREAD_MAP_MAX,
  unavailableModule,
  workerName
} from '../../src/main/hosting/cloudflare-workers';
import { deployBuilt } from '../../src/main/hosting/publish';
import {
  HostingError,
  HostingUnreachable,
  type DeployFile,
  type ServerBuildArtifact,
  type ServerDeployRequest
} from '../../src/main/hosting/provider';
import { HOSTING_CANCELLED } from '@shared/hosting';
import { envelope, fakeCloudflare, refusal, type FakeRequest } from './fake-cloudflare';
import { WORKER_GATE_NOTE, WORKER_SITE_MODULE } from '../../src/main/password-gate-worker';
import { firstOwnImport } from '../../src/main/hosting/worker-source-maps';
import { createThreadPool, spawnThread, ThreadTaskError, type ThreadPool } from '../../src/main/thread-pool';

const TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';
const OTHER = '023e105f4ecef8ad9ca31a8372d0c353';
const SECRET = 'mail-api-value-51HbQ2eLq9xVt3Jm8Wn4Rp7Ys';

/** A clock tests move by hand, and a sleep that moves it rather than waiting. */
function clock() {
  const c = { t: Date.UTC(2026, 10, 30, 12), slept: [] as number[] };
  return {
    c,
    now: () => c.t,
    sleep: async (ms: number, signal?: AbortSignal) => {
      if (signal?.aborted) throw new Error('stopped');
      c.slept.push(ms);
      c.t += ms;
    }
  };
}

/** A Cloudflare with one account, its workers.dev subdomain, and its Pages project; and the adapter. */
function setup(opts: CloudflareOptions = {}) {
  const time = clock();
  const cf = fakeCloudflare({ token: TOKEN, now: time.now });
  cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
  cf.projects.set(ACCOUNT, [{ name: 'bookshop-static', subdomain: 'bookshop-static.pages.dev' }]);
  cf.workerSubdomains.set(ACCOUNT, 'bookshop-team');
  const adapter = createCloudflareAdapter({ fetch: cf.fetch, now: time.now, sleep: time.sleep, probe: cf.probe, ...opts });
  return { cf, adapter, time };
}

/** setup(), with the Worker `bookshop` made by the adapter and the requests that made it forgotten. */
async function withWorker(opts: CloudflareOptions = {}) {
  const s = setup(opts);
  await s.adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'Bookshop', kind: 'worker' });
  s.cf.requests.splice(0);
  return s;
}

/** A file of a build, held in memory as serverArtifact lists one. */
function file(
  path: string,
  content: string | Buffer,
  opts: { read?: () => Promise<Buffer>; size?: number } = {}
): DeployFile & { reads: number } {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const f = {
    path,
    size: opts.size ?? bytes.length,
    sha1: createHash('sha1').update(bytes).digest('hex'),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    reads: 0,
    read: async () => {
      f.reads++;
      return opts.read ? opts.read() : bytes;
    }
  };
  return f;
}

const LOGO = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const HEADERS = '/venue/_app/immutable/*\n  Cache-Control: public, immutable, max-age=31536000\n';

/** What the run endpoint's shared chunk imports: nothing of Node.js unless a test says so. */
interface BuildOptions {
  chunk?: string;
  wrangler?: Record<string, unknown> | null;
  assets?: DeployFile[];
  page?: string;
}

/** adapter-cloudflare's build of a site under /venue, as #2524 hands it over: client/, worker/ and its wrangler.json. */
function build(o: BuildOptions = {}): ServerBuildArtifact {
  const wrangler =
    o.wrangler === undefined
      ? {
          name: 'siteorigin-site',
          main: 'index.js',
          compatibility_date: '2026-11-23',
          compatibility_flags: ['nodejs_als'],
          no_bundle: true,
          assets: { binding: 'ASSETS', directory: '../client' }
        }
      : o.wrangler;
  return {
    provider: 'cloudflare',
    assets: {
      dir: '.svelte-kit/cloudflare/client',
      files: o.assets ?? [
        file('.assetsignore', '_worker.js\n_routes.json\n_headers\n_redirects\ndrafts/\n!drafts/keep.html\nreport-[0-9].pdf\n'),
        // Left out by the ignore file alone: a folder (and a file it tries to take back in), and a glob with a class.
        file('venue/drafts/plan.html', '<h1>Draft</h1>'),
        file('venue/drafts/keep.html', '<h1>Still a draft</h1>'),
        file('venue/report-1.pdf', '%PDF-1 draft'),
        file('_headers', HEADERS),
        file('venue/.assetsignore', '_worker.js\n'),
        file('venue/_app/immutable/app.4f2a.js', 'export const start = () => {};'),
        file('venue/_app/version.json', '{"version":"1"}'),
        file('venue/index.html', o.page ?? '<!doctype html><h1>Harbour fixture page</h1>'),
        file('venue/logo.png', LOGO),
        // The same picture at a second address: kept once, served at both.
        file('venue/copy/logo.png', LOGO),
        file('venue/robots.txt', 'User-agent: *\n')
      ]
    },
    server: {
      dir: '.svelte-kit/cloudflare/worker',
      entries: ['index.js'],
      files: [
        file(
          'index.js',
          "import { server } from './server.js';\nimport { env } from 'cloudflare:workers';\nexport default { fetch: (r) => server.respond(r, env) };\n"
        ),
        file('server.js', "export { server } from './server/index.js';\n"),
        file('server/index.js', "import 'node:async_hooks';\nexport const server = { respond: () => import('./manifest.js') };\n"),
        file('server/index.js.map', '{"version":3}'),
        file(
          'server/manifest.js',
          "export const nodes = [() => import('./entries/endpoints/api/run/_server.ts.js'), () => import('./entries/pages/about/_page.server.js')];\n"
        ),
        file(
          'server/entries/endpoints/api/run/_server.ts.js',
          "import { run } from '../../../../chunks/run.js';\nexport const GET = () => new Response(run());\n"
        ),
        file('server/entries/pages/about/_page.server.js', 'export const load = () => ({});\n'),
        file('server/chunks/run.js', o.chunk ?? "import { randomUUID } from 'node:crypto';\nexport const run = () => randomUUID();\n"),
        file('server/.vite/manifest.json', '{}')
      ]
    },
    config: { dir: '.svelte-kit/cloudflare/worker', files: wrangler ? [file('wrangler.json', JSON.stringify(wrangler))] : [] }
  };
}

const deploy = (adapter: ReturnType<typeof setup>['adapter'], artifact = build(), opts: Partial<ServerDeployRequest> = {}) => {
  const progress: [number, number][] = [];
  const run = adapter.deployServer!(TOKEN, {
    accountId: ACCOUNT,
    siteId: 'bookshop',
    kind: 'worker',
    artifact,
    signal: new AbortController().signal,
    onProgress: (d, t) => progress.push([d, t]),
    ...opts
  });
  return { run, progress };
};

/** What `p` rejects with, as the author would be told it (and as it would be written anywhere). */
/**
 * A deployment made at Cloudflare (a deploy or a rollback in its dashboard), newest of the Worker's, running `versionId`;
 * the clock moved past it, so the fake's next deployment is newer still.
 */
function deployElsewhereAt(time: ReturnType<typeof clock>, w: { deployments: unknown[] }, id: string, versionId: string) {
  w.deployments.unshift({
    id,
    created_on: new Date(time.c.t + 1000).toISOString(),
    source: 'dash',
    strategy: 'percentage',
    versions: [{ version_id: versionId, percentage: 100 }]
  });
  time.c.t += 2000;
}

async function failure(p: Promise<unknown>): Promise<{ code: string; message: string; remedy: boolean; serialized: string }> {
  const e = await p.then(
    () => {
      throw new Error('expected a failure');
    },
    (err: unknown) => err
  );
  expect(e).toBeInstanceOf(HostingError);
  const h = e as HostingError;
  return {
    code: h.code,
    message: h.message,
    remedy: h.remedy,
    serialized: JSON.stringify({ ...h, message: h.message, stack: h.stack, cause: String(h.cause) })
  };
}

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const at = (r: FakeRequest) => `${r.method} ${r.path.replace(`/accounts/${ACCOUNT}`, '')}`;
const isUpload = (r: FakeRequest) => r.path.includes('/workers/assets/upload');
const isScriptPut = (r: FakeRequest) => r.method === 'PUT' && /\/workers\/scripts\/[^/]+$/.test(r.path);

describe('Cloudflare Workers', () => {
  it('are offered for a full site in an account whose token may use Workers but not Pages, beside the Pages projects of another', async () => {
    const { cf, adapter } = setup();
    cf.accounts.push({ id: OTHER, name: 'Agency' });
    cf.denied.add(OTHER);
    cf.workers.set(
      OTHER,
      new Map([['agency-api', { versions: [], deployments: [], route: { enabled: true, previews_enabled: false }, secrets: new Map() }]])
    );
    cf.workersDenied.add(ACCOUNT);
    expect((await adapter.verifyToken(TOKEN)).accounts.map((a) => a.id)).toEqual([ACCOUNT, OTHER]);
    // Workers are asked about only where Pages is refused, so connecting a Pages token costs nothing more.
    expect(cf.requests.filter((r) => r.path.includes('/workers/')).map((r) => r.path)).toEqual([`/accounts/${OTHER}/workers/scripts`]);

    cf.requests.splice(0);
    const listed = await adapter.listSites(TOKEN);
    expect(listed.accounts.map((a) => a.id)).toEqual([ACCOUNT, OTHER]);
    // Each account says the kind the token may not use there, so the editor names the permission to add (#2530).
    expect(listed.accounts.map((a) => [a.id, a.denied])).toEqual([
      [ACCOUNT, ['worker']],
      [OTHER, ['pages']]
    ]);
    expect(listed.sites).toEqual([
      { id: 'bookshop-static', name: 'bookshop-static', accountId: ACCOUNT, kind: 'pages', url: 'https://bookshop-static.pages.dev/' },
      { id: 'agency-api', name: 'agency-api', accountId: OTHER, kind: 'worker', url: null }
    ]);
    expect(cf.requests.every((r) => r.auth === TOKEN && !r.path.includes(TOKEN))).toBe(true);
  });

  it('are listed with the Pages projects of the same account, a name workers.dev cannot serve left out', async () => {
    const { cf, adapter } = setup();
    const worker = () => ({
      versions: [],
      deployments: [],
      route: { enabled: false, previews_enabled: false },
      secrets: new Map<string, string>()
    });
    // No Worker yet is no refusal: the account says nothing is denied there.
    expect((await adapter.listSites(TOKEN)).accounts.map((a) => a.denied)).toEqual([undefined]);
    cf.workers.set(
      ACCOUNT,
      new Map([
        ['bookshop', worker()],
        ['bookshop_old', worker()],
        ['api', worker()]
      ])
    );
    expect((await adapter.listSites(TOKEN)).sites.map((s) => `${s.kind}:${s.id}`)).toEqual([
      'pages:bookshop-static',
      'worker:api',
      'worker:bookshop'
    ]);
  });

  it('come with the account’s workers.dev subdomain in the account list, for a new Worker’s address (#4007)', async () => {
    const { cf, adapter } = setup();
    cf.workerSubdomains.set(ACCOUNT, 'bookshop-team');
    expect((await adapter.listSites(TOKEN)).accounts.map((a) => a.workersSubdomain)).toEqual(['bookshop-team']);
    cf.workerSubdomains.delete(ACCOUNT);
    expect((await adapter.listSites(TOKEN)).accounts.map((a) => a.workersSubdomain)).toEqual([undefined]);
  });

  it('are made under a name workers.dev serves, running a placeholder until the first publish, and never over one already there', async () => {
    const { cf, adapter } = setup();
    expect(workerName('  Café Bookshop — API!! ')).toBe('cafe-bookshop-api');
    expect(workerName('x'.repeat(80))).toHaveLength(63);
    expect(workerName(`${'x'.repeat(62)} y`)).toBe('x'.repeat(62));
    const made = await adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'Café Bookshop', kind: 'worker' });
    expect(made).toEqual({ id: 'cafe-bookshop', name: 'cafe-bookshop', accountId: ACCOUNT, kind: 'worker', url: null });
    expect(cf.requests.map(at)).toEqual(['GET /workers/scripts', 'PUT /workers/scripts/cafe-bookshop']);
    const w = cf.workers.get(ACCOUNT)!.get('cafe-bookshop')!;
    expect(w.versions[0].metadata).toMatchObject({ main_module: 'placeholder.js', compatibility_date: DEFAULT_COMPATIBILITY_DATE });
    expect(w.versions[0].modules['placeholder.js']).toMatchObject({
      type: 'application/javascript+module',
      text: expect.stringContaining('status: 503')
    });
    // Not on workers.dev until a site goes to it.
    expect(w.route.enabled).toBe(false);

    cf.requests.splice(0);
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'cafe bookshop', kind: 'worker' }))).toMatchObject({
      code: 'invalid',
      message: expect.stringContaining('already has a Worker named cafe-bookshop')
    });
    expect(cf.requests.map(at)).toEqual(['GET /workers/scripts']);

    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: '—', kind: 'worker' }))).toMatchObject({
      code: 'invalid',
      message: expect.stringContaining('Give the Cloudflare Worker a name')
    });
  });

  it('say the token may not make them, naming the Workers permission, or that Cloudflare may have made one without saying', async () => {
    const { cf, adapter } = setup();
    cf.workersDenied.add(ACCOUNT);
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'api', kind: 'worker' }))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Account › Workers Scripts › Edit')
    });

    cf.workersDenied.clear();
    cf.hook = (r) => (isScriptPut(r) ? refusal(502, 10013, 'Bad gateway') : undefined);
    const unknown = await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'api', kind: 'worker' }));
    expect(unknown).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('Refresh the list of Workers before making it again')
    });
    // Sent once: the upload replaces a Worker by its name, so one that may have been made is not made again.
    expect(cf.requests.filter(isScriptPut)).toHaveLength(1);
  });
});

describe('checking a Worker before a publish builds (#2652)', () => {
  const target = { accountId: ACCOUNT, kind: 'worker' as const, siteId: 'bookshop' };
  const signal = () => new AbortController().signal;
  const rejected = async (p: Promise<unknown>): Promise<HostingError> => {
    const e = await p.then(
      () => null,
      (x: unknown) => x
    );
    expect(e).toBeInstanceOf(HostingError);
    expect((e as Error).message).not.toContain(TOKEN);
    return e as HostingError;
  };

  it('reads the Worker’s route once, which a Worker with its route off has too', async () => {
    const { cf, adapter } = await withWorker();
    await adapter.checkTarget!(TOKEN, target, signal());
    expect(cf.requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET /accounts/${ACCOUNT}/workers/scripts/bookshop/subdomain`]);
  });

  it('says a connection that failed outright as unreachable, a refused token, a Worker gone and a token without Workers', async () => {
    const { cf, adapter } = await withWorker();
    cf.hook = () => {
      throw new TypeError('fetch failed');
    };
    expect(await rejected(adapter.checkTarget!(TOKEN, target, signal()))).toBeInstanceOf(HostingUnreachable);
    cf.hook = null;
    expect(await rejected(adapter.checkTarget!('cfut_revoked0000000000000000000000000', target, signal()))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('connect again')
    });
    expect(await rejected(adapter.checkTarget!(TOKEN, { ...target, siteId: 'gone' }, signal()))).toMatchObject({
      code: 'not-found',
      message: expect.stringContaining('no Worker named gone')
    });
    cf.workersDenied.add(ACCOUNT);
    expect(await rejected(adapter.checkTarget!(TOKEN, target, signal()))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Workers Scripts')
    });
    cf.workersDenied.clear();
    // Cloudflare's own code for a missing Worker, whatever the status it comes with.
    cf.hook = () => refusal(400, 10007, 'This Worker does not exist on your account.');
    expect(await rejected(adapter.checkTarget!(TOKEN, target, signal()))).toMatchObject({ code: 'not-found' });
    cf.hook = () => refusal(500, 10013, 'Internal error');
    const before = cf.requests.length;
    const busy = await rejected(adapter.checkTarget!(TOKEN, target, signal()));
    expect(busy.code).toBe('failed');
    expect(busy).not.toBeInstanceOf(HostingUnreachable);
    expect(cf.requests.length - before).toBe(1);
  });

  it('calls the request off with the publish', async () => {
    const { cf, adapter } = await withWorker();
    cf.hook = () => new Promise<Response>(() => undefined);
    const off = new AbortController();
    const check = adapter.checkTarget!(TOKEN, target, off.signal);
    await expect.poll(() => cf.requests.length).toBe(1);
    off.abort();
    expect(await rejected(check)).toMatchObject({ code: 'cancelled' });
  });
});

describe('publishing a password-protected full site to a Worker (#2619)', () => {
  const GATE = `${WORKER_GATE_NOTE}import site from "./${WORKER_SITE_MODULE}";\nexport default { fetch: (r, env, ctx) => site.fetch(r, env, ctx) };\n`;
  /** The build as protectWorkerSite leaves it: the check as its entry, the site's own Worker beside it, run before the assets. */
  function gated(o: { entry?: string; site?: boolean; first?: unknown } = {}): ServerBuildArtifact {
    const b = build({
      wrangler: {
        name: 'siteorigin-site',
        main: 'index.js',
        compatibility_date: '2026-11-23',
        assets: { binding: 'ASSETS', directory: '../client', ...(o.first === undefined ? {} : { run_worker_first: o.first }) }
      }
    });
    const own = b.server.files.find((f) => f.path === 'index.js')!;
    const files = b.server.files.filter((f) => f.path !== 'index.js');
    files.push(file('index.js', o.entry ?? GATE));
    if (o.site !== false)
      files.push(
        file(
          WORKER_SITE_MODULE,
          own.path === 'index.js' ? "import { server } from './server.js';\nexport default { fetch: (r) => server.respond(r) };\n" : ''
        )
      );
    return { ...b, server: { ...b.server, files } };
  }

  it('sends the check as the Worker’s entry, the site’s own Worker beside it, and runs it before the static assets', async () => {
    const { cf, adapter } = await withWorker();
    await deploy(adapter, gated({ first: true }), { passwordGate: true }).run;
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    const version = w.versions[w.versions.length - 1];
    expect(version.metadata.main_module).toBe('index.js');
    expect(version.modules['index.js'].text).toBe(GATE);
    expect(version.modules[WORKER_SITE_MODULE].type).toBe('application/javascript+module');
    expect((version.metadata.assets as { config: Record<string, unknown> }).config.run_worker_first).toBe(true);
  });

  it('refuses a protected build whose check is missing or would run after the assets, before anything is uploaded', async () => {
    const { cf, adapter } = await withWorker();
    for (const artifact of [
      build(),
      gated({ first: false }),
      gated({ first: ['/api/*'] }),
      gated({}),
      gated({ first: true, site: false }),
      gated({ first: true, entry: 'export default {}' })
    ])
      expect(await failure(deploy(adapter, artifact, { passwordGate: true }).run)).toMatchObject({
        code: 'failed',
        message: expect.stringContaining('built without its password check in front of its files')
      });
    expect(cf.requests.some((r) => r.path.includes('assets-upload-session') || isScriptPut(r))).toBe(false);
  });
});

describe('publishing a full site to a Worker', () => {
  it('sends the assets Cloudflare is missing, then the Worker with nodejs_compat, and is live at its workers.dev address', async () => {
    const { cf, adapter } = await withWorker();
    // Cloudflare already has the picture from an earlier publish: a partial upload.
    cf.workerAssets.set(assetKey(LOGO, 'venue/logo.png'), { bytes: LOGO, contentType: 'image/png' });
    const { run, progress } = deploy(adapter);
    const outcome = await run;
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    const version = w.versions[w.versions.length - 1];
    expect(outcome).toEqual({ deployId: w.deployments[0].id, url: 'https://bookshop.bookshop-team.workers.dev/' });

    expect(cf.requests.map(at)).toEqual([
      'GET /workers/subdomain',
      'GET /workers/scripts/bookshop/subdomain',
      'POST /workers/scripts/bookshop/assets-upload-session',
      'POST /workers/assets/upload?base64=true',
      'POST /workers/assets/upload?base64=true',
      'PUT /workers/scripts/bookshop',
      'GET /workers/scripts/bookshop/deployments',
      // The Worker has no domain of its own, so it is served at workers.dev.
      'GET /workers/domains?service=bookshop',
      // workers.dev is turned on only once the new version is live, as its setting is then.
      'GET /workers/scripts/bookshop/subdomain',
      'POST /workers/scripts/bookshop/subdomain'
    ]);
    expect(w.route).toEqual({ enabled: true, previews_enabled: false });

    // The whole manifest, at the addresses each file is served at: never the ignore file, the rules or Pages' server files.
    const session = cf.requests.find((r) => r.path.endsWith('/assets-upload-session'))!.json as {
      manifest: Record<string, { hash: string; size: number }>;
    };
    expect(Object.keys(session.manifest).sort()).toEqual([
      '/venue/_app/immutable/app.4f2a.js',
      '/venue/_app/version.json',
      '/venue/copy/logo.png',
      '/venue/index.html',
      '/venue/logo.png',
      '/venue/robots.txt'
    ]);
    expect(session.manifest['/venue/index.html']).toEqual({
      hash: assetKey(Buffer.from('<!doctype html><h1>Harbour fixture page</h1>'), 'venue/index.html'),
      size: 44
    });
    // Only what Cloudflare was missing went up, with the session's token, each as the type it is served as.
    const uploads = cf.requests.filter(isUpload);
    expect(uploads.every((r) => r.auth !== TOKEN && r.auth?.startsWith('eyJ'))).toBe(true);
    expect([...cf.workerAssets.values()].map((a) => a.contentType).sort()).toEqual([
      'application/javascript',
      'application/json',
      'image/png',
      'text/html; charset=utf-8',
      'text/plain; charset=utf-8'
    ]);
    expect(cf.workerAssets.get(assetKey(Buffer.from('User-agent: *\n'), 'venue/robots.txt'))?.bytes.toString()).toBe('User-agent: *\n');

    // The Worker: its modules as wrangler types them (no source maps or Vite's manifest), how it runs, and its assets.
    expect(Object.fromEntries(Object.entries(version.modules).map(([k, v]) => [k, v.type]))).toEqual({
      'index.js': 'application/javascript+module',
      'server.js': 'application/javascript+module',
      'server/index.js': 'application/javascript+module',
      'server/manifest.js': 'application/javascript+module',
      'server/entries/endpoints/api/run/_server.ts.js': 'application/javascript+module',
      'server/entries/pages/about/_page.server.js': 'application/javascript+module',
      'server/chunks/run.js': 'application/javascript+module'
    });
    expect(version.metadata).toEqual({
      main_module: 'index.js',
      compatibility_date: '2026-11-23',
      compatibility_flags: ['nodejs_compat'],
      bindings: [{ type: 'assets', name: 'ASSETS' }],
      assets: { jwt: expect.stringMatching(/^eyJ/), config: { _headers: HEADERS } },
      keep_bindings: ['secret_text', 'secret_key']
    });
    expect(Object.keys(version.assets ?? {}).sort()).toEqual(Object.keys(session.manifest).sort());
    for (const left of ['drafts/plan.html', 'drafts/keep.html', 'report-1.pdf'])
      expect(JSON.stringify(cf.requests.map((r) => [r.path, r.json ?? null]))).not.toContain(left);
    expect([...cf.workerAssets.values()].some((a) => a.bytes.toString().includes('draft'))).toBe(false);
    expect(progress[0]).toEqual([8, 12]);
    expect(progress[progress.length - 1]).toEqual([12, 12]);
    expect(cf.requests.filter((r) => !isUpload(r)).every((r) => r.auth === TOKEN)).toBe(true);
  });

  it('sends no file again when Cloudflare has them all, and the new manifest still drops a file gone from the site', async () => {
    const { cf, adapter } = await withWorker();
    await deploy(adapter).run;
    cf.requests.splice(0);
    const without = build();
    without.assets.files = without.assets.files.filter((f) => f.path !== 'venue/robots.txt');
    const { run, progress } = deploy(adapter, without);
    await run;
    expect(cf.requests.filter(isUpload)).toHaveLength(0);
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    const latest = w.versions[w.versions.length - 1];
    // The session's own token names the assets when nothing was missing; keep_assets would keep the file that went.
    expect(latest.metadata.keep_assets).toBeUndefined();
    expect(Object.keys(latest.assets ?? {})).not.toContain('/venue/robots.txt');
    expect(Object.keys(latest.assets ?? {})).toHaveLength(5);
    expect(progress[0]).toEqual([11, 11]);
    // workers.dev was turned on by the first publish, and is left so.
    expect(cf.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/subdomain'))).toHaveLength(0);
  });

  it('runs with the build’s date and flags, or with nodejs_compat and a fixed date when the build says none', async () => {
    const { cf, adapter } = await withWorker();
    await deploy(
      adapter,
      build({
        wrangler: {
          compatibility_date: '2027-03-01',
          compatibility_flags: ['nodejs_compat', 'streams_enable_constructors', 'bad flag'],
          assets: { binding: 'STATIC', not_found_handling: '404-page', html_handling: 'nope' }
        }
      })
    ).run;
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    // A date ahead of the clock (Cloudflare refuses one) is the fixed one.
    expect(w.versions[w.versions.length - 1].metadata).toMatchObject({
      compatibility_date: DEFAULT_COMPATIBILITY_DATE,
      compatibility_flags: ['nodejs_compat', 'streams_enable_constructors'],
      bindings: [{ type: 'assets', name: 'STATIC' }],
      assets: { config: { not_found_handling: '404-page', _headers: HEADERS } }
    });
    await deploy(adapter, build({ wrangler: null })).run;
    expect(w.versions[w.versions.length - 1].metadata).toMatchObject({
      compatibility_date: DEFAULT_COMPATIBILITY_DATE,
      compatibility_flags: ['nodejs_compat'],
      bindings: [{ type: 'assets', name: 'ASSETS' }]
    });

    const broken = build();
    broken.config.files = [file('wrangler.json', '{ not json')];
    expect(await failure(deploy(adapter, broken).run)).toMatchObject({ code: 'failed', message: expect.stringContaining('wrangler.json') });
  });

  it('refuses a build for another host or a Pages project, a file too large, and two files Cloudflare would keep under one key, before sending anything', async () => {
    const { cf, adapter } = await withWorker();
    const vercel = { ...build(), provider: 'vercel' as const };
    expect(await failure(deploy(adapter, vercel).run)).toMatchObject({ code: 'unsupported-target' });
    expect(await failure(deploy(adapter, build(), { kind: 'pages' }).run)).toMatchObject({ code: 'unsupported-target' });
    expect(await failure(deploy(adapter, build({ assets: [file('venue/film.mp4', 'x', { size: 26 * 1024 * 1024 })] })).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('larger than 25 MB')
    });
    expect(await failure(deploy(adapter, build({ assets: [file('abc', 'abc'), file('x.YWJj', '')] })).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('cannot be told apart')
    });
    expect(cf.requests).toHaveLength(0);
  });

  it('says a Worker that is gone, an account with no workers.dev subdomain, and a token without the Workers permission, uploading nothing', async () => {
    const { cf, adapter } = await withWorker();
    cf.workers.get(ACCOUNT)!.delete('bookshop');
    expect(await failure(deploy(adapter).run)).toMatchObject({
      code: 'not-found',
      message: expect.stringContaining('no Worker named bookshop')
    });

    const { cf: cf2, adapter: a2 } = await withWorker();
    cf2.workerSubdomains.clear();
    expect(await failure(deploy(a2).run)).toMatchObject({ code: 'failed', message: expect.stringContaining('no workers.dev subdomain') });

    const { cf: cf3, adapter: a3 } = await withWorker();
    cf3.workersDenied.add(ACCOUNT);
    expect(await failure(deploy(a3).run)).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Account › Workers Scripts › Edit')
    });
    for (const c of [cf, cf2, cf3])
      expect(c.requests.filter((r) => isUpload(r) || r.path.endsWith('/assets-upload-session') || isScriptPut(r))).toHaveLength(0);
  });

  it('follows the deployments until the new version takes all the traffic, through a busy moment', async () => {
    const { cf, adapter, time } = await withWorker();
    let polls = 0;
    cf.hook = (r) => {
      if (!r.path.endsWith('/deployments')) return undefined;
      polls++;
      if (polls === 1) return refusal(503, 10013, 'Service unavailable');
      const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
      // Not yet: the version before still takes all the traffic.
      if (polls === 2)
        return envelope({
          deployments: [
            { id: 'd-before', created_on: '2026-11-30T11:00:00Z', versions: [{ version_id: w.versions[0].id, percentage: 100 }] }
          ]
        });
      // Still rolling out: the version before keeps part of the traffic.
      if (polls === 3) {
        const [now, was] = [w.versions[w.versions.length - 1].id, w.versions[0].id];
        return envelope({
          deployments: [
            {
              id: 'd-rolling',
              created_on: '2026-11-30T12:00:00Z',
              versions: [
                { version_id: now.replace(/-/g, ''), percentage: 50 },
                { version_id: was, percentage: 50 }
              ]
            }
          ]
        });
      }
      return undefined;
    };
    const outcome = await deploy(adapter).run;
    expect(outcome.url).toBe('https://bookshop.bookshop-team.workers.dev/');
    expect(polls).toBe(4);
    expect(outcome.deployId).toBe(cf.workers.get(ACCOUNT)!.get('bookshop')!.deployments[0].id);
    expect(time.c.slept).toEqual([1500, 1500, 1500]);
  });

  it('cannot tell whether it went live when the new version never takes the traffic, or its answer is lost', async () => {
    const { cf, adapter } = await withWorker();
    cf.hook = (r) => (r.path.endsWith('/deployments') ? envelope({ deployments: [] }) : undefined);
    expect(await failure(deploy(adapter).run)).toMatchObject({
      code: 'outcome-unknown',
      message: expect.stringContaining('took too long')
    });
    expect(cf.requests.filter((r) => r.path.endsWith('/deployments')).length).toBeGreaterThan(DEPLOY_WAIT_MS / 1500 - 2);

    const { cf: cf2, adapter: a2 } = await withWorker();
    cf2.hook = (r) => {
      if (isScriptPut(r)) throw new TypeError('socket hang up');
      return undefined;
    };
    expect(await failure(deploy(a2).run)).toMatchObject({ code: 'outcome-unknown' });
    // Sent once: a version that may be live is never sent again.
    expect(cf2.requests.filter(isScriptPut)).toHaveLength(1);

    const { cf: cf3, adapter: a3 } = await withWorker();
    cf3.hook = (r) => (isScriptPut(r) ? envelope({ id: 'bookshop' }) : undefined);
    expect(await failure(deploy(a3).run)).toMatchObject({ code: 'outcome-unknown' });
  });

  it('fails without a new version when Cloudflare refuses it outright, saying why without the token or the upload tokens', async () => {
    const { cf, adapter } = await withWorker();
    let jwt = '';
    let completion = '';
    cf.hook = (r) => {
      if (r.path.endsWith('/assets-upload-session')) return undefined;
      if (isUpload(r)) jwt = r.auth ?? '';
      if (isScriptPut(r)) {
        completion = (JSON.parse(String(r.form!.get('metadata'))) as { assets: { jwt: string } }).assets.jwt;
        return refusal(400, 10027, `Script too large (token ${TOKEN}, assets ${jwt}, completion ${completion})`);
      }
      return undefined;
    };
    const refused = await failure(deploy(adapter).run);
    expect(refused).toMatchObject({ code: 'failed', message: expect.stringContaining('Script too large') });
    expect(jwt).not.toBe('');
    expect(completion).not.toBe(jwt);
    for (const secret of [TOKEN, jwt, completion]) expect(refused.serialized).not.toContain(secret);
    expect(cf.requests.filter(isScriptPut)).toHaveLength(1);
    expect(cf.workers.get(ACCOUNT)!.get('bookshop')!.versions).toHaveLength(1);
  });
});

describe('what a Worker serves (#2656)', () => {
  const target = { accountId: ACCOUNT, kind: 'worker' as const, siteId: 'bookshop' };

  it('names the deployment taking its traffic, by the ID a publish returns, and a rollback as a deployment of its own', async () => {
    const { cf, adapter } = await withWorker();
    // Made with a placeholder: live, at no address yet.
    const placeholder = await adapter.liveDeployment(TOKEN, target);
    expect(placeholder).toMatchObject({ deployId: expect.any(String), url: null });
    const outcome = await deploy(adapter).run;
    expect(await adapter.liveDeployment(TOKEN, target)).toEqual({
      deployId: outcome.deployId,
      deployedAt: expect.any(String),
      url: outcome.url
    });
    // A rollback at Cloudflare: an earlier version, in a new deployment.
    const worker = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    worker.deployments.unshift({
      id: 'rollback-1',
      created_on: '2099-01-01T00:00:00.000Z',
      source: 'dash',
      strategy: 'percentage',
      versions: [{ version_id: worker.versions[0].id, percentage: 100 }]
    });
    expect(await adapter.liveDeployment(TOKEN, target)).toMatchObject({ deployId: 'rollback-1', deployedAt: '2099-01-01T00:00:00.000Z' });
    expect((await failure(adapter.liveDeployment(TOKEN, { ...target, siteId: 'gone' }))).code).toBe('not-found');
  });

  it('asks before the new version is uploaded whether the Worker is still what it was, and uploads none when it is not', async () => {
    const { cf, adapter } = await withWorker();
    const stop = new HostingError('failed', 'The Worker changed.');
    expect(await failure(deploy(adapter, build(), { beforeLive: () => Promise.reject(stop) }).run)).toMatchObject({
      code: 'failed',
      message: 'The Worker changed.'
    });
    expect(cf.requests.filter(isScriptPut)).toEqual([]);
  });
});

describe('a Worker’s workers.dev address', () => {
  it('is never turned on by a publish that fails or is called off, and is turned on by one that goes live', async () => {
    const { cf, adapter } = await withWorker();
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    cf.hook = (r) => (isScriptPut(r) ? refusal(400, 10027, 'Script too large') : undefined);
    await failure(deploy(adapter).run);
    const ctrl = new AbortController();
    cf.hook = (r) => {
      if (r.path.endsWith('/assets-upload-session')) ctrl.abort();
      return undefined;
    };
    expect(await failure(deploy(adapter, build(), { signal: ctrl.signal }).run)).toMatchObject({ code: 'cancelled' });
    expect(w.route.enabled).toBe(false);
    expect(cf.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/subdomain'))).toHaveLength(0);

    cf.hook = null;
    await deploy(adapter).run;
    expect(w.route).toEqual({ enabled: true, previews_enabled: false });
  });

  it('says the new version is live without its address when Cloudflare will not turn it on', async () => {
    const { cf, adapter } = await withWorker();
    cf.hook = (r) => (r.method === 'POST' && r.path.endsWith('/subdomain') ? refusal(400, 10000, 'Cannot enable workers.dev') : undefined);
    expect(await failure(deploy(adapter).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('The new version is live on Cloudflare, but Cloudflare did not turn on its workers.dev address')
    });
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    expect(w.deployments[0].versions[0].version_id).toBe(w.versions[w.versions.length - 1].id);
  });
});

/** A custom domain on a Worker, as Cloudflare lists one once it is attached. */
function attach(cf: ReturnType<typeof setup>['cf'], hostname: string, o: { service?: string; enabled?: boolean } = {}) {
  const list = cf.workerDomains.get(ACCOUNT) ?? [];
  cf.workerDomains.set(ACCOUNT, list);
  list.push({
    id: `dom-${list.length + 1}`,
    hostname,
    service: o.service ?? 'bookshop',
    environment: 'production',
    zone_id: 'z1',
    zone_name: 'example.com',
    cert_id: 'c1',
    enabled: o.enabled ?? true,
    previews_enabled: false
  });
}

const routePosts = (cf: ReturnType<typeof setup>['cf']) => cf.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/subdomain'));

describe('a Worker served at its own domain (#2647)', () => {
  it('is published to that address, with workers.dev left off as the author left it', async () => {
    const { cf, adapter } = await withWorker();
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    attach(cf, 'www.example.com');
    attach(cf, 'example.com');
    attach(cf, 'shop.example.com', { enabled: false });
    attach(cf, 'other.example.com', { service: 'agency' });
    cf.serving.add('www.example.com').add('example.com').add('shop.example.com').add('other.example.com');
    const outcome = await deploy(adapter).run;
    // The shortest of the Worker's own live domains; one turned off, and another Worker's, are never its address.
    expect(outcome).toEqual({ deployId: w.deployments[0].id, url: 'https://example.com/' });
    expect(w.route.enabled).toBe(false);
    expect(routePosts(cf)).toHaveLength(0);
    expect(cf.probed.sort()).toEqual(['example.com', 'www.example.com']);
    // Nothing of the domain's zone is read while publishing: the token needs no zone permission to publish.
    expect(cf.requests.some((r) => r.path.startsWith('/zones'))).toBe(false);
  });

  it('is published to that address with workers.dev left on when the author has it on', async () => {
    const { cf, adapter } = await withWorker();
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    w.route = { enabled: true, previews_enabled: true };
    attach(cf, 'www.example.com');
    cf.serving.add('www.example.com');
    expect((await deploy(adapter).run).url).toBe('https://www.example.com/');
    expect(w.route).toEqual({ enabled: true, previews_enabled: true });
    expect(routePosts(cf)).toHaveLength(0);
  });

  it('prefers the shortest domain that serves, and never one that does not', async () => {
    const { cf, adapter } = await withWorker();
    attach(cf, 'aa.example.com');
    attach(cf, 'b.example.com');
    attach(cf, 'shop.example.com');
    cf.serving.add('aa.example.com').add('shop.example.com');
    // The shortest, b.example.com, does not answer yet; of those that do, the shortest.
    expect((await deploy(adapter).run).url).toBe('https://aa.example.com/');
    cf.serving.add('b.example.com');
    expect((await deploy(adapter).run).url).toBe('https://b.example.com/');
  });

  it('keeps workers.dev off while the domain’s certificate is issued, and is published to that domain', async () => {
    for (const pending of ['not serving yet', 'no answer in time'] as const) {
      const { cf, adapter } = await withWorker();
      const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
      // Attached just before the first publish: the new Worker's workers.dev route is off.
      attach(cf, 'www.example.com');
      if (pending === 'no answer in time') cf.unanswered.add('www.example.com');
      expect((await deploy(adapter).run).url, pending).toBe('https://www.example.com/');
      expect(w.route.enabled, pending).toBe(false);
      expect(routePosts(cf), pending).toHaveLength(0);
    }
  });

  it('is published to workers.dev while the domain does not serve yet, when the author has workers.dev on as the publish ends', async () => {
    const { cf, adapter } = await withWorker();
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    attach(cf, 'www.example.com');
    w.route = { enabled: true, previews_enabled: false };
    expect((await deploy(adapter).run).url).toBe('https://bookshop.bookshop-team.workers.dev/');

    // Turned off at Cloudflare while the publish uploads: workers.dev is not its address, and stays off.
    cf.hook = (r) => {
      if (r.path.endsWith('/assets-upload-session')) w.route = { enabled: false, previews_enabled: false };
      return undefined;
    };
    expect((await deploy(adapter).run).url).toBe('https://www.example.com/');
    expect(w.route.enabled).toBe(false);
    expect(routePosts(cf)).toHaveLength(0);
  });

  it('leaves workers.dev off when the domains cannot be listed, saying the new version is live', async () => {
    const { cf, adapter } = await withWorker();
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    attach(cf, 'www.example.com');
    cf.serving.add('www.example.com');
    cf.hook = (r) => (r.path.includes('/workers/domains') ? refusal(400, 10000, 'Cannot list domains') : undefined);
    expect(await failure(deploy(adapter).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('The new version is live on Cloudflare')
    });
    expect(w.route.enabled).toBe(false);
    expect(routePosts(cf)).toHaveLength(0);
    expect(w.deployments[0].versions[0].version_id).toBe(w.versions[w.versions.length - 1].id);

    // With workers.dev on, that is its address.
    w.route = { enabled: true, previews_enabled: false };
    expect((await deploy(adapter).run).url).toBe('https://bookshop.bookshop-team.workers.dev/');
  });

  it('counts a domain whose row Cloudflare sends without a readable ID as the Worker’s own', async () => {
    const { cf, adapter } = await withWorker();
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    attach(cf, 'www.example.com');
    cf.workerDomains.get(ACCOUNT)![0].id = 'not an id!';
    expect((await deploy(adapter).run).url).toBe('https://www.example.com/');
    expect(w.route.enabled).toBe(false);
  });

  it('still goes live at the domain when the token cannot read zones', async () => {
    const { cf, adapter } = await withWorker();
    cf.zones.push({ id: 'z1', name: 'example.com', account: ACCOUNT, status: 'active', records: [] });
    cf.zonesDenied.add(ACCOUNT);
    attach(cf, 'www.example.com');
    cf.serving.add('www.example.com');
    expect((await deploy(adapter).run).url).toBe('https://www.example.com/');
  });
});

describe('the deployment a Worker serves wholly (#2651)', () => {
  it('is its latest deployment while one version takes all its traffic and it is served where a publish leaves it', async () => {
    const { cf, adapter } = await withWorker();
    const target = { accountId: ACCOUNT, kind: 'worker' as const, siteId: 'bookshop' };
    // Made with a placeholder, at no address of its own: not as a publish leaves it.
    expect(await adapter.liveDeployment(TOKEN, target)).toMatchObject({ whole: false });
    const { deployId } = await deploy(adapter).run;
    const whole = async () => {
      const live = await adapter.liveDeployment(TOKEN, target);
      expect(live?.deployId).toBe(deployId);
      return live?.whole !== false;
    };
    expect(await whole()).toBe(true);
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    // Its address turned off at Cloudflare since: a publish turns it on again, so the Worker is not as published.
    w.route.enabled = false;
    expect(await whole()).toBe(false);
    // Served at a domain of its own, workers.dev off is as a publish leaves it; a domain turned off is none.
    attach(cf, 'www.example.com', { enabled: false });
    expect(await whole()).toBe(false);
    attach(cf, 'shop.example.com');
    expect(await whole()).toBe(true);
    cf.workerDomains.set(ACCOUNT, []);
    w.route.enabled = true;
    // Traffic split with another version: no one deployment is what visitors get.
    w.deployments[0].versions = [
      { version_id: w.deployments[0].versions[0].version_id, percentage: 90 },
      { version_id: '9d0e1f2a-3b4c-4d5e-8f60-718293a4b5c6', percentage: 10 }
    ];
    expect(await whole()).toBe(false);
  });
});

describe('a Worker’s preview setting', () => {
  it('is kept as the author has it when workers.dev is turned on, even when changed during the publish', async () => {
    const { cf, adapter } = await withWorker();
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    w.route = { enabled: false, previews_enabled: true };
    cf.hook = (r) => {
      // Turned off at Cloudflare while the publish uploads.
      if (r.path.endsWith('/assets-upload-session')) w.route = { enabled: false, previews_enabled: false };
      return undefined;
    };
    await deploy(adapter).run;
    expect(w.route).toEqual({ enabled: true, previews_enabled: false });

    const { cf: cf2, adapter: a2 } = await withWorker();
    const w2 = cf2.workers.get(ACCOUNT)!.get('bookshop')!;
    w2.route = { enabled: false, previews_enabled: true };
    await deploy(a2).run;
    expect(w2.route).toEqual({ enabled: true, previews_enabled: true });
  });
});

describe('server code Workers cannot run', () => {
  it('fails the publish before anything is sent, naming the endpoint that uses it and the module', async () => {
    const { cf, adapter } = await withWorker();
    const chunk = "import { spawn } from 'node:child_process';\nexport const run = () => spawn('ls');\n";
    const refused = await failure(deploy(adapter, build({ chunk })).run);
    expect(refused.code).toBe('failed');
    expect(refused.message).toBe(
      'The endpoint /api/run cannot run on Cloudflare Workers, which do not provide node:child_process (imported in server/chunks/run.js). Change the code not to use node:child_process, or publish the site to a host that runs Node.js.'
    );
    expect(cf.requests).toHaveLength(0);
  });

  it('names the endpoint when Cloudflare cannot find a module the Worker imports', async () => {
    const { cf, adapter } = await withWorker();
    cf.missingModules.add('sharp');
    const refused = await failure(deploy(adapter, build({ chunk: "import sharp from 'sharp';\nexport const run = () => sharp;\n" })).run);
    expect(refused).toMatchObject({
      code: 'failed',
      message:
        'The endpoint /api/run cannot run on Cloudflare Workers, which do not provide sharp (imported in server/chunks/run.js). Change the code not to use sharp, or publish the site to a host that runs Node.js.'
    });
    // Refused before it was deployed, and sent once: the Worker still runs what it ran.
    expect(cf.requests.filter(isScriptPut)).toHaveLength(1);
    expect(cf.workers.get(ACCOUNT)!.get('bookshop')!.versions).toHaveLength(1);

    // Cloudflare names the importer from the top, as wrangler's uploads see it.
    cf.hook = (r) =>
      isScriptPut(r) ? refusal(400, 10021, 'Uncaught Error: No such module "sharp".\n  imported from "./server/chunks/run.js"') : undefined;
    expect(
      await failure(deploy(adapter, build({ chunk: "import sharp from 'sharp';\nexport const run = () => sharp;\n" })).run)
    ).toMatchObject({ message: expect.stringContaining('The endpoint /api/run cannot run') });

    // Anything else Cloudflare says of starting the code is not repeated: it can hold what the code read from a secret.
    cf.hook = (r) => (isScriptPut(r) ? refusal(400, 10021, `Uncaught Error: bad key ${SECRET} at startup`) : undefined);
    const startup = await failure(deploy(adapter).run);
    expect(startup).toMatchObject({ code: 'failed', message: expect.stringContaining('could not start the site’s server code') });
    expect(startup.serialized).not.toContain(SECRET);
  });

  it('leaves a library that imports a stub as it loads to Cloudflare: the site may never call it', async () => {
    const { cf, adapter } = await withWorker();
    const artifact = build({ chunk: "import { spawn } from 'node:child_process';\nexport const run = () => typeof spawn;\n" });
    // The chunk is a mail library's sendmail transport, as its source map says.
    artifact.server.files = [
      ...artifact.server.files,
      file(
        'server/chunks/run.js.map',
        JSON.stringify({ version: 3, sources: ['../../../../node_modules/nodemailer/lib/sendmail-transport/index.js'] })
      )
    ];
    await deploy(adapter, artifact).run;
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    expect(w.versions).toHaveLength(2);
    // Read to tell them apart, never uploaded.
    expect(Object.keys(w.versions[1].modules)).not.toContain('server/chunks/run.js.map');
    expect(ownImport(JSON.stringify({ sources: ['../../src/lib/server/run.ts'] }), 'node:vm')).toBe(true);
    expect(ownImport(null, 'node:vm')).toBe(true);
    // A chunk mixing the site's code and a library's: the site's when its own source names the module.
    const mixed = (own: string) =>
      JSON.stringify({
        sources: ['../../src/routes/api/run/+server.ts', '../../node_modules/x/index.js'],
        sourcesContent: [own, "import 'node:child_process';"]
      });
    expect(ownImport(mixed("import { spawn } from 'child_process';\nexport const GET = () => spawn('ls');"), 'node:child_process')).toBe(
      true
    );
    expect(ownImport(mixed('export const GET = () => new Response("ok");'), 'node:child_process')).toBe(false);
    expect(
      ownImport(
        mixed("import type { ChildProcess } from 'node:child_process';\nexport const GET = () => new Response('ok');"),
        'node:child_process'
      )
    ).toBe(false);
    expect(ownImport(JSON.stringify({ sources: ['../../src/a.ts', '../../node_modules/x/index.js'] }), 'node:child_process')).toBe(true);

    // The site's own code importing it, with its map saying so, is refused.
    const own = build({ chunk: "import { spawn } from 'node:child_process';\nexport const run = () => spawn('ls');\n" });
    own.server.files = [
      ...own.server.files,
      file('server/chunks/run.js.map', JSON.stringify({ version: 3, sources: ['../../../../src/lib/server/run.ts'] }))
    ];
    expect(await failure(deploy(adapter, own).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('The endpoint /api/run cannot run on Cloudflare Workers, which do not provide node:child_process')
    });
  });

  it('refuses a stub Workers load but cannot run, such as node:sqlite, before anything is sent', async () => {
    const { cf, adapter } = await withWorker();
    const refused = await failure(
      deploy(
        adapter,
        build({ chunk: "import { DatabaseSync } from 'node:sqlite';\nexport const run = () => new DatabaseSync(':memory:');\n" })
      ).run
    );
    expect(refused).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('The endpoint /api/run cannot run on Cloudflare Workers, which do not provide node:sqlite')
    });
    expect(cf.requests).toHaveLength(0);
  });

  it('is traced through re-exports and dynamic imports to every endpoint, page and hook that reaches it', () => {
    const graph = importGraph([
      {
        path: 'server/manifest.js',
        text: "export const n = [() => import('./entries/endpoints/(admin)/api/[id]/_server.js'), () => import(`./entries/pages/_page.server.ts.js`)];"
      },
      { path: 'server/entries/endpoints/(admin)/api/[id]/_server.js', text: "export * from '../../../../../chunks/shared.js';" },
      { path: 'server/entries/pages/_page.server.ts.js', text: "export { load } from '../../chunks/shared.js';" },
      { path: 'server/entries/hooks.server.js', text: "import '../chunks/shared.js';" },
      { path: 'server/chunks/shared.js', text: "import vm from 'vm';\nexport const load = () => vm;" },
      { path: 'server/chunks/broken.js', text: 'export const = ;' }
    ]);
    expect(serverPartOf('server/entries/endpoints/(admin)/api/[id]/_server.js')).toBe('the endpoint /api/[id]');
    expect(serverPartOf('server/chunks/shared.js')).toBeNull();
    expect(unavailableModule(graph)).toBe(
      'The endpoint /api/[id], the page /, and the site’s server hooks cannot run on Cloudflare Workers, which do not provide vm (imported in server/chunks/shared.js). Change the code not to use vm, or publish the site to a host that runs Node.js.'
    );
    // What Workers do run is no problem, nor a stub a library imports as it loads and may never call.
    expect(
      unavailableModule(
        importGraph([
          {
            path: 'a.js',
            text: "import 'node:crypto'; import 'node:async_hooks'; import 'cloudflare:workers'; import 'tty'; import 'node:readline';"
          }
        ])
      )
    ).toBeNull();
    // A route that reaches the module only through a dynamic import, of a fixed name or a template, and a subpath.
    const dynamic = importGraph([
      { path: 'server/entries/endpoints/api/a/_server.js', text: "export const GET = () => import('../../../../chunks/a.js');" },
      { path: 'server/entries/endpoints/api/b/_server.js', text: 'export const GET = () => import(`../../../../chunks/b.js`);' },
      { path: 'server/chunks/a.js', text: "export { Session } from 'node:inspector/promises';" },
      { path: 'server/chunks/b.js', text: "import '../chunks/a.js';" }
    ]);
    expect(unavailableModule(dynamic)).toMatch(
      /^The endpoint \/api\/a and the endpoint \/api\/b cannot run on Cloudflare Workers, which do not provide node:inspector\/promises \(imported in server\/chunks\/a\.js\)/
    );
  });
});

describe('a Worker’s assets ignore file', () => {
  it('leaves out what it names as wrangler reads it, at any depth or from the top, with globs and exceptions', () => {
    const ignored = assetsIgnore(
      '# comment\n_worker.js\n/_routes.json\n*.map\ndrafts/\n!drafts/keep.html\nsecret/**\n!secret/keep.txt\nreport-[0-9].pdf\nv?.txt\nnot-[!a]*.css\n\n'
    );
    expect(
      [
        '_worker.js',
        'nested/_worker.js',
        '_routes.json',
        'a/b.js.map',
        'drafts/x.html',
        'blog/drafts/y.html',
        'secret/a/b.txt',
        'report-1.pdf',
        'x/report-7.pdf',
        'v1.txt',
        'not-b.css'
      ].filter((p) => !ignored(p))
    ).toEqual([]);
    // A file a rule takes back in stays out when its folder is left out, as git has it.
    expect(ignored('drafts/keep.html')).toBe(true);
    expect(
      ['nested/_routes.json', 'drafts', 'index.html', 'secret/keep.txt', 'report-x.pdf', 'v10.txt', 'not-a.css'].filter(ignored)
    ).toEqual([]);

    // A class never matches the slash between folders, negated with ! or ^, so an exception takes back no file below.
    const classes = assetsIgnore('*.json\n!report[!a]*.json\n!log[^a]*.json\nx[/]y.txt\n');
    expect(classes('report/private.json')).toBe(true);
    expect(classes('log/private.json')).toBe(true);
    expect(classes('reportb.json')).toBe(false);
    expect(classes('x/y.txt')).toBe(false);
    // A leading hyphen in a negated class is the hyphen itself, never a range with the slash.
    const hyphen = assetsIgnore('*.json\n!report[!-a].json\n');
    expect(hyphen('report-.json')).toBe(true);
    expect(hyphen('reportb.json')).toBe(false);
    expect(hyphen('report/.json')).toBe(true);
    // A range out of order matches nothing, as `git check-ignore` reads it, and never stops the publish.
    const odd = assetsIgnore('report-[9-0].pdf\n');
    expect(odd('report-5.pdf')).toBe(false);
    expect(odd('report-[9-0].pdf')).toBe(false);
    expect(() => assetsIgnore('foo[z-a]\\[z-a].txt\n')('foo.txt')).not.toThrow();
    // A range out of order holds nothing, as git's wildmatch reads it, and the rest of the rule still matches.
    const empty = assetsIgnore('private[!-z-a].json\nprivate[!z-a]*.json\n');
    // As `git check-ignore` answers for these three names.
    expect(['private+.json', 'private-.json', 'privatebackup.json'].filter(empty)).toEqual([
      'private+.json',
      'private-.json',
      'privatebackup.json'
    ]);
    expect(assetsIgnore('private[!-z-a].json\n')('private-.json')).toBe(false);
  });
});

describe('a Worker’s secrets', () => {
  it('are listed by name only, those asked about, and set one at a time, kept across a new version', async () => {
    const { cf, adapter } = await withWorker();
    const target = { accountId: ACCOUNT, kind: 'worker' as const, siteId: 'bookshop' };
    expect(await adapter.listEnv!(TOKEN, target, ['API_KEY', 'MAIL_TOKEN'])).toEqual([]);
    await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET);
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    w.secrets.set('UNRELATED', 'set at Cloudflare');
    expect(await adapter.listEnv!(TOKEN, target, ['API_KEY', 'MAIL_TOKEN'])).toEqual(['API_KEY']);
    const put = cf.requests.find((r) => r.method === 'PUT' && r.path.endsWith('/secrets'))!;
    expect(put.json).toEqual({ name: 'API_KEY', text: SECRET, type: 'secret_text' });
    expect(put.auth).toBe(TOKEN);

    // A new version keeps them: the endpoint still reads its secret after the publish.
    await deploy(adapter).run;
    expect(w.versions[w.versions.length - 1].secrets).toMatchObject({ API_KEY: SECRET });
    expect(await adapter.listEnv!(TOKEN, target, ['API_KEY'])).toEqual(['API_KEY']);
    // The value went only into the request that set it.
    expect(cf.requests.filter((r) => r !== put).some((r) => JSON.stringify({ p: r.path, j: r.json ?? null }).includes(SECRET))).toBe(false);
  });

  it('name the deployment setting one made as the project’s own only when the Worker served its own just before and nothing else was deployed since (#2868)', async () => {
    const { cf, adapter, time } = await withWorker();
    const target = { accountId: ACCOUNT, kind: 'worker' as const, siteId: 'bookshop' };
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    const outcome = await deploy(adapter).run;
    const live = async () => (await adapter.liveDeployment(TOKEN, target))!.deployId;

    // Cloudflare deploys the live version again for the secret: that deployment is named, by the ID the live one has.
    const said = await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET, undefined, [outcome.deployId]);
    const first = await live();
    expect(first).not.toBe(outcome.deployId);
    expect(said).toEqual({ redeployed: first });
    // And again from that one.
    const again = await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET, undefined, [outcome.deployId, first]);
    expect(again).toEqual({ redeployed: await live() });

    // Nothing the project counts as its own: the deployments are not read, and none is named.
    cf.requests.splice(0);
    expect(await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET)).toBeUndefined();
    expect(cf.requests.map((r) => r.method)).toEqual(['PUT']);

    // The Worker served something else just before (a deploy at Cloudflare): the secret's deployment is not named.
    const mine = await live();
    deployElsewhereAt(time, w, 'dash-1', w.versions[w.versions.length - 1].id);
    expect(await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET, undefined, [mine])).toBeUndefined();

    // A deploy at Cloudflare (a new version) between the secret and the read after it: none is named, the secret's nor
    // the deploy, though the deploy's version was never deployed before.
    const before = await live();
    let put = false;
    cf.hook = (req) => {
      if (req.method === 'PUT' && req.path.endsWith('/secrets')) put = true;
      else if (put && req.method === 'GET' && req.path.endsWith('/deployments')) {
        put = false;
        deployElsewhereAt(time, w, 'wrangler-1', 'a1b2c3d4-0000-4000-8000-00000000abcd');
      }
      return undefined;
    };
    expect(await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET, undefined, [before])).toBeUndefined();
    expect(put).toBe(false);
    cf.hook = null;
    expect(await live()).toBe('wrangler-1');

    // The secret's deployment listed at the same moment as the one before it: which came first can't be told.
    deployElsewhereAt(time, w, 'dash-1b', w.versions[w.versions.length - 1].id);
    const tied = await live();
    cf.hook = (req) => {
      if (req.method === 'PUT' && req.path.endsWith('/secrets')) put = true;
      else if (put && req.method === 'GET' && req.path.endsWith('/deployments')) {
        put = false;
        (w.deployments[0] as { created_on: string }).created_on = (w.deployments[1] as { created_on: string }).created_on;
      }
      return undefined;
    };
    expect(await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET, undefined, [tied])).toBeUndefined();
    cf.hook = null;

    // A deployment after the secret's that runs an earlier version (a rollback the read after it sees alone): not named.
    // (Cloudflare sets no secret while a rollback is live: the latest version is deployed again first.)
    deployElsewhereAt(time, w, 'dash-2', w.versions[w.versions.length - 1].id);
    const now = await live();
    cf.hook = (req) => {
      if (req.method === 'PUT' && req.path.endsWith('/secrets')) put = true;
      else if (put && req.method === 'GET' && req.path.endsWith('/deployments')) {
        put = false;
        w.deployments.shift();
        deployElsewhereAt(time, w, 'rollback-2', w.versions[0].id);
      }
      return undefined;
    };
    expect(await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET, undefined, [now])).toBeUndefined();
    cf.hook = null;

    // The deployments cannot be read after the secret: it is still set, and none is named.
    deployElsewhereAt(time, w, 'dash-3', w.versions[w.versions.length - 1].id);
    const last = await live();
    cf.hook = (req) => {
      if (req.method === 'PUT' && req.path.endsWith('/secrets')) put = true;
      else if (put && req.method === 'GET' && req.path.endsWith('/deployments')) return refusal(500, 10000, 'Internal error');
      return undefined;
    };
    expect(await adapter.setEnv!(TOKEN, target, 'API_KEY', 'kept-anyway', undefined, [last])).toBeUndefined();
    cf.hook = null;
    expect(w.secrets.get('API_KEY')).toBe('kept-anyway');
  });

  it('say why one could not be set without its value, whatever Cloudflare echoes', async () => {
    const { cf, adapter } = await withWorker();
    const target = { accountId: ACCOUNT, kind: 'worker' as const, siteId: 'bookshop' };
    const short = 'pw1';
    cf.hook = (r) =>
      r.path.endsWith('/secrets') && r.method === 'PUT' ? refusal(400, 10056, `Invalid secret value "${short}" for ${SECRET}`) : undefined;
    for (const value of [short, SECRET]) {
      const refused = await failure(adapter.setEnv!(TOKEN, target, 'API_KEY', value));
      expect(refused).toMatchObject({ code: 'failed', message: 'Cloudflare refused to set API_KEY on the Worker.' });
      expect(refused.serialized).not.toContain(value);
    }

    // A latest version uploaded elsewhere and never deployed: Cloudflare will not put the secret on it. Said as the
    // remedy the Publish dialog shows as it is (#2526), each code once; the same refusal while listing is no write to remedy.
    for (const code of [10214, 10215]) {
      cf.hook = (r) =>
        r.path.endsWith('/secrets')
          ? refusal(
              400,
              code,
              "You attempted to deploy the latest version with modified settings, but the latest version isn't currently deployed."
            )
          : undefined;
      expect(await failure(adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET))).toMatchObject({
        code: 'failed',
        remedy: true,
        message: expect.stringContaining('API_KEY: the Worker’s latest version was uploaded but never deployed')
      });
      expect(await failure(adapter.listEnv!(TOKEN, target, ['API_KEY']))).toMatchObject({ remedy: false });
    }

    cf.hook = (r) => {
      if (r.path.endsWith('/secrets') && r.method === 'PUT') throw new TypeError('socket hang up');
      return undefined;
    };
    expect(await failure(adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET))).toMatchObject({ code: 'outcome-unknown' });
    // A timeout, or a refusal from something between with none of Cloudflare's codes, may have come after it was set.
    cf.hook = (r) => (r.path.endsWith('/secrets') && r.method === 'PUT' ? refusal(408, 10000, 'Request timeout') : undefined);
    expect(await failure(adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET))).toMatchObject({ code: 'outcome-unknown' });
    // A token refused outright is said so, with or without Cloudflare's codes.
    cf.hook = (r) => (r.path.endsWith('/secrets') && r.method === 'PUT' ? new Response('', { status: 401 }) : undefined);
    expect(await failure(adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET))).toMatchObject({ code: 'auth-rejected' });
    for (const status of [400, 403, 429]) {
      cf.hook = (r) => (r.path.endsWith('/secrets') && r.method === 'PUT' ? new Response('Refused', { status }) : undefined);
      expect(await failure(adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET)), String(status)).toMatchObject({ code: 'outcome-unknown' });
    }
    expect(cf.requests.filter((r) => r.path.endsWith('/secrets') && r.method === 'PUT')).toHaveLength(10);

    cf.hook = null;
    cf.workers.get(ACCOUNT)!.delete('bookshop');
    expect(await failure(adapter.listEnv!(TOKEN, target, ['API_KEY']))).toMatchObject({
      code: 'not-found',
      message: expect.stringContaining('no Worker named bookshop')
    });
    cf.workersDenied.add(ACCOUNT);
    expect(await failure(adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Account › Workers Scripts › Edit')
    });
  });

  it('are removed one at a time, the live version deployed again without it, and one already gone is removed already (#3202)', async () => {
    const { cf, adapter } = await withWorker();
    const target = { accountId: ACCOUNT, kind: 'worker' as const, siteId: 'bookshop' };
    await deploy(adapter).run;
    await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET);
    await adapter.setEnv!(TOKEN, target, 'MAIL_TOKEN', 'mail_0123456789abcdef');
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    const versions = w.versions.length;
    cf.requests.splice(0);
    expect(await adapter.removeEnv!(TOKEN, target, 'API_KEY')).toBeUndefined();
    expect(cf.requests.map((r) => `${r.method} ${r.path.replace(/^.*\/scripts\/bookshop/, '')}`)).toEqual(['DELETE /secrets/API_KEY']);
    expect(w.secrets.has('API_KEY')).toBe(false);
    expect(w.versions).toHaveLength(versions + 1);
    expect(w.versions[w.versions.length - 1].secrets).toEqual({ MAIL_TOKEN: 'mail_0123456789abcdef' });
    expect(await adapter.listEnv!(TOKEN, target, ['API_KEY', 'MAIL_TOKEN'])).toEqual(['MAIL_TOKEN']);

    // Gone already: the Worker's own list says so, and nothing is deployed for it.
    cf.requests.splice(0);
    expect(await adapter.removeEnv!(TOKEN, target, 'API_KEY')).toBeUndefined();
    expect(cf.requests.map((r) => `${r.method} ${r.path.replace(/^.*\/scripts\/bookshop/, '')}`)).toEqual([
      'DELETE /secrets/API_KEY',
      'GET /secrets'
    ]);
    expect(w.versions).toHaveLength(versions + 1);
    // A 404 while the list still has it is no removal.
    cf.hook = (r) => (r.method === 'DELETE' ? refusal(404, 10056, 'Secret not found.') : undefined);
    expect(await failure(adapter.removeEnv!(TOKEN, target, 'MAIL_TOKEN'))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('did not remove MAIL_TOKEN')
    });
    // Nor is a list that does not name its entries.
    cf.hook = (r) =>
      r.method === 'DELETE'
        ? refusal(404, 10056, 'Secret not found.')
        : r.method === 'GET' && r.path.endsWith('/secrets')
          ? envelope([{}])
          : undefined;
    expect(await failure(adapter.removeEnv!(TOKEN, target, 'MAIL_TOKEN'))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('could not be read')
    });
    cf.hook = null;
    expect(w.secrets.has('MAIL_TOKEN')).toBe(true);

    // The Worker itself gone is not a secret removed.
    cf.workers.get(ACCOUNT)!.delete('bookshop');
    cf.requests.splice(0);
    expect(await failure(adapter.removeEnv!(TOKEN, target, 'MAIL_TOKEN'))).toMatchObject({
      code: 'not-found',
      message: expect.stringContaining('no Worker named bookshop')
    });
    // Told by Cloudflare's own code: its secrets are not listed to find out.
    expect(cf.requests.map((r) => r.method)).toEqual(['DELETE']);
    expect(await failure(adapter.removeEnv!(TOKEN, { ...target, kind: 'pages' }, 'MAIL_TOKEN'))).toMatchObject({
      code: 'unsupported-target'
    });
  });

  it('name the deployment removing one made as the project’s own just as setting one does (#2868, #3202)', async () => {
    const { cf, adapter, time } = await withWorker();
    const target = { accountId: ACCOUNT, kind: 'worker' as const, siteId: 'bookshop' };
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    const outcome = await deploy(adapter).run;
    const live = async () => (await adapter.liveDeployment(TOKEN, target))!.deployId;
    const set = await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET, undefined, [outcome.deployId]);
    const first = await live();
    expect(set).toEqual({ redeployed: first });
    const said = await adapter.removeEnv!(TOKEN, target, 'API_KEY', undefined, [outcome.deployId, first]);
    expect(said).toEqual({ redeployed: await live() });
    // One already gone deploys nothing, and names nothing.
    expect(await adapter.removeEnv!(TOKEN, target, 'API_KEY', undefined, [await live()])).toBeUndefined();
    // The Worker served something else just before: the removal's deployment is not named.
    await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET);
    const mine = await live();
    deployElsewhereAt(time, w, 'dash-1', w.versions[w.versions.length - 1].id);
    expect(await adapter.removeEnv!(TOKEN, target, 'API_KEY', undefined, [mine])).toBeUndefined();
    void cf;
  });

  it('say a removal Cloudflare may have made as unknown, and a refusal in the app’s own words (#3202)', async () => {
    const { cf, adapter } = await withWorker();
    const target = { accountId: ACCOUNT, kind: 'worker' as const, siteId: 'bookshop' };
    await deploy(adapter).run;
    await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET);
    cf.hook = (r) => {
      if (r.method === 'DELETE') throw new TypeError('socket hang up');
      return undefined;
    };
    expect(await failure(adapter.removeEnv!(TOKEN, target, 'API_KEY'))).toMatchObject({
      code: 'outcome-unknown',
      message: expect.stringContaining('may or may not still have it')
    });
    for (const status of [500, 502]) {
      cf.hook = (r) => (r.method === 'DELETE' ? new Response('Refused', { status }) : undefined);
      expect(await failure(adapter.removeEnv!(TOKEN, target, 'API_KEY')), String(status)).toMatchObject({ code: 'outcome-unknown' });
    }
    cf.hook = (r) => (r.method === 'DELETE' ? refusal(400, 10215, 'Secret edit failed.') : undefined);
    expect(await failure(adapter.removeEnv!(TOKEN, target, 'API_KEY'))).toMatchObject({
      code: 'failed',
      remedy: true,
      message: expect.stringContaining('could not remove API_KEY: the Worker’s latest version was uploaded but never deployed')
    });
    cf.hook = (r) => (r.method === 'DELETE' ? new Response('', { status: 401 }) : undefined);
    expect(await failure(adapter.removeEnv!(TOKEN, target, 'API_KEY'))).toMatchObject({ code: 'auth-rejected' });
    // Sent once each time: never again on its own.
    expect(cf.requests.filter((r) => r.method === 'DELETE')).toHaveLength(5);
    cf.hook = null;
    const stop = new AbortController();
    stop.abort();
    expect(await failure(adapter.removeEnv!(TOKEN, target, 'API_KEY', stop.signal))).toMatchObject({ code: 'outcome-unknown' });
    expect(cf.workers.get(ACCOUNT)!.get('bookshop')!.secrets.has('API_KEY')).toBe(true);
  });

  it('are never left on a version that did not go live: a failed publish leaves the live version and its secrets as they were', async () => {
    const { cf, adapter } = await withWorker();
    const target = { accountId: ACCOUNT, kind: 'worker' as const, siteId: 'bookshop' };
    await deploy(adapter).run;
    await adapter.setEnv!(TOKEN, target, 'API_KEY', SECRET);
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    const live = w.deployments[0].versions[0].version_id;
    cf.missingModules.add('node:sqlite');
    await failure(deploy(adapter, build({ chunk: "import 'node:sqlite';\nexport const run = () => 1;\n" })).run);
    // Nothing was uploaded and left undeployed, so the next secret lands on the live version.
    expect(w.deployments[0].versions[0].version_id).toBe(live);
    await adapter.setEnv!(TOKEN, target, 'MAIL_TOKEN', 'mail_0123456789abcdef');
    expect(w.versions[w.versions.length - 1].modules['server/chunks/run.js'].text).not.toContain('sqlite');
    expect(w.versions[w.versions.length - 1].secrets).toMatchObject({ API_KEY: SECRET, MAIL_TOKEN: 'mail_0123456789abcdef' });
  });
});

describe('calling off a full site’s publish', () => {
  it('before the new version is sent, is cancelled and makes none', async () => {
    for (const stopAt of ['subdomain', 'session', 'upload', 'read'] as const) {
      const { cf, adapter } = await withWorker();
      const ctrl = new AbortController();
      const artifact = build();
      if (stopAt === 'read') {
        // Called off while a module is read: it settles once the read is done, and sends nothing after.
        artifact.server.files = artifact.server.files.map((f) =>
          f.path === 'server/chunks/run.js'
            ? file(f.path, 'export const run = () => 1;\n', {
                read: async () => {
                  ctrl.abort();
                  return Buffer.from('export const run = () => 1;\n');
                }
              })
            : f
        );
      }
      cf.hook = (r) => {
        if (
          (stopAt === 'subdomain' && r.path.endsWith('/workers/subdomain')) ||
          (stopAt === 'session' && r.path.endsWith('/assets-upload-session')) ||
          (stopAt === 'upload' && isUpload(r))
        )
          ctrl.abort();
        return undefined;
      };
      const refused = await failure(deploy(adapter, artifact, { signal: ctrl.signal }).run);
      expect(refused, stopAt).toMatchObject({ code: 'cancelled', message: HOSTING_CANCELLED });
      expect(cf.requests.filter(isScriptPut), stopAt).toHaveLength(0);
      expect(cf.workers.get(ACCOUNT)!.get('bookshop')!.versions, stopAt).toHaveLength(1);
    }
  });

  it('as the last module is read, is cancelled even when that module could not run on Workers', async () => {
    const { cf, adapter } = await withWorker();
    const ctrl = new AbortController();
    const artifact = build();
    const code = "import 'node:child_process';\nexport const run = () => 1;\n";
    // The chunk is the last file read: it is read as it is called off, and it imports what Workers cannot run.
    artifact.server.files = [
      ...artifact.server.files.filter((f) => f.path !== 'server/chunks/run.js'),
      file('server/chunks/run.js', code, {
        read: async () => {
          ctrl.abort();
          return Buffer.from(code);
        }
      })
    ];
    expect(await failure(deploy(adapter, artifact, { signal: ctrl.signal }).run)).toMatchObject({
      code: 'cancelled',
      message: HOSTING_CANCELLED
    });
    expect(cf.requests).toHaveLength(0);
  });

  it('once the new version is sent, cannot say whether it went live; one Cloudflare confirmed is kept', async () => {
    for (const stopAt of ['put', 'poll'] as const) {
      const { cf, adapter } = await withWorker();
      const ctrl = new AbortController();
      cf.hook = (r) => {
        if (stopAt === 'put' && isScriptPut(r)) ctrl.abort();
        if (stopAt === 'poll' && r.path.endsWith('/deployments')) {
          ctrl.abort();
          return refusal(503, 10013, 'Service unavailable');
        }
        return undefined;
      };
      expect(await failure(deploy(adapter, build(), { signal: ctrl.signal }).run), stopAt).toMatchObject({ code: 'outcome-unknown' });
    }

    // Called off just after Cloudflare answers that the new version takes the traffic: it is live, said so, and its
    // workers.dev address still turned on.
    const { cf, adapter } = await withWorker();
    const ctrl = new AbortController();
    cf.hook = (r) => {
      if (r.path.endsWith('/deployments')) setTimeout(() => ctrl.abort(), 0);
      return undefined;
    };
    expect(await deploy(adapter, build(), { signal: ctrl.signal }).run).toMatchObject({
      url: 'https://bookshop.bookshop-team.workers.dev/'
    });
    expect(cf.workers.get(ACCOUNT)!.get('bookshop')!.route.enabled).toBe(true);
  });
});

/** deployBuilt's options for adapter-cloudflare's folders written into a new project, its wrangler.json beside the modules. */
async function builtOnDisk(adapter: ReturnType<typeof setup>['adapter']): Promise<Parameters<typeof deployBuilt>[0]> {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'so-cloudflare-worker-')));
  dirs.push(project);
  const root = join(project, '.svelte-kit/cloudflare');
  const kit = '.svelte-kit/cloudflare';
  const built = build({
    wrangler: {
      compatibility_date: '2026-11-23',
      compatibility_flags: ['nodejs_als'],
      assets: { binding: 'STATIC', directory: '../client' }
    }
  });
  mkdirSync(join(project, '.wrangler/deploy'), { recursive: true });
  writeFileSync(
    join(project, '.wrangler/deploy/config.json'),
    JSON.stringify({ configPath: '../../.svelte-kit/cloudflare/worker/wrangler.json' })
  );
  for (const [dir, files] of [
    ['client', built.assets.files],
    ['worker', [...built.server.files, ...built.config.files]]
  ] as const)
    for (const f of files) {
      const at = join(root, dir, f.path);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, await f.read());
    }
  return {
    root: project,
    server: {
      within: project,
      kind: 'worker',
      build: {
        provider: 'cloudflare',
        root: project,
        assets: { dir: `${kit}/client`, files: built.assets.files.map((f) => f.path) },
        server: { dir: `${kit}/worker`, entries: ['index.js'], files: built.server.files.map((f) => f.path) },
        // As #2524 hands it over: the config part is the project's own folder, with wrangler's deploy pointer beside it.
        config: { dir: '', files: ['.svelte-kit/cloudflare/worker/wrangler.json', '.wrangler/deploy/config.json'] }
      }
    },
    adapter,
    token: TOKEN,
    accountId: ACCOUNT,
    siteId: 'bookshop',
    secrets: [],
    signal: new AbortController().signal,
    stage: () => undefined
  };
}

describe('a full site built on disk', () => {
  it('goes from adapter-cloudflare’s folders to the Worker through deployBuilt, its wrangler.json beside the modules', async () => {
    const { cf, adapter } = await withWorker();
    const result = await deployBuilt(await builtOnDisk(adapter));
    expect(result).toMatchObject({ ok: true, outcome: { url: 'https://bookshop.bookshop-team.workers.dev/' } });
    const w = cf.workers.get(ACCOUNT)!.get('bookshop')!;
    const version = w.versions[w.versions.length - 1];
    expect(version.metadata).toMatchObject({
      main_module: 'index.js',
      compatibility_date: '2026-11-23',
      compatibility_flags: ['nodejs_compat'],
      bindings: [{ type: 'assets', name: 'STATIC' }]
    });
    expect(Object.keys(version.modules)).not.toContain('wrangler.json');
    expect(Object.keys(version.assets ?? {})).toContain('/venue/index.html');
  });

  it('says a failure after the new version went live as one that may be live, so the publish is not taken as never sent (#2647)', async () => {
    const { cf, adapter } = await withWorker();
    attach(cf, 'www.example.com');
    cf.hook = (r) => (r.path.includes('/workers/domains') ? refusal(400, 10000, 'Cannot list domains') : undefined);
    expect(await deployBuilt(await builtOnDisk(adapter))).toMatchObject({ ok: false, code: 'failed', mayBeLive: true });
    // A definite refusal before anything went live is not.
    cf.hook = (r) => (isScriptPut(r) ? refusal(400, 10027, 'Script too large') : undefined);
    const refused = await deployBuilt(await builtOnDisk(adapter));
    expect(refused).toMatchObject({ ok: false, code: 'failed' });
    expect(refused).not.toHaveProperty('mayBeLive');
  });
});

describe('a Worker’s build read on the task threads (#4286)', () => {
  const FIXTURE = resolve('tests/unit/fixtures/thread-node-worker.ts');
  let pool: ThreadPool | null = null;
  afterEach(() => {
    pool?.stop();
    pool = null;
  });
  /** The app's task threads from source, with each task asked for, by name, and each the threads did not answer. */
  function threads(): { run: ThreadPool['run']; asked: string[]; unanswered: string[] } {
    const asked: string[] = [];
    const unanswered: string[] = [];
    const p = createThreadPool(() => spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'] }), { size: 2 });
    pool = p;
    const run: ThreadPool['run'] = (task, r) => {
      asked.push(task);
      return p.run(task, r).catch((e: unknown) => {
        unanswered.push(`${task}: ${e instanceof ThreadTaskError ? e.code : String(e)}`);
        throw e;
      });
    };
    return { run, asked, unanswered };
  }
  /** build(), its shared chunk importing node:child_process, with a source map naming `source` as all it was made from. */
  const mapped = (source: string, padding = 0) => {
    const artifact = build({ chunk: "import { spawn } from 'node:child_process';\nexport const run = () => spawn('ls');\n" });
    artifact.server.files = [
      ...artifact.server.files,
      file('server/chunks/run.js.map', JSON.stringify({ version: 3, sources: [source], mappings: ';'.repeat(padding) }))
    ];
    return artifact;
  };
  const OWN = 'The endpoint /api/run cannot run on Cloudflare Workers, which do not provide node:child_process';

  it('publishes the same Worker: its assets under the same keys, and its modules read for what they load on a thread', async () => {
    const plain = await withWorker();
    await deploy(plain.adapter).run;
    const { run, asked, unanswered } = threads();
    const { cf, adapter } = await withWorker({ threads: run });
    await deploy(adapter).run;
    const version = (c: typeof cf) => c.workers.get(ACCOUNT)!.get('bookshop')!.versions[1];
    expect([...cf.workerAssets.keys()].sort()).toEqual([...plain.cf.workerAssets.keys()].sort());
    expect(version(cf).modules).toEqual(version(plain.cf).modules);
    // Every JavaScript module of the server code, once; every asset's key as it is listed and as it is sent.
    expect(asked.filter((t) => t === 'module-loads')).toHaveLength(7);
    expect(asked.filter((t) => t === 'cloudflare-asset-key').length).toBeGreaterThanOrEqual(2 * cf.workerAssets.size);
    // Nothing imports what Workers do not run, so no source map is read.
    expect(asked).not.toContain('worker-own-import');
    expect(unanswered).toEqual([]);
  });

  it('tells the site’s own import of a module Workers do not run from a library’s by its source map, read on a thread', async () => {
    const { run, asked, unanswered } = threads();
    const { cf, adapter } = await withWorker({ threads: run });
    await deploy(adapter, mapped('../../../../node_modules/nodemailer/lib/sendmail-transport/index.js')).run;
    expect(cf.workers.get(ACCOUNT)!.get('bookshop')!.versions).toHaveLength(2);
    expect(await failure(deploy(adapter, mapped('../../../../src/lib/server/run.ts')).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining(OWN)
    });
    expect(asked.filter((t) => t === 'worker-own-import')).toHaveLength(2);
    expect(unanswered).toEqual([]);

    // A map larger than a thread reads is read here, alike.
    asked.splice(0);
    await deploy(adapter, mapped('../../../../node_modules/nodemailer/lib/sendmail-transport/index.js', THREAD_MAP_MAX)).run;
    expect(cf.workers.get(ACCOUNT)!.get('bookshop')!.versions).toHaveLength(3);
    expect(await failure(deploy(adapter, mapped('../../../../src/lib/server/run.ts', THREAD_MAP_MAX)).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining(OWN)
    });
    expect(asked).not.toContain('worker-own-import');
  });

  it('reads a map once for every module it is asked of, and names the first the site’s own code imports', () => {
    const map = JSON.stringify({
      sources: ['../../src/a.ts', '../../node_modules/x/index.js'],
      sourcesContent: ["import 'vm';", "import 'node:child_process';"]
    });
    const parse = vi.spyOn(JSON, 'parse');
    expect(firstOwnImport(map, ['node:child_process', 'node:vm', 'vm'])).toBe('node:vm');
    expect(parse).toHaveBeenCalledTimes(1);
    parse.mockRestore();
    expect(firstOwnImport(map, ['node:child_process'])).toBeNull();
    expect(firstOwnImport(null, ['a', 'b'])).toBe('a');
    expect(firstOwnImport('{', ['a', 'b'])).toBe('a');
    expect(firstOwnImport(map, [])).toBeNull();
  });

  it('reads here when the threads fail, and is cancelled while a module is read on one', async () => {
    const failing = await withWorker({ threads: () => Promise.reject(new ThreadTaskError('worker-failed', 'crashed')) });
    await deploy(failing.adapter, mapped('../../../../node_modules/nodemailer/lib/sendmail-transport/index.js')).run;
    expect(await failure(deploy(failing.adapter, mapped('../../../../src/lib/server/run.ts')).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining(OWN)
    });

    for (const at of ['module-loads', 'worker-own-import'])
      for (const reason of ['abort', 'stopped'] as const) {
        const ctrl = new AbortController();
        const { cf, adapter } = await withWorker({
          threads: (task, r) => {
            if (task !== at) return Promise.reject(new ThreadTaskError('queue-full', 'busy'));
            if (reason === 'stopped') return Promise.reject(new ThreadTaskError('stopped', 'stopped'));
            ctrl.abort();
            return Promise.reject(r.signal!.reason);
          }
        });
        const refused = await failure(deploy(adapter, mapped('../../../../src/lib/server/run.ts'), { signal: ctrl.signal }).run);
        // Cancelled as the author asked; the app quitting stops the publish rather than reading the build here.
        expect(refused, `${at} ${reason}`).toMatchObject(
          reason === 'abort' ? { code: 'cancelled', message: HOSTING_CANCELLED } : { code: 'failed' }
        );
        expect(refused.message, `${at} ${reason}`).not.toContain(OWN);
        expect(cf.requests, `${at} ${reason}`).toHaveLength(0);
      }
  });
});
