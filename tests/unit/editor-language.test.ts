/**
 * The editor's language (#4565): the choice Settings keeps, this computer's languages resolved to one of the editor's
 * locales, the main process's own words (the menus and its dialogs) in that locale, and the editor's window following it.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import { checkIpcArgs } from '@shared/ipc-contract';
import { ENGLISH_CATALOGS, loadEditorCatalog } from '@shared/i18n/catalogs';
import { followMainLocale, isEditorLanguageState } from '@shared/i18n/follow';
import { EDITOR_LANGUAGES, EDITOR_LOCALES, editorLocaleOf, isEditorLanguage, resolveEditorLocale } from '@shared/i18n/locales';
import { messageStrings, stringShape, translationProblems, type Message } from '@shared/i18n/message';
import { createTranslator } from '@shared/i18n/translator';
import { NATIVE_ENGLISH, NATIVE_TRANSLATIONS, nativeLocale, nativeText, setNativeLocale } from '../../src/main/i18n';
import { appMenuTemplate, updateMenuLabel, type AppMenuActions } from '../../src/main/app-menu';
import { writingMenuTemplate } from '../../src/main/writing-menu';
import { crashQuestion } from '../../src/main/recovery-page';

const userData = mkdtempSync(join(tmpdir(), 'so-language-'));
vi.mock('electron', () => ({ app: { getPath: () => userData, isPackaged: false } }));
afterAll(() => rmSync(userData, { recursive: true, force: true }));

describe('resolving this computer’s languages to the editor’s locale', () => {
  it('reads each tag exactly, by Chinese script and region, then by its primary language', () => {
    const cases: Array<[string, string | null]> = [
      ['en', 'en'],
      ['en-US', 'en'],
      ['en-US-u-ca-gregory', 'en'],
      ['ar', 'ar'],
      ['ar-EG', 'ar'],
      ['ar-001', 'ar'],
      ['ar_SA.UTF-8', 'ar'],
      ['zh-CN', 'zh-CN'],
      ['ZH-cn', 'zh-CN'],
      ['zh-TW', 'zh-TW'],
      ['zh_TW', 'zh-TW'],
      ['zh-Hant', 'zh-TW'],
      ['zh-HK', 'zh-TW'],
      ['ZH_hK.UTF-8', 'zh-TW'],
      ['zh-MO', 'zh-TW'],
      ['zh-Hant-HK', 'zh-TW'],
      ['zh-Hant-TW', 'zh-TW'],
      ['zh-Hans', 'zh-CN'],
      ['zh-SG', 'zh-CN'],
      ['zh-Hans-SG', 'zh-CN'],
      // A script says more than a region.
      ['zh-Hant-CN', 'zh-TW'],
      ['zh-Hans-HK', 'zh-CN'],
      // An extension or private use says nothing of the script or region.
      ['zh-CN-x-hk', 'zh-CN'],
      ['zh-Hans-CN-x-hant', 'zh-CN'],
      ['zh-TW-u-nu-hanidec', 'zh-TW'],
      ['zh', 'zh-CN'],
      ['fr-FR', null],
      ['yue-HK', null],
      ['', null],
      ['C', null],
      ['POSIX', null]
    ];
    for (const [tag, locale] of cases) expect(editorLocaleOf(tag), tag).toBe(locale);
  });

  it('takes the first of this computer’s languages the editor has, and English when it has none', () => {
    expect(resolveEditorLocale('system', ['fr-CA', 'ar-EG', 'en'])).toBe('ar');
    expect(resolveEditorLocale('system', ['en-GB', 'ar'])).toBe('en');
    expect(resolveEditorLocale('system', ['de-DE', 'fr', 'it', 'zh-HK'])).toBe('zh-TW');
    expect(resolveEditorLocale('system', ['fr', 'de'])).toBe('en');
    expect(resolveEditorLocale('system', [])).toBe('en');
    expect(resolveEditorLocale('system', [42 as never, 'zh-Hans'])).toBe('zh-CN');
  });

  it('shows a chosen locale whatever this computer’s languages are, and reads anything else as this computer’s', () => {
    for (const { code } of EDITOR_LOCALES) expect(resolveEditorLocale(code, ['ar', 'zh-TW', 'en']), code).toBe(code);
    expect(resolveEditorLocale('zh-HK', ['ar'])).toBe('ar');
    expect(resolveEditorLocale(undefined, ['zh-SG'])).toBe('zh-CN');
  });

  it('offers this computer’s language and each of the editor’s locales, and no alias, as a choice', () => {
    expect(EDITOR_LANGUAGES).toEqual(['system', ...EDITOR_LOCALES.map((l) => l.code)]);
    for (const language of EDITOR_LANGUAGES) {
      expect(isEditorLanguage(language), language).toBe(true);
      expect(checkIpcArgs('app:setSettings', [{ language }]), language).toHaveLength(1);
    }
    for (const other of ['zh-HK', 'zh', 'fr', '', null, 3]) {
      expect(isEditorLanguage(other), String(other)).toBe(false);
      expect(() => checkIpcArgs('app:setSettings', [{ language: other }]), String(other)).toThrow();
    }
    expect(isEditorLanguageState({ language: 'system', locale: 'zh-TW' })).toBe(true);
    expect(isEditorLanguageState({ language: 'system', locale: 'zh-HK' })).toBe(false);
    expect(isEditorLanguageState({ language: 'fr', locale: 'en' })).toBe(false);
  });
});

describe('the language in Settings', () => {
  const settingsFile = join(userData, 'settings.json');
  const onDisk = () => JSON.parse(readFileSync(settingsFile, 'utf8')).settings.language;
  const restart = async () => {
    vi.resetModules();
    return import('../../src/main/settings');
  };
  beforeEach(() => rmSync(settingsFile, { force: true }));

  it('starts at this computer’s, and keeps a chosen one across a restart', async () => {
    let m = await restart();
    expect((await m.loadSettings()).settings.language).toBe('system');
    expect(m.committedLanguage()).toBe('system');
    expect((await m.updateSettings({ language: 'zh-TW' })).language).toBe('zh-TW');
    expect(onDisk()).toBe('zh-TW');
    expect(m.committedLanguage()).toBe('zh-TW');
    m = await restart();
    expect((await m.loadSettings()).settings.language).toBe('zh-TW');
    expect(m.committedLanguage()).toBe('zh-TW');
    await m.updateSettings({ language: 'system' });
    expect(onDisk()).toBe('system');
  });

  it('reads a hand-edited language the editor isn’t shown in as this computer’s, and passes on only a known one', async () => {
    for (const edited of ['zh-HK', 'fr', 7, null]) {
      writeFileSync(settingsFile, JSON.stringify({ settings: { language: edited } }));
      const m = await restart();
      expect((await m.loadSettings()).settings.language, String(edited)).toBe('system');
      expect(m.committedLanguage(), String(edited)).toBe('system');
    }
    const m = await restart();
    expect(m.settingsPatch({ language: 'ar', appearance: 'dark' })).toEqual({ language: 'ar', appearance: 'dark' });
    expect(m.settingsPatch({ language: 'fr' })).toEqual({});
    expect(m.settingsPatch({ language: ['ar'] })).toEqual({});
  });

  // A folder without write permission stops the save only where POSIX permissions apply (and not for root).
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'goes back to the language last saved when saving a new one fails, so a later save never writes it',
    async () => {
      const m = await restart();
      await m.loadSettings();
      // The language to go back to is one saved since the start, not the one read then.
      await m.updateSettings({ language: 'ar' });
      chmodSync(userData, 0o500);
      try {
        await expect(m.updateSettings({ language: 'zh-TW' })).rejects.toThrow();
      } finally {
        chmodSync(userData, 0o700);
      }
      expect((await m.loadSettings()).settings.language).toBe('ar');
      expect(m.committedLanguage()).toBe('ar');
      await m.updateSettings({ appearance: 'dark' });
      expect(JSON.parse(readFileSync(settingsFile, 'utf8')).settings).toMatchObject({ language: 'ar', appearance: 'dark' });
    }
  );
});

describe('the main process’s own words', () => {
  afterEach(() => setNativeLocale('en'));

  const english: Record<string, Record<string, Message>> = NATIVE_ENGLISH;
  const SCRIPT: Record<string, RegExp> = { ar: /[؀-ۿ]/, 'zh-CN': /[一-鿿]/, 'zh-TW': /[一-鿿]/ };
  const locales = Object.keys(SCRIPT);

  it('are said in every editor locale, in its own script, with the same values in braces', () => {
    expect(locales.sort()).toEqual(
      EDITOR_LOCALES.map((l) => l.code)
        .filter((c) => c !== 'en')
        .sort()
    );
    expect(Object.keys(NATIVE_TRANSLATIONS).sort()).toEqual(locales);
    for (const locale of locales)
      for (const namespace of Object.keys(english)) {
        const translated: Record<string, Message> = NATIVE_TRANSLATIONS[locale as 'ar'][namespace as 'menu'];
        expect(Object.keys(translated).sort(), `${locale} ${namespace}`).toEqual(Object.keys(english[namespace]).sort());
        for (const [key, message] of Object.entries(english[namespace])) {
          for (const text of messageStrings(message)) expect(stringShape(text).problems, `${namespace}.${key}`).toEqual([]);
          expect(translationProblems(message, translated[key], locale), `${locale} ${namespace}.${key}`).toEqual([]);
          for (const text of messageStrings(translated[key])) expect(text, `${locale} ${namespace}.${key}`).toMatch(SCRIPT[locale]);
        }
      }
    // Simplified and Traditional Chinese are each their own.
    expect(NATIVE_TRANSLATIONS['zh-CN'].menu.file).not.toBe(NATIVE_TRANSLATIONS['zh-TW'].menu.file);
  });

  const actions = (): AppMenuActions =>
    ({
      command: vi.fn(),
      openRecent: vi.fn(),
      history: () => () => undefined,
      view: () => () => undefined,
      pastePlain: () => undefined,
      openLink: vi.fn(),
      about: vi.fn(),
      copyBuildDetails: vi.fn(),
      showLog: vi.fn(),
      openNotices: vi.fn()
    }) as never;
  const flat = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
    items.flatMap((i) => [i, ...(Array.isArray(i.submenu) ? flat(i.submenu) : [])]);
  const template = (p: NodeJS.Platform) =>
    appMenuTemplate(p, { projectOpen: true, developer: true, updates: { stage: 'idle' } as never }, actions());
  /** Roles the menu has always named itself: the app's zoom, and Help. */
  const NAMED = new Set(['resetZoom', 'zoomIn', 'zoomOut', 'help']);

  it('build the menu in the locale they read in, with the same items, keys and roles', async () => {
    for (const p of ['darwin', 'win32', 'linux'] as const) {
      const before = flat(template(p));
      // In English, Electron's roles keep Electron's own words.
      const roles = before.filter((i) => i.role && !NAMED.has(i.role));
      expect(roles.length, p).toBeGreaterThan(5);
      for (const i of roles) expect(i.label, `${p} ${i.role}`).toBeUndefined();
      await setNativeLocale('ar');
      expect(nativeLocale()).toBe('ar');
      const after = flat(template(p));
      expect(
        after.map((i) => [i.id, i.role, i.type, i.accelerator, i.enabled]),
        p
      ).toEqual(before.map((i) => [i.id, i.role, i.type, i.accelerator, i.enabled]));
      const top = template(p).map((m) => m.label);
      for (const label of ['ملف', 'تحرير', 'عرض', 'مساعدة', 'نافذة']) expect(top, p).toContain(label);
      expect(after.find((i) => i.id === 'open-project')?.label, p).toBe('فتح مشروع…');
      expect(after.find((i) => i.id === 'settings')?.label, p).toBe('الإعدادات…');
      // Every item a person reads is in Arabic, each of Electron's roles included; only the app's name stays as it is.
      for (const i of after) {
        if (i.type === 'separator') continue;
        if (i.label === 'SiteOrigin Builder') continue;
        expect(i.label, `${p} ${i.id ?? i.role}`).toMatch(/[؀-ۿ]/);
      }
      await setNativeLocale('en');
    }
  });

  it('say the update item, the writing menu and the crash question in the locale', async () => {
    await setNativeLocale('zh-TW');
    expect(updateMenuLabel({ stage: 'downloading', percent: 7 } as never)).toBe('正在下載更新項目… 7%');
    expect(updateMenuLabel({ stage: 'ready' } as never)).toBe('重新啟動以安裝更新項目…');
    const writing = writingMenuTemplate(
      { isEditable: true, misspelledWord: 'teh', dictionarySuggestions: [], editFlags: { canCut: true } as never },
      { replaceMisspelling: vi.fn(), cut: vi.fn(), copy: vi.fn(), paste: vi.fn(), selectAll: vi.fn() }
    )!;
    expect(writing.map((i) => i.label).filter(Boolean)).toEqual(['沒有拼字建議', '剪下', '拷貝', '貼上', '全選']);
    const q = crashQuestion(true);
    expect(q.buttons).toEqual(['重新載入編輯器', '關閉視窗']);
    expect(q.message).toBe('編輯器停止運作');
    expect(q.detail).toContain('你的作品很安全');
    expect(crashQuestion(false).detail).toContain('你的專案很安全');
    expect(nativeText('dialogs.project.findTitle', { name: 'Acme' })).toBe('尋找 Acme');
    await setNativeLocale('en');
    expect(crashQuestion(false).buttons).toEqual(['Reload Editor', 'Close Window']);
    expect(nativeText('dialogs.project.findTitle', { name: 'Acme' })).toBe('Find Acme');
  });

  it('switch to the latest locale asked for', async () => {
    await Promise.all([setNativeLocale('ar'), setNativeLocale('zh-CN')]);
    expect(nativeLocale()).toBe('zh-CN');
    expect(nativeText('menu.file')).toBe('文件');
    await setNativeLocale('ar');
    expect(nativeText('menu.file')).toBe('ملف');
  });
});

