/**
 * Quitting: the editor asked first, the project closed, what is still being written finished, and an update handed over.
 */
import { app, BrowserWindow } from 'electron';
import { credentialWritesBusy, credentialWritesSettled } from '../credential-protection';
import { resumeToolsSeeds, toolsSeeding, endToolsSeeds } from '../runtime/manager';
import { errorText } from '../main-errors';
import { setInstallingUpdate, quitState, setQuitState, setQuitAccepted, win, updates } from './state';
import { controller, keptDrafts } from './services';
import { learning } from './recording';
import { themeCatalogue, catalogueInstalls, appDownloads, stopCatalogueInstalls } from './themes';
import { imageDescriber } from './providers';
import { deepLinks } from './links';
import { createWindow } from './window';

/**
 * How long a quit waits for the website tools being set up while New project was open to stop and remove what they
 * staged (#4393): a disk that stopped answering never keeps the app from quitting, and the next launch's sweep clears
 * whatever is left.
 */
const TOOLS_SEED_QUIT_MS = 5_000;

/** A restart into an update the installer could not take: the app goes on running (the project it closed stays closed). */
function updateInstallFailed() {
  setInstallingUpdate(false);
  setQuitState('idle');
  setQuitAccepted(false);
  controller.quitting = false;
  resumeToolsSeeds();
  // The quit drained the theme catalogue's checks: they go on.
  themeCatalogue?.resume();
  // A quit asked for while the install held it (Quit, the last window closed, a signal) waited for the install to end
  // the app; that failed, so it goes ahead now.
  if (quitHeld) {
    quitHeld = false;
    app.quit();
    return;
  }
  // macOS closed its windows for the installer: the editor opens again.
  if (!win || win.isDestroyed()) void createWindow();
}
/**
 * Whether the app is still writing what it must not be cut off in: learning mode's last records, saved credentials, or
 * the theme catalogue it just accepted, whose history the next launch is held to (#4985).
 */
const writesLeft = (): boolean =>
  !!learning?.busy ||
  credentialWritesBusy() ||
  keptDrafts.busy ||
  !!themeCatalogue?.busy() ||
  catalogueInstalls.size > 0 ||
  appDownloads.busy() ||
  controller.backupRecordsBusy;
/**
 * Those writes finished before the app quits: the records, the theme catalogue and theme downloads in two seconds at most, a credential
 * save however long it takes.
 */
const drainWrites = (): Promise<unknown> =>
  Promise.all([
    learning?.busy && Promise.race([learning.flush(), new Promise((resolve) => setTimeout(resolve, 2000))]),
    // No check starts from here on, and one under way is waited for while it saves what it accepted.
    themeCatalogue && Promise.race([themeCatalogue.quiesce(), new Promise((resolve) => setTimeout(resolve, 2000))]),
    // A theme download under way stops, and removes its file (one already going in place finishes).
    catalogueInstalls.size > 0 && Promise.race([stopCatalogueInstalls(), new Promise((resolve) => setTimeout(resolve, 2000))]),
    appDownloads.busy() && Promise.race([appDownloads.stop(), new Promise((resolve) => setTimeout(resolve, 2000))]),
    credentialWritesSettled(),
    keptDrafts.settled(),
    // A backup owed, recorded as the project closed (#6453).
    controller.backupRecordsBusy && Promise.race([controller.backupRecordsSettled(), new Promise((resolve) => setTimeout(resolve, 2000))])
  ]);
/** From a restart's quit going ahead until the installer has been handed the app: any other quit meanwhile waits. On
 *  Linux the install itself holds them too, while it puts the new AppImage in place (updates.holdsQuit). */
