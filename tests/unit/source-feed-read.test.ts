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

describe('a hostile feed (#4557 review)', () => {
  const fast = (fn: () => unknown) => {
    const t = Date.now();
    fn();
    return Date.now() - t;
  };

  it('reads text of many `<`, scripts and pictures in one pass', () => {
    const lts = '<'.repeat(2_000_000);
    expect(
      fast(() =>
        readFeed(
          `<rss><channel><item><title>x</title><guid>g</guid><description><![CDATA[${lts}]]></description></item></channel></rss>`,
          FEED
        )
      )
    ).toBeLessThan(3000);
    const scripts = '<script></script>'.repeat(200_000);
    expect(fast(() => cleanHtml(scripts, FEED))).toBeLessThan(3000);
    const imgs = '<img alt=x>'.repeat(200_000);
    expect(
      fast(() =>
        readFeed(
          `<rss><channel><item><title>x</title><guid>g</guid><description><![CDATA[${imgs}]]></description></item></channel></rss>`,
          FEED
        )
      )
    ).toBeLessThan(3000);
  });

  it('declares namespaces on many elements without copying them', () => {
    const decls = Array.from({ length: 5000 }, (_, i) => ` xmlns:p${i}="urn:x"`).join('');
    const items = Array.from({ length: 5000 }, (_, i) => `<p${i}:x xmlns:q="urn:y"/>`).join('');
    expect(
      fast(() => readFeed(`<rss${decls}><channel>${items}<item><title>a</title><guid>g</guid></item></channel></rss>`, FEED))
    ).toBeLessThan(3000);
  });

  it('never lets a post’s text grow past what a feed may hold', () => {
    const base = `https://x.example/${'a'.repeat(2000)}/`;
    const links = '<a href=b>x</a>'.repeat(2000);
    const items = Array.from(
      { length: 200 },
      (_, i) => `<item><title>t</title><guid>g${i}</guid><description><![CDATA[${links}]]></description></item>`
    ).join('');
    expect(() => readFeed(`<rss xml:base="${base}"><channel>${items}</channel></rss>`, FEED, { maxItems: 200 })).toThrow(
      /larger than a sync reads/
    );
  });

  it('drops an address a browser would read past a slash, and a frame’s own document', () => {
    expect(cleanHtml('<a/href="JaVaScRiPt:alert(1)">x</a>', FEED)).toBe('<a>x</a>');
    expect(cleanHtml('<iframe srcdoc="&lt;script&gt;x()&lt;/script&gt;" src="https://v.example/e"></iframe>', FEED)).toBe(
      '<iframe src="https://v.example/e"></iframe>'
    );
    expect(cleanHtml('<object data="x.swf"></object><p>kept</p>', FEED)).toBe('<p>kept</p>');
    expect(cleanHtml('<img srcset="/a.png 1x, /b.png 2x">', FEED)).toBe(
      '<img srcset="https://blog.example.com/a.png 1x, https://blog.example.com/b.png 2x">'
    );
  });

  it('refuses any DOCTYPE but one outside DTD before the document', () => {
    const rss = '<rss><channel><item><title>a</title><guid>g</guid></item></channel></rss>';
    expect(() => readFeed(`<!DOCTYPE rss %p;>${rss}`, FEED)).toThrow(/document type/);
    expect(() => readFeed(`<!DOCTYPE rss SYSTEM "a.dtd"><!DOCTYPE rss SYSTEM "b.dtd">${rss}`, FEED)).toThrow(/document type/);
    expect(() => readFeed(`<!DOCTYPE rss SYSTEM "a[.dtd" [<!ENTITY x "y">]>${rss}`, FEED)).toThrow(/document type/);
    expect(readFeed(`<!DOCTYPE rss SYSTEM "http://x.example/rss.dtd">${rss}`, FEED).records).toHaveLength(1);
  });

  it('reads addresses against the base of the element that has them', () => {
    const [rss] = readFeed(
      `<rss><channel><item><title>a</title><guid>g</guid><link xml:base="https://cdn.example/posts/">one</link></item></channel></rss>`,
      FEED
    ).records;
    expect(rss.link).toBe('https://cdn.example/posts/one');
    const [atom] = readFeed(
      `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>x</id><title>T</title>
        <content src="body" xml:base="https://site.example/wrong/"/>
        <summary type="html" xml:base="https://site.example/right/">&lt;img src="p.jpg"&gt;</summary>
      </entry></feed>`,
      FEED
    ).records;
    expect(atom.content).toBe('<img src="https://site.example/right/p.jpg">');
    // Never a picture a comment holds.
    const [hidden] = readFeed(
      `<rss><channel><item><title>a</title><guid>g</guid><description><![CDATA[<!-- <img src="/old.jpg"> --><p>x</p>]]></description></item></channel></rss>`,
      FEED
    ).records;
    expect(hidden.image).toBeUndefined();
  });

  it('falls back to the summary for content that is no text, and to another title for one that is none', () => {
    const [r] = readFeed(
      `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>x</id><title type="html">&lt;b&gt;&lt;/b&gt;</title>
        <content type="image/png">iVBORw0KGgo=</content><summary>Readable</summary></entry></feed>`,
      FEED
    ).records;
    expect(r.content).toBe('<p>Readable</p>');
    expect(r.title).toBe('Readable');
    // A text title is plain text, however much of it looks like a tag (#5563).
    const [plain] = readFeed(
      `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>x</id><title type="text">&lt;b&gt;</title><summary>Readable</summary></entry></feed>`,
      FEED
    ).records;
    expect(plain.title).toBe('<b>');
    // A summary with no text in it titles nothing: the item's date does, with no link.
    const [dated] = readFeed(
      `<rss><channel><item><guid isPermaLink="false">g</guid><pubDate>Mon, 01 Jun 2026 00:00:00 GMT</pubDate><description><![CDATA[<br /><p> </p>]]></description></item></channel></rss>`,
      FEED
    ).records;
    expect(dated.title).toBe(dated.published);
    expect(dated.title).toBeTruthy();
  });

  it('knows items with no GUID or link by their title and date, two alike as two, and a long GUID by its hash', () => {
    const item = (summary: string) =>
      `<item><title>Same</title><pubDate>Mon, 01 Jun 2026 00:00:00 GMT</pubDate><description>${summary}</description></item>`;
    const twins = readFeed(`<rss><channel>${item('one')}${item('two')}</channel></rss>`, FEED).records;
    expect(twins).toHaveLength(2);
    expect(twins[1].id).toBe(`${twins[0].id}-2`);
    // An edit to its text keeps it the same item.
    expect(readFeed(`<rss><channel>${item('edited')}</channel></rss>`, FEED).records[0].id).toBe(twins[0].id);
    const long = `tag:x,2026:${'a'.repeat(600)}`;
    const [l] = readFeed(`<rss><channel><item><title>L</title><guid>${long}</guid></item></channel></rss>`, FEED).records;
    expect(l.id).toMatch(/^feed:[0-9a-f]{32}$/);
    expect(l.guid).toBe(long);
  });

  it('refuses dates with offsets a clock lacks, or words after them', () => {
    expect(feedDate('2026-05-05T09:30:00.125+99:99')).toBeUndefined();
    expect(feedDate('5 May 2026 09:30 XYZ trailing')).toBeUndefined();
    expect(feedDate('Tue, 05 May 2026 09:30:00 -0800 (PST)')).toBe('2026-05-05T09:30:00-08:00');
    expect(feedDate('2026-05-05')).toBe('2026-05-05T00:00:00+00:00');
  });

  it('keeps at most 200 items, however many are asked', () => {
    const items = Array.from({ length: 250 }, (_, i) => `<item><title>P</title><guid>g${i}</guid></item>`).join('');
    expect(readFeed(`<rss><channel>${items}</channel></rss>`, FEED, { maxItems: 1000 }).records).toHaveLength(200);
  });

  it('finds feeds in a page’s own text, never in its title or by a type that is no feed’s', () => {
    const html = `<html><head><title>İstanbul <link rel="alternate" type="application/rss+xml" href="/fake.xml"></title>
      <link rel="alternate" type="constructor" href="/proto.xml">
      <link rel="stylesheet" type="application/rss+xml" href="/style.xml">
      <link rel="alternate" type="application/rss+xml" href="/real.xml"></head></html>`;
    expect(discoverFeeds(html, 'https://www.example.com/')).toEqual([{ url: 'https://www.example.com/real.xml', format: 'rss' }]);
  });

  it('tells a feed by its root past a long comment', () => {
    expect(looksLikeFeed(`<?xml version="1.0"?><!--${'x'.repeat(80_000)}--><rss version="2.0"/>`)).toBe(true);
  });
});

