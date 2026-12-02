/**
 * Which web addresses the assistant may read (#3270): pages on the public internet, at the web's own ports. Never this
 * computer, the local network or any range set aside for something else, by the address as written or by what its name
 * resolves to.
 */
import { BlockList, isIP } from 'node:net';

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

/** Whether an IP address (as a name resolves to it, or as written) is one on the public internet. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !v4.check(ip, 'ipv4');
  // A zone ("fe80::1%en0") only ever names a local link.
  if (family !== 6 || ip.includes('%')) return false;
  if (nat64.check(ip, 'ipv6')) {
    // Written by the platform with its last two groups in hexadecimal, whichever way it was given.
    const groups = new URL(`http://[${ip}]`).hostname.slice(1, -1).split('::').at(-1)!.split(':');
    const [hi, lo] = [0, 0, ...groups.map((g) => parseInt(g || '0', 16))].slice(-2);
    return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return v6Global.check(ip, 'ipv6') && !v6Reserved.check(ip, 'ipv6');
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
