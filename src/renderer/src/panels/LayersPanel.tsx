import './LayersPanel.css';
import { entryNounLower } from '@shared/content';
import { hiddenBecause, partRules, partShown } from '../lib/layout-parts';
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useDocumentSnapshot } from '../lib/document-snapshot';
import { flushSync } from 'react-dom';
import {
  Lock,
  LockOpen,
  ArrowDown,
  Ban,
  ArrowUp,
  ArrowUpDown,
  BookmarkPlus,
  Box,
  Download,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Component,
  Copy,
  CornerDownRight,
  CornerLeftUp,
  Ellipsis,
  Eye,
  EyeOff,
  FileInput,
  FileText,
  Group as GroupGlyph,
  PanelBottom,
  PanelRight,
  PanelTop,
  Paintbrush,
  Pencil,
  Plus,
  Repeat,
  Search,
  Sparkles,
  Split,
  SquareDashed,
  Trash2,
  Unlink,
  X,
  LayoutTemplate
} from 'lucide-react';
import type { EditOperation } from '@shared/ops';
import type { ElementRef, GraphNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { SCREEN_SIZES, refKey, sameRef, slotChildren, slotFallback } from '@shared/types';
import { scopeForWidth } from '@shared/styles';
import { canvasCommandKey } from '@shared/shortcuts';
import { resolveEntrance } from '@engine/entrance';
import { nodeOwnStyles, ownStylesWords } from '@engine/own-styles';
import { childLists, displayName, findParent, subtreeIds } from '@engine/tree';
import {
  aiActivity,
  api,
  applyOps,
  commitDraft,
  getOverlay,
  getState,
  markDraft,
  sameTreeDrop,
  selectSlot,
  setOverlay,
  setState,
  showLayer,
  toast,
  useStore,
  type TreeDrop
} from '../store';
import { besideSidebar, MenuTriggers, Segmented, useMenu, useRovingTabStop, type MenuItem } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { WindowedRows, type RowBlock, type WindowedRowsApi } from '../components/WindowedRows';
import { followDragScroll } from '../lib/drag-follow-scroll';
import { editWithAiOffered, structureOffered } from '../lib/remote-session';
import { isImeComposing } from '../lib/ime';
import { openInsertSearch } from '../lib/insert-focus';
import { partOffer } from '../lib/part-delete';
import {
  askAiAbout,
  asPlanned,
  deleteLayers,
  deletePart,
  deleteSelection,
  detachable,
  detachPlacement,
  duplicateLayers,
  duplicateSelection,
  focusSelectedRow,
  groupCount,
  heldByLock,
  inspectElement,
  liveGroup,
  moveLayers,
  moveLayersInto,
  moveSelection,
  moveToPage,
  otherPages,
  planLayers,
  selectPage,
  collectionDesignOffered,
  showArchiveLayout,
  structuralTarget,
  ungroupLayers,
  wrapLayers,
  WRAP_NAMES,
  type LayersPlan
} from '../lib/actions';
import { lockCommand, selectionLock, structuralLockWhy, treeLocks } from '../lib/locks';
import { exportComponentFile, placedDefinition, saveToLibrary } from '../lib/saved-components';
import { APPEAR_LABELS, ENTRANCE_SOURCE_WORDS, entranceWords } from './EntranceControls';
import { wrapItems } from './WrapItems';
import { copySelection, cutOffered, cutRefusal, cutSelection, pasteFromMenu } from '../lib/clipboard';
import { copyPasteItems, PasteHere } from './CopyPaste';
import { groupStyleItems, styleCopyItems } from './StylePaste';
import {
  clip,
  contentText,
  slotHiddenBy,
  eyeAction,
  eyeFace,
  hiddenAncestor,
  holdsSelection,
  isSelectedRow,
  layerLabel,
  partWords,
  rowVisibility,
  selectionKeysOf,
  sizesText,
  type HiddenBy,
  type RowVisibility
} from '@shared/layers';
import { besideOf, cannotGroup, extendTo, inGroup, layerRef, NOT_SIBLINGS, toggle, type Group } from '../lib/layer-set';
import { createComponentTarget, refExists, resolveRef, treeFor } from '@shared/model';
import { repeatAsListTarget } from '../lib/repeat-as-list';
import { turnIntoSlotItem, turnIntoSlotTarget } from '../lib/turn-into-slot';
import { placeWords } from '../lib/edit-label';
import { applyVisibility, hideable, visibilityCommands } from '../lib/visibility-menu';
import { describeConditions } from '../lib/conditions';
import { OutlinePanel } from './OutlinePanel';
import { templateOwner } from '@shared/template-view';
import { layerSlots, placeIndex, placeOps, type Place } from '../lib/layer-drop';
import { insertDragging, setInsertTreeTarget, type InsertTreeTarget, type TreeInsertAim, type TreeInsertDrag } from '../lib/insert-drag';
import { dropRefusal, savingProblems, SECTION_TOP, type PlaceCheck } from '../lib/insert-drop';
import { whereText, type InsertAt } from '@shared/insert-at';
import { KIND_GLYPH, kindIcon } from './layer-glyphs';
import { designOf, listName, MENU_FITS, withinPlaces } from './move-within';
import { sameSlotTarget, shownSlots, type SlotTarget } from '@shared/slot-target';
import { askAiHint } from '../lib/ask-ai-key';
import { perfCount } from '../lib/perf';
import { pageMenuItems } from '../lib/page-switch';
import { collectionPageMenuItems, collectionPages, indexRowId } from '../lib/collection-pages';
import { contentLanguage, pageContentLanguage, type ContentLanguage } from '../lib/content-language';
import { directedText } from '../lib/i18n';
import { ltrPath } from '../lib/ltr-path';
import { previewAddress, pageAddress, previewPlace } from '../lib/preview-place';
import { selectCollectionPage, showIndexSettings } from './collection-preview';
import {
  countLayers,
  expandableKeys,
  findLayers,
  flattenLayers,
  holdingKeys,
  insideKeys,
  isSlotKey,
  slotHolds,
  isItem,
  layerKey,
  layerLists,
  ownedRows,
  parentKeyOf,
  rowDomId,
  sizesTagText,
  type ItemRow,
  type LayerListKey,
  type LayerRowItem,
  type PathCache
} from '../lib/layer-rows';

/*
 * The Layers panel: the current page's outline (shared header, page content, shared footer), or a
 * component's own tree while it is being edited everywhere. It follows the WAI-ARIA tree pattern: one tab
 * stop, arrows move (selection follows focus), Right/Left open and close, type-ahead jumps by name.
 *
 * Several layers side by side (one list of one parent) can be selected together, to move, copy, duplicate or delete
 * them as one change (lib/layer-set): Shift-click or Shift+↑/↓ selects a range, Cmd/Ctrl-click adds or removes one,
 * and Cmd/Ctrl+↑/↓ moves focus without selecting so Space can add or remove the focused layer. Escape keeps one.
 *
 * Rows line up on one indent step (12px, 9px in a narrow sidebar; styles.css owns --layers-pad and
 * --layers-indent, so a row only carries its --depth). Each open branch draws a straight guide down its
 * children, darker on the path to the selection. A component's parts sit under a small "Parts" label, in
 * the same column as the content placed in its slot, which gets its slot's name when both are shown.
 */

/** A row's depth, for the CSS that turns it into its indent (and its guide and drop-line positions). */
const depthVar = (depth: number) => ({ '--depth': depth }) as React.CSSProperties;

/**
 * The glyphs every row draws, made once: a row drawn again (every row is, when the project changes) gives React the
 * same element, which it leaves as it is rather than drawing the icon again.
 */
const GLYPH = {
  ...KIND_GLYPH,
  open: <ChevronRight />,
  hider: <CornerLeftUp />,
  eye: <Eye />,
  eyeOff: <EyeOff />,
  more: <Ellipsis />
};

/** The layer being dragged (only nodes owned directly by a page or definition tree), with the layers selected
 *  together with it when it is one of them: they move as one, in their order. */
let dragging: {
  owner: OwnerRef;
  nodeId: string;
  ids: string[];
  /** The engine's answers for the places passed over (see moveRefusal), and the project they were asked of. */
  refusals?: Map<string, string | null>;
  checked?: ProjectState;
} | null = null;

/**
 * Why the engine would refuse a move of the dragged layers (a slot already full, say), as it would on the drop: the
 * place is shown refused before it (#4655). Checked once per place a drag passes over.
 */
function moveRefusal(state: ProjectState, ops: EditOperation[]): string | null {
  if (!dragging) return null;
  // A live edit meanwhile (a slot's contract changed, say) asks again.
  if (dragging.checked !== state) {
    dragging.refusals = new Map();
    dragging.checked = state;
  }
  const refusals = dragging.refusals!;
  const key = JSON.stringify(ops);
  if (!refusals.has(key)) {
    let refused: string | null = null;
    try {
      refused = dropRefusal(state, ops, () => savingProblems(state));
    } catch {
      // Not checked now (the themes not loaded yet): the drop is, as before.
    }
    refusals.set(key, refused);
  }
  return refusals.get(key) ?? null;
}

/** A small badge under the pointer while several layers are dragged: "3 sections". */
function dragBadge(e: React.DragEvent, text: string) {
  const el = document.createElement('div');
  // Editing a component everywhere, the badge takes that mode's plum like the rest of the selection.
  el.className = `layers-drag-badge${document.querySelector('.editor.defining') ? ' definition' : ''}`;
  el.textContent = text;
  document.body.appendChild(el);
  e.dataTransfer.setDragImage(el, 14, 14);
  setTimeout(() => el.remove(), 0);
}

/**
 * The sizes a layer hides itself at, as a tag: "Phone" after a closed eye, at every width (the phone and tablet icons
 * are too alike to stand for the words in a row). A tag of its own while another size is previewed; the face of the
 * layer's pressed eye while one of its sizes is.
 */
function SizesTag({ text }: { text: string }) {
  return (
    <>
      <EyeOff className="layer-sizes-eye" />
      {text && <span className="layer-sizes-text">{text}</span>}
    </>
  );
}

/** The panel's status voice, for what rows and picks do; set while Layers is mounted. */
// Keep the idle callback outside the panel so it cannot capture the last project's layers.
const silent = () => {};
let say: (text: string) => void = silent;

function useLayerAnnouncements() {
  // What the panel's own commands did, for the status region (a toast is seen, not heard).
  const [note, setNote] = useState('');
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Results have their own region, apart from the selection count, so neither talks over the other; it empties first
  // so the same result twice (two Move ups) is heard twice.
  const announce = useCallback((text: string) => {
    setNote('');
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => {
      setNote(text);
      noteTimer.current = setTimeout(() => setNote(''), 4000);
    }, 50);
  }, []);
  useEffect(() => {
    say = announce;
    return () => {
      clearTimeout(noteTimer.current);
      if (say === announce) say = silent;
    };
  }, [announce]);
  return { note, announce };
}

/** Why a pick or a key did nothing: seen in a notice, and heard. */
const refuse = (why: string) => {
  toast(why, 'info');
  say(why);
};

/** What the dot on a component's glyph means. */
const MADE_HERE = 'Made in this project';

/** A sentence for the tooltip: "Hidden on phone because Grid is hidden on phone." */
const sentence = (text: string) => (text ? `${text[0].toUpperCase()}${text.slice(1)}.` : '');

/** Select the layer that hides another one in this preview, and move keyboard focus to its row once shown. */
function selectHider(owner: OwnerRef, by: HiddenBy) {
  setState({
    selection: by.part
      ? { owner, instancePath: [by.id], nodeId: by.part.nodeId, partId: by.part.id }
      : { owner, instancePath: [], nodeId: by.id }
  });
  // Only while focus is still in Layers (or nowhere): a Tab away meanwhile keeps its place.
  setTimeout(() => {
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest('.layers-tree')) return;
    document.querySelector<HTMLElement>('.layers-tree [role="treeitem"][aria-selected="true"]')?.focus();
  }, 80);
}

/** The visibility a row describes in the preview being shown (a part of the placement with `partId`). */
function visibilityOf(state: ProjectState, tree: NodeTree, n: GraphNode, partId?: string): RowVisibility {
  return rowVisibility(state, tree, n, scopeForWidth(getState().viewport), partId);
}

/** The longest a rule runs in the conditions flag's tooltip: past it, the tooltip quotes the start and the Inspector has it whole. */
const RULE_TIP_CHARS = 120;

/** A layer's conditions for its flag's tooltip: a rule a line, each kept to one line and a bounded length, so a long
 *  value compared against (a paragraph of text) never runs the bubble off the window. */
function conditionsTip(conditions: string[]): string {
  let cut = false;
  const lines = conditions.map((rule) => {
    const flat = rule.replace(/\s*\n\s*/g, ' ');
    if (flat.length <= RULE_TIP_CHARS) return `${flat}.`;
    cut = true;
    return `${flat.slice(0, RULE_TIP_CHARS - 1).trimEnd()}…`;
  });
  return cut ? `${lines.join('\n')}\nThe Inspector shows them in full.` : lines.join('\n');
}

/**
 * The tree's rows in order, every open branch's included, and a way to put one in the page: only the rows in and near
 * the view are drawn (#3889), so a key, a type-ahead or a focus that goes to a row goes through these. Set while Layers
 * is mounted.
 */
const noNavigation: { items: () => readonly ItemRow[]; reveal: (key: string) => HTMLElement | null } = {
  items: () => [],
  reveal: () => null
};
let nav = noNavigation;
/** A row's place among the tree's rows, by its key; -1 when it has none. */
/** Scroll `tree` the least that shows the row with the first of `keys` wholly, and the row with the second too when the
 *  two fit in the view (a row not drawn is not shown). */
