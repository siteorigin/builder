import { useEffect, useLayoutEffect, useState } from 'react';
import {
  api,
  applyAiEvent,
  designNotice,
  detachedRun,
  getState,
  memoryRelease,
  followSite,
  noteUnread,
  persistChatState,
  persistPlaces,
  projectHistory,
  restoreLayout,
  restoreRightTab,
  saveLocal,
  savedAltReview,
  setState,
  showConversation,
  shownUpdate,
  claimNavigation,
  carryChatDraft,
  toast,
  transport,
  useStore,
  whenThemesReady,
  type PreviewScheme
} from './store';
import { cleanDrafts, cleanDraftSettings, cleanGrants, cleanImages, cleanScreenshots, cleanTextFiles, restorePlan } from './lib/chatDrafts';
import { readFirstSteps } from '@shared/first-steps-record';
import { readPersonalizeRecord } from '@shared/personalize';
import { cleanCommentPins, NO_COMMENT_PINS } from '@shared/comment-pins';
import { persistCommentPins, pinRunEvent } from './lib/comment-pins';
import { settleViewAs } from './lib/view-as';
import { Welcome } from './Welcome';
import { ThemesHost } from './components/ThemesView';
import { handOffPath } from './lib/folder-handoff';
import { DamagedProjectModal, DownloadingModal, UnpackingModal } from './components/ProjectDialogs';
import { EditorSkeleton } from './components/EditorSkeleton';
import { Toasts, openDialogs, openMenus } from './components/ui';
import { escapeOverEditor } from './components/Tooltip';
import { ConfirmHost } from './components/ConfirmDialog';
import { FormRoutingHost } from './components/FormRoutingHost';
import { forgetComponentThumbs } from './components/ComponentThumb';
import {
  focusedSurface,
  forwardedCanvasCommandRuns,
  forwardedCursorChatRuns,
  forwardedKeyRuns,
  forwardedVisitorStep,
  menuHistoryOwner,
  type HistoryContext
} from './lib/history';
import { runWriterHistory, runWriterShownUndo } from './lib/post-draft';
import { liveEditOpen } from './lib/post-live';
import { pasteAndMatchStyle } from './lib/plain-paste';
import { closeProject, endEditingHold, forgetKeptDrafts, prepareToLeave, projectClosed } from './lib/leave';
import { RenderFailure, renderFailed } from './components/RenderFailure';
import { placeOn, readPlaces } from './lib/page-place';
import { readCarriedAlts } from './lib/carried-alts';
import { readAltReviews } from './lib/alt-review-saved';
import { prefetchKeptPage } from './lib/kept-page';
import { startEditorFonts } from './lib/editor-fonts';
import { isAskAiKey } from './lib/ask-ai-key';
import { canvasCommandKey, hasCommandModifier, isCursorChatKey } from '@shared/shortcuts';
import { followLive, syncPresence } from './lib/live-host';
import { followRemote, showsRemotePreview, syncRemotePresence } from './lib/remote-session';
import { syncElementLock } from './lib/element-lock';
import { RemoteViewer } from './RemoteViewer';
import { aiFeaturesOn } from './lib/ai-features';
import { followNotes } from './lib/notes-feed';
import { JoinLiveDialog } from './components/JoinLive';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { dockWaitsAtOpening } from './lib/layout';
import { projectDisplayName, windowTitle } from '@shared/project-name';
import { perfMarkAtCommit, perfOn, perfWork } from './lib/perf';
import { editorModule, loadEditor } from './lib/editor-module';
import { takeEarlyRecents } from './lib/early-recents';
import { followForTrace, reasonOf, traceEditor } from './lib/trace';
import { followDialogsForMenu, refusedUnderDialog } from './lib/menu-dialogs';
import { takeLinkPrompt } from './lib/deep-links';
import { DeepLinkDialog } from './components/DeepLinkDialog';
import { useI18n } from './lib/i18n';

/** What Undo and Redo, and keys forwarded from the preview frame, act on right now. */
/** Whether the Escape last pressed in a frame on the page was taken by an editor tooltip or a pointed-at preview. */
let escapeTaken = false;

function historyContext(): HistoryContext {
  const s = getState();
  // Text being edited on the canvas or in the preview: neither, before the editor's code has loaded.
  const editor = editorModule();
  return {
    editor: s.screen === 'editor',
    mode: s.mode,
    inlineEdit: editor?.inlineEdit.active ?? false,
    frameText: editor?.frameTextFocus.active ?? false,
    overlay: openDialogs.length > 0 || openMenus.count > 0,
    focus: focusedSurface(document.activeElement as HTMLElement | null)
  };
}

/** Tell the main process the palette the canvas previews now, and again whenever it changes. */
function followPreviewScheme(): () => void {
  let said: PreviewScheme | null = null;
  const say = () => {
    const scheme = getState().previewScheme;
    if (scheme === said) return;
    said = scheme;
    api.setPreviewScheme(scheme);
  };
  say();
  return useStore.subscribe(say);
}

