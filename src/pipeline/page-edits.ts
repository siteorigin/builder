import { type ProjectState, type PageDoc, SCHEMA_VERSION, type LinkValue, type SiteRedirect } from '@shared/types';
import type { Op } from '@shared/ops';
import { newPageAt, routeFolder } from '@shared/page-tree';
import { translationClash, translationClashMessage, translationGroup } from '@shared/languages';
import { normalizeRoute } from '@shared/routes';
import { translationAddress, translationCopyProblem } from '@shared/translation-copy';
import { isDraftPage, publishedState } from '@engine/published-state';
import { newId } from '@shared/ids';
import { liveRedirects, redirectsToPage, redirectTargetKey, resolveRedirects, splitRedirectTarget } from '@shared/redirects';
import { archivePages } from '@shared/archives';
import { refuseSyncedHolders } from '@engine/collections';
import { isSyncedCollection } from '@shared/collections';
import { publicUrl } from '@shared/public-url';
import { pageIds, NO_SHELL_IDS, ownSiteAddress, publicationPlan, redirectKey } from '@generator/checks';
import { createSectionCheck } from '@generator/redirect-sections';
import { copySubtree, leaveTranslations, linkTranslation } from '@engine/apply-pages';
import { type PageLinkUse, pageLinkUses, pageLinkUsesInPlace } from '@engine/page-links';
import { lockedAt, parentMap } from '@engine/locks';
import type { ReviewBaseline } from '@engine/translation-review';
import { followsPageOrder, dropOwnMenuLinks, dropHeaderLinks } from '@engine/header-order';
import { fail, EngineError } from '@engine/tree';
import { clone } from '@engine/install';
import type { OpResult } from '@engine/apply-types';
import { autoRoute, canKeepAddress, claimRoute, dropAddress, keptPublishedAt, own } from '@engine/apply-helpers';
import { dropNotFoundLinks } from '@engine/apply-site';
import { settleOldUrls } from '@engine/old-urls';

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
  delete page.seo.socialTitle;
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
/** What a link is pointed at while pointDraftLinks asks which ones the website export reports: a page ID and address of its own. */
const PROBE = 'so-draft-probe-';

/**
 * Making a page a draft with its links pointed elsewhere (#6928): `op.linksTo` takes every link to the page that would
 * stop the website export, a typed address of the page's on the site's own public URL included, and `op.dropMenuItems`
 * takes its header and footer menu items out first, as deleting it would. Which links stop the export is asked of the
 * export itself (publicationPlan): each is pointed at a draft of its own, a probe, and only those it reports move, so
 * links on drafts, in a design nothing published shows or in a default no one uses stay as they are. So do those the
 * author has to change elsewhere: in an entry synced from an external source, or inside a locked node. A section is
 * kept only where the chosen page has it, and a page list's card for the page stays, opening the chosen page. Runs
 * once the page is a draft (pageUpdate).
 */
