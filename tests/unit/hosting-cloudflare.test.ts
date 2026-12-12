/**
 * Publishing a static site straight to Cloudflare Pages (#2494; full sites in Workers: hosting-cloudflare-workers.test.ts), against a fake of Cloudflare's API (fake-cloudflare.ts) and no
 * network: the token is checked and the accounts it may publish Pages in are found, across pages of them; projects
 * are listed and made under a name Cloudflare accepts; a website goes up by Direct Upload, sending only the files
 * Cloudflare is missing, one batch at a time, with `_headers` and `_redirects` beside the manifest, and is followed
 * until it is live at the project's address. Refusals, a busy or unreachable Cloudflare, cancellation at each step and
 * a file changed after it was checked each end the way the hosting contract (provider.ts) says, and neither the token
 * nor an upload token is ever in what the author is told.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assetKey,
  BUCKET_FILES,
  contentTypeOf,
  createCloudflareAdapter,
  DEPLOY_WAIT_MS,
  PAGES_PREVIEW_BRANCH,
  type CloudflareOptions
} from '../../src/main/hosting/cloudflare';
import { DeployListError, deployBuilt } from '../../src/main/hosting/publish';
import { HostingError, HostingUnreachable, type DeployFile, type DeployRequest } from '../../src/main/hosting/provider';
import { publicHttpsUrl } from '../../src/main/hosting/binding';
import { HOSTING_CANCELLED, pagesProjectName } from '@shared/hosting';
import { envelope, fakeCloudflare, refusal, type FakeRequest } from './fake-cloudflare';
import { PAGES_ROUTE_GATE_NOTE, WORKER_GATE_NOTE } from '../../src/main/password-gate-worker';
import { pagesFormRouteJs, pagesFormRoutesJson, pagesFormWorkerJs } from '@generator/builtin-forms';
import { createThreadPool, spawnThread, ThreadTaskError, type ThreadPool } from '../../src/main/thread-pool';

const TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';
const OTHER = '023e105f4ecef8ad9ca31a8372d0c353';
const MB = 1024 * 1024;

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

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

/** A Cloudflare with one account and its project `bookshop`, served at an address unlike its name, and the adapter. */
function setup(opts: CloudflareOptions = {}) {
  const time = clock();
  const cf = fakeCloudflare({ token: TOKEN, now: time.now });
  cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
  cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: 'bookshop-4xk.pages.dev' }]);
  const adapter = createCloudflareAdapter({ fetch: cf.fetch, now: time.now, sleep: time.sleep, ...opts });
  return { cf, adapter, time };
}

/** A file of a built website, held in memory as deployManifest lists one. */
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

/** A small website with every kind of file a Builder site has at its root. */
const website = () => [
  file('index.html', '<!doctype html><h1>Bookshop</h1>'),
  file('about/index.html', '<!doctype html><h1>About us</h1>'),
  file('404.html', '<!doctype html><h1>Not found</h1>'),
  file('robots.txt', 'User-agent: *\nAllow: /\n'),
  file('sitemap.xml', '<?xml version="1.0"?><urlset/>'),
  file('llms.txt', '# Bookshop\n'),
  file('_app/immutable/app.4f2a.js', 'console.log(1)'),
  file('_app/immutable/app.4f2a.css', 'body{margin:0}'),
  file('images/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])),
  // The same picture at a second address: kept once, served at both.
  file('images/copy/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])),
  file('_headers', '/_app/immutable/*\n  Cache-Control: public, max-age=31536000, immutable\n'),
  file('_redirects', '/old-page /about/ 301\n')
];

const deploy = (adapter: ReturnType<typeof setup>['adapter'], files: DeployFile[], opts: Partial<DeployRequest> = {}) => {
  const progress: [number, number][] = [];
  const run = adapter.deployFiles(TOKEN, {
    accountId: ACCOUNT,
    siteId: 'bookshop',
    files,
    signal: new AbortController().signal,
    onProgress: (d, t) => progress.push([d, t]),
    ...opts
  });
  return { run, progress };
};

/** What `p` rejects with, as the author would be told it (and as it would be written anywhere). */
async function failure(p: Promise<unknown>): Promise<{ code: string; message: string; serialized: string }> {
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
    serialized: JSON.stringify({ ...h, message: h.message, stack: h.stack, cause: String(h.cause) })
  };
}

const isPoll = (r: FakeRequest) => /\/deployments\/[^/]+$/.test(r.path);
const isCreate = (r: FakeRequest) => r.path.endsWith('/deployments') && r.method === 'POST';

describe('the key Cloudflare keeps a file under', () => {
  it('is wrangler’s: BLAKE3 of the bytes in base64 and the extension, 32 hex characters', () => {
    // BLAKE3's published digests of "" and of "abc": an empty file with no extension, and one whose extension is abc.
    expect(assetKey(Buffer.alloc(0), 'LICENSE')).toBe('af1349b9f5f9a1a6a0404dea36dcc949');
    expect(assetKey(Buffer.alloc(0), 'notes.abc')).toBe('6437b3ac38465133ffb63b75273a8db5');
    // A file's bytes go in as base64, then its extension as written, without its dot.
    const hex = (text: string) => bytesToHex(blake3(new TextEncoder().encode(text))).slice(0, 32);
    expect(assetKey(Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'images/Logo.PNG')).toBe(hex('iVBORw==PNG'));
    expect(assetKey(Buffer.from('hello'), 'a.txt')).toBe(hex('aGVsbG8=txt'));
    // As wrangler's extname takes it, a name that starts with a dot has no extension.
    expect(assetKey(Buffer.alloc(0), '.well-known/.htaccess')).toBe('af1349b9f5f9a1a6a0404dea36dcc949');
    expect(assetKey(Buffer.from('a'), 'x/a.html')).toBe(assetKey(Buffer.from('a'), 'y/b.html'));
  });

  it('serves each file as its type, and an unknown one as bytes', () => {
    expect(contentTypeOf('index.html')).toBe('text/html');
    expect(contentTypeOf('sitemap.xml')).toBe('application/xml');
    expect(contentTypeOf('llms.txt')).toBe('text/plain');
    expect(contentTypeOf('_app/x.JS')).toBe('application/javascript');
    expect(contentTypeOf('_app/immutable/entry/start.mjs')).toBe('application/javascript');
    expect(contentTypeOf('images/logo.svg')).toBe('image/svg+xml');
    expect(contentTypeOf('fonts/a.woff2')).toBe('font/woff2');
    expect(contentTypeOf('captions/en.vtt')).toBe('text/vtt');
    expect(contentTypeOf('docs/brochure.pdf')).toBe('application/pdf');
    expect(contentTypeOf('CNAME')).toBe('application/octet-stream');
    expect(contentTypeOf('odd/name.constructor')).toBe('application/octet-stream');
  });
});

describe('connecting a Cloudflare API token', () => {
  it('finds the one account a token reaches, checking it may publish there, with the token only as a bearer', async () => {
    const { cf, adapter } = setup();
    expect(await adapter.verifyToken(TOKEN)).toEqual({ accounts: [{ id: ACCOUNT, name: 'Bookshop Ltd' }] });
    expect(cf.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /accounts?page=1&per_page=50',
      `GET /accounts/${ACCOUNT}/pages/projects?page=1&per_page=1`,
      `GET /accounts/${ACCOUNT}/pages/projects/bookshop/upload-token`
    ]);
    expect(cf.requests.every((r) => r.auth === TOKEN && !r.path.includes(TOKEN))).toBe(true);
  });

  it('offers every account of a token that spans several, across pages, and only those it may publish Pages or Workers in', async () => {
    const { cf, adapter } = setup();
    cf.pageCap = 2;
    const [readOnly, denied, empty] = ['b', 'c', 'd'].map((c) => c.repeat(32));
    cf.accounts.push(
      { id: OTHER, name: 'Agency' },
      { id: readOnly, name: 'Read-only client' },
      { id: denied, name: 'No Pages' },
      { id: empty, name: '' }
    );
    cf.projects.set(OTHER, [{ name: 'agency', subdomain: 'agency.pages.dev' }]);
    cf.projects.set(readOnly, [{ name: 'client', subdomain: 'client.pages.dev' }]);
    cf.readOnly.add(readOnly);
    cf.denied.add(denied);
    // Neither may use Workers either: with Workers, each would be offered for a full site.
    cf.workersDenied.add(readOnly).add(denied);
    // Code 9109 in Cloudflare's words for a missing permission: that account is left out, the token is not refused.
    const unauthorized = 'f'.repeat(32);
    cf.accounts.push({ id: unauthorized, name: 'Other team' });
    cf.hook = (r) =>
      r.path.startsWith(`/accounts/${unauthorized}/`)
        ? new Response(
            JSON.stringify({
              success: false,
              errors: [
                { code: 9109, message: 'Unauthorized to access requested resource' },
                { code: 7003, message: 'Could not route, perhaps your object identifier is invalid?' }
              ],
              result: null
            }),
            { status: 403 }
          )
        : undefined;
    expect(await adapter.verifyToken(TOKEN)).toEqual({
      accounts: [
        { id: ACCOUNT, name: 'Bookshop Ltd' },
        { id: OTHER, name: 'Agency' },
        // No project yet to check with: offered, and making one there says if it may not.
        { id: empty, name: empty }
      ]
    });
    // Accounts are paged by count: the third page is the last, and no fourth is asked for.
    expect(cf.requests.filter((r) => r.path.startsWith('/accounts?')).map((r) => r.path)).toEqual([
      '/accounts?page=1&per_page=50',
      '/accounts?page=2&per_page=50',
      '/accounts?page=3&per_page=50'
    ]);
  });

  it('offers an account whose project went away, or whose check met a busy Cloudflare, as one with no project is', async () => {
    const { cf, adapter } = setup();
    cf.accounts.push({ id: OTHER, name: 'Agency' });
    cf.projects.set(OTHER, [{ name: 'agency', subdomain: 'agency.pages.dev' }]);
    const bare = 'e'.repeat(32);
    cf.accounts.push({ id: bare, name: 'Behind a proxy' });
    cf.projects.set(bare, [{ name: 'proxied', subdomain: 'proxied.pages.dev' }]);
    cf.hook = (r) => {
      if (r.path === `/accounts/${ACCOUNT}/pages/projects/bookshop/upload-token`) return refusal(404, 8000007, 'Project not found.');
      if (r.path === `/accounts/${OTHER}/pages/projects/agency/upload-token`) return refusal(503, 10013, 'Service unavailable');
      // A refusal with none of Cloudflare's codes is not Cloudflare refusing the permission.
      if (r.path === `/accounts/${bare}/pages/projects/proxied/upload-token`) return new Response('Forbidden', { status: 403 });
      return undefined;
    };
    expect((await adapter.verifyToken(TOKEN)).accounts.map((a) => a.id)).toEqual([ACCOUNT, OTHER, bare]);
    // Asked once each, so a busy Cloudflare does not hold up connecting.
    expect(cf.requests.filter((r) => r.path.endsWith('/upload-token'))).toHaveLength(3);
  });

  it('refuses a token Cloudflare does not accept, one that reaches no account, and one with no Pages or Workers permission anywhere', async () => {
    const { cf, adapter } = setup();
    // An unknown token: 403 with code 9109, as Cloudflare answers it.
    const refused = await failure(adapter.verifyToken('cfut_wrong_token_9xY2kL4mN6pQ8rS0tU'));
    expect(refused).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('mistyped, rolled or expired') });

    // Refused while each account is checked: the whole token is, not just that account.
    cf.accounts.push({ id: OTHER, name: 'Agency' });
    cf.hook = (r) => (r.path.startsWith(`/accounts/${OTHER}/`) ? refusal(403, 9109, 'Invalid access token') : undefined);
    expect(await failure(adapter.verifyToken(TOKEN))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('mistyped, rolled or expired')
    });

    cf.hook = (r) => (r.path.startsWith('/accounts?') ? refusal(401, 10000, 'Authentication error') : undefined);
    expect(await failure(adapter.verifyToken(TOKEN))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('mistyped, rolled or expired')
    });

    cf.hook = null;
    cf.denied.add(ACCOUNT);
    cf.readOnly.add(OTHER);
    cf.projects.set(OTHER, [{ name: 'agency', subdomain: 'agency.pages.dev' }]);
    cf.workersDenied.add(ACCOUNT).add(OTHER);
    const neither = await failure(adapter.verifyToken(TOKEN));
    expect(neither).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('Account › Cloudflare Pages › Edit') });
    expect(neither.message).toContain('Account › Workers Scripts › Edit');

    cf.accounts.splice(0);
    expect(await failure(adapter.verifyToken(TOKEN))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('does not reach any account')
    });
  });

  it('says Cloudflare could not be reached, or is limiting requests, without the token, after trying again', async () => {
    const { cf, adapter, time } = setup();
    cf.hook = () => {
      throw new TypeError(`fetch failed: connect ECONNREFUSED (Authorization: Bearer ${TOKEN})`);
    };
    const offline = await failure(adapter.verifyToken(TOKEN));
    expect(offline).toMatchObject({
      code: 'failed',
      message: 'Cloudflare could not be reached. Check the internet connection, then try again.'
    });
    expect(cf.requests).toHaveLength(3);
    expect(time.c.slept).toEqual([1000, 2000]);

    // Waited for as long as Cloudflare asks, up to 30 seconds.
    cf.requests.splice(0);
    time.c.slept.splice(0);
    let limited = 1;
    cf.hook = () =>
      limited-- > 0 ? refusal(429, 971, 'Please wait and consider throttling your request speed', { 'retry-after': '30' }) : undefined;
    expect(await adapter.verifyToken(TOKEN)).toMatchObject({ accounts: [{ id: ACCOUNT }] });
    expect(time.c.slept).toEqual([30_000]);

    // Longer, and it is not asked again before then.
    cf.requests.splice(0);
    time.c.slept.splice(0);
    cf.hook = () => refusal(429, 971, `Please wait and consider throttling your request speed (token ${TOKEN})`, { 'retry-after': '31' });
    const tooLong = await failure(adapter.verifyToken(TOKEN));
    expect(tooLong).toMatchObject({ code: 'failed', message: expect.stringContaining('limiting requests') });
    expect(cf.requests).toHaveLength(1);
    expect(time.c.slept).toEqual([]);
    for (const e of [offline, tooLong]) expect(e.serialized).not.toContain(TOKEN);
  });

  it('reads a list to its end by its count, and refuses one that never ends or repeats a page rather than offering part of it', async () => {
    const { cf, adapter } = setup();
    // Exactly forty full pages, the last saying all are listed: every one is offered.
    cf.accounts.splice(0);
    for (let i = 0; i < 2000; i++) cf.accounts.push({ id: `${i}`.padStart(32, 'a'), name: `Account ${i}` });
    cf.denied = new Set(cf.accounts.map((a) => a.id));
    cf.denied.delete(cf.accounts[1999].id);
    cf.workersDenied = new Set(cf.denied);
    expect((await adapter.verifyToken(TOKEN)).accounts).toEqual([{ id: cf.accounts[1999].id, name: 'Account 1999' }]);
    expect(cf.requests.filter((r) => r.path.startsWith('/accounts?'))).toHaveLength(40);

    cf.hook = (r) =>
      r.path.startsWith('/accounts?')
        ? envelope([{ id: 'e'.repeat(32), name: 'Loop' }], { page: 1, per_page: 50, total_pages: 10_000 })
        : undefined;
    expect(await failure(adapter.verifyToken(TOKEN))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('Cloudflare sent the same page')
    });
    let n = 0;
    cf.hook = (r) =>
      r.path.startsWith('/accounts?')
        ? envelope([{ id: `${++n}`.padStart(32, 'f'), name: 'Many' }], { per_page: 1, total_pages: 10_000 })
        : undefined;
    expect(await failure(adapter.verifyToken(TOKEN))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('more Cloudflare accounts than can be listed')
    });
    expect(n).toBe(40);
  });
});

