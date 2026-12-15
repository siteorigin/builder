/**
 * The sections redirects send visitors to (#5729): an address of the site a redirect names can carry a section
 * (`/about/#team`), and a static website's build follows every redirect page's link to it, stopping on one whose page
 * has no element with that ID, as it stops on any link to a missing section. So a redirect's section is checked against
 * the IDs its page will render, read as Project health reads them for the links in pages (pageIds), and one the editor
 * cannot read before the build is said to be unchecked rather than found: on a collection entry's or archive's page, or
 * on a page where the project's own code writes it (code can leave an element out, or work its ID out as it renders).
 */
import type { PageDoc, ProjectState, SiteRedirect } from '@shared/types';
import { isExternalRedirect, redirectRecords, resolveRedirects, splitRedirectTarget } from '@shared/redirects';
import { isFolderAddress } from '@shared/routes';
import { RSS_HREF } from '@shared/rss-files';
import { partsShown } from '@shared/page-shell';
import { runsOnNode } from '@shared/deploy-target';
import { isDraftPage } from '@engine/published-state';
import { pageShell } from '@engine/tree';
import { walkRendered, type Visit } from './checks';

/**
 * What the website has for a redirect's section: the page has an element with that ID (`present`), has none
 * (`missing`), or the editor cannot tell before the build (`unknown`). `id` is the ID as the build reads it.
 */
export type RedirectSection = { status: 'present' | 'missing'; id: string; page: PageDoc } | { status: 'unknown'; id: string };

/** Where a redirect ends: its address, and the page there when it is one. */
export type SectionPlace = { to: string; page?: PageDoc };

/**
 * The ID a section ("#team") names, as the build reads it: decoded as SvelteKit decodes the IDs and links it compares
 * (decodeURI), else as written. Null when there is none ("" or "#").
 */
