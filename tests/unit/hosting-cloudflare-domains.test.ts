/**
 * The author's own domains on Cloudflare Pages projects (#2646), through the hosting contract's domain methods (#2644),
 * against the fake Cloudflare (fake-cloudflare.ts) and no network: a subdomain on outside DNS is given the CNAME to the
 * project's `*.pages.dev` address; a domain whose zone is active on the account is attached and its record added there;
 * an apex without its zone on the account is reported as needing it; each is followed from pending to active; a domain
 * another project has is refused; and a token without the zone or DNS permission is told which one it needs.
 */
import { describe, expect, it } from 'vitest';
import { createCloudflareAdapter } from '../../src/main/hosting/cloudflare';
import {
  grantOf,
  HostingDnsConflict,
  HostingError,
  HostingPermissionRequired,
  signedInAdapter,
  type EnvTarget,
  type HostingProviderAdapter
} from '../../src/main/hosting/provider';
import type { DnsManager } from '../../src/shared/hosting';
import { fakeCloudflare, PENDING_TO_ACTIVE, refusal, type FakeRedirectRule, type FakeZone } from './fake-cloudflare';

const TOKEN = 'cfut_Q7m2Xv9Lk4Rb8Nw3Hc6Tz1Jp5Fd0Gs8Ya';
const ACCOUNT = '9a7806061c88ada191ed06f989cc3dac';
const PAGES_DEV = 'bookshop-4xk.pages.dev';
const TARGET: EnvTarget = { accountId: ACCOUNT, kind: 'pages', siteId: 'bookshop' };

type Domains = Required<
  Pick<HostingProviderAdapter, 'addDomain' | 'listDomains' | 'getDomain' | 'removeDomain' | 'domainDns' | 'redirectWww'>
>;

/**
 * A Cloudflare with one account and its project `bookshop`, the zones given on that account, and the adapter; public
 * DNS says a name is an apex as `apex` does (null: it does not say), and who runs a name's DNS as `ns` does: by
 * default Cloudflare, for a name in any of the fake's zones (on any account), and no one it can say otherwise.
 */
function setup(
  opts: { zones?: Partial<FakeZone>[]; apex?: (name: string) => boolean | null; ns?: (name: string) => DnsManager | null } = {}
) {
  const cf = fakeCloudflare({ token: TOKEN });
  cf.accounts.push({ id: ACCOUNT, name: 'Bookshop Ltd' });
  cf.projects.set(ACCOUNT, [{ name: 'bookshop', subdomain: PAGES_DEV }]);
  for (const [i, z] of (opts.zones ?? []).entries())
    cf.zones.push({ id: `zone${i + 1}`.padEnd(32, '0'), name: 'example.com', account: ACCOUNT, records: [], ...z });
  const asked: string[] = [];
  const managed: string[] = [];
  const adapter = createCloudflareAdapter({
    fetch: cf.fetch,
    sleep: async () => {},
    dnsApex: async (name) => {
      asked.push(name);
      return opts.apex ? opts.apex(name) : name.split('.').length === 2;
    },
    dnsManager: async (name) => {
      managed.push(name);
      if (opts.ns) return opts.ns(name);
      const zone = cf.zones.find((z) => name === z.name || name.endsWith(`.${z.name}`));
      return zone
        ? { zone: zone.name, companies: [{ name: 'Cloudflare', help: 'https://developers.cloudflare.com/dns/' }], nameservers: [] }
        : null;
    }
  }) as HostingProviderAdapter & Domains;
  const attached = () => (cf.domains.get(`${ACCOUNT}/bookshop`) ?? []).map((d) => d.name);
  const writes = () => cf.requests.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);
  return { cf, adapter, asked, managed, attached, writes };
}

const failure = async (p: Promise<unknown>): Promise<HostingError> => {
  const e = await p.then(
    () => null,
    (err: unknown) => err
  );
  expect(e).toBeInstanceOf(HostingError);
  expect((e as Error).message).not.toContain(TOKEN);
  return e as HostingError;
};

