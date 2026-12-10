// ---------------------------------------------------------------------------
// The page watched as it scrolls, changes size and renders again: what the editor outlines is measured again
// ---------------------------------------------------------------------------

import { bridge } from './state.js';
import { markMoved, send, TEXT_ATTR } from './dom.js';
import { HAND_SCROLL_MS, noteGhostScroll } from './ghost.js';
import { scheduleRects } from './rects.js';
import { holdSelection } from './keep-in-view.js';
import { applyOverlaysShown, overlaysRevealed, overlaysShown } from './overlays.js';
import { hiddenWatched } from './hidden-reveal.js';
import { drafts, revealOpened } from './reveal.js';
import { carryEdit, commitEdit } from './inline-text.js';
import { closeLinkEditor } from './link-editor.js';
import { markForced } from './forced-states.js';
import { queueRenderErrors, RENDER_ERROR_ATTR, renderErrorsSent } from './reporting.js';
import { reconcileMove } from './move-preview.js';
import { noteHealthyScroll, noteRenderBroken, widthChanged as restoreWidthChanged } from './scroll-to.js';
import { reconcileStandIns } from './stand-ins.js';
import { reconcileDeletes } from './delete-preview.js';

/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installPageWatch() {
  const noted = () => !!document.querySelector(`[${RENDER_ERROR_ATTR}]`);
  // A note on the page as it loads: the page is not working from the start.
  noteRenderBroken(noted());
  // Captured, so a box scrolling inside the page (a carousel's list) moves the outlines of what is in it too, while
  // there are any to move.
  window.addEventListener(
    'scroll',
    (e) => {
      // The document itself scrolled, by the person's hand or in a scroll they started: the page draws the selection's
      // outline while it moves (see placeGhost).
      if (
        e.target === document &&
        bridge.ghostSpec &&
        bridge.selected &&
        (bridge.ghost || performance.now() - bridge.handScrollAt < HAND_SCROLL_MS)
      )
        noteGhostScroll();
      if (e.target === document) noteHealthyScroll();
      if (
        e.target === document ||
        bridge.selected ||
        bridge.reveal ||
        bridge.trackedMarks.length ||
        (bridge.hovered && bridge.mode === 'edit')
      )
        scheduleRects();
    },
    { passive: true, capture: true }
  );
  window.addEventListener('resize', () => {
    // The item is checked at another width: brought back into view if the new layout moved it out. A change of
    // height alone (the editor window resized) leaves the page where the author put it.
    const widthChanged = innerWidth !== bridge.lastWidth;
    // The author set another width: a scroll back to where the page was at the last one gives way, and where the page
    // is at this one is its place from now (#4511).
    if (widthChanged) restoreWidthChanged();
    if (bridge.reveal && widthChanged) {
      bridge.revealScroll = 'resize';
      bridge.revealDirty = true;
    }
    // The selection keeps showing what it showed at the last width, at the same place in the frame (issue #168).
    holdSelection(widthChanged, bridge.lastWidth);
    bridge.lastWidth = innerWidth;
    scheduleRects();
  });
  // The page shown as for a visitor who asks for reduced motion, or no longer (#3491): a rule that answers it can move
  // things without the page changing shape, so the outlines are measured again.
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => scheduleRects());
  // The page changing size can show the item being revealed at last (its section no longer hidden): where it is is
  // checked again, and nothing else, so a disclosure the page closed meanwhile stays closed.
  new ResizeObserver(() => {
    if (bridge.reveal) bridge.revealPlace = true;
    scheduleRects();
  }).observe(document.documentElement);
  new MutationObserver(() => {
    // A move shown before its save reached the page is brought up to date first, so what is measured below is where the
    // page now shows the element, and the page never paints it twice or back where it was. So is an element inserted or
    // duplicated: its stand-in goes as the page shows the element itself.
    reconcileMove();
    reconcileStandIns();
    // An element deleted before its save, rendered again by an earlier change, is taken out again before it is painted.
    reconcileDeletes();
    // The page re-rendered the element being edited away (an update arrived): the edit is over, unless the update left
    // its text as it was and it carries on in the element shown in its place (carryEdit, #5297), or waits a moment for
    // the page to show it. Text typed into it is handed to the editor as it would be on leaving it, never dropped: the
    // editor checks it against what the update changed before it is saved, and keeps it for the author when it cannot be.
    if (bridge.editing && (!bridge.editing.el.isConnected || markMoved(bridge.editing)) && !carryEdit()) {
      // A link still being typed has nowhere to go: say so, as saving does.
      if (bridge.linkEditor) {
        closeLinkEditor(false);
        send('linkDropped', { desc: bridge.editing.desc, editId: bridge.editing.editId });
      }
      commitEdit(true);
    }
    // An update re-rendered the page: a revealed item comes back closed, and without the text being typed. Brought up
    // to date once per frame, however many changes arrive.
    if (bridge.reveal || bridge.typed || revealOpened.size || drafts.size) bridge.revealDirty = true;
    // A dialog the author shows in place, rendered afresh, shows again before the frame is drawn; one put back while
    // its button was away (a Component Studio state previewed open) has the button say so once it is back.
    if (overlaysShown.size || overlaysRevealed.size || document.querySelector('[data-so-overlay-peek][aria-expanded="true"]'))
      applyOverlaysShown();
    // What was shown for the selection, rendered afresh (a hot update), comes back hidden, and an element asked for may
    // only now mount hidden: shown before the frame is drawn.
    if (hiddenWatched()) bridge.hiddenDirty = true;
    // Outlines are measured again only while there is one to keep in place, or an element a scroll waits for. With
    // nothing selected, hovered while editing or revealed, the editor already has none, so a change to the page is
    // neither measured nor reported.
    if (
      bridge.revealDirty ||
      bridge.hiddenDirty ||
      bridge.selected ||
      bridge.pendingScroll ||
      bridge.emptySpace ||
      bridge.trackedMarks.length ||
      (bridge.hovered && bridge.mode === 'edit')
    )
      scheduleRects();
    // The element held in a state was re-rendered (an update arrived): the new one is marked before it is painted.
    if (bridge.forced) markForced();
    // A code placement that threw shows its note: the editor hears of it (#1526).
    // Looked at as the page changes, before the scroll a note that shortened it brings: that is not the author's (#4511).
    const broken = noted();
    noteRenderBroken(broken);
    if (renderErrorsSent.size || broken) queueRenderErrors();
    // A text marker changing in place is watched too: the row being typed in may now show another list item.
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: [TEXT_ATTR] });
}
