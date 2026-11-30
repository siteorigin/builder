/**
 * Publishing straight to Cloudflare Pages (#2494), against a fake of Cloudflare's API (fake-cloudflare.ts) and no
 * network: the token is checked and the accounts it may use Pages in are found, across pages of them; projects are
 * listed and made under a name Cloudflare accepts; a website goes up by Direct Upload, sending only the files
 * Cloudflare is missing, with `_headers` and `_redirects` beside the manifest, and is followed until it is live at the
 * project's address. Refusals, a busy or unreachable Cloudflare, cancellation at each step and a file changed after it
 * was checked each end the way the hosting contract (provider.ts) says, and neither the token nor an upload token is
 * ever in what the author is told.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetKey, BUCKET_FILES, contentTypeOf, createCloudflarePagesAdapter, DEPLOY_WAIT_MS, MAX_PAGES, pagesProjectName } from '../../src/main/hosting/cloudflare';
import { DeployListError, deployBuilt } from '../../src/main/hosting/publish';
import { HostingError, type DeployFile, type DeployRequest } from '../../src/main/hosting/provider';
import { publicHttpsUrl } from '../../src/main/hosting/binding';
import { HOSTING_CANCELLED } from '@shared/hosting';
import { envelope, fakeCloudflare, refusal, uploadToken } from './fake-cloudflare';

const TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';
const OTHER = '023e105f4ecef8ad9ca31a8372d0c353';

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
function setup() {
  const time = clock();
  const cf = fakeCloudflare({ token: TOKEN, now: time.now });
  cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
  cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: 'bookshop-4xk.pages.dev' }]);
  const adapter = createCloudflarePagesAdapter({ fetch: cf.fetch, now: time.now, sleep: time.sleep });
  return { cf, adapter, time };
}

/** A file of a built website, held in memory as deployManifest lists one. */
function file(path: string, content: string | Buffer, opts: { read?: () => Promise<Buffer>; size?: number } = {}): DeployFile & { reads: number } {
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
  const run = adapter.deployFiles(TOKEN, { accountId: ACCOUNT, siteId: 'bookshop', files, signal: new AbortController().signal, onProgress: (d, t) => progress.push([d, t]), ...opts });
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
  return { code: h.code, message: h.message, serialized: JSON.stringify({ ...h, message: h.message, stack: h.stack }) };
}

describe('the key Cloudflare keeps a file under', () => {
  it('is wrangler’s: BLAKE3 of the bytes in base64 and the extension, 32 hex characters', () => {
    // The published BLAKE3 digest of nothing at all: an empty file with no extension.
    expect(assetKey(Buffer.alloc(0), 'LICENSE')).toBe('af1349b9f5f9a1a6a0404dea36dcc949');
    // As wrangler's extname takes it, a name that starts with a dot has no extension.
    expect(assetKey(Buffer.alloc(0), '.well-known/.htaccess')).toBe('af1349b9f5f9a1a6a0404dea36dcc949');
    expect(assetKey(Buffer.from('a'), 'a.html')).toMatch(/^[0-9a-f]{32}$/);
    expect(assetKey(Buffer.from('a'), 'a.html')).not.toBe(assetKey(Buffer.from('a'), 'a.htm'));
    expect(assetKey(Buffer.from('a'), 'x/a.html')).toBe(assetKey(Buffer.from('a'), 'y/b.html'));
  });

  it('serves each file as its type, and an unknown one as bytes', () => {
    expect(contentTypeOf('index.html')).toBe('text/html');
    expect(contentTypeOf('sitemap.xml')).toBe('application/xml');
    expect(contentTypeOf('llms.txt')).toBe('text/plain');
    expect(contentTypeOf('_app/x.JS')).toBe('application/javascript');
    expect(contentTypeOf('fonts/a.woff2')).toBe('font/woff2');
    expect(contentTypeOf('docs/brochure.pdf')).toBe('application/pdf');
    expect(contentTypeOf('CNAME')).toBe('application/octet-stream');
  });
});

