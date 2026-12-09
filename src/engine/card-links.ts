/**
 * Card links: containers that render as one link (`ElementNode.link`). A link inside a link, or any other control
 * inside one, is invalid HTML that browsers repair unpredictably, so nothing interactive may render inside a card.
 * Validation reports each card that breaks this, and the generator renders those cards as their plain container.
 */
import type { ComponentDefinition, ElementNode, GraphNode, LinkValue, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { isBinding, slotChildren, slotFallback } from '@shared/types';
import { spanRuns, toRichText, type RichSpan } from '@shared/richtext';
import { allTrees, elementKind, isEmptyLayout } from '@engine/tree';
import { boundSchema } from '@engine/schema';

/** Elements that are controls in their own right. */
const INTERACTIVE_TAGS = new Set(['details', 'summary']);

/** Tags a link cannot wrap: the link would sit between a list or figure and its item or caption, or around a disclosure. */
const UNWRAPPABLE_TAGS = new Set(['li', 'dt', 'dd', 'figcaption', 'details', 'summary']);

/**
 * Whether an element's action can take effect: it has one, and a fixed tag that a link may wrap. Any other element
 * with an action renders as itself, doing nothing when clicked and following no destination it keeps.
 */
export function actionWraps(n: GraphNode): boolean {
  if (n.kind !== 'element' || n.action === undefined || n.action === null) return false;
  return !isBinding(n.tag) && !UNWRAPPABLE_TAGS.has(n.tag);
}

/**
 * Whether an element is a card, one link around its content: it carries a binding or a destination of its own, or
 * an action that may open its image or follow its link. An action fixed at anything else makes no link, whatever
 * destination the element keeps; one fixed at `link` is a card while it has a destination.
 */
export function isCardLink(n: GraphNode): boolean {
  if (n.kind !== 'element') return false;
  if (n.action !== undefined && n.action !== null) {
    if (!actionWraps(n)) return false;
    if (isBinding(n.action) || n.action === 'image') return true;
    if (n.action !== 'link') return false;
  }
  if (n.link === undefined || n.link === null) return false;
  return isBinding(n.link) || ((n.link as LinkValue).type !== undefined && (n.link as LinkValue).type !== 'none');
}

/**
 * Whether an element is a carousel track (`ElementNode.carousel`) that renders with its Previous and Next buttons: a
 * literal list that is not a card. An element marked as one in any other way renders as itself.
 */
export function isCarouselTrack(n: GraphNode): boolean {
  return n.kind === 'element' && n.carousel === true && n.tag === 'ul' && !isCardLink(n);
}

/**
 * The name the editor writes in an empty container's frame while editing (see isEmptyLayout): its own name, such as a
 * Columns cell's "Column 1", or else its kind, as Layers names it. Null for anything else, and for a carousel's track,
 * which has a helper of its own.
 */
export function emptyFrameLabel(n: GraphNode | undefined): string | null {
  if (!isEmptyLayout(n) || isCarouselTrack(n)) return null;
  return n.name?.trim() || elementKind(n);
}

/** Where a card is: the tree that owns it (a page, the shell or a definition) and its node. */
export interface CardRef {
  owner: OwnerRef;
  cardId: string;
}

export interface CardProblem {
  /** The tree the problem is reported in, and the node to select there. */
  owner: OwnerRef;
  label: string;
  nodeId: string;
  /** The cards the offending content renders inside. */
  cards: CardRef[];
  /** What renders inside the card, as a reader would name it. */
  what: string;
}

export const cardKey = (c: CardRef) => `${c.owner.kind}:${c.owner.id}:${c.cardId}`;

/** Cards from both lists, each once: forwarding one slot through many placements still names each card once. */
const mergeCards = (a: CardRef[], b: CardRef[]): CardRef[] => {
  if (!b.length) return a;
  const keys = new Set(a.map(cardKey));
  return [...a, ...b.filter((c) => !keys.has(cardKey(c)) && keys.add(cardKey(c)))];
};

/** Whether a plain text's words lead somewhere, or may (a binding): `TextNode.link`. */
export function textLinked(n: GraphNode & { kind: 'text' }): boolean {
  const l = n.link;
  if (l === undefined || l === null || n.rich) return false;
  return isBinding(l) || ((l as LinkValue).type !== undefined && (l as LinkValue).type !== 'none');
}

function richHasLink(value: unknown): boolean {
  const spans = (s: RichSpan[]) => s.some((x) => !!x.link);
  return toRichText(value).some((b) => spanRuns(b).some(spans));
}

function describe(n: GraphNode, def?: ComponentDefinition): string {
  const name = n.name ? `“${n.name}”` : '';
  switch (n.kind) {
    case 'link':
      return name ? `the ${name} button` : n.stateAction ? 'a button that changes UI state' : 'a button or link';
    case 'element':
      if (name) return `the ${name} element`;
      if (isCardLink(n)) return n.action !== undefined ? 'a container that opens its image or a link' : 'another card link';
      if (isCarouselTrack(n)) return 'a carousel with Previous and Next buttons';
      return isBinding(n.tag) ? 'an element that can render as a details disclosure' : `a ${n.tag} element`;
    case 'text':
      return name ? `the ${name} text` : 'rich text with links';
    case 'instance':
      return def ? `“${def.name}”` : 'a component';
    default:
      return name || `a ${n.kind}`;
  }
}

/** One pass over a project: what each definition renders is worked out once, however often it is placed. */
interface Pass {
  state: ProjectState;
  /** The interactive thing a definition's own content renders (slots aside), or null. */
  intrinsic: Map<string, string | null>;
  /** The slots a definition actually renders. */
  rendered: Map<string, Set<string>>;
  /** For each slot a definition renders inside a card, the cards it renders inside. */
  cardSlots: Map<string, Map<string, CardRef[]>>;
  /** Definitions being worked out: one that contains itself (refused by validation) counts as empty. */
  open: Set<string>;
  /** How many times a definition containing itself was met: what was worked out then depends on where the pass began. */
  cycles: number;
}

const newPass = (state: ProjectState): Pass => ({
  state,
  intrinsic: new Map(),
  rendered: new Map(),
  cardSlots: new Map(),
  open: new Set(),
  cycles: 0
});

/** Memoized per definition, with a definition that contains itself given `empty`. */
function once<T>(pass: Pass, memo: Map<string, T>, key: string, empty: T, work: () => T): T {
  if (memo.has(key)) return memo.get(key)!;
  const guard = `${memo === pass.intrinsic ? 'i' : memo === pass.rendered ? 'r' : 'c'}:${key}`;
  if (pass.open.has(guard)) {
    pass.cycles++;
    return empty;
  }
  pass.open.add(guard);
  try {
    const out = work();
    memo.set(key, out);
    return out;
  } finally {
    pass.open.delete(guard);
  }
}

/**
 * The slots a definition renders: the slots its tree places, including those passed on to a nested component's
 * slot that the nested component renders. A code component may render any slot it declares.
 */
function renderedSlots(pass: Pass, def: ComponentDefinition): Set<string> {
  if (def.kind === 'code') return new Set(Object.keys(def.slots ?? {}));
  return once(pass, pass.rendered, def.id, new Set<string>(), () => {
    const out = new Set<string>();
    const tree = def.tree;
    if (!tree) return out;
    const seen = new Set<string>();
    const walk = (ids: string[]) => {
      for (const id of ids) {
        const n = tree.nodes[id];
        if (!n || seen.has(id)) continue;
        seen.add(id);
        if (n.kind === 'slot') {
          out.add(n.slot);
          walk(slotFallback(n));
        } else if (n.kind === 'element' || n.kind === 'repeat') walk(n.children);
        else if (n.kind === 'instance') {
          const nested = pass.state.components[n.definitionId];
          if (!nested) continue;
          const shown = renderedSlots(pass, nested);
          for (const slot of Object.keys(n.slots ?? {})) if (shown.has(slot)) walk(slotChildren(n, slot));
        }
      }
    };
    walk(tree.rootIds);
    return out;
  });
}

/** Whether an element renders as a disclosure: a literal details or summary tag, or a choice that offers one. */
function interactiveTag(def: ComponentDefinition | undefined, n: ElementNode): boolean {
  if (!isBinding(n.tag)) return INTERACTIVE_TAGS.has(n.tag);
  const schema = def ? boundSchema(def, n.id, n.tag) : undefined;
  return schema?.type === 'enum' && schema.options.some((o) => INTERACTIVE_TAGS.has(o.value));
}

/**
 * The first interactive thing that renders from `ids` in `tree` (owned by `def`, or a page or the shell): a link,
 * another card, a disclosure, rich text that has or may get links, or a code component (which can place any
 * control). A managed component counts by its own content, and by the content its placement gives the slots it
 * renders. A slot of the definition being read is judged where that definition is placed.
 */
function firstInteractive(
  pass: Pass,
  def: ComponentDefinition | undefined,
  tree: NodeTree,
  ids: string[],
  path = new Set<string>()
): string | null {
  for (const id of ids) {
    const n = tree.nodes[id];
    // A hand-edited tree can list a node under itself: a node already being read further up is skipped.
    if (!n || path.has(id)) continue;
    path.add(id);
    try {
      let inner: string | null = null;
      switch (n.kind) {
        case 'link':
          return describe(n);
        case 'element':
          if (isCardLink(n) || interactiveTag(def, n) || isCarouselTrack(n)) return describe(n);
          inner = firstInteractive(pass, def, tree, n.children, path);
          break;
        case 'repeat':
          inner = firstInteractive(pass, def, tree, n.children, path);
          break;
        case 'slot':
          // What the design shows there while a placement leaves the slot empty.
          inner = firstInteractive(pass, def, tree, slotFallback(n), path);
          break;
        case 'text':
          // Linked plain words are a link of their own (a linked heading), bound or set.
          if (!n.rich && textLinked(n)) return n.name ? describe(n) : 'linked text';
          // Bound rich text takes whatever its placement writes, links included.
          if (n.rich && (isBinding(n.text) || richHasLink(n.text)))
            return n.name ? describe(n) : isBinding(n.text) ? 'rich text, which can hold links' : 'rich text with links';
          break;
        case 'instance': {
          const placed = pass.state.components[n.definitionId];
          if (!placed) break;
          if (placed.kind === 'code') return `${describe(n, placed)}, a code component that can place links and controls`;
          const own = intrinsicInteractive(pass, placed);
          if (own) return `${describe(n, placed)}, which holds ${own}`;
          for (const slot of renderedSlots(pass, placed)) {
            inner = firstInteractive(pass, def, tree, slotChildren(n, slot), path);
            if (inner) break;
          }
          break;
        }
        case 'divider':
        case 'icon':
        case 'image':
          // Nothing interactive in it.
          break;
      }
      if (inner) return inner;
    } finally {
      path.delete(id);
    }
  }
  return null;
}

/** What a managed definition's own content makes interactive wherever it is placed, or null. */
function intrinsicInteractive(pass: Pass, def: ComponentDefinition): string | null {
  return once(pass, pass.intrinsic, def.id, null, () => (def.tree ? firstInteractive(pass, def, def.tree, def.tree.rootIds) : null));
}

/**
 * For each slot a definition renders inside a card, the cards it renders inside: a slot placed under one of its
 * own cards, or passed on to a slot that a nested component renders inside a card of its own.
 */
function cardSlots(pass: Pass, def: ComponentDefinition): Map<string, CardRef[]> {
  return once(pass, pass.cardSlots, def.id, new Map<string, CardRef[]>(), () => {
    const out = new Map<string, CardRef[]>();
    const tree = def.tree;
    if (def.kind !== 'managed' || !tree) return out;
    const add = (slot: string, cards: CardRef[]) => out.set(slot, mergeCards(out.get(slot) ?? [], cards));
    const seen = new Set<string>();
    const walk = (ids: string[], cards: CardRef[]) => {
      for (const id of ids) {
        const n = tree.nodes[id];
        if (!n || seen.has(id)) continue;
        seen.add(id);
        if (n.kind === 'slot' && cards.length) add(n.slot, cards);
        if (n.kind === 'slot') walk(slotFallback(n), cards);
        if (n.kind === 'element' || n.kind === 'repeat')
          walk(n.children, isCardLink(n) ? mergeCards(cards, [{ owner: { kind: 'component', id: def.id }, cardId: n.id }]) : cards);
        if (n.kind === 'instance') {
          const nested = pass.state.components[n.definitionId];
          if (!nested) continue;
          const shown = renderedSlots(pass, nested);
          const inner = cardSlots(pass, nested);
          for (const slot of Object.keys(n.slots ?? {}))
            if (shown.has(slot)) walk(slotChildren(n, slot), mergeCards(cards, inner.get(slot) ?? []));
        }
      }
    };
    walk(tree.rootIds, []);
    return out;
  });
}

/** Every card that has interactive content rendering inside it, from its own tree or from a placement's slot. */
export function cardLinkProblems(state: ProjectState): CardProblem[] {
  const checker = cardLinkChecker(state);
  return allTrees(state).flatMap((t) => checker.check(t));
}

/**
 * cardLinkProblems one tree at a time, in one pass over the project: each tree's problems read only that tree and the
 * components. `cycles` says whether the pass so far met a definition that contains itself, after which each tree's
 * problems depend on the trees read before it.
 */
export function cardLinkChecker(state: ProjectState): {
  check: (t: { owner: OwnerRef; tree: NodeTree; label: string }) => CardProblem[];
  cycles: () => boolean;
} {
  const pass = newPass(state);
  return {
    check: ({ owner, tree, label }) => {
      const out: CardProblem[] = [];
      const def = owner.kind === 'component' ? state.components[owner.id] : undefined;
      for (const n of Object.values(tree.nodes)) {
        if (n.kind === 'element' && isCardLink(n)) {
          const what = firstInteractive(pass, def, tree, n.children);
          if (what) out.push({ owner, label, nodeId: n.id, cards: [{ owner, cardId: n.id }], what });
        }
        if (n.kind !== 'instance') continue;
        const placed = state.components[n.definitionId];
        if (!placed) continue;
        for (const [slot, cards] of cardSlots(pass, placed)) {
          const what = firstInteractive(pass, def, tree, slotChildren(n, slot));
          if (what) out.push({ owner, label, nodeId: n.id, cards, what });
        }
      }
      return out;
    },
    cycles: () => pass.cycles > 0
  };
}

/** Keys of the cards that must render as their plain container (`owner kind:owner id:node id`). */
export function brokenCardKeys(state: ProjectState): Set<string> {
  return new Set(cardLinkProblems(state).flatMap((p) => p.cards.map(cardKey)));
}

/** The slots of a definition that render inside one of its cards (or a nested component's card). */
export function slotsInsideCards(state: ProjectState, def: ComponentDefinition): string[] {
  return [...cardSlots(newPass(state), def).keys()];
}

/**
 * The name in the frame the page draws for a selected node (see emptyFrameLabel): a component's placement draws its
 * design's one top-level element (through any placement that is), which carries the frame when it is empty.
 */
export function selectedFrameLabel(state: ProjectState, n: GraphNode | undefined): string | null {
  // A design whose top level is itself a placement draws that one's, and so on; a cycle stops at the designs there are.
  for (let hops = Object.keys(state.components).length; n?.kind === 'instance' && hops >= 0; hops--) {
    const tree = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId].tree : undefined;
    n = tree?.rootIds.length === 1 && Object.hasOwn(tree.nodes, tree.rootIds[0]) ? tree.nodes[tree.rootIds[0]] : undefined;
  }
  return emptyFrameLabel(n);
}
