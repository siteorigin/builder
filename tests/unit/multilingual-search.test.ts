/**
 * Search and the not-found page's ways on keep a visitor in their language (#2211): on a site in Arabic with English
 * and French sections, the header's search link, the not-found page's search box and recovery links, the website's
 * SearchAction and Site search's results each follow the language of the page the visitor is on.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { NOT_FOUND_COMPONENT, RUNTIME_DIR, VISITOR_TEXT_FILE, generateProject, notFoundRecovery } from '@generator/index';
import { documentGraph, searchPageRoute } from '@generator/structured-data';
import { SEARCH_HELPER_FILE, SEARCH_INDEX_FILE, SEARCH_JS, buildSearchIndex, type SearchEntry } from '@generator/search';

const run = (s: ProjectState, ...ops: EditOperation[]): ProjectState => applyOperations(s, ops).state;
const searchOn = (pageId: string): EditOperation =>
  ({ type: 'node.insert', owner: { kind: 'page', id: pageId }, componentId: 'site.search', index: 0 }) as EditOperation;

/**
 * An Arabic site with Home in English (/en/) and French (/fr/): its search page (/search/, listed straight after Home,
 * ahead of the language sections, which list each language's pages after its Home), an earlier English search
 * page of no relation (/en/find/), then the search page's English version (/en/search/) and a French search page not
 * linked to it (/fr/recherche/); a Visit page with an English version, and an Exhibitions page in Arabic alone.
 */
function site(): ProjectState {
  let s = createStarterState('business', 'Test Studio', false);
  s = run(s, { type: 'site.update', language: 'ar', baseUrl: 'https://example.com/studio' } as EditOperation);
  const home = s.site.homePageId;
  const copy = (title: string) => {
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId: home, title } as EditOperation]);
    s = res.state;
    return (res.results[0] as { pageId: string }).pageId;
  };
  const en = copy('Home');
  const fr = copy('Accueil');
  return run(
    s,
    { type: 'page.update', pageId: en, route: '/en/', language: 'en', linkTranslationTo: home } as EditOperation,
    { type: 'page.update', pageId: fr, route: '/fr/', language: 'fr', linkTranslationTo: home } as EditOperation,
    { type: 'page.create', pageId: 'pg_search', title: 'بحث', route: '/search/', afterPageId: home } as EditOperation,
    searchOn('pg_search'),
    { type: 'page.create', pageId: 'pg_find', title: 'Find', route: '/en/find/', afterPageId: 'pg_search' } as EditOperation,
    { type: 'page.update', pageId: 'pg_find', language: 'en' } as EditOperation,
    searchOn('pg_find'),
    { type: 'page.create', pageId: 'pg_en_search', title: 'Search', route: '/en/search/', afterPageId: 'pg_find' } as EditOperation,
    { type: 'page.update', pageId: 'pg_en_search', language: 'en', linkTranslationTo: 'pg_search' } as EditOperation,
    searchOn('pg_en_search'),
    {
      type: 'page.create',
      pageId: 'pg_fr_search',
      title: 'Recherche',
      route: '/fr/recherche/',
      afterPageId: 'pg_en_search'
    } as EditOperation,
    { type: 'page.update', pageId: 'pg_fr_search', language: 'fr' } as EditOperation,
    searchOn('pg_fr_search'),
    { type: 'page.create', pageId: 'pg_visit', title: 'زورونا', route: '/visit/' } as EditOperation,
    { type: 'page.create', pageId: 'pg_en_visit', title: 'Visit us', route: '/en/visit/', afterPageId: 'pg_visit' } as EditOperation,
    { type: 'page.update', pageId: 'pg_en_visit', language: 'en', linkTranslationTo: 'pg_visit' } as EditOperation,
    { type: 'page.create', pageId: 'pg_shows', title: 'المعارض', route: '/exhibitions/' } as EditOperation
  );
}

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-multilingual-search-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  return dir;
};

/** The generated visitor-text.js, imported with a stand-in for Svelte's context that hands it `language`. */
async function visitorText(
  s: ProjectState,
  name: string
): Promise<{ visitorSearch: () => () => string | null; setLanguage: (code: string | undefined) => void }> {
  const dir = scratch();
  const source = generateProject(s).get(`${RUNTIME_DIR}/${VISITOR_TEXT_FILE}`)!;
  const stub =
    'let so_language;\nexport const setLanguage = (code) => (so_language = code);\nconst getContext = () => (so_language === undefined ? undefined : () => so_language);\nconst setContext = () => {};';
  expect(source).toContain("import { getContext, setContext } from 'svelte';");
  writeFileSync(join(dir, `${name}.mjs`), source.replace("import { getContext, setContext } from 'svelte';", stub));
  return import(/* @vite-ignore */ pathToFileURL(join(dir, `${name}.mjs`)).href);
}

