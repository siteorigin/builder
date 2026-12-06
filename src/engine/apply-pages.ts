/** Page operations (`page.*`) and the shared header and footer per language (`shell.*`). */
import { type ProjectState, type PageDoc, SCHEMA_VERSION, type InstanceNode, type LinkValue, type NodeTree, slotChildren, type ListItem } from '@shared/types';
import type { Op } from '@shared/ops';
import { normalizeRoute, validateRoute } from '@shared/routes';
import { newPageAt, pageParents, type RouteMove, routeFolder, routeWithin, pageRows, sectionEnd as sectionEndOf } from '@shared/page-tree';
import { isLanguageCode, LANGUAGE_CODE_ERROR, pageLanguage, translationGroup, translationClash, translationClashMessage, linkedGroup, translationMembers, languageKey, siteLanguage, collectionLanguage } from '@shared/languages';
import { shellLanguageMark, isShellLanguageMark, shellMarkFor, shellLanguages, shownShellRoots, shellLanguage, englishLanguageName } from '@shared/shell-languages';
import { newId } from '@shared/ids';
import { patchPageStructuredData } from '@shared/page-structured-data';
import { isCalendarDate } from '@shared/dates';
import { checkCanonicalUrl } from '@shared/seo';
import { hasArchivePages, POSTS_COLLECTION_ID, keptPublishedAddresses } from '@shared/collections';
import { wasPublishedFor } from '@shared/published';
import { planPageAddress } from '@shared/page-address';
import { POSTS_PRESET_NAME, refuseSyncedHolders } from './collections';
import { isDraftPage } from '@generator/index';
import { pageIds, NO_SHELL_IDS } from '@generator/checks';
import { type PageLinkUse, pageLinkUses } from './page-links';
import { followsPageOrder, followingSlot, dropOwnMenuLinks, dropHeaderLinks } from './header-order';
import { fail, shellMenu, type MenuRoom, shellMenuRoom, EngineError, headerMenuSlot, shellMenus, shellFor, subtreeIds } from './tree';
import { lockedAt } from './locks';
import { liveItemStyles } from '@shared/item-styles';
import { remapDetailKeeps } from './business-details';
import { clone, freshListIds } from './install';
import { normalizeItem, normalizeScalar } from './values';
import { addPageLayout, contentPack } from './theme-content';
import type { ApplyContext, OpResult } from './apply-types';
import { autoRoute, claimRoute, dropAddress, own, pruneEmptyItemStyles, redirectIndex, refuseCollectionRoute, removeNode, routeTaken } from './apply-helpers';
import { dropNotFoundLinks } from './apply-site';

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export function pageCreate(state: ProjectState, op: Op<'page.create'>): OpResult {
  let route: string;
  if (op.route) {
    route = normalizeRoute(op.route);
    const err = validateRoute(route);
    if (err) fail(err);
    if (route === '/') fail('The "/" route belongs to the Home page.');
    if (routeTaken(state, route)) fail(`Another page already uses ${route}.`);
    refuseCollectionRoute(state, route);
  } else route = autoRoute(state, op.title, 'page');
  if (op.pageId && Object.hasOwn(state.pages, op.pageId)) fail(`Page "${op.pageId}" already exists.`);
  // A new draft leaves an old address kept at its route working, as a draft moved there does (#1363).
  if (!op.draft) claimRoute(state, route);
  const id = op.pageId ?? newId('pg');
  const page: PageDoc = { schemaVersion: SCHEMA_VERSION, id, title: op.title.trim(), route, seo: {}, showHeader: true, showFooter: true, rootIds: [], nodes: {}, ...(op.draft ? { draft: true } : {}) };
  // Its language comes first, so its menu links go to the header and footer pages in it show (shared/shell-languages.ts).
  const language = op.language?.trim();
  if (language && !isLanguageCode(language)) fail(LANGUAGE_CODE_ERROR);
  if (language) page.language = language;
  // An imported page's address, live on the website it came from: kept working once the page moves (#3092).
  if (op.liveAddress) page.liveAddress = route.toLowerCase();
  // The layout's sections, from the theme that ships it (engine/theme-content.ts). The page is in the project first,
  // so a link in the layout to the page itself finds it.
  state.pages[id] = page;
  if (op.layoutId) addPageLayout(state, page, contentPack(state, op.layoutTheme), op.layoutId);
  // Listed after the page named, else at the end of the section of the page it is inside (#2693), so the Pages list
  // draws it there and not apart from it; a page inside none (or in one not listed) goes last.
  const order = state.site.pageOrder;
  const after = op.afterPageId ? order.indexOf(op.afterPageId) : -1;
  const at = after >= 0 ? after + 1 : newPageAt(Object.values(state.pages), order, route);
  if (at >= 0) order.splice(at, 0, id);
  else order.push(id);
  const nav = op.addToNavigation ? addPageToMenus(state, page) : {};
  return { pageId: id, route, ...nav };
}

