// How the editor's width is shared between the rails, the sidebar, the canvas and the right side, and how
// much of the toolbar shows. Pure and DOM-free, so the unit tests compile it with the main process code.

import { VIEWPORT_PRESETS } from '@shared/styles';
import { CAPTION_BUTTONS_WIDTH, DEFAULT_WINDOW, MENU_BUTTON_ROOM, windowChrome } from '@shared/window-chrome';

/**
 * The sidebar, and the right side at the window's right edge: the AI, the Inspector or Site styles, one at a time (#3008),
 * all at the right side's one width (#3021).
 */
export type PanelSide = 'left' | 'right';
/** A side of the preview frame, whose handles resize it. */
export type FrameSide = 'left' | 'right';

/** An icon rail: the left rail at the window's left edge, and the right rail (#2965) at its right edge. */
export const RAIL_WIDTH = 48;
/** Both rails, which always show: the room they take is never the panels' or the canvas's. */
export const RAILS_WIDTH = 2 * RAIL_WIDTH;
/** The panels leave the canvas at least this much. At the 1100px minimum window both panels still fit, the sidebar
 *  giving way a little, and the desktop preview at Fit is 384px wide (30%). */
export const CANVAS_MIN = 440;

/**
 * Room for the page and its margins inside the canvas, excluding any scrollbars. At fractional display scaling
 * or interface zoom, clientWidth and clientHeight can round up past the space laid out. Even a fraction too tall
 * brings both scrollbars back on Windows. Fit then alternates between the two sizes on every resize observation.
 */
export function canvasClientSize(
  bounds: { width: number; height: number },
  el: { offsetWidth: number; offsetHeight: number; clientWidth: number; clientHeight: number }
): { w: number; h: number } {
  return {
    w: Math.floor(bounds.width - Math.max(0, el.offsetWidth - el.clientWidth)),
    h: Math.floor(bounds.height - Math.max(0, el.offsetHeight - el.clientHeight))
  };
}

/**
 * The canvas the panels give way to before anything else does: a page at a readable scale on a laptop. Short of it,
 * a sidebar at its default width narrows (down to its minimum, where its lists still work), then a right side at its
 * default; only past that do both give way to CANVAS_MIN. At 1180px the canvas is 584px rather than 504. A width the
 * author set by hand is theirs: it gives way only to CANVAS_MIN, so a panel can still be dragged wider on a laptop.
 */
export const CANVAS_COMFORT = 640;
export const PANEL_LIMITS: Record<PanelSide, { min: number; max: number }> = {
  left: { min: 200, max: 420 },
  right: { min: 300, max: 560 }
};
export const PANEL_DEFAULTS: Record<PanelSide, number> = {
  left: 260,
  right: 320
};

/** The pasteboard's padding either side of the page (Canvas), which Fit leaves out of the page's width. */
const PASTEBOARD_PADDING = 56;

/**
 * The most a platform's frame takes from the width of the window the app opens at (a window manager's borders on Linux,
 * where the window's size counts them): that window keeps both panels however its page is framed.
 */
const WINDOW_FRAME_ALLOWANCE = 16;

/** What a project opens with that decides whether its right panel waits (dockWaitsAtOpening): its restored layout. */
export interface OpeningLayout {
  leftWidth: number;
  rightWidth: number;
  viewport: number;
  zoom: Zoom;
}

/**
 * Whether a project opens with the right panel waiting for the first pick on the canvas (#3765): in a window narrower
 * than the one the app first opens at (a laptop's: 1280, 1366 or 1440px; under 1464px, its frame allowed for), where the preview
 * at Fit would be scaled down beside both panels (to 46% at 1280px at the defaults), the page gets the right panel's
 * room and the sidebar shows alone until an element is picked. The window the app opens at, and any wider, opens with
 * both, and so does a preview both panels leave whole (a phone's width) or at a zoom of the author's own.
 */
export function dockWaitsAtOpening(windowWidth: number, l: OpeningLayout): boolean {
  const width = Math.floor(windowWidth);
  if (width >= DEFAULT_WINDOW.width - WINDOW_FRAME_ALLOWANCE || l.zoom !== 'fit') return false;
  const fitted = fitPanels(width, { left: l.leftWidth, right: l.rightWidth });
  return width - RAILS_WIDTH - fitted.left - fitted.right - PASTEBOARD_PADDING < l.viewport;
}

