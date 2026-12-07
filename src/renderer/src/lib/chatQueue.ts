/**
 * A follow-up written while a request runs (#1998): queued by the composer, it goes by itself once that request has
 * ended cleanly, and otherwise waits by the composer for the author to send, edit or cancel it.
 */
import { turnQuestions, type AppSettings, type ChatContext, type ChatMessage, type ProviderId, type ProviderStatus } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { filesBytes, MAX_TEXT_FILES, MAX_TEXT_MESSAGE_BYTES } from '@shared/chat-text-files';
import { MAX_CHAT_SCREENSHOTS } from '@shared/chat-screenshots';
import {
  draftFor,
  imagesFor,
  MAX_CHAT_IMAGES,
  screenshotsFor,
  textFilesFor,
  withDraft,
  withImages,
  withScreenshots,
  withTextFiles,
  type ChatDrafts,
  type ChatImages,
  type ChatScreenshots,
  type ChatTextFiles
} from './chatDrafts';
import { checksOf, continueContext } from './result';

export interface QueuedMessage {
  id: string;
  /** The opening it was written in: a project opened since never sends it. */
  workspaceKey: string;
  conversationId: string;
  /** The request it waits for. */
  afterRunId: string;
  /** How many questions that request had asked when it was queued: only a later one holds it. */
  asked?: number;
  /** As typed; trimmed when it is sent, as the composer's own message is. */
  text: string;
  /** What it goes with, fixed when it was queued: its mode, page, element, reach, images and text files. */
  context: ChatContext;
  /**
   * Where the composer said the next message goes when it was queued, and the local server then: it goes on its own
   * only there. Null when the AI was not set up.
   */
  /**
   * `routed`: written for a chat that routes automatically (#3866), so it goes wherever routing sends it, with
   * `frontier` the paid model routing could send it to then (`routingFrontier`; null: none).
   */
  recipient: { provider: ProviderId; id: string | null; localServer?: string; routed?: true; frontier?: string | null } | null;
  /** Why it waits for the author rather than going by itself. Once held, it is sent only by the author. */
  held?: string;
  /** It is going back into the message box (Edit): nothing sends or cancels it meanwhile. */
  editing?: boolean;
  /** It is being sent: nothing else sends it meanwhile. */
  sending?: boolean;
}

/** One queued message per conversation, by conversation ID. */
export type ChatQueue = Record<string, QueuedMessage>;

export function queuedFor(queue: ChatQueue, conversationId: string | null | undefined): QueuedMessage | null {
  return (conversationId && Object.hasOwn(queue, conversationId) && queue[conversationId]) || null;
}

/** The queue with this conversation's message set, or removed (`null`). */
export function withQueued(queue: ChatQueue, conversationId: string, q: QueuedMessage | null): ChatQueue {
  if (!q) {
    if (!Object.hasOwn(queue, conversationId)) return queue;
    const next = { ...queue };
    delete next[conversationId];
    return next;
  }
  return { ...queue, [conversationId]: q };
}

/** The queue with the message `id` changed, only while it is still the one queued. */
export function updateQueued(queue: ChatQueue, conversationId: string, id: string, change: Partial<QueuedMessage> | null): ChatQueue {
  const q = queuedFor(queue, conversationId);
  if (!q || q.id !== id) return queue;
  return withQueued(queue, conversationId, change ? { ...q, ...change } : null);
}

/** The queue with every message waiting for `runId` held for the author, `reason` saying why. */
export function holdQueuedAfter(queue: ChatQueue, runId: string, reason: string): ChatQueue {
  let next = queue;
  // One being edited is held all the same: if it stays queued, it stays held.
  for (const [id, q] of Object.entries(queue))
    if (q.afterRunId === runId && !q.held && !q.sending) next = { ...next, [id]: { ...q, held: reason } };
  return next;
}

/**
 * Why a queued message cannot simply follow the request it waited for, read from that request's turn: it asked the
 * author something, or it did not end cleanly. Null while nothing says so yet, and for a turn that ended cleanly.
 */
