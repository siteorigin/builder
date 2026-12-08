/**
 * A blog or news feed read into records (#4557): RSS 2.0, RDF and Atom as one shape, no entity ever declared or
 * expanded, unsafe addresses dropped, the newest items kept, and entry addresses made as the settings say, each once.
 */
import { describe, expect, it } from 'vitest';
import { cleanHtml, discoverFeeds, feedDate, FeedError, looksLikeFeed, readFeed } from '../../src/main/sources/feed-read';

const FEED = 'https://blog.example.com/feed/';

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:media="http://search.yahoo.com/mrss/">
<channel>
  <title>Example Blog</title>
  <item>
    <title>Second &amp; newest</title>
    <link>https://blog.example.com/2026/05/second-post/</link>
    <guid isPermaLink="false">https://blog.example.com/?p=12</guid>
    <pubDate>Tue, 05 May 2026 09:30:00 +0200</pubDate>
    <dc:creator><![CDATA[Ada Lovelace]]></dc:creator>
    <category>News</category><category>news</category><category>Releases</category>
    <description><![CDATA[<p>A short <b>summary</b>.</p>]]></description>
    <content:encoded><![CDATA[<p>Hello <a href="javascript:alert(1)">bad</a> <a href="/about/">about</a></p><img src="data:image/png;base64,AAAA"><img src="/img/a.jpg" onerror="x()"><script>evil()</script>]]></content:encoded>
    <enclosure url="https://cdn.example.com/ep2.mp3" length="10" type="audio/mpeg"/>
    <media:thumbnail url="javascript:alert(1)"/>
  </item>
  <item>
    <title>First post</title>
    <link>javascript:alert(1)</link>
    <guid>https://blog.example.com/first-post.html</guid>
    <pubDate>Mon, 04 May 2026 08:00:00 GMT</pubDate>
    <author>ada@example.com (Ada L)</author>
    <description>Plain &lt;i&gt;text&lt;/i&gt;</description>
  </item>
