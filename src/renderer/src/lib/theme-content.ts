/**
 * Theme content as the editor offers it (catalogue/content.ts): page layouts in Add page, patterns in Insert, style
 * variations in Site styles. The site's own theme comes first; any other installed theme's content can be placed too,
 * its components installed from that theme. A layout or pattern that shows sample pictures has them imported into
 * the project's library first (importThemeSamples), so the content shows them as it is placed.
 */
import type { ProjectState } from '@shared/types';
import type { BuilderApi } from '@shared/api';
import type { ThemePack } from '@catalogue/pack';
import type { PageLayout, Pattern, PackTree } from '@catalogue/content';
import { findTheme, listThemes } from '@catalogue/index';
import { contentMedia } from '@engine/theme-content';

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

type SampleApi = Pick<BuilderApi['project'], 'importThemeSamples'>;

/**
 * Import the sample pictures `tree` shows into the project's library before it is placed. Answers with a reason when
 * they could not be imported; the content is then placed without them (its pictures left empty), never refused.
 */
export async function prepareSamples(
  project: SampleApi,
  pack: ThemePack,
  tree: PackTree
): Promise<{ problem: string | null; revision?: { from: number; to: number } }> {
  const ids = contentMedia(tree);
  if (!ids.length) return { problem: null };
  try {
    const r = await project.importThemeSamples(pack.id, ids);
    return r.ok ? { problem: null, revision: r.revision } : { problem: r.message };
  } catch (e) {
    return { problem: (e as Error).message || 'The sample pictures could not be added.' };
  }
}

/**
 * The revision to send an edit worked out at `base` against, once prepareSamples ran: the pictures' own commit moved
 * the project on, which says nothing about whether what the edit was worked out from has changed.
 */
export function afterSamples(base: number | undefined, revision?: { from: number; to: number }): number | undefined {
  return base !== undefined && revision && revision.from === base ? revision.to : base;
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