let handingOver = false;
/** A quit held that way: carried out if the install fails (updateInstallFailed), since it then never ends the app. */
let quitHeld = false;
/** A quit is waiting for a link's clone to stop and remove what it made (#4578). */
let linkWorkEnding = false;
/** The quit that wait asked for, once: it goes ahead whatever is left (a quit called off after it waits again). */
let linkWaitOver = false;
// Quitting saves what is being typed, then closes the project (writing its unsaved workspace state), then
// quits. A quit asked again while that is under way waits for it; one the author turns down ("Keep editing")
// leaves the app running. A close already under way still has a preview to stop and its private copy to remove.
app.on('before-quit', (e) => {
  // Taken by whichever quit comes next, held or not: only that one goes ahead without waiting for links' clones.
  const waited = linkWaitOver;
  linkWaitOver = false;
  if (handingOver || updates?.holdsQuit()) {
    e.preventDefault();
    quitHeld = true;
    return;
  }
  // A clone a link started stops, and what it made is removed, before the app goes (#4578). A quit asked again
  // meanwhile, or one that follows the last window closing on a clone already called off, waits for the same.
  if (deepLinks.working && !waited) {
    e.preventDefault();
    if (!linkWorkEnding) {
      linkWorkEnding = true;
      // Bounded: a projects folder on a share that stopped answering never keeps the app from quitting.
      void deepLinks.endWork(15_000).finally(() => {
        linkWorkEnding = false;
        linkWaitOver = true;
        app.quit();
      });
    }
    return;
  }
  if (
    quitState === 'done' ||
    (quitState === 'idle' &&
      !controller.session &&
      !controller.remote.active &&
      !controller.isClosing &&
      !controller.isCreating &&
      !controller.isDuplicating &&
      !controller.isWarm)
  ) {
    // Learning mode's last records are written first (a project closed just before may have left some), and saved
    // credentials; the website tools set up while New project was open stop, and remove what they staged (#4393).
    if (quitState === 'idle' && (writesLeft() || toolsSeeding())) {
      e.preventDefault();
      setQuitState('closing');
      // No project is begun meanwhile: the quit that follows would not wait for it.
      controller.quitting = true;
      void Promise.all([drainWrites(), endToolsSeeds(TOOLS_SEED_QUIT_MS)]).finally(() => {
        setQuitState('done');
        app.quit();
      });
      return;
    }
    // Nothing to ask: the app quits now, and a crash meanwhile is not asked about. No website tools are set up ahead
    // of Create from here on (a New project form's check still under way would start some).
    setQuitAccepted(true);
    void endToolsSeeds(0);
    // Restart to Install Update…: with the project closed and every write made, the installer takes the quit over. It
    // quits the app itself, and that quit passes here.
    if (updates?.takeInstall()) {
      e.preventDefault();
      setQuitState('done');
      handingOver = true;
      setInstallingUpdate(true);
      // No project opens meanwhile (on Linux the window stays up while the new AppImage is copied into place): the
      // install's own quit would end the app under it without asking.
      controller.quitting = true;
      setImmediate(() => {
        try {
          // macOS: the windows go first, as the project already has. Squirrel.Mac then quits at once; left open, it
          // would close them itself and, if its install failed, try again at a later close of the last window. One
          // window's going can take another (its helpers) with it.
          if (process.platform === 'darwin') for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy();
        } catch (error) {
          console.warn('A window would not close for the update:', errorText(error));
        }
        handingOver = false;
        updates?.install(updateInstallFailed);
      });
    }
    return;
  }
  e.preventDefault();
  // Quit again while the editor's question is open: re-ask, which brings back Wait or Leave Anyway if it hung.
  if (quitState === 'asking') void controller.mayLeave();
  if (quitState !== 'idle') return;
  setQuitState('asking');
  void controller.mayLeave().then(async (ok) => {
    if (!ok) {
      setQuitState('idle');
      // Keep editing: a restart into an update waits for the author to ask again (or installs at the next quit).
      updates?.cancelInstall();
      return;
    }
    setQuitState('closing');
    try {
      // A new project still being made is called off and removed first, so quitting leaves no half-made folder, and
      // no project being opened replaces the one closed for it.
      controller.quitting = true;
      // Nothing more is sent for a project going away: a picture being described goes no further.
      imageDescriber.stopAll();
      await controller.stopCreating();
      // A copy of the project under way finishes, or removes what it made, before the project closes.
      await controller.settleDuplicates();
      // A place in another computer's live session is given up first, so the host sees it go at once.
      controller.remote.dispose();
      await controller.close();
    } finally {
      // Even when the close failed: what the project's last request left is written before the app goes, and the
      // website tools set up while New project was open stop and remove what they staged (#4393).
      await Promise.all([drainWrites(), endToolsSeeds(TOOLS_SEED_QUIT_MS)]);
      setQuitState('done');
      app.quit();
    }
  });
});
