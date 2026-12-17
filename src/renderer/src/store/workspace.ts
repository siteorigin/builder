/** The editor's layout: its sidebar and panels, the page's width and zoom, and the places kept with the project. */
import type { LocalWorkspaceState, SavedLayout } from '@shared/api';
import { isContainerScope, type ElementRef, type StyleScope } from '@shared/types';
import { VIEWPORT_PRESETS, scopeForWidth, type ViewportPreset } from '@shared/styles';
import {
  activeWorkspace,
  canvasCovered,
  panelAfter,
  panelAfterSeo,
  entryTableTakesSidebar,
  sidebarBesideTable,
  viewChoice
} from '../lib/workspace';
import { restorePanelWidth, restoreViewport, restoreZoom, type Zoom } from '../lib/layout';
import type { SlotTarget } from '@shared/slot-target';
import { focusWritingShown, focusWritingTarget } from '../lib/focus-writing';
import { pageRoomOffered, pageRoomShown } from '../lib/page-room';
import { notePlace } from '../lib/page-place';
import type { LeftTab, RightTab, Modal, InspectorFocus } from './types';
import type { State } from './state';
import { api } from './api';
import { getState, useStore, setState } from './instance';

const LEFT_TABS: readonly LeftTab[] = ['pages', 'posts', 'layers', 'insert', 'components', 'assets', 'seo', 'site'];
/** Every view of the right panel, in the order the dock shows them: the Inspector first, as the view a new window opens on. The AI has a column of its own (#2895). */
export const RIGHT_TABS: readonly RightTab[] = ['inspect', 'styles'];
/** The view remembered from an earlier opening, or the Inspector when there is none or it names a view this version does not have. */
export const restoreRightTab = (saved: unknown): RightTab => RIGHT_TABS.find((t) => t === saved) ?? 'inspect';
/**
 * The sidebar, the panel widths and the page's width and zoom a project opens with, from its saved workspace state (or
 * the defaults). The project's arrival sets them (App openSnapshot), and so does a click on its recent card, from the
 * same saved state, so the outline shown between is drawn where the editor will draw (#1758).
 */
export const restoreLayout = (
  saved: SavedLayout
): { leftTab: LeftTab; leftWidth: number; rightWidth: number; aiOpen: boolean; viewport: number; zoom: Zoom } => ({
  // A sidebar that was closed, or a view this version does not have (a hand-edited file), opens on Pages.
  leftTab: LEFT_TABS.find((t) => t === saved.leftTab) ?? 'pages',
  // Every project opens with its own panel widths (or the defaults), never the last project's: the right side's one
  // width, whichever of its sections shows (#3021).
  leftWidth: restorePanelWidth('left', saved.leftWidth),
  rightWidth: restorePanelWidth('right', saved.rightWidth),
  // The AI column as it was left (#2895). A project opened for the first time shows the Inspector alone (#2964), whatever
  // the window: the AI is a click or Cmd/Ctrl+J away.
  aiOpen: typeof saved.aiOpen === 'boolean' ? saved.aiOpen : false,
  viewport: restoreViewport(saved.viewport),
  zoom: restoreZoom(saved.zoom)
});

/** Settings → General, on the keyboard shortcuts reference (#2267): Cmd/Ctrl+/ and the command menu's Keyboard shortcuts. */
export const KEYBOARD_SHORTCUTS: Modal = { kind: 'settings', tab: 'shortcuts', focus: 'keyboard-shortcuts' };

/**
 * Where a rename's offer is shown and answered: the page editor, with nothing over its canvas (#3107). A post's
 * preview is on the canvas, with the Pages list beside it, so it counts.
 */
export const inPageEditor = (s: State) => !canvasCovered(activeWorkspace(s));

let focusSeq = 0;
/** A new request to focus a content field (see InspectorFocus), numbered apart from every earlier one. */
export const inspectorFocusRequest = (f: Omit<InspectorFocus, 'seq' | 'at'>): InspectorFocus => ({ ...f, seq: ++focusSeq, at: Date.now() });

