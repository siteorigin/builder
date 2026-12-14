import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  Camera,
  ChevronDown,
  CircleAlert,
  CircleHelp,
  Clock,
  Columns3,
  Component,
  Cpu,
  FileText,
  GitBranch,
  Globe,
  ImagePlus,
  Info,
  KeyRound,
  LayoutTemplate,
  MessageCircleQuestionMark,
  MousePointerClick,
  PanelBottom,
  PanelTop,
  Paperclip,
  Pencil,
  Plus,
  Settings2,
  Shuffle,
  Sparkles,
  Square,
  TriangleAlert
} from 'lucide-react';
import {
  choiceDescription,
  codeModeOff,
  turnQuestions,
  grantsWider,
  type BranchDirectionsResult,
  type ChatContext,
  type ChatEditScope,
  type ChatImageRef,
  type ChatMessage,
  type ConversationSummary,
  type ProviderId,
  type SteerResult
} from '@shared/api';
import { NEW_CONVERSATION, storedTitle } from '@shared/conversations';
import { arrange, cycleFrom } from '@shared/conversation-organization';
import { turnState } from '@shared/turns';
import { type ProjectState } from '@shared/types';
import { refLabel } from '@shared/model';
import { readStartupBrief } from '@shared/startup-brief';
import { setAiFeatures } from '../lib/ai-switch';
import {
  api,
  canvasTarget,
  getState,
  layoutChange,
  refreshProviders,
  saveLocal,
  saveSettings,
  sendPicksAhead,
  setState,
  noteUnread,
  shownRun,
  trackedRun as runTracked,
  toast,
  useStore,
  confirmDialog,
  carryChatDraft,
  selectChatDraft,
  selectChatImages,
  setChatDraft,
  openThread,
  afterEditsOpen,
  EditsNotSaved,
  openConversationAfterEdits,
  navigationMark,
  openRunThread,
  QUEUE_STOPPED,
  replaceThread,
  stopAiRun,
  stoppedRun,
  toastWithId,
  dismissToast,
  errorText,
  siteHeldHere,
  switchingHere,
  switchingIn,
  variationsArmed
} from '../store';
import {
  afterSendMessage,
  afterSendScreenshots,
  afterSendTextFiles,
  attachableRef,
  attachImage,
  draftFor,
  hasChatDraft,
  imagesFor,
  MAX_CHAT_IMAGES,
  lastSentText,
  screenshotsFor,
  textFilesFor,
  withDraft,
  withImages,
  withScreenshots,
  withTextFiles
} from '../lib/chatDrafts';
import { CAPTURING, isCapturingScreenshot, startRegionCapture } from '../lib/canvas-capture';
import { pinsSent, pinsStillAsSent, withoutCrops } from '../lib/comment-pins';
import { ScreenshotChips } from '../components/ScreenshotChips';
import {
  importAnswerImage,
  chooseImagesIntoChat,
  importIntoChat,
  importPastedAnswerImage,
  importPastedIntoChat,
  isFileDrag,
  pastedImageFiles,
  retargetDrops
} from '../lib/chat-drop';
import {
  chatNotice,
  modelLines,
  nextRecipient,
  recipientText,
  sameRecipient,
  switchNoticeText,
  turnRecipient,
  type NextRecipient
} from '../lib/chatRecipient';
import { localStudentName, studentModel } from '@shared/ai-students';
import { spokenText } from '../lib/spoken-text';
import { fullModelId, providerLabel, remoteServerHost, turnModelText } from '@shared/turn-model';
import { SITEORIGIN_AI_DISCLOSURE, SITEORIGIN_AI_LIMITS, SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { localServerKey } from '@shared/local';
import { modelPickerRows, type LocalListing, type ModelPickerRow } from '../lib/modelPicker';
import {
  chatAi,
  chatModelFor,
  deviceChat,
  defaultChatModel,
  defaultPatch,
  pickFor,
  ROUTED_CHAT,
  sameChatModel,
  storedPick,
  storePick,
  type ChatModel
} from '../lib/chatModel';
import { newId } from '@shared/ids';
import {
  changeQueue,
  dispatched,
  enqueue,
  pauseQueue,
  queuedContext,
  queueFor,
  queuedStep,
  queuedTarget,
  routingFrontier,
  sameDestination,
  steerRefusal,
  updateQueued,
  type ChatQueue,
  type ConversationQueue,
  type QueuedMessage
} from '../lib/chatQueue';
import { componentReachText } from '../lib/component-reach';
import {
  chatContextFor,
  codeDesign,
  composerScope,
  draftTarget,
  editScope,
  layoutName,
  seoChatView,
  seoViewName,
  targetKey,
  grantedScope,
  starterScope,
  untouchedSite,
  withGrant
} from '../lib/chatTarget';
import { CHAT_FOCUS_WAIT_MS, chatFocusStep, draftFirstResets } from '../lib/page-start';
import { chatSuggestions, workspaceStarters, type FormDestination } from '@shared/chatSuggestions';
import { AI_ATTACHMENT_FACTS } from '../lib/ai-privacy';
import { useSeoReport } from '../lib/seo-report-cache';
import { continuesLowerTier, routeFacts } from '@shared/chat-route';
import { useBundledModel } from '../lib/bundled-model';
import { isRemoteShell } from '../lib/remote-session';
import {
  automaticMeter,
  deviceMeter,
  estimatedContext,
  headroomWarning,
  meterWindow,
  replayedWords,
  smallToolsCover
} from '../lib/chatHeadroom';
import { compactionPoint, readCompactions } from '@shared/earlier-summary';
import type { AutoCompactThreshold } from '@shared/context-usage';
import { CompactionMarker, ContextMeter } from './chat/ContextMeter';
import { closeDesignVariations, groupName, handOffToParent, liveGroup, openDesignVariations } from '../lib/actions';
import { designVariationsShown, familyMembers, hasBranches } from '../lib/design-variations';
import { ConversationSwitcher, LineageBar, useConversationList, type HandOffSubject } from './chat/ConversationSwitcher';
import { TurnForkContext, useForkPoints, type TurnForks } from './chat/TurnFork';
import { TurnDirectionsContext, type TurnDirections } from './chat/DesignDirections';
import { directionBranches, directionKey } from '../lib/design-directions';
import { storedDirections } from '@shared/design-directions';
import { settledReplies } from '@shared/conversation-fork';
import { listedCollection, postShown } from '../lib/posts';
import { previewAddress } from '../lib/preview-place';
import { entryNounLower, isReadOnlyCollection, nothingOpenStep } from '@shared/content';
import { activeWorkspace } from '../lib/workspace';
import { seoDocument } from '../lib/seo-view';
import { saveOpenPost } from '../lib/post-draft';
import { continueContext, resumableId, retryableId, reviewEntryId, undoableId as undoableTurn } from '../lib/result';
import { SAYS_DEVELOPER_MODE } from '@pipeline/developer-mode';
import {
  chatBusy,
  clearRefusal,
  composerAction,
  imageLabels,
  offeredImages,
  questionHint,
  waitingQuestion,
  type WaitingQuestion
} from '../lib/chatQuestions';
import { isImeComposing } from '../lib/ime';
import { composerKeyHint, queueKeyLabel } from '../lib/shortcut-keys';
import { afterSendCopy, attachedCopyFor, withAttachedCopy } from '../lib/chatCopiedComponent';
import { componentCopyHere, confirmedComponentCopy } from '../lib/clipboard';
import {
  TOKEN_GROUP_NAMES,
  attachEdit,
  attachmentWords,
  chipOpens,
  componentDetails,
  draftOffset,
  editedDraft,
  insertMention,
  mentionAtCaret,
  mentionMenuShows,
  mentionOptions,
  mentionQuery,
  onlyChatReferences,
  shownDraft,
  shownOffset,
  swapMentionEdit,
  tokenSiblings,
  type ChipEdit,
  type MentionOption,
  type MentionQuery,
  type ShownMention
} from '../lib/chatMentions';
import { ChipList, ChipValue, CodePreview, type ChipAnchor, type ChipRow } from './chat/ChipPopover';
import { MAX_MENTIONS, messageMentions } from '@shared/chat-mentions';
import { requestRoutingReview } from '../lib/formRoutingReview';
import { perfOn, perfWork } from '../lib/perf';
import { DisclosureMark, openDialogs, Spinner, useMenu, type MenuItem } from '../components/ui';
import { CODE_DRAFT_TOO_LONG, codeDraftTooLong, codeInsertSpacing } from '../lib/chatCode';
import { CODE_FOCUS_WAIT_MS } from '../lib/chatCodeHandoff';
import { Tooltip } from '../components/Tooltip';
import {
  AttachCopyOffer,
  CopiedComponentChip,
  ImageChips,
  StartupBriefChip,
  ImageChoices,
  MissingImageChoices,
  TextFileChips
} from '../components/ChatImages';
import { QuestionChoice } from '../components/QuestionChoice';
import { attachTextFilesToChat, readDroppedTextFiles, splitDrop } from '../lib/chat-text-attach';
import { useRoutingReviewShown } from '../components/FormRoutingHost';
import { afterOrganizing, ConversationsModal, type ConversationListing } from './Conversations';
import { queuedLabel } from '../lib/conversations';
import { clearHistoryDetails, designsLost } from '../lib/conversation-edits';
import {
  type TurnActions,
  requestBefore,
  PHASE,
  outcome,
  checkCounts,
  summaryOf,
  currentStep,
  StripParts,
  previousUser
} from './chat/turn';
import { sizeToFit, FOLLOW_PX, reducedMotion, markScrolled, measureQuestion, RevealContext, FindContext, type Reveal } from './chat/layout';
import { TranscriptFindBar, isFindKey, useTranscriptFind } from './chat/TranscriptFind';
import { SlashMenu } from './chat/SlashMenu';
import { ChatGuideDialog } from './chat/ChatGuide';
import { slashArgument, slashCommand, slashMatches, type SlashCommand, type SlashCommandName } from '../lib/slashCommands';
import { transcriptMarkdown, transcriptMatcher } from './chat/transcript';
import { widenNote, scopeOf, openFrom, boundaryOf, selectsPart, reachesSite, readOnlyAbout, editPrompt } from './chat/scope';
import { ATTACHING_COPY, attachingCopyEnded, attachingCopyStarted, isAttachingCopy, putBackRequest } from './chat/putBack';
import { useDraftTarget } from './chat/useDraftTarget';
import { UserMessage, AssistantMessage } from './chat/Messages';
import { DeveloperModeOffer, offersDeveloperRetry } from './chat/TurnParts';
import { MentionedText, MentionMarks, MentionMenu, OpenConversationContext, useMentionBox } from './chat/Mentions';
import { DictationBar, DictationButton, useDictationState } from './chat/Dictation';
import { ComposerDictation, type DictatedRange } from '../lib/dictation/composer';
import { joinDictated } from '../lib/dictation/commands';
import { startDictation } from '../lib/dictation/session';
import { CorrectionLearner } from '../lib/dictation/learning';
import { correctionKnown, dictationNow, saveCorrection } from '../lib/dictation/words';
import { DEFAULT_DICTATION_SETTINGS } from '@shared/dictation';
import { CONTENT_MODE_UNLOCK, contentModeOn } from '@shared/content-mode';
import { formDestinationLookup } from '@engine/form-destinations';
import './Chat.css';

/** Where a project's contact forms send, for the starters in Content mode (#5244): read once per project state. */
const formDestinations = new WeakMap<ProjectState, FormDestination>();
function startersFormDestination(state: ProjectState): FormDestination | undefined {
  if (!contentModeOn(state)) return undefined;
  let lookup = formDestinations.get(state);
  if (!lookup) formDestinations.set(state, (lookup = formDestinationLookup(state)));
  return lookup;
}

export { Md } from './chat/Markdown';
export { PHASE, StripParts, outcome } from './chat/turn';
export { openFrom, scopeOf, selectsPart, boundaryOf, widenNoteFor } from './chat/scope';
export { measureQuestion, markScrolled, FOLLOW_PX, sizeToFit } from './chat/layout';
export { Locations, openLocation, openChange } from './chat/Locations';

/** Said when a starter widens what the AI may change, so the change of scope is heard as well as seen. */
/** How long after the reader's own wheel, key or focus a move of the log is still theirs, as the scroll it started plays out. */
const READER_MS = 500;
/** The keys that scroll the log when it, or a control in it, has focus. */
const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '];
const WIDENED_SAY = 'What the AI may change is now the whole site, for this message.';

/** A record without one key, the same record when it has none. */
function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!Object.hasOwn(record, key)) return record;
  const { [key]: _gone, ...rest } = record;
  return rest;
}

/** Some request is admitted, going or waiting its turn: clearing the history waits for every one. */
const aiAdmitted = () => {
  const s = getState();
  return !!s.runStatus || Object.keys(s.aiRuns ?? {}).length > 0;
};

const watchNetwork = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
};
const ignoreNetwork = () => () => {};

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

