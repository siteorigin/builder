/**
 * The author's own domains at Netlify (#2648) against a fake Netlify API, with no live network or DNS: a bare domain
 * and a www name attached with the records each needs, the TXT record Netlify asks for first, the certificate read
 * from none to issued, a name another site has, removal, changes that take turns, and a change whose answer is lost.
 * The fake's refusals use the words Netlify has been reported to answer with; those for a missing TXT record are
 * not documented, so the fake's are assumed.
 */
import { describe, expect, it } from 'vitest';
import { createNetlifyAdapter, NETLIFY_API, type NetlifyAdapterOptions } from '../../src/main/hosting/netlify';
import { certificateFor, domainRefusal, domainSite, registrableDomain } from '../../src/main/hosting/netlify-domains';
import { HostingError, type EnvTarget, type HostingProviderAdapter } from '../../src/main/hosting/provider';

const TOKEN = 'nfp_SecretNetlifyToken0123456789abcdef';
const TARGET: EnvTarget = { accountId: 'acc_books', kind: 'site', siteId: 'site_1' };

interface Site {
  id: string;
  name: string;
  custom_domain: string | null;
  domain_aliases: string[];
}

interface Req {
  method: string;
  path: string;
  json: Record<string, unknown> | null;
}

type Reply = { status: number; json?: unknown } | 'lost' | 'lost-untaken';

/** Netlify's sites and their domains in memory, with the DNS it looks its TXT record up in. */
function fakeNetlify() {
  const site = (id: string, name: string): Site => ({ id, name, custom_domain: null, domain_aliases: [] });
  const sites = [site('site_1', 'bookshop'), site('site_2', 'other')];
  const net = {
    sites,
    site: sites[0]!,
    requests: [] as Req[],
    /** What DNS has at each TXT record's name. */
    txt: new Map<string, string>(),
    /** Names Netlify takes only once its TXT record is in DNS, each under the domain given. */
    needsTxt: new Map<string, string>(),
    /** The site's certificate, as GET /ssl answers it; undefined while there is none (404). */
    certificate: undefined as unknown,
    /** Answers in the fake's place when it returns a reply. 'lost' still takes the request; 'lost-untaken' does not. */
    intercept: null as null | ((req: Req) => Reply | undefined | Promise<Reply | undefined>),
    patches: () => net.requests.filter((r) => r.method === 'PATCH').map((r) => r.json!),
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      const req: Req = {
        method: init.method ?? 'GET',
        path: url.slice(NETLIFY_API.length),
        json: typeof init.body === 'string' ? JSON.parse(init.body) : null
      };
      net.requests.push(req);
      if ((init.headers as Record<string, string>).Authorization !== `Bearer ${TOKEN}`)
        return new Response(JSON.stringify({ message: 'Access Denied' }), { status: 401 });
      const custom = await net.intercept?.(req);
      if (custom === 'lost-untaken') throw new TypeError('fetch failed');
      const reply = custom && custom !== 'lost' ? custom : handle(req);
      if (custom === 'lost') throw new TypeError('fetch failed');
      return new Response(reply.json === undefined ? null : JSON.stringify(reply.json), { status: reply.status });
    }
  };
  const refused = (field: string, said: string) => ({ status: 422, json: { errors: { [field]: [said] } } });
  function handle(req: Req): { status: number; json?: unknown } {
    const m = /^\/sites\/([^/]+)(\/ssl)?$/.exec(req.path);
    const found = m && sites.find((s) => s.id === m[1]);
    if (!found) return { status: 404, json: { message: 'Not Found' } };
    if (m[2])
      return req.method === 'GET' && net.certificate !== undefined
        ? { status: 200, json: net.certificate }
        : { status: 404, json: { message: 'Not Found' } };
    if (req.method === 'GET') return { status: 200, json: structuredClone(found) };
    if (req.method !== 'PATCH') return { status: 404 };
    const body = req.json!;
    const primary = 'custom_domain' in body ? (body.custom_domain as string | null) : found.custom_domain;
    const aliases = (body.domain_aliases as string[] | undefined) ?? found.domain_aliases;
    const had = [found.custom_domain, ...found.domain_aliases];
    const field = 'custom_domain' in body ? 'custom_domain' : 'domain_aliases';
    for (const name of [primary, ...aliases]) {
      if (!name || had.includes(name)) continue;
      if (sites.some((s) => s !== found && [s.custom_domain, ...s.domain_aliases].includes(name)))
        return refused(field, 'is owned by another account');
      const under = net.needsTxt.get(name);
      if (under && (!body.txt_record_value || net.txt.get(`netlify-challenge.${under}`) !== body.txt_record_value))
        return refused(field, 'must be verified: add the netlify-challenge TXT record');
    }
    if (!primary && aliases.length) return refused('domain_aliases', 'need a custom domain');
    found.custom_domain = primary;
    found.domain_aliases = [...aliases];
    return { status: 200, json: structuredClone(found) };
  }
  return net;
}

