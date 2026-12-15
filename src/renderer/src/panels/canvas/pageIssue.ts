import { errorText, getState, stepHistory, toast } from '../../store';
import { stillNewest } from '../../lib/preview-error';
import { PREVIEW_STALLED } from '../../lib/preview-liveness';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageProblem } from './usePageProblem';
import type { FrameLoading } from './useFrameLoad';
import type { FrameRecovery } from './useFrameRecovery';

/** Whether the frame can be worked on now, and what the card for a problem with its page says and offers. */
export function pageIssue(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  problem: PageProblem;
  load: FrameLoading;
  recovery: FrameRecovery;
}) {
  const { runtime, url, frameReady, mode, templateMode, state, view, snapshot } = canvas.site;
  const { reloadFrame } = canvas.frame;
  const { frameError, issueCause, slowPage, reverting, setRetrying, retrying, setReverting } = canvas.problem;
  const { leavingFrame, setStudioRetry } = canvas.load;
  const { buildIssue } = canvas.recovery;

  // The frame shows a page the editor has not confirmed (one leaving, or one that never arrived): it takes no picks,
  // nothing is drawn on it, and it steps back. "Opening" is that, before anything has been reported wrong.
  // So does the frame on its way while the page it replaces stays on screen (#4508), the server's restart included.
  const staleFrame = ((runtime.state === 'ready' && !!url) || !!leavingFrame) && !frameReady && mode === 'edit';
  // A layout with no entry to show it on: the page left behind is covered, and out of the tab order with it.
  const noEntries = !!templateMode && !!state && !view?.route;
  const opening = staleFrame && !frameError && runtime.state === 'ready';
  // A page that is showing but threw is not "couldn't be previewed", while editing or in Preview: something on it went
  // wrong. Only while editing does a page that never opened say how long it was waited for.
  // What the page's error can be put down to, while it still holds: the same error, the change still History's newest
  // and undoable (not while the AI works), the component still in the project.
  const cause = issueCause && issueCause.message === frameError && !slowPage ? issueCause : null;
  const revertOffered =
    cause?.revert && snapshot?.history.canUndo && !snapshot.aiBusy && !snapshot.readOnly && stillNewest(snapshot.history, cause.revert.key)
      ? cause.revert
      : null;
  const sourceOffered = cause?.definitionId && snapshot?.state.components[cause.definitionId] ? cause.definitionId : null;
  /** What went wrong, under the bar's own words, naming the component it was put down to (#1526). */
  // A build error is named before the page has said it is ready too (#4509): its overlay may be all that arrived.
  const issueDetail =
    cause && (frameReady || cause.message === buildIssue.current) && !slowPage
      ? sourceOffered
        ? `${snapshot!.state.components[sourceOffered].name}: ${cause.message}`
        : cause.message
      : null;
  /** Load the page again, as Try again does. In Component Studio the preview is prepared again, from the project as it is now. */
  const restartPreview = () => {
    if (reverting) return;
    setRetrying(true);
    if (getState().definitionMode?.studio) setStudioRetry((n) => n + 1);
    else reloadFrame();
  };
  /** Undo the change the page broke after, then load the page again so it comes back without it. */
  const revertIssue = () => {
    const snap = getState().snapshot;
    if (retrying || reverting || !revertOffered || !snap) return;
    setReverting(true);
    void stepHistory(revertOffered.id, 'undo', 1, snap).then(
      (r) => {
        setReverting(false);
        if (!r.ok) return toast(r.error?.message ?? 'That change couldn’t be reverted.', 'error');
        setRetrying(true);
        if (getState().definitionMode?.studio) setStudioRetry((n) => n + 1);
        else reloadFrame();
      },
      (e: unknown) => {
        setReverting(false);
        toast(errorText(e), 'error');
      }
    );
  };
  /** The page stopped answering and was loaded again as often as it may be (#4510): Restart is left to the author. */
  const stalled = frameError === PREVIEW_STALLED;
  const issueText =
    (mode === 'edit' && slowPage && frameError) || stalled
      ? frameError
      : frameReady
        ? 'Something on this page didn’t work.'
        : 'This page couldn’t be previewed.';

  return { staleFrame, noEntries, opening, revertOffered, sourceOffered, issueDetail, restartPreview, revertIssue, stalled, issueText };
}

export type PageIssue = ReturnType<typeof pageIssue>;
