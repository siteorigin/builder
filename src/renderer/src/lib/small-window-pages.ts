import { layoutDrivenNow, setState, useStore, type State } from '../store';
import { aiShown } from './right-rail';

/** Set while a move made from the Pages view selects something: the view stays. */
let held = false;

/** Make a move whose selection leaves the Pages view where it is, in a small window too (Get started, #2144). */
export function keepingPages(move: () => void) {
  held = true;
  try {
    move();
  } finally {
    held = false;
  }
}

/**
 * In a small window, an edit that brings a right panel forward gives the canvas the Pages list's width (the rail stays,
 * and an explicit reopen is respected for the rest of the session), and closing that panel gives the list back (#5214).
 * A pick that leaves the right side empty (text typed over on the page, a hidden right side) keeps the list, so the page
 * stays where it is under the pointer and Get started keeps showing. Returns what stops it.
 */
export function followSmallWindowEdits(): () => void {
  let userReopened = false;
  /** The Pages list this put away for a right panel, owed back when that panel closes. */
  let owed = false;
  /** Set while the list owed comes back: that is no reopen of the author's. */
  let restoring = false;
  /** Whether the list is owed and its room is free: no list or workspace (SEO, Site settings, Posts) holds it. */
  const owedBack = (s: State) => owed && !s.leftTab && !s.workspace && !s.dockSteppedAside;
  const give = () => {
    owed = false;
    restoring = true;
    try {
      setState({ leftTab: 'pages' });
    } finally {
      restoring = false;
    }
  };
  return useStore.subscribe((s, prev) => {
    // Another project opening owes nothing, and is no edit begun.
    if (s.snapshot?.workspaceKey !== prev.snapshot?.workspaceKey) {
      owed = false;
      return;
    }
    // Site Preview ending (#4051) gives back the list and the selection Edit had: neither is a reopen or an edit begun. A
    // list owed whose right panel was closed meanwhile comes back now; a list showing as it ends (SEO chosen) owes none.
    if (prev.previewPanels && !s.previewPanels) {
      if (s.leftTab) owed = false;
      else if (owedBack(s) && !rightShown(s)) give();
      return;
    }
    if (s.leftTab && !prev.leftTab && !restoring) {
      userReopened = true;
      owed = false;
    }
    // Moves the window's room or Site Preview makes are no edit begun or panel closed.
    if (s.previewPanels || layoutDrivenNow()) return;
    const right = rightShown(s);
    const begun = s.selection && (!prev.selection || !rightShown(prev));
    if (!held && !userReopened && begun && right && s.leftTab === 'pages' && window.innerWidth < 1360) {
      owed = true;
      setState({ leftTab: null });
    } else if (owedBack(s) && !right && rightShown(prev) && closed(s, prev)) give();
  });
}

/** Whether the right side shows a panel: the dock, or the AI column where it is offered. */
const rightShown = (s: State): boolean => s.dockOpen || aiShown(s);

/**
 * Whether the update closed a right panel itself. AI turned off in Settings hides the AI column with `aiOpen` still set,
 * and the dock the editor brings forward in its place keeps the list away.
 */
const closed = (s: State, prev: State): boolean => (prev.dockOpen && !s.dockOpen) || (prev.aiOpen && !s.aiOpen);