describe('Cloudflare Pages custom domains', () => {
  it('claims domains on a Pages project, and leaves a Worker’s to the Worker without touching the Pages project', async () => {
    const { adapter, cf, attached } = setup();
    expect(adapter.capabilities.targets.pages?.domains).toBe(true);
    const worker: EnvTarget = { accountId: ACCOUNT, kind: 'worker', siteId: 'bookshop' };
    for (const p of [
      adapter.addDomain(TOKEN, worker, 'www.example.com'),
      adapter.listDomains(TOKEN, worker),
      adapter.getDomain(TOKEN, worker, 'www.example.com'),
      adapter.removeDomain(TOKEN, worker, 'www.example.com')
    ])
      await p.catch(() => undefined);
    // A Worker's domains are its own (cloudflare-worker-domains.ts): the Pages project's are never asked for.
    expect(cf.requests.length).toBeGreaterThan(0);
    expect(cf.requests.filter((r) => r.path.includes('/pages/'))).toEqual([]);
    expect(attached()).toEqual([]);
  });

  it('gives a subdomain on outside DNS the CNAME to the project’s pages.dev address, and follows it from pending to active', async () => {
    const { adapter, attached, writes, asked } = setup({ apex: () => false });
    const added = await adapter.addDomain(TOKEN, TARGET, 'shop.bookshop.example');
    expect(added).toEqual({
      name: 'shop.bookshop.example',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'shop.bookshop.example', value: PAGES_DEV }],
      needsManagedDns: false
    });
    expect(attached()).toEqual(['shop.bookshop.example']);
    // No zone on the account had it: public DNS said it is no apex, and no DNS record was touched.
    expect(asked).toEqual(['shop.bookshop.example']);
    expect(writes()).toEqual([`POST /accounts/${ACCOUNT}/pages/projects/bookshop/domains`]);

    // Cloudflare sees the CNAME, then issues the certificate.
    expect(await adapter.getDomain(TOKEN, TARGET, 'shop.bookshop.example')).toEqual({
      name: 'shop.bookshop.example',
      status: 'issuing-certificate',
      records: [],
      needsManagedDns: false
    });
    expect(await adapter.getDomain(TOKEN, TARGET, 'shop.bookshop.example')).toEqual({
      name: 'shop.bookshop.example',
      status: 'live',
      records: [],
      needsManagedDns: false
    });
    expect(await adapter.listDomains(TOKEN, TARGET)).toEqual([
      { name: 'shop.bookshop.example', status: 'live', records: [], needsManagedDns: false }
    ]);
  });

  it('attaches an apex whose zone is active on the account and adds its proxied CNAME there, then follows it to live', async () => {
    const { adapter, cf, attached, asked } = setup({ zones: [{ name: 'example.com' }] });
    const added = await adapter.addDomain(TOKEN, TARGET, 'example.com');
    expect(added).toEqual({
      name: 'example.com',
      status: 'verifying',
      records: [],
      needsManagedDns: false,
      added: { zone: 'example.com', account: 'Bookshop Ltd' }
    });
    expect(attached()).toEqual(['example.com']);
    expect(cf.zones[0].records).toEqual([
      expect.objectContaining({ type: 'CNAME', name: 'example.com', content: PAGES_DEV, proxied: true })
    ]);
    // The account's zone said it is an apex: public DNS was not asked.
    expect(asked).toEqual([]);
    // The domain is attached before its record is added: a refusal to attach it leaves the zone as it was.
    const order = cf.requests.filter((r) => r.method === 'POST').map((r) => r.path.replace(/^\/accounts\/[^/]+/, ''));
    expect(order).toEqual(['/pages/projects/bookshop/domains', `/zones/${cf.zones[0].id}/dns_records`]);

    expect((await adapter.getDomain(TOKEN, TARGET, 'example.com')).status).toBe('issuing-certificate');
    expect(await adapter.getDomain(TOKEN, TARGET, 'example.com')).toEqual({
      name: 'example.com',
      status: 'live',
      records: [],
      needsManagedDns: false
    });
  });

  it('adds the record for a subdomain of a zone on the account, keeps a CNAME already there, and never replaces one routing elsewhere', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    expect(await adapter.addDomain(TOKEN, TARGET, 'www.example.com')).toMatchObject({ status: 'verifying', records: [] });
    expect(cf.zones[0].records.map((r) => `${r.type} ${r.name} ${r.content}`)).toEqual([`CNAME www.example.com ${PAGES_DEV}`]);

    // Added again: reported again, with the record it has, and nothing made twice.
    const before = cf.requests.length;
    expect(await adapter.addDomain(TOKEN, TARGET, 'www.example.com')).toMatchObject({
      name: 'www.example.com',
      records: [],
      needsManagedDns: false
    });
    expect(cf.zones[0].records).toHaveLength(1);
    expect(cf.requests.slice(before).filter((r) => r.method === 'POST' && r.path.includes('dns_records'))).toHaveLength(0);

    // A CNAME to one of the project's branches routes the name to the project already: it is kept as it is.
    cf.zones[0].records.push({
      id: 'rec-staging',
      type: 'CNAME',
      name: 'staging.example.com',
      content: `staging.${PAGES_DEV}`,
      proxied: true
    });
    expect(await adapter.addDomain(TOKEN, TARGET, 'staging.example.com')).toMatchObject({ records: [] });
    expect(cf.zones[0].records.filter((r) => r.name === 'staging.example.com')).toHaveLength(1);
    // A name further below the project's address is no branch of it.
    cf.zones[0].records.push({
      id: 'rec-deep',
      type: 'CNAME',
      name: 'deep.example.com',
      content: `old.staging.${PAGES_DEV}`,
      proxied: true
    });
    expect((await failure(adapter.addDomain(TOKEN, TARGET, 'deep.example.com'))).message).toMatch(
      /deep\.example\.com already has a CNAME record/
    );

    // An A record at the name is left alone, and nothing is attached; nor is the token, were Cloudflare to echo it.
    cf.zones[0].records.push({ id: 'rec-token', type: 'CNAME', name: 'echo.example.com', content: `${TOKEN}.example`, proxied: false });
    expect((await failure(adapter.addDomain(TOKEN, TARGET, 'echo.example.com'))).message).toContain('[secret]');
    cf.zones[0].records.push({ id: 'rec-old', type: 'A', name: 'shop.example.com', content: '192.0.2.10', proxied: false });
    const e = await failure(adapter.addDomain(TOKEN, TARGET, 'shop.example.com'));
    expect(e.message).toMatch(/shop\.example\.com already has an A record .*192\.0\.2\.10.*Remove it/);
    cf.zones[0].records.push({ id: 'rec-v6', type: 'AAAA', name: 'v6.example.com', content: '2001:db8::1', proxied: false });
    expect((await failure(adapter.addDomain(TOKEN, TARGET, 'v6.example.com'))).message).toMatch(
      /v6\.example\.com already has an AAAA record/
    );
    expect(attached()).toEqual(['www.example.com', 'staging.example.com']);
  });

  it('treats a subdomain the zone hands to other name servers as outside DNS', async () => {
    const { adapter, cf } = setup({
      zones: [
        {
          name: 'example.com',
          records: [{ id: 'ns1', type: 'NS', name: 'eu.example.com', content: 'ns1.elsewhere.example', proxied: false }]
        }
      ]
    });
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.eu.example.com')).toEqual({
      name: 'shop.eu.example.com',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'shop.eu.example.com', value: PAGES_DEV }],
      needsManagedDns: false
    });
    expect(cf.zones[0].records.map((r) => r.type)).toEqual(['NS']);

    // An NS record below the delegation is shadowed by it: the name is still below eu.example.com's apex.
    cf.zones[0].records.push({ id: 'ns2', type: 'NS', name: 'cart.eu.example.com', content: 'ns1.stale.example', proxied: false });
    expect(await adapter.addDomain(TOKEN, TARGET, 'cart.eu.example.com')).toMatchObject({
      needsManagedDns: false,
      records: [{ type: 'CNAME', value: PAGES_DEV }]
    });
    cf.zones[0].records.pop();

    // The name handed on itself is the apex of a zone kept elsewhere: Pages takes it only with that zone on the account.
    expect(await adapter.addDomain(TOKEN, TARGET, 'eu.example.com')).toEqual({
      name: 'eu.example.com',
      status: 'waiting-dns',
      records: [],
      needsManagedDns: true
    });
    expect(cf.zones[0].records.map((r) => r.type)).toEqual(['NS']);
  });

  it('treats a partial zone, whose DNS is kept elsewhere, as outside DNS', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com', type: 'partial' }] });
    expect(await adapter.addDomain(TOKEN, TARGET, 'www.example.com')).toMatchObject({
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'www.example.com', value: PAGES_DEV }]
    });
    expect(cf.zones[0].records).toEqual([]);
  });

  it('keeps a domain whose record was made though Cloudflare’s reply was lost or refused it as made already, and reports a record gone since', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    const zone = cf.zones[0];
    const made = (name: string) => zone.records.push({ id: `rec-${name}`, type: 'CNAME', name, content: PAGES_DEV, proxied: true });
    // The reply to the record's request is lost after Cloudflare made it.
    cf.hook = (req) => {
      if (req.method !== 'POST' || !req.path.includes('dns_records')) return undefined;
      made('www.example.com');
      throw new TypeError('fetch failed');
    };
    expect(await adapter.addDomain(TOKEN, TARGET, 'www.example.com')).toMatchObject({ status: 'verifying', records: [] });
    // Another add of the same domain made it first, and Cloudflare refuses a second.
    cf.hook = (req) => {
      if (req.method !== 'POST' || !req.path.includes('dns_records')) return undefined;
      made('shop.example.com');
      return new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: 81053, message: 'An A, AAAA, or CNAME record with that host already exists.' }]
        }),
        { status: 400 }
      );
    };
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.example.com')).toMatchObject({ status: 'verifying', records: [] });
    expect(attached()).toEqual(['www.example.com', 'shop.example.com']);
    expect(zone.records.map((r) => r.name)).toEqual(['www.example.com', 'shop.example.com']);

    // The record removed in Cloudflare since: the domain is reported as needing it again.
    cf.hook = null;
    cf.domainStates = [PENDING_TO_ACTIVE[0]];
    zone.records = zone.records.filter((r) => r.name !== 'shop.example.com');
    expect(await adapter.getDomain(TOKEN, TARGET, 'shop.example.com')).toEqual({
      name: 'shop.example.com',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'shop.example.com', value: PAGES_DEV }],
      needsManagedDns: false,
      cloudflareDns: { zone: 'example.com', account: 'Bookshop Ltd' }
    });
  });

  it('lists every domain of the project, 25 to a page, each as far along as Cloudflare has it', async () => {
    const { adapter, cf } = setup({ apex: () => false });
    const live = { status: 'active', verification: { status: 'active' }, validation: { status: 'active' } };
    const names = Array.from({ length: 27 }, (_, i) => `site${String(i).padStart(2, '0')}.bookshop.example`);
    cf.domains.set(
      `${ACCOUNT}/bookshop`,
      names.map((name, i) => ({ name, states: i === 0 ? [PENDING_TO_ACTIVE[0]] : i === 1 ? [PENDING_TO_ACTIVE[1]] : [live], read: 0 }))
    );
    const listed = await adapter.listDomains(TOKEN, TARGET);
    expect(listed.map((d) => d.name)).toEqual(names);
    expect(listed.slice(0, 3)).toEqual([
      { name: names[0], status: 'waiting-dns', records: [{ type: 'CNAME', name: names[0], value: PAGES_DEV }], needsManagedDns: false },
      { name: names[1], status: 'issuing-certificate', records: [], needsManagedDns: false },
      { name: names[2], status: 'live', records: [], needsManagedDns: false }
    ]);
    expect(cf.requests.filter((r) => r.path.includes('/domains?')).map((r) => r.path.split('?')[1])).toEqual([
      'page=1&per_page=25',
      'page=2&per_page=25'
    ]);
  });

  it('reports an apex without its zone on the account as needing its DNS there, and adds its record once the zone is', async () => {
    const { adapter, cf, asked } = setup({ apex: (n) => n === 'bookshop.co.uk' });
    // Cloudflare cannot see a CNAME it does not serve: the domain stays pending.
    cf.domainStates = [PENDING_TO_ACTIVE[0]];
    expect(await adapter.addDomain(TOKEN, TARGET, 'bookshop.co.uk')).toEqual({
      name: 'bookshop.co.uk',
      status: 'waiting-dns',
      records: [],
      needsManagedDns: true
    });
    // Public DNS said so, where counting labels would not have.
    expect(asked).toEqual(['bookshop.co.uk']);
    expect((await adapter.getDomain(TOKEN, TARGET, 'bookshop.co.uk')).needsManagedDns).toBe(true);

    // A zone added but not active yet (its name servers not moved) is not managed DNS either.
    cf.zones.push({ id: 'z'.repeat(32), name: 'bookshop.co.uk', account: ACCOUNT, status: 'pending', records: [] });
    expect((await adapter.getDomain(TOKEN, TARGET, 'bookshop.co.uk')).needsManagedDns).toBe(true);
    expect((await adapter.addDomain(TOKEN, TARGET, 'bookshop.co.uk')).needsManagedDns).toBe(true);
    expect(cf.zones[0].records).toEqual([]);

    // Once it is active, attaching it again adds its record.
    cf.zones[0].status = 'active';
    expect(await adapter.addDomain(TOKEN, TARGET, 'bookshop.co.uk')).toMatchObject({
      status: 'verifying',
      needsManagedDns: false,
      records: []
    });
    expect(cf.zones[0].records.map((r) => `${r.type} ${r.name} ${r.content}`)).toEqual([`CNAME bookshop.co.uk ${PAGES_DEV}`]);
  });

  it('counts a two-label name as an apex when public DNS does not say', async () => {
    const { adapter } = setup({ apex: () => null });
    expect(await adapter.addDomain(TOKEN, TARGET, 'bookshop.example')).toMatchObject({ status: 'waiting-dns', needsManagedDns: true });
    expect(await adapter.addDomain(TOKEN, TARGET, 'www.bookshop.example')).toMatchObject({
      status: 'waiting-dns',
      needsManagedDns: false,
      records: [{ type: 'CNAME', value: PAGES_DEV }]
    });
  });

  it('refuses a domain another project has, and reports one this project has again', async () => {
    const { adapter, cf, attached } = setup();
    cf.projects.set('another', [{ name: 'elsewhere', subdomain: 'elsewhere.pages.dev' }]);
    cf.domains.set('another/elsewhere', [{ name: 'shop.bookshop.example', states: cf.domainStates, read: 0 }]);
    const e = await failure(adapter.addDomain(TOKEN, TARGET, 'shop.bookshop.example'));
    expect(e.code).toBe('domain-in-use');
    expect(e.message).toMatch(/already attached to another Cloudflare Pages project/);
    expect(attached()).toEqual([]);

    await adapter.addDomain(TOKEN, TARGET, 'www.bookshop.example');
    expect((await adapter.addDomain(TOKEN, TARGET, 'www.bookshop.example')).name).toBe('www.bookshop.example');
    expect(attached()).toEqual(['www.bookshop.example']);
  });

  it('finds a domain Cloudflare attached when its reply was lost, rather than saying it failed', async () => {
    const { adapter, cf, attached } = setup({ apex: () => false });
    cf.hook = (req) => {
      if (req.method !== 'POST' || !req.path.endsWith('/domains')) return undefined;
      cf.hook = null;
      cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'shop.bookshop.example', states: cf.domainStates, read: 0 }]);
      throw new TypeError('fetch failed');
    };
    expect((await adapter.addDomain(TOKEN, TARGET, 'shop.bookshop.example')).name).toBe('shop.bookshop.example');
    expect(attached()).toEqual(['shop.bookshop.example']);
    expect(cf.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('names the DNS permission a token lacks before attaching when it may not read records, and gives the record to add in the zone’s account when it may only read them (#3352)', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    cf.dnsDenied.add(cf.zones[0].id);
    const denied = await failure(adapter.addDomain(TOKEN, TARGET, 'www.example.com'));
    expect(denied).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Zone › DNS › Edit permission for example.com')
    });
    expect(cf.requests.filter((r) => r.method === 'POST')).toHaveLength(0);

    cf.dnsDenied.clear();
    cf.dnsReadOnly.add(cf.zones[0].id);
    const waiting = {
      name: 'www.example.com',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'www.example.com', value: PAGES_DEV }],
      needsManagedDns: false,
      cloudflareDns: { zone: 'example.com', account: 'Bookshop Ltd' }
    };
    expect(await adapter.addDomain(TOKEN, TARGET, 'www.example.com')).toEqual(waiting);
    // Attached, and left for the author to add the record: nothing was made, and the domain is not taken off.
    expect(attached()).toEqual(['www.example.com']);
    expect(cf.zones[0].records).toEqual([]);
    expect(cf.requests.filter((r) => r.method === 'DELETE')).toEqual([]);
    expect(await adapter.getDomain(TOKEN, TARGET, 'www.example.com')).toEqual(waiting);
  });

  it('leaves the domain attached when its record was refused and DNS cannot say whether another add made it', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    let reads = 0;
    cf.hook = (req) => {
      if (req.method === 'POST' && req.path.includes('dns_records'))
        return new Response(
          JSON.stringify({
            success: false,
            errors: [{ code: 81053, message: 'An A, AAAA, or CNAME record with that host already exists.' }]
          }),
          { status: 400 }
        );
      if (req.method === 'GET' && req.path.includes('dns_records?name=') && ++reads > 1) throw new TypeError('fetch failed');
      return undefined;
    };
    const e = await failure(adapter.addDomain(TOKEN, TARGET, 'www.example.com'));
    expect(e.message).toMatch(/www\.example\.com stays attached to the project/);
    expect(attached()).toEqual(['www.example.com']);
    expect(cf.requests.filter((r) => r.method === 'DELETE')).toHaveLength(0);
  });

  it('says a domain stays attached when its record could not be added and it could not be taken off', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    cf.hook = (req) =>
      req.method === 'DELETE'
        ? new Response('{"success":false,"errors":[]}', { status: 500 })
        : req.method === 'POST' && req.path.includes('dns_records')
          ? refusal(400, 9005, 'Content for CNAME record is invalid.')
          : undefined;
    const e = await failure(adapter.addDomain(TOKEN, TARGET, 'www.example.com'));
    expect(e.message).toMatch(
      /Content for CNAME record is invalid.*www\.example\.com stays attached to the project: add the CNAME record to bookshop-4xk\.pages\.dev/
    );
    expect(attached()).toEqual(['www.example.com']);
  });

  it('names the zone permission when Cloudflare refuses to list zones, and the Pages permission when it refuses the domain', async () => {
    const { adapter, cf, attached } = setup();
    cf.hook = (req) =>
      req.path.startsWith('/zones')
        ? new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }), { status: 403 })
        : undefined;
    expect(await failure(adapter.addDomain(TOKEN, TARGET, 'www.example.com'))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Zone › Zone › Read')
    });
    expect(attached()).toEqual([]);

    cf.hook = null;
    cf.readOnly.add(ACCOUNT);
    expect(await failure(adapter.addDomain(TOKEN, TARGET, 'www.example.com'))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Account › Cloudflare Pages › Edit')
    });
  });

  it('takes a token that cannot see zones as having none, so the author is given the record to add', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }], apex: () => false });
    cf.zoneRead = false;
    expect(await adapter.addDomain(TOKEN, TARGET, 'www.example.com')).toMatchObject({
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'www.example.com', value: PAGES_DEV }]
    });
    expect(cf.zones[0].records).toEqual([]);
  });

  it('reports the TXT record Cloudflare asks for, and a domain it gave up on with its reason', async () => {
    const { adapter, cf } = setup({ apex: () => false });
    cf.domainStates = [
      {
        status: 'pending',
        verification: { status: 'active' },
        validation: { status: 'pending', method: 'txt', txt_name: '_cf-custom-hostname.shop.bookshop.example', txt_value: 'a1b2c3' }
      }
    ];
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.bookshop.example')).toEqual({
      name: 'shop.bookshop.example',
      status: 'waiting-dns',
      records: [{ type: 'TXT', name: '_cf-custom-hostname.shop.bookshop.example', value: 'a1b2c3' }],
      needsManagedDns: false
    });

    cf.domainStates = [
      {
        status: 'blocked',
        verification: { status: 'blocked', error_message: `CAA records block issuance for ${TOKEN}` },
        validation: { status: 'blocked' }
      }
    ];
    expect(await adapter.addDomain(TOKEN, TARGET, 'blocked.bookshop.example')).toEqual({
      name: 'blocked.bookshop.example',
      status: 'failed',
      reason: expect.stringMatching(/^Cloudflare said: CAA records block issuance/),
      records: [],
      needsManagedDns: false
    });
    expect(JSON.stringify(await adapter.listDomains(TOKEN, TARGET))).not.toContain(TOKEN);
  });

  it('removes a domain with the DNS record the app made for it and nothing else, and takes removing one the project does not have as done (#3326)', async () => {
    const { adapter, cf, attached, writes } = setup({
      zones: [
        {
          name: 'example.com',
          records: [
            { id: 'rec-apex', type: 'A', name: 'example.com', content: '192.0.2.10', proxied: true },
            { id: 'rec-mail', type: 'MX', name: 'example.com', content: 'mail.example.com', proxied: false },
            { id: 'rec-below', type: 'TXT', name: '_acme.www.example.com', content: 'v=1', proxied: false },
            {
              id: 'rec-other',
              type: 'CNAME',
              name: 'blog.example.com',
              content: PAGES_DEV,
              proxied: true,
              comment: 'Custom domain of the Cloudflare Pages project.'
            }
          ]
        }
      ]
    });
    const before = cf.zones[0].records.map((r) => r.id);
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    const made = cf.zones[0].records.find((r) => r.type === 'CNAME' && r.name === 'www.example.com')!;
    expect(made.comment).toBe('Custom domain of the Cloudflare Pages project.');
    const added = writes().length;
    await adapter.removeDomain(TOKEN, TARGET, 'www.example.com');
    expect(attached()).toEqual([]);
    expect(cf.zones[0].records.map((r) => r.id)).toEqual(before);
    expect(writes().slice(added)).toEqual([
      `DELETE /accounts/${ACCOUNT}/pages/projects/bookshop/domains/www.example.com`,
      `DELETE /zones/${cf.zones[0].id}/dns_records/${made.id}`
    ]);

    // Off the project already, with its record left by a removal that was cut short: the record goes.
    cf.zones[0].records.push({ ...made, id: 'rec-orphan' });
    await adapter.removeDomain(TOKEN, TARGET, 'www.example.com');
    expect(cf.zones[0].records.map((r) => r.id)).toEqual(before);
    await adapter.removeDomain(TOKEN, TARGET, 'www.example.com');
    expect(await adapter.listDomains(TOKEN, TARGET)).toEqual([]);
    expect((await failure(adapter.getDomain(TOKEN, TARGET, 'www.example.com'))).code).toBe('not-found');
  });

  it.each([
    ['another comment', { type: 'CNAME', content: PAGES_DEV, comment: 'Added by hand' }],
    ['no comment', { type: 'CNAME', content: PAGES_DEV }],
    [
      'a branch of the project as its target',
      { type: 'CNAME', content: `staging.${PAGES_DEV}`, comment: 'Custom domain of the Cloudflare Pages project.' }
    ],
    [
      'another project as its target',
      { type: 'CNAME', content: 'cafe-9zz.pages.dev', comment: 'Custom domain of the Cloudflare Pages project.' }
    ],
    ['a space after its comment', { type: 'CNAME', content: PAGES_DEV, comment: 'Custom domain of the Cloudflare Pages project. ' }],
    [
      'more in its comment',
      { type: 'CNAME', content: PAGES_DEV, comment: 'Custom domain of the Cloudflare Pages project. Kept for the shop.' }
    ],
    ['another type', { type: 'A', content: '192.0.2.10', comment: 'Custom domain of the Cloudflare Pages project.' }],
    [
      'another type, with everything else the same',
      { type: 'AAAA', content: PAGES_DEV, comment: 'Custom domain of the Cloudflare Pages project.' }
    ]
  ])('leaves a record the app did not make at the name of a domain it removes: %s (#3326)', async (_what, record) => {
    const { adapter, cf, attached, writes } = setup({
      zones: [{ name: 'example.com', records: [{ id: 'rec-own', name: 'www.example.com', proxied: true, ...record }] }]
    });
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'www.example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
    expect(await adapter.domainDns(TOKEN, TARGET, 'www.example.com')).toEqual({ record: 'kept', www: 'kept' });
    expect(await adapter.removeDomain(TOKEN, TARGET, 'www.example.com')).toBeUndefined();
    expect(attached()).toEqual([]);
    expect(cf.zones[0].records.map((r) => r.id)).toEqual(['rec-own']);
    expect(writes()).toEqual([`DELETE /accounts/${ACCOUNT}/pages/projects/bookshop/domains/www.example.com`]);
  });

  it('removes the record of an apex, and of a live domain, which the confirmation is told of first (#3326)', async () => {
    const { adapter, cf, asked, writes } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    for (let i = 0; i < 3; i++) await adapter.getDomain(TOKEN, TARGET, 'example.com');
    expect((await adapter.getDomain(TOKEN, TARGET, 'example.com')).status).toBe('live');
    const before = writes().length;
    // The same apex, with a record of the author's own in place of the app's: told apart.
    const [made] = cf.zones[0].records;
    cf.zones[0].records = [{ ...made, comment: 'Mine' }];
    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com')).toEqual({ record: 'kept', www: 'kept' });
    cf.zones[0].records = [made];
    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com')).toEqual({ record: 'made', www: 'kept' });
    expect(writes()).toHaveLength(before);
    expect(await adapter.removeDomain(TOKEN, TARGET, 'example.com')).toBeUndefined();
    expect(cf.zones[0].records).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('touches no DNS for a domain kept elsewhere: no zone on the account, a partial one, or a name handed to other name servers (#3326)', async () => {
    const made = (name: string) => ({
      id: 'rec-made',
      type: 'CNAME',
      name,
      content: PAGES_DEV,
      proxied: true,
      comment: 'Custom domain of the Cloudflare Pages project.'
    });
    const { adapter, cf, asked, writes, attached } = setup({
      zones: [
        { name: 'partial.example', type: 'partial', records: [made('www.partial.example')] },
        {
          name: 'example.com',
          records: [
            { id: 'ns1', type: 'NS', name: 'eu.example.com', content: 'ns1.elsewhere.example', proxied: false },
            made('shop.eu.example.com')
          ]
        }
      ]
    });
    for (const name of ['www.bookshop.example', 'www.partial.example', 'shop.eu.example.com']) {
      cf.domains.set(`${ACCOUNT}/bookshop`, [{ name, states: PENDING_TO_ACTIVE, read: 0 }]);
      expect(await adapter.domainDns(TOKEN, TARGET, name)).toEqual({ record: 'kept', www: 'kept' });
      expect(await adapter.removeDomain(TOKEN, TARGET, name)).toBeUndefined();
      expect(attached()).toEqual([]);
    }
    expect(writes().filter((w) => w.includes('/zones/'))).toEqual([]);
    // Whether a name is an apex does not matter here: public DNS is not asked.
    expect(asked).toEqual([]);
  });

  it('detaches a domain whose record the token may not delete, and says which record is left (#3326)', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    cf.dnsReadOnly.add(cf.zones[0].id);
    const left = (await adapter.removeDomain(TOKEN, TARGET, 'www.example.com'))?.left;
    expect(left).toMatch(
      /CNAME record SiteOrigin Builder added for it, pointing at bookshop-4xk\.pages\.dev, is still in the Cloudflare DNS of example\.com.*Zone › DNS › Edit permission for example\.com.*Delete it/
    );
    expect(attached()).toEqual([]);
    expect(cf.zones[0].records).toHaveLength(1);

    // The records cannot be read at all: the confirmation and the removal both say it could not be checked.
    cf.dnsDenied.add(cf.zones[0].id);
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'www.example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
    expect(await adapter.domainDns(TOKEN, TARGET, 'www.example.com')).toEqual({ record: 'unknown', www: 'unknown' });
    expect((await adapter.removeDomain(TOKEN, TARGET, 'www.example.com'))?.left).toMatch(
      /could not check its DNS records in Cloudflare\. Checking them takes the Zone › Zone › Read permission, and Zone › DNS › Read or Edit, for its zone\. If www\.example\.com is not added to the project again, look .* for a CNAME record for it that points at this project’s pages\.dev address and has the comment “Custom domain of the Cloudflare Pages project\.”/
    );
    expect(attached()).toEqual([]);
  });

  it('says the record could not be checked when the removal is called off after the domain came off (#3326)', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    const stop = new AbortController();
    cf.hook = (req) => {
      if (req.method === 'GET' && req.path.startsWith('/zones')) stop.abort();
      return undefined;
    };
    expect((await adapter.removeDomain(TOKEN, TARGET, 'www.example.com', stop.signal))?.left).toMatch(
      /www\.example\.com was removed from the project, but SiteOrigin Builder could not check/
    );
    expect(attached()).toEqual([]);
    expect(cf.zones[0].records).toHaveLength(1);
  });

  it('deletes the record when the reply to either removal is lost, and touches no DNS when the domain did not come off (#3326)', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    // Each removal takes effect, and its reply never comes: asked again, Cloudflare says there is no such thing.
    const lost = new Set<string>();
    cf.hook = (req) => {
      if (req.method !== 'DELETE' || lost.has(req.path))
        return lost.has(req.path) && req.path.includes('dns_records')
          ? new Response(JSON.stringify({ success: false, errors: [{ code: 81044, message: 'Record does not exist.' }] }), { status: 404 })
          : undefined;
      lost.add(req.path);
      if (req.path.includes('dns_records')) cf.zones[0].records = [];
      else cf.domains.set(`${ACCOUNT}/bookshop`, []);
      throw new TypeError('fetch failed');
    };
    expect(await adapter.removeDomain(TOKEN, TARGET, 'www.example.com')).toBeUndefined();
    expect(lost.size).toBe(2);
    expect(attached()).toEqual([]);
    expect(cf.zones[0].records).toEqual([]);

    cf.hook = null;
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    cf.hook = (req) => (req.method === 'DELETE' ? new Response('{"success":false,"errors":[]}', { status: 500 }) : undefined);
    await failure(adapter.removeDomain(TOKEN, TARGET, 'www.example.com'));
    expect(attached()).toEqual(['www.example.com']);
    expect(cf.zones[0].records).toHaveLength(1);
    // The lost one was seen to be gone, and never sent again; the second removal, which failed, sent none.
    expect(cf.requests.filter((r) => r.method === 'DELETE' && r.path.includes('dns_records'))).toHaveLength(1);
  });

  it('keeps the record of a domain added again while it was being removed, and waits out a project a moment behind (#3326)', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    // Added again elsewhere once it came off: the add finds the record there, and uses it.
    cf.hook = (req) => {
      if (req.method === 'GET' && req.path.startsWith('/zones') && !attached().length)
        cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'www.example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
      return undefined;
    };
    expect((await adapter.removeDomain(TOKEN, TARGET, 'www.example.com'))?.left).toMatch(
      /The project lists www\.example\.com again, so the CNAME record .* was kept in the Cloudflare DNS of example\.com/
    );
    expect(cf.zones[0].records).toHaveLength(1);

    // Listed at every try, then the last look at the record fails: what the project last said still stands.
    cf.domains.set(`${ACCOUNT}/bookshop`, []);
    let looked = 0;
    let listings = 0;
    cf.hook = (req) => {
      if (req.method === 'GET' && req.path.endsWith('/domains/www.example.com')) {
        listings++;
        return new Response(JSON.stringify({ success: true, errors: [], result: { name: 'www.example.com', status: 'active' } }), {
          status: 200
        });
      }
      if (req.method === 'GET' && req.path.includes('dns_records?name=') && ++looked > 4) throw new TypeError('fetch failed');
      return undefined;
    };
    expect((await adapter.removeDomain(TOKEN, TARGET, 'www.example.com'))?.left).toMatch(/The project lists www\.example\.com again/);
    expect(listings).toBe(3);

    // Still listed for a moment after it came off: asked again, twice if need be, before anything is said.
    let reads = 0;
    cf.hook = (req) =>
      req.method === 'GET' && req.path.endsWith('/domains/www.example.com') && ++reads < 3
        ? new Response(JSON.stringify({ success: true, errors: [], result: { name: 'www.example.com', status: 'active' } }), {
            status: 200
          })
        : undefined;
    expect(await adapter.removeDomain(TOKEN, TARGET, 'www.example.com')).toBeUndefined();
    expect(reads).toBe(3);
    expect(cf.zones[0].records).toEqual([]);
  });

  it('keeps a record repointed while the domain was being removed, and never asks for one with an unreadable ID (#3326)', async () => {
    const { adapter, cf, writes } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    // The records are read once to match, and again before the delete: the author points the record at another site between.
    let looks = 0;
    const betweenLooks = (change: (r: (typeof cf.zones)[0]['records'][0]) => object) => {
      looks = 0;
      cf.hook = (req) => {
        if (req.method === 'GET' && req.path.includes('dns_records?name=') && ++looks === 2)
          cf.zones[0].records = cf.zones[0].records.map((r) => ({ ...r, ...change(r) }));
        return undefined;
      };
    };
    betweenLooks(() => ({ content: 'cafe-9zz.pages.dev' }));
    expect(await adapter.removeDomain(TOKEN, TARGET, 'www.example.com')).toBeUndefined();
    expect(cf.zones[0].records.map((r) => r.content)).toEqual(['cafe-9zz.pages.dev']);

    // Commented on by the author meanwhile: theirs too.
    cf.zones[0].records = [
      {
        id: 'rec-made',
        type: 'CNAME',
        name: 'www.example.com',
        content: PAGES_DEV,
        proxied: true,
        comment: 'Custom domain of the Cloudflare Pages project.'
      }
    ];
    betweenLooks(() => ({ comment: 'Mine now' }));
    expect(await adapter.removeDomain(TOKEN, TARGET, 'www.example.com')).toBeUndefined();
    expect(cf.zones[0].records.map((r) => r.comment)).toEqual(['Mine now']);

    // The project cannot be read again: that is no proof the domain is off it, so the record stays.
    cf.zones[0].records = [
      {
        id: 'rec-made',
        type: 'CNAME',
        name: 'www.example.com',
        content: PAGES_DEV,
        proxied: true,
        comment: 'Custom domain of the Cloudflare Pages project.'
      }
    ];
    cf.hook = (req) =>
      req.method === 'GET' && req.path.endsWith('/domains/www.example.com')
        ? new Response('{"success":false,"errors":[]}', { status: 503 })
        : undefined;
    expect((await adapter.removeDomain(TOKEN, TARGET, 'www.example.com'))?.left).toMatch(
      /may still be in the Cloudflare DNS of example\.com/
    );
    expect(cf.zones[0].records).toHaveLength(1);

    cf.hook = null;
    cf.zones[0].records = [
      {
        id: '..',
        type: 'CNAME',
        name: 'www.example.com',
        content: PAGES_DEV,
        proxied: true,
        comment: 'Custom domain of the Cloudflare Pages project.'
      }
    ];
    const before = writes().length;
    expect((await adapter.removeDomain(TOKEN, TARGET, 'www.example.com'))?.left).toMatch(
      /may still be in the Cloudflare DNS of example\.com/
    );
    expect(
      writes()
        .slice(before)
        .filter((w) => w.includes('/zones/'))
    ).toEqual([]);
  });

  it('goes on to the record when every reply to the removal was lost but the domain came off, and fails when it did not (#3326)', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    cf.hook = (req) => {
      if (req.method !== 'DELETE' || !req.path.includes('/domains/')) return undefined;
      cf.domains.set(`${ACCOUNT}/bookshop`, []);
      throw new TypeError('fetch failed');
    };
    expect(await adapter.removeDomain(TOKEN, TARGET, 'www.example.com')).toBeUndefined();
    expect(attached()).toEqual([]);
    expect(cf.zones[0].records).toEqual([]);

    cf.hook = null;
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    cf.hook = (req) => {
      if (req.method === 'DELETE') throw new TypeError('fetch failed');
      return undefined;
    };
    await failure(adapter.removeDomain(TOKEN, TARGET, 'www.example.com'));
    expect(attached()).toEqual(['www.example.com']);
    expect(cf.zones[0].records).toHaveLength(1);
  });

  it('says only that the record may be left when Cloudflare never answered its delete, and deletes only what it matched before (#3326)', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    cf.hook = (req) => {
      if (req.method === 'DELETE' && req.path.includes('dns_records')) throw new TypeError('fetch failed');
      return undefined;
    };
    const left = (await adapter.removeDomain(TOKEN, TARGET, 'www.example.com'))?.left;
    expect(
      cf.requests.filter((r) => r.method === 'DELETE' && r.path === `/zones/${cf.zones[0].id}/dns_records/${cf.zones[0].records[0].id}`)
    ).toHaveLength(3);
    expect(left).toMatch(/may still be in the Cloudflare DNS of example\.com: Cloudflare did not say whether it was deleted/);
    expect(left).not.toMatch(/is still in/);

    // The delete was lost, and meanwhile the author replaced the record with one that looks the same: another ID, theirs.
    let replaced = false;
    cf.hook = (req) => {
      if (req.method !== 'DELETE' || !req.path.includes('dns_records') || replaced) return undefined;
      replaced = true;
      cf.zones[0].records = cf.zones[0].records.map((r) => ({ ...r, id: 'rec-new' }));
      throw new TypeError('fetch failed');
    };
    expect(await adapter.removeDomain(TOKEN, TARGET, 'www.example.com')).toBeUndefined();
    expect(cf.zones[0].records.map((r) => r.id)).toEqual(['rec-new']);
  });

  it('deletes the app’s record with its proxy turned off, and a record Cloudflare was too busy to delete at first (#3326)', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    cf.zones[0].records = cf.zones[0].records.map((r) => ({ ...r, proxied: false }));
    let busy = 0;
    cf.hook = (req) =>
      req.method === 'DELETE' && req.path.includes('dns_records') && busy++ === 0
        ? new Response('{"success":false,"errors":[]}', { status: 429, headers: { 'Retry-After': '10' } })
        : undefined;
    expect(await adapter.removeDomain(TOKEN, TARGET, 'www.example.com')).toBeUndefined();
    expect(busy).toBe(2);
    expect(cf.zones[0].records).toEqual([]);
  });

  it('looks once more after its last try, and sees that a delete whose reply was lost took effect (#3326)', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    let sent = 0;
    cf.hook = (req) => {
      if (req.method !== 'DELETE' || !req.path.includes('dns_records')) return undefined;
      if (++sent === 3) cf.zones[0].records = [];
      throw new TypeError('fetch failed');
    };
    expect(await adapter.removeDomain(TOKEN, TARGET, 'www.example.com')).toBeUndefined();
    expect(sent).toBe(3);
  });

  it('asks again before each try: a domain added again, or a record repointed, between tries keeps its record (#3326)', async () => {
    for (const change of ['added again', 'repointed'] as const) {
      const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
      await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
      let sent = 0;
      cf.hook = (req) => {
        if (req.method !== 'DELETE' || !req.path.includes('dns_records')) return undefined;
        sent++;
        if (change === 'added again')
          cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'www.example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
        else cf.zones[0].records = cf.zones[0].records.map((r) => ({ ...r, content: 'cafe-9zz.pages.dev' }));
        return new Response('{"success":false,"errors":[]}', { status: 503 });
      };
      const said = await adapter.removeDomain(TOKEN, TARGET, 'www.example.com');
      if (change === 'added again') expect(said?.left).toMatch(/The project lists www\.example\.com again/);
      else expect(said).toBeUndefined();
      expect(sent).toBe(1);
      expect(cf.zones[0].records).toHaveLength(1);
    }
  });

  it('never claims the DNS permission is missing when it was the project that could not be read, and tries a refused delete once (#3326)', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    let sent = 0;
    cf.hook = (req) => {
      if (req.method === 'DELETE' && req.path.includes('dns_records')) sent++;
      return req.method === 'GET' && req.path.endsWith('/domains/www.example.com')
        ? new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }), { status: 403 })
        : undefined;
    };
    const unread = (await adapter.removeDomain(TOKEN, TARGET, 'www.example.com'))?.left;
    expect(unread).toMatch(/may still be in the Cloudflare DNS of example\.com/);
    expect(unread).not.toMatch(/Zone › DNS › Edit/);
    expect(sent).toBe(0);

    cf.hook = (req) => {
      if (req.method !== 'DELETE' || !req.path.includes('dns_records')) return undefined;
      sent++;
      return new Response(JSON.stringify({ success: false, errors: [{ code: 1004, message: 'Bad request' }] }), { status: 400 });
    };
    expect((await adapter.removeDomain(TOKEN, TARGET, 'www.example.com'))?.left).toMatch(/may still be in/);
    expect(sent).toBe(1);
  });

  it('goes on to ask whether a domain came off on time of its own when the removal is called off meanwhile (#3326)', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    const stop = new AbortController();
    cf.hook = (req) => {
      if (req.method !== 'DELETE' || !req.path.includes('/domains/')) return undefined;
      cf.domains.set(`${ACCOUNT}/bookshop`, []);
      stop.abort();
      throw new TypeError('fetch failed');
    };
    expect((await adapter.removeDomain(TOKEN, TARGET, 'www.example.com', stop.signal))?.left).toMatch(/could not check its DNS records/);
    expect(attached()).toEqual([]);
    expect(cf.zones[0].records).toHaveLength(1);
  });

  it('never deletes a record another add made when an add takes its own domain off again (#3326)', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    cf.hook = (req) => {
      if (req.method === 'POST' && req.path.includes('dns_records')) return refusal(400, 9005, 'Content for CNAME record is invalid.');
      // The other add's record lands just after this one looked for it.
      if (req.method === 'DELETE')
        cf.zones[0].records.push({
          id: 'rec-theirs',
          type: 'CNAME',
          name: 'www.example.com',
          content: PAGES_DEV,
          proxied: true,
          comment: 'Custom domain of the Cloudflare Pages project.'
        });
      return undefined;
    };
    await failure(adapter.addDomain(TOKEN, TARGET, 'www.example.com'));
    expect(attached()).toEqual([]);
    expect(cf.zones[0].records.map((r) => r.id)).toEqual(['rec-theirs']);
  });

  it('refuses a name that is no domain without asking Cloudflare', async () => {
    const { adapter, cf } = setup();
    expect((await failure(adapter.addDomain(TOKEN, TARGET, 'https://example.com'))).code).toBe('invalid');
    expect(cf.requests).toHaveLength(0);
  });
});

