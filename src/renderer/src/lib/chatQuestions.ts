import { turnQuestions, type ChatImageRef, type ChatMessage, type ChatQuestion, type Conversation, type RunStatus } from '@shared/api';

/** The question the running request is waiting on, which the composer answers. */
export interface WaitingQuestion {
  runId: string;
  messageId: string;
  question: ChatQuestion & { id: string };
}

/** The question the active run is waiting on: the last of its turn, unanswered, while the run awaits input. */
export function waitingQuestion(conversation: Conversation | null | undefined, activeRunId: string | null | undefined, runStatus: RunStatus | null | undefined): WaitingQuestion | null {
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
export function shownQuestions(m: ChatMessage, waiting: WaitingQuestion | null): Array<ChatQuestion & { key: string }> {
  return turnQuestions(m)
    .map((q, i) => (q && typeof q.text === 'string' ? { ...q, key: q.id ?? `${m.id}:${i}` } : null))
    .filter((q): q is ChatQuestion & { key: string } => !!q)
    .filter((q) => q.answered !== undefined || !(waiting?.messageId === m.id && waiting.question.id === q.id));
}

/**
 * `/clear` typed on its own, which starts a new conversation as the New conversation button does instead of going to
 * the AI (#1356). Only that one command: any other text that starts with `/` is an ordinary message.
 */
export function isClearCommand(text: string): boolean {
  return text.trim() === '/clear';
}

/**
 * Why `/clear` can't start a new conversation now, or null when it can: the times the New conversation button is
 * unavailable, and any request still running, whose thread a new conversation would leave behind while it works.
 */
export function clearRefusal(opts: { loaded: boolean; configured: boolean; clearingHistory: boolean; sending: boolean; running: boolean; waiting?: boolean; messages: number }): string | null {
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
export function composerAction(opts: { text: string; waiting: boolean; running: boolean; queue?: boolean; sinceAnswerMs?: number }): 'answer' | 'send' | 'queue' | 'hold' | 'clear' | 'none' {
  if (!opts.text.trim()) return 'none';
  // `/clear` is never sent, not even as an answer: Chat clears the conversation or says why it can't (#1356).
  if (isClearCommand(opts.text)) return 'clear';
  if (opts.waiting) return 'answer';
  // The run carries on once answered: the message that comes back is neither sent nor queued by the same Enter.
  if ((opts.sinceAnswerMs ?? Infinity) < ANSWER_ECHO_MS) return 'none';
  // A request in this conversation takes a follow-up to send after it (#1998); one in another keeps it here.
  if (opts.running) return opts.queue ? 'queue' : 'hold';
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
export function imageLabels<T extends ChatImageRef>(images: T[], library: ChatImageRef[] = []): Array<T & { label: string; sharedName: boolean }> {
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
 * What the hint under a waiting question says the author can do. `reviewing`: the form-routing review is open over the
 * chat (#1322), so the hint points at it rather than at an answer field the dialog covers.
 */
export function questionHint(q: Pick<ChatQuestion, 'choices' | 'widen' | 'images' | 'formRouting'>, reviewing = false): string {
  if (q.formRouting) {
    // What the author keeps by saying no: their forms, their head code (#2048), their site search (#2269), or several.
    const forms = !!q.formRouting.forms?.length;
    const keptNames = [forms ? 'forms' : '', q.formRouting.headCode ? 'head code' : '', q.formRouting.search ? 'site search' : ''].filter(Boolean);
    const named = keptNames.length > 1 ? `${keptNames.slice(0, -1).join(', ')} and ${keptNames.at(-1)}` : (keptNames[0] ?? 'forms');
    const kept = `your ${named} as ${forms || keptNames.length > 1 ? 'they are' : 'it is'}`;
    return reviewing ? `Allow the change or keep ${kept} in the review that is open.` : `Review the change to allow it or keep ${kept}. A typed “yes” allows it too.`;
  }
  if (q.widen) return 'Choose an option, or type a reply below. A typed “yes” or “OK” allows it too.';
  const images = offeredImages(q).length;
  // Looking is said in its own verb, so it never sounds like answering: a picture opens larger, Choose answers.
  // Another picture can answer it too (#1968): one from Assets, or one dropped, pasted or added from the computer.
  if (images) return `Open a picture to see it larger. The Choose button under a picture answers with it. You can also ${q.choices.length ? 'pick an option, ' : ''}type your own answer below, or answer with another image from the image button.`;
  return q.choices.length ? 'Choose an option, or type your own answer below.' : 'Type your answer below.';
}
