/**
 * Collections and entries in other languages (#2126): a collection's language (its own, else the translated Home its
 * address is under, else the site's) is what its index, its terms' archives and its entries' pages are in: their
 * <html lang> and dir, the header and footer that language shows, the brand's Home, dates and the site's own words.
 * Collections, and entries, link to their versions in other languages as pages do.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { collectionAlternates, collectionVersions, entryFile, generateProject, generateSitemap, homeRoutes, notFoundLanguageSections, publishedState, routeDirections, routeLanguages } from '@generator/index';
import { languageSwitch } from '@generator/language-switcher';
import { archiveFile } from '@generator/archive';
import { archiveWords } from '@shared/archives';
import { formatArticleDate } from '@shared/articles';
import { collectionDirection, collectionLanguage } from '@shared/languages';
import { entryFieldValue } from '@shared/entry-fields';
import { buildSearchIndex } from '@generator/search';
import { checkAuthority } from '@agent/scope';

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
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_open', title: 'Open studio', slug: 'open-studio', publishedAt: '2026-11-29', draft: false, body: ['Come by.'] },
    { type: 'collection.create', collectionId: 'akhbar', name: 'الأخبار', route: '/ar/news/', pageSize: 1, taxonomies: { categories: { label: 'التصنيفات', terms: { local: { label: 'محلي' } } } } },
    { type: 'entry.create', collectionId: 'akhbar', entryId: 'en_khabar', title: 'استوديو مفتوح', slug: 'open-studio', publishedAt: '2026-11-29', draft: false, terms: { categories: ['local'] }, body: ['تعال.'] },
    { type: 'entry.create', collectionId: 'akhbar', entryId: 'en_second', title: 'خبر ثان', slug: 'second', publishedAt: '2026-11-20', draft: false, terms: { categories: ['local'] }, body: ['نص.'] }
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
    for (const id of ['/ar/news', '/ar/news/page/2', '/ar/news/category/local', '/ar/news/category/local/page/2', '/ar/news/open-studio', '/ar/news/second']) {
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
    const only = run(s, { type: 'collection.update', collectionId: 'akhbar', language: 'ar' }, { type: 'page.update', pageId: arHome, draft: true });
    const live = publishedState(only);
    const marks = (part: 'header' | 'footer') => live.site.shell[part].rootIds.map((id) => live.site.shell[part].nodes[id].language ?? '');
    expect(marks('header')).toContain('ar');
    expect(marks('footer')).toContain('ar');
  });

  it('write dates and the site’s own words in its language', () => {
    const { s } = bilingual();
    const files = generateProject(s);
    const arabicDate = formatArticleDate('2026-11-29', 'ar');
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
  const linked = () => {
    const { s, ...rest } = bilingual();
    return { ...rest, s: run(s, { type: 'collection.update', collectionId: 'akhbar', linkTranslationTo: 'posts' }, { type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: 'en_open' }) };
  };

  it('share a translation group, and leave it as pages do', () => {
    const { s } = linked();
    const group = s.collections.posts.settings.translationGroup;
    expect(group).toBeTruthy();
    expect(s.collections.akhbar.settings.translationGroup).toBe(group);
    expect(s.collections.akhbar.entries.en_khabar.translationGroup).toBe(s.collections.posts.entries.en_open.translationGroup);
    // Unlinking one of two leaves neither in a set.
    const apart = run(s, { type: 'collection.update', collectionId: 'posts', linkTranslationTo: null }, { type: 'entry.update', collectionId: 'posts', entryId: 'en_open', linkTranslationTo: null });
    expect(apart.collections.akhbar.settings.translationGroup).toBeUndefined();
    expect(apart.collections.akhbar.entries.en_khabar.translationGroup).toBeUndefined();
    // Removing an entry takes it out of its set.
    const removed = run(s, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_open' });
    expect(removed.collections.akhbar.entries.en_khabar.translationGroup).toBeUndefined();
  });

  it('refuse two versions in one language', () => {
    const { s } = bilingual();
    // Two entries of one collection are in its one language.
    expect(() => run(s, { type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: 'en_second' })).toThrow(/would both be in “ar”/);
    expect(() => run(s, { type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: 'en_khabar' })).toThrow(/another entry/);
    expect(() => run(s, { type: 'collection.update', collectionId: 'akhbar', linkTranslationTo: 'nope' })).toThrow(/does not exist/);
    // Linked, the Arabic collection can't be made English, nor moved out from under the Arabic Home.
    const { s: l } = linked();
    expect(() => run(l, { type: 'collection.update', collectionId: 'akhbar', language: 'en' })).toThrow(/would both be in “en”/);
    expect(() => run(l, { type: 'collection.update', collectionId: 'akhbar', route: '/news-ar/' })).toThrow(/would both be in “en”/);
    // The language and the link in one change are checked together.
    const fr = run(s, { type: 'collection.create', collectionId: 'nouvelles', route: '/nouvelles/', language: 'fr', linkTranslationTo: 'posts' });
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
    for (const file of [entryFile('/ar/news/open-studio/'), entryFile('/blog/open-studio/')]) {
      const page = files.get(file)!;
      expect(page, file).toContain('<link rel="alternate" hreflang="ar" href={"https://example.com/ar/news/open-studio/"} />');
      expect(page, file).toContain('<link rel="alternate" hreflang="en" href={"https://example.com/blog/open-studio/"} />');
    }
    const index = files.get(archiveFile('/ar/news/'))!;
    expect(index).toContain('<link rel="alternate" hreflang="en" href={"https://example.com/blog/"} />');
    expect(index).toContain('<link rel="alternate" hreflang="ar" href={"https://example.com/ar/news/"} />');
    // A later page lists other entries than any page of the other version: it names none.
    expect(files.get(archiveFile('/ar/news/page/2/'))).not.toContain('hreflang');
    const xml = generateSitemap(s)!;
    expect(xml).toContain('xmlns:xhtml=');
    expect(xml).toMatch(/<loc>https:\/\/example\.com\/ar\/news\/open-studio\/<\/loc>[\s\S]*?hreflang="en" href="https:\/\/example\.com\/blog\/open-studio\/"/);
    expect(xml).toMatch(/<loc>https:\/\/example\.com\/blog\/<\/loc>\s*<xhtml:link rel="alternate" hreflang="ar" href="https:\/\/example\.com\/ar\/news\/"\/>/);
  });

  it('leave out a draft version, which no visitor reaches', () => {
    const { s } = linked();
    const draft = run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_open', draft: true });
    expect(collectionVersions(draft)['entry:en_khabar']).toBeUndefined();
    expect(collectionAlternates(draft, 'entry:en_khabar')).toEqual([]);
  });

  it('lead the language switcher from each version to the other', () => {
    const { s } = linked();
    const archived = new Set<string>();
    const sw = languageSwitch(s, archived)!;
    expect(sw.routes['/ar/news/open-studio']?.map((l) => l.link.href)).toEqual(['/blog/open-studio/']);
    expect(sw.routes['/blog/open-studio']?.map((l) => l.link.href)).toEqual(['/ar/news/open-studio/']);
    // Every page of a linked collection's archives leads to the other version's index.
    expect(sw.routes['/ar/news/category/local']?.map((l) => l.link.href)).toEqual(['/blog/']);
    expect(sw.routes['/blog']?.map((l) => l.link.href)).toEqual(['/ar/news/']);
    // An Arabic entry without a version in English leads to the English Home, as an Arabic page does.
    expect(sw.routes['/ar/news/second']).toBeUndefined();
    expect(sw.homes.ar.map((l) => l.link.href)).toEqual(['/']);
    expect(generateProject(s).get(LAYOUT)).toContain('"/ar/news/open-studio"');
  });
});

describe('an AI run limited to one post', () => {
  it('may not link it to a translation, which writes to the other version too', () => {
    const { s } = bilingual();
    const authority = { kind: 'entry' as const, collectionId: 'akhbar', entryId: 'en_khabar', label: 'the post' };
    expect(checkAuthority(s, [{ type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', excerpt: 'نص' }], authority)).toBeNull();
    expect(checkAuthority(s, [{ type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', linkTranslationTo: 'en_open' }], authority)).toMatch(/other version too/);
  });
});
