/**
 * The Export dialog's words on what the website publishes and leaves out (#568): pages as before, and collection
 * entries (blog posts) counted by their collection, so a published post is seen to go out and a draft post to stay.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Diagnostic, ExportBrowserCheck } from '@shared/api';
import type { PageDoc, ProjectState, SiteDoc } from '@shared/types';
import type { ShopifyConnection } from '@shared/shopify/connection';
import type { SeoFinding } from '@shared/seo';
import type { EditOperation } from '@shared/ops';
import { siteEntries, type SiteEntry } from '@shared/collections';
import { createStarterState } from '@catalogue/starters';
import { explainBuildFailure } from '../../src/main/export';
import { applyOperations } from '@pipeline/apply';
import { publicationPlan } from '@generator/checks';
import { publishedState } from '@engine/published-state';
import {
  browserCheckByHand,
  browserCheckHeadline,
  dialogFixes,
  dialogFixLines,
  draftEntriesSentence,
  editableExtrasText,
  emptyCollectionIndexes,
  emptyIndexesText,
  entryCounts,
  exportedCounts,
  failedExportLayout,
  failedExportPage,
  healthNotes,
  healthNotesText,
  nothingToFix,
  pagesSummaryText,
  publishChecksText,
  publishedEntriesSentence,
  publishedOnlyDraftsText,
  sampleContactsLead,
  sampleContactsLine,
  sampleItemsText,
  siteOwnRoutes,
  storePagesOf,
  builtStore,
  uncheckedAddresses
} from '@shared/export-summary';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const entry = (collectionId: string, id: string, draft: boolean): EditOperation => ({
  type: 'entry.create',
  collectionId,
  entryId: id,
  title: `Entry ${id}`,
  publishedAt: '2026-01-12',
  draft
});
const site = (...ops: EditOperation[]) => run(createStarterState('business', 'Riverside Studio', false), ...ops);
/** Posts: two published and one draft. */
const blog = () =>
  site(
    { type: 'collection.create', collectionId: 'posts' },
    entry('posts', 'en_aaaa1', false),
    entry('posts', 'en_aaaa2', false),
    entry('posts', 'en_aaaa3', true)
  );
const entriesOf = (s: ProjectState, drafts: boolean): SiteEntry[] => siteEntries(s).filter((e) => (e.entry.draft !== false) === drafts);
const page = (title: string, route = `/${title.toLowerCase()}/`) => ({ id: `pg_${title}${route}`, title, route }) as PageDoc;
const pages = (...titles: string[]) => titles.map((t) => page(t));
const NOTE = 'Drafts stay in your project and go in the editable project. Hiding a page from search engines doesn’t leave it out.';

const email = { kind: 'email' as const, value: 'hello@example.com' };
const phone = { kind: 'phone' as const, value: '+1 555 0134' };
const address = { kind: 'address' as const, value: '12 Harbor Lane, Millbrook' };

describe('entries in the export summary', () => {
  it('says nothing about entries when the site has none', () => {
    const plan = publicationPlan(createStarterState('business', 'Riverside Studio', false));
    expect(publishedEntriesSentence(plan.publishedEntries)).toBe('');
    expect(draftEntriesSentence(plan.draftEntries, false)).toBe('');
    expect(draftEntriesSentence(plan.draftEntries, true)).toBe('');
    // A collection with no entries is no entries.
    expect(publishedEntriesSentence(publicationPlan(site({ type: 'collection.create', collectionId: 'posts' })).publishedEntries)).toBe('');
  });

  it('counts the published posts by their collection, and the drafts it leaves out', () => {
    const plan = publicationPlan(blog());
    expect(publishedEntriesSentence(plan.publishedEntries)).toBe('It also publishes 2 entries from Posts.');
    expect(draftEntriesSentence(plan.draftEntries, false)).toBe('1 draft entry from Posts is left out.');
    expect(draftEntriesSentence(plan.draftEntries, true)).toBe('1 draft entry from Posts is also left out.');
  });

  it('uses the singular for one entry, and “are” for several drafts', () => {
    const s = site(
      { type: 'collection.create', collectionId: 'posts' },
      entry('posts', 'en_aaaa1', false),
      entry('posts', 'en_aaaa2', true),
      entry('posts', 'en_aaaa3', true)
    );
    const plan = publicationPlan(s);
    expect(publishedEntriesSentence(plan.publishedEntries)).toBe('It also publishes 1 entry from Posts.');
    expect(draftEntriesSentence(plan.draftEntries, false)).toBe('2 draft entries from Posts are left out.');
  });

  it('names each collection, and the address of two that share a name', () => {
    const s = site(
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.create', collectionId: 'studies', name: 'Case studies', route: '/work/' },
      entry('posts', 'en_aaaa1', false),
      entry('studies', 'en_bbbb1', false),
      entry('studies', 'en_bbbb2', false)
    );
    expect(entryCounts(entriesOf(s, false), 'entry')).toBe('1 entry from Posts and 2 entries from Case studies');
    const alike = run(s, { type: 'collection.update', collectionId: 'studies', name: 'posts' });
    expect(entryCounts(entriesOf(alike, false), 'entry')).toBe('1 entry from Posts (/blog/) and 2 entries from posts (/work/)');
  });

  it('names up to three collections, and totals the entries of more of them', () => {
    const ids = ['one', 'two', 'three', 'four'];
    const collections = (n: number): EditOperation[] =>
      ids
        .slice(0, n)
        .flatMap((id): EditOperation[] => [
          { type: 'collection.create', collectionId: id, name: id, route: `/${id}/` },
          entry(id, `en_${id}1`, false),
          entry(id, `en_${id}2`, false)
        ]);
    // Two entries in each collection: the total of collections is not the total of entries (an uneven one follows).
    expect(entryCounts(entriesOf(site(...collections(3)), false), 'entry')).toBe(
      '2 entries from one, 2 entries from three and 2 entries from two'
    );
    expect(publishedEntriesSentence(entriesOf(site(...collections(4)), false))).toBe('It also publishes 8 entries from 4 collections.');
    expect(publishedEntriesSentence(entriesOf(site(...collections(4), entry('one', 'en_one3', false)), false))).toBe(
      'It also publishes 9 entries from 4 collections.'
    );
    const drafts = run(
      site(...collections(4)),
      ...ids.flatMap((id): EditOperation[] =>
        [1, 2].map((n): EditOperation => ({ type: 'entry.update', collectionId: id, entryId: `en_${id}${n}`, draft: true }))
      )
    );
    expect(draftEntriesSentence(entriesOf(drafts, true), false)).toBe('8 draft entries from 4 collections are left out.');
  });

  it('totals a few collections whose names run long, and still names one whatever its length', () => {
    const long = (c: string) => `${c} ${'x'.repeat(66)}`;
    const s = site(
      { type: 'collection.create', collectionId: 'one', name: long('One'), route: '/one/' },
      { type: 'collection.create', collectionId: 'two', name: long('Two'), route: '/two/' },
      entry('one', 'en_dddd1', false),
      entry('two', 'en_dddd2', false),
      entry('two', 'en_dddd3', false)
    );
    expect(entryCounts(entriesOf(s, false), 'entry')).toBe('3 entries from 2 collections');
    // One collection is named, never totalled as "1 collections", even with a stored name past the limit.
    const stored = structuredClone(blog());
    stored.collections.posts.settings.name = 'y'.repeat(150);
    expect(entryCounts(entriesOf(stored, false), 'entry')).toBe(`2 entries from ${'y'.repeat(150)}`);
  });
});

