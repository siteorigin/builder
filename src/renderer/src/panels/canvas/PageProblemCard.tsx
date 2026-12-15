import { TriangleAlert } from 'lucide-react';
import { setState } from '../../store';
import { Spinner } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { stoppedAnnouncement } from '../PreviewStatus';
import type { CanvasSite } from './useCanvasSite';
import type { PageProblem } from './usePageProblem';
import type { CanvasBars } from './useCanvasFoot';
import type { PageIssue } from './pageIssue';

/** What went wrong with the page, and the ways to mend it. */
export function PageProblemCard(canvas: { site: CanvasSite; problem: PageProblem; bars: CanvasBars; issue: PageIssue }) {
  const { runtime, editorDir } = canvas.site;
  const { retrying, reverting } = canvas.problem;
  const { issueShown, issueRef } = canvas.bars;
  const { issueText, issueDetail, sourceOffered, revertOffered, revertIssue, restartPreview, stalled } = canvas.issue;

  return (
    <>
      {/* Mounted before they have anything to say, so both are announced. The problem clears during a restart, so a
            restart that fails is announced again. */}
      <p className="sr-only" role="alert">
        {issueShown && !retrying ? `${issueText}${issueDetail ? ` ${issueDetail}.` : ''} Your work is safe.` : stoppedAnnouncement(runtime)}
      </p>
      <p className="sr-only" role="status">
        {issueShown && retrying ? 'Reloading the page…' : ''}
      </p>
      {issueShown && (
        // Above the AI's notice in the foot, and right after the Previewing bar in the tab order, ahead of the form
        // panel and the page, so recovery is close at hand.
        <div
          ref={issueRef}
          className={`canvas-notice issue${retrying ? ' retrying' : ''}`}
          dir={editorDir}
          role="group"
          aria-label="Page problem"
        >
          <span className="canvas-notice-icon">{retrying ? <Spinner decorative /> : <TriangleAlert aria-hidden="true" />}</span>
          <span className="canvas-notice-text issue-text">
            <strong>{retrying ? 'Reloading the page…' : issueText}</strong> <span className="issue-safe">Your work is safe.</span>
            {issueDetail && !retrying && (
              <span className="issue-detail" tabIndex={0}>
                {issueDetail}
              </span>
            )}
          </span>
          {/* Help first, then the way back, with the one filled button last. Try again is the primary because it keeps
                the work as it is; Revert, when there is a change to put down to, undoes it. The group wraps below the
                words as one row when the canvas is narrow. Not natively disabled, so focus stays here while the page
                reloads. */}
          <div className="canvas-notice-actions">
            <button className="btn btn-sm btn-ghost" onClick={() => setState({ modal: { kind: 'health' } })}>
              Project health
            </button>
            {sourceOffered && (
              <button className="btn btn-sm btn-ghost" onClick={() => setState({ modal: { kind: 'source', definitionId: sourceOffered } })}>
                Open source
              </button>
            )}
            {revertOffered && (
              <Tooltip label={`Undo “${revertOffered.label}”`} state="The change made before this problem started">
                <button
                  className="btn btn-sm"
                  aria-disabled={retrying || reverting || undefined}
                  aria-label={`Revert “${revertOffered.label}”`}
                  onClick={revertIssue}
                >
                  Revert
                </button>
              </Tooltip>
            )}
            <button
              className="btn btn-sm btn-primary"
              aria-disabled={retrying || reverting || undefined}
              onClick={() => {
                if (retrying) return;
                restartPreview();
              }}
            >
              {stalled ? 'Restart' : 'Try again'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
