import { type ProjectState, type PageDoc, SCHEMA_VERSION, type LinkValue } from '@shared/types';
import type { Op } from '@shared/ops';
import { newPageAt, routeFolder } from '@shared/page-tree';
import { translationClash, translationClashMessage, translationGroup } from '@shared/languages';
import { normalizeRoute } from '@shared/routes';
import { translationAddress, translationCopyProblem } from '@shared/translation-copy';
import { isDraftPage } from '@engine/published-state';
import { newId } from '@shared/ids';
import { keptPublishedAddresses } from '@shared/collections';
import { refuseSyncedHolders } from '@engine/collections';
import { pageIds, NO_SHELL_IDS } from '@generator/checks';
import { copySubtree, leaveTranslations, linkTranslation } from '@engine/apply-pages';
import { type PageLinkUse, pageLinkUses } from '@engine/page-links';
import { followsPageOrder, dropOwnMenuLinks, dropHeaderLinks } from '@engine/header-order';
import { fail, EngineError } from '@engine/tree';
import { clone } from '@engine/install';
import type { OpResult } from '@engine/apply-types';
import { autoRoute, claimRoute, dropAddress, own } from '@engine/apply-helpers';
import { dropNotFoundLinks } from '@engine/apply-site';

export function pageDuplicate(state: ProjectState, op: Op<'page.duplicate'>): OpResult {
  const src = own(state.pages, op.pageId) ?? fail(`Page "${op.pageId}" does not exist.`);
  // A version in another language (#4164) keeps the page's title until it is translated, and goes where that
  // language's pages are; it is checked before anything is copied.
  const tr = op.translation;
  const language = tr?.language.trim();
  const trRoute = tr ? (tr.route ?? translationAddress(state, src, language!)) : undefined;
  if (tr) {
    const problem = translationCopyProblem(state, src, language!, trRoute!);
    if (problem) fail(problem.message);
  }
  const title = op.title?.trim() || (tr ? src.title : `${src.title} copy`);
  const id = newId('pg');
  // A copy sits beside its original, in the same folder.
  const page: PageDoc = {
    ...clone(src),
    id,
    title,
    route: trRoute !== undefined ? normalizeRoute(trRoute) : autoRoute(state, title, 'page', undefined, routeFolder(src.route) ?? '/'),
    rootIds: [],
    nodes: {}
  };
  // A copy is in the same language until it is translated: it is nobody's translation yet. Nor is it behind any
  // version's changes: joining a set starts afresh (#2127).
  delete page.translationGroup;
  delete page.translationReview;
  if (language) page.language = language;
  // Nor is it the page a WordPress import filled: a later import updates the original.
  delete page.importedFrom;
  // Nor was it ever live at the original's old address.
  delete page.liveAddress;
  // Its own browser title and canonical URL say which page it is, so the copy starts without them, as a copied post
  // does: a kept canonical URL would tell search engines the copy is the original. A navigation label names the
  // original's title, so a copy under another title starts without it too.
  page.seo = { ...page.seo };
  delete page.seo.title;
  delete page.seo.canonical;
  if (title !== src.title) delete page.navLabel;
  // The copy keeps the original's publication unless the caller asks for a working draft copy.
  if (op.draft) page.draft = true;
  const groups = new Map<string, string>();
  for (const rid of src.rootIds) page.rootIds.push(copySubtree(src, page, rid, state, groups));
  state.pages[id] = page;
  keepSectionLinksOnCopy(state, src.id, page);
  const order = state.site.pageOrder;
  if (tr) {
    // A published version at an old address kept working takes it over, as a new page does there (#1363).
    if (!isDraftPage(state, page)) claimRoute(state, page.route);
    // Listed where its address puts it, in its language's part of the site.
    const at = newPageAt(Object.values(state.pages), order, page.route);
    if (at >= 0) order.splice(at, 0, id);
    else order.push(id);
    linkTranslation(state, page, src.id);
    const clash = translationClash(state, translationGroup(page));
    if (clash) fail(translationClashMessage(clash));
    return { pageId: id, route: page.route };
  }
  // After the original's whole section: a copy spliced between it and its first child would break the children out of it.
  let at = order.indexOf(src.id) + 1;
  while (src.route !== '/' && at < order.length && state.pages[order[at]]?.route.startsWith(src.route) && order[at] !== src.id) at++;
  order.splice(at, 0, id);
  return { pageId: id, route: page.route };
}
/**
 * A copied link to one of the source page's own sections would send visitors back to the original. The copy has the
 * same section IDs, so those links move to the copy. Links to another page, to the shared header or footer, and to
 * the source page as a whole stay as they were: a link back to the source is one the author chooses.
 */
