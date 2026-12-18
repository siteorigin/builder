/**
 * The editor's one store, and `setState`, the way to change it: the rules that keep the panels, the selection and the
 * chat's target in step with what a change puts on screen.
 */
import { useContext } from 'react';
import { create, useStore as useStoreOf, type StoreApi } from 'zustand';
import { NO_COMMENT_PINS } from '@shared/comment-pins';
import { refKey, type ElementRef } from '@shared/types';
import { seoSubjectKey, type SeoViewSubject } from '../lib/seo-view';
import { activeWorkspace, canvasCovered, dockStepsAsideFor, rememberPanelBefore, workspaceFor } from '../lib/workspace';
import { assetsExpandedShown } from '../lib/asset-view';
import { familyOf, sameCanvasView } from '../lib/design-variations';
import { panelsCompact } from '../lib/size-compare';
import { isAssetSort, type AssetSort } from '@shared/asset-order';
import { parseSerpView, SERP_VIEW_KEY, type SerpView } from '../lib/serp-page';
import { parseColumnGridSettings, type ColumnGridSettings } from '../lib/column-grid';
import { hasChatDraft, withDraftSettings } from '../lib/chatDrafts';
import { PANEL_DEFAULTS } from '../lib/layout';
import type { LayerSet } from '../lib/layer-set';
import { slotTargetHolds } from '@shared/slot-target';
import { leaveField } from '../lib/leave-field';
import { postInspectorHost } from '../lib/post-inspector-host';
import type { PostRef } from '../lib/posts';
import { chosenLeftTab, previewPutsPanelsAway } from '../lib/preview-panels';
import { asksForPanel } from '../lib/focus-writing';
import { insertRoomFollows, pageRoomFollows } from '../lib/page-room';
import { perfCount, perfOn, perfSelector } from '../lib/perf';
import type { TemplateMode } from '@shared/template-view';
import type { LeftTab } from './types';
import type { State } from './state';
import { StoreViewContext, overlay, type StoreView } from './overlay';

/** The image order is this person's choice on this computer, kept across projects and restarts. */
const ASSET_SORT_KEY = 'siteorigin.assetSort';
function savedAssetSort(): AssetSort {
  try {
    const v = globalThis.localStorage?.getItem(ASSET_SORT_KEY);
    return isAssetSort(v) ? v : 'newest';
  } catch {
    return 'newest';
  }
}

/** How the canvas's column grid is drawn is remembered the same way. */
const COLUMN_GRID_KEY = 'siteorigin.columnGrid';
function savedColumnGrid(): ColumnGridSettings {
  try {
    return parseColumnGridSettings(JSON.parse(globalThis.localStorage?.getItem(COLUMN_GRID_KEY) ?? 'null'));
  } catch {
    return parseColumnGridSettings(null);
  }
}

/** Which results page is previewed (a computer's or a phone's, light or dark) is remembered the same way. */
function savedSerpView(): SerpView {
  try {
    return parseSerpView(globalThis.localStorage?.getItem(SERP_VIEW_KEY));
  } catch {
    return parseSerpView(null);
  }
}

/**
 * A selection made anywhere but Layers' own Shift and Cmd/Ctrl picks (a canvas click, a crumb, a plain row click,
 * even of the same layer) selects that one layer, so the layers picked with it are let go.
 */
const oneSelection = (p: Partial<State>): Partial<State> => ('selection' in p && !('layerSet' in p) ? { ...p, layerSet: null } : p);
/**
 * A slot picked for Insert to fill is let go by any selection (of an element, or of nothing), by another page,
 * component or layout on the canvas, and by a change to the project that takes away its placement or the slot.
 */
const slotFollows = (p: Partial<State>): Partial<State> => {
  const s = useStore.getState();
  const t = s.slotTarget;
  if (!t || 'slotTarget' in p) return p;
  const gone =
    'selection' in p ||
    ('pageId' in p && p.pageId !== s.pageId) ||
    ('definitionMode' in p && (p.definitionMode?.definitionId ?? null) !== (s.definitionMode?.definitionId ?? null)) ||
    ('templateMode' in p && (p.templateMode?.collectionId ?? null) !== (s.templateMode?.collectionId ?? null)) ||
    ('snapshot' in p && !slotTargetHolds(p.snapshot?.state, t));
  return gone ? { ...p, slotTarget: null } : p;
};
/** Opening a page, or editing a component everywhere, closes a collection's layout: the canvas shows one thing. */
const oneView = (p: Partial<State>): Partial<State> => {
  const s = useStore.getState();
  if ('templateMode' in p || !s.templateMode) return p;
  if (!(('pageId' in p && p.pageId !== s.pageId) || p.definitionMode)) return p;
  // What was selected in the layout goes with it: nothing is ever acted on that the canvas no longer shows.
  const selection = 'selection' in p ? p.selection : s.selection;
  return {
    ...p,
    templateMode: null,
    ...(selection?.owner.kind === 'template' || selection?.owner.kind === 'archive' ? { selection: null } : {})
  };
};

