/**
 * The author's own domains on the hosting provider contract (#2644): the names an author can attach, and the fake
 * host every test of the Publish dialog's domain section stands on, through the adapter's four domain methods: each
 * status, the records still needed, a host that takes an apex only with its DNS, and removal.
 */
import { describe, expect, it } from 'vitest';
import { HOSTING_DOMAIN_STATUSES, hostingDomainName, isOwnHostAddress } from '@shared/hosting';
import { HostingError, type EnvTarget, type HostingProviderAdapter } from '../../src/main/hosting/provider';
import { FAKE_APEX_ADDRESS, FAKE_APEX_TARGET, FAKE_HOST_TOKEN, fakeHost, type FakeApexDns } from './fixtures/fake-hosting';

type Domains = Required<Pick<HostingProviderAdapter, 'addDomain' | 'listDomains' | 'getDomain' | 'removeDomain'>>;

/** A fake host with one site, and the target it is. */
async function bound(opts: { apexDns?: FakeApexDns } = {}) {
  const host = fakeHost(opts);
  const site = await host.adapter.createSite(FAKE_HOST_TOKEN, { accountId: 'team_books', name: 'bookshop', kind: 'site' });
  const target: EnvTarget = { accountId: 'team_books', kind: 'site', siteId: site.id };
  return { host, target, a: host.adapter as HostingProviderAdapter & Domains };
}

const refusal = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (err: unknown) => err
  );
  expect(e).toBeInstanceOf(HostingError);
  return (e as HostingError).code;
};

describe('the free address the host already gave the website', () => {
  const address = 'https://spoke-mobile-repairs-web.pages.dev/';

  it('is recognised as pasted from the address shown, or typed as its name alone', () => {
    for (const typed of [
      'https://spoke-mobile-repairs-web.pages.dev',
      address,
      '  HTTPS://Spoke-Mobile-Repairs-Web.Pages.Dev/about?from=card#top  ',
      'http://spoke-mobile-repairs-web.pages.dev',
      'spoke-mobile-repairs-web.pages.dev',
      'spoke-mobile-repairs-web.pages.dev.',
      'spoke-mobile-repairs-web.pages.dev/'
    ])
      expect(isOwnHostAddress(typed, address), typed).toBe(true);
    for (const name of ['shop.netlify.app', 'shop.vercel.app', 'shop.studio.workers.dev'])
      expect(isOwnHostAddress(name, `https://${name}/`), name).toBe(true);
  });

  it('is never another address, nor a domain of the author’s own the website is served at', () => {
    for (const typed of ['', 'repairs.example.com', 'other.pages.dev', 'www.spoke-mobile-repairs-web.pages.dev', 'https://'])
      expect(isOwnHostAddress(typed, address), typed).toBe(false);
    expect(isOwnHostAddress('repairs.co.za', 'https://repairs.co.za/')).toBe(false);
    expect(isOwnHostAddress('shop.pages.dev.example.org', 'https://shop.pages.dev.example.org/')).toBe(false);
    expect(isOwnHostAddress('spoke-mobile-repairs-web.pages.dev', null)).toBe(false);
  });
});

describe('a domain an author can attach', () => {
  it('is taken trimmed, in lower case, without a trailing dot, and an internationalized one in its ASCII form', () => {
    expect(hostingDomainName('example.com')).toBe('example.com');
    expect(hostingDomainName('  WWW.Example.COM.  ')).toBe('www.example.com');
    expect(hostingDomainName('shop.example.co.uk')).toBe('shop.example.co.uk');
    expect(hostingDomainName('shop2.example')).toBe('shop2.example');
    // Other full stops are full stops, a root one included; the length that counts is the ASCII form's.
    expect(hostingDomainName('example。com。')).toBe('example.com');
    const long = `${'ü'.repeat(40)}.${'ü'.repeat(40)}.${'ü'.repeat(40)}.${'ü'.repeat(40)}.example`;
    expect(hostingDomainName(long.normalize('NFD'))).toBe(hostingDomainName(long));
    expect(hostingDomainName(long)).toMatch(/^xn--/);
    expect(hostingDomainName('bücher.example')).toBe('xn--bcher-kva.example');
    expect(hostingDomainName('xn--bcher-kva.example')).toBe('xn--bcher-kva.example');
  });

  it('is never an address, a wildcard, an IP address, a single label or a malformed label', () => {
    for (const bad of [
      '',
      '   ',
      'https://example.com',
      'example.com/about',
      'example.com:8080',
      'user@example.com',
      'example.com?x=1',
      '*.example.com',
      '192.168.0.1',
      '127.1',
      '2130706433',
      '0x7f.1',
      '%65xample.com',
      'example.com\u0000',
      'exa\tmple.com',
      'under_score.example.com',
      '[::1]',
      'localhost',
      'exa mple.com',
      '-example.com',
      'example-.com',
      'example..com',
      `${'a'.repeat(64)}.com`,
      `${'abcdefghi.'.repeat(26)}com`,
      42,
      null
    ]) {
      expect(hostingDomainName(bad), String(bad)).toBeNull();
    }
  });
});

