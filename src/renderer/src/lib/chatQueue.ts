/**
 * Follow-ups written while a request runs (#1998, #4540): queued by the composer, they go one at a time, each once the
 * request before it has ended cleanly. Anything else pauses the queue by the composer until the author resumes it.
 */
import { turnQuestions, type AppSettings, type ChatContext, type ChatMessage, type ProviderId, type ProviderStatus } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { LocalStudent } from '@shared/ai-students';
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
import { requestTarget } from './chatTarget';

/** One queued follow-up. */
export interface QueuedMessage {
  id: string;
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
  recipient: {
    provider: ProviderId;
    id: string | null;
    onDevice?: LocalStudent;
    localServer?: string;
    routed?: true;
    frontier?: string | null;
  } | null;
  /** It is going back into the message box (Edit): nothing sends or removes it meanwhile. */
  editing?: boolean;
}

/** A conversation's queued follow-ups (#4540), sent in the order they were queued. */
export interface ConversationQueue {
  /** The opening they were written in: a project opened since never sends them. */
  workspaceKey: string;
  conversationId: string;
  /** Oldest first: the first goes next. */
  items: QueuedMessage[];
  /** The request the first waits for. Each one sent becomes the request the next waits for. */
  afterRunId: string;
  /** How many questions that request had asked when the queue began waiting on it: only a later one pauses it. */
  asked?: number;
  /** Why the queue waits for the author: nothing goes by itself until they resume it. */
  paused?: string;
  /** The message being sent, or sent into the running request, now: nothing else leaves the queue meanwhile. */
  sending?: string;
}

/** Each conversation's queue, by conversation ID. */
export type ChatQueue = Record<string, ConversationQueue>;

export function queueFor(queue: ChatQueue, conversationId: string | null | undefined): ConversationQueue | null {
  return (conversationId && Object.hasOwn(queue, conversationId) && queue[conversationId]) || null;
}

/** The queue with this conversation's queue set, or removed (`null`, or none left in it). */
export function withQueue(queue: ChatQueue, conversationId: string, q: ConversationQueue | null): ChatQueue {
  if (!q || !q.items.length) {
    if (!Object.hasOwn(queue, conversationId)) return queue;
    const next = { ...queue };
    delete next[conversationId];
    return next;
  }
  return { ...queue, [conversationId]: q };
}

/**
 * The queue with `item` added at the end of this conversation's. A queue already there keeps the request it waits for
 * and any pause; a new one waits for `after` (the request it was written during, and how many questions that had
 * asked), paused from the start with `paused` when it says why.
 */
export function enqueue(
  queue: ChatQueue,
  at: { workspaceKey: string; conversationId: string; afterRunId: string; asked?: number; paused?: string },
  item: QueuedMessage
): ChatQueue {
  const was = queueFor(queue, at.conversationId);
  if (was && was.workspaceKey === at.workspaceKey) return withQueue(queue, at.conversationId, { ...was, items: [...was.items, item] });
  const { paused, ...rest } = at;
  return withQueue(queue, at.conversationId, { ...rest, items: [item], ...(paused ? { paused } : {}) });
}

/** The queue with this conversation's queue changed by `change`, while it is still there. */
export function changeQueue(queue: ChatQueue, conversationId: string, change: (q: ConversationQueue) => ConversationQueue): ChatQueue {
  const q = queueFor(queue, conversationId);
  return q ? withQueue(queue, conversationId, change(q)) : queue;
}

/** The queue with the message `id` changed, or taken out (`null`), only while it is still queued. */
export function updateQueued(queue: ChatQueue, conversationId: string, id: string, change: Partial<QueuedMessage> | null): ChatQueue {
  const q = queueFor(queue, conversationId);
  if (!q || !q.items.some((i) => i.id === id)) return queue;
  const items = change ? q.items.map((i) => (i.id === id ? { ...i, ...change } : i)) : q.items.filter((i) => i.id !== id);
  return withQueue(queue, conversationId, { ...q, items, ...(q.sending === id && !change ? { sending: undefined } : {}) });
}

