/**
 * Where a fetch may go (#4573): an address read strictly as it was written, at a port the web uses, and a host whose
 * every address is on the public internet, never this computer, a network it is joined to, or a range set aside for
 * something else, by the address as written or by what its name resolves to, through this network's NAT64 translator
 * included. The one exception is a source's own server on this computer (`loopbackOrigin`), read at exactly its origin.
 */
import { isIP } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';
import { BLOCKED_PORTS } from '@shared/public-url';
import { hostName, isLocalName, isPublicAddress, onOwnNetwork, translatedBy } from '../web-page/address';
import type { SafeFetchErrorCode } from './types';

/** A refusal: its code, and the caller's own words for it when they have some. */
export interface Refusal {
  code: SafeFetchErrorCode;
  message?: string;
}

/** An address's authority as written: between "//" (after a scheme, or alone) and its path, query or fragment. */
const authorityOf = (raw: string): string | undefined => /^(?:[a-z][a-z\d+.-]*:)?\/\/([^/?#]*)/i.exec(raw)?.[1];
/** An authority's host as written, without a port or an IPv6 address's brackets. */
const hostOf = (authority: string): string => (/^\[([^\]]*)\]/.exec(authority)?.[1] ?? authority.replace(/:[^:]*$/, '')).toLowerCase();

/**
 * Why `raw`, an address as given (or a redirect's Location), is no address to fetch before it is read, or null. A URL
 * parser repairs what it is handed (a tab dropped, "\" taken for "/", "0x7f.1" taken for 127.0.0.1), so the address is
 * checked as it was written: nothing the parser would quietly change reaches it.
 */
export function rawProblem(raw: string, max: number): Refusal | null {
  if (raw.length > max) return { code: 'invalid-url' };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000- \u007f]/.test(raw) || raw.includes('\\')) return { code: 'invalid-url' };
  // A web address that names its scheme is written with its authority after exactly two slashes: a parser takes
  // "http:134744072" and "http:///@host" for addresses whose hosts were never written as hosts.
  if (/^https?:/i.test(raw) && !/^https?:\/\/(?!\/)/i.test(raw)) return { code: 'invalid-url' };
  const authority = authorityOf(raw);
  if (authority === undefined) return null;
  if (authority.includes('@')) return { code: 'credentials' };
  // An IPv6 address with a zone names a link of this computer's own.
  if (hostOf(authority).includes('%')) return { code: 'blocked-address' };
  return null;
}

/** Why a parsed hop is not one to fetch by its address alone, or null. `raw` is the address as written, for its host. */
export function urlProblem(
  u: URL,
  raw: string,
  opts: { ports: 'default' | 'web'; httpsOnly: boolean; max: number; own: boolean }
): Refusal | null {
  if (u.href.length > opts.max) return { code: 'invalid-url' };
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { code: 'invalid-url' };
  if (opts.httpsOnly && u.protocol !== 'https:') return { code: 'invalid-url' };
  if (u.username || u.password) return { code: 'credentials' };
  const host = hostName(u);
  if (!host) return { code: 'invalid-url' };
  // "http://2130706433/" or "http://0x7f.1/": an IPv4 address in a spelling no site writes its address in.
  const authority = authorityOf(raw);
  if (isIP(host) === 4 && authority !== undefined && hostOf(authority).replace(/\.+$/, '') !== host) return { code: 'invalid-url' };
  if (!opts.own && (isIP(host) ? !isPublicAddress(host) : isLocalName(host))) return { code: 'blocked-address' };
  if (u.port) {
    const port = Number(u.port);
    if (BLOCKED_PORTS.has(port)) return { code: 'blocked-port' };
    if (!opts.own && (opts.ports === 'default' || (port < 1024 && port !== 80 && port !== 443))) return { code: 'blocked-port' };
  }
  return null;
}

/** Whether an address is this computer's own loopback: 127.0.0.0/8 or ::1. */
export const isLoopback = (ip: string): boolean => (isIP(ip) === 4 && ip.startsWith('127.')) || ip === '::1';

/**
 * Whether a connection may go to `ip`: a public address, on no network this computer is joined to, and, for an IPv6
 * address this network's translator would carry to IPv4 (`probed`, its answers for NAT64_PROBE), the IPv4 address it
 * carries is too.
 */
export function isAllowedAddress(ip: string, probed: readonly string[], interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): boolean {
  return [ip, ...translatedBy(ip, probed)].every((a) => isPublicAddress(a) && !onOwnNetwork(a, interfaces));
}