const live = create<State>((set) => ({
  screen: 'welcome',
  openingProject: null,
  damagedProject: null,
  repairedOpen: null,
  wordpressImport: null,
  platformStart: null,
  pendingConnect: null,
  removedRecent: null,
  openingSince: null,
  openingPage: false,
  keptPageShown: false,
  packs: { ready: false, refused: [], userDir: '', devDirs: [] },
  snapshot: null,
  viewAs: null,
  runtime: { state: 'idle' },
  settings: null,
  settingsSaving: 0,
  aiTurnedOff: 0,
  providers: [],
  pageId: null,
  pageReveal: null,
  translationCompare: null,
  indexReveal: null,
  openingIndex: null,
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
  newEntry: null,
  entryListShown: null,
  entryTableShown: null,
  contentScope: null,
  contentPicked: null,
  contentSort: 'newest',
  contentScheduledSort: 'newest',
  seoSubject: null,
  seoFilter: null,
  selection: null,
  layerSet: null,
  slotTarget: null,
  pagePlaces: {},
  previewReturn: null,
  componentsPicked: null,
  componentsStudio: null,
  componentPreview: null,
  assetsExpanded: null,
  designVariations: null,
  designVariationsKept: null,
  conversationsEdited: 0,
  canvasConversations: null,
  chatSwitchBlocked: null,
  chatVariations: null,
  viewport: 1280,
  previewScheme: 'system',
  previewReducedMotion: false,
  columnGridShown: false,
  compareSizes: false,
  canvasAt: null,
  columnGridOpen: false,
  columnGridSite: null,
  columnGrid: savedColumnGrid(),
  canvasReducedMotion: false,
  zoom: 'fit',
  fitScale: null,
  mode: 'edit',
  leftTab: 'pages',
  workspace: null,
  siteSettingsGroup: 'details',
  layersView: 'layers',
  rightTab: 'inspect',
  frameReady: false,
  frameStudio: false,
  drafting: 0,
  refusedDrafts: 0,
  refusedNote: undefined,
  checkRefusal: undefined,
  checkRefusalShown: false,
  keptHandoff: 0,
  leaving: false,
  siteHeld: [],
  conversationsOpening: [],
  previewIssue: null,
  shopViewSwitch: null,
  dockOpen: true,
  dockAwaitsPick: false,
  aiOpen: false,
  focusWriting: null,
  dockSteppedAside: false,
  previewPanels: null,
  pageRoom: null,
  insertTookDock: false,
  leftWidth: PANEL_DEFAULTS.left,
  rightWidth: PANEL_DEFAULTS.right,
  styleScope: 'base',
  styleState: null,
  styleStatePart: null,
  styleFocus: null,
  framedPart: null,
  stylePart: null,
  revealedItem: null,
  openRow: null,
  typedText: null,
  showSelection: 0,
  showMoved: null,
  showChange: null,
  libraryVersion: 0,
  pendingSave: 0,
  modal: null,
  toasts: [],
  historyRetired: 0,
  guestNotesRetired: 0,
  live: { phase: 'idle', lastError: null },
  liveClock: null,
  liveNotice: { id: 0, text: '', run: null },
  livePresence: null,
  elementLock: null,
  shareOpen: false,
  shareStartFailure: null,
  hostingRun: null,
  destinationRun: null,
  sourceSyncing: null,
  sourceSyncCooldowns: {},
  postRead: null,
  publishOpen: false,
  publishAskedAgain: 0,
  writerPrimary: false,
  assetPrimary: false,
  notes: null,
  notesOpen: false,
  notesFocusRequest: null,
  remote: { phase: 'idle', ended: null },
  remotePresence: null,
  remoteAi: null,
  remoteAiDraft: null,
  remoteReload: { seq: 0, revision: null },
  hostThemes: null,
  hostThemeInstall: null,
  joinOpen: false,
  themesOpen: false,
  themesOpener: null,
  themesDesign: null,
  themesAfter: null,
  savedRetired: 0,
  definitionMode: null,
  templateMode: null,
  variantStyle: null,
  variantStyleLeft: null,
  conversation: null,
  aiRuns: {},
  aiRunEnds: {},
  runStatus: null,
  activeRunId: null,
  runMode: null,
  runConversationId: null,
  runSaveable: false,
  runCapturing: false,
  runKeeping: false,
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
  chatRequest: null,
  chatQueue: {},
  chatUnread: {},
  chatContextEnabled: { page: true, scope: 'selection' },
  chatTargetSite: null,
  chatSiteGrants: {},
  chatSetAside: {},
  chatModels: {},
  chatMode: 'edit',
  chatFocus: null,
  chatCommand: null,
  chatCodeAdd: null,
  chatCodeFocus: null,
  chatReveal: null,
  keptSamples: [],
  keptPublicUrl: null,
  publishChoice: null,
  keptSampleContent: [],
  altReviews: [],
  carriedAlts: [],
  sampleKeep: null,
  healthRuleReceipt: null,
  sampleReview: null,
  healthResume: null,
  responsiveCheck: null,
  firstSteps: null,
  personalize: null,
  personalizeAsked: null,
  inspectorFocus: null,
  heldEdits: [],
  unsentTexts: [],
  keptTextView: 'cards',
  canvasDrafts: [],
  canvasRestore: null,
  aiOutcome: null,
  assetSort: savedAssetSort(),
  serpView: savedSerpView(),
  styleCopy: null,
  renameOffer: null,
  detailDepartures: [],
  copyNote: null,
  setState: (p) => set(slotFollows(oneSelection(p)))
}));

// A control can start or stop needing a value while keeping its focus and other local state.
// Keep the hook in place but subscribe to nothing, and never call the selector, while disabled.
const inactive: StoreView = { getState: live.getState, getInitialState: live.getInitialState, subscribe: () => () => {} };
const absent = () => undefined;