</channel>
</rss>`;

describe('readFeed', () => {
  it('reads RSS 2.0 into the shared shape', () => {
    const feed = readFeed(RSS, FEED);
    expect(feed.format).toBe('rss');
    expect(feed.title).toBe('Example Blog');
    const [a, b] = feed.records;
    expect(a).toMatchObject({
      id: 'https://blog.example.com/?p=12',
      guid: 'https://blog.example.com/?p=12',
      title: 'Second & newest',
      link: 'https://blog.example.com/2026/05/second-post/',
      published: '2026-05-05T09:30:00+02:00',
      author: 'Ada Lovelace',
      summary: 'A short summary .',
      categories: ['News', 'Releases'],
      enclosure: 'https://cdn.example.com/ep2.mp3',
      enclosureType: 'audio/mpeg',
      image: 'https://blog.example.com/img/a.jpg',
      slug: 'second-post'
    });
    expect(a.content).not.toMatch(/javascript:|data:|onerror|<script|evil/);
    expect(a.content).toContain('href="https://blog.example.com/about/"');
    // A javascript: link is never kept; the permalink GUID stands in for it.
    expect(b).toMatchObject({ link: 'https://blog.example.com/first-post.html', author: 'Ada L', slug: 'first-post' });
    expect(b.published).toBe('2026-05-04T08:00:00+00:00');
  });

  it('reads Atom, with its text constructs and links', () => {
    const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://site.example.org/">
  <title type="html">Site &lt;em&gt;news&lt;/em&gt;</title>
  <author><name>Feed Author</name></author>
  <entry>
    <id>tag:site.example.org,2026:post-1</id>
    <title type="text">Atom &amp; Eve</title>
    <link rel="alternate" type="text/html" href="posts/atom-eve"/>
    <link rel="enclosure" type="image/jpeg" href="pics/cover.jpg"/>
    <published>2026-03-01T10:00:00Z</published>
    <updated>2026-03-02T11:00:00-05:00</updated>
    <category term="tech" label="Technology"/>
    <summary type="html">&lt;p&gt;Short&lt;/p&gt;</summary>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Body <a href="javascript:x">x</a></p></div></content>
  </entry>
</feed>`;
    const feed = readFeed(atom, 'https://site.example.org/atom.xml', { slugFrom: 'guid' });
    expect(feed).toMatchObject({ format: 'atom', title: 'Site news' });
    expect(feed.records[0]).toMatchObject({
      id: 'tag:site.example.org,2026:post-1',
      title: 'Atom & Eve',
      link: 'https://site.example.org/posts/atom-eve',
      image: 'https://site.example.org/pics/cover.jpg',
      published: '2026-03-01T10:00:00+00:00',
      updated: '2026-03-02T11:00:00-05:00',
      author: 'Feed Author',
      summary: 'Short',
      categories: ['Technology'],
      content: '<p>Body <a>x</a></p>',
      slug: 'tag-site-example-org-2026-post-1'
    });
  });

  it('reads RDF (RSS 1.0)', () => {
    const rdf = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel rdf:about="https://news.example.net/"><title>News</title></channel>
  <item rdf:about="https://news.example.net/story/42">
    <title>Story</title><link>https://news.example.net/story/42</link>
    <dc:date>2026-01-02</dc:date><dc:subject>World</dc:subject>
  </item>
</rdf:RDF>`;
    const feed = readFeed(rdf, 'https://news.example.net/rss');
    expect(feed).toMatchObject({ format: 'rdf', title: 'News' });
    expect(feed.records[0]).toMatchObject({
      id: 'https://news.example.net/story/42',
      guid: 'https://news.example.net/story/42',
      published: '2026-01-02T00:00:00+00:00',
      categories: ['World'],
      // Its only named step is digits, so its title makes it.
      slug: 'story'
    });
  });

  it('refuses entity declarations, but passes over an outside DTD', () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]><rss><channel><item><title>&b;</title></item></channel></rss>`;
    expect(() => readFeed(bomb, FEED)).toThrow(FeedError);
    const xxe = `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel><item><title>&x;</title></item></channel></rss>`;
    expect(() => readFeed(xxe, FEED)).toThrow(/document type/);
    const rss091 = `<?xml version="1.0"?>
<!DOCTYPE rss PUBLIC "-//Netscape Communications//DTD RSS 0.91//EN" "http://my.netscape.com/publish/formats/rss-0.91.dtd">
<rss version="0.91"><channel><title>Old</title><item><title>Kept &amp; read</title><link>https://old.example.com/a</link></item></channel></rss>`;
    expect(readFeed(rss091, FEED).records[0].title).toBe('Kept & read');
  });

  it('refuses XML that is no feed', () => {
    expect(() => readFeed('<html><body/></html>', FEED)).toThrow(/isn’t an RSS or Atom feed/);
    expect(() => readFeed('not xml at all <', FEED)).toThrow(FeedError);
  });

  it('keeps the first items the feed lists, as many as asked', () => {
    const items = Array.from(
      { length: 30 },
      (_, i) => `<item><title>Post ${i}</title><guid>g${i}</guid><pubDate>${feedDay(i)}</pubDate></item>`
    ).join('');
    const feed = readFeed(`<rss><channel>${items}</channel></rss>`, FEED, { maxItems: 10 });
    expect(feed.records.map((r) => r.id)).toEqual(Array.from({ length: 10 }, (_, i) => `g${i}`));
    // Any count asked outside 10 to 200 is held to it.
    expect(readFeed(`<rss><channel>${items}</channel></rss>`, FEED, { maxItems: 3 }).records).toHaveLength(10);
  });

  it('gives each item its address’s stem, reading a repeated GUID once', () => {
    const feed = readFeed(
      `<rss><channel>
        <item><title>Hello</title><guid>c</guid></item>
        <item><title>Hello</title><guid>b</guid></item>
        <item><title>Hello!</title><guid>a</guid></item>
        <item><title>Hello again</title><guid>a</guid></item>
      </channel></rss>`,
      FEED,
      { slugFrom: 'title' }
    );
    // Numbered only when an entry is made, against every address held then (source-reconcile).
    expect(feed.records.map((r) => [r.id, r.slug])).toEqual([
      ['c', 'hello'],
      ['b', 'hello'],
      ['a', 'hello']
    ]);
  });

  it('refuses an RSS document with no channel, rather than reading it as a feed with no items', () => {
    expect(() => readFeed('<rss version="2.0"/>', FEED)).toThrow(/has no channel/);
    expect(() => readFeed('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/>', FEED)).toThrow(/has no channel/);
    // An Atom feed with no entries is one.
    expect(readFeed('<feed xmlns="http://www.w3.org/2005/Atom"><title>Quiet</title></feed>', FEED).records).toEqual([]);
  });

  it('keeps a picture sent as an enclosure as the item’s picture and its enclosure', () => {
    const [r] = readFeed(
      `<rss><channel><item><title>Pic</title><guid>p</guid><enclosure url="/a.png" type="image/png" length="1"/></item></channel></rss>`,
      FEED
    ).records;
    expect(r).toMatchObject({
      image: 'https://blog.example.com/a.png',
      enclosure: 'https://blog.example.com/a.png',
      enclosureType: 'image/png'
    });
  });

  it('reads an XHTML element’s addresses against its own xml:base', () => {
    const [r] = readFeed(
      `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>x</id><title>T</title>
        <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p xml:base="https://cdn.example.org/media/"><img src="pic.jpg"/></p></div></content>
      </entry></feed>`,
      'https://site.example.org/atom.xml'
    ).records;
    expect(r.content).toContain('src="https://cdn.example.org/media/pic.jpg"');
    expect(r.image).toBe('https://cdn.example.org/media/pic.jpg');
  });

  it('knows an item with no GUID or link by what it holds, the same each time', () => {
    const xml = `<rss><channel><item><description>Only words</description></item></channel></rss>`;
    const a = readFeed(xml, FEED).records[0];
    expect(a.id).toMatch(/^feed:[0-9a-f]{32}$/);
    expect(readFeed(xml, FEED).records[0].id).toBe(a.id);
    expect(a.title).toBe('Only words');
  });
});

