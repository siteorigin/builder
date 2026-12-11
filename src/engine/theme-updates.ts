/**
 * Picking up newer theme component definitions in an existing project.
 *
 * A project keeps its own copy of every theme component it uses, so a fix to a theme reaches new projects only.
 * An installed definition may be replaced by the theme's current one when all of this holds:
 * - it is still theme data: owned by the theme and matching the hash recorded when it was installed, so neither
 *   forks nor files edited by hand are ever touched;
 * - no project component is built on it, directly or through other components, since those were designed
 *   against the version they have;
 * - neither version places another component: nested theme components only make sense as a matched set;
 * - the new version keeps the public contract its placements rely on, and accepts the content they hold.
 */
import type { ComponentDefinition, GraphNode, InstanceNode, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { conditionRef, repeatProp, isBinding, isBindingRef, sameValueType, slotChildren, slotFallback } from '@shared/types';
import type { Op } from '@shared/ops';
import type { ApplyContext } from './apply-types';
import { adoptedRelease, findTheme, themeLockEntry, themePinProblem, findSiteTheme } from '@catalogue/index';
import { PACK_VERSION_RE, comparePackVersions, type ThemePack } from '@catalogue/pack';
import { definitionHash } from '@shared/definition-hash';
import { variantOptions } from '@shared/variants';
import { clone, componentLockEntry } from './install';
import { EngineError, childLists, displayName, fail, getTree, instancesOf, subtreeIds } from './tree';
import { slotFill } from './slots';
import { codeNeeds, directDependencies } from './definitions';
import { normalizeProp, refuseTopLevelGrowth } from './values';
import { cardKey, cardLinkProblems, type CardProblem } from '@engine/card-links';
import { normalizeConnection } from '@shared/collection-rows';
import { slotIdent } from '@shared/component-names';
import { liveItemStyles, placementItems, repeatedPartList } from '@shared/item-styles';
import { inheritedValues } from './inherited-values';
import { themeUpdatePreview, type ThemeUpdatePreview } from './theme-update-changes';
import { collectionSourceProblems } from './collection-sources';
import { entryBindingProblems } from './entry-bindings';
import { bindingSlots } from './schema';
import { projectFontFamilies, siteChoosesFamily, stackUsesFamily } from '@shared/fonts';
import { cssVarTexts, forEachTokenPropRef, forEachTokenRef, literalTokenUses } from './tokens';
import { siteMotion } from '@shared/motion';

/** How the code check reads a code component's source (ApplyContext['codeNames']). */
type CodeReader = ApplyContext['codeNames'];

function own<T>(rec: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

/** Values placements on pages and in the shell set for a property (or for one field of a list's items). */
function usedValues(state: ProjectState, defId: string, prop: string, field?: string): unknown[] {
  const out = new Set<unknown>();
  // Placements inside project components stay pinned to the old definition, so only pages and the shell count.
  for (const { node, owner } of instancesOf(state, defId)) {
    if (owner.kind === 'component') continue;
    const v = node.props[prop];
    if (v === undefined || isBinding(v)) continue;
    if (field === undefined) out.add(v);
    else if (Array.isArray(v))
      for (const it of v as Array<Record<string, unknown>>) if (it?.[field] !== undefined && !isBinding(it[field])) out.add(it[field]);
  }
  return [...out];
}

/**
 * Why `next` cannot stand in for `def` in this project: each entry names a contract it breaks. `placed` gives a
 * placement as it will stand with `next` (the values it keeps from `def`), where that differs from how it stands now.
 */
export function contractConflicts(
  state: ProjectState,
  def: ComponentDefinition,
  next: ComponentDefinition,
  placed?: (node: InstanceNode) => InstanceNode
): string[] {
  const conflicts: string[] = [];
  for (const [p, was] of Object.entries(def.properties)) {
    const now = own(next.properties, p);
    if (!now || now.type !== was.type) {
      conflicts.push(`${def.name}: property "${p}" is not compatible.`);
      continue;
    }
    if (was.type === 'list' && now.type === 'list') {
      // Which fields follow the linked page is part of what placements' empty fields mean.
      if ((['link', 'title', 'description', 'image'] as const).some((k) => was.pageTeaser?.[k] !== now.pageTeaser?.[k]))
        conflicts.push(`${def.name}: "${p}" fills different fields from its pages.`);
      // A computed list's placements store no items; a list that stops (or starts) being computed changes what they show.
      if (was.feed !== now.feed)
        conflicts.push(`${def.name}: "${p}" is filled from a collection's entries in one version and not the other.`);
      for (const [f, field] of Object.entries(was.fields)) {
        const nf = own(now.fields, f);
        if (!nf || !sameValueType(nf, field)) conflicts.push(`${def.name}: "${p}" item field "${f}" is not compatible.`);
        else if (nf.type === 'enum')
          for (const v of usedValues(state, def.id, p, f))
            if (!nf.options.some((o) => o.value === v))
              conflicts.push(`${def.name}: "${p}" item field "${f}" has no option "${String(v)}".`);
      }
    }
    // An object's placements keep every field they hold, each meaning what it did; a token choice stays in its group.
    if (was.type === 'object' && now.type === 'object')
      for (const [f, field] of Object.entries(was.fields)) {
        const nf = own(now.fields, f);
        if (!nf || !sameValueType(nf, field)) conflicts.push(`${def.name}: "${p}" field "${f}" is not compatible.`);
        else if (nf.type === 'enum') {
          // A choice a placement made must still be one of the field's options.
          // Placements inside project components stay pinned to the old definition, so only pages and the shell count.
          const chosen = new Set(
            instancesOf(state, def.id)
              .filter(({ owner }) => owner.kind !== 'component')
              .map(({ node }) => node.props[p])
              .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && !isBinding(v))
              .map((v) => v[f])
              .filter((v) => v !== undefined)
          );
          for (const v of chosen)
            if (!nf.options.some((o) => o.value === v)) conflicts.push(`${def.name}: "${p}" field "${f}" has no option "${String(v)}".`);
        }
      }
    if (was.type === 'token' && now.type === 'token' && was.tokenGroup !== now.tokenGroup)
      conflicts.push(`${def.name}: property "${p}" takes ${now.tokenGroup} tokens, not ${was.tokenGroup} tokens.`);
    if (was.type === 'shopify' && now.type === 'shopify' && was.bindingKind !== now.bindingKind)
      conflicts.push(`${def.name}: property "${p}" takes a Shopify ${now.bindingKind}, not a ${was.bindingKind}.`);
    if (now.type === 'enum')
      for (const v of usedValues(state, def.id, p))
        if (!now.options.some((o) => o.value === v)) conflicts.push(`${def.name}: property "${p}" has no option "${String(v)}".`);
  }
  for (const p of Object.keys(def.parts)) if (!own(next.parts, p)) conflicts.push(`${def.name}: part "${p}" is missing.`);
  for (const { axis, id } of variantOptions(def))
    if (!own(own(next.variantAxes ?? {}, axis)?.options ?? {}, id)) conflicts.push(`${def.name}: ${axis} variant "${id}" is missing.`);
  for (const sl of Object.keys(def.slots ?? {})) if (!own(next.slots ?? {}, sl)) conflicts.push(`${def.name}: slot "${sl}" is missing.`);
  conflicts.push(...itemStyleConflicts(state, def, next, placed));
  return conflicts;
}

/**
 * Placements whose single-item styles `next` would stop showing (for a theme switch and an update alike): the part
 * must still repeat over the same list, and items shown from the definition's defaults must keep their IDs.
 */
function itemStyleConflicts(
  state: ProjectState,
  def: ComponentDefinition,
  next: ComponentDefinition,
  placed: (node: InstanceNode) => InstanceNode = (n) => n
): string[] {
  const out = new Set<string>();
  for (const { node, owner, label } of instancesOf(state, def.id)) {
    if (owner.kind === 'component' || !node.itemOverrides) continue;
    for (const partId of Object.keys(node.itemOverrides)) {
      const live = liveItemStyles(def, node, partId);
      if (!live) continue;
      // Only items shown now count: styles of a default item the current version no longer has show nothing anyway.
      const shown = new Set(placementItems(def, node, live.list).map((i) => i.id));
      const after = new Set(placementItems(next, placed(node), live.list).map((i) => i.id));
      const kept = repeatedPartList(next, partId) === live.list && Object.keys(live.items).every((id) => !shown.has(id) || after.has(id));
      if (!kept) out.add(`${label}: ${def.name} would lose the styles set on a single item of its "${partId}" part.`);
    }
  }
  return [...out];
}

export interface ThemeUpdates {
  /**
   * Installed definitions that can safely take the theme's current version, each with what taking it changes (#5358),
   * from the same version the checks passed, so Project health describes exactly the update it applies.
   */
  available: Array<{
    id: string;
    name: string;
    /**
     * The installed version and the one it would take, as definitionHash has them: theme.refresh's `expected` names
     * both, so an update is taken only as it was described.
     */
    from: string;
    to: string;
    changes: ThemeUpdatePreview;
  }>;
  /**
   * Definitions whose installed theme version differs that stay as they are, and why. `newer` marks one placed from a
   * later release than the theme installed now: the theme's copy is older, never an update.
   */
  kept: Array<{ id: string; name: string; reason: string; newer?: true }>;
  /**
   * A newer release of the site's own theme than the one it adopted, installed on this computer (#5353): what moving
   * the project onto it brings. Its theme's components are described there, not in `available` and `kept`.
   */
  release?: ThemeReleaseUpdate;
}

/**
 * Moving a project onto a newer release of its own theme (#5353): its site-wide styling (base stylesheet, token
 * defaults, fonts, motion defaults) and the theme's components that can safely take that release's version move
 * together, in one `theme.refresh` naming the release; the rest stay on their version, and the theme lock records the
 * newer release as the one the site uses.
 */
export interface ThemeReleaseUpdate {
  /**
   * The theme's name, and the release the site is on and the newer one, each by version and digest: theme.refresh's
   * `release` names both, so the update is taken only between the releases it was described for.
   */
  name: string;
  from: string;
  fromDigest: string;
  version: string;
  digest: string;
  /** The site-wide styling that changes with it. */
  styling: ReleaseStyling;
  /** The theme's components that take the newer release's version with it, each with what it changes. */
  available: ThemeUpdates['available'];
  /** Those that stay on their version, and why. */
  kept: ThemeUpdates['kept'];
  /**
   * Why the release can't be taken as the site is now, or none: a font the site chose, or a site style it set a value
   * of its own for, that the release no longer has.
   */
  blocked: string[];
}

/** What moving onto a newer release changes in the site's own styling, as the site shows it. */
export interface ReleaseStyling {
  /** Whether the theme's base stylesheet differs. */
  stylesheet: boolean;
  /** The site styles whose theme default changes, comes or goes, by label: none the site sets itself. */
  tokens: string[];
  /** The fonts the release brings and those it no longer has, by name. */
  fonts: { added: string[]; removed: string[] };
  /** Whether the theme's default motion changes, for a site that sets none of its own. */
  motion: boolean;
}

/** Definitions a definition builds on directly: placed in its tree, declared, or imported by its source. */
function dependenciesOf(state: ProjectState, def: ComponentDefinition): string[] {
  const ids = new Set([...directDependencies(def), ...(def.dependencies ?? [])]);
  if (def.kind === 'code') for (const other of Object.keys(state.components)) if (codeNeeds(state, def, other)) ids.add(other);
  return [...ids];
}

/** For each definition some project component builds on, directly or transitively, the first such component. */
function pinnedByProject(state: ProjectState): Map<string, ComponentDefinition> {
  const pinned = new Map<string, ComponentDefinition>();
  for (const root of Object.values(state.components)) {
    if (root.owner !== 'project') continue;
    const seen = new Set<string>([root.id]);
    const stack = [root];
    while (stack.length) {
      for (const id of dependenciesOf(state, stack.pop()!)) {
        const dep = own(state.components, id);
        if (!dep || seen.has(id)) continue;
        seen.add(id);
        stack.push(dep);
        if (!pinned.has(id)) pinned.set(id, root);
      }
    }
  }
  return pinned;
}

/**
 * The slots `next` shows for one placement: those reachable from its roots without passing through a repeat whose list
 * is empty for that placement (its own value, or the new default it would inherit), which renders nothing inside it,
 * or through the fallback of a slot the placement fills. `tree` is the tree the placement sits in: in a design, a slot
 * given only that design's own slot, handed on as it is, is empty wherever the design's placement leaves it empty.
 * `takes` says which slots of a component placed in the design show what it is handed there; without it, all do.
 * `connected` reads a list connected to a collection as its connection shows it: one that may show rows, whatever the
 * placement stores, or none at all where its query takes no entry.
 */
export function shownSlots(
  next: ComponentDefinition,
  node: InstanceNode,
  tree?: NodeTree,
  takes?: (placed: InstanceNode) => (slot: string) => boolean,
  connected = false
): Set<string> {
  const mayBeEmpty = (slot: string) => {
    const ids = slotChildren(node, slot);
    if (!ids.length) return true;
    const only = ids.length === 1 && tree && Object.hasOwn(tree.nodes, ids[0]) ? tree.nodes[ids[0]] : undefined;
    return only?.kind === 'slot' && !slotFallback(only).length && !only.when && !only.unless;
  };
  const out = new Set<string>();
  const seen = new Set<string>();
  const walk = (id: string) => {
    const n = own(next.tree!.nodes, id);
    if (!n || seen.has(id)) return;
    seen.add(id);
    if (n.kind === 'slot') {
      out.add(n.slot);
      // Its fallback shows only while the placement leaves the slot empty.
      if (!mayBeEmpty(n.slot)) return;
    }
    if (n.kind === 'repeat') {
      const prop = repeatProp(n);
      const schema = typeof prop === 'string' ? own(next.properties, prop) : undefined;
      // A list that fills itself (articles, the current page) has rows only the site can tell, so it may show them,
      // unless it may hold none at all.
      // So may a list connected to a collection, when asked (`connected`): its rows are its entries, whatever it stores,
      // and there are none where its query takes no entry.
      const source = connected && typeof prop === 'string' ? normalizeConnection(own(node.listSources ?? {}, prop)) : null;
      if (source && source.query.limit === 0) return;
      const computed = schema?.type === 'list' && schema.max !== 0 && (!!schema.feed || !!source);
      // As the generator reads it: the placement's own list, or the default for anything that is not one.
      const mine = typeof prop === 'string' && Object.hasOwn(node.props, prop) ? node.props[prop] : undefined;
      const v = Array.isArray(mine) || isBinding(mine) ? mine : schema?.default;
      if (!computed && !isBinding(v) && !(Array.isArray(v) && v.length)) return;
    }
    const shows = n.kind === 'instance' ? takes?.(n) : undefined;
    for (const cl of childLists(n)) if (!shows || shows(cl.slot!)) cl.ids.forEach(walk);
  };
  next.tree!.rootIds.forEach(walk);
  return out;
}

/**
 * The slots a definition shows for one placement: a managed tree's as shownSlots walks it, and a code component's
 * the slots it declares that its code renders or hands on, as the code check reads them (`codeNames`). Null when its
 * code cannot be read; undefined when there is nothing to tell by (code, without the code check's reading).
 */
function slotsShownBy(def: ComponentDefinition, node: InstanceNode, codeNames: ApplyContext['codeNames']): Set<string> | null | undefined {
  if (def.kind === 'managed') return def.tree ? shownSlots(def, node, undefined, undefined, true) : undefined;
  if (!codeNames) return undefined;
  const declared = Object.keys(def.slots ?? {});
  // A slot the code does not declare shows nothing, whatever the code does with it.
  if (!declared.length) return new Set();
  const names = typeof def.source === 'string' ? codeNames(def.source) : null;
  if (!names) return null;
  const shown = new Set(names.shown);
  return new Set(declared.filter((slot) => shown.has(slotIdent(slot))));
}

/**
 * The filled slots of a placement that `was` shows and `next` would no longer show. A code version is judged only
 * with the code check's reading of it (`codeNames`, which the session gives a theme switch and a theme update); one
 * whose code cannot be read holds back content it might hide.
 */
export function hiddenSlotContent(
  was: ComponentDefinition,
  next: ComponentDefinition,
  node: InstanceNode,
  label: string,
  codeNames?: ApplyContext['codeNames']
): string[] {
  const filled = Object.entries(node.slots ?? {}).flatMap(([slot, ids]) => (Array.isArray(ids) && ids.length ? [slot] : []));
  if (!filled.length) return [];
  const shown = slotsShownBy(next, node, codeNames);
  if (shown === undefined) return [];
  // Content the installed version already leaves out is not lost to this one; content it may show counts.
  const before = slotsShownBy(was, node, codeNames);
  return filled.flatMap((slot) =>
    shown?.has(slot) || (before && !before.has(slot))
      ? []
      : [
          shown
            ? `${label}: ${was.name} would no longer show the content in its "${slot}" slot.`
            : `${label}: the new ${was.name}'s code could not be read, so it may not show the content in its "${slot}" slot.`
        ]
  );
}

/**
 * The styles a placement set on a code component's parts that `next`'s code would no longer reach: a part its markup
 * stops giving a class (`styled`), or a part styled one item at a time that it stops repeating over that list
 * (`lists`). Read as hiddenSlotContent reads slots: a part the installed code already leaves unstyled loses nothing to
 * this one, and new code that cannot be read holds back the styles it might drop. A part `next` no longer declares is
 * contractConflicts' to report.
 */
function codeStylesLost(
  was: ComponentDefinition,
  next: ComponentDefinition,
  node: InstanceNode,
  label: string,
  codeNames: CodeReader
): string[] {
  if (!codeNames || next.kind !== 'code') return [];
  const parts = Object.keys(node.overrides ?? {}).filter((p) => own(next.parts, p));
  const items = Object.keys(node.itemOverrides ?? {}).flatMap((p) => {
    const live = own(next.parts, p) ? liveItemStyles(was, node, p) : undefined;
    // Only styles of an item shown now count, as for itemStyleConflicts.
    const shown = live ? new Set(placementItems(was, node, live.list).map((i) => i.id)) : undefined;
    return live && Object.keys(live.items).some((id) => shown!.has(id)) ? [{ part: p, list: live.list }] : [];
  });
  if (!parts.length && !items.length) return [];
  const read = (d: ComponentDefinition) => (typeof d.source === 'string' ? (codeNames(d.source) ?? null) : null);
  const now = read(next);
  // Only an installed code version can tell what it already leaves out; anything else counts as showing it.
  const before = was.kind === 'code' ? read(was) : null;
  const lost = (reaches: (names: NonNullable<typeof now>) => boolean) => !(now && reaches(now)) && !(before && !reaches(before));
  const said = (part: string, single: boolean) => {
    const what = `the styles set on ${single ? 'a single item of ' : ''}its "${part}" part`;
    return now
      ? `${label}: ${was.name} would lose ${what}.`
      : `${label}: the new ${was.name}'s code could not be read, so it may lose ${what}.`;
  };
  return [
    ...parts.filter((p) => lost((n) => n.styled.includes(p))).map((p) => said(p, false)),
    ...items.filter(({ part, list }) => lost((n) => own(n.lists ?? {}, part) === list)).map(({ part }) => said(part, true))
  ];
}

/** Whether a placement reads anything from a collection: a connected list, a question's choices, or a bound value. */
function readsCollection(n: GraphNode): boolean {
  if (n.kind === 'instance' && (n.listSources || n.choiceSources)) return true;
  return bindingSlots(n).some((sl) => isBindingRef(conditionRef(sl.value) ?? sl.value));
}

/**
 * What placements read from a collection (a connected list, a question's choices, a loop's row, a layout's entry) that
 * `next` in place of `def` would no longer take: the problems the collection-source check and validation would refuse
 * the update for, worked out in the trees holding such a placement as it would stand (`plan`). `before` keeps each
 * tree's collection-source problems now, worked out once for all the candidates.
 */
function bindingsLostTo(
  state: ProjectState,
  def: ComponentDefinition,
  next: ComponentDefinition,
  plan: ReturnType<typeof keptValues>,
  before: Map<string, Set<string>>
): string[] {
  const trees = new Map<string, { owner: OwnerRef; label: string; placed: ReturnType<typeof keptValues> }>();
  for (const p of plan) {
    if (!readsCollection(p.node)) continue;
    const key = `${p.owner.kind}:${p.owner.id}`;
    const t = trees.get(key) ?? trees.set(key, { owner: p.owner, label: p.label, placed: [] }).get(key)!;
    t.placed.push(p);
  }
  if (!trees.size) return [];
  const after: ProjectState = { ...state, components: { ...state.components, [def.id]: next } };
  const out = new Set<string>();
  for (const [key, { owner, label, placed }] of trees) {
    const tree = getTree(state, owner);
    const ids = new Set(placed.map((p) => p.node.id));
    const nodes = { ...tree.nodes };
    for (const p of placed) nodes[p.node.id] = p.after;
    const was =
      before.get(key) ?? before.set(key, new Set(collectionSourceProblems(state, [{ owner, tree, label }]).map((p) => p.key))).get(key)!;
    for (const p of collectionSourceProblems(after, [{ owner, tree: { ...tree, nodes }, label }]))
      if (ids.has(p.nodeId) && !was.has(p.key)) out.add(`${label}: ${displayName(state, p.node)} ${p.message}`);
    // What a collection's layout reads of its entry, which validation checks.
    const collection = owner.kind === 'template' && Object.hasOwn(state.collections, owner.id) ? state.collections[owner.id] : undefined;
    if (!collection) continue;
    for (const p of placed) {
      const had = new Set(entryBindingProblems(state, collection, p.node).map((e) => e.place));
      for (const e of entryBindingProblems(after, collection, p.after))
        if (!had.has(e.place)) out.add(`${label}: ${displayName(state, p.node)} ${e.message}`);
    }
  }
  return [...out];
}

/**
 * What each placement on pages and in the shell shows from `def` without setting it that `next` would show differently,
 * to be kept as its own (`inheritedValues`), and the placement as it would stand then.
 */
function keptValues(state: ProjectState, def: ComponentDefinition, next: ComponentDefinition) {
  const out: Array<{ node: InstanceNode; owner: OwnerRef; label: string; kept: ReturnType<typeof inheritedValues>; after: InstanceNode }> =
    [];
  // Placements inside project components stay pinned to the old definition, so only pages and the shell count.
  for (const { node, owner, label } of instancesOf(state, def.id)) {
    if (owner.kind === 'component') continue;
    const kept = inheritedValues(state, node, def, next, label);
    const after = { ...node, props: { ...node.props, ...kept.props } };
    if (Object.keys(kept.variants).length) after.variants = { ...(node.variants ?? {}), ...kept.variants };
    out.push({ node, owner, label, kept, after });
  }
  return out;
}

/** What placements on pages and in the shell would hold that `next` would no longer show or accept. */
function placementConflicts(
  state: ProjectState,
  def: ComponentDefinition,
  next: ComponentDefinition,
  plan: ReturnType<typeof keptValues>,
  codeNames: CodeReader
): string[] {
  const out = new Set<string>();
  const rendered = new Set(next.tree ? next.tree.rootIds.flatMap((r) => subtreeIds(next.tree!, r)) : []);
  for (const { after: node, owner, label, kept } of plan) {
    // A value it shows now that the new version cannot hold, or cannot be kept for it, holds the update.
    for (const m of kept.conflicts) out.add(m);
    for (const [name, schema] of Object.entries(next.properties)) {
      if (!Object.hasOwn(node.props, name) || isBinding(node.props[name])) continue;
      try {
        normalizeProp(schema, node.props[name], state, `${label}: ${def.name} → ${schema.label}`, node.props[name]);
        // A menu kept as it is can't show more links at its top level than the new design takes there (#1931).
        if (schema.type === 'list' && Array.isArray(node.props[name]))
          refuseTopLevelGrowth(schema, undefined, node.props[name] as unknown[], `${label}: ${def.name} → ${schema.label}`);
      } catch (e) {
        // Content too malformed to check (a hand-edited list) is a reason to hold the update, never to fail.
        out.add(e instanceof EngineError ? e.message : `${label}: ${def.name} holds content in "${name}" that could not be checked.`);
      }
    }
    for (const [slot, ids] of Object.entries(node.slots ?? {})) {
      if (!Array.isArray(ids) || !ids.length) continue;
      // The slot's new contract (a code component's too) must still take what the placement put there.
      const decl = own(next.slots ?? {}, slot);
      const fill = decl ? slotFill(state, getTree(state, owner), ids, decl) : undefined;
      if (fill?.refused) out.add(`${label}: ${def.name}'s “${decl!.label}” slot would no longer take ${fill.refused.what}.`);
      else if (decl?.max !== undefined && fill && fill.count > decl.max)
        out.add(`${label}: ${def.name}'s “${decl.label}” slot would hold at most ${decl.max}.`);
    }
    // Content in a slot the new version would not show: a managed tree's as it walks, a code version's as its code reads.
    for (const m of hiddenSlotContent(def, next, node, label, codeNames)) out.add(m);
    for (const m of codeStylesLost(def, next, node, label, codeNames)) out.add(m);
    if (next.kind !== 'managed' || !next.tree) continue;
    for (const partId of Object.keys(node.overrides ?? {})) {
      const target = own(next.parts, partId)?.nodeId;
      const kind = target && rendered.has(target) ? next.tree.nodes[target].kind : undefined;
      if (!kind || kind === 'slot' || kind === 'repeat')
        out.add(`${label}: ${def.name} would lose the styles set on its "${partId}" part.`);
    }
  }
  return [...out];
}

/** One card problem, as validation reports it: where, on which cards, and what sits inside them. */
const problemKey = (p: CardProblem) => JSON.stringify([p.owner.kind, p.owner.id, p.nodeId, p.cards.map(cardKey).sort(), p.what]);

/**
 * Cards that link today but would not with `next` in place of `def`: a version that adds a link or control (a
 * gallery photo that opens full size) to content placed inside a card makes that card render as its plain container,
 * and validation would refuse the project. `before` is the problems already there, worked out once for all candidates.
 */
function cardsLostTo(state: ProjectState, def: ComponentDefinition, next: ComponentDefinition, before: () => Set<string>): string[] {
  if (!instancesOf(state, def.id).length) return [];
  const after = cardLinkProblems({ ...state, components: { ...state.components, [def.id]: next } });
  const lost = after.filter((p) => !before().has(problemKey(p)));
  return [
    ...new Set(
      lost.map(
        (p) =>
          `${p.label}: this version can open an image or a link from inside a card that links there, and a link cannot sit inside another.`
      )
    )
  ];
}

/** Catalogue definitions never change while the app runs, and this is asked on every project update. */
const catalogueTexts = new WeakMap<ComponentDefinition, string>();
function catalogueText(def: ComponentDefinition): string {
  let t = catalogueTexts.get(def);
  if (t === undefined) catalogueTexts.set(def, (t = JSON.stringify(def)));
  return t;
}
const catalogueHashes = new WeakMap<ComponentDefinition, string>();
function catalogueHash(def: ComponentDefinition): string {
  let h = catalogueHashes.get(def);
  if (h === undefined) catalogueHashes.set(def, (h = definitionHash(def)));
  return h;
}

/**
 * The current version of an installed theme definition, from the release it came from (its provenance's pack), and
 * that pack. A site may place components from any installed theme, and each is kept up with the theme that ships it.
 * Undefined for a project's own definition, or when its pack is not installed or no longer ships it.
 */
export function themeVersionOf(def: ComponentDefinition): { pack: ThemePack; next: ComponentDefinition } | undefined {
  if (def.owner !== 'theme' || !def.provenance?.pack) return undefined;
  const pack = findTheme(def.provenance.pack);
  const next = pack?.components.find((c) => c.id === def.id);
  return pack && next ? { pack, next } : undefined;
}

/**
 * Which installed theme definitions can take their theme's current version, and why the rest stay, and the newer
 * release of the site's own theme the project can move to, if one is installed (#5353): its theme's components are
 * then described with it alone. `codeNames` reads a code version's source as the code check does, so content or styles
 * its code would stop showing hold it back; without it, code is not judged.
 */
export function themeUpdates(state: ProjectState, codeNames?: CodeReader): ThemeUpdates {
  const pair = newerSiteRelease(state);
  if (!pair) return componentUpdates(state, codeNames);
  // The site's own theme's components move with its release, and are described with it alone.
  const mine = siteThemeOwns(state);
  return { ...componentUpdates(state, codeNames, (d) => !mine(d)), release: releaseUpdate(state, pair, codeNames) };
}

/** Whether a definition is one of the site's own theme's, as installed from any release of it. */
const siteThemeOwns =
  (state: ProjectState) =>
  (d: ComponentDefinition): boolean =>
    d.owner === 'theme' && d.provenance?.pack === state.site.themeId;

/**
 * The release of its own theme loaded on this computer, when it is newer than the one the project adopted (#5353), and
 * that one. Only the release loaded under the theme's ID is offered: it is the one the theme's components update to.
 * Both are exact releases a theme lock pins by digest; a project on a release no digest pins (the app's own, or a
 * development release) already follows the one loaded.
 */
export function newerSiteRelease(state: ProjectState): { from: ThemePack; to: ThemePack } | undefined {
  const from = adoptedRelease(state);
  const to = findTheme(state.site.themeId);
  if (!from?.digest || !to?.digest || from === to || comparePackVersions(to.version, from.version) <= 0) return undefined;
  const moved = onRelease(state, to);
  // The release the lock would record must be one it can be opened with again.
  return moved.themeLock.theme.digest === to.digest && !themePinProblem(moved) ? { from, to } : undefined;
}

/** The project as it would stand on release `to` of its theme: its theme lock naming it, and nothing else changed. */
function onRelease(state: ProjectState, to: ThemePack): ProjectState {
  return { ...state, themeLock: { ...state.themeLock, theme: themeLockEntry(to, state.themeLock.theme) } };
}

/** What moving onto a newer release of the site's theme brings (ThemeUpdates.release). */
function releaseUpdate(state: ProjectState, { from, to }: { from: ThemePack; to: ThemePack }, codeNames?: CodeReader): ThemeReleaseUpdate {
  const mine = siteThemeOwns(state);
  // Each of the theme's components judged as theme.refresh judges it once the site is styled with the release, against
  // the whole project as it stands.
  const at = componentUpdates(onRelease(state, to), codeNames, mine);
  // One the newer release no longer ships has nothing to take: it stays as it is.
  const retired = Object.values(state.components)
    .filter((d) => mine(d) && !to.components.some((c) => c.id === d.id))
    .map((d) => ({ id: d.id, name: d.name, reason: `${to.name} ${to.version} no longer has it, so it stays as it is.` }));
  return {
    name: to.name,
    from: from.version,
    fromDigest: from.digest!,
    version: to.version,
    digest: to.digest!,
    styling: releaseStyling(state, from, to),
    available: at.available,
    kept: [...at.kept, ...retired],
    blocked: [...fontsDropped(state, from, to, staying(state, at)), ...tokensDropped(state, from, to, staying(state, at))]
  };
}

/** The definitions the project keeps as they are when it moves to the release: all but those that update with it. */
function staying(state: ProjectState, at: Pick<ThemeUpdates, 'available'>): ComponentDefinition[] {
  const moving = new Set(at.available.map((u) => u.id));
  return Object.values(state.components).filter((d) => !moving.has(d.id));
}

/** What moving from release `from` of the site's theme to `to` changes in the site's own styling (ReleaseStyling). */
function releaseStyling(state: ProjectState, from: ThemePack, to: ThemePack): ReleaseStyling {
  const was = new Map(from.tokens.map((t) => [t.id, t]));
  const now = new Map(to.tokens.map((t) => [t.id, t]));
  const tokens: string[] = [];
  for (const id of new Set([...was.keys(), ...now.keys()])) {
    // A style the site sets itself shows its own value on either release.
    if (Object.hasOwn(state.tokens.overrides, id)) continue;
    const a = was.get(id);
    const b = now.get(id);
    if (JSON.stringify(a?.value) !== JSON.stringify(b?.value)) tokens.push((b ?? a)!.label);
  }
  const families = (p: ThemePack) => new Set(p.fonts.map((f) => f.family.toLowerCase()));
  const had = families(from);
  const has = families(to);
  // As the site reads a theme's default (themeMotion).
  const motion = (p: ThemePack) => JSON.stringify(siteMotion({ motion: p.defaults?.motion }) ?? null);
  return {
    stylesheet: from.baseCss !== to.baseCss,
    tokens,
    fonts: {
      added: to.fonts.filter((f) => !had.has(f.family.toLowerCase())).map((f) => f.name),
      removed: from.fonts.filter((f) => !has.has(f.family.toLowerCase())).map((f) => f.name)
    },
    // The site's own motion style shows whatever the theme's default is.
    motion: !siteMotion(state.tokens) && motion(from) !== motion(to)
  };
}

/**
 * Fonts of release `from` that `to` no longer has and the site chose itself (a site style, a text style, an element's
 * font, a project component's code), as a theme switch refuses them: the site would fall back to a system font. So does
 * one a component of the theme that stays on its version uses (`staying`): the release's stylesheet no longer loads it.
 * One the project imported itself stays whatever the release, and one only the theme's own default named goes with it.
 */
function fontsDropped(state: ProjectState, from: ThemePack, to: ThemePack, staying: readonly ComponentDefinition[]): string[] {
  const fontTokens = new Set(from.tokens.filter((t) => t.group === 'font').map((t) => t.id));
  const own = projectFontFamilies(state).map((f) => f.family.toLowerCase());
  const held = staying.filter((d) => d.owner === 'theme' && d.provenance?.pack === state.site.themeId);
  const out: string[] = [];
  for (const f of from.fonts) {
    if (to.fonts.some((n) => n.family.toLowerCase() === f.family.toLowerCase()) || own.includes(f.family.toLowerCase())) continue;
    if (siteChoosesFamily(state, f.family, fontTokens)) {
      out.push(`${f.name}: your site uses this font, which ${to.name} ${to.version} doesn’t include. Choose another font first.`);
      continue;
    }
    const users = held.filter((d) => definitionUsesFamily(d, f.family));
    if (users.length)
      out.push(
        `${f.name}: ${andList(users.map((d) => `“${d.name}”`))} ${users.length === 1 ? 'uses' : 'use'} this font and ${users.length === 1 ? 'stays' : 'stay'} as ${users.length === 1 ? 'it is' : 'they are'}, but ${to.name} ${to.version} doesn’t include it. Remove ${users.length === 1 ? 'it' : 'them'} from your site, or choose another font in ${users.length === 1 ? 'it' : 'them'}, first.`
      );
  }
  return out;
}

/**
 * Site styles of release `from` that `to` no longer has and the site set a value of its own for (in either palette, a
 * style variation's included): that value would stop showing anywhere. So is one anything that stays follows, which
 * would then follow nothing: the project's own styles, overrides, presets, dark palette and placements' style
 * properties (read as Site styles counts a style's uses), CSS that names its variable, and the theme's own definitions
 * that stay on their version (`staying`). A project's own styles are its own.
 */
function tokensDropped(state: ProjectState, from: ThemePack, to: ThemePack, staying: readonly ComponentDefinition[]): string[] {
  const custom = new Set(state.tokens.custom.map((t) => t.id));
  const dropped = from.tokens.filter((t) => !custom.has(t.id) && !to.tokens.some((n) => n.id === t.id));
  if (!dropped.length) return [];
  const ids = new Set(dropped.map((t) => t.id));
  const followed = new Set<string>();
  const follows = (id: string) => {
    if (ids.has(id)) followed.add(id);
  };
  forEachTokenRef(state, follows);
  forEachTokenPropRef(state, follows);
  heldTokenLinks(
    staying.filter((d) => d.owner === 'theme'),
    follows
  );
  const texts = cssVarTexts(state);
  const out: string[] = [];
  for (const t of dropped)
    if (Object.hasOwn(state.tokens.overrides, t.id) || Object.hasOwn(state.tokens.darkOverrides ?? {}, t.id))
      out.push(`${t.label}: your site sets this style, which ${to.name} ${to.version} doesn’t have. Reset it to the theme’s value first.`);
    else if (followed.has(t.id) || literalTokenUses(state, t.id, texts).length)
      out.push(
        `${t.label}: part of your site follows this style, which ${to.name} ${to.version} doesn’t have. Choose another style there first.`
      );
  return out;
}

/** Names as a sentence lists them: "A", "A and B", "A, B and C". */
const andList = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

/**
 * The style links theme definitions hold (`{ token }`, at any depth: their styles, variants and defaults). Theme data
 * carries no author's content, so a `token` key in it is a link; the project's own data is read by its schemas instead.
 */
function heldTokenLinks(defs: readonly ComponentDefinition[], fn: (id: string) => void) {
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const token = (v as { token?: unknown }).token;
      if (typeof token === 'string') fn(token);
      for (const x of Object.values(v)) walk(x);
    }
  };
  defs.forEach(walk);
}

