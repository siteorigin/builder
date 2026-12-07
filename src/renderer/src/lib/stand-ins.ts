/**
 * An element inserted or duplicated, shown on the canvas the moment it is asked for (#4593) rather than once its save
 * has been generated, written and taken by the page. The page's bridge (src/runtime/bridge/stand-ins.js) puts a stand-in
 * where the page will render the new element: one built like it for an element inserted (a Heading, a Button, an empty
 * Stack), with the styles the page's stylesheet will have for it; a copy of what the page shows for an element
 * duplicated or for a component placed beside an identical one; or, for anything else, nothing at first and a quiet bar
 * marking its place if it takes a while. The stand-in goes as the page renders the element itself. An editing aid only:
 * the change is saved exactly as before, and nothing of it reaches the website. Plain functions, tested without a
 * renderer.
 */
import { applyOperations } from '@pipeline/apply';
import { elementKind, findParent, isEmptyLayout } from '@engine/tree';
import { pageNodesCss } from '@generator/style-rules';
import { pageNodeClass } from '@shared/component-names';
import { ICONS, type IconElement } from '@shared/icons';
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
  /** The picture an image placeholder shows (`image`), or an icon (`icon`, in place of the tag, drawn from `icon`). */
  glyph?: 'image' | 'icon';
  /** An icon's drawing, as the icon set has it (shared/icons.ts) and Icon.svelte draws it. */
  icon?: IconElement[];
  children?: StandInEl[];
}

/** A placement the page shows that looks as a new one will, all but what its slot holds (see StandInEntry.shell). */
export interface StandInShell {
  desc: BridgeDesc;
  /** What its slot holds, taken out of the copy for the new placement's own content. */
  kids: BridgeDesc[];
  /** Its slot, whose placeholder the page shows while it holds nothing. */
  slot: BridgeDesc;
}

/** One new element of a change, and how the page shows it until it renders it (the bridge's `standIn` entries). */
export interface StandInEntry {
  /** The new element's own id in its document (an editor's note: the page goes by `desc`). */
  id: string;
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
  /**
   * For the Section an element placed on a page's top level goes in: Sections the page shows that look as it will, the
   * first it can copied with what it holds taken out and `el`'s own elements put in, before `el` itself is built.
   */
  shell?: StandInShell[];
  /** The rules the page's stylesheet will have for the elements built (generator/style-rules.ts), until it has them. */
  css?: string;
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
 * page to build as its stand-in, with the class its own styles take (pageNodeClass): text, a picture with nothing
 * chosen yet, a button with nowhere to go yet, an icon of the icon set, a plain rule, and containers holding only those
 * (a Badge, a Figure) or nothing (a Stack, a Row, a Grid). Null for anything else: a container laying out containers
 * (a Grid's starter cells), a list, a placement, a link. `ids` collects the nodes built, whose styles go with them.
 */
function built(st: ProjectState, owner: OwnerRef, tree: NodeTree, id: string, ids: string[]): StandInEl | null {
  const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
  if (!n || ids.length >= MAX_BUILT || bound(n)) return null;
  ids.push(id);
  const desc = addr(descOf(st, ref(owner, id)));
  const own = pageNodeClass(id);
  switch (n.kind) {
    case 'text': {
      if (typeof n.tag !== 'string' || n.datetime !== undefined) return null;
      const text = Array.isArray(n.text) ? richTextToPlain(n.text) : typeof n.text === 'string' ? n.text : null;
      if (text === null) return null;
      return n.rich ? { tag: 'div', desc, cls: ['so-rich', own], children: [{ tag: 'p', text }] } : { tag: n.tag, desc, cls: [own], text };
    }
    case 'image':
      return n.image && typeof n.image === 'object' && !('assetId' in n.image && n.image.assetId)
        ? { tag: 'div', desc, cls: ['so-img', 'so-img--placeholder', own], attrs: { 'aria-hidden': 'true' }, glyph: 'image' }
        : null;
    case 'link': {
      const to = n.link && typeof n.link === 'object' && 'type' in n.link ? n.link.type : undefined;
      if (to !== 'none' || typeof n.label !== 'string' || typeof n.appearance !== 'string' || !BUTTONS.has(n.appearance)) return null;
      return { tag: 'span', desc, cls: ['so-btn', `so-btn--${n.appearance}`, own], attrs: { 'data-so-unlinked': '' }, text: n.label };
    }
    case 'icon': {
      // A picture from the site's own files is drawn as a mask the page sets up: only the icon set's are built.
      if (typeof n.icon !== 'string' || n.icon.startsWith('asset:')) return null;
      const icon = Object.hasOwn(ICONS, n.icon) ? ICONS[n.icon] : ICONS.sparkles;
      return { tag: 'svg', desc, cls: ['so-icon', own], glyph: 'icon', icon };
    }
    case 'divider':
      // A plain rule: one of a shape is drawn by the page.
      return n.shape === undefined ? { tag: 'hr', desc, cls: [own, 'so-divider'] } : null;
    case 'element': {
      const tag = n.tag;
      if (typeof tag !== 'string' || n.link !== undefined || n.action !== undefined || n.carousel || n.overlay) return null;
      // Containers inside it are laid out by its styles, which reach the page with the save.
      if (n.children.some((c) => tree.nodes[c]?.kind === 'element')) return null;
      const children: StandInEl[] = [];
      for (const c of n.children) {
        const child = built(st, owner, tree, c, ids);
        if (!child) return null;
        children.push(child);
      }
      if (children.length) return { tag, desc, cls: [own], children };
      // Framed while it is empty, as the page frames it (data-so-empty-layout).
      const frame = isEmptyLayout(n) ? n.name?.trim() || elementKind(n) : null;
      return frame ? { tag, desc, cls: [own], attrs: { 'data-so-empty-layout': frame } } : { tag, desc, cls: [own] };
    }
    default:
      return null;
  }
}

const byKey = ([a]: [string, unknown], [b]: [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A node's subtree as it renders, its own IDs and its list items' left out, so two placements can be compared: a slot
 * that holds nothing is the same however the document keeps it (no list, or an empty one). `bare`: all but what its
 * slots hold, for a placement whose look another shares (shells).
 */
function shapeOf(tree: NodeTree, id: string, depth = 0, bare = false): unknown {
  const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
  if (!n || depth > 40) return null;
  const items = (v: unknown, inList = false): unknown =>
    Array.isArray(v)
      ? v.map((x) => items(x, true))
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([k]) => !(inList && k === 'id'))
              .sort(byKey)
              .map(([k, x]) => [k, items(x)])
          )
        : v;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n).sort(byKey)) {
    if (k === 'id' || k === 'locked' || k === 'anchor' || k === 'name') continue;
    if (k === 'children' && Array.isArray(v)) out[k] = v.map((c) => shapeOf(tree, c, depth + 1));
    else if (k === 'slots' && v && typeof v === 'object') {
      if (bare) continue;
      const held = Object.entries(v)
        .filter(([, ids]) => !Array.isArray(ids) || ids.length)
        .sort(byKey);
      if (held.length)
        out[k] = Object.fromEntries(
          held.map(([s, ids]) => [s, Array.isArray(ids) ? ids.map((c) => shapeOf(tree, String(c), depth + 1)) : null])
        );
    } else out[k] = items(v);
  }
  return out;
}