export function App() {
  const screen = useStore((s) => s.screen);
  // No screen is shown until the project that is open (if any) is known, so a File menu command waiting for this
  // window reaches the screen that will stay: Welcome, or the editor of a project left open with no window (macOS).
  const [booted, setBooted] = useState(false);
  // The editor shows once its code has loaded and the theme catalogue it reads has arrived. Opening a project asks for
  // both well before the project is ready (an open on Welcome loads the code; the catalogue was asked for at launch),
  // so Welcome, showing the project as opening, is what stays on screen in the meantime, never a blank window.
  const packsReady = useStore((s) => s.packs.ready);
  const [loadedEditor, setLoadedEditor] = useState(editorModule);
  const [editorFailed, setEditorFailed] = useState<Error | null>(null);
  const editor = loadedEditor ?? editorModule();
  useEffect(() => {
    // A load that failed is tried again by the next opening.
    if (screen !== 'editor') return setEditorFailed(null);
    // Already here (an open on Welcome loaded it): shown as it is, with no render more.
    if (loadedEditor || editorModule()) return;
    let live = true;
    traceEditor('screen', 'loading the editor code');
    loadEditor().then(
      (m) => (traceEditor('screen', 'editor code loaded'), live && setLoadedEditor(m)),
      (e: unknown) => (
        traceEditor('error', () => `the editor code could not be loaded: ${reasonOf(e)}`),
        live && setEditorFailed(e instanceof Error ? e : new Error(String(e)))
      )
    );
    return () => {
      live = false;
    };
  }, [screen, loadedEditor]);
  // From the click on a recent project (or, for an open that began with a chooser, from the project's arrival) until
  // the editor can show, the window shows the editor's outline: one loading screen, never Welcome standing in.
  const directOpen = useStore((s) => s.openingProject);
  const shown: Presented =
    screen === 'editor' && ((editor && packsReady) || editorFailed) ? 'editor' : screen === 'editor' || directOpen ? 'opening' : 'welcome';
  const remotePreview = useStore(showsRemotePreview);
  const openingName = useStore(
    (s) => s.openingProject?.name ?? (s.screen === 'editor' && s.snapshot ? projectDisplayName(s.snapshot.state) : null)
  );
  const { t } = useI18n('app');
  // Said once for each opening, when its wait shows: the project's arrival (which ends the click's outline and starts the
  // editor's), or a card shown between (setting up the website tools), does not say it again.
  const [openingSaid, setOpeningSaid] = useState('');
  const openingSince = useStore((s) => s.openingSince);
  const [saidFor, setSaidFor] = useState<number | null>(null);
  // The opening lasts until its first page is ready (the canvas outlining it), whichever screen shows it: said here alone.
  const openingPage = useStore((s) => s.openingPage);
  const opening = shown === 'opening' || (shown === 'editor' && openingPage);
  useEffect(() => {
    // The editor's first render, before its canvas has said it is outlining the first page (a layout effect that has
    // already run by now), is still the opening: read from the store, not this render.
    if (!opening && !getState().openingPage) return setOpeningSaid('');
    if (!opening) return;
    if (openingSince === null || saidFor === openingSince) return;
    setSaidFor(openingSince);
    // Said in the language of the moment: a translation that lands later doesn't say it again.
    setOpeningSaid(openingName ? t('opening.named', { name: openingName }) : t('opening.unnamed'));
  }, [opening, openingName, openingSince, saidFor, t]);
  // Which screen shows, and why, for the app's trace (lib/trace.ts).
  useEffect(() => {
    if (booted)
      traceEditor(
        'screen',
        `${shown}${shown === 'opening' ? ` (editor code ${editor ? 'loaded' : editorFailed ? 'failed' : 'loading'}, themes ${packsReady ? 'ready' : 'waiting'})` : ''}`
      );
  }, [booted, shown, !!editor, packsReady, !!editorFailed]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    presented = shown;
    // A command held back while Welcome stood in for the editor is offered again now that the screen on show is the
    // store's: Welcome when the project closed before the editor could show (the editor asks for it itself).
    if (screen === shown && commandsHeld) {
      commandsHeld = false;
      api.menuReady();
    }
  }, [shown, screen]);

  // The window's title follows the page's (Electron carries it over), so a window opened again over an open project,
  // or a reloaded page, names it too.
  const title = useStore((s) => windowTitle(s.screen === 'editor' && s.snapshot ? projectDisplayName(s.snapshot.state) : null));
  useEffect(() => {
    document.title = title;
  }, [title]);

  // The project's imported fonts, loaded into the editor for its samples.
  useEffect(() => startEditorFonts(), []);

  useEffect(() => {
    // Both wait for the theme packs: when verifying them fails, the page shows why instead, and these go unanswered.
    void api.app.getSettings().then(
      (settings) => setState({ settings }),
      () => undefined
    );
    void api.ai.providers().then(
      (providers) => setState({ providers }),
      () => undefined
    );
    // A project opened or closed before the first snapshot arrives is newer than that snapshot.
    let superseded = false;
    let unmounted = false;
    const offs = [
      // Marked as received when its message arrives (lib/transport.ts), before the editor's copy is made from it.
      api.on('project:changed', (snap) => {
        superseded = true;
        const s = getState();
        // Another opening (of another project, or of this one again) loads its own state, drafts included. A project
        // that is closing names no opening, and is not one.
        if (s.screen !== 'editor' || (snap.workspaceKey && snap.workspaceKey !== s.snapshot?.workspaceKey)) openSnapshot(snap);
        // The page shown and the selection kept valid with it, and what an Undo of a deletion brought back selected.
        else setState(shownUpdate(snap, s));
      }),
      // A project opening, however it was asked for: its page as it last rendered is decoded meanwhile (#1766).
      api.on('projects:opening', (dir) => prefetchKeptPage(dir)),
      api.on('project:closed', () => {
        superseded = true;
        // A copy is made in the editor: none before its code has loaded.
        editorModule()?.forgetCopy();
        forgetComponentThumbs();
        opened++;
        projectClosed();
        // What it left in this renderer is given back once Welcome has stood a while (#1941).
        memoryRelease.owed();
        // Held edits and the last AI outcome belong to the project that closed.
        // Notices (an error stays until dismissed) belong to the project that closed.
        // A request still ending holds the app until it ends, but is filed in no thread of the project opened next.
        // An open from Welcome still on its way ends here too: its project closed before it could show.
        setState({
          toasts: [],
          screen: 'welcome',
          openingProject: null,
          openingSince: null,
          openingPage: false,
          frameReady: false,
          previewIssue: null,
          snapshot: null,
          viewAs: null,
          selection: null,
          pagePlaces: {},
          previewReturn: null,
          seoSubject: null,
          conversation: null,
          chatDrafts: {},
          chatDraftSettings: {},
          chatDraftScopes: {},
          chatImages: {},
          chatTextFiles: {},
          chatScreenshots: {},
          regionCapture: null,
          canvasRecording: null,
          commentPins: NO_COMMENT_PINS,
          commentMode: null,
          openPin: null,
          pinCrops: {},
          chatCopiedComponent: {},
          chatAnswer: { key: '', text: '' },
          chatAnswersAside: {},
          chatSiteGrants: {},
          chatSetAside: {},
          chatRequest: null,
          chatQueue: {},
          definitionMode: null,
          templateMode: null,
          heldEdits: [],
          aiOutcome: null,
          ...detachedRun(),
          inspectorFocus: null,
          styleCopy: null,
          renameOffer: null,
          detailDepartures: [],
          shareOpen: false,
          columnGridOpen: false,
          ...openingModalsClosed()
        });
      }),
      // Before the project is closed, switched or the app quits: save what is being typed, or ask the author.
      api.on('lifecycle:request', ({ requestId }) => {
        leaving.add(requestId);
        const answer = (a: 'leave' | 'stay') => leaving.delete(requestId) && api.leaveResult(requestId, a);
        void prepareToLeave(() => leaving.has(requestId) && api.leaveResult(requestId, 'asking')).then(
          (leave) => answer(leave ? 'leave' : 'stay'),
          // Something went wrong while saving: never treat that as permission to drop what was typed.
          (e: unknown) => {
            endEditingHold();
            toast(`Your changes could not be checked before leaving${e instanceof Error ? `: ${e.message}` : '.'} Try again.`, 'error');
            answer('stay');
          }
        );
      }),
      api.on('runtime:status', (runtime) => {
        setState({ runtime });
        // An open that failed once its project was attached closes it again, then says why here: Welcome, where the
        // author is back, has no preview to say it on.
        if (runtime.state === 'error' && getState().screen === 'welcome' && /^The project could not be opened/.test(runtime.message))
          toast(runtime.message, 'error');
      }),
      // Each assistant event timed with the render it sets off, while marks are on (scripts/perf: the chat scenario).
      api.on('ai:event', (e) => {
        // A sent comment pin's request (#4548) is heard whichever conversation shows: its turn's result included.
        pinRunEvent(e);
        if (perfOn) perfWork('chat.aiEvent', () => applyAiEvent(e), { kind: e.kind });
        else applyAiEvent(e);
      }),
      // History put another conversation's design on the site (#5397): main has that conversation open now, and so does
      // the chat.
      api.on('ai:followSite', followSite),
      // An AI request saved a component to the personal library (#1970): an Insert panel open now lists it.
      api.on('library:changed', () => setState({ libraryVersion: getState().libraryVersion + 1 })),
      // The assistant's set_preview (#1405), answered whatever happens: an editor whose code could not be loaded says so,
      // rather than leave the assistant waiting for an answer.
      api.on(
        'preview-control:request',
        (req) =>
          void loadEditor().then(
            (m) => m.runPreviewControl(req),
            () =>
              api.previewControlResult(req.requestId, {
                error: 'The editor could not be loaded, so the preview controls could not be changed.'
              })
          )
      ),
      api.on('menu:command', ({ cmd, id, dir }) => {
        // A screen that failed cannot act on it: it waits, unconfirmed, for the screen that comes back (RenderFailure).
        if (renderFailed()) return;
        // Nor can the outline that shows while a project opens: the screen that follows it, the editor or Welcome come
        // back, takes it up when it shows (its menuReady has the main process offer it again). A recent project's open
        // holds it from the click, before the outline has been drawn.
        if (getState().screen !== presented || getState().openingProject) {
          commandsHeld = true;
          return;
        }
        // Confirmed at once, so the main process stops offering it. It may have offered it twice (a screen said it was
        // ready again before this confirmation arrived): it is acted on once.
        api.menuReceived(id);
        if (id <= lastMenuCommand) return;
        lastMenuCommand = id;
        // A folder or file the system handed to the app (#4563) waits for the screen on show to be able to open it, as
        // one dropped on its window: past a dialog, a project on its way or one closing (lib/folder-handoff).
        if (cmd === 'open-path') {
          if (typeof dir === 'string')
            handOffPath(dir, (path) =>
              toast(`${path} wasn’t opened, because SiteOrigin Studio was busy. Drop it on the window to open it.`, 'info')
            );
          return;
        }
        // A dialog open over the screen takes no command (#4119): it is said, not dropped without a word.
        if (refusedUnderDialog()) return;
        // Open Recent carries the project it opens (#4146); one with none has nothing to open.
        if (cmd === 'open-recent' && typeof dir !== 'string') return;
        window.dispatchEvent(new CustomEvent('builder-command', { detail: cmd === 'open-recent' ? { cmd, dir } : cmd }));
      }),
      // A siteorigin:// link to ask about (#4578), held as a menu command is while the screen on show is not yet the
      // store's or a recent project is opening: the main process offers it again once the screen says it is ready.
      api.on('deep-link:request', (prompt) => {
        if (renderFailed()) return;
        if (getState().screen !== presented || getState().openingProject) {
          commandsHeld = true;
          return;
        }
        takeLinkPrompt(prompt);
      }),
      api.on('menu:paste-plain', () => pasteAndMatchStyle()),
      // Edit → Undo and Redo, and their keys when nothing on the page took them: a text field (a dialog's too,
      // so this runs before the editor's dialog guard) keeps its own history, the editor undoes the project.
      api.on('menu:history', ({ action, fromKey }) => {
        // While the project is being left, the editor takes no input (see lib/leave.ts); nor before it shows.
        if (getState().leaving || getState().screen !== presented) return;
        // The post's page in Live (#5505), in the writer's own frame: text being typed there keeps its own history, as
        // site copy typed on the canvas does; anywhere else on it, the writer's Undo and Redo run, as from its text.
        if (document.activeElement?.closest('.post-live-page')) {
          if (liveEditOpen()) void (action === 'redo' ? api.edit.redo() : api.edit.undo());
          else runWriterHistory(action);
          return;
        }
        const owner = menuHistoryOwner(historyContext(), fromKey);
        // The Posts writer's text is the project's: its Undo saves what was typed, then undoes the project.
        if (owner === 'text' && document.activeElement?.closest('.post-body') && runWriterHistory(action)) return;
        if (owner === 'text') void (action === 'redo' ? api.edit.redo() : api.edit.undo());
        // The writer's own step of what its text shows (an empty table, #6301) is newer than anything of the project's.
        else if (owner === 'project' && !(action === 'undo' && runWriterShownUndo())) projectHistory(action);
      }),
      // While the preview frame has focus, the editor's own keydown handler cannot see keys; the main
      // process forwards the real key presses instead. In Preview the page is the visitor's.
      // Escape let go of in a page on Design Variations steps out to its artboard (#5175). Not under an editor menu or
      // dialog, which keeps the keyboard.
      api.on('input:escape-up', () => {
        const c = historyContext();
        // Not a press whose going down an editor tooltip or a pointed-at preview took (below): that was all it did.
        const taken = escapeTaken;
        escapeTaken = false;
        if (!taken && c.editor && c.focus === 'variations' && !c.overlay) editorModule()?.stepOutOfArtboard();
      }),
      api.on('input:key', (k) => {
        // A tooltip showing over the editor takes Escape, as it does from the editor itself (components/Tooltip). Only
        // while the preview frame has focus: otherwise the editor sees this Escape too, and its tooltip takes it there.
        // A preview pointed at in a panel ends on it too, as it does from the editor (escapeOverEditor).
        if (k.key === 'Escape' && !k.meta && !k.ctrl && !k.alt && document.activeElement instanceof HTMLIFrameElement) {
          escapeTaken = escapeOverEditor(!!k.repeat);
          if (escapeTaken) return;
        }
        // The post's page in Live (#5505): Save from it saves the post, the text being typed there handed back first, as
        // from text typed on the canvas. Its other keys are the page's.
        if (document.activeElement?.closest('.post-live-page')) {
          if (hasCommandModifier(k, api.platform === 'darwin') && !k.shift && !k.alt && k.key.toLowerCase() === 's' && !getState().leaving)
            editorModule()?.handleShortcut(k.key, true, false, false, !!k.repeat);
          return;
        }
        // Back and Forward step through the visitor's journey, never the project's history.
        const dir = forwardedVisitorStep(historyContext(), k, api.platform === 'darwin');
        // Keys come from the preview frame, which only the editor shows: its code is loaded by then.
        const editor = editorModule();
        if (dir) {
          if (!getState().leaving) editor?.stepVisitor(dir);
          return;
        }
        // The canvas's zoom and the switch between Edit and Preview (#4198): from the page in either mode, never from
        // text being typed there.
        // Cursor chat's `/` (#4646), pressed on the page: half of what opens a remark, the page's word the other half.
        if (isCursorChatKey(k)) {
          editor?.slashOnPage('key', forwardedCursorChatRuns(historyContext()));
          return;
        }
        const canvasCommand = canvasCommandKey(k, api.platform === 'darwin');
        if (canvasCommand) {
          if (forwardedCanvasCommandRuns(historyContext())) editor?.runCanvasCommand(canvasCommand, !!k.repeat);
          return;
        }
        const askAi = isAskAiKey(k);
        const mod = hasCommandModifier(k, api.platform === 'darwin');
        // A chord that holds no command modifier (a Mac's Control) is the page's, never a bare key of the editor's.
        if (!mod && (k.meta || k.ctrl)) return;
        if (forwardedKeyRuns(historyContext(), k.key, mod, askAi)) editor?.handleShortcut(k.key, mod, k.shift, askAi, !!k.repeat);
      }),
      useStore.subscribe(persistChatState),
      useStore.subscribe(persistPlaces),
      useStore.subscribe(persistCommentPins),
      // An AI edit starting under a View as preview (#5206) gives the author their own editor back.
      useStore.subscribe(settleViewAs),
      // The palette the canvas previews, which the AI's layout checks (measured in the main process) show too (#4279).
      followPreviewScheme(),
      // The live session this opening hosts, and where the host is for guests following it (#764).
      ...followLive(),
      syncPresence(),
      // Another computer's live session this app is a guest in, and where it is for the others (#766).
      ...followRemote(),
      syncRemotePresence(),
      // What this editor selected, as its claim on editing it in either kind of session (#4647).
      ...syncElementLock(),
      // The shown project's pinned notes (#770).
      followNotes(),
      // The editor's steps in the app's trace (lib/trace.ts).
      followForTrace(),
      // Whether a dialog is open, for the menu, which offers no command the screen would drop meanwhile (#4119).
      followDialogsForMenu()
    ];
    // A project already open (the editor reloaded, or a window opened again over it) shows the editor at once, once
    // its code and the catalogue are here: Welcome never shows in between. The changes that follow are made against
    // the copy this reads.
    const opening = transport.current();
    void opening
      .then(async (snap) => {
        if (unmounted || superseded || !snap) return;
        const runtime = getState().runtime;
        // An editor whose code could not be loaded still opens the project: its screen says so, and offers to close it.
        await Promise.all([loadEditor(), whenThemesReady()]).catch(() => undefined);
        if (unmounted || superseded) return;
        // The preview's state may have moved on meanwhile: the latest word on it stays.
        const moved = getState().runtime !== runtime ? getState().runtime : null;
        openSnapshot(snap);
        if (moved) setState({ runtime: moved });
      })
      .catch(() => undefined)
      .finally(() => !unmounted && setBooted(true));
    return () => {
      unmounted = true;
      offs.forEach((o) => o());
    };
  }, []);

  return (
    <>
      {/* A screen that fails while rendering shows what happened instead of a blank window (#886). Only the screen goes:
          the listeners above stay, so the main process can still ask before leaving, and a closed project brings back
          a fresh Welcome. */}
      {booted && (
        // Welcome and the outline over it are one screen to the boundary, so the outline coming and going never mounts
        // Welcome afresh: what started an open is still there to take focus back.
        <RenderFailure
          key={shown === 'editor' ? 'editor' : 'welcome'}
          onCloseProject={shown === 'editor' ? () => void closeProject() : undefined}
        >
          {shown === 'welcome' && remotePreview ? (
            // Let into another computer's live session with none of its project in the editor: as a viewer, which is
            // never sent it (#4324), or while it is on its way. The host's preview shows in Welcome's place.
            <RemoteViewer />
          ) : shown !== 'editor' ? (
            <>
              <Welcome covered={shown === 'opening'} />
              {shown === 'opening' && <EditorSkeleton name={openingName} />}
              {shown === 'welcome' && <WelcomeStands />}
            </>
          ) : editor ? (
            <editor.Editor />
          ) : (
            <Failed error={editorFailed!} />
          )}
        </RenderFailure>
      )}
      {/* Mounted from the start, outside the screens, so the opening is announced once, whichever screen ends it. */}
      <p className="sr-only" role="status">
        {openingSaid}
      </p>
      {booted && <JoinLiveDialog />}
      {/* The Themes view (#5145) over an open project, outside the screens: a project made from it, or a switch under it,
          leaves it standing until it closes itself. On Welcome it is one of Welcome's places, drawn in its pane. */}
      {booted && <ThemesHost onWelcome={shown !== 'editor' && !(shown === 'welcome' && remotePreview)} />}
      {booted && <DeepLinkDialog />}
      <UnpackingModal />
      <DownloadingModal />
      <DamagedProjectModal />
      <Toasts>
        {editor && (
          <>
            <editor.RenameOffer />
            <editor.DetailOffers />
          </>
        )}
      </Toasts>
      <ConfirmHost />
      {/* The app's question before an AI change to where a form sends, in its own dialog wherever the chat is (#1130). */}
      <FormRoutingHost />
      {perfOn && <PerfProbe screen={shown} />}
    </>
  );
}

