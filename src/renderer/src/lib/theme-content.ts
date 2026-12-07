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

/** Names run together as a sentence does: "A", "A and B", "A, B and C". */
function andList(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
}

/**
 * What Add page says a page made from `layout` starts with: the layout's own description, then the sections it
 * places by the names Insert shows them under, so each can be found there again. A layout of the one section it is
 * named for (Page introduction) is already named by the picker, so its description stands alone.
 */
export function layoutNote(pack: ThemePack, layout: Pick<PageLayout, 'name' | 'description' | 'tree'>): string {
  const names = contentSections(pack, layout.tree);
  const said = layout.description.trim();
  const lead = said && !/[.!?…]$/.test(said) ? `${said}.` : said;
  const fold = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
  const own = names.length === 1 && fold(names[0]) === fold(layout.name);
  if (!names.length || own) return lead;
  return `${lead ? `${lead} ` : ''}Starts with ${andList(names)}.`;
}
