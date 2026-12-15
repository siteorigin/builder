/**
 * Text direction and what a generated site says on its own (issue #71): the way a language is written, the author's
 * choice of direction, the built-in and the author's own wording for the skip link, the menu button, landmarks and a
 * form's progress, and a site in Arabic, Hebrew and English as a visitor's browser runs it: the layout, the header
 * and the footer exactly as the export ships them, at desktop and phone widths, moving between pages in different
 * languages without a reload.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { compile, compileModule } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import {
  NOT_FOUND_COMPONENT,
  RUNTIME_DIR,
  STYLES_DIR,
  generateProject,
  notFoundLanguageSections,
  routeId,
  type LanguageSection
} from '@generator/index';
import { GenerationCache } from '@generator/cache';
import { languageDirection, pageDirection, siteDirection } from '@shared/languages';
import {
  NOT_FOUND_TEXT_KEYS,
  VISITOR_TEXT_GROUPS,
  VISITOR_TEXT_KEYS,
  VISITOR_TEXT_LANGUAGES,
  builtInVisitorText,
  resolveVisitorText,
  visitorTextFor
} from '@shared/visitor-text';
import { BUILT_IN_LANGUAGES, builtInLanguage } from '@shared/built-in-language';
import { NOT_FOUND_DEFAULTS, notFoundCopy } from '@shared/not-found';
import { routeCss } from './fixtures/route-css';
import { IDLE_STATE } from './helpers/app-state';

const fresh = () => createStarterState('business', 'Test Studio', false);
const apply = (s: ProjectState, ...ops: Parameters<typeof applyOperations>[1]) => applyOperations(s, ops).state;
const byTitle = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!;

describe('the way a language is written', () => {
  it('runs right to left for Arabic, Hebrew and their kin, and by the script a code names', () => {
    for (const code of [
      'ar',
      'AR',
      'ar-EG',
      'arz',
      'ary',
      'ARZ-EG',
      'ary-MA',
      'arz-Arab',
      'apc',
      'acm',
      'aeb',
      'afb',
      'ajp',
      'arb',
      'bgn',
      'mey',
      'mey-MR',
      'jrb',
      'he',
      'iw',
      'he-IL',
      'fa',
      'fa-IR',
      'ur',
      'ps',
      'dv',
      'yi',
      'ckb',
      'syr',
      'az-Arab',
      'ku-Arab',
      'pa-Arab',
      'zh-Hebr'
    ])
      expect(languageDirection(code), code).toBe('rtl');
    for (const code of [
      'en',
      'en-GB',
      'fr-CA',
      'de',
      'zh-Hant-TW',
      'ja',
      'ar-Latn',
      'arz-Latn',
      'ary-Latn',
      'acy',
      'pga',
      'xaa',
      'mey-SN',
      'az-Latn',
      'az',
      'ku',
      'sr-Cyrl'
    ])
      expect(languageDirection(code), code).toBe('ltr');
    // A language written in another script in one region goes that script's way there (Unicode's likely subtags).
    for (const code of ['pa-PK', 'az-IR', 'ku-IQ', 'ku-IR', 'uz-AF', 'tg-PK', 'kk-CN', 'ky-CN'])
      expect(languageDirection(code), code).toBe('rtl');
    for (const code of ['pa', 'pa-IN', 'az-AZ', 'sd-IN', 'pa-Guru-PK']) expect(languageDirection(code), code).toBe('ltr');
    expect(languageDirection('sd')).toBe('rtl');
  });

  it('follows the site’s choice on pages in its language, and each other language’s own way', () => {
    const site = { language: 'ar' };
    expect(siteDirection(site)).toBe('rtl');
    expect(siteDirection({ language: 'en', direction: 'rtl' })).toBe('rtl');
    expect(siteDirection({ language: 'ar', direction: 'ltr' })).toBe('ltr');
    // Hand-edited nonsense is no choice.
    expect(siteDirection({ language: 'ar', direction: 'sideways' as never })).toBe('rtl');
    expect(siteDirection({ language: '?' })).toBe('ltr');
    const chosen = { language: 'ar', direction: 'ltr' as const };
    expect(pageDirection(chosen, {})).toBe('ltr');
    expect(pageDirection(chosen, { language: 'AR' })).toBe('ltr');
    expect(pageDirection(chosen, { language: 'he' })).toBe('rtl');
    expect(pageDirection(chosen, { language: 'fr' })).toBe('ltr');
  });
});

/** Words of the pieces added in #5044 that really are the same in a language and in English (French "Date"), and no others. */
const NEW_COGNATES: Record<string, string[]> = {
  fr: ['formQuestion', 'formTypeDate', 'shopCollection'],
  it: ['formTypeEmail', 'formTypeFile'],
  nl: ['shopProduct']
};

