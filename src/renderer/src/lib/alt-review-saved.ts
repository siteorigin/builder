import { altStillToCheck } from '@engine/alt-review';
import type { ProjectSnapshot, SavedAltReview } from '@shared/api';
import type { AltReview } from '@shared/types';
import { GALLERY_ITEM_ID } from '@shared/gallery-field';

// Read as a project opens (App), so kept apart from the labels and places the Assets panel names them by (alt-review).

/**
 * A replacement's alt text check, as the opening holds it. `arrivesAt` is the revision the replacement produced, for
 * one made in this opening: until a snapshot that new arrives, its uses don't show what is listed yet.
 */
export type AltReviewRecord = SavedAltReview & { arrivesAt?: number };

export type HistorySnap = Pick<ProjectSnapshot, 'revision' | 'history' | 'state'>;

/**
 * Whether the replacement a check belongs to stands in `snap`: its snapshot has arrived, its step is not undone, and
 * for Locate file, the picture it gave is still the image's file. A step History has let go can no longer be undone,
 * so its replacement stands.
 */
export function altReviewStands(r: AltReviewRecord, snap: HistorySnap): boolean {
  if (r.arrivesAt !== undefined && snap.revision < r.arrivesAt) return false;
  if (r.picture !== undefined && snap.state.assets.assets[r.withId]?.hash !== r.picture) return false;
  return !snap.history.entries.some((e) => e.id === r.entryId && !e.applied);
}

/**
 * The checks left once the author is done with `entryId`'s. Done with a Locate file check, they have checked those
 * words against its picture: an older check of the same picture (one put back again) goes with it.
 */
export function withoutAltReview<T extends SavedAltReview>(reviews: readonly T[], entryId: string): T[] {
  const done = reviews.find((r) => r.entryId === entryId);
  if (!done) return [...reviews];
  return reviews.filter(
    (r) => r.entryId !== entryId && !(done.picture !== undefined && r.withId === done.withId && r.picture === done.picture)
  );
}

/** Where a use is, whatever alt text it was left with. */
export const placeKey = ({ reason: _reason, alt: _alt, ...place }: AltReview) => JSON.stringify(place);

const isEntryPath = (p: Array<string | number>): boolean => {
  if (p[0] === 'body') return p.length === 2 && Number.isInteger(p[1]) && (p[1] as number) >= 0;
  if (p[0] === 'featuredImage') return p.length === 1;
  // A photo's or row's ID as a gallery or list keeps it; a list's picture cell by its name.
  return (
    p[0] === 'values' &&
    typeof p[1] === 'string' &&
    !!p[1] &&
    (p.length === 2 || (p.length === 4 && typeof p[2] === 'string' && GALLERY_ITEM_ID.test(p[2]) && typeof p[3] === 'string' && !!p[3]))
  );
};

const isPlace = (u: unknown): u is AltReview => {
  if (!u || typeof u !== 'object') return false;
  const r = u as Record<string, unknown>;
  if (
    (r.reason !== 'custom' && r.reason !== 'missing') ||
    typeof r.alt !== 'string' ||
    !Array.isArray(r.path) ||
    !r.path.every((s) => typeof s === 'string' || typeof s === 'number')
  )
    return false;
  // A use in an entry (EntryPlace): a picture in its text, by its block's position there; its featured image; a picture
  // field's value; and a gallery's photo or a list row's picture cell, by the photo's or row's ID (#3115).
  if (r.collectionId !== undefined || r.entryId !== undefined)
    return (
      typeof r.collectionId === 'string' &&
      typeof r.entryId === 'string' &&
      r.definitionId === undefined &&
      r.owner === undefined &&
      r.nodeId === undefined &&
      isEntryPath(r.path)
    );
  if (typeof r.definitionId === 'string') return true;
  const owner = r.owner as Record<string, unknown> | null;
  return (
    !!owner && typeof owner === 'object' && typeof owner.kind === 'string' && typeof owner.id === 'string' && typeof r.nodeId === 'string'
  );
};

/**
 * The checks saved with the project's workspace, as it opens (#1864). One whose replacement stands with nothing left
 * to check is over, as is one neither of whose images is left. One that doesn't stand (undone, or of a picture Locate
 * file has since replaced) is kept: Redo, or an Undo of the later picture, brings it back. While the AI works, what its
 * edits removed may come back when it stops, so nothing is let go then. Anything that isn't a check (a hand-edited
 * file) is left out.
 */
export function readAltReviews(snap: HistorySnap & Pick<ProjectSnapshot, 'aiBusy'>, saved: unknown): AltReviewRecord[] {
  if (!Array.isArray(saved)) return [];
  const assets = snap.state.assets.assets;
  return saved.flatMap((x): AltReviewRecord[] => {
    if (!x || typeof x !== 'object') return [];
    const { entryId, assetId, withId, review, picture } = x as Record<string, unknown>;
    if (typeof entryId !== 'string' || typeof assetId !== 'string' || typeof withId !== 'string' || !Array.isArray(review)) return [];
    const r: AltReviewRecord = {
      entryId,
      assetId,
      withId,
      review: review.filter(isPlace),
      ...(typeof picture === 'string' ? { picture } : {})
    };
    if (!r.review.length) return [];
    if (snap.aiBusy) return [r];
    if (!Object.hasOwn(assets, assetId) && !Object.hasOwn(assets, withId)) return [];
    if (!altReviewStands(r, snap)) return [r];
    return altStillToCheck(snap.state, withId, r.review).length ? [r] : [];
  });
}
