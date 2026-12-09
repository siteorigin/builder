/**
 * What Site styles' theme picker offers (#4992): every theme installed and every one the catalogue offers, each with
 * what choosing it does to the site.
 *
 * - `switch`: the site moves to it in place, keeping its pages (theme.apply, one Undo). Only a theme of the site's own
 *   family can, and only once the engine has been asked: a family is a hint, so a switch it would refuse is offered as
 *   a redesigned copy instead, with its reason.
 * - `redesign`: a new project from one of its site kits, with the site's details, collections and pictures; this
 *   project stays as it is. A theme the catalogue offers is downloaded first, and is never promised a switch before
 *   its release has been checked against the site.
 *
 * No React and no store: the picker's component works these out from what it reads.
 */
import type { ThemePack } from '@catalogue/pack';
import type { ProjectState } from '@shared/types';
import { applyOperations } from '@pipeline/apply';
import type { ProjectThemeChoice } from './catalogue-project';

export type ThemePickerAction = 'current' | 'switch' | 'redesign';

export interface ThemePickerOption {
  id: string;
  name: string;
  description: string;
  choice: ProjectThemeChoice;
  action: ThemePickerAction;
  /** Why a theme of the site's family can't take its theme's place: the engine's own refusal. */
  refusal?: string;
}

/**
 * Why the site can't switch to `themeId` in place, or null when it can: theme.apply tried on a copy of the project,
 * as the switch itself would run it. Nothing of `state` is changed.
 */
export function switchRefusal(state: ProjectState, themeId: string): string | null {
  try {
    applyOperations(state, [{ type: 'theme.apply', themeId }]);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * The picker's themes, in the order it lists them: the site's own theme, those it can switch to, then those reached
 * by a redesigned copy, installed before those to download. `choices` are what a new project could be made from
 * (projectThemeChoices): installed themes and the catalogue's. A development fixture makes no project, so it is offered
 * only to switch to, in a development build or wherever a development folder brought it (#3781). `refusal` is
 * asked of a theme of the site's family only (switchRefusal by default), once per theme.
 */
export function themePickerOptions({
  state,
  current,
  installed,
  choices,
  dev = false,
  refusal = (id) => switchRefusal(state, id)
}: {
  state: ProjectState;
  /** The site's theme, as the editor has it loaded. */
  current: ThemePack;
  /** Every theme loaded, development fixtures included. */
  installed: readonly ThemePack[];
  choices: readonly ProjectThemeChoice[];
  dev?: boolean;
  refusal?: (themeId: string) => string | null;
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
  const family = (t: ThemePack) => !!current.switchFamily && t.switchFamily === current.switchFamily;
  const asked = new Map<string, string | null>();
  const refused = (id: string) => {
    if (!asked.has(id)) asked.set(id, refusal(id));
    return asked.get(id)!;
  };
  const offered = new Set<string>([current.id]);
  // Installed themes in the order they load: those a project can be made from, and the development fixtures.
  for (const theme of installed) {
    if (offered.has(theme.id)) continue;
    const fixture = !!theme.devOnly;
    if (fixture && !dev && theme.source !== 'dev') continue;
    const why = family(theme) ? refused(theme.id) : null;
    const base = { id: theme.id, name: theme.name, description: theme.description, choice: { kind: 'installed', theme } as const };
    if (family(theme) && why === null) switches.push({ ...base, action: 'switch' });
    else if (!fixture) redesigns.push({ ...base, action: 'redesign', ...(why ? { refusal: why } : {}) });
    else continue;
    offered.add(theme.id);
  }
  for (const choice of choices) {
    if (offered.has(choice.theme.id) || choice.kind !== 'available') continue;
    offered.add(choice.theme.id);
    downloads.push({ id: choice.theme.id, name: choice.theme.name, description: choice.theme.description, choice, action: 'redesign' });
  }
  return [own, ...switches, ...redesigns, ...downloads];
}
