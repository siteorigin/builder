import { useEffect, useRef, useState } from 'react';
import { refKey } from '@shared/types';
import { getState } from '../../store';
import { ARRIVAL_MS } from '../../lib/arrival';
import type { BridgeDesc } from '@shared/model';
import type { CanvasSite } from './useCanvasSite';

/** The cue on an element just inserted, and the scroll to a selection whose page is on its way. */
export function useArrivalCue(canvas: { site: CanvasSite }) {
  const { mode } = canvas.site;

  /** The selection just inserted, outlined with the arrival cue for a moment (see lib/arrival); `n` counts insertions. */
  const [arrival, setArrival] = useState<{ key: string; n: number } | null>(null);
  const arrivals = useRef(0);
  useEffect(() => {
    if (!arrival) return;
    // Only this cue ends: a next one may already be on its way to the screen.
    const t = setTimeout(() => setArrival((a) => (a === arrival ? null : a)), ARRIVAL_MS);
    return () => clearTimeout(t);
  }, [arrival]);
  // Preview hides it, and Edit after it shows the selection as it is, without the rest of a cue.
  useEffect(() => {
    if (mode !== 'edit') setArrival(null);
  }, [mode]);
  /** The selection asked to be shown (showSelection) before the page it is on arrived, by its refKey. */
  const showOnArrival = useRef<string | null>(null);
  /** The scroll to the selection as its page arrives: shown as asked, when it was asked to be shown on its way. */
  const arrivalScroll = (desc: BridgeDesc) => {
    const sel = getState().selection;
    const show = !!sel && showOnArrival.current === refKey(sel);
    showOnArrival.current = null;
    return show ? { desc, show } : { desc };
  };
  /** Whether the selection was asked to be shown on its way to the page arriving now (arrivalScroll shows it). */
  const showAsked = () => {
    const sel = getState().selection;
    return !!sel && showOnArrival.current === refKey(sel);
  };

  return { arrival, setArrival, arrivals, showOnArrival, arrivalScroll, showAsked };
}

export type ArrivalCue = ReturnType<typeof useArrivalCue>;