export function pointDraftLinks(state: ProjectState, op: Op<'page.update'>, review?: ReviewBaseline): void {
  if (op.linksTo === undefined && !op.dropMenuItems) return;
  const page = own(state.pages, op.pageId) ?? fail(`Page "${op.pageId}" does not exist.`);
  if (op.draft !== true) fail('Links are pointed elsewhere, or menu items taken out, only when the page is made a draft.');
  const to = op.linksTo;
  const dest = to === undefined ? undefined : (own(state.pages, to) ?? fail('The page for its links does not exist.'));
  if (dest?.id === page.id) fail('Its links need another page to go to.');
  if (dest && isDraftPage(state, dest)) fail(`"${dest.title}" is a draft too: choose a published page for its links.`);
  const parents = new WeakMap<object, ReturnType<typeof parentMap>>();
  const locked = (s: ProjectState, owner: PageLinkUse['owner'], nodeId: string | undefined) => {
    const tree = owner.kind === 'page' ? own(s.pages, owner.id) : owner.kind === 'shell' ? own(s.site.shell, owner.id) : undefined;
    if (!tree || nodeId === undefined || !Object.hasOwn(tree.nodes, nodeId)) return false;
    if (!parents.has(tree)) parents.set(tree, parentMap(tree));
    return !!lockedAt(tree, nodeId, parents.get(tree));
  };
  // A locked menu keeps its items: they are left for the author with the rest of what is locked.
  if (op.dropMenuItems) dropOwnMenuLinks(state, page.id, (menu, part) => locked(state, { kind: 'shell', id: part }, menu.node.id));
  if (!dest) return;
  // The page's own address and the old addresses that lead to it, as a typed link on the site's public URL names them,
  // apart from one an archive page or a redirect the website keeps still answers at, as the export reads them.
  // The addresses are settled once, on the project: an old address parked behind the page goes back to work once the
  // batch is applied (settleOldUrls), so it is read as the batch will leave it.
  const settled: ProjectState = { ...state, site: { ...state.site } };
  settleOldUrls(settled);
  // An old address the export still reads as the page's before they settle counts too: the probes say which are shown.
  const routes = new Set([page.route, ...[state, settled].flatMap((s) => redirectsToPage(s, page.id).map((r) => r.from))].map(redirectKey));
  for (const p of archivePages(settled)) routes.delete(redirectKey(p.route));
  for (const r of liveRedirects(publishedState(settled))) routes.delete(redirectKey(r.from));
  // The same addresses on the translation review's copy of the project, which holds the pages alone.
  const scan = (s: ProjectState) =>
    pageLinkUsesInPlace(s, page.id, (v) => v.type === 'url' && routes.has(ownSiteAddress(state, v.target)?.route.toLowerCase() ?? ''));
  const all = scan(state);
  const editable = all.filter(
    (u) =>
      !locked(state, u.owner, u.nodeId) &&
      (u.owner.kind !== 'entry' || !isSyncedCollection(own(state.collections, u.owner.collectionId)?.settings))
  );
  if (!editable.length) return;
  // Each link pointed at a probe of its own, a draft copy of the page at an address of its own, and the export asked once.
  const base = publicUrl(state.site);
  const atPath = (target: string, route: string, hash: string) => {
    const url = new URL(target);
    url.pathname = `${new URL(base!).pathname.replace(/\/+$/, '')}${route}`;
    url.hash = hash;
    return url.href;
  };
  const was = editable.map(({ link }) => ({ target: link.target, anchor: link.anchor }));
  // IDs and addresses nothing in the project has, so no page, archive or kept address answers for a probe.
  const taken = new Set([
    ...Object.values(state.pages).flatMap((p) => [p.id, redirectKey(p.route)]),
    ...archivePages(state).map((p) => redirectKey(p.route)),
    ...liveRedirects(state).map((r) => redirectKey(r.from))
  ]);
  let n = 0;
  const fresh = () => {
    while (taken.has(`${PROBE}${n}`) || taken.has(`/${PROBE}${n}/`)) n++;
    return `${PROBE}${n++}`;
  };
  const probeIds = editable.map(fresh);
  const probes: Record<string, PageDoc> = {};
  editable.forEach(({ link }, i) => {
    const id = probeIds[i];
    probes[id] = { ...page, id, route: `/${id}/`, draft: true };
    link.target = link.type === 'page' ? id : atPath(link.target, `/${id}/`, new URL(link.target).hash);
  });
  const view = {
    ...state,
    pages: { ...state.pages, ...probes },
    site: { ...state.site, pageOrder: [...state.site.pageOrder, ...Object.keys(probes)] }
  };
  const reported = new Set(publicationPlan(view).draftLinks.flatMap((l) => l.pageId ?? []));
  editable.forEach(({ link }, i) => {
    link.target = was[i].target;
    if (was[i].anchor !== undefined) link.anchor = was[i].anchor;
  });
  const moving = editable.filter((_, i) => reported.has(probeIds[i]));
  const ids = pageIds(state, dest.id);
  const follow = (links: PageLinkUse[]) => {
    for (const { link } of links) {
      if (link.type === 'url') {
        const hash = new URL(link.target).hash;
        let section = '';
        try {
          section = decodeURIComponent(hash.slice(1));
        } catch {
          // A malformed section names none the page has.
        }
        link.target = atPath(link.target, dest.route, section && ids.has(section) ? hash : '');
        continue;
      }
      link.target = dest.id;
      if (link.anchor && !ids.has(link.anchor)) delete link.anchor;
    }
  };
  follow(moving);
  // Not an edit of the pages that held them: their translations' review stays as it was. The links each page held
  // that moved are found again by their place among the page's links, which the baseline holds as the batch began.
  const picked = new Map<string, Set<number>>();
  const onPage = (uses: PageLinkUse[]) => {
    const out = new Map<string, PageLinkUse[]>();
    for (const u of uses) if (u.owner.kind === 'page') out.set(u.owner.id, [...(out.get(u.owner.id) ?? []), u]);
    return out;
  };
  const moved = new Set(moving);
  for (const [id, list] of onPage(all)) picked.set(id, new Set(list.flatMap((u, i) => (moved.has(u) ? [i] : []))));
  review?.repeat(
    moving,
    (s) => [...onPage(scan(s))].flatMap(([id, list]) => list.filter((_, i) => picked.get(id)?.has(i))),
    (held) => follow(held)
  );
}
/** Takes each card out of the page list that holds it. */
function dropCards(cards: PageLinkUse[]) {
  for (const { card } of cards) {
    const at = card!.items.indexOf(card!.item);
    if (at >= 0) card!.items.splice(at, 1);
  }
}
export function pageRemove(state: ProjectState, op: Op<'page.remove'>, review?: ReviewBaseline): OpResult {
  const page = own(state.pages, op.pageId) ?? fail(`Page "${op.pageId}" does not exist.`);
  const isHome = page.id === state.site.homePageId;
  if (op.newHome) {
    if (!isHome) fail('Only the Home page leaves a new blank Home page behind.');
    if (op.replacementPageId !== undefined) fail('Choose a replacement page or a new blank Home page, not both.');
    if (op.sectionReplacements !== undefined)
      fail('Links to the Home page open the top of the new blank Home page: no sections can be chosen.');
  }
  if (op.keepAddress) {
    if (isHome) fail('The Home page’s address always has a page: there is no old address to keep.');
    if (op.replacementPageId === undefined) fail(`Choose the page ${page.route} sends visitors to.`);
    if (!canKeepAddress(state, page.id))
      fail(`${page.route} can’t be kept: the website was never exported with “${page.title}” there, or something else uses it.`);
  }
  // Worked out before anything moves: every old address that sends visitors here (#5939).
  const leading = redirectsToPage(state, page.id);
  // Those naming "/" stay with the address when Home goes, but may open a section the next Home does not have.
  const atHome = isHome ? resolveRedirects(state, 'website').live.flatMap((r) => (r.page?.id === page.id ? [r.rule] : [])) : [];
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
  const oldOnes = `${leading.length} old address${leading.length === 1 ? '' : 'es'} (${leading
    .slice(0, 5)
    .map((r) => r.from)
    .join(', ')}${leading.length > 5 ? ', …' : ''}) ${leading.length === 1 ? 'sends' : 'send'}`;
  if (refs && !op.replacementPageId && !op.newHome)
    throw new EngineError(
      'VALIDATION_FAILED',
      `${refs} link${refs === 1 ? '' : 's'} point to "${page.title}". Choose a replacement page for them.${
        leading.length && !op.retireOldAddresses ? ` ${oldOnes} visitors there too, and will follow unless retireOldAddresses is set.` : ''
      }`,
      { references: refs }
    );
  if (leading.length && !op.replacementPageId && !op.newHome && !op.retireOldAddresses)
    throw new EngineError(
      'VALIDATION_FAILED',
      `${oldOnes} visitors to "${page.title}". Choose a replacement page for them, or stop keeping them with retireOldAddresses.`
    );
  // The website leaves out a redirect to a draft, so the old addresses would stop working without a word.
  if (!isHome && op.replacementPageId && isDraftPage(state, state.pages[op.replacementPageId])) {
    const heirTitle = state.pages[op.replacementPageId].title;
    if (op.keepAddress)
      fail(`"${heirTitle}" is a draft, so ${page.route} cannot send visitors to it. Publish it first, or choose a published page.`);
    if (leading.length && !op.retireOldAddresses)
      fail(
        `${oldOnes} visitors to "${page.title}", and "${heirTitle}" is a draft they cannot be sent to. Publish it first, choose a published page, or stop keeping them with retireOldAddresses.`
      );
  }
  // A synced entry's links are its source's: pointed elsewhere here, the next sync would bring back one going nowhere.
  refuseSyncedHolders(state, uses, `"${page.title}"`);
  if (op.sectionReplacements?.length && !op.replacementPageId) fail('Sections for links can only be chosen on a replacement page.');
  if (op.sectionsToTop && !op.replacementPageId) fail('Links can only open the top of a replacement page.');
  if (op.sectionsToTop && op.sectionReplacements?.length)
    fail('Choose sections for links, or send every link to the top of the page, not both.');
  // The cards go first: a section on the replacement page that only they kept showing is gone for the links too.
  dropCards(cards);
  // Sections are looked up before anything else moves: the replacement page's IDs do not depend on the page going.
  const section = op.replacementPageId ? sectionsOnReplacement(state, page, op.replacementPageId, uses, op.sectionReplacements) : null;
  // The new blank Home, made in the removed Home's place: every link and kept address follows to it, at its top.
  const blank = op.newHome ? blankHome(state) : undefined;
  const heir = op.replacementPageId ?? blank?.id;
  // A new blank Home has no sections, so every link opens its top.
  const follow = (links: PageLinkUse[]) => {
    if (!heir) return;
    for (const { link } of links) {
      link.target = heir;
      const anchor = link.anchor && section && !op.sectionsToTop ? section(link.anchor) : '';
      if (anchor) link.anchor = anchor;
      else delete link.anchor;
    }
  };
  if (isHome && !blank) {
    // The page replacing Home moves to "/". Its old address is not kept: this removes a page, it moves none.
    // Home is never a draft, so the first published page takes over unless another is chosen.
    const next = op.replacementPageId ?? state.site.pageOrder.find((id) => id !== page.id && state.pages[id]?.draft !== true);
    if (!next) fail('Every other page is a draft. Publish one before removing the Home page, or leave a new blank Home page.');
    if (state.pages[next].draft === true)
      fail(`"${state.pages[next].title}" is a draft and cannot become the Home page. Publish it first, or choose a published page.`);
    // Home is never password protected (#5515): promoted as it is, a protected page would go out open at "/".
    if (state.pages[next].passwordProtected === true)
      fail(
        `"${state.pages[next].title}" asks for a password. Turn off Require a password, or choose another page to become the Home page.`
      );
    const was = state.pages[next].route;
    const naming = new Set(redirectsToPage(state, next).filter((r) => r.to !== undefined && redirectTargetKey(r.to) === was.toLowerCase()));
    dropAddress(state, was, { pageId: next });
    state.pages[next].route = '/';
    // Redirects that name the address it leaves follow it, as those kept for it do (#5939).
    if (naming.size)
      state.site.redirects = state.site.redirects!.map((r) => {
        if (!naming.has(r)) return r;
        const { query, hash } = splitRedirectTarget(r.to!);
        return leadingTo(r, state.pages[next], query + hash);
      });
    state.site.homePageId = next;
  }
  follow(uses);
  // None of that is an edit of the pages that held the links and cards: their translations' review stays as it was.
  review?.repeat(
    all,
    (s) => pageLinkUses(s, page.id),
    (held) => {
      dropCards(held.filter((u) => u.card));
      follow(held.filter((u) => !u.card));
    }
  );
  const retired = sendOldAddressesOn(state, page, leading, atHome, op.retireOldAddresses ? undefined : heir, op);
  // Its translations stay linked to each other; they are never handed to the replacement page.
  delete state.pages[page.id];
  leaveTranslations(state, page);
  // One another page or entry once had would go back to it: retired, it stays gone, as a removed redirect does.
  for (const from of retired) {
    const back = keptPublishedAt(state, from);
    if (back) dropAddress(state, from);
  }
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
 * `r`, a redirect naming an address, sent to `page` instead: by its ID, so it follows the page, or by its address when
 * there is a query or section to keep.
 */
function leadingTo(r: SiteRedirect, page: PageDoc, suffix: string): SiteRedirect {
  const kept = { from: r.from, ...(r.custom ? { custom: true as const } : {}), ...(r.temporary ? { temporary: true as const } : {}) };
  return suffix ? { ...kept, to: page.route + suffix } : { ...kept, pageId: page.id };
}
/**
 * The old addresses that send visitors to a page being removed (`leading`, see redirectsToPage) go to `heir`, or stop
 * being kept when there is none. Those kept for the page include the ones exports delivered for it that it has left
 * too (see shared/published), which name no page once it is gone. One naming the page's address goes on through it when
 * it is kept; one leading through another old address always does. `atHome` are the redirects that reached a Home page
 * being removed: one naming "/" stays. Returns the addresses no longer kept.
 */
function sendOldAddressesOn(
  state: ProjectState,
  page: PageDoc,
  leading: SiteRedirect[],
  atHome: SiteRedirect[],
  heir: string | undefined,
  op: Pick<Op<'page.remove'>, 'keepAddress' | 'sectionsToTop' | 'replacementPageId'>
): string[] {
  const stored: SiteRedirect[] = Array.isArray(state.site.redirects) ? state.site.redirects : [];
  const going = new Set(leading);
  const at = page.route.toLowerCase();
  const check = createSectionCheck(state);
  // A section is kept only where the page it ends at now is known to have it, wherever on the way it is named: the
  // website's build stops on one that is not there.
  const kept = (to: PageDoc, hash: string) =>
    hash && !op.sectionsToTop && check({ to: to.route, page: to }, hash)?.status === 'present' ? hash : '';
  const rooted = new Set(atHome.filter((r) => r.to?.includes('#')));
  const atRoot = (r: SiteRedirect): SiteRedirect => {
    if (r.to === undefined || !rooted.has(r)) return r;
    const { path, query, hash } = splitRedirectTarget(r.to);
    const section = kept(state.pages[state.site.homePageId], hash);
    return section === hash ? r : { ...r, to: path + query + section };
  };
  const onwards = (r: SiteRedirect): SiteRedirect => {
    if (r.to === undefined) return r.pageId === page.id ? { ...r, pageId: heir! } : r;
    const to = state.pages[heir!];
    const { path, query, hash } = splitRedirectTarget(r.to);
    const section = kept(to, hash);
    if (op.keepAddress || path.toLowerCase() !== at) return section === hash ? r : { ...r, to: path + query + section };
    return leadingTo(r, to, query + section);
  };
  const next = stored.flatMap((r) => (!going.has(r) ? [atRoot(r)] : heir ? [onwards(r)] : []));
  if (heir) next.push(...leading.filter((r) => r.pageId === page.id && !stored.includes(r)).map(onwards));
  if (op.keepAddress) next.push({ from: page.route, pageId: op.replacementPageId! });
  if (next.length) state.site.redirects = next;
  else if (Array.isArray(state.site.redirects)) delete state.site.redirects;
  return heir ? [] : leading.map((r) => r.from);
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