type Domains = Required<Pick<HostingProviderAdapter, 'addDomain' | 'listDomains' | 'getDomain' | 'removeDomain'>>;

function adapter(net: ReturnType<typeof fakeNetlify>, opts: NetlifyAdapterOptions = {}): Domains {
  return createNetlifyAdapter({
    fetch: net.fetch,
    sleep: async () => undefined,
    ownsZone: async () => false,
    probe: async () => true,
    ...opts
  }) as unknown as Domains;
}

const failing = async (p: Promise<unknown>): Promise<HostingError> => {
  const e = await p.then(
    () => null,
    (err: unknown) => err
  );
  expect(e).toBeInstanceOf(HostingError);
  expect((e as HostingError).message).not.toContain(TOKEN);
  return e as HostingError;
};

const apexRecord = (name: string) => ({
  type: 'ALIAS',
  name,
  value: 'apex-loadbalancer.netlify.com',
  or: [{ type: 'A', name, value: '75.2.60.5' }]
});
const cname = (name: string) => ({ type: 'CNAME', name, value: 'bookshop.netlify.app' });
const waiting = (name: string, record: object) => ({ name, status: 'waiting-dns', records: [record], needsManagedDns: false });
const issued = (...domains: string[]) => ({ state: 'issued', domains, expires_at: '2099-01-01T00:00:00Z' });

