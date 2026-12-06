import type { SiteDoc } from './types';
import { isLoopbackHost } from './local';

/** The most characters a public URL keeps, as typed and once normalized. */
export const PUBLIC_URL_MAX = 200;

/** Why a public URL can't be used, and the address most likely meant when there is one ("kloof.example" ->
 *  "https://kloof.example"). */
export interface PublicUrlProblem {
  message: string;
  suggestion?: string;
}

/** A public URL as checked: the address to store ("" when none is set), or why it can't be used. */
export type PublicUrlCheck = { ok: true; url: string } | ({ ok: false } & PublicUrlProblem);

/** One path segment SvelteKit takes in its base path, and that every generated link carries unchanged. */
const SEGMENT = /^[\w.-]+$/;
/** One label of a host name, as DNS can hold it: up to 63 letters, digits and inner hyphens ("xn--bcher-kva" once an
 *  accented name is encoded). */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
/** Ports browsers refuse to open whatever the URL parser says (the Fetch Standard's "bad ports"). */
export const BLOCKED_PORTS: ReadonlySet<number> = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117,
  119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636,
  989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080
]);
const NEEDS_HOST = 'The public URL needs a host name after https://, such as https://example.com.';

const refuse = (message: string, suggestion?: string): PublicUrlCheck =>
  suggestion ? { ok: false, message, suggestion } : { ok: false, message };

/**
 * Check a public URL with the parser browsers and the site build use (WHATWG URL), and give back the form the site
 * is built from: https, the host as browsers write it, no default port, and the sub-path with no trailing slash
 * ("https://Example.com:443/studio/" -> "https://example.com/studio"). The typed text is checked before the parser
 * repairs it ("https:///about", "/a/../b"), and a refusal names the part that is wrong. This is the address a host
 * serves a site at, which is always https; the site's own setting takes more (checkSiteUrl).
 */
export function checkPublicUrl(input: string): PublicUrlCheck {
  return checkAddress(input, false);
}

/**
 * Check the site's own Public URL (Site details, SiteDoc.baseUrl): everything checkPublicUrl takes, and also a folder
 * alone ("/handbook/" -> "/handbook"), for a site served under a sub-path at an address not known or not public, and
 * an http:// address on a private network ("http://intranet.local/handbook"), which browsers open without https.
 */
export function checkSiteUrl(input: string): PublicUrlCheck {
  return checkAddress(input, true);
}

