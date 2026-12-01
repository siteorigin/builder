/**
 * The forms a published website shows, and what publishing them to a host means for them (#2657): a form whose
 * service can't work on the host the project publishes to is caught before publishing, and once the site is live
 * the author is asked to send a test inquiry from each form that is new or changed since the last publish there.
 */
import type { ExportNote } from '@shared/api';
import { siteEntries } from '@shared/collections';
import { formConnectionProblem, formNoun, netlifyFormName, readsFormServices } from '@shared/form-contract';
import { pagesShowing } from '@shared/page-shell';
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import { walkRendered } from '@generator/checks';
import { publishedState } from '@generator/index';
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
  // The settings of each form found at a place so far.
  const prints = new Map<string, string[]>();
  const entries = siteEntries(live);
  for (const { owner, tree, label } of websiteTrees(live)) {
    walkRendered(live, tree, {
      kept: true,
      code: (def, props, reportId, _placement, n, scope) => {
        if (!readsFormServices(def)) return;
        // Its placement, and inside a design the placements and list items it is reached through: two cards placing
        // the same design's form, or two rows of a list, are forms of their own, each with its own settings.
        const within = reportId === n.id ? '' : `/${[...(scope.instances ?? []), n.id].join('>')}${scope.path?.length ? `@${scope.path.join('>')}` : ''}`;
        const at = `${owner.kind}:${owner.id}:${reportId}${within}`;
        // One shown again the same (a slot repeated in a list) is the same form. One reached at the same place with
        // other settings (a list's rows that a design hands on to a form inside it) is another, in the order shown.
        const print = formPrint({ def, props });
        const twins = prints.get(at) ?? [];
        if (twins.includes(print)) return;
        prints.set(at, [...twins, print]);
        const key = twins.length ? `${at}#${twins.length}` : at;
        out.push({ owner, nodeId: reportId, direct: reportId === n.id, key, label, page: testPage(live, owner, label, entries, reportId), def, props: { ...props } });
      }
    });
  }
  return out;
}

/** A page a form in `owner` is on: the page itself, the first that shows the header or footer, an entry of the layout's collection. */
function testPage(live: ProjectState, owner: OwnerRef, label: string, entries: ReturnType<typeof siteEntries>, nodeId: string): string {
  if (owner.kind === 'page') {
    const p = Object.hasOwn(live.pages, owner.id) ? live.pages[owner.id] : undefined;
    return p ? `${p.title} (${p.route})` : label;
  }
  if (owner.kind === 'shell') {
    // A page in the language whose version of the header or footer holds it.
    const p = pagesShowing(live, owner.id as 'header' | 'footer', nodeId)[0];
    const part = owner.id === 'footer' ? 'footer' : 'header';
    return p ? `the ${part} on ${p.title} (${p.route})` : `the ${part}`;
  }
  if (owner.kind === 'template') {
    const e = entries.find((x) => x.collection.settings.id === owner.id);
    if (e) return `${e.entry.title} (${e.route})`;
  }
  return label;
}

/** The name a host goes by in a sentence. */
const HOST_NAMES: Record<string, string> = { netlify: 'Netlify', cloudflare: 'Cloudflare', vercel: 'Vercel' };

/** Whether a form's service can't take its messages on `provider`: Netlify Forms anywhere but Netlify. */
export function sendsNowhereOn(f: Pick<WebsiteForm, 'def' | 'props'>, provider: string | null | undefined): boolean {
  return !!provider && provider !== 'netlify' && serviceOf(f) === 'netlify';
}

/**
 * The website's forms whose service can't work on the host it is published to (`provider`, the project's target), as
 * notes leading to each form's choice of service. Netlify Forms takes messages only for a site Netlify serves: on any
 * other host its form sends nowhere. None without a target, or on Netlify. `state` is the project, drafts and all.
 */
export function hostFormNotes(state: ProjectState, provider: string | null | undefined): ExportNote[] {
  if (!provider || provider === 'netlify') return [];
  const host = HOST_NAMES[provider] ?? provider;
  const said = new Set<string>();
  return websiteForms(publishedState(state))
    .filter((f) => sendsNowhereOn(f, provider))
    .flatMap((f): ExportNote[] => {
      const name = netlifyFormName(f.def, f.props);
      const what = `the ${formNoun(f.def)}${name ? ` “${name}”` : ''}`;
      const message = `${f.label}: ${what} sends to Netlify Forms, which only takes messages for a site hosted on Netlify, so visitors’ messages won’t reach you on ${host}. Choose another form service in its settings.`;
      // A form inside a component's design is changed in the component: the note names it, with nothing to open here,
      // and once however many of its rows or copies the page shows.
      if (!f.direct) return said.has(message) ? [] : (said.add(message), [{ message }]);
      return [{ message, destination: { kind: 'form', owner: f.owner, nodeId: f.nodeId, setting: 'service' } }];
    });
}

/**
 * The notes for the website's forms visitors can't send (websiteFormNotes) with those whose service can't work on the
 * host (hostFormNotes): a form both find is said once, as the host's, whose fix (another service) is the one that helps.
 */
export function withHostFormNotes(forms: ExportNote[], host: ExportNote[]): ExportNote[] {
  if (!host.length) return forms;
  const at = (n: ExportNote) => (n.destination?.kind === 'form' ? `${n.destination.owner.kind}:${n.destination.owner.id}:${n.destination.nodeId}` : null);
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

/**
 * The pages to send a test inquiry from once the website is live on `provider`: those of the forms that can send
 * there and are new or changed since the last publish (`before`, its forms' fingerprints; null for a first publish).
 * `now` is each form with its fingerprint now. Each page once, in the website's order.
 */
export function formTestPages(now: Array<{ form: WebsiteForm; print: string }>, before: Record<string, string> | null, provider: string, site: ProjectState['site']): string[] {
  const pages = now
    .filter(({ form, print }) => !before || before[form.key] !== print)
    .filter(({ form }) => !sendsNowhereOn(form, provider) && !unsendable(form, site))
    .map(({ form }) => form.page);
  return [...new Set(pages)];
}

/** Whether a form can't send at all yet (not connected to a service): no test would reach anyone. */
function unsendable(f: WebsiteForm, site: ProjectState['site']): boolean {
  try {
    return !!formConnectionProblem(f.def, f.props, site);
  } catch {
    return true;
  }
}
