import {
  formatDate,
  formatMessage,
  formatNumber,
  formatRich,
  translationProblems,
  type Message,
  type MessageValue,
  type TagRenderer
} from './message';
import type { Catalog, KeyOf, MessageAt, ParamsArg, TagsOf } from './types';

/**
 * A translator over a set of namespaces. English is always there; another locale's namespace loads when something
 * that shows it asks (`retain`, `load`). Reading a message never loads anything: until its namespace has loaded, and
 * for any key it lacks or gets wrong, the English is read. A raw key is never what a person sees.
 */

/** Loads one namespace of one locale; resolves to its messages. */
export type NamespaceLoader = (locale: string, namespace: string) => Promise<Catalog>;

export interface TranslatorOptions<Catalogs extends Record<string, Catalog>> {
  /** Every namespace in English, read without loading anything. */
  english: Catalogs;
  /** Loads a namespace of a locale other than English. */
  load: NamespaceLoader;
  /** The locale to start in; English when left out. */
  locale?: string;
  /** How long a switch waits for the namespaces in use before it shows the new locale anyway. */
  switchWait?: number;
  /** Told when a namespace fails to load, or a message in it doesn't fit its English: the English stands in. */
  onProblem?: (problem: { locale: string; namespace: string; key?: string; error: unknown }) => void;
}

export const ENGLISH = 'en';

export interface Translator<Catalogs extends Record<string, Catalog>> {
  /** The locale messages are read in. */
  readonly locale: string;
  /** Bumped whenever what a message reads may have changed: the locale switched, or a namespace of it loaded. */
  readonly version: number;
  /** A message as plain text: tags keep their text and lose their marks. */
  translate<K extends KeyOf<Catalogs>>(key: K, ...params: ParamsArg<MessageAt<Catalogs, K>>): string;
  /** A message as parts, each tagged run drawn by the renderer for its tag. */
  translateRich<K extends KeyOf<Catalogs>, T>(
    key: K,
    params: ParamsArg<MessageAt<Catalogs, K>>[0],
    tags: { readonly [Tag in TagsOf<MessageAt<Catalogs, K>>]: TagRenderer<T> }
  ): Array<string | T>;
  formatNumber(value: number, options?: Intl.NumberFormatOptions): string;
  formatDate(value: Date | number, options?: Intl.DateTimeFormatOptions): string;
  /**
   * Reads messages in `locale` from now on. The namespaces in use load first (for at most `switchWait`), so a switch
   * shows the new locale all at once rather than English while they arrive. A later call wins over one still waiting.
   */
  setLocale(locale: string): Promise<void>;
  /** Marks a namespace in use until the returned release, loading it in the current locale and in any switched to. */
  retain(namespace: keyof Catalogs & string): () => void;
  /** Loads a namespace of a locale, once: a later call gets the same load, and a failed one is not retried. */
  load(locale: string, namespace: keyof Catalogs & string): Promise<void>;
  /** Told after each change `version` counts; returns the way to stop. */
  subscribe(listener: () => void): () => void;
}

