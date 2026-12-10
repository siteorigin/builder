/** Reading a public web page for the assistant (#3270): what of it is read, and which addresses never are. */
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addressProblem, isPublicAddress, onOwnNetwork, translatedBy } from '../../src/main/web-page/address';
import { extractWebPage } from '../../src/main/web-page/extract';
import { fetchPage } from '../../src/main/web-page/fetch';
import { addressesIn, createWebPageHost } from '../../src/main/web-page/host';
import { inProcessParser } from './web-page-parser';
import { PUBLIC, testNetwork } from './safe-fetch-harness';

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

/** A site on this computer, read as though it were public: every name leads to a public address, and that to it. */
async function serve(handler: RequestListener) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const lookup = vi.fn(async (_host: string) => [PUBLIC]);
  const net = testNetwork({ resolve: (host) => lookup(host), port });
  return { port, lookup, net, safeFetch: net.fetch };
}
/** The site at `port`, with names resolving as `resolve` says. */
const resolving = (port: number, resolve: (host: string) => string[] | Promise<string[]>, probeMs?: number) => ({
  safeFetch: testNetwork({ resolve, port, probeMs }).fetch
});
const html =
  (body: string, headers: Record<string, string> = {}): RequestListener =>
  (_req, res) =>
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);

const PAGE = `<!doctype html><html lang="en-GB"><head>
  <title>Riverside &amp; Co</title><meta name="description" content="Boats  for hire"><meta property="og:title" content="Riverside"><meta property="og:image" content="/share.jpg">
  <link rel="canonical" href="/"><link rel="stylesheet" href="css/site.css"><link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet">
  <style>body{font-family:"Inter", sans-serif}</style><script>var a = "<h1>No</h1>";</script></head>
  <body><nav><ul><li><a href="/">Home</a><li><a href="about/">About us</a></ul></nav>
  <main><h1>Boats <em>by the</em> day</h1><p>Open all&nbsp;year.<br>Call <a href="tel:+441234">01234</a></p>
  <a href="../hire?boat=2#prices"><img src="data:image/gif;base64,AA" data-src="/img/boat.jpg" alt="A red boat"></a>
  <ul><li>Rowing<li>Sailing</ul><table><tr><td>Day<td>£40</table><a href="javascript:alert(1)">x</a><a href="#top">Top</a></main></body></html>`;

