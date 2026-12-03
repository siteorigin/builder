/**
 * The author's own domains on a Cloudflare Pages project (#2646), through the domain methods of the hosting contract
 * (provider.ts, #2644).
 *
 * A domain is attached to the project, and then reported as Cloudflare has it. Where its DNS is kept decides what the
 * author still does:
 *
 * - its zone is active on the project's account (a token with Zone › Zone › Read sees it there): the app adds the
 *   proxied CNAME to the project's `*.pages.dev` address itself (Zone › DNS › Edit), and nothing is left to the author.
 *   Records already at the name that route elsewhere are replaced only once the author agrees (#3327): every one of
 *   them, in one change Cloudflare makes whole or not at all, and what they were is said so they can be put back.
 * - a subdomain on any other DNS (or under a zone on the account that hands it to other name servers): the author adds
 *   the CNAME, which is reported until Cloudflare has seen it.
 * - an apex on any other DNS: Cloudflare Pages serves one only from a zone on its own account, so it is reported as
 *   needing its DNS moved there (`needsManagedDns`). Attaching it again once the zone is there adds its record.
 *
 * Whether a name is an apex is the account's zones' to say, and public DNS's when they do not have it. Removing a domain
 * detaches it, then deletes the CNAME the app made for it (#3326): only one at the name, to the project's own address,
 * with the app's comment. Any other record stays: it may be older than the app, or kept by someone else. The records
 * adding it replaced go back in its place when the author asks, in the same one change, while the name has no other.
 */
import { Resolver } from 'node:dns/promises';
import { dnsRecordsInWords, HOSTING_REPLACED_RECORDS_MAX, hostingDomainName, type HostingDnsRecord, type HostingDomain, type HostingDomainDns, type HostingReplacedDns, type HostingReplacedDnsRecord } from '@shared/hosting';
import { withArticle } from '@shared/collections';
import { redactSecrets } from '../sources/redact';
import { replacedRecordOk } from './binding';
import { HostingDnsConflict, HostingError, type DnsRecordInWay, type EnvTarget } from './provider';
import {
  busy,
  CloudflareRefused,
  CloudflareUnreachable,
  deniedHere,
  DNS_EDIT_PERMISSION,
  hostingErrorOf,
  isObject,
  MAX_RETRY_AFTER_MS,
  Stopped,
  tokenRefused,
  ZONE_READ_PERMISSION,
  type CloudflareClient,
  type CloudflareOptions
} from './cloudflare-api';

/** Cloudflare's code for a custom domain already on a Pages project: this one's, or another's. */
const IN_USE_CODES = new Set([8000018]);
const ZONE_ID_RE = /^[A-Za-z0-9]{1,64}$/;
const RECORD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** The comment on every CNAME the app makes: with the name and the target, what tells its own record from any other. */
const MADE_COMMENT = 'Custom domain of the Cloudflare Pages project.';
/** How long public DNS is given to say whether a name is an apex. */
const DNS_MS = 3_000;
/** The most custom domains Cloudflare lists of a Pages project in a page. */
const DOMAINS_PER_PAGE = 25;
/** How many listed domains' DNS is looked at a time. */
const PLACE_AT_ONCE = 4;
/** How often a project is asked whether a domain just taken off it is there again, and the pause between: it may be a moment behind. */
const GONE_READS = 3;
const GONE_PAUSE_MS = 1_000;
/** How long a removal whose replies were lost is given to ask whether the domain came off, beyond its own time. */
const LAST_LOOK_MS = 3_500;
/** How often a record is tried for, each time only once the project and the record have been read again. */
const DELETE_TRIES = 3;

/** A Pages custom domain, as Cloudflare reports it. */
interface PagesDomain {
  name: string;
  status: string;
  verification: { status: string; error: string };
  validation: { status: string; method: string; txtName: string; txtValue: string; error: string };
}

/** Where a domain's DNS is kept: an active zone on the account (null when it is not there), and whether it is an apex. */
interface Place {
  zone: { id: string; name: string } | null;
  apex: boolean;
  /** While reporting a domain in a zone on the account: whether its CNAME to the project is there (false: not yet). */
  routed?: boolean;
}

/** A DNS record of a zone on the account, as the adapter reads it. */
interface ZoneRecord {
  id: string;
  type: string;
  name: string;
  /** What it points at, compared as a host name: lower case, without a trailing dot. */
  content: string;
  /** What it holds, exactly. */
  raw: string;
  proxied: boolean;
  ttl: number;
  comment: string;
  /** What it holds, as the author may be told it: never the token. */
  said: string;
}

/** Records read in words, as the author may be told them: never the token. */
const recordsSaid = (rs: readonly ZoneRecord[]) => dnsRecordsInWords(rs.map((r) => ({ type: r.type, value: r.said, proxied: r.proxied })));

/** Kept records in words. */
const keptSaid = (rs: readonly HostingReplacedDnsRecord[]) => dnsRecordsInWords(rs.map((r) => ({ type: r.type, value: r.content, proxied: r.proxied })));

