/**
 * Mapping a public website's pages for the assistant (#3282): from its robots.txt, sitemaps and sitemap indexes, and its
 * home page's navigation and links, only on its own origin, with #3270's address checks and limits.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SiteMapRead } from '@agent/site-map-tool';
import { fetchPage } from '../../src/main/web-page/fetch';
import { createWebPageHost } from '../../src/main/web-page/host';
import { MAX_SITEMAPS } from '../../src/main/web-page/sitemap';
import { inProcessParser } from './web-page-parser';

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

type Reply = { status?: number; type?: string; body: string | Buffer; headers?: Record<string, string> };
/**
 * Sites on this computer, read as though they were public, each answering by its name and path: every name leads to
 * it, except `private.com`, which leads to the local network.
 */
async function sites(routes: Record<string, Reply | ((path: string) => Reply)>) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    const at = `${req.headers.host}${req.url}`;
    asked.push(at);
    const route = routes[at];
    const r = typeof route === 'function' ? route(req.url!) : route;
    if (!r) return res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Not found</h1>');
    res.writeHead(r.status ?? 200, { 'content-type': r.type ?? 'text/html; charset=utf-8', ...r.headers }).end(r.body);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const lookup = vi.fn(async (host: string) => [{ address: host === 'private.com' ? '10.0.0.8' : '127.0.0.1', family: 4 }]);
  const port = (server.address() as AddressInfo).port;
  const host = (named: string) => {
    const h = createWebPageHost(new AbortController().signal, {
      port,
      lookup,
      isPublic: (ip) => ip === '127.0.0.1',
      parser: inProcessParser
    });
    h.name(named);
    return h;
  };
  return { asked, lookup, host };
}

const xml = (body: string): Reply => ({ type: 'application/xml', body: `<?xml version="1.0" encoding="UTF-8"?>${body}` });
const urlset = (...paths: string[]) =>
  xml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map((p) => `<url><loc>${p}</loc></url>`).join('')}</urlset>`);
const index = (...maps: string[]) =>
  xml(
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${maps.map((p) => `<sitemap><loc>${p}</loc></sitemap>`).join('')}</sitemapindex>`
  );
const HOME: Reply = {
  body: '<title>Acme</title><nav><a href="/">Home</a><a href="/about">About us</a><a href="/blog/">Blog</a></nav><main><a href="/contact">Contact</a><a href="/brochure.pdf">Brochure</a><a href="https://elsewhere.com/">Partner</a></main>'
};
const mapped = (r: SiteMapRead) => {
  if (!r.ok) throw new Error(r.message);
  return r.site;
};

