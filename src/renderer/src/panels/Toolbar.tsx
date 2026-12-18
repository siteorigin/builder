import './Toolbar.css';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Columns3,
  Component,
  Copy,
  Eye,
  FileCode2,
  FileDown,
  FilePlus,
  FileText,
  FolderOpen,
  FolderSearch,
  History,
  Handshake,
  House,
  Keyboard,
  LayoutGrid,
  LayoutTemplate,
  Library,
  LoaderCircle,
  LogOut,
  Monitor,
  Moon,
  MousePointer2,
  Newspaper,
  Pencil,
  Plus,
  Radio,
  Redo2,
  Scan,
  SearchCheck,
  Settings,
  Settings2,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Sun,
  SunMoon,
  Tablet,
  Undo2
} from 'lucide-react';
import { showWelcomeNote } from '../components/HandoverCard';
import { handoverNote, handoverPublication } from '@shared/handover-note';
import { commentModeOn, pagePins, toggleCommentMode } from '../lib/comment-pins';
import { hasDarkPalette } from '@shared/color-scheme';
import { CANVAS_SHORTCUTS, shortcutHint, type CanvasCommand } from '@shared/shortcuts';
import {
  VIEWPORT_PRESETS,
  VIEWPORT_PRESET_NAMES,
  neighbourPreset,
  presetForWidth,
  scopeForWidth,
  type ViewportPreset
} from '@shared/styles';
import { isContainerScope } from '@shared/types';
import { projectDisplayName } from '@shared/project-name';
import {
  api,
  editRunStatus,
  KEYBOARD_SHORTCUTS,
  openRunThread,
  previewSize,
  projectHistory,
  setState,
  setViewport,
  setZoom,
  siteHeldHere,
  toast,
  useStore
} from '../store';
import { Segmented, TOOLBAR_MOVED, useMenu, sendCommand, useWindowWidth, type MenuItem } from '../components/ui';
import { recentMenuEntries, type RecentChoice } from '@shared/recent-places';
import { AppMark } from '../components/AppMark';
import { CommentSparkle } from '../components/CommentSparkle';
import { WideMonitor } from '../components/WideMonitor';
import { dismissTooltip, Tooltip } from '../components/Tooltip';
import { useRoutingReviewShown, useRoutingReviewSubject } from '../components/FormRoutingHost';
import { openAddPage, selectPage, setMode } from '../lib/actions';
import { runCanvasCommand, toggleSizeCompare } from '../lib/canvas-commands';
import { designVariationsShown } from '../lib/design-variations';
import { sizeCompareAllowed } from '../lib/size-compare';
import { pageMenuItems } from '../lib/page-switch';
import { collectionPageMenuItems, collectionPages, indexRowId } from '../lib/collection-pages';
import { contentLanguage, pageContentLanguage, type ContentLanguage } from '../lib/content-language';
import { directedText } from '../lib/i18n';
import { ltrPath } from '../lib/ltr-path';
import { collectionLanguage } from '@shared/languages';
import { selectCollectionPage } from './collection-preview';
import { templateOwner } from '@shared/template-view';
import { pageAddress, previewPlace } from '../lib/preview-place';
import { ownerLabel } from '@shared/model';
import { toolbarAnnouncement, useTransitionAnnouncement, type SaveStatus } from '../lib/announce';
import {
  VIEWPORT_LIMITS,
  ZOOM_LEVELS,
  steppedZoom,
  toolbarTier,
  TOOLBAR_DETAIL_ROOM,
  TOOLBAR_GRID_ROOM,
  TOOLBAR_NOTES_LABEL_MIN,
  TOOLBAR_NOTES_LABEL_ROOM,
  TOOLBAR_PUBLISH_STATE_ROOM,
  TOOLBAR_SHARE_LABEL_ROOM
} from '../lib/layout';
import { componentPreviewShown } from '../lib/component-open';
import { useToolbarChrome } from '../lib/window-chrome';
import { closeProject, goToRefused } from '../lib/leave';
import { runPhase, saveFailureNotice, settledState } from '../lib/savestate';
import { listedCollection, postShown } from '../lib/posts';
import { runWriterHistory, watchWriterShownStep, writerHasTyping, writerShownStep } from '../lib/post-draft';
import { hasDraft, PAGE_ADD_DRAFT } from '../lib/pending';
import { historyKeyRepeat } from '../lib/history';
import { entryNoun, isArticleCollection } from '@shared/content';
import { activeWorkspace, closeTarget } from '../lib/workspace';
import { pageCanvasCovered } from '../lib/asset-view';
import { shortcutLabel } from '../lib/shortcut-keys';
import { ShareControl } from './SharePopover';
import { ColumnGridPopover } from './ColumnGridPopover';
import { NotesControl } from './NotesPopover';
import { RemoteSessionControl } from './RemoteSession';
import { shownDockView } from '../lib/right-rail';
import { confirmLeaveLive, guestCommand, isRemoteShell, viewRole } from '../lib/remote-session';
import { backToAuthor, setViewAs, viewAsRole, viewAsUnavailable } from '../lib/view-as';
import { authorSnapshot } from '../lib/view-as-snapshot';
import { VIEW_AS_LABELS, type ViewAsRole } from '@shared/view-as';
import { ViewAsStatus } from './ViewAs';
import { aiFeaturesOn } from '../lib/ai-features';
import { canSetContentMode, contentMode } from '../lib/content-mode';
import { canRenameProject } from '../lib/project-name';
import { openProjectSettings } from '../lib/site-settings';
import { shownLive } from '../lib/live-host';
import { PublishControls } from './PublishChanges';
import { ProjectName } from './ProjectName';
import { useVersionReminder } from '../lib/use-version-reminder';

/** Each preview width preset's glyph: Wide desktop is Desktop's monitor made wider (#4730). */
const PRESET_GLYPHS: Record<ViewportPreset, ReactNode> = {
  wide: <WideMonitor />,
  desktop: <Monitor />,
  tablet: <Tablet />,
  phone: <Smartphone />
};

/**
 * Where a keyboard user on a toolbar control that went away lands: the Page menu, else the Project menu while it shows
 * (a narrow window lets the project's name go), else the App menu.
 */
function crumbTarget(bar: HTMLElement | null): HTMLElement | null {
  const shown = (el: HTMLElement | null | undefined) => (el && el.getClientRects().length > 0 ? el : null);
  return (
    shown(bar?.querySelector<HTMLElement>('button.toolbar-page')) ??
    shown(bar?.querySelector<HTMLElement>('button.toolbar-project')) ??
    bar?.querySelector<HTMLElement>('.toolbar-mark') ??
    null
  );
}

/**
 * A keyboard user on a crumb the layout has stopped drawing (the Project menu in a narrow column) lands on one that is:
 * still on it, or already dropped to the page by the browser, `was` being where focus last was in the toolbar.
 */
function leaveHiddenCrumb(bar: HTMLElement | null, was: HTMLElement | null) {
  if (!bar) return;
  const at = document.activeElement;
  const hidden = (el: Element | null): el is HTMLElement =>
    el instanceof HTMLElement && bar.contains(el) && el.getClientRects().length === 0;
  if (hidden(at) || (hidden(was) && (!at || at === document.body))) crumbTarget(bar)?.focus();
}

/** How many recent projects the App menu offers (#4146): File → Open Recent lists them all. */
const APP_MENU_RECENTS = 5;