/** At high View zoom, show one panel at a time once both panels at their minimum widths would leave the canvas less than CANVAS_MIN (#2153). */
export const compactSidePanels = (width: number): boolean =>
  Math.floor(width) < RAILS_WIDTH + PANEL_LIMITS.left.min + PANEL_LIMITS.right.min + CANVAS_MIN;

/** The Insert panel's own width (its scrollbar included) at or under which it lays out narrow: one column of tiles, icons for its actions. */
export const INSERT_NARROW_MAX = 232;
/**
 * Whether the Insert panel lays out narrow at `width`. A panel with no width at all is hidden (another sidebar tab
 * shows): it keeps the layout it had (`was`), since it has none of its own until it shows again.
 */
export const narrowLayout = (width: number, was: boolean) => (width > 0 ? width <= INSERT_NARROW_MAX : was);
/**
 * The Insert panel's own width at or over which it lays out wide: the column layouts' pictures go three to a row, each
 * about as wide as two to a row are at the sidebar's usual width (#6831).
 */
export const INSERT_WIDE_MIN = 368;
/** Whether the Insert panel lays out wide at `width`; hidden (no width), it keeps the layout it had, as narrowLayout does. */
export const wideLayout = (width: number, was: boolean) => (width > 0 ? width >= INSERT_WIDE_MIN : was);

/** Each side's preferred width, or null while it is closed. */
export type PanelPrefs = { left: number | null; right: number | null };
/** The width each panel is drawn at; 0 while it is closed. */
export type PanelWidths = Record<PanelSide, number>;

/**
 * The order the panels give way in when the window is short of room: the sidebar first (the Pages and Layers lists
 * already work at 200px), then the right side, the same way whichever of its sections shows.
 */
const GIVE_WAY: readonly PanelSide[] = ['left', 'right'];

export const clampPanel = (side: PanelSide, w: number) => Math.round(Math.max(PANEL_LIMITS[side].min, Math.min(PANEL_LIMITS[side].max, w)));

/** A saved panel width, kept within the panel's limits; the default when it is missing or not a number. */
export const restorePanelWidth = (side: PanelSide, saved: unknown) =>
  typeof saved === 'number' && Number.isFinite(saved) ? clampPanel(side, saved) : PANEL_DEFAULTS[side];

const preferred = (prefs: PanelPrefs, side: PanelSide): number | null => prefs[side];

/**
 * The widths the open panels are drawn at in a window `windowWidth` wide. A panel at its default width keeps it while
 * the canvas gets CANVAS_COMFORT, and narrows to its minimum (the sidebar first) before the canvas goes below it; a width
 * set by hand is kept while the canvas still gets CANVAS_MIN. Past that the panels give way in GIVE_WAY's order, each down to its
 * minimum. Preferences are not changed, so a wider window gives the room back. Below the panels' combined minimums
 * the canvas takes what is left.
 */
export function fitPanels(windowWidth: number, prefs: PanelPrefs): PanelWidths {
  const widths: PanelWidths = { left: 0, right: 0 };
  for (const side of GIVE_WAY) {
    const p = preferred(prefs, side);
    if (p !== null) widths[side] = clampPanel(side, p);
  }
  // First the panels still at their default widths, the sidebar then the right side, for a comfortable canvas.
  const comfort = Math.floor(windowWidth) - RAILS_WIDTH - CANVAS_COMFORT;
  for (const side of GIVE_WAY) {
    if (prefs[side] !== PANEL_DEFAULTS[side] || widths.left + widths.right <= comfort) continue;
    widths[side] -= Math.min(widths.left + widths.right - comfort, widths[side] - PANEL_LIMITS[side].min);
  }
  const budget = Math.floor(windowWidth) - RAILS_WIDTH - CANVAS_MIN;
  let over = widths.left + widths.right - budget;
  for (const side of GIVE_WAY) {
    if (over <= 0) break;
    if (!widths[side]) continue;
    const give = Math.min(over, widths[side] - PANEL_LIMITS[side].min);
    widths[side] -= give;
    over -= give;
  }
  return widths;
}

/**
 * The widest a splitter can make `side`, by the same priority as fitPanels: a panel may take the ones that give way
 * before it down to their minimums (they give way as they would in a smaller window, and get their room back when it
 * narrows); it only gets the room the ones after it leave.
 */
