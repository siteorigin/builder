/**
 * Wires the copies of text typed and not saved yet (lib/draft-copies.ts, #3838) to the page: the set kept for a project
 * is read back as the editor opens it (a reload after a crash returns to the same opening), every change to what the
 * fields hold goes to the main process, and copies read back that no field has taken up yet hold the project open as
 * unsaved, so leaving it asks first, as do canvas text drafts on offer (lib/canvas-drafts). The page going away sends
 * what is held at once.
 */
import { useSyncExternalStore } from 'react';
import { api, markDraft, useStore } from '../store';
import { RECOVERED_DRAFT } from './pending';
import {
  attachDraftCopies,
  beginDraftCopies,
  detachDraftCopies,
  draftCopyCards,
  flushDraftCopies,
  noDraftCopies,
  onDraftCopiesChange,
  setDraftCopyWriter,
  waitingDraftCopies
} from './draft-copies';

setDraftCopyWriter((opening, token, seq, copies) => api.project.keepDraftCopies(opening, token, seq, copies));

let following: string | null = null;
/** The opening shown now: its copies are read back once, and another opening's are let go. */
function follow(opening: string | null) {
  if (opening === following) return;
  following = opening;
  if (!opening) return detachDraftCopies();
  beginDraftCopies(opening);
  // A bridge without it (a test's) keeps nothing.
  const bridge = (api as Partial<typeof api> | undefined)?.project;
  if (typeof bridge?.draftCopies !== 'function') return noDraftCopies(opening);
  void Promise.resolve()
    .then(() => bridge.draftCopies(opening))
    .then(
      (read) => {
        if (following !== opening) return;
        if (typeof read?.token === 'string' && Array.isArray(read.copies)) attachDraftCopies(opening, read.token, read.copies);
        // None for it (open read-only): nothing is kept, and leaving waits for nothing.
        else noDraftCopies(opening);
      },
      () => noDraftCopies(opening)
    );
}
useStore.subscribe((s) => follow(s.snapshot?.workspaceKey || null));
follow(useStore.getState().snapshot?.workspaceKey || null);

/**
 * How many canvas drafts on offer are still the author's to answer (lib/canvas-drafts, #3839), handed over when the
 * editor loads that module: none before, as only it offers any, and Welcome never evaluates the editing it checks them
 * with (#958).
 */
let waitingCanvasDrafts: () => number = () => 0;
export function provideWaitingCanvasDrafts(count: () => number): void {
  waitingCanvasDrafts = count;
  markRecovered();
}

// Text read back that is still the author's to answer holds the project open as unsaved: the Inspector's and code
// editors' copies, and text typed on the canvas (lib/canvas-drafts, #3839), under the one draft.
const markRecovered = () => markDraft(RECOVERED_DRAFT, waitingDraftCopies() > 0 || waitingCanvasDrafts() > 0);
onDraftCopiesChange(markRecovered);
useStore.subscribe((s, prev) => {
  if (s.canvasDrafts !== prev.canvasDrafts || (s.canvasDrafts.length > 0 && s.snapshot !== prev.snapshot)) markRecovered();
});

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => void flushDraftCopies());

/** The copies read back that are not saved yet, for their notices. */
export const useDraftCopyCards = () => useSyncExternalStore(onDraftCopiesChange, draftCopyCards, draftCopyCards);
