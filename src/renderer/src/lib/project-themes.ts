/**
 * The themes a picker offers for a new project (#4991): those installed, and while the theme catalogue is fresh, those it
 * offers, with what to say when it can't be reached (projectThemeChoices, catalogue-project.ts). New project's gallery
 * (#4988) and Site styles' theme picker (#4992) show them, and make the project with createFromCatalogue.
 *
 * Opened on a catalogue that isn't fresh (the app's first check waits a while after launch, or the last one failed), it
 * checks it at once; `retry` is the picker's Try again. Installed themes can be chosen meanwhile.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listThemes } from '@catalogue/index';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { api, useStore } from '../store';
import { projectThemeChoices, type ProjectThemeChoices } from './catalogue-project';

/** The themes to offer, or null until the catalogue has been read, and a way to check it again. */
export function useProjectThemes(): { themes: ProjectThemeChoices | null; retry: () => void } {
  // The installed themes change with an install or a removal: the choices are worked out again.
  const packs = useStore((s) => s.packs);
  const [view, setView] = useState<ThemeCatalogueView | null>(null);
  const [checking, setChecking] = useState(false);
  const live = useRef(true);
  const check = useCallback(() => {
    setChecking(true);
    void Promise.resolve()
      .then(() => api.app.checkThemeCatalogue())
      .then(
        (v) => live.current && setView(v),
        () => undefined
      )
      .finally(() => live.current && setChecking(false));
  }, []);
  useEffect(() => {
    live.current = true;
    // A change heard while the first read was on its way is newer than that read's answer.
    let heard = false;
    const off = api.on('theme-catalog:changed', (v) => {
      heard = true;
      setView(v);
    });
    void Promise.resolve()
      .then(() => api.app.themeCatalogue())
      .then(
        (v) => {
          if (!live.current) return;
          if (!heard) setView(v);
          if (v.state !== 'fresh' && v.canCheck) check();
        },
        () => undefined
      );
    return () => {
      live.current = false;
      off();
    };
  }, [check]);
  const themes = useMemo(() => (view ? projectThemeChoices(view, listThemes(), checking) : null), [view, packs, checking]); // eslint-disable-line react-hooks/exhaustive-deps
  return { themes, retry: check };
}
