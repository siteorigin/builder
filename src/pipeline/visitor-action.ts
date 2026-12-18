/**
 * The main thing a visitor does on a new site (#5878): send the owner a message from a contact form, or sign up from a
 * signup form. Get started offers a short route to make it work: the goal (asked when the site has both kinds of form),
 * every place the website shows a form of that kind, shared parts and collection layouts included, whether each can
 * send and where to, and how far the owner has got, from connected through a practice send in Preview, exported files
 * and a published site, to the owner's own word that a real one reached them. Nothing here sends anything.
 */
import { archivePages } from '@shared/archives';
import { siteEntries } from '@shared/collections';
import {
  FORM_SERVICES,
  formNoun,
  isExampleEndpoint,
  formUnsendable,
  NEWSLETTER_PROVIDERS,
  newsletterDestination
} from '@shared/form-contract';
import type { ExportedForms, FirstStepsOutcome, VisitorActionRecord, VisitorGoal, VisitorPrints } from '@shared/first-steps';
import type { HostingFormPage } from '@shared/hosting';
import { pagesShowing } from '@shared/page-shell';
import type { OwnerRef, ProjectState } from '@shared/types';
import { publishedState } from '@engine/published-state';
import { formPageAt, hostInSentence, pagesRunsForms, sendsNowhereOn, serviceOf, websiteForms, type WebsiteForm } from './website-forms';

/** The goals in the order they are offered: a message to the owner first, as a first publish's next steps test it. */
export const VISITOR_GOALS: readonly VisitorGoal[] = ['contact', 'signup'];

/** The kind of goal a form serves: a sign-up from a signup form, a message from any other. */
export const goalOf = (f: Pick<WebsiteForm, 'def'>): VisitorGoal => (formNoun(f.def) === 'signup form' ? 'signup' : 'contact');

/** The form setting a place's way there opens: the one that fixes why it can't send, else its connection. */
export type VisitorSetting = 'connection' | 'service' | 'turnstile' | 'fieldKeys' | 'fieldChoices';

/**
 * One place the website shows a form of the goal, sending to one destination: a page, the shared header or footer, or
 * a collection's layout. A placement whose design holds forms sending to two destinations is two places.
 */
export interface VisitorPlace {
  /** The tree and the node there that holds the form, as Project health leads to it. */
  owner: OwnerRef;
  nodeId: string;
  /** Whether that node is the form itself, whose settings open; else a component whose design holds it. */
  direct: boolean;
  /** The page's title, Header or Footer, or the layout's name. */
  label: string;
  /** How many of the website's pages show it: one for a page, more for a shared part or a layout. */
  pages: number;
  /** Whether it is shared by several pages: the header, the footer, or a collection's layout. */
  shared: boolean;
  /** A page a visitor opens to reach it, when the website has one. */
  at: { title: string; route: string } | null;
  /** Why visitors can't send it yet, in a few words, or null once they can. */
  problem: string | null;
  /** The setting that fixes the problem, or connects the form. */
  setting: VisitorSetting;
  /** Where it sends, in a few words, so a place kept apart on purpose (another list, another inbox) is seen as such. */
  destination: string;
  /** Its goal and destination as a fingerprint: provider and the settings that say where to. What a test confirms. */
  print: string;
}

/** How far the owner has got with the goal, from the furthest that holds. */
export type VisitorStage =
  /** The site shows both kinds of form, and the owner hasn't chosen which matters most. */
  | 'choose'
  /** A place can't send yet. */
  | 'setup'
  /** Every place can send; nothing tried yet. */
  | 'ready'
  /** A practice send in Preview, which never leaves the editor. */
  | 'rehearsed'
  /** The website's files exported, but without the goal's forms as they are now: export again first (#6859). */
  | 'unexported'
  /** The website's files exported: they still have to be put on a host. */
  | 'exported'
  /** Pushed to a Git repository: a host still has to build it. */
  | 'pushed'
  /** The live site sends where the forms did when it was last published, not where they send now: publish first. */
  | 'unpublished'
  /** Live at a host whose check after publishing failed: a test waits for the site to answer. */
  | 'unverified'
  /** Live: a real test is the owner's to send and to confirm. */
  | 'live'
  /** The owner said a real one reached them, through every destination the goal's forms have now. */
  | 'confirmed'
  /** The owner confirmed one, but where it sends changed since: a fresh test is due. */
  | 'changed';

