import { useEffect, useRef, useState } from 'react';
import { codeModeOff, type ChatContext } from '@shared/api';
import type { Recipient } from '@shared/turn-model';
import { contentModeOn } from '@shared/content-mode';
import { api, getState, sendPicksAhead, setState, toast, toastWithId, dismissToast, errorText, switchingIn } from '../../store';
import { afterSendMessage, afterSendScreenshots, afterSendTextFiles, screenshotsFor } from '../../lib/chatDrafts';
import { CAPTURING, isCapturingScreenshot } from '../../lib/canvas-capture';
import { chatModelFor, pickFor, sameChatModel } from '../../lib/chatModel';
import { routingFrontier } from '../../lib/chatQueue';
import { codeDesign } from '../../lib/chatTarget';
import { openDesignVariations } from '../../lib/actions';
import { entryNounLower } from '@shared/content';
import { saveOpenPost } from '../../lib/post-draft';
import { afterSendCopy } from '../../lib/chatCopiedComponent';
import { MAX_MENTIONS, messageMentions } from '@shared/chat-mentions';
import { CODE_DRAFT_TOO_LONG, codeDraftTooLong } from '../../lib/chatCode';
import { ATTACHING_COPY, isAttachingCopy } from './putBack';
import type { OpenProject, ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatShortcuts } from './useChatShortcuts';
import type { ChatRun } from './useChatRun';
import type { ChatRecipient } from './useChatRecipient';
import type { ConversationTree } from './useConversationTree';
import type { MessageTarget } from './messageTarget';
import type { ModelMenu } from './useModelMenu';
import type { BoxRequests } from './useBoxRequests';

/** The notice of a refused Try variations for screenshots or pins (#5746), taken away once they are removed or variations are tried. */
let variationsRefusal: number | null = null;
function clearVariationsRefusal() {
  if (variationsRefusal !== null) dismissToast(variationsRefusal);
  variationsRefusal = null;
}
function refuseVariationsForAttachments(text: string) {
  clearVariationsRefusal();
  variationsRefusal = toastWithId(text, 'error');
}

/** `started` hears the request main started for it, with the conversation it was filed in. */
type SendOpts = {
  keepFocus?: boolean;
  started?: (run: { runId: string; conversationId: string }) => void;
  /** Tried as that many variations (#5176), each in a conversation of its own, rather than sent here. */
  variations?: 2 | 3;
};

