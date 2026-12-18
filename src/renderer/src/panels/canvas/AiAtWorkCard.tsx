import { CircleHelp, Square } from 'lucide-react';
import type { StopMode } from '@shared/api';
import { getState, openRunThread, stopAiRun, setState } from '../../store';
import { Spinner } from '../../components/ui';
import { RunWorkingFor } from '../../components/WorkingFor';
import { Tooltip } from '../../components/Tooltip';
import { runPhase } from '../../lib/savestate';
import { StopAndKeep } from '../chat/StopAndKeep';
import type { AiAtWork } from './useAiAtWork';
import type { CanvasBars } from './useCanvasFoot';

/** What the AI is doing, over the page it is doing it to. */
export function AiAtWorkCard(canvas: { ai: AiAtWork; bars: CanvasBars }) {
  const { runStatus, askedInView, reviewing, reading, capturing, keeping, activeRunId, asked } = canvas.ai;
  const { runRef } = canvas.bars;
  const stop = (how?: StopMode) => {
    // That request, and its thread as it is now (it may end before the thread opens): the chat goes back to it, where
    // its outcome shows.
    const thread = getState().runConversationId;
    if (activeRunId) void stopAiRun(activeRunId, how);
    void openRunThread(thread);
  };

  return (
    <>
      {runStatus && !askedInView && !(runStatus === 'awaiting-input' && reviewing) && (
        // What the AI is doing, as a status card of the canvas notices: the spinner while it works, its phase first, and
        // what that leaves you free to do after it. No live region of its own: the chat (from outside the dock) and the
        // toolbar's save state already say each phase, wherever focus is. It never takes focus; Stop (which undoes an
        // edit's changes, so it says so) and Answer are in the tab order, and Stop leaves once the AI is stopping, since
        // there is nothing left to press.
        <div
          ref={runRef}
          className={`canvas-notice ai-run${runStatus === 'awaiting-input' ? ' attention' : runStatus === 'stopping' ? ' stopping' : ''}`}
          role="group"
          aria-label="AI at work"
        >
          <span className="canvas-notice-icon">
            {runStatus === 'awaiting-input' ? (
              <CircleHelp aria-hidden="true" />
            ) : (
              <Spinner key={runStatus === 'stopping' ? 'stopping' : 'working'} decorative />
            )}
          </span>
          <span className="canvas-notice-text">
            {runStatus === 'awaiting-input' ? (
              <strong>The AI has a question for you.</strong>
            ) : reading ? (
              runStatus === 'stopping' ? (
                <strong>Stopping the question.</strong>
              ) : (
                <>
                  <strong>The AI is reading the site to answer your question.</strong>{' '}
                  <span className="canvas-notice-more">You can keep editing.</span>
                </>
              )
            ) : runPhase(runStatus) === 'stopping' ? (
              <strong>
                {capturing ? 'Stopping the review edition capture. The changes are kept.' : 'Stopping the AI and undoing its changes.'}
              </strong>
            ) : keeping ? (
              <strong>Stopping the AI and keeping its changes so far.</strong>
            ) : (
              <>
                <strong>{runPhase(runStatus) === 'checking' ? 'The AI is checking its changes.' : 'The AI is editing this site.'}</strong>{' '}
                <span className="canvas-notice-more">You can look around.</span>
              </>
            )}
            <RunWorkingFor runId={activeRunId} />
          </span>
          {runStatus !== 'stopping' && (
            <span className="canvas-notice-actions">
              {!reading && !capturing && !keeping && <StopAndKeep onStop={() => stop('keep')} />}
              <Tooltip
                state={
                  reading
                    ? 'Stops this question'
                    : capturing
                      ? 'Stops capturing the client review edition. The changes are kept.'
                      : 'Stops this request and undoes its changes'
                }
              >
                <button className="btn btn-sm btn-ghost" onClick={() => stop()}>
                  <Square fill="currentColor" aria-hidden="true" /> {reading ? 'Stop' : capturing ? 'Stop capture' : 'Stop and undo'}
                </button>
              </Tooltip>
              {asked && (
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    // To the answer box itself, as Write with AI does, in the thread that asked: the chat takes the
                    // request once it shows.
                    const { snapshot: snap, pageId: page } = getState();
                    setState({ aiOpen: true });
                    void openRunThread().then(
                      (shown) =>
                        shown &&
                        snap &&
                        page &&
                        getState().snapshot?.workspaceKey === snap.workspaceKey &&
                        setState({ chatFocus: { workspaceKey: snap.workspaceKey, pageId: page, at: Date.now() } })
                    );
                  }}
                >
                  Answer in chat
                </button>
              )}
            </span>
          )}
        </div>
      )}
    </>
  );
}
