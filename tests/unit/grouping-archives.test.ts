/**
 * A collection's own groupings on the website (#1874): each term with a published entry has an archive of its own, as
 * each category and tag does, in a folder named after its grouping (`/routes/massif/valais/`, paginated); a record's
 * page links its terms there (`terms.<grouping>.links`); and the SEO view lists and describes each one.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { liveRedirects } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import {
  archivePages,
  archivePathTail,
  archiveWords,
  defaultArchiveDescription,
  termArchiveKey,
  termArchiveRoutes
} from '@shared/archives';
import { archiveFolders, archiveRouteOwner } from '@shared/collections';
import { entryFieldSchema, entryFieldValue, isLinkedForm, linkedTermsGrouping } from '@shared/entry-fields';
import { seoDocuments } from '../../src/renderer/src/lib/seo-view';
import { taxonomyIdFor } from '@shared/content';
import { collectionGrantRefusal } from '@shared/collection-grant';
import { withPublished } from '@shared/published';
import { deliveredEntries } from '@shared/collections';
import { deliveredArchives } from '@shared/archives';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
/** The project once the website has been exported as it is now: only addresses it delivered are kept when they move (#3093). */
function exported(s: ProjectState): ProjectState {
  const live = publishedState(s);
  return { ...s, published: withPublished(s.published, live, deliveredEntries(live), deliveredArchives(live)) ?? s.published };
}
const route = (f: string) => `src/routes/${f.replace(/^\/|\/$/g, '')}/+page.svelte`;
const record = (entryId: string, title: string, terms: Record<string, string[]>, extra: Record<string, unknown> = {}): EditOperation =>
  ({ type: 'entry.create', collectionId: 'routes', entryId, title, draft: false, terms, ...extra }) as EditOperation;

/**
 * A guide's climbing routes, filed by massif and by region: the term "valais" is in both, and in the categories, and
 * one massif is only on a draft.
 */
function guide(): ProjectState {
  const start = createStarterState('business', 'Alpine Guides', false);
  start.site.language = 'en-GB';
  return run(
    start,
    { type: 'site.update', baseUrl: 'https://example.com' } as EditOperation,
    {
      type: 'collection.create',
      collectionId: 'routes',
      name: 'Routes',
      kind: 'structured',
      hasBody: false,
      pages: { detail: true, archive: true },
      route: '/routes/',
      taxonomies: {
        massif: {
          label: 'Massif',
          terms: { valais: { label: 'Valais Alps' }, 'mont-blanc': { label: 'Mont Blanc' }, secret: { label: 'Secret' } }
        },
        region: { label: 'Area', terms: { valais: { label: 'Valais' } } },
        categories: { label: 'Categories', terms: { valais: { label: 'Valais classics' } } }
      }
    } as EditOperation,
    // Its massifs in the other order from the one they are offered in.
    record('en_matterhorn', 'Matterhorn', { massif: ['mont-blanc', 'valais'], region: ['valais'] }),
    record('en_weisshorn', 'Weisshorn', { massif: ['valais'], categories: ['valais'] }),
    record('en_dent', 'Dent Blanche', { massif: ['valais'] }),
    record('en_plans', 'Plans', { massif: ['secret'] }, { draft: true })
  );
}
const files = (s: ProjectState) => generateProject(publishedState(s));

