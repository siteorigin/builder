/** Answering the offer to use a contact detail changed on one place across the site (#6839, components/DetailOffers.tsx). */
import type { DetailDeparture } from '@shared/ops';
import { DETAIL_NAMES, detailOffer } from '@engine/business-details';
import { api, commitOps, getState, setState } from '../store';
import { trackApply, type ApplyOutcome } from './pending';

/** The offer has been answered, or has nothing left to offer. One replaced meanwhile by a newer edit's stays. */
export function dropDetailDeparture(departure: DetailDeparture): void {
  const { detailDepartures } = getState();
  if (detailDepartures.includes(departure as (typeof detailDepartures)[number]))
    setState({ detailDepartures: detailDepartures.filter((d) => d !== departure) });
}

/**
 * Makes `to`, the value the card offered, the site's in Site details, so every place that follows it shows it: one
 * History step. Worked out from the project as it is now; one that moved on as it was sent (a field committed by leaving
 * it for the button) is read again, once. Nothing is changed when the place edited shows another value by then: the card
 * shows that one, for the author to answer. True once it is done.
 */
export async function applyDetailEverywhere(departure: DetailDeparture & { opening: string }, to: string): Promise<boolean> {
  // Followed until it is answered, so saving or leaving the project waits for the second try too.
  let done!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((r) => (done = r)));
  try {
    let snap = getState().snapshot;
    for (let tries = 0; tries < 2; tries++) {
      if (!snap || snap.workspaceKey !== departure.opening) return false;
      const offer = detailOffer(snap.state, departure);
      if (offer?.to !== to) return false;
      const r = await commitOps(offer.operations, `Change the site’s ${DETAIL_NAMES[departure.detail]}`, undefined, snap.revision, {
        replanStale: true
      });
      if (r?.ok) {
        dropDetailDeparture(departure);
        return true;
      }
      // Refused for a reason already said (the AI at work, a field too short for the new value).
      if (!r) return false;
      snap = await api.project.snapshot().catch(() => null);
    }
    return false;
  } finally {
    done({ ok: true });
  }
}