/**
 * A shared menu a new link can join: the header's or footer's own `links` list (a copy of its design's while it has
 * none), while that list is the menu's own and has room at some level. Null when there is no such menu, it is filled
 * from somewhere else (a binding, or a list connected to a collection), or it is full.
 */
function openMenu(state: ProjectState, part: 'header' | 'footer', language?: string): { node: InstanceNode; schema: NonNullable<ReturnType<typeof shellMenu>>['schema']; list: Array<Record<string, unknown>>; room: MenuRoom } | null {
  // The menu of the header or footer pages in `language` show (shared/shell-languages.ts), else the site's language.
  const menu = shellMenu(state, part, language);
  const room = shellMenuRoom(state, part, language);
  // The top level and the submenus have room of their own (#1931): each caller checks the level its link goes at.
  if (!menu || !room || !(room.top || room.sub)) return null;
  // A menu its author locked (#2404) takes no link, as a full one takes none: the page is made without it.
  if (lockedAt(state.site.shell[part], menu.node.id)) return null;
  // A list still on its design's links starts from a copy of them: the design keeps its own.
  return { node: menu.node, schema: menu.schema, list: menu.node.props.links == null ? structuredClone(room.links) : room.links, room };
}

/** A new row of a menu, normalized as its list's rows are; null when its rows can't hold it (a short label limit, say). */
function menuRow(state: ProjectState, schema: NonNullable<ReturnType<typeof shellMenu>>['schema'], row: Record<string, unknown>): Record<string, unknown> | null {
  try {
    return normalizeItem(schema, row, state, schema.label) as Record<string, unknown>;
  } catch (e) {
    if (e instanceof EngineError) return null;
    throw e;
  }
}

/**
 * Append a top-level link to the shared footer's links (#1882), after the others: a page or a collection's index the
 * author asked to add to the site's menus. The footer keeps its own order. False (and nothing changed) when there is
 * no such list, it is full or filled from somewhere else, or its rows can't hold the link.
 */
function addToFooterLinks(state: ProjectState, label: string, link: LinkValue, language?: string): boolean {
  const menu = openMenu(state, 'footer', language);
  if (!menu?.room.top) return false;
  const { node, schema, list } = menu;
  // A top-level link, whatever a new row of a list that groups links starts as.
  const item = menuRow(state, schema, { label, link, ...(schema.fields.sub?.type === 'boolean' ? { sub: false } : {}) });
  if (!item) return false;
  node.props.links = [...list, item];
  return true;
}

/**
 * Add a new page to the site's menus: the header's, where its place in the menu says (a page inside another under
 * that page's link), and the footer's links for a page at the top level of Pages. Each menu takes it on its own, so a
 * full header still lets the footer take it; `addedToFooter` is left out for a page inside another, which the footer's
 * flat list doesn't take.
 */
function addPageToMenus(state: ProjectState, page: PageDoc): { addedToNavigation: boolean; addedToFooter?: boolean } {
  const addedToNavigation = addToHeaderNavigation(state, page);
  if (pageParents(Object.values(state.pages)).get(page.id)) return { addedToNavigation };
  return { addedToNavigation, addedToFooter: addToFooterLinks(state, page.navLabel || page.title, { type: 'page', target: page.id }, pageLanguage(state.site, page)) };
}

/**
 * Append a link to a page to the shared header's navigation list: its `links` list whose items are a label and
 * a link. Returns false (and changes nothing) when there is no such list, it is full or filled from somewhere else,
 * or its rows can't hold the link.
 */
export function addToHeaderNavigation(state: ProjectState, page: PageDoc): boolean {
  // The menu of the header the page shows, in its language (shared/shell-languages.ts).
  const menu = openMenu(state, 'header', pageLanguage(state.site, page));
  if (!menu) return false;
  const { node, schema, list, room } = menu;
  // A page inside another goes under the link to that page, when the menu has one and groups links.
  const slot = headerMenuSlot(state, list, page.id, { node, schema });
  // The bar and its submenus have room of their own: a full bar still takes a link in a submenu (#1931).
  if (!(slot.sub ? room.sub : room.top)) return false;
  // A menu that follows the pages takes it at its place in their order, at that level.
  const at = followsPageOrder(state) ? followingSlot(state, list, page.id, slot, undefined, { node, schema }) : slot.index;
  const item = menuRow(state, schema, { label: page.navLabel || page.title, link: { type: 'page', target: page.id }, ...(slot.sub ? { sub: true } : {}) });
  if (!item) return false;
  node.props.links = [...list.slice(0, at), item, ...list.slice(at)];
  return true;
}

