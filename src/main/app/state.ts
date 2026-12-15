/**
 * What the parts of the main process share and change: the editor window, what it was last told to show, the settings
 * read on every request, and how far a quit has got. Each is read as a plain import and changed only through its setter.
 */
import { BrowserWindow, nativeTheme } from 'electron';
import type { WebContents } from 'electron';
import type { Appearance } from '@shared/api';
import type { PreviewSchemeChoice } from '@shared/preview-control';
import { editorScheme, editorBackground } from '@shared/appearance';
import type { AppUpdates } from '../app-updates';
import { DEFAULT_SHORTCUTS } from '@shared/shortcuts';
import { windowChrome, titleBarOverlay } from '@shared/window-chrome';
import type { WindowHealth } from '../window-health';
import { type ReducedMotionPreview, reducedMotionPreview } from '../reduced-motion-preview';

export let win: BrowserWindow | null = null;
export function setWin(window: BrowserWindow | null): void {
  win = window;
}
/** Each editor window's reduced-motion preview (reduced-motion-preview.ts), made the first time it is turned on. */
export const motionPreviews = new WeakMap<WebContents, ReducedMotionPreview>();
export function motionPreviewOf(contents: WebContents): ReducedMotionPreview {
  let preview = motionPreviews.get(contents);
  if (!preview) {
    // Lost while still wanted, the toolbar is told, so it never shows reduced motion the preview no longer has.
    preview = reducedMotionPreview(contents.debugger, {
      onLost: () => void (!contents.isDestroyed() && contents.send('preview:reduced-motion-lost'))
    });
    motionPreviews.set(contents, preview);
  }
  return preview;
}
/** The editor's Appearance, as last saved. It styles the editor only: Electron's theme stays on System. */
export let appearance: Appearance = 'system';
export function setAppearance(next: Appearance): void {
  appearance = next;
}
export const windowScheme = () => editorScheme(appearance, nativeTheme.shouldUseDarkColors);
export const windowBackground = () => editorBackground(windowScheme());
/** The window's backing color and, on Windows, its caption buttons follow the editor's Appearance (#1355). */
export function applyWindowAppearance() {
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(windowBackground());
  if (windowChrome(process.platform).titleBar === 'overlay') win.setTitleBarOverlay(titleBarOverlay(windowScheme()));
}
/** The palette the editor's canvas previews (#4279), as the editor last said: the AI's layout checks show pages in it. */
export let canvasScheme: PreviewSchemeChoice = 'system';
export function setCanvasScheme(next: PreviewSchemeChoice): void {
  canvasScheme = next;
}

/** Each editor window's way back from a crash, a hang or a failed load (window-health.ts). */
export const healths = new WeakMap<BrowserWindow, WindowHealth>();

/** Developer mode as last read, for the menu, which is built synchronously. */
export let developerModeOn = false;
export function setDeveloperModeOn(next: boolean): void {
  developerModeOn = next;
}
/** Whether AI features are on (#3385): the one flag provider work is admitted by (admitAi), and View > AI Assistant. */
export let aiFeaturesOn = true;
export function setAiFeaturesOn(next: boolean): void {
  aiFeaturesOn = next;
}
/** Edit with AI's shortcut as last read, for View > AI Assistant's accelerator. */
export let askAiShortcut = DEFAULT_SHORTCUTS.askAi;
export function setAskAiShortcut(next: typeof askAiShortcut): void {
  askAiShortcut = next;
}

/** In-app updates (app-updates.ts), or null in a launch that never updates: a development build or an automated run. */
export let updates: AppUpdates | null = null;
export function setUpdates(next: AppUpdates | null): void {
  updates = next;
}

/** The installer has been handed the app: no window opens meanwhile (the Dock, a second launch), on any project. */
export let installingUpdate = false;
export function setInstallingUpdate(next: boolean): void {
  installingUpdate = next;
}

/** Whether Settings is recording a shortcut, which takes every key, F10 too; cleared with the page that recorded it. */
export let recordingShortcut = false;
export function setRecordingShortcut(next: boolean): void {
  recordingShortcut = next;
}

/** How far a quit has got (quit.ts). */
export let quitState: 'idle' | 'asking' | 'closing' | 'done' = 'idle';
export function setQuitState(next: 'idle' | 'asking' | 'closing' | 'done'): void {
  quitState = next;
}
/** Set once a quit goes ahead without asking the editor. */
export let quitAccepted = false;
export function setQuitAccepted(next: boolean): void {
  quitAccepted = next;
}