/** The part of the state `selector` picks, re-rendering when it changes, as the component's view of the store has it. */
function useStoreView<T>(selector: (s: State) => T): T;
function useStoreView<T>(selector: (s: State) => T, enabled: boolean): T | undefined;
function useStoreView<T>(selector: (s: State) => T, enabled = true): T | undefined {
  const view = useContext(StoreViewContext) ?? live;
  return useStoreOf<StoreView, T | undefined>(enabled ? view : inactive, enabled ? (perfOn ? perfSelector(selector) : selector) : absent);
}
// Each change of the editor's state, for the performance harness (scripts/perf/README.md, the `canvas` scenario).
if (perfOn)
  for (const store of [live, overlay] as Array<Pick<StoreApi<unknown>, 'subscribe'>>) store.subscribe(() => perfCount('store.updates'));

/**
 * The editor's store. As a hook, it is read through the view of the panel the component is in (StoreViewContext);
 * `getState`, `setState` and `subscribe` are always the store's own, so what code does outside rendering sees every
 * change at once, in a hidden panel too.
 */
export const useStore = Object.assign(useStoreView, {
  getState: live.getState,
  // A write straight to the store keeps the workspace in step with the sidebar's list as setState does.
  setState: ((partial, replace) =>
    live.setState(
      typeof partial === 'function' ? (st: State) => withWorkspace(partial(st)) : withWorkspace(partial),
      replace as false
    )) as typeof live.setState,
  subscribe: live.subscribe,
  getInitialState: live.getInitialState
});

/** Changes how search results are previewed everywhere at once, and remembers it where storage allows. */
export function setSerpView(change: Partial<SerpView>) {
  const serpView = { ...useStore.getState().serpView, ...change };
  useStore.setState({ serpView });
  try {
    globalThis.localStorage?.setItem(SERP_VIEW_KEY, JSON.stringify(serpView));
  } catch {
    // Not remembered: the choice still holds until the editor closes.
  }
}

/** Changes how the canvas's column grid is drawn, and remembers it where storage allows. */
export function setColumnGrid(change: Partial<ColumnGridSettings>) {
  const columnGrid = parseColumnGridSettings({ ...useStore.getState().columnGrid, ...change });
  useStore.setState({ columnGrid });
  try {
    globalThis.localStorage?.setItem(COLUMN_GRID_KEY, JSON.stringify(columnGrid));
  } catch {
    // Not remembered: the grid still draws this way until the editor closes.
  }
}

/** Lists images in this order everywhere at once, and remembers it where storage allows. */
export function setAssetSort(sort: AssetSort) {
  useStore.setState({ assetSort: sort });
  try {
    globalThis.localStorage?.setItem(ASSET_SORT_KEY, sort);
  } catch {
    // Not remembered: the order still holds until the editor closes.
  }
}

/** What the Inspector shows its fields for, as it keys them: the selection in the component edited, or with nothing
 *  selected the page, the component or the layout; or none, a theme component previewed over the canvas. */
const inspectorShows = (
  v: Pick<State, 'selection' | 'pageId' | 'definitionMode' | 'templateMode' | 'componentPreview' | 'leftTab' | 'snapshot'>
) => {
  // A theme component shown over the canvas from the Components tab (#5236): the Inspector shows it, read-only, in place
  // of the fields of what is under it (lib/component-open's componentPreviewShown).
  if (v.componentPreview && v.leftTab === 'components' && v.componentPreview.opening === v.snapshot?.workspaceKey) return 'preview';
  const def = v.definitionMode?.definitionId ?? null;
  return JSON.stringify(v.selection ? [v.selection, def] : [null, v.pageId, def, v.templateMode?.collectionId ?? null]);
};

/**
 * Before the Inspector shows its fields for something else, the draft field being typed in there is left, so what it
 * holds is saved (or refused, and offered to copy) for the element it was typed for, with the editor still as it was
 * typed in (#896). Other controls keep their own way of going (a choice's label is offered to copy).
 * Most ways of selecting move focus first (a Layers row, a button), but a pick on the canvas takes none, and a field
 * removed while it has focus never hears its blur. A change to the project that takes the field's element away (an
 * Undo, the AI, the files changing on disk) is left to the field itself as it goes.
 */
function leaveInspectorField(p: Partial<State>) {
  if (
    'snapshot' in p ||
    !('selection' in p || 'pageId' in p || 'definitionMode' in p || 'templateMode' in p || 'componentPreview' in p || 'leftTab' in p)
  )
    return;
  const s = useStore.getState();
  if (inspectorShows({ ...s, ...p }) === inspectorShows(s) || typeof document === 'undefined') return;
  leaveField(document.getElementById('dock-panel-inspect'), '[data-draft-field]');
}

/**
 * The open entry's details in the Inspector, beside the writer (#5309): whose they are while they show, else null.
 * Focus writing puts them out of sight with the rest of the side panels.
 */
const postDetailsShown = (s: State): string | null =>
  activeWorkspace(s) === 'write' && s.dockOpen && s.rightTab === 'inspect' && !s.focusWriting && s.post
    ? `${s.post.collectionId}:${s.post.entryId}`
    : null;

/**
 * The same for the writer's details in the Inspector (#5309): before they go out of sight (the dock put away by its
 * shortcut, another view, focus writing) or are another entry's, the draft field typed in is left, so what it holds is
 * saved for the entry it was typed for while it can still hear its blur.
 */