/** Whether a definition names `family` itself: as an element's font, or in a `font-family` declaration of its code. */
function definitionUsesFamily(d: ComponentDefinition, family: string): boolean {
  let found = false;
  const walk = (v: unknown): void => {
    if (found) return;
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v))
        if (k === 'fontFamily' && typeof x === 'string') found ||= stackUsesFamily(x, family);
        else if (k !== 'source') walk(x);
  };
  walk(d);
  if (found || d.kind !== 'code' || typeof d.source !== 'string') return found;
  return [...d.source.matchAll(/font-family\s*:\s*([^;}{]+)/gi)].some((m) => stackUsesFamily(m[1], family));
}

/**
 * Which installed theme definitions can take their theme's current version, and why the rest stay (themeUpdates): of
 * those `candidate` takes, judged against the whole project.
 */
function componentUpdates(
  state: ProjectState,
  codeNames?: CodeReader,
  candidate: (d: ComponentDefinition) => boolean = () => true
): Omit<ThemeUpdates, 'release'> {
  const out: Omit<ThemeUpdates, 'release'> = { available: [], kept: [] };
  // Only a definition whose pack is installed and still ships it has a current version to compare.
  const latest = new Map<string, ComponentDefinition>();
  // The release each current version ships in, so a project placed from a newer one is never moved back to it.
  const release = new Map<string, { name: string; version: string }>();
  /** The pack each current version ships in. */
  const latestOf = new Map<string, ThemePack>();
  for (const d of Object.values(state.components)) {
    if (!candidate(d)) continue;
    const v = themeVersionOf(d);
    const next = v?.next;
    // A definition's hash is of this text (definitionHash), so the same text is the same version, without hashing either.
    if (v && next && catalogueText(next) !== JSON.stringify(d)) {
      latest.set(d.id, next);
      release.set(d.id, { name: v.pack.name, version: v.pack.version });
      latestOf.set(d.id, v.pack);
    }
  }
  const outdated = Object.values(state.components).filter((d) => latest.has(d.id));
  if (!outdated.length) return out;
  // The release of its theme the site is styled with (#5351).
  const siteRelease = findSiteTheme(state);
  const pinned = pinnedByProject(state);
  let broken: Set<string> | undefined;
  const brokenNow = () => (broken ??= new Set(cardLinkProblems(state).map(problemKey)));
  const sourcesNow = new Map<string, Set<string>>();
  const nestedInTheme = new Set(
    Object.values(state.components)
      .filter((d) => d.owner === 'theme')
      .flatMap((d) => dependenciesOf(state, d))
  );
  for (const def of outdated) {
    const next = latest.get(def.id)!;
    const keep = (reason: string) => out.kept.push({ id: def.id, name: def.name, reason });
    // Before any other reason, so the theme's older copy is never described as a newer version.
    const placedVersion: unknown = state.themeLock.components[def.id]?.version;
    const installed = release.get(def.id)!;
    if (
      typeof placedVersion === 'string' &&
      PACK_VERSION_RE.test(placedVersion) &&
      comparePackVersions(placedVersion, installed.version) > 0
    ) {
      out.kept.push({
        id: def.id,
        name: def.name,
        reason: `It comes from ${installed.name} ${placedVersion}, newer than the ${installed.version} installed, which would take it back to an older version.`,
        newer: true
      });
      continue;
    }
    // A section of the site's own theme from a newer release than the one the site adopted (#5351): it is written for
    // that release's stylesheet and tokens, which the site doesn't have until it takes the release as a whole.
    if (def.provenance?.pack === state.site.themeId && siteRelease && siteRelease !== latestOf.get(def.id)) {
      keep(
        `It comes with ${installed.name} ${installed.version}, which this site hasn’t moved to yet: its styles are still ${siteRelease.name} ${siteRelease.version}’s.`
      );
      continue;
    }
    const from = definitionHash(def);
    if (state.themeLock.components[def.id]?.hash !== from) {
      keep('Its stored definition was changed outside the theme.');
      continue;
    }
    // An update is offered only from a release known to be newer than the one it was placed from.
    if (typeof placedVersion !== 'string' || !PACK_VERSION_RE.test(placedVersion)) {
      keep('Its theme lock does not say which release of the theme it came from.');
      continue;
    }
    const user = pinned.get(def.id);
    if (user) {
      keep(`"${user.name}" is built on this version.`);
      continue;
    }
    if (dependenciesOf(state, def).length || dependenciesOf(state, next).length || nestedInTheme.has(def.id)) {
      keep('It is part of a nested theme component, so it can only change together with the others.');
      continue;
    }
    // What the newer version keeps and adds, read from a release whose settings a pack's manifest checks only in part:
    // one Project health can't read is held, never taken unseen (#5358), and the rest are offered as ever. A reason
    // found before that is said as it is.
    const unreadable = 'What its theme’s newer version changes could not be read.';
    let conflicts: string[];
    try {
      const plan = keptValues(state, def, next);
      const placed = new Map(plan.map((p) => [p.node, p.after]));
      conflicts = [
        ...contractConflicts(state, def, next, (n) => placed.get(n) ?? n),
        ...placementConflicts(state, def, next, plan, codeNames),
        ...bindingsLostTo(state, def, next, plan, sourcesNow)
      ];
      if (!conflicts.length) conflicts.push(...cardsLostTo(state, def, next, brokenNow));
    } catch {
      keep(unreadable);
      continue;
    }
    if (conflicts.length) {
      keep(conflicts.join(' '));
      continue;
    }
    let changes: ThemeUpdatePreview;
    try {
      changes = themeUpdatePreview(def, next);
    } catch {
      keep(unreadable);
      continue;
    }
    out.available.push({ id: def.id, name: def.name, from, to: catalogueHash(next), changes });
  }
  return out;
}

