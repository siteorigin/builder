/**
 * What the Vercel adapter (vercel.ts) reads and says of an author's own domains (#3884): which of a project's domains are
 * the author's, the ownership record Vercel asks for before it takes a name another account has, the DNS record a name
 * needs where its DNS is kept outside Vercel, and what a refused change means. Nothing here makes a request.
 */
import { hostingDomainName, type HostingDnsRecord, type HostingDomain } from '@shared/hosting';

/** What Vercel's DNS help names when its own recommended records are not in an answer. */
export const VERCEL_APEX_ADDRESS = '76.76.21.21';
export const VERCEL_CNAME_TARGET = 'cname.vercel-dns.com';

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Vercel's own addresses: a project's default one, never one of the author's domains. */
export const isVercelAddress = (name: string): boolean => name === 'vercel.app' || name.endsWith('.vercel.app');

/** A domain a project has, as much as is read of it. */
export interface ProjectDomain {
  name: string;
  /** The registered domain it is, or is under, as Vercel names it; null when Vercel did not say. */
  apex: string | null;
  verified: boolean;
  /** Whether it serves production: not a redirect, nor a Git branch's or another environment's name. */
  production: boolean;
  /** The records Vercel asks for before it takes the name, while it is not verified. */
  challenges: HostingDnsRecord[];
}

/**
 * A project's domain record, or null when it is none of the author's own: unreadable, a wildcard, or Vercel's own
 * address. A redirect, and a name for a Git branch or another environment, are the author's too: listed, so they can be
 * inspected and removed.
 */
export function projectDomain(v: unknown): ProjectDomain | null {
  if (!isRecord(v) || typeof v.name !== 'string') return null;
  const name = hostingDomainName(v.name);
  if (!name || name !== v.name.toLowerCase() || isVercelAddress(name)) return null;
  const challenges = (Array.isArray(v.verification) ? v.verification : []).flatMap((c): HostingDnsRecord[] => {
    if (!isRecord(c) || c.type !== 'TXT' || typeof c.domain !== 'string' || typeof c.value !== 'string' || !c.value) return [];
    // Its name starts with an underscore (`_vercel.example.com`), which a domain name here may not.
    const at = c.domain.trim().toLowerCase().replace(/\.$/, '');
    return /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9])?$/.test(at) && at.includes('.') ? [{ type: 'TXT', name: at, value: c.value }] : [];
  });
  return {
    name,
    apex: typeof v.apexName === 'string' ? (hostingDomainName(v.apexName) ?? null) : null,
    verified: v.verified === true,
    production: !(v.redirect || v.gitBranch || v.customEnvironmentId),
    challenges
  };
}

/** The first recommended value of rank 1 (or the lowest rank) in a list of `{ rank, value }`. */
function recommended(list: unknown, take: (value: unknown) => string | null): string | null {
  if (!Array.isArray(list)) return null;
  const ranked = list
    .filter(isRecord)
    .sort((a, b) => (typeof a.rank === 'number' ? a.rank : 99) - (typeof b.rank === 'number' ? b.rank : 99));
  for (const r of ranked) {
    const got = take(r.value);
    if (got) return got;
  }
  return null;
}

/** The record that sends `name` to Vercel, from the domain's config answer: an A record for a bare domain, else a CNAME. */
export function routingRecord(name: string, apex: boolean, config: unknown): HostingDnsRecord {
  const said = isRecord(config) ? config : {};
  if (apex) {
    const address = recommended(said.recommendedIPv4, (v) =>
      typeof v === 'string' ? v : Array.isArray(v) ? (v.find((a) => typeof a === 'string') ?? null) : null
    );
    return { type: 'A', name, value: address ?? VERCEL_APEX_ADDRESS };
  }
  const target = recommended(said.recommendedCNAME, (v) => (typeof v === 'string' ? v : null));
  return { type: 'CNAME', name, value: (target ?? VERCEL_CNAME_TARGET).replace(/\.$/, '') };
}

/** Whether the config answer says where the name's DNS points, or null when it does not say. */
export const misconfigured = (config: unknown): boolean | null =>
  isRecord(config) && typeof config.misconfigured === 'boolean' ? config.misconfigured : null;

/**
 * A domain the project has, as far on as Vercel says: waiting for its ownership record, or for its DNS; then, once the
 * DNS leads to Vercel, whether the name answers over HTTPS (`live`), does not yet (`issuing-certificate`), or could not
 * be asked (`verifying`).
 */
export function describeDomain(d: ProjectDomain, apex: boolean, config: unknown, serving: boolean | null): HostingDomain {
  const route = () => routingRecord(d.name, apex, config);
  if (!d.verified) return { name: d.name, status: 'waiting-dns', records: [...d.challenges, route()], needsManagedDns: false };
  if (misconfigured(config) !== false) return { name: d.name, status: 'waiting-dns', records: [route()], needsManagedDns: false };
  // A name that is not production's is never `live`: it would be offered as the site's address.
  const status = d.production && serving === true ? 'live' : d.production && serving === false ? 'issuing-certificate' : 'verifying';
  return { name: d.name, status, records: [], needsManagedDns: false };
}

/** A domain whose DNS could not be read: what is known of it, with no records of Vercel's own to name. */
export function unreadDomain(d: ProjectDomain): HostingDomain {
  return {
    name: d.name,
    status: d.verified ? 'verifying' : 'waiting-dns',
    records: d.verified ? [] : d.challenges,
    needsManagedDns: false
  };
}

/**
 * Why Vercel refused to add `name`, from its error code and status: `in-use` (another project or account has it),
 * `exists` (this project has it already), `invalid` (not a name it takes), otherwise `other`.
 */
export function domainRefusal(status: number, code: string | null): 'in-use' | 'exists' | 'invalid' | 'other' {
  const c = (code ?? '').toLowerCase();
  if (c === 'existing_project_domain') return 'exists';
  if (/in_use|taken|domain_moved|conflict/.test(c) || status === 409) return 'in-use';
  if (/invalid|bad_request|not_a_domain|domain_is_|forbidden_domain/.test(c) || status === 400) return 'invalid';
  return 'other';
}