/**
 * Records already at a domain's name that send it elsewhere (#3327): offered to the author, every one of them, and
 * replaced only once they agree to those very records, in one change Cloudflare makes whole or not at all; what they
 * were is said, and put back in place of the app's CNAME when the domain is removed.
 */
describe('Cloudflare Pages: replacing the records in a domain’s way, and putting them back (#3327)', () => {
  const OLD = [
    { id: 'rec-old4', type: 'A', name: 'shop.example.com', content: '192.0.2.10', proxied: false, ttl: 300 },
    { id: 'rec-old6', type: 'AAAA', name: 'shop.example.com', content: '2001:db8::1', proxied: true, ttl: 1 }
  ];
  const KEPT = [
    { type: 'A', content: '192.0.2.10', proxied: false, ttl: 300 },
    { type: 'AAAA', content: '2001:db8::1', proxied: true, ttl: 1 }
  ];
  /** The zone's records at `name`, each as `type content proxied ttl`. */
  const at = (zone: FakeZone, name = 'shop.example.com') =>
    zone.records.filter((r) => r.name === name).map((r) => `${r.type} ${r.content} ${r.proxied} ${r.ttl ?? 1}`);
  const batches = (cf: ReturnType<typeof setup>['cf']) =>
    cf.requests.filter((r) => r.path.endsWith('/dns_records/batch')).map((r) => r.json);
  /** Agrees to replace exactly what it is asked about, and keeps what it was asked. */
  const agree = () => {
    const asked: HostingDnsConflict[] = [];
    return { asked, replace: (c: HostingDnsConflict) => (asked.push(c), true) };
  };

  it('offers every record in the way, changes nothing until the author agrees, and leaves DNS alone when they do not', async () => {
    const { adapter, cf, attached, writes } = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    const e = await failure(adapter.addDomain(TOKEN, TARGET, 'shop.example.com'));
    expect(e).toBeInstanceOf(HostingDnsConflict);
    const c = e as HostingDnsConflict;
    expect(c.domain).toBe('shop.example.com');
    expect(c.zone).toEqual({ id: cf.zones[0].id, name: 'example.com' });
    expect(c.records).toEqual([
      { id: 'rec-old4', ...KEPT[0] },
      { id: 'rec-old6', ...KEPT[1] }
    ]);
    // Said in full where nothing more is offered: both records, never only the first.
    expect(c.message).toBe(
      'shop.example.com already has 2 records in the Cloudflare DNS of example.com: an A record pointing at 192.0.2.10 and an AAAA record pointing at 2001:db8::1 (proxied). Remove them in Cloudflare’s DNS settings, then add the domain again.'
    );

    // Asked, and the author does not agree (Cancel): nothing is attached or written.
    const asked: HostingDnsConflict[] = [];
    await failure(adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, (found) => (asked.push(found), false)));
    expect(asked.map((x) => x.records.map((r) => r.id))).toEqual([['rec-old4', 'rec-old6']]);
    expect(writes()).toEqual([]);
    expect(attached()).toEqual([]);
    expect(at(cf.zones[0])).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1']);
  });

  it('replaces them with the project’s CNAME in one change after attaching the domain, and says what they were', async () => {
    const { adapter, cf, attached } = setup({
      zones: [
        {
          name: 'example.com',
          records: [
            ...OLD.map((r) => ({ ...r })),
            { id: 'rec-txt', type: 'TXT', name: 'mail.example.com', content: 'v=spf1 -all', proxied: false }
          ]
        }
      ]
    });
    const { asked, replace } = agree();
    const added = await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, replace);
    expect(added).toEqual({
      name: 'shop.example.com',
      status: 'verifying',
      records: [],
      needsManagedDns: false,
      added: { zone: 'example.com', account: 'Bookshop Ltd' },
      replaced: { zoneId: cf.zones[0].id, records: KEPT }
    });
    expect(attached()).toEqual(['shop.example.com']);
    // Asked about once, before anything changed; another name's record is never touched.
    expect(asked).toHaveLength(1);
    expect(batches(cf)).toEqual([
      {
        deletes: [{ id: 'rec-old4' }, { id: 'rec-old6' }],
        posts: [
          {
            type: 'CNAME',
            name: 'shop.example.com',
            content: PAGES_DEV,
            proxied: true,
            ttl: 1,
            comment: 'Custom domain of the Cloudflare Pages project.'
          }
        ]
      }
    ]);
    expect(at(cf.zones[0])).toEqual([`CNAME ${PAGES_DEV} true 1`]);
    expect(at(cf.zones[0], 'mail.example.com')).toEqual(['TXT v=spf1 -all false 1']);
    // The domain is attached first: a refusal to attach it leaves the zone as it was.
    const order = cf.requests.filter((r) => r.method === 'POST').map((r) => r.path.replace(/^\/accounts\/[^/]+/, ''));
    expect(order).toEqual(['/pages/projects/bookshop/domains', `/zones/${cf.zones[0].id}/dns_records/batch`]);
  });

  it('replaces a CNAME to another host, and keeps its name as a host name', async () => {
    const { adapter, cf } = setup({
      zones: [
        {
          name: 'example.com',
          records: [{ id: 'rec-cname', type: 'CNAME', name: 'www.example.com', content: 'Old-Host.Example.NET', proxied: false, ttl: 3600 }]
        }
      ]
    });
    const added = await adapter.addDomain(TOKEN, TARGET, 'www.example.com', undefined, () => true);
    expect(added.replaced).toEqual({
      zoneId: cf.zones[0].id,
      records: [{ type: 'CNAME', content: 'old-host.example.net', proxied: false, ttl: 3600 }]
    });
    expect(at(cf.zones[0], 'www.example.com')).toEqual([`CNAME ${PAGES_DEV} true 1`]);
    // And put back as it was, in place of the app's own.
    cf.requests.length = 0;
    expect(await adapter.removeDomain(TOKEN, TARGET, 'www.example.com', undefined, added.replaced)).toBeUndefined();
    expect(at(cf.zones[0], 'www.example.com')).toEqual(['CNAME old-host.example.net false 3600']);
    expect(batches(cf)).toEqual([
      {
        deletes: [{ id: expect.stringMatching(/^made-/) }],
        posts: [{ type: 'CNAME', name: 'www.example.com', content: 'old-host.example.net', proxied: false, ttl: 3600 }]
      }
    ]);
  });

  it('never offers what it could not make again: a record holding the token, or more than it keeps', async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({
      id: `rec-${i}`,
      type: 'A',
      name: 'many.example.com',
      content: `192.0.2.${i + 1}`,
      proxied: false,
      ttl: 1
    }));
    const { adapter, cf, writes } = setup({
      zones: [
        {
          name: 'example.com',
          records: [{ id: 'rec-token', type: 'CNAME', name: 'echo.example.com', content: `${TOKEN}.example`, proxied: false }, ...many]
        }
      ]
    });
    for (const name of ['echo.example.com', 'many.example.com']) {
      const e = await failure(adapter.addDomain(TOKEN, TARGET, name, undefined, () => true));
      expect(e).not.toBeInstanceOf(HostingDnsConflict);
      expect(e.message).toMatch(/Remove (it|them) in Cloudflare’s DNS settings/);
    }
    expect(writes()).toEqual([]);
    expect(cf.zones[0].records).toHaveLength(22);

    // As many as it keeps, several of one type: every one offered.
    cf.zones[0].records = cf.zones[0].records.filter((r) => r.id !== 'rec-20');
    const offered = await failure(adapter.addDomain(TOKEN, TARGET, 'many.example.com'));
    expect(offered).toBeInstanceOf(HostingDnsConflict);
    expect((offered as HostingDnsConflict).records.map((r) => r.content)).toEqual(many.slice(0, 20).map((r) => r.content));
  });

  it('asks again about a record changed while the domain was being attached, and takes the domain off again', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    cf.hook = (req) => {
      // Edited where it is, under the same ID, just after the author agreed.
      if (req.method === 'POST' && req.path.endsWith('/domains')) cf.zones[0].records[0].content = '192.0.2.99';
      return undefined;
    };
    const { asked, replace } = agree();
    const e = await failure(adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, replace));
    expect(e).toBeInstanceOf(HostingDnsConflict);
    expect((e as HostingDnsConflict).records.map((r) => r.content)).toEqual(['192.0.2.99', '2001:db8::1']);
    // Agreed to once, for what was there then: what is there now is not replaced unseen.
    expect(asked).toHaveLength(1);
    expect(batches(cf)).toEqual([]);
    expect(attached()).toEqual([]);
    expect(at(cf.zones[0])).toEqual(['A 192.0.2.99 false 300', 'AAAA 2001:db8::1 true 1']);

    // Its settings alone changed, the proxy or the TTL: asked about again too.
    for (const change of [(r: FakeZone['records'][number]) => (r.proxied = true), (r: FakeZone['records'][number]) => (r.ttl = 600)]) {
      const two = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
      two.cf.hook = (req) => {
        if (req.method === 'POST' && req.path.endsWith('/domains')) change(two.cf.zones[0].records[0]);
        return undefined;
      };
      expect(await failure(two.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true))).toBeInstanceOf(
        HostingDnsConflict
      );
      expect(batches(two.cf)).toEqual([]);
      expect(two.attached()).toEqual([]);
    }
  });

  it('adds the domain as it is when its records were sent to the project by hand while it was being attached', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    cf.hook = (req) => {
      if (req.method === 'POST' && req.path.endsWith('/domains'))
        cf.zones[0].records = [
          ...cf.zones[0].records.filter((r) => r.name !== 'shop.example.com'),
          { id: 'rec-hand', type: 'CNAME', name: 'shop.example.com', content: PAGES_DEV, proxied: true }
        ];
      return undefined;
    };
    const added = await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true);
    // Served already: nothing to replace, nothing kept, and the domain stays.
    expect(added.replaced).toBeUndefined();
    expect(attached()).toEqual(['shop.example.com']);
    expect(cf.requests.filter((r) => r.method !== 'GET' && r.path.includes('/dns_records'))).toEqual([]);
    expect(at(cf.zones[0])).toEqual([`CNAME ${PAGES_DEV} true 1`]);
  });

  it('leaves the records where they were when Cloudflare refuses the change, and takes off the domain it attached', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    cf.hook = (req) =>
      req.path.endsWith('/dns_records/batch')
        ? new Response(JSON.stringify({ success: false, errors: [{ code: 1004, message: 'DNS Validation Error' }] }), { status: 400 })
        : undefined;
    const e = await failure(adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true));
    expect(e).not.toBeInstanceOf(HostingDnsConflict);
    expect(e.message).toMatch(/Its DNS records were left as they were\.$/);
    expect(attached()).toEqual([]);
    expect(at(cf.zones[0])).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1']);

    // Refused by Cloudflare's own rules: another A added in the moment before, which the CNAME can't stand beside.
    const two = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    two.cf.hook = (req) => {
      if (req.path.endsWith('/dns_records/batch'))
        two.cf.zones[0].records.push({ id: 'rec-late', type: 'A', name: 'shop.example.com', content: '198.51.100.7', proxied: false });
      return undefined;
    };
    expect((await failure(two.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true))).message).toMatch(
      /Its DNS records were left as they were\.$/
    );
    expect(two.attached()).toEqual([]);
    expect(at(two.cf.zones[0])).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1', 'A 198.51.100.7 false 1']);
  });

  it('takes a change whose reply was lost as made once its CNAME is there and what it replaced is gone', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    cf.hook = async (req) => {
      if (!req.path.endsWith('/dns_records/batch')) return undefined;
      cf.hook = null;
      await cf.answer(req);
      throw new TypeError('fetch failed');
    };
    const added = await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true);
    expect(added.replaced).toEqual({ zoneId: cf.zones[0].id, records: KEPT });
    expect(attached()).toEqual(['shop.example.com']);
    // Sent once: never again after a reply that was lost.
    expect(batches(cf)).toHaveLength(1);

    // No answer, and the records still there: Cloudflare may make it yet, so the domain stays and the records are said.
    const two = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    two.cf.hook = (req) => {
      if (req.path.endsWith('/dns_records/batch')) throw new TypeError('fetch failed');
      return undefined;
    };
    const pending = (await failure(two.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true))).message;
    expect(pending).not.toMatch(/left as they were/);
    expect(pending).toMatch(
      /shop\.example\.com stays attached to the project: add it again to finish, or remove it\. If its DNS records were replaced after all, they were an A record pointing at 192\.0\.2\.10 and an AAAA record pointing at 2001:db8::1 \(proxied\)\.$/
    );
    expect(two.attached()).toEqual(['shop.example.com']);
    expect(at(two.cf.zones[0])).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1']);

    // Busy, the records still there: an answer that refuses nothing, so the same.
    const busy = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    busy.cf.hook = (req) =>
      req.path.endsWith('/dns_records/batch')
        ? new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Service unavailable' }] }), { status: 503 })
        : undefined;
    expect((await failure(busy.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true))).message).toMatch(
      /stays attached to the project: add it again to finish, or remove it\. If its DNS records were replaced after all/
    );
    expect(busy.attached()).toEqual(['shop.example.com']);

    // Nothing can be read afterwards: the domain stays, and the records it was replacing are said as they were.
    const three = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    let reads = 0;
    three.cf.hook = (req) => {
      if (req.path.endsWith('/dns_records/batch') || (req.method === 'GET' && req.path.includes('dns_records?name=') && ++reads > 2))
        throw new TypeError('fetch failed');
      return undefined;
    };
    expect((await failure(three.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true))).message).toMatch(
      /shop\.example\.com stays attached to the project.*If its DNS records were replaced after all, they were an A record pointing at 192\.0\.2\.10 and an AAAA record pointing at 2001:db8::1 \(proxied\)\./
    );
    expect(three.attached()).toEqual(['shop.example.com']);

    // Made, then its CNAME deleted by someone before it was looked at: nothing says what became of it, so nothing is
    // claimed, the domain stays, and the records are said as they were.
    const four = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    four.cf.hook = async (req) => {
      if (!req.path.endsWith('/dns_records/batch')) return undefined;
      four.cf.hook = null;
      await four.cf.answer(req);
      four.cf.zones[0].records = four.cf.zones[0].records.filter((r) => r.name !== 'shop.example.com');
      throw new TypeError('fetch failed');
    };
    const unsure = (await failure(four.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true))).message;
    expect(unsure).not.toMatch(/left as they were/);
    expect(unsure).toMatch(
      /If its DNS records were replaced after all, they were an A record pointing at 192\.0\.2\.10 and an AAAA record/
    );
    expect(four.attached()).toEqual(['shop.example.com']);

    // A CNAME to another host, with no answer: never taken for the project's own, and said as it was.
    const five = setup({
      zones: [
        {
          name: 'example.com',
          records: [
            { id: 'rec-cname', type: 'CNAME', name: 'shop.example.com', content: 'old-host.example.net', proxied: false, ttl: 3600 }
          ]
        }
      ]
    });
    five.cf.hook = (req) => {
      if (req.path.endsWith('/dns_records/batch')) throw new TypeError('fetch failed');
      return undefined;
    };
    expect((await failure(five.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true))).message).toMatch(
      /If its DNS records were replaced after all, they were a CNAME record pointing at old-host\.example\.net\.$/
    );
    expect(five.attached()).toEqual(['shop.example.com']);
    expect(at(five.cf.zones[0])).toEqual(['CNAME old-host.example.net false 3600']);
  });

  it('looks once more for the records it was replacing when called off mid-change, and never leaves them unsaid', async () => {
    // Made as it was called off: added, with what it replaced, so it can still be kept.
    const one = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    const stop = new AbortController();
    one.cf.hook = async (req) => {
      if (!req.path.endsWith('/dns_records/batch')) return undefined;
      one.cf.hook = null;
      await one.cf.answer(req);
      stop.abort();
      throw new TypeError('aborted');
    };
    expect((await one.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', stop.signal, () => true)).replaced).toEqual({
      zoneId: one.cf.zones[0].id,
      records: KEPT
    });
    expect(one.attached()).toEqual(['shop.example.com']);

    // Called off before it was made: told so, with the records as they are, never as a bare cancel.
    const two = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    const stopTwo = new AbortController();
    two.cf.hook = (req) => {
      if (!req.path.endsWith('/dns_records/batch')) return undefined;
      stopTwo.abort();
      throw new TypeError('aborted');
    };
    const e = await failure(two.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', stopTwo.signal, () => true));
    expect(e.code).toBe('failed');
    expect(e.message).toBe(
      'Cloudflare took too long to answer while replacing the DNS records of shop.example.com. If its DNS records were replaced after all, they were an A record pointing at 192.0.2.10 and an AAAA record pointing at 2001:db8::1 (proxied). shop.example.com stays attached to the project: add it again to finish, or remove it.'
    );
    expect(two.attached()).toEqual(['shop.example.com']);
    expect(at(two.cf.zones[0])).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1']);
  });

  it('keeps what Cloudflare says it deleted, where that differs from what was read', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    cf.hook = async (req) => {
      if (!req.path.endsWith('/dns_records/batch')) return undefined;
      // Edited in the moment between the last look and the change.
      cf.zones[0].records[0].ttl = 600;
      return undefined;
    };
    expect((await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true)).replaced?.records[0]).toEqual({
      type: 'A',
      content: '192.0.2.10',
      proxied: false,
      ttl: 600
    });

    // A reply that leaves out a record's proxy setting or TTL: what was read is kept, never a guess.
    const two = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    two.cf.hook = async (req) => {
      if (!req.path.endsWith('/dns_records/batch')) return undefined;
      two.cf.hook = null;
      const body = (await (await two.cf.answer(req)).json()) as { result: { deletes: Record<string, unknown>[] } };
      body.result.deletes = body.result.deletes.map(({ proxied: _p, ttl: _t, ...d }) => d);
      return new Response(JSON.stringify(body));
    };
    expect((await two.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true)).replaced?.records).toEqual(KEPT);
  });

  /** A project whose domain shop.example.com replaced OLD, as the controller keeps it. */
  async function replaced() {
    const s = setup({ zones: [{ name: 'example.com', records: OLD.map((r) => ({ ...r })) }] });
    const added = await s.adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, () => true);
    s.cf.requests.length = 0;
    return { ...s, restore: added.replaced! };
  }

  it('puts the records back in place of the app’s CNAME, in one change, as they were', async () => {
    const { adapter, cf, attached, restore } = await replaced();
    expect(await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, restore)).toBeUndefined();
    expect(attached()).toEqual([]);
    expect(at(cf.zones[0])).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1']);
    const cname = (cf.requests.find((r) => r.path.endsWith('/dns_records/batch'))!.json as { deletes: { id: string }[] }).deletes;
    expect(cname).toHaveLength(1);
    expect(batches(cf)).toEqual([
      {
        deletes: cname,
        posts: [
          { type: 'A', name: 'shop.example.com', content: '192.0.2.10', proxied: false, ttl: 300 },
          { type: 'AAAA', name: 'shop.example.com', content: '2001:db8::1', proxied: true, ttl: 1 }
        ]
      }
    ]);
  });

  it('removes only the app’s CNAME when the author does not ask for them back', async () => {
    const { adapter, cf, restore } = await replaced();
    expect(restore.records).toHaveLength(2);
    expect(await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com')).toBeUndefined();
    expect(at(cf.zones[0])).toEqual([]);
    expect(batches(cf)).toEqual([]);
  });

  it('puts them back on a name whose CNAME was deleted since, and never twice', async () => {
    const { adapter, cf, restore } = await replaced();
    cf.zones[0].records = cf.zones[0].records.filter((r) => r.name !== 'shop.example.com');
    expect(await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, restore)).toBeUndefined();
    expect(at(cf.zones[0])).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1']);
    expect(batches(cf)).toEqual([{ deletes: [], posts: expect.any(Array) }]);

    // Put back already (a removal whose reply was lost, asked again): nothing is sent.
    cf.requests.length = 0;
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'shop.example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
    expect(await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, restore)).toBeUndefined();
    expect(batches(cf)).toEqual([]);
    expect(at(cf.zones[0])).toHaveLength(2);
  });

  it('takes a change whose reply was lost as made when the records are back, and sends it once', async () => {
    const { adapter, cf, restore } = await replaced();
    cf.hook = async (req) => {
      if (!req.path.endsWith('/dns_records/batch')) return undefined;
      cf.hook = null;
      await cf.answer(req);
      throw new TypeError('fetch failed');
    };
    expect(await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, restore)).toBeUndefined();
    expect(batches(cf)).toHaveLength(1);
    expect(at(cf.zones[0])).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1']);
  });

  it('takes records put back by a try whose reply was lost as back, though the try after it was refused', async () => {
    const { adapter, cf, restore } = await replaced();
    cf.zones[0].records = cf.zones[0].records.filter((r) => r.name !== 'shop.example.com');
    let first: Parameters<typeof cf.answer>[0] | null = null;
    cf.hook = async (req) => {
      if (!req.path.endsWith('/dns_records/batch')) return undefined;
      // The first is made only once the second is on its way, and the second is refused for it.
      if (!first) {
        first = req;
        throw new TypeError('fetch failed');
      }
      cf.hook = null;
      await cf.answer(first);
      return new Response(JSON.stringify({ success: false, errors: [{ code: 81058, message: 'An identical record already exists.' }] }), {
        status: 400
      });
    };
    expect(await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, restore)).toBeUndefined();
    expect(batches(cf)).toHaveLength(2);
    expect(at(cf.zones[0])).toEqual(['A 192.0.2.10 false 300', 'AAAA 2001:db8::1 true 1']);

    // Refused as someone deleted the app's CNAME and put one of them back by hand: said as the name is then.
    const two = await replaced();
    two.cf.hook = (req) => {
      if (!req.path.endsWith('/dns_records/batch')) return undefined;
      two.cf.zones[0].records = [
        ...two.cf.zones[0].records.filter((r) => r.name !== 'shop.example.com'),
        { id: 'rec-hand', type: 'A', name: 'shop.example.com', content: '192.0.2.10', proxied: false, ttl: 300 }
      ];
      return new Response(JSON.stringify({ success: false, errors: [{ code: 1004, message: 'DNS Validation Error' }] }), { status: 400 });
    };
    expect((await two.adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, two.restore))?.left).toBe(
      'shop.example.com was removed from the project. Some of the DNS records it replaced were not put back, as Cloudflare refused them: an AAAA record pointing at 2001:db8::1 (proxied). Add it again in Cloudflare’s DNS settings to send visitors there again.'
    );
  });

  it('puts nothing back over a record someone else put at the name, and says what to add by hand', async () => {
    const { adapter, cf, restore } = await replaced();
    cf.zones[0].records = cf.zones[0].records.filter((r) => r.name !== 'shop.example.com');
    cf.zones[0].records.push({ id: 'rec-new', type: 'A', name: 'shop.example.com', content: '198.51.100.7', proxied: true });
    const left = (await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, restore))?.left;
    expect(left).toBe(
      'shop.example.com was removed from the project. The DNS records it replaced were not put back, as the Cloudflare DNS of example.com has other records for shop.example.com now: an A record pointing at 192.0.2.10 and an AAAA record pointing at 2001:db8::1 (proxied). Add them again in Cloudflare’s DNS settings to send visitors there again.'
    );
    expect(batches(cf)).toEqual([]);
    expect(at(cf.zones[0])).toEqual(['A 198.51.100.7 true 1']);

    // One of them put back by hand beside an AAAA of someone's: only the one not there is said.
    const two = await replaced();
    two.cf.zones[0].records = [
      ...two.cf.zones[0].records.filter((r) => r.name !== 'shop.example.com'),
      { id: 'rec-hand', type: 'A', name: 'shop.example.com', content: '192.0.2.10', proxied: true },
      { id: 'rec-other', type: 'AAAA', name: 'shop.example.com', content: '2001:db8::99', proxied: false }
    ];
    expect((await two.adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, two.restore))?.left).toBe(
      'shop.example.com was removed from the project. Some of the DNS records it replaced were not put back, as the Cloudflare DNS of example.com has other records for shop.example.com now: an AAAA record pointing at 2001:db8::1 (proxied). Add it again in Cloudflare’s DNS settings to send visitors there again.'
    );
    expect(batches(two.cf)).toEqual([]);
    expect(at(two.cf.zones[0])).toEqual(['A 192.0.2.10 true 1', 'AAAA 2001:db8::99 false 1']);
  });

  it('keeps the CNAME of a domain the project lists again, puts nothing back, and says it is still the project’s', async () => {
    const { adapter, cf, restore } = await replaced();
    cf.hook = (req) => {
      // Added again from elsewhere just after it came off.
      if (req.method === 'DELETE' && req.path.includes('/pages/')) {
        cf.hook = null;
        cf.domains.set(`${ACCOUNT}/bookshop`, []);
        cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'shop.example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
        return new Response(JSON.stringify({ success: true, errors: [], result: null }));
      }
      return undefined;
    };
    const said = await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, restore);
    // Still the project's: what adding it replaced stays kept (`listed`), for when it is removed again.
    expect(said).toEqual({
      left: expect.stringMatching(
        /^The project lists shop\.example\.com again, so the CNAME record SiteOrigin Builder added for it.* was kept.* The DNS records it replaced were not put back: removing shop\.example\.com again offers to\.$/
      ),
      listed: true
    });
    expect(batches(cf)).toEqual([]);
    expect(at(cf.zones[0])).toEqual([`CNAME ${PAGES_DEV} true 1`]);
  });

  it('says which records were not put back when the token may not change DNS, or Cloudflare refuses them', async () => {
    const one = await replaced();
    one.cf.dnsReadOnly.add(one.cf.zones[0].id);
    expect((await one.adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, one.restore))?.left).toMatch(
      /is still in the Cloudflare DNS of example\.com, as the API token does not have the Zone › DNS › Edit permission for example\.com.*The DNS records it replaced were not put back: an A record pointing at 192\.0\.2\.10/
    );
    expect(at(one.cf.zones[0])).toEqual([`CNAME ${PAGES_DEV} true 1`]);

    const two = await replaced();
    two.cf.hook = (req) =>
      req.path.endsWith('/dns_records/batch')
        ? new Response(JSON.stringify({ success: false, errors: [{ code: 1004, message: 'DNS Validation Error' }] }), { status: 400 })
        : undefined;
    expect((await two.adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, two.restore))?.left).toMatch(
      /Cloudflare refused to put back the DNS records it replaced, so the CNAME record .* is still in the Cloudflare DNS of example\.com\..*an AAAA record pointing at 2001:db8::1 \(proxied\)\. Add them again/
    );
    expect(batches(two.cf)).toHaveLength(1);
    expect(at(two.cf.zones[0])).toEqual([`CNAME ${PAGES_DEV} true 1`]);
  });

  it('removes the app’s CNAME and names the records when the name’s DNS is in another zone now', async () => {
    const { adapter, cf, restore } = await replaced();
    const left = (await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, { ...restore, zoneId: 'f'.repeat(32) }))?.left;
    expect(left).toMatch(
      /^shop\.example\.com was removed from the project\. The DNS records it replaced were not put back, as shop\.example\.com is no longer in the Cloudflare zone they were in: an A record/
    );
    expect(at(cf.zones[0])).toEqual([]);
    expect(batches(cf)).toEqual([]);
  });
});