describe('the words of the summary', () => {
  const none = { publishedEntries: [] as SiteEntry[], draftEntries: [] as SiteEntry[] };

  it('keeps a site without entries reading as its pages alone', () => {
    expect(pagesSummaryText({ published: pages('Home', 'Projects', 'Services', 'About', 'Contact'), drafts: [], ...none })).toEqual({
      long: false,
      published: { lead: 'The website publishes 5 pages:', rest: ' Home, Projects, Services, About and Contact.' },
      drafts: null
    });
    expect(pagesSummaryText({ published: pages('Home'), drafts: pages('Winter'), ...none })).toEqual({
      long: false,
      published: { lead: 'The website publishes 1 page:', rest: ' Home.' },
      drafts: { lead: '1 draft is left out:', rest: ` Winter. ${NOTE}` }
    });
    expect(pagesSummaryText({ published: pages('Home', 'About'), drafts: pages('Winter', 'Spring'), ...none }).drafts).toEqual({
      lead: '2 drafts are left out:',
      rest: ` Winter and Spring. ${NOTE}`
    });
    // Pages that share a title are told apart by their address, as before.
    expect(
      pagesSummaryText({ published: [page('Shop', '/shop/'), page('Home')], drafts: [page('Shop', '/shop-two/')], ...none }).published.rest
    ).toBe(' Shop (/shop/) and Home.');
  });

  it('counts a few pages whose names run long once alike titles are told apart by address (#1288)', () => {
    // Short titles, but the summary would add each long address: it is counted, and the lists are one click away.
    const alike = Array.from({ length: 6 }, (_, i) => page('Shop', `/shop-for-handmade-ceramics-and-kitchenware-${i}/`));
    expect(pagesSummaryText({ published: alike, drafts: [], ...none })).toEqual({
      long: true,
      published: { lead: 'The website publishes 6 pages.', rest: '' },
      drafts: null
    });
  });

  it('counts many pages, and says the same of the entries', () => {
    const many = pages('Home', 'About', 'Contact', 'Services', 'Projects', 'Team', 'News');
    expect(pagesSummaryText({ published: many, drafts: [], ...none })).toEqual({
      long: true,
      published: { lead: 'The website publishes 7 pages.', rest: '' },
      drafts: null
    });
    const s = blog();
    expect(
      pagesSummaryText({ published: many, drafts: [], publishedEntries: entriesOf(s, false), draftEntries: entriesOf(s, true) })
    ).toEqual({
      long: true,
      published: { lead: 'The website publishes 7 pages.', rest: ' It also publishes 2 entries from Posts.' },
      drafts: { lead: '1 draft entry from Posts is left out.', rest: ' Drafts stay in your project and go in the editable project.' }
    });
  });

  it('adds the published entries to the pages that are named', () => {
    const s = blog();
    const text = pagesSummaryText({
      published: pages('Home', 'About'),
      drafts: [],
      publishedEntries: entriesOf(s, false),
      draftEntries: []
    });
    expect(text.long).toBe(false);
    expect(text.published).toEqual({
      lead: 'The website publishes 2 pages:',
      rest: ' Home and About. It also publishes 2 entries from Posts.'
    });
    expect(text.drafts).toBeNull();
  });

  it('puts draft pages and draft entries in one line, with the note about search engines', () => {
    const s = blog();
    const mixed = pagesSummaryText({
      published: pages('Home'),
      drafts: pages('Winter'),
      publishedEntries: entriesOf(s, false),
      draftEntries: entriesOf(s, true)
    });
    expect(mixed.published).toEqual({ lead: 'The website publishes 1 page:', rest: ' Home. It also publishes 2 entries from Posts.' });
    expect(mixed.drafts).toEqual({
      lead: '1 draft is left out:',
      rest: ` Winter. 1 draft entry from Posts is also left out. ${NOTE}`
    });
    // Only entries are left out: the note about hiding a page from search engines has nothing to say.
    expect(
      pagesSummaryText({ published: pages('Home'), drafts: [], publishedEntries: [], draftEntries: entriesOf(s, true) }).drafts
    ).toEqual({ lead: '1 draft entry from Posts is left out.', rest: ' Drafts stay in your project and go in the editable project.' });
  });
});

describe('where the drafts go, with and without Published content only (#5830)', () => {
  const twoCollections = () =>
    site(
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.create', collectionId: 'projects' },
      entry('posts', 'en_aaaa1', false),
      entry('posts', 'en_aaaa2', true),
      entry('posts', 'en_aaaa3', true),
      entry('projects', 'en_bbbb1', true)
    );

  it('tells the working project apart from the editable project on the website card', () => {
    const s = blog();
    const plan = {
      published: pages('Home'),
      drafts: pages('Winter'),
      publishedEntries: entriesOf(s, false),
      draftEntries: entriesOf(s, true)
    };
    expect(pagesSummaryText(plan).drafts?.rest).toBe(` Winter. 1 draft entry from Posts is also left out. ${NOTE}`);
    // With Published content only on, the editable project is not said to keep what it leaves out.
    expect(pagesSummaryText(plan, null, [], true).drafts?.rest).toBe(
      ' Winter. 1 draft entry from Posts is also left out. Drafts stay in your project; the editable project leaves them out too. Hiding a page from search engines doesn’t leave it out.'
    );
    const entriesOnly = { ...plan, drafts: [] };
    expect(pagesSummaryText(entriesOnly, null, [], true).drafts).toEqual({
      lead: '1 draft entry from Posts is left out.',
      rest: ' Drafts stay in your project; the editable project leaves them out too.'
    });
    for (const on of [false, true])
      expect(pagesSummaryText(entriesOnly, null, [], on).drafts?.rest).not.toMatch(/stay in the editable project/);
  });

  it('counts what the editable project leaves out, by collection, as the export leaves it out', () => {
    const s = twoCollections();
    expect(publishedOnlyDraftsText(s)).toBe(
      'Leaves out 2 draft entries from Posts and 1 draft entry from Projects. Your project keeps them.'
    );
    const withPages = run(
      s,
      { type: 'page.create', pageId: 'pg_winter', title: 'Winter' },
      { type: 'page.update', pageId: 'pg_winter', draft: true },
      { type: 'page.create', pageId: 'pg_spring', title: 'Spring' },
      { type: 'page.update', pageId: 'pg_spring', draft: true }
    );
    expect(publishedOnlyDraftsText(withPages)).toBe(
      'Leaves out 2 draft pages, 2 draft entries from Posts and 1 draft entry from Projects. Your project keeps them.'
    );
    // One draft is "it"; a site with none says nothing.
    const one = site(
      { type: 'page.create', pageId: 'pg_winter', title: 'Winter' },
      { type: 'page.update', pageId: 'pg_winter', draft: true }
    );
    expect(publishedOnlyDraftsText(one)).toBe('Leaves out 1 draft page. Your project keeps it.');
    expect(publishedOnlyDraftsText(site())).toBe('');
  });

  it('counts the drafts the website plan doesn’t list: a collection without pages, and not a home page marked draft', () => {
    const s = twoCollections();
    // A collection without pages of its own (testimonials, say) has no entries on the website, but its drafts are still
    // left out of the editable project, and counted on both sides of the switch.
    delete (s.collections!.projects.settings as { route?: string }).route;
    expect(publishedOnlyDraftsText(s)).toMatch(/1 draft entry from Projects/);
    expect(editableExtrasText(s, undefined)).toBe('Also includes 3 draft entries.');
    // The home page is never left out, draft or not.
    s.pages[s.site.homePageId].draft = true;
    expect(publishedOnlyDraftsText(s)).not.toMatch(/draft page/);
    expect(editableExtrasText(s, undefined)).toBe('Also includes 3 draft entries.');
  });

  it('joins a collection whose name has “and” in it without a stray comma', () => {
    const s = twoCollections();
    s.collections!.projects.settings.name = 'News and Events';
    delete s.collections!.posts;
    const withPage = run(
      s,
      { type: 'page.create', pageId: 'pg_winter', title: 'Winter' },
      { type: 'page.update', pageId: 'pg_winter', draft: true }
    );
    expect(publishedOnlyDraftsText(withPage)).toBe(
      'Leaves out 1 draft page and 1 draft entry from News and Events. Your project keeps them.'
    );
  });
});

describe('scheduled entries in the export summary (#5839)', () => {
  const AT = '2027-03-10T09:00:00.000Z';
  const BEFORE = Date.parse(AT) - 60_000;
  const AFTER = Date.parse(AT) + 60_000;
  afterEach(() => vi.useRealTimers());
  const at = (now: number) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
  };
  const schedule = (id: string): EditOperation => ({ type: 'entry.update', collectionId: 'posts', entryId: id, publishAt: AT });
  /** Posts: two ready, one scheduled for AT, and none a draft. */
  const scheduledBlog = () =>
    site(
      { type: 'collection.create', collectionId: 'posts' },
      entry('posts', 'en_aaaa1', false),
      entry('posts', 'en_aaaa2', false),
      entry('posts', 'en_aaaa3', false),
      schedule('en_aaaa3')
    );
  const summary = (s: ProjectState, draftPages: PageDoc[] = [], publishedOnly = false) => {
    const plan = publicationPlan(s);
    return pagesSummaryText({ ...plan, published: pages('Home'), drafts: draftPages }, null, [], publishedOnly);
  };

  it('counts a scheduled entry as scheduled, not as a draft, before its time', () => {
    at(BEFORE);
    const s = scheduledBlog();
    const plan = publicationPlan(s);
    expect(plan.draftEntries.map((e) => e.entry.id)).toEqual(['en_aaaa3']);
    expect(draftEntriesSentence(plan.draftEntries, false)).toBe('1 scheduled entry from Posts is left out until its scheduled time.');
    expect(summary(s).drafts).toEqual({
      lead: '1 scheduled entry from Posts is left out until its scheduled time.',
      rest: ' Scheduled entries stay in your project and go in the editable project.'
    });
    expect(editableExtrasText(s, undefined)).toBe('Also includes 1 scheduled entry.');
    // Published content only leaves it out of the editable project too, and says so without calling it a draft.
    expect(summary(s, [], true).drafts?.rest).toBe(' Scheduled entries stay in your project; the editable project leaves them out too.');
    expect(publishedOnlyDraftsText(s)).toBe('Leaves out 1 scheduled entry from Posts. Your project keeps it.');
  });

  it('counts drafts and scheduled entries apart when there are both', () => {
    at(BEFORE);
    const s = run(scheduledBlog(), entry('posts', 'en_aaaa4', true), entry('posts', 'en_aaaa5', false), schedule('en_aaaa5'));
    const plan = publicationPlan(s);
    expect(draftEntriesSentence(plan.draftEntries, false)).toBe(
      '1 draft entry from Posts is left out. 2 scheduled entries from Posts are also left out until their scheduled times.'
    );
    expect(summary(s).drafts?.rest).toBe(' Drafts and scheduled entries stay in your project and go in the editable project.');
    expect(publishedOnlyDraftsText(s)).toBe(
      'Leaves out 1 draft entry from Posts and 2 scheduled entries from Posts. Your project keeps them.'
    );
    // With a draft page before them, and the note about search engines.
    expect(summary(s, pages('Winter')).drafts).toEqual({
      lead: '1 draft is left out:',
      rest:
        ' Winter. 1 draft entry from Posts is also left out. 2 scheduled entries from Posts are also left out until their scheduled times.' +
        ' Drafts and scheduled entries stay in your project and go in the editable project. Hiding a page from search engines doesn’t leave it out.'
    });
    expect(summary(run(scheduledBlog()), pages('Winter')).drafts?.rest).toBe(
      ' Winter. 1 scheduled entry from Posts is also left out until its scheduled time.' +
        ' Drafts and scheduled entries stay in your project and go in the editable project. Hiding a page from search engines doesn’t leave it out.'
    );
    expect(editableExtrasText(s, undefined)).toBe('Also includes 1 draft entry and 2 scheduled entries.');
  });

  it('keeps a draft with a scheduled time a draft', () => {
    at(BEFORE);
    const s = run(scheduledBlog(), { type: 'entry.update', collectionId: 'posts', entryId: 'en_aaaa3', draft: true });
    expect(draftEntriesSentence(publicationPlan(s).draftEntries, false)).toBe('1 draft entry from Posts is left out.');
    expect(editableExtrasText(s, undefined)).toBe('Also includes 1 draft entry.');
    expect(publishedOnlyDraftsText(s)).toBe('Leaves out 1 draft entry from Posts. Your project keeps it.');
  });

  it('publishes a scheduled entry once its time has come, and counts it as neither', () => {
    at(AFTER);
    const s = scheduledBlog();
    const plan = publicationPlan(s);
    expect(plan.draftEntries).toEqual([]);
    expect(publishedEntriesSentence(plan.publishedEntries)).toBe('It also publishes 3 entries from Posts.');
    expect(summary(s).drafts).toBeNull();
    expect(editableExtrasText(s, undefined)).toBeNull();
    expect(publishedOnlyDraftsText(s)).toBe('');
    // A draft beside it is still a draft.
    const both = run(s, entry('posts', 'en_aaaa4', true));
    expect(draftEntriesSentence(publicationPlan(both).draftEntries, false)).toBe('1 draft entry from Posts is left out.');
    expect(editableExtrasText(both, undefined)).toBe('Also includes 1 draft entry.');
  });
});

