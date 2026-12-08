import type { EditorLocale } from '@shared/i18n/locales';
import { createTranslator } from '@shared/i18n/translator';
import type { Catalog, KeyOf, MessageAt, ParamsArg, Translation } from '@shared/i18n/types';
import dialogs from './en/dialogs';
import menu from './en/menu';
import arDialogs from './ar/dialogs';
import arMenu from './ar/menu';
import zhCnDialogs from './zh-CN/dialogs';
import zhCnMenu from './zh-CN/menu';
import zhTwDialogs from './zh-TW/dialogs';
import zhTwMenu from './zh-TW/menu';

/**
 * The main process's own words (#4565): the application menu, the writing menu and the native dialogs it asks itself,
 * in the editor's locale. Every locale is bundled, since a menu is built and a dialog asked at once, never after a load;
 * the editor's window follows the same locale with its own catalogs (shared/i18n/catalogs.ts).
 */
export const NATIVE_ENGLISH = { menu, dialogs } as const;

export type NativeCatalogs = typeof NATIVE_ENGLISH;
export type NativeNamespace = keyof NativeCatalogs;

/** Every locale's every namespace: a locale missing one fails the type check. */
export const NATIVE_TRANSLATIONS: {
  readonly [L in Exclude<EditorLocale, 'en'>]: { readonly [N in NativeNamespace]: Translation<NativeCatalogs[N]> };
} = {
  ar: { menu: arMenu, dialogs: arDialogs },
  'zh-CN': { menu: zhCnMenu, dialogs: zhCnDialogs },
  'zh-TW': { menu: zhTwMenu, dialogs: zhTwDialogs }
};

const translator = createTranslator({
  english: NATIVE_ENGLISH,
  load: async (locale, namespace) => {
    const translations: Readonly<Record<string, Readonly<Record<string, Catalog>>>> = NATIVE_TRANSLATIONS;
    const found =
      Object.hasOwn(translations, locale) && Object.hasOwn(translations[locale], namespace) ? translations[locale][namespace] : null;
    if (!found) throw new Error(`The app has no ${namespace} words in ${locale}.`);
    return found;
  },
  onProblem: ({ locale, namespace, key, error }) =>
    console.warn(`The app's ${locale}/${namespace}${key ? ` ${key}` : ''} words read in English:`, error)
});
// Both namespaces are always in use, so a switch waits for each before it shows the new locale.
for (const namespace of Object.keys(NATIVE_ENGLISH) as NativeNamespace[]) translator.retain(namespace);

/** One of the main process's messages, in the locale it reads in now. */
export function nativeText<K extends KeyOf<NativeCatalogs>>(key: K, ...params: ParamsArg<MessageAt<NativeCatalogs, K>>): string {
  return translator.translate(key, ...params);
}

/** The locale the main process reads in. */
export const nativeLocale = (): EditorLocale => translator.locale as EditorLocale;

/** Reads the main process's words in a locale from now on; resolves once they do. */
export function setNativeLocale(locale: EditorLocale): Promise<void> {
  return translator.setLocale(locale);
}