export function panelMax(side: PanelSide, windowWidth: number, prefs: PanelPrefs): number {
  const fitted = fitPanels(windowWidth, prefs);
  const at = GIVE_WAY.indexOf(side);
  let others = 0;
  GIVE_WAY.forEach((o, i) => {
    if (o === side || preferred(prefs, o) === null) return;
    others += i < at ? PANEL_LIMITS[o].min : fitted[o];
  });
  const room = Math.floor(windowWidth) - RAILS_WIDTH - CANVAS_MIN - others;
  return Math.max(PANEL_LIMITS[side].min, Math.min(PANEL_LIMITS[side].max, room));
}

/** A splitter's new width for `side`: the requested width, kept within the panel's limits and its room. */
export function resizePanel(side: PanelSide, requested: number, windowWidth: number, prefs: PanelPrefs): number {
  const max = panelMax(side, windowWidth, prefs);
  const w = Math.round(Math.max(PANEL_LIMITS[side].min, Math.min(max, requested)));
  // A width set by hand is never the default itself, which gives way for a comfortable canvas (fitPanels): a drag
  // passing through it would otherwise snap the panel narrow for a frame.
  if (w === PANEL_DEFAULTS[side]) return w + 1 <= max ? w + 1 : w - 1;
  return w;
}

/**
 * How much of the toolbar shows, by window width. 'full' has everything. 'compact' drops the Edit and Preview glyphs
 * (their words stay at every width: which mode the canvas is in is the first thing the bar answers), lets the project
 * and page names shorten, and turns Leave session into its icon. 'overflow' also puts Preview colors (a site with a dark
 * palette's) into Zoom's menu, whose trigger still says the scale. The thresholds are for
 * macOS, whose traffic lights take 70px of the toolbar. Elsewhere the window's own chrome takes other room
 * (ToolbarChrome): the menu button at the start, and on Windows the caption buttons at the end (#1355). The
 * full toolbar keeps its labels down to 1160px on macOS, the project and page names shortening first (in full, names of
 * about 20 characters each need about 1325px): the mode's words outrank the full names, which their tooltips keep.
 * Preview colors shows for a website with a dark palette, and there are no panel buttons: the rails show and hide the
 * panels (#2966).
 *
 * A live session widens the toolbar's end (#1342): a host's Share pill says how long is left, who is in and
 * who waits (about 1440px in all), and a guest has Notes, the session pill ("Collaborator, 2h 00m left") and
 * Leave session in place of Share and Export (about 1480px; a guest has no SEO view), so each gets the full
 * toolbar only once that fits. On macOS the compact toolbar fits the author's own and a guest's at the 1100px
 * minimum, with the names shortened. A host's needs about 1105px, so it takes the overflow tier below 1120px.
 */
export type ToolbarTier = 'full' | 'compact' | 'overflow';
/** Whose toolbar it is: the author's own project, a project the author is hosting a live session of, or another computer's session this app is a guest in. */
export type ToolbarSession = 'local' | 'hosting' | 'guest';
/** The widths the full and compact toolbars need on macOS. */
export const TOOLBAR_FULL_MIN: Readonly<Record<ToolbarSession, number>> = {
  local: 1160,
  hosting: 1440,
  guest: 1480
};
export const TOOLBAR_COMPACT_MIN: Readonly<Record<ToolbarSession, number>> = {
  local: 1080,
  hosting: 1120,
  guest: 1080
};
/**
 * The room the full toolbar needs beyond TOOLBAR_FULL_MIN to say the live site's state in words (#2649); with less, and
 * in the narrower tiers, the state is its icon, with the words on hover. The author's own full toolbar starts where the
 * project and page names have already shortened, so its words wait until the names are whole again (1404px).
 */
export const TOOLBAR_PUBLISH_STATE_ROOM: Readonly<Record<ToolbarSession, number>> = {
  local: 244,
  hosting: 56,
  guest: 56
};
/**
 * The room the full toolbar needs beyond TOOLBAR_FULL_MIN for an idle Share to say its word; with less it is its icon,
 * with the word on hover, so the project and page names are whole before a secondary action is labelled. A live
 * session's Share always says its state.
 */
export const TOOLBAR_SHARE_LABEL_ROOM: Readonly<Record<ToolbarSession, number>> = {
  local: 174,
  hosting: 0,
  guest: 0
};
/**
 * The room the full toolbar needs beyond TOOLBAR_FULL_MIN for Notes & tasks to show its count beside its glyph (#2890)
 * and Edit and Preview their glyphs beside their words; with less, Notes & tasks keeps its glyph and a dot (the count in
 * its name and tooltip) and the mode its words alone, so a host's project and page names of about 20 characters stay
 * whole at 1440px, where the Share pill takes the end's room.
 */
