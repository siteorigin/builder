/** Theme switching (`theme.apply`). */
import {
  type PropSchema,
  type ProjectState,
  type InstanceNode,
  type ComponentDefinition,
  isBinding,
  isBindingRef,
  type VariantAxis
} from '@shared/types';
import { collectionKind } from '@shared/collections';
import { isDefaultLayout, defaultLayout, installLayoutComponents } from './collection-layouts';
import { axesOf } from '@shared/variants';
import { teaserFields } from '@shared/page-teasers';
import { projectFontFamilies, siteChoosesFamily } from '@shared/fonts';
import { listThemes, getTheme, themeLockEntry } from '@catalogue/index';
import { EngineError, fail, allTrees, instancesOf } from './tree';
import { clone, definitionHash } from './install';
import { normalizeProp } from './values';
import { dependentsOf } from './definitions';
import { contractConflicts, hiddenSlotContent } from './theme-updates';
import type { ApplyContext, OpResult } from './apply-types';
import { own } from './apply-helpers';

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isItem = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Whether the generator shows a schema's default for what a placement (or a list item) stores: nothing, null, or a
 * value of the wrong kind where `resolveValue` falls back (a boolean that is not one, a list that is not an array).
 */
function showsDefault(schema: PropSchema, has: boolean, v: unknown): boolean {
  if (!has || v == null) return true;
  if (schema.type === 'boolean') return typeof v !== 'boolean';
  if (schema.type === 'list') return !Array.isArray(v);
  return false;
}

/**
 * The values a placement shows from `was` without setting them, wherever `next` would show something else: properties
 * it leaves unset, list item fields left empty, and variant axes it has not chosen on. Each is written as `was`
 * stores it (never resolved). An item field that follows its linked page is left alone unless it is missing, where
 * the old default decides whether it follows. A value `next` cannot hold is a conflict, named for the placement.
 */
function inheritedValues(state: ProjectState, node: InstanceNode, was: ComponentDefinition, next: ComponentDefinition, label: string) {
  const props: Record<string, unknown> = {};
  const variants: Record<string, string> = {};
  const conflicts: string[] = [];
  const check = (schema: PropSchema, value: unknown, what: string) => {
    try {
      // Stored as the old theme has it, so a value only the editor would refuse to take in afresh still counts.
      normalizeProp(schema, value, state, `${label}: ${was.name} → ${what}`, value);
      return true;
    } catch (e) {
      conflicts.push(e instanceof EngineError ? e.message : `${label}: ${was.name} shows a “${what}” the new theme cannot keep.`);
      return false;
    }
  };
  for (const [name, schema] of Object.entries(was.properties)) {
    const now = own(next.properties, name);
    // A list that fills itself (a collection's entries) ignores what is stored, so nothing is kept for it.
    if (!now || isBinding(node.props[name]) || (schema.type === 'list' && schema.feed)) continue;
    const inherited = showsDefault(schema, Object.hasOwn(node.props, name), node.props[name]);
    let value = inherited ? schema.default : node.props[name];
    if (inherited && value !== undefined && !sameValue(value, now.default)) {
      if (!check(now, value, now.label)) continue;
      // Styles a placement keeps for items its inherited list does not show now wait for them; once the list is its
      // own, they would be dropped as styles of removed items.
      const rows = new Set((Array.isArray(value) ? value : []).map((it) => (isItem(it) ? it.id : undefined)));
      const waiting = Object.values(node.itemOverrides ?? {}).some(
        (e) => e?.list === name && Object.keys(e.items ?? {}).some((id) => !rows.has(id))
      );
      if (schema.type === 'list' && waiting) {
        conflicts.push(
          `${label}: ${was.name} keeps styles for “${now.label}” items its list does not show now, which the switch would drop.`
        );
        continue;
      }
      value = props[name] = clone(value);
    }
    // Item fields left empty show their field's default, which the new version may have changed too.
    if (schema.type !== 'list' || now.type !== 'list' || !Array.isArray(value)) continue;
    const follows = new Set(schema.pageTeaser ? teaserFields(schema.pageTeaser).map(([f]) => f) : []);
    const empty = (it: Record<string, unknown>, f: string, field: PropSchema) =>
      follows.has(f) ? !Object.hasOwn(it, f) : showsDefault(field, Object.hasOwn(it, f), it[f]);
    const fill = Object.entries(schema.fields).filter(([f, field]) => {
      const nf = own(now.fields, f);
      return (
        nf &&
        field.default !== undefined &&
        !sameValue(field.default, nf.default) &&
        value.some((it: unknown) => isItem(it) && empty(it, f, field))
      );
    });
    if (!fill.length || !fill.every(([f, field]) => check(now.fields[f], field.default, `${now.label} → ${now.fields[f].label}`))) continue;
    const items = (props[name] ?? clone(value)) as unknown[];
    for (const it of items) if (isItem(it)) for (const [f, field] of fill) if (empty(it, f, field)) it[f] = clone(field.default);
    props[name] = items;
  }
  const nextAxes = new Map(axesOf(next));
  for (const [axis, a] of axesOf(was)) {
    const chosen = node.variants && Object.hasOwn(node.variants, axis) ? node.variants[axis] : undefined;
    // A bound axis is the placement's own; a code placement's choice naming no option passes nothing at all.
    if (isBindingRef(chosen) || (was.kind === 'code' && typeof chosen === 'string' && !Object.hasOwn(a.options, chosen))) continue;
    const now = nextAxes.get(axis);
    if (!now) continue;
    const pick = (x: VariantAxis) => (typeof chosen === 'string' && Object.hasOwn(x.options, chosen) ? chosen : x.default);
    const shown = pick(a);
    if (pick(now) !== shown && Object.hasOwn(now.options, shown)) variants[axis] = shown;
  }
  return { props, variants, conflicts };
}

