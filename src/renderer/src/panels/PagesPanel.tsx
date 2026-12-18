import './PagesPanel.css';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDocumentSnapshot } from '../lib/document-snapshot';
import { flushSync } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Eye,
  FileDown,
  FilePen,
  FilePlus,
  FileText,
  Globe,
  House,
  LayoutList,
  Library,
  MoreHorizontal,
  PanelTop,
  Pencil,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  ArrowUp,
  ArrowDown,
  Code,
  X,
  Languages,
  Link2,
  MapPin,
  Menu,
  Check,
  ListChecks,
  Folder,
  FolderOpen,
  Info
} from 'lucide-react';
import { addressKey, suggestRoute } from '@shared/routes';
import {
  MAX_PAGE_SIZE,
  archivePageSize,
  collectionRoutes,
  hasArchivePages,
  hasAuthorArchives,
  hasTermArchives,
  hasDetailPages,
  importBlogName,
  isArchiveGrouping
} from '@shared/collections';
import { defaultArchiveDescription } from '@shared/archives';
import { archiveDatesOf } from '@shared/archive-sort';
import type { CollectionDoc, ElementRef, ProjectState } from '@shared/types';
import type { EditorDestination } from '@shared/api';
import { archiveLoopIds } from '@generator/collection-browse';
import { CollectionBrowsing } from './CollectionBrowsing';
import { ReviewBadge } from './ReviewInbox';
import { CollectionIndexLayout } from './CollectionIndexLayout';
import { CollectionIndexSort } from './CollectionIndexSort';
import { CollectionIndexDates } from './CollectionIndexDates';
import { redirectRecords } from '@shared/redirects';
import { aiActivity, api, applyOps, commitDraft, commitOps, getState, markDraft, renamePage, setState, toast, useStore } from '../store';
import { requestDraft } from '../lib/page-settings';
import { PAGE_ADD_DRAFT } from '../lib/pending';
import { ltrText } from '../lib/i18n';
import { ltrPath } from '../lib/ltr-path';
import { pageAddress, previewPlace } from '../lib/preview-place';
import { limitNote } from '../lib/kept-drafts';
import { TEXT_LIMITS } from '@shared/text-limits';
import {
  besideSidebar,
  DraftInput,
  Field,
  SwitchRow,
  dialogOpener,
  keepRefusedText,
  rovingKeys,
  useMenu,
  type MenuItem
} from '../components/ui';
import { Tooltip, TOOLTIP_DELAY } from '../components/Tooltip';
import { isImeComposing } from '../lib/ime';
import {
  collectionDesignOffered,
  openArchiveLayout,
  openInContent,
  openLayout,
  openSeoChat,
  selectPage,
  showArchiveLayout
} from '../lib/actions';
import { collectionPages, indexRowId, type CollectionPage } from '../lib/collection-pages';
import { contentJumpsOffered } from '../lib/collection-jumps';
import { openCollectionPage, selectCollectionPage, showIndexSettings } from './collection-preview';
import { headerMenu as findHeaderMenu, footerMenuRoom, headerMenuRoom, headerMenuSlotUnder, shellMenu, shellMenus } from '@engine/tree';
import { lockedAt } from '@engine/locks';
import { footerGroups, type FooterGroup } from '@shared/footer-columns';
import { collectionLanguage, pageDirection, pageLanguage, translationGroup } from '@shared/languages';
import { translationsToReview } from '@shared/translation-review';
import { openEditorDestination } from '../lib/open-destination';
import { editHeaderMenu } from '../lib/edit-header-menu';
import { openNotesByPage } from '../lib/notes';
import { isDraftPage } from '@engine/published-state';
import { contentSections, offerKey, pageLayoutsOffered, parseOfferKey } from '../lib/theme-content';
import { homeLinkFirst } from '@engine/home-link';
import { headerOrderPlan, inHeaderMenu } from '../lib/page-navigation';
import { followsPageOrder, headerMenuPages, pageHeaderMenu } from '@engine/header-order';
import { matchHeaderMenuOrder, setHeaderMenuOrder } from '../lib/header-menu-order';
import { listOf } from '../lib/list-of';
import { languageFound, pageLanguageMarks, type PageLanguageMark } from './page-language-marks';
import { listPageClicks, pageClicks } from '../lib/page-clicks';
import { PAGES_DELETED_EVENT } from '../lib/page-removal';
import { perfMark } from '../lib/perf';
import { activeWorkspace } from '../lib/workspace';
import { contentLanguage } from '../lib/content-language';
import { ListPeek, Marked, Runs, fold, found } from '../components/ListText';
import { CollectionSchemaDialog } from './CollectionSchemaDialog';
import { PagesGroup } from './PagesGroup';
import { saveOpenPost } from '../lib/post-draft';
import {
  ancestorsOf,
  blockOf,
  dropOn,
  folderLabel,
  isFolder,
  movesWithHint,
  moved,
  outline,
  pagesOf,
  savedOrderFor,
  stepped,
  visiblePages,
  type Outline
} from '../lib/page-outline';
import { routeWithin } from '@shared/page-tree';
import { openImport } from './ImportDialog';
import { StorefrontTemplates } from './Storefront';
import { aiHandoffOffered, guestReaches, isRemoteShell, viewRole, guestEditorShown } from '../lib/remote-session';
import { contentMode } from '../lib/content-mode';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { BlockedNote, readOnlyBlock } from '../components/BlockedNote';
import { SectionPicture } from '../components/SectionPicture';
import { patternStack, SectionSketch } from './InsertPanel';

/** How long a pointer rests on a page's row before the preview compiles that page (see warmPage). */
const WARM_DWELL_MS = 100;

/** A page a click opened at once, `to`, and `from`, the page it left, in the project `opening`. */
type PageReturn = { to: string; from: string; opening: string };

/** A page edited on the canvas as itself: not a component everywhere, a layout, Preview, or a workspace over it. */
const plainEditing = (s: ReturnType<typeof getState>) =>
  s.mode === 'edit' && !s.definitionMode && !s.templateMode && activeWorkspace(s) === null && s.sitePreviewAt === null;

/**
 * The pages whose subpages are folded away, remembered for this viewer and project (a convenience, so it may be lost).
 * A page that has none, for now, keeps its mark, so an Undo or a page moved back finds it as it was left.
 */
const foldedKey = (dir: string) => `pages-collapsed:${dir}`;
const NONE_FOLDED: ReadonlySet<string> = new Set();
function readFolded(dir: string): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(foldedKey(dir)) ?? '[]');
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}
function saveFolded(dir: string, ids: ReadonlySet<string>) {
  try {
    if (ids.size) localStorage.setItem(foldedKey(dir), JSON.stringify([...ids]));
    else localStorage.removeItem(foldedKey(dir));
  } catch {
    // Not kept: every page starts expanded next time.
  }
}

/**
 * Whether every word of `query` is in the page's title or address, names its language (`mark`, on a site in more
 * than one), or names a status the row shows (`status`: "draft", "needs review"), so "german draft" finds the German
 * drafts (#5927).
 */
function pageMatches(
  page: { title: string; route: string; menuLabels?: string[] } | undefined,
  query: string,
  mark?: PageLanguageMark,
  status = ''
): boolean {
  if (!page) return false;
  const hay = fold([page.title, page.route, ...(page.menuLabels ?? [])].join(' '));
  const said = fold(status);
  return fold(query)
    .split(/\s+/)
    .filter(Boolean)
    .every(
      (w) =>
        hay.includes(w) || (!!mark && languageFound(mark, w)) || (!!said && w.length >= 3 && said.split(' ').some((s) => s.startsWith(w)))
    );
}

/** The statuses a page's row shows, as Find matches them (#5927). */
function statusWords(state: ProjectState, id: string): string {
  const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
  if (!page) return '';
  return [isDraftPage(state, page) && 'draft', translationsToReview(state, page).length > 0 && 'needs review'].filter(Boolean).join(' ');
}

/** Addresses are at most four levels deep, so a page four levels down cannot have pages inside it. */
const MAX_DEPTH = 4;
/** From this many pages the panel offers a find field: a single page has nothing to find among. */
const FIND_FROM = 2;

/**
 * The address a new page with this title gets inside `parent` (an address such as "/services/", or "/" for the top
 * level): its slug (made valid when it is a reserved name, which only a top-level name can be), with a numbered
 * suffix when another page already has it, kept within the 60-character segment limit. The same route is sent with
 * the create request, so the preview is exactly what the page gets.
 */
function newPageRoute(st: ProjectState, title: string, parent = '/'): { route: string; base: string; reserved?: string } {
  // Old addresses kept working count as taken: a new page is never given one without asking.
  const kept: unknown[] = redirectRecords(st);
  // So do the addresses of collections and their entries, which a page can never take.
  const held = collectionRoutes(st).map((o) => o.route);
  const taken = (r: string) =>
    [...Object.values(st.pages).map((p) => p.route), ...kept.map((x) => (x as { from?: unknown })?.from), ...held].some(
      (u) => typeof u === 'string' && addressKey(u) === addressKey(r)
    );
  return suggestRoute(title, taken, 'page', parent);
}

const levels = (route: string) => route.split('/').filter(Boolean).length;
/** Whether a row cuts its title or its address short. */
const rowClipped = (row: HTMLElement) =>
  [...row.querySelectorAll<HTMLElement>('.page-title, .page-route-dir, .page-route-leaf')].some(
    (el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 || !el.getClientRects().length
  );

/** The theme layout `key` names, with the theme it comes from; null for Blank or a layout no longer offered. */
function starterOf(st: ProjectState, key: string) {
  const at = parseOfferKey(key);
  const offer = at && pageLayoutsOffered(st).find((o) => o.pack.id === at.packId);
  const layout = offer?.items.find((l) => l.id === at!.id);
  return offer && layout ? { offer, layout } : null;
}

/**
 * What Add page shows a new page starting with: a small picture of the layout's sections top to bottom, drawn from the
 * theme's own section thumbnails as Insert pictures a pattern, beside a line on what it is for. Blank is an empty
 * page. The picture is for the eye; the line, with the sections named for a screen reader, says the same.
 */
function StarterSample({ st, starter }: { st: ProjectState; starter: string }) {
  const chosen = starterOf(st, starter);
  const said = chosen?.layout.description.trim() ?? '';
  const lead = said && !/[.!?…]$/.test(said) ? `${said}.` : said;
  const names = chosen ? contentSections(chosen.offer.pack, chosen.layout.tree) : [];
  return (
    <div className="pages-add-starter">
      <span className={`pages-add-sample${chosen ? '' : ' blank'}`} aria-hidden="true">
        {chosen && <SectionPicture parts={patternStack(chosen.offer.pack, chosen.layout.tree)} size="tile" fallback={<SectionSketch />} />}
      </span>
      <span className="note" id="pages-add-starter-note">
        {chosen ? (
          <>
            {lead || chosen.layout.name}
            {names.length > 1 && <span className="sr-only"> Starts with {listOf(names)}.</span>}
            {!chosen.offer.own && <span className="theme"> From the {chosen.offer.pack.name} theme.</span>}
          </>
        ) : (
          'An empty page, ready for the first section.'
        )}
      </span>
    </div>
  );
}

/** A change to the new page's address said once it settles, so a screen reader hears it without every keystroke. */
function SaidOnceSettled({ text }: { text: string }) {
  const [said, setSaid] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setSaid(text), 450);
    return () => window.clearTimeout(t);
  }, [text]);
  return (
    <span className="sr-only" role="status">
      {said}
    </span>
  );
}

/** The layout Add page starts with: the site theme's page introduction, when it has one. */
function firstLayout(st: ProjectState): string {
  const own = pageLayoutsOffered(st).find((o) => o.own);
  const intro = own?.items.find((l) => l.id === 'intro');
  return own && intro ? offerKey(own.pack.id, intro.id) : '';
}

/**
 * A page's address. A long one shortens its parent folders from their start and keeps the page's own segment with
 * its slash ("…tfolio/kowhai-street-apartment/"); a segment too long even then ends in an ellipsis, keeping its start
 * (the words it was made from) whole. A page drawn under its section shows the address from there on
 * ("…/kowhai-street-apartment/"): the section's own row, just above, says the rest. While finding, matches are
 * worked out on the whole address, and an address matched only in its folders keeps its start in view instead.
 */
function RouteText({ route, words, within }: { route: string; words: string[]; within?: string }) {
  const rel = within && routeWithin(route, within) ? `…${route.slice(within.length - 1)}` : route;
  // While finding, a word found only in the part left off (the section's folders) brings the whole address back, so
  // every match shows why it matched.
  const shown = rel !== route && words.some((w) => fold(route).includes(w) && !fold(rel).includes(w)) ? route : rel;
  const chars = [...shown];
  const hit = found(shown, words);
  // What is drawn for each character: a slash carries the mark that keeps right-to-left segments in their order.
  const drawn = ltrPath(shown) === shown ? chars : chars.map((c) => (c === '/' ? '\u200e/' : c));
  const cut = chars.length > 1 ? chars.lastIndexOf('/', chars.length - 2) : 0;
  const folderOnly = hit.some(Boolean) && !hit.slice(cut).some(Boolean);
  // Its length is on it, so a long address keeps some of its line whatever shares it, and a short one needs only its own.
  const sized = { '--route-ch': chars.length } as React.CSSProperties;
  // A relative address ("…/team/") has no folders of its own to shorten.
  if (cut <= (shown.startsWith('…') ? 1 : 0) || folderOnly)
    return (
      <span className="page-route" dir="ltr" style={sized}>
        <span className="page-route-leaf">
          <bdi dir="ltr">
            <Runs chars={drawn} hit={hit} />
          </bdi>
        </span>
      </span>
    );
  return (
    <span className="page-route" dir="ltr" style={sized}>
      {/* Shortened from its start, so what stays is the part next to the page's own segment. */}
      <span className="page-route-dir">
        {'\u200e'}
        {drawn === chars ? (
          <Runs chars={drawn} hit={hit} to={cut} />
        ) : (
          // Right-to-left folders: the box reads right to left to be cut at its start, so they are kept in order here.
          <bdi dir="ltr">
            <Runs chars={drawn} hit={hit} to={cut} />
          </bdi>
        )}
        {'\u200e'}
      </span>
      <span className="page-route-leaf">
        <bdi dir="ltr">
          <Runs chars={drawn} hit={hit} from={cut} />
        </bdi>
      </span>
    </span>
  );
}

/**
 * The site's pages drawn as an outline (a tree to assistive technology): each under the page its address is inside,
 * siblings in page order (lib/page-outline.ts). Each row is the page's title over a line with its status and address; the current page carries
 * a filled glyph tile (and the ring while the page itself is in the inspector). Row actions live in the … menu, which
 * shows on the current, hovered, focused and menu-open rows, and is reachable from any row by keyboard (Shift+F10).
 * Type a page's first letters to jump to it; on a long site, the find field matches words anywhere in a title or
 * address.
 */