/**
 * Welcome on show, uncovered and drawn: while it stands, the memory a closed project left in this renderer is counted
 * down to being given back (lib/release-memory.ts). The outline covering it, the editor or a failure drawn in its place
 * ends its standing. Each time it comes, the theme catalogue is checked if it is due (#5138).
 */
function WelcomeStands() {
  useEffect(() => memoryRelease.stands(), []);
  useEffect(() => {
    void Promise.resolve()
      .then(() => api.app.welcomeShown())
      .catch(() => undefined);
  }, []);
  return null;
}

/**
 * Marks the commit that first shows each revision, screen and opening (src/shared/perf.ts), and each selection: its
 * layout effect runs in the same commit as everything else the snapshot or selection changed. Rendered only while
 * timing marks are on.
 */
function PerfProbe({ screen }: { screen: Presented }) {
  const revision = useStore((s) => s.snapshot?.revision ?? null);
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const selection = useStore((s) => s.selection);
  useLayoutEffect(() => perfMarkAtCommit('renderer.commit', { revision, screen, opening: opening !== null }), [revision, opening, screen]);
  useLayoutEffect(() => perfMarkAtCommit('renderer.selectionCommit', { selected: selection !== null }), [selection]);
  return null;
}

/** The editor's code could not be loaded: the screen's failure, with its way back (RenderFailure). */
function Failed({ error }: { error: Error }): never {
  throw error;
}

