/**
 * The author's own domains on a Cloudflare Pages project (#2646), through the domain methods of the hosting contract
 * (provider.ts, #2644).
 *
 * A domain is attached to the project, and then reported as Cloudflare has it. Where its DNS is kept decides what the
 * author still does:
 *
 * - its zone is active on Cloudflare, on any account the project's token reaches, or failing that any account another
 *   connected Cloudflare token reaches (#3352; a token with Zone › Zone › Read sees it there): the app adds the proxied
 *   CNAME to the project's `*.pages.dev` address itself, with the first of those tokens that may change the zone's DNS
 *   (Zone › DNS › Edit), and nothing is left to the author. Cloudflare serves the project from a zone on another
 *   account as it does from its own, a bare domain included. When none of them may, the author adds the CNAME in that
 *   zone, and is told which account keeps it. Records already at the name that route elsewhere are replaced only once
 *   the author agrees (#3327): every one of them, in one change Cloudflare makes whole or not at all, and what they were
 *   is said so they can be put back.
 * - a subdomain on any other DNS (or under a zone that hands it to other name servers): the author adds the CNAME, which
 *   is reported until Cloudflare has seen it.
 * - an apex on any other DNS: Cloudflare Pages serves one only from a zone on Cloudflare, so it is reported as needing
 *   its DNS moved there (`needsManagedDns`). Attaching it again once the zone is there adds its record.
 *
 * Whether a name is an apex is the zones' to say, and public DNS's when none has it. Removing a domain detaches it, then
 * deletes the CNAME the app made for it (#3326) in the zone found as adding it finds one: only one at the name, to the
 * project's own address, with the app's comment. Any other record stays: it may be older than the app, or kept by
 * someone else. The records adding it replaced go back in its place when the author asks, in the same one change, while
 * the name has no other.
 *
 * The bare domain of a zone on Cloudflare can also have its www sent to it (#3328), when the author asks: a Single
 * Redirect rule added to the zone's redirect rules (Zone › Single Redirect › Edit), from any path at www, over HTTP or
 * HTTPS, to the same path and query at the bare domain, and a proxied placeholder record at www when there is none, as a
 * rule runs only for a name Cloudflare answers for. A record already at www, or a rule of the author's for it, is left
 * as it is, and the redirect is skipped with the reason. Removing the bare domain deletes the rule and the placeholder
 * the app made, matched as its CNAME is, and leaves every other rule in the zone.
 */
import { Resolver } from 'node:dns/promises';
import {
  dnsRecordsInWords,
  HOSTING_REPLACED_RECORDS_MAX,
  hostingDomainName,
  namesInWords,
  type HostingDnsMade,
  type HostingDnsRecord,
  type HostingDomain,
  type HostingDomainDns,
  type HostingReplacedDns,
  type HostingReplacedDnsRecord,
  type HostingWwwRedirect
} from '@shared/hosting';
import { withArticle } from '@shared/collections';
import { redactSecrets } from '../sources/redact';
import { replacedRecordOk } from './binding';
import {
  HostingDnsConflict,
  HostingError,
  HostingPermissionRequired,
  signInGrant,
  type DnsRecordInWay,
  type EnvTarget,
  type HostingDnsAdded,
  type HostingDnsTokens
} from './provider';
import { dnsManagerOf } from './dns-manager';
import {
  busy,
  CloudflareRefused,
  CloudflareUnreachable,
  deniedHere,
  lackingWhy,
  permissionError,
  permissionNeed,
  permissionWords,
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
/** Cloudflare's code for a request it could not route (an ID that is no object's), as against a ruleset that is not there. */
const NO_ROUTE_CODE = 7003;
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
  action_parameters: {
    from_value: {
      status_code: 301,
      target_url: { expression: `concat("https://${name}", http.request.uri.path)` },
      preserve_query_string: true
    }
  },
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

/**
 * An active zone on Cloudflare that keeps a domain's DNS (#3352): on any account a connected token reaches, with the
 * name of that account, and the token that found it, which reads its DNS. Never handed on whole: it holds the token.
 */
interface Zone {
  id: string;
  name: string;
  account: string;
  token: string;
}

/** Where a domain's DNS is kept: an active zone on Cloudflare (null when none is), and whether it is an apex. */
interface Place {
  zone: Zone | null;
  apex: boolean;
  /** While reporting a domain in a zone on Cloudflare: whether its CNAME to the project is there (false: not yet). */
  routed?: boolean;
  /**
   * The zone public DNS says Cloudflare serves the name from, when no zone was found and the sign-in does not allow DNS
   * Write (#4006): Cloudflare lists such a sign-in no zones, so the zone may be on its account, seen once it is allowed.
   */
  unseen?: string;
}

/** The tokens a call may find a domain's DNS with: the project's own, then the other connections' (#3352), asked for once. */
interface Tokens {
  own: string;
  others: (signal?: AbortSignal) => Promise<string[]>;
  /** The zones of a name each token reaches, read once a call: a list of sibling domains asks once for their zone. */
  zones: Map<string, Promise<{ zone: Zone; active: boolean }[]>>;
}

/** `p`, or a cancellation as soon as `signal` is aborted: never left waiting on something slow it no longer needs. */
const abortable = <T>(p: Promise<T>, signal?: AbortSignal) =>
  !signal
    ? p
    : new Promise<T>((resolve, reject) => {
        const stop = () => reject(new HostingError('cancelled', 'Canceled.'));
        if (signal.aborted) return stop();
        signal.addEventListener('abort', stop, { once: true });
        p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
      });

const tokensOf = (own: string, dns?: HostingDnsTokens): Tokens => {
  let others: Promise<string[]> | null = null;
  return {
    own,
    others: (signal) =>
      abortable(
        (others ??= (dns ? dns() : Promise.resolve([])).then(
          (list) => [...new Set(list)].filter((t) => typeof t === 'string' && t && t !== own),
          () => []
        )),
        signal
      ),
    zones: new Map()
  };
};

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
const keptSaid = (rs: readonly HostingReplacedDnsRecord[]) =>
  dnsRecordsInWords(rs.map((r) => ({ type: r.type, value: r.content, proxied: r.proxied })));

/** Whether two sets of records are the same records, each holding the same as before. */
const sameRecords = (a: readonly DnsRecordInWay[], b: readonly DnsRecordInWay[]) => {
  const key = (r: DnsRecordInWay) => JSON.stringify([r.id, r.type, r.content, r.proxied, r.ttl]);
  const ka = a.map(key).sort();
  const kb = b.map(key).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]);
};

const text = (v: unknown) => (typeof v === 'string' ? v : '');
/** `s` with its first letter in capitals, to begin a sentence. */
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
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
const names = (expression: string, host: string) =>
  new RegExp(`(?<![a-z0-9-])${host.replace(/\./g, '\\.')}(?![a-z0-9.-])`, 'i').test(expression);

/** The placeholder the app put at `www` for its redirect: an AAAA record to WWW_ADDRESS with its comment, whatever its proxy. */
const placeholder = (r: { type: string; name: string; content: string; comment: string }, www: string) =>
  r.type === 'AAAA' && r.name === www && r.content === WWW_ADDRESS && r.comment === WWW_COMMENT;