export const PagesPanel = memo(function PagesPanel() {
  const snap = useDocumentSnapshot();
  const pageId = useStore((s) => s.pageId);
  const indexes = snap && collectionPages(snap.state);
  const indexRequest = useStore((s) => s.indexReveal);
  const openingIndex = useStore((s) => s.openingIndex ?? (s.templateMode?.asPage ? s.templateMode : null));
  const hasContent = useStore(contentJumpsOffered);
  // Each page's language mark, while the site's pages are in more than one.
  const marks = useMemo(() => (snap ? pageLanguageMarks(snap.state, indexes?.values()) : null), [snap?.state]);
  // The pages the header menu of each page's own language links to (#5218): a quiet menu cue on their rows. A page whose
  // header has no menu of its own links (none, or one filled from somewhere else) shows none.
  const inHeader = useMemo(() => {
    if (!snap) return () => false;
    const state = snap.state;
    const menus = new Map<string | undefined, Set<string> | null>();
    return (id: string) => {
      const page = state.pages[id];
      if (!page) return false;
      const language = pageLanguage(state.site, page);
      if (!menus.has(language)) menus.set(language, headerMenuPages(state, language));
      return !!menus.get(language)?.has(id);
    };
  }, [snap?.state]);
  // Mark a listing chosen as a page here, in Edit as in Preview. Layouts opened separately are marked in Collections.
  const at = useStore(pageAddress);
  const template = useStore((s) => s.templateMode);
  const preview = snap && at !== null ? previewPlace(snap.state, at) : null;
  const openId = preview ? (preview.kind === 'index' ? indexRowId(preview.collectionId) : null) : template ? null : pageId;
  const reveal = useStore((s) => s.pageReveal);
  // The open pinned notes on each page (#4041), once read for this opening of the project.
  const notes = useStore((s) => (s.notes && s.notes.opening === s.snapshot?.workspaceKey ? s.notes.notes : null));
  const noteCounts = openNotesByPage(notes ?? []);
  // The pages whose subpages are folded away, kept per project (see readFolded). Read again as the project changes.
  // A live session's guest has no folder of the project: each time it is joined has its own.
  const dir = snap ? snap.dir || snap.workspaceKey : '';
  const [folds, setFolds] = useState(() => ({ dir, ids: readFolded(dir) }));
  if (folds.dir !== dir) setFolds({ dir, ids: readFolded(dir) });
  const folded = folds.dir === dir ? folds.ids : NONE_FOLDED;
  // Counts the pages brought out of a fold, so the one gone to is scrolled to once its row is there.
  const [revealed, setRevealed] = useState(0);
  // A guest's, or a copy editor's the author views the editor as (#5206).
  const guest = useStore(guestEditorShown);
  // What this person may change here. A read-only project, a viewer, a copy editor (whose words are on the pages, not
  // in this list: shared/live/copy-editor.ts) and a collaborator whose editing is paused all browse only.
  const canEdit = !!snap && !snap.readOnly;
  // Whether a page is published, and the site's own settings, stay with the host (shared/live/capabilities.ts).
  const hostOnly = canEdit && !guest;
  // Content mode (#2403) keeps how the site is arranged: no page is added, copied, moved, published, made Home, put in
  // or out of the header menu or deleted, though its title and search details still change (pipeline/content-mode.ts).
  const locked = contentMode(snap);
  const arrange = canEdit && !locked;
  const aiOffered = useStore(aiHandoffOffered);
  const role = useStore(viewRole);
  /** The WordPress export is being read: one at a time, held from before the post being written is saved. */
  const importHeld = useRef(false);
  const optionsShown = useRef<MenuItem[]>([]);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  // The page the new page goes inside (its section), or null for the top level.
  const [parentId, setParentId] = useState<string | null>(null);
  // Start as draft in the Add page form: the page stays out of the website, and out of its menus, until it is ready (#6864).
  const [startDraft, setStartDraft] = useState(false);
  // The new page's two menu choices: the header menu's, and the footer links' for one at the top level.
  const [addToNav, setAddToNav] = useState(true);
  const [addToFooter, setAddToFooter] = useState(true);
  // The footer group chosen for its link, or null for the first one the footer shows (#6435).
  const [chosenGroup, setChosenGroup] = useState<FooterGroup | null>(null);
  // What the new page starts with: one of the installed themes' page layouts, or nothing. News and announcements are posts, never pages (#2318).
  const [starter, setStarter] = useState<string>(() => (snap ? firstLayout(snap.state) : ''));
  // Whether the author chose the header menu option themselves: choosing a section then leaves it alone.
  const navChosen = useRef(false);
  const [query, setQuery] = useState('');
  // The sections folded away while finding, for the query they were folded for: a new query shows every match again,
  // and the outline's own folds are left as they were.
  const [findFolds, setFindFolds] = useState<{ query: string; ids: ReadonlySet<string> }>({ query: '', ids: NONE_FOLDED });
  // Once the query changes they are dropped, so typing the same words again later starts with every match showing.
  if (findFolds.query !== query && findFolds.ids.size) setFindFolds({ query: '', ids: NONE_FOLDED });
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameBox, setRenameBox] = useState<{ top: number; left: number; width: number } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean } | null>(null);
  // The page just added, marked for a moment so the eye finds where it landed.
  const [justAdded, setJustAdded] = useState<string | null>(null);
  // What the last move did, for screen readers.
  const [announce, setAnnounce] = useState('');
  // A move is said once: finding again starts from silence, so an old move is never read out as new.
  useEffect(() => setAnnounce(''), [query]);
  // The row keyboard focus is on, whose full title and address show in a card beside the list while it clips them.
  // Escape puts the card away until focus moves to another row.
  const [peek, setPeek] = useState<{ id: string } | null>(null);
  /** The row the pointer has rested on for the tooltip's delay: its card shows too, while its text is cut short. */
  const [hover, setHover] = useState<{ id: string } | null>(null);
  // The pointer's row wins while it rests there; the keyboard's comes back when it leaves.
  const peeked = hover ?? peek;
  const hoverTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  const hoverRow = (id: string | null) => {
    window.clearTimeout(hoverTimer.current);
    window.clearTimeout(warmTimer.current);
    if (!id) return setHover(null);
    hoverTimer.current = window.setTimeout(() => setHover({ id }), TOOLTIP_DELAY);
    warmTimer.current = window.setTimeout(() => warmPage(id), WARM_DWELL_MS);
  };
  const warmTimer = useRef<number | undefined>(undefined);
  /** The preview server and the project's revision, and the routes a pointer resting on their row had it compile. */
  const warmed = useRef<{ at: string; routes: Set<string> }>({ at: '', routes: new Set() });
  /**
   * A pointer resting on a page's row: the preview compiles that page's modules, so a click that opens it does not wait
   * for them. Once per route for each preview server and revision (Vite keeps what it compiled until a file changes),
   * never for the page open, and not for a guest in a live session, whose preview is the host's.
   */
  const warmPage = (id: string) => {
    const s = getState();
    const route = indexes?.get(id)?.route ?? s.snapshot?.state.pages[id]?.route;
    if (!route || id === openId || s.runtime.state !== 'ready' || isRemoteShell(s)) return;
    const at = `${s.runtime.url} ${s.snapshot?.revision}`;
    if (warmed.current.at !== at) warmed.current = { at, routes: new Set() };
    if (warmed.current.routes.has(route)) return;
    warmed.current.routes.add(route);
    void api.project.warmPreviewRoute(route).catch(() => undefined);
  };
  useEffect(() => () => window.clearTimeout(warmTimer.current), []);
  // The page just moved here, with the pages listed under it that moved along. Pages and the header menu have orders
  // of their own, so once the project shows the move (`revision`, the project's once it was saved, and `order`, Pages
  // as it left it) the move says what it did to the menu: nothing, for pages outside it or a menu already in that
  // order, or else a note offering to bring the menu along (`shown`). The note goes once answered, once the two orders
  // agree, or once Pages moves on (an Undo, a move).
  const [lastMove, setLastMove] = useState<{
    pageId: string;
    pages: string[];
    opening: string;
    revision: number;
    order: string[];
    shown?: boolean;
  } | null>(null);
  const [matching, setMatching] = useState(false);
  const movedIn = lastMove && snap?.workspaceKey === lastMove.opening && snap.revision >= lastMove.revision ? snap : null;
  const standing =
    !!lastMove &&
    !!movedIn &&
    movedIn.state.site.pageOrder.length === lastMove.order.length &&
    movedIn.state.site.pageOrder.every((id, i) => id === lastMove.order[i]);
  // A section moves with its pages: any of them in the menu (at the top level or in a submenu) has a place to follow.
  const inMenu = standing && lastMove!.pages.some((id) => inHeaderMenu(movedIn!.state, id));
  // A menu that follows the pages moved with them, in the same change: there is nothing to say or offer.
  const following = !!movedIn && followsPageOrder(movedIn.state);
  const orderPlan = inMenu && !following ? headerOrderPlan(movedIn!.state) : null;
  const noteRef = useRef<HTMLDivElement>(null);
  const noteShown = !!(arrange && orderPlan);
  useEffect(() => {
    if (!lastMove) return;
    if (snap?.workspaceKey !== lastMove.opening) return setLastMove(null);
    // Not shown in the project yet.
    if (!movedIn) return;
    if (following) return setLastMove(null);
    if (orderPlan) {
      if (!lastMove.shown) setLastMove({ ...lastMove, shown: true });
      return;
    }
    const name = movedIn.state.pages[lastMove.pageId]?.title;
    const along = lastMove.pages.length > 1;
    if (!lastMove.shown && standing && name && findHeaderMenu(movedIn.state))
      toast(
        inMenu
          ? `Moved “${name}” in Pages. The header menu has its own order, and it already lists these pages this way.`
          : `Moved “${name}” in Pages. ${along ? 'Neither it nor the pages inside it are' : 'It isn’t'} in the header menu, so the menu is unchanged.`,
        'info'
      );
    setLastMove(null);
  }, [lastMove, snap]);
  const menu = useMenu();
  const endDrag = () => (setDragId(null), setDropAt(null));
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Select mode (#4654): the pages picked to delete together, in the opening they were picked in, and the row a
  // Shift+click range starts from. Null while Pages isn't selecting; only someone who can change the pages selects.
  const [picking, setPicking] = useState<{ opening: string; ids: ReadonlySet<string>; anchor: string | null } | null>(null);
  const selecting = !!picking && !!snap && picking.opening === snap.workspaceKey && arrange;
  // Another project opened, or editing paused or ended: Select mode ends with it.
  useEffect(() => {
    if (picking && !selecting) setPicking(null);
  }, [picking, selecting]);
  // A picked page that goes some other way (the assistant, a collaborator) is let go for good: an Undo of that brings
  // the page back unpicked.
  useEffect(() => {
    if (!picking || !snap) return;
    const ids = [...picking.ids].filter((id) => Object.hasOwn(snap.state.pages, id));
    if (ids.length !== picking.ids.size) setPicking({ ...picking, ids: new Set(ids) });
  }, [picking, snap?.state.pages]);
  // The pages went (Delete pages): Select mode is over, and focus goes back to the list, or to Pages options when a
  // find shows no page now.
  useEffect(() => {
    const deleted = (e: Event) => {
      if ((e as CustomEvent<{ opening?: string }>).detail?.opening !== getState().snapshot?.workspaceKey) return;
      setPicking(null);
      requestAnimationFrame(() =>
        (
          listRef.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
          wrapRef.current?.closest('.pages-panel')?.querySelector<HTMLElement>('.pages-find input, .pages-head-options')
        )?.focus()
      );
    };
    window.addEventListener(PAGES_DELETED_EVENT, deleted);
    return () => window.removeEventListener(PAGES_DELETED_EVENT, deleted);
  }, []);
  // Escape puts away the card the pointer brought, wherever focus is (WCAG 1.4.13), and does nothing else.
  useEffect(() => {
    // Only while the card is drawn: a menu, a rename or a drag hides it, and Escape is theirs.
    if (!hover || menu.isOpen || renaming || dragId) return;
    const away = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const row = listRef.current?.querySelector<HTMLElement>(`[data-row="${hover.id}"]`);
      if (!row || !rowClipped(row)) return;
      e.stopPropagation();
      setHover(null);
      setPeek(null);
    };
    window.addEventListener('keydown', away, true);
    return () => window.removeEventListener('keydown', away, true);
  }, [hover, menu.isOpen, renaming, dragId]);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Whether the list is scrolled from its top, for the hairline under Find.
  const [scrolled, setScrolled] = useState(false);
  // Whether rows run on below the list's foot, for the hairline over Get started: the list ends there, not under it.
  const [more, setMore] = useState(false);
  // Where the groups' heading bars sit beside the list's scrollbar gutter, which they can't paint into (PagesGutter).
  const [gutter, setGutter] = useState<Gutter | null>(null);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => setMore(body.scrollTop + body.clientHeight < body.scrollHeight - 1);
    // Measured as the list's layout changes, never as it scrolls: the bands follow the scroll on their own.
    const place = () => {
      const next = measureGutter(body);
      setGutter((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    // The list's own size, and its parts' as they come and go (settings opened, a page added).
    const seen = new ResizeObserver(() => (measure(), place()));
    const panel = body.parentElement;
    const watch = () => {
      seen.disconnect();
      seen.observe(body);
      for (const child of Array.from(body.children)) seen.observe(child);
      // And what sits over the list in the panel (Find, its count, the review line), which can move it without
      // resizing it. Not the gutter's own bands, which this places.
      for (const el of Array.from(panel?.children ?? [])) if (el !== body && !el.classList.contains('pages-gutter')) seen.observe(el);
      measure();
      place();
    };
    watch();
    const parts = new MutationObserver(watch);
    parts.observe(body, { childList: true });
    if (panel) parts.observe(panel, { childList: true });
    body.addEventListener('scroll', measure, { passive: true });
    return () => {
      seen.disconnect();
      parts.disconnect();
      body.removeEventListener('scroll', measure);
    };
  }, []);
  const formRef = useRef<HTMLDivElement>(null);
  // What an open Add page form or header menu order note needs of the sidebar, besides Pages' header and Find: Get
  // started gives way to it down to its heading over a step (FirstSteps.css), so its buttons show at its foot (#5215).
  // It follows the form and note as they grow (an error, help, a wider address) and Pages' own head (a Find count).
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const panel = body?.parentElement;
    const view = body?.closest<HTMLElement>('.side-panel-view');
    const open = [adding ? formRef.current : null, noteShown ? noteRef.current : null].filter((el) => !!el);
    if (!body || !panel || !view || !open.length) return;
    const measure = () => {
      const pad = getComputedStyle(body);
      const held = open.reduce(
        (n, el) => {
          const m = getComputedStyle(el);
          return n + el.offsetHeight + parseFloat(m.marginTop) + parseFloat(m.marginBottom);
        },
        parseFloat(pad.paddingTop) + parseFloat(pad.paddingBottom)
      );
      const need = `${Math.ceil(panel.offsetHeight - body.clientHeight + held)}px`;
      if (view.style.getPropertyValue('--pages-open') !== need) view.style.setProperty('--pages-open', need);
    };
    measure();
    // Pages and its list's view, which change as its header and Find do (a Find count coming in) and as the card gives
    // way, and the form and note. A change is measured in the next frame, never while the observer reports, which would
    // resize what it watches mid-report; a measure that comes out the same writes nothing, so the card's giving way
    // settles there.
    let frame = 0;
    const seen = new ResizeObserver(() => (cancelAnimationFrame(frame), (frame = requestAnimationFrame(measure))));
    for (const el of [panel, body, ...open]) seen.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      view.style.removeProperty('--pages-open');
    };
  }, [adding, noteShown]);
  // The note lands at the foot of the list, under Get started when its card is open: scroll it into view when it appears
  // (#4056), and keep it there as the sidebar narrows or the window gets shorter, its lines and the rows above it wrapping
  // or the list's view shrinking under it (#5215), unless the author has scrolled away from it. It runs after the card
  // has given way to the note (above), so the first reveal sees the room the note has.
  useLayoutEffect(() => {
    const note = noteRef.current;
    const port = note?.closest<HTMLElement>('.panel-body');
    if (!noteShown || !note || !port) return;
    // Whether the author is still with the note: some of it in the list's view (a button focused shows). Every scroll
    // says, but for a smooth reveal of ours on its way there, until it ends or the author takes the list over.
    let near = true;
    let flying = false;
    const reveal = (now = false) => ((flying = revealNote(note, now)), (near = true));
    const follow = () => {
      if (flying) return;
      const r = note.getBoundingClientRect();
      const p = port.getBoundingClientRect();
      near = r.bottom > p.top && r.top < p.bottom;
    };
    const landed = () => ((flying = false), follow());
    let first = 0;
    let fix = 0;
    // The author taking the list over ends our reveal, and the one still to come after a move.
    const author = () => ((flying = false), cancelAnimationFrame(first));
    const input = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const type of input) port.addEventListener(type, author, { passive: true });
    port.addEventListener('scroll', follow, { passive: true });
    port.addEventListener('scrollend', landed, { passive: true });
    reveal();
    // A move's own scroll to its row runs after the note is drawn, and can lift the note out again.
    first = requestAnimationFrame(() => (first = requestAnimationFrame(() => reveal())));
    // The sizes the note and the list's view were revealed at: an observer's first report of them is not a change. A
    // narrower list counts even where the note keeps its height, since rows above it can wrap and push it down.
    const size = (el: HTMLElement) => `${el.clientWidth}x${el === port ? el.clientHeight : el.offsetHeight}`;
    const sizes = new Map<Element, string>([
      [note, size(note)],
      [port, size(port)]
    ]);
    const sized = new ResizeObserver((entries) => {
      let changed = false;
      for (const { target } of entries) {
        const now = size(target as HTMLElement);
        if (sizes.get(target) !== now) (sizes.set(target, now), (changed = true));
      }
      if (!changed) return;
      cancelAnimationFrame(fix);
      // A hidden sidebar (another view, a collapsed panel) has nothing to show.
      fix = requestAnimationFrame(() => port.clientHeight && near && reveal(true));
    });
    sized.observe(note);
    sized.observe(port);
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(fix);
      sized.disconnect();
      for (const type of input) port.removeEventListener(type, author);
      port.removeEventListener('scroll', follow);
      port.removeEventListener('scrollend', landed);
    };
  }, [noteShown]);
  const addInput = useRef<HTMLInputElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const typeahead = useRef({ text: '', at: 0 });
  // The row whose menu opened Add page inside, so Cancel can go back to it.
  const addFrom = useRef<string | null>(null);
  /** The row keyboard focus was last on: it holds the list's tab stop (APG tree), so Tab out of the list,
   *  or out of a row's menu, continues from it. Opening a page moves the stop to that page. */
  const [focusedRow, setFocusedRow] = useState<string | null>(null);
  useEffect(() => setFocusedRow(null), [openId]);
  // A new page with a title typed is waiting for Add page; an empty form holds nothing to lose.
  const addPending = adding && !!title.trim();
  useEffect(() => {
    markDraft(PAGE_ADD_DRAFT, addPending);
    return () => markDraft(PAGE_ADD_DRAFT, false);
  }, [addPending]);
  // The project and the AI's activity when renaming began: if the AI ran meanwhile, the new title is checked
  // against that project before it is applied.
  const renameBase = useRef<{ snap: ReturnType<typeof getState>['snapshot']; ai: number } | null>(null);
  useEffect(() => {
    markDraft('page-rename', !!renaming);
    if (renaming) renameBase.current = { snap: getState().snapshot, ai: aiActivity() };
    return () => markDraft('page-rename', false);
  }, [renaming]);
  const titleOver = title.trim().length > TEXT_LIMITS.pageTitle ? title.trim().length : 0;
  /**
   * Open the Add page form, optionally inside a section and with a title already typed. An open form keeps what is
   * in it: opening it again only moves focus there, or sets the section when one was asked for.
   */
  const openForm = (inside?: string | null, typed?: string) => {
    // Opened from anywhere but a row's Add page inside, Cancel goes back to the header button.
    if (!inside) addFrom.current = null;
    if (inside !== undefined) chooseParent(inside);
    if (typed !== undefined) setTitle(typed);
    setAdding(true);
    // To the form's top, where its title is: a form taller than a short window, scrolled down to its menus, would
    // otherwise count as in view with the title above the edge.
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ block: 'start' });
      addInput.current?.focus({ preventScroll: true });
    });
  };
  /** A page inside a section rarely belongs in the header menu, unless the author said otherwise. */
  const chooseParent = (id: string | null) => {
    setParentId(id);
    if (!navChosen.current) setAddToNav(!id);
  };
  useEffect(() => {
    const open = () => {
      const now = getState().snapshot;
      if (now?.readOnly) return toast(now.readOnly.reason, 'info');
      if (contentMode(now)) return toast(`Adding a page changes how the site is arranged. ${CONTENT_MODE_UNLOCK}`, 'info');
      openForm();
    };
    window.addEventListener('builder-add-page', open);
    return () => window.removeEventListener('builder-add-page', open);
  }, []);
  // Editing paused or ended with the form open: an empty form goes, a typed title waits for editing to come back.
  // Content mode turned on takes the form whatever is in it: no page is added until the design is unlocked.
  useEffect(() => {
    if (arrange || !adding || (!locked && title.trim())) return;
    const focusWasIn = !!formRef.current?.contains(document.activeElement);
    closeForm();
    // Focus goes back to the list rather than to nothing, or to the find when it shows no page.
    if (focusWasIn)
      requestAnimationFrame(() =>
        (listRef.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ?? findInput.current)?.focus()
      );
  }, [arrange, locked, adding]);
  // A drag under way is over: editing coming back before the drop must not bring it back to life.
  useEffect(() => {
    if (!arrange) endDrag();
  }, [arrange]);
  // An open row menu was built for what could be changed then.
  useEffect(() => {
    if (menu.isOpen && menuFor) menu.close();
  }, [canEdit, hostOnly, locked, aiOffered, role]);
  useEffect(() => {
    if (!justAdded) return;
    const t = setTimeout(() => setJustAdded(null), 1600);
    return () => clearTimeout(t);
  }, [justAdded]);
  // The rename field sits over the row's title but outside the tree, so it is an ordinary text field. It is placed
  // again each time the list is drawn (a page moved or added above it) and as the sidebar or the rows change size.
  // Scrolling moves it with its row, since both are in the panel's scroller.
  const placeRename = () => {
    const wrap = wrapRef.current?.getBoundingClientRect();
    const row = renaming ? listRef.current?.querySelector<HTMLElement>(`[data-page="${renaming}"]`) : null;
    const t = row?.querySelector('.page-title')?.getBoundingClientRect();
    const r = row?.getBoundingClientRect();
    if (!wrap || !t || !r) return;
    // From the title to the row's far end, clear of its glyph: the row's right end, or its left reading right to left.
    const box = row!.matches(':dir(rtl)')
      ? { top: t.top - wrap.top - 2, left: r.left + 6 - wrap.left, width: t.right + 4 - (r.left + 6) }
      : { top: t.top - wrap.top - 2, left: t.left - wrap.left - 4, width: r.right - 6 - t.left + 4 };
    setRenameBox((was) => (was && was.top === box.top && was.left === box.left && was.width === box.width ? was : box));
  };
  // A page that leaves the list while it is being renamed: removed (by the AI, an Undo), the rename ends; no longer
  // matching the find, the find clears (see renameGone).
  const renameGone = useRef<(id: string) => void>(() => {});
  useLayoutEffect(() => {
    if (!renaming) return void (renameBox && setRenameBox(null));
    if (snap && !listRef.current?.querySelector(`[data-page="${renaming}"]`)) return renameGone.current(renaming);
    placeRename();
  });
  useEffect(() => {
    if (!renaming) return;
    const sized = new ResizeObserver(() => placeRename());
    for (const el of [wrapRef.current, listRef.current, listRef.current?.querySelector(`[data-page="${renaming}"]`)])
      if (el) sized.observe(el);
    return () => sized.disconnect();
  }, [renaming]);
  // Focus once the field is placed (a hidden field cannot take focus), and only then: being placed again as the list
  // changes leaves the caret and the selection where the author put them.
  const placed = renameBox !== null;
  useEffect(() => {
    if (placed) renameInput.current?.focus({ preventScroll: true });
  }, [renaming, placed]);
  // A pointer click on a row opens its page once no second click follows; a double click renames the page where it is
  // (see pageClicks). Anything else done meanwhile, a key or a press anywhere but that row, shows the click was single,
  // and the page opens first, so what comes next (Layers, a shortcut) acts on it.
  const clickActions = useRef<{ open: (id: string) => void; rename: (id: string) => void; openAtOnce: (id: string) => boolean }>({
    open: () => {},
    rename: () => {},
    openAtOnce: () => false
  });
  const [clicks] = useState(() =>
    pageClicks({
      open: (id) => clickActions.current.open(id),
      rename: (id) => clickActions.current.rename(id),
      openAtOnce: (id) => clickActions.current.openAtOnce(id)
    })
  );
  /**
   * The page a first click opened at once, the page it left, and the project opening, until the next first click: a second click renames the page it opened, and a rename that changes nothing (Escape, or the
   * same title) goes back to the page left as it was, so a cancelled rename moves nothing.
   */
  const openedAtOnce = useRef<PageReturn | null>(null);
  /** While a rename that a double click's first click opened its page for is open: where cancelling it goes back to. */
  const renameReturn = useRef<PageReturn | null>(null);
  // Any other end of that rename (its page removed, another rename started) leaves nothing to go back for.
  useEffect(() => {
    if (renameReturn.current && renameReturn.current.to !== renaming) renameReturn.current = null;
  }, [renaming]);
  const opening = snap?.workspaceKey;
  useEffect(() => {
    const press = (e: PointerEvent) => {
      const id = clicks.waiting();
      if (!id) return;
      const t = e.target instanceof Element ? e.target : null;
      // A press on that row may be the second click, or a press of its options button (which settles the click
      // itself, see pageMenu): it is held until its click, so the row stays where it is under the pointer.
      const row = t?.closest<HTMLElement>('[data-page]');
      if (e.button === 0 && row?.dataset.page === id && listRef.current?.contains(row)) return clicks.hold();
      clicks.settle();
    };
    // A held press that ends in no click on the row (released somewhere else) was not a second click. Its click, when
    // there is one, comes first and settles it (a rename, the options); a fresh click on the row is not this one.
    const release = () => {
      const id = clicks.held() ? clicks.waiting() : null;
      if (id) setTimeout(() => clicks.waiting() === id && clicks.held() && clicks.settle(), 0);
    };
    const other = () => clicks.settle();
    document.addEventListener('pointerdown', press, true);
    document.addEventListener('pointerup', release, true);
    // A press the browser takes over (a swipe that scrolls) never ends in a click.
    document.addEventListener('pointercancel', other, true);
    document.addEventListener('keydown', other, true);
    // Focus leaving the editor's window (for the preview, another app) shows the click was single; a pick in the
    // preview settles it too (see settlePageClick).
    window.addEventListener('blur', other);
    const unlist = listPageClicks(clicks);
    return () => {
      document.removeEventListener('pointerdown', press, true);
      document.removeEventListener('pointerup', release, true);
      document.removeEventListener('pointercancel', other, true);
      document.removeEventListener('keydown', other, true);
      window.removeEventListener('blur', other);
      unlist();
      // Another project, or no Pages list: the click waiting is for a page that is no longer here.
      clicks.drop();
    };
  }, [clicks, opening]);
  // The pages as listed: each under the page its address is inside, which the saved order may hold apart.
  const { order, place }: Outline = snap ? outline(snap.state, snap.state.site.pageOrder) : { order: [], place: new Map() };
  // The pages alone, without the folder rows the outline draws pages sharing a folder with no page under (#5315).
  const pageIds = pagesOf(order);
  const setFolded = (change: (ids: Set<string>) => void) =>
    setFolds((was) => {
      const before = was.dir === dir ? was.ids : readFolded(dir);
      const ids = new Set(before);
      change(ids);
      // A change can add some marks and remove as many (Collapse all), so the marks are compared, not just counted.
      if (ids.size === before.size && [...ids].every((id) => before.has(id))) return was;
      saveFolded(dir, ids);
      return { dir, ids };
    });
  /** Unfold what `id` is drawn under, so its row is in the list. */
  const unfoldTo = (id: string) => {
    const over = ancestorsOf(place, id);
    // Worked out against the folds as they are when it applies, which may have changed since this render.
    if (over.length) setFolded((ids) => over.forEach((a) => ids.delete(a)));
  };
  // The current page is never left folded away by going to it (pageReveal), by the editor moving to another page, or
  // by a change that moves it from view into a folded page. Opening a project is none of those: its folds are as they
  // were left, and folding away the current page's own section is the author's choice, which stands.
  const above = pageId ? ancestorsOf(place, pageId).join(' ') : '';
  const seen = useRef<{ opening: string; pageId: string | null; above: string } | null>(null);
  useLayoutEffect(() => {
    if (!snap) return;
    const was = seen.current;
    const now = { opening: snap.workspaceKey, pageId, above };
    seen.current = now;
    const asked = !!reveal && reveal.opening === now.opening && reveal.pageId === pageId;
    const clearFind = asked && !!reveal.find;
    if (reveal) setState({ pageReveal: null });
    const wasHidden = !!was && was.above.split(' ').some((a) => folded.has(a));
    const changed =
      !!was && was.pageId !== null && was.opening === now.opening && (was.pageId !== pageId || (was.above !== above && !wasHidden));
    if (!pageId || !(asked || changed)) return;
    const foldedAway = ancestorsOf(place, pageId).some((a) => folded.has(a));
    // A find that leaves the page out would hide it again, or (a page just made, such as a new translation) hide it already.
    const found = !query || pageMatches(snap.state.pages[pageId], query, marks?.get(pageId), statusWords(snap.state, pageId));
    if (!foldedAway && (found || !clearFind)) return;
    if (foldedAway) unfoldTo(pageId);
    if (!found) setQuery('');
    setRevealed((n) => n + 1);
  }, [snap?.workspaceKey, pageId, above, reveal]);
  // Arriving through another page switcher or Content must reveal the listing even if Pages was left filtered or selecting.
  useLayoutEffect(() => {
    if (indexRequest) setState({ indexReveal: null });
    if (!openingIndex && (!indexRequest || indexRequest.opening !== snap?.workspaceKey)) return;
    setQuery('');
    setPicking(null);
    if (openingIndex) setRevealed((n) => n + 1);
  }, [indexRequest, openingIndex, snap?.workspaceKey]);
  // A focused row that a change folds away (the AI's, a collaborator's) hands focus to the page it went under. Read
  // while drawing, when the row focus is on is still there.
  const focusedNow = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('#pages-tree [data-row]')?.dataset.row;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!focusedNow || !list || (document.activeElement && document.activeElement !== document.body)) return;
    const row = (id: string) => list.querySelector<HTMLElement>(`[data-row="${id}"]`);
    if (row(focusedNow)) return;
    // Once the list has settled: the page open is brought straight back out of a fold (above), and keeps focus.
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      // A folder row that went (its pages no longer share it) hands focus to the list's tab stop.
      (
        [focusedNow, ...ancestorsOf(place, focusedNow)].map(row).find(Boolean) ??
        (isFolder(focusedNow) ? list.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') : null)
      )?.focus();
    });
  });
  // When the current page changes (from here, the toolbar, the canvas or the command menu), its row is
  // brought into view without taking focus; scrolling the list by hand in between is left alone.
  useEffect(() => {
    if (!openId || !listRef.current?.offsetParent) return;
    // The same listing is also a button in Collections. Keep the author beside the one they just used.
    if (document.activeElement?.closest('.pages-collections')) return;
    listRef.current.querySelector<HTMLElement>(`[data-row="${openId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [openId, revealed]);
  if (!snap || !indexes) return null;
  const st = snap.state;
  // The modifier this platform's keys use, as the row's shortcuts are announced.
  const mac = api.platform === 'darwin';
  const homeId = st.site.homePageId;
  const depthOf = (id: string) => place.get(id)?.depth ?? 0;
  const words = fold(query).split(/\s+/).filter(Boolean);
  const finding = words.length > 0;
  // Find looks through every page, folded away or not. What it shows keeps its place in the outline: each match, under
  // the sections it sits in (shown as context, a quiet line each), so where a page lives is read from the outline
  // rather than worked out from its address.
  // Indexes are destinations only. Appending them here keeps them out of page order, dragging, nesting and bulk deletion.
  const indexIds = selecting ? [] : [...indexes.keys()];
  const destinations = [...pageIds, ...indexIds];
  const pageFor = (id: string) => indexes.get(id) ?? st.pages[id];
  const matches = finding
    ? new Set(destinations.filter((id) => pageMatches(pageFor(id), query, marks?.get(id), statusWords(st, id))))
    : null;
  // The pages behind another version of themselves: one button under Find shows just them (#5927).
  const reviewCount = marks && !selecting ? pageIds.filter((id) => translationsToReview(st, st.pages[id]).length > 0).length : 0;
  // The open page's other versions, marked in their rows wherever their language puts them (#5927).
  const openGroup = openId && Object.hasOwn(st.pages, openId) ? translationGroup(st.pages[openId]) : undefined;
  const context = matches ? new Set([...matches].flatMap((id) => ancestorsOf(place, id)).filter((id) => !matches.has(id))) : null;
  const findRows = matches ? order.filter((id) => matches.has(id) || context!.has(id)) : null;
  // A find folds as the outline does, on its own marks.
  const findFolded = findFolds.query === query ? findFolds.ids : NONE_FOLDED;
  const shown = [
    ...(findRows ? visiblePages(findRows, place, findFolded) : visiblePages(order, place, folded)),
    ...indexIds.filter((id) => !matches || matches.has(id))
  ];
  /** How many of a page's subpages a find shows (folded or not); browsing, all of them. */
  const kidsOf = (id: string) => (findRows ? findRows.filter((x) => place.get(x)?.parent === id).length : subpages(id));
  /** The first row a find shows that is a match, not context. */
  const firstMatch = matches ? shown.find((id) => matches.has(id)) : undefined;
  const showFind = destinations.length >= FIND_FROM || finding;
  /** The page's row, or that of the nearest page it is folded away under. */
  const rowFor = (id: string) => [id, ...ancestorsOf(place, id)].find((x) => shown.includes(x));
  const tabStop = focusedRow && shown.includes(focusedRow) ? focusedRow : ((openId && rowFor(openId)) ?? shown[0]);
  // The rows listed under one page (or at the top level), for each row's place among them. Browsing, a page's siblings
  // are shown whenever it is, so these are all of them; a find counts the ones it shows.
  const setKey = (id: string) => place.get(id)?.parent;
  const sets = new Map<string | undefined, string[]>();
  for (const id of shown) {
    const set = sets.get(setKey(id));
    if (set) set.push(id);
    else sets.set(setKey(id), [id]);
  }
  // The rows each open row holds, for the group it owns in the tree (see the list below). Elements are named by their
  // place in the list, since a folder row's ID is an address, which an ID list can't carry.
  const childGroups = new Map([...sets].filter((e): e is [string, string[]] => !!e[0] && shown.includes(e[0])));
  const rowIndex = new Map(shown.map((id, i) => [id, i]));
  const rowDomId = (id: string) => `pages-tree-row-${rowIndex.get(id)}`;
  const ownedGroup = (id: string) => (childGroups.has(id) ? `${rowDomId(id)}-group` : undefined);
  /** The pages drawn under a row: a page's subpages, or a folder's pages. */
  const subpages = (id: string) => (indexes.has(id) ? 0 : pagesOf(blockOf(order, place, id)).length - (isFolder(id) ? 0 : 1));
  const hasSubpages = order.some((id) => !!place.get(id)?.parent);
  const countOf = (n: number, id?: string) =>
    id && isFolder(id) ? `${n} ${n === 1 ? 'page' : 'pages'}` : `${n} ${n === 1 ? 'subpage' : 'subpages'}`;
  /** The page a page is inside, past any folder row it is drawn under. */
  const pageParentOf = (id: string) => ancestorsOf(place, id).find((a) => !isFolder(a));
  /** What a row is called: a page's title, or a folder's address. */
  const nameOf = (id: string) => (isFolder(id) ? folderLabel(st, order, place, id) : st.pages[id].title);
  // Select mode's picks that are still pages to delete together: one gone (an undo, the assistant) or made Home since
  // is let go. Home is deleted on its own, where its dialog asks what takes its place.
  const picks: ReadonlySet<string> = selecting
    ? new Set([...picking!.ids].filter((id) => Object.hasOwn(st.pages, id) && id !== homeId))
    : NONE_FOLDED;
  /** Whether a row can be picked: not Home, and not a section a find shows only for the matches inside it. */
  const pickable = (id: string) => id !== homeId && !isFolder(id) && !indexes.has(id) && !context?.has(id);
  /** Start Select mode, with `first` picked when it can be. */
  const startPicking = (first?: string) => {
    if (!arrange) return;
    // A click waiting to open its page is let go: Select mode opens nothing.
    clicks.drop();
    window.clearTimeout(hoverTimer.current);
    setHover(null);
    setPeek(null);
    const ids = first && pickable(first) ? new Set([first]) : new Set<string>();
    setPicking({ opening: snap.workspaceKey, ids, anchor: first ?? null });
    setAnnounce(`Selecting pages to delete${ids.size ? `, ${st.pages[first!].title} selected` : ''}`);
  };
  /** Leave Select mode, focus back on the list. */
  const stopPicking = () => {
    setPicking(null);
    setAnnounce('');
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus());
  };
  /**
   * A row picked in Select mode: on its own (a click, Cmd/Ctrl+click or Space) it is picked or let go; with Shift, every
   * row shown from the last one picked to it is picked. Folded and filtered-out pages stay as they were.
   */
  const pickRow = (id: string, range: boolean) => {
    if (!selecting) return;
    if (id === homeId) return setAnnounce('The home page is deleted on its own, from its own options.');
    if (!pickable(id)) return;
    const from = picking!.anchor;
    const ids = new Set(picks);
    if (range && from && from !== id && shown.includes(from)) {
      const [a, b] = [shown.indexOf(from), shown.indexOf(id)].sort((x, y) => x - y);
      for (const x of shown.slice(a, b + 1)) if (pickable(x)) ids.add(x);
    } else if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    setPicking({ opening: picking!.opening, ids, anchor: id });
    setAnnounce(`${st.pages[id].title} ${ids.has(id) ? 'selected' : 'not selected'}, ${ids.size} selected`);
  };
  /** Open Delete pages for the pages picked. */
  const deletePicked = () => {
    if (!selecting || !picks.size) return;
    const pageIds = order.filter((id) => picks.has(id));
    // One page on its own has the choices a single deletion asks: its old addresses, and keeping its own (#5939).
    setState({
      modal:
        pageIds.length === 1
          ? { kind: 'delete-page', pageId: pageIds[0], picked: true }
          : { kind: 'delete-pages', pageIds, opening: snap.workspaceKey }
    });
  };
  // Picks folded away or left out by a find are still picked: the bar says how many of them the list isn't showing.
  const picksHidden = [...picks].filter((id) => !shown.includes(id)).length;
  /** Fold a page's subpages away, or show them again. The page open and what is selected stay as they are. */
  const setFold = (id: string, away: boolean) => {
    setPeek(null);
    if (finding) {
      const ids = new Set(findFolded);
      if (away) ids.add(id);
      else ids.delete(id);
      setFindFolds({ query, ids });
    } else setFolded((ids) => void (away ? ids.add(id) : ids.delete(id)));
    setAnnounce(`${nameOf(id)} ${away ? 'collapsed' : 'expanded'}, ${countOf(kidsOf(id), id)}`);
  };

  /** Show every page, a mark kept for a page with no subpages for now included. */
  const expandAll = () => {
    setPeek(null);
    // While finding, the find's own folds; the outline's are left for when it clears.
    if (finding) setFindFolds({ query, ids: NONE_FOLDED });
    else setFolded((ids) => ids.clear());
    setAnnounce('All subpages expanded');
  };
  /** Fold every page that has subpages, except those the open page is under: it stays, or comes back, in the list. */
  const collapseAll = () => {
    setPeek(null);
    if (findRows) {
      setFindFolds({ query, ids: new Set(findRows.filter((id) => kidsOf(id) > 0)) });
      return setAnnounce('All subpages collapsed');
    }
    const keep = new Set(pageId ? ancestorsOf(place, pageId) : []);
    // A page that was folded away comes back, and its row is brought into view.
    if ([...keep].some((id) => folded.has(id))) setRevealed((n) => n + 1);
    setFolded((ids) => {
      for (const id of order) if (subpages(id)) ids.add(id);
      for (const id of keep) ids.delete(id);
    });
    setAnnounce(keep.size ? 'Subpages collapsed, except around the open page' : 'All subpages collapsed');
  };

  // After an inline edit ends, keyboard focus goes back to what it was about, unless the user has
  // already clicked somewhere else.
  const refocus = (sel: string) =>
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      wrapRef.current?.closest('.side-panel-view')?.querySelector<HTMLElement>(sel)?.focus();
    });
  const rowEl = (id: string) => listRef.current?.querySelector<HTMLElement>(`[data-row="${id}"]`);
  /** Keyboard focus on a page's row: its card beside the list shows while its title or address is cut short. */
  const showPeek = (row: HTMLElement | null) =>
    setPeek(
      row?.dataset.row && !isFolder(row.dataset.row) && row.matches(':focus-visible') && !renaming && !dragId
        ? { id: row.dataset.row }
        : null
    );

  /**
   * Open a page, at its remembered place or at `target` (null: the page itself; see selectPage). From a filtered list
   * the find is cleared, so the page shows in its place in the outline.
   */
  const open = (id: string, focus = false, target?: ElementRef | null) => {
    const index = indexes.get(id);
    if (index) void selectCollectionPage(index.collectionId);
    else selectPage(id, target);
    if (!finding) return;
    setQuery('');
    requestAnimationFrame(() => {
      rowEl(id)?.scrollIntoView({ block: 'nearest' });
      if (focus) rowEl(id)?.focus({ preventScroll: true });
    });
  };
  // A page clicked a moment ago opens only while it is still in the project.
  clickActions.current = {
    open: (id) => Object.hasOwn(getState().snapshot?.state.pages ?? {}, id) && open(id),
    // With nothing to rename, a double click opens the page (once: its first click may have opened it).
    rename: (id) => {
      const opened = openedAtOnce.current?.to === id ? openedAtOnce.current : null;
      openedAtOnce.current = null;
      if (getState().snapshot?.readOnly) return void (opened ? undefined : clickActions.current.open(id));
      renameReturn.current = opened;
      setRenaming(id);
    },
    // A click opens its page without waiting for a second one where opening it first loses nothing a rename would want
    // kept: editing a page (not a component everywhere, a layout, or Preview), on the canvas (no workspace over it, no
    // other address shown), with the list as it is (no find, which opening clears, and no rename open), and another
    // page than the one open (choosing that again clears its selection). Going back to the page left brings back the
    // element selected there, but not layers picked together, a slot picked for Insert, or a part of one item of a
    // list (its section comes back), so those keep the wait.
    openAtOnce: (id) => {
      const s = getState();
      const from = s.pageId;
      const opening = s.snapshot?.workspaceKey;
      if (
        !from ||
        !opening ||
        id === from ||
        !plainEditing(s) ||
        s.layerSet ||
        s.slotTarget ||
        s.selection?.itemPath?.length ||
        finding ||
        renaming ||
        !Object.hasOwn(s.snapshot?.state.pages ?? {}, id)
      )
        return false;
      open(id);
      openedAtOnce.current = { to: id, from, opening };
      return true;
    }
  };
  renameGone.current = (id) => {
    // Still a page, no longer matching the find (the AI changed its address) or now under a folded page: the find
    // clears and the fold opens, so its row comes back under the field, brought into view, and the author goes on typing.
    if (Object.hasOwn(st.pages, id)) {
      unfoldTo(id);
      setQuery('');
      return void requestAnimationFrame(() => rowEl(id)?.scrollIntoView({ block: 'nearest' }));
    }
    // Removed: there is no page left to give the title to.
    renameBase.current = null;
    setRenaming(null);
  };

  const closeForm = () => {
    addFrom.current = null;
    setTitle('');
    setAdding(false);
    // Get started holds its Add a page step as the one under way while the form it opened is open (FirstSteps).
    window.dispatchEvent(new Event('builder-add-page-closed'));
    setStarter(firstLayout(st));
    setParentId(null);
    // The author's own header-menu choice lasts as long as the form it was made in.
    setAddToNav(true);
    setAddToFooter(true);
    setChosenGroup(null);
    setStartDraft(false);
    navChosen.current = false;
  };
  const cancelAdd = () => {
    if (creating) return;
    // Back where adding started: the row whose menu asked for a page inside it, or the header button.
    const from = addFrom.current;
    closeForm();
    if (from && order.includes(from))
      requestAnimationFrame(() => (rowEl(from)?.scrollIntoView({ block: 'nearest' }), rowEl(from)?.focus({ preventScroll: true })));
    else refocus(arrange ? '.pages-head-add' : `[data-row="${tabStop}"]`);
  };
  const parent = parentId && st.pages[parentId] && levels(st.pages[parentId].route) < MAX_DEPTH ? st.pages[parentId] : null;
  const { route: newRoute, base: newBase, reserved: newReserved } = newPageRoute(st, title, parent?.route ?? '/');
  // A new page inside another is listed last there: after the last page directly inside it that stays so (the new
  // address can take pages in), and that page's own. In the saved order it follows the last of just those: a page
  // further down an earlier one, saved later, would put it too early once that page is back in its section.
  const sibling = parent
    ? pageIds.filter((id) => pageParentOf(id) === parent.id && !routeWithin(st.pages[id].route, newRoute)).pop()
    : undefined;
  const follows = sibling ? blockOf(order, place, sibling) : parent ? [parent.id] : [];
  const placeAfter = follows[follows.length - 1];
  // The form's picture of where the page lands, as the list will show it: inside its section's row, after the page it
  // follows there (the last page at the top level, or the section's last page).
  const follower = parent ? sibling : pageIds.filter((id) => depthOf(id) === 0 && !routeWithin(st.pages[id].route, newRoute)).pop();
  // The address as it reads in the list: the section's folders, then the new page's own part, with the number Studio
  // added to a taken address marked so it is seen.
  const typed = !!title.trim();
  const folder = parent?.route ?? '/';
  const ownPart = newRoute.slice(folder.length);
  const numbered = typed && newRoute !== newBase ? /-\d+\/$/.exec(ownPart)?.[0] : undefined;
  const addressChange = !typed
    ? ''
    : newReserved
      ? `${newReserved} is kept for the website’s own files, so the page’s address is ${newRoute}`
      : newRoute !== newBase
        ? `${newBase} is taken, so the page’s address is ${newRoute}`
        : '';
  const savedAfter = st.site.pageOrder.filter((id) => follows.includes(id)).pop();
  // The sections a page can go inside: every page but Home, and not one already four levels down.
  const sections = pageIds.filter((id) => id !== homeId && levels(st.pages[id].route) < MAX_DEPTH);
  // A page added inside another in a language of its own is in that language too, and its link joins the menu of
  // that language's own header (shared/shell-languages.ts).
  const newLanguage = parent?.language ? pageLanguage(st.site, parent) : undefined;
  // The shared header's menu: its instance, when it has a navigation list a page link can join.
  const menuOf = findHeaderMenu(st, newLanguage);
  const headerMenu = menuOf ? { id: menuOf.node.id } : null;
  // Pages options > Edit header menu… edits the menu of the header the page on screen shows, any language's.
  const anyHeaderMenu = shellMenus(st, 'header').length > 0;
  // A page inside another joins the menu under that page's link, when the menu groups links and has one.
  const menuItems = (menuOf?.node.props.links ?? menuOf?.schema.default ?? []) as Array<Record<string, unknown>>;
  const slotUnder = parent && menuOf ? headerMenuSlotUnder(st, menuItems, parent.id, menuOf) : null;
  const navNote =
    parent && slotUnder?.sub
      ? slotUnder.under
        ? `under ${slotUnder.under}`
        : slotUnder.deep
          ? 'in its section’s submenu'
          : `in the submenu of ${parent.title}’s link`
      : null;
  // A page deeper than a submenu goes in the submenu its section is in: the form says so (#1931).
  const deepNote =
    parent && slotUnder?.deep
      ? `Header submenus are one level deep, so a link to a page inside ${parent.title} goes in ${slotUnder.under ? `the ${slotUnder.under} submenu` : 'its section’s submenu'}.`
      : null;
  // A menu with no room where the new page's link would go: shown before it is added, not after. The top level and
  // the submenus have room of their own, so a full bar still takes a page inside another (#1931).
  const room = headerMenuRoom(st, newLanguage);
  const menuFull = !!room && !(slotUnder?.sub ? room.sub : room.top);
  // A locked menu takes no link either (#2404), full or not: it isn't offered, and the form says why.
  const headerLocked = !!room && !!menuOf && !!lockedAt(st.site.shell.header, menuOf.node.id);
  const fullNote =
    !room || !menuFull || headerLocked
      ? null
      : room.max !== undefined && room.count >= room.max
        ? `The header menu is full: it holds ${room.max} links.`
        : `The header menu’s top level is full: it shows ${room.maxTopLevel} links.`;
  // A page at the top level joins the footer's links too, while they have room (#1882); one inside another doesn't.
  const footerRoom = parent ? null : footerMenuRoom(st, newLanguage);
  const footerOf = footerRoom ? shellMenu(st, 'footer', newLanguage) : null;
  const footerLocked = !!footerOf && !!lockedAt(st.site.shell.footer, footerOf.node.id);
  const headerNote = headerLocked ? 'The header menu is locked, so it takes no new link.' : fullNote;
  // A menu filled from somewhere else (a connected list) has no room: the engine adds no link to it.
  const toHeader = !!room && !menuFull && !headerLocked;
  const toFooter = !!footerRoom?.top && !footerLocked;
  // The first checkbox is the header menu's, unless only the footer links can take the page: then it is theirs. Where
  // both can, the footer links have a second checkbox of their own (#4086).
  const footerOnly = !toHeader && (toFooter || !headerMenu);
  // A draft joins neither menu: a link to it would stop the rest of the website from publishing. The menu choices are
  // kept for when Start as draft is turned off again. Drafting is the host's, as for Duplicate as draft.
  const asDraft = !guest && startDraft;
  const joinHeader = toHeader && addToNav && !asDraft;
  const joinFooter = toFooter && addToFooter && !asDraft;
  // The named groups the footer shows its links in: with several, the form asks which one takes the link (#6435).
  const shownGroups = toFooter && footerOf ? footerGroups(st.components[footerOf.node.definitionId], footerOf.node) : [];
  const columnField = footerOf?.schema.fields.column;
  const columns = columnField?.type === 'enum' ? columnField.options.map((o) => o.value) : [];
  // A group chosen stays chosen when a collaborator moves its last link away meanwhile: the new link brings it back.
  const kept = chosenGroup && shownGroups.length && columns.includes(chosenGroup.value) ? chosenGroup : null;
  const footerGroupsShown =
    kept && !shownGroups.some((g) => g.value === kept.value)
      ? [...shownGroups, kept].sort((a, b) => columns.indexOf(a.value) - columns.indexOf(b.value))
      : shownGroups;
  const footerGroup = footerGroupsShown.find((g) => g.value === chosenGroup?.value) ?? footerGroupsShown[0];
  // Left out for the column a new link starts in anyway.
  const sentColumn =
    joinFooter && footerGroup && columnField?.type === 'enum' && footerGroup.value !== columnField.default ? footerGroup.value : undefined;
  // A menu with no links yet takes Home's link before the new page's (#6866): the form says which do.
  const newIn = { language: newLanguage };
  const withHome = [
    joinHeader && menuOf && room && homeLinkFirst(st, menuOf.schema, room.links, newIn) && 'header menu',
    joinFooter && footerOf && footerRoom && homeLinkFirst(st, footerOf.schema, footerRoom.links, newIn) && 'footer links'
  ].filter((w): w is string => !!w);
  const homeNote = withHome.length
    ? `The ${withHome.join(' and ')} ${withHome.length > 1 || withHome[0] === 'footer links' ? 'are' : 'is'} empty, so a link to ${st.pages[homeId].title} goes in first.`
    : null;
  /** A menu checkbox changed by the author: the header menu's, or the footer links'. */
  const chooseMenu = (menu: 'header' | 'footer', on: boolean) => {
    if (menu === 'footer') return setAddToFooter(on);
    navChosen.current = true;
    setAddToNav(on);
  };
  const add = async () => {
    const t = title.trim();
    if (!t || creating || titleOver || !arrange) return;
    setCreating(true);
    // The layout's sample pictures are added to the library with the page, in the same step (#4055).
    const chosen = parseOfferKey(starter);
    const offer = chosen ? pageLayoutsOffered(st).find((o) => o.pack.id === chosen.packId) : undefined;
    const layout = chosen && offer?.items.find((l) => l.id === chosen.id);
    const layoutOp = offer && layout ? { layoutId: layout.id, ...(offer.own ? {} : { layoutTheme: offer.pack.id }) } : {};
    // Sent against the snapshot the address was previewed on: a project that changed meanwhile previews again
    // rather than taking an address it no longer has free.
    const done = await commitOps(
      [
        {
          type: 'page.create',
          title: t,
          route: newRoute,
          ...layoutOp,
          ...(savedAfter ? { afterPageId: savedAfter } : {}),
          ...(newLanguage ? { language: newLanguage } : {}),
          ...(asDraft ? { draft: true } : {}),
          addToNavigation: joinHeader || undefined,
          // Sent only where the two choices differ: left out, the footer links follow the header menu.
          ...(joinFooter !== joinHeader ? { addToFooter: joinFooter } : {}),
          ...(sentColumn ? { footerColumn: sentColumn } : {})
        }
      ],
      `Add page ${t}${asDraft ? ' as a draft' : ''}`,
      undefined,
      snap?.revision
    );
    setCreating(false);
    if (done?.samplePicturesProblem) toast(`The page’s sample pictures couldn’t be added: ${done.samplePicturesProblem}`, 'info');
    const r = done?.results;
    const id = r?.[0]?.pageId as string | undefined;
    if (!id) return addInput.current?.focus();
    // A menu offered that didn't take the link (its rows can't hold the title, say) is named, so the page is not
    // taken to be in it.
    const missed = [
      joinHeader && r?.[0]?.addedToNavigation === false && 'header menu',
      joinFooter && r?.[0]?.addedToFooter === false && 'footer links'
    ].filter(Boolean);
    if (missed.length)
      toast(
        `Added ${t}. Its link couldn’t join the ${missed.join(' or the ')}, so it isn’t there yet.`,
        'info',
        missed.includes('header menu') ? { label: 'Edit menu', run: () => editHeaderMenu(menuOf) } : undefined
      );
    closeForm();
    setQuery('');
    selectPage(id);
    setJustAdded(id);
    setTimeout(() => {
      rowEl(id)?.scrollIntoView({ block: 'nearest' });
      refocus(`[data-page="${id}"]`);
    }, 50);
  };
  /**
   * Reorder, then bring the page that moved into view and say where it is now ("Services moved up, 2 of 7 at the
   * top level"). A move made from the keyboard or a row's menu ends with focus on that row, where its keys work. The
   * header menu keeps its own order, and the move says so (see lastMove).
   */
  const moveTo = async (id: string, o: string[] | null, how: string, focus: boolean) => {
    if (!o) return;
    const opening = snap.workspaceKey;
    // The page and the pages listed under it, which move with it.
    const pages = pagesOf(blockOf(order, place, id));
    // What is saved: every other page keeps its slot where folder rows draw pages together (#5315).
    const saved = savedOrderFor(st, st.site.pageOrder, order, place, id, o);
    const r = await commitOps([{ type: 'page.reorder', pageIds: saved }], 'Reorder pages');
    if (!r) return;
    // The header menu keeps its own order: once the project shows the move, the move says what it did to the menu.
    if (r.workspaceKey === opening && getState().snapshot?.workspaceKey === opening)
      setLastMove({ pageId: id, pages, opening, revision: r.revision, order: saved });
    // A move keeps the page under the same one, so a fold made while it saved stands.
    const section = place.get(id)?.parent;
    const level = o.filter((x) => place.get(x)?.parent === section);
    setAnnounce(
      `${nameOf(id)} ${how}, ${level.indexOf(id) + 1} of ${level.length} ${section ? `in ${nameOf(section)}` : 'at the top level'}`
    );
    requestAnimationFrame(() => {
      const row = rowEl(id);
      row?.scrollIntoView({ block: 'nearest' });
      if (focus) row?.focus({ preventScroll: true });
      if (row && document.activeElement === row) showPeek(row);
    });
  };
  const move = (id: string, by: -1 | 1) => void moveTo(id, stepped(st, order, place, id, by), by < 0 ? 'moved up' : 'moved down', true);
  /** Answer the move's note: focus goes back to the page that moved, where the list's keys work. */
  const endNote = (id: string) => {
    setLastMove(null);
    refocus(`[data-row="${id}"]`);
  };
  /** Reorder the header menu's page links to follow Pages, keeping every other link where it is and each submenu whole. */
  const matchMenu = async () => {
    const now = getState().snapshot;
    if (!now || !headerOrderPlan(now.state)) return setLastMove(null);
    setMatching(true);
    const done = await matchHeaderMenuOrder();
    setMatching(false);
    if (done && lastMove) endNote(lastMove.pageId);
  };
  /** Make the header menu follow Pages from now on: its page links move into that order once the lists are shown. */
  const followPages = async () => {
    setMatching(true);
    const done = await setHeaderMenuOrder('follow');
    setMatching(false);
    if (done && lastMove) endNote(lastMove.pageId);
  };
  const endRename = (id: string, value?: string) => {
    setRenaming(null);
    refocus(`[data-page="${id}"]`);
    const v = value?.trim();
    const from = renameBase.current;
    renameBase.current = null;
    const was = from?.snap?.state.pages[id]?.title ?? st.pages[id]?.title;
    // A rename that changed nothing, which a double click opened its page for: the page left shows again as it was, as if
    // never left, unless the editor has moved on since (another page, view or project).
    const back = renameReturn.current;
    renameReturn.current = null;
    const s = getState();
    if (
      (!v || v === was) &&
      back?.to === id &&
      s.pageId === id &&
      s.snapshot?.workspaceKey === back.opening &&
      plainEditing(s) &&
      Object.hasOwn(s.snapshot.state.pages, back.from)
    )
      selectPage(back.from);
    if (!v || v === was) return;
    // Too long for a title: nothing is cut off or saved. The whole text goes to the page's Title field, refused there
    // with the reason as if typed there (Escape there keeps the old title), and the page's settings open to show it.
    if (v.length > TEXT_LIMITS.pageTitle) {
      const commit = (t: string) => void renamePage(id, was ?? '', t.trim());
      keepRefusedText(
        `page:${id}:title`,
        v,
        { base: from?.snap ?? getState().snapshot, value: was ?? '', commit, ai: from?.ai ?? aiActivity() },
        'Title',
        TEXT_LIMITS.pageTitle,
        () => Object.hasOwn(getState().snapshot?.state.pages ?? {}, id)
      );
      selectPage(id, null);
      setState({ rightTab: 'inspect', dockOpen: true, keptHandoff: getState().keptHandoff + 1 });
      toast(
        `A page title can be up to ${TEXT_LIMITS.pageTitle} characters, and this one is ${v.length}, so it was not saved. It is in the page’s settings to shorten.`,
        'error'
      );
      return;
    }
    // The labels that still say the old title are offered alongside once the rename is saved.
    const rename = () => void renamePage(id, was ?? '', v);
    if (from && (getState().snapshot?.aiBusy || aiActivity() !== from.ai)) commitDraft(from.snap, rename, v, { check: true });
    // Otherwise written only while the title is still the one renaming began from (see commitOps).
    else commitDraft(from?.snap ?? null, rename, v);
  };

  const indexOptions = (index: CollectionPage): MenuItem[] => {
    const { title, collectionId } = index;
    const items: MenuItem[] = [
      { heading: title, wrap: true },
      { label: 'View page', icon: <Eye />, hint: index.route, hintDir: 'ltr', onSelect: () => void openCollectionPage(collectionId) }
    ];
    if (hasContent) items.push({ label: 'Manage entries', icon: <Library />, onSelect: () => void openInContent(collectionId) });
    if (hostOnly && !locked) {
      items.push({
        label: 'Index settings',
        icon: <LayoutList />,
        description: 'Layout, order and filters for this page.',
        onSelect: () => showIndexSettings(collectionId)
      });
      if (st.collections[collectionId].settings.archiveTemplate)
        items.push({ label: 'Edit index design', icon: <Pencil />, onSelect: () => void showArchiveLayout(collectionId) });
    }
    return items;
  };

  const pageMenu = (el: HTMLElement | { x: number; y: number; row: HTMLElement }, id: string) => {
    // A row clicked a moment ago opens first: the menu acts on the page as it then is.
    clicks.settle();
    setMenuFor(id);
    // Beside the sidebar, level with the row, from the ⋯ button, a right-click or the keyboard alike.
    const openAt = (items: Parameters<typeof menu.openAt>[1], label: string) => {
      if (el instanceof HTMLElement) return menu.openAt(el, items, label, { beside: true });
      const at = besideSidebar(el.row, '[role="treeitem"]');
      menu.open(at.x, at.y, items, label, el.row, { beside: true });
    };
    const index = indexes.get(id);
    if (index) return openAt(indexOptions(index), `${index.title} collection page options`);
    const review: EditorDestination = { kind: 'pageSeo', pageId: id, field: 'translationReview' };
    const isHome = id === homeId;
    const draft = isDraftPage(st, st.pages[id]);
    const within = place.get(id)?.parent;
    const under = subpages(id);
    const withPages = movesWithHint(under);
    const duplicate = async (asDraft: boolean) => {
      const r = await applyOps(
        [{ type: 'page.duplicate', pageId: id, ...(asDraft ? { draft: true } : {}) }],
        `Duplicate page ${st.pages[id].title}${asDraft ? ' as a draft' : ''}`
      );
      const copy = r?.[0]?.pageId as string | undefined;
      if (!copy) return;
      // The copy is the page now open, shown in its place, with focus on it so F2 renames the copy.
      setQuery('');
      selectPage(copy);
      setJustAdded(copy);
      requestAnimationFrame(() => (rowEl(copy)?.scrollIntoView({ block: 'nearest' }), rowEl(copy)?.focus({ preventScroll: true })));
    };
    openAt(
      [
        // The whole title, wrapping, where the row shortens it.
        { heading: st.pages[id].title, wrap: true },
        {
          label: 'Page settings',
          icon: <Settings2 />,
          onSelect: () => (open(id, false, null), setState({ rightTab: 'inspect', dockOpen: true }))
        },
        // Another version changed since this one was last updated (#2127): its Translation review, with the versions to check.
        ...(translationsToReview(st, st.pages[id]).length && (!role || guestReaches(review, role, st))
          ? [{ label: 'Review translation', icon: <Languages />, onSelect: () => openEditorDestination(review) }]
          : []),
        // The page opens and the chat becomes an edit of it alone, the message box ready.
        ...(canEdit && aiOffered
          ? [
              {
                label: 'Edit with AI…',
                icon: <Sparkles />,
                onSelect: () => void openSeoChat({ mode: 'edit', scope: 'page', pageId: id, text: '' })
              }
            ]
          : []),
        ...(canEdit ? [{ label: 'Rename', icon: <Pencil />, shortcut: 'F2', onSelect: () => setRenaming(id) }] : []),
        // The row's own toggle is for the pointer and the arrow keys; here it is for everything else.
        ...(under && !finding
          ? [
              folded.has(id)
                ? { label: 'Expand subpages', icon: <ChevronRight />, shortcut: '→', onSelect: () => setFold(id, false) }
                : { label: 'Collapse subpages', icon: <ChevronDown />, shortcut: '←', onSelect: () => setFold(id, true) }
            ]
          : []),
        // Home is the top level itself, and an address four levels down has no room for another.
        ...(!arrange || isHome || levels(st.pages[id].route) >= MAX_DEPTH
          ? []
          : [{ label: 'Add page inside', icon: <FilePlus />, onSelect: () => ((addFrom.current = id), setQuery(''), openForm(id)) }]),
        ...(arrange ? [{ label: 'Duplicate', icon: <Copy />, onSelect: () => void duplicate(false) }] : []),
        // A working copy of a published page, beside Duplicate: the copy stays out of the website until it is published,
        // where Make draft (below) takes this page itself out.
        ...(!hostOnly || locked || draft
          ? []
          : [{ label: 'Duplicate as draft', icon: <FilePen />, hint: 'Copy stays out of website', onSelect: () => void duplicate(true) }]),
        // The page's version in another language, copied, linked and given its address in one step (#4164). Setting a
        // page's language and linking translations are the host's.
        ...(hostOnly && !locked
          ? [
              {
                label: 'Add translation…',
                icon: <Languages />,
                onSelect: () => setState({ modal: { kind: 'add-translation', pageId: id } })
              }
            ]
          : []),
        // The Home page is always published, so a draft is published before it can be Home.
        ...(!arrange || isHome
          ? []
          : [
              {
                label: 'Make home page…',
                icon: <House />,
                hint: draft ? (hostOnly ? 'Publish it first' : 'The host publishes it first') : undefined,
                disabled: draft,
                onSelect: () => setState({ modal: { kind: 'set-home', pageId: id } })
              }
            ]),
        ...(!hostOnly || locked || isHome
          ? []
          : [
              draft
                ? {
                    label: 'Publish page',
                    icon: <Globe />,
                    hint: 'Include in website',
                    onSelect: () => void applyOps([{ type: 'page.update', pageId: id, draft: false }], `Publish page ${st.pages[id].title}`)
                  }
                : {
                    label: 'Make draft',
                    icon: <FilePen />,
                    hint: 'Leave out of website',
                    onSelect: () => requestDraft(id, `Make page ${st.pages[id].title} a draft`)
                  }
            ]),
        // The header menu of the page's language: its link is added or taken out here, as one step.
        ...(arrange
          ? [
              (() => {
                const inMenu = pageHeaderMenu(st, st.pages[id]);
                return inMenu.linked
                  ? {
                      label: 'Remove from header menu',
                      icon: <Menu />,
                      hint: inMenu.removeBlocked ?? undefined,
                      disabled: !!inMenu.removeBlocked,
                      onSelect: () =>
                        void applyOps(
                          [{ type: 'page.setHeaderMenu', pageId: id, inMenu: false }],
                          `Remove page ${st.pages[id].title} from the header menu`
                        )
                    }
                  : {
                      label: 'Add to header menu',
                      icon: <Menu />,
                      hint: inMenu.blocked ?? undefined,
                      disabled: !!inMenu.blocked,
                      onSelect: () =>
                        void applyOps(
                          [{ type: 'page.setHeaderMenu', pageId: id, inMenu: true }],
                          `Add page ${st.pages[id].title} to the header menu`
                        )
                    };
              })()
            ]
          : []),
        ...(!guest && useStore.getState().settings?.developerMode
          ? [{ label: 'View generated source…', icon: <Code />, onSelect: () => setState({ modal: { kind: 'page-source', pageId: id } }) }]
          : []),
        ...(arrange
          ? [
              // Moves keep to the page's level: a section moves with its pages, a page stays in its section.
              { heading: within ? `Order in ${nameOf(within)}` : 'Page order' },
              {
                label: 'Move up',
                icon: <ArrowUp />,
                hint: finding ? 'Clear find to reorder' : withPages,
                shortcut: '⇧⌘↑',
                disabled: finding || !stepped(st, order, place, id, -1),
                onSelect: () => move(id, -1)
              },
              {
                label: 'Move down',
                icon: <ArrowDown />,
                hint: finding ? 'Clear find to reorder' : withPages,
                shortcut: '⇧⌘↓',
                disabled: finding || !stepped(st, order, place, id, 1),
                onSelect: () => move(id, 1)
              },
              { separator: true },
              {
                label: 'Delete page…',
                icon: <Trash2 />,
                danger: true,
                disabled: pageIds.length <= 1 && id !== st.site.homePageId,
                onSelect: () => setState({ modal: { kind: 'delete-page', pageId: id } })
              }
            ]
          : [])
      ],
      `${st.pages[id].title} options`
    );
  };

  // Type-ahead: printable keys jump to the next page whose title starts with what was typed.
  const typeAhead = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey || e.key === ' ') return false;
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' || t.isContentEditable) return false;
    const ta = typeahead.current;
    const now = Date.now();
    ta.text = now - ta.at > 700 ? e.key.toLowerCase() : ta.text + e.key.toLowerCase();
    ta.at = now;
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])];
    const cur = rows.indexOf((document.activeElement as HTMLElement)?.closest('[role="treeitem"]') as HTMLElement);
    // A single repeated letter cycles; a longer prefix keeps the current row if it still matches.
    const repeat = ta.text.length > 1 && [...ta.text].every((c) => c === ta.text[0]);
    const needle = fold(repeat ? ta.text[0] : ta.text);
    const start = needle.length > 1 ? Math.max(0, cur) : cur + 1;
    for (let k = 0; k < rows.length; k++) {
      const r = rows[(start + k) % rows.length];
      if (fold(pageFor(r.dataset.row!)?.title ?? '').startsWith(needle)) {
        e.preventDefault();
        // Focus only: opening a page is Enter or Space, so typing never sends the preview through pages.
        if (r !== rows[cur]) r.focus();
        return true;
      }
    }
    return true;
  };

  // A drop shows its line only where it would change the order without moving any other page in or out of a
  // section; the line's dot sits at the depth the page will have there.
  const dragBlock = dragId ? blockOf(order, place, dragId) : [];
  const dropped = (id: string, at: string, after: boolean) => moved(st, order, place, id, dropOn(order, place, folded, at, after), after);
  const dropTarget = (id: string, after: boolean) => (arrange && dragId && dropped(dragId, id, after) ? { id, after } : null);
  const dropDepth = dragId ? depthOf(dragId) : 0;

  /**
   * A folder's row (#5315): the address that pages sharing a folder with no page at it are drawn under. It folds and
   * unfolds them like a page's subpages, and is nothing else: no page opens, moves, or has options from it.
   */
  // The pages folded away under a closed row that need review, among those a find shows, so a folded section or folder
  // still says how much review it holds (#5927).
  const heldReviewsOf = (id: string, closed: boolean) =>
    closed && st
      ? order.filter(
          (x) =>
            Object.hasOwn(st.pages, x) &&
            (!findRows || findRows.includes(x)) &&
            ancestorsOf(place, x).includes(id) &&
            translationsToReview(st, st.pages[x]).length > 0
        ).length
      : 0;
  const folderRow = (id: string) => {
    const d = depthOf(id);
    const kids = kidsOf(id);
    const closed = kids > 0 && (finding ? findFolded : folded).has(id);
    const heldReviews = heldReviewsOf(id, closed);
    const holdsCurrent = closed && !!openId && ancestorsOf(place, openId).includes(id) && (!findRows || findRows.includes(openId));
    const siblings = sets.get(setKey(id))!;
    const prevId = finding ? shown[shown.indexOf(id) - 1] : order[order.indexOf(id) - 1];
    const nextId = shown[shown.indexOf(id) + 1];
    const goesOn = Math.min(d, nextId ? depthOf(nextId) : 0);
    const label = folderLabel(st, order, place, id);
    const toggle = () => kids > 0 && setFold(id, !closed);
    return (
      <div
        key={id}
        className={[
          'list-item',
          'page-row',
          'folder-row',
          'solo',
          'branch',
          d === 0 && prevId && 'after-section',
          !!context?.has(id) && 'context',
          dragBlock.includes(id) && 'dragging',
          dropAt?.id === id && (dropAt.after ? 'drop-after' : 'drop-before')
        ]
          .filter(Boolean)
          .join(' ')}
        role="treeitem"
        data-row={id}
        id={rowDomId(id)}
        aria-owns={ownedGroup(id)}
        aria-level={d + 1}
        aria-posinset={siblings.indexOf(id) + 1}
        aria-setsize={siblings.length}
        aria-expanded={kids > 0 ? !closed : undefined}
        aria-selected={false}
        aria-label={`${label} folder`}
        aria-description={[
          countOf(subpages(id), id),
          heldReviews > 0 && `${heldReviews} of them ${heldReviews === 1 ? 'needs' : 'need'} review`,
          holdsCurrent && `${st.pages[openId!].title} is open, among its pages`
        ]
          .filter(Boolean)
          .join(', ')}
        style={{ '--depth': d, '--drop-depth': dropDepth } as React.CSSProperties}
        tabIndex={id === tabStop ? 0 : -1}
        aria-keyshortcuts={
          arrange && !finding && !selecting
            ? `Shift+${mac ? 'Meta' : 'Control'}+ArrowUp Shift+${mac ? 'Meta' : 'Control'}+ArrowDown`
            : undefined
        }
        // A folder moves among the rows beside it with all of its pages, as a page moves with its subpages.
        draggable={arrange && !renaming && !finding && !selecting}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          setPeek(null);
          setDragId(id);
        }}
        onDragEnd={endDrag}
        onDragOver={(e) => {
          if (!dragId) return;
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const next = dropTarget(id, e.clientY > r.top + r.height / 2);
          if (next) (e.preventDefault(), (e.dataTransfer.dropEffect = 'move'));
          if (next?.id !== dropAt?.id || next?.after !== dropAt?.after) setDropAt(next);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt((x) => (x?.id === id ? null : x));
        }}
        onDrop={(e) => {
          if (!dragId) return;
          e.preventDefault();
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const o = arrange && dragId ? dropped(dragId, id, e.clientY > r.top + r.height / 2) : null;
          if (dragId && o) void moveTo(dragId, o, 'moved', false);
          endDrag();
        }}
        onClick={() => !selecting && toggle()}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') return void (e.preventDefault(), toggle());
          if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            e.stopPropagation();
            if (arrange && !finding && !selecting) move(id, e.key === 'ArrowUp' ? -1 : 1);
            return;
          }
          if (e.key === 'Escape' && finding) {
            e.stopPropagation();
            setQuery('');
            requestAnimationFrame(() => (rowEl(id)?.scrollIntoView({ block: 'nearest' }), rowEl(id)?.focus({ preventScroll: true })));
          }
          // Left folds its pages away, or goes to the page it is under; Right shows them, or goes to the first.
          if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            e.preventDefault();
            if (e.key === 'ArrowLeft') {
              if (kids && !closed) setFold(id, true);
              else if (place.get(id)?.parent) rowEl(place.get(id)!.parent!)?.focus();
            } else if (closed) setFold(id, false);
            else if (kids) rowEl(shown[shown.indexOf(id) + 1])?.focus();
          }
        }}
      >
        {goesOn > 0 && <span className="page-guides" style={{ '--from': 0, '--to': goesOn } as React.CSSProperties} aria-hidden="true" />}
        {d > goesOn && (
          <span className="page-guides end" style={{ '--from': goesOn, '--to': d } as React.CSSProperties} aria-hidden="true" />
        )}
        {kids > 0 ? (
          <Tooltip
            label={closed ? `Show ${countOf(kids, id)}` : 'Hide its pages'}
            shortcut={closed ? 'expandRow' : 'collapseRow'}
            side="right"
          >
            <button
              type="button"
              className={`page-fold${holdsCurrent ? ' holds-current' : ''}`}
              tabIndex={-1}
              aria-hidden="true"
              aria-expanded={!closed}
              onMouseDown={(e) => (e.preventDefault(), e.currentTarget.closest<HTMLElement>('[role="treeitem"]')?.focus())}
              onClick={(e) => (e.stopPropagation(), toggle())}
            >
              <ChevronRight aria-hidden="true" />
            </button>
          </Tooltip>
        ) : null}
        <span className="page-glyph" aria-hidden="true">
          {closed ? <Folder /> : <FolderOpen />}
        </span>
        <span className="page-text">
          <span className="page-head">
            <span className="page-title folder-title">
              <Marked text={label} words={words} />
            </span>
            {closed && (
              <Tooltip
                side="right"
                label={
                  holdsCurrent
                    ? `${countOf(kids, id)} folded away, with ${st.pages[openId!].title} open`
                    : `${countOf(kids, id)} folded away`
                }
              >
                <span className={`page-fold-count${holdsCurrent ? ' holds-current' : ''}`} aria-hidden="true">
                  {kids}
                </span>
              </Tooltip>
            )}
            {heldReviews > 0 && (
              <span className="badge amber page-review" aria-hidden="true">
                {heldReviews} to review
              </span>
            )}
          </span>
        </span>
      </div>
    );
  };

  const onFindKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'ArrowDown' && shown.length) {
      e.preventDefault();
      rowEl(firstMatch ?? (!shown.includes(tabStop) ? shown[0] : tabStop))?.focus();
    } else if (e.key === 'Enter' && firstMatch) {
      e.preventDefault();
      // Select mode opens nothing: Enter picks the first match instead.
      if (selecting) pickRow(firstMatch, false);
      else open(firstMatch, true);
    } else if (e.key === 'Escape') {
      // Clears the find, then gives focus back to the list, on the row that is its tab stop once all pages show.
      e.stopPropagation();
      flushSync(() => setQuery(''));
      typeahead.current = { text: '', at: 0 };
      listRef.current?.querySelector<HTMLElement>('[data-row][tabindex="0"]')?.focus();
    }
  };
  /** Cmd/Ctrl+F with focus anywhere in the panel finds among its pages; Shift+Cmd/Ctrl+F stays Find and replace. */
  const onPanelKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Escape that nothing inside took (a find, a card, a menu) leaves Select mode.
    if (e.key === 'Escape' && selecting && !e.defaultPrevented && !isImeComposing(e)) {
      e.stopPropagation();
      return stopPicking();
    }
    if (e.key.toLowerCase() !== 'f' || e.shiftKey || e.altKey || !(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
    if (!showFind || e.defaultPrevented || isImeComposing(e)) return;
    // The key is the panel's alone: the editor's own shortcuts (Edit with AI can be bound to it) never see it.
    e.preventDefault();
    e.stopPropagation();
    e.nativeEvent.stopPropagation();
    findInput.current?.focus();
    findInput.current?.select();
  };

  // The files a site is imported from are the project's own computer's (#1964).
  const canImport = !snap.readOnly && !guest;
  /** Open Import for the site's pages (#3695), as Content's Import does, once the post being written is saved (#2155). */
  const importPages = async () => {
    const opening = snap.workspaceKey;
    // What focus goes back to: the options button the menu was opened from, captured before the menu goes.
    const opener = dialogOpener();
    if (importHeld.current) return;
    importHeld.current = true;
    try {
      if (!(await saveOpenPost()))
        return toast('The entry you are writing has a change that is not saved yet. See the note beside it.', 'error');
      openImport({ collectionId: null, pages: true }, opening, opener);
    } finally {
      importHeld.current = false;
    }
  };
  /**
   * The header's options: actions on the pages as a whole. With none to offer, the head has no options button.
   * Folding is the viewer's own, so a project that cannot be changed offers it too.
   */
  const folding: MenuItem[] = hasSubpages
    ? [
        { label: 'Expand all', icon: <ChevronsUpDown />, onSelect: expandAll },
        { label: 'Collapse all', icon: <ChevronsDownUp />, onSelect: collapseAll }
      ]
    : [];
  const headerMenuItems: MenuItem[] =
    canEdit && anyHeaderMenu
      ? [
          {
            id: 'edit-header-menu',
            label: 'Edit header menu…',
            icon: <PanelTop />,
            description: 'The links in the shared header’s menu',
            onSelect: () => editHeaderMenu()
          }
        ]
      : [];
  const importItems: MenuItem[] = canImport
    ? [
        {
          id: 'import',
          label: 'Import…',
          icon: <FileDown />,
          description: `A one-time copy of another site’s pages, from its export, folder or ZIP file, or a published page’s address. An export’s posts go into ${importBlogName(snap.state)}.`,
          onSelect: () => void importPages()
        }
      ]
    : [];
  // Select mode, to delete several pages together (#4654): offered while there is a page other than Home to pick.
  const selectItems: MenuItem[] =
    arrange && !selecting && order.some((id) => id !== homeId)
      ? [
          {
            id: 'select-pages',
            label: 'Select pages…',
            icon: <ListChecks />,
            description: `Pick several pages to delete together. ${mac ? 'Command' : 'Control'}+click a page to start.`,
            onSelect: () => startPicking()
          }
        ]
      : [];
  // Last: the site's own actions (the header menu, Import) come first, as they always have.
  const siteItems = [...headerMenuItems, ...importItems, ...selectItems];
  const pageOptions: MenuItem[] = [...folding, ...(folding.length && siteItems.length ? [{ separator: true }] : []), ...siteItems];
  // An open menu reads these again as the panel renders, so it follows a read that ends while it is up.
  optionsShown.current = pageOptions;
  const openOptions = (el: HTMLElement) => {
    setMenuFor(null);
    menu.openAt(el, () => optionsShown.current, 'Pages options');
  };
  return (
    <div className="pages-panel" onKeyDown={onPanelKey}>
      <div className="panel-head">
        <h3>Pages</h3>
        {!guest && <ReviewBadge pages />}
        {arrange && (
          <button
            className="btn btn-sm btn-ghost pages-head-add"
            aria-expanded={adding}
            // With an empty form open, this button closes it: keep the press from blurring the form first.
            onMouseDown={(e) => adding && !title.trim() && e.preventDefault()}
            aria-controls={adding ? 'pages-add-form' : undefined}
            onClick={() => (adding && !title.trim() ? cancelAdd() : openForm())}
          >
            {/* With a title typed, this button only goes back to the title field: it takes another name, so Add page
                means one thing while the form is filled in, the form's own button that creates the page. */}
            {adding && title.trim() ? (
              <>
                <Pencil aria-hidden="true" /> <span className="pages-head-add-word">Edit title</span>
              </>
            ) : (
              <>
                <Plus aria-hidden="true" /> <span className="pages-head-add-word">Add page</span>
              </>
            )}
          </button>
        )}
        {pageOptions.length > 0 && (
          <Tooltip side="right" label="Pages options">
            <button
              ref={optionsButton}
              className="icon-btn sm pages-head-options"
              aria-label="Pages options"
              {...menu.triggerProps('options')}
              onClick={(e) => openOptions(e.currentTarget)}
            >
              <MoreHorizontal />
            </button>
          </Tooltip>
        )}
      </div>
      {selecting && (
        <div className="pages-select-bar" role="toolbar" aria-label="Selected pages">
          <span className="pages-select-count" aria-live="polite">
            {picks.size ? `${picks.size} selected` : 'Select pages to delete'}
            {picksHidden > 0 && <span className="pages-select-hidden">{`, ${picksHidden} not shown`}</span>}
          </span>
          <button className="btn btn-sm btn-danger pages-select-delete" disabled={!picks.size} onClick={deletePicked}>
            <Trash2 aria-hidden="true" /> Delete…
          </button>
          <button className="btn btn-sm btn-ghost pages-select-done" onClick={stopPicking}>
            Cancel
          </button>
        </div>
      )}
      {showFind && (
        // The band reserves the list's scrollbar gutter, so the field's box is the rows' box at every width. It keeps the
        // chevron lane whenever the site has subpages, never only while they show, so it holds still as a find narrows.
        <div className="pages-find-band">
          <div className={`search pages-find${query ? ' has-query' : ''}`}>
            <Search aria-hidden="true" />
            <input
              ref={findInput}
              className="input"
              placeholder={`Find among ${destinations.length} pages`}
              aria-label={marks ? 'Find a page by title, address or language' : 'Find a page by title or address'}
              aria-controls="pages-tree"
              value={query}
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onFindKey}
            />
            {query && (
              <Tooltip side="right" label="Clear find" shortcut="clearSearch">
                <button
                  className="icon-btn sm pages-find-clear"
                  aria-label="Clear find"
                  onClick={() => (setQuery(''), findInput.current?.focus())}
                >
                  <X />
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      )}
      {matches && matches.size > 0 && (
        <p className="pages-find-count" aria-hidden="true">
          {matches.size} of {destinations.length} pages
        </p>
      )}
      {showFind && !query && reviewCount > 0 && (
        <p className="pages-find-count pages-review-line">
          <button className="pages-review-filter" onClick={() => (setQuery('needs review'), findInput.current?.focus())}>
            <span className="badge amber">Needs review</span>
            <span className="sr-only">, </span>
            {reviewCount === 1 ? '1 page' : `${reviewCount} pages`}
          </button>
        </p>
      )}
      <span className="sr-only" aria-live="polite">
        {matches ? (matches.size ? `${matches.size} of ${destinations.length} pages` : 'No page matches') : ''}
      </span>
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
      {gutter && <PagesGutter gutter={gutter} />}
      <div
        className={`panel-body${scrolled ? ' scrolled' : ''}${more ? ' more' : ''}`}
        ref={bodyRef}
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
      >
        {adding && (
          <div
            ref={formRef}
            // A click on the form's own text or padding keeps focus where it is, so an empty form is not dismissed.
            onMouseDown={(e) => {
              if (!(e.target as HTMLElement).closest('input, select, button, label')) e.preventDefault();
            }}
            id="pages-add-form"
            className="pages-add-form"
            role="group"
            aria-labelledby="pages-add-heading"
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !isImeComposing(e)) (e.stopPropagation(), cancelAdd());
            }}
            // Leaving the form never creates a page by itself: an empty form just goes away, a titled one
            // waits for Add page or Cancel.
            onBlur={(e) => {
              if (!title.trim() && !e.currentTarget.contains(e.relatedTarget as Node | null)) closeForm();
            }}
          >
            <div className="pages-add-heading" id="pages-add-heading">
              New page
            </div>
            <input
              ref={addInput}
              className="input inline-edit"
              autoFocus
              placeholder="Page title"
              aria-label="New page title"
              aria-describedby={titleOver ? 'pages-add-title-note pages-add-route' : 'pages-add-route'}
              aria-invalid={titleOver > 0 || undefined}
              value={title}
              readOnly={creating || !canEdit}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isImeComposing(e)) void add();
              }}
            />
            {titleOver > 0 && (
              <div className="field-error" id="pages-add-title-note">
                {limitNote(titleOver, TEXT_LIMITS.pageTitle, false).text}
              </div>
            )}
            {/* The page as Pages will list it, among the pages around it: what the click makes, and where. A screen
                reader hears the same from the sentence after it, which the title field and Inside point to. */}
            <div className="pages-add-place" aria-hidden="true">
              <span className="cap">
                {parent
                  ? placeAfter === parent.id
                    ? `First inside ${parent.title}`
                    : `Last inside ${parent.title}`
                  : 'Last at the top level'}
              </span>
              {parent && (
                <span className="ctx">
                  <FileText />
                  <span>{parent.title}</span>
                </span>
              )}
              {follower && (
                <span className={`ctx${parent ? ' in' : ''}`}>
                  {follower === homeId ? <House /> : <FileText />}
                  <span>{st.pages[follower].title}</span>
                </span>
              )}
              <span className={`new${parent ? ' in' : ''}`}>
                <Plus />
                <span className="new-text">
                  <span className={typed ? 'title' : 'title empty'}>{typed ? title.trim() : 'Page title'}</span>
                  <span className="route">
                    <span className="label">Address</span>{' '}
                    {typed ? (
                      <span className="value">
                        <span className="dir">{folder}</span>
                        {numbered ? (
                          <>
                            {ownPart.slice(0, -numbered.length)}
                            <b className="added">{numbered.slice(0, -1)}</b>/
                          </>
                        ) : (
                          ownPart
                        )}
                      </span>
                    ) : (
                      <span className="value empty">follows the title</span>
                    )}
                  </span>
                </span>
              </span>
            </div>
            <span className="sr-only" id="pages-add-route">
              Address <span className="value">{typed ? newRoute : 'follows the title'}</span>.{' '}
              <span id="pages-add-where">
                {parent && placeAfter
                  ? placeAfter === parent.id
                    ? `Listed right after ${parent.title}`
                    : `Listed after ${st.pages[placeAfter].title}, last in ${parent.title}`
                  : 'Listed at the end'}
              </span>
              .
            </span>
            {addressChange && (
              <div className="pages-add-taken">
                <Info aria-hidden="true" />
                <span>
                  {newReserved ? (
                    <>
                      <b>{newReserved}</b> is kept for the website’s own files, so this page gets <b>{newRoute}</b>.
                    </>
                  ) : (
                    <>
                      <b>{newBase}</b> is taken,{' '}
                      {numbered ? (
                        <>
                          so <b>{numbered.slice(0, -1)}</b> is added.
                        </>
                      ) : (
                        <>
                          so this page gets <b>{newRoute}</b>.
                        </>
                      )}
                    </>
                  )}
                </span>
              </div>
            )}
            <SaidOnceSettled text={addressChange} />
            {sections.length > 0 && (
              <div className="pages-add-field">
                <label className="label" htmlFor="pages-add-inside">
                  Inside
                </label>
                <select
                  id="pages-add-inside"
                  className="select"
                  value={parent?.id ?? ''}
                  disabled={creating || !canEdit}
                  onChange={(e) => chooseParent(e.target.value || null)}
                  aria-describedby="pages-add-route"
                >
                  <option value="">Top level</option>
                  {sections.map((id) => (
                    <option key={id} value={id}>
                      {' '.repeat(depthOf(id))}
                      {st.pages[id].title}
                      {pageIds.some((o) => o !== id && st.pages[o].title === st.pages[id].title) ? ` (${st.pages[id].route})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="pages-add-field">
              <label className="label" htmlFor="pages-add-starter">
                Starts with
              </label>
              <select
                id="pages-add-starter"
                className="select"
                value={starter}
                disabled={creating || !canEdit}
                aria-describedby="pages-add-starter-note"
                onChange={(e) => setStarter(e.target.value)}
              >
                <option value="">Blank</option>
                {pageLayoutsOffered(st).map((o) => (
                  <optgroup key={o.pack.id} label={o.own ? `${o.pack.name} layouts` : `From ${o.pack.name}`}>
                    {o.items.map((l) => (
                      <option key={l.id} value={offerKey(o.pack.id, l.id)}>
                        {l.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <StarterSample st={st} starter={starter} />
            </div>
            {!guest && (
              <div className="pages-add-draft">
                <label className="pages-add-check">
                  <input
                    type="checkbox"
                    checked={startDraft}
                    disabled={creating || !canEdit}
                    aria-describedby="pages-add-draft-note"
                    onChange={(e) => setStartDraft(e.target.checked)}
                  />
                  Start as draft
                </label>
                <span className="where" id="pages-add-draft-note">
                  {asDraft
                    ? 'Left out of the website and its menus. Add menu links once the page is ready and published.'
                    : 'Keeps the page out of the website until it’s ready'}
                </span>
              </div>
            )}
            {(headerMenu || footerRoom) && !asDraft && (
              <fieldset className="pages-add-menus">
                <legend className="label">Links to it</legend>
                <label className="pages-add-check">
                  <input
                    type="checkbox"
                    checked={footerOnly ? joinFooter : joinHeader}
                    disabled={creating || !canEdit || !(toHeader || toFooter)}
                    aria-describedby={
                      [
                        !footerOnly && joinHeader ? 'pages-add-header-where' : '',
                        headerNote ? 'pages-add-menu-full' : joinHeader && deepNote ? 'pages-add-menu-deep' : '',
                        footerLocked ? 'pages-add-footer-locked' : ''
                      ]
                        .filter(Boolean)
                        .join(' ') || undefined
                    }
                    onChange={(e) => chooseMenu(footerOnly ? 'footer' : 'header', e.target.checked)}
                  />
                  {footerOnly ? 'Footer links' : 'Header menu'}
                </label>
                {!footerOnly && joinHeader && (
                  <span className="where" id="pages-add-header-where">
                    {navNote
                      ? slotUnder?.under
                        ? `A link under ${slotUnder.under}`
                        : 'A link in its section’s submenu'
                      : 'A link at the end of the menu'}
                  </span>
                )}
                {toHeader && toFooter && (
                  <label className="pages-add-check">
                    <input
                      type="checkbox"
                      checked={joinFooter}
                      disabled={creating || !canEdit}
                      onChange={(e) => chooseMenu('footer', e.target.checked)}
                    />
                    Footer links
                  </label>
                )}
                {joinFooter && footerGroupsShown.length > 1 && (
                  <div className="pages-add-group">
                    <label htmlFor="pages-add-footer-group">Footer group</label>
                    <select
                      id="pages-add-footer-group"
                      className="select"
                      value={footerGroup.value}
                      disabled={creating || !canEdit}
                      onChange={(e) => setChosenGroup(footerGroupsShown.find((g) => g.value === e.target.value) ?? null)}
                    >
                      {footerGroupsShown.map((g) => (
                        <option key={g.value} value={g.value}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {!joinHeader && !joinFooter && !headerNote && !footerLocked && (
                  <span className="note">No menu links to it. Visitors reach it through links you add.</span>
                )}
                {homeNote && <span className="note">{homeNote}</span>}
                {joinHeader && deepNote && (
                  <span className="note" id="pages-add-menu-deep">
                    {deepNote}
                  </span>
                )}
                {headerNote && (
                  <span className="note" id="pages-add-menu-full">
                    {headerNote}
                    {!headerLocked && (
                      <>
                        {' '}
                        <button
                          type="button"
                          className="link-btn"
                          disabled={creating}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => editHeaderMenu(menuOf)}
                        >
                          Edit menu
                        </button>{' '}
                        to make room.
                      </>
                    )}
                  </span>
                )}
                {footerLocked && (
                  <span className="note" id="pages-add-footer-locked">
                    The footer links are locked, so they take no new link.
                  </span>
                )}
              </fieldset>
            )}
            {!canEdit && <BlockedNote block={readOnlyBlock(snap)!} />}
            <div className="pages-add-actions">
              {/* While the actions stay at the list's edge over the form, the menu choices under them are out of sight:
                  what the click will add to the menus is said here instead (the fieldset says it to a screen reader). */}
              {(headerMenu || footerRoom || asDraft) && (
                <span className="pages-add-sum">
                  <span aria-hidden="true">
                    {asDraft
                      ? 'Adds a draft, with no menu links.'
                      : joinHeader && joinFooter
                        ? 'Adds header menu and footer links.'
                        : joinHeader
                          ? 'Adds a header menu link.'
                          : joinFooter
                            ? 'Adds a footer link.'
                            : 'Adds no menu links.'}
                  </span>
                  {(toHeader || toFooter || asDraft) && canEdit && (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="link-btn"
                        disabled={creating}
                        aria-label={asDraft ? 'Change whether it starts as a draft' : 'Change the menu links'}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          const choices = formRef.current?.querySelector(asDraft ? '.pages-add-draft' : '.pages-add-menus');
                          choices?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus({ preventScroll: true });
                          choices?.scrollIntoView({ block: 'nearest' });
                        }}
                      >
                        Change
                      </button>
                    </>
                  )}
                </span>
              )}
              <button
                className="btn btn-sm btn-primary"
                disabled={!canEdit || !title.trim() || creating || titleOver > 0}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void add()}
              >
                {creating ? 'Adding page…' : 'Add page'}
              </button>
              <button className="btn btn-sm btn-ghost" disabled={creating} onMouseDown={(e) => e.preventDefault()} onClick={cancelAdd}>
                Cancel
              </button>
            </div>
          </div>
        )}
        <div className="pages-list-wrap" ref={wrapRef}>
          <div
            id="pages-tree"
            // The chevron lane, while any row shown can have a chevron in it.
            className={`list pages-list${finding ? ' finding' : ''}${(findRows ? findRows.some((id) => depthOf(id) > 0) : hasSubpages) ? ' lane' : ''}`}
            role="tree"
            aria-label={finding ? `Pages matching “${query.trim()}”` : 'Pages'}
            aria-multiselectable={selecting || undefined}
            // A tree's own keys (arrows, folding, type-ahead) go without saying: only what this one adds is said.
            aria-description={
              selecting
                ? 'Selecting pages to delete: Space selects a page, Shift+Space selects the pages up to it, Escape stops selecting.'
                : `${canEdit ? 'F2 renames, ' : ''}Shift+F10 opens page options${arrange ? `, Shift+${mac ? 'Command' : 'Control'}+Up or Down moves a page` : ''}.`
            }
            ref={listRef}
            hidden={!shown.length}
            onFocus={(e) => {
              const row = e.target.closest<HTMLElement>('[role="treeitem"]');
              setFocusedRow(row?.dataset.row ?? null);
              showPeek(row);
            }}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPeek(null);
            }}
            onKeyDown={(e) => {
              if (!typeAhead(e)) rovingKeys(e, 'treeitem', { follow: false });
            }}
          >
            {shown.map((id) => {
              if (isFolder(id)) return folderRow(id);
              const index = indexes.get(id);
              const p = pageFor(id);
              const selected = id === openId;
              const isHome = id === homeId;
              const draft = !index && isDraftPage(st, st.pages[id]);
              const d = depthOf(id);
              // While finding: a section shown only because a match sits in it.
              const isContext = !!context?.has(id);
              // The row above in the order (a folded section's last page, so the group still ends), or above in a find.
              const prevId = finding || index ? shown[shown.indexOf(id) - 1] : order[order.indexOf(id) - 1];
              // Versions in other languages that changed since this one was last updated (#2127).
              const behind = !index && st.pages[id].translationReview ? translationsToReview(st, st.pages[id]) : [];
              // Home with nothing else to say is one line: its house glyph says what "/" would. A find's context rows
              // are one line too, unless it is the open page or has a status to show.
              const kids = kidsOf(id);
              const closed = kids > 0 && (finding ? findFolded : folded).has(id);
              const heldReviews = heldReviewsOf(id, closed);
              const solo =
                !heldReviews && ((isContext && !selected && !draft && !behind.length) || (isHome && !draft && !behind.length && !finding));
              const picked = picks.has(id);
              // Another version of the page open: its language mark is outlined, in every language's group (#5927).
              const family = !index && !selected && !!openGroup && translationGroup(st.pages[id]) === openGroup;
              const mark = marks?.get(id);
              // The open page's own code is outlined with its versions', so the set reads as one.
              const ringed = family || (selected && !index && !!mark?.translations.length);
              const cls = [
                'list-item',
                'page-row',
                selecting && 'picking',
                picked && 'picked',
                draft && 'draft',
                selected && 'selected',
                menu.isOpen && menuFor === id && 'menu-open',
                dragBlock.includes(id) && 'dragging',
                renaming === id && 'renaming',
                justAdded === id && 'just-added',
                // A top-level page after a section's last page opens a new group in the outline.
                d === 0 && prevId && (depthOf(prevId) > 0 || kidsOf(id) > 0) && 'after-section',
                subpages(id) > 0 && 'branch',
                solo && 'solo',
                isContext && 'context',
                dropAt?.id === id && (dropAt.after ? 'drop-after' : 'drop-before')
              ]
                .filter(Boolean)
                .join(' ');
              const versions = mark?.translations.length ? `also in ${listOf(mark.translations)}` : 'no linked translations';
              // The language is marked in bold when it is what a find's word names.
              const markFound = !!mark && !isContext && words.some((w) => languageFound(mark, w));
              const noted = noteCounts.get(id) ?? 0;
              const openNoted = `${noted} open ${noted === 1 ? 'note' : 'notes'}`;
              const linked = index ? index.menuLabels.length > 0 : inHeader(id);
              const alias = index?.menuLabels.find((label) => label !== p.title && words.some((w) => fold(label).includes(w)));
              const status = [
                isHome && 'home page',
                index && 'collection page',
                draft && 'draft, left out of the website',
                linked && (alias ? `in the header menu as ${alias}` : 'in the header menu'),
                behind.length && 'translation needs review',
                family && `another version of ${st.pages[openId!].title}`,
                mark && (index ? mark.name : `${mark.name}, ${versions}`),
                noted && openNoted
              ]
                .filter(Boolean)
                .join(', ');
              const section = d > 0 ? place.get(id)?.parent : undefined;
              // Each level's guide stops at the last page of its section: the levels the next row does not reach.
              const nextId = shown[shown.indexOf(id) + 1];
              // The page open is folded away under this one.
              // (While finding, only when the open page is among what the find shows.)
              const holdsCurrent =
                closed && !!openId && ancestorsOf(place, openId).includes(id) && (!findRows || findRows.includes(openId));
              const siblings = sets.get(setKey(id))!;
              const goesOn = Math.min(d, nextId ? depthOf(nextId) : 0);
              // Drawn at the end of the title line, or at the start of the line under it in a narrow panel, so the title
              // keeps the whole width there (PagesPanel.css).
              const langMark = (at: 'head' | 'meta') =>
                mark && (
                  <Tooltip
                    side="right"
                    label={mark.name}
                    state={
                      index
                        ? undefined
                        : family
                          ? `Another version of ${st.pages[openId!].title}`
                          : ringed
                            ? `Its versions in ${listOf(mark.translations)} are outlined too`
                            : versions[0].toUpperCase() + versions.slice(1)
                    }
                  >
                    <span className={`badge page-language ${at}${markFound ? ' found' : ''}${ringed ? ' family' : ''}`} aria-hidden="true">
                      {mark.translations.length > 0 && <Link2 />}
                      <span className="page-language-code">{mark.code}</span>
                    </span>
                  </Tooltip>
                );
              const menuMark = (at: 'head' | 'meta') => (
                <Tooltip side="right" label={index ? `In the header menu as ${listOf(index.menuLabels)}` : 'In the header menu'}>
                  <span className={`page-in-menu ${at}`} aria-hidden="true">
                    <Menu />
                  </span>
                </Tooltip>
              );
              return (
                <div
                  key={id}
                  className={cls}
                  role="treeitem"
                  data-page={index ? undefined : id}
                  data-collection-page={index?.collectionId}
                  data-row={id}
                  id={rowDomId(id)}
                  // The rows are siblings in the DOM, so each says where it sits in the tree, and an open page with
                  // pages inside owns the group that holds them (below).
                  aria-owns={ownedGroup(id)}
                  aria-level={d + 1}
                  aria-posinset={siblings.indexOf(id) + 1}
                  aria-setsize={siblings.length}
                  aria-expanded={kids > 0 ? !closed : undefined}
                  // Select mode's picks are aria-checked, so the open page there is current, not also selected.
                  aria-selected={selecting ? undefined : selected}
                  aria-current={selected ? 'page' : undefined}
                  // Select mode marks each page picked to delete; Home can't be, so it has no mark.
                  aria-checked={selecting && pickable(id) ? picked : undefined}
                  aria-label={status ? `${p.title}, ${status}` : p.title}
                  // The rows folded away aren't there to be counted, so a collapsed page says how many it holds.
                  aria-description={[
                    p.route,
                    index && (hostOnly && !locked ? 'Opens the index for editing' : 'Opens in Preview'),
                    closed && countOf(kids),
                    heldReviews > 0 && `${heldReviews} of them ${heldReviews === 1 ? 'needs' : 'need'} review`,
                    holdsCurrent && `${st.pages[openId!].title} is open, among its subpages`
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  // What a find shows keeps its place: nothing there moves. Browsing alone renames and moves nothing.
                  aria-keyshortcuts={
                    selecting
                      ? undefined
                      : !canEdit || index
                        ? 'Shift+F10'
                        : finding || !arrange
                          ? 'F2 Shift+F10'
                          : `F2 Shift+F10 Shift+${mac ? 'Meta' : 'Control'}+ArrowUp Shift+${mac ? 'Meta' : 'Control'}+ArrowDown`
                  }
                  style={{ '--depth': d, '--drop-depth': dropDepth } as React.CSSProperties}
                  // The list's one tab stop is the open page (else the first); arrows move focus between rows.
                  tabIndex={id === tabStop ? 0 : -1}
                  draggable={!index && arrange && !renaming && !finding && !selecting}
                  onPointerEnter={(e) => e.pointerType !== 'touch' && hoverRow(id)}
                  onPointerLeave={() => hoverRow(null)}
                  onPointerDown={() => hoverRow(null)}
                  onDragStart={(e) => {
                    if (index) return e.preventDefault();
                    // Dragging shows the click before it was single: its page opens before the drag goes on.
                    clicks.settle();
                    e.dataTransfer.effectAllowed = 'move';
                    setPeek(null);
                    setDragId(id);
                  }}
                  onDragEnd={endDrag}
                  onDragOver={(e) => {
                    if (index || !dragId) return;
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    const next = dropTarget(id, e.clientY > r.top + r.height / 2);
                    // Only a place the page can go accepts the drop, so the cursor agrees with the line.
                    if (next) (e.preventDefault(), (e.dataTransfer.dropEffect = 'move'));
                    if (next?.id !== dropAt?.id || next?.after !== dropAt?.after) setDropAt(next);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt((x) => (x?.id === id ? null : x));
                  }}
                  onDrop={(e) => {
                    // Only a page's own move is this row's to take: a folder from the desktop goes to the window (#4563).
                    if (index || !dragId) return;
                    e.preventDefault();
                    // Worked out again from where the page was let go, by the same rule as the line.
                    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                    const o = arrange && dragId ? dropped(dragId, id, e.clientY > r.top + r.height / 2) : null;
                    if (dragId && o) void moveTo(dragId, o, 'moved', false);
                    endDrag();
                  }}
                  // One click opens the page, once no second click follows; a double click renames it without
                  // opening it, so Edit everywhere and the page on the canvas stay as they are.
                  onClick={(e) => {
                    if (index) return void (e.detail <= 1 && open(id));
                    // Select mode picks rows instead of opening them; Cmd/Ctrl+click starts it, with this page picked.
                    if (selecting) return pickRow(id, e.shiftKey);
                    if (arrange && (mac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey) return startPicking(id);
                    // A page row clicked: where switching pages is timed from (scripts/perf: pageSwitch).
                    perfMark('pages.rowClicked', { clicks: e.detail });
                    // A first click starts a new gesture: a page an earlier one opened at once is no longer its to rename.
                    if (e.detail <= 1) openedAtOnce.current = null;
                    clicks.click(id, e.detail);
                  }}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    // Select mode: Space or Enter picks the row (with Shift, the rows up to it), and the row's own
                    // actions (open, rename, move, options) wait until it ends.
                    if (selecting && (e.key === 'Enter' || e.key === ' ')) return void (e.preventDefault(), pickRow(id, e.shiftKey));
                    if (
                      selecting &&
                      (e.key === 'F2' || e.key === 'F10' || e.key === 'ContextMenu' || ((e.metaKey || e.ctrlKey) && e.shiftKey))
                    )
                      return void e.preventDefault();
                    if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), open(id, true));
                    if (e.key === 'F2') (e.preventDefault(), canEdit && !index && setRenaming(id));
                    // Escape puts away a card that shows (the row cut short); with none showing it leaves a find.
                    if (e.key === 'Escape' && peeked && rowClipped(e.currentTarget)) (e.stopPropagation(), setPeek(null), setHover(null));
                    else if (e.key === 'Escape' && finding) {
                      // Escape leaves the find and keeps this row, now in its place in the outline.
                      e.stopPropagation();
                      setQuery('');
                      // A page folded away stays so; focus goes to the page it is folded under.
                      const to = [id, ...ancestorsOf(place, id)].find((x) => visiblePages(order, place, folded).includes(x)) ?? id;
                      requestAnimationFrame(
                        () => (rowEl(to)?.scrollIntoView({ block: 'nearest' }), rowEl(to)?.focus({ preventScroll: true }))
                      );
                    }
                    // Left folds a page's subpages away, or goes to the page it is under; Right shows them, or goes to the first.
                    if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                      e.preventDefault();
                      if (e.key === 'ArrowLeft') {
                        if (kids && !closed) setFold(id, true);
                        else if (place.get(id)?.parent) rowEl(place.get(id)!.parent!)?.focus();
                      } else if (closed) setFold(id, false);
                      else if (kids) rowEl(shown[shown.indexOf(id) + 1])?.focus();
                    }
                    // Shift+Cmd/Ctrl+Up/Down moves the page in the order, as it moves a layer in Layers.
                    if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!index && arrange && !finding) move(id, e.key === 'ArrowUp' ? -1 : 1);
                    }
                    if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      pageMenu({ x: r.left + 24, y: r.bottom, row: e.currentTarget }, id);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (selecting) return;
                    pageMenu({ x: e.clientX, y: e.clientY, row: e.currentTarget }, id);
                  }}
                >
                  {goesOn > 0 && (
                    <span className="page-guides" style={{ '--from': 0, '--to': goesOn } as React.CSSProperties} aria-hidden="true" />
                  )}
                  {d > goesOn && (
                    <span className="page-guides end" style={{ '--from': goesOn, '--to': d } as React.CSSProperties} aria-hidden="true" />
                  )}
                  {/* Before the icon, in a slot every row keeps while any page has subpages, so the icons line up. */}
                  {kids > 0 ? (
                    <Tooltip
                      label={closed ? `Show ${countOf(kids)}` : 'Hide subpages'}
                      shortcut={closed ? 'expandRow' : 'collapseRow'}
                      side="right"
                    >
                      <button
                        type="button"
                        className={`page-fold${holdsCurrent ? ' holds-current' : ''}`}
                        tabIndex={-1}
                        // For the pointer: the row itself says whether it is expanded, and Left and Right fold it (as in Layers).
                        aria-hidden="true"
                        aria-expanded={!closed}
                        aria-label={closed ? `Expand ${countOf(kids)} of ${p.title}` : `Collapse subpages of ${p.title}`}
                        // A press never focuses it: focus goes straight to the row, where the row's keys work, and nothing
                        // (F6, a closing dialog) remembers a hidden button as the place to come back to.
                        onMouseDown={(e) => (e.preventDefault(), e.currentTarget.closest<HTMLElement>('[role="treeitem"]')?.focus())}
                        // Never a click on the row: a click on it just before opens the page first, as before any other action.
                        onClick={(e) => (e.stopPropagation(), clicks.settle(), setFold(id, !closed))}
                      >
                        <ChevronRight aria-hidden="true" />
                      </button>
                    </Tooltip>
                  ) : null}
                  {selecting && (
                    <span className="page-check" data-disabled={!pickable(id) || undefined} aria-hidden="true">
                      {picked && <Check />}
                    </span>
                  )}
                  <span className="page-glyph" aria-hidden="true">
                    {isHome ? <House /> : index ? <Library /> : draft ? <FilePen /> : <FileText />}
                  </span>
                  <span className="page-text">
                    <span className="page-head">
                      <span
                        className="page-title"
                        lang={index ? index.language : pageLanguage(st.site, st.pages[id])}
                        dir={index ? contentLanguage(st.site, index.language).dir : pageDirection(st.site, st.pages[id])}
                      >
                        <Marked text={p.title} words={words} />
                      </span>
                      {/* How many pages are folded away under this one. */}
                      {closed && (
                        <Tooltip
                          side="right"
                          label={[
                            holdsCurrent
                              ? `${countOf(kids)} folded away, with ${st.pages[openId!].title} open`
                              : `${countOf(kids)} folded away`,
                            heldReviews && `${heldReviews} of them ${heldReviews === 1 ? 'needs' : 'need'} review`
                          ]
                            .filter(Boolean)
                            .join(', ')}
                        >
                          <span className={`page-fold-count${holdsCurrent ? ' holds-current' : ''}`} aria-hidden="true">
                            {kids}
                          </span>
                        </Tooltip>
                      )}
                      {/* In the header menu: a quiet mark, so the pages left out of it stand apart without a word (#5218).
                          Before the language, so the codes line up at the end of the line. */}
                      {linked && menuMark('head')}
                      {/* The page's language, with a link when it has versions in others. */}
                      {mark && langMark('head')}
                      {noted > 0 && (
                        <Tooltip side="right" label={openNoted}>
                          <span className="page-notes" aria-hidden="true">
                            <MapPin />
                            {noted}
                          </span>
                        </Tooltip>
                      )}
                      {/* At the end of the title line, so the line under it keeps the row's whole width. */}
                      <span className="actions">
                        <Tooltip side="right" label="Page options" shortcut="rowOptions">
                          <button
                            className="icon-btn sm hover-only"
                            tabIndex={-1}
                            aria-haspopup="menu"
                            aria-expanded={menu.isOpen && menuFor === id}
                            aria-label={index ? `${p.title} collection page options` : `${p.title} options`}
                            // The button is for the pointer; anything that hands it focus (a menu or dialog closing)
                            // hands it on to the row, where the row's keys work.
                            onFocus={(e) => e.currentTarget.closest<HTMLElement>('[role="treeitem"]')?.focus()}
                            onClick={(e) => (e.stopPropagation(), pageMenu(e.currentTarget, id))}
                            onDoubleClick={(e) => e.stopPropagation()}
                          >
                            <MoreHorizontal />
                          </button>
                        </Tooltip>
                      </span>
                    </span>
                    {alias && (
                      <span className="page-meta">
                        In the menu as <Marked text={alias} words={words} />
                      </span>
                    )}
                    {/* A one-line row's marks, for a narrow panel, where every row gives them the line under its title. */}
                    {solo && (mark || linked) && (
                      <span className="page-meta solo-meta">
                        {mark && langMark('meta')}
                        {linked && menuMark('meta')}
                      </span>
                    )}
                    {!solo && (
                      <span className="page-meta">
                        {mark && langMark('meta')}
                        {linked && menuMark('meta')}
                        {draft && <span className="badge page-draft">Draft</span>}
                        {behind.length > 0 && (
                          <Tooltip side="right" state={`${listOf(behind.map((b) => b.title))} changed since this version was last updated`}>
                            <span className="badge amber page-review">Needs review</span>
                          </Tooltip>
                        )}
                        {heldReviews > 0 && (
                          <Tooltip side="right" label={`${heldReviews} folded away ${heldReviews === 1 ? 'needs' : 'need'} review`}>
                            <span className="badge amber page-review">
                              {heldReviews} {behind.length ? 'more inside' : 'to review'}
                            </span>
                          </Tooltip>
                        )}
                        <RouteText
                          route={p.route}
                          words={words}
                          within={
                            section ? (isFolder(section) ? folderLabel(st, order, place, section) : st.pages[section].route) : undefined
                          }
                        />
                      </span>
                    )}
                  </span>
                </div>
              );
            })}
            {/* Each open row with rows under it owns a group of them (APG tree view), so assistive tech has the outline as
                it is drawn. The rows stay siblings for drawing, dragging and the roving keys; these groups only regroup
                them for assistive tech, out of sight and out of the list's flow. */}
            {[...childGroups].map(([parent, kids]) => (
              <div
                key={parent}
                id={`${rowDomId(parent)}-group`}
                className="sr-only"
                role="group"
                aria-owns={kids.map(rowDomId).join(' ')}
              />
            ))}
          </div>
          {finding && !shown.length && (
            <div className="pages-empty">
              <p>
                {marks
                  ? `No page has “${query.trim()}” in its title or address, or as its language.`
                  : `No page has “${query.trim()}” in its title or address.`}
              </p>
              {addPending ? (
                // A page is already being added: go back to it rather than replace its title.
                <button className="btn btn-sm" onClick={() => (setQuery(''), openForm())}>
                  <span className="ellipsis">Return to new page “{title.trim()}”</span>
                </button>
              ) : (
                arrange && (
                  <button className="btn btn-sm" onClick={() => (setQuery(''), openForm(null, query.trim()))}>
                    <Plus aria-hidden="true" />
                    <span className="ellipsis">Add page “{query.trim()}”</span>
                  </button>
                )
              )}
            </div>
          )}
          {peeked && pageFor(peeked.id) && !menu.isOpen && !renaming && !dragId && (
            <ListPeek
              key={peeked.id}
              row={() => rowEl(peeked.id)}
              cut={rowClipped}
              title={pageFor(peeked.id).title}
              route={pageFor(peeked.id).route}
              titleLanguage={contentLanguage(st.site, indexes.get(peeked.id)?.language ?? pageLanguage(st.site, st.pages[peeked.id]))}
              routeDir="ltr"
            />
          )}
          {renaming && st.pages[renaming] && (
            <input
              key={renaming}
              ref={renameInput}
              className="input inline-edit pages-rename"
              style={renameBox ?? { visibility: 'hidden' }}
              defaultValue={st.pages[renaming].title}
              aria-label={`Rename ${st.pages[renaming].title}`}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => endRename(renaming, e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') (e.stopPropagation(), endRename(renaming));
              }}
            />
          )}
        </div>
        <span className="sr-only" role="status">
          {arrange && orderPlan ? `Moved in Pages only. The header menu still lists ${listOf(orderPlan.before)}.` : ''}
        </span>
        {arrange && orderPlan && (
          <div className="pages-order-note" ref={noteRef} role="group" aria-label="Header menu order">
            <p>
              <strong>Moved in Pages only.</strong> The header menu has its own order and still lists {listOf(orderPlan.before)}.
            </p>
            <p>
              Match header menu would list {listOf(orderPlan.after)}.
              {hostOnly ? ' Always follow page order keeps the menu’s links to pages moving with Pages from now on.' : ''} Other links stay
              where they are.
            </p>
            <div className="pages-order-actions">
              <button className="btn btn-sm btn-primary" disabled={matching} onClick={() => void matchMenu()}>
                Match header menu
              </button>
              {hostOnly && (
                <button className="btn btn-sm btn-ghost" disabled={matching} onClick={() => void followPages()}>
                  Always follow page order
                </button>
              )}
              <button className="btn btn-sm btn-ghost" disabled={matching} onClick={() => editHeaderMenu()}>
                Edit menu
              </button>
              <button className="btn btn-sm btn-ghost" disabled={matching} onClick={() => lastMove && endNote(lastMove.pageId)}>
                Keep menu as is
              </button>
            </div>
          </div>
        )}
        <CollectionLayouts state={st} requested={indexRequest?.opening === snap.workspaceKey ? indexRequest.collectionId : null} />
        <StorefrontTemplates state={st} />
      </div>
      {menu.node}
    </div>
  );
});