describe('Cloudflare Pages projects', () => {
  it('lists more than ten projects across pages, asking for no more than Cloudflare allows to a page', async () => {
    const { cf, adapter } = setup();
    for (let i = 0; i < 24; i++) cf.projects.get(ACCOUNT)!.push({ name: `site-${i}`, subdomain: `site-${i}.pages.dev` });
    const listed = await adapter.listSites(TOKEN);
    expect(listed.sites).toHaveLength(25);
    const sizes = cf.requests
      .filter((r) => r.path.includes('/pages/projects?'))
      .map((r) => Number(new URLSearchParams(r.path.split('?')[1]).get('per_page')));
    expect(sizes.length).toBeGreaterThan(2);
    expect(Math.max(...sizes)).toBe(10);
    // The fake refuses what Cloudflare refuses, and answers a request that names no size.
    const get = (q: string) =>
      cf.fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/pages/projects${q}`, {
        headers: { authorization: `Bearer ${TOKEN}` }
      });
    expect((await get('?page=1&per_page=11')).status).toBe(400);
    expect((await get('?page=1&per_page=10')).status).toBe(200);
    expect((await get('')).status).toBe(200);
  });

  it('lists every project of every account, an account with none among them, at the address each is served', async () => {
    const { cf, adapter } = setup();
    cf.pageCap = 1;
    cf.accounts.push({ id: OTHER, name: 'Agency' });
    cf.projects.get(ACCOUNT)!.push({ name: 'bookshop-blog', subdomain: 'bookshop-blog.pages.dev' });
    const listed = await adapter.listSites(TOKEN);
    expect(listed).toEqual({
      accounts: [
        { id: ACCOUNT, name: 'Bookshop Ltd' },
        { id: OTHER, name: 'Agency' }
      ],
      sites: [
        { id: 'bookshop', name: 'bookshop', accountId: ACCOUNT, kind: 'pages', url: 'https://bookshop-4xk.pages.dev/' },
        { id: 'bookshop-blog', name: 'bookshop-blog', accountId: ACCOUNT, kind: 'pages', url: 'https://bookshop-blog.pages.dev/' }
      ]
    });
    // As the controller keeps and shows an address: a public HTTPS one, written as a URL writes it.
    expect(listed.sites.every((s) => publicHttpsUrl(s.url))).toBe(true);
  });

  it('lists a project once, even when Cloudflare repeats it on the next page, and the same name in two accounts twice', async () => {
    const { cf, adapter } = setup();
    cf.accounts.push({ id: OTHER, name: 'Agency' });
    cf.projects.set(OTHER, [{ name: 'bookshop', subdomain: 'bookshop-9zz.pages.dev' }]);
    const shop = { id: 'id-bookshop', name: 'bookshop', subdomain: 'bookshop-4xk.pages.dev' };
    cf.hook = (r) => {
      if (!r.path.startsWith(`/accounts/${ACCOUNT}/pages/projects?`)) return undefined;
      const p = Number(new URLSearchParams(r.path.split('?')[1]).get('page'));
      return envelope(p === 1 ? [shop] : [shop, { id: 'id-blog', name: 'blog', subdomain: 'blog.pages.dev' }], {
        page: p,
        per_page: 1,
        total_pages: 2
      });
    };
    expect((await adapter.listSites(TOKEN)).sites.map((s) => `${s.accountId}/${s.name}`)).toEqual([
      `${ACCOUNT}/bookshop`,
      `${ACCOUNT}/blog`,
      `${OTHER}/bookshop`
    ]);
  });

  it('makes a project under a name Cloudflare accepts, served at the address Cloudflare gives it', async () => {
    const { cf, adapter } = setup();
    expect(pagesProjectName('  Bookshop Café & Co!  ')).toBe('bookshop-cafe-co');
    expect(pagesProjectName('Caféine')).toBe('cafeine');
    expect(pagesProjectName(`${'a'.repeat(57)} b`)).toBe('a'.repeat(57));
    expect(pagesProjectName('¡¿!')).toBe('');
    expect(await adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'Bookshop Café & Co!', kind: 'pages' })).toEqual({
      id: 'bookshop-cafe-co',
      name: 'bookshop-cafe-co',
      accountId: ACCOUNT,
      kind: 'pages',
      url: 'https://bookshop-cafe-co-7qx.pages.dev/'
    });
    expect(cf.requests.at(-1)).toMatchObject({
      method: 'POST',
      path: `/accounts/${ACCOUNT}/pages/projects`,
      auth: TOKEN,
      json: { name: 'bookshop-cafe-co', production_branch: 'main' }
    });

    const before = cf.requests.length;
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: '¡¿!', kind: 'pages' }))).toMatchObject({ code: 'invalid' });
    // Cloudflare names no project itself: one asked for without a name is refused here, before any request.
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, kind: 'pages' }))).toMatchObject({
      code: 'invalid',
      message: expect.stringContaining('Give the Cloudflare Pages project a name')
    });
    expect(cf.requests).toHaveLength(before);
  });

  it('takes a static site in a Pages project alone, and a full site with its variables in a Worker alone', async () => {
    const { cf, adapter } = setup();
    // Direct Upload sends no Functions: a Pages project takes a static site, and has no variables to set.
    expect(adapter.capabilities).toEqual({
      targets: {
        pages: { modes: ['static'], env: false, domains: true, rollback: true, previews: true },
        worker: { modes: ['full'], env: true, domains: true }
      }
    });
    expect(typeof adapter.deployServer).toBe('function');
    expect(typeof adapter.listEnv).toBe('function');
    expect(typeof adapter.setEnv).toBe('function');
    const before = cf.requests.length;
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'Bookshop', kind: 'site' }))).toMatchObject({
      code: 'unsupported-target'
    });
    expect(await failure(adapter.listEnv!(TOKEN, { accountId: ACCOUNT, kind: 'pages', siteId: 'bookshop' }, ['API_KEY']))).toMatchObject({
      code: 'unsupported-target'
    });
    expect(
      await failure(
        adapter.setEnv!(TOKEN, { accountId: ACCOUNT, kind: 'pages', siteId: 'bookshop' }, 'API_KEY', 'mail-api-value-0123456789abcdef')
      )
    ).toMatchObject({ code: 'unsupported-target' });
    expect(cf.requests).toHaveLength(before);
  });

  it('says a name is taken, the token cannot make projects, or Cloudflare may have made it without saying', async () => {
    const { cf, adapter } = setup();
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'Bookshop', kind: 'pages' }))).toEqual(
      expect.objectContaining({ code: 'invalid', message: expect.stringContaining('already has a Pages project named bookshop') })
    );
    // Known by Cloudflare's code alone, whatever the status.
    cf.hook = (r) => (r.method === 'POST' ? refusal(400, 8000002, 'A project with this name already exists.') : undefined);
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'Shop two', kind: 'pages' }))).toMatchObject({
      code: 'invalid',
      message: expect.stringContaining('named shop-two')
    });
    cf.hook = null;
    cf.readOnly.add(ACCOUNT);
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'New shop', kind: 'pages' }))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('permission to create Cloudflare Pages projects')
    });
    cf.readOnly.clear();
    cf.hook = (r) => {
      if (r.method === 'POST') throw new TypeError('socket hang up');
      return undefined;
    };
    const lost = await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'New shop', kind: 'pages' }));
    expect(lost).toMatchObject({ code: 'failed', message: expect.stringContaining('Refresh the list of projects') });
    // Making a project is never asked twice.
    expect(cf.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/pages/projects')).length).toBe(4);
  });
});

describe('checking a Pages project before a publish builds (#2652)', () => {
  const target = { accountId: ACCOUNT, kind: 'pages' as const, siteId: 'bookshop' };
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

  it('asks for an upload token once, as a deployment does, and keeps none', async () => {
    const { cf, adapter } = setup();
    expect(await adapter.checkTarget!(TOKEN, target, signal())).toBeUndefined();
    expect(cf.requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET /accounts/${ACCOUNT}/pages/projects/bookshop/upload-token`]);
  });

  it('calls the request off with the publish', async () => {
    const { cf, adapter } = setup();
    cf.hook = () => new Promise<Response>(() => undefined);
    const off = new AbortController();
    const check = adapter.checkTarget!(TOKEN, target, off.signal);
    await expect.poll(() => cf.requests.length).toBe(1);
    off.abort();
    expect(await rejected(check)).toMatchObject({ code: 'cancelled' });
  });

  it('says a connection that failed outright as unreachable, asking once', async () => {
    const { cf, adapter } = setup();
    cf.hook = () => {
      throw new TypeError('fetch failed');
    };
    const offline = await rejected(adapter.checkTarget!(TOKEN, target, signal()));
    expect(offline).toBeInstanceOf(HostingUnreachable);
    expect(offline.message).toBe('Cloudflare could not be reached. Check the internet connection, then try again.');
    expect(cf.requests).toHaveLength(1);
  });

  it('says a refused token, a token that may only read Pages, and a project gone, and nothing definite for a busy Cloudflare or a bare refusal', async () => {
    const { cf, adapter } = setup();
    expect(await rejected(adapter.checkTarget!('cfut_revoked0000000000000000000000000', target, signal()))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('connect again')
    });
    cf.readOnly.add(ACCOUNT);
    expect(await rejected(adapter.checkTarget!(TOKEN, target, signal()))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Pages › Edit')
    });
    cf.readOnly.clear();
    expect(await rejected(adapter.checkTarget!(TOKEN, { ...target, siteId: 'gone' }, signal()))).toMatchObject({
      code: 'not-found',
      message: expect.stringContaining('gone')
    });
    cf.hook = () => refusal(503, 10013, 'Service unavailable');
    const before = cf.requests.length;
    const busy = await rejected(adapter.checkTarget!(TOKEN, target, signal()));
    expect(busy.code).toBe('failed');
    expect(cf.requests.length - before).toBe(1);
    expect(busy).not.toBeInstanceOf(HostingUnreachable);
    cf.hook = () => new Response('Forbidden', { status: 403 });
    expect(await rejected(adapter.checkTarget!(TOKEN, target, signal()))).toMatchObject({ code: 'failed' });
  });
});

