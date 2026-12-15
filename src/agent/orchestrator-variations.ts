/**
 * Requests tried more than once at a time: variations of one request (#5176) and design directions (#5179), each in a
 * conversation of its own, forked here and sent as any request is.
 */
import type { BranchDirectionsResult, ChatContext, ChatMessage, Conversation } from '@shared/api';
import { autoTitle } from '@shared/conversations';
import { settledReplies } from '@shared/conversation-fork';
import { MAX_DIRECTIONS, storedDirections } from '@shared/design-directions';
import { newId } from '@shared/ids';
import type { StartupBrief } from '@shared/startup-brief';
import { plainMentions } from '@shared/chat-mentions';
import { CONTENT_MODE_UNLOCK, contentModeOn } from '@pipeline/content-mode';
import type { ForkStart, RunSession, RunTranscript } from './orchestrator-shared';
import type { ConversationStore } from './orchestrator-conversations';
import { directionAsk, directionContext, draftable, variationAsk, variationsReply, variationTitle } from './variations';

import type { OrchestratorDeps } from './orchestrator-shared';

/** Teacher mode (#4919): design directions, which fork the conversation before any brief is sent. */
const TEACHER_NO_DIRECTIONS =
  'This launch records teaching chats one at a time, so it does not compare directions. Send one direction on its own.';
/** Teacher mode (#4919): variations, which fork the conversation and save its request before any is sent. */
const TEACHER_NO_VARIATIONS =
  'This launch records teaching chats one at a time, so it does not try variations. Send the request on its own.';

/** The startup brief one Try variations shares among its variations (#5341): taken once, as the first is admitted. */
export interface SharedStartupBrief {
  taken: boolean;
  brief: StartupBrief | null;
}

/** What the fan-out needs of the orchestrator it runs for: its state, read as it is at each look, and its conversations. */
export interface FanOutOwner {
  readonly deps: OrchestratorDeps;
  readonly opening: object;
  /** What a stop turns away: another number once everything was stopped. */
  readonly generation: number;
  readonly clears: number;
  readonly clearing: number;
  readonly closing: boolean;
  readonly compacting: string | null;
  readonly switchingNow: boolean;
  readonly conversation: Conversation | null;
  readonly deleted: Set<string>;
  readonly names: Map<string, string>;
  readonly variationsSending: Map<string, Conversation>;
  readonly directionsBranching: Map<string, Promise<void>>;
  switched(): Promise<void>;
  loadConversations: ConversationStore['loadConversations'];
  readConversation: ConversationStore['readConversation'];
  forkConversation: ConversationStore['forkConversation'];
  goneNow(id: string): boolean;
  goingBeside(id: string): boolean;
  runIn(id: string): boolean;
  designFor(conv: Conversation, session: RunSession): Promise<string | null>;
  queueSave(to: RunTranscript): Promise<void>;
  send(
    text: string,
    context: ChatContext,
    conversationId: undefined,
    recipient: unknown,
    delegation: undefined,
    variation: { conv: Conversation; startupBrief?: SharedStartupBrief }
  ): Promise<{ ok: boolean; runId?: string; message?: string }>;
}

/**
 * Try variations (#5176): `count` variations (two or three) of request `text`, sent with `context` from the open
 * conversation `conversationId`, each tried in a conversation of its own, on a draft of the design that conversation
 * has now, while the site stays as it is. The request and a reply saying where the variations are join the
 * conversation it was asked in, whose design they start from (variationSeed, held until each is forked from it);
 * each variation is a fork of that reply, sent its own way to take the request (variationAsk) and admitted as any
 * request is, so hosted ones go at once, up to the variations' share at a time, and this computer's model takes them
 * one by one (run-scheduler). Resolves with the conversation the request was asked in as it is now, and each
 * variation's conversation and request; a variation that could not be sent is said in `message`.
 */
