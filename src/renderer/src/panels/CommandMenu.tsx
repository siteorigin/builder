import { openShareAt } from '../lib/share-mode';
import { publishChanges, publishesInOneClick } from '../lib/publish-changes';
import './CommandMenu.css';
import type { ReactElement } from 'react';
import { runsOnNode } from '@shared/deploy-target';
import { integrationKeywords } from '@shared/integrations';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  AppWindow,
  Building2,
  ShoppingBag,
  Image as ImageIcon,
  Settings2,
  Type,
  ArrowRightLeft,
  BookOpen,
  CircleHelp,
  Keyboard,
  BadgeCheck,
  Bot,
  Code2,
  Columns2,
  Columns3,
  Crosshair,
  Magnet,
  Globe,
  Languages,
  PlugZap,
  Server,
  SearchCode,
  MessageSquareText,
  MessagesSquare,
  FileQuestion,
  ShieldCheck,
  BookmarkPlus,
  FileImage,
  ListChecks,
  ListTodo,
  Radio,
  SquareDashed,
  ChevronDown,
  ClipboardCopy,
  ClipboardPaste,
  CopyPlus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Group,
  Ungroup,
  SlidersHorizontal,
  Code,
  Component,
  FileCode2,
  FileText,
  FolderOpen,
  HardDrive,
  History,
  Library,
  Link2,
  Newspaper,
  Plus,
  Redo2,
  Replace,
  ScanText,
  Search,
  SearchX,
  TextSearch,
  Undo2,
  Settings,
  Sparkles,
  Upload,
  X,
  Palette,
  Eye,
  EyeOff,
  LogOut,
  Monitor,
  NotebookPen,
  PanelRight,
  Smartphone,
  Stethoscope,
  Tablet,
  Handshake,
  House,
  ListTree,
  PanelLeft,
  PanelTop,
  LockOpen,
  FileDown,
  Frame,
  ImageDown,
  ZoomIn,
  ZoomOut,
  Scan,
  Percent,
  Package,
  LayoutTemplate
} from 'lucide-react';
import { showWelcomeNote } from '../components/HandoverCard';
import { handoverNote, handoverPublication } from '@shared/handover-note';
import { claimDialogFocus, dialogOpener, useDialogFocus, sendCommand } from '../components/ui';
import { canvasTakesSelection, focusSelection } from '../lib/selection-focus';
import type { ElementRef, ProjectState } from '@shared/types';
import type { GuestRole } from '@shared/live/limits';
import { closeProject } from '../lib/leave';
import {
  api,
  KEYBOARD_SHORTCUTS,
  projectHistory,
  setColumnGrid,
  setState,
  previewSize,
  toast,
  toggleRightPanel,
  toggleSidebar as toggleStoreSidebar,
  useStore
} from '../store';
import { focusWritingShown } from '../lib/focus-writing';
import { restoreContactStep, restorePageStep, showGetStarted } from './FirstSteps';
import { pageShowing, partName } from '@shared/page-shell';
import {
  insert,
  collectionDesignOffered,
  revealSection,
  selectPage,
  askAiAbout,
  aiConversationCommand,
  aiChatMode,
  openSeoChat,
  setMode,
  openSiteStyles,
  openOutline,
  openComponentStudio,
  planLayers,
  currentOwner,
  openFromMenu,
  openAddPage,
  toggleAddCollection,
  importIntoSite,
  importReadBusy,
  openImportTool,
  IMPORT_READ_BUSY
} from '../lib/actions';
import { IMPORT_PLATFORMS } from '@shared/import-routes';
import { SourceMark } from '../components/SourceMark';
import { showProjectTasks } from '../lib/project-tasks';
import { editHeaderMenu } from '../lib/edit-header-menu';
import { shellMenus } from '@engine/tree';
import { copiedHere, copySelection, pasteFromMenu } from '../lib/clipboard';
import { runSelectionCommand, selectionRefusal, type SelectionCommand } from '../lib/selection-commands';
import { rightRailPressed } from '../lib/right-rail';
import { activeWorkspace, entryTableTakesSidebar, sidebarBesideTable, viewChoice, workspaceFor } from '../lib/workspace';
import { assetsExpandedShown, pageCanvasCovered } from '../lib/asset-view';
import { keepingPages } from '../lib/small-window-pages';
import { platformKeys } from './CopyPaste';
import { pageChoices, matchesWords, matchesNear, commandText, exactDetailFirst, isAddress } from '../lib/page-switch';
import { collectionPages, indexRowId } from '../lib/collection-pages';
import { contentLanguage, pageContentLanguage, type ContentLanguage } from '../lib/content-language';
import { ltrText } from '../lib/i18n';
import { ltrPath } from '../lib/ltr-path';
import { pageAddress, previewPlace, readyMadeIndex } from '../lib/preview-place';
import { selectCollectionPage } from './collection-preview';
import { fold, folded } from '@shared/fold';
import { Runs } from '../components/ListText';
import { runCanvasCommand, toggleSizeCompare } from '../lib/canvas-commands';
import { pageRoomOffered, pageRoomShown, roomListName } from '../lib/page-room';
import { sizeCompareAllowed } from '../lib/size-compare';
import { showCompareSelection, useCompareSelection } from '../lib/compare-pick';
import { LucideIcon } from '../components/InsertIcon';
import { openContentMatch } from './FindReplace';
import { insertChoices, insertLanding } from '../lib/command-inserts';
import { strength } from '../lib/command-content';
import { CONTENT_MAX, type CommandSearchResult } from '../lib/command-search';
import { projectWorker, ProjectQueryError } from '../lib/project-worker';
import { commandSearch } from '../lib/project-worker/queries/command-search';
import { controlShortcut, type ShortcutId } from '../lib/shortcut-reference';
import { DEFAULT_SHORTCUTS } from '@shared/shortcuts';
import { postStatusOf } from '../lib/posts';
import { useScheduleTick } from '../lib/schedule-tick';
import { LEFT_TABS } from './LeftTabs';
import { perfMark, perfMarkAtCommit, perfOn, perfWork } from '../lib/perf';
import { contentMode, setContentMode } from '../lib/content-mode';
import { openProjectSettings, openSiteSettings, SITE_TYPE_CONTROL } from '../lib/site-settings';
import type { SiteDetailsField, SiteSettingsSection } from '@shared/api';
import { aiFeaturesOn } from '../lib/ai-features';
import { useEditorSetupIssue } from '../lib/editor-models';
import { usePersonalizeModel, type PersonalizeSetup } from '../lib/personalize-model';
import { personalizeReopenable, personalizeWritable, reopenPersonalize } from '../lib/personalize-reopen';
import { confirmLeaveLive, guestCommand, guestInsertsOn, remoteAiOffered, shellRole, viewRole } from '../lib/remote-session';
import { backToAuthor, viewAsRole } from '../lib/view-as';
import { guestCanSend } from '@shared/seoHandoff';
import { Tooltip } from '../components/Tooltip';
import { WideMonitor } from '../components/WideMonitor';
import { designVariationsShown } from '../lib/design-variations';
import { VIEWPORT_PRESETS } from '@shared/styles';

/**
 * Commands Content mode (#2403) leaves out: each adds to a page, makes a component, or opens Site styles or Site settings,
 * whose changes it refuses too.
 */
const DESIGN_COMMANDS: ReadonlySet<string> = new Set([
  'newpage',
  'newcollection',
  'newcomponent',
  'newcode',
  'styles',
  'paste',
  'panel:insert',
  'panel:components'
]);
/** The selection's actions (#4196), in the order their shortcuts are listed in Settings. */
const SELECTION_COMMANDS: ReadonlyArray<{ command: SelectionCommand; label: string; keywords: string; icon: ReactElement }> = [
  { command: 'duplicate', label: 'Duplicate', keywords: 'clone', icon: <CopyPlus /> },
  { command: 'wrap', label: 'Wrap in a Stack', keywords: 'group container', icon: <Group /> },
  { command: 'ungroup', label: 'Ungroup', keywords: 'unwrap', icon: <Ungroup /> },
  { command: 'moveUp', label: 'Move up', keywords: 'reorder', icon: <ArrowUp /> },
  { command: 'moveDown', label: 'Move down', keywords: 'reorder', icon: <ArrowDown /> },
  // Found by its name alone: another word would let a search near it ("move" in "remove", "crash" for "trash") delete.
  { command: 'delete', label: 'Delete', keywords: '', icon: <Trash2 /> }
];
/** Personalize with AI while the offline editor that drafts it is still to be set up (#6993). */
const PERSONALIZE_SETUP: Record<PersonalizeSetup, { label: string; action: string }> = {
  download: {
    label: 'Personalize with AI (download Studio One first)…',
    action: 'Open Downloads to get the offline editor, which rewrites the starter’s words on this computer'
  },
  start: {
    label: 'Personalize with AI (start Studio One first)…',
    action: 'Open Downloads to start the offline editor, which rewrites the starter’s words on this computer'
  },
  progress: {
    label: 'Personalize with AI (Studio One is getting ready)…',
    action: 'Open Downloads to see how far the offline editor has got'
  }
};
/** The AI's own commands, which AI features off take away (#3385). The working notes stay saved in Site settings. */
const AI_COMMANDS: ReadonlySet<string> = new Set([
  'ai',
  'ai:new',
  'ai:manage',
  'ai:ask',
  'ai:site',
  'ai:personalize',
  'ai:chats',
  'ai:guide',
  'ai:compare',
  'brief-notes'
]);
/** What a View as preview (#5206) leaves out besides the AI's: publishing, sharing, History and importing a site. */
const PREVIEW_HELD_COMMANDS: ReadonlySet<string> = new Set([
  'export',
  'export-files',
  'backups',
  'publish-changes',
  'client-review',
  'share',
  'history',
  'change-history',
  'save-version',
  'import'
]);

/** The badge of an entry the website leaves out, read as the row is drawn so it follows the clock. */
function entryBadge(state: ProjectState | undefined, collectionId: string, entryId: string): Cmd['status'] {
  const entry = state?.collections?.[collectionId]?.entries?.[entryId];
  if (!entry) return undefined;
  const status = postStatusOf(entry);
  return status === 'drafts' ? 'Draft' : status === 'scheduled' ? 'Scheduled' : undefined;
}

interface Cmd {
  id: string;
  label: string;
  /** The verb the label starts with ("Go to ", "Insert "). Kept in the row's text, but not drawn: the group heading and the
   *  icon already say it, so the row leads with the words that tell it from its neighbours. */
  verb?: string;
  /** What tells entries with the same label apart, such as a page's address. Shown, spoken and searched with the label. */
  detail?: string;
  /** The language of the page's title in the label, so it keeps its own order among the editor's words. */
  titleLanguage?: ContentLanguage;
  group: string;
  icon: React.ReactNode;
  /** The row of Settings' Keyboard shortcuts that is this command's: its keys are shown, so the menu teaches them and the
   *  two never disagree (#4154). */
  shortcut?: ShortcutId;
  /** Something already on the site, listed under On the site. */
  onSite?: boolean;
  /** Where it is: the page (or header or footer), then the section and field, on a line of their own under the label. */
  place?: Trail;
  /** The place leads and the label goes under it, for links, which are told apart by where they are, not where they go. */
  placeFirst?: boolean;
  /** The page open in the editor. */
  current?: boolean;
  /** How well it answers the search, when that is worked out where the result is made (see `strength`). */
  rank?: number;
  /** What Enter does, named in the footer and given to assistive technology when the label alone does not say it. */
  action?: string;
  /** Other words it is found by, so the label can stay short. */
  keywords?: string;
  /** Runs without closing the menu. */
  stay?: boolean;
  /** One of the selection's actions (lib/selection-commands). */
  acts?: SelectionCommand;
  /** Puts something on the page (or the component or template being edited), where `action` says. */
  inserts?: boolean;
  /** What it adds ("Element", "Section"), shown beside it, so a component and an element of one name are told apart. */
  kind?: string;
  /** Why it cannot be inserted where things go now, worked out with the place (see insertLanding). */
  refused?: string;
  /** Left out by Content mode (#2403): kept out of the menu at rest, and listed unavailable, with the way to unlock, when searched for. */
  locked?: boolean;
  /** An entry not yet published, said with the neutral badge. */
  /** An entry kept off the website, said as it is (#6009). */
  status?: 'Draft' | 'Scheduled';
  run?: () => void;
  /**
   * In place of `run`: selects what it puts on the page or takes the author to, and resolves to that selection (null
   * when it selected nothing). The menu stays open until it has, so no key pressed meanwhile acts on what was selected
   * before, then gives the keyboard to the selection (#4151) rather than back to where the menu was opened.
   */
  selects?: () => ElementRef | null | Promise<ElementRef | null>;
}

/** A location, broad to narrow: the page (or header, footer or collection), the levels between, and the field at its end.
 *  The levels between give way first, then the page, so the page and the field that tell repeated words apart stay
 *  readable. The address that tells same-title pages apart never gives way. */
interface Trail {
  head: string;
  address?: string;
  /** The levels between the head and the field, each led by " › ". */
  tail: string;
  /** The last level: the field the words are in, or an entry's slug. */
  field?: string;
  /** Words in an entry: the entry, among the levels between, is what tells them apart, not its collection. */
  entry?: boolean;
}

type Section = 'best' | 'site' | 'pages' | 'content' | 'insert' | 'commands' | 'app' | 'ai';
// Pages come before what is on them when both answer a search equally well: going to a page is what the menu is used for most.
const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'best', label: 'Best match' },
  { id: 'pages', label: 'Pages' },
  { id: 'content', label: 'Collections and entries' },
  { id: 'site', label: 'On the site' },
  { id: 'insert', label: 'Insert' },
  { id: 'commands', label: 'Commands' },
  // This computer's app, apart from the project open in it (#2888): projects, App settings and the shortcuts.
  { id: 'app', label: 'App' },
  // What is typed, handed to the AI chat (#2057): always last, after everything the search found.
  { id: 'ai', label: 'AI chat' }
];
const sectionOf = (c: Cmd): Section =>
  c.id.startsWith('handoff:')
    ? 'ai'
    : c.onSite
      ? 'site'
      : c.group === 'Page'
        ? 'pages'
        : c.group === 'Content'
          ? 'content'
          : c.group === 'Insert'
            ? 'insert'
            : c.group === 'App'
              ? 'app'
              : 'commands';
/** What Enter does on this row, named in the footer: the command's own action, or what every row of its kind does. */
const enterVerb = (c: Cmd) =>
  c.action ??
  (c.id === 'find:all'
    ? 'Open in Find and replace'
    : c.stay
      ? 'Show more'
      : c.onSite
        ? 'Show in editor'
        : c.id.startsWith('page:')
          ? 'Go to page'
          : c.id.startsWith('ins:')
            ? 'Insert'
            : c.label.replace(/…$/, ''));
const cueWords = (s: string) =>
  fold(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && w !== 'a' && w !== 'an' && w !== 'the');
/**
 * What Enter does, said beside the highlighted row's name, so the effect and its place are read where the eye already
 * is: what it adds and where, where it shows something, what it opens. A thing found (something to insert, a page, an
 * entry, a place on the site, a setting) always says it, whatever it is called; only a command named for what it does
 * ("Open Visit in Component Studio", "Find and replace…") has the key alone.
 */