describe('a connected store’s pages in the summary (#3605)', () => {
  const STORE: ShopifyConnection = {
    connectionId: 'demo',
    provider: 'shopify',
    mode: 'mock',
    shopDomain: 'candles.mock.shop',
    apiVersion: '2026-10'
  };
  const shopSite = (more: Partial<SiteDoc> = {}) =>
    ({ ...createStarterState('business', 'Riverside Studio', false).site, shopify: STORE, ...more }) as SiteDoc;
  const three = pages('Home', 'About', 'Contact');
  const none = { publishedEntries: [] as SiteEntry[], draftEntries: [] as SiteEntry[] };
  const counted = (products: number, collections: number, more: { products?: boolean; collections?: boolean } = {}) => ({
    products: { count: products, more: !!more.products },
    collections: { count: collections, more: !!more.collections }
  });
  const summary = (
    site: SiteDoc,
    counts: ReturnType<typeof counted> | null,
    published = three,
    entries: SiteEntry[] = [],
    routes = published.map((p) => p.route)
  ) => pagesSummaryText({ published, drafts: [], ...none, publishedEntries: entries }, storePagesOf(site, routes, counts)).published;

  it('counts the products and collections a static website’s build makes pages of', () => {
    expect(summary(shopSite(), counted(48, 7))).toEqual({
      lead: 'The website publishes 3 pages:',
      rest: ' Home, About and Contact. It also publishes the shop, with pages for 48 products and 7 collections.'
    });
    expect(summary(shopSite({ storefront: {} }), counted(1, 0)).rest).toBe(
      ' Home, About and Contact. It also publishes the shop, with pages for 1 product.'
    );
    expect(summary(shopSite(), counted(0, 0)).rest).toBe(' Home, About and Contact. It also publishes the shop.');
    expect(summary(shopSite(), counted(0, 1)).rest).toBe(
      ' Home, About and Contact. It also publishes the shop, with pages for 1 collection.'
    );
    // After the entries, as one list.
    expect(summary(shopSite(), counted(48, 7), three, entriesOf(blog(), false)).rest).toBe(
      ' Home, About and Contact. It also publishes 2 entries from Posts and the shop, with pages for 48 products and 7 collections.'
    );
  });

  it('says the rest load in visitors’ browsers past the 500 the build makes', () => {
    expect(summary(shopSite(), counted(500, 7, { products: true })).rest).toBe(
      ' Home, About and Contact. It also publishes the shop, with pages for the first 500 products and 7 collections. The store’s other products load in visitors’ browsers.'
    );
    expect(summary(shopSite(), counted(12, 500, { collections: true })).rest).toBe(
      ' Home, About and Contact. It also publishes the shop, with pages for 12 products and the first 500 collections. The store’s other collections load in visitors’ browsers.'
    );
    expect(summary(shopSite(), counted(500, 500, { products: true, collections: true })).rest).toBe(
      ' Home, About and Contact. It also publishes the shop, with pages for the first 500 products and the first 500 collections. The store’s other products and collections load in visitors’ browsers.'
    );
  });

  it('names the store’s pages while it is not counted, or didn’t answer', () => {
    expect(summary(shopSite(), null).rest).toBe(
      ' Home, About and Contact. It also publishes the shop, with pages for the store’s products and collections, up to 500 of each.'
    );
  });

  it('says the pages load in visitors’ browsers when the build doesn’t make them', () => {
    expect(summary(shopSite({ storefront: { prerender: false } }), counted(48, 7)).rest).toBe(
      ' Home, About and Contact. It also publishes the shop. The store’s product and collection pages load in visitors’ browsers.'
    );
  });

  it('says a Node.js server makes the pages as visitors open them', () => {
    expect(summary(shopSite({ deployTarget: 'node' }), counted(48, 7)).rest).toBe(
      ' Home, About and Contact. It also publishes the shop. The Node.js server makes the store’s product and collection pages as visitors open them.'
    );
    // Whatever the static build's option says.
    expect(summary(shopSite({ deployTarget: 'node', storefront: { prerender: false } }), null).rest).toBe(
      ' Home, About and Contact. It also publishes the shop. The Node.js server makes the store’s product and collection pages as visitors open them.'
    );
    expect(summary(shopSite({ deployTarget: 'node' }), null, [page('Home'), page('Our goods', '/shop/')]).rest).toBe(
      ' Home and Our goods. The Node.js server makes the store’s product and collection pages as visitors open them.'
    );
  });

  it('keeps the site’s own page at the shop’s address among its pages', () => {
    const own = [page('Home'), page('Our goods', '/shop/')];
    expect(summary(shopSite(), counted(48, 7), own).rest).toBe(
      ' Home and Our goods. It also publishes pages for 48 products and 7 collections from the store.'
    );
    expect(summary(shopSite(), null, own).rest).toBe(
      ' Home and Our goods. It also publishes pages for the store’s products and collections, up to 500 of each.'
    );
    expect(summary(shopSite({ storefront: { prerender: false } }), null, own).rest).toBe(
      ' Home and Our goods. The store’s product and collection pages load in visitors’ browsers.'
    );
    // A collection's index or an old address there takes its place too; a draft at /shop/ is not published, and doesn't.
    expect(summary(shopSite(), counted(48, 7), three, [], ['/', '/about/', '/contact/', '/shop/']).rest).toBe(
      ' Home, About and Contact. It also publishes pages for 48 products and 7 collections from the store.'
    );
    const drafted = run(
      createStarterState('business', 'Riverside Studio', false),
      { type: 'page.create', pageId: 'pg_goods01', title: 'Our goods', route: '/shop/' },
      { type: 'page.update', pageId: 'pg_goods01', draft: true }
    );
    const plan = publicationPlan(drafted);
    const routes = siteOwnRoutes(publishedState(drafted));
    expect(routes).not.toContain('/shop/');
    expect(pagesSummaryText(plan, storePagesOf({ ...drafted.site, shopify: STORE }, routes, counted(48, 7))).published.rest).toContain(
      'It also publishes the shop, with pages for 48 products and 7 collections.'
    );
  });

  it('leaves the shop’s address to the store when an old address there leads nowhere', () => {
    const base = createStarterState('business', 'Riverside Studio', false);
    const about = Object.values(base.pages).find((p) => p.route === '/about/')!;
    const withRedirect = (redirects: unknown) => ({ ...base, site: { ...base.site, redirects } }) as ProjectState;
    expect(siteOwnRoutes(withRedirect([{ from: '/shop/', pageId: about.id }]))).toContain('/shop/');
    expect(siteOwnRoutes(withRedirect([{ from: '/shop/', pageId: 'pg_gone' }]))).not.toContain('/shop/');
    expect(siteOwnRoutes(withRedirect([{ from: '/products/old-item/', to: '/about/' }]))).toContain('/products/old-item/');
  });

  it('puts the shop after entries whose names have an “and” of their own', () => {
    const news = site(
      { type: 'collection.create', collectionId: 'news', name: 'News And Events' } as EditOperation,
      entry('news', 'en_news1', false)
    );
    expect(summary(shopSite(), counted(48, 7), three, entriesOf(news, false)).rest).toBe(
      ' Home, About and Contact. It also publishes 1 entry from News And Events, and the shop, with pages for 48 products and 7 collections.'
    );
  });

  it('says nothing of a store the site isn’t connected to', () => {
    expect(storePagesOf(createStarterState('business', 'Riverside Studio', false).site, ['/'], counted(48, 7))).toBeNull();
    expect(storePagesOf(shopSite({ shopify: { provider: 'shopify' } as unknown as ShopifyConnection }), ['/'], counted(48, 7))).toBeNull();
    expect(summary(createStarterState('business', 'Riverside Studio', false).site, counted(48, 7)).rest).toBe(' Home, About and Contact.');
  });

  it('reads the store’s pages a build made from its built pages', () => {
    const built = [
      'index.html',
      'about/index.html',
      'shop/index.html',
      'search/index.html',
      'products/linen-throw/index.html',
      'products/oak-board/index.html',
      'products/index.html',
      'products/a/b/index.html',
      'collections/summer/index.html',
      'collections/summer/page.html',
      '404.html'
    ];
    expect(builtStore(shopSite(), ['/', '/about/'], built)).toEqual({ shop: true, products: 2, collections: 1 });
    // An address the site's own content holds (a page, an entry, a collection's index, an old address) is the site's.
    expect(builtStore(shopSite(), ['/', '/shop/', '/products/oak-board/'], built)).toEqual({ shop: false, products: 1, collections: 1 });
    expect(builtStore(shopSite(), ['/', '/Collections/Summer/'], built)).toEqual({ shop: true, products: 2, collections: 0 });
    // A Node.js server builds none of them.
    expect(builtStore(shopSite({ deployTarget: 'node' }), ['/'], ['index.html'])).toEqual({ shop: true, products: 0, collections: 0 });
    expect(builtStore(createStarterState('business', 'Riverside Studio', false).site, ['/'], built)).toBeNull();
  });

  it('counts in an export’s result the store’s pages the build made', () => {
    expect(exportedCounts(3, [], { shop: true, products: 48, collections: 7 })).toBe(
      '3 pages and the shop, with pages for 48 products and 7 collections'
    );
    expect(exportedCounts(3, entriesOf(blog(), false), { shop: true, products: 2, collections: 0 })).toBe(
      '3 pages and 2 entries from Posts, and the shop, with pages for 2 products'
    );
    // A Node.js server, or a build that makes none.
    expect(exportedCounts(3, [], { shop: true, products: 0, collections: 0 })).toBe('3 pages and the shop');
    expect(exportedCounts(2, [], { shop: false, products: 48, collections: 7 })).toBe(
      '2 pages and pages for 48 products and 7 collections from the store'
    );
    expect(exportedCounts(2, [], { shop: false, products: 0, collections: 0 })).toBe('2 pages');
    expect(exportedCounts(2, entriesOf(blog(), false), { shop: false, products: 3, collections: 0 })).toBe(
      '2 pages and 2 entries from Posts, and pages for 3 products from the store'
    );
  });
});