export function createTranslator<Catalogs extends Record<string, Catalog>>(options: TranslatorOptions<Catalogs>): Translator<Catalogs> {
  const english: Readonly<Record<string, Catalog>> = options.english;
  const switchWait = options.switchWait ?? 1500;
  /** Each locale's namespaces that have loaded, holding only the messages that fit their English. */
  const loaded = new Map<string, Map<string, Catalog>>();
  /** Loads under way or settled, by `locale/namespace`. */
  const loads = new Map<string, Promise<void>>();
  /** Loads that have settled, loaded or failed, by `locale/namespace`. */
  const settled = new Set<string>();
  /** How many places show each namespace right now. */
  const inUse = new Map<string, number>();
  const listeners = new Set<() => void>();
  let locale = options.locale ?? ENGLISH;
  let version = 0;
  /** Counts switches, so the latest wins over one still waiting. */
  let switches = 0;
  /** The locale a switch is waiting to show: what comes into use meanwhile starts loading in it at once. */
  let target: string | null = null;
  /** Wake a waiting switch to look again: a load settled, a namespace came into or went out of use, or another switch began. */
  const wakers = new Set<() => void>();
  const poke = () => {
    for (const wake of [...wakers]) wake();
  };

  const changed = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };

  /** A loaded namespace as it is kept: each message that fits its English, the rest told about and left out. */
  const install = (at: string, namespace: string, catalog: Catalog) => {
    const fits: Record<string, Message> = {};
    for (const [key, message] of Object.entries(english[namespace])) {
      if (!Object.hasOwn(catalog, key)) continue;
      const problems = translationProblems(message, catalog[key], at);
      if (problems.length) options.onProblem?.({ locale: at, namespace, key, error: new Error(problems.join('; ')) });
      else fits[key] = catalog[key];
    }
    let namespaces = loaded.get(at);
    if (!namespaces) loaded.set(at, (namespaces = new Map()));
    namespaces.set(namespace, fits);
  };

  const load = (at: string, namespace: string): Promise<void> => {
    if (at === ENGLISH || !Object.hasOwn(english, namespace)) return Promise.resolve();
    const id = `${at}/${namespace}`;
    let pending = loads.get(id);
    if (!pending) {
      pending = options
        .load(at, namespace)
        .then(
          (catalog) => {
            install(at, namespace, catalog);
            if (at === locale) changed();
          },
          (error: unknown) => options.onProblem?.({ locale: at, namespace, error })
        )
        .finally(() => {
          settled.add(id);
          poke();
        });
      loads.set(id, pending);
    }
    return pending;
  };

  /** The message a full key names, and the locale it is in: English when the current locale's has not loaded or lacks it. */
  const lookup = (key: string): { message: Message; in: string } | null => {
    const dot = key.indexOf('.');
    const namespace = key.slice(0, dot);
    const name = key.slice(dot + 1);
    if (dot <= 0 || !Object.hasOwn(english, namespace) || !Object.hasOwn(english[namespace], name)) return null;
    const translated = loaded.get(locale)?.get(namespace);
    if (translated && Object.hasOwn(translated, name)) return { message: translated[name], in: locale };
    return { message: english[namespace][name], in: ENGLISH };
  };

  /** Whether a namespace of a locale has nothing more to wait for: English, or loaded, or failed. */
  const ready = (at: string, namespace: string) =>
    at === ENGLISH || !Object.hasOwn(english, namespace) || settled.has(`${at}/${namespace}`);

  /** Until something pokes, or `ms` passes. */
  const nudgedWithin = (ms: number) =>
    new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        wakers.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      wakers.add(wake);
    });

  return {
    get locale() {
      return locale;
    },
    get version() {
      return version;
    },
    translate(key, ...params) {
      const found = lookup(key);
      return found ? formatMessage(found.in, found.message, (params[0] ?? {}) as Record<string, MessageValue>) : '';
    },
    translateRich(key, params, tags) {
      const found = lookup(key);
      return found
        ? formatRich(
            found.in,
            found.message,
            (params ?? {}) as Record<string, MessageValue>,
            tags as unknown as Record<string, TagRenderer<never>>
          )
        : [];
    },
    formatNumber: (value, numberOptions) => formatNumber(locale, value, numberOptions),
    formatDate: (value, dateOptions) => formatDate(locale, value, dateOptions),
    async setLocale(next) {
      const ticket = ++switches;
      // A switch still waiting looks again, and finds it has been overtaken.
      poke();
      if (next === locale) {
        target = null;
        return;
      }
      target = next;
      for (const namespace of inUse.keys()) void load(next, namespace);
      // Waits while a namespace in use is still loading, within one bound, looking again whenever a load settles or a
      // namespace comes into or goes out of use: one mounted meanwhile is waited for, one unmounted no longer is.
      // The monotonic clock: a wall clock set back mid-switch would stretch the bound.
      const until = performance.now() + switchWait;
      while (ticket === switches) {
        const left = until - performance.now();
        if (left <= 0 || [...inUse.keys()].every((namespace) => ready(next, namespace))) break;
        await nudgedWithin(left);
      }
      if (ticket !== switches) return;
      target = null;
      locale = next;
      changed();
      // Anything still loading shows when it lands.
      for (const namespace of inUse.keys()) void load(next, namespace);
    },
    retain(namespace) {
      inUse.set(namespace, (inUse.get(namespace) ?? 0) + 1);
      void load(locale, namespace);
      if (target) void load(target, namespace);
      poke();
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        const count = (inUse.get(namespace) ?? 1) - 1;
        if (count > 0) inUse.set(namespace, count);
        else inUse.delete(namespace);
        poke();
      };
    },
    load: (at, namespace) => load(at, namespace),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    }
  };
}