describe('connecting a Cloudflare API token', () => {
  it('finds the one account a token reaches, sending the token only to Cloudflare’s API as a bearer', async () => {
    const { cf, adapter } = setup();
    expect(await adapter.verifyToken(TOKEN)).toEqual({ accounts: [{ id: ACCOUNT, name: 'Bookshop Ltd' }] });
    expect(cf.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /accounts?page=1&per_page=50', `GET /accounts/${ACCOUNT}/pages/projects?page=1&per_page=1`]);
    expect(cf.requests.every((r) => r.auth === TOKEN && !r.path.includes(TOKEN))).toBe(true);
  });

  it('offers every account of a token that spans several, across pages, and leaves out one it may not use Pages in', async () => {
    const { cf, adapter } = setup();
    cf.pageCap = 2;
    cf.accounts.push({ id: OTHER, name: 'Agency' }, { id: 'b'.repeat(32), name: 'Read-only client' }, { id: 'c'.repeat(32), name: '' });
    cf.denied.add('b'.repeat(32));
    expect(await adapter.verifyToken(TOKEN)).toEqual({
      accounts: [
        { id: ACCOUNT, name: 'Bookshop Ltd' },
        { id: OTHER, name: 'Agency' },
        { id: 'c'.repeat(32), name: 'c'.repeat(32) }
      ]
    });
    expect(cf.requests.filter((r) => r.path.startsWith('/accounts?')).map((r) => r.path)).toEqual(['/accounts?page=1&per_page=50', '/accounts?page=2&per_page=50']);
  });

  it('refuses a token Cloudflare does not accept, one that reaches no account, and one with no Pages permission anywhere', async () => {
    const { cf, adapter } = setup();
    const refused = await failure(adapter.verifyToken('cfut_wrong_token_9xY2kL4mN6pQ8rS0tU'));
    expect(refused).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('mistyped, rolled or expired') });

    cf.hook = (r) => (r.path.startsWith('/accounts?') ? refusal(401, 10000, 'Authentication error') : undefined);
    expect(await failure(adapter.verifyToken(TOKEN))).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('mistyped, rolled or expired') });

    cf.hook = null;
    cf.denied.add(ACCOUNT);
    expect(await failure(adapter.verifyToken(TOKEN))).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('Account › Cloudflare Pages › Edit') });

    cf.accounts.splice(0);
    expect(await failure(adapter.verifyToken(TOKEN))).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('does not reach any account') });
  });

  it('says Cloudflare could not be reached, or is limiting requests, without the token, after trying again', async () => {
    const { cf, adapter, time } = setup();
    cf.hook = () => {
      throw new TypeError(`fetch failed: connect ECONNREFUSED (Authorization: Bearer ${TOKEN})`);
    };
    const offline = await failure(adapter.verifyToken(TOKEN));
    expect(offline).toMatchObject({ code: 'failed', message: 'Cloudflare could not be reached. Check the internet connection, then try again.' });
    expect(cf.requests).toHaveLength(3);
    expect(time.c.slept).toEqual([1000, 2000]);

    cf.requests.splice(0);
    time.c.slept.splice(0);
    cf.hook = () => refusal(429, 971, `Please wait and consider throttling your request speed (token ${TOKEN})`, { 'retry-after': '120' });
    const limited = await failure(adapter.verifyToken(TOKEN));
    expect(limited).toMatchObject({ code: 'failed', message: expect.stringContaining('limiting requests') });
    // Cloudflare asked for longer than is waited: it is not asked again before then.
    expect(cf.requests).toHaveLength(1);
    expect(time.c.slept).toEqual([]);
    for (const e of [offline, limited]) expect(e.serialized).not.toContain(TOKEN);
  });

  it('refuses a list that never ends, or repeats a page, rather than offering part of it', async () => {
    const { cf, adapter } = setup();
    cf.hook = (r) => (r.path.startsWith('/accounts?') ? envelope([{ id: `${r.path.length}`.padEnd(32, 'e'), name: 'Loop' }], { page: 1, per_page: 50, total_pages: 10_000 }) : undefined);
    expect(await failure(adapter.verifyToken(TOKEN))).toMatchObject({ code: 'failed', message: expect.stringContaining('Cloudflare sent the same page') });
    let n = 0;
    cf.hook = (r) => (r.path.startsWith('/accounts?') ? envelope([{ id: `${++n}`.padStart(32, 'f'), name: 'Many' }], { per_page: 1, total_pages: 10_000 }) : undefined);
    expect(await failure(adapter.verifyToken(TOKEN))).toMatchObject({ code: 'failed', message: expect.stringContaining('more Cloudflare accounts than can be listed') });
    expect(n).toBe(MAX_PAGES);
  });
});

