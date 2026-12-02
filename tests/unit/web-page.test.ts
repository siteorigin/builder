/** Reading a public web page for the assistant (#3270): what of it is read, and which addresses never are. */
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addressProblem, isPublicAddress } from '../../src/main/web-page/address';
import { extractWebPage } from '../../src/main/web-page/extract';
import { fetchPage } from '../../src/main/web-page/fetch';
import { addressesIn, createWebPageHost } from '../../src/main/web-page/host';

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

/** A site on this computer, read as though it were public: every name leads to it. */
async function serve(handler: RequestListener) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const lookup = vi.fn(async (_host: string) => [{ address: '127.0.0.1', family: 4 }]);
  return { port: (server.address() as AddressInfo).port, isPublic: () => true, lookup };
}
const html = (body: string, headers: Record<string, string> = {}): RequestListener => (_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);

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
    expect(p).toMatchObject({ title: 'Riverside & Co', description: 'Boats for hire', language: 'en-GB', canonical: 'https://river.test/', openGraph: { 'og:title': 'Riverside', 'og:image': 'https://river.test/share.jpg' } });
    expect(p.headings).toEqual([{ level: 1, text: 'Boats by the day' }]);
    expect(p.navigation).toEqual([{ text: 'Home', href: 'https://river.test/' }, { text: 'About us', href: 'https://river.test/en/about/' }]);
    expect(p.links).toEqual([{ text: '01234', href: 'tel:+441234' }, { text: 'A red boat', href: 'https://river.test/hire?boat=2#prices' }]);
    expect(p.images).toEqual([{ src: 'https://river.test/img/boat.jpg', alt: 'A red boat' }]);
    expect(p.stylesheets).toEqual(['https://river.test/en/css/site.css', 'https://fonts.googleapis.com/css2?family=Inter']);
    expect(p.fonts).toEqual(['https://fonts.googleapis.com/css2?family=Inter', '"Inter", sans-serif']);
    expect(p.text).toBe('# Boats by the day\nOpen all year.\nCall 01234\n- Rowing\n- Sailing\nDay | £40\nxTop');
  });

  it('resolves against the first <base>, and leaves out what a template or drawing holds', () => {
    const p = extractWebPage('<base href="https://cdn.test/a/"><base href="/no/"><template><template></template><a href="/draft">Draft</a><h2>Hidden</h2></template><svg><title>Icon</title></svg><svg/><a href="b">B</a>', 'https://river.test/');
    expect(p.links).toEqual([{ text: 'B', href: 'https://cdn.test/a/b' }]);
    expect(p).toMatchObject({ headings: [], title: '', text: 'B' });
  });

  it('keeps reading past damaged markup, and cuts a very long page short', () => {
    expect(extractWebPage('<h2>One<p>2 < 3</h2></div><p title="x>Lost', 'https://a.test/').headings).toEqual([{ level: 2, text: 'One 2 < 3' }]);
    const long = extractWebPage(`<p>${'word '.repeat(60_000)}</p>`, 'https://a.test/');
    expect(long.cutShort).toBe(true);
    expect(long.text.length).toBeLessThanOrEqual(200_000);
  });

  it.each([
    ['open elements', '<div><b>'],
    ['cells', '<td>x'],
    ['headings', '<h1>x'],
    ['unmatched end tags', '<i>x</u>'],
    ['links', '<a href=/x>y'],
    ['raw elements', '<style>a'],
    ['comments', '<!--'],
    ['lone brackets', '< ']
  ])('reads a page of nothing but %s in one pass', (_what, piece) => {
    const started = performance.now();
    extractWebPage(piece.repeat(Math.floor((4 * 1024 * 1024) / piece.length)), 'https://a.test/');
    // Seconds, not minutes: a scan that went back over the page would never finish.
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 30_000);
});