/** A group's heading bar as the gutter beside it shows it, in the list's scroll coordinates. */
type GutterBand = { group: string; top: number; height: number; ruled: boolean };
/** The list's scrollbar gutter (its place in the panel and width), how far the list scrolls, and the bars beside it. */
type Gutter = { top: number; height: number; width: number; max: number; bands: GutterBand[] };

/** Null when there is nothing to draw: an overlay scrollbar (no gutter), or no group's bar showing (Find hides them). */
function measureGutter(body: HTMLElement): Gutter | null {
  // Its borders aside (clientLeft would count a right-to-left list's gutter too: it is on the left there).
  const edge = getComputedStyle(body);
  const width = body.offsetWidth - body.clientWidth - parseFloat(edge.borderLeftWidth) - parseFloat(edge.borderRightWidth);
  if (width <= 0) return null;
  const port = body.getBoundingClientRect().top + body.clientTop;
  const bands: GutterBand[] = [];
  for (const section of Array.from(body.querySelectorAll<HTMLElement>(':scope > .pages-collections'))) {
    const bar = section.querySelector<HTMLElement>('.pages-group-toggle');
    if (!bar || !bar.getClientRects().length) continue;
    const top = section.getBoundingClientRect().top;
    bands.push({
      group: section.dataset.group ?? '',
      top: top - port + body.scrollTop,
      height: bar.getBoundingClientRect().bottom - top,
      ruled: parseFloat(getComputedStyle(section).borderTopWidth) > 0
    });
  }
  if (!bands.length) return null;
  return { top: body.offsetTop + body.clientTop, height: body.clientHeight, width, max: body.scrollHeight - body.clientHeight, bands };
}

