import { useEffect, useRef, useSyncExternalStore } from 'react';
import { reachVersion, subscribeReach } from '../../lib/item-reach';
import { useScrollMotionJump } from '../../lib/scroll-motion-preview';
import { sameSlotTarget } from '@shared/slot-target';
import { refKey, sameRef } from '@shared/types';
import { getOverlay, getState, overlayView, setOverlay, useStore } from '../../store';
import { failedWithRevision, type SeenFailure } from '../../lib/page-gate';
import { styleStepping } from '../../lib/style-preview';
import { cursorsNow } from '../CanvasMarks';
import { cursorChat, cursorLeft, followCursorPlace, shareCursor, sharesCursor, subscribeCursorChat } from '../../lib/live-cursor';
import { shareCompareSelection } from '../../lib/compare-pick';
import { shownJump } from './usePageTracking';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { HoverMarks } from './useHoverMarks';
import type { Drops } from './useDrops';
import type { FrameLoading } from './useFrameLoad';
import type { PageTracking } from './usePageTracking';

/** Tells the page what to track again whenever something it depends on changes. */
export function useTrackingUpdates(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  hovers: HoverMarks;
  drops: Drops;
  load: FrameLoading;
  tracking: PageTracking;
}) {
  const { selection, mode, snapshot, stylesOpen, definitionMode } = canvas.site;
  const { frameRef, scrollRef, ready, readyNow } = canvas.frame;
  const { descFor } = canvas.measures;
  const { hoverChain, heldHover, canvasHover, peerMarksKey, framed, stylePartShown, pinsTracked, pinsWhere, setTagHidden, overTag } =
    canvas.hovers;
  const { slotTarget, screenSize } = canvas.drops;
  const { gate } = canvas.load;
  const { resolveHover, syncTrack } = canvas.tracking;

  // A move of the pointer this window sees outside the frame is off the page, whose moves it never sees (#4645): the
  // others stop being shown this app's pointer, even when the page cannot tell it has gone (a frame of another process
  // may not hear it). Over the frame (the editor's own controls drawn on it, a drag) it is still on the page.
  // Taken off the others' canvases when the canvas leaves its place, and when it goes altogether.
  useEffect(() => {
    const unfollow = followCursorPlace();
    return () => {
      shareCursor(null);
      unfollow();
    };
  }, []);

  useEffect(() => {
    const off = (e: PointerEvent) => {
      // Over the canvas (not a panel), within the part of the frame's box its scroller shows.
      const f = frameRef.current?.getBoundingClientRect();
      const v = scrollRef.current?.getBoundingClientRect();
      const overCanvas = e.target instanceof Element && e.target.closest('.canvas') !== null;
      const inside = (r: DOMRect | undefined) =>
        !r || (e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom);
      if (f && overCanvas && inside(f) && inside(v)) return;
      cursorLeft(performance.timeOrigin + e.timeStamp);
    };
    window.addEventListener('pointermove', off, true);
    return () => window.removeEventListener('pointermove', off, true);
  }, []);

  // Pointer events inside the page never reach this window, so any move seen here (the pasteboard, the chip,
  // a panel) means the pointer has left the page and the page's hover ends. A hover a Layers row set stays.
  useEffect(() => {
    const leave = (e: PointerEvent) => {
      // Resting on the name of what is hovered, or on one of its Add buttons, keeps it hovered.
      if ((e.target as Element | null)?.closest?.('.ov-label.outside, .ov-add')) return;
      if (!hoverChain.current) return;
      heldHover.current = false;
      hoverChain.current = null;
      const was = getOverlay().hover;
      if (was && sameRef(was, canvasHover.current)) setOverlay({ hover: null });
      canvasHover.current = null;
    };
    window.addEventListener('pointermove', leave, true);
    return () => window.removeEventListener('pointermove', leave, true);
  }, []);

  // A click changes what the next click would select, even if the pointer has not moved.
  useEffect(() => {
    if (hoverChain.current) resolveHover();
  }, [selection && refKey(selection), mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // How long the page has been behind is counted from when the editor took the revision. A save that failed after its
  // revision was taken (its files had reached the preview) arrives as that revision with the failure, and sends the
  // page no revision: picks stop waiting for one, and the save indicator shows the failure. A save that failed before
  // its revision moved leaves the one still publishing to be waited for.
  const saveFailed = snapshot?.saveFailure ? JSON.stringify(snapshot.saveFailure) : null;
  const seenFailure = useRef<SeenFailure>({ revision: 0, failure: null });
  useEffect(() => {
    const now = { revision: snapshot?.revision ?? 0, failure: saveFailed };
    gate.current!.took(now.revision);
    if (failedWithRevision(seenFailure.current, now)) gate.current!.failed();
    seenFailure.current = now;
  }, [snapshot?.revision, saveFailed]);

  // Keep the bridge in sync with selection, hover and document revisions. Asked again when Site styles opens or closes,
  // or Edit and Preview change places, so the page reports afresh what the canvas can draw again (an insertion's
  // arrival cue waits for that, and the page sends no report that would only repeat the last).
  // And when the style reach chosen for a list's item changes, which a size handle's drag on it follows.
  const reachV = useSyncExternalStore(subscribeReach, reachVersion);
  // A scroll motion jump answered, or let go of: its container is measured, or no longer.
  const motionJump = useScrollMotionJump();
  const jumpShown = shownJump(motionJump);
  // A colour, a gradient's stop or a picture's focus being dragged in the Inspector shows on the page as it moves: the
  // spacing handles step aside meanwhile, so they don't cover the words being judged against it (#5952).
  const styleStepShown = useSyncExternalStore(styleStepping.subscribe, styleStepping.get);
  useEffect(() => {
    if (ready) syncTrack();
  }, [
    ready,
    selection,
    snapshot?.revision,
    stylesOpen,
    mode,
    peerMarksKey,
    framed,
    stylePartShown,
    pinsTracked,
    pinsWhere,
    reachV,
    jumpShown,
    slotTarget,
    // A slot's end is the last layer shown at the screen size, so a size change can move it (#6066).
    screenSize
  ]); // eslint-disable-line react-hooks/exhaustive-deps
  // Compare sizes outlines the selection on each size's page as this page names it (#5506, lib/compare-pick), through a
  // placement it was picked through while a component is edited everywhere.
  useEffect(() => {
    shareCompareSelection(descFor(selection));
  }, [selection, snapshot?.revision, definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => shareCompareSelection(null), []);
  // The hover changes many times a second, and the canvas is not drawn again for it (#3885): CanvasChrome draws it, and
  // what else follows it follows it here, once the update that changed it is done.
  const syncTrackNow = useRef(syncTrack);
  syncTrackNow.current = syncTrack;
  // A slot row in Layers the pointer comes to or leaves (#6066): its region is measured, or no longer.
  useEffect(
    () =>
      overlayView.subscribe((now, was) => {
        if (!sameSlotTarget(now.slotHover, was.slotHover) && (now.slotHover || was.slotHover) && readyNow.current) syncTrackNow.current();
        // The headings a Heading level sets, shown or taken away (#6256): measured, or no longer.
        if (now.levelScope !== was.levelScope && readyNow.current) syncTrackNow.current();
      }),
    []
  );
  useEffect(() => {
    let live = true;
    let queued = false;
    const off = overlayView.subscribe((now, was) => {
      if (now.hover === was.hover) return;
      if ((now.hover && refKey(now.hover)) !== (was.hover && refKey(was.hover))) {
        // Escape hid the last one's name until the pointer moved to another element.
        setTagHidden(false);
        // Its name went away under the pointer, which fires no pointer leave.
        overTag.current = false;
      }
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (live && readyNow.current) syncTrackNow.current();
      });
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  // The others' pointers move many times a second (#4645): the page is asked to measure them again whenever one moves,
  // and told whether to report this app's own pointer, without the canvas being drawn again (PeerCursors draws them).
  useEffect(() => {
    // And this app's own cursor chat (#4646) as it opens and ends, never at its keystrokes.
    const keyOf = (s: ReturnType<typeof getState>) => {
      const cursors = cursorsNow(s);
      return `${sharesCursor(s)}|${cursorChat()?.seq ?? ''}|${cursors.length ? JSON.stringify(cursors.map((c) => [c.key, c.page])) : ''}`;
    };
    let was = keyOf(getState());
    let live = true;
    let queued = false;
    const changed = () => {
      const now = keyOf(getState());
      if (now === was) return;
      was = now;
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (live && readyNow.current) syncTrackNow.current();
      });
    };
    const off = useStore.subscribe(changed);
    const offChat = subscribeCursorChat(changed);
    return () => {
      live = false;
      off();
      offChat();
    };
  }, []);

  return { motionJump, jumpShown, styleStepShown };
}

export type TrackingUpdates = ReturnType<typeof useTrackingUpdates>;