export function heldReason(turn: Pick<ChatMessage, 'questions' | 'question' | 'result'> | undefined, asked = 0): string | null {
  if (!turn) return null;
  // A question asked after it was queued may change what the author meant to say next, whatever was answered: they
  // send it once they have read on.
  if (turnQuestions(turn).length > asked) return 'The AI asked you something first.';
  const r = turn.result;
  if (!r) return null;
  if (r.status === 'cancelled') return 'The request before it was stopped.';
  if (r.status === 'conflicted') return 'The request before it ran into a file changed outside the app.';
  if (r.status === 'failed' || r.error) return 'The request before it did not succeed.';
  if (r.status === 'partial' || r.incomplete) return 'The request before it is not finished.';
  if (r.needs) return 'The request before it needs something from you.';
  const { issues, unverified } = checksOf(r);
  if (issues.length || unverified.length) return 'A check on the request before it needs a look.';
  if (r.status !== 'completed' && r.status !== 'no-changes') return 'The request before it did not succeed.';
  return null;
}

/**
 * What to do with a queued message now: wait (its request is still going, or the app is not idle yet), hold it for
 * the author, or send it. `turn` is the turn of the request it waits for, as the conversation shows it; `idle` is that
 * nothing runs or is being sent, and the project is no longer held by a request.
 */
export function queuedStep(
  q: QueuedMessage,
  turn: Pick<ChatMessage, 'questions' | 'question' | 'result'> | undefined,
  idle: boolean
): { kind: 'wait' } | { kind: 'send' } | { kind: 'hold'; reason: string } {
  if (q.held || q.sending || q.editing) return { kind: 'wait' };
  const reason = heldReason(turn, q.asked);
  if (reason) return { kind: 'hold', reason };
  // Only the request's own result says it ended: its status arrives before it, and says nothing about its checks.
  if (!turn?.result || !idle) return { kind: 'wait' };
  return { kind: 'send' };
}

/**
 * What the queued message goes with, in a few words for its card: a question or an edit, what it is about or may
 * change, and how many images and text files are attached.
 */
export function queuedTarget(ctx: ChatContext): string {
  const ask = ctx.mode === 'ask';
  const named = ctx.post ? ctx.post.title || 'Untitled' : ctx.template ? ctx.template.name : ctx.component ? ctx.component.name : null;
  // Whole site chosen with a post, layout or component design open (#1961) still names what it is from.
  const about = named ?? (ctx.selection && ctx.selectionLabel ? `${ctx.pageTitle} → ${ctx.selectionLabel}` : ctx.pageTitle);
  const head =
    ctx.scope === 'site' && !ask
      ? named
        ? `Edit to the whole site, from ${named}`
        : 'Edit to the whole site'
      : about
        ? `${ask ? 'Question about' : 'Edit to'} ${about}`
        : ask
          ? 'Question'
          : 'Edit';
  const images = ctx.assetIds?.length ?? 0;
  const files = ctx.textFiles?.length ?? 0;
  const shots = ctx.screenshots?.length ?? 0;
  const attached = [
    images ? (images === 1 ? '1 image' : `${images} images`) : '',
    files ? (files === 1 ? '1 text file' : `${files} text files`) : '',
    shots ? (shots === 1 ? '1 screenshot' : `${shots} screenshots`) : ''
  ].filter(Boolean);
  return attached.length ? `${head}, with ${attached.join(' and ')}` : head;
}

/**
 * The paid model automatic routing could send a message to now (#3866): the frontier provider Settings choose for it,
 * once that provider has a key, and its model. Null when there is none.
 */
export function routingFrontier(
  ai: Pick<AppSettings['ai'], 'models'> & Partial<Pick<AppSettings['ai'], 'frontier'>>,
  providers: readonly Pick<ProviderStatus, 'id' | 'configured'>[]
): string | null {
  const p = ai.frontier ? providers.find((x) => x.id === ai.frontier && x.configured) : undefined;
  const model: unknown = p ? ai.models[p.id] : undefined;
  return p ? `${p.id}:${typeof model === 'string' ? model.trim() : ''}` : null;
}