describe('the fake host’s domains', () => {
  it('claims domains on every kind it has, and leaves the methods out when told to', () => {
    expect(fakeHost().adapter.capabilities.targets.site?.domains).toBe(true);
    const cf = fakeHost({ provider: 'cloudflare' }).adapter.capabilities.targets;
    expect([cf.pages?.domains, cf.worker?.domains]).toEqual([true, true]);
    expect(fakeHost({ provider: 'vercel' }).adapter.capabilities.targets.site?.domains).toBe(true);
    const none = fakeHost({ domains: false }).adapter;
    expect([none.addDomain, none.listDomains, none.getDomain, none.removeDomain]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('attaches a subdomain waiting for a CNAME to the site’s own address', async () => {
    const { a, target } = await bound();
    const d = await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    expect(d).toEqual({
      name: 'www.example.com',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'www.example.com', value: 'bookshop.netlify.app' }],
      needsManagedDns: false
    });
    expect(await a.listDomains(FAKE_HOST_TOKEN, target)).toEqual([d]);
    expect(await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).toEqual(d);
    // Another site of the host's has none of it.
    const other = await a.createSite(FAKE_HOST_TOKEN, { accountId: 'team_books', name: 'other', kind: 'site' });
    const elsewhere: EnvTarget = { accountId: 'team_books', kind: 'site', siteId: other.id };
    expect(await refusal(a.getDomain(FAKE_HOST_TOKEN, elsewhere, 'www.example.com'))).toBe('not-found');
    expect(await a.listDomains(FAKE_HOST_TOKEN, elsewhere)).toEqual([]);
  });

  it('points a subdomain at the address the host serves a target at, one it has made up no address for included', async () => {
    const cf = fakeHost({ provider: 'cloudflare' });
    const worker = await cf.adapter.createSite(FAKE_HOST_TOKEN, { accountId: 'team_books', name: 'shopfront', kind: 'worker' });
    worker.url = null;
    const d = await cf.adapter.addDomain!(
      FAKE_HOST_TOKEN,
      { accountId: 'team_books', kind: 'worker', siteId: worker.id },
      'shop.example.com'
    );
    expect(d.records).toEqual([{ type: 'CNAME', name: 'shop.example.com', value: 'shopfront.workers.dev' }]);
  });

  it('never takes the host’s own address for a target as one of the author’s domains', async () => {
    const { a, target } = await bound();
    expect(await refusal(a.addDomain(FAKE_HOST_TOKEN, target, 'bookshop.netlify.app'))).toBe('invalid');
    expect(await a.listDomains(FAKE_HOST_TOKEN, target)).toEqual([]);
  });

  it('attaches an apex on outside DNS waiting for an ALIAS, or an A record where the DNS host has no ALIAS', async () => {
    const { a, target } = await bound();
    const d = await a.addDomain(FAKE_HOST_TOKEN, target, 'example.com');
    expect(d.needsManagedDns).toBe(false);
    expect(d.status).toBe('waiting-dns');
    expect(d.records).toEqual([
      { type: 'ALIAS', name: 'example.com', value: FAKE_APEX_TARGET, or: [{ type: 'A', name: 'example.com', value: FAKE_APEX_ADDRESS }] }
    ]);
  });

  it('reports each status as the domain moves on, the records only while it waits for DNS, and a reason only when it failed', async () => {
    const { a, host, target } = await bound();
    await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    const seen: string[] = [];
    for (const status of HOSTING_DOMAIN_STATUSES) {
      host.progressDomain('www.example.com', status === 'failed' ? { status, reason: 'The certificate could not be issued.' } : { status });
      const d = await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
      expect(d.status).toBe(status);
      expect(d.records.length > 0).toBe(status === 'waiting-dns');
      expect(d.reason).toBe(status === 'failed' ? 'The certificate could not be issued.' : undefined);
      expect(await a.listDomains(FAKE_HOST_TOKEN, target)).toEqual([d]);
      seen.push(d.status);
    }
    expect(seen).toEqual(['waiting-dns', 'verifying', 'issuing-certificate', 'live', 'failed']);
    // A failed domain tried again drops its reason.
    host.progressDomain('www.example.com', { status: 'verifying' });
    expect(await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).not.toHaveProperty('reason');
    expect(() => host.progressDomain('www.example.com', { status: 'failed' })).toThrow(/says why/);
    expect(() => host.progressDomain('www.example.com', { status: 'failed', reason: undefined })).toThrow(/says why/);
    expect(await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).toMatchObject({ status: 'verifying' });
  });

  it('fails a domain still waiting for its DNS, with no records left to add', async () => {
    const { a, host, target } = await bound();
    await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    host.progressDomain('www.example.com', { status: 'failed', reason: 'The DNS records were not found in time.' });
    expect(await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).toEqual({
      name: 'www.example.com',
      status: 'failed',
      reason: 'The DNS records were not found in time.',
      records: [],
      needsManagedDns: false
    });
  });

  it('lists every record still needed, a verification TXT record beside the routing one', async () => {
    const { a, host, target } = await bound();
    const d = await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    const challenge = { type: 'TXT' as const, name: '_fakehost-challenge.www.example.com', value: 'fh-verify=7c1e9a' };
    const second = { type: 'TXT' as const, name: '_fakehost-challenge.www.example.com', value: 'fh-verify=93bd02' };
    const given = structuredClone([...d.records, challenge, second]);
    host.progressDomain('www.example.com', { records: given });
    // What the test handed the host is its own: changing it after changes nothing at the host.
    given[0].value = 'changed.example';
    expect((await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).records).toEqual([...d.records, challenge, second]);
    // The routing record in place: only the challenge is still needed.
    host.progressDomain('www.example.com', { status: 'waiting-dns', records: [challenge] });
    expect((await a.listDomains(FAKE_HOST_TOKEN, target))[0].records).toEqual([challenge]);
  });

  it('takes an apex on a host that needs its DNS, waiting for that with no records to add elsewhere, and a subdomain as usual', async () => {
    const { a, host, target } = await bound({ apexDns: 'wait' });
    const apex = await a.addDomain(FAKE_HOST_TOKEN, target, 'example.com');
    expect(apex).toEqual({ name: 'example.com', status: 'waiting-dns', records: [], needsManagedDns: true });
    expect(await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).toEqual({
      name: 'www.example.com',
      status: 'waiting-dns',
      records: [{ type: 'CNAME', name: 'www.example.com', value: 'bookshop.netlify.app' }],
      needsManagedDns: false
    });
    // Its DNS moved to the host: it goes on to be verified, no longer waiting for that.
    host.progressDomain('example.com', { status: 'verifying' });
    expect(await a.getDomain(FAKE_HOST_TOKEN, target, 'example.com')).toMatchObject({ status: 'verifying', needsManagedDns: false });
  });

  it('refuses an apex on a host that will not take one at all until its DNS is there, and keeps nothing of it', async () => {
    const { a, target } = await bound({ apexDns: 'refuse' });
    expect(await refusal(a.addDomain(FAKE_HOST_TOKEN, target, 'example.com'))).toBe('managed-dns-required');
    expect(await a.listDomains(FAKE_HOST_TOKEN, target)).toEqual([]);
    expect(await refusal(a.getDomain(FAKE_HOST_TOKEN, target, 'example.com'))).toBe('not-found');
    // A subdomain it takes on outside DNS.
    expect((await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).records).toHaveLength(1);
  });

  it('reports a domain added again as it is, and refuses one another site has', async () => {
    const { a, host, target } = await bound();
    await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    host.progressDomain('www.example.com', { status: 'live' });
    expect((await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).status).toBe('live');
    expect(await a.listDomains(FAKE_HOST_TOKEN, target)).toHaveLength(1);
    const other = await host.adapter.createSite(FAKE_HOST_TOKEN, { accountId: 'team_books', name: 'other', kind: 'site' });
    const otherTarget: EnvTarget = { accountId: 'team_books', kind: 'site', siteId: other.id };
    expect(await refusal(a.addDomain(FAKE_HOST_TOKEN, otherTarget, 'www.example.com'))).toBe('domain-in-use');
    expect(await a.listDomains(FAKE_HOST_TOKEN, otherTarget)).toEqual([]);
    // Removing it from a site that does not have it leaves it where it is.
    await a.removeDomain(FAKE_HOST_TOKEN, otherTarget, 'www.example.com');
    expect((await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).status).toBe('live');
  });

  it('refuses a domain one kind of target has to another kind, in another account', async () => {
    const cf = fakeHost({ provider: 'cloudflare' });
    const pages = await cf.adapter.createSite(FAKE_HOST_TOKEN, { accountId: 'team_books', name: 'shop', kind: 'pages' });
    const worker = await cf.adapter.createSite(FAKE_HOST_TOKEN, { accountId: 'team_empty', name: 'shop', kind: 'worker' });
    await cf.adapter.addDomain!(FAKE_HOST_TOKEN, { accountId: 'team_books', kind: 'pages', siteId: pages.id }, 'www.example.com');
    expect(
      await refusal(
        cf.adapter.addDomain!(FAKE_HOST_TOKEN, { accountId: 'team_empty', kind: 'worker', siteId: worker.id }, 'www.example.com')
      )
    ).toBe('domain-in-use');
  });

  it('removes a domain from its target alone, and removing one it does not have does nothing', async () => {
    const { a, host, target } = await bound();
    await a.addDomain(FAKE_HOST_TOKEN, target, 'example.com');
    await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    await a.removeDomain(FAKE_HOST_TOKEN, target, 'example.com');
    expect((await a.listDomains(FAKE_HOST_TOKEN, target)).map((d) => d.name)).toEqual(['www.example.com']);
    expect(await refusal(a.getDomain(FAKE_HOST_TOKEN, target, 'example.com'))).toBe('not-found');
    await expect(a.removeDomain(FAKE_HOST_TOKEN, target, 'example.com')).resolves.toBeUndefined();
    await a.removeDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    expect(await a.listDomains(FAKE_HOST_TOKEN, target)).toEqual([]);
    // Free again: another site can take it now.
    const other = await host.adapter.createSite(FAKE_HOST_TOKEN, { accountId: 'team_books', name: 'other', kind: 'site' });
    const moved = await a.addDomain(FAKE_HOST_TOKEN, { accountId: 'team_books', kind: 'site', siteId: other.id }, 'www.example.com');
    expect(moved.records).toEqual([{ type: 'CNAME', name: 'www.example.com', value: 'other.netlify.app' }]);
  });

  it('refuses another token, a target it has none of, and a name that is not a domain', async () => {
    const { a, target } = await bound();
    for (const call of [
      a.addDomain('nfp_wrongwrongwrongwrong', target, 'example.com'),
      a.listDomains('nfp_wrongwrongwrongwrong', target),
      a.getDomain('nfp_wrongwrongwrongwrong', target, 'example.com'),
      a.removeDomain('nfp_wrongwrongwrongwrong', target, 'example.com')
    ])
      expect(await refusal(call)).toBe('auth-rejected');
    expect(await refusal(a.listDomains(FAKE_HOST_TOKEN, { ...target, siteId: 'site-99' }))).toBe('not-found');
    expect(await refusal(a.addDomain(FAKE_HOST_TOKEN, target, 'https://example.com'))).toBe('invalid');
    expect(await refusal(a.addDomain(FAKE_HOST_TOKEN, target, 'Example.com'))).toBe('invalid');
  });

  it('hands out copies, so what a caller does with a domain never changes the host’s', async () => {
    const { a, target } = await bound();
    const d = await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    d.status = 'live';
    d.records.length = 0;
    expect(await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).toMatchObject({
      status: 'waiting-dns',
      records: [{ type: 'CNAME' }]
    });
    const apex = await a.addDomain(FAKE_HOST_TOKEN, target, 'example.com');
    apex.records[0].or![0].value = '203.0.113.9';
    (await a.listDomains(FAKE_HOST_TOKEN, target))[1].records[0].or![0].value = '203.0.113.9';
    expect((await a.getDomain(FAKE_HOST_TOKEN, target, 'example.com')).records[0].or).toEqual([
      { type: 'A', name: 'example.com', value: FAKE_APEX_ADDRESS }
    ]);
  });
});