/** The route as it stands. */
export interface VisitorRoute {
  /** The kinds of form the website shows, in VISITOR_GOALS order. */
  goals: VisitorGoal[];
  /** The goal the route follows: the owner's choice, or the only kind there is. Null to choose, or with no form. */
  goal: VisitorGoal | null;
  places: VisitorPlace[];
  /** The goal's destinations as one fingerprint: what the live site is compared with. '' with no goal. */
  print: string;
  stage: VisitorStage;
}

/** The host the project publishes to, as the editor last heard from it. */
export interface VisitorHost {
  provider: string;
  /** The live site's address, once published there. */
  url?: string;
  /** What the check at the host found after the last publish, when it didn't pass. */
  checkFailed?: string;
}

/** The kinds of form the published website shows. */
export function visitorGoals(state: ProjectState): VisitorGoal[] {
  const kinds = new Set(websiteForms(publishedState(state)).map(goalOf));
  return VISITOR_GOALS.filter((g) => kinds.has(g));
}

const trimmed = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** An address as the route names it: its host and path. */
function addressWords(address: string): string {
  const u = new URL(address);
  return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
}

/** Where a form sends, as a fingerprint and in words: its service or newsletter provider and what says where to. */
function destinationOf(f: WebsiteForm, goal: VisitorGoal): { print: string; words: string } {
  const provider = serviceOf(f);
  const newsletter = NEWSLETTER_PROVIDERS.get(provider);
  if (newsletter) {
    const made = newsletterDestination(f.def, f.props);
    const form = made?.destination.mode === 'provider-form' ? made.destination.form : undefined;
    // A provider's own form is the same one however its code was pasted.
    const values = form
      ? [form.kind, form.url, ...Object.values(form.data ?? {})]
      : newsletter.settings.map((s) => trimmed(f.props[s.prop]));
    // A form set up by pasted code is named by what was read from it or by its address, never by the code.
    const named = form?.data
      ? Object.entries(form.data).map(([what, id]) => `${what} ${id}`)
      : form
        ? [addressWords(form.url)]
        : (made?.texts.filter(Boolean) ?? []);
    return {
      print: JSON.stringify([goal, newsletter.id, ...values]),
      words: named.length ? `${newsletter.label}, ${named.join(', ')}` : newsletter.label
    };
  }
  const service = typeof provider === 'string' && Object.hasOwn(FORM_SERVICES, provider) ? FORM_SERVICES[provider] : undefined;
  const typed = service ? trimmed(f.props[service.prop]) : '';
  // The example address is nowhere to send, so it is never named as the destination.
  const value = provider === 'endpoint' && isExampleEndpoint(typed) ? '' : typed;
  const print = JSON.stringify([goal, typeof provider === 'string' ? provider : '', value]);
  if (provider === 'endpoint') {
    try {
      return { print, words: addressWords(value) };
    } catch {
      return { print, words: 'A form endpoint' };
    }
  }
  // A Web3Forms key is public by design: its last characters tell two inboxes apart.
  if (provider === 'web3forms') return { print, words: value ? `Web3Forms, key ending ${value.slice(-4)}` : 'Web3Forms' };
  if (provider === 'netlify') return { print, words: value ? `Netlify Forms, “${value}”` : 'Netlify Forms' };
  if (provider === 'builtin') return { print, words: value ? `The site’s own server, “${value}”` : 'The site’s own server' };
  return { print, words: 'No form service' };
}

/**
 * Why a form can't send, in the route's few words, and the setting that fixes it: as its own `ready` reads it, or as
 * its host can't take it (its choice of service, as Publish's note leads there).
 */
