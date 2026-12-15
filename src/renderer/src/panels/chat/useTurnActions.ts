import { useLayoutEffect } from 'react';
import { turnQuestions, grantsWider, type ChatMessage } from '@shared/api';
import { turnState } from '@shared/turns';
import { api, getState, saveLocal, setState, toast, errorText } from '../../store';
import { draftFor, withDraft } from '../../lib/chatDrafts';
import { modelLines } from '../../lib/chatRecipient';
import { withGrant } from '../../lib/chatTarget';
import { continueContext } from '../../lib/result';
import { reachesSite } from './scope';
import { offersDeveloperRetry } from './TurnParts';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRecipient } from './useChatRecipient';
import type { MessageTarget } from './messageTarget';
import type { ChatDelivery } from './useChatSend';
import type { ConversationMoves } from './useConversationMoves';

/** What a turn in the log offers: undo, review, continue and try again, and what its caption says. */
export function useTurnActions(chat: {
  state: ChatState;
  model: ChatModelState;
  recipient: ChatRecipient;
  target: MessageTarget;
  delivery: ChatDelivery;
  moves: ConversationMoves;
}) {
  const { conversation, siteGrants, settings, turnActions, sending, setAnnounce, history, clearingHistory, focusComposer } = chat.state;
  const { routed, msgs } = chat.model;
  const { next } = chat.recipient;
  const { st } = chat.target;
  const { send } = chat.delivery;
  const { composerNow } = chat.moves;

  /**
   * Open History at an earlier turn's step, with what it changed and what came after it (issue 164): of its changes
   * `items` only, when its card could not undo those on their own (#4549).
   */
  // Only in the opening it was asked in: a review left open across a reopen never acts on another opening.
  const reviewTurn = (entryId: string, items?: string[]) =>
    setState({
      modal: { kind: 'history', entryId, review: true, ...(items?.length ? { items } : {}), opening: getState().snapshot?.workspaceKey }
    });

  /** Undo a turn, then say so: the card shows it as undone once project history reports it. */
  const undoTurn = async (runId: string) => {
    const res = await api.ai.undoTurn(runId).catch((e: unknown) => ({ ok: false, message: errorText(e) || undefined }));
    if (!res.ok) return toast(res.message ?? 'This turn cannot be undone.', 'error');
    // Undone, but for an endpoint changed outside the app just then (#1974): said, not announced as whole.
    if (res.message) {
      toast(res.message, 'info');
      setAnnounce(res.message);
    } else setAnnounce('Turn undone. Its changes were reverted.');
    focusComposer();
  };

  /** Whether Continue carries a turn on across the whole site: its request was allowed it, or was during the turn and
   *  this conversation still allows it, as `continueRequest` decides. */
  const continuesSite = (turn: ChatMessage, user?: ChatMessage) =>
    reachesSite(user) ||
    (!turn.guest &&
      turnQuestions(turn).some((q) => grantsWider(q, q?.answered)) &&
      !!conversation &&
      Object.hasOwn(siteGrants, conversation.id));
  /** Carry on with an unfinished request, with that request's own page and selection, leaving the draft alone. */
  const continueRequest = (user: ChatMessage | undefined, turn?: ChatMessage) => {
    // A page or selection request that was allowed the whole site part way through goes on from it, while its
    // conversation still allows it (#1412, #2787); one kept as it was goes on as it was. Widened before it is checked,
    // so an element the allowed work took away never stops it.
    const widenedTurn = !!turn && !turn.guest && turnQuestions(turn).some((q) => grantsWider(q, q?.answered));
    const allowed = widenedTurn && !!conversation && Object.hasOwn(getState().chatSiteGrants, conversation.id);
    const c = continueContext(user?.context ? { ...user, context: withGrant(user.context, allowed) } : user, st);
    if ('error' in c) {
      // The user picks the target in the editor and sends "Continue" from the composer, never over a draft.
      toast(c.error, 'info');
      const s = getState();
      // "Continue" carries on with an edit, so the composer goes back to Edit for it.
      if (conversation && !draftFor(s.chatDrafts, conversation.id).trim()) {
        setState({ chatDrafts: withDraft(s.chatDrafts, conversation.id, 'Continue'), chatMode: 'edit' });
        saveLocal({ chatMode: 'edit' });
      }
      focusComposer();
      return;
    }
    void send('Continue', c.ctx);
  };

  /** Send a request that failed on the AI setup again, as it was: same words, page, selection and images. */
  const retryRequest = (user: ChatMessage | undefined) => {
    const c = continueContext(user, st, 'send your request again');
    if ('error' in c) return toast(c.error, 'info');
    void send(user!.text, c.ctx);
  };

  // A thread usually stays with one model and one target, so each is said where it starts or changes, not on every
  // turn: the model under the first turn it handled and any turn that went elsewhere (every turn keeps it in its
  // details), and a request's target on the first request that names it.
  const modelShown = modelLines(msgs, routed ? null : next);
  useLayoutEffect(() => {
    turnActions.current = { undoTurn, reviewTurn, continueRequest, retryRequest, msgs };
    composerNow.current = { clearingHistory, sending };
  });
  const previousRequest: (ChatMessage | undefined)[] = [];
  let lastRequest: ChatMessage | undefined;
  msgs.forEach((m, i) => {
    if (m.role !== 'user') return;
    previousRequest[i] = lastRequest;
    lastRequest = m;
  });
  // A request whose result offers a way to recover (Edit and try again, Continue) keeps its target in sight, even when
  // it repeats the request before: that is the target the recovery carries on with, whatever the composer says now.
  // That includes a finished turn that needed Developer mode, once it is on: its offer puts the request back too.
  const recoverable = (reply: ChatMessage | undefined) => {
    if (reply?.role !== 'assistant' || !reply.result) return false;
    const r = reply.result;
    return (
      r.status === 'failed' ||
      r.status === 'cancelled' ||
      !!r.incomplete ||
      turnState(reply, history)?.standing === 'undone' ||
      offersDeveloperRetry(r, reply === msgs[msgs.length - 1], !!settings?.developerMode)
    );
  };

  return { continuesSite, modelShown, previousRequest, recoverable };
}

export type ChatTurns = ReturnType<typeof useTurnActions>;