describe('a window following the main process’s locale', () => {
  /** A translator over the editor's own catalogs, each namespace's load held until the test lets it go. */
  const editorWindow = () => {
    const held = new Map<string, () => void>();
    const translator = createTranslator({
      english: ENGLISH_CATALOGS,
      load: async (locale, namespace) => {
        await new Promise<void>((resolve) => held.set(`${locale}/${namespace}`, resolve));
        return loadEditorCatalog(locale, namespace);
      }
    });
    return { translator, release: (id: string) => held.get(id)?.(), held };
  };
  /** A main process that answers `current` when told to, and says changes as they come. */
  const source = () => {
    let answer!: (locale: unknown) => void;
    const listeners = new Set<(locale: unknown) => void>();
    return {
      current: () => new Promise<unknown>((resolve) => (answer = resolve)),
      changed: (listener: (locale: unknown) => void) => (listeners.add(listener), () => void listeners.delete(listener)),
      answer: (locale: unknown) => answer(locale),
      tell: (locale: unknown) => listeners.forEach((l) => l(locale)),
      listeners
    };
  };
  const FIRST = ['app', 'welcome'];
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it('is first drawn in main’s locale only once each of the first screens’ namespaces has loaded in it', async () => {
    const { translator, release } = editorWindow();
    const main = source();
    const { ready, stop } = followMainLocale(translator, main, FIRST, 5000);
    let drawn = false;
    void ready.then(() => (drawn = true));
    await tick();
    main.answer('ar');
    await tick();
    release('ar/app');
    await tick();
    expect(drawn).toBe(false);
    release('ar/welcome');
    await ready;
    expect(translator.locale).toBe('ar');
    expect(translator.translate('app.opening.unnamed')).toBe('جارٍ فتح مشروع…');
    stop();
    expect(main.listeners.size).toBe(0);
  });

  it('takes a change told while the first locale was still being asked over the answer, and the latest of two changes', async () => {
    const { translator, release } = editorWindow();
    const main = source();
    const { ready } = followMainLocale(translator, main, FIRST, 5000);
    await tick();
    main.tell('zh-CN');
    main.answer('ar');
    for (const id of ['zh-CN/app', 'zh-CN/welcome']) release(id);
    await ready;
    expect(translator.locale).toBe('zh-CN');
    // Two changes after the first paint: the later wins, however the earlier's loads land.
    main.tell('ar');
    main.tell('zh-TW');
    await tick();
    for (const id of ['zh-TW/app', 'zh-TW/welcome']) release(id);
    await vi.waitFor(() => expect(translator.locale).toBe('zh-TW'));
    for (const id of ['ar/app', 'ar/welcome']) release(id);
    await tick();
    expect(translator.locale).toBe('zh-TW');
  });

  it('waits for the latest locale told even when an earlier one told again is overtaken', async () => {
    const { translator, release } = editorWindow();
    const main = source();
    const { ready } = followMainLocale(translator, main, FIRST, 5000);
    let drawn = false;
    void ready.then(() => (drawn = true));
    main.tell('ar');
    main.tell('zh-TW');
    main.tell('ar');
    await tick();
    expect(drawn).toBe(false);
    for (const id of ['ar/app', 'ar/welcome']) release(id);
    await ready;
    expect(translator.locale).toBe('ar');
  });

  it('keeps the first screens’ messages loading with every later switch, until it stops', async () => {
    const { translator, release, held } = editorWindow();
    const main = source();
    const { ready, stop } = followMainLocale(translator, main, FIRST, 5000);
    await tick();
    main.answer('en');
    await ready;
    main.tell('zh-CN');
    await tick();
    // Welcome isn't on screen, but a project closing brings it back: it loads with the switch.
    expect([...held.keys()].sort()).toEqual(['zh-CN/app', 'zh-CN/welcome']);
    for (const id of ['zh-CN/app', 'zh-CN/welcome']) release(id);
    await vi.waitFor(() => expect(translator.locale).toBe('zh-CN'));
    stop();
    main.tell('ar');
    await tick();
    expect([...held.keys()].some((id) => id.startsWith('ar/'))).toBe(false);
  });

  it('is drawn in English when main cannot say its locale, never answers, or names one that never loads', async () => {
    const refused = followMainLocale(
      editorWindow().translator,
      { current: () => Promise.reject(new Error('no main')), changed: () => () => undefined },
      FIRST
    );
    await refused.ready;
    const thrown = followMainLocale(
      editorWindow().translator,
      {
        current: () => {
          throw new Error('no such request');
        },
        changed: () => () => undefined
      },
      FIRST
    );
    await thrown.ready;
    vi.useFakeTimers();
    try {
      const silent = editorWindow();
      let silentDrawn = false;
      void followMainLocale(
        silent.translator,
        { current: () => new Promise(() => undefined), changed: () => () => undefined },
        FIRST,
        1500
      ).ready.then(() => (silentDrawn = true));
      const stuck = editorWindow();
      const main = source();
      let stuckDrawn = false;
      void followMainLocale(stuck.translator, main, FIRST, 1500).ready.then(() => (stuckDrawn = true));
      await vi.advanceTimersByTimeAsync(0);
      main.answer('ar');
      await vi.advanceTimersByTimeAsync(1000);
      expect(silentDrawn || stuckDrawn).toBe(false);
      await vi.advanceTimersByTimeAsync(600);
      expect(silentDrawn).toBe(true);
      expect(stuckDrawn).toBe(true);
      expect(silent.translator.locale).toBe('en');
    } finally {
      vi.useRealTimers();
    }
  });
});
