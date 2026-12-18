import { ChevronDown, CircleHelp, Clock, Component, Info, Square, TriangleAlert } from 'lucide-react';
import { setState } from '../../store';
import { ScreenshotChips } from '../../components/ScreenshotChips';
import { switchNoticeText } from '../../lib/chatRecipient';
import { queuedTarget } from '../../lib/chatQueue';
import { Spinner } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { ImageChips, TextFileChips } from '../../components/ChatImages';
import { MentionedText } from './Mentions';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { ChatRecipient } from './useChatRecipient';
import { StopAndKeep } from './StopAndKeep';
import type { MessageTarget } from './messageTarget';
import type { RunStripParts } from './runStripParts';
import type { ModelMenu } from './useModelMenu';
import type { AnswersAndFiles } from './answersAndFiles';
import type { ChatQueueActions } from './useChatQueue';
import type { ConversationMoves } from './useConversationMoves';
import { RunWorkingFor } from '../../components/WorkingFor';

/**
 * What stands between the log and the message box: the run strips, warnings, a request waiting to be sent and the
 * queue.
 */
export function ChatNotices(chat: {
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  recipient: ChatRecipient;
  target: MessageTarget;
  strip: RunStripParts;
  models: ModelMenu;
  files: AnswersAndFiles;
  followUps: ChatQueueActions;
  moves: ConversationMoves;
}) {
  const {
    conversation,
    busy,
    asksRun,
    anyRunStatus,
    elsewhereCapturing,
    elsewhereKeeping,
    anyRunMode,
    runThreadId,
    anyRunId,
    sending,
    clearingHistory
  } = chat.state;
  const { provider, configured } = chat.model;
  const { runHere, running, asking, reviewing } = chat.run;
  const { notice, noticeId, headroomId } = chat.recipient;
  const { localModel, headroom } = chat.target;
  const { stripAsking, stopRun, runStrip } = chat.strip;
  const { openSettings, openSetup } = chat.models;
  const { chipRef } = chat.files;
  const { queue, steerQueued, sendQueued, resumeQueue, editQueued, removeQueued, sendNowState, resumeState, handed, sendHanded } =
    chat.followUps;
  const { toRunThread, startFresh } = chat.moves;

  return (
    <>
      {((busy && !runHere) || !!asksRun) && (
        // Another thread's request goes on in the background: its question is answered there, so Answer goes back to
        // it, and Stop stops that request by its ID and goes back to it too, where its outcome shows (#1125). It is laid
        // out as this thread's strip is: what it is doing on the first row, its actions under it at the row's end.
        <div
          className={`run-strip elsewhere${anyRunStatus === 'awaiting-input' ? ' waiting' : ''}${anyRunStatus === 'stopping' ? ' stopping' : ''}`}
          data-elsewhere-run-id={anyRunId ?? undefined}
        >
          <span className="run-icon" aria-hidden="true">
            {anyRunStatus === 'awaiting-input' ? (
              <CircleHelp />
            ) : (
              <Spinner key={anyRunStatus === 'stopping' ? 'stopping' : 'working'} decorative />
            )}
          </span>
          <span className="run-phase">
            {/* The status alone is said: the working time beside it changes by itself (#6942). */}
            <span role="status">
              {anyRunStatus === 'awaiting-input'
                ? reviewing && !asksRun
                  ? 'The AI is waiting on the review that is open'
                  : 'The AI needs your answer in another conversation'
                : anyRunStatus === 'stopping' || elsewhereKeeping
                  ? 'Stopping in another conversation'
                  : 'Working in another conversation'}
            </span>
            <RunWorkingFor runId={anyRunId} />
          </span>
          <span className="run-actions">
            {/* Not while the form-routing review is open over the chat: that question is answered there (#1322). */}
            {runThreadId && !(anyRunStatus === 'awaiting-input' && reviewing && !asksRun) && (
              // The one filled action is the answer it waits for; going there otherwise is quiet, like Stop.
              <button
                className={`btn btn-sm ${anyRunStatus === 'awaiting-input' ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => toRunThread()}
              >
                {anyRunStatus === 'awaiting-input' ? 'Answer' : 'Go to conversation'}
              </button>
            )}
            {anyRunStatus !== 'stopping' && anyRunMode !== 'ask' && !elsewhereCapturing && !elsewhereKeeping && (
              <StopAndKeep
                that
                onStop={() => {
                  const id = runThreadId;
                  if (anyRunId) stopRun(anyRunId, 'keep');
                  toRunThread(id);
                }}
              />
            )}
            {anyRunStatus !== 'stopping' && (
              <Tooltip
                state={
                  anyRunMode === 'ask'
                    ? 'Stops that question'
                    : elsewhereCapturing
                      ? 'Stops capturing the client review edition; the changes are kept'
                      : 'Stops that request and undoes its changes'
                }
              >
                <button
                  className="btn btn-sm btn-ghost run-stop"
                  onClick={() => {
                    // That request only, and its thread as it is now: the request may end before the thread opens.
                    const id = runThreadId;
                    if (anyRunId) stopRun(anyRunId);
                    toRunThread(id);
                  }}
                >
                  <Square fill="currentColor" aria-hidden="true" />{' '}
                  {anyRunMode === 'ask' ? 'Stop' : elsewhereCapturing ? 'Stop capture' : 'Stop and undo'}
                </button>
              </Tooltip>
            )}
          </span>
        </div>
      )}
      {/* Above the notes while the AI works; right over its question while one waits, so nothing comes between them. */}
      {!stripAsking && runStrip}
      {configured && provider?.warning && (
        <div className="scope-note danger" role="status">
          <TriangleAlert />
          <span>{provider.warning}</span>
        </div>
      )}
      {handed && (
        <div className="scope-note held-request" role="status">
          <Component />
          <span>
            <span>
              {handed.held ? 'Waiting to send' : 'About to send'}: {handed.text}
            </span>{' '}
            {/* With no AI set up, Send could only open Settings: the link says so rather than promising a send (#5245). One
                button either way, so the keyboard is still on it once Settings close with the AI set up. */}
            {handed.held && (
              <Tooltip state={configured && running ? 'Available when the current request finishes' : undefined}>
                <button
                  className="link"
                  disabled={configured && (running || sending || !conversation)}
                  onClick={configured ? () => sendHanded(handed) : openSetup}
                >
                  {configured ? 'Send' : 'Connect AI to send'}
                </button>
              </Tooltip>
            )}{' '}
            <button className="link" disabled={sending} onClick={() => setState({ chatRequest: null })}>
              Discard
            </button>
          </span>
        </div>
      )}
      {queue && (
        // Its changes are said once each through the chat's announcer, not by reading the whole card again.
        <details
          key={queue.conversationId}
          open
          className={`scope-note queued-message${queue.paused ? ' held' : ''}`}
          data-queued-count={queue.items.length}
        >
          <summary>
            <Clock aria-hidden="true" />
            <span className="queued-head">
              <strong>{queue.paused ? 'Paused' : 'Queued'}</strong>
              {queue.paused ? (
                <span className="queued-why">: {queue.paused}</span>
              ) : queue.items.length === 1 ? (
                ' until this request succeeds'
              ) : (
                ' to send in order'
              )}
            </span>
            {queue.items.length > 1 && <span className="badge">{queue.items.length}</span>}
            <ChevronDown className="caret" aria-hidden="true" />
          </summary>
          <div className="queued-body">
            {queue.paused && queue.items.length > 1 && (
              <span className="queued-actions">
                <Tooltip
                  state={resumeState ?? 'Send the first message now, then each remaining message after the previous request succeeds'}
                >
                  <button className="link" disabled={!!resumeState} onClick={() => resumeQueue(queue)}>
                    Resume
                  </button>
                </Tooltip>
              </span>
            )}
            <ol className="queued-list" aria-label="Queued messages">
              {queue.items.map((item) => {
                const ids = item.context.assetIds ?? [];
                const files = item.context.textFiles ?? [];
                const itemShots = item.context.screenshots ?? [];
                const nowState = sendNowState(item);
                const busyItem = queue.sending === item.id || !!item.editing;
                return (
                  <li key={item.id} className="queued-item" data-queued-id={item.id}>
                    {queue.sending === item.id && <span className="queued-state">Sending</span>}
                    <span className="queued-text">
                      <MentionedText text={item.text.trim()} />
                    </span>
                    {ids.length > 0 && <ImageChips images={ids.map(chipRef)} label="Images and documents in this queued message" />}
                    {files.length > 0 && <TextFileChips files={files} label="Text files in this queued message" />}
                    {itemShots.length > 0 && <ScreenshotChips shots={itemShots} label="Screenshots in this queued message" />}
                    <span className="queued-target">{queuedTarget(item.context)}</span>
                    <span className="queued-actions">
                      <Tooltip
                        state={nowState ?? (runHere ? 'Add this to the current request at its next step' : 'Send just this message now')}
                      >
                        <button
                          className="link"
                          disabled={!!nowState}
                          onClick={() => (runHere ? steerQueued(queue, item) : sendQueued(queue, item, false))}
                        >
                          Send now
                        </button>
                      </Tooltip>
                      <Tooltip state={asking ? 'Answer the question first' : undefined}>
                        <button className="link" disabled={busyItem || !!asking} onClick={() => void editQueued(queue, item)}>
                          Edit
                        </button>
                      </Tooltip>
                      <button className="link" disabled={busyItem} onClick={() => removeQueued(queue, item)}>
                        Remove
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        </details>
      )}
      {configured && notice && (
        <div className={`scope-note switch-note${notice.leavesComputer ? ' danger' : ''}`} role="status">
          {/* The danger notes' own glyph when messages leave this computer; otherwise it is information. */}
          {notice.leavesComputer ? <TriangleAlert /> : <Info />}
          <span>
            <span id={noticeId}>{switchNoticeText(notice)}</span>{' '}
            <Tooltip side="top" state="Starts a new conversation with your unsent message, without the earlier ones">
              <button className="link" disabled={clearingHistory || sending} onClick={startFresh}>
                Start fresh
              </button>
            </Tooltip>
          </span>
        </div>
      )}
      {/* Kept in place while a local model takes the message, so the note is announced when it appears. */}
      {localModel && (
        <div className="headroom-live" role="status">
          {headroom && (
            <div className="scope-note headroom-note">
              <TriangleAlert />
              <span>
                <span id={headroomId}>{headroom.text}</span>
                {headroom.kind !== 'history' ? (
                  <>
                    {' '}
                    <button className="link" onClick={openSettings}>
                      Open AI settings
                    </button>
                  </>
                ) : (
                  // The note about switching models, when it shows, already offers Start fresh.
                  !notice && (
                    <>
                      {' '}
                      <Tooltip side="top" state="Starts a new conversation with your unsent message, without the earlier ones">
                        <button className="link" disabled={clearingHistory || sending} onClick={startFresh}>
                          Start fresh
                        </button>
                      </Tooltip>
                    </>
                  )
                )}
              </span>
            </div>
          )}
        </div>
      )}
      {stripAsking && runStrip}
    </>
  );
}