export function openSnapshot(snap: NonNullable<ReturnType<typeof getState>['snapshot']>) {
  // Welcome shown again after this project reads its list afresh.
  takeEarlyRecents();
  const local = snap.localState ?? {};
  forgetKeptDrafts();
  // A saved page that is not a page's ID (a hand-edited file) opens the home page.
  const pageId =
    typeof local.pageId === 'string' && Object.hasOwn(snap.state.pages, local.pageId) ? local.pageId : snap.state.site.homePageId;
  // Each page's place is this opening's own; the page opens where the author left it, brought into view (see Canvas).
  const pagePlaces = readPlaces(snap.state, local.pagePlaces);
  const altReviews = readAltReviews(snap, local.altReviews);
  // Another opening's request (still ending) is in none of this one's threads. A status that arrived while this window
  // was starting is this opening's, and is kept.
  const was = getState().snapshot?.workspaceKey;
  // An opening from a recent project's card began at the click; any other, now.
  const since = getState().openingProject ? (getState().openingSince ?? performance.now()) : performance.now();
  const layout = restoreLayout(local);
  // The host's project in a live session opens without the AI column: its AI is the host's (#766). So does any, with AI
  // features off (#3385).
  const aiOpen = !isRemoteOpening(snap.workspaceKey) && layout.aiOpen && aiFeaturesOn(getState());
  // In a narrow window the page gets the right panel's room until an element is picked (#3765). A guest's opening keeps
  // the host's Inspector beside it.
  const dockWaits = !aiOpen && !isRemoteOpening(snap.workspaceKey) && dockWaitsAtOpening(window.innerWidth, layout);
  setState({
    ...(was && was !== snap.workspaceKey ? detachedRun() : {}),
    // A notice from the project that was open (or from the welcome screen) is not this project's.
    toasts: [],
    screen: 'editor',
    // The project has arrived: the outline from a click on its card is the editor's now (App).
    openingProject: null,
    // Why an earlier one was not opened is not said over it.
    damagedProject: null,
    openingSince: since,
    // Its frame has shown nothing yet, and nothing has gone wrong on it: the last opening's page is not this one's.
    frameReady: false,
    previewIssue: null,
    snapshot: snap,
    // Each opening starts in the author's own editor (#5206): a preview of another role is never carried over.
    viewAs: null,
    runtime: snap.runtime,
    // A follow-up queued in the project that was open is never sent into this one (#1998).
    chatQueue: {},
    pageId,
    // Its sidebar, panel widths and page, as the outline from a click on its card already drew them (Welcome).
    ...layout,
    previewScheme: 'system',
    previewReducedMotion: false,
    columnGridShown: false,
    compareSizes: false,
    canvasAt: null,
    columnGridOpen: false,
    // No saved view, or one this version does not have (a newer one's, a hand-edited file), opens the Inspector. The
    // host's project in a live session opens on the Inspector, without the AI column: its AI is the host's (#766).
    rightTab: isRemoteOpening(snap.workspaceKey) ? 'inspect' : restoreRightTab(local.rightTab),
    aiOpen,
    // The right panel shows, as the last project's choice is not this one's, unless this project was left with the AI
    // column showing: the right side holds one of them (#3008), and a workspace it opens into owes no panel that never
    // showed. In a narrow window it waits for the first pick on the canvas (#3765). The outline from the project's card
    // draws it so (EditorSkeleton).
    dockOpen: !aiOpen && !dockWaits,
    dockAwaitsPick: dockWaits,
    // Drafts and the open conversation are this project's own; the conversation follows once it is loaded.
    chatDrafts: cleanDrafts(local.chatDrafts),
    chatDraftSettings: cleanDraftSettings(local.chatDraftSettings),
    chatDraftScopes: {},
    chatImages: cleanImages(local.chatImages),
    chatTextFiles: cleanTextFiles(local.chatTextFiles),
    chatScreenshots: cleanScreenshots(local.chatScreenshots),
    regionCapture: null,
    canvasRecording: null,
    // The comment pins not yet sent are this project's own too (#4547); the mode starts off.
    commentPins: cleanCommentPins(local.commentPins),
    commentMode: null,
    openPin: null,
    pinCrops: {},
    // A copied component attached to a draft (#3476) belongs to the project it was attached in, and is never kept.
    chatCopiedComponent: {},
    chatAnswer: { key: '', text: '' },
    chatAnswersAside: {},
    chatMode: local.chatMode === 'ask' ? 'ask' : 'edit',
    // A choice to change the whole site was made for the last project, never for this one.
    chatContextEnabled: { page: true, scope: 'selection' },
    // The conversations that allowed the whole site are this project's own too (#1412).
    chatSiteGrants: cleanGrants(local.chatSiteGrants),
    // What a Yes set aside was selected in the last opening (#2787).
    chatSetAside: {},
    keptSamples: Array.isArray(local.keptSamples) ? local.keptSamples.filter((v): v is string => typeof v === 'string') : [],
    keptPublicUrl:
      typeof local.keptPublicUrl?.url === 'string' && typeof local.keptPublicUrl.live === 'string' ? local.keptPublicUrl : null,
    keptSampleContent: Array.isArray(local.keptSampleContent)
      ? local.keptSampleContent.filter((v): v is string => typeof v === 'string')
      : [],
    // Alt text checks left unfinished when the project closed are offered again (#1864).
    altReviews,
    // So are the Inspector's checks of a description kept from the picture it replaced (#6482).
    carriedAlts: readCarriedAlts(snap.state, local.carriedAlts),
    // An Undo belongs to the project its keep was made in.
    sampleKeep: null,
    sampleReview: null,
    healthResume: null,
    responsiveCheck: null,
    firstSteps: readFirstSteps(local.firstSteps),
    personalize: readPersonalizeRecord(local.personalize),
    personalizeAsked: null,
    conversation: null,
    pagePlaces,
    selection: placeOn(snap.state, pagePlaces, pageId),
    previewReturn: null,
    // The Share popover belongs to the opening it was opened in.
    shareOpen: false,
    mode: 'edit',
    // The Posts workspace opens on its list: a post or collection of the last project is never this one's.
    post: null,
    contentCollection: null,
    contentIndex: false,
    contentAdding: 0,
    postView: 'write',
    postPreviewAt: null,
    sitePreviewAt: null,
    postReveal: null,
    postOpening: null,
    contentReturn: null,
    contentRequest: null,
    toolRequest: null,
    insertAim: null,
    // A new entry begun in the last project is never this one's.
    newEntry: null,
    entryListShown: null,
    entryTableShown: null,
    contentScope: null,
    contentPicked: null,
    // The SEO view opens with no document chosen: a page or post of the last opening is never this one's.
    seoSubject: null,
    definitionMode: null,
    templateMode: null,
    variantStyle: null,
    variantStyleLeft: null,
    heldEdits: [],
    aiOutcome: null,
    inspectorFocus: null,
    styleCopy: null,
    renameOffer: null,
    detailDepartures: [],
    ...openingModalsClosed()
  });
  // Checks let go as the project opened stay let go, whatever later brings back what ended them.
  if (
    Array.isArray(local.altReviews) &&
    local.altReviews.length !== altReviews.length &&
    !snap.readOnly &&
    !isRemoteOpening(snap.workspaceKey)
  )
    saveLocal({ altReviews: altReviews.map(savedAltReview) });
  // The host's AI conversations are its own: a guest has none to restore (#766).
  if (isRemoteOpening(snap.workspaceKey)) opened++;
  else void restoreConversation(++opened, local.chatConversation);
}

