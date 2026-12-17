/**
 * Hide sidebar and fit page (#6781): on a laptop, the sidebar and the Inspector together leave the page drawn too small to
 * judge its type (46% at 1280px). This view puts the sidebar's list away and fits the page beside the Inspector, which
 * stays, with the selection, its branch (the Inspector's "Part of" and Parts, the status bar's path) and the scale the
 * same as it moves. It is only a view over the panels, like site Preview's (lib/preview-panels): the list it put away
 * and the zoom it replaced come back as it ends, and the author's saved layout never changes.
 *
 * It ends as it began (its key, the Command menu, the status bar's Show button), and as the author asks for a sidebar list
 * (the rail, ⌘\, a jump to Insert), which then shows instead. A zoom chosen meanwhile is the author's and stays. Preview,
 * a workspace over the canvas or Component Studio ends it with the list given back, so they put away and give back what
 * the author had. Another project starts without it.
 *
 * Insert in a cramped window (#6781) is the other half: choosing a section, the author compares it with the page, and the
 * Inspector, which has nothing to do then, steps aside for it (insertTookDock) until Insert closes.
 *
 * Plain functions over the editor's state, so the store, the editor and the tests ask the same question.
 */
import { activeWorkspace, workspaceFor } from './workspace';
import { assetsExpandedShown } from './asset-view';
import { fitPanels, RAILS_WIDTH, type Zoom } from './layout';

/** What the view put away, in the opening it was entered in: the sidebar's list, and the zoom it replaced with Fit (null:
 *  Fit already, or a zoom the author chose meanwhile, which stays). */
export interface PageRoom {
  opening: string;
  leftTab: string;
  zoom: Zoom | null;
}

/** The pasteboard's padding either side of the page, which Fit leaves out (useCanvasSize). */
const PASTEBOARD = 56;

/**
 * The scale the page is legible at beside the panels: under it, a 20px paragraph reads at less than 10px, smaller than
 * the editor's own text, and the panels are costing the page more than they give. Insert gives way to it, and the
 * status bar offers Hide sidebar and fit page under it.
 */
export const LEGIBLE_FIT = 0.5;

export type PageRoomState = Parameters<typeof activeWorkspace>[0] & {
  screen: string;
  snapshot: { workspaceKey: string } | null;
  definitionMode: { studio?: unknown } | null;
  templateMode?: unknown;
  leftTab: string | null;
  assetsExpanded: string | null;
  focusWriting: unknown;
  pageRoom: PageRoom | null;
  /** Design Variations over the canvas, and a theme component shown from Components: the canvas is not the page. */
  designVariations?: unknown;
  componentPreview?: unknown;
  /** The Inspector stepped aside for Insert: putting Insert away would bring it back and shrink the page. */
  insertTookDock?: boolean;
  selection?: unknown;
  showSelection?: number;
};

/** The page canvas in Edit, nothing over it: where the view can be. */
const pageCanvasEditing = (s: Omit<PageRoomState, 'pageRoom' | 'leftTab'> & { leftTab: string | null }): boolean =>
  s.screen === 'editor' &&
  !!s.snapshot &&
  s.mode === 'edit' &&
  !s.definitionMode?.studio &&
  !s.focusWriting &&
  !s.workspace &&
  activeWorkspace(s) === null &&
  !assetsExpandedShown(s) &&
  !s.designVariations &&
  !s.componentPreview;

/** Whether Hide sidebar and fit page can be entered now: a sidebar list beside the page canvas in Edit. */
export const pageRoomOffered = (s: PageRoomState): boolean =>
  !s.pageRoom && !!s.leftTab && !workspaceFor(s.leftTab) && !s.insertTookDock && pageCanvasEditing(s);

/** Whether the view shows now (in the opening it was entered in). */
export const pageRoomShown = (s: Pick<PageRoomState, 'pageRoom' | 'snapshot'>): boolean =>
  !!s.pageRoom && s.pageRoom.opening === s.snapshot?.workspaceKey;

/**
 * The update `p` made to `before`, with Hide sidebar and fit page ended or kept. `layout`: a move the window's room makes,
 * which is no choice of the author's. An update that names `pageRoom` itself (entering or leaving it) is left alone.
 */