describe('visitor text', () => {
  it('has every piece in every built-in language, with the same names to fill', () => {
    const fields = VISITOR_TEXT_GROUPS.flatMap((g) => g.fields);
    // Every piece but the not-found page's, which Site styles > Not-found page edits.
    expect(fields.map((f) => f.key).sort()).toEqual(
      VISITOR_TEXT_KEYS.filter((k) => !(NOT_FOUND_TEXT_KEYS as readonly string[]).includes(k)).sort()
    );
    for (const code of BUILT_IN_LANGUAGES)
      for (const key of NOT_FOUND_TEXT_KEYS) expect(builtInVisitorText(code)[key].trim(), `${code} ${key}`).not.toBe('');
    for (const code of BUILT_IN_LANGUAGES) {
      const text = builtInVisitorText(code);
      for (const f of fields) {
        expect(text[f.key].trim(), `${code} ${f.key}`).not.toBe('');
        expect([...text[f.key].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), `${code} ${f.key}`).toEqual([...(f.fills ?? [])].sort());
      }
    }
    expect(builtInVisitorText('ar').menu).toBe('القائمة');
    expect(builtInVisitorText('iw')).toBe(builtInVisitorText('he'));
    // A language without wording of its own reads English.
    expect(builtInVisitorText('sv-CA')).toBe(builtInVisitorText('en'));
  });

  it('ships wording for the major site languages, each with its own words and not English', () => {
    expect([...VISITOR_TEXT_LANGUAGES]).toEqual(['en', 'ar', 'he', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'ja', 'zh', 'zh-Hant', 'ko']);
    const english = builtInVisitorText('en');
    // Words that read the same in a language and in English ("Menu", "Tag", "Home").
    const same = (code: string) =>
      VISITOR_TEXT_KEYS.filter((k) => builtInVisitorText(code)[k] === english[k] && !(NEW_COGNATES[code] ?? []).includes(k));
    for (const code of ['es', 'fr', 'de', 'pt', 'it', 'nl', 'ja', 'zh', 'zh-Hant', 'ko']) {
      expect(builtInVisitorText(code)).not.toBe(english);
      expect(same(code).length, `${code} says ${same(code).join(', ')} as English does`).toBeLessThan(10);
    }
    expect(builtInVisitorText('es').skipLink).toBe('Saltar al contenido');
    expect(builtInVisitorText('fr-CA').skipLink).toBe('Aller au contenu');
    expect(builtInVisitorText('de-AT').menu).toBe('Menü');
    expect(builtInVisitorText('pt-PT')).toBe(builtInVisitorText('pt'));
    expect(builtInVisitorText('ja').searchNone).toBe('「{query}」に一致するページはありません。');
    expect(builtInVisitorText('ko').menu).toBe('메뉴');
    // The two forms of Chinese: an explicit script wins over the region, and nothing after "x" counts.
    for (const [code, form] of [
      ['zh', 'zh'],
      ['zh-CN', 'zh'],
      ['zh-Hans', 'zh'],
      ['zh-Hans-HK', 'zh'],
      ['zh-x-hk', 'zh'],
      ['zh-Hant', 'zh-Hant'],
      ['ZH-hant-cn', 'zh-Hant'],
      ['zh-TW', 'zh-Hant'],
      ['zh-HK', 'zh-Hant'],
      ['zh-MO', 'zh-Hant']
    ] as const)
      expect(builtInLanguage(code), code).toBe(form);
    expect(builtInVisitorText('zh-TW').skipLink).toBe('跳至內容');
    expect(builtInVisitorText('zh-CN').skipLink).toBe('跳到内容');
    for (const code of ['sv', 'ur', 'pl', 'xx', 'zhx']) expect(builtInLanguage(code), code).toBeNull();
  });

  it('says the words themes used to write in English (#5044) in each built-in language, with the author’s wording over them', () => {
    const keys = [
      'audioLabel',
      'audioKicker',
      'audioPlay',
      'audioPause',
      'audioSeek',
      'formField',
      'formQuestion',
      'formTypeEmail',
      'formTypePhone',
      'formTypeUrl',
      'formTypeNumber',
      'formTypeDate',
      'formTypeTime',
      'formTypeFile',
      'formConsentUnstated',
      'formNeedsScript',
      'searchShort',
      'tableScroll',
      'shopPrice',
      'shopProduct',
      'shopCollection',
      'shopPriceInvalid'
    ] as const;
    const fields = VISITOR_TEXT_GROUPS.flatMap((g) => g.fields);
    for (const key of keys) expect(VISITOR_TEXT_KEYS, key).toContain(key);
    expect(fields.filter((f) => f.fills?.includes('number')).map((f) => f.key)).toEqual(['formField', 'formQuestion']);
    const en = builtInVisitorText('en');
    // Each is translated in every language but the cognates above, so a copy of the English cannot slip through.
    for (const code of ['ar', 'he', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'ja', 'zh', 'zh-Hant', 'ko'])
      expect(
        keys.filter((k) => builtInVisitorText(code)[k] === en[k]),
        code
      ).toEqual(NEW_COGNATES[code] ?? []);
    expect(en).toMatchObject({ shopProduct: 'Product', shopCollection: 'Collection', tableScroll: 'Scroll for more columns' });
    expect(en.formField.replace('{number}', '3')).toBe('Field 3');
    expect(builtInVisitorText('de')).toMatchObject({ audioLabel: 'Audioaufnahme', shopPrice: 'Preis', formTypePhone: 'Telefon' });
    expect(builtInVisitorText('fr').formQuestion).toBe('Question {number}');
    expect(builtInVisitorText('ar').shopProduct).toBe('المنتج');
    // An author's own wording for one of them wins over the built-in, in its language only.
    const site = { visitorText: { de: { shopProduct: 'Artikel' } } };
    expect(resolveVisitorText(site, 'de').words.shopProduct).toBe('Artikel');
    expect(resolveVisitorText(site, 'fr').words.shopProduct).toBe('Produit');
  });

  it('marks nothing as English on a page in a language with built-in wording, and uses the author’s override over it', () => {
    const site = { visitorText: { fr: { menu: 'Ouvrir le menu' }, 'zh-hant': { menu: '選單按鈕' } } };
    for (const code of ['es', 'fr-CA', 'de', 'pt-BR', 'it', 'nl', 'ja', 'zh-CN', 'zh-TW', 'ko'])
      expect(resolveVisitorText(site, code).english, code).toEqual([]);
    expect(visitorTextFor(site, 'fr-CA')).toMatchObject({ menu: 'Ouvrir le menu', skipLink: 'Aller au contenu' });
    // A "zh-hant" override is read for exactly that code, and the Simplified wording is untouched.
    expect(visitorTextFor(site, 'zh-Hant').menu).toBe('選單按鈕');
    expect(visitorTextFor(site, 'zh-TW').menu).toBe('選單');
    expect(visitorTextFor(site, 'zh').menu).toBe('菜单');
  });

  it('takes the author’s wording for the exact language, then its primary language, then the built-in wording', () => {
    const site = {
      visitorText: {
        ar: { menu: 'اعرض القائمة', skipLink: 'إلى المحتوى' },
        'ar-eg': { skipLink: 'على طول للمحتوى' },
        sv: { menu: 'Öppna menyn' }
      }
    };
    expect(visitorTextFor(site, 'ar')).toMatchObject({ menu: 'اعرض القائمة', skipLink: 'إلى المحتوى', mainNav: 'القائمة الرئيسية' });
    expect(visitorTextFor(site, 'ar-EG')).toMatchObject({ menu: 'اعرض القائمة', skipLink: 'على طول للمحتوى' });
    expect(visitorTextFor(site, 'sv')).toMatchObject({ menu: 'Öppna menyn', mainNav: 'Main' });
    // Hebrew never takes Arabic wording.
    expect(visitorTextFor(site, 'he').menu).toBe('תפריט');
    // site.json edited by hand: anything but text, or text that shows nothing, is no wording.
    for (const visitorText of [null, 'x', [], { ar: 'x' }, { ar: { menu: 7 } }, { ar: { menu: ' \u200b ' } }] as unknown[])
      expect(visitorTextFor({ visitorText } as never, 'ar').menu).toBe('القائمة');
  });

  it('names the pieces that fall back to English on a page in another language, and only those (issue #1464)', () => {
    const site = { visitorText: { ar: { menu: 'اعرض القائمة' }, sv: { menu: 'Menu', skipLink: ' \u200b ' } } };
    // Swedish and Urdu have no built-in wording: every piece the author left is English. The author's own Swedish
    // "Menu" is Swedish, even though it reads the same as the English.
    const sv = resolveVisitorText(site, 'sv');
    expect(sv.english).toEqual(VISITOR_TEXT_KEYS.filter((k) => k !== 'menu'));
    expect(sv.english).toContain('skipLink');
    expect(resolveVisitorText(site, 'sv-CA').english).toEqual(sv.english);
    expect(resolveVisitorText({ visitorText: { 'sv-ca': { mainNav: 'Principal' }, ...site.visitorText } }, 'sv-CA').english).toEqual(
      sv.english.filter((k) => k !== 'mainNav')
    );
    expect(resolveVisitorText(site, 'ur').english).toEqual([...VISITOR_TEXT_KEYS]);
    expect(resolveVisitorText(site, 'sv').words).toMatchObject({ menu: 'Menu', skipLink: 'Skip to content', mainNav: 'Main' });
    // English pages, and languages with built-in wording or the author's, have nothing to mark.
    for (const code of ['en', 'en-GB', 'EN-us', 'ar', 'ar-MA', 'he', 'iw'])
      expect(resolveVisitorText(site, code).english, code).toEqual([]);
  });

  it('is set piece by piece through the site’s settings, and cleared back to the built-in wording', () => {
    let s = apply(fresh(), {
      type: 'site.update',
      visitorText: { language: 'AR', text: { menu: '  اعرض القائمة  ', skipLink: 'إلى المحتوى' } }
    });
    expect(s.site.visitorText).toEqual({ ar: { menu: 'اعرض القائمة', skipLink: 'إلى المحتوى' } });
    s = apply(s, { type: 'site.update', visitorText: { language: 'he', text: { menu: 'תפריט' } } });
    // One piece changes without touching the others.
    s = apply(s, { type: 'site.update', visitorText: { language: 'ar', text: { skipLink: '' } } });
    expect(s.site.visitorText).toEqual({ ar: { menu: 'اعرض القائمة' }, he: { menu: 'תפריט' } });
    // Wording that shows nothing clears it; a language left with none goes, and so does the map.
    s = apply(s, { type: 'site.update', visitorText: { language: 'ar', text: { menu: '\u200b' } } });
    s = apply(s, { type: 'site.update', visitorText: { language: 'he', text: { menu: ' ' } } });
    expect(s.site.visitorText).toBeUndefined();
    expect(() => apply(s, { type: 'site.update', visitorText: { language: '__proto__', text: { menu: 'x' } } })).toThrow(
      /Language must be a code/
    );
    // A piece that does not exist is turned down, naming the ones that do, even beside real ones.
    expect(() => apply(s, { type: 'site.update', visitorText: { language: 'ar', text: { nonsense: 'x' } } })).toThrow(
      /“nonsense” is not a piece of visitor text\. Use one of: skipLink, menu,/
    );
    expect(() => apply(s, { type: 'site.update', visitorText: { language: 'ar', text: { '': 'x', menu: 'y' } } })).toThrow(
      /“” is not a piece of visitor text/
    );
    // Wording kept by hand under another case is read, and folded under the lower-case code by the next edit.
    const hand = structuredClone(s);
    hand.site.visitorText = { 'Ar-Eg': { menu: 'اعرض', skipLink: '\u200b', mainNav: 7 } } as never;
    expect(visitorTextFor(hand.site, 'ar-EG')).toMatchObject({ menu: 'اعرض', skipLink: 'انتقل إلى المحتوى', mainNav: 'القائمة الرئيسية' });
    expect(
      apply(hand, { type: 'site.update', visitorText: { language: 'ar-EG', text: { mainNav: 'الرئيسية' } } }).site.visitorText
    ).toEqual({ 'ar-eg': { menu: 'اعرض', mainNav: 'الرئيسية' } });
    // Kept under two spellings, each piece comes from the lower-case one first, then the others; an edit keeps them all.
    hand.site.visitorText = { 'AR-EG': { skipLink: 'تخطَّ', menu: 'قديم' }, 'ar-eg': { menu: 'اعرض' } };
    expect(visitorTextFor(hand.site, 'ar-eg')).toMatchObject({ menu: 'اعرض', skipLink: 'تخطَّ' });
    expect(
      apply(hand, { type: 'site.update', visitorText: { language: 'ar-eg', text: { mainNav: 'الرئيسية' } } }).site.visitorText
    ).toEqual({ 'ar-eg': { menu: 'اعرض', skipLink: 'تخطَّ', mainNav: 'الرئيسية' } });
  });

  it('gives the not-found page its default wording in the site’s language', () => {
    expect(notFoundCopy({ language: 'ar' }).heading).toBe('الصفحة غير موجودة');
    expect(notFoundCopy({ language: 'he-IL' }).linkLabel).toBe('מעבר לדף הבית');
    expect(notFoundCopy({ language: 'ar', visitorText: { ar: { notFoundHeading: 'لا شيء هنا' } } }).heading).toBe('لا شيء هنا');
    expect(notFoundCopy({ language: 'fr' }).heading).toBe('Page introuvable');
    expect(notFoundCopy({ language: 'sv' }).heading).toBe('Page not found');
  });
});