/** The queue with this conversation's paused for the author, `reason` saying why; one paused already keeps its reason. */
export function pauseQueue(queue: ChatQueue, conversationId: string, reason: string): ChatQueue {
  const q = queueFor(queue, conversationId);
  return q && !q.paused ? withQueue(queue, conversationId, { ...q, paused: reason }) : queue;
}

/** The queue with every conversation's that waits for `runId` paused for the author, `reason` saying why. */
export function pauseQueuesAfter(queue: ChatQueue, runId: string, reason: string): ChatQueue {
  let next = queue;
  for (const [id, q] of Object.entries(queue)) if (q.afterRunId === runId && !q.paused) next = { ...next, [id]: { ...q, paused: reason } };
  return next;
}

/**
 * The queue once its message `id` has started request `runId`: out of the queue, and the rest wait for that request
 * from its start. A pause that arrived while it was being sent stays, and so does one the author pressed Stop for:
 * `paused` says why.
 */
export function dispatched(queue: ChatQueue, conversationId: string, id: string, runId: string, paused?: string): ChatQueue {
  const q = queueFor(queue, conversationId);
  if (!q) return queue;
  const { sending: _sending, ...rest } = q;
  return withQueue(queue, conversationId, {
    ...rest,
    items: q.items.filter((i) => i.id !== id),
    afterRunId: runId,
    asked: 0,
    ...(q.paused || paused ? { paused: q.paused ?? paused } : {})
  });
}

/**
 * Why a queued message cannot simply follow the request it waited for, read from that request's turn: it asked the
 * author something, or it did not end cleanly. Null while nothing says so yet, and for a turn that ended cleanly.
 */
export function heldReason(turn: Pick<ChatMessage, 'questions' | 'result'> | undefined, asked = 0): string | null {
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
 * What to do with a conversation's queue now: wait (its request is still going, the app is not idle yet, or a message
 * is on its way), pause it for the author, or send its first message. `turn` is the turn of the request it waits for,
 * as the conversation shows it; `idle` is that nothing runs or is being sent, and the project is no longer held by a
 * request.
 */
export function queuedStep(
  q: ConversationQueue,
  turn: Pick<ChatMessage, 'questions' | 'result'> | undefined,
  idle: boolean
): { kind: 'wait' } | { kind: 'send' } | { kind: 'hold'; reason: string } {
  if (q.paused || q.sending || !q.items.length) return { kind: 'wait' };
  const reason = heldReason(turn, q.asked);
  if (reason) return { kind: 'hold', reason };
  // Only the request's own result says it ended: its status arrives before it, and says nothing about its checks.
  // Nor while a message goes back into the box: what comes after it waits for it.
  if (!turn?.result || !idle || q.items.some((i) => i.editing)) return { kind: 'wait' };
  return { kind: 'send' };
}

/** A whole-site edit: what it may change is the site, wherever it was written from. */
const siteEdit = (ctx: ChatContext) => ctx.scope === 'site' && ctx.mode !== 'ask';
/** What a message is about, by name: its post, layout or component, else its page and the element chosen on it. */
function aboutName(ctx: ChatContext): string | null {
  if (ctx.listing) return `${ctx.listing.name} index`;
  const named = ctx.post ? ctx.post.title || 'Untitled' : ctx.template ? ctx.template.name : ctx.component ? ctx.component.name : null;
  return named ?? (ctx.selection && ctx.selectionLabel ? `${ctx.pageTitle} → ${ctx.selectionLabel}` : ctx.pageTitle);
}
/**
 * What a message is about or may change, as one key (`requestTarget`, with the repeated item and the part an element
 * is): never its attachments, the width it was written at, or labels. A whole-site edit may change anything from
 * whichever page it was written on, but still says which post, layout, component or SEO view it was written from.
 */