/**
 * Add a link to a collection's index to the shared header's navigation list and to the footer's links, each as a
 * top-level link after the others, named by the collection's name, or "Blog" for the blog still under its ready-made
 * name ("Posts"). Each menu takes it on its own; false for one (and it unchanged) when it has no such list, it is
 * full or filled from somewhere else, or the collection has no index for the link to go to.
 */
export function addIndexToMenus(state: ProjectState, collectionId: string): { addedToNavigation: boolean; addedToFooter: boolean } {
  const c = own(state.collections, collectionId);
  if (!c || !hasArchivePages(c.settings)) return { addedToNavigation: false, addedToFooter: false };
  // A renamed blog ("Journal") keeps its own name in the menu (#1311).
  const label = indexNavLabel(collectionId, c.settings.name);
  const link: LinkValue = { type: 'collection', target: collectionId };
  return { addedToNavigation: addIndexToHeaderNavigation(state, label, link), addedToFooter: addToFooterLinks(state, label, link) };
}

function addIndexToHeaderNavigation(state: ProjectState, label: string, link: LinkValue): boolean {
  const menu = openMenu(state, 'header');
  // The link goes at the top level, so it needs room there (#1931).
  if (!menu?.room.top) return false;
  const { node, schema, list } = menu;
  // A top-level link, whatever a new row of a menu that groups links starts as.
  const item = menuRow(state, schema, { label, link, ...(schema.fields.sub?.type === 'boolean' ? { sub: false } : {}) });
  if (!item) return false;
  node.props.links = [...list, item];
  return true;
}

/** The words a menu link to a collection's index starts with: its name, or "Blog" for the blog under its ready-made name. */
export function indexNavLabel(collectionId: string, name: string): string {
  return collectionId === POSTS_COLLECTION_ID && (name === POSTS_PRESET_NAME || !name) ? 'Blog' : name;
}

/**
 * After a collection is renamed, the shared header's and footer's menu links to its index that still read as the link
 * it was given (`from`) take the new name's words (`to`), as the rest of the editor does (#1792). A link the author
 * worded themselves keeps its words, and so does one whose menu can't hold the new ones (a short label limit).
 */
export function relabelIndexLinks(state: ProjectState, collectionId: string, from: string, to: string) {
  if (from === to) return;
  // A menu label keeps a line break in a name as a space, so labels are compared word for word.
  const words = (t: string) => t.replace(/\s+/g, ' ').trim();
  // Every language's own header and footer too (shared/shell-languages.ts).
  for (const menu of [...shellMenus(state, 'header'), ...shellMenus(state, 'footer')]) {
    const { node, schema } = menu;
    const list = node.props.links;
    // A menu filled from somewhere else shows no links of its own; one still on its design's defaults links no index.
    if (!Array.isArray(list) || (node.listSources && Object.hasOwn(node.listSources, 'links'))) continue;
    let changed = false;
    const next = list.map((item: Record<string, unknown>) => {
      const link = item?.link as { type?: unknown; target?: unknown; term?: unknown } | undefined;
      // A link to one of its terms' archives reads as the term, not the collection (#3140).
      if (link?.type !== 'collection' || link.target !== collectionId || link.term || typeof item.label !== 'string' || words(item.label) !== words(from)) return item;
      let label: unknown;
      try {
        label = normalizeScalar(schema.fields.label, to, state, `${schema.label} → ${schema.fields.label.label}`, item.label);
      } catch (e) {
        if (e instanceof EngineError) return item;
        throw e;
      }
      changed = true;
      return { ...item, label };
    });
    if (changed) node.props.links = next;
  }
}

