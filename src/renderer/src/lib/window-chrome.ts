import { useSyncExternalStore } from 'react';
import { TRAFFIC_LIGHTS, windowChrome } from '@shared/window-chrome';
import { MAC_TRAFFIC_LIGHTS_END, captionButtonsWidth, toolbarChromeFor, trafficLightsEnd } from './layout';
import type { OverlayLike, ToolbarChrome } from './layout';
import { api } from '../store';

/**
 * The room the window's own chrome takes from the top of every screen (#1355), for the toolbar's tiers and, as CSS
 * variables on the root (`--chrome-start`, `--chrome-end`, with `data-chrome` naming the kind), for every screen's top
 * bar: the menu button at the start off macOS, and Windows's caption buttons at the end, measured from the window
 * controls overlay as the window reports it (zoom, scaling and full screen included). On macOS `--chrome-start` is
 * where the traffic lights end, read from the same overlay (#3384), since their size changes between macOS versions.
 */

/** The window controls overlay, where the window has one. */
const overlay = (): OverlayLike | null => ((navigator as Navigator & { windowControlsOverlay?: OverlayLike }).windowControlsOverlay ?? null);

/** The window's zoom factor, where the preload gives it (1 otherwise). */
function zoom(): number {
  const get: unknown = (api as { zoomFactor?: unknown }).zoomFactor;
  const z: unknown = typeof get === 'function' ? get() : 1;
  return typeof z === 'number' && Number.isFinite(z) && z > 0 ? z : 1;
}

/**
 * Where macOS's traffic lights end, in CSS pixels: the last the overlay reported, so the bar holds still through full
 * screen (which hides the overlay); their usual place until it first does.
 */
let lightsEnd = MAC_TRAFFIC_LIGHTS_END;

/** The chrome's room as the window has it now. */
function read(): ToolbarChrome {
  const platform = api.platform;
  const titleBar = windowChrome(platform).titleBar;
  if (titleBar === 'inset') {
    lightsEnd = trafficLightsEnd(overlay(), TRAFFIC_LIGHTS.x, zoom()) ?? lightsEnd;
    return toolbarChromeFor(platform, 0, lightsEnd);
  }
  return toolbarChromeFor(platform, titleBar === 'overlay' ? captionButtonsWidth(overlay(), window.innerWidth) : 0);
}

let current: ToolbarChrome | null = null;
const listeners = new Set<() => void>();

/** Mark the root with the chrome's kind and room, for every screen's top bar (CSS). */
function mark(chrome: ToolbarChrome) {
  const root = document.documentElement;
  const { titleBar, menuButton } = windowChrome(api.platform);
  root.dataset.chrome = titleBar;
  if (titleBar === 'inset') root.style.setProperty('--chrome-start', `${lightsEnd}px`);
  if (!menuButton) return;
  root.style.setProperty('--chrome-start', `${chrome.start}px`);
  root.style.setProperty('--chrome-end', `${chrome.end}px`);
}

function measure() {
  const next = read();
  mark(next);
  if (current && next.start === current.start && next.end === current.end && next.fullStart === current.fullStart) return;
  current = next;
  for (const l of listeners) l();
}

/** Window listeners, held while anything follows the chrome: as the window resizes, zooms and goes full screen. */
let stop: (() => void) | null = null;
function follow() {
  measure();
  const o = windowChrome(api.platform).titleBar === 'system' ? null : overlay();
  window.addEventListener('resize', measure);
  o?.addEventListener('geometrychange', measure);
  stop = () => {
    window.removeEventListener('resize', measure);
    o?.removeEventListener('geometrychange', measure);
    stop = null;
  };
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  if (!stop) follow();
  return () => {
    listeners.delete(l);
    if (!listeners.size) stop?.();
  };
};

const snapshot = () => (current ??= read());

/** The room the window's chrome takes from the toolbar now, kept up to date while the caller is mounted. */
export const useToolbarChrome = (): ToolbarChrome => useSyncExternalStore(subscribe, snapshot, snapshot);

/** Mark the root before the first paint, so no screen draws its top bar under the chrome first. */
export const markWindowChrome = () => mark(snapshot());
