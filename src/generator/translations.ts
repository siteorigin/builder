/**
 * A page's versions in its other languages, as the website links them, and the sets the visitor's language selector
 * lists.
 */
import type { PageDoc, ProjectState } from '@shared/types';
import { languageKey, pageLanguage, translationGroup, translationMembers } from '@shared/languages';
import { showsPart } from '@shared/page-shell';
import { derived } from './cache';
import { languageChoice, type LanguageChoice } from './language-selector';
import { routeId } from './primitives';
import { isDraftPage } from '@engine/published-state';

/**
 * The versions of a published page in each language it has, itself among them, in page order. None for a draft, for a
 * page without translations, and for a set whose pages clash on language (which the editor never lets happen).
 */
export function translationVersions(state: ProjectState, page: PageDoc): Array<{ language: string; route: string; pageId: string }> {
  return distinctVersions(publishedVersions(state, page));
}

/**
 * Every published version of a page in its translation set, itself among them, in page order, clashing or not. A page
 * listed twice in a hand-edited page order is still one version, as the website has it once.
 */
export function publishedVersions(state: ProjectState, page: PageDoc): Array<{ language: string; route: string; pageId: string }> {
  const group = translationGroup(page);
  if (!group || isDraftPage(state, page)) return [];
  return [...new Set(translationMembers(state, group))]
    .filter((p) => state.site.pageOrder.includes(p.id) && !isDraftPage(state, p))
    .map((p) => ({ language: pageLanguage(state.site, p), route: p.route, pageId: p.id }));
}

/**
 * The sets of versions the visitor's language selector lists (generator/language-selector.ts), while the site shows
 * it: each published translation set once, in page order, its versions as translationVersions has them. None while
 * the site does not show it, none for a set whose versions cannot name each other, and none for one whose versions
 * all hide the shared header, which the bar is shown with (a version that hides it is still listed on the others').
 */
export function languageSelectorSets(state: ProjectState): LanguageChoice[][] {
  if (state.site.languageSelector !== true) return [];
  const seen = new Set<string>();
  const sets: LanguageChoice[][] = [];
  for (const id of state.site.pageOrder) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    const group = page && translationGroup(page);
    // A draft has no versions of its own, though its published ones do: it never speaks for its set.
    if (!page || !group || seen.has(group) || isDraftPage(state, page)) continue;
    seen.add(group);
    const versions = translationVersions(state, page);
    // A set none of whose versions shows the shared header shows the bar nowhere.
    if (versions.some((v) => showsPart(state.pages[v.pageId], 'header')))
      sets.push(versions.map((v) => languageChoice(v, routeId(v.route))));
  }
  return sets;
}

/** Whether some page shows the visitor's language selector. */
export const usesLanguageSelector = (state: ProjectState): boolean =>
  derived(state, 'languageSelectorSets', languageSelectorSets).length > 0;

/** Versions that can name each other: at least two, no two in the same language. Otherwise none. */
export function distinctVersions<T extends { language: string }>(members: T[]): T[] {
  const languages = new Set(members.map((m) => languageKey(m.language)));
  return members.length < 2 || languages.size < members.length ? [] : members;
}
