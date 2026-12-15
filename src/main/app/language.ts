/**
 * The editor's language (#4565): what Settings keeps, the locale it reads in, and what follows a switch.
 */
import { app } from 'electron';
import { setNativeLocale } from '../i18n';
import { type EditorLanguage, type EditorLocale, resolveEditorLocale } from '@shared/i18n/locales';
import type { EditorLanguageState } from '@shared/i18n/follow';
import { automated } from './launch';
import { controller } from './services';
import { buildMenu } from './menu';

/** The editor's language as Settings keeps it (#4565): the main process resolves it, and the window and menus follow. */
export let language: EditorLanguage = 'system';
export function setLanguage(to: EditorLanguage): void {
  language = to;
}
/**
 * This computer's languages, in its order of preference, with Chromium's own locale last. An automated launch reads
 * them from SITEORIGIN_SYSTEM_LANGUAGES when it is set (a comma-separated list), so a test never depends on the
 * language of the computer it runs on.
 */
const systemLanguages = (): string[] => {
  const given = automated ? process.env.SITEORIGIN_SYSTEM_LANGUAGES : undefined;
  if (given) return given.split(',').map((tag) => tag.trim());
  return [...app.getPreferredSystemLanguages(), app.getLocale()];
};
/** The locale the editor reads in for the language Settings keeps now. */
export const editorLocale = (): EditorLocale => resolveEditorLocale(language, systemLanguages());
/** What the window was last told, so each change is said once. */
export let told: EditorLanguageState | null = null;
export function setTold(next: EditorLanguageState | null): void {
  told = next;
}
/** Counts switches, so a later one overtakes one still switching. */
let languageSwitches = 0;

/**
 * Takes up the language on disk (settings.ts committedLanguage): the main process's menus and dialogs read in its
 * locale, resolved once here, the application menu is built again in it, and the editor's window is told the language
 * and the locale. A later switch overtakes one still switching, and says its own.
 */
export async function followLanguage(next: EditorLanguage): Promise<void> {
  const ticket = ++languageSwitches;
  language = next;
  const locale = editorLocale();
  await setNativeLocale(locale);
  if (ticket !== languageSwitches) return;
  buildMenu();
  if (told?.language === next && told.locale === locale) return;
  told = { language: next, locale };
  controller.send('locale', told);
}