describe('a hostile feed, again (#4557 review)', () => {
  it('never joins a stray `<` with what follows a dropped element', () => {
    expect(cleanHtml('<<meta>b>example</b>', FEED)).toBe('&lt;b>example</b>');
    expect(cleanHtml('<p>2 < 3</p></script>', FEED)).toBe('<p>2 &lt; 3</p>');
    expect(cleanHtml('<frame src="https://x.example/"><p>Kept</p>', FEED)).toBe('<p>Kept</p>');
    expect(cleanHtml('<p>x</p >', FEED)).toBe('<p>x</p>');
  });

  it('takes only an <img> as a post’s picture', () => {
    const [r] = readFeed(
      `<rss><channel><item><title>a</title><guid>g</guid><description><![CDATA[<img-box src="/placeholder.jpg"><img src="/real.jpg">]]></description></item></channel></rss>`,
      FEED
    ).records;
    expect(r.image).toBe('https://blog.example.com/real.jpg');
  });

  it('reads a title to its own end tag only', () => {
    const html = `<head><title data-x="</title>">A </title-other> <link rel=alternate type=application/rss+xml href=/fake.xml></title>
      <link rel=alternate type=application/rss+xml href=/real.xml></head>`;
    expect(discoverFeeds(html, 'https://www.example.com/').map((f) => f.url)).toEqual(['https://www.example.com/real.xml']);
  });

  it('reads against a base an element declares, even the feed’s own', () => {
    const [r] = readFeed(
      `<rss><channel><item><title>a</title><link>https://blog.example.com/articles/one/</link>
        <guid xml:base="https://cdn.example/post/">entry</guid>
        <description xml:base="./"><![CDATA[<img src="x.jpg">]]></description></item></channel></rss>`,
      FEED
    ).records;
    expect(r.content).toBe('<img src="https://blog.example.com/feed/x.jpg">');
    expect(r.link).toBe('https://blog.example.com/articles/one/');
    const [p] = readFeed(
      `<rss><channel><item><title>a</title><guid xml:base="https://cdn.example/post/">entry</guid></item></channel></rss>`,
      FEED
    ).records;
    expect(p.link).toBe('https://cdn.example/post/entry');
  });

  it('knows two long GUIDs alike but for their ends as two', () => {
    const stem = `tag:x,2026:${'a'.repeat(2100)}`;
    const items = `<item><title>A</title><guid>${stem}1</guid></item><item><title>B</title><guid>${stem}2</guid></item>`;
    const records = readFeed(`<rss><channel>${items}</channel></rss>`, FEED).records;
    expect(records).toHaveLength(2);
    expect(records[0].id).not.toBe(records[1].id);
    expect(records[0].guid).toHaveLength(2048);
  });

  it('keeps an untitled item’s ID when its text is edited', () => {
    const one = (d: string) =>
      readFeed(
        `<rss><channel><item><pubDate>Mon, 01 Jun 2026 00:00:00 GMT</pubDate><description>${d}</description></item></channel></rss>`,
        FEED
      ).records[0].id;
    expect(one('Old')).toBe(one('New'));
  });

  it('takes offsets up to a clock’s, and PUBLIC only with both identifiers', () => {
    expect(feedDate('2026-05-05T09:30:00+14:00')).toBe('2026-05-05T09:30:00+14:00');
    expect(feedDate('2026-05-05T09:30:00+14:59')).toBeUndefined();
    expect(() => readFeed('<!DOCTYPE rss PUBLIC "id"><rss><channel/></rss>', FEED)).toThrow(/document type/);
    expect(
      readFeed(
        '<!DOCTYPE rss PUBLIC "-//Netscape Communications//DTD RSS 0.91//EN" "http://my.netscape.com/publish/formats/rss-0.91.dtd"><rss><channel/></rss>',
        FEED
      ).format
    ).toBe('rss');
  });

  it('never lets XHTML content grow past what a feed may hold', () => {
    const base = `https://x.example/${'a'.repeat(2000)}/`;
    const links = '<a href="b">x</a>'.repeat(20_000);
    expect(() =>
      readFeed(
        `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="${base}"><entry><id>x</id><title>T</title><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">${links}</div></content></entry></feed>`,
        FEED
      )
    ).toThrow(/larger than a sync reads/);
  });
});