function targetKey(ctx: ChatContext): string {
  const task = [ctx.task ?? null, ctx.rebuild?.definitionId ?? null];
  if (siteEdit(ctx))
    return JSON.stringify([
      'site',
      ctx.post ? [ctx.post.collectionId, ctx.post.entryId] : null,
      ctx.template ? [ctx.template.collectionId, !!ctx.template.archive, ctx.template.entryId ?? null] : null,
      ctx.component?.id ?? null,
      ctx.listing?.collectionId ?? null,
      // An archive by what it is, never its heading, which the request may rename.
      ctx.seo
        ? ctx.seo.view === 'archive'
          ? [ctx.seo.collectionId, ctx.seo.term?.taxonomy ?? null, ctx.seo.term?.id ?? null]
          : 'seo'
        : null,
      ...task
    ]);
  const exact = (r: ChatContext['selection']) => (r ? [r.itemPath ?? [], r.partId ?? null] : null);
  return JSON.stringify([
    requestTarget({ context: ctx }),
    exact(ctx.selection),
    (ctx.additionalSelections ?? []).map(exact),
    ctx.template?.entryId ?? null,
    ...task
  ]);
}

/**
 * Why a queued message or a draft cannot be sent into the request running now (#4540), or null when it can: only words
 * (and the items they name with `@`) reach a running request, only as the kind of request it is, and only about what it
 * is about (`running`, the context it was sent with, when known): a message written for something else goes with that.
 */
export function steerRefusal(ctx: ChatContext, runMode: 'ask' | 'edit', running?: ChatContext | null): string | null {
  if (ctx.assetIds?.length || ctx.textFiles?.length || ctx.screenshots?.length || ctx.copiedComponent || ctx.pins?.length)
    return 'It has attachments, which go with a request of their own.';
  if ((ctx.mode === 'ask' ? 'ask' : 'edit') !== runMode)
    return runMode === 'ask'
      ? 'It is an edit, and the request running is a question.'
      : 'It is a question, and the request running is an edit.';
  if (running && targetKey(ctx) !== targetKey(running)) {
    const mine = siteEdit(ctx) ? 'the whole site' : aboutName(ctx);
    const theirs = siteEdit(running) ? 'the whole site' : aboutName(running);
    return mine && theirs && mine !== theirs
      ? `It is about ${mine}, and the request running is about ${theirs}.`
      : 'It is about something other than what the request running is about.';
  }
  return null;
}

/**
 * What the queued message goes with, in a few words for its card: a question or an edit, what it is about or may
 * change, and how many images and text files are attached.
 */
export function queuedTarget(ctx: ChatContext): string {
  const ask = ctx.mode === 'ask';
  const named = ctx.post ? ctx.post.title || 'Untitled' : ctx.template ? ctx.template.name : ctx.component ? ctx.component.name : null;
  // Whole site chosen with a post, layout or component design open (#1961) still names what it is from.
  const about = aboutName(ctx);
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
    a.onDevice === now.onDevice &&
    a.localServer === now.localServer
  );
}

/**
 * The queued message's context checked against the project as it is now that the request before it has run: its
 * page, element, component, post or layout, and its images, may have gone. An error names what has gone.
 */
export function queuedContext(
  q: Pick<QueuedMessage, 'id' | 'text' | 'context'>,
  state: ProjectState
): { ctx: ChatContext } | { error: string } {
  return continueContext({ id: q.id, role: 'user', text: q.text, time: '', context: q.context }, state, 'edit it and send it');
}

/** The keyed lists each queued message adds to the draft that is saved, by the queue they were worked out for. */
type KeptLists = { drafts: ChatDrafts; images: ChatImages; files: ChatTextFiles; shots: ChatScreenshots };
const keptMemo = new WeakMap<ChatQueue, KeptLists & { out: KeptLists }>();

/** No screenshots, the same object each time, so a caller without them still meets the memo. */
const NO_SHOTS: ChatScreenshots = {};

/**
 * The unsent messages as they are saved with the opening: each conversation's draft with its queued messages (this
 * opening's) put back in front of it, oldest first, so a queued message closed or reloaded before it was sent comes back
 * in the box rather than being lost. A queued message's images and text files come back with it while one message can
 * carry them all with the draft's own and those of the messages before it; otherwise only its words come back, and the
 * draft keeps its own. Its screenshots likewise, on their own count. They come back as a draft, with the composer's own
 * mode and target. Unchanged lists are the same objects.
 */
