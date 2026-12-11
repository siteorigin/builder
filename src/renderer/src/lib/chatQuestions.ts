import { turnQuestions, type ChatImageRef, type ChatMessage, type ChatQuestion, type Conversation, type RunStatus } from '@shared/api';
import { slashCommand } from './slashCommands';

/** The question the running request is waiting on, which the composer answers. */
export interface WaitingQuestion {
  runId: string;
  messageId: string;
  question: ChatQuestion & { id: string };
}

/** The question the active run is waiting on: the last of its turn, unanswered, while the run awaits input. */
export function waitingQuestion(
  conversation: Conversation | null | undefined,
  activeRunId: string | null | undefined,
  runStatus: RunStatus | null | undefined
): WaitingQuestion | null {
  if (runStatus !== 'awaiting-input' || !activeRunId || !conversation) return null;
  const turn = conversation.messages.find((m) => m.role === 'assistant' && m.runId === activeRunId);
  const q = turn && !turn.result ? turnQuestions(turn).at(-1) : undefined;
  if (!turn || !q?.id || q.answered !== undefined) return null;
  return { runId: activeRunId, messageId: turn.id, question: { ...q, id: q.id } };
}

/**
 * A turn's questions as the conversation shows them: each with its answer, or as not answered once the turn is
 * over. The question still waiting is left out; it is shown beside the composer, which answers it.
 */
export function shownQuestions(m: ChatMessage, waiting: WaitingQuestion | null): Array<ChatQuestion & { key: string; index: number }> {
  return turnQuestions(m)
    .map((q, i) => (q && typeof q.text === 'string' ? { ...q, key: q.id ?? `${m.id}:${i}`, index: i } : null))
    .filter((q): q is ChatQuestion & { key: string; index: number } => !!q)
    .filter((q) => q.answered !== undefined || !(waiting?.messageId === m.id && waiting.question.id === q.id));
}

/**
 * Why `/clear` can't start a new conversation now, or null when it can: the times the New conversation button is
 * unavailable, and any request still running, whose thread a new conversation would leave behind while it works.
 */
export function clearRefusal(opts: {
  loaded: boolean;
  configured: boolean;
  clearingHistory: boolean;
  sending: boolean;
  running: boolean;
  waiting?: boolean;
  messages: number;
}): string | null {
  if (!opts.loaded) return 'The conversation is still loading. Try /clear again in a moment.';
  if (opts.clearingHistory) return 'The conversation history is being cleared, which leaves the chat empty.';
  if (opts.waiting) return 'The AI is waiting for your answer. Answer it, or stop the request, before clearing the chat.';
  if (opts.running) return 'The chat can be cleared once the AI finishes. Stop the request first to clear it now.';
  if (opts.sending) return 'Your message is still being sent. Try /clear again once it has started.';
  if (!opts.messages) return 'This conversation is already empty: there is nothing to clear.';
  if (!opts.configured) return 'Set up an AI provider in App settings to start a new conversation.';
  return null;
}

/** How soon after a typed answer an Enter is taken as a second press of the same key, not a new message. */
export const ANSWER_ECHO_MS = 1000;

/**
 * What the composer's Enter does with its text: answer a waiting question, send a new request, keep the text for
 * after the current request, or nothing. An empty box sends nothing, and an Enter that comes right after a typed
 * answer never sends the message the composer shows again once the question is answered.
 */
export function composerAction(opts: {
  text: string;
  waiting: boolean;
  running: boolean;
  queue?: boolean;
  /** Enter rather than the send chord with ⌘ or Ctrl: while the request runs here, the message steers it (#4540). */
  steer?: boolean;
  sinceAnswerMs?: number;
}): 'answer' | 'send' | 'steer' | 'queue' | 'hold' | 'command' | 'none' {
  if (!opts.text.trim()) return 'none';
  // A built-in command is never sent, not even as an answer: Chat runs it or says why it can't (#1356, #4542).
  if (slashCommand(opts.text)) return 'command';
  if (opts.waiting) return 'answer';
  // The run carries on once answered: the message that comes back is neither sent nor queued by the same Enter.
  if ((opts.sinceAnswerMs ?? Infinity) < ANSWER_ECHO_MS) return 'none';
  // A request in this conversation takes a message into it (#4540) or a follow-up to send after it (#1998); one in
  // another keeps it here.
  if (opts.running) return opts.queue ? (opts.steer ? 'steer' : 'queue') : 'hold';
  return 'send';
}

