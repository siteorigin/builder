import type { ProjectState } from '@shared/types';
import { redirectRecords } from '@shared/redirects';
import type { EditOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { pageLinkUses, type PageLinkUse } from '@engine/page-links';
import { dropHeaderLinks, dropOwnMenuLinks, followsPageOrder, menuItems } from '@engine/header-order';
import { elementIds, missingSectionLinks, pageIds, planSectionPick, type SectionLinkIssue } from '@generator/checks';
import { shellMenus } from '@engine/tree';
import { isDraftPage } from '@engine/published-state';
import { routeWithin } from '@shared/page-tree';
import { SECTION_NODE } from './sections';

/**
 * The choice to leave a new blank Home page in place of the Home page being deleted, instead of a replacement page.
 * A value of its own, so no page ID (or a replacement that has gone) is ever read as this choice.
 */
export const NEW_HOME: unique symbol = Symbol('new blank Home');

/** What takes a deleted page's links: a page, a new blank Home (Home only), or nothing chosen yet. */
export type PageReplacement = string | typeof NEW_HOME | undefined;

/** A section of the deleted page that links jump to and the replacement page does not have. */
export interface MissingSection {
  fragment: string;
  /** The links that jump to it, as listed in the review. */
  uses: PageLinkUse[];
}

export interface PageRemovalReview {
  /** Every link from the rest of the site that moves to the replacement page. */
  uses: PageLinkUse[];
  /** Cards for the page in page lists: they are removed from their lists with the page. */
  cards: PageLinkUse[];
  /** The header menu's items for the page, by label: taken out with the page rather than moved. */
  menu: string[];
  /** The footer menu's items for the page, by label: taken out with the page rather than moved. */
  footer: string[];
  /** Sections those links jump to that the replacement page lacks: each needs a section there, or the top. */
  missing: MissingSection[];
}

/**
 * What deleting a page with `replacementId` changes: the links that move to the replacement page, the page lists'
 * cards that go with the page, and the sections those links jump to that the replacement has no ID for. Sections it
 * does have are kept without asking.
 */
export function reviewPageRemoval(state: ProjectState, pageId: string, replacementId: PageReplacement): PageRemovalReview {
  // A new blank Home has no sections: every link, the header menu's too, opens its top, with nothing to choose.
  if (replacementId === NEW_HOME) {
    const all = pageLinkUses(state, pageId);
    return { uses: all.filter((u) => !u.card), cards: all.filter((u) => u.card), menu: [], footer: [], missing: [] };
  }
  // A header menu that follows the pages lets go of its links to the page first, as the engine does: they need no replacement.
  const { view: base, menu, footer } = withoutMenuLinks(state, pageId, replacementId);
  const all = pageLinkUses(base, pageId);
  const uses = all.filter((u) => !u.card);
  const cards = all.filter((u) => u.card);
  const view = cards.length ? withoutCards(base, pageId) : base;
  const ids = replacementId && Object.hasOwn(view.pages, replacementId) ? pageIds(view, replacementId) : new Set<string>();
  const missing = new Map<string, PageLinkUse[]>();
  for (const u of uses)
    if (u.link.anchor && !ids.has(u.link.anchor)) missing.set(u.link.anchor, [...(missing.get(u.link.anchor) ?? []), u]);
  return { uses, cards, menu, footer, missing: [...missing].map(([fragment, list]) => ({ fragment, uses: list })) };
}

/** The project once the page's own header and footer menu items have left with it, and their labels. */
function withoutMenuLinks(
  state: ProjectState,
  pageId: string,
  replacementId?: PageReplacement
): { view: ProjectState; menu: string[]; footer: string[] } {
  const none = { view: state, menu: [], footer: [] };
  const isHome = pageId === state.site.homePageId;
  // Home's link in a menu with its own order goes too when the page taking Home's place is already in it, as the engine does.
  const repeat =
    !followsPageOrder(state) && isHome && typeof replacementId === 'string' && replacementId && Object.hasOwn(state.pages, replacementId)
      ? replacementId
      : undefined;
  if (isHome && !followsPageOrder(state) && !repeat) return none;
  // Nothing in either menu links to the page: no copy of the project is needed to look.
  // Every language's own header and footer have menus of their own (shared/shell-languages.ts).
  const linked = (part: 'header' | 'footer') =>
    shellMenus(state, part).some(
      (menu) => !!menuItems(menu)?.some((it) => (it?.link as { target?: unknown } | undefined)?.target === pageId)
    );
  if (!isHome && !linked('header') && !linked('footer')) return none;
  const view = structuredClone(state);
  const dropped = isHome ? { header: dropHeaderLinks(view, pageId, repeat), footer: [] as string[] } : dropOwnMenuLinks(view, pageId);
  return dropped.header.length || dropped.footer.length ? { view, menu: dropped.header, footer: dropped.footer } : none;
}

/**
 * The project once the page's cards have left their page lists, which is when the engine looks at the replacement
 * page's sections: one that only those cards kept showing is not there for the links.
 */
export function withoutCards(state: ProjectState, pageId: string): ProjectState {
  if (!pageLinkUses(state, pageId).some((u) => u.card)) return state;
  const view = structuredClone(state);
  for (const { card } of pageLinkUses(view, pageId)) {
    const at = card ? card.items.indexOf(card.item) : -1;
    if (at >= 0) card!.items.splice(at, 1);
  }
  return view;
}

/**
 * Links to sections that `after` leaves with nowhere to land and `before` did not: a link that was not missing a
 * section before, or one that now misses it on a page it didn't. A link is told apart by where it is and the page it
 * goes to (by ID), never by its message, which names pages by title and lists every page lacking the section.
 */
function strandedSectionLinks(before: ProjectState, after: ProjectState): SectionLinkIssue[] {
  const keyOf = (i: SectionLinkIssue) => JSON.stringify([i.owner.kind, i.owner.id, i.key, i.fragment, i.pageId ?? null]);
  const was = new Map(missingSectionLinks(before).map((i) => [keyOf(i), new Set(i.pages ?? [])]));
  return missingSectionLinks(after).filter((i) => {
    const lacking = was.get(keyOf(i));
    return !lacking || (i.pages ?? []).some((p) => !lacking.has(p));
  });
}

/** The project with the cards for every one of `pageIds` out of their page lists, in one copy. */
function withoutCardsOf(state: ProjectState, pageIds: readonly string[]): ProjectState {
  if (!pageIds.length || !pageIds.some((id) => pageLinkUses(state, id).some((u) => u.card))) return state;
  const view = structuredClone(state);
  for (const id of pageIds)
    for (const { card } of pageLinkUses(view, id)) {
      const at = card ? card.items.indexOf(card.item) : -1;
      if (at >= 0) card!.items.splice(at, 1);
    }
  return view;
}

export interface PageRemovalPlan {
  /** The edits to send as one batch, or null while the dialog cannot delete yet. */
  operations: EditOperation[] | null;
  /** IDs the replacement page has now that the chosen sections' new IDs would take away. */
  lost: string[];
}

/**
 * The edits that delete a page as the dialog was filled in, with `replacementId` a page or, for Home, NEW_HOME: `choices` maps each missing section to `''` (the top of
 * the replacement page), `#id` (a section with that ID) or `node:<id>` (a section given an ID from its heading in the
 * same batch, so the deletion and the new ID undo together). No edits while a missing section has no choice, a
 * choice no longer fits the page, or new IDs would take an ID away from the page that links may still use.
 */
export function planPageRemoval(
  state: ProjectState,
  pageId: string,
  replacementId: PageReplacement,
  choices: ReadonlyMap<string, string>
): PageRemovalPlan {
  const none: PageRemovalPlan = { operations: null, lost: [] };
  // Only Home leaves a new blank Home behind, and it takes every link and kept address with nothing to choose.
  if (replacementId === NEW_HOME)
    return pageId === state.site.homePageId && Object.hasOwn(state.pages, pageId)
      ? { operations: [{ type: 'page.remove', pageId, newHome: true }], lost: [] }
      : none;
  const review = reviewPageRemoval(state, pageId, replacementId);
  // A kept old address of the page needs a replacement to follow to, even when nothing else links to it.
  if (!review.uses.length && pageId !== state.site.homePageId && !redirectRecords(state).some((r) => r.pageId === pageId))
    return { operations: [{ type: 'page.remove', pageId }], lost: [] };
  if (!replacementId || !Object.hasOwn(state.pages, replacementId) || replacementId === pageId) return none;
  // Sections are the ones the replacement page still has once the menu's links and the cards are gone, as the engine finds them.
  const base = withoutMenuLinks(state, pageId, replacementId).view;
  const view = review.cards.length ? withoutCards(base, pageId) : base;
  const ids = pageIds(view, replacementId);
  const operations: EditOperation[] = [];
  const sectionReplacements: Array<{ from: string; to: string }> = [];
  // IDs given out in this batch, so two sections with the same heading get different ones.
  const given = new Map<string, string>();
  for (const { fragment } of review.missing) {
    const choice = choices.get(fragment);
    if (choice === undefined) return none;
    let to = '';
    if (choice.startsWith('#')) {
      to = choice.slice(1);
      if (!ids.has(to)) return none;
    } else if (choice.startsWith(SECTION_NODE)) {
      const nodeId = choice.slice(SECTION_NODE.length);
      if (!given.has(nodeId)) {
        // A new ID never takes another missing section's name, which still means a different place.
        // Nor one the page has today, which links may still use even if only a removed card keeps it showing.
        const reserved = [
          ...given.values(),
          ...review.missing.map((m) => m.fragment).filter((f) => f !== fragment),
          ...pageIds(state, replacementId)
        ];
        const plan = planSectionPick(view, replacementId, nodeId, reserved);
        if (!plan) return none;
        operations.push(...plan.operations);
        given.set(nodeId, plan.anchor);
      }
      to = given.get(nodeId)!;
    } else if (choice) return none;
    sectionReplacements.push({ from: fragment, to });
  }
  // A section can render an ID it shares with another (both inherit it from their component). Giving every one of
  // them a new ID would take that ID off the page, from links that still jump to it.
  if (operations.length) {
    let after: ProjectState;
    let afterView: ProjectState;
    try {
      after = applyOperations(state, operations).state;
      afterView = view === state ? after : applyOperations(view, operations).state;
    } catch {
      return none;
    }
    // Elements' own IDs: the layout's fallbacks (`top`) would hide one an element stops rendering.
    const kept = elementIds(after, replacementId);
    const lost = [...elementIds(state, replacementId)].filter((id) => !kept.has(id));
    if (lost.length) return { operations: null, lost };
    // A section given an ID here must still be there once the cards are gone.
    const there = pageIds(afterView, replacementId);
    if (sectionReplacements.some((r) => r.to && !there.has(r.to))) return none;
  }
  operations.push({
    type: 'page.remove',
    pageId,
    replacementPageId: replacementId,
    ...(sectionReplacements.length ? { sectionReplacements } : {})
  });
  return { operations, lost: [] };
}

/** What deleting several pages together does, as the Delete pages dialog shows it, and the one batch that does it. */
export interface BulkPageRemovalPlan {
  /** The pages that go, in the order the batch removes them: each at most once, every one still in the project. */
  pageIds: string[];
  /** How many of them are filed under another page that goes too. */
  subpages: number;
  /** Links from the rest of the site to any of them: each opens the replacement page instead. */
  uses: PageLinkUse[];
  /** Cards for them in page lists that stay: taken out of those lists with the pages. */
  cards: PageLinkUse[];
  /** Their header and footer menu items, by label: taken out with the pages. */
  menu: string[];
  /** Old addresses kept for them: each forwards to the replacement page instead. */
  redirects: number;
  /** Pages filed under one that goes and that stay, at their own addresses. */
  kept: string[];
  /** Why the pages can't be deleted as things stand, or null. */
  blocked: string | null;
  /** The edits to send as one batch (one Undo step), or null while blocked. */
  operations: EditOperation[] | null;
}

/** The pages another page's links can be sent to when `pageIds` are deleted: published pages that stay, Home first. */
export function bulkReplacementChoices(state: ProjectState, pageIds: Iterable<string>): string[] {
  const going = new Set(pageIds);
  const home = state.site.homePageId;
  const rest = state.site.pageOrder.filter(
    (id) => id !== home && !going.has(id) && state.pages[id] && !isDraftPage(state, state.pages[id])
  );
  return Object.hasOwn(state.pages, home) && !going.has(home) ? [home, ...rest] : rest;
}

/**
 * Deleting `pageIds` together, their links from the rest of the site sent to `replacementId`: what it changes and the
 * batch that does it, one `page.remove` per page. Each removal is reviewed and tried in turn on a copy of the project,
 * as the engine will apply the batch, so what is listed is what the batch does (a card holding a link to a later page
 * has gone with an earlier one, a menu's last row is kept) and nothing is sent that the engine would refuse. Home is
 * never among them: deleting it asks what takes its place, so it is deleted on its own. Links between the pages going
 * are sent to the replacement too and then go with their page. Links to a section open the replacement's top: later
 * removals can change which sections it shows, so a section kept for them could be gone by the end.
 */
export function planBulkPageRemoval(
  state: ProjectState,
  pageIds: Iterable<string>,
  replacementId: string | undefined
): BulkPageRemovalPlan {
  const wanted = new Set(pageIds);
  // Site order, each page once, only those still in the project (an undo or the assistant may have taken one away).
  const targets = state.site.pageOrder.filter((id) => wanted.has(id) && Object.hasOwn(state.pages, id));
  const going = new Set(targets);
  const routes = targets.map((id) => state.pages[id].route);
  const subpages = targets.filter((id) => routes.some((r) => routeWithin(state.pages[id].route, r))).length;
  const kept = state.site.pageOrder.filter(
    (id) => !going.has(id) && state.pages[id] && routes.some((r) => routeWithin(state.pages[id].route, r))
  );
  const replacement = replacementId && Object.hasOwn(state.pages, replacementId) ? replacementId : undefined;
  const redirects = redirectRecords(state).filter((r) => !!r.pageId && going.has(r.pageId)).length;
  const plan = { pageIds: targets, subpages, uses: [] as PageLinkUse[], cards: [] as PageLinkUse[], menu: [] as string[], redirects, kept };
  const refuse = (blocked: string): BulkPageRemovalPlan => ({ ...plan, blocked, operations: null });
  if (!targets.length) return refuse('Choose the pages to delete.');
  if (going.has(state.site.homePageId))
    return refuse('The home page can’t be deleted with other pages. Delete it on its own to choose what takes its place.');
  if (targets.length >= state.site.pageOrder.length) return refuse('A site needs at least one page.');
  if (!replacement || going.has(replacement) || isDraftPage(state, state.pages[replacement]))
    return refuse('Choose a published page for their links to open.');
  // Links held on a page that goes too go with it: they are not the rest of the site's.
  const outside = (u: PageLinkUse) => !(u.owner.kind === 'page' && going.has(u.owner.id));
  const operations: EditOperation[] = targets.map((pageId) => ({
    type: 'page.remove',
    pageId,
    replacementPageId: replacement,
    sectionsToTop: true
  }));
  // The dry run: the whole batch on a copy, as the engine will apply it.
  let after: ProjectState;
  try {
    after = applyOperations(state, operations).state;
  } catch (e) {
    const failed = e instanceof Error ? /^Operation (\d+) /.exec(e.message) : null;
    const why = (e instanceof Error ? e.message : String(e)).replace(/^Operation \d+ \([^)]*\):\s*/, '');
    const page = failed ? state.pages[targets[Number(failed[1]) - 1]] : undefined;
    return refuse(page ? `“${page.title}” can’t be deleted: ${why}` : why);
  }
  // A section the rest of the site links to that only a removed card showed is gone: the link would open nowhere in
  // particular, and the site could not be exported.
  const stranded = strandedSectionLinks(state, after)[0];
  if (stranded)
    return refuse(
      `Deleting these pages leaves ${stranded.label ? `“${stranded.label}”` : 'a link'} going to #${stranded.fragment}${stranded.pageId ? ` on “${after.pages[stranded.pageId]?.title}”` : ''}, a section that is no longer there. Delete the pages one at a time, or change that link first.`
    );
  // What each removal changes, as the batch reaches it: on what the removals before it left, with the cards for the
  // pages still to go already out of their lists (a link inside one goes with it, and is not the rest of the site's).
  let working = state;
  // Only pages with cards need theirs taken out ahead: worked out once, so a large selection scans the site once a page.
  const carded = targets.filter((id) => pageLinkUses(state, id).some((u) => u.card));
  targets.forEach((pageId, i) => {
    const view = withoutCardsOf(
      working,
      carded.filter((id) => targets.indexOf(id) > i)
    );
    const review = reviewPageRemoval(view, pageId, replacement);
    plan.uses.push(...review.uses.filter(outside));
    plan.menu.push(...review.menu, ...review.footer);
    plan.cards.push(...pageLinkUses(working, pageId).filter((u) => u.card && outside(u)));
    // A step the batch only passes through (a language the next removal settles) can be refused on its own: the
    // rest is reviewed on the project as it stands.
    try {
      working = applyOperations(working, [operations[i]]).state;
    } catch {
      /* keep reviewing against the last state that applied */
    }
  });
  return { ...plan, blocked: null, operations };
}

/** Fired once the Delete pages dialog has deleted what it was opened for, so Pages leaves its Select mode. */
export const PAGES_DELETED_EVENT = 'builder-pages-deleted';