function checkAddress(input: string, site: boolean): PublicUrlCheck {
  const text = input.trim();
  if (!text) return { ok: true, url: '' };
  if (text.length > PUBLIC_URL_MAX) return refuse(`The public URL can be at most ${PUBLIC_URL_MAX} characters.`);
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return refuse('The public URL can’t contain spaces or control characters.');
  if (text.includes('\\')) return refuse('Use “/” rather than “\\” in the public URL.');
  if (site && text.startsWith('/') && !text.startsWith('//')) return folderAlone(text);
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(text)?.[1];
  // "kloof.example", or "kloof.example:8443/studio", whose host reads like a scheme: a host typed without https://.
  if (!scheme || (!text.includes('://') && /^[^/?#@]+:\d+(?:[/?#]|$)/.test(text))) return withoutScheme(text, site);
  const http = scheme.toLowerCase() === 'http';
  if (http && !(site && privateHost(text))) {
    // A port named for plain http ("http://host:8080") is no port to offer https on.
    const meant = /^http:\/\/[^/?#]*:\d*(?:[/?#]|$)/i.test(text) ? null : checkAddress(text.replace(/^http:/i, 'https:'), site);
    const message = site
      ? 'Change http:// to https://, which browsers expect of a published site. Only an address on a private network, such as http://intranet.local, can use http://.'
      : 'Change http:// to https://, which browsers expect of a published site.';
    return refuse(message, meant?.ok ? meant.url : undefined);
  }
  if (!http && scheme.toLowerCase() !== 'https')
    return refuse(`The public URL must start with ${site ? 'https:// (or http:// on a private network)' : 'https://'}, not ${scheme}:.`);
  const prefix = http ? 'http' : 'https';
  if (!new RegExp(`^${prefix}://`, 'i').test(text)) return refuse(`Write ${prefix}:// with two slashes before the host name.`);
  const parts = new RegExp(`^${prefix}://([^/?#]*)([^?#]*)`, 'i').exec(text);
  if (!parts || !parts[1]) return refuse(NEEDS_HOST);
  const [, authority, rawPath] = parts;
  if (authority.includes('@')) return refuse('Leave the user name and password out of the public URL.');
  if (text.includes('?')) return refuse('Leave the query (the part from “?”) out of the public URL.');
  if (text.includes('#')) return refuse('Leave the “#” part out of the public URL.');
  // A port follows the last colon outside an IPv6 address ("[::1]:8080").
  const hostPort = /^(\[[^\]]*\]|[^:]*)(?::(.*))?$/.exec(authority);
  if (!hostPort) return refuse(`“${authority}” is not a host name browsers can open.`);
  const [, host, port] = hostPort;
  if (port !== undefined) {
    if (port === '') return refuse('Add the port number after “:”, or remove the “:”.');
    if (!/^\d+$/.test(port)) return refuse(`The port “${port}” is not a number.`);
    if (Number(port) < 1 || Number(port) > 65535) return refuse(`The port ${port} is not valid. Use a port from 1 to 65535.`);
    if (BLOCKED_PORTS.has(Number(port)))
      return refuse(
        `Browsers refuse to open web pages on port ${Number(port)}. Use another port, or leave it out for the usual ${http ? 80 : 443}.`
      );
  }
  const path = checkPath(rawPath);
  if (typeof path !== 'string') return path;
  let url: URL;
  try {
    url = new URL(`${prefix}://${authority}${path}`);
  } catch {
    return refuse(host ? `“${host}” is not a host name browsers can open.` : NEEDS_HOST);
  }
  // The parser takes some names DNS can't have ("exa_mple.com"); an IP address is already checked by it.
  const name = url.hostname.replace(/\.$/, '');
  if (!name.startsWith('[') && !name.split('.').every((l) => LABEL.test(l)))
    return refuse(`“${host}” is not a host name browsers can open.`);
  const normalized = url.origin + path;
  if (normalized.length > PUBLIC_URL_MAX) return refuse(`The public URL can be at most ${PUBLIC_URL_MAX} characters.`);
  return { ok: true, url: normalized };
}

/** A public URL's path as the site is built under it, without its trailing slash ("" at the root), or why it can't be. */
function checkPath(rawPath: string): string | PublicUrlCheck {
  const path = rawPath.replace(/\/+$/, '');
  const segments = path ? path.split('/').slice(1) : [];
  if (segments.includes('')) return refuse('The path of the public URL has an empty part (“//”).');
  const dots = segments.find((s) => s === '.' || s === '..');
  if (dots) return refuse(`The path of the public URL can’t have a “${dots}” part. Write the folder the site is published in.`);
  const bad = segments.find((s) => !SEGMENT.test(s));
  if (bad !== undefined) return refuse(`“${bad}” can’t be part of the public URL’s path. Use letters, numbers, “-”, “_” and “.”.`);
  // Servers, and the app's own preview, hide a folder whose name starts with "." but for .well-known, so the site would
  // never be found there.
  const hidden = segments.find((s) => s.startsWith('.') && s.toLowerCase() !== '.well-known');
  if (hidden) return refuse(`“${hidden}” can’t be part of the public URL’s path, since a folder starting with “.” is hidden.`);
  return path;
}

/** A folder typed with no address ("/handbook/"): the sub-path the site is built under, or "" for "/". */
function folderAlone(text: string): PublicUrlCheck {
  if (text.includes('?')) return refuse('Leave the query (the part from “?”) out of the public URL.');
  if (text.includes('#')) return refuse('Leave the “#” part out of the public URL.');
  const path = checkPath(text);
  return typeof path === 'string' ? { ok: true, url: path } : path;
}

/** Top-level names and suffixes used only inside a private network (RFC 6762, RFC 8375, ICANN's .internal, and common practice). */
const PRIVATE_SUFFIXES = ['local', 'internal', 'lan', 'home.arpa', 'intranet', 'corp', 'localhost'];

/**
 * Whether an http:// address's host is reached only on a private network, where a site can be served without https:
 * this computer, a private or link-local IP address, a name with no dot ("wiki"), or a name under a private suffix
 * ("intranet.local"). Read from the text alone, with no lookup. Only the host is read, so a port or a user name the
 * address can't have is still refused for what it is.
 */
function privateHost(text: string): boolean {
  const authority = /^http:\/\/([^/?#]*)/i.exec(text)?.[1];
  if (!authority) return false;
  const raw = /^(\[[^\]]*\]|[^:]*)/.exec(authority.slice(authority.lastIndexOf('@') + 1))![1];
  let host: string;
  try {
    host = new URL(`http://${raw}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host.startsWith('[')) {
    const v6 = host.slice(1, -1);
    // An IPv4 address written as IPv6 ("[::ffff:10.0.0.1]", which the parser writes "[::ffff:a00:1]").
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
    if (mapped) {
      const [hi, lo] = [parseInt(mapped[1], 16), parseInt(mapped[2], 16)];
      return privateV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
    }
    // This computer, unique local addresses (fc00::/7) and link-local ones (fe80::/10).
    return v6 === '::1' || /^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6);
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) return privateV4(v4.slice(1).map(Number));
  // A name with no dot at all; one written with the root's dot ("com.") is a full name, which may be public.
  if (!host.includes('.')) return true;
  const name = host.replace(/\.$/, '');
  return PRIVATE_SUFFIXES.some((s) => name === s || name.endsWith(`.${s}`));
}

/** This computer (127/8), private (10/8, 172.16/12, 192.168/16), link-local (169.254/16) and shared (100.64/10) IPv4 addresses. */
function privateV4([a, b]: number[]): boolean {
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/** Text with no https:// in front: an ordinary host name ("kloof.example") is offered with it added. */
function withoutScheme(text: string, site: boolean): PublicUrlCheck {
  const host = /^[^/:?#]*/.exec(text)![0];
  const meant = host.includes('.') && !text.startsWith('/') ? checkAddress(`https://${text}`, site) : null;
  if (meant?.ok) return refuse(`Start the public URL with https://, as in ${meant.url}.`, meant.url);
  return refuse(
    site
      ? 'Enter the full address, starting with https://, such as https://example.com, or only the folder the site is served from, such as /handbook.'
      : 'Enter the full address, starting with https://, such as https://example.com.'
  );
}

/**
 * The public URL the site is built from: the stored one in its normalized form, or nothing when none is set or the
 * stored one can't be used (written by hand or by an earlier version), so no page links to an address browsers
 * reject.
 */
export function publicUrl(site: Pick<SiteDoc, 'baseUrl'>): string | undefined {
  const url = siteUrl(site);
  // A folder alone names no address to link to.
  return url && !url.startsWith('/') ? url : undefined;
}

/** The site's Public URL as checkSiteUrl writes it ("https://example.com/handbook", "/handbook"), or "" when none is set or it can't be used. */
export function siteUrl(site: Pick<SiteDoc, 'baseUrl'>): string {
  if (typeof site.baseUrl !== 'string') return '';
  const check = checkSiteUrl(site.baseUrl);
  return check.ok ? check.url : '';
}

/**
 * The sub-path the site is published under, from its Public URL ("https://example.com/my-site" -> "/my-site", or
 * "/handbook" set alone), "" at the root or with none set. SvelteKit's paths.base, and the start of every link.
 */
export function siteMount(site: Pick<SiteDoc, 'baseUrl'>): string {
  const url = siteUrl(site);
  if (!url || url.startsWith('/')) return url;
  return new URL(url).pathname.replace(/\/+$/, '');
}

/** The reserved example domains (RFC 2606, RFC 6761), each with every name under it. */
const EXAMPLE_DOMAINS = ['example.com', 'example.org', 'example.net'];
/** Top-level names reserved for examples, tests and addresses that never resolve, and the local machine's own. */
const RESERVED_TLDS = ['example', 'test', 'invalid'];

/**
 * What kind of stand-in a web address's host is, when it is one: a reserved example or test domain that is nobody's
 * website (`example.com`, `studio.test`), or this computer (`localhost`, `127.0.0.1`, `[::1]`), which every visitor's
 * own computer answers instead. Null for any other host, and for text that is no http(s) address.
 */
export function placeholderHost(address: string): { host: string; kind: 'placeholder' | 'local' } | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  const tld = host.slice(host.lastIndexOf('.') + 1);
  if (tld === 'localhost' || isLoopbackHost(host)) return { host, kind: 'local' };
  if (RESERVED_TLDS.includes(tld) || EXAMPLE_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`)))
    return { host, kind: 'placeholder' };
  return null;
}

/**
 * Whether a saved public URL counts as none set (#2641): none at all, or an https:// one on a stand-in host
 * (`example.com`, `localhost`).
 */
export function publicUrlUnset(baseUrl: unknown): boolean {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) return true;
  const text = baseUrl.trim();
  // A folder alone, or an http:// address on a private network, is set on purpose for a site served there (#2916).
  const site = checkSiteUrl(text);
  if (site.ok && (site.url.startsWith('/') || site.url.startsWith('http:'))) return false;
  // One written without its https:// (by hand, or by an earlier edit) is read as the address it names.
  return !!placeholderHost(text.includes('://') ? text : `https://${text}`);
}

/** A host's address for a site as a public URL keeps it, or null when it is none a public URL can be. */
export function hostPublicUrl(address: unknown): string | null {
  if (typeof address !== 'string') return null;
  const check = checkPublicUrl(address);
  return check.ok && check.url && !publicUrlUnset(check.url) ? check.url : null;
}

/**
 * How a saved public URL stands against the address the site is published at (`live`, as hostPublicUrl gives it):
 * none set, that address however it is written, or another one, which one browsers can't use counts as too.
 */
export function publicUrlStanding(baseUrl: unknown, live: string): 'unset' | 'live' | 'other' {
  if (publicUrlUnset(baseUrl)) return 'unset';
  return publicUrl({ baseUrl: baseUrl as string }) === live ? 'live' : 'other';
}