export function pageUpdate(state: ProjectState, op: Op<'page.update'>, ctx: ApplyContext = {}): OpResult {
  const page = own(state.pages, op.pageId) ?? fail(`Page "${op.pageId}" does not exist.`);
  let moved: RouteMove[] | undefined;
  if (op.title !== undefined) page.title = op.title.trim();
  // Whether the page is a draft is settled before it moves: a draft keeps an old address kept at its new one working.
  const wasDraft = isDraftPage(state, page);
  if (op.draft !== undefined) {
    if (op.draft && page.id === state.site.homePageId) fail('The Home page cannot be a draft. Make another page Home first.');
    if (op.draft) page.draft = true;
    else delete page.draft;
  }
  if (op.route !== undefined) {
    const plan = planPageAddress(state, page.id, op.route);
    if ('error' in plan) fail(plan.error);
    const was = pageAncestors(state, page.route);
    // The pages inside it move with it, and every exported address left behind keeps working for its page.
    movePages(state, plan.moves, ctx.addressesAtStart);
    relistMovedPages(state, page.id, plan.moves, was);
    if (plan.moves.length > 1) moved = plan.moves;
  }
  // A draft published takes over an old address kept where it is now (one it moved to has been taken over already).
  if (wasDraft && !isDraftPage(state, page)) claimRoute(state, page.route);
  if (op.importedFrom !== undefined) page.importedFrom = op.importedFrom;
  // An imported page's address, live on the website it came from (#3092), as a new one's is on page.create (#3097).
  if (op.liveAddress) page.liveAddress = page.route.toLowerCase();
  if (op.navLabel !== undefined) page.navLabel = op.navLabel || undefined;
  // A page whose search settings were written by hand as something else starts them afresh before any is set, so what
  // this edit saves there (its structured data, and a search setting beside it) keeps.
  if (op.structuredData !== undefined && (!page.seo || typeof page.seo !== 'object' || Array.isArray(page.seo))) page.seo = {};
  if (op.seoTitle !== undefined) page.seo.title = op.seoTitle || undefined;
  if (op.description !== undefined) page.seo.description = op.description || undefined;
  if (op.noindex !== undefined) page.seo.noindex = op.noindex || undefined;
  if (op.searchHidden !== undefined) page.seo.searchHidden = op.searchHidden || undefined;
  if (op.showHeader !== undefined) page.showHeader = op.showHeader;
  if (op.showFooter !== undefined) page.showFooter = op.showFooter;
  if (op.preferStaticHtml !== undefined) {
    if (op.preferStaticHtml) page.preferStaticHtml = true;
    else delete page.preferStaticHtml;
  }
  if (op.language !== undefined) {
    const language = op.language.trim();
    if (language && !isLanguageCode(language)) fail(LANGUAGE_CODE_ERROR);
    if (language) page.language = language;
    else delete page.language;
  }
  // Reviewed against its other versions' newer changes: nothing is left to review until one changes again.
  if (op.translationUpToDate) delete page.translationReview;
  if (op.linkTranslationTo !== undefined) {
    if (op.linkTranslationTo === null) leaveTranslations(state, page);
    else linkTranslation(state, page, op.linkTranslationTo);
  }
  // The language and the link are checked together, so one edit can both set a copy's language and link it.
  if (op.language !== undefined || op.linkTranslationTo) {
    const group = translationGroup(page);
    const clash = group ? translationClash(state, group) : null;
    if (clash) fail(translationClashMessage(clash));
  }
  if (op.socialImage !== undefined) {
    if (op.socialImage && own(state.assets.assets, op.socialImage)?.kind !== 'image') fail('Social image asset not found.');
    if (op.socialImage) page.seo.socialImage = op.socialImage;
    else delete page.seo.socialImage;
  }
  if (op.canonical !== undefined) {
    const canonical = checkCanonicalUrl(op.canonical);
    if (!canonical.ok) fail(`“${page.title}”: ${canonical.message}`);
    else if (canonical.url) page.seo.canonical = canonical.url;
    else delete page.seo.canonical;
  }
  if (op.updatedAt === null) delete page.updatedAt;
  else if (op.updatedAt !== undefined) {
    if (!isCalendarDate(op.updatedAt)) fail(`The revision date "${op.updatedAt}" is not a calendar date written YYYY-MM-DD.`);
    page.updatedAt = op.updatedAt;
  }
  if (op.structuredData !== undefined) {
    const next = patchPageStructuredData(page.seo.structuredData, op.structuredData);
    if (!next.ok) fail(`“${page.title}”: ${next.message}`);
    else if (next.value) page.seo.structuredData = next.value;
    else delete page.seo.structuredData;
  }
  return moved ? { route: page.route, moved } : { route: page.route };
}

/**
 * Give pages the addresses `moves` plans. Each published one takes over any old address kept at its new one (a draft
 * leaves it working, see claimRoute), and each exported address a page left that no page now uses is kept working for
 * it, so old links and bookmarks still arrive (a page moved again keeps every earlier address leading to where it is
 * now, because kept addresses name the page). An address no export delivered for the page was never given to anyone:
 * correcting it leaves nothing behind.
 */
function movePages(state: ProjectState, moves: RouteMove[], atStart?: ReadonlySet<string>) {
  for (const m of moves) state.pages[m.pageId].route = m.to;
  for (const m of moves) if (!isDraftPage(state, state.pages[m.pageId])) claimRoute(state, m.to);
  const used = new Set(Object.values(state.pages).map((p) => p.route.toLowerCase()));
  // Not an address the page only passed through in this batch, nor one that is not a valid route (a hand-written
  // one), which could not be kept working.
  const keep = (m: RouteMove) => !used.has(m.from.toLowerCase()) && redirectIndex(state, m.from) < 0 && (!atStart || atStart.has(m.from.toLowerCase())) && !validateRoute(m.from) && wasPublishedFor(state, m.from, m.pageId);
  const kept = moves.filter(keep).map((m) => ({ from: m.from, pageId: m.pageId }));
  if (kept.length) state.site.redirects = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), ...kept];
}

