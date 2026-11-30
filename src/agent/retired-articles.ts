import { getTheme, isRetiredComponent } from '@catalogue/index';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';

/** Where news goes instead of a dated article page (#2318, #1423). */
export const NEWS_IS_POSTS =
  'News, announcements and blog posts are entries of the "posts" collection, never pages: write each with upsert_collection_entry, after define_collection { action: "create", collectionId: "posts" } when the project has no posts collection yet. A list of them on a page is a blog section such as blog.grid.';

/**
 * Whether a definition ID names the theme's retired Article header or News list, installed or still in the catalogue.
 * A project component made from one (Make unique, Edit everywhere) is the author's own design, and stays theirs to place.
 */
function retiredDefinition(state: ProjectState, definitionId: string | undefined): string | null {
  if (definitionId === undefined) return null;
  const def = Object.hasOwn(state.components, definitionId) ? state.components[definitionId] : getTheme(state.site.themeId).components.find((c) => c.id === definitionId);
  return def && def.owner === 'theme' && isRetiredComponent(def.componentId) ? def.componentId : null;
}

/**
 * A retired design a managed component's new design places where its current one does not: a placement is kept by its
 * node, so a rebuild keeps one it already had, and a second one beside it is new.
 */
function newRetiredReferences(state: ProjectState, op: Extract<EditOperation, { type: 'component.upsert' }>): string | null {
  const current = op.definitionId !== undefined && Object.hasOwn(state.components, op.definitionId) ? state.components[op.definitionId] : undefined;
  const nodes = current?.tree?.nodes ?? {};
  const had = (id: string, definitionId: string) => Object.hasOwn(nodes, id) && nodes[id].kind === 'instance' && (nodes[id] as { definitionId: string }).definitionId === definitionId;
  for (const n of op.nodes) if (n.kind === 'instance' && !had(n.id, n.definitionId)) {
    const retired = retiredDefinition(state, n.definitionId);
    if (retired) return retired;
  }
  return null;
}

/**
 * Why a batch from the assistant is refused for making or editing a dated article page, or for placing the Article
 * header or News list (#2318); null when it does neither. Pages that already hold article details still open, render
 * and take every other change: only the article details themselves, the article starter and new placements of the
 * retired sections are out of reach. The engine still takes them until the data model goes (#2320).
 */
export function retiredArticleProblem(state: ProjectState, operations: readonly EditOperation[]): string | null {
  const notPlaced = (componentId: string) => `"${componentId}" shows dated article pages, which are no longer made, so it is not placed. ${NEWS_IS_POSTS}`;
  for (const op of operations) {
    if (op.type === 'page.create' && (op.starter === 'article' || op.articleDate !== undefined || op.byline !== undefined || op.excerpt !== undefined || op.newsHidden !== undefined))
      return `Dated article pages are no longer made, so page.create takes no "article" starter, articleDate, byline, excerpt or newsHidden. ${NEWS_IS_POSTS}`;
    if (op.type === 'page.update' && (op.articleDate !== undefined || op.byline !== undefined || op.excerpt !== undefined || op.newsHidden !== undefined || op.article !== undefined))
      return `A page's article details are no longer changed, so page.update takes no articleDate, byline, excerpt, newsHidden or article. ${NEWS_IS_POSTS}`;
    // Either target counts: one that names a retired section is refused, whichever the engine would take.
    if (op.type === 'node.insert' || op.type === 'instance.swapComponent') {
      const retired = (isRetiredComponent(op.componentId) ? op.componentId! : null) ?? retiredDefinition(state, op.definitionId);
      if (retired) return notPlaced(retired);
    }
    if (op.type === 'component.upsert') {
      const retired = newRetiredReferences(state, op);
      if (retired) return notPlaced(retired);
    }
  }
  return null;
}
