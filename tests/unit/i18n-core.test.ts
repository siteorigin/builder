/**
 * The editor's translation core (#4564): its message format (values in braces, plural forms, numbers and dates in the
 * locale, tagged runs) and the translator that reads English until another locale's namespace has loaded.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  formatDate,
  formatMessage,
  formatNumber,
  formatRich,
  pluralCategories,
  stringShape,
  translationProblems
} from '@shared/i18n/message';
import { createTranslator, type NamespaceLoader } from '@shared/i18n/translator';
import type { Catalog, KeyOf, ParamsOf, Translation } from '@shared/i18n/types';

describe('the message format', () => {
  it('writes each value in braces in, numbers and dates in the locale', () => {
    expect(formatMessage('en', 'Opening {name}…', { name: 'Bakery' })).toBe('Opening Bakery…');
    expect(formatMessage('en', '{count} of {total}', { count: 1200, total: 3400.5 })).toBe('1,200 of 3,400.5');
    expect(formatMessage('de', '{count} von {total}', { count: 1200, total: 3400.5 })).toBe('1.200 von 3.400,5');
    const day = new Date(Date.UTC(2026, 11, 7, 12));
    expect(formatMessage('en', 'Saved {when}', { when: day })).toBe(`Saved ${formatDate('en', day)}`);
    expect(formatDate('fr', day, { dateStyle: 'long', timeZone: 'UTC' })).toBe('7 décembre 2026');
    expect(formatNumber('en', 0.25, { style: 'percent' })).toBe('25%');
  });

  it('picks the plural form the locale’s rules choose, falling back to other', () => {
    const pages = { one: '{count} page', other: '{count} pages' };
    expect(formatMessage('en', pages, { count: 1 })).toBe('1 page');
    expect(formatMessage('en', pages, { count: 0 })).toBe('0 pages');
    expect(formatMessage('en', pages, { count: 1500 })).toBe('1,500 pages');
    // Arabic has six forms; a message that lacks one reads its other.
    const ar = { zero: 'لا صفحات', one: 'صفحة واحدة', two: 'صفحتان', few: '{count} صفحات', many: '{count} صفحة', other: '{count} صفحة' };
    expect(pluralCategories('ar')).toEqual(['zero', 'one', 'two', 'few', 'many', 'other']);
    expect(formatMessage('ar', ar, { count: 0 })).toBe('لا صفحات');
    expect(formatMessage('ar', ar, { count: 2 })).toBe('صفحتان');
    expect(formatMessage('ar', { other: '{count} صفحة' }, { count: 2 })).toBe(`${formatNumber('ar', 2)} صفحة`);
    expect(pluralCategories('ja')).toEqual(['other']);
  });

  it('draws tagged runs with the caller’s renderers, values inside them written in', () => {
    const parts = formatRich(
      'en',
      'Set {what} in <link>Site styles for {site}</link>.',
      { what: 'colors', site: 'Bakery' },
      {
        link: (children) => ({ link: children })
      }
    );
    expect(parts).toEqual(['Set colors in ', { link: ['Site styles for Bakery'] }, '.']);
    // Nested runs, and a tag with no renderer keeps its text.
    expect(formatRich('en', '<b>Bold <i>both</i></b> <u>plain</u>', {}, { b: (c) => ({ b: c }), i: (c) => ({ i: c }) })).toEqual([
      { b: ['Bold ', { i: ['both'] }] },
      ' plain'
    ]);
    expect(formatMessage('en', 'Read <link>the guide</link>')).toBe('Read the guide');
  });

  it('reads a tag that never closes, or closes out of order, as the text it is', () => {
    expect(formatMessage('en', 'a <b>bold')).toBe('a <b>bold');
    expect(formatMessage('en', 'x </b> y')).toBe('x </b> y');
    expect(formatMessage('en', '1 < 2 and 3 > 2')).toBe('1 < 2 and 3 > 2');
    // The inner run closes; the outer one never does, so it reads as text.
    expect(formatMessage('en', '<b><i>x</b></i>')).toBe('<b>x</b>');
  });

  it('writes a value in as text, never as tags or names of its own', () => {
    const parts = formatRich('en', 'Find <q>{query}</q>', { query: '<b>{name}</b>' }, { q: (c) => ({ q: c }) });
    expect(parts).toEqual(['Find ', { q: ['<b>{name}</b>'] }]);
  });

  it('reads the names, tags and malformed tags of a string as the formatter does', () => {
    expect(stringShape('{a} and {b}, {a} again <link>x</link>')).toEqual({ placeholders: ['a', 'b'], tags: ['link'], problems: [] });
    // Crossed tags: only the inner one closes in order.
    expect(stringShape('<b><i>x</b></i>')).toEqual({
      placeholders: [],
      tags: ['i'],
      problems: ['</b> closes no open tag', '<b> is never closed']
    });
  });

  it('finds where a translation fails its English', () => {
    expect(translationProblems('Open {name}', 'Ouvrir {name}')).toEqual([]);
    expect(translationProblems('Open {name}', 'Ouvrir {nom}')).toEqual(['names {nom} where the English names {name}']);
    expect(translationProblems('See <link>styles</link>', 'Voir styles')).toEqual(['tags <none> where the English tags <link>']);
    expect(translationProblems('See <link>styles</link>', 'Voir <link>styles')).toEqual([
      '<link> is never closed',
      'tags <none> where the English tags <link>'
    ]);
    expect(translationProblems('Close', { other: 'Fermer' })).toEqual(['should be a string, as the English is']);
    const pages = { one: '{count} page in {site}', other: '{count} pages in {site}' };
    expect(translationProblems(pages, 'pages')).toEqual(['should give plural forms, as the English does']);
    // A form may say its number in words, but not lose another value.
    const ar = {
      zero: 'لا صفحات في {site}',
      one: 'صفحة واحدة في {site}',
      two: 'صفحتان في {site}',
      few: '{count} صفحات في {site}',
      many: '{count} صفحة في {site}',
      other: '{count} صفحة في {site}'
    };
    expect(translationProblems(pages, ar, 'ar')).toEqual([]);
    expect(translationProblems(pages, { ...ar, two: 'صفحتان' }, 'ar')).toEqual(['form "two" names {none} where the English names {site}']);
    expect(translationProblems(pages, { one: '{count} page in {site}', other: '{count} pages in {site}' }, 'ar')).toEqual([
      'gives forms one, other where ar uses few, many, one, other, two, zero'
    ]);
    expect(translationProblems(pages, { other: '{count} 页 {site}', dual: 'x' } as never, 'zh-CN')).toEqual([
      'has a form "dual", which is no plural category',
      'gives forms dual, other where zh-CN uses other'
    ]);
  });

  it('leaves out a value the call did not give, rather than its name', () => {
    expect(formatMessage('en', 'Hello {name}!', {})).toBe('Hello !');
    expect(formatMessage('en', 'Hello {toString}!', {})).toBe('Hello !');
  });
});

const EN = {
  app: { opening: 'Opening {name}…', title: 'Builder', pages: { one: '{count} page', other: '{count} pages' } },
  settings: { close: 'Close', note: 'Colors are set in <link>Site styles</link>.' }
} as const satisfies Record<string, Catalog>;

const DE: { [N in keyof typeof EN]: Translation<(typeof EN)[N]> } = {
  app: { opening: '{name} wird geöffnet…', title: 'Builder', pages: { one: '{count} Seite', other: '{count} Seiten' } },
  settings: { close: 'Schließen', note: 'Farben legst du in <link>Website-Stilen</link> fest.' }
};

/** A loader that resolves each request only when the test says, so the test sets the order. */
function deferredLoader(catalogs: Record<string, Record<string, Catalog>>) {
  const waiting: Array<{ id: string; resolve: () => void; reject: (e: Error) => void }> = [];
  const load: NamespaceLoader = vi.fn(
    (locale, namespace) =>
      new Promise<Catalog>((resolve, reject) =>
        waiting.push({
          id: `${locale}/${namespace}`,
          resolve: () => resolve(catalogs[locale][namespace]),
          reject
        })
      )
  );
  const settle = async (id: string, failure?: Error) => {
    const at = waiting.findIndex((w) => w.id === id);
    const [w] = waiting.splice(at, 1);
    if (failure) w.reject(failure);
    else w.resolve();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { load, waiting, settle };
}

describe('the translator', () => {
  it('reads English without loading anything, and reading never loads', () => {
    const load = vi.fn<NamespaceLoader>();
    const t = createTranslator({ english: EN, load, locale: 'de' });
    expect(t.translate('app.opening', { name: 'Bakery' })).toBe('Opening Bakery…');
    expect(t.translate('app.pages', { count: 3 })).toBe('3 pages');
    expect(t.translateRich('settings.note', undefined, { link: (c) => `[${c.join('')}]` }).join('')).toBe(
      'Colors are set in [Site styles].'
    );
    expect(load).not.toHaveBeenCalled();
  });

  it('loads a namespace once something shows it, reading English until it lands', async () => {
    const { load, waiting, settle } = deferredLoader({ de: DE });
    const t = createTranslator({ english: EN, load, locale: 'de' });
    const heard = vi.fn();
    t.subscribe(heard);
    const release = t.retain('settings');
    const again = t.retain('settings');
    expect(waiting.map((w) => w.id)).toEqual(['de/settings']);
    expect(t.translate('settings.close')).toBe('Close');
    const before = t.version;
    await settle('de/settings');
    expect(heard).toHaveBeenCalledTimes(1);
    expect(t.version).toBe(before + 1);
    expect(t.translate('settings.close')).toBe('Schließen');
    release();
    release();
    again();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('switches once the namespaces in use have loaded, so the screen never shows a mix', async () => {
    const { load, waiting, settle } = deferredLoader({ de: DE });
    const t = createTranslator({ english: EN, load });
    const heard = vi.fn();
    t.subscribe(heard);
    t.retain('app');
    // Shown once, and no longer: a switch doesn't load it.
    t.retain('settings')();
    const switched = t.setLocale('de');
    expect(waiting.map((w) => w.id)).toEqual(['de/app']);
    expect(t.locale).toBe('en');
    await settle('de/app');
    await switched;
    expect(t.locale).toBe('de');
    expect(heard).toHaveBeenCalledTimes(1);
    expect(t.translate('app.opening', { name: 'Bäckerei' })).toBe('Bäckerei wird geöffnet…');
    expect(t.translate('app.pages', { count: 1 })).toBe('1 Seite');
    expect(t.formatNumber(1200.5)).toBe('1.200,5');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('lets the latest switch win over one still loading, and keeps what the late one loaded', async () => {
    const FR = { app: { ...DE.app, title: 'Constructeur' }, settings: DE.settings };
    const { load, waiting, settle } = deferredLoader({ de: DE, fr: FR });
    const t = createTranslator({ english: EN, load });
    t.retain('app');
    const toGerman = t.setLocale('de');
    const toFrench = t.setLocale('fr');
    await settle('fr/app');
    await toFrench;
    expect(t.locale).toBe('fr');
    const version = t.version;
    await settle('de/app');
    await toGerman;
    expect(t.locale).toBe('fr');
    expect(t.version).toBe(version);
    expect(t.translate('app.title')).toBe('Constructeur');
    // Back to German: its namespace is already there, so nothing loads again.
    await t.setLocale('de');
    expect(t.translate('app.title')).toBe('Builder');
    expect(waiting).toEqual([]);
    // Back to English while a switch is still loading: English it stays.
    await t.setLocale('en');
    t.retain('settings');
    const toGermanAgain = t.setLocale('de');
    await t.setLocale('en');
    await settle('de/settings');
    await toGermanAgain;
    expect(t.locale).toBe('en');
  });

  it('waits for a namespace that comes into use while a switch loads', async () => {
    const { load, waiting, settle } = deferredLoader({ de: DE });
    const t = createTranslator({ english: EN, load });
    t.retain('app');
    const switched = t.setLocale('de');
    t.retain('settings');
    await settle('de/app');
    expect(waiting.map((w) => w.id)).toEqual(['de/settings']);
    expect(t.locale).toBe('en');
    await settle('de/settings');
    await switched;
    expect(t.locale).toBe('de');
    expect(t.translate('settings.close')).toBe('Schließen');
  });

  it('switches after its wait even when a namespace never arrives, and shows it when it does', async () => {
    const { load, settle } = deferredLoader({ de: DE });
    const t = createTranslator({ english: EN, load, switchWait: 20 });
    t.retain('settings');
    await t.setLocale('de');
    expect(t.locale).toBe('de');
    expect(t.translate('settings.close')).toBe('Close');
    const version = t.version;
    await settle('de/settings');
    expect(t.version).toBe(version + 1);
    expect(t.translate('settings.close')).toBe('Schließen');
  });

  it('reads English, never a raw key, for a namespace that failed to load, and asks for it once', async () => {
    const onProblem = vi.fn();
    const { load, settle } = deferredLoader({ de: DE });
    const t = createTranslator({ english: EN, load, locale: 'de', onProblem });
    t.retain('settings');
    await settle('de/settings', new Error('chunk failed'));
    expect(onProblem).toHaveBeenCalledWith({ locale: 'de', namespace: 'settings', error: expect.any(Error) });
    expect(t.translate('settings.close')).toBe('Close');
    t.retain('settings');
    await t.load('de', 'settings');
    expect(load).toHaveBeenCalledTimes(1);
    // Keys that exist nowhere read as nothing, not as themselves.
    const loose = t as unknown as { translate: (key: string) => string; translateRich: (key: string) => unknown[] };
    expect(loose.translate('app.missing')).toBe('');
    expect(loose.translate('nowhere.at.all')).toBe('');
    expect(loose.translate('toString')).toBe('');
    expect(loose.translate('app.toString')).toBe('');
    expect(loose.translateRich('app.missing')).toEqual([]);
  });

  it('reads the English, in English’s plural rules and numbers, for a message that is missing or doesn’t fit', async () => {
    const onProblem = vi.fn();
    const AR = {
      app: {
        // Missing `pages`; `opening` loses its value.
        opening: 'جارٍ الفتح…',
        title: 'المنشئ'
      } as unknown as Catalog
    };
    const { load, settle } = deferredLoader({ ar: AR });
    const t = createTranslator({ english: EN, load, locale: 'ar', onProblem });
    t.retain('app');
    await settle('ar/app');
    expect(t.translate('app.title')).toBe('المنشئ');
    expect(t.translate('app.opening', { name: 'Bakery' })).toBe('Opening Bakery…');
    expect(onProblem).toHaveBeenCalledWith({ locale: 'ar', namespace: 'app', key: 'opening', error: expect.any(Error) });
    // Two is Arabic's dual, but the English reads it as English: "2 pages", not the form for two.
    expect(t.translate('app.pages', { count: 2 })).toBe('2 pages');
    expect(t.translate('app.pages', { count: 1200 })).toBe('1,200 pages');
  });

  it('stops telling a listener once it unsubscribes', async () => {
    const { load, settle } = deferredLoader({ de: DE });
    const t = createTranslator({ english: EN, load, locale: 'de' });
    const heard = vi.fn();
    const stop = t.subscribe(heard);
    t.retain('app');
    stop();
    await settle('de/app');
    expect(heard).not.toHaveBeenCalled();
  });
});

describe('the compile-time checks', () => {
  it('types every full key and the values its English message takes', () => {
    type Keys = KeyOf<typeof EN>;
    const keys: Keys[] = ['app.opening', 'app.title', 'app.pages', 'settings.close', 'settings.note'];
    expect(keys).toHaveLength(5);
    const params: ParamsOf<(typeof EN)['app']['pages']> = { count: 2 };
    expect(params.count).toBe(2);
    const t = createTranslator({ english: EN, load: vi.fn<NamespaceLoader>() });
    // @ts-expect-error a key no catalog has
    t.translate('app.nope');
    // @ts-expect-error the message names {name}
    t.translate('app.opening');
    // @ts-expect-error a value the message does not name
    t.translate('app.opening', { name: 'x', other: 1 });
    // @ts-expect-error a plural message needs its count
    t.translate('app.pages', {});
    // @ts-expect-error the message tags a link
    t.translateRich('settings.note', undefined, {});
    // @ts-expect-error a translation must give every key
    const missing: Translation<(typeof EN)['app']> = { opening: '', title: '' };
    expect(missing).toBeDefined();
  });
});
