/**
 * Each page's language as Pages marks and finds it (#4165), while the site's pages are in more than one.
 */
import { languageKey, pageLanguage, translationGroup } from '@shared/languages';
import type { ProjectState } from '@shared/types';
import { ownLanguageName as selectorName } from '@generator/language-selector';
import { languageName, ownLanguageName } from '../lib/language-name';

export interface PageLanguageMark {
  /** The page's code as the row shows it: "EN", "ES", "EN-GB". */
  code: string;
  /** Its language by name, as it is said. */
  name: string;
  /** The languages of the page's linked versions, by name, in page order; empty when it has none. */
  translations: string[];
  /** The codes Find matches, in lower case: as the page names it, and the canonical one. */
  codes: string[];
  /** The words of its names, in English and in the language itself, for Find. */
  words: string[];
}

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const wordsOf = (s: string) =>
  fold(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** A mark for every page, by ID, or null on a site whose pages are all in one language. */
export function pageLanguageMarks(
  state: Pick<ProjectState, 'site' | 'pages'>,
  indexes: Iterable<{ id: string; language: string }> = []
): Map<string, PageLanguageMark> | null {
  const pages = Object.values(state.pages);
  const codes = new Map(pages.map((p) => [p.id, pageLanguage(state.site, p)]));
  const listings = [...indexes];
  for (const row of listings) codes.set(row.id, row.language);
  if (new Set([...codes.values()].map(languageKey)).size < 2) return null;

  const groups = new Map<string, string[]>();
  // In page order, so a page's versions are named in the order Pages lists them.
  for (const id of new Set([...state.site.pageOrder, ...codes.keys()])) {
    const group = Object.hasOwn(state.pages, id) ? translationGroup(state.pages[id]) : undefined;
    if (group) groups.set(group, [...(groups.get(group) ?? []), id]);
  }

  // Pages share few languages: each is named once.
  const named = new Map<string, Pick<PageLanguageMark, 'code' | 'name' | 'codes' | 'words'>>();
  const describe = (code: string) => {
    let language = named.get(code);
    if (!language) {
      const key = languageKey(code);
      // A replaced tag ("zh-min-nan") may have no name of its own: the one for the code that replaced it.
      const written = languageName(code);
      const current = written === code ? languageName(key) : written;
      const name = current === key ? code : current;
      language = {
        code: code.toUpperCase(),
        name,
        codes: [...new Set([code.toLowerCase(), key])],
        // Its own name as the language fields suggest it, and as the website's language selector writes it.
        words: wordsOf(`${name} ${ownLanguageName(code) ?? ''} ${selectorName(code)}`)
      };
      named.set(code, language);
    }
    return language;
  };

  const marks = new Map<string, PageLanguageMark>(
    pages.map((p) => {
      const group = translationGroup(p);
      const peers = group ? groups.get(group)!.filter((id) => id !== p.id) : [];
      return [p.id, { ...describe(codes.get(p.id)!), translations: [...new Set(peers.map((id) => describe(codes.get(id)!).name))] }];
    })
  );
  for (const row of listings) marks.set(row.id, { ...describe(row.language), translations: [] });
  return marks;
}

/**
 * Whether a find's word names this language: its code, or the code's start up to a subtag ("zh-hant" for
 * "zh-Hant-TW"), or words of its name, every one where punctuation joins several ("d’Ivoire", "Guinea-Bissau"). A
 * name's word may be typed in part from three letters, so a two-letter code never finds another language by the start
 * of its name ("es" is not Estonian).
 */
export function languageFound(mark: PageLanguageMark, word: string): boolean {
  const typed = fold(word).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!typed) return false;
  if (mark.codes.some((code) => code === typed || code.startsWith(`${typed}-`))) return true;
  return wordsOf(typed).every((part) => mark.words.some((w) => w === part || (part.length >= 3 && w.startsWith(part))));
}