/**
 * Paste style reviews what was copied in one opening, onto it, a removal review the placements of one opening, a
 * record import a file read for one opening, Import (#3695) reads into one opening, and so does its choice of a
 * network's site (#3710): another opening never shows any of them, nor keeps what they hold. Nor History, whose
 * changes, versions and typed name are one opening's (#4217).
 */
function openingModalsClosed(): { modal?: null } {
  const kind = getState().modal?.kind;
  // So is the handover card: another opening's, not yet shown, still greets its owner when that project opens again.
  return kind === 'paste-style' ||
    kind === 'removal-review' ||
    kind === 'record-import' ||
    kind === 'import' ||
    kind === 'import-site' ||
    kind === 'handover' ||
    kind === 'history' ||
    // Delete pages, whose pages were chosen in one opening (#4654), and Delete page, whose page was (#6940): another
    // opening can hold a page of the same ID, a copy's.
    kind === 'delete-pages' ||
    kind === 'delete-page' ||
    // Make draft, asked about a page of one opening (#6500).
    kind === 'draft-page' ||
    // Write suggested alt text, whose run is one opening's and ends with it (#4266).
    kind === 'alt-run' ||
    // Contributor links, whose links and requests are one opening's (#4344), and the Review Inbox (#4345).
    kind === 'contributors' ||
    kind === 'review' ||
    // Studio Help (#5809), so a project that arrives while it is read shows with nothing over it.
    kind === 'help' ||
    // Client review, whose rounds and capture are one opening's (#5931).
    kind === 'client-review'
    ? { modal: null }
    : {};
}

