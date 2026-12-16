/**
 * A theme's opening sections (#6759): the few a page with nothing on it is offered to start from, each led by a
 * heading. New project pictures them on the blank site, and the canvas offers the same ones on its empty page, so the
 * page someone was shown is the page they get.
 */
import type { ThemePack } from './pack';
import { sheetPreviewFile } from './kit-sheets';

/** One opening section: its name, the component it inserts and its thumbnail in the style asked for. */
export interface OpeningSection {
  componentId: string;
  name: string;
  file: string;
}

/** How many a page offers at most: enough to show a choice, few enough to choose at a glance. */
export const OPENING_SECTIONS = 3;

/** A section made for the top of an inner page, not a site's opening (Foundation's Page introduction). */
const innerPage = (tags: readonly string[]) => tags.some((t) => t.toLowerCase() === 'inner page');

/**
 * The theme's hero sections that go in as sections and have a thumbnail, in the theme's own order, in style
 * `variation` when the theme drew any of them in it (one pictured in another style's colours would not be the section
 * the page gets). On Home, an introduction for inner pages comes after the heroes; on any other page, before them. A
 * theme with none offers none. `isSection`: whether a component goes in as a section here (a project's own copy of
 * one decides, see catalogueRole), else as the theme ships it.
 */
export function openingSections(
  pack: ThemePack,
  { variation, home = true, isSection }: { variation?: string; home?: boolean; isSection?: (componentId: string) => boolean } = {}
): OpeningSection[] {
  const pictured = pack.components.filter(
    (c) => c.category === 'hero' && (isSection ? isSection(c.componentId) : c.insertAs !== 'element') && !!pack.previews?.[c.componentId]
  );
  const styled = variation ? pictured.filter((c) => !!pack.previews?.[c.componentId]?.variations?.[variation]) : [];
  const heroes = styled.length ? styled : pictured;
  const ordered = [...heroes.filter((c) => innerPage(c.tags) !== home), ...heroes.filter((c) => innerPage(c.tags) === home)];
  return ordered.slice(0, OPENING_SECTIONS).flatMap((c) => {
    const file = sheetPreviewFile(pack.previews?.[c.componentId], {}, variation);
    return file ? [{ componentId: c.componentId, name: c.name, file }] : [];
  });
}
