/**
 * A cheap, deterministic check before a run may call itself finished: did it leave a page the user asked for
 * as a stub? It costs no model call. The orchestrator acts on it at most once per run.
 */
import type { PageDoc, PropSchema, ProjectState, RichText } from '@shared/types';
import { normalizeRoute, validateRoute } from '@shared/routes';
import { richTextToPlain } from '@shared/richtext';

export interface StubPage {
  pageId: string;
  title: string;
  route: string;
  sections: number;
  /**
   * A page this run created with an opening section that says something, for a request that asked for no page to be
   * built out (without one, only a page the run created is listed). Once the nudge has named it and the model left it, it is taken as the page the user asked for (#2822).
   */
  mayStand: boolean;
}

/** The user asked for an empty page, so an empty page is the right result. */
const WANTS_STUB = /\b(blank|empty|placeholder|stub|skeleton|bare|just (a|the) (title|intro|heading))\b/i;
/** Words that ask for an existing page to be built out, as opposed to a small edit ("add a sentence to Services"). */
const BUILD_INTENT = /\b(build|flesh|fill|finish|complete|generate)\b/i;

/** What a page or an image holds about itself: filling these in is no page building (#2749). */
const FIELDS =
  /\b(?:(?:search|SEO|meta|sharing|social|share|open[ -]graph|OG)(?:[ -]preview)?[ -](?:titles?|descriptions?|images?|cards?|snippets?|tags?|fields?|details|info(?:rmation)?)|meta[ -]?data|SEO|alt(?:ernative)?[ -](?:texts?|attributes?|descriptions?)|alts|titles?|descriptions?|captions?|canonical(?: (?:URLs?|addresses|address))?|structured data)\b/gi;
/** Where a verb's object ends: what follows says where, from what, what else, or what to do next. */
const OBJECT_END =
  /[.;:!?\n()]|\s[-–—]\s|\bthen\b|(?:,|\band\b)(?=\s*(?:(?:also|please)\s+)?(?:build|flesh|fill|finish|complete|generate|create|make|write|add)\b)|\b(?:on|for|of|in|across|from|using|with|without|based|including|to|so|where|if|that|which|by|per|but)\b/i;
/** The words in an object that mean page content, besides a page's own name. */
const PAGE_WORDS = /\b(?:pages?|sections?|content|copy|body|site|website)\b/gi;

const lastIndex = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].at(-1)?.index ?? -1;

/** What one build verb asks for, from the text after it: page work, only fields, or nothing it names. */
function objectOf(after: string, pages: PageDoc[]): 'page' | 'fields' | 'none' {
  const text = after.replace(/^\s*(?:(?:in|out|up)\b)?\s*:?/i, '').replace(/\b(?:all|each|any|some|one|both|rest|remainder) of\b/gi, '');
  const object = text.slice(0, OBJECT_END.exec(text)?.index ?? text.length).trim();
  if (!object) return 'none';
  if (lastIndex(object, FIELDS) < 0) return 'page';
  const items = object.split(/,|&|\band\b|\bplus\b/i).map((item) => item.trim());
  const pageWork = items.some((item, i) => {
    // A page word or name that no field follows: "the About page", not "About's meta description".
    const field = lastIndex(item, FIELDS);
    const rest = item.replace(FIELDS, (m) => ' '.repeat(m.length));
    if (lastIndex(rest, PAGE_WORDS) > field) return true;
    if (field >= 0 || !pages.some((p) => named(rest, p))) return false;
    // "Home and About meta descriptions" shares one object; "About and its meta description" asks for both.
    const next = items.slice(i + 1).find((later) => lastIndex(later, FIELDS) >= 0);
    return !next || /^(?:its|their|the|a|an|add)\b/i.test(next);
  });
  return pageWork ? 'page' : 'fields';
}

/**
 * Whether any build verb asks for page work. Filling in fields is none (#2749), and beside such a verb neither is one
 * that only describes ("how we build kitchens", "so each page is complete") or is part of a page's name.
 */
