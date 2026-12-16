/** Deciding whether a follow-up can be sent, where to and with which context. */
import { turnQuestions, type AppSettings, type ChatContext, type ChatMessage, type ProviderStatus } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { ConversationQueue, QueuedMessage } from './chat-queue-state';
import { checksOf, continueContext } from './result';
import { requestTarget } from './chatTarget';
export * from './chat-queue-state';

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