describe('publishing a website by Direct Upload', () => {
  it('sends only what Cloudflare is missing, with the rules beside the manifest, and is live at the project’s address', async () => {
    const { cf, adapter } = setup();
    const files = website();
    // Cloudflare has the stylesheet from an earlier publish.
    const css = files.find((f) => f.path.endsWith('.css'))!;
    cf.assets.set(assetKey(Buffer.from('body{margin:0}'), css.path), { bytes: Buffer.from('body{margin:0}'), contentType: 'text/css' });
    const { run, progress } = deploy(adapter, files);
    let createdWith: [number, number] | undefined;
    cf.hook = (r) => {
      if (isCreate(r)) createdWith = progress.at(-1);
      return undefined;
    };
    expect(await run).toEqual({ deployId: '0b5c9e2a-1f3d-4e6a-8b7c-000000000001', url: 'https://bookshop-4xk.pages.dev/' });

    const [made] = cf.deployments;
    const assets = files.filter((f) => !f.path.startsWith('_h') && !f.path.startsWith('_r'));
    expect(Object.keys(made.manifest).sort()).toEqual(assets.map((f) => `/${f.path}`).sort());
    expect(made.manifest['/images/logo.png']).toBe(made.manifest['/images/copy/logo.png']);
    // The rules go as parts of their own, byte for byte, and the deployment is the production branch's (no branch named).
    expect(made.parts).toEqual({
      _headers: '/_app/immutable/*\n  Cache-Control: public, max-age=31536000, immutable\n',
      _redirects: '/old-page /about/ 301\n'
    });
    expect(made.fields).toEqual(['manifest', '_headers', '_redirects']);

    // Each missing file once, with its type; the stylesheet Cloudflare had, never.
    const uploads = cf.requests
      .filter((r) => r.path === '/pages/assets/upload')
      .flatMap((r) => r.json as { key: string; metadata: { contentType: string } }[]);
    expect(uploads.map((u) => u.key).sort()).toEqual(
      [...new Set(assets.filter((f) => f !== css).map((f) => made.manifest[`/${f.path}`]))].sort()
    );
    expect(uploads.find((u) => u.key === made.manifest['/index.html'])?.metadata.contentType).toBe('text/html');
    expect(cf.assets.get(made.manifest['/llms.txt'])?.bytes.toString()).toBe('# Bookshop\n');

    // The upload token is for the files; the API token for the project and the deployment, and neither elsewhere.
    for (const r of cf.requests) expect(r.auth).toBe(r.path.startsWith('/pages/assets/') ? cf.jwts[0] : TOKEN);
    expect(cf.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET /accounts/${ACCOUNT}/pages/projects/bookshop`,
      `GET /accounts/${ACCOUNT}/pages/projects/bookshop/upload-token`,
      'POST /pages/assets/check-missing',
      'POST /pages/assets/upload',
      'POST /pages/assets/upsert-hashes',
      `POST /accounts/${ACCOUNT}/pages/projects/bookshop/deployments`
    ]);
    // The stylesheet counts at once; every other path, the copy of the logo too, once its batch is taken; the rules
    // once the deployment is.
    expect(progress).toEqual([
      [1, 12],
      [10, 12],
      [12, 12]
    ]);
    expect(createdWith).toEqual([10, 12]);
    const upserted = new Set(
      cf.requests.filter((r) => r.path === '/pages/assets/upsert-hashes').flatMap((r) => (r.json as { hashes: string[] }).hashes)
    );
    expect(Object.values(made.manifest).every((k) => upserted.has(k))).toBe(true);
  });

  it('never sends a repository, packages or Finder’s files, wherever they are, as wrangler does not', async () => {
    const { cf, adapter } = setup();
    const files = [
      file('index.html', '<h1>Shop</h1>'),
      file('downloads/theme/.git/config', '[remote "origin"]\n  url = https://user:hunter2@example.com/theme.git\n'),
      file('downloads/theme/node_modules/x/index.js', 'module.exports = 1'),
      file('images/.DS_Store', 'Bud1'),
      // Only those names: a file merely named like one is the website's own.
      file('docs/git-guide.html', '<h1>Git</h1>')
    ];
    const { run, progress } = deploy(adapter, files);
    await run;
    expect(Object.keys(cf.deployments[0].manifest).sort()).toEqual(['/docs/git-guide.html', '/index.html']);
    expect([...cf.assets.values()].some((a) => a.bytes.includes('hunter2'))).toBe(false);
    expect(files[1].reads).toBe(0);
    expect(progress[0]).toEqual([3, 5]);
    expect(progress.at(-1)).toEqual([5, 5]);
  });

  it('publishes whatever the caller does with the count it is told', async () => {
    const { cf, adapter } = setup();
    const outcome = await deploy(adapter, website(), {
      onProgress: () => {
        throw new Error('the window went away');
      }
    }).run;
    expect(outcome.url).toBe('https://bookshop-4xk.pages.dev/');
    expect(cf.deployments).toHaveLength(1);
  });

  it('does not send a batch again once it ran out of time', async () => {
    const { cf, adapter } = setup();
    cf.hook = (r) => (r.path === '/pages/assets/upload' ? new Promise<Response>(() => undefined) : undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const caught = failure(deploy(adapter, [file('index.html', 'a')]).run);
      // A small batch has two minutes and a second.
      await vi.advanceTimersByTimeAsync(121_500);
      expect(await caught).toMatchObject({ code: 'failed', message: expect.stringContaining('took too long') });
    } finally {
      vi.useRealTimers();
    }
    expect(cf.requests.filter((r) => r.path === '/pages/assets/upload')).toHaveLength(1);
    expect(cf.deployments).toEqual([]);
  });

  it('sends no file again when Cloudflare has them all', async () => {
    const { cf, adapter } = setup();
    await deploy(adapter, website()).run;
    const sent = cf.requests.filter((r) => r.path === '/pages/assets/upload').length;
    await deploy(adapter, website()).run;
    expect(cf.requests.filter((r) => r.path === '/pages/assets/upload').length).toBe(sent);
    expect(cf.deployments).toHaveLength(2);
  });

  it('sends a large website one batch at a time, split by files and by bytes', async () => {
    const { cf, adapter } = setup();
    let inFlight = 0;
    let most = 0;
    cf.hook = async (r) => {
      if (r.path !== '/pages/assets/upload') return undefined;
      most = Math.max(most, ++inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight--;
      return undefined;
    };
    const many = Array.from({ length: BUCKET_FILES + 5 }, (_, i) => file(`posts/${i}/index.html`, `<p>Post ${i}</p>`));
    // Three files said to be 13 MB each (their bytes are few): no two fit in one 25 MB batch.
    const big = [1, 2, 3].map((n) => file(`media/${n}.pdf`, `pdf ${n}`, { size: 13 * MB }));
    await deploy(adapter, [...many, ...big]).run;
    const batches = cf.requests.filter((r) => r.path === '/pages/assets/upload').map((r) => (r.json as unknown[]).length);
    // Largest first: each large file opens a batch, and the third fills up with the small ones.
    expect(batches).toEqual([1, 1, BUCKET_FILES, 6]);
    expect(most).toBe(1);
  });

  it('refuses a file too large for Cloudflare Pages, and server code, before anything is uploaded', async () => {
    const { cf, adapter } = setup();
    const big = file('video/tour.mp4', 'x', { size: 26 * MB });
    expect(await failure(deploy(adapter, [file('index.html', 'hi'), big]).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('video/tour.mp4 is larger than 25 MB')
    });
    expect(big.reads).toBe(0);
    for (const server of ['_worker.js', '_worker.js/index.js', '_worker.bundle', '_routes.json'])
      expect(await failure(deploy(adapter, [file('index.html', 'hi'), file(server, '{}')]).run)).toMatchObject({
        code: 'unsupported-target',
        message: expect.stringContaining(server)
      });
    expect(cf.requests.some((r) => r.path.startsWith('/pages/assets/'))).toBe(false);
    expect(cf.deployments).toEqual([]);
  });

  describe('a password-protected website (#2619)', () => {
    const GATE = `${WORKER_GATE_NOTE}export default { fetch() { return new Response('locked', { status: 401 }); } };\n`;
    const protectedSite = () => [...website(), file('_worker.js', GATE)];
    const project = (cf: ReturnType<typeof setup>['cf']) => cf.projects.get(ACCOUNT)!.find((p) => p.name === 'bookshop')!;
    const isPatch = (r: FakeRequest) => r.method === 'PATCH' && r.path.endsWith('/pages/projects/bookshop');

    it('sends the password check as a part of its own, never as a file, with the project set to fail closed first', async () => {
      const { cf, adapter } = setup();
      const outcome = await deploy(adapter, protectedSite(), { passwordGate: true }).run;
      expect(outcome.url).toBe('https://bookshop-4xk.pages.dev/');
      const [made] = cf.deployments;
      // As wrangler sends a _worker.js: a Worker upload of its own, the module named as its main one.
      expect(made.fields).toEqual(['manifest', '_headers', '_redirects', '_worker.bundle']);
      expect(made.worker).toEqual({
        metadata: { main_module: '_worker.js' },
        modules: { '_worker.js': { type: 'application/javascript+module', text: GATE } }
      });
      expect(Object.keys(made.manifest)).not.toContain('/_worker.js');
      expect(Object.keys(made.manifest)).toContain('/index.html');
      // Set to fail closed (as Cloudflare would otherwise serve the files without the check once the requests run out),
      // before any file was uploaded.
      const patch = cf.requests.findIndex(isPatch);
      expect(cf.requests[patch].json).toEqual({ deployment_configs: { production: { fail_open: false } } });
      expect(patch).toBeLessThan(cf.requests.findIndex((r) => r.path.startsWith('/pages/assets/')));
      expect(project(cf).failOpen).toBe(false);
      // Read again just before the deployment: set back to fail open meanwhile, nothing goes live.
      cf.hook = (r) => {
        if (r.path.startsWith('/pages/assets/upsert-hashes')) project(cf).failOpen = true;
        return undefined;
      };
      expect(await failure(deploy(adapter, protectedSite(), { passwordGate: true }).run)).toMatchObject({
        code: 'failed',
        message: expect.stringContaining('fail closed')
      });
      expect(cf.deployments).toHaveLength(1);
      cf.hook = null;
      project(cf).failOpen = false;
      cf.requests.splice(0);
      // A project already set so is left as it is.
      await deploy(adapter, protectedSite(), { passwordGate: true }).run;
      expect(cf.requests.filter(isPatch)).toHaveLength(0);
    });

    it('refuses a protected website without its check, or with another _worker.js, before anything is changed or uploaded', async () => {
      const { cf, adapter } = setup();
      expect(await failure(deploy(adapter, website(), { passwordGate: true }).run)).toMatchObject({
        code: 'failed',
        message: expect.stringContaining('built without its password check for Cloudflare Pages')
      });
      expect(
        await failure(deploy(adapter, [...website(), file('_worker.js', 'export default {}')], { passwordGate: true }).run)
      ).toMatchObject({ code: 'unsupported-target', message: expect.stringContaining('_worker.js') });
      // Nor anything that routes around it.
      expect(
        await failure(
          deploy(adapter, [...protectedSite(), file('_routes.json', '{"version":1,"include":[],"exclude":["/*"]}')], { passwordGate: true })
            .run
        )
      ).toMatchObject({ code: 'unsupported-target', message: expect.stringContaining('_routes.json') });
      // And the check alone, for a website that is not protected, is server code like any other.
      expect(await failure(deploy(adapter, protectedSite()).run)).toMatchObject({
        code: 'unsupported-target',
        message: expect.stringContaining('_worker.js')
      });
      expect(cf.requests.some((r) => isPatch(r) || r.path.startsWith('/pages/assets/'))).toBe(false);
      expect(cf.deployments).toEqual([]);
    });

    it('puts nothing live while the project would still fail open', async () => {
      const { cf, adapter } = setup();
      cf.hook = (r) => (isPatch(r) ? refusal(403, 10000, 'Authentication error') : undefined);
      expect(await failure(deploy(adapter, protectedSite(), { passwordGate: true }).run)).toMatchObject({
        code: 'failed',
        message: expect.stringContaining('Set the project to Fail closed in its settings at Cloudflare')
      });
      // A reply that does not say it now fails closed is no better.
      cf.hook = (r) =>
        isPatch(r)
          ? envelope({ name: 'bookshop', subdomain: 'bookshop-4xk.pages.dev', deployment_configs: { production: { fail_open: true } } })
          : undefined;
      expect(await failure(deploy(adapter, protectedSite(), { passwordGate: true }).run)).toMatchObject({
        code: 'failed',
        message: expect.stringContaining('fail closed')
      });
      expect(cf.requests.some((r) => r.path.startsWith('/pages/assets/'))).toBe(false);
      expect(cf.deployments).toEqual([]);
    });
  });

  describe('a Public website with password protected pages (#5516)', () => {
    const ROUTE_GATE = `${PAGES_ROUTE_GATE_NOTE}export default { fetch(r, env) { return env.ASSETS.fetch(r); } };\n`;
    const SITE_GATE = `${WORKER_GATE_NOTE}export default {}`;
    const guarded = () => [...website(), file('_worker.js', ROUTE_GATE)];
    const isPatch = (r: FakeRequest) => r.method === 'PATCH' && r.path.endsWith('/pages/projects/bookshop');

    it('sends the check of those pages as a part of its own, with the project set to fail closed first', async () => {
      const { cf, adapter } = setup();
      await deploy(adapter, guarded(), { pagesRouteGate: true }).run;
      const [made] = cf.deployments;
      expect(made.fields).toEqual(['manifest', '_headers', '_redirects', '_worker.bundle']);
      expect(made.worker?.modules['_worker.js'].text).toBe(ROUTE_GATE);
      expect(Object.keys(made.manifest)).not.toContain('/_worker.js');
      const patch = cf.requests.findIndex(isPatch);
      expect(cf.requests[patch].json).toEqual({ deployment_configs: { production: { fail_open: false } } });
      expect(patch).toBeLessThan(cf.requests.findIndex((r) => r.path.startsWith('/pages/assets/')));
    });

    it('refuses the website without that check, with the whole site’s or another, or with routes around it', async () => {
      const { cf, adapter } = setup();
      expect(await failure(deploy(adapter, website(), { pagesRouteGate: true }).run)).toMatchObject({
        code: 'failed',
        message: expect.stringContaining('Some pages are password protected, but the website was built without their password check')
      });
      for (const worker of [SITE_GATE, 'export default {}'])
        expect(await failure(deploy(adapter, [...website(), file('_worker.js', worker)], { pagesRouteGate: true }).run)).toMatchObject({
          code: 'unsupported-target',
          message: expect.stringContaining('_worker.js')
        });
      expect(
        await failure(
          deploy(adapter, [...guarded(), file('_routes.json', '{"version":1,"include":["/x"],"exclude":[]}')], { pagesRouteGate: true }).run
        )
      ).toMatchObject({ code: 'unsupported-target', message: expect.stringContaining('_routes.json') });
      // Nor is it taken for the whole site's check, or sent at all unasked.
      expect(await failure(deploy(adapter, guarded(), { passwordGate: true }).run)).toMatchObject({ code: 'unsupported-target' });
      expect(await failure(deploy(adapter, guarded()).run)).toMatchObject({ code: 'unsupported-target' });
      // With the site's forms in it, the check still has no routes beside it that Pages would send addresses around it by.
      const routed = [...guarded(), file('_routes.json', pagesFormRoutesJson('/studio'))];
      expect(await failure(deploy(adapter, routed, { pagesRouteGate: true, pagesForms: true }).run)).toMatchObject({
        code: 'unsupported-target',
        message: expect.stringContaining('_routes.json')
      });
      expect(cf.requests.some((r) => isPatch(r) || r.path.startsWith('/pages/assets/'))).toBe(false);
      expect(cf.deployments).toEqual([]);
    });

    it('puts nothing live while the project would still fail open, and makes no preview', async () => {
      const { cf, adapter } = setup();
      cf.hook = (r) => (isPatch(r) ? refusal(403, 10000, 'Authentication error') : undefined);
      expect(await failure(deploy(adapter, guarded(), { pagesRouteGate: true }).run)).toMatchObject({
        code: 'failed',
        message: expect.stringContaining('would show those pages without asking for the password')
      });
      // Read again just before the deployment: set back to fail open meanwhile, nothing goes live.
      const project = cf.projects.get(ACCOUNT)!.find((p) => p.name === 'bookshop')!;
      project.failOpen = false;
      cf.hook = (r) => {
        if (r.path.startsWith('/pages/assets/upsert-hashes')) project.failOpen = true;
        return undefined;
      };
      expect(await failure(deploy(adapter, guarded(), { pagesRouteGate: true }).run)).toMatchObject({
        code: 'failed',
        message: expect.stringContaining('fail closed')
      });
      cf.hook = null;
      expect(await failure(deploy(adapter, guarded(), { pagesRouteGate: true, preview: true }).run)).toMatchObject({
        code: 'unsupported-target',
        message: 'A website with password protected pages can’t be published as a preview.'
      });
      expect(cf.deployments).toEqual([]);
    });
  });

  describe('a static website with built-in forms (#5509)', () => {
    const WORKER = pagesFormWorkerJs('/studio');
    const ROUTES = pagesFormRoutesJson('/studio');
    const withForms = () => [...website(), file('_worker.js', WORKER), file('_routes.json', ROUTES)];

    it('sends the form handler as a part of its own, and its routes beside it, never as files', async () => {
      const { cf, adapter } = setup();
      await deploy(adapter, withForms(), { pagesForms: true }).run;
      const [made] = cf.deployments;
      expect(made.fields).toEqual(['manifest', '_headers', '_redirects', '_worker.bundle', '_routes.json']);
      expect(made.worker).toEqual({
        metadata: { main_module: '_worker.js' },
        modules: { '_worker.js': { type: 'application/javascript+module', text: WORKER } }
      });
      expect(made.parts['_routes.json']).toBe(ROUTES);
      expect(Object.keys(made.manifest)).not.toContain('/_worker.js');
      expect(Object.keys(made.manifest)).not.toContain('/_routes.json');
      expect(Object.keys(made.manifest)).toContain('/index.html');
      // Only a protected website's project is set to fail closed: the handler's address alone runs the worker.
      expect(cf.requests.some((r) => r.method === 'PATCH')).toBe(false);
    });

    it('refuses any other server file, a handler without its routes, and routes for another address', async () => {
      const { cf, adapter } = setup();
      const refused = async (files: DeployFile[], opts: Partial<DeployRequest>, code: string, says: string) =>
        expect(await failure(deploy(adapter, files, opts).run)).toMatchObject({ code, message: expect.stringContaining(says) });
      // Not said to carry the handler: what it wrote is server code like any other.
      await refused(withForms(), {}, 'unsupported-target', '_worker.js');
      // Another _worker.js, the password check without Password protected, or the handler for a protected website.
      await refused(
        [...website(), file('_worker.js', 'export default {}'), file('_routes.json', ROUTES)],
        { pagesForms: true },
        'unsupported-target',
        '_worker.js'
      );
      await refused(
        [...website(), file('_worker.js', `${WORKER_GATE_NOTE}export default {}`), file('_routes.json', ROUTES)],
        { pagesForms: true },
        'unsupported-target',
        '_worker.js'
      );
      await refused(withForms(), { pagesForms: true, passwordGate: true }, 'unsupported-target', '_worker.js');
      // Routes that send any address but the handler's to it, or another site's.
      for (const routes of ['{"version":1,"include":["/*"],"exclude":[]}', pagesFormRoutesJson(''), pagesFormRoutesJson('/other')])
        await refused(
          [...website(), file('_worker.js', WORKER), file('_routes.json', routes)],
          { pagesForms: true },
          'unsupported-target',
          '_routes.json'
        );
      // The handler without its routes.
      await refused([...website(), file('_worker.js', WORKER)], { pagesForms: true }, 'failed', 'built without it');
      // Routes with no handler to route to are no file Builder wrote.
      await refused([...website(), file('_routes.json', ROUTES)], { pagesForms: true }, 'unsupported-target', '_routes.json');
      // And a protected website's check never goes with routes around it.
      await refused(
        [...website(), file('_worker.js', `${WORKER_GATE_NOTE}export default {}`), file('_routes.json', ROUTES)],
        { pagesForms: true, passwordGate: true },
        'unsupported-target',
        '_routes.json'
      );
      expect(cf.requests.some((r) => r.method === 'PATCH' || r.path.startsWith('/pages/assets/'))).toBe(false);
      expect(cf.deployments).toEqual([]);
    });

    it('sends a protected website’s check, with the handler inside it, as the check alone', async () => {
      const { cf, adapter } = setup();
      const GATE = `${WORKER_GATE_NOTE}${pagesFormRouteJs('/studio')}export default { fetch(request, env) { const url = new URL(request.url); return url.pathname === FORM_PATH ? formRoute(request, env) : new Response('locked', { status: 401 }); } };\n`;
      await deploy(adapter, [...website(), file('_worker.js', GATE)], { pagesForms: true, passwordGate: true }).run;
      const [made] = cf.deployments;
      expect(made.fields).toEqual(['manifest', '_headers', '_redirects', '_worker.bundle']);
      expect(made.worker?.modules['_worker.js'].text).toBe(GATE);
      // A check built without the handler, or with it and never sending a message to it, is not the website its forms
      // send to: nothing goes up.
      const { cf: bare, adapter: other } = setup();
      const LOCKED = `export default { fetch() { return new Response('locked', { status: 401 }); } };\n`;
      for (const worker of [`${WORKER_GATE_NOTE}${LOCKED}`, `${WORKER_GATE_NOTE}${pagesFormRouteJs('/studio')}${LOCKED}`])
        expect(
          await failure(deploy(other, [...website(), file('_worker.js', worker)], { pagesForms: true, passwordGate: true }).run)
        ).toMatchObject({
          code: 'failed',
          message: expect.stringContaining('built without it for Cloudflare Pages')
        });
      expect(bare.deployments).toEqual([]);
    });
  });

  it('refuses two different files Cloudflare would keep under one key', async () => {
    const { cf, adapter } = setup();
    // base64("abc") is "YWJj": with no extension, the same as an empty file whose extension is "YWJj".
    expect(await failure(deploy(adapter, [file('abc', 'abc'), file('empty.YWJj', '')]).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('cannot be told apart')
    });
    expect(cf.deployments).toEqual([]);
  });

  it('says a project that is gone, a token that may only read Pages, and an upload token refused twice', async () => {
    const { cf, adapter } = setup();
    expect(
      await failure(
        adapter.deployFiles(TOKEN, { accountId: ACCOUNT, siteId: 'gone-shop', files: website(), signal: new AbortController().signal })
      )
    ).toMatchObject({ code: 'not-found', message: expect.stringContaining('no such Pages project') });
    cf.readOnly.add(ACCOUNT);
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Account › Cloudflare Pages › Edit')
    });
    cf.readOnly.clear();
    const issued = cf.jwts.length;
    cf.hook = (r) => (r.path === '/pages/assets/check-missing' ? refusal(401, 8000013, `Authorization failed for ${r.auth}`) : undefined);
    const refused = await failure(deploy(adapter, website()).run);
    expect(refused.code).toBe('auth-rejected');
    // Renewed once, and the second refusal is the answer.
    const checks = cf.requests.filter((r) => r.path === '/pages/assets/check-missing');
    expect(checks.map((r) => r.auth)).toEqual([cf.jwts[issued], cf.jwts[issued + 1]]);
    for (const jwt of cf.jwts) expect(refused.serialized).not.toContain(jwt);
    expect(cf.deployments).toEqual([]);
  });

  it('renews the upload token when it is about to run out, and when Cloudflare refuses it by its code', async () => {
    const { cf, adapter, time } = setup();
    // The upload token has 50 seconds left by the time the files go: a new one is asked for first.
    cf.hook = (r) => {
      if (r.path === '/pages/assets/check-missing') time.c.t += 250_000;
      return undefined;
    };
    await deploy(adapter, [file('index.html', 'a')]).run;
    expect(cf.requests.filter((r) => r.path.startsWith('/pages/assets/')).map((r) => [r.path, r.auth])).toEqual([
      ['/pages/assets/check-missing', cf.jwts[0]],
      ['/pages/assets/upload', cf.jwts[1]],
      ['/pages/assets/upsert-hashes', cf.jwts[1]]
    ]);
    let refusedOnce = false;
    cf.hook = (r) => {
      if (r.path !== '/pages/assets/upload' || refusedOnce) return undefined;
      refusedOnce = true;
      return refusal(403, 8000013, 'Authorization failed');
    };
    await deploy(adapter, [file('index.html', 'b')]).run;
    const uploads = cf.requests.filter((r) => r.path === '/pages/assets/upload');
    expect(uploads.at(-1)!.auth).toBe(cf.jwts.at(-1));
    expect(uploads.at(-2)!.auth).not.toBe(cf.jwts.at(-1));
  });

  it('waits out a busy Cloudflare while uploading, as long as it asks, and fails once it stays busy', async () => {
    const { cf, adapter, time } = setup();
    let busy = 2;
    cf.hook = (r) =>
      r.path === '/pages/assets/upload' && busy-- > 0 ? refusal(429, 971, 'Too many requests', { 'retry-after': '3' }) : undefined;
    await deploy(adapter, [file('index.html', 'a')]).run;
    expect(time.c.slept).toEqual([3000, 3000]);
    time.c.slept.splice(0);
    let down = 1;
    cf.hook = (r) => (r.path === '/pages/assets/upload' && down-- > 0 ? refusal(503, 10013, 'Service unavailable') : undefined);
    await deploy(adapter, [file('index.html', 'b')]).run;
    expect(time.c.slept).toEqual([1000]);
    cf.hook = (r) => (r.path === '/pages/assets/upload' ? refusal(503, 10013, 'Service unavailable') : undefined);
    const before = cf.requests.length;
    expect(await failure(deploy(adapter, [file('index.html', 'c')]).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('answered 503')
    });
    expect(cf.requests.slice(before).filter((r) => r.path === '/pages/assets/upload')).toHaveLength(3);
    expect(cf.deployments).toHaveLength(2);
  });
});

describe('following a deployment until it is live', () => {
  it('waits while Cloudflare queues and deploys it, through a busy moment and a dropped connection', async () => {
    const { cf, adapter, time } = setup();
    cf.stages = [
      { name: 'queued', status: 'active' },
      { name: 'initialize', status: 'success' },
      { name: 'deploy', status: 'active' },
      { name: 'deploy', status: 'success' }
    ];
    let polls = 0;
    cf.hook = (r) => {
      if (!isPoll(r)) return undefined;
      polls++;
      if (polls === 1) return refusal(429, 971, 'Too many requests', { 'retry-after': '10' });
      if (polls === 2) throw new TypeError('socket hang up');
      // Another deployment's answer is not this one's.
      if (polls === 3)
        return envelope({
          id: 'ffffffff-1f3d-4e6a-8b7c-000000000009',
          environment: 'production',
          is_skipped: false,
          latest_stage: { name: 'deploy', status: 'success' }
        });
      return undefined;
    };
    expect(await deploy(adapter, website()).run).toMatchObject({ url: 'https://bookshop-4xk.pages.dev/' });
    // Cloudflare asked for ten seconds, and got them.
    expect(time.c.slept).toEqual([1500, 10_000, 1500, 1500, 1500, 1500]);
  });

  it('fails when Cloudflare says the deployment failed or was skipped, and when it went up only as a preview', async () => {
    const { cf, adapter } = setup();
    cf.stages = [
      { name: 'deploy', status: 'active' },
      { name: 'deploy', status: 'failure' }
    ];
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('its deploy step failed')
    });
    cf.stages = [{ name: 'deploy', status: 'success' }];
    cf.skipped = true;
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('was skipped')
    });
    cf.skipped = false;
    cf.environment = 'preview';
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('as a preview')
    });
    // A step Cloudflare names that is no step it has is not repeated.
    cf.environment = 'production';
    cf.stages = [{ name: `ghost-${TOKEN}`, status: 'failure' }];
    const odd = await failure(deploy(adapter, website()).run);
    expect(odd.message).toContain('its deploy step failed');
    expect(odd.serialized).not.toContain(TOKEN);
  });

  it('cannot tell whether it went live when the deployment’s answer is lost, ambiguous, takes too long, or is cut off', async () => {
    const { cf, adapter } = setup();
    for (const answer of [
      () => {
        throw new TypeError('socket hang up');
      },
      () => refusal(502, 0, 'Bad gateway'),
      () => new Response('Request Timeout', { status: 408 }),
      () => refusal(408, 10000, 'Request timeout'),
      // A refusal with none of Cloudflare's codes is something between, not Cloudflare.
      () => new Response('<html>Bad request</html>', { status: 400 })
    ]) {
      cf.hook = (r) => (isCreate(r) ? answer() : undefined);
      expect(await failure(deploy(adapter, website()).run)).toMatchObject({ code: 'outcome-unknown' });
    }
    // Asked for once each time: a deployment is never asked for again after no answer.
    expect(cf.requests.filter(isCreate)).toHaveLength(5);

    cf.hook = null;
    cf.stages = [{ name: 'deploy', status: 'active' }];
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({
      code: 'outcome-unknown',
      message: expect.stringContaining('took too long')
    });
    expect(cf.requests.filter(isPoll).length).toBeLessThanOrEqual(DEPLOY_WAIT_MS / 1500 + 1);

    cf.hook = (r) => (isPoll(r) ? refusal(403, 10000, 'Authentication error') : undefined);
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({ code: 'outcome-unknown' });
  });

  it('fails without a deployment when Cloudflare refuses it outright, saying why without the tokens', async () => {
    const { cf, adapter } = setup();
    cf.hook = (r) =>
      isCreate(r) ? refusal(400, 8000096, `Invalid _redirects configuration: line 1 (${TOKEN} ${cf.jwts.at(-1)})`) : undefined;
    const refused = await failure(deploy(adapter, website()).run);
    expect(refused).toMatchObject({
      code: 'failed',
      message:
        'Cloudflare refused to publish to Cloudflare Pages. Cloudflare said: Invalid _redirects configuration: line 1 ([secret] [secret])'
    });
    for (const secret of [TOKEN, ...cf.jwts]) expect(refused.serialized).not.toContain(secret);
    // An upload token where Cloudflare's words are cut short: no part of it is left.
    cf.hook = (r) => (isCreate(r) ? refusal(400, 8000096, `${'x'.repeat(280)} ${cf.jwts.at(-1)}`) : undefined);
    const cut = await failure(deploy(adapter, website()).run);
    for (const jwt of cf.jwts) expect(cut.serialized).not.toContain(jwt.slice(0, 16));
  });
});

describe('what a Cloudflare Pages project serves (#2656)', () => {
  const target = { accountId: ACCOUNT, kind: 'pages' as const, siteId: 'bookshop' };

  it('names its canonical deployment, by the ID a deployment returns, and follows a rollback', async () => {
    const { cf, adapter } = setup();
    expect(await adapter.liveDeployment(TOKEN, target)).toBeNull();
    const outcome = await deploy(adapter, website()).run;
    expect(await adapter.liveDeployment(TOKEN, target)).toEqual({
      deployId: outcome.deployId,
      deployedAt: '2026-11-20T09:30:00.000Z',
      url: outcome.url
    });
    cf.canonical.set('bookshop', 'rolled-back-1');
    expect(await adapter.liveDeployment(TOKEN, target)).toMatchObject({ deployId: 'rolled-back-1' });
    expect((await failure(adapter.liveDeployment(TOKEN, { ...target, siteId: 'gone' }))).code).toBe('not-found');
  });

  it('asks before the deployment is made whether the project is still what it was, and makes none when it is not', async () => {
    const { cf, adapter } = setup();
    const stop = new HostingError('failed', 'The project changed.');
    expect(await failure(deploy(adapter, website(), { beforeLive: () => Promise.reject(stop) }).run)).toMatchObject({
      code: 'failed',
      message: 'The project changed.'
    });
    expect(cf.requests.filter(isCreate)).toEqual([]);
  });

  it('names the deployment made when its outcome is unknown', async () => {
    const { cf, adapter } = setup();
    cf.stages = [{ name: 'deploy', status: 'active' }];
    const e = await deploy(adapter, website()).run.catch((err: unknown) => err);
    expect(e).toMatchObject({ code: 'outcome-unknown', deployId: cf.deployments.at(-1)!.id });
  });
});

describe('earlier deployments of a Pages project, and rolling back to one (#3880)', () => {
  const target = { accountId: ACCOUNT, kind: 'pages' as const, siteId: 'bookshop' };
  const base = `/accounts/${ACCOUNT}/pages/projects/bookshop`;
  const row = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    url: `https://${id.slice(0, 8)}.bookshop-4xk.pages.dev`,
    environment: 'production',
    is_skipped: false,
    created_on: `2026-11-${id.slice(-2)}T10:00:00Z`,
    latest_stage: { name: 'deploy', status: 'success' },
    ...extra
  });
  const ids = {
    a: 'aaaaaaaa-0000-4000-8000-000000000010',
    b: 'bbbbbbbb-0000-4000-8000-000000000011',
    c: 'cccccccc-0000-4000-8000-000000000012'
  };
  /** A project serving `c`, listing `list`, whose rollback puts the deployment asked for live unless `rollback` answers. */
  function history(
    cf: ReturnType<typeof setup>['cf'],
    list: unknown,
    opts: { rollback?: (id: string) => Response | undefined; follows?: boolean } = {}
  ) {
    cf.canonical.set('bookshop', ids.c);
    const asked: string[] = [];
    cf.hook = (r) => {
      if (r.method === 'GET' && r.path.startsWith(`${base}/deployments?`)) return envelope(list);
      const m = r.path.startsWith(`${base}/deployments/`) ? /\/deployments\/([^/]+)\/rollback$/.exec(r.path) : null;
      if (r.method === 'POST' && m) {
        asked.push(m[1]);
        if (opts.follows !== false) cf.canonical.set('bookshop', m[1]);
        return opts.rollback?.(m[1]) ?? envelope(row(m[1]));
      }
      return undefined;
    };
    return asked;
  }

  it('lists the production deployments that finished, newest first, with what the project serves', async () => {
    const { cf, adapter } = setup();
    history(cf, [
      row(ids.a),
      row(ids.c),
      row(ids.b, { url: 'not an address' }),
      row('dddddddd-0000-4000-8000-000000000013', { environment: 'preview' }),
      row('eeeeeeee-0000-4000-8000-000000000014', { is_skipped: true }),
      row('ffffffff-0000-4000-8000-000000000015', { latest_stage: { name: 'deploy', status: 'failure' } }),
      row('99999999-0000-4000-8000-000000000016', { latest_stage: { name: 'build', status: 'success' } }),
      { id: 'bad id!' }
    ]);
    const got = await adapter.listDeployments!(TOKEN, target);
    expect(got.live).toMatchObject({ deployId: ids.c, url: 'https://bookshop-4xk.pages.dev/' });
    expect(got.deployments).toEqual([
      { deployId: ids.c, createdAt: '2026-11-12T10:00:00.000Z', url: 'https://cccccccc.bookshop-4xk.pages.dev/' },
      { deployId: ids.b, createdAt: '2026-11-11T10:00:00.000Z', url: null },
      { deployId: ids.a, createdAt: '2026-11-10T10:00:00.000Z', url: 'https://aaaaaaaa.bookshop-4xk.pages.dev/' }
    ]);
    // What the project serves is read after the list, so a deployment that went live meanwhile is the one compared.
    const list = cf.requests.findIndex((r) => r.path === `${base}/deployments?env=production&page=1&per_page=20`);
    expect(list).toBeGreaterThan(-1);
    expect(cf.requests.findLastIndex((r) => r.method === 'GET' && r.path === base)).toBeGreaterThan(list);
    expect(adapter.capabilities.targets.pages).toMatchObject({ rollback: true });
    expect(adapter.capabilities.targets.worker?.rollback).toBeUndefined();
  });

  it('offers none for a Worker, and says a list it cannot read or a project gone', async () => {
    const { cf, adapter } = setup();
    expect(await failure(adapter.listDeployments!(TOKEN, { ...target, kind: 'worker' }))).toMatchObject({ code: 'unsupported-target' });
    expect(
      await failure(adapter.rollbackDeployment!(TOKEN, { ...target, kind: 'worker' }, ids.a, new AbortController().signal))
    ).toMatchObject({ code: 'unsupported-target' });
    history(cf, { not: 'a list' });
    expect(await failure(adapter.listDeployments!(TOKEN, target))).toMatchObject({ code: 'failed' });
    cf.hook = null;
    expect(await failure(adapter.listDeployments!(TOKEN, { ...target, siteId: 'gone' }))).toMatchObject({ code: 'not-found' });
  });

  it('rolls back with one request, and returns the deployment once the project serves it', async () => {
    const { cf, adapter } = setup();
    const asked = history(cf, []);
    expect(await adapter.rollbackDeployment!(TOKEN, target, ids.a, new AbortController().signal)).toMatchObject({
      deployId: ids.a,
      url: 'https://bookshop-4xk.pages.dev/'
    });
    expect(asked).toEqual([ids.a]);
    expect(cf.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual([`${base}/deployments/${ids.a}/rollback`]);
  });

  it('says a refusal as Cloudflare’s definite answer and a deployment gone as one to choose again, sending it once', async () => {
    const { cf, adapter } = setup();
    const asked = history(cf, [], { rollback: () => refusal(400, 8000068, 'Deployment cannot be rolled back'), follows: false });
    expect(await failure(adapter.rollbackDeployment!(TOKEN, target, ids.a, new AbortController().signal))).toMatchObject({
      code: 'failed'
    });
    expect(asked).toEqual([ids.a]);
    history(cf, [], { rollback: () => refusal(404, 8000009, 'Deployment not found'), follows: false });
    expect((await failure(adapter.rollbackDeployment!(TOKEN, target, ids.a, new AbortController().signal))).message).toMatch(
      /no longer has that deployment/
    );
    history(cf, [], { rollback: () => refusal(403, 10000, 'Authentication error'), follows: false });
    expect((await failure(adapter.rollbackDeployment!(TOKEN, target, ids.a, new AbortController().signal))).code).toMatch(
      /auth-rejected|permission-required/
    );
    // One POST for each refusal, none of them sent twice.
    expect(cf.requests.filter((r) => r.method === 'POST').length).toBe(3);
  });

  it('reads what the project serves until it is the deployment rolled back to, without asking again', async () => {
    const { cf, adapter } = setup();
    const asked = history(cf, [], { follows: false });
    const serve = cf.hook!;
    let reads = 0;
    cf.hook = (r) => {
      if (r.method === 'GET' && r.path === base && ++reads === 3) cf.canonical.set('bookshop', ids.a);
      return serve(r);
    };
    expect(await adapter.rollbackDeployment!(TOKEN, target, ids.a, new AbortController().signal)).toMatchObject({ deployId: ids.a });
    expect(reads).toBe(3);
    expect(asked).toEqual([ids.a]);
  });

  it('asks what the project serves after a rollback whose answer did not come, and leaves it unknown when it is not that', async () => {
    const { cf, adapter } = setup();
    // Taken, its answer a server error: it is what the project serves, so it went.
    history(cf, [], { rollback: () => refusal(502, 10013, 'Bad gateway') });
    expect(await adapter.rollbackDeployment!(TOKEN, target, ids.a, new AbortController().signal)).toMatchObject({ deployId: ids.a });
    // A request Cloudflare timed out may have been done as well: taken, it is found, and not sent again.
    const timedOut = history(cf, [], { rollback: () => refusal(408, 10000, 'Request timeout') });
    expect(await adapter.rollbackDeployment!(TOKEN, target, ids.a, new AbortController().signal)).toMatchObject({ deployId: ids.a });
    expect(timedOut).toEqual([ids.a]);
    // Not served after it: unknown, naming the deployment.
    history(cf, [], { rollback: () => refusal(502, 10013, 'Bad gateway'), follows: false });
    const unknown = await failure(adapter.rollbackDeployment!(TOKEN, target, ids.a, new AbortController().signal));
    expect(unknown.code).toBe('outcome-unknown');
    expect(JSON.parse(unknown.serialized).deployId).toBe(ids.a);
    // Taken, but the project serves another after it.
    history(cf, [], { follows: false });
    expect((await failure(adapter.rollbackDeployment!(TOKEN, target, ids.a, new AbortController().signal))).message).toMatch(
      /now serves another/
    );
  });

  it('sends nothing once called off before it asks, and leaves it unknown when called off after', async () => {
    const { cf, adapter } = setup();
    const asked = history(cf, []);
    const stop = new AbortController();
    stop.abort();
    expect(await failure(adapter.rollbackDeployment!(TOKEN, target, ids.a, stop.signal))).toMatchObject({ code: 'cancelled' });
    expect(asked).toEqual([]);
    const later = new AbortController();
    history(cf, [], { rollback: () => (later.abort(), undefined), follows: false });
    const after = await failure(adapter.rollbackDeployment!(TOKEN, target, ids.a, later.signal));
    expect(after.code).toBe('outcome-unknown');
    expect(JSON.parse(after.serialized).deployId).toBe(ids.a);
  });
});

describe('calling off a publish to Cloudflare', () => {
  it('before the deployment is asked for, is cancelled and makes none', async () => {
    const { cf, adapter } = setup();
    const stop = new AbortController();
    stop.abort();
    expect(await failure(deploy(adapter, website(), { signal: stop.signal }).run)).toEqual(
      expect.objectContaining({ code: 'cancelled', message: HOSTING_CANCELLED })
    );
    expect(cf.requests).toEqual([]);

    const later = new AbortController();
    cf.hook = (r) => {
      if (r.path === '/pages/assets/check-missing') later.abort();
      return undefined;
    };
    expect(await failure(deploy(adapter, website(), { signal: later.signal }).run)).toMatchObject({ code: 'cancelled' });

    // Called off while the last rule file is read: the deployment is not asked for.
    const last = new AbortController();
    cf.hook = null;
    const redirects = file('_redirects', '/a /b 301\n', {
      read: async () => {
        last.abort();
        return Buffer.from('/a /b 301\n');
      }
    });
    expect(await failure(deploy(adapter, [file('index.html', 'x'), redirects], { signal: last.signal }).run)).toMatchObject({
      code: 'cancelled'
    });
    // Called off while the first is read: the second is not read at all.
    const first = new AbortController();
    const headers = file('_headers', '/*\n  X-Frame-Options: DENY\n', {
      read: async () => {
        first.abort();
        return Buffer.from('/*\n  X-Frame-Options: DENY\n');
      }
    });
    const second = file('_redirects', '/a /b 301\n');
    expect(await failure(deploy(adapter, [file('index.html', 'y'), headers, second], { signal: first.signal }).run)).toMatchObject({
      code: 'cancelled'
    });
    expect(second.reads).toBe(0);
    expect(cf.deployments).toEqual([]);
    expect(cf.requests.filter(isCreate)).toEqual([]);
  });

  it('settles only once the file being read is read, and sends nothing after', async () => {
    const { cf, adapter } = setup();
    const stop = new AbortController();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let reading!: () => void;
    const readStarted = new Promise<void>((r) => (reading = r));
    const slow = file('media/slow.pdf', 'slow', {
      read: async () => {
        // Its first read lists it; its second is the upload's, held until the test lets it go.
        if (slow.reads > 1) {
          reading();
          await held;
        }
        return Buffer.from('slow');
      }
    });
    let settled = false;
    const index = file('index.html', 'x');
    const run = deploy(adapter, [index, slow], { signal: stop.signal }).run.finally(() => (settled = true));
    const caught = failure(run);
    await readStarted;
    const sent = cf.requests.length;
    stop.abort();
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    expect(settled).toBe(false);
    release();
    expect(await caught).toMatchObject({ code: 'cancelled' });
    expect(cf.requests).toHaveLength(sent);
    // The next file is not read once it was called off: its one read was the listing's.
    expect(index.reads).toBe(1);
    expect(cf.deployments).toEqual([]);
  });

  it('once the deployment is asked for, cannot say whether it went live; one Cloudflare confirmed is kept', async () => {
    const { cf, adapter } = setup();
    // Called off while it is followed.
    const stop = new AbortController();
    cf.stages = [{ name: 'deploy', status: 'active' }];
    cf.hook = (r) => {
      if (isPoll(r)) stop.abort();
      return undefined;
    };
    expect(await failure(deploy(adapter, website(), { signal: stop.signal }).run)).toMatchObject({ code: 'outcome-unknown' });

    // Called off while Cloudflare is making it: the request is cut off by its own signal.
    const late = new AbortController();
    cf.stages = [{ name: 'deploy', status: 'success' }];
    cf.hook = (r) => {
      if (!isCreate(r)) return undefined;
      queueMicrotask(() => late.abort());
      return new Promise<Response>(() => undefined);
    };
    expect(await failure(deploy(adapter, website(), { signal: late.signal }).run)).toMatchObject({ code: 'outcome-unknown' });

    // Confirmed live, its answer read, as the author calls it off: kept.
    const after = new AbortController();
    const live = {
      id: '0b5c9e2a-1f3d-4e6a-8b7c-00000000beef',
      environment: 'production',
      is_skipped: false,
      latest_stage: { name: 'deploy', status: 'success' }
    };
    cf.hook = (r) => {
      if (!isCreate(r)) return undefined;
      const res = envelope(live);
      const json = res.json.bind(res);
      Object.defineProperty(res, 'json', {
        value: async () => {
          const body: unknown = await json();
          after.abort();
          return body;
        }
      });
      return res;
    };
    expect(await deploy(adapter, website(), { signal: after.signal }).run).toEqual({
      deployId: live.id,
      url: 'https://bookshop-4xk.pages.dev/'
    });
    expect(after.signal.aborted).toBe(true);
  });
});

describe('a file changed after the website was checked', () => {
  it('is never uploaded, and the publish fails with nothing deployed', async () => {
    const { cf, adapter } = setup();
    let n = 0;
    const changing = file('index.html', 'first', { read: async () => Buffer.from(n++ === 0 ? 'first' : 'second') });
    expect(await failure(deploy(adapter, [changing]).run)).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('index.html changed after the website was checked')
    });
    expect(cf.requests.filter((r) => r.path === '/pages/assets/upload')).toEqual([]);
    const gone = file('about.html', 'x', {
      read: async () => {
        throw Object.assign(new Error('ENOENT: no such file or directory, open /Users/someone/build/about.html'), { code: 'ENOENT' });
      }
    });
    expect(await failure(deploy(adapter, [gone]).run)).toMatchObject({
      code: 'failed',
      message: 'about.html could not be read after the website was checked, so it was not uploaded.'
    });
    const refused = file('a.html', 'x', {
      read: async () => {
        throw new DeployListError('a.html was swapped for a link, so it was not uploaded.');
      }
    });
    expect(await failure(deploy(adapter, [refused]).run)).toMatchObject({
      code: 'failed',
      message: 'a.html was swapped for a link, so it was not uploaded.'
    });
    expect(cf.deployments).toEqual([]);
  });

  it('on disk, while Cloudflare is asked what it has, fails the publish through deployBuilt', async () => {
    const { cf, adapter } = setup();
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-cloudflare-')));
    dirs.push(root);
    writeFileSync(join(root, 'index.html'), '<h1>Checked</h1>');
    writeFileSync(join(root, '_redirects'), '/a /b 301\n');
    cf.hook = (r) => {
      if (r.path === '/pages/assets/check-missing') writeFileSync(join(root, 'index.html'), `<h1>Swapped</h1>${TOKEN}`);
      return undefined;
    };
    const result = await deployBuilt({
      root,
      adapter,
      token: TOKEN,
      accountId: ACCOUNT,
      siteId: 'bookshop',
      secrets: [],
      signal: new AbortController().signal,
      stage: () => undefined
    });
    expect(result).toEqual({
      ok: false,
      code: 'failed',
      message: 'index.html changed after the website was checked, so it was not uploaded.'
    });
    expect(cf.deployments).toEqual([]);
    expect([...cf.assets.values()].some((a) => a.bytes.includes(TOKEN))).toBe(false);

    // Unchanged, the same website goes live, and deployBuilt keeps the address Cloudflare serves it at.
    cf.hook = null;
    writeFileSync(join(root, 'index.html'), '<h1>Checked</h1>');
    expect(
      await deployBuilt({
        root,
        adapter,
        token: TOKEN,
        accountId: ACCOUNT,
        siteId: 'bookshop',
        secrets: [],
        signal: new AbortController().signal,
        stage: () => undefined
      })
    ).toEqual({
      ok: true,
      outcome: { deployId: '0b5c9e2a-1f3d-4e6a-8b7c-000000000001', url: 'https://bookshop-4xk.pages.dev/' },
      files: 2,
      digest: expect.stringMatching(/^[0-9a-f]{64}$/)
    });
  });
});

