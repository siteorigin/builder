/**
 * A page document put in place of the project's, whole, as restoring a page of a saved version (#4619) and adopting a
 * page of a design variation (#5177) do: at the address it brings, with the site's addresses kept working around it,
 * and listed among the pages if it was not.
 */
import type { PageDoc, ProjectState } from '@shared/types';
import { newPageAt, parentFirstOrder } from '@shared/page-tree';
import { movePages } from './apply-pages';
import { claimRoute } from './apply-helpers';
import { isDraftPage } from './published-state';

/**
 * `next`, whose page `pageId` is `doc` now (`was` the page it had there before, if any), with the rest of the site made
 * to match it: back at an address it had, or published there again, an old address kept working there (for it, after it
 * moved, or for another page) is taken over, and one it leaves is kept working for it, as moving it there or publishing
 * it (page.update) does; a draft leaves an old address kept at its own working. Gone from the list of pages since, it
 * is listed again where a new page at its address goes, inside the page above it, with the pages inside it that stayed
 * after it, as the Pages list has them. `next.site` is replaced, never changed in place, when any of that changes it.
 */
export function placePage(next: ProjectState, pageId: string, doc: PageDoc, was: PageDoc | undefined): void {
  const moved = was !== undefined && doc.route !== was.route;
  const claims = !isDraftPage(next, doc) && (!was || isDraftPage(next, was));
  if (moved || claims) {
    next.site = { ...next.site, ...(Array.isArray(next.site.redirects) ? { redirects: [...next.site.redirects] } : {}) };
    if (moved) movePages(next, [{ pageId, from: was.route, to: doc.route }]);
    else claimRoute(next, doc.route);
  }
  if (!next.site.pageOrder.includes(pageId)) {
    const order = [...next.site.pageOrder];
    const at = newPageAt(Object.values(next.pages), order, doc.route);
    order.splice(at < 0 ? order.length : at, 0, pageId);
    const routeOf = (id: string) => (Object.hasOwn(next.pages, id) ? next.pages[id].route : undefined);
    next.site = { ...next.site, pageOrder: parentFirstOrder(order, routeOf) ?? order };
  }
}
