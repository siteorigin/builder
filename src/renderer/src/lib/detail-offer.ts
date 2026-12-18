/** Answering the offer to use a contact detail changed on one place across the site (#6839, components/DetailOffers.tsx). */
import { DETAIL_NAMES, detailOffer } from '@engine/business-details';
import { api, commitOps, getState, setState, toast, type DetailDepartureOffer } from '../store';
import { trackApply, type ApplyOutcome } from './pending';

/** The offer has been answered, or has nothing left to offer. One that a newer edit has joined since stays. */
export function dropDetailDeparture(departure: DetailDepartureOffer): void {
  const { detailDepartures } = getState();
  if (detailDepartures.includes(departure)) setState({ detailDepartures: detailDepartures.filter((d) => d !== departure) });
}

/** How many times the project is read again when it moved on as the change was sent. */
const TRIES = 3;

/**
 * Makes `to`, the value the card offered, the site's in Site details, so every place that follows it shows it: one
 * History step. Worked out from the project as it is now; one that moved on as it was sent (a field committed by leaving
 * it for the button) is read again, with the places such an edit added. Nothing is changed when the place edited shows
 * another value by then: the card shows that one, for the author to answer. True once it is done.
 */
export async function applyDetailEverywhere({ detail, from, opening }: DetailDepartureOffer, to: string): Promise<boolean> {
  // Followed until it is answered, so saving or leaving the project waits for the later tries too.
  let done!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((r) => (done = r)));
  let outcome: ApplyOutcome = { ok: true };
  try {
    let snap = getState().snapshot;
    for (let tries = 0; tries < TRIES; tries++) {
      const departure = getState().detailDepartures.find((d) => d.detail === detail && d.from === from && d.opening === opening);
      if (!departure || snap?.workspaceKey !== opening) return false;
      const offer = detailOffer(snap.state, departure);
      if (offer?.to !== to) return false;
      const r = await commitOps(offer.operations, `Change the site’s ${DETAIL_NAMES[detail]}`, undefined, snap.revision, {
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
    const message = `The project kept changing, so the site’s ${DETAIL_NAMES[detail]} was not changed. Try again.`;
    outcome = { ok: false, message };
    toast(message, 'error');
    return false;
  } finally {
    done(outcome);
  }
}