describe('the tokens in what Cloudflare says', () => {
  it('are taken out of a refusal that echoes them, the upload tokens given before the last among them', async () => {
    const { cf, adapter } = setup();
    let first = true;
    cf.hook = (r) => {
      if (r.path !== '/pages/assets/upload') return undefined;
      if (first) {
        first = false;
        return refusal(401, 8000013, 'Authorization failed');
      }
      return refusal(400, 8000000, `Bad payload for ${cf.jwts.join(' and ')} and ${TOKEN}`);
    };
    const e = await failure(deploy(adapter, [file('index.html', 'z')]).run);
    expect(e.code).toBe('failed');
    expect(cf.jwts).toHaveLength(2);
    expect(e.message).toContain('Cloudflare said: Bad payload for [secret] and [secret] and [secret]');
    expect(e.serialized).not.toContain(TOKEN);
    for (const jwt of cf.jwts) expect(e.serialized).not.toContain(jwt);
  });
});

describe('a Cloudflare Pages preview (#3882)', () => {
  const target = { accountId: ACCOUNT, kind: 'pages' as const, siteId: 'bookshop' };

  it('goes up on a branch of its own, at its own address, and leaves what the live site serves as it was', async () => {
    const { cf, adapter } = setup();
    const live = await deploy(adapter, website()).run;
    const made = await deploy(adapter, website(), { preview: true }).run;
    expect(made.deployId).not.toBe(live.deployId);
    expect(made.url).toBe(`https://${made.deployId.slice(0, 8)}.preview.pages.dev/`);
    expect(cf.deployments.map((d) => d.branch)).toEqual([undefined, PAGES_PREVIEW_BRANCH]);
    expect(await adapter.liveDeployment(TOKEN, target)).toMatchObject({ deployId: live.deployId, url: live.url });
  });

  it('says a preview Cloudflare put up as the live site is live, never a preview', async () => {
    const { cf, adapter } = setup();
    // Cloudflare's production branch, as it read the branch the preview went up on.
    cf.previewEnvironment = 'production';
    const e = await deploy(adapter, website(), { preview: true }).run.then(
      () => null,
      (err: unknown) => err as HostingError
    );
    expect(e).toBeInstanceOf(HostingError);
    expect(e!.code).toBe('failed');
    expect(e!.live).toBe(true);
  });

  it('is never made with a password check, which is the live site’s', async () => {
    const { cf, adapter } = setup();
    expect((await failure(deploy(adapter, website(), { preview: true, passwordGate: true }).run)).code).toBe('unsupported-target');
    expect(cf.requests.filter(isCreate)).toHaveLength(0);
  });

  it('is never made in a project whose live site is deployed from the preview’s own branch', async () => {
    const { cf, adapter } = setup();
    cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: 'bookshop-4xk.pages.dev', productionBranch: PAGES_PREVIEW_BRANCH }]);
    expect((await failure(deploy(adapter, website(), { preview: true }).run)).code).toBe('unsupported-target');
    expect(cf.requests.filter(isCreate)).toHaveLength(0);
    expect(cf.deployments).toEqual([]);
  });

  it('is removed by its ID, once, and the live site’s deployment never is', async () => {
    const { cf, adapter } = setup();
    const live = await deploy(adapter, website()).run;
    const made = await deploy(adapter, website(), { preview: true }).run;
    await adapter.discardPreview!(TOKEN, target, made.deployId);
    const deletes = cf.requests.filter((r) => r.method === 'DELETE');
    expect(deletes.map((r) => r.path)).toEqual([`/accounts/${ACCOUNT}/pages/projects/bookshop/deployments/${made.deployId}?force=true`]);
    expect(cf.deployments.map((d) => d.id)).toEqual([live.deployId]);
    // Gone already: done.
    await adapter.discardPreview!(TOKEN, target, made.deployId);
    expect(cf.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);
    expect((await failure(adapter.discardPreview!(TOKEN, target, live.deployId))).code).toBe('failed');
    // Refused before Cloudflare is asked to remove it.
    expect(cf.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1);
    expect(cf.deployments.map((d) => d.id)).toEqual([live.deployId]);
  });

  it('says it can make previews of a Pages project, and not of a Worker', () => {
    const { adapter } = setup();
    expect(adapter.capabilities.targets.pages?.previews).toBe(true);
    expect(adapter.capabilities.targets.worker?.previews).toBeUndefined();
  });
});

