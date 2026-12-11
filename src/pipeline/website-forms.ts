/**
 * The forms a published website shows, and what publishing them to a host means for them (#2657): a form whose
 * service can't work on the host the project publishes to is caught before publishing, and once the site is live
 * the author is asked to send a test inquiry from each form that is new or changed since the last publish there.
 */
import type { ExportNote } from '@shared/api';
import { siteEntries } from '@shared/collections';
import { archivePages, isIndexArchive } from '@shared/archives';
import { formNoun, formUnsendable, netlifyFormName, readsFormServices, sendsToBuiltIn, type FormSite } from '@shared/form-contract';
import { runsOnNode } from '@shared/deploy-target';
import { pagesShowing } from '@shared/page-shell';
import { HOSTING_PROVIDER_LABELS, isHostingProvider, type HostingFormPage, type HostingFormTest } from '@shared/hosting';
import { siteMount } from '@shared/public-url';
import { routeUrl } from '@shared/routes';
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import { walkRendered } from '@generator/checks';
import { publishedState } from '@engine/published-state';
import { websiteTrees } from './validate';

/** A contact or signup form the published website shows, once however many times it renders. */
export interface WebsiteForm {
  /** Where it is placed, as Project health's findings lead there: the tree, and its node there that holds the form. */
  owner: OwnerRef;
  nodeId: string;
  /** Whether that node is the form itself, rather than a component whose design holds it. */
  direct: boolean;
  /** The form on the website, the same from one publish to the next while it stays where it is. */
  key: string;
  /** Where it is, as a finding about it starts: the page's title, Header or Footer, or the layout's name. */
  label: string;
  /** A page of the website it is on, to send a test from: its title and address, or the layout's name. */
  page: string;
  /** That page as a visitor opens it, when the website has one: its title and route (#3526). */
  at: { title: string; route: string } | null;
  def: ComponentDefinition;
  /** Its settings as the website has them, defaults included. */
  props: Record<string, unknown>;
}

/** The service a form sends with, as it is exported: its own setting, else the schema's default. */
export function serviceOf(f: Pick<WebsiteForm, 'def' | 'props'>): unknown {
  return f.props.provider ?? f.def.properties.provider?.default;
}

/**
 * The contact and signup forms `live` (a published state, publishedState) shows, in the order of websiteTrees, each
 * found where it renders: on the page, or inside a component's design or a slot it fills.
 */
export function websiteForms(live: ProjectState): WebsiteForm[] {
  const out: WebsiteForm[] = [];
  // How many forms were found at each place so far.
  const found = new Map<string, number>();
  const entries = siteEntries(live);
  for (const { owner, tree, label } of websiteTrees(live)) {
    walkRendered(live, tree, {
      kept: true,
      code: (def, props, reportId, _placement, n, scope) => {
        if (!readsFormServices(def)) return;
        // Its placement, and inside a design the placements and list items it is reached through: two cards placing
        // the same design's form, or two rows of a list, are forms of their own, each with its own settings.
        const within =
          reportId === n.id
            ? ''
            : `/${[...(scope.instances ?? []), n.id].join('>')}${scope.path?.length ? `@${scope.path.join('>')}` : ''}`;
        const at = `${owner.kind}:${owner.id}:${reportId}${within}`;
        // Another form reached at the same place (the rows of a list a design hands on to a form inside it, where the
        // walk keeps no row) is the next one there, in the order the page shows them.
        const before = found.get(at) ?? 0;
        found.set(at, before + 1);
        const key = before ? `${at}#${before}` : at;
        const test = testPage(live, owner, label, entries, reportId);
        out.push({
          owner,
          nodeId: reportId,
          direct: reportId === n.id,
          key,
          label,
          page: test.text,
          at: test.at,
          def,
          props: { ...props }
        });
      }
    });
  }
  return out;
}

/**
 * A page a form in `owner` is on: the page itself, the first that shows the header or footer, an entry of the layout's
 * collection. Said as a sentence names it, and as a visitor opens it.
 */
function testPage(
  live: ProjectState,
  owner: OwnerRef,
  label: string,
  entries: ReturnType<typeof siteEntries>,
  nodeId: string
): { text: string; at: WebsiteForm['at'] } {
  if (owner.kind === 'page') {
    const p = Object.hasOwn(live.pages, owner.id) ? live.pages[owner.id] : undefined;
    return p ? { text: `${p.title} (${p.route})`, at: { title: p.title, route: p.route } } : { text: label, at: null };
  }
  if (owner.kind === 'shell') {
    // A page in the language whose version of the header or footer holds it.
    const p = pagesShowing(live, owner.id as 'header' | 'footer', nodeId)[0];
    const part = owner.id === 'footer' ? 'footer' : 'header';
    // Else an entry's page, which always shows them.
    const shown = p ?? entries[0]?.entry;
    const route = p ? p.route : entries[0]?.route;
    return shown && route
      ? { text: `the ${part} on ${shown.title} (${route})`, at: { title: shown.title, route } }
      : { text: `the ${part}`, at: null };
  }
  if (owner.kind === 'template') {
    const e = entries.find((x) => x.collection.settings.id === owner.id);
    if (e) return { text: `${e.entry.title} (${e.route})`, at: { title: e.entry.title, route: e.route } };
  }
  if (owner.kind === 'archive') {
    // The collection's index, else the first of its archive pages.
    const pages = archivePages(live).filter((a) => a.collectionId === owner.id);
    const a = pages.find((x) => isIndexArchive(x) && x.page === 1) ?? pages[0];
    const name = live.collections[owner.id]?.settings?.name;
    if (a)
      return { text: `${name ? `the ${name} archive` : 'the archive'} (${a.route})`, at: { title: name ?? 'archive', route: a.route } };
  }
  return { text: label, at: null };
}