/** The pages whose addresses are folders above `route`, nearest first. Home ("/") holds no pages. */
function pageAncestors(state: ProjectState, route: string): string[] {
  const byRoute = new Map(Object.values(state.pages).filter((p) => p.route !== '/').map((p) => [p.route.toLowerCase(), p.id]));
  const out: string[] = [];
  for (let folder = routeFolder(route); folder; folder = routeFolder(folder)) {
    const id = byRoute.get(folder.toLowerCase());
    if (id) out.push(id);
  }
  return out;
}

/**
 * A page that moved into another page's folder is listed with that page's section, and the pages inside it follow
 * it there in their order: listed where it was, it would sit inside a section it is no longer in, and the Pages list
 * would draw it (and every page after it in that section) apart from its section (#2294). A page taken out to a
 * section above is listed straight after the section it left, so the pages beside it keep their places, unless that
 * section is drawn apart from the one it joins. Pages already in the folder it moved to are inside it now, and join
 * it. A page that keeps its parent, with no pages joining it, stays where it is listed.
 */
function relistMovedPages(state: ProjectState, pageId: string, moves: RouteMove[], was: string[]) {
  const order = state.site.pageOrder;
  if (!moves.length || !order.includes(pageId)) return;
  const route = state.pages[pageId].route;
  const parent = pageAncestors(state, route)[0];
  const moving = new Set(moves.map((m) => m.pageId));
  for (const id of order) if (!moving.has(id) && routeWithin(state.pages[id]?.route ?? '', route)) moving.add(id);
  const stays = parent === was[0];
  if (stays && moving.size === moves.length) return;
  // Each page of the branch after the page it is inside, even one listed before it, the rest in their order.
  const ids = order.filter((id) => moving.has(id));
  const block = pageRows(Object.fromEntries(ids.map((id) => [id, state.pages[id]])), ids).map((r) => r.id);
  const rest = order.filter((id) => !moving.has(id));
  const sectionEnd = (id: string) => sectionEndOf(rest, (x) => state.pages[x]?.route, id);
  let at: number;
  if (stays) at = order.slice(0, order.indexOf(pageId)).filter((id) => !moving.has(id)).length;
  else {
    // Out to a section it was inside (or the top level): after the section it left at that level, when that is drawn
    // inside the section it joins. Into another page, or a section left apart from it: at the end of that section.
    const left = was[parent === undefined ? was.length - 1 : was.indexOf(parent) - 1];
    const start = parent === undefined ? -1 : rest.indexOf(parent);
    const end = parent === undefined ? -1 : sectionEnd(parent);
    const from = left === undefined ? -1 : rest.indexOf(left);
    at = from >= 0 && (parent === undefined || (from > start && from < end)) ? sectionEnd(left!) : end;
  }
  if (at < 0) return;
  rest.splice(at, 0, ...block);
  state.site.pageOrder = rest;
}

/** Make two pages versions of each other: one joins the other's translations, or the two start a set of their own. */
function linkTranslation(state: ProjectState, page: PageDoc, otherId: string) {
  if (otherId === page.id) fail('Choose another page as its translation.');
  const other = own(state.pages, otherId) ?? fail('The page to link as a translation does not exist.');
  // A key left on one page alone (in a document written by hand) is no set: the page joins as if it had none.
  const mine = linkedGroup(state, page);
  const theirs = linkedGroup(state, other);
  if (mine && theirs && mine !== theirs) fail(`“${page.title}” and “${other.title}” each already have other translations. Unlink one of them first.`);
  const group = mine ?? theirs ?? newId('tr');
  page.translationGroup = group;
  other.translationGroup = group;
}

/** Take a page out of its translations. A page left on its own is no longer a translation of anything. */
function leaveTranslations(state: ProjectState, page: PageDoc) {
  const group = translationGroup(page);
  delete page.translationGroup;
  // Nothing it was behind, nor anything behind it, follows it out: joining a set again starts afresh (#2127).
  delete page.translationReview;
  if (!group) return;
  const rest = translationMembers(state, group);
  for (const p of rest) {
    const review: unknown = p.translationReview;
    if (review && typeof review === 'object' && !Array.isArray(review) && Object.hasOwn(review, page.id)) delete (review as Record<string, unknown>)[page.id];
  }
  if (rest.length === 1) delete rest[0].translationGroup;
}

/**
 * Give a shared part a version of its own for a language (src/shared/shell-languages.ts): a copy of the top-level nodes
 * that language's pages show now, marked with it. The copy keeps their anchors, as no page shows both.
 */