/** The main process's requests to leave the project that this page has not answered yet. */
const leaving = new Set<string>();

/**
 * The whole page failed while rendering (#886): its questions, and the listeners that answer the main process, are gone.
 * A leave still being decided is answered Stay, so closing the window or quitting is not left waiting on a question no
 * one can see; asked again, the main process finds no one answering and offers to leave anyway.
 */
export function abandonLeaves() {
  for (const requestId of leaving) api.leaveResult(requestId, 'stay');
  leaving.clear();
}

/** What the window shows: Welcome, the editor, or the editor's outline while a project opens. */
type Presented = 'welcome' | 'opening' | 'editor';
/** The screen on show, which follows the store's once the editor's code and the catalogue are here (App). */
let presented: Presented = 'welcome';
/** Whether a menu command was left unconfirmed while the screen on show was not yet the store's. */
let commandsHeld = false;

/** Counts project openings and closings, so a reply that arrives after the project changed is ignored. */
let opened = 0;

/** The last File menu command this page acted on: the main process numbers them in the order they were chosen. */
let lastMenuCommand = 0;

/** Show the conversation that was open when the project was last used, with its unsent draft. */
async function restoreConversation(seq: number, remembered: string | undefined) {
  // A move between conversations made while this reads (Answer in chat, for a request in another thread) is newer.
  const latest = claimNavigation();
  const current = () => seq === opened && latest();
  try {
    const { active, list, picked } = await api.ai.conversations();
    if (!current()) return;
    // Threads whose request ended while they were not on screen, kept by main across a reload of this window (#5169):
    // the one shown next is read as it shows.
    noteUnread(list);
    const saved = list.map((c) => c.id);
    // One main has open since it was asked for (a window reloaded, or History putting its design on the site, #5397)
    // is the one to show: opening another saved one here would put that one's design on the site.
    const planned = restorePlan(
      remembered,
      active.id,
      saved,
      getState().chatDrafts,
      getState().chatImages,
      getState().chatTextFiles,
      getState().chatScreenshots
    );
    const plan = planned.kind === 'open' && !picked ? ({ kind: 'active' } as const) : planned;
    // Never move a loose draft into a named conversation, even one with no messages yet.
    const needsFresh = plan.kind === 'fresh' && (active.messages.length > 0 || !!active.named);
    let conversation = active;
    if (!current()) return;
    // It takes the site as it is (#5170): the design the project was left with is the one it was last open with.
    if (plan.kind === 'open') {
      const { checkout, ...opened } = await api.ai.openConversation(plan.id, { adopt: true }).catch(() => active);
      conversation = opened;
      // The site held exactly another conversation's design, so this one's was put there: said, as any open says it.
      const key = getState().snapshot?.workspaceKey;
      if (checkout && key && current()) designNotice(checkout, opened.id, key);
    }
    // A new conversation left with a draft was never saved: a new one takes its place, and its draft. A request running
    // in the active one (a window reloaded mid-request) goes on in its own thread, answered and stopped from there
    // (#1125). One that cannot be started (the history is being cleared) leaves the active thread shown, and the draft
    // stays with the unsent conversations, to be picked up later.
    else if (needsFresh) conversation = await api.ai.newConversation().catch(() => active);
    if (!current()) return;
    const id = conversation.id;
    const kept = needsFresh && conversation === active;
    const moved = () => (plan.kind === 'fresh' && !kept ? carryChatDraft(plan.from, id) : {});
    const opening = getState().snapshot?.workspaceKey;
    // Shown as main has it by its ID, with the request running in it: a window reloaded mid-run has missed both.
    if (opening) await showConversation(conversation, opening, current, moved);
    else setState({ conversation, ...moved() });
  } catch {
    // The project closed while its conversations were loading: nothing to show. If they could not be read, a new
    // conversation still lets the panel work.
    if (!current()) return;
    const fresh = await api.ai.newConversation().catch(() => null);
    if (!fresh || !current()) return;
    setState({ conversation: fresh });
    // Still the one to restore next time, once the conversations can be read again.
    if (remembered) saveLocal({ chatConversation: remembered });
  }
}
