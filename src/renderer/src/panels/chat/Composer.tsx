import { ChevronDown, Clock, MessageCircleQuestionMark, Pencil, Shuffle } from 'lucide-react';
import { api, getState, setState, toast } from '../../store';
import { importAnswerImage, importIntoChat, isFileDrag } from '../../lib/chat-drop';
import { choosePageFolderIntoChat } from '../../lib/chat-page-folder';
import { isSiteExport } from '@shared/page-folder';
import { providerLabel } from '@shared/turn-model';
import { queueKeyLabel } from '../../lib/shortcut-keys';
import { Tooltip } from '../../components/Tooltip';
import { attachTextFilesToChat, readDroppedTextFiles, splitDrop } from '../../lib/chat-text-attach';
import { SlashMenu } from './SlashMenu';
import { MentionMenu } from './Mentions';
import type { OpenProject, ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';
import type { MessageBox } from './useMessageBox';
import type { ChatRecipient } from './useChatRecipient';
import type { MessageTarget } from './messageTarget';
import type { RunStripParts } from './runStripParts';
import type { ScopeChip } from './useScopeChip';
import type { ModelMenu } from './useModelMenu';
import type { BoxRequests } from './useBoxRequests';
import type { AnswersAndFiles } from './answersAndFiles';
import type { BoxMenus } from './useBoxMenus';
import type { ChatDelivery } from './useChatSend';
import type { ChatQueueActions } from './useChatQueue';
import type { ComposerActions } from './useComposerActions';
import { ComposerText } from './ComposerText';
import { ComposerAttachments } from './ComposerAttachments';
import { ComposerFoot } from './ComposerFoot';

/**
 * The message box and everything around it, which takes dropped files and puts the caret in the text wherever it is
 * pressed.
 */
export function Composer(chat: {
  snap: OpenProject;
  state: ChatState;
  model: ChatModelState;
  run: ChatRun;
  box: MessageBox;
  recipient: ChatRecipient;
  target: MessageTarget;
  strip: RunStripParts;
  scopeChip: ScopeChip;
  models: ModelMenu;
  requests: BoxRequests;
  files: AnswersAndFiles;
  menus: BoxMenus;
  delivery: ChatDelivery;
  followUps: ChatQueueActions;
  composer: ComposerActions;
}) {
  const {
    conversation,
    askOnly,
    askMode,
    taRef,
    fileOver,
    setFileOver,
    fileDepth,
    setDroppingCount,
    setMentionActive,
    mentionListId,
    setSlashActive,
    slashListId,
    scopeMenu,
    modeMenu,
    sendOnEnter,
    focusComposer
  } = chat.state;
  const { routed } = chat.model;
  const { asking } = chat.run;
  const { mentionBox, needsInstructions } = chat.box;
  const { next, headroomId } = chat.recipient;
  const { scope } = chat.target;
  const { scopeNow, scopeChoices, keepWhere, scopeTone, targetRowRef, whereShown, scopeName, openScopeMenu, openModeMenu } = chat.scopeChip;
  const { takesImage, takesNewImage, answerWithNewImage } = chat.files;
  const {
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
    chipKeys
  } = chat.menus;
  const { tryingPair, steerWhy, pickCommand } = chat.composer;

  return (
    // One box, written in first: the text, then one row of what goes with it. Answering, it is one row: the reply
    // and its Send. Anywhere in the box that is not a control puts the caret in the text.
    <div
      className={`composer${asking ? ' answering' : ''}${fileOver ? ' file-over' : ''}`}
      // Image files dropped here are imported into Assets and attached to this conversation's next message.
      onDragEnter={(e) => {
        // While a question waits, one image dropped here is its answer (#1968); a question about scope takes words.
        if (!isFileDrag([...e.dataTransfer.types]) || !conversation || (asking && !takesNewImage(asking))) return;
        e.preventDefault();
        fileDepth.current++;
        setFileOver(true);
      }}
      onDragOver={(e) => {
        if (!isFileDrag([...e.dataTransfer.types]) || !conversation) return;
        e.preventDefault();
        // A question about scope or where forms send takes words only: images go with the next message.
        const refuses = !!asking && !takesNewImage(asking);
        e.dataTransfer.dropEffect = refuses ? 'none' : 'copy';
        // A question that changed under the drag to one that takes words only ends the highlight.
        if (refuses && fileOver) {
          fileDepth.current = 0;
          setFileOver(false);
        } else if (!fileOver && !refuses) setFileOver(true);
      }}
      onDragLeave={(e) => {
        // Leaving the composer itself, whatever the drag carries, always ends its highlight.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          fileDepth.current = 0;
          return setFileOver(false);
        }
        if (!isFileDrag([...e.dataTransfer.types])) return;
        fileDepth.current = Math.max(0, fileDepth.current - 1);
        if (!fileDepth.current) setFileOver(false);
      }}
      onDrop={(e) => {
        if (!isFileDrag([...e.dataTransfer.types])) return;
        fileDepth.current = 0;
        setFileOver(false);
        // With no conversation, as its drag was, the drop is not the composer's: the window takes it (#4563).
        if (!conversation) return;
        e.preventDefault();
        if (asking && !takesNewImage(asking))
          return void toast(
            takesImage(asking)
              ? 'Answer with a library image or in words: an image from your computer can’t answer a collaborator’s question.'
              : 'Answer the question first. Files can go with your next message.',
            'info'
          );
        const droppedFiles = [...e.dataTransfer.files];
        const directory = [...e.dataTransfer.items].some((item) => item.webkitGetAsEntry?.()?.isDirectory);
        const folderOrExport = directory || (droppedFiles.length === 1 && isSiteExport(droppedFiles[0].name));
        if (folderOrExport && asking) return void toast('Answer the question first. Files can go with your next message.', 'info');
        // While a question waits, one image file dropped here answers it (#1968).
        if (asking) {
          const dropped = droppedFiles.map((f) => api.pathForFile(f)).filter(Boolean);
          return void (dropped.length && answerWithNewImage(asking, (target, still) => importAnswerImage(dropped, target, still)));
        }
        // The composer is focused for what was added only while it shows their message, and nothing else has focus.
        const refocus = (added: number, to: string | null) =>
          added &&
          to === getState().conversation?.id &&
          (document.activeElement === document.body || document.activeElement === taRef.current) &&
          focusComposer();
        if (folderOrExport) {
          if (droppedFiles.length !== 1) return void toast('Drop one folder at a time, on its own.', 'info');
          setDroppingCount((n) => n + 1);
          void choosePageFolderIntoChat(conversation.id, droppedFiles[0])
            .then(({ added, to }) => refocus(added, to))
            .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
          return;
        }
        // Text files are source copy for the AI to read (#1925): attached whole, never imported into Assets.
        const { texts, others } = splitDrop(droppedFiles);
        const paths = others.map((f) => api.pathForFile(f)).filter(Boolean);
        if (texts.length) {
          setDroppingCount((n) => n + 1);
          void attachTextFilesToChat(() => readDroppedTextFiles(texts), conversation.id)
            .then(({ added, to }) => refocus(added, to))
            .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
        }
        if (!paths.length) return;
        setDroppingCount((n) => n + 1);
        void importIntoChat(paths, conversation.id)
          .then(({ ids, to }) => refocus(ids.length, to))
          .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
      }}
      onMouseDown={(e) => {
        const t = e.target as HTMLElement;
        if (t === taRef.current || t.closest('button, a, input, textarea, [role="menu"], .mention-menu')) return;
        e.preventDefault();
        const ta = taRef.current;
        if (!ta) return;
        ta.focus();
        // A press beside or below the text lands at its end, where the next words go.
        if (document.activeElement === ta) ta.setSelectionRange(ta.value.length, ta.value.length);
      }}
    >
      {slashOpen && (
        <SlashMenu
          id={slashListId}
          rows={slashTyped}
          active={slashAt}
          optionId={slashOption}
          onHover={(i) => setSlashActive({ key: slashKey, i })}
          onPick={pickCommand}
        />
      )}
      {mentionOpen && mention && (
        <MentionMenu
          id={mentionListId}
          query={mention.query}
          rows={mentionRows}
          active={mentionAt}
          optionId={mentionOption}
          onHover={(i) => setMentionActive({ key: mentionKey, i })}
          onPick={(row) => pickMention(row)}
        />
      )}
      {/* What the next message does, and to what, before its words: Edit or Ask, then what it may change or is
          about. Both are the same quiet menu buttons in either mode. While a question waits, the composer only
          answers it, and both come back afterwards. */}
      {!asking && (
        <div className="composer-target" ref={targetRowRef}>
          {/* Edit or Ask, as one quiet menu button: the current mode is on it, the other one a click away. */}
          {askOnly ? (
            <span className="badge">
              <MessageCircleQuestionMark aria-hidden="true" /> Ask only
            </span>
          ) : (
            <Tooltip
              label="Change mode"
              state={
                askMode
                  ? 'Ask is a read-only question: the AI reads the site and changes nothing.'
                  : 'Edit: the AI makes the changes you describe.'
              }
            >
              <button
                type="button"
                className={`btn btn-sm btn-ghost composer-mode${askMode ? ' ask' : ''}`}
                aria-label={`What your next message does: ${askMode ? 'Ask, a read-only question' : 'Edit'}`}
                {...modeMenu.triggerProps()}
                onClick={(e) => openModeMenu(e.currentTarget)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                  e.preventDefault();
                  openModeMenu(e.currentTarget, e.key === 'ArrowUp');
                }}
              >
                {askMode ? <MessageCircleQuestionMark /> : <Pencil />}
                {askMode ? 'Ask' : 'Edit'}
                <ChevronDown className="caret" aria-hidden="true" />
              </button>
            </Tooltip>
          )}
          {scopeNow && (
            <>
              {scopeChoices.length > 1 ? (
                <Tooltip label={askMode ? 'Change what the question is about' : 'Change what the AI may change'} state={scopeNow.title}>
                  <button
                    type="button"
                    className={`chip scope-chip${scopeTone}${keepWhere}`}
                    aria-label={scopeName}
                    {...scopeMenu.triggerProps()}
                    onClick={(e) => openScopeMenu(e.currentTarget)}
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                      e.preventDefault();
                      openScopeMenu(e.currentTarget, e.key === 'ArrowUp');
                    }}
                  >
                    {scopeNow.icon}
                    <span className="scope-label ellipsis">{scopeNow.chip}</span>
                    {whereShown && <span className="scope-where ellipsis">{whereShown}</span>}
                    <ChevronDown className="caret" aria-hidden="true" />
                  </button>
                </Tooltip>
              ) : (
                <Tooltip state={scopeNow.title}>
                  <span
                    id={scope.empty && !askMode ? `${headroomId}-scope` : undefined}
                    className={`chip scope-chip${scopeTone}${keepWhere}`}
                  >
                    <span className="sr-only">{askMode ? 'Your question is about: ' : 'What the AI may change: '}</span>
                    {scopeNow.icon}
                    <span className="scope-label ellipsis">{scopeNow.chip}</span>
                    {whereShown && <span className="sr-only">, </span>}
                    {whereShown && <span className="scope-where ellipsis">{whereShown}</span>}
                  </span>
                </Tooltip>
              )}
            </>
          )}
        </div>
      )}
      {tryingPair && (
        <div className="composer-variation-note">
          <Shuffle aria-hidden="true" />
          <span id={`${headroomId}-variations`}>2 AI requests for 2 variations</span>
          <button
            type="button"
            className="link-btn"
            aria-label="Cancel variations"
            onClick={() => {
              setState({ chatVariations: null });
              focusComposer();
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {/* While a request runs here, a message it would not take (another target, the other mode, attachments) says so
          before it is sent, under the chips it differs by, rather than in a toast once it has been queued. It names
          the key that queues it too: at the column's usual width the foot's key hint has no room left to say it. */}
      {!asking && steerWhy && (
        <p className="composer-steer-why" id={`${headroomId}-steer-why`}>
          <Clock aria-hidden="true" />
          <span>
            Press {queueKeyLabel(api.platform, sendOnEnter)} to queue your message after this request. {steerWhy}
          </span>
        </p>
      )}
      {!asking && chipKeys && (
        <span id={`${headroomId}-chips`} className="sr-only">
          Alt+Down on a design token or component in the message opens its options.
        </span>
      )}
      {/* What Enter does, for a screen reader arriving in the box: the mode, the full reach and the model, as the
          rows around it show them. */}
      {!asking && (
        <span id={`${headroomId}-sends`} className="sr-only">
          {[
            askMode ? 'Ask, read only' : 'Edit',
            scopeName.replace(/^[^:]*: /, ''),
            next ? (routed ? 'Automatic routing' : next.id ? next.label : providerLabel(next.provider, next.localServer)) : ''
          ]
            .filter(Boolean)
            .join(', ')}
        </span>
      )}
      <ComposerText {...chat} />
      {needsInstructions && (
        <p className="composer-instructions" id={`${headroomId}-instructions`}>
          {askMode
            ? 'Add your question about the design.'
            : mentionBox.shown.mentions.length > 1
              ? 'Describe what to bring over from each chat.'
              : 'Describe what to bring over from this chat.'}
        </p>
      )}
      <ComposerAttachments {...chat} />
      <ComposerFoot {...chat} />
    </div>
  );
}
