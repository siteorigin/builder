/**
 * The author's own domains on a Cloudflare Worker (#2647), the domain contract (provider.ts, #2644) as Workers custom
 * domains: Cloudflare routes the name to the Worker and makes its DNS record and certificate itself, so the author is
 * never given a record to add. It does so only for a name in a zone (a domain whose DNS Cloudflare manages) on the same
 * account, and only once that zone is active: a name outside one is refused (`managed-dns-required`), and the app
 * never moves a domain's DNS.
 *
 * Cloudflare says nothing of a custom domain's progress (no status, no certificate state), so a domain is `live` once
 * it answers over HTTPS, and `issuing-certificate` until then. A Worker's domains are told apart from other Workers' by
 * the service each names; Cloudflare keys a custom domain by its host name, and attaching one moves it from any other
 * Worker, so a name another Worker has is refused before anything is written.
 */
import { hostingDomainName, type HostingDomain } from '@shared/hosting';
import { HostingError, signInGrant, type EnvTarget } from './provider';
import type { HttpsProbe } from './production-address';
import {
  CloudflareRefused,
  CloudflareUnreachable,
  hostingErrorOf,
  isObject,
  needsPermission,
  NEEDS_WORKERS,
  Stopped,
  WORKERS_PERMISSION,
  type CloudflareClient
} from './cloudflare-api';

/** The permission that reads a domain's zone, which a Worker's custom domain must be in. */
export const ZONE_PERMISSION = 'Zone › Zone › Read';
const NEEDS_ZONES = needsPermission(ZONE_PERMISSION, 'worker-domains');
/** Attaching or detaching a Worker's domain also takes the zone's Workers Routes permission. */
const NEEDS_ROUTES = needsPermission(`${WORKERS_PERMISSION} and Zone › Workers Routes › Edit`, 'worker-domains');

/** A Worker's custom domain as Cloudflare lists one. */
export interface WorkerDomain {
  /** Cloudflare's ID for it, which removes it: null when Cloudflare sent one that is no ID, which still says whose it is. */
  id: string | null;
  hostname: string;
  service: string;
  /** Cloudflare's (deprecated) environment: null when it names none, which is production. */
  environment: string | null;
  enabled: boolean;
}

const DOMAIN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function workerDomainOf(v: unknown): WorkerDomain | null {
  if (!isObject(v) || typeof v.service !== 'string') return null;
  const hostname = hostingDomainName(v.hostname);
  if (!hostname) return null;
  return {
    id: typeof v.id === 'string' && DOMAIN_ID_RE.test(v.id) ? v.id : null,
    hostname,
    service: v.service,
    environment: typeof v.environment === 'string' && v.environment ? v.environment : null,
    enabled: v.enabled !== false
  };
}

/** Whether `d` routes production traffic of the Worker `name`: a domain of one of its other environments is not the site's. */
export const servesWorker = (d: WorkerDomain, name: string): boolean =>
  d.service === name && (d.environment === null || d.environment === 'production');

const isWorkersDev = (name: string) => name === 'workers.dev' || name.endsWith('.workers.dev');

/**
 * The domain methods for Workers. `scriptName` checks a target's Worker name (throwing `not-found` for one that is
 * none) and `goneMessage` says a Worker is not there.
 */