/** Replace installed theme definitions with the theme's current versions, wherever that is safe (themeUpdates). */
export function themeRefresh(
  state: ProjectState,
  op: Op<'theme.refresh'>,
  codeNames?: CodeReader
): { updated: string[]; kept: ThemeUpdates['kept']; release?: { from: string; to: string } } {
  if (op.release) return releaseRefresh(state, op, codeNames);
  const updates = themeUpdates(state, codeNames);
  const ready = new Map(updates.available.map((u) => [u.id, u]));
  // The updates named, or with `expected` alone, those it names: never one nobody was shown.
  const asked = op.definitionIds ?? (op.expected ? Object.keys(op.expected) : undefined);
  // A newer release's own components move with the release, never on their own (#5353).
  const releaseHeld = (id: string) =>
    updates.release && state.components[id]?.provenance?.pack === state.site.themeId
      ? `It comes with ${updates.release.name} ${updates.release.version}, which this site hasn’t moved to yet: update the site to that release to take it.`
      : undefined;
  for (const id of asked ?? []) {
    if (ready.has(id)) continue;
    const held = updates.kept.find((k) => k.id === id);
    const waits = held ? undefined : releaseHeld(id);
    fail(
      held
        ? `"${held.name}" cannot be updated: ${held.reason}`
        : waits
          ? `"${state.components[id].name}" cannot be updated: ${waits}`
          : `"${id}" has no theme update.`
    );
  }
  const targets = asked ? [...new Set(asked)] : [...ready.keys()];
  checkExpected(op.expected, targets, ready);
  takeUpdates(state, targets);
  // The lock's release is the one the whole site is styled with (#5351): taking components' updates never moves it.
  // Only `release` does (#5353), with what that changes shown first.
  return { updated: targets, kept: updates.kept };
}

