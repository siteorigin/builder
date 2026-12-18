import { useEffect, useMemo, useState } from 'react';
import { AtSign, Phone } from 'lucide-react';
import { DETAIL_NAMES, detailOffer } from '@engine/business-details';
import { inPageEditor, useStore, type DetailDepartureOffer } from '../store';
import { applyDetailEverywhere, dropDetailDeparture } from '../lib/detail-offer';
import { siteSettingsGroupShown } from '../lib/site-settings';
import { useOfferFocus } from './offer-focus';
import './RenameOffer.css';

/**
 * After the author changes the site's email address or telephone number in one place on a page (#6839): where the old one
 * still shows, with the choice to use the new one everywhere, through Site details, or in that place alone. One card for
 * each detail, so correcting both in turn offers both.
 */
export function DetailOffers() {
  const departures = useStore((s) => s.detailDepartures);
  return departures.map((d) => <DetailOfferCard key={d.detail} departure={d} />);
}

/**
 * It is a decision card like a rename's (RenameOffer), whose look it shares: it stays until it is answered, never takes
 * focus, waits out of sight while the author is out of the page editor, and goes by itself once nothing is left to offer
 * (the edit undone, the other places changed, the site's detail changed in Site details). What it offers is what the
 * place shows now, so typing on changes it, and it waits out of sight while that is not a whole address or number.
 */
function DetailOfferCard({ departure }: { departure: DetailDepartureOffer }) {
  const snap = useStore((s) => s.snapshot);
  // Only where the author could change it in Site details: never a guest, say, or with the project read only.
  const here = useStore((s) => inPageEditor(s) && !s.snapshot?.readOnly && siteSettingsGroupShown('details', s));
  const [busy, setBusy] = useState(false);
  // The project as the edit left it, or later: an older snapshot has not caught up with it yet.
  const arrived = snap?.workspaceKey === departure.opening && snap.revision >= departure.revision;
  const state = arrived ? snap.state : null;
  const offer = useMemo(() => (state ? detailOffer(state, departure) : null), [state, departure]);
  useEffect(() => {
    if (arrived && !offer) dropDetailDeparture(departure);
  }, [arrived, offer, departure]);
  const visible = here && !!offer?.to;
  const focus = useOfferFocus(visible, busy);
  if (!visible || !offer?.to) return null;
  const { to, still } = offer;
  const update = async () => {
    setBusy(true);
    await applyDetailEverywhere(departure, to);
    setBusy(false);
  };
  const id = `detail-offer-${departure.detail}`;
  const Icon = departure.detail === 'email' ? AtSign : Phone;
  return (
    <div className="toast rename-offer detail-offer" role="group" aria-labelledby={`${id}-title`} {...focus}>
      <Icon />
      <div className="grow rename-offer-body">
        <span className="rename-offer-title" id={`${id}-title`}>
          Use {to} across the site?
        </span>
        <span className="rename-offer-why" role="status">
          {still} Changing the {DETAIL_NAMES[departure.detail]} in Site details updates every place that follows it.
        </span>
        <span className="notice-later">Answer once this dialog is closed.</span>
        <span className="rename-offer-actions">
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => void update()}>
            Update Site details
          </button>
          <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => dropDetailDeparture(departure)}>
            Change only here
          </button>
        </span>
      </div>
    </div>
  );
}