describe('the export result in the dialog’s words (#884)', () => {
  it('counts what the website published as the dialog does', () => {
    const plan = publicationPlan(blog());
    expect(exportedCounts(3, plan.publishedEntries)).toBe('3 pages and 2 entries from Posts');
    expect(exportedCounts(1, [])).toBe('1 page');
    expect(exportedCounts(2, plan.publishedEntries.slice(0, 1))).toBe('2 pages and 1 entry from Posts');
  });

  it('lists what the dialog still had to fix, in its own words', () => {
    expect(dialogFixes({ samples: [], seo: 0 })).toEqual([]);
    expect(dialogFixes({ samples: [email, phone], seo: 2 })).toEqual([
      'hello@example.com and +1 555 0134 came with the starter. Visitors who use them may not reach you.',
      '2 search and sharing suggestions are in Project health.'
    ]);
    expect(dialogFixes({ samples: [email], seo: 1 })).toEqual([
      'hello@example.com came with the starter. Visitors who use it may not reach you.',
      '1 search and sharing suggestion is in Project health.'
    ]);
    // The project's own problems and warnings the line counted are said too, called what Project health calls them
    // (#4050); its suggestions are not.
    expect(dialogFixes({ samples: [], seo: 0, warnings: 1 })).toEqual(['1 warning to check is in Project health.']);
    expect(dialogFixes({ samples: [], seo: 2, warnings: 6 })).toEqual([
      '2 search and sharing suggestions are in Project health.',
      '6 warnings to check are in Project health.'
    ]);
    expect(dialogFixLines({ samples: [], seo: 0, warnings: 1 })).toEqual([
      { kind: 'warnings', text: '1 warning to check is in Project health.', count: '1 warning to check' }
    ]);
    expect(dialogFixLines({ samples: [], seo: 0, problems: 1 })).toEqual([
      { kind: 'warnings', text: '1 problem to check is in Project health.', count: '1 problem to check' }
    ]);
    expect(dialogFixLines({ samples: [], seo: 0, problems: 1, warnings: 3 })).toEqual([
      { kind: 'warnings', text: '1 problem and 3 warnings to check are in Project health.', count: '1 problem and 3 warnings to check' }
    ]);
    expect(nothingToFix({ ok: true, warnings: [], fixesListed: dialogFixes({ samples: [], seo: 0, warnings: 1 }) })).toBe(false);
  });

  it('says nothing is left to fix only when neither the export nor the dialog found anything', () => {
    expect(nothingToFix({ ok: true, warnings: [], fixesListed: [] })).toBe(true);
    expect(nothingToFix({ ok: true, warnings: [] })).toBe(true);
    expect(nothingToFix({ ok: true, warnings: [], fixesListed: dialogFixes({ samples: [email, phone, address], seo: 2 }) })).toBe(false);
    expect(nothingToFix({ ok: true, warnings: ['One image has not been chosen yet and shows a placeholder.'] })).toBe(false);
    expect(nothingToFix({ ok: false, warnings: [] })).toBe(false);
    expect(dialogFixes({ samples: [email, phone], seo: 0 })).toEqual([
      'hello@example.com and +1 555 0134 came with the starter. Visitors who use them may not reach you.'
    ]);
    expect(nothingToFix({ ok: true, warnings: [], fixesListed: dialogFixes({ samples: [email], seo: 0 }) })).toBe(false);
  });
});

describe('a collection’s index published with nothing on it (#4213)', () => {
  /** Posts holding only a draft: its index at /blog/ is still built, and lists nothing. */
  const draftOnly = () => site({ type: 'collection.create', collectionId: 'posts' }, entry('posts', 'en_aaaa1', true));
  const summary = (s: ProjectState) => {
    const plan = publicationPlan(s);
    const indexes = emptyCollectionIndexes(publishedState(s));
    return {
      text: pagesSummaryText(plan, null, indexes),
      result: exportedCounts(plan.published.length, plan.publishedEntries, null, indexes),
      pages: plan.published.length
    };
  };

  it('says the website publishes the empty index, in the summary and in the export’s result', () => {
    const s = draftOnly();
    expect(emptyCollectionIndexes(publishedState(s))).toEqual([{ name: 'Posts', route: '/blog/' }]);
    const { text, result, pages: n } = summary(s);
    expect(text.published.rest).toMatch(/\. It also publishes an empty index for Posts at \/blog\/\.$/);
    // The draft is still said to stay behind, after it.
    expect(text.drafts).toEqual({
      lead: '1 draft entry from Posts is left out.',
      rest: ' Drafts stay in your project and go in the editable project.'
    });
    expect(result).toBe(`${n} pages and an empty index for Posts at /blog/`);
  });

  it('stops saying so once an entry is published, or the index is turned off', () => {
    const published = run(draftOnly(), { type: 'entry.update', collectionId: 'posts', entryId: 'en_aaaa1', draft: false });
    expect(emptyCollectionIndexes(publishedState(published))).toEqual([]);
    expect(summary(published).text.published.rest).toMatch(/It also publishes 1 entry from Posts\.$/);
    expect(summary(published).result).toBe(`${summary(published).pages} pages and 1 entry from Posts`);
    const off = run(draftOnly(), { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } });
    expect(emptyCollectionIndexes(publishedState(off))).toEqual([]);
    expect(summary(off).text.published.rest).not.toContain('index');
    expect(summary(off).result).toBe(`${summary(off).pages} pages`);
  });

  it('names it after the entries other collections publish', () => {
    const s = run(
      draftOnly(),
      { type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' },
      entry('news', 'en_bbbb1', false),
      entry('news', 'en_bbbb2', false)
    );
    const { text, result, pages: n } = summary(s);
    expect(text.published.rest).toMatch(/It also publishes 2 entries from News and an empty index for Posts at \/blog\/\.$/);
    expect(result).toBe(`${n} pages and 2 entries from News, and an empty index for Posts at /blog/`);
  });

  it('names a few empty indexes and counts many', () => {
    const at = (name: string) => ({ name, route: `/${name.toLowerCase()}/` });
    expect(emptyIndexesText([])).toBe('');
    expect(emptyIndexesText([at('Posts'), at('News')])).toBe('empty indexes for Posts at /posts/ and News at /news/');
    expect(emptyIndexesText([at('Posts'), at('News'), at('Events'), at('Jobs')])).toBe('4 empty collection indexes');
    expect(emptyIndexesText([at(`Posts ${'x'.repeat(60)}`), at(`News ${'y'.repeat(60)}`)])).toBe('2 empty collection indexes');
    // Short names at long addresses run long too: the addresses are said with them.
    const long = (name: string) => ({ name, route: `/${name.toLowerCase().repeat(60)}/` });
    expect(emptyIndexesText([long('A'), long('B')])).toBe('2 empty collection indexes');
    // One is always named, whatever its length.
    expect(emptyIndexesText([at('z'.repeat(150))])).toBe(`an empty index for ${'z'.repeat(150)} at /${'z'.repeat(150)}/`);
  });

  it('says nothing of an index the website doesn’t build: its address held by a page', () => {
    const held = structuredClone(draftOnly());
    held.pages.pg_blog = { ...structuredClone(held.pages[held.site.homePageId]), id: 'pg_blog', title: 'Blog', route: '/blog/' };
    held.site.pageOrder.push('pg_blog');
    expect(emptyCollectionIndexes(publishedState(held))).toEqual([]);
    // Made a draft, the page lets the index take its address again.
    held.pages.pg_blog.draft = true;
    expect(emptyCollectionIndexes(publishedState(held))).toEqual([{ name: 'Posts', route: '/blog/' }]);
  });
});