function asksToBuild(request: string, pages: PageDoc[]): boolean {
  const titles = pages.filter((p) => /\s/.test(p.title) && BUILD_INTENT.test(p.title)).map((p) => p.title.toLowerCase());
  const inTitle = (at: number) =>
    titles.some((t) => {
      const from = request.toLowerCase().lastIndexOf(t, at);
      return from >= 0 && at < from + t.length;
    });
  const verbs = [...request.matchAll(new RegExp(BUILD_INTENT, 'gi'))].map((m) => ({
    at: m.index,
    before: request.slice(0, m.index),
    object: objectOf(request.slice(m.index + m[0].length), pages)
  }));
  if (!verbs.some((v) => v.object === 'fields')) return verbs.length > 0;
  return verbs.some(({ at, before, object }) => {
    if (object === 'fields' || inTitle(at)) return false;
    // With nothing named after it, only an instruction counts ("Please flesh out.").
    if (object === 'none') return /(?:^|[.;:!?\n,]|\b(?:please|then|and|also))\s*$/i.test(before);
    return !/\b(?:that|which|who|how|what|why)(?:\s+(?:we|they|i))?\s+$/i.test(before);
  });
}

/** No content yet: nothing at all, or only an opening section (a hero or page introduction). */
function isStub(state: ProjectState, page: PageDoc): boolean {
  if (!page.rootIds.length) return true;
  if (page.rootIds.length > 1) return false;
  const node = page.nodes[page.rootIds[0]];
  if (node?.kind !== 'instance') return false;
  return state.components[node.definitionId]?.category === 'hero';
}

/**
 * The plain text of a property: a string, rich text, or the text fields of a list's items (never their ids). Any other
 * kind (a level, a link, an image) has none.
 */
const textOf = (value: unknown, schema: PropSchema | undefined): string => {
  if (schema?.type === 'string') return typeof value === 'string' ? value.trim() : '';
  if (schema?.type === 'richtext') return Array.isArray(value) ? richTextToPlain(value as RichText).trim() : '';
  if (schema?.type !== 'list' || !Array.isArray(value)) return '';
  return value
    .map((item) =>
      (item && typeof item === 'object'
        ? Object.entries(schema.fields).map(([name, field]) => textOf((item as Record<string, unknown>)[name], field))
        : []
      )
        .filter(Boolean)
        .join(' ')
    )
    .filter(Boolean)
    .join('\n');
};

/**
 * A page down to one opening section with copy of its own: text that is neither the definition's sample copied in nor
 * the page's title, which a page starter puts in the heading by itself.
 */
const saysSomething = (state: ProjectState, page: PageDoc): boolean => {
  const node = page.rootIds.length === 1 ? page.nodes[page.rootIds[0]] : undefined;
  if (node?.kind !== 'instance') return false;
  const schema = state.components[node.definitionId]?.properties ?? {};
  const title = page.title.trim().toLowerCase();
  return Object.entries(node.props).some(([name, value]) => {
    const text = textOf(value, schema[name]);
    return !!text && text !== textOf(schema[name]?.default, schema[name]) && text.toLowerCase() !== title;
  });
};