/**
 * Whether a turn is paused for the author: it holds the question, or it is the live turn of a run that waits.
 * The run's status and its question message arrive separately, so either one is enough.
 */
export function isPaused(asking: WaitingQuestion | null, messageId: string, live: boolean, awaiting: boolean): boolean {
  return asking?.messageId === messageId || (live && awaiting);
}

/**
 * The `aria-busy` of the conversation log and of a live turn: set while the AI works, and cleared while the run
 * waits for the author, so an assistive client reads the chat as ready for an answer rather than as something to
 * wait on. It comes back once the run's status says the work has resumed, not when the answer is recorded.
 */
export function chatBusy(active: boolean, paused: boolean): true | undefined {
  return (active && !paused) || undefined;
}

/**
 * Whether a live turn with nothing to show yet says "Getting started…" with a spinner. A turn that holds the
 * open question is not starting: it waits for the author, so it shows nothing that moves and is not busy.
 */
export function isStarting(m: { text?: string; result?: unknown; activities?: unknown[] }, live: boolean, waitingHere: boolean): boolean {
  return live && !waitingHere && !m.result && !m.text && !(m.activities?.length ?? 0);
}

/**
 * Images shown together, each with the label that tells it apart: its name, and its asset ID as well when another
 * image shown with it, or in the `library`, has the same name (two imports both called "hero"), so the author can
 * match the one they mean.
 */
export function imageLabels<T extends ChatImageRef>(
  images: T[],
  library: ChatImageRef[] = []
): Array<T & { label: string; sharedName: boolean }> {
  // A hand-edited library can hold a name that is not text: it matches nothing.
  const key = (n: unknown) => (typeof n === 'string' ? n.trim().toLowerCase() : '');
  const ids = new Map<string, Set<string>>();
  for (const i of [...images, ...library]) {
    if (!ids.has(key(i.name))) ids.set(key(i.name), new Set());
    ids.get(key(i.name))!.add(i.assetId);
  }
  return images.map((i) => {
    const sharedName = (ids.get(key(i.name))?.size ?? 0) > 1;
    return { ...i, sharedName: sharedName && !!key(i.name), label: sharedName && key(i.name) ? `${i.name.trim()} (${i.assetId})` : i.name };
  });
}

/** The images a saved question offered, in order: anything malformed in an older transcript is left out. */
export function offeredImages(q: Pick<ChatQuestion, 'images'>): ChatImageRef[] {
  return Array.isArray(q.images) ? q.images.filter((i) => !!i && typeof i.assetId === 'string' && typeof i.name === 'string') : [];
}

/**
 * The footnote under a waiting question's answers: only what the answers and the answer box do not already say, so it
 * is empty for most questions. `reviewing`: the form-routing review is open over the chat (#1322), so the note points at
 * it rather than at an answer field the dialog covers.
 */
export function questionHint(q: Pick<ChatQuestion, 'choices' | 'widen' | 'images' | 'formRouting'>, reviewing = false): string {
  if (q.formRouting) {
    // What the author keeps by saying no: their forms, their head code (#2048), their site search (#2269), their visitor
    // consent (#3615), their embedded widgets (#5511), or several.
    const forms = !!q.formRouting.forms?.length;
    const keptNames = [
      forms ? 'forms' : '',
      q.formRouting.headCode ? 'head code' : '',
      q.formRouting.search ? 'site search' : '',
      q.formRouting.consent ? 'visitor consent' : '',
      q.formRouting.widgets ? 'embedded widgets' : ''
    ].filter(Boolean);
    const named = keptNames.length > 1 ? `${keptNames.slice(0, -1).join(', ')} and ${keptNames.at(-1)}` : (keptNames[0] ?? 'forms');
    const kept = `your ${named} as ${forms || q.formRouting.widgets || keptNames.length > 1 ? 'they are' : 'it is'}`;
    return reviewing
      ? `Allow the change or keep ${kept} in the review that is open.`
      : `Review the change to allow it or keep ${kept}. A typed “yes” allows it too.`;
  }
  // A typed reply can allow a wider change, which no answer on the card says, so that is said. Otherwise the answers
  // say what they are (a choice, Choose under a picture) and the answer box says it takes words or an image.
  if (q.widen) return 'A typed “yes” or “OK” allows the whole site too.';
  return '';
}