/** Whether two sets of records are the same records, each holding the same as before. */
const sameRecords = (a: readonly DnsRecordInWay[], b: readonly DnsRecordInWay[]) => {
  const key = (r: DnsRecordInWay) => JSON.stringify([r.id, r.type, r.content, r.proxied, r.ttl]);
  const ka = a.map(key).sort();
  const kb = b.map(key).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
};

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const hostOf = (v: unknown) => text(v).trim().toLowerCase().replace(/\.$/, '');

const domainOf = (v: unknown): PagesDomain | null => {
  if (!isObject(v) || typeof v.name !== 'string' || typeof v.status !== 'string') return null;
  const ver = isObject(v.verification_data) ? v.verification_data : {};
  const val = isObject(v.validation_data) ? v.validation_data : {};
  return {
    name: hostOf(v.name),
    status: v.status,
    verification: { status: text(ver.status), error: text(ver.error_message) },
    validation: { status: text(val.status), method: text(val.method), txtName: hostOf(val.txt_name), txtValue: text(val.txt_value), error: text(val.error_message) }
  };
};

/** Public DNS's answer, through the system's resolvers: an SOA of its own and no CNAME is an apex. */
async function publicDnsApex(name: string, signal?: AbortSignal): Promise<boolean | null> {
  if (signal?.aborted) return null;
  const resolver = new Resolver({ timeout: DNS_MS, tries: 1 });
  const stop = () => resolver.cancel();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const [soa, cname] = await Promise.allSettled([resolver.resolveSoa(name), resolver.resolveCname(name)]);
    if (cname.status === 'fulfilled' && cname.value.length) return false;
    if (soa.status === 'fulfilled') return true;
    // No SOA at a name that exists, or no such name at all: a name below an apex, or one not made yet.
    const code = (soa.reason as { code?: unknown } | null)?.code;
    return code === 'ENODATA' || code === 'ENOTFOUND' ? false : null;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/**
 * The domain methods of the Pages half of the Cloudflare adapter. `projectPath` is the project's API path (and refuses
 * a name that is no project's).
 */
export function cloudflareDomains(api: CloudflareClient, projectPath: (accountId: string, name: string) => string, opts: Pick<CloudflareOptions, 'dnsApex'> = {}) {
  const { call, retried, listAll, sleep } = api;
  const dnsApex = opts.dnsApex ?? publicDnsApex;

  const zoneRead = (doing: string) =>
    `The Cloudflare API token does not have permission to ${doing}. Edit the token in Cloudflare to give it the ${ZONE_READ_PERMISSION} permission for the domain’s zone, then try again.`;
  const dnsEdit = (zone: string) =>
    `The Cloudflare API token does not have permission to change the DNS records of ${zone}. Edit the token in Cloudflare to give it the ${DNS_EDIT_PERMISSION} permission for ${zone}, then add the domain again.`;
  const projectGone = 'Cloudflare has no such Pages project in this account. It may have been deleted: choose or create another, then try again.';

  /** The project's API path, for a Pages target and a domain name as hostingDomainName gives it. */
  const pathOf = (target: EnvTarget, name?: string) => {
    if (target.kind !== 'pages') throw new HostingError('unsupported-target', 'These custom domains are attached to Cloudflare Pages projects.');
    if (name !== undefined && hostingDomainName(name) !== name) throw new HostingError('invalid', `${String(name)} is not a domain name.`);
    return projectPath(target.accountId, target.siteId);
  };

  /** The project's `*.pages.dev` address, which a domain's CNAME points at. */
  async function pagesDev(token: string, path: string, signal?: AbortSignal): Promise<string> {
    let result: unknown;
    try {
      result = (await retried<unknown>(path, { auth: token, signal })).result;
    } catch (e) {
      throw hostingErrorOf(e, 'read Cloudflare Pages projects', projectGone);
    }
    const host = isObject(result) ? hostOf(result.subdomain) : '';
    if (!hostingDomainName(host)) throw new HostingError('failed', 'Cloudflare’s reply about the project could not be read. Try again.');
    return host;
  }

  /** A DNS record as Cloudflare gives it: `content` compared as a host name, `raw` exactly as it is held. */
  const recordOf = (token: string, r: Record<string, unknown>): ZoneRecord => ({
    id: text(r.id),
    type: text(r.type).toUpperCase(),
    name: hostOf(r.name),
    content: hostOf(r.content),
    raw: text(r.content).trim(),
    proxied: r.proxied === true,
    ttl: typeof r.ttl === 'number' ? r.ttl : 1,
    comment: text(r.comment),
    said: redactSecrets(text(r.content), [token]).slice(0, 200)
  });

  /** The records of `zone` named `name` (or of `type`), or the DNS permission refusal. */
  async function records(token: string, zone: { id: string; name: string }, query: string, signal?: AbortSignal): Promise<ZoneRecord[]> {
    try {
      const raw = await listAll(`/zones/${zone.id}/dns_records?${query}`, { auth: token, signal }, `DNS records of ${zone.name}`);
      return raw.filter(isObject).map((r) => recordOf(token, r));
    } catch (e) {
      if (deniedHere(e)) throw new HostingError('auth-rejected', dnsEdit(zone.name));
      throw hostingErrorOf(e, `read the DNS records of ${zone.name}`, `Cloudflare could not find the zone ${zone.name}. Try again.`);
    }
  }

  /** Whether `r` sends its name to the project: to its address, or to one of its branches' (`staging.<project>.pages.dev`). */
  const routes = (r: { type: string; content: string }, pagesHost: string) =>
    r.type === 'CNAME' && (r.content === pagesHost || (r.content.endsWith(`.${pagesHost}`) && !r.content.slice(0, -pagesHost.length - 1).includes('.')));

  /** The address and name records of `zone` at exactly `name`. */
  const recordsAt = async (token: string, zone: { id: string; name: string }, name: string, signal?: AbortSignal) =>
    (await records(token, zone, `name=${encodeURIComponent(name)}`, signal)).filter((r) => r.name === name && ['A', 'AAAA', 'CNAME'].includes(r.type));

  /**
   * Where `name`'s DNS is kept, as the account's zones say. Its zone is the nearest one on the account named it or a
   * parent of it, and counts only when it is active and a full setup (its name servers are Cloudflare's, not a partial
   * zone's whose DNS is kept elsewhere), and does not hand the name to other name servers: a name handed on at itself is
   * that zone's apex. When `strict`, a refusal to read zones or records is said; otherwise (while reporting) the name is
   * taken as off the account. `apex` is null when no zone on the account has the name to say.
   */
  async function zoneOf(token: string, accountId: string, name: string, strict: boolean, signal?: AbortSignal): Promise<{ zone: Place['zone']; apex: boolean | null }> {
    const labels = name.split('.');
    let found: { id: string; name: string; active: boolean } | null = null;
    try {
      for (let i = 0; i < labels.length - 1 && !found; i++) {
        const candidate = labels.slice(i).join('.');
        const list = await listAll(`/zones?name=${encodeURIComponent(candidate)}&account.id=${encodeURIComponent(accountId)}`, { auth: token, signal }, 'Cloudflare zones');
        for (const z of list) {
          if (!isObject(z) || typeof z.id !== 'string' || !ZONE_ID_RE.test(z.id) || hostOf(z.name) !== candidate) continue;
          if (isObject(z.account) && typeof z.account.id === 'string' && z.account.id !== accountId) continue;
          found = { id: z.id, name: candidate, active: z.status === 'active' && (z.type === undefined || z.type === 'full') };
          break;
        }
      }
    } catch (e) {
      if (e instanceof Stopped) throw new HostingError('cancelled', 'Canceled.');
      if (strict && deniedHere(e)) throw new HostingError('auth-rejected', zoneRead(`read the zone of ${name}`));
      if (strict) throw hostingErrorOf(e, `read the zone of ${name}`, 'Cloudflare could not find the zones of this account. Try again.');
      found = null;
    }
    if (found?.active) {
      const zone = { id: found.id, name: found.name };
      if (zone.name === name) return { zone, apex: true };
      // A name the zone hands to other name servers (NS records at it or between it and the zone) is kept there.
      try {
        // The delegation nearest the zone is the one that counts: any below it is shadowed, and never served.
        const cut = (await records(token, zone, 'type=NS', signal))
          .filter((r) => r.type === 'NS' && r.name !== zone.name && (name === r.name || name.endsWith(`.${r.name}`)))
          .sort((a, b) => a.name.length - b.name.length)[0];
        return cut ? { zone: null, apex: cut.name === name } : { zone, apex: false };
      } catch (e) {
        if (strict || (e instanceof HostingError && e.code === 'cancelled')) throw e;
        return { zone: null, apex: false };
      }
    }
    // An inactive zone is the apex's own or a parent's: a name below it is a subdomain.
    return { zone: null, apex: found ? found.name === name : null };
  }

  /** Where `name`'s DNS is kept (zoneOf), and whether it is an apex: public DNS's to say when no zone on the account has it. */
  async function place(token: string, accountId: string, name: string, strict: boolean, signal?: AbortSignal): Promise<Place> {
    const at = await zoneOf(token, accountId, name, strict, signal);
    if (at.apex !== null) return { zone: at.zone, apex: at.apex };
    let apex: boolean | null = null;
    try {
      apex = await dnsApex(name, signal);
    } catch {
      apex = null;
    }
    if (signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
    return { zone: null, apex: apex ?? name.split('.').length === 2 };
  }

  /** `d` as the contract reports it, for a domain kept at `where`, whose CNAME points at `target`. */
  function report(token: string, d: PagesDomain, where: Place, target: string): HostingDomain {
    const base = { name: d.name, records: [] as HostingDnsRecord[], needsManagedDns: false };
    if (d.status === 'active') return { ...base, status: 'live' };
    if (['blocked', 'deactivated', 'error'].includes(d.status)) {
      const said = redactSecrets((d.verification.error || d.validation.error).replace(/\s+/g, ' ').trim(), [token]).slice(0, 300);
      const reason = said
        ? `Cloudflare said: ${said}`
        : d.status === 'blocked'
          ? 'Cloudflare blocked the domain for this project.'
          : d.status === 'deactivated'
            ? 'Cloudflare deactivated the domain for this project.'
            : 'Cloudflare could not set up the domain.';
      return { ...base, status: 'failed', reason };
    }
    if (!where.zone && where.apex) return { ...base, status: 'waiting-dns', needsManagedDns: true };
    const records: HostingDnsRecord[] = [];
    // A zone on the account whose CNAME is not there (an add cut off, or the record removed since) needs it still.
    if (where.zone && where.routed === false) records.push({ type: 'CNAME', name: d.name, value: target });
    if (!where.zone) {
      if (d.verification.status !== 'active') records.push({ type: 'CNAME', name: d.name, value: target });
      if (d.validation.method === 'txt' && d.validation.status !== 'active' && /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(d.validation.txtName) && d.validation.txtValue && !d.validation.txtValue.includes(token))
        records.push({ type: 'TXT', name: d.validation.txtName, value: d.validation.txtValue });
    }
    const status = records.length ? 'waiting-dns' : d.verification.status !== 'active' ? 'verifying' : 'issuing-certificate';
    return { ...base, status, records };
  }

  /** The project's domain `name` as Cloudflare has it, or null when the project has none by that name. */
  async function own(token: string, path: string, name: string, signal?: AbortSignal): Promise<PagesDomain | null> {
    try {
      const d = domainOf((await retried<unknown>(`${path}/domains/${encodeURIComponent(name)}`, { auth: token, signal })).result);
      return d && d.name === name ? d : null;
    } catch (e) {
      if (e instanceof CloudflareRefused && e.status === 404 && !tokenRefused(e)) return null;
      throw e;
    }
  }

  /** Whether `r` is the CNAME the app makes for the project at its name: exactly that, never a branch's address (routes) or another comment. */
  const isMade = (r: ZoneRecord, pagesHost: string) => r.type === 'CNAME' && r.content === pagesHost && r.comment === MADE_COMMENT;

  /** `r` as a record the app can replace and make again, or null when it holds what it could not (the token, or more than a record can). */
  const inWayOf = (token: string, r: ZoneRecord): DnsRecordInWay | null => {
    const kept = { id: r.id, type: r.type, content: r.type === 'CNAME' ? r.content : r.raw, proxied: r.proxied, ttl: r.ttl };
    return RECORD_ID_RE.test(r.id) && redactSecrets(r.raw, [token]) === r.raw && replacedRecordOk(kept) ? (kept as DnsRecordInWay) : null;
  };

  /**
   * The records at `name` that send it elsewhere, before anything changes (#3327): a conflict the author can agree to
   * replace, or a refusal when one holds what the app could not make again. None when nothing is in the way.
   */
  function inWay(token: string, name: string, zone: { id: string; name: string }, others: ZoneRecord[]): HostingDnsConflict | null {
    if (!others.length) return null;
    const one = others.length === 1;
    const said = one ? `${withArticle(others[0].type)} record in the Cloudflare DNS of ${zone.name}${others[0].said ? `, pointing at ${others[0].said}` : ''}` : `${others.length} records in the Cloudflare DNS of ${zone.name}: ${recordsSaid(others)}`;
    const message = `${name} already has ${said}. Remove ${one ? 'it' : 'them'} in Cloudflare’s DNS settings, then add the domain again.`;
    const records = others.map((r) => inWayOf(token, r));
    if (records.length > HOSTING_REPLACED_RECORDS_MAX || records.some((r) => !r)) throw new HostingError('failed', message);
    return new HostingDnsConflict(message, name, zone, records as DnsRecordInWay[]);
  }

  async function addDomain(token: string, target: EnvTarget, name: string, signal?: AbortSignal, replace?: (found: HostingDnsConflict) => boolean | Promise<boolean>): Promise<HostingDomain & { replaced?: HostingReplacedDns }> {
    const path = pathOf(target, name);
    const doing = 'add custom domains to Cloudflare Pages projects';
    const pagesHost = await pagesDev(token, path, signal);
    const where = await place(token, target.accountId, name, true, signal);
    // The zone's records at the name are read before anything changes: records routing elsewhere are replaced only once
    // the author agrees to these very ones, and a token that may not read them says so before the domain is attached.
    const zone = where.zone;
    const at = zone ? await recordsAt(token, zone, name, signal) : [];
    let routed = at.some((r) => routes(r, pagesHost));
    const conflict = zone ? inWay(token, name, zone, at.filter((r) => !routes(r, pagesHost))) : null;
    if (conflict && !(await replace?.(conflict))) throw conflict;
    let replacing = conflict?.records ?? [];

    let domain: PagesDomain | null = null;
    let attached = false;
    try {
      // Made once: one that got no answer is looked for, as is one Cloudflare says is attached already.
      domain = domainOf((await call<unknown>(`${path}/domains`, { auth: token, method: 'POST', json: { name }, signal })).result);
      attached = true;
      if (!domain || domain.name !== name) domain = await own(token, path, name, signal);
    } catch (e) {
      if (e instanceof Stopped) throw hostingErrorOf(e, doing, projectGone);
      const inUse = e instanceof CloudflareRefused && e.codes.some((c) => IN_USE_CODES.has(c));
      const unanswered = e instanceof CloudflareUnreachable || busy(e);
      if (!inUse && !unanswered) {
        if (e instanceof CloudflareRefused && !where.zone && where.apex && e.status >= 400 && e.status < 500 && ![401, 403, 404, 429].includes(e.status) && !tokenRefused(e))
          throw new HostingError('managed-dns-required', `Cloudflare Pages serves ${name} only once its DNS is on this Cloudflare account. Add the domain to Cloudflare, or use a subdomain such as www.${name}.`);
        throw hostingErrorOf(e, doing, projectGone);
      }
      try {
        domain = await own(token, path, name, signal);
      } catch (again) {
        throw hostingErrorOf(again, doing, projectGone);
      }
      if (!domain && inUse) throw new HostingError('domain-in-use', `${name} is already attached to another Cloudflare Pages project, in this account or another. Remove it there first, then add it here again.`);
      if (!domain) throw new HostingError('failed', `Cloudflare did not answer whether it added ${name}. Refresh the project’s domains before adding it again.`);
    }
    if (!domain) throw new HostingError('failed', `Cloudflare added ${name}, but its reply could not be read. Refresh the project’s domains.`);

    /** Take off the domain this call attached, when nothing routes it to the project: true once it is off. */
    const undo = async () =>
      attached
        ? await detach(token, path, name).then(
            () => true,
            () => false
          )
        : false;

    if (zone && replacing.length) {
      // Looked at again just before they go: one changed while the domain was being attached (edited where it is, or
      // another added) is asked about again, never replaced unseen.
      let rs: ZoneRecord[] = [];
      let now: HostingDnsConflict | null;
      try {
        rs = await recordsAt(token, zone, name, signal);
        now = inWay(token, name, zone, rs.filter((r) => !routes(r, pagesHost)));
      } catch (e) {
        if (signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
        const off = await undo();
        throw new HostingError(e instanceof HostingError ? e.code : 'failed', `${e instanceof Error ? e.message : 'The DNS records could not be read again.'} Nothing in its DNS was changed.${attached && !off ? ` ${name} stays attached to the project: remove it, or add it again.` : ''}`);
      }
      if (!now && rs.some((r) => routes(r, pagesHost))) {
        // Sent to the project meanwhile (by hand, in Cloudflare): nothing is left to replace, and the domain it serves stays.
        replacing = [];
        routed = true;
      } else if (!now || !sameRecords(now.records, replacing)) {
        const off = await undo();
        if (now) throw now;
        // What was in the way has gone meanwhile: the domain is added as for a free name, from the start.
        throw new HostingError('failed', `The DNS records of ${name} changed while it was being added. Nothing in its DNS was changed${attached && !off ? `, and ${name} stays attached to the project` : ''}. Add the domain again.`);
      }
    }

    let reply: unknown = null;
    if (zone && (!routed || replacing.length)) {
      const record = { type: 'CNAME', name, content: pagesHost, proxied: true, ttl: 1, comment: MADE_COMMENT };
      const gone = new Set(replacing.map((r) => r.id));
      try {
        // Made once: one that got no answer is looked for before anything is said. Records in the way go in the same
        // change as the CNAME: Cloudflare makes all of it or none, so a refused CNAME leaves them where they were.
        reply = replacing.length
          ? (await call<unknown>(`/zones/${zone.id}/dns_records/batch`, { auth: token, method: 'POST', json: { deletes: replacing.map((r) => ({ id: r.id })), posts: routed ? [] : [record] }, signal })).result
          : await call<unknown>(`/zones/${zone.id}/dns_records`, { auth: token, method: 'POST', json: record, signal });
      } catch (e) {
        // However it failed, the record may be there: made before the reply was lost, or by another add of the same
        // domain. Only a read that says it is not lets the domain this call attached be taken off again: one that could
        // not tell leaves it, as another add may have it. A change made whole or not at all is made once its CNAME is
        // there and what it replaced is gone. It was not made when every record it replaces is still there and Cloudflare
        // refused it outright: a change that got no answer may still be made after this look. Anything else (the CNAME
        // deleted since by someone, say) can't tell. Called off as records were being replaced, they are looked for once
        // more on their own short time, so the author is never left without what they were.
        const late = e instanceof Stopped || !!signal?.aborted;
        const answered = e instanceof CloudflareRefused && !busy(e);
        const made: boolean | null =
          !late || replacing.length
            ? await recordsAt(token, zone, name, late ? AbortSignal.timeout(LAST_LOOK_MS) : signal).then(
                (rs) => {
                  const still = rs.filter((r) => gone.has(r.id)).length;
                  if ((routed || rs.some((r) => routes(r, pagesHost))) && !still) return true;
                  return still === gone.size && (answered || !gone.size) ? false : null;
                },
                () => null
              )
            : null;
        if (late && !replacing.length) throw new HostingError('cancelled', 'Canceled.');
        if (made !== true) {
          const detached = !late && attached && made === false && !routed ? await undo() : false;
          const left =
            attached && !detached
              ? replacing.length
                ? ` ${name} stays attached to the project: add it again to finish, or remove it.`
                : ` ${name} stays attached to the project: add the CNAME record to ${pagesHost} in Cloudflare’s DNS settings, or remove the domain.`
              : '';
          // Never left unsaid: the records it was replacing, as they were, if the change was made after all.
          const were = replacing.length ? (made === false ? ' Its DNS records were left as they were.' : ` If its DNS records were replaced after all, they were ${keptSaid(replacing)}.`) : '';
          if (late) throw new HostingError('failed', `Cloudflare took too long to answer while replacing the DNS records of ${name}.${were}${left}`);
          if (deniedHere(e)) throw new HostingError('auth-rejected', dnsEdit(zone.name) + left + were);
          const err = hostingErrorOf(e, replacing.length ? `replace the DNS records of ${name}` : `add the DNS record of ${name}`, `Cloudflare could not find the zone ${zone.name}. Try again.`);
          throw new HostingError(err.code, err.message + left + were);
        }
      }
    }
    if (!zone || !replacing.length) return report(token, domain, where, pagesHost);
    // What was replaced, as Cloudflare says it deleted them where it says so: an edit just before the change is kept too.
    // Only one that says all of it: a record missing its proxy setting or TTL is kept as it was read.
    const deleted =
      isObject(reply) && Array.isArray(reply.deletes)
        ? reply.deletes
            .filter(isObject)
            .filter((r) => typeof r.proxied === 'boolean' && typeof r.ttl === 'number')
            .map((r) => inWayOf(token, recordOf(token, r)))
        : [];
    replacing = replacing.map((r) => deleted.find((d) => d?.id === r.id) ?? r);
    return { ...report(token, domain, where, pagesHost), replaced: { zoneId: zone.id, records: replacing.map(({ type, content, proxied, ttl }) => ({ type, content, proxied, ttl })) } };
  }

  /** Where a domain being reported is kept, and whether its CNAME is in place when that is a zone on the account. */
  async function placed(token: string, accountId: string, name: string, pagesHost: string, signal?: AbortSignal): Promise<Place> {
    const where = await place(token, accountId, name, false, signal);
    if (!where.zone) return where;
    try {
      return { ...where, routed: (await recordsAt(token, where.zone, name, signal)).some((r) => routes(r, pagesHost)) };
    } catch (e) {
      if (e instanceof HostingError && e.code === 'cancelled') throw e;
      return where;
    }
  }

  async function listDomains(token: string, target: EnvTarget, signal?: AbortSignal): Promise<HostingDomain[]> {
    const path = pathOf(target);
    let raw: unknown[];
    try {
      raw = await listAll(`${path}/domains`, { auth: token, signal }, 'custom domains', DOMAINS_PER_PAGE);
    } catch (e) {
      throw hostingErrorOf(e, 'read the custom domains of Cloudflare Pages projects', projectGone);
    }
    const seen = new Set<string>();
    const domains = raw.map(domainOf).filter((d): d is PagesDomain => !!d && !!hostingDomainName(d.name) && !seen.has(d.name) && !!seen.add(d.name));
    if (!domains.length) return [];
    const pagesHost = await pagesDev(token, path, signal);
    // A few placed at a time: one slow answer about a domain's DNS does not hold the others, and a long list does not
    // spend the token's requests all at once.
    const out: HostingDomain[] = new Array(domains.length);
    let next = 0;
    const worker = async () => {
      while (next < domains.length) {
        const i = next++;
        const d = domains[i];
        out[i] = report(token, d, d.status === 'active' ? { zone: null, apex: false } : await placed(token, target.accountId, d.name, pagesHost, signal), pagesHost);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PLACE_AT_ONCE, domains.length) }, worker));
    return out;
  }

  async function getDomain(token: string, target: EnvTarget, name: string, signal?: AbortSignal): Promise<HostingDomain> {
    const path = pathOf(target, name);
    let d: PagesDomain | null;
    try {
      d = await own(token, path, name, signal);
    } catch (e) {
      throw hostingErrorOf(e, 'read the custom domains of Cloudflare Pages projects', projectGone);
    }
    if (!d) throw new HostingError('not-found', `${name} is not attached to this Cloudflare Pages project.`);
    if (d.status === 'active') return report(token, d, { zone: null, apex: false }, '');
    const pagesHost = await pagesDev(token, path, signal);
    return report(token, d, await placed(token, target.accountId, name, pagesHost, signal), pagesHost);
  }

  /** Take `name` off the project, and leave its DNS alone: an add undoing itself must not delete a record another add made. */
  async function detach(token: string, path: string, name: string, signal?: AbortSignal): Promise<void> {
    try {
      await retried<unknown>(`${path}/domains/${encodeURIComponent(name)}`, { auth: token, method: 'DELETE', signal });
    } catch (e) {
      // One the project does not have is removed already.
      if (e instanceof CloudflareRefused && e.status === 404 && !tokenRefused(e)) return;
      throw hostingErrorOf(e, 'remove custom domains from Cloudflare Pages projects', projectGone);
    }
  }

  /** The CNAMEs the app made for the project at `name` in `zone`: exactly what addDomain makes, never a branch's address (routes) or another comment. */
  const madeIn = async (token: string, zone: { id: string; name: string }, pagesHost: string, name: string, signal?: AbortSignal) => (await recordsAt(token, zone, name, signal)).filter((r) => isMade(r, pagesHost));

  /** The zone on the account that keeps `name`'s DNS and the project's address, or null when its DNS is elsewhere. */
  async function ownDns(token: string, accountId: string, path: string, name: string, signal?: AbortSignal) {
    const { zone } = await zoneOf(token, accountId, name, true, signal);
    return zone ? { zone, pagesHost: await pagesDev(token, path, signal) } : null;
  }

  /** Whether the project has `name`: only its 404 says it does not. */
  async function listed(ask: CloudflareClient['call'], token: string, path: string, name: string, signal?: AbortSignal): Promise<boolean> {
    try {
      await ask<unknown>(`${path}/domains/${encodeURIComponent(name)}`, { auth: token, signal });
      return true;
    } catch (e) {
      if (e instanceof CloudflareRefused && e.status === 404 && !tokenRefused(e)) return false;
      throw e;
    }
  }

  /** Whether the project still has `name` after a detach that got no answer, read a few times: it may be a moment behind. */
  async function attachedAgain(token: string, path: string, name: string, signal?: AbortSignal): Promise<boolean> {
    for (let read = 1; ; read++) {
      if (!(await listed(retried, token, path, name, signal))) return false;
      if (read >= GONE_READS) return true;
      await sleep(GONE_PAUSE_MS, signal);
    }
  }

  async function domainDns(token: string, target: EnvTarget, name: string, signal?: AbortSignal): Promise<HostingDomainDns> {
    const path = pathOf(target, name);
    try {
      const at = await ownDns(token, target.accountId, path, name, signal);
      return at && (await madeIn(token, at.zone, at.pagesHost, name, signal)).length ? 'made' : 'kept';
    } catch (e) {
      if (e instanceof HostingError && e.code === 'cancelled') throw e;
      return 'unknown';
    }
  }

  /** Whether `k` is at the name again: Cloudflare takes no second record of the same type and value, whatever its settings. */
  const isBack = (rs: ZoneRecord[], k: HostingReplacedDnsRecord) => rs.some((r) => r.type === k.type && (k.type === 'CNAME' ? r.content === k.content : r.raw === k.content));
  /** Whether every record of `kept` is at the name again. */
  const putBack = (rs: ZoneRecord[], kept: readonly HostingReplacedDnsRecord[]) => kept.every((k) => isBack(rs, k));

  async function removeDomain(token: string, target: EnvTarget, name: string, signal?: AbortSignal, restore?: HostingReplacedDns): Promise<{ left: string; listed?: true } | void> {
    const path = pathOf(target, name);
    // Detached first: a domain still attached is never left without its record. One the project does not have goes on
    // too, as a detach whose reply was lost is answered that way when it is asked again.
    try {
      await detach(token, path, name, signal);
    } catch (e) {
      // Every reply may have been lost though the domain came off: asked after again, on its own time.
      if (await attachedAgain(token, path, name, AbortSignal.timeout(LAST_LOOK_MS)).catch(() => true)) throw e;
    }
    const kept = restore?.records.length ? restore.records : null;
    // What the author is told of the records adding it replaced (#3327), when they are not put back or may not be: each
    // as it was, so they can be made again by hand.
    const them = kept?.length === 1 ? 'it' : 'them';
    const notBack = (why: string, which = kept) =>
      which?.length ? ` ${kept && which.length < kept.length ? 'Some of the' : 'The'} DNS records it replaced were not put back${why}: ${keptSaid(which)}. Add ${which.length === 1 ? 'it' : 'them'} again in Cloudflare’s DNS settings to send visitors there again.` : '';
    const maybeBack = kept ? ` Cloudflare did not say whether the DNS records it replaced were put back: ${keptSaid(kept)}. If ${kept.length === 1 ? 'it is' : 'they are'} not in Cloudflare’s DNS settings, add ${them} again there.` : '';
    let at: Awaited<ReturnType<typeof ownDns>>;
    let made: Awaited<ReturnType<typeof madeIn>> = [];
    try {
      at = await ownDns(token, target.accountId, path, name, signal);
      if (at) made = await madeIn(token, at.zone, at.pagesHost, name, signal);
    } catch (e) {
      const needs = e instanceof HostingError && e.code === 'auth-rejected' ? ` Checking them takes the ${ZONE_READ_PERMISSION} permission, and Zone › DNS › Read or Edit, for its zone.` : '';
      return { left: `${name} was removed from the project, but SiteOrigin Builder could not check its DNS records in Cloudflare.${needs} If ${name} is not added to the project again, look in Cloudflare’s DNS settings for a CNAME record for it that points at this project’s pages.dev address and has the comment “${MADE_COMMENT}”, and delete that one, or visitors get an error.${notBack('')}` };
    }
    // Put back only in the zone they were in: a name whose DNS has moved since is the new zone's to say.
    const restoring = kept && at && at.zone.id === restore?.zoneId ? kept : null;
    const moved = kept && !restoring ? notBack(`, as ${name} is no longer in the Cloudflare zone they were in`) : '';
    const done = moved ? { left: `${name} was removed from the project.${moved}` } : undefined;
    if (!at || (!made.length && !restoring)) return done;
    const { zone, pagesHost } = at;
    const record = `the CNAME record SiteOrigin Builder added for it, pointing at ${pagesHost},`;
    const remedy = `If ${name} is no longer on the project, delete it in Cloudflare’s DNS settings, or visitors get an error.`;
    // Cloudflare has one CNAME at a name: the one matched here is the only one ever deleted, by its ID. Each try looks at
    // the name again (the CNAME repointed or commented on since is the author's own, and stays; another record there
    // is someone's, and nothing is put back over it), then asks the project last, and once: added again meanwhile (from
    // another computer, or the project opened again), it is served through this record. The CNAME and the records it
    // replaced change places in one change, made whole or not at all. The last look changes nothing, and says what
    // became of the try before it.
    const id = made[0]?.id ?? null;
    let again = false;
    let taken: HostingReplacedDnsRecord[] | null = null;
    let refused = false;
    let mine = id !== null;
    for (let attempt = 1; ; attempt++) {
      let pause = GONE_PAUSE_MS * attempt;
      try {
        const rs = await recordsAt(token, zone, name, signal);
        mine = id !== null && rs.some((r) => r.id === id && isMade(r, pagesHost));
        if (restoring) {
          if (!mine && putBack(rs, restoring)) return;
          if (!mine && rs.length) {
            // Someone's records at the name: nothing is put over them, and only those not there already are said.
            taken = restoring.filter((k) => !isBack(rs, k));
            break;
          }
        } else if (!mine) return done;
        if (attempt > DELETE_TRIES || (mine && !RECORD_ID_RE.test(id ?? ''))) break;
        again = await listed(call, token, path, name, signal);
        if (!again) {
          try {
            if (restoring)
              await call<unknown>(`/zones/${zone.id}/dns_records/batch`, {
                auth: token,
                method: 'POST',
                json: { deletes: mine ? [{ id }] : [], posts: restoring.map((r) => ({ type: r.type, name, content: r.content, proxied: r.proxied, ttl: r.ttl })) },
                signal
              });
            else await call<unknown>(`/zones/${zone.id}/dns_records/${id}`, { auth: token, method: 'DELETE', signal });
            return restoring ? undefined : done;
          } catch (e) {
            if (deniedHere(e))
              return {
                left: mine
                  ? `${name} was removed from the project, but ${record} is still in the Cloudflare DNS of ${zone.name}, as the API token does not have the ${DNS_EDIT_PERMISSION} permission for ${zone.name}. Delete it in Cloudflare’s DNS settings: until then, visitors to ${name} get an error.${notBack('')}`
                  : `${name} was removed from the project.${notBack(`, as the API token does not have the ${DNS_EDIT_PERMISSION} permission for ${zone.name}`)}`
              };
            // Refused outright: nothing of the change was made.
            refused = e instanceof CloudflareRefused && e.status !== 404 && !busy(e);
            throw e;
          }
        }
      } catch (e) {
        // No answer, busy, or gone already (404): looked at again, as a reply that was lost may have been a yes.
        if (!(busy(e) || e instanceof CloudflareUnreachable || (e instanceof CloudflareRefused && e.status === 404 && !tokenRefused(e)))) break;
        if (e instanceof CloudflareRefused && e.retryAfterMs !== null) pause = e.retryAfterMs;
        if (pause > MAX_RETRY_AFTER_MS) break;
      }
      if (!(await sleep(pause, signal).then(() => true, () => false))) break;
    }
    if (taken) return { left: `${name} was removed from the project.${notBack(`, as the Cloudflare DNS of ${zone.name} has other records for ${name} now`, taken)}` };
    if (restoring && refused) {
      // Said as the name is now: a try before whose reply was lost may have put them back after all, and this refusal
      // was of the same ones again; or someone changed the name meanwhile.
      const last = await recordsAt(token, zone, name, signal).catch(() => null);
      let missing = restoring;
      if (last) {
        mine = id !== null && last.some((r) => r.id === id && isMade(r, pagesHost));
        missing = restoring.filter((k) => !isBack(last, k));
        if (!mine && !missing.length) return;
      }
      return { left: mine ? `${name} was removed from the project, but Cloudflare refused to put back the DNS records it replaced, so ${record} is still in the Cloudflare DNS of ${zone.name}. ${remedy}${notBack('', missing)}` : `${name} was removed from the project.${notBack(', as Cloudflare refused them', missing)}` };
    }
    // Still the project's (#3327): what adding it replaced stays kept, for when it is removed again.
    const stillKept = kept ? ` The DNS records it replaced were not put back: removing ${name} again offers to.` : '';
    if (again) return { left: mine ? `The project lists ${name} again, so ${record} was kept in the Cloudflare DNS of ${zone.name}. ${remedy}${stillKept}` : `The project lists ${name} again, so nothing was changed in its DNS.${stillKept}`, listed: true };
    return { left: mine ? `${name} was removed from the project, but ${record} may still be in the Cloudflare DNS of ${zone.name}: Cloudflare did not say whether it was deleted. ${remedy}${maybeBack}` : `${name} was removed from the project.${maybeBack}` };
  }

  return { addDomain, listDomains, getDomain, removeDomain, domainDns };
}
