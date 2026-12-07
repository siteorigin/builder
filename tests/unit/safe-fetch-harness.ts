/**
 * A safeFetch for tests (#4573): the app's own checks and limits, on a network of the test's. Names resolve as the
 * test says, and a connection pinned to an address really goes to a server of the test's on loopback, so the address
 * policy is the app's own and nothing reaches the real network. Only tests import this; nothing under src/ may
 * (safe-fetch-isolation.test.ts).
 */
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP, Socket, type AddressInfo } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createSafeFetch } from '../../src/main/safe-fetch/core';
import { createLimiter, LIMITS, type Limits } from '../../src/main/safe-fetch/limiter';
import type { SafeFetch, SafeFetchCheck } from '../../src/main/safe-fetch/types';

/** A public address (example.com's, long ago): what a test's names resolve to unless it says otherwise. */
export const PUBLIC = '93.184.216.34';

/** This computer, as the tests see it: loopback alone. */
export const LOOPBACK_ONLY: NodeJS.Dict<NetworkInterfaceInfo[]> = {
  lo0: [
    { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' },
    {
      address: '::1',
      netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      family: 'IPv6',
      mac: '00:00:00:00:00:00',
      internal: true,
      cidr: '::1/128',
      scopeid: 0
    }
  ]
};

export interface TestNetworkOptions {
  /** What each name resolves to (a missing name resolves to nothing), or how; every name to PUBLIC when unsaid. */
  resolve?: Record<string, string[]> | ((host: string) => string[] | Promise<string[]>);
  /** The loopback port a connection really goes to: one for all, or by the address and port it was pinned to. */
  port?: number | ((address: string, port: number) => number);
  interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>;
  limits?: Partial<Limits>;
  headersMs?: number;
  idleMs?: number;
  probeMs?: number;
}

export interface TestNetwork {
  fetch: SafeFetch;
  check: SafeFetchCheck;
  /** Every name looked up, in order. */
  lookups: string[];
  /** Every connection: the host asked for, the address it was pinned to, and the port. */
  dialled: Array<{ host: string; address: string; port: number }>;
  /** Every address asked for, in full, in order. */
  asked: string[];
}

export function testNetwork(opts: TestNetworkOptions = {}): TestNetwork {
  const lookups: string[] = [];
  const dialled: TestNetwork['dialled'] = [];
  const asked: string[] = [];
  const answer = async (host: string): Promise<string[]> => {
    const r = opts.resolve;
    if (!r) return [PUBLIC];
    if (typeof r === 'function') return r(host);
    return Object.hasOwn(r, host) ? r[host] : [];
  };
  const made = createSafeFetch({
    lookup: async (host) => {
      lookups.push(host);
      return (await answer(host)).map((address) => ({ address, family: isIP(address) }));
    },
    interfaces: () => opts.interfaces ?? LOOPBACK_ONLY,
    limiter: createLimiter({ ...LIMITS, ...opts.limits }),
    headersMs: opts.headersMs,
    idleMs: opts.idleMs,
    probeMs: opts.probeMs,
    request: (url, options) => {
      const host = String(options.host);
      const port = Number(options.port);
      // What the connection would dial: the address as written, or the first the fetch's own lookup hands over.
      let address = host;
      if (!isIP(host))
        options.lookup!(host, { all: true }, (err, list) => {
          if (err) throw err;
          address = (list as unknown as Array<{ address: string }>)[0].address;
        });
      dialled.push({ host, address, port });
      asked.push(url.href);
      // A test with no server of its own expects no connection: one made anyway is refused here, never sent to a port
      // on this computer that something else may be listening on.
      if (opts.port === undefined)
        return httpRequest({
          ...options,
          // No agent, so the connection is the one made here; plain http, so an https address is no different.
          agent: undefined,
          protocol: 'http:',
          host: '127.0.0.1',
          lookup: undefined,
          createConnection: () => {
            const socket = new Socket();
            process.nextTick(() =>
              socket.destroy(Object.assign(new Error('No test server for this connection'), { code: 'ECONNREFUSED' }))
            );
            return socket;
          }
        });
      const to = typeof opts.port === 'function' ? opts.port(address, port) : opts.port;
      // Plain http to the test's server on loopback, whatever the scheme, so no address is ever asked of its real host.
      // The address asked goes with it, for a server that answers by it (cannedWeb).
      return httpRequest({
        ...options,
        protocol: 'http:',
        host: '127.0.0.1',
        port: to,
        lookup: undefined,
        headers: { ...options.headers, [ASKED]: url.href }
      });
    }
  });
  return { fetch: made.fetch, check: made.check, lookups, dialled, asked };
}

/** The header a test server reads the address asked for by. */
export const ASKED = 'x-harness-asked';

/**
 * A web of canned replies, each by the whole address asked (scheme, host, port, path and query), or `*` for any other
 * address: every name public unless `opts.resolve` says otherwise, every connection to one server on loopback, and an
 * address with no reply a connection that is cut.
 */
export async function cannedWeb(
  replies: Record<string, () => Response>,
  opts: Omit<TestNetworkOptions, 'port'> = {}
): Promise<TestNetwork & { server: TestServer }> {
  const server = await serve((req, res) => {
    const reply = replies[String(req.headers[ASKED])] ?? replies['*'];
    // An address with no reply is a server that hangs up.
    if (!reply) return void req.socket.destroy();
    const r = reply();
    res.writeHead(r.status, Object.fromEntries(r.headers));
    if (!r.body) return void res.end();
    pipeline(Readable.fromWeb(r.body as import('node:stream/web').ReadableStream), res).catch(() => res.destroy());
  });
  servers.add(server);
  return { ...testNetwork({ ...opts, port: server.port }), server };
}

const servers = new Set<TestServer>();
/** Close every server cannedWeb started. */
export async function closeCannedWebs(): Promise<void> {
  const all = [...servers];
  servers.clear();
  await Promise.all(all.map((s) => s.close()));
}

export interface TestServer {
  port: number;
  /** Every request, by path and query, with its headers. */
  requests: Array<{ url: string; headers: IncomingMessage['headers'] }>;
  close(): Promise<void>;
}

/** A server on loopback answering with `handle`. */
export async function serve(handle: (req: IncomingMessage, res: ServerResponse) => void): Promise<TestServer> {
  const requests: TestServer['requests'] = [];
  const server: Server = createServer((req, res) => {
    requests.push({ url: req.url ?? '', headers: req.headers });
    handle(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  };
}
