/**
 * What Site styles' theme picker offers (#4992): every theme installed and every one the catalogue offers, each with
 * what choosing it does to the site.
 *
 * - `switch`: a theme of the site's own family, which may take its theme's place in place, keeping its pages
 *   (theme.apply, one Undo). The family is only a hint: Switch theme is offered once the project's session has checked
 *   the switch against the site (BuilderApi.project.checkThemeSwitch), and a switch it refuses is offered as a
 *   redesigned copy instead, with its reason (`refusals`).
 * - `redesign`: a new project from one of its site kits, with the site's details, collections and pictures; this
 *   project stays as it is.
 * - `download`: a theme the catalogue offers that isn't installed. It is never promised a switch before its release has
 *   been downloaded and checked: once installed, it is one of the others.
 *
 * No React and no store: the picker's component works these out from what it reads.
 */
import type { ThemePack } from '@catalogue/pack';
import type { ProjectThemeChoice } from '@catalogue/theme-choices';

export type ThemePickerAction = 'current' | 'switch' | 'redesign' | 'download';

export interface ThemePickerOption {
  id: string;
  name: string;
  description: string;
  choice: ProjectThemeChoice;
  action: ThemePickerAction;
  /** Why a theme of the site's family can't take its theme's place: the session's own refusal. */
  refusal?: string;
}

/**
 * The picker's themes, in the order it lists them: the site's own theme, those of its family, those reached by a
 * redesigned copy, then those to download. `choices` are what a new project could be made from (projectThemeChoices):
 * installed themes and the catalogue's. A development fixture makes no project, so it is offered only to switch to, in
 * a development build or wherever a development folder brought it (#3781), and not at all once refused.
 */
export function themePickerOptions({
  current,
  installed,
  choices,
  dev = false,
  refusals = new Map(),
  switching = true
}: {
  /** The site's theme, as the editor has it loaded. */
  current: ThemePack;
  /** Every theme loaded, development fixtures included. */
  installed: readonly ThemePack[];
  choices: readonly ProjectThemeChoice[];
  dev?: boolean;
  /** Why the session refused a switch to a theme, by its ID. */
  refusals?: ReadonlyMap<string, string>;
  /** False when the site can't change in place now (open read-only): every other theme is a redesigned copy. */
  switching?: boolean;
}): ThemePickerOption[] {
  const own: ThemePickerOption = {
    id: current.id,
    name: current.name,
    description: current.description,
    choice: { kind: 'installed', theme: current },
    action: 'current'
  };
  const switches: ThemePickerOption[] = [];
  const redesigns: ThemePickerOption[] = [];
  const downloads: ThemePickerOption[] = [];
  const offered = new Set<string>([current.id]);
  for (const theme of installed) {
    if (offered.has(theme.id)) continue;
    const fixture = !!theme.devOnly;
    if (fixture && !dev && theme.source !== 'dev') continue;
    const family = switching && !!current.switchFamily && theme.switchFamily === current.switchFamily;
    const refusal = family ? refusals.get(theme.id) : undefined;
    const base = { id: theme.id, name: theme.name, description: theme.description, choice: { kind: 'installed', theme } as const };
    if (family && refusal === undefined) switches.push({ ...base, action: 'switch' });
    else if (!fixture) redesigns.push({ ...base, action: 'redesign', ...(refusal !== undefined ? { refusal } : {}) });
    else continue;
    offered.add(theme.id);
  }
  for (const choice of choices) {
    if (offered.has(choice.theme.id) || choice.kind !== 'available') continue;
    offered.add(choice.theme.id);
    downloads.push({ id: choice.theme.id, name: choice.theme.name, description: choice.theme.description, choice, action: 'download' });
  }
  return [own, ...switches, ...redesigns, ...downloads];
}

/**
 * What the session's check of a switch says (BuilderApi.project.checkThemeSwitch): it would land (`ok`); it can't, as
 * the switch itself would be refused (`refused`: offer a redesigned copy); or it couldn't be answered now (`unknown`:
 * the project moved on, the AI is working, the project closed), and the switch itself, if made, will say.
 */
export type SwitchVerdict = { state: 'ok' } | { state: 'refused'; message: string } | { state: 'unknown'; message: string };

/**
 * The refusals that mean the site can't move to that theme, rather than not now: the engine's conflicts and the
 * problems the switch would leave, which can be fixed by changing the site (recoverable). A project held back from
 * saving (file conflicts in Project health, an unfinished save) is refused with the same codes as not recoverable, and
 * says nothing about the theme.
 */
const REFUSED = new Set(['CONFLICT', 'VALIDATION_FAILED']);

/** The verdict the session's check of a switch gives. */
export function switchVerdict(r: { ok: boolean; error?: { code: string; message?: string; recoverable?: boolean } }): SwitchVerdict {
  if (r.ok) return { state: 'ok' };
  const message = r.error?.message || 'The theme couldn’t be checked.';
  return r.error && REFUSED.has(r.error.code) && r.error.recoverable !== false
    ? { state: 'refused', message }
    : { state: 'unknown', message };
}
