import { useEffect, useRef, type FocusEvent, type KeyboardEvent } from 'react';
import { handOffNoticeFocus } from './ui';

/**
 * Keeps focus off the page while an offer among the notices (RenameOffer, DetailOffers) is answered: spread what it
 * returns on the card. `visible` is whether the card shows, `busy` whether its answer is on its way.
 */
export function useOfferFocus(visible: boolean, busy: boolean) {
  // The card while focus is in it: answered (or gone by itself) then, focus goes on to the next notice, or back where
  // it came from, never dropping onto the page.
  const focusedCard = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = focusedCard.current;
    if (visible || !el) return;
    focusedCard.current = null;
    if (!document.activeElement || document.activeElement === document.body) handOffNoticeFocus(el);
  }, [visible]);
  // A card answered by being taken away whole, never drawn again without its answer.
  useEffect(
    () => () => {
      const el = focusedCard.current;
      focusedCard.current = null;
      if (el && (!document.activeElement || document.activeElement === document.body)) handOffNoticeFocus(el);
    },
    []
  );
  // An update that did not go through keeps the card: focus that dropped as its buttons were disabled goes back to its
  // answer, never staying on the page.
  useEffect(() => {
    const el = focusedCard.current;
    if (busy || !el?.isConnected) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    (el.querySelector<HTMLElement>('.btn-primary:not(:disabled)') ?? el.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
  }, [busy]);
  return {
    onFocus: (e: FocusEvent<HTMLElement>) => void (focusedCard.current = e.currentTarget),
    onBlur: (e: FocusEvent<HTMLElement>) => {
      // Moving out of the card on purpose; a button removed under focus moves nowhere.
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) focusedCard.current = null;
    },
    // An answer that arrived from another notice by Enter never takes that key's repeats.
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key === 'Enter' && e.repeat) e.preventDefault();
    }
  };
}