function leavePostDetailsField(p: Partial<State>) {
  if (
    typeof document === 'undefined' ||
    !(
      'dockOpen' in p ||
      'rightTab' in p ||
      'post' in p ||
      'postView' in p ||
      'workspace' in p ||
      'mode' in p ||
      'leftTab' in p ||
      'focusWriting' in p
    )
  )
    return;
  const s = useStore.getState();
  const was = postDetailsShown(s);
  if (!was || postDetailsShown({ ...s, ...p }) === was) return;
  const host = postInspectorHost();
  const typing = !!host && host.contains(document.activeElement);
  leaveField(host, '[data-draft-field]');
  // The dock put away around the field: focus goes to its rail button, as it does for any control in it, which the
  // editor's own handoff no longer sees once the field has been left. Not when it steps aside for a workspace, which
  // takes focus itself.
  if (typing && p.dockOpen === false && !p.aiOpen && !p.dockSteppedAside && document.activeElement === document.body)
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.querySelector<HTMLElement>('.rail-right [data-rail="inspect"]')?.focus();
    });
}

export const getState = () => useStore.getState();
/**
 * The workspace a write asks for (#2886), from the sidebar list it names before any panel gives way: the SEO or Posts
 * list enters its workspace, another list leaves it, and a hidden sidebar (null) keeps the one held. A write that names
 * its workspace says so itself.
 */
function withWorkspace<T extends Partial<State>>(p: T): T {
  if ('workspace' in p || !('leftTab' in p) || !p.leftTab) return p;
  return { ...p, workspace: workspaceFor(p.leftTab) };
}

/**
 * The right side holds one panel at a time (#3008), at every window width: the AI column or the dock (the Inspector or
 * Site styles). The one brought forward takes the other's place, and the one put away stays away until it is asked for
 * again. Hiding either brings nothing back. Pure, for the tests.
 */
export function oneRightPanel(before: Pick<State, 'aiOpen' | 'dockOpen'>, p: Partial<State>): Partial<State> {
  if (p.aiOpen === true) return p.dockOpen === false || (!('dockOpen' in p) && !before.dockOpen) ? p : { ...p, dockOpen: false };
  if (p.dockOpen === true) return p.aiOpen === false || (!('aiOpen' in p) && !before.aiOpen) ? p : { ...p, aiOpen: false };
  return p;
}

/** Whether the dock steps aside for the workspace (lib/workspace dockStepsAsideFor): the SEO view or Site settings. */
const dockGoesAside = (s: Pick<State, 'workspace' | 'postView' | 'mode' | 'post'>): boolean => dockStepsAsideFor(activeWorkspace(s));

type DockAsideState = Pick<
  State,
  'workspace' | 'postView' | 'mode' | 'post' | 'leftTab' | 'assetsExpanded' | 'snapshot' | 'dockOpen' | 'dockSteppedAside' | 'aiOpen'
>;

/**
 * The dock steps aside for the SEO view and Site settings (#2899), and for Assets widened over the canvas (#5228):
 * they have nothing for it to inspect, and their tables and fields (the images) get its width. Entering one puts a showing dock away and remembers it; leaving gives it back, on
 * the tab it showed, unless the AI column holds the right side by then (#3008): the right side's one panel is not taken
 * from it. The author showing or hiding the dock inside them (its toggle, its shortcut) is a choice kept on leaving, and
 * so is one made on the way out. A move the window's room makes (`layout`) is no choice. In a one-panel window a list
 * asked for on leaving keeps its room, and the dock is not owed any more: nothing comes back as the window grows (#3008).
 * A project opening (`fresh`) starts from its own dock, whatever the last one held.
 * Pure, for the tests: `compact` is whether the window holds one side panel.
 */
export function dockStepsAside(
  before: DockAsideState,
  p: Partial<State>,
  o: { fresh: boolean; layout: boolean; compact: boolean }
): Partial<State> {
  // Most updates touch neither what the workspace is, Assets widened, nor the dock.
  if (
    !o.fresh &&
    !(
      'workspace' in p ||
      'postView' in p ||
      'mode' in p ||
      'post' in p ||
      'dockOpen' in p ||
      'assetsExpanded' in p ||
      'leftTab' in p ||
      'snapshot' in p
    )
  )
    return p;
  const at = <K extends keyof DockAsideState>(k: K): DockAsideState[K] => (k in p ? (p as DockAsideState)[k] : before[k]);
  const after = {
    workspace: at('workspace'),
    postView: at('postView'),
    mode: at('mode'),
    post: at('post'),
    leftTab: at('leftTab'),
    assetsExpanded: at('assetsExpanded'),
    snapshot: at('snapshot'),
    dockOpen: at('dockOpen'),
    aiOpen: at('aiOpen')
  };
  const was = !o.fresh && (dockGoesAside(before) || assetsExpandedShown(before));
  const now = dockGoesAside(after) || assetsExpandedShown(after);
  const asked = 'dockOpen' in p && !o.fresh && !o.layout;
  const aside = !o.fresh && before.dockSteppedAside;
  if (!was && now) {
    if (asked) return { ...p, dockSteppedAside: false };
    // Still owed from a workspace left in a one-panel window (below): it stays owed.
    if (!after.dockOpen) return aside ? p : { ...p, dockSteppedAside: false };
    return { ...p, dockOpen: false, dockSteppedAside: true };
  }
  // Shown, by the author or the window, it is there now: nothing is left to give back. Hidden by the author, it is theirs.
  const shown = aside && (asked || p.dockOpen === true) ? { ...p, dockSteppedAside: false } : p;
  if (!was) return o.fresh ? { ...p, dockSteppedAside: false } : shown;
  if (now) return shown;
  if (!aside) return p;
  if (asked) return { ...p, dockSteppedAside: false };
  // A list asked for on the way out keeps the one panel's room in a one-panel window, and the panel is owed no more. A way
  // out that asks for no list (Preview in site, the open list's own rail button) gives the panel back now, and the
  // window's one slot with it. The AI column opened meanwhile keeps the right side. Assets put back in the sidebar keeps
  // the one panel's room too (an image's details open there), so the panel is owed no more.
  const assetsStay = !dockGoesAside(before) && !!after.leftTab;
  if ((o.compact && (p.leftTab || assetsStay)) || after.aiOpen) return { ...p, dockSteppedAside: false };
  return { ...p, dockSteppedAside: false, dockOpen: true };
}

