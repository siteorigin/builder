import { useEffect } from 'react';
import { api, getState, setState, toast, selectChatDraft, setChatDraft } from '../../store';
import { draftFor, withDraft } from '../../lib/chatDrafts';
import { steerRefusal } from '../../lib/chatQueue';
import { chatContextFor } from '../../lib/chatTarget';
import { openDesignVariations } from '../../lib/actions';
import { composerAction } from '../../lib/chatQuestions';
import { composerKeyHint } from '../../lib/shortcut-keys';
import { editedDraft, shownDraft } from '../../lib/chatMentions';
import { sizeToFit } from './layout';
import { slashArgument, slashCommand, type SlashCommand, type SlashCommandName } from '../../lib/slashCommands';
import { joinDictated } from '../../lib/dictation/commands';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatShortcuts } from './useChatShortcuts';
import type { ChatRun } from './useChatRun';
import type { MessageBox } from './useMessageBox';
import type { ChatRecipient } from './useChatRecipient';
import type { MessageTarget } from './messageTarget';
import type { BoxRequests } from './useBoxRequests';
import type { AnswersAndFiles } from './answersAndFiles';
import type { BoxMenus } from './useBoxMenus';
import type { ChatDelivery } from './useChatSend';
import type { ChatQueueActions } from './useChatQueue';
import type { ConversationMoves } from './useConversationMoves';

/**
 * What submitting the message box does: run a command, answer, send, steer or queue, from the keyboard or by
 * dictation.
 */
