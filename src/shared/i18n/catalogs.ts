import app from './catalogs/en/app';
import settings from './catalogs/en/settings';
import welcome from './catalogs/en/welcome';
import type { EditorLocale } from './locales';
import type { Catalog, KeyOf, Translation } from './types';

/**
 * The editor's messages, one namespace per feature. English is part of the bundle that loads them, so it reads with no
 * fetch at all; every other locale's namespace is a chunk of its own, loaded by the literal `import()` below the first
 * time something shows it.
 */
export const ENGLISH_CATALOGS = { app, welcome, settings } as const;

export type EditorCatalogs = typeof ENGLISH_CATALOGS;
export type EditorNamespace = keyof EditorCatalogs;
export type EditorMessageKey = KeyOf<EditorCatalogs>;

type Loaders = {
  readonly [L in Exclude<EditorLocale, 'en'>]: {
    readonly [N in EditorNamespace]: () => Promise<{ default: Translation<EditorCatalogs[N]> }>;
  };
};

/** Every locale's every namespace: a locale missing one fails the type check. */
export const CATALOG_LOADERS: Loaders = {
  ar: {
    app: () => import('./catalogs/ar/app'),
    welcome: () => import('./catalogs/ar/welcome'),
    settings: () => import('./catalogs/ar/settings')
  },
  'zh-CN': {
    app: () => import('./catalogs/zh-CN/app'),
    welcome: () => import('./catalogs/zh-CN/welcome'),
    settings: () => import('./catalogs/zh-CN/settings')
  },
  'zh-TW': {
    app: () => import('./catalogs/zh-TW/app'),
    welcome: () => import('./catalogs/zh-TW/welcome'),
    settings: () => import('./catalogs/zh-TW/settings')
  }
};

/** Loads one namespace of a locale other than English. */
export async function loadEditorCatalog(locale: string, namespace: string): Promise<Catalog> {
  const loaders: Readonly<Record<string, Readonly<Record<string, () => Promise<{ default: Catalog }>>>>> = CATALOG_LOADERS;
  const load = Object.hasOwn(loaders, locale) && Object.hasOwn(loaders[locale], namespace) ? loaders[locale][namespace] : null;
  if (!load) throw new Error(`The editor has no ${namespace} messages in ${locale}.`);
  return (await load()).default;
}