export async function tryVariations(
  owner: FanOutOwner,
  text: unknown,
  context: ChatContext,
  count: unknown,
  conversationId?: string,
  recipient?: unknown
): Promise<{
  ok: boolean;
  message?: string;
  conversation?: Conversation;
  variations?: Array<{ conversationId: string; runId?: string }>;
}> {
  const opening = owner.opening;
  const generation = owner.generation;
  const clears = owner.clears;
  if (owner.switchingNow) await owner.switched();
  const unreadable = { ok: false, message: 'Your message could not be read. Try sending it again.' };
  // A teacher launch (#4919) records one conversation a request: nothing is saved or forked for variations.
  if (owner.deps.teacher?.()) return { ok: false, message: TEACHER_NO_VARIATIONS };
  if (count !== 2 && count !== 3) return unreadable;
  if (typeof text !== 'string' || !context || typeof context !== 'object' || Array.isArray(context)) return unreadable;
  if (!text.trim()) return { ok: false, message: 'Say what to try first, then choose Try variations.' };
  const session = owner.deps.session();
  if (!session) return { ok: false, message: 'Open a project first.' };
  if (session.readOnly) return { ok: false, message: session.readOnly.reason };
  if (owner.closing) return { ok: false, message: 'The project is closing.' };
  if (!owner.deps.variation || !session.variationSeed || !session.branchNow)
    return { ok: false, message: 'Variations can’t be tried in this project.' };
  if (!draftable(context))
    return {
      ok: false,
      message: 'Variations are tried on a page, an element of it or the whole site. Choose one of those, then try again.'
    };
  // Each variation's run reads its pictures from its own conversation: a message's screenshots and pins stay with it.
  if (context.screenshots?.length || context.pins?.length)
    return { ok: false, message: 'Variations can’t be tried with screenshots or comment pins attached. Remove them, then try again.' };
  if (!owner.conversation) await owner.loadConversations();
  const parent = owner.conversation;
  const notOpen = {
    ok: false as const,
    message: 'That conversation is no longer open, so your message was not sent. It is still in the message box.'
  };
  const working = { ok: false as const, message: 'The AI is already working on a request in this conversation.' };
  const moved = (): { ok: false; message: string } | null =>
    owner.closing
      ? { ok: false, message: 'The project is closing.' }
      : owner.clearing
        ? { ok: false, message: 'The conversation history is being cleared. Send your message again in a moment.' }
        : owner.compacting
          ? { ok: false, message: 'The conversation is being compacted. Send your message again in a moment.' }
          : owner.generation !== generation
            ? { ok: false, message: 'The AI was stopped, so your message was not sent. It is still in the message box.' }
            : owner.deps.session() !== session || owner.opening !== opening || owner.conversation !== parent
              ? notOpen
              : parent && owner.runIn(parent.id)
                ? working
                : null;
  if (!parent || (conversationId !== undefined && parent.id !== conversationId)) return notOpen;
  const before = moved();
  if (before) return before;
  // Its design: on the site, or its own while another's request holds the site. A conversation with neither (one
  // nothing was sent in yet) takes the site as it is first, as a request sent in it would.
  if (session.branchNow() !== parent.id && !session.branchHead?.(parent.id)) {
    if (owner.goingBeside(parent.id))
      return {
        ok: false,
        message:
          'The AI is still working in another conversation, which holds the site, and this one has no design of its own yet. Try variations again once it finishes.'
      };
    const unloaded = await owner.designFor(parent, session);
    if (unloaded) return { ok: false, message: unloaded };
    const after = moved();
    if (after) return after;
  }
  // What is selected on the canvas is part of the design the site shows: another conversation's, when this one's is
  // its own branch. Its variations would change whatever has that ID in their design.
  if (context.selection && session.branchNow() !== parent.id)
    return {
      ok: false,
      message: 'What is selected belongs to the design on the site, not this conversation’s. Try variations of the page or the whole site.'
    };
  const runId = newId('run');
  let seed: ForkStart;
  try {
    seed = await session.variationSeed(parent.id, runId);
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  const late = moved();
  if (late) {
    await session.forkAbandon?.(seed, parent.id, null).catch(() => undefined);
    return late;
  }
  const titled = parent.named || parent.messages.some((m) => m.role === 'user' && typeof m.text === 'string' && m.text.trim());
  const time = new Date().toISOString();
  const asked: ChatMessage = { id: newId('m'), role: 'user', text: text.trim(), time, context: structuredClone(context) };
  const reply: ChatMessage = {
    id: newId('m'),
    role: 'assistant',
    text: '',
    time,
    runId,
    result: { status: 'completed', summary: variationsReply(count), changes: [], validation: [], canUndo: false }
  };
  parent.messages.push(asked, reply);
  if (!titled) parent.title = autoTitle(plainMentions(text));
  const transcript: RunTranscript = {
    opening,
    session,
    dir: session.local('sessions', 'chat'),
    conv: parent,
    deleted: owner.deleted,
    names: owner.names
  };
  /** Whether the fan-out still goes on: never into a history cleared, a project closed or a Stop asked for since. */
  const going = () =>
    owner.clears === clears &&
    !owner.clearing &&
    !owner.closing &&
    owner.generation === generation &&
    owner.opening === opening &&
    owner.deps.session() === session;
  // Saved with the reply each variation is forked from before any is: a fork made once another conversation is
  // opened reads it from its file.
  await owner.queueSave(transcript);
  const children: Conversation[] = [];
  let failed: string | null = null;
  try {
    for (let k = 1; k <= count; k++) {
      if (!going()) throw new Error('the project changed.');
      const made = await owner.forkConversation(
        parent.id,
        { throughMessageId: reply.id, title: variationTitle(k, plainMentions(text)) },
        () => owner.opening === opening,
        seed
      );
      // Its design is its branch's, kept in the project's History: the conversation's file names none. Being tried
      // from now, it opens to be read until its request is admitted, or turned away (draftingIn).
      const { designState: _designState, ...conv } = made;
      owner.variationsSending.set(conv.id, conv);
      children.push(conv);
    }
  } catch (e) {
    failed = e instanceof Error ? e.message : String(e);
  } finally {
    if (children.length) session.unpinDesign?.(seed);
    else await session.forkAbandon?.(seed, parent.id, null).catch(() => undefined);
  }
  const variations: Array<{ conversationId: string; runId?: string }> = [];
  const unsent: string[] = [];
  // The startup brief (#5341) goes with every variation of this request, or none: taken as the first is admitted.
  const startupBrief: SharedStartupBrief = { taken: false, brief: null };
  try {
    for (const [i, conv] of children.entries()) {
      // A Stop asked for during the fan-out stops the variations not sent yet too.
      const r = !going()
        ? { ok: false, message: 'The AI was stopped, so it was not sent.', runId: undefined }
        : await owner
            .send(variationAsk(i + 1, children.length), structuredClone(context), undefined, recipient, undefined, {
              conv,
              startupBrief
            })
            .catch((e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : String(e), runId: undefined }));
      owner.variationsSending.delete(conv.id);
      variations.push({ conversationId: conv.id, ...(r.runId ? { runId: r.runId } : {}) });
      if (!r.ok) unsent.push(`“${conv.title}” wasn’t started: ${r.message ?? 'it could not be sent.'}`);
    }
  } finally {
    for (const conv of children) owner.variationsSending.delete(conv.id);
  }
  // The reply says what was tried: each variation whose request started.
  const variationIds = variations.filter((v) => v.runId).map((v) => v.conversationId);
  if (!variationIds.length)
    reply.result = {
      status: 'failed',
      summary: children.length
        ? `No variation could be started. ${unsent.join(' ')}`
        : `The variations could not be made: ${failed ?? 'the project changed.'}`,
      changes: [],
      validation: [],
      canUndo: false
    };
  // Only the original request links to this group, not the copy the variations were seeded with.
  else reply.result = { ...reply.result!, summary: variationsReply(variationIds.length), variationIds };
  // A history cleared meanwhile took the conversation with it: saved now, it would come back.
  if (owner.clears === clears && !owner.clearing) await owner.queueSave(transcript);
  const message = [failed && children.length ? `Only ${children.length} of ${count} variations could be made: ${failed}` : null, ...unsent]
    .filter(Boolean)
    .join(' ');
  return {
    ok: variationIds.length > 0,
    ...(message || !variationIds.length ? { message: message || reply.result!.summary } : {}),
    conversation: structuredClone(parent),
    variations
  };
}

