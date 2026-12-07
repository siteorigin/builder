/**
 * The shop sections of a site (#3220): the native Shopify components that read the store themselves and say what came
 * of it (a Product grid, Product card, Collection grid, Product search or Product details, or a copy of one), told apart
 * by their code naming the shop runtime's status note. A block that shows part of one (a price, a gallery, filters)
 * reads the section around it, and is not one.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';

/** A module path that names the shop runtime's status note, however the path leads to it. */
const NAMES_SHOP_NOTE = /['"`][^'"`\n]*\/ShopNote\.svelte['"`]/;

/** Whether a component is a shop section: its code names the shop runtime's status note. */
export const isShopSection = (def: ComponentDefinition): boolean =>
  def.kind === 'code' && typeof def.source === 'string' && NAMES_SHOP_NOTE.test(def.source);

/** A shop section a placement shows: the design nodes that lead to it (none when the placement is the section), and its component. */
export interface ShopSectionAt {
  path: string[];
  def: ComponentDefinition;
}

/**
 * The shop sections a placement of `def` shows: itself when it is one, else each one its design holds, at any depth,
 * once for each place the design shows it. A design that holds itself shows nothing more.
 */
export function shopSectionsIn(state: ProjectState, def: ComponentDefinition, seen: ReadonlySet<string> = new Set()): ShopSectionAt[] {
  if (isShopSection(def)) return [{ path: [], def }];
  if (!def.tree || seen.has(def.id)) return [];
  const inner = new Set(seen).add(def.id);
  return Object.values(def.tree.nodes).flatMap((n) =>
    n.kind === 'instance' && Object.hasOwn(state.components, n.definitionId)
      ? shopSectionsIn(state, state.components[n.definitionId], inner).map((at) => ({ ...at, path: [n.id, ...at.path] }))
      : []
  );
}
