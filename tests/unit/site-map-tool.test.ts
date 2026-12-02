/** What of a mapped site a map_website result shows (#3282): sections first, then pages a part at a time, within its room. */
import { describe, expect, it } from 'vitest';
import { runMapWebsite, summarize, type MappedSite, type SiteMapPage, type SiteMapReads } from '@agent/site-map-tool';

const page = (path: string, source: SiteMapPage['source'] = 'sitemap', title?: string): SiteMapPage => ({ url: `https://acme.com${path}`, path, source, ...(title ? { title } : {}) });
const siteOf = (pages: SiteMapPage[], over: Partial<MappedSite> = {}): MappedSite => ({ origin: 'https://acme.com', title: 'Acme', pages, sitemaps: ['https://acme.com/sitemap.xml'], failed: [], offSite: 0, partial: null, ...over });
const paths = (content: Record<string, unknown>) => (content.pages as Array<{ path: string }>).map((p) => p.path);
const size = (v: unknown) => JSON.stringify(v).length;

describe('leaving sections out', () => {
  const site = siteOf([page('/'), page('/forum'), page('/forum/topic-1'), page('/forums/x'), page('/forum-news'), page('/th%72ead/9'), page('/thread'), page('/about?forum=1')]);

  it('leaves out a path and what is under it, a whole segment at a time, however the prefix is written', () => {
    const { content } = summarize(site, { exclude: ['/forum'] }, 8000);
    expect(paths(content)).toEqual(['/', '/forums/x', '/forum-news', '/th%72ead/9', '/thread', '/about?forum=1']);
    expect(content).toMatchObject({ total: 6, excluded: 2 });
    for (const exclude of [['/thread/'], ['/thread/*'], ['https://acme.com/thread/'], ['thread']]) expect(paths(summarize(site, { exclude }, 8000).content)).not.toContain('/thread');
    // An escaped path is the path it reads as.
    expect(paths(summarize(site, { exclude: ['/thread/'] }, 8000).content)).not.toContain('/th%72ead/9');
  });
});

describe('a large site', () => {
  const pages = [page('/', 'nav', 'Home'), page('/about', 'nav', 'About'), ...Array.from({ length: 20_000 }, (_, i) => page(`/thread/${i}`)), ...Array.from({ length: 300 }, (_, i) => page(`/blog/post-${i}`))];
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
    expect((without.sections as Array<{ prefix: string; count: number }>).map((g) => [g.prefix, g.count])).toEqual([['/blog/', 300], ['/', 2]]);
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

  it('keeps wide titles and long paths to the room too, and always moves on', () => {
    const wide = siteOf([page(`/${'长'.repeat(3000)}`, 'nav', '漢字'.repeat(500)), ...Array.from({ length: 50 }, (_, i) => page(`/p${i}`, 'nav', '漢字'.repeat(40)))]);
    const first = summarize(wide, {}, 3000);
    expect(paths(first.content)).toHaveLength(1);
    expect(first.content.nextOffset).toBe(1);
    // An address too long to show in full is never one fetch_web_page may read for it.
    expect(first.shown).not.toContain(wide.pages[0].url);
  });
});

describe('map_website', () => {
  const reads = (site: MappedSite, room = 16000) => {
    const granted: string[] = [];
    let took = 0;
    const host: SiteMapReads = { map: async () => ({ ok: true, site }), grant: (urls) => void granted.push(...urls), room: () => room, took: (n) => void (took += n) };
    return { host, granted, took: () => took };
  };

  it('grants the pages a result shows, and takes its room from the step', async () => {
    const r = reads(siteOf([page('/', 'nav'), page('/a'), page('/b')]));
    const out = await runMapWebsite({ url: 'https://acme.com/' }, r.host);
    expect(out).toMatchObject({ ok: true, content: { origin: 'https://acme.com', total: 3, nextOffset: null } });
    expect([...new Set(r.granted)].sort()).toEqual(['https://acme.com/', 'https://acme.com/a', 'https://acme.com/b']);
    expect(r.took()).toBeGreaterThan(0);
  });

  it('is busy once the step has read all the web it may, and refused where nothing may be read', async () => {
    expect(await runMapWebsite({ url: 'https://acme.com/' }, reads(siteOf([]), 0).host)).toMatchObject({ ok: false, content: { error: { code: 'BUSY' } } });
    expect(await runMapWebsite({ url: 'https://acme.com/' }, undefined)).toMatchObject({ ok: false, content: { error: { code: 'SCOPE_MISMATCH' } } });
    const refused: SiteMapReads = { map: async () => ({ ok: false, kind: 'refused', message: 'Private.' }), grant: () => undefined, room: () => 8000, took: () => undefined };
    expect(await runMapWebsite({ url: 'https://10.0.0.1/' }, refused)).toMatchObject({ ok: false, content: { error: { code: 'SCOPE_MISMATCH', message: 'Private.' } } });
  });
});
