import { useEffect, useState } from 'react';
import { REPLAY_ENTRANCE_EVENT, type ReplayEntranceDetail } from '../../lib/entrance-replay';
import { currentScrollMotionJump, SCROLL_MOTION_PREVIEW_EVENT, type ScrollMotionPreviewDetail } from '../../lib/scroll-motion-preview';
import { getState } from '../../store';
import { frameShowsOrigin } from '@shared/bridge';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { FrameLoading } from './useFrameLoad';
import type { CanvasPane } from './useCanvasSize';
import type { PracticeForms } from './usePracticeForms';
import type { PageTracking } from './usePageTracking';

/** Keeps the page told of how it is being shown: the mode, the zoom, the state styled, what is revealed in it. */
export function usePageSync(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  load: FrameLoading;
  pane: CanvasPane;
  sends: PracticeForms;
  tracking: PageTracking;
}) {
  const { revealedItem, mode, inspectorShown, snapshot, view, definitionMode, typedText, origin, styleState, styleStatePart, selection } =
    canvas.site;
  const { ready, post, frameRef, setFormsView } = canvas.frame;
  const { descFor } = canvas.measures;
  const { studioPending } = canvas.load;
  const { zoom } = canvas.pane;
  const { setLastSend, setLiveRequest, setPractice, practice } = canvas.sends;
  const { syncReveal, syncTypedText, syncForcedState } = canvas.tracking;

  useEffect(() => {
    if (ready) syncReveal();
  }, [ready, revealedItem, mode, inspectorShown, snapshot?.revision, view?.key, definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (ready) syncTypedText();
  }, [ready, typedText, mode, inspectorShown, snapshot?.revision, view?.key, definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (ready) post('mode', { mode: studioPending.current ? 'edit' : mode, canvas: true });
  }, [mode, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // The Inspector's jump through a rise (#5056): asked of the page once it has been told Preview, after the effect
  // above in the same render, so the page never hears it while still in Edit. One the editor has since let go of
  // (another jump, selection, mode, page or revision) is never asked.
  const [jumpAsked, setJumpAsked] = useState<ScrollMotionPreviewDetail | null>(null);
  useEffect(() => {
    const ask = (e: Event) => setJumpAsked((e as CustomEvent<ScrollMotionPreviewDetail>).detail ?? null);
    window.addEventListener(SCROLL_MOTION_PREVIEW_EVENT, ask);
    return () => window.removeEventListener(SCROLL_MOTION_PREVIEW_EVENT, ask);
  }, []);
  useEffect(() => {
    if (!jumpAsked) return;
    if (currentScrollMotionJump()?.id !== jumpAsked.id) {
      setJumpAsked(null);
      return;
    }
    // Not yet to a frame that holds no page of the preview's (one replacing it): it is asked once that page is ready.
    if (!ready || mode !== 'preview' || studioPending.current || !frameShowsOrigin(frameRef.current, origin)) return;
    const desc = descFor(getState().selection);
    if (desc) post('scrollMotionPreview', { id: jumpAsked.id, point: jumpAsked.point, desc });
    setJumpAsked(null);
  }, [jumpAsked, ready, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // The page draws the editor's own controls (the formatting toolbar) at the editor's size: it is told the zoom as it
  // changes, a window resized at Fit included.
  useEffect(() => {
    if (ready) post('chromeScale', { scale: zoom });
  }, [zoom, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (ready) syncForcedState();
    // The selection itself, not its key: in Edit everywhere a click on the same node in another placement shows it there.
  }, [ready, mode, styleState, styleStatePart, inspectorShown, selection, snapshot?.revision, view?.key, definitionMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // The Inspector's Replay: the selection's entrance plays once in the page, wherever it is (#3500). The page plays it
  // only while that is still its selection; a frame that has not reported a page yet has nothing to play.
  useEffect(() => {
    const replay = (e: Event) => {
      const preset = (e as CustomEvent<ReplayEntranceDetail>).detail?.preset;
      const desc = ready ? descFor(getState().selection) : null;
      if (desc) post('replayEntrance', preset ? { desc, preset } : { desc });
    };
    window.addEventListener(REPLAY_ENTRANCE_EVENT, replay);
    return () => window.removeEventListener(REPLAY_ENTRANCE_EVENT, replay);
  }); // re-bound each render, as the frame's messages are, so it posts to the frame shown now

  // Each visit to Preview starts practising successful sends, with nothing said about earlier ones.
  useEffect(() => {
    setLastSend(null);
    setLiveRequest(null);
    setFormsView((v) => v + 1);
    if (mode === 'preview') setPractice('success');
  }, [mode]);
  useEffect(() => {
    if (ready) post('formPractice', { result: practice });
  }, [practice, ready]); // eslint-disable-line react-hooks/exhaustive-deps
}