describe('Cloudflare Pages: a domain whose zone is on another Cloudflare account (#3352)', () => {
  const AGENCY = 'a9e40fd2c1b847f0a3c5d6e7f8091a2b';
  const OTHER = 'cfut_Zr4Wq8Hn2Mv6Tb1Kx9Pc3Ld7Gs5Fy0Ja';
  const MADE = 'Custom domain of the Cloudflare Pages project.';
  const RECORD = { type: 'CNAME', name: 'shop.example.com', content: PAGES_DEV, proxied: true, ttl: 1, comment: MADE };

  /**
   * The project's Cloudflare, with example.com active on Agency Co's account: reached by the project's own token too
   * (`reach: 'same'`), or only by another connected token (`'other'`). `asked` counts how often the other connections
   * were asked for.
   */
  function across(reach: 'same' | 'other') {
    const s = setup();
    const { cf } = s;
    cf.zones.push({ id: 'agencyzone'.padEnd(32, '0'), name: 'example.com', account: AGENCY, records: [] });
    if (reach === 'same') cf.accounts.push({ id: AGENCY, name: 'Agency Co' });
    else {
      cf.accountNames.set(AGENCY, 'Agency Co');
      cf.others.set(OTHER, { accounts: [AGENCY] });
    }
    const dns = Object.assign(async () => (dns.asked++, [OTHER]), { asked: 0 });
    const zone = cf.zones[0];
    const dnsBy = () =>
      cf.requests
        .filter((r) => r.path.startsWith('/zones/') && r.method !== 'GET')
        .map((r) => `${r.method} ${r.auth === OTHER ? 'other' : r.auth === TOKEN ? 'own' : r.auth}`);
    return { ...s, dns, zone, dnsBy };
  }

  for (const reach of ['same', 'other'] as const) {
    it(`adds a subdomain’s CNAME in the zone on another account the ${reach === 'same' ? 'project’s token' : 'other connected token'} reaches, follows it to live, and removes it there`, async () => {
      const { adapter, cf, dns, zone, attached, dnsBy } = across(reach);
      const added = await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns);
      expect(added).toEqual({
        name: 'shop.example.com',
        status: 'verifying',
        records: [],
        needsManagedDns: false,
        added: { zone: 'example.com', account: 'Agency Co' }
      });
      expect(attached()).toEqual(['shop.example.com']);
      expect(zone.records).toEqual([expect.objectContaining(RECORD)]);
      expect(dnsBy()).toEqual([`POST ${reach === 'same' ? 'own' : 'other'}`]);
      // The project itself is only ever asked with its own token.
      expect(cf.requests.filter((r) => r.path.includes('/pages/')).every((r) => r.auth === TOKEN)).toBe(true);
      // The other connections are asked for only when the project's token finds no zone.
      expect(dns.asked).toBe(reach === 'same' ? 0 : 1);

      expect(await adapter.getDomain(TOKEN, TARGET, 'shop.example.com', undefined, dns)).toMatchObject({
        status: 'issuing-certificate',
        records: []
      });
      expect(await adapter.getDomain(TOKEN, TARGET, 'shop.example.com', undefined, dns)).toMatchObject({ status: 'live', records: [] });
      expect(await adapter.listDomains(TOKEN, TARGET, undefined, dns)).toEqual([
        { name: 'shop.example.com', status: 'live', records: [], needsManagedDns: false }
      ]);

      expect(await adapter.domainDns(TOKEN, TARGET, 'shop.example.com', undefined, dns)).toEqual({ record: 'made', www: 'kept' });
      expect(await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns)).toBeUndefined();
      expect(attached()).toEqual([]);
      expect(zone.records).toEqual([]);
      expect(dnsBy()).toEqual(reach === 'same' ? ['POST own', 'DELETE own'] : ['POST other', 'DELETE other']);
    });
  }

  it('adds a bare domain’s CNAME in a zone on another account, rather than asking for its DNS on the project’s account', async () => {
    const { adapter, dns, zone } = across('other');
    expect(await adapter.addDomain(TOKEN, TARGET, 'example.com', undefined, undefined, dns)).toEqual({
      name: 'example.com',
      status: 'verifying',
      records: [],
      needsManagedDns: false,
      added: { zone: 'example.com', account: 'Agency Co' }
    });
    expect(zone.records).toEqual([expect.objectContaining({ ...RECORD, name: 'example.com' })]);
  });

  it('gives the record to add by hand, as before, when no connected token reaches the zone', async () => {
    const { adapter, zone } = across('other');
    // Without the other connection, the zone is outside what the project's token reaches: public DNS says it is no apex.
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.example.com')).toEqual({
      name: 'shop.example.com',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'shop.example.com', value: PAGES_DEV }],
      needsManagedDns: false
    });
    expect(zone.records).toEqual([]);
  });

  it('adds the record with another connected token that may change the zone’s DNS when the token that found it may only read it', async () => {
    const { adapter, cf, dns, zone, dnsBy } = across('same');
    cf.dnsReadOnly.add(zone.id);
    cf.others.set(OTHER, { accounts: [AGENCY] });
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns)).toMatchObject({
      status: 'verifying',
      added: { zone: 'example.com', account: 'Agency Co' }
    });
    expect(dnsBy()).toEqual(['POST own', 'POST other']);
    expect(zone.records).toEqual([expect.objectContaining(RECORD)]);
    // Removed the same way: refused with the token that found it, deleted with the other.
    await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns);
    expect(zone.records).toEqual([]);
    expect(dnsBy().slice(2)).toEqual(['DELETE own', 'DELETE other']);
  });

  it('gives the record to add in the zone’s account, and keeps the domain attached, when no token may change its DNS', async () => {
    const { adapter, cf, dns, zone, attached } = across('other');
    cf.others.set(OTHER, { accounts: [AGENCY], readOnly: new Set([zone.id]) });
    const waiting = {
      name: 'shop.example.com',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'shop.example.com', value: PAGES_DEV }],
      needsManagedDns: false,
      cloudflareDns: { zone: 'example.com', account: 'Agency Co' }
    };
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns)).toEqual(waiting);
    expect(attached()).toEqual(['shop.example.com']);
    expect(zone.records).toEqual([]);
    expect(await adapter.getDomain(TOKEN, TARGET, 'shop.example.com', undefined, dns)).toEqual(waiting);
    expect(await adapter.listDomains(TOKEN, TARGET, undefined, dns)).toEqual([waiting]);
    // A bare domain there is no longer taken as needing its DNS moved: its record is given in the same way.
    expect(await adapter.addDomain(TOKEN, TARGET, 'example.com', undefined, undefined, dns)).toEqual({
      ...waiting,
      name: 'example.com',
      records: [{ type: 'CNAME', name: 'example.com', value: PAGES_DEV }]
    });
  });

  it('never tries another token after a change that got no answer, as it may have been made', async () => {
    const { adapter, cf, dns, zone, dnsBy } = across('same');
    cf.others.set(OTHER, { accounts: [AGENCY] });
    cf.hook = (req) => (req.method === 'POST' && req.path.startsWith('/zones/') ? refusal(503, 0, 'Service unavailable') : undefined);
    await failure(adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns));
    expect(dnsBy()).toEqual(['POST own']);
    expect(zone.records).toEqual([]);
  });

  it('looks at the record again before deleting it with another token, and leaves one repointed meanwhile', async () => {
    const { adapter, cf, dns, zone, dnsBy } = across('same');
    cf.others.set(OTHER, { accounts: [AGENCY] });
    await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns);
    cf.dnsReadOnly.add(zone.id);
    // The author repoints it in Cloudflare just as the project's token is refused.
    cf.hook = (req) => {
      if (req.method === 'DELETE' && req.path.startsWith('/zones/') && req.auth === TOKEN) zone.records[0].content = 'elsewhere.example';
      return undefined;
    };
    expect(await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns)).toBeUndefined();
    expect(dnsBy()).toEqual(['POST own', 'DELETE own']);
    expect(zone.records).toEqual([expect.objectContaining({ name: 'shop.example.com', content: 'elsewhere.example' })]);
  });

  it('tries no other token after a refusal that is not Cloudflare’s own refusal of the permission', async () => {
    const { adapter, cf, dns, zone, dnsBy } = across('same');
    cf.others.set(OTHER, { accounts: [AGENCY] });
    cf.hook = (req) =>
      req.method === 'POST' && req.path.startsWith('/zones/') ? new Response('<html>Forbidden</html>', { status: 403 }) : undefined;
    await failure(adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns));
    expect(dnsBy()).toEqual(['POST own']);
    expect(zone.records).toEqual([]);
  });

  it('finds the zone with another connected token when the project’s token may not list zones', async () => {
    const { adapter, cf, dns, zone } = across('other');
    cf.zonesDenied.add(ACCOUNT);
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns)).toMatchObject({
      status: 'verifying',
      added: { zone: 'example.com', account: 'Agency Co' }
    });
    expect(zone.records).toEqual([expect.objectContaining(RECORD)]);
    // With no other connection to find it, the zone permission is named, as before.
    expect(await failure(adapter.addDomain(TOKEN, TARGET, 'www.example.com'))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Zone › Zone › Read')
    });
  });

  it('adds the record in an active parent zone while a child zone of the name is not active yet', async () => {
    const { adapter, cf, zone } = across('same');
    cf.zones.push({ id: 'childzone'.padEnd(32, '0'), name: 'shop.example.com', account: ACCOUNT, status: 'pending', records: [] });
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.example.com')).toMatchObject({
      status: 'verifying',
      needsManagedDns: false,
      added: { zone: 'example.com', account: 'Agency Co' }
    });
    expect(zone.records).toEqual([expect.objectContaining(RECORD)]);
  });

  it('takes a name whose own zone is not active yet as an apex, though a parent zone hands a name above it elsewhere', async () => {
    const { adapter, cf } = setup({
      zones: [
        {
          name: 'example.com',
          records: [{ id: 'ns1', type: 'NS', name: 'branch.example.com', content: 'ns1.elsewhere.example', proxied: false }]
        }
      ]
    });
    cf.zones.push({ id: 'pendingzone'.padEnd(32, '0'), name: 'shop.branch.example.com', account: ACCOUNT, status: 'pending', records: [] });
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.branch.example.com')).toEqual({
      name: 'shop.branch.example.com',
      status: 'waiting-dns',
      records: [],
      needsManagedDns: true
    });
  });

  it('gives the record to add by hand, as before, when a zone not active yet sits below a parent whose DNS the token may not read', async () => {
    const { adapter, cf, attached } = setup({
      zones: [
        {
          name: 'example.com',
          records: [{ id: 'ns1', type: 'NS', name: 'branch.example.com', content: 'ns1.elsewhere.example', proxied: false }]
        }
      ]
    });
    cf.zones.push({ id: 'pendingzone'.padEnd(32, '0'), name: 'branch.example.com', account: ACCOUNT, status: 'pending', records: [] });
    cf.dnsDenied.add(cf.zones[0].id);
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.branch.example.com')).toEqual({
      name: 'shop.branch.example.com',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'shop.branch.example.com', value: PAGES_DEV }],
      needsManagedDns: false
    });
    expect(attached()).toEqual(['shop.branch.example.com']);
  });

  it('says the record could not be checked, rather than nothing, when the connection that reaches the zone did not answer', async () => {
    const { adapter, cf, dns, zone, attached } = across('other');
    await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns);
    cf.hook = (req) => (req.auth === OTHER && req.path.startsWith('/zones?') ? refusal(503, 0, 'Service unavailable') : undefined);
    expect(await adapter.domainDns(TOKEN, TARGET, 'shop.example.com', undefined, dns)).toEqual({ record: 'unknown', www: 'unknown' });
    expect((await adapter.removeDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns))?.left).toMatch(
      /^shop\.example\.com was removed from the project, but SiteOrigin Builder could not check its DNS records in Cloudflare\./
    );
    expect(attached()).toEqual([]);
    expect(zone.records).toHaveLength(1);
  });

  it('replaces records in the way only with the token that read them, never another one looked for meanwhile', async () => {
    const { adapter, cf, dns, zone, attached, dnsBy } = across('same');
    cf.others.set(OTHER, { accounts: [AGENCY] });
    zone.records.push({ id: 'rec-old', type: 'A', name: 'shop.example.com', content: '192.0.2.10', proxied: false, ttl: 300 });
    cf.dnsReadOnly.add(zone.id);
    const e = await failure(adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, async () => true, dns));
    expect(e).toMatchObject({ code: 'auth-rejected', message: expect.stringContaining('Zone › DNS › Edit') });
    expect(dnsBy()).toEqual(['POST own']);
    expect(zone.records.map((r) => r.id)).toEqual(['rec-old']);
    expect(attached()).toEqual([]);
  });

  it('gives the record to add by hand when another connection does not answer, rather than failing the add', async () => {
    const { adapter, cf, dns } = across('other');
    cf.hook = (req) => (req.auth === OTHER && req.path.startsWith('/zones?') ? refusal(503, 0, 'Service unavailable') : undefined);
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.bookshop.example', undefined, undefined, dns)).toMatchObject({
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'shop.bookshop.example', value: PAGES_DEV }]
    });
  });

  it('asks again for a zone a token could not read earlier in the call before ruling that token out', async () => {
    const { adapter, cf, dns, zone, dnsBy } = across('same');
    cf.others.set(OTHER, { accounts: [AGENCY], readOnly: new Set([zone.id]) });
    // The project's token gets no answer about zones until the other connection has been refused the record.
    let down = true;
    cf.hook = (req) => {
      if (req.auth === OTHER && req.method === 'POST') down = false;
      return down && req.auth === TOKEN && req.path.startsWith('/zones?') ? refusal(503, 0, 'Service unavailable') : undefined;
    };
    expect(await adapter.addDomain(TOKEN, TARGET, 'shop.example.com', undefined, undefined, dns)).toMatchObject({
      status: 'verifying',
      added: { zone: 'example.com', account: 'Agency Co' }
    });
    expect(dnsBy()).toEqual(['POST other', 'POST own']);
    expect(zone.records).toEqual([expect.objectContaining(RECORD)]);
  });

  it('asks for a zone once a call, however many sibling domains are listed', async () => {
    const { adapter, cf, dns } = across('other');
    cf.others.set(OTHER, { accounts: [AGENCY], readOnly: new Set([cf.zones[0].id]) });
    for (const name of ['a.example.com', 'b.example.com', 'c.example.com'])
      await adapter.addDomain(TOKEN, TARGET, name, undefined, undefined, dns);
    const before = cf.requests.length;
    expect((await adapter.listDomains(TOKEN, TARGET, undefined, dns)).map((d) => d.cloudflareDns?.account)).toEqual([
      'Agency Co',
      'Agency Co',
      'Agency Co'
    ]);
    const asked = cf.requests
      .slice(before)
      .filter((r) => r.path.startsWith('/zones?'))
      .map((r) => `${r.auth === OTHER ? 'other' : 'own'} ${new URL(`https://x${r.path}`).searchParams.get('name')}`);
    // Each name once for each token: the shared parent zone too, not once a domain.
    expect(asked.filter((a) => a.endsWith(' example.com')).sort()).toEqual(['other example.com', 'own example.com']);
    expect(new Set(asked).size).toBe(asked.length);
  });

  it('sends www to a bare domain whose zone is on another account, with the token that reaches it, and takes it away with the domain', async () => {
    const { adapter, dns, zone } = across('other');
    await adapter.addDomain(TOKEN, TARGET, 'example.com', undefined, undefined, dns);
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com', undefined, dns)).toEqual({ status: 'made' });
    expect(zone.redirects?.rules).toHaveLength(1);
    expect(zone.records.map((r) => `${r.type} ${r.name}`)).toEqual(['CNAME example.com', 'AAAA www.example.com']);
    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com', undefined, dns)).toEqual({ record: 'made', www: 'made' });
    await adapter.removeDomain(TOKEN, TARGET, 'example.com', undefined, undefined, dns);
    expect(zone.redirects?.rules).toEqual([]);
    expect(zone.records).toEqual([]);
  });
});