function showRows(tree: HTMLElement, keys: readonly string[]) {
  const drawn = (key: string | undefined) => (key ? tree.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`) : null);
  const row = drawn(keys[0]);
  if (!row || !tree.clientHeight) return;
  const top = tree.getBoundingClientRect().top + tree.clientTop;
  const bottom = top + tree.clientHeight;
  const r = row.getBoundingClientRect();
  const b = drawn(keys[1])?.getBoundingClientRect();
  const want =
    b && Math.max(r.bottom, b.bottom) - Math.min(r.top, b.top) <= tree.clientHeight
      ? { top: Math.min(r.top, b.top), bottom: Math.max(r.bottom, b.bottom) }
      : r;
  const by = want.top < top - 0.5 ? want.top - top : want.bottom > bottom + 0.5 ? want.bottom - bottom : 0;
  if (by) tree.scrollTop += Math.round(by);
}

const itemIndex = (key: string | null | undefined) => (key ? nav.items().findIndex((r) => r.key === key) : -1);
/** The row at a place in the tree, put in the page. */
const rowAt = (index: number) => {
  const items = nav.items();
  const it = items[Math.max(0, Math.min(index, items.length - 1))];
  return it ? nav.reveal(it.key) : null;
};
/** A layer's row, by its node (the first one, as the tree lists them), put in the page. */
const rowFor = (id: string) => {
  const it = nav.items().find((r) => r.kind === 'layer' && r.id === id);
  return it ? nav.reveal(it.key) : null;
};
/** A layer's row only if it is drawn now. */
const drawnRow = (id: string) => document.querySelector<HTMLElement>(`.layers-tree [data-node="${id}"]`);
/** The key of the row an element is in. */
/** How long focus is away from the tree (not in a menu or dialog) before the row it left is let go. */
const RELEASE_MS = 150;
const keyOfRow = (el: Element | null) => el?.closest<HTMLElement>('[role="treeitem"]')?.dataset.row ?? null;

/** The key an empty page's body is aimed at by, among the rows' keys (which name an owner and a node). */
const EMPTY_AIM = 'empty-body';

/** How long a drag is held over a closed branch before it opens, to drop inside it (#4655). */
export const BRANCH_DWELL_MS = 600;

/** What a row does for a tile dragged from Insert over it (#4655): where a release at `y` (in the window, on the row's
 *  box `r`) puts it, shown on the row and the page; and letting go of that once the pointer moves on. */
/** A row's aim for a tile from Insert. `end`: the row is the last its tree draws, with nothing of that tree under it. */
type RowInsertAim = {
  aim: (y: number, r: DOMRect, drag: TreeInsertDrag, end: boolean) => TreeInsertAim | null;
  clear: () => void;
};

const sameOwner = (a: OwnerRef, b: OwnerRef) => a.kind === b.kind && a.id === b.id;

/** What a place in the tree means for a tile dragged from Insert, as the drag says it: the place, or why not. */
const aimOf = (drag: TreeInsertDrag, at: InsertAt, check: PlaceCheck): TreeInsertAim =>
  check.refused
    ? { at: null, refused: check.refused, label: `Can’t place ${drag.name} here` }
    : { at, refused: null, label: check.where ? `${drag.name} ${whereText(check.where)}` : `Placing ${drag.name}` };

/** What a row can ask of the panel: open or close its branch, and stay drawn while it is dragged; and for a drag over
 *  it (#4655), open its closed branch once held there (`dwell`, null: over none), and show on the page the place it
 *  points at (`mark`, as that row's: a row lets go of only its own). `aims`: each drawn row's aim for a drag from
 *  Insert, by its key. `ended`: a drag ended, and nothing it showed stays. */
const RowActions = createContext<{
  setOpen: (key: string, open: boolean) => void;
  pinDrag: (key: string | null) => void;
  dwell: (key: string | null) => void;
  mark: (by: string, drop: TreeDrop | null) => void;
  ended: () => void;
  /** Whether keyboard focus is on a row inside this one (#6066): closing it then brings focus to it. */
  holdsFocus: (key: string) => boolean;
  /** A row's aim went with its row: what it showed goes too. */
  forget: (key: string) => void;
  /** A row was drawn: a drag from Insert held still is aimed again. */
  drawn: () => void;
  aims: Map<string, RowInsertAim>;
}>({
  setOpen: () => {},
  pinDrag: () => {},
  dwell: () => {},
  mark: () => {},
  ended: () => {},
  forget: () => {},
  holdsFocus: () => false,
  drawn: () => {},
  aims: new Map()
});

/** A row's branch guides: one for each branch it is in, each ending at the branch's last row, the selection's darker. */
function Guides({ depth, ends, dark }: { depth: number; ends: number; dark: number }) {
  if (!depth) return null;
  return (
    <>
      {Array.from({ length: depth }, (_, g) => (
        <span
          key={g}
          className={`layer-guide${g >= ends ? ' end' : ''}${g === dark ? ' on-path' : ''}`}
          style={{ '--g': g } as React.CSSProperties}
          aria-hidden="true"
        />
      ))}
    </>
  );
}

/** The layers selected together, while they are: every row in it shows as selected. */
const Picked = createContext<Group | null>(null);
/** Whether Layers is finding (#4168): its rows are then not dragged, since a drop could land beside layers not shown. */
const Finding = createContext(false);
/** While finding, the rows that match, by key (#6066): a part found by its placement's words shows them, so a match says
 *  why it is one. */
const FindMatches = createContext<ReadonlySet<string> | null>(null);

/** The additive pick: Cmd-click on macOS (Ctrl-click there opens the context menu), Ctrl-click elsewhere. */
const additive = (e: { metaKey: boolean; ctrlKey: boolean }) => (api.platform === 'darwin' ? e.metaKey : e.ctrlKey);

/** A row's owner, from its data-owner ("page:pg_1"). */
function ownerOfRow(row: HTMLElement): OwnerRef | null {
  const v = row.dataset.owner ?? '';
  const at = v.indexOf(':');
  const kind = v.slice(0, at);
  return kind === 'page' || kind === 'shell' || kind === 'component' || kind === 'template' ? { kind, id: v.slice(at + 1) } : null;
}

/** Whether Layers is finding (#4168), as the panel last drew. */
let findOn = false;
const HIDDEN_BY_FIND = 'Clear the find to select these together: some of the layers between them are not shown.';
/** While finding, whether every one of these layers has a row in the tree: a pick is never wider than what is shown. */
const allShown = (owner: OwnerRef, ids: readonly string[]) => {
  if (!findOn) return true;
  const shown = new Set(nav.items().map((r) => r.key));
  return ids.every((id) => shown.has(layerKey(owner, id)));
};

/** Shift (a range) or Cmd/Ctrl (one more, or one less) pick of a layer; a pick that can't join says why. */
function pickRow(how: 'range' | 'toggle', ref: ElementRef) {
  const s = getState();
  const tree = s.snapshot ? treeFor(s.snapshot.state, ref.owner) : undefined;
  if (!tree) return false;
  const r = (how === 'range' ? extendTo : toggle)(tree, s.selection, s.layerSet, ref);
  if ('refused' in r) {
    // "Not side by side" names the list the selection is in, so the next pick can land in it.
    // What is selected now may itself be one that is picked alone (a shared layer, a part): that is the reason.
    const selTree = s.snapshot && s.selection ? treeFor(s.snapshot.state, s.selection.owner) : undefined;
    const own = r.refused === NOT_SIBLINGS && selTree && s.selection ? cannotGroup(selTree, s.selection) : null;
    const where = !own && r.refused === NOT_SIBLINGS && s.snapshot && s.selection ? listName(s.snapshot.state, s.selection) : null;
    const why =
      own ??
      (where
        ? `Only layers side by side can be selected together. Pick another layer ${where.startsWith('the top level') ? 'at' : 'in'} ${clip(where, 40)}.`
        : r.refused);
    refuse(why);
    return false;
  }
  // A layer left out by a find is never picked, alone or with the ones shown: a Delete would take it too.
  if (
    r.layerSet
      ? !allShown(r.layerSet.owner, r.layerSet.ids)
      : !!r.selection && !r.selection.instancePath.length && !allShown(r.selection.owner, [r.selection.nodeId])
  ) {
    refuse(HIDDEN_BY_FIND);
    return false;
  }
  setState({ selection: r.selection, layerSet: r.layerSet });
  return true;
}

/** "H2" for a heading's level, shown before its words; null for anything else. */
const headingTag = (kind: string) => /^Heading (\d)$/.exec(kind)?.[1] ?? null;

/** The owners and paths the panel's lists are shown with: the same objects every render, so rows left alone stay so. */

/** The row to keep as the tree's one tab stop: the focused one while focus is in the tree (moved alone with
 *  Cmd/Ctrl+arrows, Tab leaves from there), else the selection's (of several selected together), any selected, the first. */
const tabStop = (rows: HTMLElement[]) =>
  rows.find((r) => r.contains(document.activeElement)) ??
  rows.find((r) => r.dataset.primary === 'true') ??
  rows.find((r) => r.getAttribute('aria-selected') === 'true') ??
  rows[0];

/**
 * ↑/↓ to the row before or after, Home/End to the tree's first or last (WAI-ARIA tree; selection follows focus), over
 * every row of the tree, drawn or not. Modified arrows belong to commands and to the panel's own keys.
 */
function stepKeys(e: React.KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const t = e.target as HTMLElement;
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
  const rows = nav.items();
  const i = itemIndex(keyOfRow(document.activeElement));
  const n =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? rows.length - 1
        : e.key === 'ArrowDown'
          ? Math.min(rows.length - 1, i + 1)
          : Math.max(0, i - 1);
  if (!rows[n] || n === i) return;
  e.preventDefault();
  const next = nav.reveal(rows[n].key);
  if (!next) return;
  next.focus();
  next.click();
}

/** What a row answers to when its name is typed: its name, and an unnamed text's words. */
function rowNames(st: ProjectState, r: ItemRow): Array<string | undefined> {
  if (r.kind === 'slot') return [r.label];
  const n = r.tree.nodes[r.id];
  if (!n) return [];
  if (r.kind === 'part') return [n.kind === 'instance' ? st.components[n.definitionId]?.parts[r.pid]?.label : undefined];
  const ownerDef = r.owner.kind === 'component' ? st.components[r.owner.id] : undefined;
  if (ownerDef?.tree?.rootIds[0] === r.id) return [ownerDef.name ?? displayName(st, n)];
  const label = layerLabel(st, r.tree, n, ownerDef);
  return [label.kind, label.empty ? undefined : label.excerpt];
}

/** One part of what Layers lists: a section's heading, its layers, or what stands in for layers it has none of. */
interface Section {
  key: string;
  labelId: string;
  icon: React.ReactNode;
  label: string;
  list?: { owner: OwnerRef; tree: NodeTree; ids: string[]; path: string[] };
  empty?: 'page' | 'layout' | 'code';
}

/** The sections Layers shows: a component's own tree, a layout between the shared header and footer, or a page's. */
function layerSections(
  st: ProjectState,
  pageId: string,
  pageOwner: OwnerRef,
  defOwner: OwnerRef | null,
  templateMode: ReturnType<typeof getState>['templateMode'],
  layoutOwner: OwnerRef | null
): Section[] {
  return layerLists(st, pageId, pageOwner, defOwner, templateMode, layoutOwner).map(({ key, owner, tree, ids, path }) => {
    const head = SECTION_HEADS[key];
    const section = { key, labelId: `layers-sec-${key}`, icon: head.icon, label: head.label(templateMode, st) };
    // A code component (in Component Studio) has no layers of its own: its markup is its code. A page or a layout
    // with nothing on it says so; the shared header and footer are listed empty.
    if (!tree) return { ...section, empty: 'code' as const };
    if (!ids.length && (key === 'page' || key === 'layout')) return { ...section, empty: key };
    return { ...section, list: { owner, tree, ids, path } };
  });
}

/** Each section's heading. */
const SECTION_HEADS: Record<
  LayerListKey,
  { icon: React.ReactNode; label: (templateMode: ReturnType<typeof getState>['templateMode'], st: ProjectState) => string }
> = {
  component: { icon: <Component />, label: () => 'Component layers' },
  header: { icon: <PanelTop />, label: () => 'Shared header' },
  // The collection's own noun ("Layout of every post"), as the band and the Inspector say it (#5922).
  layout: {
    icon: <LayoutTemplate />,
    label: (t, st) =>
      t?.archive
        ? 'Layout of the index'
        : `Layout of every ${entryNounLower(t && Object.hasOwn(st.collections, t.collectionId) ? st.collections[t.collectionId] : undefined)}`
  },
  page: { icon: <FileText />, label: () => 'Page content' },
  footer: { icon: <PanelBottom />, label: () => 'Shared footer' }
};

function LayersSubject({
  subject,
  language,
  shown = subject,
  tip = directedText(subject, language?.dir),
  menu
}: {
  subject: string;
  /** The subject as it is drawn and as its tooltip says it, when part of it is in a language of its own. */
  shown?: ReactNode;
  tip?: string;
  /** How the subject reads: a page's title in its own language, an address left to right; else as the editor does. */
  language?: Partial<ContentLanguage>;
  menu: ReturnType<typeof useMenu>;
}) {
  /** The switcher's pages, read again while it is open so a page added, renamed or removed meanwhile shows as it is. */
  const subjectRows = (): MenuItem[] => {
    const s = getState();
    const now = s.snapshot?.state;
    if (!now) return [];
    const at = pageAddress(s);
    const place = at !== null && previewPlace(now, at);
    return [
      { heading: 'Pages' },
      ...pageMenuItems(now, place || s.definitionMode || s.templateMode ? null : s.pageId, (id) => selectPage(id)),
      ...collectionPageMenuItems(now, place && place.kind === 'index' ? place.collectionId : null, selectCollectionPage)
    ];
  };
  return (
    <h3 className="layers-subject-head">
      <Tooltip side="right" label={tip} clipped>
        <button
          className="layers-subject"
          {...menu.triggerProps('subject')}
          aria-label={`${subject}, switch page`}
          onClick={(e) => menu.openAt(e.currentTarget, subjectRows, 'Pages')}
        >
          <span className="ellipsis" lang={language?.lang} dir={language?.dir}>
            {shown}
          </span>
          <ChevronDown aria-hidden="true" />
        </button>
      </Tooltip>
    </h3>
  );
}

export const LayersPanel = memo(function LayersPanel() {
  const at = useStore(previewAddress);
  // Unmount the tree and its keyboard handlers while the page they act on is out of sight.
  return at === null ? <LayersTree /> : <PreviewLayers path={at} />;
});

/** A ready-made listing has settings. Only a custom design has layers to edit. */
function PreviewLayers({ path }: { path: string }) {
  const state = useStore((s) => s.snapshot?.state);
  const design = useStore(collectionDesignOffered);
  const menu = useMenu();
  if (!state) return null;
  const place = previewPlace(state, path);
  const id = place.kind === 'index' ? place.collectionId : null;
  const settings = id ? state.collections[id].settings : null;
  const index = id ? collectionPages(state).get(indexRowId(id)) : undefined;
  return (
    <>
      <div className="panel-head">
        <LayersSubject
          subject={place.kind === 'index' ? place.name : path}
          language={place.kind === 'index' ? undefined : { dir: 'ltr' }}
          shown={
            index ? (
              <>
                <bdi {...contentLanguage(state.site, index.language)}>{index.title}</bdi> index
              </>
            ) : (
              ltrPath(path)
            )
          }
          tip={
            index
              ? `${directedText(index.title, contentLanguage(state.site, index.language).dir)} index`
              : directedText(ltrPath(path), 'ltr')
          }
          menu={menu}
        />
      </div>
      <div className="panel-body">
        <div className="layers-empty layers-preview-note">
          {design && id && settings ? (
            settings.archiveTemplate ? (
              <>
                <p>Open the {settings.name} index design to work with its layers.</p>
                <button className="btn btn-sm" onClick={() => showArchiveLayout(id)}>
                  Edit index design
                </button>
              </>
            ) : (
              <>
                <p>This collection page uses a ready-made layout. Change it in Index settings.</p>
                <button className="btn btn-sm" onClick={() => showIndexSettings(id)}>
                  Index settings
                </button>
              </>
            )
          ) : (
            <p>Choose a page to see its layers.</p>
          )}
        </div>
      </div>
      {menu.node}
    </>
  );
}

function LayersTree() {
  const snap = useDocumentSnapshot();
  const pageId = useStore((s) => s.pageId);
  const definitionMode = useStore((s) => s.definitionMode);
  const templateMode = useStore((s) => s.templateMode);
  const visible = useStore((s) => s.leftTab === 'layers');
  const view = useStore((s) => s.layersView);
  // A live session's viewer or copy editor changes no layer's place, look or name (#2778).
  const structure = useStore(structureOffered);
  const menu = useMenu();
  // A menu open while the guest's role or AI access changes offers what it no longer has: it closes (#2778).
  const askOffered = useStore(editWithAiOffered);
  useEffect(() => menu.close(), [structure, askOffered]); // eslint-disable-line react-hooks/exhaustive-deps
  const treeRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  // Where focus goes once a delete from the selection bar lands: the row then in the first removed layer's place.
  const recoverAt = useRef<number | null>(null);
  const { note, announce } = useLayerAnnouncements();
  /** After a change from the selection bar removes what focus was on, put focus back in the tree: on the row now at
   *  `at` (where the first removed layer was), else the tree's tab stop, else Add sections on an empty page. */
  const focusTree = (at = -1) =>
    setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      (
        (at >= 0 ? rowAt(at) : null) ??
        treeRef.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
        treeRef.current?.querySelector<HTMLElement>('.layers-empty button')
      )?.focus();
    }, 120);
  /** Run a command and, once it has changed the project, say what it did. */
  const reported = (run: Promise<unknown> | void, text: string) => {
    const before = getState().snapshot?.revision;
    void Promise.resolve(run).then(() => getState().snapshot?.revision !== before && announce(text));
  };
  // The panel owns the tree's single tab stop; it re-reconciles whenever the selection (or a slot picked for Insert)
  // changes.
  const selection = useStore((s) => s.selection);
  const layerSet = useStore((s) => s.layerSet);
  const slotTarget = useStore((s) => s.slotTarget);
  useRovingTabStop(treeRef, 'treeitem');
  // What every row is given stays the same object while it means the same thing, so a change of the selection renders
  // only the rows it changes (LayerRow is memoized): the owners, and the menu, whose latest version a row's call reaches.
  const pageOwner = useMemo<OwnerRef | null>(() => (pageId ? { kind: 'page', id: pageId } : null), [pageId]);
  const definitionId = definitionMode?.definitionId;
  const componentOwner = useMemo<OwnerRef | null>(() => (definitionId ? { kind: 'component', id: definitionId } : null), [definitionId]);
  // A layout's owner is its collection's, and whether it is the archive's (templateOwner reads nothing else).
  const layoutKey = templateMode ? `${templateMode.archive ? 'archive' : 'template'}:${templateMode.collectionId}` : null;
  const layoutOwner = useMemo<OwnerRef | null>(() => (templateMode ? templateOwner(templateMode) : null), [layoutKey]);
  // The menu a row opens is the one the last committed render made (with its project, mode and group).
  const drawnMenu = useRef<MenuFn>(() => {});
  const menuFn = useRef<MenuFn>(() => {});
  useLayoutEffect(() => {
    menuFn.current = drawnMenu.current;
  });
  const onMenu = useCallback<MenuFn>((...args) => menuFn.current(...args), []);

  // The tree as rows (#3889): what each section lists, every open branch flattened into it, and the few rows always
  // drawn (the selection's, the focused one, the one dragged) wherever the view is.
  const sections = useMemo(
    () => (snap && pageId && pageOwner ? layerSections(snap.state, pageId, pageOwner, componentOwner, templateMode, layoutOwner) : []),
    [snap, pageId, pageOwner, componentOwner, templateMode, layoutOwner]
  );
  const lists = useMemo(() => sections.flatMap((s) => (s.list ? [s.list] : [])), [sections]);
  // Branches opened by hand, by their rows' keys; and the ones holding the selection, open whatever was opened.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  // Slots closed by hand (#6066): a slot's branch is open unless closed, a layer's closed unless opened.
  const [shutSlots, setShutSlots] = useState<ReadonlySet<string>>(() => new Set());
  const holdKey = useMemo(
    () => (snap ? holdingKeys(snap.state, lists, selection, slotTarget).join('\n') : ''),
    [snap, lists, selection, slotTarget]
  );
  // Collapse all closes the branches holding the selection too: they stay closed until the next pick (#4168).
  const [holdOff, setHoldOff] = useState<{ selection: typeof selection; slotTarget: typeof slotTarget } | null>(null);
  const holdingNow = !holdOff || holdOff.selection !== selection || holdOff.slotTarget !== slotTarget ? holdKey : '';
  const size = useStore((s) => scopeForWidth(s.viewport));
  // Find (#4168): every layer whose name, type or words have the query's words, with the layers holding it, opened for
  // it while the branches opened by hand are left as they are for when the find clears. A branch closed while finding
  // is the find's own, forgotten once the words change.
  const [query, setQuery] = useState('');
  const [findShut, setFindShut] = useState<{ query: string; ids: ReadonlySet<string> }>(() => ({ query: '', ids: new Set() }));
  if (findShut.query !== query && findShut.ids.size) setFindShut({ query: '', ids: new Set() });
  const found = useMemo(() => (snap && query.trim() ? findLayers(snap.state, lists, query, size) : null), [snap, lists, query, size]);
  const finding = !!found;
  // The rows a find searches (#5235), parts and slots included, so the field never says fewer than a find lists.
  const layerCount = useMemo(() => (snap ? countLayers(snap.state, lists, size) : 0), [snap, lists, size]);
  const findInput = useRef<HTMLInputElement>(null);
  const shut = findShut.query === query ? findShut.ids : null;
  const paths = useRef<PathCache>(new Map());
  const flat = useMemo(() => {
    const holding = new Set(holdingNow ? holdingNow.split('\n') : []);
    const isOpen = found
      ? (key: string) => found.holders.has(key) && !shut?.has(key)
      : (key: string) => opened.has(key) || holding.has(key);
    const isSlotOpen = found ? isOpen : (key: string) => !shutSlots.has(key) || holding.has(key);
    const next: PathCache = new Map();
    const out = new Map<string, LayerRowItem[]>();
    for (const s of sections)
      if (s.list && snap)
        out.set(
          s.key,
          flattenLayers({
            state: snap.state,
            ...s.list,
            isOpen,
            isSlotOpen,
            size,
            paths: { last: paths.current, next },
            find: found ?? undefined
          })
        );
    paths.current = next;
    return out;
  }, [sections, opened, shutSlots, holdingNow, size, snap, found, shut]);
  const items = useMemo(() => [...flat.values()].flat().filter(isItem), [flat]);
  // Each open layer's rows, for the group it owns in the tree (see the tree below).
  const owned = useMemo(() => ownedRows(flat.values()), [flat]);
  // A find cleared shows the selection's row again, a branch Collapse all closed over it included.
  useEffect(() => {
    if (!finding) setHoldOff(null);
  }, [finding]);
  // A branch opened to show the selection stays open once the selection moves on (back to the layer itself, say).
  // Not while finding: what is picked among the matches leaves the tree as it was, and only the selection that stands when
  // the find clears is opened then (#4168). Nor while Collapse all holds the selection's branches closed.
  useEffect(() => {
    if (finding || !holdingNow) return;
    const all = holdingNow.split('\n');
    const keys = all.filter((k) => !isSlotKey(k));
    const slots = new Set(all.filter(isSlotKey));
    setOpened((prev) => (keys.every((k) => prev.has(k)) ? prev : new Set([...prev, ...keys])));
    // A slot closed by hand that the selection opened stays open, as a layer's branch does.
    if (slots.size) setShutSlots((prev) => ([...prev].some((k) => slots.has(k)) ? new Set([...prev].filter((k) => !slots.has(k))) : prev));
  }, [holdingNow, finding]);
  // Branches are remembered only for what the panel shows: another page's are closed again, as they always were.
  const ownerKeys = lists.map((l) => `${l.owner.kind}:${l.owner.id}:`).join('\n');
  useEffect(() => {
    const shown = ownerKeys.split('\n');
    setOpened((prev) => {
      const kept = [...prev].filter((k) => shown.some((o) => k.startsWith(o)));
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [ownerKeys]);
  // Editing a component's design opens its top layer, so what it holds (the words to change, usually) is in view from
  // the start rather than behind a closed row.
  const designRoot = componentOwner ? snap?.state.components[componentOwner.id]?.tree?.rootIds[0] : undefined;
  useEffect(() => {
    if (!componentOwner || !designRoot) return;
    const key = layerKey(componentOwner, designRoot);
    setOpened((prev) => (prev.has(key) ? prev : new Set([...prev, key])));
  }, [componentOwner, designRoot]);
  // A branch deleted is forgotten, so an undo brings it back closed, as it always has.
  useEffect(() => {
    setOpened((prev) => {
      const kept = [...prev].filter((k) => {
        const l = lists.find((x) => k.startsWith(`${x.owner.kind}:${x.owner.id}:`));
        return !l || !!l.tree.nodes[k.slice(`${l.owner.kind}:${l.owner.id}:`.length)];
      });
      return kept.length === prev.size ? prev : new Set(kept);
    });
  }, [lists]);
  const flatRef = useRef(flat);
  // The find a row's chevron opens or closes in, read when it is pressed.
  const findNow = useRef<{ query: string; finding: boolean }>({ query: '', finding: false });
  useLayoutEffect(() => {
    findNow.current = { query, finding };
    findOn = finding;
  });
  useEffect(
    () => () => {
      findOn = false;
    },
    []
  );
  const [dragKey, setDragKey] = useState<string | null>(null);
  // A drag held over a closed branch opens it (#4655), one wait at a time, for the row it is over; and the drag from
  // Insert now over the tree, aimed again once the branch has opened under it.
  const dwelling = useRef<{ key: string; timer: number } | null>(null);
  const insertNow = useRef<TreeInsertDrag | null>(null);
  const afterOpen = useRef<(() => void) | null>(null);
  // Which row's place the page shows (see TreeDrop).
  const markedBy = useRef<string | null>(null);
  const rowActions = useMemo(() => {
    const setOpen = (key: string, open: boolean) =>
      findNow.current.finding
        ? setFindShut((prev) => {
            const q = findNow.current.query;
            const ids = new Set(prev.query === q ? prev.ids : []);
            if (open) ids.delete(key);
            else ids.add(key);
            return { query: q, ids };
          })
        : isSlotKey(key)
          ? setShutSlots((prev) => {
              if (open) return prev.has(key) ? new Set([...prev].filter((k) => k !== key)) : prev;
              // Closing a slot closes the branches inside it too, as closing a layer does.
              const rows = [...flatRef.current.values()].find((rs) => rs.some((r) => r.key === key)) ?? [];
              const gone = new Set(insideKeys(rows, key));
              if (gone.size) setOpened((was) => (was.size ? new Set([...was].filter((k) => !gone.has(k))) : was));
              return prev.has(key) ? prev : new Set([...prev, key]);
            })
          : setOpened((prev) => {
              if (open) return prev.has(key) ? prev : new Set([...prev, key]);
              // Closing a branch closes the ones inside it too, as it always has.
              const rows = [...flatRef.current.values()].find((rs) => rs.some((r) => r.key === key)) ?? [];
              const gone = new Set([key, ...insideKeys(rows, key)]);
              const kept = [...prev].filter((k) => !gone.has(k));
              return kept.length === prev.size ? prev : new Set(kept);
            });
    const dwell = (key: string | null) => {
      const was = dwelling.current;
      if (was?.key === key) return;
      if (was) window.clearTimeout(was.timer);
      dwelling.current = key
        ? {
            key,
            timer: window.setTimeout(() => {
              dwelling.current = null;
              afterOpen.current = insertNow.current?.refresh ?? null;
              setOpen(key, true);
            }, BRANCH_DWELL_MS)
          }
        : null;
    };
    const mark = (by: string, drop: TreeDrop | null) => {
      if (!drop && markedBy.current !== by) return;
      markedBy.current = drop ? by : null;
      if (!sameTreeDrop(getOverlay().treeDrop, drop)) setOverlay({ treeDrop: drop });
    };
    const ended = () => {
      dwell(null);
      markedBy.current = null;
      if (getOverlay().treeDrop) setOverlay({ treeDrop: null });
    };
    const forget = (key: string) => {
      if (dwelling.current?.key === key) dwell(null);
      mark(key, null);
    };
    const holdsFocus = (key: string) => {
      const at = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.layers-tree [role="treeitem"]')?.dataset.row;
      if (!at || at === key) return false;
      const rows = [...flatRef.current.values()].find((rs) => rs.some((r) => r.key === key)) ?? [];
      return insideKeys(rows, key).includes(at);
    };
    // Rows drawn under a drag from Insert: it is aimed again where the pointer is, once, after they are all drawn.
    let again = 0;
    const drawn = () => {
      if (!insertNow.current || again) return;
      again = requestAnimationFrame(() => {
        again = 0;
        insertNow.current?.refresh();
      });
    };
    return { setOpen, pinDrag: setDragKey, dwell, mark, ended, forget, holdsFocus, drawn, aims: new Map<string, RowInsertAim>() };
  }, []);
  // A branch opened under a drag from Insert: the rows under the pointer have moved, so it is aimed again.
  useEffect(() => {
    const again = afterOpen.current;
    afterOpen.current = null;
    again?.();
  }, [flat]);
  // An empty page or layout, pointed at by a tile dragged from Insert (#4655): it goes at the top, refused or not.
  const [emptyDrop, setEmptyDrop] = useState<{ refused: string | null } | null>(null);
  const emptyOwners = useRef<Record<string, OwnerRef | null>>({});
  useLayoutEffect(() => {
    emptyOwners.current = { page: pageOwner, layout: layoutOwner };
  });
  // A tile dragged from Insert over the tree (#4655): the row under the pointer names the place, which the drag checks
  // by the canvas's own rules; so does an empty page's body. Scrolled under a pointer held still, the tree is aimed at
  // again where it is.
  useEffect(() => {
    const { aims, dwell, mark, ended } = rowActions;
    let aimed: string | null = null;
    const letGo = () => {
      if (aimed === EMPTY_AIM) setEmptyDrop(null);
      else if (aimed) aims.get(aimed)?.clear();
      aimed = null;
    };
    const target: InsertTreeTarget = {
      aim: (point, drag) => {
        insertNow.current = drag;
        const el = treeRef.current;
        const hit = el ? document.elementFromPoint(point.x, point.y) : null;
        const inTree = !!hit && !!el?.contains(hit);
        const row = inTree ? hit.closest<HTMLElement>('[data-row]') : null;
        const empty = inTree && !row ? hit.closest<HTMLElement>('[data-empty-drop]') : null;
        const owner = empty ? emptyOwners.current[empty.dataset.emptyDrop ?? ''] : null;
        const key = owner ? EMPTY_AIM : (row?.dataset.row ?? null);
        if (key !== aimed) letGo();
        if (owner) {
          dwell(null);
          aimed = EMPTY_AIM;
          const at: InsertAt = { owner, parentId: null, index: 0 };
          const check = drag.place(at);
          setEmptyDrop((d) => (d?.refused === check.refused ? d : { refused: check.refused }));
          mark(EMPTY_AIM, { owner, parentId: null, before: null, own: drag.own, ...(check.refused ? { refused: true } : {}) });
          return aimOf(drag, at, check);
        }
        const rowAim = key ? aims.get(key) : undefined;
        if (!row || !key || !rowAim) {
          dwell(null);
          return null;
        }
        aimed = key;
        const all = itemsRef.current;
        const i = all.findIndex((it) => it.key === key);
        const end = i >= 0 && (i === all.length - 1 || !sameOwner(all[i + 1].owner, all[i].owner));
        return rowAim.aim(point.y, row.getBoundingClientRect(), drag, end);
      },
      clear: () => {
        letGo();
        // Off the tree the drag still goes on, and rows the tree draws meanwhile aim it again (see `drawn`).
        if (!insertDragging()) insertNow.current = null;
        ended();
      }
    };
    setInsertTreeTarget(target);
    const el = treeRef.current;
    const scrolled = () => insertNow.current?.refresh();
    el?.addEventListener('scroll', scrolled, true);
    return () => {
      el?.removeEventListener('scroll', scrolled, true);
      target.clear();
      setInsertTreeTarget(null, target);
    };
  }, [rowActions]);
  // Layers held still where the tree scrolls them along are still shown where they would land (#4167).
  useEffect(() => {
    const stop = treeRef.current ? followDragScroll(treeRef.current, () => !!dragging) : undefined;
    return () => {
      stop?.();
      // A panel gone mid-drag never hears the drag end: what is dragged next is not these layers.
      dragging = null;
    };
  }, []);
  // The row keyboard focus is on stays drawn wherever the tree scrolls: a rename in it, or the next arrow from it.
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  // Focus can move again before React draws the pinned row. Remember the last request immediately.
  const pinned = useRef<string | null>(null);
  useEffect(() => {
    // Read once focus has settled (a blur to the page itself has no focusin of its own).
    let timer = 0;
    const pin = (key: string | null) => {
      if (pinned.current === key) return;
      pinned.current = key;
      setFocusedKey(key);
    };
    const settle = () => {
      const t = document.activeElement;
      // Focus in a menu or dialog (opened from the row) leaves the row drawn, for focus to come back to; anywhere else
      // lets it go, and the tree's tab stop goes back to the selection's row.
      if (t && treeRef.current?.contains(t)) pin(keyOfRow(t));
      else if (!t?.closest('[role="menu"], [role="dialog"], [role="alertdialog"]')) pin(null);
    };
    const onFocus = (e: FocusEvent) => {
      clearTimeout(timer);
      // Into a row: pinned now, before a scroll can take the row away.
      if (e.type === 'focusin' && e.target instanceof Element && treeRef.current?.contains(e.target)) return settle();
      // Let go a little later: a menu or dialog closing gives focus back to its row a tick or a frame after it leaves.
      if (pinned.current !== null) timer = window.setTimeout(settle, RELEASE_MS);
    };
    document.addEventListener('focusin', onFocus, true);
    document.addEventListener('focusout', onFocus, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('focusin', onFocus, true);
      document.removeEventListener('focusout', onFocus, true);
    };
  }, []);
  // The rows that are the selection (one, or the slot picked for Insert), as their rows mark themselves primary.
  const primary = useMemo(() => {
    const st = snap?.state;
    if (!st) return [];
    const bare = selection ? selectionKeysOf(selection).bare : null;
    return items.flatMap((it) => {
      if (it.kind === 'slot')
        return slotTarget && sameSlotTarget(slotTarget, { owner: it.owner, parentId: it.id, slot: it.slot }) ? [it.key] : [];
      if (!selection) return [];
      if (it.kind === 'part') {
        if (selection.instancePath[0] !== it.id) return [];
        const n = it.tree.nodes[it.id];
        const p = n?.kind === 'instance' ? st.components[n.definitionId]?.parts[it.pid] : undefined;
        return p && bare === refKey({ owner: it.owner, instancePath: [it.id], nodeId: p.nodeId, partId: it.pid }) ? [it.key] : [];
      }
      if (selection.nodeId !== it.id) return [];
      const isDefRoot = it.owner.kind === 'component' && st.components[it.owner.id]?.tree?.rootIds[0] === it.id;
      return isSelectedRow(
        selection,
        definitionMode,
        refKey({ owner: it.owner, instancePath: [], nodeId: it.id }),
        it.owner,
        it.id,
        isDefRoot
      )
        ? [it.key]
        : [];
    });
  }, [items, selection, slotTarget, definitionMode, snap]);
  // A move from the keys or a menu (Move up, Move down) is followed here (#4169): once the tree has the move, its row is
  // scrolled wholly into view with the row beside it on the side it went, when they are not already. The canvas takes
  // each `showMoved` as soon as it is set, so it is caught as it is set. A later move's takes its place; a reply for an
  // earlier move of the same opening, come after it, is let go. Another sidebar list shown lets go of it too: the tree
  // shown again shows the selection as it does any other.
  const [moved, setMoved] = useState<{ ref: ElementRef; revision: number; dir: -1 | 1 } | null>(null);
  const heard = useRef<{ opening: string; revision: number } | null>(null);
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.leftTab !== 'layers' && prev.leftTab === 'layers') setMoved(null);
        const m = s.showMoved;
        if (!m || m === prev.showMoved) return;
        const opening = s.snapshot?.workspaceKey ?? '';
        const last = heard.current;
        if (last && last.opening === opening && m.revision <= last.revision) return;
        heard.current = { opening, revision: m.revision };
        setMoved(m);
      }),
    []
  );
  // The moved layer's row and the one beside it, drawn while the move is followed: null until the tree has the move,
  // and empty when its row is not in the tree.
  const followRows = useMemo(() => {
    if (!moved || !snap || snap.revision < moved.revision || selection !== moved.ref) return null;
    const t = structuralTarget(moved.ref, { state: snap.state });
    const at = t ? items.findIndex((it) => it.key === layerKey(t.owner, t.nodeId)) : -1;
    if (at < 0) return [];
    const beside = items[at + moved.dir];
    return beside ? [items[at].key, beside.key] : [items[at].key];
  }, [moved, snap, selection, items]);
  const keep = useMemo(() => [...primary, focusedKey, dragKey, ...(followRows ?? [])], [primary, focusedKey, dragKey, followRows]);
  const settle = useRef(0);
  useEffect(() => () => cancelAnimationFrame(settle.current), []);
  // After the list's own layout (its rows drawn and placed), before the frame is painted.
  useLayoutEffect(() => {
    if (!moved) return;
    // Something else selected meanwhile, or another sidebar list shown (this one held as it was): not followed.
    if (selection !== moved.ref || getState().leftTab !== 'layers') return void setMoved(null);
    if (!followRows) return;
    setMoved(null);
    // The tree out of sight (the headings outline, another sidebar list) has nothing to scroll: shown again, it shows
    // the selection as it does any other.
    const box = treeRef.current;
    if (!box?.clientHeight) return;
    showRows(box, followRows);
    // Rows drawn for the first time can change the heights of the rows around them in the list's next pass: the moved
    // row is looked at again once that is done, unless the tree has been scrolled or something else selected since.
    const at = box.scrollTop;
    const ref = moved.ref;
    cancelAnimationFrame(settle.current);
    settle.current = requestAnimationFrame(() => {
      if (Math.abs(box.scrollTop - at) < 1 && getState().selection === ref) showRows(box, followRows);
    });
  }, [moved, followRows, selection]);
  // A layer taken out of the tree while it is dragged (a live edit) ends the drag here: its dragend left with its row.
  useEffect(() => {
    if (!dragKey || items.some((it) => it.key === dragKey)) return;
    dragging = null;
    setDragKey(null);
    rowActions.ended();
    for (const r of treeRef.current?.querySelectorAll('[data-dragging]') ?? []) r.removeAttribute('data-dragging');
  }, [items, dragKey, rowActions]);
  // The deepest open branch holding the selection draws its guide darker.
  const holder = useMemo(() => {
    const holding = new Set(holdKey ? holdKey.split('\n') : []);
    let best: ItemRow | null = null;
    // Only an open one draws a guide: a find can list a layer holding the selection closed.
    for (const it of items)
      if (holding.has(it.key) && ((it.kind !== 'layer' && it.kind !== 'slot') || it.open) && (!best || it.depth > best.depth)) best = it;
    return best?.key ?? null;
  }, [items, holdKey]);
  const rowsApi = useRef<WindowedRowsApi | null>(null);
  const itemsRef = useRef(items);
  useLayoutEffect(() => {
    flatRef.current = flat;
    itemsRef.current = items;
  });
  useEffect(() => {
    const active: typeof nav = { items: () => itemsRef.current, reveal: (key) => rowsApi.current?.reveal(key) ?? null };
    nav = active;
    return () => {
      if (nav === active) nav = noNavigation;
    };
  }, []);
  // A selection made elsewhere (the canvas, the inspector) scrolls its row into view once its branches have
  // opened, and again when the panel is shown; keyboard focus stays where it is.
  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => {
      const tree = treeRef.current;
      if (!tree || tree.contains(document.activeElement)) return;
      (
        tree.querySelector<HTMLElement>('[role="treeitem"][data-primary="true"]') ??
        tree.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]')
      )?.scrollIntoView({ block: 'nearest' });
    }, 60);
    return () => clearTimeout(t);
    // Returning from the headings outline shows the selected row again: it may have changed while the tree was hidden.
    // So does a find cleared: the tree is back as it was, the selection's row in view.
  }, [selection, visible, view, finding]);
  // Rows mount and unmount as branches open on their own (revealing a canvas selection) and as the tree scrolls (only
  // the rows near the view are drawn): keep exactly one tabbable row whenever the rows change.
  // If a change removes the focused row, focus goes to the row now in its place in the tree.
  useEffect(() => {
    const el = treeRef.current;
    if (!el) return;
    let last: { row: HTMLElement; index: number } | null = null;
    const onFocus = (e: FocusEvent) => {
      const target = e.target;
      const row = target instanceof HTMLElement && el.contains(target) ? target.closest<HTMLElement>('[role="treeitem"]') : null;
      last = row ? { row, index: itemIndex(row.dataset.row) } : null;
    };
    const drawn = () => [...el.querySelectorAll<HTMLElement>('[role="treeitem"]')];
    const focusOn = (to: HTMLElement | null) => {
      if (!to) return;
      for (const r of drawn()) r.tabIndex = r === to ? 0 : -1;
      to.focus();
    };
    const reconcile = () => {
      const adrift = !document.activeElement || document.activeElement === document.body;
      // A row focus left (to the page itself) is let go as the tree scrolls: still in the tree, it was not lost. A focused
      // row is never scrolled away (focus keeps it drawn).
      if (last && !last.row.isConnected && itemIndex(last.row.dataset.row) >= 0) last = null;
      const lost = !!last && !last.row.isConnected && adrift;
      const any = nav.items().length > 0;
      // A delete from the bar names its own place, ahead of wherever focus last was in the tree.
      const pending = recoverAt.current;
      if (pending !== null && any && (adrift || lost)) {
        recoverAt.current = null;
        last = null;
        return focusOn(rowAt(pending));
      }
      if (!any) {
        // Nothing left to focus in the tree (the last layer went): the empty page's Add sections takes it.
        // A find left with no match: the find field, to change its words.
        if (lost) {
          (
            el.querySelector<HTMLElement>('.layers-empty button') ?? el.parentElement?.querySelector<HTMLElement>('.layers-find input')
          )?.focus();
          last = null;
        }
        return;
      }
      if (lost) {
        const at = last!.index;
        last = null;
        return focusOn(rowAt(Math.max(0, at)));
      }
      const rows = drawn();
      const keep = tabStop(rows);
      for (const r of rows) if (r.tabIndex !== (r === keep ? 0 : -1)) r.tabIndex = r === keep ? 0 : -1;
    };
    const mo = new MutationObserver(reconcile);
    mo.observe(el, { childList: true, subtree: true });
    document.addEventListener('focusin', onFocus, true);
    return () => {
      mo.disconnect();
      document.removeEventListener('focusin', onFocus, true);
    };
  }, []);
  // Leaving several layers for one (Esc, the bar's X, a Cmd/Ctrl-click) is said, whichever way it happened.
  // Only when the project is unchanged and the one left is one of them: a delete, an undo or a pick elsewhere is not it.
  const groupNow = useMemo(
    () => (snap && pageId ? liveGroup({ snapshot: snap, selection, layerSet, pageId, definitionMode, templateMode }) : null),
    [snap, selection, layerSet, pageId, definitionMode, templateMode]
  );
  const hadGroup = useRef<{ rev: number; owner: string; ids: string[] } | null>(null);
  useEffect(() => {
    const was = hadGroup.current;
    if (
      was &&
      !groupNow &&
      selection &&
      snap &&
      snap.revision === was.rev &&
      !selection.instancePath.length &&
      `${selection.owner.kind}:${selection.owner.id}` === was.owner &&
      was.ids.includes(selection.nodeId)
    ) {
      const tree = treeFor(snap.state, selection.owner);
      const n = tree?.nodes[selection.nodeId];
      if (tree && n) announce(`Kept only ${layerLabel(snap.state, tree, n, designOf(snap.state, selection.owner)).label}`);
    }
    hadGroup.current =
      groupNow && snap ? { rev: snap.revision, owner: `${groupNow.owner.kind}:${groupNow.owner.id}`, ids: groupNow.ids } : null;
  });
  // A row keyboard focus lands on (arrows, Cmd/Ctrl+arrows, or Tab into the tree) whose name is cut short shows its
  // full name and place in a card beside the sidebar, level with the row (as Pages does), so the rows the next arrow
  // goes to stay in view. It follows the row as the tree scrolls; Esc, a click or focus leaving takes it away.
  const [peek, setPeek] = useState<{ lines: string[]; x: number; top: number; rtl?: boolean } | null>(null);
  const peekRef = useRef<HTMLDivElement>(null);
  const followRef = useRef<() => void>(() => {});
  // The row whose label Esc closed: it stays closed while focus stays there, through scrolling and resizing.
  const dismissed = useRef<HTMLElement | null>(null);
  // Measured once drawn: one that would run past the window's bottom moves up until it fits.
  useLayoutEffect(() => {
    const h = peekRef.current?.offsetHeight;
    if (!peek || !h) return;
    const fit = Math.max(8, Math.min(peek.top, window.innerHeight - 8 - h));
    if (fit !== peek.top) setPeek({ ...peek, top: fit });
  }, [peek]);
  // Layout can move a focused row without focus moving (the selection bar appearing, a reorder): the label follows. So do
  // its words when the row it is on is picked as it is reached (a slot then says Insert adds there, #6066).
  useEffect(() => {
    const id = requestAnimationFrame(() => followRef.current());
    return () => cancelAnimationFrame(id);
  }, [groupNow?.ids.join(), snap?.revision, view, slotTarget]);
  // The selection bar takes the tree's bottom rows when it appears: the row focus is on stays in view.
  useEffect(() => {
    if (!groupNow) return;
    const id = requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at instanceof HTMLElement && treeRef.current?.contains(at)) at.closest('[role="treeitem"]')?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(id);
  }, [!!groupNow]);
  useEffect(() => {
    const el = treeRef.current;
    if (!el) return;
    const place = (row: HTMLElement | null) => {
      const label = row?.querySelector<HTMLElement>('.layer-name');
      // A component made in this project shows it too, name cut short or not: its dot's words are otherwise the pointer's.
      // So does a layer's own entrance: its tag's words and source are otherwise the pointer's too.
      const custom = !!row?.classList.contains('is-custom');
      const entrance = label?.dataset.entrance;
      // A part or a place for content says what choosing it does, since the two read alike (#6066).
      const explains = label?.dataset.explains !== undefined;
      if (
        !row ||
        !label ||
        row === dismissed.current ||
        !(el.hasAttribute('data-keys') || row.matches(':focus-visible')) ||
        (label.scrollWidth <= label.clientWidth + 1 && !custom && !entrance && !explains)
      )
        return setPeek(null);
      const box = el.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      if (r.bottom < box.top || r.top > box.bottom) return setPeek(null);
      const all = (label.dataset.peek || label.textContent || '').split('\n');
      const lines = [...all.slice(0, 2), ...(custom && !all.slice(0, 2).includes(MADE_HERE) ? [MADE_HERE] : [])];
      if (entrance && !lines.includes(entrance)) lines.push(entrance);
      // Beside the sidebar (past its resize seam), its top level with the row's: past its left edge as the editor reads
      // right to left, where x is the card's right edge (#4564).
      const panel = el.closest('.side-panel')?.getBoundingClientRect() ?? box;
      const rtl = el.matches(':dir(rtl)');
      setPeek({ lines, x: rtl ? panel.left - 10 : panel.right + 10, top: r.top - 2, rtl });
    };
    const show = (e: FocusEvent) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
      if (row !== dismissed.current) dismissed.current = null;
      place(row);
    };
    const follow = () => {
      const row = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.layers-tree [role="treeitem"]') ?? null;
      if (row) place(row);
    };
    const hide = () => setPeek(null);
    // Focus leaving the tree: the selection is the way back in, and a label Esc closed may show again next time.
    const leave = (e: FocusEvent) => {
      hide();
      if (e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return;
      dismissed.current = null;
      const rows = [...el.querySelectorAll<HTMLElement>('[role="treeitem"]')];
      const keep =
        rows.find((r) => r.dataset.primary === 'true') ??
        rows.find((r) => r.getAttribute('aria-selected') === 'true') ??
        rows.find((r) => r.tabIndex === 0) ??
        rows[0];
      if (keep) for (const r of rows) r.tabIndex = r === keep ? 0 : -1;
    };
    // Scrolled: the Layers | Headings band draws its bottom edge, where rows go under it.
    const mark = () => el.toggleAttribute('data-scrolled', el.scrollTop > 0);
    mark();
    followRef.current = follow;
    const ro = new ResizeObserver(follow);
    ro.observe(el);
    el.addEventListener('focusin', show);
    el.addEventListener('focusout', leave);
    el.addEventListener('scroll', follow);
    el.addEventListener('scroll', mark);
    el.addEventListener('pointerdown', hide);
    return () => {
      el.removeEventListener('focusin', show);
      el.removeEventListener('focusout', leave);
      el.removeEventListener('scroll', follow);
      el.removeEventListener('scroll', mark);
      el.removeEventListener('pointerdown', hide);
      ro.disconnect();
      followRef.current = () => {};
    };
  }, []);
  if (!snap || !pageId) return null;
  const st = snap.state;
  const page = st.pages[pageId];
  const treeLists = lists.flatMap((l) => (l.tree ? [{ ...l, tree: l.tree }] : []));
  /** Open every layer that holds anything; while finding, every layer holding a match. */
  const expandAll = () => {
    if (finding) setFindShut({ query, ids: new Set() });
    else {
      setHoldOff(null);
      setOpened(new Set(expandableKeys(st, treeLists, size)));
      setShutSlots(new Set());
    }
    announce('All layers expanded');
  };
  /** Close every open branch, those holding the selection too: the selection stays as it is. */
  const collapseAll = () => {
    if (found) setFindShut({ query, ids: new Set(found.holders) });
    else {
      setOpened(new Set());
      setHoldOff({ selection, slotTarget });
    }
    announce('All layers collapsed');
  };
  const anyBranch = [...flat.values()].some((rows) => rows.some((r) => r.kind === 'layer' && r.expandable));
  const layerOptions: MenuItem[] = anyBranch
    ? [
        { label: 'Expand all', icon: <ChevronsUpDown />, onSelect: expandAll },
        { label: 'Collapse all', icon: <ChevronsDownUp />, onSelect: collapseAll }
      ]
    : [];
  /** Clear the find: the tree is back as it was, with the branches open that were. */
  // Collapse all's hold on the selection's branches goes in the same update, so its row is there to focus.
  const clearFind = () => {
    setHoldOff(null);
    setQuery('');
  };
  const onFindKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    // The first match the tree shows (one in a branch closed while finding is not), selected as an arrow selects.
    const first = found ? items.find((it) => found.matches.has(it.key)) : undefined;
    if (e.key === 'ArrowDown' && first) {
      e.preventDefault();
      const to = nav.reveal(first.key);
      if (to) (to.focus(), to.click());
    } else if (e.key === 'Escape' && query) {
      // Clears the find and gives focus back to the tree, on the selection's row (or its tab stop), in view.
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      flushSync(clearFind);
      // The selection's row is always drawn, wherever the tree is scrolled (WindowedRows' keep).
      const tree = treeRef.current;
      const to =
        tree?.querySelector<HTMLElement>('[role="treeitem"][data-primary="true"]') ??
        tree?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
      to?.focus();
      to?.scrollIntoView({ block: 'nearest' });
    }
  };
  const matchCount = found ? `${found.matches.size} ${found.matches.size === 1 ? 'match' : 'matches'}` : '';
  // Said with the words found, so a new find with as many matches is still heard.
  const findSaid = found ? (found.matches.size ? `${matchCount} for “${query.trim()}”` : `No layer matches “${query.trim()}”`) : '';
  const defOwner: OwnerRef | null = componentOwner;
  // A collection's layout being edited: its layers, between the shared header and footer every entry shows.
  const layoutTree = templateMode
    ? templateMode.archive
      ? st.collections[templateMode.collectionId]?.settings.archiveTemplate
      : st.collections[templateMode.collectionId]?.settings.template
    : undefined;
  const layout =
    !defOwner && templateMode && layoutTree && layoutOwner
      ? {
          owner: layoutOwner,
          tree: layoutTree,
          name: `${st.collections[templateMode.collectionId].settings.name} ${templateMode.archive ? 'index layout' : 'layout'}`
        }
      : null;
  // The layers selected together, while the selection is one of them and they still sit side by side here.
  const picked = groupNow;
  const subject = defOwner
    ? `Component: ${st.components[defOwner.id]?.name ?? 'Component'}`
    : layout && templateMode
      ? `Layout: ${st.collections[templateMode.collectionId].settings.name}${templateMode.archive ? ' index' : ''}`
      : page.title;

  /** The page a section (or the sections selected together) can be moved to, at its end; the moved ones are selected there. */
  const pageMenu = (
    anchor: Anchor,
    plan: LayersPlan | null,
    pages: Array<{ id: string; title: string }>,
    what: string,
    returnTo: HTMLElement | null
  ) =>
    plan &&
    menu.open(
      anchor.x,
      anchor.y,
      [
        { heading: `Move ${what} to the end of` },
        ...pages.map((p) => ({
          label: p.title,
          icon: <FileText />,
          onSelect: () => reported(moveToPage(p.id, plan, true), `Moved ${what} to the end of ${p.title}`)
        }))
      ],
      `Move ${what} to another page`,
      returnTo,
      { beside: anchor.beside }
    );

  /** A Move into destination as a result names it: "the page", "the component", or its full path. */
  const landing = (d: { parentId: string | null; full: string }) =>
    d.parentId !== null ? d.full : defOwner ? 'the component' : layout ? 'the layout' : 'the page';
  /** Where focus goes when a follow-on menu is dismissed: back to what opened the first menu (a row, its ⋯, Actions). */
  // A row's ⋯ hides once its menu closes: the row itself takes focus back.
  const openerOf = (el: HTMLElement | { x: number; y: number; returnTo?: HTMLElement }, fallback: string) =>
    el instanceof HTMLElement ? (el.closest<HTMLElement>('[role="treeitem"]') ?? el) : (el.returnTo ?? rowFor(fallback));
  /** A follow-on menu (Move within…, Move into…, Move to page…, Wrap in…) opens where the menu it came from did: beside
   *  the sidebar level with the row or the selection bar, or at the pointer. */
  const anchorFor = (el: HTMLElement | { x: number; y: number; returnTo?: HTMLElement }) => {
    // A row an AI run or a change on disk took away while its menu was open keeps where the menu opened.
    const first = el instanceof HTMLElement ? besideRow(el) : el;
    return (): Anchor => (el instanceof HTMLElement && el.isConnected ? besideRow(el) : first);
  };

  /** "Move … to the end of": every container and slot it can go into, each with its kind's icon. */
  const destinationMenu = (
    anchor: Anchor,
    tree: NodeTree,
    owner: OwnerRef,
    what: string,
    dests: ReturnType<typeof moveDestinations>,
    pick: (d: ReturnType<typeof moveDestinations>[number]) => void,
    returnTo: HTMLElement | null
  ) =>
    menu.open(
      anchor.x,
      anchor.y,
      [
        { heading: `Move ${what} to the end of` },
        ...dests.map((d) => ({
          label: d.label,
          // Cut short to fit, it names itself in full under the label, so two that differ at the end can be told apart.
          description: d.whole !== d.label || d.label.length > MENU_FITS ? d.whole : undefined,
          icon:
            d.parentId === null ? (
              owner.kind === 'component' ? (
                <Component />
              ) : (
                <FileText />
              )
            ) : d.slot ? (
              <SquareDashed />
            ) : tree.nodes[d.parentId] ? (
              kindIcon(tree.nodes[d.parentId])
            ) : (
              <Box />
            ),
          onSelect: () => pick(d)
        }))
      ],
      `Move ${what}`,
      returnTo,
      { beside: anchor.beside }
    );

  /**
   * Wrap in Stack, Row and Grid as one "Wrap in…" row that opens the three in a follow-on menu (Ungroup stays beside it),
   * so a layer's menu spends one row on wrapping rather than three. One wrap on offer stays as it is.
   */
  const foldWraps = (items: MenuItem[], what: string, anchorOf: () => Anchor, returnTo: HTMLElement | null): MenuItem[] => {
    const wraps = items.filter((i) => i.label?.startsWith('Wrap'));
    if (wraps.length < 2) return items;
    const follow: MenuItem[] = [{ heading: `Wrap ${what} in` }, ...wraps.map((w) => ({ ...w, label: w.label?.split(' ').pop() }))];
    return [
      {
        label: 'Wrap in…',
        icon: <GroupGlyph />,
        onSelect: () =>
          setTimeout(() => {
            const a = anchorOf();
            menu.open(a.x, a.y, follow, `Wrap ${what}`, returnTo, { beside: a.beside });
          }, 0)
      },
      ...items.filter((i) => !wraps.includes(i))
    ];
  };

  /**
   * Move within… for `plan`'s layers, one or several selected together (move-within): its follow-on menu of every place
   * in their own list, each one change planned on the project as the menu found it. Null when they have nowhere else to go.
   */
  const withinMenu = (plan: LayersPlan, what: string, returnTo: HTMLElement | null) => {
    const g = plan.group;
    const shown = plan.snap.state;
    const tree = treeFor(shown, g.owner);
    const w = tree ? withinPlaces(shown, tree, g, what) : null;
    if (!w?.places.length) return null;
    return (anchor: Anchor) =>
      menu.open(
        anchor.x,
        anchor.y,
        [
          { heading: w.heading },
          ...w.places.map((p) => ({
            label: p.label,
            description: p.description,
            icon: p.icon,
            onSelect: () =>
              void applyOps(p.ops, `Move ${what} ${placeWords(shown, g.owner)}`, undefined, plan.snap.revision).then((r) => {
                if (!r) return;
                focusSelectedRow();
                announce(`Moved ${what} ${p.said}`);
              })
          }))
        ],
        w.label,
        returnTo,
        { beside: anchor.beside }
      );
  };

  /** The menu for several layers selected together: each command is one change for all of them, planned now. */
  const openGroupMenu = (el: HTMLElement | { x: number; y: number; returnTo?: HTMLElement }, g: Group) => {
    // Every command here changes the layers, or asks the AI to (#2778).
    if (!structureOffered(getState())) return;
    const plan = planLayers();
    if (!plan?.several) return;
    const tree = treeFor(st, g.owner);
    if (!tree) return;
    const count = groupCount(g);
    const anchorOf = anchorFor(el);
    const primary = plan.selection?.nodeId ?? g.ids[0];
    // A locked layer among them (#2404), one inside a locked layer or one holding one: they are not moved or deleted
    // together, as that one alone is not.
    const fixed = heldByLock(st, null, g);
    const destinations = fixed ? [] : moveDestinations(st, tree, g.owner, g.ids);
    const pages = !fixed && g.owner.kind === 'page' && g.parentId === null ? otherPages(st, g.owner.id) : [];
    const moveTo = (anchor: Anchor) =>
      destinationMenu(
        anchor,
        tree,
        g.owner,
        count,
        destinations,
        (d) =>
          void moveLayersInto({ parentId: d.parentId, slot: d.slot, index: d.index }, plan).then((ok) => {
            if (!ok) return;
            focusSelectedRow();
            announce(`Moved ${count} to the end of ${landing(d)}`);
          }),
        openerOf(el, primary)
      );
    // The keyboard's way to gather layers picked apart (A and C before D), which Move up and down cannot.
    const within = fixed ? null : withinMenu(plan, count, openerOf(el, primary));
    // Grouped by what the commands do, Delete last on its own. Opened from the selection bar, the menu needs no
    // heading: the bar right above it says how many are selected.
    const fromBar = el instanceof HTMLElement && !!el.closest('.layers-picked');
    const items = [
      ...(fromBar ? [] : [{ heading: `${count} selected` }]),
      ...joinGroups([
        // The chat about all of them, which stay selected (#2064): planned again as it is chosen, so a change to which
        // layers are selected while the menu is open says so instead of asking about others.
        // A collection layout's request is about the whole layout, as one of its layers' is: it is never offered as about these alone.
        g.owner.kind === 'template' || g.owner.kind === 'archive' || !editWithAiOffered(getState())
          ? []
          : [
              {
                label: `Edit ${count} with AI…`,
                icon: <Sparkles />,
                shortcut: askAiHint(),
                onSelect: () => void asPlanned(plan, async (p) => void (p?.selection && askAiAbout(p.selection, true)))()
              }
            ],
        [
          ...(fixed
            ? []
            : [
                {
                  label: 'Move up',
                  icon: <ArrowUp />,
                  shortcut: '⇧⌘↑',
                  disabled: g.indexes[0] === 0,
                  onSelect: () => reported(moveLayers(-1, plan), `Moved ${count} up`)
                },
                {
                  label: 'Move down',
                  icon: <ArrowDown />,
                  shortcut: '⇧⌘↓',
                  disabled: g.indexes[g.indexes.length - 1] >= g.list.length - 1,
                  onSelect: () => reported(moveLayers(1, plan), `Moved ${count} down`)
                }
              ]),
          ...(within ? [{ label: 'Move within…', icon: <ArrowUpDown />, onSelect: () => setTimeout(() => within(anchorOf()), 0) }] : []),
          ...(destinations.length
            ? [{ label: 'Move into…', icon: <CornerDownRight />, onSelect: () => setTimeout(() => moveTo(anchorOf()), 0) }]
            : []),
          ...(pages.length
            ? [
                {
                  label: 'Move to page…',
                  icon: <FileInput />,
                  onSelect: () => setTimeout(() => pageMenu(anchorOf(), plan, pages, count, openerOf(el, primary)), 0)
                }
              ]
            : []),
          ...foldWraps(
            wrapItems(plan, {
              wrap: (k) => void wrapLayers(k, plan, true).then((ok) => ok && announce(`Wrapped ${count} in a ${WRAP_NAMES[k]}`)),
              ungroup: () => void ungroupLayers(plan, true).then((ok) => ok && announce(`Ungrouped ${count}`))
            }),
            count,
            anchorOf,
            openerOf(el, primary)
          )
        ],
        [
          ...copyPasteItems({
            cut:
              !fixed && g.owner.kind === 'page' && cutOffered(getState()) && !cutRefusal(plan)
                ? () => void asPlanned(plan, async (p) => void cutSelection(p))()
                : null,
            copy: g.owner.kind === 'page' ? () => copySelection(plan) && announce(`Copied ${count}`) : null,
            paste: g.owner.kind === 'shell' ? null : () => void asPlanned(plan, async () => pasteFromMenu(true))()
          }),
          // The copied style onto all of them, reviewed together (#2306): for the layers the menu was opened on.
          ...groupStyleItems(
            plan.group.ids.map((id) => layerRef(plan.group.owner, id)),
            count,
            (open) => asPlanned(plan, async () => open())
          ),
          {
            label: 'Duplicate',
            icon: <Copy />,
            shortcut: '⌘D',
            onSelect: () => reported(duplicateLayers(plan, true), `Duplicated ${count}`)
          }
        ],
        fixed
          ? []
          : [
              {
                label: 'Delete',
                icon: <Trash2 />,
                shortcut: '⌫',
                danger: true,
                onSelect: () => {
                  const at = itemIndex(layerKey(g.owner, g.ids[0]));
                  recoverAt.current = at >= 0 ? at : null;
                  reported(
                    deleteLayers(plan).then(() => {
                      focusTree(at);
                      setTimeout(() => (recoverAt.current = null), 400);
                    }),
                    `Deleted ${count}`
                  );
                }
              }
            ]
      ])
    ];
    const label = `Actions for ${count}`;
    if (el instanceof HTMLElement && el.getAttribute('role') === 'treeitem') {
      const a = besideRow(el);
      menu.open(a.x, a.y, items, label, el, { beside: true });
    } else if (el instanceof HTMLElement)
      menu.openAt(el, items, label, { beside: true, returnTo: el.closest<HTMLElement>('[role="treeitem"]') });
    else menu.open(el.x, el.y, items, label, el.returnTo ?? (document.activeElement as HTMLElement | null));
  };

  const openMenu = (
    el: HTMLElement | { x: number; y: number; returnTo?: HTMLElement },
    ref: ElementRef,
    topLevel: boolean,
    onRename?: () => void
  ) => {
    // A menu opened on one of several layers selected together is for all of them; on any other layer, for that one.
    // Membership is the live group's (as the rows show it): a layer an Undo moved away from the others is not in it.
    // A live session's viewer or copy editor is offered only what its role can use (#2778): it has no group's commands,
    // so a menu on one of several layers selected together is that layer's own.
    const shown = getState();
    const structure = structureOffered(shown);
    if (picked && inGroup(picked, ref) && structure) return openGroupMenu(el, picked);
    // A part picked in one item on the page stays that item's: its row is for the part in every item.
    const on = shown.selection;
    if (ref.partId && on?.itemPath?.length && selectionKeysOf(on).bare === refKey(ref)) ref = { ...ref, itemPath: on.itemPath };
    setState({ selection: ref });
    const partOffered = partOffer(shown, ref);
    const tree = treeFor(st, ref.owner);
    if (!tree) return;
    const node = tree.nodes[ref.instancePath[0] ?? ref.nodeId];
    const partDef = ref.partId && node?.kind === 'instance' ? st.components[node.definitionId] : undefined;
    const isDefRoot = ref.owner.kind === 'component' && !ref.instancePath.length && tree.rootIds[0] === ref.nodeId;
    const ownerDef = ref.owner.kind === 'component' ? st.components[ref.owner.id] : undefined;
    const layer = !(partDef && ref.partId) && !isDefRoot && node ? layerLabel(st, tree, node, ownerDef) : null;
    const name =
      partDef && ref.partId
        ? (partDef.parts[ref.partId]?.label ?? ref.partId)
        : isDefRoot
          ? (st.components[ref.owner.id]?.name ?? 'Component')
          : (layer?.label ?? 'Layer');
    // Shared header and footer rows are shared across pages: they are not moved, duplicated or deleted here.
    // The root of a component being edited is the component itself: it is not moved, copied or deleted here.
    const editable = structure && topLevel && ref.owner.kind !== 'shell' && !isDefRoot;
    // A locked layer (#2404), one inside one and one holding one stay where they are, as they are; a copy of one is
    // the author's own, though not inside a locked layer, which takes nothing.
    const fixed = !!structuralLockWhy(st, ref);
    const within = selectionLock(st, ref)?.own === false;
    const lockCmd = lockCommand(st, ref);
    const here = editable && !ref.instancePath.length ? findParent(tree, ref.nodeId) : null;
    // "Move to…": the keyboard and menu equivalent of dragging a layer into another container or slot.
    const destinations = editable && !fixed && !ref.instancePath.length && node ? moveDestinations(st, tree, ref.owner, [ref.nodeId]) : [];
    // Moving a page's section to another page: one change, at the end of that page, planned now for the layer this
    // menu names (a change landing while it is open can move the selection elsewhere).
    const pages =
      editable && here?.parentId === null && ref.owner.kind === 'page' && !ref.instancePath.length ? otherPages(st, ref.owner.id) : [];
    const plan = planLayers();
    // Every place in its own list, in one step (#4170): for the layer this menu names, as the project is now.
    const alone =
      plan &&
      !plan.several &&
      plan.group.owner.kind === ref.owner.kind &&
      plan.group.owner.id === ref.owner.id &&
      plan.group.ids[0] === ref.nodeId
        ? plan
        : null;
    const moveWithin = editable && !fixed && here && alone ? withinMenu(alone, name, openerOf(el, ref.nodeId)) : null;
    const moveTo = (anchor: Anchor) =>
      destinationMenu(
        anchor,
        tree,
        ref.owner,
        name,
        destinations,
        (d) =>
          // The row remounts under its new parent; keyboard focus follows it there.
          void applyOps(
            [{ type: 'node.move', owner: ref.owner, nodeId: ref.nodeId, parentId: d.parentId, slot: d.slot, index: d.index }],
            `Move ${name} ${placeWords(st, ref.owner)}`
          ).then((r) => {
            if (!r) return;
            setTimeout(() => rowFor(ref.nodeId)?.focus(), 80);
            announce(`Moved ${name} to the end of ${landing(d)}`);
          }),
        openerOf(el, ref.nodeId)
      );
    // Where the layer shows, in the size being previewed and at every size, and the layer above that hides it. A
    // change for one size carries that size's icon; a change for every size, the eye.
    const visibilityItems = () => {
      const part = ref.partId && ref.instancePath.length === 1 ? ref.partId : undefined;
      if (!node || (ref.instancePath.length && !part)) return [];
      const size = scopeForWidth(getState().viewport);
      const vis = visibilityOf(st, tree, node, part);
      const out: Array<{ label?: string; heading?: string; icon?: React.ReactNode; onSelect?: () => void }> = [];
      if (vis.hiddenBy) {
        const by = vis.hiddenBy;
        out.push(
          { heading: `Hidden on ${size} by ${by.name}` },
          { label: `Select ${by.target}`, icon: <CornerLeftUp />, onSelect: () => selectHider(ref.owner, by) }
        );
      }
      if (editable && !fixed && !ref.instancePath.length && hideable(st, node)) {
        const above = vis.hiddenHere && !vis.hiddenBy && !part ? hiddenAncestor(st, tree, node.id, size) : null;
        const cmds = visibilityCommands(st, ref.owner, node, name, size, !!vis.hiddenBy);
        out.push(...cmds.show);
        // Hidden here by itself and by a layer above: showing it is not enough on its own, and the menu says why.
        if (above)
          out.push(
            { heading: `Also hidden on ${size} by ${above.name}` },
            { label: `Select ${above.target}`, icon: <CornerLeftUp />, onSelect: () => selectHider(ref.owner, above) }
          );
        out.push(...cmds.hide);
      }
      return out;
    };
    const anchorOf = anchorFor(el);
    const visibility = visibilityItems();
    const styleItems = structure ? styleCopyItems(ref) : [];
    // Paste goes by the selection, which opening this menu made the row it names: if something else has been selected
    // since (a Duplicate that finished, another menu), it would land beside that, so it says so instead.
    const pasteAfter = () => {
      const now = getState();
      // The row may be gone (an Undo took it away) with its reference still selected.
      if (!sameRef(now.selection, ref) || now.layerSet || !now.snapshot || !resolveRef(now.snapshot.state, ref).node)
        return toast('The selection changed while the menu was open. Choose Paste again.', 'error');
      pasteFromMenu(true);
    };
    // Elements and basic elements, and a section together with its content: the same as the canvas and the inspector.
    const create = createComponentTarget(getState().snapshot, ref);
    // A container of the design edited everywhere: the same as the canvas and the inspector.
    const repeat = repeatAsListTarget(getState().snapshot, ref);
    // A container of the design (its root too) becomes a slot each placement fills, or says why it can't.
    const slot = turnIntoSlotTarget(getState().snapshot, ref);
    const slotItems = slot
      ? [
          {
            ...turnIntoSlotItem(slot, (ref) =>
              setState({ modal: { kind: 'turn-into-slot' as const, ref, workspaceKey: getState().snapshot?.workspaceKey } })
            ),
            icon: <SquareDashed />
          }
        ]
      : [];
    const kept = definitionMode ? undefined : placedDefinition(st, ref, !!getState().settings?.developerMode);
    const lockRow: MenuItem[] = lockCmd
      ? [
          {
            label: lockCmd.label,
            icon: lockCmd.locked ? <LockOpen /> : <Lock />,
            onSelect: () => void lockCmd.run().then((ok) => ok && announce(`${lockCmd.locked ? 'Unlocked' : 'Locked'} ${name}`))
          }
        ]
      : [];
    // Grouped by what the commands do: the layer itself, where it sits, whether it shows (and Lock, which keeps it as
    // it is), copies, what it becomes, and Delete last on its own.
    // The heading names the target as the row cannot, its excerpt unshortened and wrapping, so two sections whose
    // headings start alike are told apart before anything is done to one.
    const items = [
      { heading: layer?.long ?? name, wrap: true },
      ...joinGroups([
        [
          ...(onRename && structure && !lockCmd?.locked ? [{ label: 'Rename', icon: <Pencil />, shortcut: 'F2', onSelect: onRename }] : []),
          { label: 'Inspect', icon: <PanelRight />, onSelect: () => inspectElement(ref) },
          // Never about a row that has gone while the menu was open: the chat would fall back to editing the whole page.
          ...(editWithAiOffered(shown)
            ? [
                {
                  label: 'Edit with AI…',
                  icon: <Sparkles />,
                  shortcut: askAiHint(),
                  onSelect: () => {
                    const now = getState().snapshot?.state;
                    if (now && refExists(now, ref)) askAiAbout(ref);
                  }
                }
              ]
            : [])
        ],
        editable && !fixed && here
          ? [
              { label: 'Move up', icon: <ArrowUp />, shortcut: '⇧⌘↑', disabled: here.index === 0, onSelect: () => void moveSelection(-1) },
              {
                label: 'Move down',
                icon: <ArrowDown />,
                shortcut: '⇧⌘↓',
                disabled: here.index >= here.list.length - 1,
                onSelect: () => void moveSelection(1)
              },
              ...(moveWithin
                ? [{ label: 'Move within…', icon: <ArrowUpDown />, onSelect: () => setTimeout(() => moveWithin(anchorOf()), 0) }]
                : []),
              ...(destinations.length
                ? [{ label: 'Move into…', icon: <CornerDownRight />, onSelect: () => setTimeout(() => moveTo(anchorOf()), 0) }]
                : []),
              ...(pages.length
                ? [
                    {
                      label: 'Move to page…',
                      icon: <FileInput />,
                      onSelect: () => setTimeout(() => pageMenu(anchorOf(), plan, pages, name, openerOf(el, ref.nodeId)), 0)
                    }
                  ]
                : []),
              ...foldWraps(
                wrapItems(plan, {
                  wrap: (k) => void wrapLayers(k, plan, true).then((ok) => ok && announce(`Wrapped ${name} in a ${WRAP_NAMES[k]}`)),
                  ungroup: () => void ungroupLayers(plan, true).then((ok) => ok && announce(`Ungrouped ${name}`))
                }),
                name,
                anchorOf,
                openerOf(el, ref.nodeId)
              )
            ]
          : [],
        // Lock it against every change, or unlock it (#2404): inside a locked layer, that layer is unlocked by name.
        [...visibility, ...lockRow],
        editable
          ? [
              ...copyPasteItems({
                // Copied and deleted in one (#4170): where both are offered, for the layer this menu names.
                cut:
                  alone && !fixed && ref.owner.kind === 'page' && !definitionMode && cutOffered(shown) && !cutRefusal(alone)
                    ? () => void cutSelection(alone)
                    : null,
                copy: ref.owner.kind === 'page' && !definitionMode ? () => void copySelection(plan) : null,
                paste: pasteAfter
              }),
              ...styleItems,
              ...(within ? [] : [{ label: 'Duplicate', icon: <Copy />, shortcut: '⌘D', onSelect: () => void duplicateSelection() }])
            ]
          : // The component being edited everywhere takes a paste inside itself, though it is not copied or removed here.
            [...(structure && isDefRoot ? copyPasteItems({ copy: null, paste: pasteAfter }) : []), ...styleItems],
        editable
          ? [
              ...(create && !fixed
                ? [
                    {
                      label: 'Create component…',
                      icon: <Component />,
                      onSelect: () => setState({ modal: { kind: 'create-component' as const, ref: create } })
                    }
                  ]
                : []),
              ...(repeat && !fixed
                ? [
                    {
                      label: 'Repeat as list…',
                      icon: <Repeat />,
                      onSelect: () =>
                        setState({
                          modal: { kind: 'repeat-as-list' as const, ref: repeat, workspaceKey: getState().snapshot?.workspaceKey }
                        })
                    }
                  ]
                : []),
              ...(fixed ? [] : slotItems),
              ...(!definitionMode && !fixed && detachable(st, ref)
                ? [{ label: 'Detach component', icon: <Unlink />, onSelect: () => void detachPlacement(ref) }]
                : []),
              // Kept for every project, or sent as a file (#372).
              ...(kept
                ? [
                    { label: 'Save to personal library', icon: <BookmarkPlus />, onSelect: () => void saveToLibrary(kept) },
                    { label: 'Export component…', icon: <Download />, onSelect: () => void exportComponentFile(kept) }
                  ]
                : [])
            ]
          : structure && isDefRoot
            ? slotItems
            : [],
        // A part of a placed section goes when it shows an optional property (#3356).
        editable && !fixed
          ? [{ label: 'Delete', icon: <Trash2 />, shortcut: '⌫', danger: true, onSelect: () => void deleteSelection() }]
          : partOffered !== null
            ? [{ label: 'Delete', icon: <Trash2 />, shortcut: '⌫', danger: true, onSelect: () => void deletePart(ref, partOffered, true) }]
            : []
      ])
    ];
    // A row (treeitem) is not a menu button: open at the row and return focus to it, without marking it expanded.
    if (el instanceof HTMLElement && el.getAttribute('role') === 'treeitem') {
      const a = besideRow(el);
      menu.open(a.x, a.y, items, `${name} options`, el, { beside: true });
    } else if (el instanceof HTMLElement)
      menu.openAt(el, items, `${name} options`, { beside: true, returnTo: el.closest<HTMLElement>('[role="treeitem"]') });
    else menu.open(el.x, el.y, items, `${name} options`, el.returnTo ?? (document.activeElement as HTMLElement | null));
  };
  drawnMenu.current = openMenu;

  /**
   * Arrow keys (shared roving), plus type-ahead: typing a name's first letters jumps to the next match. Shift+↑/↓
   * selects the layer beside the focused one too (or lets it go, back towards where the range started); Cmd/Ctrl+↑/↓
   * moves focus alone, for Space to add or remove the focused layer.
   */
  const onTreeKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Esc first closes a row's expansion label, leaving the selection as it is. On a slot picked for Insert it lets the
    // slot go as well, as the Inspector says it does (#6066): the editor's own Escape takes it.
    if (e.key === 'Escape' && peek) {
      const at = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]') ?? null;
      dismissed.current = at;
      setPeek(null);
      if (at?.matches('.layer-slot.selected')) return;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // Keys are driving the tree: the focused row shows its ring, even where the browser would not count a
    // modified key (Cmd/Ctrl+↓ after a click) as keyboard use. A pointer press in the tree ends it.
    e.currentTarget.setAttribute('data-keys', '');
    const row = (e.target as HTMLElement).closest<HTMLElement>('[role="treeitem"]');
    const onRow = !!row && (e.target === row || (e.target as HTMLElement).tagName === 'BUTTON');
    // Shift+Home/End selects from the anchor to the first or last layer of its list; Cmd/Ctrl+A, all of that list.
    if (
      row &&
      onRow &&
      !e.altKey &&
      ((e.shiftKey && !e.metaKey && !e.ctrlKey && (e.key === 'Home' || e.key === 'End')) ||
        ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'a'))
    ) {
      e.preventDefault();
      const owner = ownerOfRow(row);
      const id = row.dataset.node;
      const tree = owner ? treeFor(st, owner) : undefined;
      if (!owner || !id || !tree) return void refuse(row.dataset.slot ? SLOT_ALONE : 'Parts of a component are selected one at a time.');
      const list = findParent(tree, id)?.list ?? [];
      // A layer that can't be one of several says why, whichever key asked.
      const cannot = cannotGroup(tree, layerRef(owner, id));
      if (cannot) return void refuse(cannot);
      if (e.key === 'Home' || e.key === 'End') {
        const end = list[e.key === 'Home' ? 0 : list.length - 1];
        // Also when focus is already at that end: the range still runs from the anchor.
        if (end && pickRow('range', layerRef(owner, end))) nav.reveal(layerKey(owner, end))?.focus();
        return;
      }
      const ref = layerRef(owner, id);
      if (list.length > 1 && !allShown(owner, list)) return void refuse(HIDDEN_BY_FIND);
      setState(
        list.length > 1 ? { selection: ref, layerSet: { owner, ids: [...list], anchor: list[0] } } : { selection: ref, layerSet: null }
      );
      return;
    }
    if (row && onRow && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey) {
      const dir = e.key === 'ArrowUp' ? -1 : 1;
      if (e.shiftKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        const owner = ownerOfRow(row);
        const id = row.dataset.node;
        // A part of a placed component has no layers beside it to select with it.
        if (!id) return void refuse(row.dataset.slot ? SLOT_ALONE : 'Parts of a component are selected one at a time.');
        const tree = owner ? treeFor(st, owner) : undefined;
        const cannot = tree && owner ? cannotGroup(tree, layerRef(owner, id)) : null;
        if (cannot) return void refuse(cannot);
        const next = tree && id ? besideOf(tree, id, dir) : null;
        // The row beside is already shown (a sibling of the focused one): focus moves to it at once.
        if (owner && next && pickRow('range', layerRef(owner, next))) nav.reveal(layerKey(owner, next))?.focus();
        return;
      }
      if (!e.shiftKey && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        const at = itemIndex(row.dataset.row);
        const next = at < 0 ? undefined : nav.items()[at + dir];
        const to = next ? nav.reveal(next.key) : null;
        if (!to) return;
        // The tab stop goes with focus, so Tab leaves the tree from here rather than visiting the selection first.
        for (const r of e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')) r.tabIndex = r === to ? 0 : -1;
        to.focus();
        return;
      }
    }
    stepKeys(e);
    if (e.defaultPrevented || e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
    const now = Date.now();
    const key = e.key.toLowerCase();
    let buf = (now - typed.current.at > 700 ? '' : typed.current.text) + key;
    if (buf === ' ') return;
    // The same letter again ("g", "g") steps to the next name starting with it rather than looking for "gg".
    if (buf.length > 1 && [...buf].every((c) => c === key)) buf = key;
    typed.current = { text: buf, at: now };
    // Every row of the tree, drawn or not.
    const rows = nav.items();
    const at = itemIndex(keyOfRow(t));
    // A repeated single letter cycles through the matches; a longer prefix keeps the current row if it matches.
    const start = buf.length === 1 ? at + 1 : Math.max(0, at);
    const order = [...rows.slice(start), ...rows.slice(0, start)];
    // A row answers to its name, and an unnamed text to its words too ("meet" finds "Text · Meet the makers").
    const hit = order.find((r) => rowNames(st, r).some((w) => (w ?? '').toLowerCase().startsWith(buf)));
    if (!hit) return;
    e.preventDefault();
    if (hit === rows[at]) return;
    const to = nav.reveal(hit.key);
    if (to) (to.focus(), to.click());
  };

  // Keys in an empty section's place are its buttons', not the tree's; Undo and Redo still reach the editor, as from
  // anywhere in Layers. Paste (⌘V) too: the page may be waiting for its first section from a copy. So do the canvas's
  // zoom and Edit and Preview keys (#4198), which work from anywhere in the editor.
  const emptyKeys = (e: React.KeyboardEvent) =>
    !((e.metaKey || e.ctrlKey) && ['z', 'y', 'v'].includes(e.key.toLowerCase())) &&
    !canvasCommandKey(
      { key: e.key, code: e.code, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey },
      api.platform === 'darwin'
    ) &&
    e.stopPropagation();
  // A tile from Insert held over an empty page or layout (#4655).
  const emptyClass = emptyDrop ? ` drop-inside${emptyDrop.refused ? ' drop-refused' : ''}` : '';
  const emptyOf = (which: Section['empty']) =>
    which === 'code' ? (
      <div className="layers-empty" role="none">
        <p>{(defOwner && st.components[defOwner.id]?.name) ?? 'This component'} is a code component: its layout is in its code.</p>
      </div>
    ) : which === 'layout' ? (
      <div className={`layers-empty${emptyClass}`} role="none" onKeyDown={emptyKeys} data-empty-drop="layout">
        <p>No layout content yet</p>
        <button className="btn btn-sm" onClick={() => setState({ leftTab: 'insert' })}>
          <Plus /> Add sections
        </button>
        {emptyDrop?.refused && <DropReason why={emptyDrop.refused} />}
      </div>
    ) : (
      <div className={`layers-empty${emptyClass}`} role="none" onKeyDown={emptyKeys} data-empty-drop="page">
        <p>No page content yet</p>
        <button className="btn btn-sm" onClick={openInsertSearch}>
          <Plus /> Add sections
        </button>
        <PasteHere className="btn btn-sm" follow />
        {emptyDrop?.refused && <DropReason why={emptyDrop.refused} />}
      </div>
    );
  // While finding, only the sections with a match are listed; with none anywhere, the tree says so.
  const blocks: Array<RowBlock<LayerRowItem>> =
    found && !found.matches.size
      ? [
          {
            key: 'find-none',
            node: (
              <div className="layers-empty layers-find-none" role="none">
                <p>No layer has “{query.trim()}” in its name, type or words.</p>
              </div>
            )
          }
        ]
      : sections.flatMap((s) =>
          found && !flat.get(s.key)?.length
            ? []
            : [
                { key: `${s.key}-label`, node: <SectionLabel id={s.labelId} icon={s.icon} label={s.label} /> },
                s.list
                  ? { key: s.key, rows: flat.get(s.key) ?? [], props: { className: 'list', role: 'group', 'aria-labelledby': s.labelId } }
                  : { key: `${s.key}-empty`, node: emptyOf(s.empty) }
              ]
        );
  // Each open layer owns a group of the rows it holds (APG tree view), so assistive tech reads the outline as it is
  // drawn, rather than inferring it from levels. The rows stay siblings in their section for drawing, the windowing and
  // the roving keys; a group names them by ID, and a row windowed out of the page joins it again once drawn. Out of
  // sight and out of the tree's flow.
  if (owned.size)
    blocks.push({
      key: 'owned-groups',
      node: (
        <div className="sr-only" role="none">
          {[...owned].map(([parent, kids]) => (
            <div key={parent} id={`${rowDomId(parent)}-group`} role="group" aria-owns={kids.map(rowDomId).join(' ')} />
          ))}
        </div>
      )
    });
  /** One row of the tree, as the windowed list draws it. */
  const drawRow = (r: LayerRowItem) => {
    // Its guide for the branch holding the selection (the deepest open one) is the darker one.
    const dark = holder ? r.anc.indexOf(holder) : -1;
    if (r.kind === 'label')
      return <SubLabel rowKey={r.key} depth={r.depth} ends={r.ends} dark={dark} label={r.label} hiddenTip={r.hiddenTip} />;
    if (r.kind === 'part')
      return (
        <PartRow
          rowKey={r.key}
          state={st}
          owner={r.owner}
          tree={r.tree}
          id={r.id}
          pid={r.pid}
          name={r.name}
          path={r.path}
          inSlot={r.inSlot}
          depth={r.depth}
          ends={r.ends}
          dark={dark}
          setsize={r.setsize}
          posinset={r.posinset}
          onMenu={onMenu}
        />
      );
    if (r.kind === 'slot')
      return (
        <SlotRow
          rowKey={r.key}
          state={st}
          owner={r.owner}
          tree={r.tree}
          placementId={r.id}
          placementName={r.name}
          slot={r.slot}
          label={r.label}
          ids={r.ids}
          depth={r.depth}
          ends={r.ends}
          dark={dark}
          setsize={r.setsize}
          posinset={r.posinset}
          dimmed={r.dimmed}
          spaced={r.spaced}
          expandable={r.expandable}
          open={r.open}
          owns={owned.has(r.key)}
        />
      );
    return (
      <LayerRow
        rowKey={r.key}
        state={st}
        owner={r.owner}
        tree={r.tree}
        id={r.id}
        depth={r.depth}
        ends={r.ends}
        dark={dark}
        setsize={r.setsize}
        posinset={r.posinset}
        open={r.open}
        parentKey={parentKeyOf(r)}
        owns={owned.has(r.key)}
        onMenu={onMenu}
        path={r.path}
        inSlot={r.inSlot}
        expandable={r.expandable}
      />
    );
  };

  // A page's or a collection layout's headings can be shown instead of its layers; a component being edited everywhere
  // has no page outline.
  const outline = view === 'outline' && !defOwner;
  const outlineOf =
    layout && (layout.owner.kind === 'template' || layout.owner.kind === 'archive')
      ? { kind: layout.owner.kind, id: layout.owner.id }
      : null;
  return (
    <>
      {/* What the panel shows, which changes with what the canvas opens: a page, or a layout or component named with
          its kind so it is never taken for a page. It is also a page switcher, a closer way in than the toolbar's. */}
      <div className="panel-head">
        <LayersSubject
          subject={subject}
          language={defOwner || (layout && templateMode) ? undefined : pageContentLanguage(st.site, page)}
          menu={menu}
        />
        {/* Opening and closing branches is the viewer's own, so a project that cannot be changed offers it too. */}
        {!outline && layerOptions.length > 0 && (
          <Tooltip side="right" label="Layers options">
            <button
              className="icon-btn sm layers-head-options"
              aria-label="Layers options"
              {...menu.triggerProps('options')}
              onClick={(e) => menu.openAt(e.currentTarget, layerOptions, 'Layers options')}
            >
              <Ellipsis />
            </button>
          </Tooltip>
        )}
      </div>
      {!defOwner && (
        <div className="layers-views">
          <Segmented
            tabs
            full
            label="Show"
            value={outline ? 'outline' : 'layers'}
            onChange={(v) => setState({ layersView: v })}
            options={[
              { value: 'layers', label: 'Layers', controls: 'layers-view-tree' },
              { value: 'outline', label: 'Headings', controls: 'layers-view-outline' }
            ]}
          />
        </div>
      )}
      {outline && visible ? (
        <OutlinePanel pageId={pageId} layout={outlineOf} id="layers-view-outline" />
      ) : (
        <div id="layers-view-outline" role="tabpanel" aria-labelledby="layers-view-outline-tab" hidden />
      )}
      <span className="sr-only" role="status">
        {picked && !outline ? `${groupCount(picked)} selected` : ''}
      </span>
      <span className="sr-only" role="status">
        {note}
      </span>
      {/* Find among the layers (#4168), and while finding, how many match. */}
      {!outline && (layerCount > 0 || finding) && (
        <div className="layers-find-band">
          <div className={`search layers-find${query ? ' has-query' : ''}`}>
            <Search aria-hidden="true" />
            <input
              ref={findInput}
              className="input"
              placeholder={`Find among ${layerCount} ${layerCount === 1 ? 'layer' : 'layers'}`}
              aria-label="Find a layer by name, type or words"
              aria-controls="layers-view-tree"
              value={query}
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onFindKey}
            />
            {query && (
              <Tooltip side="right" label="Clear find" shortcut="clearSearch">
                <button
                  className="icon-btn sm search-clear layers-find-clear"
                  aria-label="Clear find"
                  onClick={() => (clearFind(), findInput.current?.focus())}
                >
                  <X />
                </button>
              </Tooltip>
            )}
          </div>
          {found && found.matches.size > 0 && (
            <p className="layers-find-count" aria-hidden="true">
              <span>{matchCount}</span>
              {/* A drop beside a layer the find leaves out would land where it cannot be seen. */}
              {structure && <span className="layers-find-note">Clear the find to drag layers.</span>}
            </p>
          )}
        </div>
      )}
      <span className="sr-only" aria-live="polite">
        {found && !outline ? findSaid : ''}
      </span>
      {/* The tree stays mounted while the outline shows, so its single tab stop is kept for when it returns. */}
      <Picked.Provider value={picked}>
        <MenuTriggers.Provider value={menu.triggerProps}>
          <div
            id="layers-view-tree"
            className="panel-body layers-tree"
            role="tabpanel"
            aria-labelledby="layers-view-tree-tab"
            ref={treeRef}
            onKeyDown={onTreeKey}
            onPointerDown={(e) => e.currentTarget.removeAttribute('data-keys')}
            // Layers dragged out of the tree: no branch opens under them, and the page shows no place of it.
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && rowActions.ended()}
            hidden={outline}
          >
            <RowActions.Provider value={rowActions}>
              <Finding.Provider value={finding}>
                <FindMatches.Provider value={found?.matches ?? null}>
                  <WindowedRows
                    role="tree"
                    aria-label="Layers"
                    aria-multiselectable="true"
                    // A tree's own keys (arrows, folding, type-ahead) go without saying: only what this one adds is said.
                    aria-description={`${structure ? 'F2 renames a layer, ' : ''}Shift+F10 opens its options.`}
                    data-group={groupNow && groupNow.ids.length > 1 ? '' : undefined}
                    blocks={blocks}
                    row={drawRow}
                    keep={keep}
                    api={rowsApi}
                  />
                </FindMatches.Provider>
              </Finding.Provider>
            </RowActions.Provider>
          </div>
        </MenuTriggers.Provider>
      </Picked.Provider>
      {/* Layers selected together: how many, their commands (Shift+F10 on one of them has the same menu), and the
          pointer's way back to one layer (Esc from the keyboard). Under the tree, so no row moves as it appears. */}
      {picked && !outline && (
        <div className="layers-foot">
          <div className="layers-picked" role="group" aria-label="Layers selected together">
            {/* "selected" gives way first in a narrow sidebar; the count never truncates. */}
            <span className="layers-picked-count grow">
              <span className="layers-picked-noun">{groupCount(picked)}</span> <span className="layers-picked-word">selected</span>
            </span>
            {structure && (
              <Tooltip
                side="right"
                state={
                  heldByLock(st, null, picked)
                    ? picked.owner.kind === 'page'
                      ? 'Copy or duplicate them together'
                      : 'Duplicate them together'
                    : picked.owner.kind === 'page'
                      ? 'Move, copy, duplicate or delete them together'
                      : 'Move, duplicate or delete them together'
                }
              >
                <button
                  className="layers-picked-actions"
                  {...menu.triggerProps('picked')}
                  onClick={(e) => openGroupMenu(e.currentTarget, picked)}
                >
                  <span className="layers-picked-label">Actions</span>
                  <ChevronDown aria-hidden="true" />
                </button>
              </Tooltip>
            )}
            {(() => {
              const tree = treeFor(st, picked.owner);
              const keep =
                selection && tree?.nodes[selection.nodeId]
                  ? layerLabel(st, tree, tree.nodes[selection.nodeId], designOf(st, picked.owner)).label
                  : 'one';
              return (
                <Tooltip side="right" label={`Keep only ${keep}`} shortcut="stepOut">
                  <button
                    className="icon-btn sm layers-picked-clear"
                    aria-label={`Keep only ${keep}`}
                    onClick={() => {
                      setState({ layerSet: null });
                      focusSelectedRow();
                    }}
                  >
                    <X />
                  </button>
                </Tooltip>
              );
            })()}
          </div>
        </div>
      )}
      {peek && !outline && (
        <div
          ref={peekRef}
          className="layers-peek"
          aria-hidden="true"
          style={peek.rtl ? { right: document.documentElement.clientWidth - peek.x, top: peek.top } : { left: peek.x, top: peek.top }}
        >
          {peek.lines.map((l, i) => (
            <span key={i} className={i ? 'layers-peek-path' : undefined}>
              {l}
            </span>
          ))}
        </div>
      )}
      {menu.node}
    </>
  );
}

/** Where a menu opens: a point (right-click), or beside the sidebar. */
type Anchor = { x: number; y: number; beside?: boolean };

/**
 * A row's menu, or the selection bar's, opens beside the sidebar, its top level with the row: it can use the window's
 * whole height (a long menu never scrolls Delete out of sight) and covers none of the rows it acts on.
 */
function besideRow(el: HTMLElement): Anchor {
  return { ...besideSidebar(el, '.layer-row, .layers-picked'), beside: true };
}

/** Menu groups in order, a separator between each two that have items. */
function joinGroups(groups: MenuItem[][]): MenuItem[] {
  return groups.filter((g) => g.length).flatMap((g, i) => (i ? [{ separator: true }, ...g] : g));
}

/** A group heading. Hidden from assistive tech itself; its group is labelled by it instead. */
function SectionLabel({ id, icon, label }: { id: string; icon: React.ReactNode; label: string }) {
  return (
    <div className="list-section" id={id} aria-hidden="true">
      {icon} {label}
    </div>
  );
}

/**
 * Where "Move into…" can put layers (one, or several side by side): every container and slot of the tree except the
 * one they are in and anything inside them, plus the top level when they are not there already; each named by the
 * shortest tail of its path that tells it apart.
 */
function moveDestinations(st: ProjectState, tree: NodeTree, owner: OwnerRef, ids: string[]) {
  const here = ids.length ? findParent(tree, ids[0]) : null;
  if (!here) return [];
  // A locked layer (#2404), or one inside one, takes nothing.
  const locked = treeLocks(tree).locked;
  const inside = new Set(ids.flatMap((id) => subtreeIds(tree, id)));
  const out: Array<{ path: string[]; parentId: string | null; slot?: string; index: number }> = [];
  // Each destination carries its full path of names, so repeated names can be told apart by their parents.
  const pathOf = (id: string): string[] => {
    const names: string[] = [];
    let cur: string | null = id;
    while (cur) {
      const n: GraphNode | undefined = tree.nodes[cur];
      if (!n) break;
      names.unshift(displayName(st, n));
      const up = findParent(tree, cur);
      // Content placed in a component's slot is named by that slot too ("Spring 2026 … › Content › Row").
      const holder = up?.parentId ? tree.nodes[up.parentId] : undefined;
      if (up?.slot && holder?.kind === 'instance') names.unshift(st.components[holder.definitionId]?.slots?.[up.slot]?.label ?? up.slot);
      cur = up?.parentId ?? null;
    }
    return names;
  };
  // A component has one top-level element, the component itself: nothing moves beside it.
  if (here.parentId !== null && owner.kind !== 'component')
    out.push({ path: ['Top level of the page'], parentId: null, index: tree.rootIds.length });
  // Walk the tree in outline order, so numbered duplicates follow the order the user sees.
  const ordered: GraphNode[] = [];
  const walk = (id: string) => {
    const n = tree.nodes[id];
    if (!n || ordered.includes(n)) return;
    ordered.push(n);
    for (const ids of childIdsInOrder(st, n)) ids.forEach(walk);
  };
  tree.rootIds.forEach(walk);
  for (const n of ordered) {
    if (inside.has(n.id) || locked.has(n.id)) continue;
    if (n.kind === 'element') {
      if (here.parentId === n.id) continue;
      out.push({ path: pathOf(n.id), parentId: n.id, index: n.children.length });
    } else if (n.kind === 'slot' && owner.kind === 'component') {
      // A design's slot outlet: into its fallback.
      if (here.parentId === n.id) continue;
      out.push({ path: pathOf(n.id), parentId: n.id, index: slotFallback(n).length });
    } else if (n.kind === 'instance') {
      const slots = st.components[n.definitionId]?.slots ?? {};
      // Only the slots its design shows, as the tree and a drop offer: never somewhere the content would not appear.
      const shown = new Set(shownSlots(st, n.definitionId));
      for (const [slot, info] of Object.entries(slots)) {
        if (!shown.has(slot) || (here.parentId === n.id && here.slot === slot)) continue;
        out.push({ path: [...pathOf(n.id), info.label], parentId: n.id, slot, index: n.slots?.[slot]?.length ?? 0 });
      }
    }
  }
  // The shortest tail of each path that is unique; identical paths are numbered in page order.
  const labels = out.map((d) => {
    if (d.parentId === null) return d.path[0];
    // A slot is always named with its component ("Spring 2026 … › Content"), never on its own; so is a layer known only
    // by its type ("Gallery wrapper › Row"), which says little about where the layers would land.
    const generic = !d.slot && !tree.nodes[d.parentId]?.name;
    for (let k = d.slot || generic ? Math.min(2, d.path.length) : 1; k <= d.path.length; k++) {
      const tail = d.path.slice(-k).join(' › ');
      if (out.filter((o) => o.parentId !== null && o.path.slice(-k).join(' › ') === tail).length < 2) return tail;
    }
    return d.path.join(' › ');
  });
  // A destination leads with its own name, so a long name above it cannot push it out of sight: "Content in Spring
  // 2026 …", "Grid in Row". A path longer than the menu shows keeps its two ends ("Stack in Spring 2026 … › … › Grid"),
  // so what tells it apart and any "(2 of 3)" after it stay in view; the result names it in full.
  const slotFirst = (l: string, _slot: boolean) => {
    const parts = l.split(' › ');
    if (parts.length < 2) return l;
    const name = parts.pop();
    return `${name} in ${parts.join(' › ')}`;
  };
  const named = labels.map((l, i) => {
    // Long names are cut short, so the slot, the layer and any "(2 of 3)" after them stay in view.
    const whole = l.split(' › ');
    // Short enough that the menu never has to cut a label itself: a label cut here shows its whole beneath it.
    const parts = whole.length > 1 ? whole.map((x) => clip(x, 28)) : [clip(whole[0], 36)];
    l = parts.join(' › ');
    const short = l.length > 46 && parts.length > 2 ? [parts[0], '…', ...parts.slice(-2)].join(' › ') : l;
    return slotFirst(short, !!out[i].slot);
  });
  return out.map((d, i) => {
    const same = named.filter((l, j) => l === named[i] && j < i).length;
    const total = named.filter((l) => l === named[i]).length;
    const nth = total > 1 ? ` (${same + 1} of ${total})` : '';
    // `whole`: the label before it was cut short to fit the menu, which the menu shows beneath a shortened one.
    return {
      ...d,
      label: `${named[i]}${nth}`,
      whole: `${slotFirst(labels[i], !!d.slot)}${nth}`,
      full: `${slotFirst(d.path.join(' › '), !!d.slot)}${nth}`
    };
  });
}

type MenuFn = (
  el: HTMLElement | { x: number; y: number; returnTo?: HTMLElement },
  ref: ElementRef,
  top: boolean,
  onRename?: () => void
) => void;

/** A branch's child lists in outline order (an instance's slots in its definition's order). */
/** A layer's children in outline order, for Move into: only through the slots a component's design shows, so a
 *  container left in a slot it no longer renders is never offered as somewhere to put more. */
function childIdsInOrder(state: ProjectState, n: GraphNode): string[][] {
  if (n.kind !== 'instance') return childLists(n).map((l) => l.ids);
  const shown = new Set(shownSlots(state, n.definitionId));
  return Object.keys(state.components[n.definitionId]?.slots ?? {})
    .filter((slot) => shown.has(slot))
    .map((slot) => slotChildren(n, slot));
}
interface ListProps {
  state: ProjectState;
  owner: OwnerRef;
  tree: NodeTree;
  depth: number;
  onMenu: MenuFn;
  /** Names of the layers above this list, for the full-path tooltip. */
  path: string[];
}

/** Where a row sits in the tree as the windowed list draws it: its key, its guides, and its place among its siblings. */
interface Placed {
  rowKey: string;
  ends: number;
  dark: number;
  setsize: number;
  posinset: number;
}

/** Where a drop on a row goes, drawn on it: before or after it, inside it (at its end), or first inside it; `refused`:
 *  why a tile from Insert can't go there (#4655). */
type Drop = { where: 'before' | 'after' | 'inside' | 'first'; depth: number; label?: string; refused?: string };
const sameDrop = (a: Drop | null, b: Drop | null) =>
  a === b || (!!a && !!b && a.where === b.where && a.depth === b.depth && a.label === b.label && a.refused === b.refused);

/**
 * One layer's row (what an open one holds follows it as rows of their own). It reads only what decides how it looks
 * (whether it is the selection, whether it holds it), so moving the selection renders only the rows it moves between,
 * with their containers; everything else it is given stays the same object while it means the same.
 */
const LayerRow = memo(LayerRowBody);

/** Make a row's aim for a tile dragged from Insert (#4655) reachable by its key while the row is drawn. */
function useRowAim(
  rows: { aims: Map<string, RowInsertAim>; drawn: () => void; forget: (key: string) => void },
  rowKey: string,
  aim: { current: RowInsertAim | null }
) {
  useLayoutEffect(() => {
    const mine: RowInsertAim = {
      aim: (y, r, drag, end) => aim.current?.aim(y, r, drag, end) ?? null,
      clear: () => aim.current?.clear()
    };
    rows.aims.set(rowKey, mine);
    // Drawn under a drag (the tree scrolled it into view, say): the pointer may be over it now.
    rows.drawn();
    return () => {
      if (rows.aims.get(rowKey) !== mine) return;
      rows.aims.delete(rowKey);
      // Gone from the tree (scrolled out, or the layer moved or removed) while it showed a place, or waited to open.
      rows.forget(rowKey);
    };
  }, [rows, rowKey, aim]);
}

/** Why a tile dragged from Insert can't go where the row points (#4655), hung under the row while the drag holds it. */
function DropReason({ why }: { why: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [above, setAbove] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    const row = el?.parentElement;
    if (!el || !row) return;
    let box: HTMLElement | null = row.parentElement;
    while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    const view = box?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const r = row.getBoundingClientRect();
    const need = el.offsetHeight + 4;
    setAbove(r.bottom + need > view.bottom && r.top - need >= view.top);
  }, [why]);
  return (
    <span ref={ref} className={`layer-drop-reason${above ? ' above' : ''}`} data-testid="layer-drop-reason">
      <Ban aria-hidden="true" />
      <span>{why}</span>
    </span>
  );
}

/**
 * The canvas outline for the row pointed at. A row scrolled out of the drawn ones while pointed at leaves the page with
 * no mouseleave (#3889): its outline goes with it, unless another row has taken it meanwhile.
 */
function useRowHover() {
  const mine = useRef<ElementRef | null>(null);
  useEffect(
    () => () => {
      if (mine.current && getOverlay().hover === mine.current) setOverlay({ hover: null });
    },
    []
  );
  return useMemo(
    () => ({
      enter: (r: ElementRef) => setOverlay({ hover: (mine.current = r) }),
      leave: () => {
        mine.current = null;
        setOverlay({ hover: null });
      }
    }),
    []
  );
}

function LayerRowBody({
  rowKey,
  ends,
  dark,
  setsize,
  posinset,
  open,
  parentKey,
  state,
  owner,
  tree,
  id,
  depth,
  onMenu,
  path,
  inSlot,
  expandable,
  owns
}: ListProps & Placed & { id: string; open: boolean; parentKey: string | null; inSlot?: string; expandable: boolean; owns?: boolean }) {
  // Each render of a row, for the performance harness (scripts/perf/README.md); nothing while timing marks are off.
  perfCount('layers.rows');
  const hover = useRowHover();
  const definitionMode = useStore((s) => s.definitionMode);
  const layoutSample = useStore((s) => (s.templateMode && !s.templateMode.archive ? s.templateMode : null));
  // A live session's viewer or copy editor drags, hides and renames no layer (#2778).
  const structure = useStore(structureOffered);
  const picked = useContext(Picked);
  const trigger = useContext(MenuTriggers);
  const triggerKey = `${owner.kind}:${owner.id}:${id}`;
  // What the row says about visibility follows the size the preview shows (not the inspector's style scope).
  const size = useStore((s) => scopeForWidth(s.viewport));
  const rows = useContext(RowActions);
  const setOpen = (to: boolean) => rows.setOpen(rowKey, to);
  const [renaming, setRenaming] = useState(false);
  const [drop, setDrop] = useState<Drop | null>(null);
  const cancelRename = useRef(false);
  // A tile dragged from Insert over the row is aimed at it through the panel (#4655): the row's aim as last drawn
  // (`aimNow`, set below once the row has a layer to show), reached by its key while it is drawn.
  let aimNow: RowInsertAim | null = null;
  const aimRef = useRef<RowInsertAim | null>(null);
  useLayoutEffect(() => {
    aimRef.current = aimNow;
  });
  useRowAim(rows, rowKey, aimRef);
  const n = tree.nodes[id];
  const ref: ElementRef = { owner, instancePath: [], nodeId: id };
  // What a pick selects: a new reference each time, as before rows were memoized, so picking the row again still
  // changes the selection (the panel then puts the tree's one tab stop back on it).
  const freshRef = (): ElementRef => ({ ...ref });
  const def = n?.kind === 'instance' ? state.components[n.definitionId] : undefined;
  const parts = def ? Object.entries(def.parts).filter(([pid]) => pid !== 'root') : [];
  // Slot content, per slot in the definition's order, each slot the component shows listed even while empty (an
  // element has one unnamed list).
  const slotLists: Array<{ slot?: string; label?: string; ids: string[]; shown?: boolean }> =
    n?.kind === 'instance' ? layerSlots(state, n) : n ? childLists(n) : [];
  // Whether it opens onto anything is the tree's (lib/layer-rows): while finding, only onto the matches it holds.
  // The slot a layer dropped onto a placed component's own row goes into: the first it shows, as Insert fills.
  const into = n?.kind === 'instance' ? slotLists.find((l) => l.shown) : undefined;
  const intoSlot = into?.slot;
  const intoLabel = into?.label;
  // Several slots shown: a drop onto the component's row names which one it goes into. One slot, or a container, needs
  // no words (the ring says "into").
  const intoTag = n?.kind === 'instance' && slotLists.filter((l) => l.shown).length > 1 ? intoLabel : undefined;
  // A design's slot outlet holds its fallback, shown while a placement leaves the slot empty.
  const canHold = n?.kind === 'element' || !!intoSlot || (n?.kind === 'slot' && owner.kind === 'component');
  const isDefRoot = owner.kind === 'component' && state.components[owner.id]?.tree?.rootIds[0] === id;
  const selKey = refKey(ref);
  const own = useStore((s) => isSelectedRow(s.selection, s.definitionMode, selKey, owner, id, isDefRoot));
  // One of several selected together: shown as selected too, while the selection itself stays the one row marked primary.
  const member = !!picked && picked.owner.kind === owner.kind && picked.owner.id === owner.id && picked.ids.includes(id);
  const selected = own || member;
  const containsSel = useStore((s) => !!n && holdsSelection(tree, owner, id, s.selection, s.slotTarget));
  // The project, the name shown, and the AI's activity when renaming began: whether anything was typed is
  // judged against that name, and if the AI ran meanwhile the new name is checked against that project.
  const renameBase = useRef<{ snap: ReturnType<typeof getState>['snapshot']; shown: string; name: string; ai: number } | null>(null);
  useEffect(() => {
    markDraft(`layer-rename:${id}`, renaming);
    return () => markDraft(`layer-rename:${id}`, false);
  }, [renaming, id]);
  // An unnamed text or button is told apart by its words; the root of a component being edited is the component.
  const ownerDef = owner.kind === 'component' ? state.components[owner.id] : undefined;
  const label = !n
    ? null
    : isDefRoot
      ? {
          label: ownerDef?.name ?? displayName(state, n),
          kind: ownerDef?.name ?? displayName(state, n),
          full: ownerDef?.name ?? displayName(state, n)
        }
      : layerLabel(state, tree, n, ownerDef);
  if (!n || !label) return null;
  // Style values of its own (#4083), on it or on any of a placement's parts or items: what Site styles pass by.
  const ownStyles = nodeOwnStyles(state, owner, n).flatMap((e) => e.rules);
  // Open by hand, or holding the selection (the panel opens it already in the render that first shows the selection).
  const isOpen = open && expandable;
  const name = label.label;
  // The words of an unnamed text or button, which the row leads with (its kind is in its glyph, tooltip and label).
  const words = !isDefRoot && !n.name && !label.empty && contentText(n) ? label.excerpt : undefined;
  const level = words ? headingTag(label.kind) : null;
  // The name a rename starts from: the layer's own name or its type, never the excerpt of its words.
  const editName = isDefRoot ? label.kind : displayName(state, n);
  const vis = rowVisibility(state, tree, n, size);
  const hidden = vis.hiddenHere;
  const custom = def?.owner === 'project';
  // In the design of the component being edited, a node shown or hidden by a rule says so: the rule can hide it
  // on the canvas, where only this row still finds it.
  const conditions = ownerDef && definitionMode?.definitionId === owner.id ? describeConditions(ownerDef, n) : [];
  // In a collection's layout, a part the entry on the page does not show (its rule, or one of a part it is inside)
  // says so and why, as the Inspector does: it is missing from the canvas, where only this row still finds it (#5922).
  const hiddenOnSample = (() => {
    if (owner.kind !== 'template' || layoutSample?.collectionId !== owner.id || !layoutSample.entryId) return '';
    const c = Object.hasOwn(state.collections, owner.id) ? state.collections[owner.id] : undefined;
    const entry = c && Object.hasOwn(c.entries, layoutSample.entryId) ? c.entries[layoutSample.entryId] : undefined;
    const rules = c && entry ? partRules(state, owner.id, id) : [];
    const shown = rules.length && c && entry ? partShown(state, c, entry, rules) : null;
    return shown && !shown.shown && c ? `Hidden on this ${entryNounLower(c)}: ${hiddenBecause(c, shown.failed)}` : '';
  })();
  // The entrance the layer gets and where from (engine/entrance.ts). The row tags only an exception to Site styles: an
  // entrance chosen or turned off here, or its design's own. One that follows the site would read the same on every
  // section, so it goes untagged; its name still says the source of any, the site's `none` included.
  const entrance = resolveEntrance(state, owner, id);
  const entranceTag =
    !entrance.source || entrance.source === 'site' ? '' : entrance.preset ? APPEAR_LABELS[entrance.preset] : 'No entrance';
  // The same in a word, for a narrow sidebar: whole there, where the longer words would be cut to a letter or two.
  const entranceShort = !entrance.preset ? 'Off' : entrance.preset === 'scale-subtle' ? 'Scale' : entranceTag;
  const entranceNote = !entrance.source
    ? ''
    : entrance.source === 'off'
      ? `entrance ${ENTRANCE_SOURCE_WORDS.off}`
      : `${entrance.preset ? `${APPEAR_LABELS[entrance.preset]} entrance` : 'no entrance,'} ${ENTRANCE_SOURCE_WORDS[entrance.source]}`;
  const title = [
    label.full,
    path.length ? `In ${path.join(' › ')}` : '',
    custom ? MADE_HERE : '',
    sentence(vis.note),
    entranceNote && entranceWords(entrance),
    ...conditions,
    hiddenOnSample
  ]
    .filter(Boolean)
    .join('\n');
  // Locked (#2404), inside a locked layer, or holding one: it stays where it is, as it is.
  const locks = treeLocks(tree);
  const lockedHere = locks.locked.has(id);
  // Dragging one of several layers selected together moves them all: none of them may be locked either.
  const fixedRow = (r: string) => locks.locked.has(r) || locks.holds.has(r);
  // While finding, nothing is dragged: a drop could land beside layers the find leaves out (#4168).
  const finding = useContext(Finding);
  const draggable =
    structure && !finding && owner.kind !== 'shell' && !isDefRoot && !fixedRow(id) && !(member && picked?.ids.some(fixedRow));
  const canToggleHidden = structure && owner.kind !== 'shell' && !isDefRoot && !lockedHere && hideable(state, n);
  // What the eye shows; what a click on it changes is planned when it is clicked.
  const eye = canToggleHidden ? eyeFace(vis.own, size) : null;
  // Hidden here by its own setting and by a layer above as well: showing it here takes both, and the eye says so.
  const alsoBy = vis.hiddenHere ? hiddenAncestor(state, tree, id, size) : null;
  const alsoNote = alsoBy ? ` ${alsoBy.name} also hides it on ${size}.` : '';
  // The sizes it hides itself at, when that is not every size: "Phone", "Tablet, Desktop".
  const sizesTag = vis.own.hiddenAt.length && vis.own.hiddenAt.length < SCREEN_SIZES.length ? sizesTagText(vis.own.hiddenAt) : '';
  // Hidden here by its own size setting: the pressed eye carries the sizes, and no separate tag repeats it.
  const eyeTag = !!eye?.pressed && !!sizesTag && !vis.hiddenBy;
  const startRename = () => {
    if (lockedHere || !structure) return;
    cancelRename.current = false;
    renameBase.current = { snap: getState().snapshot, shown: editName, name: n?.name ?? '', ai: aiActivity() };
    setRenaming(true);
  };

  // Where in the row a drag at `rel` (0: its top, 1: its bottom) drops; null where it takes nothing.
  const zoneAt = (rel: number): Drop['where'] | null => {
    // An open component takes its whole lower part as "into its slot": its parts and slot rows follow, so there is
    // no clean edge there (each slot row takes a drop into that slot).
    const insideTo = isOpen && canHold && (parts.length > 0 || n.kind === 'instance') ? 1.01 : 0.7;
    const where: Drop['where'] = canHold && rel > 0.3 && rel < insideTo ? 'inside' : rel < 0.5 ? 'before' : 'after';
    // Below an open branch the next row is its first child, so "after" there means "first inside". When the next
    // rows are the component's parts, the slot starts further down: its own first row takes that drop.
    if (where !== 'after' || !isOpen) return where;
    return !canHold || parts.length > 0 ? null : 'first';
  };
  // The place a drop at `where` names: a list and the layer it goes before (null: its end), passing over `skip` (the
  // layers being moved). Inside a placement it goes into `slot`. Null where nothing is dropped beside the row.
  const placeAt = (where: Drop['where'], skip: string[], into: string | null = intoSlot ?? null): Place | null => {
    const slot = n.kind === 'instance' ? (into ?? undefined) : undefined;
    if (where === 'inside' || where === 'first') {
      const list =
        n.kind === 'element'
          ? n.children
          : n.kind === 'instance' && slot
            ? slotChildren(n, slot)
            : n.kind === 'slot'
              ? slotFallback(n)
              : [];
      const before = where === 'first' ? (list.find((c) => !skip.includes(c)) ?? null) : null;
      return { parentId: id, ...(slot !== undefined ? { slot } : {}), before };
    }
    const target = findParent(tree, id);
    if (!target) return null;
    // A component has one top-level element, the component itself: nothing is dropped beside it.
    if (!target.parentId && owner.kind === 'component') return null;
    // A repeated item's template is edited through its list, not by moving layers into or within it.
    if (target.parentId && tree.nodes[target.parentId]?.kind === 'repeat') return null;
    const before = target.list.slice(target.index + (where === 'after' ? 1 : 0)).find((c) => !skip.includes(c)) ?? null;
    return { parentId: target.parentId, ...(target.slot !== undefined ? { slot: target.slot } : {}), before };
  };
  /** The place as the page draws it (see TreeDrop). */
  const markOf = (to: Place, more: Partial<TreeDrop>): TreeDrop => ({
    owner,
    parentId: to.parentId,
    ...(to.slot !== undefined ? { slot: to.slot } : {}),
    before: to.before,
    ...more
  });

  // Where a drop lands, as the moves it would make (one per layer dragged); null when it would leave everything where
  // it is. The dragged layers land together, in their order, before the first layer after the drop point that is not
  // one of them.
  const dropMove = (where: Drop['where']): EditOperation[] | null => {
    if (!dragging || finding) return null;
    const moving = dragging.ids;
    // Nothing is dropped into a locked layer, or anything inside one (#2404).
    if (where === 'inside' || where === 'first' ? lockedHere : locks.locked.has(findParent(tree, id)?.parentId ?? '')) return null;
    const to = placeAt(where, moving);
    return to && placeOps(tree, owner, moving, to);
  };

  // A tile dragged from Insert over the row (#4655): the place a release there names, checked by the canvas's rules
  // (see insertDestination's `place`): a placement that shows several slots takes it only in one of their rows. Shown
  // on the row, refused or not, and on the page. A closed branch held under it opens, to drop inside it.
  const clearInsert = () => {
    setDrop((d) => (d ? null : d));
    rows.mark(rowKey, null);
  };
  const insertAim = (y: number, r: DOMRect, drag: TreeInsertDrag, end: boolean): TreeInsertAim | null => {
    const rel = (y - r.top) / r.height;
    const where = finding || renaming ? null : zoneAt(rel);
    rows.dwell(expandable && !isOpen && !finding && sameOwner(owner, drag.owner) ? rowKey : null);
    // Of several slots, none: the place names no slot, which the canvas's rules refuse with its reason.
    const shownSlots = slotLists.filter((l) => l.shown).length;
    const to = where && placeAt(where, [], shownSlots === 1 ? (intoSlot ?? null) : null);
    if (!where || !to) return (clearInsert(), null);
    const at: InsertAt = { owner, parentId: to.parentId, ...(to.slot !== undefined ? { slot: to.slot } : {}), index: placeIndex(tree, to) };
    // A section goes into an empty slot only on the slot's own row (#6417), never by this one's.
    const check: PlaceCheck =
      drag.role === 'section' && to.parentId === id && sameOwner(owner, drag.owner) ? { refused: SECTION_TOP } : drag.place(at);
    // A section under the last row of an open last section: its only gap there is the page's end, after that section.
    if (end && rel >= 0.5 && check.refused === SECTION_TOP) {
      const last: InsertAt = { owner, parentId: null, index: tree.rootIds.length };
      const lastCheck = drag.place(last);
      const next: Drop = { where: 'after', depth: 0, ...(lastCheck.refused ? { refused: lastCheck.refused } : {}) };
      setDrop((d) => (sameDrop(d, next) ? d : next));
      rows.mark(rowKey, markOf({ parentId: null, before: null }, { own: drag.own, ...(lastCheck.refused ? { refused: true } : {}) }));
      return aimOf(drag, last, lastCheck);
    }
    const next: Drop = { where, depth: where === 'first' ? depth + 1 : depth, ...(check.refused ? { refused: check.refused } : {}) };
    setDrop((d) => (sameDrop(d, next) ? d : next));
    rows.mark(rowKey, markOf(to, { own: drag.own, ...(check.refused ? { refused: true } : {}) }));
    return aimOf(drag, at, check);
  };
  aimNow = { aim: insertAim, clear: clearInsert };

  // Layers dragged over the row. Run on dragenter too (#4167): the first update over a new element is that alone, and a
  // tree the browser scrolls under a held drag brings a new one to every update, so no line would show, nor a release land.
  const overMove = (e: React.DragEvent<HTMLDivElement>) => {
    const mine =
      !!dragging &&
      sameOwner(dragging.owner, owner) &&
      !dragging.ids.includes(id) &&
      !dragging.ids.some((m) => subtreeIds(tree, m).includes(id));
    // A closed branch held under the dragged layers opens, to drop inside it (#4655).
    rows.dwell(mine && expandable && !isOpen && !finding ? rowKey : null);
    if (!mine || !dragging) return;
    const r = e.currentTarget.getBoundingClientRect();
    const where = zoneAt((e.clientY - r.top) / r.height);
    const ops = where && dropMove(where);
    const to = where && ops ? placeAt(where, dragging.ids) : null;
    if (!where || !ops || !to) {
      setDrop(null);
      rows.mark(rowKey, null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    // A place the engine refuses is shown so before the drop, which still says why in its toast.
    const refused = moveRefusal(state, ops);
    const next: Drop = {
      where,
      depth: where === 'first' ? depth + 1 : depth,
      label: where === 'inside' && intoTag ? `Into ${intoTag}` : undefined,
      ...(refused ? { refused } : {})
    };
    // Drawn at once: the release reads the line drawn, and may be the next thing to come (#4167).
    flushSync(() => setDrop((d) => (sameDrop(d, next) ? d : next)));
    // The page shows where they land, the layers moved left out of where they were (#4655).
    rows.mark(rowKey, markOf(to, { skip: dragging.ids, ...(refused ? { refused: true } : {}) }));
  };

  const rowClass = [
    'list-item',
    'layer-row',
    selected && 'selected',
    // The others selected with the one everything follows: still selected, one step quieter.
    member && !own && 'member',
    renaming && 'renaming',
    selected && owner.kind === 'shell' && 'shared',
    containsSel && !selected && 'contains-sel',
    (hidden || vis.hiddenBy) && 'is-hidden',
    drop?.where === 'before' && 'drop-before',
    (drop?.where === 'after' || drop?.where === 'first') && 'drop-after',
    drop?.where === 'inside' && 'drop-inside',
    drop?.refused && 'drop-refused',
    custom && 'is-custom'
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <div
        className={rowClass}
        data-row={rowKey}
        data-node={id}
        data-owner={`${owner.kind}:${owner.id}`}
        data-primary={own || undefined}
        data-name={label.kind}
        data-words={label.empty ? undefined : label.excerpt}
        aria-label={`${label.full}${custom ? ', made in this project' : ''}${ownStyles.length ? ', with style changes' : ''}${n.locked === true ? ', locked' : ''}${vis.note ? `, ${vis.note}` : ''}${entranceNote ? `, ${entranceNote}` : ''}${own && picked && member ? ', shown in the inspector' : ''}`}
        // In a component with more than one slot, which one holds it: its row follows that slot's in the same column.
        aria-description={
          inSlot || conditions.length ? `${[inSlot ? `In ${inSlot}` : '', ...conditions].filter(Boolean).join('. ')}.` : undefined
        }
        aria-keyshortcuts={lockedHere || !structure ? 'Shift+F10' : 'F2 Shift+F10'}
        style={{ ...depthVar(depth), '--drop-depth': drop?.depth ?? depth } as React.CSSProperties}
        draggable={draggable && !renaming}
        // A row drawn while layers are dragged (the tree scrolled to it meanwhile) is marked as the others were.
        data-dragging={
          dragging && dragging.owner.kind === owner.kind && dragging.owner.id === owner.id && dragging.ids.includes(id) ? '' : undefined
        }
        onDragStart={(e) => {
          // Nothing starts a drag while finding, not a drag from inside the row (a rename's text) either.
          if (finding) return void e.preventDefault();
          // Text dragged out of a rename's field is not the row being dragged.
          if (e.target !== e.currentTarget) return;
          // Dragging one of several layers selected together moves all of them, as one change; any other row, itself.
          const ids = member && picked ? picked.ids : [id];
          dragging = { owner, nodeId: id, ids };
          // Drawn until the drag ends, wherever the tree scrolls meanwhile: its end is told to it.
          rows.pinDrag(rowKey);
          e.dataTransfer.effectAllowed = 'move';
          if (ids.length > 1) {
            dragBadge(e, `Moving ${groupCount(picked!)}`);
            for (const m of ids) drawnRow(m)?.setAttribute('data-dragging', '');
          } else e.currentTarget.setAttribute('data-dragging', '');
        }}
        onDragEnd={(e) => {
          dragging = null;
          rows.pinDrag(null);
          // Dropped or not (Escape), no branch opens under it now and the page shows no place.
          rows.ended();
          for (const r of e.currentTarget.closest('[role="tree"]')?.querySelectorAll('[data-dragging]') ?? [])
            r.removeAttribute('data-dragging');
        }}
        // Both of the drag's updates: see `overMove`.
        onDragEnter={overMove}
        onDragOver={overMove}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDrop(null);
          // Only what is this row's: the row the drag has gone to heard of it first, and may be waiting to open.
          rows.forget(rowKey);
        }}
        onDrop={(e) => {
          // Only a layer's own move is this row's to take: a folder from the desktop goes to the window (#4563).
          if (!dragging) return;
          e.preventDefault();
          const d = dragging;
          const where = drop?.where;
          const ops = where ? dropMove(where) : null;
          setDrop(null);
          rows.ended();
          dragging = null;
          if (!d || !ops) return;
          const what =
            d.ids.length > 1 && picked
              ? groupCount(picked)
              : tree.nodes[d.nodeId]
                ? layerLabel(state, tree, tree.nodes[d.nodeId], designOf(state, owner)).label
                : 'Layer';
          const into = intoLabel ? `${intoLabel} in ${name}` : name;
          const to = where === 'inside' ? `to the end of ${into}` : where === 'first' ? `to the top of ${into}` : `${where} ${name}`;
          void applyOps(ops, `Move ${what} ${placeWords(state, owner)}`).then((r) => r && say(`Moved ${what} ${to}`));
        }}
        role="treeitem"
        id={rowDomId(rowKey)}
        // Open, it owns the group of the rows it holds (the panel's owned groups).
        aria-owns={owns ? `${rowDomId(rowKey)}-group` : undefined}
        aria-selected={selected}
        aria-expanded={expandable ? isOpen : undefined}
        aria-level={depth + 1}
        aria-setsize={setsize}
        aria-posinset={posinset}
        tabIndex={-1}
        onClick={(e) => {
          // Shift picks a range from the layer picked before; Cmd (Ctrl) adds this one, or takes it away.
          if (e.shiftKey || additive(e)) {
            if (pickRow(e.shiftKey ? 'range' : 'toggle', freshRef())) e.currentTarget.focus();
            return;
          }
          // Shown on the page even when already selected: the page may have scrolled it away (issue #168).
          showLayer(freshRef());
        }}
        onDoubleClick={(e) => !e.shiftKey && !additive(e) && startRename()}
        onMouseEnter={() => hover.enter(ref)}
        onMouseLeave={hover.leave}
        onContextMenu={(e) => {
          e.preventDefault();
          // Opens beside the sidebar like the row's ⋯, not at the pointer: a long menu keeps Delete in view.
          onMenu(e.currentTarget, ref, true, startRename);
        }}
        onKeyDown={(e) => {
          // Keys reach the row from the row itself or from its chevron and options buttons (focus can land
          // there after a click or when the menu closes); the rename field keeps its own keys.
          const t = e.target as HTMLElement;
          if (t !== e.currentTarget && t.tagName !== 'BUTTON') return;
          const row = e.currentTarget;
          if (e.key === 'ArrowRight' && expandable) {
            e.preventDefault();
            if (!isOpen) (setOpen(true), row.focus());
            else {
              // Already open: move into the first child.
              const next = nav.items()[itemIndex(rowKey) + 1];
              const child = next && next.depth > depth ? nav.reveal(next.key) : null;
              if (child) (child.focus(), child.click());
            }
          }
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            if (isOpen) {
              if (containsSel) setState({ selection: freshRef() });
              setOpen(false);
              row.focus();
            } else if (parentKey) {
              const up = nav.reveal(parentKey);
              up?.focus();
              up?.click();
            }
          }
          if ((e.key === 'Enter' || e.key === ' ') && t === row) {
            e.preventDefault();
            // Space adds the focused layer to the selection (focus reached it with Cmd/Ctrl+↑/↓) or takes it away, the
            // last one too (WAI-ARIA tree); Enter selects this layer alone.
            if (e.key === ' ' && !e.shiftKey) pickRow('toggle', freshRef());
            else showLayer(freshRef());
          }
          if (e.key === 'F2') (e.preventDefault(), startRename());
          // From the row's ⋯ (focus can be there after a click) the menu opens at that button and returns to it.
          if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu')
            (e.preventDefault(), onMenu(t !== row && t.closest('.actions') ? t : row, ref, true, startRename));
        }}
      >
        <Guides depth={depth} ends={ends} dark={dark} />
        {expandable ? (
          <Tooltip label={isOpen ? 'Collapse' : 'Expand'} side="right">
            <button
              className={`tree-toggle${isOpen ? ' open' : ''}`}
              tabIndex={-1}
              aria-hidden="true"
              onDoubleClick={(e) => e.stopPropagation()}
              // Opening or closing a branch leaves focus (and so the target of ⌘D, ⌫ and the move keys) where it was.
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                // Collapsing a branch that holds the selection moves the selection, and focus if it was in the tree, to the branch.
                if (isOpen && containsSel) {
                  setState({ selection: freshRef() });
                  const row = e.currentTarget.closest<HTMLElement>('[role="treeitem"]');
                  if (row?.closest('[role="tree"]')?.contains(document.activeElement)) row.focus();
                }
                setOpen(!isOpen);
              }}
            >
              {GLYPH.open}
            </button>
          </Tooltip>
        ) : (
          <span className="tree-spacer" />
        )}
        {/* A component made in this project carries a dot on its glyph (see the stylesheet); the glyph says so. */}
        {custom && !isDefRoot ? (
          <Tooltip side="right" label={MADE_HERE}>
            <span className={`layer-kind${owner.kind === 'shell' ? ' shell' : ''}`}>{kindIcon(n)}</span>
          </Tooltip>
        ) : (
          <span
            className={`layer-kind${n.kind === 'instance' && owner.kind === 'shell' ? ' shell' : isDefRoot && definitionMode ? ' definition' : ''}`}
          >
            {isDefRoot ? GLYPH.instance : kindIcon(n)}
          </span>
        )}
        {renaming ? (
          <input
            className="input inline-edit grow"
            autoFocus
            defaultValue={editName}
            maxLength={60}
            aria-label={`Rename ${name}`}
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            // A right-click here is for the name being typed (spelling, cut, copy, paste), not the layer's actions.
            onContextMenu={(e) => e.stopPropagation()}
            onBlur={(e) => {
              setRenaming(false);
              const value = e.target.value.trim();
              // Focus goes back to the row unless it moved somewhere on purpose (Tab, or a click on a control).
              if (!e.relatedTarget) requestAnimationFrame(() => nav.reveal(rowKey)?.focus());
              const from = renameBase.current;
              renameBase.current = null;
              if (cancelRename.current || value === (from?.shown ?? editName)) return;
              // A typed name, like any typed edit: if the AI ran meanwhile, it is checked against the project as
              // it was when renaming began before it is applied (held while the AI works).
              const checked = !!from && (!!getState().snapshot?.aiBusy || aiActivity() !== from.ai);
              // Otherwise written only while the name is still the one renaming began from (see commitOps).
              const commit = (rename: () => void) =>
                checked ? commitDraft(from!.snap, rename, value, { check: true }) : commitDraft(from?.snap ?? null, rename, value);
              if (isDefRoot) {
                if (value)
                  commit(
                    () =>
                      void applyOps(
                        [{ type: 'component.rename', definitionId: owner.id, name: value }],
                        `Rename component ${from?.shown ?? editName} to ${value}`
                      )
                  );
              } else if (value !== (from?.name ?? n.name ?? ''))
                commit(
                  () =>
                    void applyOps(
                      [{ type: 'node.rename', owner, nodeId: id, name: value }],
                      `Rename ${from?.shown ?? editName}${value ? ` to ${value}` : ''} ${placeWords(state, owner)}`
                    )
                );
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (isImeComposing(e)) return;
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                e.preventDefault();
                cancelRename.current = true;
                e.currentTarget.blur();
              }
            }}
          />
        ) : (
          <Tooltip
            side="right"
            label={label.full}
            state={path.length ? `In ${path.join(' › ')}` : undefined}
            clipped={!label.excerpt?.endsWith('…')}
          >
            <span className="grow ellipsis layer-name" data-peek={title} data-entrance={entranceTag ? entranceWords(entrance) : undefined}>
              {words ? (
                // An unnamed text or button reads as its words; a heading keeps its level ahead of them.
                <>
                  {level && <span className="layer-level">H{level}</span>}
                  {label.excerpt}
                </>
              ) : label.excerpt ? (
                <>
                  {label.kind} <span className={`layer-words${label.empty ? ' empty' : ''}`}>{label.excerpt}</span>
                </>
              ) : (
                name
              )}
            </span>
          </Tooltip>
        )}
        {/* Hidden only at some sizes: which ones, while the preview shows another size. While it shows one of them,
            the sizes are the face of the pressed eye instead, so one closed eye says it. */}
        {sizesTag && !renaming && !eyeTag && (
          <Tooltip side="right" label={sentence(`hidden ${sizesText(vis.own.hiddenAt)}`)}>
            <span className={`layer-sizes${hidden ? ' here' : ''}`} aria-hidden="true">
              <SizesTag text={sizesTag} />
            </span>
          </Tooltip>
        )}
        {entranceTag && !renaming && (
          <Tooltip side="right" label="Entrance" state={entranceWords(entrance)}>
            <span className="layer-entrance" aria-hidden="true">
              <span className="long">{entranceTag}</span>
              <span className="short">{entranceShort}</span>
            </span>
          </Tooltip>
        )}
        {ownStyles.length > 0 && !renaming && (
          // Style changes of its own (#4083): Site styles' Yours lists them all, across the site.
          <Tooltip side="right" label="Style changes" state={ownStylesWords(ownStyles)}>
            <span className="layer-flag layer-own-styles" data-own-styles="" role="img" aria-label="Style changes">
              <Paintbrush aria-hidden="true" />
            </span>
          </Tooltip>
        )}
        {n.locked === true && !renaming && (
          // Locked (#2404): its menu has Unlock.
          <Tooltip side="right" label="Locked" state="Choose Unlock in its menu to change it">
            <span className="layer-flag layer-lock" role="img" aria-label="Locked">
              <Lock aria-hidden="true" />
            </span>
          </Tooltip>
        )}
        {hiddenOnSample && !renaming && (
          <Tooltip side="right" label={`${hiddenOnSample}.`}>
            <span className="layer-flag" role="img" aria-label={hiddenOnSample} data-testid="layer-hidden-on-entry">
              <EyeOff aria-hidden="true" />
            </span>
          </Tooltip>
        )}
        {conditions.length > 0 && !renaming && (
          <Tooltip side="right" label="Conditions" state={conditionsTip(conditions)}>
            <span className="layer-flag layer-cond">
              <Split aria-hidden="true" />
            </span>
          </Tooltip>
        )}
        {/* One place says whether the layer shows in this preview. A layer above hides it: a quiet button with the
            menu's "Select Grid" arrow, which selects that layer to show it again there (the row is dimmed, and its
            branch's top says why). */}
        {vis.hiddenBy && !renaming && !member && (
          <Tooltip
            side="right"
            label={`Select ${vis.hiddenBy.target}`}
            state={sentence(`hidden on ${size} by ${vis.hiddenBy.name}, which is hidden ${sizesText(vis.hiddenBy.sizes)}`)}
          >
            <button
              className="icon-btn sm layer-eye layer-hider"
              tabIndex={-1}
              aria-label={
                vis.hiddenBy.target === vis.hiddenBy.name
                  ? `Select ${vis.hiddenBy.name}, which hides this on ${size}`
                  : `Select ${vis.hiddenBy.target}: ${vis.hiddenBy.name} hides this on ${size}`
              }
              onClick={(e) => (e.stopPropagation(), selectHider(owner, vis.hiddenBy!))}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {GLYPH.hider}
            </button>
          </Tooltip>
        )}
        {hidden && !renaming && !canToggleHidden && !sizesTag && (
          <Tooltip side="right" label={sentence(vis.note)}>
            <span className="layer-flag">
              <EyeOff aria-hidden="true" />
            </span>
          </Tooltip>
        )}
        {/* The layer's own eye: pressed (and always shown) when it hides itself in the preview being shown; otherwise
            shown on the row being pointed at, focused, or the selection. A click shows it there again (on this size
            alone when only this size hides it), or hides it at every size. Like the row's other actions it is for the
            pointer: the row's menu (Shift+F10) has each of these for the keyboard. */}
        {/* Selected together with others, the eye is state only: their shared menu decides what happens to all of them. */}
        {eye && !vis.hiddenBy && !renaming && member && eye.pressed && (
          <Tooltip side="right" label={sentence(vis.note)}>
            <span className="layer-sizes here" aria-hidden="true">
              <SizesTag text={eyeTag ? sizesTag : ''} />
            </span>
          </Tooltip>
        )}
        {eye && !vis.hiddenBy && !renaming && !member && (
          <Tooltip side="right" label={eye.action} state={eye.pressed ? `${sentence(vis.note)}${alsoNote}` : undefined}>
            <button
              className={`icon-btn sm layer-eye${eye.pressed ? ' on' : ''}${eyeTag ? ' with-sizes' : ''}`}
              tabIndex={-1}
              aria-label={`Hide ${name}`}
              aria-pressed={eye.pressed}
              aria-description={eye.pressed ? `${sentence(vis.note)} ${eye.action}.${alsoNote}` : `${eye.action}.`}
              onClick={(e) => (
                e.stopPropagation(),
                applyVisibility(
                  owner,
                  n.id,
                  eyeAction(state, n, size).edits,
                  eye.action.replace(/^(Show|Hide)/, (verb) => `${verb} ${name} ${placeWords(state, owner)}`)
                )
              )}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {eyeTag ? <SizesTag text={sizesTag} /> : eye.pressed ? GLYPH.eyeOff : GLYPH.eye}
            </button>
          </Tooltip>
        )}
        {drop?.where === 'inside' && drop.label && !drop.refused && (
          <span className="layer-drop-tag" aria-hidden="true">
            {drop.label}
          </span>
        )}
        {drop?.refused && <DropReason why={drop.refused} />}
        <span className="actions" style={renaming ? { display: 'none' } : undefined}>
          <Tooltip
            side="right"
            label={member && picked && structure ? `Actions for ${groupCount(picked)}` : 'Layer options'}
            shortcut="rowOptions"
          >
            <button
              className="icon-btn sm"
              tabIndex={-1}
              {...trigger(triggerKey)}
              // One of several selected together: its menu is theirs.
              aria-label={member && picked && structure ? `Actions for ${groupCount(picked)}` : `${name} options`}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => (e.stopPropagation(), onMenu(e.currentTarget, ref, true, startRename))}
            >
              {GLYPH.more}
            </button>
          </Tooltip>
        </span>
      </div>
    </>
  );
}

/**
 * A part of a placed component, under its placement's "Parts" label: picked, it selects that part of the placement.
 * It reads only whether it is the part selected, so moving the selection elsewhere leaves it as it is.
 */
const PartRow = memo(PartRowBody);

function PartRowBody({
  rowKey,
  ends,
  dark,
  setsize,
  posinset,
  state,
  owner,
  tree,
  id,
  pid,
  name,
  path,
  inSlot,
  depth,
  onMenu
}: Placed & {
  state: ProjectState;
  owner: OwnerRef;
  tree: NodeTree;
  id: string;
  pid: string;
  name: string;
  path: string[];
  inSlot?: string;
  depth: number;
  onMenu: MenuFn;
}) {
  const hover = useRowHover();
  const trigger = useContext(MenuTriggers);
  const size = useStore((s) => scopeForWidth(s.viewport));
  const n = tree.nodes[id];
  const def = n?.kind === 'instance' ? state.components[n.definitionId] : undefined;
  const p = def?.parts[pid];
  const pref: ElementRef | null = p ? { owner, instancePath: [id], nodeId: p.nodeId, partId: pid } : null;
  const partKey = pref ? refKey(pref) : null;
  // Whether this is the part selected (a repeated item's path aside).
  const psel = useStore((s) => !!partKey && !!s.selection && selectionKeysOf(s.selection).bare === partKey);
  if (!n || !p || !pref) return null;
  const partNode = def?.tree?.nodes[p.nodeId];
  // The part picked in one item on the page stays that item's when its own row is chosen again.
  const picked = (): ElementRef => ({
    ...pref,
    ...(psel && getState().selection?.itemPath?.length ? { itemPath: getState().selection!.itemPath } : {})
  });
  // A part hidden in this preview by this placement's settings, or by the placement or a layer above it.
  const pvis = rowVisibility(state, tree, n, size, pid);
  // A part hidden at every size shows the closed eye alone, as a layer does; at some sizes, the eye and their names.
  const ptag = pvis.own.hiddenAt.length && pvis.own.hiddenAt.length < SCREEN_SIZES.length ? sizesTagText(pvis.own.hiddenAt) : '';
  const where = `Part of ${path.join(' › ')}`;
  // What selecting it does, beside a slot row's "Add here" (#6066).
  const does = 'Select it to style it';
  // Found by the words its placement gives it (#5235): shown after its name, as a layer's words are, so the match says why.
  const matches = useContext(FindMatches);
  const foundWords = matches?.has(rowKey) && n.kind === 'instance' ? partWords(state, n, pid).trim() : '';
  // The part's own style values (#4083), shared or one item's.
  const ownStyles = nodeOwnStyles(state, owner, n)
    .filter((e) => e.partId === pid)
    .flatMap((e) => e.rules);
  return (
    <div
      className={`list-item layer-row layer-part${psel ? ' selected' : ''}${psel && owner.kind === 'shell' ? ' shared' : ''}${pvis.hiddenHere || pvis.hiddenBy ? ' is-hidden' : ''}`}
      data-row={rowKey}
      data-primary={psel || undefined}
      data-name={p.label}
      aria-label={`${p.label}${foundWords ? ` ${foundWords}` : ''}, part of ${name}${ownStyles.length ? ', with style changes' : ''}${pvis.note ? `, ${pvis.note}` : ''}`}
      // Which side of a two-sided layout its placement is in, as the placement's own row says (#6066).
      aria-description={inSlot ? `In ${inSlot}.` : undefined}
      style={depthVar(depth)}
      role="treeitem"
      id={rowDomId(rowKey)}
      aria-selected={psel}
      aria-level={depth + 1}
      aria-setsize={setsize}
      aria-posinset={posinset}
      aria-keyshortcuts="Shift+F10"
      tabIndex={-1}
      onClick={(e) => {
        // A Shift or Cmd/Ctrl pick of a part says why it can't join layers selected, rather than replacing them.
        if (e.shiftKey || additive(e)) return void pickRow(e.shiftKey ? 'range' : 'toggle', { ...pref });
        showLayer(picked());
      }}
      onKeyDown={(e) => {
        // Back to its placement, which is selected.
        if (e.key === 'ArrowLeft')
          (e.preventDefault(), showLayer({ owner, instancePath: [], nodeId: id }), nav.reveal(layerKey(owner, id))?.focus());
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault();
          // Space toggles, as on any row: a selected part lets go; Enter selects it.
          if (e.key === ' ' && !psel) pickRow('toggle', { ...pref });
          else if (e.key === ' ') setState({ selection: null });
          else showLayer(picked());
        }
        if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu')
          (e.preventDefault(), onMenu((e.target as HTMLElement).closest<HTMLElement>('.actions button') ?? e.currentTarget, pref, false));
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        // Beside the sidebar like the row's ⋯, so a long menu keeps Delete in view.
        onMenu(e.currentTarget, pref, false);
      }}
      onMouseEnter={() => hover.enter(pref)}
      onMouseLeave={hover.leave}
    >
      <Guides depth={depth} ends={ends} dark={dark} />
      <span className="tree-spacer" />
      <span className="layer-kind part">{partNode ? kindIcon(partNode) : GLYPH.other}</span>
      {/* A part is styled, never filled: said beside the slot rows that are (#6066). */}
      <Tooltip side="right" label={p.label} state={`${where}. ${does}.`} offset={pastSidebar} clipped>
        <span
          className="grow ellipsis layer-name"
          data-peek={[foundWords ? `${p.label} ${foundWords}` : p.label, `${where}. ${does}.`, sentence(pvis.note)]
            .filter(Boolean)
            .join('\n')}
          data-explains=""
        >
          {p.label}
          {foundWords && <span className="layer-words"> {foundWords}</span>}
        </span>
      </Tooltip>
      {ownStyles.length > 0 && (
        <Tooltip side="right" label="Style changes" state={ownStylesWords(ownStyles)}>
          <span className="layer-flag layer-own-styles" data-own-styles="" role="img" aria-label="Style changes">
            <Paintbrush aria-hidden="true" />
          </span>
        </Tooltip>
      )}
      {pvis.own.hiddenAt.length > 0 && (
        <Tooltip side="right" label={sentence(`hidden ${sizesText(pvis.own.hiddenAt)}`)}>
          <span className={`layer-sizes${pvis.hiddenHere ? ' here' : ''}`} aria-hidden="true">
            <SizesTag text={ptag} />
          </span>
        </Tooltip>
      )}
      {pvis.hiddenBy && (
        <Tooltip
          side="right"
          label={`Select ${pvis.hiddenBy.target}`}
          state={sentence(`hidden on ${size} by ${pvis.hiddenBy.name}, which is hidden ${sizesText(pvis.hiddenBy.sizes)}`)}
        >
          <button
            className="icon-btn sm layer-eye layer-hider"
            tabIndex={-1}
            aria-label={`Select ${pvis.hiddenBy.target}: ${pvis.hiddenBy.name} hides this on ${size}`}
            onClick={(e) => (e.stopPropagation(), selectHider(owner, pvis.hiddenBy!))}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {GLYPH.hider}
          </button>
        </Tooltip>
      )}
      <span className="actions">
        <Tooltip side="right" label="Part options" shortcut="rowOptions">
          <button
            className="icon-btn sm"
            tabIndex={-1}
            {...trigger(`${owner.kind}:${owner.id}:${id}:${pid}`)}
            aria-label={`${p.label} options`}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => (e.stopPropagation(), onMenu(e.currentTarget, pref, false))}
          >
            {GLYPH.more}
          </button>
        </Tooltip>
      </span>
    </div>
  );
}

/** Why a slot row never joins layers picked together: it is not a layer. */
const SLOT_ALONE = 'A slot is picked on its own, not with layers.';

/** What a slot row's tooltip says of it (#6066): a place for content, and what picking it does, or has done. */
/** A part's or a slot's explanation stands past the sidebar's edge, as the keys' label does, so the row it explains (and
 *  its "Add here") stays in view beside it (#6066). */
const pastSidebar = (control: HTMLElement) => {
  const panel = control.closest('.side-panel')?.getBoundingClientRect();
  return panel ? Math.max(6, panel.right - control.getBoundingClientRect().right + 10) : 6;
};

const slotTip = (placementName: string, empty: boolean, picked: boolean) =>
  picked
    ? `Place for content in ${placementName}. What you add from Insert goes here`
    : `Place for content in ${placementName}. Pick it, then add from Insert${empty ? ' or drop layers here' : ''}`;

/**
 * A slot of a placed component, heading its content (in the same column, after the component's parts): its name, and
 * a quiet "Empty" while it holds nothing. Picking it makes it where Insert puts the next thing; nothing is selected
 * meanwhile, since a slot is not an element (see lib/slot-target). Layers dropped onto it go to its end, as one change
 * the slot's contract can refuse.
 */
const SlotRow = memo(SlotRowBody);

function SlotRowBody({
  rowKey,
  ends,
  dark,
  setsize,
  posinset,
  state,
  owner,
  tree,
  placementId,
  placementName,
  slot,
  label,
  ids,
  depth,
  dimmed,
  spaced,
  expandable,
  open,
  owns
}: Placed & {
  state: ProjectState;
  owner: OwnerRef;
  tree: NodeTree;
  placementId: string;
  placementName: string;
  slot: string;
  label: string;
  ids: string[];
  depth: number;
  dimmed?: boolean;
  spaced?: boolean;
  expandable: boolean;
  open: boolean;
  owns?: boolean;
}) {
  const target: SlotTarget = { owner, parentId: placementId, slot };
  const selected = useStore((s) => sameSlotTarget(s.slotTarget, target));
  // What is selected sits in this slot: its row is marked as the layers holding it are, so the side a card is on reads
  // from the tree as well as from its place (#6066).
  const containsSel = useStore((s) => {
    const sel = s.selection;
    if (!sel || sel.owner.kind !== owner.kind || sel.owner.id !== owner.id) return false;
    return slotHolds(tree, placementId, slot, sel.instancePath[0] ?? sel.nodeId);
  });
  const isOpen = open && expandable;
  // The pointer over the row shows the slot's region on the page, as over a layer's row its outline (#6066).
  useEffect(
    () => () => {
      if (sameSlotTarget(getOverlay().slotHover, target)) setOverlay({ slotHover: null });
    },
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );
  // A wrapper in the component's design that hides this slot's outlet in the preview hides what goes in it too.
  const size = useStore((s) => scopeForWidth(s.viewport));
  const placement = tree.nodes[placementId];
  const outlet = placement?.kind === 'instance' ? slotHiddenBy(state, tree, placement, slot, size) : null;
  const picked = useContext(Picked);
  // Nothing is dropped while finding (#4168).
  const finding = useContext(Finding);
  const rows = useContext(RowActions);
  // A drop aimed at the slot, refused (a tile from Insert the slot won't take, #4655) or not.
  // `end`: the page's end, after the section it is the last row of (see the layer row's insertAim).
  const [drop, setDrop] = useState<{ refused?: string; end?: boolean } | null>(null);
  const empty = ids.length === 0;
  // The moves a drop here makes (the dragged layers, in their order, to the end of the slot); null when it takes none.
  const dropMove = (): EditOperation[] | null => {
    if (!dragging || finding || dragging.owner.kind !== owner.kind || dragging.owner.id !== owner.id) return null;
    // Never into the component itself, or into one inside a layer being dragged.
    if (dragging.ids.some((m) => m === placementId || subtreeIds(tree, m).includes(placementId))) return null;
    // A locked placement (#2404), or one inside a locked layer, takes nothing.
    if (treeLocks(tree).locked.has(placementId)) return null;
    return placeOps(tree, owner, dragging.ids, { parentId: placementId, slot, before: null });
  };
  // A tile dragged from Insert over the slot (#4655) goes to its end, as the slot's contract and the canvas's rules
  // allow; shown on the row and on the page.
  const clearInsert = () => {
    setDrop((d) => (d ? null : d));
    rows.mark(rowKey, null);
  };
  const insertAim = (y: number, r: DOMRect, drag: TreeInsertDrag, end: boolean): TreeInsertAim | null => {
    rows.dwell(null);
    if (finding) return (clearInsert(), null);
    const at: InsertAt = { owner, parentId: placementId, slot, index: ids.length };
    const check = drag.place(at);
    // A section under the last row of the last section goes at the page's end; on the row's top half, into the slot.
    if (end && (y - r.top) / r.height >= 0.5 && drag.role === 'section') {
      const last: InsertAt = { owner, parentId: null, index: tree.rootIds.length };
      const lastCheck = drag.place(last);
      const refused = lastCheck.refused ?? undefined;
      setDrop((d) => (d?.end && d.refused === refused ? d : { end: true, ...(refused ? { refused } : {}) }));
      rows.mark(rowKey, { owner, parentId: null, before: null, own: drag.own, ...(refused ? { refused: true } : {}) });
      return aimOf(drag, last, lastCheck);
    }
    setDrop((d) => (d && !d.end && d.refused === (check.refused ?? undefined) ? d : check.refused ? { refused: check.refused } : {}));
    rows.mark(rowKey, {
      owner,
      parentId: placementId,
      slot,
      before: null,
      own: drag.own,
      ...(check.refused ? { refused: true } : {})
    });
    return aimOf(drag, at, check);
  };
  const overMove = (e: React.DragEvent<HTMLDivElement>) => {
    rows.dwell(null);
    const ops = dropMove();
    if (!ops || !dragging) {
      setDrop(null);
      rows.mark(rowKey, null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    // A slot the move doesn't fit (full, or not taking that kind) is shown so before the drop (see moveRefusal).
    const refused = moveRefusal(state, ops) ?? undefined;
    flushSync(() => setDrop((d) => (d && !d.end && d.refused === refused ? d : refused ? { refused } : {})));
    // The page shows where they land, at the slot's end (#4655).
    rows.mark(rowKey, {
      owner,
      parentId: placementId,
      slot,
      before: null,
      skip: dragging.ids,
      ...(refused ? { refused: true } : {})
    });
  };
  const aimRef = useRef<RowInsertAim | null>(null);
  useLayoutEffect(() => {
    aimRef.current = { aim: insertAim, clear: clearInsert };
  });
  useRowAim(rows, rowKey, aimRef);
  return (
    <div
      className={[
        'list-item',
        'layer-row',
        'layer-slot',
        spaced && 'spaced',
        selected && 'selected',
        containsSel && !selected && 'contains-sel',
        empty && 'is-empty',
        (dimmed || outlet) && 'is-hidden',
        drop && !drop.end && 'drop-inside',
        drop?.end && 'drop-after',
        drop?.refused && 'drop-refused'
      ]
        .filter(Boolean)
        .join(' ')}
      data-row={rowKey}
      data-slot={slot}
      data-placement={placementId}
      data-owner={`${owner.kind}:${owner.id}`}
      data-primary={selected || undefined}
      data-name={label}
      aria-label={`${label}, place for content in ${placementName}, ${empty ? 'empty' : `${ids.length} ${ids.length === 1 ? 'layer' : 'layers'}`}${outlet ? `, hidden on ${size} by ${outlet.name}` : ''}`}
      // Picked, it is where Insert adds: said to assistive tech as the canvas's tab and the Inspector say it.
      aria-description={
        selected ? 'Adding here: what you add from Insert goes here.' : 'Pick it, then add from Insert to put content here.'
      }
      style={drop?.end ? ({ ...depthVar(depth), '--drop-depth': 0 } as React.CSSProperties) : depthVar(depth)}
      role="treeitem"
      id={rowDomId(rowKey)}
      aria-selected={selected}
      aria-level={depth + 1}
      aria-setsize={setsize}
      aria-posinset={posinset}
      aria-expanded={expandable ? isOpen : undefined}
      aria-owns={owns ? `${rowDomId(rowKey)}-group` : undefined}
      tabIndex={-1}
      onClick={(e) => {
        if (e.shiftKey || additive(e)) return void refuse(SLOT_ALONE);
        selectSlot({ ...target });
      }}
      onMouseEnter={() => setOverlay({ slotHover: { ...target } })}
      onMouseLeave={() => {
        if (sameSlotTarget(getOverlay().slotHover, target)) setOverlay({ slotHover: null });
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget && (e.target as HTMLElement).tagName !== 'BUTTON') return;
        const row = e.currentTarget;
        // Open, then into the first layer it holds, as a layer's branch.
        if (e.key === 'ArrowRight' && expandable) {
          e.preventDefault();
          if (!isOpen) (rows.setOpen(rowKey, true), row.focus());
          else {
            const next = nav.items()[itemIndex(rowKey) + 1];
            const child = next && next.depth > depth ? nav.reveal(next.key) : null;
            if (child) (child.focus(), child.click());
          }
        }
        // Closed (a slot holding the selection is picked in its place, as a layer's branch takes it), or back to its
        // component, as from any layer in it.
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (isOpen) {
            if (containsSel) selectSlot({ ...target });
            rows.setOpen(rowKey, false);
            row.focus();
          } else {
            const up = nav.reveal(layerKey(owner, placementId));
            up?.focus();
            up?.click();
          }
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          // Space lets a picked slot go, as on any row; Enter picks it.
          if (e.key === ' ' && selected) setState({ slotTarget: null });
          else selectSlot({ ...target });
        }
      }}
      // On dragenter too, as a layer row (#4167).
      onDragEnter={overMove}
      onDragOver={overMove}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDrop(null);
        rows.mark(rowKey, null);
      }}
      onDrop={(e) => {
        // Only a layer's own move is this slot's to take: a folder from the desktop goes to the window (#4563).
        if (!dragging) return;
        e.preventDefault();
        const d = dragging;
        const ops = dropMove();
        setDrop(null);
        rows.ended();
        dragging = null;
        if (!d || !ops) return;
        const what =
          d.ids.length > 1 && picked
            ? groupCount(picked)
            : tree.nodes[d.nodeId]
              ? layerLabel(state, tree, tree.nodes[d.nodeId], designOf(state, owner)).label
              : 'Layer';
        void applyOps(ops, `Move ${what} ${placeWords(state, owner)}`).then(
          (r) => r && say(`Moved ${what} to the end of ${label} in ${placementName}`)
        );
      }}
    >
      <Guides depth={depth} ends={ends} dark={dark} />
      {expandable ? (
        <Tooltip label={isOpen ? 'Collapse' : 'Expand'} side="right">
          <button
            className={`tree-toggle${isOpen ? ' open' : ''}`}
            tabIndex={-1}
            aria-hidden="true"
            onDoubleClick={(e) => e.stopPropagation()}
            // Opening or closing it leaves focus, and the slot picked for Insert, where they were.
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              // Closing it on the selection picks the slot instead, and focus, if it was in the tree, comes to its row
              // before the row it was on goes, as a layer's branch does; so does focus on a row inside it alone (moved
              // there with Cmd/Ctrl+arrows), which would otherwise land on whatever row takes that one's place.
              if (isOpen && (containsSel || rows.holdsFocus(rowKey))) {
                if (containsSel) selectSlot({ ...target });
                const row = e.currentTarget.closest<HTMLElement>('[role="treeitem"]');
                if (row?.closest('[role="tree"]')?.contains(document.activeElement)) row.focus();
              }
              rows.setOpen(rowKey, !isOpen);
            }}
          >
            {GLYPH.open}
          </button>
        </Tooltip>
      ) : (
        <span className="tree-spacer" />
      )}
      <span className="layer-kind slot">
        <SquareDashed />
      </span>
      <Tooltip side="right" label={label} state={`${slotTip(placementName, empty, selected)}.`} offset={pastSidebar} clipped>
        <span className="grow ellipsis layer-name" data-peek={`${label}\n${slotTip(placementName, empty, selected)}.`} data-explains="">
          {label}
        </span>
      </Tooltip>
      {/* Picked, it says Insert adds there; pointed at or focused, that picking it would; otherwise, while it holds
          nothing, that it is empty. Hidden, not removed: it may be what the drag is over, and a release on it must still
          reach the row (#4167). */}
      {selected ? (
        <span className="layer-slot-note" hidden={!!drop}>
          Adding here
        </span>
      ) : (
        <>
          <span className="layer-slot-note hint" hidden={!!drop}>
            Add here
          </span>
          {empty && (
            <span className="layer-slot-empty" hidden={!!drop}>
              Empty
            </span>
          )}
        </>
      )}
      {drop?.refused && <DropReason why={drop.refused} />}
    </div>
  );
}

/**
 * Heads a component's parts, and the content placed in its slot when a branch shows both; or says once why a branch is
 * hidden (`hiddenTip`, with an eye).
 */
const SubLabel = memo(function SubLabel({
  rowKey,
  depth,
  ends,
  dark,
  label,
  hiddenTip
}: {
  rowKey: string;
  depth: number;
  ends: number;
  dark: number;
  label: string;
  hiddenTip?: string;
}) {
  return (
    <Tooltip side="right" label={hiddenTip} clipped={!hiddenTip}>
      <div className={`layers-sublabel${hiddenTip ? ' with-icon' : ''}`} data-row={rowKey} aria-hidden="true" style={depthVar(depth)}>
        <Guides depth={depth} ends={ends} dark={dark} />
        {hiddenTip && <EyeOff />}
        <span className="ellipsis">{label}</span>
      </div>
    </Tooltip>
  );
});