describe('what a page says', () => {
  it('reads its details, headings, links, pictures, style hints and words, with every address made absolute', () => {
    const p = extractWebPage(PAGE, 'https://river.test/en/');
    expect(p).toMatchObject({
      title: 'Riverside & Co',
      description: 'Boats for hire',
      language: 'en-GB',
      canonical: 'https://river.test/',
      openGraph: { 'og:title': 'Riverside', 'og:image': 'https://river.test/share.jpg' }
    });
    expect(p.headings).toEqual([{ level: 1, text: 'Boats by the day' }]);
    expect(p.navigation).toEqual([
      { text: 'Home', href: 'https://river.test/' },
      { text: 'About us', href: 'https://river.test/en/about/' }
    ]);
    expect(p.links).toEqual([
      { text: '01234', href: 'tel:+441234' },
      { text: 'A red boat', href: 'https://river.test/hire?boat=2#prices' }
    ]);
    expect(p.images).toEqual([{ src: 'https://river.test/img/boat.jpg', alt: 'A red boat' }]);
    expect(p.stylesheets).toEqual(['https://river.test/en/css/site.css', 'https://fonts.googleapis.com/css2?family=Inter']);
    expect(p.fonts).toEqual(['https://fonts.googleapis.com/css2?family=Inter', '"Inter", sans-serif']);
    expect(p.text).toBe('# Boats by the day\nOpen all year.\nCall 01234\n- Rowing\n- Sailing\nDay | £40\nxTop');
  });

  it('resolves against the first <base>, and leaves out what a template or drawing holds', () => {
    const p = extractWebPage(
      '<base href="https://cdn.test/a/"><base href="/no/"><template><template></template><a href="/draft">Draft</a><h2>Hidden</h2></template><svg><title>Icon</title></svg><svg/><a href="b">B</a>',
      'https://river.test/'
    );
    expect(p.links).toEqual([{ text: 'B', href: 'https://cdn.test/a/b' }]);
    expect(p).toMatchObject({ headings: [], title: '', text: 'B' });
  });

  it('keeps what a template holds inside it: its links, its <base> and a link it would have closed', () => {
    const inner = extractWebPage('<a href="/about">About<template><a href="/draft">Draft</a></template></a>', 'https://river.test/');
    expect(inner.links).toEqual([{ text: 'About', href: 'https://river.test/about' }]);
    expect(
      extractWebPage(
        '<div><template></div><template></template><base href="/draft/"></template><a href="about">A</a></div>',
        'https://river.test/'
      ).links
    ).toEqual([{ text: 'A', href: 'https://river.test/about' }]);
  });

  it('takes an element that says it is navigation as one, and pictures and labels as a link’s words', () => {
    const p = extractWebPage(
      '<div role="navigation"><a href="/a">About</a></div><a href="/b" aria-label="Basket"><svg></svg></a>',
      'https://river.test/'
    );
    expect(p).toMatchObject({ navigation: [{ text: 'About' }], links: [{ text: 'Basket' }], text: '' });
    expect(extractWebPage('<a role="navigation" href="/a">Menu</a>', 'https://river.test/')).toMatchObject({
      navigation: [{ text: 'Menu' }],
      links: []
    });
  });

  it('keeps reading past damaged markup, and cuts a very long page short', () => {
    expect(extractWebPage('<h2>One<p>2 < 3</h2></div><p title="x>Lost', 'https://a.test/').headings).toEqual([
      { level: 2, text: 'One 2 < 3' }
    ]);
    const long = extractWebPage(`<p>${'word '.repeat(60_000)}</p>`, 'https://a.test/');
    expect(long.cutShort).toBe(true);
    expect(long.text.length).toBe(200_000);
    expect(long.text.startsWith('word word')).toBe(true);
  });

  it.each([
    ['open elements', '<div><b>', true],
    ['cells', '<td>x', true],
    ['headings', '<h1>x', true],
    ['unmatched end tags', '<i>x</u>', true],
    ['links in a heading', '<h1><a href=/x>x<br></a>', true],
    ['links', '<a href=/x>y', true],
    ['raw elements', '<style>a', false],
    ['comments', '<!--', false],
    ['lone brackets', '< ', true]
  ] as const)(
    'reads a page of nothing but %s in one pass',
    (_what, piece, ends) => {
      const started = performance.now();
      const page = extractWebPage(`${piece.repeat(Math.floor((4 * 1024 * 1024) / piece.length))}<img src="/last.jpg">`, 'https://a.test/');
      // A scan that went back over the page would take minutes: the bound leaves room for a busy computer.
      expect(performance.now() - started).toBeLessThan(10_000);
      // Read to its end, unless what it opens hides the rest.
      expect(page.images).toHaveLength(ends ? 1 : 0);
    },
    30_000
  );
});

