/**
 * Which web addresses the assistant may read (#3270): pages on the public internet, at the web's own ports. Never this
 * computer, the local network or any range set aside for something else, by the address as written or by what its name
 * resolves to.
 */
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

const v4 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const)
  v4.addSubnet(net, prefix, 'ipv4');
/** IPv6 addresses anyone can reach are all in 2000::/3, less the ranges in it that carry an IPv4 address or document something. */
const v6Global = new BlockList();
v6Global.addSubnet('2000::', 3, 'ipv6');
const v6Reserved = new BlockList();
for (const [net, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20]
] as const)
  v6Reserved.addSubnet(net, prefix, 'ipv6');
/** Where a network without IPv4 puts the IPv4 internet (NAT64): its last 32 bits are the address asked. */
const nat64 = new BlockList();
nat64.addSubnet('64:ff9b::', 96, 'ipv6');

/** An IPv6 address's 16 bytes. */
function bytesOf(ip: string): number[] {
  // Written by the platform in hexadecimal groups alone, whichever way it was given.
  const [head, tail] = new URL(`http://[${ip}]`).hostname
    .slice(1, -1)
    .split('::')
    .map((s) => (s ? s.split(':') : []));
  const groups = tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return groups.flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]);
}

/** Where a NAT64 address keeps the IPv4 address it asks for, by the length of the network's prefix in bytes (RFC 6052). */
const PLACES: ReadonlyArray<readonly number[]> = [
  [4, 5, 6, 7],
  [5, 6, 7, 9],
  [6, 7, 9, 10],
  [7, 9, 10, 11],
  [9, 10, 11, 12],
  [12, 13, 14, 15]
];
/** The name that only has IPv4 addresses, 192.0.0.170 and .171: an IPv6 one for it shows the prefix this network translates at (RFC 7050). */
export const NAT64_PROBE = 'ipv4only.arpa';

/** The IPv4 addresses `ip` leads to on a network whose translator answered NAT64_PROBE with `probed`. */
export function translatedBy(ip: string, probed: readonly string[]): string[] {
  if (isIP(ip) !== 6 || ip.includes('%')) return [];
  const to = bytesOf(ip);
  return probed
    .filter((p) => isIP(p) === 6 && !p.includes('%'))
    .flatMap((p) => {
      const shown = bytesOf(p);
      return PLACES.filter(
        (at) =>
          /^192\.0\.0\.17[01]$/.test(at.map((i) => shown[i]).join('.')) &&
          shown.slice(0, at[0] === 9 ? 8 : at[0]).every((v, i) => v === to[i])
      ).map((at) => at.map((i) => to[i]).join('.'));
    });
}

/** The IPv4 address an address at NAT64's own prefix asks for, or null for any other. */
const translated = (ip: string): string | null =>
  isIP(ip) === 6 && !ip.includes('%') && nat64.check(ip, 'ipv6') ? bytesOf(ip).slice(12).join('.') : null;

/** Whether an IP address (as a name resolves to it, or as written) is one on the public internet. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !v4.check(ip, 'ipv4');
  // A zone ("fe80::1%en0") only ever names a local link.
  if (family !== 6 || ip.includes('%')) return false;
  const inner = translated(ip);
  if (inner) return isPublicAddress(inner);
  return v6Global.check(ip, 'ipv6') && !v6Reserved.check(ip, 'ipv6');
}

/**
 * Whether an address is this computer's own, or on a network it is joined to: one that reads as public (as most IPv6
 * addresses do) can still be a machine beside this one, reached from inside the firewall.
 */
export function onOwnNetwork(ip: string, interfaces = networkInterfaces()): boolean {
  const family = isIP(ip);
  if (!family) return true;
  const own = new BlockList();
  for (const a of Object.values(interfaces).flatMap((list) => list ?? [])) {
    const kind = isIP(a.address) === 6 ? 'ipv6' : 'ipv4';
    const prefix = Number(a.cidr?.split('/')[1]);
    own.addAddress(a.address, kind);
    // A prefix this wide is a tunnel to everywhere, not a network beside this computer.
    if (prefix >= (kind === 'ipv6' ? 32 : 8)) own.addSubnet(a.address, prefix, kind);
  }
  const inner = translated(ip);
  return own.check(ip, family === 6 ? 'ipv6' : 'ipv4') || (!!inner && own.check(inner, 'ipv4'));
}

/** A URL's host as a name to look up, without an IPv6 address's brackets or the root's dot. */
export const hostName = (u: URL): string => u.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');

/** Names used only inside a private network or on one computer. */
const LOCAL_NAME =
  /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa|test|invalid|example|onion)$/i;

/** Whether a host name (not an IP address) is one only a private network or this computer answers: a single label included. */
export const isLocalName = (host: string): boolean => !host.includes('.') || LOCAL_NAME.test(host);

/** Why `u` is not an address the assistant reads, by the address as written, or null. */
export function addressProblem(u: URL): string | null {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Only http:// and https:// addresses can be read.';
  const host = hostName(u);
  // URL writes every spelling of an IPv4 address (decimal, octal, short) the one way.
  if (isIP(host) ? !isPublicAddress(host) : isLocalName(host))
    return 'That address is on this computer or a private network, which is never read. Only public web pages can be.';
  if (u.username || u.password) return 'An address that signs in (user:password@) cannot be read.';
  if (u.port) return 'Only addresses at the web’s own ports can be read, without a port number.';
  return null;
}