/** Set while the editor moves the panels to fit the window (layoutChange): those moves are not the author's choices. */
let layoutDriven = false;
/** Whether the update being applied is the window's room moving the panels (layoutChange), not the author. */
export const layoutDrivenNow = (): boolean => layoutDriven;
/** A panel change the window's room made, not the author: the AI column it hides or shows is not saved as their choice. */
export function layoutChange(p: Partial<State>) {
  const outer = layoutDriven;
  layoutDriven = true;
  try {
    setState(p);
  } finally {
    layoutDriven = outer;
  }
}

/** Whether the update being applied asked for the AI column itself, rather than moving it to make room (aiOpenAsked). */
let aiAsked = false;
/**
 * Read by a subscriber while an update is applied: whether that update named `aiOpen` itself, so a choice of the author's
 * is kept with the project and the AI column given way for another panel is not (#2895).
 */
export const aiOpenAsked = (): boolean => aiAsked;

/** Whether the update being applied named `leftTab` itself (leftTabAsked). */
let leftAsked = false;
/**
 * Read by a subscriber while an update is applied: whether that update asked for the sidebar itself. The panels site
 * Preview gives back as it ends (#4051) are no choice of the author's, and are not saved as one.
 */
export const leftTabAsked = (): boolean => leftAsked;

