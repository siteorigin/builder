/**
 * Where a post import's WordPress menus go (#3706, #6312): each in the header or footer, shown in every language without
 * its own version of that part, or on one language's pages alone. Each such place holds one menu.
 */
import type { PostImportChoices, PostImportMenu, PostImportMenuPart, PostImportResult } from '@shared/api';
import { siteLanguage } from '@shared/languages';
import { shellLanguageMark, shellLanguages, shellMarkFor } from '@shared/shell-languages';
import type { ProjectState } from '@shared/types';
import { languageName } from './language-name';

export type MenuPart = 'header' | 'footer';
/** A place a menu goes: a part of the site, and the language whose pages show it ('' for every one without its own). */
export interface MenuPlace {
  part: MenuPart;
  language: string;
}
/** What the author chose for each menu, by its ID; one not here goes where the review suggests. */
export type MenuPlaces = Readonly<Record<string, MenuPlace | 'none'>>;

const samePlace = (a: MenuPlace, b: MenuPlace) => a.part === b.part && a.language === b.language;

/** What putting a menu in a place does, or why it can't go there. */
export function menuPartAt(m: PostImportMenu, { part, language }: MenuPlace): PostImportMenuPart {
  if (!language) return m[part];
  return m.languages?.find((l) => l.language === language)?.[part] ?? { refused: 'The site has no pages in that language.' };
}

export const menuFits = (m: PostImportMenu, at: MenuPlace): boolean => !('refused' in menuPartAt(m, at));

/** The languages a menu can be shown for in a part, '' first when every language without its own can show it. */
export const menuLanguagesFor = (m: PostImportMenu, part: MenuPart): string[] =>
  ['', ...(m.languages ?? []).map((l) => l.language)].filter((language) => menuFits(m, { part, language }));

/**
 * The language a menu starts at in a part: its links' own, else the first it can be shown for, every one before any
 * alone, that no other menu `placed` has. So a menu in no known language never puts another out before the author says.
 */
export function startLanguage(m: PostImportMenu, part: MenuPart, placed: ReadonlyMap<string, MenuPlace> = new Map()): string {
  const fits = menuLanguagesFor(m, part);
  if (m.language && fits.includes(m.language)) return m.language;
  const free = (language: string) => ![...placed].some(([id, p]) => id !== m.id && samePlace(p, { part, language }));
  return fits.find(free) ?? fits[0] ?? '';
}

/**
 * A language's place as its choice names it: "French only", or "Spanish and its regional forms" when others of
 * `languages` are forms of it, whose pages show its version while they have none (shared/shell-languages.ts).
 */
export const languagePlaceName = (language: string, languages: readonly string[]): string =>
  languages.some((l) => l !== language && shellMarkFor([shellLanguageMark(language)], l, ''))
    ? `${languageName(language)} and its regional forms`
    : `${languageName(language)} only`;

/**
 * Where each menu goes, by its ID: where the author chose, then where its theme location suggests, in the language its
 * links are in, while it can go there and no other menu does.
 */
export function placeMenus(menus: readonly PostImportMenu[], chosen: MenuPlaces): Map<string, MenuPlace> {
  const placed = new Map<string, MenuPlace>();
  for (const explicit of [true, false])
    for (const m of menus) {
      const choice = Object.hasOwn(chosen, m.id) ? chosen[m.id] : undefined;
      const want = explicit ? choice : choice === undefined && m.suggested && { part: m.suggested, language: m.language ?? '' };
      if (!want || want === 'none' || !menuFits(m, want) || [...placed.values()].some((p) => samePlace(p, want))) continue;
      placed.set(m.id, want);
    }
  return placed;
}

/**
 * The author's choices once menu `id` goes to `at`: any other menu there, placed or chosen for it before (on the other
 * way of importing, say), is left out.
 */
export function chooseMenuPlace(was: MenuPlaces, placed: ReadonlyMap<string, MenuPlace>, id: string, at: MenuPlace | 'none'): MenuPlaces {
  if (at === 'none') return { ...was, [id]: 'none' };
  const there = [...placed, ...Object.entries(was)].flatMap(([other, p]) =>
    other !== id && p !== 'none' && samePlace(p, at) ? [[other, 'none'] as const] : []
  );
  return { ...was, ...Object.fromEntries(there), [id]: at };
}

/**
 * The mark of the part a page in the site's own language shows, '' for the shared one, as nearly always: in `language`
 * when the import brings the old site's.
 */
export const siteShellMark = ({ site }: ProjectState, part: MenuPart, language = siteLanguage(site)): string =>
  shellMarkFor(shellLanguages(site.shell[part]), language, language);

/** The menus placed, as Import takes them (PostImportChoices.menus): each part's shared one, and each language's own. */
export function menuChoices(placed: ReadonlyMap<string, MenuPlace>): NonNullable<PostImportChoices['menus']> {
  const out: NonNullable<PostImportChoices['menus']> = {};
  const languages = new Map<string, { language: string; header?: string; footer?: string }>();
  for (const [id, { part, language }] of placed) {
    if (!language) out[part] = id;
    else {
      const own = languages.get(language) ?? { language };
      own[part] = id;
      languages.set(language, own);
    }
  }
  return { ...out, ...(languages.size ? { languages: [...languages.values()] } : {}) };
}

/** Words as a list in a sentence: "a", "a, and b", "a, b, and c". */
const listed = (said: string[]) => (said.length < 2 ? said.join('') : `${said.slice(0, -1).join(', ')}, and ${said.at(-1)}`);

/** What became of the WordPress menus chosen (#3706): "The header menu is now “Main menu”." Empty when none was. */
export function menusImportedSaid(r: Pick<PostImportResult, 'menus'>): string {
  const { header, footer, languages = [] } = r.menus ?? {};
  const said = [{ header, footer, language: '' }, ...languages].flatMap((l) => {
    const whose = l.language ? `${languageName(l.language)} ` : '';
    return [
      ...(l.header !== undefined ? [`the ${whose}header menu is now “${l.header}”`] : []),
      ...(l.footer !== undefined ? [`the ${whose}footer links are now “${l.footer}”`] : [])
    ];
  });
  const all = listed(said);
  return all ? `${all.charAt(0).toUpperCase()}${all.slice(1)}.` : '';
}
