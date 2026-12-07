/**
 * The proxy a website the AI assistant inspects reaches the network through (#3273): it resolves each host itself and
 * connects only to an address it checked, so a name on this computer or a private network, or one with any private
 * address among its answers, is never connected to at all.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { connect, createServer, Socket, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { networkInterfaces } from 'node:os';
import { startPublicProxy, type ProxyLookup, type PublicProxy } from '../../src/main/public-proxy';

/** An echo server on loopback that stands in for every public site: the proxy is told to dial it. */
let echo: Server | null = null;
let proxy: PublicProxy | null = null;

afterEach(async () => {
  await proxy?.close();
  proxy = null;
  await new Promise<void>((r) => (echo ? echo.close(() => r()) : r()));
  echo = null;
});

async function echoPort(): Promise<number> {
  echo = createServer((s) => s.pipe(s));
  await new Promise<void>((r) => echo!.listen(0, '127.0.0.1', r));
  return (echo.address() as AddressInfo).port;
}

/** A proxy whose names resolve as `names` says, every dial recorded, and each dial sent to the echo server. */
/** This computer's interfaces as the system lists them, one for each network ("81.2.69.142/24"). */
const interfacesOn = (cidrs: string[]) =>
  ({ en0: cidrs.map((cidr) => ({ address: cidr.split('/')[0], cidr })) }) as unknown as ReturnType<typeof networkInterfaces>;
/** This network's NAT64 translator, as it answers ipv4only.arpa at the well-known prefix. */
const TRANSLATOR = { 'ipv4only.arpa': ['64:ff9b::c000:aa'] };

async function start(
  names: Record<string, string[]>,
  port: number,
  opts: { networks?: string[]; unanswered?: string[]; silent?: string[] } = {}
) {
  const dials: Array<[string, number]> = [];
  const lookups: string[] = [];
  const lookup: ProxyLookup = async (host) => {
    lookups.push(host);
    const found = names[host];
    if (!found) throw new Error('ENOTFOUND');
    return found.map((address) => ({ address }));
  };
  proxy = await startPublicProxy({
    lookup,
    interfaces: interfacesOn(opts.networks ?? []),
    attemptMs: 150,
    probeMs: 200,
    connect: (ip, p) => {
      dials.push([ip, p]);
      // An address that never answers at all: a socket that is never connected.
      if (opts.silent?.includes(ip)) return new Socket();
      // An address that never answers stands in as a closed port.
      return connect({ host: '127.0.0.1', port: opts.unanswered?.includes(ip) ? 1 : port });
    }
  });
  return { dials, lookups };
}

/** Bytes from `socket` until at least `n` have arrived. */
function read(socket: Socket, n: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let got = Buffer.alloc(0);
    const on = (chunk: Buffer) => {
      got = Buffer.concat([got, chunk]);
      if (got.length >= n) {
        socket.off('data', on);
        resolve(got);
      }
    };
    socket.on('data', on);
    socket.once('error', reject);
    socket.once('close', () => resolve(got));
  });
}

/** A CONNECT request for a host by name (or an IPv4 or IPv6 address) and port. */
function request(host: string, port: number, cmd = 0x01, asName = false): Buffer {
  const p = Buffer.alloc(2);
  p.writeUInt16BE(port);
  const v4 = asName ? null : /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) return Buffer.concat([Buffer.from([0x05, cmd, 0x00, 0x01, ...v4.slice(1).map(Number)]), p]);
  if (host === '::1') return Buffer.concat([Buffer.from([0x05, cmd, 0x00, 0x04, ...new Array(15).fill(0), 1]), p]);
  return Buffer.concat([Buffer.from([0x05, cmd, 0x00, 0x03, host.length]), Buffer.from(host, 'latin1'), p]);
}

/** Open a SOCKS5 session through the proxy and ask for `host`:`port`: the reply code, and the socket. */
async function ask(
  host: string,
  port: number,
  opts: { cmd?: number; bytewise?: boolean; asName?: boolean } = {}
): Promise<{ code: number; socket: Socket }> {
  const socket = connect({ host: '127.0.0.1', port: proxy!.port });
  await new Promise<void>((r) => socket.once('connect', r));
  socket.write(Buffer.from([0x05, 0x01, 0x00]));
  const hello = await read(socket, 2);
  expect([...hello]).toEqual([0x05, 0x00]);
  const req = request(host, port, opts.cmd, opts.asName);
  if (opts.bytewise) for (const b of req) socket.write(Buffer.from([b]));
  else socket.write(req);
  const reply = await read(socket, 10);
  return { code: reply[1], socket };
}