describe('what keeps visitors from reaching the author (#1288)', () => {
  it('names the sample contact details while they are few and short, and not otherwise', () => {
    const named = (...values: string[]) => sampleContactsLine(values.map((value) => ({ kind: 'email' as const, value })));
    expect(named('hello@example.com')).toBe('hello@example.com came with the starter. Visitors who use it may not reach you.');
    const them = 'came with the starter. Visitors who use them may not reach you.';
    expect(named('a', 'b', 'c')).toBe(`a, b and c ${them}`);
    expect(named('a', 'b', 'c', 'd')).toBe(`They ${them}`);
    expect(named('x'.repeat(80))).toBe(`${'x'.repeat(80)} came with the starter. Visitors who use it may not reach you.`);
    expect(named('x'.repeat(36), 'y'.repeat(36))).toBe(`${'x'.repeat(36)} and ${'y'.repeat(36)} ${them}`);
    expect(named('x'.repeat(36), 'y'.repeat(37))).toBe(`They ${them}`);
  });

  it('warns about what is left, never that visitors can’t reach the business (#6858)', () => {
    expect(dialogFixLines({ samples: [address], seo: 0 })).toEqual([
      {
        kind: 'contacts',
        lead: 'Your website still includes a sample street address.',
        text: '12 Harbor Lane, Millbrook came with the starter. Replace it with your own, or remove it if customers don’t visit you.'
      }
    ]);
    expect(dialogFixes({ samples: [email, address], seo: 0 })).toEqual([
      'hello@example.com and 12 Harbor Lane, Millbrook came with the starter. Visitors who use the sample email or phone details may not reach you. If customers don’t visit you, you can remove the street address.'
    ]);
    expect(sampleContactsLead([email])).toBe('Your website still includes a sample email address.');
    expect(sampleContactsLead([phone])).toBe('Your website still includes a sample phone number.');
    expect(sampleContactsLead([email, phone])).toBe('Your website still includes sample contact details.');
    expect(sampleContactsLead([address, address, email])).toBe('Your website still includes sample contact details.');
    // A site kit's own links can add more than one of a kind (#6416).
    expect(sampleContactsLead([email, email])).toBe('Your website still includes 2 sample email addresses.');
    expect(sampleContactsLead([phone, phone, phone])).toBe('Your website still includes 3 sample phone numbers.');
    // The catalogue's address is listed before a kit's own links.
    expect(dialogFixes({ samples: [address, email], seo: 0 })[0]).toContain('you can remove the street address.');
  });
});