export const setState = (p: Partial<State>) => {
  const before = getState();
  // Kept for this update's subscribers, and given back to an outer update once a subscriber's own update is done.
  const outerAsked = aiAsked;
  aiAsked = 'aiOpen' in p;
  const outerLeftAsked = leftAsked;
  leftAsked = 'leftTab' in p;
  // The panels the caller named itself: what the store adds below (the dock given back, room made) is no choice (#4051).
  const named = { left: 'leftTab' in p, right: 'dockOpen' in p || 'aiOpen' in p };
  // The right panel waiting for a pick (#3765) waits no more once anything shows or hides the right side.
  if (before.dockAwaitsPick && !('dockAwaitsPick' in p) && ('dockOpen' in p || 'aiOpen' in p)) p = { ...p, dockAwaitsPick: false };
  // A panel the author asks for while focus writing mode hides them all ends the mode, so it shows (#3028). Not a move
  // the window's room makes, nor a write that says what becomes of the mode itself.
  if (before.focusWriting && !('focusWriting' in p) && !layoutDriven && asksForPanel(p)) p = { ...p, focusWriting: null };
  // Hide sidebar and fit page (#6781) ends as a list is asked for, or as the canvas stops being the page in Edit: settled
  // before the panels are, so Preview puts away (and later gives back) the list it gives back.
  p = pageRoomFollows(before, p, layoutDriven);
  p = withWorkspace(p);
  // A different view cancels a listing still waiting for its route. A project refresh repeats the editing page's ID
  // while publishing a new listing. Only a real change (or an explicit choice in choosePage) cancels the visit.
  if (
    before.openingIndex &&
    !('openingIndex' in p) &&
    ('screen' in p ||
      ('pageId' in p && p.pageId !== before.pageId) ||
      p.mode === 'edit' ||
      p.workspace ||
      p.templateMode ||
      p.definitionMode)
  )
    p = { ...p, openingIndex: null };
  // Content left: the way back to where a jump to it began, and what that jump asked of its list, go with it (#3018).
  if ('workspace' in p && p.workspace !== 'posts' && (before.contentReturn || before.contentRequest) && !('contentReturn' in p))
    p = { ...p, contentReturn: null, contentRequest: null };
  // Settled before the dock is, so a page or mode change that puts Assets back gives the dock back with it (#5228).
  p = assetsLetGo(before, p);
  const win = typeof window !== 'undefined';
  // Compare sizes counts as a panel in a window without room for both side panels, it and the canvas (#5875).
  const compact = () => win && panelsCompact({ ...before, ...p });
  p = dockStepsAside(before, p, { fresh: 'screen' in p, layout: layoutDriven, compact: compact() });
  // The Inspector steps aside as Insert opens in a window too narrow for the page beside both, and comes back as it
  // closes (#6781): settled after the SEO view's and Site settings' own step aside, which it hands its claim to, and
  // before Preview puts the panels away, so Preview records (and later gives back) the panels as the author has them.
  // Not in a one-panel window, which already holds one of them.
  if (win && !compact())
    p = insertRoomFollows(before, p, {
      layout: layoutDriven,
      windowWidth: window.innerWidth,
      fresh: 'screen' in p,
      rightNamed: named.right
    });
  // A one-panel window meanwhile (Compare sizes, a narrowed window) holds the claim while Insert stays: the author
  // naming the right side, or leaving Insert under the one-panel rules, ends it.
  else if (before.insertTookDock && !('insertTookDock' in p)) {
    const leftTab = 'leftTab' in p ? p.leftTab : before.leftTab;
    if ((named.right && !layoutDriven) || (leftTab !== 'insert' && !before.previewPanels)) p = { ...p, insertTookDock: false };
  }
  p = previewPutsPanelsAway(before, p, {
    fresh: 'screen' in p,
    layout: layoutDriven,
    compact: compact(),
    named
  });
  const one = oneRightPanel(before, p);
  // The AI column put away for the dock is the author's choice too (#3008): the project opens on the dock next time.
  if (one.aiOpen === false && !('aiOpen' in p) && !('screen' in p)) aiAsked = true;
  p = one;
  if (!p.screen && (p.leftTab || p.dockOpen || p.aiOpen) && compact()) {
    // The dock and the AI column are both on the right: whichever shows is the one panel there.
    const right = (p.dockOpen ?? before.dockOpen) || (p.aiOpen ?? before.aiOpen);
    if ((p.leftTab === undefined ? before.leftTab : p.leftTab) && right) {
      // Bringing a panel forward in a compact window gives it the other panel's room. Nothing gives the right side's back
      // (#3008), so the AI column put away for the sidebar is the author's choice, as hiding it would be.
      if (p.dockOpen || p.aiOpen) p = { ...p, leftTab: null };
      else {
        if ((p.aiOpen ?? before.aiOpen) && !layoutDriven) aiAsked = true;
        p = { ...p, dockOpen: false, aiOpen: false };
      }
    }
  }

  // The panel showing as the SEO view or Site settings opens is where leaving it goes back to: the list of a workspace
  // whose list was hidden, Pages for a hidden sidebar, or a project just opened with the view showing.
  if ((p.workspace === 'seo' || p.workspace === 'site') && (before.workspace !== p.workspace || 'screen' in p))
    rememberPanelBefore(p.workspace, 'screen' in p ? 'pages' : ((chosenLeftTab(before) as LeftTab | null) ?? before.workspace ?? 'pages'));
  // A theme component shown from the Components tab goes as the tab closes or the project changes (#3470).
  if (
    before.componentPreview &&
    !('componentPreview' in p) &&
    previewLetGo(
      before.componentPreview,
      'leftTab' in p ? p.leftTab : before.leftTab,
      'snapshot' in p ? p.snapshot?.workspaceKey : before.snapshot?.workspaceKey
    )
  )
    p = { ...p, componentPreview: null };
  // Again, for a sidebar the window's room closed above: the right side it went for keeps the dock's slot, so the dock
  // stepped aside for Assets is owed no more.
  const late = assetsLetGo(before, p);
  if (late !== p) p = assetsExpandedShown(before) && !dockGoesAside({ ...before, ...late }) ? { ...late, dockSteppedAside: false } : late;
  // Design Variations goes as the project changes, as the chat moves to a conversation of another family, and as a
  // workspace, Assets widened or a theme component opened takes the centre (#5175). So it does as the canvas under it
  // changes view (#5404): Edit or Preview, a component opened (in Component Studio too) or a collection's layout, or the
  // design locked or unlocked, so the view asked for shows. Another page shown it follows instead (DesignVariations).
  if (before.designVariations && !('designVariations' in p)) {
    const after = { ...before, ...p };
    if (
      // A layout left for another page or a component (oneView, below) is a view of its own left too.
      !sameCanvasView(before, { ...after, ...oneView(p) }) ||
      (!!after.componentPreview && after.componentPreview !== before.componentPreview) ||
      after.snapshot?.workspaceKey !== before.designVariations.opening ||
      !after.conversation ||
      familyOf(after.conversation) !== before.designVariations.family ||
      canvasCovered(activeWorkspace(after)) ||
      assetsExpandedShown(after)
    )
      p = { ...p, designVariations: null };
  }
  leaveInspectorField(p);
  leavePostDetailsField(p);
  // Asked of the caller's own update: the scope `scopeFollows` puts back by itself is no choice.
  const narrowed = p.chatContextEnabled?.scope === 'selection';
  try {
    const scoped = draftFollows(before, scopeFollows(oneView(p)));
    useStore.setState(setAsideFollows(targetSiteFollows(slotFollows(oneSelection(scoped))), narrowed));
  } finally {
    aiAsked = outerAsked;
    leftAsked = outerLeftAsked;
  }
};

/** Whether a theme component shown from the Components tab is let go of: its tab is not the one open, or its project is not. */
export const previewLetGo = (preview: { opening: string }, leftTab: LeftTab | null | undefined, opening: string | undefined): boolean =>
  leftTab !== 'components' || opening !== preview.opening;

/**
 * Assets widened over the canvas goes back to the sidebar as its tab closes or the project changes (#4637), and as the
 * page shown or the editing mode changes, so the canvas the author asked for is not left out of sight under it. So it
 * does as a component or a collection's layout opens on the canvas, or the canvas leaves one (#5228): Component Studio,
 * a new component opened on its placement.
 */
function assetsLetGo(before: State, p: Partial<State>): Partial<State> {
  if (
    before.assetsExpanded &&
    !('assetsExpanded' in p) &&
    (('leftTab' in p ? p.leftTab : before.leftTab) !== 'assets' ||
      ('snapshot' in p ? p.snapshot?.workspaceKey : before.snapshot?.workspaceKey) !== before.assetsExpanded ||
      ('pageId' in p && p.pageId !== before.pageId) ||
      ('mode' in p && p.mode !== before.mode) ||
      ('definitionMode' in p && (p.definitionMode?.definitionId ?? null) !== (before.definitionMode?.definitionId ?? null)) ||
      ('templateMode' in p && (p.templateMode?.collectionId ?? null) !== (before.templateMode?.collectionId ?? null)))
  )
    return { ...p, assetsExpanded: null };
  return p;
}

