import {
  isBinding,
  type ComponentDefinition,
  type InstanceNode,
  type ListItem,
  type OwnerRef,
  type ProjectState,
  type PropSchema,
  type ThemeLock
} from '@shared/types';
import { findSiteTheme, findTheme, type ThemePack, siteTheme } from '@catalogue/index';
import { newId, stableHash } from '@shared/ids';
import { definitionHash } from '@shared/definition-hash';
import { findVariant } from '@shared/variants';
import { hasConditionalDefaults } from '@shared/prop-rules';

export { definitionHash };

export function clone<T>(v: T): T {
  return structuredClone(v);
}

/**
 * What a project's theme lock records for `def`, installed from `pack` as it ships it (ThemeLock.components): its
 * component ID, the release's version and the definition's hash, and for an installed release, the release itself by
 * its theme's ID and digest (#5352), which keeps it kept for the project once a newer one replaces it (as the lock's
 * theme pin does for the project's own theme, themeLockEntry). A release this copy of the app was built with, or a
 * development release, is never kept, so it is pinned by none.
 */
export function componentLockEntry(pack: ThemePack, def: ComponentDefinition): ThemeLock['components'][string] {
  return {
    componentId: def.componentId,
    version: pack.version,
    hash: definitionHash(def),
    ...(pack.source === 'user' && pack.digest ? { theme: pack.id, digest: pack.digest } : {})
  };
}

/**
 * Copy a catalogue component (and its dependency closure) into the project. Returns the definition ID. The component
 * comes from the site's theme unless `packId` names another installed theme: a site may place any installed theme's
 * components, which read the site's own tokens and base styles (the theme contract, CORE_TOKEN_IDS).
 */
export function installComponent(state: ProjectState, componentId: string, packId: string = state.site.themeId): string {
  // The site's own theme's from the release the project adopted (#5351), not a newer one installed since.
  const pack = packId === state.site.themeId ? siteTheme(state) : findTheme(packId);
  if (!pack) throw new Error(`The theme "${packId}" is not installed.`);
  const src = pack.components.find((c) => c.componentId === componentId);
  if (!src) throw new Error(`Unknown component "${componentId}" in theme ${pack.id}.`);
  if (!state.components[src.id]) {
    const def = clone(src);
    state.components[def.id] = def;
    state.themeLock.components[def.id] = componentLockEntry(pack, src);
    for (const dep of def.dependencies ?? []) {
      const depDef = pack.components.find((c) => c.id === dep);
      if (depDef) installComponent(state, depDef.componentId, pack.id);
    }
  }
  return src.id;
}

/**
 * A definition of the site's theme by its ID, from the project when it is installed, else from the theme's catalogue:
 * what an operation that copies a theme component it hasn't placed yet would install (component.duplicate).
 */
export function themeDefinition(state: ProjectState, id: string): ComponentDefinition | undefined {
  if (Object.hasOwn(state.components, id)) return state.components[id];
  return siteTheme(state).components.find((d) => d.id === id);
}

/**
 * A component of the site's own theme the project has not installed, by its ID: one the Components tab lists from the
 * theme's catalogue (#3473), which a copy of it installs where it is pasted. Never a default theme's in place of a
 * site's theme this app doesn't have, nor one the project has.
 */
export function catalogueDefinition(state: ProjectState, id: string): ComponentDefinition | undefined {
  if (Object.hasOwn(state.components, id)) return undefined;
  return findSiteTheme(state)?.components.find((d) => d.id === id);
}

/** The project's definition by its ID, installing it (with what it needs) from the site's theme when only the catalogue has it. */
export function installedDefinition(state: ProjectState, id: string): ComponentDefinition | undefined {
  if (Object.hasOwn(state.components, id)) return state.components[id];
  const src = themeDefinition(state, id);
  return src ? state.components[installComponent(state, src.componentId)] : undefined;
}

/** The installed pack a theme definition came from: its provenance, else the site's theme. */
export function definitionPack(state: ProjectState, def: ComponentDefinition): string {
  return def.provenance?.pack ?? state.site.themeId;
}

