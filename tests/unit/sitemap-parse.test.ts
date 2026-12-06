/** What a site's robots.txt and sitemaps say of its pages (#3282), read as text. */
import { describe, expect, it } from 'vitest';
import { parseSitemap, sitemapsInRobots } from '../../src/main/web-page/sitemap-parse';

describe('robots.txt', () => {
  it('names the sitemaps in its Sitemap lines, each once, whatever their case and spacing', () => {
    const robots =
      'User-agent: *\r\nDisallow: /wp-admin/\nSitemap: https://acme.com/sitemap_index.xml\n  sitemap:https://acme.com/news.xml  \n# Sitemap: https://acme.com/commented.xml\nSITEMAP: https://acme.com/sitemap_index.xml';
    expect(sitemapsInRobots(robots)).toEqual(['https://acme.com/sitemap_index.xml', 'https://acme.com/news.xml']);
    expect(sitemapsInRobots('')).toEqual([]);
  });
});

describe('a sitemap', () => {
  it('lists the address of each <url>, never an image’s, video’s or alternate’s', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <!-- <url><loc>https://acme.com/commented</loc></url> -->
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1" xmlns:xhtml="http://www.w3.org/1999/xhtml">
        <url><loc>https://acme.com/</loc><lastmod>2026-01-01</lastmod><image:image><image:loc>https://acme.com/a.jpg</image:loc></image:image></url>
        <url><loc>
          https://acme.com/about?a=1&amp;b=2
        </loc><xhtml:link rel="alternate" hreflang="fr" href="https://acme.com/fr/about"/></url>
        <url><loc><![CDATA[https://acme.com/news/a&amp;b]]></loc></url>
        <url><location>https://acme.com/not-a-loc</location></url>
      </urlset>`;
    expect(parseSitemap(xml)).toEqual({
      kind: 'pages',
      locs: ['https://acme.com/', 'https://acme.com/about?a=1&b=2', 'https://acme.com/news/a&amp;b'],
      cutShort: false
    });
  });

  it('takes markup that is no sitemap, such as a page saying it was not found, for none', () => {
    expect(parseSitemap('<!doctype html><html><body><loc>https://acme.com/x</loc>Not found</body></html>')).toEqual({
      kind: 'none',
      locs: [],
      cutShort: false
    });
    // Even when the page shows a sitemap as an example, and a text file without a single address.
    expect(parseSitemap('<html><body><pre><urlset><url><loc>https://acme.com/x</loc></url></urlset></pre></body></html>').kind).toBe(
      'none'
    );
    expect(parseSitemap('Temporarily unavailable').kind).toBe('none');
    expect(parseSitemap('<urlset-error><loc>https://acme.com/x</loc></urlset-error>').kind).toBe('none');
    // A document type, with an internal subset, before a real one, a quoted "]" in it included.
    expect(
      parseSitemap(
        '<?xml version="1.0"?><!DOCTYPE urlset [<!ELEMENT urlset ANY>]><urlset><url><loc>https://acme.com/a</loc></url></urlset>'
      ).locs
    ).toEqual(['https://acme.com/a']);
    expect(
      parseSitemap('<!DOCTYPE urlset [<!ENTITY note "x]y"><!ELEMENT urlset ANY>]><urlset><loc>https://acme.com/b</loc></urlset>').locs
    ).toEqual(['https://acme.com/b']);
    expect(parseSitemap('<!DOCTYPE urlset [<!ENTITY example "<urlset>">]><urlset><loc>https://acme.com/d</loc></urlset>').locs).toEqual([
      'https://acme.com/d'
    ]);
    expect(parseSitemap('<!DOCTYPE html [ ]><html data-x="]"><urlset><loc>https://acme.com/e</loc></urlset></html>').kind).toBe('none');
    // A text file that only starts an address, and a root with a prefix no sitemap has.
    expect(parseSitemap('https://\nhttps://').kind).toBe('none');
    expect(
      parseSitemap(
        `<${'p'.repeat(100_000)}:urlset><${'p'.repeat(100_000)}:loc>https://acme.com/x</${'p'.repeat(100_000)}:loc></${'p'.repeat(100_000)}:urlset>`
      ).kind
    ).toBe('none');
    // A <loc> with long attributes of its own is still read.
    expect(parseSitemap(`<urlset><url><loc xmlns="${'n'.repeat(2000)}">https://acme.com/c</loc></url></urlset>`).locs).toEqual([
      'https://acme.com/c'
    ]);
  });

  it('tells an index from a list of pages, with the sitemap namespace under a prefix of its own', () => {
    const index =
      '<sm:sitemapindex xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9"><sm:sitemap><sm:loc>https://acme.com/posts.xml</sm:loc></sm:sitemap><sm:sitemap><sm:loc>https://acme.com/pages.xml.gz</sm:loc></sm:sitemap></sm:sitemapindex>';
    expect(parseSitemap(index)).toEqual({
      kind: 'index',
      locs: ['https://acme.com/posts.xml', 'https://acme.com/pages.xml.gz'],
      cutShort: false
    });
  });

  it('reads a sitemap written as plain text, one address a line', () => {
    expect(parseSitemap('https://acme.com/\r\nnot an address\nhttps://acme.com/contact\n')).toEqual({
      kind: 'pages',
      locs: ['https://acme.com/', 'https://acme.com/contact'],
      cutShort: false
    });
  });

  it('stops at the most it may list, and says so', () => {
    const xml = `<urlset>${Array.from({ length: 30 }, (_, i) => `<url><loc>https://acme.com/p${i}</loc></url>`).join('')}</urlset>`;
    const read = parseSitemap(xml, 10);
    expect(read.locs).toHaveLength(10);
    expect(read.cutShort).toBe(true);
  });

  it('reads damaged markup in one pass, and skips a <loc> too long to be an address', () => {
    const hostile = `<urlset>${'<loc>'.repeat(200_000)}<loc>https://acme.com/last</loc><loc>${'x'.repeat(5000)}</loc></urlset>`;
    const started = performance.now();
    expect(parseSitemap(hostile).locs).toEqual(['https://acme.com/last']);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(parseSitemap('<urlset><url><loc>https://acme.com/open').locs).toEqual([]);
    // Tags whose attributes never close.
    const open = `<urlset>${'<loc a="x'.repeat(200_000)}"><loc>https://acme.com/still</loc></urlset>${'<!DOCTYPE x'.repeat(100_000)}`;
    const at = performance.now();
    expect(parseSitemap(open).locs).toEqual(['https://acme.com/still']);
    expect(performance.now() - at).toBeLessThan(2000);
  });
});
