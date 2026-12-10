/**
 * Scroll motion (#5051, #5203): a page's container that moves with the page's scroll, both ways, on the browser's own
 * scroll-driven animations, so a page served as plain HTML stays plain. Five curated presets, each played over the
 * part of the container's entry into view its range names, and followed back as the visitor scrolls up again:
 * - `rise`: it sits a short distance below its place and rises into it;
 * - `slide-left` and `slide-right`: it sits a short distance to one side and slides into place, leftwards or
 *   rightwards; mirrored on a right-to-left page, so Slide Left always moves towards the start of a line and Slide
 *   Right towards its end;
 * - `fade`: it fades in from transparent;
 * - `scale`: it grows gently into its full size.
 * The three that travel take a distance; fade and scale have fixed, curated amounts and take none. Nothing around the
 * container ever moves (see generator/scroll-motion.ts).
 *
 * Unlike an entrance (`appear`), which plays once, it tracks the scroll, so a container takes one or the other: an
 * explicit entrance refuses scroll motion and scroll motion refuses an explicit entrance, and a project edited by hand
 * to have both plays the entrance. A container with scroll motion takes no entrance from the site's motion style.
 *
 * Where it plays (#5379, scrollMotionPlaces): every preset on an ordinary container of a page, an element reached from
 * the page's top level through containers alone; and the presets that stay inside the container's own box (rise, fade
 * and scale: NESTED_SCROLL_MOTIONS) on a container drawn as part of something else: one repeated for each item of a
 * list, content a placement shows in a slot, and a container of a component's design (its own lists, a slot's fallback
 * and content it gives a placement inside it included). A slide needs the page's clip around it, so only an ordinary
 * container takes one. A design's outer root never takes scroll motion: it is the element a placement's entrance plays
 * on, so the two would both move it, and nothing inside a carousel's track takes any, since the track scrolls
 * sideways. Each element drawn has a view timeline of its own, so every placement of a design and every item of a list
 * moves as it alone scrolls into view. A collection's layout and the shared header or footer take none.
 */
import type { GraphNode, NodeTree } from './types';
import { slotFallback } from './types';

export const SCROLL_MOTION_PRESETS = ['rise', 'fade', 'scale', 'slide-left', 'slide-right'] as const;
export type ScrollMotionPreset = (typeof SCROLL_MOTION_PRESETS)[number];
/** The presets that travel, and so take a distance. */
export const TRAVELLING_SCROLL_MOTIONS = ['rise', 'slide-left', 'slide-right'] as const;
export type TravellingScrollMotion = (typeof TRAVELLING_SCROLL_MOTIONS)[number];
/** The presets with a fixed, curated amount, which take no distance. */
export const STILL_SCROLL_MOTIONS = ['fade', 'scale'] as const;
export const travels = (preset: ScrollMotionPreset): preset is TravellingScrollMotion =>
  (TRAVELLING_SCROLL_MOTIONS as readonly string[]).includes(preset);

/** The presets with a fixed, curated amount, which take no distance. */
export type StillScrollMotion = (typeof STILL_SCROLL_MOTIONS)[number];
/** The presets that stay inside the container's own box, and so play on a container drawn as part of something else. */
export const NESTED_SCROLL_MOTIONS = ['rise', 'fade', 'scale'] as const satisfies readonly ScrollMotionPreset[];

interface ScrollRange {
  /** Where in the container's entry into view the motion starts, as a whole percentage of that entry. */
  start: number;
  /** Where in its entry it has finished, after `start`. */
  end: number;
}

export type ScrollMotion =
  | (ScrollRange & {
      preset: TravellingScrollMotion;
      /** How far from its place the container starts, in whole CSS pixels (SCROLL_MOTION_DISTANCE): below it for a
       *  rise, to one side for a slide. */
      distance: number;
    })
  | (ScrollRange & { preset: StillScrollMotion; distance?: never });

/** The distance a motion may travel, in CSS pixels: far enough to read as motion, never so far it leaves a gap. */
export const SCROLL_MOTION_DISTANCE = { min: 1, max: 64 } as const;
/** The distance a travelling motion takes when the author asks for one without saying more. */
export const DEFAULT_SCROLL_DISTANCE = 24;
/** What a rise is when the author asks for one without saying more. */
export const DEFAULT_SCROLL_MOTION: Readonly<ScrollMotion> = { preset: 'rise', distance: DEFAULT_SCROLL_DISTANCE, start: 0, end: 80 };
/** How transparent a fade starts, and how small a scale starts (of the container's own opacity and size). */
export const SCROLL_FADE_FROM = 0;
export const SCROLL_SCALE_FROM = 0.92;

