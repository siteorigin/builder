/**
 * Draft pages in a client review (#1848): the author can choose a draft page to show the client, among the website's
 * pages and marked as a draft, and the review is built as the site with that draft published, for the review alone.
 * A draft at an address the website answers with a page of its own is not offered: one address shows one page.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { liveRedirects } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import { publicationPlan } from '@generator/checks';
import { reviewChoices, reviewDraftsAsked, reviewPages, reviewState } from '@shared/review-edition';

/** Draft pages and draft entries asked for. */
const pages = (...ids: string[]) => ({ pages: ids, entries: [] as string[] });
const entries = (...ids: string[]) => ({ pages: [] as string[], entries: ids });

function site() {
  let state = createStarterState('business', 'Bookshop', false);
  state = applyOperations(state, [
    { type: 'page.create', pageId: 'pg_secret', title: 'Secret plans' },
    { type: 'page.update', pageId: 'pg_secret', draft: true },
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_one',
      title: 'Opening day',
      publishedAt: '2026-11-01',
      draft: false,
      body: ['Hello.']
    },
    { type: 'page.create', pageId: 'pg_other', title: 'Other plans' },
    { type: 'page.update', pageId: 'pg_other', draft: true }
  ]).state;
  // Secret plans stands among the published pages, not after them.
  const order = state.site.pageOrder.filter((id) => id !== 'pg_secret');
  order.splice(1, 0, 'pg_secret');
  state.site.pageOrder = order;
  return state;
}

describe('choosing pages for a review (#1848)', () => {
  it('offers each draft page among the published pages, in the site’s order, marked as a draft with its page', () => {
    const state = site();
    const live = publishedState(state);
    const choices = reviewChoices(state, live);
    const published = reviewPages(live);
    // Every page the website has, in its order, and the draft where it stands among the site's pages.
    expect(choices.filter((c) => !c.draft)).toEqual(published);
    const at = state.site.pageOrder.indexOf('pg_secret');
    expect(at).toBe(1);
    expect(choices[at]).toEqual({ route: '/secret-plans/', title: 'Secret plans', draft: true, pageId: 'pg_secret' });
    expect(choices[at + 1]).toEqual(published[1]);
    // The entries and archives still come after the pages.
    expect(choices.slice(-2).map((c) => c.route)).toEqual(published.slice(-2).map((p) => p.route));
  });

  it('shows the chosen drafts published for the review alone, and only drafts a review can show', () => {
    const state = site();
    const live = publishedState(state);
    const home = state.site.homePageId;
    const review = reviewState(state, live, pages('pg_secret', home, 'pg_gone'));
    expect([...review.shown.pages]).toEqual(['pg_secret']);
    expect(review.state.pages.pg_secret.draft).toBe(false);
    // A draft not chosen stays one.
    expect(review.state.pages.pg_other.draft).toBe(true);
    expect(reviewPages(publishedState(review.state)).map((p) => p.route)).not.toContain('/other-plans/');
    // The project's own state is left as it was.
    expect(state.pages.pg_secret.draft).toBe(true);
    expect(reviewPages(publishedState(review.state), review.shown).find((p) => p.route === '/secret-plans/')).toEqual({
      route: '/secret-plans/',
      title: 'Secret plans',
      draft: true
    });
    // None asked for: the site as it is.
    expect(reviewState(state, live, pages()).state).toBe(state);
  });

  it('does not offer a draft at the address of a collection’s archive, which the website shows there', () => {
    const state = site();
    const archive = reviewPages(publishedState(state)).at(-1)!.route;
    // Told apart from the archive's address however it is spelled.
    state.pages.pg_secret = { ...state.pages.pg_secret, route: archive.toUpperCase() };
    const live = publishedState(state);
    expect(reviewChoices(state, live).filter((c) => c.route === archive)).toEqual([reviewPages(live).at(-1)]);
    expect(reviewState(state, live, pages('pg_secret')).shown.pages.size).toBe(0);
  });

  it('shows a draft at an old address kept working there in place of the old address, as publishing it would', () => {
    const state = site();
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!.id;
    state.site.redirects = [{ from: '/secret-plans/', pageId: about }];
    const live = publishedState(state);
    expect(liveRedirects(live).map((r) => r.from)).toContain('/secret-plans/');
    expect(reviewChoices(state, live).some((c) => c.pageId === 'pg_secret')).toBe(true);
    const review = publishedState(reviewState(state, live, pages('pg_secret')).state);
    expect(liveRedirects(review).map((r) => r.from)).not.toContain('/secret-plans/');
    expect(reviewPages(review).map((p) => p.route)).toContain('/secret-plans/');
  });

  it('leads a link to a chosen draft there, and still stops over one to a draft not chosen', () => {
    const state = site();
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!.id;
    state.pages[about] = { ...state.pages[about], draft: true };
    const live = publishedState(state);
    expect(publicationPlan(reviewState(state, live, pages('pg_secret')).state).draftLinks.length).toBeGreaterThan(0);
    expect(publicationPlan(reviewState(state, live, pages(about)).state).draftLinks).toEqual([]);
  });

  it('takes the drafts asked for by their page and entry IDs', () => {
    expect(reviewDraftsAsked(undefined, undefined)).toEqual({ pages: [], entries: [] });
    expect(reviewDraftsAsked(['a', 'a', 'b'], ['c', 'c'])).toEqual({ pages: ['a', 'b'], entries: ['c'] });
    expect(reviewDraftsAsked('a', undefined)).toEqual({ error: 'Each draft must be given by its page’s ID.' });
    expect(reviewDraftsAsked([''], undefined)).toEqual({ error: 'Each draft must be given by its page’s ID.' });
    expect(reviewDraftsAsked(undefined, 'a')).toEqual({ error: 'Each draft entry must be given by its ID.' });
    expect(reviewDraftsAsked(undefined, [42])).toEqual({ error: 'Each draft entry must be given by its ID.' });
  });
});