/** Give list items new IDs (used for new instances and duplicates). */
export function freshListIds(schema: Record<string, PropSchema>, props: Record<string, unknown>): Record<string, unknown> {
  const out = { ...props };
  for (const [k, s] of Object.entries(schema)) {
    if (s.type === 'list' && Array.isArray(out[k])) out[k] = (out[k] as ListItem[]).map((it) => ({ ...clone(it), id: newId('i') }));
  }
  return out;
}

/**
 * The ID a list's default item takes in one placement's own copy of the list: its own, so no two placements share
 * one, and worked out again from the default's ID, so an edit sent with the ID the definition gives the item still
 * finds it (see placedItemIndex).
 */
export function placedItemId(owner: OwnerRef, nodeId: string, itemId: string): string {
  const at = `${owner.kind}:${owner.id}:${nodeId}`;
  return `i_${stableHash(`${at}\u0000${itemId}`)}${stableHash(`${itemId}\u0000${at}`)}`;
}

/**
 * One placement's own copy of a list's default items, each under its placedItemId. Should two copies ever work out
 * to the same ID, the later one takes a random one, so the list stays valid.
 */
export function placedDefaultItems(owner: OwnerRef, node: InstanceNode, items: unknown): ListItem[] {
  const taken = new Set<string>();
  return (Array.isArray(items) ? (items as ListItem[]) : []).map((it) => {
    let id = placedItemId(owner, node.id, it.id);
    if (taken.has(id)) id = newId('i');
    taken.add(id);
    return { ...clone(it), id };
  });
}

/** Where an item is in a placement's own list: by its own ID, or by the ID of the default item it was copied from. */
export function placedItemIndex(list: readonly ListItem[], owner: OwnerRef, nodeId: string, itemId: string): number {
  const at = list.findIndex((it) => it?.id === itemId);
  if (at >= 0) return at;
  const copy = placedItemId(owner, nodeId, itemId);
  return list.findIndex((it) => it?.id === copy);
}

export function defaultProps(def: ComponentDefinition): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, s] of Object.entries(def.properties)) {
    // A computed list stores nothing: its items come from a collection's entries wherever it is placed.
    if (s.type === 'list' && s.feed) continue;
    out[k] = clone(s.default);
  }
  return out;
}

/**
 * What a new placement stores before any value of its own. A theme's placement starts with a copy of every default,
 * its sample content. A project component's placement stores only its lists, whose items carry IDs each placement
 * owns: every other property follows the component's current default until the placement sets its own (#2831).
 */
export function startingProps(def: ComponentDefinition): Record<string, unknown> {
  const all = defaultProps(def);
  // A setting whose default follows the placement's variant or another setting (#4531) is never copied: a copy would
  // stand in for every branch.
  if (def.owner !== 'project') return Object.fromEntries(Object.entries(all).filter(([k]) => !hasConditionalDefaults(def.properties[k])));
  return Object.fromEntries(Object.entries(all).filter(([k]) => def.properties[k].type === 'list'));
}

/**
 * Whether a placement's property is one that follows its component's default while it has no value of its own, and
 * goes back to it on reset: a project component's property other than a list, or any component's setting with
 * conditional defaults (#4531), when the design does not pass it in.
 */
export function inheritsDefault(def: ComponentDefinition, prop: string, props: Record<string, unknown>): boolean {
  if (!Object.hasOwn(def.properties, prop) || def.properties[prop].type === 'list') return false;
  if (def.owner !== 'project' && !hasConditionalDefaults(def.properties[prop])) return false;
  return !isBinding(props[prop]);
}

export function makeInstance(
  def: ComponentDefinition,
  props: Record<string, unknown> = {},
  variants?: string | Record<string, string>
): InstanceNode {
  const merged = { ...startingProps(def), ...clone(props) };
  const node: InstanceNode = {
    id: newId('n'),
    kind: 'instance',
    definitionId: def.id,
    props: freshListIds(def.properties, merged)
  };
  if (typeof variants === 'string') {
    const found = findVariant(def, variants);
    if (!('error' in found)) node.variants = { [found.axis]: found.id };
  } else if (variants && Object.keys(variants).length) node.variants = { ...variants };
  return node;
}