describe('Site search and Contact form as they are placed (#2325)', () => {
  it('leave their own labels empty, so a page says the visitor text in its language', () => {
    let s = fresh();
    s = apply(s, { type: 'page.update', pageId: byTitle(s, 'About').id, language: 'fr' });
    const about = byTitle(s, 'About');
    s = apply(
      s,
      { type: 'node.insert', owner: { kind: 'page', id: about.id }, componentId: 'site.search', props: {} },
      { type: 'node.insert', owner: { kind: 'page', id: about.id }, componentId: 'contact.form', props: {} }
    );
    const placed = Object.values(s.pages[about.id].nodes).filter((n): n is InstanceNode => n.kind === 'instance');
    const search = placed.find((n) => s.components[n.definitionId].componentId === 'site.search')!;
    const form = placed.find((n) => s.components[n.definitionId].componentId === 'contact.form')!;
    expect([search.props.label, search.props.buttonLabel, search.props.clearLabel, form.props.submitLabel].map((v) => v ?? '')).toEqual([
      '',
      '',
      '',
      ''
    ]);
    // Nor do the components fall back on English of their own.
    for (const def of [search, form].map((n) => s.components[n.definitionId]))
      expect(def.source).not.toMatch(/(['"`])(Search for|Search|Clear search|Send message)\1/);
    expect(visitorTextFor(s.site, 'fr').searchClear).toBe('Effacer la recherche');
  });
});

describe('the generated wording', () => {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'visitor-text-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('carries the wording of each language the site’s pages are in, and fills names in once', async () => {
    let s = apply(fresh(), { type: 'site.update', language: 'ar', visitorText: { language: 'ar', text: { menu: 'اعرض القائمة' } } });
    const about = byTitle(s, 'About').id;
    s = apply(s, { type: 'page.update', pageId: about, language: 'he' });
    const files = generateProject(s);
    const module = files.get(`${RUNTIME_DIR}/visitor-text.js`)!;
    expect(module).toContain('const SITE = "ar";');
    expect(module).toContain('"menu": "اعرض القائمة"');
    expect(module).toContain('"menu": "תפריט"');
    // Only the languages in use: no English.
    expect(module).not.toContain('"Menu"');
    mkdirSync(join(dir, 'runtime'), { recursive: true });
    writeFileSync(join(dir, 'runtime', 'visitor-text.js'), module);
    const { fill, fillParts } = (await import(/* @vite-ignore */ pathToFileURL(join(dir, 'runtime', 'visitor-text.js')).href)) as {
      fill: (t: string, v: Record<string, unknown>) => string;
      fillParts: (t: string, v: Record<string, unknown>) => Array<{ text: string; name?: string }>;
    };
    // What goes in is never read for names: a search for "{shown}" says just that.
    expect(fill('{count} pages match “{query}”. The first {shown} are shown.', { count: 3, query: '{shown}', shown: 2 })).toBe(
      '3 pages match “{shown}”. The first 2 are shown.'
    );
    expect(fill('{index} of {count} {other}', { index: 1, count: 2 })).toBe('1 of 2 {other}');
    expect(fillParts('{count} pages match “{query}”, {other}', { count: 3, query: 'x' })).toEqual([
      { text: '3', name: 'count' },
      { text: ' pages match “' },
      { text: 'x', name: 'query' },
      { text: '”, {other}' }
    ]);
    expect(fillParts('لا توجد صفحات تطابق «{query}».', { query: 'Studio 5' })).toEqual([
      { text: 'لا توجد صفحات تطابق «' },
      { text: 'Studio 5', name: 'query' },
      { text: '».' }
    ]);
    // A site in one language carries that language alone, and its layout names no other.
    const one = generateProject(fresh());
    expect(one.get(`${RUNTIME_DIR}/visitor-text.js`)).toContain('const SITE = "en";');
    expect(one.get('src/routes/+layout.svelte')).toContain(
      "import { visitorText, visitorTextLang } from '../lib/siteorigin/runtime/visitor-text.js';"
    );
    // An English site has no English to mark.
    expect(one.get(`${RUNTIME_DIR}/visitor-text.js`)).toContain('const ENGLISH = {};');
    expect(one.get('src/routes/+layout.svelte')).not.toContain('speak(');
  });

  it('lists the pieces each language says in English, and only for languages without wording of their own (issue #1464)', () => {
    const english = (s: ProjectState) =>
      JSON.parse(/const ENGLISH = (.*);/.exec(generateProject(s).get(`${RUNTIME_DIR}/visitor-text.js`)!)![1]) as Record<string, string[]>;
    let s = apply(fresh(), { type: 'site.update', language: 'sv', visitorText: { language: 'sv', text: { menu: 'Menu' } } });
    s = apply(
      s,
      { type: 'page.update', pageId: byTitle(s, 'About').id, language: 'ur' },
      { type: 'page.update', pageId: byTitle(s, 'Contact').id, language: 'en-GB' }
    );
    const consent = ['consentTitle', 'consentMessage', 'consentAccept', 'consentReject', 'consentSettings', 'consentClose'];
    // A banner with a box for each purpose, and its words, are for a site with an advertising service alone (#5766).
    const purposes = [
      'consentAnalytics',
      'consentAnalyticsInfo',
      'consentMarketing',
      'consentMarketingInfo',
      'consentAcceptAll',
      'consentRejectAll',
      'consentSave'
    ];
    // The cart's and the storefront's words go only to a site that sells from a Shopify store, which this one does not.
    // Nor do the words of a form's Turnstile check, to a site without one, or an embedded widget's waiting note (#5511).
    // Comments have their own visitor text when an entry shows them (#5779).
    const comments = ['commentsTitle', 'commentsLoad', 'commentsFrom', 'commentsConsent'];
    const all = (drop: string[], banner = false, withComments = false) =>
      VISITOR_TEXT_KEYS.filter(
        (k) =>
          !drop.includes(k) &&
          (banner || !consent.includes(k)) &&
          (withComments || !comments.includes(k)) &&
          !purposes.includes(k) &&
          !/^(cart|store|formCheck)/.test(k) &&
          k !== 'embedConsent'
      );
    // No Light/Dark switch, language selector or consent banner on this site, so their words go nowhere, English or not.
    expect(english(s)).toEqual({ sv: all(['menu', 'themeToggle', 'languages']), ur: all(['themeToggle', 'languages']) });
    s = apply(s, { type: 'token.setColorScheme', mode: 'toggle' });
    expect(english(s)).toEqual({ sv: all(['menu', 'languages']), ur: all(['languages']) });
    // The selector's name goes to a site that shows it on some page: one turned on with no page in two languages has none.
    s = apply(s, { type: 'site.update', languageSelector: true });
    expect(english(s)).toEqual({ sv: all(['menu', 'languages']), ur: all(['languages']) });
    s = apply(s, { type: 'page.update', pageId: byTitle(s, 'About').id, linkTranslationTo: byTitle(s, 'Contact').id });
    expect(english(s)).toEqual({ sv: all(['menu']), ur: all([]) });
    // A site that shows the consent banner says its words too.
    const asking = apply(s, {
      type: 'site.update',
      privacyConsent: true,
      integrations: { googleAnalytics: { measurementId: 'G-AB12CD34EF' } }
    });
    expect(english(asking)).toEqual({ sv: all(['menu'], true), ur: all([], true) });
    const discussing = apply(
      asking,
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_note', title: 'Note', draft: false },
      {
        type: 'collection.update',
        collectionId: 'posts',
        comments: { provider: 'cusdis', enabled: true, clickToLoad: true, settings: { appId: '0f2b9a4e-5c1d-4e8a-9b37-6d1f2a3c4b5e' } }
      }
    );
    expect(english(discussing)).toEqual({ sv: all(['menu'], true, true), ur: all([], true, true) });
    s = apply(s, { type: 'site.update', languageSelector: false });
    expect(english(s)).toEqual({ sv: all(['menu', 'languages']), ur: all(['languages']) });
    // Languages with wording of their own say none of it in English, and the export carries their words.
    s = apply(
      s,
      { type: 'page.update', pageId: byTitle(s, 'Contact').id, language: 'es' },
      { type: 'page.update', pageId: Object.values(s.pages).find((p) => !['About', 'Contact'].includes(p.title))!.id, language: 'zh-TW' }
    );
    expect(english(s)).toEqual({ sv: all(['menu', 'languages']), ur: all(['languages']) });
    const js = generateProject(s).get(`${RUNTIME_DIR}/visitor-text.js`)!;
    expect(js).toContain('Saltar al contenido');
    expect(js).toContain('跳至內容');
  });
});

// ---------------------------------------------------------------------------
// In a browser
// ---------------------------------------------------------------------------

const browserInstalled = existsSync(chromium.executablePath());
const PHONE = '+1 555 0134';
const SERVICE = 'https://forms.test/f/abc123';

/**
 * A site in Arabic with an About page in Hebrew and a Contact page in English, a contact form on its home page, a
 * Contact link in the header's About submenu and a phone link in its footer; the author has their own Arabic wording
 * for the menu button.
 */
function trilingualSite() {
  let s = fresh();
  s = apply(s, { type: 'site.update', language: 'ar', visitorText: { language: 'ar', text: { menu: 'اعرض القائمة' } } });
  s = apply(s, { type: 'page.update', pageId: byTitle(s, 'About').id, language: 'he' });
  s = apply(s, { type: 'page.update', pageId: byTitle(s, 'Contact').id, language: 'en' });
  const home = s.pages[s.site.homePageId];
  // A form placed and left with its own button label empty, as it is placed (#2325): it says the visitor text's.
  const form = makeInstance(s.components[installComponent(s, 'contact.form')], { provider: 'endpoint', endpoint: SERVICE });
  home.nodes[form.id] = form;
  home.rootIds.push(form.id);
  const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
  header.props = {
    ...header.props,
    links: (header.props.links as Array<{ label: string }>).map((l) => (l.label === 'Contact' ? { ...l, sub: true } : l))
  };
  const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
  footer.props = { ...footer.props, contact: [{ id: 'c1', label: PHONE, link: { type: 'tel', target: '+15550134' } }] };
  const files = generateProject(s);
  const css = [...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)].join(
    '\n'
  );
  return { s, files, css, routes: { home: '/', he: routeId(byTitle(s, 'About').route), en: routeId(byTitle(s, 'Contact').route) } };
}

/** `$app/state` whose page moves when the test says so, as SvelteKit's router moves it between pages. */
const STATE_STUB = `let id = $state('/');
export const page = { get route() { return { id }; }, get url() { return new URL('https://site.test' + id); } };
export function go(next) { id = next; }
${IDLE_STATE}`;

/**
 * The layout around the home page (or `body`, which can show `NotFound` and read `page`), starting at route `start`,
 * compiled for the browser; `window.go(routeId)` moves to another page. `base` is the sub-path the site is published under, which resolve() from $app/paths puts
 * before an address.
 */
async function bundleSite(files: Map<string, string>, base = '', start: string | null = '/', body = '<Page />'): Promise<string> {
  const src = new Map<string, string>();
  for (const [path, text] of files) src.set(`\0site/${path}`, text);
  src.set(
    '\0site/Entry.svelte',
    `<script>import { page } from '$app/state'; import Layout from './src/routes/+layout.svelte'; import Page from './src/routes/+page.svelte'; import NotFound from './${NOT_FOUND_COMPONENT}';</script><Layout>${body}</Layout>`
  );
  const entry = `import { flushSync, mount } from 'svelte'; import { go } from '$app/state'; import Entry from '\\0site/Entry.svelte';
go(${JSON.stringify(start)});
mount(Entry, { target: document.getElementById('app') });
flushSync();
window.go = (id) => { go(id); flushSync(); };`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'exported-site',
        resolveId(id, importer) {
          if (id === '\0entry') return id;
          if (id === '$app/paths' || id === '$app/state' || id === '$app/navigation') return `\0${id}`;
          if (id.startsWith('@fontsource') || id.endsWith('.css')) return '\0empty';
          if (importer?.startsWith('\0site/') && id.startsWith('.')) {
            const path = `\0${posix.join(posix.dirname(importer.slice(1)), id)}`;
            if (src.has(path)) return path;
          }
          return src.has(id) ? id : null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0empty') return '';
          if (id === '\0$app/paths')
            return `export const base = ${JSON.stringify(base)}; export const resolve = (p) => base + p; export const asset = (p) => "/" + p;`;
          if (id === '\0$app/state') return compileModule(STATE_STUB, { filename: 'state.svelte.js', generate: 'client' }).js.code;
          if (id === '\0$app/navigation')
            return 'export function afterNavigate() {} export function onNavigate() {} export function beforeNavigate() {} export function snapshot() {}';
          const text = src.get(id);
          if (text === undefined) return null;
          return id.endsWith('.svelte')
            ? compile(text, { filename: id.slice(1), generate: 'client', css: 'injected', runes: true }).js.code
            : text;
        }
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The site did not bundle');
  return chunk.code;
}