/**
 * Placements already in `tree` that render as the new placement `id` will (the same component, properties, variant,
 * styles and content; with `bare`, all but what their slots hold), nearest first (in the same list, then anywhere):
 * what the page shows for one of them is what it will show for this one.
 */
function twins(tree: NodeTree, id: string, made: ReadonlySet<string>, bare = false): string[] {
  const n = tree.nodes[id];
  if (n?.kind !== 'instance') return [];
  const want = JSON.stringify(shapeOf(tree, id, 0, bare));
  const list = findParent(tree, id)?.list ?? [];
  const found = Object.values(tree.nodes).filter(
    (x) =>
      x.kind === 'instance' && x.definitionId === n.definitionId && !made.has(x.id) && JSON.stringify(shapeOf(tree, x.id, 0, bare)) === want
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
    const entry: StandInEntry = { id, desc: desc(id), to: info.list.map((x) => desc(x)), at: info.index, into };
    const of = copied.get(id);
    const node = tree.nodes[id];
    const ids: string[] = [];
    if (of !== undefined) entry.clone = [descOf(state, ref(owner, of))];
    else if (node.kind === 'instance') {
      const same = twins(tree, id, made);
      if (same.length) entry.clone = same.map((x) => desc(x));
      else {
        // An element placed on a page's top level, in the Section made for it: a Section the page shows that looks as
        // this one will, holding the element built, else a plain section around it.
        const wraps = ops.some((op) => op.type === 'node.insert' && op.newNodeId === id && op.componentId === SECTION);
        const [slot, inner] = (wraps && Object.entries(node.slots ?? {}).find(([, held]) => held.length)) || [undefined, []];
        const kids = inner.map((c) => built(planned, owner, tree, c, ids));
        if (slot !== undefined && kids.length && kids.every(Boolean)) {
          entry.el = { tag: 'section', desc: addr(entry.desc), children: kids as StandInEl[] };
          const shells = twins(tree, id, made, true).map((x) => {
            const n = tree.nodes[x];
            const held = n.kind === 'instance' ? (n.slots?.[slot] ?? []) : [];
            return { desc: desc(x), kids: held.map((k) => desc(k)), slot: desc(x, slot) };
          });
          if (shells.length) entry.shell = shells;
        }
      }
    } else {
      const el = built(planned, owner, tree, id, ids);
      if (el) entry.el = el;
    }
    if (entry.el && ids.length) entry.css = pageNodesCss(planned, tree, ids);
    entries.push(entry);
  }
  return entries.length ? entries : null;
}

