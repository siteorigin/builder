/**
 * An element inserted or duplicated, shown on the canvas the moment it is asked for (#4593) rather than once its save
 * has been generated, written and taken by the page. The page's bridge (src/runtime/bridge/stand-ins.js) puts a stand-in
 * where the page will render the new element: one built like it for an element inserted (a Heading, a Button, an empty
 * Stack), a copy of what the page shows for an element duplicated or for a component placed beside an identical one,
 * or, for anything else, nothing at first and a quiet bar marking its place if it takes a while. The stand-in goes as
 * the page renders the element itself. An editing aid only: the change is saved exactly as before, and nothing of it
 * reaches the website. Plain functions, tested without a renderer.
 */
import { applyOperations } from '@pipeline/apply';
import { elementKind, findParent, isEmptyLayout } from '@engine/tree';
import { descOf, treeFor, type BridgeDesc } from '@shared/model';
import type { ApplyResult, EditOperation } from '@shared/ops';
import { richTextToPlain } from '@shared/richtext';
import { isBinding, type ElementRef, type GraphNode, type NodeTree, type OwnerRef, type ProjectState } from '@shared/types';

/** An element the page builds as a stand-in: its tag and classes as the site renders it, its text, its own elements. */
export interface StandInEl {
  tag: string;
  /** Where the page will find the element once saved, which the stand-in carries meanwhile. */
  desc?: { ctx: string; node: string };
  cls?: string[];
  attrs?: Record<string, string>;
  text?: string;
  /** The picture an image placeholder shows (`image`), or an icon's box (`icon`, in place of the tag). */
  glyph?: 'image' | 'icon';
  children?: StandInEl[];
}

/** One new element of a change, and how the page shows it until it renders it (the bridge's `standIn` entries). */
export interface StandInEntry {
  /** The new element as the page will find it once saved. */
  desc: BridgeDesc;
  /** The list it lands in as it reads once saved, each element as the page finds it, the new one at `at`. */
  to: BridgeDesc[];
  at: number;
  /** What holds the list: null for the owner's top level; a placement's slot by name. */
  into: BridgeDesc | null;
  /** Built as an element of its own. */
  el?: StandInEl;
  /** Copied from what the page shows for the first of these it can (the element duplicated, an identical placement). */
  clone?: BridgeDesc[];
}

/** How many elements a built stand-in has at most (the bridge's MAX_BUILT). */
const MAX_BUILT = 24;
const BUTTONS = new Set(['primary', 'secondary', 'text', 'light']);
/** The component an element placed on a page's top level is put in (insertOps). */
const SECTION = 'layout.section';

const ref = (owner: OwnerRef, nodeId: string, slot?: string): ElementRef => ({
  owner,
  instancePath: [],
  nodeId,
  ...(slot !== undefined ? { slot } : {})
});
const addr = (d: BridgeDesc) => ({ ctx: d.ctx, node: d.node });

/** Whether a node shows anything read from elsewhere (a binding, a condition): the page alone knows what it shows. */
function bound(n: GraphNode): boolean {
  if ('when' in n && n.when !== undefined) return true;
  if ('unless' in n && n.unless !== undefined) return true;
  return Object.values(n).some((v) => isBinding(v));
}

/**
 * The element a node renders as on the page (generator/markup.ts and the runtime helpers in runtime-files.ts), for the
 * page to build as its stand-in: text, a picture with nothing chosen yet, a button with nowhere to go yet, an icon, a
 * plain rule, and containers holding only those (a Badge, a Figure) or nothing (a Stack, a Row, a Grid). Null for
 * anything else: a container laying out containers (a Grid's starter cells), a list, a placement, a link.
 */
