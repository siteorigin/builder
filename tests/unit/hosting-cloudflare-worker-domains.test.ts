/**
 * The author's own domains on a Cloudflare Worker (#2647), against a fake of Cloudflare's API (fake-cloudflare.ts) and
 * no network: a domain is attached as a Workers custom domain when its zone is active on the account, refused as needing
 * managed DNS when it is not, reported `issuing-certificate` until it answers over HTTPS and `live` after, never taken
 * from another Worker, and detached by the Worker it is on alone.
 */
import { describe, expect, it } from 'vitest';
import { createCloudflareAdapter } from '../../src/main/hosting/cloudflare';
import { HostingError, type EnvTarget } from '../../src/main/hosting/provider';
import { fakeCloudflare, refusal, type FakeRequest } from './fake-cloudflare';

const TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';
const ZONE = '023e105f4ecef8ad9ca31a8372d0c353';
const TARGET: EnvTarget = { accountId: ACCOUNT, kind: 'worker', siteId: 'bookshop' };

/** A Cloudflare with one account, the zone example.com on it (active), and the Workers `bookshop` and `agency`. */
async function setup() {
  const cf = fakeCloudflare({ token: TOKEN });
  cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
  cf.workerSubdomains.set(ACCOUNT, 'bookshop-team');
  cf.zones.push({ id: ZONE, name: 'example.com', account: ACCOUNT, status: 'active', records: [] });
  const adapter = createCloudflareAdapter({ fetch: cf.fetch, probe: cf.probe, sleep: async () => undefined });
  await adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'bookshop', kind: 'worker' });
  await adapter.createSite(TOKEN, { accountId: ACCOUNT, name: 'agency', kind: 'worker' });
  cf.requests.splice(0);
  return { cf, adapter, domains: () => cf.workerDomains.get(ACCOUNT) ?? [] };
}

async function failure(p: Promise<unknown>): Promise<HostingError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HostingError) return e;
    throw e;
  }
  throw new Error('expected a failure');
}