describe('which addresses are read', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '198.18.0.1',
    '::',
    '::1',
    'fe80::1',
    'fe80::1%en0',
    'fd00::1',
    '::ffff:10.0.0.1',
    '::ffff:8.8.8.8',
    '64:ff9b::10.0.0.1',
    '64:ff9b::7f00:1',
    '64:ff9b::1',
    '2002:7f00:1::',
    '2001::1',
    'ff02::1',
    'nonsense'
  ])('%s is not public', (ip) => expect(isPublicAddress(ip)).toBe(false));
  it.each(['8.8.8.8', '172.32.0.1', '2606:4700::1111', '64:ff9b::8.8.8.8'])('%s is public', (ip) => expect(isPublicAddress(ip)).toBe(true));

  it('takes an address of this computer, or of a network it is joined to, for private', () => {
    const card = { address: '2606:4700:10::5', cidr: '2606:4700:10::5/64' } as never;
    const wide = { address: '8.8.8.8', cidr: '8.8.8.8/0' } as never;
    expect(
      ['2606:4700:10::5', '2606:4700:10::99', '8.8.8.8', '2606:4700:11::1', '1.1.1.1'].map((ip) =>
        onOwnNetwork(ip, { en0: [card], utun: [wide] })
      )
    ).toEqual([true, true, true, false, false]);
    // And where a NAT64 address leads: a public-looking network this computer is on.
    const office = { address: '93.184.216.2', cidr: '93.184.216.0/24' } as never;
    expect(
      ['93.184.216.9', '64:ff9b::93.184.216.9', '64:ff9b::5db8:d809', '64:ff9b::8.8.8.8'].map((ip) => onOwnNetwork(ip, { en0: [office] }))
    ).toEqual([true, true, true, false]);
  });

  it.each([
    'http://localhost/',
    'http://localhost./',
    'http://app.localhost/',
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://0177.0.0.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://router/',
    'http://nas.local/',
    'http://wiki.internal/',
    'https://user:pw@acme.com/',
    'https://acme.com:8443/',
    'ftp://acme.com/',
    'file:///etc/passwd'
  ])('%s is refused as written', (url) => expect(addressProblem(new URL(url))).toBeTruthy());
  it('refuses a local or private address as local first, whatever its port or sign-in', () => {
    for (const url of ['http://localhost:3000', 'http://192.168.1.1:8080', 'http://user:pw@localhost:3000'])
      expect(addressProblem(new URL(url))).toMatch(/on this computer or a private network/);
    expect(addressProblem(new URL('https://acme.com:8443/'))).toMatch(/port number/);
    expect(addressProblem(new URL('https://user:pw@acme.com/'))).toMatch(/signs in/);
  });
  it('takes a public page', () => expect(addressProblem(new URL('https://acme.com/about?x=1'))).toBeNull());

  it('refuses a name that leads anywhere private, whatever else it leads to, and asks nothing there', async () => {
    const asked = vi.fn();
    const site = await serve((_q, res) => (asked(), res.end('secret')));
    const found = ['93.184.216.34', '127.0.0.1'];
    for (const all of [found, [...found].reverse()])
      await expect(
        fetchPage(
          'http://rebind.test.com/',
          resolving(site.port, () => all)
        )
      ).rejects.toMatchObject({
        kind: 'refused'
      });
    expect(asked).not.toHaveBeenCalled();
  });

  it('refuses a private address reached through the network’s own IPv4 translator', async () => {
    // The translator's prefix, /96 then /64, as it answers for the name that only has IPv4 addresses.
    for (const [probe, inside, outside] of [
      ['2606:4700:64::c000:aa', '2606:4700:64::a00:1', '2606:4700:64::808:808'],
      ['2606:4700:64:0:c0:0:aa00:0', '2606:4700:64:0:a:0:100:0', '2606:4700:64:0:8:808:800:0']
    ]) {
      expect(translatedBy(inside, [probe])).toEqual(['10.0.0.1']);
      expect(translatedBy(outside, [probe])).toEqual(['8.8.8.8']);
      expect(translatedBy('2606:4700:99::a00:1', [probe])).toEqual([]);
      const net = testNetwork({ resolve: (host) => [host === 'ipv4only.arpa' ? probe : inside] });
      await expect(fetchPage('http://nat.test.com/', { safeFetch: net.fetch, timeoutMs: 3000 })).rejects.toMatchObject({ kind: 'refused' });
      expect(net.lookups).toContain('ipv4only.arpa');
    }
  });

  it('dials IPv4 alone while the network’s translator is unknown, and nothing where there is none', async () => {
    const site = await serve(html('<p>Hi</p>'));
    const v6 = '2606:4700:64::a00:1';
    for (const probe of [async () => [], () => Promise.reject(new Error('SERVFAIL')), () => new Promise<never>(() => undefined)]) {
      const net = testNetwork({ port: site.port, probeMs: 50, resolve: (host) => (host === 'ipv4only.arpa' ? probe() : [v6, PUBLIC]) });
      expect((await fetchPage('http://acme.com/', { safeFetch: net.fetch })).body).toContain('Hi');
      expect(net.dialled.map((d) => d.address)).toEqual([PUBLIC]);
      const answering = (found: string[]) => resolving(site.port, (host) => (host === 'ipv4only.arpa' ? probe() : found), 50);
      await expect(fetchPage('http://acme.com/', answering([v6]))).rejects.toMatchObject({
        kind: 'failed',
        message: expect.stringContaining('could not be checked')
      });
    }
  });

  it('refuses a redirect to a private address or another scheme', async () => {
    for (const location of ['http://127.0.0.1/admin', 'http://169.254.169.254/latest/', 'file:///etc/passwd']) {
      const paths: string[] = [];
      const site = await serve((req, res) => (paths.push(req.url!), res.writeHead(302, { location }).end()));
      await expect(fetchPage('http://acme.com/', site)).rejects.toMatchObject({ kind: 'refused' });
      expect(paths).toEqual(['/']);
    }
  });

  it('refuses a redirect to a name that leads somewhere private', async () => {
    const hosts: string[] = [];
    const site = await serve(
      (req, res) => (hosts.push(req.headers.host!), res.writeHead(302, { location: 'http://inside.acme.com/' }).end())
    );
    const resolve = (host: string) => [host === 'acme.com' ? PUBLIC : '10.0.0.8'];
    await expect(fetchPage('http://acme.com/', resolving(site.port, resolve))).rejects.toMatchObject({
      kind: 'refused'
    });
    expect(hosts).toEqual(['acme.com']);
  });

  it('dials the address it checked, resolving each hop once', async () => {
    const hosts: string[] = [];
    const site = await serve((req, res) => {
      hosts.push(req.headers.host!);
      if (req.url === '/') res.writeHead(301, { location: 'http://www.acme.com/home' }).end();
      else html('<title>Home</title>')(req, res);
    });
    expect(await fetchPage('http://acme.com/', site)).toMatchObject({ url: 'http://www.acme.com/home', status: 200, type: 'html' });
    expect(hosts).toEqual(['acme.com', 'www.acme.com']);
    expect(site.lookup.mock.calls.map(([h]) => h)).toEqual(['acme.com', 'www.acme.com']);
  });
});

