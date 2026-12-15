/*
 * Layers' tree as one flat list of rows (#3889), in the order the panel shows them: each open branch's sub-labels,
 * parts, slots and children follow its row. The panel draws only the rows in and near its view, so everything a row
 * needs to be placed (its depth, its place among its siblings, the guides it carries) is worked out here, for every
 * row, from the project and the branches open.
 */
import type { ElementRef, GraphNode, InstanceNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { childLists, displayName, findParent } from '@engine/tree';
import { layerSlots } from './layer-drop';
import { hiddenAncestor, layerLabel, nodesHolding, partWords, rowVisibility, wordsOf, type Size } from '@shared/layers';
import { renderedContent } from '@generator/checks';
import { showsPart } from '@shared/page-shell';
import { fold } from '@shared/fold';
import { collectionLanguage, pageLanguage, siteLanguage } from '@shared/languages';
import { shownShellRoots } from '@shared/shell-languages';
import type { TemplateMode } from '@shared/template-view';

/** The sizes something is hidden at, for a tag beside an eye: "Phone", "Tablet, Desktop". */
export const sizesTagText = (sizes: Size[]) => sizes.map((z) => z[0].toUpperCase() + z.slice(1)).join(', ');

/** Which of its lists Layers shows in a section of its own. */
export type LayerListKey = 'component' | 'header' | 'layout' | 'page' | 'footer';

/**
 * One of the lists of layers Layers shows, in its order. `tree` is null for a code component, whose markup is its code;
 * `ids` is empty for a page or layout with nothing on it yet. `path` names what the list sits in, for the rows' tooltips.
 */
export interface LayerList {
  key: LayerListKey;
  owner: OwnerRef;
  tree: NodeTree | null;
  ids: string[];
  path: string[];
}

const HEADER: OwnerRef = { kind: 'shell', id: 'header' };
const FOOTER: OwnerRef = { kind: 'shell', id: 'footer' };
// Kept the same arrays, so the rows given them are left as they are.
const TOP: string[] = [];
const IN_HEADER = ['Shared header'];
const IN_FOOTER = ['Shared footer'];

/**
 * The lists Layers shows, in its order: a component's own tree while it is edited everywhere (`defOwner`), a
 * collection's layout between the shared header and footer its entries show, or the page's content between the header
 * and footer it shows. The canvas steps through the same lists (lib/canvas-steps).
 */
export function layerLists(
  st: ProjectState,
  pageId: string,
  pageOwner: OwnerRef,
  defOwner: OwnerRef | null,
  templateMode: TemplateMode | null,
  layoutOwner: OwnerRef | null
): LayerList[] {
  if (defOwner) {
    const tree = st.components[defOwner.id]?.tree ?? null;
    return [{ key: 'component', owner: defOwner, tree, ids: tree?.rootIds ?? [], path: TOP }];
  }
  const site = siteLanguage(st.site);
  const header = (language: string): LayerList => ({
    key: 'header',
    owner: HEADER,
    tree: st.site.shell.header,
    ids: shownShellRoots(st.site.shell.header, language, site),
    path: IN_HEADER
  });
  const footer = (language: string): LayerList => ({
    key: 'footer',
    owner: FOOTER,
    tree: st.site.shell.footer,
    ids: shownShellRoots(st.site.shell.footer, language, site),
    path: IN_FOOTER
  });
  // A collection's layout being edited: its layers, between the shared header and footer every entry shows.
  const settings =
    templateMode && Object.hasOwn(st.collections, templateMode.collectionId)
      ? st.collections[templateMode.collectionId].settings
      : undefined;
  const layoutTree = templateMode ? (templateMode.archive ? settings?.archiveTemplate : settings?.template) : undefined;
  if (templateMode && layoutTree && layoutOwner) {
    // A collection's pages show the header and footer its language picks (#2126).
    const language = settings ? collectionLanguage(st, settings) : site;
    return [
      header(language),
      { key: 'layout', owner: layoutOwner, tree: layoutTree, ids: layoutTree.rootIds, path: TOP },
      footer(language)
    ];
  }
  // A ready-made index has no layout tree. Never step through the page hidden behind it on the canvas.
  if (templateMode?.asPage) return [];
  const page = st.pages[pageId];
  const language = pageLanguage(st.site, page);
  return [
    ...(showsPart(page, 'header') ? [header(language)] : []),
    { key: 'page', owner: pageOwner, tree: page, ids: page.rootIds, path: TOP },
    ...(showsPart(page, 'footer') ? [footer(language)] : [])
  ];
}

interface RowBase {
  /** Unique in the panel, and the same while the row is the same one. */
  key: string;
  /** 0 for a section's top-level layers. */
  depth: number;
  /** The keys of the layers this row sits inside, outermost first (one array for every row of a branch). */
  anc: readonly string[];
  /** Its guides (one per enclosing branch, levels 0 to depth - 1) from this level on end at this row. */
  ends: number;
}

/** A row that is a tree item: one of a branch's set of items, with its place in that set. */
interface ItemBase extends RowBase {
  owner: OwnerRef;
  tree: NodeTree;
  setsize: number;
  posinset: number;
}

export interface LayerItem extends ItemBase {
  kind: 'layer';
  id: string;
  /** Names of the layers above it, for its full-path tooltip. */
  path: string[];
  parentId?: string;
  /** In a component with more than one slot, the slot holding it. */
  inSlot?: string;
  expandable: boolean;
  open: boolean;
}

export interface PartItem extends ItemBase {
  kind: 'part';
  /** The placement the part is of, and its name. */
  id: string;
  pid: string;
  name: string;
  /** The names down to the placement, itself included. */
  path: string[];
  /** In a component with more than one slot, the slot holding its placement: said as the placement's row says it. */
  inSlot?: string;
}

export interface SlotItem extends ItemBase {
  kind: 'slot';
  /** The placement the slot is of, and its name. */
  id: string;
  name: string;
  slot: string;
  label: string;
  ids: string[];
  dimmed: boolean;
  /** A little apart from the row before it in the same branch (not a sub-label). */
  spaced: boolean;
  /** Its height class: the space above makes a spaced slot taller than another. */
  size: 'slot' | 'slot-spaced';
  /** It holds layers (while finding, matches), listed inside it one level in while it is open. */
  expandable: boolean;
  open: boolean;
}

export interface LabelRow extends RowBase {
  kind: 'label';
  label: string;
  /** "Hidden by …": an eye, and its own tooltip. */
  hiddenTip?: string;
}

export type ItemRow = LayerItem | PartItem | SlotItem;
export type LayerRowItem = ItemRow | LabelRow;

export const isItem = (r: LayerRowItem): r is ItemRow => r.kind !== 'label';

/** The key of a layer's row, which is also what its open branch is remembered by. */
export const layerKey = (owner: OwnerRef, id: string) => `${owner.kind}:${owner.id}:${id}`;
export const partKey = (owner: OwnerRef, id: string, pid: string) => `${layerKey(owner, id)}:part:${pid}`;
export const slotKey = (owner: OwnerRef, id: string, slot: string) => `${layerKey(owner, id)}:slot:${slot}`;
/** Whether a row key is a slot's: a slot's branch is open unless closed by hand, a layer's closed unless opened. */
export const isSlotKey = (key: string) => key.includes(':slot:');

/** The slots of placements a node sits in, outermost or not, as their rows' keys: each slot row holding it. */
function slotsHolding(owner: OwnerRef, tree: NodeTree, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let at: string | null = id; at && !seen.has(at);) {
    seen.add(at);
    const up = findParent(tree, at);
    if (up?.parentId && up.slot !== undefined && tree.nodes[up.parentId]?.kind === 'instance')
      out.push(slotKey(owner, up.parentId, up.slot));
    at = up?.parentId ?? null;
  }
  return out;
}