describe("a collection's own groupings", () => {
  it('reads a grouping once per entry and lists repeated assignments once, in archive order', () => {
    const s = guide();
    const entries = s.collections.routes.entries;
    const expected = archivePages(s);
    let reads = 0;
    Object.defineProperty(entries.en_matterhorn.terms, 'massif', {
      enumerable: true,
      get() {
        reads++;
        return ['valais', 'missing', 'mont-blanc', 'valais', 'mont-blanc'];
      }
    });
    expect(archivePages(s)).toEqual(expected);
    expect(reads).toBe(1);
  });

  it('ignores inherited, non-array and non-string assignments in a hand-edited project', () => {
    const s = guide();
    const entries = s.collections.routes.entries;
    entries.en_matterhorn.terms = Object.create({ massif: ['mont-blanc'] });
    Object.assign(entries.en_dent.terms, { massif: 'valais' });
    Object.assign(entries.en_weisshorn.terms, { massif: [['valais'], null, {}, 42] });
    expect(archivePages(s).filter((page) => page.term?.taxonomy === 'massif')).toEqual([]);
  });

  it('give each term with a published entry a paginated archive in a folder named after its grouping, apart from the same ID elsewhere', () => {
    const s = run(guide(), { type: 'collection.update', collectionId: 'routes', pageSize: 2 } as EditOperation);
    const pages = archivePages(publishedState(s)).filter((p) => p.term);
    // Categories first, then tags (it has none), then its own groupings in its order.
    expect(pages.map((p) => [p.route, p.term, p.page, p.pages])).toEqual([
      ['/routes/category/valais/', { taxonomy: 'categories', id: 'valais' }, 1, 1],
      ['/routes/massif/valais/', { taxonomy: 'massif', id: 'valais' }, 1, 2],
      ['/routes/massif/valais/page/2/', { taxonomy: 'massif', id: 'valais' }, 2, 2],
      ['/routes/massif/mont-blanc/', { taxonomy: 'massif', id: 'mont-blanc' }, 1, 1],
      ['/routes/region/valais/', { taxonomy: 'region', id: 'valais' }, 1, 1]
    ]);
    // Newest first, two to a page, each of the term's records once.
    expect([...pages[1].entryIds, ...pages[2].entryIds].sort()).toEqual(['en_dent', 'en_matterhorn', 'en_weisshorn']);
    expect(pages[1].entryIds).toHaveLength(2);
    expect(pages[3].entryIds).toEqual(['en_matterhorn']);
    expect(pages[1].next).toBe('/routes/massif/valais/page/2/');
    expect(pages[2].prev).toBe('/routes/massif/valais/');
    const out = files(s);
    // A term only a draft is filed under has no archive yet.
    expect(out.has(route('/routes/massif/secret/'))).toBe(false);
    const massif = out.get(route('/routes/massif/valais/'))!;
    expect(massif).toContain('{"Valais Alps"}</h1>');
    // Its eyebrow names its grouping, and leads back to the index.
    expect(massif).toMatch(
      /<p class="so-archive__eyebrow"><a href=\{resolve\("\/routes\/"\)\}>[^<]*<\/a><span aria-hidden="true">\/<\/span>\{"Massif"\}<\/p>/
    );
    expect(massif).toContain(`<link rel="next" href={resolve("/routes/massif/valais/page/2/")} />`);
    expect(massif).toContain('<link rel="canonical" href={"https://example.com/routes/massif/valais/"} />');
    expect(massif).toContain('<meta name="description" content={"Routes in Valais Alps (Massif), from Alpine Guides."} />');
    expect(out.get(route('/routes/region/valais/'))).toContain('{"Valais"}</h1>');
    expect(out.get(route('/routes/category/valais/'))).toContain('{"Valais classics"}</h1>');
    expect(archiveWords(s, pages[2]).name).toBe('Valais Alps – Page 2 of 2');
    const sitemap = out.get('static/sitemap.xml')!;
    for (const r of ['/routes/massif/valais/', '/routes/massif/valais/page/2/', '/routes/massif/mont-blanc/', '/routes/region/valais/'])
      expect(sitemap.split(`<loc>https://example.com${r}</loc>`)).toHaveLength(2);
    // Turned off, there are none.
    const off = run(s, { type: 'collection.update', collectionId: 'routes', termArchives: false } as EditOperation);
    expect(archivePages(publishedState(off)).filter((p) => p.term)).toEqual([]);
  });

  it('say of themselves, by default, in the site language, which term of which grouping they list', () => {
    const s = guide();
    expect(defaultArchiveDescription(s, 'routes', { taxonomy: 'region', id: 'valais' })).toBe(
      'Routes in Valais (Area), from Alpine Guides.'
    );
    const fr = structuredClone(s);
    fr.site.language = 'fr';
    expect(defaultArchiveDescription(fr, 'routes', { taxonomy: 'massif', id: 'valais' })).toBe(
      'Routes dans « Valais Alps » (Massif), de Alpine Guides.'
    );
    // A category still says it is one.
    expect(defaultArchiveDescription(fr, 'routes', { taxonomy: 'categories', id: 'valais' })).toContain('catégorie');
  });

  it('keep their folders for the collection, leave other addresses under it free, and keep working when it moves', () => {
    const s = exported(run(guide(), { type: 'collection.update', collectionId: 'routes', pageSize: 2 } as EditOperation));
    expect(archiveFolders(s.collections.routes.settings)).toEqual(['page', 'category', 'tag', 'author', 'massif', 'region']);
    expect(() =>
      run(s, { type: 'page.create', pageId: 'pg_m', title: 'Massif', route: '/routes/massif/valais/' } as EditOperation)
    ).toThrow(/archive pages/);
    expect(archiveRouteOwner(s, '/routes/region/anything/')).toMatchObject({ collectionId: 'routes' });
    // The folder's own address stays free, and so does a folder no grouping has.
    expect(() =>
      run(s, { type: 'page.create', pageId: 'pg_ms', title: 'Massifs', route: '/routes/massif/' } as EditOperation)
    ).not.toThrow();
    expect(() =>
      run(s, { type: 'page.create', pageId: 'pg_o', title: 'Other', route: '/routes/other/thing/' } as EditOperation)
    ).not.toThrow();
    expect(archivePathTail('/routes/', '/routes/massif/valais/page/2/', archiveFolders(s.collections.routes.settings))).toBe(
      'massif/valais/page/2/'
    );
    expect(archivePathTail('/routes/', '/routes/other/thing/', archiveFolders(s.collections.routes.settings))).toBeNull();
    const moved = run(s, { type: 'collection.update', collectionId: 'routes', route: '/climbs/' } as EditOperation);
    const sent = Object.fromEntries(liveRedirects(publishedState(moved)).map((r) => [r.from, r.to]));
    expect(sent).toMatchObject({
      '/routes/massif/valais/': '/climbs/massif/valais/',
      '/routes/massif/valais/page/2/': '/climbs/massif/valais/page/2/',
      '/routes/region/valais/': '/climbs/region/valais/'
    });
    // Moved again, the old addresses go straight to the newest.
    const again = run(exported(moved), { type: 'collection.update', collectionId: 'routes', route: '/ascents/' } as EditOperation);
    expect(Object.fromEntries(liveRedirects(publishedState(again)).map((r) => [r.from, r.to]))).toMatchObject({
      '/routes/massif/valais/page/2/': '/ascents/massif/valais/page/2/',
      '/climbs/region/valais/': '/ascents/region/valais/'
    });
    expect(validateState(again).filter((d) => d.code.startsWith('REDIRECT') || d.code.startsWith('ROUTE'))).toEqual([]);
  });

  it('keep the old addresses of a grouping a move removes, and take them back when the grouping returns', () => {
    const s = exported(guide());
    const taxonomies = structuredClone(s.collections.routes.settings.taxonomies);
    const { massif: _massif, ...withoutMassif } = structuredClone(taxonomies);
    const sent = (x: ProjectState) => Object.fromEntries(liveRedirects(publishedState(x)).map((r) => [r.from, r.to]));
    const moved = run(s, { type: 'collection.update', collectionId: 'routes', route: '/climbs/' } as EditOperation);
    expect(sent(moved)).toMatchObject({ '/routes/massif/valais/': '/climbs/massif/valais/' });
    // Moved again while the massifs go: the oldest address still leads on from where they were, not to a dead end at /climbs/.
    const again = run(moved, {
      type: 'collection.update',
      collectionId: 'routes',
      route: '/ascents/',
      taxonomies: withoutMassif
    } as EditOperation);
    expect(again.site.redirects).toContainEqual({ from: '/routes/massif/valais/', to: '/ascents/massif/valais/', archiveOf: 'routes' });
    // So once they are back there, with a record filed under the massif again, it works again.
    const refiled = run(
      again,
      { type: 'collection.update', collectionId: 'routes', taxonomies } as EditOperation,
      { type: 'entry.update', collectionId: 'routes', entryId: 'en_dent', terms: { massif: ['valais'] } } as EditOperation
    );
    expect(sent(refiled)['/routes/massif/valais/']).toBe('/ascents/massif/valais/');
    // Never onto a page that has the new address, which no folder keeps for them there now.
    const taken = run(moved, { type: 'page.create', pageId: 'pg_v', title: 'Valais', route: '/ascents/massif/valais/' } as EditOperation);
    const blocked = run(taken, {
      type: 'collection.update',
      collectionId: 'routes',
      route: '/ascents/',
      taxonomies: withoutMassif
    } as EditOperation);
    expect(blocked.site.redirects).toContainEqual({ from: '/routes/massif/valais/', to: '/climbs/massif/valais/', archiveOf: 'routes' });
    // Back at its first address without them, then given them again: their archives take their addresses back.
    const back = run(
      moved,
      { type: 'collection.update', collectionId: 'routes', taxonomies: withoutMassif } as EditOperation,
      { type: 'collection.update', collectionId: 'routes', route: '/routes/' } as EditOperation
    );
    const restored = run(
      back,
      { type: 'collection.update', collectionId: 'routes', taxonomies } as EditOperation,
      { type: 'entry.update', collectionId: 'routes', entryId: 'en_dent', terms: { massif: ['valais'] } } as EditOperation
    );
    expect(archivePages(publishedState(restored)).map((p) => p.route)).toContain('/routes/massif/valais/');
    expect(sent(restored)['/routes/massif/valais/']).toBeUndefined();
    expect(
      validateState(restored).filter(
        (d) => d.code.startsWith('REDIRECT') || d.code.startsWith('ROUTE') || d.code === 'ARCHIVE_ADDRESS_TAKEN'
      )
    ).toEqual([]);
  });

  it('leave an imported alias in a new grouping’s folder alone, refusing the grouping until it is moved', () => {
    const s = structuredClone(guide());
    // An old address the collection keeps, leading to another of its archives (as a WordPress import leaves one).
    s.site.redirects = [...(s.site.redirects ?? []), { from: '/routes/range/alps/', to: '/routes/category/valais/', archiveOf: 'routes' }];
    const taxonomies = { ...structuredClone(s.collections.routes.settings.taxonomies), range: { label: 'Range' } };
    expect(() => run(s, { type: 'collection.update', collectionId: 'routes', taxonomies } as EditOperation)).toThrow(
      /\/routes\/range\/alps\/ is the address of a redirect/
    );
  });

  it('count a hand-edited grouping with a reserved ID as damaged', () => {
    const s = structuredClone(guide());
    for (const id of ['page', 'category', 'tag', 'author']) {
      const bad = structuredClone(s);
      (bad.collections.routes.settings.taxonomies as Record<string, unknown>)[id] = { label: 'X', terms: {} };
      expect(
        validateState(bad)
          .filter((d) => d.code === 'COLLECTION_INVALID')
          .map((d) => d.message)
      ).toContain('The Routes collection: its groupings are damaged.');
    }
  });

  it('refuse a grouping ID whose folder the archive pages already use, or a new grouping over addresses something else has', () => {
    const s = guide();
    const taxonomies = (extra: Record<string, unknown>) => ({ ...structuredClone(s.collections.routes.settings.taxonomies), ...extra });
    for (const id of ['page', 'category', 'tag', 'author'])
      expect(() =>
        run(s, { type: 'collection.update', collectionId: 'routes', taxonomies: taxonomies({ [id]: { label: 'X' } }) } as EditOperation)
      ).toThrow(new RegExp(`"${id}" can't be a grouping ID`));
    // The editor names a grouping called so with an ID of its own.
    expect(taxonomyIdFor('Page', [])).toBe('page-2');
    expect(taxonomyIdFor('Category', ['category-2'])).toBe('category-3');
    expect(taxonomyIdFor('Tag', [])).toBe('tag-2');
    expect(taxonomyIdFor('Author', [])).toBe('author-2');
    expect(taxonomyIdFor('Massif', [])).toBe('massif');
    const withPage = run(s, { type: 'page.create', pageId: 'pg_alps', title: 'Alps', route: '/routes/range/alps/' } as EditOperation);
    expect(() =>
      run(withPage, {
        type: 'collection.update',
        collectionId: 'routes',
        taxonomies: taxonomies({ range: { label: 'Range' } })
      } as EditOperation)
    ).toThrow(
      /\/routes\/range\/alps\/ is the address of the page “Alps”, and the addresses under .*\/routes\/range\/ are kept for the collection's archive pages\. Choose another ID for the grouping/
    );
    // A grouping whose folder holds nothing is added, and one it already had is kept, whatever is beside it.
    expect(() =>
      run(withPage, {
        type: 'collection.update',
        collectionId: 'routes',
        taxonomies: taxonomies({ grade: { label: 'Grade' } })
      } as EditOperation)
    ).not.toThrow();
    // Another collection may not take an address inside its folders.
    expect(() => run(s, { type: 'collection.create', collectionId: 'huts', route: '/routes/massif/huts/' } as EditOperation)).toThrow(
      /kept for the Routes collection's archive pages/
    );
  });
});