const cueOf = (c: Cmd) => {
  if (c.stay) return '';
  // The row names the setting and its hint names where it is, so Enter's part is the verb.
  if (c.kind === 'Site settings') return 'Open setting';
  const said = enterVerb(c);
  if (c.inserts || c.onSite || c.id.startsWith('page:') || c.id.startsWith('entry:') || c.id.startsWith('collection:')) return said;
  const own = new Set(cueWords(c.label));
  return cueWords(said.replace(/^(Open|Show) /, '')).every((w) => own.has(w)) ? '' : said;
};
/** With nothing typed, the menu opens on a few of each kind, so it shows everything it can do in one view. */
const REST_PAGES = 4;
const REST_INSERTS = 2;
/**
 * A search this short starts a word in many things' hidden keywords ("pa" in panel, spans and separator), so the things
 * to insert it finds only that way wait behind a Show more row while anything in the menu shows the search in its name.
 */
const SHORT_SEARCH = 3;
/** The commands an author reaches for most, first among the commands with nothing typed; the rest follow as listed. */
const REST_LEAD = ['find', 'preview', 'styles', 'settings:site', 'publish-changes', 'export', 'ai', 'outline'];
/** At most this many things to insert are listed unavailable when Content mode leaves them out, so a search names them without a wall of them. */
const LOCKED_INSERTS = 3;
/** The commands that preview at a preset width: by the preset's name (Wide desktop, Desktop, Tablet and Phone), or the
 *  next one narrower or wider (#6985). */
const isPresetCommand = (id: string) => Object.hasOwn(VIEWPORT_PRESETS, id) || id === 'size-narrower' || id === 'size-wider';
/** Showing a panel and previewing at a width are a click away in the window: at rest they are found by name. */
// A platform's ways in, and each narrower import tool (#5458), are found by name: a row each would bury the rest.
const restLeftOut = (id: string) => id.startsWith('panel:') || id.startsWith('import:') || isPresetCommand(id);
/** Collections and entries listed before a Show more row, so a large archive leaves the rest of the results in reach. */
const CONTENT_ROWS = 8;
/** A page row whose title and address cannot share one line without cutting the title: the address moves under it. */
const LONG_ROW = 58;
/** Far more than a brochure site lists; past it the menu says so rather than ending silently. */
const MAX_ROWS = 200;
/** What the project worker found of the site's content for the search `q`, in the project `state`, for a guest's `role`. */
interface SearchAnswer {
  q: string;
  state: ProjectState;
  role: GuestRole | null;
  result: CommandSearchResult;
  /** The worker could not search: the rows are the commands alone, which the search never ranked. */
  failed?: boolean;
  /** The local day it was found on: what the site shows (an archive of past entries) can change with the date. */
  day: string;
}
/** Nothing of the site's content: before anything is typed, and when the worker could not search it. */
const NO_ANSWER: CommandSearchResult = {
  sections: [],
  sectionTotal: 0,
  targets: [],
  targetTotal: 0,
  previews: [],
  inContent: false,
  elsewhere: false
};
/** The height of a group's heading, which stays in view above the rows while the list scrolls. */
const HEADING_H = 30;
/** The fade a stuck heading draws under itself; a row behind it is not in view. */
const HEADING_FADE = 8;

/** What a row is called, without its verb or a closing ellipsis, as the search compares it (folded, as the sidebar lists compare). */
const nameOf = (c: Cmd) => fold((c.verb ? c.label.slice(c.verb.length) : c.label).replace(/…$/, ''));

/** The label with the words of the search picked out, wherever case and accents hide them ("zurich" marks Zürich). */
function Marked({ text, query }: { text: string; query: string }) {
  // A single letter or digit is picked out only where it starts a word, so "p" does not light up every p on the row.
  const words = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => ({ w: fold(w), single: /^[\p{L}\p{N}]\p{M}*$/u.test(w) }))
    .filter(({ w }) => w);
  if (!words.length) return <>{text}</>;
  const chars = [...text];
  const f = folded(text);
  const hit = new Array<boolean>(chars.length).fill(false);
  for (const { w, single } of words)
    for (let i = f.text.indexOf(w); i >= 0; i = f.text.indexOf(w, i + 1)) {
      if (single && /[\p{L}\p{N}]$/u.test(f.text.slice(Math.max(0, i - 2), i))) continue;
      for (let k = i; k < i + w.length; k++) hit[f.at[k]] = true;
    }
  // A combining mark goes with the letter before it.
  chars.forEach((c, i) => i > 0 && /^\p{M}+$/u.test(c) && (hit[i] = hit[i - 1]));
  return <Runs chars={chars} hit={hit} />;
}

/**
 * Shows or hides the sidebar, as the sidebar shortcut does. Hidden from the menu, with the menu opened from inside the sidebar, focus has
 * nowhere left to return to: it goes to the hidden view's rail button, as the shortcut leaves it (see Editor). That waits
 * until the menu has handed focus back, so a place it could return to keeps it.
 */
function toggleSidebar() {
  // Out of sight in focus writing mode (#3028), so the toggle shows it: nothing is hidden.
  const was = focusWritingShown(useStore.getState()) ? null : useStore.getState().leftTab;
  toggleStoreSidebar();
  if (!was) return;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (!a || a === document.body) document.querySelector<HTMLElement>(`.rail [data-rail="${was}"]`)?.focus();
    })
  );
}

/** The text of a location, in full, as its tooltip says it. */
const trailText = (trail: Trail) =>
  `${trail.head}${trail.address ? ` (${trail.address})` : ''}${trail.tail}${trail.field ? ` › ${trail.field}` : ''}`;

/**
 * A location on a line of its own. As a `path` (where words or a section are on the site), the page and the field are
 * drawn a step stronger than the levels between, which are what repeated words share: four uses of one phrase read as
 * Home or School groups, button label or eyebrow, without reading the whole line each time. Words in posts are told
 * apart by their entry, so there the entry is the strong level and the collection steps back.
 */
function TrailText({ trail, query, className, path = false }: { trail: Trail; query: string; className: string; path?: boolean }) {
  return (
    <Tooltip label={trailText(trail)} side="top">
      <span className={`${className}${path ? ' cmdk-path' : ''}${path && trail.entry ? ' cmdk-path-entry' : ''}`}>
        {/* A page whose title another shares is told apart by its address, so in a path the title is not picked out. */}
        <span className="cmdk-trail-head">{path && trail.address ? trail.head : <Marked text={trail.head} query={query} />}</span>
        {/* The brackets stand outside the part that gives way, so a long address never loses one of them. */}
        {trail.address && <span className="cmdk-trail-sep">{' ('}</span>}
        {trail.address && (
          <span className="cmdk-trail-address" dir="rtl">
            <bdi>
              <Marked text={trail.address} query={query} />
            </bdi>
          </span>
        )}
        {trail.address && <span className="cmdk-trail-sep">)</span>}
        {/* The levels between give way first; their separators never go. In a path they are not what was searched for,
            so the words of the search are not picked out in them. */}
        {trail.tail && (
          <span className="cmdk-trail-sep" aria-hidden="true">
            {' › '}
          </span>
        )}
        {trail.tail && (
          <span className="cmdk-trail-tail">
            {path ? trail.tail.replace(/^ › /, '') : <Marked text={trail.tail.replace(/^ › /, '')} query={query} />}
          </span>
        )}
        {trail.field && (
          <span className="cmdk-trail-sep" aria-hidden="true">
            {' › '}
          </span>
        )}
        {trail.field && (
          <span className="cmdk-trail-field">
            <Marked text={trail.field} query={query} />
          </span>
        )}
      </span>
    </Tooltip>
  );
}

/** Words for the left rail's views that their labels alone don't carry (#1858). */
const PANEL_WORDS: Record<string, string> = {
  posts: 'collections blog posts manage entries external sources articles',
  assets: 'image library search images fonts documents media storage files uploads',
  insert: 'components elements blocks add new section',
  components: 'library components blocks header footer theme saved designs',
  seo: 'search engine meta titles descriptions',
  layers: 'tree structure outline'
};

/** Site settings' Site details fields (#2894), each opened from the menu at its field by its own name and the words people use for it. */
const SITE_DETAILS_ROWS: { field: SiteDetailsField; label: string; keywords: string; icon: ReactElement }[] = [
  { field: 'name', label: 'Site name', keywords: 'site details website title brand rename', icon: <Type /> },
  {
    field: 'description',
    label: 'Default search description',
    keywords: 'site details meta description summary search results tagline',
    icon: <FileText />
  },
  { field: 'baseUrl', label: 'Public URL', keywords: 'site details web address domain base url canonical sitemap', icon: <Link2 /> },
  { field: 'language', label: 'Languages', keywords: 'site details language multilingual locale', icon: <Languages /> },
  {
    field: 'direction',
    label: 'Text direction',
    keywords: 'site details rtl right to left ltr left to right arabic hebrew',
    icon: <ArrowRightLeft />
  },
  {
    field: 'languageSwitcher',
    label: 'Language switcher in the header',
    keywords: 'site details multilingual header menu link other languages',
    icon: <Languages />
  },
  {
    field: 'languageSelector',
    label: 'Language selector',
    keywords: 'site details multilingual bar above header choose language',
    icon: <Languages />
  },
  { field: 'favicon', label: 'Favicon', keywords: 'site details browser tab icon', icon: <AppWindow /> },
  {
    field: 'socialImage',
    label: 'Social sharing image',
    keywords: 'site details open graph og image link preview facebook twitter',
    icon: <ImageIcon />
  },
  // Not named Publisher, so typing "Publish" still finds Publish first.
  {
    field: 'identity',
    label: 'Who publishes the site',
    keywords:
      'site details publisher published by organization person business logo publisher logo publisher photo search results profiles contact address telephone email hours schema',
    icon: <Building2 />
  }
];

/** Site settings' sections, each opened from the menu by its own name and the words people use for it (#1858, #2896). */
const SITE_SECTIONS: {
  id: string;
  label: string;
  keywords: string;
  section: SiteSettingsSection;
  focus?: string;
  icon: ReactElement;
  gate?: 'deployment' | 'endpoints' | 'host';
}[] = [
  {
    id: 'site-visibility',
    label: 'Site visibility',
    keywords:
      'hide from search engines noindex unlisted staging intranet private x-robots-tag coming soon maintenance holding page under construction launch',
    section: 'site-visibility',
    icon: <EyeOff />
  },
  {
    id: 'site-verification',
    label: 'Search engine verification',
    keywords: 'google search console bing webmaster tools verify ownership site verification meta tag msvalidate',
    section: 'site-verification',
    icon: <BadgeCheck />
  },
  {
    id: 'site-integrations',
    label: 'Integrations',
    keywords: `${integrationKeywords()} scripts cookie consent banner`,
    section: 'site-integrations',
    icon: <PlugZap />
  },
  { id: 'site-code', label: 'Custom code', keywords: 'head html custom css snippet scripts embed', section: 'site-code', icon: <Code2 /> },
  {
    id: 'site-search',
    label: 'Site search',
    keywords: 'upstash vector searchsocket semantic search box find visitors',
    section: 'site-search',
    icon: <SearchCode />
  },
  {
    id: 'site-agents',
    label: 'AI agents',
    keywords: 'llms.txt llms markdown mirrors webmcp bots ai crawlers',
    section: 'site-agents',
    icon: <Bot />
  },
  {
    id: 'site-crawlers',
    label: 'Crawlers',
    keywords: 'robots.txt robots bots sitemap indexing',
    section: 'site-crawlers',
    icon: <Globe />
  },
  {
    id: 'site-shopify',
    label: 'Shopify store',
    keywords: 'shopify store shop ecommerce e-commerce products catalogue catalog cart checkout mock.shop demo storefront token',
    section: 'site-shopify',
    icon: <ShoppingBag />,
    gate: 'host'
  },
  {
    id: 'site-deployment',
    label: 'Deployment',
    keywords: 'deploy site type node.js node server hosting static adapter build target',
    section: 'site-deployment',
    focus: SITE_TYPE_CONTROL,
    icon: <Server />,
    gate: 'deployment'
  },
  {
    id: 'site-endpoints',
    label: 'API endpoints',
    keywords: 'api endpoints server functions',
    section: 'site-endpoints',
    icon: <ShieldCheck />,
    gate: 'endpoints'
  },
  {
    id: 'site-visitor-text',
    label: 'Visitor text',
    keywords: 'translations wording labels messages strings copy',
    section: 'site-visitor-text',
    icon: <MessageSquareText />
  },
  {
    id: 'site-not-found',
    label: 'Not-found page',
    keywords: '404 not found error page missing',
    section: 'site-not-found',
    icon: <FileQuestion />
  },
  {
    id: 'redirects',
    label: 'Redirects',
    keywords: 'redirect old addresses urls moved pages 301 302 temporary',
    section: 'site-redirects',
    focus: '.so-redirect-form input, #site-redirects-add',
    icon: <ArrowRightLeft />
  }
];