/**
 * Branch design directions (#5179): for each card `directionIds` of settled reply `messageId` in the open conversation
 * `conversationId`, the conversation branched for it. One made before and still there (its lineage names the reply and
 * the card) is given back as it is, never made again; each other is made now as a fork of that reply, named after its
 * direction, and sent the direction's brief as a variation is (#5176): on a draft of its own design, while the site
 * stays as it is. Every branch of one reply starts from one design: the one a direction branched from it before started
 * from, else the reply's as Fork from here takes it (directionSeed). One made but never sent its brief (stopped, or
 * turned away, as it was made) is sent it now rather than opened as it is. Calls for the same reply go one after
 * another, so a second click, or Compare all directions after Try this direction, finds the branches the first made.
 * `current` says whether the editor that asked still has this project open: once it doesn't, nothing more is made.
 * Resolves with every branch there is for the cards asked for; what could not be made or started is said in `message`.
 */
export async function branchDirections(
  owner: FanOutOwner,
  conversationId: unknown,
  messageId: unknown,
  directionIds: unknown,
  recipient?: unknown,
  current: () => boolean = () => true
): Promise<BranchDirectionsResult> {
  const opening = owner.opening;
  const generation = owner.generation;
  const clears = owner.clears;
  if (owner.switchingNow) await owner.switched();
  const unreadable = { ok: false, message: 'Those design directions could not be read. Try again.' };
  // A teacher launch (#4919) records one conversation a request: nothing is forked for directions.
  if (owner.deps.teacher?.()) return { ok: false, message: TEACHER_NO_DIRECTIONS };
  if (typeof conversationId !== 'string' || typeof messageId !== 'string' || !Array.isArray(directionIds)) return unreadable;
  const ids = [...new Set(directionIds)];
  if (!ids.length || ids.length > MAX_DIRECTIONS || !ids.every((id): id is string => typeof id === 'string')) return unreadable;
  const session = owner.deps.session();
  if (!session) return { ok: false, message: 'Open a project first.' };
  if (owner.closing) return { ok: false, message: 'The project is closing.' };
  if (!owner.conversation) await owner.loadConversations();
  const parent = owner.conversation;
  const notOpen = { ok: false as const, message: 'That conversation is no longer open, so no direction was tried.' };
  if (!parent || parent.id !== conversationId || owner.deps.session() !== session || owner.opening !== opening) return notOpen;
  const reply = parent.messages.find((m) => m?.id === messageId);
  const cards = reply?.role === 'assistant' && typeof reply.result?.status === 'string' ? storedDirections(reply.result.directions) : [];
  const wanted = ids.map((id) => cards.find((d) => d.id === id));
  if (!reply || !wanted.every((d) => !!d)) return { ok: false, message: 'That reply no longer has those design directions.' };
  // One call for this reply at a time: a second waits, then finds what the first made.
  const key = `${parent.id}\n${reply.id}`;
  const before = owner.directionsBranching.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = before.then(() => new Promise<void>((done) => (release = done)));
  owner.directionsBranching.set(key, mine);
  await before;
  try {
    return await branchDirectionsNow(owner, session, parent, reply, wanted as NonNullable<(typeof wanted)[number]>[], recipient, {
      opening,
      generation,
      clears,
      current
    });
  } finally {
    release();
    if (owner.directionsBranching.get(key) === mine) owner.directionsBranching.delete(key);
  }
}