/** What the visitor's browser has of the document and the shell, read in the page (passed as text: no DOM types here). */
const READ = `(() => {
  const toggle = document.querySelector('.so-header__toggle');
  const t = toggle.getBoundingClientRect();
  // Where the phone number's first and last characters are drawn.
  const tel = document.querySelector('footer a[href^="tel:"]');
  const node = tel && [...tel.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()) || tel?.querySelector('*')?.firstChild;
  const at = (i) => { const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + 1); return r.getBoundingClientRect().left; };
  const text = node ? node.textContent : '';
  return {
    lang: document.documentElement.lang,
    dir: document.documentElement.dir,
    direction: getComputedStyle(document.body).direction,
    overflow: document.documentElement.scrollWidth - innerWidth,
    toggleSide: t.width ? (t.left + t.width / 2 < innerWidth / 2 ? 'left' : 'right') : 'hidden',
    phoneStartsLeft: node ? at(text.indexOf('+')) < at(text.lastIndexOf('4')) : null
  };
})()`;

/**
 * The menu button's name as Chromium's accessibility tree gives it to screen readers. The button is a native
 * disclosure's summary, which has no ARIA role for a role query to find.
 */
async function menuName(page: Page): Promise<string | undefined> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.so-header__toggle' });
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
    return nodes[0]?.name?.value;
  } finally {
    await cdp.detach();
  }
}

describe.skipIf(!browserInstalled)('a site in Arabic, Hebrew and English in a browser', () => {
  let browser: Browser;
  let script: string;
  let site: ReturnType<typeof trilingualSite>;

  beforeAll(async () => {
    site = trilingualSite();
    const [bundled, launched] = await Promise.allSettled([
      bundleSite(site.files),
      chromium.launch({ headless: true, executablePath: chromium.executablePath() })
    ]);
    if (launched.status === 'fulfilled') browser = launched.value;
    if (bundled.status === 'rejected') throw bundled.reason;
    if (launched.status === 'rejected') throw launched.reason;
    script = bundled.value;
  });
  afterAll(() => browser?.close());

  /** The site's home page in the site's language, as app.html starts it, at a width. */
  async function open(width: number): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.setContent(
      `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>${site.css}</style></head><body><div id="app"></div></body></html>`
    );
    await page.addScriptTag({ content: script });
    return page;
  }

  it('speaks each page’s language in the header and the skip link, and turns the page around, without a reload', async () => {
    const page = await open(390);
    try {
      await page.evaluate(() => ((globalThis as unknown as { same: boolean }).same = true));
      const steps: Array<[string, string, string, string, string, string, string]> = [
        // route, lang, dir, the menu button's name (the author's own in Arabic), the skip link, the navigation's name,
        // the About submenu button's name
        [site.routes.home, 'ar', 'rtl', 'اعرض القائمة', 'انتقل إلى المحتوى', 'القائمة الرئيسية', 'قائمة About الفرعية'],
        [site.routes.he, 'he', 'rtl', 'תפריט', 'דילוג לתוכן', 'תפריט ראשי', 'תפריט המשנה של About'],
        [site.routes.en, 'en', 'ltr', 'Menu', 'Skip to content', 'Main', 'About submenu'],
        [site.routes.home, 'ar', 'rtl', 'اعرض القائمة', 'انتقل إلى المحتوى', 'القائمة الرئيسية', 'قائمة About الفرعية']
      ];
      for (const [route, lang, dir, menu, skip, nav, submenu] of steps) {
        await page.evaluate((id) => (globalThis as unknown as { go: (id: string) => void }).go(id), route);
        const read = (await page.evaluate(READ)) as { lang: string; dir: string; direction: string; overflow: number; toggleSide: string };
        expect([route, read.lang, read.dir, read.direction]).toEqual([route, lang, dir, dir]);
        // The names a screen reader hears, from the accessibility tree.
        expect(await menuName(page)).toBe(menu);
        await expect(page.getByRole('link', { name: skip, exact: true }).count()).resolves.toBe(1);
        // The menu button sits at the end of the header's row: on the left, as the header is the site's Arabic one and
        // runs right to left on every page, the English one too (issue #2841).
        expect(read.toggleSide).toBe('left');
        expect(read.overflow).toBeLessThanOrEqual(0);
        // Opening the menu shows the navigation, named in the page's language. The button keeps its name (the browser
        // says whether the menu is open) and closes it again.
        await page.locator('.so-header__toggle').click();
        await expect(page.getByRole('navigation', { name: nav, exact: true }).count()).resolves.toBe(1);
        await expect(page.locator('.so-header__menu[open]').count()).resolves.toBe(1);
        expect(await menuName(page)).toBe(menu);
        // The button beside About shows the links under it, indented from the start edge of the Arabic header: the
        // right.
        await page.getByRole('button', { name: submenu, exact: true }).click();
        const [left, right] = await page.locator('.so-header__sub').evaluate((el) => {
          const style = (
            globalThis as unknown as { getComputedStyle: (e: unknown) => { paddingLeft: string; paddingRight: string } }
          ).getComputedStyle(el);
          return [style.paddingLeft, style.paddingRight];
        });
        const [start, end] = [right, left];
        expect([route, end]).toEqual([route, '0px']);
        expect(parseFloat(start), route).toBeGreaterThan(0);
        await page.locator('.so-header__toggle').click();
        await expect(page.locator('.so-header__menu[open]').count()).resolves.toBe(0);
      }
      // The same document all along: the layout and the header stayed while the page changed.
      expect(await page.evaluate(() => (globalThis as unknown as { same?: boolean }).same)).toBe(true);
    } finally {
      await page.close();
    }
  });

  it('keeps a phone number in its own order and the page within the window, right to left at every width', async () => {
    for (const width of [390, 1280]) {
      const page = await open(width);
      try {
        for (const route of [site.routes.home, site.routes.he]) {
          await page.evaluate((id) => (globalThis as unknown as { go: (id: string) => void }).go(id), route);
          const read = (await page.evaluate(READ)) as { direction: string; overflow: number; phoneStartsLeft: boolean | null };
          expect(read.direction).toBe('rtl');
          // Nothing hangs off the page's start edge, where a right-to-left page would let it scroll: not the form's hidden trap.
          expect(read.overflow, `${route} at ${width}px`).toBeLessThanOrEqual(0);
          expect(read.phoneStartsLeft, `${route} at ${width}px`).toBe(true);
        }
      } finally {
        await page.close();
      }
    }
  });

  it('sends a message in the page’s language from start to end: its button, its progress and its outcome', async () => {
    const page = await open(390);
    const ar = builtInVisitorText('ar');
    let answer!: () => void;
    const answered = new Promise<void>((done) => (answer = done));
    let status = 200;
    await page.route(`${SERVICE}**`, async (route) => {
      await answered;
      await route.fulfill({ status, contentType: 'application/json', body: '{}', headers: { 'access-control-allow-origin': '*' } });
    });
    try {
      const form = page.locator('form.so-form__form');
      // The spam trap's label, which form-filling software reads, is in Arabic too (issue #3122).
      await expect(form.locator('.so-form__trap label').textContent()).resolves.toBe(`${ar.formHoneypot} `);
      for (const [name, value] of [
        ['name', 'ليلى'],
        ['email', 'layla@example.com'],
        ['message', 'مرحبا']
      ])
        await form.locator(`[name="${name}"]`).fill(value);
      // A stock form's button and messages are the site's visitor text in Arabic, never English beside it.
      await page.getByRole('button', { name: ar.formSubmit, exact: true }).click();
      await expect.poll(() => page.locator('.so-form__status').first().innerText()).toBe(ar.formSendingStatus);
      await expect(form.getByRole('button').innerText()).resolves.toBe(ar.formSending);
      answer();
      await expect.poll(() => page.locator('.so-form__status').first().innerText()).toBe(ar.formSent);
      await expect(page.getByRole('button', { name: ar.formSubmit, exact: true }).count()).resolves.toBe(1);
      // A message the service turns down says so in Arabic too.
      status = 500;
      for (const [name, value] of [
        ['name', 'ليلى'],
        ['email', 'layla@example.com'],
        ['message', 'مرة أخرى']
      ])
        await form.locator(`[name="${name}"]`).fill(value);
      await page.getByRole('button', { name: ar.formSubmit, exact: true }).click();
      // Said as an alert, beside the (then empty) status line.
      await expect.poll(() => page.locator('.so-form__status--error[role="alert"]').innerText()).toBe(ar.formFailed);
      // An email address is typed left to right, whichever way the page runs.
      await expect(
        form
          .locator('[name="email"]')
          .evaluate(
            (el) => (globalThis as unknown as { getComputedStyle: (e: unknown) => { direction: string } }).getComputedStyle(el).direction
          )
      ).resolves.toBe('ltr');
    } finally {
      await page.close();
    }
  });
});

/**
 * A site in Swedish, with an About page in Urdu and a Contact page in British English, and no Swedish or Urdu wording
 * of the site's own but the menu button's (the author's "Menu", which reads the same as the English). Contact sits
 * in the header's About submenu (issue #1464).
 */
function englishFallbackSite() {
  let s = fresh();
  s = apply(s, { type: 'site.update', language: 'sv', visitorText: { language: 'sv', text: { menu: 'Menu' } } });
  s = apply(s, { type: 'page.update', pageId: byTitle(s, 'About').id, language: 'ur' });
  s = apply(s, { type: 'page.update', pageId: byTitle(s, 'Contact').id, language: 'en-GB' });
  const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
  header.props = {
    ...header.props,
    links: (header.props.links as Array<{ label: string }>).map((l) => (l.label === 'Contact' ? { ...l, sub: true } : l))
  };
  const files = generateProject(s);
  const css = [...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)].join(
    '\n'
  );
  return { files, css, routes: { home: '/', ur: routeId(byTitle(s, 'About').route), en: routeId(byTitle(s, 'Contact').route) } };
}

