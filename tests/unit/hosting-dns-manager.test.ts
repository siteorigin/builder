/**
 * Who runs a domain's DNS (#3330), from its nameservers: a company the app knows, the nameservers' own domain, or
 * nothing when a lookup can't say. DNS is faked throughout.
 */
import { describe, expect, it, vi } from 'vitest';
import { dnsManagerOf, type DnsQuestions } from '../../src/main/hosting/dns-manager';

const refused = (code: string) => Object.assign(new Error(code), { code });

/** DNS holding `ns` and `cname` records by name; a name with an error code in place of its records fails so. */
function fakeDns(ns: Record<string, string[] | string>, cname: Record<string, string[] | string> = {}) {
  const answer = (from: Record<string, string[] | string>) => async (name: string) => {
    const said = from[name] ?? 'ENODATA';
    if (typeof said === 'string') throw refused(said);
    return said;
  };
  return { ns: vi.fn(answer(ns)), cname: vi.fn(answer(cname)), cancel: vi.fn() } satisfies DnsQuestions;
}
const companies = async (nameservers: string[]) =>
  (await dnsManagerOf(['example.com'], fakeDns({ 'example.com': nameservers })))?.companies.map((c) => c.name);

describe('who runs a domain’s DNS', () => {
  it('names a known company with its DNS help, for a subdomain of the domain it runs', async () => {
    const dns = fakeDns({ 'www.example.com': 'ENOTFOUND', 'example.com': ['DNS1.registrar-servers.com.', 'dns2.registrar-servers.com'] });
    expect(await dnsManagerOf(['www.example.com'], dns)).toEqual({
      zone: 'example.com',
      companies: [{ name: 'Namecheap', help: expect.stringMatching(/^https:\/\/www\.namecheap\.com\//) }],
      nameservers: []
    });
  });

  it('knows each company by all of its nameservers, and never by a lookalike', async () => {
    expect(await companies(['kelly.ns.cloudflare.com', 'rob.ns.cloudflare.com'])).toEqual(['Cloudflare']);
    expect(await companies(['ns01.domaincontrol.com'])).toEqual(['GoDaddy']);
    expect(await companies(['ns01.squarespacedns.com'])).toEqual(['Squarespace']);
    expect(await companies(['ns-1.awsdns-01.com', 'ns-600.awsdns-11.net', 'ns-1100.awsdns-09.org', 'ns-1700.awsdns-20.co.uk'])).toEqual([
      'Amazon Route 53'
    ]);
    // Domains that were at Google Domains, now Squarespace's, share Google Cloud DNS's nameservers.
    expect(await companies(['ns-cloud-a1.googledomains.com', 'ns-cloud-a2.googledomains.com'])).toEqual([
      'Google Cloud DNS',
      'Squarespace'
    ]);
    expect(await companies(['a.foundationdns.com', 'b.foundationdns.net', 'c.foundationdns.org'])).toEqual(['Cloudflare']);
    expect(await companies(['ns1-01.azure-dns.com', 'ns2-01.azure-dns.net', 'ns3-01.azure-dns.org', 'ns4-01.azure-dns.info'])).toEqual([
      'Azure DNS'
    ]);
    expect(await companies(['dns1.namecheaphosting.com'])).toEqual(['Namecheap']);
    expect(await companies(['ns1.notdomaincontrol.com'])).toEqual([]);
    expect(await companies(['domaincontrol.com.evil.example'])).toEqual([]);
  });

  it('gives the nameservers’ own domain when the company is unknown, as it is registered', async () => {
    expect(await dnsManagerOf(['example.com'], fakeDns({ 'example.com': ['ns1.clusterdns.example', 'ns2.clusterdns.example'] }))).toEqual({
      zone: 'example.com',
      companies: [],
      nameservers: ['clusterdns.example']
    });
    expect((await dnsManagerOf(['example.com'], fakeDns({ 'example.com': ['ns1.dns.co.uk'] })))?.nameservers).toEqual(['dns.co.uk']);
    expect((await dnsManagerOf(['example.com'], fakeDns({ 'example.com': ['ns1.provider.uk.com'] })))?.nameservers).toEqual([
      'provider.uk.com'
    ]);
    expect(
      (await dnsManagerOf(['example.com'], fakeDns({ 'example.com': ['ns1.clusterdns.com', 'ns2.clusterdns.net', 'ns3.clusterdns.org'] })))
        ?.nameservers
    ).toEqual(['clusterdns.com', 'clusterdns.net', 'clusterdns.org']);
    // Two companies' nameservers: both domains, and neither company picked.
    expect(await dnsManagerOf(['example.com'], fakeDns({ 'example.com': ['ns01.domaincontrol.com', 'ns1.clusterdns.example'] }))).toEqual({
      zone: 'example.com',
      companies: [],
      nameservers: ['clusterdns.example', 'domaincontrol.com']
    });
  });

  it('says nothing when a lookup fails, rather than taking the parent’s company', async () => {
    const parent = { 'example.com': ['ns01.domaincontrol.com'] };
    expect(await dnsManagerOf(['example.com'], fakeDns({ 'example.com': 'ESERVFAIL' }))).toBeNull();
    expect(await dnsManagerOf(['www.example.com'], fakeDns({ ...parent, 'www.example.com': 'ETIMEOUT' }))).toBeNull();
    expect(await dnsManagerOf(['www.example.com'], fakeDns(parent, { 'www.example.com': 'ETIMEOUT' }))).toBeNull();
    expect(await dnsManagerOf(['example.com'], fakeDns(parent, { 'example.com': 'ETIMEOUT' }))).toBeNull();
    expect(await dnsManagerOf(['example.com'], fakeDns({}))).toBeNull();
  });

  it('asks nothing of a parent once its deadline has called it off', async () => {
    let stop!: () => void;
    const ns = vi.fn(() => new Promise<string[]>((_, reject) => (stop = () => reject(refused('ECANCELLED')))));
    // The alias is known, so without the deadline the walk would climb.
    const dns = { ns, cname: vi.fn(async () => ['site.netlify.app']), cancel: vi.fn(() => stop()) };
    expect(await dnsManagerOf(['www.example.com'], dns, 20)).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(ns.mock.calls).toEqual([['www.example.com']]);
    expect(dns.cname).toHaveBeenCalledTimes(1);
  });

  it('stops at its deadline, with the questions still out called off', async () => {
    const dns = { ns: () => new Promise<string[]>(() => {}), cname: () => new Promise<string[]>(() => {}), cancel: vi.fn() };
    expect(await dnsManagerOf(['example.com'], dns, 20)).toBeNull();
    expect(dns.cancel).toHaveBeenCalledOnce();
  });

  it('never takes the nameservers of a CNAME’s target, and climbs past it', async () => {
    const dns = fakeDns(
      { 'www.example.com': ['dns1.p01.nsone.net'], 'example.com': ['ns01.domaincontrol.com'] },
      { 'www.example.com': ['site.netlify.app'] }
    );
    expect(await dnsManagerOf(['www.example.com'], dns)).toMatchObject({ zone: 'example.com', companies: [{ name: 'GoDaddy' }] });
    const shop = fakeDns(
      { 'shop.example.com': ['kelly.ns.cloudflare.com'], 'example.com': ['ns01.domaincontrol.com'] },
      { 'shop.example.com': ['shops.example'] }
    );
    expect(await dnsManagerOf(['shop.example.com'], shop)).toMatchObject({ zone: 'example.com', companies: [{ name: 'GoDaddy' }] });
  });

  it('takes the nearest zone, and never asks above the domain as registered', async () => {
    const dns = fakeDns({
      'shop.example.co.uk': ['kelly.ns.cloudflare.com'],
      'example.co.uk': ['ns01.domaincontrol.com'],
      'co.uk': ['ns1.nic.uk']
    });
    expect(await dnsManagerOf(['www.shop.example.co.uk'], dns)).toMatchObject({
      zone: 'shop.example.co.uk',
      companies: [{ name: 'Cloudflare' }]
    });
    const bare = fakeDns({ 'co.uk': ['ns1.nic.uk'] });
    expect(await dnsManagerOf(['www.example.co.uk'], bare)).toBeNull();
    expect(bare.ns).not.toHaveBeenCalledWith('co.uk');
    // Records kept in different zones have no one place to name; a TXT record's underscored name climbs like any other.
    expect(await dnsManagerOf(['shop.example.co.uk', 'netlify-challenge.example.co.uk'], dns)).toBeNull();
    const same = fakeDns({ 'shop.example.com': ['a.ns.cloudflare.com'], 'example.com': ['b.ns.cloudflare.com'] });
    expect(await dnsManagerOf(['shop.example.com', 'example.com'], same)).toBeNull();
    expect(await dnsManagerOf(['example.co.uk', '_acme-challenge.example.co.uk'], dns)).toMatchObject({ zone: 'example.co.uk' });
  });

  it('says nothing of nameservers under the author’s own domain', async () => {
    expect(await dnsManagerOf(['www.example.com'], fakeDns({ 'example.com': ['ns1.example.com', 'ns2.example.com'] }))).toBeNull();
    expect(await dnsManagerOf(['shop.example.com'], fakeDns({ 'shop.example.com': ['ns1.example.com'] }))).toBeNull();
    expect(await dnsManagerOf(['example.com'], fakeDns({ 'example.com': ['ns1.example.com', 'ns01.domaincontrol.com'] }))).toBeNull();
  });
});
