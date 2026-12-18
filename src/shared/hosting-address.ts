/**
 * What was typed or pasted as a new Cloudflare site's name (#6846): the name itself, or a whole address. A name is made
 * into one Cloudflare accepts as it is typed, so an address taken for one becomes a site nobody asked for
 * (`https-wheel-call-pages-dev`).
 *
 * Apart from `hosting.ts`, which the main process reads at launch: the list of public suffixes is a large one.
 */
import { parse } from 'tldts';
import { PAGES_NAME_RE, WORKER_NAME_RE } from './hosting';

export type TypedSite =
  | { is: 'name' }
  /** This kind of site's own free address, with the name in it. */
  | { is: 'free'; name: string }
  /** A domain of the author's, which is connected once the website is published. */
  | { is: 'domain' }
  /** Any other address: another host's, one deployment of a site, an IP address, or one that can't be read. */
  | { is: 'address' };

/** Typed with a scheme, or the start of a link without one (`//example.com`): never a name. */
const LINK_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|https?:(?!\s)|\/\/)/i;

/** `subdomain`: the account's workers.dev subdomain, where it is known: a Worker's address under another is another account's. */
export function typedCloudflareSite(text: string, kind: 'pages' | 'worker', subdomain?: string): TypedSite {
  const typed = text.trim();
  const link = LINK_RE.test(typed);
  // "Dr. Smith" and "Wheels / Spokes" are names: only text in one piece is read as an address.
  if (!link && /\s/.test(typed)) return { is: 'name' };
  const other: TypedSite = link ? { is: 'address' } : { is: 'name' };
  let host: string;
  try {
    const url = new URL(typed.startsWith('//') ? `https:${typed}` : link ? typed : `https://${typed}`);
    if (!/^https?:$/.test(url.protocol)) return other;
    host = url.hostname.replace(/\.$/, '');
  } catch {
    return other;
  }
  const known = parse(host, { allowPrivateDomains: true });
  // An IP address as it was typed: "2.0" is read as one too, and is a name.
  if (known.isIp && typed.startsWith(host)) return { is: 'address' };
  // Without a scheme, only a suffix there is tells an address from a name with a dot in it ("St.John", "v2.0"), and a
  // word that is a suffix itself ("shop") is a name.
  if (!host.includes('.') || (!known.isIcann && !known.isPrivate)) return other;
  const free = kind === 'pages' ? /^([^.]+)\.pages\.dev$/.exec(host) : /^([^.]+)\.([^.]+)\.workers\.dev$/.exec(host);
  if (free?.[2] && subdomain && free[2] !== subdomain) return { is: 'address' };
  if (free && (kind === 'pages' ? PAGES_NAME_RE : WORKER_NAME_RE).test(free[1]!)) return { is: 'free', name: free[1]! };
  return known.isIcann && known.domain && !/(?:^|\.)(?:pages|workers)\.dev$/.test(host) ? { is: 'domain' } : { is: 'address' };
}