export function Chat() {
  const conversation = useStore((s) => s.conversation);
  // The request running in this thread: what the panel shows, stops and answers. A request in another thread holds
  // the app all the same (nothing is sent meanwhile), and is shown there.
  const runStatus = useStore((s) => shownRun(s)?.status ?? null);
  const activeRunId = useStore((s) => shownRun(s)?.runId ?? null);
  const busy = useStore((s) => !!s.runStatus);
  // The request as it runs, whichever thread it is in: one in another thread is shown, stopped and answered from
  // here too, each of which goes back to that thread (#1125).
  const appRunId = useStore((s) => s.activeRunId);
  const appRunStatus = useStore((s) => s.runStatus);
  // A request in another thread waiting for the author's answer (#5169): a question beside the edit holding the app may
  // be one. The strip for another thread's request shows it first, so no question waits unseen, and its status line
  // says so to a screen reader as it changes, as it does for the request holding the app.
  const asksElsewhere = useStore(
    (s) =>
      Object.values(s.aiRuns ?? {}).find(
        (r) => r.status === 'awaiting-input' && r.conversationId && r.conversationId !== s.conversation?.id
      )?.runId ?? null
  );
  const asksRun = useStore((s) => (asksElsewhere ? s.aiRuns?.[asksElsewhere] : undefined));
  // Every request in another thread waiting for an answer, so each new question is said, not only the one shown.
  const asksElsewhereAll = useStore((s) =>
    Object.values(s.aiRuns ?? {})
      .filter((r) => r.status === 'awaiting-input' && r.conversationId && r.conversationId !== s.conversation?.id)
      .map((r) => r.runId)
      .sort()
      .join(' ')
  );
  const anyRunStatus = asksRun?.status ?? appRunStatus;
  // Capturing a client review edition, as the request that strip stops is.
  const appCapturing = useStore((s) => s.runCapturing);
  const elsewhereCapturing = asksRun ? !!asksRun.capturing : appCapturing;
  const appRunMode = useStore((s) => s.runMode);
  const anyRunMode = asksRun?.mode ?? appRunMode;
  const appRunThread = useStore((s) => s.runConversationId);
  const runThreadId = asksRun?.conversationId ?? appRunThread;
  const anyRunId = asksRun?.runId ?? appRunId;
  // Each conversation keeps its own unsent message.
  const draft = useStore(selectChatDraft);
  // ...and the library images attached to it, by asset ID.
  const images = useStore(selectChatImages);
  // ...and the text files attached to it as source copy (#1925), whole.
  const textFiles = useStore((s) => textFilesFor(s.chatTextFiles, s.conversation?.id));
  // Canvas screenshots attached to the message (#4538): what each shows; their pictures are in the chat folder.
  const shots = useStore((s) => screenshotsFor(s.chatScreenshots, s.conversation?.id));
  // The copied component attached to the message (#3476), and the one Copy component holds, which the composer offers.
  const attachedCopy = useStore((s) => attachedCopyFor(s.chatCopiedComponent, s.conversation?.id));
  const hasDraft = useStore((s) => !!s.conversation && hasChatDraft(s, s.conversation.id));
  const offerCopyId = useStore((s) => componentCopyHere(s)?.definitionId ?? null);
  const offerCopyLabel = useStore((s) => componentCopyHere(s)?.label ?? '');
  const selection = useStore((s) => s.selection);
  // The layers selected together with it in Layers (#2064): the next message limited to the selection is about them all.
  const layerSet = useStore((s) => s.layerSet);
  const pageId = useStore((s) => s.pageId);
  const definitionMode = useStore((s) => s.definitionMode);
  const templateMode = useStore((s) => s.templateMode);
  // The post the Posts workspace shows, written or previewed: the next message is about it, not the page under it.
  const openPostRef = useStore((s) => s.post);
  /** The collection the Content list shows, whose entry a change from the writer with nothing open waits for. */
  const listed = useStore((s) => s.contentCollection);
  const centre = useStore((s) => s.workspace);
  const postView = useStore((s) => s.postView);
  const editorMode = useStore((s) => s.mode);
  const postPreviewAt = useStore((s) => s.postPreviewAt);
  const previewAt = useStore(previewAddress);
  // The document the SEO view has chosen: while the view covers the canvas, the next message is about it (#700).
  const seoSubject = useStore((s) => s.seoSubject);
  const snap = useStore((s) => s.snapshot);
  const viewport = useStore((s) => s.viewport);
  const ctxChosen = useStore((s) => s.chatContextEnabled);
  const siteGrants = useStore((s) => s.chatSiteGrants);
  const targetSite = useStore((s) => s.chatTargetSite);
  const setAside = useStore((s) => s.chatSetAside);
  const chatMode = useStore((s) => s.chatMode);
  /** The composer's message goes as Try variations (#5176), as asked from a selection's Try variations…. */
  const chatVariations = useStore(variationsArmed);
  const variationsMenu = useMenu();
  const runMode = useStore((s) => shownRun(s)?.mode ?? null);
  // Another copy of SiteOrigin Studio holds the project: the agent can read it for a question. Other read-only
  // openings (for example a missing theme) can't accept requests at all. Existing chats can still be read.
  const askOnly = !!snap?.readOnly?.canUnlock;
  const requestsUnavailable = !!snap?.readOnly && !askOnly;
  const askMode = askOnly || chatMode === 'ask';
  const providers = useStore((s) => s.providers);
  const settings = useStore((s) => s.settings);
  const chatFocus = useStore((s) => s.chatFocus);
  const chatCodeAdd = useStore((s) => s.chatCodeAdd);
  const chatCodeFocus = useStore((s) => s.chatCodeFocus);
  const aiOpen = useStore((s) => s.aiOpen);
  // A question written here stays a question if the project is unlocked before it is sent.
  useEffect(() => {
    if (aiOpen && askOnly && chatMode !== 'ask') setState({ chatMode: 'ask' });
  }, [aiOpen, askOnly, chatMode]);
  // Write with AI before an AI provider is connected: the box still takes the page's copy, which waits there as the
  // conversation's draft and is sent once a provider is connected.
  const [draftBox, setDraftBox] = useState<'handoff' | 'manual' | null>(null);
  const draftFirst = draftBox !== null;
  const draftButton = useRef<HTMLButtonElement>(null);
  // What happens to files and images, folded under the empty conversation's privacy line.
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const privacyId = useId();
  const logRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  // Image files dragged over the composer from the desktop: it shows it takes them (#679), and how many drops are still
  // being added, which the next message waits for.
  const [fileOver, setFileOver] = useState(false);
  const fileDepth = useRef(0);
  const [droppingCount, setDroppingCount] = useState(0);
  const dropping = droppingCount > 0;
  // The `@` menu (#1999): where the caret is in the message, whether the box has focus, the `@` whose menu Escape put
  // away, and the row highlighted for the query it was highlighted in.
  const [caret, setCaret] = useState<number | null>(null);
  const [boxFocused, setBoxFocused] = useState(false);
  const [mentionShut, setMentionShut] = useState<number | null>(null);
  const [mentionActive, setMentionActive] = useState<{ key: string; i: number }>({ key: '', i: 0 });
  const mentionListId = useId();
  // The `/` menu (#4542): where it was put away with Escape or Tab, and the row it is on.
  const [slashShut, setSlashShut] = useState<{ conversationId: string; draft: string } | null>(null);
  const [slashActive, setSlashActive] = useState<{ key: string; i: number }>({ key: '', i: 0 });
  const slashListId = useId();
  const [guideOpen, setGuideOpen] = useState(false);
  const openChats = useRef<(() => void) | null>(null);
  // A drag that ends anywhere (dropped elsewhere, or cancelled) leaves the composer unhighlighted.
  useEffect(() => {
    const done = () => {
      fileDepth.current = 0;
      setFileOver(false);
    };
    window.addEventListener('drop', done);
    window.addEventListener('dragend', done);
    return () => {
      window.removeEventListener('drop', done);
      window.removeEventListener('dragend', done);
    };
  }, []);
  // Whether the log follows its end (#4188). Only the reader leaves it, by scrolling up, however little: output arriving,
  // a strip or card taking height, a turn growing or shrinking, all change the log without the reader, and the end stays
  // followed through them. It is followed again once the reader is back near the end, or sends, or jumps there.
  const following = useRef(true);
  // Where the log was last seen or put, which says how it has moved since.
  const lastTop = useRef(0);
  // When the reader last scrolled the log by wheel or key, or moved keyboard focus into it, and whether they hold the
  // pointer down on it now (its scrollbar, a selection). A move up found right after a change to the log, with none of
  // these, is the layout's (a turn above it shrank), not theirs.
  const readerAt = useRef(-Infinity);
  const dragging = useRef(false);
  // A smooth Jump to latest on its way down, which lands by itself.
  const jumping = useRef(false);
  // The details the reader last opened in a turn, kept in view as the log changes around them until the reader scrolls,
  // closes them, sends or jumps.
  const opened = useRef<{ trigger: HTMLElement; revealed: Element } | null>(null);
  // A message the author sent, shown once it arrives: its conversation, how many messages that had before, and its text.
  const sent = useRef<{ id: string; count: number; text: string } | null>(null);
  // A drag on the log (its scrollbar, a selection) ends wherever the pointer is let go.
  useEffect(() => {
    const done = () => {
      dragging.current = false;
    };
    for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, done);
    return () => {
      for (const type of ['pointerup', 'pointercancel', 'blur']) window.removeEventListener(type, done);
    };
  }, []);
  // Each message renders again only when its own props change (they are memoized), so the handlers it is given keep
  // their identity across renders and call Chat's latest ones (kept here after every commit, before anything can be
  // pressed). Continue and Try again carry on from the request before the turn, as it is when they are pressed.
  const turnActions = useRef<TurnActions | null>(null);
  const onUndoTurn = useCallback((runId: string) => void turnActions.current?.undoTurn(runId), []);
  const onReviewTurn = useCallback((entryId: string, items?: string[]) => turnActions.current?.reviewTurn(entryId, items), []);
  const onContinueTurn = useCallback(
    (id: string) =>
      turnActions.current?.continueRequest(
        requestBefore(turnActions.current.msgs, id),
        turnActions.current.msgs.find((m) => m.id === id)
      ),
    []
  );
  const onRetryTurn = useCallback((id: string) => turnActions.current?.retryRequest(requestBefore(turnActions.current.msgs, id)), []);
  // Scrolled back far enough that the latest turn is out of sight: offer the way back.
  const [away, setAway] = useState(false);
  const frozenScope = useRef<{ run: string | null; text: string; from: string }>({ run: null, text: '', from: '' });
  const attachMenu = useMenu();
  const scopeMenu = useMenu();
  const modeMenu = useMenu();
  const modelMenu = useMenu();
  const [sending, setSending] = useState(false);
  // A model chosen in the composer is saved before the next message can go: sent sooner, it would still name the model
  // before, and the main process would refuse it as moved (#954).
  const switching = useStore((s) => s.settingsSaving > 0);
  const sendOnEnter = useStore((s) => s.settings?.ai.sendOnEnter ?? true);
  const [localListing, setLocalListing] = useState<LocalListing>({ state: 'loading' });
  const listingSeq = useRef(0);
  const [announce, setAnnounce] = useState('');
  // A question waiting in another thread (#5169), said in a live region of its own: nothing the chat says meanwhile
  // takes its place, and it is heard wherever focus is, the chat shown or not.
  const [elsewhereNote, setElsewhereNote] = useState('');
  const notedElsewhere = useRef(0);
  // Every announcement is keyed by its run (and question), so each is said once and none replaces a later one.
  const announced = useRef(new Set<string>());
  const sayOnce = (key: string, text: string) => {
    if (announced.current.has(key)) return;
    announced.current.add(key);
    setAnnounce(text);
  };
  const trackedRun = useRef<string | null>(null);
  const shownConversation = useRef<string | null>(null);
  const history = useStore((s) => s.snapshot?.history);

  // This conversation's own model (#3393): the one picked from its menu, else the one its turns went to, else the
  // default model from Settings. Everything below that works out where a message goes reads it, never the default.
  // This conversation's pick: one made this session, else one kept from before (read once per conversation, since the
  // store's selector must return the same object each time it is asked).
  const sessionPick = useStore((s) => (s.conversation ? s.chatModels[s.conversation.id] : undefined));
  const conversationKey = conversation?.id;
  const keptPick = useMemo(() => (conversationKey ? storedPick(conversationKey) : null), [conversationKey]);
  const picked = sessionPick ?? keptPick ?? undefined;
  const chatModel = settings ? chatModelFor(settings.ai, providers, conversation?.messages, picked) : null;
  /** This chat routes automatically (#3866): each request goes to the tier that suits it, so no one model is named. */
  const routed = !!chatModel?.routed;
  const pinned = chatModel?.onDevice;
  const ownEditor = useStore((s) => !isRemoteShell(s));
  const predictRecipient = routed && ownEditor;
  const [loaded] = useBundledModel(ownEditor && (routed || !!pinned || (aiOpen && !!settings?.ai.enabled)));
  const device = ownEditor && loaded.state === 'ready' ? loaded.target : undefined;
  const waitingForDevice =
    pinned && pinned !== device ? `${localStudentName(pinned)} isn’t loaded. Wait for it or choose another model.` : null;
  const offline = useSyncExternalStore(
    predictRecipient ? watchNetwork : ignoreNetwork,
    () => predictRecipient && navigator.onLine === false,
    () => false
  );
  /** The paid model routing could send this chat's next message to, which a queued message holds for if it changes. */
  const paidFrontier = settings ? routingFrontier(settings.ai, providers) : null;
  const defaultModel = settings ? defaultChatModel(settings.ai) : null;
  const chatSettings = useMemo(
    () => (settings && chatModel ? chatAi(settings.ai, chatModel) : undefined),
    [settings, chatModel?.provider, chatModel?.id, pinned]
  );
  const provider = pinned ? undefined : providers.find((p) => p.id === chatSettings?.provider);
  const configured = pinned ? pinned === device : !!provider?.configured;
  /**
   * A local address is available to try. Only a successful check makes it a connected alternative, and the free
   * SiteOrigin tier, offered to everyone, counts only once it has answered (#3865): until then it is offered itself.
   */
  const anyConnected =
    !!device || providers.some((p) => p.configured && (p.id === 'local' ? p.check?.ok : p.id === 'siteorigin' ? p.serviceCheck?.ok : true));
  const freeTier = providers.find((p) => p.id === 'siteorigin');
  // The local server or model failed the last time anything asked it: Chat says so instead of offering starters.
  const notReady = configured && provider?.id === 'local' && provider.check && !provider.check.ok ? provider.check : null;
  const msgs = conversation?.messages ?? [];
  // Find in this conversation (#4541): its words stay while the bar is closed, and are searched again when it reopens.
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const findInput = useRef<HTMLInputElement>(null);
  const chatRoot = useRef<HTMLDivElement>(null);
  /** Where focus was when Find opened, given back when it closes. */
  const findReturn = useRef<HTMLElement | null>(null);
  const findMatch = useMemo(() => (findOpen ? transcriptMatcher(findQuery) : null), [findOpen, findQuery]);
  // Find taking the reader to a match is the reader's own scrolling: the log stops following its end and stays there.
  const findHits = useTranscriptFind(logRef, findMatch, conversation?.id, () => {
    following.current = false;
    jumping.current = false;
    opened.current = null;
  });
  // Another conversation starts without Find.
  useEffect(() => setFindOpen(false), [conversation?.id]);
  const openFind = () => {
    if (!findOpen) findReturn.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInput.current?.focus();
      findInput.current?.select();
    });
  };
  const closeFind = () => {
    setFindOpen(false);
    const back = findReturn.current;
    findReturn.current = null;
    // Once the disclosures Find held open have folded again: what focus was on may have gone with them.
    requestAnimationFrame(() => {
      if (back?.isConnected && back.offsetParent) back.focus();
      if (!back || document.activeElement !== back) logRef.current?.focus();
    });
  };
  /**
   * Cmd/Ctrl+F with focus anywhere in the AI column (its heading and notes too) finds in the conversation;
   * Shift+Cmd/Ctrl+F stays Find and replace. Heard on the column itself, before the editor's own shortcuts (Edit with AI
   * can be bound to it), which never see it.
   */
  const findKey = useRef<(e: KeyboardEvent) => void>(() => {});
  findKey.current = (e) => {
    if (!isFindKey(e, api.platform === 'darwin') || e.defaultPrevented || e.isComposing || !conversation || !msgs.length) return;
    e.preventDefault();
    e.stopPropagation();
    openFind();
  };
  useEffect(() => {
    const at = chatRoot.current?.closest<HTMLElement>('#editor-ai') ?? chatRoot.current;
    if (!at) return;
    const onKey = (e: KeyboardEvent) => findKey.current(e);
    at.addEventListener('keydown', onKey);
    return () => at.removeEventListener('keydown', onKey);
  }, []);
  /**
   * Ctrl+Tab and Ctrl+Shift+Tab with focus anywhere in the AI column open the next or previous conversation in the order
   * the conversation switcher lists them (#4546, #5430): each section, then the rest, pinned ones first, archived ones
   * passed over.
   * Pressed again before it shows, it goes on from the one asked for.
   */
  // Presses run one after another, each once the conversation the one before opened shows, so each steps from the
  // conversation on screen. One that any other move (New conversation, a pick from the menu) came after is dropped.
  const cycles = useRef<Promise<void>>(Promise.resolve());
  // How many moves between conversations there had been once this shortcut's last move began.
  const ownMove = useRef(-1);
  // Whether a message is on its way, as of the last render: a press waiting its turn reads it when that comes.
  const sendingNow = useRef(sending);
  sendingNow.current = sending;
  // A conversation the shortcut opens is on its way: a message sent now would go to the one being left.
  const cycleOpening = useRef(false);
  const cycleKey = useRef<(e: KeyboardEvent) => void>(() => {});
  cycleKey.current = (e) => {
    if (e.key !== 'Tab' || !e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    const key = getState().snapshot?.workspaceKey;
    // A message on its way to main goes to the conversation it was written in: no switch meanwhile.
    if (clearingHistory || sending || !conversation || !key) return;
    const delta = e.shiftKey ? -1 : 1;
    const asked = document.activeElement;
    const mark = navigationMark();
    cycles.current = cycles.current.then(async () => {
      const moved = () => navigationMark() !== mark && navigationMark() !== ownMove.current;
      if (moved()) return;
      // After any pin, archive or move a closed manager is still saving: the order is the one it left.
      await afterOrganizing();
      const listed = await api.ai.conversations().catch((err: Error) => {
        if (getState().snapshot?.workspaceKey === key) toast(errorText(err) || 'Could not list the earlier conversations.', 'error');
        return null;
      });
      if (!listed || moved() || sendingNow.current || getState().snapshot?.workspaceKey !== key) return;
      const order = arrange(listed.list, listed.organization, {}).flatMap((g) => g.rows.map((r) => r.c.id));
      // From the conversation main has open: a switch asked for before this press has opened there by the time the
      // list is read (both wait their turn in main), even while it is still being shown here.
      const from = listed.active?.id ?? getState().conversation?.id;
      const to = cycleFrom(order, from, delta);
      if (!to || to === from) return;
      cycleOpening.current = true;
      const opening = openThread(afterEditsOpen(to), key);
      ownMove.current = navigationMark();
      await opening
        .then(
          // As a pick from the switcher lands: the composer or the log, when the message control it was pressed on has
          // gone with the conversation it was in, and never over focus the author has moved on meanwhile.
          (opened) => opened && focusOpened(asked),
          (err: Error) => getState().snapshot?.workspaceKey === key && toast(errorText(err) || 'Could not open that conversation.', 'error')
        )
        .finally(() => (cycleOpening.current = false));
    });
  };
  useEffect(() => {
    const at = chatRoot.current?.closest<HTMLElement>('#editor-ai') ?? chatRoot.current;
    if (!at) return;
    const onKey = (e: KeyboardEvent) => cycleKey.current(e);
    at.addEventListener('keydown', onKey);
    return () => at.removeEventListener('keydown', onKey);
  }, []);
  /** The request filed in this thread, going or waiting its turn (#5169): the next message waits for it to end. */
  const runHere = !!runStatus;
  /**
   * A message sent now waits for nothing but this thread's own request: one in another thread goes on beside it, and
   * main starts this one, or queues it behind what holds the project or this computer's model (#5169).
   */
  const running = runHere;
  /** This thread's request is waiting its turn (#5169): it holds nothing yet, and Stop cancels it. */
  const queuedHere = runStatus === 'queued';
  const queuedAt = useStore((s) => shownRun(s)?.position);
  /** Some request is admitted anywhere, going or waiting: compacting and clearing the history wait for every one. */
  const anyRun = useStore((s) => !!s.runStatus || Object.keys(s.aiRuns ?? {}).length > 0);
  /**
   * Another thread is read, or a new one started, while a request goes on in its own (#1125); never while Clear history
   * is under way, whose fresh conversation is the one open after it.
   */
  const [clearingHistory, setClearingHistory] = useState(false);
  const waiting = runStatus === 'awaiting-input';
  // While the AI waits on a question, the composer answers it from its own box; the unsent message stays put.
  // The same object until the question, the run or its status changes: every message is given it, and an answer typed
  // in the composer must not render them all again.
  const asking = useMemo(() => waitingQuestion(conversation, activeRunId, runStatus), [conversation, activeRunId, runStatus]);
  const askingKey = asking ? `${asking.runId}:${asking.question.id}` : null;
  // The site brief from Welcome's startup chat (#5341), while the project keeps it for the next request: main takes it.
  const rawStartupBrief = useStore((s) => (s.snapshot?.readOnly ? undefined : s.snapshot?.localState?.startupBrief));
  const startupBrief = useMemo(() => readStartupBrief(rawStartupBrief), [rawStartupBrief]);
  // The form-routing review open over the chat (#1322): the card's hint points at it, not at the covered answer field.
  const reviewing = useRoutingReviewShown();
  // Summarising a long conversation's older messages is for the length warning alone, which a local model shows while
  // a message is written: worked out only then, and again only when they change, never at every key typed nor at every
  // piece of a reply that streams while the box is empty.
  const replayWanted = configured && provider?.id === 'local' && !asking && !!draft.trim();
  const replayed = useMemo(
    () => (replayWanted ? replayedWords(conversation?.messages ?? [], conversation?.compactions) : []),
    [replayWanted, conversation?.messages, conversation?.compactions]
  );
  // What the next request replays of the conversation, for the context ring (#4543), and where Compact conversation
  // would cut it: the author's own turns, as their requests hear them. Worked out again when the messages settle, never
  // at every piece of a reply that streams in while a request runs.
  const settledMessages = anyRun ? null : conversation?.messages;
  const compactions = conversation?.compactions;
  const meterReplay = useMemo(() => {
    if (!configured || !conversation) return { words: [] as string[], compactable: false };
    const author = conversation.messages.filter((m) => !m.guest);
    return {
      words: replayedWords(author, conversation.compactions),
      compactable: !anyRun && !!compactionPoint(author, conversation.compactions)
    };
  }, [configured, conversation?.id, settledMessages, compactions]); // eslint-disable-line react-hooks/exhaustive-deps
  const [compacting, setCompacting] = useState(false);
  /** The messages the log marks a compaction after. */
  const compactedAfter = useMemo(() => new Set(readCompactions(compactions).map((c) => c.throughId)), [compactions]);
  const answerBox = useStore((s) => s.chatAnswer);
  const setAnswerBox = (next: { key: string; text: string } | ((b: { key: string; text: string }) => { key: string; text: string })) => {
    const { chatAnswer: was, chatAnswersAside: aside } = getState();
    const box = typeof next === 'function' ? next(was) : next;
    if (box.key === was.key) return setState({ chatAnswer: box });
    // Typing to another question keeps what was typed to the one before, which may still wait in its own thread; one
    // left empty keeps nothing, so text erased there never comes back.
    const rest = withoutKey(aside, box.key);
    const kept = !was.key ? rest : was.text.trim() ? { ...rest, [was.key]: was.text } : withoutKey(rest, was.key);
    setState({ chatAnswer: box, chatAnswersAside: kept });
  };
  // Back at a question typed to before, its answer is in the box again.
  useEffect(() => {
    const { chatAnswer: box, chatAnswersAside: aside } = getState();
    if (!askingKey || box.key === askingKey || !Object.hasOwn(aside, askingKey)) return;
    setAnswerBox({ key: askingKey, text: aside[askingKey] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askingKey]);
  const answerText = askingKey && answerBox.key === askingKey ? answerBox.text : '';
  const composerText = asking ? answerText : draft;
  // The shortcuts preview a prefix in the box, never a sendable or saved draft. Typing or picking a row makes
  // it an ordinary edit. Leaving the box or pressing Escape before that leaves the conversation empty.
  const [menuPrefix, setMenuPrefix] = useState<'' | '@' | '/'>('');
  const boxDraft = draft || menuPrefix;
  useEffect(() => setMenuPrefix(''), [conversation?.id, askingKey, aiOpen, draft]);
  // The box shows each mention in the draft by its name (#4187), and reads each edit back onto the draft.
  // The project a copy's mentions name items in: its folder and projectId, as an editor copy is told apart (lib/clipboard),
  // so a copy pastes back into the same project after it is opened again, and into no other.
  const mentionBox = useMentionBox(boxDraft, conversation?.id, snap ? `${snap.dir}\n${snap.state.manifest?.projectId ?? ''}` : null);
  const boxText = asking ? answerText : mentionBox.shown.text;
  const needsInstructions = !asking && onlyChatReferences(mentionBox.shown);
  /**
   * Dictation into the message (#4536): the composer's microphone. Its words are written as the author's own edits of
   * the box (each one step of its Undo), and what is still being said is only painted at the caret. The edits it
   * makes read the box and the draft as they are when its words arrive, through `dictationEdits`.
   */
  const dictationEdits = useRef<{
    write: (make: (before: string, after: string) => string) => DictatedRange | null;
    erase: (range: DictatedRange) => boolean;
    before: () => string;
    submit: () => void;
    submitNow: () => void;
  } | null>(null);
  /** Dictation is writing into the box: the edit is not the author's own. */
  const dictationWriting = useRef(false);
  /**
   * The draft as dictation's last edit left it, and where its words ended: the place for the next ones while the box
   * has yet to show that draft, and the proof that nothing else has changed the draft since (`scratch that`).
   */
  const dictatedTo = useRef<{ draft: string; at: number; pending: boolean } | null>(null);
  /** The interim words put away by a click in the box, so what is clicked is the box's own words where they are. */
  const [interimHidden, setInterimHidden] = useState<string | null>(null);
  const [dictation] = useState(
    () =>
      new ComposerDictation({
        start: (handlers, signal, tier) => startDictation(handlers, signal, { previews: true, tier }),
        status: () => api.dictation.status(),
        download: (tier) => api.dictation.download(tier),
        onModels: (cb) => api.on('dictation:models', cb),
        tier: () => getState().settings?.dictation.tier ?? DEFAULT_DICTATION_SETTINGS.tier,
        words: dictationNow,
        write: (words, keepCase) => dictationEdits.current?.write((before, after) => joinDictated(before, words, after, keepCase)) ?? null,
        writeBreak: (text) => dictationEdits.current?.write(() => text) ?? null,
        erase: (range) => dictationEdits.current?.erase(range) ?? false,
        before: () => dictationEdits.current?.before() ?? '',
        submit: () => dictationEdits.current?.submit(),
        toast: (text, kind, action) => toast(text, kind, action),
        switchToFast: () => {
          void saveSettings({ dictation: { tier: 'fast' } }).catch((e: unknown) =>
            toast(`The Fast model couldn’t be chosen: ${(e as Error)?.message ?? e}`, 'error')
          );
          void api.dictation.status().then(
            (s) => s.models.fast.state !== 'ready' && s.models.fast.state !== 'downloading' && void api.dictation.download('fast'),
            () => {}
          );
        }
      })
  );
  useEffect(() => () => dictation.dispose(), [dictation]);
  /**
   * Corrections of dictated words (#4537): told every change to the box's text as it shows it, dictation's and the
   * author's, it offers one made by hand to a phrase within a minute of it being dictated as a toast, to save to the
   * vocabulary.
   */
  const [learner] = useState(
    () =>
      new CorrectionLearner({
        offer: (c) => {
          const id = toastWithId(`Dictation heard “${c.heard}”. Save “${c.word}” to your dictation vocabulary?`, 'info', {
            label: 'Save correction',
            run: () => void saveCorrection(c)
          });
          return () => dismissToast(id);
        },
        known: (c) => correctionKnown(c, dictationNow()),
        current: () => ({ scope: getState().conversation?.id ?? '', text: shownDraft(selectChatDraft(getState())).text })
      })
  );
  useEffect(() => () => learner.dispose(), [learner]);
  // Another conversation, project or question, or the AI column closed: what was being dictated was for the message
  // that was in front of them.
  useEffect(() => {
    dictation.cancel();
    learner.reset();
  }, [dictation, learner, conversation?.id, askingKey, snap?.workspaceKey, aiOpen]);
  const dictationState = useDictationState(dictation);
  // An `@` put away with Escape belongs to the message it was typed in: a message sent or cleared, or another
  // conversation, starts with the menu ready again.
  useEffect(() => setMentionShut(null), [conversation?.id]);
  useEffect(() => {
    if (!draft) setMentionShut(null);
  }, [draft]);
  /** Where the caret goes once the box shows text the draft was given rather than typed (an item written in from the `@`
   *  menu without the box's own edit, or a token typed out in full, which then shows by its name): set in the same
   *  commit as the text, so no key typed straight after lands anywhere else. Both in the box's text. */
  const caretAfterPick = useRef<{ text: string; caret: number } | null>(null);
  useLayoutEffect(() => {
    const want = caretAfterPick.current;
    const ta = taRef.current;
    if (!want || !ta || ta.value !== want.text) return;
    caretAfterPick.current = null;
    if (document.activeElement !== ta) ta.focus();
    ta.setSelectionRange(want.caret, want.caret);
    sizeToFit(ta);
  });
  /** The last `@` menu worked out, kept while nothing it depends on changes (the arrows only move its highlight). */
  const mentionMemo = useRef<{
    state: ProjectState | null;
    query: string;
    pageId: string | null;
    text: string;
    threads: ConversationSummary[] | undefined;
    rows: MentionOption[];
  }>({
    state: null,
    query: '',
    pageId: null,
    text: '',
    threads: undefined,
    rows: []
  });
  /**
   * The project's conversations an `@` can name (#5174), listed with their branches' designs once for each `@` the author
   * types: by the project's opening, the open thread and where the `@` is, so a reply for another is never shown.
   */
  const [mentionThreads, setMentionThreads] = useState<{ key: string; list: ConversationSummary[] } | null>(null);
  /** The listing the `@` being typed wants (set as the menu is worked out below), and the one last asked for. */
  const threadsWanted = useRef<string | null>(null);
  const threadsAsked = useRef<{ key: string } | null>(null);
  useEffect(() => {
    const key = threadsWanted.current;
    // An `@` put away lets go of its listing: the next one lists them afresh, deleted and new ones as they are then.
    if (!key) {
      threadsAsked.current = null;
      if (mentionThreads) setMentionThreads(null);
      return;
    }
    if (threadsAsked.current?.key === key) return;
    // Only the latest asking is shown, even one for the same `@` asked again.
    const asked = { key };
    threadsAsked.current = asked;
    // What an earlier asking listed is let go of too: the new one lists them as they are now.
    if (mentionThreads) setMentionThreads(null);
    void api.ai
      .conversations({ design: true })
      .then((r) => {
        if (threadsAsked.current === asked && Array.isArray(r?.list)) setMentionThreads({ key, list: r.list });
      })
      // Without the list the menu names the project's items alone.
      .catch(() => {});
  });
  /** What a conversation chip of a sent message does (#5174), read when it is pressed: set once `show` is. */
  const openNamedRef = useRef<(id: string) => void>(() => {});
  const openNamed = useCallback((id: string) => openNamedRef.current(id), []);
  const answering = useRef<string | null>(null);
  /** When the last typed answer went in: an Enter right after it never sends the message that comes back. */
  const answeredAt = useRef(0);
  const working = msgs.find((m) => m.runId === activeRunId && m.role === 'assistant');
  /** The request running is capturing the client review edition it asked for (#1984): its changes are kept, so Stop stops only the capture. */
  // Only an edit captures, and one going here holds the app: a request shown here beside it never does.
  const capturing = useStore((s) => s.runCapturing && shownRun(s)?.runId === s.activeRunId);
  const workingUser = working ? msgs[msgs.indexOf(working) - 1] : null;
  // Two destinations, never confused: the model the running turn went to (fixed on the turn when it started), and
  // the one Settings choose for the next message.
  const inFlight = runHere ? turnRecipient(working) : null;
  /** A turn has started and not ended, even before its status arrives (a local server can take a while to answer). */
  const pending = running || !!(working && !working.result);
  // With no local model chosen, the server's first model takes the next message: asked whenever it may have changed
  // (another conversation, a finished run, coming back to the app), so a server that now runs another model is a switch.
  const autoLocal =
    configured && provider?.id === 'local' && !chatSettings?.models.local?.trim() ? (settings?.ai.local.baseURL ?? '') : null;
  const [serverModel, setServerModel] = useState<{ baseURL: string; id: string | null } | null>(null);
  /** Both questions about the server are asked again when Settings closes: a saved key can change what it answers. */
  const settingsOpen = useStore((s) => s.modal?.kind === 'settings');
  const probeSeq = useRef(0);
  /** The model the local server offers first now; only the newest answer is kept, whatever order they arrive in. */
  const probeServer = (baseURL: string): Promise<string | null> => {
    const seq = ++probeSeq.current;
    return api.ai
      .localModels()
      .then(
        (r) => (r.ok && r.models[0]) || null,
        () => null
      )
      .then((id) => {
        if (seq === probeSeq.current) setServerModel({ baseURL, id });
        return id;
      });
  };
  useEffect(() => {
    if (autoLocal === null) return;
    const ask = () => void probeServer(autoLocal);
    ask();
    window.addEventListener('focus', ask);
    return () => {
      // Answers to questions asked before now are for another server or another moment.
      probeSeq.current++;
      window.removeEventListener('focus', ask);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLocal, conversation?.id, running, settingsOpen]);
  const next: NextRecipient | null = pinned
    ? { provider: 'local', id: studentModel(pinned), label: localStudentName(pinned), onDevice: pinned }
    : nextRecipient(
        provider,
        chatSettings?.models,
        autoLocal !== null && serverModel?.baseURL === autoLocal ? serverModel.id : null,
        settings ? localServerKey(settings.ai.local.baseURL) : null
      );
  /** The model the composer names for the next request, as main is told it. A chat that routes automatically names no one model (#3866). */
  const composerRecipient = () =>
    next
      ? routed
        ? { provider: next.provider, model: next.id, routed: true as const }
        : {
            provider: next.provider,
            model: next.id,
            ...(next.onDevice
              ? { onDevice: next.onDevice }
              : next.provider === 'local'
                ? { localServer: next.localServer ?? null, ...(next.auto ? { auto: true as const } : {}) }
                : {})
          }
      : undefined;
  // The context that model's server reports, for the length warning. Asked apart from the model, so a server slow to
  // say never holds up the recipient.
  const contextModel = (configured && provider?.id === 'local' && next?.id) || '';
  const contextKey =
    contextModel && settings ? JSON.stringify([settings.ai.local.baseURL, contextModel, settings.ai.local.allowRemote]) : null;
  const [serverContext, setServerContext] = useState<{ key: string; window: number | null } | null>(null);
  const localBaseURL = settings?.ai.local.baseURL;
  useEffect(() => {
    if (contextKey === null) return;
    /** Only the newest answer is kept, and none that arrives after what it was asked about changed. */
    let latest = 0;
    const ask = () => {
      const seq = ++latest;
      void api.ai.localContext(contextModel).then(
        (r) => {
          // The server named is the one main asked, which may have been changed while the question was on its way.
          if (seq === latest && r.server === localBaseURL) setServerContext({ key: contextKey, window: r.reportedWindow });
        },
        () => undefined
      );
    };
    ask();
    window.addEventListener('focus', ask);
    return () => {
      latest = -1;
      window.removeEventListener('focus', ask);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextKey, conversation?.id, running, settingsOpen]);
  // An answer about another server or model says nothing about this one.
  const reportedWindow = serverContext && serverContext.key === contextKey ? serverContext.window : null;
  // A message to a model that has not seen this conversation's recent messages says so before it is sent.
  // It is about the next message, so while a run is under way it waits until something is written for that message.
  // A chat that routes (#3866) sends each request where it suits, so it says only what may leave this computer.
  const notice =
    asking || (pending && !draft.trim() && !images.length && !textFiles.length && !shots.length)
      ? null
      : chatNotice(msgs, next, routed, compactions);
  const noticeId = useId();
  const headroomId = useId();
  const freshing = useRef(false);
  const answerElsewhere = !!(asking && inFlight && next && (routed || !sameRecipient(inFlight, next)));
  // Undo all is History's own Undo only while that turn is the newest step in the project's undo history: history
  // undoes in order, so any later edit (manual or AI) makes an older turn's Undo fail.
  const undoableId = undoableTurn(msgs, history);
  // Work that has been undone is not continued from (its card offers a fresh attempt instead): History says which.
  const resumable = running || snap?.readOnly ? undefined : resumableId(msgs, history);
  const retryable = running || requestsUnavailable || (askOnly && !msgs.at(-1)?.result?.ask) ? undefined : retryableId(msgs);
  // The title the conversation switcher lists it by: the author's name for it, or its first request cut at a word.
  const title = conversation && (msgs.length || conversation.named) ? storedTitle(conversation) : NEW_CONVERSATION;

  /** The reader is scrolling the log themselves, or just was. */
  const byReader = () => dragging.current || performance.now() - readerAt.current < READER_MS;
  /** Input that scrolls the log by the reader's hand: it ends a smooth jump, hands back the details they opened, and
   * scrolling up leaves the end at once, before the log has moved, so output that lands in between never pulls the
   * reader back down. */
  const readerScroll = (el: HTMLElement, up: boolean) => {
    readerAt.current = performance.now();
    jumping.current = false;
    opened.current = null;
    if (up && el.scrollTop > 0) following.current = false;
  };
  /** The log has moved up since it was last seen: from where it was, as far as the log still reaches, since a log whose
   * content got shorter is pulled up with it. */
  const movedUp = (el: HTMLElement) => el.scrollTop < Math.min(lastTop.current, el.scrollHeight - el.clientHeight) - 1;
  /** Bring details the reader opened into view: never by scrolling up and never so far that their toggle goes out of
   * sight above. A reader at the end stays there when everything from the toggle down fits; otherwise the log moves just
   * far enough to show what opened, so details opened in view move nothing and a reader scrolled back keeps their place. */
  const showOpened = (el: HTMLElement, { trigger, revealed }: { trigger: HTMLElement; revealed: Element }) => {
    const style = getComputedStyle(el);
    const view = el.getBoundingClientRect();
    const room = trigger.getBoundingClientRect().top - (view.top + (parseFloat(style.scrollPaddingTop) || 0));
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    const by =
      following.current && below <= room
        ? below
        : Math.min(revealed.getBoundingClientRect().bottom - (view.bottom - (parseFloat(style.scrollPaddingBottom) || 0)), room);
    if (by > 0) el.scrollTop += by;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    following.current = left <= 1;
    lastTop.current = el.scrollTop;
    setAway(left >= FOLLOW_PX);
  };
  /** After anything that moved or resized the log without the reader: a followed log is put back at its end, details the
   * reader opened stay in view, and one scrolled back keeps its place, with the way back shown once the end is out of
   * sight. A smooth jump is left to land. */
  const keepEnd = (el: HTMLElement) => {
    // The reader's own move up, not yet handled, comes first.
    if (byReader() && movedUp(el)) {
      following.current = false;
      opened.current = null;
    }
    const o = opened.current;
    if (o && !(el.contains(o.trigger) && o.revealed.isConnected && o.trigger.getAttribute('aria-expanded') !== 'false'))
      opened.current = null;
    if (jumping.current) return;
    if (opened.current) return showOpened(el, opened.current);
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (following.current || below <= 1) {
      following.current = true;
      if (below > 1) el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
      setAway(false);
    } else setAway(below >= FOLLOW_PX);
  };

  useLayoutEffect(() => {
    const el = logRef.current;
    // Opening another conversation lands on its latest turn; within one, follow only if already following.
    if (conversation?.id !== shownConversation.current) {
      shownConversation.current = conversation?.id ?? null;
      following.current = true;
      lastTop.current = 0;
      jumping.current = false;
      opened.current = null;
      setAway(false);
    }
    // The author's own message has arrived: it is shown wherever the log was.
    const own = sent.current;
    if (own && own.id === conversation?.id && msgs.slice(own.count).some((m) => m.role === 'user' && !m.guest && m.text === own.text)) {
      sent.current = null;
      following.current = true;
      jumping.current = false;
      opened.current = null;
    }
    if (!el) return;
    // An empty conversation reads from its top; one with turns opens on its latest. Output that arrives while the reader
    // is scrolled back fires no scroll event, so the way back is checked here too.
    // Undo can shrink one card and grow another without a new message. Reconcile the end before a
    // scroll from the browser's layout can be mistaken for the reader scrolling up.
    if (msgs.length === 0) el.scrollTop = lastTop.current = 0;
    else keepEnd(el);
  }, [conversation, history]);

  // The log also changes size without scrolling: the composer grows, the run strip, a queued follow-up or a question card
  // arrives or goes, a turn changes as History undoes it, the Jump to latest row comes or goes. A followed log stays at
  // its end through all of them, details the reader opened stay in view, and one scrolled back keeps its place. An empty
  // conversation reads from its top (its heading first) however short the log gets.
  useEffect(() => {
    const el = logRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (msgs.length > 0) keepEnd(el);
      else setAway(el.scrollHeight - el.scrollTop - el.clientHeight >= FOLLOW_PX);
    });
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!snap, conversation?.id, msgs.length]);

  const jumpToLatest = () => {
    const el = logRef.current;
    if (!el) return;
    // Followed from here: the button goes at once and stays gone as a smooth jump passes through the turns above.
    following.current = true;
    opened.current = null;
    jumping.current = !reducedMotion() && el.scrollHeight - el.scrollTop - el.clientHeight > 1;
    setAway(false);
    el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
    // The button goes once used, so focus moves on to where the conversation continues: the composer, or the log
    // itself when there is no composer to write in.
    if (taRef.current) focusComposer();
    else el.focus({ preventScroll: true });
  };

  /** Details the reader opened in a turn (#4188), brought into view now and kept there as the log changes. */
  const reveal = useCallback<Reveal>((trigger, revealed) => {
    const el = logRef.current;
    if (!el?.contains(trigger)) return;
    opened.current = { trigger, revealed };
    jumping.current = false;
    showOpened(el, opened.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  // A restored draft (after a restart, a retry, or returning to its conversation, or once a question is answered)
  // gets its full height back.
  useLayoutEffect(() => sizeToFit(taRef.current), [configured, draftFirst, aiOpen, conversation?.id, askingKey]);
  // A draft is measured again when the box changes width (the dock resized), so it neither scrolls early nor keeps
  // the height of a narrower box.
  useEffect(() => {
    const ta = taRef.current;
    if (!ta || typeof ResizeObserver === 'undefined') return;
    let width = ta.clientWidth;
    const watch = new ResizeObserver(() => {
      if (ta.clientWidth === width) return;
      width = ta.clientWidth;
      sizeToFit(ta);
    });
    watch.observe(ta);
    return () => watch.disconnect();
  }, [configured, draftFirst, askingKey]);

  const heardAsking = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const now = new Set(asksElsewhereAll ? asksElsewhereAll.split(' ') : []);
    const fresh = [...now].some((id) => !heardAsking.current.has(id));
    heardAsking.current = now;
    // None left waiting: nothing stays said that no longer holds.
    if (!now.size) {
      setElsewhereNote('');
      return;
    }
    if (!fresh) return;
    // Worded apart from the last one, so the next question in turn is heard as a new one.
    const n = ++notedElsewhere.current;
    setElsewhereNote(n % 2 ? 'The AI needs your answer in another conversation.' : 'Another conversation needs your answer.');
  }, [asksElsewhereAll]);

  // One polite status message per phase change, kept outside the (sometimes hidden) dock panel so it is
  // announced wherever focus is. Streamed text is never read out piece by piece. The outcome is announced
  // once per run, from that run's own result, whichever of the status and the message arrives first.
  useEffect(() => {
    if (runStatus && activeRunId) {
      trackedRun.current = activeRunId;
      if (runStatus === 'awaiting-input') {
        // Announced once per question, when it arrives; the composer is already where it is answered.
        if (asking && askingKey)
          sayOnce(
            `${askingKey}:asked`,
            `The AI needs your answer to continue: ${asking.question.text}${asking.question.widen ? ` ${widenNote(conversation, asking.question, asking.messageId)}` : ''}`
          );
      } else if (runStatus === 'queued')
        // Said once as it is queued (#5169): where it stands shows in the strip, which a screen reader reads on demand.
        sayOnce(`${activeRunId}:queued`, 'Your request is queued. It starts when the AI is free for it.');
      else if (runStatus === 'stopping')
        sayOnce(
          `${activeRunId}:stopping`,
          runMode === 'ask'
            ? 'Stopping the question.'
            : capturing
              ? 'Stopping the review edition capture. The changes are kept.'
              : 'Stopping the AI. Its changes are being undone.'
        );
      else {
        // The step the strip names, if one is under way: said once each, in the strip's words.
        const step = [...(working?.activities ?? [])].reverse().find((a) => a.status === 'running');
        const stepKey = step ? `${activeRunId}:step:${step.id}` : '';
        if (
          (runStatus === 'preparing' || runStatus === 'running') &&
          workingUser?.context &&
          !announced.current.has(`${activeRunId}:start`)
        ) {
          // Said once the request has arrived, so it names what the AI may change, in the words the strip uses, with the
          // step already under way. A question reads the site and cannot change it, so it is never said to be working on
          // anything.
          if (stepKey) announced.current.add(stepKey);
          sayOnce(
            `${activeRunId}:start`,
            `${runMode === 'ask' ? 'AI started reading the site.' : `AI started working on ${scopeOf(workingUser.context, getState().snapshot?.state)}.`}${step ? ` ${step.label}.` : ''}`
          );
        } else if (runStatus === 'validating' || runStatus === 'repairing') {
          // Checking and repairing are phases the author may be waiting on, so each is said when it first starts, with
          // its step unless the step only repeats the phase's words.
          const phaseKey = `${activeRunId}:${runStatus}`;
          const echoes = !!step && step.label.replace(/\.$/, '') === PHASE[runStatus];
          // A step said before (the one that was under way when the phase began) is not said again.
          const said = step && !echoes && !announced.current.has(stepKey) ? ` ${step.label}.` : '';
          if (!announced.current.has(phaseKey)) {
            if (stepKey) announced.current.add(stepKey);
            sayOnce(phaseKey, `${PHASE[runStatus]}.${said}`);
          } else if (stepKey && echoes) announced.current.add(stepKey);
          else if (stepKey) sayOnce(stepKey, `${step!.label}.`);
        } else if (stepKey && announced.current.has(`${activeRunId}:start`)) sayOnce(stepKey, `${step!.label}.`);
        // An edit that has started and reports no step yet is thinking, which the strip now says, so it is said once.
        else if (!stepKey && runStatus === 'running' && runMode !== 'ask' && announced.current.has(`${activeRunId}:start`))
          sayOnce(`${activeRunId}:thinking`, `${PHASE.running}.`);
      }
      // Each announcement stays until the next one replaces it: clearing it on the next update could cut it off.
    }
    const run = trackedRun.current;
    const done =
      run && !announced.current.has(`${run}:done`) ? msgs.find((m) => m.role === 'assistant' && m.runId === run && m.result) : undefined;
    // The outcome, with the same check counts the card shows beside it.
    if (done?.result)
      sayOnce(
        `${run}:done`,
        `${[outcome(done.result).label, ...checkCounts(done.result)].join(', ')}. ${spokenText(summaryOf(done.result))}`
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runStatus, activeRunId, conversation, capturing]);

  // A starter that needs more than this page widens the scope for its own draft only, kept per conversation: the
  // scope is Whole site while that draft is in front of the author (again after coming back to it), and the earlier
  // choice returns once the draft is cleared or sent (a sent message keeps the scope it was sent with) or another
  // conversation is shown. Picking a scope by hand ends it, so a choice the author made is never undone, and so does a
  // scope set from elsewhere since (Fix with AI opening its own conversation as Whole site, say): `widenedTo` is the
  // scope setting the widening made, and only that one is put back.
  const starterWidened = useRef(new Map<string, ChatEditScope>());
  /** Counts each conversation's narrowings to This page, so an answer sent before one never undoes it (#1412). */
  const narrowings = useRef(new Map<string, number>());
  /**
   * This page as the scope menu last chose it (#1412): the setting it made, the conversation it was chosen in, and when
   * (`order`, shared with `grantedAt`). A conversation that allowed the whole site is held to it only where it was
   * chosen, and only until a later Yes there. A page scope set any other way (Write page with AI, Edit and try again)
   * is never this one, so it always holds.
   */
  const pagePick = useRef<{ setting: object; conversationId: string; order: number } | null>(null);
  const grantedAt = useRef(new Map<string, number>());
  const order = useRef(0);
  const widenedHere = useRef<string | null>(null);
  const widenedTo = useRef<object | null>(null);
  // A starter's widening, and putting it back, are not the author choosing: they leave a set-aside selection so (#2787).
  const setScope = (to: ChatEditScope) =>
    setState({ chatContextEnabled: { ...getState().chatContextEnabled, scope: to }, chatSetAside: getState().chatSetAside });
  const widen = () => {
    setScope('site');
    widenedTo.current = getState().chatContextEnabled;
  };
  /** Put the scope back from a widening, unless something else has set it since. */
  const unwiden = (to: ChatEditScope) => {
    if (getState().chatContextEnabled === widenedTo.current && getState().chatContextEnabled.scope === 'site') setScope(to);
    widenedTo.current = null;
  };
  /** A draft moved to another conversation takes its widened scope along. */
  const moveWidened = (from: string, to: string) => {
    // Images still being added go with the draft too.
    retargetDrops(from, to);
    const scope = starterWidened.current.get(from);
    if (scope === undefined) return;
    starterWidened.current.delete(from);
    starterWidened.current.set(to, scope);
  };
  useEffect(() => {
    const id = conversation?.id ?? null;
    const left = widenedHere.current;
    if (left && left !== id) {
      widenedHere.current = null;
      const from = starterWidened.current.get(left);
      if (from !== undefined) unwiden(from);
    }
    const from = id ? starterWidened.current.get(id) : undefined;
    if (!id || from === undefined) return;
    if (!draft.trim()) {
      starterWidened.current.delete(id);
      if (widenedHere.current === id) {
        widenedHere.current = null;
        unwiden(from);
      }
      // Cleared, so the next widening is announced again.
      setAnnounce((said) => (said === WIDENED_SAY ? '' : said));
      return;
    }
    if (widenedHere.current !== id) {
      const now = getState().chatContextEnabled.scope;
      if (now !== 'site') starterWidened.current.set(id, now);
      widenedHere.current = id;
      widen();
      // Coming back to the draft widens again, so it is said again.
      setAnnounce('');
      requestAnimationFrame(() => setAnnounce(WIDENED_SAY));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, conversation?.id]);

  /** The starters last shown, which a hidden panel keeps (see `suggestions`). */
  const shownStarters = useRef<Array<{ text: string; kind: string }>>([]);
  /** A compaction asked for and not answered yet (#4543): a second press asks nothing more. */
  const compactingNow = useRef(false);
  // Starters are offered on an empty conversation, with no draft, while a model can answer it.
  const fresh = !requestsUnavailable && msgs.length === 0 && (configured || !anyConnected) && !notReady && !!conversation && !draft.trim();
  // The site's search findings for the starters (#599), from the project worker's report (#4300), asked for only while
  // the panel shows starters: none until it is ready, and none when the audit could not read the project, which
  // Project health reports.
  const seoReport = useSeoReport(aiOpen && fresh);
  const seoFindings = seoReport?.report.audit.ok ? seoReport.report.audit.findings : [];
  // The project's conversations as the head shows them (#5173): the family's branch count and the open fork's parent,
  // and whether the family has branches for the Design Variations button (#5175).
  const conversationList = useConversationList(conversation, snap?.workspaceKey ?? null);
  const branched = !!conversation && !!conversationList && hasBranches(familyMembers(conversation, conversationList));
  // Which replies can be forked with their design (#5173), read again as History's kept turn designs change (one
  // recorded, or one aged out), never on every edit.
  const forkPoints = useForkPoints(conversation ?? null, snap?.workspaceKey ?? null, snap?.history?.turnStates ?? '');
  const chatHead = useRef<HTMLDivElement>(null);
  /** Forking (#5173), from the switcher, `/fork` or a reply: one at a time, set once `forkFrom` is. */
  const [forking, setForking] = useState(false);
  const forkRef = useRef<(opts: { throughMessageId?: string; title?: string }) => Promise<boolean>>(async () => false);
  const forkBusy = useRef(false);
  const turnBlocked = snap?.readOnly
    ? 'This project is open read-only here. You need edit access to create a branch.'
    : forking
      ? 'A branch is being created. Try again in a moment.'
      : clearingHistory
        ? 'The conversation history is being cleared.'
        : null;
  // The latest settled reply, which forks from the design as it is now (#5432): from the messages shown, so it moves on
  // the moment a reply settles, before main is asked again where the conversation can be forked from.
  const latestReply = conversation ? (settledReplies(conversation.messages).at(-1)?.id ?? null) : null;
  const comparing = useStore(designVariationsShown);
  const turnForks = useMemo<TurnForks>(
    () => ({
      points: forkPoints,
      blocked: turnBlocked,
      latest: latestReply,
      source: (id) => {
        const original = conversationList?.find((c) => c.id === id);
        return original && id !== conversation?.id ? { title: original.title, open: () => openNamed(id) } : null;
      },
      comparison: (messageId, ids) => {
        const parent = conversation?.id;
        if (comparing || !parent || !conversationList) return null;
        // Through a copied reply, only the original parent has these children. Later forks of the same reply
        // and variations tried since aren't part of this comparison.
        const kept = ids.filter((id) =>
          conversationList.some((c) => c.id === id && c.lineage?.parentId === parent && c.lineage.throughMessageId === messageId)
        );
        return kept.length ? () => void openDesignVariations({ select: [parent, ...kept] }) : null;
      },
      fork: (id) => void forkRef.current({ throughMessageId: id })
    }),
    [forkPoints, turnBlocked, latestReply, conversationList, conversation?.id, openNamed, comparing]
  );
  // Design directions (#5179): the branch each card of the open conversation has, from the list the head reads, and
  // the cards being branched now, by conversation (a fork's cards have the same IDs as its parent's).
  const directionsBusyRef = useRef(new Set<string>());
  const [directionsBusy, setDirectionsBusy] = useState<ReadonlySet<string>>(() => new Set());
  const branchDirectionsRef = useRef<(messageId: string, ids: string[], compare: boolean) => Promise<void>>(async () => undefined);
  const directionsBlocked = snap?.readOnly
    ? 'This project is open read-only here, so its directions can’t be tried.'
    : clearingHistory
      ? 'The conversation history is being cleared.'
      : contentModeOn(snap?.state)
        ? CONTENT_MODE_UNLOCK
        : !configured
          ? 'Set up an AI provider to try a direction.'
          : null;
  // The replies a branch is counted against are settled: a new message, not each streamed word, can change what is made.
  const directionMade = useMemo(
    () => directionBranches(conversation ?? null, conversationList),
    [conversation?.id, conversation?.messages.length, conversationList] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const turnDirections = useMemo<TurnDirections>(() => {
    const here = `${conversation?.id ?? ''}\n`;
    return {
      branches: directionMade,
      busy: new Set([...directionsBusy].filter((k) => k.startsWith(here)).map((k) => k.slice(here.length))),
      blocked: directionsBlocked,
      branch: (messageId, ids, compare) => void branchDirectionsRef.current(messageId, ids, compare),
      open: openNamed
    };
  }, [conversation?.id, directionMade, directionsBusy, directionsBlocked, openNamed]);
  if (!snap) return null;
  const st = snap.state;
  // What the next message is about: the page, or the component edited everywhere, and the element within it.
  // While the Posts workspace is in front, the element or design behind it is never the target: the post it shows, or
  // the page its preview went on to, is. While the SEO view is, the page or post it has chosen is (#700); with its
  // Overview or an archive in front (#1962), or the writer with no post open (#895, #1424), no page is: a change reaches
  // the whole site, and a question reads the site.
  const workspace = activeWorkspace({ workspace: centre, postView, mode: editorMode, post: openPostRef });
  const shownPost = workspace === 'write' || workspace === 'preview' ? postShown(st, workspace, openPostRef, postPreviewAt, listed) : null;
  const seoDoc = workspace === 'seo' ? seoDocument(st, seoSubject) : undefined;
  const seoPicked = seoDoc?.subject;
  // A page or post chosen there is what a request is about. With the Overview (nothing chosen, or the one chosen gone)
  // or an index or archive (#1802) in front, a change reaches the whole site, and the request says what the view
  // showed (#1962): an archive's words come from its collection or term, and the Overview lists the whole site's findings.
  const seoChosen = seoPicked?.kind === 'archive' ? undefined : seoPicked;
  const seoPage = seoChosen?.kind === 'page' ? seoChosen.pageId : null;
  const seoView = workspace === 'seo' ? seoChatView(seoDoc) : null;
  // As Layers has them now: the selection's siblings still beside it, on the page or design it shows.
  const together = workspace ? null : liveGroup({ snapshot: snap, selection, layerSet, pageId, definitionMode, templateMode });
  const scope = composerScope(st, {
    pageId: seoPage ?? (shownPost?.kind === 'page' ? shownPost.pageId : pageId),
    selection: workspace ? null : selection,
    group: together ? { ids: together.ids, label: groupName(st, together) } : null,
    definitionMode: workspace ? null : definitionMode,
    writer: workspace === 'write',
    seo: seoView,
    previewAt,
    post:
      seoChosen?.kind === 'entry'
        ? { collectionId: seoChosen.collectionId, entryId: seoChosen.entryId }
        : shownPost?.kind === 'post'
          ? shownPost.ref
          : null,
    template: workspace ? null : templateMode
  });
  const { page, component } = scope;
  // How far a change to the component open reaches (#3471): "5 placements on 3 pages", "every page".
  const componentReach = component ? componentReachText(st, component.id) : '';
  // Whole site, chosen for the post, layout or component design open now (#1961): never for another, nor a question.
  const openKey = targetKey(scope);
  const wide = !askMode && !!openKey && targetSite === openKey;
  const selLabel = scope.selectionLabel;
  const sel = selLabel?.toLowerCase();
  // A conversation that allowed the whole site starts its next edit there (#1412); a question changes nothing.
  const granted = !askMode && !!conversation && Object.hasOwn(siteGrants, conversation.id);
  // This page chosen from the menu in another conversation, or here before the Yes, gives way to the grant.
  const pick = pagePick.current;
  const pickYields =
    granted &&
    !!conversation &&
    !!pick &&
    pick.setting === ctxChosen &&
    ctxChosen.scope === 'page' &&
    (pick.conversationId !== conversation.id || (grantedAt.current.get(conversation.id) ?? -1) > pick.order);
  // A site still as its starter made it (#3842): its first edit with nothing selected starts from the whole site, as
  // the chip shows before it is sent. A page chosen in the SEO view is what the request is about there. Worked out only
  // while that is in question: the site is read whole for it.
  const starterSite =
    !askMode && !granted && workspace !== 'seo' && ctxChosen.scope === 'selection' && !scope.selection && untouchedSite(st);
  const grantScope = granted
    ? grantedScope(scope, pickYields ? 'selection' : ctxChosen.scope, true, !!conversation && Object.hasOwn(setAside, conversation.id))
    : starterScope(scope, ctxChosen.scope, starterSite);
  const ctxOn = grantScope === ctxChosen.scope ? ctxChosen : { ...ctxChosen, scope: grantScope };
  /** How far the next message goes, as the composer sends it: the selection only while something is selected. */
  const chosen = editScope(scope, ctxOn.scope);
  const toSelection = chosen === 'selection';
  // A message too long for the local model's context (a whole page's copy, pasted) says so while it is written, so it
  // can be split, or the model loaded with more room, before it is sent.
  const localModel = configured && provider?.id === 'local';
  /** The next request may build pages, and so carries the page tools; `pageOnly`: only the open page. */
  const pageTools =
    !askMode &&
    (wide ||
      (toSelection && !!scope.additionalSelections) ||
      (!component && !scope.post && !scope.template && !(toSelection && !!scope.selection && smallToolsCover(st, scope.selection))));
  const pageOnly = !askMode && !wide && chosen === 'page' && !component && !scope.post && !scope.template;
  /** Without the page tools, and no question, component, post or layout: one selected element the small tools cover. */
  const smallSelection = !pageTools && !askMode && !component && !scope.post && !scope.template;
  const headroom =
    localModel && !asking && settings
      ? headroomWarning({
          draft,
          history: replayed,
          contextWindow: settings.ai.local.contextWindow,
          model: contextModel,
          reportedWindow,
          toolMode: settings.ai.local.toolMode,
          pageTools,
          pageOnly,
          site: wide || chosen === 'site',
          selection: smallSelection
        })
      : null;
  // Use one context for the estimate, sending now and the queue.
  const draftContext = (mentions: ReturnType<typeof messageMentions>) =>
    chatContextFor(st, scope, {
      enabled: ctxOn,
      viewport,
      assetIds: images,
      textFiles,
      screenshots: shots,
      mentions,
      copiedComponent: attachedCopy,
      ask: askMode,
      wide
    });
  // Estimate the first recipient of this draft. The actual turn records the model main chose at send time.
  const forecast =
    predictRecipient && configured && settings && conversation && !asking
      ? automaticMeter(
          routeFacts(draftContext(messageMentions(draft)), {
            codeComponent: !askMode && !!component && !!settings.developerMode && !!codeDesign(st, component.id),
            continuesLowerTier: continuesLowerTier(draft, conversation.messages),
            conversationId: conversation.id,
            // As main counts the message it is sent: trimmed.
            text: draft.trim()
          }),
          loaded,
          providers.find((p) => p.id === settings.ai.frontier),
          settings.ai.models,
          offline
        )
      : null;
  const meterOn = predictRecipient
    ? forecast
    : configured && settings && conversation
      ? pinned
        ? deviceMeter(loaded)
        : meterWindow(next, provider, settings.ai.local, reportedWindow)
      : null;
  const meterUsed = meterOn
    ? estimatedContext({
        window: meterOn,
        pageTools,
        pageOnly,
        site: wide || chosen === 'site',
        selection: smallSelection,
        history: meterReplay.words,
        draft: asking ? '' : draft
      })
    : 0;
  // Starters come from what this project holds: the page, the selection, the pages and the images that exist. With a
  // workspace in front of the canvas (the SEO view's Overview or an archive, a post, a component edited everywhere, a
  // collection layout), they come from what it shows instead, never from the page out of sight under it (#2059).
  // A local server or model that failed its last check is said instead, so no starters are offered.
  // Worked out only while the panel shows: they read the page, the selection, the site's images and its search
  // findings, which a hidden panel need not follow. Hidden, it keeps the ones it last showed; shown again, it works
  // them out in that same render.
  const chatShown = aiOpen;
  const suggestions: Array<{ text: string; kind: string }> = !chatShown
    ? shownStarters.current
    : (shownStarters.current = !fresh
        ? []
        : (workspaceStarters({
            state: st,
            scope,
            ask: askMode,
            toSelection,
            developerMode: !!settings?.developerMode,
            seoFindings: scope.seo ? seoFindings : undefined,
            entryNoun: scope.post ? entryNounLower(st.collections[scope.post.collectionId]) : undefined,
            formDestination: startersFormDestination(st)
          }) ??
          (askMode
            ? // A question's strongest use is finding where something is edited, so its starters ask that about what is here.
              page
              ? [
                  selLabel && toSelection && !scope.additionalSelections
                    ? `Where do I change the ${sel} in the Inspector?`
                    : `What can I change on the “${page.title}” page, and where?`,
                  `Which parts of the “${page.title}” page are shared with other pages?`
                ].map((text) => ({ text, kind: 'ask' }))
              : []
            : // Starters are about the page or one element: layers selected together have none of their own (#2064).
              toSelection && scope.additionalSelections
              ? []
              : chatSuggestions({
                  state: st,
                  assetUsage: snap.assetUsage,
                  pageId: page?.id ?? null,
                  selection: workspace ? null : selection,
                  context: { page: ctxOn.page, selection: toSelection },
                  seoFindings,
                  formDestination: startersFormDestination(st)
                }))));
  const stepNow = currentStep(working?.activities);
  // The run strip is the one place that says what a run is doing now: an edit's current step, or its phase. A question
  // says its current step, or "Reading the site" as the dock tab and the canvas say it; that it changes nothing is said
  // under it, with what it is about.
  const askRun = runMode === 'ask';
  const phase =
    runStatus === 'queued'
      ? queuedLabel(queuedAt)
      : runStatus === 'stopping'
        ? askRun
          ? 'Stopping'
          : capturing
            ? 'Stopping the capture'
            : 'Stopping and undoing changes'
        : runStatus === 'awaiting-input'
          ? PHASE['awaiting-input']
          : askRun
            ? (stepNow ?? 'Reading the site')
            : (stepNow ?? PHASE[runStatus ?? ''] ?? 'Thinking');
  // What the run may change, as it stands: once the author allows a wider change, that is the whole site.
  const widened = !!working && turnQuestions(working).some((q) => grantsWider(q, q?.answered));
  // The run's scope is named as it stood when it was sent, so a rename or a removal meanwhile cannot rewrite it.
  if (activeRunId && workingUser?.context && frozenScope.current.run !== activeRunId)
    frozenScope.current = {
      run: activeRunId,
      text: scopeOf(workingUser.context, st),
      from: openFrom(workingUser.context, st) ?? workingUser.context.pageTitle ?? ''
    };
  const sentScope = activeRunId && frozenScope.current.run === activeRunId ? frozenScope.current.text : '';
  // Widened from an entry or a layout, the strip names it, never the page behind it.
  const sentFrom =
    activeRunId && frozenScope.current.run === activeRunId
      ? frozenScope.current.from
      : workingUser?.context
        ? (openFrom(workingUser.context, st) ?? workingUser.context.pageTitle)
        : '';
  const sentText = workingUser?.context
    ? widened && sentFrom
      ? `Whole site, from ${sentFrom}`
      : sentScope || scopeOf(workingUser.context, st)
    : '';
  // A question changes nothing, which its line says first, as its message's caption does.
  const stripDetail = sentText && askRun && workingUser?.context ? readOnlyAbout(workingUser.context, sentText) : sentText;
  // How far an edit reaches, in the composer chip's house hues and with its icon, never in colour alone: amber and the
  // globe for the whole site, plum and the component mark for a component edited everywhere, green and the Layers
  // panel's mark for the shared header or footer. Read from the request as it was sent (and the widening allowed
  // since), never from its words: a page may be called anything.
  const sentCtx = workingUser?.context;
  const sentWhole =
    !!sentCtx &&
    (widened ||
      (sentCtx.mode !== 'ask' && sentCtx.scope === 'site' && !sentCtx.selection) ||
      (sentCtx.mode !== 'ask' &&
        !sentCtx.selectionLabel &&
        typeof sentCtx.component?.name !== 'string' &&
        !(sentCtx.post && typeof sentCtx.post === 'object') &&
        !(sentCtx.template && typeof sentCtx.template === 'object') &&
        !!sentCtx.pageTitle &&
        sentCtx.scope !== 'page'));
  // As scopeOf names it: only an element it can name is said to be in the shared header or footer.
  const sentShell =
    sentCtx?.selection?.owner?.kind === 'shell' && (sentCtx.selectionLabel || sentCtx.selection.instancePath?.length)
      ? sentCtx.selection.owner.id
      : null;
  const stripReach =
    askRun || !sentText ? null : sentWhole ? 'site' : typeof sentCtx?.component?.name === 'string' ? 'def' : sentShell ? 'shared' : null;
  // The running turn's model is said in the strip where it differs from the composer's next one, and while a question
  // waits, when the composer's answer box has no model to show; otherwise the composer names both, and the model menu
  // says what the running request went to.
  // A routed chat's composer names no model (#3866), so the strip says which one routing chose.
  const runModelShown = !!inFlight && (!next || routed || !sameRecipient(inFlight, next) || !!asking);
  // The footnote under a waiting question's answers, when there is something the answers and the composer do not say.
  const askingHint = asking
    ? [
        questionHint(asking.question, reviewing),
        answerElsewhere && inFlight ? `Your answer goes to ${turnModelText(inFlight)}, which asked.` : '',
        draft.trim() || images.length || textFiles.length || shots.length ? 'Your unsent message is kept for afterwards.' : ''
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  // A question waiting in the card below: the strip steps back to status lines over it (another thread's strip never does).
  const stripAsking = waiting && !!asking;
  const stripTarget = stripDetail ? (
    <span className={`run-target${stripReach ? ` ${stripReach}` : ''}`}>
      <StripParts
        text={stripDetail}
        lead={
          stripReach === 'site' ? (
            <Globe aria-hidden="true" />
          ) : stripReach === 'def' ? (
            <Component aria-hidden="true" />
          ) : stripReach === 'shared' ? (
            sentShell === 'footer' ? (
              <PanelBottom aria-hidden="true" />
            ) : (
              <PanelTop aria-hidden="true" />
            )
          ) : null
        }
      />
    </span>
  ) : null;
  // The model it went to, when shown, in the quiet line a turn's model takes under the turn, beside Stop: "GPT-6.2 Sol
  // (OpenAI)".
  const stripModel = inFlight ? (
    runModelShown ? (
      <Tooltip label={fullModelId(inFlight)}>
        <span className="run-model">
          <span className="sr-only">Sent to </span>
          <StripParts text={turnModelText(inFlight)} lead={<Cpu aria-hidden="true" />} />
        </span>
      </Tooltip>
    ) : (
      <span className="sr-only">Sent to {turnModelText(inFlight)}</span>
    )
  ) : null;
  // What a message can attach from Assets: its images and downloadable documents (#1924). A font file is attached by dropping it, not picked here.
  const attachable = Object.values(st.assets.assets)
    .flatMap((a) => {
      const ref = typeof a?.name === 'string' && a.kind !== 'font' ? attachableRef(a) : null;
      return ref ? [{ ...ref, name: a.name }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  /** Add a library image or document to the message (while there is room), or take it out again; the draft stays as it is. */
  const toggleImage = (id: string) => {
    if (!conversation) return;
    const all = getState().chatImages;
    const now = imagesFor(all, conversation.id);
    if (now.includes(id))
      setState({
        chatImages: withImages(
          all,
          conversation.id,
          now.filter((x) => x !== id)
        )
      });
    else {
      const r = attachImage(all, conversation.id, id);
      if (r.outcome === 'full')
        toast(`A message can carry up to ${MAX_CHAT_IMAGES} images and documents. Remove one from the message first.`, 'info');
      else setState({ chatImages: r.images });
    }
    focusComposer();
  };
  /** Choose text files from this computer to attach as source copy (#1925): read once, never imported into Assets. */
  const chooseTextFiles = () => {
    if (!conversation) return;
    setDroppingCount((n) => n + 1);
    void attachTextFilesToChat(() => api.ai.chooseTextFiles(), conversation.id)
      // The composer is focused for them only while it shows their message, and nothing else has taken focus.
      .then(
        ({ added, to }) =>
          added &&
          to === getState().conversation?.id &&
          (document.activeElement === document.body || document.activeElement === taRef.current) &&
          focusComposer()
      )
      .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
  };
  /** Choose pictures from this computer for the message (#4189): imported into Assets as a drop is, then attached. */
  const chooseImages = () => {
    if (!conversation) return;
    setDroppingCount((n) => n + 1);
    void chooseImagesIntoChat(conversation.id)
      .then(
        ({ ids, to }) =>
          ids.length &&
          to === getState().conversation?.id &&
          (document.activeElement === document.body || document.activeElement === taRef.current) &&
          focusComposer()
      )
      .finally(() => setDroppingCount((n) => Math.max(0, n - 1)));
  };
  const addImages = (el: HTMLElement, focusLast = false) => {
    attachMenu.openAt(
      el,
      [
        { heading: 'Add to your message' },
        {
          label: 'Images from your computer…',
          icon: <ImagePlus />,
          description: 'Photos and pictures, added to Assets and attached',
          onSelect: chooseImages
        },
        {
          label: 'Text files…',
          icon: <FileText />,
          description: 'Markdown, text, CSV, TSV or JSON for the AI to read',
          onSelect: chooseTextFiles
        },
        ...(attachable.length
          ? [
              { separator: true },
              { heading: 'From Assets' },
              // Two with the same name are told apart by their IDs, as the message names them; a document says what it is.
              ...imageLabels(attachable).map((i) => ({
                label: i.kind === 'document' ? `${i.label} (${i.format})` : i.label,
                checked: images.includes(i.assetId),
                toggle: true,
                onSelect: () => toggleImage(i.assetId)
              }))
            ]
          : []),
        { separator: true },
        { label: 'Browse in Assets…', onSelect: () => setState({ leftTab: 'assets' }) }
      ],
      'Attach files',
      { focusLast, above: true }
    );
  };
  /** Whether `q` can be answered with a picture: any question but one about scope or where forms send (#1968). */
  const takesImage = (q: WaitingQuestion | null): q is WaitingQuestion => !!q && !q.question.widen && !q.question.formRouting;
  /**
   * Whether `q` can be answered with an image added now, from the computer: never a live-session guest's, whose request
   * the host's own files never reach, nor a variation's, whose draft never sees the site's Assets (#5176,
   * Orchestrator.admitAnswerImage). A library image still answers it.
   */
  const takesNewImage = (q: WaitingQuestion | null): q is WaitingQuestion =>
    takesImage(q) && !msgs.find((m) => m.id === q.messageId)?.guest && runTracked(getState(), q.runId)?.target !== 'draft';
  /** Whether `q` is still the question the AI waits on, unanswered, in the project it was asked in. */
  const stillAsked = (q: WaitingQuestion, opening: string | undefined) => () => {
    const s = getState();
    // An answer already on its way (typed, or a choice) wins: the image is no longer wanted.
    if (answering.current === `${q.runId}:${q.question.id}`) return false;
    // The request that asked, whether or not it is the one holding the app (a question beside an edit, #5169).
    const run = runTracked(s, q.runId);
    if (!opening || s.snapshot?.workspaceKey !== opening || run?.status !== 'awaiting-input') return false;
    // With its thread on screen, the question shown must be this one; with another thread open, main decides (it refuses
    // an answer to any question but the one waiting), so a switch of thread never drops the image.
    return s.conversation?.id !== run.conversationId || waitingQuestion(s.conversation, q.runId, run.status)?.question.id === q.question.id;
  };
  /**
   * Answer `q` with an image added just now (#1968): dropped, pasted or chosen with the app's chooser, imported into
   * Assets beside the request that waits, then given as the answer while that question still waits.
   */
  const answerWithNewImage = (
    q: WaitingQuestion,
    add: (target: { runId: string; questionId: string }, still: () => boolean) => Promise<string | null>
  ) => {
    const still = stillAsked(q, getState().snapshot?.workspaceKey);
    // Never counted as a file being added to the next message: one abandoned for another answer holds nothing up.
    void add({ runId: q.runId, questionId: q.question.id }, still).then((id) => {
      if (!id || !still()) return;
      void answer(q, { assetId: id, name: '' }, false);
      if (document.activeElement === document.body || document.activeElement === taRef.current) focusComposer();
    });
  };
  /** The image menu while a question waits: a library image answers it in one click, or one added from the computer. */
  const answerImages = (el: HTMLElement, q: WaitingQuestion, focusLast = false) => {
    const library = imageLabels(attachable.filter((i) => i.kind !== 'document'));
    attachMenu.openAt(
      el,
      [
        { heading: 'Answer with an image' },
        ...library.map((i) => ({
          label: i.label,
          onSelect: () => {
            void answer(q, i, false);
            focusComposer();
          }
        })),
        ...(library.length && takesNewImage(q) ? [{ separator: true as const }] : []),
        ...(takesNewImage(q)
          ? [
              {
                label: 'Add an image from your computer…',
                onSelect: () => answerWithNewImage(q, (target, still) => importAnswerImage(undefined, target, still))
              }
            ]
          : [])
      ],
      'Answer with an image',
      { focusLast, above: true }
    );
  };
  // The element a message is limited to, named as the agent limits it: an element inside a placed component, by that
  // component, or by the part of it selected.
  const boundary = boundaryOf(st, scope.selection);
  const partOnly = selectsPart(st, scope.selection);
  /** What the next message may change (Edit) or is about (Ask), shown as one chip whose menu holds the other choices.
   *  An element inside a placed component is limited by that component, or the part of it selected (agent/scope.ts),
   *  so it is named by it. A question changes nothing, so it is about the selection or the page, never "the whole site". */
  type ScopeChoice = {
    value: ChatEditScope | 'wide';
    label: string;
    description: string;
    icon: ReactNode;
    title: string;
    chip: string;
    where?: string;
    keepWhere?: boolean;
  };
  // An edit is limited by the containing placement; a question is about the element itself.
  const selName = askMode ? selLabel : (boundary ?? selLabel);
  // Layers selected together (#2064): the chip names them as Layers does ("3 sections"), and its title by the one
  // selected and how many more, as the canvas toolbar does ("Steps with pictures and 2 more").
  const more = scope.additionalSelections?.length ?? 0;
  const groupWho = more > 1 && scope.selection ? `${refLabel(st, scope.selection)} and ${more} more` : selLabel;
  // An entry is called by its collection's own noun (an essay, an advisor): the open one's, or with none open, that of
  // the collection the Content list shows.
  const listedNow = listedCollection(st, listed, openPostRef);
  const openNoun = scope.post ? entryNounLower(st.collections[scope.post.collectionId]) : entryNounLower(listedNow);
  // With none open, a change goes to the whole site (#1424): the chip says nothing is open, and its title how to change
  // one entry alone (open one from the collection shown; a synced one's entries are never changed here).
  const listingName = scope.listing ? `${scope.listing.name} index` : null;
  const emptyWhere = listingName ?? (listedNow ? `no ${openNoun} open` : 'nothing open');
  // From the SEO view's Overview or an archive (#1962), the chip says which, and its title how to change one page alone.
  const seoName = seoViewName(scope.seo);
  const emptyTitle = listingName
    ? `Whole site, from the ${listingName}. This page uses the collection’s settings. To change one entry alone, open it in Content.`
    : seoName
      ? `Whole site, from the ${scope.seo?.view === 'archive' ? `${seoName} archive` : seoName}. To change one page or entry alone, choose it in the SEO list first`
      : listedNow && !isReadOnlyCollection(listedNow)
        ? `Whole site, ${emptyWhere}. To change one ${openNoun} alone, ${nothingOpenStep(listedNow)} first`
        : `Whole site, ${emptyWhere}`;
  // With a post, a layout or a component's design open, an edit keeps to it unless the author chooses the whole site
  // (#1961): what is open stays what "this" means. A question changes nothing, so it is never offered.
  const openName = scope.post
    ? `the ${openNoun} “${scope.post.title || 'Untitled'}”`
    : scope.template
      ? `the ${layoutName(scope.template)}`
      : component
        ? component.name
        : '';
  const sharedSelection =
    !component && scope.selection?.owner.kind === 'shell'
      ? scope.selection.owner.id === 'footer'
        ? 'shared footer'
        : 'shared header'
      : null;
  const shellItself = sharedSelection === `shared ${selName?.toLowerCase()}`;
  const sharedReach = shellItself ? 'Shared across pages' : `In the ${sharedSelection}, across pages`;
  const contentOnly = contentModeOn(st);
  const siteDescription = contentOnly ? 'Text, images, links and entries across the site' : 'Pages, menus, shared styles and collections';
  const wholeFrom: ScopeChoice[] =
    askMode || !openKey
      ? []
      : [
          {
            value: 'wide',
            label: 'Whole site',
            description: siteDescription,
            icon: <Globe />,
            title: `Whole site, from ${openName}`,
            chip: 'Whole site',
            where: `from ${openName}`
          }
        ];
  const scopeOptions: ScopeChoice[] = scope.post
    ? // A post is what the message is about by default. The AI asks before changing more.
      [
        {
          value: 'page' as const,
          label: `This ${openNoun}`,
          description: askMode ? `The ${openNoun} you have open` : 'Its words and details',
          icon: <Pencil />,
          title: askMode ? `The ${openNoun} “${scope.post.title}”` : `Only the ${openNoun} “${scope.post.title}”`,
          chip: scope.post.title,
          where: `this ${openNoun}`,
          keepWhere: true
        },
        ...wholeFrom
      ]
    : scope.empty
      ? // The writer with no post open shows no page: a change reaches the whole site, never the page out of sight under
        // the writer (#895, #1424), and a question reads the site.
        [
          askMode
            ? {
                value: 'page' as const,
                label: 'Whole site',
                description: 'Its entries and pages',
                icon: <Globe />,
                title: listingName
                  ? `The ${listingName}`
                  : seoName
                    ? `The whole site, from the ${scope.seo?.view === 'archive' ? `${seoName} archive` : seoName}`
                    : 'The whole site',
                chip: listingName ?? 'Whole site',
                ...(seoName ? { where: seoName } : {})
              }
            : {
                value: 'site' as const,
                label: 'Whole site',
                description: siteDescription,
                icon: <Globe />,
                title: emptyTitle,
                chip: 'Whole site',
                where: seoName ?? emptyWhere,
                keepWhere: !!listingName
              }
        ]
      : scope.template
        ? // So is a collection's layout: every entry's page shown through it, never the page behind it.
          [
            {
              value: 'page' as const,
              label: 'This layout',
              description: askMode
                ? 'The layout you have open'
                : scope.template.archive
                  ? 'The collection’s listing page'
                  : 'Every entry shown through it',
              icon: <LayoutTemplate />,
              title: askMode
                ? `The ${layoutName(scope.template)}`
                : `Only the ${layoutName(scope.template)}${scope.template.archive ? '' : ', for every entry'}`,
              chip: layoutName(scope.template),
              where: scope.template.archive ? 'the index' : 'every entry',
              keepWhere: true
            },
            ...wholeFrom
          ]
        : component
          ? [
              ...(selLabel
                ? [
                    {
                      value: 'selection' as const,
                      label: selLabel,
                      description: more ? 'These layers wherever the component is used' : 'This element wherever the component is used',
                      icon: <MousePointerClick />,
                      title: askMode ? `${groupWho}, in ${component.name}` : `Only ${groupWho}, in ${component.name} everywhere it is used`,
                      chip: selLabel,
                      where: `${component.name} everywhere`
                    }
                  ]
                : []),
              // The chip says how far a change to the design reaches, as the studio's band does (#3471).
              {
                value: 'site' as const,
                label: `All of ${component.name}`,
                description: 'Everywhere it is used',
                icon: <Component />,
                title: askMode
                  ? `${component.name}, the component you are editing everywhere`
                  : `All of ${component.name}, everywhere it is used`,
                chip: component.name,
                where: componentReach
              },
              ...wholeFrom
            ]
          : page
            ? [
                ...(selLabel && selName
                  ? [
                      {
                        value: 'selection' as const,
                        label: selName,
                        description: sharedSelection
                          ? sharedReach
                          : more
                            ? askMode
                              ? 'The selected layers'
                              : 'Only these layers'
                            : askMode
                              ? 'The selected element'
                              : partOnly
                                ? 'Only this part of the component'
                                : boundary
                                  ? `The component that holds ${selLabel}`
                                  : 'Only this element',
                        icon: <MousePointerClick />,
                        title: sharedSelection
                          ? `${selName}, ${sharedReach.toLowerCase()}`
                          : askMode
                            ? `${groupWho} on ${page.title}`
                            : partOnly
                              ? `Only ${boundary}`
                              : scope.selection?.instancePath.length
                                ? `Only ${boundary ?? 'the component'}, the component containing ${selLabel}`
                                : `Only ${groupWho}`,
                        chip: selName,
                        where: page.title
                      }
                    ]
                  : []),
                {
                  value: 'page' as const,
                  label: 'This page',
                  description: askMode
                    ? `${page.title}, as a whole`
                    : contentOnly
                      ? `Content on ${page.title}`
                      : `Sections and settings on ${page.title}`,
                  icon: <FileText />,
                  title: `This page: ${page.title}`,
                  chip: page.title
                },
                ...(askMode
                  ? []
                  : [
                      {
                        value: 'site' as const,
                        label: 'Whole site',
                        description: siteDescription,
                        icon: <Globe />,
                        title: `Whole site, from ${page.title}`,
                        chip: 'Whole site',
                        where: `from ${page.title}`
                      }
                    ])
              ]
            : [];
  const scopeValue: ScopeChoice['value'] = wide
    ? 'wide'
    : scope.empty
      ? askMode
        ? 'page'
        : 'site'
      : component
        ? toSelection
          ? 'selection'
          : 'site'
        : askMode && chosen === 'site'
          ? 'page'
          : chosen;
  const found = scopeOptions.find((o) => o.value === scopeValue) ?? scopeOptions[0] ?? null;
  // A selection in the shared header or footer reaches every page, so the chip says so in words, not only in green.
  const shell = found?.value === 'selection' ? sharedSelection : null;
  const scopeNow = found && shell ? { ...found, where: shellItself ? 'across pages' : shell } : found;
  const [editHeading, editDetail] = editPrompt(found?.value ?? scopeValue, scope, { shell, openNoun, contentOnly, partOnly, boundary });
  // A question changes nothing, so what it is about is shown, not chosen: the element or page the next edit would
  // start from (switch to Edit to change it). Ask never rewrites the Edit choice.
  const scopeChoices = askMode ? (scopeNow ? [scopeNow] : []) : scopeOptions;
  // The chip says how far an edit reaches in the house hues: plum for a component edited everywhere, amber for the
  // whole site, green for the shared header or footer. A question changes nothing, so it stays neutral.
  const keepWhere = scopeNow?.keepWhere && !shell ? ' keep-where' : '';
  const scopeTone =
    askMode || !scopeNow ? '' : wide ? ' site' : component ? ' def' : scopeNow.value === 'site' ? ' site' : shell ? ' shared' : '';
  // The target leads the chip; the page it starts from is context, so when the two don't fit beside Edit or Ask the page
  // goes as a whole word rather than as a stub, and the chip keeps hugging its words. A reach whose second word says
  // what it means (the shared header, a component everywhere, a post) keeps it and shrinks instead.
  const targetRow = useRef<HTMLDivElement | null>(null);
  const targetSeen = useRef<ResizeObserver | null>(null);
  const [targetRowWidth, setTargetRowWidth] = useState(0);
  const targetRowRef = useCallback((row: HTMLDivElement | null) => {
    targetSeen.current?.disconnect();
    targetSeen.current = null;
    targetRow.current = row;
    if (!row) return;
    targetSeen.current = new ResizeObserver(() => setTargetRowWidth(row.clientWidth));
    targetSeen.current.observe(row);
  }, []);
  const [dropWhere, setDropWhere] = useState(false);
  const whereDroppable = !!scopeNow?.where && !keepWhere && !shell && !component;
  // Whenever the room or the words change, it is tried whole first, then measured.
  useLayoutEffect(() => setDropWhere(false), [targetRowWidth, scopeNow?.chip, scopeNow?.where, askMode]);
  useLayoutEffect(() => {
    if (dropWhere || !whereDroppable) return;
    const chip = targetRow.current?.querySelector<HTMLElement>('.scope-chip');
    const cut = (el: Element | null | undefined) => !!el && el.scrollWidth > el.clientWidth + 1;
    if (cut(chip?.querySelector('.scope-label')) || cut(chip?.querySelector('.scope-where'))) setDropWhere(true);
  }, [dropWhere, whereDroppable, targetRowWidth, scopeNow?.chip, scopeNow?.where, askMode]);
  const whereShown = scopeNow?.where && !(whereDroppable && dropWhere) ? scopeNow.where : '';
  /** The chip's name: its visible words first, then the full sentence of what it allows. */
  const scopeName = scopeNow
    ? `${askMode ? 'Your question is about' : 'What the AI may change'}: ${scopeNow.chip}${scopeNow.where ? `, ${scopeNow.where}` : ''}`
    : '';
  const openScopeMenu = (el: HTMLElement, focusLast = false) =>
    scopeMenu.openAt(
      el,
      [
        { heading: askMode ? 'Your question is about' : 'What the AI may change' },
        ...scopeOptions.map((o) => ({
          label: o.label,
          description: o.description,
          ariaLabel: o.title,
          icon: o.icon,
          checked: o.value === scopeNow?.value,
          onSelect: () => {
            // Whole site for what is open, or back to it: the page's own choice and the conversation's grant stay as they are.
            if (o.value === 'wide' || scope.post || scope.template) {
              setState({ chatTargetSite: o.value === 'wide' ? openKey : null });
              focusComposer();
              return;
            }
            if (conversation) starterWidened.current.delete(conversation.id);
            widenedHere.current = null;
            setAnnounce((said) => (said === WIDENED_SAY ? '' : said));
            // Choosing the page by hand narrows a conversation that allowed the whole site, for good (#1412): the one shown
            // when it is chosen, which a menu left open across a switch may not have been opened on.
            const now = getState();
            const here = now.conversation;
            const grants = now.chatSiteGrants;
            const narrows = o.value === 'page' && !!here;
            if (narrows) narrowings.current.set(here.id, (narrowings.current.get(here.id) ?? 0) + 1);
            const narrowed = narrows ? withoutKey(grants, here.id) : grants;
            const setting = { ...now.chatContextEnabled, scope: o.value };
            pagePick.current = narrows ? { setting, conversationId: here.id, order: ++order.current } : null;
            // The grant's end takes what it set aside with it, so a later one starts from what stands then (#2787).
            setState({
              chatContextEnabled: setting,
              chatTargetSite: null,
              ...(narrowed !== grants ? { chatSiteGrants: narrowed } : {}),
              ...(narrows ? { chatSetAside: withoutKey(now.chatSetAside, here.id) } : {})
            });
            focusComposer();
          }
        }))
      ],
      askMode ? 'Your question is about' : 'What the AI may change',
      { focusLast, above: true }
    );
  const pickMode = (v: 'edit' | 'ask') => {
    setState({ chatMode: v });
    saveLocal({ chatMode: v });
    focusComposer();
  };
  const openModeMenu = (el: HTMLElement, focusLast = false) => {
    modeMenu.openAt(
      el,
      [
        {
          label: 'Edit',
          description: 'Makes the changes you describe',
          icon: <Pencil />,
          checked: !askMode,
          onSelect: () => pickMode('edit')
        },
        {
          label: 'Ask',
          description: 'Answers without changing anything',
          icon: <MessageCircleQuestionMark />,
          checked: askMode,
          onSelect: () => pickMode('ask')
        }
      ],
      'What your next message does',
      { focusLast, above: true }
    );
  };
  const openSettings = () => setState({ modal: { kind: 'settings', tab: 'ai' } });
  /**
   * Working without AI, said where AI is first met (#3385): the same switch as App settings' AI features. The column goes
   * with it (the editor moves focus to the panel in its place), and the notice says where to turn it back on, with Undo.
   */
  const turnAiOff = () =>
    void setAiFeatures(false).then((saved) => {
      if (saved)
        toast('AI features are off. Turn them back on in App settings › AI assistant.', 'info', {
          label: 'Undo',
          run: () => void setAiFeatures(true).then((on) => on && layoutChange({ aiOpen: true, dockOpen: false }))
        });
    });
  /** Settings at one provider's setup: its key, or the local server. */
  const openProviderSettings = (p: ProviderId) => setState({ modal: { kind: 'settings', tab: 'ai', provider: p } });
  /**
   * This conversation's model (#3393): a pick here changes no other chat and not the default (Make default, or Settings,
   * does). It is kept with the conversation's ID, and a local one with its server.
   * `first`: for Automatic, the model the server listed first just now, which the next message goes to.
   */
  const chooseModel = (row: Extract<ModelPickerRow, { kind: 'model' }>, first?: string) => {
    const now = getState();
    if (!now.conversation || !now.settings) return;
    const pick: ChatModel = {
      provider: row.provider,
      id: row.id,
      ...(row.provider === 'local' ? { localServer: localServerKey(now.settings.ai.local.baseURL) } : {})
    };
    setState({ chatModels: { ...now.chatModels, [now.conversation.id]: pick } });
    storePick(now.conversation.id, pick);
    // The composer's own answer from the server may be older than the list just shown: the next message names this one.
    if (first && row.provider === 'local' && row.id === null) {
      probeSeq.current++;
      setServerModel({ baseURL: now.settings.ai.local.baseURL, id: first });
    }
  };
  /** Automatic routing or SiteOrigin Studio's own loaded weights for this chat alone. */
  const chooseChat = (pick: ChatModel) => {
    const now = getState();
    if (!now.conversation) return;
    setState({ chatModels: { ...now.chatModels, [now.conversation.id]: pick } });
    storePick(now.conversation.id, pick);
    focusComposer();
  };
  /**
   * The empty chat's free choice (#3865): SiteOrigin AI becomes this chat's model, like any pick from the model menu.
   * The default model, which other chats and the code editor's repairs use, is left alone: making it the default is
   * the model menu's Make default, or Settings'. Nothing is sent until a message.
   */
  const useFreeTier = () => {
    const now = getState();
    if (!now.conversation) return;
    const pick: ChatModel = { provider: 'siteorigin', id: SITEORIGIN_AI_MODEL.id };
    setState({ chatModels: { ...now.chatModels, [now.conversation.id]: pick } });
    storePick(now.conversation.id, pick);
    focusComposer();
  };
  /** Make this conversation's model the one new chats start with. */
  const makeDefault = async (m: ChatModel, label: string) => {
    const ai = getState().settings?.ai;
    if (!ai) return;
    try {
      await saveSettings(defaultPatch(m, ai));
      toast(`New chats now start with ${label}.`, 'info');
    } catch (e) {
      toast(`The default model could not be changed: ${e instanceof Error ? e.message : 'try again'}.`, 'error');
    }
  };
  // What the open model menu reads each time Chat renders, so its rows follow the local server's answer and a send.
  const pickerSource = useRef({ providers, ai: chatSettings, chatModel, defaultModel, localListing, sending, inFlight, device });
  pickerSource.current = { providers, ai: chatSettings, chatModel, defaultModel, localListing, sending, inFlight, device };
  const modelItems = () => {
    const {
      providers: list,
      ai,
      chatModel: mine,
      defaultModel: def,
      localListing: local,
      device: ready,
      sending: busy,
      inFlight: running
    } = pickerSource.current;
    if (!ai) return [];
    // The model the running request went to, which may differ from the next message's: a fact, not a choice.
    const thisRequest: MenuItem[] = running
      ? [{ heading: 'This request' }, { id: 'running', label: turnModelText(running), info: true }, { separator: true }]
      : [];
    const rows = modelPickerRows(list, ai, local, !!mine?.routed, mine?.onDevice ? 'selected' : ready ? 'available' : undefined);
    const isDefault = (row: Extract<ModelPickerRow, { kind: 'model' | 'routing' }>) =>
      !!def && (row.kind === 'routing' ? !!def.routed : sameChatModel({ provider: row.provider, id: row.id }, def));
    // A provider that can't take a message is one row under its own heading after the ones that can, named once, with
    // the step that sets it up in the words Settings' Providers list uses (#3393).
    const unready = new Set(rows.filter((r) => r.kind === 'setup').map((r) => r.provider));
    const setup: MenuItem[] = rows
      .filter((r): r is Extract<ModelPickerRow, { kind: 'setup' }> => r.kind === 'setup')
      .map((row) => ({
        id: `s-${row.provider}`,
        label: row.label,
        description: row.reason,
        action: row.action,
        ariaLabel: `${row.label}, ${row.reason}: ${row.action}`,
        onSelect: () => openProviderSettings(row.provider)
      }));
    const items: MenuItem[] = rows
      .filter((r) => r.kind !== 'setup' && !(r.kind === 'heading' && unready.has(r.provider)))
      .map((row): MenuItem => {
        // Automatic (#3866): this chat's requests each go to the tier that suits them.
        if (row.kind === 'routing')
          return {
            id: 'routing',
            label: row.label,
            description: row.description,
            ariaLabel: `${row.label}: ${row.description}${isDefault(row) ? ', the default for new chats' : ''}`,
            badge: isDefault(row) ? 'Default' : undefined,
            checked: row.checked,
            disabled: busy || undefined,
            onSelect: () => chooseChat({ ...ROUTED_CHAT })
          };
        if (row.kind === 'heading') return { id: `h-${row.provider}`, heading: row.label };
        if (row.kind === 'info') return { id: `i-${row.provider}`, label: row.label, info: true };
        if (row.kind === 'setup') return { id: `s-${row.provider}`, label: row.label };
        return {
          id: `m-${row.provider}-${row.id ?? ''}`,
          label: row.label,
          description: row.description,
          ariaLabel: `${row.label}, ${providerLabel(row.provider, row.provider === 'local' ? localServerKey(ai.local.baseURL) : null)}${isDefault(row) ? ', the default for new chats' : ''}`,
          // The model new chats start with is named, so this chat's own model is told apart from it.
          badge: isDefault(row) ? 'Default' : undefined,
          checked: row.checked,
          // The message being sent names the model it was written for; a choice waits until it has gone. A model the
          // server no longer lists stays shown while it is this chat's, but can't be chosen again.
          disabled: busy || row.description === 'Not listed by the server now' || undefined,
          onSelect: () => {
            void chooseModel(row, local.state === 'listed' ? local.models[0] : undefined);
            focusComposer();
          }
        };
      });
    // A direct pick belongs only to this conversation. Never save the weights as a server model or escalate a turn.
    if (ready) {
      const label = localStudentName(ready);
      items.splice(rows[0]?.kind === 'routing' ? 1 : 0, 0, {
        id: 'device',
        label,
        description: 'On this computer only',
        ariaLabel: `${label} on this computer only`,
        checked: mine?.onDevice === ready,
        disabled: busy || undefined,
        onSelect: () => chooseChat(deviceChat(ready))
      });
    }
    // A pick here is this chat's alone: the menu says so, and offers to make this chat's model the default.
    const chosen = rows.find(
      (r): r is Extract<ModelPickerRow, { kind: 'model' | 'routing' }> => (r.kind === 'model' || r.kind === 'routing') && r.checked
    );
    // A model the server no longer lists can stay this chat's, but is not made anyone else's.
    const promote: MenuItem[] =
      mine && chosen && !isDefault(chosen) && chosen.description !== 'Not listed by the server now'
        ? [
            {
              id: 'make-default',
              label: chosen.kind === 'routing' ? 'Make Automatic the default' : `Make ${chosen.label} the default`,
              description: 'New chats start with it',
              disabled: busy || undefined,
              onSelect: () => void makeDefault(mine, chosen.kind === 'routing' ? 'Automatic routing' : chosen.label)
            }
          ]
        : [];
    // What a pick changes is said before the choices: this chat alone.
    const scope: MenuItem = { id: 'scope', label: 'Your pick changes this chat only.', info: true };
    return [
      ...thisRequest,
      scope,
      ...items,
      ...(setup.length ? [{ heading: 'Needs setup' }, ...setup] : []),
      { separator: true },
      ...promote,
      { id: 'manage', label: 'Default model and providers…', icon: <Settings2 />, onSelect: openSettings }
    ];
  };
  /** The local server's models, asked each time the menu opens; only the newest answer is kept. */
  const listLocalModels = () => {
    const seq = ++listingSeq.current;
    setLocalListing({ state: 'loading' });
    void api.ai.localModels().then(
      (r) =>
        seq === listingSeq.current &&
        setLocalListing({ state: 'listed', ok: r.ok, models: r.models, server: r.server, message: r.message }),
      () => seq === listingSeq.current && setLocalListing({ state: 'listed', ok: false, models: [] })
    );
  };
  // The local server's models are asked while the menu is up: when it opens, when Local model becomes set up (the
  // statuses asked as it opened can say so), and when the saved server changes. An answer after it closes is dropped.
  const modelMenuOpen = modelMenu.isOpen;
  const localSetUp = providers.some((p) => p.id === 'local' && p.configured);
  useEffect(() => {
    if (!modelMenuOpen || !localSetUp) return;
    listLocalModels();
    return () => void listingSeq.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelMenuOpen, localSetUp, localBaseURL]);
  const openModelMenu = (el: HTMLElement, focusLast = false) => {
    // A key saved or a server set up since the panel last asked shows in the menu once the statuses answer.
    if (!modelMenu.isOpen) void refreshProviders();
    modelMenu.openAt(el, modelItems, 'Model for this chat', { focusLast, above: true });
  };
  // The model for the next message, which may differ from the one a running turn went to. The model is the part that
  // changes between requests, so it gets the room; the provider is in its name and title. It opens the model menu in
  // place: the composer chooses the model, and Settings only sets the providers up (#954).
  // Before a provider is connected, or after this conversation's was removed: another provider already set up is offered
  // by what it is, a connected model, not by the name of the model that cannot be reached.
  const connectedModelButton = (primary: boolean, small = false) => (
    <button
      type="button"
      className={`btn${small ? ' btn-sm' : ''}${primary ? ' btn-primary' : ' btn-ghost'} connected-model`}
      {...modelMenu.triggerProps()}
      onClick={(e) => openModelMenu(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        openModelMenu(e.currentTarget, e.key === 'ArrowUp');
      }}
    >
      <Cpu aria-hidden="true" />
      Choose another model
      <ChevronDown className="caret" aria-hidden="true" />
    </button>
  );
  // A routed chat (#3866) is named Automatic: routing chooses each request's model, which its turn then says.
  const modelButton = next ? (
    <Tooltip
      label="Change this chat’s model"
      state={
        routed
          ? 'This chat: Automatic. Each request goes to the model that suits it.'
          : `This chat: ${pinned ? recipientText(next) : recipientText({ ...next, label: fullModelId(next) ?? next.label })}`
      }
    >
      <button
        type="button"
        className="btn btn-sm btn-ghost composer-model"
        aria-label={`${pending && runModelShown ? 'Next: ' : 'This chat: '}${routed ? 'Automatic' : pinned ? recipientText(next) : next.id ? `${next.label}, ${providerLabel(next.provider, next.localServer)}` : providerLabel(next.provider, next.localServer)}. Change this chat’s model`}
        {...modelMenu.triggerProps()}
        onClick={(e) => openModelMenu(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          openModelMenu(e.currentTarget, e.key === 'ArrowUp');
        }}
      >
        <span className="label">
          {/* Shown while the run strip names the running turn's model, so the two are told apart. */}
          {pending && runModelShown ? 'Next: ' : ''}
          {/* A server on another machine says so even where the model alone has the room. */}
          {routed
            ? 'Automatic'
            : next.id
              ? `${remoteServerHost(next.localServer) ? 'Remote: ' : ''}${next.label}`
              : providerLabel(next.provider, next.localServer)}
        </span>
        <ChevronDown className="caret" aria-hidden="true" />
      </button>
    </Tooltip>
  ) : null;
  const focusComposer = () => requestAnimationFrame(() => taRef.current?.focus());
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

  /** Answer the waiting question, with a choice, an offered picture or the composer's text. Each question takes one answer. */
  const answer = async (q: WaitingQuestion, value: string | ChatImageRef, typed: boolean) => {
    const key = `${q.runId}:${q.question.id}`;
    if ((typeof value === 'string' && !value.trim()) || answering.current === key) return;
    answering.current = key;
    if (typed) answeredAt.current = Date.now();
    // Allowing the whole site holds for the rest of the conversation it was allowed in (#1412), unless the author has
    // narrowed it, or left the project, while the answer was on its way. A guest's turn widens that turn alone.
    const asked = getState().conversation;
    const grant =
      asked &&
      grantsWider(q.question, typeof value === 'string' ? value.trim() : null) &&
      !asked.messages.find((m) => m.id === q.messageId)?.guest
        ? { workspaceKey: getState().snapshot?.workspaceKey, conversationId: asked.id, at: narrowings.current.get(asked.id) ?? 0 }
        : null;
    // What is selected as it is allowed does not narrow the next edits (#2787). Noted before the answer goes, so
    // anything the author selects or chooses while it is on its way ends it.
    // Previewing, what stands is what Edit will select again.
    const { selection: picked, layerSet: pickedLayers, mode, previewReturn } = getState();
    const back = mode === 'preview' ? previewReturn : null;
    const standing = !grant
      ? null
      : picked
        ? canvasTarget(picked, pickedLayers)
        : back
          ? canvasTarget(back.ref, back.layers ?? null)
          : null;
    const noted =
      grant && Object.hasOwn(getState().chatSetAside, grant.conversationId) ? getState().chatSetAside[grant.conversationId] : null;
    if (grant && standing) setState({ chatSetAside: { ...getState().chatSetAside, [grant.conversationId]: standing } });
    const ok = await api.ai
      .answer(q.runId, q.question.id, typeof value === 'string' ? value.trim() : { assetId: value.assetId })
      .catch(() => false);
    if (
      ok &&
      grant &&
      grant.at === (narrowings.current.get(grant.conversationId) ?? 0) &&
      getState().snapshot?.workspaceKey === grant.workspaceKey
    ) {
      // Later than This page chosen before it in the same conversation, so that choice gives way (see pagePick).
      grantedAt.current.set(grant.conversationId, ++order.current);
      setState({ chatSiteGrants: { ...getState().chatSiteGrants, [grant.conversationId]: true } });
    }
    if (!ok) {
      // A refused answer puts back what an earlier Yes noted, unless the author has chosen again meanwhile.
      const aside = getState().chatSetAside;
      if (grant && standing && aside[grant.conversationId] === standing)
        setState({ chatSetAside: noted === null ? withoutKey(aside, grant.conversationId) : { ...aside, [grant.conversationId]: noted } });
      if (answering.current === key) {
        answering.current = null;
        answeredAt.current = 0;
      }
      // Refused while the same question still waits (the app could not deliver it): say so, and keep the text.
      const s = getState();
      const here = shownRun(s);
      if (waitingQuestion(s.conversation, here?.runId ?? null, here?.status ?? null)?.question.id === q.question.id)
        toast('Your answer could not be sent. Try again.', 'error');
      return;
    }
    // The typed answer is sent: clear it, unless more was typed meanwhile (that question is answered either way).
    if (typed) setAnswerBox((b) => (b.key === key ? { key, text: '' } : b));
    // Acknowledged only while the run is still going, so it never replaces the outcome if that arrived first.
    const after = getState();
    if (!after.conversation?.messages.some((x) => x.runId === q.runId && x.result) && !announced.current.has(`${q.runId}:done`))
      sayOnce(`${key}:answered`, 'Answer sent. The AI is continuing.');
  };

  /** `context` replaces the editor's own (and its images), for a message that continues an earlier request. True once
   *  the request has started. */
  /** What the composer does with each change to its text: the answer to a waiting question, or the draft. */
  /** What the composer held after the author's last edit of it (typing, a cut, the field's own Undo), or null before any. */
  const typedValue = useRef<string | null>(null);
  /** The conversation that edit was in: another's box holds no draft of its own to undo until it is edited. */
  const typedIn = useRef<string | undefined>(undefined);
  const typed = (box: HTMLTextAreaElement, input?: string) => {
    let edited = true;
    // The `/` menu an edit leaves starts at its first row: Enter never runs a row picked out over earlier words.
    setSlashActive({ key: '', i: 0 });
    if (asking && askingKey) setAnswerBox({ key: askingKey, text: box.value });
    else {
      // Editing the message that came back makes its next Enter a deliberate send.
      answeredAt.current = 0;
      const typedAt = box.selectionStart === box.selectionEnd ? box.selectionStart : null;
      const was = selectChatDraft(getState()) || menuPrefix;
      if (menuPrefix) setMenuPrefix('');
      const next = mentionBox.read(box.value, typedAt, was, input);
      // An edit by hand (dictation's own are told where it makes them): a correction of dictated words, perhaps.
      if (!dictationWriting.current)
        learner.typed(
          conversation?.id ?? '',
          shownDraft(was).text,
          next.shown.text,
          next.caret,
          input === 'historyUndo' || input === 'historyRedo'
        );
      // An Undo or Redo of words this draft never held leaves it as it was, and is no edit of it.
      edited = !next.kept;
      setChatDraft(conversation?.id, next.draft);
      const at = next.caret;
      if (next.shown.text !== box.value && at !== null) caretAfterPick.current = { text: next.shown.text, caret: at };
      setCaret(at);
      // An `@` put away with Escape stays away only while it is being typed after.
      if (mentionShut !== null && mentionQuery(next.draft, at === null ? null : draftOffset(next.shown, at))?.start !== mentionShut)
        setMentionShut(null);
    }
    if (edited) {
      typedValue.current = box.value;
      typedIn.current = conversation?.id;
    }
    sizeToFit(box);
  };

  /** The `@` being typed and the rows its menu offers, while the message box has focus and no question waits. */
  const typedMention: MentionQuery | null =
    !asking && conversation && boxFocused ? mentionQuery(boxDraft, caret === null ? null : draftOffset(mentionBox.shown, caret)) : null;
  // One put away with Escape is not searched for at all.
  const mention = typedMention && mentionShut !== typedMention.start ? typedMention : null;
  const mentionPage = scope.page?.id ?? pageId ?? null;
  threadsWanted.current = mention && conversation ? `${snap.workspaceKey}:${conversation.id}:${mention.start}` : null;
  const threads = mentionThreads && mentionThreads.key === threadsWanted.current ? mentionThreads.list : undefined;
  const mentionRows: MentionOption[] = (() => {
    if (!mention) return [];
    const m = mentionMemo.current;
    if (m.state === st && m.query === mention.query && m.pageId === mentionPage && m.text === composerText && m.threads === threads)
      return m.rows;
    const rows = mentionOptions(st, mention.query, {
      pageId: mentionPage,
      text: composerText,
      conversations: threads,
      conversationId: conversation?.id
    });
    mentionMemo.current = { state: st, query: mention.query, pageId: mentionPage, text: composerText, threads, rows };
    return rows;
  })();
  const mentionOpen = !!mention && mentionMenuShows(mention.query, mentionRows.length);
  // The conversations arriving can move their group to the front, so the highlighted row starts over (#5409).
  const mentionKey = mention ? `${mention.start}:${mention.query}:${threads ? 'c' : ''}` : '';
  const mentionAt = mentionActive.key === mentionKey ? Math.min(mentionActive.i, Math.max(0, mentionRows.length - 1)) : 0;
  const mentionOption = (i: number) => `${mentionListId}-o${i}`;
  /** Write the chosen item in place of the `@` being typed, as its token, shown by its name, with the caret after it. As the
   *  box's own edit where it can be, so the box's Undo takes it out again. */
  const pickMention = (row: MentionOption | undefined) => {
    if (!row || !mention || !conversation) return;
    const next = insertMention(boxDraft, mention, row.mention);
    answeredAt.current = 0;
    const before = mentionBox.shown;
    const after = shownDraft(next.text);
    const start = shownOffset(before, mention.start);
    const end = shownOffset(before, mention.end);
    const caretAt = shownOffset(after, next.caret);
    const edit = {
      start,
      end,
      shown: after.text.slice(start, after.text.length - (before.text.length - end)),
      draft: next.text.slice(mention.start, next.text.length - (boxDraft.length - mention.end))
    };
    const ta = taRef.current;
    if (ta && mentionBox.write(ta, edit)) {
      ta.setSelectionRange(caretAt, caretAt);
      setCaret(caretAt);
      return;
    }
    caretAfterPick.current = { text: after.text, caret: caretAt };
    setChatDraft(conversation.id, next.text);
    setCaret(caretAt);
  };

  /** The commands the `/` menu offers (#4542). A waiting question takes `/` as the start of an answer, so none then. */
  const canLeaveChat = !!(msgs.length || conversation?.named || images.length || shots.length || textFiles.length || attachedCopy);
  const slashTyped =
    !asking && !waiting && conversation
      ? slashMatches(boxDraft, {
          hasMessages: !!msgs.length,
          canLeave: canLeaveChat,
          canBranch: !!latestReply && !turnBlocked,
          canCompare: branched
        })
      : [];
  // Put away, it stays away only while what it was put away over is being typed after.
  const slashAway = !!slashShut && slashShut.conversationId === conversation?.id;
  if (slashAway && !draft.startsWith(slashShut.draft)) setSlashShut(null);
  const slashOpen = boxFocused && slashTyped.length > 0 && !(slashAway && draft.startsWith(slashShut.draft));
  const slashKey = `${conversation?.id}:${draft}`;
  const slashAt = slashActive.key === slashKey ? Math.min(slashActive.i, Math.max(0, slashTyped.length - 1)) : 0;
  const slashOption = (i: number) => `${slashListId}-o${i}`;
  const openShortcut = (prefix: '@' | '/') => {
    if (selectChatDraft(getState()) || !taRef.current) return;
    taRef.current.focus();
    setMentionShut(null);
    setSlashShut(null);
    setMentionActive({ key: '', i: 0 });
    setSlashActive({ key: '', i: 0 });
    caretAfterPick.current = { text: prefix, caret: 1 };
    setCaret(1);
    setMenuPrefix(prefix);
  };
  /** Write the command's whole name in place of what was typed of it, as the box's own edit so its Undo takes it back. */
  const completeCommand = ({ text }: SlashCommand) => {
    if (!conversation || draft === text) return;
    answeredAt.current = 0;
    const ta = taRef.current;
    if (ta && mentionBox.write(ta, { start: 0, end: mentionBox.shown.text.length, shown: text, draft: text })) {
      ta.setSelectionRange(text.length, text.length);
      setCaret(text.length);
      return;
    }
    caretAfterPick.current = { text, caret: text.length };
    setChatDraft(conversation.id, text);
    setCaret(text.length);
  };
  const pickCommand = (row: SlashCommand | undefined) => {
    if (!row) return;
    completeCommand(row);
    dictation.cancel();
    runCommand(row.name);
  };

  /**
   * The chip of the message whose popover is open (#4544): a design token's, to swap it, or a component's, to attach its
   * props, variants and slots. Held with the draft it was opened over, and put away once the draft is another.
   */
  const [chip, setChip] = useState<{
    conversationId: string;
    draft: string;
    start: number;
    anchor: ChipAnchor;
    /** The component prop whose value is being typed. */
    prop?: { key: string; label: string };
    /** A file or code chip's preview shown while the pointer rests on it (#4545): it takes no focus. */
    peek?: boolean;
  } | null>(null);
  /** Whether the message holds a chip that opens a popover, so the box says how to open it from the keys. */
  const chipKeys = mentionBox.shown.mentions.some((m) => chipOpens(m.mention));
  const chipAt =
    chip && !asking && conversation && chip.conversationId === conversation.id && chip.draft === draft
      ? (mentionBox.shown.mentions.find((m) => m.start === chip.start && chipOpens(m.mention)) ?? null)
      : null;
  /**
   * Open the popover of the chip at `caret` of the box: the one under `point` when a click put the caret there, else
   * the one the caret is at (Alt+Down). True when one opened.
   */
  const openChip = (caret: number, point?: { x: number; y: number }): boolean => {
    const ta = taRef.current;
    if (!ta || !conversation || asking || ta.readOnly || ta.value !== mentionBox.shown.text) return false;
    const rectsOf = (m: ShownMention) => [
      ...(ta.parentElement?.querySelector(`.composer-marks mark[data-start="${m.start}"]`)?.getClientRects() ?? [])
    ];
    let found: { m: ShownMention; r: DOMRect } | null = null;
    if (point) {
      for (const m of mentionBox.shown.mentions) {
        if (caret < m.start || caret > m.end || !chipOpens(m.mention)) continue;
        // The line of the chip that was pressed, for one that wraps.
        const r = rectsOf(m).find(
          (b) => point.x >= b.left - 1 && point.x <= b.right + 1 && point.y >= b.top - 1 && point.y <= b.bottom + 1
        );
        if (r) {
          found = { m, r };
          break;
        }
      }
    } else {
      const m = mentionAtCaret(mentionBox.shown, caret);
      const r = m && chipOpens(m.mention) ? rectsOf(m).at(-1) : undefined;
      if (m && r) found = { m, r };
    }
    if (!found) return false;
    const named = found.m.mention;
    // A chip naming a token or component no longer in the site has nothing to list.
    if (
      named.kind === 'token' ? !tokenSiblings(st, named.tokenId) : named.kind === 'component' && !componentDetails(st, named.definitionId)
    )
      return false;
    const { left, top, width, height } = found.r;
    setChip({ conversationId: conversation.id, draft, start: found.m.start, anchor: { left, top, width, height } });
    // An `@` being typed beside the chip stays put away when the cursor comes back, so Enter never writes it in.
    if (typedMention) setMentionShut(typedMention.start);
    return true;
  };
  /**
   * The preview of the file or code chip under the pointer (#4545), shown as it rests there and put away once it leaves:
   * never over a popover opened on purpose, nor while the message is being written in an input method.
   */
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (peekTimer.current && clearTimeout(peekTimer.current)), []);
  const peekChip = (point: { x: number; y: number } | null) => {
    if (peekTimer.current) clearTimeout(peekTimer.current);
    peekTimer.current = null;
    const ta = taRef.current;
    if (chip && !chip.peek) return;
    const hit =
      point && ta && conversation && !asking && ta.value === mentionBox.shown.text
        ? mentionBox.shown.mentions
            .filter((m) => m.mention.kind === 'file' || m.mention.kind === 'code')
            .flatMap((m) =>
              [...(ta.parentElement?.querySelector(`.composer-marks mark[data-start="${m.start}"]`)?.getClientRects() ?? [])]
                .filter((b) => point.x >= b.left && point.x <= b.right && point.y >= b.top && point.y <= b.bottom)
                .map((r) => ({ m, r }))
            )[0]
        : undefined;
    if (!hit) {
      if (chip?.peek) setChip(null);
      return;
    }
    if (chip?.peek && chip.start === hit.m.start) return;
    const { left, top, width, height } = hit.r;
    const opened = { conversationId: conversation!.id, draft, start: hit.m.start, anchor: { left, top, width, height }, peek: true };
    // As a tooltip waits before it shows; straight away when moving from one chip's preview to another's.
    if (chip?.peek) setChip(opened);
    else peekTimer.current = setTimeout(() => setChip((c) => (c && !c.peek ? c : opened)), 300);
  };
  /** Put the chip's popover away: with the cursor back in the message (`back`), or wherever a press outside put focus. */
  const closeChip = (back: boolean) => {
    setChip(null);
    if (back) taRef.current?.focus({ preventScroll: true });
  };
  /** Make a chip's edit as the box's own, so one Undo takes it out, with the cursor back in the message after it. */
  const chipEdit = (at: ShownMention, make: (m: ShownMention) => ChipEdit) => {
    const opened = chip;
    setChip(null);
    // Only the draft the popover was opened over, in its own conversation: never one shown since, however it reads.
    const now = getState();
    if (!conversation || !opened || now.conversation?.id !== opened.conversationId || conversation.id !== opened.conversationId) return;
    if (selectChatDraft(now) !== opened.draft || taRef.current?.readOnly) return;
    const ce = make(at);
    answeredAt.current = 0;
    const ta = taRef.current;
    if (ta) {
      ta.focus({ preventScroll: true });
      if (mentionBox.write(ta, ce.edit)) {
        ta.setSelectionRange(ce.caret, ce.caret);
        setCaret(ce.caret);
        return;
      }
    }
    caretAfterPick.current = { text: shownDraft(ce.draft).text, caret: ce.caret };
    setChatDraft(conversation.id, ce.draft);
    setCaret(ce.caret);
  };
  const chipPopover = (() => {
    if (!chip || !chipAt) return null;
    const m = chipAt.mention;
    if (m.kind === 'file' || m.kind === 'code')
      return (
        <CodePreview
          key={`code:${chip.start}:${chip.peek ? 'peek' : 'open'}`}
          anchor={chip.anchor}
          box={taRef.current}
          mention={m}
          peek={!!chip.peek}
          onClose={closeChip}
        />
      );
    if (m.kind === 'token') {
      const siblings = tokenSiblings(st, m.tokenId);
      if (!siblings) return null;
      const kind = TOKEN_GROUP_NAMES[siblings.group] ?? 'Design';
      return (
        <ChipList
          key={`token:${chip.start}`}
          anchor={chip.anchor}
          box={taRef.current}
          label={`${kind} tokens`}
          rows={siblings.rows.map((r) => ({ ...r, current: r.mention.kind === 'token' && r.mention.tokenId === m.tokenId }))}
          empty="No tokens match"
          onClose={closeChip}
          onPick={(row) => {
            const next = siblings.rows.find((r) => r.key === row.key)?.mention;
            if (!next || row.current) return closeChip(true);
            chipEdit(chipAt, (at) => swapMentionEdit(draft, at, next));
          }}
        />
      );
    }
    if (m.kind !== 'component') return null;
    const details = componentDetails(st, m.definitionId);
    if (!details) return null;
    const attach = (words: string) => chipEdit(chipAt, (at) => attachEdit(draft, mentionBox.shown, at, words));
    // A prop the component no longer has is not offered: its list is, as it is now.
    const prop = chip.prop && details.props.find((p) => p.key === chip.prop?.key);
    if (prop) {
      return (
        <ChipValue
          key={`prop:${chip.start}:${prop.key}`}
          anchor={chip.anchor}
          label={`${prop.label} value`}
          onClose={closeChip}
          onBack={() => setChip({ ...chip, prop: undefined })}
          box={taRef.current}
          onAttach={(value) => attach(attachmentWords({ kind: 'prop', key: prop.key, value }))}
        />
      );
    }
    const rows: ChipRow[] = [
      ...details.props.map((p) => ({ key: `prop:${p.key}`, label: p.label, detail: p.type, group: 'Props' })),
      ...details.variants.map((v) => ({
        key: `variant:${v.axis}:${v.option}`,
        label: `${v.axisLabel}: ${v.label}`,
        ...(v.isDefault ? { detail: 'Default' } : {}),
        group: 'Variants'
      })),
      ...details.slots.map((sl) => ({ key: `slot:${sl.key}`, label: sl.label, group: 'Slots' }))
    ];
    return (
      <ChipList
        key={`component:${chip.start}`}
        anchor={chip.anchor}
        box={taRef.current}
        label={`${details.name}: attach a prop, variant or slot`}
        rows={rows}
        empty={rows.length ? 'Nothing matches' : `${details.name} has no props, variants or slots`}
        onClose={closeChip}
        onPick={(row) => {
          const prop = details.props.find((p) => row.key === `prop:${p.key}`);
          if (prop) return setChip({ ...chip, prop: { key: prop.key, label: prop.label } });
          const v = details.variants.find((x) => row.key === `variant:${x.axis}:${x.option}`);
          if (v) return attach(attachmentWords({ kind: 'variant', key: v.axis, value: v.option }));
          const sl = details.slots.find((x) => row.key === `slot:${x.key}`);
          if (sl) attach(attachmentWords({ kind: 'slot', key: sl.key }));
        }}
      />
    );
  })();
  // A popover with nothing to show (its chip, token or component gone) is put away for good, never shown again when it comes back.
  const chipShows = !!chipPopover;
  useEffect(() => {
    if (chip && !chipShows) setChip(null);
  }, [chip, chipShows]);

  // One send at a time, whoever starts it (the composer, a handed request, a queued follow-up): two started in the same
  // render would both see `sending` unset.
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
  /** `started` hears the request main started for it, with the conversation it was filed in. */
  type SendOpts = {
    keepFocus?: boolean;
    started?: (run: { runId: string; conversationId: string }) => void;
    /** Tried as that many variations (#5176), each in a conversation of its own, rather than sent here. */
    variations?: 2 | 3;
  };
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
      const recipient = composerRecipient();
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
    const stopping = stoppedRun(afterRunId) || runTracked(s, afterRunId)?.status === 'stopping';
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
  const stopRun = (runId: string) => void stopAiRun(runId);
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
    if (!destination) return pause(queue.conversationId, waitingForDevice ?? 'The AI is not set up. Connect a provider, then resume.');
    if (!sameDestination(head, destination) || !!chatNotice(msgs, next, routed, compactions) || (msgs.length > 0 && next?.id == null))
      return pause(queue.conversationId, 'Your next message goes to another model now. Check the model under the box, then resume.');
    sendQueued(queue, head, true);
    // `send` reads the state it needs when it runs; `next` is compared by what it names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, queuedTurn, queueIdle, destination, msgs]);
  /** Queued follow-ups wait to go by themselves: nothing else is sent before them. */
  const queuePending = !!queue && !queue.paused;
  /** A library image or document as its chip shows it, by its name in the library now (or its ID once it has gone). */
  const chipRef = (id: string): ChatImageRef => {
    const ref = Object.hasOwn(st.assets.assets, id) ? attachableRef(st.assets.assets[id]) : null;
    return ref
      ? { ...ref, name: (typeof st.assets.assets[id].name === 'string' && st.assets.assets[id].name.trim()) || id }
      : { assetId: id, name: id };
  };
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
      if (runStatus === 'stopping') return 'Available when the current request finishes';
      const why = steerRefusal(item.context, runMode ?? 'edit', workingUser?.context);
      return why ? `Goes once this request finishes. ${why}` : undefined;
    }
    if (!configured) return 'Connect a provider first';
    return queueIdle ? undefined : 'Available in a moment';
  };
  /** Why Resume is unavailable, or undefined when the paused queue's first message can go now. */
  const resumeState = !queue
    ? undefined
    : running
      ? 'Available when the current request finishes'
      : !configured
        ? 'Connect a provider first'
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

  // Switching conversations shows that conversation's own draft; a failed switch stays where it was. A reply that
  // arrives after the project changed is not this project's.
  const opening = snap.workspaceKey;
  const stillOpen = () => getState().snapshot?.workspaceKey === opening;
  // Focus left where the switcher's popover was, or a closed dialog left it: on nothing anyone can see.
  const focusLost = () => !document.activeElement || document.activeElement === document.body;
  // Focus is still the switch's to move: on nothing, or where it was when the switch was asked for. Anywhere else the
  // author has moved it on while the conversation opened, and it stays there. `asked` is read before the switch's wait
  // begins: asked for from the Command Menu it is null, since the menu leaves focus on nothing for the conversation to
  // take; opened from the manager it is the title the manager gives focus back to as it closes, so the title is the
  // switch's only on that route, and a title the author returns to while another route's request waits keeps focus.
  const focusFree = (asked: Element | null) => focusLost() || document.activeElement === asked;
  // A conversation that opened goes on where Jump to latest does: in the composer, or in the log itself when there is
  // no composer to write in (no provider set up), so reading an earlier conversation keeps a keyboard position. One
  // that couldn't open gives focus back to the title it was picked from. Every route that opens a conversation, the
  // pointer's and Ctrl+Tab's, lands here.
  const focusOpened = (asked: Element | null) =>
    requestAnimationFrame(() => {
      if (!focusFree(asked)) return;
      if (taRef.current) taRef.current.focus();
      else logRef.current?.focus({ preventScroll: true });
    });
  const focusTitle = () =>
    requestAnimationFrame(() => {
      if (focusLost()) chatHead.current?.querySelector<HTMLElement>('[data-conversation-switcher]')?.focus();
    });
  // Only the latest switch shows, and a thread whose request is still going is shown as main has it (openThread).
  const show = (
    pending: Parameters<typeof openThread>[0],
    unsent?: Parameters<typeof openThread>[2],
    asked: Element | null = document.activeElement
  ) =>
    void openThread(pending, opening, unsent).then(
      (shown) => shown && focusOpened(asked),
      (e: Error) => {
        if (!stillOpen()) return;
        toast(errorText(e) || 'Could not open that conversation.', 'error');
        focusTitle();
      }
    );
  // A conversation chip of a sent message opens the conversation it names (#5174); the open one's brings the author
  // back to the message box. One deleted since says so in words.
  openNamedRef.current = (id) => {
    if (id === conversation?.id) return void focusComposer();
    show((current) =>
      openConversationAfterEdits(id, current).catch((e: Error) => {
        throw !(e instanceof EditsNotSaved) && /Unknown conversation|deleted/.test(errorText(e))
          ? new Error('That conversation is no longer in this project.')
          : new Error(errorText(e));
      })
    );
  };
  /**
   * Hand the open fork's work to the conversation it was forked from (#5178): that one opens with this branch named in
   * its message box, or a new conversation does once it is deleted.
   */
  /** Hand fork `c` (the open one unless the switcher's tree names another) off to its parent (#5178). */
  const handOff = (c?: HandOffSubject, list: ConversationSummary[] | null = conversationList) => {
    if (c) return void handOffToParent(c, opening, list);
    if (!conversation) return;
    const listed = conversationList?.find((x) => x.id === conversation.id);
    void handOffToParent(
      { id: conversation.id, title: conversation.title, lineage: listed?.lineage ?? conversation.lineage },
      opening,
      conversationList
    );
  };
  /**
   * Branch design directions (#5179): cards `ids` of reply `messageId` in the open conversation. A card with a branch
   * already opens it, and Compare all directions with every card branched shows them; otherwise main makes the branches
   * that are missing, each tried as a variation, and then Compare all directions shows the conversation beside every
   * branch in Design Variations, while they are tried, and Try this direction says where its variation is.
   */
  const branchDirections = async (messageId: string, ids: string[], compare: boolean) => {
    const asked = getState();
    const shown = asked.conversation;
    if (!shown || !ids.length) return;
    /** Moves between conversations asked for by the click: one begun since, even if not shown yet, is the author's. */
    const nav = navigationMark();
    const known = directionBranches(shown, conversationList);
    const made = ids.map((id) => known.get(directionKey(messageId, id)) ?? null);
    const side = (branches: string[]) => openDesignVariations({ select: [shown.id, ...branches], asked });
    if (!compare && made[0]) return openNamed(made[0]);
    if (compare && made.every((b): b is string => !!b)) return void side(made as string[]);
    if (!configured) return toast('Set up an AI provider to try a direction.', 'info');
    const keys = ids.map((id) => `${shown.id}\n${directionKey(messageId, id)}`);
    if (keys.some((k) => directionsBusyRef.current.has(k))) return;
    const mark = (on: boolean) => {
      for (const k of keys) directionsBusyRef.current[on ? 'add' : 'delete'](k);
      setDirectionsBusy(new Set(directionsBusyRef.current));
    };
    mark(true);
    let r: BranchDirectionsResult;
    try {
      r = await api.ai.branchDirections(shown.id, opening, messageId, ids, composerRecipient());
    } catch (e) {
      r = { ok: false, message: errorText(e) || 'Could not try those directions.' };
    } finally {
      mark(false);
    }
    if (!stillOpen()) return;
    if (r.branches?.length) setState({ conversationsEdited: getState().conversationsEdited + 1 });
    if (!r.ok) return void toast(r.message ?? 'Could not try those directions.', 'error');
    const branches = r.branches ?? [];
    /**
     * Whether the author is where they asked from: only then does the answer take them anywhere. Choosing in the
     * manager, whose opening claims the chat only once it is read, or sending, counts as having moved, as for a fork.
     */
    const stayed = () =>
      stillOpen() && getState().conversation?.id === shown.id && navigationMark() === nav && !managingNow.current && !sendingNow.current;
    if (compare) {
      if (r.message) toast(r.message, 'info');
      return void (stayed() && side(branches.map((b) => b.conversationId)));
    }
    const b = branches[0];
    if (!b) return void (r.message && toast(r.message, 'info'));
    const title = storedDirections(shown.messages.find((m) => m.id === messageId)?.result?.directions).find((d) => d.id === ids[0])?.title;
    const named = `“${title ?? 'That direction'}”`;
    const open = { label: 'Open', run: () => openNamed(b.conversationId) };
    // Made before: opened, as Open variation would have, unless the author has gone elsewhere meanwhile.
    if (b.existing) {
      if (r.message) toast(r.message, 'info', open);
      else if (stayed()) openNamed(b.conversationId);
      else toast(`${named} already has a variation.`, 'info', open);
      return;
    }
    if (!b.runId) return void toast(r.message ?? `A branch was made for ${named}, but its variation couldn’t be tried.`, 'error', open);
    toast(`${named} is being tried as a variation, in a branch of its own.`, 'success', open);
  };
  branchDirectionsRef.current = branchDirections;
  /** Back to the thread the request runs in, taken now, before the request can end: its question waits there. */
  const toRunThread = (id = runThreadId) => void openRunThread(id).then((shown) => shown && focusComposer());

  // Earlier conversations, managed: found, named and deleted one at a time (issue 235), in the opening of the project
  // the list was read from. Another project opening closes it.
  const [managing, setManaging] = useState<{ opening: string; listing: ConversationListing; opener: HTMLElement | null } | null>(null);
  /** The manager open now, for a fork finishing after it opened: what it opens next is the author's choice (#5173). */
  const managingNow = useRef(managing);
  managingNow.current = managing;
  useEffect(() => {
    if (managing && managing.opening !== snap.workspaceKey) setManaging(null);
  }, [managing, snap.workspaceKey]);
  /** The conversation open now, copied as Markdown (#4541): what was asked and answered in order, attachments by name. */
  const copyChat = (): Promise<boolean> => {
    const c = getState().conversation;
    if (!c?.messages.length) return Promise.resolve(false);
    return Promise.resolve()
      .then(() => {
        const { markdown, truncated } = transcriptMarkdown(c, getState().snapshot?.history);
        return (navigator.clipboard?.writeText(markdown) ?? Promise.reject(new Error('No clipboard'))).then(() => truncated);
      })
      .then(
        (truncated) => (
          toast(
            truncated
              ? 'Copied the start of the conversation as Markdown. It is too long to copy whole.'
              : 'Copied the conversation as Markdown.',
            truncated ? 'info' : 'success'
          ),
          true
        ),
        () => (toast('Could not copy the conversation. Try again.', 'error'), false)
      );
  };
  /**
   * A message left unsent in a new conversation that was never saved (`draftId`), offered back by the switcher (#5430),
   * picked up in a new conversation of its own with everything attached to it and the model it was to go to.
   */
  const recoverDraft = (draftId: string) =>
    show(api.ai.newConversation(), (c) => {
      moveWidened(draftId, c.id);
      return carryChatDraft(draftId, c.id);
    });
  /** A Clear history being asked about, as main reads what it would lose (#5429). */
  const askingClear = useRef(false);
  /**
   * Clear history (the switcher's More actions): every conversation of the project goes, once the author says so.
   * Unsent drafts belong to the conversations being removed, so they go with them. A request saves its own thread when
   * it ends, which would bring a cleared conversation back, so it waits for every request to end.
   */
  const askClearHistory = (opener?: HTMLElement | null) => {
    // The designs that go with them are read from main as it is asked (#5429): each conversation's that isn't on the
    // canvas can't be reopened once it goes. Chosen again meanwhile, it asks nothing more.
    if (askingClear.current) return;
    askingClear.current = true;
    const held = () => !stillOpen() || !!getState().snapshot?.readOnly || aiAdmitted() || sendingNow.current;
    // A key that would act (Enter, Space, Escape) pressed before the question is up, where the keyboard is left by the
    // menu it was chosen from (the switcher's title, or nothing yet), answers it as its safe choice would, as the question
    // itself takes such a key: nothing is cleared, and the title does not open the switcher behind the question. A key
    // anywhere else (another control, the message box) goes on as pressed.
    let answered = false;
    const early = (e: KeyboardEvent) => {
      const t = e.target;
      if (
        !['Enter', ' ', 'Escape'].includes(e.key) ||
        !(t === document.body || t === document.documentElement || (!!opener && t === opener))
      )
        return;
      answered = true;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', early, true);
    const stopEarly = () => window.removeEventListener('keydown', early, true);
    void designsLost(null, opening)
      .then((lost) =>
        (stopEarly(), answered || held())
          ? undefined
          : confirmDialog({
              title: 'Clear AI conversation history?',
              body: 'Every AI conversation in this project is deleted, including this one and any message you haven’t sent yet.',
              details: [...clearHistoryDetails(lost), { kind: 'final', text: 'Deleted conversations can’t be brought back.' }],
              confirmLabel: 'Clear history',
              tone: 'danger',
              icon: 'delete',
              // Back to the switcher's title, which has the keyboard by then or is about to.
              opener
            }).then((ok) => ok === true && !held() && clearHistory(lost))
      )
      .finally(() => (stopEarly(), (askingClear.current = false)));
  };

  // A sent comment pin's Show in chat (#4548): its turn, once the conversation it was sent in shows with it. The message
  // that asked is shown at the top, its turn under it, and the log stops following its end, as Find's jump does.
  const chatReveal = useStore((s) => s.chatReveal);
  /** How long Show in chat waits for its turn to show. */
  const CHAT_REVEAL_WAIT_MS = 10000;
  useEffect(() => {
    if (!chatReveal) return;
    // A conversation read from its file can take a while: the turn is waited for longer than the composer's focus is.
    if (chatReveal.workspaceKey !== snap.workspaceKey || Date.now() - chatReveal.at > CHAT_REVEAL_WAIT_MS)
      return void setState({ chatReveal: null });
    if (!aiOpen || conversation?.id !== chatReveal.conversationId) return;
    const at = msgs.findIndex((m) => m.role === 'assistant' && m.runId === chatReveal.runId);
    const log = logRef.current;
    if (at < 0 || !log) return;
    const asked = msgs[at - 1]?.role === 'user' ? msgs[at - 1] : msgs[at];
    const el = Array.from(log.querySelectorAll<HTMLElement>('[data-message-id]')).find((n) => n.dataset.messageId === asked.id);
    if (!el) return;
    setState({ chatReveal: null });
    following.current = false;
    jumping.current = false;
    opened.current = null;
    el.scrollIntoView({ block: 'start' });
    // Where the jump landed is the reader's place: its scroll event, down the log near its end, never follows the end.
    lastTop.current = log.scrollTop;
    setAway(log.scrollHeight - log.scrollTop - log.clientHeight >= FOLLOW_PX);
    setAnnounce('Showing the pins’ request in the conversation.');
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // A draft, even one with only attachments, can be left in the switcher and picked up later. Only a completely
  // blank chat has nothing to put aside. The header, switcher and Command Menu share this decision.
  // Starting a chat is local. A missing model, including a pinned model that was unloaded, only blocks sending.
  const blank = !msgs.length && !conversation?.named && !hasDraft;
  const newBlocked = clearingHistory
    ? 'The conversation history is being cleared.'
    : sending
      ? 'Your message is still being sent.'
      : blank
        ? 'This conversation is new already.'
        : null;
  const draftLink = !configured && !draftFirst && conversation && (hasDraft || !msgs.length) && (
    <button
      ref={draftButton}
      type="button"
      className="link-btn"
      onClick={() => {
        setDraftBox('manual');
        focusComposer();
      }}
    >
      {hasDraft ? 'Edit unsent draft' : 'Write a draft first'}
    </button>
  );
  // The editor's Command menu and the composer's / commands lead to the same local controls.
  const showChatMenu = (name: 'guide' | 'chats') => {
    if (name === 'chats') return openChats.current?.();
    (taRef.current ?? chatHead.current?.querySelector<HTMLElement>('[data-conversation-switcher]'))?.focus();
    setGuideOpen(true);
  };
  const chatCommand = useStore((s) => s.chatCommand);
  useEffect(() => {
    if (!chatCommand) return;
    if (chatCommand.workspaceKey !== snap.workspaceKey) return void setState({ chatCommand: null });
    // Asked from the menu a moment ago: one that waited longer (the chat put away meanwhile) is let go.
    if (Date.now() - chatCommand.at > CHAT_FOCUS_WAIT_MS) return void setState({ chatCommand: null });
    if (!aiOpen || !conversation) return;
    setState({ chatCommand: null });
    if (chatCommand.kind === 'guide' || chatCommand.kind === 'chats') return showChatMenu(chatCommand.kind);
    if (chatCommand.kind === 'compare') {
      void openDesignVariations().then((opened) => {
        if (!opened && stillOpen()) focusTitle();
      });
      return;
    }
    // The menu left focus on nothing for a new conversation to take (CommandMenu claims it): one that doesn't open
    // gives the keyboard the conversation's title, so it is still in the chat.
    if (clearingHistory || sending) return void (toast('Try again when the AI finishes.', 'info'), focusTitle());
    if (chatCommand.kind === 'new') {
      // As the New conversation button does: a draft stays with the conversation it was written in.
      if (blank && configured) return void focusComposer();
      if (newBlocked) return void (toast(newBlocked, 'info'), focusTitle());
      // Focus that is still on nothing once it opens is the composer's; put anywhere meanwhile, it stays there.
      return show(api.ai.newConversation(), undefined, null);
    }
    manageConversations(null);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Find, rename or delete (issue 235): the manager, over the list as main has it once any organizing has saved.
   * `opener` is the switcher's title it was chosen under, which the switcher has gone from by the time the list is read:
   * the manager gives focus back to it as it closes, and so does a listing that is empty or fails. Asked for from the
   * Command Menu, it is the title all the same, so closing the manager leaves the keyboard in the chat.
   */
  const manageConversations = (opener: HTMLElement | null) => {
    const title = opener ?? chatHead.current?.querySelector<HTMLElement>('[data-conversation-switcher]') ?? null;
    void afterOrganizing()
      .then(() => api.ai.conversations({ design: true }))
      .then(
        (listing) => {
          if (!stillOpen()) return;
          if (!listing.list.length) {
            toast('No earlier conversations yet.', 'info');
            return focusTitle();
          }
          noteUnread(listing.list);
          setManaging({ opening, listing, opener: title });
        },
        (e: Error) => {
          if (!stillOpen()) return;
          toast(errorText(e) || 'Could not list the earlier conversations.', 'error');
          focusTitle();
        }
      );
  };

  /**
   * Fork the open conversation (#5173): from its latest settled reply (the switcher and `/fork`), or from reply
   * `throughMessageId` (that reply's Fork from here), named `title` or after its parent, with the site's design as that
   * reply left it. The fork is opened once it is made, so the author goes on in it, unless they have moved to another
   * conversation meanwhile; a request still going in the parent goes on there. True once it is made.
   */
  const forkFrom = async ({ throughMessageId, title: name }: { throughMessageId?: string; title?: string }): Promise<boolean> => {
    const shown = getState().conversation;
    if (!shown || forkBusy.current) return false;
    if (getState().snapshot?.readOnly)
      return (toast('This project is open read-only here. You need edit access to create a branch.', 'info'), false);
    if (clearingHistory) return (toast('The conversation history is being cleared.', 'info'), false);
    if (!throughMessageId && !settledReplies(shown.messages).length)
      return (toast('You can start a branch after the first reply.', 'info'), false);
    forkBusy.current = true;
    setForking(true);
    const mark = navigationMark();
    // Where the fork was asked for, read before it is made: focus the author moves on while it is made stays put.
    const asked = document.activeElement;
    try {
      const child = await api.ai.forkConversation(shown.id, opening, {
        ...(throughMessageId ? { throughMessageId } : {}),
        ...(name ? { title: name } : {}),
        requireDesign: true
      });
      if (!stillOpen()) return false;
      setState({ conversationsEdited: getState().conversationsEdited + 1 });
      // Moved on meanwhile, or choosing in the manager, whose opening claims the chat only once it is read: the fork
      // waits in the switcher, and the conversation the author chose stays.
      if (navigationMark() !== mark || getState().conversation?.id !== shown.id || managingNow.current || sendingNow.current) {
        toast(`Created “${child.title}”. It’s in the conversation switcher.`, 'success');
        return true;
      }
      toast(`Created “${child.title}”.`, 'success');
      show(afterEditsOpen(child.id), undefined, asked);
      return true;
    } catch (e) {
      if (!stillOpen()) return false;
      toast(errorText(e) || 'Could not create a branch.', 'error');
      // Asked from the switcher, whose popover went as the fork was asked for, the keyboard goes back to the title.
      focusTitle();
      return false;
    } finally {
      forkBusy.current = false;
      setForking(false);
    }
  };
  forkRef.current = forkFrom;

  /**
   * Every conversation goes, with the unsent drafts that belong to them; nothing is opened meanwhile, and what it leaves
   * open is shown over any switch still under way.
   */
  /** `told`: the conversations its question said lose their designs (#5429), so main refuses if another's would go too. */
  const clearHistory = (told: string[] | null) => {
    setClearingHistory(true);
    void api.ai
      .clearHistory(opening, told ?? undefined)
      .then(
        (c) => {
          if (!stillOpen()) return;
          retargetDrops(null, null);
          // A manager the Command Menu opened meanwhile listed what has gone.
          setManaging(null);
          // A queued follow-up goes with the messages it followed (#1998).
          replaceThread(c, {
            chatDrafts: {},
            chatDraftSettings: {},
            chatDraftScopes: {},
            chatImages: {},
            chatTextFiles: {},
            chatScreenshots: {},
            chatCopiedComponent: {},
            chatQueue: {},
            // A read-only project clears nothing: what is unread stays so.
            ...(getState().snapshot?.readOnly ? {} : { chatUnread: {} }),
            // The comment pins stay, but their crops went with the chat folder (#4547), and a Send of them waiting here
            // with it.
            commentPins: withoutCrops(getState().commentPins),
            ...(getState().chatRequest?.pins ? { chatRequest: null } : {})
          });
          focusComposer();
        },
        (e: Error) => stillOpen() && toast(errorText(e) || 'Could not clear the history.', 'error')
      )
      .finally(() => setClearingHistory(false));
  };

  /** A new conversation that takes the unsent message (and its images) along, so nothing earlier goes with it. */
  const startFresh = () => {
    // A second activation before the first opens would find the message already moved, and open another empty one.
    if (!conversation || freshing.current) return;
    freshing.current = true;
    const from = conversation.id;
    // The model the warning named goes along with the message, unless it is the one a new chat starts with anyway.
    const ai = getState().settings?.ai;
    const carried: ChatModel | null =
      chatModel && !sameChatModel(chatModel, defaultModel)
        ? {
            ...chatModel,
            ...(chatModel.provider === 'local' && !chatModel.onDevice && ai ? { localServer: localServerKey(ai.local.baseURL) } : {})
          }
        : null;
    const opened = api.ai.newConversation().finally(() => (freshing.current = false));
    show(opened, (c) => {
      moveWidened(from, c.id);
      return carryChatDraft(from, c.id, carried);
    });
  };

  /**
   * `/clear` typed in the composer (#1356): once confirmed, the same new conversation as the New conversation button,
   * with the earlier one kept in the conversation switcher. When the button would not start one, or a request is still
   * running, the chat says why and the text stays in the box.
   */
  const composerNow = useRef({ clearingHistory, sending });
  /** A `/clear` being confirmed or opening its conversation: a second one meanwhile asks nothing more. */
  const clearing = useRef(false);
  const clearCommand = async () => {
    const refusal = () => {
      const s = getState();
      const shown = s.conversation;
      return clearRefusal({
        ...composerNow.current,
        loaded: !!shown,
        running: !!s.runStatus || Object.keys(s.aiRuns ?? {}).length > 0,
        waiting: !!waitingQuestion(shown, shownRun(s)?.runId ?? null, shownRun(s)?.status ?? null),
        messages: shown?.messages.length ?? 0
      });
    };
    if (clearing.current) return;
    const why = refusal();
    if (why) return toast(why, 'info');
    const from = getState().conversation!.id;
    clearing.current = true;
    try {
      const ok = await confirmDialog({
        title: 'Start a new conversation?',
        body: 'The new chat starts without this conversation’s messages.',
        details: [
          { kind: 'keep', text: 'This conversation stays in the conversation list.' },
          { kind: 'keep', text: 'Changes the AI made to your site stay, and you can still undo them.' }
        ],
        confirmLabel: 'Start new chat'
      });
      // Cancelled, or the project or the conversation changed while the question was open.
      if (ok !== true || !stillOpen() || getState().conversation?.id !== from) return;
      // A request started, or history began to clear, while it was open.
      const late = refusal();
      if (late) return toast(late, 'info');
      // Once the new conversation shows, the command is not left behind as the earlier one's unsent message; its
      // images stay with it. A failed open leaves the box as it was.
      await openThread(api.ai.newConversation(), opening, () => {
        const drafts = getState().chatDrafts;
        return { chatDrafts: slashCommand(draftFor(drafts, from)) === 'clear' ? withDraft(drafts, from, '') : drafts };
      }).then(
        (shown) => shown && (toast('Started a new conversation.', 'success'), focusComposer()),
        (e: Error) => stillOpen() && toast(errorText(e) || 'Could not start a new conversation.', 'error')
      );
    } finally {
      clearing.current = false;
    }
  };

  // What leaves this computer with a message. A server that is not this computer already says where content goes,
  // in its own warning above the box, so the note does not say it twice.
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

  // A starter about another page, a new page or the whole site needs more than the page or element in the chip, so
  // picking it widens the chip to Whole site; in a component, or a question, nothing widens.
  const starterWidens = (kind: string) => !askMode && !component && kind !== 'page' && kind !== 'selection' && kind !== 'workspace';
  // Where the next message goes, as Settings say now: the provider statuses that carry the warning can lag behind.
  const remoteHost = provider?.id === 'local' ? remoteServerHost(next?.localServer) : null;
  // Where the page goes leads, in one line under the starters; what is sent of files and images is a click away.
  // A chat that routes (#3866) may send to the free tier, the author's fine-tuned local model, or the frontier model
  // Settings choose for routing.
  const frontierLabel = settings?.ai.frontier ? providers.find((p) => p.id === settings.ai.frontier && p.configured)?.label : undefined;
  const privacyLead = routed
    ? `Page text and structure go to SiteOrigin AI over the internet${frontierLabel ? ` or, for bigger work, to ${frontierLabel}` : ''}, or to a fine-tuned model on this computer when one is set up.`
    : pinned
      ? `Only ${localStudentName(pinned)} on this computer receives this chat.`
      : provider?.id === 'local' && configured
        ? provider.warning
          ? ''
          : remoteHost
            ? `Page text and structure go to the server at ${remoteHost}, which is not this computer.`
            : 'Page text and structure go to your local model, on this computer.'
        : provider?.id === 'siteorigin' && configured
          ? 'Page text and structure go to SiteOrigin AI, over the internet.'
          : `Page text and structure go to ${configured && provider ? provider.label : 'the provider you choose'}.`;

  const runStrip = runHere ? (
    // Two rows: what the AI is doing now has the whole first row, and what it may change sits under it with Stop at
    // its end, beside the composer. Once stopping, Stop's room is kept, empty, so nothing rewraps and the box holds
    // its height. While its question waits in the card below, the strip steps back to plain status lines over the
    // card: the pause and Stop on one row, what it may change and the model it went to on the next, so the card's
    // question is the first thing read and only the card is a box.
    <div
      className={`run-strip${waiting ? ' waiting' : ''}${stripAsking ? ' asking' : ''}${runStatus === 'stopping' ? ' stopping' : ''}${runModelShown ? ' with-model' : ''}`}
      data-run-id={activeRunId ?? undefined}
    >
      {/* The one live indicator: it turns while the AI works and stops when it waits on you. Stopping starts it
          afresh, so its few last turns are counted from the press. */}
      <span className="run-icon" aria-hidden="true">
        {waiting ? <CircleHelp /> : queuedHere ? <Clock /> : <Spinner key={runStatus === 'stopping' ? 'stopping' : 'working'} decorative />}
      </span>
      <span className="run-phase">{stripAsking ? 'Paused' : phase}</span>
      {stripAsking ? (
        <span className="run-meta">
          {stripTarget}
          {stripModel}
        </span>
      ) : (
        <>
          {stripTarget}
          {stripModel}
        </>
      )}
      {/* Stopping an edit puts the site back as it was before the request, so the button says so. Once it is
          stopping there is nothing left to press. Quiet, as on the canvas: the run's words lead, and a question
          waiting below holds the one filled answer. */}
      {runStatus === 'stopping' ? (
        <span className="run-actions held" aria-hidden="true">
          <span className="btn btn-sm btn-ghost run-stop">
            <Square fill="currentColor" /> {runMode === 'ask' ? 'Stop' : capturing ? 'Stop capture' : 'Stop and undo'}
          </span>
        </span>
      ) : (
        <span className="run-actions">
          <Tooltip
            state={
              queuedHere
                ? 'Cancels this request before it starts'
                : runMode === 'ask'
                  ? 'Stops this question'
                  : capturing
                    ? 'Stops capturing the client review edition; the changes are kept'
                    : 'Stops this request and undoes its changes'
            }
          >
            <button
              className="btn btn-sm btn-ghost run-stop"
              onClick={() => {
                // This request only: one that ended meanwhile is not followed by another being stopped.
                if (activeRunId) stopRun(activeRunId);
                focusComposer();
              }}
            >
              <Square fill="currentColor" aria-hidden="true" />{' '}
              {queuedHere ? 'Cancel' : runMode === 'ask' ? 'Stop' : capturing ? 'Stop capture' : 'Stop and undo'}
            </button>
          </Tooltip>
        </span>
      )}
    </div>
  ) : null;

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
  const canSteer = runHere && !waiting && !queuedHere && runStatus !== 'stopping' && !steerWhy;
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
  const body = (
    // Marked while a question waits (its card below), so the stylesheet need not ask with `:has()` at every change.
    <div className={`chat${asking ? ' asking' : ''}`} ref={chatRoot}>
      {/* Shown with or without a provider, so earlier conversations stay reachable after one is removed. */}
      {conversation && (
        <div className="chat-head" ref={chatHead}>
          {/* The conversation and branch tree switcher (#5173): the title opens every conversation as a tree. */}
          <ConversationSwitcher
            conversation={conversation}
            openRef={openChats}
            title={title}
            opening={opening}
            list={conversationList}
            head={chatHead}
            switchBlocked={switchBlocked}
            renameBlocked={snap.readOnly ? 'this project is read-only here.' : aiAdmitted() ? 'the AI is working.' : null}
            forkBlocked={turnBlocked ?? (settledReplies(msgs).length ? null : 'You can start a branch after the first reply.')}
            newBlocked={newBlocked}
            canCopy={msgs.length > 0}
            clearBlocked={
              // Main deletes nothing in a project open read-only here: the question would say otherwise.
              snap.readOnly
                ? 'This project is open read-only here.'
                : clearingHistory
                  ? 'The conversation history is being cleared.'
                  : sending
                    ? 'Your message is still being sent.'
                    : anyRun
                      ? 'Available when the AI finishes.'
                      : null
            }
            onPick={(id) => show(afterEditsOpen(id))}
            onRecoverDraft={recoverDraft}
            onFork={() => void forkFrom({})}
            onNew={() => show(api.ai.newConversation())}
            manageBlocked={switchBlocked}
            onManage={manageConversations}
            onCopyChat={() => void copyChat()}
            onClearHistory={askClearHistory}
            onHandOff={(c, list) => handOff(c, list)}
          />
          {/* Design Variations (#5175), once the conversation's family has branches to compare: pressed while it shows. */}
          {(branched || comparing) && (
            <Tooltip
              label={comparing ? 'Back to the canvas' : 'Compare variations'}
              state={comparing ? 'Esc also closes Design Variations' : 'Side by side, or type /compare'}
            >
              <button
                className="icon-btn sm"
                aria-label="Design Variations"
                aria-pressed={comparing}
                data-design-variations-toggle
                onClick={() => (comparing ? closeDesignVariations() : void openDesignVariations())}
              >
                <Columns3 />
              </button>
            </Tooltip>
          )}
          <Tooltip
            label="New conversation"
            state={
              newBlocked ??
              (hasDraft ? 'Your draft stays in Conversations and branches.' : 'Keep the current design and start with no messages.')
            }
          >
            <button
              className="btn btn-sm btn-ghost chat-new"
              aria-label="New conversation"
              disabled={!!newBlocked}
              onClick={() => show(api.ai.newConversation())}
            >
              <Plus aria-hidden="true" /> New
            </button>
          </Tooltip>
        </div>
      )}
      {/* Where a fork came from, in one line (#5173): its parent to go back to, or its name once deleted. */}
      {conversation?.lineage && (
        <LineageBar
          conversation={conversation}
          list={conversationList}
          switchBlocked={switchBlocked}
          onPick={(id) => show(afterEditsOpen(id))}
          onHandOff={() => handOff()}
        />
      )}
      {managing && managing.opening === snap.workspaceKey && (
        <ConversationsModal
          listing={managing.listing}
          opening={managing.opening}
          opener={managing.opener}
          onClose={() => setManaging(null)}
          onOpened={(c) => {
            const title = managing.opener;
            setManaging(null);
            show(Promise.resolve(c), undefined, title);
          }}
          // Its family in Design Variations (#5433): the conversation opened for it shown first. One whose design couldn't
          // go on the canvas is shown with the notice saying why, and nothing is compared.
          onCompare={(c) => {
            setManaging(null);
            const kept = c.checkout && c.checkout.status !== 'applied' && !!c.checkout.message;
            void openThread(Promise.resolve(c), opening).then(
              (shown) => {
                if (!shown || kept || !stillOpen()) return;
                // A move asked for after this one shows instead, whatever the list read meanwhile says.
                const mark = navigationMark();
                void openDesignVariations({ current: () => navigationMark() === mark });
              },
              (e: Error) => stillOpen() && toast(errorText(e) || 'Could not open that conversation.', 'error')
            );
          }}
          // Shown behind the manager, which keeps focus: only the latest switch shows.
          onSwitched={(c) =>
            void openThread(Promise.resolve(c), opening).catch(
              (e: Error) => stillOpen() && toast(errorText(e) || 'Could not open that conversation.', 'error')
            )
          }
        />
      )}
      <div className="chat-body">
        {findOpen && (
          <TranscriptFindBar
            input={findInput}
            query={findQuery}
            onQuery={setFindQuery}
            count={findHits.count}
            active={findHits.active}
            onNext={findHits.next}
            onPrevious={findHits.previous}
            onClose={closeFind}
          />
        )}
        <div
          className="chat-log"
          ref={logRef}
          role="log"
          aria-label="AI conversation"
          // The thread, message and run each piece belongs to, for a test to tell them apart (tests/driver/assistant.ts).
          data-conversation-id={conversation?.id}
          // With turns in it, a Tab stop, so the conversation scrolls from the keyboard (arrows, Page Up and Down); empty,
          // it holds nothing to read.
          tabIndex={msgs.length ? 0 : -1}
          // The reader's own scrolling: a wheel, a scroll key (Space only on the log itself, where it does not press a
          // button), a drag on the log rather than on a control in it, or keyboard focus moving into it.
          onWheel={(e) => {
            if (!e.ctrlKey) readerScroll(e.currentTarget, e.deltaY < 0);
          }}
          onKeyDown={(e) => {
            if (!e.defaultPrevented && SCROLL_KEYS.includes(e.key) && (e.key !== ' ' || e.target === e.currentTarget))
              readerScroll(e.currentTarget, ['ArrowUp', 'PageUp', 'Home'].includes(e.key) || (e.key === ' ' && e.shiftKey));
          }}
          onPointerDown={(e) => {
            if ((e.target as Element).closest('button, a, input, textarea, select, label, [role="button"]')) return;
            dragging.current = true;
            jumping.current = false;
          }}
          onFocus={(e) => {
            if (e.target !== e.currentTarget && e.target.matches(':focus-visible')) readerAt.current = performance.now();
          }}
          // A smooth jump has landed, or was cut short: the end it set out for may have moved on.
          onScrollEnd={(e) => {
            jumping.current = false;
            if (msgs.length > 0) keepEnd(e.currentTarget);
          }}
          // Busy while the AI works, so its updates are read once they settle rather than piece by piece. A pause for a
          // question is not busy: the author is the one to act, and the question and its answer box sit outside the log.
          aria-busy={chatBusy(runHere, waiting)}
          onScroll={(e) => {
            const el = e.currentTarget;
            const below = el.scrollHeight - el.scrollTop - el.clientHeight;
            const moved = el.scrollTop - Math.min(lastTop.current, el.scrollHeight - el.clientHeight);
            lastTop.current = el.scrollTop;
            if (below <= 1) jumping.current = false;
            // Moved up, by any means (wheel, key, scrollbar, assistive technology), the log leaves the end: a move up the
            // layout made is put back where the change is handled, before its event arrives. Moved down to near the end,
            // it follows again. Once the reader scrolls, what they opened is theirs to keep in view.
            if (moved < -1) {
              following.current = false;
              opened.current = null;
              // Scrolled back past the end, the reader stays put and Jump to latest appears.
              setAway(below >= FOLLOW_PX);
              return;
            }
            if (moved > 1) {
              if (byReader()) opened.current = null;
              if (below < FOLLOW_PX) following.current = true;
            }
            // A gap that opened under a log put at its end (a strip or card took height before this event was handled)
            // is closed, and a log brought back near its end is put there.
            if (msgs.length > 0) keepEnd(el);
            else setAway(false);
          }}
        >
          {requestsUnavailable && snap.readOnly && !msgs.length && (
            <div className="chat-empty">
              <div className="chat-empty-head">
                <h3>AI requests unavailable</h3>
                <p>{snap.readOnly.reason}</p>
              </div>
            </div>
          )}
          {!requestsUnavailable && msgs.length === 0 && (
            // Quiet on purpose: it sits beside the user's own site. It starts at the top of the log, where the first
            // request will land, so nothing jumps when one is sent.
            // Once the composer is there, what leaves the computer sits at the foot, just above the box it is about, in
            // every state: ready, typing (the starters step aside), Ask, and a draft written before a provider is connected.
            // Without one, it follows the way to connect.
            <div className={`chat-empty${configured || draftFirst ? ' composing' : ''}`}>
              {/* A local model that failed its check leads with the problem, not with what the panel could do. */}
              {!notReady && (
                <div className="chat-empty-head">
                  <h3>
                    {waitingForDevice
                      ? 'Local model unavailable'
                      : !configured
                        ? anyConnected
                          ? 'Choose another model'
                          : 'Connect an AI provider'
                        : askMode
                          ? 'Ask how your site works'
                          : editHeading}
                  </h3>
                  <p>
                    {waitingForDevice ??
                      (!configured
                        ? anyConnected
                          ? `${provider?.label ?? 'The provider picked for this conversation'} isn’t set up. Another provider is.`
                          : askOnly
                            ? 'This project is open read-only. Connect a provider to ask about it.'
                            : 'Then describe a change, or ask how your site works.'
                        : askMode
                          ? askOnly
                            ? 'This project is open read-only. New questions and answers won’t be saved.'
                            : 'The AI answers without changing anything.'
                          : editDetail)}
                  </p>
                  {configured && !waitingForDevice && !askOnly && (
                    <button type="button" className="link-btn" onClick={() => pickMode(askMode ? 'edit' : 'ask')}>
                      {askMode ? 'Switch to Edit' : 'Ask without making changes'}
                    </button>
                  )}
                  {draftLink}
                </div>
              )}
              {!configured ? (
                <div className="chat-connect-start">
                  {/* Another provider may be set up already: switching to it is the way on, and leads; Settings follows. */}
                  {waitingForDevice ? (
                    connectedModelButton(true)
                  ) : anyConnected ? (
                    <>
                      {connectedModelButton(true)}
                      <button className="btn" onClick={openSettings}>
                        <KeyRound /> Connect a provider
                      </button>
                    </>
                  ) : freeTier ? (
                    // The free tier needs nothing set up, so it leads. Each choice is followed by all it says about
                    // itself before the next begins: no key, usage limits and what the tier receives under the free one,
                    // so it is read before that one is chosen (#3865), then billing under the other.
                    <>
                      <button
                        className="btn btn-primary"
                        aria-describedby={
                          freeTier.serviceCheck?.ok === false
                            ? 'chat-free-tier-problem chat-free-tier-note chat-free-tier-disclosure'
                            : 'chat-free-tier-note chat-free-tier-disclosure'
                        }
                        onClick={useFreeTier}
                      >
                        <Sparkles /> Use free SiteOrigin AI
                      </button>
                      {/* What it showed last, such as a used-up allowance, is said before it is chosen again. */}
                      {freeTier.serviceCheck?.ok === false && (
                        <p className="chat-free-tier-note" id="chat-free-tier-problem">
                          <CircleAlert aria-hidden="true" /> {freeTier.serviceCheck.message}
                        </p>
                      )}
                      <p className="chat-free-tier-note" id="chat-free-tier-note">
                        No key needed. {SITEORIGIN_AI_LIMITS}
                      </p>
                      {/* It says it holds only for that choice, so someone choosing their own key or a local model does not
                          read it as sent to SiteOrigin too. Its limits are said in the line above. */}
                      <p className="chat-free-tier-disclosure" id="chat-free-tier-disclosure">
                        <Sparkles aria-hidden="true" />
                        <span>
                          If you choose free SiteOrigin AI,{' '}
                          {(freeTier.disclosure ?? SITEORIGIN_AI_DISCLOSURE).replace(SITEORIGIN_AI_LIMITS, '').trim()}
                        </span>
                      </p>
                      <button
                        className="btn"
                        onClick={openSettings}
                        aria-describedby={!anyConnected && !draftFirst ? 'chat-byok-note' : undefined}
                      >
                        <KeyRound /> Use your own key or local model
                      </button>
                      {!anyConnected && !draftFirst && (
                        <p className="chat-byok-note" id="chat-byok-note">
                          With your own key, OpenAI or Anthropic bills your account for what you use, not SiteOrigin. A model that runs on
                          this computer has no usage charges.
                        </p>
                      )}
                    </>
                  ) : (
                    <button className="btn btn-primary" onClick={openSettings}>
                      <KeyRound /> Connect a provider
                    </button>
                  )}
                  {/* Nothing connected yet: what the AI could do here, and what connecting costs, said plainly (#3773): each way
                      the button above names, the local model as plainly as a key. */}
                  {!anyConnected && !draftFirst && (
                    <div className="chat-unconfigured-info">
                      {/* With the free tier offered, the billing line sits under its own button above. */}
                      {!freeTier && (
                        <p className="chat-byok-note" id="chat-byok-note">
                          Use your own OpenAI or Anthropic key, or a free model that runs on this computer. Hosted providers bill your
                          account for what you use, not SiteOrigin.
                        </p>
                      )}
                      {/* What recovery there is, said as it is: AI edits are steps in History, like the author's own. */}
                      {!askOnly && <p className="chat-byok-note">You can review AI edits and undo recent changes in History.</p>}
                      {suggestions.length > 0 && (
                        <>
                          <p className="chat-examples-label" id="chat-examples-label">
                            Example requests
                          </p>
                          <ul className="chat-examples" aria-labelledby="chat-examples-label">
                            {suggestions.slice(0, 3).map((s) => (
                              <li key={s.text}>{s.text}</li>
                            ))}
                          </ul>
                        </>
                      )}
                    </div>
                  )}
                  {/* Nothing connected yet: someone who means to work without AI can say so here. */}
                  {!anyConnected && (
                    <p className="chat-off-choice">
                      Working without AI?{' '}
                      <button type="button" className="link-btn" onClick={turnAiOff}>
                        Turn off AI features
                      </button>
                    </p>
                  )}
                </div>
              ) : notReady ? (
                <div className="chat-not-ready" role="status">
                  <div className="scope-note danger">
                    <CircleAlert />
                    <span>
                      <strong>
                        {notReady.stage === 'chat'
                          ? `Your ${remoteHost ? 'remote' : 'local'} model did not answer.`
                          : `Can't use your ${remoteHost ? 'remote' : 'local'} model server.`}
                      </strong>{' '}
                      {notReady.message}
                    </span>
                  </div>
                  <button className="btn btn-primary" onClick={openSettings}>
                    <Settings2 /> Open AI settings
                  </button>
                </div>
              ) : (
                // Starters prefill an empty composer; once you have written something they step aside rather than replace it.
                conversation &&
                suggestions.length > 0 && (
                  <div className="suggestions" role="group" aria-labelledby="chat-starters-label">
                    {/* Says what a starter does, since many chats send one at a click: here it only fills the box. */}
                    <p className="suggestions-label" id="chat-starters-label">
                      Choose one to fill the message box
                    </p>
                    {suggestions.slice(0, 3).map((s, i) => {
                      // A starter that will widen the chip says so on its card, before it is pressed.
                      const widensNow = starterWidens(s.kind) && chosen !== 'site';
                      return (
                        <button
                          key={s.text}
                          className="suggestion"
                          data-kind={s.kind}
                          aria-describedby={widensNow ? `chat-starter-${i}-scope` : undefined}
                          onClick={() => {
                            // A starter about another page, a new page or the whole site needs more than this page, so it
                            // widens the chip to Whole site, where the change shows before anything is sent.
                            if (widensNow) {
                              starterWidened.current.set(conversation.id, ctxChosen.scope);
                              widenedHere.current = conversation.id;
                              widen();
                              setAnnounce(WIDENED_SAY);
                            }
                            setChatDraft(conversation.id, s.text);
                            requestAnimationFrame(() => {
                              sizeToFit(taRef.current);
                              taRef.current?.focus();
                            });
                          }}
                        >
                          {/* What the starter works on, in the scope chip's own glyph: the page, the element, or the whole site
                          for one that widens the chip. */}
                          {starterWidens(s.kind) ? (
                            <Globe aria-hidden="true" />
                          ) : s.kind === 'selection' ? (
                            <MousePointerClick aria-hidden="true" />
                          ) : s.kind === 'page' ? (
                            <FileText aria-hidden="true" />
                          ) : (
                            (scopeNow?.icon ?? <FileText aria-hidden="true" />)
                          )}
                          <span className="suggestion-body">
                            <span className="suggestion-text">{s.text}</span>
                            {/* Its description, not part of its name: the button is named by what it fills in. */}
                            {widensNow && (
                              <span className="suggestion-scope" id={`chat-starter-${i}-scope`} aria-hidden="true">
                                Switches to Whole site
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )
              )}
              {/* What leaves the computer, before the first message: where the page goes on its own line, then what is
                sent of files and images behind the house fold, one fact a line. Each line leads with its glyph in one
                column, so the fold reads as a control of its own, never as a heading for the line above it. */}
              <div className="chat-privacy">
                {privacyLead && (
                  <p className="chat-privacy-lead" id={`${headroomId}-privacy`}>
                    <Info aria-hidden="true" />
                    <span>{privacyLead}</span>
                  </p>
                )}
                <button
                  className="disclosure-trigger chat-privacy-toggle"
                  aria-expanded={privacyOpen}
                  aria-controls={privacyId}
                  onClick={() => {
                    setPrivacyOpen(!privacyOpen);
                    // Opened at the foot of a short log, the facts may land under its edge: they are brought into view.
                    if (!privacyOpen) requestAnimationFrame(() => document.getElementById(privacyId)?.scrollIntoView({ block: 'nearest' }));
                  }}
                >
                  <DisclosureMark />
                  What happens to files and images
                </button>
                <ul id={privacyId} className="chat-privacy-more" hidden={!privacyOpen}>
                  {AI_ATTACHMENT_FACTS.map((f) => (
                    <li key={f.what}>
                      <strong>{f.what}</strong> {f.sent}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          <RevealContext.Provider value={reveal}>
            <FindContext.Provider value={findMatch}>
              {msgs.map((m, i) => (
                <Fragment key={m.id}>
                  {m.role === 'user' ? (
                    <UserMessage
                      m={m}
                      previous={previousRequest[i]}
                      keepCaption={recoverable(msgs[i + 1]) || (i > 0 && msgs[i - 1].id === conversation?.lineage?.throughMessageId)}
                    />
                  ) : (
                    <AssistantMessage
                      m={m}
                      modelChanged={modelShown.has(m.id)}
                      live={m.runId === activeRunId && runHere}
                      awaiting={waiting}
                      undoable={m.id === undoableId}
                      reviewEntry={reviewEntryId(m, history, m.id === undoableId)}
                      latest={i === msgs.length - 1}
                      // Edit and try again puts a request back in the box, which waits until the current run is over.
                      canCompose={configured && !requestsUnavailable && (!askOnly || !!m.result?.ask) && !pending && !sending}
                      asking={asking}
                      onUndo={onUndoTurn}
                      onReview={onReviewTurn}
                      continueNote={configured && notice ? noticeId : undefined}
                      onContinue={m.id === resumable && !sending && configured ? onContinueTurn : undefined}
                      // Continue sends the request it carries on with that request's own reach: said on the button when it is
                      // the whole site and the composer, beside it, now says less.
                      continueLabel={
                        m.id === resumable && scopeValue !== 'site' && scopeValue !== 'wide' && continuesSite(m, previousUser(msgs, i))
                          ? 'Continue whole-site edit'
                          : undefined
                      }
                      onRetry={m.id === retryable && !sending && configured ? onRetryTurn : undefined}
                    />
                  )}
                  {compactedAfter.has(m.id) && <CompactionMarker />}
                  {m.id === conversation?.lineage?.throughMessageId && (
                    <div className="branch-start" data-branch-start={m.id}>
                      <GitBranch aria-hidden="true" /> This branch starts here
                      {branched && !comparing && (
                        <button className="link-btn" type="button" onClick={() => void openDesignVariations()}>
                          Compare designs
                        </button>
                      )}
                    </div>
                  )}
                </Fragment>
              ))}
            </FindContext.Provider>
          </RevealContext.Provider>
        </div>
        {/* Its own row under the log rather than over it, so it never covers the turn being read. */}
        {away && msgs.length > 0 && (
          <div className="chat-jump-row">
            <button className="chat-jump" onClick={jumpToLatest}>
              <ArrowDown aria-hidden="true" /> Jump to latest
            </button>
          </div>
        )}
      </div>
      {((busy && !runHere) || !!asksRun) && (
        // Another thread's request goes on in the background: its question is answered there, so Answer goes back to
        // it, and Stop stops that request by its ID and goes back to it too, where its outcome shows (#1125). It is laid
        // out as this thread's strip is: what it is doing on the first row, its actions under it at the row's end.
        <div
          className={`run-strip elsewhere${anyRunStatus === 'awaiting-input' ? ' waiting' : ''}${anyRunStatus === 'stopping' ? ' stopping' : ''}`}
          data-elsewhere-run-id={anyRunId ?? undefined}
        >
          <span className="run-icon" aria-hidden="true">
            {anyRunStatus === 'awaiting-input' ? (
              <CircleHelp />
            ) : (
              <Spinner key={anyRunStatus === 'stopping' ? 'stopping' : 'working'} decorative />
            )}
          </span>
          <span className="run-phase" role="status">
            {anyRunStatus === 'awaiting-input'
              ? reviewing && !asksRun
                ? 'The AI is waiting on the review that is open'
                : 'The AI needs your answer in another conversation'
              : anyRunStatus === 'stopping'
                ? 'Stopping in another conversation'
                : 'Working in another conversation'}
          </span>
          <span className="run-actions">
            {/* Not while the form-routing review is open over the chat: that question is answered there (#1322). */}
            {runThreadId && !(anyRunStatus === 'awaiting-input' && reviewing && !asksRun) && (
              // The one filled action is the answer it waits for; going there otherwise is quiet, like Stop.
              <button
                className={`btn btn-sm ${anyRunStatus === 'awaiting-input' ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => toRunThread()}
              >
                {anyRunStatus === 'awaiting-input' ? 'Answer' : 'Go to conversation'}
              </button>
            )}
            {anyRunStatus !== 'stopping' && (
              <Tooltip
                state={
                  anyRunMode === 'ask'
                    ? 'Stops that question'
                    : elsewhereCapturing
                      ? 'Stops capturing the client review edition; the changes are kept'
                      : 'Stops that request and undoes its changes'
                }
              >
                <button
                  className="btn btn-sm btn-ghost run-stop"
                  onClick={() => {
                    // That request only, and its thread as it is now: the request may end before the thread opens.
                    const id = runThreadId;
                    if (anyRunId) stopRun(anyRunId);
                    toRunThread(id);
                  }}
                >
                  <Square fill="currentColor" aria-hidden="true" />{' '}
                  {anyRunMode === 'ask' ? 'Stop' : elsewhereCapturing ? 'Stop capture' : 'Stop and undo'}
                </button>
              </Tooltip>
            )}
          </span>
        </div>
      )}
      {/* Above the notes while the AI works; right over its question while one waits, so nothing comes between them. */}
      {!stripAsking && runStrip}
      {configured && provider?.warning && (
        <div className="scope-note danger" role="status">
          <TriangleAlert />
          <span>{provider.warning}</span>
        </div>
      )}
      {handed && (
        <div className="scope-note held-request" role="status">
          <Component />
          <span>
            <span>
              {handed.held ? 'Waiting to send' : 'About to send'}: {handed.text}
            </span>{' '}
            {/* With no AI set up, Send could only open Settings: the link says so rather than promising a send (#5245). One
                button either way, so the keyboard is still on it once Settings close with the AI set up. */}
            {handed.held && (
              <Tooltip state={configured && running ? 'Available when the current request finishes' : undefined}>
                <button
                  className="link"
                  disabled={configured && (running || sending || !conversation)}
                  onClick={configured ? () => sendHanded(handed) : openSettings}
                >
                  {configured ? 'Send' : 'Connect AI to send'}
                </button>
              </Tooltip>
            )}{' '}
            <button className="link" disabled={sending} onClick={() => setState({ chatRequest: null })}>
              Discard
            </button>
          </span>
        </div>
      )}
      {queue && (
        // Its changes are said once each through the chat's announcer, not by reading the whole card again.
        <details
          key={queue.conversationId}
          open
          className={`scope-note queued-message${queue.paused ? ' held' : ''}`}
          data-queued-count={queue.items.length}
        >
          <summary>
            <Clock aria-hidden="true" />
            <span className="queued-head">
              <strong>{queue.paused ? 'Paused' : 'Queued'}</strong>
              {queue.paused ? (
                <span className="queued-why">: {queue.paused}</span>
              ) : queue.items.length === 1 ? (
                ' until this request succeeds'
              ) : (
                ' to send in order'
              )}
            </span>
            {queue.items.length > 1 && <span className="badge">{queue.items.length}</span>}
            <ChevronDown className="caret" aria-hidden="true" />
          </summary>
          <div className="queued-body">
            {queue.paused && queue.items.length > 1 && (
              <span className="queued-actions">
                <Tooltip
                  state={resumeState ?? 'Send the first message now, then each remaining message after the previous request succeeds'}
                >
                  <button className="link" disabled={!!resumeState} onClick={() => resumeQueue(queue)}>
                    Resume
                  </button>
                </Tooltip>
              </span>
            )}
            <ol className="queued-list" aria-label="Queued messages">
              {queue.items.map((item) => {
                const ids = item.context.assetIds ?? [];
                const files = item.context.textFiles ?? [];
                const itemShots = item.context.screenshots ?? [];
                const nowState = sendNowState(item);
                const busyItem = queue.sending === item.id || !!item.editing;
                return (
                  <li key={item.id} className="queued-item" data-queued-id={item.id}>
                    {queue.sending === item.id && <span className="queued-state">Sending</span>}
                    <span className="queued-text">
                      <MentionedText text={item.text.trim()} />
                    </span>
                    {ids.length > 0 && <ImageChips images={ids.map(chipRef)} label="Images and documents in this queued message" />}
                    {files.length > 0 && <TextFileChips files={files} label="Text files in this queued message" />}
                    {itemShots.length > 0 && <ScreenshotChips shots={itemShots} label="Screenshots in this queued message" />}
                    <span className="queued-target">{queuedTarget(item.context)}</span>
                    <span className="queued-actions">
                      <Tooltip
                        state={nowState ?? (runHere ? 'Add this to the current request at its next step' : 'Send just this message now')}
                      >
                        <button
                          className="link"
                          disabled={!!nowState}
                          onClick={() => (runHere ? steerQueued(queue, item) : sendQueued(queue, item, false))}
                        >
                          Send now
                        </button>
                      </Tooltip>
                      <Tooltip state={asking ? 'Answer the question first' : undefined}>
                        <button className="link" disabled={busyItem || !!asking} onClick={() => void editQueued(queue, item)}>
                          Edit
                        </button>
                      </Tooltip>
                      <button className="link" disabled={busyItem} onClick={() => removeQueued(queue, item)}>
                        Remove
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        </details>
      )}
      {configured && notice && (
        <div className={`scope-note switch-note${notice.leavesComputer ? ' danger' : ''}`} role="status">
          {/* The danger notes' own glyph when messages leave this computer; otherwise it is information. */}
          {notice.leavesComputer ? <TriangleAlert /> : <Info />}
          <span>
            <span id={noticeId}>{switchNoticeText(notice)}</span>{' '}
            <Tooltip state="Starts a new conversation with your unsent message, without the earlier ones">
              <button className="link" disabled={clearingHistory || sending} onClick={startFresh}>
                Start fresh
              </button>
            </Tooltip>
          </span>
        </div>
      )}
      {/* Kept in place while a local model takes the message, so the note is announced when it appears. */}
      {localModel && (
        <div className="headroom-live" role="status">
          {headroom && (
            <div className="scope-note headroom-note">
              <TriangleAlert />
              <span>
                <span id={headroomId}>{headroom.text}</span>
                {headroom.kind !== 'history' ? (
                  <>
                    {' '}
                    <button className="link" onClick={openSettings}>
                      Open AI settings
                    </button>
                  </>
                ) : (
                  // The note about switching models, when it shows, already offers Start fresh.
                  !notice && (
                    <>
                      {' '}
                      <Tooltip state="Starts a new conversation with your unsent message, without the earlier ones">
                        <button className="link" disabled={clearingHistory || sending} onClick={startFresh}>
                          Start fresh
                        </button>
                      </Tooltip>
                    </>
                  )
                )}
              </span>
            </div>
          )}
        </div>
      )}
      {stripAsking && runStrip}
      {/* Shown whenever a question waits, even if the provider was changed meanwhile: the run still needs it. */}
      {asking && (
        // The question waiting for an answer sits by the composer, which answers it; a choice answers it in one click.
        <div
          className="question-card"
          role="group"
          aria-labelledby="ai-question-text"
          onScroll={markScrolled}
          data-run-id={asking.runId}
          data-message-id={asking.messageId}
          data-question-id={asking.question.id}
        >
          <div className="question-text" id="ai-question-text" ref={measureQuestion}>
            {asking.question.text}
          </div>
          {/* What the app asks the author to allow, as it would be written or sent: an endpoint's code or test request (#1974). */}
          {asking.question.detail && (
            <pre className="question-detail" tabIndex={0} aria-label="What you are asked to allow">
              {asking.question.detail}
            </pre>
          )}
          {/* What yes allows is said right under the question, before how to answer it and before it is given. */}
          {asking.question.widen && (
            <p className="question-scope" id="ai-question-scope">
              <Globe aria-hidden="true" /> {widenNote(conversation, asking.question, asking.messageId)}
            </p>
          )}
          {/* A collaborator's request never gets code, whatever the host's setting, so only the user's own offers it. */}
          {!msgs.find((m) => m.id === asking.messageId)?.guest && SAYS_DEVELOPER_MODE.test(asking.question.text) && (
            <DeveloperModeOffer waiting />
          )}
          {/* The app's question about where forms send is answered in its own dialog, which shows each address before
              and after (#1130); the card opens it again. A long list scrolls the card under its pinned question. */}
          {asking.question.formRouting ? (
            <div className="question-options">
              <div className="choices">
                <QuestionChoice label="Review changes" onChoose={() => requestRoutingReview()} />
              </div>
            </div>
          ) : (
            (offeredImages(asking.question).length > 0 || asking.question.choices.length > 0) && (
              <div className="question-options">
                {offeredImages(asking.question).length > 0 && (
                  <ImageChoices
                    key={askingKey}
                    images={offeredImages(asking.question)}
                    onChoose={(img) => {
                      void answer(asking, img, false);
                      focusComposer();
                    }}
                  />
                )}
                {asking.question.choices.length > 0 && (
                  <div className="choices">
                    {/* A widening question's first choice allows it. It is listed after the answer that keeps the
                      request where it was, so the quickest click never widens it, and it carries the site-wide
                      globe of the note above it. The answers sent are the choices as asked. */}
                    {(asking.question.widen
                      ? asking.question.choices.map((c, i) => ({ c, i })).reverse()
                      : asking.question.choices.map((c, i) => ({ c, i }))
                    ).map(({ c, i }) => {
                      const widens = !!asking.question.widen && i === 0;
                      const keeps = !!asking.question.widen && i === asking.question.choices.length - 1;
                      // A described choice answers with its label alone (#2537).
                      return (
                        <QuestionChoice
                          key={`${i}:${c}`}
                          label={c}
                          description={asking.question.widen ? null : choiceDescription(asking.question, i)}
                          widens={widens}
                          keeps={keeps}
                          scopeId={asking.question.widen && !keeps ? 'ai-question-scope' : undefined}
                          onChoose={() => {
                            void answer(asking, c, false);
                            focusComposer();
                          }}
                        />
                      );
                    })}
                  </div>
                )}
                <MissingImageChoices images={offeredImages(asking.question)} />
              </div>
            )
          )}
          {/* What else to know about answering, after the answers as a footnote: a typed "yes" allows a wider change, who
              the answer goes to, the unsent message kept. The answers and the composer already say how to answer. */}
          {askingHint && (
            <p className="question-hint" id="ai-question-hint">
              {askingHint}
            </p>
          )}
        </div>
      )}
      {!asking && changedTarget?.notice}
      {askOnly && msgs.length > 0 && <p className="chat-byok-note">New messages aren’t saved in this read-only project.</p>}
      {!requestsUnavailable && (configured || asking || draftFirst) ? (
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
            // While a question waits, one image file dropped here answers it (#1968).
            if (asking) {
              const dropped = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
              return void (dropped.length && answerWithNewImage(asking, (target, still) => importAnswerImage(dropped, target, still)));
            }
            // Text files are source copy for the AI to read (#1925): attached whole, never imported into Assets.
            const { texts, others } = splitDrop([...e.dataTransfer.files]);
            const paths = others.map((f) => api.pathForFile(f)).filter(Boolean);
            // The composer is focused for what was added only while it shows their message, and nothing else has focus.
            const refocus = (added: number, to: string | null) =>
              added &&
              to === getState().conversation?.id &&
              (document.activeElement === document.body || document.activeElement === taRef.current) &&
              focusComposer();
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
              aria-activedescendant={
                slashOpen ? slashOption(slashAt) : mentionOpen && mentionRows.length ? mentionOption(mentionAt) : undefined
              }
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
          {needsInstructions && (
            <p className="composer-instructions" id={`${headroomId}-instructions`}>
              {askMode
                ? 'Add your question about the design.'
                : mentionBox.shown.mentions.length > 1
                  ? 'Describe what to bring over from each chat.'
                  : 'Describe what to bring over from this chat.'}
            </p>
          )}
          {/* What goes with the message, under it: what it applies to, then its images. While a question waits, the
              composer only answers it, and both come back afterwards. */}
          {/* What goes with the message, under its text: its images and documents, then its text files. */}
          {!asking &&
            (images.length > 0 ||
              textFiles.length > 0 ||
              shots.length > 0 ||
              !!attachedCopy ||
              (!!offerCopyId && !!conversation) ||
              !!startupBrief) && (
              <div className="composer-attachments">
                {startupBrief && (
                  <StartupBriefChip
                    brief={startupBrief}
                    onRemove={() => {
                      const opening = getState().snapshot?.workspaceKey;
                      focusComposer();
                      if (!opening) return;
                      // Said as main answers: a request sent a moment before may have taken it already.
                      void api.project.dismissStartupBrief(opening).then(
                        (removed) =>
                          setAnnounce(
                            removed
                              ? 'The site brief will not go with your message.'
                              : 'The site brief was already sent, or is no longer kept.'
                          ),
                        () => setAnnounce('The site brief could not be removed.')
                      );
                    }}
                  />
                )}
                <ImageChips
                  images={images.map(chipRef)}
                  label="Images and documents in your next message"
                  onRemove={(id) => {
                    if (!conversation) return;
                    setState({
                      chatImages: withImages(
                        getState().chatImages,
                        conversation.id,
                        imagesFor(getState().chatImages, conversation.id).filter((x) => x !== id)
                      )
                    });
                    focusComposer();
                  }}
                />
                <TextFileChips
                  files={textFiles}
                  label="Text files in your next message"
                  onRemove={(id) => {
                    if (!conversation) return;
                    setState({
                      chatTextFiles: withTextFiles(
                        getState().chatTextFiles,
                        conversation.id,
                        textFilesFor(getState().chatTextFiles, conversation.id).filter((f) => f.id !== id)
                      )
                    });
                    focusComposer();
                  }}
                />
                {/* Regions of the canvas captured for the AI (#4538), their pictures kept with the conversation. */}
                <ScreenshotChips
                  shots={shots}
                  label="Screenshots in your next message"
                  onRemove={(id) => {
                    if (!conversation) return;
                    setState({
                      chatScreenshots: withScreenshots(
                        getState().chatScreenshots,
                        conversation.id,
                        screenshotsFor(getState().chatScreenshots, conversation.id).filter((x) => x.id !== id)
                      )
                    });
                    focusComposer();
                  }}
                />
                {/* The copied component, attached (#3476), or offered while Copy component holds one of this project's. */}
                {attachedCopy ? (
                  <CopiedComponentChip
                    copy={attachedCopy}
                    onRemove={() => {
                      if (!conversation) return;
                      setState({ chatCopiedComponent: withAttachedCopy(getState().chatCopiedComponent, conversation.id, null) });
                      setAnnounce(`${attachedCopy.label} is no longer attached to your message.`);
                      focusComposer();
                    }}
                  />
                ) : (
                  offerCopyId &&
                  conversation && (
                    <AttachCopyOffer
                      label={offerCopyLabel}
                      onAttach={() => {
                        const offered = offerCopyId;
                        const opening = getState().snapshot?.workspaceKey;
                        // Only a copy the app has taken is attached, and only the one offered: a Copy refused meanwhile, or
                        // replaced by another, attaches nothing.
                        attachingCopyStarted();
                        void confirmedComponentCopy()
                          .finally(attachingCopyEnded)
                          .then(
                            (copy) => {
                              // Nor into a conversation left while the Copy was being taken (a message waits for it to settle).
                              if (
                                !copy ||
                                copy.definitionId !== offered ||
                                getState().snapshot?.workspaceKey !== opening ||
                                getState().conversation?.id !== conversation.id
                              )
                                return;
                              setState({ chatCopiedComponent: withAttachedCopy(getState().chatCopiedComponent, conversation.id, copy) });
                              setAnnounce(`${copy.label} is attached to your message.`);
                            },
                            () => undefined
                          );
                        focusComposer();
                      }}
                    />
                  )
                )}
              </div>
            )}
          {followUpKeys && keyHint}
          <div className="composer-foot">
            {!asking && !configured && draftBox === 'manual' && <span className="composer-connect-note">Draft only</span>}
            {!asking && configured && modelButton}
            {asking || followUpKeys ? <span className="grow" /> : keyHint}
            {!asking && meterOn && conversation && (
              <ContextMeter
                used={meterUsed}
                total={meterOn.tokens}
                assumed={meterOn.assumed}
                model={forecast?.model ?? (next ? recipientText(next) : 'the model')}
                conversationId={conversation.id}
                compacting={compacting}
                compactBlocked={
                  anyRun || sending || clearingHistory
                    ? 'Available when the AI finishes.'
                    : snap.readOnly
                      ? 'Not available while this project is open read-only.'
                      : !meterReplay.compactable
                        ? 'There’s nothing older in this conversation to compact yet.'
                        : null
                }
                onCompact={() => void compactConversation()}
                autoCompact={settings?.ai.autoCompact ?? null}
                onAutoCompact={(autoCompact: AutoCompactThreshold | 'off') =>
                  void saveSettings({ ai: { autoCompact } }).catch((e: unknown) =>
                    toast(e instanceof Error && e.message ? e.message : 'Could not save the setting.', 'error')
                  )
                }
              />
            )}
            {takesImage(asking) && (takesNewImage(asking) || attachable.some((i) => i.kind !== 'document')) && (
              // While a question waits, an image answers it (#1968): one from the library, or one added from the computer.
              <Tooltip label="Answer with an image">
                <button
                  type="button"
                  className="icon-btn sm composer-attach"
                  aria-label="Answer with an image"
                  {...attachMenu.triggerProps()}
                  onClick={(e) => answerImages(e.currentTarget, asking)}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                    e.preventDefault();
                    answerImages(e.currentTarget, asking, e.key === 'ArrowUp');
                  }}
                >
                  <ImagePlus />
                </button>
              </Tooltip>
            )}
            {!asking && (
              // Text files from this computer (#1925), and library images and documents in one click, by name and ID;
              // Assets is a click further for browsing.
              <Tooltip label="Attach files" state="Text files, or images and documents from Assets">
                <button
                  type="button"
                  className="icon-btn sm composer-attach"
                  aria-label="Attach files"
                  {...attachMenu.triggerProps()}
                  onClick={(e) => addImages(e.currentTarget)}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                    e.preventDefault();
                    addImages(e.currentTarget, e.key === 'ArrowUp');
                  }}
                >
                  <Paperclip />
                </button>
              </Tooltip>
            )}
            {!asking && !snap.readOnly && (
              // A region of the page on the canvas, captured for the AI (#4538): the picture stays out of Assets.
              <Tooltip label="Capture a screenshot" shortcut="captureScreenshot" state="Drag over the page on the canvas">
                <button
                  type="button"
                  className="icon-btn sm composer-attach"
                  aria-label="Capture a screenshot of the canvas"
                  onClick={() => startRegionCapture()}
                >
                  <Camera />
                </button>
              </Tooltip>
            )}
            {!asking && conversation && <DictationButton dictation={dictation} state={dictationState} />}
            {!asking && !runHere && configured && !askMode && !snap.readOnly && (
              // Try variations (#5176): two or three takes on the request, each in a conversation of its own, tried on
              // drafts of this conversation's design while the site stays as it is.
              <Tooltip label="Try variations" state={chatVariations ? 'Your message is tried as variations' : undefined}>
                <button
                  type="button"
                  className={`icon-btn sm composer-variations${chatVariations ? ' active' : ''}`}
                  aria-label="Try variations of this request"
                  aria-pressed={chatVariations}
                  disabled={switching || (!canFanOut && !chatVariations)}
                  {...variationsMenu.triggerProps()}
                  onClick={(e) =>
                    variationsMenu.openAt(
                      e.currentTarget,
                      [
                        // A slash command, an empty message or a request in flight is never fanned out (#5400); the armed
                        // mode can still be cancelled then.
                        ...(canFanOut
                          ? [
                              { info: true, label: 'Each variation sends a separate AI request in its own branch.' },
                              ...(hasShots
                                ? [
                                    {
                                      info: true,
                                      label:
                                        'Variations can’t be tried with screenshots attached. Remove them to try variations, or send as one request.'
                                    }
                                  ]
                                : []),
                              {
                                label: 'Try 2 variations',
                                icon: <Shuffle />,
                                disabled: hasShots,
                                onSelect: () => void send(undefined, undefined, { variations: 2 })
                              },
                              {
                                label: 'Try 3 variations',
                                icon: <Shuffle />,
                                disabled: hasShots,
                                onSelect: () => void send(undefined, undefined, { variations: 3 })
                              }
                            ]
                          : []),
                        ...(chatVariations
                          ? [
                              ...(canFanOut ? [{ separator: true }] : []),
                              { label: 'Send as one request instead', onSelect: () => setState({ chatVariations: null }) }
                            ]
                          : [])
                      ],
                      'Try variations'
                    )
                  }
                >
                  <Shuffle />
                </button>
              </Tooltip>
            )}
            {command ? (
              <Tooltip label={commandLabel} state="Runs in the editor without sending a message to the AI">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  aria-label={commandLabel}
                  disabled={switching}
                  onClick={(e) => {
                    if (e.detail > 1) return;
                    dictation.cancel();
                    runCommand(command);
                  }}
                >
                  Run
                </button>
              </Tooltip>
            ) : asking ? (
              <Tooltip label="Send answer">
                <button
                  className="send-btn"
                  disabled={!answerText.trim()}
                  aria-label="Send answer"
                  onClick={(e) => {
                    // The second click of a double click would land on Send once the question is answered.
                    if (e.detail > 1) return;
                    void answer(asking, answerText, true);
                    focusComposer();
                  }}
                >
                  <ArrowUp />
                </button>
              </Tooltip>
            ) : runHere ? (
              // While this conversation's request runs, the message is queued to go after it (#1998), or sent into it
              // to steer it (#4540).
              <>
                {/* Named in the tooltip while a narrow composer shows only the icons (#5304). */}
                <Tooltip
                  clipped=".queue-btn-text"
                  state={
                    dropping
                      ? 'Available once the dropped files are added'
                      : 'Sends after this request succeeds. Switching conversations pauses the queue.'
                  }
                >
                  <button
                    className="send-btn queue-btn"
                    disabled={!draft.trim() || !!changedTarget || sending || steering || waiting || dropping}
                    onClick={(e) => {
                      if (e.detail > 1) return;
                      dictation.cancel();
                      queueDraft();
                    }}
                  >
                    <Clock aria-hidden="true" /> <span className="queue-btn-text">Queue</span>
                  </button>
                </Tooltip>
                <Tooltip
                  clipped=".queue-btn-text"
                  state={
                    waiting
                      ? 'Answer the question first'
                      : dropping
                        ? 'Available once the dropped files are added'
                        : runStatus === 'stopping'
                          ? 'The request is stopping'
                          : queuedHere
                            ? 'Available once this request starts'
                            : steerWhy
                              ? `Queue it instead. ${steerWhy}`
                              : 'Add to the current request at the AI’s next step'
                  }
                >
                  <button
                    className="send-btn queue-btn steer-btn"
                    disabled={!draft.trim() || !!changedTarget || sending || steering || dropping || !canSteer}
                    onClick={(e) => {
                      if (e.detail > 1) return;
                      dictation.cancel();
                      void steerDraft();
                    }}
                  >
                    <ArrowUp aria-hidden="true" /> <span className="queue-btn-text">Steer</span>
                  </button>
                </Tooltip>
              </>
            ) : !configured && draftBox === 'manual' ? (
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Done editing draft"
                onClick={() => {
                  setDraftBox(null);
                  requestAnimationFrame(() => (draftButton.current ?? logRef.current)?.focus());
                }}
              >
                Done
              </button>
            ) : !configured ? (
              <button className="btn btn-sm btn-primary" onClick={openSettings}>
                <KeyRound /> Connect to send…
              </button>
            ) : (
              <>
                <Tooltip
                  label={chatVariations && !askMode ? 'Try 2 variations' : 'Send'}
                  state={
                    changedTarget
                      ? 'Choose where to apply this draft first'
                      : running
                        ? 'You can send once the request in the other conversation finishes'
                        : undefined
                  }
                >
                  <button
                    className="send-btn"
                    disabled={!draft.trim() || !!changedTarget || switching || running || sending || steering}
                    aria-label={
                      running
                        ? 'Send (available when the other conversation’s request finishes)'
                        : chatVariations && !askMode
                          ? 'Try 2 variations'
                          : 'Send'
                    }
                    onClick={(e) => {
                      if (e.detail > 1) return;
                      dictation.cancel();
                      void send(undefined, undefined, chatVariations && !askMode ? { variations: 2 } : undefined);
                    }}
                  >
                    <ArrowUp />
                  </button>
                </Tooltip>
              </>
            )}
          </div>
          {/* While dictating (#4536): the microphone's waveform and what dictation is doing, under the composer. */}
          {!asking && <DictationBar dictation={dictation} state={dictationState} />}
        </div>
      ) : null}
      {/* Outside the composer, so its presses never reach the composer's own (which put the caret in the message). */}
      {chipPopover}
      {requestsUnavailable && snap.readOnly && msgs.length > 0 && (
        <div className="chat-connect" role="status">
          <span>AI requests unavailable. {snap.readOnly.reason}</span>
        </div>
      )}
      {!requestsUnavailable && !configured && !asking && msgs.length > 0 && (
        <div className="chat-connect">
          {waitingForDevice ? (
            <>
              <span>{waitingForDevice}</span>
              <span className="chat-connect-actions">{connectedModelButton(true, true)}</span>
            </>
          ) : anyConnected ? (
            <>
              <span>{provider?.label ?? 'This chat’s provider'} isn’t set up. Choose another model for this chat, or set it up again.</span>
              <span className="chat-connect-actions">
                {connectedModelButton(true, true)}
                <button className="btn btn-sm" onClick={() => (provider ? openProviderSettings(provider.id) : openSettings())}>
                  <KeyRound /> {provider ? `Reconnect ${provider.label}` : 'Connect'}
                </button>
              </span>
            </>
          ) : (
            <>
              <span>Connect an AI provider to continue this conversation.</span>
              <span className="chat-connect-actions">
                <button className="btn btn-sm btn-primary" onClick={openSettings}>
                  <KeyRound /> Connect
                </button>
              </span>
            </>
          )}
          {draftLink}
        </div>
      )}
      {attachMenu.node}
      {scopeMenu.node}
      {modeMenu.node}
      {modelMenu.node}
      {variationsMenu.node}
      {guideOpen && <ChatGuideDialog onClose={() => setGuideOpen(false)} />}
      {createPortal(
        <div className="sr-only" role="status" aria-live="polite">
          {announce}
        </div>,
        document.body
      )}
      {createPortal(
        <div className="sr-only" role="status" aria-live="polite" data-testid="elsewhere-question-note">
          {elsewhereNote}
        </div>,
        document.body
      )}
    </div>
  );
  // A conversation chip in the messages opens the conversation it names (#5174).
  return (
    <OpenConversationContext.Provider value={openNamed}>
      <TurnForkContext.Provider value={turnForks}>
        <TurnDirectionsContext.Provider value={turnDirections}>{body}</TurnDirectionsContext.Provider>
      </TurnForkContext.Provider>
    </OpenConversationContext.Provider>
  );
}