/** branchDirections, once no other call for the same reply is going: see there. */
async function branchDirectionsNow(
  owner: FanOutOwner,
  session: RunSession,
  parent: Conversation,
  reply: ChatMessage,
  wanted: ReturnType<typeof storedDirections>,
  recipient: unknown,
  asked: { opening: object; generation: number; clears: number; current: () => boolean }
): Promise<BranchDirectionsResult> {
  const { opening, generation, clears, current } = asked;
  const changed = () =>
    owner.closing
      ? 'The project is closing.'
      : owner.clears !== clears || owner.clearing
        ? 'The conversation history was cleared, so no direction was tried.'
        : owner.deps.session() !== session || owner.opening !== opening || !current()
          ? 'The project changed, so no direction was tried.'
          : owner.goneNow(parent.id)
            ? 'That conversation was deleted, so no direction was tried.'
            : null;
  const first = changed();
  if (first) return { ok: false, message: first };
  // The branches made before, still there: each opened again rather than made twice.
  const listed = await owner.loadConversations().catch(() => null);
  if (!listed) return { ok: false, message: 'This project’s conversations could not be read, so no direction was tried.' };
  // A history cleared, or the project closed, while the list was read: none of it is this opening's to give back.
  const read = changed();
  if (read) return { ok: false, message: read };
  /** This reply's direction branches, the first made first. */
  const made = listed.list
    .filter((c) => c.lineage?.parentId === parent.id && c.lineage.throughMessageId === reply.id && !!c.lineage.directionId)
    .filter((c) => !owner.goneNow(c.id))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  const branches: NonNullable<BranchDirectionsResult['branches']> = [];
  const missing: typeof wanted = [];
  /** Branches made before whose brief was never sent: the reply they were forked through is still their last message. */
  const unsent: Array<{ conv: Conversation; directionId: string; brief: string }> = [];
  for (const d of wanted) {
    const mine = made.find((c) => c.lineage?.directionId === d.id);
    if (!mine) {
      missing.push(d);
      continue;
    }
    const held = await unsentBranch(owner, mine.id, reply.id);
    // Deleted while it was read: its card is branched again.
    if (owner.goneNow(mine.id)) missing.push(d);
    else if (held) unsent.push({ conv: held, directionId: d.id, brief: directionAsk(d) });
    else branches.push({ directionId: d.id, conversationId: mine.id, existing: true });
  }
  // A history cleared, or the project closed, while they were read: none of them is this opening's to give back.
  const reread = changed();
  if (reread) return { ok: false, message: reread };
  /** In the order the cards were asked for. */
  const sorted = (list: typeof branches) =>
    list.sort((a, b) => wanted.findIndex((d) => d.id === a.directionId) - wanted.findIndex((d) => d.id === b.directionId));
  if (!missing.length && !unsent.length) return { ok: true, branches: sorted(branches) };
  const refuse = (message: string): BranchDirectionsResult => {
    const there = [...branches, ...unsent.map((u) => ({ directionId: u.directionId, conversationId: u.conv.id, existing: true as const }))];
    return there.length ? { ok: true, message, branches: sorted(there) } : { ok: false, message };
  };
  const late = changed();
  if (late) return refuse(late);
  if (session.readOnly) return refuse(session.readOnly.reason);
  // A direction is a whole-site redesign, even when the card came from a read-only question.
  // Existing branches can still be read when the author has since locked the design.
  if (contentModeOn(session.state)) return refuse(CONTENT_MODE_UNLOCK);
  if (!owner.deps.variation || !session.directionSeed || !session.branchNow)
    return refuse('Design directions can’t be tried in this project.');
  if (owner.generation !== generation) return refuse('The AI was stopped, so no direction was tried.');
  if (owner.runIn(parent.id) || owner.variationsSending.has(parent.id))
    return refuse('The AI is working on a request in this conversation. Try the direction once it finishes.');
  const asking = (() => {
    const at = parent.messages.indexOf(reply);
    for (let i = at - 1; i >= 0; i--) if (parent.messages[i]?.role === 'user') return parent.messages[i];
    return undefined;
  })();
  const context = directionContext(asking?.context, session.state);
  const latest = settledReplies(parent.messages).at(-1)?.id === reply.id;
  // One design for every branch this makes: the one this reply's first direction branch started from, while kept.
  let seed: ForkStart | null = null;
  if (missing.length)
    try {
      seed = await session.directionSeed(parent.id, {
        ...(reply.runId ? { runId: reply.runId } : {}),
        latest,
        ...(made[0] ? { sibling: made[0].id } : {})
      });
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
  /** Whether the fan-out still goes on: never into a history cleared, a project closed or a Stop asked for since. */
  const going = () => !changed() && owner.generation === generation;
  // Each made now is tried from now, so it opens to be read until its request is admitted, or turned away (as Try
  // variations' are). One made before is checked again as its brief goes (below).
  const children: Array<{ conv: Conversation; directionId: string; brief: string; again?: true }> = unsent.map((u) => ({
    ...u,
    again: true as const
  }));
  /** The conversations this call marked as having a request on the way: let go of however it ends. */
  const claimed = new Set<string>();
  let failed: string | null = null;
  let forked = 0;
  if (seed)
    try {
      for (const d of missing) {
        if (!going()) throw new Error(changed() ?? 'The AI was stopped.');
        const fork = await owner.forkConversation(
          parent.id,
          { throughMessageId: reply.id, title: d.title },
          () => owner.opening === opening && current(),
          seed,
          d.id
        );
        // Its design is its branch's, kept in the project's History: the conversation's file names none.
        const { designState: _designState, ...conv } = fork;
        owner.variationsSending.set(conv.id, conv);
        claimed.add(conv.id);
        children.push({ conv, directionId: d.id, brief: directionAsk(d) });
        forked++;
      }
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e);
    } finally {
      if (forked) session.unpinDesign?.(seed);
      else await session.forkAbandon?.(seed, parent.id, null).catch(() => undefined);
    }
  const notStarted: string[] = [];
  try {
    for (const child of children) {
      const { directionId, brief } = child;
      // One made before goes only if it is still as it was left: never into a thread the author has opened or sent to
      // meanwhile. Checked and claimed at once, so no other request can start in it between.
      if (child.again) {
        const now = await unsentBranch(owner, child.conv.id, reply.id);
        if (!now || owner.runIn(now.id) || owner.variationsSending.has(now.id) || owner.conversation?.id === now.id) {
          branches.push({ directionId, conversationId: child.conv.id, existing: true });
          continue;
        }
        child.conv = now;
        owner.variationsSending.set(now.id, now);
        claimed.add(now.id);
      }
      const { conv } = child;
      // A Stop asked for during the fan-out stops the directions not sent yet too.
      const r = !going()
        ? { ok: false, message: 'The AI was stopped, so it was not sent.', runId: undefined }
        : await owner.send(brief, structuredClone(context), undefined, recipient, undefined, { conv }).catch((e: unknown) => ({
            ok: false,
            message: e instanceof Error ? e.message : String(e),
            runId: undefined
          }));
      owner.variationsSending.delete(conv.id);
      branches.push({ directionId, conversationId: conv.id, ...(r.runId ? { runId: r.runId } : {}) });
      if (!r.ok)
        notStarted.push(
          `“${conv.title}” has a branch of its own, but its variation wasn’t started: ${r.message ?? 'it could not be sent.'}`
        );
    }
  } finally {
    for (const id of claimed) owner.variationsSending.delete(id);
  }
  const message = [
    failed ? `${forked ? `Only ${forked} of ${missing.length} directions` : 'No direction'} could be tried: ${failed}` : null,
    ...notStarted
  ]
    .filter(Boolean)
    .join(' ');
  return { ok: branches.length > 0, ...(message ? { message } : {}), branches: sorted(branches) };
}

/**
 * Conversation `id`, a design direction's branch, as it is now, when it was made but never sent its direction (#5179):
 * nothing is going in it, it isn't open, and the reply `throughId` it was forked through is still its last message.
 * Null otherwise, or when it can't be read.
 */
async function unsentBranch(owner: FanOutOwner, id: string, throughId: string): Promise<Conversation | null> {
  const idle = () => !owner.runIn(id) && !owner.variationsSending.has(id) && owner.conversation?.id !== id;
  if (!idle()) return null;
  const held = await owner.readConversation(id).catch(() => null);
  if (!held || held.conversation.id !== id || held.conversation.messages.at(-1)?.id !== throughId || !idle()) return null;
  const { designState: _designState, ...conv } = held.conversation;
  return conv;
}
