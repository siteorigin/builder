import { useEffect, useMemo, useRef, useState } from 'react';
import { localStudentName } from '@shared/ai-students';
import { codeModeOff, turnQuestions, type ChatContext, type SteerResult } from '@shared/api';
import {
  api,
  getState,
  setState,
  trackedRun as runTracked,
  toast,
  useStore,
  QUEUE_STOPPED,
  stoppedRun,
  siteHeldHere,
  switchingHere
} from '../../store';
import { afterSendMessage, afterSendScreenshots, afterSendTextFiles } from '../../lib/chatDrafts';
import { CAPTURING, isCapturingScreenshot } from '../../lib/canvas-capture';
import { pinsSent, pinsStillAsSent } from '../../lib/comment-pins';
import { chatNotice } from '../../lib/chatRecipient';
import { newId } from '@shared/ids';
import {
  changeQueue,
  dispatched,
  enqueue,
  pauseQueue,
  queuedContext,
  queueFor,
  queuedStep,
  sameDestination,
  steerRefusal,
  updateQueued,
  type ChatQueue,
  type ConversationQueue,
  type QueuedMessage
} from '../../lib/chatQueue';
import { codeDesign } from '../../lib/chatTarget';
import { afterSendCopy } from '../../lib/chatCopiedComponent';
import { MAX_MENTIONS, messageMentions } from '@shared/chat-mentions';
import { CODE_DRAFT_TOO_LONG, codeDraftTooLong } from '../../lib/chatCode';
import { ATTACHING_COPY, isAttachingCopy, putBackRequest } from './putBack';
import type { OpenProject, ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { ChatRecipient } from './useChatRecipient';
import type { MessageTarget } from './messageTarget';
import type { BoxRequests } from './useBoxRequests';
import type { ChatDelivery } from './useChatSend';

/**
 * Follow-ups written while a request runs (queued, or sent into it), and a request handed over from elsewhere in the
 * editor.
 */
export function useChatQueue(chat: {
  snap: OpenProject;
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  recipient: ChatRecipient;
  target: MessageTarget;
  requests: BoxRequests;
  delivery: ChatDelivery;
}) {
  const { snap } = chat;
  const {
    conversation,
    runStatus,
    keeping,
    activeRunId,
    draft,
    runMode,
    askMode,
    settings,
    taRef,
    dropping,
    sending,
    switching,
    setAnnounce,
    focusComposer
  } = chat.state;
  const { routed, recovery, paidFrontier, configured, msgs } = chat.model;
  const { runHere, running, queuedHere, waiting, compactions } = chat.run;
  const { working, workingUser, next, notice } = chat.recipient;
  const { st, scope, draftContext } = chat.target;
  const { draftAim, changedTarget } = chat.requests;
  const { send } = chat.delivery;

  // Follow-ups written while this conversation's request runs (#1998, #4540): queued by the composer, they go one at a
  // time, each once the request before it has ended cleanly. Anything else pauses them here, for the author to resume.
  const queue = useStore((s) => {
    const q = queueFor(s.chatQueue, s.conversation?.id);
    return q && q.workspaceKey === s.snapshot?.workspaceKey ? q : null;
  });
  /** Where the next message goes now, as a queued one records it: one queued for elsewhere waits for the author. */
  const destination = useMemo<QueuedMessage['recipient']>(
    () =>
      configured && next
        ? {
            provider: next.provider,
            id: next.id,
            ...(next.onDevice ? { onDevice: next.onDevice } : next.provider === 'local' ? { localServer: next.localServer ?? '' } : {}),
            ...(routed ? { routed: true as const, frontier: paidFrontier } : {})
          }
        : null,
    [configured, next?.provider, next?.id, next?.onDevice, settings?.ai.local.baseURL, routed, paidFrontier]
  );
  const STOPPED = QUEUE_STOPPED;
  const setQueue = (next: ChatQueue) => {
    if (next !== getState().chatQueue) setState({ chatQueue: next });
  };
  /** Pause a conversation's queue for the author, saying why: `replace` gives a queue already paused this reason instead. */
  const pause = (conversationId: string, reason: string, replace = false) => {
    const was = queueFor(getState().chatQueue, conversationId);
    if (!was || (was.paused && (!replace || was.paused === reason))) return;
    setQueue(changeQueue(getState().chatQueue, conversationId, (q) => ({ ...q, paused: reason })));
    setAnnounce(`Your queued messages are paused. ${reason}`);
  };
  /**
   * What the composer holds, with its mode, target, reach, images and text files as they are now, checked as a send
   * checks it, so it can go as it is. Null, having said why, while it can't go yet.
   */
  const composerMessage = (verb: 'queue' | 'send'): { text: string; ctx: ChatContext } | null => {
    if (changedTarget) return (changedTarget.prompt(), null);
    const fail = (message: string) => (toast(message, 'info'), null);
    if (dropping)
      return fail(`The dropped files are still being added. ${verb === 'queue' ? 'Queue' : 'Send'} your message once they show under it.`);
    if (isAttachingCopy()) return fail(ATTACHING_COPY);
    if (isCapturingScreenshot()) return fail(CAPTURING);
    const about = askMode ? undefined : scope.component;
    const code = about ? codeDesign(st, about.id) : null;
    if (code && !getState().settings?.developerMode) return fail(codeModeOff(code.name));
    // The items it names with `@` go with it as a sent message's do (#1999), within the same limit.
    const named = messageMentions(draft);
    if (named.length > MAX_MENTIONS)
      return fail(`A message can name up to ${MAX_MENTIONS} items with @. Remove some and ${verb} it again.`);
    if (codeDraftTooLong(draft)) return fail(CODE_DRAFT_TOO_LONG);
    const ctx = draftContext(named);
    return { text: draft, ctx };
  };
  /** The message, its images and its files leave the box together, as a sent one does; anything added since stays. */
  const clearSent = (conversationId: string, text: string, ctx: ChatContext) => {
    const s = getState();
    const after = afterSendMessage(s.chatDrafts, s.chatImages, conversationId, text, ctx.assetIds ?? []);
    setState({
      chatDrafts: after.drafts,
      chatImages: after.images,
      chatTextFiles: afterSendTextFiles(
        s.chatTextFiles,
        conversationId,
        (ctx.textFiles ?? []).map((f) => f.id)
      ),
      chatScreenshots: afterSendScreenshots(
        s.chatScreenshots,
        conversationId,
        (ctx.screenshots ?? []).map((x) => x.id)
      ),
      chatCopiedComponent: afterSendCopy(s.chatCopiedComponent, conversationId, ctx.copiedComponent)
    });
    if (taRef.current && s.conversation?.id === conversationId) taRef.current.style.height = '';
  };
  /**
   * Add a message to the end of a conversation's queue. A queue already there keeps the request it waits for; a new one
   * waits for `afterRunId`, and only a question it asks after its first `asked` pauses it. Queued behind a request
   * being stopped, or in a conversation the author has left, it is theirs to send. What it says about how it waits.
   */
  const addToQueue = (conversationId: string, text: string, ctx: ChatContext, afterRunId: string, asked: number): string => {
    const s = getState();
    const stopping = stoppedRun(afterRunId) || runTracked(s, afterRunId)?.status === 'stopping' || !!runTracked(s, afterRunId)?.keeping;
    const left = s.conversation?.id !== conversationId;
    const item: QueuedMessage = {
      id: newId('queued'),
      text,
      context: ctx,
      recipient: destination,
      ...(draftAim ? { target: draftAim } : {})
    };
    const paused = stopping ? STOPPED : left ? 'You switched conversations.' : undefined;
    setQueue(
      enqueue(s.chatQueue, { workspaceKey: snap.workspaceKey, conversationId, afterRunId, asked, ...(paused ? { paused } : {}) }, item)
    );
    const now = queueFor(getState().chatQueue, conversationId);
    return now?.paused
      ? stopping
        ? 'Queued. It waits for you, as the request before it is stopping.'
        : 'Queued. It waits for you, as the queue is paused.'
      : now && now.items.length > 1
        ? 'Queued. It is sent after the messages before it, each once the request before it finishes without a problem.'
        : 'Queued. It is sent if the current request finishes without a problem.';
  };
  /** Queue what the composer holds, to go after this conversation's request and anything queued before it. */
  const queueDraft = () => {
    // A message on its way into the request is still in the box: nothing goes ahead of it, nor twice.
    if (!conversation || !runHere || !activeRunId || sending || steering || !draft.trim()) return;
    const m = composerMessage('queue');
    if (!m) return;
    // Questions the request asked before this was written were already seen: only a later one pauses it.
    const said = addToQueue(conversation.id, m.text, m.ctx, activeRunId, working ? turnQuestions(working).length : 0);
    clearSent(conversation.id, m.text, m.ctx);
    setAnnounce(said);
  };
  /** A message from the composer is on its way into the running request (#4540). */
  const [steering, setSteering] = useState(false);
  /**
   * Send what the composer holds into this conversation's running request (#4540), which hears it at its next step with
   * its work so far kept. One that can't go into it (it has attachments, or is a question for an edit or the other way
   * round), or that the request no longer takes as it ends, is queued to go after it instead, and says so: never lost.
   */
  const steerDraft = async () => {
    if (!conversation || !runHere || !activeRunId || sending || steering || !draft.trim()) return;
    const m = composerMessage('send');
    if (!m) return;
    const runId = activeRunId;
    const conversationId = conversation.id;
    const opening = snap.workspaceKey;
    const asked = working ? turnQuestions(working).length : 0;
    const why = steerRefusal(m.ctx, runMode ?? 'edit', workingUser?.context);
    if (why) {
      addToQueue(conversationId, m.text, m.ctx, runId, asked);
      clearSent(conversationId, m.text, m.ctx);
      return void toast(`Queued to go after this request. ${why}`, 'info');
    }
    // The box keeps it until the request has taken it or said why not: a project closed meanwhile keeps it with its
    // draft, and nothing is queued ahead of it.
    setSteering(true);
    const r = await api.ai.steer(runId, m.text.trim()).catch((e: unknown): SteerResult => ({
      ok: false,
      message: e instanceof Error && e.message ? e.message : 'Your message could not be sent.'
    }));
    setSteering(false);
    if (getState().snapshot?.workspaceKey !== opening) return;
    if (r.ok) {
      clearSent(conversationId, m.text, m.ctx);
      return void setAnnounce('Sent. The AI reads it at its next step.');
    }
    addToQueue(conversationId, m.text, m.ctx, runId, asked);
    clearSent(conversationId, m.text, m.ctx);
    toast(`${r.message} It was queued to go after the request.`, 'info');
  };
  /** Send a queued message into the request running here (#4540); refused, it stays queued, and says why. */
  const steerQueued = (q: ConversationQueue, item: QueuedMessage) => {
    const runId = activeRunId;
    const now = queueFor(getState().chatQueue, q.conversationId);
    const it = now?.items.find((i) => i.id === item.id);
    if (!runId || !now || !it || now.sending || it.editing) return;
    // Claimed before anything is awaited, so nothing that renders meanwhile sends it too.
    setQueue(changeQueue(getState().chatQueue, q.conversationId, (x) => ({ ...x, sending: it.id })));
    void api.ai
      .steer(runId, it.text.trim())
      .catch((e: unknown): SteerResult => ({ ok: false, message: e instanceof Error && e.message ? e.message : 'It could not be sent.' }))
      .then((r) => {
        const released = changeQueue(getState().chatQueue, q.conversationId, (x) =>
          x.sending === it.id ? { ...x, sending: undefined } : x
        );
        if (!r.ok) {
          setQueue(released);
          return void toast(r.message, 'info');
        }
        setQueue(updateQueued(released, q.conversationId, it.id, null));
        setAnnounce('Sent. The AI reads it at its next step.');
      });
  };
  /**
   * Send a queued message as it was queued, its target checked against the project as the request before it left it.
   * Refused, it stays queued and the queue pauses. `auto`: sent by itself, leaving focus where the author has it.
   * `resume`: the author resumed the queue with it, so the pause it answers goes once it is on its way.
   */
  const sendQueued = (q: ConversationQueue, item: QueuedMessage, auto: boolean, resume = false) => {
    const now = queueFor(getState().chatQueue, q.conversationId);
    const it = now?.items.find((i) => i.id === item.id);
    if (!now || !it || now.sending || it.editing) return;
    const conversationId = q.conversationId;
    const state = getState().snapshot?.state;
    const checked = state ? queuedContext(it, state) : { error: 'The project is not open.' };
    if ('error' in checked) {
      if (!auto) toast(checked.error, 'info');
      return pause(conversationId, checked.error, true);
    }
    // Claimed before anything is awaited, so nothing that renders meanwhile sends it again.
    setQueue(
      changeQueue(getState().chatQueue, conversationId, (x) => ({ ...x, sending: it.id, ...(resume ? { paused: undefined } : {}) }))
    );
    const failed = () => {
      setQueue(changeQueue(getState().chatQueue, conversationId, (x) => (x.sending === it.id ? { ...x, sending: undefined } : x)));
      pause(conversationId, 'A queued message could not be sent. Send it again, or edit it.', true);
    };
    void send(it.text, checked.ctx, {
      keepFocus: auto,
      // Once main has started its request, the rest wait for that one; Stop pressed for it already pauses them.
      started: (run) =>
        setQueue(dispatched(getState().chatQueue, conversationId, it.id, run.runId, stoppedRun(run.runId) ? STOPPED : undefined))
    }).then((sent) => {
      if (!sent) return failed();
      // Sent without a request to wait for: it leaves the queue all the same.
      setQueue(updateQueued(getState().chatQueue, conversationId, it.id, null));
      setAnnounce('Your queued message was sent.');
    }, failed);
  };
  /** Resume a paused queue: its first message goes now, and the rest follow it as before. */
  const resumeQueue = (q: ConversationQueue) => {
    if (q.items[0]) sendQueued(q, q.items[0], false, true);
  };
  /**
   * Put a queued message back in the box with its own target, mode and attachments; it leaves the queue once it is
   * there. Nothing in the queue goes while it is on its way, and the rest wait for the author after it, paused, so none
   * goes ahead of it; kept in the queue, it is as it was.
   */
  const editQueued = async (q: ConversationQueue, item: QueuedMessage) => {
    // Nothing sends or removes it, or anything after it, while it goes back.
    setQueue(updateQueued(getState().chatQueue, q.conversationId, item.id, { editing: true }));
    const back = await putBackRequest(
      q.conversationId,
      { text: item.text, context: item.context },
      'Your queued message goes back into the message box, so you can change it and send it again.'
    ).catch(() => false);
    setQueue(updateQueued(getState().chatQueue, q.conversationId, item.id, back ? null : { editing: false }));
    if (back) pause(q.conversationId, 'You took a queued message back to edit it.');
  };
  const removeQueued = (q: ConversationQueue, item: QueuedMessage) => {
    setQueue(updateQueued(getState().chatQueue, q.conversationId, item.id, null));
    setAnnounce('Queued message removed.');
    focusComposer();
  };
  // A queue is sent only into the conversation it was written in while the author is there: leaving it pauses the
  // queue, so coming back never sends anything unseen; one on its way when they leave still goes.
  const queueThread = useRef(conversation?.id);
  useEffect(() => {
    const left = queueThread.current;
    queueThread.current = conversation?.id;
    if (!left || left === conversation?.id) return;
    setQueue(pauseQueue(getState().chatQueue, left, 'You switched conversations.'));
  }, [conversation?.id]);
  // The turn of the request the queue waits for, as this conversation shows it: its questions and its result decide.
  const queuedTurn = queue ? msgs.find((m) => m.role === 'assistant' && m.runId === queue.afterRunId) : undefined;
  /** Another conversation is being opened (#5403), from its edits landing until it shows: a queued message waits until
   *  it does, or the move fails. */
  const opensAnother = useStore((s) => siteHeldHere(s) || switchingHere(s));
  /**
   * Nothing runs in this thread, is being sent or saved, or is still being added, and no other conversation is being
   * opened: a queued message can go now. A request elsewhere, the one holding the project too, never holds it back: main
   * queues it in turn (#5169).
   */
  const queueIdle = !running && !sending && !switching && !dropping && !opensAnother;
  useEffect(() => {
    if (!queue) return;
    const step = queuedStep(queue, queuedTurn, queueIdle);
    if (step.kind === 'hold') return pause(queue.conversationId, step.reason);
    if (step.kind !== 'send') return;
    const head = queue.items[0];
    // It goes on its own only where it was meant to go when it was queued, and to a model known to have this
    // conversation's messages, as a handed request does.
    if (!destination)
      return pause(
        queue.conversationId,
        // Kept while the model downloads and starts, so it says what holds the queue rather than how far that has got.
        recovery
          ? `${localStudentName(recovery.target)} wasn’t ready. Check the model under the box, then resume.`
          : 'The AI is not set up. Connect a provider, then resume.'
      );
    if (!sameDestination(head, destination) || !!chatNotice(msgs, next, routed, compactions) || (msgs.length > 0 && next?.id == null))
      return pause(queue.conversationId, 'Your next message goes to another model now. Check the model under the box, then resume.');
    sendQueued(queue, head, true);
    // `send` reads the state it needs when it runs; `next` is compared by what it names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, queuedTurn, queueIdle, destination, msgs]);
  const setupFirst = recovery ? `Available when ${localStudentName(recovery.target)} is ready` : 'Connect a provider first';
  /** Queued follow-ups wait to go by themselves: nothing else is sent before them. */
  const queuePending = !!queue && !queue.paused;
  /**
   * Why a queued message's Send now is unavailable, or undefined when it can go: into the request running here (#4540),
   * or as a request of its own once nothing runs.
   */
  const sendNowState = (item: QueuedMessage): string | undefined => {
    if (queue?.sending || item.editing) return 'Available in a moment';
    if (runHere) {
      if (waiting) return 'Answer the question first';
      // One waiting its turn takes nothing into it (#5169): the message goes after it.
      if (queuedHere) return 'Goes once this request finishes';
      if (runStatus === 'stopping' || keeping) return 'Available when the current request finishes';
      const why = steerRefusal(item.context, runMode ?? 'edit', workingUser?.context);
      return why ? `Goes once this request finishes. ${why}` : undefined;
    }
    if (!configured) return setupFirst;
    return queueIdle ? undefined : 'Available in a moment';
  };
  /** Why Resume is unavailable, or undefined when the paused queue's first message can go now. */
  const resumeState = !queue
    ? undefined
    : running
      ? 'Available when the current request finishes'
      : !configured
        ? setupFirst
        : !queueIdle || queue.sending || queue.items[0]?.editing
          ? 'Available in a moment'
          : undefined;

  // A request handed over from elsewhere in the editor (Create component's Build with AI) is sent as it was asked, with
  // its own page and task, when the chat can send it straight away. When it cannot (the AI is not set up, the switch
  // note says earlier messages would go to another model, or the send is refused), it waits by the composer until
  // the author sends or discards it: never sent behind a note they have not seen, and never lost.
  const handed = useStore((s) => s.chatRequest);
  const sendHanded = (req: NonNullable<typeof handed>) => {
    // Only the request still waiting: one discarded since this render is never sent.
    if (getState().chatRequest?.id !== req.id) return;
    // A Send of comment pins (#4547) goes only as the canvas still has them: one changed, left out or deleted since,
    // or one whose element has gone, means the pins are sent again from the canvas.
    const now = getState();
    if (req.pins && (now.snapshot?.workspaceKey !== req.workspaceKey || !pinsStillAsSent(now.commentPins, now.snapshot.state, req.pins))) {
      setState({ chatRequest: null });
      return void toast('The pins changed while they waited, so they were not sent. Send them again from the canvas.', 'info');
    }
    // Held from the moment it starts, so whatever renders meanwhile never sends it twice.
    setState({ chatRequest: { ...req, held: true } });
    void send(req.text, req.context, {
      // A Send of comment pins (#4547): once main has started its request, they stay on the canvas with that request's
      // status (#4548), in the project they were sent from.
      started: (run) => {
        if (req.pins && getState().snapshot?.workspaceKey === req.workspaceKey) pinsSent(req.pins, run);
      }
    }).then(
      (sent) => {
        if (sent && getState().chatRequest?.id === req.id) setState({ chatRequest: null });
      },
      () => undefined
    );
  };
  useEffect(() => {
    if (!handed) return;
    if (handed.workspaceKey !== snap.workspaceKey) return void setState({ chatRequest: null });
    // A follow-up queued behind the request that ran goes first, once that request's result says whether it may.
    if (handed.held || !conversation || running || sending || queuePending) return;
    // Earlier messages go with it, so it goes on its own only to a model known to have them: a server's model not known
    // yet could be another one than they went to.
    if (!configured || notice || (msgs.length > 0 && next?.id == null)) return void setState({ chatRequest: { ...handed, held: true } });
    sendHanded(handed);
    // `send` reads the state it needs when it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handed, conversation, running, sending, queuePending, configured, notice, msgs.length, next?.id, snap.workspaceKey]);

  return {
    queue,
    queueDraft,
    steering,
    steerDraft,
    steerQueued,
    sendQueued,
    resumeQueue,
    editQueued,
    removeQueued,
    sendNowState,
    resumeState,
    handed,
    sendHanded
  };
}

export type ChatQueueActions = ReturnType<typeof useChatQueue>;