/**
 * Where `entries` show `nodeId` on the page at once (built, copied, or in a copy of a Section; not a place kept for a
 * bar), as the page finds its stand-in: a placement's copy by its design's root, until the project has it. Null for
 * nowhere.
 */
export function shownDesc(entries: readonly StandInEntry[] | null, nodeId: string): BridgeDesc | null {
  const find = (el: StandInEl | undefined): StandInEl | null =>
    !el ? null : el.desc?.node === nodeId ? el : ((el.children ?? []).map(find).find(Boolean) ?? null);
  for (const e of entries ?? []) {
    if (e.id === nodeId && (e.clone || e.el || e.shell)) return e.desc;
    const at = find(e.el);
    if (at?.desc) return { ctx: at.desc.ctx, node: at.desc.node, items: '' };
  }
  return null;
}

/**
 * Selections made of new elements as the canvas shows them, before the project has them (their save on its way), with
 * where the canvas shows each and the save it waits for: the Inspector waits for one quietly (selectedEarly), the
 * canvas outlines its stand-in (earlyDesc), and a snapshot that does not have it yet keeps it while that save is on its
 * way and the page still shows it (earlyPending).
 */
interface Pending {
  /** Its save is on its way, and the page has not taken its stand-ins away. */
  live: boolean;
}
const early = new WeakMap<ElementRef, { desc: BridgeDesc; save: Pending }>();
/** The save whose `shown` is being told what the page shows: a selection made in it waits for that save. */
let hearing: Pending | null = null;
export function selectEarly<T extends ElementRef | null>(ref: T, desc: BridgeDesc): T {
  if (ref) early.set(ref, { desc, save: hearing ?? { live: false } });
  return ref;
}
export const selectedEarly = (ref: ElementRef | null | undefined): boolean => !!ref && early.has(ref);
export const earlyDesc = (ref: ElementRef | null | undefined): BridgeDesc | null => (ref && early.get(ref)?.desc) || null;
export const earlyPending = (ref: ElementRef | null | undefined): boolean => !!ref && !!early.get(ref)?.save.live;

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

/** How long a change's stand-ins are waited for without word from the page: a moment past the page's own 15 s. */
const STAND_IN_EXPIRES_MS = 16000;
/** The changes shown whose save is on its way, by id: what the page said it shows of each goes to its saver. */
const heard = new Map<string, (shown: number[] | null) => void>();
/**
 * The page's word on a change it shows (Canvas hears it from the bridge): which of its entries show an element at once,
 * by their place in the list sent, or (null) that its time ran out and they are gone.
 */
export function standInReport(id: string, shown: number[] | null): void {
  heard.get(id)?.(shown);
}

/**
 * Save `ops` with their new elements shown on the canvas meanwhile: shown before the save is sent, then handed to the
 * revision the save made, which shows them, or taken off the page when the save is refused or fails. Until the save
 * answers, `shown` hears which entries the page shows at once, when it says so, and `gone` that the page has taken them
 * away before the save answered. Answers as `save` does.
 */
export async function saveWithStandIns<R extends Pick<ApplyResult, 'ok' | 'revision'> | null>(
  state: ProjectState | undefined,
  ops: EditOperation[],
  save: () => Promise<R>,
  shown?: (entries: StandInEntry[]) => void,
  gone?: () => void
): Promise<R> {
  const id = Math.random().toString(36).slice(2);
  const entries = sink && state ? standInEntries(state, ops) : null;
  const on = !!entries && !!sink?.show(id, entries);
  const pending: Pending = { live: on };
  // The page's word may never come (its document replaced, the save never answering): its stand-ins go by then, from
  // the page too, should it have them late.
  const expiry = on
    ? setTimeout(() => {
        heard.get(id)?.(null);
        sink?.clear(id);
      }, STAND_IN_EXPIRES_MS)
    : undefined;
  if (on)
    heard.set(id, (at) => {
      if (!at) {
        // Gone before the save answered: what was selected as it showed no longer waits for it.
        pending.live = false;
        heard.delete(id);
        return gone?.();
      }
      const before = hearing;
      hearing = pending;
      try {
        shown?.(entries.filter((_, i) => at.includes(i)));
      } finally {
        hearing = before;
      }
    });
  let r: R | null = null;
  try {
    r = await save();
    return r;
  } finally {
    pending.live = false;
    clearTimeout(expiry);
    if (on) {
      heard.delete(id);
      if (r?.ok) sink?.handoff(id, r.revision);
      else sink?.clear(id);
    }
  }
}