/**
 * Switch to a compatible theme: theme-owned definitions are replaced by the new theme's implementation of the
 * same public contract and every use is rebound. Project-owned components, content, list IDs, overrides and
 * token overrides are preserved. Incompatible contracts block the switch with a conflict report.
 */
export function themeApply(state: ProjectState, themeId: string, ctx: ApplyContext): OpResult {
  const theme = listThemes().find((t) => t.id === themeId) ?? fail(`Unknown theme "${themeId}".`);
  if (state.site.themeId === themeId) return {};
  // Only themes made as one family (the same component contracts, another look) take each other's place in a project.
  // Any other theme is a different design: a redesign starts a new project from it, carrying the content over.
  const current = getTheme(state.site.themeId);
  if (!current.switchFamily || current.switchFamily !== theme.switchFamily)
    throw new EngineError(
      'CONFLICT',
      `${theme.name} is a different design from ${current.name}, so this project cannot switch to it in place. Choose ${theme.name} in Site styles › Change theme to create a redesigned copy: a new project from one of its site kits, with your site details, collections and pictures carried over.`,
      { conflicts: [`${theme.name} is not in the same theme family as ${current.name}.`] }
    );
  const conflicts: string[] = [];
  const mapping = new Map<string, ComponentDefinition>();
  for (const def of Object.values(state.components)) {
    if (def.owner !== 'theme') continue;
    // A component placed from another installed theme stays that theme's: it reads the site's tokens, whatever they are.
    if (def.provenance?.pack && def.provenance.pack !== state.site.themeId) continue;
    const next = theme.components.find((c) => c.componentId === def.componentId);
    if (!next) {
      conflicts.push(`${def.name}: not provided by ${theme.name}.`);
      continue;
    }
    conflicts.push(...contractConflicts(state, def, next));
    mapping.set(def.id, next);
  }
  // What placements on pages and in the shell show without setting it themselves (a property, an item's field, a
  // variant) comes from their definition. The new theme's defaults would silently change it, so those placements
  // are given the value they show now, wherever the new default differs.
  const kept = new Map<InstanceNode, ReturnType<typeof inheritedValues>>();
  for (const t of allTrees(state)) {
    if (t.owner.kind === 'component') continue;
    for (const n of Object.values(t.tree.nodes)) {
      if (n.kind !== 'instance' || !mapping.has(n.definitionId)) continue;
      const next = mapping.get(n.definitionId)!;
      const values = inheritedValues(state, n, state.components[n.definitionId], next, t.label);
      conflicts.push(...values.conflicts);
      // Content in a slot the new version shows only inside a list this placement leaves empty, or whose code never
      // renders it, would disappear.
      conflicts.push(
        ...hiddenSlotContent(
          state.components[n.definitionId],
          next,
          { ...n, props: { ...n.props, ...values.props } },
          t.label,
          ctx.codeNames
        )
      );
      kept.set(n, values);
    }
  }
  // Fonts ship with their theme. One the site chose itself (a site style, a text style, an element's font, a project
  // component's code) would silently fall back to a system font under a theme without it.
  const fontTokens = new Set(current.tokens.filter((t) => t.group === 'font').map((t) => t.id));
  for (const f of current.fonts)
    // A font the project imported itself stays whatever the theme.
    if (
      !theme.fonts.some((n) => n.family.toLowerCase() === f.family.toLowerCase()) &&
      !projectFontFamilies(state).some((p) => p.family.toLowerCase() === f.family.toLowerCase()) &&
      siteChoosesFamily(state, f.family, fontTokens)
    )
      conflicts.push(`${f.name}: your site uses this font, which ${theme.name} does not include. Choose another font first.`);
  if (conflicts.length)
    throw new EngineError('CONFLICT', `${theme.name} is not compatible with this project: ${conflicts.join(' ')}`, { conflicts });
  const install = (next: ComponentDefinition) => {
    const existing = own(state.components, next.id);
    if (existing?.owner === 'project') fail(`"${next.id}" is already a project component.`);
    // A definition kept for a project component must not change under it.
    if (
      existing &&
      definitionHash(existing) !== definitionHash(next) &&
      (instancesOf(state, next.id).length || dependentsOf(state, next.id).length)
    )
      throw new EngineError('CONFLICT', `${theme.name} has a different "${next.name}" than the one your components use.`);
    state.components[next.id] = clone(next);
    state.themeLock.components[next.id] = { componentId: next.componentId, version: theme.version, hash: definitionHash(next) };
    for (const dep of next.dependencies ?? []) {
      const d = theme.components.find((c) => c.id === dep) ?? fail(`${theme.name} is missing "${dep}", which "${next.name}" needs.`);
      if (!own(state.components, d.id) || definitionHash(state.components[d.id]) !== definitionHash(d)) install(d);
    }
  };
  for (const next of mapping.values()) install(next);
  // A records layout nobody has edited is the new theme's record layout, as a collection made now would start with:
  // judged before its sections move to the new theme's, against the layout the old theme would give it.
  const untouched = Object.values(state.collections).filter(
    (c) => collectionKind(c.settings) === 'structured' && isDefaultLayout(state, c.settings)
  );
  // Only pages and the shared shell move to the new theme. Project components keep their pinned theme
  // dependencies, and theme definitions retained for them stay exactly as they were.
  for (const t of allTrees(state)) {
    if (t.owner.kind === 'component') continue;
    for (const n of Object.values(t.tree.nodes)) {
      if (n.kind !== 'instance' || !mapping.has(n.definitionId)) continue;
      const values = kept.get(n);
      if (values) {
        Object.assign(n.props, values.props);
        if (Object.keys(values.variants).length) n.variants = { ...(n.variants ?? {}), ...values.variants };
      }
      n.definitionId = mapping.get(n.definitionId)!.id;
    }
  }
  // Old theme definitions are dropped once nothing places or needs them, repeating until the set is stable
  // because dropping one can free the definitions it placed.
  let dropped = true;
  while (dropped) {
    dropped = false;
    for (const oldId of mapping.keys()) {
      const old = state.components[oldId];
      if (!old || old.owner !== 'theme' || mapping.get(oldId)!.id === oldId) continue;
      if (instancesOf(state, oldId).length || dependentsOf(state, oldId).length) continue;
      delete state.components[oldId];
      delete state.themeLock.components[oldId];
      dropped = true;
    }
  }
  state.site.themeId = theme.id;
  state.themeLock.theme = themeLockEntry(theme);
  // A variation is the old theme's: its values are kept as the site's own over the new theme, with nothing to start from.
  delete state.tokens.variation;
  for (const c of untouched) {
    c.settings.template = defaultLayout(state, c.settings);
    installLayoutComponents(state, c.settings.template);
  }
  return { rebound: mapping.size };
}
