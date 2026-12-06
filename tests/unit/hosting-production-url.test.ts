/**
 * Reading where a bound target is served, without publishing (#2640), against fake host APIs and no network: Cloudflare
 * Pages and Workers, Netlify and Vercel each answer with a custom domain only once it is verified and serving HTTPS, and
 * with the host's own subdomain before then; a host that does not say is a failure, never another address.
 */
import { describe, expect, it } from 'vitest';
import { createCloudflareAdapter } from '../../src/main/hosting/cloudflare';
import { createNetlifyAdapter } from '../../src/main/hosting/netlify';
import { firstServing, httpsProbe } from '../../src/main/hosting/production-address';
import type { EnvTarget } from '../../src/main/hosting/provider';
import { createVercelAdapter } from '../../src/main/hosting/vercel';
import { envelope, fakeCloudflare, refusal } from './fake-cloudflare';

const TOKEN = 'tok_SecretHostToken0123456789abcdef';
const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';

/** A probe that answers for the names in `serving`, and records what it was asked. */
function fakeProbe(serving: string[] = []) {
  const asked: string[] = [];
  return { asked, probe: async (name: string) => (asked.push(name), serving.includes(name)) };
}

/** A fetch answering each `GET path` of `routes` (matched without its paging) with its JSON; anything else is a 404. */
function fakeApi(base: string, routes: Record<string, unknown>) {
  const asked: string[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    expect(init.method ?? 'GET').toBe('GET');
    const path = url.slice(base.length).replace(/[?&](limit|until|teamId)=[^&]*/g, '');
    asked.push(path);
    const found = routes[path];
    if (found instanceof Response) return found.clone();
    return found === undefined ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(found), { status: 200 });
  };
  return { asked, fetch };
}

describe('Cloudflare Pages', () => {
  const target: EnvTarget = { accountId: ACCOUNT, kind: 'pages', siteId: 'bookshop' };
  function setup() {
    const cf = fakeCloudflare({ token: TOKEN });
    cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
    cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: 'bookshop-4xk.pages.dev' }]);
    const p = fakeProbe();
    return { cf, adapter: createCloudflareAdapter({ fetch: cf.fetch, probe: p.probe }) };
  }
  const domain = (name: string, status = 'active', extra: Record<string, unknown> = {}) => ({
    name,
    status,
    verification_data: { status: 'active' },
    validation_data: { status: 'active', method: 'http' },
    ...extra
  });
  const read = (adapter: ReturnType<typeof createCloudflareAdapter>) => adapter.readProductionUrl!(TOKEN, target);

  it('answers with its pages.dev subdomain when it has no custom domain', async () => {
    const { cf, adapter } = setup();
    expect(await read(adapter)).toBe('https://bookshop-4xk.pages.dev/');
    expect(cf.requests.every((r) => r.method === 'GET')).toBe(true);
  });

  it('answers with an active custom domain, the shortest of several', async () => {
    const { cf, adapter } = setup();
    cf.pagesDomains.set('bookshop', [domain('www.books.example'), domain('books.example')]);
    expect(await read(adapter)).toBe('https://books.example/');
  });

  it.each([
    ['initializing', domain('books.example', 'initializing')],
    ['pending', domain('books.example', 'pending')],
    ['blocked', domain('books.example', 'blocked')],
    ['deactivated', domain('books.example', 'deactivated')],
    ['in error', domain('books.example', 'error')],
    ['awaiting verification', domain('books.example', 'active', { verification_data: { status: 'pending' } })],
    ['awaiting its certificate', domain('books.example', 'active', { validation_data: { status: 'pending' } })]
  ])('passes over a domain %s', async (_, pending) => {
    const { cf, adapter } = setup();
    cf.pagesDomains.set('bookshop', [pending]);
    expect(await read(adapter)).toBe('https://bookshop-4xk.pages.dev/');
  });

  it('fails when the domains cannot be read, rather than answering with the subdomain', async () => {
    const { cf, adapter } = setup();
    cf.hook = (r) => (r.path.endsWith('/domains') ? refusal(403, 10000, 'Authentication error') : undefined);
    await expect(read(adapter)).rejects.toMatchObject({ code: 'auth-rejected' });
  });
});

