/**
 * Get started's route to a new site's main visitor action (#5878): a quote request reaching a plumber, a reader
 * subscribing to a newsletter. Each workflow runs against fake services (example addresses and usernames, nothing
 * sent): the goal chosen where a site has both kinds of form, every place the form appears (shared parts and a
 * collection's layout included) flagged until it can send, and the stages from setup through a practice send, an
 * offline export and an unverified deployment to the owner's own word, which a change of destination takes back.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, EnumProp, NodeTree, ProjectState } from '@shared/types';
import { NEWSLETTER_FORM_IMPORT, NEWSLETTER_IMPORT, NEWSLETTER_PROVIDERS } from '@shared/form-contract';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { installComponent, makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import {
  chosenGoal,
  practiceAt,
  practisedGoal,
  untested,
  exportedPrints,
  visitorConfirmable,
  visitorGoals,
  visitorLivePage,
  visitorPlaces,
  visitorPrint,
  visitorPrints,
  visitorRoute,
  visitorSetUp,
  visitorStage,
  type VisitorHost
} from '@pipeline/visitor-action';
import {
  type ExportedForms,
  firstStepsDone,
  firstStepsFolded,
  firstStepsStart,
  readFirstSteps,
  type FirstStepsRecord,
  type VisitorActionRecord
} from '@shared/first-steps';
import { checkIpcArgs } from '@shared/ipc-contract';
import { shownFirstSteps } from '../../src/renderer/src/lib/first-steps-shown';

const QUOTES = { provider: 'endpoint', endpoint: 'https://forms.example.com/f/quotes' };
const ENQUIRIES = { provider: 'web3forms', accessKey: '0b6c1d2e-3f40-4a5b-8c9d-0e1f2a3b4c5d' };
const list = (username: string) => ({ provider: 'buttondown', buttondownUsername: username });
const LIVE = 'https://useful-on-fridays.example.net/';

function place(s: ProjectState, tree: NodeTree, component: 'contact.form' | 'block.signup', props: Record<string, unknown> = {}) {
  const def = s.components[installComponent(s, component)];
  const node = makeInstance(def, props);
  tree.nodes[node.id] = node;
  tree.rootIds.push(node.id);
  return node;
}

/** Harbour Plumbing: pages of its own, and a quote form on its Quote page with no service yet. */
function plumbing(props: Record<string, unknown> = {}) {
  const s = applyOperations(createStarterState('blank', 'Harbour Plumbing', false), [
    { type: 'page.create', pageId: 'pg_services', title: 'Services', route: '/services/' },
    { type: 'page.create', pageId: 'pg_areas', title: 'Areas', route: '/areas/' },
    { type: 'page.create', pageId: 'pg_quote', title: 'Quote', route: '/quote/' }
  ]).state;
  const form = place(s, s.pages.pg_quote, 'contact.form', props);
  return { s, form };
}

/**
 * The Signup form as a version offering the newsletter providers would be: its menu lists them, it has their settings,
 * and its code reads the newsletter runtime.
 */
function offering(def: ComponentDefinition): ComponentDefinition {
  const menu = def.properties.provider as EnumProp;
  const providers = NEWSLETTER_PROVIDERS.providers;
  return {
    ...def,
    source: `${NEWSLETTER_IMPORT}\n${NEWSLETTER_FORM_IMPORT}\n${def.source ?? ''}`,
    properties: {
      ...def.properties,
      provider: { ...menu, options: [...menu.options, ...providers.map((p) => ({ value: p.id, label: p.label }))] },
      ...Object.fromEntries(
        providers.flatMap((p) => p.settings.map((s) => [s.prop, { type: 'string' as const, label: s.label, default: '' }]))
      )
    }
  };
}

/**
 * Useful on Fridays: signup forms on Home and Subscribe and in the Editions layout, which six editions show, and a
 * contact form on Contact for the writer's own inbox.
 */
