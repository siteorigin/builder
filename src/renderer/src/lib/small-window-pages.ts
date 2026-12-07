import { setState, useStore } from '../store';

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
 * In a small window, starting an edit gives the canvas the Pages list's width (the rail stays, and an explicit reopen
 * is respected for the rest of the session). Returns what stops it.
 */
export function followSmallWindowEdits(): () => void {
  let userReopened = false;
  return useStore.subscribe((s, prev) => {
    // The list site Preview gives back as it ends (#4051) is not one reopened.
    if (s.leftTab && !prev.leftTab && !(prev.previewPanels && !s.previewPanels)) userReopened = true;
    if (!held && !userReopened && s.selection && !prev.selection && s.leftTab === 'pages' && window.innerWidth < 1360)
      setState({ leftTab: null });
  });
}
