/**
 * Which web addresses the assistant may read (#3270): pages on the public internet, at the web's own ports. Never this
 * computer, the local network or any range set aside for something else, by the address as written or by what its name
 * resolves to.
 */
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

const v4 = new BlockList();
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) v4.addSubnet(net, prefix, 'ipv4');
/** IPv6 addresses anyone can reach are all in 2000::/3, less the ranges in it that carry an IPv4 address or document something. */
const v6Global = new BlockList();
v6Global.addSubnet('2000::', 3, 'ipv6');
const v6Reserved = new BlockList();
for (const [net, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) v6Reserved.addSubnet(net, prefix, 'ipv6');
/** Where a network without IPv4 puts the IPv4 internet (NAT64): its last 32 bits are the address asked. */
const nat64 = new BlockList();
nat64.addSubnet('64:ff9b::', 96, 'ipv6');

/** The IPv4 address a NAT64 address asks for, or null for any other. */
function translated(ip: string): string | null {
  if (isIP(ip) !== 6 || ip.includes('%') || !nat64.check(ip, 'ipv6')) return null;
  // Written by the platform with its last two groups in hexadecimal, whichever way it was given.
  const groups = new URL(`http://[${ip}]`).hostname.slice(1, -1).split('::').at(-1)!.split(':');
  const [hi, lo] = [0, 0, ...groups.map((g) => parseInt(g || '0', 16))].slice(-2);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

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
const LOCAL_NAME = /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa|test|invalid|example|onion)$/i;

/** Why `u` is not an address the assistant reads, by the address as written, or null. */
export function addressProblem(u: URL): string | null {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Only http:// and https:// addresses can be read.';
  if (u.username || u.password) return 'An address that signs in (user:password@) cannot be read.';
  if (u.port) return 'Only addresses at the web’s own ports can be read, without a port number.';
  const host = hostName(u);
  // URL writes every spelling of an IPv4 address (decimal, octal, short) the one way.
  if (isIP(host) ? !isPublicAddress(host) : !host.includes('.') || LOCAL_NAME.test(host)) return 'That address is on this computer or a private network, which is never read. Only public web pages can be.';
  return null;
}