function newsletter() {
  const s = applyOperations(createStarterState('blank', 'Useful on Fridays', false), [
    { type: 'page.create', pageId: 'pg_subscribe', title: 'Subscribe', route: '/subscribe/' },
    { type: 'page.create', pageId: 'pg_contact', title: 'Contact', route: '/contact/' },
    { type: 'collection.create', collectionId: 'editions', name: 'Editions' },
    ...[1, 2, 3, 4, 5, 6].map((n) => ({
      type: 'entry.create' as const,
      collectionId: 'editions',
      entryId: `en_edition${n}`,
      title: `Edition ${n}`,
      draft: false
    }))
  ]).state;
  const home = place(s, s.pages[s.site.homePageId], 'block.signup');
  const subscribe = place(s, s.pages.pg_subscribe, 'block.signup');
  const layout = place(s, s.collections.editions.settings.template!, 'block.signup');
  const contact = place(s, s.pages.pg_contact, 'contact.form');
  s.components[home.definitionId] = offering(s.components[home.definitionId]);
  return { s, home, subscribe, layout, contact };
}

const record = (s: ProjectState, extra: Partial<FirstStepsRecord> = {}): FirstStepsRecord => ({
  start: firstStepsStart(
    s,
    (findTheme(s.site.themeId)?.tokens ?? []).filter((t) => t.group === 'color').map((t) => t.id),
    {}
  ),
  ...extra
});
/** The stage, with the website last exported (when it was) as it is now unless `exported` says otherwise. */
const stageOf = (
  s: ProjectState,
  r: FirstStepsRecord,
  host: VisitorHost | null = null,
  exported: ExportedForms | undefined = exportedPrints(s)
) => visitorRoute(s, r.visitor, r.outcome, host, exported).stage;

/** Live at a host, up to date with the project: the live site has each goal's destinations as they are now. */
const upToDate = (s: ProjectState, extra: Partial<VisitorActionRecord> = {}): VisitorActionRecord => ({
  live: visitorPrints(s, 'netlify'),
  ...extra
});
const HOST = { provider: 'netlify', url: 'https://harbour-plumbing.example.net/' };
const at = '2026-12-14T09:00:00.000Z';

