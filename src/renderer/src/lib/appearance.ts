import { useMemo, useSyncExternalStore } from 'react';
import type { AppSettings, Appearance } from '@shared/api';
import { editorScheme, knownAppearance } from '@shared/appearance';
import { hasDarkPalette } from '@shared/color-scheme';
import type { StudioPalette } from '@shared/studio';
import { api, useStore } from '../store';

/**
 * Keep the editor drawn in its Appearance: when Settings saves a new one (from the dialog or through the API), and,
 * on System, when this computer's setting changes. The preload marks the first paint; this takes over from it. The
 * website preview never follows it (see the iframe rule in styles.css).
 */
/** Draws the editor in a saved Appearance at once; set while followAppearance runs. */
let show: ((a: Appearance) => void) | null = null;
/** How many Appearance events main has sent: one for each change it saved, in order. */
let heard = 0;

export function followAppearance(): () => void {
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  let chosen: Appearance | null = null;
  // Until the saved Appearance is known, the preload's mark stands.
  const apply = () => {
    if (chosen) document.documentElement.dataset.appearance = editorScheme(chosen, system.matches);
  };
  const choose = (a: Appearance) => {
    chosen = knownAppearance(a);
    apply();
  };
  show = choose;
  const off = api.on('appearance', (a: Appearance) => {
    heard += 1;
    choose(a);
  });
  system.addEventListener('change', apply);
  // The saved Appearance, unless Settings has already said a newer one.
  void api.app
    .getSettings()
    .then((s) => chosen ?? choose(s.appearance))
    .catch(() => undefined);
  return () => {
    if (show === choose) show = null;
    off();
    system.removeEventListener('change', apply);
  };
}

/** The scheme the editor is drawn in right now, from its root's mark (the preload's, then followAppearance's). */
const drawnScheme = (): 'light' | 'dark' => (document.documentElement.dataset.appearance === 'dark' ? 'dark' : 'light');
const watchDrawnScheme = (changed: () => void) => {
  const watch = new MutationObserver(changed);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-appearance'] });
  return () => watch.disconnect();
};
/** The scheme the editor is drawn in, kept current: System resolved to this computer's setting, as it changes too. */
export const useEditorScheme = () => useSyncExternalStore(watchDrawnScheme, drawnScheme);

/**
 * Whether this computer asks for dark, kept current: the setting a website previewed on System follows, whatever
 * Appearance the editor is drawn in (Electron itself always follows this computer).
 */
const deviceQuery = () => window.matchMedia('(prefers-color-scheme: dark)');
const deviceDark = () => deviceQuery().matches;
const watchDeviceScheme = (changed: () => void) => {
  const query = deviceQuery();
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
};
export const useDeviceDark = () => useSyncExternalStore(watchDeviceScheme, deviceDark);

/**
 * The palette the canvas shows the website in, kept current: the author's choice in the toolbar, and the scheme the
 * frame reads with it (the author's Light or Dark on a site with a dark palette, else this computer's setting, as the
 * frame's own color scheme says, Canvas.tsx). Component Studio shows surroundings taken from a page only in the
 * palette they were taken in (#4533).
 */
export function useCanvasPalette(): StudioPalette {
  const choice = useStore((s) => s.previewScheme);
  const dual = useStore((s) => hasDarkPalette(s.snapshot?.state.tokens));
  const dark = useDeviceDark();
  return useMemo(() => ({ choice, scheme: choice !== 'system' && dual ? choice : dark ? 'dark' : 'light' }), [choice, dual, dark]);
}

let switching = false;
/**
 * Saves the scheme the editor is not drawn in as its Appearance (Light or Dark, never System). Main tells the editor
 * only when the saved Appearance changed, so an event merged into another save's, or late, could leave it drawn in
 * the old one: when no event has come by the time the save answers, the editor is drawn in what the answer saved.
 * Its answer and the events travel separately, so once an event has come it is newer than the answer, and stands. One switch at a time, for the
 * whole editor: a second press before the first has answered would see the old scheme and save the same one again.
 * Resolves to the saved settings, or null when a switch was already on its way.
 */
export async function switchScheme(): Promise<AppSettings | null> {
  if (switching) return null;
  switching = true;
  try {
    const since = heard;
    const saved = await api.app.setSettings({ appearance: drawnScheme() === 'dark' ? 'light' : 'dark' });
    if (heard === since) show?.(saved.appearance);
    return saved;
  } finally {
    switching = false;
  }
}