describe('the keys worked out on the task threads (#4286)', () => {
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

  it('is wrangler’s key, hashed a piece at a time, whatever the file’s size', () => {
    const whole = (bytes: Buffer, ext: string) => bytesToHex(blake3(Buffer.from(bytes.toString('base64') + ext, 'utf8'))).slice(0, 32);
    // Each side of where one piece of the file ends and the next begins.
    for (const size of [0, 1, 2, 3, 4, 196_607, 196_608, 196_609, 393_215, 393_216, 393_217, 1_000_003]) {
      const bytes = randomBytes(size);
      expect(assetKey(bytes, 'media/clip.Ünï'), String(size)).toBe(whole(bytes, 'Ünï'));
    }
  });

  it('publishes the same website under the same keys, each worked out on a thread, the files’ own bytes left as they are', async () => {
    const plain = setup();
    await deploy(plain.adapter, website()).run;
    const { run, asked, unanswered } = threads();
    const { cf, adapter } = setup({ threads: run });
    // A file whose bytes span a buffer of their own, which a thread could take from it if it were moved there.
    const own = Buffer.from(new Uint8Array(2 * MB).fill(7).buffer);
    const big = file('media/big.bin', own, { read: async () => own });
    await deploy(plain.adapter, [...website(), big]).run;
    await deploy(adapter, [...website(), big]).run;
    expect([...cf.assets.keys()].sort()).toEqual([...plain.cf.assets.keys()].sort());
    expect(own.byteLength).toBe(2 * MB);
    expect(own.every((b) => b === 7)).toBe(true);
    // Sent as they were hashed.
    expect(cf.assets.get(assetKey(own, 'media/big.bin'))?.bytes.equals(own)).toBe(true);
    for (const f of website())
      if (!f.path.startsWith('_')) expect((await f.read()).equals(cf.assets.get(assetKey(await f.read(), f.path))!.bytes)).toBe(true);
    // Each asset's key as it is listed, and again for each one sent; none worked out here.
    const listed = website().length - 2 + 1;
    expect(asked.filter((t) => t === 'cloudflare-asset-key')).toHaveLength(listed + cf.assets.size);
    expect(unanswered).toEqual([]);
    expect(asked.every((t) => t === 'cloudflare-asset-key')).toBe(true);
  });

  it('sends the bytes its key was worked out from, though the buffer read changes once they are handed to a thread', async () => {
    const { run, unanswered } = threads();
    const retained = Buffer.from('body{color:red}');
    const css = file('style.css', retained, { read: async () => retained });
    let cssReads = 0;
    const { cf, adapter } = setup({
      // The buffer read is overwritten just after its copy goes to the thread, on the upload's read (its second).
      threads: (task, r) =>
        run(task, {
          ...r,
          prepare: async (signal) => {
            const input = await r.prepare(signal);
            if ((input.value as { ext: string }).ext === 'css' && ++cssReads === 2) retained.fill(0x20);
            return input;
          }
        })
    });
    await deploy(adapter, [file('index.html', 'x'), css]).run;
    expect(cssReads).toBe(2);
    expect(cf.assets.get(assetKey(Buffer.from('body{color:red}'), 'style.css'))?.bytes.toString()).toBe('body{color:red}');
    expect(unanswered).toEqual([]);
  });

  it('works a key out here when the threads would not take it, and is cancelled while one is worked out', async () => {
    const plain = setup();
    await deploy(plain.adapter, website()).run;
    const refusing = setup({ threads: () => Promise.reject(new ThreadTaskError('queue-full', 'busy')) });
    await deploy(refusing.adapter, website()).run;
    expect([...refusing.cf.assets.keys()].sort()).toEqual([...plain.cf.assets.keys()].sort());

    // The app quitting stops the threads: the publish fails rather than hashing every file here.
    const stopped = setup({ threads: () => Promise.reject(new ThreadTaskError('stopped', 'stopped')) });
    expect((await failure(deploy(stopped.adapter, website()).run)).code).toBe('failed');
    expect(stopped.cf.requests.filter((r) => r.path.includes('/assets/'))).toEqual([]);

    const stop = new AbortController();
    const cancelled = setup({
      threads: (_task, r) => {
        stop.abort();
        return Promise.reject(r.signal!.reason);
      }
    });
    expect(await failure(deploy(cancelled.adapter, website(), { signal: stop.signal }).run)).toMatchObject({ code: 'cancelled' });
    expect(cancelled.cf.requests.filter((r) => r.path.includes('/assets/'))).toEqual([]);
    expect(cancelled.cf.deployments).toEqual([]);
  });
});

