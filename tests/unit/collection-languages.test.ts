/**
 * Collections and entries in other languages (#2126): a collection's language (its own, else the translated Home its
 * address is under, else the site's) is what its index, its terms' archives and its entries' pages are in: their
 * <html lang> and dir, the header and footer that language shows, the brand's Home, dates and the site's own words.
 * Collections, and entries, link to their versions in other languages as pages do.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { missingSectionLinks } from '@generator/checks';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import {
  collectionAlternates,
  collectionVersions,
  entryFile,
  generateProject,
  generateSitemap,
  homeRoutes,
  notFoundLanguageSections,
  routeDirections,
  routeLanguages
} from '@generator/index';
import { publishedState } from '@engine/published-state';
import { languageSwitch } from '@generator/language-switcher';
import { archiveFile } from '@generator/archive';
import { archiveWords } from '@shared/archives';
import { formatCalendarDate } from '@shared/dates';
import { collectionDirection, collectionLanguage } from '@shared/languages';
import { entryFieldValue } from '@shared/entry-fields';
import { buildSearchIndex } from '@generator/search';
import { checkAuthority } from '@agent/scope';
import { collectionGrantRefusal } from '@shared/collection-grant';
import { shellVersions } from '@engine/tree';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const LAYOUT = 'src/routes/+layout.svelte';

/**
 * The business starter with Home translated into Arabic at /ar/, an Arabic header and footer of their own, the
 * ready-made blog in English at /blog/, and an Arabic news collection at /ar/news/ (one entry a page, with a category)
 * that says nothing of its language.
 */
function bilingual(): { s: ProjectState; home: string; arHome: string } {
  let s = createStarterState('business', 'Riverside Studio', false);
  const home = s.site.homePageId;
  const res = applyOperations(s, [{ type: 'page.duplicate', pageId: home, title: 'الرئيسية' }]);
  const arHome = (res.results[0] as { pageId: string }).pageId;
  s = run(
    res.state,
    { type: 'site.update', baseUrl: 'https://example.com', languageSwitcher: true },
    { type: 'page.update', pageId: arHome, route: '/ar/', language: 'ar', linkTranslationTo: home },
    { type: 'shell.localize', part: 'header', language: 'ar' },
    { type: 'shell.localize', part: 'footer', language: 'ar' },
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_open',
      title: 'Open studio',
      slug: 'open-studio',
      publishedAt: '2026-11-29',
      draft: false,
      body: ['Come by.']
    },
    {
      type: 'collection.create',
      collectionId: 'akhbar',
      name: 'الأخبار',
      route: '/ar/news/',
      pageSize: 1,
      taxonomies: { categories: { label: 'التصنيفات', terms: { local: { label: 'محلي' } } } }
    },
    {
      type: 'entry.create',
      collectionId: 'akhbar',
      entryId: 'en_khabar',
      title: 'استوديو مفتوح',
      slug: 'open-studio',
      publishedAt: '2026-11-29',
      draft: false,
      terms: { categories: ['local'] },
      body: ['تعال.']
    },
    {
      type: 'entry.create',
      collectionId: 'akhbar',
      entryId: 'en_second',
      title: 'خبر ثان',
      slug: 'second',
      publishedAt: '2026-11-20',
      draft: false,
      terms: { categories: ['local'] },
      body: ['نص.']
    }
  );
  return { s, home, arHome };
}

const map = (pairs: Array<[string, string]>) => Object.fromEntries(pairs);