const feedDay = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toUTCString();

describe('feedDate', () => {
  it('reads RFC 822 and RFC 3339 in their own zone', () => {
    expect(feedDate('Sat, 07 Sep 2002 00:00:01 EDT')).toBe('2002-09-07T00:00:01-04:00');
    expect(feedDate('7 Sep 02 10:00 +0530')).toBe('2002-09-07T10:00:00+05:30');
    expect(feedDate('2026-02-30T00:00:00Z')).toBeUndefined();
    expect(feedDate('soon')).toBeUndefined();
  });
});

describe('cleanHtml', () => {
  it('drops unsafe addresses however they are hidden', () => {
    const out = cleanHtml(
      `<a href=" jav&#x61;script:alert(1)">a</a><a href="java\tscript:x">b</a><img srcset="data:x 1x, /a.png 2x"><a href="#top">c</a><a href="mailto:a@b.c">d</a>`,
      'https://x.example/'
    );
    expect(out).toBe('<a>a</a><a>b</a><img><a href="#top">c</a><a href="mailto:a@b.c">d</a>');
  });
});

describe('discoverFeeds', () => {
  it('finds the feeds a page names, against its base', () => {
    const html = `<!doctype html><html><head>
      <base href="https://www.example.com/blog/">
      <!-- <link rel="alternate" type="application/rss+xml" href="/hidden.xml"> -->
      <link rel="alternate" type="application/rss+xml" title="Posts &amp; news" href="feed/">
      <link rel="alternate" type="application/rss+xml" href="feed/">
      <link rel=alternate type="application/atom+xml" href="https://www.example.com/atom.xml">
      <link rel="alternate" type="text/html" hreflang="fr" href="/fr/">
      <link rel="alternate" type="application/rss+xml" href="javascript:alert(1)">
      <link rel="stylesheet" href="/s.css">
    </head><body><link rel="alternate" type="application/rss+xml" href="/body.xml"></body></html>`;
    expect(discoverFeeds(html, 'https://www.example.com/')).toEqual([
      { url: 'https://www.example.com/blog/feed/', format: 'rss', title: 'Posts & news' },
      { url: 'https://www.example.com/atom.xml', format: 'atom' }
    ]);
  });
});

describe('looksLikeFeed', () => {
  it('tells a feed by its root element', () => {
    expect(looksLikeFeed(RSS)).toBe(true);
    expect(looksLikeFeed('<!-- <rss> --><html><body></body></html>')).toBe(false);
    expect(looksLikeFeed('<?xml version="1.0"?><!-- c --><feed xmlns="http://www.w3.org/2005/Atom"/>')).toBe(true);
    expect(looksLikeFeed('<!doctype html><html></html>')).toBe(false);
  });
});
