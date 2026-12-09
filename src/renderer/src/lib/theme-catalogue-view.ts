/**
 * The theme catalogue as the main process last verified it (#4985), for a surface that shows it: New project's and Site
 * styles' pickers (useProjectThemes, project-themes.ts) and App settings › Themes (#4989).
 *
 * Opened, it reads the view at once, without waiting for the network, then checks the catalogue: a connection lost
 * since the last check shows before anything is chosen to download, and the app's own first check waits a while after
 * launch. Each later change arrives as `theme-catalog:changed`. `retry` is a surface's Try again.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { api } from '../store';

/**
 * The view (null until it has been read), whether a check is under way, and a way to check again. `passive`: only read
 * the view and follow its changes, checking nothing on opening (a surface that only says whether there is something new,
 * Welcome's Themes entry, #5149: the app's own checks keep the view current).
 */
export function useThemeCatalogue({ passive = false }: { passive?: boolean } = {}): {
  view: ThemeCatalogueView | null;
  checking: boolean;
  retry: () => void;
} {
  const [view, setView] = useState<ThemeCatalogueView | null>(null);
  // Checks under way: one Try again pressed while another check runs keeps it checking until both have answered. The
  // opening read counts as one until it answers, so a view the catalogue sends before then (an expiry, say) isn't taken
  // for the answer while the opening check is still to come (#5141).
  const [checks, setChecks] = useState(1);
  // Counts the views the catalogue has sent: an answer to a read or a check asked for before the latest is older than it.
  const heard = useRef(0);
  // Whether the surface is still open: an answer that arrives once it has closed changes nothing.
  const open = useRef(true);
  const check = useCallback(() => {
    const asked = heard.current;
    setChecks((n) => n + 1);
    void Promise.resolve()
      .then(() => api.app.checkThemeCatalogue())
      .then(
        (v) => open.current && heard.current === asked && setView(v),
        () => undefined
      )
      .finally(() => open.current && setChecks((n) => n - 1));
  }, []);
  useEffect(() => {
    let gone = false;
    open.current = true;
    const off = api.on('theme-catalog:changed', (v) => {
      heard.current++;
      setView(v);
    });
    const asked = heard.current;
    void Promise.resolve()
      // Asked only if still open by now: React's development replay of this effect asks once, not twice.
      .then(() => (gone ? null : api.app.themeCatalogue()))
      .then(
        (v) => {
          if (gone || !v) return;
          if (heard.current === asked) setView(v);
          if (v.canCheck && !passive) check();
        },
        (e: unknown) => {
          // The installed themes are offered all the same, with Try again.
          if (gone || heard.current !== asked) return;
          const reason = `The theme catalog could not be read: ${e instanceof Error ? e.message : String(e)}`;
          setView({ state: 'unavailable', reason, index: null, themes: [], revoked: [], featured: [], canCheck: true });
        }
      )
      // After the opening check has started (it counts itself), and only once: React's development replay reads once.
      .finally(() => !gone && setChecks((n) => n - 1));
    return () => {
      gone = true;
      open.current = false;
      off();
    };
  }, [check, passive]);
  return { view, checking: checks > 0, retry: check };
}