/** Whether a node of `tree` sits in a slot of a placement there, however deep: what that slot's row holds. */
export function slotHolds(tree: NodeTree, placementId: string, slot: string, id: string): boolean {
  const seen = new Set<string>();
  for (let at: string | null = id; at && !seen.has(at);) {
    seen.add(at);
    const up = findParent(tree, at);
    if (up?.parentId === placementId) return up.slot === slot;
    at = up?.parentId ?? null;
  }
  return false;
}

/**
 * The rows holding the selection (or the slot picked for Insert), open whatever was opened or closed by hand: a part's
 * placement, every container around the layer selected, and every slot it sits in.
 */
export function holdingKeys(
  state: ProjectState,
  owners: ReadonlyArray<{ owner: OwnerRef; tree: NodeTree }>,
  sel: ElementRef | null,
  slotTarget: { owner: OwnerRef; parentId: string } | null
): string[] {
  const out: string[] = [];
  for (const { owner, tree } of owners) {
    const anchor = sel && sel.owner.kind === owner.kind && sel.owner.id === owner.id ? (sel.instancePath[0] ?? sel.nodeId) : null;
    if (anchor && tree.nodes[anchor]) {
      if (sel!.instancePath.length) out.push(layerKey(owner, anchor));
      for (const id of nodesHolding(tree, anchor)) out.push(layerKey(owner, id));
      out.push(...slotsHolding(owner, tree, anchor));
    }
    const slotAt = slotTarget && slotTarget.owner.kind === owner.kind && slotTarget.owner.id === owner.id ? slotTarget.parentId : null;
    if (slotAt && tree.nodes[slotAt]) {
      out.push(layerKey(owner, slotAt));
      for (const id of nodesHolding(tree, slotAt)) out.push(layerKey(owner, id));
      out.push(...slotsHolding(owner, tree, slotAt));
    }
  }
  return [...new Set(out)].sort();
}

