import { getState, toast, setChatDraft } from '../../store';
import { lastSentText } from '../../lib/chatDrafts';
import { importPastedAnswerImage, importPastedIntoChat, pastedImageFiles } from '../../lib/chat-drop';
import { isImeComposing } from '../../lib/ime';
import { shownDraft } from '../../lib/chatMentions';
import { perfOn, perfWork } from '../../lib/perf';
import { Tooltip } from '../../components/Tooltip';
import { sizeToFit } from './layout';
import { MentionMarks } from './Mentions';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { MessageBox } from './useMessageBox';
import type { ChatRecipient } from './useChatRecipient';
import type { MessageTarget } from './messageTarget';
import type { RunStripParts } from './runStripParts';
import type { ScopeChip } from './useScopeChip';
import type { BoxRequests } from './useBoxRequests';
import type { AnswersAndFiles } from './answersAndFiles';
import type { BoxMenus } from './useBoxMenus';
import type { ComposerActions } from './useComposerActions';

/** The text of the message box, with its mentions painted behind it. */
export function ComposerText(chat: {
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  box: MessageBox;
  recipient: ChatRecipient;
  target: MessageTarget;
  strip: RunStripParts;
  scopeChip: ScopeChip;
  requests: BoxRequests;
  files: AnswersAndFiles;
  menus: BoxMenus;
  composer: ComposerActions;
}) {
  const {
    conversation,
    draft,
    chatVariations,
    askMode,
    taRef,
    setDroppingCount,
    setCaret,
    setBoxFocused,
    setMentionShut,
    setMentionActive,
    mentionListId,
    setSlashShut,
    setSlashActive,
    slashListId,
    sending,
    focusComposer
  } = chat.state;
  const { configured, msgs } = chat.model;
  const { runHere, waiting, asking, answeredAt } = chat.run;
  const {
    composerText,
    menuPrefix,
    setMenuPrefix,
    mentionBox,
    boxText,
    needsInstructions,
    dictationWriting,
    dictatedTo,
    setInterimHidden,
    dictation,
    learner,
    dictationState
  } = chat.box;
  const { headroomId } = chat.recipient;
  const { scope, headroom, privacyLead } = chat.target;
  const { askingHint } = chat.strip;
  const { scopeChoices } = chat.scopeChip;
  const { command, noteCaret } = chat.requests;
  const { takesImage, takesNewImage, answerWithNewImage } = chat.files;
  const {
    typedValue,
    typedIn,
    typed,
    mention,
    mentionRows,
    mentionOpen,
    mentionKey,
    mentionAt,
    mentionOption,
    pickMention,
    slashTyped,
    slashOpen,
    slashKey,
    slashAt,
    slashOption,
    openShortcut,
    completeCommand,
    chipKeys,
    openChip,
    peekChip
  } = chat.menus;
  const { tryingPair, steerWhy, canSteer, submitComposer, interim, pickCommand } = chat.composer;

  return (
    <div className="composer-field">
      {!asking && (mentionBox.shown.mentions.length > 0 || interim) && (
        <MentionMarks shown={mentionBox.shown} box={taRef} interim={interim} />
      )}
      <textarea
        ref={taRef}
        // Dictation's words still being spoken are painted by the layer behind, with the box's own around them.
        className={interim ? 'has-interim' : undefined}
        // A click in the box while interim words show puts them away until the next ones, so the words clicked
        // and selected are where the box has them.
        onPointerDown={() => {
          // A click sets the caret: dictation's own is not put back over it.
          if (dictatedTo.current) dictatedTo.current.pending = false;
          if (interim) setInterimHidden(dictationState.partial);
        }}
        value={boxText}
        // Emptied by the editor (a message sent, nothing typed yet), it holds no draft to undo: Cmd/Ctrl+Z and Edit → Undo
        // undo the project, such as the turn just sent (#2758). Emptied by the author's own edit, its Undo and Redo stay
        // with the text, so Redo after undoing a draft away brings the draft back rather than a project step.
        data-empty-history={
          composerText === '' && (typedValue.current !== '' || typedIn.current !== conversation?.id) ? 'project' : undefined
        }
        placeholder={
          asking
            ? 'Type your answer…'
            : waiting
              ? 'Waiting for the question…'
              : runHere
                ? canSteer
                  ? 'Steer now or queue a follow-up…'
                  : 'Queue a follow-up…'
                : // What it applies to is named on the chip above the text, so the prompt can simply ask.
                  askMode
                  ? 'What would you like to know?'
                  : chatVariations
                    ? 'What should each variation try?'
                    : 'What would you like to change?'
        }
        aria-label={asking ? 'Your answer' : 'Message'}
        aria-describedby={
          asking
            ? `ai-question-text${asking.question.widen ? ' ai-question-scope' : ''}${askingHint ? ' ai-question-hint' : ''}`
            : [
                `${headroomId}-sends`,
                tryingPair ? `${headroomId}-variations` : '',
                needsInstructions ? `${headroomId}-instructions` : '',
                steerWhy ? `${headroomId}-steer-why` : '',
                `${headroomId}-keys`,
                chipKeys ? `${headroomId}-chips` : '',
                headroom ? headroomId : '',
                scope.empty && !askMode && scopeChoices.length <= 1 ? `${headroomId}-scope` : '',
                msgs.length === 0 && privacyLead ? `${headroomId}-privacy` : ''
              ]
                .filter(Boolean)
                .join(' ')
        }
        rows={1}
        // The `@` menu (#1999) lists what can be named; the cursor stays in the text while its rows are chosen.
        aria-autocomplete={asking ? undefined : 'list'}
        aria-controls={slashOpen ? slashListId : mentionOpen && mentionRows.length ? mentionListId : undefined}
        aria-activedescendant={slashOpen ? slashOption(slashAt) : mentionOpen && mentionRows.length ? mentionOption(mentionAt) : undefined}
        onFocus={(e) => {
          setBoxFocused(true);
          setCaret(e.currentTarget.selectionStart === e.currentTarget.selectionEnd ? e.currentTarget.selectionStart : null);
          noteCaret(e.currentTarget);
        }}
        onBlur={(e) => {
          setBoxFocused(false);
          setMenuPrefix('');
          noteCaret(e.currentTarget);
        }}
        onSelect={(e) => {
          setCaret(e.currentTarget.selectionStart === e.currentTarget.selectionEnd ? e.currentTarget.selectionStart : null);
          noteCaret(e.currentTarget);
        }}
        // Until the project's conversation has loaded, there is no thread to write in.
        readOnly={!conversation}
        // Each keystroke timed with the render it sets off, while marks are on (scripts/perf: the chat scenario).
        onChange={(e) => {
          // What kind of edit it was: the box's own Undo and Redo bring back the mentions the text had.
          const input = (e.nativeEvent as Partial<InputEvent>).inputType;
          if (perfOn) perfWork('chat.keystroke', () => typed(e.target, input));
          else typed(e.target, input);
        }}
        // An image pasted here (a screenshot, a copied picture) is imported into Assets and attached, as a dropped
        // one is (#1410). Text pastes as it always has.
        onInput={(e) => {
          // An edit by hand: dictation's earlier words can no longer be told from the author's (#4536).
          if (!dictationWriting.current) dictation.edited();
          if (!asking) mentionBox.input(e);
        }}
        onCompositionStart={(e) => {
          // What an IME shows while composing is not yet typed: no correction is offered from it (#4537).
          learner.compose(true);
          if (!asking) mentionBox.compositionStart(e);
        }}
        onCompositionEnd={() => {
          mentionBox.compositionEnd();
          learner.compose(false);
        }}
        onCopy={(e) => !asking && mentionBox.copy(e, false)}
        onCut={(e) => !asking && mentionBox.copy(e, true)}
        onPaste={(e) => {
          const files = pastedImageFiles(e.clipboardData);
          if (!files.length && !asking) mentionBox.paste(e);
          if (!files.length || !conversation) return;
          e.preventDefault();
          if (asking && !takesNewImage(asking))
            return void toast(
              takesImage(asking)
                ? 'Answer with a library image or in words: an image from your computer can’t answer a collaborator’s question.'
                : 'Answer the question first. Images can go with your next message.',
              'info'
            );
          if (asking) return answerWithNewImage(asking, (target, still) => importPastedAnswerImage(files, target, still));
          setDroppingCount((n) => n + 1);
          void importPastedIntoChat(files, conversation.id)
            .then(
              ({ ids, to }) =>
                ids.length &&
                to === getState().conversation?.id &&
                (document.activeElement === document.body || document.activeElement === taRef.current) &&
                focusComposer()
            )
            .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
        }}
        onClick={(e) => {
          // A click on a token or component chip opens its popover (#4544): a plain click that left the caret in it.
          const ta = e.currentTarget;
          if (asking || e.button !== 0 || e.detail > 1 || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
          if (ta.selectionStart === ta.selectionEnd) openChip(ta.selectionStart, { x: e.clientX, y: e.clientY });
        }}
        onMouseMove={(e) => peekChip({ x: e.clientX, y: e.clientY })}
        onMouseLeave={() => peekChip(null)}
        aria-keyshortcuts={!asking && chipKeys ? 'Alt+ArrowDown' : undefined}
        onKeyDown={(e) => {
          // A key in the box is the author's: their caret, not dictation's, is where the next words go.
          if (dictatedTo.current) dictatedTo.current.pending = false;
          if (!asking) mentionBox.keyDown(e);
          if (menuPrefix && e.key === 'Escape' && !isImeComposing(e)) {
            e.preventDefault();
            e.stopPropagation();
            setMenuPrefix('');
            return;
          }
          // Alt+Down at a token or component chip opens its popover, as a click on it does (#4544).
          if (
            !asking &&
            e.key === 'ArrowDown' &&
            e.altKey &&
            !e.shiftKey &&
            !e.metaKey &&
            !e.ctrlKey &&
            !isImeComposing(e) &&
            e.currentTarget.selectionStart === e.currentTarget.selectionEnd &&
            openChip(e.currentTarget.selectionStart)
          ) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          // While the `/` menu is open (#4542): the arrows move through it, Enter runs the highlighted command, Tab
          // writes its name in, and Escape puts the menu away (and nothing else).
          if (slashOpen && !isImeComposing(e) && !e.altKey && !e.metaKey && !e.ctrlKey) {
            const row = slashTyped[slashAt];
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              if (conversation) setSlashShut({ conversationId: conversation.id, draft });
              return;
            }
            if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.shiftKey) {
              e.preventDefault();
              const n = slashTyped.length;
              setSlashActive({ key: slashKey, i: (slashAt + (e.key === 'ArrowDown' ? 1 : n - 1)) % n });
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (!e.repeat) pickCommand(row);
              return;
            }
            // A name already written in whole leaves Tab to move on from the box.
            if (e.key === 'Tab' && !e.shiftKey && row && draft !== row.text) {
              e.preventDefault();
              completeCommand(row);
              if (conversation) setSlashShut({ conversationId: conversation.id, draft: row.text });
              return;
            }
          }
          // While the `@` menu is open, its keys choose from it: the arrows move through its rows, Enter or Tab
          // writes in the highlighted one, and Escape puts it away (and nothing else) until another `@`.
          if (mentionOpen && mention && !isImeComposing(e) && !e.altKey && !e.metaKey && !e.ctrlKey) {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setMentionShut(mention.start);
              return;
            }
            if (mentionRows.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.shiftKey) {
              e.preventDefault();
              const last = mentionRows.length - 1;
              setMentionActive({
                key: mentionKey,
                i: e.key === 'ArrowDown' ? (mentionAt >= last ? 0 : mentionAt + 1) : mentionAt <= 0 ? last : mentionAt - 1
              });
              return;
            }
            if (mentionRows.length && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
              e.preventDefault();
              if (!e.repeat) pickMention(mentionRows[mentionAt]);
              return;
            }
          }
          // Escape stops dictating at once: what is still being said is never written, what was is kept (#4536).
          if (e.key === 'Escape' && dictation.active && !isImeComposing(e)) {
            e.preventDefault();
            e.stopPropagation();
            dictation.cancel();
            return;
          }
          // ArrowUp in an empty box brings back the last message sent in this conversation, to edit and send again
          // (#1410). Its images and target stay as the composer has them now.
          if (
            e.key === 'ArrowUp' &&
            !asking &&
            conversation &&
            !e.shiftKey &&
            !e.altKey &&
            !e.metaKey &&
            !e.ctrlKey &&
            !isImeComposing(e) &&
            e.currentTarget.value === ''
          ) {
            const last = lastSentText(conversation.messages);
            if (last === null) return;
            e.preventDefault();
            answeredAt.current = 0;
            setChatDraft(conversation.id, last);
            // The caret goes to the end of what came back, once the box shows it.
            const lastShown = shownDraft(last).text;
            requestAnimationFrame(() => {
              const ta = taRef.current;
              if (!ta || ta.value !== lastShown) return;
              ta.setSelectionRange(ta.value.length, ta.value.length);
              sizeToFit(ta);
            });
            return;
          }
          const sendOnEnter = getState().settings?.ai.sendOnEnter ?? true;
          if (
            e.key === 'Enter' &&
            !isImeComposing(e) &&
            (sendOnEnter ? !e.shiftKey : e.metaKey || e.ctrlKey) &&
            (configured || asking || command)
          ) {
            e.preventDefault();
            // A held-down Enter submits once; and the message that comes back after an answer is never sent
            // by an Enter meant for the answer.
            if (e.repeat) return;
            // An empty box sends nothing; a waiting question takes the text as its answer. While the request runs
            // here, Enter sends into it and ⌘ or Ctrl with Enter queues (#4540).
            submitComposer(e.metaKey || e.ctrlKey ? 'queue' : 'steer');
          }
        }}
      />
      {!boxText && conversation && configured && !asking && !waiting && !runHere && !sending && !dictation.active && (
        <div className="composer-shortcuts">
          <Tooltip label="Mention a page, section, conversation or other item">
            <button type="button" aria-haspopup="listbox" onClick={() => openShortcut('@')}>
              @ Mention
            </button>
          </Tooltip>
          <Tooltip label="Find, copy, branch or compare chats">
            <button type="button" aria-haspopup="listbox" onClick={() => openShortcut('/')}>
              / Commands
            </button>
          </Tooltip>
        </div>
      )}
    </div>
  );
}