describe('Cloudflare Pages: sending www to a bare domain (#3328)', () => {
  const RULE = {
    expression: 'http.host eq "www.example.com"',
    description: 'Sends www to the custom domain of the Cloudflare Pages project.',
    action: 'redirect',
    action_parameters: {
      from_value: {
        status_code: 301,
        target_url: { expression: 'concat("https://example.com", http.request.uri.path)' },
        preserve_query_string: true
      }
    },
    enabled: true
  };
  const PLACEHOLDER = {
    type: 'AAAA',
    name: 'www.example.com',
    content: '100::',
    proxied: true,
    comment: 'Placeholder for the redirect from www to the custom domain of the Cloudflare Pages project.'
  };
  const shop: FakeRedirectRule = {
    id: 'author-rule'.padEnd(32, '0'),
    expression: 'http.host eq "shop.example.com"',
    description: 'Old shop',
    action: 'redirect',
    action_parameters: { from_value: { status_code: 302, target_url: { value: 'https://example.com/shop' } } }
  };
  const ownRules = (zone: FakeZone) => (zone.redirects?.rules ?? []).filter((r) => r.description === RULE.description);

  it('adds the redirect after the zone’s own rules and the placeholder at www, once, and takes both away with the domain', async () => {
    const { adapter, cf, attached, writes } = setup({
      zones: [{ name: 'example.com', redirects: { id: 'redirects'.padEnd(32, '0'), rules: [{ ...shop }] } }]
    });
    const zone = cf.zones[0];
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    const before = writes().length;
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({ status: 'made' });
    // Any path at www, over HTTP or HTTPS, to the same path and query at the bare domain, in one 301; after the author's rule.
    expect(zone.redirects!.rules).toEqual([shop, { id: expect.any(String), ...RULE }]);
    expect(zone.records).toEqual([
      expect.objectContaining({ type: 'CNAME', name: 'example.com', content: PAGES_DEV }),
      { id: expect.any(String), ttl: 1, ...PLACEHOLDER }
    ]);
    // Appended to the zone's rules, never put in place whole; the rule first, so a refusal of it makes nothing.
    expect(writes().slice(before)).toEqual([
      `POST /zones/${zone.id}/rulesets/${zone.redirects!.id}/rules`,
      `POST /zones/${zone.id}/dns_records`
    ]);

    // Added again: the app's own rule and record are found in place, and nothing is made twice.
    const made = writes().length;
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({ status: 'made' });
    expect(writes()).toHaveLength(made);
    expect(ownRules(zone)).toHaveLength(1);

    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com')).toEqual({ record: 'made', www: 'made' });
    const rule = ownRules(zone)[0];
    const record = zone.records.find((r) => r.type === 'AAAA')!;
    const removing = writes().length;
    expect(await adapter.removeDomain(TOKEN, TARGET, 'example.com')).toBeUndefined();
    expect(attached()).toEqual([]);
    expect(zone.redirects!.rules).toEqual([shop]);
    expect(zone.records).toEqual([]);
    // Detached first, then its CNAME, then the rule, and the placeholder only once the rule is gone: each by its ID.
    expect(writes().slice(removing)).toEqual([
      `DELETE /accounts/${ACCOUNT}/pages/projects/bookshop/domains/example.com`,
      expect.stringMatching(new RegExp(`^DELETE /zones/${zone.id}/dns_records/`)),
      `DELETE /zones/${zone.id}/rulesets/${zone.redirects!.id}/rules/${rule.id}`,
      `DELETE /zones/${zone.id}/dns_records/${record.id}`
    ]);
    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com')).toEqual({ record: 'kept', www: 'kept' });
  });

  it('makes the zone’s redirect entrypoint when it has none, with the one rule', async () => {
    const { adapter, cf, writes } = setup({ zones: [{ name: 'example.com' }] });
    const zone = cf.zones[0];
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    const before = writes().length;
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({ status: 'made' });
    expect(zone.redirects!.rules).toEqual([{ id: expect.any(String), ...RULE }]);
    expect(writes().slice(before)).toEqual([`POST /zones/${zone.id}/rulesets`, `POST /zones/${zone.id}/dns_records`]);
    expect(cf.requests.find((r) => r.method === 'POST' && r.path === `/zones/${zone.id}/rulesets`)!.json).toEqual({
      name: 'default',
      kind: 'zone',
      phase: 'http_request_dynamic_redirect',
      rules: [RULE]
    });
  });

  it('appends to an entrypoint the author made meanwhile, and finds a rule whose reply was lost', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    const zone = cf.zones[0];
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    // Between the read that found no entrypoint and the call to make one, the author made it with a rule of their own.
    cf.hook = (req) => {
      if (req.method !== 'POST' || req.path !== `/zones/${zone.id}/rulesets`) return undefined;
      zone.redirects = { id: 'redirects'.padEnd(32, '0'), rules: [{ ...shop }] };
      return refusal(400, 20021, 'A similar configuration with rules already exists and overwriting will have unintended consequences.');
    };
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({ status: 'made' });
    expect(zone.redirects!.rules).toEqual([shop, { id: expect.any(String), ...RULE }]);

    // The rule made, and its reply lost: looked for, never made twice.
    zone.redirects = { id: 'redirects'.padEnd(32, '0'), rules: [{ ...shop }] };
    zone.records = zone.records.filter((r) => r.type !== 'AAAA');
    cf.hook = (req) => {
      if (req.method !== 'POST' || !req.path.endsWith('/rules')) return undefined;
      zone.redirects!.rules.push({ id: 'lost-rule'.padEnd(32, '0'), ...RULE });
      throw new TypeError('fetch failed');
    };
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({ status: 'made' });
    expect(ownRules(zone)).toHaveLength(1);
    expect(zone.records.filter((r) => r.type === 'AAAA')).toHaveLength(1);
  });

  it('still adds the bare domain with a token that may not make redirects, and names the permission it needs', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    cf.redirectsDenied.add(cf.zones[0].id);
    expect((await adapter.addDomain(TOKEN, TARGET, 'example.com')).name).toBe('example.com');
    const www = await adapter.redirectWww(TOKEN, TARGET, 'example.com');
    expect(www).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(
        /^www\.example\.com is not sent to example\.com: the Cloudflare API token does not have the Zone › Single Redirect › Edit permission for example\.com\. .*add example\.com again\.$/
      )
    });
    expect(attached()).toEqual(['example.com']);
    // Nothing made at www: the rule is asked for first.
    expect(cf.zones[0].records.map((r) => r.name)).toEqual(['example.com']);
    // Nothing of the app's at www to remove, and nothing said of it.
    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com')).toEqual({ record: 'made', www: 'kept' });
    expect(await adapter.removeDomain(TOKEN, TARGET, 'example.com')).toBeUndefined();
  });

  it('skips a zone with all the redirect rules its plan allows, saying why, and makes no record', async () => {
    const { adapter, cf } = setup({
      zones: [{ name: 'example.com', redirects: { id: 'redirects'.padEnd(32, '0'), rules: [{ ...shop }] } }]
    });
    cf.redirectLimit = 1;
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(
        /Cloudflare would not add the redirect rule to example\.com\. Cloudflare said: exceeded maximum number of rules.* \(10 on the Free plan\), delete one/
      )
    });
    expect(cf.zones[0].redirects!.rules).toEqual([shop]);
    expect(cf.zones[0].records.map((r) => r.type)).toEqual(['CNAME']);
  });

  it.each([
    [
      'an address record',
      { type: 'A', content: '192.0.2.10', proxied: true },
      /already has an A record in the Cloudflare DNS of example\.com, pointing at 192\.0\.2\.10, which SiteOrigin Builder leaves as it is/
    ],
    [
      'a CNAME elsewhere',
      { type: 'CNAME', content: 'old-host.example.net', proxied: true },
      /already has a CNAME record .*pointing at old-host\.example\.net/
    ],
    [
      'a CNAME to the bare domain that Cloudflare does not proxy',
      { type: 'CNAME', content: 'example.com', proxied: false },
      /pointing at example\.com, not proxied/
    ],
    [
      'a CNAME to this project',
      { type: 'CNAME', content: PAGES_DEV, proxied: true, comment: 'Custom domain of the Cloudflare Pages project.' },
      /pointing at bookshop-4xk\.pages\.dev/
    ]
  ])('leaves a record already at www as it is, and skips the redirect: %s', async (_what, record, reason) => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com', records: [{ id: 'rec-www', name: 'www.example.com', ...record }] }] });
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({ status: 'skipped', reason: expect.stringMatching(reason) });
    expect(cf.zones[0].redirects).toBeUndefined();
    expect(cf.zones[0].records.find((r) => r.id === 'rec-www')).toMatchObject(record);
    expect(cf.zones[0].records).toHaveLength(2);
  });

  it('takes a proxied CNAME at www to the bare domain as it stands, and leaves it when the domain goes', async () => {
    const own = { id: 'rec-www', type: 'CNAME', name: 'www.example.com', content: 'example.com', proxied: true };
    const { adapter, cf } = setup({ zones: [{ name: 'example.com', records: [{ ...own }] }] });
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({ status: 'made' });
    expect(ownRules(cf.zones[0])).toHaveLength(1);
    expect(cf.zones[0].records.filter((r) => r.name === 'www.example.com')).toEqual([own]);
    expect(await adapter.removeDomain(TOKEN, TARGET, 'example.com')).toBeUndefined();
    expect(cf.zones[0].redirects!.rules).toEqual([]);
    expect(cf.zones[0].records).toEqual([own]);
  });

  it('leaves the author’s own rule for www, and the app’s own rule the author turned off', async () => {
    const theirs: FakeRedirectRule = {
      id: 'author-www'.padEnd(32, '0'),
      expression: '(http.request.full_uri wildcard "http*://www.example.com/*")',
      action: 'redirect'
    };
    const { adapter, cf } = setup({ zones: [{ name: 'example.com', redirects: { id: 'redirects'.padEnd(32, '0'), rules: [theirs] } }] });
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(/a redirect rule of example\.com already names www\.example\.com/)
    });
    expect(cf.zones[0].redirects!.rules).toEqual([theirs]);
    // A rule for a longer name that only begins the same is not one for www.
    cf.zones[0].redirects!.rules = [{ ...theirs, expression: 'http.host eq "www.example.com.au"' }];
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({ status: 'made' });

    cf.zones[0].redirects!.rules = [{ ...ownRules(cf.zones[0])[0], enabled: false }];
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(/turned off in Cloudflare’s Rules settings/)
    });
    expect(cf.zones[0].redirects!.rules).toHaveLength(1);
  });

  it('says nothing for a subdomain, and why for a bare domain whose DNS is not on the account or a www kept elsewhere', async () => {
    const { adapter, cf } = setup({
      zones: [
        {
          name: 'example.com',
          records: [{ id: 'ns', type: 'NS', name: 'www.example.com', content: 'ns1.elsewhere.example', proxied: false }]
        }
      ]
    });
    expect(await adapter.redirectWww(TOKEN, TARGET, 'shop.example.com')).toBeNull();
    expect(await adapter.redirectWww(TOKEN, TARGET, 'www.example.com')).toBeNull();
    expect(await adapter.redirectWww(TOKEN, TARGET, 'bookshop.example')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(/only once the DNS of bookshop\.example is on Cloudflare\./)
    });
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(/its DNS is not kept in the Cloudflare zone of example\.com/)
    });
    expect(cf.requests.filter((r) => r.method !== 'GET')).toEqual([]);
  });

  it('takes its rule off again when the placeholder cannot be made, and says which permission that takes', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    const zone = cf.zones[0];
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    cf.hook = (req) =>
      req.method === 'POST' && req.path.endsWith('/dns_records') ? refusal(403, 10000, 'Authentication error') : undefined;
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(
        /does not have the Zone › DNS › Edit permission for example\.com, which the record at www\.example\.com takes/
      )
    });
    expect(zone.redirects!.rules).toEqual([]);
    expect(zone.records.map((r) => r.type)).toEqual(['CNAME']);
  });

  it('refuses www as a domain of its own while the app’s placeholder sends it to the bare domain', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    await adapter.redirectWww(TOKEN, TARGET, 'example.com');
    const e = await failure(adapter.addDomain(TOKEN, TARGET, 'www.example.com'));
    expect(e.message).toMatch(
      /^www\.example\.com is sent to example\.com by the redirect SiteOrigin Builder added with example\.com\. .*remove example\.com from the project first/
    );
    expect(attached()).toEqual(['example.com']);
    expect(cf.zones[0].records).toHaveLength(2);
  });

  it('keeps the placeholder while the rule may stay, and says what is left, when the token may no longer change redirects, or DNS', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    const zone = cf.zones[0];
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    await adapter.redirectWww(TOKEN, TARGET, 'example.com');
    cf.redirectsDenied.add(zone.id);
    // Its placeholder says the app made the redirect, though its rules can no longer be read.
    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com')).toEqual({ record: 'made', www: 'made' });
    const left = (await adapter.removeDomain(TOKEN, TARGET, 'example.com'))?.left;
    expect(left).toMatch(
      /could not check the redirect rules of example\.com: checking them takes the Zone › Single Redirect › Edit permission for example\.com\. If the redirect rule from www\.example\.com .*described “Sends www to the custom domain of the Cloudflare Pages project\.”, is there, delete it/
    );
    // The placeholder stays with the rule that may still run: it shows whose the rule is, and keeps a wildcard record from taking www.
    expect(left).toMatch(/The AAAA record SiteOrigin Builder added at www\.example\.com .* was kept until that rule is gone/);
    expect(attached()).toEqual([]);
    expect(zone.records.map((r) => r.type)).toEqual(['AAAA']);
    expect(ownRules(zone)).toHaveLength(1);

    // Its rules readable but not to be deleted: the rule and the placeholder both stay, and the permission is named.
    cf.redirectsDenied.clear();
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
    cf.hook = (req) =>
      req.method === 'DELETE' && req.path.includes('/rulesets/') ? refusal(403, 10000, 'Authentication error') : undefined;
    const denied = (await adapter.removeDomain(TOKEN, TARGET, 'example.com'))?.left;
    expect(denied).toMatch(
      /^The redirect rule from www\.example\.com .* is still in the redirect rules of example\.com, as the API token does not have the Zone › Single Redirect › Edit permission for example\.com\./
    );
    expect(denied).toMatch(/was kept until that rule is gone/);
    expect(zone.records.map((r) => r.type)).toEqual(['AAAA']);
    expect(ownRules(zone)).toHaveLength(1);

    // Two of the app's rules, the second not to be deleted: the record stays with it.
    const second = { ...ownRules(zone)[0], id: 'second-own'.padEnd(32, '0') };
    zone.redirects!.rules.push(second);
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
    cf.hook = (req) =>
      req.method === 'DELETE' && req.path.endsWith(`/rules/${second.id}`) ? refusal(403, 10000, 'Authentication error') : undefined;
    expect((await adapter.removeDomain(TOKEN, TARGET, 'example.com'))?.left).toMatch(
      /is still in the redirect rules of example\.com.*was kept until that rule is gone/
    );
    expect(ownRules(zone).map((r) => r.id)).toEqual([second.id]);
    expect(zone.records.map((r) => r.type)).toEqual(['AAAA']);
    // One made after the rules were first read keeps it too.
    cf.hook = (req) => {
      if (req.method === 'DELETE' && req.path.endsWith(`/rules/${second.id}`))
        zone.redirects!.rules.push({ ...second, id: 'third-own'.padEnd(32, '0') });
      return undefined;
    };
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
    expect((await adapter.removeDomain(TOKEN, TARGET, 'example.com'))?.left).toMatch(/was kept until that rule is gone/);
    expect(zone.records.map((r) => r.type)).toEqual(['AAAA']);
    zone.redirects!.rules = zone.redirects!.rules.filter((r) => r.id !== 'third-own'.padEnd(32, '0'));

    // The rule deleted, its DNS not to be changed: the record left is said.
    cf.hook = null;
    cf.dnsReadOnly.add(zone.id);
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
    const again = (await adapter.removeDomain(TOKEN, TARGET, 'example.com'))?.left;
    expect(again).toMatch(
      /^The AAAA record SiteOrigin Builder added at www\.example\.com for that redirect, .* is still in the Cloudflare DNS of example\.com, as the API token does not have the Zone › DNS › Edit permission/
    );
    expect(zone.redirects!.rules).toEqual([]);
    expect(zone.records.map((r) => r.type)).toEqual(['AAAA']);
  });

  it('says a redirect standing on the author’s CNAME may be left when its rules cannot be read, and nothing where the app made none', async () => {
    const own = { id: 'rec-www', type: 'CNAME', name: 'www.example.com', content: 'example.com', proxied: true };
    const { adapter, cf } = setup({ zones: [{ name: 'example.com', records: [{ ...own }] }] });
    const zone = cf.zones[0];
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({ status: 'made' });
    cf.redirectsDenied.add(zone.id);
    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com')).toEqual({ record: 'made', www: 'unknown' });
    expect((await adapter.removeDomain(TOKEN, TARGET, 'example.com'))?.left).toMatch(
      /could not check the redirect rules of example\.com: checking them takes the Zone › Single Redirect › Edit permission/
    );
    expect(zone.records).toEqual([own]);

    // Nothing at www the app's rule could stand on: a token without the permission made none, and nothing is said.
    zone.records = [];
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com')).toEqual({ record: 'kept', www: 'kept' });
    expect(await adapter.removeDomain(TOKEN, TARGET, 'example.com')).toBeUndefined();
    // Any other failure to read them is said, wherever.
    cf.redirectsDenied.clear();
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'example.com', states: PENDING_TO_ACTIVE, read: 0 }]);
    cf.hook = (req) => (req.path.includes('/rulesets/') ? refusal(500, 10000, 'Internal error') : undefined);
    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com')).toEqual({ record: 'kept', www: 'unknown' });
    expect((await adapter.removeDomain(TOKEN, TARGET, 'example.com'))?.left).toMatch(
      /^SiteOrigin Builder could not check the redirect rules of example\.com\. If the redirect rule/
    );
    // A request Cloudflare could not route is not a zone without redirect rules.
    cf.hook = (req) =>
      req.path.includes('/rulesets/')
        ? refusal(404, 7003, 'Could not route to /zones/x/rulesets, perhaps your object identifier is invalid?')
        : undefined;
    expect(await adapter.domainDns(TOKEN, TARGET, 'example.com')).toEqual({ record: 'kept', www: 'unknown' });
  });

  it('names the permission when Cloudflare refuses the rule itself, though the token may read the rules', async () => {
    const { adapter, cf } = setup({
      zones: [{ name: 'example.com', redirects: { id: 'redirects'.padEnd(32, '0'), rules: [{ ...shop }] } }]
    });
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    cf.hook = (req) => (req.method === 'POST' && req.path.includes('/rulesets') ? refusal(403, 10000, 'Authentication error') : undefined);
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(/does not have the Zone › Single Redirect › Edit permission for example\.com/)
    });
    expect(cf.zones[0].redirects!.rules).toEqual([shop]);
    expect(cf.zones[0].records.map((r) => r.type)).toEqual(['CNAME']);
  });

  it('takes back what it made when a record is put at www meanwhile, so that record’s visitors are never redirected', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    const zone = cf.zones[0];
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    // The author adds an address record for www, not proxied, while the redirect is being set up.
    cf.hook = (req) => {
      if (req.method === 'POST' && req.path.endsWith('/dns_records'))
        zone.records.push({ id: 'rec-origin', type: 'A', name: 'www.example.com', content: '192.0.2.44', proxied: false });
      return undefined;
    };
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(
        /already has an A record .*pointing at 192\.0\.2\.44, not proxied, which SiteOrigin Builder leaves as it is/
      )
    });
    expect(zone.records.filter((r) => r.name === 'www.example.com').map((r) => r.id)).toEqual(['rec-origin']);
    expect(zone.redirects!.rules).toEqual([]);

    // Its placeholder not to be taken back: said, with what to delete.
    zone.records = zone.records.filter((r) => r.id !== 'rec-origin');
    cf.hook = (req) => {
      if (req.method === 'POST' && req.path.endsWith('/dns_records'))
        zone.records.push({ id: 'rec-origin', type: 'A', name: 'www.example.com', content: '192.0.2.44', proxied: false });
      if (req.method === 'DELETE' && req.path.includes('/dns_records/')) return refusal(500, 10000, 'Internal error');
      return undefined;
    };
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(
        /already has an A record .*The AAAA record SiteOrigin Builder added at www\.example\.com, .* may still be there: delete it in Cloudflare’s DNS settings\.$/
      )
    });
    expect(zone.redirects!.rules).toEqual([]);

    // Another add's placeholder, found where this one's was refused, is that add's to take back.
    zone.records = zone.records.filter((r) => r.name !== 'www.example.com');
    cf.hook = (req) => {
      if (req.method !== 'POST' || !req.path.endsWith('/dns_records')) return undefined;
      zone.records.push(
        { id: 'rec-other-add', ...PLACEHOLDER },
        { id: 'rec-origin', type: 'A', name: 'www.example.com', content: '192.0.2.44', proxied: false }
      );
      return refusal(400, 81058, 'An identical record already exists.');
    };
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(/already has an A record/)
    });
    expect(zone.records.filter((r) => r.name === 'www.example.com').map((r) => r.id)).toEqual(['rec-other-add', 'rec-origin']);
    expect(zone.redirects!.rules).toEqual([]);
  });

  it('leaves a rule the author made for www in an entrypoint made meanwhile, and a placeholder whose proxy was turned off', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    const zone = cf.zones[0];
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    const campaign: FakeRedirectRule = {
      id: 'campaign'.padEnd(32, '0'),
      expression: 'http.host eq "www.example.com"',
      description: 'Spring campaign',
      action: 'redirect'
    };
    cf.hook = (req) => {
      if (req.method !== 'POST' || req.path !== `/zones/${zone.id}/rulesets`) return undefined;
      zone.redirects = { id: 'redirects'.padEnd(32, '0'), rules: [{ ...campaign }] };
      return refusal(400, 20021, 'A similar configuration with rules already exists and overwriting will have unintended consequences.');
    };
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(/a redirect rule of example\.com already names www\.example\.com/)
    });
    expect(zone.redirects!.rules).toEqual([campaign]);
    expect(zone.records.map((r) => r.type)).toEqual(['CNAME']);

    // Beside the app's own rule, too: the author's may run first.
    cf.hook = null;
    zone.redirects = { id: 'redirects'.padEnd(32, '0'), rules: [{ id: 'own-rule'.padEnd(32, '0'), ...RULE }, { ...campaign }] };
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(/a redirect rule of example\.com already names www\.example\.com/)
    });
    expect(zone.records.map((r) => r.type)).toEqual(['CNAME']);

    zone.redirects = undefined;
    zone.records.push({ id: 'rec-www', ...PLACEHOLDER, proxied: false });
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(/added at www\.example\.com for the redirect is not proxied/)
    });
    expect(zone.redirects).toBeUndefined();
  });

  it('never takes off a rule another add made when its own placeholder cannot be made', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com', redirects: { id: 'redirects'.padEnd(32, '0'), rules: [] } }] });
    const zone = cf.zones[0];
    await adapter.addDomain(TOKEN, TARGET, 'example.com');
    // Another add's rule lands as this one's append is lost; then this one's placeholder is refused.
    cf.hook = (req) => {
      if (req.method === 'POST' && req.path.endsWith('/rules')) {
        zone.redirects!.rules.push({ id: 'other-add'.padEnd(32, '0'), ...RULE });
        throw new TypeError('fetch failed');
      }
      if (req.method === 'POST' && req.path.endsWith('/dns_records')) return refusal(400, 9000, 'DNS name is invalid.');
      return undefined;
    };
    expect(await adapter.redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'skipped',
      reason: expect.stringMatching(
        /could not add the record at www\.example\.com that the redirect needs\. Cloudflare said: DNS name is invalid\..* stays in example\.com until example\.com is removed/
      )
    });
    expect(zone.redirects!.rules.map((r) => r.id)).toEqual(['other-add'.padEnd(32, '0')]);
  });

  it('says nothing for a subdomain whose zone is not on the account', async () => {
    const { adapter, cf } = setup({ apex: () => false });
    expect(await adapter.redirectWww(TOKEN, TARGET, 'blog.elsewhere.example')).toBeNull();
    expect(cf.requests.filter((r) => r.method !== 'GET')).toEqual([]);
  });
});