/** The scroll-linked animation, set on the element with priority: following the list's own scroll is position, not
 *  motion, so reduce motion's blanket `animation: none !important` (reset.css) must not stop it. */
function followListScroll(el: HTMLElement | null) {
  if (!el) return;
  el.style.setProperty('animation', 'pages-gutter-follow linear both', 'important');
  el.style.setProperty('animation-timeline', '--pages-scroll', 'important');
}

/**
 * The groups' heading bars carried through the list's scrollbar gutter to the panel's edge. Nothing in a scroller paints
 * into its gutter, so each bar's rest of the way is drawn here, behind the list (whose track is clear, so the thumb stays
 * on top), and moved with the list's scroll by a scroll-driven animation, which runs with the scroll itself, never a
 * frame behind it. Measured only as the list's layout changes (PagesPanel).
 */
function PagesGutter({ gutter }: { gutter: Gutter }) {
  return (
    <div
      className="pages-gutter"
      aria-hidden="true"
      style={
        { top: gutter.top, height: gutter.height, width: gutter.width, '--pages-scroll-max': `${gutter.max}px` } as React.CSSProperties
      }
    >
      {gutter.bands.map((band) => (
        <div
          key={band.group}
          ref={followListScroll}
          className={`pages-gutter-band${band.ruled ? ' ruled' : ''}`}
          data-group={band.group}
          style={{ top: band.top, height: band.height }}
        />
      ))}
    </div>
  );
}