describe('Netlify: attaching the author’s own domains', () => {
  it('makes a bare domain the site’s custom domain, needing an ALIAS to the load balancer or an A record instead', async () => {
    const net = fakeNetlify();
    const a = adapter(net);
    expect(await a.addDomain(TOKEN, TARGET, 'example.com')).toEqual(waiting('example.com', apexRecord('example.com')));
    expect(net.site).toMatchObject({ custom_domain: 'example.com', domain_aliases: [] });
    expect(await a.listDomains(TOKEN, TARGET)).toEqual([waiting('example.com', apexRecord('example.com'))]);
  });

  it('adds www beside it as an alias, needing a CNAME to the site’s netlify.app address', async () => {
    const net = fakeNetlify();
    net.site.custom_domain = 'example.com';
    net.site.domain_aliases = ['shop.example.com'];
    const a = adapter(net);
    expect(await a.addDomain(TOKEN, TARGET, 'www.example.com')).toEqual(waiting('www.example.com', cname('www.example.com')));
    expect(net.site).toMatchObject({ custom_domain: 'example.com', domain_aliases: ['shop.example.com', 'www.example.com'] });
    expect(net.patches()[0]).not.toHaveProperty('custom_domain');
    expect(await a.listDomains(TOKEN, TARGET)).toEqual([
      waiting('example.com', apexRecord('example.com')),
      waiting('shop.example.com', cname('shop.example.com')),
      waiting('www.example.com', cname('www.example.com'))
    ]);
  });

  it('tells a bare domain from a subdomain by the public suffix list, and by a zone of the subdomain’s own', async () => {
    const net = fakeNetlify();
    const asked: string[] = [];
    const a = adapter(net, { ownsZone: async (name) => (asked.push(name), name === 'team.example.com') });
    expect((await a.addDomain(TOKEN, TARGET, 'example.co.uk')).records).toEqual([apexRecord('example.co.uk')]);
    expect((await a.addDomain(TOKEN, TARGET, 'www.example.co.uk')).records).toEqual([cname('www.example.co.uk')]);
    expect((await a.addDomain(TOKEN, TARGET, 'team.example.com')).records).toEqual([apexRecord('team.example.com')]);
    expect(asked).toEqual(['www.example.co.uk', 'team.example.com']);
    expect(registrableDomain('shop.me.uk')).toBe('shop.me.uk');
    // A private suffix counts too: a name registered under one is a bare domain.
    expect(registrableDomain('shop.eu.org')).toBe('shop.eu.org');
  });

  it('never takes a netlify.app address, a bare public suffix or a name not written as the app writes names', async () => {
    const net = fakeNetlify();
    const a = adapter(net);
    for (const name of ['bookshop.netlify.app', 'netlify.app', 'co.uk', 'Example.com', 'https://example.com'])
      expect((await failing(a.addDomain(TOKEN, TARGET, name))).code, name).toBe('invalid');
    expect(net.requests).toHaveLength(0);
    // The site's own address, should Netlify list it as an alias, is none of the author's domains.
    net.site.custom_domain = 'example.com';
    net.site.domain_aliases = ['bookshop.netlify.app'];
    expect((await a.listDomains(TOKEN, TARGET)).map((d) => d.name)).toEqual(['example.com']);
    const pages: EnvTarget = { ...TARGET, kind: 'pages' };
    for (const call of [
      a.addDomain(TOKEN, pages, 'example.com'),
      a.listDomains(TOKEN, pages),
      a.getDomain(TOKEN, pages, 'example.com'),
      a.removeDomain(TOKEN, pages, 'example.com')
    ])
      expect((await failing(call)).code).toBe('unsupported-target');
  });

  it('reports a domain the site has already, spelled otherwise at Netlify, without changing anything', async () => {
    const net = fakeNetlify();
    net.site.custom_domain = 'WWW.Bücher.example.';
    const a = adapter(net);
    expect(await a.addDomain(TOKEN, TARGET, 'www.xn--bcher-kva.example')).toMatchObject({
      name: 'www.xn--bcher-kva.example',
      status: 'waiting-dns'
    });
    expect(net.patches()).toEqual([]);
  });

  it('says a domain another site has is in use, and attaches nothing', async () => {
    const net = fakeNetlify();
    net.sites[1]!.custom_domain = 'example.com';
    const a = adapter(net);
    const e = await failing(a.addDomain(TOKEN, TARGET, 'example.com'));
    expect(e.code).toBe('domain-in-use');
    expect(e.message).toMatch(/already used by another Netlify site/);
    expect(await a.listDomains(TOKEN, TARGET)).toEqual([]);
    expect((await failing(a.getDomain(TOKEN, TARGET, 'example.com'))).code).toBe('not-found');
  });

  it('says a certificate being set up holds the domains, and any other refusal without Netlify’s words', async () => {
    const net = fakeNetlify();
    const a = adapter(net);
    net.intercept = (r) =>
      r.method === 'PATCH'
        ? {
            status: 422,
            json: {
              code: 422,
              message: "We're provisioning a certificate for your site, you cannot change custom domains until that process completes"
            }
          }
        : undefined;
    expect(await failing(a.addDomain(TOKEN, TARGET, 'example.com'))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/setting up the site’s certificate/)
    });
    // Remove hits the same certificate-provisioning refusal, keeps the domain attached, and succeeds once retried.
    net.site.custom_domain = 'www.example.com';
    expect(await failing(a.removeDomain(TOKEN, TARGET, 'www.example.com'))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/setting up the site’s certificate/)
    });
    expect(net.site.custom_domain).toBe('www.example.com');
    net.intercept = null;
    await a.removeDomain(TOKEN, TARGET, 'www.example.com');
    expect(net.site.custom_domain).toBeNull();
    net.intercept = (r) => (r.method === 'PATCH' ? { status: 422, json: { message: `odd ${TOKEN}` } } : undefined);
    expect(await failing(a.addDomain(TOKEN, TARGET, 'example.com'))).toMatchObject({
      code: 'invalid',
      message: expect.stringMatching(/did not accept example\.com \(error 422\)/)
    });
    net.intercept = () => ({ status: 429, json: {} });
    expect(await failing(a.listDomains(TOKEN, TARGET))).toMatchObject({
      code: 'failed',
      message: expect.not.stringMatching(/deployments/)
    });
    net.intercept = null;
    expect((await failing(a.listDomains(`${TOKEN}x`, TARGET))).code).toBe('auth-rejected');
    expect((await failing(a.listDomains(TOKEN, { ...TARGET, siteId: 'site_gone' }))).code).toBe('not-found');
  });

  it('reads no domains of a site whose aliases cannot be read, so none are ever written over', async () => {
    const net = fakeNetlify();
    (net.site as unknown as Record<string, unknown>).domain_aliases = 'shop.example.com';
    expect(await failing(adapter(net).addDomain(TOKEN, TARGET, 'example.com'))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/could not be read/)
    });
    expect(net.patches()).toEqual([]);
    expect(domainSite({ name: 'bookshop', custom_domain: null, domain_aliases: ['a.example.com', 7] })).toBeNull();
    expect(domainSite({ name: 'bookshop', custom_domain: '', domain_aliases: null })).toEqual({
      address: 'bookshop.netlify.app',
      primary: null,
      aliases: []
    });
    expect(
      domainSite({ name: 'bookshop', default_domain: 'bookshop--team.netlify.app', custom_domain: null, domain_aliases: [] })!.address
    ).toBe('bookshop--team.netlify.app');
  });
});