/** What is selected on the canvas, by identity: the element, or the layers selected together, whichever of them leads. */
export const canvasTarget = (selection: ElementRef, layerSet: LayerSet | null): string =>
  layerSet && layerSet.ids.length > 1
    ? [`${layerSet.owner.kind}:${layerSet.owner.id}`, ...[...layerSet.ids].sort()].join('|')
    : refKey(selection);

/**
 * A selection set aside by allowing the whole site (#2787) narrows again once the author chooses: another element or
 * set of layers selected, in whichever conversation, or `narrowed`, an update asking for the selection by name (the
 * composer's menu, Edit with AI about this, Edit and try again), which is about the conversation shown. Selecting
 * nothing, or the very same thing again (a preview left, a page come back to), chooses nothing new. An update that
 * says what is set aside keeps it.
 */
function setAsideFollows(p: Partial<State>, narrowed: boolean): Partial<State> {
  if ('chatSetAside' in p) return p;
  const s = useStore.getState();
  const entries = Object.entries(s.chatSetAside);
  if (!entries.length) return p;
  const selection = 'selection' in p ? p.selection : s.selection;
  const now =
    ('selection' in p || 'layerSet' in p) && selection
      ? canvasTarget(selection, ('layerSet' in p ? p.layerSet : s.layerSet) ?? null)
      : null;
  const shown = narrowed ? (p.conversation ?? s.conversation)?.id : undefined;
  const kept = entries.filter(([id, target]) => id !== shown && (now === null || target === now));
  return kept.length === entries.length ? p : { ...p, chatSetAside: Object.fromEntries(kept) };
}

/** The address chosen in Pages takes over immediately. The frame confirming that same address is still one visit. */
function previewMoved(s: State, p: Partial<State>): boolean {
  if (!('openingIndex' in p || 'sitePreviewAt' in p)) return false;
  const pending = 'openingIndex' in p ? p.openingIndex : s.openingIndex;
  const at = 'sitePreviewAt' in p ? p.sitePreviewAt : s.sitePreviewAt;
  return (pending?.route ?? at) !== (s.openingIndex?.route ?? s.sitePreviewAt);
}

/**
 * Whole site chosen with a post, layout or component design open (#1961) is let go as soon as the editor shows anything
 * else: another post or none, a preview gone on elsewhere, another SEO document, panel or editor mode, a layout or design opened or
 * left, another element. Coming back starts from the open one again. An update that says its own choice (Edit and try
 * again) keeps it.
 */
function targetSiteFollows(p: Partial<State>): Partial<State> {
  if ('chatTargetSite' in p) return p;
  const s = useStore.getState();
  if (s.chatTargetSite === null) return p;
  const post = (r: PostRef | null | undefined) => (r ? `${r.collectionId}/${r.entryId}` : null);
  const layout = (t: TemplateMode | null | undefined) => (t ? `${t.archive ? 'archive' : 'template'}:${t.collectionId}` : null);
  const sel = (r: ElementRef | null | undefined) => (r ? refKey(r) : null);
  const moved =
    // An update that sets the composer's own choice (Edit with AI about an element, say) names its own reach.
    'chatContextEnabled' in p ||
    previewMoved(s, p) ||
    ('post' in p && post(p.post) !== post(s.post)) ||
    // A preview that goes on from the post to another address, or the SEO view choosing another document.
    ('postPreviewAt' in p && s.postPreviewAt !== null && p.postPreviewAt !== s.postPreviewAt) ||
    ('seoSubject' in p && (p.seoSubject ? seoSubjectKey(p.seoSubject) : null) !== (s.seoSubject ? seoSubjectKey(s.seoSubject) : null)) ||
    // Another panel, or another workspace. Hiding or showing a held workspace's list shows nothing else.
    ('leftTab' in p &&
      p.leftTab !== s.leftTab &&
      !(s.workspace && ('workspace' in p ? p.workspace : s.workspace) === s.workspace && (p.leftTab === null || s.leftTab === null))) ||
    ('workspace' in p && p.workspace !== s.workspace) ||
    ('mode' in p && p.mode !== s.mode) ||
    ('templateMode' in p && layout(p.templateMode) !== layout(s.templateMode)) ||
    ('definitionMode' in p && (p.definitionMode?.definitionId ?? null) !== (s.definitionMode?.definitionId ?? null)) ||
    ('selection' in p && sel(p.selection) !== sel(s.selection));
  return moved ? { ...p, chatTargetSite: null } : p;
}

/**
 * Show a draft and the mode it was written in together, before Enter can send it. A conversation switch
 * also puts aside an explicit scope choice for this draft, for as long as the same page and selection remain.
 * The conversation's own whole-site grant and a starter's temporary widening are handled separately in Chat.
 */