describe('Cloudflare Workers', () => {
  const target: EnvTarget = { accountId: ACCOUNT, kind: 'worker', siteId: 'bookshop' };
  const domain = (hostname: string, extra: Record<string, unknown> = {}) => ({
    hostname,
    service: 'bookshop',
    environment: 'production',
    ...extra
  });
  function setup(serving: string[] = [], route = true) {
    const cf = fakeCloudflare({ token: TOKEN });
    cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
    cf.workerSubdomains.set(ACCOUNT, 'bookshop-team');
    cf.workers.set(
      ACCOUNT,
      new Map([['bookshop', { versions: [], deployments: [], route: { enabled: route, previews_enabled: false }, secrets: new Map() }]])
    );
    const p = fakeProbe(serving);
    const adapter = createCloudflareAdapter({ fetch: cf.fetch, probe: p.probe });
    return { cf, probed: p.asked, read: () => adapter.readProductionUrl!(TOKEN, target) };
  }

  it('answers with its workers.dev address when it has no custom domain', async () => {
    const { cf, read } = setup();
    expect(await read()).toBe('https://bookshop.bookshop-team.workers.dev/');
    expect(cf.requests.every((r) => r.method === 'GET')).toBe(true);
  });

  it('answers with a custom domain that serves HTTPS, even with its workers.dev route off', async () => {
    const { cf, read } = setup(['books.example'], false);
    cf.workerDomains.set(ACCOUNT, [domain('books.example')]);
    expect(await read()).toBe('https://books.example/');
  });

  it('passes over a domain whose certificate is not in place yet', async () => {
    const { cf, probed, read } = setup();
    cf.workerDomains.set(ACCOUNT, [domain('books.example', { cert_id: 'c1' })]);
    expect(await read()).toBe('https://bookshop.bookshop-team.workers.dev/');
    expect(probed).toEqual(['books.example']);
  });

  it('asks nothing of a domain that is disabled, another environment’s or another Worker’s', async () => {
    const { cf, probed, read } = setup(['a.example', 'b.example', 'c.example']);
    cf.workerDomains.set(ACCOUNT, [
      domain('a.example', { enabled: false }),
      domain('b.example', { environment: 'staging' }),
      domain('c.example', { service: 'other' })
    ]);
    expect(await read()).toBe('https://bookshop.bookshop-team.workers.dev/');
    expect(probed).toEqual([]);
  });

  it('fails on a reply it cannot read, rather than saying there is no address', async () => {
    for (const path of ['/scripts/bookshop/subdomain', '/workers/subdomain']) {
      const { cf, read } = setup();
      cf.hook = (r) => (r.path.endsWith(path) ? envelope({}) : undefined);
      await expect(read()).rejects.toMatchObject({ code: 'failed' });
    }
  });

  it('answers with the workers.dev address a new Worker will be served at before its first publish, while its route is off (#4007)', async () => {
    const { cf, read } = setup([], false);
    expect(await read()).toBe('https://bookshop.bookshop-team.workers.dev/');
    expect(cf.requests.every((r) => r.method === 'GET')).toBe(true);
    // Not changed by reading it.
    expect(cf.workers.get(ACCOUNT)!.get('bookshop')!.route.enabled).toBe(false);
  });

  it('has no address with its workers.dev route off and a custom domain that does not answer, or no subdomain in the account', async () => {
    const off = setup([], false);
    off.cf.workerDomains.set(ACCOUNT, [domain('books.example')]);
    expect(await off.read()).toBeNull();
    const none = setup([], false);
    none.cf.workerSubdomains.delete(ACCOUNT);
    expect(await none.read()).toBeNull();
    const { cf, read } = setup();
    cf.workerSubdomains.delete(ACCOUNT);
    expect(await read()).toBeNull();
  });

  it('fails for a Worker that is gone', async () => {
    const { cf, read } = setup();
    cf.workers.set(ACCOUNT, new Map());
    await expect(read()).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('Netlify', () => {
  const API = 'https://api.netlify.com/api/v1';
  const target: EnvTarget = { accountId: 'acc_books', kind: 'site', siteId: 'site_1' };
  const site = (custom: string | null) => ({
    id: 'site_1',
    name: 'bookshop',
    custom_domain: custom,
    ssl_url: `https://${custom ?? 'bookshop.netlify.app'}`
  });
  const certificate = (domains: string[], expires = '2999-01-01T00:00:00Z') => ({ state: 'issued', domains, expires_at: expires });
  function read(routes: Record<string, unknown>, serving = ['books.example', 'www.books.example']) {
    const api = fakeApi(API, routes);
    return createNetlifyAdapter({ fetch: api.fetch, sleep: async () => undefined, probe: fakeProbe(serving).probe }).readProductionUrl!(
      TOKEN,
      target
    );
  }

  it('answers with its netlify.app address when it has no custom domain', async () => {
    expect(await read({ '/sites/site_1': site(null) })).toBe('https://bookshop.netlify.app/');
  });

  it('answers with the custom domain its certificate names, itself or by a wildcard', async () => {
    for (const names of [['books.example'], ['*.books.example', 'books.example']])
      expect(await read({ '/sites/site_1': site('books.example'), '/sites/site_1/ssl': certificate(names) })).toBe(
        'https://books.example/'
      );
    expect(await read({ '/sites/site_1': site('www.books.example'), '/sites/site_1/ssl': certificate(['*.books.example']) })).toBe(
      'https://www.books.example/'
    );
  });

  it.each([
    ['no certificate yet', undefined],
    ['an empty answer for its certificate', null],
    ['a certificate for another name', certificate(['bookshop.netlify.app'])],
    ['an expired certificate', certificate(['books.example'], '2000-01-01T00:00:00Z')]
  ])('passes over a custom domain with %s', async (_, cert) => {
    expect(await read({ '/sites/site_1': site('books.example'), '/sites/site_1/ssl': cert })).toBe('https://bookshop.netlify.app/');
  });

  it('passes over a certified domain that no longer answers', async () => {
    expect(await read({ '/sites/site_1': site('books.example'), '/sites/site_1/ssl': certificate(['books.example']) }, [])).toBe(
      'https://bookshop.netlify.app/'
    );
  });

  it('reports no alias in place of a primary domain that does not serve, since an alias may only redirect', async () => {
    const routes = {
      '/sites/site_1': { ...site('books.example'), domain_aliases: ['shop.example'] },
      '/sites/site_1/ssl': certificate(['books.example', 'shop.example'])
    };
    expect(await read(routes, ['shop.example'])).toBe('https://bookshop.netlify.app/');
  });

  it('takes the site’s own address as Netlify names it', async () => {
    expect(await read({ '/sites/site_1': { ...site(null), default_domain: 'bookshop--books-team.netlify.app' } })).toBe(
      'https://bookshop--books-team.netlify.app/'
    );
  });

  it('fails when the certificate cannot be read, saying the site’s own address', async () => {
    await expect(
      read({ '/sites/site_1': site('books.example'), '/sites/site_1/ssl': new Response('{}', { status: 403 }) })
    ).rejects.toMatchObject({ code: 'auth-rejected', hostUrl: 'https://bookshop.netlify.app/' });
  });
});

describe('Vercel', () => {
  const API = 'https://api.vercel.com';
  const target: EnvTarget = { accountId: 'team_books', kind: 'site', siteId: 'prj_books' };
  const project = (alias: string[]) => ({ id: 'prj_books', name: 'bookshop', targets: { production: { alias } } });
  const domain = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    verified: true,
    redirect: null,
    gitBranch: null,
    ...extra
  });
  function setup(domains: unknown[], opts: { serving?: string[]; misconfigured?: boolean; alias?: string[] } = {}) {
    const api = fakeApi(API, {
      '/v9/projects/prj_books': project(opts.alias ?? ['bookshop.vercel.app', 'books.example']),
      '/v9/projects/prj_books/domains': { domains, pagination: { next: null } },
      '/v6/domains/books.example/config?projectIdOrName=prj_books': { misconfigured: opts.misconfigured ?? false }
    });
    const p = fakeProbe(opts.serving ?? ['books.example']);
    const adapter = createVercelAdapter({ fetch: api.fetch, probe: p.probe, sleep: async () => undefined });
    return { probed: p.asked, read: () => adapter.readProductionUrl!(TOKEN, target) };
  }
  const vercelDomain = domain('bookshop.vercel.app');

  it('answers with its vercel.app address when it has no custom domain', async () => {
    expect(await setup([vercelDomain], { alias: ['bookshop.vercel.app'] }).read()).toBe('https://bookshop.vercel.app/');
    // Not deployed yet: the name the project was given.
    expect(await setup([vercelDomain], { alias: [] }).read()).toBe('https://bookshop.vercel.app/');
  });

  it('answers with a custom domain that is verified, pointed at Vercel and serving HTTPS', async () => {
    expect(await setup([vercelDomain, domain('books.example')]).read()).toBe('https://books.example/');
  });

  it.each([
    ['unverified', domain('books.example', { verified: false }), {}],
    ['not pointed at Vercel', domain('books.example'), { misconfigured: true }],
    ['awaiting its certificate', domain('books.example'), { serving: [] }],
    ['a redirect', domain('books.example', { redirect: 'www.books.example' }), {}],
    ['a branch’s', domain('books.example', { gitBranch: 'staging' }), {}],
    ['another environment’s', domain('books.example', { customEnvironmentId: 'env_1' }), {}]
  ])('passes over a domain that is %s, though the production aliases name it', async (_, pending, opts) => {
    expect(await setup([vercelDomain, pending], opts).read()).toBe('https://bookshop.vercel.app/');
  });

  it('answers with a domain that serves though another’s configuration cannot be read', async () => {
    expect(await setup([vercelDomain, domain('other.example'), domain('books.example')]).read()).toBe('https://books.example/');
  });

  it('fails when the domain’s configuration cannot be read, saying the project’s own address', async () => {
    const { read } = setup([domain('other.example')]);
    await expect(read()).rejects.toMatchObject({ code: 'not-found', hostUrl: 'https://bookshop.vercel.app/' });
  });
});

describe('the HTTPS check', () => {
  it('takes the first name in order that serves, asking all at once, and fails only when none serves', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const asked: string[] = [];
    const probe = async (name: string) => {
      asked.push(name);
      if (name === 'slow.example') throw new Error('no answer');
      if (name === 'first.example') await held;
      return name !== 'pending.example';
    };
    const first = firstServing(['slow.example', 'first.example', 'second.example'], probe);
    // The second is asked while the first has not answered yet.
    expect(asked).toEqual(['slow.example', 'first.example', 'second.example']);
    release();
    expect(await first).toBe('first.example');
    await expect(firstServing(['slow.example', 'pending.example'], probe)).rejects.toThrow('no answer');
    expect(await firstServing(['pending.example'], probe)).toBeNull();
  });

  it('asks a few names at a time, and goes on to the rest only when none of those serves', async () => {
    const names = Array.from({ length: 10 }, (_, i) => `d${i}.example`);
    let open = 0;
    let most = 0;
    const asked: string[] = [];
    const probe = async (name: string) => {
      asked.push(name);
      most = Math.max(most, ++open);
      await Promise.resolve();
      open--;
      return name === 'd5.example';
    };
    expect(await firstServing(names, probe)).toBe('d5.example');
    expect(most).toBe(4);
    expect(asked).toEqual(names.slice(0, 8));
  });

  it('waits for no name further down once an earlier one serves', async () => {
    const probe = (name: string) => (name === 'first.example' ? Promise.resolve(true) : new Promise<boolean>(() => {}));
    expect(await firstServing(['first.example', 'stalled.example'], probe)).toBe('first.example');
  });

  it('takes any answer as serving, following no redirect and sending nothing of the author’s', async () => {
    const asked: [string, RequestInit][] = [];
    const probe = httpsProbe(
      (async (url: string, init: RequestInit) => (asked.push([url, init]), new Response(null, { status: 404 }))) as typeof fetch
    );
    expect(await probe('books.example')).toBe(true);
    expect(asked).toEqual([
      ['https://books.example/', expect.objectContaining({ method: 'HEAD', redirect: 'manual', credentials: 'omit' })]
    ]);
    expect(asked[0][1].headers).toBeUndefined();
  });

  it('takes a refused certificate as not serving, says no answer in time settles nothing, and stops when called off', async () => {
    expect(await httpsProbe((async () => Promise.reject(new TypeError('fetch failed'))) as typeof fetch)('books.example')).toBe(false);
    const hang = ((_: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as typeof fetch;
    await expect(httpsProbe(hang, 5)('books.example')).rejects.toMatchObject({
      code: 'failed',
      message: expect.stringContaining('did not answer in time')
    });
    const stop = new AbortController();
    const asked = httpsProbe(hang)('books.example', stop.signal);
    stop.abort(new Error('closed'));
    await expect(asked).rejects.toThrow('closed');
  });
});