export function Toolbar() {
  const snap = useStore((s) => s.snapshot);
  const siteHeld = useStore(siteHeldHere);
  // The form-routing review open over the editor (#1322): the waiting state stays, but says where the answer goes.
  const reviewing = useRoutingReviewShown();
  const reviewSubject = useRoutingReviewSubject();
  // Another computer's project, as a guest in its live session (#766): its host alone exports, shares and versions it.
  const remoteShell = useStore(isRemoteShell);
  // A guest's role, or a copy editor's while the author views the editor as one (#5206): what the bar offers follows it.
  const role = useStore(viewRole);
  const viewing = useStore(viewAsRole);
  const viewAsHeld = useStore(viewAsUnavailable);
  const pageId = useStore((s) => s.pageId);
  const viewport = useStore((s) => s.viewport);
  const variations = useStore(designVariationsShown);
  const zoom = useStore((s) => s.zoom);
  // Component Studio's board on screen (a theme component shown over it unmounts it): it zooms its own frames.
  const boardOpen = useStore((s) => !!s.definitionMode?.studio?.board && !componentPreviewShown(s));
  // The scale Fit to window draws the page at (it depends on the canvas's width), which Zoom names.
  const fitScale = useStore((s) => s.fitScale);
  const previewScheme = useStore((s) => s.previewScheme);
  const reducedMotion = useStore((s) => s.previewReducedMotion);
  // The column grid over the page (#4514): Edit's alone, so its toggle beside Zoom is pressed only there.
  const gridShown = useStore((s) => s.columnGridShown);
  // Its settings popover (#4895), which hangs from the toggle, or from Zoom while the bar has no room for the toggle.
  const gridSettingsOpen = useStore((s) => s.columnGridOpen);
  // Compare sizes (#5380), and whether it can show over what the canvas shows now.
  const compareSizes = useStore((s) => s.compareSizes);
  const compareAllowed = useStore(sizeCompareAllowed);
  const mode = useStore((s) => s.mode);
  // Comment pin mode (#4547), and the pins of the page shown.
  const pinsOn = useStore(commentModeOn);
  const pinCount = useStore((s) => pagePins(s.commentPins, s.pageId).length);
  // Where the Inspector's Style changes go: a preview size that is also the one size styled says so (#4139).
  const styleScope = useStore((s) => s.styleScope);
  // Site styles change every screen size, whichever one is previewed (#5909): while their panel shows, nothing here
  // says changes go to one size.
  const stylesOpen = useStore((s) => shownDockView(s) === 'styles');
  // The Posts workspace in front: the toolbar names the post (or where its preview's visitor went), not the page under
  // the writer (#578). The SEO view names itself (#700). While either covers the canvas, the canvas's own controls
  // (width, preview colors, zoom and the Mode switch) leave the toolbar, and come back with the canvas (#2887).
  const workspace = useStore(activeWorkspace);
  const seo = workspace === 'seo';
  // Site settings (#2894) names itself the same way.
  const siteSetting = workspace === 'site';
  const ownName = seo || siteSetting;
  // Assets widened over the canvas puts it out of sight the same way (#5228): its controls would change a page no one sees.
  const covered = useStore(pageCanvasCovered);
  // The grid's settings go with the canvas's other controls when it is covered, and don't come back with it.
  useEffect(() => {
    if (covered && gridSettingsOpen) setState({ columnGridOpen: false });
  }, [covered, gridSettingsOpen]);
  const post = useStore((s) => s.post);
  // Escape leaves Content for the page from its lists, with no entry open or on its way (#5233), as it leaves the SEO
  // view and Site settings.
  const contentEscapes = useStore((s) => s.workspace === 'posts' && !s.post && !s.postOpening) && workspace === 'write';
  // Where Escape goes, said as it is done (Editor's key handler, closeWorkspace): the SEO view steps from a document to
  // its overview first; it and Site settings then go back to where they were opened from, as their Close says.
  const seoDocOpen = useStore((s) => !!s.seoSubject);
  const escapeTo = seo
    ? seoDocOpen
      ? 'the overview'
      : closeTarget('seo')
    : siteSetting
      ? closeTarget('site')
      : contentEscapes
        ? 'the page'
        : null;
  const listed = useStore((s) => s.contentCollection);
  const contentIndex = useStore((s) => s.contentIndex);
  const postPreviewAt = useStore((s) => s.postPreviewAt);
  // Previewing the site, a place a visitor's link went to with no page of its own (a collection's index, #3102).
  const sitePreviewAt = useStore(pageAddress);
  const pending = useStore((s) => s.pendingSave);
  const drafting = useStore((s) => s.drafting > 0);
  // Read each time the drafts change (the counts above): whether the writer's text has typing not saved yet.
  const writerTyped = useStore((s) => s.drafting) > 0 && writerHasTyping();
  // What the writer's text shows and its post does not keep (an empty table), which its Undo and Redo take first (#6301).
  const writerShown = useSyncExternalStore(watchWriterShownStep, writerShownStep, writerShownStep);
  // The only draft is a titled Add page form, which clicking away keeps open rather than creates (PagesPanel): the
  // status says so instead of promising that clicking away saves it.
  const pageAddPending = useStore((s) => s.drafting) === 1 && hasDraft(PAGE_ADD_DRAFT);
  const refused = useStore((s) => s.refusedDrafts > 0);
  const refusedNote = useStore((s) => s.refusedNote);
  // Text a field's check refused and keeps (#4098): nothing saves it but correcting it, and the status leads to it.
  const checkRefusal = useStore((s) => s.checkRefusal);
  const checkRefusalShown = useStore((s) => s.checkRefusalShown);
  // The save state is about the author's work and the AI's changes; a read-only question has none.
  const runStatus = useStore(editRunStatus);
  const definitionMode = useStore((s) => s.definitionMode);
  const templateMode = useStore((s) => s.templateMode);
  const hasConflict = useStore((s) => (s.snapshot?.conflicts.length ?? 0) > 0);
  // A save that failed, until one succeeds again (or, when it did not finish, until the project is reopened).
  const saveFailure = useStore((s) => s.snapshot?.saveFailure ?? null);
  // The website has changes its last export from this computer left out (#2137): Saved is not published.
  const unexported = useStore((s) => !!s.snapshot?.unexported);
  // Whether the live site is up to date (#2649), once something was published to a bound target: the Publish dot
  // follows it, and the last export while nothing was.
  const publish = useStore((s) => s.snapshot?.publishStatus ?? null);
  const unpublished = publish?.publishedAt ? publish.state === 'changes' : unexported;
  const unpublishedNote = publish?.publishedAt ? 'Website changes not published yet' : 'Website changes not exported yet';
  // An edit made while the AI worked: being applied (after stopping the AI), or waiting for the author.
  const handoff = useStore((s) => s.heldEdits.some((h) => h.phase === 'applying'));
  const stoppingForEdit = useStore((s) => s.heldEdits.some((h) => h.phase === 'applying' && !!h.stopping));
  // AI features turned off mid-request (#3385): its changes are undone with no AI panel to open.
  const aiOn = useStore(aiFeaturesOn);
  const held = useStore((s) => s.heldEdits.some((h) => h.phase !== 'applying'));
  const menu = useMenu();
  const appRows = useRef<MenuItem[]>([]);
  const appMenuRows = useRef<MenuItem[]>([]);
  // The recent projects the App menu offers (#4146), read again each time it opens, so Pin, Remove and renames show.
  const [recentChoices, setRecentChoices] = useState<RecentChoice[]>([]);
  // Counts readings, so an older reply never takes the place of a newer one.
  const recentReads = useRef(0);
  const projectRows = useRef<MenuItem[]>([]);
  const pageRows = useRef<MenuItem[]>([]);
  const moreRows = useRef<MenuItem[]>([]);
  const zoomRows = useRef<MenuItem[]>([]);
  const schemeRows = useRef<MenuItem[]>([]);
  // Screen readers hear settled changes only. When the AI finishes they hear how it really ended, and what
  // became of an edit held meanwhile.
  const settled: SaveStatus = settledState({
    failed: !!saveFailure,
    conflict: hasConflict,
    runStatus,
    stopping: stoppingForEdit,
    handoff,
    held,
    drafting,
    pending: pending > 0
  });
  // A save in flight when the AI finishes is a step on the way, not where it came from: what settles
  // after it is announced from the state before it, so the AI's real outcome is not lost.
  const beforeBusy = useRef<SaveStatus>(settled);
  // Which AI request ended last: one that ended before it began working moves no save state, but still ended.
  const endedRun = useStore((s) => s.aiOutcome?.runId ?? '');
  const announce = useTransitionAnnouncement(`${settled}\n${endedRun}`, (prevKey, nextKey) => {
    const [prev, prevRun] = prevKey.split('\n') as [SaveStatus, string];
    const [next, nextRun] = nextKey.split('\n') as [SaveStatus, string];
    const r = toolbarAnnouncement(prev, next, beforeBusy.current, !!nextRun && nextRun !== prevRun, useStore.getState().aiOutcome);
    beforeBusy.current = r.before;
    return r.say;
  });
  // The width field keeps a draft while typing, so intermediate values like "3" on the way to "390" are allowed.
  const [widthDraft, setWidthDraft] = useState(String(viewport));
  useEffect(() => setWidthDraft(String(viewport)), [viewport]);
  // An invalid entry explained after Enter is not explained again when the field is left; any edit resets it.
  const reported = useRef<string | null>(null);
  // How many times Enter has been refused in a row, so the message is announced again on each try.
  const [widthError, setWidthError] = useState(0);
  // Once the writer or the SEO view covers the canvas, a width typed but not applied is let go with the field.
  useEffect(() => {
    if (!covered) return;
    reported.current = null;
    setWidthError(0);
    setWidthDraft(String(useStore.getState().viewport));
  }, [covered]);
  const isMac = api.platform === 'darwin';
  // In a narrow window Share's word goes first, then the glyph of the mode not chosen (the words, and the chosen
  // one's glyph, stay: which mode the canvas is in comes first), then Preview colors moves into Zoom's menu, and narrower still (the editor
  // zoomed in) the controls wrap onto rows under the names (Toolbar.css), so the page switcher, the preview controls,
  // Undo, Redo and Publish (or, for a guest, Leave session) always fit. A live session's wider controls step down
  // sooner (#1342). Any session at all counts, starting and ending too, so the toolbar keeps one tier through a session
  // rather than changing as its pill does.
  const hosting = useStore((s) => shownLive(s).phase !== 'idle');
  // The window's own chrome (the traffic lights, or the menu button and caption buttons) takes its room first (#1355).
  const windowWidth = useWindowWidth();
  const chrome = useToolbarChrome();
  const session = remoteShell ? 'guest' : hosting ? 'hosting' : 'local';
  const tier = toolbarTier(windowWidth, chrome, session);
  const roomForState = toolbarTier(windowWidth - TOOLBAR_PUBLISH_STATE_ROOM[session], chrome, session) === 'full';
  // An idle Share says its word only where the project and page names are already whole beside it.
  const roomForShare = toolbarTier(windowWidth - TOOLBAR_SHARE_LABEL_ROOM[session], chrome, session) === 'full';
  // Notes & tasks' count and the Edit and Preview glyphs, only where the names are whole beside them (#2890).
  const roomForDetail = toolbarTier(windowWidth - TOOLBAR_DETAIL_ROOM[session], chrome, session) === 'full';
  // Notes says its word from a 1280px window, and in a session where it has the room (#6809); narrower, it is its glyph.
  const roomForNotes =
    session === 'local'
      ? windowWidth >= TOOLBAR_NOTES_LABEL_MIN
      : toolbarTier(windowWidth - TOOLBAR_NOTES_LABEL_ROOM[session], chrome, session) === 'full';
  // The column grid's toggle takes its room only once the full toolbar's names are whole beside it (TOOLBAR_GRID_ROOM);
  // narrower, the grid is Zoom's menu row alone, and Zoom's trigger (or More) notes it as it notes reduced motion.
  const gridButton = toolbarTier(windowWidth - TOOLBAR_GRID_ROOM[session], chrome, session) === 'full';
  // The overflow tier puts Preview colors into Zoom's menu (More), on a site with a dark palette; the trigger still says
  // the scale.
  const moreMenu = tier === 'overflow' && hasDarkPalette(snap?.state.tokens);
  // A tier change swaps Zoom and Preview colors for More (or back), the column grid's toggle comes and goes at its own
  // width, and the canvas covered takes its controls away. A menu open from one of them closes, and a keyboard user on
  // the control that left (or in its menu) lands on the one that took its place: at once, or as soon as that menu has
  // closed, before the menu's own focus return looks for somewhere to go.
  const header = useRef<HTMLElement>(null);
  const focused = useRef<HTMLElement | null>(null);
  const focusAfterMenu = useRef(false);
  // Developer mode, outside a live session: the command menu's own condition for the code workspace.
  const codeTools = useStore((s) => !!s.settings?.developerMode && s.remote.phase === 'idle');
  // Whether the Project menu is drawn: a narrow column lets it go (Toolbar.css), and the App menu then carries its rows.
  const [projectDrawn, setProjectDrawn] = useState(true);
  // Work no saved version holds (#4621): a quiet dot on the menu that saves one. Never over a project open read-only,
  // nor to a guest, whose host alone versions the project, nor while the author views the editor as another role
  // (#5206), whose menus wait for Author view to save one.
  const reminder = useVersionReminder(remoteShell || snap?.readOnly || viewing ? null : snap?.unversioned);
  // Its own menu, open when it went, closed with it: focus then goes on to the crumbs that are drawn.
  const crumbAfterMenu = useRef(false);
  const closeIfTriggerGone = menu.closeIfTriggerGone;
  // Only a control that still owned focus is recovered: a click or focus anywhere outside the toolbar (and its
  // menus) forgets it, so a control vanishing later never pulls focus back from the page.
  useEffect(() => {
    const away = (e: Event) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t && !header.current?.contains(t) && !t.closest('[role="menu"]')) focused.current = null;
    };
    document.addEventListener('focusin', away);
    document.addEventListener('pointerdown', away, true);
    return () => {
      document.removeEventListener('focusin', away);
      document.removeEventListener('pointerdown', away, true);
    };
  }, []);
  // The bar's height changes when it stacks (and as its rows wrap): what hangs below it (the Share popover, the
  // notices' room) reads where it ends from --toolbar-bottom, and the notices hear of it (TOOLBAR_MOVED) to measure
  // their room again, since a row can wrap with no window resize (a live session's pill widening).
  // Wrapped (Toolbar.css), the actions can take a row of their own, with all of it to spare: Share says its word there
  // again. Whether they need that row is measured with Share as its icon alone (.share-probe, SharePopover.css), so its
  // word never keeps a second row the bar would not otherwise need, whichever way the window is resized.
  const [endOwnRow, setEndOwnRow] = useState(false);
  useLayoutEffect(() => {
    const el = header.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      const end = el.querySelector<HTMLElement>(':scope > .toolbar-end');
      const before = [...el.querySelectorAll<HTMLElement>(':scope > :is(.toolbar-start, .toolbar-center)')];
      el.classList.add('share-probe');
      setEndOwnRow(!!end && before.every((p) => end.offsetTop >= p.offsetTop + p.offsetHeight));
      el.classList.remove('share-probe');
      const bottom = `${Math.ceil(el.getBoundingClientRect().bottom)}px`;
      if (root.style.getPropertyValue('--toolbar-bottom') === bottom) return;
      root.style.setProperty('--toolbar-bottom', bottom);
      window.dispatchEvent(new Event(TOOLBAR_MOVED));
    });
    observer.observe(el);
    // The groups too: one can change width (Comment pins coming or going) with the bar's own size unchanged.
    for (const part of el.querySelectorAll(':scope > :is(.toolbar-center, .toolbar-end)')) observer.observe(part);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--toolbar-bottom');
    };
  }, []);
  // The start column takes what the identity needs but never more than the centre and end groups leave (Toolbar.css),
  // so their widths are measured as they change: a tier's labels, a live session's pill.
  const hasSnapshot = !!snap;
  useLayoutEffect(() => {
    const el = header.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const parts = [...el.querySelectorAll<HTMLElement>(':scope > .toolbar-center, :scope > .toolbar-end')];
    const measure = () =>
      el.style.setProperty('--toolbar-rest', `${Math.ceil(parts.reduce((sum, p) => sum + p.getBoundingClientRect().width, 0))}px`);
    const observer = new ResizeObserver(measure);
    for (const p of parts) observer.observe(p);
    measure();
    return () => observer.disconnect();
  }, [hasSnapshot]);
  // More, or once it has gone, the first of Zoom and Preview colors that takes focus, else (the canvas covered, which
  // takes all of them away) the crumbs.
  const replacement = () => {
    const bar = header.current ?? null;
    if (moreMenu && !covered) return bar?.querySelector<HTMLElement>('.toolbar-more');
    return (
      bar?.querySelector<HTMLElement>('.zoom-btn:not(:disabled)') ??
      bar?.querySelector<HTMLElement>('.scheme-btn:not(:disabled)') ??
      crumbTarget(bar)
    );
  };
  useLayoutEffect(() => {
    const was = focused.current;
    const active = document.activeElement;
    focusAfterMenu.current = false;
    if (was && !was.isConnected) {
      if (!active || active === document.body) replacement()?.focus();
      else if (active.closest('[role="menu"]')) focusAfterMenu.current = true;
    }
    closeIfTriggerGone();
  }, [tier, moreMenu, gridButton, covered, closeIfTriggerGone]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (menu.isOpen) return;
    if (crumbAfterMenu.current) {
      crumbAfterMenu.current = false;
      crumbTarget(header.current)?.focus();
    }
    if (!focusAfterMenu.current) return;
    focusAfterMenu.current = false;
    replacement()?.focus();
  }, [menu.isOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const closeMenu = menu.close;
  useLayoutEffect(() => {
    if (projectDrawn || !header.current?.querySelector('button.toolbar-project[aria-expanded="true"]')) return;
    crumbAfterMenu.current = true;
    closeMenu();
  }, [projectDrawn, closeMenu]);
  // The status is a button while it leads somewhere (the AI panel, held edits, Project health). When it settles
  // back to plain text a keyboard user on it lands on the page switcher beside it, not on the page body. So does one
  // on the Page menu when a workspace that is not a page (SEO, Content) puts its name in the menu's place.
  const runNow = runPhase(runStatus);
  const statusActs =
    !!saveFailure ||
    hasConflict ||
    runNow === 'stopping' ||
    stoppingForEdit ||
    runNow === 'asking' ||
    (!handoff && (!!runNow || held || (!!checkRefusal && checkRefusalShown)));
  // The Page part lists the site's pages while the canvas shows a page (a component or layout opened over one too), or
  // while a post's preview has gone on to one. Over the SEO view or the Content workspace it names that instead.
  const pageMenu = useStore((s) => {
    const w = activeWorkspace(s);
    return (
      !w ||
      (w === 'preview' && !!s.snapshot && postShown(s.snapshot.state, w, s.post, s.postPreviewAt, s.contentCollection).kind === 'page')
    );
  });
  useLayoutEffect(() => {
    const was = focused.current;
    const active = document.activeElement;
    if (
      was &&
      (was.classList.contains('save-state') || was.classList.contains('toolbar-page')) &&
      !was.isConnected &&
      (!active || active === document.body)
    )
      crumbTarget(header.current)?.focus();
    closeIfTriggerGone();
  }, [statusActs, pageMenu]); // eslint-disable-line react-hooks/exhaustive-deps
  // The Project menu also gives way as the crumbs' column narrows (Toolbar.css): with the window, or beside a status
  // that needs the author, with nothing else changing. The crumbs change size either way, and one on it moves along.
  useLayoutEffect(() => {
    const crumbs = header.current?.querySelector('.toolbar-crumbs');
    if (!crumbs || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const project = header.current?.querySelector('button.toolbar-project');
      setProjectDrawn(!project || project.getClientRects().length > 0);
      leaveHiddenCrumb(header.current, focused.current);
    });
    // The crumbs and each of their parts: a part that stops drawing reports its size going to nothing.
    for (const el of [crumbs, ...crumbs.children]) observer.observe(el);
    return () => observer.disconnect();
  }, [hasSnapshot, remoteShell, pageMenu]);
  if (!snap) return null;
  const state = snap.state;
  const page = pageId ? state.pages[pageId] : null;
  const preset = presetForWidth(viewport);
  // The sizes one key press away (#6985). Design Variations over the canvas takes neither key.
  const narrower = variations ? null : neighbourPreset(viewport, 'narrower');
  const wider = variations ? null : neighbourPreset(viewport, 'wider');
  // Choosing a preview size also chooses what the Style section styles (previewSize), in Preview as in Edit: Phone and
  // Tablet and Wide desktop that size alone, Desktop all sizes unless Desktop alone is being styled. A container width
  // being edited stays.
  const containerStyled = isContainerScope(styleScope);
  // Where changes go now, and where they would go after a click, when that differs: a preset's tooltip says both.
  const only = (scope: string) => (scope === 'wide' ? 'wide screens only' : `${scope}s only`);
  const styledNow = styleScope === 'base' ? 'all sizes' : only(styleScope);
  // The screen size a preset falls in: Wide desktop's 1920 px is in Wide (#5384), Desktop's 1280 px in Desktop.
  const presetScope = (size: ViewportPreset) => scopeForWidth(VIEWPORT_PRESETS[size]);
  const presetTip = (size: ViewportPreset) => {
    const px = `${VIEWPORT_PRESETS[size]} px`;
    if (stylesOpen) return `${px}. Site styles change every screen size`;
    if (containerStyled) return px;
    const scope = presetScope(size);
    const after = scope !== 'desktop' || styleScope === 'desktop' ? only(scope) : 'all sizes';
    if (preset !== size) return `${px}. Choosing it styles ${after}`;
    return after === styledNow
      ? `${px}. Style changes go to ${styledNow}`
      : `${px}. Style changes go to ${styledNow}; click to style ${after}`;
  };
  // At a width no preset names, while one size alone is styled, the width field carries the narrowed accent instead.
  const widthNarrowed = mode === 'edit' && !stylesOpen && preset === null && !containerStyled && styleScope !== 'base';
  // The preset shown while its size is styled alone. With the accent it carries a pencil, the cue that holds without
  // colour and while the Style section is out of view: changes made on the canvas go to that size alone. Wide desktop
  // carries it for Desktop alone, which it styles.
  const styledPreset = mode === 'edit' && !stylesOpen && preset !== null && styleScope === presetScope(preset) ? preset : null;
  const presetIcon = (size: ViewportPreset, glyph: ReactNode) =>
    styledPreset === size ? (
      <>
        {glyph}
        <Pencil className="narrowed-pencil halo" aria-hidden="true" />
        <Pencil className="narrowed-pencil" aria-hidden="true" />
      </>
    ) : (
      glyph
    );
  // Shortcut hints name the keys of this platform.
  const keys = (k: string) => shortcutLabel(k, api.platform);
  const conflicts = snap.conflicts.length > 0;
  const phase = runPhase(runStatus);
  const spin = <LoaderCircle className="spin" />;
  // Each state names itself in words and a glyph, never by hue alone. `kind` sets its weight: quiet (saved), pending
  // (on its way), ai (the AI at work: its Sparkles in the accent, which is the AI's colour), ask (the AI is waiting
  // on the author), wait (an edit of the author's on hold) and error. Every AI state opens the AI panel, an edit on
  // hold goes to its row in the held-edits tray, and a failed save or a conflict opens Project health, which says what
  // failed and what to do. A failed save leads: until a save succeeds again, the screen is ahead of the disk.
  // `go`, for a state that leads somewhere other than its kind's own place.
  type Save = {
    kind: 'saved' | 'pending' | 'ai' | 'ask' | 'wait' | 'error';
    icon: ReactNode;
    text: string;
    /** A recurring quiet state's shorter words, shown where the names are crowded (Toolbar.css); `text` is still its name. */
    short?: string;
    title: string;
    go?: () => void;
  };
  const ai = <Sparkles className="ai-glyph" />;
  const failure = saveFailure ? saveFailureNotice(saveFailure, !snap.readOnly) : null;
  const save: Save = failure
    ? { kind: 'error', icon: <CircleAlert />, text: failure.text, title: failure.title }
    : conflicts
      ? {
          kind: 'error',
          icon: <CircleAlert />,
          text: 'File conflict',
          title: 'A project file was changed outside SiteOrigin Studio. Review it in Project health'
        }
      : !aiOn && (phase || stoppingForEdit)
        ? {
            kind: 'pending',
            icon: spin,
            text: 'Undoing AI changes…',
            title: stoppingForEdit
              ? 'Your edit is applied once the AI’s changes are undone'
              : 'Anything the AI changed in its last request is being undone'
          }
        : phase === 'stopping' || stoppingForEdit
          ? {
              kind: 'ai',
              icon: ai,
              text: 'Stopping AI…',
              short: 'Stopping',
              title: stoppingForEdit
                ? 'Your edit is applied once the AI’s changes are undone. Open the AI panel'
                : 'Anything the AI changed in this request is undone. Open the AI panel'
            }
          : phase === 'asking'
            ? {
                kind: 'ask',
                icon: ai,
                text: 'AI is waiting for you',
                title: reviewing
                  ? `The AI asked to change ${reviewSubject}. Answer it in the review that is open`
                  : 'The AI asked a question. Answer it in the AI panel'
              }
            : handoff
              ? { kind: 'pending', icon: spin, text: 'Saving…', title: 'Checking and saving your edit' }
              : phase === 'checking'
                ? {
                    kind: 'ai',
                    icon: ai,
                    text: 'AI is checking',
                    short: 'Checking',
                    title: 'The AI’s changes are saved once they pass checks. Open the AI panel'
                  }
                : phase
                  ? {
                      kind: 'ai',
                      icon: ai,
                      text: 'AI is working',
                      short: 'Working',
                      title: 'The AI is editing this site, and its changes are saved once they pass checks. Open the AI panel'
                    }
                  : held
                    ? {
                        kind: 'wait',
                        icon: <Pencil />,
                        text: 'Edit on hold',
                        title: 'An edit you made is waiting for you. Review it below'
                      }
                    : checkRefusal
                      ? // Clicking away saves none of it: the field says why beside the text, and this leads there.
                        checkRefusalShown
                        ? {
                            kind: 'wait',
                            icon: <Pencil />,
                            text: 'Not saved',
                            title: `${checkRefusal} Go to it to correct it, or press Escape there to put back what is saved`,
                            go: () => void goToRefused()
                          }
                        : { kind: 'pending', icon: <Pencil />, text: 'Not saved', title: checkRefusal }
                      : refused
                        ? {
                            kind: 'pending',
                            icon: <Pencil />,
                            text: 'Not saved',
                            title:
                              refusedNote ??
                              'Some text is too long to save. Shorten it where it is marked, or press Escape there to put back the saved text.'
                          }
                        : pageAddPending
                          ? {
                              kind: 'pending',
                              icon: <Pencil />,
                              text: 'Page pending',
                              title: 'Choose Add page or press Enter in the title field to create the page.'
                            }
                          : drafting
                            ? {
                                kind: 'pending',
                                icon: <Pencil />,
                                text: 'Unsaved change',
                                short: 'Unsaved',
                                title:
                                  workspace === 'write' && writerTyped
                                    ? 'Your text is saved as you pause typing'
                                    : 'Press Enter or click away to save this change'
                              }
                            : pending
                              ? {
                                  kind: 'pending',
                                  icon: spin,
                                  text: 'Saving…',
                                  title: remoteShell ? 'Sending your change to the host' : 'Saving to this computer'
                                }
                              : {
                                  kind: 'saved',
                                  icon: <Check />,
                                  text: 'Saved',
                                  title: remoteShell
                                    ? 'Your changes are saved on the host’s computer'
                                    : 'All changes are saved on this computer'
                                };
  // The AI's question goes straight to the answer field, in the thread that asked (#1125); the other AI states land on
  // the AI panel's tab, so a click shows where it went even when the panel was already open.
  const openAi = () => {
    setState({ aiOpen: true });
    if (save.kind === 'ask')
      void openRunThread().then(
        (shown) =>
          shown && requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('#editor-ai .composer textarea')?.focus())
      );
    else requestAnimationFrame(() => document.querySelector<HTMLElement>('#editor-ai .ai-column-title')?.focus({ focusVisible: true }));
  };
  // An edit on hold: its row's first choice, with a visible ring even after a click.
  const goToHeld = () => {
    const first = document.querySelector<HTMLElement>('.toast-group[aria-label="Edits not saved yet"] button');
    first?.scrollIntoView({ block: 'nearest' });
    first?.focus({ focusVisible: true });
  };
  const act = save.go ?? (save.kind === 'error' ? () => setState({ modal: { kind: 'health' } }) : save.kind === 'wait' ? goToHeld : openAi);
  const siteName = state.site.name;
  // What the author calls this project: a working copy's own name (#176), otherwise the site's.
  const projectName = projectDisplayName(state);
  const named = projectName === siteName ? projectName : `${projectName} (site name: ${siteName})`;
  // Named once for the tooltip and the button: what the next press undoes or redoes.
  // The post writer in front has no Undo and Redo of its own: these are its, run as it runs them (its text typed and not
  // saved yet is saved first, as a step of its own, lib/post-draft), so Undo is there for that text too.
  const writing = workspace === 'write';
  const history = (action: 'undo' | 'redo', repeat = false) =>
    (writing && runWriterHistory(action, repeat)) || projectHistory(action, repeat);
  // Typing not saved yet is what Undo takes back first, and saving it ends what Redo could bring back.
  const typed = writing && writerTyped;
  // A step of what the writer's text shows (an empty table), while it is newer than anything of the project's: its Undo
  // goes first.
  const shownUndo = writing && !typed && writerShown?.stands() ? writerShown.label : null;
  const canUndo = snap.history.canUndo || typed || !!shownUndo;
  const canRedo = snap.history.canRedo && !typed;
  const undoName = typed
    ? 'Undo typing'
    : shownUndo
      ? `Undo ${shownUndo}`
      : snap.history.undoLabel
        ? `Undo ${snap.history.undoLabel}`
        : 'Undo';
  const redoName = snap.history.redoLabel ? `Redo ${snap.history.redoLabel}` : 'Redo';
  const shown =
    workspace === 'write' || workspace === 'preview' ? postShown(state, workspace, post, postPreviewAt, listed, contentIndex) : null;
  const shownPage = shown?.kind === 'page' && Object.hasOwn(state.pages, shown.pageId) ? state.pages[shown.pageId] : null;
  // The entry or collection in front is drawn as the Content list draws it: a newspaper for articles, else a page, and
  // the library before the first collection and while all of them are shown.
  const shownCollection =
    shown?.kind === 'post'
      ? shown.ref
        ? state.collections[shown.ref.collectionId]
        : contentIndex
          ? undefined
          : listedCollection(state, listed, post)
      : undefined;
  const EntryGlyph = !shownCollection ? Library : isArticleCollection(shownCollection) ? Newspaper : FileText;
  // The place the site's preview went to is named in place of the page, component or layout under it.
  const previewed = !shown && !ownName && sitePreviewAt !== null ? previewPlace(state, sitePreviewAt) : null;
  const defName =
    !shown && !ownName && !previewed && definitionMode ? (state.components[definitionMode.definitionId]?.name ?? 'Component') : null;
  // A collection's layout open on the canvas covers the page that was open, which is named again once it is left.
  const layoutName =
    !shown && !ownName && !previewed && !definitionMode && templateMode && Object.hasOwn(state.collections, templateMode.collectionId)
      ? ownerLabel(state, templateOwner(templateMode))
      : null;
  const placeName = seo
    ? 'SEO'
    : siteSetting
      ? 'Site settings'
      : previewed
        ? previewed.kind === 'index'
          ? previewed.name
          : previewed.path
        : shown
          ? shown.kind === 'post'
            ? shown.title
            : shown.kind === 'page'
              ? (shownPage?.title ?? '')
              : shown.path
          : (defName ?? layoutName ?? page?.title ?? '');
  // How that name reads: an author's title in its own language, an address left to right, and the editor's own words
  // (with the names among them) as the editor does.
  const titledPage = previewed || ownName ? null : shown ? shownPage : defName || layoutName ? null : page;
  const placeLanguage: Partial<ContentLanguage> = titledPage
    ? pageContentLanguage(state.site, titledPage)
    : previewed?.kind === 'address' || shown?.kind === 'address'
      ? { dir: 'ltr' }
      : shown?.kind === 'post' && shownCollection
        ? contentLanguage(state.site, collectionLanguage(state, shownCollection.settings))
        : {};
  const isHome =
    ownName || previewed
      ? false
      : shown
        ? !!shownPage && shownPage.id === state.site.homePageId
        : !definitionMode && !layoutName && page?.id === state.site.homePageId;
  // The width is a whole number from 240 to 2560. Anything else is not applied: the field says why and
  // keeps focus after Enter so it can be corrected, or goes back to the current width when left.
  const validWidth = (raw: string) => {
    const v = Number(raw.trim());
    return raw.trim() !== '' && Number.isInteger(v) && v >= VIEWPORT_LIMITS.min && v <= VIEWPORT_LIMITS.max ? v : null;
  };
  // A site with a dark palette previews either palette, whatever this computer's setting and the editor's Appearance.
  const dualPalette = hasDarkPalette(snap?.state.tokens);
  const SCHEMES = [
    ['system', 'This computer’s setting', <SunMoon key="system" />],
    ['light', 'Light colors', <Sun key="light" />],
    ['dark', 'Dark colors', <Moon key="dark" />]
  ] as const;
  const schemeItems: MenuItem[] = SCHEMES.map(([id, label, icon]) => ({
    label,
    icon,
    checked: previewScheme === id,
    onSelect: () => setState({ previewScheme: id })
  }));
  // What Zoom shows: the scale the canvas is drawn at, Fit's too (until the canvas has measured itself, just Fit).
  const zoomText = zoom === 'fit' ? (fitScale !== null ? `${fitScale}%` : 'Fit') : `${Math.round(zoom * 100)}%`;
  // Fit's scale changes with the window and the panels, so a glyph beside it says the scale is worked out, not chosen.
  // Zoom's width holds it in both modes (Toolbar.css), so choosing a fixed scale moves nothing beside Zoom.
  const fitGlyph = zoom === 'fit' && fitScale !== null ? <Scan className="zoom-fit" aria-hidden="true" /> : null;
  const zoomName = zoom === 'fit' ? `fit to window${fitScale !== null ? `, ${fitScale}%` : ''}` : `${Math.round(zoom * 100)}%`;
  const schemeLabel = SCHEMES.find(([id]) => id === previewScheme)![1];
  // Each zoom command's key (#4198), which works from anywhere in the editor but text being typed.
  const canvasKeys = (command: CanvasCommand) => shortcutHint(CANVAS_SHORTCUTS[command].binding);
  // A step in or out goes to the next level past the scale the canvas draws at; past the last one there is none.
  const zoomInTo = steppedZoom(zoom, fitScale, 1);
  const zoomOutTo = steppedZoom(zoom, fitScale, -1);
  // With Component Studio's board open over the canvas, its frames have a zoom bar of their own (#4534), which the zoom
  // keys reach too: the menu's levels, the hidden canvas's, wait until the board closes.
  const scaleItems: MenuItem[] = [
    {
      id: 'zoom-in',
      label: 'Zoom in',
      shortcut: canvasKeys('zoom-in'),
      disabled: zoomInTo === null || boardOpen,
      onSelect: () => {
        if (zoomInTo !== null) setZoom(zoomInTo);
      }
    },
    {
      id: 'zoom-out',
      label: 'Zoom out',
      shortcut: canvasKeys('zoom-out'),
      disabled: zoomOutTo === null || boardOpen,
      onSelect: () => {
        if (zoomOutTo !== null) setZoom(zoomOutTo);
      }
    },
    { separator: true },
    // Fit's row says the scale it would draw at, so the choice is known before it is made.
    {
      label: 'Fit to window',
      checked: zoom === 'fit',
      hint: fitScale !== null ? `${fitScale}%` : undefined,
      shortcut: canvasKeys('zoom-fit'),
      disabled: boardOpen,
      onSelect: () => setZoom('fit')
    },
    ...ZOOM_LEVELS.map((z) => ({
      label: `${Math.round(z * 100)}%`,
      checked: zoom === z,
      ...(z === 1 && { shortcut: canvasKeys('zoom-100') }),
      disabled: boardOpen,
      onSelect: () => setZoom(z)
    }))
  ];
  // How the page is shown, one group: as a visitor who asks for reduced motion sees it (#3491), the author's view only
  // and never saved, and at Desktop, Tablet and Phone beside the canvas (#5380), in Edit and Preview alike.
  const viewItems: MenuItem[] = [
    {
      id: 'reduced-motion',
      label: 'Reduced motion',
      checked: reducedMotion,
      toggle: true,
      description: 'As visitors who reduce motion see it.',
      onSelect: () => setState({ previewReducedMotion: !reducedMotion })
    },
    {
      id: 'compare-sizes',
      label: 'Compare sizes',
      checked: compareSizes,
      toggle: true,
      disabled: !compareSizes && !compareAllowed,
      description: compareAllowed || compareSizes ? 'Desktop, Tablet and Phone side by side.' : 'Shown beside the site’s pages only.',
      onSelect: () => void toggleSizeCompare()
    },
    // Columns drawn over the page in Edit to check what lines up (#4514): the editor's view only, never the site's.
    { separator: true },
    {
      id: 'column-grid',
      label: 'Column grid',
      checked: gridShown,
      toggle: true,
      shortcut: canvasKeys('column-grid'),
      disabled: mode !== 'edit' || !!definitionMode?.studio,
      description:
        mode !== 'edit'
          ? 'Shown in Edit only.'
          : definitionMode?.studio
            ? 'Shown over pages, not in Component Studio.'
            : 'Guides over the page, never on the site.',
      onSelect: () => void runCanvasCommand('column-grid')
    },
    // Its settings are the toolbar's popover (#4895), opened once the menu has handed focus back.
    {
      id: 'column-grid-settings',
      label: 'Column grid settings…',
      onSelect: () => void requestAnimationFrame(() => setState({ columnGridOpen: true }))
    }
  ];
  const zoomItems: MenuItem[] = [...scaleItems, { separator: true }, ...viewItems];
  // Why the column grid can't be shown here, if it can't: the toolbar's toggle says so rather than leaving, so Edit and
  // Preview keep their place.
  const gridRefusal = mode !== 'edit' ? 'Shown in Edit only' : definitionMode?.studio ? 'Shown over pages, not in Component Studio' : null;
  const gridOn = gridShown && !gridRefusal;
  // The toggle's pressed state says the grid is on (gridButton, above, says whether the bar has its toggle).
  const gridNoted = gridOn && !gridButton;
  // What Zoom's trigger says beside the scale while the canvas shows reduced motion, or the column grid without its toggle.
  const motionNote = `${reducedMotion ? '; reduced motion' : ''}${gridNoted ? '; column grid' : ''}`;
  // Zoom's tooltip names the view options its menu holds too, which its scale alone gives no hint of (the column grid
  // among them while the bar has no room for its toggle), leaving out any its state already says is on.
  const viewOptions = [
    !reducedMotion && 'reduced motion',
    !compareSizes && 'compare sizes',
    !gridButton && !gridNoted && 'the column grid'
  ].filter((o): o is string => !!o);
  const viewHint = viewOptions.length
    ? `Its menu also has ${viewOptions.length > 1 ? `${viewOptions.slice(0, -1).join(', ')} and ${viewOptions.at(-1)}` : viewOptions[0]}`
    : '';
  const openSettings = () => setState({ modal: { kind: 'settings' } });
  // The field shows four digits, and no width past four is allowed: a longer draft scrolls inside it, so it is refused
  // as it is typed, before its hidden digits can pass for a width ("11280" showing "1280").
  const widthRefused = widthError > 0 || widthDraft.trim().length > 4;
  const commitWidth = (fromEnter: boolean, el: HTMLInputElement) => {
    // The same rule as while typing: a draft past four characters is refused, whatever number it reads as ("01280").
    const v = widthDraft.trim().length > 4 ? null : validWidth(widthDraft);
    if (v !== null) {
      reported.current = null;
      setWidthError(0);
      setWidthDraft(String(v));
      if (v !== viewport) setViewport(v);
      if (fromEnter) el.blur();
      return;
    }
    // After Enter the field keeps focus and says why beside itself. Leaving it puts the width back, so a toast
    // says the entry was not applied.
    if (fromEnter) {
      reported.current = widthDraft;
      setWidthError((n) => n + 1);
      el.select();
    } else {
      if (reported.current !== widthDraft)
        toast(`Width not changed: enter a whole number from ${VIEWPORT_LIMITS.min} to ${VIEWPORT_LIMITS.max} px.`, 'error');
      reported.current = null;
      setWidthError(0);
      setWidthDraft(String(viewport));
    }
  };

  // So are Zoom, Preview colors and More, whose choices follow the project and whether the canvas is covered.
  zoomRows.current = zoomItems;
  schemeRows.current = schemeItems;
  // Covered, the canvas has none of them, and there is no More (#2887). Its rows go without the palettes' glyphs, so both
  // sections mark their choice in the same column.
  // The palettes follow the scale, as the trigger's own name says, and the view options come last, under their own
  // heading.
  moreRows.current = [
    { heading: 'Zoom' },
    ...scaleItems,
    ...(dualPalette
      ? [{ separator: true as const }, { heading: 'Preview colors' }, ...schemeItems.map(({ icon: _icon, ...row }) => row)]
      : []),
    { separator: true },
    { heading: 'View' },
    ...viewItems
  ];
  // The toolbar's left end reads App › Project › Page (#2888), each its own menu. The App menu (the mark) is this
  // computer's: its projects, live sessions it joins, and App settings. A guest in another computer's live session
  // (#766) has only Leave in place of the project items: the host's project is the host's to open, copy and close.
  const appSettings: MenuItem[] = [
    { label: 'App settings…', icon: <Settings />, shortcut: keys('⌘,'), onSelect: openSettings },
    { label: 'Keyboard shortcuts', icon: <Keyboard />, shortcut: keys('⌘/'), onSelect: () => setState({ modal: KEYBOARD_SHORTCUTS }) }
  ];
  // The few most recent projects in Welcome's order, this one left out, to switch to as File → Open Recent does (#4146).
  // A missing one is shown unavailable, as Open Recent shows it.
  const recentRows: MenuItem[] = recentMenuEntries(recentChoices, { exclude: snap.dir, limit: APP_MENU_RECENTS }).map((r) => ({
    id: `recent:${r.dir}`,
    label: r.label,
    icon: <FolderOpen />,
    disabled: r.missing,
    hint: r.missing ? 'Not found' : undefined,
    onSelect: () => sendCommand({ cmd: 'open-recent', dir: r.dir })
  }));
  appRows.current = remoteShell
    ? [{ label: 'Leave live session…', icon: <LogOut />, onSelect: () => void confirmLeaveLive() }, { separator: true }, ...appSettings]
    : viewing === 'copy-editor'
      ? // A copy editor's, as a guest's is: the way out first (#5206), then this computer's settings.
        [
          { label: 'Back to Author view', icon: <Undo2 />, shortcut: keys('⇧⌘B'), onSelect: () => void backToAuthor() },
          { separator: true },
          ...appSettings
        ]
      : [
          // Back to Welcome by the same route as Close project, so edits are saved or the author is asked first.
          { label: 'All projects', icon: <LayoutGrid />, onSelect: () => void closeProject() },
          ...(recentRows.length ? [{ separator: true as const }, { heading: 'Open recent' }, ...recentRows] : []),
          { separator: true },
          { label: 'New project…', icon: <Plus />, shortcut: keys('⇧⌘N'), onSelect: () => sendCommand('new-project') },
          { label: 'Browse themes', icon: <LayoutTemplate />, onSelect: () => sendCommand('browse-themes') },
          { label: 'Open project…', icon: <FolderOpen />, shortcut: keys('⌘O'), onSelect: () => sendCommand('open-project') },
          { label: 'Import…', icon: <FileDown />, disabled: !!snap.readOnly, onSelect: () => sendCommand('import') },
          { label: 'Join live session…', icon: <Radio />, onSelect: () => sendCommand('join-live') },
          { separator: true },
          ...appSettings
        ];
  // The design lock (#2403, #2897, #6138): a setting of the project's, saved with it for everyone, so the menu only leads
  // to where it is set and explained (Site settings › Project), saying when it is on. Not while the author views the
  // editor as another role (#5206): the lock is the project's, as the author left it, like the rest of their commands.
  const designLocked = contentMode(authorSnapshot(snap));
  const lockRow: MenuItem[] =
    canSetContentMode(snap) && !viewing
      ? [
          {
            id: 'lock-design',
            label: 'Lock design…',
            icon: <ShieldCheck />,
            hint: designLocked ? 'Locked' : undefined,
            ariaLabel: designLocked ? 'Lock design…, locked' : undefined,
            onSelect: () => void openProjectSettings('contentMode')
          }
        ]
      : [];
  // View as (#5206): the editor as the client of a locked design, or a live session's copy editor, would have it,
  // changing only this window's view. One row says which role is shown, and its roles open beside it, one line each.
  // A role that can't be chosen now says why.
  const viewChoice = (id: 'author' | ViewAsRole, label: string): MenuItem => {
    const held = id !== 'author' && viewing !== id ? viewAsHeld : null;
    return {
      id: `view-as:${id}`,
      label,
      checked: (viewing ?? 'author') === id,
      description: held ?? undefined,
      disabled: !!held,
      ...(id === 'author' ? { shortcut: viewing ? keys('⇧⌘B') : undefined } : {}),
      onSelect: () => void (id === 'author' ? backToAuthor() : setViewAs(id))
    };
  };
  const viewRows: MenuItem[] = remoteShell
    ? []
    : [
        {
          id: 'view-as',
          label: `View as: ${viewing ? VIEW_AS_LABELS[viewing] : 'Author'}`,
          icon: <Eye />,
          submenu: [
            viewChoice('author', 'Author'),
            viewChoice('content', VIEW_AS_LABELS.content),
            viewChoice('copy-editor', VIEW_AS_LABELS['copy-editor'])
          ]
        }
      ];
  // The note the project was handed over with (#2406, #5930), read again from the project's own menu too. A guest's is
  // the host's.
  const welcomeRows: MenuItem[] =
    !remoteShell && (handoverNote(state.handover).trim() || handoverPublication(state.handover))
      ? [{ label: 'Welcome note', icon: <Handshake />, onSelect: showWelcomeNote }]
      : [];
  const closeRow: MenuItem = { label: 'Close project', icon: <LogOut />, shortcut: keys('⇧⌘W'), onSelect: () => void closeProject() };
  // This project's own actions, one line each in groups, as the layer and page menus list theirs (#6138): where to go,
  // the project as a whole, its versions, how it is seen and locked, and closing it. Home is the way back to the site from
  // anywhere in the editor (#3313). Viewed as another role (#5206), only Home, View as and Close project: the rest are
  // the author's, and wait for their own editor.
  projectRows.current = viewing
    ? [
        { label: 'Home', icon: <House />, onSelect: () => selectPage(state.site.homePageId) },
        ...welcomeRows,
        { separator: true },
        ...viewRows,
        { separator: true },
        closeRow
      ]
    : [
        { label: 'Home', icon: <House />, onSelect: () => selectPage(state.site.homePageId) },
        ...welcomeRows,
        { label: 'Show project folder', icon: <FolderSearch />, onSelect: () => void api.projects.reveal() },
        // The project's own code files, as the command menu offers them (#4120).
        ...(codeTools
          ? [{ label: 'Code workspace…', icon: <FileCode2 />, onSelect: () => setState({ modal: { kind: 'code-workspace' } }) }]
          : []),
        { separator: true },
        { label: 'Duplicate project…', icon: <Copy />, onSelect: () => sendCommand('duplicate-project') },
        // The project's own name (#4144), in Site settings' Project group: the site's name stays as it is.
        ...(canRenameProject(snap)
          ? [{ label: 'Rename project…', icon: <Pencil />, onSelect: () => void openProjectSettings('projectName') }]
          : []),
        { separator: true },
        // Both open Saved versions, at its name field, ready to type a version's name and save it. The undo list is the
        // dialog's other tab, Changes.
        { label: 'Version history…', icon: <History />, onSelect: () => setState({ modal: { kind: 'history', tab: 'versions' } }) },
        { label: 'Save version…', icon: <BookmarkPlus />, onSelect: () => setState({ modal: { kind: 'history', tab: 'versions' } }) },
        ...(viewRows.length || lockRow.length ? [{ separator: true as const }, ...viewRows, ...lockRow] : []),
        { separator: true },
        closeRow
      ];
  // The Page menu is read again while it is open, so a page added, renamed or removed meanwhile shows as it is. Add
  // page… is offered as the command menu offers it: not in Content mode (#2403), to a guest only while its role inserts,
  // and over a read-only project of this computer's, unavailable and saying why (#2723).
  const addsPages = role ? guestCommand('newpage', role, !snap.readOnly) : !contentMode(snap);
  pageRows.current = [
    { heading: 'Pages' },
    ...pageMenuItems(state, shown ? (shownPage?.id ?? null) : !previewed && !definitionMode && !layoutName ? pageId : null, (id) =>
      selectPage(id)
    ),
    ...collectionPageMenuItems(state, previewed?.kind === 'index' ? previewed.collectionId : null, selectCollectionPage),
    ...(addsPages
      ? [
          { separator: true },
          {
            label: 'Add page…',
            icon: <FilePlus />,
            disabled: !!snap.readOnly,
            hint: snap.readOnly ? 'Read-only' : undefined,
            onSelect: openAddPage
          }
        ]
      : [])
  ];
  // In a narrow window the project's name gives way (Toolbar.css), and the App menu carries the project's actions,
  // under its name, so they read as the project's and not the app's. The arrow keys pass the heading over, so Home, which
  // could be the app's own, says the project's name itself.
  // Read again while the menu is open, so one open when the Project menu goes takes its rows on.
  appMenuRows.current =
    !remoteShell && !projectDrawn
      ? [
          ...appRows.current,
          { separator: true },
          { heading: projectName },
          ...projectRows.current.map((row) => (row.label === 'Home' ? { ...row, ariaLabel: `Home, ${projectName}` } : row))
        ]
      : appRows.current;
  // The place in front, with the glyph that says what it is: the home page, a component, a layout, an entry, SEO.
  const previewedIndex = previewed?.kind === 'index' ? collectionPages(state).get(indexRowId(previewed.collectionId)) : undefined;
  const placeAddress = previewed?.kind === 'address' || shown?.kind === 'address';
  // The same name in a tooltip, which is plain text.
  const placeTip = previewedIndex
    ? `${directedText(previewedIndex.title, contentLanguage(state.site, previewedIndex.language).dir)} index`
    : directedText(placeAddress ? ltrPath(placeName) : placeName, placeLanguage.dir);
  const placeGlyph = seo ? (
    <SearchCheck aria-hidden="true" />
  ) : siteSetting ? (
    <Settings2 aria-hidden="true" />
  ) : defName ? (
    <Component role="img" aria-label="Component" />
  ) : layoutName ? (
    // Its name already says it is a layout.
    <LayoutTemplate aria-hidden="true" />
  ) : shown?.kind === 'post' ? (
    shown.ref ? (
      <EntryGlyph role="img" aria-label={entryNoun(state.collections[shown.ref.collectionId])} />
    ) : (
      <EntryGlyph aria-hidden="true" />
    )
  ) : isHome ? (
    // The house names the home page, unless the page's own name already says so.
    /\bhome\b/i.test(placeName) ? (
      <House aria-hidden="true" />
    ) : (
      <House role="img" aria-label="Home page" />
    )
  ) : null;
  const place = (
    <span className={`page${defName ? ' def' : ''}`}>
      {placeGlyph}
      <span className="ellipsis" lang={placeLanguage.lang} dir={placeLanguage.dir}>
        {previewedIndex ? (
          // The collection's name keeps its own order; "index" is the editor's word.
          <>
            <bdi {...contentLanguage(state.site, previewedIndex.language)}>{previewedIndex.title}</bdi> index
          </>
        ) : placeAddress ? (
          ltrPath(placeName)
        ) : (
          placeName
        )}
      </span>
    </span>
  );

  return (
    <header
      ref={header}
      // Undo, Redo and the rest take nothing while main opens another conversation (store holdSite).
      inert={siteHeld || undefined}
      className={`toolbar drag${isMac ? ' mac' : ''}`}
      data-tier={tier}
      data-tight={roomForDetail ? undefined : ''}
      onFocus={(e) => e.currentTarget.contains(e.target) && (focused.current = e.target)}
    >
      <div className="toolbar-start">
        {/* App › Project › Page (#2888): the mark opens the App menu, the project's name its own menu, and the page's
            name the site's pages. */}
        <Tooltip
          label="App"
          state={
            remoteShell
              ? 'Leave the live session, or App settings'
              : // The App menu carries Save version… while the Project menu is not drawn, and the reminder with it.
                `${reminder && !projectDrawn ? `${reminder.text} ` : ''}Your projects, live sessions and App settings`
          }
        >
          <button
            className="toolbar-mark"
            {...menu.triggerProps('app')}
            aria-label="App"
            onClick={(e) => {
              menu.openAt(e.currentTarget, () => appMenuRows.current, 'App');
              // A guest in another computer's live session is offered none of this computer's projects.
              if (!remoteShell) {
                const read = ++recentReads.current;
                void Promise.resolve(api.projects.recentChoices()).then(
                  (list) => read === recentReads.current && Array.isArray(list) && setRecentChoices(list),
                  () => undefined
                );
              }
            }}
          >
            {/* Addo on the button's own face, 2px clear of its edge. */}
            <AppMark size={24} tile={false} />
            {reminder && !projectDrawn && <span className={`version-reminder ${reminder.tier}`} aria-hidden="true" />}
          </button>
        </Tooltip>
        <div className="toolbar-group">
          <div className={`toolbar-crumbs${projectName !== siteName ? ' copy' : ''}`}>
            {remoteShell ? (
              // The host's project, named: its actions are the host's.
              <Tooltip label={named} clipped={named === projectName}>
                <span className="toolbar-project">
                  <strong className="site ellipsis">{projectName}</strong>
                </span>
              </Tooltip>
            ) : (
              <Tooltip
                label={named}
                clipped={named === projectName}
                state={
                  viewing
                    ? 'Home page, View as and Close project'
                    : `${reminder ? `${reminder.text} ` : ''}Home page, project folder, versions and Close project`
                }
              >
                <button
                  className="toolbar-project"
                  {...menu.triggerProps('project')}
                  onClick={(e) => menu.openAt(e.currentTarget, () => projectRows.current, projectName)}
                >
                  <ProjectName name={projectName} split={projectName !== siteName} />
                  {/* A working copy shows its site's name too, so two copies of different sites never read alike. */}
                  {projectName !== siteName && (
                    <span className="brand ellipsis">
                      <span className="sr-only">, site name </span>
                      {siteName}
                    </span>
                  )}
                  <ChevronDown className="chev" aria-hidden="true" />
                  {reminder && <span className={`version-reminder ${reminder.tier}`} aria-hidden="true" />}
                </button>
              </Tooltip>
            )}
            <span className="sep" aria-hidden="true">
              /
            </span>
            {pageMenu ? (
              <Tooltip
                label={defName ? `Editing ${defName} everywhere` : placeTip}
                clipped={!defName}
                state={defName || layoutName ? 'Switch page' : 'Switch page, or add one'}
              >
                <button
                  className="toolbar-page"
                  {...menu.triggerProps('page')}
                  onClick={(e) => menu.openAt(e.currentTarget, () => pageRows.current, 'Pages')}
                >
                  {place}
                  <ChevronDown className="chev" aria-hidden="true" />
                </button>
              </Tooltip>
            ) : (
              // A workspace that is not a page (the SEO view, Content) is named here, and has no page list.
              <Tooltip
                label={seo ? 'The SEO view' : siteSetting ? 'Site settings' : `${placeTip}, in Content`}
                state={escapeTo ? `Esc goes back to ${escapeTo}` : undefined}
              >
                <span className="toolbar-page">{place}</span>
              </Tooltip>
            )}
          </div>
          {/* The slot keeps the quiet states' width (see .save-slot); its blank end still drags the window. */}
          <span className="save-slot">
            {save.kind !== 'saved' && save.kind !== 'pending' ? (
              <Tooltip state={save.title}>
                <button className={`save-state ${save.kind}`} onClick={act}>
                  {save.icon}
                  <span className="save-text">{save.text}</span>
                  {save.short && (
                    <span className="save-short" aria-hidden="true">
                      {save.short}
                    </span>
                  )}
                  <ChevronRight className="go" aria-hidden="true" />
                </button>
              </Tooltip>
            ) : (
              <Tooltip state={save.title}>
                <span className={`save-state ${save.kind}`}>
                  {save.icon}
                  <span className="save-text">{save.text}</span>
                </span>
              </Tooltip>
            )}
          </span>
          <span className="sr-only" role="status">
            {announce}
          </span>
        </div>
      </div>

      <div className="toolbar-center">
        {/* The canvas's own controls, only while the canvas shows (#2887): the SEO view and the post writer have none. */}
        {!covered && (
          <>
            {/* A click leaves focus in an inspector text field, so text being typed there stays in its field while the page
                is checked at another width. Anywhere else a click moves focus as usual; Tab still reaches the buttons. */}
            <Segmented
              radio
              label="Preview width"
              value={preset}
              // A size already shown can be chosen again, to style it alone (in Preview as in Edit); the one styled
              // alone takes the accent and the pencil, and says so to a screen reader.
              reselect
              narrowed={styledPreset !== null}
              describedBy={styledPreset ? 'preview-styled' : undefined}
              onChange={(v) => previewSize(v)}
              onMouseDown={(e) => {
                const at = document.activeElement;
                if (
                  e.button === 0 &&
                  e.target !== e.currentTarget &&
                  (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) &&
                  at.closest('#dock-panel-inspect')
                )
                  e.preventDefault();
              }}
              options={(['wide', 'desktop', 'tablet', 'phone'] as const).map((size) => ({
                value: size,
                // The size one press away names the key that gets there (#6985).
                shortcut: size === narrower ? ('sizeNarrower' as const) : size === wider ? ('sizeWider' as const) : undefined,
                icon: presetIcon(size, PRESET_GLYPHS[size]),
                name: VIEWPORT_PRESET_NAMES[size],
                tip: presetTip(size)
              }))}
            />
            <label className={`width-field${widthNarrowed ? ' narrowed' : ''}`}>
              {/* On the input itself: the label never takes the keyboard's focus, so its own would never show. */}
              {/* Quiet while the field says why a width is refused: the two would open in the same place. */}
              <Tooltip
                label={`Preview width, from ${VIEWPORT_LIMITS.min} to ${VIEWPORT_LIMITS.max} px`}
                state={widthNarrowed ? `Style changes go to ${styledNow}` : undefined}
                silent={widthRefused}
              >
                <input
                  className="width-input"
                  aria-label="Preview width in pixels"
                  type="number"
                  min={VIEWPORT_LIMITS.min}
                  max={VIEWPORT_LIMITS.max}
                  value={widthDraft}
                  aria-invalid={widthRefused || undefined}
                  aria-describedby={
                    [widthRefused && 'width-error', widthNarrowed && 'preview-styled'].filter(Boolean).join(' ') || undefined
                  }
                  onChange={(e) => {
                    // Typing a width ends the hint: Escape, from here, takes the draft back (it is not the tooltip's).
                    dismissTooltip();
                    reported.current = null;
                    setWidthError(0);
                    setWidthDraft(e.target.value);
                  }}
                  onBlur={(e) => commitWidth(false, e.currentTarget)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitWidth(true, e.currentTarget);
                    if (e.key === 'Escape') {
                      reported.current = null;
                      setWidthError(0);
                      setWidthDraft(String(viewport));
                      requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
                    }
                  }}
                />
              </Tooltip>
              <span className="unit" aria-hidden="true">
                px
              </span>
              {widthNarrowed && <Pencil className="narrowed-pencil" aria-hidden="true" />}
              {widthRefused && (
                <span key={widthError || 'long'} id="width-error" className="width-error" role="alert">
                  <CircleAlert aria-hidden="true" />
                  Enter a whole number from {VIEWPORT_LIMITS.min} to {VIEWPORT_LIMITS.max} px
                </span>
              )}
            </label>
            {(styledPreset || widthNarrowed) && (
              <span id="preview-styled" className="sr-only">
                Style changes go to {styledNow}
              </span>
            )}
            {/* The canvas's view options: its scale, and on a site with a dark palette, which palette it shows. */}
            {!moreMenu && (
              <Tooltip
                label="Zoom"
                state={[
                  [zoom === 'fit' ? 'Fit to window' : '', reducedMotion ? 'Reduced motion' : '', gridNoted ? 'Column grid' : '']
                    .filter(Boolean)
                    .join('; '),
                  viewHint
                ]
                  .filter(Boolean)
                  .join('. ')}
              >
                <button
                  className={`btn btn-sm btn-ghost zoom-btn${reducedMotion || gridNoted ? ' noted' : ''}`}
                  {...menu.triggerProps('zoom')}
                  aria-label={`Zoom: ${zoomName}${motionNote}`}
                  onClick={(e) => menu.openAt(e.currentTarget, () => zoomRows.current, 'Zoom')}
                >
                  {fitGlyph}
                  <span>{zoomText}</span>
                  <ChevronDown className="chev" aria-hidden="true" />
                </button>
              </Tooltip>
            )}
            {dualPalette && !moreMenu && (
              <Tooltip label={`Preview colors: ${schemeLabel.toLowerCase()}`}>
                <button
                  className="btn btn-sm btn-ghost scheme-btn"
                  {...menu.triggerProps('scheme')}
                  aria-label={`Preview colors: ${schemeLabel.toLowerCase()}`}
                  onClick={(e) => menu.openAt(e.currentTarget, () => schemeRows.current, 'Preview colors')}
                >
                  {SCHEMES.find(([id]) => id === previewScheme)![2]}
                  <ChevronDown className="chev" aria-hidden="true" />
                </button>
              </Tooltip>
            )}
            {/* A narrow window puts Preview colors in Zoom's menu: the trigger still says the scale, and its menu holds both.
                Its dot says reduced motion or a chosen palette is on, as Preview colors' own glyph would. */}
            {moreMenu && (
              <Tooltip
                key="more"
                label="Zoom and preview colors"
                state={[
                  `${zoom === 'fit' ? `Fit to window; preview colors: ${schemeLabel.toLowerCase()}` : `Preview colors: ${schemeLabel.toLowerCase()}`}${motionNote}`,
                  viewHint
                ]
                  .filter(Boolean)
                  .join('. ')}
              >
                <button
                  className={`btn btn-sm btn-ghost zoom-btn toolbar-more${reducedMotion || gridNoted || previewScheme !== 'system' ? ' noted' : ''}`}
                  {...menu.triggerProps('more')}
                  aria-label={`Zoom: ${zoomName}; preview colors: ${schemeLabel.toLowerCase()}${motionNote}`}
                  onClick={(e) => menu.openAt(e.currentTarget, () => moreRows.current, 'Zoom and preview colors')}
                >
                  {fitGlyph}
                  <span>{zoomText}</span>
                  <ChevronDown className="chev" aria-hidden="true" />
                </button>
              </Tooltip>
            )}
            {/* The column grid (#4514), a toggle beside the canvas's other view controls, while the bar has room for it.
                Outside Edit it stays, unavailable, and its tooltip says why: kept in the Tab order, so the tooltip can. */}
            {/* A click toggles it; its chevron or a right-click opens its settings (#4895), in any mode. */}
            {gridButton && (
              <span className="column-grid-split">
                <Tooltip label="Column grid" shortcut="columnGrid" state={gridRefusal ?? undefined}>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Column grid"
                    aria-pressed={gridOn}
                    aria-disabled={!!gridRefusal || undefined}
                    data-column-grid-trigger=""
                    onClick={() => !gridRefusal && runCanvasCommand('column-grid')}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setState({ columnGridOpen: true });
                    }}
                  >
                    <Columns3 aria-hidden="true" />
                  </button>
                </Tooltip>
                <Tooltip label="Column grid settings">
                  <button
                    type="button"
                    className="icon-btn column-grid-more"
                    aria-label="Column grid settings"
                    aria-haspopup="dialog"
                    aria-expanded={gridSettingsOpen}
                    data-column-grid-trigger=""
                    onClick={() => setState({ columnGridOpen: !gridSettingsOpen })}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setState({ columnGridOpen: true });
                    }}
                  >
                    <ChevronDown aria-hidden="true" />
                  </button>
                </Tooltip>
              </span>
            )}
            {gridSettingsOpen && !covered && <ColumnGridPopover />}
            <div className="toolbar-divider" role="presentation" />
            {/* Words at every width (which mode the canvas is in comes first); both glyphs while there is room, the chosen one's below that. */}
            <Segmented
              radio
              label="Mode"
              value={mode}
              onChange={setMode}
              options={[
                {
                  value: 'edit',
                  // With less room the chosen mode alone keeps its glyph: one more cue that says which it is (#6809).
                  // One of the two always has it, so choosing never changes the tray's width.
                  icon: roomForDetail || mode === 'edit' ? <MousePointer2 aria-hidden="true" /> : undefined,
                  label: 'Edit',
                  name: 'Edit',
                  tip: 'Click things on the page to select and change them',
                  // The key switches to the other mode (#4198): the option it would choose names it.
                  shortcut: mode === 'edit' ? undefined : 'switchMode'
                },
                {
                  value: 'preview',
                  icon: roomForDetail || mode === 'preview' ? <Eye aria-hidden="true" /> : undefined,
                  label: 'Preview',
                  name: 'Preview',
                  tip: definitionMode?.studio ? 'Use the component as a visitor would' : 'Use the site as a visitor would',
                  shortcut: mode === 'preview' ? undefined : 'switchMode'
                }
              ]}
            />
            {/* Comment pin mode (#4547): pins with comments for the AI, dropped on the page's elements. Not in a View as
                preview (#5206), whose AI requests wait for Author view. */}
            {aiOn && !remoteShell && !viewing && (
              <Tooltip
                label={pinsOn ? 'Leave Comment pin mode' : 'Comment pins'}
                state={
                  pinCount
                    ? `${pinCount === 1 ? '1 pin' : `${pinCount} pins`} on this page, with comments for the AI`
                    : 'Click the page to pin comments for the AI'
                }
              >
                <button
                  type="button"
                  className={`icon-btn comment-pins-btn${pinCount > 0 && roomForDetail ? ' counted' : ''}`}
                  aria-pressed={pinsOn}
                  aria-label={pinCount ? `Comment pins, ${pinCount === 1 ? '1 pin' : `${pinCount} pins`} on this page` : 'Comment pins'}
                  // The tooltip's count is in the name already.
                  aria-description={pinCount ? 'Comments for the AI' : undefined}
                  onClick={toggleCommentMode}
                >
                  <CommentSparkle aria-hidden="true" />
                  {pinCount > 0 && roomForDetail && <span className="comment-pins-total">{pinCount}</span>}
                  {pinCount > 0 && !roomForDetail && <span className="comment-pins-dot" aria-hidden="true" />}
                </button>
              </Tooltip>
            )}
          </>
        )}
      </div>

      <div className="toolbar-end">
        <Tooltip label={undoName} shortcut="undo" state={canUndo ? undefined : (snap.history.undoBlocked ?? 'Nothing to undo')}>
          {/* Kept in the Tab order while there is nothing to undo, so its tooltip can say so. */}
          <button
            className="icon-btn"
            aria-disabled={!canUndo || undefined}
            aria-label={undoName}
            onClick={() => canUndo && history('undo')}
            onKeyDown={(e) => historyKeyRepeat(e, (repeat) => canUndo && history('undo', repeat))}
          >
            <Undo2 />
          </button>
        </Tooltip>
        <Tooltip label={redoName} shortcut="redo" state={canRedo ? undefined : (snap.history.redoBlocked ?? 'Nothing to redo')}>
          <button
            className="icon-btn"
            aria-disabled={!canRedo || undefined}
            aria-label={redoName}
            onClick={() => canRedo && history('redo')}
            onKeyDown={(e) => historyKeyRepeat(e, (repeat) => canRedo && history('redo', repeat))}
          >
            <Redo2 />
          </button>
        </Tooltip>
        {/* The project's notes and private to-do list (#770, #2890), a small app of its own hung from beside Redo. */}
        <NotesControl compact={!roomForDetail && !roomForNotes} named={roomForNotes} />
        {/* Nothing follows it while the author views the editor as another role: Share and Publish wait for Author view. */}
        {(remoteShell || !viewing) && <div className="toolbar-divider" role="presentation" />}
        {remoteShell ? (
          // Another computer's live session this app is a guest in (#766): how it is connected, and Leave.
          <RemoteSessionControl compact={tier !== 'full'} />
        ) : (
          <>
            {/* A live session of this project (#764): who is in it, who waits, and its link. Not while the author views the
                editor as another role (#5206): the preview's band under the toolbar says which, with the way back. */}
            {!viewing && <ShareControl compact={!roomForShare && !endOwnRow} />}
            <ViewAsStatus />
            {/* The bound target's state (#2649) and Publish, or once the project publishes to a host, Publish changes in one
                click (#2650), which share a popover (#2898). Publishing waits for Author view in a preview. */}
            {!viewing && (
              <PublishControls keys={keys} unpublished={unpublished} unpublishedNote={unpublishedNote} compact={!roomForState} />
            )}
          </>
        )}
      </div>
      {menu.node}
    </header>
  );
}
