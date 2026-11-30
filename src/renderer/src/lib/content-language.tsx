import { createContext, useContext, type ComponentProps } from 'react';
import type { ElementRef, ProjectState } from '@shared/types';
import { directionIn, pageDirection, pageLanguage, siteDirection, siteLanguage, type TextDirection } from '@shared/languages';
import { isShellPart } from '@shared/page-shell';
import { shellMarkOf } from '@shared/shell-languages';
import { DraftInput } from '../components/ui';

/** The language the content being edited is written in, and the way it runs. */
export interface ContentLanguage {
  lang: string;
  dir: TextDirection;
}

/**
 * The language of the content the Inspector shows: its prose fields (a text's words, a button's label, a page's title)
 * are typed in it, so right-to-left prose keeps its order as it is typed. Technical fields (addresses, anchors, names)
 * never take it.
 */
export const ContentLanguageContext = createContext<ContentLanguage | null>(null);

/** The lang and dir for a prose field: the content's, or nothing outside a ContentLanguageContext. */
export function useProse(): Partial<ContentLanguage> {
  return useContext(ContentLanguageContext) ?? {};
}

/** A field for prose (a text's words, a label, a title): typed in the content's language, running its way. */
export function ProseInput(props: ComponentProps<typeof DraftInput>) {
  const prose = useProse();
  return <DraftInput {...props} lang={prose.lang} dir={prose.dir} />;
}

/**
 * The language of what is selected, or of the page shown with nothing selected: a page's own language, a header's or
 * footer's language version (the shared one is in the site's language), and the site's language for anything else (a
 * component's design, a collection's layout), which is shown on pages of every language.
 */
export function contentLanguageOf(state: Pick<ProjectState, 'site' | 'pages'>, selection: ElementRef | null, pageId: string | null): ContentLanguage {
  const { site } = state;
  const ofPage = (id: string): ContentLanguage | null => {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    return page ? { lang: pageLanguage(site, page), dir: pageDirection(site, page) } : null;
  };
  const ofSite = { lang: siteLanguage(site), dir: siteDirection(site) };
  if (!selection) return (pageId && ofPage(pageId)) || ofSite;
  const { owner } = selection;
  if (owner.kind === 'page') return ofPage(owner.id) ?? ofSite;
  if (owner.kind === 'shell' && isShellPart(owner.id)) {
    const mark = shellMarkOf(site.shell[owner.id], selection.instancePath[0] ?? selection.nodeId);
    return mark ? { lang: mark, dir: directionIn(site, mark) } : ofSite;
  }
  return ofSite;
}
