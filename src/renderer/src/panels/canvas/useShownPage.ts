import { useEffect, useRef } from 'react';
import { refKey } from '@shared/types';
import { getState, setState } from '../../store';
import { inDefinition, needsStudio, toDefinitionRef } from '@shared/model';
import { NEW_STUDIO } from '@shared/studio';
import { perfMark, perfOn } from '../../lib/perf';
import { clearWantedVisit, setFrameVisit, visitWanted } from './navigation';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { FrameLoading } from './useFrameLoad';
import type { PageVisits } from './usePageVisits';

/** Opens the page the editor shows as that changes, and leaves a component whose design is gone. */
export function useShownPage(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  load: FrameLoading;
  visits: PageVisits;
}) {
  const { view, url, frameReady, definitionMode, state, pageId, mode, snapshot, selection } = canvas.site;
  const { ready, showsStudio, frameAt } = canvas.frame;
  const { placementRef, hoverPlacement } = canvas.measures;
  const { leavingFrame } = canvas.load;
  const { openShownPage, visit } = canvas.visits;

  useEffect(() => {
    setFrameVisit((path, fullReload = false) => {
      if (path === null) {
        if (ready) openShownPage();
        return ready;
      }
      if (!ready) return false;
      return visit(path, fullReload);
    });
    return () => {
      setFrameVisit(null);
    };
  });
  // Navigate when the current page changes. A frame that has just become ready while a post is visited (the preview
  // restarted) stays on the post its 'ready' report asked for again.
  const shownBefore = useRef<string | null>(null);
  useEffect(() => {
    const key = `${view?.key}\n${view?.route}`;
    const first = shownBefore.current === null;
    const moved = shownBefore.current !== key;
    shownBefore.current = key;
    // Another page chosen is what the frame shows from now on, even before it is ready.
    if (moved && !first) clearWantedVisit();
    // Switching again while a previous handoff is still loading starts the new page immediately without waiting for
    // the superseded hidden frame to finish.
    if (view?.route && !showsStudio() && ((ready && (moved || !visitWanted)) || (moved && !first && !!leavingFrame && !!url)))
      openShownPage();
  }, [view?.key, view?.route, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  // The page shown ready to edit, however it arrived (loaded in full, or in place): where switching pages is timed to
  // (scripts/perf: pageSwitch).
  useEffect(() => {
    if (perfOn && frameReady) perfMark('canvas.pageReady', { path: frameAt.current, mode: getState().mode, studio: showsStudio() });
  }, [frameReady]); // eslint-disable-line react-hooks/exhaustive-deps

  // The component being edited went away (its copy was undone): editing it everywhere ends. A snapshot that takes it
  // away ends the mode itself (keepViewValid); this covers a mode entered for a component that had already gone.
  useEffect(() => {
    if (definitionMode && state && !state.components[definitionMode.definitionId])
      setState({ definitionMode: null, pageId: definitionMode.returnPageId, selection: null });
  }, [definitionMode, state]);
  // Editing everywhere a component the page no longer places (its last placement there removed or undone): Component
  // Studio shows it on its own, so the canvas still has it to edit. Not while previewing, where a visitor's link moves
  // the page on: back in Edit, it is shown there.
  useEffect(() => {
    const s = getState();
    // A request the AI is still working on can take a placement away and put it back (stopped, it is rolled back): the
    // view follows the project once it settles.
    if (state && s.mode === 'edit' && !s.snapshot?.aiBusy && needsStudio(state, s.definitionMode, s.pageId))
      setState({ definitionMode: { ...s.definitionMode!, studio: NEW_STUDIO } });
  }, [definitionMode, state, pageId, mode, snapshot?.aiBusy]);
  // A new component being edited starts without a remembered placement (declared first: it runs before the
  // effect below, which may set one).
  useEffect(() => {
    placementRef.current = null;
    hoverPlacement.current = null;
  }, [definitionMode?.definitionId]);
  // While editing everywhere, a selection made through a placement (entering the mode, the page's own
  // commands) becomes the component's own node, so Layers, the inspector and edits all name the design.
  useEffect(() => {
    const st = state;
    if (!definitionMode || !selection || !st || inDefinition(selection, definitionMode.definitionId)) return;
    const hit = toDefinitionRef(st, definitionMode.definitionId, selection);
    if (hit) placementRef.current = hit.placement;
    setState({ selection: hit?.ref ?? null });
  }, [definitionMode?.definitionId, selection && refKey(selection)]); // eslint-disable-line react-hooks/exhaustive-deps
}
