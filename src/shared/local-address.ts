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

/** A web address with its scheme, wherever it sits in the text: it ends at whitespace, a quote or an angle bracket. */
const SCHEMED = /\b(?:https?|wss?):\/\/[^\s"'<>`\\]+/gi;
/** A whole value that is an address without its scheme: `//host…`, or a host and port (`localhost:3000/api`). */
const UNSCHEMED = /^(?:\/\/[^\s/]|(?:[a-z0-9_.-]+|\[[0-9a-f:.]+\]):\d{1,5}(?:[/?#]|$))/i;

function hostOf(address: string): string | null {
  try {
    return new URL(address).hostname;
  } catch {
    return null;
  }
}

/**
 * The first local hostname a text uses as a web address, as written in the address ("127.0.0.1", "localhost",
 * "[::1]"), or null when it uses none. Each address is read whole, so a public address whose user name or query
 * mentions a local one (`https://localhost:1@api.example.org/?from=http://127.0.0.1`) is not one. Prose that only
 * names a host ("runs on localhost") is not an address either.
 */
export function localAddressIn(text: string): string | null {
  for (const [token] of text.matchAll(SCHEMED)) {
    const host = hostOf(token);
    if (host && isLocalHostname(host)) return host;
  }
  const whole = text.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(whole) && UNSCHEMED.test(whole)) {
    const host = hostOf(whole.startsWith('//') ? `http:${whole}` : `http://${whole}`);
    if (host && isLocalHostname(host)) return host;
  }
  return null;
}