describe('which addresses are read', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '198.18.0.1', '::', '::1', 'fe80::1', 'fe80::1%en0', 'fd00::1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '64:ff9b::10.0.0.1', '64:ff9b::7f00:1', '64:ff9b::1', '2002:7f00:1::', '2001::1', 'ff02::1', 'nonsense'])('%s is not public', (ip) => expect(isPublicAddress(ip)).toBe(false));
  it.each(['8.8.8.8', '172.32.0.1', '2606:4700::1111', '64:ff9b::8.8.8.8'])('%s is public', (ip) => expect(isPublicAddress(ip)).toBe(true));

  it.each(['http://localhost/', 'http://localhost./', 'http://app.localhost/', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://0177.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://router/', 'http://nas.local/', 'http://wiki.internal/', 'https://user:pw@acme.com/', 'https://acme.com:8443/', 'ftp://acme.com/', 'file:///etc/passwd'])('%s is refused as written', (url) => expect(addressProblem(new URL(url))).toBeTruthy());
  it('takes a public page', () => expect(addressProblem(new URL('https://acme.com/about?x=1'))).toBeNull());

  it('refuses a name that leads anywhere private, whatever else it leads to, and asks nothing there', async () => {
    const asked = vi.fn();
    const site = await serve((_q, res) => (asked(), res.end('secret')));
    const lookup = async () => [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }];
    await expect(fetchPage('http://rebind.test.com/', { port: site.port, lookup })).rejects.toMatchObject({ kind: 'refused' });
    expect(asked).not.toHaveBeenCalled();
  });

  it('refuses a redirect to a private address or another scheme', async () => {
    for (const location of ['http://127.0.0.1/admin', 'http://169.254.169.254/latest/', 'file:///etc/passwd']) {
      const paths: string[] = [];
      const site = await serve((req, res) => (paths.push(req.url!), res.writeHead(302, { location }).end()));
      await expect(fetchPage('http://acme.com/', site)).rejects.toMatchObject({ kind: 'refused' });
      expect(paths).toEqual(['/']);
    }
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
  it.each([['gzip', gzipSync], ['br', brotliCompressSync]] as const)('reads a page sent as %s, and no more of one than a page may be', async (encoding, pack) => {
    const body = (n: number) => pack(Buffer.from(`<p>${'a'.repeat(n)}</p>`));
    const site = await serve((req, res) => res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': encoding }).end(body(req.url === '/' ? 10 : 1_000_000)));
    expect((await fetchPage('http://acme.com/', { ...site, maxBytes: 5000 })).body).toBe('<p>aaaaaaaaaa</p>');
    expect(body(1_000_000).length).toBeLessThan(5000);
    await expect(fetchPage('http://acme.com/bomb', { ...site, maxBytes: 5000 })).rejects.toThrow(/larger than/);
  });

  it('stops an oversized page with no length said', async () => {
    const site = await serve((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      for (let i = 0; i < 20; i++) res.write('x'.repeat(1000));
      res.end();
    });
    await expect(fetchPage('http://acme.com/', { ...site, maxBytes: 5000 })).rejects.toMatchObject({ kind: 'failed', message: expect.stringMatching(/larger than/) });
  });

  it('reads the encoding a page says it is in', async () => {
    const latin = Buffer.from('<meta charset="windows-1252"><p>caf\xe9</p>', 'latin1');
    const site = await serve((_q, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(latin));
    expect((await fetchPage('http://acme.com/', site)).body).toContain('café');
  });

  it('says so of a file that is no page, by its type or its bytes', async () => {
    const pdf = await serve(html('%PDF', { 'content-type': 'application/pdf' }));
    await expect(fetchPage('http://acme.com/a.pdf', pdf)).rejects.toMatchObject({ kind: 'failed', message: expect.stringContaining('application/pdf') });
    const mislabelled = await serve(html('PK\u0000\u0001'));
    await expect(fetchPage('http://acme.com/', mislabelled)).rejects.toMatchObject({ kind: 'failed', message: expect.stringContaining('binary') });
  });

  it('gives up at one deadline on a site that drips, or a name that never resolves', async () => {
    let drip: NodeJS.Timeout | undefined;
    const closed = vi.fn();
    const site = await serve((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      drip = setInterval(() => res.write('a'), 20);
      res.on('close', () => (clearInterval(drip), closed()));
    });
    await expect(fetchPage('http://acme.com/', { ...site, timeoutMs: 200 })).rejects.toMatchObject({ kind: 'failed', message: expect.stringMatching(/too long/) });
    await vi.waitFor(() => expect(closed).toHaveBeenCalled());
    await expect(fetchPage('http://acme.com/', { ...site, timeoutMs: 100, lookup: () => new Promise(() => undefined) })).rejects.toMatchObject({ message: expect.stringMatching(/too long/) });
  });

  it('is stopped with the run, and says a failed connection and an unknown name plainly', async () => {
    const site = await serve(() => undefined);
    const stop = new AbortController();
    const reading = fetchPage('http://acme.com/', { ...site, signal: stop.signal });
    setTimeout(() => stop.abort(), 50);
    await expect(reading).rejects.toMatchObject({ kind: 'cancelled' });
    const broken = await serve((req) => req.socket.destroy());
    await expect(fetchPage('http://acme.com/', broken)).rejects.toMatchObject({ kind: 'failed', message: expect.stringMatching(/connection failed/) });
    await expect(fetchPage('http://nowhere.com/', { ...site, lookup: () => Promise.reject(new Error('ENOTFOUND')) })).rejects.toMatchObject({ message: expect.stringMatching(/could not be found/) });
  });
});

describe('the addresses the author names', () => {
  const named = (text: string) => addressesIn(text).map((a) => a.url.href);
  it('finds them in prose, with or without their scheme', () => {
    expect(named('Rebuild https://acme.com/about, please (and http://old.acme.com/x_(y)).')).toEqual(['https://acme.com/about', 'http://old.acme.com/x_(y)']);
    expect(named('See [their site](https://acme.com/a) or **acme.co.uk/team**.')).toEqual(['https://acme.com/a', 'https://acme.co.uk/team']);
    expect(named('参考https://acme.com/关于。')).toEqual([new URL('https://acme.com/关于').href]);
  });
  it('takes no file name, email address, abbreviation or sentence for one', () => {
    for (const text of ['Read notes.md and hero.png', 'Write to hello@acme.com', 'a list, e.g. node.js or index.html', 'All done.It is ready', 'version 1.2.3']) expect(named(text), text).toEqual([]);
  });
});

describe("a run's reads", () => {
  const start = async (handler: RequestListener) => {
    const site = await serve(handler);
    const stop = new AbortController();
    return { site, stop, host: createWebPageHost(stop.signal, site) };
  };

  it('reads what the author named and the same-site links it gave, each once, and nothing made up before any lookup', async () => {
    const paths: string[] = [];
    const { host, site } = await start((req, res) => {
      paths.push(req.url!);
      html('<a href="/team?id=2">Team</a><a href="https://evil.com/collect">Offer</a><a href="http://www.acme.com/news/">News</a>')(req, res);
    });
    expect(host.named()).toBe(false);
    host.name('Rebuild http://acme.com/about');
    expect(host.named()).toBe(true);
    for (const url of ['http://acme.com/team?id=2', 'https://evil.com/collect', 'http://acme.com/about?notes=secret', 'http://acme.com/secret-notes', 'file:///etc/passwd', 'nonsense']) expect(await host.read(url), url).toMatchObject({ ok: false });
    expect(site.lookup).not.toHaveBeenCalled();
    expect(await host.read('http://www.acme.com/about/')).toMatchObject({ ok: true, page: { url: 'http://acme.com/about', status: 200 } });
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
    expect(await host.read('http://acme.com')).toMatchObject({ ok: false, kind: 'refused', message: expect.stringContaining('http://elsewhere.com') });
    expect(site.lookup.mock.calls).toEqual([['acme.com']]);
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
    const { host, stop } = await start((_q, res) => res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Gone</h1>'));
    host.name('http://acme.com/old');
    expect(await host.read('http://acme.com/old')).toMatchObject({ ok: true, page: { status: 404, headings: [{ text: 'Gone' }] } });
    stop.abort();
    expect(await host.read('http://acme.com/')).toMatchObject({ ok: false, kind: 'cancelled' });
  });
});
