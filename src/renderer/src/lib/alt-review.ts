import { altStillToCheck } from '@engine/alt-review';
import { allTrees } from '@engine/tree';
import type { AltReview, OwnerRef, ProjectState } from '@shared/types';
import { describeEntryPlace, describePlace, type UseField } from './asset-uses';
import { altReviewStands, placeKey, type AltReviewRecord, type HistorySnap } from './alt-review-saved';

export type { AltReviewRecord } from './alt-review-saved';

/** A use whose alt text an image replacement left for the author to check, as the Assets panel lists it. */
export interface AltCheck {
  key: string;
  /** The use as the replacement listed it, to find its alt text field again (#4270). */
  use: AltReview;
  reason: AltReview['reason'];
  /** The alt text it was left with. */
  alt: string;
  icon: 'page' | 'shell' | 'component' | 'post';
  /** The page, shared part, component or post it is in. */
  where: string;
  /** The element, and the list row when it is in one. */
  what: string;
  /** The element to show it at (see PlaceLabel): in Component Studio for a project component's design. */
  at?: { owner: OwnerRef; nodeId: string };
  /** The field the inspector opens there (see UseField). */
  field?: UseField;
  /** The component whose design or starting value it is in, and for a starting value, its property. */
  definitionId?: string;
  prop?: string;
  part?: string;
  /** A picture in a post's text: the post, and the picture the writer opens at. */
  post?: { collectionId: string; entryId: string; n?: number; field?: 'featuredImageAlt'; value?: string };
}

/** The uses still to check after a replacement with `withId` (see altStillToCheck), named as the Assets panel lists them. */
export function altChecks(state: ProjectState, withId: string, review: readonly AltReview[]): AltCheck[] {
  const trees = new Map(allTrees(state).map((t) => [`${t.owner.kind}/${t.owner.id}`, t]));
  return altStillToCheck(state, withId, review).flatMap((r): AltCheck[] => {
    const label = 'collectionId' in r ? describeEntryPlace(state, r) : describePlace(state, r, trees);
    return label ? [{ key: JSON.stringify(r), use: r, reason: r.reason, alt: r.alt, ...label }] : [];
  });
}

/** One replacement's check as an image's details show it: the uses it still lists. */
export interface AltNote {
  review: AltReviewRecord;
  checks: AltCheck[];
}

/**
 * The checks shown with image `assetId`, newest first: each standing replacement of it, or by it, with the uses that
 * still need checking. A use a newer replacement lists again (a second Locate file) is shown with that one only.
 */
export function altNotes(snap: HistorySnap, assetId: string, reviews: readonly AltReviewRecord[]): AltNote[] {
  const seen = new Set<string>();
  return [...reviews].reverse().flatMap((r): AltNote[] => {
    if ((r.assetId !== assetId && r.withId !== assetId) || !altReviewStands(r, snap)) return [];
    const left = altStillToCheck(snap.state, r.withId, r.review).filter((u) => !seen.has(placeKey(u)));
    for (const u of left) seen.add(placeKey(u));
    const checks = altChecks(snap.state, r.withId, left);
    return checks.length ? [{ review: r, checks }] : [];
  });
}
