import { useEffect, useRef } from 'react';
import { getState } from '../../store';
import { spokenText } from '../../lib/spoken-text';
import { PHASE, outcome, checkCounts, summaryOf } from './turn';
import { widenNote, scopeOf } from './scope';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { ChatRecipient } from './useChatRecipient';

/** Says the run’s progress and outcome to a screen reader, and a question waiting in another thread. */
export function useChatAnnouncements(chat: { state: ChatState; model: ChatModelState; run: ChatRun; recipient: ChatRecipient }) {
  const {
    conversation,
    runStatus,
    keeping,
    activeRunId,
    asksElsewhereAll,
    runMode,
    setElsewhereNote,
    notedElsewhere,
    announced,
    sayOnce,
    trackedRun
  } = chat.state;
  const { msgs } = chat.model;
  const { asking, askingKey } = chat.run;
  const { working, capturing, workingUser } = chat.recipient;

  const heardAsking = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const now = new Set(asksElsewhereAll ? asksElsewhereAll.split(' ') : []);
    const fresh = [...now].some((id) => !heardAsking.current.has(id));
    heardAsking.current = now;
    // None left waiting: nothing stays said that no longer holds.
    if (!now.size) {
      setElsewhereNote('');
      return;
    }
    if (!fresh) return;
    // Worded apart from the last one, so the next question in turn is heard as a new one.
    const n = ++notedElsewhere.current;
    setElsewhereNote(n % 2 ? 'The AI needs your answer in another conversation.' : 'Another conversation needs your answer.');
  }, [asksElsewhereAll]);

  // One polite status message per phase change, kept outside the (sometimes hidden) dock panel so it is
  // announced wherever focus is. Streamed text is never read out piece by piece. The outcome is announced
  // once per run, from that run's own result, whichever of the status and the message arrives first.
  useEffect(() => {
    if (runStatus && activeRunId) {
      trackedRun.current = activeRunId;
      if (runStatus === 'awaiting-input') {
        // Announced once per question, when it arrives; the composer is already where it is answered.
        if (asking && askingKey)
          sayOnce(
            `${askingKey}:asked`,
            `The AI needs your answer to continue: ${asking.question.text}${asking.question.widen ? ` ${widenNote(conversation, asking.question, asking.messageId)}` : ''}`
          );
      } else if (runStatus === 'queued')
        // Said once as it is queued (#5169): where it stands shows in the strip, which a screen reader reads on demand.
        sayOnce(`${activeRunId}:queued`, 'Your request is queued. It starts when the AI is free for it.');
      else if (runStatus === 'stopping')
        sayOnce(
          `${activeRunId}:stopping`,
          runMode === 'ask'
            ? 'Stopping the question.'
            : capturing
              ? 'Stopping the review edition capture. The changes are kept.'
              : 'Stopping the AI. Its changes are being undone.'
        );
      else if (keeping) sayOnce(`${activeRunId}:keeping`, 'Stopping the AI. Its changes so far are being checked, then kept.');
      else {
        // The step the strip names, if one is under way: said once each, in the strip's words.
        const step = [...(working?.activities ?? [])].reverse().find((a) => a.status === 'running');
        const stepKey = step ? `${activeRunId}:step:${step.id}` : '';
        if (
          (runStatus === 'preparing' || runStatus === 'running') &&
          workingUser?.context &&
          !announced.current.has(`${activeRunId}:start`)
        ) {
          // Said once the request has arrived, so it names what the AI may change, in the words the strip uses, with the
          // step already under way. A question reads the site and cannot change it, so it is never said to be working on
          // anything.
          if (stepKey) announced.current.add(stepKey);
          sayOnce(
            `${activeRunId}:start`,
            `${runMode === 'ask' ? 'AI started reading the site.' : `AI started working on ${scopeOf(workingUser.context, getState().snapshot?.state)}.`}${step ? ` ${step.label}.` : ''}`
          );
        } else if (runStatus === 'validating' || runStatus === 'repairing') {
          // Checking and repairing are phases the author may be waiting on, so each is said when it first starts, with
          // its step unless the step only repeats the phase's words.
          const phaseKey = `${activeRunId}:${runStatus}`;
          const echoes = !!step && step.label.replace(/\.$/, '') === PHASE[runStatus];
          // A step said before (the one that was under way when the phase began) is not said again.
          const said = step && !echoes && !announced.current.has(stepKey) ? ` ${step.label}.` : '';
          if (!announced.current.has(phaseKey)) {
            if (stepKey) announced.current.add(stepKey);
            sayOnce(phaseKey, `${PHASE[runStatus]}.${said}`);
          } else if (stepKey && echoes) announced.current.add(stepKey);
          else if (stepKey) sayOnce(stepKey, `${step!.label}.`);
        } else if (stepKey && announced.current.has(`${activeRunId}:start`)) sayOnce(stepKey, `${step!.label}.`);
        // An edit that has started and reports no step yet is thinking, which the strip now says, so it is said once.
        else if (!stepKey && runStatus === 'running' && runMode !== 'ask' && announced.current.has(`${activeRunId}:start`))
          sayOnce(`${activeRunId}:thinking`, `${PHASE.running}.`);
      }
      // Each announcement stays until the next one replaces it: clearing it on the next update could cut it off.
    }
    const run = trackedRun.current;
    const done =
      run && !announced.current.has(`${run}:done`) ? msgs.find((m) => m.role === 'assistant' && m.runId === run && m.result) : undefined;
    // The outcome, with the same check counts the card shows beside it.
    if (done?.result)
      sayOnce(
        `${run}:done`,
        `${[outcome(done.result).label, ...checkCounts(done.result)].join(', ')}. ${spokenText(summaryOf(done.result))}`
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runStatus, activeRunId, conversation, capturing, keeping]);
}
