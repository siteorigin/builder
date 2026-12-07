import { useId, useRef, useEffect, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { ListItem } from '@shared/types';
import { refKey } from '@shared/types';
import { getState, setState, useStore } from '../../store';
import { isImeComposing } from '../../lib/ime';
import type { ListPlace } from '../../lib/reveal';

/** Who holds a revealed item between a part's inspector going and its section's list showing: one per hand-over. */
let handOvers = 0;

/**
 * Holds an item of a list revealed for the list editor about to show it (see ListEditor's first open row): the item a
 * part's inspector hands over as it goes, or the one a click on the page was made in while it selected the item's
 * whole section (#4045). Held while its section stays selected, so an Inspector opened later still opens the row, and
 * let go of once another element is selected, or a second after the Inspector is on screen if no list takes it over.
 */
export function holdRevealedItem(place: ListPlace, itemId: string) {
  const held = `handed-over-${++handOvers}`;
  const key = refKey(place.ref);
  setState({ revealedItem: { owner: held, ref: place.ref, list: place.list, itemId, draft: null } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  const release = (clear: boolean) => {
    if (done) return;
    done = true;
    unsubscribe();
    clearTimeout(timer);
    if (clear && getState().revealedItem?.owner === held) setState({ revealedItem: null });
  };
  const check = () => {
    const s = getState();
    if (s.revealedItem?.owner !== held) return release(false);
    if (!s.selection || refKey(s.selection) !== key) return release(true);
    if (s.dockOpen && s.rightTab === 'inspect') timer ??= setTimeout(() => release(true), 1000);
    else if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  // The selection may change to the section just after (a click on the page holds the item first).
  const unsubscribe = useStore.subscribe(() => !done && check());
  queueMicrotask(() => !done && check());
}

/**
 * Reveals a list item on the page while it is open in the inspector (see lib/reveal): its disclosure opened and
 * outlined, and what is typed into its plain text fields shown there before it is saved. The item is claimed when it
 * opens and whenever its fields take focus, and only its own claimant clears or changes it, so a second list opened
 * later keeps the page. It is followed by its id through saves and moves. Spread `handlers` on the element holding
 * the item's fields; `typed(field)` is a plain text field's live-text callback. With `handOver`, going to the item's
 * own section hands the item to the list there instead of ending the reveal.
 */
export function useRevealedItem(place: ListPlace | undefined, item: ListItem | undefined, handOver = false) {
  const owner = useId();
  // Escape in a field cancels what was typed there: the page shows its own text again at once.
  const cancelling = useRef<string | null>(null);
  const itemId = place && item ? item.id : null;
  const claim = () => {
    if (!place || !itemId) return;
    const r = getState().revealedItem;
    if (r?.owner === owner && r.itemId === itemId && r.list === place.list && refKey(r.ref) === refKey(place.ref)) return;
    setState({ revealedItem: { owner, ref: place.ref, list: place.list, itemId, draft: null } });
  };
  useEffect(() => {
    claim();
    return () => {
      const r = getState().revealedItem;
      if (r?.owner !== owner) return;
      // A part's inspector on the way to the section its item belongs to: the list there takes the item over once it
      // shows (see ListEditor), so the page keeps it open in between. Anything else ends the reveal now.
      const sel = getState().selection;
      if (handOver && place && sel && refKey(sel) === refKey(place.ref)) holdRevealedItem({ ref: r.ref, list: r.list }, r.itemId);
      else setState({ revealedItem: null });
    };
  }, [place && refKey(place.ref), place?.list, itemId]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (draft: { field: string; text: string } | null, cancelled?: string) => {
    const r = getState().revealedItem;
    if (!itemId || r?.owner !== owner || r.itemId !== itemId) return;
    const next = draft ? undefined : cancelled;
    if (draft ? r.draft?.field === draft.field && r.draft.text === draft.text : !r.draft && r.cancelled === next) return;
    setState({ revealedItem: { ...r, draft, cancelled: next } });
  };
  return {
    typed: (field: string) => (itemId ? (text: string) => show({ field, text }) : undefined),
    reverted: (field: string) => (itemId ? () => getState().revealedItem?.draft?.field === field && show(null, field) : undefined),
    handlers: {
      onFocus: claim,
      // Typing ended: the page shows the saved text again once the save has arrived, or at once when it was cancelled.
      onBlur: () => {
        show(null, cancelling.current ?? undefined);
        cancelling.current = null;
      },
      // A text field leaves on Escape, putting back what was saved (see DraftInput): the field typed in is cancelled.
      onKeyDownCapture: (e: ReactKeyboardEvent) => {
        if (e.key === 'Escape' && !isImeComposing(e) && (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement))
          cancelling.current = getState().revealedItem?.draft?.field ?? null;
      }
    }
  };
}
