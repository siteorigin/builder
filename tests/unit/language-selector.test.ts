/**
 * The visitor's language selector (issue #1868): the site setting that turns it on, which versions of a page it lists
 * and what it calls each, and the layout and stylesheet the export writes for it, in a cached run as in a fresh one.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { validateOperation } from '@shared/ops';
import { STYLES_DIR, generateProject, languageSelectorSets } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { ownLanguageName } from '@generator/language-selector';

const fresh = () => createStarterState('business', 'Test Studio', false);
const byTitle = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!;
const apply = (s: ProjectState, ...ops: Parameters<typeof applyOperations>[1]) => applyOperations(s, ops).state;
const LAYOUT = 'src/routes/+layout.svelte';

/** The starter with About in Arabic and Urdu too, each linked to it, and the selector on. */
function sessions() {
  let s = fresh();
  const about = byTitle(s, 'About').id;
  const copy = (title: string) => {
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId: about, title }]);
    s = res.state;
    return (res.results[0] as { pageId: string }).pageId;
  };
  const ar = copy('الجلسات');
  const ur = copy('سیشن');
  s = apply(
    s,
    { type: 'page.update', pageId: ar, route: '/ar/جلسات/', language: 'ar', linkTranslationTo: about },
    { type: 'page.update', pageId: ur, route: '/ur/sessions/', language: 'ur', linkTranslationTo: about },
    { type: 'site.update', languageSelector: true }
  );
  return { s, about, ar, ur };
}

/** Each set the selector lists, as the languages in it. */
const languages = (s: ProjectState) => languageSelectorSets(s).map((set) => set.map((c) => c.language));

describe('the language selector setting', () => {
  it('is kept only while it is on, and refuses anything but true or false', () => {
    let s = apply(fresh(), { type: 'site.update', languageSelector: true });
    expect(s.site.languageSelector).toBe(true);
    s = apply(s, { type: 'site.update', name: 'Renamed' });
    expect(s.site.languageSelector).toBe(true);
    s = apply(s, { type: 'site.update', languageSelector: false });
    expect('languageSelector' in s.site).toBe(false);
    expect(validateOperation({ type: 'site.update', languageSelector: true }).ok).toBe(true);
    expect(validateOperation({ type: 'site.update', languageSelector: 'yes' }).ok).toBe(false);
  });
});

describe('what the selector calls each language', () => {
  it('names each in its own language, as a choice in a list is capitalized', () => {
    expect(['en', 'ar', 'ur', 'fr', 'es', 'de', 'ja'].map(ownLanguageName)).toEqual(['English', 'العربية', 'اردو', 'Français', 'Español', 'Deutsch', '日本語']);
    // A regional code is named as its readers say it, in its own case.
    expect(ownLanguageName('pt-BR')).toBe('Português (Brasil)');
  });

  it('shows the code as written when the platform has no name for it in that language', () => {
    // Old English has no wording of its own here: never its name in some other language.
    for (const code of ['ang', 'en-12', 'x-private']) expect(ownLanguageName(code)).toBe(code);
  });
});

