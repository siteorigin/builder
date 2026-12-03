/**
 * The author's own domains on a Cloudflare Pages project (#2646), through the domain methods of the hosting contract
 * (provider.ts, #2644).
 *
 * A domain is attached to the project, and then reported as Cloudflare has it. Where its DNS is kept decides what the
 * author still does:
 *
 * - its zone is active on the project's account (a token with Zone › Zone › Read sees it there): the app adds the
 *   proxied CNAME to the project's `*.pages.dev` address itself (Zone › DNS › Edit), and nothing is left to the author.
 *   An existing record at the name that routes elsewhere is never replaced: the author removes it first.
 * - a subdomain on any other DNS (or under a zone on the account that hands it to other name servers): the author adds
 *   the CNAME, which is reported until Cloudflare has seen it.
 * - an apex on any other DNS: Cloudflare Pages serves one only from a zone on its own account, so it is reported as
 *   needing its DNS moved there (`needsManagedDns`). Attaching it again once the zone is there adds its record.
 *
 * Whether a name is an apex is the account's zones' to say, and public DNS's when they do not have it. Removing a domain
 * detaches it, then deletes the CNAME the app made for it (#3326): only one at the name, to the project's own address,
 * with the app's comment. Any other record stays: it may be older than the app, or kept by someone else.
 */
