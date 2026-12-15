/** Where a post import's WordPress menus go, in every language or one (#6312): src/renderer/src/lib/import-menus.ts. */
import { describe, expect, it } from 'vitest';
import type { PostImportMenu } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import {
  chooseMenuPlace,
  languagePlaceName,
  menuChoices,
  placeMenus,
  siteShellMark,
  startLanguage,
  type MenuPlaces
} from '../../src/renderer/src/lib/import-menus';

const links = { links: 2 };
const refused = { refused: 'Locked.' };
const menu = (id: string, more: Partial<PostImportMenu> = {}): PostImportMenu => ({
  id,
  name: id,
  locations: [],
  items: [],
  header: links,
  footer: links,
  languages: ['fr', 'ar'].map((language) => ({ language, header: links, footer: links })),
  ...more
});
const places = (menus: PostImportMenu[], chosen: MenuPlaces = {}) => Object.fromEntries(placeMenus(menus, chosen));

describe('where WordPress menus go', () => {
  it('starts a menu at its links’ language, else the shared part, else the first language that can take it', () => {
    expect(startLanguage(menu('a', { language: 'ar' }), 'header')).toBe('ar');
    expect(startLanguage(menu('a'), 'header')).toBe('');
    expect(startLanguage(menu('a', { header: refused }), 'header')).toBe('fr');
    const languages = [{ language: 'fr', header: refused, footer: links }];
    expect(startLanguage(menu('a', { language: 'fr', languages }), 'header')).toBe('');
  });

  it('places a suggested menu in its own language, and nowhere else when it can’t go there', () => {
    expect(places([menu('a', { suggested: 'header', language: 'fr' })])).toEqual({ a: { part: 'header', language: 'fr' } });
    const languages = [{ language: 'fr', header: refused, footer: links }];
    expect(places([menu('a', { suggested: 'header', language: 'fr', languages })])).toEqual({});
  });

  it('holds one menu in each place, the one chosen last, and others in other languages', () => {
    const menus = [menu('a', { suggested: 'header' }), menu('b'), menu('c')];
    let chosen: MenuPlaces = {};
    const choose = (id: string, language: string) =>
      (chosen = chooseMenuPlace(chosen, placeMenus(menus, chosen), id, { part: 'header', language }));
    choose('b', 'fr');
    expect(places(menus, chosen)).toEqual({ a: { part: 'header', language: '' }, b: { part: 'header', language: 'fr' } });
    choose('c', 'fr');
    expect(places(menus, chosen)).toEqual({ a: { part: 'header', language: '' }, c: { part: 'header', language: 'fr' } });
    choose('b', '');
    expect(menuChoices(placeMenus(menus, chosen))).toEqual({ header: 'b', languages: [{ language: 'fr', header: 'c' }] });
  });

  it('starts a menu in no known language, or in one that can’t take it, where no other menu is', () => {
    const placed = placeMenus([menu('a', { suggested: 'header' }), menu('b', { suggested: 'footer' })], {});
    expect(startLanguage(menu('c'), 'header', placed)).toBe('fr');
    const languages = menu('c').languages!.map((l) => (l.language === 'ar' ? { ...l, header: refused } : l));
    expect(startLanguage(menu('c', { language: 'ar', languages }), 'header', placed)).toBe('fr');
    // Its own place is no other menu's, and one with nowhere else takes the place it can.
    expect(startLanguage(menu('a'), 'header', placed)).toBe('');
    expect(startLanguage(menu('c', { languages: undefined }), 'header', placed)).toBe('');
  });

  it('leaves out, for good, a menu chosen for the place on the other way of importing', () => {
    const was: MenuPlaces = { gone: { part: 'header', language: 'fr' } };
    expect(chooseMenuPlace(was, new Map(), 'a', { part: 'header', language: 'fr' })).toEqual({
      gone: 'none',
      a: { part: 'header', language: 'fr' }
    });
  });

  it('names a language with its regional forms when the site has pages in one, as they show its version', () => {
    expect(languagePlaceName('es', ['es', 'es-MX'])).toBe('Spanish and its regional forms');
    expect(languagePlaceName('es-MX', ['es', 'es-MX'])).toBe('Spanish (Mexico) only');
    expect(languagePlaceName('es', ['es', 'est'])).toBe('Spanish only');
    // A page shows its primary language's version alone, so Traditional Chinese's is no Taiwanese page's.
    expect(languagePlaceName('zh-Hant', ['zh-Hant', 'zh-Hant-TW'])).toMatch(/ only$/);
  });

  it('knows the header the site’s own language shows, in the language the import brings when it brings one', () => {
    const state = createStarterState('business', 'Museum', false);
    const { header } = state.site.shell;
    header.nodes.n_french = { ...structuredClone(header.nodes[header.rootIds[0]]), id: 'n_french', language: 'fr' };
    header.rootIds.push('n_french');
    state.site.language = 'fr';
    expect([siteShellMark(state, 'header'), siteShellMark(state, 'header', 'en'), siteShellMark(state, 'footer')]).toEqual(['fr', '', '']);
  });

  it('sends a language’s header and footer together', () => {
    const placed = placeMenus([menu('a'), menu('b')], {
      a: { part: 'header', language: 'ar' },
      b: { part: 'footer', language: 'ar' }
    });
    expect(menuChoices(placed)).toEqual({ languages: [{ language: 'ar', header: 'a', footer: 'b' }] });
  });
});