function problemOf(f: WebsiteForm, live: ProjectState, provider: string | null): { problem: string | null; setting: VisitorSetting } {
  if (provider && sendsNowhereOn(f, provider, live.site)) {
    const host = hostInSentence(provider);
    return {
      problem:
        serviceOf(f) === 'builtin'
          ? `The built-in form handler needs a server, and this site publishes to ${host} as a static site`
          : `Netlify Forms can’t receive messages on ${host}`,
      setting: 'service'
    };
  }
  const why = formUnsendable(f.def, f.props, { ...live.site, pagesForms: !!provider && pagesRunsForms(provider, live.site) });
  if (!why) return { problem: null, setting: 'connection' };
  if (why.startsWith('it is not connected')) return { problem: 'Not connected yet', setting: 'connection' };
  const setting: VisitorSetting = why.startsWith('it asks for a file')
    ? 'service'
    : why.includes('Turnstile')
      ? 'turnstile'
      : why.includes('same name')
        ? 'fieldKeys'
        : why.includes('no choices')
          ? 'fieldChoices'
          : 'connection';
  const words = why.replace(/^it /, '');
  return { problem: `${words[0].toUpperCase()}${words.slice(1)}`, setting };
}

/** How many of the website's pages show a tree: the pages that show a shared part, a layout's entries, an archive's pages. */
function pagesOf(live: ProjectState, owner: OwnerRef, nodeId: string, entries: ReturnType<typeof siteEntries>): number {
  if (owner.kind === 'shell') return pagesShowing(live, owner.id as 'header' | 'footer', nodeId).length + entries.length;
  if (owner.kind === 'template') return entries.filter((e) => e.collection.settings.id === owner.id).length;
  if (owner.kind === 'archive') return archivePages(live).filter((a) => a.collectionId === owner.id).length;
  return 1;
}

/**
 * Every place the published website shows a form of `goal`, in the website's order, each once for each destination
 * however many times it renders there (a list's rows, a design placed twice), and not ready while any of those can't
 * send. `provider` is the host the project publishes to, whose limits a form's service has to meet.
 */
export function visitorPlaces(state: ProjectState, goal: VisitorGoal, provider: string | null = null): VisitorPlace[] {
  const live = publishedState(state);
  const entries = siteEntries(live);
  const byPlace = new Map<string, VisitorPlace>();
  for (const f of websiteForms(live)) {
    if (goalOf(f) !== goal) continue;
    const { print, words } = destinationOf(f, goal);
    const at = JSON.stringify([f.owner.kind, f.owner.id, f.nodeId, print]);
    const { problem, setting } = problemOf(f, live, provider);
    const was = byPlace.get(at);
    // One of its rows or copies that can't send is the place's problem.
    if (was) {
      if (!was.problem && problem) Object.assign(was, { problem, setting });
      continue;
    }
    byPlace.set(at, {
      owner: f.owner,
      nodeId: f.nodeId,
      direct: f.direct,
      label: f.label,
      pages: pagesOf(live, f.owner, f.nodeId, entries),
      shared: f.owner.kind !== 'page',
      at: f.at,
      problem,
      setting,
      destination: words,
      print
    });
  }
  return [...byPlace.values()];
}

/** Where each of the goal's places sends, as one fingerprint, the same in any order. */
export function visitorPrint(goal: VisitorGoal, places: readonly VisitorPlace[]): string {
  return JSON.stringify([goal, ...[...new Set(places.map((p) => `${p.owner.kind}:${p.owner.id}:${p.nodeId}:${p.print}`))].sort()]);
}

/** Each goal's destinations as the website has them now (visitorPrint): what the live site has, once it is up to date. */
export function visitorPrints(state: ProjectState, provider: string | null): VisitorPrints {
  return Object.fromEntries(visitorGoals(state).map((g) => [g, visitorPrint(g, visitorPlaces(state, g, provider))]));
}

/** The shared header's or footer's form as a page has it, for what an export shows and where (ExportedForms.reach). */
const reachOf = (p: Pick<VisitorPlace, 'owner' | 'nodeId'>, route = '') => `${p.owner.id}:${p.nodeId}:${route}`;

/**
 * Where the forms in a website export of `state` send (#6859): only of a goal whose every place can send from those
 * files, since one fixed since has to be exported again before it can be tested. `host` is the host they are made for.
 */