describe('choosing draft collection entries for a review (#2327)', () => {
  /** The bookshop with two draft posts beside its published one: one newer than it (listed first), one older. */
  function posts() {
    return applyOperations(site(), [
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', termId: 'notices', label: 'Notices' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_next',
        title: 'Summer hours',
        publishedAt: '2026-12-01',
        terms: { categories: ['notices'] },
        body: ['Soon.']
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_old',
        title: 'Before we opened',
        publishedAt: '2026-10-01',
        draft: true,
        body: ['Then.']
      }
    ]).state;
  }

  it('offers each draft entry among the published entries, in the site’s order, marked as a draft with its entry', () => {
    const state = posts();
    // A draft as every import leaves it, and one with no flag at all.
    delete (state.collections.posts.entries.en_old as { draft?: boolean }).draft;
    const live = publishedState(state);
    const choices = reviewChoices(state, live);
    const at = choices.findIndex((c) => c.entryId === 'en_next');
    expect(choices.slice(at, at + 3)).toEqual([
      { route: '/blog/summer-hours/', title: 'Summer hours', draft: true, entryId: 'en_next' },
      { route: '/blog/opening-day/', title: 'Opening day' },
      { route: '/blog/before-we-opened/', title: 'Before we opened', draft: true, entryId: 'en_old' }
    ]);
    // Everything the website has is still offered once, in its order.
    expect(choices.filter((c) => !c.draft)).toEqual(reviewPages(live));
  });

  it('shows the chosen entries published for the review alone, as publishing them would, with their dates as written', () => {
    const state = posts();
    const before = structuredClone(state);
    const review = reviewState(state, publishedState(state), entries('en_next', 'en_one', 'en_gone'));
    expect([...review.shown.entries]).toEqual(['en_next']);
    const published = applyOperations(state, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_next', draft: false }]).state;
    // The same website as publishing it, its listings and category archive included.
    expect(generateProject(publishedState(review.state), { instrument: false })).toEqual(
      generateProject(publishedState(published), { instrument: false })
    );
    const shown = reviewPages(publishedState(review.state), review.shown);
    expect(shown.find((p) => p.route === '/blog/summer-hours/')).toEqual({
      route: '/blog/summer-hours/',
      title: 'Summer hours',
      draft: true
    });
    expect(shown.find((p) => p.route === '/blog/opening-day/')).toEqual({ route: '/blog/opening-day/', title: 'Opening day' });
    // One not chosen stays out, and the project's own state is left as it was.
    expect(shown.map((p) => p.route)).not.toContain('/blog/before-we-opened/');
    expect(state).toEqual(before);
  });

  it('leads a link to a chosen draft entry there, and still stops over one to a draft entry not chosen', () => {
    const state = applyOperations(posts(), [
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_one', body: ['See [summer hours](/blog/summer-hours/).'] }
    ]).state;
    state.site.baseUrl = 'https://books.example';
    const live = publishedState(state);
    expect(publicationPlan(reviewState(state, live, entries('en_old')).state).draftLinks.map((l) => l.entryId)).toEqual(['en_next']);
    expect(publicationPlan(reviewState(state, live, entries('en_next')).state).draftLinks).toEqual([]);
  });

  it('keeps a page and an entry of the same ID apart', () => {
    const state = posts();
    state.collections.posts.entries.pg_secret = { ...state.collections.posts.entries.en_next, id: 'pg_secret' };
    delete state.collections.posts.entries.en_next;
    const live = publishedState(state);
    const page = reviewState(state, live, pages('pg_secret'));
    expect([page.shown.pages.has('pg_secret'), page.shown.entries.size, page.state.collections.posts.entries.pg_secret.draft]).toEqual([
      true,
      0,
      true
    ]);
    const entry = reviewState(state, live, entries('pg_secret'));
    expect([entry.shown.pages.size, entry.state.pages.pg_secret.draft, entry.state.collections.posts.entries.pg_secret.draft]).toEqual([
      0,
      true,
      false
    ]);
  });

  it('does not offer a draft entry at an address the website or another draft has, and never takes a published entry’s', () => {
    const state = posts();
    const all = state.collections.posts.entries;
    // A newer draft at the published post's address comes first in the project's order.
    all.en_next = { ...all.en_next, slug: 'opening-day' };
    const live = publishedState(state);
    const choices = reviewChoices(state, live);
    expect(choices.filter((c) => c.route === '/blog/opening-day/')).toEqual([{ route: '/blog/opening-day/', title: 'Opening day' }]);
    expect(reviewState(state, live, entries('en_next')).shown.entries.size).toBe(0);
    // Nor does it move the published rows: a post dated between the two stays ahead of the one whose address it shares.
    all.en_mid = { ...all.en_one, id: 'en_mid', slug: 'halfway', title: 'Halfway', publishedAt: '2026-11-15' };
    expect(reviewChoices(state, publishedState(state)).filter((c) => !c.draft)).toEqual(reviewPages(publishedState(state)));
    delete all.en_mid;
    // Of two drafts at one address, the one the site gives it to.
    all.en_next = { ...all.en_next, slug: 'before-we-opened' };
    expect(
      reviewChoices(state, publishedState(state))
        .filter((c) => c.route === '/blog/before-we-opened/')
        .map((c) => c.entryId)
    ).toEqual(['en_next']);
    expect(reviewState(state, publishedState(state), entries('en_old')).shown.entries.size).toBe(0);
  });

  it('still offers a published entry at the address a draft page holds', () => {
    const state = posts();
    state.pages.pg_secret = { ...state.pages.pg_secret, route: '/blog/opening-day/' };
    expect(reviewChoices(state, publishedState(state)).filter((c) => c.route === '/blog/opening-day/' && !c.draft)).toEqual([
      { route: '/blog/opening-day/', title: 'Opening day' }
    ]);
  });

  it('offers no entry of a collection without entry pages', () => {
    const state = posts();
    state.collections.posts.settings = { ...state.collections.posts.settings, pages: { detail: false, archive: false } };
    const live = publishedState(state);
    expect(reviewChoices(state, live).filter((c) => c.entryId)).toEqual([]);
    expect(reviewState(state, live, entries('en_next')).shown.entries.size).toBe(0);
  });
});
