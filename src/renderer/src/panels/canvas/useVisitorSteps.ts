import { useEffect, useRef } from 'react';
import { getState, setState, useStore } from '../../store';
import { newSessionId } from '@shared/bridge';
import { startJourney, stepTarget } from '../../lib/preview-history';
import { clearWantedVisit, setVisitorStep, siteNow } from './navigation';
import { inlineEdit } from './inline-edit-state';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PreviewAddress } from './usePreviewAddress';
import type { PageVisits } from './usePageVisits';

/** A visitor's way through the site in Preview: back, forward, and back to editing. */
export function useVisitorSteps(canvas: { site: CanvasSite; frame: FrameSession; visitor: PreviewAddress; visits: PageVisits }) {
  const { mode, studioView } = canvas.site;
  const { frameAt, showsStudio, setSession, ready, post } = canvas.frame;
  const { previewFrom, journeyRef, setJourney } = canvas.visitor;
  const { sentBack, openShownPage } = canvas.visits;

  // Entering Preview starts the visitor's journey where the frame is (or carries on with the last one, when the
  // author went back to editing, opened no other page and moved none). A page the editor is still opening is where
  // it starts, once the frame is there.
  // What Edit returns to, chosen again while previewing (Preview pressed with a layer picked), starts from where the
  // frame is then.
  const previewReturn = useStore((s) => s.previewReturn);
  useEffect(() => {
    if (getState().mode === 'preview' && previewReturn) previewFrom.current = frameAt.current !== null ? journeyRef.current.at : null;
  }, [previewReturn]);
  const modeBefore = useRef(mode);
  /** Previewing the site, rather than a component on its own in Component Studio, which has no visitor's journey. */
  const sitePreview = mode === 'preview' && !studioView;
  useEffect(() => {
    const left = modeBefore.current === 'preview' && mode === 'edit';
    modeBefore.current = mode;
    // Where a visitor's link went is named only while previewing; the next Preview starts on the editor's page.
    if (mode !== 'preview' && getState().sitePreviewAt !== null) setState({ sitePreviewAt: null });
    if (mode === 'preview') sentBack.current = null;
    // Back in Edit, the canvas shows the page the editor names, wherever Preview went (the blog index, a post): an
    // address visited there is not reopened, and the frame goes back unless it is on that page already (#868). Called
    // here rather than through showEditedPage, whose frameVisit is not set again until a later effect of this render.
    if (left) {
      clearWantedVisit();
      // In Component Studio what the visitor did (a tab chosen, a drawer opened) goes, in a new frame of the same
      // preview, so Edit shows what the preview bar says.
      // An inline edit Preview is still finishing keeps its frame, so what was typed is not lost with it.
      if (showsStudio()) {
        if (studioView && !inlineEdit.active) setSession(newSessionId());
      } else if (ready) openShownPage();
    }
    // Where the frame is when Preview is entered (or, while a page is still opening, the first entry it reports).
    previewFrom.current = sitePreview && frameAt.current !== null ? journeyRef.current.at : null;
    if (!sitePreview) return;
    setJourney(startJourney(journeyRef.current, siteNow(), frameAt.current !== null));
  }, [mode, sitePreview]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Back or Forward: the frame steps through its own history, so the site restores the page and its scroll. */
  function step(dir: 'back' | 'forward'): boolean {
    const key = getState().mode === 'preview' && !getState().definitionMode?.studio ? stepTarget(journeyRef.current, dir) : null;
    if (!key) return false;
    post('traverse', { key });
    return true;
  }
  useEffect(() => {
    setVisitorStep(step);
    return () => {
      setVisitorStep(null);
    };
  });

  return { sitePreview, step };
}

export type VisitorSteps = ReturnType<typeof useVisitorSteps>;