export function exportedPrints(state: ProjectState, host?: ExportedForms['host']): ExportedForms {
  const live = publishedState(state);
  const out: ExportedForms = host ? { host } : {};
  const reach = new Set<string>();
  for (const goal of visitorGoals(state)) {
    const places = visitorPlaces(state, goal, host ?? null);
    if (places.some((p) => p.problem)) continue;
    out[goal] = visitorPrint(goal, places);
    for (const p of places) {
      if (p.owner.kind !== 'shell') continue;
      const pages = pagesShowing(live, p.owner.id as 'header' | 'footer', p.nodeId);
      // With no page showing it, it is reached from any entry's; with no entry either, only from an archive.
      const shown = pages.length ? pages : siteEntries(live);
      for (const { route } of shown) reach.add(reachOf(p, route));
      if (!shown.length) reach.add(reachOf(p));
    }
  }
  return reach.size ? { ...out, reach: [...reach] } : out;
}

/** Whether an export has the goal's forms as they are now, each shared one on the page a visitor is sent to for it too. */
const exportHas = (exported: ExportedForms | undefined, goal: VisitorGoal, places: readonly VisitorPlace[], print: string): boolean =>
  exported?.[goal] === print && places.every((p) => p.owner.kind !== 'shell' || !!exported.reach?.includes(reachOf(p, p.at?.route)));

/** The goal the route follows: the owner's choice while the site still shows that kind, else the only kind it shows. */
export function chosenGoal(goals: readonly VisitorGoal[], record: VisitorActionRecord | undefined): VisitorGoal | null {
  if (record?.goal && goals.includes(record.goal)) return record.goal;
  return goals.length === 1 ? goals[0] : null;
}

/** Whether a destination's fingerprint is one of the goal's (destinationOf puts the goal first). */
const ofGoal = (print: string, goal: VisitorGoal) => print.startsWith(`[${JSON.stringify(goal)},`);

/** The goal's destinations no real test was confirmed for, in the order of their places. */
export function untested(places: readonly VisitorPlace[], record: VisitorActionRecord | undefined): string[] {
  const confirmed = record?.confirmed ?? {};
  return [...new Set(places.map((p) => p.print))].filter((print) => !Object.hasOwn(confirmed, print));
}

/**
 * How far the owner has got: choosing and setting up first, since nothing else can work before; then whether the live
 * site, or with none the files last exported (`exported`, by goal), sends where the forms do now, since a test there
 * would otherwise test somewhere else; then the owner's own word,
 * for every destination the forms have; then how far the site got, from the furthest.
 */
export function visitorStage(
  route: Pick<VisitorRoute, 'goal' | 'places' | 'print'>,
  record: VisitorActionRecord | undefined,
  outcome: FirstStepsOutcome | undefined,
  host: VisitorHost | null,
  exported: ExportedForms | undefined
): VisitorStage {
  const { goal, places } = route;
  if (!goal) return 'choose';
  if (!places.length || places.some((p) => p.problem)) return 'setup';
  if (host?.url && record?.live?.[goal] !== route.print) return 'unpublished';
  if (outcome === 'exported' && !host?.url && !exportHas(exported, goal, places, route.print)) return 'unexported';
  const left = untested(places, record);
  if (!left.length) return 'confirmed';
  const now = new Set(places.map((p) => p.print));
  if (Object.keys(record?.confirmed ?? {}).some((print) => ofGoal(print, goal) && !now.has(print))) return 'changed';
  if (host?.url && host.checkFailed) return 'unverified';
  if (outcome === 'live' || host?.url) return 'live';
  if (outcome === 'pushed') return 'pushed';
  if (outcome === 'exported') return 'exported';
  return record?.rehearsed === route.print ? 'rehearsed' : 'ready';
}