export function shellLocalize(state: ProjectState, op: Op<'shell.localize'>): OpResult {
  const tree = state.site.shell[op.part];
  const language = shellLanguageMark(op.language);
  if (!isShellLanguageMark(language)) fail(LANGUAGE_CODE_ERROR);
  const what = op.part === 'header' ? 'header' : 'footer';
  const name = languageLabel(language);
  if (languageKey(language) === languageKey(siteLanguage(state.site)))
    fail(`Pages in the site's language (${siteLanguage(state.site)}) show the ${what} every language without one of its own shows: change that one instead.`);
  const inLanguage = (code: string) => shellMarkFor([language], code, siteLanguage(state.site)) === language;
  // A collection's pages show it too, in the collection's language.
  if (!Object.values(state.pages).some((p) => inLanguage(pageLanguage(state.site, p))) && !Object.values(state.collections ?? {}).some((c) => c?.settings && inLanguage(collectionLanguage(state, c.settings))))
    fail(`No page or collection is in ${name} yet: set a page's language to it first (page.update language).`);
  if (shellLanguages(tree).includes(language)) fail(`The ${what} already has a version of its own for ${name}. Edit that one.`);
  const shown = shownShellRoots(tree, language, siteLanguage(state.site));
  if (!shown.length) fail(`The ${what} has nothing for ${name} pages to show yet.`);
  const groups = new Map<string, string>();
  // Each node copied, by the ID it was copied from: the editor selects the copy of what was selected.
  const copies = new Map<string, string>();
  const nodeIds = shown.map((id) => {
    const copy = copySubtree(tree, tree, id, state, groups, true, copies);
    tree.nodes[copy].language = language;
    return copy;
  });
  tree.rootIds.push(...nodeIds);
  return { nodeIds, copies: Object.fromEntries(copies) };
}

/**
 * After content moves in the shared header or footer: `roots` (now at its top level) show in `language` (none: in every
 * language without its own), and the rest of `moved` sit inside other nodes, where nothing is marked.
 */
export function markShellRoots(tree: NodeTree, roots: readonly string[], language: string | undefined, moved: readonly string[]) {
  for (const id of moved) {
    const node = own(tree.nodes, id);
    if (!node) continue;
    if (language && roots.includes(id)) node.language = language;
    else delete node.language;
  }
}

/** Remove a shared part's version of its own for a language: its pages show the one every other language shows again. */
export function shellUnlocalize(state: ProjectState, op: Op<'shell.unlocalize'>): OpResult {
  const tree = state.site.shell[op.part];
  const language = shellLanguageMark(op.language);
  const marked = tree.rootIds.filter((id) => shellLanguage(own(tree.nodes, id)) === language);
  if (!marked.length) fail(`The ${op.part} has no version of its own for ${languageLabel(language)}.`);
  for (const id of marked) removeNode(tree, id);
  // Its pages show the shared version now, beside the other part they showed: an anchor in both would be one ID twice.
  const site = siteLanguage(state.site);
  // Only languages with a page that shows both parts; the site's own on an entry's and the not-found page too.
  const both = Object.values(state.pages).filter((p) => p.showHeader !== false && p.showFooter !== false);
  for (const shown of new Set([site, ...both.map((p) => pageLanguage(state.site, p))])) {
    const header = new Set(Object.values(shellFor(state.site.shell.header, shown, site).nodes).flatMap((n) => (n.anchor ? [n.anchor] : [])));
    const twice = Object.values(shellFor(state.site.shell.footer, shown, site).nodes).find((n) => n.anchor && header.has(n.anchor));
    if (twice) fail(`${englishLanguageName(shown)} pages would then show the anchor “${twice.anchor}” in both the header and the footer. Give one of them another anchor first.`);
  }
  return { removed: marked };
}

/** A language as an author reads it: "Spanish (es)", or the code alone. */
function languageLabel(code: string): string {
  const name = englishLanguageName(code);
  return name !== code ? `${name} (${code})` : code;
}

/** Copy a node subtree from one tree into another, allocating new IDs. Returns the new root ID. */
export function copySubtree(from: NodeTree, to: NodeTree, nodeId: string, state: ProjectState, groups = new Map<string, string>(), keepAnchors = false, copied?: Map<string, string>): string {
  const idMap = new Map<string, string>();
  for (const id of subtreeIds(from, nodeId)) idMap.set(id, newId('n'));
  for (const [id, nid] of idMap) copied?.set(id, nid);
  // A copied detached gallery is a gallery of its own: its images move through the viewer together, apart. Copies made
  // together (a page's sections) share one map, so a gallery spread over them stays one.
  for (const [oldId, nid] of idMap) {
    const n = clone(from.nodes[oldId]);
    n.id = nid;
    const group = n.detachedFrom?.group;
    if (typeof group === 'string') {
      if (!groups.has(group)) groups.set(group, `${newId('g')}${group.includes('|') ? group.slice(group.indexOf('|')) : ''}`);
      n.detachedFrom!.group = groups.get(group);
    }
    // Copies never reuse an anchor: HTML IDs must stay unique. A language's own header or footer keeps them, as no page
    // shows it beside the one it was copied from (shellLocalize).
    if (from === to && !keepAnchors) delete n.anchor;
    // A copy is the author's to change: it is never locked. A language's own header or footer keeps the lock, as it
    // takes the original's place on that language's pages (#2404).
    if (!keepAnchors) delete n.locked;
    if (n.kind === 'element' || n.kind === 'repeat') n.children = n.children.map((c) => idMap.get(c) ?? c);
    if (n.kind === 'slot' && Array.isArray(n.children)) n.children = n.children.map((c) => idMap.get(c) ?? c);
    if (n.kind === 'instance') {
      if (n.slots) for (const k of Object.keys(n.slots)) n.slots[k] = slotChildren(n, k).map((c) => idMap.get(c) ?? c);
      const def = state.components[n.definitionId];
      if (def) {
        const before = n.props;
        n.props = freshListIds(def.properties, n.props);
        remapItemStyles(n, before);
        remapDetailKeeps(n, before);
        remapChoiceSources(n, before);
      }
    }
    to.nodes[nid] = n;
  }
  return idMap.get(nodeId)!;
}

