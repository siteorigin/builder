import { useEffect, useLayoutEffect, useRef } from 'react';
import { getState, setState, toast, selectChatDraft, setChatDraft } from '../../store';
import { draftTarget } from '../../lib/chatTarget';
import { CHAT_FOCUS_WAIT_MS, chatFocusStep, draftFirstResets } from '../../lib/page-start';
import { draftOffset, shownDraft, shownOffset } from '../../lib/chatMentions';
import { openDialogs } from '../../components/ui';
import { codeInsertSpacing } from '../../lib/chatCode';
import { CODE_FOCUS_WAIT_MS } from '../../lib/chatCodeHandoff';
import { sizeToFit } from './layout';
import { slashCommand } from '../../lib/slashCommands';
import { useDraftTarget } from './useDraftTarget';
import type { OpenProject, ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { MessageBox } from './useMessageBox';
import type { ConversationTree } from './useConversationTree';
import type { MessageTarget } from './messageTarget';
import type { ScopeChip } from './useScopeChip';

/**
 * What the message box is asked for from elsewhere: a draft kept for its own target, Write with AI’s focus, and code
 * from the code editor.
 */
export function useBoxRequests(chat: {
  snap: OpenProject;
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  box: MessageBox;
  tree: ConversationTree;
  target: MessageTarget;
  scopeChip: ScopeChip;
}) {
  const { snap } = chat;
  const {
    conversation,
    draft,
    hasDraft,
    pageId,
    requestsUnavailable,
    askMode,
    chatFocus,
    chatCodeAdd,
    chatCodeFocus,
    aiOpen,
    draftBox,
    setDraftBox,
    draftFirst,
    taRef,
    setCaret,
    focusComposer
  } = chat.state;
  const { configured, msgs } = chat.model;
  const { asking, answeredAt } = chat.run;
  const { composerText, mentionBox, caretAfterPick, openNamed } = chat.box;
  const { conversationList } = chat.tree;
  const { workspace, scope, component } = chat.target;
  const { scopeNow, pickMode } = chat.scopeChip;

  /** The command the composer holds, which its buttons run rather than sending. */
  const command = slashCommand(composerText);
  const commandLabel = command ? `Run ${composerText.trim().split(/\s/, 1)[0]}` : '';
  const editingDraft = hasDraft && !askMode && !command && !requestsUnavailable;
  const draftAim = editingDraft && scopeNow ? draftTarget(scope, scopeNow.value, scopeNow.chip) : null;
  if (draftAim && !msgs.length && snap?.designOwner) draftAim.designId = snap.designOwner;
  const changedTarget = useDraftTarget(
    conversation?.id,
    draftAim,
    !workspace && !component && !scope.post && !scope.template,
    focusComposer,
    editingDraft ? pickMode : null,
    msgs.length ? null : { list: conversationList, open: openNamed }
  );
  // The box forced open for a handoff with no provider connected (#3770) goes again when its draft is cleared or the
  // author leaves for another page, project, view or the chat itself.
  const draftFirstOrigin = useRef<string | null>(null);
  const draftHadText = useRef(false);
  const draftFirstHere =
    draftBox === 'manual'
      ? (conversation?.id ?? '')
      : `${snap?.workspaceKey ?? ''}|${pageId ?? ''}|${workspace}|${scope.component?.id ?? ''}`;
  useEffect(() => {
    const hasText = !!draft.trim();
    if (!draftFirst) {
      draftFirstOrigin.current = null;
      draftHadText.current = false;
      return;
    }
    // A handoff that arrives while the box is already forced open starts from where it opened.
    if (chatFocus) draftFirstOrigin.current = draftFirstHere;
    draftFirstOrigin.current ??= draftFirstHere;
    if (hasText) draftHadText.current = true;
    if (
      (draftBox === 'manual' && configured) ||
      draftFirstResets({
        forced: draftFirst,
        pending: !!chatFocus,
        origin: draftFirstOrigin.current,
        here: draftFirstHere,
        chatShown: aiOpen,
        // An author who opened the box to write can erase the last letter and keep typing.
        hadText: draftBox !== 'manual' && draftHadText.current,
        hasText
      })
    )
      setDraftBox(null);
  }, [draftBox, configured, draftFirst, draft, chatFocus, draftFirstHere, aiOpen]);
  // Write with AI's request for the message box, once the box is ready (see writePageWithAi and chatFocusStep).
  useLayoutEffect(() => {
    if (!chatFocus) return;
    const ta = taRef.current;
    const step = chatFocusStep(chatFocus, {
      now: Date.now(),
      workspaceKey: snap?.workspaceKey,
      pageId,
      chatShown: aiOpen,
      box: !!ta,
      boxForced: draftFirst,
      configured,
      asking: !!asking
    });
    if (step === 'drop') return void setState({ chatFocus: null });
    if (step === 'show-box') return setDraftBox('handoff');
    if (step === 'wait' || !ta) return;
    // A request put in the box from elsewhere (Fix with AI) may run to several lines.
    sizeToFit(ta);
    const take = () => {
      ta.focus();
      if (document.activeElement !== ta) return false;
      ta.setSelectionRange(ta.value.length, ta.value.length);
      return true;
    };
    if (take()) return void setState({ chatFocus: null });
    // A dialog closed by the same click (Fix with AI in Project health) keeps the rest of the window inert until it has
    // gone: the box takes focus once it lets go, unless the author has put focus somewhere meanwhile or the request has
    // waited too long, which lets it lapse.
    const req = chatFocus;
    const unclaimed = () => {
      const at = document.activeElement;
      return !at || at === document.body || !!at.closest('[inert]');
    };
    let frame = 0;
    const retry = () => {
      if (getState().chatFocus !== req) return;
      if (Date.now() - req.at > CHAT_FOCUS_WAIT_MS || !unclaimed() || take()) return void setState({ chatFocus: null });
      frame = requestAnimationFrame(retry);
    };
    frame = requestAnimationFrame(retry);
    return () => cancelAnimationFrame(frame);
  }, [chatFocus, snap?.workspaceKey, pageId, aiOpen, configured, asking, draftFirst]);

  /**
   * Where the box's caret was when it last had focus (the end of what was selected), with the words it showed then:
   * where code from the code editor goes (#4545), the box having given focus to the editor since.
   */
  const lastCaret = useRef<{ conversationId: string | undefined; text: string; at: number } | null>(null);
  const noteCaret = (box: HTMLTextAreaElement) => {
    lastCaret.current = { conversationId: conversation?.id, text: box.value, at: box.selectionEnd };
  };
  /** Where the caret goes once code added from a dialog can take focus: the draft it was written into, and its place. */
  const codeCaret = useRef<{ conversationId: string; draft: string; caret: number } | null>(null);
  // Code from the code editor (#4545), written in at the caret as the box's own edit where it can be, so one Undo takes it
  // out, and never over anything already written.
  useLayoutEffect(() => {
    const req = chatCodeAdd;
    if (!req || getState().chatCodeAdd !== req) return;
    setState({ chatCodeAdd: null });
    if (req.workspaceKey !== snap?.workspaceKey || !conversation || conversation.id !== req.conversationId || asking)
      return void toast('The code wasn’t added: the chat changed before it arrived. Add it again.', 'error');
    const draftNow = selectChatDraft(getState());
    const shown = shownDraft(draftNow);
    const ta = taRef.current;
    const kept = lastCaret.current;
    const typedAt =
      ta && document.activeElement === ta && ta.value === shown.text
        ? ta.selectionEnd
        : kept && kept.conversationId === conversation.id && kept.text === shown.text
          ? kept.at
          : null;
    // Never inside a chip: after it.
    const { at, before, after } = codeInsertSpacing(shown.text, typedAt === null ? null : shownOffset(shown, draftOffset(shown, typedAt)));
    const edit = { start: at, end: at, shown: before + shownDraft(req.words).text + after, draft: before + req.words + after };
    const from = draftOffset(shown, at);
    const next = draftNow.slice(0, from) + edit.draft + draftNow.slice(from);
    const caretAt = at + edit.shown.length;
    answeredAt.current = 0;
    // With no AI provider connected yet the box still takes the message, as it does Write with AI's.
    if (!configured && !draftFirst) setDraftBox('handoff');
    codeCaret.current = { conversationId: conversation.id, draft: next, caret: caretAt };
    lastCaret.current = { conversationId: conversation.id, text: shownDraft(next).text, at: caretAt };
    const id = conversation.id;
    // Once this commit is done: the box's input event, read while React is still committing, would have its draft put
    // back and set again, and a textarea whose value is set loses its native Undo.
    queueMicrotask(() => {
      if (selectChatDraft(getState()) !== draftNow || getState().conversation?.id !== id)
        return void toast('The code wasn’t added: the message changed before it arrived. Add it again.', 'error');
      if (req.focus && ta && !ta.readOnly) {
        ta.focus();
        if (document.activeElement === ta && mentionBox.write(ta, edit)) {
          ta.setSelectionRange(caretAt, caretAt);
          setCaret(caretAt);
          sizeToFit(ta);
          return;
        }
      }
      if (req.focus) caretAfterPick.current = { text: shownDraft(next).text, caret: caretAt };
      setChatDraft(id, next);
    });
  }, [chatCodeAdd]); // eslint-disable-line react-hooks/exhaustive-deps
  // Focus once the dialog the code was added from has closed (#4545), with the caret after the code. A dialog still
  // going, or the chat still showing, is waited for; past CODE_FOCUS_WAIT_MS, or once the author presses a key or the
  // pointer anywhere, they have moved on.
  useLayoutEffect(() => {
    const req = chatCodeFocus;
    if (!req) return;
    let frame = 0;
    const done = () => {
      if (getState().chatCodeFocus === req) setState({ chatCodeFocus: null });
    };
    const attempt = () => {
      const now = getState();
      if (now.chatCodeFocus !== req) return;
      if (
        Date.now() - req.at > CODE_FOCUS_WAIT_MS ||
        now.snapshot?.workspaceKey !== req.workspaceKey ||
        now.conversation?.id !== req.conversationId
      )
        return done();
      const ta = taRef.current;
      if (ta && !openDialogs.length && !ta.closest('[inert]')) {
        ta.focus();
        if (document.activeElement === ta) {
          const want = codeCaret.current;
          const at =
            want &&
            want.conversationId === req.conversationId &&
            want.draft === selectChatDraft(now) &&
            ta.value === shownDraft(want.draft).text
              ? want.caret
              : ta.value.length;
          ta.setSelectionRange(at, at);
          setCaret(at);
          sizeToFit(ta);
          return done();
        }
      }
      frame = requestAnimationFrame(attempt);
    };
    const movedOn = () => (cancelAnimationFrame(frame), done());
    window.addEventListener('keydown', movedOn, true);
    window.addEventListener('pointerdown', movedOn, true);
    frame = requestAnimationFrame(attempt);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', movedOn, true);
      window.removeEventListener('pointerdown', movedOn, true);
    };
  }, [chatCodeFocus]); // eslint-disable-line react-hooks/exhaustive-deps

  return { command, commandLabel, draftAim, changedTarget, noteCaret };
}

export type BoxRequests = ReturnType<typeof useBoxRequests>;