describe("a record's terms in one of its groupings", () => {
  it('are read as links to their archives, in the order they were given', () => {
    const s = guide();
    const collection = s.collections.routes;
    const read = (id: string, field: string) =>
      entryFieldValue({ state: s, collection, entry: collection.entries[id], neighbours: {} }, field);
    const link = (taxonomy: string, id: string) => ({ type: 'collection', target: 'routes', term: { taxonomy, id } });
    expect(read('en_matterhorn', 'terms.massif.links')).toEqual([
      {
        type: 'p',
        spans: [
          { text: 'Mont Blanc', link: link('massif', 'mont-blanc') },
          { text: ', ' },
          { text: 'Valais Alps', link: link('massif', 'valais') }
        ]
      }
    ]);
    expect(read('en_matterhorn', 'terms.region.links')).toEqual([
      { type: 'p', spans: [{ text: 'Valais', link: link('region', 'valais') }] }
    ]);
    expect(read('en_weisshorn', 'terms.region.links')).toEqual([]);
    // The names alone still read as before; a grouping it does not have reads nothing.
    expect(read('en_matterhorn', 'terms.massif')).toBe('Mont Blanc, Valais Alps');
    expect(read('en_matterhorn', 'terms.grade.links')).toBeUndefined();
    expect(entryFieldSchema(collection, 'terms.massif.links')).toMatchObject({ type: 'richtext', label: 'Massif (links)' });
    expect(isLinkedForm('terms.massif.links')).toBe(true);
    expect(isLinkedForm('terms.massif')).toBe(false);
    // A grouping called "links" has names and links of its own.
    expect(linkedTermsGrouping('terms.links')).toBeUndefined();
    expect(linkedTermsGrouping('terms.links.links')).toBe('links');
  });

  it("show on a record's page among its facts, each linking to its archive while it has one", () => {
    const s = guide();
    const out = files(s);
    const page = out.get(route('/routes/matterhorn/'))!;
    expect(page).toContain(
      '{"text":"Mont Blanc","link":{"href":"/routes/massif/mont-blanc/"}},{"text":", "},{"text":"Valais Alps","link":{"href":"/routes/massif/valais/"}}'
    );
    expect(page).toContain('{"text":"Valais","link":{"href":"/routes/region/valais/"}}');
    expect(validateState(s).filter((d) => d.owner?.kind === 'template' && d.severity !== 'info')).toEqual([]);
    expect(termArchiveRoutes(archivePages(publishedState(s)))[termArchiveKey('routes', { taxonomy: 'massif', id: 'valais' })]).toBe(
      '/routes/massif/valais/'
    );
    // With archives off, a term shows its name alone.
    const off = run(s, { type: 'collection.update', collectionId: 'routes', termArchives: false } as EditOperation);
    expect(files(off).get(route('/routes/matterhorn/'))).toContain('{"text":"Mont Blanc"},{"text":", "},{"text":"Valais Alps"}');
  });

  it("can't lose their grouping while an edited layout links them", () => {
    const s = guide();
    // An edited layout that reads the region only through its links: the row shows whatever it holds.
    const nodes = s.collections.routes.settings.template!.nodes as Record<string, { name?: string; text?: unknown; when?: unknown }>;
    for (const n of Object.values(nodes)) {
      if (JSON.stringify(n.when) === '{"$entry":"terms.region"}') delete n.when;
      if (JSON.stringify(n.text) === '{"$entry":"terms.region.links"}') n.name = 'Where';
    }
    expect(JSON.stringify(s.collections.routes.settings.template)).not.toContain('"terms.region"');
    const { region: _region, ...rest } = structuredClone(s.collections.routes.settings.taxonomies);
    expect(() => run(s, { type: 'collection.update', collectionId: 'routes', taxonomies: rest } as EditOperation)).toThrow(
      /shows Area\. Unbind it in the layout before removing it/
    );
    // One it does not read can go.
    const { massif: _massif, ...others } = structuredClone(s.collections.routes.settings.taxonomies);
    for (const n of Object.values(nodes))
      if (JSON.stringify(n.when) === '{"$entry":"terms.massif"}' || (JSON.stringify(n.text) ?? '').includes('terms.massif'))
        n.text = 'Massif';
    for (const n of Object.values(nodes)) if (JSON.stringify(n.when) === '{"$entry":"terms.massif"}') delete n.when;
    expect(JSON.stringify(s.collections.routes.settings.template)).not.toContain('terms.massif');
    expect(() => run(s, { type: 'collection.update', collectionId: 'routes', taxonomies: others } as EditOperation)).not.toThrow();
  });
});