/** The language each of the header's and the skip link's own words are marked with, read in the page. */
const READ_LANGUAGES = `(() => {
  const nav = document.getElementById('so-site-nav');
  const name = document.getElementById(nav.getAttribute('aria-labelledby'));
  const sub = document.querySelector('.so-header__sub-toggle .so-visually-hidden');
  const skip = document.querySelector('.so-skip-link');
  skip.focus();
  const at = skip.getBoundingClientRect();
  return {
    html: document.documentElement.lang,
    skip: skip.getAttribute('lang'),
    skipSide: at.left + at.width / 2 < innerWidth / 2 ? 'left' : 'right',
    menu: document.querySelector('.so-header__toggle .so-visually-hidden').getAttribute('lang'),
    nav: nav.getAttribute('lang'),
    name: name.getAttribute('lang'),
    submenu: [...sub.childNodes].filter((n) => n.textContent).map((n) => [n.textContent, n.nodeType === 1 ? n.getAttribute('lang') : null]),
    // The author's words around the marked ones keep the page's language: the links, and the link's name in the button.
    link: [...new Set([...nav.querySelectorAll('a'), sub].map((el) => el.closest('[lang]').getAttribute('lang')))],
    nameHidden: name.hidden
  };
})()`;

describe.skipIf(!browserInstalled)('English wording on a page in Swedish or Urdu, in a browser', () => {
  let browser: Browser;
  let script: string;
  let site: ReturnType<typeof englishFallbackSite>;

  beforeAll(async () => {
    site = englishFallbackSite();
    const [bundled, launched] = await Promise.allSettled([
      bundleSite(site.files),
      chromium.launch({ headless: true, executablePath: chromium.executablePath() })
    ]);
    if (launched.status === 'fulfilled') browser = launched.value;
    if (bundled.status === 'rejected') throw bundled.reason;
    if (launched.status === 'rejected') throw launched.reason;
    script = bundled.value;
  });
  afterAll(() => browser?.close());

  it('marks the skip link, the menu, the navigation and the submenu as English where they fall back to it, without a reload', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    try {
      await page.setContent(
        `<!doctype html><html lang="sv" dir="ltr"><head><meta charset="utf-8"><style>${site.css}</style></head><body><div id="app"></div></body></html>`
      );
      await page.addScriptTag({ content: script });
      const english = (en: string | null, link: string, side: string, skip = en) => ({
        skip,
        skipSide: side,
        nav: null,
        name: en,
        submenu: [
          ['About', null],
          [' submenu', en]
        ],
        link: [link],
        nameHidden: true
      });
      const steps: Array<[string, string, string | null, ReturnType<typeof english>]> = [
        // route, the page's language, the menu button's mark (the author's Swedish "Menu" is Swedish), the rest
        [site.routes.home, 'sv', null, english('en', 'sv', 'left')],
        // The Swedish header says it is Swedish on the Urdu and English pages, its links with it (issue #2841).
        [site.routes.ur, 'ur', 'en', english('en', 'sv', 'right')],
        // English on an English page is the page's own language: the skip link is not marked. Inside the Swedish
        // header, the wording in the page's English says so.
        [site.routes.en, 'en-GB', 'en-gb', english('en-gb', 'sv', 'left', null)],
        [site.routes.home, 'sv', null, english('en', 'sv', 'left')]
      ];
      for (const [route, lang, menu, rest] of steps) {
        await page.evaluate((id) => (globalThis as unknown as { go: (id: string) => void }).go(id), route);
        expect([route, await page.evaluate(READ_LANGUAGES)]).toEqual([route, { html: lang, menu, ...rest }]);
        // Reading the skip link's side focused it, which shows it over the header's row: put it away again.
        await page.locator('.so-skip-link').blur();
        // What a screen reader is told stays the same words: the marks change only the language they are said in.
        expect(await menuName(page)).toBe('Menu');
        await expect(page.getByRole('link', { name: 'Skip to content', exact: true }).count()).resolves.toBe(1);
        await page.locator('.so-header__toggle').click();
        await expect(page.getByRole('navigation', { name: 'Main', exact: true }).count()).resolves.toBe(1);
        await expect(page.locator('.so-header__nav > span[hidden]').isVisible()).resolves.toBe(false);
        await expect(page.getByRole('button', { name: 'About submenu', exact: true }).count()).resolves.toBe(1);
        await page.locator('.so-header__toggle').click();
      }
    } finally {
      await page.close();
    }
  });
});

/**
 * The site's layout (with its header) as the export prerenders each page, before any of the site's script runs: a
 * page's HTML, by route ID.
 */
async function prerender(files: Map<string, string>): Promise<(route: string) => string> {
  const GEN = '\0gen:';
  const entry = `export { render } from 'svelte/server';\nexport { createRawSnippet } from 'svelte';\nexport { default as Layout } from ${JSON.stringify(GEN + 'src/routes/+layout.svelte')};`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'prerendered-layout',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/state' || id === '$app/navigation') return `\0${id}`;
          if (id.startsWith('@fontsource')) return '\0empty';
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
            if (path.endsWith('.css')) return '\0empty';
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0empty') return { code: '', moduleType: 'js' };
          // Published at the site root, unless a test sets the base path it is published under.
          if (id === '\0$app/paths')
            return "export const resolve = (p) => (globalThis.__base ?? '') + p; export const asset = (p) => '/' + p; export const base = '';";
          // The page being prerendered, which the test sets before each render.
          if (id === '\0$app/state')
            return (
              "export const page = { get route() { return { id: globalThis.__route }; }, get url() { return new URL('https://site.test' + globalThis.__route); } }; " +
              IDLE_STATE
            );
          if (id === '\0$app/navigation')
            return 'export const afterNavigate = () => {}; export const onNavigate = () => {}; export const beforeNavigate = () => {}; export const snapshot = () => {};';
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          if (path.endsWith('.css')) return { code: '', moduleType: 'js' };
          const source = files.get(path)!;
          if (!path.endsWith('.svelte')) return { code: source, moduleType: 'js' };
          return { code: compile(source, { filename: path, generate: 'server', runes: true, css: 'external' }).js.code, moduleType: 'js' };
        }
      }
    ],
    build: {
      write: false,
      ssr: true,
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The layout did not bundle');
  const tmp = mkdtempSync(join(resolve('.tmp'), 'visitor-prerender-'));
  try {
    const file = join(tmp, 'layout.mjs');
    writeFileSync(file, chunk.code);
    const mod = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
      render: (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
      createRawSnippet: (f: () => { render: () => string }) => unknown;
      Layout: unknown;
    };
    return (route) => {
      (globalThis as unknown as { __route: string }).__route = route;
      return mod
        .render(mod.Layout, { props: { children: mod.createRawSnippet(() => ({ render: () => '<div></div>' })) } })
        .body.replace(/<!--[\s\S]*?-->/g, '');
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

describe('English wording on a page in Swedish or Urdu, as the export prerenders it', () => {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const tag = (html: string, pattern: RegExp) => pattern.exec(html)?.[0] ?? '';
  const read = (html: string) => {
    const nav = tag(html, /<nav\b[^>]*>/);
    const nameId = /aria-labelledby="([^"]+)"/.exec(nav)?.[1];
    return {
      skip: tag(html, /<a class="so-skip-link"[^>]*>[^<]*<\/a>/),
      menu: tag(html, /<span class="so-visually-hidden"[^>]*>Menu<\/span>/),
      nav: nav.replace(/ class="[^"]*"/, ''),
      // Svelte's scoping class, which it gives the element when its selectors could reach it, is no part of the wording.
      name: nameId
        ? tag(html, new RegExp(`<span id="${nameId}"[^>]*>[^<]*</span>`))
            .replace(nameId, 'ID')
            .replace(/ class="svelte-[a-z0-9]+"/, '')
        : '',
      submenu: tag(html, /<span class="so-visually-hidden">About[\s\S]*?submenu(<\/span>)+/)
    };
  };

  it('marks the English pieces in the HTML each page is sent as, and none on an English page', async () => {
    const site = englishFallbackSite();
    const page = await prerender(site.files);
    const marked = {
      skip: '<a class="so-skip-link" href="#main" lang="en" data-search-ignore="">Skip to content</a>',
      nav: '<nav id="so-site-nav" aria-labelledby="ID">',
      name: '<span id="ID" hidden="" lang="en">Main</span>',
      submenu: '<span class="so-visually-hidden">About<span lang="en"> submenu</span></span>'
    };
    const sv = read(page(site.routes.home));
    expect({ ...sv, nav: sv.nav.replace(/"so-nav-name:[^"]+"/, '"ID"') }).toEqual({
      ...marked,
      menu: '<span class="so-visually-hidden">Menu</span>'
    });
    const ur = read(page(site.routes.ur));
    expect({ ...ur, nav: ur.nav.replace(/"so-nav-name:[^"]+"/, '"ID"') }).toEqual({
      ...marked,
      menu: '<span class="so-visually-hidden" lang="en">Menu</span>'
    });
    const en = read(page(site.routes.en));
    // The skip link is in the page's own English. The header is the site's Swedish one and says so (issue #2841), so
    // its wording in the page's English says that.
    expect({ ...en, nav: en.nav.replace(/"so-nav-name:[^"]+"/, '"ID"') }).toEqual({
      skip: '<a class="so-skip-link" href="#main" data-search-ignore="">Skip to content</a>',
      menu: '<span class="so-visually-hidden" lang="en-gb">Menu</span>',
      nav: '<nav id="so-site-nav" aria-labelledby="ID">',
      name: '<span id="ID" hidden="" lang="en-gb">Main</span>',
      submenu: '<span class="so-visually-hidden">About<span lang="en-gb"> submenu</span></span>'
    });
    // The navigation's name is an ID no author's anchor can take.
    expect(en.nav).toMatch(/aria-labelledby="so-nav-name:[^"]+"/);
  });

  it('marks Home as English only where it names the brand link, on a site in Swedish alone', async () => {
    let s = fresh();
    s = apply(s, { type: 'site.update', language: 'sv' });
    const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
    const render = async (props: Record<string, unknown>) => {
      header.props = { ...header.props, ...props };
      const files = generateProject(s);
      // A site in one language never calls speak(): the wording is the site's.
      expect(files.get('src/routes/+layout.svelte')).not.toContain('speak(');
      return /<a class="so-header__brand[^"]*"[^>]*>/.exec((await prerender(files))('/'))?.[0] ?? '';
    };
    const unnamed = await render({ siteName: '', showSiteName: true, logo: null });
    expect(unnamed).toContain('aria-label="Home"');
    expect(unnamed).toContain('lang="en"');
    // The author's own name for the link is in the page's language, shown or not.
    for (const props of [
      { siteName: 'Atelier Nord', showSiteName: true, logo: null },
      { siteName: 'Atelier Nord', showSiteName: false, logo: null }
    ])
      expect(await render(props)).not.toContain('lang=');
    // The skip link on that page is marked too, without the layout naming a language.
    const s2 = generateProject(s);
    expect((await prerender(s2))('/')).toContain(
      '<a class="so-skip-link" href="#main" lang="en" data-search-ignore="">Skip to content</a>'
    );
  });
});