describe('the search page a visitor is sent to', () => {
  it('is the search page in the language of the page they are on, else the site’s', async () => {
    const s = site();
    expect(searchPageRoute(s)).toBe('/search/');
    // The site's search page's own version in English, ahead of an earlier English one; the first French one.
    expect([
      searchPageRoute(s, 'ar'),
      searchPageRoute(s, 'en'),
      searchPageRoute(s, 'EN'),
      searchPageRoute(s, 'fr'),
      searchPageRoute(s, 'de')
    ]).toEqual(['/search/', '/en/search/', '/en/search/', '/fr/recherche/', '/search/']);
    // The header's search link follows the visitor from page to page.
    const { visitorSearch, setLanguage } = await visitorText(s, 'site');
    setLanguage('en');
    const search = visitorSearch();
    expect(search()).toBe('/en/search/');
    setLanguage('fr');
    expect(search()).toBe('/fr/recherche/');
    setLanguage('ar');
    expect(search()).toBe('/search/');
    // Outside the site's layout, in the site's language.
    setLanguage(undefined);
    expect(visitorSearch()()).toBe('/search/');
  });

  it('falls back to another search page in the language, then the site’s, as pages are drafted or lose their search', async () => {
    const s = site();
    const drafted = run(s, { type: 'page.update', pageId: 'pg_en_search', draft: true } as EditOperation);
    expect(searchPageRoute(drafted, 'en')).toBe('/en/find/');
    const none = run(
      drafted,
      { type: 'page.update', pageId: 'pg_find', draft: true } as EditOperation,
      { type: 'page.update', pageId: 'pg_fr_search', draft: true } as EditOperation
    );
    expect([searchPageRoute(none, 'en'), searchPageRoute(none, 'fr')]).toEqual(['/search/', '/search/']);
    const { visitorSearch, setLanguage } = await visitorText(none, 'none');
    setLanguage('en');
    expect(visitorSearch()()).toBe('/search/');
  });

  it('is the one each document’s SearchAction names, at its public address', () => {
    const s = site();
    const action = (pageId: string) => {
      const graph = documentGraph(s, { kind: 'page', pageId })!;
      const website = graph['@graph'].find((n) => n['@type'] === 'WebSite') as {
        '@id': string;
        potentialAction?: { target: { urlTemplate: string } };
      };
      return [website['@id'], website.potentialAction?.target.urlTemplate];
    };
    const byRoute = (route: string) => Object.values(s.pages).find((p) => p.route === route)!.id;
    const [arId, arTemplate] = action(s.site.homePageId);
    expect(arTemplate).toBe('https://example.com/studio/search/?q={search_term_string}');
    expect(action(byRoute('/en/'))).toEqual([arId, 'https://example.com/studio/en/search/?q={search_term_string}']);
    expect(action(byRoute('/fr/'))).toEqual([arId, 'https://example.com/studio/fr/recherche/?q={search_term_string}']);
  });
});

describe('the not-found page’s ways on', () => {
  const withRecovery = (s: ProjectState) =>
    run(
      s,
      { type: 'collection.create', collectionId: 'posts' } as EditOperation,
      {
        type: 'site.update',
        notFoundSearch: true,
        notFoundLinks: [
          { label: 'زورونا', link: { type: 'page', target: 'pg_visit' } },
          { label: 'خطط لزيارتك', link: { type: 'page', target: 'pg_visit' } },
          { label: 'المعارض', link: { type: 'page', target: 'pg_shows' } },
          { label: 'المدونة', link: { type: 'collection', target: 'posts' } }
        ]
      } as EditOperation
    );

  it('lead to the versions in the language read, named by their titles, and mark the rest with their own language', () => {
    const s = withRecovery(site());
    const journal = notFoundRecovery(s).links[3].route;
    expect(journal).toMatch(/^\/[a-z]+\/$/);
    expect(notFoundRecovery(s)).toEqual({
      search: '/search/',
      links: [
        { label: 'زورونا', route: '/visit/' },
        { label: 'خطط لزيارتك', route: '/visit/' },
        { label: 'المعارض', route: '/exhibitions/' },
        { label: 'المدونة', route: journal }
      ]
    });
    expect(notFoundRecovery(s, 'en')).toEqual({
      search: '/en/search/',
      links: [
        // The label is the page's title: the English version's title names it.
        { label: 'Visit us', route: '/en/visit/' },
        // The author's own label stays, marked as Arabic, and leads to the English version.
        { label: 'خطط لزيارتك', route: '/en/visit/', lang: 'ar', dir: 'rtl' },
        // A page with no English version: the Arabic one, marked.
        { label: 'المعارض', route: '/exhibitions/', lang: 'ar', dir: 'rtl' },
        // A collection's index is in the site's language.
        { label: 'المدونة', route: journal, lang: 'ar', dir: 'rtl' }
      ]
    });
    // French has no version of either page.
    expect(notFoundRecovery(s, 'fr').links).toEqual([
      { label: 'زورونا', route: '/visit/', lang: 'ar', dir: 'rtl' },
      { label: 'خطط لزيارتك', route: '/visit/', lang: 'ar', dir: 'rtl' },
      { label: 'المعارض', route: '/exhibitions/', lang: 'ar', dir: 'rtl' },
      { label: 'المدونة', route: journal, lang: 'ar', dir: 'rtl' }
    ]);
    // A drafted version is no way on: the published page is.
    expect(notFoundRecovery(run(s, { type: 'page.update', pageId: 'pg_en_visit', draft: true } as EditOperation), 'en').links[0]).toEqual({
      label: 'زورونا',
      route: '/visit/',
      lang: 'ar',
      dir: 'rtl'
    });
  });

  it('are written into the page for each language section, and its search box asks the search page for the language', () => {
    const s = withRecovery(site());
    const page = generateProject(s).get(NOT_FOUND_COMPONENT)!;
    expect(page).toContain('action={resolve(searchPage())}');
    expect(page).toContain('const searchPage = visitorSearch();');
    const LINKS = JSON.parse(/const LINKS = (.*);/.exec(page)![1]);
    const LINKS_IN = JSON.parse(/const LINKS_IN = (.*);/.exec(page)![1]);
    expect(LINKS).toEqual(notFoundRecovery(s).links);
    expect(LINKS_IN).toEqual({ en: notFoundRecovery(s, 'en').links, fr: notFoundRecovery(s, 'fr').links });
    expect(page).toContain(
      '{#each recoveryLinks as link}<li><a href={resolve(link.route)}>{#if link.lang}<span lang={link.lang} dir={link.dir}>{link.label}</span>{:else}{link.label}{/if}</a></li>{/each}'
    );
  });
});

