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
 *
 * The bare domain of a zone on the account can also have its www sent to it (#3328), when the author asks: a Single
 * Redirect rule added to the zone's redirect rules (Zone › Single Redirect › Edit), from any path at www, over HTTP or
 * HTTPS, to the same path and query at the bare domain, and a proxied placeholder record at www when there is none, as a
 * rule runs only for a name Cloudflare answers for. A record already at www, or a rule of the author's for it, is left
 * as it is, and the redirect is skipped with the reason. Removing the bare domain deletes the rule and the placeholder
 * the app made, matched as its CNAME is, and leaves every other rule in the zone.
 */
import { Resolver } from 'node:dns/promises';
import { hostingDomainName, type HostingDnsMade, type HostingDnsRecord, type HostingDomain, type HostingDomainDns, type HostingWwwRedirect } from '@shared/hosting';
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
  REDIRECT_EDIT_PERMISSION,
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
/** The phase of a zone's Single Redirect rules: its entrypoint ruleset holds them, in order. */
const REDIRECT_PHASE = 'http_request_dynamic_redirect';
const RULESET_ID_RE = /^[A-Za-z0-9]{1,64}$/;
/** The description of the redirect rule the app adds: with its expression and target, what tells its own rule from any other. */
const WWW_RULE = 'Sends www to the custom domain of the Cloudflare Pages project.';
/**
 * The record the app puts at www when there is none, and its comment: a proxied address from the range kept for
 * discarding traffic, so Cloudflare answers for www and its redirect runs, and nothing ever reaches the address itself.
 */
const WWW_ADDRESS = '100::';
const WWW_COMMENT = 'Placeholder for the redirect from www to the custom domain of the Cloudflare Pages project.';

/** The rule that sends `www.<name>` to `name`, as the app adds it: any path, over HTTP or HTTPS, kept with its query, in one 301. */
const wwwRule = (name: string) => ({
  expression: `http.host eq "www.${name}"`,
  description: WWW_RULE,
  action: 'redirect',
  action_parameters: { from_value: { status_code: 301, target_url: { expression: `concat("https://${name}", http.request.uri.path)` }, preserve_query_string: true } },
  enabled: true
});

/** A Single Redirect rule as Cloudflare lists it in a zone's entrypoint. */
interface RedirectRule {
  id: string;
  expression: string;
  enabled: boolean;
  /** Whether it is the rule the app adds for `name`: its description, expression and target exactly. */
  own: (name: string) => boolean;
}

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

const ruleOf = (v: unknown): RedirectRule | null => {
  if (!isObject(v) || typeof v.id !== 'string' || !v.id) return null;
  const params = isObject(v.action_parameters) ? v.action_parameters : {};
  const from = isObject(params.from_value) ? params.from_value : {};
  const target = isObject(from.target_url) ? from.target_url : {};
  return {
    id: v.id,
    expression: text(v.expression),
    enabled: v.enabled !== false,
    own: (name) => {
      const made = wwwRule(name);
      return (
        v.description === made.description &&
        v.expression === made.expression &&
        v.action === made.action &&
        target.expression === made.action_parameters.from_value.target_url.expression &&
        target.value === undefined &&
        from.status_code === 301 &&
        from.preserve_query_string === true
      );
    }
  };
};

/** Whether a rule's expression names `host` itself (not a longer name it begins, such as `www.example.com.au`). */
const names = (expression: string, host: string) => new RegExp(`(?<![a-z0-9-])${host.replace(/\./g, '\\.')}(?![a-z0-9.-])`, 'i').test(expression);

/** The placeholder the app put at `www` for its redirect: an AAAA record to WWW_ADDRESS with its comment, whatever its proxy. */
const placeholder = (r: { type: string; name: string; content: string; comment: string }, www: string) => r.type === 'AAAA' && r.name === www && r.content === WWW_ADDRESS && r.comment === WWW_COMMENT;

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
  async function records(token: string, zone: { id: string; name: string }, query: string, signal?: AbortSignal): Promise<{ id: string; type: string; name: string; content: string; comment: string; proxied: boolean; said: string }[]> {
    try {
      const raw = await listAll(`/zones/${zone.id}/dns_records?${query}`, { auth: token, signal }, `DNS records of ${zone.name}`);
      return raw.filter(isObject).map((r) => ({ id: text(r.id), type: text(r.type).toUpperCase(), name: hostOf(r.name), content: hostOf(r.content), comment: text(r.comment), proxied: r.proxied === true, said: redactSecrets(text(r.content), [token]).slice(0, 200) }));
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
    // The app's own placeholder for a redirect from www (#3328): the bare domain it sends visitors to is said.
    const bare = name.slice('www.'.length);
    if (zone && other && name.startsWith('www.') && placeholder(other, name))
      throw new HostingError(
        'failed',
        `${name} is sent to ${bare} by the redirect SiteOrigin Builder added with ${bare}. To add ${name} as a domain of its own, remove ${bare} from the project first, or delete that redirect rule in Cloudflare’s Rules settings and the AAAA record at ${name}, then add ${name} again.`
      );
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

  /** The zone's Single Redirect rules (its entrypoint for them), or null when it has none yet. */
  async function redirectRules(token: string, zone: { id: string; name: string }, signal?: AbortSignal): Promise<{ id: string; rules: RedirectRule[] } | null> {
    let result: unknown;
    try {
      result = (await retried<unknown>(`/zones/${zone.id}/rulesets/phases/${REDIRECT_PHASE}/entrypoint`, { auth: token, signal })).result;
    } catch (e) {
      // A zone that never had a redirect rule has no entrypoint for them.
      if (e instanceof CloudflareRefused && e.status === 404 && !tokenRefused(e)) return null;
      throw e;
    }
    return rulesetOf(result);
  }

  /** A ruleset as Cloudflare sent it, or a failure when its reply cannot be read. */
  function rulesetOf(result: unknown): { id: string; rules: RedirectRule[] } {
    if (!isObject(result) || typeof result.id !== 'string' || !RULESET_ID_RE.test(result.id) || (result.rules !== undefined && !Array.isArray(result.rules)))
      throw new HostingError('failed', 'Cloudflare’s reply about the zone’s redirect rules could not be read. Try again.');
    return { id: result.id, rules: ((result.rules ?? []) as unknown[]).map(ruleOf).filter((r): r is RedirectRule => !!r) };
  }

  /** The app's placeholders at `www` in `zone`, as its records say now. */
  const placeholdersAt = async (token: string, zone: { id: string; name: string }, www: string, signal?: AbortSignal) => (await recordsAt(token, zone, www, signal)).filter((r) => placeholder(r, www));

  /**
   * Whether removing `name` would take a redirect from its www that the app made (#3328): only for the bare domain of
   * `zone`. Its rule or its placeholder is enough. A token that may not read the rules is taken at its placeholder alone,
   * as the app adds that only once its rule is in place: it made none without one, unless www was there already.
   */
  async function wwwMade(token: string, zone: { id: string; name: string }, name: string, signal?: AbortSignal): Promise<HostingDnsMade> {
    let record: boolean | null;
    try {
      record = (await placeholdersAt(token, zone, `www.${name}`, signal)).length > 0;
    } catch (e) {
      if (e instanceof HostingError && e.code === 'cancelled') throw e;
      record = null;
    }
    if (record) return 'made';
    try {
      const set = await redirectRules(token, zone, signal);
      return set?.rules.some((r) => r.own(name)) ? 'made' : record === null ? 'unknown' : 'kept';
    } catch (e) {
      if (e instanceof Stopped || signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
      return deniedHere(e) && record === false ? 'kept' : 'unknown';
    }
  }

  async function domainDns(token: string, target: EnvTarget, name: string, signal?: AbortSignal): Promise<HostingDomainDns> {
    const path = pathOf(target, name);
    let at: Awaited<ReturnType<typeof ownDns>>;
    try {
      at = await ownDns(token, target.accountId, path, name, signal);
    } catch (e) {
      if (e instanceof HostingError && e.code === 'cancelled') throw e;
      return { record: 'unknown', www: 'unknown' };
    }
    if (!at) return { record: 'kept', www: 'kept' };
    let record: HostingDnsMade;
    try {
      record = (await madeIn(token, at.zone, at.pagesHost, name, signal)).length ? 'made' : 'kept';
    } catch (e) {
      if (e instanceof HostingError && e.code === 'cancelled') throw e;
      record = 'unknown';
    }
    return { record, www: at.zone.name === name ? await wwwMade(token, at.zone, name, signal) : 'kept' };
  }

  /**
   * Delete one thing the app made for `name` by its ID, as removing the domain does (#3326). Each try looks at it again
   * first (`mine`: whether it is still there as the app made it; changed since, it is the author's own, and stays), then
   * asks the project last, and once, whether it has `name` again: added again meanwhile (from another computer, or the
   * project opened again), it is in use. The last look deletes nothing, and says what became of the try before it.
   * `gone`: deleted, or not there; `denied`: the token may not delete it; `again`: the project has `name` again;
   * `unsure`: Cloudflare did not say.
   */
  async function deleteOwn(token: string, path: string, name: string, id: string, mine: () => Promise<boolean>, remove: () => Promise<unknown>, signal?: AbortSignal): Promise<'gone' | 'denied' | 'again' | 'unsure'> {
    let again = false;
    for (let attempt = 1; ; attempt++) {
      let pause = GONE_PAUSE_MS * attempt;
      try {
        if (!(await mine())) return 'gone';
        if (attempt > DELETE_TRIES || !RECORD_ID_RE.test(id)) break;
        again = await listed(call, token, path, name, signal);
        if (!again) {
          try {
            await remove();
            return 'gone';
          } catch (e) {
            if (deniedHere(e)) return 'denied';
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
    return again ? 'again' : 'unsure';
  }

  /**
   * Delete the redirect from `www.<name>` and its placeholder that the app made (#3328), once `name` is off the project:
   * the rule first, then the record, each matched exactly and deleted by its ID, and every other rule and record left.
   * What could not be deleted, or looked for, is said; nothing said when all is done.
   */
  async function removeWww(token: string, path: string, zone: { id: string; name: string }, name: string, signal?: AbortSignal): Promise<string> {
    const www = `www.${name}`;
    const said: string[] = [];
    const again = `The project lists ${name} again, so the redirect from ${www} that SiteOrigin Builder added with it was kept in ${zone.name}.`;
    let set: Awaited<ReturnType<typeof redirectRules>> = null;
    let unread: unknown = null;
    try {
      set = await redirectRules(token, zone, signal);
    } catch (e) {
      if (e instanceof Stopped || signal?.aborted) unread = new HostingError('cancelled', 'Canceled.');
      else unread = e;
    }
    for (const rule of set?.rules.filter((r) => r.own(name)) ?? []) {
      const ruleset = set!.id;
      const done = await deleteOwn(
        token,
        path,
        name,
        rule.id,
        async () => !!(await redirectRules(token, zone, signal))?.rules.some((r) => r.id === rule.id && r.own(name)),
        () => call<unknown>(`/zones/${zone.id}/rulesets/${ruleset}/rules/${rule.id}`, { auth: token, method: 'DELETE', signal }),
        signal
      );
      if (done === 'again') return again;
      if (done === 'denied') said.push(`The redirect from ${www} that SiteOrigin Builder added with ${name} is still in the redirect rules of ${zone.name}, as the API token does not have the ${REDIRECT_EDIT_PERMISSION} permission for ${zone.name}. Delete it in Cloudflare’s Rules settings.`);
      if (done === 'unsure') said.push(`The redirect from ${www} that SiteOrigin Builder added with ${name} may still be in the redirect rules of ${zone.name}: Cloudflare did not say whether it was deleted. If it is there, delete it in Cloudflare’s Rules settings.`);
    }
    let records: Awaited<ReturnType<typeof placeholdersAt>> = [];
    try {
      records = await placeholdersAt(token, zone, www, signal);
    } catch {
      // Only a placeholder the app knows it made, and could not look for, is worth saying.
      if (set?.rules.some((r) => r.own(name))) said.push(`SiteOrigin Builder could not check the DNS records of ${www}. Look in Cloudflare’s DNS settings for an AAAA record for it with the comment “${WWW_COMMENT}”, and delete that one.`);
    }
    for (const r of records) {
      const done = await deleteOwn(
        token,
        path,
        name,
        r.id,
        async () => (await placeholdersAt(token, zone, www, signal)).some((x) => x.id === r.id),
        () => call<unknown>(`/zones/${zone.id}/dns_records/${r.id}`, { auth: token, method: 'DELETE', signal }),
        signal
      );
      if (done === 'again') return again;
      if (done === 'denied') said.push(`The AAAA record SiteOrigin Builder added at ${www} for its redirect is still in the Cloudflare DNS of ${zone.name}, as the API token does not have the ${DNS_EDIT_PERMISSION} permission for ${zone.name}. Delete it in Cloudflare’s DNS settings.`);
      if (done === 'unsure') said.push(`The AAAA record SiteOrigin Builder added at ${www} for its redirect may still be in the Cloudflare DNS of ${zone.name}: Cloudflare did not say whether it was deleted. If it is there, delete it in Cloudflare’s DNS settings.`);
    }
    // Rules that could not be read matter only where the app made the redirect: its placeholder says so.
    if (unread && records.length) {
      const needs = deniedHere(unread) ? `: checking them takes the ${REDIRECT_EDIT_PERMISSION} permission for ${zone.name}` : '';
      said.push(`SiteOrigin Builder could not check the redirect rules of ${zone.name}${needs}. If one there sends ${www} to ${name}, delete it in Cloudflare’s Rules settings.`);
    }
    return said.join(' ');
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
      const www = name.startsWith('www.') ? '' : ` If it sent www.${name} to it, delete that redirect in Cloudflare’s Rules settings too, and the AAAA record at www.${name} with the comment “${WWW_COMMENT}”.`;
      return { left: `${name} was removed from the project, but SiteOrigin Builder could not check its DNS records in Cloudflare.${needs} If ${name} is not added to the project again, look in Cloudflare’s DNS settings for a CNAME record for it that points at this project’s pages.dev address and has the comment “${MADE_COMMENT}”, and delete that one, or visitors get an error.${www}` };
    }
    if (!at) return;
    const { zone, pagesHost } = at;
    const said: string[] = [];
    if (made.length) {
      const record = `the CNAME record SiteOrigin Builder added for it, pointing at ${pagesHost},`;
      const remedy = `If ${name} is no longer on the project, delete it in Cloudflare’s DNS settings, or visitors get an error.`;
      // Cloudflare has one CNAME at a name: the one matched here is the only one ever deleted, by its ID.
      const { id } = made[0];
      const done = await deleteOwn(
        token,
        path,
        name,
        id,
        async () => (await madeIn(token, zone, pagesHost, name, signal)).some((r) => r.id === id),
        () => call<unknown>(`/zones/${zone.id}/dns_records/${id}`, { auth: token, method: 'DELETE', signal }),
        signal
      );
      // Added again meanwhile: its www stays with it too.
      if (done === 'again') return { left: `The project lists ${name} again, so ${record} was kept in the Cloudflare DNS of ${zone.name}. ${remedy}` };
      if (done === 'denied') said.push(`${name} was removed from the project, but ${record} is still in the Cloudflare DNS of ${zone.name}, as the API token does not have the ${DNS_EDIT_PERMISSION} permission for ${zone.name}. Delete it in Cloudflare’s DNS settings: until then, visitors to ${name} get an error.`);
      if (done === 'unsure') said.push(`${name} was removed from the project, but ${record} may still be in the Cloudflare DNS of ${zone.name}: Cloudflare did not say whether it was deleted. ${remedy}`);
    }
    // The bare domain of its zone: the redirect from its www goes with it (#3328).
    if (zone.name === name) {
      const www = await removeWww(token, path, zone, name, signal);
      if (www) said.push(www);
    }
    if (said.length) return { left: said.join(' ') };
  }

  /**
   * Send `www.<name>` to `name` (#3328): only for the bare domain of an active zone on the account whose www is kept in
   * that zone. The rule is added first, so a token without the permission, or a zone with all the rules its plan
   * allows, makes nothing; then the placeholder at www, when nothing is there. A record already at www stays as it is,
   * and only a proxied CNAME to `name` itself is taken as it stands (Cloudflare answers for it, and it goes there
   * already); anything else there, or a rule of the author's naming www, skips the redirect. An add that finds the
   * app's own rule and record in place makes nothing new.
   */
  async function redirectWww(token: string, target: EnvTarget, name: string, signal?: AbortSignal): Promise<HostingWwwRedirect | null> {
    pathOf(target, name);
    const www = `www.${name}`;
    if (name.startsWith('www.') || hostingDomainName(www) !== www) return null;
    const not = `${www} is not sent to ${name}`;
    const skipped = (reason: string): HostingWwwRedirect => ({ status: 'skipped', reason: `${not}: ${reason}` });
    const cancelled = (e: unknown) => e instanceof Stopped || signal?.aborted || (e instanceof HostingError && e.code === 'cancelled');
    /** Anything else that stopped it: what Cloudflare said, if anything, and that adding the domain again tries once more. */
    const failed = (e: unknown, doing: string) => {
      if (cancelled(e)) throw new HostingError('cancelled', 'Canceled.');
      const why =
        e instanceof CloudflareUnreachable
          ? e.timedOut
            ? ' Cloudflare took too long to answer.'
            : ' Cloudflare could not be reached.'
          : e instanceof CloudflareRefused
            ? e.said && !tokenRefused(e)
              ? ` Cloudflare said: ${e.said}`
              : ` Cloudflare answered ${e.status}.`
            : e instanceof HostingError
              ? ` ${e.message}`
              : '';
      return skipped(`SiteOrigin Builder could not ${doing}.${why} Add ${name} again to try once more.`);
    };
    const permission = (zone: string) => skipped(`the Cloudflare API token does not have the ${REDIRECT_EDIT_PERMISSION} permission for ${zone}. Edit the token in Cloudflare to give it that permission, then add ${name} again.`);

    let where: Place;
    let zoneOfWww: Place['zone'];
    try {
      where = await place(token, target.accountId, name, true, signal);
      if (!where.zone) return where.apex ? skipped(`Cloudflare sends it there only once the DNS of ${name} is on this Cloudflare account. Add ${name} again once it is.`) : null;
      if (where.zone.name !== name) return null;
      zoneOfWww = (await zoneOf(token, target.accountId, www, true, signal)).zone;
    } catch (e) {
      return failed(e, `read the zone of ${name}`);
    }
    const zone = where.zone;
    // A www handed to other name servers, or kept in a zone of its own, is not this zone's to send.
    if (zoneOfWww?.id !== zone.id) return skipped(`its DNS is not kept in the Cloudflare zone of ${name}.`);

    let there: Awaited<ReturnType<typeof recordsAt>>;
    try {
      there = await recordsAt(token, zone, www, signal);
    } catch (e) {
      if (cancelled(e)) throw new HostingError('cancelled', 'Canceled.');
      return skipped(e instanceof HostingError && e.code === 'auth-rejected' ? `the Cloudflare API token does not have the ${DNS_EDIT_PERMISSION} permission for ${zone.name}. Edit the token in Cloudflare to give it that permission, then add ${name} again.` : `SiteOrigin Builder could not read the DNS records of ${www}. Add ${name} again to try once more.`);
    }
    const other = there.find((r) => !placeholder(r, www) && !(r.type === 'CNAME' && r.content === name && r.proxied));
    if (other)
      return skipped(
        `it already has ${withArticle(other.type)} record in the Cloudflare DNS of ${zone.name}${other.said ? `, pointing at ${other.said}` : ''}${other.proxied ? '' : ', not proxied'}, which SiteOrigin Builder leaves as it is. To send ${www} to ${name}, delete that record in Cloudflare’s DNS settings, then add ${name} again.`
      );

    let set: Awaited<ReturnType<typeof redirectRules>>;
    try {
      set = await redirectRules(token, zone, signal);
    } catch (e) {
      if (deniedHere(e)) return permission(zone.name);
      return failed(e, `read the redirect rules of ${zone.name}`);
    }
    const mine = set?.rules.find((r) => r.own(name));
    if (mine && !mine.enabled) return skipped(`the redirect SiteOrigin Builder added for it in ${zone.name} is turned off in Cloudflare’s Rules settings. Turn it on there, or delete it and add ${name} again.`);
    if (!mine && set?.rules.some((r) => r.enabled && names(r.expression, www))) return skipped(`a redirect rule of ${zone.name} already names ${www}, which SiteOrigin Builder leaves as it is.`);

    // The rule this call added, by its ID: taken off again when its placeholder cannot be made.
    let added: { ruleset: string; id: string } | null = null;
    if (!mine) {
      const rule = wwwRule(name);
      const found = () =>
        redirectRules(token, zone, signal).then(
          (now) => {
            const r = now?.rules.find((x) => x.own(name));
            return r && now ? { ruleset: now.id, id: r.id } : null;
          },
          () => undefined
        );
      /** The app's rule in the ruleset Cloudflare answered with, or null when its reply does not have it. */
      const ownIn = (result: unknown) => {
        const now = rulesetOf(result);
        const r = now.rules.find((x) => x.own(name));
        return r ? { ruleset: now.id, id: r.id } : null;
      };
      const append = async (ruleset: string) => ownIn((await call<unknown>(`/zones/${zone.id}/rulesets/${ruleset}/rules`, { auth: token, method: 'POST', json: rule, signal })).result);
      try {
        // Added once: appended to the zone's rules, after the author's, or as the first of an entrypoint made for them.
        // The entrypoint is made, never put in place whole: that would replace any rule the author made meanwhile.
        added = set
          ? await append(set.id)
          : ownIn((await call<unknown>(`/zones/${zone.id}/rulesets`, { auth: token, method: 'POST', json: { name: 'default', kind: 'zone', phase: REDIRECT_PHASE, rules: [rule] }, signal })).result);
        if (!added) added = (await found()) ?? null;
        if (!added) return skipped(`Cloudflare’s reply about the redirect rule could not be read. Add ${name} again to try once more.`);
      } catch (e) {
        if (cancelled(e)) throw new HostingError('cancelled', 'Canceled.');
        // However it failed, the rule may be there: added before the reply was lost, or by another add of the same domain.
        let now = await found();
        let refusal = e;
        // An entrypoint made meanwhile (by the author, or another add) refuses another: the rule goes on the end of it, once.
        if (now === null && !set && e instanceof CloudflareRefused && !deniedHere(e) && !tokenRefused(e) && e.status >= 400 && e.status < 500 && e.status !== 429) {
          const made = await redirectRules(token, zone, signal).catch(() => null);
          if (made)
            try {
              now = (await append(made.id)) ?? (await found());
            } catch (again) {
              if (cancelled(again)) throw new HostingError('cancelled', 'Canceled.');
              refusal = again;
              now = await found();
            }
        }
        if (now) added = now;
        else {
          if (deniedHere(refusal)) return permission(zone.name);
          if (refusal instanceof CloudflareRefused && !tokenRefused(refusal) && refusal.status >= 400 && refusal.status < 500 && ![404, 429].includes(refusal.status)) {
            const said = refusal.said ? ` Cloudflare said: ${refusal.said}` : '';
            return skipped(`Cloudflare would not add the redirect rule to ${zone.name}.${said} If the zone has all the redirect rules its plan allows (10 on the Free plan), delete one in Cloudflare’s Rules settings, then add ${name} again.`);
          }
          return failed(refusal, `add the redirect rule to ${zone.name}`);
        }
      }
    }

    if (!there.length) {
      try {
        // Made once: one that got no answer is looked for before anything is said.
        await call<unknown>(`/zones/${zone.id}/dns_records`, { auth: token, method: 'POST', json: { type: 'AAAA', name: www, content: WWW_ADDRESS, proxied: true, ttl: 1, comment: WWW_COMMENT }, signal });
      } catch (e) {
        if (cancelled(e)) throw new HostingError('cancelled', 'Canceled.');
        const made: boolean | null = await placeholdersAt(token, zone, www, signal).then(
          (rs) => rs.length > 0,
          () => null
        );
        if (made !== true) {
          // Without its record the rule this call added never runs: it comes off again when the record surely is not there.
          const kept =
            added && made === false
              ? await call<unknown>(`/zones/${zone.id}/rulesets/${added.ruleset}/rules/${added.id}`, { auth: token, method: 'DELETE', signal }).then(
                  () => false,
                  () => true
                )
              : !!added;
          const left = kept ? ` The redirect rule SiteOrigin Builder added for it stays in ${zone.name} until ${name} is removed from the project.` : '';
          if (deniedHere(e)) return skipped(`the Cloudflare API token does not have the ${DNS_EDIT_PERMISSION} permission for ${zone.name}, which the record at ${www} takes. Edit the token in Cloudflare to give it that permission, then add ${name} again.${left}`);
          const said = e instanceof CloudflareRefused && e.said ? ` Cloudflare said: ${e.said}` : '';
          return skipped(`SiteOrigin Builder could not add the record at ${www} that the redirect needs.${said} Add ${name} again to try once more.${left}`);
        }
      }
    }
    return { status: 'made' };
  }

  return { addDomain, listDomains, getDomain, removeDomain, domainDns, redirectWww };
}