/**
 * Each update as it was described before it was chosen (Project health's list): a theme installed or reloaded since,
 * or the installed copy changed on disk, makes it another update, which is shown again rather than taken unseen.
 */
function checkExpected(
  expected: Op<'theme.refresh'>['expected'],
  targets: readonly string[],
  ready: ReadonlyMap<string, ThemeUpdates['available'][number]>
): void {
  if (!expected) return;
  for (const id of targets) {
    const want = Object.hasOwn(expected, id) ? expected[id] : undefined;
    const now = ready.get(id)!;
    if (!want) fail(`"${now.name}" was not among the updates listed.`);
    if (want.from !== now.from || want.to !== now.to)
      fail(`"${now.name}" has changed since its update was listed. Look at what the update changes again before taking it.`);
  }
}

/** Replace each of `ids` with its theme's current version, its placements keeping what they show. */
function takeUpdates(state: ProjectState, ids: readonly string[]): void {
  for (const id of ids) {
    const { pack, next } = themeVersionOf(state.components[id])!;
    // Placements keep what they show from the installed version where the new one's defaults differ.
    for (const { node, kept } of keptValues(state, state.components[id], next)) {
      Object.assign(node.props, kept.props);
      if (Object.keys(kept.variants).length) node.variants = { ...(node.variants ?? {}), ...kept.variants };
    }
    state.components[id] = clone(next);
    state.themeLock.components[id] = componentLockEntry(pack, next);
  }
}

