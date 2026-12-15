/**
 * App updates: looked for, offered, and said in the menu.
 */
import { dialog, app, autoUpdater as nativeUpdater } from 'electron';
import { linkInArgs } from '../deep-links';
import { startAppUpdates, type Updater, replaceAppImage, startAfterExit } from '../app-updates';
import { nativeText } from '../i18n';
import { electronUpdater } from '../lazy-packages';
import { win, setUpdates } from './state';
import { automated } from './launch';
import { onlyInstance, logging, mainLog } from './log';
import { buildMenu, aboutPicture } from './menu';

/** A dialog about updating, over the editor window when there is one (macOS may have none). */
function updateDialog(options: Electron.MessageBoxOptions) {
  return win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
}

/**
 * Start checking for updates, in a packaged app a person launched only: anywhere else electron-updater is never even
 * loaded, so no check reaches the network and nothing is asked.
 */
export function startUpdates() {
  if (!onlyInstance) return;
  const macOS = process.platform === 'darwin';
  const appImage = process.platform === 'linux' ? process.env.APPIMAGE : undefined;
  setUpdates(
    startAppUpdates({ packaged: app.isPackaged, automated }, () => electronUpdater().autoUpdater as unknown as Updater, {
      currentVersion: app.getVersion(),
      platform: process.platform,
      native: macOS ? nativeUpdater : null,
      installAppImage: appImage ? (downloaded, signal) => replaceAppImage(appImage, downloaded, signal) : undefined,
      quit: () => app.quit(),
      // Not app.relaunch: on Linux, Electron starts its relauncher unable to gain privileges, so the new AppImage could
      // not mount itself (fusermount is setuid). With the arguments this launch was given.
      relaunch: (file) =>
        startAfterExit(
          file,
          process.argv.slice(1).filter((a) => !linkInArgs([a]))
        ),
      onChange: () => buildMenu(),
      onProgress: (fraction) => {
        if (win && !win.isDestroyed()) win.setProgressBar(fraction ?? -1);
      },
      log: (message) => (logging ? mainLog.write('update', message) : console.info(message)),
      prompts: {
        upToDate: async (version) => {
          await updateDialog({
            type: 'info',
            icon: aboutPicture(),
            title: nativeText('dialogs.updates.title'),
            message: nativeText('dialogs.updates.upToDate'),
            detail: nativeText('dialogs.updates.newest', { version }),
            buttons: [nativeText('dialogs.ok')]
          });
        },
        downloading: async (version) => {
          await updateDialog({
            type: 'info',
            icon: aboutPicture(),
            title: nativeText('dialogs.updates.title'),
            message: nativeText('dialogs.updates.available', { version }),
            detail: nativeText('dialogs.updates.downloading'),
            buttons: [nativeText('dialogs.ok')]
          });
        },
        failed: async (message) => {
          await updateDialog({
            type: 'warning',
            title: nativeText('dialogs.updates.failedTitle'),
            message: nativeText('dialogs.updates.failed'),
            detail: message,
            buttons: [nativeText('dialogs.ok')]
          });
        },
        unsupported: async () => {
          await updateDialog({
            type: 'info',
            title: nativeText('dialogs.updates.title'),
            message: nativeText('dialogs.updates.unsupported'),
            detail: nativeText('dialogs.updates.unsupportedDetail'),
            buttons: [nativeText('dialogs.ok')]
          });
        },
        restart: async (version, manual) => {
          // Unasked for, it waits for an editor window to ask over: macOS keeps running with none, and a question with
          // no window would hold the whole app until answered.
          if (!manual && (!win || win.isDestroyed() || !win.isVisible())) return null;
          const { response } = await updateDialog({
            type: 'info',
            icon: aboutPicture(),
            title: nativeText('dialogs.updates.readyTitle'),
            message: nativeText('dialogs.updates.ready', { version }),
            detail: macOS ? nativeText('dialogs.updates.readyDetailMac') : nativeText('dialogs.updates.readyDetail'),
            buttons: [nativeText('dialogs.updates.restartNow'), nativeText('dialogs.updates.later')],
            defaultId: 0,
            cancelId: 1
          });
          return response === 0;
        }
      }
    })
  );
}