export function sectionId(hash: string): string | null {
  const raw = hash.replace(/^#/, '');
  if (!raw) return null;
  try {
    return decodeURI(raw);
  } catch {
    return raw;
  }
}

/**
 * The ID a visitor's own section ("#team" in the address they ask for) names, as a browser reads it rather than the
 * build (#6470): without a text fragment (":~:text=…"), each percent-encoded run decoded where it is valid. Null when
 * there is none to look for, or every page has it: the main landmark, and "top" in any capitals for the top of the page.
 */
export function visitorSectionId(hash: string): string | null {
  const raw = hash.replace(/^#/, '').replace(/:~:[\s\S]*$/, '');
  if (!raw) return null;
  const id = raw.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
  return /^top$/i.test(id) || LAYOUT_IDS.includes(id) ? null : id;
}

/**
 * Whether the website's build follows the link on the page of the redirect at `from`, and so stops on a section its
 * page lacks: a static website's redirect pages are prerendered and followed, but an old address without one (see
 * redirectPages) is sent on by the host's rules, and a Node.js server answers every old address as it is asked for.
 */
export const buildFollowsRedirect = (state: Pick<ProjectState, 'site'>, from: string): boolean =>
  isFolderAddress(from) && !runsOnNode(state.site);

/** IDs every page has: the main landmark (`main`) and `top`, which the build takes for the top of the page. */
const LAYOUT_IDS = ['main', 'top'];
/** An `id` attribute markup writes out as it is (`id="team"`). */
const LITERAL_ID = /\sid\s*=\s*(?:"([^"{}\s]+)"|'([^'{}\s]+)')/g;
/**
 * An `id` attribute whose value markup works out (`id={anchor}`, `id="part-{i}"`), or attributes spread onto an
 * element (`{...rest}`), which can carry one: IDs the editor cannot read. Read in the markup alone (markupOf).
 */
const COMPUTED_ID = /\sid\s*=\s*(?:\{|"[^"]*\{|'[^']*\{)|\{\s*\.\.\./;
/**
 * A component's markup: its source without its scripts and styles, where `{...` is an object's spread, not an
 * element's. Only a block that starts a line is taken for one, as a component's own are: "<script>" in a string of the
 * markup is the markup's.
 */
const markupOf = (source: string) => source.replace(/^[ \t]*<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gim, '');

/**
 * The IDs a page's HTML holds, as far as the editor can tell: `known`, its own elements' and its layout's, and those
 * a theme's code writes out (Project health's pageIds); `maybe`, those the project's own code writes out, which it can
 * leave out; and `computes`, whether the project's own code works an ID out as it renders. The header and footer are
 * the versions the page shows, in its language. In a panel a component keeps in the page hidden, an ID is in the HTML
 * the build reads all the same.
 */
function pageIdKnowledge(state: ProjectState, page: PageDoc): { known: Set<string>; maybe: Set<string>; computes: boolean } {
  const known = new Set(LAYOUT_IDS);
  const maybe = new Set<string>();
  let computes = false;
  const visit: Visit = {
    kept: true,
    id: (id) => known.add(id),
    code: (def) => {
      const source = def.source ?? '';
      const literal = [...source.matchAll(LITERAL_ID)].map((m) => m[1] ?? m[2]);
      if (def.owner === 'theme') for (const id of literal) known.add(id);
      else {
        for (const id of literal) maybe.add(id);
        if (COMPUTED_ID.test(markupOf(source))) computes = true;
      }
    }
  };
  for (const tree of [...partsShown(page).map((part) => pageShell(state, page, part)), page]) walkRendered(state, tree, visit);
  return { known, maybe, computes };
}

/**
 * Whether the project's own code on a page (its own or its header's and footer's) works an ID out as it renders: the
 * IDs its HTML holds can't all be read before the build (#6260).
 */
export function pageIdsUncertain(state: ProjectState, page: PageDoc): boolean {
  return pageIdKnowledge(state, page).computes;
}

/**
 * A check of redirects' sections against one project state: each page's IDs are worked out once, however many
 * redirects lead to it. `read` takes the ID from the section: a redirect's as the build does, or a visitor's own
 * (visitorSectionId). Null for no section, and for an end whose sections the build never checks: another site's
 * address, or the site's feed.
 */
export function createSectionCheck(
  state: ProjectState
): (place: SectionPlace, hash: string, read?: (hash: string) => string | null) => RedirectSection | null {
  const pages = new Map<string, ReturnType<typeof pageIdKnowledge>>();
  return (place, hash, read = sectionId) => {
    const id = read(hash);
    if (id === null || isExternalRedirect(place.to) || place.to === RSS_HREF) return null;
    const page = place.page;
    if (!page || !Object.hasOwn(state.pages, page.id)) return { status: 'unknown', id };
    let ids = pages.get(page.id);
    if (!ids) pages.set(page.id, (ids = pageIdKnowledge(state, page)));
    if (ids.known.has(id)) return { status: 'present', id, page };
    return ids.maybe.has(id) || ids.computes ? { status: 'unknown', id } : { status: 'missing', id, page };
  };
}

/**
 * A redirect whose section its page does not have: its old address, the page, the section's ID, where it sends
 * visitors (with the query and section), which redirect names the section (`by`: itself, or one further along a
 * chain), and whether the website's build stops on it (buildFollowsRedirect).
 */
export type MissingRedirectSection = { from: string; to: string; id: string; page: PageDoc; by: string; stops: boolean };

/**
 * The redirects the website keeps that send visitors to a section their page does not have, in the order they are
 * kept. One ending at a draft is left out of the website, and one whose section only the build can check is not
 * listed.
 */
export function missingRedirectSections(state: ProjectState): MissingRedirectSection[] {
  const list = redirectRecords(state);
  // Only an address a redirect names can carry a section.
  if (!list.some((r) => r.to?.includes('#'))) return [];
  const check = createSectionCheck(state);
  const namer = sectionNamer(state, list);
  const out: MissingRedirectSection[] = [];
  for (const r of resolveRedirects(state, 'website').live) {
    if (!r.hash || !r.page || isDraftPage(state, r.page)) continue;
    const found = check({ to: r.to, page: r.page }, r.hash);
    if (found?.status !== 'missing') continue;
    out.push({
      from: r.from,
      to: r.to + r.query + r.hash,
      id: found.id,
      page: r.page,
      by: namer(r.rule),
      stops: buildFollowsRedirect(state, r.from)
    });
  }
  return out;
}

/**
 * Which redirect along a way names the section visitors are sent to: the last one on it that names one, since a
 * section named nearer the end wins (see shared/redirects.ts). Each redirect's answer is kept, so every way through a
 * long chain is walked once in all.
 */
export function sectionNamer(state: ProjectState, list: readonly SiteRedirect[]): (rule: SiteRedirect) => string {
  // A page holds its own address, so a redirect kept there leads nowhere: the way ends at the page. A draft holds none
  // on the website, which follows the redirect kept at its address.
  const pageAt = new Set(Object.values(state.pages).flatMap((p) => (isDraftPage(state, p) ? [] : [p.route.toLowerCase()])));
  const rules = new Map<string, SiteRedirect>();
  for (const r of list) if (!pageAt.has(r.from.toLowerCase()) && !rules.has(r.from.toLowerCase())) rules.set(r.from.toLowerCase(), r);
  const names = (r: SiteRedirect) => r.to !== undefined && splitRedirectTarget(r.to).hash.length > 1;
  // By old address: the redirect naming the section from there on, or null where none does.
  const known = new Map<string, string | null>();
  return (rule) => {
    const walk: SiteRedirect[] = [];
    const seen = new Set<string>();
    let at: SiteRedirect | undefined = rule;
    let after: string | null = null;
    while (at) {
      const key = at.from.toLowerCase();
      if (known.has(key)) {
        after = known.get(key)!;
        break;
      }
      if (seen.has(key)) break;
      seen.add(key);
      walk.push(at);
      at = at.to !== undefined && !isExternalRedirect(at.to) ? rules.get(splitRedirectTarget(at.to).path.toLowerCase()) : undefined;
    }
    for (let i = walk.length - 1; i >= 0; i--) {
      after = after ?? (names(walk[i]) ? walk[i].from : null);
      known.set(walk[i].from.toLowerCase(), after);
    }
    return after ?? rule.from;
  };
}
