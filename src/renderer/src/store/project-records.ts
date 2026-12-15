/** What the author chose to keep as it is, kept with the project: sample content, an address, alt text still to check. */
import type { SavedAltReview } from '@shared/api';
import type { ImageValue } from '@shared/types';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { withoutAltReview, type AltReviewRecord } from '../lib/alt-review-saved';
import { withCarried } from '../lib/carried-alts';
import type { SampleSpot } from './types';
import { getState, setState } from './instance';
import { saveLocal } from './workspace';

/**
 * Remember the starter's sample contact details the author keeps on purpose (or, with `keep` false, review again), for
 * this project: Project health and the Export dialog both leave them out (lib/sample-review).
 */
export function keepSamples(values: string[], keep: boolean) {
  const was = getState().keptSamples;
  const next = keep ? [...new Set([...was, ...values])] : was.filter((v) => !values.includes(v));
  setState({ keptSamples: next });
  saveLocal({ keptSamples: next });
}

/**
 * Remember that the author keeps this Public URL though the site is published at another address, or (null) ask about
 * it again, for this project (#2641).
 */
export function keepPublicUrl(kept: { url: string; live: string } | null) {
  setState({ keptPublicUrl: kept });
  saveLocal({ keptPublicUrl: kept });
}

/**
 * Keep the alt text check an image replacement left (lib/alt-review), for the opening it was made in: saved with the
 * project's workspace, it is offered again when the project reopens, until Done or every use is dealt with (#1864).
 */
export function keepAltReview(review: SavedAltReview, made: { workspaceKey: string; revision: number }) {
  const s = getState();
  if (s.snapshot?.workspaceKey !== made.workspaceKey) return;
  saveAltReviews([...s.altReviews.filter((r) => r.entryId !== review.entryId), { ...review, arrivesAt: made.revision }]);
}

/** Done with a replacement's alt text check: it is not offered again (see withoutAltReview). */
export function dropAltReview(entryId: string) {
  const s = getState();
  const next = withoutAltReview(s.altReviews, entryId);
  if (next.length !== s.altReviews.length) saveAltReviews(next);
}

/**
 * Mark `value`, chosen in `field`, as a picture whose kept description is still to be checked (`on`), or checked, for
 * the opening it was chosen in: saved with the project's workspace, so the Inspector asks again when it reopens (#6482).
 */
export function markCarriedAlt(field: string, value: ImageValue, on: boolean, workspaceKey: string | undefined) {
  const s = getState();
  if (!workspaceKey || s.snapshot?.workspaceKey !== workspaceKey) return;
  const next = withCarried(s.carriedAlts, field, value, on);
  if (next.length === s.carriedAlts.length && next.every((c, i) => c === s.carriedAlts[i])) return;
  setState({ carriedAlts: next });
  // A guest's marks, and a read-only opening's, are this opening's alone: neither keeps workspace state.
  if (!s.snapshot?.readOnly && !isRemoteOpening(workspaceKey)) saveLocal({ carriedAlts: next });
}

function saveAltReviews(next: AltReviewRecord[]) {
  setState({ altReviews: next });
  // Which snapshot a check waits for is this opening's own, never saved.
  saveLocal({ altReviews: next.map(savedAltReview) });
}

/** A check as the workspace file keeps it. */
export function savedAltReview(r: AltReviewRecord): SavedAltReview {
  return {
    entryId: r.entryId,
    assetId: r.assetId,
    withId: r.withId,
    review: r.review,
    ...(r.picture !== undefined ? { picture: r.picture } : {})
  };
}

/**
 * Keep sample content as it is; `back` is where its Undo lands once what it kept is listed again, and `undone` what the
 * Undo says it did.
 */
export function keepSampleContent(keys: string[], text: string, back?: SampleSpot, undone?: string) {
  const s = getState();
  const added = [...new Set(keys)].filter((k) => !s.keptSampleContent.includes(k));
  if (!added.length) return;
  const next = [...s.keptSampleContent, ...added];
  setState({
    keptSampleContent: next,
    sampleKeep: {
      keys: added,
      text,
      workspaceKey: s.snapshot?.workspaceKey ?? '',
      ...(back ? { back } : {}),
      ...(undone ? { undone } : {})
    },
    // The footer offers one Undo: this keep's.
    healthRuleReceipt: null
  });
  saveLocal({ keptSampleContent: next });
}

/** Take back the last keep of sample content: what it kept is listed again, and nothing kept before it changes. */
export function undoSampleKeep() {
  const s = getState();
  const last = s.sampleKeep;
  if (!last) return;
  const next = s.keptSampleContent.filter((k) => !last.keys.includes(k));
  setState({ keptSampleContent: next, sampleKeep: null });
  saveLocal({ keptSampleContent: next });
}
