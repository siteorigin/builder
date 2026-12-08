/**
 * The editor's language (#4565): the choice Settings keeps, this computer's languages resolved to one of the editor's
 * locales, and the main process's own words (the menus and its dialogs) in that locale.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import { checkIpcArgs } from '@shared/ipc-contract';
import { EDITOR_LANGUAGES, EDITOR_LOCALES, editorLocaleOf, isEditorLanguage, resolveEditorLocale } from '@shared/i18n/locales';
import { messageStrings, stringShape, translationProblems, type Message } from '@shared/i18n/message';
import { NATIVE_ENGLISH, NATIVE_TRANSLATIONS, nativeLocale, nativeText, setNativeLocale } from '../../src/main/i18n';
import { appMenuTemplate, updateMenuLabel, type AppMenuActions } from '../../src/main/app-menu';
import { writingMenuTemplate } from '../../src/main/writing-menu';
import { crashQuestion } from '../../src/main/recovery-page';
import { editorI18n, followMainLocale, setEditorLocale } from '../../src/renderer/src/lib/i18n';

const userData = mkdtempSync(join(tmpdir(), 'so-language-'));
vi.mock('electron', () => ({ app: { getPath: () => userData, isPackaged: false } }));
afterAll(() => rmSync(userData, { recursive: true, force: true }));

describe('resolving this computer’s languages to the editor’s locale', () => {
  it('reads each tag exactly, by Chinese script and region, then by its primary language', () => {
    const cases: Array<[string, string | null]> = [
      ['en', 'en'],
      ['en-US', 'en'],
      ['en-GB', 'en'],
      ['ar', 'ar'],
      ['ar-EG', 'ar'],
      ['ar_SA.UTF-8', 'ar'],
      ['zh-CN', 'zh-CN'],
      ['zh-cn', 'zh-CN'],
      ['zh-TW', 'zh-TW'],
      ['zh_TW', 'zh-TW'],
      ['zh-Hant', 'zh-TW'],
      ['zh-HK', 'zh-TW'],
      ['zh-MO', 'zh-TW'],
      ['zh-Hant-HK', 'zh-TW'],
      ['zh-Hans', 'zh-CN'],
      ['zh-SG', 'zh-CN'],
      ['zh-Hans-SG', 'zh-CN'],
      // A script says more than a region.
      ['zh-Hant-CN', 'zh-TW'],
      ['zh-Hans-HK', 'zh-CN'],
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
    expect(resolveEditorLocale('system', ['de-DE', 'zh-HK'])).toBe('zh-TW');
    expect(resolveEditorLocale('system', ['fr', 'de'])).toBe('en');
    expect(resolveEditorLocale('system', [])).toBe('en');
    expect(resolveEditorLocale('system', [42 as never, 'zh-Hans'])).toBe('zh-CN');
  });

  it('shows a chosen locale whatever this computer’s languages are, and reads anything else as this computer’s', () => {
    expect(resolveEditorLocale('ar', ['zh-TW'])).toBe('ar');
    expect(resolveEditorLocale('en', ['ar'])).toBe('en');
    expect(resolveEditorLocale('zh-HK', ['ar'])).toBe('ar');
    expect(resolveEditorLocale(undefined, ['zh-SG'])).toBe('zh-CN');
  });

  it('offers this computer’s language and each of the editor’s locales, and no alias, as a choice', () => {
    expect(EDITOR_LANGUAGES).toEqual(['system', ...EDITOR_LOCALES.map((l) => l.code)]);
    for (const language of EDITOR_LANGUAGES) expect(isEditorLanguage(language), language).toBe(true);
    for (const other of ['zh-HK', 'zh', 'fr', '', null, 3]) expect(isEditorLanguage(other), String(other)).toBe(false);
    expect(checkIpcArgs('app:setSettings', [{ language: 'ar' }])).toHaveLength(1);
    expect(checkIpcArgs('app:setSettings', [{ language: 'system' }])).toHaveLength(1);
    expect(() => checkIpcArgs('app:setSettings', [{ language: 'zh-HK' }])).toThrow();
    expect(() => checkIpcArgs('app:setSettings', [{ language: 7 }])).toThrow();
  });
});

describe('the language in Settings', () => {
  const settingsFile = join(userData, 'settings.json');
  const restart = async () => {
    vi.resetModules();
    return import('../../src/main/settings');
  };
  beforeEach(() => rmSync(settingsFile, { force: true }));

  it('starts at this computer’s, and keeps a chosen one across a restart', async () => {
    let m = await restart();
    expect((await m.loadSettings()).settings.language).toBe('system');
    expect((await m.updateSettings({ language: 'zh-TW' })).language).toBe('zh-TW');
    expect(JSON.parse(readFileSync(settingsFile, 'utf8')).settings.language).toBe('zh-TW');
    m = await restart();
    expect((await m.loadSettings()).settings.language).toBe('zh-TW');
    expect((await m.updateSettings({ language: 'system' })).language).toBe('system');
  });

  it('reads a hand-edited language the editor isn’t shown in as this computer’s, and passes on only a known one', async () => {
    writeFileSync(settingsFile, JSON.stringify({ settings: { language: 'zh-HK' } }));
    const m = await restart();
    expect((await m.loadSettings()).settings.language).toBe('system');
    expect(m.settingsPatch({ language: 'ar', appearance: 'dark' })).toEqual({ language: 'ar', appearance: 'dark' });
    expect(m.settingsPatch({ language: 'fr' })).toEqual({});
    expect(m.settingsPatch({ language: ['ar'] })).toEqual({});
  });

  // A folder without write permission stops the save only where POSIX permissions apply (and not for root).
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'goes back to the language on disk when saving a new one fails, so a later save never writes it',
    async () => {
      writeFileSync(settingsFile, JSON.stringify({ settings: { language: 'ar' } }));
      const m = await restart();
      expect((await m.loadSettings()).settings.language).toBe('ar');
      chmodSync(userData, 0o500);
      try {
        await expect(m.updateSettings({ language: 'zh-TW' })).rejects.toThrow();
      } finally {
        chmodSync(userData, 0o700);
      }
      expect((await m.loadSettings()).settings.language).toBe('ar');
      await m.updateSettings({ appearance: 'dark' });
      expect(JSON.parse(readFileSync(settingsFile, 'utf8')).settings).toMatchObject({ language: 'ar', appearance: 'dark' });
    }
  );
});

describe('the main process’s own words', () => {
  afterEach(() => setNativeLocale('en'));

  const english: Record<string, Record<string, Message>> = NATIVE_ENGLISH;
  const locales = EDITOR_LOCALES.map((l) => l.code).filter((c) => c !== 'en');

  it('are said in every editor locale, with the same values in braces', () => {
    expect(Object.keys(NATIVE_TRANSLATIONS).sort()).toEqual([...locales].sort());
    for (const [namespace, messages] of Object.entries(english))
      for (const [key, message] of Object.entries(messages)) {
        for (const text of messageStrings(message)) expect(stringShape(text).problems, `${namespace}.${key}`).toEqual([]);
        for (const locale of locales) {
          const translated: Record<string, Message> = NATIVE_TRANSLATIONS[locale as keyof typeof NATIVE_TRANSLATIONS][namespace as 'menu'];
          expect(Object.hasOwn(translated, key), `${locale} ${namespace}.${key}`).toBe(true);
          expect(translationProblems(message, translated[key], locale), `${locale} ${namespace}.${key}`).toEqual([]);
          expect(translated[key], `${locale} ${namespace}.${key}`).not.toBe(message);
        }
      }
    for (const locale of locales)
      for (const namespace of Object.keys(english))
        expect(Object.keys(NATIVE_TRANSLATIONS[locale as 'ar'][namespace as 'menu']).sort(), `${locale} ${namespace}`).toEqual(
          Object.keys(english[namespace]).sort()
        );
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

  it('build the menu in the locale they read in, with the same items, keys and roles', async () => {
    for (const p of ['darwin', 'win32', 'linux'] as const) {
      const before = flat(template(p));
      // In English, Electron's roles keep Electron's own words.
      expect(
        before
          .filter((i) => i.role && i.role !== 'help' && !['resetZoom', 'zoomIn', 'zoomOut'].includes(i.role))
          .every((i) => i.label === undefined),
        p
      ).toBe(true);
      await setNativeLocale('ar');
      expect(nativeLocale()).toBe('ar');
      const after = flat(template(p));
      expect(
        after.map((i) => [i.id, i.role, i.type, i.accelerator, i.enabled]),
        p
      ).toEqual(before.map((i) => [i.id, i.role, i.type, i.accelerator, i.enabled]));
      const top = template(p).map((m) => m.label);
      expect(top, p).toContain('ملف');
      expect(top, p).toContain('تحرير');
      expect(top, p).toContain('مساعدة');
      expect(after.find((i) => i.id === 'open-project')?.label, p).toBe('فتح مشروع…');
      expect(after.find((i) => i.id === 'settings')?.label, p).toBe('الإعدادات…');
      expect(after.find((i) => i.role === 'cut')?.label, p).toBe('قص');
      expect(after.find((i) => i.role === 'windowMenu')?.label, p).toBe('نافذة');
      // Every item a person reads is in Arabic, only the app's name and projects' names staying as they are.
      for (const i of after) if (i.label && i.label !== 'SiteOrigin Builder') expect(i.label, `${p} ${i.id ?? i.role}`).toMatch(/[؀-ۿ]/);
      await setNativeLocale('en');
    }
  });

  it('say the update item, the writing menu and the crash question in the locale', async () => {
    await setNativeLocale('zh-TW');
    expect(updateMenuLabel({ stage: 'downloading', percent: 40 } as never)).toBe('正在下載更新項目… 40%');
    const writing = writingMenuTemplate(
      { isEditable: true, misspelledWord: 'teh', dictionarySuggestions: [], editFlags: { canCut: true } as never },
      { replaceMisspelling: vi.fn(), cut: vi.fn(), copy: vi.fn(), paste: vi.fn(), selectAll: vi.fn() }
    )!;
    expect(writing.map((i) => i.label).filter(Boolean)).toEqual(['沒有拼字建議', '剪下', '拷貝', '貼上', '全選']);
    const q = crashQuestion(true);
    expect(q.buttons).toEqual(['重新載入編輯器', '關閉視窗']);
    expect(q.message).toBe('編輯器停止運作');
    expect(q.detail).toContain('你的作品很安全');
    expect(nativeText('dialogs.project.findTitle', { name: 'Acme' })).toBe('尋找 Acme');
    await setNativeLocale('en');
    expect(crashQuestion(false).buttons).toEqual(['Reload Editor', 'Close Window']);
    expect(nativeText('dialogs.project.findTitle', { name: 'Acme' })).toBe('Find Acme');
  });

  it('switch to the latest locale asked for', async () => {
    const first = setNativeLocale('ar');
    const second = setNativeLocale('zh-CN');
    await Promise.all([first, second]);
    expect(nativeLocale()).toBe('zh-CN');
    expect(nativeText('menu.file')).toBe('文件');
  });
});

describe('the editor window following the main process’s locale', () => {
  afterEach(() => setEditorLocale('en'));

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

  it('is first drawn in the locale main reads in, its first screens’ messages already loaded', async () => {
    const main = source();
    const { ready, stop } = followMainLocale(main);
    await Promise.resolve();
    main.answer('ar');
    await ready;
    expect(editorI18n.locale).toBe('ar');
    expect(editorI18n.translate('app.opening.unnamed')).toBe('جارٍ فتح مشروع…');
    main.tell('zh-TW');
    await vi.waitFor(() => expect(editorI18n.locale).toBe('zh-TW'));
    stop();
    expect(main.listeners.size).toBe(0);
  });

  it('takes a change told while the first locale was still being asked over the answer', async () => {
    const main = source();
    const { ready, stop } = followMainLocale(main);
    await Promise.resolve();
    main.tell('zh-CN');
    main.answer('ar');
    await ready;
    await vi.waitFor(() => expect(editorI18n.locale).toBe('zh-CN'));
    // The older answer never lands after it.
    await new Promise((r) => setTimeout(r, 20));
    expect(editorI18n.locale).toBe('zh-CN');
    stop();
  });

  it('is drawn in English when main cannot say its locale', async () => {
    const { ready } = followMainLocale({
      current: () => Promise.reject(new Error('no main')),
      changed: () => () => undefined
    });
    await ready;
    expect(editorI18n.locale).toBe('en');
    const broken = followMainLocale({
      current: () => {
        throw new Error('no such request');
      },
      changed: () => () => undefined
    });
    await broken.ready;
    expect(editorI18n.locale).toBe('en');
  });
});
