/**
 * The theme components Insert offers (#3797): the sections and blocks of the site's own theme and of every other
 * installed theme a project may use (theme-content's offeredThemes, which leaves development fixtures out). Browsing
 * shows the site's theme by default, every theme, or one; search reaches every theme. Another theme's component is
 * placed with node.insert's `packId` (#3796), which installs that theme's design on first use and reuses the
 * project's copy after; the site theme's stays a bare component ID.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import { CATEGORY_LABELS } from '@catalogue/index';
import { catalogueRole } from '@engine/insert-role';
import { axesOf } from '@shared/variants';
import { offeredThemes } from './theme-content';
import { searchedAs, type InsertSpec } from '@shared/insert-search';
import type { InsertAt, InsertRole } from '@shared/insert-at';
import { listOf } from './list-of';

/** The theme's blocks: compact components for a column, a grid cell or a slot, offered beside the column layouts. */
export const BLOCKS = 'Blocks';

/** Which themes Insert's browsing shows: the site's own (the default), every offered theme, or one by its ID. */
export type ThemeView = typeof SITE_VIEW | typeof ALL_VIEW | string;
/** Pack IDs start with a letter (PACK_ID_RE), so neither of these is ever a theme's. */
export const SITE_VIEW = '';
export const ALL_VIEW = '*';

/** One of a theme's sections or blocks, or (in Variants) one of its options, as Insert lists it. */
export interface ThemeComponentItem {
  key: string;
  kind: 'section' | 'block';
  name: string;
  description: string;
  hay: string;
  /** Its tags, which search ranks ahead of the rest of its text. */
  keys?: string;
  /** Its category's name, which search ranks ahead of its tags ("shop" finds the Shop sections first). */
  category?: string;
  group: string;
  spec: InsertSpec;
  /** Its thumbnail, drawn when its theme pack was built. */
  preview?: { pack: string; file: string };
  /** One of its variants: the option's name ("Dark"), and its axis ("Tone"). */
  variant?: { option: string; axis: string };
  /** As the theme ships it, in Variants: the default options that have names of their own ("Soft background"). */
  defaults?: string;
  /** The theme it comes from; `own` for the site's. */
  theme: { id: string; name: string; own: boolean };
}

/**
 * The themes whose components Insert offers: the site's own first, then each other installed theme, less development
 * fixtures. A live session's guest is offered the site's theme alone: placing another theme's component installs it,
 * which is left to the host (live/capabilities).
 */
export function insertThemes(state: ProjectState, guest = false): ThemePack[] {
  const packs = offeredThemes(state);
  return guest ? packs.filter((p) => p.id === state.site.themeId) : packs;
}

/** The view to browse with: the one chosen while it still names an offered theme, else the site's own. */
export function settledView(view: ThemeView, packs: ThemePack[], siteThemeId: string): ThemeView {
  if (view === ALL_VIEW) return packs.some((p) => p.id !== siteThemeId) ? ALL_VIEW : SITE_VIEW;
  if (view === SITE_VIEW || view === siteThemeId) return SITE_VIEW;
  return packs.some((p) => p.id === view) ? view : SITE_VIEW;
}

/**
 * Why another theme's block can't go where a click would put it: the engine places one only inside a section or a slot
 * (#3796), and only a page wraps an element at its top level in a new Section (insertOps), so the top level of a
 * collection's layout, or of the shared header or footer, refuses it. Said on the tile before it is tried.
 */
export function foreignRootRefusal(spec: InsertSpec, plan: { role: InsertRole; at: InsertAt | null }): string | null {
  const { role, at } = plan;
  if (!spec.packId || role !== 'element' || !at || at.parentId) return null;
  return at.owner.kind === 'page' || at.owner.kind === 'component'
    ? null
    : 'A block from another theme goes inside a section or a slot here.';
}