describe('fetching', () => {
  it.each([
    ['gzip', gzipSync],
    ['br', brotliCompressSync]
  ] as const)('reads a page sent as %s, and no more of one than a page may be', async (encoding, pack) => {
    const body = (n: number) => pack(Buffer.from(`<p>${'a'.repeat(n)}</p>`));
    const site = await serve((req, res) =>
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': encoding }).end(body(req.url === '/' ? 10 : 1_000_000))
    );
    expect((await fetchPage('http://acme.com/', { ...site, maxBytes: 5000 })).body).toBe('<p>aaaaaaaaaa</p>');
    expect(body(1_000_000).length).toBeLessThan(5000);
    await expect(fetchPage('http://acme.com/bomb', { ...site, maxBytes: 5000 })).rejects.toThrow(/larger than/);
  });

  it('counts what is sent as well as what it unpacks to', async () => {
    // Empty blocks unpack to nothing, however many are sent.
    const empty = Buffer.concat([gzipSync('').subarray(0, 10), ...Array.from({ length: 4000 }, () => Buffer.from([0, 0, 0, 0xff, 0xff]))]);
    const site = await serve((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
      res.write(empty.subarray(0, 4000));
      res.end(empty.subarray(4000));
    });
    await expect(fetchPage('http://acme.com/', { ...site, maxBytes: 5000 })).rejects.toThrow(/larger than/);
  });

  it('ends when a server switches to another protocol instead of answering', async () => {
    const site = await serve(() => undefined);
    const server = servers.at(-1)!;
    server.removeAllListeners('request');
    server.on('connection', (socket) =>
      socket.once('data', () => socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n'))
    );
    await expect(fetchPage('http://acme.com/', { ...site, timeoutMs: 5000 })).rejects.toMatchObject({
      kind: 'failed',
      message: expect.stringMatching(/connection failed/)
    });
  });

  it('stops an oversized page with no length said', async () => {
    const site = await serve((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      for (let i = 0; i < 20; i++) res.write('x'.repeat(1000));
      res.end();
    });
    await expect(fetchPage('http://acme.com/', { ...site, maxBytes: 5000 })).rejects.toMatchObject({
      kind: 'failed',
      message: expect.stringMatching(/larger than/),
      // Named as safeFetch named it, for a caller that words it for the author (Import, #5395).
      code: 'too-large'
    });
  });

  it('reads the encoding a page says it is in', async () => {
    const latin = Buffer.from('<meta charset="windows-1252"><p>caf\xe9</p>', 'latin1');
    const site = await serve((_q, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(latin));
    expect((await fetchPage('http://acme.com/', site)).body).toContain('café');
    const utf16 = await serve((_q, res) =>
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-16le' }).end(Buffer.from('<p>Café</p>', 'utf16le'))
    );
    expect((await fetchPage('http://acme.com/', utf16)).body).toBe('<p>Café</p>');
    const commented = await serve((_q, res) =>
      res.writeHead(200, { 'content-type': 'text/html' }).end('<!-- <meta charset=windows-1252> --><meta charset=utf-8><p>Café</p>')
    );
    expect((await fetchPage('http://acme.com/', commented)).body).toContain('Café');
  });

  it('says so of a file that is no page, by its type or its bytes', async () => {
    const pdf = await serve(html('%PDF', { 'content-type': 'application/pdf' }));
    await expect(fetchPage('http://acme.com/a.pdf', pdf)).rejects.toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('application/pdf')
    });
    const bogus = await serve(html('PK\u0000\u0001', { 'content-type': 'text/html; charset=utf16le' }));
    await expect(fetchPage('http://acme.com/', bogus)).rejects.toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('binary')
    });
    const mislabelled = await serve(html('PK\u0000\u0001'));
    await expect(fetchPage('http://acme.com/', mislabelled)).rejects.toMatchObject({
      kind: 'failed',
      message: expect.stringContaining('binary')
    });
  });

  it('gives up at one deadline on a site that drips, or a name that never resolves', async () => {
    let drip: NodeJS.Timeout | undefined;
    const closed = vi.fn();
    const site = await serve((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      drip = setInterval(() => res.write('a'), 20);
      res.on('close', () => (clearInterval(drip), closed()));
    });
    await expect(fetchPage('http://acme.com/', { ...site, timeoutMs: 200 })).rejects.toMatchObject({
      kind: 'failed',
      message: expect.stringMatching(/too long/)
    });
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    // One deadline for the whole way, however many redirects each take a little of it.
    const slow = await serve(
      (req, res) => void setTimeout(() => res.writeHead(302, { location: `/${Number(req.url!.slice(1) || 0) + 1}` }).end(), 100)
    );
    await expect(fetchPage('http://acme.com/', { ...slow, timeoutMs: 250 })).rejects.toMatchObject({
      message: expect.stringMatching(/too long/)
    });
    await expect(
      fetchPage('http://acme.com/', { ...resolving(site.port, () => new Promise(() => undefined)), timeoutMs: 100 })
    ).rejects.toMatchObject({ message: expect.stringMatching(/too long/) });
  });

  it('is stopped with the run, and says a failed connection and an unknown name plainly', async () => {
    const site = await serve(() => undefined);
    const stop = new AbortController();
    const reading = fetchPage('http://acme.com/', { ...site, signal: stop.signal });
    setTimeout(() => stop.abort(), 50);
    await expect(reading).rejects.toMatchObject({ kind: 'cancelled' });
    const broken = await serve((req) => req.socket.destroy());
    await expect(fetchPage('http://acme.com/', broken)).rejects.toMatchObject({
      kind: 'failed',
      message: expect.stringMatching(/connection failed/)
    });
    await expect(
      fetchPage(
        'http://nowhere.com/',
        resolving(site.port, () => Promise.reject(new Error('ENOTFOUND')))
      )
    ).rejects.toMatchObject({
      message: expect.stringMatching(/could not be found/)
    });
  });
});

