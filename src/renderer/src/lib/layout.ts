// How the editor's width is shared between the rail, the left panel, the canvas and the right dock, and how
// much of the toolbar shows. Pure and DOM-free, so the unit tests compile it with the main process code.

import { VIEWPORT_PRESETS } from "@shared/styles";
import {
  CAPTION_BUTTONS_WIDTH,
  MENU_BUTTON_ROOM,
  windowChrome,
} from "@shared/window-chrome";

/** The sidebar, the right panel (the dock: Inspector, Site styles, Project) and the AI column at the window's right edge. */
export type PanelSide = "left" | "right" | "ai";
/** A side of the preview frame, whose handles resize it. */
export type FrameSide = "left" | "right";

/** An icon rail: the left rail at the window's left edge, and the right rail (#2965) at its right edge. */
export const RAIL_WIDTH = 48;
/** Both rails, which always show: the room they take is never the panels' or the canvas's. */
export const RAILS_WIDTH = 2 * RAIL_WIDTH;
/** The panels leave the canvas at least this much. At the 1100px minimum window both panels still fit, the sidebar
 *  giving way a little, and the desktop preview at Fit is 384px wide (30%). */
export const CANVAS_MIN = 440;
export const PANEL_LIMITS: Record<PanelSide, { min: number; max: number }> = {
  left: { min: 200, max: 420 },
  right: { min: 300, max: 560 },
  ai: { min: 300, max: 560 },
};
export const PANEL_DEFAULTS: Record<PanelSide, number> = {
  left: 260,
  right: 320,
  ai: 360,
};

/** At high View zoom, show one panel at a time once both panels at their minimum widths would leave the canvas less than CANVAS_MIN (#2153). */
export const compactSidePanels = (width: number): boolean =>
  Math.floor(width) <
  RAILS_WIDTH + PANEL_LIMITS.left.min + PANEL_LIMITS.right.min + CANVAS_MIN;

/** The canvas the window must still leave beside the sidebar, the right panel and the AI column, all at their default widths, for AI to show beside the right panel (#2964): a 1280px desktop page shows at about 50% in it at Fit. */
export const CANVAS_BESIDE_BOTH = 692;
/** The narrowest window that shows AI beside the right panel: 1728px. */
export const AI_BESIDE_DOCK_MIN =
  RAILS_WIDTH +
  PANEL_DEFAULTS.left +
  PANEL_DEFAULTS.right +
  PANEL_DEFAULTS.ai +
  CANVAS_BESIDE_BOTH;

/**
 * Whether the AI column and the right panel can show side by side (#2895, #2964): the window keeps a readable canvas
 * beside the sidebar and both at their default widths. Decided by the window's width alone, so showing or hiding the
 * sidebar, or dragging a panel's edge, never moves a right-side panel. A 1728px window shows both; 1600px and under show
 * one at a time.
 */
export const aiBesideDock = (width: number): boolean =>
  Math.floor(width) >= AI_BESIDE_DOCK_MIN;

/** The Insert panel's own width (its scrollbar included) at or under which it lays out narrow: one column of tiles, icons for its actions. */
export const INSERT_NARROW_MAX = 232;
/**
 * Whether the Insert panel lays out narrow at `width`. A panel with no width at all is hidden (another sidebar tab
 * shows): it keeps the layout it had (`was`), since it has none of its own until it shows again.
 */
export const narrowLayout = (width: number, was: boolean) =>
  width > 0 ? width <= INSERT_NARROW_MAX : was;

/** Each panel's preferred width, or null while it is closed. The AI column is closed when left out. */
export type PanelPrefs = { left: number | null; right: number | null; ai?: number | null };
/** The width each panel is drawn at; 0 while it is closed. */
export type PanelWidths = Record<PanelSide, number>;

/**
 * The order the panels give way in when the window is short of room: the sidebar first (the Pages and Layers lists
 * already work at 200px), then the AI column, whose conversation reflows, then the right panel, whose Inspector and
 * Site styles are where editing happens.
 */
const GIVE_WAY: readonly PanelSide[] = ["left", "ai", "right"];

