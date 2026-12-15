/**
 * The main window's own chrome on each platform (#1355). macOS keeps its traffic lights over the top bar (hiddenInset)
 * and the menu in the system menu bar. Windows has no native title bar or menu bar: the top bar runs to the window's
 * top edge with the system's caption buttons drawn over its right end (the window controls overlay), in the editor's
 * colors. Linux keeps the system frame, whose window manager draws the title and its buttons, but hides the menu bar.
 * Off macOS the application menu opens from a menu button at the top bar's left instead (WindowMenuButton.tsx), which
 * pops up the installed menu itself, so it can never drift from the one the accelerators run.
 *
 * No Electron import: main reads the window options from here and the editor reads the room to keep free.
 */

export type TitleBar = 'inset' | 'overlay' | 'system';

export interface WindowChrome {
  /** inset: macOS's traffic lights over the top bar; overlay: Windows's caption buttons over it; system: a framed window. */
  titleBar: TitleBar;
  /** The application menu opens from a button in the top bar (no menu bar shows). */
  menuButton: boolean;
}

export function windowChrome(platform: string): WindowChrome {
  if (platform === 'darwin') return { titleBar: 'inset', menuButton: false };
  return { titleBar: platform === 'win32' ? 'overlay' : 'system', menuButton: true };
}

/** The window the app first opens at, before the author has sized it: the size the editor's layout is written for. */
export const DEFAULT_WINDOW = { width: 1480, height: 920 } as const;

/** A restored window must be able to fit above the taskbar or Dock, even at high display scaling.
 * Windows rounds the frame and content separately. At 175% a requested 1098px can occupy 1101px. */
export function minimumWindowSize(platform: string, workArea: { width: number; height: number }) {
  const rounding = platform === 'win32' ? 3 : 0;
  return {
    minWidth: Math.max(1, Math.min(1100, workArea.width - rounding)),
    minHeight: Math.max(1, Math.min(700, workArea.height - rounding))
  };
}

/** The top bar's height (--toolbar-h in styles/tokens.css), which the caption buttons fill on Windows. */
export const TOP_BAR_HEIGHT = 52;

/** Where the menu button sits in the top bar, in CSS pixels: its left edge, top edge and size (28px, as the toolbar's icon buttons). */
export const MENU_BUTTON = { left: 10, top: 12, size: 28 } as const;

/** The room the menu button takes at the start of the top bar: the button and the gap after it. */
export const MENU_BUTTON_ROOM = 36;

/** The caption buttons' width before the window reports it (three of 46px on Windows 11). */
export const CAPTION_BUTTONS_WIDTH = 138;

/** The caption buttons' colors: the top bar's --panel behind them and its --text for their symbols (styles/tokens.css). */
export function titleBarOverlay(scheme: 'light' | 'dark'): { color: string; symbolColor: string; height: number } {
  return scheme === 'dark'
    ? { color: '#191f2e', symbolColor: '#e7edf6', height: TOP_BAR_HEIGHT }
    : { color: '#f4f6f9', symbolColor: '#1c2742', height: TOP_BAR_HEIGHT };
}

/**
 * Where macOS's traffic lights sit, in window pixels from its top-left corner. Electron's window controls overlay keeps
 * the same margin past the last button, so the title bar area starts `x` past where the buttons end (#3384).
 */
export const TRAFFIC_LIGHTS = { x: 16, y: 17 } as const;

/**
 * The BrowserWindow options that give a platform its chrome. macOS turns on the window controls overlay as well, so the
 * editor can read where the traffic lights end: their size changes between macOS versions (#3384).
 */
export function windowChromeOptions(platform: string, scheme: 'light' | 'dark') {
  switch (windowChrome(platform).titleBar) {
    case 'inset':
      return { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { ...TRAFFIC_LIGHTS }, titleBarOverlay: true };
    case 'overlay':
      return { titleBarStyle: 'hidden' as const, titleBarOverlay: titleBarOverlay(scheme) };
    default:
      return { titleBarStyle: 'default' as const };
  }
}

/** Whether a key press opens the application menu (main asks the menu button to: menu:open): F10 alone, as it opens a menu bar, on a platform with the menu button. */
export function opensMenuKey(
  platform: string,
  k: { key: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean; isAutoRepeat?: boolean }
): boolean {
  return windowChrome(platform).menuButton && k.key === 'F10' && !k.meta && !k.ctrl && !k.shift && !k.alt && !k.isAutoRepeat;
}

/** A point the editor sent (CSS pixels in its page) as the window's own pixels for Menu.popup, inside the window; null when it is not a point. */
export function popupPoint(at: unknown, zoom: number, content: { width: number; height: number }): { x: number; y: number } | null {
  if (!at || typeof at !== 'object') return null;
  const { x, y } = at as { x?: unknown; y?: unknown };
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const clamp = (v: number, max: number) => Math.max(0, Math.min(Math.max(0, Math.floor(max) - 1), Math.round(v * z)));
  return { x: clamp(x, content.width), y: clamp(y, content.height) };
}
