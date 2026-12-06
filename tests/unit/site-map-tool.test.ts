/** What of a mapped site a map_website result shows (#3282): sections first, then pages a part at a time, within its room. */
import { describe, expect, it, vi } from 'vitest';
import { runMapWebsite, summarize, type MappedSite, type SiteMapPage, type SiteMapReads } from '@agent/site-map-tool';

const page = (path: string, source: SiteMapPage['source'] = 'sitemap', title?: string): SiteMapPage => ({
  url: `https://acme.com${path}`,
  path,
  source,
  ...(title ? { title } : {})
});
const siteOf = (pages: SiteMapPage[], over: Partial<MappedSite> = {}): MappedSite => ({
  origin: 'https://acme.com',
  title: 'Acme',
  pages,
  sitemaps: ['https://acme.com/sitemap.xml'],
  failed: [],
  offSite: 0,
  partial: null,
  ...over
});
const paths = (content: Record<string, unknown>) => (content.pages as Array<{ path: string }>).map((p) => p.path);
/** Room as a result takes it: characters, with those of scripts a model reads a token or more each counted as four. */
const size = (v: unknown) =>
  [...JSON.stringify(v)].reduce((n, c) => n + (c.charCodeAt(0) >= 0x2e80 ? 4 : c.charCodeAt(0) >= 0x80 ? 2 : 1), 0);

describe('leaving sections out', () => {
  const site = siteOf([
    page('/'),
    page('/forum'),
    page('/forum/topic-1'),
    page('/forum?sort=new'),
    page('/forums/x'),
    page('/forum-news'),
    page('/th%72ead/9'),
    page('/thread'),
    page('/about?forum=1'),
    page('/forum%2Farchive')
  ]);

  it('leaves out a path and what is under it, a whole segment at a time, however the prefix is written', () => {
    const { content } = summarize(site, { exclude: ['/forum'] }, 8000);
    // An escaped slash belongs to its segment: "/forum%2Farchive" is a page of its own, not one under /forum.
    expect(paths(content)).toEqual(['/', '/forums/x', '/forum-news', '/th%72ead/9', '/thread', '/about?forum=1', '/forum%2Farchive']);
    expect(content).toMatchObject({ total: 7, excluded: 3 });
    expect(paths(summarize(site, { exclude: ['/forum%2Farchive'] }, 8000).content)).toEqual(
      expect.arrayContaining(['/forum/topic-1', '/forum'])
    );
    expect(paths(summarize(site, { exclude: ['/forum%2Farchive'] }, 8000).content)).not.toContain('/forum%2Farchive');
    // A prefix that names no path leaves nothing out.
    for (const exclude of [['/'], ['//'], ['/*']]) expect(summarize(site, { exclude }, 8000).content.total).toBe(site.pages.length);
    // An empty segment is a segment: "/docs//private" is not "/docs/private".
    const docs = siteOf([page('/docs/private'), page('/docs//private')]);
    expect(paths(summarize(docs, { exclude: ['/docs//private'] }, 8000).content)).toEqual(['/docs/private']);
    for (const exclude of [['/thread/'], ['/thread/*'], ['https://acme.com/thread/'], ['thread']])
      expect(paths(summarize(site, { exclude }, 8000).content)).not.toContain('/thread');
    // An escaped path is the path it reads as.
    expect(paths(summarize(site, { exclude: ['/thread/'] }, 8000).content)).not.toContain('/th%72ead/9');
  });
});