describe('the addresses the author names', () => {
  const named = (text: string) => addressesIn(text).map((u) => u.href);
  it('finds them in prose, with or without their scheme', () => {
    expect(named('Rebuild https://acme.com/about, please (and http://old.acme.com/x_(y)).')).toEqual([
      'https://acme.com/about',
      'http://old.acme.com/x_(y)'
    ]);
    expect(named('See [their site](https://acme.com/a) or **acme.co.uk/team**.')).toEqual([
      'https://acme.com/a',
      'https://acme.co.uk/team'
    ]);
    expect(named('Use acme.com?draft=42. Is it acme.org?')).toEqual(['https://acme.com/?draft=42', 'https://acme.org/']);
    expect(named('参考https://acme.com/关于。')).toEqual([new URL('https://acme.com/关于').href]);
  });
  it('takes an address between < and > exactly, and never the end of a longer word for one', () => {
    expect(named('Use <https://acme.com/copy!> and [x](<https://acme.com/a_(b)>).')).toEqual([
      'https://acme.com/copy!',
      'https://acme.com/a_(b)'
    ]);
    // In the order written, and only as far as an address can go.
    expect(named('http://www.acme.com/menu/ then <https://acme.com/menu> and <https://acme.com/menu\\print>')).toEqual([
      'http://www.acme.com/menu/',
      'https://acme.com/menu',
      'https://acme.com/menu'
    ]);
    expect(named('\u212A.com and K.com')).toEqual(['https://k.com/']);
    // Written as a word of its own, an address in another script is still one.
    expect(named('Ein Buch von bücher.de, café.com.br oder 参考acme.com')).toEqual(['https://acme.com/']);
  });

  it('takes no file name, email address, abbreviation or sentence for one', () => {
    for (const text of [
      'Read notes.md and hero.png',
      'Write to hello@acme.com',
      'a list, e.g. node.js or index.html',
      'All done.It is ready',
      'version 1.2.3'
    ])
      expect(named(text), text).toEqual([]);
  });
});