describe('Netlify: the TXT record it asks for first', () => {
  const asking = () => {
    const net = fakeNetlify();
    net.needsTxt.set('www.example.com', 'example.com');
    return net;
  };

  it('is reported alone, under the registered domain, and the name is added once DNS has it', async () => {
    const net = asking();
    const a = adapter(net);
    const pending = await a.addDomain(TOKEN, TARGET, 'www.example.com');
    const value = pending.records[0]!.value;
    expect(value).toMatch(/^[0-9a-f]{32}$/);
    expect(pending).toEqual(waiting('www.example.com', { type: 'TXT', name: 'netlify-challenge.example.com', value }));
    expect(net.patches()[0]).toEqual({ custom_domain: 'www.example.com', txt_record_value: value });
    expect(net.site.custom_domain).toBeNull();
    // Listing says it still waits, and changes nothing at Netlify.
    expect(await a.listDomains(TOKEN, TARGET)).toEqual([pending]);
    expect(net.patches()).toHaveLength(1);
    // Asked after before the record is there: still waiting for it.
    expect(await a.getDomain(TOKEN, TARGET, 'www.example.com')).toEqual(pending);
    net.txt.set('netlify-challenge.example.com', value);
    expect(await a.getDomain(TOKEN, TARGET, 'www.example.com')).toEqual(waiting('www.example.com', cname('www.example.com')));
    expect(net.site.custom_domain).toBe('www.example.com');
    expect(await a.listDomains(TOKEN, TARGET)).toEqual([waiting('www.example.com', cname('www.example.com'))]);
  });

  it('has the same value after a restart, so a record already added passes, and another site’s differs', async () => {
    const net = asking();
    const value = (await adapter(net).addDomain(TOKEN, TARGET, 'www.example.com')).records[0]!.value;
    const restarted = adapter(net);
    expect((await failing(restarted.getDomain(TOKEN, TARGET, 'www.example.com'))).code).toBe('not-found');
    expect((await restarted.addDomain(TOKEN, { ...TARGET, siteId: 'site_2' }, 'www.example.com')).records[0]!.value).not.toBe(value);
    net.txt.set('netlify-challenge.example.com', value);
    expect((await restarted.addDomain(TOKEN, TARGET, 'www.example.com')).records).toEqual([cname('www.example.com')]);
  });

  it('is forgotten when the name is removed, found at Netlify, or taken by another site', async () => {
    const net = asking();
    const a = adapter(net);
    await a.addDomain(TOKEN, TARGET, 'www.example.com');
    await a.removeDomain(TOKEN, TARGET, 'www.example.com');
    expect(await a.listDomains(TOKEN, TARGET)).toEqual([]);
    expect((await failing(a.getDomain(TOKEN, TARGET, 'www.example.com'))).code).toBe('not-found');
    // Added in Netlify's own dashboard while it waited here.
    await a.addDomain(TOKEN, TARGET, 'www.example.com');
    net.site.custom_domain = 'www.example.com';
    expect(await a.listDomains(TOKEN, TARGET)).toEqual([waiting('www.example.com', cname('www.example.com'))]);
    net.site.custom_domain = null;
    expect(await a.listDomains(TOKEN, TARGET)).toEqual([]);
    await a.addDomain(TOKEN, TARGET, 'www.example.com');
    net.sites[1]!.custom_domain = 'www.example.com';
    expect((await failing(a.getDomain(TOKEN, TARGET, 'www.example.com'))).code).toBe('domain-in-use');
    expect(await a.listDomains(TOKEN, TARGET)).toEqual([]);
  });

  it('is not brought back by a check that a removal overtakes', async () => {
    const net = asking();
    const a = adapter(net);
    const value = (await a.addDomain(TOKEN, TARGET, 'www.example.com')).records[0]!.value;
    net.txt.set('netlify-challenge.example.com', value);
    const removal = a.removeDomain(TOKEN, TARGET, 'www.example.com');
    const check = failing(a.getDomain(TOKEN, TARGET, 'www.example.com'));
    await removal;
    expect((await check).code).toBe('not-found');
    expect(net.site.custom_domain).toBeNull();
  });

  it('is asked for an alias too, each registered domain with a value of its own', async () => {
    const net = asking();
    net.site.custom_domain = 'bookshop.example';
    net.needsTxt.set('www.example.org', 'example.org');
    const a = adapter(net);
    const first = (await a.addDomain(TOKEN, TARGET, 'www.example.com')).records[0]!;
    const second = (await a.addDomain(TOKEN, TARGET, 'www.example.org')).records[0]!;
    expect(second.name).toBe('netlify-challenge.example.org');
    expect(second.value).not.toBe(first.value);
    net.txt.set(first.name, first.value);
    expect(await a.getDomain(TOKEN, TARGET, 'www.example.com')).toEqual(waiting('www.example.com', cname('www.example.com')));
    expect(net.site.domain_aliases).toEqual(['www.example.com']);
  });

  it('is kept through a list that read the name before it was removed and added again', async () => {
    const net = asking();
    net.site.custom_domain = 'www.example.com';
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let reached = () => {};
    const asked = new Promise<void>((r) => (reached = r));
    let hold = true;
    net.intercept = async (r) => {
      if (hold && r.path.endsWith('/ssl')) {
        hold = false;
        reached();
        await held;
      }
      return undefined;
    };
    const a = adapter(net);
    const stale = a.listDomains(TOKEN, TARGET);
    await asked;
    await a.removeDomain(TOKEN, TARGET, 'www.example.com');
    const pending = await a.addDomain(TOKEN, TARGET, 'www.example.com');
    release();
    await stale;
    expect(await a.getDomain(TOKEN, TARGET, 'www.example.com')).toEqual(pending);
  });

  it('is kept when a removal cannot reach Netlify', async () => {
    const net = asking();
    const a = adapter(net);
    const pending = await a.addDomain(TOKEN, TARGET, 'www.example.com');
    net.intercept = () => ({ status: 500 });
    expect((await failing(a.removeDomain(TOKEN, TARGET, 'www.example.com'))).code).toBe('failed');
    net.intercept = null;
    expect(await a.listDomains(TOKEN, TARGET)).toEqual([pending]);
  });

  it('is read from the refusal’s words, never from the domain’s own name', () => {
    expect(domainRefusal({ errors: { custom_domain: ['verify.example.com is owned by another account'] } }, 'verify.example.com')).toBe(
      'in-use'
    );
    expect(domainRefusal({ errors: { custom_domain: ['must be unique'] } }, 'example.com')).toBe('in-use');
    expect(domainRefusal({ errors: { domain_aliases: ['is already taken'] } }, 'example.com')).toBe('in-use');
    // No TXT record of this site's releases another's claim, whatever else the refusal says.
    expect(domainRefusal({ message: 'is owned by the other account' }, 'example.com')).toBe('in-use');
    expect(domainRefusal({ message: 'is owned by another account. Verify ownership.' }, 'example.com')).toBe('in-use');
    expect(domainRefusal({ message: 'add the netlify-challenge record' }, 'example.com')).toBe('verification');
    expect(domainRefusal({ message: 'Another project is already using this domain' }, 'example.com')).toBe('in-use');
    expect(domainRefusal({ message: 'DNS verification required' }, 'example.com')).toBe('verification');
    expect(domainRefusal(null, 'txt.example.com')).toBe('other');
  });
});