describe('a named destination at a Pages alias (#4559)', () => {
  const target = { accountId: ACCOUNT, kind: 'pages' as const, siteId: 'bookshop' };
  const alias = (name: string, refuse: (facts: { productionBranch: string | null }) => string | null = () => null) => ({
    name,
    seen: [] as unknown[],
    check(facts: { productionBranch: string | null }) {
      this.seen.push(facts);
      return refuse(facts);
    }
  });

  it('goes up on its own branch, at the alias Cloudflare serves it at, and leaves the live site as it was', async () => {
    const { cf, adapter } = setup();
    const live = await deploy(adapter, website()).run;
    const a = alias('staging');
    const made = await deploy(adapter, website(), { preview: true, alias: a }).run;
    expect(made.url).toBe('https://staging.bookshop-4xk.pages.dev/');
    expect(cf.deployments.map((d) => d.branch)).toEqual([undefined, 'staging']);
    expect(await adapter.liveDeployment(TOKEN, target)).toMatchObject({ deployId: live.deployId });
    // Checked against the branch Cloudflare deploys the live site from, as it said just before the upload, and again
    // just before the deployment was made.
    expect(a.seen).toEqual([expect.objectContaining({ productionBranch: 'main' }), expect.objectContaining({ productionBranch: 'main' })]);
  });

  it('sends nothing when the guard refuses what Cloudflare says, such as an alias that is the production branch', async () => {
    const { cf, adapter } = setup();
    cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: 'bookshop-4xk.pages.dev', productionBranch: 'staging' }]);
    const a = alias('staging', (f) => (f.productionBranch === 'staging' ? 'It would replace Production.' : null));
    const e = await failure(deploy(adapter, website(), { preview: true, alias: a }).run);
    expect(e.code).toBe('conflict');
    expect(e.message).toMatch(/It would replace Production\. Nothing was published\./);
    expect(cf.requests.filter(isCreate)).toHaveLength(0);
    expect(cf.deployments).toEqual([]);
  });

  it('is said to be live nowhere when Cloudflare put it up as the live site', async () => {
    const { cf, adapter } = setup();
    cf.previewEnvironment = 'production';
    const e = await deploy(adapter, website(), { preview: true, alias: alias('staging') }).run.then(
      () => null,
      (err: unknown) => err as HostingError
    );
    expect(e?.code).toBe('failed');
    expect(e?.live).toBe(true);
  });

  it('is left unknown when Cloudflare doesn’t say it serves it at the alias', async () => {
    const { cf, adapter } = setup();
    cf.branchAliases = false;
    // Without the alias listed, the branch Cloudflare says it deployed is the alias it serves it at.
    expect((await deploy(adapter, website(), { preview: true, alias: alias('staging') }).run).url).toBe(
      'https://staging.bookshop-4xk.pages.dev/'
    );
    const fake = setup();
    fake.cf.branchAliases = false;
    const real = fake.cf.fetch;
    // A reply naming another branch than the one sent: not this destination's.
    fake.cf.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const r = await real(input, init);
      if (!String(input).includes('/deployments')) return r;
      const body = (await r.clone().json()) as { result?: { deployment_trigger?: { metadata: { branch: string } } } };
      if (!body.result?.deployment_trigger) return r;
      body.result.deployment_trigger.metadata.branch = 'other';
      return new Response(JSON.stringify(body), { status: r.status, headers: r.headers });
    }) as typeof fetch;
    const adapter2 = createCloudflareAdapter({ fetch: fake.cf.fetch, now: fake.time.now, sleep: fake.time.sleep });
    expect((await failure(deploy(adapter2, website(), { preview: true, alias: alias('staging') }).run)).code).toBe('outcome-unknown');
  });

  it('is left unknown when Cloudflare lists only other addresses for it, whatever branch it names', async () => {
    const { cf, adapter } = setup();
    cf.aliasesReply = ['https://other.bookshop-4xk.pages.dev'];
    expect((await failure(deploy(adapter, website(), { preview: true, alias: alias('staging') }).run)).code).toBe('outcome-unknown');
  });

  it('reads the project again after the upload, and makes nothing once its production branch is the alias', async () => {
    const { cf, adapter } = setup();
    cf.hook = (r) => {
      if (r.path === '/pages/assets/upload')
        cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: 'bookshop-4xk.pages.dev', productionBranch: 'staging' }]);
      return undefined;
    };
    const a = alias('staging', (f) => (f.productionBranch === 'staging' ? 'It would replace Production.' : null));
    const e = await failure(deploy(adapter, website(), { preview: true, alias: a }).run);
    expect(e.code).toBe('conflict');
    expect(a.seen).toEqual([
      expect.objectContaining({ productionBranch: 'main' }),
      expect.objectContaining({ productionBranch: 'staging' })
    ]);
    expect(cf.requests.filter(isCreate)).toHaveLength(0);
  });

  it('is made in a project whose live site is deployed from the preview branch, which no alias meets', async () => {
    const { cf, adapter } = setup();
    cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: 'bookshop-4xk.pages.dev', productionBranch: PAGES_PREVIEW_BRANCH }]);
    expect((await deploy(adapter, website(), { preview: true, alias: alias('staging') }).run).url).toBe(
      'https://staging.bookshop-4xk.pages.dev/'
    );
  });

  it('asks a destination’s project of its own what it deploys from, and makes nothing when that is refused', async () => {
    const { cf, adapter } = setup();
    const seen: unknown[] = [];
    const e = await failure(deploy(adapter, website(), { destinationCheck: (f) => (seen.push(f), 'It deploys from Git.') }).run);
    expect(e.code).toBe('conflict');
    expect(seen).toEqual([{ productionBranch: 'main', repoUrl: null }]);
    expect(cf.requests.filter(isCreate)).toHaveLength(0);
    // Let through, it is asked again with the project read after the upload.
    const again: unknown[] = [];
    await deploy(adapter, website(), { destinationCheck: (f) => (again.push(f), null) }).run;
    expect(again).toHaveLength(2);
  });
});