/** The name a host goes by in a sentence: Cloudflare, or the author's own web server. */
export function hostInSentence(provider: string): string {
  if (provider === 'web-server') return 'your web server';
  return isHostingProvider(provider) ? HOSTING_PROVIDER_LABELS[provider] : provider;
}

/**
 * Whether a static website (`site`) published to `provider` runs its built-in form handler there: a static website
 * published to Cloudflare goes to a Pages project, which runs it as the website's worker (#5509).
 */
export const pagesRunsForms = (provider: string | null | undefined, site: Pick<ProjectState['site'], 'deployTarget'>): boolean =>
  provider === 'cloudflare' && !runsOnNode(site);

/**
 * Whether a form's service can't take its messages on `provider`: Netlify Forms anywhere but Netlify, and the site's
 * built-in form handler (#5503) on a static website (`site`), which has no server to run it, unless it goes to
 * Cloudflare Pages, which runs the handler for it (#5509).
 */
export function sendsNowhereOn(
  f: Pick<WebsiteForm, 'def' | 'props'>,
  provider: string | null | undefined,
  site?: Pick<ProjectState['site'], 'deployTarget'>
): boolean {
  if (!provider) return false;
  if (serviceOf(f) === 'builtin') return !!site && !runsOnNode(site) && !pagesRunsForms(provider, site) && sendsToBuiltIn(f.def);
  return provider !== 'netlify' && serviceOf(f) === 'netlify';
}

/** Why a form's service can't work on the host, in the words of its service: the built-in handler's, or Netlify Forms'. */
function nowhereWords(f: Pick<WebsiteForm, 'def' | 'props'>, host: string): { why: string; fix: string } {
  return serviceOf(f) === 'builtin'
    ? {
        why: `sends with the site’s built-in form handler, which runs on a server, and this site publishes to ${host} as a static site`,
        fix: 'Publish it as a site with a server (Site with server under Deployment in Site settings), or choose a form service in its settings.'
      }
    : {
        why: `sends to Netlify Forms, which only takes messages for a site hosted on Netlify, so visitors’ messages won’t reach you on ${host}`,
        fix: 'Choose another form service in its settings.'
      };
}

/**
 * Under a form's Form service menu: why its service can't work on the host the site publishes to (`provider`, the
 * project's bound host), decided as hostFormNotes decides its publish note. Undefined with no host, on Netlify, or for
 * any other service, or a form whose code doesn't read its service the theme's way. `props` are the placement's own values.
 */
export function formServiceHostWarning(
  f: Pick<WebsiteForm, 'def' | 'props'>,
  provider: string | null | undefined,
  site?: Pick<ProjectState['site'], 'deployTarget'>
): string | undefined {
  if (!provider || !readsFormServices(f.def) || !sendsNowhereOn(f, provider, site)) return undefined;
  if (serviceOf(f) === 'builtin')
    return `This site publishes to ${hostInSentence(provider)} as a static site, with no server to run the built-in form handler, so visitors’ messages won’t reach you. Publish it as a site with a server, or choose a form service.`;
  return `This site publishes to ${hostInSentence(provider)}. Netlify Forms can’t receive messages here, so visitors’ messages won’t reach you. Choose another form service.`;
}

/**
 * The website's forms whose service can't work on the host it is published to (`provider`, the project's target), as
 * notes leading to each form's choice of service. Netlify Forms takes messages only for a site Netlify serves: on any
 * other host its form sends nowhere. The site's built-in form handler runs only on a site with a server, or for a
 * static website on Cloudflare Pages. None without a target. `state` is the project, drafts and all.
 */
export function hostFormNotes(state: ProjectState, provider: string | null | undefined): ExportNote[] {
  if (!provider) return [];
  const host = hostInSentence(provider);
  const said = new Set<string>();
  return websiteForms(publishedState(state))
    .filter((f) => sendsNowhereOn(f, provider, state.site))
    .flatMap((f): ExportNote[] => {
      const name = netlifyFormName(f.def, f.props);
      const what = `the ${formNoun(f.def)}${name ? ` “${name}”` : ''}`;
      const words = nowhereWords(f, host);
      const message = `${f.label}: ${what} ${words.why}. ${words.fix}`;
      // A form inside a component's design is changed in the component: the note names it, with nothing to open here,
      // and once however many of its rows or copies the page shows.
      const at = f.direct ? `${message}\u0000${f.owner.kind}:${f.owner.id}:${f.nodeId}` : message;
      if (said.has(at)) return [];
      said.add(at);
      if (!f.direct) return [{ message }];
      return [{ message, destination: { kind: 'form', owner: f.owner, nodeId: f.nodeId, setting: 'service' } }];
    });
}

