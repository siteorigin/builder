/**
 * Which versions of a page in other languages have changed since it was last brought up to date (#2127). Each page of a
 * set of translations keeps, by the other version's ID, whether that version's newer changes still need reviewing here
 * (`pending`), or this page has been edited since they were made (`updated`). See engine/translation-review.ts for
 * how an edit moves them.
 */
import type { PageDoc, ProjectState, TranslationReviewState } from './types';
import { translationGroup } from './languages';

/** Project health's finding for a page behind a newer version of it in another language. */
export const TRANSLATION_REVIEW_CODE = 'TRANSLATION_REVIEW';

/** One other version of a page and where this page stands with its changes. */
export interface TranslationReviewEntry {
  page: PageDoc;
  state: TranslationReviewState;
}

const isReviewState = (v: unknown): v is TranslationReviewState => v === 'pending' || v === 'updated';

/** A page's stored records as a plain record of states, whatever a hand-written document holds there. */
export function reviewRecords(page: Pick<PageDoc, 'translationReview'>): Record<string, TranslationReviewState> {
  const raw: unknown = page.translationReview;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter((e): e is [string, TranslationReviewState] => isReviewState(e[1]))
  );
}

/** Whether `otherId` is another version of `page`: another page of the project in the same translation group. */
export function isTranslationOf(
  state: Pick<ProjectState, 'pages'>,
  page: Pick<PageDoc, 'id' | 'translationGroup'>,
  otherId: string
): boolean {
  const group = translationGroup(page);
  return (
    !!group &&
    otherId !== page.id &&
    Object.hasOwn(state.pages, otherId) &&
    !!state.pages[otherId] &&
    translationGroup(state.pages[otherId]) === group
  );
}

/**
 * The other versions of a page whose changes it has a record of, in page order. A record naming a page that is not one
 * of its versions now (unlinked, removed, or written by hand) is no record. Reads only the pages its records name.
 */
export function translationReview(state: Pick<ProjectState, 'site' | 'pages'>, page: PageDoc): TranslationReviewEntry[] {
  const records = Object.entries(reviewRecords(page)).filter(([id]) => isTranslationOf(state, page, id));
  if (!records.length) return [];
  const at = (id: string) => {
    const i = state.site.pageOrder.indexOf(id);
    return i < 0 ? Infinity : i;
  };
  return records.sort(([a], [b]) => at(a) - at(b)).map(([id, s]) => ({ page: state.pages[id], state: s }));
}

/** The other versions of a page that changed since it was last edited or marked up to date: what it needs reviewed against. */
export function translationsToReview(state: Pick<ProjectState, 'site' | 'pages'>, page: PageDoc): PageDoc[] {
  return translationReview(state, page).flatMap((e) => (e.state === 'pending' ? [e.page] : []));
}
