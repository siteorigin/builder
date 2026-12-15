import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { setPreviewAddress } from '../../lib/open-in-browser';
import { getState, setState } from '../../store';
import { samePath } from '../../lib/frame-nav';
import { addressPath, NO_HISTORY, type FrameEntry, type VisitorHistory } from '../../lib/preview-history';
import { elideAddress } from './SelectionChrome';
import type { CanvasSite } from './useCanvasSite';

/** Where the visitor is in Preview: the journey through the site, and the address the foot shows. */
export function usePreviewAddress(canvas: { site: CanvasSite }) {
  const { view, mode, studioView } = canvas.site;

  /** A visitor's journey through the site in Preview (see lib/preview-history): the frame's own history entries,
   *  and which of them were visited while previewing. Kept apart from project Undo. */
  const [journey, setJourneyState] = useState<VisitorHistory>(NO_HISTORY);
  const journeyRef = useRef(journey);
  const setJourney = (h: VisitorHistory) => {
    journeyRef.current = h;
    setJourneyState(h);
  };
  /** The frame's entry when Preview was entered, or null until the page reports one: a visitor who leaves it (a link,
   *  a section jump, Back or Forward) has moved on, and Edit then selects nothing again (see setMode). */
  const previewFrom = useRef<FrameEntry | null>(null);
  function visitorAt(at: FrameEntry) {
    const from = previewFrom.current;
    // The first entry of the page Edit would return to is where the visitor starts (a report of the page it replaces
    // is not).
    if (!from) {
      const back = getState().previewReturn;
      const route = back && getState().snapshot?.state.pages[back.pageId]?.route;
      if (route && samePath(addressPath(at.address), route)) previewFrom.current = at;
    } else if ((from.key !== at.key || from.address !== at.address) && getState().previewReturn) setState({ previewReturn: null });
  }
  // While a restarted page loads, the pill keeps naming the page it is on.
  const address = journey.at?.address ?? view?.route ?? '';
  // How many characters the address slot holds. An address that does not fit keeps both of its ends in view.
  const addressRef = useRef<HTMLOutputElement>(null);
  const [addressFit, setAddressFit] = useState(Infinity);
  /** The whole address shows: keyboard focus is on an elided one, and Escape has not put it away. */
  const [addressOpen, setAddressOpen] = useState(false);
  // Opened by the pointer, Escape puts the whole address away wherever focus is, and does nothing else (WCAG 1.4.13).
  useEffect(() => {
    if (!addressOpen) return;
    const away = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.activeElement?.matches('.pill-address')) return;
      e.stopPropagation();
      setAddressOpen(false);
    };
    window.addEventListener('keydown', away, true);
    return () => window.removeEventListener('keydown', away, true);
  }, [addressOpen]);
  useLayoutEffect(() => {
    const el = addressRef.current;
    const ctx = document.createElement('canvas').getContext('2d');
    if (!el || !ctx) return;
    const measure = () => {
      const css = getComputedStyle(el);
      ctx.font = css.font;
      const room = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      setAddressFit(Math.max(3, Math.floor(room / ctx.measureText('0').width)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mode, !!studioView]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPreviewAddress(address);
    return () => setPreviewAddress('');
  }, [address]);
  const elided = elideAddress(address, addressFit);
  // Nothing to read whole once the address fits again.
  useEffect(() => {
    if (!elided) setAddressOpen(false);
  }, [elided]);

  return { journey, journeyRef, setJourney, previewFrom, visitorAt, address, addressRef, addressOpen, setAddressOpen, elided };
}

export type PreviewAddress = ReturnType<typeof usePreviewAddress>;
