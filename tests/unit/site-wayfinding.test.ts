/**
 * Wayfinding on a nested site (#1935): the trail from Home a page shows its visitors (intro.page's breadcrumb) is the
 * one its BreadcrumbList gives search engines, handed down by the generated document with or without a public URL;
 * and the shared header's search link leads to the page that runs the site's search, which the generator finds.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { SeoSubject } from '@shared/seo';
import { createSeoResolver } from '@generator/seo-metadata';
import { buildSeoGraph } from '@generator/seo-graph';
import { BREADCRUMB_CONTEXT, documentTrail, searchPageRoute } from '@generator/structured-data';
import { generateEntry, generateIsolatedInstance, generatePage, generateVisitorTextJs } from '@generator/index';
import type { InstanceNode } from '@shared/types';
import { run, seoSite } from './fixtures/seo-site';

const SPRING: SeoSubject = { kind: 'entry', collectionId: 'posts', entryId: 'en_spring' };

/** A site with Systems and Flight control under it, each opening with a Page introduction. */
function nested(): { state: ProjectState; home: string } {
  const { state, home } = seoSite();
  const s = run(
    state,
    { type: 'page.create', pageId: 'pg_systems', title: 'Systems', route: '/systems/' },
    { type: 'page.create', pageId: 'pg_flight', title: 'Flight control', route: '/systems/flight-control/' },
    { type: 'node.insert', owner: { kind: 'page', id: 'pg_systems' }, componentId: 'intro.page', index: 0, props: { showBreadcrumbs: true } },
    { type: 'node.insert', owner: { kind: 'page', id: 'pg_flight' }, componentId: 'intro.page', index: 0, props: { showBreadcrumbs: true } },
    { type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'intro.page', index: 0, props: { showBreadcrumbs: true } }
  );
  return { state: s, home };
}

/** The BreadcrumbList the document's graph gives search engines, as names and addresses. */
function graphTrail(s: ProjectState, subject: SeoSubject) {
  const g = buildSeoGraph(s, createSeoResolver(s), subject)!;
  const list = g['@graph'].find((n) => n['@type'] === 'BreadcrumbList')!.itemListElement as Array<{ name: string; item: string }>;
  return list.map((step) => [step.name, step.item]);
}

const withoutPublicUrl = (s: ProjectState) => run(s, { type: 'site.update', baseUrl: '' });