export const TOOLBAR_DETAIL_ROOM: Readonly<Record<ToolbarSession, number>> = {
  local: 0,
  hosting: 48,
  guest: 0
};
/**
 * The window from which a project with no session says Notes in place of its glyph (#6809), about 24px more than the
 * glyph. It is the window's own width whatever the platform's chrome takes of it, so a 1280px laptop says it on Windows,
 * where the bar is still compact there, as it does on macOS.
 */
export const TOOLBAR_NOTES_LABEL_MIN = 1280;
/** The same in a live session: the room it needs beyond TOOLBAR_FULL_MIN, once the session's other words are in. */
export const TOOLBAR_NOTES_LABEL_ROOM: Readonly<Record<Exclude<ToolbarSession, 'local'>, number>> = {
  hosting: 80,
  guest: 24
};
/**
 * The room the full toolbar needs beyond TOOLBAR_FULL_MIN for the column grid's toggle (#4514) beside Zoom: one split
 * control 48px wide, the toggle and the chevron that opens its settings (#4895) in one tray, and a gap, after every other detail has its room, so a
 * project and a page name of about 20 characters stay whole beside it (from 1490px locally, 1590px hosting and 1634px
 * as a guest, with a dark palette's Preview colors too). With less, the grid is Zoom's menu row alone, and Zoom's
 * trigger notes it.
 */
export const TOOLBAR_GRID_ROOM: Readonly<Record<ToolbarSession, number>> = {
  local: 330,
  hosting: 150,
  guest: 154
};
/**
 * Where macOS's traffic lights end, in CSS pixels from the window's left edge, until the window reports them (#3384):
 * 16px in and 52px wide, as they were before macOS 26. The toolbar's start keeps the bar's 12px beyond them.
 */
export const MAC_TRAFFIC_LIGHTS_END = 68;
/** The traffic lights' room the tier thresholds above are written for: their end at its usual 68px, and 2px. */
export const MAC_TRAFFIC_LIGHTS = 70;
/** The part of the traffic lights' room the full toolbar pays for on macOS (the thresholds above are macOS's; elsewhere the window's chrome is counted instead, ToolbarChrome). */
export const MAC_FULL_START_EXTRA = 30;

/**
 * The room the window's own chrome takes from the toolbar, in CSS pixels: `start` at its left (the traffic lights, or
 * the menu button), `end` at its right (the caption buttons on Windows), and `fullStart`, what the start takes from
 * the full toolbar (macOS's traffic lights sit inside its wider start column, so they cost it only 30px).
 */
export interface ToolbarChrome {
  start: number;
  end: number;
  fullStart: number;
}

/**
 * The toolbar's chrome on macOS, with the traffic lights ending `lightsEnd` CSS pixels in: wider buttons (macOS 26's)
 * take their extra width from every tier, so the thresholds move with them.
 */
export function macToolbarChrome(lightsEnd: number): ToolbarChrome {
  const start = lightsEnd + MAC_TRAFFIC_LIGHTS - MAC_TRAFFIC_LIGHTS_END;
  return { start, end: 0, fullStart: MAC_FULL_START_EXTRA + start - MAC_TRAFFIC_LIGHTS };
}
export const MAC_TOOLBAR_CHROME: ToolbarChrome = macToolbarChrome(MAC_TRAFFIC_LIGHTS_END);

export function toolbarTier(windowWidth: number, chrome: ToolbarChrome, session: ToolbarSession = 'local'): ToolbarTier {
  if (windowWidth - chrome.fullStart - chrome.end >= TOOLBAR_FULL_MIN[session] - MAC_FULL_START_EXTRA) return 'full';
  return windowWidth - chrome.start - chrome.end >= TOOLBAR_COMPACT_MIN[session] - MAC_TRAFFIC_LIGHTS ? 'compact' : 'overflow';
}

/** What the chrome reads of the window controls overlay (navigator.windowControlsOverlay). */
export interface OverlayLike extends EventTarget {
  visible: boolean;
  getTitlebarAreaRect(): { x: number; width: number };
}

/**
 * The width the caption buttons take at the window's right, in CSS pixels: what the title bar area leaves of the
 * window. Hidden (full screen), they take none; before the window reports them, the usual three.
 */
