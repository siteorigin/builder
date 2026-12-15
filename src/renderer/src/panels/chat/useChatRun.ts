import { useEffect, useMemo, useRef, useState } from 'react';
import { readStartupBrief } from '@shared/startup-brief';
import { getState, setState, shownRun, useStore } from '../../store';
import { replayedWords } from '../../lib/chatHeadroom';
import { compactionPoint, readCompactions } from '@shared/earlier-summary';
import { waitingQuestion } from '../../lib/chatQuestions';
import { useRoutingReviewShown } from '../../components/FormRoutingHost';
import { withoutKey } from './withoutKey';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';

/** This thread’s own request and the question it waits on, with the answer being typed to it. */
export function useChatRun(chat: { state: ChatState; model: ChatModelState }) {
  const { conversation, runStatus, activeRunId, draft } = chat.state;
  const { provider, configured } = chat.model;

  /** The request filed in this thread, going or waiting its turn (#5169): the next message waits for it to end. */
  const runHere = !!runStatus;
  /**
   * A message sent now waits for nothing but this thread's own request: one in another thread goes on beside it, and
   * main starts this one, or queues it behind what holds the project or this computer's model (#5169).
   */
  const running = runHere;
  /** This thread's request is waiting its turn (#5169): it holds nothing yet, and Stop cancels it. */
  const queuedHere = runStatus === 'queued';
  const queuedAt = useStore((s) => shownRun(s)?.position);
  /** Some request is admitted anywhere, going or waiting: compacting and clearing the history wait for every one. */
  const anyRun = useStore((s) => !!s.runStatus || Object.keys(s.aiRuns ?? {}).length > 0);
  const waiting = runStatus === 'awaiting-input';
  // While the AI waits on a question, the composer answers it from its own box; the unsent message stays put.
  // The same object until the question, the run or its status changes: every message is given it, and an answer typed
  // in the composer must not render them all again.
  const asking = useMemo(() => waitingQuestion(conversation, activeRunId, runStatus), [conversation, activeRunId, runStatus]);
  const askingKey = asking ? `${asking.runId}:${asking.question.id}` : null;
  // The site brief from Welcome's startup chat (#5341), while the project keeps it for the next request: main takes it.
  const rawStartupBrief = useStore((s) => (s.snapshot?.readOnly ? undefined : s.snapshot?.localState?.startupBrief));
  const startupBrief = useMemo(() => readStartupBrief(rawStartupBrief), [rawStartupBrief]);
  // The form-routing review open over the chat (#1322): the card's hint points at it, not at the covered answer field.
  const reviewing = useRoutingReviewShown();
  // Summarising a long conversation's older messages is for the length warning alone, which a local model shows while
  // a message is written: worked out only then, and again only when they change, never at every key typed nor at every
  // piece of a reply that streams while the box is empty.
  const replayWanted = configured && provider?.id === 'local' && !asking && !!draft.trim();
  const replayed = useMemo(
    () => (replayWanted ? replayedWords(conversation?.messages ?? [], conversation?.compactions) : []),
    [replayWanted, conversation?.messages, conversation?.compactions]
  );
  // What the next request replays of the conversation, for the context ring (#4543), and where Compact conversation
  // would cut it: the author's own turns, as their requests hear them. Worked out again when the messages settle, never
  // at every piece of a reply that streams in while a request runs.
  const settledMessages = anyRun ? null : conversation?.messages;
  const compactions = conversation?.compactions;
  const meterReplay = useMemo(() => {
    if (!configured || !conversation) return { words: [] as string[], compactable: false };
    const author = conversation.messages.filter((m) => !m.guest);
    return {
      words: replayedWords(author, conversation.compactions),
      compactable: !anyRun && !!compactionPoint(author, conversation.compactions)
    };
  }, [configured, conversation?.id, settledMessages, compactions]); // eslint-disable-line react-hooks/exhaustive-deps
  const [compacting, setCompacting] = useState(false);
  /** The messages the log marks a compaction after. */
  const compactedAfter = useMemo(() => new Set(readCompactions(compactions).map((c) => c.throughId)), [compactions]);
  const answerBox = useStore((s) => s.chatAnswer);
  const setAnswerBox = (next: { key: string; text: string } | ((b: { key: string; text: string }) => { key: string; text: string })) => {
    const { chatAnswer: was, chatAnswersAside: aside } = getState();
    const box = typeof next === 'function' ? next(was) : next;
    if (box.key === was.key) return setState({ chatAnswer: box });
    // Typing to another question keeps what was typed to the one before, which may still wait in its own thread; one
    // left empty keeps nothing, so text erased there never comes back.
    const rest = withoutKey(aside, box.key);
    const kept = !was.key ? rest : was.text.trim() ? { ...rest, [was.key]: was.text } : withoutKey(rest, was.key);
    setState({ chatAnswer: box, chatAnswersAside: kept });
  };
  // Back at a question typed to before, its answer is in the box again.
  useEffect(() => {
    const { chatAnswer: box, chatAnswersAside: aside } = getState();
    if (!askingKey || box.key === askingKey || !Object.hasOwn(aside, askingKey)) return;
    setAnswerBox({ key: askingKey, text: aside[askingKey] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askingKey]);
  const answerText = askingKey && answerBox.key === askingKey ? answerBox.text : '';
  const answering = useRef<string | null>(null);
  /** When the last typed answer went in: an Enter right after it never sends the message that comes back. */
  const answeredAt = useRef(0);

  return {
    runHere,
    running,
    queuedHere,
    queuedAt,
    anyRun,
    waiting,
    asking,
    askingKey,
    startupBrief,
    reviewing,
    replayed,
    compactions,
    meterReplay,
    compacting,
    setCompacting,
    compactedAfter,
    setAnswerBox,
    answerText,
    answering,
    answeredAt
  };
}

export type ChatRun = ReturnType<typeof useChatRun>;