export const clampPanel = (side: PanelSide, w: number) =>
  Math.round(
    Math.max(PANEL_LIMITS[side].min, Math.min(PANEL_LIMITS[side].max, w)),
  );

/** A saved panel width, kept within the panel's limits; the default when it is missing or not a number. */
export const restorePanelWidth = (side: PanelSide, saved: unknown) =>
  typeof saved === "number" && Number.isFinite(saved)
    ? clampPanel(side, saved)
    : PANEL_DEFAULTS[side];

const preferred = (prefs: PanelPrefs, side: PanelSide): number | null =>
  prefs[side] ?? null;

/**
 * The widths the open panels are drawn at in a window `windowWidth` wide. Each keeps its preferred width
 * while the canvas still gets CANVAS_MIN. Past that the panels give way in GIVE_WAY's order, each down to its
 * minimum. Preferences are not changed, so a wider window gives the room back. Below the panels' combined minimums
 * the canvas takes what is left.
 */
export function fitPanels(windowWidth: number, prefs: PanelPrefs): PanelWidths {
  const budget = Math.floor(windowWidth) - RAILS_WIDTH - CANVAS_MIN;
  const widths: PanelWidths = { left: 0, right: 0, ai: 0 };
  for (const side of GIVE_WAY) {
    const p = preferred(prefs, side);
    if (p !== null) widths[side] = clampPanel(side, p);
  }
  let over = widths.left + widths.right + widths.ai - budget;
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
export function panelMax(
  side: PanelSide,
  windowWidth: number,
  prefs: PanelPrefs,
): number {
  const fitted = fitPanels(windowWidth, prefs);
  const at = GIVE_WAY.indexOf(side);
  let others = 0;
  GIVE_WAY.forEach((o, i) => {
    if (o === side || preferred(prefs, o) === null) return;
    others += i < at ? PANEL_LIMITS[o].min : fitted[o];
  });
  const room = Math.floor(windowWidth) - RAILS_WIDTH - CANVAS_MIN - others;
  return Math.max(
    PANEL_LIMITS[side].min,
    Math.min(PANEL_LIMITS[side].max, room),
  );
}

/** A splitter's new width for `side`: the requested width, kept within the panel's limits and its room. */
export function resizePanel(
  side: PanelSide,
  requested: number,
  windowWidth: number,
  prefs: PanelPrefs,
): number {
  return Math.round(
    Math.max(
      PANEL_LIMITS[side].min,
      Math.min(panelMax(side, windowWidth, prefs), requested),
    ),
  );
}

/**
 * How much of the toolbar shows, by window width. 'full' has everything. 'compact' drops the Edit, Preview
 * and SEO labels (the icons keep their names), lets the project and page names shorten, and turns Leave
 * session into its icon. 'overflow' also moves Zoom and Settings into a More menu. The thresholds are for
 * macOS, whose traffic lights take 70px of the toolbar. Elsewhere the window's own chrome takes other room
 * (ToolbarChrome): the menu button at the start, and on Windows the caption buttons at the end (#1355). The
 * full toolbar needs about 1325px on macOS, with a project and a page name of about 20 characters each in full, Preview
 * colors for a website with a dark palette and no panel buttons: the rails show and hide the panels (#2966).
 *
 * A live session widens the toolbar's end (#1342): a host's Share pill says how long is left, who is in and
 * who waits (about 1440px in all), and a guest has Notes, the session pill ("Collaborator · 2h 00m left") and
 * Leave session in place of Share and Export (about 1480px; a guest has no SEO view), so each gets the full
 * toolbar only once that fits. On macOS the compact toolbar fits the author's own and a guest's at the 1100px
 * minimum, with the names shortened. A host's needs about 1105px, so it moves Zoom and Settings into More below 1120px.
 */
export type ToolbarTier = "full" | "compact" | "overflow";
/** Whose toolbar it is: the author's own project, a project the author is hosting a live session of, or another computer's session this app is a guest in. */
export type ToolbarSession = "local" | "hosting" | "guest";
/** The widths the full and compact toolbars need on macOS. */
export const TOOLBAR_FULL_MIN: Readonly<Record<ToolbarSession, number>> = {
  local: 1324,
  hosting: 1440,
  guest: 1480,
};
export const TOOLBAR_COMPACT_MIN: Readonly<Record<ToolbarSession, number>> = {
  local: 1080,
  hosting: 1120,
  guest: 1080,
};
/**
 * The room the full toolbar needs beyond TOOLBAR_FULL_MIN to say the live site's state in words (#2649); with less, and
 * in the narrower tiers, the state is its icon, with the words on hover.
 */
export const TOOLBAR_PUBLISH_STATE_ROOM = 56;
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
export const MAC_TOOLBAR_CHROME: ToolbarChrome = {
  start: MAC_TRAFFIC_LIGHTS,
  end: 0,
  fullStart: MAC_FULL_START_EXTRA,
};

export function toolbarTier(
  windowWidth: number,
  chrome: ToolbarChrome,
  session: ToolbarSession = "local",
): ToolbarTier {
  if (
    windowWidth - chrome.fullStart - chrome.end >=
    TOOLBAR_FULL_MIN[session] - MAC_FULL_START_EXTRA
  )
    return "full";
  return windowWidth - chrome.start - chrome.end >=
    TOOLBAR_COMPACT_MIN[session] - MAC_TRAFFIC_LIGHTS
    ? "compact"
    : "overflow";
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
export function captionButtonsWidth(
  o: OverlayLike | null,
  windowWidth: number,
): number {
  if (!o) return CAPTION_BUTTONS_WIDTH;
  if (!o.visible) return 0;
  const r = o.getTitlebarAreaRect();
  if (!(r.width > 0)) return CAPTION_BUTTONS_WIDTH;
  return Math.max(0, Math.ceil(windowWidth - (r.x + r.width)));
}

/** The toolbar's chrome on a platform, with the caption buttons this wide (Windows). */
export function toolbarChromeFor(
  platform: string,
  captions: number,
): ToolbarChrome {
  const chrome = windowChrome(platform);
  if (!chrome.menuButton) return MAC_TOOLBAR_CHROME;
  return {
    start: MENU_BUTTON_ROOM,
    end: chrome.titleBar === "overlay" ? captions : 0,
    fullStart: MENU_BUTTON_ROOM,
  };
}

/** The widths the preview can be set to, by the width field and the frame's resize handles alike. */
export const VIEWPORT_LIMITS = { min: 240, max: 2560 };
export const DEFAULT_VIEWPORT: number = VIEWPORT_PRESETS.desktop;
/** The zoom levels the Zoom menu offers besides Fit. */
export const ZOOM_LEVELS = [0.5, 0.75, 1, 1.25] as const;
export type Zoom = number | "fit";

export const clampViewport = (w: number) =>
  Math.round(Math.max(VIEWPORT_LIMITS.min, Math.min(VIEWPORT_LIMITS.max, w)));

/** A saved preview width: a whole number within the limits, or the default when it is anything else. */
export const restoreViewport = (saved: unknown) =>
  typeof saved === "number" &&
  Number.isInteger(saved) &&
  saved >= VIEWPORT_LIMITS.min &&
  saved <= VIEWPORT_LIMITS.max
    ? saved
    : DEFAULT_VIEWPORT;

/** A saved zoom: Fit or one of the menu's levels; Fit when it is anything else (the canvas divides by it). */
export const restoreZoom = (saved: unknown): Zoom =>
  typeof saved === "number" &&
  (ZOOM_LEVELS as readonly number[]).includes(saved)
    ? saved
    : "fit";

/** An arrow key on a frame handle changes the preview width this much, the step of the panel splitters. */
export const FRAME_KEY_STEP = 16;

/**
 * The preview width after an arrow key on one of the frame's resize handles: moving the right handle right
 * widens the frame and moving the left handle right narrows it, as dragging them does. Null for any other key,
 * and when the width is already at the limit the key pushes against.
 */
export function frameKeyResize(
  side: FrameSide,
  key: string,
  width: number,
): number | null {
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  const outward = (key === "ArrowRight") === (side === "right") ? 1 : -1;
  const next = clampViewport(width + FRAME_KEY_STEP * outward);
  return next === width ? null : next;
}