function keepSectionLinksOnCopy(state: ProjectState, sourceId: string, copy: PageDoc) {
  // No shell IDs leaves the header and footer's IDs out: those are shared, so their links stay where they were. A
  // section in a panel kept in the page hidden is the copy's too.
  const ids = pageIds(state, copy.id, NO_SHELL_IDS, true);
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    const l = v as Partial<LinkValue>;
    if (l.type === 'page' && l.target === sourceId && l.anchor && ids.has(l.anchor)) l.target = copy.id;
    Object.values(v).forEach(walk);
  };
  walk(copy.nodes);
}
/**
 * Where each link to a section of a removed page goes on its replacement: the same section when the replacement has
 * one with that ID, else the section chosen for it, else the top of the replacement page. A link is never left
 * pointing at a section its new page does not have, and never moved off a section its new page does have.
 */
function sectionsOnReplacement(
  state: ProjectState,
  page: PageDoc,
  replacementId: string,
  uses: PageLinkUse[],
  choices: Op<'page.remove'>['sectionReplacements']
): (anchor: string) => string {
  const ids = pageIds(state, replacementId);
  const title = state.pages[replacementId].title;
  const incoming = new Set(uses.map((u) => u.link.anchor).filter(Boolean));
  const chosen = new Map<string, string>();
  for (const c of choices ?? []) {
    const from = c.from.replace(/^#/, '');
    const to = c.to.replace(/^#/, '');
    if (!incoming.has(from)) fail(`No link to "${page.title}" goes to #${from}.`);
    if (chosen.has(from)) fail(`Links to #${from} were given more than one section.`);
    if (to && !ids.has(to))
      fail(`"${title}" has no section with the ID "${to}". Choose one of its sections, or "" for the top of the page.`);
    chosen.set(from, to);
  }
  return (anchor) => (ids.has(anchor) ? anchor : (chosen.get(anchor) ?? ''));
}
export function pageRemove(state: ProjectState, op: Op<'page.remove'>): OpResult {
  const page = own(state.pages, op.pageId) ?? fail(`Page "${op.pageId}" does not exist.`);
  const isHome = page.id === state.site.homePageId;
  if (op.newHome) {
    if (!isHome) fail('Only the Home page leaves a new blank Home page behind.');
    if (op.replacementPageId !== undefined) fail('Choose a replacement page or a new blank Home page, not both.');
    if (op.sectionReplacements !== undefined)
      fail('Links to the Home page open the top of the new blank Home page: no sections can be chosen.');
  }
  // A blank Home takes the removed Home's place, so even the only page can go.
  if (state.site.pageOrder.length <= 1 && !op.newHome) fail('A site needs at least one page.');
  // A header menu that follows the pages loses its links to the page rather than pointing them at another. A new
  // blank Home stands in the removed Home's place in the pages, so its menu links follow to it like every other link.
  // A page's own items in the header and footer menus leave with it, whatever order the header keeps. Home's stay as
  // the way in, pointed at the page that takes its place.
  // The not-found page's recovery links to it go with it: they are a short list of ways on, not links to follow it.
  dropNotFoundLinks(state, 'page', page.id);
  if (!isHome && !op.newHome) dropOwnMenuLinks(state, page.id);
  else if (followsPageOrder(state) && !op.newHome) dropHeaderLinks(state, page.id);
  // Removing Home: a menu with its own order that already links to the page taking its place drops Home's plain link
  // instead of pointing it at the same page a second time.
  else if (isHome && op.replacementPageId && op.replacementPageId !== page.id && own(state.pages, op.replacementPageId))
    dropHeaderLinks(state, page.id, op.replacementPageId);
  const all = pageLinkUses(state, page.id);
  // Page lists' cards for this page go with it; every other link is pointed at the replacement.
  const cards = all.filter((u) => u.card);
  const uses = all.filter((u) => !u.card);
  const refs = uses.length;
  if (op.replacementPageId && !own(state.pages, op.replacementPageId)) fail('The replacement page does not exist.');
  if (op.replacementPageId === page.id) fail('The replacement must be a different page.');
  if (refs && !op.replacementPageId && !op.newHome)
    throw new EngineError(
      'VALIDATION_FAILED',
      `${refs} link${refs === 1 ? '' : 's'} point to "${page.title}". Choose a replacement page for them.`,
      { references: refs }
    );
  // A synced entry's links are its source's: pointed elsewhere here, the next sync would bring back one going nowhere.
  refuseSyncedHolders(state, uses, `"${page.title}"`);
  if (op.sectionReplacements?.length && !op.replacementPageId) fail('Sections for links can only be chosen on a replacement page.');
  if (op.sectionsToTop && !op.replacementPageId) fail('Links can only open the top of a replacement page.');
  if (op.sectionsToTop && op.sectionReplacements?.length)
    fail('Choose sections for links, or send every link to the top of the page, not both.');
  // The cards go first: a section on the replacement page that only they kept showing is gone for the links too.
  for (const { card } of cards) {
    const at = card!.items.indexOf(card!.item);
    if (at >= 0) card!.items.splice(at, 1);
  }
  // Sections are looked up before anything else moves: the replacement page's IDs do not depend on the page going.
  const section = op.replacementPageId ? sectionsOnReplacement(state, page, op.replacementPageId, uses, op.sectionReplacements) : null;
  // The new blank Home, made in the removed Home's place: every link and kept address follows to it, at its top.
  const blank = op.newHome ? blankHome(state) : undefined;
  const heir = op.replacementPageId ?? blank?.id;
  if (blank) {
    for (const { link } of uses) {
      link.target = blank.id;
      delete link.anchor;
    }
  } else if (isHome) {
    // The page replacing Home moves to "/". Its old address is not kept: this removes a page, it moves none.
    // Home is never a draft, so the first published page takes over unless another is chosen.
    const next = op.replacementPageId ?? state.site.pageOrder.find((id) => id !== page.id && state.pages[id]?.draft !== true);
    if (!next) fail('Every other page is a draft. Publish one before removing the Home page, or leave a new blank Home page.');
    if (state.pages[next].draft === true)
      fail(`"${state.pages[next].title}" is a draft and cannot become the Home page. Publish it first, or choose a published page.`);
    dropAddress(state, state.pages[next].route, { pageId: next });
    state.pages[next].route = '/';
    state.site.homePageId = next;
  }
  if (op.replacementPageId && section)
    for (const { link } of uses) {
      link.target = op.replacementPageId;
      const anchor = link.anchor && !op.sectionsToTop ? section(link.anchor) : '';
      if (anchor) link.anchor = anchor;
      else delete link.anchor;
    }
  // Old addresses kept for the removed page follow its links to the replacement, or go with it: those exports delivered
  // for it that it has left too (see shared/published), which name no page once it is gone.
  const left = keptPublishedAddresses(state).filter((r) => r.pageId === page.id);
  if (heir && left.length) state.site.redirects = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), ...left];
  if (Array.isArray(state.site.redirects)) {
    state.site.redirects = state.site.redirects.flatMap((r) => (r.pageId !== page.id ? [r] : heir ? [{ ...r, pageId: heir }] : []));
    if (!state.site.redirects.length) delete state.site.redirects;
  }
  // Its translations stay linked to each other; they are never handed to the replacement page.
  delete state.pages[page.id];
  leaveTranslations(state, page);
  // Its starter mark goes with it (#3097): a removed page leaves no reference behind.
  const marks = state.manifest.starterPages;
  if (marks && typeof marks === 'object' && Object.hasOwn(marks, page.id)) {
    delete marks[page.id];
    if (!Object.keys(marks).length) delete state.manifest.starterPages;
  }
  // So do the marks of its sections and search settings (#5507).
  const parts = state.manifest.starterParts;
  if (parts && typeof parts === 'object') {
    for (const key of Object.keys(parts)) if (key === `seo:${page.id}` || key.startsWith(`section:${page.id}:`)) delete parts[key];
    if (!Object.keys(parts).length) delete state.manifest.starterParts;
  }
  // The blank Home stands where the removed Home stood in the list.
  state.site.pageOrder = state.site.pageOrder.flatMap((id) => (id !== page.id ? [id] : blank ? [blank.id] : []));
  // Where each removed card was, for the change summary: what this removal did, not what the batch started with.
  return { ...(cards.length ? { removedCards: cards.map((u) => u.where) } : {}), ...(blank ? { newHomePageId: blank.id } : {}) };
}
/**
 * An empty, published Home page at "/" with the header and footer shown, made Home in place of the Home page being
 * removed. No kept address can use "/", so there is none to claim.
 */
function blankHome(state: ProjectState): PageDoc {
  const id = newId('pg');
  const page: PageDoc = {
    schemaVersion: SCHEMA_VERSION,
    id,
    title: 'Home',
    route: '/',
    seo: {},
    showHeader: true,
    showFooter: true,
    rootIds: [],
    nodes: {}
  };
  state.pages[id] = page;
  state.site.homePageId = id;
  return page;
}
