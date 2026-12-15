/**
 * What the editor tells the main process without waiting for an answer.
 */
import { ipcMain } from 'electron';
import { perf } from '../../perf';
import type { LeaveAnswer } from '../../leave-gate';
import { isEditorViewMenuSnapshot, isMenuDialogState } from '@shared/view-menu';
import { tracing, trace } from '../../trace';
import { win, appearance, setCanvasScheme } from '../state';
import { isEditorUrl } from '../launch';
import { leaveGate, menuCommands } from '../commands';
import { cachedViewState, setCachedViewState, updateViewMenu, windowDialogState, setDialogWindow, updateProjectMenu } from '../menu';
import { pendingPreviewControls } from '../preview-requests';
import { dictationService } from '../dictation';
import { deepLinks } from '../links';

export function registerEditorEvents() {
  // The preload asks once per editor page, before its first paint: a page reloaded since the window opened gets the
  // Appearance saved since. Answered synchronously from memory, and always, since the page waits for it.
  ipcMain.on('app:appearance', (event) => {
    event.returnValue = event.sender === win?.webContents ? appearance : 'system';
  });
  // The editor's timing marks, written beside the main process's own: registered only while marks are on.
  if (perf.on)
    ipcMain.on('perf:record', (event, record: unknown) => {
      if (
        !win ||
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        !isEditorUrl(event.senderFrame.url)
      )
        return;
      perf.take(record, { proc: 'renderer', pid: event.sender.getOSProcessId() });
    });
  ipcMain.on('lifecycle:result', (event, requestId: string, answer: LeaveAnswer) => {
    if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) return;
    leaveGate.reply(requestId, answer);
  });
  // The editor shows its screen and listens for File menu commands: one waiting for it is sent now.
  // The editor's own steps, for the trace (src/renderer/src/lib/trace.ts): from its page only, as short text.
  ipcMain.on('app:trace', (event, area: unknown, message: unknown) => {
    if (
      !tracing() ||
      !win ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isEditorUrl(event.senderFrame.url)
    )
      return;
    if (typeof area === 'string' && typeof message === 'string') trace(`editor ${area.slice(0, 40)}`, message.slice(0, 1500));
  });
  ipcMain.on('menu:ready', (event) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || !isEditorUrl(event.senderFrame.url))
      return;
    menuCommands.ready(win);
    deepLinks.ready(win);
  });
  ipcMain.on('menu:received', (event, id: unknown) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
    if (typeof id === 'number') menuCommands.received(id);
  });
  ipcMain.on('menu:view-state', (event, raw: unknown) => {
    if (
      !win ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isEditorUrl(event.senderFrame.url)
    )
      return;
    if (raw === null) {
      if (cachedViewState?.win === win) setCachedViewState(null);
      updateViewMenu();
      return;
    }
    if (!isEditorViewMenuSnapshot(raw)) return;
    const { target, sidebar, rightPanel, ai, mode, findBlocked, commandMenuBlocked } = raw;
    setCachedViewState({ win, state: { target, sidebar, rightPanel, ai, mode, findBlocked, commandMenuBlocked } });
    updateViewMenu();
  });
  // Whether a dialog is open over the screen (#4119): Welcome or the editor drops every menu command meanwhile, so the
  // menu shows them unavailable.
  ipcMain.on('menu:dialog-state', (event, state: unknown) => {
    if (
      !win ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isEditorUrl(event.senderFrame.url) ||
      !isMenuDialogState(state)
    )
      return;
    if (state === windowDialogState()) return;
    setDialogWindow(state === 'none' ? null : { win, state });
    updateProjectMenu();
  });
  // A dictation's audio, sent rather than asked, many times a second: dropped unless the editor's own page sent it.
  ipcMain.on('dictation:audio', (event, session: unknown, samples: unknown) => {
    if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame || !isEditorUrl(event.senderFrame.url)) return;
    dictationService?.audio(session, samples);
  });
  // The palette the canvas previews (#4279): the AI's layout checks show the page in it too.
  ipcMain.on('preview:scheme', (event, scheme: unknown) => {
    if (
      !win ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isEditorUrl(event.senderFrame.url)
    )
      return;
    if (scheme === 'system' || scheme === 'light' || scheme === 'dark') setCanvasScheme(scheme);
  });
  ipcMain.on('preview-control:result', (event, requestId: unknown, result: unknown) => {
    if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame || typeof requestId !== 'string') return;
    pendingPreviewControls.get(requestId)?.(result);
  });
}
