/**
 * First-party themes' code sections as the Markdown copies read them (#1350, #3807, #4984). A section is code, so nothing in a
 * design says what it shows; its theme says instead, in its manifest's `outline` (docs/themes.md,
 * shared/section-outline.ts): the words it shows, in the order it shows them, inside the elements that make them
 * headings, lists, list items, quotes and links, with the conditions that decide whether they render beyond having
 * words. Its elements carry the
 * node IDs of the parts the markup styles, so a part its placement hides at every size is left out with everything
 * inside it (hiddenInDesignEverywhere), as the website leaves it out. Nothing else of the markup is there: no styles,
 * pictures, icons, controls (tabs, toggles, filters) or decoration (a window frame's title, a speaker's initials).
 *
 * An outline is read only for a definition that renders exactly as one a first-party release ships (committed to this
 * repository, or installed with SiteOrigin's signature: bundledRendering, its editor markers taken out or not), and
 * from the loaded release's own copy of that definition: a copy made unique, one from an unsigned installed release or
 * a development build, or one changed from what its release ships decides in its own code what it shows, which is
 * unknown, whatever it declares. tests/unit/shipped-outlines.test.ts holds every committed release's outlines to its
 * markup.
 *
 * The Markdown copies read every first-party theme's outlines (bundledOutline). Search and the checks still read only
 * Foundation's (shippedOutline, shippedButtonsOutline), whose other features they know by component ID.
 */
import type { ComponentDefinition, GraphNode, NodeTree, ProjectState, TextTag } from '@shared/types';
import { bundledCodes, bundledRendering, fromFoundation } from '@engine/shipped-copy';
import { packsGeneration } from '@catalogue/index';
import { outlineTree, type OutlineFlags } from '@shared/section-outline';
import { itemHeadingFor } from '@shared/item-heading';
import { derived, isTracked } from './cache';

/** What each node of a design made from an outline says beyond the managed node it is, by the node itself. */
const FLAGS = new WeakMap<GraphNode, OutlineFlags>();

/** The design's nodes for each first-party definition's outline, made once: their identity is what FLAGS is kept by. */
const TREES = new WeakMap<ComponentDefinition, NodeTree>();

/** The nodes `shipped`'s outline stands for, with their flags registered. */
function treeOf(shipped: ComponentDefinition): NodeTree | undefined {
  if (!shipped.outline) return undefined;
  let tree = TREES.get(shipped);
  if (!tree) {
    const made = outlineTree(shipped.outline);
    tree = made.tree;
    for (const [id, flags] of made.flags) FLAGS.set(tree.nodes[id], flags);
    TREES.set(shipped, tree);
  }
  return tree;
}

/**
 * The tag a node of a section's outline renders with when it is an item's title: one level below the placement's
 * `headingLevel` (`h2` when it has none it can use), and Heading 6 at most. Undefined for any other node, and for a
 * node of any other design, even one with the same IDs.
 */
export function itemHeadingTag(n: GraphNode, props: Readonly<Record<string, unknown>> | undefined): TextTag | undefined {
  return FLAGS.get(n)?.itemHeading ? (itemHeadingFor(props?.headingLevel) as TextTag) : undefined;
}

/** Whether a node of a section's outline is a heading only in the Markdown copies, not in its markup (a step's title on a button). */
export const headingInMarkdownOnly = (n: GraphNode): boolean => !!FLAGS.get(n)?.headingInMarkdownOnly;

/**
 * The list whose chosen item alone shows a node of a section's outline, if it is one of those: a tab's panel, kept in
 * the page but hidden until a visitor chooses its tab. The Markdown copies read them all; the heading outline reads
 * the first, as a screen reader finds the page.
 */
export const shownWhenChosen = (n: GraphNode): string | undefined => FLAGS.get(n)?.shownWhenChosen;

