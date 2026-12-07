/**
 * A site kit as New project draws it (#3758): its first pages, each as the sections it places in order, each section
 * pictured by its component's thumbnail in the first variant option the kit sets on it. The pack build draws these
 * same sections again in each of the theme's style variations (scripts/packs/previews.ts), so a kit chosen with a
 * variation shows that variation's colours and type in its sections as well as in the page around them (#4053).
 */
import type { ComponentPreviews, ThemePack } from './pack';
import type { PackTree, SiteKit } from './content';

/** A dictionary's own entry: a style or option named like an Object property (`constructor`) is never one. */
export const own = <T>(dict: Record<string, T> | undefined, key: string): T | undefined =>
  dict && Object.hasOwn(dict, key) ? dict[key] : undefined;

/** How many of a kit's pages New project draws: Home and the two after it. */
export const KIT_SHEET_PAGES = 3;

/** A section a sheet shows: a component, and the one variant option it is pictured in (none: its defaults). */
export interface SheetSection {
  componentId: string;
  axis?: string;
  option?: string;
}

export interface SheetPage {
  name: string;
  sections: SheetSection[];
}

/**
 * The sections a tree places at its top, as a sheet pictures them: the shared header and footer are drawn apart, and
 * have no thumbnails, as no component of the shell does.
 */
export function sheetSections(pack: Pick<ThemePack, 'components'>, tree: PackTree | undefined): SheetSection[] {
  return (tree?.rootIds ?? []).flatMap((id) => {
    const n = tree!.nodes[id];
    if (n?.kind !== 'instance' || !n.componentId) return [];
    const def = pack.components.find((c) => c.componentId === n.componentId);
    if (def ? def.category === 'shell' : n.componentId.startsWith('shell.')) return [];
    const [axis, option] = Object.entries(n.variants ?? {})[0] ?? [];
    // An option the component has as its default is pictured by the default thumbnail, which is the only one drawn of
    // it; an option bound to a property is known only once placed, so the defaults stand in for it.
    const plain = !axis || typeof option !== 'string' || !option || def?.variantAxes?.[axis]?.default === option;
    return [plain ? { componentId: n.componentId } : { componentId: n.componentId, axis, option }];
  });
}

/** A kit's pages as New project draws them. */
export function kitSheetPages(pack: Pick<ThemePack, 'components' | 'pageLayouts'>, kit: SiteKit): SheetPage[] {
  return kit.pages.slice(0, KIT_SHEET_PAGES).map((p) => ({
    name: p.title,
    sections: sheetSections(pack, p.layout ? pack.pageLayouts?.find((l) => l.id === p.layout)?.tree : p.tree)
  }));
}

/** Every section any of the theme's kits shows, once each: the thumbnails drawn again in each style variation. */
export function kitSheetCases(pack: Pick<ThemePack, 'components' | 'pageLayouts' | 'siteKits'>): SheetSection[] {
  const seen = new Map<string, SheetSection>();
  for (const kit of pack.siteKits ?? [])
    for (const page of kitSheetPages(pack, kit))
      for (const s of page.sections) seen.set(`${s.componentId}\n${s.axis ?? ''}\n${s.option ?? ''}`, s);
  return [...seen.values()];
}

/**
 * The thumbnail a sheet shows of `section` in `variation`: the one drawn in that variation's colours when the theme
 * has it, else the theme's own of the same option, else the section's defaults (in the variation's colours first).
 */
export function sheetPreviewFile(
  previews: ComponentPreviews | undefined,
  section: Pick<SheetSection, 'axis' | 'option'>,
  variation?: string
): string | undefined {
  const styled = variation ? own(previews?.variations, variation) : undefined;
  const option = (p: { variants?: ComponentPreviews['variants'] } | undefined) =>
    section.axis && section.option ? own(own(p?.variants, section.axis), section.option) : undefined;
  return (section.axis ? option(styled) || option(previews) : undefined) || styled?.default || previews?.default || undefined;
}