describe('the plumber’s quote form (#5878)', () => {
  it('takes the place of Add a page, so a site that came with its pages isn’t asked for another', () => {
    const { s } = plumbing();
    expect(visitorGoals(s)).toEqual(['contact']);
    expect(shownFirstSteps(s, false, 'offer')).toEqual(['heading', 'style', 'visitors', 'preview', 'publish']);
    // Put away, it leaves no page to add in its place: the kit came with its pages.
    expect(shownFirstSteps(s, false, 'dismissed')).toEqual(['heading', 'style', 'preview', 'publish']);
    // A site with no form keeps the page step.
    const bare = createStarterState('blank', 'Harbour Plumbing', false);
    expect(visitorGoals(bare)).toEqual([]);
    expect(shownFirstSteps(bare, false, null)).toEqual(['heading', 'style', 'page', 'preview', 'publish']);
    // Content mode keeps where a form sends, which is the site's setup: the route isn't offered there.
    expect(shownFirstSteps({ ...s, manifest: { ...s.manifest, editingMode: 'content' } }, true, 'offer')).not.toContain('visitors');
  });

  it('flags the form until it can send, and ticks the step once it can', () => {
    const { s, form } = plumbing();
    const r = record(s);
    const route = visitorRoute(s, r.visitor, r.outcome, null, undefined);
    expect(route.goal).toBe('contact');
    expect(route.places).toEqual([
      expect.objectContaining({
        owner: { kind: 'page', id: 'pg_quote' },
        nodeId: form.id,
        direct: true,
        label: 'Quote',
        pages: 1,
        shared: false,
        problem: 'Not connected yet',
        setting: 'connection'
      })
    ]);
    expect(route.stage).toBe('setup');
    expect(firstStepsDone(s, r, visitorSetUp(route.stage)).visitors).toBe(false);

    form.props = { ...form.props, ...QUOTES };
    const now = visitorRoute(s, r.visitor, r.outcome, null, undefined);
    expect(now.places[0]).toMatchObject({ problem: null, destination: 'forms.example.com/f/quotes' });
    expect(now.stage).toBe('ready');
    expect(firstStepsDone(s, r, visitorSetUp(now.stage)).visitors).toBe(true);
  });

  it('keeps a form on the example address unfinished, and names no destination for it (#6861)', () => {
    const { s, form } = plumbing({ provider: 'endpoint', endpoint: 'https://formspree.io/f/abc123' });
    const r = record(s);
    const [place] = visitorRoute(s, r.visitor, r.outcome, null, undefined).places;
    expect(place).toMatchObject({ problem: 'Not connected yet', destination: 'A form endpoint' });
    expect(stageOf(s, r)).toBe('setup');
    // It is the same destination as no address at all.
    const { print } = visitorRoute(s, undefined, undefined, null, undefined);
    form.props.endpoint = '';
    expect(visitorRoute(s, undefined, undefined, null, undefined).print).toBe(print);
  });

  it('flags a form whose service can’t take messages on the host, leading to its choice of service', () => {
    const { s } = plumbing({ provider: 'netlify', formName: 'quotes' });
    expect(visitorPlaces(s, 'contact', 'netlify')[0].problem).toBeNull();
    expect(visitorPlaces(s, 'contact', 'cloudflare')[0]).toMatchObject({
      problem: 'Netlify Forms can’t receive messages on Cloudflare',
      setting: 'service'
    });
    expect(stageOf(s, record(s), { provider: 'cloudflare' })).toBe('setup');
  });

  it('tells a practice send, exported files, an unverified deployment and the owner’s word apart', () => {
    const { s, form } = plumbing(QUOTES);
    const r = record(s);
    const route = visitorRoute(s, undefined, undefined, null, undefined);
    const [dest] = untested(route.places, undefined);
    expect(stageOf(s, r)).toBe('ready');
    expect(stageOf(s, { ...r, visitor: { rehearsed: route.print } })).toBe('rehearsed');
    // An offline export: the files exist, nothing is live, nothing has reached anyone.
    expect(stageOf(s, { ...r, visitor: { rehearsed: route.print }, online: true, outcome: 'exported' })).toBe('exported');
    expect(stageOf(s, { ...r, online: true, outcome: 'pushed' })).toBe('pushed');
    // Live at the host, but its check after publishing failed: a test waits for the site to answer.
    const unverified = { ...HOST, checkFailed: 'The live site answered HTTP 500 at /.' };
    expect(stageOf(s, { ...r, visitor: upToDate(s) }, unverified)).toBe('unverified');
    expect(stageOf(s, { ...r, visitor: upToDate(s), online: true, outcome: 'live' }, HOST)).toBe('live');
    // The owner's word that a quote request arrived, for the endpoint as it is.
    const confirmed = upToDate(s, { confirmed: { [dest]: at } });
    expect(stageOf(s, { ...r, visitor: confirmed, outcome: 'live' }, unverified)).toBe('confirmed');
    // Sending somewhere else: the live site still sends to the old endpoint until it is published, and no test is taken.
    form.props = { ...form.props, endpoint: 'https://forms.example.com/f/new-quotes' };
    expect(stageOf(s, { ...r, visitor: confirmed, outcome: 'live' }, HOST)).toBe('unpublished');
    expect(visitorConfirmable('unpublished')).toBe(false);
    // Published: a fresh check is asked for. The editor never sends one itself.
    expect(stageOf(s, { ...r, visitor: { ...confirmed, live: visitorPrints(s, 'netlify') }, outcome: 'live' }, HOST)).toBe('changed');
    expect(visitorConfirmable('changed')).toBe(true);
    // A site on the owner's own hosting, exported: the old confirmation is for another endpoint too.
    expect(stageOf(s, { ...r, visitor: confirmed, outcome: 'exported' })).toBe('changed');
    expect(stageOf(s, { ...r, visitor: { rehearsed: route.print } })).toBe('ready');
  });

  it('asks for a publish before a test while the live site sends elsewhere, or was never seen up to date', () => {
    const { s } = plumbing(QUOTES);
    expect(stageOf(s, record(s, { outcome: 'live' }), HOST)).toBe('unpublished');
    expect(stageOf(s, record(s, { outcome: 'live', visitor: upToDate(s) }), HOST)).toBe('live');
    // A host bound but never published to: nothing live to compare.
    expect(stageOf(s, record(s), { provider: 'netlify' })).toBe('ready');
  });

  it('asks for another export before a test while the files last exported lack the form, or send it elsewhere (#6859)', () => {
    const { s, form } = plumbing(QUOTES);
    const exported = record(s, { online: true, outcome: 'exported' });
    const before = structuredClone(s);
    delete before.pages.pg_quote.nodes[form.id];
    before.pages.pg_quote.rootIds = before.pages.pg_quote.rootIds.filter((id) => id !== form.id);
    // Exported before the form was added: those files have none to test, and no arrival can be recorded.
    expect(exportedPrints(before)).toEqual({});
    expect(stageOf(s, exported, null, exportedPrints(before))).toBe('unexported');
    expect(visitorSetUp('unexported')).toBe(true);
    expect(visitorConfirmable('unexported')).toBe(false);

    // Exported while it couldn't send, to the same place: the fix isn't in those files either.
    const broken = structuredClone(s);
    broken.pages.pg_quote.nodes[form.id] = { ...form, props: { ...form.props, turnstileSiteKey: 'not a key' } };
    expect(visitorPlaces(broken, 'contact')[0].problem).not.toBeNull();
    expect(visitorPrints(broken, null)).toEqual(visitorPrints(s, null));
    expect(exportedPrints(broken)).toEqual({});
    expect(stageOf(s, exported, null, exportedPrints(broken))).toBe('unexported');

    // Exported again: to upload and test. An edit to the page's words changes nothing about where the form sends.
    const files = exportedPrints(s);
    expect(stageOf(s, exported, null, files)).toBe('exported');
    s.pages.pg_quote.title = 'Ask for a quote';
    form.props = { ...form.props, heading: 'Tell us about the job' };
    expect(stageOf(s, exported, null, files)).toBe('exported');

    // Its destination changed: the files still send to the old one, whose confirmation is kept but isn't the new one's.
    const [quotes] = untested(visitorPlaces(s, 'contact'), undefined);
    const tested = { ...exported, visitor: { confirmed: { [quotes]: at } } };
    expect(stageOf(s, tested, null, files)).toBe('confirmed');
    form.props = { ...form.props, endpoint: 'https://forms.example.com/f/book' };
    expect(stageOf(s, tested, null, files)).toBe('unexported');
    expect(stageOf(s, tested, null, exportedPrints(s))).toBe('changed');
    // Put back, the files are right again. A live site is compared with what was published, whatever was exported.
    form.props = { ...form.props, endpoint: QUOTES.endpoint };
    expect(stageOf(s, tested, null, files)).toBe('confirmed');
    expect(stageOf(s, { ...exported, visitor: upToDate(s) }, HOST, {})).toBe('live');
  });

  it('asks for another export for a form added where a confirmed one sends, and for each goal on its own (#6859)', () => {
    const { s } = plumbing(QUOTES);
    const [quotes] = untested(visitorPlaces(s, 'contact'), undefined);
    const tested = record(s, { online: true, outcome: 'exported', visitor: { goal: 'contact', confirmed: { [quotes]: at } } });
    const files = exportedPrints(s);
    place(s, s.pages.pg_services, 'contact.form', QUOTES);
    expect(untested(visitorPlaces(s, 'contact'), tested.visitor)).toEqual([]);
    expect(stageOf(s, tested, null, files)).toBe('unexported');
    const again = exportedPrints(s);
    expect(stageOf(s, tested, null, again)).toBe('confirmed');
    // A signup form that isn't in the files leaves the contact form's route as it was.
    place(s, s.pages.pg_areas, 'block.signup', { provider: 'endpoint', endpoint: 'https://forms.example.com/f/list' });
    expect(visitorPlaces(s, 'signup').map((p) => p.problem)).toEqual([null]);
    expect(stageOf(s, tested, null, again)).toBe('confirmed');
    const signup = { ...tested, visitor: { ...tested.visitor, goal: 'signup' as const } };
    expect(stageOf(s, signup, null, again)).toBe('unexported');
    expect(stageOf(s, signup)).toBe('exported');
  });

  it.each(['header', 'footer'] as const)(
    'asks for another export once the %s’s form is sent to from a page the files don’t show it on (#6859)',
    (part) => {
      const { s, form } = plumbing();
      delete s.pages.pg_quote.nodes[form.id];
      s.pages.pg_quote.rootIds = [];
      place(s, s.site.shell[part], 'contact.form', QUOTES);
      const home = s.pages[s.site.homePageId];
      const shows = part === 'header' ? 'showHeader' : 'showFooter';
      home[shows] = false;
      const exported = record(s, { online: true, outcome: 'exported' });
      const files = exportedPrints(s);
      const route = () => visitorPlaces(s, 'contact')[0].at?.route;
      expect(route()).toBe('/services/');
      expect(stageOf(s, exported, null, files)).toBe('exported');
      // Pages put in another order: the files show it on the one now first too.
      s.site.pageOrder = [s.site.homePageId, 'pg_areas', 'pg_services', 'pg_quote'];
      expect(route()).toBe('/areas/');
      expect(stageOf(s, exported, null, files)).toBe('exported');
      home[shows] = true;
      expect(route()).toBe('/');
      expect(stageOf(s, exported, null, files)).toBe('unexported');
      expect(stageOf(s, exported)).toBe('exported');
    }
  );

  it('follows a footer form no page shows to the entries, and to an archive alone (#6859)', () => {
    const { s } = newsletter();
    for (const tree of [s.pages[s.site.homePageId], s.pages.pg_subscribe, s.pages.pg_contact, s.collections.editions.settings.template!]) {
      tree.nodes = {};
      tree.rootIds = [];
    }
    place(s, s.site.shell.footer, 'contact.form', QUOTES);
    const exported = record(s, { online: true, outcome: 'exported' });
    const onPages = exportedPrints(s);
    for (const page of Object.values(s.pages)) page.showFooter = false;
    const files = exportedPrints(s);
    const route = () => visitorPlaces(s, 'contact')[0].at?.route;
    const first = route();
    expect(first).toMatch(/^\/editions\//);
    expect(stageOf(s, exported, null, onPages)).toBe('unexported');
    expect(stageOf(s, exported, null, files)).toBe('exported');
    // The first edition taken down: the next one is in the files too.
    const at = Object.values(s.collections.editions.entries).find((e) => first!.includes(e.slug))!;
    at.draft = true;
    expect(route()).not.toBe(first);
    expect(stageOf(s, exported, null, files)).toBe('exported');
    // None left: only the archive shows it, which is no page these files were known to have it on.
    for (const e of Object.values(s.collections.editions.entries)) e.draft = true;
    expect(route()).toBeUndefined();
    expect(stageOf(s, exported, null, files)).toBe('unexported');
    expect(stageOf(s, exported)).toBe('exported');
  });

  it('takes exported files’ forms as the host they were made for can (#6859)', () => {
    const { s } = plumbing({ provider: 'netlify', formName: 'quotes' });
    const exported = record(s, { online: true, outcome: 'exported' });
    expect(exportedPrints(s, 'cloudflare')).toEqual({ host: 'cloudflare' });
    // Exporting again wouldn't help: the form has no service that works there.
    expect(stageOf(s, exported, null, exportedPrints(s, 'cloudflare'))).toBe('setup');
    expect(stageOf(s, exported)).toBe('exported');
    // One place that can't send keeps the whole goal out of the files' record.
    expect(exportedPrints(s).contact).toBeTruthy();
    const unset = place(s, s.pages.pg_areas, 'contact.form');
    expect(exportedPrints(s)).toEqual({});
    unset.props = { ...unset.props, ...QUOTES };
    expect(exportedPrints(s).contact).toBeTruthy();
  });

  it('links to the live page the form is on, and to the live site itself for a form on its home page', () => {
    const { s } = plumbing(QUOTES);
    const places = visitorPlaces(s, 'contact');
    expect(visitorLivePage('contact', places, HOST.url, s.site)).toEqual({
      form: 'contact',
      title: 'Quote',
      url: 'https://harbour-plumbing.example.net/quote/',
      print: places[0].print
    });
    const home = createStarterState('blank', 'Harbour Plumbing', false);
    place(home, home.pages[home.site.homePageId], 'contact.form', QUOTES);
    expect(visitorLivePage('contact', visitorPlaces(home, 'contact'), HOST.url, home.site)).toMatchObject({
      title: home.pages[home.site.homePageId].title,
      url: HOST.url
    });
    // No place that can send: no page to test from.
    const { s: unset } = plumbing();
    expect(visitorLivePage('contact', visitorPlaces(unset, 'contact'), HOST.url, unset.site)).toBeNull();
  });
});

describe('the newsletter writer’s signup forms (#5878)', () => {
  it('asks which goal matters when the site has both kinds of form', () => {
    const { s } = newsletter();
    expect(visitorGoals(s)).toEqual(['contact', 'signup']);
    expect(chosenGoal(['contact', 'signup'], undefined)).toBeNull();
    expect(stageOf(s, record(s))).toBe('choose');
    expect(chosenGoal(['contact', 'signup'], { goal: 'signup' })).toBe('signup');
    // A goal whose form has gone from the site falls back to the one kind left.
    expect(chosenGoal(['contact'], { goal: 'signup' })).toBe('contact');
  });

  it('shows every place a signup form appears, the shared layout with the pages it reaches, and flags each one not connected', () => {
    const { s, home, subscribe, layout } = newsletter();
    const r = record(s, { visitor: { goal: 'signup' } });
    const route = visitorRoute(s, r.visitor, r.outcome, null, undefined);
    expect(route.places.map((p) => [p.label, p.shared, p.pages, p.problem])).toEqual([
      [s.pages[s.site.homePageId].title, false, 1, 'Not connected yet'],
      ['Subscribe', false, 1, 'Not connected yet'],
      ['Editions layout', true, 6, 'Not connected yet']
    ]);
    expect(route.stage).toBe('setup');

    // An interrupted setup: two places connected, the layout's left for later.
    home.props = { ...home.props, ...list('usefulonfridays') };
    subscribe.props = { ...subscribe.props, ...list('usefulonfridays') };
    const partway = visitorRoute(s, r.visitor, r.outcome, null, undefined);
    expect(partway.places.map((p) => p.problem)).toEqual([null, null, 'Not connected yet']);
    expect(partway.stage).toBe('setup');
    // Reopening the project reads the choice back as it was kept, and the route picks up where it stopped.
    const reopened = readFirstSteps(JSON.parse(JSON.stringify(r)))!;
    expect(reopened.visitor).toEqual({ goal: 'signup' });
    expect(stageOf(s, reopened)).toBe('setup');

    layout.props = { ...layout.props, ...list('usefulonfridays') };
    const done = visitorRoute(s, reopened.visitor, reopened.outcome, null, undefined);
    expect(done.stage).toBe('ready');
    expect(done.places.every((p) => p.destination === 'Buttondown, usefulonfridays')).toBe(true);
  });

  it('respects a separate contact recipient and an intentionally different list, each tested on its own', () => {
    const { s, home, subscribe, layout, contact } = newsletter();
    contact.props = { ...contact.props, ...ENQUIRIES };
    home.props = { ...home.props, ...list('usefulonfridays') };
    subscribe.props = { ...subscribe.props, ...list('usefulonfridays') };
    // The editions go to a list of their own on purpose: connected, not flagged.
    layout.props = { ...layout.props, ...list('fridayeditions') };
    const live = upToDate(s, { goal: 'signup' });
    const signup = visitorRoute(s, live, 'live', HOST, undefined);
    expect(signup.stage).toBe('live');
    const [main, editions] = untested(signup.places, live);
    expect([main, editions].every(Boolean)).toBe(true);
    // The contact form's inbox is no part of the signup route, and the other way round.
    expect(signup.places.some((p) => p.label === 'Contact')).toBe(false);
    const enquiries = visitorRoute(s, { ...live, goal: 'contact' }, 'live', HOST, undefined);
    expect(enquiries.places.map((p) => [p.label, p.destination])).toEqual([['Contact', 'Web3Forms, key ending 4c5d']]);
    expect(enquiries.stage).toBe('live');

    // A sign-up from the Subscribe page reached the main list: the editions' list is still to test, from its own page.
    const one = { ...live, confirmed: { [main]: at } };
    expect(visitorRoute(s, one, 'live', HOST, undefined).stage).toBe('live');
    expect(visitorLivePage('signup', signup.places, LIVE, s.site, one)).toMatchObject({ title: 'Edition 1', print: editions });
    const both = { ...live, confirmed: { [main]: at, [editions]: at } };
    expect(visitorRoute(s, both, 'live', HOST, undefined).stage).toBe('confirmed');
    // Confirming the sign-ups says nothing about the inbox.
    expect(visitorRoute(s, { ...both, goal: 'contact' }, 'live', HOST, undefined).stage).toBe('live');
    // A different inbox for the contact form changes nothing the sign-ups were confirmed for.
    contact.props = { ...contact.props, accessKey: '9e8d7c6b-5a49-4b3c-8d2e-1f0a9b8c7d6e' };
    expect(visitorRoute(s, { ...both, live: visitorPrints(s, 'netlify') }, 'live', HOST, undefined).stage).toBe('confirmed');
    // A new list for the editions does, once it is live.
    layout.props = { ...layout.props, buttondownUsername: 'editions2027' };
    expect(visitorRoute(s, both, 'live', HOST, undefined).stage).toBe('unpublished');
    expect(visitorRoute(s, { ...both, live: visitorPrints(s, 'netlify') }, 'live', HOST, undefined).stage).toBe('changed');
  });

  it('names a MailerLite form by the account and form its snippets give, never by the pasted code (#5777)', () => {
    const { s, home, subscribe, layout } = newsletter();
    const snippets =
      "<script>(function(w,d,e,u,f,l,n){w[f]=w[f]||function(){(w[f].q=w[f].q||[]).push(arguments);},l=d.createElement(e),l.async=1,l.src=u,n=d.getElementsByTagName(e)[0],n.parentNode.insertBefore(l,n);})(window,document,'script','https://assets.mailerlite.com/js/universal.js','ml');ml('account', '1234567');</script>" +
      '<div class="ml-embedded" data-form="a1b2D3"></div>';
    for (const n of [home, subscribe, layout]) n.props = { ...n.props, provider: 'mailerlite', mailerliteForm: snippets };
    const route = visitorRoute(s, upToDate(s, { goal: 'signup' }), 'live', HOST, undefined);
    expect([...new Set(route.places.map((p) => p.destination))]).toEqual(['MailerLite, account 1234567, form a1b2D3']);
    // Pasted again with other line breaks it is the same form; another form is another destination.
    const prints = (typed: string) => {
      for (const n of [home, subscribe, layout]) n.props = { ...n.props, mailerliteForm: typed };
      return visitorPrints(s, 'netlify');
    };
    expect(prints(snippets.replace('<div', '\n\n<div'))).toEqual(prints(snippets));
    expect(prints(snippets.replace('a1b2D3', 'z9y8X7'))).not.toEqual(prints(snippets));
  });

  it('names a provider’s own form by its address, never by the code it was pasted as (#5778)', () => {
    const { s, home, subscribe, layout } = newsletter();
    const id = 'edf41519-9892-48c8-ae15-411e4bd20d5e';
    const code = `<script async src="https://subscribe-forms.beehiiv.com/v3/loader.js" data-beehiiv-form="${id}"></script>`;
    for (const n of [home, subscribe, layout]) n.props = { ...n.props, provider: 'beehiiv', beehiivForm: code };
    const route = visitorRoute(s, upToDate(s, { goal: 'signup' }), 'live', HOST, undefined);
    expect([...new Set(route.places.map((p) => p.destination))]).toEqual([`Beehiiv, subscribe-forms.beehiiv.com/v3/forms/${id}`]);
    // The same form pasted as its address is the same destination, confirmed already; another form is not.
    const confirmed = upToDate(s, { goal: 'signup' });
    for (const n of [home, layout]) n.props = { ...n.props, beehiivForm: `https://subscribe-forms.beehiiv.com/v3/forms/${id}` };
    expect(visitorPrints(s, 'netlify')).toEqual(confirmed.live);
    home.props = { ...home.props, beehiivForm: 'https://harbour-notes.beehiiv.com/subscribe' };
    expect(visitorPrints(s, 'netlify')).not.toEqual(confirmed.live);
  });

  it('opens the Subscribe page on an unverified deployment, before the home page the receipt already opens', () => {
    const { s, home, subscribe, layout } = newsletter();
    for (const n of [home, subscribe, layout]) n.props = { ...n.props, ...list('usefulonfridays') };
    const host = { provider: 'netlify', url: LIVE, checkFailed: 'The live site answered HTTP 500 at /.' };
    const route = visitorRoute(s, upToDate(s, { goal: 'signup' }), undefined, host, undefined);
    expect(route.stage).toBe('unverified');
    expect(visitorLivePage('signup', route.places.slice(1), LIVE, s.site)).toMatchObject({
      form: 'signup',
      title: 'Subscribe',
      url: `${LIVE}subscribe/`
    });
  });

  it('takes a practice send as the goal’s only where Preview shows its form and not the other kind', () => {
    const { s, home, subscribe, layout, contact } = newsletter();
    for (const n of [home, subscribe, layout]) n.props = { ...n.props, ...list('usefulonfridays') };
    contact.props = { ...contact.props, ...ENQUIRIES };
    expect(practisedGoal(s, 'signup', { pageId: 'pg_subscribe' }, null)).toBe('signup');
    expect(practisedGoal(s, 'signup', { collectionId: 'editions' }, null)).toBe('signup');
    // Contact shows only the contact form: no rehearsal of the sign-ups there, nor on an archive with no form.
    expect(practisedGoal(s, 'signup', { pageId: 'pg_contact' }, null)).toBeNull();
    expect(practisedGoal(s, 'signup', { collectionId: 'editions', archive: true }, null)).toBeNull();
    expect(practisedGoal(s, 'contact', { pageId: 'pg_contact' }, null)).toBe('contact');
    // A page with both kinds: the send can't be told apart.
    place(s, s.pages.pg_subscribe, 'contact.form', ENQUIRIES);
    expect(practisedGoal(s, 'signup', { pageId: 'pg_subscribe' }, null)).toBeNull();
  });

  it('practices where the form is: its first page, else a layout’s first entry', () => {
    const { s } = newsletter();
    const places = visitorPlaces(s, 'signup');
    expect(practiceAt(s, places)).toEqual({ pageId: s.site.homePageId });
    expect(
      practiceAt(
        s,
        places.filter((p) => p.owner.kind === 'template')
      )
    ).toEqual({
      collectionId: 'editions',
      entryId: expect.stringMatching(/^en_edition/)
    });
    expect(practiceAt(s, [])).toBeNull();
  });

  it('fingerprints where each place sends, in any order, so two places swapping lists is a change to publish', () => {
    const { s, home, subscribe, layout } = newsletter();
    for (const n of [home, layout]) n.props = { ...n.props, ...list('usefulonfridays') };
    subscribe.props = { ...subscribe.props, ...list('fridayeditions') };
    const places = visitorPlaces(s, 'signup');
    expect(visitorPrint('signup', places)).toBe(visitorPrint('signup', [...places].reverse()));
    expect(visitorPrint('signup', places)).not.toBe(visitorPrint('signup', places.slice(0, 1)));
    expect(visitorPrint('signup', places)).not.toBe(visitorPrint('contact', places));
    // Home and Subscribe swap lists: the same two lists, but the live site's pages send to the other one until published.
    const live = upToDate(s, { goal: 'signup' });
    home.props = { ...home.props, buttondownUsername: 'fridayeditions' };
    subscribe.props = { ...subscribe.props, buttondownUsername: 'usefulonfridays' };
    expect(new Set(visitorPlaces(s, 'signup').map((p) => p.print))).toEqual(new Set(places.map((p) => p.print)));
    expect(visitorRoute(s, live, 'live', HOST, undefined).stage).toBe('unpublished');
  });
});

describe('the route’s record (#5878)', () => {
  it('reads back only what it keeps, and the workspace file’s contract takes it', () => {
    const { s } = plumbing();
    const kept: FirstStepsRecord = {
      ...record(s),
      visitor: {
        goal: 'contact',
        dismissed: true,
        rehearsed: '["contact"]',
        live: { contact: '["contact"]' },
        confirmed: { '["contact","endpoint","x"]': at }
      }
    };
    expect(readFirstSteps(JSON.parse(JSON.stringify(kept)))?.visitor).toEqual(kept.visitor);
    expect(
      readFirstSteps({ ...kept, visitor: { goal: 'quote', dismissed: 'yes', live: { quote: 'x' }, confirmed: { a: 1 } } })?.visitor
    ).toBeUndefined();
    expect(readFirstSteps({ ...kept, visitor: { goal: 'signup', confirmed: [] } })?.visitor).toEqual({ goal: 'signup' });
    expect(checkIpcArgs('project:saveLocalState', [{ firstSteps: kept }, 'w1'])[0]).toEqual({ firstSteps: kept });
    expect(() => checkIpcArgs('project:saveLocalState', [{ firstSteps: { ...kept, visitor: { goal: 'quote' } } }, 'w1'])).toThrow();
  });

  it('keeps the list open while a live test waits for the owner, until the owner folds it', () => {
    const { s } = plumbing(QUOTES);
    const online = record(s, { online: true, outcome: 'live' });
    expect(firstStepsFolded(s, online)).toBe(true);
    expect(firstStepsFolded(s, online, true)).toBe(false);
    expect(firstStepsFolded(s, { ...online, folded: true }, true)).toBe(true);
  });

  it('takes the setup from the route, never from a step ticked by hand', () => {
    const { s } = plumbing(QUOTES);
    const r = record(s);
    expect(visitorSetUp(visitorStage({ goal: 'contact', places: [], print: '' }, undefined, undefined, null, undefined))).toBe(false);
    expect(visitorSetUp(visitorStage({ goal: null, places: [], print: '' }, undefined, undefined, null, undefined))).toBe(false);
    expect(firstStepsDone(s, r).visitors).toBe(false);
  });
});