function built(st: ProjectState, owner: OwnerRef, tree: NodeTree, id: string, count = { n: 0 }): StandInEl | null {
  const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
  if (!n || ++count.n > MAX_BUILT || bound(n)) return null;
  const desc = addr(descOf(st, ref(owner, id)));
  switch (n.kind) {
    case 'text': {
      if (typeof n.tag !== 'string' || n.datetime !== undefined) return null;
      const text = Array.isArray(n.text) ? richTextToPlain(n.text) : typeof n.text === 'string' ? n.text : null;
      if (text === null) return null;
      return n.rich ? { tag: 'div', desc, cls: ['so-rich'], children: [{ tag: 'p', text }] } : { tag: n.tag, desc, text };
    }
    case 'image':
      return n.image && typeof n.image === 'object' && !('assetId' in n.image && n.image.assetId)
        ? { tag: 'div', desc, cls: ['so-img', 'so-img--placeholder'], attrs: { 'aria-hidden': 'true' }, glyph: 'image' }
        : null;
    case 'link': {
      const to = n.link && typeof n.link === 'object' && 'type' in n.link ? n.link.type : undefined;
      if (to !== 'none' || typeof n.label !== 'string' || typeof n.appearance !== 'string' || !BUTTONS.has(n.appearance)) return null;
      return { tag: 'span', desc, cls: ['so-btn', `so-btn--${n.appearance}`], attrs: { 'data-so-unlinked': '' }, text: n.label };
    }
    case 'icon':
      return { tag: 'svg', desc, cls: ['so-icon'], glyph: 'icon' };
    case 'divider':
      return n.shape === undefined || n.shape === 'line' ? { tag: 'hr', desc, cls: ['so-divider'] } : null;
    case 'element': {
      if (typeof n.tag !== 'string' || n.link !== undefined || n.action !== undefined || n.carousel || n.overlay) return null;
      // Containers inside it are laid out by its styles, which reach the page with the save.
      if (n.children.some((c) => tree.nodes[c]?.kind === 'element')) return null;
      const children: StandInEl[] = [];
      for (const c of n.children) {
        const child = built(st, owner, tree, c, count);
        if (!child) return null;
        children.push(child);
      }
      if (children.length) return { tag: n.tag, desc, children };
      // Framed while it is empty, as the page frames it (data-so-empty-layout).
      return isEmptyLayout(n)
        ? { tag: n.tag, desc, attrs: { 'data-so-empty-layout': n.name?.trim() || elementKind(n) } }
        : { tag: n.tag, desc };
    }
    default:
      return null;
  }
}

/** A node's subtree as it renders, its own IDs and its list items' left out, so two placements can be compared. */
function shapeOf(tree: NodeTree, id: string, depth = 0): unknown {
  const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
  if (!n || depth > 40) return null;
  const items = (v: unknown, inList = false): unknown =>
    Array.isArray(v)
      ? v.map((x) => items(x, true))
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([k]) => !(inList && k === 'id'))
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, x]) => [k, items(x)])
          )
        : v;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (k === 'id' || k === 'locked' || k === 'anchor' || k === 'name') continue;
    if (k === 'children' && Array.isArray(v)) out[k] = v.map((c) => shapeOf(tree, c, depth + 1));
    else if (k === 'slots' && v && typeof v === 'object')
      out[k] = Object.fromEntries(
        Object.entries(v)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([s, ids]) => [s, Array.isArray(ids) ? ids.map((c) => shapeOf(tree, String(c), depth + 1)) : null])
      );
    else out[k] = items(v);
  }
  return out;
}

/**
 * Placements already in `tree` that render as the new placement `id` will (the same component, properties, variant,
 * styles and content), nearest first (in the same list, then anywhere): what the page shows for one of them is what it
 * will show for this one.
 */
function twins(tree: NodeTree, id: string, made: ReadonlySet<string>): string[] {
  const n = tree.nodes[id];
  if (n?.kind !== 'instance') return [];
  const want = JSON.stringify(shapeOf(tree, id));
  const list = findParent(tree, id)?.list ?? [];
  const found = Object.values(tree.nodes).filter(
    (x) => x.kind === 'instance' && x.definitionId === n.definitionId && !made.has(x.id) && JSON.stringify(shapeOf(tree, x.id)) === want
  );
  found.sort((a, b) => Number(list.includes(b.id)) - Number(list.includes(a.id)));
  return found.slice(0, 5).map((x) => x.id);
}

/**
 * How the page shows the new elements of `ops` until it renders them, planned on the project as `state` has it: one
 * entry for each new element whose list was there before (a copy of a section, a Heading, the Section an element placed
 * on a page's top level goes in), none for what goes inside those. Null when the operations make nothing new, act on
 * more than one document, or are refused.
 */