/** Arrays of names, kept the same while they say the same, so a row given one again is left as it is. */
export type PathCache = Map<string, string[]>;

export interface FlattenInput {
  state: ProjectState;
  owner: OwnerRef;
  tree: NodeTree;
  ids: string[];
  /** Names above the list, for the full-path tooltip. */
  path: string[];
  /** Whether a layer's branch is open (by hand, or because it holds the selection). */
  isOpen: (key: string) => boolean;
  /** Whether a slot's branch is open: unless closed by hand (or while finding, as the find opens it). Open by default. */
  isSlotOpen?: (key: string) => boolean;
  size: Size;
  /** Paths made by the last flattening, reused; and the ones made now, for the next. */
  paths?: { last: PathCache; next: PathCache };
  /** While finding (#4168): only these rows are listed, and only the layers holding a match open. */
  find?: Pick<LayerFind, 'keep' | 'holders'>;
}

/** A section's rows (a page's content, the shared header…), every open branch's included. */
export function flattenLayers({ state, owner, tree, ids, path, isOpen, isSlotOpen, size, paths, find }: FlattenInput): LayerRowItem[] {
  // While finding, a slot opens onto the matches it holds, as a layer does.
  const slotOpen = isSlotOpen ?? (find ? isOpen : () => true);
  const out: LayerRowItem[] = [];
  const intern = (p: string[]): string[] => {
    if (!paths) return p;
    const k = p.join('\u0000');
    const known = paths.next.get(k) ?? paths.last.get(k) ?? p;
    paths.next.set(k, known);
    return known;
  };
  const ownerDef = owner.kind === 'component' ? state.components[owner.id] : undefined;
  const defRoot = owner.kind === 'component' ? ownerDef?.tree?.rootIds[0] : undefined;
  const anc0: string[] = [];

  /** The rows of one layer, and of its branch while open, at the end of `into`. */
  const layer = (
    id: string,
    depth: number,
    at: string[],
    anc: readonly string[],
    into: LayerRowItem[],
    parentId?: string,
    inSlot?: string
  ): LayerItem | null => {
    const n = tree.nodes[id];
    if (!n) return null;
    const key = layerKey(owner, id);
    if (find && !find.keep.has(key)) return null;
    const def = n.kind === 'instance' ? state.components[n.definitionId] : undefined;
    const parts = def ? Object.entries(def.parts).filter(([pid, p]) => pid !== 'root' && !!p) : [];
    // Slot content, per slot in the definition's order, each slot the component shows listed even while empty (an
    // element has one unnamed list).
    const slotLists: Array<{ slot?: string; label?: string; ids: string[]; shown?: boolean }> =
      n.kind === 'instance' ? layerSlots(state, n) : childLists(n);
    const childCount = slotLists.reduce((c, l) => c + l.ids.length, 0);
    // An empty slot is a row of its own, except in a shared header or footer, where it opens nothing.
    // While finding, a layer opens only onto the matches it holds.
    const expandable = find
      ? find.holders.has(key)
      : parts.length > 0 || childCount > 0 || (owner.kind !== 'shell' && slotLists.some((l) => l.shown));
    const open = expandable && isOpen(key);
    const row: LayerItem = {
      kind: 'layer',
      key,
      depth,
      anc,
      ends: 0,
      owner,
      tree,
      setsize: 0,
      posinset: 0,
      id,
      path: at,
      parentId,
      inSlot,
      expandable,
      open
    };
    into.push(row);
    if (open) branch(n, row, into);
    return row;
  };

  /** What an open layer holds, as the rows after it: in the order the panel has always shown them. */
  const branch = (n: GraphNode, row: LayerItem, into: LayerRowItem[]) => {
    const { id, depth, path: at } = row;
    const d = depth + 1;
    const anc = [...row.anc, row.key];
    const name = id === defRoot ? (ownerDef?.name ?? displayName(state, n)) : layerLabel(state, tree, n, ownerDef).label;
    const childPath = intern([...at, name]);
    const vis = rowVisibility(state, tree, n, size);
    const hidden = vis.hiddenHere;
    const def = n.kind === 'instance' ? state.components[n.definitionId] : undefined;
    const parts = def ? Object.entries(def.parts).filter(([pid, p]) => pid !== 'root' && !!p) : [];
    const slotLists: Array<{ slot?: string; label?: string; ids: string[]; shown?: boolean }> =
      n.kind === 'instance' ? layerSlots(state, n) : childLists(n);
    // The branch's own items (not what their branches hold): they are one set, numbered in order.
    const items: ItemRow[] = [];
    // The kind of the last row put straight into this branch, for the space a slot row keeps above it.
    let last: 'label' | 'row' | null = null;
    // Keyed by what it heads, not its text: two slots can each say "Hidden by Wrapper".
    const label = (what: string, text: string, hiddenTip?: string) => {
      // A find lists the matches and the layers holding them, nothing that only heads what it leaves out.
      if (find) return;
      into.push({
        kind: 'label',
        key: `${row.key}:label:${what}`,
        depth: d,
        anc,
        ends: 0,
        label: text,
        ...(hiddenTip ? { hiddenTip } : {})
      });
      last = 'label';
    };
    // Everything in this branch is hidden here because this layer is: said once, at its top.
    if (hidden && !vis.hiddenBy)
      label(
        'hidden',
        `Hidden by ${name}`,
        vis.own.hiddenAt.length === 3 ? `Hidden at every size by ${name}` : `Hidden on ${size} by ${name}`
      );
    if (parts.length) label('parts', 'Parts');
    for (const [pid] of parts) {
      if (find && !find.keep.has(partKey(row.owner, id, pid))) continue;
      const item: PartItem = {
        kind: 'part',
        key: partKey(row.owner, id, pid),
        depth: d,
        anc,
        ends: 0,
        owner: row.owner,
        tree,
        setsize: 0,
        posinset: 0,
        id,
        pid,
        name,
        path: childPath,
        ...(row.inSlot ? { inSlot: row.inSlot } : {})
      };
      into.push(item);
      items.push(item);
      last = 'row';
    }
    for (const [li, l] of slotLists.entries()) {
      const list = l.slot ?? String(li);
      // Each slot the component shows heads its content, empty or not: a row to pick for Insert and to drop layers onto
      // (not in a shared header or footer, which Insert does not fill), and the branch its layers are listed in, one
      // level in, so what a slot holds reads as inside it rather than beside it (#6066). A slot its design no longer
      // shows still heads what it holds, which is never seen, as a sub-label.
      let slotRow: SlotItem | null = null;
      if (n.kind === 'instance' && l.slot && l.label) {
        if (l.shown && row.owner.kind !== 'shell') {
          const key = slotKey(row.owner, id, l.slot);
          // While finding, a slot is listed as a match or as holding one, as a layer is.
          if (!find || find.keep.has(key)) {
            const expandable = find ? find.holders.has(key) : l.ids.length > 0;
            slotRow = {
              kind: 'slot',
              key,
              depth: d,
              anc,
              ends: 0,
              owner: row.owner,
              tree,
              setsize: 0,
              posinset: 0,
              id,
              name,
              slot: l.slot,
              label: l.label,
              ids: l.ids,
              dimmed: hidden || !!vis.hiddenBy,
              spaced: last === 'row',
              size: last === 'row' ? 'slot-spaced' : 'slot',
              expandable,
              open: expandable && slotOpen(key)
            };
            into.push(slotRow);
            items.push(slotRow);
            last = 'row';
          } else continue;
          // A closed slot lists nothing inside it.
          if (!slotRow.open) continue;
        } else label(`slot:${list}`, l.shown ? (l.ids.length ? l.label : `${l.label} (empty)`) : `${l.label} (not in the design)`);
      } else if ((parts.length > 0 || slotLists.length > 1) && l.label) label(`slot:${list}`, l.label);
      // Inside the slot's row, its layers are their own set, one level in.
      const inside = slotRow ? { d: d + 1, anc: [...anc, slotRow.key], items: [] as ItemRow[] } : { d, anc, items };
      // Slot content hidden by a part of this component (a wrapper with no row of its own here), asked of the layers
      // above its first layer, so a first layer that also hides itself still finds the part.
      const first = !hidden && l.ids[0] ? tree.nodes[l.ids[0]] : undefined;
      const by = first ? hiddenAncestor(state, tree, first.id, size) : undefined;
      if (by?.part && by.id === id) {
        if (slotRow && !find)
          into.push({
            kind: 'label',
            key: `${row.key}:label:hidden:${list}`,
            depth: inside.d,
            anc: inside.anc,
            ends: 0,
            label: `Hidden by ${by.name}`,
            hiddenTip: `Hidden on ${size} by ${by.name}`
          });
        else if (!slotRow) label(`hidden:${list}`, `Hidden by ${by.name}`, `Hidden on ${size} by ${by.name}`);
      }
      const childAt = l.slot && l.label && n.kind === 'instance' ? intern([...childPath, l.label]) : childPath;
      for (const cid of l.ids) {
        const child = layer(
          cid,
          inside.d,
          childAt,
          inside.anc,
          into,
          id,
          n.kind === 'instance' && slotLists.length > 1 ? l.label : undefined
        );
        if (child) {
          inside.items.push(child);
          last = 'row';
        }
      }
      if (slotRow) inside.items.forEach((it, i) => ((it.setsize = inside.items.length), (it.posinset = i + 1)));
    }
    items.forEach((it, i) => ((it.setsize = items.length), (it.posinset = i + 1)));
  };

  const top: LayerItem[] = [];
  for (const id of ids) {
    const row = layer(id, 0, path, anc0, out);
    if (row) top.push(row);
  }
  top.forEach((it, i) => ((it.setsize = top.length), (it.posinset = i + 1)));
  // Where each row's guides end: a branch's guide stops at the last row inside it.
  for (let i = 0; i < out.length; i++) out[i].ends = Math.min(out[i].depth, out[i + 1]?.depth ?? 0);
  return out;
}