describe('a large site', () => {
  it('compares a path of thousands of segments only as far as its exclusions go', () => {
    const deep = siteOf(Array.from({ length: 46_000 }, (_, i) => page(`/a${'/'.repeat(870)}${i}`)));
    const at = performance.now();
    const { content } = summarize(deep, { exclude: Array.from({ length: 20 }, (_, i) => `/b${i}/c/d`) }, 3000);
    expect(content.total).toBe(46_000);
    expect(performance.now() - at).toBeLessThan(3000);
  });

  const pages = [
    page('/', 'nav', 'Home'),
    page('/about', 'nav', 'About'),
    ...Array.from({ length: 20_000 }, (_, i) => page(`/thread/${i}`)),
    ...Array.from({ length: 300 }, (_, i) => page(`/blog/post-${i}`))
  ];
  const site = siteOf(pages, { partial: 'The site lists more sitemaps than the 12 a map reads.' });

  it('counts every page, keeps those within the limit, and says so', () => {
    const { content } = summarize(site, { limit: 1000 }, 8000);
    expect(content).toMatchObject({ total: 20_302, atLeast: true, beyondLimit: 19_302, sources: { nav: 2, sitemap: 998 } });
    expect(content.sections).toEqual([
      { prefix: '/thread/', count: 998, sample: ['/thread/0', '/thread/1', '/thread/2'] },
      { prefix: '/', count: 2, sample: ['/', '/about'] }
    ]);
    const without = summarize(site, { exclude: ['/thread/'] }, 8000).content;
    expect(without).toMatchObject({ total: 302, excluded: 20_000 });
    expect((without.sections as Array<{ prefix: string; count: number }>).map((g) => [g.prefix, g.count])).toEqual([
      ['/blog/', 300],
      ['/', 2]
    ]);
  });

  it('keeps each result to its room, and reads on through every page kept, each once', () => {
    const seen: string[] = [];
    let offset: number | null = 0;
    for (let calls = 0; offset !== null; calls++) {
      expect(calls).toBeLessThan(200);
      const { content } = summarize(site, { limit: 2000, offset }, 4000);
      expect(size(content)).toBeLessThanOrEqual(4000);
      seen.push(...paths(content));
      offset = content.nextOffset as number | null;
    }
    expect(seen).toEqual(pages.slice(0, 2000).map((p) => p.path));
  });

  it('keeps wide titles, long paths and reasons to the room too, and always moves on', () => {
    const long = new URL(`https://acme.com/${'长'.repeat(80)}`).pathname;
    const wide = siteOf(
      [page(long, 'nav', '漢字'.repeat(500)), ...Array.from({ length: 50 }, (_, i) => page(`/p${i}`, 'nav', '漢字'.repeat(40)))],
      {
        title: '題'.repeat(220),
        partial: 'The map ran out of time before it read every sitemap. '.repeat(10),
        failed: [1, 2, 3].map((n) => ({ url: `https://acme.com/${'s'.repeat(190)}${n}.xml`, reason: 'It answered 503. '.repeat(10) }))
      }
    );
    for (const room of [1500, 1536, 3000]) {
      const first = summarize(wide, {}, room);
      expect(size(first.content)).toBeLessThanOrEqual(room);
      const rows = paths(first.content).length;
      expect(rows).toBeGreaterThanOrEqual(1);
      expect(first.content.nextOffset).toBe(rows);
      // An address too long to show in full is never one fetch_web_page may read for it.
      expect(first.shown).not.toContain(wide.pages[0].url);
    }
  });

  it('gives up its details before its pages when a long origin and reasons crowd a small room', () => {
    const origin = `https://${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.com`;
    const crowded: MappedSite = {
      origin,
      title: '題'.repeat(220),
      partial: 'The map ran out of time before it read every sitemap. '.repeat(10),
      sitemaps: [],
      failed: [1, 2, 3].map((n) => ({ url: `${origin}/${n}.xml`, reason: 'It answered 503.' })),
      offSite: 0,
      pages: Array.from({ length: 30 }, (_, i) => ({ url: `${origin}/s${i}/p`, path: `/s${i}/p`, source: 'sitemap' as const }))
    };
    const out = summarize(crowded, {}, 1500);
    expect(size(out.content)).toBeLessThanOrEqual(1500);
    expect(paths(out.content).length).toBeGreaterThanOrEqual(1);
    // A sample given up with its sections is never one fetch_web_page may read for it.
    expect(out.content.sections).toBeUndefined();
    expect(out.content.sectionsOmitted).toBe(30);
    expect(out.shown).toEqual(crowded.pages.slice(0, paths(out.content).length).map((p) => p.url));
  });

  it('gives a wide section fewer samples rather than leaving out the sections after it', () => {
    const { content } = summarize(
      siteOf([...Array.from({ length: 5 }, (_, i) => page(`/${'d'.repeat(150)}/${'e'.repeat(150)}${i}`)), page('/'), page('/about')]),
      {},
      1500
    );
    const sections = content.sections as Array<{ prefix: string; sample: string[] }>;
    expect(sections.map((g) => g.prefix.length > 100)).toEqual([true, false]);
    expect(sections[0].sample.length).toBeLessThan(3);
    expect(sections[1]).toEqual({ prefix: '/', count: 2, sample: ['/', '/about'] });
  });

  it('shows a long path whole when it fits on its own, and grants it', () => {
    const long = `/page?v=${'a'.repeat(560)}`;
    const out = summarize(siteOf([page('/a'), page(long, 'sitemap')], { partial: 'Short.' }), { offset: 1 }, 1500);
    expect(paths(out.content)).toEqual([long]);
    expect(out.shown).toContain(`https://acme.com${long}`);
  });
});