describe('the trail a page shows its visitors', () => {
  it('names the same steps as the page’s BreadcrumbList, at the site’s own addresses', () => {
    const { state } = nested();
    const shown = documentTrail(state, { kind: 'page', pageId: 'pg_flight' });
    expect(shown).toEqual([
      { name: 'Home', route: '/' },
      { name: 'Systems', route: '/systems/' },
      { name: 'Flight control', route: '/systems/flight-control/' }
    ]);
    expect(graphTrail(state, { kind: 'page', pageId: 'pg_flight' })).toEqual(shown.map((step) => [step.name, `https://example.com/studio${step.route}`]));
    // Every page above, nearest last, however the pages are ordered on the site.
    const deep = run(state, { type: 'page.create', pageId: 'pg_auto', title: 'Autopilot', route: '/systems/flight-control/autopilot/' }, { type: 'page.reorder', pageIds: ['pg_auto', 'pg_flight', ...state.site.pageOrder.filter((id) => id !== 'pg_flight')] });
    const steps = documentTrail(deep, { kind: 'page', pageId: 'pg_auto' });
    expect(steps).toEqual([
      { name: 'Home', route: '/' },
      { name: 'Systems', route: '/systems/' },
      { name: 'Flight control', route: '/systems/flight-control/' },
      { name: 'Autopilot', route: '/systems/flight-control/autopilot/' }
    ]);
    expect(graphTrail(deep, { kind: 'page', pageId: 'pg_auto' })).toEqual(steps.map((step) => [step.name, `https://example.com/studio${step.route}`]));
    // An entry goes through its collection's index, as its BreadcrumbList does.
    const post = documentTrail(state, SPRING);
    expect(post.map((step) => step.route)).toEqual(['/', '/blog/', '/blog/spring-pottery-classes/']);
    expect(graphTrail(state, SPRING)).toEqual(post.map((step) => [step.name, `https://example.com/studio${step.route}`]));
  });

  it('works without a public URL, where the page has no structured data at all', () => {
    const s = withoutPublicUrl(nested().state);
    expect(buildSeoGraph(s, createSeoResolver(s), { kind: 'page', pageId: 'pg_flight' })).toBeNull();
    expect(documentTrail(s, { kind: 'page', pageId: 'pg_flight' }).map((step) => step.route)).toEqual(['/', '/systems/', '/systems/flight-control/']);
  });

  it('heads a page in another language with the Home page in that language, even without a public URL', () => {
    const { state, home } = nested();
    const s = withoutPublicUrl(
      run(
        state,
        { type: 'page.create', pageId: 'pg_fr', title: 'Accueil', route: '/fr/' },
        { type: 'page.update', pageId: 'pg_fr', language: 'fr', linkTranslationTo: home },
        { type: 'page.create', pageId: 'pg_fr_vol', title: 'Vol', route: '/fr/vol/' },
        { type: 'page.update', pageId: 'pg_fr_vol', language: 'fr' }
      )
    );
    expect(documentTrail(s, { kind: 'page', pageId: 'pg_fr_vol' })).toEqual([
      { name: 'Accueil', route: '/fr/' },
      { name: 'Vol', route: '/fr/vol/' }
    ]);
  });

  it('is empty on Home, and on a translated Home, which have nowhere above them', () => {
    const { state, home } = nested();
    expect(documentTrail(state, { kind: 'page', pageId: home })).toEqual([]);
    const s = run(state, { type: 'page.create', pageId: 'pg_fr', title: 'Accueil', route: '/fr/' }, { type: 'page.update', pageId: 'pg_fr', language: 'fr', linkTranslationTo: home });
    expect(documentTrail(s, { kind: 'page', pageId: 'pg_fr' })).toEqual([]);
  });

  it('leaves a draft page above out, as its BreadcrumbList does, and still shows a draft page’s own trail in the editor', () => {
    const s = run(nested().state, { type: 'page.update', pageId: 'pg_systems', draft: true });
    expect(documentTrail(s, { kind: 'page', pageId: 'pg_flight' }).map((step) => step.route)).toEqual(['/', '/systems/flight-control/']);
    const drafted = run(nested().state, { type: 'page.update', pageId: 'pg_flight', draft: true });
    expect(documentTrail(drafted, { kind: 'page', pageId: 'pg_flight' }).map((step) => step.route)).toEqual(['/', '/systems/', '/systems/flight-control/']);
  });

  it('is handed down by the page that shows a breadcrumb, and by no other', () => {
    const { state, home } = nested();
    const hands = (source: string) => source.includes(`so_setContext(${JSON.stringify(BREADCRUMB_CONTEXT)}`);
    const flight = generatePage(state, state.pages.pg_flight, {});
    expect(hands(flight)).toBe(true);
    expect(flight).toContain(`import { setContext as so_setContext } from 'svelte';`);
    expect(flight).toContain(`so_setContext("siteorigin:breadcrumb", [{"name":"Home","route":"/"},{"name":"Systems","route":"/systems/"},{"name":"Flight control","route":"/systems/flight-control/"}]);`);
    // Home has no trail to hand down; Services shows no Page introduction.
    expect(hands(generatePage(state, state.pages[home], {}))).toBe(false);
    expect(hands(generatePage(state, state.pages.pg_services, {}))).toBe(false);
    // A Page introduction with its breadcrumb switched off needs no trail; one whose switch a design or state sets may.
    const off = run(state, { type: 'instance.setProp', owner: { kind: 'page', id: 'pg_flight' }, nodeId: state.pages.pg_flight.rootIds[0], prop: 'showBreadcrumbs', value: false });
    expect(hands(generatePage(off, off.pages.pg_flight, {}))).toBe(false);
    const bound = structuredClone(state);
    (bound.pages.pg_flight.nodes[bound.pages.pg_flight.rootIds[0]] as InstanceNode).props.showBreadcrumbs = { $state: 'crumbs' } as never;
    expect(hands(generatePage(bound, bound.pages.pg_flight, {}))).toBe(true);
    // A title that could end the script is written safely.
    const risky = run(state, { type: 'page.update', pageId: 'pg_systems', title: 'Systems </script><b>' });
    expect(generatePage(risky, risky.pages.pg_flight, {})).toContain('"Systems \\u003c/script>\\u003cb>"');
  });

  it('is handed down by an entry whose template shows a breadcrumb', () => {
    const { state } = nested();
    const plain = generateEntry(state, 'posts', 'en_spring');
    expect(plain).not.toContain('so_setContext');
    const template = state.collections.posts.settings.template;
    expect(template).toBeTruthy();
    const s = run(state, { type: 'node.insert', owner: { kind: 'template', id: 'posts' }, componentId: 'intro.page', index: 0, props: { showBreadcrumbs: true } });
    expect(generateEntry(s, 'posts', 'en_spring')).toContain(`so_setContext("siteorigin:breadcrumb", [{"name":"Home","route":"/"},{"name":"Posts","route":"/blog/"},{"name":"Spring pottery classes","route":"/blog/spring-pottery-classes/"}]);`);
  });

  it('is handed to a placement shown on its own, as Component Studio shows a placement of the page', () => {
    const { state } = nested();
    const node = state.pages.pg_flight.nodes[state.pages.pg_flight.rootIds[0]] as InstanceNode;
    const placed = generateIsolatedInstance(state, 'src/routes/preview/+page.svelte', node, 'page:pg_flight', 'pg_flight');
    expect(placed).toContain(`so_setContext("siteorigin:breadcrumb", [{"name":"Home","route":"/"},{"name":"Systems","route":"/systems/"},{"name":"Flight control","route":"/systems/flight-control/"}]);`);
    // A sample with no page to stand on shows none.
    expect(generateIsolatedInstance(state, 'src/routes/preview/+page.svelte', node, 'page:pg_flight')).not.toContain('so_setContext');
  });
});