describe('the site’s own header and footer on a page in another language, as the export prerenders it (issue #2841)', () => {
  mkdirSync(resolve('.tmp'), { recursive: true });
  /** Each wrapper around a shared part, as the page's HTML opens it. */
  const wrappers = (html: string) => html.match(/<div class="so-shell-language"[^>]*>/g) ?? [];
  /** The mark on the menu button's name, inside the header. */
  const menuMark = (html: string) => /class="so-header__toggle[\s\S]*?<span class="so-visually-hidden"([^>]*)>/.exec(html)?.[1] ?? 'none';
  const english = '<div class="so-shell-language" style="display: contents" lang="en" dir="ltr">';
  const unmarked = '<div class="so-shell-language" style="display: contents">';

  /** An English site whose About page is in Arabic, with no Arabic header or footer of its own. */
  function arabicAbout() {
    const base = fresh();
    const s = apply(base, { type: 'page.update', pageId: byTitle(base, 'About').id, language: 'ar' });
    return { s, ar: routeId(byTitle(s, 'About').route) };
  }

  it('says the English header and footer are English, left to right, on an Arabic page, and nothing on an English one', async () => {
    const { s, ar } = arabicAbout();
    const files = generateProject(s);
    expect(files.has(`${RUNTIME_DIR}/ShellLanguage.svelte`)).toBe(true);
    const page = await prerender(files);
    const arabic = page(ar);
    expect(wrappers(arabic)).toEqual([english, english]);
    // The header opens its wrapper and the footer its own, after the page, which keeps the page's language.
    expect(arabic).toMatch(/<div class="so-shell-language" style="display: contents" lang="en" dir="ltr">\s*<header\b/);
    expect(arabic).toMatch(
      /<main id="main">[\s\S]*<\/main>\s*<div class="so-shell-language" style="display: contents" lang="en" dir="ltr">\s*<footer\b/
    );
    expect(arabic.slice(arabic.indexOf('<main id="main">'), arabic.indexOf('</main>'))).not.toContain('so-shell-language');
    // The menu button's name is the Arabic wording: it says so inside the English header.
    expect(menuMark(arabic)).toBe(' lang="ar"');
    const home = page('/');
    expect(wrappers(home)).toEqual([unmarked, unmarked]);
    expect(menuMark(home)).toBe('');
  });

  it('adds nothing to a part with a version in the page’s language, nor on a site in one language', async () => {
    const { s, ar } = arabicAbout();
    const res = applyOperations(s, [{ type: 'shell.localize', part: 'header', language: 'ar' }]);
    const [copy] = (res.results[0] as { nodeIds: string[] }).nodeIds;
    const localized = apply(res.state, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: copy,
      prop: 'ctaLabel',
      value: 'احجز الآن'
    });
    const files = generateProject(localized);
    // The Arabic header is the page's own; the footer is still the English one.
    const arabic = (await prerender(files))(ar);
    expect(arabic).toContain('احجز الآن');
    expect(wrappers(arabic)).toEqual([english]);
    expect(arabic).toMatch(/<\/main>\s*<div class="so-shell-language"[^>]*>\s*<footer\b/);
    expect(files.get('src/routes/+layout.svelte')).not.toContain('shellHeaderLang ');
    // An alias of the site's language is its language; a page in it running the other way still gets the site's.
    const hebrew = (direction?: 'ltr') => {
      const base = apply(fresh(), { type: 'site.update', language: 'he', ...(direction ? { direction } : {}) });
      return generateProject(apply(base, { type: 'page.update', pageId: byTitle(base, 'About').id, language: 'iw' })).get(
        'src/routes/+layout.svelte'
      )!;
    };
    expect(hebrew()).not.toContain('SoShellLanguage');
    const forced = hebrew('ltr');
    expect(forced).toContain('const shellHeaderLangForeign = new Set(["iw"]);');
    expect(forced).toContain('<SoShellLanguage lang={shellHeaderLang} dir={shellHeaderLang ? "ltr" : undefined}>');
    expect(forced).toContain('shellHeaderLangForeign.has(language.toLowerCase()) ? "he" : undefined');
    const one = generateProject(fresh());
    expect(one.get('src/routes/+layout.svelte')).not.toContain('SoShellLanguage');
    expect(one.has(`${RUNTIME_DIR}/ShellLanguage.svelte`)).toBe(false);
  });
});

describe('the visitor’s language selector, as the export prerenders it (issue #1868)', () => {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const base = globalThis as unknown as { __base?: string };
  afterAll(() => delete base.__base);
  /** The selector on a page's HTML, without the white space between its tags; "" when it shows none. */
  const selector = (html: string) => (/<nav class="so-language-selector"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '').replace(/>\s+</g, '><');

  /** An English site whose sessions page (About) has an Arabic and an Urdu version, and whose Home has its own Arabic one. */
  function sessionsSite() {
    let s = fresh();
    const copy = (title: string, pageId: string) => {
      const res = applyOperations(s, [{ type: 'page.duplicate', pageId, title }]);
      s = res.state;
      return (res.results[0] as { pageId: string }).pageId;
    };
    const about = byTitle(s, 'About').id;
    const ar = copy('الجلسات', about);
    const ur = copy('سیشن', about);
    const arHome = copy('الرئيسية', s.site.homePageId);
    s = apply(
      s,
      { type: 'page.update', pageId: ar, route: '/ar/جلسات/', language: 'ar', linkTranslationTo: about },
      { type: 'page.update', pageId: ur, route: '/ur/sessions/', language: 'ur', linkTranslationTo: about },
      { type: 'page.update', pageId: arHome, route: '/ar/', language: 'ar', linkTranslationTo: s.site.homePageId }
    );
    return { s, ids: { about, ar, ur, arHome } };
  }

  it('lists the page in each language it is published in, each named in its own, under the base path', async () => {
    const { s: off } = sessionsSite();
    // Off unless the author turns it on.
    expect(generateProject(off).get('src/routes/+layout.svelte')).not.toContain('so-language-selector');
    const s = apply(off, { type: 'site.update', languageSelector: true });
    const files = generateProject(s);
    const page = await prerender(files);
    base.__base = '/club';
    const en = '<a href="/club/about/" lang="en" hreflang="en" dir="ltr">English</a>';
    const ar = '<a href="/club/ar/جلسات/" lang="ar" hreflang="ar" dir="rtl">العربية</a>';
    const ur = '<a href="/club/ur/sessions/" lang="ur" hreflang="ur" dir="rtl">اردو</a>';
    const current = (link: string) =>
      link
        .replace(/^<a href="[^"]*"/, '<span class="so-language-selector__current" aria-current="page"')
        .replace(/ hreflang="[^"]*"/, '')
        .replace(/<\/a>$/, '</span>');
    const nav = (label: string, ...items: string[]) =>
      `<nav class="so-language-selector" ${label} data-search-ignore=""><ul class="so-language-selector__list">${items.map((i) => `<li>${i}</li>`).join('')}</ul></nav>`;
    // In page order, the same on every version: the Arabic page is listed in the Arabic Home's section, which comes
    // first (#2294). The landmark is named in the page's language; Urdu has no built-in wording, so its name is
    // English, and says so.
    expect(selector(page(routeId('/about/')))).toBe(nav('aria-label="Language"', ar, current(en), ur));
    expect(selector(page(routeId('/ar/جلسات/')))).toBe(nav('aria-label="اللغة"', current(ar), en, ur));
    expect(selector(page(routeId('/ur/sessions/')))).toBe(nav('aria-label="Language" lang="en"', ar, en, current(ur)));
    // Home's own set of versions is listed on Home's versions, never on the sessions pages; a page in one language has none.
    expect(selector(page('/'))).toBe(
      nav(
        'aria-label="Language"',
        current('<a href="/club/" lang="en" hreflang="en" dir="ltr">English</a>'),
        '<a href="/club/ar/" lang="ar" hreflang="ar" dir="rtl">العربية</a>'
      )
    );
    expect(selector(page(routeId(byTitle(s, 'Contact').route)))).toBe('');
    // It sits just before the shared header, after the skip link.
    const html = page(routeId('/about/'));
    expect(html.indexOf('so-skip-link')).toBeLessThan(html.indexOf('so-language-selector'));
    expect(html.indexOf('so-language-selector')).toBeLessThan(html.indexOf('<header'));
    expect(files.get(`${STYLES_DIR}/site.css`)).toContain('.so-language-selector');
    expect(generateProject(off).get(`${STYLES_DIR}/site.css`)).not.toContain('.so-language-selector');
  });

  it('leaves out a draft version and every page that hides the shared header shows none, while its versions still list it', async () => {
    const { s: made, ids } = sessionsSite();
    let s = apply(made, { type: 'site.update', languageSelector: true }, { type: 'page.update', pageId: ids.ur, showHeader: false });
    let page = await prerender(generateProject(s));
    base.__base = '';
    expect(selector(page(routeId('/ur/sessions/')))).toBe('');
    expect(selector(page(routeId('/about/')))).toContain('href="/ur/sessions/"');
    s = apply(s, { type: 'page.update', pageId: ids.ur, showHeader: true, draft: true });
    page = await prerender(generateProject(s));
    expect(selector(page(routeId('/about/')))).not.toContain('/ur/sessions/');
    expect(selector(page(routeId('/about/')))).toContain('href="/ar/جلسات/"');
  });
});

/**
 * A site in English whose Home page has an Arabic and an Urdu translation, with an inner page in each of those
 * languages and one in Swedish, which has no Home of its own (issue #1845).
 */
