/**
 * Scroll motion (#5051): a page's container that moves with the page's scroll, both ways, on the browser's own
 * scroll-driven animations, so a page served as plain HTML stays plain. One preset for now, `rise`: the container sits
 * a short distance below its place as it starts to come into view, and rises into it over the part of its entry the
 * range names, following the scroll back down as the visitor scrolls up again. Only its position moves, added to any
 * shift the author gave it; it never fades, and the page around it never moves (see generator/scroll-motion.ts).
 *
 * Unlike an entrance (`appear`), which plays once, it tracks the scroll, so a container takes one or the other: an
 * explicit entrance refuses scroll motion and scroll motion refuses an explicit entrance, and a project edited by hand
 * to have both plays the entrance. A container with scroll motion takes no entrance from the site's motion style.
 *
 * Only ordinary containers of a page take it: an element reached from the page's top level through containers alone,
 * never one inside a list (a repeat), a slot or a placement's slot content, nor a component's design, a collection's
 * layout, or the shared header or footer.
 */
import type { GraphNode, NodeTree } from './types';

export const SCROLL_MOTION_PRESETS = ['rise'] as const;
export type ScrollMotionPreset = (typeof SCROLL_MOTION_PRESETS)[number];

export interface ScrollMotion {
  preset: ScrollMotionPreset;
  /** How far below its place the container starts, in whole CSS pixels (SCROLL_MOTION_DISTANCE). */
  distance: number;
  /** Where in the container's entry into view the rise starts, as a whole percentage of that entry. */
  start: number;
  /** Where in its entry it has risen into place, after `start`. */
  end: number;
}

/** The distance a rise may travel, in CSS pixels: far enough to read as motion, never so far it leaves a gap. */
export const SCROLL_MOTION_DISTANCE = { min: 1, max: 64 } as const;
/** What a rise is when the author asks for one without saying more. */
export const DEFAULT_SCROLL_MOTION: Readonly<ScrollMotion> = { preset: 'rise', distance: 24, start: 0, end: 80 };

const KEYS = ['preset', 'distance', 'start', 'end'];
const whole = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Why `v` is not a scroll motion, or null when it is one. */
export function scrollMotionProblem(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Scroll motion is an object with preset, distance, start and end.';
  const m = v as Record<string, unknown>;
  const extra = Object.keys(m).find((k) => !KEYS.includes(k));
  if (extra) return `Scroll motion has no "${extra}".`;
  if (!(SCROLL_MOTION_PRESETS as readonly unknown[]).includes(m.preset))
    return `A scroll motion's preset is ${SCROLL_MOTION_PRESETS.join(', ')}.`;
  if (!whole(m.distance, SCROLL_MOTION_DISTANCE.min, SCROLL_MOTION_DISTANCE.max))
    return `A rise travels a whole number of pixels from ${SCROLL_MOTION_DISTANCE.min} to ${SCROLL_MOTION_DISTANCE.max}.`;
  if (!whole(m.start, 0, 100) || !whole(m.end, 0, 100)) return 'A rise starts and ends at whole percentages of its entry, from 0 to 100.';
  if (m.start >= m.end) return 'A rise starts before it ends: start must be less than end.';
  return null;
}

export const isScrollMotion = (v: unknown): v is ScrollMotion => scrollMotionProblem(v) === null;

/**
 * Whether `nodeId` is an ordinary container of a page's tree: an element reached from its top level through elements
 * alone. Anything under a list, a slot or a placement is drawn as part of something else, and anything not reached is
 * not drawn at all.
 */
export function pageContainerReached(tree: NodeTree, nodeId: string): boolean {
  return pageContainers(tree).has(nodeId);
}

/** Every ordinary container of a page's tree (see pageContainerReached). */
export function pageContainers(tree: NodeTree): ReadonlySet<string> {
  const ids = new Set<string>();
  const nodes = tree.nodes && typeof tree.nodes === 'object' ? tree.nodes : {};
  const walk = (id: unknown) => {
    if (typeof id !== 'string' || ids.has(id) || !Object.hasOwn(nodes, id)) return;
    const n: GraphNode = nodes[id];
    if (!n || n.kind !== 'element') return;
    ids.add(id);
    if (Array.isArray(n.children)) n.children.forEach(walk);
  };
  if (Array.isArray(tree.rootIds)) tree.rootIds.forEach(walk);
  return ids;
}

/**
 * The rise `node` of `owner`'s `tree` plays, or none: a readable value on an ordinary container of a page with no
 * explicit entrance (`hasEntrance`, which comes first). A value anywhere else (moved into a list, copied into a design)
 * is kept and does nothing, and refuses nothing.
 */
export function activeScrollMotion(
  ownerKind: string,
  tree: NodeTree,
  node: GraphNode | undefined,
  hasEntrance: boolean,
  /** The tree's ordinary containers, when the caller has them already (pageContainers). */
  reached?: ReadonlySet<string>
): ScrollMotion | undefined {
  if (ownerKind !== 'page' || node?.kind !== 'element' || hasEntrance || !isScrollMotion(node.scrollMotion)) return undefined;
  return (reached ? reached.has(node.id) : pageContainerReached(tree, node.id)) ? node.scrollMotion : undefined;
}