/**
 * Once the theme catalogue has arrived and is registered, an empty one too (#5060): what opening a project, or showing
 * one, needs. Never, when it failed: the page shows why instead (main.tsx), and nothing is opened.
 */
export function whenThemesReady(): Promise<void> {
  if (getState().packs.ready) return Promise.resolve();
  return new Promise((resolve) => {
    const off = useStore.subscribe((s) => {
      if (!s.packs.ready) return;
      off();
      resolve();
    });
  });
}

/** The list showing the held workspace's own, else Pages: what showing the sidebar again opens on. */
export const sidebarList = (s: Pick<State, 'workspace'>): LeftTab => s.workspace ?? 'pages';

/**
 * Shows or hides the sidebar. Inside a workspace, it shows that workspace's own list, and the workspace stays. In focus
 * writing mode the sidebar is out of sight, so it shows (and the mode ends).
 */
export function toggleSidebar() {
  const s = getState();
  // Hide sidebar and fit page has the list put away (#6781): showing the sidebar gives back that list, not another.
  if (pageRoomShown(s)) return void togglePageRoom();
  // Put away for a collection's Table view (#5308): asked for, it shows beside the table.
  if (entryTableTakesSidebar(s) && !focusWritingShown(s)) return setState(sidebarBesideTable);
  setState({ leftTab: s.leftTab && !focusWritingShown(s) ? null : (s.leftTab ?? sidebarList(s)) });
}

/**
 * Enters Hide sidebar and fit page, or leaves it (#6781, lib/page-room): the sidebar's list put away and the page fitted
 * beside the Inspector, the selection shown at the new scale; leaving gives back the list, and the zoom it replaced
 * unless the author chose another meanwhile. Returns false when there is nothing to put away (no list shows, or the
 * canvas is not the page in Edit).
 */
export function togglePageRoom(): boolean {
  const s = getState();
  const show = s.selection ? { showSelection: s.showSelection + 1 } : {};
  if (pageRoomShown(s)) {
    const room = s.pageRoom!;
    setState({ pageRoom: null, leftTab: room.leftTab as LeftTab, ...(room.zoom !== null ? { zoom: room.zoom } : {}), ...show });
    return true;
  }
  if (!pageRoomOffered(s) || !s.snapshot || !s.leftTab) return false;
  setState({
    pageRoom: { opening: s.snapshot.workspaceKey, leftTab: s.leftTab, zoom: s.zoom === 'fit' ? null : s.zoom },
    leftTab: null,
    // Fit for as long as the view lasts, never saved as the project's zoom (setZoom saves the author's own).
    zoom: 'fit',
    ...show
  });
  return true;
}

/** Shows or hides the right panel; in focus writing mode it is out of sight, so it shows (and the mode ends). */
export function toggleRightPanel() {
  const s = getState();
  setState({ dockOpen: focusWritingShown(s) || !s.dockOpen });
}

/** Enters focus writing mode for the article the writer shows, or leaves it (#3028). Returns whether it is on now. */
export function toggleFocusWriting(): boolean {
  const s = getState();
  if (focusWritingShown(s)) {
    setState({ focusWriting: null });
    return false;
  }
  const target = focusWritingTarget(s);
  setState({ focusWriting: target });
  return !!target;
}

/** Leave the SEO view for the canvas as it was, with the sidebar back on the panel it replaced. */
export function leaveSeoView() {
  if (getState().workspace !== 'seo') return;
  setState({ leftTab: panelAfterSeo() as State['leftTab'] });
}

/** Leave Site settings (#2894) for where it was opened from, as the SEO view is left: the canvas as it was, or the SEO view. */
export function leaveSiteSettings() {
  if (getState().workspace !== 'site') return;
  setState({ leftTab: panelAfter('site') as State['leftTab'] });
}

/** Leave Content (#4932) for the page, as choosing Pages does: what the writer holds stays in it, and saves. */
export function leaveContent() {
  if (getState().workspace !== 'posts') return;
  setState(viewChoice(getState(), 'pages'));
}

