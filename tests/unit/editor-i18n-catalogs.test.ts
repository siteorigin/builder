/**
 * Every editor locale says every English message (#4564): the same keys, the same values in braces, the same tags, and
 * the plural forms its language's rules use. The English itself is well formed, and each locale's namespace is a
 * chunk of its own, loaded through the same loader the editor uses.
 */
import { describe, expect, it } from 'vitest';
import { CATALOG_LOADERS, ENGLISH_CATALOGS, loadEditorCatalog } from '@shared/i18n/catalogs';
import { EDITOR_LOCALES, editorDirection, isEditorLocale } from '@shared/i18n/locales';
import { messageStrings, stringShape, translationProblems, type Message } from '@shared/i18n/message';
import { createTranslator } from '@shared/i18n/translator';
import { SITE_TYPES } from '@catalogue/content';

const namespaces = Object.keys(ENGLISH_CATALOGS) as Array<keyof typeof ENGLISH_CATALOGS>;
const english: Record<string, Record<string, Message>> = ENGLISH_CATALOGS;
const others = EDITOR_LOCALES.map((l) => l.code).filter((c) => c !== 'en');

describe('the editor’s English messages', () => {
  it('are well formed: every tag closes, and every plural form names the same values in English’s categories', () => {
    for (const namespace of namespaces)
      for (const [key, message] of Object.entries(english[namespace])) {
        expect(translationProblems(message, message, 'en'), `${namespace}.${key}`).toEqual([]);
        for (const text of messageStrings(message)) {
          expect(stringShape(text).problems, `${namespace}.${key}`).toEqual([]);
          // A raw key never stands in for words, and no message is left empty.
          expect(text.trim(), `${namespace}.${key}`).not.toBe('');
          expect(text, `${namespace}.${key}`).not.toBe(key);
          expect(text, `${namespace}.${key}`).not.toBe(`${namespace}.${key}`);
        }
      }
  });

  it('label each kind of site a kit is for, and no other (#5057)', () => {
    const labelled = Object.entries(ENGLISH_CATALOGS.welcome).filter(([k]) => k.startsWith('siteType.'));
    expect(Object.fromEntries(labelled)).toEqual({
      'siteType.business': 'Business and services',
      'siteType.portfolio': 'Portfolio and creative work',
      'siteType.publication': 'Blog and publication',
      'siteType.hospitality': 'Restaurants, cafés and venues',
      'siteType.shop': 'Shop',
      'siteType.community': 'Community and nonprofit',
      'siteType.personal': 'Personal',
      'siteType.product': 'Product and app',
      'siteType.other': 'Other'
    });
    expect(labelled.map(([k]) => k).sort()).toEqual(SITE_TYPES.map((id) => `siteType.${id}`).sort());
  });
});

describe('the editor’s other locales', () => {
  it('lists exactly the locales that have loaders, each with its own direction', () => {
    expect(EDITOR_LOCALES[0].code).toBe('en');
    expect(Object.keys(CATALOG_LOADERS).sort()).toEqual([...others].sort());
    expect(new Set(EDITOR_LOCALES.map((l) => l.code)).size).toBe(EDITOR_LOCALES.length);
    for (const { code, name } of EDITOR_LOCALES) {
      expect(isEditorLocale(code)).toBe(true);
      expect(name.trim()).not.toBe('');
    }
    expect(Object.fromEntries(EDITOR_LOCALES.map((l) => [l.code, l.dir]))).toEqual({
      en: 'ltr',
      ar: 'rtl',
      'zh-CN': 'ltr',
      'zh-TW': 'ltr'
    });
    expect(Object.fromEntries(EDITOR_LOCALES.map((l) => [l.code, editorDirection(l.code)]))).toEqual({
      en: 'ltr',
      ar: 'rtl',
      'zh-CN': 'ltr',
      'zh-TW': 'ltr'
    });
    expect(editorDirection('xx')).toBe('ltr');
    expect(isEditorLocale('zh')).toBe(false);
  });

  it('loads each locale’s own messages for each namespace, not another’s', async () => {
    const said = async (locale: string, namespace: (typeof namespaces)[number], key: string) =>
      (await loadEditorCatalog(locale, namespace))[key];
    expect(await said('ar', 'app', 'opening.unnamed')).toBe('جارٍ فتح مشروع…');
    expect(await said('ar', 'welcome', 'actions.newProject')).toBe('مشروع جديد…');
    expect(await said('ar', 'settings', 'title')).toBe('إعدادات التطبيق');
    expect(await said('zh-CN', 'app', 'opening.unnamed')).toBe('正在打开项目…');
    expect(await said('zh-CN', 'welcome', 'actions.newProject')).toBe('新建项目…');
    expect(await said('zh-CN', 'settings', 'title')).toBe('应用设置');
    expect(await said('zh-TW', 'app', 'opening.unnamed')).toBe('正在開啟專案…');
    expect(await said('zh-TW', 'welcome', 'actions.newProject')).toBe('新增專案…');
    expect(await said('zh-TW', 'settings', 'title')).toBe('應用程式設定');
  });

  describe.each(others)('%s', (locale) => {
    it.each(namespaces)('says every %s message, with the English’s values, tags and its own plural forms', async (namespace) => {
      const catalog = await loadEditorCatalog(locale, namespace);
      expect(Object.keys(catalog).sort()).toEqual(Object.keys(english[namespace]).sort());
      for (const [key, message] of Object.entries(english[namespace])) {
        expect(translationProblems(message, catalog[key], locale), `${locale} ${namespace}.${key}`).toEqual([]);
        for (const text of messageStrings(catalog[key])) expect(text.trim(), `${locale} ${namespace}.${key}`).not.toBe('');
      }
    });

    it('reads every message through the translator in its own words, never a raw key', async () => {
      const problems: unknown[] = [];
      const t = createTranslator({ english: ENGLISH_CATALOGS, load: loadEditorCatalog, onProblem: (p) => problems.push(p) });
      for (const namespace of namespaces) t.retain(namespace);
      await t.setLocale(locale);
      expect(t.locale).toBe(locale);
      expect(problems).toEqual([]);
      const read = t as unknown as { translate: (key: string, params: Record<string, unknown>) => string };
      const inEnglish = createTranslator({ english: ENGLISH_CATALOGS, load: loadEditorCatalog }) as unknown as typeof read;
      for (const namespace of namespaces)
        for (const [key, message] of Object.entries(english[namespace])) {
          const values = Object.fromEntries(
            messageStrings(message)
              .flatMap((s) => stringShape(s).placeholders)
              .filter((name) => name !== 'count')
              .map((name) => [name, `«${name}»`])
          );
          // Every plural form the locale has, each in its own words: Arabic reads 0, 1, 2, 3, 11 and 100 each its own way.
          for (const count of typeof message === 'string' ? [3] : [0, 1, 2, 3, 11, 100]) {
            const text = read.translate(`${namespace}.${key}`, { count, ...values });
            const at = `${locale} ${namespace}.${key} for ${count}`;
            expect(text, at).not.toBe('');
            expect(text, at).not.toContain(`${namespace}.${key}`);
            expect(text, `${at} names a value it was not given`).not.toMatch(/\{[A-Za-z_]\w*\}/);
            expect(text, `${at} reads in English`).not.toBe(inEnglish.translate(`${namespace}.${key}`, { count, ...values }));
          }
        }
    });
  });

  it('refuses a locale or namespace it has no messages for', async () => {
    await expect(loadEditorCatalog('fr', 'app')).rejects.toThrow('no app messages in fr');
    await expect(loadEditorCatalog('ar', 'toString')).rejects.toThrow('no toString messages in ar');
  });
});