export function cloudflareWorkerDomains(
  api: CloudflareClient,
  probe: HttpsProbe,
  scriptName: (target: EnvTarget) => string,
  goneMessage: (name: string) => string
) {
  const { call, retried, accountPath } = api;
  const domainsPath = (accountId: string) => `${accountPath(accountId)}/workers/domains`;

  /** The Worker a domain request is for: only a Worker takes one here (a Pages project's are #2646's). */
  const workerOf = (target: EnvTarget): string => {
    if (target.kind !== 'worker')
      throw new HostingError('unsupported-target', 'These custom domains are attached to Cloudflare Workers, for a site with a server.');
    return scriptName(target);
  };

  /** The account's custom domains that match `query` (Cloudflare filters them; each is checked again here). */
  async function read(token: string, accountId: string, query: Record<string, string>, signal?: AbortSignal): Promise<WorkerDomain[]> {
    const result = (await retried<unknown>(`${domainsPath(accountId)}?${new URLSearchParams(query)}`, { auth: token, signal })).result;
    if (!Array.isArray(result))
      throw new HostingError('failed', 'Cloudflare’s list of Workers custom domains could not be read. Try again.');
    return result
      .flatMap((v) => workerDomainOf(v) ?? [])
      .filter((d) =>
        Object.entries(query).every(([k, want]) => (k === 'hostname' ? d.hostname === want : k === 'service' ? d.service === want : true))
      );
  }

  /** The Worker's production custom domains, the shortest first: what a publish asks to choose its address. */
  async function production(token: string, accountId: string, name: string, signal?: AbortSignal): Promise<WorkerDomain[]> {
    const own = (await read(token, accountId, { service: name }, signal)).filter((d) => servesWorker(d, name));
    // The order their addresses are preferred in: `example.com` before `www.example.com`.
    return own.sort((a, b) => a.hostname.length - b.hostname.length || a.hostname.localeCompare(b.hostname));
  }

  /** Whether `hostname` answers over HTTPS: one that gave no answer in time is not taken to. */
  async function serves(hostname: string, signal?: AbortSignal): Promise<boolean> {
    try {
      return await probe(hostname, signal);
    } catch {
      if (signal?.aborted) throw new Stopped();
      return false;
    }
  }

  /** A custom domain as the contract reports one: Cloudflare keeps its DNS and certificate, so no record is ever needed. */
  async function report(d: WorkerDomain, signal?: AbortSignal): Promise<HostingDomain> {
    const base = { name: d.hostname, records: [], needsManagedDns: false };
    if (!d.enabled)
      return {
        ...base,
        status: 'failed',
        reason:
          'The domain is turned off for this Worker in Cloudflare. Turn it on in the Worker’s Domains & Routes settings, or remove it and add it again.'
      };
    return { ...base, status: (await serves(d.hostname, signal)) ? 'live' : 'issuing-certificate' };
  }

  /** A domain the Worker has now, reported: asking it over HTTPS called off leaves it attached, and said as not live yet. */
  const attached = (d: WorkerDomain, signal?: AbortSignal): Promise<HostingDomain> =>
    report(d, signal).catch(() => ({ name: d.hostname, status: 'issuing-certificate', records: [], needsManagedDns: false }));

  /** A failure as the author is told it: a cancellation as one, a refused permission as the Workers one. */
  const fail = (e: unknown, doing: string, name: string, signal?: AbortSignal): HostingError =>
    signal?.aborted || e instanceof Stopped
      ? new HostingError('cancelled', 'Canceled.')
      : hostingErrorOf(e, doing, goneMessage(name), doing === 'read the Worker’s domains' ? NEEDS_WORKERS : NEEDS_ROUTES);

  /** The most specific zone on the account `hostname` is in, or null when none is: each of its parent names asked for in turn. */
  async function zoneOf(
    token: string,
    accountId: string,
    hostname: string,
    signal?: AbortSignal
  ): Promise<{ id: string; name: string; active: boolean } | null> {
    const labels = hostname.split('.');
    for (let i = 0; i < labels.length - 1; i++) {
      const candidate = labels.slice(i).join('.');
      let result: unknown;
      try {
        result = (
          await retried<unknown>(`/zones?${new URLSearchParams({ name: candidate, 'account.id': accountId })}`, { auth: token, signal })
        ).result;
      } catch (e) {
        if (signal?.aborted || e instanceof Stopped) throw new HostingError('cancelled', 'Canceled.');
        throw hostingErrorOf(
          e,
          'read the domain’s zone at Cloudflare',
          'That Cloudflare account was not found. Choose another.',
          NEEDS_ZONES
        );
      }
      if (!Array.isArray(result)) throw new HostingError('failed', 'Cloudflare’s list of zones could not be read. Try again.');
      const zone = result.find(
        (z) =>
          isObject(z) &&
          z.name === candidate &&
          typeof z.id === 'string' &&
          DOMAIN_ID_RE.test(z.id) &&
          (!isObject(z.account) || z.account.id === accountId)
      );
      if (isObject(zone)) return { id: zone.id as string, name: candidate, active: zone.status === 'active' };
    }
    return null;
  }

  async function addDomain(token: string, target: EnvTarget, raw: string, signal?: AbortSignal): Promise<HostingDomain> {
    const name = workerOf(target);
    const hostname = hostingDomainName(raw);
    if (!hostname) throw new HostingError('invalid', 'That is not a domain name. Enter one like example.com or www.example.com.');
    if (isWorkersDev(hostname))
      throw new HostingError(
        'invalid',
        'A workers.dev address is Cloudflare’s own, which the Worker has already. Enter a domain of your own.'
      );
    const doing = 'attach domains to the Worker';
    /**
     * Who has the name now: this Worker (reported, with nothing written) or another (refused). Cloudflare moves a name
     * from any Worker it is attached to, and has no way to attach one only while it is free, so this is asked again just
     * before the attach.
     */
    const holder = async (): Promise<HostingDomain | null> => {
      let have: WorkerDomain[];
      try {
        have = await read(token, target.accountId, { hostname }, signal);
      } catch (e) {
        throw fail(e, doing, name, signal);
      }
      const mine = have.find((d) => servesWorker(d, name));
      if (mine) return attached(mine, signal);
      const other = have[0];
      if (other)
        throw new HostingError(
          'domain-in-use',
          `${hostname} is already attached to ${other.service === name ? `another environment of this Worker` : `the Worker ${other.service}`} at Cloudflare. Remove it there first, then add it here again.`
        );
      return null;
    };
    const had = await holder();
    if (had) return had;

    const zone = await zoneOf(token, target.accountId, hostname, signal);
    if (!zone)
      throw new HostingError(
        'managed-dns-required',
        `A Cloudflare Worker can use ${hostname} only once the domain’s DNS is managed by this Cloudflare account. Add the domain to this account in the Cloudflare dashboard and change its nameservers to the ones Cloudflare gives, then add it here again.${signInGrant() ? '' : ` If it is on this account already, give the API token the ${ZONE_PERMISSION} permission for it.`}`
      );
    if (!zone.active)
      throw new HostingError(
        'managed-dns-required',
        `${zone.name} is on this Cloudflare account, but Cloudflare does not manage its DNS yet. Finish changing its nameservers to the ones the Cloudflare dashboard shows, then add ${hostname} here again.`
      );
    const now = await holder();
    if (now) return now;

    let made: WorkerDomain | null = null;
    try {
      try {
        // Sent once: a second PUT for the name would take it from a Worker it was attached to in between.
        made = workerDomainOf(
          (
            await call<unknown>(domainsPath(target.accountId), {
              auth: token,
              method: 'PUT',
              json: { hostname, service: name, zone_id: zone.id },
              signal
            })
          ).result
        );
      } catch (e) {
        // No answer, a timeout or Cloudflare busy: it may have attached it, which is asked below. Its own refusal is said as it is.
        if (
          signal?.aborted ||
          !(e instanceof CloudflareUnreachable || (e instanceof CloudflareRefused && (e.status === 408 || e.status >= 500)))
        )
          throw e;
      }
      // An answer that was lost or cannot be read is asked about again.
      if (!made || made.hostname !== hostname || !servesWorker(made, name))
        made = (await read(token, target.accountId, { hostname }, signal)).find((d) => servesWorker(d, name)) ?? null;
    } catch (e) {
      throw fail(e, doing, name, signal);
    }
    if (!made)
      throw new HostingError(
        'failed',
        `Cloudflare did not say whether it attached ${hostname} to the Worker. Refresh the domains before adding it again.`
      );
    return attached(made, signal);
  }

  async function listDomains(token: string, target: EnvTarget, signal?: AbortSignal): Promise<HostingDomain[]> {
    const name = workerOf(target);
    try {
      const own = await production(token, target.accountId, name, signal);
      return await Promise.all(own.map((d) => report(d, signal)));
    } catch (e) {
      throw fail(e, 'read the Worker’s domains', name, signal);
    }
  }

  async function getDomain(token: string, target: EnvTarget, raw: string, signal?: AbortSignal): Promise<HostingDomain> {
    const name = workerOf(target);
    const hostname = hostingDomainName(raw);
    let found: WorkerDomain | undefined;
    try {
      found = hostname ? (await read(token, target.accountId, { hostname }, signal)).find((d) => servesWorker(d, name)) : undefined;
      if (found) return await report(found, signal);
    } catch (e) {
      throw fail(e, 'read the Worker’s domains', name, signal);
    }
    throw new HostingError('not-found', `${hostname ?? 'That domain'} is not attached to the Worker ${name}.`);
  }

  async function removeDomain(token: string, target: EnvTarget, raw: string, signal?: AbortSignal): Promise<void> {
    const name = workerOf(target);
    const hostname = hostingDomainName(raw);
    if (!hostname) return;
    const doing = 'detach domains from the Worker';
    try {
      for (const d of (await read(token, target.accountId, { hostname }, signal)).filter((x) => servesWorker(x, name))) {
        if (d.id === null)
          throw new HostingError(
            'failed',
            `Cloudflare’s reply about ${hostname} could not be read, so it was not removed. Remove it in the Worker’s Domains & Routes settings at Cloudflare.`
          );
        try {
          await retried<unknown>(`${domainsPath(target.accountId)}/${d.id}`, { auth: token, method: 'DELETE', signal });
        } catch (e) {
          // Gone already: what was asked for is done.
          if (!(e instanceof CloudflareRefused && e.status === 404)) throw e;
        }
      }
    } catch (e) {
      throw fail(e, doing, name, signal);
    }
  }

  return { production, serves, addDomain, listDomains, getDomain, removeDomain };
}