/**
 * A copy's list items get new IDs; its item styles move to the new IDs of the same items. A list the placement does
 * not hold itself (the definition's defaults) keeps its IDs, and so do the styles of its items.
 */
function remapItemStyles(n: InstanceNode, before: Record<string, unknown>) {
  if (!n.itemOverrides) return;
  for (const entry of Object.values(n.itemOverrides)) {
    const from = before[entry.list];
    const to = n.props[entry.list];
    if (!Array.isArray(from) || !Array.isArray(to) || from === to) continue;
    const ids = new Map<string, string>();
    from.forEach((it, i) => {
      const old = (it as ListItem | undefined)?.id;
      const next = (to[i] as ListItem | undefined)?.id;
      if (typeof old === 'string' && typeof next === 'string' && !ids.has(old)) ids.set(old, next);
    });
    entry.items = Object.fromEntries(Object.entries(entry.items ?? {}).flatMap(([id, rs]) => (ids.has(id) ? [[ids.get(id)!, rs]] : [])));
  }
  pruneEmptyItemStyles(n);
}

/** A copy's form questions get new IDs; the collections their choices come from follow them to the new IDs. */
function remapChoiceSources(n: InstanceNode, before: Record<string, unknown>) {
  if (!n.choiceSources) return;
  const from = before.fields;
  const to = n.props.fields;
  if (!Array.isArray(from) || !Array.isArray(to) || from === to) return;
  const ids = new Map<string, string>();
  from.forEach((it, i) => {
    const old = (it as ListItem | undefined)?.id;
    const next = (to[i] as ListItem | undefined)?.id;
    if (typeof old === 'string' && typeof next === 'string' && !ids.has(old)) ids.set(old, next);
  });
  n.choiceSources = Object.fromEntries(Object.entries(n.choiceSources).flatMap(([id, c]) => (ids.has(id) ? [[ids.get(id)!, c]] : [])));
  if (!Object.keys(n.choiceSources).length) delete n.choiceSources;
}

/** Item styles in a subtree about to become part of a component definition, where every placement shares its items. */
export function refuseItemStylesInto(state: ProjectState, tree: NodeTree, ids: string[], what: string) {
  for (const id of ids) {
    const n = tree.nodes[id];
    if (n?.kind !== 'instance' || !n.itemOverrides) continue;
    const def = own(state.components, n.definitionId);
    const styled = Object.keys(n.itemOverrides).find((p) => liveItemStyles(def, n, p));
    if (!styled || !def) continue;
    const list = def.properties[n.itemOverrides[styled].list];
    const items = list?.type === 'list' ? list.itemLabel.toLowerCase() : 'item';
    fail(`"${n.name ?? def.name}" has a ${items} styled on its own. Reset it to the shared style first: ${what}`);
  }
}

