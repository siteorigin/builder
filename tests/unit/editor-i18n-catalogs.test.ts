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
        }
      }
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
    expect(editorDirection('ar')).toBe('rtl');
    expect(editorDirection('zh-TW')).toBe('ltr');
    expect(editorDirection('xx')).toBe('ltr');
    expect(isEditorLocale('zh')).toBe(false);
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
      for (const namespace of namespaces)
        for (const [key, message] of Object.entries(english[namespace])) {
          const values = Object.fromEntries(
            messageStrings(message)
              .flatMap((s) => stringShape(s).placeholders)
              .map((name) => [name, name === 'count' ? 3 : `«${name}»`])
          );
          const text = read.translate(`${namespace}.${key}`, { count: 3, ...values });
          expect(text, `${locale} ${namespace}.${key}`).not.toBe('');
          expect(text).not.toContain(`${namespace}.${key}`);
          expect(text, `${locale} ${namespace}.${key} names a value it was not given`).not.toMatch(/\{[A-Za-z_]\w*\}/);
        }
    });
  });

  it('refuses a locale or namespace it has no messages for', async () => {
    await expect(loadEditorCatalog('fr', 'app')).rejects.toThrow('no app messages in fr');
    await expect(loadEditorCatalog('ar', 'toString')).rejects.toThrow('no toString messages in ar');
  });
});
