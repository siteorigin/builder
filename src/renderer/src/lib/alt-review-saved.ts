import { altStillToCheck } from '@engine/alt-review';
import type { ProjectSnapshot, SavedAltReview } from '@shared/api';
import type { AltReview } from '@shared/types';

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

/** Where a use is, whatever alt text it was left with. */
export const placeKey = ({ reason: _reason, alt: _alt, ...place }: AltReview) => JSON.stringify(place);

const isPlace = (u: unknown): u is AltReview => {
  if (!u || typeof u !== 'object') return false;
  const r = u as Record<string, unknown>;
  if ((r.reason !== 'custom' && r.reason !== 'missing') || typeof r.alt !== 'string' || !Array.isArray(r.path) || !r.path.every((s) => typeof s === 'string' || typeof s === 'number')) return false;
  if (typeof r.definitionId === 'string') return true;
  const owner = r.owner as Record<string, unknown> | null;
  return !!owner && typeof owner === 'object' && typeof owner.kind === 'string' && typeof owner.id === 'string' && typeof r.nodeId === 'string';
};

/**
 * The checks saved with the project's workspace, as it opens (#1864). One whose replacement stands with nothing left
 * to check is over, as is one neither of whose images is left, and one that doesn't stand whose step History has let
 * go (it can't be redone); one undone is kept for Redo. While the AI works, what its edits removed may come back when
 * it stops, so nothing is let go then. Anything that isn't a check (a hand-edited file) is left out.
 */
export function readAltReviews(snap: HistorySnap & Pick<ProjectSnapshot, 'aiBusy'>, saved: unknown): AltReviewRecord[] {
  if (!Array.isArray(saved)) return [];
  const assets = snap.state.assets.assets;
  return saved.flatMap((x): AltReviewRecord[] => {
    if (!x || typeof x !== 'object') return [];
    const { entryId, assetId, withId, review, picture } = x as Record<string, unknown>;
    if (typeof entryId !== 'string' || typeof assetId !== 'string' || typeof withId !== 'string' || !Array.isArray(review)) return [];
    const r: AltReviewRecord = { entryId, assetId, withId, review: review.filter(isPlace), ...(typeof picture === 'string' ? { picture } : {}) };
    if (!r.review.length) return [];
    if (snap.aiBusy) return [r];
    if (!Object.hasOwn(assets, assetId) && !Object.hasOwn(assets, withId)) return [];
    if (!altReviewStands(r, snap)) return snap.history.entries.some((e) => e.id === entryId) ? [r] : [];
    return altStillToCheck(snap.state, withId, r.review).length ? [r] : [];
  });
}