/** Every page size a collection's index can have, so any of them is one choice away (typing a number jumps to it). */
const PAGE_SIZES = Array.from({ length: MAX_PAGE_SIZE }, (_, i) => i + 1);

/**
 * Which collection has its index settings open, remembered for this viewer and project (a convenience, so it may be
 * lost). One at a time, so an open card never pushes the other collections out of reach. Collection IDs such as "posts"
 * recur across projects, so the project's folder is the key.
 */
const indexOpenKey = (dir: string) => `pages-collection-index:${dir}`;
function readIndexOpen(dir: string): string | null {
  try {
    return localStorage.getItem(indexOpenKey(dir));
  } catch {
    return null;
  }
}
function saveIndexOpen(dir: string, collectionId: string | null) {
  try {
    if (collectionId) localStorage.setItem(indexOpenKey(dir), collectionId);
    else localStorage.removeItem(indexOpenKey(dir));
  } catch {
    // Not kept: the settings start closed next time.
  }
}

/**
 * Scrolls the list so the header menu order note at its foot shows whole (#4056), or, when it is taller than the list's
 * view, so its buttons do, at the foot of the view (#5215). `now` corrects the scroll at once, for a note the sidebar
 * reflowed rather than one just drawn. Returns whether it set a smooth scroll going.
 */
