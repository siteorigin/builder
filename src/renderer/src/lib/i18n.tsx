import { Fragment, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { ENGLISH_CATALOGS, loadEditorCatalog, type EditorCatalogs, type EditorNamespace } from '@shared/i18n/catalogs';
import { editorDirection, isEditorLocale, type EditorLocale } from '@shared/i18n/locales';
import type { MessageValue } from '@shared/i18n/message';
import { createTranslator } from '@shared/i18n/translator';
import type { ParamsArg, TagsOf } from '@shared/i18n/types';

/**
 * The editor's words in its language (#4564). One translator for the window: English is bundled, and each other
 * locale's namespace loads when a screen that shows it mounts (useI18n). The window's root says the language and its
 * direction (followEditorLocale), so everything in it, the dialogs portalled to its body included, reads that way.
 */
export const editorI18n = createTranslator({
  english: ENGLISH_CATALOGS,
  load: loadEditorCatalog,
  onProblem: ({ locale, namespace, key, error }) =>
    console.warn(`Editor messages ${locale}/${namespace}${key ? ` ${key}` : ''} read in English:`, error)
});

/** Shows the editor in a locale: at once in English, or once what is on screen has loaded in another. */
export function setEditorLocale(locale: EditorLocale): Promise<void> {
  return editorI18n.setLocale(locale);
}

const subscribe = (changed: () => void) => editorI18n.subscribe(changed);
const version = () => editorI18n.version;

/** A tagged run as React draws it: its parts keyed, so a run beside another never needs a key from its caller. */
export type RichTag = (children: ReactNode) => ReactNode;
const keyed = (parts: Array<string | ReactNode>): ReactNode =>
  parts.map((part, i) => (typeof part === 'string' ? part : <Fragment key={i}>{part}</Fragment>));

type Messages<N extends EditorNamespace> = EditorCatalogs[N];
type Key<N extends EditorNamespace> = keyof Messages<N> & string;

export interface NamespaceText<N extends EditorNamespace> {
  /** The locale the editor reads in. */
  locale: EditorLocale;
  /** A message of this namespace as plain text, for a label, a title or something a screen reader says. */
  t<K extends Key<N>>(key: K, ...params: ParamsArg<Messages<N>[K]>): string;
  /** A message of this namespace with its tagged runs drawn by the given renderers. */
  rich<K extends Key<N>>(
    key: K,
    params: ParamsArg<Messages<N>[K]>[0],
    tags: { readonly [Tag in TagsOf<Messages<N>[K]>]: RichTag }
  ): ReactNode;
}

/**
 * A namespace's messages for a component: English at first in another locale, then its own once the namespace has
 * loaded, the component drawing again whenever the locale or what has loaded changes.
 */
export function useI18n<N extends EditorNamespace>(namespace: N): NamespaceText<N> {
  // The same snapshot server-rendered (a test's renderToString), where the locale is whatever it is at the time.
  const at = useSyncExternalStore(subscribe, version, version);
  useEffect(() => editorI18n.retain(namespace), [namespace]);
  return useMemo(() => {
    const full = (key: string) => `${namespace}.${key}` as never;
    return {
      locale: editorI18n.locale as EditorLocale,
      t: (key, ...params) => editorI18n.translate(full(key), ...(params as [never])),
      rich: (key, params, tags) => {
        const draw: Record<string, (children: Array<string | ReactNode>) => ReactNode> = {};
        for (const [tag, render] of Object.entries(tags as Record<string, RichTag>)) draw[tag] = (children) => render(keyed(children));
        return keyed(editorI18n.translateRich(full(key), params as Record<string, MessageValue> as never, draw as never));
      }
    };
    // `at` is what changes when the locale or a loaded namespace does: each change makes new functions, so memoized children draw again.
  }, [namespace, at]); // eslint-disable-line react-hooks/exhaustive-deps
}

const direction = () => editorDirection(editorI18n.locale);
/** Which way the editor reads, kept current: for code that places things by the window's left and right. */
export const useEditorDirection = () => useSyncExternalStore(subscribe, direction, direction);

/**
 * A path or an address as plain text (a tooltip, a label), kept reading left to right as the editor reads right to left,
 * inside Unicode's left-to-right isolate; as it is otherwise.
 */
export const ltrText = (text: string): string => (direction() === 'rtl' ? `\u2066${text}\u2069` : text);

/** Keeps a document's root in the editor's language and direction; returns the way to stop. */
export function followEditorLocale(root: HTMLElement = document.documentElement): () => void {
  const apply = () => {
    root.lang = editorI18n.locale;
    root.dir = editorDirection(editorI18n.locale);
  };
  apply();
  return editorI18n.subscribe(apply);
}

/** The namespaces the editor's first paint shows: the app's own, and Welcome's. */
const FIRST_PAINT: readonly EditorNamespace[] = ['app', 'welcome'];

/** Where the editor learns its locale: the main process, which resolves the language Settings keeps (#4565). */
export interface LocaleSource {
  /** The locale the editor reads in now. */
  current(): Promise<unknown>;
  /** Told of each change; returns the way to stop. */
  changed(listener: (locale: unknown) => void): () => void;
}

/**
 * Keeps the editor in the locale the main process says (#4565): the one it reads in now, then each change it tells of.
 * A locale is shown once the first paint's namespaces have loaded in it (or `wait` has passed), so a switch, the first
 * one included, never shows English first; a later locale wins over one still loading. `ready` resolves once the first
 * paint can be drawn: in the locale, or in English when the locale could not be asked or has not loaded in time.
 */
export function followMainLocale(source: LocaleSource, wait = 1500): { ready: Promise<void>; stop: () => void } {
  let latest: EditorLocale | null = null;
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => (markReady = resolve));
  const take = (locale: unknown) => {
    if (!isEditorLocale(locale)) return;
    latest = locale;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<void>((resolve) => (timer = setTimeout(resolve, wait)));
    void Promise.race([Promise.all(FIRST_PAINT.map((namespace) => editorI18n.load(locale, namespace))), bound])
      .then(() => {
        clearTimeout(timer);
        if (latest !== locale) return;
        const shown = setEditorLocale(locale);
        markReady();
        return shown;
      })
      .catch(() => undefined);
  };
  const stop = source.changed(take);
  // Asked on a later turn, so a source that cannot answer at all leaves the first paint in English rather than none.
  void Promise.resolve()
    .then(() => source.current())
    .then(
      (locale) => {
        // A change told while this was being asked is newer.
        if (latest === null && isEditorLocale(locale)) take(locale);
        else if (latest === null) markReady();
      },
      () => latest === null && markReady()
    );
  return { ready, stop };
}