export function standInEntries(state: ProjectState, ops: EditOperation[]): StandInEntry[] | null {
  const first = ops[0];
  if (!first || !('owner' in first) || !first.owner) return null;
  const owner = first.owner as OwnerRef;
  if (ops.some((op) => !('owner' in op) || (op.owner as OwnerRef)?.kind !== owner.kind || (op.owner as OwnerRef)?.id !== owner.id))
    return null;
  const before = treeFor(state, owner);
  if (!before) return null;
  let planned: ProjectState;
  try {
    planned = applyOperations(state, ops).state;
  } catch {
    return null;
  }
  const tree = treeFor(planned, owner);
  if (!tree) return null;
  const made = new Set(Object.keys(tree.nodes).filter((id) => !Object.hasOwn(before.nodes, id)));
  // What each copy is a copy of.
  const copied = new Map<string, string>();
  for (const op of ops) if (op.type === 'node.duplicate' && op.newNodeId) copied.set(op.newNodeId, op.nodeId);
  const desc = (id: string, slot?: string) => descOf(planned, ref(owner, id, slot));
  const entries: StandInEntry[] = [];
  for (const id of made) {
    const info = findParent(tree, id);
    if (!info || (info.parentId !== null && made.has(info.parentId))) continue;
    const parent = info.parentId === null ? null : tree.nodes[info.parentId];
    const into =
      info.parentId === null
        ? null
        : parent?.kind === 'element'
          ? desc(info.parentId)
          : parent?.kind === 'instance' && info.slot !== undefined
            ? desc(info.parentId, info.slot)
            : undefined;
    // In a design's own slot or list: nothing on the page holds it yet.
    if (into === undefined) continue;
    const entry: StandInEntry = { desc: desc(id), to: info.list.map((x) => desc(x)), at: info.index, into };
    const of = copied.get(id);
    const node = tree.nodes[id];
    if (of !== undefined) entry.clone = [descOf(state, ref(owner, of))];
    else if (node.kind === 'instance') {
      const same = twins(tree, id, made);
      if (same.length) entry.clone = same.map((x) => desc(x));
      else {
        // An element placed on a page's top level, in the Section made for it: a section around the element built.
        const wraps = ops.some((op) => op.type === 'node.insert' && op.newNodeId === id && op.componentId === SECTION);
        const inner = wraps ? Object.values(node.slots ?? {}).flat() : [];
        const kids = inner.map((c) => built(planned, owner, tree, c));
        if (wraps && kids.length && kids.every(Boolean))
          entry.el = { tag: 'section', desc: addr(entry.desc), children: kids as StandInEl[] };
      }
    } else {
      const el = built(planned, owner, tree, id);
      if (el) entry.el = el;
    }
    entries.push(entry);
  }
  return entries.length ? entries : null;
}

/** Whether `entries` show `nodeId` on the page at once (built or copied, not a place kept for a bar). */
export function showsAtOnce(entries: StandInEntry[] | null, nodeId: string): boolean {
  const has = (el: StandInEl | undefined): boolean => !!el && (el.desc?.node === nodeId || !!el.children?.some(has));
  return !!entries?.some((e) => (e.clone && e.desc.node === nodeId) || has(e.el));
}

/** Selections made of new elements as the canvas shows them, before the project has them (their save on its way). */
const early = new WeakSet<ElementRef>();
/** `ref`, selected as the canvas shows it before its save lands: the Inspector waits for it quietly (selectedEarly). */
export function selectEarly<T extends ElementRef | null>(ref: T): T {
  if (ref) early.add(ref);
  return ref;
}
export const selectedEarly = (ref: ElementRef | null | undefined): boolean => !!ref && early.has(ref);

/** The canvas's way to its page's bridge (Canvas.tsx sets it while it shows a page in Edit). */
export interface StandInSink {
  /** Show the entries on the page; false when the canvas cannot (Preview, Component Studio, the AI working). */
  show(id: string, entries: StandInEntry[]): boolean;
  handoff(id: string, revision: number): void;
  clear(id: string): void;
}
let sink: StandInSink | null = null;
export function setStandInSink(s: StandInSink | null): void {
  sink = s;
}

/**
 * Save `ops` with their new elements shown on the canvas meanwhile: shown before the save is sent, then handed to the
 * revision the save made, which shows them, or taken off the page when the save is refused or fails. `shown` hears,
 * before the save is sent, which entries the canvas shows (null for none). Answers as `save` does.
 */
export async function saveWithStandIns<R extends Pick<ApplyResult, 'ok' | 'revision'> | null>(
  state: ProjectState | undefined,
  ops: EditOperation[],
  save: () => Promise<R>,
  shown?: (entries: StandInEntry[] | null) => void
): Promise<R> {
  const id = Math.random().toString(36).slice(2);
  const entries = sink && state ? standInEntries(state, ops) : null;
  const on = !!entries && !!sink?.show(id, entries);
  shown?.(on ? entries : null);
  let r: R | null = null;
  try {
    r = await save();
    return r;
  } finally {
    if (on) {
      if (r?.ok) sink?.handoff(id, r.revision);
      else sink?.clear(id);
    }
  }
}
