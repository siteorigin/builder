/**
 * The exported sitemap (#596): well-formed XML listing what the shared visibility contract says it lists, each page and
 * entry with the day it last changed when that is known, and each version of a translated page with the same set of
 * alternate-language links (its own among them, and `x-default` for the version in the site's language).
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { generateProject, generateSitemap } from '@generator/index';
import { sitemapCoverage, type SitemapRow } from '@generator/sitemap';
import { copy, run, seoSite } from './fixtures/seo-site';
import { assertWellFormed } from './fixtures/xml';

const SITE = 'https://example.com/studio';
const XHTML = 'http://www.w3.org/1999/xhtml';

/** Each listed address with its date and alternate links, in sitemap order; the sitemap checked well-formed first. */
function sitemapOf(s: ProjectState) {
  const xml = generateSitemap(s);
  expect(xml).not.toBeNull();
  expect(assertWellFormed(xml!)).toBe('urlset');
  expect(xml).toMatch(
    /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9"(?: xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml")?>\n/
  );
  const urls = [...xml!.matchAll(/<url>([\s\S]*?)<\/url>/g)]
    .map(([, body]) => {
      // One address and at most one date each.
      expect(body.match(/<loc>/g)).toHaveLength(1);
      expect((body.match(/<lastmod>/g) ?? []).length).toBeLessThan(2);
      expect((body.match(/<xhtml:link /g) ?? []).length).toBe(
        [...body.matchAll(/<xhtml:link rel="alternate" hreflang="[^"]+" href="[^"]+"\/>/g)].length
      );
      return body;
    })
    .map((body) => ({
      loc: body.match(/<loc>([^<]*)<\/loc>/)![1],
      lastmod: body.match(/<lastmod>([^<]*)<\/lastmod>/)?.[1] ?? null,
      links: [...body.matchAll(/<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\/>/g)].map((m) => [m[1], m[2]])
    }));
  expect(new Set(urls.map((u) => u.loc)).size, 'each address is listed once').toBe(urls.length);
  return { xml: xml!, urls, at: (loc: string) => urls.find((u) => u.loc === SITE + loc) };
}

/** The fixture's site with a new page, a hidden page, a page that copies another site, and a draft. */
function singleLanguage() {
  const { state, services, home } = seoSite();
  const s = run(
    state,
    { type: 'page.create', pageId: 'pg_opening', title: 'Opening day', route: '/opening-day/' },
    { type: 'page.create', pageId: 'pg_hidden', title: 'Thank you', route: '/thank-you/' },
    { type: 'page.update', pageId: 'pg_hidden', noindex: true },
    { type: 'page.create', pageId: 'pg_copied', title: 'Press', route: '/press/' },
    { type: 'page.update', pageId: 'pg_copied', canonical: 'https://news.example.org/riverside-studio/' },
    { type: 'page.create', pageId: 'pg_plans', title: 'Plans', route: '/plans/' },
    { type: 'page.update', pageId: 'pg_plans', draft: true },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_quiet', title: 'Quiet notes', publishedAt: '2027-02-01', draft: false },
    { type: 'entry.update', collectionId: 'posts', entryId: 'en_quiet', noindex: true }
  );
  return { s, services, home };
}

/**
 * The fixture with Services in French and German too, linked as one set, and the English version moved last so the
 * set's first version is not the one in the site's language.
 */
function multiLanguage() {
  const { state, services, home } = seoSite();
  let s = run(
    state,
    { type: 'page.create', pageId: 'pg_french', title: 'Services FR', route: '/fr/services/' },
    { type: 'page.update', pageId: 'pg_french', language: 'fr', linkTranslationTo: services },
    { type: 'page.create', pageId: 'pg_german', title: 'Leistungen', route: '/de/leistungen/' },
    { type: 'page.update', pageId: 'pg_german', language: 'de', linkTranslationTo: services }
  );
  s = run(s, { type: 'page.reorder', pageIds: [home, 'pg_french', 'pg_german', services] });
  return { s, services, home };
}

