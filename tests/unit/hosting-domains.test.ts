/**
 * The author's own domains on the hosting provider contract (#2644): the names an author can attach, and the fake
 * host every test of the Publish dialog's domain section stands on, through the adapter's four domain methods: each
 * status, the records still needed, a host that takes an apex only with its DNS, and removal.
 */
import { describe, expect, it } from 'vitest';
import { HOSTING_DOMAIN_STATUSES, hostingDomainName } from '@shared/hosting';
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

describe('a domain an author can attach', () => {
  it('is taken trimmed, in lower case, without a trailing dot, and an internationalized one in its ASCII form', () => {
    expect(hostingDomainName('example.com')).toBe('example.com');
    expect(hostingDomainName('  WWW.Example.COM.  ')).toBe('www.example.com');
    expect(hostingDomainName('shop.example.co.uk')).toBe('shop.example.co.uk');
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
    const none = fakeHost({ domains: false }).adapter;
    expect([none.addDomain, none.listDomains, none.getDomain, none.removeDomain]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('attaches a subdomain waiting for a CNAME to the site’s own address', async () => {
    const { a, target } = await bound();
    const d = await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    expect(d).toEqual({ name: 'www.example.com', status: 'waiting-dns', records: [{ type: 'CNAME', name: 'www.example.com', value: 'bookshop.netlify.app' }], needsManagedDns: false });
    expect(await a.listDomains(FAKE_HOST_TOKEN, target)).toEqual([d]);
    expect(await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).toEqual(d);
  });

  it('attaches an apex on outside DNS waiting for an ALIAS, or an A record where the DNS host has no ALIAS', async () => {
    const { a, target } = await bound();
    const d = await a.addDomain(FAKE_HOST_TOKEN, target, 'example.com');
    expect(d.needsManagedDns).toBe(false);
    expect(d.records).toEqual([{ type: 'ALIAS', name: 'example.com', value: FAKE_APEX_TARGET, or: [{ type: 'A', name: 'example.com', value: FAKE_APEX_ADDRESS }] }]);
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
  });

  it('lists every record still needed, a verification TXT record beside the routing one', async () => {
    const { a, host, target } = await bound();
    const d = await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    const challenge = { type: 'TXT' as const, name: '_fakehost-challenge.www.example.com', value: 'fh-verify=7c1e9a' };
    host.progressDomain('www.example.com', { records: [...d.records, challenge] });
    expect((await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).records).toEqual([...d.records, challenge]);
    // The routing record in place: only the challenge is still needed.
    host.progressDomain('www.example.com', { status: 'waiting-dns', records: [challenge] });
    expect((await a.listDomains(FAKE_HOST_TOKEN, target))[0].records).toEqual([challenge]);
  });

  it('takes an apex on a host that needs its DNS, waiting for that with no records to add elsewhere, and a subdomain as usual', async () => {
    const { a, host, target } = await bound({ apexDns: 'wait' });
    const apex = await a.addDomain(FAKE_HOST_TOKEN, target, 'example.com');
    expect(apex).toEqual({ name: 'example.com', status: 'waiting-dns', records: [], needsManagedDns: true });
    expect((await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).needsManagedDns).toBe(false);
    // Its DNS moved to the host: it goes on to be verified, no longer waiting for that.
    host.progressDomain('example.com', { status: 'verifying' });
    expect(await a.getDomain(FAKE_HOST_TOKEN, target, 'example.com')).toMatchObject({ status: 'verifying', needsManagedDns: false });
  });

  it('refuses an apex on a host that will not take one at all until its DNS is there, and keeps nothing of it', async () => {
    const { a, target } = await bound({ apexDns: 'refuse' });
    expect(await refusal(a.addDomain(FAKE_HOST_TOKEN, target, 'example.com'))).toBe('managed-dns-required');
    expect(await a.listDomains(FAKE_HOST_TOKEN, target)).toEqual([]);
    expect(await refusal(a.getDomain(FAKE_HOST_TOKEN, target, 'example.com'))).toBe('not-found');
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
    expect(await refusal(a.addDomain('nfp_wrongwrongwrongwrong', target, 'example.com'))).toBe('auth-rejected');
    expect(await refusal(a.listDomains(FAKE_HOST_TOKEN, { ...target, siteId: 'site-99' }))).toBe('not-found');
    expect(await refusal(a.addDomain(FAKE_HOST_TOKEN, target, 'https://example.com'))).toBe('invalid');
    expect(await refusal(a.addDomain(FAKE_HOST_TOKEN, target, 'Example.com'))).toBe('invalid');
  });

  it('hands out copies, so what a caller does with a domain never changes the host’s', async () => {
    const { a, target } = await bound();
    const d = await a.addDomain(FAKE_HOST_TOKEN, target, 'www.example.com');
    d.status = 'live';
    d.records.length = 0;
    expect(await a.getDomain(FAKE_HOST_TOKEN, target, 'www.example.com')).toMatchObject({ status: 'waiting-dns', records: [{ type: 'CNAME' }] });
  });
});
