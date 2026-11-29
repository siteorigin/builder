/**
 * Draft pages in a client review (#1848): the author can choose a draft page to show the client, among the website's
 * pages and marked as a draft, and the review is built as the site with that draft published, for the review alone.
 * A draft at an address the website answers with a page of its own is not offered: one address shows one page.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { liveRedirects, publishedState } from '@generator/index';
import { publicationPlan } from '@generator/checks';
import { reviewChoices, reviewDraftsAsked, reviewPages, reviewState } from '@shared/review-edition';

function site() {
  let state = createStarterState('business', 'Bookshop', false);
  state = applyOperations(state, [
    { type: 'page.create', pageId: 'pg_secret', title: 'Secret plans' },
    { type: 'page.update', pageId: 'pg_secret', draft: true },
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'Opening day', publishedAt: '2026-11-01', draft: false, body: ['Hello.'] },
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
    const review = reviewState(state, live, ['pg_secret', home, 'pg_gone']);
    expect([...review.shown]).toEqual(['pg_secret']);
    expect(review.state.pages.pg_secret.draft).toBe(false);
    // A draft not chosen stays one.
    expect(review.state.pages.pg_other.draft).toBe(true);
    expect(reviewPages(publishedState(review.state)).map((p) => p.route)).not.toContain('/other-plans/');
    // The project's own state is left as it was.
    expect(state.pages.pg_secret.draft).toBe(true);
    expect(reviewPages(publishedState(review.state), review.shown).find((p) => p.route === '/secret-plans/')).toEqual({ route: '/secret-plans/', title: 'Secret plans', draft: true });
    // None asked for: the site as it is.
    expect(reviewState(state, live, []).state).toBe(state);
  });

  it('does not offer a draft at the address of a collection’s archive, which the website shows there', () => {
    const state = site();
    const archive = reviewPages(publishedState(state)).at(-1)!.route;
    // Told apart from the archive's address however it is spelled.
    state.pages.pg_secret = { ...state.pages.pg_secret, route: archive.toUpperCase() };
    const live = publishedState(state);
    expect(reviewChoices(state, live).filter((c) => c.route === archive)).toEqual([reviewPages(live).at(-1)]);
    expect(reviewState(state, live, ['pg_secret']).shown.size).toBe(0);
  });

  it('shows a draft at an old address kept working there in place of the old address, as publishing it would', () => {
    const state = site();
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!.id;
    state.site.redirects = [{ from: '/secret-plans/', pageId: about }];
    const live = publishedState(state);
    expect(liveRedirects(live).map((r) => r.from)).toContain('/secret-plans/');
    expect(reviewChoices(state, live).some((c) => c.pageId === 'pg_secret')).toBe(true);
    const review = publishedState(reviewState(state, live, ['pg_secret']).state);
    expect(liveRedirects(review).map((r) => r.from)).not.toContain('/secret-plans/');
    expect(reviewPages(review).map((p) => p.route)).toContain('/secret-plans/');
  });

  it('leads a link to a chosen draft there, and still stops over one to a draft not chosen', () => {
    const state = site();
    const about = Object.values(state.pages).find((p) => p.route === '/about/')!.id;
    state.pages[about] = { ...state.pages[about], draft: true };
    const live = publishedState(state);
    expect(publicationPlan(reviewState(state, live, ['pg_secret']).state).draftLinks.length).toBeGreaterThan(0);
    expect(publicationPlan(reviewState(state, live, [about]).state).draftLinks).toEqual([]);
  });

  it('takes the drafts asked for by their page IDs', () => {
    expect(reviewDraftsAsked(undefined)).toEqual([]);
    expect(reviewDraftsAsked(['a', 'a', 'b'])).toEqual(['a', 'b']);
    expect(reviewDraftsAsked('a')).toEqual({ error: 'Each draft must be given by its page’s ID.' });
    expect(reviewDraftsAsked([''])).toEqual({ error: 'Each draft must be given by its page’s ID.' });
  });
});