describe('mapping a site', () => {
  it('reads the sitemaps its robots.txt names, an index and those it lists, with the navigation first, each page once', async () => {
    const env = await sites({
      'acme.com/': HOME,
      'acme.com/robots.txt': {
        type: 'text/plain',
        body: 'User-agent: *\nSitemap: http://acme.com/sitemap_index.xml\nSitemap: http://elsewhere.com/sitemap.xml\nSitemap: http://private.com/sitemap.xml'
      },
      'acme.com/sitemap_index.xml': index(
        'http://acme.com/pages.xml',
        'http://acme.com/posts.xml.gz',
        'http://acme.com/sitemap_index.xml',
        'http://evil.com/more.xml'
      ),
      'acme.com/pages.xml': urlset(
        'http://acme.com/',
        'http://acme.com/about',
        'http://acme.com/about/',
        'http://acme.com/services#top',
        'http://elsewhere.com/x',
        'https://acme.com/secure'
      ),
      'acme.com/posts.xml.gz': {
        type: 'application/x-gzip',
        body: gzipSync(urlset('http://acme.com/blog/one', 'http://acme.com/blog/two').body as string)
      }
    });
    const site = mapped(await env.host('Rebuild http://acme.com/about').map('http://acme.com/about'));
    expect(site).toMatchObject({
      origin: 'http://acme.com',
      title: 'Acme',
      sitemaps: ['http://acme.com/sitemap_index.xml', 'http://acme.com/pages.xml', 'http://acme.com/posts.xml.gz'],
      partial: null
    });
    expect(site.pages.map((p) => [p.path, p.source, p.title ?? null])).toEqual([
      ['/', 'nav', 'Acme'],
      ['/about', 'nav', 'About us'],
      ['/blog/', 'nav', 'Blog'],
      ['/about/', 'sitemap', null],
      ['/services', 'sitemap', null],
      ['/blog/one', 'sitemap', null],
      ['/blog/two', 'sitemap', null]
    ]);
    // Off the site, its other scheme included: counted, never asked, never looked up.
    expect(site.offSite).toBe(5);
    expect(env.asked).toEqual([
      'acme.com/',
      'acme.com/robots.txt',
      'acme.com/sitemap_index.xml',
      'acme.com/pages.xml',
      'acme.com/posts.xml.gz'
    ]);
    expect(env.lookup.mock.calls.map(([h]) => h)).not.toContain('elsewhere.com');
    expect(env.lookup.mock.calls.map(([h]) => h)).not.toContain('private.com');
  });

  it('falls back to the usual sitemap address, and to the home page’s links when there is no sitemap at all', async () => {
    const env = await sites({
      'acme.com/': HOME,
      'acme.com/sitemap.xml': { status: 200, body: '<html><body>Page not found</body></html>' }
    });
    const site = mapped(await env.host('Map http://acme.com').map('http://acme.com/'));
    expect(env.asked).toEqual(['acme.com/', 'acme.com/robots.txt', 'acme.com/sitemap.xml', 'acme.com/sitemap_index.xml']);
    expect(site.sitemaps).toEqual([]);
    expect(site.failed.map((f) => f.reason)).toEqual(['It is not a sitemap.', 'It answered 404.']);
    // Links to files and other sites are no pages of it.
    expect(site.pages.map((p) => [p.path, p.source, p.title])).toEqual([
      ['/', 'nav', 'Acme'],
      ['/about', 'nav', 'About us'],
      ['/blog/', 'nav', 'Blog'],
      ['/contact', 'link', 'Contact']
    ]);
  });

  it('settles the site’s origin where its home page lands within the site, and keeps to it', async () => {
    const env = await sites({
      'acme.com/': { status: 301, body: '', headers: { location: 'http://www.acme.com/' } },
      'www.acme.com/': HOME,
      'www.acme.com/robots.txt': { type: 'text/plain', body: 'Sitemap: http://www.acme.com/sitemap.xml' },
      'www.acme.com/sitemap.xml': urlset('http://www.acme.com/team', 'http://acme.com/apex-only', 'http://www.acme.com/moved'),
      'www.acme.com/moved': { body: '' }
    });
    const site = mapped(await env.host('Rebuild http://acme.com').map('http://acme.com'));
    expect(site.origin).toBe('http://www.acme.com');
    expect(site.pages.map((p) => p.path)).toEqual(['/', '/about', '/blog/', '/team', '/moved']);
    expect(site.offSite).toBe(1);
  });

  it('follows no redirect of a sitemap off the site, and no home page redirect to another site', async () => {
    const env = await sites({
      'acme.com/': HOME,
      'acme.com/sitemap.xml': { status: 302, body: '', headers: { location: 'http://private.com/sitemap.xml' } },
      'other.com/': { status: 302, body: '', headers: { location: 'http://elsewhere.com/' } }
    });
    const site = mapped(await env.host('Map http://acme.com').map('http://acme.com/'));
    expect(site.failed[0]).toMatchObject({ url: 'http://acme.com/sitemap.xml', reason: expect.stringMatching(/redirects off the site/) });
    const refused = await env.host('Map http://other.com').map('http://other.com/');
    expect(refused).toMatchObject({ ok: false, kind: 'refused', message: expect.stringMatching(/another site/) });
    expect(env.asked).not.toContain('private.com/sitemap.xml');
    expect(env.asked).not.toContain('elsewhere.com/');
  });

  it('maps only a site the author named, never a private one, and asks nothing before deciding', async () => {
    const env = await sites({ 'acme.com/': HOME });
    const host = env.host('Rebuild http://acme.com and http://private.com');
    expect(await host.map('http://nowhere.com/')).toMatchObject({ ok: false, kind: 'refused' });
    expect(await host.map('http://user:pw@acme.com/')).toMatchObject({ ok: false, kind: 'refused' });
    expect(await host.map('ftp://acme.com/')).toMatchObject({ ok: false, kind: 'refused' });
    expect(env.lookup).not.toHaveBeenCalled();
    expect(await host.map('http://private.com/')).toMatchObject({
      ok: false,
      kind: 'refused',
      message: expect.stringMatching(/private network/)
    });
    expect(await createWebPageHost(new AbortController().signal, { parser: inProcessParser }).map('http://localhost/')).toMatchObject({
      ok: false,
      kind: 'refused'
    });
    expect(env.asked).toEqual([]);
  });

  it('reads no more sitemaps than a map may, says the map may be missing pages, and keeps the map for the run', async () => {
    const children = Array.from({ length: 30 }, (_, i) => `http://acme.com/s${i}.xml`);
    const env = await sites({
      'acme.com/': HOME,
      'acme.com/sitemap.xml': index(...children),
      ...Object.fromEntries(children.map((c, i) => [c.slice(7), urlset(`http://acme.com/p${i}`)]))
    });
    const host = env.host('Map http://acme.com');
    const site = mapped(await host.map('http://acme.com/'));
    expect(site.sitemaps).toHaveLength(MAX_SITEMAPS);
    expect(site.partial).toMatch(/more sitemaps than the 12/);
    const asked = env.asked.length;
    expect(mapped(await host.map('http://acme.com/contact'))).toBe(site);
    expect(env.asked).toHaveLength(asked);
  });

  it('gives a sitemap too large to read, as sent or once unpacked, as one that failed', async () => {
    const huge = `<urlset>${'<url><loc>http://acme.com/x</loc></url>'.repeat(10)}${' '.repeat(5000)}</urlset>`;
    const env = await sites({
      'acme.com/': HOME,
      'acme.com/robots.txt': {
        type: 'text/plain',
        body: 'Sitemap: http://acme.com/big.xml\nSitemap: http://acme.com/bomb.xml.gz\nSitemap: http://acme.com/ok.xml'
      },
      'acme.com/big.xml': { type: 'text/xml', body: huge },
      'acme.com/bomb.xml.gz': { type: 'application/gzip', body: gzipSync(huge) },
      'acme.com/ok.xml': urlset('http://acme.com/fine')
    });
    const host = createWebPageHost(new AbortController().signal, {
      port: Number(new URL(`http://x:${(servers[0].address() as AddressInfo).port}`).port),
      lookup: env.lookup,
      isPublic: () => true,
      parser: inProcessParser,
      maxBytes: 2000
    });
    host.name('http://acme.com');
    const site = mapped(await host.map('http://acme.com/'));
    expect(site.failed.map((f) => [f.url, f.reason])).toEqual([
      ['http://acme.com/big.xml', expect.stringMatching(/larger than/)],
      ['http://acme.com/bomb.xml.gz', expect.stringMatching(/larger than/)]
    ]);
    expect(site.pages.map((p) => p.path)).toContain('/fine');
  });

  it('lets a page a map showed be read, and only once a result showed it', async () => {
    const env = await sites({
      'acme.com/': HOME,
      'acme.com/sitemap.xml': urlset('http://acme.com/hidden', 'http://acme.com/shown'),
      'acme.com/shown': { body: '<h1>Shown</h1>' }
    });
    const host = env.host('Map http://acme.com');
    mapped(await host.map('http://acme.com/'));
    expect(await host.read('http://acme.com/shown')).toMatchObject({ ok: false, kind: 'refused' });
    host.grant(['http://acme.com/shown', 'http://acme.com/made-up']);
    expect(await host.read('http://acme.com/shown')).toMatchObject({ ok: true, page: { headings: [{ text: 'Shown' }] } });
    expect(await host.read('http://acme.com/made-up')).toMatchObject({ ok: false, kind: 'refused' });
    // A page it mapped but no result showed.
    expect(await host.read('http://acme.com/hidden')).toMatchObject({ ok: false, kind: 'refused' });
  });
});