describe('the rest of Project health, as one counted line (#1288)', () => {
  const finding = (code: string, severity: SeoFinding['severity'], extra: Partial<SeoFinding> = {}): SeoFinding => ({
    code,
    severity,
    message: `${code}.`,
    pillar: 'technical',
    explanation: '',
    aiFixable: false,
    ...extra
  });
  const diag = (code: string, severity: Diagnostic['severity'], extra: Partial<Diagnostic> = {}): Diagnostic => ({
    code,
    severity,
    message: `${code}.`,
    ...extra
  });
  const form = (id: string, message = `${id}: the contact form is not connected.`) =>
    diag('FORM_UNCONNECTED', 'warning', { owner: { kind: 'page', id }, nodeId: 'n1', message });

  it('counts the search and sharing findings to fix apart from the suggestions and the project’s other notes', () => {
    const notes = healthNotes({
      seo: [finding('SEO_BASE_URL_MISSING', 'warning'), finding('SEO_PUBLISHER', 'error'), finding('SEO_TIP', 'info')],
      diagnostics: [diag('HEADINGS', 'warning'), diag('IMAGE_ALT', 'info')],
      shown: []
    });
    // A warning of the project's own leads, and Project health opens at its Warnings (#4050).
    expect(notes).toEqual({ seo: 2, other: 2, problems: 0, warnings: 1, samples: 0, atSeo: false, atWarnings: true });
    expect(healthNotesText(notes)).toBe('1 warning, 2 search and sharing suggestions and 2 more notes.');
  });

  it('counts each finding once: a diagnostic the audit also lists, a form the dialog names, and never a conflict', () => {
    const shared = finding('ENTRY_IMAGE_ALT', 'warning', { owner: { kind: 'entry', id: 'en_1' } });
    // The same form, named as the published site names its page: still the one the dialog shows.
    const notes = healthNotes({
      seo: [shared],
      diagnostics: [{ ...shared }, form('pg_a', 'Lookbook: the contact form is not connected.'), diag('CONFLICT', 'error')],
      shown: [form('pg_a', 'Lookbook (published): the contact form is not connected.')]
    });
    expect(notes).toEqual({ seo: 1, other: 0, problems: 0, warnings: 0, samples: 0, atSeo: true, atWarnings: false });
    // A form the dialog doesn't name (on a draft page, say), or another warning about a named form, still counts.
    expect(
      healthNotes({
        seo: [],
        diagnostics: [form('pg_draft'), diag('FORM_FIELD_KEYS', 'warning', { owner: { kind: 'page', id: 'pg_a' }, nodeId: 'n1' })],
        shown: [form('pg_a')]
      })
    ).toEqual({ seo: 0, other: 0, problems: 0, warnings: 2, samples: 0, atSeo: false, atWarnings: true });
    // Two forms on one page, one of them named: the other still counts, as a warning.
    expect(healthNotes({ seo: [], diagnostics: [form('pg_a'), { ...form('pg_a'), nodeId: 'n2' }], shown: [form('pg_a')] }).warnings).toBe(
      1
    );
    // A project error that is not a conflict counts, and so does each finding that shares a code.
    expect(
      healthNotes({
        seo: [
          finding('SEO_DESC', 'warning', { owner: { kind: 'page', id: 'a' } }),
          finding('SEO_DESC', 'warning', { owner: { kind: 'page', id: 'b' } }),
          finding('SEO_TIP', 'info'),
          finding('SEO_TIP', 'info', { site: 'favicon' })
        ],
        diagnostics: [diag('ASSET_MISSING', 'error')],
        shown: []
      })
    ).toEqual({ seo: 2, other: 2, problems: 1, warnings: 0, samples: 0, atSeo: false, atWarnings: false });
  });

  it('opens Project health at Search & AI readiness when the line leads with it, or it is all there is', () => {
    expect(healthNotes({ seo: [finding('SEO_TIP', 'info')], diagnostics: [], shown: [] })).toEqual({
      seo: 0,
      other: 1,
      problems: 0,
      warnings: 0,
      samples: 0,
      atSeo: true,
      atWarnings: false
    });
    expect(healthNotes({ seo: [finding('SEO_TIP', 'info')], diagnostics: [diag('HEADINGS', 'warning')], shown: [] })).toEqual({
      seo: 0,
      other: 1,
      problems: 0,
      warnings: 1,
      samples: 0,
      atSeo: false,
      atWarnings: true
    });
    expect(
      healthNotes({ seo: [finding('SEO_BASE_URL_MISSING', 'warning')], diagnostics: [diag('HEADINGS', 'info')], shown: [] }).atSeo
    ).toBe(true);
    // A problem of the project's own (a missing file the website uses) is above it, in the summary: Project health opens there.
    expect(
      healthNotes({ seo: [finding('SEO_BASE_URL_MISSING', 'warning')], diagnostics: [diag('ASSET_MISSING', 'error')], shown: [] }).atSeo
    ).toBe(false);
    // So is a warning of its own, though the line leads with search and sharing.
    expect(
      healthNotes({ seo: [finding('SEO_BASE_URL_MISSING', 'warning')], diagnostics: [diag('HEADINGS', 'warning')], shown: [] }).atSeo
    ).toBe(false);
  });

  it('counts the sample content the website still shows apart from the notes, and never as one to fix (#1782)', () => {
    const samples = [
      diag('SAMPLE_DEFAULT', 'warning'),
      diag('SAMPLE_STARTER_COPY', 'warning'),
      diag('SAMPLE_STARTER_PHOTO', 'warning'),
      diag('SAMPLE_ELEMENT_STUB', 'warning')
    ];
    expect(healthNotes({ seo: [], diagnostics: samples, shown: [] })).toEqual({
      seo: 0,
      other: 0,
      problems: 0,
      warnings: 0,
      samples: 4,
      atSeo: true,
      atWarnings: false
    });
    // Beside a real warning, which still counts and opens Project health at its Warnings.
    expect(
      healthNotes({ seo: [finding('SEO_BASE_URL_MISSING', 'warning')], diagnostics: [...samples, diag('HEADINGS', 'warning')], shown: [] })
    ).toEqual({ seo: 1, other: 0, problems: 0, warnings: 1, samples: 4, atSeo: false, atWarnings: true });
    // Sample content alone leaves Project health opening at search and sharing when that leads.
    expect(healthNotes({ seo: [finding('SEO_BASE_URL_MISSING', 'warning')], diagnostics: samples, shown: [] }).atSeo).toBe(true);
    expect(sampleItemsText(0)).toBe('');
    expect(sampleItemsText(1)).toBe('1 sample item to replace or keep.');
    expect(sampleItemsText(105)).toBe('105 sample items to replace or keep.');
    // An export's result lists it last, in the same words.
    expect(dialogFixes({ samples: [email], seo: 1, warnings: 2, content: 105 })).toEqual([
      'hello@example.com came with the starter. Visitors who use it may not reach you.',
      '1 search and sharing suggestion is in Project health.',
      '2 warnings to check are in Project health.',
      '105 sample items to replace or keep are in Project health.'
    ]);
    expect(dialogFixLines({ samples: [], seo: 0, content: 1 })).toEqual([
      { kind: 'samples', text: '1 sample item to replace or keep is in Project health.', count: '1 sample item to replace or keep' }
    ]);
  });

  it('says whichever counts there are, and nothing on a clean site', () => {
    const none = { problems: 0, warnings: 0 };
    expect(healthNotesText({ ...none, seo: 0, other: 0 })).toBe('');
    expect(healthNotesText({ ...none, seo: 1, other: 0 })).toBe('1 search and sharing suggestion.');
    expect(healthNotesText({ ...none, seo: 0, other: 1 })).toBe('1 note.');
    expect(healthNotesText({ ...none, seo: 0, other: 4 })).toBe('4 notes.');
    expect(healthNotesText({ ...none, seo: 1, other: 1 })).toBe('1 search and sharing suggestion and 1 more note.');
  });

  it('leads with the project’s own problems and warnings, never counting them as notes (#4050)', () => {
    // The issue's kind of case: a blank page and two empty sections beside a search finding to fix, two search
    // suggestions and two notes of the project's own.
    const notes = healthNotes({
      seo: [finding('SEO_TIP', 'info'), finding('SEO_TIP', 'info', { site: 'favicon' }), finding('SEO_DESC', 'warning')],
      diagnostics: [
        diag('PAGE_EMPTY', 'warning', { owner: { kind: 'page', id: 'pg_menu' } }),
        diag('SECTION_EMPTY', 'warning', { owner: { kind: 'page', id: 'pg_home' }, nodeId: 'n_map' }),
        diag('SECTION_EMPTY', 'warning', { owner: { kind: 'page', id: 'pg_home' }, nodeId: 'n_gallery' }),
        diag('IMAGE_ALT', 'info'),
        diag('HEADINGS', 'info')
      ],
      shown: []
    });
    expect(notes).toEqual({ seo: 1, other: 4, problems: 0, warnings: 3, samples: 0, atSeo: false, atWarnings: true });
    expect(healthNotesText(notes)).toBe('3 warnings, 1 search and sharing suggestion and 4 more notes.');
    // Warnings alone, and beside notes alone.
    expect(healthNotesText({ seo: 0, other: 0, problems: 0, warnings: 1 })).toBe('1 warning.');
    expect(healthNotesText({ seo: 0, other: 2, problems: 0, warnings: 6 })).toBe('6 warnings and 2 more notes.');
    // A problem of the project's own (a link to a removed section) leads, in the status bar's words, and Project health
    // opens at its summary, where the Problems are above the Warnings.
    const mixed = healthNotes({
      seo: [],
      diagnostics: [diag('LINK_SECTION_MISSING', 'error'), diag('PAGE_EMPTY', 'warning'), diag('SECTION_EMPTY', 'warning')],
      shown: []
    });
    expect(mixed).toEqual({ seo: 0, other: 0, problems: 1, warnings: 2, samples: 0, atSeo: false, atWarnings: false });
    expect(healthNotesText(mixed)).toBe('1 problem and 2 warnings.');
    // Every count says itself, search and sharing findings beside them too.
    expect(healthNotesText({ seo: 2, other: 1, problems: 1, warnings: 3 })).toBe(
      '1 problem, 3 warnings, 2 search and sharing suggestions and 1 more note.'
    );
    // A note of the project's own alone is still a note: Project health opens at its summary, as before.
    const quiet = healthNotes({ seo: [], diagnostics: [diag('IMAGE_ALT', 'info')], shown: [] });
    expect(quiet).toEqual({ seo: 0, other: 1, problems: 0, warnings: 0, samples: 0, atSeo: false, atWarnings: false });
    expect(dialogFixes({ samples: [], seo: quiet.seo, problems: quiet.problems, warnings: quiet.warnings })).toEqual([]);
    // What the status bar sets apart as review before publishing (a new site's empty Home page, #4080) is no warning
    // here either: it stays with the notes, and the line leads nowhere in particular.
    const home = diag('PAGE_EMPTY', 'warning', { owner: { kind: 'page', id: 'pg_home' } });
    const setApart = healthNotes({ seo: [], diagnostics: [home, diag('HEADINGS', 'warning')], shown: [], review: (d) => d === home });
    expect(setApart).toEqual({ seo: 0, other: 1, problems: 0, warnings: 1, samples: 0, atSeo: false, atWarnings: true });
    expect(healthNotes({ seo: [], diagnostics: [home], shown: [], review: (d) => d === home })).toMatchObject({
      other: 1,
      warnings: 0,
      atWarnings: false
    });
  });
});

