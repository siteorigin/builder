/**
 * The site's name and default search description in its other languages (#3127): a bilingual site names itself in each
 * language, so pages, entries and archives in Arabic end their default titles with the Arabic name and fall back to the
 * Arabic description, in the generated <head>, the SEO resolver and the Search result preview alike. The site's own
 * language, and any language left without, keep the site's name and description.
 */
import { describe, expect, it } from 'vitest';
import type { PageDoc, ProjectState } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, pageFile } from '@generator/index';
import { createSeoResolver } from '@generator/seo-metadata';
import { archiveWords } from '@shared/archives';
import { defaultPageTitle, pageSharing } from '@shared/sharing';
import { inheritedSiteText, otherSiteLanguages, ownSiteTextFor, siteDescriptionIn, siteNameIn } from '@shared/site-text';
import { collectionFeed, collectionFeedLink } from '@generator/rss';
import { previewDocument } from '../../src/renderer/src/lib/seo-preview';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const titleIn = (svelte: string) => /<title>\{"([^"]*)"\}<\/title>/.exec(svelte)?.[1];
const descriptionIn = (svelte: string) => /<meta name="description" content=\{"([^"]*)"\} \/>/.exec(svelte)?.[1];

const AR_NAME = 'مركز المساحة المشتركة';
const AR_DESCRIPTION = 'مركز مجتمعي للجميع.';

/** The business starter in English with an About page in Arabic (without a description of its own) and an Arabic news collection at /ar/news/. */
function bilingual(): { s: ProjectState; about: PageDoc; home: PageDoc } {
  let s = createStarterState('business', 'Common Ground Centre', false);
  const aboutId = s.site.pageOrder.find((id) => s.pages[id].title === 'About')!;
  s = run(
    s,
    { type: 'site.update', description: 'A community centre for everyone.', baseUrl: 'https://example.com' },
    { type: 'page.update', pageId: aboutId, language: 'ar', description: '' },
    { type: 'collection.create', collectionId: 'akhbar', name: 'الأخبار', route: '/ar/news/', language: 'ar' } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'akhbar',
      entryId: 'en_khabar',
      title: 'استوديو مفتوح',
      slug: 'open-studio',
      publishedAt: '2026-11-29',
      draft: false,
      body: ['تعال.']
    }
  );
  return { s, about: s.pages[aboutId], home: s.pages[s.site.homePageId] };
}

describe('siteNameIn and siteDescriptionIn', () => {
  const site = {
    name: 'Common Ground Centre',
    description: 'For everyone.',
    language: 'en',
    siteText: { ar: { name: AR_NAME, description: AR_DESCRIPTION }, 'fr-ca': { name: 'Terrain commun' } }
  };

  it('read a language’s own name and description, then its primary language’s, then the site’s', () => {
    expect(siteNameIn(site, 'ar')).toBe(AR_NAME);
    expect(siteNameIn(site, 'AR')).toBe(AR_NAME);
    // "ar-EG" has none of its own, so it reads "ar"'s.
    expect(siteNameIn(site, 'ar-EG')).toBe(AR_NAME);
    expect(siteDescriptionIn(site, 'ar-EG')).toBe(AR_DESCRIPTION);
    // "fr-CA" has a name of its own and no description: the description is the site's.
    expect(siteNameIn(site, 'fr-CA')).toBe('Terrain commun');
    expect(siteDescriptionIn(site, 'fr-CA')).toBe('For everyone.');
    // A language without any, and "fr" (only "fr-CA" has one), use the site's own.
    expect(siteNameIn(site, 'fr')).toBe('Common Ground Centre');
    expect(siteNameIn(site, 'de')).toBe('Common Ground Centre');
  });

  it('prefer a regional language’s own over its primary language’s, piece by piece', () => {
    const both = { ...site, siteText: { ar: { name: AR_NAME, description: AR_DESCRIPTION }, 'ar-eg': { name: 'مركز مصر' } } };
    expect(siteNameIn(both, 'ar-EG')).toBe('مركز مصر');
    expect(siteDescriptionIn(both, 'ar-EG')).toBe(AR_DESCRIPTION);
    expect(siteNameIn(both, 'ar')).toBe(AR_NAME);
    // Of two spellings of one language, the lower-case one is read first.
    expect(siteNameIn({ ...site, siteText: { AR: { name: 'قديم' }, ar: { name: AR_NAME } } }, 'ar')).toBe(AR_NAME);
    expect(siteNameIn({ ...site, siteText: { ar: null } as never }, 'ar')).toBe('Common Ground Centre');
  });

  it('always use the site’s own for the site’s language, even with an entry kept for it', () => {
    const held = { ...site, language: 'ar' };
    expect(siteNameIn(held, 'ar')).toBe('Common Ground Centre');
    expect(siteNameIn(held, 'ar-EG')).toBe('Common Ground Centre');
    expect(siteDescriptionIn(held, 'AR')).toBe('For everyone.');
  });

  it('ignore wording that says nothing and hand-edited shapes', () => {
    expect(siteNameIn({ ...site, siteText: { ar: { name: '   ' } } }, 'ar')).toBe('Common Ground Centre');
    expect(siteNameIn({ ...site, siteText: { ar: 'x' } as never }, 'ar')).toBe('Common Ground Centre');
    expect(siteNameIn({ ...site, siteText: [] as never }, 'ar')).toBe('Common Ground Centre');
    expect(siteNameIn({ ...site, siteText: { AR: { name: AR_NAME } } }, 'ar')).toBe(AR_NAME);
  });
});

