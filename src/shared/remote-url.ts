/**
 * The web addresses the app may open on the author's behalf, outside the project (#3273): a public website's page, as
 * the AI assistant inspects it. Only http and https, and never this computer, the local network or an address no one
 * can reach from the internet, however it is written: the address is read as browsers read it (WHATWG URL, which
 * turns 2130706433 and 0x7f.1 into 127.0.0.1), and a name is checked again for every address it resolves to
 * (main/remote-guard), since a public-looking name may point anywhere.
 */
import { BLOCKED_PORTS } from './public-url';

/** The most characters an address to open may have. */
export const REMOTE_URL_MAX = 2048;

/** An address as checked: the one to open (without its # part) and its host, or why it can't be opened. */
export type RemoteUrlCheck = { ok: true; url: string; host: string } | { ok: false; message: string };

/** Why a host on this computer or a private network is refused, as the AI and the author read it. */
export const PRIVATE_HOST_MESSAGE =
  'is on this computer or a private network, which the assistant never opens. Only public websites can be inspected.';

/** Top-level names and suffixes used only inside a private network (RFC 6762, RFC 8375, ICANN's .internal, and common practice). */
const PRIVATE_SUFFIXES = ['localhost', 'local', 'internal', 'lan', 'home.arpa', 'intranet', 'corp'];

const refuse = (message: string): RemoteUrlCheck => ({ ok: false, message });

/**
 * Check an address the app is asked to open: http or https, no user name or password, no port browsers refuse, and a
 * host that is a public name or a public IP address. A name is only judged by its spelling here: what it resolves to
 * is checked where it is opened.
 */
export function checkRemoteUrl(input: string): RemoteUrlCheck {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) return refuse('Give the full address of a public web page, starting with https://.');
  if (text.length > REMOTE_URL_MAX) return refuse(`The address can be at most ${REMOTE_URL_MAX} characters.`);
  if (/[\s\u0000-\u001f\u007f]/.test(text)) return refuse('The address can’t contain spaces or control characters.');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refuse(
      /^[a-z][a-z\d+.-]*:/i.test(text)
        ? `“${text.slice(0, 80)}” is not a web address that can be opened.`
        : 'Give the full address, starting with https://, such as https://example.com.'
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    return refuse(`Only http:// and https:// web pages can be opened, not ${url.protocol} addresses.`);
  if (url.username || url.password) return refuse('Leave the user name and password out of the address.');
  if (url.port && BLOCKED_PORTS.has(Number(url.port))) return refuse(`Browsers refuse to open web pages on port ${url.port}.`);
  const why = hostRefusal(url.hostname);
  if (why) return refuse(why);
  url.hash = '';
  return { ok: true, url: url.href, host: url.hostname };
}

/**
 * Why a host, as `URL` writes its hostname, can't be opened, or null when it may be (a public IP address, or a name
 * whose addresses are still to be checked).
 */
export function hostRefusal(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return 'The address needs a host name, such as example.com.';
  if (ipVersion(host)) return isPublicAddress(host) ? null : `${host} ${PRIVATE_HOST_MESSAGE}`;
  // A name with no dot ("wiki", "nas") is one the local network answers for.
  if (!host.includes('.') || PRIVATE_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) return `${host} ${PRIVATE_HOST_MESSAGE}`;
  return null;
}

/** 4 or 6 for an IP address (an IPv6 one with or without its brackets), else null. */
export function ipVersion(text: string): 4 | 6 | null {
  const t = text.replace(/^\[|\]$/g, '');
  if (v4Octets(t)) return 4;
  return t.includes(':') && v6Words(t) ? 6 : null;
}

/**
 * Whether an IP address can be reached from anywhere on the internet: not this computer, a private or shared
 * network, link-local, multicast, documentation, benchmarking or reserved space, in IPv4 or IPv6 (and IPv4 written
 * inside IPv6, mapped, compatible, NAT64 or 6to4, by the IPv4 address inside it). Anything that is no IP address is
 * not public.
 */
export function isPublicAddress(ip: string): boolean {
  const t = ip.trim().replace(/^\[|\]$/g, '');
  const v4 = v4Octets(t);
  if (v4) return publicV4(v4);
  const w = v6Words(t);
  if (!w) return false;
  const zeros = (from: number, to: number) => w.slice(from, to).every((x) => x === 0);
  const inner = (hi: number, lo: number) => publicV4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  // ::ffff:a.b.c.d (mapped), ::a.b.c.d (compatible, and :: and ::1 with it), ::ffff:0:a.b.c.d (SIIT).
  if (zeros(0, 5) && w[5] === 0xffff) return inner(w[6], w[7]);
  if (zeros(0, 6)) return w[6] !== 0 && inner(w[6], w[7]);
  if (zeros(0, 4) && w[4] === 0xffff && w[5] === 0) return inner(w[6], w[7]);
  // 64:ff9b::a.b.c.d, NAT64's well-known prefix; its local-use 64:ff9b:1::/48 is never public.
  if (w[0] === 0x64 && w[1] === 0xff9b) return zeros(2, 6) && inner(w[6], w[7]);
  // 2002:aabb:ccdd::/48, 6to4, carries a.b.c.d.
  if (w[0] === 0x2002) return inner(w[1], w[2]);
  // Only global unicast (2000::/3) reaches the internet; within it, IETF protocol space (2001::/23, Teredo among it),
  // documentation (2001:db8::/32, 3fff::/20) and SRv6 (5f00::/16, outside it anyway).
  if ((w[0] & 0xe000) !== 0x2000) return false;
  if (w[0] === 0x2001 && (w[1] < 0x200 || w[1] === 0xdb8)) return false;
  if (w[0] === 0x3fff && w[1] < 0x1000) return false;
  return true;
}

/** The four numbers of a dotted IPv4 address, each 0-255 in plain decimal, or null. */
function v4Octets(text: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4 and 240/4. */
function publicV4([a, b, c]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168)) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

/** The eight 16-bit words of an IPv6 address (a zone after % ignored, an IPv4 tail read as two words), or null. */
function v6Words(text: string): number[] | null {
  let t = text.toLowerCase();
  const zone = t.indexOf('%');
  if (zone >= 0) t = t.slice(0, zone);
  const tail: number[] = [];
  const dotted = /(?:^|:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(t);
  if (dotted) {
    const v4 = v4Octets(dotted[1]);
    if (!v4) return null;
    tail.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
    t = t.slice(0, t.length - dotted[1].length);
    if (t.endsWith(':') && !t.endsWith('::')) t = t.slice(0, -1);
  }
  const halves = t.split('::');
  if (halves.length > 2) return null;
  const words = (s: string) => (s ? s.split(':') : []);
  const head = words(halves[0]);
  const rest = halves.length === 2 ? words(halves[1]) : [];
  if (![...head, ...rest].every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const given = head.length + rest.length + tail.length;
  if (halves.length === 1 ? given !== 8 : given > 7) return null;
  const fill = new Array<number>(8 - given).fill(0);
  return [...head.map((g) => parseInt(g, 16)), ...fill, ...rest.map((g) => parseInt(g, 16)), ...tail];
}