/**
 * Move the project onto the newer release of its theme `op.release` names (#5353), as Project health described it: the
 * theme lock records that release, so the site's base stylesheet, token defaults, fonts and motion defaults are read
 * from it (findSiteTheme), and every one of its components that can safely take that release's version does. Those
 * held back stay on their version, their lock entries as they are. One operation, so one undo restores all of it.
 */
function releaseRefresh(
  state: ProjectState,
  op: Op<'theme.refresh'>,
  codeNames?: CodeReader
): { updated: string[]; kept: ThemeUpdates['kept']; release: { from: string; to: string } } {
  const want = op.release!;
  if (op.definitionIds) fail('Updating the site to a newer release of its theme takes every component that can update with it.');
  if (!op.expected) fail('Name the component updates the release was shown with (expected), {} when none.');
  const pair = newerSiteRelease(state);
  if (!pair) fail('This site already uses the newest release of its theme installed here.');
  const offer = releaseUpdate(state, pair, codeNames);
  // Between the releases shown, and no others: one installed since, or the site moved meanwhile, is shown again first.
  if (want.from.version !== offer.from || want.from.digest !== offer.fromDigest)
    fail(`This site no longer uses ${offer.name} ${want.from.version}. Look at what updating it changes again before taking it.`);
  if (want.to.version !== offer.version || want.to.digest !== offer.digest)
    fail(
      `${offer.name} ${offer.version} is installed now, not the release that was listed. Look at what updating to it changes before taking it.`
    );
  if (offer.blocked.length)
    throw new EngineError('CONFLICT', `${offer.name} ${offer.version} can’t be taken yet: ${offer.blocked.join(' ')}`, {
      conflicts: offer.blocked
    });
  const ready = new Map(offer.available.map((u) => [u.id, u]));
  // Exactly the updates it lists, each as listed: one held since, or one that became possible since, is shown again first.
  for (const id of Object.keys(op.expected)) {
    if (ready.has(id)) continue;
    const held = offer.kept.find((k) => k.id === id);
    fail(held ? `"${held.name}" cannot be updated: ${held.reason}` : `"${id}" has no update in ${offer.name} ${offer.version}.`);
  }
  const targets = [...ready.keys()];
  checkExpected(op.expected, targets, ready);
  state.themeLock.theme = themeLockEntry(pair.to, state.themeLock.theme);
  takeUpdates(state, targets);
  return { updated: targets, kept: offer.kept, release: { from: offer.from, to: offer.version } };
}