describe('Cloudflare Pages projects', () => {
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
        { id: 'bookshop', name: 'bookshop', accountId: ACCOUNT, url: 'https://bookshop-4xk.pages.dev/' },
        { id: 'bookshop-blog', name: 'bookshop-blog', accountId: ACCOUNT, url: 'https://bookshop-blog.pages.dev/' }
      ]
    });
    // As the controller keeps and shows an address: a public HTTPS one, written as a URL writes it.
    expect(listed.sites.every((s) => publicHttpsUrl(s.url))).toBe(true);
  });

  it('makes a project under a name Cloudflare accepts, served at the address Cloudflare gives it', async () => {
    const { cf, adapter } = setup();
    expect(pagesProjectName('  Bookshop Café & Co!  ')).toBe('bookshop-cafe-co');
    expect(pagesProjectName(`${'a'.repeat(57)} b`)).toBe('a'.repeat(57));
    expect(pagesProjectName('¡¿!')).toBe('');
    expect(await adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'Bookshop Café & Co!' })).toEqual({ id: 'bookshop-cafe-co', name: 'bookshop-cafe-co', accountId: ACCOUNT, url: 'https://bookshop-cafe-co-7qx.pages.dev/' });
    expect(cf.requests.at(-1)).toMatchObject({ method: 'POST', path: `/accounts/${ACCOUNT}/pages/projects`, auth: TOKEN, json: { name: 'bookshop-cafe-co', production_branch: 'main' } });

    const before = cf.requests.length;
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: '¡¿!' }))).toMatchObject({ code: 'invalid' });
    expect(cf.requests).toHaveLength(before);
  });

  it('says a name is taken, the token cannot make projects, or Cloudflare may have made it without saying', async () => {
    const { cf, adapter } = setup();
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'Bookshop' }))).toEqual(expect.objectContaining({ code: 'invalid', message: expect.stringContaining('already has a Pages project named bookshop') }));
    cf.denied.add(ACCOUNT);
    expect(await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'New shop' }))).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('permission to create Cloudflare Pages projects') });
    cf.denied.clear();
    cf.hook = (r) => {
      if (r.method === 'POST') throw new TypeError('socket hang up');
      return undefined;
    };
    const lost = await failure(adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'New shop' }));
    expect(lost).toMatchObject({ code: 'failed', message: expect.stringContaining('Refresh the list of projects') });
    // Making a project is never asked twice.
    expect(cf.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/pages/projects')).length).toBe(3);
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
    const outcome = await run;
    expect(outcome).toEqual({ deployId: '0b5c9e2a-1f3d-4e6a-8b7c-000000000001', url: 'https://bookshop-4xk.pages.dev/' });

    const [made] = cf.deployments;
    const assets = files.filter((f) => !f.path.startsWith('_h') && !f.path.startsWith('_r'));
    expect(Object.keys(made.manifest).sort()).toEqual(assets.map((f) => `/${f.path}`).sort());
    expect(made.manifest['/images/logo.png']).toBe(made.manifest['/images/copy/logo.png']);
    // The rules go as parts of their own, byte for byte, and the deployment is the production branch's (no branch named).
    expect(made.parts).toEqual({ _headers: '/_app/immutable/*\n  Cache-Control: public, max-age=31536000, immutable\n', _redirects: '/old-page /about/ 301\n' });
    expect(made.fields).toEqual(['manifest', '_headers', '_redirects']);

    // Each missing file once, with its type; the stylesheet Cloudflare had, never.
    const uploads = cf.requests.filter((r) => r.path === '/pages/assets/upload').flatMap((r) => r.json as { key: string; metadata: { contentType: string } }[]);
    expect(uploads.map((u) => u.key).sort()).toEqual([...new Set(assets.filter((f) => f !== css).map((f) => made.manifest[`/${f.path}`]))].sort());
    expect(uploads.find((u) => u.key === made.manifest['/index.html'])?.metadata.contentType).toBe('text/html');
    expect(cf.assets.get(made.manifest['/llms.txt'])?.bytes.toString()).toBe('# Bookshop\n');

    // The upload token is for the files; the API token for the project and the deployment, and neither elsewhere.
    for (const r of cf.requests) expect(r.auth).toBe(r.path.startsWith('/pages/assets/') ? cf.jwts[0] : TOKEN);
    expect(cf.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /accounts/9a7806061c88ada191ed06f989cc3dac/pages/projects/bookshop',
      'GET /accounts/9a7806061c88ada191ed06f989cc3dac/pages/projects/bookshop/upload-token',
      'POST /pages/assets/check-missing',
      'POST /pages/assets/upload',
      'POST /pages/assets/upsert-hashes',
      'POST /accounts/9a7806061c88ada191ed06f989cc3dac/pages/projects/bookshop/deployments'
    ]);
    // Every path counts, the copy of the logo too; the rules once the deployment is taken.
    expect(progress[0]).toEqual([1, 12]);
    expect(progress.at(-1)).toEqual([12, 12]);
    expect(progress.every(([d], i) => i === 0 || d >= progress[i - 1][0])).toBe(true);
    expect(upsertedAll(cf, made.manifest)).toBe(true);
  });

  it('sends no file again when Cloudflare has them all, and splits a large upload into batches', async () => {
    const { cf, adapter } = setup();
    await deploy(adapter, website()).run;
    const sent = cf.requests.filter((r) => r.path === '/pages/assets/upload').length;
    await deploy(adapter, website()).run;
    expect(cf.requests.filter((r) => r.path === '/pages/assets/upload').length).toBe(sent);
    expect(cf.deployments).toHaveLength(2);

    const many = Array.from({ length: BUCKET_FILES + 5 }, (_, i) => file(`posts/${i}/index.html`, `<p>Post ${i}</p>`));
    const before = cf.requests.length;
    await deploy(adapter, many).run;
    const batches = cf.requests.slice(before).filter((r) => r.path === '/pages/assets/upload');
    expect(batches.map((r) => (r.json as unknown[]).length).sort((a, b) => a - b)).toEqual([5, BUCKET_FILES]);
  });

  it('refuses a file too large for Cloudflare Pages, and server code, before anything is uploaded', async () => {
    const { cf, adapter } = setup();
    const big = file('video/tour.mp4', 'x', { size: 26 * 1024 * 1024 });
    expect(await failure(deploy(adapter, [file('index.html', 'hi'), big]).run)).toMatchObject({ code: 'failed', message: expect.stringContaining('video/tour.mp4 is larger than 25 MB') });
    expect(big.reads).toBe(0);
    expect(await failure(deploy(adapter, [file('index.html', 'hi'), file('_worker.js', 'export default {}')]).run)).toMatchObject({ code: 'unsupported-target', message: expect.stringContaining('_worker.js') });
    expect(await failure(deploy(adapter, [file('index.html', 'hi'), file('_routes.json', '{}')]).run)).toMatchObject({ code: 'unsupported-target' });
    expect(cf.requests.some((r) => r.path.startsWith('/pages/assets/'))).toBe(false);
    expect(cf.deployments).toEqual([]);
  });

  it('refuses two different files Cloudflare would keep under one key', async () => {
    const { cf, adapter } = setup();
    // base64("abc") is "YWJj": with no extension, the same as an empty file whose extension is "YWJj".
    expect(await failure(deploy(adapter, [file('abc', 'abc'), file('empty.YWJj', '')]).run)).toMatchObject({ code: 'failed', message: expect.stringContaining('cannot be told apart') });
    expect(cf.deployments).toEqual([]);
  });

  it('says a project that is gone, a token without the Pages permission, and an upload token refused twice', async () => {
    const { cf, adapter } = setup();
    expect(await failure(adapter.deployFiles(TOKEN, { accountId: ACCOUNT, siteId: 'gone-shop', files: website(), signal: new AbortController().signal }))).toMatchObject({ code: 'not-found', message: expect.stringContaining('no Pages project named gone-shop') });
    cf.hook = (r) => (r.path.endsWith('/upload-token') ? refusal(403, 10000, 'Authentication error') : undefined);
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('Account › Cloudflare Pages › Edit') });
    cf.hook = (r) => (r.path === '/pages/assets/check-missing' ? refusal(401, 8000013, `Authorization failed for ${r.auth}`) : undefined);
    const refused = await failure(deploy(adapter, website()).run);
    expect(refused.code).toBe('auth-rejected');
    for (const jwt of cf.jwts) expect(refused.serialized).not.toContain(jwt);
    expect(cf.deployments).toEqual([]);
  });

  it('renews the upload token when it is about to run out, and when Cloudflare refuses it', async () => {
    const { cf, adapter, time } = setup();
    // The upload token has 50 seconds left by the time the files go: a new one is asked for first.
    cf.hook = (r) => {
      if (r.path === '/pages/assets/check-missing') time.c.t += 250_000;
      return undefined;
    };
    await deploy(adapter, [file('index.html', 'a')]).run;
    const first = cf.requests.filter((r) => r.path.startsWith('/pages/assets/'));
    expect(first.map((r) => [r.path, r.auth])).toEqual([
      ['/pages/assets/check-missing', cf.jwts[0]],
      ['/pages/assets/upload', cf.jwts[1]],
      ['/pages/assets/upsert-hashes', cf.jwts[1]]
    ]);
    let refusedOnce = false;
    cf.hook = (r) => {
      if (r.path !== '/pages/assets/upload' || refusedOnce) return undefined;
      refusedOnce = true;
      return refusal(401, 8000013, 'Authorization failed');
    };
    time.c.t += 1000;
    await deploy(adapter, [file('index.html', 'b')]).run;
    const uploads = cf.requests.filter((r) => r.path === '/pages/assets/upload');
    expect(uploads.at(-1)!.auth).toBe(cf.jwts.at(-1));
    expect(uploads.at(-2)!.auth).not.toBe(cf.jwts.at(-1));
  });

  it('waits out a busy Cloudflare while uploading, as long as it asks, and fails once it asks for longer', async () => {
    const { cf, adapter, time } = setup();
    let busy = 2;
    cf.hook = (r) => (r.path === '/pages/assets/upload' && busy-- > 0 ? refusal(429, 971, 'Too many requests', { 'retry-after': '3' }) : undefined);
    await deploy(adapter, [file('index.html', 'a')]).run;
    expect(time.c.slept).toEqual([3000, 3000]);
    cf.hook = (r) => (r.path === '/pages/assets/upload' ? refusal(503, 10013, 'Service unavailable') : undefined);
    expect(await failure(deploy(adapter, [file('index.html', 'c')]).run)).toMatchObject({ code: 'failed', message: expect.stringContaining('answered 503') });
    expect(cf.deployments).toHaveLength(1);
  });
});

