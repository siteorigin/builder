/**
 * Which theme a component came from (#3802). A site can place components from several installed themes, and two of
 * them can both be called "Hero split", so wherever a theme component is named the theme is named with it once the
 * site mixes themes. A site with one theme keeps saying "the theme".
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { findTheme } from '@catalogue/index';
import { definitionPack } from '@engine/install';

export interface ThemeSource {
  /** The pack ID the component came from. */
  id: string;
  /** The theme's name, or its ID when the theme is no longer installed. */
  name: string;
  /** The theme is not installed here (removed since, or a live session's host has it and this computer doesn't), so only its ID remains. */
  removed: boolean;
}

/** The theme a theme component came from; undefined for the project's own components. */
export function themeSourceOf(state: ProjectState, def: ComponentDefinition): ThemeSource | undefined {
  if (def.owner !== 'theme') return undefined;
  const id = definitionPack(state, def);
  const pack = findTheme(id);
  return { id, name: pack?.name ?? id, removed: !pack };
}

/** Whether the site's theme components come from more than one theme, or from one that is not its current theme. */
const mixing = new WeakMap<ProjectState['components'], boolean>();
export function mixesThemes(state: ProjectState): boolean {
  let known = mixing.get(state.components);
  if (known === undefined) {
    const packs = new Set<string>();
    for (const def of Object.values(state.components)) if (def.owner === 'theme') packs.add(definitionPack(state, def));
    known = packs.size > 1 || [...packs].some((p) => p !== state.site.themeId);
    mixing.set(state.components, known);
  }
  return known;
}

/**
 * The theme to name beside a component: set only where it could be confused (the site mixes themes) or where it
 * would be lost (the theme is gone). Undefined means "the theme" says enough.
 */
export function themeToName(state: ProjectState, def: ComponentDefinition): ThemeSource | undefined {
  const src = themeSourceOf(state, def);
  return src && (src.removed || mixesThemes(state)) ? src : undefined;
}

/** "From Foundation", "From Foundation (theme not installed)", or "From the theme". */
export function themeOriginLabel(state: ProjectState, def: ComponentDefinition): string {
  const src = themeToName(state, def);
  return !src ? 'From the theme' : src.removed ? `From ${src.name} (theme not installed)` : `From ${src.name}`;
}