describe('the public proxy', () => {
  it('connects a public name to the address it checked, and carries bytes both ways', async () => {
    const { dials } = await start({ 'studio.example.org': ['93.184.216.34'] }, await echoPort());
    const { code, socket } = await ask('studio.example.org', 443);
    expect(code).toBe(0x00);
    expect(dials).toEqual([['93.184.216.34', 443]]);
    socket.write('hello');
    expect((await read(socket, 5)).toString()).toBe('hello');
    socket.destroy();
  });

  it('never connects to a name that resolves to a private address, nor one with any private answer', async () => {
    const { dials } = await start(
      {
        'rebind.example.org': ['10.0.0.8'],
        'mixed.example.org': ['93.184.216.34', '127.0.0.1'],
        'v6.example.org': ['2606:4700::1', 'fd00::5']
      },
      await echoPort()
    );
    for (const host of ['rebind.example.org', 'mixed.example.org', 'v6.example.org']) {
      const { code, socket } = await ask(host, 80);
      expect(code, host).toBe(0x02);
      socket.destroy();
    }
    expect(dials).toEqual([]);
    expect(proxy!.refused().map((r) => r.host)).toEqual(['rebind.example.org', 'mixed.example.org', 'v6.example.org']);
    expect(proxy!.refused()[0].message).toContain('private network');
  });

  it('refuses private address literals and local names without looking them up', async () => {
    const { dials, lookups } = await start({}, await echoPort());
    for (const host of ['127.0.0.1', '169.254.169.254', '::1', 'localhost', 'printer.local', '10.1.2.3']) {
      const { code, socket } = await ask(host, 80);
      expect(code, host).toBe(0x02);
      socket.destroy();
    }
    expect(dials).toEqual([]);
    expect(lookups).toEqual([]);
  });

  it('never connects to a network this computer is on, public numbers or not, nor to an IPv4 address inside IPv6 on one', async () => {
    const { dials } = await start(
      {
        ...TRANSLATOR,
        'home.example.org': ['2a02:c7f:1234:5600::20'],
        'office.example.org': ['81.2.69.200'],
        'mapped.example.org': ['::ffff:81.2.69.9'],
        'near.example.org': ['81.2.70.1']
      },
      await echoPort(),
      {
        networks: ['2a02:c7f:1234:5600::7/64', '81.2.69.142/24']
      }
    );
    for (const host of ['home.example.org', 'office.example.org', 'mapped.example.org']) {
      const { code, socket } = await ask(host, 443);
      expect(code, host).toBe(0x02);
      socket.destroy();
    }
    expect(dials).toEqual([]);
    const near = await ask('near.example.org', 443);
    expect(near.code).toBe(0x00);
    near.socket.destroy();
    expect(dials).toEqual([['81.2.70.1', 443]]);
  });

  it('refuses an address written as no system would read it the same way, and tries each checked address in turn', async () => {
    const { dials, lookups } = await start({ ...TRANSLATOR, 'dual.example.org': ['2606:4700::1', '93.184.216.34'] }, await echoPort(), {
      unanswered: ['2606:4700::1']
    });
    // Read as decimal it is public; a system resolver may read it as octal, 10.0.0.1.
    const octal = await ask('012.0.0.1', 80, { asName: true });
    expect(octal.code).toBe(0x02);
    octal.socket.destroy();
    expect(lookups).toEqual([]);
    const dual = await ask('dual.example.org', 443);
    expect(lookups).toEqual(['dual.example.org', 'ipv4only.arpa']);
    expect(dual.code).toBe(0x00);
    dual.socket.destroy();
    expect(dials).toEqual([
      ['2606:4700::1', 443],
      ['93.184.216.34', 443]
    ]);
  });

  it('gives way to the next address when one never answers', async () => {
    const { dials } = await start({ ...TRANSLATOR, 'quiet.example.org': ['2606:4700::1', '93.184.216.34'] }, await echoPort(), {
      silent: ['2606:4700::1']
    });
    const started = Date.now();
    const { code, socket } = await ask('quiet.example.org', 443);
    expect(code).toBe(0x00);
    expect(Date.now() - started).toBeLessThan(2000);
    socket.destroy();
    expect(dials).toEqual([
      ['2606:4700::1', 443],
      ['93.184.216.34', 443]
    ]);
  });

  it('dials only IPv4 while this network’s translator is unknown, and refuses an IPv6 address it would take somewhere private', async () => {
    const port = await echoPort();
    const unknown = await start({ 'dual.example.org': ['2606:4700::1', '93.184.216.34'], 'v6only.example.org': ['2606:4700::2'] }, port);
    const dual = await ask('dual.example.org', 443);
    expect(dual.code).toBe(0x00);
    dual.socket.destroy();
    const v6only = await ask('v6only.example.org', 443);
    expect(v6only.code).toBe(0x04);
    v6only.socket.destroy();
    expect(unknown.dials).toEqual([['93.184.216.34', 443]]);
    await proxy!.close();
    // A translator at a prefix of this network's own: an address under it with 10.0.0.1 in its last 32 bits is that address.
    const own = await start({ 'ipv4only.arpa': ['2a00:1:2:3::c000:aa'], 'rebind.example.org': ['2a00:1:2:3::a00:1'] }, port);
    const rebind = await ask('rebind.example.org', 443);
    expect(rebind.code).toBe(0x02);
    rebind.socket.destroy();
    expect(own.dials).toEqual([]);
  });

  it('keeps a translator answer that came too late for one connection for the next', async () => {
    const port = await echoPort();
    let answer: (found: Array<{ address: string }>) => void = () => undefined;
    proxy = await startPublicProxy({
      lookup: async (host) => (host === 'ipv4only.arpa' ? new Promise((r) => (answer = r)) : [{ address: '2606:4700::1' }]),
      interfaces: interfacesOn([]),
      probeMs: 100,
      connect: () => connect({ host: '127.0.0.1', port })
    });
    const early = await ask('v6only.example.org', 443);
    expect(early.code).toBe(0x04);
    early.socket.destroy();
    answer([{ address: '64:ff9b::c000:aa' }]);
    const late = await ask('v6only.example.org', 443);
    expect(late.code).toBe(0x00);
    late.socket.destroy();
  });

  it('asks for the translator again after a lookup that failed', async () => {
    const port = await echoPort();
    let probes = 0;
    proxy = await startPublicProxy({
      lookup: async (host) =>
        host !== 'ipv4only.arpa'
          ? [{ address: '2606:4700::1' }]
          : probes++
            ? [{ address: '64:ff9b::c000:aa' }]
            : Promise.reject(new Error('SERVFAIL')),
      interfaces: interfacesOn([]),
      probeMs: 100,
      connect: () => connect({ host: '127.0.0.1', port })
    });
    const first = await ask('v6only.example.org', 443);
    expect(first.code).toBe(0x04);
    first.socket.destroy();
    const second = await ask('v6only.example.org', 443);
    expect(second.code).toBe(0x00);
    second.socket.destroy();
    expect(probes).toBe(2);
  });

  it('says a name that cannot be found is unreachable, and refuses ports browsers refuse', async () => {
    const { dials } = await start({ 'mail.example.org': ['93.184.216.34'] }, await echoPort());
    const missing = await ask('nowhere.example.org', 443);
    expect(missing.code).toBe(0x04);
    missing.socket.destroy();
    const smtp = await ask('mail.example.org', 25);
    expect(smtp.code).toBe(0x02);
    smtp.socket.destroy();
    expect(dials).toEqual([]);
  });

  it('takes a request that arrives a byte at a time, and refuses commands other than CONNECT', async () => {
    const { dials } = await start({ 'slow.example.org': ['8.8.8.8'] }, await echoPort());
    const slow = await ask('slow.example.org', 443, { bytewise: true });
    expect(slow.code).toBe(0x00);
    slow.socket.destroy();
    const bind = await ask('slow.example.org', 443, { cmd: 0x02 });
    expect(bind.code).toBe(0x07);
    bind.socket.destroy();
    expect(dials).toEqual([['8.8.8.8', 443]]);
  });

  it('refuses a client that offers no method without authentication', async () => {
    await start({}, await echoPort());
    const socket = connect({ host: '127.0.0.1', port: proxy!.port });
    await new Promise<void>((r) => socket.once('connect', r));
    socket.write(Buffer.from([0x05, 0x01, 0x02]));
    expect([...(await read(socket, 2))]).toEqual([0x05, 0xff]);
    socket.destroy();
  });

  it('ends every tunnel it holds when closed', async () => {
    await start({ 'open.example.org': ['8.8.4.4'] }, await echoPort());
    const { code, socket } = await ask('open.example.org', 443);
    expect(code).toBe(0x00);
    const closed = new Promise<void>((r) => socket.once('close', () => r()));
    await proxy!.close();
    proxy = null;
    await closed;
    expect(socket.destroyed).toBe(true);
  });
});
