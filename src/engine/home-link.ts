/**
 * Home's link in a menu that has none yet. A blank site starts with empty menus, as a site of one page has nowhere else
 * to send its visitors (#6866), so the first new page or collection to join one brings Home's link in ahead of its own:
 * a menu of that page alone would leave its visitors with only a link to where they are.
 */
import type { ComponentDefinition, LinkValue, PageDoc, ProjectState } from '@shared/types';
import { languageKey, pageLanguage, siteLanguage } from '@shared/languages';
import { deliveredEntries, hasArchivePages } from '@shared/collections';
import { isDraftPage } from './published-state';
import { EngineError } from './tree';
import { normalizeItem } from './values';

type ListSchema = Extract<ComponentDefinition['properties'][string], { type: 'list' }>;

/** The site's Home page, when it has one. */
const homePage = (state: ProjectState): PageDoc | undefined =>
  Object.hasOwn(state.pages, state.site.homePageId) ? state.pages[state.site.homePageId] : undefined;

/**
 * The link to Home that goes in a menu before a link to something new: `page`, or a collection's index without one.
 * Null when the menu has links already, or no room for both; for a draft page, whose own link the website leaves out;
 * for a page in another language than Home's; and when the menu's rows can't hold it (a short label limit, say).
 */
export function homeLinkFirst(
  state: ProjectState,
  schema: ListSchema,
  links: ReadonlyArray<unknown>,
  page?: Pick<PageDoc, 'draft' | 'language'>
): { label: string; link: LinkValue } | null {
  const home = homePage(state);
  if (!home || links.length) return null;
  if ((schema.max ?? Infinity) < 2 || (schema.maxTopLevel ?? Infinity) < 2) return null;
  if (page?.draft === true) return null;
  const language = page ? pageLanguage(state.site, page) : siteLanguage(state.site);
  if (languageKey(language) !== languageKey(pageLanguage(state.site, home))) return null;
  const row = { label: home.navLabel || home.title, link: { type: 'page', target: home.id } satisfies LinkValue };
  try {
    normalizeItem(schema, row, state, schema.label);
    return row;
  } catch (e) {
    if (e instanceof EngineError) return null;
    throw e;
  }
}

/** Whether Home is all the website has to link to: no other published page, entry's page or collection's index. */
export function homeIsOnlyPage(state: ProjectState): boolean {
  return (
    !Object.values(state.pages).some((p) => p.id !== state.site.homePageId && !isDraftPage(state, p)) &&
    !Object.values(state.collections ?? {}).some((c) => hasArchivePages(c.settings)) &&
    !deliveredEntries(state).length
  );
}
