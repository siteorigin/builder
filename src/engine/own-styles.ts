/**
 * The elements across the site that keep style values of their own (#4083): what a change to Site styles leaves as
 * it is wherever it isn't a site style itself. A basic element's are its rules changed since it started (#4172), or
 * for a node of a copied theme design, its rules that differ from the theme's; a placement's are its overrides, per
 * part and per single item; a project design's looks' are their rules. Theme designs are fixed data, so only the
 * project's own designs are read.
 */
import { catalogueComponent } from '@catalogue/index';
import { changedStyles, ruleToken, startStylesOf } from '@shared/start-styles';
import { liveItemStyles, placementItems } from '@shared/item-styles';
import { refLabel } from '@shared/model';
import { hasArchivePages } from '@shared/collections';
import { tokenVar } from '@shared/styles';
import { isFilterValue, filterColors } from '@shared/filters';
import { isBackgroundImageValue } from '@shared/background-image';
import { variantOptions } from '@shared/variants';
import type {
  ComponentDefinition,
  GraphNode,
  InstanceNode,
  OwnerRef,
  ProjectState,
  ResponsiveStyles,
  StyleScopeKey,
  StyleValue
} from '@shared/types';
import { allTrees } from './tree';
import { declaredTokens } from './tokens';

/**
 * How a rule's value relates to Site styles: it names a site style (`token`), follows the site style its placement
 * chooses for the component (`prop`), is a value of its own (`custom`), or takes away a style the element started with.
 */
export type OwnStyleSource = 'token' | 'prop' | 'custom' | 'removed';

export interface OwnStyleRule {
  /** The size, and interactive state, the rule is stored under. */
  key: StyleScopeKey;
  prop: string;
  source: OwnStyleSource;
  /** The site style it names, for `token`. */
  token?: string;
}

/** One element, or one part of a placement, or one item's part, with the style values it keeps. */
export interface OwnStyleEntry {
  owner: OwnerRef;
  /** Where it is: the page's title, "Header", "Posts layout", a component's name. */
  ownerLabel: string;
  nodeId: string;
  /** What it is called where it is: the element's name, or the placement's for one of its parts. */
  label: string;
  /** A placement's part ('root' for the placement itself); none for a basic element. */
  partId?: string;
  /** The part's name, for a part other than the placement itself. */
  partLabel?: string;
  /** One item of a list the part repeats over, styled on its own. */
  itemId?: string;
  /** Its place in that list, counted from 1. */
  itemNumber?: number;
  /** One look of a project design (an option on one of its axes), whose rules these are. */
  look?: { axis: string; variant: string; label: string };
  rules: OwnStyleRule[];
}

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

/** The site styles a value reads by their variables (`var(--so-color-primary)`), in a literal, a scrim or a drop shadow. */
function varTokens(state: ProjectState, value: StyleValue): string[] {
  const texts = isFilterValue(value) ? filterColors(value) : isBackgroundImageValue(value) ? [value.scrim] : [value];
  const names = texts.flatMap((t) => (typeof t === 'string' ? [...t.matchAll(/var\(\s*(--so-[A-Za-z0-9-]+)/g)].map((m) => m[1]) : []));
  if (!names.length) return [];
  const byVar = new Map(declaredTokens(state).map((t) => [tokenVar(t.id), t.id]));
  return names.flatMap((n) => (byVar.has(n) ? [byVar.get(n)!] : []));
}

function sourceOf(state: ProjectState, prop: string, value: StyleValue | null): Pick<OwnStyleRule, 'source' | 'token'> {
  if (value === null) return { source: 'removed' };
  const token = ruleToken(prop, value) ?? varTokens(state, value)[0];
  if (token) return { source: 'token', token };
  if (value && typeof value === 'object' && '$prop' in value) return { source: 'prop' };
  return { source: 'custom' };
}

const rulesOf = (
  state: ProjectState,
  styles: Partial<Record<string, Record<string, StyleValue | null> | undefined>> | undefined
): OwnStyleRule[] =>
  Object.entries(styles ?? {}).flatMap(([key, sc]) =>
    Object.entries(sc ?? {}).map(([prop, value]) => ({ key: key as StyleScopeKey, prop, ...sourceOf(state, prop, value) }))
  );

/**
 * A node's styles that differ from a theme design it was copied from, as the Inspector shows them as changes
 * (inspector/definition-node): rules set or changed there, compared with the theme's own rules for that node.
 */
export function changedFromDesign(styles: ResponsiveStyles | undefined, original: ResponsiveStyles): ResponsiveStyles {
  return Object.fromEntries(
    Object.entries(styles ?? {})
      .map(([sc, vals]) => [
        sc,
        Object.fromEntries(
          Object.entries(vals ?? {}).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(original[sc as StyleScopeKey]?.[k]))
        )
      ])
      .filter(([, vals]) => Object.keys(vals as object).length)
  );
}