function translatedHomeSite() {
  let s = fresh();
  const home = s.site.homePageId;
  const copy = (title: string, pageId = home) => {
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId, title }]);
    s = res.state;
    return (res.results[0] as { pageId: string }).pageId;
  };
  const ar = copy('الرئيسية');
  const ur = copy('صفحہ اول');
  const sv = copy('Équipe', byTitle(s, 'About').id);
  s = apply(
    s,
    { type: 'page.update', pageId: ar, route: '/ar/', language: 'ar', linkTranslationTo: home },
    { type: 'page.update', pageId: ur, route: '/ur/', language: 'ur', linkTranslationTo: home },
    { type: 'page.update', pageId: byTitle(s, 'About').id, language: 'ar' },
    { type: 'page.update', pageId: byTitle(s, 'Contact').id, language: 'ur' },
    { type: 'page.update', pageId: sv, route: '/sv/equipe/', language: 'sv' }
  );
  const files = generateProject(s);
  const css = [...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)].join(
    '\n'
  );
  const route = (title: string) => routeId(byTitle(s, title).route);
  return {
    s,
    files,
    css,
    routes: { home: '/', ar: route('About'), ur: route('Contact'), sv: route('Équipe'), arHome: '/ar', urHome: '/ur' }
  };
}

describe.skipIf(!browserInstalled)('the site name on a translated page, in a browser', () => {
  let browser: Browser;
  let script: string;
  let site: ReturnType<typeof translatedHomeSite>;

  beforeAll(async () => {
    site = translatedHomeSite();
    // Published under a sub-path, which the brand's address keeps.
    const [bundled, launched] = await Promise.allSettled([
      bundleSite(site.files, '/exchange'),
      chromium.launch({ headless: true, executablePath: chromium.executablePath() })
    ]);
    if (launched.status === 'fulfilled') browser = launched.value;
    if (bundled.status === 'rejected') throw bundled.reason;
    if (launched.status === 'rejected') throw launched.reason;
    script = bundled.value;
  });
  afterAll(() => browser?.close());

  it('leads to Home in the page’s language when it has one, and to the default Home otherwise, without a reload', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    try {
      await page.setContent(
        `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"><style>${site.css}</style></head><body><div id="app"></div></body></html>`
      );
      await page.addScriptTag({ content: script });
      const steps: Array<[string, string]> = [
        [site.routes.home, '/exchange/'],
        [site.routes.ar, '/exchange/ar/'],
        [site.routes.ur, '/exchange/ur/'],
        [site.routes.arHome, '/exchange/ar/'],
        // Swedish has no Home of its own: the default Home it is.
        [site.routes.sv, '/exchange/'],
        [site.routes.home, '/exchange/']
      ];
      for (const [route, href] of steps) {
        await page.evaluate((id) => (globalThis as unknown as { go: (id: string) => void }).go(id), route);
        expect([route, await page.locator('a.so-header__brand').getAttribute('href')]).toEqual([route, href]);
      }
    } finally {
      await page.close();
    }
  });
});

describe('Home in each language, as the export writes it (issue #1845)', () => {
  const homes = (files: Map<string, string>) =>
    JSON.parse(/\nconst HOME = (\{[\s\S]*?\});\n/.exec(files.get(`${RUNTIME_DIR}/visitor-text.js`)!)![1]) as Record<string, string>;

  it('names a version of Home only while it is published and linked, an exact language at a time, in a cached run too', () => {
    const cache = new GenerationCache();
    const run = (s: ProjectState) => {
      const out = generateProject(s, {}, cache);
      expect(homes(out)).toEqual(homes(generateProject(s)));
      return homes(out);
    };
    let s = fresh();
    const copy = (title: string, pageId: string) => {
      const res = applyOperations(s, [{ type: 'page.duplicate', pageId, title }]);
      s = res.state;
      return (res.results[0] as { pageId: string }).pageId;
    };
    const ar = copy('الرئيسية', s.site.homePageId);
    const he = copy('דף הבית', s.site.homePageId);
    const iw = copy('צוות', byTitle(s, 'About').id);
    s = apply(
      s,
      { type: 'page.update', pageId: ar, route: '/ar/', language: 'ar' },
      { type: 'page.update', pageId: he, route: '/he/', language: 'he', linkTranslationTo: s.site.homePageId },
      { type: 'page.update', pageId: iw, route: '/iw/team/', language: 'iw' },
      { type: 'page.update', pageId: byTitle(s, 'About').id, language: 'AR' },
      { type: 'page.update', pageId: byTitle(s, 'Contact').id, language: 'ar-EG' }
    );
    // An Arabic page at /ar/ that is no translation of Home is not Home in Arabic. A page in Hebrew under its old
    // code, iw, has Home in Hebrew.
    expect(run(s)).toEqual({ he: '/he/', iw: '/he/' });
    s = apply(s, { type: 'page.update', pageId: ar, linkTranslationTo: s.site.homePageId });
    // Arabic however it is spelled; Egyptian Arabic has no Home of its own, so it keeps the default Home.
    expect(run(s)).toEqual({ ar: '/ar/', he: '/he/', iw: '/he/' });
    expect(run(apply(s, { type: 'page.update', pageId: ar, draft: true }))).toEqual({ he: '/he/', iw: '/he/' });
    expect(run(apply(s, { type: 'page.update', pageId: ar, linkTranslationTo: null }))).toEqual({ he: '/he/', iw: '/he/' });
    expect(run(apply(s, { type: 'page.update', pageId: ar, route: '/arabic/' }))).toEqual({ ar: '/arabic/', he: '/he/', iw: '/he/' });
  });
});

