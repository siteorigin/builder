import type { PaletteScheme } from '@shared/color-scheme';

/**
 * How many page checks run at once. Each loads its page in its own window, so loads and the preview server's work
 * overlap; past a few they only compete for the editor's and the server's time.
 */
export const MEASURE_AT_ONCE = 3;

/**
 * How a measuring frame's name (its bridge's session) starts. The frame keeps its name through a reload, so its page's
 * bridge knows from its first moment that it does not speak for the canvas (see `measuring` in runtime/bridge/state.js).
 */
export const MEASURING_SESSION_PREFIX = 'so-measure-';

/**
 * How the name of a Design Variations artboard's frame starts (#5408): a measuring frame whose bridge also hands a
 * trackpad's pinch or a Ctrl/Cmd+wheel over its page to the stage, to zoom it, rather than letting it scroll the page
 * (see `onBoard` in runtime/bridge/state.js).
 */
export const BOARD_SESSION_PREFIX = `${MEASURING_SESSION_PREFIX}board-`;

/**
 * How the name of the writer's page view starts (Live writing, #5505): a measuring frame the author works in, whose
 * bridge asks the editor before it reloads, as the canvas's does (see `asksToReload` in runtime/bridge/state.js).
 */
export const LIVE_SESSION_PREFIX = `${MEASURING_SESSION_PREFIX}live-`;

/**
 * The inspection window never shows or takes focus. Let the preview fill its viewport there,
 * with no transparency or obstruction. Chromium can otherwise draw a cross-origin frame just
 * once a second (or never if outside the window, #976), delaying every layout measurement.
 *
 * `scheme`: on a site with a dark palette, the palette the page shows. The frame's own color scheme is what the page's
 * prefers-color-scheme reads, as on the canvas (PageFrames.tsx), whatever this computer's setting.
 */
export function measuringFrameStyle(width: number, scheme?: PaletteScheme): Record<string, string> {
  return {
    position: 'fixed',
    left: '0',
    top: '0',
    width: `${width}px`,
    height: '900px',
    border: '0',
    pointerEvents: 'none',
    ...(scheme ? { colorScheme: scheme } : {})
  };
}

/**
 * The palette a measurement shows (#2001): the one asked for; else none to choose on a site with one palette, or the
 * one the canvas previews, or, while the canvas follows the device, the device's (`deviceDark`). One asked for is
 * kept whatever this editor knows of the palettes yet, so a check is never filed under the other one.
 */
export function measuringScheme(
  requested: unknown,
  darkPalette: boolean,
  preview: 'system' | PaletteScheme,
  deviceDark: boolean
): PaletteScheme | undefined {
  if (requested === 'light' || requested === 'dark') return requested;
  if (!darkPalette) return undefined;
  return preview === 'light' || preview === 'dark' ? preview : deviceDark ? 'dark' : 'light';
}

/**
 * A report as the AI is given it, saying the palette it was measured in (`scheme`): the one the page itself read
 * (the bridge's `colorScheme`) must be the one asked for, or the check measured colours it was not about and could not
 * run. Without a palette to choose, it says none.
 */
export function withMeasuredScheme(report: unknown, scheme: PaletteScheme | undefined): unknown {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return report;
  // A check that could not run still names the palette it was for, so it is never filed under the other one.
  if ((report as { error?: unknown }).error) return scheme ? { ...report, scheme } : report;
  const { colorScheme, ...rest } = report as Record<string, unknown>;
  if (!scheme) return rest;
  if (colorScheme !== scheme) return { error: `The preview did not show the page in its ${scheme} colors.`, scheme };
  return { ...rest, scheme };
}