/**
 * The theme design a project design was copied from: the one its contract names (Edit everywhere keeps it), else the
 * theme's design it was made a copy of (Make unique gives the copy a contract of its own).
 */
export function originalDesign(state: ProjectState, def: ComponentDefinition | undefined): ComponentDefinition | undefined {
  if (!def) return undefined;
  const byContract = def.componentId ? catalogueComponent(state.site.themeId, def.componentId) : undefined;
  if (byContract) return byContract;
  const from = def.provenance?.forkedFrom;
  const source = from && from !== def.id ? own(state.components, from) : undefined;
  if (source?.owner !== 'theme') return undefined;
  return (source.componentId ? catalogueComponent(state.site.themeId, source.componentId) : undefined) ?? source;
}

/** The theme's own rules for a node of a project design copied from one, when the theme still has that node. */
export function designOriginal(state: ProjectState, def: ComponentDefinition | undefined, nodeId: string): ResponsiveStyles | undefined {
  return originalDesign(state, def)?.tree?.nodes[nodeId]?.styles;
}

/** The project design an owner is, when it is one: a theme's design is never changed in place, so it has none. */
const projectDesign = (state: ProjectState, owner: OwnerRef): ComponentDefinition | undefined => {
  if (owner.kind !== 'component') return undefined;
  const def = own(state.components, owner.id);
  return def?.owner === 'project' ? def : undefined;
};

/** A basic element's own rules: changed since it started, or from the theme design it was copied from. */
function elementRules(state: ProjectState, owner: OwnerRef, node: GraphNode): OwnStyleRule[] {
  const original = designOriginal(state, owner.kind === 'component' ? own(state.components, owner.id) : undefined, node.id);
  return rulesOf(state, original ? changedFromDesign(node.styles, original) : changedStyles(node.styles, startStylesOf(node)));
}

/** The parts a placement can style: the placement itself and each part its component declares. */
const styledPart = (def: ComponentDefinition, partId: string) => partId === 'root' || !!own(def.parts, partId);

type NodeOwnStyles = Array<Pick<OwnStyleEntry, 'partId' | 'itemId' | 'itemNumber' | 'look' | 'rules'>>;

/** A design's own looks' rules for one of its nodes: a project design's alone, against its theme's for a copy. */
function lookRules(state: ProjectState, owner: OwnerRef, nodeId: string): NodeOwnStyles {
  const def = projectDesign(state, owner);
  if (!def) return [];
  const original = originalDesign(state, def);
  return variantOptions(def).flatMap(({ axis, id, option }) => {
    const styles = own(option.styles, nodeId);
    if (!styles) return [];
    const was = original ? own(own(original.variantAxes?.[axis]?.options, id)?.styles, nodeId) : undefined;
    const rules = rulesOf(state, original ? changedFromDesign(styles, was ?? {}) : styles);
    return rules.length ? [{ look: { axis, variant: id, label: option.label || id }, rules }] : [];
  });
}

/** Computed once for a node as long as what it reads stays the same: Layers asks for every row it draws. */
const cache = new WeakMap<GraphNode, { key: string; components: unknown; tokens: unknown; collections: unknown; result: NodeOwnStyles }>();

/**
 * One node's own style values, as entries without where they are: a basic element's own and then its design's looks',
 * or a placement's per part (the placement itself first) and then per item. Nothing for a node with none, nor for a
 * list's loop or a slot's outlet, which draw no element of their own.
 */
export function nodeOwnStyles(state: ProjectState, owner: OwnerRef, node: GraphNode): NodeOwnStyles {
  const key = `${owner.kind}:${owner.id}:${state.site.themeId}`;
  const hit = cache.get(node);
  if (hit && hit.key === key && hit.components === state.components && hit.tokens === state.tokens && hit.collections === state.collections)
    return hit.result;
  const result = computeOwnStyles(state, owner, node);
  cache.set(node, { key, components: state.components, tokens: state.tokens, collections: state.collections, result });
  return result;
}

