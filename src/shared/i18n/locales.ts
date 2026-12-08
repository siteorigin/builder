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

/** The editor's language as Settings keeps it: this computer's (`system`), or one of the editor's own locales. */
export type EditorLanguage = 'system' | EditorLocale;

export const EDITOR_LANGUAGES: readonly EditorLanguage[] = ['system', ...EDITOR_LOCALES.map((l) => l.code)];

export function isEditorLanguage(value: unknown): value is EditorLanguage {
  return value === 'system' || isEditorLocale(value);
}

const BY_LOWER: ReadonlyMap<string, EditorLocale> = new Map(EDITOR_LOCALES.map((l) => [l.code.toLowerCase(), l.code]));

/** Chinese written in traditional characters, by region, where a tag names no script. */
const TRADITIONAL_REGIONS = new Set(['tw', 'hk', 'mo']);

/**
 * The editor locale one of this computer's language tags reads in, or null when the editor has none for it: the tag
 * itself (`ar`, `zh-CN`), then Chinese by its script or region (`zh-Hant` and `zh-HK` read in `zh-TW`, `zh-Hans` and
 * `zh-SG` in `zh-CN`), then its primary language (`ar-EG` in `ar`, `en-GB` in `en`). Tags come as BCP 47 from
 * Electron and the browser, or POSIX (`zh_TW.UTF-8`) from some Linux desktops.
 */
export function editorLocaleOf(tag: string): EditorLocale | null {
  const clean = tag
    .trim()
    .replace(/[.@].*$/, '')
    .replace(/_/g, '-')
    .toLowerCase();
  if (!clean || clean === 'c' || clean === 'posix') return null;
  const exact = BY_LOWER.get(clean);
  if (exact) return exact;
  // Only the language, script and region subtags say which: an extension or private use (`-u-…`, `-x-…`) says nothing.
  const parts = clean.split('-');
  const singleton = parts.findIndex((part, i) => i > 0 && part.length === 1);
  const [primary, ...rest] = singleton > 0 ? parts.slice(0, singleton) : parts;
  if (primary === 'zh') {
    if (rest.includes('hant')) return 'zh-TW';
    if (rest.includes('hans')) return 'zh-CN';
    return rest.some((part) => TRADITIONAL_REGIONS.has(part)) ? 'zh-TW' : 'zh-CN';
  }
  return BY_LOWER.get(primary) ?? null;
}

/**
 * The locale the editor reads in for a chosen language: the one chosen, or on `system` the first of this computer's
 * languages, in its order of preference, that the editor has (editorLocaleOf), and English when it has none of them.
 */
export function resolveEditorLocale(language: unknown, systemLanguages: readonly string[]): EditorLocale {
  if (isEditorLocale(language)) return language;
  for (const tag of systemLanguages) {
    const locale = typeof tag === 'string' ? editorLocaleOf(tag) : null;
    if (locale) return locale;
  }
  return 'en';
}