export function pageDuplicate(state: ProjectState, op: Op<'page.duplicate'>): OpResult {
  const src = own(state.pages, op.pageId) ?? fail(`Page "${op.pageId}" does not exist.`);
  const title = op.title?.trim() || `${src.title} copy`;
  const id = newId('pg');
  // A copy sits beside its original, in the same folder.
  const page: PageDoc = { ...clone(src), id, title, route: autoRoute(state, title, 'page', undefined, routeFolder(src.route) ?? '/'), rootIds: [], nodes: {} };
  // A copy is in the same language until it is translated: it is nobody's translation yet.
  delete page.translationGroup;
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
  // After the original's whole section: a copy spliced between it and its first child would break the children out of it.
  const order = state.site.pageOrder;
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
function sectionsOnReplacement(state: ProjectState, page: PageDoc, replacementId: string, uses: PageLinkUse[], choices: Op<'page.remove'>['sectionReplacements']): (anchor: string) => string {
  const ids = pageIds(state, replacementId);
  const title = state.pages[replacementId].title;
  const incoming = new Set(uses.map((u) => u.link.anchor).filter(Boolean));
  const chosen = new Map<string, string>();
  for (const c of choices ?? []) {
    const from = c.from.replace(/^#/, '');
    const to = c.to.replace(/^#/, '');
    if (!incoming.has(from)) fail(`No link to "${page.title}" goes to #${from}.`);
    if (chosen.has(from)) fail(`Links to #${from} were given more than one section.`);
    if (to && !ids.has(to)) fail(`"${title}" has no section with the ID "${to}". Choose one of its sections, or "" for the top of the page.`);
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
    if (op.sectionReplacements !== undefined) fail('Links to the Home page open the top of the new blank Home page: no sections can be chosen.');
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
  else if (isHome && op.replacementPageId && op.replacementPageId !== page.id && own(state.pages, op.replacementPageId)) dropHeaderLinks(state, page.id, op.replacementPageId);
  const all = pageLinkUses(state, page.id);
  // Page lists' cards for this page go with it; every other link is pointed at the replacement.
  const cards = all.filter((u) => u.card);
  const uses = all.filter((u) => !u.card);
  const refs = uses.length;
  if (op.replacementPageId && !own(state.pages, op.replacementPageId)) fail('The replacement page does not exist.');
  if (op.replacementPageId === page.id) fail('The replacement must be a different page.');
  if (refs && !op.replacementPageId && !op.newHome)
    throw new EngineError('VALIDATION_FAILED', `${refs} link${refs === 1 ? '' : 's'} point to "${page.title}". Choose a replacement page for them.`, { references: refs });
  // A synced entry's links are its source's: pointed elsewhere here, the next sync would bring back one going nowhere.
  refuseSyncedHolders(state, uses, `"${page.title}"`);
  if (op.sectionReplacements?.length && !op.replacementPageId) fail('Sections for links can only be chosen on a replacement page.');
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
    if (state.pages[next].draft === true) fail(`"${state.pages[next].title}" is a draft and cannot become the Home page. Publish it first, or choose a published page.`);
    dropAddress(state, state.pages[next].route, { pageId: next });
    state.pages[next].route = '/';
    state.site.homePageId = next;
  }
  if (op.replacementPageId && section)
    for (const { link } of uses) {
      link.target = op.replacementPageId;
      const anchor = link.anchor ? section(link.anchor) : '';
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
  const page: PageDoc = { schemaVersion: SCHEMA_VERSION, id, title: 'Home', route: '/', seo: {}, showHeader: true, showFooter: true, rootIds: [], nodes: {} };
  state.pages[id] = page;
  state.site.homePageId = id;
  return page;
}

/** What making a page Home changes: the addresses that move, and the old address kept working, if any. */
export type HomeChange = { moved: RouteMove[]; kept?: string };

/**
 * Make `pageId` the Home page. It moves to "/" and the previous Home page moves to an address of its own. With
 * `keepOldAddress`, the page's old address keeps working and sends visitors on, so old links and bookmarks still
 * reach it. That address is kept before the previous Home's is chosen, so the previous Home can never take it.
 */
export function pageSetHome(state: ProjectState, pageId: string, keepOldAddress: boolean, atStart?: ReadonlySet<string>): HomeChange {
  const page = own(state.pages, pageId) ?? fail(`Page "${pageId}" does not exist.`);
  if (state.site.homePageId === pageId) return { moved: [] };
  if (page.draft === true) fail(`"${page.title}" is a draft. Publish it before making it the Home page.`);
  const old = own(state.pages, state.site.homePageId);
  const vacated = page.route;
  const moved: RouteMove[] = [{ pageId, from: vacated, to: '/' }];
  page.route = '/';
  state.site.homePageId = pageId;
  // Only an exported address the page was served at when the batch began, as a move keeps (see movePages).
  const keep = keepOldAddress && (!atStart || atStart.has(vacated.toLowerCase())) && !validateRoute(vacated) && wasPublishedFor(state, vacated, pageId);
  if (keep) state.site.redirects = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), { from: vacated, pageId }];
  // Told not to keep it, it stays gone, however the page leaves Home later.
  else if (!keepOldAddress) dropAddress(state, vacated, { pageId });
  if (old) {
    // Home was published whatever its document said: it stays published at its new address.
    delete old.draft;
    const from = old.route;
    old.route = autoRoute(state, old.title, 'previous-home', old.id);
    claimRoute(state, old.route);
    moved.push({ pageId: old.id, from, to: old.route });
  }
  return keep ? { moved, kept: vacated } : { moved };
}

/** What making `pageId` Home would change, without changing anything. */
export function planHomeChange(state: ProjectState, pageId: string, keepOldAddress: boolean): HomeChange {
  const draft: ProjectState = { ...state, site: clone(state.site), pages: Object.fromEntries(Object.entries(state.pages).map(([id, p]) => [id, { ...p }])) };
  return pageSetHome(draft, pageId, keepOldAddress);
}