const writes = (requests: FakeRequest[]) =>
  requests.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path.replace(`/accounts/${ACCOUNT}`, '')}`);

describe('a Cloudflare Worker’s own domains', () => {
  it('are claimed for Workers, with every domain method', () => {
    const adapter = createCloudflareAdapter({ fetch: fakeCloudflare({ token: TOKEN }).fetch });
    expect(adapter.capabilities.targets.worker?.domains).toBe(true);
    expect([adapter.addDomain, adapter.listDomains, adapter.getDomain, adapter.removeDomain].every((f) => typeof f === 'function')).toBe(
      true
    );
  });

  it('attaches a domain whose zone is on the account, to the most specific zone, with no records for the author to add', async () => {
    const { cf, adapter, domains } = await setup();
    cf.zones.push({ id: 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6', name: 'shop.example.com', account: ACCOUNT, status: 'active', records: [] });
    const d = await adapter.addDomain!(TOKEN, TARGET, 'www.shop.example.com');
    expect(d).toEqual({ name: 'www.shop.example.com', status: 'issuing-certificate', records: [], needsManagedDns: false });
    expect(domains()).toMatchObject([
      { hostname: 'www.shop.example.com', service: 'bookshop', zone_id: 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6' }
    ]);
    const put = cf.requests.find((r) => r.method === 'PUT')!;
    expect(put.json).toEqual({ hostname: 'www.shop.example.com', service: 'bookshop', zone_id: 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6' });
    // The zone is found by asking for each parent name in turn, on this account alone.
    expect(
      cf.requests.filter((r) => r.path.startsWith('/zones')).map((r) => new URLSearchParams(r.path.split('?')[1]).get('name'))
    ).toEqual(['www.shop.example.com', 'shop.example.com']);
    expect(cf.requests.filter((r) => r.path.startsWith('/zones')).every((r) => r.path.includes(`account.id=${ACCOUNT}`))).toBe(true);

    // An apex is attached the same way.
    expect(await adapter.addDomain!(TOKEN, TARGET, 'example.com')).toMatchObject({ name: 'example.com', status: 'issuing-certificate' });
    expect(domains().map((x) => x.hostname)).toEqual(['www.shop.example.com', 'example.com']);
  });

  it('refuses a domain whose zone is not on the account, or not active yet, as needing managed DNS, writing nothing', async () => {
    const { cf, adapter, domains } = await setup();
    const missing = await failure(adapter.addDomain!(TOKEN, TARGET, 'www.bookshop.co.uk'));
    expect(missing.code).toBe('managed-dns-required');
    expect(missing.message).toContain('www.bookshop.co.uk');
    expect(missing.message).toContain('nameservers');
    // A zone the token cannot see is listed as none: the permission is named too.
    expect(missing.message).toContain('Zone › Zone › Read');

    cf.zones.push({ id: 'c1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6', name: 'bookshop.co.uk', account: ACCOUNT, status: 'pending', records: [] });
    const pending = await failure(adapter.addDomain!(TOKEN, TARGET, 'www.bookshop.co.uk'));
    expect(pending.code).toBe('managed-dns-required');
    expect(pending.message).toContain('bookshop.co.uk is on this Cloudflare account');
    expect(writes(cf.requests)).toEqual([]);
    expect(domains()).toEqual([]);
  });

  it('names the zone permission when the token cannot read zones', async () => {
    const { cf, adapter } = await setup();
    cf.zonesDenied.add(ACCOUNT);
    const e = await failure(adapter.addDomain!(TOKEN, TARGET, 'www.example.com'));
    expect(e.code).toBe('auth-rejected');
    expect(e.message).toContain('Zone › Zone › Read');
    expect(writes(cf.requests)).toEqual([]);
  });

  it('reports a domain the Worker has, or refuses one another Worker has, without reading zones', async () => {
    const { cf, adapter } = await setup();
    await adapter.addDomain!(TOKEN, TARGET, 'www.example.com');
    await adapter.addDomain!(TOKEN, { ...TARGET, siteId: 'agency' }, 'shop.example.com');
    cf.zonesDenied.add(ACCOUNT);
    cf.requests.splice(0);
    expect(await adapter.addDomain!(TOKEN, TARGET, 'www.example.com')).toMatchObject({ name: 'www.example.com' });
    expect((await failure(adapter.addDomain!(TOKEN, TARGET, 'shop.example.com'))).code).toBe('domain-in-use');
    expect(cf.requests.some((r) => r.path.startsWith('/zones'))).toBe(false);
  });

  it('asks who has the name again just before attaching it', async () => {
    const { cf, adapter, domains } = await setup();
    // Attached to another Worker while the zone is looked up.
    cf.hook = (r) => {
      if (r.path.startsWith('/zones') && !domains().length)
        domains().push({
          id: 'dom-agency',
          hostname: 'www.example.com',
          service: 'agency',
          environment: 'production',
          zone_id: ZONE,
          zone_name: 'example.com',
          cert_id: 'c',
          enabled: true,
          previews_enabled: false
        });
      return undefined;
    };
    expect((await failure(adapter.addDomain!(TOKEN, TARGET, 'www.example.com'))).code).toBe('domain-in-use');
    expect(writes(cf.requests)).toEqual([]);
    expect(domains()).toMatchObject([{ service: 'agency' }]);
  });

  it('takes a row whose ID cannot be read as still saying whose the name is', async () => {
    const { cf, adapter } = await setup();
    const odd = (service: string) => ({ id: 'not an id!', hostname: 'www.example.com', service, environment: 'production', enabled: true });
    let service = 'agency';
    cf.hook = (r) =>
      r.method === 'GET' && r.path.includes('/workers/domains')
        ? new Response(JSON.stringify({ success: true, errors: [], messages: [], result: [odd(service)] }), { status: 200 })
        : undefined;
    expect((await failure(adapter.addDomain!(TOKEN, TARGET, 'www.example.com'))).code).toBe('domain-in-use');
    service = 'bookshop';
    expect((await adapter.listDomains!(TOKEN, TARGET)).map((d) => d.name)).toEqual(['www.example.com']);
    // It cannot be removed by an ID that is none: said, and nothing sent.
    expect((await failure(adapter.removeDomain!(TOKEN, TARGET, 'www.example.com'))).code).toBe('failed');
    expect(writes(cf.requests)).toEqual([]);
  });

  it('goes from issuing a certificate to live once the domain answers over HTTPS', async () => {
    const { cf, adapter } = await setup();
    expect((await adapter.addDomain!(TOKEN, TARGET, 'www.example.com')).status).toBe('issuing-certificate');
    expect((await adapter.getDomain!(TOKEN, TARGET, 'www.example.com')).status).toBe('issuing-certificate');
    // No answer in time is not taken as live.
    cf.unanswered.add('www.example.com');
    expect((await adapter.getDomain!(TOKEN, TARGET, 'www.example.com')).status).toBe('issuing-certificate');
    cf.unanswered.clear();
    cf.serving.add('www.example.com');
    expect(await adapter.getDomain!(TOKEN, TARGET, 'www.example.com')).toEqual({
      name: 'www.example.com',
      status: 'live',
      records: [],
      needsManagedDns: false
    });
    expect(await adapter.listDomains!(TOKEN, TARGET)).toEqual([
      { name: 'www.example.com', status: 'live', records: [], needsManagedDns: false }
    ]);
  });

  it('says a domain turned off at Cloudflare has failed, without asking it', async () => {
    const { cf, adapter, domains } = await setup();
    await adapter.addDomain!(TOKEN, TARGET, 'www.example.com');
    domains()[0].enabled = false;
    cf.probed.splice(0);
    expect(await adapter.getDomain!(TOKEN, TARGET, 'www.example.com')).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('turned off')
    });
    expect(cf.probed).toEqual([]);
  });

  it('adds a domain the Worker has again without writing, and never takes one another Worker has', async () => {
    const { cf, adapter, domains } = await setup();
    await adapter.addDomain!(TOKEN, { ...TARGET, siteId: 'agency' }, 'www.example.com');
    cf.requests.splice(0);
    const taken = await failure(adapter.addDomain!(TOKEN, TARGET, 'WWW.Example.com'));
    expect(taken.code).toBe('domain-in-use');
    expect(taken.message).toContain('agency');
    expect(writes(cf.requests)).toEqual([]);
    expect(domains()).toMatchObject([{ hostname: 'www.example.com', service: 'agency' }]);

    await adapter.addDomain!(TOKEN, TARGET, 'shop.example.com');
    cf.requests.splice(0);
    expect(await adapter.addDomain!(TOKEN, TARGET, 'shop.example.com')).toMatchObject({ name: 'shop.example.com' });
    expect(writes(cf.requests)).toEqual([]);
    // Each Worker lists its own.
    expect((await adapter.listDomains!(TOKEN, TARGET)).map((d) => d.name)).toEqual(['shop.example.com']);
    expect((await adapter.listDomains!(TOKEN, { ...TARGET, siteId: 'agency' })).map((d) => d.name)).toEqual(['www.example.com']);
  });

  it('refuses a workers.dev address and a name that is no domain, and leaves a Pages project’s domains to the project', async () => {
    const { cf, adapter, domains } = await setup();
    expect((await failure(adapter.addDomain!(TOKEN, TARGET, 'bookshop.bookshop-team.workers.dev'))).code).toBe('invalid');
    expect((await failure(adapter.addDomain!(TOKEN, TARGET, 'https://example.com/'))).code).toBe('invalid');
    expect(writes(cf.requests)).toEqual([]);
    // A Pages project's domains are its own (cloudflare-domains.ts): the Workers' are never asked for or changed.
    const pages: EnvTarget = { accountId: ACCOUNT, kind: 'pages', siteId: 'bookshop' };
    for (const call of [
      adapter.listDomains!(TOKEN, pages),
      adapter.getDomain!(TOKEN, pages, 'www.example.com'),
      adapter.removeDomain!(TOKEN, pages, 'www.example.com')
    ])
      await call.catch(() => undefined);
    expect(cf.requests.length).toBeGreaterThan(0);
    expect(cf.requests.filter((r) => r.path.includes('/workers/'))).toEqual([]);
    expect(domains()).toEqual([]);
  });

  it('says a domain the Worker does not have is not found, and removes only the Worker’s own', async () => {
    const { cf, adapter, domains } = await setup();
    expect((await failure(adapter.getDomain!(TOKEN, TARGET, 'www.example.com'))).code).toBe('not-found');
    await adapter.addDomain!(TOKEN, { ...TARGET, siteId: 'agency' }, 'www.example.com');
    await adapter.addDomain!(TOKEN, TARGET, 'shop.example.com');
    expect((await failure(adapter.getDomain!(TOKEN, TARGET, 'www.example.com'))).code).toBe('not-found');

    // Another Worker's domain, and one nobody has, are left alone: removing them does nothing.
    cf.requests.splice(0);
    await adapter.removeDomain!(TOKEN, TARGET, 'www.example.com');
    await adapter.removeDomain!(TOKEN, TARGET, 'nothing.example.com');
    expect(writes(cf.requests)).toEqual([]);

    await adapter.removeDomain!(TOKEN, TARGET, 'shop.example.com');
    expect(domains().map((d) => d.hostname)).toEqual(['www.example.com']);
    expect(await adapter.listDomains!(TOKEN, TARGET)).toEqual([]);
    // Gone at Cloudflare in between: done already.
    await adapter.addDomain!(TOKEN, TARGET, 'shop.example.com');
    cf.hook = (r) => {
      if (r.method !== 'DELETE') return undefined;
      domains().splice(
        domains().findIndex((d) => d.hostname === 'shop.example.com'),
        1
      );
      return refusal(404, 100114, 'Domain not found.');
    };
    await adapter.removeDomain!(TOKEN, TARGET, 'shop.example.com');
    // A refusal is said, and the domain stays.
    await adapter.addDomain!(TOKEN, TARGET, 'shop.example.com');
    cf.hook = (r) => (r.method === 'DELETE' ? refusal(403, 10000, 'Authentication error') : undefined);
    expect((await failure(adapter.removeDomain!(TOKEN, TARGET, 'shop.example.com'))).code).toBe('auth-rejected');
    expect(domains().map((d) => d.hostname)).toContain('shop.example.com');
  });

  it('reads only the Worker’s own production domains from what Cloudflare sends, and only the account’s zones', async () => {
    const { cf, adapter } = await setup();
    await adapter.addDomain!(TOKEN, TARGET, 'www.example.com');
    const row = (hostname: string, service: string, environment = 'production') => ({
      id: `x-${hostname.length}-${service}-${environment}`,
      hostname,
      service,
      environment,
      zone_id: ZONE,
      zone_name: 'example.com',
      cert_id: 'c',
      enabled: true,
      previews_enabled: false
    });
    // Cloudflare's filters ignored: every row of the account, another Worker's and a staging one among them.
    cf.hook = (r) =>
      r.method === 'GET' && r.path.includes('/workers/domains')
        ? new Response(
            JSON.stringify({
              success: true,
              errors: [],
              messages: [],
              result: [
                row('www.example.com', 'bookshop'),
                row('other.example.com', 'agency'),
                row('staging.example.com', 'bookshop', 'staging'),
                row('www.example.com', 'bookshop', 'staging')
              ]
            }),
            { status: 200 }
          )
        : undefined;
    expect((await adapter.listDomains!(TOKEN, TARGET)).map((d) => d.name)).toEqual(['www.example.com']);
    expect((await failure(adapter.getDomain!(TOKEN, TARGET, 'other.example.com'))).code).toBe('not-found');
    expect((await failure(adapter.getDomain!(TOKEN, TARGET, 'staging.example.com'))).code).toBe('not-found');
    expect((await failure(adapter.addDomain!(TOKEN, TARGET, 'other.example.com'))).code).toBe('domain-in-use');

    // A zone of the same name on another account is not this account's.
    cf.hook = (r) =>
      r.path.startsWith('/zones')
        ? new Response(
            JSON.stringify({
              success: true,
              errors: [],
              messages: [],
              result: [
                { id: ZONE, name: new URLSearchParams(r.path.split('?')[1]).get('name'), status: 'active', account: { id: 'f'.repeat(32) } }
              ]
            }),
            { status: 200 }
          )
        : undefined;
    expect((await failure(adapter.addDomain!(TOKEN, TARGET, 'new.example.com'))).code).toBe('managed-dns-required');
  });

  it('names the Workers Routes permission when Cloudflare refuses the attach', async () => {
    const { cf, adapter } = await setup();
    cf.hook = (r) => (r.method === 'PUT' ? refusal(403, 10000, 'Authentication error') : undefined);
    expect(await failure(adapter.addDomain!(TOKEN, TARGET, 'www.example.com'))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Zone › Workers Routes › Edit')
    });
  });

  it('says a Worker that is gone, and a token without the Workers permission, as the publish does', async () => {
    const { cf, adapter } = await setup();
    cf.workers.get(ACCOUNT)!.delete('bookshop');
    expect(await failure(adapter.addDomain!(TOKEN, TARGET, 'www.example.com'))).toMatchObject({
      code: 'not-found',
      message: expect.stringContaining('no Worker named bookshop')
    });
    cf.workersDenied.add(ACCOUNT);
    expect(await failure(adapter.listDomains!(TOKEN, TARGET))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Workers Scripts')
    });
  });

  it('sends the attach once, and asks Cloudflare again when its answer is lost', async () => {
    const { cf, adapter, domains } = await setup();
    // Attached, and the answer lost on the way back.
    cf.hook = (r) => {
      if (r.method !== 'PUT') return undefined;
      domains().push({
        id: 'dom-lost',
        hostname: 'www.example.com',
        service: 'bookshop',
        environment: 'production',
        zone_id: ZONE,
        zone_name: 'example.com',
        cert_id: 'c',
        enabled: true,
        previews_enabled: false
      });
      throw new TypeError('fetch failed');
    };
    expect(await adapter.addDomain!(TOKEN, TARGET, 'www.example.com')).toMatchObject({
      name: 'www.example.com',
      status: 'issuing-certificate'
    });
    expect(cf.requests.filter((r) => r.method === 'PUT')).toHaveLength(1);

    // Busy, and not attached: said so, never sent again.
    cf.requests.splice(0);
    cf.hook = (r) => (r.method === 'PUT' ? refusal(503, 10013, 'Service unavailable') : undefined);
    expect(await failure(adapter.addDomain!(TOKEN, TARGET, 'shop.example.com'))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('did not say whether it attached shop.example.com')
    });
    expect(cf.requests.filter((r) => r.method === 'PUT')).toHaveLength(1);

    // An answer naming something else is checked against what Cloudflare lists.
    cf.hook = (r) => {
      if (r.method !== 'PUT') return undefined;
      return new Response(
        JSON.stringify({
          success: true,
          errors: [],
          messages: [],
          result: { id: 'dom-odd', hostname: 'odd.example.com', service: 'bookshop', environment: 'production', enabled: true }
        }),
        { status: 200 }
      );
    };
    expect(await failure(adapter.addDomain!(TOKEN, TARGET, 'shop.example.com'))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('did not say whether it attached')
    });
    // A timeout after the request went may have attached it, and is asked about the same way.
    cf.hook = (r) => {
      if (r.method !== 'PUT') return undefined;
      domains().push({
        id: 'dom-late',
        hostname: 'late.example.com',
        service: 'bookshop',
        environment: 'production',
        zone_id: ZONE,
        zone_name: 'example.com',
        cert_id: 'c',
        enabled: true,
        previews_enabled: false
      });
      return refusal(408, 0, 'Request timeout');
    };
    expect(await adapter.addDomain!(TOKEN, TARGET, 'late.example.com')).toMatchObject({ name: 'late.example.com' });

    // Cloudflare's own refusal (a DNS record already on the name) is said in its words.
    cf.hook = (r) =>
      r.method === 'PUT' ? refusal(409, 100117, 'Hostname already has externally managed DNS records (A, CNAME, etc).') : undefined;
    expect(await failure(adapter.addDomain!(TOKEN, TARGET, 'shop.example.com'))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('externally managed DNS records')
    });
  });

  it('is called off as the author asks, the request under way included', async () => {
    const { cf, adapter } = await setup();
    const ctrl = new AbortController();
    // The zone's answer never comes: only the request's own signal ends it.
    cf.hook = (r) => {
      if (!r.path.startsWith('/zones')) return undefined;
      setTimeout(() => ctrl.abort(), 0);
      return new Promise<Response>(() => undefined);
    };
    expect((await failure(adapter.addDomain!(TOKEN, TARGET, 'www.example.com', ctrl.signal))).code).toBe('cancelled');
    expect(writes(cf.requests)).toEqual([]);
  });

  it('reports a domain it attached as attached, when asking it over HTTPS is called off', async () => {
    const { cf, domains } = await setup();
    const ctrl = new AbortController();
    const probe = cf.probe;
    cf.probe = async (hostname, signal) => {
      ctrl.abort();
      return probe(hostname, signal);
    };
    const a = createCloudflareAdapter({ fetch: cf.fetch, probe: (h, s) => cf.probe(h, s), sleep: async () => undefined });
    expect(await a.addDomain!(TOKEN, TARGET, 'www.example.com', ctrl.signal)).toEqual({
      name: 'www.example.com',
      status: 'issuing-certificate',
      records: [],
      needsManagedDns: false
    });
    expect(domains().map((d) => d.hostname)).toEqual(['www.example.com']);
  });
});