export function keptWithQueue(
  drafts: ChatDrafts,
  images: ChatImages,
  files: ChatTextFiles,
  queue: ChatQueue,
  workspaceKey: string | null | undefined,
  shots: ChatScreenshots = NO_SHOTS
): KeptLists {
  const kept = Object.values(queue).filter((q) => q.workspaceKey === workspaceKey && q.items.length);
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
    // Nothing the draft holds is ever dropped to make room: each queued message's attachments come back, oldest first,
    // only while they fit beside the draft's own and those already back.
    let ids: string[] = [];
    let own: ReturnType<typeof textFilesFor> = [];
    let ownShots: ReturnType<typeof screenshotsFor> = [];
    const draftIds = imagesFor(i, id);
    const draftFiles = textFilesFor(f, id);
    const draftShots = screenshotsFor(sh, id);
    for (const m of q.items) {
      const nextIds = [...ids, ...(m.context.assetIds ?? []).filter((x) => !ids.includes(x))];
      const nextFiles = [...own, ...(m.context.textFiles ?? []).filter((x) => !own.some((o) => o.id === x.id))];
      const allIds = [...nextIds, ...draftIds.filter((x) => !nextIds.includes(x))];
      const allFiles = [...nextFiles, ...draftFiles.filter((x) => !nextFiles.some((o) => o.id === x.id))];
      if (allIds.length <= MAX_CHAT_IMAGES && allFiles.length <= MAX_TEXT_FILES && filesBytes(allFiles) <= MAX_TEXT_MESSAGE_BYTES) {
        ids = nextIds;
        own = nextFiles;
      }
      // Screenshots come back whenever they fit themselves (#4538): their pictures are kept only while a message or a
      // draft names them, so they never wait on the images' or files' room.
      const nextShots = [...ownShots, ...(m.context.screenshots ?? []).filter((x) => !ownShots.some((o) => o.id === x.id))];
      if ([...nextShots, ...draftShots.filter((x) => !nextShots.some((o) => o.id === x.id))].length <= MAX_CHAT_SCREENSHOTS)
        ownShots = nextShots;
    }
    // What did not come back is named under its message's words, for the author to attach again: one draft carries no
    // more than one message.
    const words = q.items.flatMap((m) => {
      const left: string[] = [];
      const images = (m.context.assetIds ?? []).filter((x) => !ids.includes(x) && !draftIds.includes(x)).length;
      if (images) left.push(images === 1 ? '1 image' : `${images} images`);
      for (const file of m.context.textFiles ?? [])
        if (!own.some((o) => o.id === file.id) && !draftFiles.some((o) => o.id === file.id)) left.push(`“${file.name}”`);
      const missed = (m.context.screenshots ?? []).filter(
        (x) => !ownShots.some((o) => o.id === x.id) && !draftShots.some((o) => o.id === x.id)
      ).length;
      if (missed) left.push(missed === 1 ? '1 screenshot' : `${missed} screenshots`);
      const said = [
        m.text.trim(),
        left.length ? `(Attach again: ${left.join(', ')}. The queued messages came back as one, which can’t carry them all.)` : ''
      ].filter(Boolean);
      return said.length ? [said.join('\n')] : [];
    });
    d = withDraft(d, id, [...words, ...(typed.trim() ? [typed] : [])].join('\n\n'));
    if (ids.length || own.length) {
      i = withImages(i, id, [...ids, ...draftIds.filter((x) => !ids.includes(x))]);
      f = withTextFiles(f, id, [...own, ...draftFiles.filter((x) => !own.some((o) => o.id === x.id))]);
    }
    if (ownShots.length) sh = withScreenshots(sh, id, [...ownShots, ...draftShots.filter((x) => !ownShots.some((o) => o.id === x.id))]);
  }
  const out = { drafts: d, images: i, files: f, shots: sh };
  keptMemo.set(queue, { drafts, images, files, shots, out });
  return out;
}