/** What a find needs (#4168): the rows that match, and every row it lists (the matches and the layers holding them). */
interface LayerFind {
  /** The rows whose label has every word found. */
  matches: ReadonlySet<string>;
  /** The matches and the layers holding them: everything the find lists. */
  keep: ReadonlySet<string>;
  /** The layers holding a match, which the find opens. */
  holders: ReadonlySet<string>;
  /** The first match, in the tree's order. */
  first: string | null;
}

/** The words of a query, as a find compares them. */
const findWords = (query: string) => fold(query).split(/\s+/).filter(Boolean);

/**
 * What a row is found by: a layer's own name, its type and the words it shows (all of them, not only the excerpt its
 * row has room for; a placement's other words are findLayers'); a part's name and the words the placement gives it (#5235); a slot's name.
 */
function rowFindText(state: ProjectState, r: ItemRow): string {
  if (r.kind === 'slot') return r.label;
  const n = r.tree.nodes[r.id];
  if (!n) return '';
  if (r.kind === 'part') return n.kind === 'instance' ? partFindText(state, n, r.pid) : '';
  const ownerDef = r.owner.kind === 'component' ? state.components[r.owner.id] : undefined;
  // The component being edited is its root's name; a layer's own name. Its type and words are found either way: a
  // named layer's are what it would show unnamed (a section renamed "Intro" is still found by its component and heading).
  const own = ownerDef?.tree?.rootIds[0] === r.id ? (ownerDef.name ?? '') : (n.name ?? '');
  const shown = layerLabel(state, r.tree, n.name ? ({ ...n, name: undefined } as GraphNode) : n, ownerDef);
  return [own, shown.full].join(' ');
}