/** Sends a message, tries it as variations, and compacts the conversation. */
export function useChatSend(chat: {
  snap: OpenProject;
  state: ChatState;
  model: ChatModelState;
  shortcuts: ChatShortcuts;
  run: ChatRun;
  recipient: ChatRecipient;
  tree: ConversationTree;
  target: MessageTarget;
  models: ModelMenu;
  requests: BoxRequests;
}) {
  const { snap } = chat;
  const { conversation, draft, shots, openPostRef, variationsMenu, askMode, taRef, dropping, sent, sending, setSending, setAnnounce } =
    chat.state;
  const { chatModel, routed, paidFrontier, configured } = chat.model;
  const { cycleOpening } = chat.shortcuts;
  const { running, setCompacting } = chat.run;
  const { composerRecipient } = chat.recipient;
  const { compactingNow } = chat.tree;
  const { st, workspace, scope, draftContext } = chat.target;
  const { openSettings } = chat.models;
  const { changedTarget } = chat.requests;

  // A new, direct Edit only. Never put the choice on ChatContext (history, queue, Continue and Try again
  // all reuse it), or remember it across a change of project, target, chat, model or network.
  const offerAdvice =
    !!conversation &&
    chat.model.installed &&
    configured &&
    !chat.model.offline &&
    !askMode &&
    !running &&
    !snap.readOnly &&
    !chat.state.chatVariations &&
    !chat.requests.command &&
    !contentModeOn(st) &&
    !chat.target.toSelection &&
    !scope.post &&
    !scope.template &&
    workspace !== 'seo';
  const savedKey = chat.state.providers.find((p) => p.id === 'openai' && p.configured && p.source === 'stored');
  const adviceId =
    offerAdvice && savedKey
      ? JSON.stringify([
          snap.workspaceKey,
          conversation?.id,
          chat.model.pinned,
          chat.target.chosen,
          scope.page?.id,
          scope.component?.id,
          savedKey.keyHint
        ])
      : null;
  type Level = NonNullable<Recipient['deviceAdvice']> | 'off';
  const [choice, setChoice] = useState<Level>('off');
  useEffect(() => setChoice('off'), [adviceId]);
  const advice = offerAdvice ? { saved: !!savedKey, level: adviceId ? choice : 'off', choose: setChoice } : null;

  /**
   * Compact the open conversation (#4543): its older messages reach the model as a summary from the next request on,
   * and the log marks where.
   */
  const compactConversation = async (): Promise<boolean> => {
    if (!conversation || compactingNow.current) return false;
    const id = conversation.id;
    const opening = snap.workspaceKey;
    compactingNow.current = true;
    setCompacting(true);
    try {
      const r = await api.ai.compactConversation(id, opening);
      const now = getState();
      if (now.snapshot?.workspaceKey !== opening || now.conversation?.id !== r.id) return false;
      setState({
        conversation: {
          ...now.conversation,
          compactions: r.compactions,
          ...(r.earlierSummary ? { earlierSummary: r.earlierSummary } : {})
        }
      });
      setAnnounce('Conversation compacted. Its earlier messages now reach the AI as a summary.');
      return true;
    } catch (e) {
      if (getState().snapshot?.workspaceKey === opening) toast(errorText(e) || 'Could not compact the conversation.', 'error');
      return false;
    } finally {
      compactingNow.current = false;
      setCompacting(false);
    }
  };
  // One send at a time, whoever starts it (the composer, a handed request, a queued follow-up): two started in the same
  // render would both see `sending` unset.
  const sendLock = useRef(false);
  const hasShots = shots.length > 0;
  // The open Try variations menu lists its choices as they were when it opened: a screenshot attached or removed since
  // closes it, so what it offers is never out of date (#5746).
  const closeVariationsMenu = variationsMenu.close;
  useEffect(() => {
    closeVariationsMenu();
  }, [hasShots, closeVariationsMenu]);
  useEffect(() => {
    if (!hasShots) clearVariationsRefusal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasShots]);
  /** `context` replaces the editor's own (and its images), for a message that continues an earlier request. True once
   *  the request has started. */
  const send = async (text = draft, context?: ChatContext, opts?: SendOpts): Promise<boolean> => {
    if (sendLock.current) return false;
    sendLock.current = true;
    try {
      return await sendOnce(text, context, opts);
    } finally {
      sendLock.current = false;
    }
  };
  const sendOnce = async (text: string, context?: ChatContext, opts?: SendOpts): Promise<boolean> => {
    if (!text.trim() || running || sending || !conversation || cycleOpening.current) return false;
    if (!context && changedTarget) return (changedTarget.prompt(), false);
    const lock = getState().snapshot?.readOnly;
    if (lock && (!lock.canUnlock || !(context ? context.mode === 'ask' : askMode))) return (toast(lock.reason, 'info'), false);
    if (!configured) return (openSettings(), false);
    // Another conversation is being opened (#5403): the message would be built on the design shown, and land on its.
    if (switchingIn(getState().snapshot?.workspaceKey))
      return (toast('Another conversation is being opened. Send your message once it shows.', 'info'), false);
    if (getState().settingsSaving) return false;
    // Image and document files dropped on the composer are still being added: an edit started now would miss them, and would hold the
    // project while their records are saved (#679). Continue and Try again wait for them too.
    // A question asked now would go without them too; only one put back with its own images (Try again) need not wait.
    if (dropping && !(context && context.mode === 'ask'))
      return (toast('The dropped files are still being added. Send once they show under your message.', 'info'), false);
    if (!context && isAttachingCopy()) return (toast(ATTACHING_COPY, 'info'), false);
    // Nor while a screenshot is being captured for it (#4538): the message would leave without it.
    if (!context && isCapturingScreenshot()) return (toast(CAPTURING, 'info'), false);
    // A code component open in Component Studio is edited through its source, which only Developer mode lets the AI
    // change (#1410): without it the draft stays, and says how. A question changes nothing, so it is still asked.
    // Continue and Try again send the context they were written with, which is checked the same way.
    const about = context ? (context.mode !== 'ask' ? context.component : undefined) : askMode ? undefined : scope.component;
    const code = about ? codeDesign(st, about.id) : null;
    if (code && !getState().settings?.developerMode) return (toast(codeModeOff(code.name), 'info'), false);
    // A message names up to MAX_MENTIONS items with `@` (#1999): more is refused here, with the message kept, rather than
    // some of them going without their IDs.
    const named = context ? [] : messageMentions(text);
    if (named.length > MAX_MENTIONS)
      return (toast(`A message can name up to ${MAX_MENTIONS} items with @. Remove some and send again.`, 'info'), false);
    // Code from the code editor (#4545) goes whole within what such a message holds, never cut to fit.
    if (!context && codeDraftTooLong(text)) return (toast(CODE_DRAFT_TOO_LONG, 'error'), false);
    // The message belongs to the conversation (and project) it was written in.
    const conversationId = conversation.id;
    const opening = snap.workspaceKey;
    // Freeze the exact context at send time.
    const ctx: ChatContext = context ?? draftContext(named);
    // Screenshots and comment pins stay with the message that carries them, so no variation could read them (#5746): said
    // here, before anything is sent, whichever way the variations were asked for, and the screenshots are read as they
    // are now (one captured while the menu was open is not in this render's context).
    if (
      opts?.variations &&
      (ctx.screenshots?.length || ctx.pins?.length || (!context && screenshotsFor(getState().chatScreenshots, conversationId).length))
    ) {
      refuseVariationsForAttachments('Variations can’t be tried with screenshots or comment pins attached. Remove them, then try again.');
      return false;
    }
    // Keep focus in the composer: the Send button is about to be disabled. A queued message sent by itself leaves focus
    // where the author has it.
    if (!opts?.keepFocus) taRef.current?.focus();
    setSending(true);
    // What the writer holds is saved first, so the AI reads the post as the author sees it. Text that could not be
    // saved stays in the writer with its note, and the message stays here.
    // Only the writer of the post the message is about: Continue for another post never waits on this one.
    // The SEO view can choose the post the writer holds out of sight: its text is saved first too (#700).
    if (
      ctx.post &&
      (workspace === 'write' || workspace === 'seo') &&
      openPostRef?.collectionId === ctx.post.collectionId &&
      openPostRef.entryId === ctx.post.entryId
    ) {
      const saved = await saveOpenPost().catch(() => false);
      if (!saved) {
        setSending(false);
        return (
          toast(
            `Part of the ${entryNounLower(st.collections[ctx.post.collectionId])} is not saved yet, so the AI would not see it. See the note above its text.`,
            'error'
          ),
          false
        );
      }
      // The conversation's model may have been changed while the post was saved: this message names the one before.
      const now = getState();
      const nowModel = now.settings
        ? chatModelFor(
            now.settings.ai,
            now.providers,
            now.conversation?.id === conversationId ? now.conversation.messages : conversation.messages,
            pickFor(now.chatModels, conversationId)
          )
        : null;
      // So may the frontier model a routed chat's message could go to (#3866).
      if (
        now.settingsSaving ||
        !sameChatModel(nowModel, chatModel) ||
        (routed && (now.settings ? routingFrontier(now.settings.ai, now.providers) : null) !== paidFrontier)
      ) {
        setSending(false);
        return (toast('The AI model changed while your message waited. Check the model under the box and send again.', 'info'), false);
      }
    }
    // Sent for the model the composer names now: if Settings or the local server would send it elsewhere by the time it
    // runs, nothing is sent and the turn says so.
    let r: Awaited<ReturnType<typeof api.ai.send>> &
      Partial<Pick<Awaited<ReturnType<typeof api.ai.tryVariations>>, 'conversation' | 'variations'>>;
    // The message is shown once it arrives, wherever the log was; it can arrive before main's answer. A queued one sent by
    // itself leaves the reader where they are.
    if (!opts?.keepFocus) {
      const shown = getState().conversation;
      sent.current = {
        id: conversationId,
        count: (shown?.id === conversationId ? shown : conversation).messages.length,
        text: text.trim()
      };
    }
    // A colour still being picked is saved before the AI takes the project, which would refuse it.
    sendPicksAhead();
    // The editor as it was when the variations were asked for: the stage never covers a view opened while they were made.
    const asked = getState();
    try {
      const recipient: Recipient | undefined = composerRecipient();
      if (!context && !opts?.variations && recipient?.onDevice && adviceId && choice !== 'off' && ctx.mode !== 'ask')
        recipient.deviceAdvice = choice;
      setChoice('off');
      r = opts?.variations
        ? await api.ai.tryVariations(text.trim(), ctx, opts.variations, conversationId, recipient)
        : await api.ai.send(text.trim(), ctx, conversationId, recipient);
    } catch (e) {
      // A send that never got an answer leaves the composer usable, as a refused one does.
      r = { ok: false, message: e instanceof Error && e.message ? e.message : 'Could not start the request.' };
    }
    setSending(false);
    if (!r.ok) {
      if (sent.current?.id === conversationId) sent.current = null;
      // Variations made, none of them started: the request and the reply saying so are in the conversation now, and the
      // variations in the list, so both are shown.
      if (opts?.variations && r.conversation) {
        const now = getState();
        const here = now.conversation?.id === r.conversation.id && now.snapshot?.workspaceKey === opening;
        setState({ conversationsEdited: now.conversationsEdited + 1, ...(here ? { conversation: r.conversation } : {}) });
      }
      if (opts?.variations) {
        // Refused by main for screenshots that have been removed since: nothing is left to say.
        if (
          r.message?.includes('screenshots') &&
          ctx.screenshots?.length &&
          !screenshotsFor(getState().chatScreenshots, conversationId).length &&
          !ctx.pins?.length
        )
          return false;
        if (r.message?.includes('screenshots')) refuseVariationsForAttachments(r.message);
        else toast(r.message ?? 'Could not start the request.', 'error');
        return false;
      }
      return (toast(r.message ?? 'Could not start the request.', 'error'), false);
    }
    if (opts?.variations) clearVariationsRefusal();
    if (r.runId) opts?.started?.({ runId: r.runId, conversationId });
    if (opts?.variations) {
      // The request and the reply saying where its variations are join this conversation; each variation is a new one,
      // compared with it side by side.
      const now = getState();
      const here = !!r.conversation && now.conversation?.id === r.conversation.id && now.snapshot?.workspaceKey === opening;
      // The choice to try variations goes once they are tried, in the conversation it was made in: one made since in
      // another conversation stays.
      setState({
        ...(here ? { chatVariations: null, conversation: r.conversation } : {}),
        conversationsEdited: now.conversationsEdited + 1
      });
      if (r.message) toast(r.message, 'info');
      // Compared only where they were asked for: with that conversation still open, in the same opening of the project.
      // The starting branch and every variation made are shown, not the stage's own first three.
      if (here) {
        const made = (r.variations ?? []).map((v) => v.conversationId);
        void openDesignVariations({ select: [r.conversation!.id, ...made], asked });
      }
    }
    // A continuation was never typed, so whatever is in the composer is the user's own next message.
    if (context) return true;
    // Clear what was sent, but never text typed (or images attached) while the request was starting.
    const s = getState();
    if (s.snapshot?.workspaceKey !== opening) return true;
    const after = afterSendMessage(s.chatDrafts, s.chatImages, conversationId, text, ctx.assetIds ?? []);
    const files = afterSendTextFiles(
      s.chatTextFiles,
      conversationId,
      (ctx.textFiles ?? []).map((f) => f.id)
    );
    const copies = afterSendCopy(s.chatCopiedComponent, conversationId, ctx.copiedComponent);
    const sentShots = afterSendScreenshots(
      s.chatScreenshots,
      conversationId,
      (ctx.screenshots ?? []).map((x) => x.id)
    );
    if (
      after.drafts === s.chatDrafts &&
      after.images === s.chatImages &&
      files === s.chatTextFiles &&
      copies === s.chatCopiedComponent &&
      sentShots === s.chatScreenshots
    )
      return true;
    setState({
      chatDrafts: after.drafts,
      chatImages: after.images,
      chatTextFiles: files,
      chatScreenshots: sentShots,
      chatCopiedComponent: copies
    });
    if (after.drafts !== s.chatDrafts && taRef.current && s.conversation?.id === conversationId) taRef.current.style.height = '';
    return true;
  };

  return { compactConversation, hasShots, send, advice };
}

export type ChatDelivery = ReturnType<typeof useChatSend>;
