import { useEffect, useRef, useState } from 'react';
import { getState, setState, useStore } from '../../store';
import { appliedSteps, errorComponent, revertStep } from '../../lib/preview-error';
import type { FrameSession } from './useFrameSession';

/** What is wrong with the page shown, and what it can be put down to. */
export function usePageProblem(canvas: { frame: FrameSession }) {
  const { showsStudio, frameAt, studioAt } = canvas.frame;

  // The page's own error is shared through the store, so the status bar and Project health tell the same story.
  const frameError = useStore((s) => s.previewIssue);
  const setFrameError = (m: string | null) => setState({ previewIssue: m });
  // After Try again, the problem stays reported as "Restarting preview" until the new page says it is ready.
  const [retrying, setRetrying] = useState(false);
  /** The problem shown is the canvas's own "took too long" report, which a late arrival of the page clears. */
  const timedOut = useRef(false);
  /**
   * What the page's own error can be put down to (#738), for the message it came with: the component it was thrown in
   * (Open source), and the change that could have caused it (Revert), worked out from History as it was when the error
   * happened and offered only while that change is still History's newest.
   */
  const [issueCause, setIssueCause] = useState<{
    message: string;
    definitionId: string | null;
    revert: { id: string; label: string; key: string } | null;
  } | null>(null);
  /** The change the page had been told of, or the editor had made, when its error happened: showing it does not mend it. */
  const errorAt = useRef<number | null>(null);
  /**
   * History's applied steps when the page was last seen working: in the project and on the page it was seen on (a
   * page's own problem is never put down to a change made while another page was shown). See notePageWorking.
   */
  const healthy = useRef<{ workspaceKey: string; target: string | null; steps: string[] } | null>(null);
  const healthyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Undoing the change Revert names: Try again and Revert wait for it, whatever else the page reports meanwhile. */
  const [reverting, setReverting] = useState(false);
  /** What the frame shows, for the page-working baseline: the component in Component Studio, with its sample and
   *  variant, or the page's path. */
  const previewTarget = () => {
    if (!showsStudio()) return frameAt.current;
    const s = getState();
    return `studio:${JSON.stringify([studioAt.current!.definitionId, s.definitionMode?.studio, s.variantStyle])}`;
  };
  /**
   * The page loaded, arrived or showed a change, with nothing wrong: once it has gone a moment without an error it
   * counts as working with the project as it is now, for Revert to name what changed after. The moment matters,
   * because a change's error can arrive after the page says the change is shown, and a page's own error after it says
   * it loaded. `revision` is the change the page says it shows: one the editor has already moved past vouches for
   * nothing.
   */
  const notePageWorking = (revision?: number) => {
    if (healthyTimer.current) clearTimeout(healthyTimer.current);
    healthyTimer.current = null;
    const snap = getState().snapshot;
    if (!snap || (revision !== undefined && revision !== snap.revision)) return;
    const { workspaceKey, revision: at } = snap;
    const steps = appliedSteps(snap.history);
    const target = previewTarget();
    healthyTimer.current = setTimeout(() => {
      healthyTimer.current = null;
      const now = getState();
      if (now.previewIssue || now.snapshot?.workspaceKey !== workspaceKey || now.snapshot.revision !== at || previewTarget() !== target)
        return;
      healthy.current = { workspaceKey, target, steps };
    }, 1500);
  };
  /**
   * The page reported a problem: it has not been seen working with the project as it is now, and what the problem can
   * be put down to is kept with it. `revision` is the change the page had been told of; the editor's own may be newer
   * (a change's update can reach the page before word of the change does), and either may be the cause. A component
   * preview names its own (`studio`): one prepared before the latest change cannot be put down to it.
   */
  const noteIssue = (
    message: string,
    texts: Array<string | undefined>,
    revision: number | null,
    studio?: { definitionId: string; revision: number | undefined }
  ) => {
    if (healthyTimer.current) clearTimeout(healthyTimer.current);
    healthyTimer.current = null;
    const snap = getState().snapshot;
    errorAt.current = Math.max(revision ?? 0, snap?.revision ?? 0);
    const base = healthy.current;
    const current = !studio || studio.revision === snap?.revision;
    const seen = current && base && snap && base.workspaceKey === snap.workspaceKey && base.target === previewTarget() ? base.steps : null;
    setIssueCause(
      snap
        ? {
            message,
            definitionId: studio?.definitionId ?? errorComponent(texts, snap.state.components, snap.dir),
            revert: revertStep(snap.history, seen)
          }
        : null
    );
  };
  useEffect(
    () => () => {
      if (healthyTimer.current) clearTimeout(healthyTimer.current);
    },
    []
  );
  const [slowPage, setSlowPage] = useState(false);
  const markTimedOut = (on: boolean) => {
    timedOut.current = on;
    setSlowPage(on);
  };

  return {
    frameError,
    setFrameError,
    retrying,
    setRetrying,
    timedOut,
    issueCause,
    errorAt,
    reverting,
    setReverting,
    notePageWorking,
    noteIssue,
    slowPage,
    markTimedOut
  };
}

export type PageProblem = ReturnType<typeof usePageProblem>;
