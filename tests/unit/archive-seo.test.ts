/**
 * A collection's index and its category archives (#883) say what they are when they are found or shared, as every
 * page and entry does: a description (the author's, or a default), Open Graph and X (Twitter) card tags, and the
 * site's structured data with a trail from Home.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { liveRedirects } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import { generateHostRedirects } from '@generator/host-redirects';
import { validateState } from '@pipeline/validate';
import { redirectSourceProblem } from '@shared/redirects';
import { withPublished } from '@shared/published';
import { deliveredEntries } from '@shared/collections';
import { archiveWords, deliveredArchives } from '@shared/archives';
import { checkHeld, fieldKey, placeOf, readFields, shownField } from '@shared/held';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const route = (f: string) => `src/routes/${f.replace(/^\/|\/$/g, '')}/+page.svelte`;
const post = (entryId: string, title: string, publishedAt: string, categories: string[]): EditOperation =>
  ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId,
    title,
    publishedAt,
    draft: false,
    body: [`${title}.`],
    terms: { categories }
  }) as EditOperation;

function blog(baseUrl = 'https://example.com'): ProjectState {
  const start = createStarterState('business', 'Riverside Studio', false);
  start.site.language = 'en-GB';
  return run(
    start,
    { type: 'site.update', baseUrl } as EditOperation,
    {
      type: 'collection.create',
      collectionId: 'posts',
      taxonomies: { categories: { label: 'Categories', terms: { news: { label: 'News' }, craft: { label: 'Craft' } } } }
    } as EditOperation,
    post('en_kiln', 'New kiln', '2026-04-01', ['news']),
    post('en_glaze', 'Glaze night', '2026-03-10', ['craft']),
    post('en_open', 'Open studio', '2026-02-20', ['news'])
  );
}

const files = (s: ProjectState) => generateProject(publishedState(s));

/** The project once the website has been exported as it is now: only addresses it delivered are kept when they move (#3093). */
function exported(s: ProjectState): ProjectState {
  const live = publishedState(s);
  return { ...s, published: withPublished(s.published, live, deliveredEntries(live), deliveredArchives(live)) ?? s.published };
}
/** The structured data a generated file carries, parsed. */
const graph = (source: string) => {
  const scripts = [...source.matchAll(/\{@html ("(?:[^"\\]|\\.)*")\}/g)]
    .map((m) => JSON.parse(m[1]) as string)
    .filter((html) => html.startsWith('<script type="application/ld+json">'));
  if (!scripts.length) return null;
  expect(scripts).toHaveLength(1);
  return JSON.parse(scripts[0].replace(/^<script type="application\/ld\+json">|<\/script>$/g, '')) as {
    '@graph': Array<Record<string, unknown>>;
  };
};

describe('a collection’s archive pages when found or shared', () => {
  it('give the index and each category page a description, sharing tags and structured data', () => {
    const out = files(blog());
    for (const r of ['/blog/', '/blog/category/news/']) {
      const source = out.get(route(r))!;
      expect(source).toMatch(/<meta name="description" content=\{"[^"]+"\} \/>/);
      expect(source).toMatch(/<meta property="og:description" content=\{"[^"]+"\} \/>/);
      expect(source).toContain('<meta name="twitter:card" content="summary" />');
      expect(source).toMatch(/<meta name="twitter:title" content=\{"[^"]+"\} \/>/);
      expect(source).toMatch(/<meta name="twitter:description" content=\{"[^"]+"\} \/>/);
      expect(source).toContain(`<link rel="canonical" href={"https://example.com${r}"} />`);
      const g = graph(source);
      expect(g).not.toBeNull();
      const page = g!['@graph'].find((n) => n['@id'] === `https://example.com${r}#webpage`);
      expect(page).toBeDefined();
      expect(page!['@type']).toEqual(['WebPage', 'CollectionPage']);
      expect(page!.description).toEqual(expect.any(String));
    }
  });

  it('use the description the author gave the collection and each category', () => {
    const s = run(
      blog(),
      { type: 'collection.update', collectionId: 'posts', description: 'Notes from the studio floor.' },
      {
        type: 'collection.update',
        collectionId: 'posts',
        termSearch: { taxonomyId: 'categories', termId: 'news', description: 'What is new at the studio.' }
      }
    );
    const out = files(s);
    for (const [r, text] of [
      ['/blog/', 'Notes from the studio floor.'],
      ['/blog/category/news/', 'What is new at the studio.']
    ]) {
      const source = out.get(route(r))!;
      for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"'])
        expect(source).toContain(`<meta ${tag} content={${JSON.stringify(text)}} />`);
      expect(graph(source)!['@graph'].find((n) => n['@id'] === `https://example.com${r}#webpage`)!.description).toBe(text);
    }
    // The category's own words are not the index's, nor the other category's.
    expect(out.get(route('/blog/category/craft/'))).toContain(
      '<meta name="description" content={"Posts filed under Craft, from Riverside Studio."} />'
    );
    // Cleared, the index goes back to the site's description, then to a sentence naming the collection.
    const cleared = run(s, { type: 'collection.update', collectionId: 'posts', description: '' });
    expect(cleared.collections.posts.settings).not.toHaveProperty('description');
    const described = run(cleared, { type: 'site.update', description: 'A pottery studio by the river.' } as EditOperation);
    expect(files(described).get(route('/blog/'))).toContain('<meta name="description" content={"A pottery studio by the river."} />');
    const bare = structuredClone(cleared);
    bare.site.description = '';
    expect(files(bare).get(route('/blog/'))).toContain('<meta name="description" content={"Posts from Riverside Studio."} />');
  });

  it('say the same thing in every tag and in the structured data, with a trail from Home through the index', () => {
    const s = run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 1 });
    const out = files(s);
    const news2 = out.get(route('/blog/category/news/page/2/'))!;
    const description = 'Posts filed under News, from Riverside Studio.';
    for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"'])
      expect(news2).toContain(`<meta ${tag} content={${JSON.stringify(description)}} />`);
    expect(news2).toContain('<title>{"Posts filed under News – Page 2 of 2 · Riverside Studio"}</title>');
    expect(news2).toContain('<meta property="og:locale" content="en_GB" />');
    expect(news2).toContain('<link rel="canonical" href={"https://example.com/blog/category/news/page/2/"} />');
    const nodes = graph(news2)!['@graph'];
    const page = nodes.find((n) => n['@id'] === 'https://example.com/blog/category/news/page/2/#webpage')!;
    expect(page['@type']).toEqual(['WebPage', 'CollectionPage']);
    expect(page.description).toBe(description);
    const trail = nodes.find((n) => n['@type'] === 'BreadcrumbList')!.itemListElement as Array<{ name: string; item: string }>;
    expect(trail.map((t) => [t.name, t.item])).toEqual([
      ['Home', 'https://example.com/'],
      ['Posts', 'https://example.com/blog/'],
      ['News', 'https://example.com/blog/category/news/'],
      ['News – Page 2 of 2', 'https://example.com/blog/category/news/page/2/']
    ]);
    const index = graph(out.get(route('/blog/'))!)!['@graph'];
    expect(index.find((n) => n['@type'] === 'BreadcrumbList')!.itemListElement).toHaveLength(2);
    const index2 = graph(out.get(route('/blog/page/2/'))!)!['@graph'];
    expect((index2.find((n) => n['@type'] === 'BreadcrumbList')!.itemListElement as Array<{ name: string }>).map((t) => t.name)).toEqual([
      'Home',
      'Posts',
      'Posts – Page 2 of 3'
    ]);
  });

  it('trail through the index of a collection whose address theirs is inside', () => {
    const s = run(
      blog(),
      { type: 'collection.update', collectionId: 'posts', route: '/news/blog/' },
      { type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' } as EditOperation,
      {
        type: 'entry.create',
        collectionId: 'news',
        entryId: 'en_note',
        title: 'A note',
        publishedAt: '2026-01-01',
        draft: false,
        body: ['Hi.']
      } as EditOperation
    );
    const trail = graph(files(s).get(route('/news/blog/category/news/'))!)!['@graph'].find((n) => n['@type'] === 'BreadcrumbList')!
      .itemListElement as Array<{ name: string; item: string }>;
    expect(trail.map((t) => t.item)).toEqual([
      'https://example.com/',
      'https://example.com/news/',
      'https://example.com/news/blog/',
      'https://example.com/news/blog/category/news/'
    ]);
  });

  it('keep their description and sharing tags without a public URL, leaving out what needs one', () => {
    const out = files(blog(''));
    const index = out.get(route('/blog/'))!;
    expect(index).toMatch(/<meta name="description" content=\{"[^"]+"\} \/>/);
    for (const r of ['/blog/', '/blog/category/news/']) {
      expect(out.get(route(r))).toMatch(/<meta property="og:description" content=\{"[^"]+"\} \/>/);
      expect(out.get(route(r))).toMatch(/<meta name="twitter:description" content=\{"[^"]+"\} \/>/);
    }
    expect(index).toContain('<meta name="twitter:card" content="summary" />');
    expect(index).not.toContain('rel="canonical"');
    expect(graph(index)).toBeNull();
  });

  it('write names as they are, braces and dollar signs too', () => {
    const s = run(
      blog(),
      { type: 'collection.update', collectionId: 'posts', name: 'Notes {site} $&' },
      {
        type: 'collection.renameTerm',
        collectionId: 'posts',
        taxonomyId: 'categories',
        termId: 'news',
        label: 'News {collection}',
        newTermId: 'news'
      }
    );
    const out = files(s);
    expect(out.get(route('/blog/category/news/'))).toContain(
      `<meta name="description" content={${JSON.stringify('Notes {site} $& filed under News {collection}, from Riverside Studio.')}} />`
    );
  });

  it('keep a category’s description through a rename and a change to the groupings, and clear it when emptied', () => {
    let s = run(blog(), {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'categories', termId: 'news', description: '  What is new.  ' }
    });
    expect(s.collections.posts.settings.taxonomies.categories.terms.news).toEqual({ label: 'News', description: 'What is new.' });
    s = run(s, { type: 'collection.renameTerm', collectionId: 'posts', taxonomyId: 'categories', termId: 'news', label: 'Studio news' });
    expect(s.collections.posts.settings.taxonomies.categories.terms['studio-news']).toEqual({
      label: 'Studio news',
      description: 'What is new.',
      formerIds: ['news']
    });
    const taxonomies = Object.fromEntries(
      Object.entries(s.collections.posts.settings.taxonomies).map(([id, t]) => [
        id,
        { label: t.label, terms: Object.fromEntries(Object.entries(t.terms).map(([tid, x]) => [tid, { label: x.label }])) }
      ])
    );
    s = run(s, { type: 'collection.update', collectionId: 'posts', taxonomies });
    expect(s.collections.posts.settings.taxonomies.categories.terms['studio-news'].description).toBe('What is new.');
    s = run(s, {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'categories', termId: 'studio-news', description: ' ' },
      description: ''
    });
    expect(s.collections.posts.settings.taxonomies.categories.terms['studio-news']).toEqual({ label: 'Studio news', formerIds: ['news'] });
    expect(s.collections.posts.settings).not.toHaveProperty('description');
    expect(() =>
      run(s, {
        type: 'collection.update',
        collectionId: 'posts',
        termSearch: { taxonomyId: 'categories', termId: 'nope', description: 'x' }
      })
    ).toThrow(/no category "nope"/);
  });

  it('give a tag archive its own description and a choice to leave search engines, the sitemap and the graph', () => {
    let s = run(blog(), { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Kilns', termId: 'kilns' }, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_kiln',
      terms: { tags: ['kilns'] }
    } as EditOperation);
    const tag = '/blog/tag/kilns/';
    expect(files(s).get(route(tag))).not.toContain('name="robots"');
    expect(files(s).get('static/sitemap.xml')).toContain(`https://example.com${tag}`);
    s = run(s, {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'tags', termId: 'kilns', description: ' All about kilns. ', noindex: true }
    });
    expect(s.collections.posts.settings.taxonomies.tags.terms.kilns).toEqual({
      label: 'Kilns',
      description: 'All about kilns.',
      noindex: true
    });
    const out = files(s);
    const source = out.get(route(tag))!;
    expect(source).toContain('<meta name="description" content={"All about kilns."} />');
    expect(source).toContain('<meta name="robots" content="noindex" />');
    expect(graph(source)).toBeNull();
    expect(out.get('static/sitemap.xml')).not.toContain(tag);
    expect(out.get('static/sitemap.xml')).toContain('https://example.com/blog/category/news/');
    expect(out.get(route(tag))).toBeDefined();
    // Renamed and re-saved with the groupings, it stays hidden; allowing it again lists it.
    s = run(s, {
      type: 'collection.renameTerm',
      collectionId: 'posts',
      taxonomyId: 'tags',
      termId: 'kilns',
      label: 'Kilns',
      newTermId: 'kilns'
    });
    expect(s.collections.posts.settings.taxonomies.tags.terms.kilns.noindex).toBe(true);
    s = run(s, { type: 'collection.update', collectionId: 'posts', termSearch: { taxonomyId: 'tags', termId: 'kilns', noindex: false } });
    expect(s.collections.posts.settings.taxonomies.tags.terms.kilns).toEqual({ label: 'Kilns', description: 'All about kilns.' });
    expect(files(s).get('static/sitemap.xml')).toContain(tag);
    expect(() =>
      run(s, { type: 'collection.update', collectionId: 'posts', termSearch: { taxonomyId: 'tags', termId: 'nope', noindex: true } })
    ).toThrow(/no tag "nope"/);
    expect(() => run(s, { type: 'collection.update', collectionId: 'posts', termSearch: { taxonomyId: 'tags', termId: 'kilns' } })).toThrow(
      /Say what to change/
    );
  });

  it('let a category archive leave search engines, the sitemap and the graph', () => {
    const category = '/blog/category/news/';
    const other = '/blog/category/craft/';
    let s = blog();
    expect(files(s).get('static/sitemap.xml')).toContain(`https://example.com${category}`);
    s = run(s, {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'categories', termId: 'news', noindex: true }
    });
    const out = files(s);
    expect(out.get(route(category))).toContain('<meta name="robots" content="noindex" />');
    expect(graph(out.get(route(category))!)).toBeNull();
    expect(out.get('static/sitemap.xml')).not.toContain(category);
    // Only the one asked for.
    expect(out.get(route(other))).not.toContain('name="robots"');
    expect(out.get('static/sitemap.xml')).toContain(`https://example.com${other}`);
    s = run(s, {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'categories', termId: 'news', noindex: false }
    });
    expect(s.collections.posts.settings.taxonomies.categories.terms.news.noindex).toBeUndefined();
    expect(files(s).get('static/sitemap.xml')).toContain(category);
  });

  it('title each archive by its collection as well as its term, so an entry or another collection’s archive reads apart (#5949)', () => {
    const s = run(
      blog(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Ada Renner', termId: 'ada-renner' },
      post('en_ada', 'Ada Renner', '2026-05-01', ['news']),
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_ada', terms: { tags: ['ada-renner'] } } as EditOperation,
      {
        type: 'collection.create',
        collectionId: 'work',
        name: 'Work',
        route: '/work/',
        taxonomies: { categories: { label: 'Categories', terms: { news: { label: 'News' } } } }
      } as EditOperation,
      { ...post('en_job', 'A job', '2026-01-01', ['news']), collectionId: 'work' } as EditOperation
    );
    const out = files(s);
    const title = (r: string) => JSON.parse(/<title>\{(".*?")\}<\/title>/.exec(out.get(route(r))!)![1]) as string;
    expect(title('/blog/ada-renner/')).toBe('Ada Renner · Riverside Studio');
    expect(title('/blog/tag/ada-renner/')).toBe('Posts tagged Ada Renner · Riverside Studio');
    expect(title('/blog/category/news/')).toBe('Posts filed under News · Riverside Studio');
    expect(title('/work/category/news/')).toBe('Work filed under News · Riverside Studio');
    expect(title('/blog/category/craft/')).toBe('Posts filed under Craft · Riverside Studio');
    expect(title('/blog/')).toBe('Posts · Riverside Studio');
    // Link previews say the same; the page itself is headed with the tag's name alone.
    const tag = out.get(route('/blog/tag/ada-renner/'))!;
    for (const t of ['property="og:title"', 'name="twitter:title"'])
      expect(tag).toContain(`<meta ${t} content={"Posts tagged Ada Renner · Riverside Studio"} />`);
    expect(archiveWords(s, { collectionId: 'posts', term: { taxonomy: 'tags', id: 'ada-renner' }, page: 1, pages: 1 })).toMatchObject({
      heading: 'Ada Renner',
      name: 'Ada Renner'
    });
  });

  it('title a term of the collection’s own grouping by it, in the collection’s language and the site’s own wording (#5949)', () => {
    const s = run(blog(), {
      type: 'collection.update',
      collectionId: 'posts',
      taxonomies: {
        categories: { label: 'Categories', terms: { news: { label: 'News' }, craft: { label: 'Craft' } } },
        topics: { label: 'Topics', terms: { glaze: { label: 'Glaze {tag} $&' } } }
      }
    } as EditOperation);
    const glaze = { collectionId: 'posts', term: { taxonomy: 'topics', id: 'glaze' }, page: 1, pages: 1 };
    expect(archiveWords(s, glaze).title).toBe('Posts in Glaze {tag} $& (Topics) · Riverside Studio');
    const french = structuredClone(s);
    french.site.language = 'fr';
    expect(archiveWords(french, glaze).title).not.toBe(archiveWords(s, glaze).title);
    expect(archiveWords(french, glaze).title).toContain('Glaze {tag} $&');
    const worded = run(s, {
      type: 'site.update',
      visitorText: { language: 'en-GB', text: { archiveTermTitle: '{grouping}: {term}, all {collection}' } }
    } as EditOperation);
    expect(archiveWords(worded, glaze).title).toBe('Topics: Glaze {tag} $&, all Posts · Riverside Studio');
  });

  it('take a search title of their own, whole, through a rename and a change to the groupings (#5949)', () => {
    let s = run(
      blog(),
      { type: 'collection.update', collectionId: 'posts', pageSize: 1, seoTitle: ' Notes from the studio ' },
      {
        type: 'collection.update',
        collectionId: 'posts',
        termSearch: { taxonomyId: 'categories', termId: 'news', seoTitle: ' What is new at the studio ' }
      }
    );
    expect(s.collections.posts.settings.seoTitle).toBe('Notes from the studio');
    const out = files(s);
    for (const [r, text] of [
      ['/blog/', 'Notes from the studio'],
      ['/blog/page/2/', 'Notes from the studio – Page 2 of 3'],
      ['/blog/category/news/', 'What is new at the studio'],
      ['/blog/category/news/page/2/', 'What is new at the studio – Page 2 of 2']
    ]) {
      expect(out.get(route(r))).toContain(`<title>{${JSON.stringify(text)}}</title>`);
      expect(out.get(route(r))).toContain(`<meta property="og:title" content={${JSON.stringify(text)}} />`);
    }
    // Wording of the author's that leaves the page number out never gives two pages one title.
    const unnumbered = run(s, {
      type: 'site.update',
      visitorText: { language: 'en-GB', text: { archivePageOf: 'More' } }
    } as EditOperation);
    expect(files(unnumbered).get(route('/blog/page/2/'))).toContain('<title>{"Notes from the studio – Page 2 of 3"}</title>');
    const numbered = run(s, {
      type: 'site.update',
      visitorText: { language: 'en-GB', text: { archivePageOf: 'Sheet {page}' } }
    } as EditOperation);
    expect(files(numbered).get(route('/blog/page/2/'))).toContain('<title>{"Notes from the studio – Sheet 2"}</title>');
    s = run(s, { type: 'collection.renameTerm', collectionId: 'posts', taxonomyId: 'categories', termId: 'news', label: 'Studio news' });
    const taxonomies = {
      categories: { label: 'Categories', terms: { 'studio-news': { label: 'Studio news' }, craft: { label: 'Craft' } } }
    };
    s = run(s, { type: 'collection.update', collectionId: 'posts', taxonomies });
    expect(s.collections.posts.settings.taxonomies.categories.terms['studio-news']).toEqual({
      label: 'Studio news',
      seoTitle: 'What is new at the studio',
      formerIds: ['news']
    });
    // Emptied, each goes back to the wording the website writes.
    s = run(
      s,
      { type: 'collection.update', collectionId: 'posts', seoTitle: '' },
      { type: 'collection.update', collectionId: 'posts', termSearch: { taxonomyId: 'categories', termId: 'studio-news', seoTitle: ' ' } }
    );
    expect(s.collections.posts.settings).not.toHaveProperty('seoTitle');
    expect(s.collections.posts.settings.taxonomies.categories.terms['studio-news']).toEqual({ label: 'Studio news', formerIds: ['news'] });
    // One too long to have been saved here, or not words, is a damaged file.
    const said = (title: unknown, index: boolean) => {
      const damaged = structuredClone(s);
      const { settings } = damaged.collections.posts;
      (index ? settings : settings.taxonomies.categories.terms.craft).seoTitle = title as string;
      return validateState(damaged).filter((d) => d.message.includes('search title')).length;
    };
    for (const index of [true, false]) {
      expect(said('x'.repeat(120), index)).toBe(0);
      expect(said('x'.repeat(121), index)).toBe(1);
      expect(said(7, index)).toBe(1);
    }
  });

  it('hold a search title typed while the AI ran apart from a description (#5949)', () => {
    const search = (text: object) =>
      ({
        type: 'collection.update',
        collectionId: 'posts',
        termSearch: { taxonomyId: 'categories', termId: 'news', ...text }
      }) as EditOperation;
    const s = run(blog(), search({ seoTitle: 'Old title', description: 'Old.' }));
    const typed = search({ seoTitle: 'New title' });
    expect(readFields(s, [typed])).toEqual([{ found: true, value: { termSearch: 'Old title', term: 'News' } }]);
    expect(fieldKey([typed])).not.toBe(fieldKey([search({ description: 'New.' })]));
    const base = readFields(s, [typed])!.map((r) => (r.found ? r.value : undefined));
    expect(checkHeld(run(s, search({ description: 'Theirs.' })), [typed], base).kind).toBe('apply');
    expect(checkHeld(run(s, search({ seoTitle: 'Theirs' })), [typed], base).kind).toBe('changed');
    const index: EditOperation = { type: 'collection.update', collectionId: 'posts', seoTitle: 'New title' };
    expect(readFields(s, [index])).toEqual([{ found: true, value: { seoTitle: '' } }]);
    expect(readFields(run(s, index), [index])).toEqual([{ found: true, value: { seoTitle: 'New title' } }]);
    expect(shownField(index, { seoTitle: 'Was' })).toBe('Was');
  });

  it('hold a tag description typed while the AI ran, and take noindex in the groupings of a new collection', () => {
    const s = run(
      blog(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Kilns', termId: 'kilns' },
      { type: 'collection.update', collectionId: 'posts', termSearch: { taxonomyId: 'tags', termId: 'kilns', description: 'Old.' } }
    );
    const typed: EditOperation = {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'tags', termId: 'kilns', description: 'New.' }
    };
    expect(readFields(s, [typed])).toEqual([{ found: true, value: { termSearch: 'Old.', term: 'Kilns' } }]);
    expect(shownField(typed, { termSearch: 'Old.', term: 'Kilns' })).toBe('Old.');
    expect(fieldKey([typed])).not.toBe(
      fieldKey([
        { type: 'collection.update', collectionId: 'posts', termSearch: { taxonomyId: 'tags', termId: 'other', description: 'x' } }
      ])
    );
    // The switch is a gesture, never held.
    expect(
      readFields(s, [
        { type: 'collection.update', collectionId: 'posts', termSearch: { taxonomyId: 'tags', termId: 'kilns', noindex: true } }
      ])
    ).toBeNull();
    const made = run(createStarterState('business', 'Riverside Studio', false), {
      type: 'collection.create',
      collectionId: 'posts',
      taxonomies: { tags: { label: 'Tags', terms: { kilns: { label: 'Kilns', noindex: true }, glaze: { label: 'Glaze' } } } }
    } as EditOperation);
    expect(made.collections.posts.settings.taxonomies.tags.terms.kilns).toEqual({ label: 'Kilns', noindex: true });
    expect(made.collections.posts.settings.taxonomies.tags.terms.glaze).toEqual({ label: 'Glaze' });
  });

  it('hold a description typed while the AI ran as a field of its own, one per category', () => {
    const s = run(blog(), {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'categories', termId: 'news', description: 'Old.' }
    });
    const news: EditOperation = {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'categories', termId: 'news', description: 'New.' }
    };
    const craft: EditOperation = {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'categories', termId: 'craft', description: 'Craft.' }
    };
    const index: EditOperation = { type: 'collection.update', collectionId: 'posts', description: 'Index.' };
    expect(readFields(s, [news])).toEqual([{ found: true, value: { termSearch: 'Old.', term: 'News' } }]);
    expect(shownField(news, readFields(s, [news])![0].found ? (readFields(s, [news])![0] as { value: unknown }).value : null)).toBe('Old.');
    expect(placeOf(s, news)).toBe('News archive of Posts');
    expect(readFields(s, [index])).toEqual([{ found: true, value: { description: '' } }]);
    expect(fieldKey([news])).not.toBe(fieldKey([craft]));
    // Changed meanwhile, it is a conflict, not overwritten; another category's change is not.
    const base = readFields(s, [news])!.map((r) => (r.found ? r.value : undefined));
    const elsewhere = run(s, {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'categories', termId: 'craft', description: 'Theirs.' }
    });
    expect(checkHeld(elsewhere, [news], base).kind).toBe('apply');
    const changed = run(s, {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: { taxonomyId: 'categories', termId: 'news', description: 'Theirs.' }
    });
    expect(checkHeld(changed, [news], base).kind).toBe('changed');
    // Another category given its ID meanwhile is not the one it was typed for.
    const swapped = run(
      s,
      { type: 'collection.renameTerm', collectionId: 'posts', taxonomyId: 'categories', termId: 'news', label: 'Studio news' },
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Updates', termId: 'news' } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', termSearch: { taxonomyId: 'categories', termId: 'news', description: 'Old.' } }
    );
    expect(checkHeld(swapped, [news], base).kind).toBe('changed');
    // Other settings of a collection are never held.
    expect(readFields(s, [{ type: 'collection.update', collectionId: 'posts', pageSize: 3 }])).toBeNull();
  });
});