/** Whether a theme's components show while browsing in `view`. */
export const viewShows = (view: ThemeView, packId: string, siteThemeId: string): boolean =>
  view === ALL_VIEW ? true : view === SITE_VIEW ? packId === siteThemeId : packId === view;

/**
 * Each offered theme's sections and blocks, then (when asked for) each variant option on its own, pictured as it
 * inserts. Another theme's are grouped and searched under its name, so two themes' components of one name are told
 * apart, and are placed from that theme. Their options are those of the design a placement uses: the project's copy
 * once it has one, else the theme's.
 */
export function themeComponentItems(state: ProjectState, packs: ThemePack[], showVariants: boolean): ThemeComponentItem[] {
  return packs.flatMap((pack) => {
    const own = pack.id === state.site.themeId;
    const theme = { id: pack.id, name: pack.name, own };
    return pack.components.filter((c) => c.category !== 'shell').flatMap((c) => componentItems(state, pack, c, theme, showVariants));
  });
}

function componentItems(
  state: ProjectState,
  pack: ThemePack,
  c: ComponentDefinition,
  theme: ThemeComponentItem['theme'],
  showVariants: boolean
): ThemeComponentItem[] {
  const shots = pack.previews?.[c.componentId];
  // As it would go in: the project's installed copy decides, once there is one (see catalogueRole).
  const block = catalogueRole(state, c.componentId, theme.own ? undefined : pack.id) === 'element';
  const category = block ? BLOCKS : (CATEGORY_LABELS[c.category] ?? c.category);
  const spec: InsertSpec = theme.own ? { componentId: c.componentId } : { componentId: c.componentId, packId: pack.id };
  const key = theme.own ? `s:${c.componentId}` : `s:${pack.id}:${c.componentId}`;
  const base: ThemeComponentItem = {
    key,
    kind: block ? 'block' : 'section',
    name: c.name,
    description: c.description,
    // Found by its theme's name too, the site's own as well as another's ("aurora hero").
    hay: `${c.name} ${c.description} ${c.tags.join(' ')} ${CATEGORY_LABELS[c.category] ?? c.category} ${block ? 'block' : 'section'} ${pack.name} theme`.toLowerCase(),
    ...searchedAs(c.tags, CATEGORY_LABELS[c.category] ?? c.category),
    group: theme.own ? category : `${category} from ${pack.name}`,
    spec,
    theme,
    ...(shots ? { preview: { pack: pack.id, file: shots.default } } : {})
  };
  if (!showVariants) return [base];
  const placed = Object.hasOwn(state.components, c.id) ? state.components[c.id] : c;
  const axes = axesOf(placed);
  // The options the engine accepts, so every tile inserts.
  const options = axes.flatMap(([axis, a]) =>
    Object.entries(a.options)
      .filter(([option]) => option !== a.default)
      .map(([option, o]): ThemeComponentItem => {
        const file = shots?.variants?.[axis]?.[option];
        // An option named "Default" that is not the theme's default says which default it is ("Default tone").
        const label = o.label.trim().toLowerCase() === 'default' ? `Default ${a.label.toLowerCase()}` : o.label;
        return {
          ...base,
          key: `${key}~${axis}=${option}`,
          hay: `${base.hay} ${a.label} ${label} variant`.toLowerCase(),
          spec: { ...spec, variants: { [axis]: option } },
          variant: { option: label, axis: a.label },
          preview: file ? { pack: pack.id, file } : undefined
        };
      })
  );
  // The theme's default look, named where its options have names of their own (Page introduction: Soft background).
  const named = axes.map(([, a]) => a.options[a.default]?.label).filter((l): l is string => !!l && l.trim().toLowerCase() !== 'default');
  const shipped: ThemeComponentItem = {
    ...base,
    hay: `${base.hay} theme default ${named.join(' ')}`.toLowerCase().trim(),
    ...(named.length ? { defaults: listOf(named) } : {})
  };
  return [shipped, ...options];
}