describe('the SEO view, for a term of one of its groupings', () => {
  it('lists its archive, named by its grouping, and changes the description of that term alone', () => {
    let s = guide();
    const group = seoDocuments(s).find((g) => g.id === 'collection-routes')!;
    const archives = group.documents.filter((d) => d.subject.kind === 'archive' && d.subject.term);
    expect(archives.map((d) => [d.address, d.archiveKind, d.title])).toEqual([
      ['/routes/category/valais/', 'Category', 'Valais classics'],
      ['/routes/massif/valais/', 'Massif', 'Valais Alps'],
      ['/routes/massif/mont-blanc/', 'Massif', 'Mont Blanc'],
      ['/routes/region/valais/', 'Area', 'Valais']
    ]);
    s = run(s, {
      type: 'collection.update',
      collectionId: 'routes',
      termSearch: { taxonomyId: 'massif', termId: 'valais', description: ' Routes on the Valais peaks. ' }
    } as EditOperation);
    const terms = s.collections.routes.settings.taxonomies;
    expect(terms.massif.terms.valais.description).toBe('Routes on the Valais peaks.');
    // The same ID in the categories and the other grouping keeps its own.
    expect(terms.categories.terms.valais.description).toBeUndefined();
    expect(terms.region.terms.valais.description).toBeUndefined();
    expect(files(s).get(route('/routes/massif/valais/'))).toContain('<meta name="description" content={"Routes on the Valais peaks."} />');
    s = run(s, {
      type: 'collection.update',
      collectionId: 'routes',
      termSearch: { taxonomyId: 'massif', termId: 'valais', description: '' }
    } as EditOperation);
    expect(s.collections.routes.settings.taxonomies.massif.terms.valais.description).toBeUndefined();
    // A term of the collection's own grouping can be kept out of search engines, as a category or tag can: its page stays,
    // asks not to be listed and leaves the sitemap, and the same ID in another grouping is untouched.
    const hidden = run(s, {
      type: 'collection.update',
      collectionId: 'routes',
      termSearch: { taxonomyId: 'massif', termId: 'valais', noindex: true }
    } as EditOperation);
    expect(hidden.collections.routes.settings.taxonomies.massif.terms.valais.noindex).toBe(true);
    expect(hidden.collections.routes.settings.taxonomies.region.terms.valais.noindex).toBeUndefined();
    expect(files(hidden).get(route('/routes/massif/valais/'))).toContain('<meta name="robots" content="noindex" />');
    expect(files(hidden).get(route('/routes/region/valais/'))).not.toContain('name="robots"');
    const sitemap = (state: typeof hidden) =>
      files(run(state, { type: 'site.update', baseUrl: 'https://alpine.example.com' } as EditOperation)).get('static/sitemap.xml');
    expect(sitemap(s)).toContain('/routes/massif/valais/');
    expect(sitemap(hidden)).not.toContain('/routes/massif/valais/');
    expect(sitemap(hidden)).toContain('/routes/region/valais/');
    // Saved again with the groupings, naming only the terms, it stays hidden.
    const relabelled = run(hidden, {
      type: 'collection.update',
      collectionId: 'routes',
      taxonomies: Object.fromEntries(
        Object.entries(hidden.collections.routes.settings.taxonomies).map(([id, t]) => [
          id,
          { label: t.label, terms: Object.fromEntries(Object.entries(t.terms).map(([termId, x]) => [termId, { label: x.label }])) }
        ])
      )
    } as EditOperation);
    expect(relabelled.collections.routes.settings.taxonomies.massif.terms.valais.noindex).toBe(true);
    // Said outright with the groupings, it is taken either way.
    const said = (state: typeof hidden, noindex: boolean) => {
      const t = state.collections.routes.settings.taxonomies;
      return run(state, {
        type: 'collection.update',
        collectionId: 'routes',
        taxonomies: { ...t, massif: { ...t.massif, terms: { ...t.massif.terms, valais: { ...t.massif.terms.valais, noindex } } } }
      } as EditOperation).collections.routes.settings.taxonomies.massif.terms.valais.noindex;
    };
    expect(said(hidden, false)).toBeUndefined();
    expect(
      run(hidden, {
        type: 'collection.update',
        collectionId: 'routes',
        termSearch: { taxonomyId: 'massif', termId: 'valais', noindex: false }
      } as EditOperation).collections.routes.settings.taxonomies.massif.terms.valais.noindex
    ).toBeUndefined();
    expect(said(s, true)).toBe(true);
    // A grouping or term it does not have is refused by name.
    expect(() =>
      run(s, {
        type: 'collection.update',
        collectionId: 'routes',
        termSearch: { taxonomyId: 'grade', termId: 'valais', description: 'x' }
      } as EditOperation)
    ).toThrow(/no grouping "grade"/);
    expect(() =>
      run(s, {
        type: 'collection.update',
        collectionId: 'routes',
        termSearch: { taxonomyId: 'massif', termId: 'eiger', description: 'x' }
      } as EditOperation)
    ).toThrow(/no Massif term "eiger"/);
  });

  it('lets the archive tool change only the term of the grouping it was asked about', () => {
    const s = guide();
    const grant = { kind: 'archive' as const, collectionId: 'routes', term: { taxonomy: 'massif', id: 'valais' } };
    const op = (taxonomyId: string): EditOperation =>
      ({
        type: 'collection.update',
        collectionId: 'routes',
        termSearch: { taxonomyId, termId: 'valais', description: 'x' }
      }) as EditOperation;
    expect(collectionGrantRefusal([op('massif')], grant, s.collections)).toBeNull();
    expect(collectionGrantRefusal([op('region')], grant, s.collections)).toMatch(/only the one index or archive/);
    expect(collectionGrantRefusal([op('categories')], grant, s.collections)).toMatch(/only the one index or archive/);
    const other: EditOperation = {
      type: 'collection.update',
      collectionId: 'routes',
      termSearch: { taxonomyId: 'massif', termId: 'mont-blanc', description: 'x' }
    } as EditOperation;
    expect(collectionGrantRefusal([other], grant, s.collections)).toMatch(/only the one index or archive/);
  });
});
