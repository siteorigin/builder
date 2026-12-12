/**
 * A blog or news feed as a source (#4557), read by the sync worker through safe-fetch on a network of the test's: a
 * feed's items become entries by the kind's own mapping, a website's address offers the feeds its page names without
 * reading any of them, a redirect may lead to another server but never from https to http, and nothing on this
 * computer or the local network is ever asked.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { runSync, type ImageFetcher } from '../../src/main/sources/run';
import { ADAPTERS } from '../../src/main/sources/adapters';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import type { SafeFetch } from '../../src/main/safe-fetch/types';
import { effectiveMapping } from '../../src/shared/sources';
import { cannedWeb, closeCannedWebs, testNetwork } from './safe-fetch-harness';

afterEach(() => closeCannedWebs());

const FEED = 'https://blog.example.com/feed/';
const SITE = 'https://blog.example.com/';

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>Example Blog</title>
  <item>
    <title>Spring opening</title>
    <link>https://blog.example.com/2026/04/spring-opening/</link>
    <guid isPermaLink="false">https://blog.example.com/?p=7</guid>
    <pubDate>Wed, 01 Apr 2026 23:30:00 -0700</pubDate>
    <dc:creator>Sam Lee</dc:creator>
    <description><![CDATA[We open on <b>Monday</b>.]]></description>
    <content:encoded><![CDATA[<p>We open on <a href="/hours/">Monday</a>.</p><p><img src="/img/door.jpg" alt="The door"></p>]]></content:encoded>
  </item>
</channel>
</rss>`;

const PAGE = `<!doctype html><html><head><title>Example</title>
<link rel="alternate" type="application/rss+xml" title="Posts" href="/gone.xml">
<link rel="alternate" type="application/atom+xml" title="Atom" href="https://feeds.example.net/atom">
</head><body>Hi</body></html>`;

const noImages: ImageFetcher = async () => {
  throw new Error('no picture is fetched here');
};

const reply = (body: string, type = 'application/rss+xml; charset=utf-8', status = 200) =>
  new Response(body, { status, headers: { 'content-type': type } });

const request = (url: string, more: Partial<SyncRequest> = {}): SyncRequest => ({
  id: 1,
  adapter: 'feed',
  config: { url },
  mapping: effectiveMapping('feed', undefined),
  secrets: {},
  known: {},
  mode: 'sample',
  ...more
});

const run = (req: SyncRequest, safeFetch: SafeFetch) => runSync(req, { adapters: ADAPTERS, fetchImage: noImages, safeFetch });
const failure = (r: SyncReply) => (r.ok ? null : { code: r.code, detail: r.detail ?? '' });

describe('a blog or news feed as a source (#4557)', () => {
  it('reads each item into an entry by the kind’s own mapping', async () => {
    const web = await cannedWeb({ [FEED]: () => reply(RSS) });
    const r = await run(request(FEED), web.fetch);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [entry] = r.records;
    expect(entry).toMatchObject({
      externalId: 'https://blog.example.com/?p=7',
      title: 'Spring opening',
      slug: 'spring-opening',
      // The day its author wrote, not the day it was in UTC.
      publishedAt: '2026-04-01',
      author: 'Sam Lee',
      excerpt: 'We open on Monday .',
      featuredImage: { $image: { url: 'https://blog.example.com/img/door.jpg' } }
    });
    expect(JSON.stringify(entry.body)).toContain('https://blog.example.com/hours/');
    expect(r.raw?.[0]).toMatchObject({ id: 'https://blog.example.com/?p=7', link: 'https://blog.example.com/2026/04/spring-opening/' });
    expect(r.feeds).toBeUndefined();
  });

  it('never reads a feed by a page’s charset written in its comments', async () => {
    const body = `<!-- <meta charset="windows-1252"> ${'x'.repeat(5000)} --><rss><channel><item><title>Café</title><guid>g</guid></item></channel></rss>`;
    const web = await cannedWeb({ [FEED]: () => reply(body, 'application/rss+xml') });
    const r = await run(request(FEED), web.fetch);
    expect(r.ok && r.records[0].title).toBe('Café');
  });

  it('reads a feed its server calls a web page, by what it is', async () => {
    const web = await cannedWeb({ [FEED]: () => reply(RSS, 'text/html; charset=utf-8') });
    expect((await run(request(FEED), web.fetch)).ok).toBe(true);
  });

  it('offers a website’s feeds without reading any of them', async () => {
    const web = await cannedWeb({
      [SITE]: () => reply(PAGE, 'text/html; charset=utf-8'),
      'https://blog.example.com/gone.xml': () => reply('', 'text/plain', 404)
    });
    const r = await run(request(SITE), web.fetch);
    expect(failure(r)).toEqual({ code: 'invalid', detail: expect.stringContaining('is a website, not a feed: its page names 2 feeds') });
    expect(!r.ok && r.feeds).toEqual({
      page: SITE,
      feeds: [
        { url: 'https://blog.example.com/gone.xml', format: 'rss', title: 'Posts' },
        { url: 'https://feeds.example.net/atom', format: 'atom', title: 'Atom' }
      ]
    });
    // Only the page: neither feed is read until one is chosen.
    expect(web.asked).toEqual([SITE]);
    // A sync of a website stops the same way, before any entry is touched, and offers nothing.
    const s = await run(request(SITE, { mode: 'sync' }), web.fetch);
    expect(failure(s)).toMatchObject({ code: 'invalid' });
    expect(!s.ok && s.feeds).toBeUndefined();
  });

  it('says so of a web page that names no feed', async () => {
    const web = await cannedWeb({ [SITE]: () => reply('<html><head></head><body>x</body></html>', 'text/html') });
    expect(failure(await run(request(SITE), web.fetch))).toEqual({
      code: 'invalid',
      detail: expect.stringContaining('names no RSS or Atom feed')
    });
  });

  it('follows a redirect to another server, but never from https to http', async () => {
    const moved = 'https://feeds.example.net/blog';
    const web = await cannedWeb({
      [FEED]: () => new Response(null, { status: 301, headers: { location: moved } }),
      [moved]: () => reply(RSS)
    });
    expect((await run(request(FEED), web.fetch)).ok).toBe(true);
    expect(web.asked).toEqual([FEED, moved]);
    await closeCannedWebs();
    const down = await cannedWeb({
      [FEED]: () => new Response(null, { status: 302, headers: { location: 'http://blog.example.com/feed/' } }),
      'http://blog.example.com/feed/': () => reply(RSS)
    });
    expect(failure(await run(request(FEED), down.fetch))).toEqual({
      code: 'failed',
      detail: 'its address redirects from https to http, which a sync never follows'
    });
    expect(down.asked).toEqual([FEED]);
  });

  it('never asks this computer or the local network', async () => {
    const lan = testNetwork({ resolve: { 'blog.example.com': ['192.168.1.20'] } });
    expect(failure(await run(request(FEED), lan.fetch))).toMatchObject({
      code: 'failed',
      detail: expect.stringContaining('private network')
    });
    expect(lan.dialled).toEqual([]);
  });

  it('never reads part of a feed, or a feed with no channel, as the whole of one', async () => {
    const web = await cannedWeb({
      [FEED]: () => reply(RSS, 'application/rss+xml', 206),
      'https://blog.example.com/created': () => reply(RSS, 'application/rss+xml', 201),
      'https://blog.example.com/empty': () => reply('<rss version="2.0"/>')
    });
    expect(failure(await run(request(FEED, { mode: 'sync' }), web.fetch))).toEqual({
      code: 'failed',
      detail: 'the server answered 206, not with the whole feed'
    });
    expect(failure(await run(request('https://blog.example.com/created', { mode: 'sync' }), web.fetch))).toMatchObject({
      detail: 'the server answered 201, not with the whole feed'
    });
    expect(failure(await run(request('https://blog.example.com/empty', { mode: 'sync' }), web.fetch))).toEqual({
      code: 'invalid',
      detail: expect.stringContaining('has no channel')
    });
  });

  it('keeps the items the settings ask for, and makes addresses from what they say', async () => {
    const items = Array.from(
      { length: 30 },
      (_, i) => `<item><title>Post ${i}</title><guid>tag:x,2026:${i}</guid><link>https://blog.example.com/p/${i}/</link></item>`
    ).join('');
    const web = await cannedWeb({ [FEED]: () => reply(`<rss><channel>${items}</channel></rss>`) });
    const r = await run(request(FEED, { config: { url: FEED, maxItems: 25, slugFrom: 'title' }, mode: 'sync' }), web.fetch);
    expect(r.ok && r.records.map((x) => x.slug)).toEqual(Array.from({ length: 25 }, (_, i) => `post-${i}`));
    const g = await run(request(FEED, { config: { url: FEED, maxItems: 10, slugFrom: 'guid' }, mode: 'sync' }), web.fetch);
    expect(g.ok && g.records.map((x) => x.slug)).toEqual(Array.from({ length: 10 }, (_, i) => `tag-x-2026-${i}`));
  });
  it('keeps a title’s text written as a tag, and titles an untitled item whose description is only a tag (#5563)', async () => {
    const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Blog</title><id>urn:blog</id><updated>2026-04-01T00:00:00Z</updated>
<entry><id>urn:1</id><updated>2026-04-01T00:00:00Z</updated><link href="https://blog.example.com/a"/>
<title type="text">Use &lt;br /&gt; for breaks</title></entry>
<entry><id>urn:2</id><updated>2026-04-01T00:00:00Z</updated><link href="https://blog.example.com/b"/>
<title type="html">Use &lt;b&gt;bold&lt;/b&gt; &amp;lt;b&amp;gt; for bold</title></entry></feed>`;
    const rss = `<rss version="2.0"><channel><title>Blog</title>
<item><title>Why x &lt;y&gt; matters</title><guid>g1</guid></item>
<item><link>http://www.example.com/</link><description><![CDATA[<code>&lt;br /></code>]]></description></item>
<item><guid>g3</guid><link>https://blog.example.com/c</link><pubDate>Mon, 01 Jun 2026 00:00:00 GMT</pubDate><description><![CDATA[<p> </p>]]></description></item>
</channel></rss>`;
    const web = await cannedWeb({ [FEED]: () => reply(atom, 'application/atom+xml'), [SITE]: () => reply(rss) });
    const a = await run(request(FEED, { mode: 'sync' }), web.fetch);
    expect(failure(a)).toBeNull();
    expect(a.ok && a.records.map((x) => x.title)).toEqual(['Use <br /> for breaks', 'Use bold <b> for bold']);
    const r = await run(request(SITE, { mode: 'sync' }), web.fetch);
    expect(failure(r)).toBeNull();
    expect(r.ok && r.records.map((x) => x.title)).toEqual(['Why x <y> matters', '<br />', 'https://blog.example.com/c']);
  });
});