/** Picks a slot of a placed component as where Insert puts things: the selection, and any layers picked with it, go. */
export function selectSlot(target: SlotTarget) {
  setState({ slotTarget: target, selection: null, layerSet: null });
}

/** Selects one layer from Layers and scrolls the page to it, also when it is selected already and has scrolled away. */
export function showLayer(ref: ElementRef) {
  setState({ selection: ref, showSelection: getState().showSelection + 1 });
}

/** Save workspace state (open page, viewport, tabs) to the project that is open now. */
export function saveLocal(state: LocalWorkspaceState) {
  const key = getState().snapshot?.workspaceKey;
  if (key) void api.project.saveLocalState(state, key);
}

/** Show the preview at `width` and remember it for this project, wherever the width was chosen. */
export function setViewport(width: number) {
  setState({ viewport: width });
  saveLocal({ viewport: width });
}

/**
 * What the Style section styles once the canvas is `width` wide, coming from `scope` (#4139): one screen size follows
 * the canvas into the size the width falls in, and back out to All sizes in the desktop range; one it started in stays
 * itself. All sizes and the container widths stay at any width. A drag of the canvas's edge passes the scope it began
 * with, so crossing a size and coming back (or Escape) returns to it.
 */
export function scopeAtWidth(scope: StyleScope, width: number): StyleScope {
  if (scope === 'base' || isContainerScope(scope)) return scope;
  const shown = scopeForWidth(width);
  return shown === scope ? scope : shown === 'desktop' ? 'base' : shown;
}

/**
 * A preview size chosen as a size (the toolbar's presets, the command menu): the canvas shows its preset width, and the
 * Style section styles what is shown, chosen in Preview as in Edit, so looking at a size and styling it is one step
 * (#4139). Phone and Tablet style that size alone, from All sizes too and when the size is already shown. Desktop goes
 * back to All sizes, where a page is designed, unless Desktop alone is being styled: coming back to the desktop never
 * leaves later changes on desktops alone. Wide desktop's width is in Wide (1440px and over,
 * #5384), which it styles alone as Phone and Tablet do theirs. A container width being edited stays: it applies at every
 * screen size.
 */
export function previewSize(size: ViewportPreset, { revealSelection = true } = {}) {
  const was = getState().viewport;
  setViewport(VIEWPORT_PRESETS[size]);
  const s = getState();
  // The page reflows at the new width under the selection, which can leave it out of sight or cut short. In Edit it
  // is shown again as a Show asks (from its top under the site's header when it is too tall to show whole), once the
  // page has settled at the new width; one still comfortably in view stays put, and the author's own scrolling ends
  // it, as it ends any Show. Preview is the visitor's page, scrolled only by the author.
  if (revealSelection && s.mode === 'edit' && s.selection && s.viewport !== was) setState({ showSelection: s.showSelection + 1 });
  // In Preview too: the order of Preview, a size and Edit never decides what is styled.
  if (isContainerScope(s.styleScope)) return;
  const shown = scopeForWidth(VIEWPORT_PRESETS[size]);
  const scope: StyleScope = shown !== 'desktop' ? shown : s.styleScope === 'desktop' ? 'desktop' : 'base';
  if (scope !== s.styleScope) setState({ styleScope: scope });
}

/** Zoom the preview and remember it for this project. */
export function setZoom(zoom: number | 'fit') {
  setState({ zoom });
  saveLocal({ zoom });
}

/**
 * Remember the element selected on each page as the author selects it (lib/page-place), and save the places to the
 * opening they belong to, as they change. A new opening brings its own, which are not saved back.
 */
export function persistPlaces(s: State, prev: State) {
  const places = notePlace(prev, s);
  if (places !== s.pagePlaces) return setState({ pagePlaces: places });
  const key = s.snapshot?.workspaceKey;
  // The page the author is working on is saved with it: a page a visitor's link opened becomes the one to reopen at
  // once the author works there.
  if (key && s.pagePlaces !== prev.pagePlaces && key === prev.snapshot?.workspaceKey)
    void api.project.saveLocalState({ pagePlaces: s.pagePlaces, ...(s.pageId ? { pageId: s.pageId } : {}) }, key);
}