export function pageRoomFollows<P extends object>(before: PageRoomState & { zoom: Zoom }, p: P, layout: boolean): P {
  const room = before.pageRoom;
  if (!room || 'pageRoom' in p) return p;
  // Ending it changes the scale: the selection is shown again at the new one, as leaving it from its own controls does.
  const shown = before.selection && before.showSelection !== undefined ? { showSelection: before.showSelection + 1 } : {};
  const next = (more: { pageRoom: PageRoom | null; leftTab?: string; zoom?: Zoom }): P => ({
    ...p,
    ...(more.pageRoom === null && !('showSelection' in p) ? shown : {}),
    ...more
  });
  const at = <K extends keyof PageRoomState>(k: K): PageRoomState[K] => (k in p ? (p as Partial<PageRoomState>)[k]! : before[k]);
  // Another project, or this one opened again, starts without it: nothing is owed from the last.
  if ('screen' in p || at('snapshot')?.workspaceKey !== room.opening) return next({ pageRoom: null });
  // A zoom the author chose meanwhile is theirs, and stays as the view ends.
  const kept = 'zoom' in p && !layout ? { ...room, zoom: null } : room;
  const back = kept.zoom !== null && !('zoom' in p) ? { zoom: kept.zoom } : {};
  // A list asked for (the rail, ⌘\, a jump to Insert) shows: the page gives the sidebar its room back.
  if ('leftTab' in p && p.leftTab && !layout) return next({ pageRoom: null, ...back });
  // Preview, a workspace or Component Studio over the canvas: the list comes back, so what takes over puts away (and
  // later gives back) what the author had.
  const after = {
    screen: at('screen'),
    snapshot: at('snapshot'),
    mode: at('mode'),
    definitionMode: at('definitionMode'),
    workspace: at('workspace'),
    postView: at('postView'),
    post: at('post'),
    leftTab: at('leftTab'),
    assetsExpanded: at('assetsExpanded'),
    focusWriting: at('focusWriting'),
    designVariations: at('designVariations'),
    componentPreview: at('componentPreview')
  };
  if (!pageCanvasEditing(after)) return next({ pageRoom: null, leftTab: room.leftTab, ...back });
  return kept === room ? p : next({ pageRoom: kept });
}

/** The list the author has chosen for the sidebar: while the view has it put away, the one it put away. */
export const roomLeftTab = (s: Pick<PageRoomState, 'leftTab' | 'pageRoom'>): string | null => s.pageRoom?.leftTab ?? s.leftTab;

/**
 * The scale Fit would draw a `viewport`-wide page at, in a window `windowWidth` wide, with the sidebar and the right
 * side at their preferred widths (null: closed), as the panels are fitted to the window (lib/layout fitPanels).
 */
export function fitWith(windowWidth: number, viewport: number, prefs: { left: number | null; right: number | null }): number {
  const w = fitPanels(windowWidth, prefs);
  const canvas = Math.floor(windowWidth) - RAILS_WIDTH - w.left - w.right;
  return Math.min(1, (canvas - PASTEBOARD) / viewport);
}

/** The panels and page as the editor has them now: what decides whether the page is drawn too small beside them. */
export interface RoomNow {
  leftTab: string | null;
  dockOpen: boolean;
  aiOpen: boolean;
  leftWidth: number;
  rightWidth: number;
  viewport: number;
  compareSizes?: boolean;
}

/**
 * Whether the open panels leave the page under a legible scale at Fit in a window `windowWidth` wide, whatever the zoom
 * is now (at 100% the page is cut off instead), and putting the sidebar away would give it more. Unrounded, so a page
 * Zoom names as 50% (49.5%) counts as under it. Compare sizes takes its own room beside the canvas: not then.
 */
export function pageRoomHelps(s: RoomNow, windowWidth: number): boolean {
  if (!s.leftTab || s.compareSizes) return false;
  const right = s.dockOpen || s.aiOpen ? s.rightWidth : null;
  const now = fitWith(windowWidth, s.viewport, { left: s.leftWidth, right });
  return now < LEGIBLE_FIT && fitWith(windowWidth, s.viewport, { left: null, right }) > now;
}