describe('the language a collection is in', () => {
  it('is its own, else that of the translated Home its address is under, else the site language', () => {
    const { s } = bilingual();
    expect(collectionLanguage(s, s.collections.akhbar.settings)).toBe('ar');
    expect(collectionDirection(s, s.collections.akhbar.settings)).toBe('rtl');
    expect(collectionLanguage(s, s.collections.posts.settings)).toBe('en');
    // An address beside the section, not under it, is the site's.
    expect(collectionLanguage(s, { route: '/ar-news/' })).toBe('en');
    // Its own language wins over the section's, the site's direction following the site's language.
    const own = run(s, { type: 'collection.update', collectionId: 'akhbar', language: 'en' });
    expect(collectionLanguage(own, own.collections.akhbar.settings)).toBe('en');
    expect(collectionDirection(own, own.collections.akhbar.settings)).toBe('ltr');
    // A language of its own needs no page in it.
    const fr = run(s, { type: 'collection.update', collectionId: 'posts', language: 'fr' });
    expect(collectionLanguage(fr, fr.collections.posts.settings)).toBe('fr');
    // "" follows its address again.
    const back = run(own, { type: 'collection.update', collectionId: 'akhbar', language: '' });
    expect(back.collections.akhbar.settings.language).toBeUndefined();
    expect(collectionLanguage(back, back.collections.akhbar.settings)).toBe('ar');
  });

  it('follows the section only while its Home is published', () => {
    const { s, arHome } = bilingual();
    const draft = run(s, { type: 'page.update', pageId: arHome, draft: true });
    expect(collectionLanguage(draft, draft.collections.akhbar.settings)).toBe('en');
    // The not-found page's sections are the same ones.
    expect(notFoundLanguageSections(s)).toEqual([{ route: '/ar/', language: 'ar', dir: 'rtl' }]);
    expect(notFoundLanguageSections(draft)).toEqual([]);
  });

  it('refuses a language that is not a code', () => {
    const { s } = bilingual();
    expect(() => run(s, { type: 'collection.update', collectionId: 'akhbar', language: 'Arabic!' })).toThrow(/Language must be a code/);
  });
});

describe("a collection's pages in its language", () => {
  it('name its language and direction for every page of its index, its archives and its entries', () => {
    const { s } = bilingual();
    const languages = map(routeLanguages(s));
    const directions = map(routeDirections(s));
    for (const id of [
      '/ar/news',
      '/ar/news/page/2',
      '/ar/news/category/local',
      '/ar/news/category/local/page/2',
      '/ar/news/open-studio',
      '/ar/news/second'
    ]) {
      expect(languages[id], id).toBe('ar');
      expect(directions[id], id).toBe('rtl');
    }
    // The English blog is the site's: no entry of its own.
    expect(languages['/blog']).toBeUndefined();
    expect(languages['/blog/open-studio']).toBeUndefined();
  });

  it('show the Arabic header and footer, and the brand leads to the Arabic Home', () => {
    const { s } = bilingual();
    const layout = generateProject(s).get(LAYOUT)!;
    const pageLanguages = JSON.parse(layout.match(/const pageLanguages = (\{[\s\S]*?\});/)![1].replace(/\t/g, ''));
    expect(pageLanguages['/ar/news/open-studio']).toBe('ar');
    const pageDirections = JSON.parse(layout.match(/const pageDirections = (\{[\s\S]*?\});/)![1].replace(/\t/g, ''));
    expect(pageDirections['/ar/news']).toBe('rtl');
    expect(layout).toMatch(/const shellHeaderLanguages = \{[^}]*"ar":"ar"/);
    expect(layout).toMatch(/const shellFooterLanguages = \{[^}]*"ar":"ar"/);
    expect(homeRoutes(s).ar).toBe('/ar/');
  });

  it('keep a header and footer only a collection shows when the website is exported', () => {
    // The Arabic Home is gone: only the collection, in Arabic by its own choice, shows the Arabic header and footer.
    const { s, arHome } = bilingual();
    const only = run(
      s,
      { type: 'collection.update', collectionId: 'akhbar', language: 'ar' },
      { type: 'page.update', pageId: arHome, draft: true }
    );
    const live = publishedState(only);
    const marks = (part: 'header' | 'footer') => live.site.shell[part].rootIds.map((id) => live.site.shell[part].nodes[id].language ?? '');
    expect(marks('header')).toContain('ar');
    expect(marks('footer')).toContain('ar');
  });

  it('write dates and the site’s own words in its language', () => {
    const { s } = bilingual();
    const files = generateProject(s);
    const arabicDate = formatCalendarDate('2026-11-29', 'ar');
    expect(arabicDate).not.toBe('November 29, 2026');
    const entry = files.get(entryFile('/ar/news/open-studio/'))!;
    expect(entry).toContain(arabicDate);
    expect(entry).not.toContain('November 29, 2026');
    const english = files.get(entryFile('/blog/open-studio/'))!;
    expect(english).toContain('November 29, 2026');
    const collection = s.collections.akhbar;
    const entryDoc = collection.entries.en_khabar;
    expect(entryFieldValue({ state: s, collection, entry: entryDoc, neighbours: {} }, 'publishedAt')).toBe(arabicDate);
    // An archive's page numbers are in Arabic wording ("page 2 of 2" as Arabic says it).
    const second = archiveWords(s, { collectionId: 'akhbar', page: 2, pages: 2 });
    const englishSecond = archiveWords(s, { collectionId: 'posts', page: 2, pages: 2 });
    expect(englishSecond.name).toContain('Page 2 of 2');
    expect(second.name).not.toContain('Page 2');
    expect(second.name).toMatch(/[\u0600-\u06FF]/);
    // Its index's own page says it in Arabic too.
    expect(files.get(archiveFile('/ar/news/page/2/'))).not.toMatch(/Page 2 of 2/);
  });

  it('list its pages in site search in its language', () => {
    const { s } = bilingual();
    const index = buildSearchIndex(s);
    expect(index.find((e) => e.route === '/ar/news/open-studio/')).toMatchObject({ language: 'ar', dir: 'rtl' });
    expect(index.find((e) => e.route === '/ar/news/')).toMatchObject({ language: 'ar', dir: 'rtl' });
    expect(index.find((e) => e.route === '/blog/open-studio/')).toMatchObject({ language: 'en', dir: 'ltr' });
  });
});