describe('site.update siteText', () => {
  it('sets each piece on its own, clears it with "", and drops a language left with neither', () => {
    let s = bilingual().s;
    s = run(s, { type: 'site.update', siteText: { language: 'AR', name: `  ${AR_NAME}  ` } });
    expect(s.site.siteText).toEqual({ ar: { name: AR_NAME } });
    s = run(s, { type: 'site.update', siteText: { language: 'ar', description: AR_DESCRIPTION } });
    expect(s.site.siteText).toEqual({ ar: { name: AR_NAME, description: AR_DESCRIPTION } });
    s = run(s, { type: 'site.update', siteText: { language: 'ar', name: '' } });
    expect(s.site.siteText).toEqual({ ar: { description: AR_DESCRIPTION } });
    // Another language's are kept through edits of this one's.
    s = run(
      s,
      { type: 'site.update', siteText: { language: 'he', name: 'מרכז' } },
      { type: 'site.update', siteText: { language: 'ar', description: ' ' } }
    );
    expect(s.site.siteText).toEqual({ he: { name: 'מרכז' } });
    s = run(s, { type: 'site.update', siteText: { language: 'he', name: '' } });
    expect(s.site.siteText).toBeUndefined();
  });

  it('folds a hand-written key into the lower-case one', () => {
    const s = bilingual().s;
    s.site.siteText = { 'Ar-Eg': { name: 'قديم', description: 'وصف' } };
    expect(ownSiteTextFor(s.site, 'ar-eg')).toEqual({ name: 'قديم', description: 'وصف' });
    expect(run(s, { type: 'site.update', siteText: { language: 'ar-EG', name: AR_NAME } }).site.siteText).toEqual({
      'ar-eg': { name: AR_NAME, description: 'وصف' }
    });
  });

  it('turns down the site’s own language, a code that is no language, and text over the limit', () => {
    const s = bilingual().s;
    expect(() => run(s, { type: 'site.update', siteText: { language: 'EN', name: 'Other' } })).toThrow(/site's own language/);
    expect(() => run(s, { type: 'site.update', siteText: { language: '__proto__', name: 'x' } })).toThrow(/Language must be a code/);
    expect(() => run(s, { type: 'site.update', siteText: { language: 'ar', name: 'x'.repeat(81) } })).toThrow(/longer than the 80 allowed/);
    expect(() => run(s, { type: 'site.update', siteText: { language: 'ar', description: 'x'.repeat(321) } })).toThrow(
      /longer than the 320 allowed/
    );
    // The operation's own schema holds the same limits, and takes text right at them.
    expect(
      validateOperation({ type: 'site.update', siteText: { language: 'ar', name: 'x'.repeat(80), description: 'x'.repeat(320) } }).ok
    ).toBe(true);
    expect(validateOperation({ type: 'site.update', siteText: { language: 'ar', name: 'x'.repeat(81) } }).ok).toBe(false);
    expect(validateOperation({ type: 'site.update', siteText: { language: 'ar', description: 'x'.repeat(321) } }).ok).toBe(false);
    expect(validateOperation({ type: 'site.update', siteText: { language: 'ar', tagline: 'x' } }).ok).toBe(false);
  });
});

describe('a page, entry and archive in another language', () => {
  const localized = () => {
    const { s, about, home } = bilingual();
    return { s: run(s, { type: 'site.update', siteText: { language: 'ar', name: AR_NAME, description: AR_DESCRIPTION } }), about, home };
  };

  it('end their default titles with the name for their language and fall back to its description', () => {
    const { s, about, home } = localized();
    expect(defaultPageTitle(s, about)).toBe(`About · ${AR_NAME}`);
    expect(pageSharing(s, s.pages[about.id])).toMatchObject({ title: `About · ${AR_NAME}`, description: AR_DESCRIPTION });
    // The English Home keeps the site's own.
    expect(pageSharing(s, home)).toMatchObject({ title: 'Common Ground Centre', description: 'A community centre for everyone.' });
    const resolver = createSeoResolver(s);
    expect(resolver.resolve({ kind: 'page', pageId: about.id })).toMatchObject({
      title: `About · ${AR_NAME}`,
      description: AR_DESCRIPTION,
      language: 'ar'
    });
    // The entry has no excerpt or description of its own: it falls back to the Arabic description too.
    const entry = run(s, { type: 'entry.update', collectionId: 'akhbar', entryId: 'en_khabar', excerpt: '' } as EditOperation);
    expect(createSeoResolver(entry).resolve({ kind: 'entry', collectionId: 'akhbar', entryId: 'en_khabar' })).toMatchObject({
      title: `استوديو مفتوح · ${AR_NAME}`,
      description: AR_DESCRIPTION,
      language: 'ar'
    });
    expect(archiveWords(s, { collectionId: 'akhbar', page: 1, pages: 1 })).toMatchObject({
      title: `الأخبار · ${AR_NAME}`,
      description: AR_DESCRIPTION
    });
    // A page's own title and description still win.
    const own = run(s, { type: 'page.update', pageId: about.id, seoTitle: 'من نحن', description: 'قصتنا' });
    expect(pageSharing(own, own.pages[about.id])).toMatchObject({ title: 'من نحن', description: 'قصتنا' });
  });

  it('are written into the generated page and shown in the Search result preview', () => {
    const { s, about, home } = localized();
    const files = generateProject(s);
    const aboutFile = files.get(pageFile(s.pages[about.id]))!;
    expect(titleIn(aboutFile)).toBe(`About · ${AR_NAME}`);
    expect(descriptionIn(aboutFile)).toBe(AR_DESCRIPTION);
    expect(titleIn(files.get(pageFile(home))!)).toBe('Common Ground Centre');
    expect(previewDocument(s, { kind: 'page', pageId: about.id })!.siteName).toBe(AR_NAME);
    expect(previewDocument(s, { kind: 'page', pageId: home.id })!.siteName).toBe('Common Ground Centre');
  });

  it('use the site’s own name and description while their language has none', () => {
    const { s, about } = bilingual();
    expect(pageSharing(s, s.pages[about.id])).toMatchObject({
      title: 'About · Common Ground Centre',
      description: 'A community centre for everyone.'
    });
    expect(previewDocument(s, { kind: 'page', pageId: about.id })!.siteName).toBe('Common Ground Centre');
    const named = run(s, { type: 'site.update', siteText: { language: 'ar', name: AR_NAME } });
    expect(pageSharing(named, named.pages[about.id])).toMatchObject({
      title: `About · ${AR_NAME}`,
      description: 'A community centre for everyone.'
    });
  });
});

describe('otherSiteLanguages', () => {
  it('lists the languages the site’s pages and collections are in besides its own, then any it keeps a name for', () => {
    const { s } = bilingual();
    expect(otherSiteLanguages(createStarterState('business', 'Solo', false))).toEqual([]);
    expect(otherSiteLanguages(s)).toEqual(['ar']);
    const kept = run(s, { type: 'site.update', siteText: { language: 'he', name: 'מרכז' } });
    expect(otherSiteLanguages(kept)).toEqual(['ar', 'he']);
  });
});

describe('layout, not-found page, feeds and overview', () => {
  /** The bilingual site with Home translated into Arabic at /ar/ and the Arabic name and description set. */
  function sectioned() {
    const { s } = bilingual();
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId: s.site.homePageId, title: 'الرئيسية' }]);
    const arHome = (res.results[0] as { pageId: string }).pageId;
    return run(
      res.state,
      { type: 'page.update', pageId: arHome, route: '/ar/', language: 'ar', linkTranslationTo: s.site.homePageId },
      { type: 'site.update', siteText: { language: 'ar', name: AR_NAME, description: AR_DESCRIPTION } }
    );
  }

  it('names the site in og:site_name by the language of the page the layout is on', () => {
    const layout = generateProject(sectioned()).get('src/routes/+layout.svelte')!;
    expect(layout).toContain(`const SITE_NAMES = {"ar":${JSON.stringify(AR_NAME)}};`);
    // A page in another language with no translated Home names it too.
    const { s } = bilingual();
    const he = run(
      s,
      { type: 'page.update', pageId: s.site.pageOrder.find((id) => s.pages[id].title === 'Contact')!, language: 'he' },
      { type: 'site.update', siteText: { language: 'he', name: 'מרכז' } }
    );
    expect(generateProject(he).get('src/routes/+layout.svelte')).toContain('const SITE_NAMES = {"he":"מרכז"};');
    // And so does the not-found page shown for it, by the lower-case code.
    const notFound = [...generateProject(he)].find(([path, src]) => path.endsWith('.svelte') && src.includes('notFoundHeading + '))![1];
    expect(notFound).toContain('const SITE_NAMES = {"he":"מרכז"};');
    expect(layout).toContain(
      '<meta property="og:site_name" content={Object.hasOwn(SITE_NAMES, language) ? SITE_NAMES[language] : "Common Ground Centre"} />'
    );
    // Without a name of another language's, the tag is the site's own, as it always was.
    const plain = generateProject(bilingual().s).get('src/routes/+layout.svelte')!;
    expect(plain).toContain('<meta property="og:site_name" content={"Common Ground Centre"} />');
    expect(plain).not.toContain('SITE_NAMES');
  });

  it('ends the not-found title with the name of the language section a missing address is in', () => {
    const files = generateProject(sectioned());
    const notFound = [...files].find(([path, src]) => path.endsWith('.svelte') && src.includes('notFoundHeading + '))![1];
    expect(notFound).toContain(`const SITE_NAMES = {"ar":${JSON.stringify(AR_NAME)}};`);
    expect(notFound).toContain('(Object.hasOwn(SITE_NAMES, language()) ? SITE_NAMES[language()] : SITE_NAME)');
  });

  it('titles and describes a collection’s own feed in its language', () => {
    const s = sectioned();
    const feed = collectionFeed(s, 'akhbar');
    expect(feed).toMatchObject({ title: `${AR_NAME} – الأخبار`, description: AR_DESCRIPTION });
    expect(collectionFeedLink(s, 'akhbar')?.title).toBe(`${AR_NAME} – الأخبار`);
  });

  it('keeps a name on one line, and the placeholder says what an empty field uses', () => {
    let s = run(bilingual().s, { type: 'site.update', siteText: { language: 'ar', name: 'مركز\n المساحة' } });
    expect(s.site.siteText).toEqual({ ar: { name: 'مركز المساحة' } });
    s = run(s, { type: 'site.update', siteText: { language: 'ar-EG', description: 'وصف مصري' } });
    expect(inheritedSiteText(s.site, 'ar-EG', 'name')).toBe('مركز المساحة');
    expect(inheritedSiteText(s.site, 'ar-EG', 'description')).toBe('A community centre for everyone.');
    expect(inheritedSiteText(s.site, 'ar', 'name')).toBe('Common Ground Centre');
  });
});