function revealNote(note: HTMLElement, now = false): boolean {
  const port = note.closest<HTMLElement>('.panel-body');
  if (!port) return false;
  const top = port.getBoundingClientRect().top + port.clientTop;
  const bottom = top + port.clientHeight;
  const inside = (r: DOMRect) => r.top >= top - 0.5 && r.bottom <= bottom + 0.5;
  const r = note.getBoundingClientRect();
  if (inside(r)) return false;
  let by: number;
  if (r.height <= bottom - top) by = r.top < top ? r.top - top : r.bottom - bottom;
  else {
    const actions = note.querySelector('.pages-order-actions')?.getBoundingClientRect() ?? r;
    if (inside(actions)) return false;
    // Buttons wrapped taller than the view show from their first row.
    by = actions.top < top || actions.height > bottom - top ? actions.top - top : actions.bottom - bottom;
  }
  if (Math.abs(by) < 0.5) return false;
  const smooth = !now && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  port.scrollBy({ top: by, behavior: smooth ? 'smooth' : 'auto' });
  return smooth;
}

/**
 * Scrolls the list so index settings just opened under `toggle` show as far as there is room (#3100): opened at the foot
 * of the list they ran on out of sight, under Get started when the card is open. It scrolls no further than keeps the
 * collection's name in view at the top, so settings taller than the list show from their start, under the collection
 * they belong to.
 */