describe('Before you publish, folded to one line (#4050)', () => {
  const none = {
    forms: 0,
    sampleContacts: [],
    search: false,
    localUrls: 0,
    notices: 0,
    sourceSyncs: 0,
    tasks: 0,
    problems: 0,
    warnings: 0,
    seo: 0,
    other: 0,
    samples: 0
  };

  it('leads with what visitors would meet, then the project’s own warnings, said as where they are listed (#5946)', () => {
    // The issue's case: a blank page and two empty sections beside four search suggestions and four other notes.
    const checks = publishChecksText({ ...none, warnings: 3, seo: 4, other: 4 });
    expect(checks.lead).toBe('3 warnings in Project health.');
    expect(checks.also).toEqual(['4 search and sharing suggestions', '4 notes']);
    expect(checks.optional).toBe('Optional: 4 search and sharing suggestions and 4 notes.');
    expect(checks.advisory).toBe(true);
    expect(checks.kinds).toBe(3);
    // Six image fields still empty on the Business starter: warnings, not notes.
    expect(publishChecksText({ ...none, warnings: 6 }).lead).toBe('6 warnings in Project health.');
    // A problem of the project's own leads, in the status bar's words, and alone still carries a warning's weight.
    expect(publishChecksText({ ...none, problems: 1, warnings: 3, seo: 2 }).lead).toBe('1 problem and 3 warnings in Project health.');
    expect(publishChecksText({ ...none, problems: 1 })).toMatchObject({ lead: '1 problem in Project health.', advisory: true, kinds: 1 });
    // A missing Public URL is named among what is optional, never as what keeps visitors away (#4214).
    expect(publishChecksText({ ...none, publicUrl: true })).toMatchObject({
      lead: 'Only optional checks remain: no usable Public URL.',
      advisory: false,
      kinds: 1
    });
    // What keeps visitors away keeps its weight too.
    expect(publishChecksText({ ...none, localUrls: 1 }).advisory).toBe(true);
    // Beside the project's own warnings, what visitors would meet comes first, each a sentence on its own line.
    const both = publishChecksText({ ...none, warnings: 3, forms: 1 });
    expect(both.lead).toBe('Visitors can’t send 1 form. 3 warnings in Project health.');
    expect(both.leads).toEqual(['Visitors can’t send 1 form.', '3 warnings in Project health.']);
  });

  it('names the forms visitors can’t send by kind, when there are one or two kinds (#5946)', () => {
    const kinds = (formKinds: Array<{ subject: string; count: number }>) =>
      publishChecksText({ ...none, forms: formKinds.reduce((n, k) => n + k.count, 0), formKinds }).lead;
    expect(kinds([{ subject: 'signup form', count: 1 }])).toBe('Visitors can’t send a signup form.');
    expect(kinds([{ subject: 'signup form', count: 3 }])).toBe('Visitors can’t send 3 signup forms.');
    expect(
      kinds([
        { subject: 'signup form', count: 3 },
        { subject: 'contact form', count: 3 }
      ])
    ).toBe('Visitors can’t send 3 signup and 3 contact forms.');
    // Three kinds are counted together.
    expect(
      kinds([
        { subject: 'signup form', count: 1 },
        { subject: 'contact form', count: 1 },
        { subject: 'form', count: 1 }
      ])
    ).toBe('Visitors can’t send 3 forms.');
  });

  it('counts open pinned notes among the rest, apart from Project health’s notes (#4037)', () => {
    expect(publishChecksText({ ...none, openNotes: 1 })).toMatchObject({
      lead: 'Only optional checks remain: 1 open pinned note.',
      advisory: false,
      kinds: 1
    });
    expect(publishChecksText({ ...none, warnings: 1, tasks: 2, openNotes: 3, other: 1 })).toMatchObject({
      lead: '1 warning in Project health.',
      also: ['2 open tasks', '3 open pinned notes', '1 note']
    });
  });

  it('names the sample content the pages still show, last among what is optional, without a warning’s weight', () => {
    // The bakery's case: one form not sending and 99 sample items, with a search suggestion behind the fold. What
    // visitors would meet leads; the sample content is counted on the quieter line, after the suggestion, as the fold
    // lists them.
    const bakery = publishChecksText({ ...none, forms: 1, samples: 99, seo: 1 });
    expect(bakery.lead).toBe('Visitors can’t send 1 form.');
    expect(bakery.sample).toBe('99 sample items.');
    expect(bakery.also).toEqual(['1 search and sharing suggestion']);
    expect(bakery.optional).toBe('Optional: 1 search and sharing suggestion and 99 sample items.');
    expect(bakery.text).toBe('Visitors can’t send 1 form. Optional: 1 search and sharing suggestion and 99 sample items.');
    expect(bakery.advisory).toBe(true);
    expect(bakery.kinds).toBe(3);
    expect(publishChecksText({ ...none, warnings: 3, samples: 99 })).toMatchObject({
      lead: '3 warnings in Project health.',
      sample: '99 sample items.',
      optional: 'Optional: 99 sample items.'
    });
    // The starter's contact details lead with what they mean for visitors, and 104 sample items never outweigh them.
    expect(publishChecksText({ ...none, sampleContacts: [email, phone, address], samples: 104 })).toMatchObject({
      lead: 'Your website still includes sample contact details.',
      sample: '104 sample items.'
    });
    expect(publishChecksText({ ...none, sampleContacts: [address] }).lead).toBe('Your website still includes a sample street address.');
    // Without anything visitors would meet, the lead says only optional checks remain, and is not a warning.
    const samples = publishChecksText({ ...none, samples: 99, seo: 4, other: 2 });
    expect(samples.lead).toBe('Only optional checks remain: 4 search and sharing suggestions, 2 notes and 99 sample items.');
    expect(samples.sample).toBe('');
    expect(samples.optional).toBe('');
    expect(samples.also).toEqual(['4 search and sharing suggestions', '2 notes']);
    expect(samples.advisory).toBe(false);
    expect(samples.kinds).toBe(3);
    // Alone, it is still a kind to check: the card shows.
    expect(publishChecksText({ ...none, samples: 1 })).toMatchObject({ lead: 'Only optional checks remain: 1 sample item.', kinds: 1 });
    // Past four kinds, the rest are counted as kinds, in the order the fold lists them.
    expect(publishChecksText({ ...none, publicUrl: true, notices: 1, tasks: 1, seo: 2, other: 3, samples: 5 }).lead).toBe(
      'Only optional checks remain: no usable Public URL, 1 expired header notice, 1 open task and 3 more kinds of check.'
    );
  });

  it('never says only optional checks remain while something stops the website or an export (#6842)', () => {
    const optional = publishChecksText({ ...none, blocked: true, tasks: 2, other: 1 });
    expect(optional).toMatchObject({ lead: 'Optional: 2 open tasks and 1 note.', optional: '', kinds: 2, advisory: false });
    expect(optional.text).toBe('Optional: 2 open tasks and 1 note.');
    // What visitors would meet, and a failed search and AI check, read as they do without it.
    for (const c of [{ ...none, warnings: 3, seo: 1 }, { ...none, forms: 1 }, { ...none, seoUnchecked: true }, none])
      expect(publishChecksText({ ...c, blocked: true })).toEqual(publishChecksText(c));
  });

  it('says only optional checks remain when nothing else is named, calmly', () => {
    const quiet = publishChecksText({ ...none, seo: 4, other: 7 });
    expect(quiet.lead).toBe('Only optional checks remain: 4 search and sharing suggestions and 7 notes.');
    expect(quiet.also).toEqual(['4 search and sharing suggestions', '7 notes']);
    expect(quiet.advisory).toBe(false);
    expect(publishChecksText({ ...none, other: 2 })).toMatchObject({
      lead: 'Only optional checks remain: 2 notes.',
      kinds: 1,
      advisory: false
    });
    expect(publishChecksText(none)).toEqual({
      kinds: 0,
      lead: '',
      leads: [],
      sample: '',
      optional: '',
      also: [],
      unchecked: '',
      text: '',
      advisory: false
    });
  });

  it('never gives the all-clear over a search and AI check that failed', () => {
    // Otherwise clean: the failure is the line, and it blocks nothing.
    expect(publishChecksText({ ...none, seoUnchecked: true })).toMatchObject({
      lead: 'Search and AI readiness couldn’t be checked.',
      kinds: 1,
      advisory: false
    });
    // Behind something else, the lead stays theirs and the failure is still said.
    const behind = publishChecksText({ ...none, warnings: 1, seoUnchecked: true });
    expect(behind.lead).toBe('1 warning in Project health.');
    expect(behind.unchecked).toBe('Search and AI readiness couldn’t be checked.');
    expect(behind.text).toBe('1 warning in Project health. Search and AI readiness couldn’t be checked.');
    // Mixed with the starter's contact details and the sample count, it stays a sentence of its own, never dropped for
    // the quieter optional line nor folded into it.
    const mixed = publishChecksText({ ...none, sampleContacts: [email, phone], samples: 40, seoUnchecked: true });
    expect(mixed).toMatchObject({
      lead: 'Your website still includes sample contact details.',
      unchecked: 'Search and AI readiness couldn’t be checked.',
      sample: '40 sample items.'
    });
    expect(mixed.text).toBe(
      'Your website still includes sample contact details. Search and AI readiness couldn’t be checked. Optional: 40 sample items.'
    );
    // Alone, the failure is the lead and is not said twice.
    expect(publishChecksText({ ...none, seoUnchecked: true }).unchecked).toBe('');
    // Project health's counts carry it, and lead to Search & AI.
    const notes = healthNotes({ seo: [], diagnostics: [], shown: [], seoUnchecked: true });
    expect(notes).toMatchObject({ seo: 0, atSeo: true, seoUnchecked: true });
    // An export's result lists it, so it never says "Nothing to fix." over it.
    const lines = dialogFixLines({ samples: [], seo: 0, seoUnchecked: true });
    expect(lines).toEqual([{ kind: 'seo', text: 'Search and AI readiness couldn’t be checked.' }]);
    expect(nothingToFix({ ok: true, warnings: [], fixesListed: lines })).toBe(false);
  });
});