describe('following a deployment until it is live', () => {
  it('waits while Cloudflare queues and deploys it', async () => {
    const { cf, adapter } = setup();
    cf.stages = [
      { name: 'queued', status: 'active' },
      { name: 'initialize', status: 'success' },
      { name: 'deploy', status: 'active' },
      { name: 'deploy', status: 'success' }
    ];
    expect(await deploy(adapter, website()).run).toMatchObject({ url: 'https://bookshop-4xk.pages.dev/' });
    expect(cf.requests.filter((r) => /\/deployments\/[^/]+$/.test(r.path)).length).toBe(3);
  });

  it('fails when Cloudflare says the deployment failed, and when it went up only as a preview', async () => {
    const { cf, adapter } = setup();
    cf.stages = [
      { name: 'deploy', status: 'active' },
      { name: 'deploy', status: 'failure' }
    ];
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({ code: 'failed', message: expect.stringContaining('still serves the version before') });
    cf.stages = [{ name: 'deploy', status: 'success' }];
    cf.environment = 'preview';
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({ code: 'failed', message: expect.stringContaining('as a preview') });
  });

  it('cannot tell whether it went live when the deployment’s answer is lost, takes too long, or is cut off', async () => {
    const { cf, adapter } = setup();
    cf.hook = (r) => {
      if (r.path.endsWith('/deployments') && r.method === 'POST') throw new TypeError('socket hang up');
      return undefined;
    };
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({ code: 'outcome-unknown' });
    cf.hook = (r) => (r.path.endsWith('/deployments') && r.method === 'POST' ? refusal(502, 0, 'Bad gateway') : undefined);
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({ code: 'outcome-unknown' });
    // Asked for once each time: a deployment is never asked for again after no answer.
    expect(cf.requests.filter((r) => r.path.endsWith('/deployments') && r.method === 'POST')).toHaveLength(2);

    cf.hook = null;
    cf.stages = [{ name: 'deploy', status: 'active' }];
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({ code: 'outcome-unknown', message: expect.stringContaining('took too long') });
    expect(cf.requests.filter((r) => /\/deployments\/[^/]+$/.test(r.path)).length).toBeLessThanOrEqual(DEPLOY_WAIT_MS / 1500 + 1);

    cf.hook = (r) => (/\/deployments\/[^/]+$/.test(r.path) ? refusal(403, 10000, 'Authentication error') : undefined);
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({ code: 'outcome-unknown' });
  });

  it('fails without a deployment when Cloudflare refuses it outright', async () => {
    const { cf, adapter } = setup();
    cf.hook = (r) => (r.path.endsWith('/deployments') && r.method === 'POST' ? refusal(400, 8000096, 'Invalid _redirects configuration: line 1') : undefined);
    expect(await failure(deploy(adapter, website()).run)).toMatchObject({ code: 'failed', message: 'Cloudflare refused to publish to Cloudflare Pages. Cloudflare said: Invalid _redirects configuration: line 1' });
  });
});