describe('the header’s search link', () => {
  it('leads nowhere until a page of the site shows a Site search, and then to that page, with or without a public URL', () => {
    const { state } = nested();
    expect(searchPageRoute(state)).toBeNull();
    expect(generateVisitorTextJs(state)).toContain('const SEARCH = null;');
    const s = run(state, { type: 'page.create', pageId: 'pg_search', title: 'Search', route: '/search/' }, { type: 'node.insert', owner: { kind: 'page', id: 'pg_search' }, componentId: 'site.search', index: 0 });
    expect(searchPageRoute(s)).toBe('/search/');
    expect(searchPageRoute(withoutPublicUrl(s))).toBe('/search/');
    expect(generateVisitorTextJs(withoutPublicUrl(s))).toContain('const SEARCH = "/search/";');
    expect(generateVisitorTextJs(s)).toContain('export function visitorSearch()');
  });

  it('prefers a search page search engines may list, as the website’s SearchAction does, and leaves out a draft one', () => {
    const { state } = nested();
    const s = run(
      state,
      { type: 'page.create', pageId: 'pg_find', title: 'Find', route: '/find/' },
      { type: 'node.insert', owner: { kind: 'page', id: 'pg_find' }, componentId: 'site.search', index: 0 },
      { type: 'page.update', pageId: 'pg_find', noindex: true },
      { type: 'page.create', pageId: 'pg_search', title: 'Search', route: '/search/' },
      { type: 'node.insert', owner: { kind: 'page', id: 'pg_search' }, componentId: 'site.search', index: 0 }
    );
    expect(searchPageRoute(s)).toBe('/search/');
    expect(searchPageRoute(run(s, { type: 'page.update', pageId: 'pg_search', draft: true }))).toBe('/find/');
    expect(searchPageRoute(run(s, { type: 'page.update', pageId: 'pg_search', draft: true }, { type: 'page.update', pageId: 'pg_find', draft: true }))).toBeNull();
  });

  it('passes over a search no visitor sees, hidden at every screen size, for one they can use', () => {
    const { state } = nested();
    const s = structuredClone(
      run(
        state,
        { type: 'page.create', pageId: 'pg_find', title: 'Find', route: '/find/' },
        { type: 'node.insert', owner: { kind: 'page', id: 'pg_find' }, componentId: 'site.search', index: 0 },
        { type: 'page.create', pageId: 'pg_search', title: 'Search', route: '/search/' },
        { type: 'node.insert', owner: { kind: 'page', id: 'pg_search' }, componentId: 'site.search', index: 0 }
      )
    );
    expect(searchPageRoute(s)).toBe('/find/');
    (s.pages.pg_find.nodes[s.pages.pg_find.rootIds[0]] as InstanceNode).overrides = { root: { base: { hidden: true } } } as never;
    expect(searchPageRoute(s)).toBe('/search/');
  });
});