describe('a hostile feed, a third time (#4557 review)', () => {
  it('drops declarations from a post, and reads a page’s title past its whole end tag', () => {
    expect(cleanHtml('<!doctype html><p>Hello</p>', FEED)).toBe('<p>Hello</p>');
    const html = `<head><title>T</title data-x="<link rel=alternate type=application/rss+xml href=/fake.xml>">
      <link rel=alternate type=application/rss+xml href=/real.xml></head>`;
    expect(discoverFeeds(html, 'https://www.example.com/').map((f) => f.url)).toEqual(['https://www.example.com/real.xml']);
  });

  it('reads an RSS author’s name in brackets however long, and never its address', () => {
    const name = 'N'.repeat(600);
    const [r] = readFeed(
      `<rss><channel><item><title>a</title><guid>g</guid><author>a@b.example (${name})</author></item></channel></rss>`,
      FEED
    ).records;
    expect(r.author).toBe(name.slice(0, 500));
  });

  it('passes over an xml:base it can’t read, keeping the post’s page as the base', () => {
    const [r] = readFeed(
      `<rss><channel><item xml:base="http://["><title>a</title><link>https://blog.example.com/articles/one/</link><guid>g</guid>
        <description><![CDATA[<img src="x.jpg">]]></description></item></channel></rss>`,
      FEED
    ).records;
    expect(r.content).toBe('<img src="https://blog.example.com/articles/one/x.jpg">');
  });
});

describe('a hostile feed, a fourth time (#4557 review)', () => {
  it('reads an RSS author once, however it is written', () => {
    const author = (a: string) =>
      readFeed(`<rss><channel><item><title>a</title><guid>g</guid><author>${a}</author></item></channel></rss>`, FEED).records[0].author;
    expect(author('a@b.example (Alice)')).toBe('Alice');
    expect(author('a@b.example(Alice)')).toBe('Alice');
    expect(author('"sales(eu)"@example.com (Alice)')).toBe('Alice');
    expect(author('a@b.example')).toBe('a@b.example');
    expect(author('Sam Lee')).toBe('Sam Lee');
    const t = Date.now();
    author(`${'a@'.repeat(200_000)} x (y)`);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('keeps CDATA’s text and a stray `<!` as text', () => {
    expect(cleanHtml('<svg><text><![CDATA[x > y]]></text></svg>', FEED)).toBe('<svg><text>x &gt; y</text></svg>');
    expect(cleanHtml('<p>One <!important text.</p>', FEED)).toBe('<p>One &lt;!important text.</p>');
  });
});
