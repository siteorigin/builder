import { isRetiredComponent } from '@catalogue/index';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';

/** Where news goes instead of a dated article page (#2318, #1423). */
export const NEWS_IS_POSTS =
  'News, announcements and blog posts are entries of the "posts" collection, never pages: write each with upsert_collection_entry, after define_collection { action: "create", collectionId: "posts" } when the project has no posts collection yet. A list of them on a page is a blog section such as blog.grid.';

/**
 * Why a batch from the assistant is refused for making or editing a dated article page, or for placing the Article
 * header or News list (#2318); null when it does neither. Pages that already hold article details still open, render
 * and take every other change: only the article details themselves, the article starter and the retired sections are
 * out of reach. The engine still takes them until the data model goes (#2320).
 */
export function retiredArticleProblem(state: ProjectState, operations: readonly EditOperation[]): string | null {
  for (const op of operations) {
    if (op.type === 'page.create' && (op.starter === 'article' || op.articleDate !== undefined || op.byline !== undefined || op.excerpt !== undefined || op.newsHidden !== undefined))
      return `Dated article pages are no longer made, so page.create takes no "article" starter, articleDate, byline, excerpt or newsHidden. ${NEWS_IS_POSTS}`;
    if (op.type === 'page.update' && (op.articleDate !== undefined || op.byline !== undefined || op.excerpt !== undefined || op.newsHidden !== undefined || op.article !== undefined))
      return `A page's article details are no longer changed, so page.update takes no articleDate, byline, excerpt, newsHidden or article. ${NEWS_IS_POSTS}`;
    if (op.type === 'node.insert' || op.type === 'instance.swapComponent') {
      const def = op.definitionId !== undefined && Object.hasOwn(state.components, op.definitionId) ? state.components[op.definitionId] : undefined;
      const componentId = op.componentId ?? def?.componentId;
      if (isRetiredComponent(componentId)) return `"${componentId}" shows dated article pages, which are no longer made, so it is not placed. ${NEWS_IS_POSTS}`;
    }
  }
  return null;
}