describe('calling off a publish to Cloudflare', () => {
  it('before the deployment is asked for, is cancelled and makes none', async () => {
    const { cf, adapter } = setup();
    const stop = new AbortController();
    stop.abort();
    expect(await failure(deploy(adapter, website(), { signal: stop.signal }).run)).toEqual(expect.objectContaining({ code: 'cancelled', message: HOSTING_CANCELLED }));
    expect(cf.requests).toEqual([]);

    const later = new AbortController();
    cf.hook = (r) => {
      if (r.path === '/pages/assets/check-missing') later.abort();
      return undefined;
    };
    expect(await failure(deploy(adapter, website(), { signal: later.signal }).run)).toMatchObject({ code: 'cancelled' });
    expect(cf.deployments).toEqual([]);
  });

  it('settles only once no batch is still reading a file or waiting on Cloudflare', async () => {
    const { cf, adapter } = setup();
    const stop = new AbortController();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let reading!: () => void;
    const readStarted = new Promise<void>((r) => (reading = r));
    // Three batches go at once: one waits on Cloudflare until called off, one is mid-read of a slow file.
    const big = (n: number) => file(`media/${n}.pdf`, Buffer.alloc(13 * 1024 * 1024, n));
    const slow = file('media/slow.pdf', Buffer.alloc(13 * 1024 * 1024, 9), {
      read: async () => {
        if (slow.reads > 1) {
          reading();
          await held;
        }
        return Buffer.alloc(13 * 1024 * 1024, 9);
      }
    });
    cf.hook = (r) => {
      if (r.path !== '/pages/assets/upload') return undefined;
      return new Promise<Response>((_, reject) => r.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
    };
    let settled = false;
    const run = deploy(adapter, [big(1), big(2), slow], { signal: stop.signal }).run.finally(() => (settled = true));
    await readStarted;
    stop.abort();
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    release();
    expect(await failure(run)).toMatchObject({ code: 'cancelled' });
    expect(cf.deployments).toEqual([]);
  });

  it('once the deployment is asked for, cannot say whether it went live; one Cloudflare confirmed is kept', async () => {
    const { cf, adapter } = setup();
    const stop = new AbortController();
    cf.stages = [{ name: 'deploy', status: 'active' }];
    cf.hook = (r) => {
      if (/\/deployments\/[^/]+$/.test(r.path)) stop.abort();
      return undefined;
    };
    expect(await failure(deploy(adapter, website(), { signal: stop.signal }).run)).toMatchObject({ code: 'outcome-unknown' });

    const late = new AbortController();
    cf.stages = [{ name: 'deploy', status: 'success' }];
    cf.hook = (r) => {
      // Called off while Cloudflare is making it: the answer is cut off with the request.
      if (r.path.endsWith('/deployments') && r.method === 'POST') {
        late.abort();
        throw new DOMException('This operation was aborted', 'AbortError');
      }
      return undefined;
    };
    expect(await failure(deploy(adapter, website(), { signal: late.signal }).run)).toMatchObject({ code: 'outcome-unknown' });

    const after = new AbortController();
    cf.hook = (r) => {
      if (r.path.endsWith('/deployments') && r.method === 'POST')
        return (async () => {
          const res = envelope({ id: '0b5c9e2a-1f3d-4e6a-8b7c-00000000beef', environment: 'production', is_skipped: false, latest_stage: { name: 'deploy', status: 'success' } });
          after.abort();
          return res;
        })();
      return undefined;
    };
    expect(await deploy(adapter, website(), { signal: after.signal }).run).toEqual({ deployId: '0b5c9e2a-1f3d-4e6a-8b7c-00000000beef', url: 'https://bookshop-4xk.pages.dev/' });
  });
});

describe('a file changed after the website was checked', () => {
  it('is never uploaded, and the publish fails with nothing deployed', async () => {
    const { cf, adapter } = setup();
    let n = 0;
    const changing = file('index.html', 'first', { read: async () => Buffer.from(n++ === 0 ? 'first' : 'second') });
    expect(await failure(deploy(adapter, [changing]).run)).toMatchObject({ code: 'failed', message: expect.stringContaining('index.html changed after the website was checked') });
    const gone = file('about.html', 'x', {
      read: async () => {
        throw Object.assign(new Error('ENOENT: no such file or directory, open /Users/someone/build/about.html'), { code: 'ENOENT' });
      }
    });
    expect(await failure(deploy(adapter, [gone]).run)).toMatchObject({ code: 'failed', message: 'about.html could not be read after the website was checked, so it was not uploaded.' });
    const refused = file('a.html', 'x', {
      read: async () => {
        throw new DeployListError('a.html changed after the website was checked, so it was not uploaded.');
      }
    });
    expect(await failure(deploy(adapter, [refused]).run)).toMatchObject({ code: 'failed' });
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
    const result = await deployBuilt({ root, adapter, token: TOKEN, accountId: ACCOUNT, siteId: 'bookshop', secrets: [], signal: new AbortController().signal, stage: () => undefined });
    expect(result).toEqual({ ok: false, code: 'failed', message: 'index.html changed after the website was checked, so it was not uploaded.' });
    expect(cf.deployments).toEqual([]);
    expect([...cf.assets.values()].some((a) => a.bytes.includes(TOKEN))).toBe(false);

    // Unchanged, the same website goes live, and deployBuilt keeps the address Cloudflare serves it at.
    cf.hook = null;
    writeFileSync(join(root, 'index.html'), '<h1>Checked</h1>');
    expect(await deployBuilt({ root, adapter, token: TOKEN, accountId: ACCOUNT, siteId: 'bookshop', secrets: [], signal: new AbortController().signal, stage: () => undefined })).toEqual({
      ok: true,
      outcome: { deployId: '0b5c9e2a-1f3d-4e6a-8b7c-000000000001', url: 'https://bookshop-4xk.pages.dev/' },
      files: 2
    });
  });
});

/** Whether every key of the deployment was marked as in use. */
function upsertedAll(cf: ReturnType<typeof fakeCloudflare>, manifest: Record<string, string>) {
  const upserted = new Set(cf.requests.filter((r) => r.path === '/pages/assets/upsert-hashes').flatMap((r) => (r.json as { hashes: string[] }).hashes));
  return Object.values(manifest).every((k) => upserted.has(k));
}

it('keeps the upload token out of a failure Cloudflare echoes it in', async () => {
  const { cf, adapter } = setup();
  cf.hook = (r) => (r.path === '/pages/assets/upload' ? refusal(400, 8000000, `Bad payload for ${r.auth} and ${TOKEN}`) : undefined);
  const e = await failure(deploy(adapter, [file('index.html', 'z')]).run);
  expect(e.code).toBe('failed');
  expect(e.message).toContain('Cloudflare said: Bad payload for [secret] and [secret]');
  expect(e.serialized).not.toContain(TOKEN);
  for (const jwt of cf.jwts) expect(e.serialized).not.toContain(jwt);
  expect(uploadToken(1, 1)).toMatch(/^eyJ/);
  vi.restoreAllMocks();
});