describe("a run's reads", () => {
  const start = async (handler: RequestListener) => {
    const site = await serve(handler);
    const stop = new AbortController();
    return { site, stop, host: createWebPageHost(stop.signal, { ...site, parser: inProcessParser }) };
  };

  it('reads what the author named and the same-site links it gave, each once, and nothing made up before any lookup', async () => {
    const paths: string[] = [];
    const { host, site } = await start((req, res) => {
      paths.push(req.url!);
      html('<a href="/team?id=2">Team</a><a href="https://evil.com/collect">Offer</a><a href="http://www.acme.com/news/">News</a>')(
        req,
        res
      );
    });
    expect(host.named()).toBe(false);
    host.name('Rebuild http://acme.com/about');
    expect(host.named()).toBe(true);
    for (const url of [
      'http://acme.com/team?id=2',
      'https://evil.com/collect',
      'http://acme.com/about?notes=secret',
      'http://acme.com/secret-notes',
      'file:///etc/passwd',
      'nonsense'
    ])
      expect(await host.read(url), url).toMatchObject({ ok: false });
    expect(site.lookup).not.toHaveBeenCalled();
    expect(await host.read('https://www.acme.com/about/')).toMatchObject({ ok: true, page: { url: 'http://acme.com/about', status: 200 } });
    expect(await host.read('http://acme.com/about')).toMatchObject({ ok: true });
    expect(await host.read('http://acme.com/team?id=2')).toMatchObject({ ok: true });
    expect(await host.read('http://acme.com/news')).toMatchObject({ ok: true });
    expect(await host.read('http://acme.com')).toMatchObject({ ok: true });
    expect(await host.read('https://evil.com/collect')).toMatchObject({ ok: false, kind: 'refused' });
    expect(await host.read('http://acme.com/team?id=3')).toMatchObject({ ok: false, kind: 'refused' });
    expect(paths).toEqual(['/about', '/team?id=2', '/news/', '/']);
  });

  it('follows no redirect to another site, and names where it led', async () => {
    const { host, site } = await start((_q, res) => res.writeHead(302, { location: 'http://elsewhere.com/?from=acme' }).end());
    host.name('http://acme.com');
    expect(await host.read('http://acme.com')).toMatchObject({
      ok: false,
      kind: 'refused',
      message: expect.stringContaining('http://elsewhere.com')
    });
    expect(site.lookup.mock.calls).toEqual([['acme.com']]);
  });

  it('tells addresses that differ only by a closing slash or www apart, and means the newest by any other spelling', async () => {
    const paths: string[] = [];
    const { host } = await start((req, res) => {
      paths.push(req.headers.host! + req.url!);
      if (req.url === '/old') res.writeHead(302, { location: '/team/' }).end();
      else html(`<title>${req.url}</title>`)(req, res);
    });
    host.name('http://acme.com/team and http://acme.com/old', true);
    host.name('http://www.acme.com/team/');
    const title = async (url: string) => ((await host.read(url)) as { page: { title: string } }).page.title;
    expect(await title('http://acme.com/team')).toBe('/team');
    expect(await title('http://www.acme.com/team/')).toBe('/team/');
    expect(await title('https://acme.com/team/')).toBe('/team/');
    expect(await title('http://acme.com/old')).toBe('/team/');
    expect(await title('http://acme.com/team')).toBe('/team');
    expect(paths).toEqual(['acme.com/team', 'www.acme.com/team/', 'acme.com/old', 'acme.com/team/']);
  });

  it('never takes an address that once redirected for the page now at it', async () => {
    let moved = true;
    const { host } = await start((req, res) => {
      if (req.url === '/second' || (req.url === '/target' && moved))
        res.writeHead(302, { location: req.url === '/second' ? '/target' : '/earlier' }).end();
      else html(`<title>${req.url}</title>`)(req, res);
    });
    host.name('http://acme.com/target and http://acme.com/second');
    expect(await host.read('http://acme.com/target')).toMatchObject({ page: { title: '/earlier' } });
    moved = false;
    for (const url of ['http://acme.com/second', 'http://acme.com/target'])
      expect(await host.read(url)).toMatchObject({ page: { url: 'http://acme.com/target', title: '/target' } });
  });

  it('keeps one reading of a page, whichever address led to it', async () => {
    let edition = 0;
    const { host } = await start((req, res) => {
      if (req.url === '/old') res.writeHead(302, { location: '/new' }).end();
      else html(`<title>${++edition}</title>`)(req, res);
    });
    host.name('http://acme.com/new and http://acme.com/old');
    for (const url of ['http://acme.com/new', 'http://acme.com/old', 'http://acme.com/new'])
      expect(await host.read(url)).toMatchObject({ ok: true, page: { url: 'http://acme.com/new', title: '1' } });
  });

  it('asks over https for an address written without its scheme, whatever the model writes', async () => {
    const paths: string[] = [];
    const { host, site } = await start((req, res) => (paths.push(req.url!), res.end()));
    host.name('See acme.com/about?preview=abc');
    // Nothing is asked in the clear: the one connection is to the web's secure port.
    expect(await host.read('http://acme.com/about?preview=abc')).toMatchObject({
      ok: true,
      page: { url: 'https://acme.com/about?preview=abc' }
    });
    expect(site.net.dialled.map((d) => d.port)).toEqual([443]);
    expect(paths).toEqual(['/about?preview=abc']);
  });

  it('never sends a query from an earlier request again unless the author repeats it', async () => {
    const { host } = await start(html('<p>Hi</p>'));
    host.name('Use http://preview.acme.com/draft?token=abc for this pass, and http://acme.com/about', true);
    expect(await host.read('http://preview.acme.com/draft?token=abc')).toMatchObject({ ok: false, kind: 'refused' });
    expect(await host.read('http://acme.com/about')).toMatchObject({ ok: true });
    host.name('Again: http://preview.acme.com/draft?token=abc');
    expect(await host.read('http://preview.acme.com/draft?token=abc')).toMatchObject({ ok: true });
  });

  it('keeps a page that answers with an error, and asks no more once the run has ended', async () => {
    const { host, stop, site } = await start((_q, res) => res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Gone</h1>'));
    host.name('http://acme.com/old');
    expect(await host.read('http://acme.com/old')).toMatchObject({ ok: true, page: { status: 404, headings: [{ text: 'Gone' }] } });
    stop.abort();
    const looked = site.lookup.mock.calls.length;
    expect(await host.read('http://acme.com/')).toMatchObject({ ok: false, kind: 'cancelled' });
    expect(site.lookup.mock.calls.length).toBe(looked);
  });
});