/** The design `outline` makes for `def`: its own ID, properties and parts, and the outline's nodes. */
function designOf(def: ComponentDefinition, tree: NodeTree): ComponentDefinition {
  const { source: _source, sourcePath: _sourcePath, outline: _outline, ...rest } = def;
  return { ...rest, kind: 'managed', tree };
}

/**
 * The design `def`'s own outline makes, whoever's definition it is: for the release check, which holds a release's
 * declarations to its markup. Undefined when it declares none.
 */
export function outlineOf(def: ComponentDefinition): ComponentDefinition | undefined {
  const tree = treeOf(def);
  return tree ? designOf(def, tree) : undefined;
}

type Which = 'outline' | 'buttons';

/** The design `def` is read as (`outline`), or its buttons alone are (`buttons`), when it renders as a first-party definition that declares one. */
function designFor(def: ComponentDefinition, which: Which): ComponentDefinition | null {
  const shipped = bundledRendering(def);
  const outline = shipped?.outline;
  if (!shipped || !outline || (which === 'buttons') !== !!outline.buttonsOnly) return null;
  const tree = treeOf(shipped);
  return tree ? designOf(def, tree) : null;
}

/** The design `state`'s definition `id` is read as, or null; a function of the ID alone, for a derived value. */
const designById = (id: string, which: Which) => (s: ProjectState) => {
  const def = Object.hasOwn(s.components, id) ? s.components[id] : undefined;
  return def ? designFor(def, which) : null;
};

/** Each definition's design worked out outside a cached run, under the packs it was worked out from. */
const made: Record<Which, WeakMap<ComponentDefinition, { packs: number; design: ComponentDefinition | null }>> = {
  outline: new WeakMap(),
  buttons: new WeakMap()
};

/** The design `def` is read as, cached as bundledOutline says. */
function cachedDesign(state: ProjectState, def: ComponentDefinition, which: Which): ComponentDefinition | undefined {
  // Only a first-party theme's code that declares one could have one, of whichever release on this computer it is from
  // (#5352). Asked of its IDs alone, so a cached run records what it reads whatever the section holds now: whether it
  // renders exactly as that code is designFor's to say.
  if (!bundledCodes(def).some((c) => !!c.outline && (which === 'buttons') === !!c.outline.buttonsOnly)) return undefined;
  if (isTracked(state))
    return derived(state, `${which === 'outline' ? 'bundledOutline' : 'bundledButtons'}:${def.id}`, designById(def.id, which)) ?? undefined;
  const packs = packsGeneration();
  let hit = made[which].get(def);
  if (hit?.packs !== packs) made[which].set(def, (hit = { packs, design: designFor(def, which) }));
  return hit.design ?? undefined;
}

/**
 * The managed design a first-party theme's section of `state` is read as for its Markdown, with the section's own ID,
 * properties and parts. Undefined for any other definition, for one not exactly as its release ships it, and for a
 * section whose theme declares no outline. In a cached run it is the run's derived value for the definition, so every file
 * that reads it depends on what went into it; otherwise it is kept for each definition object, which a change
 * replaces, until the packs are replaced.
 */
export const bundledOutline = (state: ProjectState, def: ComponentDefinition): ComponentDefinition | undefined =>
  cachedDesign(state, def, 'outline');

/** bundledOutline, for one of Foundation's sections only: what search and the checks read, as they know its other features. */
export const shippedOutline = (state: ProjectState, def: ComponentDefinition): ComponentDefinition | undefined =>
  fromFoundation(def) ? bundledOutline(state, def) : undefined;

/**
 * The design a shipped Foundation section's buttons are read through: its outline, or for a section the Markdown
 * copies write another way, an outline of its buttons alone (`buttonsOnly`). Undefined as for shippedOutline.
 */
export const shippedButtonsOutline = (state: ProjectState, def: ComponentDefinition): ComponentDefinition | undefined =>
  fromFoundation(def) ? (bundledOutline(state, def) ?? cachedDesign(state, def, 'buttons')) : undefined;
