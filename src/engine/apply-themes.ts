/** Theme switching (`theme.apply`). */
import { type ProjectState, type InstanceNode, type ComponentDefinition } from '@shared/types';
import { collectionKind } from '@shared/collections';
import { isDefaultLayout, defaultLayout, installLayoutComponents } from './collection-layouts';
import { projectFontFamilies, siteChoosesFamily } from '@shared/fonts';
import { listThemes, getTheme, themeLockEntry } from '@catalogue/index';
import { EngineError, fail, allTrees, instancesOf } from './tree';
import { clone, definitionHash } from './install';
import { dependentsOf } from './definitions';
import { contractConflicts, hiddenSlotContent } from './theme-updates';
import type { ApplyContext, OpResult } from './apply-types';
import { own } from './apply-helpers';
import { inheritedValues } from './inherited-values';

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