export function CommandMenu() {
  const snap = useStore((s) => s.snapshot);
  const pageId = useStore((s) => s.pageId);
  const mode = useStore((s) => s.mode);
  const gridShown = useStore((s) => s.columnGridShown);
  const compareSizes = useStore((s) => s.compareSizes);
  const compareAllowed = useStore(sizeCompareAllowed);
  // Something selected on the canvas for Compare sizes to show at every size (#5874).
  const compareSelected = useCompareSelection() !== null;
  const gridSnap = useStore((s) => s.columnGrid.snap);
  const studio = useStore((s) => !!s.definitionMode?.studio);
  // In focus writing mode (#3028) every panel is out of sight: each toggle offers to show it.
  const focusing = useStore(focusWritingShown);
  const dockOpen = useStore((s) => s.dockOpen) && !focusing;
  const storeLeftTab = useStore((s) => s.leftTab);
  const leftTab = focusing ? null : storeLeftTab;
  // Put away for a collection's Table view (#5308), the sidebar is shown by the same command.
  const tablePutAway = useStore(entryTableTakesSidebar);
  const sidebarShows = !!leftTab && !tablePutAway;
  const dev = useStore((s) => !!s.settings?.developerMode);
  const remote = useStore((s) => s.remote.phase !== 'idle');
  const oneClick = useStore(publishesInOneClick);
  // Site settings hides its Deployment and API endpoints sections from a guest in the host's session.
  const admitted = useStore((s) => s.remote.phase === 'admitted');
  // A guest in another computer's live session (#1853) is offered only what its role reaches there, and so is the
  // author viewing the editor as a copy editor (#5206).
  const role = useStore(viewRole);
  const viewing = useStore(viewAsRole);
  // The guest's own role, in another computer's live session: closing the project is leaving it.
  const sessionRole = useStore(shellRole);
  const getStartedHidden = useStore((s) => !!s.firstSteps?.hidden);
  // Add a page skipped in a list still showing (#6819): this brings the step back, where the list could show it (Content
  // mode never does) and the choice can be saved.
  const pageSkipped = useStore(
    (s) => !!s.firstSteps?.skipPage && !s.firstSteps.hidden && !s.snapshot?.readOnly && !contentMode(s.snapshot)
  );
  // And Add your contact details (#6855), by the same rules.
  const contactSkipped = useStore(
    (s) => !!s.firstSteps?.skipContact && !s.firstSteps.hidden && !s.snapshot?.readOnly && !contentMode(s.snapshot)
  );
  // AI features off (#3385): no AI commands, and AI assistant settings is the way back to them.
  const aiOn = useStore(aiFeaturesOn);
  // Personalize with AI's brief, opened again on a starter (#6816): only where the card could write. While the
  // offline editor that drafts it is still to be set up (#6993), the same search leads to its setup instead.
  const personalizeHere = useStore(personalizeWritable);
  const personalizeModel = usePersonalizeModel(personalizeHere);
  const personalizeReady = personalizeModel.ready || personalizeModel.warming;
  const personalizeSetup = personalizeModel.setup;
  // A guest's AI is the host's, so its own providers say nothing.
  const setupIssue = useEditorSetupIssue();
  const noAi = setupIssue === 'editor' ? ' (start Studio One in Downloads)' : setupIssue ? ' (no AI provider connected yet)' : '';
  // Where an insert lands follows the selection and what is being edited (see currentOwner).
  const selection = useStore((s) => s.selection);
  const slotTarget = useStore((s) => s.slotTarget);
  const definitionId = useStore((s) => s.definitionMode?.definitionId);
  const template = useStore((s) => s.templateMode);
  const editIndex = useStore(collectionDesignOffered);
  const presetIndex = useStore(readyMadeIndex);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  // Whether the arrow keys or the pointer have chosen a row since the search last changed.
  const [chosen, setChosen] = useState(false);
  const [sectionLimit, setSectionLimit] = useState(6);
  const [contentLimit, setContentLimit] = useState(CONTENT_ROWS);
  // With nothing typed: whether the full page list and the full insert list have been opened up.
  const [allPages, setAllPages] = useState(false);
  const [allInserts, setAllInserts] = useState(false);
  // The search whose things to insert found only by a keyword were opened up, apart from the list with nothing typed
  // (allInserts): it lasts until the search changes.
  const [insertsFor, setInsertsFor] = useState<string | null>(null);
  const askAi = useStore((s) => s.settings?.shortcuts?.askAi ?? DEFAULT_SHORTCUTS.askAi);
  // With an element selected and in sight, that key edits it (see handleShortcut), which Open AI chat does not do.
  const keyEdits = useStore((s) => !!s.selection && !pageCanvasCovered(s));
  // The SEO view or the post writer in the canvas's place, or Assets widened over it (#5228).
  const covered = useStore(pageCanvasCovered);
  // Where the menu was opened from, read before it takes the focus (as useDialogFocus does).
  const [fromLayers] = useState(() => !!dialogOpener().closest('.layers-tree, .layers-picked'));
  // What the menu was opened from, for a dialog it hands over to (Client review) to return to when it closes.
  const [openedFrom] = useState(() => dialogOpener());
  const cmds = useMemo<Cmd[]>(() => {
    if (!snap) return [];
    const st = snap.state;
    const owner = currentOwner();
    const all: Cmd[] = [
      ...pageChoices(st).map((p) => ({
        id: `page:${p.id}`,
        verb: 'Go to ',
        label: `Go to ${p.title}`,
        detail: p.address,
        titleLanguage: pageContentLanguage(st.site, st.pages[p.id]),
        group: 'Page',
        icon: p.home ? <House /> : <FileText />,
        run: () => selectPage(p.id)
      })),
      ...[...collectionPages(st).values()].map((p) => ({
        id: `page:${p.id}`,
        verb: 'Go to ',
        label: `Go to ${p.title}`,
        detail: p.route,
        titleLanguage: contentLanguage(st.site, p.language),
        keywords: `collection page index archive ${editIndex ? 'edit' : 'view'} ${p.menuLabels.join(' ')}`,
        group: 'Page',
        kind: 'Collection page',
        action: editIndex ? 'Edit collection page' : 'View page in Preview',
        // The glyph Pages and the Inspector give a collection page.
        icon: <Library />,
        run: () => void selectCollectionPage(p.collectionId)
      })),
      // What the Insert panel offers, each saying where it would go (#174). Enter places it there again, as it is then.
      ...insertChoices(st, dev).map((e): Cmd => {
        const at = insertLanding(st, owner, selection, e.spec, slotTarget);
        return {
          id: e.id,
          verb: 'Insert ',
          label: `Insert ${e.name}`,
          kind: e.kind,
          keywords: e.keywords,
          group: 'Insert',
          icon: e.icon ? <LucideIcon name={e.icon} /> : e.kind === 'Code component' ? <Code /> : <Component />,
          inserts: true,
          ...('where' in at ? { action: `Insert ${at.where}` } : { refused: at.refused }),
          // Resolved once the insert has landed, to what it made when it selected that.
          selects: async () => {
            let made: ElementRef | null = null;
            await insert(e.spec, e.name, undefined, false, (ref) => (made = ref));
            return made;
          }
        };
      }),
      { id: 'newpage', label: 'Add page…', keywords: 'new create', action: 'Add a page', group: 'Page', icon: <Plus />, run: openAddPage },
      {
        id: 'newcollection',
        label: 'New collection…',
        keywords: 'add a collection create',
        action: 'Choose a collection starter in Content',
        group: 'Project',
        icon: <Library />,
        run: () => {
          // Returning the menu's focus to the writer mid-save looks like the author chose to keep writing.
          // Let the chooser take it, or give it back if the entry couldn't be saved.
          const entry = openedFrom.closest('.post-writer') && useStore.getState().post;
          if (entry) claimDialogFocus();
          void toggleAddCollection('open').then(() => {
            if (entry && useStore.getState().post === entry && document.activeElement === document.body && openedFrom.isConnected)
              openedFrom.focus();
          });
        }
      },
      // Every component of the project's own, placed or not, opens in Component Studio (issue #367): its own copy of the
      // header or footer too, and code only in Developer mode, as Insert lists it.
      ...Object.values(st.components)
        .filter((d) => d.owner === 'project' && (dev || d.kind !== 'code'))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
        .map((d) => ({
          id: `studio:${d.id}`,
          label: `Open ${d.name} in Component Studio`,
          keywords: 'component studio design variants edit everywhere',
          action: 'Open in Component Studio',
          group: 'Your components',
          icon: <SquareDashed />,
          run: () => void openComponentStudio(d.id)
        })),
      // The links in the shared header's menu, as Pages' options offer it (lib/edit-header-menu).
      ...(!snap.readOnly && shellMenus(st, 'header').length
        ? [
            {
              id: 'header-menu',
              label: 'Edit header menu…',
              keywords: 'navigation nav links shared header menu',
              action: 'Edit the links in the shared header’s menu',
              group: 'Edit',
              icon: <PanelTop />,
              run: () => editHeaderMenu()
            }
          ]
        : []),
      {
        id: 'newcomponent',
        label: 'Create component…',
        keywords: `new component reusable design${aiOn ? ' build ai' : ''}`,
        action: aiOn ? `Start a new component, blank or built by AI${noAi}` : 'Start a new component',
        group: 'Insert',
        icon: <Component />,
        run: () => setState({ modal: { kind: 'new-component' } })
      },
      // Written by hand in the code editor (#4120), with Developer mode on.
      ...(dev
        ? [
            {
              id: 'newcode',
              label: 'New code component…',
              keywords: 'create component developer svelte source write by hand',
              action: 'Write a component in the code editor',
              group: 'Insert',
              icon: <Code />,
              run: () => setState({ modal: { kind: 'new-code' } })
            }
          ]
        : []),
      // Not "Open AI chat", which reads as the provider OpenAI's.
      {
        id: 'ai',
        shortcut: keyEdits ? undefined : 'askAi',
        label: 'AI chat',
        keywords: 'open show ask edit ai assistant',
        action: `Open the AI chat${noAi}`,
        group: 'AI',
        icon: <Sparkles />,
        run: () => askAiAbout(null)
      },
      // The guest's menu has only Open AI chat (guestCommand); its typed requests go to the host's AI below.
      {
        id: 'ai:new',
        label: 'New AI conversation',
        keywords: 'chat assistant fresh start clear',
        action: `Start with no messages on the same design${noAi}`,
        group: 'AI',
        icon: <Plus />,
        // The conversation takes focus once it opens, which can be a moment: the menu closing leaves focus on nothing
        // rather than back where the menu was opened, so moving it anywhere meanwhile keeps it from being taken.
        run: () => (claimDialogFocus(), aiConversationCommand('new'))
      },
      {
        id: 'ai:manage',
        label: 'Find, rename or delete AI conversations…',
        keywords: 'chat assistant earlier history search manage',
        action: 'Manage AI conversations',
        group: 'AI',
        icon: <History />,
        run: () => aiConversationCommand('manage')
      },
      {
        id: 'ai:chats',
        label: 'Switch AI chats and branches…',
        keywords: 'conversation assistant draft drafts new branch fork copy',
        action: 'Return to a draft or start a separate design',
        group: 'AI',
        icon: <MessagesSquare />,
        run: () => (claimDialogFocus(), aiConversationCommand('chats'))
      },
      {
        id: 'ai:compare',
        label: 'Compare AI designs…',
        keywords: 'design variations side by side',
        action: 'Compare branches of the current conversation',
        group: 'AI',
        icon: <Columns2 />,
        run: () => (claimDialogFocus(), aiConversationCommand('compare'))
      },
      {
        id: 'ai:guide',
        label: 'AI chat guide',
        keywords: 'assistant help what can change editing scope mentions commands',
        action: 'See what the AI can change and how to use chat',
        group: 'AI',
        icon: <BookOpen />,
        run: () => (claimDialogFocus(), aiConversationCommand('guide'))
      },
      {
        id: 'ai:ask',
        label: 'Ask AI a question…',
        keywords: 'chat assistant question help how where',
        action: `Ask the AI a question${noAi}`,
        group: 'AI',
        icon: <MessageSquareText />,
        run: () => aiChatMode('ask')
      },
      ...(snap.readOnly
        ? []
        : [
            {
              id: 'ai:site',
              label: 'Edit whole site with AI…',
              keywords: 'chat assistant change everywhere all pages',
              action: `Edit the whole site with the AI${noAi}`,
              group: 'AI',
              icon: <Sparkles />,
              run: () => aiChatMode('site')
            }
          ]),
      // The brief, after the card has given way to an edit or been closed (#6816): while the starter's words are left.
      // Before its model is ready, the row says what is needed and opens Downloads, where the author does it (#6993).
      ...(personalizeHere && (personalizeReady || personalizeSetup) && personalizeReopenable(st)
        ? [
            {
              id: 'ai:personalize',
              keywords: 'rewrite starter sample words business brief draft local model',
              group: 'AI',
              icon: <Sparkles />,
              ...(personalizeReady || !personalizeSetup
                ? {
                    label: 'Personalize with AI…',
                    action: 'Answer a few questions and have the AI model on this computer rewrite the starter’s words',
                    run: () => (claimDialogFocus(), reopenPersonalize())
                  }
                : {
                    ...PERSONALIZE_SETUP[personalizeSetup],
                    run: () => setState({ modal: { kind: 'settings', tab: 'downloads' } })
                  })
            }
          ]
        : []),
      // Get started, once hidden, comes back from here (#951): only in a project that has the list.
      ...(getStartedHidden
        ? [
            {
              id: 'getstarted',
              label: 'Show Get started',
              keywords: 'first steps checklist help onboarding start',
              action: 'Show the Get started list in Pages',
              group: 'View',
              icon: <ListChecks />,
              run: () => showGetStarted()
            }
          ]
        : []),
      ...(pageSkipped
        ? [
            {
              id: 'getstarted-page',
              label: 'Bring back Add a page',
              keywords: 'get started first steps checklist skip one page',
              action: 'Ask for a new page in Get started again',
              group: 'View',
              icon: <ListChecks />,
              run: () => restorePageStep()
            }
          ]
        : []),
      ...(contactSkipped
        ? [
            {
              id: 'getstarted-contact',
              label: 'Bring back Add your contact details',
              keywords: 'get started first steps checklist skip phone email address',
              action: 'Ask for your contact details in Get started again',
              group: 'View',
              icon: <ListChecks />,
              run: () => restoreContactStep()
            }
          ]
        : []),
      {
        id: 'styles',
        label: 'Site styles',
        keywords: 'colors colours fonts typography spacing change theme',
        action: 'Open site styles',
        group: 'View',
        icon: <Palette />,
        run: () => openSiteStyles()
      },
      // Site settings (#2894), and each Site details field in it, focused.
      {
        id: 'settings:site',
        label: 'Site settings',
        keywords: 'site details website name description address language favicon publisher',
        action: 'Open Site settings',
        group: 'View',
        icon: <Settings2 />,
        run: () => void openSiteSettings()
      },
      ...SITE_DETAILS_ROWS.map((c) => ({
        id: `details:${c.field}`,
        label: c.label,
        keywords: c.keywords,
        action: `Open ${c.label} in Site settings`,
        kind: 'Site settings',
        group: 'View',
        icon: c.icon,
        run: () => void openSiteSettings(c.field)
      })),
      // Each of Site settings' sections opens from here (#1858, #2896), the way Redirects does (#1809): at a redirect being
      // written, else at Add redirect, which a site with none still has. A gated section is offered only where it shows.
      ...SITE_SECTIONS.filter((c) =>
        c.gate === 'endpoints'
          ? dev && !admitted
          : c.gate === 'host'
            ? !admitted
            : c.gate === 'deployment'
              ? (dev || (!!snap && runsOnNode(snap.state.site))) && !admitted
              : true
      ).map((c) => ({
        id: c.id,
        label: c.label,
        keywords: c.keywords,
        action: `Open ${c.label} in Site settings`,
        kind: 'Site settings',
        group: 'View',
        icon: c.icon,
        run: () => void openSiteSettings(null, { section: c.section, ...(c.focus ? { control: c.focus } : {}) })
      })),
      // The project's private brief, handover note and design lock (#2897), in Site settings' Project group.
      {
        id: 'project-name',
        label: 'Rename project',
        keywords: 'project name rename working copy recent projects title private',
        action: 'Open the project’s name in Site settings',
        kind: 'Site settings',
        group: 'Project',
        icon: <NotebookPen />,
        run: () => void openProjectSettings('projectName')
      },
      {
        id: 'brief',
        label: 'Project brief',
        keywords: 'project summary description working notes ai client audience goals private',
        action: 'Open the project brief in Site settings',
        kind: 'Site settings',
        group: 'Project',
        icon: <NotebookPen />,
        run: () => void openProjectSettings('description')
      },
      {
        id: 'brief-notes',
        label: 'AI working notes',
        keywords: 'project brief notes ai reads instructions client audience goals private',
        action: 'Open AI working notes in Site settings',
        kind: 'Site settings',
        group: 'Project',
        icon: <NotebookPen />,
        run: () => void openProjectSettings('notes')
      },
      {
        id: 'handover',
        label: 'Edit welcome note',
        keywords: 'client welcome handover note hand over private write',
        action: 'Open the welcome note in Site settings',
        kind: 'Site settings',
        group: 'Project',
        icon: <NotebookPen />,
        run: () => void openProjectSettings('handover')
      },
      // The note itself, as its client reads it (#5930), where there is one to read.
      ...(handoverNote(snap.state.handover).trim() || handoverPublication(snap.state.handover)
        ? [
            {
              id: 'welcome-note',
              label: 'Welcome note',
              keywords: 'client welcome handover note read instructions designer',
              action: 'Read the note left with this project',
              group: 'Project',
              icon: <Handshake />,
              run: showWelcomeNote
            }
          ]
        : []),
      {
        id: 'content-mode',
        label: 'Lock design…',
        keywords: 'content mode lock unlock design protect client editing',
        action: 'Open the design lock in Site settings',
        kind: 'Site settings',
        group: 'Project',
        icon: <ShieldCheck />,
        run: () => void openProjectSettings('contentMode')
      },
      // The project's to-do list (#1927, #2890), in the toolbar's Notes & tasks popover: shown, or ready for a new task.
      {
        id: 'tasks',
        label: 'Project tasks',
        keywords: 'to-do todo list checklist follow-up work remaining private',
        action: 'Open the to-do list in Notes & tasks',
        group: 'Project',
        icon: <ListTodo />,
        run: () => showProjectTasks(false)
      },
      ...(snap.readOnly
        ? []
        : [
            {
              id: 'add-task',
              shortcut: 'addTask' as const,
              label: 'Add a project task…',
              keywords: 'to-do todo new task checklist follow-up reminder',
              action: 'Type a new task in Notes & tasks',
              group: 'Project',
              icon: <ListTodo />,
              run: () => showProjectTasks(true)
            }
          ]),
      {
        id: 'find',
        shortcut: 'findReplace',
        label: 'Find and replace…',
        keywords: 'search words site content',
        action: 'Open Find and replace',
        group: 'Edit',
        icon: <Replace />,
        run: () => setState({ modal: { kind: 'find' } })
      },
      {
        id: 'alt-text',
        label: 'Review alt text…',
        keywords: 'alt text alternative description images pictures accessibility screen reader decorative',
        action: 'Open the alt text of every image',
        group: 'Edit',
        icon: <ScanText />,
        run: () => setState({ modal: { kind: 'alt-text' } })
      },
      {
        id: 'copy',
        shortcut: 'copy',
        label: 'Copy the selected section or element',
        group: 'Edit',
        icon: <ClipboardCopy />,
        run: () => void copySelection()
      },
      {
        id: 'paste',
        shortcut: 'paste',
        label: 'Paste the copied section or element',
        group: 'Edit',
        icon: <ClipboardPaste />,
        run: () => void pasteFromMenu()
      },
      ...SELECTION_COMMANDS.map(({ command, label, keywords, icon }) => ({
        id: `sel:${command}`,
        acts: command,
        shortcut: command,
        label,
        keywords,
        group: 'Edit',
        icon,
        run: () => runSelectionCommand(useStore.getState(), command, fromLayers)
      })),
      { id: 'undo', shortcut: 'undo', label: 'Undo', group: 'Edit', icon: <Undo2 />, run: () => projectHistory('undo') },
      { id: 'redo', shortcut: 'redo', label: 'Redo', group: 'Edit', icon: <Redo2 />, run: () => projectHistory('redo') },
      {
        id: 'newproject',
        shortcut: 'newProject',
        label: 'New project…',
        action: 'Start a new project',
        group: 'App',
        icon: <Plus />,
        run: () => sendCommand('new-project')
      },
      // Every design, installed and from the theme catalogue, in a view of its own over this project (#5145).
      {
        id: 'browsethemes',
        label: 'Browse themes',
        keywords: 'themes designs site kits templates catalogue catalog gallery',
        action: 'Open the Themes view',
        group: 'App',
        icon: <LayoutTemplate />,
        run: () => sendCommand('browse-themes')
      },
      // The one Import dialog (#3695) for the whole site: what it reads says where it goes (#3697), and beside it every
      // platform's ways in (#5458).
      {
        id: 'import',
        label: 'Import…',
        keywords:
          'wordpress export xml markdown folder posts pages website html zip page address url spreadsheet csv json records bring in migrate move connect',
        action: 'Choose a file or folder to import',
        group: 'Project',
        icon: <FileDown />,
        run: () => void importIntoSite()
      },
      // Each platform an author may be moving from, by name (#5458): Import opens with its ways in shown and focused. Its
      // name says what it does: a connection, a one-time copy, or (with both) bringing it in; its summary says which.
      ...IMPORT_PLATFORMS.map((p) => {
        const name = p.mark ? p.name : `${p.name[0].toLowerCase()}${p.name.slice(1)}`;
        const keeps = new Set(p.routes.map((r) => r.keeps));
        const how = keeps.size > 1 ? 'the ways in from' : keeps.has('sync') ? 'how to connect to' : 'how to import from';
        return {
          id: `import:${p.id}`,
          label: keeps.size > 1 ? `Bring in from ${name}…` : keeps.has('sync') ? `Connect to ${name}…` : `Import from ${name}…`,
          detail: p.summary,
          keywords: `${p.keywords} import connect migrate move bring in`,
          action: `Show ${how} ${name}`,
          group: 'Project',
          icon: p.mark ? <SourceMark source={p.mark} /> : <FileDown />,
          run: () => void importIntoSite(p.id)
        };
      }),
      // The narrower import tools (#5458), each opened where it lives.
      {
        id: 'import:figma',
        label: 'Import a Figma frame…',
        keywords: 'figma frame design link json section elements',
        action: 'Open Import from Figma in Insert',
        group: 'Project',
        icon: <Frame />,
        run: () => openImportTool('figma')
      },
      {
        id: 'import:webflow-paste',
        label: 'Paste a Webflow section…',
        keywords: 'webflow designer section copy paste xscp',
        action: 'Open Paste from Webflow',
        group: 'Project',
        icon: <ClipboardPaste />,
        run: () => setState({ modal: { kind: 'webflow-paste', opener: dialogOpener() } })
      },
      {
        id: 'import:tokens',
        label: 'Import design tokens…',
        keywords: 'tokens dtcg figma variables style dictionary colors fonts json',
        action: 'Choose a design tokens file for Site styles',
        group: 'Project',
        icon: <Palette />,
        run: () => openImportTool('tokens')
      },
      {
        id: 'import:picture-url',
        label: 'Import pictures by address…',
        keywords: 'image images picture photo url address web link download assets',
        action: 'Open Import from URL in Assets',
        group: 'Project',
        icon: <ImageDown />,
        run: () => openImportTool('picture-url')
      },
      {
        id: 'openproject',
        shortcut: 'openProject',
        label: 'Open project…',
        action: 'Choose a project to open',
        group: 'App',
        icon: <FolderOpen />,
        run: () => sendCommand('open-project')
      },
      // Edit and Preview are the canvas's, as the toolbar's Mode switch is: not offered while the canvas is covered (#2887).
      ...(covered
        ? []
        : [
            {
              id: 'preview',
              shortcut: 'switchMode' as const,
              label: mode === 'edit' ? 'Switch to preview' : 'Switch to editing',
              keywords: 'edit preview mode',
              action: undefined,
              group: 'View',
              icon: <Eye />,
              run: () => setMode(useStore.getState().mode === 'edit' ? 'preview' : 'edit')
            },
            // The canvas's zoom (#4198), as the toolbar's Zoom menu and its keys set it, from the zoom when chosen.
            {
              id: 'zoom-in',
              shortcut: 'zoomIn' as const,
              label: 'Zoom in',
              keywords: 'canvas zoom bigger larger magnify scale',
              group: 'View',
              icon: <ZoomIn />,
              run: () => void runCanvasCommand('zoom-in')
            },
            {
              id: 'zoom-out',
              shortcut: 'zoomOut' as const,
              label: 'Zoom out',
              keywords: 'canvas zoom smaller scale',
              group: 'View',
              icon: <ZoomOut />,
              run: () => void runCanvasCommand('zoom-out')
            },
            {
              id: 'zoom-fit',
              shortcut: 'zoomFit' as const,
              label: 'Zoom to fit the window',
              keywords: 'canvas zoom fit window scale',
              group: 'View',
              icon: <Scan />,
              run: () => void runCanvasCommand('zoom-fit')
            },
            {
              id: 'zoom-100',
              shortcut: 'zoom100' as const,
              label: 'Zoom to 100%',
              keywords: 'canvas zoom actual size 100 percent scale',
              group: 'View',
              icon: <Percent />,
              run: () => void runCanvasCommand('zoom-100')
            },
            // Hide sidebar and fit page (#6781): the sidebar's list put away and the page fitted beside the Inspector.
            ...(pageRoomShown(useStore.getState()) || pageRoomOffered(useStore.getState())
              ? [
                  {
                    id: 'page-room',
                    shortcut: 'pageRoom' as const,
                    label: pageRoomShown(useStore.getState())
                      ? `Show ${roomListName(useStore.getState().pageRoom?.leftTab)} again`
                      : 'Hide sidebar and fit page',
                    keywords: 'canvas zoom bigger larger more room fit page focus layers laptop legible read',
                    group: 'View',
                    icon: <Scan />,
                    run: () => void runCanvasCommand('page-room')
                  }
                ]
              : []),
            // The column grid over the page (#4514), Edit's alone and never Component Studio's, as Zoom's menu and its key
            // show and hide it.
            ...(mode === 'edit' && !studio
              ? [
                  {
                    id: 'column-grid',
                    shortcut: 'columnGrid' as const,
                    label: gridShown ? 'Hide the column grid' : 'Show the column grid',
                    keywords: 'canvas columns grid guides layout align alignment overlay',
                    group: 'View',
                    icon: <Columns3 />,
                    run: () => void runCanvasCommand('column-grid')
                  }
                ]
              : []),
            {
              id: 'column-grid-settings',
              label: 'Column grid settings…',
              keywords: 'canvas columns grid guides gutter margin max width',
              group: 'View',
              icon: <Columns3 />,
              // The toolbar's settings popover (#4895), once the menu has put focus back.
              run: () => void requestAnimationFrame(() => setState({ columnGridOpen: true }))
            },
            {
              id: 'column-grid-snap',
              label: gridSnap ? 'Turn off snap to grid' : 'Turn on snap to grid',
              keywords: 'canvas columns grid snap snapping magnetic align handles',
              group: 'View',
              icon: <Magnet />,
              run: () => setColumnGrid({ snap: !gridSnap })
            },
            // The page at Desktop, Tablet and Phone beside the canvas (#5380), as Zoom's menu shows and hides it.
            ...(compareSizes || compareAllowed
              ? [
                  {
                    id: 'compare-sizes',
                    label: compareSizes ? 'Hide Compare sizes' : 'Compare sizes',
                    keywords: 'compare sizes screen desktop tablet phone mobile responsive side by side viewports widths',
                    group: 'View',
                    icon: <Columns2 />,
                    run: () => void toggleSizeCompare()
                  },
                  // Every size's page brought to the canvas's selection at once (#5874), in Edit with something selected.
                  ...(compareSizes && compareAllowed && mode === 'edit' && compareSelected
                    ? [
                        {
                          id: 'compare-sizes-show-selection',
                          label: 'Show selection in Compare sizes',
                          keywords: 'compare sizes scroll find locate reveal selected section desktop tablet phone responsive',
                          group: 'View',
                          icon: <Crosshair />,
                          run: () => void showCompareSelection()
                        }
                      ]
                    : [])
                ]
              : [])
          ]),
      {
        id: 'desktop',
        label: 'Preview at desktop width',
        group: 'View',
        icon: <Monitor />,
        run: () => previewSize('desktop')
      },
      // After Desktop: a search for the desktop width, which names both, opens Desktop first.
      {
        id: 'wide',
        label: 'Preview at wide desktop width',
        keywords: `preview ${VIEWPORT_PRESETS.wide} large widescreen`,
        group: 'View',
        icon: <WideMonitor />,
        run: () => previewSize('wide')
      },
      { id: 'tablet', label: 'Preview at tablet width', group: 'View', icon: <Tablet />, run: () => previewSize('tablet') },
      { id: 'phone', label: 'Preview at phone width', group: 'View', icon: <Smartphone />, run: () => previewSize('phone') },
      // The next size down or up (#6985), after the named ones so a search for a size opens that size first. Design
      // Variations picks its own width, so they are not offered over it.
      ...(designVariationsShown(useStore.getState())
        ? []
        : [
            {
              id: 'size-narrower',
              shortcut: 'sizeNarrower' as const,
              label: 'Preview at the next narrower size',
              keywords: 'canvas preview width screen size smaller step',
              group: 'View',
              icon: <Smartphone />,
              run: () => void runCanvasCommand('size-narrower')
            },
            {
              id: 'size-wider',
              shortcut: 'sizeWider' as const,
              label: 'Preview at the next wider size',
              keywords: 'canvas preview width screen size bigger larger step',
              group: 'View',
              icon: <WideMonitor />,
              run: () => void runCanvasCommand('size-wider')
            }
          ]),
      {
        id: 'export',
        shortcut: 'publish',
        label: 'Publish or export your website…',
        keywords: 'export publish deploy host upload download zip folder',
        action: 'Open Publish',
        group: 'Project',
        icon: <Upload />,
        run: () => setState({ modal: { kind: 'export' } })
      },
      // “Export files” is the tab's name. A request for files should land there even if the last visit was to Publish.
      {
        id: 'export-files',
        label: 'Open Export files…',
        keywords: 'download folder zip handoff editable project',
        action: 'Choose website files or an editable project',
        group: 'Project',
        icon: <FileDown />,
        run: () => setState({ modal: { kind: 'export', tab: 'files' } })
      },
      // After Publish: both start with the word, and a tie goes to the one listed first, so "Publish" + Enter opens Publish.
      {
        id: 'publish-posts-live',
        label: 'Publish the site with each post',
        keywords: 'publish post blog live site host automatically one click writer update add to next publish',
        action: 'Open the setting in Site settings',
        kind: 'Site settings',
        group: 'Project',
        icon: <Upload />,
        run: () => void openProjectSettings('publishPostsLive')
      },
      // Both are the host's own (#1809): a guest in someone else's live session has neither Export nor Share.
      ...(remote
        ? []
        : [
            // Publish changes (#2650): to the project's host in one click once it has one.
            ...(oneClick
              ? [
                  {
                    id: 'publish-changes',
                    shortcut: 'publishChanges' as const,
                    label: 'Publish changes',
                    keywords: 'publish deploy host upload live update',
                    action: 'Publish to the host',
                    group: 'Project',
                    icon: <Upload />,
                    run: publishChanges
                  }
                ]
              : []),
            {
              id: 'client-review',
              label: 'Client review pages…',
              keywords: 'pictures screenshots capture edition round share client',
              action: 'Open Client review',
              group: 'Project',
              icon: <FileImage />,
              run: () => {
                const opening = useStore.getState().snapshot?.workspaceKey;
                if (opening) setState({ modal: { kind: 'client-review', opening, opener: openedFrom } });
              }
            },
            // Opened once the menu has closed, so the popover's focus lands in it and not on the dialog going away.
            {
              id: 'share',
              label: 'Share a live session…',
              keywords: 'invite link collaborate guests',
              action: 'Open Share',
              group: 'Project',
              icon: <Radio />,
              run: () => void requestAnimationFrame(() => openShareAt('live'))
            }
          ]),
      // The installed manual, as Help → Studio Help opens it. It is handed what the menu was opened from, so closing the
      // reader returns focus there rather than to the menu's field, which has gone.
      {
        id: 'studio-help',
        label: 'Studio Help',
        keywords: 'manual documentation docs guide instructions how to',
        action: 'Search the manual on this computer',
        group: 'App',
        icon: <CircleHelp />,
        run: () => setState({ modal: { kind: 'help', opener: openedFrom } })
      },
      {
        id: 'keyboard-shortcuts',
        shortcut: 'keyboardShortcuts',
        label: 'Keyboard shortcuts',
        keywords: 'keys keybindings hotkeys reference cheat sheet help',
        action: 'Show every keyboard shortcut in App settings',
        group: 'App',
        icon: <Keyboard />,
        run: () => setState({ modal: KEYBOARD_SHORTCUTS })
      },
      {
        id: 'settings',
        shortcut: 'appSettings',
        label: 'App settings…',
        keywords: 'settings preferences keybindings dark mode light mode appearance theme developer mode external editor',
        action: 'Open App settings',
        group: 'App',
        icon: <Settings />,
        run: () => setState({ modal: { kind: 'settings' } })
      },
      {
        id: 'backups',
        label: 'Backups',
        keywords: 'back up now backup automatic schedule folder',
        action: 'Open backup settings for this project',
        group: 'Project',
        icon: <HardDrive />,
        run: () => void openProjectSettings('backups')
      },
      {
        id: 'history',
        label: 'Version history…',
        keywords: 'history saved versions restore rollback',
        action: 'Open Saved versions',
        group: 'Project',
        icon: <History />,
        run: () => setState({ modal: { kind: 'history', tab: 'versions' } })
      },
      // The undo list, named apart from the saved versions (#4217).
      {
        id: 'change-history',
        label: 'Change history…',
        keywords: 'history changes undo steps',
        action: 'Open History at Changes',
        group: 'Project',
        icon: <Undo2 />,
        run: () => setState({ modal: { kind: 'history' } })
      },
      // With AI features off it opens at their switch (#3385), and leads a search for AI (rankOf).
      {
        id: 'settings-ai',
        label: 'AI assistant settings…',
        keywords: 'ai features turn on off enable disable api key openai anthropic local model provider assistant',
        action: aiOn ? 'Open App settings at AI assistant' : 'Open App settings at the AI features switch',
        group: 'App',
        icon: <Settings />,
        run: () => setState({ modal: { kind: 'settings', tab: 'ai', ...(aiOn ? {} : { focus: 'ai-features' as const }) } })
      },
      {
        id: 'save-version',
        label: 'Save version…',
        keywords: 'saved versions save a version of the site snapshots snapshot git',
        action: 'Name a version to save',
        group: 'Project',
        icon: <BookmarkPlus />,
        run: () => setState({ modal: { kind: 'history', tab: 'versions' } })
      },
      {
        id: 'health',
        label: 'Project health…',
        keywords:
          'warnings errors problems broken links contrast accessibility a11y alt text sample content seo check review before publishing before you publish',
        action: 'Open Project health',
        group: 'Project',
        icon: <Stethoscope />,
        run: () => setState({ modal: { kind: 'health' } })
      },
      // The project's own code, its checks and its tests (#1483), with Developer mode on, for a project on this computer.
      ...(dev && !remote
        ? [
            {
              id: 'code-workspace',
              label: 'Code workspace…',
              keywords: 'code files editor developer svelte typescript helpers endpoints hooks tests vitest checks vscode cursor',
              action: 'Open the code workspace',
              group: 'Project',
              icon: <FileCode2 />,
              run: () => setState({ modal: { kind: 'code-workspace' } })
            },
            // The project's npm packages (#4631): listed, checked, looked up on npm and added.
            {
              id: 'packages',
              label: 'Packages…',
              keywords: 'npm packages dependencies node modules install add update remove registry library libraries peer',
              action: 'Open Packages',
              group: 'Project',
              icon: <Package />,
              run: () => setState({ modal: { kind: 'packages' } })
            }
          ]
        : []),
      {
        id: 'outline',
        label: 'Show the page outline',
        keywords: 'headings',
        action: 'Show the outline',
        group: 'View',
        icon: <ListTree />,
        run: () => openOutline()
      },
      // The sidebar's views, as the rail opens them.
      ...LEFT_TABS.map((t) => ({
        id: `panel:${t.id}`,
        label: `Show the ${t.label} panel`,
        keywords: `left sidebar panel view ${PANEL_WORDS[t.id] ?? ''}`,
        group: 'View',
        icon: t.icon,
        run: () =>
          // Content's sidebar put away for its Table view (#5308): shown beside the table.
          t.id === 'posts' && entryTableTakesSidebar(useStore.getState())
            ? setState(sidebarBesideTable)
            : keepingPages(() => setState(viewChoice(useStore.getState(), t.id)))
      })),
      // Found by what it will do now, so "hide the sidebar" never offers to show it.
      {
        id: 'sidebar',
        shortcut: 'toggleSidebar',
        label: sidebarShows ? 'Hide the sidebar' : 'Show the sidebar',
        keywords: sidebarShows ? 'hide close left sidebar panels' : 'show open left sidebar panels',
        group: 'View',
        icon: <PanelLeft />,
        run: toggleSidebar
      },
      // The right panel's Inspector (#4196), brought forward from Site styles, the AI column or a hidden panel.
      {
        id: 'inspector',
        label: 'Inspector',
        keywords: 'properties right panel show open',
        action: 'Show the Inspector',
        group: 'View',
        icon: <SlidersHorizontal />,
        run: () => setState({ rightTab: 'inspect', dockOpen: true })
      },
      {
        id: 'dock',
        shortcut: 'toggleRightPanel',
        label: dockOpen ? 'Hide the right panel' : 'Show the right panel',
        keywords: 'show hide right panel',
        group: 'View',
        icon: <PanelRight />,
        run: toggleRightPanel
      },
      // Out of a View as preview (#5206), back to the author's own editor.
      ...(viewing
        ? [
            {
              id: 'view-as:author',
              shortcut: 'backToAuthor' as const,
              label: 'Back to Author view',
              keywords: 'view as preview role content mode copy editor client exit leave',
              group: 'View',
              icon: <Undo2 />,
              run: () => void backToAuthor()
            }
          ]
        : []),
      // Closing the host's project is leaving its live session, as the toolbar's App menu says it. Close project's key
      // is no way out of it (the menu's Close Project is this computer's own project's), so the row shows none.
      sessionRole
        ? {
            id: 'close',
            label: 'Leave live session…',
            keywords: 'close project exit',
            action: 'Leave the live session',
            group: 'App',
            icon: <LogOut />,
            run: () => void confirmLeaveLive()
          }
        : {
            id: 'close',
            shortcut: 'closeProject',
            label: 'Close project',
            group: 'Project',
            icon: <LogOut />,
            run: () => void closeProject()
          }
    ];
    // AI features off (#3385) take every AI command with them, as a View as preview (#5206) does, with what publishes,
    // shares or restores the project: each waits for Author view.
    const offered = aiOn && !viewing ? all : all.filter((c) => !AI_COMMANDS.has(c.id) && !(viewing && PREVIEW_HELD_COMMANDS.has(c.id)));
    if (role) return offered.filter((c) => guestCommand(c.id, role, !snap.readOnly));
    // Content mode (#2403) runs nothing that only changes the design or how the site is arranged. Those are locked:
    // left out at rest, and listed unavailable when searched for, so a search for one says why rather than finding nothing.
    // The design lock's own command becomes the way to unlock it.
    if (contentMode(snap)) {
      const sections = new Set<string>(SITE_SECTIONS.map((c) => c.id));
      return offered.map((c) =>
        c.inserts || c.acts || sections.has(c.id) || c.id.startsWith('studio:') || c.id.startsWith('details:') || DESIGN_COMMANDS.has(c.id)
          ? { ...c, locked: true }
          : c.id === 'content-mode' && viewing
            ? // Viewing the editor as Content mode (#5206): the lock is the project's own, and the way out is Author view.
              { ...c, locked: true }
            : c.id === 'content-mode'
              ? // Asked here, as the toolbar's Project menu asks it, rather than in Site settings.
                {
                  ...c,
                  id: 'content-mode',
                  label: 'Unlock design editing…',
                  keywords: `${c.keywords ?? ''} unlock`,
                  action: 'Unlock design editing',
                  kind: 'Design is locked',
                  icon: <LockOpen />,
                  run: () => void setContentMode(false)
                }
              : c
      );
    }
    return offered;
  }, [
    snap,
    mode,
    dockOpen,
    leftTab,
    sidebarShows,
    dev,
    remote,
    oneClick,
    admitted,
    role,
    viewing,
    sessionRole,
    getStartedHidden,
    pageSkipped,
    contactSkipped,
    selection,
    slotTarget,
    pageId,
    definitionId,
    template,
    editIndex,
    keyEdits,
    covered,
    aiOn,
    noAi,
    personalizeHere,
    personalizeReady,
    personalizeSetup,
    gridShown,
    studio,
    compareSizes,
    compareAllowed,
    compareSelected
  ]);
  // Pages that share a title, by id, with the address that tells them apart.
  const clashing = useMemo(() => {
    const pages = snap ? pageChoices(snap.state) : [];
    return new Map(pages.filter((p) => pages.some((o) => o.id !== p.id && o.title === p.title)).map((p) => [p.id, p.address]));
  }, [snap]);
  // Today, as this render finds it: a search is asked again on a new day (see SearchAnswer's day).
  const today = new Date().toDateString();
  // What is already on the site comes before what can be added: the sections placed on each page, the collections and
  // entries the search names (#2297), and a few of the words and destinations it finds (the full list is in Find and
  // replace). The project worker looks for them (#4298), away from this thread, once something is typed: the commands
  // are listed at once, and these join them when it answers. Until it answers the search as typed now, the answer to
  // the one before stays listed, while the project is the same: a change to it could have taken away what those open.
  const searching = !!q.trim();
  const projectState = snap?.state;
  const [answer, setAnswer] = useState<SearchAnswer | null>(null);
  useEffect(() => {
    if (!projectState || !q.trim()) return;
    const asking = new AbortController();
    let again = true;
    const ask = () =>
      projectWorker.ask(commandSearch, { query: q, role }, { signal: asking.signal }).then(
        (result) => {
          if (!asking.signal.aborted) setAnswer({ q, state: projectState, role, result, day: today });
        },
        (e: unknown) => {
          if (asking.signal.aborted) return;
          // The themes changed as it was asked (a change to the project asks again by itself), or the worker was closed
          // under it by another project taking its place: asked once more, of the worker that is there now.
          if (e instanceof ProjectQueryError && (e.reason === 'stale' || e.reason === 'closed') && again) {
            again = false;
            void ask();
            return;
          }
          // Not found: the commands are what this search lists, and an Enter held for its first row is let go rather
          // than run on rows the search never ranked (one held for a chosen row still runs it, if it is listed).
          if (heldEnter.current?.row === null) heldEnter.current = null;
          setAnswer({ q, state: projectState, role, result: NO_ANSWER, failed: true, day: today });
        }
      );
    void ask();
    return () => asking.abort();
  }, [projectState, role, q, today]);
  // An answer from another day is not this one's, whatever its text: the search is asked again before Enter runs a row.
  const listedAnswer = searching && answer && answer.state === projectState && answer.role === role && answer.day === today ? answer : null;
  // Whether the worker is still looking for what is typed now.
  const pending = searching && !!projectState && listedAnswer?.q !== q;
  const result = listedAnswer?.result ?? NO_ANSWER;
  // An entry's Scheduled badge goes once its time comes, with the menu open (#5504).
  const scheduleTick = useScheduleTick();
  const contentRows = useMemo<Cmd[]>(() => {
    // A fold that would hide one match shows it instead.
    const { targets, targetTotal } = result;
    const shown = targets.slice(0, targetTotal <= contentLimit + 1 ? targetTotal : contentLimit);
    const rows = shown.map((t): Cmd => ({
      id: t.entryId ? `entry:${t.collectionId}:${t.entryId}` : `collection:${t.collectionId}`,
      verb: 'Open ',
      label: `Open ${t.name}`,
      detail: t.address,
      // An entry says its collection and address on a line of their own, with its slug when it has no page.
      place: t.entryId
        ? { head: t.collectionName, address: t.address, tail: '', field: t.address || !t.slug ? undefined : t.slug }
        : undefined,
      status: t.entryId ? entryBadge(projectState, t.collectionId, t.entryId) : undefined,
      kind: t.entryId ? undefined : t.address ? 'Manage entries' : 'Collection',
      action: t.entryId ? 'Open entry' : 'Open collection list',
      rank: t.rank,
      group: 'Content',
      icon: t.entryId ? <Newspaper /> : <Library />,
      run: () => void openFromMenu(t.collectionId, t.entryId)
    }));
    const more = Math.min(targetTotal, CONTENT_MAX) - shown.length;
    const next = more <= 25 ? more : 24;
    if (more > 0)
      rows.push({
        id: 'entry:more',
        label: `Show ${next} more ${next === 1 ? 'match' : 'matches'}`,
        rank: 3.5,
        stay: true,
        group: 'Content',
        icon: <ChevronDown />,
        run: () => setContentLimit((n) => n + 24)
      });
    return rows;
  }, [result, contentLimit, projectState, scheduleTick]);
  // The search the content and section results below were worked out for (the benchmark's `cmdk.results`).
  const foundFor = listedAnswer?.q ?? q;
  const found = useMemo<Cmd[]>(() => {
    const t = q.trim();
    if (!snap || !t) return [];
    // The levels after the page or collection, broad to narrow: the last is the field the words are in (a field in a list
    // item names its item too, "Images › Kitchen › Alt text", so only its own name is the field).
    const trail = (owner: { kind: string; id: string }, where: string, levels: string[] = [], entry = false): Trail => {
      const parts = levels.flatMap((part) => part.split(' › '));
      return {
        head: where,
        address: owner.kind === 'page' ? clashing.get(owner.id) : undefined,
        tail: parts
          .slice(0, -1)
          .map((part) => ` › ${part}`)
          .join(''),
        field: parts.at(-1),
        entry
      };
    };
    const { sections, sectionTotal } = result;
    // A fold that would hide one section shows it instead.
    const placed = sections.slice(0, sectionTotal <= sectionLimit + 1 ? sectionTotal : sectionLimit).map((x) => {
      const { owner } = x.ref;
      // By the element, not its place in the list: a row the next answer puts where it was is another row.
      const element = `${owner.kind}-${owner.id}-${x.ref.nodeId}`;
      return {
        id: `sec:${element}:${x.label}`,
        label: x.name,
        // Always the section first and its page under it, so the two lines mean the same thing on every row.
        place: trail(owner, x.where),
        rank: x.rank,
        onSite: true,
        group: 'On the site',
        icon: <Component />,
        selects: () => {
          const st = useStore.getState();
          // The header or footer shows on the current page when it has it; else on the first page that does.
          const now = st.snapshot?.state ?? snap.state;
          const pageId =
            x.pageId ??
            (x.ref.owner.kind === 'shell'
              ? pageShowing(now, x.ref.owner.id, st.pageId, x.ref.instancePath[0] ?? x.ref.nodeId)
              : undefined) ??
            null;
          if (!pageId) return (toast(`No page shows ${partName(x.ref.owner.id)}.`, 'info'), null);
          // Shown on the page, also when it is selected already and has been scrolled away from (issue #902).
          revealSection(pageId, x.ref);
          return x.ref;
        }
      };
    });
    const more = sectionTotal - placed.length;
    // Names what the next press reveals, not everything left (a single section left over is revealed with the rest).
    const next = more <= 25 ? more : 24;
    const showMore: Cmd[] =
      more > 0
        ? [
            {
              id: 'sec:more',
              label: `Show ${next} more ${next === 1 ? 'section' : 'sections'}`,
              onSite: true,
              stay: true,
              rank: 3,
              group: 'On the site',
              icon: <ChevronDown />,
              run: () => setSectionLimit((n) => n + 24)
            }
          ]
        : [];
    const { previews, inContent, elsewhere } = result;
    const words = previews.map((m) => {
      // Keeps the match near the start of the row, so a long run of words before it cannot push it out of view.
      const lead = m.before.length > 30 ? `…${m.before.slice(-28).replace(/^\S*\s+/, '')}` : m.before;
      const snippet = `${lead}${m.match}${m.after}`.slice(0, 90);
      const link = m.kind === 'link';
      // A part of the place named for the words found (an item titled by its own text) would only repeat the row above it.
      const text = fold(`${m.before}${m.match}${m.after}`);
      const own = (part: string | undefined) => !!part && !link && text.startsWith(fold(part.replace(/…$/, '')));
      return {
        id: `find:${m.id}`,
        label: link ? `Links to ${snippet}` : snippet,
        // Words in an entry say their collection first, then the entry and its field, broad to narrow as a page's do.
        place: m.field.entry
          ? trail(
              m.field.owner,
              m.field.section,
              [m.field.where, m.field.label].filter((part, i, all) => part !== (i ? all[i - 1] : m.field.section)),
              true
            )
          : trail(
              m.field.owner,
              m.field.where,
              [m.field.section, m.field.label].filter((part, i, all) => part !== (i ? all[i - 1] : m.field.where) && !own(part))
            ),
        placeFirst: link,
        rank: 3,
        onSite: true,
        group: m.field.where,
        icon: m.kind === 'link' ? <Link2 /> : <TextSearch />,
        run: () => openContentMatch(m.field, m.writer)
      };
    });
    // A search that looked through the content and found nothing has nothing more to show in Find and replace. One
    // wording whether Find and replace has more than these previews or the same ones with room to change them; the
    // footer says where Enter goes.
    const searchAll: Cmd[] =
      inContent || t.length < 2 || elsewhere
        ? [
            {
              id: 'find:all',
              label: `Search all site content for “${t}”`,
              onSite: true,
              rank: 4,
              group: 'Edit',
              icon: <Search />,
              run: () => setState({ modal: { kind: 'find', query: t } })
            }
          ]
        : [];
    return [...placed, ...showMore, ...words, ...searchAll];
  }, [snap, q, result, clashing, sectionLimit]);
  const typed = q.trim().toLowerCase();
  // The search as names and addresses are compared with it: case and accents never stop a match ("zurich" finds Zürich).
  const folds = fold(q.trim());
  const history = snap?.history;
  // Copy and Paste act on the page being edited (Paste also inside a component edited everywhere), from what is
  // selected there and what was copied.
  const editing = useStore((s) => s.mode === 'edit');
  const copyable = useStore((s) => s.mode === 'edit' && !s.definitionMode && planLayers(s)?.group.owner.kind === 'page');
  const pasteable = useStore((s) => !!copiedHere(s));
  const refusals = useStore(
    useShallow((s) => Object.fromEntries(SELECTION_COMMANDS.map(({ command }) => [command, selectionRefusal(s, command)])))
  );
  const inspecting = useStore((s) => rightRailPressed(s, 'inspect') && !focusWritingShown(s));
  // The page under the post writer or the SEO view, or behind a post's preview, is out of sight: nothing is copied from
  // it, pasted into it or inserted on it (#578, #700).
  const workspace = useStore(activeWorkspace);
  // Assets widened over the canvas puts the page out of sight the same way (#5228).
  const assetsWide = useStore(assetsExpandedShown);
  // The page on screen: none while a workspace or Assets is in front of it, so going to the page under it is offered.
  const at = useStore(pageAddress);
  const previewed = snap && at !== null ? previewPlace(snap.state, at) : null;
  // A collection's layout open on the canvas covers the page under it: no page is current then, as in Pages, where the
  // layout is marked under Collections instead.
  const inLayout = !!template;
  const pageShown =
    workspace || assetsWide
      ? null
      : previewed
        ? previewed.kind === 'index'
          ? indexRowId(previewed.collectionId)
          : null
        : inLayout
          ? null
          : pageId;
  const readOnly = !!snap?.readOnly;
  const importBusy = useStore(() => importReadBusy());
  const unavailable = (c: Cmd) => {
    if (c.locked) return 'Design locked';
    if (c.id === 'undo') return history?.canUndo ? undefined : (history?.undoBlocked ?? 'Nothing to undo');
    if (c.id === 'redo') return history?.canRedo ? undefined : (history?.redoBlocked ?? 'Nothing to redo');
    if (workspace === 'seo' && (c.id === 'copy' || c.id === 'paste' || c.acts || c.inserts || isPresetCommand(c.id)))
      return 'Not in the SEO view';
    if (workspace === 'site' && (c.id === 'copy' || c.id === 'paste' || c.acts || c.inserts || isPresetCommand(c.id)))
      return 'Not in Site settings';
    if (c.id === 'settings:site' && workspace === 'site') return 'Already open';
    if (c.id === 'outline' && presetIndex) return 'This index uses a ready-made layout';
    if (workspace === 'write' && isPresetCommand(c.id)) return 'Not while writing a post';
    if (assetsWide && (c.id === 'copy' || c.id === 'paste' || c.acts || c.inserts || isPresetCommand(c.id)))
      return 'Not while Assets is expanded';
    if (workspace && (c.id === 'copy' || c.id === 'paste' || c.acts || c.inserts))
      return workspace === 'write' ? 'Not while writing a post' : 'Not while previewing a post';
    if (c.inserts) return readOnly ? 'Read-only' : role && !guestInsertsOn(currentOwner()) ? 'Only on a page in a live session' : c.refused;
    // A page tool listed beside a post's preview still has something to do: bring the page back.
    if (c.id === `panel:${leftTab}` && !(tablePutAway && leftTab === 'posts') && (!workspace || workspaceFor(leftTab)))
      return 'Already open';
    if (c.id === 'copy') return !editing ? 'Edit mode only' : copyable ? undefined : 'Nothing to copy';
    if (c.acts) return refusals[c.acts];
    if (c.id === 'inspector') return inspecting ? 'Already open' : undefined;
    if ((c.id === 'newpage' || c.id === 'newcollection' || c.id === 'newcode') && readOnly) return 'Read-only';
    // The files an import reads are the project's own computer's (#1964); one read at a time (#3691).
    if (c.id === 'import:webflow-paste' || c.id === 'import:picture-url') return readOnly ? 'Read-only' : undefined;
    if (c.id === 'import:figma' || c.id === 'import:tokens')
      return remote || role !== null ? 'Not in a live session' : readOnly ? 'Read-only' : undefined;
    if (c.id === 'import' || c.id.startsWith('import:'))
      return remote || role !== null ? 'Not in a live session' : readOnly ? 'Read-only' : importBusy ? IMPORT_READ_BUSY : undefined;
    if (c.id === 'paste') return !editing ? 'Edit mode only' : !pasteable ? 'Nothing copied' : readOnly ? 'Read-only' : undefined;
    return undefined;
  };
  // A page answers by its title, its whole label, or the last part of its address ("faq" is the page at /faq/). A
  // command that cannot run now never outranks one that can.
  // Below every exact answer, the disabled ones included, and above only the AI hand-offs.
  const NEAR_RANK = 4.5; // 4.75 where it cannot run now
  let nearIds = new Set<string>();
  const rankOf = (c: Cmd) => {
    if (c.rank !== undefined) return c.rank;
    // A near miss ("stlyes") answers after everything that matched as typed, whatever else ranks it.
    if (nearIds.has(c.id)) return NEAR_RANK + (unavailable(c) && !c.locked ? 0.25 : 0);
    // With AI features off, a search for AI finds the way to turn them back on first (#3385).
    if (c.id === 'settings-ai' && !aiOn && /(^| )ai( |$)/.test(folds)) return 0;
    // A command Content mode locks still answers a search that names it, so the reason shows where the author looks;
    // every other command that cannot run now never outranks one that can.
    if (unavailable(c) && !c.locked) return 4;
    // A tie goes to the command that can run.
    const own = strength(nameOf(c), folds) + (c.locked ? 0.05 : 0);
    if (!c.id.startsWith('page:')) return own;
    return Math.min(titleRank(c), lastRank(c));
  };
  const titleRank = (c: Cmd) => Math.min(strength(nameOf(c), folds), strength(fold(c.label), folds));
  // Same-title pages tie on their title; the one whose address ends in the search goes first ("portfolio" → /portfolio/).
  const lastRank = (c: Cmd) => {
    const last = c.id.startsWith('page:') ? (c.detail ?? '').split('/').filter(Boolean).pop()?.replace(/-/g, ' ') : undefined;
    return last ? strength(fold(last), folds) : 3;
  };
  // A locked command is listed only when the search names it, or gives one of its other names in full ("typography"),
  // never for a word that merely starts one ("add" in "addresses"), so a "can't" is only ever said about what was asked
  // for. Of things to insert, the closest few.
  const namesLocked = (c: Cmd) => {
    const aliases = fold(c.keywords ?? '').split(/[^\p{L}\p{N}]+/u);
    const words = fold(q.trim()).split(/\s+/).filter(Boolean);
    return words.length > 0 && words.every((w) => matchesWords(w, commandText(c.label, c.detail)) || aliases.includes(w));
  };
  const insertCut = new Set(
    cmds
      .filter((c) => c.locked && c.inserts && namesLocked(c))
      .map((c, i) => ({ c, i, r: strength(nameOf(c), fold(q.trim())) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .slice(0, LOCKED_INSERTS)
      .map((x) => x.c)
  );
  const searchedBy = (c: Cmd) => `${commandText(c.label, c.detail)} ${c.keywords ?? ''}`;
  const exactNames = cmds.filter((c) => (c.locked ? namesLocked(c) && (!c.inserts || insertCut.has(c)) : matchesWords(q, searchedBy(c))));
  // A slip of the fingers still finds a command, page, section or Insert item by name or keyword, after the exact ones.
  // A command Content mode locks is found by its name alone, as it is when typed right, so the lock is explained.
  const nearNames = typed
    ? cmds.filter(
        (c) =>
          !exactNames.includes(c) &&
          (c.locked ? !c.inserts && matchesNear(q, commandText(c.label, c.detail)) : matchesNear(q, searchedBy(c)))
      )
    : [];
  nearIds = new Set(nearNames.map((c) => c.id));
  const byName = [...exactDetailFirst(exactNames, q), ...nearNames];
  // In a View as preview (#5206), the way out of a locked command is the author's own editor, not the project's lock.
  const unlock = cmds.find((c) => c.id === (viewing ? 'view-as:author' : 'content-mode'));
  const answered = [...byName, ...contentRows];
  // A short search lists first what shows it in its name, in every group; the things to insert that it finds only by a
  // keyword wait behind a Show more row in Insert, which opens them up in its place.
  const keywordOnly =
    typed && folds.length <= SHORT_SEARCH && insertsFor !== q
      ? byName.filter((c) => c.inserts && !c.locked && !nearIds.has(c.id) && strength(nameOf(c), folds) === 3)
      : [];
  const searched: Cmd[] =
    keywordOnly.length && answered.some((c) => !keywordOnly.includes(c))
      ? [
          ...answered.filter((c) => !keywordOnly.includes(c)),
          {
            id: 'ins:more',
            label: `Show ${keywordOnly.length} more to insert`,
            group: 'Insert',
            stay: true,
            icon: <ChevronDown />,
            // After every thing to insert the search names, those that cannot be placed now included.
            rank: 4.4,
            run: () => setInsertsFor(q)
          }
        ]
      : answered;
  // With nothing typed, a few pages (not the one already open) and a few things to insert, each with a row that opens
  // up the rest in place, so the commands are in view too. The opened rows take the "Show more" row's place, so the
  // highlight lands on the first of them.
  // A Show more row names what it reveals within the row cap.
  const restRows = (items: Cmd[], limit: number, open: boolean, more: (n: number) => Cmd): Cmd[] =>
    open || items.length <= limit + 1 ? items : [...items.slice(0, limit), more(Math.min(items.length - limit, MAX_ROWS - limit - 1))];
  const locking = !!snap && contentMode(snap);
  const matched = typed
    ? searched
    : [
        ...restRows(
          searched.filter((c) => c.id.startsWith('page:') && c.id !== `page:${pageShown}`),
          REST_PAGES,
          allPages,
          (n) => ({
            id: 'page:more',
            label: `Show ${n} more ${n === 1 ? 'page' : 'pages'}`,
            group: 'Page',
            stay: true,
            icon: <ChevronDown />,
            run: () => setAllPages(true)
          })
        ),
        ...searched.filter((c) => c.group === 'Page' && !c.id.startsWith('page:') && !c.locked && !unavailable(c)),
        ...restRows(
          searched.filter((c) => c.group === 'Insert' && !c.locked && !unavailable(c)),
          REST_INSERTS,
          allInserts,
          (n) => ({
            id: 'ins:more',
            label: `Show ${n} more to insert`,
            group: 'Insert',
            stay: true,
            icon: <ChevronDown />,
            run: () => setAllInserts(true)
          })
        ),
        // Opening a component in Component Studio, and each of Site settings' fields and sections, is found by its name:
        // a row each would bury the commands an author runs every day. Those lead, the rest follow as listed; a command
        // that cannot run now is found by its name. In Content mode, the way to unlock leads.
        ...searched
          .filter(
            (c) =>
              c.group !== 'Page' &&
              c.group !== 'Insert' &&
              !c.locked &&
              !c.id.startsWith('studio:') &&
              (c.kind !== 'Site settings' || c.id === 'content-mode') &&
              !restLeftOut(c.id) &&
              !unavailable(c)
          )
          .map((c, i) => ({
            c,
            i,
            lead: locking && c.id === 'content-mode' ? -1 : REST_LEAD.includes(c.id) ? REST_LEAD.indexOf(c.id) : REST_LEAD.length
          }))
          .sort((a, b) => a.lead - b.lead || a.i - b.i)
          .map((x) => x.c)
      ];
  // An address typed exactly (its closing slash optional) finds just that page, collection or entry. Otherwise a command named exactly, that can run now, comes first.
  // Pages never leave Pages, so "Go to Portfolio" typed in full still lists both Portfolio pages there.
  // An address as typed, accents and all, goes before one that only folds to it (/が/ before /か/).
  const addressed = matched.filter((c) => !!typed && isAddress(c.detail, q));
  const literal = addressed.filter((c) => isAddress(c.detail, q, true));
  const exact = literal.length ? literal : addressed;
  // A collection and its listing share an address. Typing the URL means the page. Searching by name offers both.
  const pageAtAddress = exact.filter((c) => c.id.startsWith('page:'));
  const exactPage = pageAtAddress.length ? pageAtAddress : exact;
  const exactName = matched.filter(
    (c) =>
      !exactPage.includes(c) &&
      !c.id.startsWith('page:') &&
      c.group !== 'Content' &&
      !c.inserts &&
      !unavailable(c) &&
      fold(c.label.replace(/…$/, '')) === folds
  );
  // Too short a search to look through the content: the way to search it never sits ahead of a command that matched.
  // A search long enough has the row only when the content holds it (for a guest, perhaps only where Find and replace
  // reaches it), which is worth offering beside any command.
  const onSite = found.filter((c) => c.id !== 'find:all' || found.length > 1 || !matched.length || q.trim().length >= 2);
  // Whatever is typed can be handed to the AI as a request or a question, put in its message box to read and send (#2057).
  const typedText = q.trim();
  // Never in a View as preview (#5206), whose AI requests wait for Author view.
  const handoff: Cmd[] =
    typedText && aiOn && !viewing
      ? [
          ...(readOnly
            ? []
            : [
                {
                  id: 'handoff:edit',
                  label: `Edit with AI: “${typedText}”`,
                  action: `Put it in the AI chat as a change to make${noAi}`,
                  keywords: '',
                  group: 'AI',
                  icon: <Sparkles />,
                  rank: 5,
                  run: () => void openSeoChat({ mode: 'edit', scope: 'site', text: typedText })
                }
              ]),
          {
            id: 'handoff:ask',
            label: `Ask AI: “${typedText}”`,
            action: `Put it in the AI chat as a question${noAi}`,
            keywords: '',
            group: 'AI',
            icon: <MessageSquareText />,
            rank: 5,
            run: () => void openSeoChat({ mode: 'ask', text: typedText })
          }
        ].filter(
          (c) => !role || (remoteAiOffered(role) && (c.id === 'handoff:ask' || guestCanSend({ mode: 'edit', scope: 'site', text: '' })))
        )
      : [];
  const ranked = exactPage.length ? exactPage : [...exactName, ...onSite, ...matched.filter((c) => !exactName.includes(c)), ...handoff];
  // Past the row cap, the weakest answers are the ones left out, wherever they would have been listed.
  const kept =
    ranked.length <= MAX_ROWS
      ? ranked
      : new Set(
          ranked
            .map((c, i) => ({ c, i, r: exactName.includes(c) ? -1 : rankOf(c) }))
            .sort((a, b) => a.r - b.r || a.i - b.i)
            .slice(0, MAX_ROWS)
            .map((x) => x.c)
        );
  const shown = Array.isArray(kept) ? kept : ranked.filter((c) => kept.has(c));
  // Groups keep their order unless one answers the search more closely than those above it: "contact" leads with the
  // Contact page, "project" with the project commands, ahead of words that merely contain them. Rows within a group
  // follow the same measure, so the closest answer is the first row and Enter runs it.
  const canonical = SECTIONS.flatMap((s) => {
    const items = shown.filter((c) => (exactName.includes(c) ? 'best' : sectionOf(c)) === s.id);
    if (!items.length) return [];
    // Within Pages: a page named for the search before one whose address only ends in it, same-title pages by their
    // address, and Add page… after the pages unless the search names it.
    const sorted =
      typed && s.id !== 'site' && s.id !== 'best' && s.id !== 'content'
        ? items
            .map((c, i) => ({
              c,
              i,
              r: rankOf(c),
              t: titleRank(c),
              a: lastRank(c),
              x: nearIds.has(c.id) || (!c.id.startsWith('page:') && rankOf(c) > 1.5) ? 1 : 0
            }))
            .sort((a, b) => (s.id === 'pages' ? a.x - b.x : 0) || a.r - b.r || a.t - b.t || a.a - b.a || a.i - b.i)
            .map((x) => x.c)
            // Pages that share a title stay together, at the closest one's place.
            .flatMap((c, _, all) =>
              !c.id.startsWith('page:')
                ? [c]
                : all.find((o) => o.id.startsWith('page:') && o.label === c.label) !== c
                  ? []
                  : all.filter((o) => o.id.startsWith('page:') && o.label === c.label)
            )
        : items;
    return [{ ...s, items: sorted, lead: s.id === 'best' ? -1 : typed ? Math.min(...items.map(rankOf)) : 0 }];
  });
  // Only the group with the closest answer moves up; the rest keep their settled order.
  const rest = canonical.filter((g) => g.id !== 'best');
  const winner = rest.reduce<(typeof rest)[number] | undefined>((w, g) => (!w || g.lead < w.lead ? g : w), undefined);
  const ordered = [...canonical.filter((g) => g.id === 'best'), ...(winner ? [winner] : []), ...rest.filter((g) => g !== winner)];
  // A search that finds something Content mode locks is offered the way to unlock it right under the first locked row,
  // in its group.
  const lockedIn = typed && unlock ? ordered.find((g) => g.items.some((c) => c.locked)) : undefined;
  const groups =
    !lockedIn || !unlock
      ? ordered
      : ordered
          .map((g) => ({
            ...g,
            items: g.items
              .filter((c) => c.id !== unlock.id)
              .flatMap((c, i, all) =>
                g === lockedIn && i === all.findIndex((o) => o.locked) ? [c, { ...unlock, group: c.group, kind: undefined }] : [c]
              )
          }))
          .filter((g) => g.items.length);
  const shownCount = shown.length;
  // The keyboard walks the rows in the order they are shown, group by group.
  const filtered = groups.flatMap((g) => g.items);
  // What the search found, apart from handing the words to the AI, which is offered for anything typed.
  const answers = filtered.filter((c) => !c.id.startsWith('handoff:'));
  // The content search's row, for a search long enough, says the content holds it: never "No matches" above it.
  // Never said while the worker is still looking through the site's content for it.
  // A search the worker could not do found nothing either way: it is never said to have no matches.
  const searchFailed = !!listedAnswer?.failed;
  const noMatches =
    !pending && !searchFailed && !!typed && answers.every((c) => c.id === 'find:all') && !(typed.length >= 2 && answers.length > 0);
  // Only the AI rows left: nothing is highlighted until the arrow keys or the pointer choose one, so Enter on a typo
  // does nothing rather than carry it into the AI chat.
  const onlyAi = filtered.length > 0 && !answers.length;
  // One character is too few to look through the words on the site, which is not the same as finding nothing: the
  // menu says so whenever it skipped them.
  const short = typed.length === 1;
  const tooShort = noMatches && short;
  const note = 'Type another character to include the words on your pages.';
  const advice = /\s/.test(typed) ? 'Try fewer words or check the spelling.' : 'Check the spelling or try another word.';
  // The worker has been looking for what is typed long enough to notice: until it answers, an Enter waits for the first
  // row of its answer, which may not be the row in front now. Quicker than that, nothing changes, so the rows do not blink
  // with every keystroke.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) {
      setSlow(false);
      return;
    }
    const t = setTimeout(() => setSlow(true), 250);
    return () => clearTimeout(t);
  }, [pending, q]);
  // Why nothing is highlighted for Enter: the search is taking long enough to notice, or could not be done.
  // A failed search is said for as long as its rows are listed, chosen or not, so the rows left never pass for all there
  // is; a search still on its way is never described by the last one's failure.
  const waitNote = pending
    ? slow && !chosen
      ? 'Still searching your pages. Enter waits for the results.'
      : ''
    : searchFailed
      ? !answers.length
        ? 'Your pages couldn’t be searched just now. Try searching again.'
        : chosen
          ? 'Your pages couldn’t be searched just now.'
          : 'Your pages couldn’t be searched just now. Choose a row for Enter to run.'
      : '';
  // Nor while that search is slow, or after one the worker could not answer: Enter runs the first row of an answer still
  // on its way, and after a failed search only a row chosen then (see the field's keys), so none looks chosen until one is.
  const cur = (onlyAi || !!waitNote) && !chosen ? -1 : Math.min(active, filtered.length - 1);
  // A result that selects (see Cmd.selects) is on its way: another pick waits for it.
  const selecting = useRef(false);
  const open = useRef(true);
  useEffect(
    () => () => {
      open.current = false;
    },
    []
  );
  const pick = (c: Cmd | undefined) => {
    // Whatever runs now, an Enter held for the search's answer is let go.
    heldEnter.current = null;
    if (!c || unavailable(c) || selecting.current) return;
    if (c.selects) {
      const selects = c.selects;
      selecting.current = true;
      void new Promise<ElementRef | null>((done) => done(selects()))
        .catch(() => null)
        .then((ref) => {
          selecting.current = false;
          // Closed meanwhile (Escape): what it selected stays selected, and focus where the menu put it back.
          if (!open.current || useStore.getState().modal?.kind !== 'cmdk') return;
          // Focus goes to the selection on the Edit canvas, not back to where the menu was opened (see useDialogFocus);
          // with none (Preview), it goes back there first, and on to the Inspector when it can be reached.
          if (ref && canvasTakesSelection()) claimDialogFocus();
          setState({ modal: null });
          if (ref) focusSelection(ref);
        });
      return;
    }
    if (!c.stay && useStore.getState().modal?.kind === 'cmdk') setState({ modal: null });
    // What a Show more row opens takes its place; the list follows the highlight in case the row there is taller.
    if (c.stay) follow.current = true;
    c.run?.();
  };
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Set when the keyboard or the search moved the highlight, the only moves that scroll the list to it.
  const follow = useRef(false);
  const listId = useId();
  // Tied to the result, so a screen reader hears the change when a different result takes a row's place.
  const optionId = (c: Cmd) => `${listId}-${c.id.replace(/[^\w-]/g, (ch) => `_${ch.charCodeAt(0).toString(16)}`)}`;
  const onDialogKey = useDialogFocus(ref, () => setState({ modal: null }));
  // The row highlighted at the last commit, by its id, while the keys or the pointer have chosen one, and the answer
  // that commit listed (see the layout effect after moveTo).
  const chosenRow = useRef<string | null>(null);
  const answerShown = useRef(listedAnswer);
  // An Enter pressed before the worker answered the search typed then (see the field's keys), and the project it was
  // pressed over: any change to either lets it go, so it never runs a row that was not there, or not available, then.
  const heldEnter = useRef<{
    q: string;
    state: ProjectState | undefined;
    key: string | undefined;
    readOnly: unknown;
    role: GuestRole | null;
    /** The row chosen when it was pressed, by id: run only if the answer still lists it. Null: the first row. */
    row: string | null;
    /** The row was not chosen but was in front, saying what Enter does: run only if the answer still puts it first, so
     *  Enter never does something other than what the row in front said. */
    shown?: boolean;
  } | null>(null);
  const search = (value: string) => {
    heldEnter.current = null;
    setQ(value);
    setSectionLimit(6);
    setContentLimit(CONTENT_ROWS);
    // A search's opened-up things to insert are its own: the next search, the same words typed again included, is compact.
    setInsertsFor(null);
    follow.current = true;
    setActive(0);
    setChosen(false);
  };
  const moveTo = (i: number) => {
    heldEnter.current = null;
    follow.current = true;
    setActive(i);
    setChosen(true);
  };
  // When the project worker's answer joins the list (#4298), the row chosen before it stays chosen where the answer
  // puts it, however it was chosen (the keys, the pointer, a scroll, a Show more row's first new row), and a choice
  // whose row is gone goes back to the first row. Scrolled to here, from the rows just drawn, and nothing the keys
  // asked for meanwhile scrolls it away again.
  useLayoutEffect(() => {
    const landed = answerShown.current !== listedAnswer;
    answerShown.current = listedAnswer;
    const id = chosenRow.current;
    if (landed && chosen && id !== null) {
      const at = filtered.findIndex((c) => c.id === id);
      if (at !== cur || at < 0) {
        follow.current = false;
        const list = listRef.current;
        if (at >= 0) {
          setActive(at);
          list?.querySelector(`[data-index="${at}"]`)?.scrollIntoView({ block: 'nearest' });
        } else {
          chosenRow.current = null;
          setActive(0);
          setChosen(false);
          if (list) list.scrollTop = 0;
        }
        return;
      }
    }
    chosenRow.current = chosen ? (filtered[cur]?.id ?? null) : null;
  });
  useEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    const list = listRef.current;
    if (!list) return;
    if (cur <= 0) list.scrollTop = 0;
    else list.querySelector(`[data-index="${cur}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [cur, q, allPages, allInserts, insertsFor, sectionLimit, contentLimit]);
  // A list taller than the room for it stops at the end of the last row that fits whole, so the bottom edge never cuts
  // through a row and the scrollbar says the rest is below. Measured from the list (offsetTop, which the menu's opening
  // scale leaves alone), again whenever the rows, the window or the notices' band at its foot (--toast-band, which
  // Toasts sets on the root as notices come and go) change.
  const rowsKey = filtered.map((c) => c.id).join('\n');
  const [roomKey, setRoomKey] = useState(0);
  useEffect(() => {
    const resized = () => setRoomKey((n) => n + 1);
    window.addEventListener('resize', resized);
    const root = document.documentElement;
    let band = root.style.getPropertyValue('--toast-band');
    const notices = new MutationObserver(() => {
      const now = root.style.getPropertyValue('--toast-band');
      if (now === band) return;
      band = now;
      resized();
    });
    notices.observe(root, { attributes: true, attributeFilter: ['style'] });
    return () => {
      window.removeEventListener('resize', resized);
      notices.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.style.maxHeight = '';
    const cap = list.clientHeight;
    if (!cap || list.scrollHeight <= cap + 1) return;
    let end = 0;
    for (const row of list.querySelectorAll<HTMLElement>('[role="option"]')) {
      const bottom = row.offsetTop + row.offsetHeight;
      if (bottom > cap) break;
      end = bottom;
    }
    // A cap too short for a row and its heading keeps the stylesheet's own height. The stylesheet's cap still bounds it,
    // so the list gives way to a notice the moment one arrives, before this measures it again.
    if (end > cap / 2) list.style.maxHeight = `min(${end}px, var(--cmdk-cap))`;
  }, [rowsKey, roomKey]);
  // A list that changes height (the window resized) brings the highlighted row back into view.
  const curRef = useRef(cur);
  curRef.current = cur;
  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => list.querySelector(`[data-index="${curRef.current}"]`)?.scrollIntoView({ block: 'nearest' }));
    watch.observe(list);
    return () => watch.disconnect();
  }, []);
  // Scrolled by wheel or scrollbar: the highlight stays on a row in view, so Enter never runs one the user cannot see.
  const keepActiveInView = () => {
    const list = listRef.current;
    if (!list) return;
    const box = list.getBoundingClientRect();
    // Below the heading and the fade a stuck heading draws under itself.
    const top = box.top + HEADING_H + (list.scrollTop > 0 ? HEADING_FADE : 0) - 1;
    const rows = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
    const row = rows[cur]?.getBoundingClientRect();
    if (!row || (row.top >= top && row.bottom <= box.bottom + 1)) return;
    const inView = rows.flatMap((el, i) => {
      const b = el.getBoundingClientRect();
      return b.top >= top && b.bottom <= box.bottom + 1 ? [i] : [];
    });
    if (!inView.length) return;
    setActive(row.top < top ? inView[0] : inView[inView.length - 1]);
    // The row now highlighted is the one Enter runs, and the one kept when the site's content joins the list: an Enter
    // held for the answer is let go, as a choice with the keys lets it go.
    setChosen(true);
    heldEnter.current = null;
  };
  // Announced once typing pauses, not on every keystroke.
  const hits = answers.filter((c) => c.id !== 'find:all' && !c.stay).length;
  // Collections and entries past the most Show more opens up are said, as rows past the row cap are.
  const listedContent = filtered.filter((c) => c.group === 'Content' && !c.stay).length;
  const contentCapped =
    listedContent === CONTENT_MAX && result.targetTotal > CONTENT_MAX
      ? `Showing ${CONTENT_MAX} of ${result.targetTotal} collections and entries. Keep typing to narrow them.`
      : '';
  const capped = `${ranked.length > shownCount ? ` Showing the first ${shownCount}.` : ''}${contentCapped ? ` ${contentCapped}` : ''}`;
  const status = tooShort
    ? note
    : noMatches
      ? `No matches for “${typedText}”. ${advice}`
      : typed && !hits && answers.some((c) => c.id === 'find:all')
        ? 'Matches in Find and replace.'
        : typed
          ? `${hits} ${hits === 1 ? 'result' : 'results'}.${capped}${short ? ` ${note}` : ''}`
          : `${hits} ${hits === 1 ? 'item' : 'items'}.`;
  const [announced, setAnnounced] = useState('');
  useEffect(() => {
    // Cleared first, so a search with the same count as the last is still announced.
    setAnnounced('');
    // Said once the site's content has been searched for it too, never the count of the search before; a search slow
    // enough to notice, or one that could not be done, is said instead, as the notice under the list says it.
    if (pending && !waitNote) return;
    const t = setTimeout(() => setAnnounced(waitNote || status), 450);
    return () => clearTimeout(t);
  }, [status, q, pending, waitNote]);
  const activeCmd = filtered[cur];
  // Whether Enter runs the highlighted row now, so the row says what it does: it can run, and it was chosen, or the search
  // that listed it answered (one the worker could not answer runs only a chosen row) with no other answer on its way.
  const enterRuns = !!activeCmd && !unavailable(activeCmd) && (chosen || !(listedAnswer?.failed || (pending && slow)));
  // The same words in more than one place (or pages of one title), every one of them what was typed: told apart by where
  // they are, so the label they share, picked out whole on each row, steps back a weight. A word picked out of a longer
  // label keeps its weight.
  const foldedQuery = fold(q);
  const sameLabel = new Map<string, number>();
  for (const c of filtered)
    if (((c.onSite && c.place) || c.id.startsWith('page:')) && !c.stay && cueWords(nameOf(c)).every((w) => foldedQuery.includes(w)))
      sameLabel.set(c.label, (sameLabel.get(c.label) ?? 0) + 1);
  // The same words twice on one page in one field, however much of them was typed (a button label in two sections of
  // Home): the levels between are what tells them apart, so they take the stronger tone and keep their room.
  const endsOf = (c: Cmd) => `${c.label}\u0000${c.place?.head}\u0000${c.place?.address}\u0000${c.place?.field}`;
  const sameEnds = new Map<string, number>();
  for (const c of filtered) if (c.onSite && !c.stay && c.place?.tail) sameEnds.set(endsOf(c), (sameEnds.get(endsOf(c)) ?? 0) + 1);
  // The benchmark's marks (scripts/perf): the menu's first commit and the frame after it, and each commit of the results
  // for a search, with how many rows it lists and how many of them are the site's words.
  useLayoutEffect(() => {
    if (!perfOn) return;
    perfMarkAtCommit('cmdk.shown');
    requestAnimationFrame(() => perfMark('cmdk.painted'));
  }, []);
  // The Enter held for the search now listed, run on the rows its answer lists.
  useEffect(() => {
    if (pending || heldEnter.current === null) return;
    const held = heldEnter.current;
    heldEnter.current = null;
    const live = useStore.getState();
    // A row chosen before the answer runs only if the answer still lists it, found by id in the rows it lists; a row
    // from the previous search the answer drops never runs under this one. Unchosen, the first row the answer ranks,
    // and none when the worker could not search.
    // A row that was only in front runs if the answer keeps it in front; moved, the answer's first row is in front now,
    // saying what it does, for another Enter.
    const target =
      held.row !== null
        ? held.shown
          ? activeCmd?.id === held.row
            ? activeCmd
            : undefined
          : filtered.find((c) => c.id === held.row)
        : listedAnswer?.failed
          ? undefined
          : activeCmd;
    if (
      target &&
      held.q === q &&
      held.state === snap?.state &&
      held.key === snap?.workspaceKey &&
      held.readOnly === snap?.readOnly &&
      held.role === role &&
      // The editor as it is now, not as this render saw it: closed meanwhile (Escape), or the project changed since,
      // nothing runs.
      live.modal?.kind === 'cmdk' &&
      live.snapshot?.state === held.state &&
      live.snapshot?.workspaceKey === held.key &&
      live.snapshot?.readOnly === held.readOnly &&
      viewRole(live) === held.role
    )
      pick(target);
  });
  // The worker started, with its copy of the project, once the menu is on screen: the first search does not wait for
  // it, and the copy is not made while a key is being typed.
  useEffect(() => {
    const warming = new AbortController();
    let start: ReturnType<typeof setTimeout> | undefined;
    // After the menu's first frame, so making the copy never holds it up.
    const frame = requestAnimationFrame(() => {
      start = setTimeout(
        () => void projectWorker.ask(commandSearch, { query: '', role: null }, { signal: warming.signal }).catch(() => undefined),
        0
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(start);
      warming.abort();
    };
  }, []);
  useLayoutEffect(() => {
    if (perfOn && !pending)
      perfMarkAtCommit('cmdk.results', {
        chars: foundFor.length,
        rows: filtered.length,
        content: filtered.filter((c) => c.id.startsWith('find:') && c.id !== 'find:all').length
      });
  }, [found]);
  let index = -1;
  return createPortal(
    <div className="overlay-backdrop light" onMouseDown={(e) => e.target === e.currentTarget && setState({ modal: null })}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Command menu" ref={ref} onKeyDown={onDialogKey}>
        <div className="cmdk-search">
          <Search />
          <input
            autoFocus
            role="combobox"
            aria-label="Search pages, sections, content and commands"
            aria-expanded={filtered.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeCmd ? optionId(activeCmd) : undefined}
            placeholder="Search pages, sections, content and commands"
            value={q}
            onChange={
              perfOn
                ? (e) => perfWork('cmdk.keystroke', () => search(e.target.value), { chars: e.target.value.length })
                : (e) => search(e.target.value)
            }
            onKeyDown={(e) => {
              // Keys that belong to an input method's candidate list while it is composing.
              if (e.nativeEvent.isComposing) return;
              // Modified arrows and Home/End move the caret or select text in the field, as they do anywhere else.
              if ((e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) && e.key !== 'Enter') return;
              if (!filtered.length && e.key !== 'Enter') return;
              if (e.key === 'ArrowDown') (e.preventDefault(), moveTo(Math.min(filtered.length - 1, cur + 1)));
              if (e.key === 'ArrowUp') (e.preventDefault(), moveTo(cur < 0 ? filtered.length - 1 : Math.max(0, cur - 1)));
              if (e.key === 'Home' && !q) (e.preventDefault(), moveTo(0));
              if (e.key === 'End' && !q) (e.preventDefault(), moveTo(filtered.length - 1));
              // Cancelled, so the Enter ends here: what the result opens can put focus on a control before the key's
              // keypress and activation arrive, and they would press it too (#1371).
              if (e.key === 'Enter') {
                e.preventDefault();
                // A held key acts once: Show more keeps the menu open and puts what it revealed under the highlight,
                // and a repeat would run that command before anyone has seen it.
                if (e.repeat) return;
                // A row in front that cannot run says why, and Enter does nothing on it, even before an answer comes.
                if (activeCmd && unavailable(activeCmd)) return void (heldEnter.current = null);
                // Typed and entered before the site's content was searched for it: the first row once it has been,
                // as it would have been had the answer come at once (a slug typed and entered opens its entry).
                // A row chosen meanwhile, perhaps one of the previous search's, waits too, and runs only if the answer
                // still lists it.
                if (pending)
                  heldEnter.current = {
                    q,
                    state: snap?.state,
                    key: snap?.workspaceKey,
                    readOnly: snap?.readOnly,
                    role,
                    // A row in front saying what Enter does is held to that, as a chosen one is; with nothing in
                    // front (a search slow enough to say so), the first row of the answer.
                    row: chosen || enterRuns ? (activeCmd?.id ?? null) : null,
                    shown: !chosen && enterRuns
                  };
                // A search the worker could not answer runs only a row chosen with the keys or the pointer: its first
                // row may not be the one the text names (a slug typed for an entry is not a command's name).
                else if (!listedAnswer?.failed || chosen) pick(activeCmd);
              }
            }}
          />
          {/* For the pointer, as in the Insert panel; the keyboard clears with ⌘A and Delete, since Esc closes the menu. */}
          {q && (
            <Tooltip label="Clear search">
              <button
                className="icon-btn sm cmdk-clear"
                tabIndex={-1}
                aria-label="Clear search"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => search('')}
              >
                <X />
              </button>
            </Tooltip>
          )}
        </div>
        {noMatches && !tooShort && (
          <div className="cmdk-empty">
            <SearchX />
            <div>
              <strong>
                No matches for “<span className="cmdk-empty-query">{q.trim()}</span>”
              </strong>
              <span>{advice}</span>
            </div>
          </div>
        )}
        <div
          className="cmdk-list"
          role="listbox"
          id={listId}
          aria-label="Results"
          aria-busy={pending}
          ref={listRef}
          onScroll={keepActiveInView}
        >
          {groups.map((g) => (
            <div key={g.id} role="group" aria-labelledby={`${listId}-${g.id}`}>
              <div id={`${listId}-${g.id}`} role="presentation" className={noMatches && g.id !== 'ai' ? 'sr-only' : 'cmdk-group-label'}>
                <span>{noMatches && g.id !== 'ai' ? 'Search' : g.label}</span>
              </div>
              {g.items.map((c) => {
                const i = ++index;
                const reason = unavailable(c);
                // What Enter does, on the row it would run: '' for the key alone (see cueOf). The page open already says
                // so; Enter on it is the key alone.
                const cue = i === cur && enterRuns ? (c.id === `page:${pageShown}` ? '' : cueOf(c)) : null;
                // Beside the name, on its line, so the hints keep their place at the row's end, the line under it keeps its
                // width, and the name and what Enter does with it are read together. Drawn, not written, as Current page
                // is: the option's text stays its name, and its description already says what Enter does. What adds to
                // the page reads in full ink and leads with its verb.
                const enter = (line: ReactElement) =>
                  cue === null ? (
                    line
                  ) : (
                    <span className="cmdk-line">
                      {line}
                      <span className={`cmdk-enter${c.inserts ? ' cmdk-enter-adds' : ''}`} aria-hidden="true">
                        <span className="kbd" data-key={platformKeys('↵')} />
                        {cue && (
                          <Tooltip label={cue} side="top">
                            <span
                              className="cmdk-enter-text"
                              data-verb={c.inserts && cue.startsWith('Insert ') ? 'Insert' : undefined}
                              data-rest={c.inserts && cue.startsWith('Insert ') ? cue.slice('Insert'.length) : cue}
                            />
                          </Tooltip>
                        )}
                      </span>
                    </span>
                  );
                const keys = c.shortcut && controlShortcut(c.shortcut, api.platform, askAi);
                const current = c.id === `page:${pageShown}`;
                // A long title takes the whole first line and its address goes under it, so neither is cut short twice.
                const stacked = !c.place && !!c.detail && c.label.length - (c.verb?.length ?? 0) + c.detail.length > LONG_ROW;
                // A page's address, as against a summary: it reads left to right.
                const path = c.detail?.startsWith('/') ? ltrPath(c.detail) : undefined;
                const address = !c.place && c.detail && (
                  <Tooltip label={path ? ltrText(path) : c.detail} side="top">
                    <span className={stacked ? 'cmdk-place cmdk-address' : 'hint cmdk-address'} dir="rtl">
                      <bdi dir={path ? 'ltr' : undefined}>
                        <Marked text={path ?? c.detail} query={q} />
                      </bdi>
                    </span>
                  </Tooltip>
                );
                // Rows that belong to the menu itself (Show more, the content search) have no matched words to show.
                const label = (
                  <span className="cmdk-label">
                    {c.verb && <span className="sr-only">{c.verb}</span>}
                    {c.stay ? (
                      c.label
                    ) : c.id === 'find:all' || c.id.startsWith('handoff:') ? (
                      <>
                        {c.label.slice(0, c.label.indexOf('“') + 1)}
                        <mark>{q.trim()}</mark>
                        {c.label.slice(c.label.lastIndexOf('”'))}
                      </>
                    ) : c.titleLanguage ? (
                      <bdi className="directed-title" lang={c.titleLanguage.lang} dir={c.titleLanguage.dir}>
                        <Marked text={c.label.slice(c.verb?.length ?? 0)} query={q} />
                      </bdi>
                    ) : (
                      <Marked text={c.verb ? c.label.slice(c.verb.length) : c.label} query={q} />
                    )}
                  </span>
                );
                return (
                  <div
                    key={c.id}
                    id={optionId(c)}
                    data-index={i}
                    role="option"
                    aria-selected={i === cur}
                    aria-current={current ? 'page' : undefined}
                    aria-disabled={reason ? true : undefined}
                    // The footer is hidden from assistive technology, so what it says about Enter is said here when the label does not.
                    aria-description={
                      c.id === 'find:all'
                        ? 'Opens Find and replace'
                        : c.onSite && !c.stay
                          ? 'Show in editor'
                          : current
                            ? 'Current page'
                            : !reason && c.action && c.action !== c.label.replace(/…$/, '')
                              ? c.action
                              : undefined
                    }
                    className={`menu-item${i === cur ? ' focused' : ''}${c.place || stacked ? ' cmdk-two' : ''}${c.stay ? ' cmdk-more-row' : ''}${(sameLabel.get(c.label) ?? 0) > 1 ? ' cmdk-same' : ''}${(sameEnds.get(endsOf(c)) ?? 0) > 1 ? ' cmdk-same-ends' : ''}`}
                    // Only a pointer that really moved takes the highlight, not a list scrolling under a still one. A row
                    // it lands on is brought fully into view, so Enter never runs one that is half hidden.
                    onPointerMove={(e) => {
                      if ((e.movementX || e.movementY) && i !== cur) moveTo(i);
                    }}
                    onMouseDown={(e) => e.preventDefault()}
                    // A Show more row clicked hands the highlight to the first row it reveals, as Enter does.
                    onClick={() => {
                      if (c.stay) {
                        setActive(i);
                        // Clicked: the first row it reveals is the one chosen, kept when the site's content joins the list.
                        setChosen(true);
                      }
                      pick(c);
                    }}
                  >
                    {c.icon}
                    {/* A plain status, so the neutral badge, and before the name, as History's Current is: a long name
                        gives way before it does. */}
                    {c.status && <span className="badge cmdk-badge">{c.status}</span>}
                    <span className="grow">
                      {c.place && c.placeFirst ? (
                        <>
                          {enter(<TrailText trail={c.place} query={q} className="cmdk-label cmdk-trail" />)}
                          <span className="cmdk-place">{label}</span>
                        </>
                      ) : (
                        <>
                          {enter(label)}
                          {c.place && <TrailText trail={c.place} query={q} className="cmdk-place" path={!!c.onSite} />}
                          {stacked && address}
                        </>
                      )}
                    </span>
                    {!stacked && address}
                    {/* Drawn, not written: the option's text stays "Go to {title} {address}" and the description says it. */}
                    {current && <span className="hint cmdk-current" aria-hidden="true" />}
                    {reason ? (
                      <span className="hint">{reason}</span>
                    ) : keys ? (
                      <kbd className="kbd">{keys.keys.join(keys.join === 'then' ? ' then ' : ' or ')}</kbd>
                    ) : (
                      // The page open says so, one hint at the row's end, rather than its kind beside it. A kind is a
                      // word or two, kept whole: the name gives way before it, highlighted or not.
                      c.kind && !current && <span className="hint cmdk-kind">{c.kind}</span>
                    )}
                  </div>
                );
              })}
              {g.id === 'content' && contentCapped && (
                <div className="cmdk-more" role="presentation">
                  {contentCapped}
                </div>
              )}
            </div>
          ))}
          {ranked.length > shownCount && (
            <div className="cmdk-more" role="presentation">
              Showing the first {shownCount}. Keep typing to narrow the list.
            </div>
          )}
        </div>
        {/* Pinned over the footer, so it is in view however long the list is and the first row does not move while the
            search grows from one character to two. */}
        {(waitNote || short) && <div className="cmdk-hint">{waitNote || note}</div>}
        <div className="sr-only" role="status">
          {announced}
        </div>
        {/* The keys that move and close. What Enter does is said on the row it runs. */}
        <div className="cmdk-foot" aria-hidden="true">
          <span className="cmdk-foot-keys">
            {(filtered.length > 1 || (filtered.length === 1 && cur < 0)) && (
              <span>
                <kbd className="kbd">↑</kbd>
                <kbd className="kbd">↓</kbd>
                Move
              </span>
            )}
            <span>
              <kbd className="kbd">esc</kbd>
              Close
            </span>
          </span>
        </div>
      </div>
    </div>,
    document.body
  );
}
