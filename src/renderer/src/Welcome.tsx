import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent
} from 'react';
import { useOffline } from './lib/connection';
import { useEditorModels } from './lib/editor-models';
import { offlineEditorNote } from './lib/offline-editor-note';
import { flushSync } from 'react-dom';
import {
  ArrowRight,
  ArrowUp,
  CircleAlert,
  ChevronDown,
  Cpu,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderX,
  Import,
  House,
  LayoutTemplate,
  Moon,
  Pin,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
  Users,
  Wrench,
  X
} from 'lucide-react';
import type { DifferentProject, RecentProject, SiteDiscovery, TrustRequest, WebsiteStart, WordPressStart } from '@shared/api';
import type { ChosenDesign } from './lib/design-gallery-state';
import {
  api,
  errorText,
  getState,
  KEYBOARD_SHORTCUTS,
  memoryRelease,
  restoreLayout,
  setState,
  toast,
  useStore,
  whenThemesReady
} from './store';
import { nearbyOffer } from './lib/nearby-project';
import { damagedReply } from './lib/damaged-project';
import { dialogFocusClaimed, Disclosure, Modal, openDialogs, openRecentDir, Spinner } from './components/ui';
import { ImportRoutes, type RouteHere } from './components/ImportRoutes';
import type { ImportPlatform, ImportPlatformId, ImportRoute } from '@shared/import-routes';
import { DifferentProjectModal, NewProjectModal, SitePickerModal, TrustProjectModal } from './components/ProjectDialogs';
import { InterruptedUnpacksModal, InterruptedUnpacksNotice, useInterruptedUnpacks } from './components/InterruptedUnpacks';
import { compactPath, recentGroups, whereLabels } from './lib/recent-places';
import { SettingsModal } from './components/AppSettings';
import { HelpReader } from './components/StudioHelp';
import type { HelpHere } from './lib/help-destinations';
import { ltrText, useI18n } from './lib/i18n';
import { recentStatus } from './lib/recent-status';
import { AppMark } from './components/AppMark';
import { switchScheme, useEditorScheme } from './lib/appearance';
import { perfMark, perfMarkOnce } from './lib/perf';
import { useWelcomeDesigns } from './lib/new-designs';
import { closeThemes, ThemesView } from './components/ThemesView';
import { welcomePicks } from './components/welcome-picks';
import { setDesignSort } from './lib/design-gallery-sort';
import {
  browseDesigns,
  moreLabel,
  useFirstRunLayout,
  useKnownDesigns,
  useKnownThemes,
  useTallWelcome,
  useWideWelcome,
  WelcomeDesigns,
  WelcomeDesignsTools
} from './components/WelcomeDesigns';
import { loadEditor } from './lib/editor-module';
import { peekEarlyRecents, takeEarlyRecents, type EarlyRecents } from './lib/early-recents';
import { RecentPreviewIntent } from './lib/recent-preview-intent';
import { useRecentPicture } from './lib/recent-picture';
import './Welcome.css';
import { prefetchKeptPage, releaseKeptPage } from './lib/kept-page';
import { WORDPRESS_SOURCE_KINDS, WORDPRESS_SOURCE_WHERE } from '@shared/wordpress-sources';
import { SourceMark } from './components/SourceMark';
import { droppedProject, isFileDrag } from './lib/welcome-drop';
import { chosenIn, forgetHandedPath, takeHandedPaths } from './lib/folder-handoff';
import { Tooltip } from './components/Tooltip';
import { registerLinkOpener } from './lib/deep-links';
import { useBundledModel } from './lib/bundled-model';
import { useStartupChat, useStartupChoice } from './lib/use-startup-chat';
import { sendChoice, startupReadiness, startupTarget, startupTargetPhrase } from './lib/startup-model-picker';
import { localServerKey } from '@shared/local';
import { isImeComposing } from './lib/ime';
import { STARTUP_CHAT_TEXT_MAX } from '@shared/startup-chat';
import { useMediaMatch } from './lib/use-media-match';

/** The design finder (#5339) loads when it is first shown: the editor chat's look it shares is not Welcome's to load at launch. */
const StartupFinder = lazy(() => import('./components/StartupFinder').then((m) => ({ default: m.StartupFinder })));

export function BrandMark() {
  return (
    <div className="brand-mark" aria-hidden="true">
      <AppMark size={24} />
    </div>
  );
}

/** Whether the author hid Welcome's design finder: remembered on this computer, as a panel's open state is. */
const FINDER_HIDDEN = 'siteorigin.welcome.finderHidden';
const readFinderHidden = (): boolean => {
  try {
    return localStorage.getItem(FINDER_HIDDEN) === '1';
  } catch {
    return false;
  }
};
const writeFinderHidden = (hidden: boolean): void => {
  try {
    if (hidden) localStorage.setItem(FINDER_HIDDEN, '1');
    else localStorage.removeItem(FINDER_HIDDEN);
  } catch {
    // Storage refused: the choice holds for this window.
  }
};

/**
 * One click between the editor's light and dark Appearance, without opening Settings (#554). It shows the scheme the
 * editor is drawn in (System resolved to this computer's) and saves the other one as the Appearance; System stays a
 * choice in Settings. The editor redraws from the saved setting (lib/appearance.ts).
 */
export function AppearanceToggle({ disabled = false }: { disabled?: boolean }) {
  const scheme = useEditorScheme();
  const dark = scheme === 'dark';
  const toggle = async () => {
    try {
      const saved = await switchScheme();
      if (saved) setState({ settings: saved });
    } catch (e) {
      toast(`Could not change the appearance: ${errorText(e)}`, 'error');
    }
  };
  return (
    <Tooltip label={dark ? 'Switch to light' : 'Switch to dark'}>
      <button
        type="button"
        className="icon-btn appearance-toggle no-drag"
        role="switch"
        aria-checked={dark}
        aria-label="Dark appearance"
        disabled={disabled}
        onClick={() => void toggle()}
      >
        {dark ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
      </button>
    </Tooltip>
  );
}

function timeAgo(iso: string): string {
  const then = new Date(iso);
  const now = new Date();
  // Calendar days first, so a project opened late last night is "yesterday" this morning.
  const day = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const days = Math.round((day(now) - day(then)) / 86400000);
  if (days <= 0) {
    const minutes = Math.floor((now.getTime() - then.getTime()) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
    const hours = Math.floor(minutes / 60);
    return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  }
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  // The year only when it is not this one: a column of dates reads by day and month.
  return then.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(then.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' })
  });
}

/** A time standing on its own, as in the rows' date column: "Yesterday", "Just now". */
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** macOS's picker takes a folder or a file; Windows and Linux pickers take one or the other. */
const pickerTakesFolders = api.platform === 'darwin';
/** The menu accelerators of the rail's actions (src/main/app-menu.ts), shown beside them. */
const mac = api.platform === 'darwin';
const keys = {
  newProject: { label: mac ? '⇧⌘N' : 'Ctrl+Shift+N', aria: mac ? 'Shift+Meta+N' : 'Control+Shift+N' },
  open: { label: mac ? '⌘O' : 'Ctrl+O', aria: mac ? 'Meta+O' : 'Control+O' },
  settings: { label: mac ? '⌘,' : 'Ctrl+,', aria: mac ? 'Meta+,' : 'Control+,' }
};
/** Spelled-out keys (Windows and Linux) are set untracked so they share the title's line (Welcome.css). */
const keyWords = mac ? undefined : 'words';
/** What `opening` is while Start from a WordPress site's chooser is up. */
const WORDPRESS_CHOOSER = 'wordpress-dialog';
/** What `opening` is while Start from a website folder's chooser is up (#4562). */
const WEBSITE_CHOOSER = 'website-dialog';
/** Past three full rows at the widest window, a filter beats scanning. */
const FILTER_FROM = 8;
/** Projects listed after the latest (and the pinned) above the designs to start a new site from, before Show all. */
const RECENT_BEFORE_DESIGNS = 3;

/** Numbers the opens of a recent project straight from its card, so each knows whether the outline on show is its own. */
let directOpens = 0;

let measurer: CanvasRenderingContext2D | null | undefined;
/**
 * The longest form of a path whose rendered width in `font` fits `width` pixels. A segment that tells it from a
 * same-named project's path is kept while that fits, and given up (the folders nearest the project tell them apart
 * too) before the line has to clip. Where text cannot be measured, the character budget decides.
 */
function fitPath(path: string, others: string[], budget: number, width: number, font: string): string {
  if (measurer === undefined) measurer = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!measurer || width <= 0) return compactPath(path, others, budget);
  measurer.font = font;
  let best = path;
  for (const twins of others.length > 0 ? [others, []] : [[]]) {
    for (let max = path.length; max >= 0; max--) {
      best = compactPath(path, twins, max);
      if (measurer.measureText(best).width <= width) return best;
    }
  }
  return best;
}

/** A project's folder on one line, shortened at whole folders to fit the width the line has. */
function FolderLine({ path, others, budget }: { path: string; others: string[]; budget: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [text, setText] = useState(() => compactPath(path, others, budget));
  const key = others.join('\n');
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => setText(fitPath(path, others, budget, el.clientWidth, getComputedStyle(el).font));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `others` is read through `key`
  }, [path, key, budget]);
  return (
    <span ref={ref} className="path-line">
      {/* A path reads left to right, folder by folder, whichever way the editor reads (#4564). */}
      <bdi dir="ltr" aria-hidden="true">
        {text}
      </bdi>
    </span>
  );
}