describe('collections and entries linked as translations', () => {
  /** bilingual() with the Arabic collection and the blog linked, an entry of each linked, and a category in each by one ID. */
  const linked = () => {
    const { s, ...rest } = bilingual();
    return {
      ...rest,
      s: run(
        s,
        { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Local', termId: 'local' },
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_open', terms: { categories: ['local'] } },
        { type: 'collection.update', collectionId: 'akhbar', linkTranslationTo: 'posts' },
        { type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: 'en_open' }
      )
    };
  };

  it('share a translation group, and leave it as pages do', () => {
    const { s } = linked();
    const group = s.collections.posts.settings.translationGroup;
    expect(group).toBeTruthy();
    expect(s.collections.akhbar.settings.translationGroup).toBe(group);
    const entryGroup = s.collections.akhbar.entries.en_khabar.translationGroup;
    expect(entryGroup).toBeTruthy();
    expect(entryGroup).not.toBe(group);
    expect(s.collections.posts.entries.en_open.translationGroup).toBe(entryGroup);
    // Unlinking one of two leaves neither in a set.
    const apart = run(
      s,
      { type: 'collection.update', collectionId: 'posts', linkTranslationTo: null },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_open', linkTranslationTo: null }
    );
    expect(apart.collections.posts.settings.translationGroup).toBeUndefined();
    expect(apart.collections.akhbar.settings.translationGroup).toBeUndefined();
    expect(apart.collections.posts.entries.en_open.translationGroup).toBeUndefined();
    expect(apart.collections.akhbar.entries.en_khabar.translationGroup).toBeUndefined();
    // Removing an entry, or a whole collection, takes it out of its set.
    const removed = run(s, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_open' });
    expect(removed.collections.akhbar.entries.en_khabar.translationGroup).toBeUndefined();
    const gone = run(s, { type: 'collection.remove', collectionId: 'akhbar' });
    expect(gone.collections.posts.settings.translationGroup).toBeUndefined();
    expect(gone.collections.posts.entries.en_open.translationGroup).toBeUndefined();
  });

  it('refuse two versions in one language, however the batch would make them', () => {
    const { s, arHome } = bilingual();
    // Two entries of one collection are in its one language.
    expect(() => run(s, { type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: 'en_second' })).toThrow(
      /would both be in “ar”/
    );
    expect(() => run(s, { type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: 'en_khabar' })).toThrow(
      /another entry/
    );
    expect(() => run(s, { type: 'collection.update', collectionId: 'akhbar', linkTranslationTo: 'nope' })).toThrow(/does not exist/);
    // Only the entries linked: the Arabic collection can't be made English, nor moved out from under the Arabic Home.
    const entries = run(s, { type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: 'en_open' });
    expect(() => run(entries, { type: 'collection.update', collectionId: 'akhbar', language: 'en' })).toThrow(/would both be in “en”/);
    expect(() => run(entries, { type: 'collection.update', collectionId: 'akhbar', route: '/news-ar/' })).toThrow(/would both be in “en”/);
    // Nor can the Arabic Home it takes its language from be drafted, nor the site be made Arabic.
    expect(() => run(entries, { type: 'page.update', pageId: arHome, draft: true })).toThrow(/would both be in “en”/);
    // A language of its own keeps the collection Arabic whatever happens to the Home.
    const own = run(
      entries,
      { type: 'collection.update', collectionId: 'akhbar', language: 'ar' },
      { type: 'page.update', pageId: arHome, draft: true }
    );
    expect(own.pages[arHome].draft).toBe(true);
    // The link and the languages are checked once the batch is applied, so they can come in either order.
    const fr = run(
      s,
      { type: 'collection.create', collectionId: 'nouvelles', route: '/nouvelles/', linkTranslationTo: 'posts' },
      { type: 'collection.update', collectionId: 'nouvelles', language: ' fr-CA ' }
    );
    expect(fr.collections.nouvelles.settings.language).toBe('fr-CA');
    expect(fr.collections.nouvelles.settings.translationGroup).toBe(fr.collections.posts.settings.translationGroup);
  });

  it('name each other in their heads and in the sitemap, with x-default for the site language', () => {
    const { s } = linked();
    expect(collectionAlternates(s, 'entry:en_khabar').map((a) => [a.language, a.route])).toEqual([
      ['ar', '/ar/news/open-studio/'],
      ['en', '/blog/open-studio/'],
      ['x-default', '/blog/open-studio/']
    ]);
    const files = generateProject(s);
    const tags = (file: string) =>
      [...files.get(file)!.matchAll(/<link rel="alternate" hreflang="([^"]+)" href=\{"([^"]+)"\} \/>/g)].map((m) => [m[1], m[2]]);
    const entrySet = [
      ['ar', 'https://example.com/ar/news/open-studio/'],
      ['en', 'https://example.com/blog/open-studio/'],
      ['x-default', 'https://example.com/blog/open-studio/']
    ];
    expect(tags(entryFile('/ar/news/open-studio/'))).toEqual(entrySet);
    expect(tags(entryFile('/blog/open-studio/'))).toEqual(entrySet);
    const indexSet = [
      ['ar', 'https://example.com/ar/news/'],
      ['en', 'https://example.com/blog/'],
      ['x-default', 'https://example.com/blog/']
    ];
    expect(tags(archiveFile('/ar/news/'))).toEqual(indexSet);
    expect(tags(archiveFile('/blog/'))).toEqual(indexSet);
    // A term has no version of its own in another language, even one with the same ID: its archive names none.
    expect(tags(archiveFile('/ar/news/category/local/'))).toEqual([]);
    expect(tags(archiveFile('/blog/category/local/'))).toEqual([]);
    // A later page lists other entries than any page of the other version: it names none.
    expect(tags(archiveFile('/ar/news/page/2/'))).toEqual([]);
    expect(tags(archiveFile('/ar/news/category/local/page/2/'))).toEqual([]);
    const xml = generateSitemap(s)!;
    expect(xml).toContain('xmlns:xhtml=');
    const sitemapLinks = (loc: string) => {
      const body = xml.match(new RegExp(`<url><loc>${loc.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}</loc>([\\s\\S]*?)</url>`))![1];
      return [...body.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]);
    };
    expect(sitemapLinks('https://example.com/ar/news/open-studio/')).toEqual(entrySet);
    expect(sitemapLinks('https://example.com/blog/')).toEqual(indexSet);
    expect(sitemapLinks('https://example.com/blog/category/local/')).toEqual([]);
    expect(sitemapLinks('https://example.com/ar/news/page/2/')).toEqual([]);
  });

  it('leave out a draft version, which no visitor reaches, and keep the rest of the set', () => {
    const { s } = linked();
    const draft = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_open', draft: true });
    expect(collectionVersions(draft)['entry:en_khabar']).toBeUndefined();
    expect(collectionAlternates(draft, 'entry:en_khabar')).toEqual([]);
    // A third version, in French: with the English one a draft, the Arabic and French still name each other.
    const three = run(
      s,
      { type: 'collection.create', collectionId: 'nouvelles', route: '/fr/nouvelles/', language: 'fr' },
      {
        type: 'entry.create',
        collectionId: 'nouvelles',
        entryId: 'en_ouvert',
        title: 'Atelier ouvert',
        slug: 'atelier-ouvert',
        publishedAt: '2026-11-29',
        draft: false,
        linkTranslationTo: 'en_open'
      },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_open', draft: true }
    );
    expect(collectionVersions(three)['entry:en_khabar']?.map((v) => v.key)).toEqual(['entry:en_khabar', 'entry:en_ouvert']);
  });

  it('lead the language switcher from each version to the other', () => {
    const { s } = linked();
    const archived = new Set<string>();
    const sw = languageSwitch(s, archived)!;
    const hrefs = (id: string) => sw.routes[id]?.map((l) => l.link.href);
    expect(hrefs('/ar/news/open-studio')).toEqual(['/blog/open-studio/']);
    expect(hrefs('/blog/open-studio')).toEqual(['/ar/news/open-studio/']);
    // Every page of a linked collection's index and its terms' archives leads to the other's index.
    expect(hrefs('/blog')).toEqual(['/ar/news/']);
    expect(hrefs('/ar/news/page/2')).toEqual(['/blog/']);
    expect(hrefs('/ar/news/category/local')).toEqual(['/blog/']);
    expect(hrefs('/ar/news/category/local/page/2')).toEqual(['/blog/']);
    expect(hrefs('/blog/category/local')).toEqual(['/ar/news/']);
    // An Arabic entry without a version in English leads to the English Home, as an Arabic page does.
    expect(sw.routes['/ar/news/second']).toBeUndefined();
    expect(sw.homes.ar.map((l) => l.link.href)).toEqual(['/']);
    expect(generateProject(s).get(LAYOUT)).toContain('"/ar/news/open-studio"');
  });

  it('marks each language switcher link with the language it leads to, and a direction where that runs the other way (#4161)', () => {
    const { s } = linked();
    const sw = languageSwitch(s, new Set())!;
    // From the English page to the Arabic one: right to left against a left-to-right page.
    expect(sw.routes['/blog/open-studio']).toMatchObject([{ lang: 'ar', dir: 'rtl' }]);
    // From the Arabic page back to English: left to right against a right-to-left page.
    expect(sw.routes['/ar/news/open-studio']).toMatchObject([{ lang: 'en', dir: 'ltr' }]);
    expect(sw.homes.ar[0]).toMatchObject({ lang: 'en', dir: 'ltr' });
    expect(sw.homes.en[0]).toMatchObject({ lang: 'ar', dir: 'rtl' });
  });
});

