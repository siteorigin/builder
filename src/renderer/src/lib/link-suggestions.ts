import type { ProjectState } from '@shared/types';
import { linkIndexes } from './link-indexes';

/**
 * The collections' indexes a link field suggests by their addresses (#6930): none at an address a page has, which a
 * typed address is read back as (a hand-edited project can hold both).
 */
export function suggestedIndexes(state: ProjectState): ReturnType<typeof linkIndexes> {
  const taken = new Set(Object.values(state.pages).map((p) => p.route.toLowerCase()));
  return linkIndexes(state).filter((x) => !taken.has(x.route.toLowerCase()));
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
