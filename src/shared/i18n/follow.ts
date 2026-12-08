import { isEditorLanguage, isEditorLocale, type EditorLanguage, type EditorLocale } from './locales';

/** What the main process says of the editor's language (#4565): the choice Settings keeps, and the locale it resolves to. */
export interface EditorLanguageState {
  language: EditorLanguage;
  locale: EditorLocale;
}

export function isEditorLanguageState(value: unknown): value is EditorLanguageState {
  const v = value as Partial<EditorLanguageState> | null;
  return typeof v === 'object' && v !== null && isEditorLanguage(v.language) && isEditorLocale(v.locale);
}

/** Where a window learns its locale: the main process, which resolves the language Settings keeps. */
export interface LocaleSource {
  /** The locale the editor reads in now. */
  current(): Promise<unknown>;
  /** Told of each change; returns the way to stop. */
  changed(listener: (locale: unknown) => void): () => void;
}

/** The part of a translator a window follows a locale with (shared/i18n/translator.ts). */
interface Switcher {
  retain(namespace: string): () => void;
  setLocale(locale: string): Promise<void>;
}

/**
 * Keeps a translator in the locale the main process says: the one it reads in now, then each change it tells of, each
 * handed to the translator at once so a later one overtakes one still switching. Until the first paint, the namespaces
 * it shows are held in use, so the switch waits for them and the first paint is never English first. `ready` resolves
 * once that paint can be drawn: in the locale, or in English once `wait` has passed without one (main did not answer,
 * or what it named could not load in time); a locale told later still shows.
 */
export function followMainLocale(
  translator: Switcher,
  source: LocaleSource,
  firstPaint: readonly string[],
  wait = 1500
): { ready: Promise<void>; stop: () => void } {
  let latest: string | null = null;
  let settled = false;
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => (markReady = resolve));
  const holds = firstPaint.map((namespace) => translator.retain(namespace));
  const settle = () => {
    if (settled) return;
    settled = true;
    clearTimeout(deadline);
    // The screens hold what they show from their first paint on.
    for (const release of holds) release();
    markReady();
  };
  // One bound on the first paint, whatever main does: it never stays blank.
  const deadline = setTimeout(settle, wait);
  const take = (locale: unknown) => {
    if (!isEditorLocale(locale)) return;
    latest = locale;
    void translator.setLocale(locale).then(
      () => latest === locale && settle(),
      () => latest === locale && settle()
    );
  };
  const stop = source.changed(take);
  // Asked on a later turn, so a source that throws leaves the first paint to the deadline rather than to nothing.
  void Promise.resolve()
    .then(() => source.current())
    .then(
      // A change told while this was being asked is newer.
      (locale) => (latest === null && isEditorLocale(locale) ? take(locale) : latest === null && settle()),
      () => latest === null && settle()
    );
  return { ready, stop };
}
