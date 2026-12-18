import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { setState, shownRun, conversationForControls, useStore, selectChatDraft, selectChatImages, variationsArmed } from '../../store';
import { hasChatDraft, screenshotsFor, textFilesFor } from '../../lib/chatDrafts';
import type { LocalListing } from '../../lib/modelPicker';
import { previewAddress } from '../../lib/preview-place';
import { attachedCopyFor } from '../../lib/chatCopiedComponent';
import { componentCopyHere } from '../../lib/clipboard';
import { useMenu } from '../../components/ui';
import type { AiSetupHandle } from './AiSetup';
import { type TurnActions, requestBefore } from './turn';

/**
 * What the AI panel reads from the store, the state and refs it keeps for itself, and the ways focus goes back to it.
 */
export function useChatState() {
  // The request running in this thread: what the panel shows, stops and answers. A request in another thread holds
  // the app all the same (nothing is sent meanwhile), and is shown there.
  const runStatus = useStore((s) => shownRun(s)?.status ?? null);
  const activeRunId = useStore((s) => shownRun(s)?.runId ?? null);
  // Stopped, what it finished being checked and kept (#6943): its status still says what is going on.
  const keeping = useStore((s) => !!shownRun(s)?.keeping);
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
  const appKeeping = useStore((s) => s.runKeeping);
  const elsewhereKeeping = asksRun ? !!asksRun.keeping : appKeeping;
  const appRunMode = useStore((s) => s.runMode);
  const anyRunMode = asksRun?.mode ?? appRunMode;
  const appRunThread = useStore((s) => s.runConversationId);
  const runThreadId = asksRun?.conversationId ?? appRunThread;
  const anyRunId = asksRun?.runId ?? appRunId;
  // Each conversation keeps its own unsent message.
  const draft = useStore(selectChatDraft);
  // A draft's length warning also counts the reply so far. With no draft only the log needs
  // each piece. As soon as the run stops, all controls get the complete reply.
  const conversation = useStore((s) => conversationForControls(s.conversation, !draft && runStatus === 'running' ? activeRunId : null));
  // ...and the library images attached to it, by asset ID.
  const images = useStore(selectChatImages);
  // ...and the text files attached to it as source copy (#1925), whole.
  const textFiles = useStore((s) => textFilesFor(s.chatTextFiles, s.conversation?.id));
  // Canvas screenshots attached to the message (#4538): what each shows; their pictures are in the chat folder.
  const shots = useStore((s) => screenshotsFor(s.chatScreenshots, s.conversation?.id));
  // The copied component attached to the message (#3476), and the one Copy component holds, which the composer offers.
  const attachedCopy = useStore((s) => attachedCopyFor(s.chatCopiedComponent, s.conversation?.id));
  const hasDraft = useStore((s) => !!s.conversation && hasChatDraft(s, s.conversation.id));
  /** A draft left in another conversation (one never saved is offered back from the conversation bar). */
  const draftsElsewhere = useStore((s) =>
    [
      ...new Set([s.chatDrafts, s.chatImages, s.chatTextFiles, s.chatScreenshots, s.chatCopiedComponent].flatMap((m) => Object.keys(m)))
    ].some((id) => id !== s.conversation?.id && hasChatDraft(s, id))
  );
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
  const setupId = useId();
  /** The setup on screen, whose confirm step the composer's Connect to send opens (#6837). */
  const aiSetup = useRef<AiSetupHandle>(null);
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
  const [guideOpen, setGuideOpen] = useState<false | 'editing' | 'context'>(false);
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
  const setupMenu = useMenu();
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
  /**
   * Another thread is read, or a new one started, while a request goes on in its own (#1125); never while Clear history
   * is under way, whose fresh conversation is the one open after it.
   */
  const [clearingHistory, setClearingHistory] = useState(false);
  const focusComposer = () => requestAnimationFrame(() => taRef.current?.focus());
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

  return {
    conversation,
    runStatus,
    activeRunId,
    busy,
    asksRun,
    asksElsewhereAll,
    anyRunStatus,
    elsewhereCapturing,
    elsewhereKeeping,
    keeping,
    anyRunMode,
    runThreadId,
    anyRunId,
    draft,
    images,
    textFiles,
    shots,
    attachedCopy,
    hasDraft,
    draftsElsewhere,
    offerCopyId,
    offerCopyLabel,
    selection,
    layerSet,
    pageId,
    definitionMode,
    templateMode,
    openPostRef,
    listed,
    centre,
    postView,
    editorMode,
    postPreviewAt,
    previewAt,
    seoSubject,
    snap,
    viewport,
    ctxChosen,
    siteGrants,
    targetSite,
    setAside,
    chatVariations,
    variationsMenu,
    runMode,
    askOnly,
    requestsUnavailable,
    askMode,
    providers,
    settings,
    chatFocus,
    chatCodeAdd,
    chatCodeFocus,
    aiOpen,
    draftBox,
    setDraftBox,
    draftFirst,
    draftButton,
    setupId,
    aiSetup,
    logRef,
    taRef,
    fileOver,
    setFileOver,
    fileDepth,
    setDroppingCount,
    dropping,
    caret,
    setCaret,
    boxFocused,
    setBoxFocused,
    mentionShut,
    setMentionShut,
    mentionActive,
    setMentionActive,
    mentionListId,
    slashShut,
    setSlashShut,
    slashActive,
    setSlashActive,
    slashListId,
    guideOpen,
    setGuideOpen,
    openChats,
    following,
    lastTop,
    readerAt,
    dragging,
    jumping,
    opened,
    sent,
    turnActions,
    onUndoTurn,
    onReviewTurn,
    onContinueTurn,
    onRetryTurn,
    away,
    setAway,
    frozenScope,
    attachMenu,
    scopeMenu,
    modeMenu,
    modelMenu,
    setupMenu,
    sending,
    setSending,
    switching,
    sendOnEnter,
    localListing,
    setLocalListing,
    listingSeq,
    announce,
    setAnnounce,
    elsewhereNote,
    setElsewhereNote,
    notedElsewhere,
    announced,
    sayOnce,
    trackedRun,
    shownConversation,
    history,
    clearingHistory,
    setClearingHistory,
    focusComposer,
    focusLost,
    focusOpened
  };
}

export type ChatState = ReturnType<typeof useChatState>;
/** The project open in the editor, once there is one: everything after the panel's first check has it. */
export type OpenProject = NonNullable<ChatState['snap']>;