describe('the versions the selector lists', () => {
  it('lists every published set once, in page order, with each version’s address and route ID', () => {
    const { s } = sessions();
    expect(languageSelectorSets(s)).toEqual([
      [
        { language: 'en', name: 'English', dir: 'ltr', id: '/about', route: '/about/' },
        { language: 'ur', name: 'اردو', dir: 'rtl', id: '/ur/sessions', route: '/ur/sessions/' },
        { language: 'ar', name: 'العربية', dir: 'rtl', id: '/ar/جلسات', route: '/ar/جلسات/' }
      ]
    ]);
    // None while the site does not show it.
    expect(languageSelectorSets(apply(s, { type: 'site.update', languageSelector: false }))).toEqual([]);
  });

  it('still lists the published versions when a draft of the set comes first in page order', () => {
    const { s: made, about, ar, ur } = sessions();
    let s = apply(made, { type: 'page.update', pageId: ur, draft: true });
    s = apply(s, { type: 'page.reorder', pageIds: [ur, ...s.site.pageOrder.filter((id) => id !== ur)] });
    expect(s.site.pageOrder.indexOf(ur)).toBeLessThan(s.site.pageOrder.indexOf(about));
    expect(languages(s)).toEqual([['en', 'ar']]);
    // With only one version published, there is nothing to choose between.
    s = apply(s, { type: 'page.update', pageId: ar, draft: true });
    expect(languages(s)).toEqual([]);
  });

  it('lists none for a set whose versions share a language, or a page linked to nothing', () => {
    const { s: made, ar, ur } = sessions();
    // Hebrew under its old code is the same language (a hand-edited project; the editor never lets it happen).
    const clash = structuredClone(made);
    clash.pages[ar].language = 'he';
    clash.pages[ur].language = 'iw';
    expect(languages(clash)).toEqual([]);
    const alone = apply(made, { type: 'page.update', pageId: ar, linkTranslationTo: null }, { type: 'page.update', pageId: ur, linkTranslationTo: null });
    expect(languages(alone)).toEqual([]);
  });

  it('lists a version search engines are told not to list, which visitors can still read', () => {
    const { s: made, ar } = sessions();
    const s = apply(made, { type: 'page.update', pageId: ar, noindex: true });
    expect(languages(s)).toEqual([['en', 'ur', 'ar']]);
  });
});

describe('the layout and stylesheet the export writes', () => {
  it('writes the selector only while some page shows it', () => {
    const { s } = sessions();
    const on = generateProject(s);
    expect(on.get(LAYOUT)).toContain('class="so-language-selector"');
    expect(on.get(LAYOUT)).toContain("import { asset, resolve } from '$app/paths';");
    expect(on.get(`${STYLES_DIR}/site.css`)).toContain(':where(.so-language-selector)');
    for (const off of [apply(s, { type: 'site.update', languageSelector: false }), apply(fresh(), { type: 'site.update', languageSelector: true })]) {
      const files = generateProject(off);
      expect(files.get(LAYOUT)).not.toContain('so-language-selector');
      expect(files.get(LAYOUT)).toContain("import { asset } from '$app/paths';");
      expect(files.get(`${STYLES_DIR}/site.css`)).not.toContain('so-language-selector');
    }
  });

  it('follows every change to the set in a cached run, as a fresh run writes it', () => {
    const cache = new GenerationCache();
    const run = (s: ProjectState) => {
      for (const instrument of [false, true]) {
        const cached = generateProject(s, { instrument }, cache);
        const plain = generateProject(s, { instrument });
        expect(cached.get(LAYOUT)).toBe(plain.get(LAYOUT));
        expect(cached.get(`${STYLES_DIR}/site.css`)).toBe(plain.get(`${STYLES_DIR}/site.css`));
      }
      return generateProject(s, {}, cache).get(LAYOUT)!;
    };
    const { s: made, ar, ur } = sessions();
    let s = apply(made, { type: 'site.update', languageSelector: false });
    expect(run(s)).not.toContain('so-language-selector');
    s = apply(s, { type: 'site.update', languageSelector: true });
    expect(run(s)).toContain('"/ar/جلسات/"');
    // The Arabic version moves: the English page's selector, whose own document never changed, leads to its new address.
    s = apply(s, { type: 'page.update', pageId: ar, route: '/ar/al-jalasat/' });
    expect(run(s)).toContain('"/ar/al-jalasat/"');
    expect(run(s)).not.toContain('"/ar/جلسات/"');
    s = apply(s, { type: 'page.update', pageId: ur, draft: true });
    expect(run(s)).not.toContain('"/ur/sessions/"');
    s = apply(s, { type: 'page.update', pageId: ar, linkTranslationTo: null });
    expect(run(s)).not.toContain('so-language-selector');
  });
});