describe('an AI run', () => {
  it('limited to one post may not link it or unlink it, which writes to the other version too', () => {
    const { s } = bilingual();
    const authority = { kind: 'entry' as const, collectionId: 'akhbar', entryId: 'en_khabar', label: 'the post' };
    expect(
      checkAuthority(s, [{ type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', excerpt: 'نص' }], authority)
    ).toBeNull();
    expect(
      checkAuthority(s, [{ type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: 'en_open' }], authority)
    ).toMatch(/other version too/);
    expect(
      checkAuthority(s, [{ type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: null }], authority)
    ).toMatch(/other version too/);
  });

  it('links only the translation its collection or entry tool was asked to', () => {
    const { s } = bilingual();
    const link: EditOperation = { type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: 'en_open' };
    expect(
      collectionGrantRefusal(
        [link],
        { kind: 'entry', collectionId: 'akhbar', entryId: 'en_khabar', translationOf: 'en_open' },
        s.collections
      )
    ).toBeNull();
    expect(collectionGrantRefusal([link], { kind: 'entry', collectionId: 'akhbar', entryId: 'en_khabar' }, s.collections)).toMatch(
      /only the translation it was asked to/
    );
    const settings: EditOperation = { type: 'collection.update', collectionId: 'akhbar', language: 'ar', linkTranslationTo: 'posts' };
    expect(
      collectionGrantRefusal(
        [settings],
        { kind: 'schema', collectionId: 'akhbar', action: 'update', translationOf: 'posts' },
        s.collections
      )
    ).toBeNull();
    expect(collectionGrantRefusal([settings], { kind: 'schema', collectionId: 'akhbar', action: 'update' }, s.collections)).toMatch(
      /only the translation it was asked to/
    );
  });
});

describe('the editor', () => {
  /** Renderer code, outside the Node type-check project: loaded by path at run time. */
  const VISITOR_PATH = '../../src/renderer/src/panels/VisitorText';
  let siteLanguages: (state: Pick<ProjectState, 'site' | 'pages' | 'collections'>) => string[];
  beforeAll(async () => {
    ({ siteLanguages } = (await import(/* @vite-ignore */ VISITOR_PATH)) as { siteLanguages: typeof siteLanguages });
  });

  it('offers wording for a language only a collection is in, and its header and footer to check', () => {
    const { s } = bilingual();
    const pl = run(s, { type: 'collection.update', collectionId: 'posts', language: 'pl' });
    expect(siteLanguages(pl)).toContain('pl');
    expect(siteLanguages(s)).not.toContain('pl');
    // A Polish header of its own, shown by the Polish collection's pages alone, is one the publication checks read.
    const own = run(pl, { type: 'shell.localize', part: 'header', language: 'pl' });
    expect(shellVersions(own, 'header', Object.values(own.pages)).map((v) => v.mark)).toContain('pl');
  });
});

describe('review regressions', () => {
  it('refuses a new clash in a set that already had one', () => {
    // A set written by hand with two English versions, and a French and a German one besides.
    const { s } = bilingual();
    const four = run(
      s,
      { type: 'collection.create', collectionId: 'more', route: '/more/' },
      { type: 'collection.create', collectionId: 'nouvelles', route: '/nouvelles/', language: 'fr' },
      { type: 'collection.create', collectionId: 'neues', route: '/neues/', language: 'de' }
    );
    const hand = structuredClone(four);
    for (const id of ['posts', 'more', 'nouvelles', 'neues']) hand.collections[id].settings.translationGroup = 'tr_hand';
    // The German one made French is a second clash, refused though the set already had one.
    expect(() => run(hand, { type: 'collection.update', collectionId: 'neues', language: 'fr' })).toThrow(/would both be in “fr”/);
    // Anything else goes on as it did.
    expect(run(hand, { type: 'collection.update', collectionId: 'neues', name: 'Neuigkeiten' }).collections.neues.settings.name).toBe(
      'Neuigkeiten'
    );
  });

  it('refuses a version joining a language its set already has twice', () => {
    const { s } = bilingual();
    const three = run(
      s,
      { type: 'collection.create', collectionId: 'more', route: '/more/' },
      { type: 'collection.create', collectionId: 'nouvelles', route: '/nouvelles/', language: 'fr' }
    );
    const hand = structuredClone(three);
    for (const id of ['posts', 'more', 'nouvelles']) hand.collections[id].settings.translationGroup = 'tr_hand';
    expect(() => run(hand, { type: 'collection.update', collectionId: 'nouvelles', language: 'en' })).toThrow(/would both be in “en”/);
    // Mending the old clash is allowed.
    expect(run(hand, { type: 'collection.update', collectionId: 'more', language: 'de' }).collections.more.settings.language).toBe('de');
    // Nor may a version in an old clash move into a new one in another language.
    // more (English), nouvelles and posts (both French): posts, last of the three, made English clashes with more.
    const fr = structuredClone(hand);
    fr.collections.posts.settings.language = 'fr';
    expect(() => run(fr, { type: 'collection.update', collectionId: 'posts', language: 'en' })).toThrow(/would both be in “en”/);
  });

  it('checks a section link in a header only a collection’s pages show', () => {
    const { s } = bilingual();
    const pl = run(
      s,
      { type: 'collection.update', collectionId: 'posts', language: 'pl' },
      { type: 'shell.localize', part: 'header', language: 'pl' }
    );
    const tree = pl.site.shell.header;
    const own = tree.rootIds.map((id) => tree.nodes[id]).find((n) => n.language === 'pl') as InstanceNode;
    (own.props.links as Array<{ link: unknown }>)[0].link = { type: 'anchor', target: 'no-such-section' };
    const issues = missingSectionLinks(pl).filter(
      (i) => i.owner.kind === 'shell' && i.owner.id === 'header' && i.fragment === 'no-such-section'
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].entries).toEqual(['en_open']);
    expect(issues[0].archives).toEqual(['/blog/']);
    expect(issues[0].pages).toEqual([]);
    // A section only the Polish footer has is on the Polish collection's pages, and nowhere else.
    const both = run(pl, { type: 'shell.localize', part: 'footer', language: 'pl' });
    const footer = both.site.shell.footer;
    const ownFooter = footer.rootIds.map((id) => footer.nodes[id]).find((n) => n.language === 'pl')!;
    ownFooter.anchor = 'kontakt';
    const header = both.site.shell.header;
    const ownHeader = header.rootIds.map((id) => header.nodes[id]).find((n) => n.language === 'pl') as InstanceNode;
    (ownHeader.props.links as Array<{ link: unknown }>)[0].link = { type: 'anchor', target: 'kontakt' };
    expect(missingSectionLinks(both).filter((i) => i.fragment === 'kontakt')).toEqual([]);
  });

  it('follows the site’s own direction for a collection in its language', () => {
    const { s } = bilingual();
    const rtl = run(s, { type: 'site.update', direction: 'rtl' });
    const directions = map(routeDirections(rtl));
    // English collection pages run as the site does: nothing of their own.
    expect(directions['/blog']).toBeUndefined();
    expect(directions['/blog/open-studio']).toBeUndefined();
    expect(collectionDirection(rtl, rtl.collections.posts.settings)).toBe('rtl');
  });
});
