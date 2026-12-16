/**
 * The starting points an empty page offers for its first section (#6759): the site theme's opening sections
 * (catalogue/opening-sections), pictured by its thumbnails in the site's style and inserted with one click. They go with
 * the empty page: once it has a section, none is offered.
 */
import type { ProjectState } from '@shared/types';
import { findSiteTheme } from '@catalogue/index';
import { openingSections } from '@catalogue/opening-sections';
import { catalogueRole } from '@engine/insert-role';
import type { PictureRef } from '../../components/PackPreview';

/** One starting point: the section's name, the component it inserts and its thumbnail in the site's style. */
export interface FirstSection {
  componentId: string;
  name: string;
  picture: PictureRef;
}

/** The site theme's opening sections for page `pageId`, as this project would insert them. */
export function firstSections(state: ProjectState, pageId: string): FirstSection[] {
  const pack = findSiteTheme(state);
  if (!pack) return [];
  return openingSections(pack, {
    variation: state.tokens.variation?.id,
    home: pageId === state.site.homePageId,
    isSection: (id) => catalogueRole(state, id) === 'section'
  }).map((s) => ({ componentId: s.componentId, name: s.name, picture: { pack: pack.id, file: s.file } }));
}
