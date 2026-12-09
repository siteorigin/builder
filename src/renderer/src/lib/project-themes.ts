/**
 * The themes a picker offers for a new project (#4991): those installed, and while the theme catalogue is fresh, those it
 * offers, with what to say when it can't be reached (projectThemeChoices, catalogue-project.ts). New project's gallery
 * (#4988) and Site styles' theme picker (#4992) show them, and make the project with createFromCatalogue.
 *
 * Opened, it checks the catalogue at once: a connection lost since the last check shows as offline before a theme to
 * download is chosen, and the app's own first check waits a while after launch. Until the check answers, only the
 * installed themes can be chosen. `retry` is the picker's Try again.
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
  // Checks under way: one Try again pressed while another check runs keeps it checking until both have answered.
  const [checks, setChecks] = useState(0);
  // Counts the views the catalogue has sent: an answer to a read or a check asked for before the latest is older than it.
  const heard = useRef(0);
  const check = useCallback(() => {
    const asked = heard.current;
    setChecks((n) => n + 1);
    void Promise.resolve()
      .then(() => api.app.checkThemeCatalogue())
      .then(
        (v) => heard.current === asked && setView(v),
        () => undefined
      )
      .finally(() => setChecks((n) => n - 1));
  }, []);
  useEffect(() => {
    let gone = false;
    const off = api.on('theme-catalog:changed', (v) => {
      heard.current++;
      setView(v);
    });
    const asked = heard.current;
    void Promise.resolve()
      .then(() => api.app.themeCatalogue())
      .then(
        (v) => {
          if (gone) return;
          if (heard.current === asked) setView(v);
          if (v.canCheck) check();
        },
        (e: unknown) => {
          // The installed themes are offered all the same, with Try again.
          if (gone || heard.current !== asked) return;
          const reason = `The theme catalog could not be read: ${e instanceof Error ? e.message : String(e)}`;
          setView({ state: 'unavailable', reason, index: null, themes: [], canCheck: true });
        }
      );
    return () => {
      gone = true;
      off();
    };
  }, [check]);
  const checking = checks > 0;
  const themes = useMemo(() => (view ? projectThemeChoices(view, listThemes(), checking) : null), [view, packs, checking]); // eslint-disable-line react-hooks/exhaustive-deps
  return { themes, retry: check };
}