describe('Site search on a site in several languages', () => {
  it('lists each page with its language and the way it runs; collections in the site’s', () => {
    const s = site();
    const index = buildSearchIndex(s);
    const at = (route: string) => index.find((e) => e.route === route)!;
    expect([at('/search/').language, at('/search/').dir]).toEqual(['ar', 'rtl']);
    expect([at('/en/search/').language, at('/en/search/').dir]).toEqual(['en', 'ltr']);
    expect([at('/fr/recherche/').language, at('/fr/recherche/').dir]).toEqual(['fr', 'ltr']);
    const posts = run(
      s,
      { type: 'collection.create', collectionId: 'posts' } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_a',
        title: 'معرض الربيع',
        publishedAt: '2026-03-02',
        draft: false
      } as EditOperation
    );
    const entry = buildSearchIndex(posts).find((e) => e.title === 'معرض الربيع')!;
    expect([entry.language, entry.dir]).toEqual(['ar', 'rtl']);
  });

  it('finds the pages in the language searched from while any match, and the rest, marked, only when none does', async () => {
    const dir = scratch();
    const pages: SearchEntry[] = [
      // Named by the words searched for, so it ranks above the others.
      { route: '/exhibitions/', title: 'Pottery معرض الفخار', language: 'ar', dir: 'rtl', text: 'معرض الفخار' },
      { route: '/en/exhibitions/', title: 'Exhibitions', language: 'en-AU', dir: 'ltr', text: 'A pottery show.' },
      { route: '/en/classes/', title: 'Classes', language: 'en-AU', dir: 'ltr', text: 'Pottery classes.' },
      { route: '/fr/expositions/', title: 'Expositions', language: 'fr', dir: 'ltr', text: 'Pottery et céramique.' }
    ];
    writeFileSync(join(dir, SEARCH_HELPER_FILE), SEARCH_JS);
    writeFileSync(join(dir, SEARCH_INDEX_FILE), `export default ${JSON.stringify(pages)};\n`);
    const { searchPages } = (await import(/* @vite-ignore */ pathToFileURL(join(dir, SEARCH_HELPER_FILE)).href)) as {
      searchPages: (
        pages: unknown,
        query: string,
        limit?: number,
        language?: string
      ) => { total: number; results: Array<{ route: string; lang?: string; dir?: string }> };
    };
    expect(searchPages(pages, 'pottery').results[0].route).toBe('/exhibitions/');
    // From an Australian English page (as the layout names it, in lower case): its pages alone, though the Arabic one
    // matches better, counted alone, and the first of them within the limit.
    const en = searchPages(pages, 'pottery', 1, 'en-au');
    expect(en.total).toBe(2);
    expect(en.results).toEqual([expect.objectContaining({ route: '/en/exhibitions/' })]);
    expect(en.results[0]).not.toHaveProperty('lang');
    expect(searchPages(pages, 'pottery', 20, 'EN-AU').results.map((r) => r.route)).toEqual(['/en/exhibitions/', '/en/classes/']);
    // Words found only in Arabic: the Arabic page, in its own language and direction.
    const fallback = searchPages(pages, 'الفخار', 20, 'en-au');
    expect(fallback.total).toBe(1);
    expect(fallback.results).toEqual([expect.objectContaining({ route: '/exhibitions/', lang: 'ar', dir: 'rtl' })]);
    // Without a language, every page, as before.
    const all = searchPages(pages, 'pottery');
    expect(all.total).toBe(4);
    expect(all.results.every((r) => !('lang' in r) && !('dir' in r))).toBe(true);
  });
});