export function useComposerActions(chat: {
  state: ChatState;
  model: ChatModelState;
  shortcuts: ChatShortcuts;
  run: ChatRun;
  box: MessageBox;
  recipient: ChatRecipient;
  target: MessageTarget;
  requests: BoxRequests;
  files: AnswersAndFiles;
  menus: BoxMenus;
  delivery: ChatDelivery;
  followUps: ChatQueueActions;
  moves: ConversationMoves;
}) {
  const {
    conversation,
    runStatus,
    keeping,
    draft,
    images,
    textFiles,
    shots,
    attachedCopy,
    viewport,
    chatVariations,
    runMode,
    askMode,
    taRef,
    sending,
    switching,
    sendOnEnter,
    clearingHistory
  } = chat.state;
  const { configured } = chat.model;
  const { openFind } = chat.shortcuts;
  const { runHere, running, queuedHere, waiting, asking, askingKey, setAnswerBox, answeredAt } = chat.run;
  const {
    composerText,
    mentionBox,
    boxText,
    dictationEdits,
    dictationWriting,
    dictatedTo,
    interimHidden,
    setInterimHidden,
    dictation,
    learner,
    dictationState
  } = chat.box;
  const { workingUser, headroomId } = chat.recipient;
  const { st, scope, wide, ctxOn } = chat.target;
  const { command, changedTarget } = chat.requests;
  const { answer } = chat.files;
  const { canLeaveChat, completeCommand } = chat.menus;
  const { send } = chat.delivery;
  const { queueDraft, steering, steerDraft } = chat.followUps;
  const { show, copyChat, newBlocked, showChatMenu, forkFrom, clearCommand } = chat.moves;

  /**
   * Run a built-in command typed in the composer (#4542), which never reaches the AI. Once it has done its work the
   * command leaves the box it was typed in; when it can't, the chat says why and the text stays.
   */
  const runCommand = (name: SlashCommandName) => {
    if (name === 'clear') return void clearCommand();
    const shown = getState().conversation;
    if (!shown) return;
    const from = shown.id;
    const question = askingKey;
    const ran = question ? getState().chatAnswer.text : draftFor(getState().chatDrafts, from);
    // /new works like New, including while the previous chat is busy. Leave attached files with their
    // draft and remove only the command, only after the new chat opens.
    if (name === 'new') {
      if (question || waiting) return toast('Answer the question or stop the request first.', 'info');
      if (newBlocked) return toast(newBlocked, 'info');
      if (!canLeaveChat) return toast('This conversation is new already.', 'info');
      return show(api.ai.newConversation(), () => {
        const drafts = getState().chatDrafts;
        return draftFor(drafts, from) === ran ? { chatDrafts: withDraft(drafts, from, '') } : {};
      });
    }
    // Only the words that ran: the author may have written on, or moved to another conversation, while they did.
    const spent = () => {
      if (question) setAnswerBox((b) => (b.key === question && b.text === ran ? { key: b.key, text: '' } : b));
      else if (draftFor(getState().chatDrafts, from) === ran) setChatDraft(from, '');
    };
    if (name === 'guide' || name === 'chats') {
      spent();
      return showChatMenu(name);
    }
    // Design Variations (#5175) opens on the conversation's branches, and says why when it has none to compare.
    if (name === 'compare') return void openDesignVariations().then((opened) => opened && spent());
    // A fork of this conversation from its latest reply (#5173), named as typed after the command: the command leaves the
    // box once the fork is made.
    if (name === 'fork') return void forkFrom({ title: slashArgument(ran) || undefined }).then((made) => made && spent());
    if (!shown.messages.length)
      return void toast(`This conversation is empty: there is nothing to ${name === 'find' ? 'search' : 'copy'} yet.`, 'info');
    // From the Send button too, which an emptied box disables: Find gives focus back to the message when it closes.
    taRef.current?.focus();
    if (name === 'export') return void copyChat().then((copied) => copied && spent());
    openFind();
    spent();
    toast('Opened search for this conversation.', 'success');
  };
  /** Whether the message box holds a request that variations could be tried on (#5400): text, not a command, nothing in flight. */
  const canFanOut = !!draft.trim() && !command && !changedTarget && !switching && !running && !sending && !steering;
  const tryingPair = chatVariations && !askMode && !asking && !command && !runHere && configured;
  /**
   * Why what the composer holds can't go into this conversation's running request (#4540), worked out as it is written
   * rather than once it is sent: attachments, the other mode, or another target than the request's. The box, Steer,
   * the key hint and Enter all say queue while there is one, and the composer says why.
   */
  const steerWhy =
    runHere && !waiting
      ? steerRefusal(
          chatContextFor(st, scope, {
            enabled: ctxOn,
            viewport,
            assetIds: images,
            textFiles,
            screenshots: shots,
            copiedComponent: attachedCopy,
            ask: askMode,
            wide
          }),
          runMode ?? 'edit',
          workingUser?.context
        )
      : null;
  /** Whether Enter and Steer send the message into the request running here, rather than queue it to go after. */
  const canSteer = runHere && !waiting && !queuedHere && runStatus !== 'stopping' && !keeping && !steerWhy;
  // In a narrow chat the buttons are icons, and the key hint no longer fits between them. Once Enter
  // changes meaning, give the hint a line of its own. A refusal already explains which key queues.
  const followUpKeys = runHere && !waiting && !steerWhy && !command && configured;
  const keyHint = (
    <span className={`composer-keys${followUpKeys ? ' follow-up' : ''}`} id={`${headroomId}-keys`}>
      <span>
        {configured && !command
          ? composerKeyHint(api.platform, sendOnEnter, runHere ? (waiting ? null : canSteer ? 'steer' : 'queue') : 'send')
          : null}
      </span>
    </span>
  );

  /**
   * Send, steer, queue or answer what the composer holds, as Enter does. While this conversation's request runs, Enter
   * sends it into the request and the send chord with ⌘ or Ctrl queues it to go after (#4540): `intent` says which.
   */
  const submitComposer = (intent: 'steer' | 'queue' = 'steer') => {
    const action = composerAction({
      text: composerText,
      waiting: !!asking || waiting,
      running,
      queue: runHere,
      // One waiting its turn, or stopping, takes nothing into it, nor does it take a message it would refuse: Enter
      // queues the message to go after it, as the box and its buttons say.
      steer: intent === 'steer' && canSteer,
      sinceAnswerMs: Date.now() - answeredAt.current
    });
    // A message on its way into the request is still in the box until main has taken it: it goes nowhere else meanwhile.
    if (steering && action !== 'answer' && action !== 'command') return;
    // Anything still being dictated is let go: the message goes as it stands. A correction just made is offered now.
    if (action !== 'none') dictation.cancel();
    if (action === 'send' || action === 'queue' || action === 'steer') learner.flush();
    if (action === 'answer') {
      // The run waits on a question that has not shown yet: the text is neither an answer nor a follow-up.
      if (asking) void answer(asking, composerText, true);
    } else if (action === 'queue') queueDraft();
    else if (action === 'steer') void steerDraft();
    else if (action === 'hold')
      toast('Your message is kept here. You can send it when the request in the other conversation finishes.', 'info');
    else if (action === 'send') void send(undefined, undefined, chatVariations && !askMode ? { variations: 2 } : undefined);
    else if (action === 'command' && command) runCommand(command);
  };
  /** Write into the message box as the author would: at the caret (after a selection), never inside a mention. */
  /** Whether dictation may write into the message box now: it is in front of the author, for this conversation. */
  const dictationWritable = () => !!taRef.current && !!conversation && !asking && getState().aiOpen;
  /**
   * Where dictation's next words go in what the box shows: the caret (after a selection) while the box shows the draft,
   * else just after dictation's last words while the draft is as they left it, else the end; never inside a mention.
   */
  const dictationPoint = (shown: { text: string; mentions: Array<{ start: number; end: number }> }): number => {
    const box = taRef.current;
    const last = dictatedTo.current;
    const mine = !!last && last.draft === selectChatDraft(getState());
    // The box's caret once it shows the draft, unless dictation's own edit has yet to put the caret after its words
    // (the box given them from the store, its caret set on the next frame, and the author not in it since).
    let at = box && box.value === shown.text && !(mine && last!.pending) ? box.selectionEnd : mine ? last!.at : shown.text.length;
    at = Math.min(at, shown.text.length);
    return shown.mentions.find((m) => at > m.start && at < m.end)?.end ?? at;
  };
  /** Write into the message box as the author would, its caret left after the words: whether it could. */
  const dictatedEdit = (start: number, end: number, words: string): boolean => {
    const box = taRef.current;
    if (!box || !conversation || !dictationWritable()) return false;
    const edit = { start, end, shown: words, draft: words };
    const caretAt = start + words.length;
    dictationWriting.current = true;
    let native = false;
    try {
      native = document.activeElement === box && mentionBox.write(box, edit);
    } finally {
      dictationWriting.current = false;
    }
    if (!native) {
      // Out of the box's focus (or it could not take the edit so): the draft is changed, without a step of the box's
      // Undo, and once the box shows it, its caret goes after the words and it is sized to them.
      const now = selectChatDraft(getState());
      const shown = shownDraft(now).text;
      const next = editedDraft(now, shown.slice(0, start) + words + shown.slice(end), { known: edit }).draft;
      setChatDraft(conversation.id, next);
      const want = shownDraft(next).text;
      requestAnimationFrame(() => {
        const ta = taRef.current;
        const last = dictatedTo.current;
        if (!ta || !last || last.draft !== next) return;
        // Not if the author has clicked or typed in the box since: their caret is theirs.
        if (last.pending && ta.value === want) ta.setSelectionRange(caretAt, caretAt);
        last.pending = false;
        if (ta.value === want) sizeToFit(ta);
      });
    }
    dictatedTo.current = { draft: selectChatDraft(getState()), at: caretAt, pending: !native };
    return true;
  };
  dictationEdits.current = {
    write: (make) => {
      if (!dictationWritable()) return null;
      // The draft changed since dictation last wrote, by other means (replaced from a queued message, say): what it
      // wrote before can no longer be told from the rest, so none of it is scratched.
      if (dictatedTo.current && dictatedTo.current.draft !== selectChatDraft(getState())) dictation.edited();
      // The draft as it is now: the words just written may not have been shown yet.
      const shown = shownDraft(selectChatDraft(getState()));
      const at = dictationPoint(shown);
      const words = make(shown.text.slice(0, at), shown.text.slice(at));
      if (!words || !dictatedEdit(at, at, words)) return null;
      learner.dictated(conversation?.id ?? '', shown.text, shownDraft(selectChatDraft(getState())).text, {
        start: at,
        end: at,
        text: words
      });
      return { start: at, end: at + words.length, text: words };
    },
    before: () => {
      const shown = shownDraft(selectChatDraft(getState()));
      return shown.text.slice(0, dictationPoint(shown));
    },
    erase: (range) => {
      const now = selectChatDraft(getState());
      // Changed since dictation last wrote (by hand, or replaced whole): what it wrote can't be told from the rest.
      if (dictatedTo.current?.draft !== now) return false;
      const shown = shownDraft(now).text;
      if (shown.slice(range.start, range.end) !== range.text) return false;
      if (!dictatedEdit(range.start, range.end, '')) return false;
      learner.dictated(conversation?.id ?? '', shown, shownDraft(selectChatDraft(getState())).text, { ...range, text: '' });
      return true;
    },
    submit: () => {
      const from = conversation?.id;
      const words = selectChatDraft(getState());
      // Once the words just written are the composer's, and only the message as dictation left it, in the conversation
      // it was written in: anything changed meanwhile is the author's to send.
      setTimeout(() => {
        const now = getState();
        if (now.conversation?.id !== from || !now.aiOpen || selectChatDraft(now) !== words) return;
        dictationEdits.current?.submitNow();
      });
    },
    submitNow: () => {
      if (asking) return;
      // A spoken "send" sends a message: a command in the box (a snippet's text, say, #4537) runs only from the keyboard.
      if (slashCommand(selectChatDraft(getState())))
        return void toast('Saying “send” sends a message. To run the command, press Enter.', 'info');
      if (!configured) return void toast('Connect an AI provider to send your message.', 'info');
      submitComposer();
    }
  };
  // Interim words put away by a click come back with the next ones (and the next dictation's).
  if (interimHidden !== null && dictationState.partial !== interimHidden) setInterimHidden(null);
  /** What is being dictated, painted at the caret until its words are written (#4536). */
  const interim =
    !asking && dictationState.partial && dictationState.partial !== interimHidden
      ? (() => {
          const at = dictationPoint(mentionBox.shown);
          return { at, text: joinDictated(boxText.slice(0, at), dictationState.partial, boxText.slice(at)) };
        })()
      : null;
  // Opening another conversation, or picking up an unsent draft, waits for Clear history and a message being sent: it
  // is sent from this one (#5173).
  const switchBlocked = clearingHistory
    ? 'The conversation history is being cleared.'
    : sending
      ? 'Your message is still being sent. Switch conversations once it is.'
      : null;
  // Said to the store too, so the status bar's branch menu (#5406) waits for the same things.
  useEffect(() => {
    setState({ chatSwitchBlocked: switchBlocked });
    return () => setState({ chatSwitchBlocked: null });
  }, [switchBlocked]);
  const pickCommand = (row: SlashCommand | undefined) => {
    if (!row) return;
    completeCommand(row);
    dictation.cancel();
    runCommand(row.name);
  };

  return {
    runCommand,
    canFanOut,
    tryingPair,
    steerWhy,
    canSteer,
    followUpKeys,
    keyHint,
    submitComposer,
    interim,
    switchBlocked,
    pickCommand
  };
}

export type ComposerActions = ReturnType<typeof useComposerActions>;