describe('map_website', () => {
  const reads = (site: MappedSite, room = 16000) => {
    const granted: string[] = [];
    let took = 0;
    const host: SiteMapReads = {
      map: async () => ({ ok: true, site }),
      grant: (urls) => void granted.push(...urls),
      room: () => room,
      took: (n) => void (took += n)
    };
    return { host, granted, took: () => took };
  };

  it('grants the pages a result shows, and takes its room from the step', async () => {
    const r = reads(siteOf([page('/', 'nav'), page('/a'), page('/b')]));
    const out = await runMapWebsite({ url: 'https://acme.com/' }, r.host);
    expect(out).toMatchObject({ ok: true, content: { origin: 'https://acme.com', total: 3, nextOffset: null } });
    expect([...new Set(r.granted)].sort()).toEqual(['https://acme.com/', 'https://acme.com/a', 'https://acme.com/b']);
    expect(r.took()).toBe(size((out as { content: unknown }).content));
    // Its own room is half the step's, less what the result's envelope adds.
    const many = reads(siteOf(Array.from({ length: 2000 }, (_, i) => page(`/p${i}`))), 3000);
    const paged = await runMapWebsite({ url: 'https://acme.com/', limit: 2000, offset: 1000 }, many.host);
    expect(((paged.content as Record<string, unknown>).pages as unknown[]).length).toBeGreaterThan(10);
    expect(size({ ok: true, revision: 0, ...(paged as { content: object }).content })).toBeLessThanOrEqual(1500);
  });

  it('is busy once the step has read all the web it may, and refused where nothing may be read', async () => {
    const busy = reads(siteOf([]), 0);
    const map = vi.spyOn(busy.host, 'map');
    expect(await runMapWebsite({ url: 'https://acme.com/' }, busy.host)).toMatchObject({ ok: false, content: { error: { code: 'BUSY' } } });
    expect(map).not.toHaveBeenCalled();
    expect(await runMapWebsite({ url: 'https://acme.com/' }, undefined)).toMatchObject({
      ok: false,
      content: { error: { code: 'SCOPE_MISMATCH' } }
    });
    const refused: SiteMapReads = {
      map: async () => ({ ok: false, kind: 'refused', message: 'Private.' }),
      grant: () => undefined,
      room: () => 8000,
      took: () => undefined
    };
    expect(await runMapWebsite({ url: 'https://10.0.0.1/' }, refused)).toMatchObject({
      ok: false,
      content: { error: { code: 'SCOPE_MISMATCH', message: 'Private.' } }
    });
  });
});
