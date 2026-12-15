import { useRef } from 'react';
import type { PreviewFrameEnd } from '@shared/api';
import { api, getState, setState } from '../../store';
import { newSessionId } from '@shared/bridge';
import { frameTextFocus } from './inline-edit-state';
import { usePreviewLiveness } from './usePreviewLiveness';
import { PREVIEW_STALLED } from '../../lib/preview-liveness';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageProblem } from './usePageProblem';
import type { FrameLoading } from './useFrameLoad';
import type { TextEditing } from './useTextEditing';

/** Ends a page that stopped answering, and loads it again. */
export function useStuckPage(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  problem: PageProblem;
  load: FrameLoading;
  typing: TextEditing;
}) {
  const { url, frameReady, runtime } = canvas.site;
  const { frameAt, sessionNow, endedFrame, setSession } = canvas.frame;
  const { reverting, retrying, setRetrying, setFrameError, markTimedOut } = canvas.problem;
  const { setStudioRetry } = canvas.load;
  const { endInlineEdit } = canvas.typing;

  /**
   * A page that stopped answering (#4510, lib/preview-liveness): its renderer crashed, or its own script is stuck in a
   * loop. Its process is ended first (the editor's own never is), so the page loaded in its place gets a working one
   * rather than the stuck one, and a page loaded again twice in five minutes is left behind the notice instead, with
   * Restart. Nothing of the editor's goes with it: the project, the selection and History are the editor's, and text
   * being typed on the page is offered back as a draft, as any new page load does (endInlineEdit).
   */
  const endStuckFrame = (frame: string): Promise<PreviewFrameEnd> => {
    // Where the stuck page was last known to be, so a page loaded in the frame since is never the one ended.
    const at = urlNow.current && frameAt.current ? new URL(frameAt.current, urlNow.current).href : null;
    return Promise.resolve()
      .then(() => api.app.endPreviewFrame(frame, at))
      .catch(() => 'none' as const);
  };
  /** The preview server and Revert as the latest render has them, for a step taken after a wait. */
  const urlNow = useRef(url);
  urlNow.current = url;
  const revertingNow = useRef(reverting);
  revertingNow.current = reverting;
  /** The frame the page stopped answering in, while it is still the one shown, on the same server. */
  const stillStuck = (current: () => boolean) => {
    const frame = sessionNow.current;
    const at = urlNow.current;
    return () => current() && sessionNow.current === frame && urlNow.current === at;
  };
  /** The page is gone: text being typed on it is offered back as a draft now, and it takes nothing more. */
  const leaveStuckPage = () => {
    endedFrame.current = sessionNow.current;
    frameTextFocus.active = false;
    endInlineEdit();
    setState({ frameReady: false });
  };
  const liveness = usePreviewLiveness(
    !!url && frameReady && runtime.state === 'ready' && !retrying,
    (current, veto) => {
      const still = stillStuck(current);
      const frame = sessionNow.current;
      api.trace?.('canvas', 'the preview stopped answering: loading it again');
      void endStuckFrame(frame).then((ended) => {
        // Not when another page or frame has come since (Try again, another server, a page loaded in full), nor while
        // the window's developer tools are open: a page paused at a breakpoint answers nothing either.
        if (!still() || ended === 'debugging') return veto();
        // The page is gone: before Component Studio is asked again (by this or by a Revert on its way), since it
        // prepares its next preview only once no text is being edited.
        leaveStuckPage();
        // A Revert on its way loads a page of its own, in a process of its own now this one is ended.
        if (revertingNow.current) return veto();
        setRetrying(true);
        if (getState().definitionMode?.studio) setStudioRetry((n) => n + 1);
        else setSession(newSessionId());
      });
    },
    (current, veto) => {
      const still = stillStuck(current);
      void endStuckFrame(sessionNow.current).then((ended) => {
        if (!still()) return;
        if (ended === 'debugging') return veto();
        api.trace?.('canvas', 'the preview stopped answering again: leaving the restart to the author');
        setRetrying(false);
        setFrameError(PREVIEW_STALLED);
        // Kept until the page says it is ready again: a change it showed before it stopped never clears it.
        markTimedOut(true);
        leaveStuckPage();
      });
    }
  );

  return { urlNow, liveness };
}

export type StuckPage = ReturnType<typeof useStuckPage>;