describe('Netlify: the HTTPS certificate', () => {
  it('goes from none, to pending, to issued and live, with records listed only while there is none', async () => {
    const net = fakeNetlify();
    const a = adapter(net);
    await a.addDomain(TOKEN, TARGET, 'example.com');
    await a.addDomain(TOKEN, TARGET, 'www.example.com');
    const read = async () => (await a.getDomain(TOKEN, TARGET, 'www.example.com')) as { status: string; records: unknown[] };
    expect(await read()).toMatchObject({ status: 'waiting-dns', records: [cname('www.example.com')] });
    net.certificate = null;
    expect(await read()).toMatchObject({ status: 'waiting-dns' });
    net.certificate = { state: 'new', domains: ['example.com', 'www.example.com'] };
    expect(await read()).toMatchObject({ status: 'issuing-certificate', records: [] });
    net.certificate = issued('example.com', 'www.example.com');
    expect(await read()).toMatchObject({ status: 'live', records: [] });
    net.requests.length = 0;
    expect((await a.listDomains(TOKEN, TARGET)).map((d) => d.status)).toEqual(['live', 'live']);
    expect(net.requests.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /sites/site_1', 'GET /sites/site_1/ssl']);
  });

  it('is not live until the name answers over HTTPS, as the certificate stays when its DNS is taken away', async () => {
    const net = fakeNetlify();
    net.site.custom_domain = 'example.com';
    net.certificate = issued('example.com');
    const probed: string[] = [];
    const with_ = (probe: NetlifyAdapterOptions['probe']) => adapter(net, { probe }).getDomain(TOKEN, TARGET, 'example.com');
    expect(await with_(async (name) => (probed.push(name), false))).toEqual(waiting('example.com', apexRecord('example.com')));
    expect(probed).toEqual(['example.com']);
    // No answer in time says neither: nothing for the author to change.
    expect(await with_(async () => Promise.reject(new HostingError('failed', 'No answer.')))).toEqual({
      name: 'example.com',
      status: 'verifying',
      records: [],
      needsManagedDns: false
    });
    const stop = new AbortController();
    const stopped = adapter(net, { probe: async () => (stop.abort(), Promise.reject(new Error('aborted'))) }).listDomains(
      TOKEN,
      TARGET,
      stop.signal
    );
    expect((await failing(stopped)).code).toBe('cancelled');
    net.certificate = { state: 'new', domains: ['example.com'] };
    probed.length = 0;
    expect((await with_(async (name) => (probed.push(name), true))).status).toBe('issuing-certificate');
    expect(probed).toEqual([]);
  });

  it('keeps a name waiting while an issued certificate is for other names', async () => {
    const net = fakeNetlify();
    net.site.custom_domain = 'example.com';
    net.site.domain_aliases = ['www.example.com'];
    net.certificate = issued('example.com');
    expect(await adapter(net).listDomains(TOKEN, TARGET)).toEqual([
      { name: 'example.com', status: 'live', records: [], needsManagedDns: false },
      waiting('www.example.com', cname('www.example.com'))
    ]);
  });

  it('covers a name it lists or one label under its wildcard, and only while it is current', () => {
    const now = Date.parse('2026-12-01T00:00:00Z');
    expect(certificateFor(issued('*.example.com'), 'www.example.com', now)).toBe('issued');
    expect(certificateFor(issued('*.example.com'), 'example.com', now)).toBe('none');
    expect(certificateFor(issued('*.example.com'), 'a.b.example.com', now)).toBe('none');
    expect(certificateFor(issued('WWW.Example.com'), 'www.example.com', now)).toBe('issued');
    expect(certificateFor({ ...issued('example.com'), state: 'new' }, 'example.com', now)).toBe('pending');
    expect(certificateFor({ ...issued('example.com'), expires_at: '2026-11-01T00:00:00Z' }, 'example.com', now)).toBe('none');
  });

  it('is not taken as missing when Netlify cannot be asked for it', async () => {
    const net = fakeNetlify();
    net.site.custom_domain = 'example.com';
    net.intercept = (r) => (r.path.endsWith('/ssl') ? { status: 500 } : undefined);
    expect((await failing(adapter(net).listDomains(TOKEN, TARGET))).code).toBe('failed');
  });
});

describe('Netlify: removing a domain', () => {
  const three = () => {
    const net = fakeNetlify();
    net.site.custom_domain = 'example.com';
    net.site.domain_aliases = ['www.example.com', 'shop.example.com'];
    return net;
  };

  it('takes an alias off and leaves the rest, and does nothing for one the site does not have', async () => {
    const net = three();
    const a = adapter(net);
    await a.removeDomain(TOKEN, TARGET, 'www.example.com');
    expect(net.site).toMatchObject({ custom_domain: 'example.com', domain_aliases: ['shop.example.com'] });
    await a.removeDomain(TOKEN, TARGET, 'www.example.com');
    await a.removeDomain(TOKEN, TARGET, 'elsewhere.example');
    expect(net.patches()).toHaveLength(1);
  });

  it('puts an alias in the removed primary’s place, its www twin only when there is no other, then none', async () => {
    const net = three();
    const a = adapter(net);
    await a.removeDomain(TOKEN, TARGET, 'example.com');
    expect(net.site).toMatchObject({ custom_domain: 'shop.example.com', domain_aliases: ['www.example.com'] });
    await a.removeDomain(TOKEN, TARGET, 'shop.example.com');
    expect(net.site).toMatchObject({ custom_domain: 'www.example.com', domain_aliases: [] });
    await a.removeDomain(TOKEN, TARGET, 'www.example.com');
    expect(net.site).toMatchObject({ custom_domain: null, domain_aliases: [] });
    expect(net.patches().at(-1)).toEqual({ custom_domain: null, domain_aliases: [] });
  });

  it('skips the bare twin too, when the removed primary is the www name', async () => {
    const net = fakeNetlify();
    net.site.custom_domain = 'www.example.com';
    net.site.domain_aliases = ['example.com', 'shop.example.com'];
    await adapter(net).removeDomain(TOKEN, TARGET, 'www.example.com');
    expect(net.site).toMatchObject({ custom_domain: 'shop.example.com', domain_aliases: ['example.com'] });
  });

  it('says so when Netlify answers the removal and still has the domain', async () => {
    const net = three();
    net.intercept = (r) => (r.method === 'PATCH' ? { status: 200, json: structuredClone(net.site) } : undefined);
    expect(await failing(adapter(net).removeDomain(TOKEN, TARGET, 'example.com'))).toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/did not change/)
    });
  });
});

