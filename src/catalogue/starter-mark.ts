import type { ProjectState } from '@shared/types';
import { sha256Hex } from '@shared/sha256';
import { canonicalJson } from '@shared/starter-parts';

// What a new project's starter made, as marks to tell an untouched site by (#3097, #3842). Kept apart from the starters
// themselves, which build sites with the engine: the editor reads these marks without loading it.

/**
 * What the site is as a whole (#3842), in two parts: its content (details, shared header and footer, every page, its
 * styles and collections), then its component designs, the larger part, read only while the content still matches.
 * The library and the manifest are left out: sample pictures filled in and bookkeeping are not edits.
 */
const siteContentMark = (s: ProjectState): string =>
  `sha256:${sha256Hex(canonicalJson({ site: s.site, pages: s.pages, tokens: s.tokens, collections: s.collections }))}`;
const siteDesignsMark = (s: ProjectState): string => `sha256:${sha256Hex(canonicalJson(s.components))}`;
export const starterSiteMark = (s: ProjectState): NonNullable<ProjectState['manifest']['starterSite']> => ({
  content: siteContentMark(s),
  components: siteDesignsMark(s)
});

/**
 * Whether the site is still exactly as its starter (blank included) made it (#3842): nothing written, styled, added or
 * taken away since, by the author or the AI. A project made any other way (a redesign carrying an older site over, a
 * folder opened as it is) has no mark, or one that no longer matches.
 */
export function isUntouchedStarterSite(state: ProjectState): boolean {
  const mark = state.manifest.starterSite;
  if (!mark || typeof mark !== 'object' || typeof mark.content !== 'string' || typeof mark.components !== 'string') return false;
  // A picture cropped or turned in Assets, or one the starter gave replaced with another file, keeps its ID, so the
  // pages showing it read the same: only its record says so. No starter makes a cropped one.
  const assets = state.assets?.assets ?? {};
  if (Object.values(assets).some((a) => !!a && typeof a === 'object' && !!a.edit)) return false;
  const pictures = mark.pictures && typeof mark.pictures === 'object' ? Object.entries(mark.pictures) : [];
  if (pictures.some(([id, hash]) => !Object.hasOwn(assets, id) || assets[id]?.hash !== hash)) return false;
  return mark.content === siteContentMark(state) && mark.components === siteDesignsMark(state);
}

/**
 * Records the library pictures a new project was given (#3842), once their files are in it: their records are made
 * with the site, and filled in as the sample photos are imported.
 */
export function markStarterPictures(state: ProjectState): void {
  const mark = state.manifest.starterSite;
  if (!mark) return;
  const pictures = Object.fromEntries(
    Object.values(state.assets.assets).flatMap((a) => (a && typeof a.hash === 'string' && a.hash ? [[a.id, a.hash] as const] : []))
  );
  if (Object.keys(pictures).length) mark.pictures = pictures;
  else delete mark.pictures;
}

export { canonicalJson } from '@shared/starter-parts';