function revealOpened(toggle: HTMLElement, region: HTMLElement) {
  const port = region.closest<HTMLElement>('.panel-body');
  if (!port) return;
  // The scrollport inside the list's border (a hairline above it while Find shows).
  const top = port.getBoundingClientRect().top + port.clientTop;
  const row = toggle.closest('.pages-collection') ?? toggle;
  const above = row.getBoundingClientRect().top - top;
  // A card closing above it (one is open at a time) can lift the row out of view: bring it back down first.
  const by = above < 0 ? above : Math.min(region.getBoundingClientRect().bottom - (top + port.clientHeight), above);
  if (above >= 0 && by <= 0) return;
  port.scrollBy({ top: by, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/**
 * The settings of a collection's index, in four groups, each under a heading like the Inspector's sections: how it looks
 * (the ready-made layout it takes and that layout's options, or its own design, with View page and Design index under
 * it), its entries (the order they are listed in, how many to a page, whether each category and tag gets a page of its
 * own), what visitors can do with them (Visitor browsing), and what it tells search engines and link previews
 * (`fallback` while it says nothing of its own). Giving up a design of its own goes through the Layout choice, which
 * asks first. The collection's own settings (its fields, groupings and address) are its row's gear, above the card.
 */
function CollectionArchive(props: {
  id: string;
  collectionId: string;
  name: string;
  route: string;
  pageSize: number;
  categories: boolean;
  designed: boolean;
  description: string;
  fallback: string;
  settings: CollectionDoc;
}) {
  const { id, collectionId, name, route, pageSize, categories, designed, description, fallback, settings } = props;
  // The text the field shows, so the default is named as soon as the description is cleared, before it is saved.
  const [shown, setShown] = useState(description);
  useEffect(() => setShown(description), [description]);
  const update = (patch: { pageSize?: number; termArchives?: boolean; authorArchives?: boolean; description?: string }, label: string) =>
    commitOps([{ type: 'collection.update', collectionId, ...patch }], label);
  // Term pages list the entries of each term of the collection's groupings: with none yet, there are none to give.
  const taxonomies = settings.taxonomies ?? {};
  const grouped = Object.keys(taxonomies).some((t) => isArchiveGrouping(t) && !!taxonomies[t] && typeof taxonomies[t] === 'object');
  const head = (part: string) => `${id}-${part}`;
  return (
    <div className="pages-collection-index" id={id} role="group" aria-label={`${name} index`}>
      {/* Deep in a long card, whose settings these are: shown only while the card runs on under the top of the list. */}
      <div className="pages-index-context" aria-hidden="true">
        <span>
          <span className="pages-index-context-name">{name}</span>
          <span className="pages-index-context-what">index</span>
        </span>
      </div>
      <section className="pages-index-group" aria-labelledby={head('look')}>
        <h5 className="pages-index-head" id={head('look')}>
          Look
        </h5>
        <CollectionIndexLayout
          collectionId={collectionId}
          name={name}
          settings={settings}
          actions={
            <div className="pages-collection-actions">
              <button
                className="btn btn-sm"
                onClick={() => void openCollectionPage(collectionId)}
                aria-label={`View page for ${name}`}
                data-testid={`view-index-${collectionId}`}
              >
                <span className="label">View page</span>
              </button>
              {/* The index's own layout, designed on the canvas, in place of the ready-made cards. */}
              <button
                className="btn btn-sm"
                onClick={() => void openArchiveLayout(collectionId)}
                aria-label={designed ? `Edit design of ${name} index` : `Design index of ${name}`}
                data-testid={`design-index-${collectionId}`}
              >
                <span className="label">{designed ? 'Edit design' : 'Design index'}</span>
              </button>
            </div>
          }
        />
      </section>
      <section className="pages-index-group" aria-labelledby={head('entries')}>
        <h5 className="pages-index-head" id={head('entries')}>
          Entries
        </h5>
        <CollectionIndexSort collectionId={collectionId} name={name} settings={settings} />
        <CollectionIndexDates collectionId={collectionId} name={name} settings={settings} />
        <div className="pages-collection-size">
          <Field label="Per page">
            {/* A choice made at once, so no typed value is ever held while the project changes under it. */}
            <select
              className="select sm"
              value={String(pageSize)}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (Number.isInteger(n) && n !== pageSize) void update({ pageSize: n }, `Show ${n} per page on the ${name} index`);
              }}
            >
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {/* With no groupings there is nothing to give pages to: off, it waits for some; on, it can still be turned off. */}
        <SwitchRow
          checked={categories}
          disabled={!grouped && !categories}
          label="Term pages"
          hint={
            grouped
              ? archiveDatesOf(settings)
                ? 'One page per category or tag with an entry the index lists.'
                : 'One page per category or tag.'
              : categories
                ? 'Pages appear once Collection settings adds categories or tags.'
                : 'Add categories or tags in Collection settings first.'
          }
          info="The terms of its other groupings get a page each as well, listing their entries."
          onChange={(on) => void update({ termArchives: on }, on ? 'Give terms their own pages' : 'Stop giving terms their own pages')}
        />
        <SwitchRow
          checked={hasAuthorArchives(settings)}
          label="Author pages"
          hint={
            archiveDatesOf(settings)
              ? 'One page per author credited on an entry the index lists.'
              : 'One page per author credited on a published entry.'
          }
          info={`At ${route}author/ and the author’s slug. A name written out in a byline gets none.`}
          onChange={(on) =>
            void update({ authorArchives: on }, on ? 'Give authors their own pages' : 'Stop giving authors their own pages')
          }
        />
      </section>
      <div className="pages-index-group">
        <CollectionBrowsing
          collectionId={collectionId}
          name={name}
          settings={settings}
          heading
          note={
            !designed
              ? 'On the index, and on lists with browsing on.'
              : archiveLoopIds(settings.archiveTemplate).length
                ? 'On the design’s entry lists, and on lists with browsing on.'
                : 'The design has no entry list, so only lists with browsing on show these.'
          }
        />
      </div>
      <section className="pages-index-group" aria-labelledby={head('seo')}>
        <h5 className="pages-index-head" id={head('seo')}>
          Search &amp; sharing
        </h5>
        <Field
          label="Description"
          hint={shown.trim() ? 'For search results and link previews.' : 'Empty, so search results and link previews use the default.'}
          info={<>Default: “{fallback}”</>}
          infoLabel="Default description"
        >
          <DraftInput
            multiline
            rows={2}
            limit={TEXT_LIMITS.pageDescription}
            keep={`collection:${collectionId}:description`}
            keepWhile={() => {
              // Only while the collection has its index, so a draft hidden by turning it off is offered to copy.
              const c = getState().snapshot?.state.collections[collectionId];
              return !!c && hasArchivePages(c.settings);
            }}
            value={description}
            onDirty={(_, draft) => setShown(draft)}
            onCommit={(v) => update({ description: v }, `Change the ${name} index description`)}
          />
        </Field>
      </section>
    </div>
  );
}

/**
 * One collection: its name (with its settings a button away), one quieter line with its count and where its pages live
 * ("Lists only" when its entries have none of their own), then one line of actions: Entry layout for the layout its
 * entries' pages share, and Index settings, which discloses its index's settings in the card under it. `held` leaves only
 * the page link: for a guest, whose host has the layouts and settings, and in Content mode, which protects them (#5296).
 */
function CollectionRow({
  state,
  id,
  open,
  held,
  expanded,
  onIndex
}: {
  state: ProjectState;
  id: string;
  open: 'entry' | 'index' | null;
  /** Whether its layout and settings are out of reach here. */
  held: boolean;
  /** Whether its index settings are the ones open. */
  expanded: boolean;
  onIndex: (open: boolean) => void;
}) {
  const c = state.collections[id];
  const name = c.settings.name;
  const [settings, setSettings] = useState(false);
  const n = Object.keys(c.entries ?? {}).length;
  const paged = hasDetailPages(c.settings);
  const indexed = hasArchivePages(c.settings);
  const regionId = `pages-collection-index-${id}`;
  // Held again once the entry being written is saved, from the editor's live state: Content mode can come on meanwhile,
  // while this panel is hidden and draws the state it was hidden with.
  const openSettings = () =>
    void saveOpenPost().then((ok) => {
      if (!ok) return toast('The entry you are writing has a change that is not saved yet. See the note beside it.', 'error');
      const now = getState();
      if (collectionDesignOffered(now)) setSettings(true);
    });
  // Settings held once open are closed, not hidden, so unlocking design editing never opens them again by itself.
  useEffect(() => {
    if (held) setSettings(false);
  }, [held]);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // Set when the author opens the settings, so only that brings them into view, never settings remembered open.
  const opening = useRef(false);
  const toggle = () => {
    opening.current = !expanded;
    onIndex(!expanded);
  };
  useLayoutEffect(() => {
    if (!opening.current) return;
    opening.current = false;
    const region = document.getElementById(regionId);
    if (expanded && toggleRef.current && region) revealOpened(toggleRef.current, region);
  }, [expanded, regionId]);
  const route = c.settings.route;
  const page = collectionPages(state).get(indexRowId(id));
  const count = `${n} ${n === 1 ? 'entry' : 'entries'}`;
  const status = open === 'index' ? 'Index design open' : open ? 'Entry layout open' : null;
  const pageAction = held ? `View ${name} page` : `Edit ${name} index`;
  const summary = (
    <>
      <span className="pages-collection-glyph">
        <Library aria-hidden="true" />
      </span>
      <span className="pages-collection-info">
        <span className="pages-collection-name">
          <bdi {...contentLanguage(state.site, page?.language ?? collectionLanguage(state, c.settings))}>{name}</bdi>
        </span>
        <span className="pages-collection-meta one-line">
          <span>
            {count}
            {!paged && ','}
          </span>
          {page ? (
            <span className="pages-collection-link">
              {held ? <Eye aria-hidden="true" /> : <Pencil aria-hidden="true" />}
              <bdi dir="ltr">{ltrPath(page.route)}</bdi>
            </span>
          ) : paged && route ? (
            <span className="pages-collection-route">
              in{' '}
              <span className="pages-collection-path" dir="ltr">
                {route}
              </span>
            </span>
          ) : !paged ? (
            <span className="pages-collection-route">lists only</span>
          ) : null}
        </span>
        {status && <span className="pages-collection-open">{status}</span>}
      </span>
    </>
  );
  return (
    <li className={`pages-collection${open ? ' open' : ''}${held ? '' : ' has-gear'}`} aria-current={open ? 'true' : undefined}>
      {/* One target for the icon, name, count and address. Design controls are independent buttons alongside it. */}
      {page ? (
        <Tooltip side="right" label={pageAction} state={ltrText(ltrPath(page.route))}>
          <button
            type="button"
            className="pages-collection-summary pages-collection-view"
            aria-label={pageAction}
            aria-description={[count, page.route, status].filter(Boolean).join(', ')}
            onClick={() => void selectCollectionPage(id)}
          >
            {summary}
          </button>
        </Tooltip>
      ) : (
        <div className="pages-collection-summary">{summary}</div>
      )}
      <div className="pages-collection-body">
        {!held && paged && (
          <div className="pages-collection-buttons">
            <button
              className="btn btn-sm btn-ghost pages-collection-action"
              aria-label={`Entry layout for ${name}`}
              data-testid={`edit-layout-${id}`}
              onClick={() => openLayout(id)}
            >
              <span className="label">Entry layout</span>
            </button>
            {indexed && (
              <button
                ref={toggleRef}
                className="btn btn-sm btn-ghost pages-collection-action pages-collection-toggle"
                aria-expanded={expanded}
                aria-controls={regionId}
                aria-label={`Index settings of ${name}`}
                onClick={toggle}
              >
                <ChevronRight aria-hidden="true" />
                <span className="label">Index settings</span>
              </button>
            )}
          </div>
        )}
        {/* At the end of the name's line, but after the row's actions in the Tab order (the rare one), before its card. */}
        {!held && (
          <Tooltip side="right" label="Collection settings…">
            <button className="icon-btn sm pages-collection-gear" aria-label={`Collection settings of ${name}`} onClick={openSettings}>
              <Settings2 aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        {!held && indexed && !expanded && <div id={regionId} hidden />}
        {!held && indexed && expanded && (
          <CollectionArchive
            id={regionId}
            collectionId={id}
            name={name}
            route={c.settings.route ?? ''}
            pageSize={archivePageSize(c.settings)}
            categories={hasTermArchives(c.settings)}
            designed={!!c.settings.archiveTemplate}
            description={c.settings.description ?? ''}
            fallback={defaultArchiveDescription(state, id)}
            settings={c.settings}
          />
        )}
      </div>
      {settings && !held && <CollectionSchemaDialog collectionId={id} onClose={() => setSettings(false)} />}
    </li>
  );
}

/**
 * The site's collections, by name, each with the layout its entries' pages share. Entry layout opens it on the canvas,
 * shown on the collection's first entry; a change there changes every entry's page. The one open on the canvas is
 * marked, saying whether it is the entries' layout or the index's design.
 */
function CollectionLayouts({ state, requested }: { state: ProjectState; requested: string | null }) {
  const template = useStore((s) => s.templateMode);
  // A guest's, or a copy editor's the author views the editor as (#5206).
  const guest = useStore(guestEditorShown);
  // Content mode (#2403) refuses every change to a collection's layout and settings (#5296).
  const held = !useStore(collectionDesignOffered);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  // The index the site's preview went to is what the canvas shows, whatever layout is open under it (#3102).
  const previewedAt = useStore(pageAddress);
  const previewed = previewedAt === null ? null : previewPlace(state, previewedAt);
  const dir = useStore((s) => s.snapshot?.dir ?? '');
  // Read again when another project opens in the same panel.
  const [kept, setKept] = useState(() => ({ dir, id: readIndexOpen(dir) }));
  const indexOpen = kept.dir === dir ? kept.id : readIndexOpen(dir);
  const showSettings = (id: string | null) => {
    setKept({ dir, id });
    saveIndexOpen(dir, id);
  };
  // The page row's menu opens the same settings even when Collections was folded. Once drawn, keep the collection's
  // name and the first controls together, as for a press of the disclosure itself.
  useLayoutEffect(() => {
    if (!requested) return;
    if (held || !collectionPages(state).has(indexRowId(requested))) return;
    showSettings(requested);
    requestAnimationFrame(() => {
      const region = document.getElementById(`pages-collection-index-${requested}`);
      const toggle = region?.closest('.pages-collection')?.querySelector<HTMLElement>('.pages-collection-toggle');
      if (!region || !toggle) return;
      toggle.focus({ preventScroll: true });
      revealOpened(toggle, region);
    });
  }, [requested]);
  const ids = Object.keys(state.collections ?? {}).sort(
    (a, b) => state.collections[a].settings.name.localeCompare(state.collections[b].settings.name) || a.localeCompare(b)
  );
  if (!ids.length) return null;
  // A listing in the preview is marked once, in the page list above. Here only a layout open on the canvas is, and not
  // while the preview covers it.
  const openOf = (id: string): 'entry' | 'index' | null =>
    previewed ? null : template?.collectionId === id ? (template.archive ? 'index' : 'entry') : null;
  const current = ids.find((id) => openOf(id));
  const currentWhat = { entry: 'entry layout open', index: 'index design open' };
  return (
    <PagesGroup
      group="collections"
      headId="pages-collections-head"
      label="Collections"
      reveal={!!requested}
      count={ids.length}
      current={current ? `${state.collections[current].settings.name}: ${currentWhat[openOf(current)!]}` : null}
      note={
        guest
          ? 'Only the host can change collection layouts and settings.'
          : readOnly
            ? 'Collection layouts and settings are read-only in this project.'
            : held
              ? `Collection layouts and settings are part of the site’s design. ${CONTENT_MODE_UNLOCK}`
              : undefined
      }
    >
      {ids.map((id) => (
        <CollectionRow
          key={id}
          state={state}
          id={id}
          open={openOf(id)}
          held={held}
          expanded={indexOpen === id}
          onIndex={(open) => showSettings(open ? id : null)}
        />
      ))}
    </PagesGroup>
  );
}
