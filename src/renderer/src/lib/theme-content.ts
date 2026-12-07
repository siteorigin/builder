/**
 * Theme content as the editor offers it (catalogue/content.ts): page layouts in Add page, patterns in Insert, style
 * variations in Site styles. The site's own theme comes first; any other installed theme's content can be placed too,
 * its components installed from that theme. A layout or pattern that shows sample pictures adds them to the project's
 * library in the same change as the content (the main process's LibraryCoordinator.saveWithSamples), so the content
 * shows them as it is placed and one Undo takes them back together.
 */
import type { ProjectState } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import type { PageLayout, Pattern, PackTree } from '@catalogue/content';
import { findTheme, listThemes } from '@catalogue/index';

/** One theme's content of a kind, with the theme it comes from. */
export interface ThemeOffer<T> {
  pack: ThemePack;
  items: T[];
  /** The site's own theme. */
  own: boolean;
}

/** Installed themes the editor offers content from: the site's own first, then every other one a project may use. */
export function offeredThemes(state: ProjectState): ThemePack[] {
  const own = findTheme(state.site.themeId);
  const others = listThemes().filter((t) => t.id !== state.site.themeId && !t.devOnly);
  return own ? [own, ...others] : others;
}

export function pageLayoutsOffered(state: ProjectState): Array<ThemeOffer<PageLayout>> {
  return offeredThemes(state)
    .map((pack) => ({ pack, items: pack.pageLayouts ?? [], own: pack.id === state.site.themeId }))
    .filter((o) => o.items.length > 0);
}

export function patternsOffered(state: ProjectState): Array<ThemeOffer<Pattern>> {
  return offeredThemes(state)
    .map((pack) => ({ pack, items: pack.patterns ?? [], own: pack.id === state.site.themeId }))
    .filter((o) => o.items.length > 0);
}

/** A layout's or pattern's value in a picker: `<themeId>/<id>`. */
export const offerKey = (packId: string, id: string) => `${packId}/${id}`;
export function parseOfferKey(key: string): { packId: string; id: string } | null {
  const at = key.indexOf('/');
  return at > 0 ? { packId: key.slice(0, at), id: key.slice(at + 1) } : null;
}

/** The names of the sections a layout or pattern places, in order, as Insert names the components. */
export function contentSections(pack: ThemePack, tree: PackTree): string[] {
  return tree.rootIds.flatMap((id) => {
    const n = tree.nodes[id];
    if (!n) return [];
    if (n.kind === 'instance') return [pack.components.find((c) => c.componentId === n.componentId)?.name ?? n.componentId];
    return [n.name ?? ('tag' in n ? `<${n.tag}>` : 'Text')];
  });
}