export function Welcome({ covered = false }: { covered?: boolean }) {
  const { t, rich } = useI18n('welcome');
  const said = useI18n('app').t;
  // The catalogue's designs, to show (#5151), and whether some New ones haven't been shown in the Themes view yet (#5149):
  // its entry says so. Read as the projects are, never holding them up.
  const showcase = useWelcomeDesigns();
  const hasShowcase = showcase.designs.length > 0 || showcase.pending;
  // On a first run the pane's room sets the grid (useFirstRunLayout); with projects, three a row under them, four on a
  // large monitor.
  const wide = useWideWelcome();
  // Under projects, in the projects' column, three a row at any width: four there would be smaller than a laptop's. A
  // large monitor has the height for a second row, and so does a single project in a window a laptop's height or taller, so a returning page shows the catalogue's range as a first run's
  // does; a longer list, or a shorter window, keeps one row, whole, with the way to a blank site under it. On a laptop
  // the second row is a lone project's: each project row more would push the way to a blank site out of the window.
  const tall = useTallWelcome();
  const moreRows = (sparse: 'one' | 'few' | 'many' | null) => (wide || (tall && sparse === 'one') ? 6 : 3);
  // How many designs the catalogue has: null while the first answer of a fresh install is still to come.
  const knownDesigns = useKnownDesigns(showcase.designs.length, showcase.pending);
  const designCount = knownDesigns ?? showcase.designs.length;
  const knownThemes = useKnownThemes(showcase.designs, showcase.pending);
  const themesId = useId();
  const themesEntry = useRef<HTMLButtonElement>(null);
  // The design finder (#5339): a conversation with the AI about the site to build, which suggests designs to start from.
  // Offered once Settings are read, and only while AI features are on.
  const settings = useStore((s) => s.settings);
  const providers = useStore((s) => s.providers);
  const aiOn = !!settings && settings.ai.enabled !== false;
  const [bundled] = useBundledModel(aiOn);
  const editorModels = useEditorModels(aiOn);
  const offline = useOffline();
  const editorNote =
    editorModels && settings
      ? offlineEditorNote(editorModels, settings.ai.editorModel ?? null, editorModels.downloads && !offline, settings.ai.editorPrecision)
      : null;
  // A project an answer of the finder was asked to open (#6720), opened as its card is: set beside `open` below.
  // `current`: whether what asked for it still stands (its conversation not cleared), checked once main has answered.
  // `chosen`: the author's own click on a project the finder found, which no answer's open arriving after it overrides.
  const openFromFinder = useRef<(dir: string, current: () => boolean, chosen?: boolean) => void>(() => undefined);
  // The click on a found project still waiting on main, by its number, if any.
  const finderChosen = useRef<number | null>(null);
  // Whether the editor's outline covers Welcome now, for an open that waited on main.
  const coveredNow = useRef(covered);
  coveredNow.current = covered;
  // Each finder open waiting on main, by its number: any open begun since, or Welcome going, leaves it to nothing.
  const finderAsk = useRef(0);
  useEffect(() => () => void finderAsk.current++, []);
  const finderChat = useStartupChat((project, current) => openFromFinder.current(project.dir, current));
  const [finderChoice, setFinderChoice] = useStartupChoice();
  const finderTarget = settings ? startupTarget(finderChoice, settings.ai, bundled) : null;
  const finderReady = !!finderTarget && !!settings && startupReadiness(finderTarget, providers, bundled, settings.ai).kind === 'ready';
  const settingsSaving = useStore((s) => s.settingsSaving > 0);
  // The design finder is part of Welcome, not a panel summoned to it: a column at the window's right wherever there is room
  // for three, unless it was hidden, which is remembered. Hidden, or in a window too narrow for three columns, a strip at
  // the edge shows it again; in a narrow window it then lies over the pane until it is hidden.
  const [finderHidden, setFinderHidden] = useState(readFinderHidden);
  const [overlayOpen, setOverlayOpen] = useState(false);
  // A model chosen on a local server Settings have since moved from is no one's choice now: the default takes over.
  const finderServer = settings ? localServerKey(settings.ai.local.baseURL) : null;
  useEffect(() => {
    if (finderChoice && typeof finderChoice === 'object' && finderChoice.provider === 'local' && finderChoice.localServer !== finderServer)
      setFinderChoice(undefined);
  }, [finderChoice, finderServer, setFinderChoice]);
  // Too narrow for three columns, the finder lies over the pane when shown: the pane is out of reach until it is hidden.
  const narrow = useMediaMatch('(max-width: 1199.98px)');
  // Which of the finder's two forms the focus was last in: the finder itself or the strip that shows it. The window's
  // width can swap one for the other (narrowed past the column, widened back to it, or widened while it lay over the
  // pane and was hidden as a column), taking the focused control with it, and no focus event says so: this remembers
  // where it was. A native document listener, so it is handed the DOM's event.
  const focusIn = useRef<'finder' | 'strip' | null>(null);
  useEffect(() => {
    const note = (e: Event) => {
      const el = e.target instanceof Element ? e.target : null;
      focusIn.current = el?.closest('.welcome-finder') ? 'finder' : el?.closest('.welcome-finder-strip') ? 'strip' : null;
    };
    document.addEventListener('focusin', note);
    return () => document.removeEventListener('focusin', note);
  }, []);
  // AI features turned off take the finder and its strip away (main stops its run).
  const finderOpen = aiOn && (narrow ? overlayOpen : !finderHidden);
  const finderStrip = aiOn && (narrow || finderHidden);
  const finderOver = aiOn && narrow && overlayOpen;
  // A window narrowed or widened puts away an overlay: wide, the column is back as it was left; narrow, the pane stays in reach.
  // Focus that was in the form of the finder now gone goes to the one in its place: from the finder to the strip, and
  // from the strip to the finder back as a column. Focus anywhere else, or in a form still there, stays where it is.
  useEffect(() => {
    setOverlayOpen(false);
    const at = document.activeElement;
    if (at && at !== document.body) return;
    if (focusIn.current === 'finder') finderEntry.current?.focus();
    else if (focusIn.current === 'strip' && finderOpen) setFinderFocus((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the width moves it
  }, [narrow]);
  // The finder takes the focus as it mounts only for a request made since it was last put away: shown again by the
  // window's width, with the focus elsewhere, it never replays the request that opened it before.
  useEffect(() => {
    if (!finderOpen) setFinderFocus(0);
  }, [finderOpen]);
  const mainPane = useRef<HTMLElement>(null);
  // The window narrowed with the finder open and the focus in the pane, which is now out of reach: the finder takes it.
  useEffect(() => {
    if (!finderOver) return;
    const at = document.activeElement;
    if (!at || at === document.body || mainPane.current?.contains(at)) setFinderFocus((n) => n + 1);
  }, [finderOver]);
  // Counted up each time the finder should take the focus: opened by the author, or a message sent from the hero.
  const [finderFocus, setFinderFocus] = useState(0);
  const finderId = useId();
  const finderEntry = useRef<HTMLButtonElement>(null);
  // What showed the finder, which takes the focus back when it is hidden: the strip, or the hero's prompt (which steps
  // aside while the finder is shown, the conversation going on there, and is back once it is hidden), or the empty
  // gallery's Ask AI for designs (#6927), while it is still there.
  const finderFrom = useRef<'entry' | 'hero' | 'gallery'>('entry');
  const finderAsker = useRef<HTMLElement | null>(null);
  const [heroPrompt, setHeroPrompt] = useState('');
  const heroPromptBox = useRef<HTMLTextAreaElement>(null);
  const openFinder = (from: 'entry' | 'hero' | 'gallery') => {
    finderFrom.current = from;
    if (narrow) setOverlayOpen(true);
    else {
      setFinderHidden(false);
      writeFinderHidden(false);
    }
    setFinderFocus((n) => n + 1);
  };
  const closeFinder = () => {
    if (narrow) setOverlayOpen(false);
    else {
      setFinderHidden(true);
      writeFinderHidden(true);
    }
    const from = finderFrom.current;
    requestAnimationFrame(() => {
      const asker = from === 'gallery' && finderAsker.current?.isConnected ? finderAsker.current : null;
      (asker ?? ((from === 'hero' && heroPromptBox.current) || finderEntry.current))?.focus();
    });
  };
  /**
   * The words a gallery search found no design for (#6927), written into the finder's box for the author to send, or
   * not: nothing goes to a model until they do. A message already being written is kept, the request added after it.
   */
  const askForDesigns = (query: string) => {
    const request = `Suggest designs for my business. I searched for “${query}”.`.slice(0, STARTUP_CHAT_TEXT_MAX);
    const written = finderChat.draft.trim();
    const next = !written ? request : written.includes(request) ? finderChat.draft : `${written}\n\n${request}`;
    if (next.length <= STARTUP_CHAT_TEXT_MAX) finderChat.setDraft(next);
    else toast('Your message has no room for this request. Shorten it, then ask again.', 'info');
    finderAsker.current = document.activeElement as HTMLElement | null;
    openFinder('gallery');
  };
  /** First run: the hero's prompt starts the conversation, which carries on in the finder. */
  const sendHeroPrompt = () => {
    const text = heroPrompt.trim();
    if (!text || !finderTarget || !finderReady || finderChat.sending || finderChat.view.active || settingsSaving || opening) return;
    setHeroPrompt('');
    openFinder('hero');
    void finderChat.send(text, sendChoice(finderChoice, finderTarget));
  };
  // Which of Welcome's places the pane shows: Themes while the store says it is open (the rail's Browse themes, Browse, a
  // design's card or recommendation, the menu's Browse Themes), else Home.
  const designsOpen = useStore((s) => s.themesOpen);
  const designsOpener = useStore((s) => s.themesOpener);
  const designsDesign = useStore((s) => s.themesDesign);
  const designsAfter = useStore((s) => s.themesAfter);
  // Counted up when Browse themes is chosen while Themes is on show, which brings a preview back to the gallery.
  const [designsRun, setDesignsRun] = useState(0);
  // Where a design's preview was opened from. From Home (a card, a recommendation beside Home) it is a look at something on
  // Home: Home stays selected in the rail, and Back goes there. Given while Themes is on show (a recommendation beside the
  // gallery) the view opens it in place, and Back goes to the gallery.
  const [designsFromHome, setDesignsFromHome] = useState(false);
  const designsSeen = useRef({ design: designsDesign, open: designsOpen });
  if (designsSeen.current.design !== designsDesign || designsSeen.current.open !== designsOpen) {
    const was = designsSeen.current;
    designsSeen.current = { design: designsDesign, open: designsOpen };
    if (!designsOpen) {
      if (designsFromHome) setDesignsFromHome(false);
    } else if (designsDesign && designsDesign !== was.design && !was.open) setDesignsFromHome(true);
  }
  // The pane changing place under the finder's overlay (the rail, a recommendation's Preview, the menu): the overlay gives
  // way, so what was chosen is in view and in reach.
  useEffect(() => {
    if (narrow) setOverlayOpen(false);
  }, [designsOpen, designsDesign, narrow]);
  const homeEntry = useRef<HTMLButtonElement>(null);
  // Browse themes, from the rail or the menu: the gallery, a preview giving way to it as it was left.
  const browseThemes = (opener: HTMLElement | null) => {
    setOverlayOpen(false);
    setDesignsFromHome(false);
    if (useStore.getState().themesOpen) setDesignsRun((n) => n + 1);
    setState({ themesOpen: true, themesOpener: opener, themesDesign: null, themesAfter: null });
  };
  const browseThemesRef = useRef(browseThemes);
  browseThemesRef.current = browseThemes;
  // The Home control a preview was opened from, found again by what it opens (a card by its design, the way to a blank
  // site by `data-home-return`): Home is drawn afresh as the view closes, so Back Home puts the focus on its new copy,
  // where it was. One opened from beside it (a recommendation's Preview in the finder, which stays) gets it back on its
  // own button.
  const homeCard = useRef<string | null>(null);
  const homeOpener = useRef<HTMLElement | null>(null);
  if (designsFromHome && designsOpener) {
    const { design, homeReturn } = designsOpener.dataset;
    homeCard.current = design
      ? `.welcome-design[data-design="${CSS.escape(design)}"]`
      : homeReturn
        ? `[data-home-return="${CSS.escape(homeReturn)}"]`
        : null;
    homeOpener.current = designsOpener;
  }
  // Themes is Welcome's own place: a project opening from Welcome leaves it, so it never comes up over the editor that follows.
  useEffect(() => () => void (useStore.getState().themesOpen && closeThemes()), []);
  // Back Home with focus nowhere: the card the preview was opened from takes it, or else the rail's Home.
  const designsWasOpen = useRef(designsOpen);
  useEffect(() => {
    const closed = designsWasOpen.current && !designsOpen;
    designsWasOpen.current = designsOpen;
    if (!closed || covered) return;
    const frame = requestAnimationFrame(() => {
      const at = document.activeElement;
      // Not when a project made from the view took the focus where it led (claimDialogFocus).
      const card = homeCard.current;
      const opener = homeOpener.current;
      homeCard.current = null;
      homeOpener.current = null;
      if ((!at || at === document.body) && openDialogs.length === 0 && !dialogFocusClaimed() && !openingRef.current) {
        const from = card ? document.querySelector<HTMLElement>(card) : opener?.isConnected ? opener : null;
        (from ?? homeEntry.current)?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [designsOpen, covered]);
  // null until the first load, so returning users never see a flash of the first-run screen. The list asked for at
  // launch shows in the first render when it has come by then (taken once Welcome is on screen).
  const [recents, setRecents] = useState<RecentProject[] | null>(() => peekEarlyRecents()?.settled ?? null);
  // New designs the Themes view hasn't shown yet (#5149). Nothing is new to someone who has never looked: a first run
  // shows no New on Browse themes.
  const unseenDesigns = showcase.unseen && !!recents?.length;
  // The first time Welcome lists its recent projects in this page (src/shared/perf.ts).
  useEffect(() => {
    if (recents !== null) perfMarkOnce('launch.recentsShown', { count: recents.length });
  }, [recents]);
  // What unpacking a ZIP file left when the app was stopped part way (#6451), and whether the dialog on it is open.
  const [interrupted, loadInterrupted] = useInterruptedUnpacks();
  const [interruptedOpen, setInterruptedOpen] = useState(false);
  const [interruptedBusy, setInterruptedBusy] = useState<string | null>(null);
  const closeInterrupted = useCallback(() => setInterruptedOpen(false), []);
  const refusedPacks = useStore((st) => st.packs.refused);
  const devThemeDirs = useStore((st) => st.packs.devDirs);
  // New project, open; `wordpress`: started from a WordPress site (#3698), whose import review the project opens on;
  // `design`: a design the finder recommends (#5340), on naming the site.
  // Each request is a dialog of its own (`seq`): one that replaces another open one never takes over its name or design.
  const [creating, setCreating] = useState<{
    wordpress?: WordPressStart;
    website?: WebsiteStart;
    design?: ChosenDesign;
    platform?: ImportPlatformId;
    seq: number;
  } | null>(null);
  const creatingSeq = useRef(0);
  const openCreating = (start: {
    wordpress?: WordPressStart;
    website?: WebsiteStart;
    design?: ChosenDesign;
    platform?: ImportPlatformId;
  }) => setCreating({ ...start, seq: ++creatingSeq.current });
  // The projects and websites found in a folder dropped here, handed to the app or chosen (#4563), to choose one from.
  const [picking, setPicking] = useState<SiteDiscovery | null>(null);
  // A project to trust before it opens, with the missing entry it was chosen for (Find folder…), if any.
  const [trust, setTrust] = useState<(TrustRequest & { replaces?: string; separately?: string }) | null>(null);
  // Another project than the one Find folder… looked for (#6371), and the page a link asked for, if any.
  const [different, setDifferent] = useState<(DifferentProject & { page?: string }) | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  // A project folder or ZIP file being dragged over the window, which a drop opens (#2406).
  const [dropping, setDropping] = useState(false);
  const [filter, setFilter] = useState('');
  const [allProjects, setAllProjects] = useState(false);
  const filterInput = useRef<HTMLInputElement>(null);
  const filterSeen = useRef(false);
  const sparse = useRef<'one' | 'few' | 'many' | null>(null);
  const [brokenIcons, setBrokenIcons] = useState<ReadonlySet<string>>(() => new Set());
  // The newest project's site as it was last left, for its card (#1766); read again with the list. A picture that
  // cannot be drawn gives way to the plain page its card shows when none is kept.
  const lead = recents?.[0] && !recents[0].missing ? recents[0].dir : null;
  const picture = useRecentPicture(lead, recents);
  const [brokenPicture, setBrokenPicture] = useState<string | null>(null);
  // While the filter has focus, the result Enter would open is marked.
  const [filterFocused, setFilterFocused] = useState(false);
  // Times such as "just now" are drawn again each minute, and when the window comes back, so they never go stale.
  // Coming back also reads the list again (#809): a folder moved or renamed meanwhile shows as not found, with Find folder…
  const [, setClock] = useState(0);
  useEffect(() => {
    const tick = () => setClock(Date.now());
    const back = () => {
      tick();
      // An open on its way reads the list once it is done.
      if (!openingRef.current) refresh();
    };
    const timer = window.setInterval(tick, 60000);
    window.addEventListener('focus', back);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', back);
    };
  }, []);
  const results = useRef<HTMLDivElement>(null);
  // The recent project the pointer or keyboard focus has come to rest on, whose preview starts before it is opened (#1767).
  const intent = useRef<RecentPreviewIntent | null>(null);
  useEffect(() => {
    const reading = new RecentPreviewIntent(
      (dir) =>
        void Promise.resolve()
          .then(() => api.projects.warm(dir))
          .catch(() => undefined)
    );
    intent.current = reading;
    // Another app brought forward with the pointer left on a card: Welcome is left, whatever the pointer says.
    const away = () => reading.leave();
    window.addEventListener('blur', away);
    return () => {
      window.removeEventListener('blur', away);
      reading.dispose();
      if (intent.current === reading) intent.current = null;
    };
  }, []);
  // Set when a filter is cleared, so the status line can say the whole list is back.
  const [cleared, setCleared] = useState(false);
  const openingRef = useRef(false);
  // The guide to every other platform's ways in (#5458), and the row that opens it, which focus goes back to. Opened
  // from Studio Help (#5812), it opens at a platform, focus going back to what opened Help.
  const [guide, setGuide] = useState<false | { opener?: HTMLElement | null; platform?: ImportPlatformId }>(false);
  const guideOpener = useRef<HTMLButtonElement>(null);
  // Studio Help over Welcome (#5812): a section about starting from WordPress opens the guide at it, in Help's place,
  // while no project is on its way.
  const [helpHere] = useState<HelpHere>(() => ({
    surface: 'welcome',
    openWelcomeGuide: (platform, opener) => {
      if (openingRef.current) return false;
      setState({ modal: null });
      setGuide({ opener, platform });
      return true;
    }
  }));
  // What started an open: it is disabled meanwhile, so focus comes back to it when nothing else has taken over.
  const returnFocus = useRef<HTMLElement | null>(null);
  // The card to move to once a removed one has gone ('' when none are left: the first-run button).
  const focusAfterRemove = useRef<string | null>(null);
  // The card whose Pin was just pressed: it moves to the other group, so its button is found again there.
  const focusAfterPin = useRef<string | null>(null);
  // Readings of the list are numbered: one that comes back after a newer one was shown is dropped.
  const reads = useRef(0);
  const shownRead = useRef(0);
  // Once, when the first-run button first appears: a later render must not pull focus back from wherever it went.
  const heroFocused = useRef(false);
  const focusHero = useCallback((el: HTMLElement | null) => {
    if (!el || heroFocused.current) return;
    heroFocused.current = true;
    // A button with its ring, as any focus is: someone at the keyboard sees where Enter goes before pressing it. With
    // designs on show it is the heading, which draws no ring, so nothing outshouts the designs, and Tab goes on to them.
    if ((!document.activeElement || document.activeElement === document.body) && openDialogs.length === 0) el.focus();
  }, []);
  // The reading a Remove or Pin's focus waits for: one started before it (when the window came back, say) shows the old
  // list, and must leave the focus target for the list the change makes. Infinity while the change is being saved.
  const focusRead = useRef(0);
  const modal = useStore((s) => s.modal);
  // While a project opens (from its card at once, otherwise once it has arrived) the editor's outline stands in for
  // Welcome (App), which says so for screen readers. Welcome stays mounted under it, so a trust prompt or a failure
  // brings it back as it was, focus included.
  const openingRecent = recents?.find((r) => r.dir === opening);
  const openingNote = covered
    ? ''
    : openingRecent
      ? said(openingRecent.missing ? 'opening.finding' : 'opening.named', { name: openingRecent.name })
      : opening && opening !== WORDPRESS_CHOOSER && opening !== WEBSITE_CHOOSER
        ? said('opening.unnamed')
        : '';
  const refresh = (early: EarlyRecents | null = null) => {
    const read = ++reads.current;
    void loadInterrupted();
    // Returned, so a change can say which reading shows it. The first, at launch, was asked for before Welcome mounted:
    // if that failed, the list is read again now, as it was before there was one.
    void (early ? early.list.catch(() => api.projects.recents()) : api.projects.recents()).then((list) => {
      if (read < shownRead.current) return;
      shownRead.current = read;
      setRecents(list);
    });
    return read;
  };
  // A project restored from a saved version once the editor that asked was closed for it (#3837) opens from here.
  const repairedOpen = useStore((s) => s.repairedOpen);
  useEffect(() => {
    if (repairedOpen === null) return;
    setState({ repairedOpen: null });
    void open(repairedOpen.dir, repairedOpen.retry);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repairedOpen]);

  // File → Open Recent's handler (below), read through a ref so the menu's listener, added once, sees the list as it is now.
  const openRecent = useRef<(dir: string) => void>(() => undefined);
  const openDropped = useRef<(dir: string) => boolean>(() => false);
  useEffect(() => takeHandedPaths((dir) => openDropped.current(dir)), []);
  useEffect(() => {
    refresh(takeEarlyRecents());
    const onCmd = (e: Event) => {
      if (openDialogs.length) return;
      const cmd = (e as CustomEvent).detail;
      // File → Open Recent (#4146): as the project's card here would.
      const recentDir = openRecentDir(cmd);
      if (recentDir !== null) openRecent.current(recentDir);
      // A project on its way may still ask for trust: a New project form or Settings must not be underneath that.
      if (cmd === 'new-project' && !openingRef.current) {
        perfMark('newProject.requested', { from: 'menu' });
        openCreating({});
      }
      // The Themes view (#5145), over Welcome.
      if (cmd === 'browse-themes' && !openingRef.current) browseThemesRef.current(null);
      if (cmd === 'start-from-wordpress' && !openingRef.current) void startFrom(WORDPRESS_CHOOSER);
      if (cmd === 'start-from-website-folder' && !openingRef.current) void startFrom(WEBSITE_CHOOSER);
      if (cmd === 'open-project') void open();
      if (cmd === 'open-project-folder') void open(undefined, { folder: true });
      if (cmd === 'join-live' && !openingRef.current) setState({ joinOpen: true });
      if (cmd === 'settings' && !openingRef.current) setState({ modal: { kind: 'settings' } });
      if (cmd === 'keyboard-shortcuts' && !openingRef.current) setState({ modal: KEYBOARD_SHORTCUTS });
      if (cmd === 'studio-help' && !openingRef.current) setState({ modal: { kind: 'help' } });
    };
    window.addEventListener('builder-command', onCmd);
    // Cmd/Ctrl+N is free on Welcome (there is no page to add), so it starts a project here as the menu's Shift+N does.
    // Cmd/Ctrl+/ opens the keyboard shortcuts reference, as Help → Keyboard Shortcuts names it (#4154): that item shows
    // the key without taking it, so Welcome hears it here as the editor does (with Shift too, where / takes it).
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey) return;
      if (!(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
      const reference = e.key === '/';
      if (!reference && (e.shiftKey || e.key.toLowerCase() !== 'n')) return;
      if (openDialogs.length || openingRef.current) return;
      e.preventDefault();
      if (reference) return void setState({ modal: KEYBOARD_SHORTCUTS });
      perfMark('newProject.requested', { from: 'shortcut' });
      openCreating({});
    };
    window.addEventListener('keydown', onKey);
    // A confirmed siteorigin:// link's folder opens here as Open project opens one (#4578), its page carried through.
    const offLinks = registerLinkOpener({
      busy: () => openingRef.current,
      open: (dir, page) => void open(dir, page ? { page } : undefined)
    });
    // A File menu command chosen while there was no window (macOS) is sent now that Welcome can act on it.
    api.menuReady();
    perfMarkOnce('launch.firstInteractive');
    return () => {
      window.removeEventListener('builder-command', onCmd);
      window.removeEventListener('keydown', onKey);
      offLinks();
    };
  }, []);

  // Why a damaged project was not opened is said in a dialog: focus goes back once that has gone too.
  const damagedShown = useStore((s) => !!s.damagedProject);
  useEffect(() => {
    if (opening || trust || different || covered || damagedShown) return;
    const back = returnFocus.current;
    returnFocus.current = null;
    if (back?.isConnected && (!document.activeElement || document.activeElement === document.body)) back.focus();
  }, [opening, trust, different, covered, damagedShown]);
  useEffect(() => {
    const next = focusAfterRemove.current;
    if (next === null || recents === null || shownRead.current < focusRead.current) return;
    focusAfterRemove.current = null;
    // Only once the removed card has taken focus with it: never from wherever the author went meanwhile.
    if (document.activeElement && document.activeElement !== document.body) return;
    // No card left to move to: where a first run starts, or the filter when it has hidden the rest.
    (cardOf(next) ?? filterInput.current ?? document.querySelector<HTMLElement>('.empty-state [data-hero-focus]'))?.focus();
  }, [recents]);
  useEffect(() => {
    const moved = focusAfterPin.current;
    if (moved === null || recents === null || shownRead.current < focusRead.current) return;
    focusAfterPin.current = null;
    // Its card is drawn anew in the other group: focus follows it there, unless the author has moved on meanwhile. A
    // card that went behind Show all (unpinned past the few shown above the designs) leaves focus on Show all.
    if (!document.activeElement || document.activeElement === document.body)
      (cardOf(moved)?.parentElement?.querySelector<HTMLElement>('.pin') ?? document.querySelector<HTMLElement>('.recent-more'))?.focus();
  }, [recents]);

  // `recent`: chosen from Open Recent (#4146), so a listed folder found to have gone is looked for with Find folder….
  // `separately`: another project than the missing entry's, by its ID, which the author chose to open all the same (#6371).
  const open = async (
    dir?: string,
    opts?: { folder?: boolean; replaces?: string; separately?: string; dropped?: boolean; recent?: boolean; page?: string }
  ) => {
    // One open at a time: a second request must not clear the busy state of the first, or race it in the main process.
    // The disabled buttons show it; this also stops the Open project menu command, which no button state reaches.
    if (openingRef.current) return;
    openingRef.current = true;
    // A finder open still waiting on main is this one, or gives way to it.
    finderAsk.current++;
    // A project or folder named now takes the place of one the system handed over that has waited (lib/folder-handoff);
    // one chosen in a chooser does once it is chosen, so a chooser cancelled leaves the handed one to open.
    if (dir !== undefined) forgetHandedPath();
    perfMark('open.requested', { chosen: dir === undefined ? 'dialog' : 'path' });
    // Nothing a closed project left is given back from here on: this open may need it (lib/release-memory.ts).
    memoryRelease.forgone();
    // A preview started for the project pointed at is this open's to take (or stop, for any other): nothing more is sent.
    intent.current?.opening();
    // The editor's code loads while the main process opens the project, so it is here when the project is.
    void loadEditor().catch(() => undefined);
    // Asked for again from the dialog that said it was another project (#6371), which is going: focus still goes back to
    // what began the search.
    const from = document.activeElement;
    if (!returnFocus.current || !from?.closest('.modal'))
      returnFocus.current = from instanceof HTMLElement && from !== document.body ? from : null;
    setOpening(dir ?? opts?.replaces ?? (opts?.folder ? 'folder-dialog' : 'dialog'));
    // A recent project opened from its card goes straight to the editor's outline, in this same frame. An open that
    // starts with a chooser (Open project…, a folder, Find folder…) keeps Welcome until a project arrives.
    const byName = dir !== undefined && !opts?.folder && opts?.replaces === undefined && !opts?.dropped;
    const recent = byName ? recents?.find((r) => r.dir === dir && !r.missing) : undefined;
    const direct = recent ? { id: ++directOpens, name: recent.name } : null;
    // Drawn at the project's own panels and page, as its saved workspace has them (or the defaults, never the last
    // project's), so its arrival moves nothing (#1758).
    if (recent && direct) setState({ openingProject: direct, openingSince: performance.now(), ...restoreLayout(recent.layout ?? {}) });
    // Its page as it last rendered is fetched and decoded while it opens, to be shown in the editor's first frame if the
    // project is still as it was (#1766).
    if (recent) prefetchKeptPage(recent.dir);
    // Opened: the outline stays until the project's snapshot takes its place (App), whichever of the two arrives first.
    let opened = false;
    // Open Recent's folder had gone: looked for once this open has ended.
    let findInstead: string | null = null;
    try {
      // A missing entry's Find folder…: the main process drops the entry once the same project has opened (#217),
      // after the trust prompt when there is one, so a cancel or another project keeps it.
      // Nothing is opened before the themes are in, or at all when there are none (the page then says so).
      await whenThemesReady();
      // Restored from a saved version (#3837), or a project beside the folder chosen, it opens as this did: for the same
      // missing entry if any, at the page a link asked for if any.
      const retried =
        opts?.replaces === undefined && opts?.page === undefined
          ? undefined
          : { replaces: opts.replaces, separately: opts.separately, page: opts.page };
      const sayDamaged = damagedReply(undefined, (d) => void open(d, retried), retried);
      const r = await api.projects.open(dir, opts);
      if (dir === undefined && chosenIn(r)) forgetHandedPath();
      opened = r.ok && !r.needsTrust;
      if (r.needsTrust) setTrust({ ...r.needsTrust, replaces: opts?.replaces, separately: opts?.separately });
      // Another project than the one Find folder… looked for (#6371): said before anything of it opens.
      else if (!r.ok && r.different) setDifferent({ ...r.different, page: opts?.page });
      // A WordPress site dropped here starts a new project from it (#3698).
      else if (!r.ok && r.wordpress) openCreating({ wordpress: r.wordpress });
      // So does a plain website's folder (#4562).
      else if (!r.ok && r.website) openCreating({ website: r.website });
      // A folder holding projects or websites further down offers them to choose from (#4563).
      else if (!r.ok && r.sites) setPicking(r.sites);
      else if (!r.ok && r.damaged) sayDamaged(r.damaged);
      else if (!r.ok && r.missing && dir !== undefined) findInstead = dir;
      // A folder beside a project offers that project (#1433), still for the missing entry it was chosen for, if any.
      else if (!r.ok && r.message)
        toast(
          r.message,
          'error',
          nearbyOffer(r.nearby, (d) => void open(d, retried))
        );
    } catch (e) {
      // Whatever went wrong, the author sees it and can choose another project straight away.
      toast(`Could not open the project: ${errorText(e)}`, 'error');
    } finally {
      // Refused, waiting on trust, or failed: Welcome comes back in the same frame as the prompt or the notice. Only
      // this open's own outline: one that has since been taken over by the project, or closed, is left alone.
      if (direct && !opened && getState().openingProject?.id === direct.id) setState({ openingProject: null, openingSince: null });
      if (recent && !opened) releaseKeptPage();
      openingRef.current = false;
      setOpening(null);
      intent.current?.resume();
      refresh();
    }
    if (findInstead !== null) void open(undefined, { folder: true, replaces: findInstead });
  };

  // File → Open Recent's project (#4146), opened as its card would. Whether its folder is still there is asked again
  // rather than taken from the cards, which may be older than the menu: a missing one is looked for by Find folder… (#217).
  openRecent.current = (dir: string) => void open(dir, { recent: true });
  // A recent project the finder found and was asked to open, or one of its matches chosen there (#6720), opened as its
  // card is, unless another open, a dialog or the editor's outline is in the way.
  openFromFinder.current = (dir: string, current: () => boolean, chosen = false) => {
    if (openingRef.current || covered || openDialogs.length) return;
    // The author's click waiting on main goes first: an answer that asks to open something else after it gives way.
    if (!chosen && finderChosen.current !== null && finderChosen.current === finderAsk.current) return;
    const ask = ++finderAsk.current;
    finderChosen.current = chosen ? ask : null;
    const stands = () => ask === finderAsk.current && current();
    // Only a project the list holds now, its folder answering: asked of main as it is now (the cards may be older, or
    // still loading), so one removed since the answer, or whose folder has gone or stopped answering, is said to be so
    // rather than opened from an old answer (or looked for with a chooser nobody asked for).
    void Promise.resolve()
      .then(() => api.projects.recentChoices())
      .then(
        (choices) => {
          if (finderChosen.current === ask) finderChosen.current = null;
          if (!stands()) return;
          const listed = choices.find((r) => r.dir === dir);
          if (!listed || listed.missing) return toast(t('finder.projects.unavailable'), 'error');
          if (openingRef.current || coveredNow.current || openDialogs.length) return;
          void open(dir);
        },
        (e: unknown) => {
          if (finderChosen.current === ask) finderChosen.current = null;
          if (stands()) toast(`Could not open the project: ${errorText(e)}`, 'error');
        }
      );
  };
  // A folder or file the system handed to the app (#4563), opened as one dropped here is, once nothing is in the way.
  openDropped.current = (dir: string) => {
    if (openingRef.current || covered || openDialogs.length) return false;
    void open(dir, { dropped: true });
    return true;
  };

  const filtering = filter.trim().toLowerCase();
  // The project to come back to: the newest, in the full, unfiltered list (a missing one too, with its Find folder),
  // pinned or not. It leads the list on its own, so the first thing on the screen answers "what was I working on".
  const latestProject = recents && !filtering ? recents[0] : undefined;
  const latest = latestProject?.dir ?? null;
  // Then the pinned projects above the rest (#259), each once; `shown` is every card in the order on screen.
  const groups = recents ? recentGroups(latest ? recents.filter((r) => r.dir !== latest) : recents, filtering) : null;
  // Under the latest and the pinned, the first few others, with the rest a click away, while designs follow the list: a
  // long list never pushes the way to start a new site out of the window. A search covers every project.
  const designsFollow = !filtering && (showcase.designs.length > 0 || showcase.pending);
  // Pinned first, then the rest, the few counting both, so pinning projects never pushes the designs down either.
  const collapsible = !!groups && designsFollow && groups.pinned.length + groups.recent.length > RECENT_BEFORE_DESIGNS;
  const collapsed = collapsible && !allProjects;
  const pinned = groups && collapsed ? groups.pinned.slice(0, RECENT_BEFORE_DESIGNS) : groups?.pinned;
  const others = groups && collapsed ? groups.recent.slice(0, Math.max(0, RECENT_BEFORE_DESIGNS - groups.pinned.length)) : groups?.recent;
  const shown = groups && pinned && others ? [...(latestProject ? [latestProject] : []), ...pinned, ...others] : null;
  // A short list is set in a narrower column, in the upper third of the pane rather than along its top edge, and one
  // project narrower still. Decided on the first reading for the whole visit, so removing a project never moves the rest.
  if (recents && recents.length > 0 && sparse.current === null)
    sparse.current = recents.length === 1 ? 'one' : recents.length <= 3 ? 'few' : 'many';
  // Once shown, the filter stays for this visit while there are projects, so removing one can never take away the
  // field that has focus or leave a list filtered with no way to clear it.
  if (recents && recents.length > FILTER_FROM) filterSeen.current = true;
  const showFilter = !!recents && recents.length > 0 && (filterSeen.current || filter !== '');
  // Measured afresh each time Home comes back: Themes takes Home's place in the pane, and the hero with it.
  const firstRunGrid = useFirstRunLayout(recents?.length === 0 && hasShowcase && !designsOpen, knownDesigns);
  const firstRunMax = firstRunGrid.cols * firstRunGrid.rows;
  // The whole catalogue in one row (a few designs): set as one composition in the pane's height, not held to its top
  // over an empty band where more rows would have gone.
  const firstRunWhole = knownDesigns !== null && firstRunGrid.rows === 1 && knownDesigns <= firstRunGrid.cols;
  const clearFilter = () => {
    setFilter('');
    setCleared(true);
    filterInput.current?.focus();
  };
  const labels = recents ? whereLabels(recents) : new Map<string, string>();
  // With matches, it also says what Enter would do from the field, as the ↵ on the first result shows it.
  const first = filtering ? shown?.[0] : undefined;
  const firstTwin = !!first && (recents ?? []).some((x) => x !== first && x.name === first.name);
  const enterNote = first
    ? ` ${t(first.missing ? 'recents.statusEnterFinds' : 'recents.statusEnterOpens', {
        name: `${first.name}${firstTwin ? ` (${labels.get(first.dir) ?? first.dir})` : ''}`
      })}`
    : '';
  const filterNote = filtering
    ? shown?.length === 0
      ? t('recents.statusNone')
      : t('recents.statusMatches', { count: shown?.length ?? 0 }) + enterNote
    : cleared && recents
      ? t('recents.statusAll', { count: recents.length })
      : '';
  // A card filtered out or removed under a pointer that has not moved is left, as if the pointer had moved off it.
  const warmable =
    shown
      ?.filter((r) => !r.missing)
      .map((r) => r.dir)
      .join('\0') ?? '';
  useEffect(() => {
    intent.current?.shown(new Set(warmable ? warmable.split('\0') : []));
  }, [warmable]);
  // A new query starts the results from the top, so the best matches (and, once cleared, the newest project) are in view.
  useEffect(() => {
    results.current?.scrollTo({ top: 0 });
  }, [filtering]);
  // The project of the card an event is on, when its preview may start: a listed folder, not a missing one, not disabled.
  const warmCard = (target: EventTarget | null): string | null => {
    const card = target instanceof Element ? target.closest<HTMLButtonElement>('.recent-card') : null;
    return card && !card.disabled ? (card.dataset.warm ?? null) : null;
  };
  // Chromium sends pointermove as the list reappears under the mouse on close, which would restart
  // the preview we just stopped. A real move also sends mousemove, even when the first delta is zero.
  const pointAt = (e: MouseEvent<HTMLElement>) => {
    const event = e.nativeEvent as UIEvent & { sourceCapabilities?: { firesTouchEvents: boolean } | null };
    // Neither the mouse events synthesized for a tap nor a drag indicate a resting pointer.
    if (event.sourceCapabilities?.firesTouchEvents || e.buttons !== 0) return;
    intent.current?.pointer(warmCard(e.target), e.clientX, e.clientY);
  };
  // Only focus the keyboard brought: a click's focus comes with the click itself.
  const focusOn = (e: FocusEvent<HTMLElement>) =>
    intent.current?.focus(e.target instanceof HTMLElement && e.target.matches(':focus-visible') ? warmCard(e.target) : null);
  const focusOff = (e: FocusEvent<HTMLElement>) => {
    if (!warmCard(e.relatedTarget)) intent.current?.focus(null);
  };
  const moveBetweenCards = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const target = e.target as HTMLElement;
    if (!target.classList.contains('recent-card')) return;
    const cards = [...(results.current?.querySelectorAll<HTMLElement>('.recent-card') ?? [])];
    const at = cards.indexOf(target);
    const next = e.key === 'ArrowDown' ? cards[at + 1] : at === 0 ? filterInput.current : cards[at - 1];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };
  const removeProject = async (r: RecentProject) => {
    if (!recents || !shown) return;
    // Where focus goes is settled now, so a Pin pressed while this is saved takes over from it: the latest of a
    // Remove or a Pin says where focus goes.
    const rest = shown.filter((x) => x.dir !== r.dir);
    const at = shown.indexOf(r);
    focusAfterPin.current = null;
    focusAfterRemove.current = (rest[at] ?? rest[at - 1])?.dir ?? '';
    focusRead.current = Infinity;
    try {
      await api.projects.removeRecent(r.dir);
    } finally {
      focusRead.current = refresh();
    }
    setCleared(false);
    toast(r.missing ? t('recents.removedMissing', { name: r.name }) : t('recents.removed', { name: r.name }));
  };
  // An entry removed from the dialog about a damaged project (#2151): the list is read again, and focus moves on as it
  // does from the card's own Remove.
  const removedRecent = useStore((s) => s.removedRecent);
  const removedBefore = useRef(removedRecent);
  useEffect(() => {
    if (!removedRecent || removedRecent === removedBefore.current) return;
    removedBefore.current = removedRecent;
    const at = shown?.findIndex((x) => x.dir === removedRecent.dir) ?? -1;
    const rest = shown?.filter((x) => x.dir !== removedRecent.dir) ?? [];
    focusAfterPin.current = null;
    focusAfterRemove.current = (rest[at] ?? rest[at - 1])?.dir ?? '';
    focusRead.current = refresh();
  }, [removedRecent]); // eslint-disable-line react-hooks/exhaustive-deps
  const pinProject = async (r: RecentProject) => {
    const pinned = r.pinned !== true;
    focusAfterRemove.current = null;
    focusAfterPin.current = r.dir;
    focusRead.current = Infinity;
    try {
      // A project removed meanwhile is not on the list to pin.
      if (await api.projects.pinRecent(r.dir, pinned))
        toast(pinned ? t('recents.pinnedToast', { name: r.name }) : t('recents.unpinnedToast', { name: r.name }));
    } catch (e) {
      toast(t(pinned ? 'recents.pinFailed' : 'recents.unpinFailed', { name: r.name, error: errorText(e) }), 'error');
    } finally {
      focusRead.current = refresh();
    }
  };

  /**
   * One project's card, with its Pin and Remove buttons, in whichever group it is shown. The newest project's card
   * (`latest`) is the larger one that leads the list; every other card is a row of the list's one column.
   */
  const card = (r: RecentProject) => {
    const busy = opening === r.dir;
    const isLatest = r.dir === latest;
    const twins = (recents ?? []).filter((x) => x !== r && x.name === r.name).map((x) => labels.get(x.dir) ?? x.dir);
    const twin = twins.length > 0;
    const where = labels.get(r.dir) ?? r.dir;
    // The description is said as the card's description, not as part of its name, which stays short.
    const descId = r.description ? `recent-desc-${(recents ?? []).indexOf(r)}` : undefined;
    // What waits in the project as it was last left (#5310): edits not published yet, tasks to do, notes open.
    const status = r.missing ? [] : recentStatus(r);
    const statusId = status.length ? `recent-status-${(recents ?? []).indexOf(r)}` : undefined;
    const when = timeAgo(r.openedAt);
    // An icon file that cannot be drawn (cut short, say) gives way to the initials, never a broken image.
    const icon = r.icon && !r.missing && !brokenIcons.has(r.dir) ? r.icon : undefined;
    // The picture of the newest project's site, when one is kept and can be drawn. Whatever frame it was kept from (a
    // desktop's, a tablet's, a phone's), it fills the card's picture place from its top, as the designs' pictures do.
    const shot = isLatest && !r.missing && picture.state === 'shown' && brokenPicture !== picture.url ? picture.url : undefined;
    // Known to have no picture (none kept, or the folder gone): a small tile, kept while the project opens too.
    const noPicture = !shot && (r.missing || picture.state !== 'pending');
    // The result Enter in the filter opens: the first one shown.
    const enterTarget = !!filtering && filterFocused && !opening && shown?.[0]?.dir === r.dir;
    return (
      <li
        key={r.dir}
        className={`recent-item${r.missing ? ' missing' : ''}${isLatest ? ' latest' : ''}${icon ? ' has-icon' : ''}${enterTarget ? ' enter-target' : ''}`}
      >
        {/* A missing project's card finds it: the picker opens, and the same project found elsewhere takes over this entry (#217). */}
        <Tooltip label={r.name} state={r.description ? `${r.description}, in ${ltrText(r.dir)}` : ltrText(r.dir)} side="top">
          <button
            className="recent-card"
            data-dir={r.dir}
            data-warm={r.missing ? undefined : r.dir}
            disabled={!!opening}
            aria-busy={busy || undefined}
            aria-describedby={[descId, statusId].filter(Boolean).join(' ') || undefined}
            onClick={() => void (r.missing ? open(undefined, { folder: true, replaces: r.dir }) : open(r.dir))}
          >
            {isLatest ? (
              // The newest project leads with its site: the first screen of its first page as it was last left. With no
              // picture kept the place shows the site's icon, or its initials, as the rows under it do, so a project keeps
              // its look as it moves into the lead; a folder that has gone shows as one. The place is kept the same size
              // throughout, and stays empty while the picture is asked for, so nothing moves as it arrives.
              <span
                // Known to have no picture: a small tile, so a plain place never reads as a picture that failed to come.
                className={`recent-thumb recent-preview${shot ? ' shot' : ''}${noPicture ? ' none' : ''}`}
                aria-hidden="true"
              >
                {shot ? (
                  <img key={shot} src={shot} alt="" draggable={false} decoding="async" onError={() => setBrokenPicture(shot)} />
                ) : busy ? null : r.missing ? (
                  <FolderX className="glyph" />
                ) : picture.state === 'pending' ? null : icon ? (
                  <img
                    className="recent-preview-icon"
                    src={icon}
                    alt=""
                    draggable={false}
                    onError={() => setBrokenIcons((b) => new Set(b).add(r.dir))}
                  />
                ) : (
                  <span className="recent-preview-initials">{initials(r.name)}</span>
                )}
                {busy && (
                  <span className="recent-preview-busy">
                    <Spinner decorative />
                  </span>
                )}
              </span>
            ) : (
              // The site's own icon, as its visitors' phones show it; its initials while it has none, or its folder is gone.
              <span className="recent-thumb" aria-hidden="true">
                {busy ? (
                  <Spinner decorative />
                ) : icon ? (
                  <img src={icon} alt="" draggable={false} onError={() => setBrokenIcons((b) => new Set(b).add(r.dir))} />
                ) : (
                  initials(r.name)
                )}
              </span>
            )}
            <span className="recent-meta">
              {/* The site's own icon beside its name, from the first frame, whether its picture comes or not. */}
              <span className="recent-head">
                {isLatest && icon && (shot || busy || picture.state === 'pending') ? (
                  <span className="recent-title">
                    <img
                      className="recent-favicon"
                      src={icon}
                      alt=""
                      aria-hidden="true"
                      draggable={false}
                      onError={() => setBrokenIcons((b) => new Set(b).add(r.dir))}
                    />
                    <strong>{r.name}</strong>
                  </span>
                ) : (
                  <strong>{r.name}</strong>
                )}
                {/* Beside the name, so a card is as tall with them as without; said as the card's description. */}
                {statusId && (
                  <span className="recent-badges" data-testid="recent-badges" aria-hidden="true">
                    {status.map((b) => (
                      <span key={b.key} className={`badge${b.key === 'edits' ? ' accent' : ''}`} data-badge={b.key}>
                        {b.text}
                      </span>
                    ))}
                  </span>
                )}
                {statusId && (
                  <span id={statusId} hidden>
                    {status.map((b) => b.text).join(', ')}
                  </span>
                )}
              </span>
              {/* The project brief's description (#518): the author's own words for what the project is, cut short to fit. */}
              {r.description && (
                <span className="desc" id={descId} aria-hidden="true">
                  {r.description}
                </span>
              )}
              {/* The path alone, without a folder glyph: `~/` or a volume already says it is a folder, and the name, brief and
                path then share one left edge. */}
              <span className="where">
                {r.missing ? (
                  // A missing project shows its own folder over up to two lines: that is the one to look for.
                  <>
                    <span className="path-full" dir="ltr" aria-hidden="true">
                      {pathBreaks(compactPath(where, twins, 64))}
                    </span>
                    <span className="sr-only">{r.dir}</span>
                  </>
                ) : (
                  <>
                    {/* Shortened once, at whole folders, to what the line has room for (the project's own folder and the one
                        it sits in last to go). */}
                    <FolderLine path={where} others={twins} budget={isLatest ? 84 : 78} />
                    <span className="sr-only">{r.dir}</span>
                  </>
                )}
              </span>
              {/* The newest project says when it was last opened on a line of its own under its folder, missing or not: that is
                why it leads, and a line of its own never moves with the length of the path. */}
              {isLatest && (
                <span className={`when${busy && !r.missing ? ' busy' : ''}`}>
                  {busy && !r.missing ? t('actions.opening') : t('recents.lastOpenedWhen', { when })}
                </span>
              )}
              {r.missing && (
                <span className="recent-status">
                  {busy ? (
                    <span className="busy">{t('recents.findingFolder')}</span>
                  ) : (
                    <>
                      <span className="label">
                        <CircleAlert aria-hidden="true" /> {t('recents.folderNotFound')}
                      </span>
                      {/* Beside the warning it answers, on the newest project's card as on every row. */}
                      <span className="find">{t('recents.findFolder')}</span>
                    </>
                  )}
                </span>
              )}
              {/* The whole card opens the project, and says so at rest: Open and an arrow under what the card says, on the name's
                edge, the way the theme cards say Preview, never a second button. A missing project's card finds its folder
                instead, which its Find folder… says beside the warning. */}
              {isLatest && !r.missing && (
                <span className="recent-go" aria-hidden="true">
                  <span className="recent-go-label">{t('recents.open')}</span>
                  <ArrowRight />
                </span>
              )}
            </span>
            {/* The rows' dates line up in a column of their own, so a list is read by name down one edge and by time down the other. */}
            {!isLatest && (
              <span className={`when${busy && !r.missing ? ' busy' : ''}`}>
                {busy && !r.missing ? (
                  t('actions.opening')
                ) : (
                  <>
                    {enterTarget && (
                      <kbd className="kbd recent-enter" aria-hidden="true">
                        ↵
                      </kbd>
                    )}
                    <span className="sr-only">{t('recents.openedPrefix')} </span>
                    {sentence(when)}
                  </>
                )}
              </span>
            )}
          </button>
        </Tooltip>
        <span className="recent-tools">
          {/* Pinned, a project stays listed above the rest however many others are opened after it (#259). */}
          <Tooltip label={r.pinned ? t('recents.unpin') : t('recents.pin')}>
            <button
              className="icon-btn pin"
              aria-label={twin ? t('recents.pinNameWhere', { name: r.name, where }) : t('recents.pinName', { name: r.name })}
              aria-pressed={r.pinned === true}
              disabled={!!opening}
              onClick={() => void pinProject(r)}
            >
              <Pin />
            </button>
          </Tooltip>
          <Tooltip label={t('recents.removeFromList')} state={r.missing ? undefined : t('recents.folderKept')}>
            <button
              className="icon-btn remove"
              aria-label={twin ? t('recents.removeNameWhere', { name: r.name, where }) : t('recents.removeName', { name: r.name })}
              disabled={!!opening}
              onClick={() => void removeProject(r)}
            >
              <X />
            </button>
          </Tooltip>
        </span>
      </li>
    );
  };

  /**
   * What each platform's way in offers on Welcome (#5458): a WordPress file, a Squarespace export and a website's folder
   * start a project here; the rest are done in a project, which one made from here opens on Import at that platform.
   */
  const guideHere = (r: ImportRoute, p: ImportPlatform): RouteHere => {
    const start = (chooser: typeof WORDPRESS_CHOOSER | typeof WEBSITE_CHOOSER) => () => {
      // The guide goes first, focus back on what opened it, so the chooser gives focus back there too.
      const back = (guide && guide.opener) || guideOpener.current;
      flushSync(() => setGuide(false));
      back?.focus();
      void startFrom(chooser);
    };
    if (r.way === 'wordpress-file')
      return { actions: [{ label: 'Choose the file…', icon: <FileText aria-hidden="true" />, run: start(WORDPRESS_CHOOSER) }] };
    if (r.way === 'site-folder')
      return {
        ...(r.chooses !== 'folder'
          ? { note: `For ${r.chooses === 'file' ? 'its' : 'a'} ZIP file, unzip it first, then choose the folder it makes.` }
          : {}),
        actions: [{ label: 'Choose the folder…', icon: <FolderOpen aria-hidden="true" />, run: start(WEBSITE_CHOOSER) }]
      };
    // The rest are done in a project: one made from here opens on Import at this platform, its ways in shown again.
    return {
      note: 'This is done in a project. Start one, and it opens on Import at these steps.',
      actions: [
        {
          label: `Start a project for ${p.mark ? p.name : 'it'}…`,
          icon: <Plus aria-hidden="true" />,
          run: () => {
            setGuide(false);
            openCreating({ platform: p.id });
          }
        }
      ]
    };
  };

  /**
   * Start from a WordPress site (#3698), or from a website folder (#4562): the author chooses a file or a folder, and one
   * Import reads as a WordPress site, or as a plain website, opens New project to make the project it starts. Anything else is said, with Welcome as it was.
   */
  const startFrom = async (chooser: typeof WORDPRESS_CHOOSER | typeof WEBSITE_CHOOSER) => {
    if (openingRef.current) return;
    openingRef.current = true;
    // A finder open still waiting on main is this one, or gives way to it.
    finderAsk.current++;
    returnFocus.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    setOpening(chooser);
    let chosen: { wordpress?: WordPressStart; website?: WebsiteStart } | null = null;
    try {
      if (chooser === WORDPRESS_CHOOSER) {
        const r = await api.projects.chooseWordPress();
        if (r.ok) chosen = { wordpress: r.wordpress };
        else if (r.message) toast(r.message, 'error');
      } else {
        const r = await api.projects.chooseWebsiteFolder();
        if (r.ok) chosen = { website: r.website };
        else if (r.message) toast(r.message, 'error');
      }
    } catch (e) {
      toast(`Could not read that ${chooser === WORDPRESS_CHOOSER ? 'file' : 'folder'}: ${errorText(e)}`, 'error');
    } finally {
      openingRef.current = false;
      // Enabled now, not at React's next render: a disabled button can't take the focus given back to it below.
      flushSync(() => setOpening(null));
    }
    // Focus goes back to the button, enabled once more, whatever came of it: New project, opened from it, gives it back
    // there when it closes.
    const back = returnFocus.current;
    const start = chosen;
    requestAnimationFrame(() => {
      if (back?.isConnected && openDialogs.length === 0 && (document.activeElement === document.body || !document.activeElement))
        back.focus();
      if (start) openCreating(start);
    });
  };

  // A drop opens a project as Open project… does, only while Welcome could start one: nothing on its way, no dialog up.
  const takesDrop = () => !openingRef.current && !covered && openDialogs.length === 0;
  const dragInto = (e: DragEvent<HTMLElement>) => {
    if (!isFileDrag(e.dataTransfer.types)) return;
    // Never the browser's own drop, which would try to show the file in the window.
    e.preventDefault();
    const takes = takesDrop();
    e.dataTransfer.dropEffect = takes ? 'copy' : 'none';
    if (takes !== dropping) setDropping(takes);
  };
  // Out of the window, or the drag called off (Escape): Chromium sends that to whatever the drag was last over, the cue or
  // what was under it before the cue came up, so it is heard on Welcome itself. Moving within the window is not leaving.
  const dragOut = (e: DragEvent<HTMLElement>) => {
    if (!e.relatedTarget || !e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false);
  };
  const drop = (e: DragEvent<HTMLElement>) => {
    if (!isFileDrag(e.dataTransfer.types)) return;
    e.preventDefault();
    setDropping(false);
    if (!takesDrop()) return;
    const chosen = droppedProject([...e.dataTransfer.files].map((f) => api.pathForFile(f)));
    if (!chosen) return;
    if ('message' in chosen) toast(chosen.message, 'error');
    else void open(chosen.path, { dropped: true });
  };

  return (
    <div
      className={`welcome${finderOpen && !narrow ? ' finder-open' : ''}${finderStrip ? ' finder-strip' : ''}`}
      hidden={covered || undefined}
      onDragEnter={dragInto}
      onDragOver={dragInto}
      onDragLeave={dragOut}
      onDrop={drop}
    >
      <aside className="welcome-side drag">
        {/* The app's name, set the way a window's title is: a small mark and the name, no pitch. On first run the main
            pane says what the app is for. */}
        <div className="brand">
          <BrandMark />
          <h1>SiteOrigin Studio</h1>
        </div>
        <div className="welcome-rail-body">
          {/* New project: the one way to make a site, a button of its own over the places, drawn the same wherever you are.
              It is never the screen's primary: returning people come to open a project, and a first run's welcome is its own. */}
          <div className="welcome-create no-drag">
            <button
              className="welcome-action welcome-new-project"
              disabled={!!opening}
              aria-keyshortcuts={keys.newProject.aria}
              onClick={() => {
                perfMark('newProject.requested', { from: 'welcome' });
                openCreating({});
              }}
            >
              <Plus className="ico" aria-hidden="true" />
              <span className="label">{t('actions.newProject')}</span>
              <kbd className="kbd" aria-hidden="true" data-keys={keyWords}>
                {keys.newProject.label}
              </kbd>
            </button>
          </div>
          {/* Welcome's two places, shown in the pane beside the rail, which stays: Home (recent projects, or the first run's
              start) and Themes, every design to browse without starting anything (#5145). The one on show is selected. */}
          <nav className="welcome-places no-drag" aria-label={t('places.label')}>
            <button
              ref={homeEntry}
              className="welcome-action welcome-place"
              aria-current={!designsOpen || designsFromHome ? 'page' : undefined}
              disabled={!!opening}
              onClick={() => {
                setOverlayOpen(false);
                closeThemes();
              }}
            >
              <House className="ico" aria-hidden="true" />
              <span className="label">{t('places.home')}</span>
            </button>
            <button
              ref={themesEntry}
              className="welcome-action welcome-place"
              aria-current={designsOpen && !designsFromHome ? 'page' : undefined}
              disabled={!!opening}
              aria-describedby={unseenDesigns ? `${themesId}-new` : undefined}
              // Chosen again while Themes is on show, a preview gives way to the gallery, as it was left.
              onClick={(e) => browseThemes(e.currentTarget)}
            >
              <LayoutTemplate className="ico" aria-hidden="true" />
              <span className="label">{t('places.designs')}</span>
              {/* New designs the Themes view hasn't shown yet (#5149), after the name so it starts on the rail's text line. */}
              {unseenDesigns && (
                <span className="badge welcome-new" aria-hidden="true">
                  {t('actions.themesNew')}
                </span>
              )}
            </button>
            {/* Outside the button, so its name stays "Browse themes": only its description. */}
            {unseenDesigns && (
              <span hidden id={`${themesId}-new`}>
                {t('actions.themesNewHint')}
              </span>
            )}
          </nav>
          {/* What opens a project that is already somewhere: a file or folder on this computer, or another computer's over a
              live session (#766). Each asks for something first, so each ends in an ellipsis. */}
          <section className="welcome-actions no-drag" aria-labelledby="welcome-open-title">
            <h2 id="welcome-open-title" className="welcome-rail-title">
              {t('groups.open')}
            </h2>
            {/* One project opens at a time: a second open while one is on its way would not close the first. */}
            <button
              className="welcome-action"
              disabled={!!opening}
              aria-busy={opening === 'dialog' || undefined}
              aria-keyshortcuts={keys.open.aria}
              onClick={() => void open()}
            >
              {opening === 'dialog' ? <Spinner decorative /> : <FolderOpen className="ico" aria-hidden="true" />}
              <span className="label">{t('actions.open')}</span>
              {opening === 'dialog' ? (
                <span className="busy">{t('actions.opening')}</span>
              ) : (
                <kbd className="kbd" aria-hidden="true" data-keys={keyWords}>
                  {keys.open.label}
                </kbd>
              )}
            </button>
            {/* Windows and Linux pickers take files or folders, not both: a project folder has its own. */}
            {!pickerTakesFolders && (
              <button
                className="welcome-action"
                disabled={!!opening}
                aria-busy={opening === 'folder-dialog' || undefined}
                onClick={() => void open(undefined, { folder: true })}
              >
                {opening === 'folder-dialog' ? <Spinner decorative /> : <Folder className="ico" aria-hidden="true" />}
                <span className="label">{t('actions.openFolder')}</span>
                {opening === 'folder-dialog' && <span className="busy">{t('actions.opening')}</span>}
              </button>
            )}
            <button className="welcome-action join-live-action" disabled={!!opening} onClick={() => setState({ joinOpen: true })}>
              <Users className="ico" aria-hidden="true" />
              <span className="label">{t('actions.joinLive')}</span>
            </button>
          </section>
          {/* Sites brought in from another platform, each a new project opening on its import review (#3698). WordPress is
              the first; the kinds of file it takes are said on the row, and in full (with where to get one) in its
              tooltip, its description and the chooser (#4201). */}
          <section className="welcome-import no-drag" aria-labelledby="welcome-import-title">
            <h2 id="welcome-import-title" className="welcome-rail-title">
              {t('groups.import')}
            </h2>
            <Tooltip state={`Starts a project from ${WORDPRESS_SOURCE_KINDS}. ${WORDPRESS_SOURCE_WHERE}`} side="right" offset={18}>
              <button
                className="welcome-action"
                disabled={!!opening}
                aria-busy={opening === WORDPRESS_CHOOSER || undefined}
                // Named for what it does, under the Import heading; its tooltip says what it takes, so the row stays short.
                aria-label="Import WordPress site…"
                onClick={() => void startFrom(WORDPRESS_CHOOSER)}
              >
                {opening === WORDPRESS_CHOOSER ? <Spinner decorative /> : <SourceMark source="wordpress" className="ico" />}
                <span className="label">WordPress site…</span>
                {opening === WORDPRESS_CHOOSER && <span className="busy">Choosing a file…</span>}
              </button>
            </Tooltip>
            {/* A plain website's folder (#4562): its pages and pictures, the folder itself left as it is. */}
            <Tooltip
              state="Starts a project from a plain HTML site's folder: the one that holds its index.html. It is not changed."
              side="right"
              offset={18}
            >
              <button
                className="welcome-action"
                disabled={!!opening}
                aria-busy={opening === WEBSITE_CHOOSER || undefined}
                aria-label="Import website folder…"
                onClick={() => void startFrom(WEBSITE_CHOOSER)}
              >
                {opening === WEBSITE_CHOOSER ? <Spinner decorative /> : <FolderInput className="ico" aria-hidden="true" />}
                <span className="label">Website folder…</span>
                {opening === WEBSITE_CHOOSER && <span className="busy">Choosing a folder…</span>}
              </button>
            </Tooltip>
            {/* Every other platform's ways in (#5458), the Import dialog's own list: those a new project starts from are
                chosen there, and the rest say what to do once a project is open. */}
            <Tooltip
              state="How content on Squarespace, Webflow, Ghost, Framer or Notion, in Markdown, or in a CMS, sheet or feed comes in: copied once, or kept in sync"
              side="right"
              offset={18}
            >
              <button
                ref={guideOpener}
                className="welcome-action"
                data-testid="welcome-import-more"
                disabled={!!opening}
                aria-haspopup="dialog"
                onClick={() => setGuide({})}
              >
                <Import className="ico" aria-hidden="true" />
                <span className="label">More ways to import…</span>
              </button>
            </Tooltip>
          </section>
          <InterruptedUnpacksNotice left={interrupted} disabled={!!opening} onOpen={() => setInterruptedOpen(true)} />
          {devThemeDirs.length > 0 && (
            // Development theme folders named at launch (#3781): plainly said, so no project is taken for one on the installed themes.
            <button
              type="button"
              className="welcome-dev-themes no-drag"
              disabled={!!opening}
              onClick={() => setState({ modal: { kind: 'settings', tab: 'themes' } })}
            >
              <Wrench className="welcome-packs-icon" aria-hidden="true" />
              <span>
                <strong>Development themes</strong> are read from {devThemeDirs.join(', ')}. A release there takes the place of the app’s
                own release with its ID, never of a theme installed in Settings.
              </span>
            </button>
          )}
          {refusedPacks.length > 0 && (
            <Disclosure
              className="welcome-packs no-drag"
              summary={
                <>
                  <CircleAlert className="welcome-packs-icon" aria-hidden="true" />
                  {refusedPacks.length === 1 ? '1 theme pack' : `${refusedPacks.length} theme packs`} could not be loaded
                </>
              }
            >
              <ul>
                {refusedPacks.map((r) => (
                  <li key={r.dir}>
                    <strong>{r.packId ?? r.dir.split(/[\\/]/).pop()}</strong>
                    {r.dev && ` (development release in ${r.dir})`}: {r.reason}
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </div>
        {editorModels?.platform && (editorModels.downloads || editorModels.models.some((m) => m.phase !== 'available')) && (
          <button
            className="welcome-action welcome-offline no-drag"
            disabled={!!opening}
            onClick={() =>
              setState({ modal: { kind: 'settings', tab: 'ai', ...(editorNote?.target ? { editorModel: editorNote.target } : {}) } })
            }
          >
            <Cpu aria-hidden="true" className="ico" />
            {/* No live region: the name of the row says it, and progress would be read out at every step. */}
            <span className="welcome-offline-text">
              <span className="welcome-offline-line">
                <span className="label">Offline editor</span> {editorNote?.badge && <span className="kbd">{editorNote.badge}</span>}
              </span>{' '}
              {editorNote?.detail && <span className="sub">{editorNote.detail}</span>}
            </span>
          </button>
        )}
        {/* Outside the part that scrolls, so Settings stays in its place however much the notices above it say. */}
        {/* App settings, and the light and dark switch beside it: the app's own things, at the foot, out of the way. */}
        <footer className="welcome-foot no-drag">
          <button
            className="welcome-action"
            disabled={!!opening}
            aria-keyshortcuts={keys.settings.aria}
            onClick={() => setState({ modal: { kind: 'settings' } })}
          >
            <Settings className="ico" aria-hidden="true" />
            <span className="label">{t('foot.settings')}</span>
            <kbd className="kbd" aria-hidden="true" data-keys={keyWords}>
              {keys.settings.label}
            </kbd>
          </button>
          <AppearanceToggle disabled={!!opening} />
        </footer>
      </aside>
      <main
        className={`welcome-main${designsOpen ? ' designs' : sparse.current === 'one' || sparse.current === 'few' ? ` sparse ${sparse.current}` : ''}`}
        ref={mainPane}
        inert={finderOver || undefined}
      >
        <div className="sr-only" role="status">
          {openingNote}
        </div>
        {designsOpen ? (
          // Themes, the rail's other place: the gallery and a design's preview in this pane, the rail beside it.
          <ThemesView
            embedded
            fromHome={designsFromHome}
            onLeaveHome={() => setDesignsFromHome(false)}
            opener={designsOpener}
            design={designsDesign}
            after={designsAfter}
            galleryRequest={designsRun}
            onClose={closeThemes}
            onAskForDesigns={aiOn ? askForDesigns : undefined}
          />
        ) : recents === null || groups === null || shown === null ? null : recents.length === 0 ? (
          // First run leads with the catalogue's designs (#5151): its one action is the way to every design, and a card
          // opens its own design's preview. The app's own sketch and steps, with New project, only when there are none to
          // show (offline with no saved catalogue).
          <section
            className={`empty-state welcome-hero${hasShowcase ? ' has-showcase' : ''}${hasShowcase && firstRunWhole ? ' whole-row' : ''}`}
            aria-labelledby="welcome-hero-title"
          >
            <div className="hero-copy">
              {/* With designs on show, focus starts on the heading (no ring), so Tab goes from it to the first design rather
                  than walking the sidebar and App settings first, and nothing but the designs leads the eye. */}
              <h2
                id="welcome-hero-title"
                ref={hasShowcase ? focusHero : undefined}
                tabIndex={hasShowcase ? -1 : undefined}
                data-hero-focus={hasShowcase || undefined}
              >
                {t('hero.title')}
              </h2>
              {/* How many designs there are, and from how many themes, said once the catalogue is read: the few below are a
                  start, not the lot, and "themes" and "designs" are said together once, so neither is a word to puzzle over. */}
              <p className="hero-pitch">
                {!hasShowcase
                  ? t('hero.pitch')
                  : knownDesigns !== null && designCount > 1
                    ? knownThemes !== null && knownThemes > 1
                      ? t('hero.pitchThemes', { count: designCount, themes: knownThemes })
                      : t('hero.pitchCount', { count: designCount })
                    : t('hero.pitchDesigns')}
              </p>
              {/* The order the designs are in and the way to all of them, at the end of the words over them: in sight
                  from the start, and quieter than the designs they order. */}
              {hasShowcase && (
                <WelcomeDesignsTools
                  sort={showcase.sort}
                  sorts={showcase.sorts}
                  total={knownDesigns}
                  shown={Math.min(firstRunMax, showcase.designs.length)}
                  pending={showcase.pending}
                  disabled={!!opening}
                />
              )}
              {/* With designs on show the cards are the choice to make and the counted way to the rest ends them, so the
                  heading needs no button of its own. Alone, the hero starts a project, filled, with focus on it. */}
              {!hasShowcase && (
                <button
                  className="btn btn-primary btn-lg"
                  disabled={!!opening}
                  aria-keyshortcuts={keys.newProject.aria}
                  ref={focusHero}
                  data-hero-focus
                  onClick={() => {
                    perfMark('newProject.requested', { from: 'welcome' });
                    openCreating({});
                  }}
                >
                  <Plus /> {t('hero.newProject')}
                </button>
              )}
              {/* With a model ready, the site can be described right away: the conversation carries on in the finder. */}
              {aiOn && finderReady && !finderOpen && (
                <form
                  className="hero-finder"
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendHeroPrompt();
                  }}
                >
                  <label className="hero-finder-label" htmlFor={`${finderId}-hero`}>
                    {t('hero.finderLabel')}
                  </label>
                  <div className="hero-finder-field">
                    <textarea
                      id={`${finderId}-hero`}
                      aria-describedby={`${finderId}-hero-model`}
                      ref={heroPromptBox}
                      rows={1}
                      value={heroPrompt}
                      maxLength={STARTUP_CHAT_TEXT_MAX}
                      placeholder={t('hero.finderPlaceholder')}
                      disabled={!!opening}
                      onChange={(e) => setHeroPrompt(e.target.value)}
                      onKeyDown={(e) => {
                        // As the finder's own box sends: Enter, or ⌘ or Ctrl with Enter where Settings say so.
                        const sends = (settings?.ai.sendOnEnter ?? true) ? !e.shiftKey : e.metaKey || e.ctrlKey;
                        if (e.key !== 'Enter' || !sends || isImeComposing(e)) return;
                        e.preventDefault();
                        if (!e.repeat) sendHeroPrompt();
                      }}
                    />
                    <Tooltip label={t('hero.finderSubmit')}>
                      <button
                        type="submit"
                        className="send-btn"
                        aria-label={t('hero.finderSubmit')}
                        aria-disabled={
                          !heroPrompt.trim() || finderChat.sending || !!finderChat.view.active || settingsSaving || !!opening || undefined
                        }
                      >
                        <ArrowUp aria-hidden="true" />
                      </button>
                    </Tooltip>
                  </div>
                  {/* Where the description goes, as the finder's box says it: changed in the finder. */}
                  {finderTarget && (
                    <p className="hero-finder-model" id={`${finderId}-hero-model`}>
                      <Cpu aria-hidden="true" /> {t('hero.finderUses', { target: startupTargetPhrase(finderTarget, providers) })}
                    </p>
                  )}
                </form>
              )}
            </div>
            {hasShowcase ? (
              <>
                <WelcomeDesigns
                  className="hero-designs"
                  designs={showcase.designs}
                  ordered={showcase.ordered}
                  featured={showcase.featured}
                  fresh={showcase.fresh}
                  pending={showcase.pending}
                  max={firstRunMax}
                  cols={firstRunGrid.cols}
                  reserve
                  marks={false}
                  disabled={!!opening}
                />
                {/* Where the designs end: the way to the rest of them, counted so the few above are never taken for the
                    lot, and quietly beside it the way to a blank site. */}
                <div className="hero-designs-foot">
                  {showcase.blank && (
                    <p className="welcome-blank">
                      {t('hero.blankLead')}
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        data-home-return="blank"
                        disabled={!!opening}
                        onClick={(e) => browseDesigns(e, showcase.blank)}
                      >
                        {t('hero.blank')}
                      </button>
                    </p>
                  )}
                  {(() => {
                    const label = moreLabel(t, knownDesigns, Math.min(firstRunMax, showcase.designs.length));
                    return (
                      label && (
                        <button
                          type="button"
                          className="btn welcome-designs-more"
                          disabled={!!opening}
                          // The rest of the designs: the gallery carries on from the ones above, every design still in it,
                          // in the order Home shows them.
                          onClick={(e) => {
                            setDesignSort(showcase.sort);
                            browseDesigns(
                              e,
                              null,
                              welcomePicks(showcase.designs, firstRunMax, showcase.featured, showcase.ordered).map((p) => p.design.key)
                            );
                          }}
                        >
                          {label}
                          <ArrowRight aria-hidden="true" />
                        </button>
                      )
                    );
                  })()}
                </div>
              </>
            ) : (
              <SiteSketch />
            )}
            {/* A space after each title, so a screen reader does not run the title into the words after it. */}
            {!hasShowcase && (
              <ol className="first-steps">
                <li>
                  <b>{t('hero.step1Title')}</b> {t('hero.step1')}
                </li>
                <li>
                  <b>{t('hero.step2Title')}</b> {t('hero.step2')}
                </li>
                <li>
                  <b>{t('hero.step3Title')}</b> {t('hero.step3')}
                </li>
              </ol>
            )}
          </section>
        ) : (
          <div className="recents">
            <header className="welcome-head">
              <div className="recent-column">
                <div>
                  <h2 id="recents-title">{t('recents.title')}</h2>
                  <p className="muted">
                    {filtering ? t('recents.shownOf', { shown: shown.length, count: recents.length }) : t('recents.lead')}
                  </p>
                </div>
                {showFilter && (
                  <div className="recent-filter">
                    <Search aria-hidden="true" />
                    <input
                      ref={filterInput}
                      className="input"
                      type="search"
                      value={filter}
                      placeholder={t('recents.filterPlaceholder')}
                      aria-label={t('recents.filterLabel')}
                      spellCheck={false}
                      disabled={!!opening}
                      onChange={(e) => {
                        // Emptying the field by typing brings the whole list back too, and says so.
                        setCleared(filter.trim() !== '' && e.target.value.trim() === '');
                        setFilter(e.target.value);
                      }}
                      onFocus={() => setFilterFocused(true)}
                      onBlur={() => setFilterFocused(false)}
                      onKeyDown={(e) => {
                        // Keys that finish composing a character (Japanese, Chinese, accents) are the input method's.
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Escape' && filter) {
                          e.preventDefault();
                          e.stopPropagation();
                          clearFilter();
                        }
                        // Enter opens the best match, as a quick-open field does; Down moves into the results.
                        const first = filtering ? shown?.[0] : undefined;
                        if (e.key === 'Enter' && first && !opening) {
                          e.preventDefault();
                          void (first.missing ? open(undefined, { folder: true, replaces: first.dir }) : open(first.dir));
                        }
                        if (e.key === 'ArrowDown' && shown?.length) {
                          e.preventDefault();
                          results.current?.querySelector<HTMLElement>('.recent-card')?.focus();
                        }
                      }}
                    />
                    {filter && (
                      <Tooltip label={t('recents.clearFilter')}>
                        <button
                          className="icon-btn sm clear"
                          aria-label={t('recents.clearFilter')}
                          disabled={!!opening}
                          onClick={clearFilter}
                        >
                          <X />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                )}
              </div>
            </header>
            {showFilter && (
              <p className="sr-only" role="status">
                {filterNote}
              </p>
            )}
            {/* Up and Down move between projects, as in a list; Up from the first goes back to the filter. */}
            <div
              ref={results}
              className="recent-scroll scroll"
              onScroll={(e) => e.currentTarget.toggleAttribute('data-scrolled', e.currentTarget.scrollTop > 0)}
              onKeyDown={moveBetweenCards}
              onMouseMove={pointAt}
              onPointerMove={(e) => {
                if (e.pointerType === 'pen') pointAt(e);
              }}
              onPointerOut={(e) => {
                // A scroll can take a card away without moving the mouse.
                if (warmCard(e.target) !== warmCard(e.relatedTarget)) intent.current?.pointer(null);
              }}
              onPointerLeave={() => intent.current?.pointer(null)}
              onFocus={focusOn}
              onBlur={focusOff}
            >
              <div className="recent-column">
                {/* The projects are the region Recent projects names; the designs after them are a section of their own. */}
                <section className="recent-list" aria-labelledby="recents-title">
                  {shown.length === 0 ? (
                    <div className="recent-none">
                      <p>{rich('recents.noMatches', { query: filter.trim() }, { query: (query) => <q>{query}</q> })}</p>
                      <button className="btn btn-sm" disabled={!!opening} onClick={clearFilter}>
                        {t('recents.clearFilter')}
                      </button>
                    </div>
                  ) : (
                    <>
                      {latestProject && (
                        <ul className="recent-grid recent-continue" aria-label={t('recents.lastOpened')}>
                          {card(latestProject)}
                        </ul>
                      )}
                      {groups.pinned.length > 0 && (
                        <section className="recent-group" aria-labelledby="recent-pinned">
                          <h3 id="recent-pinned" className="recent-group-title">
                            {t('recents.pinned')}
                          </h3>
                          <ul className="recent-grid" aria-label={t('recents.pinnedList')}>
                            {pinned?.map(card)}
                          </ul>
                        </section>
                      )}
                      {/* Always in the same place, titled once pinned projects are shown: a first pin or a last unpin never
                    redraws the other cards, so focus stays wherever the author has it. */}
                      {others && others.length > 0 && (
                        <section className="recent-group" aria-labelledby={groups.pinned.length > 0 ? 'recent-others' : undefined}>
                          {groups.pinned.length > 0 && (
                            <h3 id="recent-others" className="recent-group-title">
                              {t('recents.recent')}
                            </h3>
                          )}
                          <ul className="recent-grid" aria-label={t('recents.title')}>
                            {others.map(card)}
                          </ul>
                        </section>
                      )}
                      {/* The rest of a long list, a click away while designs follow it; the button stays, so focus does. */}
                      {collapsible && (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost recent-more"
                          aria-expanded={allProjects}
                          disabled={!!opening}
                          onClick={() => setAllProjects((all) => !all)}
                        >
                          {allProjects ? t('recents.showFewer') : t('recents.showAll', { count: recents.length })}
                          <ChevronDown aria-hidden="true" />
                        </button>
                      )}
                    </>
                  )}
                </section>
                {/* Starting another site from a design follows the projects at every length of list (#5151), in the
                    same place and the same words, so it is always where it was; a filter is a search of the projects. */}
                {!filtering && (showcase.designs.length > 0 || showcase.pending) && (
                  <WelcomeDesigns
                    className="recent-designs"
                    designs={showcase.designs}
                    ordered={showcase.ordered}
                    sort={{ value: showcase.sort, options: showcase.sorts }}
                    featured={showcase.featured}
                    fresh={showcase.fresh}
                    pending={showcase.pending}
                    max={moreRows(sparse.current)}
                    title={t('designs.more')}
                    disabled={!!opening}
                  />
                )}
                {/* A blank site, said as first run says it, so starting from scratch is in sight on every Home. */}
                {!filtering && showcase.blank && (
                  <p className="welcome-blank">
                    {t('hero.blankLead')}
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      data-home-return="blank"
                      disabled={!!opening}
                      onClick={(e) => browseDesigns(e, showcase.blank)}
                    >
                      {t('hero.blank')}
                    </button>
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
      {/* Beside the pane, which stays as it was: a project can be made, opened or dropped while the finder is open. */}
      {/* Over the pane in a narrow window: a click on what it covers closes it. */}
      {finderOver && <div className="welcome-finder-scrim" aria-hidden="true" onClick={closeFinder} />}
      {/* Hidden, or a window too narrow for it beside the pane: the finder's strip at the window's edge, its title bar's
          height of drag strip and then the one button that shows it again. */}
      {finderStrip && (
        // Under the finder lying over the pane, out of reach and out of the Tab order until it is put away.
        <div className="welcome-finder-strip" inert={finderOver || undefined}>
          <Tooltip label={finderOver ? 'Hide the AI panel' : 'Show the AI panel'} side="left">
            <button
              ref={finderEntry}
              type="button"
              className="welcome-finder-show"
              aria-expanded={finderOver}
              aria-controls={finderOver ? finderId : undefined}
              disabled={!!opening}
              onClick={() => (finderOver ? closeFinder() : openFinder('entry'))}
            >
              <Sparkles aria-hidden="true" />
              {/* Its name, on the strip itself, read down the edge: a bare glyph would leave the finder unfound. */}
              <span className="welcome-finder-show-label">{t('actions.askAi')}</span>
            </button>
          </Tooltip>
        </div>
      )}
      {finderOpen && (
        <Suspense fallback={<aside className="welcome-finder" aria-busy="true" />}>
          <StartupFinder
            id={finderId}
            chat={finderChat}
            choice={finderChoice}
            onChoose={setFinderChoice}
            bundled={bundled}
            covered={covered}
            focusRequest={finderFocus}
            onHide={closeFinder}
            over={finderOver}
            opening={!!opening}
            onStart={(design) => !opening && openCreating({ design })}
            help={helpHere}
            onOpenProject={(dir) => openFromFinder.current(dir, () => true, true)}
          />
        </Suspense>
      )}
      {guide && !covered && (
        <ImportGuide
          opener={guide.opener ?? guideOpener.current}
          platform={guide.platform}
          onClose={() => setGuide(false)}
          here={guideHere}
        />
      )}
      {/* Drawn over the window, not inside Welcome: they go with it while the outline covers it, a project having
          arrived from them (or, from a card, before either could have been asked for). */}
      {creating && !covered && (
        <NewProjectModal
          key={creating.seq}
          wordpress={creating.wordpress}
          website={creating.website}
          design={creating.design}
          platform={creating.platform}
          onClose={() => setCreating(null)}
        />
      )}
      {/* Over the whole window, so the side rail (a title bar to the system) takes the drop too, and children never flicker it. */}
      {dropping && (
        // A press never comes in the middle of a drag: a cue still up then is one the drag's end never took down.
        <div className="welcome-drop no-drag" onPointerDown={() => setDropping(false)}>
          <div className="welcome-drop-card" aria-hidden="true">
            <FolderOpen size={28} />
            <strong>Drop to open</strong>
            <span>
              A project folder or its ZIP file, a folder holding projects or websites, or a website’s folder or a WordPress export, database
              dump or backup to start a new project from
            </span>
          </div>
        </div>
      )}
      {picking && !covered && (
        <SitePickerModal sites={picking} onClose={() => setPicking(null)} onChoose={(dir) => void open(dir, { dropped: true })} />
      )}
      {interruptedOpen && !covered && (
        <InterruptedUnpacksModal
          left={interrupted}
          busy={interruptedBusy}
          setBusy={setInterruptedBusy}
          reload={loadInterrupted}
          onClose={closeInterrupted}
          onOpenProject={(dir) => {
            closeInterrupted();
            void open(dir);
          }}
        />
      )}
      {different && !covered && (
        <DifferentProjectModal
          found={different}
          onClose={() => setDifferent(null)}
          onLookAgain={() => {
            setDifferent(null);
            void open(undefined, { folder: true, replaces: different.looking.dir, page: different.page });
          }}
          onOpen={() => {
            setDifferent(null);
            void open(different.dir, { replaces: different.looking.dir, separately: different.projectId, page: different.page });
          }}
        />
      )}
      {trust && !covered && (
        <TrustProjectModal
          project={trust}
          onReopen={(d) => void open(d, { replaces: trust.replaces, separately: trust.separately, page: trust.page })}
          onClose={() => setTrust(null)}
        />
      )}
      {modal?.kind === 'settings' && !covered && <SettingsModal />}
      {modal?.kind === 'help' && !covered && <HelpReader start={modal.ref} here={helpHere} />}
    </div>
  );
}

/**
 * The site a first project starts as, in a window: a small business's home page, with its own heading, picture and
 * colours, and that heading selected and being typed in the way the canvas shows it, with the
 * pointer that clicked it. The page is the user's website, so it keeps its own colours in both appearances; only the
 * window around it follows the app. Decorative; the copy beside it says the same in words.
 */
function SiteSketch() {
  return (
    <div className="hero-art" aria-hidden="true">
      <div className="sketch-window">
        <div className="sketch-bar">
          <i />
          <i />
          <i />
          <b />
        </div>
        <div className="sketch-page">
          <div className="sketch-nav">
            <span className="logo">Harbor Lane Studio</span>
            <span>Home</span>
            <span>About</span>
            <span>Contact</span>
            <span className="sketch-cta">Book a call</span>
          </div>
          <div className="sketch-hero">
            <div className="sketch-copy">
              <div className="sketch-selected">
                <span className="sketch-tag">Heading</span>
                <span className="sketch-h1">
                  Kitchens drawn and built in Millbrook
                  <i className="sketch-caret" />
                </span>
                <svg className="sketch-pointer" viewBox="0 0 16 22">
                  <path d="M1.5 1.5v16.2l4.1-4 2.7 6.3 3-1.3-2.7-6.2h5.9z" />
                </svg>
              </div>
              <span className="sketch-p">We model every room in card before anything is built.</span>
            </div>
            <RoomPicture />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The sketch's picture: a calm room drawn by the app itself, so the first run needs no theme installed and borrows no
 * theme's sample picture (#5060). It fills its box the way a cropped photo would.
 */
function RoomPicture() {
  return (
    <svg className="sketch-pic" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice">
      <rect width="400" height="300" fill="#e9dfd2" />
      <rect y="222" width="400" height="78" fill="#cdb79c" />
      <rect y="218" width="400" height="6" fill="#d9c7b0" />
      <rect x="230" y="40" width="130" height="150" rx="3" fill="#f6efe4" />
      <rect x="238" y="48" width="114" height="134" fill="#cfe0e4" />
      <path d="M238 182l40-46 26 26 20-18 28 38z" fill="#b9d0c6" />
      <rect x="293" y="48" width="4" height="134" fill="#f6efe4" />
      <rect x="238" y="113" width="114" height="4" fill="#f6efe4" />
      <path d="M352 48l-60 134h60z" fill="#fff" opacity="0.25" />
      <ellipse cx="150" cy="292" rx="150" ry="14" fill="#b9a183" opacity="0.6" />
      <rect x="52" y="168" width="196" height="56" rx="14" fill="#8a9a83" />
      <rect x="62" y="142" width="176" height="44" rx="14" fill="#9aab92" />
      <rect x="40" y="176" width="30" height="56" rx="12" fill="#7d8e76" />
      <rect x="230" y="176" width="30" height="56" rx="12" fill="#7d8e76" />
      <rect x="84" y="156" width="46" height="30" rx="9" fill="#e8c9a0" />
      <rect x="170" y="156" width="46" height="30" rx="9" fill="#d7a98a" />
      <rect x="60" y="232" width="6" height="14" fill="#5b4a3a" />
      <rect x="234" y="232" width="6" height="14" fill="#5b4a3a" />
      <rect x="296" y="236" width="34" height="38" rx="4" fill="#c0835f" />
      <path d="M313 238c-20-18-26-44-12-62 6 18 10 34 12 62z" fill="#6f8f62" />
      <path d="M313 238c18-16 28-40 16-60-8 16-14 32-16 60z" fill="#5f7f55" />
      <path d="M313 238c-4-26 0-52 10-70 4 22 0 46-10 70z" fill="#7fa071" />
      <rect x="20" y="60" width="2" height="60" fill="#5b4a3a" />
      <path d="M6 60h30l-8-22H14z" fill="#f2d9a6" />
      <circle cx="21" cy="64" r="22" fill="#fff4d6" opacity="0.35" />
      <rect x="110" y="70" width="70" height="52" rx="2" fill="#f6efe4" />
      <rect x="116" y="76" width="58" height="40" fill="#d8b48e" />
      <circle cx="160" cy="90" r="8" fill="#f2d9a6" />
      <path d="M116 116l20-20 14 12 10-8 14 16z" fill="#a8876a" />
    </svg>
  );
}

/** The card of the listed project in `dir`, wherever it is shown. */
function cardOf(dir: string) {
  return [...document.querySelectorAll<HTMLElement>('.recent-card')].find((b) => b.dataset.dir === dir);
}

/** A path that wraps only after a separator, never inside a folder name such as "old-brochure-site". */
function pathBreaks(path: string) {
  return path.split(/(?<=[\\/])/).map((seg, i) => (
    <span key={i} className="seg">
      {seg}
      <wbr />
    </span>
  ));
}

function initials(name: string) {
  // Words only, so "Tide & Timber" is TT rather than T&.
  return name
    .split(/\s+/)
    .filter((w) => /^[\p{L}\p{N}]/u.test(w))
    .slice(0, 2)
    .map((w) => [...w][0].toUpperCase())
    .join('');
}

/**
 * Welcome's guide to every other platform (#5458): the Import dialog's list of platforms, each opening to how what is
 * there comes in, with a project started for the ways that need one.
 */
function ImportGuide({
  opener,
  platform,
  onClose,
  here
}: {
  opener: HTMLElement | null;
  /** The platform it opens at, its row brought into view and focused: asked for from Studio Help (#5812). */
  platform?: ImportPlatformId;
  onClose: () => void;
  here: (route: ImportRoute, platform: ImportPlatform) => RouteHere;
}) {
  return (
    <Modal
      title="More ways to import"
      icon={<Import aria-hidden="true" />}
      onClose={onClose}
      opener={opener}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <ImportRoutes title={null} here={here} open={platform ?? null} focus={!!platform} className="welcome-import-guide" />
    </Modal>
  );
}