/**
 * The notes for the website's forms visitors can't send (websiteFormNotes) with those whose service can't work on the
 * host (hostFormNotes): a form both find is said once, as the host's, whose fix (another service) is the one that helps.
 */
export function withHostFormNotes(forms: ExportNote[], host: ExportNote[]): ExportNote[] {
  if (!host.length) return forms;
  const at = (n: ExportNote) =>
    n.destination?.kind === 'form' ? `${n.destination.owner.kind}:${n.destination.owner.id}:${n.destination.nodeId}` : null;
  const hosted = new Set(host.map(at).filter((k): k is string => !!k));
  return [...forms.filter((n) => !hosted.has(at(n) ?? '')), ...host];
}

/** A form's settings as one text, the same whatever order they are kept in: what its fingerprint is made from. */
export function formPrint(f: Pick<WebsiteForm, 'def' | 'props'>): string {
  return canonical({ definition: f.def.id, source: f.def.source ?? '', props: f.props });
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/** The forms to send a test from once the website is live on `provider`: those `formTestPages` reads. */
const formsToTest = (
  now: Array<{ form: WebsiteForm; print: string }>,
  before: Record<string, string> | null,
  provider: string,
  site: ProjectState['site']
): WebsiteForm[] =>
  now
    .filter(({ form, print }) => !before || before[form.key] !== print)
    // Live on Cloudflare Pages, a static website's built-in forms send to the handler it runs there (#5509).
    .filter(
      ({ form }) => !sendsNowhereOn(form, provider, site) && !unsendable(form, { ...site, pagesForms: pagesRunsForms(provider, site) })
    )
    .map(({ form }) => form);

/** The kind of form a test from it is: a signup from a signup form, an inquiry from any other. */
const formKind = (f: Pick<WebsiteForm, 'def'>): 'contact' | 'signup' => (formNoun(f.def) === 'signup form' ? 'signup' : 'contact');

/**
 * The pages to send a test from once the website is live on `provider`, each with the kind of form it tests (#3679):
 * those of the forms that can send there and are new or changed since the last publish (`before`, its forms'
 * fingerprints; null for a first publish). `now` is each form with its fingerprint now. Each page once for each kind
 * of form it shows, in the website's order.
 */
export function formTestPages(
  now: Array<{ form: WebsiteForm; print: string }>,
  before: Record<string, string> | null,
  provider: string,
  site: ProjectState['site']
): HostingFormTest[] {
  const tests = new Map<string, HostingFormTest>();
  for (const form of formsToTest(now, before, provider, site)) {
    const test = { page: form.page, form: formKind(form) };
    tests.set(JSON.stringify([test.page, test.form]), test);
  }
  return [...tests.values()];
}

/** The form a first publish's next steps lead to a test of, and the page it is on (#3526). */
export interface FormTestPage {
  form: 'contact' | 'signup';
  title: string;
  route: string;
}

/**
 * The one form a first publish's next steps open the page of, for a test (#3526), on the live site at `receiptUrl`: of
 * those `formTestPages` reads, the first contact form on a page a visitor opens other than the live site's own address
 * (which the receipt's Open live site opens already), else the first signup form on one. Null with neither.
 */
export function formTestPage(
  now: Array<{ form: WebsiteForm; print: string }>,
  before: Record<string, string> | null,
  provider: string,
  site: ProjectState['site'],
  receiptUrl: string
): HostingFormPage | null {
  const placed = formsToTest(now, before, provider, site).flatMap((f) => {
    const at = f.at && formPageAt({ form: formKind(f), ...f.at }, receiptUrl, site);
    return at ? [at] : [];
  });
  return placed.find((p) => p.form === 'contact') ?? placed[0] ?? null;
}

/**
 * The address of a form's page on the live site at `receiptUrl` (#3526), as the check at the host asks for it: the
 * host's origin, the site's mount, then the route. Null when that is the live site's own address, which the receipt's
 * Open live site already opens, or when the receipt's address can't be read.
 */
export function formPageAt(page: FormTestPage, receiptUrl: string, site: ProjectState['site']): HostingFormPage | null {
  let origin: string;
  try {
    origin = new URL(receiptUrl).origin;
  } catch {
    return null;
  }
  const url = origin + siteMount(site) + routeUrl(page.route);
  const bare = (u: string) => u.replace(/\/+$/, '');
  return bare(url) === bare(receiptUrl) ? null : { form: page.form, title: page.title, url };
}

/**
 * Whether a form can't send yet (not connected to a service, two fields sent under one name, a question with no
 * choices), as its own `ready` reads it: no test would reach anyone.
 */
const unsendable = (f: WebsiteForm, site: FormSite): boolean => !!formUnsendable(f.def, f.props, site);
