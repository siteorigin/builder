/**
 * The only way out to the network for a website the AI assistant inspects (#3273): a SOCKS5 proxy on this computer's
 * loopback, set as the hidden window's proxy, that opens connections to public addresses only. Chromium sends a SOCKS5
 * proxy each host by its name, unresolved, so the proxy resolves it itself, refuses the connection when any address
 * the name has is on this computer or a private network, by the rules fetch_web_page reads by (main/web-page/address,
 * #3270), its network's NAT64 translator included, and connects to an address it checked: no
 * name can resolve one way when checked and another when connected to, and a page's request to a private address is
 * refused before anything is sent to it. Chromium speaks HTTP, TLS and the rest through the connection as it would to
 * the site, so the page renders as it would in a browser.
 */
import { createServer, isIP, connect as netConnect, type Server, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { lookup as dnsLookup } from 'node:dns/promises';
import { hostRefusal, ipVersion, PRIVATE_HOST_MESSAGE } from '@shared/remote-url';
import { BLOCKED_PORTS } from '@shared/public-url';
import { isPublicAddress, NAT64_PROBE, onOwnNetwork, translatedBy } from './web-page/address';

/** What a host name resolves to, as the system says: every address. */
export type ProxyLookup = (host: string) => Promise<Array<{ address: string }>>;
const systemLookup: ProxyLookup = (host) => dnsLookup(host, { all: true, verbatim: true });

export interface PublicProxyOptions {
  lookup?: ProxyLookup;
  /** Whether an address may be connected to: a public one, on none of this computer's networks, unless a test says otherwise. */
  allow?: (ip: string) => boolean;
  /** This computer's network interfaces (as the system lists them, unless a test says otherwise): their networks are never connected to. */
  interfaces?: ReturnType<typeof networkInterfaces>;
  /** How long this network's NAT64 translator is waited for, once, when a name has an IPv6 address. */
  probeMs?: number;
  /** How a checked address is connected to (tests count the connections). */
  connect?: (ip: string, port: number) => Socket;
  /** The most connections open at once, and in all, before more are refused. */
  maxOpen?: number;
  maxTotal?: number;
  /** How long a client gets to say where it is going, and a lookup and connection to finish. */
  timeoutMs?: number;
  /** How long one of a name's addresses gets to answer before the next is tried (the last gets what time is left). */
  attemptMs?: number;
}

/** A host the proxy would not connect to, and why, as the AI is told. */
export interface ProxyRefusal {
  host: string;
  message: string;
}

export interface PublicProxy {
  /** The loopback port it listens on: `socks5://127.0.0.1:<port>`. */
  port: number;
  /** The hosts it refused, in order, each once (the first few). */
  refused(): ProxyRefusal[];
  /** Why it refused `host`, if it did, however many others it refused. */
  refusal(host: string): string | null;
  /** Stop listening and end every connection it holds. */
  close(): Promise<void>;
}

/** The most refusals kept for the AI's notes. */
const MAX_REFUSALS = 20;

/** SOCKS5 replies (RFC 1928). */
const REPLY = { ok: 0x00, failure: 0x01, notAllowed: 0x02, unreachable: 0x04, refused: 0x05, command: 0x07, addressType: 0x08 } as const;

class Refused extends Error {
  constructor(
    readonly code: number,
    message: string
  ) {
    super(message);
  }
}

/** Start a proxy that connects to public addresses only, on 127.0.0.1 at a free port. */
export async function startPublicProxy(opts: PublicProxyOptions = {}): Promise<PublicProxy> {
  const lookup = opts.lookup ?? systemLookup;
  // Public, and not on a network this computer is on: an address of its own, or of the network it shares with others
  // (a globally numbered IPv6 network at home, say), is public by its number and still the author's.
  const interfaces = opts.interfaces ?? networkInterfaces();
  const allow = opts.allow ?? ((ip: string) => isPublicAddress(ip) && !onOwnNetwork(ip, interfaces));
  /**
   * Where this network's translator puts the IPv4 internet (RFC 7050): an IPv6 address can be an IPv4 one through it, a
   * private one included. No answer, or none in time, leaves that unknown for the connection waiting; an answer that
   * comes later is kept for the next, and a lookup that failed is asked again.
   */
  let translator: string[] | null = null;
  let probing: Promise<void> | null = null;
  const translators = async (): Promise<string[]> => {
    if (translator) return translator;
    probing ??= lookup(NAT64_PROBE).then(
      (found) => void (translator = found.map((a) => a.address)),
      () => void (probing = null)
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A wait that never holds the process open, the proxy closed or not.
    await Promise.race([probing, new Promise<void>((done) => (timer = setTimeout(done, opts.probeMs ?? 3000)).unref())]);
    clearTimeout(timer);
    return translator ?? [];
  };
  const connect = opts.connect ?? ((ip, port) => netConnect({ host: ip, port }));
  const maxOpen = opts.maxOpen ?? 48;
  const maxTotal = opts.maxTotal ?? 400;
  const timeoutMs = opts.timeoutMs ?? 15000;
  const sockets = new Set<Socket>();
  const refusals: ProxyRefusal[] = [];
  /** Every host refused and why, for the window to tell the page's own refusal from its files'. */
  const refusedHosts = new Map<string, string>();
  const attemptMs = opts.attemptMs ?? 3000;
  let total = 0;
  let closed = false;
  const refuse = (host: string, message: string) => {
    if (!refusedHosts.has(host)) refusedHosts.set(host, message);
    if (refusals.length < MAX_REFUSALS && !refusals.some((r) => r.host === host)) refusals.push({ host, message });
  };

  /** The addresses to connect to for `host` (a name, or an IP address as sent), each checked, or why there are none. */
  const resolve = async (host: string, literal: boolean): Promise<string[]> => {
    let ips: string[];
    if (literal || ipVersion(host)) {
      const ip = host.replace(/^\[|\]$/g, '');
      // Only an address Node reads exactly as it was checked (never "012.0.0.1", which a system resolver may read as octal).
      if (!isIP(ip) || !allow(ip)) throw new Refused(REPLY.notAllowed, `${ip} ${PRIVATE_HOST_MESSAGE}`);
      ips = [ip];
    } else {
      const spelled = hostRefusal(host);
      if (spelled) throw new Refused(REPLY.notAllowed, spelled);
      const found = await lookup(host.replace(/\.$/, '')).catch(() => null);
      if (!found?.length) throw new Refused(REPLY.unreachable, `${host} could not be found.`);
      if (found.some((a) => !isIP(a.address))) throw new Refused(REPLY.notAllowed, `${host} ${PRIVATE_HOST_MESSAGE}`);
      ips = [...new Set(found.map((a) => a.address))];
    }
    // Every address must be public, and every IPv4 one it reaches through this network's translator: one that is not is
    // where a later connection could be sent. While the translator is unknown, only IPv4 is dialled.
    const probed = ips.some((ip) => isIP(ip) === 6) ? await translators() : [];
    if (!ips.every((ip) => [ip, ...translatedBy(ip, probed)].every(allow)))
      throw new Refused(REPLY.notAllowed, `${host} ${PRIVATE_HOST_MESSAGE}`);
    const dialled = probed.length ? ips : ips.filter((ip) => isIP(ip) === 4);
    if (!dialled.length) throw new Refused(REPLY.unreachable, `${host} could not be checked as public from this network.`);
    return dialled;
  };

  /** A connection to the first of `ips` that answers on `port`, trying each in turn. */
  const dial = async (ips: string[], port: number, gone: () => boolean, trying: (s: Socket) => void): Promise<Socket> => {
    let last: unknown = null;
    for (const [i, ip] of ips.entries()) {
      if (gone()) break;
      const up = connect(ip, port);
      trying(up);
      try {
        // One that never answers gives way to the next in time; the last waits as long as the connection may.
        await new Promise<void>((resolved, rejected) => {
          const timer = i < ips.length - 1 ? setTimeout(() => rejected(new Error('No answer.')), attemptMs) : undefined;
          const settle = (f: (e?: unknown) => void) => (e?: unknown) => {
            clearTimeout(timer);
            f(e);
          };
          up.once(
            'connect',
            settle(() => resolved())
          );
          up.once('error', settle(rejected));
          up.once(
            'close',
            settle(() => rejected(new Error('Closed.')))
          );
        });
        return up;
      } catch (e) {
        up.destroy();
        last = e;
      }
    }
    throw last ?? new Error('Closed.');
  };

  const serve = (client: Socket) => {
    sockets.add(client);
    total++;
    let buffer = Buffer.alloc(0);
    let stage: 'greeting' | 'request' | 'busy' = 'greeting';
    let upstream: Socket | null = null;
    const end = () => {
      client.destroy();
      upstream?.destroy();
    };
    const timer = setTimeout(end, timeoutMs);
    client.on('close', () => {
      clearTimeout(timer);
      sockets.delete(client);
      upstream?.destroy();
    });
    client.on('error', end);
    if (closed || sockets.size > maxOpen || total > maxTotal) return end();
    const reply = (code: number) => client.write(Buffer.from([0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
    const onData = async (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const methods = buffer[1];
        if (buffer[0] !== 0x05) return end();
        if (buffer.length < 2 + methods) return;
        const offered = buffer.subarray(2, 2 + methods);
        buffer = buffer.subarray(2 + methods);
        // No authentication is all it takes, and all it offers.
        if (!offered.includes(0x00)) {
          client.end(Buffer.from([0x05, 0xff]));
          return;
        }
        client.write(Buffer.from([0x05, 0x00]));
        stage = 'request';
      }
      if (stage !== 'request') return;
      const target = parseRequest(buffer);
      if (target === 'more') return;
      stage = 'busy';
      client.off('data', listener);
      client.pause();
      if (target === 'bad') {
        reply(REPLY.failure);
        return end();
      }
      if ('code' in target) {
        reply(target.code);
        return end();
      }
      try {
        if (BLOCKED_PORTS.has(target.port)) throw new Refused(REPLY.notAllowed, `Port ${target.port} is not opened.`);
        const ips = await resolve(target.host, target.literal);
        if (closed || client.destroyed) return end();
        // The connection being tried is the one ended if the client goes or time runs out meanwhile.
        const up = await dial(
          ips,
          target.port,
          () => closed || client.destroyed,
          (s) => (upstream = s)
        );
        if (closed || client.destroyed) return end();
        clearTimeout(timer);
        up.on('error', end);
        up.on('close', () => client.destroy());
        reply(REPLY.ok);
        const rest = buffer.subarray(target.length);
        if (rest.length) up.write(rest);
        client.pipe(up);
        up.pipe(client);
        client.resume();
      } catch (e) {
        if (e instanceof Refused) {
          if (e.code === REPLY.notAllowed) refuse(target.host, e.message);
          reply(e.code);
        } else reply(REPLY.refused);
        end();
      }
    };
    const listener = (chunk: Buffer) => void onData(chunk);
    client.on('data', listener);
  };

  const server: Server = createServer(serve);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  return {
    port,
    refused: () => refusals.map((r) => ({ ...r })),
    refusal: (host) => refusedHosts.get(host) ?? null,
    close: async () => {
      closed = true;
      for (const s of sockets) s.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

/** A CONNECT request's target and its length in bytes; 'more' until it has all arrived; a reply code for any other request. */
function parseRequest(b: Buffer): { host: string; port: number; literal: boolean; length: number } | { code: number } | 'more' | 'bad' {
  if (b.length < 4) return 'more';
  if (b[0] !== 0x05 || b[2] !== 0x00) return 'bad';
  if (b[1] !== 0x01) return { code: REPLY.command };
  const type = b[3];
  let host: string;
  let at: number;
  if (type === 0x01) {
    if (b.length < 10) return 'more';
    host = [...b.subarray(4, 8)].join('.');
    at = 8;
  } else if (type === 0x03) {
    if (b.length < 5) return 'more';
    const n = b[4];
    if (b.length < 5 + n + 2) return 'more';
    host = b
      .subarray(5, 5 + n)
      .toString('latin1')
      .toLowerCase();
    at = 5 + n;
    if (!host || !/^[a-z0-9._:\[\]-]+$/.test(host)) return { code: REPLY.notAllowed };
  } else if (type === 0x04) {
    if (b.length < 22) return 'more';
    const words: string[] = [];
    for (let i = 0; i < 8; i++) words.push(b.readUInt16BE(4 + i * 2).toString(16));
    host = words.join(':');
    at = 20;
  } else return { code: REPLY.addressType };
  return { host, port: b.readUInt16BE(at), literal: type !== 0x03, length: at + 2 };
}
