/**
 * Who runs a domain's DNS (#3330), so the records help names where to add a record: the company its nameservers belong
 * to, which is often not the one the domain was registered with. Best effort, for every host alike: null whenever the
 * answer is not certain, and the help then says nothing of a company.
 */
import { Resolver } from 'node:dns/promises';
import type { DnsCompany, DnsManager } from '@shared/hosting';
import { tldts } from '../lazy-packages';
import { registrableDomain } from './netlify-domains';

/** The two questions asked of DNS; tests answer them. */
export interface DnsQuestions {
  ns(name: string): Promise<string[]>;
  cname(name: string): Promise<string[]>;
  cancel(): void;
}

/** How long one lookup may take, every parent it climbs to included. */
const LOOKUP_MS = 4_000;

const company = (name: string, help: string): DnsCompany => ({ name, help });
const SQUARESPACE = company('Squarespace', 'https://support.squarespace.com/hc/en-us/articles/360002101888');

/**
 * The companies whose nameservers the app knows: the domains they are under, or the pattern a whole name has. A
 * nameserver domain several companies use is listed with each of them, or left out (nsone.net) and said as it is.
 */
const KNOWN: { under?: string[]; is?: RegExp; companies: DnsCompany[] }[] = [
  { under: ['ns.cloudflare.com', 'foundationdns.com', 'foundationdns.net', 'foundationdns.org'], companies: [company('Cloudflare', 'https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/')] },
  { under: ['domaincontrol.com'], companies: [company('GoDaddy', 'https://www.godaddy.com/en/help/manage-dns-records-680')] },
  { under: ['registrar-servers.com', 'namecheaphosting.com'], companies: [company('Namecheap', 'https://www.namecheap.com/support/knowledgebase/article.aspx/434/2237/how-do-i-set-up-host-records-for-a-domain')] },
  { under: ['squarespacedns.com'], companies: [SQUARESPACE] },
  // Domains that were at Google Domains are Squarespace's now, on the same nameservers as Google Cloud DNS.
  { is: /^ns-cloud-[a-z]\d+\.googledomains\.com$/, companies: [company('Google Cloud DNS', 'https://docs.cloud.google.com/dns/docs/records'), SQUARESPACE] },
  { is: /^ns-\d+\.awsdns-\d+\.(?:com|net|org|co\.uk)$/, companies: [company('Amazon Route 53', 'https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/RRSchanges_console.html')] },
  { under: ['azure-dns.com', 'azure-dns.net', 'azure-dns.org', 'azure-dns.info'], companies: [company('Azure DNS', 'https://learn.microsoft.com/azure/dns/dns-getstarted-portal')] },
  { under: ['digitalocean.com'], companies: [company('DigitalOcean', 'https://docs.digitalocean.com/products/networking/dns/getting-started/quickstart/')] },
  { under: ['wixdns.net'], companies: [company('Wix', 'https://support.wix.com/en/article/editing-dns-records-in-your-wix-account')] },
  { under: ['dns-parking.com'], companies: [company('Hostinger', 'https://www.hostinger.com/support/1583249-how-to-manage-dns-records-at-hostinger/')] },
  { under: ['ui-dns.com', 'ui-dns.de', 'ui-dns.org', 'ui-dns.biz'], companies: [company('IONOS', 'https://www.ionos.com/help/domains/dns-settings/')] },
  { under: ['bluehost.com'], companies: [company('Bluehost', 'https://www.bluehost.com/hosting/help/dns-management-add-edit-or-delete-dns-entries/1000')] },
  { under: ['hostgator.com'], companies: [company('HostGator', 'https://www.hostgator.com/help/article/changing-dns-records')] },
  { under: ['dreamhost.com'], companies: [company('DreamHost', 'https://help.dreamhost.com/hc/en-us/articles/360035516812-Adding-custom-DNS-records')] },
  { under: ['siteground.net'], companies: [company('SiteGround', 'https://www.siteground.com/kb/manage-dns-records')] },
  { under: ['ovh.net'], companies: [company('OVHcloud', 'https://docs.ovhcloud.com/en/guides/web-cloud/domains/dns-zone-records')] },
  { under: ['gandi.net'], companies: [company('Gandi', 'https://docs.gandi.net/en/domain_names/common_operations/dns_records.html')] },
  { under: ['ns.porkbun.com'], companies: [company('Porkbun', 'https://kb.porkbun.com/article/231-how-to-add-dns-records-on-porkbun')] },
  { under: ['hover.com'], companies: [company('Hover', 'https://support.hover.com/support/solutions/articles/201000064728')] },
  { under: ['vercel-dns.com'], companies: [company('Vercel', 'https://vercel.com/docs/domains/managing-dns-records')] },
  { under: ['wordpress.com'], companies: [company('WordPress.com', 'https://wordpress.com/support/domains/custom-dns/')] },
  { under: ['worldnic.com'], companies: [company('Network Solutions', 'https://www.networksolutions.com/help/article/manage-dns-adns-records')] },
  { under: ['dnsimple.com', 'dnsimple-edge.com', 'dnsimple-edge.net', 'dnsimple-edge.io', 'dnsimple-edge.org'], companies: [company('DNSimple', 'https://support.dnsimple.com/articles/how-to-add-dns-records/')] },
  { under: ['ns.hetzner.com', 'ns.hetzner.de'], companies: [company('Hetzner', 'https://docs.hetzner.com/networking/dns/getting-started/adding-records/')] }
];

