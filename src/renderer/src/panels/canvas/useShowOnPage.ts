import { useEffect, useRef } from 'react';
import { treeFor, type BridgeDesc } from '@shared/model';
import { refKey } from '@shared/types';
import { getState, setState, useStore } from '../../store';
import { samePath } from '../../lib/frame-nav';
import { arrivedRestored, documentOf } from '../../lib/scroll-memory';
import { componentPreviewShown } from '../../lib/component-open';
import { pageInSight } from '../../lib/history-notice';
import { takeUnscrolled } from '../../lib/actions';
import { shownEnd } from './slotRegion';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { ArrivalCue } from './useArrivalCue';
import type { Drops } from './useDrops';

/** How long after an Undo or Redo was sent its change may still be brought into view, as a page still loading arrives. */
const HISTORY_CHANGE_MS = 10_000;

/** Brings what was asked for into view: the selection, what was just moved, what Undo or Redo changed. */
export function useShowOnPage(canvas: { site: CanvasSite; frame: FrameSession; measures: PageMeasures; cues: ArrivalCue; drops: Drops }) {
  const { view, selection, frameReady } = canvas.site;
  const { keptHolding, ready, showsStudio, frameAt, scrollMemory, session, viewNow, arrivalScrolled, post, shownRevision } = canvas.frame;
  const { descFor } = canvas.measures;
  const { showOnArrival } = canvas.cues;
  const { slotTarget, screenSize } = canvas.drops;

  const showSelection = useStore((s) => s.showSelection);
  const showMoved = useStore((s) => s.showMoved);
  const showChange = useStore((s) => s.showChange);

  // A new selection is scrolled to once the frame shows its page (not one picked on the page: selectOnPage), and so
  // is one a Layers row asks to show again (showLayer). Asked from Layers, one taller than the page shows from its top. One made with a page change (a page
  // opened at its remembered place, a usage on another page) is scrolled to when the page says it has arrived
  // (`navigated`). The selection Edit makes again after Preview stays where the visitor left the page.
  const shownFor = useRef(showSelection);
  useEffect(() => {
    // Not while the page waits under the picture kept of it, which is of the page at its top (#1766): asked once it
    // has taken the picture's place.
    if (keptHolding) return;
    // A request is for the moment it is made: one the page could not take then never carries over to a later pick,
    // except to the page it is on its way to (a section picked from the command menu on another page, issue #902).
    const show = shownFor.current !== showSelection;
    shownFor.current = showSelection;
    const desc = ready && (showsStudio() || (view?.route && samePath(view.route, frameAt.current))) ? descFor(selection) : null;
    // A mode change can make the frame temporarily unready. Keep the unscrolled selection until there is a page to
    // receive it, otherwise the next ready effect scrolls the visitor's page back to the selected element.
    const quiet = desc ? takeUnscrolled(selection) : false;
    // Kept through the frame becoming ready on the page it is leaving; let go once delivered or another is selected.
    const key = selection ? refKey(selection) : null;
    if (show && !desc) showOnArrival.current = key;
    else if (desc || showOnArrival.current !== key) showOnArrival.current = null;
    // A page loaded again and taken back to where the author had it (#4511) stays there: only a Show asked for now moves it.
    // Asked of every selection, none included, so one made since ends what the arrival kept from it.
    const restored = arrivedRestored(scrollMemory.current, documentOf(session, viewNow()?.navigationId), key) && !show && !!desc;
    // A page-switch handoff already scrolled to this selection before revealing the frame: do not re-scroll on release.
    const alreadyScrolled = !show && !!key && arrivalScrolled.current?.session === session && arrivalScrolled.current?.key === key;
    if (arrivalScrolled.current && (alreadyScrolled || arrivalScrolled.current.key !== key)) arrivalScrolled.current = null;
    if (desc && (show || !quiet) && !restored && !alreadyScrolled) post('scrollTo', show ? { desc, show } : { desc });
  }, [ready, selection && refKey(selection), showSelection, keptHolding]); // eslint-disable-line react-hooks/exhaustive-deps

  // A slot picked in Layers for Insert (#6066) is brought into view where the next thing goes: by the last layer it
  // holds (the line after it), or its placeholder; unless that shows already.
  useEffect(() => {
    const s = getState();
    const st = s.snapshot?.state;
    if (!ready || !slotTarget || !st || s.mode !== 'edit' || s.definitionMode) return;
    const n = treeFor(st, slotTarget.owner)?.nodes[slotTarget.parentId];
    if (n?.kind !== 'instance') return;
    const ids = n.slots?.[slotTarget.slot] ?? [];
    const end = shownEnd(st, slotTarget.owner, ids, s.viewport);
    // Every layer it holds hidden at this size: nothing on the page to bring into view.
    if (ids.length && end < 0) return;
    const last = ids[end];
    const desc = descFor(
      last
        ? { owner: slotTarget.owner, instancePath: [], nodeId: last }
        : { owner: slotTarget.owner, instancePath: [], nodeId: slotTarget.parentId, slot: slotTarget.slot }
    );
    if (desc) post('scrollTo', { desc });
  }, [ready, slotTarget, screenSize]); // eslint-disable-line react-hooks/exhaustive-deps

  // A selection moved from the keyboard (issue #902) is shown where it went. The page may still show it in its old
  // place, so one the page does not have yet is asked about the move's revision: the page waits for it, and the
  // author scrolling or clicking there meanwhile ends the wait. Asked once, and only while it is still selected.
  useEffect(() => {
    if (!showMoved) return;
    setState({ showMoved: null });
    if (!ready || getState().mode === 'preview' || getState().selection !== showMoved.ref) return;
    const desc = showsStudio() || (view?.route && samePath(view.route, frameAt.current)) ? descFor(showMoved.ref) : null;
    if (!desc) return;
    post('scrollTo', shownRevision.current >= showMoved.revision ? { desc } : { desc, revision: showMoved.revision });
  }, [showMoved]); // eslint-disable-line react-hooks/exhaustive-deps

  // What an Undo or Redo changed on the page shown is brought into view, unless the first of it that shows is in sight
  // already (#4060): the page waits for the step's revision, and leaves the selection where the author has it. Asked
  // once, of the page as the step left it, when the frame is ready there (a page still loading, or still on its way
  // from the page before, is asked once it arrives); one that has moved on since (another change, another page,
  // Preview, another pick) or waited too long is not asked.
  useEffect(() => {
    if (!showChange) return;
    const s = getState();
    const { picked } = showChange;
    const stale =
      s.mode !== 'edit' ||
      (s.selection ? refKey(s.selection) : null) !== (picked.selection ? refKey(picked.selection) : null) ||
      s.layerSet !== picked.layerSet ||
      s.slotTarget !== picked.slotTarget ||
      s.showSelection !== picked.showSelection ||
      s.snapshot?.workspaceKey !== showChange.workspaceKey ||
      s.snapshot.revision !== showChange.revision ||
      !pageInSight(s, showChange.pageId) ||
      componentPreviewShown(s) ||
      Date.now() - showChange.asked > HISTORY_CHANGE_MS;
    if (stale) return void setState({ showChange: null });
    if (!ready || !view?.route || !samePath(view.route, frameAt.current)) return;
    setState({ showChange: null });
    const descs = showChange.refs.map((ref) => descFor(ref)).filter((d): d is BridgeDesc => !!d);
    if (!descs.length) return;
    post('showChange', {
      descs,
      // With the selection as the editor has it: one the step let go of may reach the page just after this.
      selected: descFor(s.selection),
      // The step's own revision, which a page past it has moved on from; waited for only when the page is known not to
      // have it yet (a page just loaded shows the editor's revision before its bridge hears of any).
      revision: showChange.revision,
      wait: shownRevision.current < showChange.revision,
      asked: showChange.asked
    });
  }, [showChange, ready, frameReady]); // eslint-disable-line react-hooks/exhaustive-deps
}