/** Whether the request names the page, by its title or the last part of its address. */
export const named = (request: string, page: PageDoc): boolean => {
  const words = [page.title, page.route.split('/').filter(Boolean).at(-1) ?? ''].filter((w) => w.length > 2);
  return words.some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/-/g, '[ -]')}\\b`, 'i').test(request));
};

/**
 * Pages this request should have filled but did not: pages the run created, and existing pages it was asked
 * by name to build. Filling in their titles, descriptions or alt text is not building them.
 */
export function findStubPages(before: ProjectState, after: ProjectState, request: string): StubPage[] {
  // "Add a blank Coming Soon page and build Services": the exception covers only the clause that asks for it.
  const clauses = request.split(/[.;!?]|\band (?:then |also )?(?=build|create|make|write|add|finish)/i);
  const stubClauses = clauses.filter((c) => WANTS_STUB.test(c));
  const wantedBlank = (page: PageDoc) => stubClauses.some((c) => named(c, page)) || (stubClauses.length > 0 && !named(request, page));
  const build = asksToBuild(request, Object.values(after.pages));
  // A request to build a component can name the page where the author will place it themselves.
  // Remove only that mention. A separate page request or any page we created still needs checking.
  const pagesRequested = request.replace(
    /\b(?:i|we)(?:['’]ll|\s+will)\s+(?:place|put|insert|add|drop|use)\s+(?:it|this|them|the (?:block|section|component))\s+(?:on|onto|in|into|to)\s+[^,.;!?\n]+/gi,
    (clause) => (BUILD_INTENT.test(clause) || /\b(?:you|please)\b/i.test(clause) ? clause : '')
  );
  // "Home" also occurs in business names and in copy about a residence. Those references
  // do not ask for work on the front page. Keep explicit page references and other titles.
  const homeReferences = pagesRequested.replace(
    /\b(?:(?:funeral|nursing|retirement|care)\s+|(?:lose|losing|lost|leave|leaving|left|sell|selling|sold)\s+(?:their|his|her|my|our|your|a|the)\s+)home\b(?![ -]page\b)/gi,
    ''
  );
  const out: StubPage[] = [];
  for (const id of after.site.pageOrder) {
    const page = after.pages[id];
    if (!page || !isStub(after, page) || wantedBlank(page)) continue;
    const created = !Object.hasOwn(before.pages, id);
    const mentions = page.title.toLowerCase() === 'home' && page.route === '/' ? homeReferences : pagesRequested;
    if (created || (build && named(mentions, page)))
      out.push({
        pageId: id,
        title: page.title,
        route: page.route,
        sections: page.rootIds.length,
        mayStand: !build && saysSomething(after, page)
      });
  }
  return out;
}

/** `limitedTo`: the page a run may change, named; it cannot create the pages its links wait for. */
export function completenessNudge(
  stubs: StubPage[],
  missingRoutes: string[],
  macroTools: boolean,
  rejected: string[] = [],
  wanted: MissingPage[] = [],
  limitedTo?: string
): string {
  const lines = ['Before finishing, the app found work that looks unfinished:'];
  for (const r of rejected) lines.push(`- The page ${r} was rejected with errors and has not been built.`);
  for (const w of wanted)
    lines.push(
      w.reason === 'carried'
        ? `- The page ${describePage(w)} from the earlier request has not been created yet.`
        : `- The page ${describePage(w)} has not been created: the change that would have created it was ${w.reason === 'skipped' ? 'skipped because it came second in one response' : 'rejected, so nothing in that batch was applied'}.${w.occupiedBy ? ` Give it a route of its own and leave ${w.occupiedBy} as it is.` : ''}`
    );
  for (const s of stubs) lines.push(`- ${s.title} (${s.route}) has ${s.sections === 0 ? 'no sections' : 'only an opening section'}.`);
  for (const r of missingRoutes) lines.push(`- Links point to ${r}, but no page uses that route yet.`);
  lines.push(
    limitedTo
      ? `Finish these now on ${limitedTo}, the only page this request may change: relink a link to a missing page to one that exists, or ask the user with request_clarification (widenScope: true) before creating pages.`
      : macroTools
        ? 'Finish these now: call upsert_page_with_sections once per page with its full list of sections, and create or relink any missing page.'
        : 'Finish these now: add the sections each page needs, and create or relink any missing page.'
  );
  lines.push('If one of these is already what the user asked for, leave it and finish. You will not be asked again.');
  return lines.join('\n');
}

/**
 * A page the request tried to create in a change that never landed: a batch that was rejected, or a second
 * change in one model response that was skipped. Nothing in the project records it, so the run remembers it
 * and checks the project for it before it may call itself finished.
 */
export interface WantedPage {
  title: string;
  /** Normalized; absent when the model let the app choose the route from the title. */
  route?: string;
  reason: 'rejected' | 'skipped' | 'carried';
  /** Carried: pages that already had the route (or, without one, the title) when it was saved, which do not count. */
  existing?: string[];
}

/**
 * The page an upsert_page_with_sections call's raw arguments would make: none when its slug names a page `state` has
 * already (an update), the Home page, or no valid address.
 */
export function upsertCreatesIn(rawArgs: string, state: ProjectState): Array<Omit<WantedPage, 'reason'>> {
  let args: unknown;
  try {
    args = JSON.parse(rawArgs || '{}');
  } catch {
    return [];
  }
  const { slug, title } = (args && typeof args === 'object' ? args : {}) as { slug?: unknown; title?: unknown };
  if (typeof slug !== 'string' || !slug.trim() || slug.trim().toLowerCase() === 'home') return [];
  const route = normalizeRoute(slug);
  if (route === '/' || validateRoute(route) || Object.values(state.pages).some((p) => normalizeRoute(p.route) === route)) return [];
  const named = typeof title === 'string' && title.trim() ? title.trim() : slug.trim().replace(/^\/+|\/+$/g, '');
  return named ? [{ title: named.slice(0, 80), route }] : [];
}

/** The page.create operations in a change's raw arguments. A bad sibling operation never hides a valid one. */
export function pageCreatesIn(rawArgs: string): Array<Omit<WantedPage, 'reason'>> {
  let args: unknown;
  try {
    args = JSON.parse(rawArgs || '{}');
  } catch {
    return [];
  }
  const ops = (args as { operations?: unknown } | null)?.operations;
  if (!Array.isArray(ops)) return [];
  const out: Array<Omit<WantedPage, 'reason'>> = [];
  for (const op of ops) {
    if (!op || typeof op !== 'object' || (op as { type?: unknown }).type !== 'page.create') continue;
    const { title, route } = op as { title?: unknown; route?: unknown };
    if (typeof title !== 'string' || !title.trim()) continue;
    const r = typeof route === 'string' && route.trim() ? normalizeRoute(route) : undefined;
    out.push({ title: title.trim().slice(0, 80), ...(r && r !== '/' && !validateRoute(r) ? { route: r } : {}) });
  }
  return out;
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A wanted page the project still lacks; `occupiedBy` names the page that already had its route. */
export type MissingPage = WantedPage & { occupiedBy?: string };

/**
 * The wanted pages the project still lacks, read from the project as it is now, so a page created and then
 * removed again is still missing. A route the model named must be met by a page this run created at that
 * route, since the user may have asked for two pages with one title and an old page moved there is not new.
 * Only a route that already belonged to another page when the request started cannot be: then a new page with
 * the title, at any route, is what was wanted. A page carried over from an earlier request is met by any page
 * at its route, or with its title, that was not there when it was saved (the user may have made it by hand).
 */
export function missingPages(wanted: WantedPage[], before: ProjectState, after: ProjectState): MissingPage[] {
  const pages = Object.values(after.pages);
  const created = pages.filter((p) => !Object.hasOwn(before.pages, p.id));
  const out: MissingPage[] = [];
  for (const w of wanted) {
    let met: boolean;
    let occupant: PageDoc | undefined;
    if (w.reason === 'carried')
      met = pages.some((p) => (w.route ? p.route === w.route : sameTitle(p.title, w.title)) && !w.existing?.includes(p.id));
    else {
      occupant = w.route ? Object.values(before.pages).find((p) => p.route === w.route) : undefined;
      const atRoute = created.some((p) => p.route === w.route);
      const byTitle = created.some((p) => sameTitle(p.title, w.title));
      met = !w.route ? byTitle : occupant ? byTitle || atRoute : atRoute;
    }
    if (!met && !out.some((o) => (o.route ?? '') === (w.route ?? '') && sameTitle(o.title, w.title)))
      out.push({ ...w, ...(occupant ? { occupiedBy: occupant.title } : {}) });
  }
  return out;
}

/**
 * How a missing page is saved with an unfinished result, for a "continue" to check again, with the pages that
 * already have its route or title and so are not it (an old page moved onto the route, for one). A route
 * another page had before the request cannot be met there, so that page is saved by its title.
 */
export function savedPage(w: MissingPage, state: ProjectState): { title: string; route?: string; existing?: string[] } {
  const route = w.route && !w.occupiedBy ? w.route : undefined;
  const existing = Object.values(state.pages)
    .filter((p) => (route ? p.route === route : sameTitle(p.title, w.title)))
    .map((p) => p.id);
  return { title: w.title, ...(route ? { route } : {}), ...(existing.length || !route ? { existing } : {}) };
}

/** Remember a page once, keeping the first reason it was seen for. */
export function rememberPage(list: WantedPage[], page: WantedPage) {
  if (!list.some((w) => (w.route && w.route === page.route) || (!w.route && !page.route && sameTitle(w.title, page.title))))
    list.push(page);
}

export const describePage = (w: Pick<MissingPage, 'title' | 'route' | 'occupiedBy'>) =>
  w.route ? `${w.title} (${w.route}${w.occupiedBy ? `, which ${w.occupiedBy} already uses` : ''})` : w.title;