describe('a map that falls short', () => {
  it('says so when a sitemap the site lists cannot be read, and leaves out an address that signs in', async () => {
    const env = await sites({
      'acme.com/': HOME,
      'acme.com/robots.txt': { type: 'text/plain', body: 'Sitemap: http://acme.com/index.xml' },
      'acme.com/index.xml': index('http://acme.com/a.xml', 'http://acme.com/b.xml'),
      'acme.com/a.xml': urlset('http://acme.com/one', 'http://user:pw@acme.com/two'),
      'acme.com/b.xml': { status: 503, body: 'Busy' }
    });
    const site = mapped(await env.host('Map http://acme.com').map('http://acme.com/'));
    expect(site.partial).toMatch(/A sitemap the site lists could not be read/);
    expect(site.pages.map((p) => p.path)).toEqual(['/', '/about', '/blog/', '/one']);
  });

  it('maps a site whose home page fails when its sitemap lists it, and never reads a sitemap that signs in', async () => {
    const env = await sites({
      'acme.com/': { status: 503, body: 'Down' },
      'acme.com/robots.txt': { type: 'text/plain', body: 'Sitemap: http://user:pw@acme.com/a.xml\nSitemap: http://acme.com/sitemap.xml' },
      'acme.com/sitemap.xml': urlset('http://acme.com/')
    });
    const site = mapped(await env.host('Map http://acme.com').map('http://acme.com/'));
    expect(site.pages.map((p) => p.path)).toEqual(['/']);
    expect(site.partial).toMatch(/A sitemap the site lists could not be read/);
    expect(env.asked).toEqual(['acme.com/', 'acme.com/robots.txt', 'acme.com/sitemap.xml']);
  });

  it('keeps nothing of a site whose home page fails without a sitemap, so it can be asked again', async () => {
    let up = false;
    const env = await sites({ 'acme.com/': () => (up ? HOME : { status: 503, body: 'Down' }) });
    const host = env.host('Map http://acme.com');
    expect(await host.map('http://acme.com/')).toMatchObject({ ok: false, kind: 'failed', message: expect.stringMatching(/answered 503/) });
    up = true;
    expect(mapped(await host.map('http://acme.com/')).pages.map((p) => p.path)).toEqual(['/', '/about', '/blog/', '/contact']);
  });

  it('gives the map’s own deadline on its home page as a failure, not a stop', async () => {
    const env = await sites({ 'acme.com/': () => ({ body: '' }) });
    const slow = createWebPageHost(new AbortController().signal, {
      port: (servers[0].address() as AddressInfo).port,
      lookup: async () => new Promise(() => undefined),
      isPublic: () => true,
      parser: inProcessParser,
      mapMs: 50
    });
    slow.name('http://acme.com');
    expect(await slow.map('http://acme.com/')).toMatchObject({ ok: false, kind: 'failed', message: expect.stringMatching(/too long/) });
    expect(env.asked).toEqual([]);
  });
});

describe('reading a sitemap', () => {
  it('takes XML and gzip files only when asked for a sitemap', async () => {
    const env = await sites({
      'acme.com/s.xml': urlset('http://acme.com/a'),
      'acme.com/s.gz': { type: 'application/octet-stream', body: gzipSync('<urlset><url><loc>http://acme.com/b</loc></url></urlset>') }
    });
    const opts = { port: Number((servers[0].address() as AddressInfo).port), lookup: env.lookup, isPublic: () => true };
    await expect(fetchPage('http://acme.com/s.xml', opts)).rejects.toThrow(/not a web page/);
    expect((await fetchPage('http://acme.com/s.xml', { ...opts, kind: 'sitemap' })).body).toMatch(/<loc>http:\/\/acme.com\/a<\/loc>/);
    expect((await fetchPage('http://acme.com/s.gz', { ...opts, kind: 'sitemap' })).body).toMatch(/<loc>http:\/\/acme.com\/b<\/loc>/);
  });
});