/**
 * `motion` as `preset`, keeping its range and, between presets that travel, its distance: the default distance when it
 * starts travelling, none when it stops.
 */
export function withScrollPreset(motion: ScrollMotion, preset: ScrollMotionPreset): ScrollMotion {
  const { start, end } = motion;
  return travels(preset) ? { preset, distance: motion.distance ?? DEFAULT_SCROLL_DISTANCE, start, end } : { preset, start, end };
}

const KEYS = ['preset', 'distance', 'start', 'end'];
const whole = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Why `v` is not a scroll motion, or null when it is one. */
export function scrollMotionProblem(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v))
    return 'Scroll motion is an object with preset, start and end, and a distance for a rise or a slide.';
  const m = v as Record<string, unknown>;
  const extra = Object.keys(m).find((k) => !KEYS.includes(k));
  if (extra) return `Scroll motion has no "${extra}".`;
  if (!(SCROLL_MOTION_PRESETS as readonly unknown[]).includes(m.preset))
    return `A scroll motion's preset is ${SCROLL_MOTION_PRESETS.join(', ')}.`;
  if (travels(m.preset as ScrollMotionPreset)) {
    if (!whole(m.distance, SCROLL_MOTION_DISTANCE.min, SCROLL_MOTION_DISTANCE.max))
      return `A rise or a slide travels a whole number of pixels from ${SCROLL_MOTION_DISTANCE.min} to ${SCROLL_MOTION_DISTANCE.max}.`;
  } else if (Object.hasOwn(m, 'distance')) return `A ${String(m.preset)} travels no distance: leave distance out.`;
  if (!whole(m.start, 0, 100) || !whole(m.end, 0, 100))
    return 'A scroll motion starts and ends at whole percentages of its entry, from 0 to 100.';
  if (m.start >= m.end) return 'A scroll motion starts before it ends: start must be less than end.';
  return null;
}

export const isScrollMotion = (v: unknown): v is ScrollMotion => scrollMotionProblem(v) === null;

/**
 * Every ordinary container of a page's tree: an element reached from its top level through elements alone, the only
 * place a slide plays. Anything under a list, a slot or a placement is drawn as part of something else.
 */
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

/** Whether any size or state of `styles` places its element absolutely or fixed, out of the page's flow. */
function placedOutOfFlow(styles: unknown): boolean {
  if (!styles || typeof styles !== 'object') return false;
  return Object.values(styles).some((props) => {
    const position = props && typeof props === 'object' ? (props as Record<string, unknown>).position : undefined;
    return position === 'absolute' || position === 'fixed';
  });
}

/**
 * Whether a slide of `nodeId`, one of the tree's ordinary containers, stays inside the page's `main`, whose clip keeps
 * it from giving the page a sideways scroll (generator/scroll-motion.ts): not when it, or a container it sits in, is
 * placed absolutely or fixed at any size or in any state (its own styles, as drawn; never its reset defaults), since such a box can be laid out against something outside
 * `main` and escape its clip. Such a slide holds still.
 */
export function slideStaysInPage(tree: NodeTree, nodeId: string): boolean {
  const nodes = tree.nodes && typeof tree.nodes === 'object' ? tree.nodes : {};
  const reached = pageContainers(tree);
  const roots = new Set(Array.isArray(tree.rootIds) ? tree.rootIds : []);
  const parents = new Map<string, string>();
  for (const id of reached) {
    const n = nodes[id];
    if (n?.kind === 'element' && Array.isArray(n.children))
      for (const c of n.children) if (!roots.has(c) && !parents.has(c)) parents.set(c, id);
  }
  // Each container once: a tree edited by hand into a cycle ends the walk instead of going round it.
  const seen = new Set<string>();
  for (let id: string | undefined = nodeId; id !== undefined && !seen.has(id); id = parents.get(id)) {
    seen.add(id);
    const n = Object.hasOwn(nodes, id) ? nodes[id] : undefined;
    if (n?.kind === 'element' && placedOutOfFlow(n.styles)) return false;
  }
  return true;
}

/**
 * Where a container sits for scroll motion: `page` for an ordinary container of a page, which takes every preset, and
 * `nested` for one drawn as part of something else (a list's item, a placement's slot content, a component's design),
 * which takes NESTED_SCROLL_MOTIONS.
 */