/** Whether the next message would go where the queued one was meant to: the same provider, model and local server. */
export function sameDestination(q: Pick<QueuedMessage, 'recipient'>, now: QueuedMessage['recipient']): boolean {
  const a = q.recipient;
  return (
    !!a &&
    !!now &&
    !!a.routed === !!now.routed &&
    (a.frontier ?? null) === (now.frontier ?? null) &&
    a.provider === now.provider &&
    a.id === now.id &&
    a.localServer === now.localServer
  );
}

/**
 * The queued message's context checked against the project as it is now that the request before it has run: its
 * page, element, component, post or layout, and its images, may have gone. An error names what has gone.
 */
export function queuedContext(
  q: Pick<QueuedMessage, 'id' | 'text' | 'context'>,
  state: ProjectState,
  viewport: number
): { ctx: ChatContext } | { error: string } {
  return continueContext({ id: q.id, role: 'user', text: q.text, time: '', context: q.context }, state, viewport, 'edit it and send it');
}

/** The keyed lists each queued message adds to the draft that is saved, by the queue they were worked out for. */
type KeptLists = { drafts: ChatDrafts; images: ChatImages; files: ChatTextFiles; shots: ChatScreenshots };
const keptMemo = new WeakMap<ChatQueue, KeptLists & { out: KeptLists }>();

/** No screenshots, the same object each time, so a caller without them still meets the memo. */
const NO_SHOTS: ChatScreenshots = {};

/**
 * The unsent messages as they are saved with the opening: each conversation's draft with its queued message (this
 * opening's) put back in front of it, so a queued message closed or reloaded before it was sent comes back in the box
 * rather than being lost. Its images and text files come back with it while one message can carry them all; otherwise
 * the draft keeps its own and only the queued words come back. Its screenshots likewise, on their own count. It comes back as a draft, with the composer's own mode
 * and target. Unchanged lists are the same objects.
 */
export function keptWithQueue(
  drafts: ChatDrafts,
  images: ChatImages,
  files: ChatTextFiles,
  queue: ChatQueue,
  workspaceKey: string | null | undefined,
  shots: ChatScreenshots = NO_SHOTS
): KeptLists {
  const kept = Object.values(queue).filter((q) => q.workspaceKey === workspaceKey);
  if (!kept.length) return { drafts, images, files, shots };
  const memo = keptMemo.get(queue);
  if (memo && memo.drafts === drafts && memo.images === images && memo.files === files && memo.shots === shots) return memo.out;
  let d = drafts;
  let i = images;
  let f = files;
  let sh = shots;
  for (const q of kept) {
    const id = q.conversationId;
    const typed = draftFor(d, id);
    d = withDraft(d, id, typed.trim() ? `${q.text.trim()}\n\n${typed}` : q.text);
    const ids = q.context.assetIds ?? [];
    const allIds = [...ids, ...imagesFor(i, id).filter((x) => !ids.includes(x))];
    const own = q.context.textFiles ?? [];
    const allFiles = [...own, ...textFilesFor(f, id).filter((x) => !own.some((o) => o.id === x.id))];
    const ownShots = q.context.screenshots ?? [];
    const allShots = [...ownShots, ...screenshotsFor(sh, id).filter((x) => !ownShots.some((o) => o.id === x.id))];
    // Nothing the draft holds is ever dropped to make room.
    if (allIds.length <= MAX_CHAT_IMAGES && allFiles.length <= MAX_TEXT_FILES && filesBytes(allFiles) <= MAX_TEXT_MESSAGE_BYTES) {
      i = withImages(i, id, allIds);
      f = withTextFiles(f, id, allFiles);
    }
    // Screenshots come back whenever they fit themselves (#4538): their pictures are kept only while a message or a
    // draft names them, so they never wait on the images' or files' room.
    if (allShots.length <= MAX_CHAT_SCREENSHOTS) sh = withScreenshots(sh, id, allShots);
  }
  const out = { drafts: d, images: i, files: f, shots: sh };
  keptMemo.set(queue, { drafts, images, files, shots, out });
  return out;
}