describe('the not-found page in each language section (issue #1910)', () => {
  /** A section as the generated runtime lists it. */
  const sections = (files: Map<string, string>) =>
    JSON.parse(/\nconst SECTIONS = (\[[\s\S]*?\]);\n/.exec(files.get(`${RUNTIME_DIR}/visitor-text.js`)!)![1]) as LanguageSection[];

  it('makes a section of each published, linked translation of Home, deepest first, in a cached run too', () => {
    const cache = new GenerationCache();
    const run = (s: ProjectState) => {
      const out = generateProject(s, {}, cache);
      expect(sections(out)).toEqual(sections(generateProject(s)));
      expect(sections(out)).toEqual(notFoundLanguageSections(s));
      return sections(out);
    };
    const { s } = translatedHomeSite();
    const ar = { route: '/ar/', language: 'ar', dir: 'rtl' };
    const ur = { route: '/ur/', language: 'ur', dir: 'rtl' };
    expect(run(s)).toEqual([ar, ur]);
    // A translated page that is not Home makes no section.
    const swedish = Object.values(s.pages).find((p) => p.route === '/sv/equipe/')!.id;
    expect(run(apply(s, { type: 'page.update', pageId: swedish, linkTranslationTo: byTitle(s, 'About').id }))).toEqual([ar, ur]);
    const arHome = Object.values(s.pages).find((p) => p.route === '/ar/')!.id;
    // A Home drafted or unlinked is no section; a translated inner page (Swedish) never makes one.
    expect(run(apply(s, { type: 'page.update', pageId: arHome, draft: true }))).toEqual([ur]);
    expect(run(apply(s, { type: 'page.update', pageId: arHome, linkTranslationTo: null }))).toEqual([ur]);
    expect(run(apply(s, { type: 'page.update', pageId: arHome, route: '/arabic/' }))).toEqual([{ ...ar, route: '/arabic/' }, ur]);
    // A deeper section comes first, so an address under both is in the deeper one.
    const res = applyOperations(s, [{ type: 'page.duplicate', pageId: s.site.homePageId, title: 'الرئيسية مصر' }]);
    const eg = (res.results[0] as { pageId: string }).pageId;
    expect(
      run(apply(res.state, { type: 'page.update', pageId: eg, route: '/ar/eg/', language: 'ar-EG', linkTranslationTo: s.site.homePageId }))
    ).toEqual([{ route: '/ar/eg/', language: 'ar-EG', dir: 'rtl' }, ar, ur]);
    // A site in one language has none.
    expect(run(fresh())).toEqual([]);
  });

  it('finds the section a missing address is under, whole segment by whole segment, under the site’s sub-path', async () => {
    const { s } = translatedHomeSite();
    const arHome = Object.values(s.pages).find((p) => p.route === '/ar/')!.id;
    const unicode = apply(s, { type: 'page.update', pageId: arHome, route: '/عربي/' });
    mkdirSync(resolve('.tmp'), { recursive: true });
    const dir = mkdtempSync(join(resolve('.tmp'), 'not-found-sections-'));
    try {
      const load = async (state: ProjectState, name: string) => {
        const file = join(dir, `${name}.mjs`);
        writeFileSync(file, generateProject(state).get(`${RUNTIME_DIR}/visitor-text.js`)!);
        return (await import(pathToFileURL(file).href)) as {
          missingSection: (path: string, resolve: (p: string) => string) => LanguageSection | null;
        };
      };
      const { missingSection } = await load(s, 'site');
      const under = (path: string, base = '/exchange') => missingSection(path, (p) => base + p)?.language ?? null;
      expect(under('/exchange/ar/sessions/missing')).toBe('ar');
      expect(under('/exchange/ur/sessions/missing/')).toBe('ur');
      expect(under('/exchange/ar')).toBe('ar');
      // Not under a section: a longer segment, another sub-path, outside the sub-path, or a slash that is part of a segment.
      expect(under('/exchange/ar-news/missing')).toBeNull();
      expect(under('/exchange2/ar/missing')).toBeNull();
      expect(under('/ar/missing')).toBeNull();
      expect(under('/exchange/ar%2Fmissing')).toBeNull();
      expect(under('/exchange/missing')).toBeNull();
      // At the root, and as SvelteKit's resolve() gives an address relative to the page.
      expect(under('/ur/x', '')).toBe('ur');
      expect(under('/ur/x', '.')).toBe('ur');
      // Under two sections, the deeper one; an empty segment inside the path is part of the address.
      const res = applyOperations(s, [{ type: 'page.duplicate', pageId: s.site.homePageId, title: 'الرئيسية مصر' }]);
      const eg = (res.results[0] as { pageId: string }).pageId;
      const nested = await load(
        apply(res.state, { type: 'page.update', pageId: eg, route: '/ar/eg/', language: 'ar-EG', linkTranslationTo: s.site.homePageId }),
        'nested'
      );
      const nestedUnder = (path: string) => nested.missingSection(path, (p) => '/exchange' + p)?.language ?? null;
      expect(nestedUnder('/exchange/ar/eg/missing')).toBe('ar-EG');
      expect(nestedUnder('/exchange/ar/egypt/missing')).toBe('ar');
      expect(nestedUnder('/exchange/ar//eg/missing')).toBe('ar');
      // A section whose address is not ASCII matches the address as browsers send it, encoded.
      const other = await load(unicode, 'unicode');
      expect(other.missingSection(`/exchange/${encodeURIComponent('عربي')}/missing`, (p) => '/exchange' + p)?.language).toBe('ar');
      expect(other.missingSection('/exchange/%E0%A4%A/missing', (p) => '/exchange' + p)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('marks the built-in English pieces of a language without built-in wording, and none of the author’s own', () => {
    let { s } = translatedHomeSite();
    const marked = (state: ProjectState) => JSON.parse(/const ENGLISH = (.*);/.exec(generateProject(state).get(NOT_FOUND_COMPONENT)!)![1]);
    const all = ['notFoundHeading', 'notFoundMessage', 'notFoundLinkLabel'];
    expect(marked(s)).toEqual({ ur: all, sv: all });
    s = apply(s, { type: 'site.update', visitorText: { language: 'ur', text: { notFoundHeading: 'صفحہ نہیں ملا' } } });
    expect(marked(s)).toEqual({ ur: ['notFoundMessage', 'notFoundLinkLabel'], sv: all });
    // The layout listens for the section, and turns the document's language and direction with it.
    const layout = generateProject(s).get('src/routes/+layout.svelte')!;
    expect(layout).toContain('hearMissing((section) => (missing = section));');
    expect(layout).toContain('const language = $derived(missing ? missing.language :');
    expect(layout).toContain('document.documentElement.dir = missing ? missing.dir :');
  });

  describe.skipIf(!browserInstalled)('in a browser, at a missing address under the site’s sub-path', () => {
    let browser: Browser;
    let script: string;
    let site: ReturnType<typeof translatedHomeSite>;

    beforeAll(async () => {
      site = translatedHomeSite();
      // The author's own Urdu heading; Urdu has no built-in wording for the rest.
      site.s = apply(site.s, { type: 'site.update', visitorText: { language: 'ur', text: { notFoundHeading: 'صفحہ نہیں ملا' } } });
      // A search page and a Visit page, each with an Arabic version, and the not-found page's ways on to them (#2211).
      site.s = apply(
        site.s,
        // Listed straight after Home, ahead of the Arabic section and its own search page.
        { type: 'page.create', pageId: 'pg_search', title: 'Search', route: '/search/', afterPageId: site.s.site.homePageId },
        { type: 'node.insert', owner: { kind: 'page', id: 'pg_search' }, componentId: 'site.search', index: 0 },
        { type: 'page.create', pageId: 'pg_ar_search', title: 'بحث', route: '/ar/search/', afterPageId: 'pg_search' },
        { type: 'page.update', pageId: 'pg_ar_search', language: 'ar', linkTranslationTo: 'pg_search' },
        { type: 'node.insert', owner: { kind: 'page', id: 'pg_ar_search' }, componentId: 'site.search', index: 0 },
        { type: 'page.create', pageId: 'pg_visit', title: 'Visit', route: '/visit/' },
        { type: 'page.create', pageId: 'pg_ar_visit', title: 'زورونا', route: '/ar/visit/', afterPageId: 'pg_visit' },
        { type: 'page.update', pageId: 'pg_ar_visit', language: 'ar', linkTranslationTo: 'pg_visit' },
        {
          type: 'site.update',
          notFoundSearch: true,
          notFoundLinks: [
            { label: 'Visit', link: { type: 'page', target: 'pg_visit' } },
            { label: 'Plan a visit', link: { type: 'page', target: 'pg_visit' } }
          ]
        }
      );
      site.files = generateProject(site.s);
      // As 404.html starts at a missing address: no route, the not-found page inside the layout, until the visitor
      // moves on to a page.
      const [bundled, launched] = await Promise.allSettled([
        bundleSite(site.files, '/exchange', null, '{#if page.route.id === null}<NotFound />{:else}<Page />{/if}'),
        chromium.launch({ headless: true, executablePath: chromium.executablePath() })
      ]);
      if (launched.status === 'fulfilled') browser = launched.value;
      if (bundled.status === 'rejected') throw bundled.reason;
      if (launched.status === 'rejected') throw launched.reason;
      script = bundled.value;
    }, 60_000);
    afterAll(() => browser?.close());

    /** The not-found page as a visitor sees it once it has started at `path`, and, with `then`, after moving to that route. */
    async function visit(path: string, then?: string) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      try {
        await page.route('https://site.test/**', (route) =>
          route.fulfill({
            status: 404,
            contentType: 'text/html',
            body: `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"><style>${site.css}</style></head><body><div id="app"></div></body></html>`
          })
        );
        const response = await page.goto(`https://site.test${path}`);
        await page.addScriptTag({ content: script });
        await page.waitForFunction(`!!document.querySelector('.so-not-found__heading')`);
        if (then !== undefined) {
          await page.evaluate(`window.go(${JSON.stringify(then)})`);
          return await page.evaluate(
            `({ lang: document.documentElement.lang, dir: document.documentElement.dir, notFound: !!document.querySelector('.so-not-found'), brand: document.querySelector('a.so-header__brand')?.getAttribute('href') })`
          );
        }
        return {
          status: response?.status(),
          url: page.url(),
          ...((await page.evaluate(`(() => {
            const link = document.querySelector('.so-not-found a');
            const phrase = (el) => (el.firstElementChild ? el.firstElementChild.getAttribute('lang') + ':' + el.firstElementChild.getAttribute('dir') + ':' : '') + el.textContent;
            return {
              lang: document.documentElement.lang,
              dir: document.documentElement.dir,
              title: document.title,
              noindex: document.querySelector('meta[name="robots"]')?.getAttribute('content'),
              heading: phrase(document.querySelector('.so-not-found__heading')),
              message: phrase(document.querySelector('.so-not-found__message')),
              link: phrase(link),
              href: link.getAttribute('href'),
              brand: document.querySelector('a.so-header__brand')?.getAttribute('href')
            };
          })()`)) as Record<string, string | null>)
        };
      } finally {
        await page.close();
      }
    }

    it('reads in the section’s language and direction, and leads to its Home, keeping the address and its 404', async () => {
      const ar = notFoundCopy({}, 'ar');
      expect(await visit('/exchange/ar/sessions/missing')).toEqual({
        status: 404,
        url: 'https://site.test/exchange/ar/sessions/missing',
        lang: 'ar',
        dir: 'rtl',
        title: `${ar.heading} · Test Studio`,
        noindex: 'noindex',
        heading: ar.heading,
        message: ar.message,
        link: ar.linkLabel,
        href: '/exchange/ar/',
        brand: '/exchange/ar/'
      });
      // Urdu: the author's heading, and the built-in English pieces marked as English, left to right.
      expect(await visit('/exchange/ur/sessions/missing')).toMatchObject({
        lang: 'ur',
        dir: 'rtl',
        title: 'صفحہ نہیں ملا · Test Studio',
        heading: 'صفحہ نہیں ملا',
        message: `en:ltr:${NOT_FOUND_DEFAULTS.message}`,
        link: `en:ltr:${NOT_FOUND_DEFAULTS.linkLabel}`,
        href: '/exchange/ur/',
        brand: '/exchange/ur/'
      });
    });

    it('#2211: sends its search and recovery links to the section’s language, marking a label in another', async () => {
      const ways = async (path: string, lang: string) => {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        try {
          await page.route('https://site.test/**', (route) =>
            route.fulfill({
              status: 404,
              contentType: 'text/html',
              body: '<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"></head><body><div id="app"></div></body></html>'
            })
          );
          await page.goto(`https://site.test${path}`);
          await page.addScriptTag({ content: script });
          await page.waitForFunction(
            `document.documentElement.lang === ${JSON.stringify(lang)} && !!document.querySelector('.so-not-found__links')`
          );
          return await page.evaluate(`({
            search: document.querySelector('.so-not-found__search').getAttribute('action'),
            links: [...document.querySelectorAll('.so-not-found__links a')].map((a) => [a.getAttribute('href'), a.textContent, a.querySelector('span')?.getAttribute('lang') ?? null, a.querySelector('span')?.getAttribute('dir') ?? null, a.attributes.length])
          })`);
        } finally {
          await page.close();
        }
      };
      expect(await ways('/exchange/ar/sessions/missing', 'ar')).toEqual({
        search: '/exchange/ar/search/',
        links: [
          ['/exchange/ar/visit/', 'زورونا', null, null, 1],
          ['/exchange/ar/visit/', 'Plan a visit', 'en', 'ltr', 1]
        ]
      });
      // Urdu has no version of either page, and no search page of its own.
      expect(await ways('/exchange/ur/sessions/missing', 'ur')).toEqual({
        search: '/exchange/search/',
        links: [
          ['/exchange/visit/', 'Visit', 'en', 'ltr', 1],
          ['/exchange/visit/', 'Plan a visit', 'en', 'ltr', 1]
        ]
      });
      expect(await ways('/exchange/sessions/missing', 'en')).toEqual({
        search: '/exchange/search/',
        links: [
          ['/exchange/visit/', 'Visit', null, null, 1],
          ['/exchange/visit/', 'Plan a visit', null, null, 1]
        ]
      });
    });

    it('gives the page the visitor moves on to its own language again', async () => {
      expect(await visit('/exchange/ar/sessions/missing', '/')).toEqual({ lang: 'en', dir: 'ltr', notFound: false, brand: '/exchange/' });
    });

    it('reads in the site’s language and leads to the default Home anywhere else', async () => {
      for (const path of ['/exchange/sessions/missing', '/exchange/ar-news/missing', '/exchange/sv/missing'])
        expect([path, await visit(path)]).toEqual([
          path,
          expect.objectContaining({
            status: 404,
            url: `https://site.test${path}`,
            lang: 'en',
            dir: 'ltr',
            title: `${NOT_FOUND_DEFAULTS.heading} · Test Studio`,
            heading: NOT_FOUND_DEFAULTS.heading,
            link: NOT_FOUND_DEFAULTS.linkLabel,
            href: '/exchange/',
            brand: '/exchange/'
          })
        ]);
    });
  });
});