/** The route for the project as it is now. */
export function visitorRoute(
  state: ProjectState,
  record: VisitorActionRecord | undefined,
  outcome: FirstStepsOutcome | undefined,
  host: VisitorHost | null,
  exported: ExportedForms | undefined
): VisitorRoute {
  const goals = visitorGoals(state);
  const goal = chosenGoal(goals, record);
  // Files exported for a host are put there, until the site is live somewhere.
  const provider = (outcome === 'exported' && !host?.url ? exported?.host : undefined) ?? host?.provider ?? null;
  const places = goal ? visitorPlaces(state, goal, provider) : [];
  const print = goal ? visitorPrint(goal, places) : '';
  return { goals, goal, places, print, stage: visitorStage({ goal, places, print }, record, outcome, host, exported) };
}

/** Whether every place of the goal can send: what ticks the step. */
export const visitorSetUp = (stage: VisitorStage): boolean => stage !== 'choose' && stage !== 'setup';

/** Whether the owner can say a real one arrived now: set up, and the live site, or the exported files, send where the forms do. */
export const visitorConfirmable = (stage: VisitorStage): boolean =>
  visitorSetUp(stage) && stage !== 'unpublished' && stage !== 'unexported';

/** A live page to send a real one from, and the destination a test from it confirms. */
export interface VisitorLivePage extends HostingFormPage {
  print: string;
}

/**
 * The live page to send a real one from, on the site at `url`: the first place that can send and that a visitor opens,
 * preferring one whose destination no test was confirmed for yet; the live site's own address when that is it. Null with
 * no such place.
 */
export function visitorLivePage(
  goal: VisitorGoal,
  places: readonly VisitorPlace[],
  url: string,
  site: ProjectState['site'],
  record?: VisitorActionRecord
): VisitorLivePage | null {
  const open = places.filter((p) => !p.problem && p.at);
  const left = new Set(untested(places, record));
  const place = open.find((p) => left.has(p.print)) ?? open[0];
  if (!place?.at) return null;
  const page = formPageAt({ form: goal, ...place.at }, url, site) ?? { form: goal, title: place.at.title, url };
  return { ...page, print: place.print };
}

/** Where Preview is: a page, or a collection's layout (its archive's with `archive`). */
export type PreviewAt = { pageId: string } | { collectionId: string; archive?: boolean };

/** Whether Preview at `at` shows a place: its page, a shared part the page shows (every entry's page shows both), its layout. */
export function placeShownAt(state: ProjectState, p: Pick<VisitorPlace, 'owner' | 'nodeId'>, at: PreviewAt): boolean {
  if ('pageId' in at) {
    if (p.owner.kind === 'page') return p.owner.id === at.pageId;
    if (p.owner.kind !== 'shell') return false;
    return pagesShowing(publishedState(state), p.owner.id as 'header' | 'footer', p.nodeId).some((page) => page.id === at.pageId);
  }
  if (p.owner.kind === 'shell') return true;
  return p.owner.id === at.collectionId && p.owner.kind === (at.archive ? 'archive' : 'template');
}

/**
 * The goal a practice send in Preview at `at` rehearsed: the one whose form the preview shows. Null when it shows none
 * of the goal's, or a form of the other goal too, since the send can't be told apart.
 */
export function practisedGoal(state: ProjectState, goal: VisitorGoal, at: PreviewAt, provider: string | null): VisitorGoal | null {
  const shows = (g: VisitorGoal) => visitorPlaces(state, g, provider).some((p) => placeShownAt(state, p, at));
  if (!shows(goal)) return null;
  return VISITOR_GOALS.some((g) => g !== goal && shows(g)) ? null : goal;
}

/**
 * Where a practice send of the goal's form can be made: the first page that shows one, else a layout's first entry,
 * else (a shared part's form) wherever Preview is. Null to stay.
 */
export function practiceAt(
  state: ProjectState,
  places: readonly VisitorPlace[]
): { pageId: string } | { collectionId: string; entryId: string } | null {
  const page = places.find((p) => p.owner.kind === 'page' && Object.hasOwn(state.pages, p.owner.id));
  if (page) return { pageId: page.owner.id };
  const live = publishedState(state);
  for (const p of places) {
    if (p.owner.kind !== 'template') continue;
    const entry = siteEntries(live).find((e) => e.collection.settings.id === p.owner.id);
    if (entry) return { collectionId: p.owner.id, entryId: entry.entry.id };
  }
  return null;
}