export function captionButtonsWidth(o: OverlayLike | null, windowWidth: number): number {
  if (!o) return CAPTION_BUTTONS_WIDTH;
  if (!o.visible) return 0;
  const r = o.getTitlebarAreaRect();
  if (!(r.width > 0)) return CAPTION_BUTTONS_WIDTH;
  return Math.max(0, Math.ceil(windowWidth - (r.x + r.width)));
}

/**
 * Where macOS's traffic lights end, in CSS pixels, read from the window controls overlay (#3384). Electron starts the
 * title bar area `margin` window pixels (the lights' own inset) past the last button, and the page's zoom scales those
 * pixels. Null when the overlay tells nothing: there is none, it is hidden (full screen, where the lights leave the
 * bar), the window has not reported it yet, or it starts at the window's left edge (the lights at the right, in a
 * right-to-left system).
 */
export function trafficLightsEnd(o: OverlayLike | null, margin: number, zoom: number): number | null {
  if (!o || !o.visible) return null;
  const r = o.getTitlebarAreaRect();
  if (!(r.width > 0) || !(r.x > 0)) return null;
  const end = Math.ceil(r.x - margin / (zoom > 0 ? zoom : 1));
  return end > 0 ? end : null;
}

/**
 * The toolbar's chrome on a platform, with the caption buttons this wide (Windows), or the traffic lights ending this
 * far in (macOS).
 */
export function toolbarChromeFor(platform: string, captions: number, lightsEnd: number = MAC_TRAFFIC_LIGHTS_END): ToolbarChrome {
  const chrome = windowChrome(platform);
  if (!chrome.menuButton) return macToolbarChrome(lightsEnd);
  return {
    start: MENU_BUTTON_ROOM,
    end: chrome.titleBar === 'overlay' ? captions : 0,
    fullStart: MENU_BUTTON_ROOM
  };
}

/** The widths the preview can be set to, by the width field and the frame's resize handles alike. */
export const VIEWPORT_LIMITS = { min: 240, max: 2560 };
export const DEFAULT_VIEWPORT: number = VIEWPORT_PRESETS.desktop;
/** The zoom levels the Zoom menu offers besides Fit. */
export const ZOOM_LEVELS = [0.5, 0.75, 1, 1.25] as const;
export type Zoom = number | 'fit';

export const clampViewport = (w: number) => Math.round(Math.max(VIEWPORT_LIMITS.min, Math.min(VIEWPORT_LIMITS.max, w)));

/** A saved preview width: a whole number within the limits, or the default when it is anything else. */
export const restoreViewport = (saved: unknown) =>
  typeof saved === 'number' && Number.isInteger(saved) && saved >= VIEWPORT_LIMITS.min && saved <= VIEWPORT_LIMITS.max
    ? saved
    : DEFAULT_VIEWPORT;

/**
 * The level a step in (`1`) or out (`-1`) of the canvas's zoom goes to (#4198): the nearest of the menu's levels past
 * the scale it draws at now, Fit's at the percentage the toolbar shows for it (`fitScale`). Null where there is none
 * further that way, and from Fit before the canvas has measured itself, when its scale is not known yet.
 */
export function steppedZoom(zoom: Zoom, fitScale: number | null, dir: 1 | -1): number | null {
  const now = zoom === 'fit' ? (fitScale === null ? null : fitScale / 100) : zoom;
  if (now === null) return null;
  const levels: readonly number[] = ZOOM_LEVELS;
  const next = dir > 0 ? levels.find((z) => z > now) : levels.findLast((z) => z < now);
  return next ?? null;
}

/** A saved zoom: Fit or one of the menu's levels; Fit when it is anything else (the canvas divides by it). */
export const restoreZoom = (saved: unknown): Zoom =>
  typeof saved === 'number' && (ZOOM_LEVELS as readonly number[]).includes(saved) ? saved : 'fit';

/** An arrow key on a frame handle changes the preview width this much, the step of the panel splitters. */
export const FRAME_KEY_STEP = 16;

/**
 * The preview width after an arrow key on one of the frame's resize handles: moving the right handle right
 * widens the frame and moving the left handle right narrows it, as dragging them does. Null for any other key,
 * and when the width is already at the limit the key pushes against.
 */
export function frameKeyResize(side: FrameSide, key: string, width: number): number | null {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null;
  const outward = (key === 'ArrowRight') === (side === 'right') ? 1 : -1;
  const next = clampViewport(width + FRAME_KEY_STEP * outward);
  return next === width ? null : next;
}
