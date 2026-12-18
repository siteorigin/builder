/**
 * What was typed or pasted as a new Cloudflare site's name (#6846): the name itself, or a whole address. A name is made
 * into one Cloudflare accepts as it is typed, so an address taken for one becomes a site nobody asked for
 * (`https-wheel-call-pages-dev`).
 *
 * Apart from `hosting.ts`, which the main process reads at launch: the list of public suffixes is a large one.
 */
import { parse } from 'tldts';
import { pagesProjectName, workerName } from './hosting';

export type TypedSite =
  | { is: 'name' }
  /** This kind of site's own free address, with the name in it. Cloudflare may have added to a site's name to make it. */
  | { is: 'free'; name: string; host: string }
  /** A domain of the author's, which is connected once the website is published. */
  | { is: 'domain' }
  /** Any other address: another host's, one deployment of a site, an IP address, or one that can't be read. */
  | { is: 'address' };

/** An address however the rest of it reads: typed with a scheme or the start of a link without one (`//example.com`). */
const LINK_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|https?:(?!\s)|\/\/)/i;
/** The same, without a scheme: one of Cloudflare's free addresses, this computer's own or an IP address. */
const HOST_RE = /^(?:[^\s/?#]*\.(?:pages|workers)\.dev(?![\w-])|localhost[:/]|\d+(?:\.\d+){3}(?![\w.]))/i;

/** `subdomain`: the account's workers.dev subdomain, where it is known: only a Worker's address under it says what one made there is called. */
export function typedCloudflareSite(text: string, kind: 'pages' | 'worker', subdomain?: string): TypedSite {
  const typed = text.trim();
  const link = LINK_RE.test(typed);
  const other: TypedSite = link || HOST_RE.test(typed) ? { is: 'address' } : { is: 'name' };
  // "Dr. Smith" and "Wheels / Spokes" are names: an address has no space before its path.
  if (!link && /^[^/?#]*\s/.test(typed)) return other;
  let host: string;
  try {
    const url = new URL(typed.startsWith('//') ? `https:${typed}` : link ? typed : `https://${typed}`);
    if (!/^https?:$/.test(url.protocol)) return other;
    host = url.hostname.replace(/\.$/, '');
  } catch {
    return other;
  }
  const known = parse(host, { allowPrivateDomains: true });
  // Without a scheme, only a suffix there is tells an address from a name with a dot in it ("St.John", "v2.0"), and a
  // word that is a suffix itself ("shop") is a name.
  if (!host.includes('.') || (!known.isIcann && !known.isPrivate)) return other;
  const free = kind === 'pages' ? /^([^.]+)\.pages\.dev$/.exec(host) : /^([^.]+)\.([^.]+)\.workers\.dev$/.exec(host);
  if (free) {
    const name = free[1]!;
    // Offered only where a site made with it would have that name, at that address.
    const same = kind === 'pages' ? pagesProjectName(name) === name : workerName(name) === name && free[2] === subdomain;
    return same ? { is: 'free', name, host } : { is: 'address' };
  }
  return known.isIcann && known.domain ? { is: 'domain' } : { is: 'address' };
}
