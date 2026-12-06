/**
 * What the Netlify adapter (netlify.ts) reads and says of an author's own domains (#2648): the DNS records a name
 * needs where its DNS is kept outside Netlify, the TXT record that proves it is the author's, what a site's
 * certificate says of a name, and what a refused change means. Nothing here makes a request.
 */
import { createHash } from 'node:crypto';
import { tldts } from '../lazy-packages';
import { hostingDomainName, type HostingDnsRecord, type HostingDomain } from '@shared/hosting';
import { hostName } from './production-address';

/** Netlify's load balancer, which a bare domain points at: by name, or by address where the DNS host has no ALIAS. */
export const NETLIFY_APEX_TARGET = 'apex-loadbalancer.netlify.com';
export const NETLIFY_APEX_ADDRESS = '75.2.60.5';

/**
 * The domain `name` is, or is under, as it is registered (`example.co.uk` for `www.example.co.uk`), or null for a
 * public suffix. Netlify does not say which names are bare domains, so the public suffix list does, private suffixes
 * among them: a bare domain taken for a subdomain would be given a CNAME, which stops its email, while a subdomain
 * taken for a bare domain is only given records that work there too.
 */
export const registrableDomain = (name: string): string | null => tldts().getDomain(name, { allowPrivateDomains: true });

/** Netlify's own addresses: a site's default one, never one of the author's domains. */
export const isNetlifyAddress = (name: string): boolean => name === 'netlify.app' || name.endsWith('.netlify.app');

/** A name Netlify says, as the app writes names. */
export const netlifyDomainName = (said: string): string => hostingDomainName(said) ?? said.trim().toLowerCase();

/** The record that sends `name` to the site served at `address`, its netlify.app one. */
export function routingRecord(name: string, apex: string, address: string): HostingDnsRecord {
  if (name !== apex) return { type: 'CNAME', name, value: address };
  return { type: 'ALIAS', name, value: NETLIFY_APEX_TARGET, or: [{ type: 'A', name, value: NETLIFY_APEX_ADDRESS }] };
}

/**
 * The TXT record Netlify checks before it lets a site take a name under `apex`. Its value is the caller's to choose,
 * sent with the change as `txt_record_value`. It is worked out from the site and the domain, so a record the author
 * added still passes after the app is restarted, with nothing kept. It is no secret: it says only that whoever holds
 * the domain's DNS means this site.
 */
export function challengeRecord(siteId: string, apex: string): HostingDnsRecord {
  const value = createHash('sha256').update(`siteorigin-builder netlify-challenge\0${siteId}\0${apex}`).digest('hex').slice(0, 32);
  return { type: 'TXT', name: `netlify-challenge.${apex}`, value };
}

/** A site's netlify.app address and the author's domains on it, spelled as Netlify has them, so a change writes the others back as they are. */
export interface NetlifyDomainSite {
  address: string;
  primary: string | null;
  aliases: string[];
}

/**
 * A site as its domains are read, or null when any of it cannot be: its list of aliases is written back whole, so one
 * read in part would drop the rest.
 */
export function domainSite(v: unknown): NetlifyDomainSite | null {
  if (!v || typeof v !== 'object') return null;
  const { name, default_domain: given, custom_domain: primary, domain_aliases: aliases } = v as Record<string, unknown>;
  if (typeof name !== 'string' || !name) return null;
  if (primary !== null && typeof primary !== 'string') return null;
  if (aliases !== null && !(Array.isArray(aliases) && aliases.every((a) => typeof a === 'string'))) return null;
  // As Netlify names the site's own address (a team may have its own form of it), else the one its name makes.
  const own = hostName(given);
  return {
    address: own?.endsWith('.netlify.app') ? own : `${name}.netlify.app`,
    primary: primary || null,
    aliases: ((aliases as string[] | null) ?? []).filter(Boolean)
  };
}

/** The author's domains on the site, the primary one first: never a netlify.app address. */
export function siteDomains(site: NetlifyDomainSite): string[] {
  const all = [...(site.primary ? [site.primary] : []), ...site.aliases].map(netlifyDomainName);
  return [...new Set(all)].filter((n) => !isNetlifyAddress(n));
}

/** A certificate covers a name it lists, or one a single label under a wildcard it lists. */
const covers = (listed: string, name: string): boolean => {
  const said = listed.toLowerCase();
  if (said.startsWith('*.')) return name.slice(name.indexOf('.') + 1) === netlifyDomainName(said.slice(2));
  return netlifyDomainName(said) === name;
};

/** Whether the site's certificate names `name`, itself or by a wildcard, and has not expired. */
export function certificateNames(certificate: unknown, name: string, now: number): boolean {
  if (!certificate || typeof certificate !== 'object') return false;
  const { domains, expires_at: expires } = certificate as Record<string, unknown>;
  if (typeof expires === 'string' && Date.parse(expires) <= now) return false;
  return Array.isArray(domains) && domains.some((d) => typeof d === 'string' && covers(d, name));
}

/**
 * What the site's certificate says of `name`: `issued`, it covers the name and is issued and current, so Netlify
 * serves the site there over HTTPS; `pending`, one covering the name is not that yet; `none`, there is no certificate
 * for it. Netlify names no other state of a certificate, and puts a name on one only once its DNS leads to it.
 */
export function certificateFor(certificate: unknown, name: string, now: number): 'issued' | 'pending' | 'none' {
  // An expired certificate is `none`: the name's records are listed again, as a lapsed one's DNS may have moved.
  if (!certificateNames(certificate, name, now)) return 'none';
  return (certificate as Record<string, unknown>).state === 'issued' ? 'issued' : 'pending';
}

/**
 * A domain the site has, as far on as its certificate says: its records are listed until a certificate covers it, and
 * again when the name does not answer over HTTPS with one issued (`none`). `unconfirmed`: issued, and the name gave no
 * answer in time, which says neither.
 */
export function attachedDomain(
  name: string,
  apex: string,
  address: string,
  certificate: 'issued' | 'pending' | 'none' | 'unconfirmed'
): HostingDomain {
  if (certificate === 'unconfirmed') return { name, status: 'verifying', records: [], needsManagedDns: false };
  if (certificate === 'none') return { name, status: 'waiting-dns', records: [routingRecord(name, apex, address)], needsManagedDns: false };
  return { name, status: certificate === 'issued' ? 'live' : 'issuing-certificate', records: [], needsManagedDns: false };
}

/**
 * Why Netlify refused a change of `name`, from the words of its refusal, which are never shown. `verification`: it
 * wants the TXT record first. `in-use`: another site, account or team has the name. `locked`: it is setting up a
 * certificate and changes no domain meanwhile. Otherwise `other`.
 */
export function domainRefusal(body: unknown, name: string): 'verification' | 'in-use' | 'locked' | 'other' {
  const words: string[] = [];
  const gather = (v: unknown) => {
    if (typeof v === 'string') words.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(gather);
  };
  gather(body);
  // The name itself is left out, as one such as verify.example.com would be read as Netlify's own word.
  const said = words.join('\n').toLowerCase().split(name).join(' ');
  if (/provisioning a certificate/.test(said)) return 'locked';
  // Another's claim is read first: no TXT record of this site's releases it, whatever else the refusal says.
  if (/owned by (another|the other)/.test(said)) return 'in-use';
  if (/netlify-challenge|txt_record|\btxt\b|verif/.test(said)) return 'verification';
  if (
    /must be unique|already (been )?(taken|in use|used|using|registered)|another (project|site|account|team) is (already )?using/.test(said)
  )
    return 'in-use';
  return 'other';
}
