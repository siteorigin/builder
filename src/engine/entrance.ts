/**
 * Which entrance a section or container actually gets, and where that comes from (#3490): the one answer the
 * generator, Site styles, the Inspector and the AI all read.
 *
 * An explicit choice on the node or placement comes first, `none` included. Then the design's own choice for its root
 * (a placement's), `none` included. Then the site's motion style (its own, else its theme's default: catalogue/motion.ts), which reaches
 * only the top-level sections of a page or of a collection's entry or archive layout (#3506): never the shared header
 * or footer, a design's nodes, or anything nested (cards, list items, a section's containers).
 */
import type {
  AppearPreset,
  ComponentDefinition,
  ElementNode,
  EntranceEffect,
  InstanceNode,
  NodeTree,
  OwnerRef,
  ProjectState
} from '@shared/types';
import { isAppearPreset } from '@shared/types';
import { isScrollMotion, pageContainerReached } from '@shared/scroll-motion';
import { effectiveMotion } from '@catalogue/motion';
import { EngineError, designEntrance, entranceCapable, getTree } from './tree';

/**
 * Where an entrance comes from: chosen on the node or placement (`node`), turned off there (`off`), the design's
 * choice for its root (`design`), or the site's motion style (`site`), whether the site's own or its theme's default.
 */
export type EntranceSource = 'node' | 'off' | 'design' | 'site';

/**
 * A node's entrance and its source. A design or the site can choose `none` too: no preset, from there. Neither field
 * set: nothing chooses one (or the node can't take one: not a section or container, or a placement whose component
 * places no entrance). A design whose root is a heading can choose its word or line reveal (`words`, `lines`), which only it can.
 */
export type EntranceResolution =
  | { preset: AppearPreset; source: 'node' | 'site' }
  | { preset: EntranceEffect; source: 'design' }
  | { preset: undefined; source: 'off' | 'design' | 'site' | undefined };

const NOTHING: EntranceResolution = { preset: undefined, source: undefined };

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

/** The document `owner` names, or none when it is gone or has no tree (a code component). */
function treeOf(state: ProjectState, owner: OwnerRef): NodeTree | undefined {
  try {
    return getTree(state, owner);
  } catch (e) {
    if (e instanceof EngineError) return undefined;
    throw e;
  }
}

/** The element a design's root comes down to, through roots that place other designs; none for code. */
function rootElement(state: ProjectState, def: ComponentDefinition | undefined, depth = 0): ElementNode | undefined {
  if (!def || def.kind !== 'managed' || !def.tree || depth > 10) return undefined;
  const root = own(def.tree.nodes, def.tree.rootIds[0] ?? '');
  if (root?.kind === 'element') return root;
  return root?.kind === 'instance' ? rootElement(state, own(state.components, root.definitionId), depth + 1) : undefined;
}

/** The documents whose top-level sections the site's motion style reaches: pages and a collection's two layouts. */
const SITE_MOTION_OWNERS: ReadonlySet<OwnerRef['kind']> = new Set(['page', 'template', 'archive']);

/**
 * Whether the site's motion style reaches `node`: one of the top-level sections of a page (drafts included) or of a
 * collection's entry or archive layout, a content container or a section placement. A menu (`nav`), a dialog or drawer, and a block a component inserts as an element
 * inside a layout (a card) are no sections, wherever they sit.
 */
function takesSiteMotion(state: ProjectState, owner: OwnerRef, tree: NodeTree, node: ElementNode | InstanceNode): boolean {
  if (!SITE_MOTION_OWNERS.has(owner.kind) || !tree.rootIds.includes(node.id)) return false;
  if (node.kind === 'element') return node.tag !== 'nav' && node.overlay === undefined;
  const def = own(state.components, node.definitionId);
  // The author's own word for what it is, never one read from where its other placements sit.
  if (def?.insertAs === 'element') return false;
  return rootElement(state, def)?.tag !== 'nav';
}

/**
 * The entrance the section or container `nodeId` of `owner` gets, and its source (see the module comment). Pure: it
 * reads the project as it is and nothing else, so a design's node answers for the design (a placement answers for
 * itself, through its design's root). A placement whose component can't place an entrance (see entranceCapable) gets
 * none from anywhere, as the site shows; a value the editor does not know (a hand edit) is no choice.
 */
export function resolveEntrance(state: ProjectState, owner: OwnerRef, nodeId: string): EntranceResolution {
  const found = entranceNode(state, owner, nodeId);
  if (!found) return NOTHING;
  if (isAppearPreset(found.node.appear)) return { preset: found.node.appear, source: 'node' };
  if (found.node.appear === 'none') return { preset: undefined, source: 'off' };
  return inherited(state, owner, found);
}

/**
 * What `nodeId` gets with no choice of its own: its design's entrance, else the site's. This is what following gives,
 * whatever the node has chosen now.
 */
export function inheritedEntrance(state: ProjectState, owner: OwnerRef, nodeId: string): EntranceResolution {
  const found = entranceNode(state, owner, nodeId);
  return found ? inherited(state, owner, found) : NOTHING;
}

type Found = { tree: NodeTree; node: ElementNode | InstanceNode; def: ComponentDefinition | undefined };

/** The section or container `nodeId` names, when it can take an entrance. */
function entranceNode(state: ProjectState, owner: OwnerRef, nodeId: string): Found | undefined {
  const tree = treeOf(state, owner);
  const node = tree ? own(tree.nodes, nodeId) : undefined;
  if (!tree || (node?.kind !== 'element' && node?.kind !== 'instance')) return undefined;
  const def = node.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
  if (node.kind === 'instance' && !entranceCapable(state, def)) return undefined;
  return { tree, node, def };
}

function inherited(state: ProjectState, owner: OwnerRef, { tree, node, def }: Found): EntranceResolution {
  // A page's container that rises with the scroll (#5051) takes no entrance from the site: the two would both move it.
  if (owner.kind === 'page' && node.kind === 'element' && isScrollMotion(node.scrollMotion) && pageContainerReached(tree, node.id))
    return NOTHING;
  const design = node.kind === 'instance' ? designEntrance(state, def) : undefined;
  if (design) return design === 'none' ? { preset: undefined, source: 'design' } : { preset: design, source: 'design' };
  const motion = effectiveMotion(state);
  if (!motion || !takesSiteMotion(state, owner, tree, node)) return NOTHING;
  return motion.entrance === 'none' ? { preset: undefined, source: 'site' } : { preset: motion.entrance, source: 'site' };
}