/** What a part's row is found by: its name and the words the placement gives it. */
const partFindText = (state: ProjectState, n: InstanceNode, pid: string) =>
  [state.components[n.definitionId]?.parts[pid]?.label ?? '', partWords(state, n, pid)].join(' ');

/** Kept per copy of the project: a find runs on every keystroke, and a large table takes a while to read. */
const shownByState = new WeakMap<ProjectState, WeakMap<NodeTree, ReadonlyMap<string, string>>>();

/**
 * Per placement in a tree, every word it shows (#6062), its own and the defaults it keeps, folded, from the fields Find
 * and replace reads: what a design says outside any part is on no other row. Slot content is its own layers', not the
 * placement's. A list of entries is read once, without any entries, for the words its placements say themselves.
 */
function shownWords(state: ProjectState, tree: NodeTree): ReadonlyMap<string, string> {
  let trees = shownByState.get(state);
  if (!trees) shownByState.set(state, (trees = new WeakMap()));
  let byId = trees.get(tree);
  if (byId) return byId;
  const words = new Map<string, string[]>();
  for (const c of renderedContent(state, tree, { loopsOnce: true })) {
    if (c.kind !== 'text') continue;
    const list = words.get(c.nodeId);
    if (list) list.push(wordsOf(c.value));
    else words.set(c.nodeId, [wordsOf(c.value)]);
  }
  trees.set(tree, (byId = new Map([...words].map(([id, list]) => [id, fold(list.join(' '))]))));
  return byId;
}

