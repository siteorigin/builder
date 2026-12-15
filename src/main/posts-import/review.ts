/**
 * Planning, showing and applying a review are one unit. The import coordinator can manage the chooser, cancellation
 * and shutdown without loading the planner or its WordPress, layout and comparison dependencies at app startup.
 */
import type { PostImportComparison, PostImportDestination, PostImportDifference } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { redirectionOffers, oldAddressesOf } from './redirections';
import type { RedirectionOffer } from './redirections';
import type { MenuOffer } from './menus';
import { comparePageHere, checkPlan, onWebsite, type PostImportPlan } from './plan';
import { pageDifferences } from './preview';
import {
  BRIEF_COMPARE_LIMIT,
  comparisonSize,
  fieldWords,
  groupingName,
  REVIEW_COMPARE_BUDGET,
  REVIEW_COMPARE_LIMIT,
  type CompareContext
} from './compare';

export {
  checkPlan,
  commentThreads,
  fileLinks,
  comparePageHere,
  keptPagesOf,
  keptPostsOf,
  knownPosts,
  newCollectionFor,
  pageFileLinks,
  planOperations,
  planPostImport,
  readerPages,
  selectPlan,
  settingsUpdate,
  widgetPictures
} from './plan';
export { menuOperations } from './menus';
export { oldAddressesOf, redirectionOffers, redirectionRows } from './redirections';
export { starterContent, starterContentAfter } from './starter-content';
export { offeredDownloads, postImportPreview, updateSummary } from './preview';
export { choiceDependent, compareChosen, comparePost, WHOLE_COMPARE_LIMIT } from './compare';
export { migrationBatch } from './wordpress-migration';

/**
 * A page also says where it is, the address it had and what it took the place of, so the result can confirm the review's
 * choices (#5953). Its old address is kept when it is sent on to the page or is its very address, each without the folder
 * the website is published in (`mount`).
 */
export const pageDestination = (p: PostImportPlan['pages'][number], mount: string): PostImportDestination => {
  const at = p.oldPath ? onWebsite(mount, p.oldPath) : null;
  const kept = at !== null && (p.redirectFrom === at || at === p.route);
  const was = p.oldPath && p.oldPath !== p.route ? { path: p.oldPath, kept } : undefined;
  return {
    kind: 'page',
    id: p.pageId,
    title: p.title,
    route: p.route,
    ...(was ? { was } : {}),
    ...(p.replaces ? { replaced: p.replaces.title } : {}),
    ...(p.intoHome ? { home: true as const } : {})
  };
};

/**
 * The pages already here that `chosen` (the review's plan with some posts or pages kept, selectPlan) writes otherwise
 * than `updateAll` does (#6213), each with what updating it changes under this choice, compared with the project as
 * it is and the review's pictures.
 */
export function pagesChosen(
  chosen: PostImportPlan,
  updateAll: PostImportPlan,
  reviewed: PostImportPlan,
  state: ProjectState
): Array<{ key: string; differs: PostImportDifference[]; compare?: PostImportComparison }> {
  const all = new Map(updateAll.pages.map((p) => [p.pageId, p]));
  const ctx = compareContext(reviewed, state);
  const out: Array<{ key: string; differs: PostImportDifference[]; compare?: PostImportComparison }> = [];
  let carried = 0;
  for (const p of chosen.pages) {
    if (!p.existing || p.existing.unread || p.existing.kept) continue;
    const before = all.get(p.pageId);
    if (!before || p.sections === before.sections || JSON.stringify(p.sections) === JSON.stringify(before.sections)) continue;
    const next = comparePageHere(state, chosen, p, ctx, carried < REVIEW_COMPARE_BUDGET ? REVIEW_COMPARE_LIMIT : BRIEF_COMPARE_LIMIT);
    if (next.compare) carried += comparisonSize(next.compare);
    out.push({ key: p.pageId, differs: pageDifferences(p, next.differs), ...(next.compare ? { compare: next.compare } : {}) });
  }
  return out;
}

/** What comparing reads besides the two sides: the review's pictures, the library, and the review's term names. */
export function compareContext(plan: PostImportPlan, state: ProjectState): CompareContext {
  const media = new Map(plan.media.map((m) => [m.key, m]));
  const terms = plan.termLabels;
  return {
    media: (k) => media.get(k),
    assets: state.assets.assets,
    termLabel: (tax, t) => terms[tax]?.[t] ?? t,
    groupingLabel: groupingName(plan, state),
    ...fieldWords(state, plan)
  };
}

/** checkPlan of `plan`, chosen from `reviewed`, with the old site's menus and Redirection rules (#6157) as it leaves them. */
export function checkChoice(
  state: ProjectState,
  plan: PostImportPlan,
  reviewed: PostImportPlan
): { offers: MenuOffer[]; redirections: RedirectionOffer[] } {
  let redirections: RedirectionOffer[] = [];
  const offers = checkPlan(state, plan, {
    after: (after) => {
      redirections = redirectionOffers(state, after, reviewed, oldAddressesOf(reviewed));
    }
  });
  return { offers, redirections };
}
