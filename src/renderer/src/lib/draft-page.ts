/**
 * What making a published page a draft would do to the website export, asked before the change is made (#6500): the
 * links that would stop it, as Project health would report them afterwards.
 */
import type { ProjectState } from '@shared/types';
import { applyOperations } from '@pipeline/apply';
import { publicationPlan, type DraftLink } from '@generator/checks';
import { isDraftPage } from '@engine/published-state';
import { holdingMode } from '@shared/site-visibility';

/**
 * The links that would stop the website export once page `pageId` is a draft: the ones the website would still show,
 * so links on drafts, and in text it shows nowhere, are not among them.
 */
export function draftBlockers(state: ProjectState, pageId: string): DraftLink[] {
  const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  // Home is never a draft, and coming soon and maintenance publish one page of their own, so no link holds them back.
  if (!page || pageId === state.site.homePageId || isDraftPage(state, page) || holdingMode(state.site)) return [];
  let drafted: ProjectState;
  try {
    // The change itself, not only its flag: it also settles the old addresses a typed link may go by.
    drafted = applyOperations(state, [{ type: 'page.update', pageId, draft: true }]).state;
  } catch {
    // A change the project refuses says why when it is made.
    return [];
  }
  return publicationPlan(drafted).draftLinks.filter((l) => l.pageId === pageId);
}