import { Resolver } from 'node:dns/promises';
import { hostingDomainName, type HostingDnsRecord, type HostingDomain, type HostingDomainDns } from '@shared/hosting';
import { withArticle } from '@shared/collections';
import { redactSecrets } from '../sources/redact';
import { HostingError, type EnvTarget } from './provider';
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

  /** The records of `zone` named `name` (or of `type`), or the DNS permission refusal. */
  async function records(token: string, zone: { id: string; name: string }, query: string, signal?: AbortSignal): Promise<{ id: string; type: string; name: string; content: string; comment: string; said: string }[]> {
    try {
      const raw = await listAll(`/zones/${zone.id}/dns_records?${query}`, { auth: token, signal }, `DNS records of ${zone.name}`);
      return raw.filter(isObject).map((r) => ({ id: text(r.id), type: text(r.type).toUpperCase(), name: hostOf(r.name), content: hostOf(r.content), comment: text(r.comment), said: redactSecrets(text(r.content), [token]).slice(0, 200) }));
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

  async function addDomain(token: string, target: EnvTarget, name: string, signal?: AbortSignal): Promise<HostingDomain> {
    const path = pathOf(target, name);
    const doing = 'add custom domains to Cloudflare Pages projects';
    const pagesHost = await pagesDev(token, path, signal);
    const where = await place(token, target.accountId, name, true, signal);
    // The zone's records at the name are read before anything changes: a record routing elsewhere is never replaced,
    // and a token that may not read them says so before the domain is attached.
    const zone = where.zone;
    const at = zone ? await recordsAt(token, zone, name, signal) : [];
    const routed = at.some((r) => routes(r, pagesHost));
    const other = at.find((r) => !routes(r, pagesHost));
    if (zone && other)
      throw new HostingError(
        'failed',
        `${name} already has ${withArticle(other.type)} record in the Cloudflare DNS of ${zone.name}${other.said ? `, pointing at ${other.said}` : ''}. Remove it in Cloudflare’s DNS settings, then add the domain again.`
      );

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

    if (zone && !routed) {
      const record = { type: 'CNAME', name, content: pagesHost, proxied: true, ttl: 1, comment: MADE_COMMENT };
      try {
        // Made once: one that got no answer is looked for before anything is said.
        await call<unknown>(`/zones/${zone.id}/dns_records`, { auth: token, method: 'POST', json: record, signal });
      } catch (e) {
        // However it failed, the record may be there: made before the reply was lost, or by another add of the same
        // domain. Only a read that says it is not lets the domain this call attached be taken off again: one that could
        // not tell leaves it, as another add may have it.
        const made: boolean | null =
          !(e instanceof Stopped) && !signal?.aborted
            ? await recordsAt(token, zone, name, signal).then(
                (rs) => rs.some((r) => routes(r, pagesHost)),
                () => null
              )
            : null;
        if (signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
        if (made !== true) {
          const detached =
            attached && made === false
              ? await detach(token, path, name).then(
                  () => true,
                  () => false
                )
              : false;
          const left = attached && !detached ? ` ${name} stays attached to the project: add the CNAME record to ${pagesHost} in Cloudflare’s DNS settings, or remove the domain.` : '';
          if (deniedHere(e)) throw new HostingError('auth-rejected', dnsEdit(zone.name) + left);
          const err = hostingErrorOf(e, `add the DNS record of ${name}`, `Cloudflare could not find the zone ${zone.name}. Try again.`);
          throw new HostingError(err.code, err.message + left);
        }
      }
    }
    return report(token, domain, where, pagesHost);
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
  const madeIn = async (token: string, zone: { id: string; name: string }, pagesHost: string, name: string, signal?: AbortSignal) =>
    (await recordsAt(token, zone, name, signal)).filter((r) => r.type === 'CNAME' && r.content === pagesHost && r.comment === MADE_COMMENT);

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

  async function removeDomain(token: string, target: EnvTarget, name: string, signal?: AbortSignal): Promise<{ left: string } | void> {
    const path = pathOf(target, name);
    // Detached first: a domain still attached is never left without its record. One the project does not have goes on
    // too, as a detach whose reply was lost is answered that way when it is asked again.
    try {
      await detach(token, path, name, signal);
    } catch (e) {
      // Every reply may have been lost though the domain came off: asked after again, on its own time.
      if (await attachedAgain(token, path, name, AbortSignal.timeout(LAST_LOOK_MS)).catch(() => true)) throw e;
    }
    let at: Awaited<ReturnType<typeof ownDns>>;
    let made: Awaited<ReturnType<typeof madeIn>> = [];
    try {
      at = await ownDns(token, target.accountId, path, name, signal);
      if (at) made = await madeIn(token, at.zone, at.pagesHost, name, signal);
    } catch (e) {
      const needs = e instanceof HostingError && e.code === 'auth-rejected' ? ` Checking them takes the ${ZONE_READ_PERMISSION} permission, and Zone › DNS › Read or Edit, for its zone.` : '';
      return { left: `${name} was removed from the project, but SiteOrigin Builder could not check its DNS records in Cloudflare.${needs} If ${name} is not added to the project again, look in Cloudflare’s DNS settings for a CNAME record for it that points at this project’s pages.dev address and has the comment “${MADE_COMMENT}”, and delete that one, or visitors get an error.` };
    }
    if (!at || !made.length) return;
    const { zone, pagesHost } = at;
    const record = `the CNAME record SiteOrigin Builder added for it, pointing at ${pagesHost},`;
    const remedy = `If ${name} is no longer on the project, delete it in Cloudflare’s DNS settings, or visitors get an error.`;
    // Cloudflare has one CNAME at a name: the one matched here is the only one ever deleted, by its ID. Each try looks at
    // it again (repointed or commented on since, it is the author's own, and stays), then asks the project last, and once:
    // added again meanwhile (from another computer, or the project opened again), it is served through this record. The
    // last look deletes nothing, and says what became of the try before it.
    const { id } = made[0];
    let again = false;
    for (let attempt = 1; ; attempt++) {
      let pause = GONE_PAUSE_MS * attempt;
      try {
        if (!(await madeIn(token, zone, pagesHost, name, signal)).some((r) => r.id === id)) return;
        if (attempt > DELETE_TRIES || !RECORD_ID_RE.test(id)) break;
        again = await listed(call, token, path, name, signal);
        if (!again) {
          try {
            await call<unknown>(`/zones/${zone.id}/dns_records/${id}`, { auth: token, method: 'DELETE', signal });
            return;
          } catch (e) {
            if (deniedHere(e)) return { left: `${name} was removed from the project, but ${record} is still in the Cloudflare DNS of ${zone.name}, as the API token does not have the ${DNS_EDIT_PERMISSION} permission for ${zone.name}. Delete it in Cloudflare’s DNS settings: until then, visitors to ${name} get an error.` };
            throw e;
          }
        }
      } catch (e) {
        again = false;
        // No answer, busy, or gone already (404): looked at again, as a reply that was lost may have been a yes.
        if (!(busy(e) || e instanceof CloudflareUnreachable || (e instanceof CloudflareRefused && e.status === 404 && !tokenRefused(e)))) break;
        if (e instanceof CloudflareRefused && e.retryAfterMs !== null) pause = e.retryAfterMs;
        if (pause > MAX_RETRY_AFTER_MS) break;
      }
      if (!(await sleep(pause, signal).then(() => true, () => false))) break;
    }
    return {
      left: again
        ? `The project lists ${name} again, so ${record} was kept in the Cloudflare DNS of ${zone.name}. ${remedy}`
        : `${name} was removed from the project, but ${record} may still be in the Cloudflare DNS of ${zone.name}: Cloudflare did not say whether it was deleted. ${remedy}`
    };
  }

  return { addDomain, listDomains, getDomain, removeDomain, domainDns };
}