describe('sitemap.xml', () => {
  it('lists a single-language site’s pages and posts with the day each last changed, and nothing it should not', () => {
    const { s, services } = singleLanguage();
    const { xml, urls, at } = sitemapOf(s);
    expect(xml).not.toContain('xmlns:xhtml');
    expect(xml).not.toContain('xhtml:link');
    // A page is dated by its revision date alone; one without it has none made up.
    expect(at('/opening-day/')).toMatchObject({ lastmod: null, links: [] });
    expect(at('/')?.lastmod).toBeNull();
    expect(at('/services/')?.lastmod).toBeNull();
    expect(at('/blog/spring-pottery-classes/')?.lastmod).toBe('2027-03-02');
    // Left out: a page and a post hidden from search engines, a copy of another site's page, a draft.
    for (const gone of ['/thank-you/', '/press/', '/plans/', '/blog/quiet-notes/']) expect(at(gone), gone).toBeUndefined();
    // Pages first in site order, then posts, then the blog's archive.
    expect(urls.map((u) => u.loc.slice(SITE.length))).toEqual([
      '/',
      '/services/',
      '/opening-day/',
      '/blog/spring-pottery-classes/',
      '/blog/'
    ]);

    const revised = run(
      s,
      { type: 'page.update', pageId: 'pg_opening', updatedAt: '2027-01-20' },
      { type: 'page.update', pageId: services, updatedAt: '2027-02-05' }
    );
    expect(sitemapOf(revised).at('/opening-day/')?.lastmod).toBe('2027-01-20');
    expect(sitemapOf(revised).at('/services/')?.lastmod).toBe('2027-02-05');
  });

  it('gives every listed version of a translated page the same alternates, with x-default for the site language', () => {
    const { s } = multiLanguage();
    const { xml, at } = sitemapOf(s);
    expect(xml).toContain(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="${XHTML}">`);
    const set = [
      ['fr', `${SITE}/fr/services/`],
      ['de', `${SITE}/de/leistungen/`],
      ['en', `${SITE}/services/`],
      ['x-default', `${SITE}/services/`]
    ];
    for (const loc of ['/fr/services/', '/de/leistungen/', '/services/']) expect(at(loc)?.links, loc).toEqual(set);
    // Pages without translations, and posts, carry none.
    expect(at('/')?.links).toEqual([]);
    expect(at('/blog/spring-pottery-classes/')).toMatchObject({ lastmod: '2027-03-02', links: [] });
    expect(at('/blog/')?.links).toEqual([]);
  });

  it('names only the versions it lists, and none once a set is down to one', () => {
    const { s, services } = multiLanguage();
    // English hidden from search engines: French and German still name each other, with no fallback to name.
    const hidden = sitemapOf(run(s, { type: 'page.update', pageId: services, noindex: true }));
    expect(hidden.at('/services/')).toBeUndefined();
    const pair = [
      ['fr', `${SITE}/fr/services/`],
      ['de', `${SITE}/de/leistungen/`]
    ];
    expect(hidden.at('/fr/services/')?.links).toEqual(pair);
    expect(hidden.at('/de/leistungen/')?.links).toEqual(pair);
    expect(hidden.xml).not.toContain('x-default');

    // German a draft, French a copy of an address elsewhere: English is left alone, with no links and no namespace.
    const alone = sitemapOf(
      run(
        s,
        { type: 'page.update', pageId: 'pg_german', draft: true },
        { type: 'page.update', pageId: 'pg_french', canonical: 'https://example.fr/services/' }
      )
    );
    expect(alone.at('/de/leistungen/')).toBeUndefined();
    expect(alone.at('/fr/services/')).toBeUndefined();
    expect(alone.at('/services/')?.links).toEqual([]);
    expect(alone.xml).not.toContain('xmlns:xhtml');
  });

  it('dates a translated page and links its versions on the same entry', () => {
    const { s } = multiLanguage();
    const dated = sitemapOf(run(s, { type: 'page.update', pageId: 'pg_french', updatedAt: '2027-04-01' }));
    expect(dated.at('/fr/services/')).toMatchObject({
      lastmod: '2027-04-01',
      links: [expect.anything(), expect.anything(), expect.anything(), expect.anything()]
    });
    expect(dated.at('/de/leistungen/')?.lastmod).toBeNull();
  });

  it('names the version in the site’s language as x-default, whatever that language is', () => {
    const { s, services } = multiLanguage();
    // Edited by hand: the site in German, Services in English by its own choice.
    const german = copy(s);
    german.site.language = 'de';
    german.pages[services].language = 'en';
    const { at } = sitemapOf(german);
    expect(at('/services/')?.links).toEqual([
      ['fr', `${SITE}/fr/services/`],
      ['de', `${SITE}/de/leistungen/`],
      ['en', `${SITE}/services/`],
      ['x-default', `${SITE}/de/leistungen/`]
    ]);
    // Language codes compare without regard to case.
    const upper = copy(s);
    upper.site.language = 'EN';
    expect(sitemapOf(upper).at('/fr/services/')?.links.at(-1)).toEqual(['x-default', `${SITE}/services/`]);
  });

  it('keeps each translation set to itself, and links none of a set whose listed versions share a language', () => {
    const { s, home } = multiLanguage();
    const two = run(
      s,
      { type: 'page.create', pageId: 'pg_accueil', title: 'Accueil', route: '/fr/' },
      { type: 'page.update', pageId: 'pg_accueil', language: 'fr', linkTranslationTo: home }
    );
    const both = sitemapOf(two);
    const homeSet = [
      ['en', `${SITE}/`],
      ['fr', `${SITE}/fr/`],
      ['x-default', `${SITE}/`]
    ];
    expect(both.at('/')?.links).toEqual(homeSet);
    expect(both.at('/fr/')?.links).toEqual(homeSet);
    expect(both.at('/services/')?.links).toHaveLength(4);
    expect(both.at('/services/')?.links.map(([, href]) => href)).not.toContain(`${SITE}/fr/`);

    // Edited by hand: German retagged "FR", the same language as the French version in other letters.
    const clash = copy(two);
    clash.pages.pg_german.language = 'FR';
    const clashed = sitemapOf(clash);
    for (const loc of ['/services/', '/fr/services/', '/de/leistungen/']) expect(clashed.at(loc)?.links, loc).toEqual([]);
    // The other set is not affected.
    expect(clashed.at('/')?.links).toEqual(homeSet);
  });

  it('ships the same sitemap in the exported project, for a single-language and a multi-language site', () => {
    for (const { s } of [singleLanguage(), multiLanguage()]) {
      const file = generateProject(s).get('static/sitemap.xml')!;
      expect(file).toBe(generateSitemap(s));
      assertWellFormed(file);
    }
  });

  it('rejects malformed documents, so a pass means something', () => {
    const ok = '<?xml version="1.0" encoding="UTF-8"?>\n<a xmlns:x="u"><x:b c="1"/></a>\n';
    expect(() => assertWellFormed(ok)).not.toThrow();
    for (const bad of [
      ok.replace(' xmlns:x="u"', ''),
      ok.replace('c="1"', 'c="a&b"'),
      ok.replace('</a>', '</b>'),
      ok.replace('</a>\n', '</a>\n<a/>'),
      ok.replace('<x:b c="1"/>', '<x:b c="1" c="2"/>'),
      ok.replace('<?xml version="1.0" encoding="UTF-8"?>\n', ''),
      ok.replace('<x:b c="1"/>', '<x:b c="1"/>a & b'),
      ok.replace('<x:b c="1"/>', '<x:b c="1"/>&#0;'),
      ok.replace('</a>\n', '</a>\njunk'),
      ok.replace('</a>\n', ''),
      ok.replace('</a>', '</a\u00a0>')
    ])
      expect(() => assertWellFormed(bad), bad).toThrow();
  });
});

describe('sitemap coverage (#4550)', () => {
  /** Each row by its path, with what the inspector shows of it. */
  const byPath = (rows: SitemapRow[]) => new Map(rows.map((r) => [r.path, r]));

  it('lists exactly what the XML lists, and says why each other page, post and archive is left out', () => {
    const { s } = singleLanguage();
    const coverage = sitemapCoverage(s);
    expect(coverage.blocked).toBeNull();
    // The XML is the generated sitemap, byte for byte.
    expect(coverage.xml).toBe(generateSitemap(s));
    const { urls } = sitemapOf(s);
    const listed = coverage.rows.filter((r) => !r.excluded);
    expect(new Set(listed.map((r) => r.url))).toEqual(new Set(urls.map((u) => u.loc)));
    expect(listed).toHaveLength(urls.length);
    const rows = byPath(coverage.rows);
    expect(rows.get('/thank-you/')).toMatchObject({ kind: 'page', label: 'Thank you', excluded: 'hidden' });
    expect(rows.get('/press/')).toMatchObject({ kind: 'page', excluded: 'canonical', url: 'https://news.example.org/riverside-studio/' });
    expect(rows.get('/plans/')).toMatchObject({ kind: 'page', excluded: 'draft' });
    expect(rows.get('/blog/quiet-notes/')).toMatchObject({ kind: 'entry', label: 'Quiet notes', excluded: 'hidden' });
    expect(rows.get('/blog/spring-pottery-classes/')).toMatchObject({ kind: 'entry', excluded: null, lastmod: '2027-03-02' });
    expect(rows.get('/blog/')).toMatchObject({ kind: 'archive', excluded: null, lastmod: null, url: `${SITE}/blog/` });
    expect(rows.get('/opening-day/')).toMatchObject({ kind: 'page', excluded: null, url: `${SITE}/opening-day/` });
    // Pages in site order first, then posts, then archives.
    const kinds = coverage.rows.map((r) => r.kind);
    expect(kinds).toEqual([...kinds].sort((a, b) => ['page', 'entry', 'archive'].indexOf(a) - ['page', 'entry', 'archive'].indexOf(b)));
    // Each row once.
    expect(new Set(coverage.rows.map((r) => r.key)).size).toBe(coverage.rows.length);
  });

  it('names robots.txt where it closes an address, for a page and for an archive', () => {
    const { s } = singleLanguage();
    const closed = run(s, { type: 'site.update', crawlerPolicy: { preset: 'custom', disallowPaths: ['/opening-day/', '/blog/'] } });
    const coverage = sitemapCoverage(closed);
    const rows = byPath(coverage.rows);
    expect(rows.get('/opening-day/')?.excluded).toBe('closed');
    expect(rows.get('/blog/')?.excluded).toBe('closed');
    expect(coverage.xml).toBe(generateSitemap(closed));
    expect(coverage.xml).not.toContain('/opening-day/');
    // Hidden as well, it says so first, and showing it to search engines would still leave robots.txt in the way.
    const both = sitemapCoverage(run(closed, { type: 'page.update', pageId: 'pg_opening', noindex: true }));
    expect(byPath(both.rows).get('/opening-day/')).toMatchObject({ excluded: 'hidden', whenShown: 'closed' });
    // Hidden alone, nothing would.
    expect(byPath(both.rows).get('/thank-you/')).toMatchObject({ excluded: 'hidden', whenShown: null });
    // A post under the closed /blog/ is closed too, behind its own setting.
    expect(byPath(both.rows).get('/blog/quiet-notes/')).toMatchObject({ excluded: 'hidden', whenShown: 'closed' });
    expect(byPath(both.rows).get('/blog/spring-pottery-classes/')?.excluded).toBe('closed');
  });

  it('has no XML without a public URL or while the site is hidden, and says so on every row', () => {
    const { s } = singleLanguage();
    const noUrl = sitemapCoverage(run(s, { type: 'site.update', baseUrl: '' }));
    expect(noUrl).toMatchObject({ xml: null, blocked: 'no-url' });
    const rows = byPath(noUrl.rows);
    expect(rows.get('/opening-day/')?.excluded).toBe('no-url');
    expect(rows.get('/blog/')?.excluded).toBe('no-url');
    // A reason of its own comes first.
    expect(rows.get('/thank-you/')?.excluded).toBe('hidden');
    expect(rows.get('/plans/')?.excluded).toBe('draft');
    // Its canonical override names an address elsewhere, but without a public URL of its own it has none to list.
    expect(rows.get('/press/')).toMatchObject({ excluded: 'no-url', url: null });
    expect(noUrl.rows.every((r) => r.excluded)).toBe(true);

    const hidden = sitemapCoverage(run(s, { type: 'site.update', noindex: true }));
    expect(hidden).toMatchObject({ xml: null, blocked: 'site-hidden' });
    expect(byPath(hidden.rows).get('/opening-day/')?.excluded).toBe('hidden');
    expect(byPath(hidden.rows).get('/plans/')?.excluded).toBe('draft');
    expect(hidden.rows.every((r) => r.excluded)).toBe(true);
  });

  it('lists pages in site order, and gives a listed row the address the sitemap gives it', () => {
    const { s } = singleLanguage();
    // A canonical override naming the page's own address in another spelling keeps it listed, at the generated address.
    const same = run(s, { type: 'page.update', pageId: 'pg_opening', canonical: `${SITE}/opening-day` });
    const coverage = sitemapCoverage(same);
    expect(byPath(coverage.rows).get('/opening-day/')).toMatchObject({ excluded: null, url: `${SITE}/opening-day/` });
    expect(coverage.rows.filter((r) => r.kind === 'page').map((r) => (r.subject as { pageId: string }).pageId)).toEqual(
      same.site.pageOrder
    );
    // Rows in XML order where both list them.
    const locs = sitemapOf(same).urls.map((u) => u.loc);
    expect(coverage.rows.filter((r) => !r.excluded && r.kind === 'page').map((r) => r.url)).toEqual(
      locs.filter((l) => coverage.rows.some((r) => r.kind === 'page' && r.url === l))
    );
  });

  it('keeps a row for a page the site order leaves out, and for a post whose address a page holds, with nothing to copy', () => {
    const { s } = singleLanguage();
    const dropped = copy(s);
    dropped.site.pageOrder = dropped.site.pageOrder.filter((id) => id !== 'pg_opening');
    expect(byPath(sitemapCoverage(dropped).rows).get('/opening-day/')).toMatchObject({ excluded: 'no-url', url: null });
    expect(generateSitemap(dropped)).not.toContain('/opening-day/');

    // Edited by hand: a page given the post's address, which the page keeps.
    const held = copy(s);
    held.pages.pg_opening.route = '/blog/spring-pottery-classes/';
    const rows = sitemapCoverage(held).rows;
    expect(rows.find((r) => r.kind === 'entry' && r.label === 'Spring pottery classes')).toMatchObject({ excluded: 'no-url', url: null });
    expect(rows.find((r) => r.kind === 'page' && r.label === 'Opening day')).toMatchObject({ excluded: null });
  });

  it('leaves out a term’s archive hidden from search engines, every page of it', () => {
    const { s } = singleLanguage();
    const tagged = run(
      s,
      {
        type: 'collection.create',
        collectionId: 'journal',
        name: 'Journal',
        route: '/journal/',
        taxonomies: { tags: { label: 'Tags', terms: { news: { label: 'News' } } } }
      } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'journal',
        entryId: 'en_kiln',
        title: 'New kiln',
        publishedAt: '2026-04-01',
        draft: false,
        terms: { tags: ['news'] }
      } as EditOperation
    );
    const tag = (c: ReturnType<typeof sitemapCoverage>) =>
      c.rows.filter((r) => r.kind === 'archive' && r.subject.kind === 'archive' && r.subject.term?.id === 'news');
    const open = sitemapCoverage(tagged);
    expect(tag(open).length).toBeGreaterThan(0);
    for (const r of tag(open)) expect(r.excluded).toBeNull();
    const hidden = run(tagged, {
      type: 'collection.update',
      collectionId: 'journal',
      termSearch: { taxonomyId: 'tags', termId: 'news', noindex: true }
    } as EditOperation);
    const coverage = sitemapCoverage(hidden);
    for (const r of tag(coverage)) {
      expect(r.excluded).toBe('hidden');
      expect(coverage.xml).not.toContain(`<loc>${r.url}</loc>`);
    }
    expect(coverage.xml).toBe(generateSitemap(hidden));
    for (const r of tag(coverage)) expect(r.whenShown).toBeNull();
    // Closed by robots.txt as well, showing it to search engines would still leave it out.
    const route = tag(coverage)[0].path!;
    const closed = sitemapCoverage(run(hidden, { type: 'site.update', crawlerPolicy: { preset: 'custom', disallowPaths: [route] } }));
    expect(tag(closed)[0]).toMatchObject({ excluded: 'hidden', whenShown: 'closed' });
  });

  it('keeps the multi-language sitemap as it was, alternates and all', () => {
    const { s } = multiLanguage();
    const coverage = sitemapCoverage(s);
    expect(coverage.xml).toBe(generateSitemap(s));
    expect(coverage.rows.filter((r) => !r.excluded).map((r) => r.path)).toEqual(
      expect.arrayContaining(['/fr/services/', '/de/leistungen/', '/services/'])
    );
  });
});