/** Every row a find searches: each layer, part and slot of the lists, closed branches included. */
function* searchedRows(
  state: ProjectState,
  lists: ReadonlyArray<Pick<FlattenInput, 'owner' | 'tree' | 'ids' | 'path'>>,
  size: Size
): Generator<ItemRow> {
  for (const list of lists) for (const r of flattenLayers({ state, ...list, isOpen: () => true, size })) if (isItem(r)) yield r;
}

/**
 * Find among every layer of the lists shown, closed branches included (#4168): each row whose text has every word of
 * the query, and the layers holding them. Null when the query has no words.
 */
export function findLayers(
  state: ProjectState,
  lists: ReadonlyArray<Pick<FlattenInput, 'owner' | 'tree' | 'ids' | 'path'>>,
  query: string,
  size: Size
): LayerFind | null {
  const words = findWords(query);
  if (!words.length) return null;
  const matches = new Set<string>();
  const keep = new Set<string>();
  const holders = new Set<string>();
  let first: string | null = null;
  const has = (text: string, also = '') => {
    const hay = fold(text);
    return words.every((w) => hay.includes(w) || also.includes(w));
  };
  const placementShows = (r: ItemRow, own: string) => {
    const n = r.tree.nodes[r.id];
    if (r.kind !== 'layer' || n?.kind !== 'instance') return false;
    // Words one of its parts has are found on that part's row (#5235); a part's name alone says nothing of them.
    const onPart = (pid: string) => {
      const said = fold(partWords(state, n, pid));
      return words.some((w) => said.includes(w)) && has(partFindText(state, n, pid));
    };
    if (Object.keys(state.components[n.definitionId]?.parts ?? {}).some((pid) => pid !== 'root' && onPart(pid))) return false;
    return has(own, shownWords(state, r.tree).get(r.id));
  };
  for (const r of searchedRows(state, lists, size)) {
    const own = rowFindText(state, r);
    if (!has(own) && !placementShows(r, own)) continue;
    first ??= r.key;
    matches.add(r.key);
    keep.add(r.key);
    for (const a of r.anc) (keep.add(a), holders.add(a));
  }
  return { matches, keep, holders, first };
}