function computeOwnStyles(state: ProjectState, owner: OwnerRef, node: GraphNode): NodeOwnStyles {
  if (node.kind === 'repeat' || node.kind === 'slot') return [];
  if (node.kind !== 'instance') {
    const rules = elementRules(state, owner, node);
    return [...(rules.length ? [{ rules }] : []), ...lookRules(state, owner, node.id)];
  }
  const def = own(state.components, node.definitionId);
  if (!def) return [];
  const out: NodeOwnStyles = [];
  const parts = Object.keys(node.overrides ?? {}).sort((a, b) => (a === 'root' ? -1 : b === 'root' ? 1 : 0));
  for (const partId of parts) {
    if (!styledPart(def, partId)) continue;
    const rules = rulesOf(state, own(node.overrides, partId));
    if (rules.length) out.push({ partId, rules });
  }
  // One item's styles are set on a page's placement, never in a design: there the part is styled for every item.
  if (owner.kind === 'component') return out;
  for (const partId of Object.keys(node.itemOverrides ?? {})) {
    if (!styledPart(def, partId)) continue;
    const live = liveItemStyles(def, node as InstanceNode, partId);
    // A list connected to a collection shows its entries, which take no item styles: its own items wait unshown.
    if (!live || Object.hasOwn(node.listSources ?? {}, live.list)) continue;
    // Only items the list still shows: a departed item's styles style nothing.
    placementItems(def, node, live.list).forEach((item, i) => {
      const rules = rulesOf(state, own(live.items, item.id));
      if (rules.length) out.push({ partId, itemId: item.id, itemNumber: i + 1, rules });
    });
  }
  return out;
}

/** Whether a node keeps any style value of its own (a placement: on any of its parts or items). */
export const hasOwnStyles = (state: ProjectState, owner: OwnerRef, node: GraphNode): boolean =>
  nodeOwnStyles(state, owner, node).length > 0;

/** Whether a tree is one the site shows: a collection's index layout only while its index pages are on. */
const shown = (state: ProjectState, owner: OwnerRef) =>
  owner.kind !== 'archive' || hasArchivePages(own(state.collections ?? {}, owner.id)?.settings);

/**
 * Every element across the site that keeps style values of its own, where it is: the shared header and footer,
 * the pages, the collection layouts, then the project's own component designs, each in its tree's order.
 */
export function ownStyleChanges(state: ProjectState): OwnStyleEntry[] {
  const out: OwnStyleEntry[] = [];
  for (const t of allTrees(state)) {
    // A theme's design is its own, fixed: only its placements' changes are the project's, listed where they are placed.
    if (t.owner.kind === 'component' && !projectDesign(state, t.owner)) continue;
    if (!shown(state, t.owner)) continue;
    for (const id of treeOrder(t.tree)) {
      const node = t.tree.nodes[id];
      for (const e of nodeOwnStyles(state, t.owner, node)) {
        const label = refLabel(state, { owner: t.owner, instancePath: [], nodeId: node.id });
        const def = node.kind === 'instance' ? own(state.components, node.definitionId) : undefined;
        const partLabel = e.partId && e.partId !== 'root' ? (own(def?.parts, e.partId)?.label ?? e.partId) : undefined;
        out.push({ owner: t.owner, ownerLabel: t.label, nodeId: node.id, label, ...(partLabel ? { partLabel } : {}), ...e });
      }
    }
  }
  return out;
}

/** A tree's nodes from the top down, as Layers lists them: a node no root reaches shows nowhere. */
function treeOrder(tree: { nodes: Record<string, GraphNode>; rootIds: string[] }): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const visit = (id: string) => {
    if (seen.has(id) || !Object.hasOwn(tree.nodes, id)) return;
    seen.add(id);
    out.push(id);
    for (const c of childIds(tree.nodes[id])) visit(c);
  };
  for (const id of tree.rootIds) visit(id);
  return out;
}

/** The nodes a node holds, in order: its children, and a placement's slots' contents. */
function childIds(node: GraphNode): string[] {
  const out: string[] = [];
  if ('children' in node && Array.isArray(node.children)) out.push(...node.children);
  if (node.kind === 'instance' && node.slots) for (const ids of Object.values(node.slots)) if (Array.isArray(ids)) out.push(...ids);
  return out;
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The values a set of rules keeps, in words, custom values first since a change to Site styles passes them by: "2 custom
 * values and 1 site style", "1 site style", "1 starting style taken away".
 */
export function ownStylesWords(rules: readonly OwnStyleRule[]): string {
  const custom = rules.filter((r) => r.source === 'custom').length;
  const site = rules.filter((r) => r.source === 'token' || r.source === 'prop').length;
  const removed = rules.filter((r) => r.source === 'removed').length;
  const parts = [
    custom ? counted(custom, 'custom value', 'custom values') : '',
    site ? counted(site, 'site style', 'site styles') : '',
    removed ? counted(removed, 'starting style taken away', 'starting styles taken away') : ''
  ].filter(Boolean);
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
