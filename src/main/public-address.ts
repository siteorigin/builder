/**
 * Whether the app may connect to an address it looked up: never this computer, the local network, or a network it is
 * joined to by a public address. Shared by the pictures the assistant downloads (remote-image.ts) and the external media
 * hosts (media-hosts/net.ts), which both connect only where the name they checked leads.
 */
import { BlockList, isIP } from 'node:net';
import os from 'node:os';
import { isLocalAddress } from './sources/protocol';

/**
 * Where proxy apps resolve every public name to ("fake IP"), to send the connection on themselves: 198.18.0.0/15, kept
 * for testing networks and used by no real ones. Refused, no image would reach anyone who runs one.
 */
export const isProxied = (address: string): boolean => /^198\.1[89]\./.test(address);

/** Whether a connection may go to `address`: never to the local network, this computer or one on a network it is joined to by a public address. */
export const isElsewhere = (address: string): boolean => {
  if (isLocalAddress(address)) return false;
  const near = new BlockList();
  for (const i of Object.values(os.networkInterfaces()).flatMap((list) => list ?? [])) {
    if (i.address === address) return false;
    const family = isIP(i.address) === 6 ? 'ipv6' : 'ipv4';
    const prefix = Number(i.cidr?.split('/')[1]);
    near.addAddress(i.address, family);
    // A route to everything (a VPN's) is no network of its own.
    if (prefix >= (family === 'ipv6' ? 48 : 8)) near.addSubnet(i.address, prefix, family);
  }
  // A proxy app's own network is the one its names resolve to.
  return isProxied(address) || !near.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
};

/** The IPv4 address an IPv4-mapped IPv6 one stands for (::ffff:a.b.c.d), or null. */
const mappedV4 = (address: string): string | null => /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1] ?? null;

/**
 * Whether a connection that carries credentials may go to `address`: never this computer, the local network, a network
 * it is joined to (unless `interfaces` is false, for an address only written, not yet connected to), or a proxy app's
 * fake address; an IPv4 address written as IPv6 is judged as the IPv4 address it is.
 */
export const mayConnect = (address: string, opts: { interfaces?: boolean } = {}): boolean => {
  const ok = (a: string) => (opts.interfaces === false ? !isLocalAddress(a) : isElsewhere(a)) && !isProxied(a);
  const v4 = mappedV4(address);
  return ok(address) && (!v4 || ok(v4));
};
