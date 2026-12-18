import type { ElementRef, PageDoc, ProjectState } from '@shared/types';
import { directionIn, pageDirection, pageLanguage, siteDirection, siteLanguage, type TextDirection } from '@shared/languages';
import { isShellPart } from '@shared/page-shell';
import { shellMarkOf } from '@shared/shell-languages';

/** The language the content being edited is written in, and the way it runs. */
export interface ContentLanguage {
  lang: string;
  dir: TextDirection;
}

/** A language on this site, and the way it runs there. */
export function contentLanguage(site: ProjectState['site'], lang: string): ContentLanguage {
  return { lang, dir: directionIn(site, lang) };
}

/** The language a page's words, its title included, are written in, and the way they run. */
export function pageContentLanguage(site: ProjectState['site'], page: PageDoc): ContentLanguage {
  return { lang: pageLanguage(site, page), dir: pageDirection(site, page) };
}

/**
 * The language of what is selected, or of the page shown with nothing selected: a page's own language, a header's or
 * footer's language version (the shared one is in the site's language), and the site's language for anything else (a
 * component's design, a collection's layout, or any of it while editing a component everywhere), which is shown on
 * pages of every language.
 */
export function contentLanguageOf(
  state: Pick<ProjectState, 'site' | 'pages'>,
  selection: ElementRef | null,
  pageId: string | null,
  everywhere = false
): ContentLanguage {
  const { site } = state;
  const ofPage = (id: string): ContentLanguage | null => {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    return page ? pageContentLanguage(site, page) : null;
  };
  const ofSite = { lang: siteLanguage(site), dir: siteDirection(site) };
  // Editing a component everywhere edits its design, shared by pages of every language, whichever page it was entered from.
  if (everywhere) return ofSite;
  if (!selection) return (pageId && ofPage(pageId)) || ofSite;
  const { owner } = selection;
  if (owner.kind === 'page') return ofPage(owner.id) ?? ofSite;
  if (owner.kind === 'shell' && isShellPart(owner.id)) {
    const mark = shellMarkOf(site.shell[owner.id], selection.instancePath[0] ?? selection.nodeId);
    return mark ? { lang: mark, dir: directionIn(site, mark) } : ofSite;
  }
  return ofSite;
}