function draftFollows(before: State, p: Partial<State>): Partial<State> {
  const previous = before.conversation?.id;
  const id = ('conversation' in p ? p.conversation : before.conversation)?.id;
  if (!id || (p.snapshot && p.snapshot.workspaceKey !== before.snapshot?.workspaceKey)) return p;
  const moved = previous !== id;
  if (
    !moved &&
    !p.chatMode &&
    !p.chatContextEnabled &&
    !('selection' in p) &&
    !p.chatDrafts &&
    !p.chatImages &&
    !p.chatTextFiles &&
    !p.chatScreenshots &&
    !p.chatCopiedComponent
  )
    return p;
  const drafts = {
    chatDrafts: p.chatDrafts ?? before.chatDrafts,
    chatImages: p.chatImages ?? before.chatImages,
    chatTextFiles: p.chatTextFiles ?? before.chatTextFiles,
    chatScreenshots: p.chatScreenshots ?? before.chatScreenshots,
    chatCopiedComponent: p.chatCopiedComponent ?? before.chatCopiedComponent
  };
  const preferences = p.chatDraftSettings ?? before.chatDraftSettings;
  const draft = hasChatDraft(drafts, id);
  const selected = 'selection' in p ? p.selection : before.selection;
  if (moved) {
    const saved = draft ? preferences[id] : undefined;
    if (saved && !p.chatMode) p = { ...p, chatMode: saved.mode };
    const scopes = p.chatDraftScopes ?? before.chatDraftScopes;
    const { [id]: chosen, ...rest } = scopes;
    // Moving a loose draft to a fresh ID also retires the scope held under its old ID.
    if (p.chatDraftSettings) for (const key of Object.keys(rest)) if (!preferences[key]) delete rest[key];
    // A simultaneous move to another page or selection already discarded the previous choices.
    if (previous && !p.chatDraftScopes && before.chatContextEnabled.scope !== 'selection' && hasChatDraft(drafts, previous))
      rest[previous] = before.chatContextEnabled;
    const restorePage = saved?.pageOnly && !selected;
    if (previous || restorePage)
      p = {
        ...p,
        chatDraftScopes: rest,
        chatContextEnabled: p.chatContextEnabled ?? (draft && chosen ? chosen : { page: true, scope: restorePage ? 'page' : 'selection' })
      };
  }
  const scope = (p.chatContextEnabled ?? before.chatContextEnabled).scope;
  const narrow = scope === 'page' || (scope === 'selection' && !!selected);
  // Edit with AI sets a target and opens Edit. An existing question is still a question until
  // the author picks a mode in the composer. Keep it that way through typing and a restart too.
  // Edit and try again supplies the message itself, after asking to replace any draft.
  const mode = p.chatMode ?? before.chatMode;
  const reviewQuestion =
    !moved && mode === 'edit' && preferences[id]?.mode === 'ask' && (!p.chatMode || (p.chatContextEnabled && !p.chatDrafts));
  const next = withDraftSettings(
    preferences,
    id,
    draft ? { mode: reviewQuestion ? 'ask' : mode, ...(narrow ? { pageOnly: true } : {}) } : undefined
  );
  return next === preferences ? p : { ...p, chatDraftSettings: next };
}

/**
 * What the next AI message may change starts again from the selected element (or, with none, the page) whenever what
 * the editor shows changes: another page, a component edited everywhere or not, another element, set of layers or none
 * (#3357: one layer picked alone from those selected with it is another target too), the SEO view
 * opened or left, or another document chosen there. A choice
 * made for one view never carries into the next. An update that says its own scope ("Edit and try again", Edit with AI
 * about this) keeps it.
 */
function scopeFollows(p: Partial<State>): Partial<State> {
  const s = useStore.getState();
  const held = Object.keys(s.chatDraftScopes).length > 0;
  const variations = s.chatVariations && !('chatVariations' in p);
  if (!held && !variations && (p.chatContextEnabled || s.chatContextEnabled.scope === 'selection')) return p;
  const subject = (x: SeoViewSubject | null | undefined) => (x ? seoSubjectKey(x) : null);
  const moved =
    ('pageId' in p && p.pageId !== s.pageId) ||
    previewMoved(s, p) ||
    // The SEO view's document is what a message is about while the view shows (#700): opening, leaving or changing it is
    // another view too. One it remembers while another panel shows (let go once deleted) is not.
    ('seoSubject' in p && subject(p.seoSubject) !== subject(s.seoSubject) && ('workspace' in p ? p.workspace : s.workspace) === 'seo') ||
    ('workspace' in p && (p.workspace === 'seo') !== (s.workspace === 'seo')) ||
    ('definitionMode' in p && (p.definitionMode?.definitionId ?? null) !== (s.definitionMode?.definitionId ?? null)) ||
    ('templateMode' in p && (p.templateMode?.collectionId ?? null) !== (s.templateMode?.collectionId ?? null)) ||
    selectsAnother(p, s);
  // Try variations from the canvas or Inspector is an instruction for this selection alone.
  // Going back to Edit or to a chat after leaving it should never silently double the next send.
  if (
    variations &&
    (moved ||
      p.chatMode === 'ask' ||
      (p.chatContextEnabled && p.chatContextEnabled.scope !== s.chatContextEnabled.scope) ||
      ('conversation' in p && p.conversation?.id !== s.conversation?.id) ||
      ('snapshot' in p && p.snapshot?.workspaceKey !== s.snapshot?.workspaceKey))
  )
    p = { ...p, chatVariations: null };
  if (!moved) return p;
  if (held) p = { ...p, chatDraftScopes: {} };
  return p.chatContextEnabled || s.chatContextEnabled.scope === 'selection'
    ? p
    : { ...p, chatContextEnabled: { ...s.chatContextEnabled, scope: 'selection' } };
}

/**
 * Whether an update selects another target than the one selected now, by identity (canvasTarget): another element or
 * none, or another set of layers selected together, as the update leaves them (a selection made anywhere but Layers' own
 * picks lets the layers selected with it go, oneSelection). One layer picked alone from those selected with it is
 * another target (#3357).
 */
function selectsAnother(p: Partial<State>, s: State): boolean {
  if (!('selection' in p || 'layerSet' in p)) return false;
  const target = (r: ElementRef | null | undefined, set: LayerSet | null | undefined) => (r ? canvasTarget(r, set ?? null) : null);
  return (
    target('selection' in p ? p.selection : s.selection, 'layerSet' in p ? p.layerSet : 'selection' in p ? null : s.layerSet) !==
    target(s.selection, s.layerSet)
  );
}
