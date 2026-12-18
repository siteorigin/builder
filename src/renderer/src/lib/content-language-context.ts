import { createContext, useContext } from 'react';
import type { ContentLanguage } from './content-language';

/**
 * The language of the content the Inspector shows: its prose fields (a text's words, a button's label, a page's title)
 * are typed in it, so right-to-left prose keeps its order as it is typed. Technical fields (addresses, anchors, names)
 * never take it. Apart from content-language.ts, which the project worker reads (command-search.worker-query.ts) and
 * so must never import React.
 */
export const ContentLanguageContext = createContext<ContentLanguage | null>(null);

/** The lang and dir for a prose field: the content's, or nothing outside a ContentLanguageContext. */
export function useProse(): Partial<ContentLanguage> {
  return useContext(ContentLanguageContext) ?? {};
}
