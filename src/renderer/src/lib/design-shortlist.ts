/**
 * The designs an author saved in New project to come back to (#6987), kept on this computer from one launch to the next.
 * One entry for each kit of a theme, with the release and the style it was saved in: saving it again in another style
 * or from another release replaces what was saved, in its place in the list. Saving only notes the choice: nothing is
 * downloaded, installed or made.
 *
 * What an entry can still be opened as is worked out against the themes on offer now (`savedDesignNow`). It is the very
 * release saved, or it is said to be gone and any other version is named for the author to choose: another version's
 * pages and styles may differ, so one is never put in its place unasked.
 *
 * A store of its own, with `subscribe` and `get` for useSyncExternalStore, as design-seen.ts is.
 */
import { useSyncExternalStore } from 'react';
import type { RevokedRelease } from '@catalogue/catalogue-index';
import { comparePackVersions } from '@catalogue/pack';
import type { ThemeCatalogueEntry } from '@catalogue/theme-catalogue';
import type { ProjectThemeChoice } from '@catalogue/theme-choices';
import { chosenDesignTheme, designKey, designRelease, type DesignKit, type DesignTheme } from './design-gallery';

const SHORTLIST_KEY = 'siteorigin.designShortlist';

export interface SavedDesign {
  themeId: string;
  /** The kit, by its ID. */
  starter: string;
  /**
   * The style it was shown in, one of its theme's, the kit's own included, so another version whose kit starts in a
   * different style still opens in this one. Absent for the theme's default.
   */
  variation?: string;
  /** The release of the theme it was saved from, and its manifest digest where that release has one. */
  release: string;
  digest?: string;
  /** What it was called as it was saved, so it can be named once its theme is out of reach. */
  name: string;
  themeName: string;
  variationName?: string;
}

const NONE: readonly SavedDesign[] = [];
let cache: { raw: string | null; saved: readonly SavedDesign[] } | undefined;
const listeners = new Set<() => void>();

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isOptionalText = (v: unknown) => v === undefined || isText(v);

function isSaved(v: unknown): v is SavedDesign {
  if (typeof v !== 'object' || v === null) return false;
  const d = v as Record<string, unknown>;
  return (
    [d.themeId, d.starter, d.release, d.name, d.themeName].every(isText) &&
    [d.variation, d.digest, d.variationName].every(isOptionalText) &&
    // A style and its name come together: one alone would name a style the design doesn't open in.
    (d.variation === undefined) === (d.variationName === undefined)
  );
}

function read(): string | null {
  try {
    return globalThis.localStorage?.getItem(SHORTLIST_KEY) ?? null;
  } catch {
    return null;
  }
}

function parse(raw: string | null): readonly SavedDesign[] {
  if (raw === null) return NONE;
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return NONE;
    return [...new Map(list.filter(isSaved).map((d) => [savedKey(d), d])).values()];
  } catch {
    return NONE;
  }
}

/** The key of the design an entry is of, as the gallery keys its cards: two kits of one theme are two designs. */
export const savedKey = (d: Pick<SavedDesign, 'themeId' | 'starter'>): string => designKey(d.themeId, d.starter);

/** The designs saved, in the order they were. The same list until it changes. */
export function savedDesigns(): readonly SavedDesign[] {
  const raw = read();
  if (!cache || cache.raw !== raw) cache = { raw, saved: parse(raw) };
  return cache.saved;
}

/** Whether the list was written: not when storage is full or refused. */
function write(next: readonly SavedDesign[]): boolean {
  try {
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(SHORTLIST_KEY, JSON.stringify(next));
  } catch {
    return false;
  }
  for (const l of [...listeners]) l();
  return true;
}

/** Saves `design`, in place of what was saved of the same kit. False when it couldn't be kept. */
export function saveDesign(design: SavedDesign): boolean {
  const before = savedDesigns();
  const key = savedKey(design);
  return write(before.some((d) => savedKey(d) === key) ? before.map((d) => (savedKey(d) === key ? design : d)) : [...before, design]);
}

/** Takes the design of `key` (savedKey) off the list. False when that couldn't be kept. */
export function removeSavedDesign(key: string): boolean {
  return write(savedDesigns().filter((d) => savedKey(d) !== key));
}

export function subscribeSavedDesigns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The designs saved, following every change. */
export function useSavedDesigns(): readonly SavedDesign[] {
  return useSyncExternalStore(subscribeSavedDesigns, savedDesigns, savedDesigns);
}

/** A kit of `theme` as it would be saved now: at the release it is shown from, in the style on show (`variation`, '' for its own). */
export function designToSave(theme: DesignTheme, kit: DesignKit, variation = ''): SavedDesign {
  const { choice } = theme;
  const digest = choice.kind === 'installed' ? choice.theme.digest : choice.release.digest;
  const style = theme.variations.find((v) => v.id === (variation || kit.variation));
  return {
    themeId: theme.id,
    starter: kit.id,
    release: designRelease(theme),
    ...(digest ? { digest } : {}),
    name: kit.name,
    themeName: theme.name,
    ...(style ? { variation: style.id, variationName: style.name } : {})
  };
}

/**
 * How the design on show (`now`) stands to what is saved of its kit: not saved, saved as it is shown, or saved from
 * another release or in another style, which saving it again replaces.
 */
export function savedState(saved: SavedDesign | undefined, now: SavedDesign): 'none' | 'same' | 'version' | 'style' {
  if (!saved) return 'none';
  if (saved.release !== now.release || saved.digest !== now.digest) return 'version';
  return saved.variation === now.variation ? 'same' : 'style';
}

/** A kit of a theme as it is offered now. */
export interface OfferedDesign {
  theme: DesignTheme;
  kit: DesignKit;
}

