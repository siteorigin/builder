/**
 * What a launch does before anything else of the app is made: where its folders are, and how an error nothing caught is told.
 */
import { dialog, app } from 'electron';
import { createMainErrorReporter } from '../main-errors';
import { keepLinkTargetsOnRemove } from '../../runtime/windows-remove';
import { win } from './state';

// Before anything is removed: on Windows a folder removed must not take what a junction in it leads to.
keepLinkTargetsOnRemove();
// An error nothing in the main process caught is reported in the app's own words, not Electron's raw stack dialog
// (main-errors.ts), from as early as it can be: before startup is done it says the app could not start, and exits.
// In an automated run the question is answered by the test, or closed as Keep Working.
export let startedUp = false;
export function setStartedUp(next: boolean): void {
  startedUp = next;
}
export const reportMainError = createMainErrorReporter({
  ready: () => startedUp,
  log: (...args) => console.error(...args),
  ask: ({ message, detail, buttons, defaultId, cancelId }) => {
    const options = { type: 'error' as const, message, detail, buttons, defaultId, cancelId };
    return (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).then((r) => r.response);
  },
  errorBox: (title, content) => dialog.showErrorBox(title, content),
  quit: () => app.quit(),
  exit: (code) => app.exit(code)
});
process.on('uncaughtException', reportMainError);
// Tests and side-by-side development can isolate settings, credentials and caches.
if (process.env.SITEORIGIN_USER_DATA) app.setPath('userData', process.env.SITEORIGIN_USER_DATA);
// A test session's own home and Documents folders: new projects default to ~/SiteOrigin and exports start in Documents,
// so a driven run never writes into the person's own.
if (process.env.SITEORIGIN_HOME) app.setPath('home', process.env.SITEORIGIN_HOME);
if (process.env.SITEORIGIN_DOCUMENTS) app.setPath('documents', process.env.SITEORIGIN_DOCUMENTS);
