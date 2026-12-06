/**
 * The visitor's language selector (issue #1868): the site setting that turns it on, which versions of a page it lists
 * and what it calls each, and the layout and stylesheet the export writes for it, in a cached run as in a fresh one.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation } from '@shared/ops';
import { RUNTIME_DIR, STYLES_DIR, generateProject, languageSelectorSets } from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { languageChoice, ownLanguageName } from '@generator/language-selector';
import { MEDIA_QUERIES } from '@shared/styles';
import { visibleReach } from '@agent/preview-check';
import { describeOps } from '@agent/report';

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
    for (const value of ['yes', null, 1])
      expect(validateOperation({ type: 'site.update', languageSelector: value }).ok, String(value)).toBe(false);
  });
});

describe('what the selector calls each language', () => {
  it('names each in its own language, as a choice in a list is capitalized', () => {
    expect(['en', 'ar', 'ur', 'fr', 'es', 'de', 'ja', 'ru'].map(ownLanguageName)).toEqual([
      'English',
      'العربية',
      'اردو',
      'Français',
      'Español',
      'Deutsch',
      '日本語',
      'Русский'
    ]);
    // A code the platform knows by the one that replaced it is named as that one.
    expect([ownLanguageName('iw'), ownLanguageName('zh-yue')]).toEqual([ownLanguageName('he'), ownLanguageName('yue')]);
    expect(ownLanguageName('zh-yue')).not.toBe('zh-yue');
    // A regional code is named as its readers say it, in its own case.
    expect(ownLanguageName('pt-BR')).toBe('Português (Brasil)');
  });

  it('shows the code as written when the platform has no name for it in that language', () => {
    // Old English has no wording of its own here: never its name in some other language.
    for (const code of ['ang', 'Ang', 'en-12', 'x-private']) expect(ownLanguageName(code)).toBe(code);
    // Arabic in Latin letters has no name in that script here: never its name in Arabic script, read left to right.
    expect(ownLanguageName('ar-Latn')).toBe('ar-Latn');
    expect(languageChoice({ language: 'ar-Latn', route: '/ar-latn/' }, '/ar-latn')).toMatchObject({ name: 'ar-Latn', dir: 'ltr' });
    expect(languageChoice({ language: 'ar', route: '/ar/' }, '/ar')).toMatchObject({ name: 'العربية', dir: 'rtl' });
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

  it('orders the sets by where their first published version is in page order', () => {
    const { s: made, about } = sessions();
    const res = applyOperations(made, [{ type: 'page.duplicate', pageId: byTitle(made, 'Contact').id, title: 'Kontakt' }]);
    const de = (res.results[0] as { pageId: string }).pageId;
    let s = apply(res.state, {
      type: 'page.update',
      pageId: de,
      route: '/de/kontakt/',
      language: 'de',
      linkTranslationTo: byTitle(made, 'Contact').id
    });
    const contact = byTitle(s, 'Contact').id;
    const order = (first: string, second: string) => [first, second, ...s.site.pageOrder.filter((id) => id !== first && id !== second)];
    s = apply(s, { type: 'page.reorder', pageIds: order(contact, about) });
    expect(languages(s)[0]).toEqual(['en', 'de']);
    s = apply(s, { type: 'page.reorder', pageIds: order(about, contact) });
    expect(languages(s)[0]).toEqual(['en', 'ur', 'ar']);
    expect(languages(s)).toHaveLength(2);
  });

  it('lists none for a set whose versions all hide the shared header, and still lists a hidden one on the others', () => {
    const { s: made, about, ar, ur } = sessions();
    let s = apply(made, { type: 'page.update', pageId: ur, showHeader: false }, { type: 'page.update', pageId: ar, showHeader: false });
    expect(languages(s)).toEqual([['en', 'ur', 'ar']]);
    s = apply(s, { type: 'page.update', pageId: about, showHeader: false });
    expect(languages(s)).toEqual([]);
    const files = generateProject(s);
    expect(files.get(LAYOUT)).not.toContain('so-language-selector');
    expect(files.get(`${STYLES_DIR}/site.css`)).not.toContain('so-language-selector');
    // A draft whose header is hidden is left out as any draft is.
    s = apply(s, { type: 'page.update', pageId: about, showHeader: true }, { type: 'page.update', pageId: ur, draft: true });
    expect(languages(s)).toEqual([['en', 'ar']]);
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
    const alone = apply(
      made,
      { type: 'page.update', pageId: ar, linkTranslationTo: null },
      { type: 'page.update', pageId: ur, linkTranslationTo: null }
    );
    expect(languages(alone)).toEqual([]);
    // Two regions of one language are two versions.
    const regional = structuredClone(made);
    regional.pages[ar].language = 'en-GB';
    regional.pages[ur].language = 'en-US';
    expect(languages(regional)).toEqual([['en', 'en-US', 'en-GB']]);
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
    for (const off of [
      apply(s, { type: 'site.update', languageSelector: false }),
      apply(fresh(), { type: 'site.update', languageSelector: true })
    ]) {
      const files = generateProject(off);
      expect(files.get(LAYOUT)).not.toContain('so-language-selector');
      expect(files.get(LAYOUT)).toContain("import { asset } from '$app/paths';");
      expect(files.get(`${STYLES_DIR}/site.css`)).not.toContain('so-language-selector');
    }
  });

  it('expands selector links and the current marker to 44×44px tap targets at phone width in normal and instrumented runs', () => {
    const { s } = sessions();
    const esc = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const phoneRule = new RegExp(`@media ${esc(MEDIA_QUERIES.phone)} \\{([^\\n]*)\\}`);
    const ruleBody = (css: string, selector: string) => new RegExp(`${esc(selector)}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    for (const instrument of [false, true]) {
      const files = generateProject(s, { instrument });
      expect(files.get(LAYOUT), `instrument=${instrument}`).toContain("import '../lib/siteorigin/styles/site.css';");
      const css = files.get(`${STYLES_DIR}/site.css`) ?? '';
      expect(ruleBody(css, 'ul:where(.so-language-selector__list)')).toContain('box-sizing: border-box');
      expect(ruleBody(css, ':where(.so-language-selector a, .so-language-selector__current)')).toContain('min-height: 32px');
      const selectorStart = css.indexOf(':where(.so-language-selector)');
      expect(selectorStart).toBeGreaterThan(-1);
      const match = phoneRule.exec(css.slice(selectorStart));
      expect(match, `instrument=${instrument}`).not.toBeNull();
      const body = match![1];
      expect(ruleBody(body, '.so-language-selector :where(.so-language-selector__list > li)')).toContain('max-inline-size: 100%');
      const choice = ruleBody(body, '.so-language-selector :where(a, .so-language-selector__current)');
      for (const decl of [
        'box-sizing: border-box',
        'min-width: 44px',
        'min-height: 44px',
        'max-inline-size: 100%',
        'justify-content: center',
        'text-align: center',
        'white-space: normal',
        'overflow-wrap: anywhere'
      ]) {
        expect(choice, `instrument=${instrument} ${decl}`).toContain(decl);
      }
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
        expect(cached.get(`${RUNTIME_DIR}/visitor-text.js`)).toContain('const TEXT');
        expect(cached.get(`${RUNTIME_DIR}/visitor-text.js`)).toBe(plain.get(`${RUNTIME_DIR}/visitor-text.js`));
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

describe('what the AI is told the selector changed', () => {
  it('checks the versions whose bar changes: all of them when it is turned on or off, and a set when a version changes', () => {
    const { s, about, ar, ur } = sessions();
    const pages = (state: ProjectState, op: Parameters<typeof applyOperations>[1][number]) => [...visibleReach([op], state).pages].sort();
    const set = [about, ar, ur].sort();
    expect(pages(s, { type: 'site.update', languageSelector: false })).toEqual(set);
    expect(pages(s, { type: 'page.update', pageId: ar, linkTranslationTo: null })).toEqual(set);
    expect(pages(s, { type: 'page.update', pageId: ar, language: 'ar-EG' })).toEqual(set);
    expect(pages(s, { type: 'page.update', pageId: ar, draft: true })).toEqual(set);
    // A page with no versions linked to a version: its new set, and the page itself.
    const contact = byTitle(s, 'Contact').id;
    expect(pages(s, { type: 'page.update', pageId: contact, language: 'de', linkTranslationTo: about })).toEqual([...set, contact].sort());
    // A first link between two pages with none: both.
    const home = s.site.homePageId;
    expect(pages(s, { type: 'page.update', pageId: contact, language: 'de', linkTranslationTo: home })).toEqual([contact, home].sort());
    // A search detail, the same language again, or the setting sent as it is, shows on no other page.
    expect(pages(s, { type: 'page.update', pageId: ar, noindex: true })).toEqual([]);
    expect(pages(s, { type: 'page.update', pageId: ar, language: 'ar' })).toEqual([]);
    expect(pages(s, { type: 'site.update', languageSelector: true })).toEqual([]);
    // Without the selector, a version's language and links are search details alone.
    const off = apply(s, { type: 'site.update', languageSelector: false });
    expect(pages(off, { type: 'page.update', pageId: ar, linkTranslationTo: null })).toEqual([]);
    expect(pages(off, { type: 'page.update', pageId: about, language: 'en-AU' })).toEqual([]);
    expect(visibleReach([{ type: 'page.update', pageId: about, language: 'en-AU' }], off).shared).toBe(false);
  });

  it('links the change to its field in Site settings’ Site details (#2894)', () => {
    const { s } = sessions();
    const op = { type: 'site.update', languageSelector: false } as const;
    const after = applyOperations(s, [op]);
    expect(describeOps([op], s, after.state, after.results)).toEqual([
      expect.objectContaining({
        label: 'Changed the site language selector',
        view: { kind: 'siteSettings', group: 'details', field: 'languageSelector' }
      })
    ]);
  });
});
