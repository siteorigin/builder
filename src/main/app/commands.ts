/**
 * What reaches the editor from outside its window: File menu commands, and the question before a project is left.
 */
import { dialog, BrowserWindow } from 'electron';
import { createLeaveGate } from '../leave-gate';
import { createMenuCommands, type RoutedCommand } from '../menu-commands';
import { nativeText } from '../i18n';
import { win, healths } from './state';
import { headless } from './launch';
import { controller } from './services';

/** Opens the editor's window: window.ts, which is built on this module, says how as it loads. */
let openWindow = (): Promise<void> => Promise.reject(new Error('The window is not ready to be opened.'));
export function opensWindowWith(open: () => Promise<void>): void {
  openWindow = open;
}
export const openEditorWindow = (): Promise<void> => openWindow();

// Leaving a project (Close Project, switching, closing the window, quitting) first lets the editor save what
// is still being typed, and ask the author about a change that cannot be saved.
export const leaveGate = createLeaveGate({
  request: (requestId) => {
    // Nothing to ask on the recovery screen either: the editor it stands in for is gone.
    if (!win || win.isDestroyed() || win.webContents.isCrashed() || healths.get(win)?.halted) return false;
    // A request that could not be sent is treated as an editor that does not answer: it times out to Wait or Leave
    // Anyway, rather than leave a close or quit waiting for good (or leave without saving what is typed).
    try {
      controller.send('lifecycle:request', { requestId });
    } catch (e) {
      console.error('The editor could not be asked before leaving:', e);
    }
    return true;
  },
  // Tests never see a native dialog: a page that stops answering there is left.
  onTimeout: async (signal) => {
    if (headless || !win || win.isDestroyed()) return 'leave';
    const r = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: [nativeText('dialogs.notResponding.wait'), nativeText('dialogs.notResponding.leave')],
      defaultId: 0,
      cancelId: 0,
      message: nativeText('dialogs.notResponding.message'),
      detail: nativeText('dialogs.notResponding.detail'),
      signal
    });
    return r.response === 1 ? 'leave' : 'wait';
  }
});
controller.beforeLeave = () => leaveGate.ask();
// File menu commands reach the editor once it is ready for them, bringing up a window when there is none (macOS).
export const menuCommands = createMenuCommands<BrowserWindow>({
  window: () => (win && !win.isDestroyed() ? win : null),
  openWindow: () =>
    void openEditorWindow().catch((e: unknown) => {
      console.error('The window could not be opened:', e);
      menuCommands.windowFailed();
    }),
  opening: () => controller.openingKey,
  send: (w, command) => w.webContents.send('menu:command', command)
});

/** A File menu command (chosen in the menu bar or by its shortcut), for the editor window; `dir`: Open Recent's project. */
export function chooseCommand(cmd: RoutedCommand, dir?: string) {
  const w = win && !win.isDestroyed() ? win : null;
  // A crashed editor, or the recovery screen, cannot act on it: the editor is loaded again, as the person asking for it
  // (window-health.ts: the allowance starts afresh), and the command waits until the new page is ready.
  if (w && (w.webContents.isCrashed() || healths.get(w)?.needsEditor)) healths.get(w)?.manualReload();
  if (w && !headless) {
    if (w.isMinimized()) w.restore();
    if (w.isVisible()) w.focus();
  }
  menuCommands.run(cmd, dir);
}
/** Settles once startup (IPC, the menu) is done: no window may open before then. */
export let markStarted!: () => void;
export const started = new Promise<void>((resolve) => (markStarted = resolve));