/** What Insert asks of the Inspector as it opens (#6781): whether the Inspector steps aside for the page. */
export interface InsertRoomState extends Omit<PageRoomState, 'pageRoom'> {
  dockOpen: boolean;
  aiOpen: boolean;
  rightTab: string;
  zoom: Zoom;
  viewport: number;
  leftWidth: number;
  rightWidth: number;
  compareSizes?: boolean;
  /** What Preview put away, held while it shows (lib/preview-panels). */
  previewPanels?: unknown;
  pageRoom?: PageRoom | null;
}

/**
 * Whether opening Insert puts the Inspector aside: the page canvas in Edit at Fit, the Inspector showing, and both
 * panels leaving the page under LEGIBLE_FIT where Insert alone would not. Decided once, as Insert opens, never as the
 * window resizes, so nothing moves while the author works.
 */
export function insertTakesDock(s: InsertRoomState, windowWidth: number): boolean {
  if (!s.dockOpen || s.aiOpen || s.rightTab !== 'inspect' || s.zoom !== 'fit' || s.compareSizes) return false;
  if (!pageCanvasEditing({ ...s, leftTab: 'insert' })) return false;
  return (
    fitWith(windowWidth, s.viewport, { left: s.leftWidth, right: s.rightWidth }) < LEGIBLE_FIT &&
    fitWith(windowWidth, s.viewport, { left: s.leftWidth, right: null }) >
      fitWith(windowWidth, s.viewport, { left: s.leftWidth, right: s.rightWidth })
  );
}

/**
 * The update `p` made to `before`, with the Inspector stepping aside as Insert opens in a cramped window and coming back
 * as it closes (#6781). `took`: it stepped aside for this visit to Insert. The author showing or hiding the right side
 * meanwhile, or the AI column taking it, makes it theirs: nothing is owed. `layout`: the window's room moving the panels.
 * `rightNamed`: the caller itself named the right side, as against the store giving it back (the SEO view or Site
 * settings handing back the Inspector they put aside); unset, any right-side field in the update counts as named.
 */
export function insertRoomFollows<P extends object>(
  before: InsertRoomState & { insertTookDock: boolean },
  p: P,
  o: { layout: boolean; windowWidth: number; fresh: boolean; rightNamed?: boolean }
): P {
  const q = p as Partial<InsertRoomState>;
  const rightNamed = o.rightNamed ?? ('dockOpen' in q || 'aiOpen' in q);
  if (o.fresh) return before.insertTookDock ? { ...p, insertTookDock: false } : p;
  const leftTab = 'leftTab' in q ? q.leftTab : before.leftTab;
  if (before.insertTookDock) {
    const named = rightNamed && !o.layout;
    const aiNow = 'aiOpen' in q ? q.aiOpen : before.aiOpen;
    if (named || aiNow) return { ...p, insertTookDock: false };
    if (leftTab === 'insert') return p;
    // Preview holds the sidebar meanwhile, and gives Insert back as Edit returns: nothing has closed it.
    if (before.previewPanels) return p;
    // Into the SEO view or Site settings, which the Inspector steps aside for anyway (#2899): it is owed there instead,
    // and comes back as they are left.
    if (leftTab === 'seo' || leftTab === 'site') return { ...p, insertTookDock: false, dockSteppedAside: true };
    // Insert closed, or another list chosen: the Inspector comes back.
    return { ...p, insertTookDock: false, dockOpen: true };
  }
  if (o.layout || !('leftTab' in q) || leftTab !== 'insert' || before.leftTab === 'insert') return p;
  // Insert given back as Hide sidebar and fit page ends: shown again as the author left it, the Inspector included.
  if ('pageRoom' in q && before.pageRoom?.leftTab === 'insert') return p;
  // Preview giving back the panels it put away: Insert returns as it was.
  if (before.previewPanels) return p;
  // The author's own choice of the right side, in the same update, stands.
  if (rightNamed) return p;
  return insertTakesDock({ ...before, ...q, leftTab: 'insert' }, o.windowWidth) ? { ...p, dockOpen: false, insertTookDock: true } : p;
}

/** The sidebar's lists by name (panels/LeftTabs), as the view's copy says which one it put away. */
const LIST_NAMES: Record<string, string> = {
  pages: 'Pages',
  layers: 'Layers',
  insert: 'Insert',
  components: 'Components',
  assets: 'Assets'
};
/** The name of the list the view puts away, or has put away: "Layers". */
export const roomListName = (tab: string | null | undefined): string => (tab && LIST_NAMES[tab]) || 'the sidebar';
