/**
 * The themes a picker offers for a new project (#4991): those installed, and those of the last catalogue index the app
 * verified, with whether one can be downloaded now and what to say when it can't (projectThemeChoices,
 * catalogue/theme-choices.ts). New project's gallery (#4988) and Site styles' theme picker (#4992) show them, and make
 * the project with createFromCatalogue (catalogue-project.ts).
 *
 * Opened, it shows the catalogue as last verified at once, and checks it in the background (useThemeCatalogue,
 * theme-catalogue-view.ts): an answer that finds changes updates the list in place (#5137). `retry` is the picker's
 * Try again. `passive` reads it without checking it (useThemeCatalogue).
 */
import { useMemo } from 'react';
import type { RevokedRelease } from '@catalogue/catalogue-index';
import { listThemes } from '@catalogue/index';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { useStore } from '../store';
import { projectThemeChoices, type ProjectThemeChoices } from '@catalogue/theme-choices';
import { useThemeCatalogue } from './theme-catalogue-view';

const NONE: readonly RevokedRelease[] = [];

/**
 * The themes to offer, or null until the catalogue has been read, whether a check is under way, and a way to check again.
 * `view` is the catalogue as it was read, for what the choices leave out (#5139): its featured order, and the dates of
 * the themes installed. `revoked`: the releases the catalogue has withdrawn, an installed one included (#4997), which a
 * design chosen before New project opened can't be made from (#5141).
 */
export function useProjectThemes({ passive = false }: { passive?: boolean } = {}): {
  themes: ProjectThemeChoices | null;
  view: ThemeCatalogueView | null;
  checking: boolean;
  retry: () => void;
  revoked: readonly RevokedRelease[];
} {
  // The installed themes change with an install or a removal: the choices are worked out again.
  const packs = useStore((s) => s.packs);
  const { view, checking, retry } = useThemeCatalogue({ passive });
  const themes = useMemo(() => (view ? projectThemeChoices(view, listThemes(), checking) : null), [view, packs, checking]); // eslint-disable-line react-hooks/exhaustive-deps
  return { themes, view, checking, retry, revoked: view?.revoked ?? NONE };
}