export type ScrollMotionPlace = 'page' | 'nested';

/** The owners whose containers can move with the scroll: a page, and a component's design. */
export const scrollMotionOwner = (ownerKind: string): ownerKind is 'page' | 'component' =>
  ownerKind === 'page' || ownerKind === 'component';

/**
 * Every container of `ownerKind`'s `tree` that can move with the scroll, and where it sits (ScrollMotionPlace): each
 * element drawn from the tree's top level, through containers, lists, a slot's fallback and the content a placement
 * shows in its slots. A design's outer root is the placement's own element, where its entrance plays, and takes none;
 * nor does anything inside a carousel's track, which scrolls sideways. Nothing of another owner (a collection's
 * layout, the header or footer) takes any.
 */
export function scrollMotionPlaces(ownerKind: string, tree: NodeTree): ReadonlyMap<string, ScrollMotionPlace> {
  const out = new Map<string, ScrollMotionPlace>();
  if (!scrollMotionOwner(ownerKind)) return out;
  const nodes = tree.nodes && typeof tree.nodes === 'object' ? tree.nodes : {};
  const roots = Array.isArray(tree.rootIds) ? tree.rootIds : [];
  // Each node once: a tree edited by hand into a cycle, or a node listed twice, ends the walk.
  const seen = new Set<string>();
  const walk = (id: unknown, ordinary: boolean) => {
    if (typeof id !== 'string' || seen.has(id) || !Object.hasOwn(nodes, id)) return;
    seen.add(id);
    const n: GraphNode = nodes[id];
    if (!n) return;
    if (n.kind === 'element') {
      if (ownerKind === 'page' || !roots.includes(id)) out.set(id, ordinary ? 'page' : 'nested');
      // A carousel's track scrolls sideways, so what is inside it has no scroll of the page's to follow: its view
      // timeline would be the track's, which never moves along the page. The track itself moves as any container.
      if (n.carousel === true) return;
      if (Array.isArray(n.children)) for (const c of n.children) walk(c, ordinary);
    } else if (n.kind === 'repeat') {
      if (Array.isArray(n.children)) for (const c of n.children) walk(c, false);
    } else if (n.kind === 'slot') for (const c of slotFallback(n)) walk(c, false);
    else if (n.kind === 'instance' && n.slots && typeof n.slots === 'object')
      for (const ids of Object.values(n.slots)) if (Array.isArray(ids)) for (const c of ids) walk(c, false);
  };
  // Only a page's own containers are ordinary: everything in a design is drawn as part of its placement.
  for (const id of roots) walk(id, ownerKind === 'page');
  return out;
}

/** Where `nodeId` of `ownerKind`'s `tree` sits for scroll motion, or undefined when it can take none (scrollMotionPlaces). */
export function scrollMotionPlace(ownerKind: string, tree: NodeTree, nodeId: string): ScrollMotionPlace | undefined {
  return scrollMotionPlaces(ownerKind, tree).get(nodeId);
}

/** The presets a container at `place` takes. */
export const scrollMotionPresetsAt = (place: ScrollMotionPlace): readonly ScrollMotionPreset[] =>
  place === 'page' ? SCROLL_MOTION_PRESETS : NESTED_SCROLL_MOTIONS;

/** Whether a container at `place` takes `preset`. */
export const presetPlaysAt = (place: ScrollMotionPlace | undefined, preset: ScrollMotionPreset): boolean =>
  !!place && scrollMotionPresetsAt(place).includes(preset);

/**
 * The scroll motion `node` of `owner`'s `tree` plays, or none: a readable value, on a container that takes its preset
 * where it sits (scrollMotionPlaces), with no explicit entrance (`hasEntrance`, which comes first). A value anywhere
 * else (a slide moved into a list, a motion left on a design's root) is kept and does nothing, and refuses nothing.
 */
export function activeScrollMotion(
  ownerKind: string,
  tree: NodeTree,
  node: GraphNode | undefined,
  hasEntrance: boolean,
  /** The tree's places, when the caller has them already (scrollMotionPlaces). */
  places?: ReadonlyMap<string, ScrollMotionPlace>
): ScrollMotion | undefined {
  if (!scrollMotionOwner(ownerKind) || node?.kind !== 'element' || hasEntrance || !isScrollMotion(node.scrollMotion)) return undefined;
  const place = places ? places.get(node.id) : scrollMotionPlace(ownerKind, tree, node.id);
  return presetPlaysAt(place, node.scrollMotion.preset) ? node.scrollMotion : undefined;
}