describe('Cloudflare Pages custom domains with a browser sign-in (#2637)', () => {
  const CONNECTION = 'hc_0123456789abcdef01234567';
  /** The adapter as a sign-in's connection calls it, allowing `scopes`. */
  const signedIn = (adapter: HostingProviderAdapter & Domains, scopes: string[]) =>
    signedInAdapter(adapter, grantOf(adapter.grants!, CONNECTION, scopes)) as HostingProviderAdapter & Domains;
  const PAGES = ['account-settings.read', 'offline_access', 'page.write'];

  it('adds a domain on outside DNS with Pages alone', async () => {
    const { adapter, attached } = setup({ apex: () => false });
    expect(await signedIn(adapter, PAGES).addDomain(TOKEN, TARGET, 'shop.bookshop.example')).toMatchObject({
      name: 'shop.bookshop.example',
      status: 'waiting-dns'
    });
    expect(attached()).toEqual(['shop.bookshop.example']);
  });

  it('asks to allow DNS Write before attaching a domain whose zone is on Cloudflare, never to edit a token', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    cf.dnsDenied.add(cf.zones[0].id);
    const e = await failure(signedIn(adapter, PAGES).addDomain(TOKEN, TARGET, 'www.example.com'));
    expect(e).toBeInstanceOf(HostingPermissionRequired);
    expect(e).toMatchObject({
      code: 'permission-required',
      need: { feature: 'pages-dns', permissions: ['DNS Write'], connectionId: CONNECTION },
      message:
        'The Cloudflare sign-in doesn’t allow SiteOrigin Builder to add DNS records in Cloudflare. Sign in again and allow DNS Write.'
    });
    expect(e.message).not.toMatch(/API token/);
    expect(cf.requests.filter((r) => r.method !== 'GET')).toEqual([]);
    // Allowed, and still refused: the account's role, which signing in again does not change.
    const role = await failure(signedIn(adapter, [...PAGES, 'dns.write'].sort()).addDomain(TOKEN, TARGET, 'www.example.com'));
    expect(role).not.toBeInstanceOf(HostingPermissionRequired);
    expect(role).toMatchObject({ code: 'auth-rejected', message: expect.stringMatching(/your role in this Cloudflare account/) });
    // A pasted token is told as before.
    expect(await failure(adapter.addDomain(TOKEN, TARGET, 'www.example.com'))).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringContaining('Zone › DNS › Edit permission for example.com')
    });
  });

  it('asks to allow DNS Write for a subdomain or bare domain on Cloudflare DNS, though a sign-in without it is listed no zones (#4006)', async () => {
    for (const name of ['www.example.com', 'shop.example.com', 'example.com']) {
      const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
      const e = await failure(signedIn(adapter, PAGES).addDomain(TOKEN, TARGET, name));
      expect(e).toBeInstanceOf(HostingPermissionRequired);
      expect(e).toMatchObject({
        code: 'permission-required',
        need: { feature: 'pages-dns', permissions: ['DNS Write'], connectionId: CONNECTION }
      });
      // Cloudflare listed the sign-in no zones, and nothing changed.
      expect(cf.requests.some((r) => r.path.startsWith('/zones') && r.method === 'GET')).toBe(true);
      expect(cf.requests.filter((r) => r.method !== 'GET')).toEqual([]);
      expect(attached()).toEqual([]);
      // Allowed: the zone is seen, and its record added.
      expect(await signedIn(adapter, [...PAGES, 'dns.write'].sort()).addDomain(TOKEN, TARGET, name)).toMatchObject({
        name,
        status: 'verifying',
        records: [],
        added: { zone: 'example.com' }
      });
      expect(attached()).toEqual([name]);
      expect(cf.zones[0].records).toMatchObject([{ type: 'CNAME', name, content: PAGES_DEV }]);
    }
  });

  it('gives a name on Cloudflare DNS in an account the sign-in never sees its record to add, once DNS Write is allowed', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com', account: 'f'.repeat(32) }] });
    expect(await failure(signedIn(adapter, PAGES).addDomain(TOKEN, TARGET, 'www.example.com'))).toMatchObject({
      code: 'permission-required'
    });
    const added = await signedIn(adapter, [...PAGES, 'dns.write'].sort()).addDomain(TOKEN, TARGET, 'www.example.com');
    expect(added).toMatchObject({ status: 'waiting-dns', records: [{ type: 'CNAME', name: 'www.example.com', value: PAGES_DEV }] });
    expect(added).not.toHaveProperty('dnsAction');
    expect(added).not.toHaveProperty('cloudflareDns');
    expect(attached()).toEqual(['www.example.com']);
    expect(cf.zones[0].records).toEqual([]);
  });

  it('never asks public DNS for a pasted token, or a sign-in that allows DNS Write, and asks nothing more for outside DNS', async () => {
    const { adapter, managed } = setup({ apex: () => false });
    await adapter.addDomain(TOKEN, TARGET, 'shop.bookshop.example');
    await signedIn(adapter, [...PAGES, 'dns.write'].sort()).addDomain(TOKEN, TARGET, 'blog.bookshop.example');
    expect(managed).toEqual([]);
    const outside = await signedIn(adapter, PAGES).addDomain(TOKEN, TARGET, 'news.bookshop.example');
    expect(managed).toEqual(['news.bookshop.example']);
    expect(outside).not.toHaveProperty('dnsAction');
  });

  it('offers an attached domain DNS Write, then adding its record, as the sign-in can (#4006)', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    // Attached before, with no record in its zone: waiting for its CNAME.
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'www.example.com', states: [PENDING_TO_ACTIVE[0]], read: 0 }]);
    const cname = { type: 'CNAME', name: 'www.example.com', value: PAGES_DEV };
    const pagesOnly = signedIn(adapter, PAGES);
    const [before] = await pagesOnly.listDomains(TOKEN, TARGET);
    expect(before).toEqual({
      name: 'www.example.com',
      status: 'waiting-dns',
      records: [cname],
      needsManagedDns: false,
      dnsAction: { kind: 'allow', permission: { feature: 'pages-dns', permissions: ['DNS Write'], connectionId: CONNECTION } }
    });
    expect(await pagesOnly.getDomain(TOKEN, TARGET, 'www.example.com')).toEqual(before);
    // Allowed: the zone is seen, and adding its record offered there.
    const withDns = signedIn(adapter, [...PAGES, 'dns.write'].sort());
    const [after] = await withDns.listDomains(TOKEN, TARGET);
    expect(after).toEqual({
      name: 'www.example.com',
      status: 'waiting-dns',
      records: [cname],
      needsManagedDns: false,
      cloudflareDns: { zone: 'example.com', account: 'Bookshop Ltd' },
      dnsAction: { kind: 'add' }
    });
    // Added again: the attached domain keeps its one attachment, and gets its record.
    expect(await withDns.addDomain(TOKEN, TARGET, 'www.example.com')).toMatchObject({
      name: 'www.example.com',
      added: { zone: 'example.com' }
    });
    expect(cf.domains.get(`${ACCOUNT}/bookshop`)!.map((d) => d.name)).toEqual(['www.example.com']);
    expect(cf.zones[0].records).toMatchObject([{ type: 'CNAME', name: 'www.example.com', content: PAGES_DEV }]);
    const [done] = await withDns.listDomains(TOKEN, TARGET);
    expect(done).not.toHaveProperty('dnsAction');
    // A pasted token is offered neither.
    cf.zones[0].records = [];
    const [pasted] = await adapter.listDomains(TOKEN, TARGET);
    expect(pasted).not.toHaveProperty('dnsAction');
  });

  it('asks for DNS Write though another connection sees a parent zone that hands the name to Cloudflare on the sign-in’s account', async () => {
    const OTHER = 'cfut_Zr4Wq8Hn2Mv6Tb1Kx9Pc3Ld7Gs5Fy0Ja';
    const THEIRS = 'e'.repeat(32);
    const ns = (name: string): DnsManager | null =>
      name.endsWith('shop.example.com')
        ? { zone: 'shop.example.com', companies: [{ name: 'Cloudflare', help: 'https://developers.cloudflare.com/dns/' }], nameservers: [] }
        : null;
    const { adapter, cf } = setup({
      zones: [
        {
          name: 'example.com',
          account: THEIRS,
          records: [{ id: 'ns1', type: 'NS', name: 'shop.example.com', content: 'ada.ns.cloudflare.com', proxied: false }]
        },
        { name: 'shop.example.com' }
      ],
      ns
    });
    cf.others.set(OTHER, { accounts: [THEIRS] });
    const dns = async () => [OTHER];
    expect(
      await failure(signedIn(adapter, PAGES).addDomain(TOKEN, TARGET, 'www.shop.example.com', undefined, undefined, dns))
    ).toMatchObject({ code: 'permission-required', need: { feature: 'pages-dns' } });
    expect(cf.requests.filter((r) => r.method !== 'GET')).toEqual([]);
    expect(
      await signedIn(adapter, [...PAGES, 'dns.write'].sort()).addDomain(TOKEN, TARGET, 'www.shop.example.com', undefined, undefined, dns)
    ).toMatchObject({ added: { zone: 'shop.example.com' } });
  });

  it('gives an attached bare domain on Cloudflare DNS its CNAME and the offer, in place of moving its DNS (#4006)', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'example.com', states: [PENDING_TO_ACTIVE[0]], read: 0 }]);
    const [d] = await signedIn(adapter, PAGES).listDomains(TOKEN, TARGET);
    expect(d).toEqual({
      name: 'example.com',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'example.com', value: PAGES_DEV }],
      needsManagedDns: false,
      dnsAction: { kind: 'allow', permission: { feature: 'pages-dns', permissions: ['DNS Write'], connectionId: CONNECTION } }
    });
    // A pasted token sees no zone of it here: it is told to move its DNS, as before.
    cf.zoneRead = false;
    const [pasted] = await adapter.listDomains(TOKEN, TARGET);
    expect(pasted).toMatchObject({ needsManagedDns: true, records: [] });
    expect(pasted).not.toHaveProperty('dnsAction');
  });

  it('offers adding the record only in a zone the project’s own sign-in found, never another connection’s', async () => {
    const OTHER = 'cfut_Zr4Wq8Hn2Mv6Tb1Kx9Pc3Ld7Gs5Fy0Ja';
    const THEIRS = 'e'.repeat(32);
    const { adapter, cf } = setup({ zones: [{ name: 'example.com', account: THEIRS }] });
    cf.others.set(OTHER, { accounts: [THEIRS], readOnly: new Set([cf.zones[0].id]) });
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'www.example.com', states: [PENDING_TO_ACTIVE[0]], read: 0 }]);
    const [d] = await signedIn(adapter, [...PAGES, 'dns.write'].sort()).listDomains(TOKEN, TARGET, undefined, async () => [OTHER]);
    expect(d).toMatchObject({ status: 'waiting-dns', cloudflareDns: { zone: 'example.com' } });
    expect(d).not.toHaveProperty('dnsAction');
  });

  it('says the refusal when the record of a domain attached already is asked for again and Cloudflare refuses it', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    cf.dnsReadOnly.add(cf.zones[0].id);
    cf.domains.set(`${ACCOUNT}/bookshop`, [{ name: 'www.example.com', states: [PENDING_TO_ACTIVE[0]], read: 0 }]);
    const e = await failure(signedIn(adapter, [...PAGES, 'dns.write'].sort()).addDomain(TOKEN, TARGET, 'www.example.com'));
    expect(e).toMatchObject({
      code: 'auth-rejected',
      message: expect.stringMatching(/your role in this Cloudflare account.* www\.example\.com stays attached to the project/)
    });
    expect(cf.domains.get(`${ACCOUNT}/bookshop`)!.map((d) => d.name)).toEqual(['www.example.com']);
    // A pasted token adding it again is given the record to add, as before (#3352).
    expect(await adapter.addDomain(TOKEN, TARGET, 'www.example.com')).toMatchObject({
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'www.example.com', value: PAGES_DEV }],
      cloudflareDns: { zone: 'example.com' }
    });
  });

  it('offers no adding of a record the sign-in was just refused, though it allows DNS Write', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    cf.dnsReadOnly.add(cf.zones[0].id);
    const added = await signedIn(adapter, [...PAGES, 'dns.write'].sort()).addDomain(TOKEN, TARGET, 'www.example.com');
    expect(added).toMatchObject({ status: 'waiting-dns', cloudflareDns: { zone: 'example.com' } });
    expect(added).not.toHaveProperty('dnsAction');
  });

  it('asks to allow DNS Write before removing a domain whose DNS is on Cloudflare, with nothing changed', async () => {
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    cf.requests.length = 0;
    const e = await failure(signedIn(adapter, PAGES).removeDomain(TOKEN, TARGET, 'www.example.com'));
    expect(e).toMatchObject({ code: 'permission-required', need: { feature: 'pages-dns', permissions: ['DNS Write'] } });
    expect(attached()).toEqual(['www.example.com']);
    expect(cf.requests.filter((r) => r.method !== 'GET')).toEqual([]);
    // Allowed: removed with its record.
    expect(await signedIn(adapter, [...PAGES, 'dns.write'].sort()).removeDomain(TOKEN, TARGET, 'www.example.com')).toBeUndefined();
    expect(attached()).toEqual([]);
    expect(cf.zones[0].records).toEqual([]);
  });

  it('skips the www redirect a sign-in does not allow, saying what to allow, without asking Cloudflare for its rules', async () => {
    const { adapter, cf } = setup({ zones: [{ name: 'example.com' }] });
    const withDns = [...PAGES, 'dns.write'].sort();
    await signedIn(adapter, withDns).addDomain(TOKEN, TARGET, 'example.com');
    cf.requests.length = 0;
    const www = await signedIn(adapter, withDns).redirectWww(TOKEN, TARGET, 'example.com');
    expect(www).toEqual({
      status: 'skipped',
      reason:
        'www.example.com is not sent to example.com: the Cloudflare sign-in doesn’t allow Dynamic URL Redirects Write. Sign in again and allow it, then add example.com again.',
      permission: { feature: 'www-redirect', permissions: ['Dynamic URL Redirects Write'], connectionId: CONNECTION }
    });
    expect(cf.requests.some((r) => r.path.includes('/rulesets'))).toBe(false);
    expect(cf.requests.filter((r) => r.method !== 'GET')).toEqual([]);
    // Allowed: made.
    expect(await signedIn(adapter, [...withDns, 'dynamic-redirect.write'].sort()).redirectWww(TOKEN, TARGET, 'example.com')).toEqual({
      status: 'made'
    });
  });

  it('leaves a zone another connection also reaches to that connection, rather than asking the sign-in for more', async () => {
    const OTHER = 'cfut_Zr4Wq8Hn2Mv6Tb1Kx9Pc3Ld7Gs5Fy0Ja';
    const { adapter, cf, attached } = setup({ zones: [{ name: 'example.com' }] });
    // A token connected beside the sign-in reaches the project's own account, and may change its DNS.
    cf.others.set(OTHER, { accounts: [ACCOUNT] });
    const dns = async () => [OTHER];
    await adapter.addDomain(TOKEN, TARGET, 'www.example.com');
    expect(cf.zones[0].records).toHaveLength(1);
    // The sign-in may read no records there; the token may.
    cf.dnsDenied.add(cf.zones[0].id);
    cf.requests.length = 0;
    expect(await signedIn(adapter, PAGES).removeDomain(TOKEN, TARGET, 'www.example.com', undefined, undefined, dns)).toBeUndefined();
    expect(attached()).toEqual([]);
    expect(cf.zones[0].records).toEqual([]);
    expect(cf.requests.filter((r) => r.method === 'DELETE' && r.path.includes('/dns_records/')).map((r) => r.auth)).toEqual([OTHER]);
    // Nor is its www redirect refused before Cloudflare is asked about the zone.
    cf.requests.length = 0;
    await signedIn(adapter, PAGES).redirectWww(TOKEN, TARGET, 'example.com', undefined, dns);
    expect(cf.requests.some((r) => r.path.includes('/dns_records'))).toBe(true);
  });
});
