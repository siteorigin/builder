import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { activeWorkspace, canvasCovered } from '../../lib/workspace';
import { api, getState, setState, useStore } from '../../store';
import { newSessionId, type BridgeMessage } from '@shared/bridge';
import { createPageGate, PAGE_CATCH_UP_MS, type PageGate } from '../../lib/page-gate';
import { StudioLoads, capturingSurround, studioSpec } from '@shared/studio';
import { useCanvasScheme } from '../../lib/appearance';
import { axesOf } from '@shared/variants';
import { componentPreviewShown } from '../../lib/component-open';
import { setStudioView } from '../../lib/actions';
import { HANDOFF_MS, leavingLoad, shownLoad, type FrameLoad } from '../../lib/frame-handoff';
import { isRemoteShell } from '../../lib/remote-session';
import type { HeldPick } from './useBridgeMessages';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageProblem } from './usePageProblem';

/**
 * What the frame is given to load, the page or a component on its own, and the page kept on screen until it is
 * ready.
 */
export function useFrameLoad(canvas: { site: CanvasSite; frame: FrameSession; problem: PageProblem }) {
  const { url, studioView, state, mode, initialRoute, workspaceKey, runtime, frameReady } = canvas.site;
  const {
    keepFrom,
    shownNow,
    keptError,
    setSession,
    studioAt,
    handoffRoute,
    session,
    setReady,
    endKeptHold,
    stylePort,
    shownState,
    handoffExpired,
    endedFrame,
    readySession,
    setShownState,
    leavingFrameRef,
    setHandoffExpired
  } = canvas.frame;
  const { frameError, retrying } = canvas.problem;

  /**
   * Whether the page still shows an older version of the project than the editor has: a save's update has not reached
   * it yet (lib/page-gate). What is picked or measured on it would be the old page, so picks and canvas
   * edits wait, and work again once the page says it shows the new version, reports that the update failed, or has
   * been waited for long enough. A click made meanwhile is taken again then.
   */
  const gate = useRef<PageGate | null>(null);
  // The host's project in a live session has no fallback (#766): every change it sends is published to its preview and
  // followed by a reload, so a page behind it is shown again soon, and one that waited too long could be edited blind.
  gate.current ??= createPageGate(
    () => getState().snapshot?.revision ?? 0,
    undefined,
    () => (isRemoteShell(getState()) ? Infinity : PAGE_CATCH_UP_MS)
  );
  const pageBehind = () => gate.current!.behind();
  /** The latest render's handling of a message from the page, for a click the gate held to be taken with. */
  const pageMessage = useRef<((m: BridgeMessage, unmeasured: boolean, held?: HeldPick) => void) | null>(null);
  useEffect(() => () => gate.current?.drop(), []);
  // The frame is reset whenever the preview server changes: in this render, so no frame of the last server is ever
  // given an address on the next one. The page shown stays on screen until the new server's page is ready (#4508).
  const [sessionUrl, setSessionUrl] = useState(url);
  /** This render gives way to one with the new server's session: nothing it works out about the frame is kept. */
  const serverChanging = sessionUrl !== url;
  if (serverChanging) {
    setSessionUrl(url);
    keepFrom.current = shownNow.current?.session ?? null;
    keptError.current = frameError;
    setSession(newSessionId());
  }
  /** What the preview in the frame (or on its way there) was made from, so the same request is never made twice. */
  const studioFrom = useRef<string | null>(null);
  /** The studio has stopped the frame taking picks until its first preview of the component arrives. */
  const studioPending = useRef(false);
  const studioLoads = useRef<StudioLoads | null>(null);
  /** The latest revision the frame has applied (its bridge said so), on the preview server running now. */
  const frameApplied = useRef<number | null>(null);
  /** A prepared preview waiting for the frame on screen to apply its save before it replaces it (swapHold). */
  const studioSwap = useRef<{ revision: number; show: () => void } | null>(null);
  studioLoads.current ??= new StudioLoads((key) => void api.project.releaseComponentPreview(key).catch(() => undefined));
  const [studioRetry, setStudioRetry] = useState(0);
  const variantStyle = useStore((s) => s.variantStyle);
  const studioDef =
    studioView && state && Object.hasOwn(state.components, studioView.definitionId) ? state.components[studioView.definitionId] : null;
  // A placement's content is read from the project as it is now: an edit to that placement (or its removal) is a new request.
  const studioPlacementState = studioView?.studio?.placement ? state : undefined;
  // The palette the frame shows the studio's preview in (#4533): surroundings taken from a page in another palette
  // give way to the site's own surface until the canvas shows that one again.
  const studioScheme = useCanvasScheme();
  // While the page is still asked for the surroundings of the placement the studio was opened from, the frame keeps
  // the page and nothing is prepared: the first preview is shown in them, never without them first.
  const studioRequest = useMemo(
    () =>
      studioView?.studio && studioDef && !capturingSurround(studioView.studio)
        ? JSON.stringify(studioSpec(studioDef, studioView.studio, variantStyle, studioPlacementState ?? undefined, studioScheme))
        : null,
    [studioView, studioDef, variantStyle, studioPlacementState, studioScheme]
  );
  // Component Studio's board (#3465): every option of one axis side by side, over the canvas, while editing with the
  // canvas in view. The canvas's own frame stays loaded under it, out of reach.
  const covered = useStore((s) => canvasCovered(activeWorkspace(s)));
  const boardAxis = studioView?.studio?.board;
  // Only whether its axis is still there: the frames themselves (a grid's pairs) are the board's to work out.
  const boardGone = !!boardAxis && !!studioDef && !axesOf(studioDef).some(([axis]) => axis === boardAxis);
  // An axis removed since (an edit, an Undo) closes its board, so a later Redo does not open it again unasked.
  useEffect(() => {
    if (boardGone) setStudioView({ board: undefined });
  }, [boardGone]);
  // A theme component opened from the Components tab (#3470) is shown over the canvas, and over the board.
  const themeShown = useStore(componentPreviewShown) && !covered;
  // Not while the studio still asks its page for surroundings (#4533): its frames would show first without them.
  const boardShown =
    !!boardAxis && !boardGone && !!studioDef && mode === 'edit' && !covered && !themeShown && !capturingSurround(studioView?.studio);
  /** The prepared preview waiting to replace the frame (if one is) goes in now. */
  const swapStudio = () => {
    const swap = studioSwap.current;
    studioSwap.current = null;
    swap?.show();
  };
  /** The name of the component edited everywhere, for what the canvas says about its preview. */
  const studioDefName = () => {
    const s = getState();
    const id = s.definitionMode?.definitionId;
    return id && s.snapshot && Object.hasOwn(s.snapshot.state.components, id) ? s.snapshot.state.components[id].name : undefined;
  };
  const initialSrc = useMemo(() => {
    if (!url) return null;
    if (studioAt.current?.url === url) return url + studioAt.current.path;
    const target = handoffRoute.current?.session === session ? handoffRoute.current.route : initialRoute;
    return target ? url + target : null;
  }, [url, session]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new frame (another server, or Try again) is not ready until it says so: nothing is sent to it before then.
  useEffect(() => {
    setState({ frameReady: false });
    setReady(false);
    endKeptHold(false);
  }, [url, session]);
  // Nor to a page kept on screen while it loads (#4508): its port for styles is closed in the commit that leaves it.
  // Nor is the new frame anywhere yet, for Compare sizes (#5380), another server or Try again at the same address
  // included: forgotten in that same commit, before the new frame's first report can be heard.
  useLayoutEffect(() => {
    stylePort.current?.close();
    stylePort.current = null;
    if (getState().canvasAt) setState({ canvasAt: null });
  }, [url, session]);

  // The page shown stays on screen, out of reach, while the frame that replaces it loads (#4508): for a reload the
  // canvas asked for (reloadFrame) or a server restarting, never across projects, for Component Studio's previews, once
  // the preview has failed since it began, for a frame whose process was ended, nor past HANDOFF_MS for a frame that
  // never says it is ready (a server's own start aside, which reports its own progress and failure).
  const currentLoad: FrameLoad | null = initialSrc ? { session, src: initialSrc, opening: workspaceKey ?? null } : null;
  // A restart can keep the page on screen. During Close Project, idle releases it before its server stops.
  const closingProject = useStore((s) => s.leaving && s.runtime.state === 'idle');
  const handoffHold =
    !!shownState &&
    !closingProject &&
    keepFrom.current === shownState.session &&
    handoffExpired !== shownState.session &&
    endedFrame.current !== shownState.session &&
    !(frameError && !retrying && frameError !== keptError.current) &&
    runtime.state !== 'error' &&
    runtime.state !== 'unavailable' &&
    !studioView &&
    !studioAt.current;
  const shown = shownLoad(shownState, {
    current: currentLoad,
    ready: frameReady && readySession.current === session,
    hold: handoffHold,
    opening: workspaceKey ?? null
  });
  // Not from a render the server's change replaces: there the frame's session is still the last server's, with the next
  // one's address, which the page kept must never be given.
  if (shown !== shownState && !serverChanging) setShownState(shown);
  if (!serverChanging) shownNow.current = shown;
  const leavingFrame = leavingLoad(shown, currentLoad);
  leavingFrameRef.current = !!leavingFrame;
  const serverStarting = runtime.state === 'starting' || runtime.state === 'preparing';
  useEffect(() => {
    if (!leavingFrame || serverStarting) return;
    const t = setTimeout(() => setHandoffExpired(leavingFrame.session), HANDOFF_MS);
    return () => clearTimeout(t);
  }, [leavingFrame?.session, session, serverStarting]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    gate,
    pageBehind,
    pageMessage,
    studioFrom,
    studioPending,
    studioLoads,
    frameApplied,
    studioSwap,
    studioRetry,
    setStudioRetry,
    studioDef,
    studioScheme,
    studioRequest,
    covered,
    themeShown,
    boardShown,
    swapStudio,
    studioDefName,
    initialSrc,
    leavingFrame
  };
}

export type FrameLoading = ReturnType<typeof useFrameLoad>;