const domainOf = (v: unknown): PagesDomain | null => {
  if (!isObject(v) || typeof v.name !== 'string' || typeof v.status !== 'string') return null;
  const ver = isObject(v.verification_data) ? v.verification_data : {};
  const val = isObject(v.validation_data) ? v.validation_data : {};
  return {
    name: hostOf(v.name),
    status: v.status,
    verification: { status: text(ver.status), error: text(ver.error_message) },
    validation: {
      status: text(val.status),
      method: text(val.method),
      txtName: hostOf(val.txt_name),
      txtValue: text(val.txt_value),
      error: text(val.error_message)
    }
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
export function cloudflareDomains(
  api: CloudflareClient,
  projectPath: (accountId: string, name: string) => string,
  opts: Pick<CloudflareOptions, 'dnsApex' | 'dnsManager'> = {}
) {
  const { call, retried, listAll, sleep } = api;
  const dnsApex = opts.dnsApex ?? publicDnsApex;
  const dnsManager = opts.dnsManager ?? ((name: string) => dnsManagerOf([name]));

  const zoneRead = (doing: string) =>
    permissionError(
      'pages-dns',
      `The Cloudflare API token does not have permission to ${doing}. Edit the token in Cloudflare to give it the ${ZONE_READ_PERMISSION} permission for the domain’s zone, then try again.`
    );
  /** That the DNS records of `zone` may not be read or changed: for a sign-in, that it does not allow DNS Write (#2637). */
  const dnsEdit = (zone: string, after = '') => {
    const e = permissionError(
      'pages-dns',
      `The Cloudflare API token does not have permission to change the DNS records of ${zone}. Edit the token in Cloudflare to give it the ${DNS_EDIT_PERMISSION} permission for ${zone}, then add the domain again.`
    );
    return e instanceof HostingPermissionRequired
      ? new HostingPermissionRequired(e.need, e.message + after)
      : new HostingError(e.code, e.message + after);
  };
  const projectGone =
    'Cloudflare has no such Pages project in this account. It may have been deleted: choose or create another, then try again.';

  /** The project's API path, for a Pages target and a domain name as hostingDomainName gives it. */
  const pathOf = (target: EnvTarget, name?: string) => {
    if (target.kind !== 'pages')
      throw new HostingError('unsupported-target', 'These custom domains are attached to Cloudflare Pages projects.');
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
      if (deniedHere(e)) throw dnsEdit(zone.name);
      throw hostingErrorOf(e, `read the DNS records of ${zone.name}`, `Cloudflare could not find the zone ${zone.name}. Try again.`);
    }
  }

  /** Whether `r` sends its name to the project: to its address, or to one of its branches' (`staging.<project>.pages.dev`). */
  const routes = (r: { type: string; content: string }, pagesHost: string) =>
    r.type === 'CNAME' &&
    (r.content === pagesHost || (r.content.endsWith(`.${pagesHost}`) && !r.content.slice(0, -pagesHost.length - 1).includes('.')));

  /** The address and name records of `zone` at exactly `name`. */
  const recordsAt = async (token: string, zone: { id: string; name: string }, name: string, signal?: AbortSignal) =>
    (await records(token, zone, `name=${encodeURIComponent(name)}`, signal)).filter(
      (r) => r.name === name && ['A', 'AAAA', 'CNAME'].includes(r.type)
    );

  /** Cloudflare's zones named `name` that `token` reaches, on any of its accounts, the active full ones first. */
  function zonesNamed(t: Tokens, token: string, name: string, signal?: AbortSignal): Promise<{ zone: Zone; active: boolean }[]> {
    const key = `${token}\n${name}`;
    let found = t.zones.get(key);
    if (!found) {
      t.zones.set(key, (found = readZones(token, name, signal)));
      // Only an answer is kept: a read that failed is made again when it is next needed.
      const failed = found;
      failed.catch(() => t.zones.get(key) === failed && t.zones.delete(key));
    }
    return found;
  }

  async function readZones(token: string, name: string, signal?: AbortSignal): Promise<{ zone: Zone; active: boolean }[]> {
    const list = await listAll(`/zones?name=${encodeURIComponent(name)}`, { auth: token, signal }, 'Cloudflare zones');
    const out: { zone: Zone; active: boolean }[] = [];
    for (const z of list) {
      if (!isObject(z) || typeof z.id !== 'string' || !ZONE_ID_RE.test(z.id) || hostOf(z.name) !== name) continue;
      const account = isObject(z.account) ? z.account : {};
      const said =
        text(account.name)
          .replace(/[\u0000-\u001f\u007f]+/g, ' ')
          .trim()
          .slice(0, 200) || text(account.id).slice(0, 64);
      out.push({
        zone: { id: z.id, name, account: redactSecrets(said, [token]), token },
        active: z.status === 'active' && (z.type === undefined || z.type === 'full')
      });
    }
    // Cloudflare has one zone of a name active at a time: one pending in another account never keeps its DNS.
    return out.sort((a, b) => Number(b.active) - Number(a.active));
  }

  /**
   * Where `name`'s DNS is kept, as the zones `token` reaches say, on any of its accounts (#3352). Its zone is the
   * nearest one named it or a parent of it, and counts only when it is active and a full setup (its name servers are
   * Cloudflare's, not a partial zone's whose DNS is kept elsewhere), and does not hand the name to other name servers: a
   * name handed on at itself is that zone's apex. When `strict`, a refusal to read zones or records is said; otherwise
   * (while reporting) the name is taken as kept elsewhere. `apex` is null when no zone has the name to say.
   */
  async function zoneOf(
    t: Tokens,
    token: string,
    name: string,
    strict: boolean,
    signal?: AbortSignal
  ): Promise<{ zone: Zone | null; apex: boolean | null }> {
    const labels = name.split('.');
    let found: { zone: Zone; active: boolean } | null = null;
    // The nearest zone that says whether the name is an apex, active or not: a zone not active yet (a child zone being
    // set up, or one pending in another account) keeps no DNS, so the walk goes on to an active parent that does.
    let nearest: { zone: Zone; active: boolean } | null = null;
    try {
      for (let i = 0; i < labels.length - 1 && !found?.active; i++) {
        found = (await zonesNamed(t, token, labels.slice(i).join('.'), signal))[0] ?? null;
        nearest ??= found;
      }
    } catch (e) {
      if (e instanceof Stopped) throw new HostingError('cancelled', 'Canceled.');
      if (strict && deniedHere(e)) throw zoneRead(`read the zone of ${name}`);
      if (strict) throw hostingErrorOf(e, `read the zone of ${name}`, 'Cloudflare could not find the zones of this account. Try again.');
      found = null;
    }
    if (found?.active) {
      const zone = found.zone;
      if (zone.name === name) return { zone, apex: true };
      // A name the zone hands to other name servers (NS records at it or between it and the zone) is kept there.
      try {
        // The delegation nearest the zone is the one that counts: any below it is shadowed, and never served.
        const cut = (await records(token, zone, 'type=NS', signal))
          .filter((r) => r.type === 'NS' && r.name !== zone.name && (name === r.name || name.endsWith(`.${r.name}`)))
          .sort((a, b) => a.name.length - b.name.length)[0];
        // A zone not active yet that the walk passed on the way (the name's own, or one between) still says whether it is an apex.
        return cut
          ? { zone: null, apex: nearest !== found && nearest ? nearest.zone.name === name : cut.name === name }
          : { zone, apex: false };
      } catch (e) {
        if (e instanceof HostingError && e.code === 'cancelled') throw e;
        // A parent whose delegations can't be read is passed over for the zone not active yet the walk found first:
        // the name is taken as kept elsewhere, as it was before the walk went on to the parent.
        if (nearest && nearest !== found) return { zone: null, apex: nearest.zone.name === name };
        if (strict) throw e;
        return { zone: null, apex: false };
      }
    }
    // An inactive zone is the apex's own or a parent's: a name below it is a subdomain.
    return { zone: null, apex: nearest ? nearest.zone.name === name : null };
  }

  /**
   * Where `name`'s DNS is kept (zoneOf): as the project's token finds it, or failing that the first of the other
   * connections' tokens to find it (#3352). When `strict`, what kept it from being found is said once none has found it:
   * the project's token's failure first, then, when `sure`, another's that may pass (no answer, a busy Cloudflare), as
   * the zone may be one it reaches: a removal says it could not check, where an add gives the record to add by hand.
   * Another connection's refusal says nothing: it may not read zones, or be refused outright.
   */
  async function locate(
    t: Tokens,
    name: string,
    strict: boolean,
    signal?: AbortSignal,
    sure = false
  ): Promise<{ zone: Zone | null; apex: boolean | null }> {
    const cancelled = (e: unknown) => e instanceof HostingError && e.code === 'cancelled';
    let failed: unknown = null;
    let unsure: unknown = null;
    let own: { zone: Zone | null; apex: boolean | null } = { zone: null, apex: null };
    try {
      own = await zoneOf(t, t.own, name, strict, signal);
    } catch (e) {
      if (cancelled(e)) throw e;
      failed = e;
    }
    if (own.zone) return own;
    let apex = own.apex;
    for (const token of await t.others(signal)) {
      if (signal?.aborted) break;
      try {
        const at = await zoneOf(t, token, name, strict, signal);
        if (at.zone) return at;
        apex ??= at.apex;
      } catch (e) {
        if (cancelled(e)) throw e;
        if (e instanceof HostingError && e.code !== 'auth-rejected' && e.code !== 'permission-required') unsure ??= e;
      }
    }
    if (signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
    if (failed || (sure && unsure)) throw failed ?? unsure;
    return { zone: null, apex };
  }

  /** Whether `token` reaches `zone` itself, active: another connection's, for a change the token that found it may not make. */
  const reaches = (t: Tokens, token: string, zone: Zone, signal?: AbortSignal) =>
    zonesNamed(t, token, zone.name, signal).then(
      (found) => found.some((z) => z.active && z.zone.id === zone.id),
      () => false
    );

  /**
   * Whether `name`, or a name above it, is an active zone the project's own token reaches and no other connection's does:
   * read from the zones alone, as a sign-in without DNS Write may read no records (a child the zone hands to other name
   * servers among them, which is taken as the zone's).
   */
  async function onlyOwnZone(t: Tokens, name: string, signal?: AbortSignal): Promise<boolean> {
    const labels = name.split('.');
    for (let i = 0; i < labels.length - 1; i++) {
      const found = (await zonesNamed(t, t.own, labels.slice(i).join('.'), signal).catch(() => [])).find((z) => z.active);
      if (found) return !(await othersReach(t, found.zone, signal));
    }
    return false;
  }

  /** Whether `name` is on Cloudflare's name servers in a zone no connection finds, for a sign-in that does not allow DNS Write (unseenZone). */
  async function unseenHere(t: Tokens, name: string, signal?: AbortSignal): Promise<boolean> {
    const at = await locate(t, name, false, signal);
    return !at.zone && !!(await unseenZone(name, signal));
  }

  /** Whether another connection's token reaches `zone`: the one to change it where the project's sign-in may not. */
  async function othersReach(t: Tokens, zone: Zone, signal?: AbortSignal): Promise<boolean> {
    for (const token of await t.others(signal).catch(() => [])) if (token !== t.own && (await reaches(t, token, zone, signal))) return true;
    return false;
  }

  /** Cloudflare's own refusal of a permission, with its codes: only that says another token may do what this one may not. */
  const permissionRefused = (e: unknown) => deniedHere(e) && (e as CloudflareRefused).codes.length > 0;

  /**
   * The tokens that may change `zone` (#3352), tried in turn: the one that found it, then, once Cloudflare refuses it
   * the permission, the project's own and each other connection's that reaches the same zone. A change that got no
   * answer, or a busy Cloudflare, is never tried with another, as it may have been made. A caller that looks again
   * before each try (a removal) moves on with `next` and looks again; `changed` makes one change with them.
   */
  function writersOf(t: Tokens, zone: Zone, signal?: AbortSignal) {
    const tried = new Set([zone.token]);
    let now = zone.token;
    return {
      token: () => now,
      /** The next token to try after `e`: false when `e` was no refusal of the permission, or no other token reaches the zone. */
      async next(e: unknown): Promise<boolean> {
        if (!permissionRefused(e)) return false;
        for (const token of [t.own, ...(await t.others(signal))]) {
          if (tried.has(token)) continue;
          tried.add(token);
          if (await reaches(t, token, zone, signal)) {
            now = token;
            return true;
          }
        }
        return false;
      }
    };
  }

  /** `change` made in `zone` with the first token that may make it (writersOf); every one refusing it throws the last refusal. */
  async function changed<T>(t: Tokens, zone: Zone, change: (token: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const writers = writersOf(t, zone, signal);
    for (;;) {
      try {
        return await change(writers.token());
      } catch (e) {
        if (!(await writers.next(e))) throw e;
      }
    }
  }

  /**
   * The zone public DNS says Cloudflare serves `name` from, for a sign-in that does not allow DNS Write (#4006): such a
   * sign-in is listed no zones, its own account's among them, so a name on Cloudflare's name servers may be in one it
   * would see once DNS Write is allowed. Null for a pasted token, a sign-in that allows it, and whenever DNS can't say.
   */
  async function unseenZone(name: string, signal?: AbortSignal): Promise<string | null> {
    if (!signInGrant() || !permissionNeed('pages-dns')) return null;
    let stop = () => {};
    const found = await Promise.race([
      dnsManager(name).catch(() => null),
      new Promise<null>((resolve) => {
        stop = () => resolve(null);
        if (signal?.aborted) resolve(null);
        signal?.addEventListener('abort', stop, { once: true });
      })
    ]).finally(() => signal?.removeEventListener('abort', stop));
    if (signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
    return found &&
      found.companies.length === 1 &&
      found.companies[0].name === 'Cloudflare' &&
      hostingDomainName(found.zone) === found.zone &&
      (name === found.zone || name.endsWith(`.${found.zone}`))
      ? found.zone
      : null;
  }

  /** Where `name`'s DNS is kept (locate), and whether it is an apex: public DNS's to say when no zone has it. */
  async function place(t: Tokens, name: string, strict: boolean, signal?: AbortSignal): Promise<Place> {
    const at = await locate(t, name, strict, signal);
    // Whatever another connection said of the name (a parent zone handing it on, a zone not active yet): the zone the
    // sign-in would see may be its own.
    if (!at.zone) {
      const unseen = await unseenZone(name, signal);
      if (unseen) return { zone: null, apex: unseen === name, unseen };
    }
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

  /**
   * `d` as the contract reports it, for a domain kept at `where`, whose CNAME points at `target`. A domain waiting for its
   * CNAME in Cloudflare DNS is offered what a sign-in would do about it (#4006): allowing DNS Write where it sees no zone
   * for a name on Cloudflare's name servers, and adding the record once it allows that and the zone is found; not when
   * `added` is false, as adding it was just refused.
   */
  function report(token: string, d: PagesDomain, where: Place, target: string, added = true): HostingDomain {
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
    const need = where.unseen ? permissionNeed('pages-dns') : undefined;
    // A bare domain public DNS puts on Cloudflare may be in a zone the sign-in sees once it allows DNS Write: its CNAME
    // is said, with that offer, in place of moving its DNS (#4006).
    if (!where.zone && where.apex && !need) return { ...base, status: 'waiting-dns', needsManagedDns: true };
    const records: HostingDnsRecord[] = [];
    // A zone on Cloudflare whose CNAME is not there (an add cut off, a token that may not add it, or the record removed
    // since) needs it still, added in that zone: the author is told which account keeps it (#3352).
    if (where.zone && where.routed === false) records.push({ type: 'CNAME', name: d.name, value: target });
    if (!where.zone) {
      if (d.verification.status !== 'active') records.push({ type: 'CNAME', name: d.name, value: target });
      if (
        d.validation.method === 'txt' &&
        d.validation.status !== 'active' &&
        /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(d.validation.txtName) &&
        d.validation.txtValue &&
        !d.validation.txtValue.includes(token)
      )
        records.push({ type: 'TXT', name: d.validation.txtName, value: d.validation.txtValue });
    }
    const status = records.length ? 'waiting-dns' : d.verification.status !== 'active' ? 'verifying' : 'issuing-certificate';
    const cname = records.some((r) => r.type === 'CNAME');
    const dnsAction: HostingDomain['dnsAction'] =
      need && cname
        ? { kind: 'allow', permission: need }
        : where.zone && where.zone.token === token && where.routed === false && added && signInGrant() && !permissionNeed('pages-dns')
          ? { kind: 'add' }
          : undefined;
    return {
      ...base,
      status,
      records,
      ...(where.zone && records.length ? { cloudflareDns: { zone: where.zone.name, account: where.zone.account } } : {}),
      ...(dnsAction ? { dnsAction } : {})
    };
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
  function inWay(token: string, name: string, zone: Zone, others: ZoneRecord[]): HostingDnsConflict | null {
    if (!others.length) return null;
    const one = others.length === 1;
    const said = one
      ? `${withArticle(others[0].type)} record in the Cloudflare DNS of ${zone.name}${others[0].said ? `, pointing at ${others[0].said}` : ''}`
      : `${others.length} records in the Cloudflare DNS of ${zone.name}: ${recordsSaid(others)}`;
    const message = `${name} already has ${said}. Remove ${one ? 'it' : 'them'} in Cloudflare’s DNS settings, then add the domain again.`;
    const records = others.map((r) => inWayOf(token, r));
    if (records.length > HOSTING_REPLACED_RECORDS_MAX || records.some((r) => !r)) throw new HostingError('failed', message);
    return new HostingDnsConflict(message, name, { id: zone.id, name: zone.name }, records as DnsRecordInWay[]);
  }

  async function addDomain(
    token: string,
    target: EnvTarget,
    name: string,
    signal?: AbortSignal,
    replace?: (found: HostingDnsConflict) => boolean | Promise<boolean>,
    dns?: HostingDnsTokens
  ): Promise<HostingDomain & { replaced?: HostingReplacedDns; added?: HostingDnsAdded }> {
    const path = pathOf(target, name);
    const doing = 'add custom domains to Cloudflare Pages projects';
    const t = tokensOf(token, dns);
    const pagesHost = await pagesDev(token, path, signal);
    const where = await place(t, name, true, signal);
    // A sign-in that does not allow DNS Write sees no zones (#4006): a name Cloudflare serves the DNS of may be in a zone
    // on its account, where the app would add its record, so the author is asked to allow it before anything changes.
    if (where.unseen) throw permissionError('pages-dns', '');
    // The zone's records at the name are read before anything changes: records routing elsewhere are replaced only once
    // the author agrees to these very ones, and a token that may not read them says so before the domain is attached.
    const zone = where.zone;
    const at = zone ? await recordsAt(zone.token, zone, name, signal) : [];
    let routed = at.some((r) => routes(r, pagesHost));
    const others = at.filter((r) => !routes(r, pagesHost));
    // The app's own placeholder for a redirect from www (#3328): the bare domain it sends visitors to is said, and it is
    // never offered to be replaced, as that redirect stands on it.
    const bare = name.slice('www.'.length);
    if (zone && name.startsWith('www.') && others.some((r) => placeholder(r, name)))
      throw new HostingError(
        'failed',
        `${name} is sent to ${bare} by the redirect SiteOrigin Builder added with ${bare}. To add ${name} as a domain of its own, remove ${bare} from the project first, or delete that redirect rule in Cloudflare’s Rules settings and the AAAA record at ${name}, then add ${name} again.`
      );
    const conflict = zone ? inWay(zone.token, name, zone, others) : null;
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
        if (
          e instanceof CloudflareRefused &&
          !where.zone &&
          where.apex &&
          e.status >= 400 &&
          e.status < 500 &&
          ![401, 403, 404, 429].includes(e.status) &&
          !tokenRefused(e)
        )
          throw new HostingError(
            'managed-dns-required',
            `Cloudflare Pages serves ${name} only once its DNS is on Cloudflare. Add the domain to Cloudflare, or use a subdomain such as www.${name}.`
          );
        throw hostingErrorOf(e, doing, projectGone);
      }
      try {
        domain = await own(token, path, name, signal);
      } catch (again) {
        throw hostingErrorOf(again, doing, projectGone);
      }
      if (!domain && inUse)
        throw new HostingError(
          'domain-in-use',
          `${name} is already attached to another Cloudflare Pages project, in this account or another. Remove it there first, then add it here again.`
        );
      if (!domain)
        throw new HostingError(
          'failed',
          `Cloudflare did not answer whether it added ${name}. Refresh the project’s domains before adding it again.`
        );
    }
    if (!domain)
      throw new HostingError('failed', `Cloudflare added ${name}, but its reply could not be read. Refresh the project’s domains.`);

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
        rs = await recordsAt(zone.token, zone, name, signal);
        now = inWay(
          zone.token,
          name,
          zone,
          rs.filter((r) => !routes(r, pagesHost))
        );
      } catch (e) {
        if (signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
        const off = await undo();
        throw new HostingError(
          e instanceof HostingError ? e.code : 'failed',
          `${e instanceof Error ? e.message : 'The DNS records could not be read again.'} Nothing in its DNS was changed.${attached && !off ? ` ${name} stays attached to the project: remove it, or add it again.` : ''}`
        );
      }
      if (!now && rs.some((r) => routes(r, pagesHost))) {
        // Sent to the project meanwhile (by hand, in Cloudflare): nothing is left to replace, and the domain it serves stays.
        replacing = [];
        routed = true;
      } else if (!now || !sameRecords(now.records, replacing)) {
        const off = await undo();
        if (now) throw now;
        // What was in the way has gone meanwhile: the domain is added as for a free name, from the start.
        throw new HostingError(
          'failed',
          `The DNS records of ${name} changed while it was being added. Nothing in its DNS was changed${attached && !off ? `, and ${name} stays attached to the project` : ''}. Add the domain again.`
        );
      }
    }

    let reply: unknown = null;
    /** Where this call made the domain's CNAME, when it made one (#3352). */
    let added: HostingDnsAdded | undefined;
    if (zone && (!routed || replacing.length)) {
      const record = { type: 'CNAME', name, content: pagesHost, proxied: true, ttl: 1, comment: MADE_COMMENT };
      const gone = new Set(replacing.map((r) => r.id));
      try {
        // Made once: one that got no answer is looked for before anything is said. Records in the way go in the same
        // change as the CNAME: Cloudflare makes all of it or none, so a refused CNAME leaves them where they were.
        // Records being replaced go with the token that read them, alone: they are deleted by ID, and one edited in place
        // while another token was looked for would go unseen. The CNAME on its own goes with the first token that may
        // add it (#3352): the one that found the zone, the project's, or another connection's.
        reply = replacing.length
          ? (
              await call<unknown>(`/zones/${zone.id}/dns_records/batch`, {
                auth: zone.token,
                method: 'POST',
                json: { deletes: replacing.map((r) => ({ id: r.id })), posts: routed ? [] : [record] },
                signal
              })
            ).result
          : await changed(
              t,
              zone,
              (auth) => call<unknown>(`/zones/${zone.id}/dns_records`, { auth, method: 'POST', json: record, signal }),
              signal
            );
        if (!routed) added = { zone: zone.name, account: zone.account };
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
            ? await recordsAt(zone.token, zone, name, late ? AbortSignal.timeout(LAST_LOOK_MS) : signal).then(
                (rs) => {
                  const still = rs.filter((r) => gone.has(r.id)).length;
                  if ((routed || rs.some((r) => routes(r, pagesHost))) && !still) return true;
                  return still === gone.size && (answered || !gone.size) ? false : null;
                },
                () => null
              )
            : null;
        if (late && !replacing.length) throw new HostingError('cancelled', 'Canceled.');
        // No token that reaches the zone may add the record (#3352): the domain stays attached, and the author is given
        // the record to add in that zone's account. Records in the way are never left half replaced: that is said below.
        // Added again while attached already by a sign-in that allows DNS Write (its record asked for from its row, #4006),
        // the refusal is said: nothing else changed to tell the author of it.
        if (made === false && !replacing.length && permissionRefused(e)) {
          if (!attached && signInGrant() && !permissionNeed('pages-dns'))
            throw dnsEdit(
              zone.name,
              ` ${name} stays attached to the project: add the CNAME record to ${pagesHost} in Cloudflare’s DNS settings, or remove the domain.`
            );
          return report(token, domain, { ...where, routed: false }, pagesHost, false);
        }
        if (made !== true) {
          const detached = !late && attached && made === false && !routed ? await undo() : false;
          const left =
            attached && !detached
              ? replacing.length
                ? ` ${name} stays attached to the project: add it again to finish, or remove it.`
                : ` ${name} stays attached to the project: add the CNAME record to ${pagesHost} in Cloudflare’s DNS settings, or remove the domain.`
              : '';
          // Never left unsaid: the records it was replacing, as they were, if the change was made after all.
          const were = replacing.length
            ? made === false
              ? ' Its DNS records were left as they were.'
              : ` If its DNS records were replaced after all, they were ${keptSaid(replacing)}.`
            : '';
          if (late)
            throw new HostingError(
              'failed',
              `Cloudflare took too long to answer while replacing the DNS records of ${name}.${were}${left}`
            );
          if (deniedHere(e)) throw dnsEdit(zone.name, left + were);
          const err = hostingErrorOf(
            e,
            replacing.length ? `replace the DNS records of ${name}` : `add the DNS record of ${name}`,
            `Cloudflare could not find the zone ${zone.name}. Try again.`
          );
          throw new HostingError(err.code, err.message + left + were);
        }
      }
    }
    if (!zone || !replacing.length) return { ...report(token, domain, where, pagesHost), ...(added ? { added } : {}) };
    // What was replaced, as Cloudflare says it deleted them where it says so: an edit just before the change is kept too.
    // Only one that says all of it: a record missing its proxy setting or TTL is kept as it was read.
    const deleted =
      isObject(reply) && Array.isArray(reply.deletes)
        ? reply.deletes
            .filter(isObject)
            .filter((r) => typeof r.proxied === 'boolean' && typeof r.ttl === 'number')
            .map((r) => inWayOf(zone.token, recordOf(zone.token, r)))
        : [];
    replacing = replacing.map((r) => deleted.find((d) => d?.id === r.id) ?? r);
    return {
      ...report(token, domain, where, pagesHost),
      ...(added ? { added } : {}),
      replaced: { zoneId: zone.id, records: replacing.map(({ type, content, proxied, ttl }) => ({ type, content, proxied, ttl })) }
    };
  }

  /** Where a domain being reported is kept, and whether its CNAME is in place when that is a zone on Cloudflare. */
  async function placed(t: Tokens, name: string, pagesHost: string, signal?: AbortSignal): Promise<Place> {
    const where = await place(t, name, false, signal);
    if (!where.zone) return where;
    try {
      return { ...where, routed: (await recordsAt(where.zone.token, where.zone, name, signal)).some((r) => routes(r, pagesHost)) };
    } catch (e) {
      if (e instanceof HostingError && e.code === 'cancelled') throw e;
      return where;
    }
  }

  async function listDomains(token: string, target: EnvTarget, signal?: AbortSignal, dns?: HostingDnsTokens): Promise<HostingDomain[]> {
    const path = pathOf(target);
    const t = tokensOf(token, dns);
    let raw: unknown[];
    try {
      raw = await listAll(`${path}/domains`, { auth: token, signal }, 'custom domains', DOMAINS_PER_PAGE);
    } catch (e) {
      throw hostingErrorOf(e, 'read the custom domains of Cloudflare Pages projects', projectGone);
    }
    const seen = new Set<string>();
    const domains = raw
      .map(domainOf)
      .filter((d): d is PagesDomain => !!d && !!hostingDomainName(d.name) && !seen.has(d.name) && !!seen.add(d.name));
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
        out[i] = report(
          token,
          d,
          d.status === 'active' ? { zone: null, apex: false } : await placed(t, d.name, pagesHost, signal),
          pagesHost
        );
      }
    };
    await Promise.all(Array.from({ length: Math.min(PLACE_AT_ONCE, domains.length) }, worker));
    return out;
  }

  async function getDomain(
    token: string,
    target: EnvTarget,
    name: string,
    signal?: AbortSignal,
    dns?: HostingDnsTokens
  ): Promise<HostingDomain> {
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
    return report(token, d, await placed(tokensOf(token, dns), name, pagesHost, signal), pagesHost);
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
    (await recordsAt(token, zone, name, signal)).filter((r) => isMade(r, pagesHost));

  /** The zone on Cloudflare that keeps `name`'s DNS, found as adding it finds one (#3352), and the project's address, or null when its DNS is elsewhere. */
  async function ownDns(t: Tokens, path: string, name: string, signal?: AbortSignal) {
    // Sure, as what the app made there may only be found through a connection that did not answer.
    const { zone } = await locate(t, name, true, signal, true);
    return zone ? { zone, pagesHost: await pagesDev(t.own, path, signal) } : null;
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
  async function redirectRules(
    token: string,
    zone: { id: string; name: string },
    signal?: AbortSignal
  ): Promise<{ id: string; rules: RedirectRule[] } | null> {
    let result: unknown;
    try {
      result = (await retried<unknown>(`/zones/${zone.id}/rulesets/phases/${REDIRECT_PHASE}/entrypoint`, { auth: token, signal })).result;
    } catch (e) {
      // A zone that never had a redirect rule has no entrypoint for them; a request Cloudflare could not route says nothing of that.
      if (e instanceof CloudflareRefused && e.status === 404 && !tokenRefused(e) && !e.codes.includes(NO_ROUTE_CODE)) return null;
      throw e;
    }
    return rulesetOf(result);
  }

  /** A ruleset as Cloudflare sent it, or a failure when its reply cannot be read. */
  function rulesetOf(result: unknown): { id: string; rules: RedirectRule[] } {
    if (
      !isObject(result) ||
      typeof result.id !== 'string' ||
      !RULESET_ID_RE.test(result.id) ||
      (result.rules !== undefined && !Array.isArray(result.rules))
    )
      throw new HostingError('failed', 'Cloudflare’s reply about the zone’s redirect rules could not be read. Try again.');
    return { id: result.id, rules: ((result.rules ?? []) as unknown[]).map(ruleOf).filter((r): r is RedirectRule => !!r) };
  }

  /** The app's placeholders at `www` in `zone`, as its records say now. */
  const placeholdersAt = async (token: string, zone: { id: string; name: string }, www: string, signal?: AbortSignal) =>
    (await recordsAt(token, zone, www, signal)).filter((r) => placeholder(r, www));

  /**
   * What is at `www.<name>` that a redirect of the app's may stand on: its placeholders, and whether a proxied CNAME to
   * `name` itself is there (which the app's rule uses as it stands, with no placeholder).
   */
  async function wwwFooting(token: string, zone: { id: string; name: string }, name: string, signal?: AbortSignal) {
    const www = `www.${name}`;
    const at = await recordsAt(token, zone, www, signal);
    return {
      placeholders: at.filter((r) => placeholder(r, www)),
      fronted: at.some((r) => r.type === 'CNAME' && r.content === name && r.proxied)
    };
  }

  /**
   * Whether removing `name` would take a redirect from its www that the app made (#3328): only for the bare domain of
   * `zone`. Its rule or its placeholder is enough. Rules the token may not read leave it unknown wherever the app's rule
   * could stand (its placeholder, or a CNAME it uses), and kept elsewhere: the app made none there.
   */
  async function wwwMade(token: string, zone: { id: string; name: string }, name: string, signal?: AbortSignal): Promise<HostingDnsMade> {
    let footing: Awaited<ReturnType<typeof wwwFooting>> | null;
    try {
      footing = await wwwFooting(token, zone, name, signal);
    } catch (e) {
      if (e instanceof HostingError && e.code === 'cancelled') throw e;
      footing = null;
    }
    if (footing?.placeholders.length) return 'made';
    try {
      const set = await redirectRules(token, zone, signal);
      return set?.rules.some((r) => r.own(name)) ? 'made' : footing ? 'kept' : 'unknown';
    } catch (e) {
      if (e instanceof Stopped || signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
      return deniedHere(e) && footing && !footing.fronted ? 'kept' : 'unknown';
    }
  }

  async function domainDns(
    token: string,
    target: EnvTarget,
    name: string,
    signal?: AbortSignal,
    dns?: HostingDnsTokens
  ): Promise<HostingDomainDns> {
    const path = pathOf(target, name);
    let at: Awaited<ReturnType<typeof ownDns>>;
    try {
      at = await ownDns(tokensOf(token, dns), path, name, signal);
    } catch (e) {
      if (e instanceof HostingError && e.code === 'cancelled') throw e;
      return { record: 'unknown', www: 'unknown' };
    }
    if (!at) return { record: 'kept', www: 'kept' };
    let record: HostingDnsMade;
    try {
      record = (await madeIn(at.zone.token, at.zone, at.pagesHost, name, signal)).length ? 'made' : 'kept';
    } catch (e) {
      if (e instanceof HostingError && e.code === 'cancelled') throw e;
      record = 'unknown';
    }
    return { record, www: at.zone.name === name ? await wwwMade(at.zone.token, at.zone, name, signal) : 'kept' };
  }

  /**
   * Delete one thing the app made for `name` by its ID, as removing the domain does (#3326). Each try looks at it again
   * first (`mine`: whether it is still there as the app made it; changed since, it is the author's own, and stays), then
   * asks the project last, and once, whether it has `name` again: added again meanwhile (from another computer, or the
   * project opened again), it is in use. The last look deletes nothing, and says what became of the try before it.
   * `gone`: deleted, or not there; `denied`: the token may not delete it; `again`: the project has `name` again;
   * `unsure`: Cloudflare did not say. `writers`: the tokens that may delete it (writersOf), the next tried, after the
   * same looks, once one is refused the permission.
   */
  async function deleteOwn(
    token: string,
    path: string,
    name: string,
    id: string,
    mine: () => Promise<boolean>,
    remove: (auth: string) => Promise<unknown>,
    writers: ReturnType<typeof writersOf>,
    signal?: AbortSignal
  ): Promise<'gone' | 'denied' | 'again' | 'unsure'> {
    let again = false;
    for (let attempt = 1; ; attempt++) {
      let pause = GONE_PAUSE_MS * attempt;
      try {
        if (!(await mine())) return 'gone';
        if (attempt > DELETE_TRIES || !RECORD_ID_RE.test(id)) break;
        again = await listed(call, token, path, name, signal);
        if (!again) {
          try {
            await remove(writers.token());
            return 'gone';
          } catch (e) {
            if (!deniedHere(e)) throw e;
            // Another token that may delete it is tried as a try of its own: looked at again first.
            if (!(await writers.next(e))) return 'denied';
            attempt--;
            continue;
          }
        }
      } catch (e) {
        // No answer, busy, or gone already (404): looked at again, as a reply that was lost may have been a yes.
        if (!(busy(e) || e instanceof CloudflareUnreachable || (e instanceof CloudflareRefused && e.status === 404 && !tokenRefused(e))))
          break;
        if (e instanceof CloudflareRefused && e.retryAfterMs !== null) pause = e.retryAfterMs;
        if (pause > MAX_RETRY_AFTER_MS) break;
      }
      if (
        !(await sleep(pause, signal).then(
          () => true,
          () => false
        ))
      )
        break;
    }
    return again ? 'again' : 'unsure';
  }

  /**
   * Delete the redirect from `www.<name>` and its placeholder that the app made (#3328), once `name` is off the project:
   * the rule first, each matched exactly and deleted by its ID, and every other rule and record left. The placeholder
   * goes only once the rule is surely gone: a rule left without it could still run for www through a wildcard record, or
   * a record added there later, where nothing would show it is the app's. What could not be deleted, or looked for, is
   * said; nothing said when all is done.
   */
  async function removeWww(t: Tokens, path: string, zone: Zone, name: string, signal?: AbortSignal): Promise<string> {
    const www = `www.${name}`;
    const rule = `the redirect rule from ${www} that SiteOrigin Builder added with ${name}, described “${WWW_RULE}”,`;
    const record = `the AAAA record SiteOrigin Builder added at ${www} for that redirect, with the comment “${WWW_COMMENT}”,`;
    const said: string[] = [];
    let footing: Awaited<ReturnType<typeof wwwFooting>> | null = null;
    try {
      footing = await wwwFooting(zone.token, zone, name, signal);
    } catch {
      footing = null;
    }
    let set: Awaited<ReturnType<typeof redirectRules>> = null;
    let unread: unknown = null;
    try {
      set = await redirectRules(zone.token, zone, signal);
    } catch (e) {
      unread = e;
    }
    const own = set?.rules.filter((r) => r.own(name)) ?? [];
    // Each kind with the tokens that may change it (#3352): a token may change a zone's DNS and not its rules.
    const ruleWriters = writersOf(t, zone, signal);
    const recordWriters = writersOf(t, zone, signal);
    let deleted = 0;
    const again = () =>
      deleted
        ? `The project lists ${name} again, so ${record} was kept in ${zone.name}, but the redirect from ${www} was deleted already. Add ${name} again to send ${www} to it once more.`
        : `The project lists ${name} again, so the redirect from ${www} that SiteOrigin Builder added with it was kept in ${zone.name}.`;
    for (const r of own) {
      const done = await deleteOwn(
        t.own,
        path,
        name,
        r.id,
        async () => !!(await redirectRules(zone.token, zone, signal))?.rules.some((x) => x.id === r.id && x.own(name)),
        (auth) => call<unknown>(`/zones/${zone.id}/rulesets/${set!.id}/rules/${r.id}`, { auth, method: 'DELETE', signal }),
        ruleWriters,
        signal
      );
      if (done === 'again') return again();
      if (done === 'gone') deleted++;
      if (done === 'denied')
        said.push(
          `${cap(rule)} is still in the redirect rules of ${zone.name}, as ${lackingWhy('www-redirect', REDIRECT_EDIT_PERMISSION, zone.name)}. Delete it in Cloudflare’s Rules settings.`
        );
      if (done === 'unsure')
        said.push(
          `${cap(rule)} may still be in the redirect rules of ${zone.name}: Cloudflare did not say whether it was deleted. If it is there, delete it in Cloudflare’s Rules settings.`
        );
    }
    // Rules that could not be read: said wherever the app's rule could stand, and always when the refusal was not the permission's.
    if (unread && !(deniedHere(unread) && footing && !footing.placeholders.length && !footing.fronted)) {
      const needs = deniedHere(unread)
        ? signInGrant()
          ? `, as ${lackingWhy('www-redirect', REDIRECT_EDIT_PERMISSION, zone.name)}`
          : `: checking them takes the ${REDIRECT_EDIT_PERMISSION} permission for ${zone.name}`
        : '';
      said.push(
        `SiteOrigin Builder could not check the redirect rules of ${zone.name}${needs}. If ${rule} is there, delete it in Cloudflare’s Rules settings.`
      );
    }
    let ruleGone = !unread && deleted === own.length;
    // None of the app's rules left, read again just before its record goes: a rule made since the first read keeps it.
    if (ruleGone && footing?.placeholders.length)
      ruleGone = await redirectRules(zone.token, zone, signal).then(
        (now) => !now?.rules.some((r) => r.own(name)),
        () => false
      );
    if (!footing) {
      if (own.length || unread)
        said.push(
          `SiteOrigin Builder could not check the DNS records of ${www}. Once the redirect from it is gone, delete ${record} in Cloudflare’s DNS settings, if it is there.`
        );
      return said.join(' ');
    }
    for (const p of footing.placeholders) {
      if (!ruleGone) {
        said.push(`${cap(record)} was kept until that rule is gone: delete it in Cloudflare’s DNS settings after the rule.`);
        break;
      }
      const done = await deleteOwn(
        t.own,
        path,
        name,
        p.id,
        async () => (await placeholdersAt(zone.token, zone, www, signal)).some((x) => x.id === p.id),
        (auth) => call<unknown>(`/zones/${zone.id}/dns_records/${p.id}`, { auth, method: 'DELETE', signal }),
        recordWriters,
        signal
      );
      if (done === 'again') return again();
      if (done === 'denied')
        said.push(
          `${cap(record)} is still in the Cloudflare DNS of ${zone.name}, as ${lackingWhy('pages-dns', DNS_EDIT_PERMISSION, zone.name)}. Delete it in Cloudflare’s DNS settings.`
        );
      if (done === 'unsure')
        said.push(
          `${cap(record)} may still be in the Cloudflare DNS of ${zone.name}: Cloudflare did not say whether it was deleted. If it is there, delete it in Cloudflare’s DNS settings.`
        );
    }
    return said.join(' ');
  }

  /** Whether `k` is at the name again: Cloudflare takes no second record of the same type and value, whatever its settings. */
  const isBack = (rs: ZoneRecord[], k: HostingReplacedDnsRecord) =>
    rs.some((r) => r.type === k.type && (k.type === 'CNAME' ? r.content === k.content : r.raw === k.content));
  /** Whether every record of `kept` is at the name again. */
  const putBack = (rs: ZoneRecord[], kept: readonly HostingReplacedDnsRecord[]) => kept.every((k) => isBack(rs, k));

  async function removeDomain(
    token: string,
    target: EnvTarget,
    name: string,
    signal?: AbortSignal,
    restore?: HostingReplacedDns,
    dns?: HostingDnsTokens
  ): Promise<{ left: string; listed?: true } | void> {
    const path = pathOf(target, name);
    const t = tokensOf(token, dns);
    // A sign-in that does not allow DNS changes (#2637) never takes off a domain whose DNS is on a zone only it reaches, as
    // the record made for it would be left sending visitors to an error: the author is asked to allow it first, with
    // nothing changed. Another connection that reaches the zone makes the change instead, as it would for a token.
    // Nor one on Cloudflare's name servers in a zone no connection finds (#4006): the sign-in sees no zones until it allows
    // DNS Write, and the zone may be on its account.
    if (signInGrant() && permissionNeed('pages-dns') && ((await onlyOwnZone(t, name, signal)) || (await unseenHere(t, name, signal))))
      throw permissionError('pages-dns', '');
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
      which?.length
        ? ` ${kept && which.length < kept.length ? 'Some of the' : 'The'} DNS records it replaced were not put back${why}: ${keptSaid(which)}. Add ${which.length === 1 ? 'it' : 'them'} again in Cloudflare’s DNS settings to send visitors there again.`
        : '';
    const maybeBack = kept
      ? ` Cloudflare did not say whether the DNS records it replaced were put back: ${keptSaid(kept)}. If ${kept.length === 1 ? 'it is' : 'they are'} not in Cloudflare’s DNS settings, add ${them} again there.`
      : '';
    let at: Awaited<ReturnType<typeof ownDns>>;
    let made: Awaited<ReturnType<typeof madeIn>> = [];
    try {
      at = await ownDns(t, path, name, signal);
      if (at) made = await madeIn(at.zone.token, at.zone, at.pagesHost, name, signal);
    } catch (e) {
      const needs =
        e instanceof HostingError && (e.code === 'auth-rejected' || e.code === 'permission-required')
          ? signInGrant()
            ? ` ${permissionWords('pages-dns', '')}`
            : ` Checking them takes the ${ZONE_READ_PERMISSION} permission, and Zone › DNS › Read or Edit, for its zone.`
          : '';
      const www = name.startsWith('www.')
        ? ''
        : ` If it sent www.${name} to it, delete that redirect too, described “${WWW_RULE}” in Cloudflare’s Rules settings, and then the AAAA record at www.${name} with the comment “${WWW_COMMENT}”.`;
      return {
        left: `${name} was removed from the project, but SiteOrigin Builder could not check its DNS records in Cloudflare.${needs} If ${name} is not added to the project again, look in Cloudflare’s DNS settings for a CNAME record for it that points at this project’s pages.dev address and has the comment “${MADE_COMMENT}”, and delete that one, or visitors get an error.${notBack('')}${www}`
      };
    }
    /** The domain's own record, and the records adding it replaced (#3327): what is left to say of them, if anything. */
    const ownRecord = async (
      at: NonNullable<Awaited<ReturnType<typeof ownDns>>> | null
    ): Promise<{ left: string; listed?: true } | void> => {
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
      // The tokens that may change the zone (#3352): another is tried, as a try of its own, once one is refused.
      const writers = writersOf(t, zone, signal);
      let again = false;
      let taken: HostingReplacedDnsRecord[] | null = null;
      let refused = false;
      let mine = id !== null;
      for (let attempt = 1; ; attempt++) {
        let pause = GONE_PAUSE_MS * attempt;
        try {
          const rs = await recordsAt(zone.token, zone, name, signal);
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
              const auth = writers.token();
              if (restoring)
                await call<unknown>(`/zones/${zone.id}/dns_records/batch`, {
                  auth,
                  method: 'POST',
                  json: {
                    deletes: mine ? [{ id }] : [],
                    posts: restoring.map((r) => ({ type: r.type, name, content: r.content, proxied: r.proxied, ttl: r.ttl }))
                  },
                  signal
                });
              else await call<unknown>(`/zones/${zone.id}/dns_records/${id}`, { auth, method: 'DELETE', signal });
              return restoring ? undefined : done;
            } catch (e) {
              // Another token that may change the zone is tried as a try of its own: the name looked at again first.
              if (deniedHere(e) && (await writers.next(e))) {
                attempt--;
                continue;
              }
              if (deniedHere(e))
                return {
                  left: mine
                    ? `${name} was removed from the project, but ${record} is still in the Cloudflare DNS of ${zone.name}, as ${lackingWhy('pages-dns', DNS_EDIT_PERMISSION, zone.name)}. Delete it in Cloudflare’s DNS settings: until then, visitors to ${name} get an error.${notBack('')}`
                    : `${name} was removed from the project.${notBack(`, as ${lackingWhy('pages-dns', DNS_EDIT_PERMISSION, zone.name)}`)}`
                };
              // Refused outright: nothing of the change was made.
              refused = e instanceof CloudflareRefused && e.status !== 404 && !busy(e);
              throw e;
            }
          }
        } catch (e) {
          // No answer, busy, or gone already (404): looked at again, as a reply that was lost may have been a yes.
          if (!(busy(e) || e instanceof CloudflareUnreachable || (e instanceof CloudflareRefused && e.status === 404 && !tokenRefused(e))))
            break;
          if (e instanceof CloudflareRefused && e.retryAfterMs !== null) pause = e.retryAfterMs;
          if (pause > MAX_RETRY_AFTER_MS) break;
        }
        if (
          !(await sleep(pause, signal).then(
            () => true,
            () => false
          ))
        )
          break;
      }
      if (taken)
        return {
          left: `${name} was removed from the project.${notBack(`, as the Cloudflare DNS of ${zone.name} has other records for ${name} now`, taken)}`
        };
      if (restoring && refused) {
        // Said as the name is now: a try before whose reply was lost may have put them back after all, and this refusal
        // was of the same ones again; or someone changed the name meanwhile.
        const last = await recordsAt(zone.token, zone, name, signal).catch(() => null);
        let missing = restoring;
        if (last) {
          mine = id !== null && last.some((r) => r.id === id && isMade(r, pagesHost));
          missing = restoring.filter((k) => !isBack(last, k));
          if (!mine && !missing.length) return;
        }
        return {
          left: mine
            ? `${name} was removed from the project, but Cloudflare refused to put back the DNS records it replaced, so ${record} is still in the Cloudflare DNS of ${zone.name}. ${remedy}${notBack('', missing)}`
            : `${name} was removed from the project.${notBack(', as Cloudflare refused them', missing)}`
        };
      }
      // Still the project's (#3327): what adding it replaced stays kept, for when it is removed again.
      const stillKept = kept ? ` The DNS records it replaced were not put back: removing ${name} again offers to.` : '';
      if (again)
        return {
          left: mine
            ? `The project lists ${name} again, so ${record} was kept in the Cloudflare DNS of ${zone.name}. ${remedy}${stillKept}`
            : `The project lists ${name} again, so nothing was changed in its DNS.${stillKept}`,
          listed: true
        };
      return {
        left: mine
          ? `${name} was removed from the project, but ${record} may still be in the Cloudflare DNS of ${zone.name}: Cloudflare did not say whether it was deleted. ${remedy}${maybeBack}`
          : `${name} was removed from the project.${maybeBack}`
      };
    };
    const own = await ownRecord(at);
    // The bare domain of its zone: the redirect from its www goes with it (#3328), unless the project lists it again.
    if (own?.listed || !at || at.zone.name !== name) return own;
    const www = await removeWww(t, path, at.zone, name, signal);
    if (!www) return own;
    return { left: own ? `${own.left} ${www}` : www };
  }

  /**
   * Send `www.<name>` to `name` (#3328): only for the bare domain of an active zone on Cloudflare (on any account a
   * connected token reaches, #3352) whose www is kept in that zone, with the token that found it. The rule is added
   * first, so a token without the permission, or a zone with all the rules its plan allows, makes nothing; then the
   * placeholder at www, when nothing is there. A record already at www stays as it is,
   * and only a proxied CNAME to `name` itself is taken as it stands (Cloudflare answers for it, and it goes there
   * already); anything else there, or a rule of the author's naming www, skips the redirect. An add that finds the
   * app's own rule and record in place makes nothing new.
   */
  async function redirectWww(
    own: string,
    target: EnvTarget,
    name: string,
    signal?: AbortSignal,
    dns?: HostingDnsTokens
  ): Promise<HostingWwwRedirect | null> {
    pathOf(target, name);
    const t = tokensOf(own, dns);
    const www = `www.${name}`;
    if (name.startsWith('www.') || hostingDomainName(www) !== www) return null;
    const not = `${www} is not sent to ${name}`;
    const skipped = (reason: string): HostingWwwRedirect => ({ status: 'skipped', reason: `${not}: ${reason}` });
    const cancelled = (e: unknown) => e instanceof Stopped || signal?.aborted || (e instanceof HostingError && e.code === 'cancelled');
    /** Cloudflare's own words about a refusal, cut short: the author's next step is said after them. */
    const saidOf = (e: unknown) =>
      e instanceof CloudflareRefused && e.said && !tokenRefused(e) ? ` Cloudflare said: ${e.said.slice(0, 200)}` : '';
    /** Anything else that stopped it: what Cloudflare said, if anything, and that adding the domain again tries once more. */
    const failed = (e: unknown, doing: string) => {
      if (cancelled(e)) throw new HostingError('cancelled', 'Canceled.');
      const why =
        e instanceof CloudflareUnreachable
          ? e.timedOut
            ? ' Cloudflare took too long to answer.'
            : ' Cloudflare could not be reached.'
          : e instanceof CloudflareRefused
            ? saidOf(e) || ` Cloudflare answered ${e.status}.`
            : e instanceof HostingError
              ? ` ${e.message}`
              : '';
      return skipped(`SiteOrigin Builder could not ${doing}.${why} Add ${name} again to try once more.`);
    };
    /**
     * A refusal of what the redirect needs in `zone`: for a pasted token, the permission `tokenPermission` it lacks (and
     * `why`, what it is for); for a sign-in, what to sign in again and allow (#2637), or that the account's role refused it.
     */
    const lacking = (tokenPermission: string, zone: string, why = '', after = ''): HostingWwwRedirect => {
      if (!signInGrant())
        return skipped(
          `the Cloudflare API token does not have the ${tokenPermission} permission for ${zone}${why}. Edit the token in Cloudflare to give it that permission, then add ${name} again.${after}`
        );
      const need = permissionNeed('www-redirect');
      if (!need) return skipped(`your role in the Cloudflare account of ${zone} doesn’t allow it.${after}`);
      return {
        status: 'skipped',
        reason: `${not}: the Cloudflare sign-in doesn’t allow ${namesInWords(need.permissions)}. Sign in again and allow ${need.permissions.length > 1 ? 'them' : 'it'}, then add ${name} again.${after}`,
        permission: need
      };
    };
    const permission = (zone: string) => lacking(REDIRECT_EDIT_PERMISSION, zone);
    /** A record at www the redirect cannot stand on: anything but the app's placeholder or a proxied CNAME to `name` itself. */
    const foreign = (r: { type: string; content: string; comment: string; name: string; proxied: boolean }) =>
      !placeholder(r, www) && !(r.type === 'CNAME' && r.content === name && r.proxied);
    const occupied = (zone: string, other: { type: string; said: string; proxied: boolean }, after = '') =>
      skipped(
        `it already has ${withArticle(other.type)} record in the Cloudflare DNS of ${zone}${other.said ? `, pointing at ${other.said}` : ''}${other.proxied ? '' : ', not proxied'}, which SiteOrigin Builder leaves as it is. To send ${www} to ${name}, delete that record in Cloudflare’s DNS settings, then add ${name} again.${after}`
      );

    let where: Place;
    let zoneOfWww: Place['zone'];
    try {
      where = await place(t, name, true, signal);
      if (!where.zone)
        return where.apex
          ? skipped(`Cloudflare sends it there only once the DNS of ${name} is on Cloudflare. Add ${name} again once it is.`)
          : null;
      if (where.zone.name !== name) return null;
      // A sign-in that does not allow the redirect (#2637) asks nothing more of a zone it reaches itself: the author is told
      // what to allow. A zone another connection reaches is that connection's to change.
      if (where.zone.token === t.own && signInGrant() && permissionNeed('www-redirect') && !(await othersReach(t, where.zone, signal)))
        return lacking(REDIRECT_EDIT_PERMISSION, where.zone.name);
      zoneOfWww = (await locate(t, www, true, signal)).zone;
    } catch (e) {
      return failed(e, `read the zone of ${name}`);
    }
    const zone = where.zone;
    // The zone's own token from here on: the one that found it, on whichever account keeps it (#3352).
    const token = zone.token;
    // A www handed to other name servers, or kept in a zone of its own, is not this zone's to send.
    if (zoneOfWww?.id !== zone.id) return skipped(`its DNS is not kept in the Cloudflare zone of ${name}.`);

    let there: Awaited<ReturnType<typeof recordsAt>>;
    try {
      there = await recordsAt(token, zone, www, signal);
    } catch (e) {
      if (cancelled(e)) throw new HostingError('cancelled', 'Canceled.');
      return e instanceof HostingError && (e.code === 'auth-rejected' || e.code === 'permission-required')
        ? lacking(DNS_EDIT_PERMISSION, zone.name)
        : skipped(`SiteOrigin Builder could not read the DNS records of ${www}. Add ${name} again to try once more.`);
    }
    const other = there.find(foreign);
    if (other) return occupied(zone.name, other);
    // The app's placeholder with its proxy turned off: Cloudflare does not answer for www, so no rule of its would run.
    if (there.some((r) => placeholder(r, www) && !r.proxied))
      return skipped(
        `the AAAA record SiteOrigin Builder added at ${www} for the redirect is not proxied, so Cloudflare does not answer for ${www}. Turn its proxy on in Cloudflare’s DNS settings, or delete it, then add ${name} again.`
      );

    /** What a zone's rules say of www: the app's rule to use, a reason to skip, or nothing there for it yet. */
    const judge = (
      now: { id: string; rules: RedirectRule[] } | null
    ): { use: { ruleset: string; id: string } } | { skip: HostingWwwRedirect } | null => {
      // An author's rule naming www may run before the app's: theirs is left to send www, whatever the app's says.
      if (now?.rules.some((r) => r.enabled && !r.own(name) && names(r.expression, www)))
        return { skip: skipped(`a redirect rule of ${zone.name} already names ${www}, which SiteOrigin Builder leaves as it is.`) };
      const mine = now?.rules.find((r) => r.own(name));
      if (mine && !mine.enabled)
        return {
          skip: skipped(
            `the redirect SiteOrigin Builder added for it in ${zone.name} is turned off in Cloudflare’s Rules settings. Turn it on there, or delete it and add ${name} again.`
          )
        };
      if (mine) return { use: { ruleset: now!.id, id: mine.id } };
      return null;
    };
    let set: Awaited<ReturnType<typeof redirectRules>>;
    try {
      set = await redirectRules(token, zone, signal);
    } catch (e) {
      if (deniedHere(e)) return permission(zone.name);
      return failed(e, `read the redirect rules of ${zone.name}`);
    }
    const first = judge(set);
    if (first && 'skip' in first) return first.skip;
    // The rule to send www, and whether this call made it: only one it made is ever taken off again.
    let rule = first?.use ?? null;
    let made = false;
    if (!rule) {
      const body = wwwRule(name);
      /** The rule a call made, in the ruleset Cloudflare answered with: the last of the app's there, as an append goes on the end. */
      const ownIn = (result: unknown) => {
        const now = rulesetOf(result);
        const r = now.rules.filter((x) => x.own(name)).at(-1);
        return r ? { ruleset: now.id, id: r.id } : null;
      };
      const append = async (ruleset: string) =>
        ownIn(
          (await call<unknown>(`/zones/${zone.id}/rulesets/${ruleset}/rules`, { auth: token, method: 'POST', json: body, signal })).result
        );
      /** The zone's rules read again, and what they say of www now; undefined when they could not be read. */
      const reread = () =>
        redirectRules(token, zone, signal).then(
          (now) => ({ now, said: judge(now) }),
          () => undefined
        );
      const refusedHere = (e: unknown) =>
        e instanceof CloudflareRefused &&
        !deniedHere(e) &&
        !tokenRefused(e) &&
        e.status >= 400 &&
        e.status < 500 &&
        ![404, 429].includes(e.status);
      let refusal: unknown = null;
      try {
        // Added once: appended to the zone's rules, after the author's, or as the first of an entrypoint made for them.
        // The entrypoint is made, never put in place whole: that would replace any rule the author made meanwhile.
        rule = set
          ? await append(set.id)
          : ownIn(
              (
                await call<unknown>(`/zones/${zone.id}/rulesets`, {
                  auth: token,
                  method: 'POST',
                  json: { name: 'default', kind: 'zone', phase: REDIRECT_PHASE, rules: [body] },
                  signal
                })
              ).result
            );
        made = !!rule;
      } catch (e) {
        if (cancelled(e)) throw new HostingError('cancelled', 'Canceled.');
        refusal = e;
      }
      if (!rule) {
        // However it went, the rule may be there: added before the reply was lost, or by another add of the same domain.
        let now = await reread();
        // An entrypoint made meanwhile (by the author, or another add) refuses another: the rule goes on the end of it,
        // once, unless what is there now says otherwise.
        if (now?.now && !now.said && !set && refusedHere(refusal)) {
          try {
            rule = await append(now.now.id);
            made = !!rule;
          } catch (e) {
            if (cancelled(e)) throw new HostingError('cancelled', 'Canceled.');
            refusal = e;
          }
          if (!rule) now = await reread();
        }
        if (!rule && now?.said) {
          if ('skip' in now.said) return now.said.skip;
          rule = now.said.use;
        }
        if (!rule) {
          if (refusal === null)
            return skipped(`Cloudflare’s reply about the redirect rule could not be read. Add ${name} again to try once more.`);
          if (deniedHere(refusal)) return permission(zone.name);
          if (refusedHere(refusal))
            return skipped(
              `Cloudflare would not add the redirect rule to ${zone.name}.${saidOf(refusal)} If the zone has all the redirect rules its plan allows (10 on the Free plan), delete one in Cloudflare’s Rules settings, then add ${name} again.`
            );
          return failed(refusal, `add the redirect rule to ${zone.name}`);
        }
      }
    }
    /**
     * Take off what this call made, as it found it could not stand: one try each, saying what stays. The placeholder goes
     * whatever becomes of the rule: it is what would make Cloudflare answer for www, and the rule run there.
     */
    const undo = async (placeholderId: string | null) => {
      const ruleKept =
        made && rule
          ? await call<unknown>(`/zones/${zone.id}/rulesets/${rule.ruleset}/rules/${rule.id}`, {
              auth: token,
              method: 'DELETE',
              signal
            }).then(
              () => false,
              () => true
            )
          : !!rule && !first;
      const recordKept = placeholderId
        ? await call<unknown>(`/zones/${zone.id}/dns_records/${placeholderId}`, { auth: token, method: 'DELETE', signal }).then(
            () => false,
            () => true
          )
        : false;
      return [
        ruleKept
          ? ` The redirect rule SiteOrigin Builder added for it stays in ${zone.name} until ${name} is removed from the project.`
          : '',
        recordKept
          ? ` The AAAA record SiteOrigin Builder added at ${www}, with the comment “${WWW_COMMENT}”, may still be there: delete it in Cloudflare’s DNS settings.`
          : ''
      ].join('');
    };

    if (!there.length) {
      // The placeholder this call made, by the ID Cloudflare gave it: one found in its place was another add's.
      let mine: string | null = null;
      try {
        // Made once: one that got no answer is looked for before anything is said.
        const result = (
          await call<unknown>(`/zones/${zone.id}/dns_records`, {
            auth: token,
            method: 'POST',
            json: { type: 'AAAA', name: www, content: WWW_ADDRESS, proxied: true, ttl: 1, comment: WWW_COMMENT },
            signal
          })
        ).result;
        const id = result && typeof result === 'object' ? (result as Record<string, unknown>).id : null;
        mine = typeof id === 'string' && RECORD_ID_RE.test(id) ? id : null;
      } catch (e) {
        if (cancelled(e)) throw new HostingError('cancelled', 'Canceled.');
        const placed: boolean | null = await placeholdersAt(token, zone, www, signal).then(
          (rs) => rs.length > 0,
          () => null
        );
        if (placed !== true) {
          // Without its record the rule never runs: one this call made comes off again when the record surely is not there.
          const left =
            placed === false
              ? await undo(null)
              : rule
                ? ` The redirect rule SiteOrigin Builder added for it stays in ${zone.name} until ${name} is removed from the project.`
                : '';
          if (deniedHere(e)) return lacking(DNS_EDIT_PERMISSION, zone.name, `, which the record at ${www} takes`, left);
          return skipped(
            `SiteOrigin Builder could not add the record at ${www} that the redirect needs.${saidOf(e)} Add ${name} again to try once more.${left}`
          );
        }
      }
      // A record put at www meanwhile would be proxied along with the placeholder (Cloudflare proxies every address
      // record at a name when one is), and its visitors redirected: what this call made comes off again.
      const now = await recordsAt(token, zone, www, signal).catch(() => null);
      const came = now?.find(foreign);
      if (now && came) {
        const left = await undo(mine && now.some((r) => r.id === mine && placeholder(r, www)) ? mine : null);
        return occupied(zone.name, came, left);
      }
    }
    return { status: 'made' };
  }

  return { addDomain, listDomains, getDomain, removeDomain, domainDns, redirectWww };
}
