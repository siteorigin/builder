import { questionShownInChat, useStore } from '../../store';
import { useRoutingReviewShown } from '../../components/FormRoutingHost';
import { aiChatOffered } from '../../lib/remote-session';

/** What the AI is doing on this site, for the notice over the page and for what the canvas offers to write with it. */
export function useAiAtWork() {
  const runStatus = useStore((s) => s.runStatus);
  // Write with AI, only where the AI column is (AI features on, #3385).
  const writesWithAi = useStore(aiChatOffered);
  // A request the AI has started on, before its first status arrives (as Chat counts it).
  const turnOpen = useStore(
    (s) => !!s.activeRunId && !!s.conversation?.messages.some((m) => m.role === 'assistant' && m.runId === s.activeRunId && !m.result)
  );
  const reading = useStore((s) => s.runMode === 'ask');
  /** Capturing the client review edition the request asked for, its changes kept (#1984): Stop undoes nothing. */
  const capturing = useStore((s) => s.runCapturing);
  /** Stopped, what it finished being checked and kept (#6943). */
  const keeping = useStore((s) => s.runKeeping);
  const activeRunId = useStore((s) => s.activeRunId);
  // The question waits in the thread that asked it: Answer in chat goes back to that thread, whichever the chat shows
  // (#1125). A request whose project closed mid-run belongs to no thread here.
  const asked = useStore((s) => s.runStatus === 'awaiting-input' && !!s.runConversationId);
  // The chat already shows that question, so the notice would only repeat it over the page.
  const askedInView = useStore(questionShownInChat);
  // While the form-routing review is the dialog on screen, it is where the question is answered (#1322): the canvas's
  // own prompt to answer in chat steps back, and comes back if the dialog is taken away with the question still open.
  const reviewing = useRoutingReviewShown();

  return { runStatus, writesWithAi, turnOpen, reading, capturing, keeping, activeRunId, asked, askedInView, reviewing };
}

export type AiAtWork = ReturnType<typeof useAiAtWork>;
