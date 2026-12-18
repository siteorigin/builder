import { CircleHelp, Clock, Component, Cpu, Globe, PanelBottom, PanelTop, Square } from 'lucide-react';
import { turnQuestions, grantsWider } from '@shared/api';
import type { StopMode } from '@shared/api';
import { stopAiRun } from '../../store';
import { sameRecipient } from '../../lib/chatRecipient';
import { fullModelId, turnModelText } from '@shared/turn-model';
import { questionHint } from '../../lib/chatQuestions';
import { Spinner } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { queuedLabel } from '../../lib/conversations';
import { PHASE, currentStep, StripParts } from './turn';
import { RunWorkingFor } from '../../components/WorkingFor';
import { scopeOf, openFrom, readOnlyAbout } from './scope';
import { StopAndKeep } from './StopAndKeep';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { ChatRecipient } from './useChatRecipient';
import type { MessageTarget } from './messageTarget';

/** The strip that says what this thread’s request is doing, what it may change and which model it went to. */
export function runStripParts(chat: {
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  recipient: ChatRecipient;
  target: MessageTarget;
}) {
  const { runStatus, activeRunId, keeping, draft, images, textFiles, shots, runMode, frozenScope, focusComposer } = chat.state;
  const { routed } = chat.model;
  const { runHere, queuedHere, queuedAt, waiting, asking, reviewing } = chat.run;
  const { working, capturing, workingUser, inFlight, next, answerElsewhere } = chat.recipient;
  const { st } = chat.target;

  const stepNow = currentStep(working?.activities);
  // The run strip is the one place that says what a run is doing now: an edit's current step, or its phase. A question
  // says its current step, or "Reading the site" as the dock tab and the canvas say it; that it changes nothing is said
  // under it, with what it is about.
  const askRun = runMode === 'ask';
  const phase =
    runStatus === 'queued'
      ? queuedLabel(queuedAt)
      : runStatus === 'stopping'
        ? askRun
          ? 'Stopping'
          : capturing
            ? 'Stopping the capture'
            : 'Stopping and undoing changes'
        : keeping
          ? 'Stopping and keeping changes'
          : runStatus === 'awaiting-input'
            ? PHASE['awaiting-input']
            : askRun
              ? (stepNow ?? 'Reading the site')
              : (stepNow ?? PHASE[runStatus ?? ''] ?? 'Thinking');
  // What the run may change, as it stands: once the author allows a wider change, that is the whole site.
  const widened = !!working && turnQuestions(working).some((q) => grantsWider(q, q?.answered));
  // The run's scope is named as it stood when it was sent, so a rename or a removal meanwhile cannot rewrite it.
  if (activeRunId && workingUser?.context && frozenScope.current.run !== activeRunId)
    frozenScope.current = {
      run: activeRunId,
      text: scopeOf(workingUser.context, st),
      from: openFrom(workingUser.context, st) ?? workingUser.context.pageTitle ?? ''
    };
  const sentScope = activeRunId && frozenScope.current.run === activeRunId ? frozenScope.current.text : '';
  // Widened from an entry or a layout, the strip names it, never the page behind it.
  const sentFrom =
    activeRunId && frozenScope.current.run === activeRunId
      ? frozenScope.current.from
      : workingUser?.context
        ? (openFrom(workingUser.context, st) ?? workingUser.context.pageTitle)
        : '';
  const sentText = workingUser?.context
    ? widened && sentFrom
      ? `Whole site, from ${sentFrom}`
      : sentScope || scopeOf(workingUser.context, st)
    : '';
  // A question changes nothing, which its line says first, as its message's caption does.
  const stripDetail = sentText && askRun && workingUser?.context ? readOnlyAbout(workingUser.context, sentText) : sentText;
  // How far an edit reaches, in the composer chip's house hues and with its icon, never in colour alone: amber and the
  // globe for the whole site, plum and the component mark for a component edited everywhere, green and the Layers
  // panel's mark for the shared header or footer. Read from the request as it was sent (and the widening allowed
  // since), never from its words: a page may be called anything.
  const sentCtx = workingUser?.context;
  const sentWhole =
    !!sentCtx &&
    (widened ||
      (sentCtx.mode !== 'ask' && sentCtx.scope === 'site' && !sentCtx.selection) ||
      (sentCtx.mode !== 'ask' &&
        !sentCtx.selectionLabel &&
        typeof sentCtx.component?.name !== 'string' &&
        !(sentCtx.post && typeof sentCtx.post === 'object') &&
        !(sentCtx.template && typeof sentCtx.template === 'object') &&
        !!sentCtx.pageTitle &&
        sentCtx.scope !== 'page'));
  // As scopeOf names it: only an element it can name is said to be in the shared header or footer.
  const sentShell =
    sentCtx?.selection?.owner?.kind === 'shell' && (sentCtx.selectionLabel || sentCtx.selection.instancePath?.length)
      ? sentCtx.selection.owner.id
      : null;
  const stripReach =
    askRun || !sentText ? null : sentWhole ? 'site' : typeof sentCtx?.component?.name === 'string' ? 'def' : sentShell ? 'shared' : null;
  // The running turn's model is said in the strip where it differs from the composer's next one, and while a question
  // waits, when the composer's answer box has no model to show; otherwise the composer names both, and the model menu
  // says what the running request went to.
  // A routed chat's composer names no model (#3866), so the strip says which one routing chose.
  const runModelShown = !!inFlight && (!next || routed || !sameRecipient(inFlight, next) || !!asking);
  // The footnote under a waiting question's answers, when there is something the answers and the composer do not say.
  const askingHint = asking
    ? [
        questionHint(asking.question, reviewing),
        answerElsewhere && inFlight ? `Your answer goes to ${turnModelText(inFlight)}, which asked.` : '',
        draft.trim() || images.length || textFiles.length || shots.length ? 'Your unsent message is kept for afterwards.' : ''
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  // A question waiting in the card below: the strip steps back to status lines over it (another thread's strip never does).
  const stripAsking = waiting && !!asking;
  const stripTarget = stripDetail ? (
    <span className={`run-target${stripReach ? ` ${stripReach}` : ''}`}>
      <StripParts
        text={stripDetail}
        lead={
          stripReach === 'site' ? (
            <Globe aria-hidden="true" />
          ) : stripReach === 'def' ? (
            <Component aria-hidden="true" />
          ) : stripReach === 'shared' ? (
            sentShell === 'footer' ? (
              <PanelBottom aria-hidden="true" />
            ) : (
              <PanelTop aria-hidden="true" />
            )
          ) : null
        }
      />
    </span>
  ) : null;
  // The model it went to, when shown, in the quiet line a turn's model takes under the turn, beside Stop: "GPT-6.2 Sol
  // (OpenAI)".
  const stripModel = inFlight ? (
    runModelShown ? (
      <Tooltip label={fullModelId(inFlight)}>
        <span className="run-model">
          <span className="sr-only">Sent to </span>
          <StripParts text={turnModelText(inFlight)} lead={<Cpu aria-hidden="true" />} />
        </span>
      </Tooltip>
    ) : (
      <span className="sr-only">Sent to {turnModelText(inFlight)}</span>
    )
  ) : null;
  const stopRun = (runId: string, how?: StopMode) => void stopAiRun(runId, how);
  // An edit at work can be stopped two ways (#6943), whose names need a row of their own; the strip keeps that row to
  // the end of the request, so it never changes height as one of them leaves.
  const twoStops = !askRun && !queuedHere;

  const runStrip = runHere ? (
    // Two rows: what the AI is doing now has the whole first row, and what it may change sits under it with Stop at
    // its end, beside the composer. Once stopping, Stop's room is kept, empty, so nothing rewraps and the box holds
    // its height. While its question waits in the card below, the strip steps back to plain status lines over the
    // card: the pause and Stop on one row, what it may change and the model it went to on the next, so the card's
    // question is the first thing read and only the card is a box.
    <div
      className={`run-strip${waiting ? ' waiting' : ''}${stripAsking ? ' asking' : ''}${runStatus === 'stopping' ? ' stopping' : ''}${runModelShown ? ' with-model' : ''}${twoStops ? ' two-stops' : ''}`}
      data-run-id={activeRunId ?? undefined}
    >
      {/* The one live indicator: it turns while the AI works and stops when it waits on you. Stopping starts it
          afresh, so its few last turns are counted from the press. */}
      <span className="run-icon" aria-hidden="true">
        {waiting ? <CircleHelp /> : queuedHere ? <Clock /> : <Spinner key={runStatus === 'stopping' ? 'stopping' : 'working'} decorative />}
      </span>
      <span className="run-phase">
        {stripAsking ? 'Paused' : phase}
        <RunWorkingFor runId={activeRunId} />
      </span>
      {stripAsking ? (
        <span className="run-meta">
          {stripTarget}
          {stripModel}
        </span>
      ) : (
        <>
          {stripTarget}
          {stripModel}
        </>
      )}
      {/* Stopping an edit puts the site back as it was before the request, so the button says so. Once it is
          stopping there is nothing left to press. Quiet, as on the canvas: the run's words lead, and a question
          waiting below holds the one filled answer. */}
      {runStatus === 'stopping' ? (
        <span className="run-actions held" aria-hidden="true">
          <span className="btn btn-sm btn-ghost run-stop">
            <Square fill="currentColor" /> {runMode === 'ask' ? 'Stop' : capturing ? 'Stop capture' : 'Stop and undo'}
          </span>
        </span>
      ) : (
        <span className="run-actions">
          {twoStops && !capturing && !keeping && (
            <StopAndKeep
              onStop={() => {
                if (activeRunId) stopRun(activeRunId, 'keep');
                focusComposer();
              }}
            />
          )}
          <Tooltip
            state={
              queuedHere
                ? 'Cancels this request before it starts'
                : runMode === 'ask'
                  ? 'Stops this question'
                  : capturing
                    ? 'Stops capturing the client review edition; the changes are kept'
                    : 'Stops this request and undoes its changes'
            }
          >
            <button
              className="btn btn-sm btn-ghost run-stop"
              onClick={() => {
                // This request only: one that ended meanwhile is not followed by another being stopped.
                if (activeRunId) stopRun(activeRunId);
                focusComposer();
              }}
            >
              <Square fill="currentColor" aria-hidden="true" />{' '}
              {queuedHere ? 'Cancel' : runMode === 'ask' ? 'Stop' : capturing ? 'Stop capture' : 'Stop and undo'}
            </button>
          </Tooltip>
        </span>
      )}
    </div>
  ) : null;

  return { runModelShown, askingHint, stripAsking, stopRun, runStrip };
}

export type RunStripParts = ReturnType<typeof runStripParts>;