describe('a collection that moves (#1548)', () => {
  it('keeps its index, its later pages and its category archives working at their old addresses', () => {
    const s = exported(run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 1 }));
    const moved = run(s, { type: 'collection.update', collectionId: 'posts', route: '/journal/repair-notes/' });
    const live = liveRedirects(publishedState(moved));
    const sent = Object.fromEntries(live.map((r) => [r.from, r.to]));
    expect(sent).toMatchObject({
      '/blog/': '/journal/repair-notes/',
      '/blog/page/2/': '/journal/repair-notes/page/2/',
      '/blog/page/3/': '/journal/repair-notes/page/3/',
      '/blog/category/news/': '/journal/repair-notes/category/news/',
      '/blog/category/news/page/2/': '/journal/repair-notes/category/news/page/2/',
      '/blog/category/craft/': '/journal/repair-notes/category/craft/',
      // The entries' own addresses still follow them.
      '/blog/new-kiln/': '/journal/repair-notes/new-kiln/'
    });
    const out = files(moved);
    expect(out.has(route('/journal/repair-notes/category/news/page/2/'))).toBe(true);
    expect(out.get(route('/blog/category/news/'))).toContain('/journal/repair-notes/category/news/');
    // A category's later page is deeper than a page can be, and is kept all the same, with its HTTP 301 rule.
    expect(out.get(route('/blog/category/news/page/2/'))).toContain('/journal/repair-notes/category/news/page/2/');
    expect(generateHostRedirects(publishedState(moved))).toContain(
      '/blog/category/news/page/2/ /journal/repair-notes/category/news/page/2/ 301'
    );
    expect(validateState(moved).filter((d) => d.code.startsWith('REDIRECT') || d.code.startsWith('ROUTE'))).toEqual([]);
    // An author can keep one that deep working too.
    const own = run(moved, { type: 'redirect.add', from: '/journal/old/category/news/page/2/', to: '/journal/repair-notes/' });
    expect(liveRedirects(own).map((r) => r.from)).toContain('/journal/old/category/news/page/2/');
  });

  it('keeps only the archive addresses an export delivered for the collection (#3093)', () => {
    const archived = (t: ProjectState) => (t.site.redirects ?? []).filter((r) => r.archiveOf === 'posts').map((r) => r.from);
    const move = { type: 'collection.update', collectionId: 'posts', route: '/journal/' } as const;
    // Never exported: its index and archives at /blog/ were never on the website.
    const fresh = run(blog(), move);
    expect(archived(fresh)).toEqual([]);
    expect(fresh.site.redirects ?? []).toEqual([]);
    // Exported, then given a category with a post and a later page of its index: only what the export delivered is kept.
    const grown = run(
      exported(blog()),
      {
        type: 'collection.update',
        collectionId: 'posts',
        pageSize: 2,
        taxonomies: {
          categories: { label: 'Categories', terms: { news: { label: 'News' }, craft: { label: 'Craft' }, kilns: { label: 'Kilns' } } }
        }
      } as EditOperation,
      post('en_fire', 'Firing day', '2026-01-05', ['kilns'])
    );
    expect(archived(run(grown, move))).toEqual(['/blog/', '/blog/category/news/', '/blog/category/craft/']);
  });

  it('sends every old address straight to the newest one, past a page later put at an address it passed through', () => {
    let s = run(exported(blog()), { type: 'redirect.add', from: '/latest/', to: '/blog/category/news/' });
    s = run(s, { type: 'collection.update', collectionId: 'posts', route: '/journal/' });
    s = run(exported(s), { type: 'collection.update', collectionId: 'posts', route: '/notes/' });
    s = run(s, { type: 'page.create', pageId: 'pg_journal1', title: 'Journal', route: '/journal/' });
    const sent = Object.fromEntries(liveRedirects(s).map((r) => [r.from, [r.to, r.hops]]));
    expect(sent['/blog/']).toEqual(['/notes/', 0]);
    expect(sent['/blog/category/news/']).toEqual(['/notes/category/news/', 0]);
    expect(sent['/journal/category/news/']).toEqual(['/notes/category/news/', 0]);
    // The author's own redirect is left as they wrote it, and arrives through the category's old address.
    expect(s.site.redirects).toContainEqual({ from: '/latest/', custom: true, to: '/blog/category/news/' });
    expect(sent['/latest/']).toEqual(['/notes/category/news/', 1]);
    // The page holds its address; the index's old address there is left out.
    expect(sent['/journal/']).toBeUndefined();
    expect(s.pages.pg_journal1.route).toBe('/journal/');
  });

  it('keeps only the archive pages visitors had as the batch began, and leaves them with the collection', () => {
    const s = exported(
      run(
        exported(blog()),
        { type: 'collection.update', collectionId: 'posts', route: '/journal/' },
        { type: 'collection.update', collectionId: 'posts', route: '/notes/' }
      )
    );
    const archived = (t: ProjectState) => (t.site.redirects ?? []).filter((r) => r.archiveOf === 'posts').map((r) => [r.from, r.to]);
    expect(archived(s)).toEqual([
      ['/blog/', '/notes/'],
      ['/blog/category/news/', '/notes/category/news/'],
      ['/blog/category/craft/', '/notes/category/craft/']
    ]);
    // Moving back takes its old addresses back, and keeps the ones it leaves.
    expect(archived(run(s, { type: 'collection.update', collectionId: 'posts', route: '/blog/' }))).toEqual([
      ['/notes/', '/blog/'],
      ['/notes/category/news/', '/blog/category/news/'],
      ['/notes/category/craft/', '/blog/category/craft/']
    ]);
    // Removed, the collection takes them with it.
    const gone = run(s, { type: 'collection.remove', collectionId: 'posts' });
    expect(archived(gone)).toEqual([]);
    // Passing back through an old address in a batch keeps it, sent on to where the batch leaves the collection.
    expect(
      archived(
        run(
          s,
          { type: 'collection.update', collectionId: 'posts', route: '/blog/' },
          { type: 'collection.update', collectionId: 'posts', route: '/later/' }
        )
      ).sort()
    ).toEqual([
      ['/blog/', '/later/'],
      ['/blog/category/craft/', '/later/category/craft/'],
      ['/blog/category/news/', '/later/category/news/'],
      ['/notes/', '/later/'],
      ['/notes/category/craft/', '/later/category/craft/'],
      ['/notes/category/news/', '/later/category/news/']
    ]);
  });

  it('sends an old address of a page gone for a while on to that page again once it is back', () => {
    let s = exported(run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 2 }));
    s = run(s, { type: 'collection.update', collectionId: 'posts', route: '/journal/' });
    s = run(s, { type: 'collection.update', collectionId: 'posts', pageSize: 5 });
    s = run(s, { type: 'collection.update', collectionId: 'posts', route: '/notes/' });
    expect(s.site.redirects).toContainEqual({ from: '/blog/page/2/', to: '/notes/page/2/', archiveOf: 'posts' });
    // Gone for now: nothing is there to send visitors to, and Project health says so.
    expect(liveRedirects(s).map((r) => r.from)).not.toContain('/blog/page/2/');
    expect(
      validateState(s)
        .filter((d) => d.code === 'REDIRECT_PATH_MISSING')
        .map((d) => d.message)
    ).toEqual([expect.stringContaining('/blog/page/2/ sends visitors to /notes/page/2/')]);
    s = run(s, { type: 'collection.update', collectionId: 'posts', pageSize: 2 });
    expect(Object.fromEntries(liveRedirects(s).map((r) => [r.from, r.to]))['/blog/page/2/']).toBe('/notes/page/2/');
  });

  it('sends the old addresses on when the collection moves with its archive off, and keeps them when saved as they are', () => {
    let s = run(exported(blog()), { type: 'collection.update', collectionId: 'posts', route: '/journal/' });
    s = run(s, { type: 'collection.update', collectionId: 'posts', route: '/notes/', pages: { detail: true, archive: false } });
    s = run(s, { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: true } });
    expect(s.site.redirects).toContainEqual({ from: '/blog/', to: '/notes/', archiveOf: 'posts' });
    // Saved again with the same destination in Redirects, it is still the collection's: moving back takes it back.
    s = run(s, { type: 'redirect.update', from: '/blog/', to: '/notes/' });
    expect(s.site.redirects).toContainEqual({ from: '/blog/', to: '/notes/', archiveOf: 'posts' });
    const back = run(s, { type: 'collection.update', collectionId: 'posts', route: '/blog/' });
    expect(back.collections.posts.settings.route).toBe('/blog/');
    expect((back.site.redirects ?? []).map((r) => r.from)).not.toContain('/blog/');
    // Sent somewhere else, it is the author's.
    expect(run(s, { type: 'redirect.update', from: '/blog/', to: '/about/' }).site.redirects).toContainEqual({
      from: '/blog/',
      to: '/about/'
    });
  });

  it('leaves an old address as it is when its archive is off and sending it on would loop or leave it nowhere', () => {
    const off = { detail: true, archive: false };
    let s = run(
      exported(blog()),
      { type: 'collection.update', collectionId: 'posts', route: '/journal/' },
      { type: 'redirect.add', from: '/notes/', to: '/blog/' }
    );
    // /notes/ already sends visitors to /blog/: /blog/ sent on to /notes/ would go round.
    const looped = run(s, { type: 'collection.update', collectionId: 'posts', route: '/notes/', pages: off });
    expect(looped.site.redirects).toContainEqual({ from: '/blog/', to: '/journal/', archiveOf: 'posts' });
    // Back at /blog/ with the archive off, nothing answers there: the address is kept, and followed when it moves on.
    s = run(exported(blog()), { type: 'collection.update', collectionId: 'posts', route: '/journal/' });
    s = run(s, { type: 'collection.update', collectionId: 'posts', route: '/blog/', pages: off });
    expect(s.site.redirects).toContainEqual({ from: '/blog/', to: '/journal/', archiveOf: 'posts' });
    s = run(s, { type: 'collection.update', collectionId: 'posts', route: '/notes/' });
    expect(s.site.redirects).toContainEqual({ from: '/blog/', to: '/notes/', archiveOf: 'posts' });
  });

  it('gives a collection made again under a removed one’s ID in the same batch none of its old addresses', () => {
    const s = exported(run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 1 }));
    const t = run(
      s,
      { type: 'collection.remove', collectionId: 'posts' },
      { type: 'collection.create', collectionId: 'posts', route: '/blog/' } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', route: '/journal/' }
    );
    expect((t.site.redirects ?? []).filter((r) => r.archiveOf)).toEqual([]);
  });

  it('keeps the collection’s mark on its old addresses in the website a draft is left out of, and refuses one too deep', () => {
    const s = run(
      exported(blog()),
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft', title: 'Draft', body: ['Soon.'] } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', route: '/journal/' }
    );
    expect(publishedState(s).site.redirects).toContainEqual({ from: '/blog/', to: '/journal/', archiveOf: 'posts' });
    expect(() => run(s, { type: 'redirect.add', from: '/a/b/c/d/e/f/g/h/', to: '/journal/' })).toThrow(/at most 7 levels/);
    expect(run(s, { type: 'redirect.add', from: '/a/b/c/d/e/f/g/', to: '/journal/' }).site.redirects).toContainEqual({
      from: '/a/b/c/d/e/f/g/',
      custom: true,
      to: '/journal/'
    });
    expect(redirectSourceProblem(`/${Array.from({ length: 7 }, () => 'é'.repeat(50)).join('/')}/`)).toMatch(/too long/);
    expect(redirectSourceProblem(`/${Array.from({ length: 7 }, () => 'a'.repeat(60)).join('/')}/`)).toBeNull();
  });

  it('keeps no old address for a page the moved archive no longer has, and none while the archive is turned off', () => {
    const s = exported(run(blog(), { type: 'collection.update', collectionId: 'posts', pageSize: 2 }));
    // Page 2 exists before the move; turning category archives off in the same change leaves no equivalents for them.
    const moved = run(s, { type: 'collection.update', collectionId: 'posts', route: '/journal/', termArchives: false });
    expect((moved.site.redirects ?? []).filter((r) => r.archiveOf).map((r) => r.from)).toEqual(['/blog/', '/blog/page/2/']);
    const off = run(s, { type: 'collection.update', collectionId: 'posts', route: '/journal/', pages: { detail: true, archive: false } });
    expect((off.site.redirects ?? []).filter((r) => r.archiveOf)).toEqual([]);
  });
});