describe('the page a failed website export offers to open (#1851)', () => {
  const failure = { error: 'Prerendering failed', failure: { message: 'Prerendering failed' } };
  const contactOf = (s: ProjectState) => Object.values(s.pages).find((p) => p.route === '/contact/')!;

  it('opens the page the build was working on at the domain root and under a subdirectory alike', () => {
    for (const baseUrl of ['https://open-doors.example', 'https://open-doors.example/visit/']) {
      const s = createStarterState('business', 'Open Doors', false);
      s.site.baseUrl = baseUrl;
      const at = baseUrl.endsWith('/visit/') ? '/visit/contact/' : '/contact/';
      const r = explainBuildFailure(s, { ...failure, logs: ['Error: boom', `Failed to prerender \`${at}\``] });
      expect(r.message).toBe(`The production build failed while building the Contact page (${at}).`);
      expect(r.pageId).toBe(contactOf(s).id);
      expect(failedExportPage({ ok: false, ...r }, s.pages)?.id).toBe(contactOf(s).id);
    }
  });

  it('falls back to the one page a message names only when the result names none, and offers none for a page since deleted', () => {
    const s = createStarterState('business', 'Open Doors', false);
    const contact = contactOf(s);
    expect(failedExportPage({ ok: false, message: '“Contact” (/contact/) shows “Error” in place of its content.' }, s.pages)?.id).toBe(
      contact.id
    );
    // Two pages at the address a message names leave no way to tell which it means.
    const twin = { ...s.pages, pg_twin: { ...contact, id: 'pg_twin', title: 'Contact copy' } };
    expect(failedExportPage({ ok: false, message: '“Contact” (/contact/) shows “Error” in place of its content.' }, twin)).toBeNull();
    const { [contact.id]: _gone, ...rest } = s.pages;
    // Another page now at the address the message names is not the page the build was working on.
    const other = Object.values(rest)[0];
    const moved = { ...rest, [other.id]: { ...other, route: '/visit/contact/' } };
    expect(
      failedExportPage(
        { ok: false, message: 'The production build failed while building the Contact page (/visit/contact/).', pageId: contact.id },
        moved
      )
    ).toBeNull();
    expect(failedExportPage({ ok: true, message: 'Exported (/contact/).', pageId: contact.id }, s.pages)).toBeNull();
  });

  it('opens the collection layout of the post the build was working on, never another post in its place (#1852)', () => {
    const s = blog();
    const post = siteEntries(s).find((e) => e.entry.id === 'en_aaaa2')!;
    const r = explainBuildFailure(s, { ...failure, logs: ['Error: boom', `Failed to prerender \`${post.route}\``] });
    expect(r.layout).toEqual({ collectionId: 'posts', entryId: 'en_aaaa2' });
    expect(failedExportLayout({ ok: false, ...r }, s)).toEqual({ collectionId: 'posts', entryId: 'en_aaaa2', label: 'Posts layout' });
    expect(
      failedExportLayout(
        { ok: false, ...r },
        run(s, { type: 'collection.update', collectionId: 'posts', name: 'Journal' } as EditOperation)
      )?.label
    ).toBe('Journal layout');
    // Entries without pages of their own have no layout to show them on, though the entry is still there.
    expect(
      failedExportLayout(
        { ok: false, ...r },
        run(s, { type: 'collection.update', collectionId: 'posts', pages: { detail: false, archive: false } } as EditOperation)
      )
    ).toBeNull();
    // The layout's failure is no page's, whatever page now has the address.
    expect(failedExportPage({ ok: false, ...r, message: `x (${post.route})` }, { ...s.pages, pg_x: page('X', post.route) })).toBeNull();
    // A post since removed is not shown by another, and a removed collection leads nowhere.
    expect(
      failedExportLayout({ ok: false, ...r }, run(s, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_aaaa2' } as EditOperation))
    ).toBeNull();
    expect(failedExportLayout({ ok: false, layout: { collectionId: 'gone', entryId: 'en_aaaa2' } }, s)).toBeNull();
    expect(failedExportLayout({ ok: true, ...r }, s)).toBeNull();
  });

  it('opens a collection’s index layout only while it has one to open', () => {
    const s = blog();
    const target = { ok: false, layout: { collectionId: 'posts', archive: true as const } };
    expect(failedExportLayout(target, s)).toBeNull();
    const designed = run(s, { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation);
    expect(failedExportLayout(target, designed)).toEqual({ collectionId: 'posts', archive: true, label: 'Posts index layout' });
    expect(
      failedExportLayout(target, run(designed, { type: 'collection.update', collectionId: 'posts', name: 'Journal' } as EditOperation))
        ?.label
    ).toBe('Journal index layout');
    // An index turned off keeps its layout, with nowhere to show it.
    expect(
      failedExportLayout(
        target,
        run(designed, { type: 'collection.update', collectionId: 'posts', pages: { detail: true, archive: false } } as EditOperation)
      )
    ).toBeNull();
  });
});

describe('what an export says of its browser check (#1890)', () => {
  const page = (route: string, detail = 'the export ran out of time to open it') => ({ route, title: route, detail });
  const check = (unchecked: number, failed = 0, more: Partial<ExportBrowserCheck> = {}): ExportBrowserCheck => ({
    id: 'a',
    total: 600,
    basePath: '',
    unchecked: Array.from({ length: unchecked }, (_, i) => page(`/posts/${i}/`)),
    failed: Array.from({ length: failed }, (_, i) => page(`/broken/${i}/`, 'it shows “Error 500” in place of its content')),
    ...more
  });

  it('says how many pages went unchecked apart from what was delivered, and never "Nothing to fix" over them', () => {
    expect(browserCheckHeadline(check(271))).toBe(
      'Browser check incomplete: 271 of 600 pages weren’t confirmed to show their content in a browser. The files were delivered.'
    );
    expect(browserCheckHeadline(check(1))).toBe(
      'Browser check incomplete: 1 of 600 pages wasn’t confirmed to show its content in a browser. The files were delivered.'
    );
    expect(browserCheckHeadline(check(1, 0, { total: 1 }))).toBe(
      'Browser check incomplete: the page wasn’t confirmed to show its content in a browser. The files were delivered.'
    );
    expect(nothingToFix({ ok: true, warnings: [], browserCheck: check(1) })).toBe(false);
    expect(nothingToFix({ ok: true, warnings: [], browserCheck: check(0, 1) })).toBe(false);
    expect(nothingToFix({ ok: true, warnings: [], browserCheck: check(0, 2) })).toBe(false);
    expect(nothingToFix({ ok: true, warnings: [], browserCheck: check(0) })).toBe(true);
  });

  it('puts pages found showing an error page first, and says when every page is checked', () => {
    expect(browserCheckHeadline(check(0, 1))).toBe(
      '/broken/0/ shows an error page in a browser, so visitors would see it. Fix it, then export again.'
    );
    // One page is named by its title and address, under the base path, so the author knows what to fix.
    expect(
      browserCheckHeadline(check(0, 0, { basePath: '/studio', failed: [{ route: '/pricing/', title: 'Pricing', detail: 'x' }] }))
    ).toBe('Pricing (/studio/pricing/) shows an error page in a browser, so visitors would see it. Fix it, then export again.');
    expect(browserCheckHeadline(check(3, 2))).toBe(
      '2 pages show an error page in a browser, so visitors would see it. Fix them, then export again. 3 pages still haven’t been checked.'
    );
    expect(browserCheckHeadline(check(0))).toBe('All 600 pages have now been checked in a browser.');
    expect(browserCheckHeadline(check(0, 0, { total: 1 }))).toBe('The page has now been checked in a browser.');
    expect(browserCheckHeadline(check(1, 2))).toBe(
      '2 pages show an error page in a browser, so visitors would see it. Fix them, then export again. 1 page still hasn’t been checked.'
    );
  });

  it('copies each unchecked page’s address under the base path, one a line', () => {
    expect(uncheckedAddresses(check(2, 1, { basePath: '/studio' }))).toBe('/studio/posts/0/\n/studio/posts/1/');
    expect(uncheckedAddresses(check(2))).toBe('/posts/0/\n/posts/1/');
  });

  it('says how to check them by hand where there is no preview', () => {
    expect(browserCheckByHand(check(1), 'folder')).toBe(
      'Serve the folder from a web server, then open the page’s path after the server’s address in a browser to check that it shows its content.'
    );
    expect(browserCheckByHand(check(2, 0, { basePath: '/studio' }), 'zip')).toBe(
      'Unzip the file, serve the unzipped folder from a web server at /studio/, then open each page’s path after the server’s address in a browser to check that it shows its content.'
    );
    expect(browserCheckByHand(check(2, 0, { nodeServer: true }), 'zip')).toBe(
      'Unzip the file, start the server as its README.md says, then open each page’s path after the server’s address in a browser to check that it shows its content.'
    );
    expect(browserCheckByHand(check(2, 0, { nodeServer: true, basePath: '/studio' }), 'folder')).toBe(
      'Start the server as its README.md says, then open each page’s path after the server’s address in a browser to check that it shows its content.'
    );
  });
});

describe('what the complete editable project carries beyond the website (#2140)', () => {
  const record = (id: string, extra: object = {}) => ({
    id,
    name: id,
    file: `static/assets/${id}-1a2b3c4d.jpg`,
    mime: 'image/jpeg',
    bytes: 1,
    hash: 'h',
    kind: 'image' as const,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra
  });
  const project = () => {
    const start = createStarterState('blank', 'Studio', false);
    const { state } = applyOperations(start, [
      { type: 'page.create', pageId: 'pg_a', title: 'Plans' },
      { type: 'page.update', pageId: 'pg_a', draft: true },
      { type: 'page.create', pageId: 'pg_b', title: 'More plans' },
      { type: 'page.update', pageId: 'pg_b', draft: true },
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_live', title: 'Out', publishedAt: '2026-01-01', draft: false },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_soon', title: 'Soon', publishedAt: '2026-01-02', draft: true }
    ]);
    state.assets.assets = {
      a_used: record('a_used', {
        edit: {
          rotate: 90,
          source: { file: 'static/assets/used-0a0b0c0d.jpg', mime: 'image/jpeg', bytes: 1, hash: 'h', width: 1, height: 1 }
        }
      }),
      a_spare: record('a_spare'),
      a_font: record('a_font', { kind: 'font', mime: 'font/woff2' })
    } as ProjectState['assets']['assets'];
    return state;
  };

  it('counts drafts, unused library files and kept originals, and says nothing when there are none', () => {
    expect(editableExtrasText(project(), { a_used: 2 })).toBe(
      'Also includes 2 draft pages, 1 draft entry, 1 unused library file and the original of 1 cropped or rotated image.'
    );
    // Uses not counted yet say nothing of unused files; a font is never counted as unused.
    expect(editableExtrasText(project(), undefined)).toBe(
      'Also includes 2 draft pages, 1 draft entry and the original of 1 cropped or rotated image.'
    );
    expect(editableExtrasText(createStarterState('blank', 'Studio', false), {})).toBeNull();
  });
});
