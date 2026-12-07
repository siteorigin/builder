import type { TextDirection } from '../languages';

/**
 * The languages the editor itself is shown in, each named in its own language as a language picker lists it. A
 * locale is listed only once every namespace has its catalog (tests/unit/editor-i18n-catalogs.test.ts).
 */
export const EDITOR_LOCALES = [
  { code: 'en', name: 'English', dir: 'ltr' },
  { code: 'ar', name: 'العربية', dir: 'rtl' },
  { code: 'zh-CN', name: '简体中文', dir: 'ltr' },
  { code: 'zh-TW', name: '繁體中文', dir: 'ltr' }
] as const satisfies ReadonlyArray<{ code: string; name: string; dir: TextDirection }>;

export type EditorLocale = (typeof EDITOR_LOCALES)[number]['code'];

const BY_CODE: ReadonlyMap<string, (typeof EDITOR_LOCALES)[number]> = new Map(EDITOR_LOCALES.map((l) => [l.code, l]));

export function isEditorLocale(code: unknown): code is EditorLocale {
  return typeof code === 'string' && BY_CODE.has(code);
}

/** Which way the editor reads in a locale: right to left for Arabic and Hebrew. */
export function editorDirection(code: string): TextDirection {
  return BY_CODE.get(code)?.dir ?? 'ltr';
}
