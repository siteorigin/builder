/**
 * Addresses only the computer they are typed on can reach (#3042): a development server or mock API left in a value the
 * published website uses, which every visitor's browser then asks itself for, and fails.
 */
import { isLoopbackHost } from './local';

/** Whether a URL's hostname names the computer it is used on: localhost (and its subdomains), 0.0.0.0, or a loopback literal. */
export function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0' || h === '[::]' || isLoopbackHost(h);
}

/** A web address with its scheme, wherever it sits in prose: it ends at whitespace, a quote or an angle bracket. */
const SCHEMED = /\b(?:https?|wss?):\/\/[^\s"'<>`\\]+/gi;
/** A whole value that is one web address with its scheme (its path may hold spaces). */
const WHOLE_SCHEMED = /^[a-z][a-z0-9+.-]*:\/\/[^\s/?#]+(?:[/?#][^\s]*)?$/i;
/**
 * A whole value that is an address without its scheme, `//host…`, or a host and port spelled so it can only be one
 * (`localhost:3000/api`, `127.0.0.1:8000`, `[::1]:3000`, `api.example.org:8080`): never a time or ratio such as `0:30`.
 */
const WHOLE_UNSCHEMED =
  /^(?:\/\/[^\s/?#]+(?:[/?#].*)?|(?:localhost\.?|\[[0-9a-f:.]+\]|\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9_-]+(?:\.[a-z0-9_-]+)+\.?):\d{1,5}(?:[/?#]\S*)?)$/i;

function hostOf(address: string): string | null {
  try {
    return new URL(address).hostname;
  } catch {
    return null;
  }
}

/** An address as prose ends it: without the full stop, comma or closing bracket after it (an IPv6 host keeps its own). */
function trimProse(token: string): string {
  let t = token;
  for (;;) {
    const last = t.at(-1);
    if (last && '.,;:!?)}'.includes(last)) t = t.slice(0, -1);
    else if (last === ']' && t.lastIndexOf('[') === -1) t = t.slice(0, -1);
    else return t;
  }
}

const local = (host: string | null): string | null => (host && isLocalHostname(host) ? host : null);

/**
 * The local hostname a text uses as a web address, as the address spells it ("127.0.0.1", "localhost", "[::1]"), or
 * null when it uses none. A value that is one address is judged by where that address goes alone, so a public
 * address whose user name or query mentions a local one (`https://localhost:1@api.example.org/?from=http://127.0.0.1`)
 * is not one. In longer text (prose, JSON), the first local address found counts. Prose that only names a host
 * ("runs on localhost") is not an address.
 */
export function localAddressIn(text: string): string | null {
  const whole = text.trim();
  // One address that reads as one is decided by its own host; one that doesn't (a bracket after it) is read as prose.
  const one = WHOLE_SCHEMED.test(whole)
    ? hostOf(whole)
    : WHOLE_UNSCHEMED.test(whole)
      ? hostOf(whole.startsWith('//') ? `http:${whole}` : `http://${whole}`)
      : null;
  if (one !== null) return local(one);
  for (const [token] of text.matchAll(SCHEMED)) {
    const host = local(hostOf(trimProse(token)));
    if (host) return host;
  }
  return null;
}
