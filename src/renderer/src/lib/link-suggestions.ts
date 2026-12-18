import type { ProjectState } from '@shared/types';
import { hasStorefront } from '@engine/storefront-templates';
import { storefrontTarget } from '@shared/storefront/routes';
import { linkIndexes } from './link-indexes';

/**
 * The collections' indexes a link field suggests by their addresses (#6930): none at an address that can be read back
 * as something else, a page's (a hand-edited project can hold both) or one of the storefront's, which live writing reads
 * before an index.
 */
export function suggestedIndexes(state: ProjectState): ReturnType<typeof linkIndexes> {
  const taken = new Set(Object.values(state.pages).map((p) => p.route.toLowerCase()));
  const shop = hasStorefront(state.site);
  return linkIndexes(state).filter((x) => !taken.has(x.route.toLowerCase()) && !(shop && storefrontTarget(x.route)));
}

/** What the page's own link field suggests: the site's pages, in the editor's order, then its collections' indexes. */
export function canvasLinkPages(state: ProjectState | undefined): Array<{ title: string; route: string; index?: true }> {
  if (!state) return [];
  return [
    ...state.site.pageOrder
      .filter((p) => Object.hasOwn(state.pages, p))
      .map((p) => ({ title: state.pages[p].title, route: state.pages[p].route })),
    ...suggestedIndexes(state).map((x) => ({ title: x.name, route: x.route, index: true as const }))
  ];
}