/** Every layer of the lists that has something to open: what Expand all opens. */
export function expandableKeys(
  state: ProjectState,
  lists: ReadonlyArray<Pick<FlattenInput, 'owner' | 'tree' | 'ids' | 'path'>>,
  size: Size
): string[] {
  return lists.flatMap((list) =>
    flattenLayers({ state, ...list, isOpen: () => true, size }).flatMap((r) => (r.kind === 'layer' && r.expandable ? [r.key] : []))
  );
}

/** How many rows a find searches (#5235): every layer, part and slot of the lists, closed branches included. */
export function countLayers(
  state: ProjectState,
  lists: ReadonlyArray<Pick<FlattenInput, 'owner' | 'tree' | 'ids' | 'path'>>,
  size: Size
): number {
  let n = 0;
  for (const _ of searchedRows(state, lists, size)) n++;
  return n;
}

/** The row's parent row (its layer's row, for a part or a slot too), or null at the top of its section. */
export const parentKeyOf = (r: LayerRowItem): string | null => r.anc[r.anc.length - 1] ?? null;

/** A row's element ID, from its key (which holds colons and IDs of any shape): what an open layer's group of rows names
 *  for assistive tech (see ownedRows). */
export const rowDomId = (key: string) => `layer-row-${key.replace(/[^A-Za-z0-9-]/g, (c) => `_${c.codePointAt(0)!.toString(16)}_`)}`;

/**
 * The tree items each open layer holds, by its key: its parts, slots and layers, the set its rows are numbered in. The
 * rows are drawn as siblings (and only those near the view at all), so the layer owns a group of them by ID instead
 * (APG tree view). A sub-label is no tree item, and a row whose layer is not listed (a find leaves it out) stays where
 * it is.
 */
export function ownedRows(lists: Iterable<readonly LayerRowItem[]>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const rows of lists) {
    const items = new Set(rows.filter(isItem).map((r) => r.key));
    for (const r of rows) {
      const parent = parentKeyOf(r);
      if (!isItem(r) || !parent || !items.has(parent)) continue;
      const list = out.get(parent);
      if (list) list.push(r.key);
      else out.set(parent, [r.key]);
    }
  }
  return out;
}

/** Every key a closing branch hides: the rows after it that are deeper than it. */
export function insideKeys(rows: readonly LayerRowItem[], key: string): string[] {
  const at = rows.findIndex((r) => r.key === key);
  if (at < 0) return [];
  const out: string[] = [];
  for (let i = at + 1; i < rows.length && rows[i].depth > rows[at].depth; i++) out.push(rows[i].key);
  return out;
}