describe('Netlify: changing domains safely', () => {
  it('takes changes to a site in turn, so none writes over another', async () => {
    const net = fakeNetlify();
    net.site.custom_domain = 'example.com';
    net.intercept = async () => (await new Promise((r) => setTimeout(r, 2)), undefined);
    const a = adapter(net);
    await Promise.all(['a.example.com', 'b.example.com', 'c.example.com'].map((n) => a.addDomain(TOKEN, TARGET, n)));
    expect(net.site.domain_aliases).toEqual(['a.example.com', 'b.example.com', 'c.example.com']);
  });

  it('lets the next change through after one fails', async () => {
    const net = fakeNetlify();
    net.sites[1]!.custom_domain = 'taken.example';
    const a = adapter(net);
    const first = failing(a.addDomain(TOKEN, TARGET, 'taken.example'));
    expect((await a.addDomain(TOKEN, TARGET, 'example.com')).name).toBe('example.com');
    expect((await first).code).toBe('domain-in-use');
  });

  it('sends a change once, and reads the site again when its answer is lost', async () => {
    const net = fakeNetlify();
    const a = adapter(net);
    net.intercept = (r) => (r.method === 'PATCH' ? 'lost' : undefined);
    expect((await a.addDomain(TOKEN, TARGET, 'example.com')).status).toBe('waiting-dns');
    expect(net.patches()).toHaveLength(1);
    await a.removeDomain(TOKEN, TARGET, 'example.com');
    expect(net.patches()).toHaveLength(2);
    expect(net.site.custom_domain).toBeNull();
  });

  it('does not know the outcome when a lost or failed change is not on the site', async () => {
    const net = fakeNetlify();
    const a = adapter(net);
    for (const reply of ['lost-untaken', { status: 502 }] as const) {
      net.requests.length = 0;
      net.intercept = (r) => (r.method === 'PATCH' ? reply : undefined);
      expect((await failing(a.addDomain(TOKEN, TARGET, 'example.com'))).code).toBe('outcome-unknown');
      expect(net.patches()).toHaveLength(1);
    }
  });

  it('reports a domain it added even when the caller stops before its certificate is read', async () => {
    const net = fakeNetlify();
    const stop = new AbortController();
    net.intercept = (r) => {
      if (!r.path.endsWith('/ssl')) return undefined;
      stop.abort();
      return { status: 503 };
    };
    // A subdomain with a zone of its own is still given records that can go there.
    const a = adapter(net, { ownsZone: async () => true });
    expect(await a.addDomain(TOKEN, TARGET, 'team.example.com', stop.signal)).toEqual(
      waiting('team.example.com', apexRecord('team.example.com'))
    );
    expect(net.site.custom_domain).toBe('team.example.com');
  });

  it('reads the site again when the caller stops while a change is under way', async () => {
    const net = fakeNetlify();
    const stop = new AbortController();
    net.intercept = (r) => {
      if (r.method !== 'PATCH') return undefined;
      stop.abort();
      return 'lost';
    };
    expect((await adapter(net).addDomain(TOKEN, TARGET, 'example.com', stop.signal)).name).toBe('example.com');
    expect(net.patches()).toHaveLength(1);
  });

  it('changes nothing once stopped before the change is sent', async () => {
    const net = fakeNetlify();
    const stop = new AbortController();
    net.intercept = (r) => {
      if (r.method === 'GET') stop.abort();
      return undefined;
    };
    expect((await failing(adapter(net).addDomain(TOKEN, TARGET, 'example.com', stop.signal))).code).toBe('cancelled');
    expect(net.patches()).toEqual([]);
  });
});