const HOST_NAME = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/;

/** Whose nameservers `said` are, for the zone `zone`: null when they are the author's own, or name no one clearly. */
function managerOf(zone: string, said: readonly string[]): DnsManager | null {
  const servers = [...new Set(said.map((s) => s.trim().toLowerCase().replace(/\.$/, '')))];
  if (!servers.length || servers.some((s) => !HOST_NAME.test(s))) return null;
  // Nameservers under the author's own domain (ns1.example.com) say nothing of the company behind them.
  const own = registrableDomain(zone) ?? zone;
  if (servers.some((s) => s === own || s.endsWith(`.${own}`))) return null;
  const known = servers.map((s) => KNOWN.find((k) => k.is?.test(s) || k.under?.some((d) => s.endsWith(`.${d}`))));
  if (known[0] && known.every((k) => k === known[0])) return { zone, companies: known[0].companies, nameservers: [] };
  // As registered, so a company's own name is said (dns.co.uk for ns1.dns.co.uk), once for one spread over several
  // endings (clusterdns.com, clusterdns.net). More than two would name no one.
  const byName = new Map<string, string>();
  for (const s of [...servers].sort()) {
    const domain = registrableDomain(s) ?? tldts().getDomain(s);
    if (!domain) return null;
    const name = domain.slice(0, domain.indexOf('.'));
    if (!byName.has(name)) byName.set(name, domain);
  }
  return byName.size <= 2 ? { zone, companies: [], nameservers: [...byName.values()].sort() } : null;
}

/** DNS has no such record there, or no such name: a definite answer, unlike a lookup that failed. */
const none = (e: unknown) => ['ENODATA', 'ENOTFOUND'].includes(String((e as { code?: unknown } | null)?.code));

/** The nearest zone at or above `name`, up to the domain as registered, and who runs it. */
async function lookUp(name: string, dns: DnsQuestions, over: () => boolean): Promise<DnsManager | null> {
  const top = registrableDomain(name);
  if (!top) return null;
  for (let at = name; at === top || at.endsWith(`.${top}`); at = at.slice(at.indexOf('.') + 1)) {
    const [ns, cname] = await Promise.allSettled([dns.ns(at), dns.cname(at)]);
    // Called off: nothing more is asked.
    if (over()) return null;
    // A failure says nothing of this name, and its parent's company could be the wrong one.
    if (cname.status === 'rejected' && !none(cname.reason)) return null;
    // At a CNAME the nameservers can be its target's. A name with one is no zone, so its parent is asked.
    if (cname.status === 'fulfilled' && cname.value.length) continue;
    if (ns.status === 'rejected' && !none(ns.reason)) return null;
    if (ns.status === 'fulfilled' && ns.value.length) return managerOf(at, ns.value);
  }
  return null;
}

function publicDns(): DnsQuestions {
  const resolver = new Resolver({ timeout: 2_000, tries: 1 });
  return { ns: (n) => resolver.resolveNs(n), cname: (n) => resolver.resolveCname(n), cancel: () => resolver.cancel() };
}

/**
 * Who runs the DNS every one of `names` is kept in, or null when that can't be said: a lookup failed or took too long,
 * or the names are kept in different zones.
 */
export async function dnsManagerOf(names: readonly string[], dns: DnsQuestions = publicDns(), withinMs = LOOKUP_MS): Promise<DnsManager | null> {
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      over = true;
      resolve(null);
      dns.cancel();
    }, withinMs);
  });
  try {
    const all = Promise.all([...new Set(names)].map((n) => lookUp(n, dns, () => over))).then((found) => (found[0] && found.every((f) => f?.zone === found[0]!.zone) ? found[0] : null));
    return await Promise.race([all, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
