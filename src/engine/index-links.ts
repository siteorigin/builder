/**
 * What becomes of the links to a collection's index as its settings turn the index off (#6929): pointed at a page the
 * author chose, and taken out of the header and footer menus when they said so, in the same change as the settings.
 * Links to the archives of the collection's terms and authors, and to its entries, are never among them.
 */
import type { Op } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';
import { dropIndexItems, indexMenuItems, keepHeaderOrder, menuBefore } from './header-order';
import { refuseLockedNodes } from './locks';
import { indexLinkUses, pointAtPage, type PageLinkUse } from './page-links';
import { isDraftPage } from './published-state';
import type { ReviewBaseline } from './translation-review';
import { fail, shellMenus } from './tree';

export type IndexLinks = NonNullable<Op<'collection.update'>['indexLinks']>;

/** The links that header and footer menus can let go of, of those to the index of `collectionId`. */
function removableIndexLinks(state: ProjectState, collectionId: string): Set<unknown> {
  return new Set(indexMenuItems(state, collectionId).flatMap(({ items }) => items.map((it) => it.link)));
}

/** The links to the index of `collectionId` that `choice` changes. */
export function indexLinksChanged(state: ProjectState, collectionId: string, choice: IndexLinks): PageLinkUse[] {
  const uses = indexLinkUses(state, collectionId);
  if (choice.pageId !== undefined) return uses;
  const menus = choice.removeMenuItems ? removableIndexLinks(state, collectionId) : new Set();
  return uses.filter((u) => menus.has(u.link));
}

/** Changes the links to the index of `collectionId` as `choice` says. Any it leaves are for the caller to refuse. */
export function settleIndexLinks(state: ProjectState, collectionId: string, choice: IndexLinks, review?: ReviewBaseline): void {
  const { pageId } = choice;
  if (pageId !== undefined) {
    const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
    if (!page) fail('The page chosen for the links to the index does not exist.');
    else if (isDraftPage(state, page)) fail(`"${page.title}" is a draft, so links to the index can't go to it. Choose a published page.`);
  }
  // A collection's settings reach locked content as the site's own; a link held there is the content itself (#2404).
  refuseLockedNodes(
    state,
    indexLinksChanged(state, collectionId, choice).flatMap((u) => (u.nodeId ? [{ owner: u.owner as OwnerRef, nodeId: u.nodeId }] : []))
  );
  if (choice.removeMenuItems) dropIndexItems(state, collectionId);
  if (pageId === undefined) return;
  const point = (uses: PageLinkUse[]) =>
    pointAtPage(
      uses.map((u) => u.link),
      pageId
    );
  const uses = indexLinkUses(state, collectionId);
  const before = menuBefore(state);
  point(uses);
  // A locked header showing its design's own list holds none of those links, but following the pages may give it a list
  // of its own in another order: asked of the step that does it after every edit, on a copy.
  const ordered = { ...state, site: structuredClone(state.site) };
  keepHeaderOrder(ordered, before);
  const listed = new Set(shellMenus(ordered, 'header').flatMap((menu) => (menu.node.props.links === undefined ? [] : [menu.node.id])));
  refuseLockedNodes(
    state,
    shellMenus(state, 'header')
      .filter((menu) => menu.node.props.links === undefined && listed.has(menu.node.id))
      .map((menu) => ({ owner: { kind: 'shell', id: 'header' }, nodeId: menu.node.id }))
  );
  // No edit of the pages that held them: their translations' review stays as it was, as when a page is deleted.
  review?.repeat(uses, (s) => indexLinkUses(s, collectionId), point);
}