/**
 * Why the release a design was saved from can't be had now:
 * - `gone`: the catalogue, current, doesn't list it any more; `withdrawn`: it was taken back;
 * - `refused`: it is on this computer, and the engine can't make the kit from it;
 * - `held`: the open project uses an older version of its theme, which an update never replaces under it;
 * - `installed`: the version of its theme on this computer is kept over it;
 * - `offline`: it isn't on this computer, and there is no current catalogue to find it in or download it from.
 */
export type MissingWhy = 'gone' | 'withdrawn' | 'refused' | 'held' | 'installed' | 'offline';

/**
 * What a saved design can be opened as now:
 * - `ready`: the very release saved, with its kit and style, is installed or offered;
 * - `checking`: it isn't in what has been read, and the themes are still being read or checked;
 * - `missing`: that release can't be had, and `why`. `installed` is the version of its theme on this computer, if any.
 *   `other` is the version that can be used instead, the first with the kit, and `styleGone` that it hasn't the style saved.
 */
export type SavedDesignNow =
  | ({ state: 'ready' } & OfferedDesign)
  | { state: 'checking' }
  | { state: 'missing'; why: MissingWhy; installed?: string; other: (OfferedDesign & { release: string; styleGone: boolean }) | null };

/** The themes a saved design is looked for in. */
export interface ThemesNow {
  /** The themes on offer, or null until they have been read. */
  choices: readonly ProjectThemeChoice[] | null;
  /** What the catalogue lists, while it is current: null for a saved copy, which can't say what has come or gone since. */
  catalogue: readonly Pick<ThemeCatalogueEntry, 'id' | 'releases'>[] | null;
  checking: boolean;
  refused?: ReadonlyMap<string, ReadonlySet<string>>;
  revoked?: readonly RevokedRelease[];
}

/** The release of its theme on this computer, whichever is on offer. */
const installedRelease = (choice: ProjectThemeChoice | undefined) => (choice?.kind === 'installed' ? choice.theme : choice?.installed);

function missingWhy(saved: SavedDesign, choice: ProjectThemeChoice | undefined, now: ThemesNow): MissingWhy {
  const same = (r: { version: string; digest?: string }) =>
    r.version === saved.release && (saved.digest === undefined || r.digest === saved.digest);
  if (saved.digest !== undefined && now.revoked?.some((r) => r.digest === saved.digest)) return 'withdrawn';
  const pack = installedRelease(choice);
  if (pack && same(pack)) return 'refused';
  if (!now.catalogue) return 'offline';
  if (!now.catalogue.find((t) => t.id === saved.themeId)?.releases.some(same)) return 'gone';
  // Listed, but the release on this computer is the one a site would be made from.
  if (pack && comparePackVersions(saved.release, pack.version) <= 0) return 'installed';
  if (choice?.kind === 'installed' && choice.newer !== undefined) return 'held';
  return pack ? 'installed' : 'gone';
}

export function savedDesignNow(saved: SavedDesign, now: ThemesNow): SavedDesignNow {
  const { choices } = now;
  if (!choices) return { state: 'checking' };
  const offered = (design: Parameters<typeof chosenDesignTheme>[1]): OfferedDesign | null => {
    const theme = chosenDesignTheme(choices, design, now.refused, now.revoked);
    const kit = theme?.kits.find((k) => k.id === saved.starter);
    return theme && kit ? { theme, kit } : null;
  };
  const { themeId, release, digest, variation } = saved;
  const exact = offered({ themeId, release, digest, variation });
  if (exact) return { state: 'ready', ...exact };
  if (now.checking) return { state: 'checking' };
  // The version on offer first, then, where that has dropped the kit, the others listed, newest first, and the one installed.
  const choice = choices.find((c) => c.theme.id === themeId);
  const pack = installedRelease(choice);
  const rest = choice?.kind === 'available' ? [...choice.theme.releases, ...(pack ? [pack] : [])] : [];
  let other = offered({ themeId });
  for (const r of rest) other ??= offered({ themeId, release: r.version, ...(r.digest ? { digest: r.digest } : {}) });
  return {
    state: 'missing',
    why: missingWhy(saved, choice, now),
    ...(pack ? { installed: pack.version } : {}),
    other: other && {
      ...other,
      release: designRelease(other.theme),
      styleGone: variation !== undefined && !other.theme.variations.some((v) => v.id === variation)
    }
  };
}

/** Why a saved design can't be opened as it was saved, and what can be used instead, in words. */
export function missingText(saved: SavedDesign, now: Extract<SavedDesignNow, { state: 'missing' }>): string {
  const { why, installed, other } = now;
  const version = `version ${saved.release}`;
  const copy = installed === saved.release;
  const said = {
    gone:
      other?.release === saved.release
        ? `The copy of ${version} you saved is no longer available.`
        : `Version ${saved.release} is no longer available.`,
    withdrawn: `Version ${saved.release} was withdrawn.`,
    refused: `SiteOrigin Studio can’t make this design from ${version}.`,
    held: `The open project uses version ${installed} of the theme, so ${version} can’t be used until that project is closed.`,
    installed: copy
      ? `Another copy of ${version} is installed on this computer, so the one you saved can’t be used.`
      : `Version ${installed} of the theme is installed on this computer, so ${version} can’t be used.`,
    offline: `The copy of ${version} you saved isn’t on this computer, and there’s no current theme catalog to look for it in.`
  }[why];
  if (!other) return why === 'offline' ? said : `${said} No other version can be used now.`;
  const instead =
    other.release === saved.release ? 'The copy there is now can be used instead' : `Version ${other.release} can be used instead`;
  const style = other.styleGone && saved.variationName ? ` It doesn’t have the ${saved.variationName} style.` : '';
  return `${said} ${instead}, and its pages may differ.${style}`;
}
