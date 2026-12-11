import type { ComponentDefinition } from '@shared/types';
import { comparePackVersions, PACK_VERSION_RE, type ThemePack } from './pack';
import type { CollectionLayout } from './content';

export type { ThemePack } from './pack';

/**
 * The packs this app has loaded. Main loads and validates the installed releases once at startup, the editor
 * receives the same list before it first renders, and tests load the same committed releases; every lookup
 * below then stays synchronous.
 */
let registry: ThemePack[] = [];
let byId = new Map<string, ThemePack>();
/**
 * Earlier releases of installed themes, kept for the projects that adopted them (#5350): never listed, offered or found
 * by ID, only by the exact release a theme lock records (themeRelease).
 */
let retained: ThemePack[] = [];
/** Every release with a digest, current or retained, by ID and digest. */
let byRelease = new Map<string, ThemePack>();
let generation = 0;

const releaseKey = (id: string, digest: string) => `${id}\n${digest}`;

/** How many times the packs have been replaced: what anything worked out from them was worked out under. */
export function packsGeneration(): number {
  return generation;
}

/**
 * Replace the loaded packs. The first pack that is not a development fixture is the default theme. `kept`: earlier
 * releases of installed themes, kept for the projects that adopted them, each with a digest.
 */
export function registerPacks(packs: ThemePack[], kept: ThemePack[] = []): void {
  const ids = new Set<string>();
  for (const p of packs) {
    if (ids.has(p.id)) throw new Error(`Two packs have the ID "${p.id}".`);
    ids.add(p.id);
  }
  const releases = new Map<string, ThemePack>();
  for (const p of packs) if (p.digest) releases.set(releaseKey(p.id, p.digest), p);
  for (const p of kept) {
    if (!p.digest) throw new Error(`A kept release of "${p.id}" has no digest.`);
    // The release that is current stands for itself: a kept copy of it is the same release.
    if (!releases.has(releaseKey(p.id, p.digest))) releases.set(releaseKey(p.id, p.digest), p);
  }
  registry = [...packs];
  byId = new Map(registry.map((p) => [p.id, p]));
  retained = kept.filter((p) => releases.get(releaseKey(p.id, p.digest!)) === p);
  byRelease = releases;
  generation++;
}

/**
 * The release of `id` whose `pack.json` has this digest, if it is on this computer: the one loaded under the ID, or an
 * earlier one kept for the projects that adopted it.
 */
export function themeRelease(id: string, digest: string): ThemePack | undefined {
  return byRelease.get(releaseKey(id, digest));
}

/** The earlier releases kept for projects (#5350), newest first by theme: all of them, or `id`'s. */
export function keptReleases(id?: string): ThemePack[] {
  return retained
    .filter((p) => id === undefined || p.id === id)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : comparePackVersions(b.version, a.version)));
}

/**
 * The exact release a project's theme lock records, when it is on this computer (#5350): for a lock that records a
 * digest, the release with that ID, version and digest, whatever newer release of the theme is loaded under its ID;
 * for one that records none (the app's own release, or a development release), the release loaded under the ID, which
 * no digest pins. Undefined otherwise: themePinProblem says why.
 */
export function adoptedRelease(state: {
  site: { themeId: string };
  themeLock?: { theme?: { id: string; version: string; digest?: string } };
}): ThemePack | undefined {
  const id = state.site.themeId;
  const lock = state.themeLock?.theme?.id === id ? state.themeLock.theme : undefined;
  if (themePinProblem(state)) return undefined;
  if (!lock?.digest) return findTheme(id);
  const exact = themeRelease(id, lock.digest);
  return exact?.version === lock.version ? exact : undefined;
}

/** A project, as far as which release of its theme it is on: its theme's ID and its theme lock (findSiteTheme). */
export interface OnTheme {
  site: { themeId: string };
  themeLock?: { theme?: { id: string; version: string; digest?: string } };
}

/**
 * The release of its theme a project is made, styled and checked with (#5351): the one it adopted (adoptedRelease),
 * whatever newer release of the theme is installed, until the project takes the update; the release loaded under the
 * ID when the adopted one is not here (a project that then opens read-only, or the command line and an exported site's
 * sync, which accept a newer release). Undefined when the theme is not installed at all.
 */
export function findSiteTheme(state: OnTheme): ThemePack | undefined {
  return adoptedRelease(state) ?? findTheme(state.site.themeId);
}

/** The release a project is made with (findSiteTheme), or getTheme's stand-in when its theme is not installed. */
export function siteTheme(state: OnTheme): ThemePack {
  return findSiteTheme(state) ?? getTheme(state.site.themeId);
}

/**
 * The digest a file of `theme` is read by (main/packs/files.ts readPackFile): none for the release loaded under its ID,
 * read as ever, and its own for a release kept beside a newer one (#5351), whose files are registered by digest alone.
 */
export function packFileDigest(theme: ThemePack): string | undefined {
  return byId.get(theme.id) === theme ? undefined : theme.digest;
}

/**
 * Packs as releases, each by ID, version and `pack.json` digest, in their loaded order, in one string that is the same
 * in every process that loaded the same releases: what a check of a starting point was made under (#5142). A starting
 * point can draw on another theme's layouts, the first that fits in this order, so the order is part of it.
 */
export function releasesKeyOf(packs: readonly ThemePack[]): string {
  return packs.map((p) => `${p.id}@${p.version}#${p.digest ?? ''}`).join('\n');
}

/** The loaded packs as releases (releasesKeyOf). */
export function releasesKey(): string {
  return releasesKeyOf(registry);
}

/** The pack with this ID, if it is loaded. */
export function findTheme(id: string): ThemePack | undefined {
  return byId.get(id);
}

/** The default theme: the first loaded pack that is not a development fixture. */
export function defaultTheme(): ThemePack {
  const theme = registry.find((p) => !p.devOnly) ?? registry[0];
  if (!theme) throw new Error('No theme packs are loaded.');
  return theme;
}

/**
 * What a project whose theme is not installed is read with when no theme is installed at all (#5060): a fresh install
 * has none. It brings nothing (no styles, components or content) and is never listed, offered or found by ID. Such a
 * project only ever opens read-only (themePinProblem), so nothing is made or saved from it: the editor's panels can
 * still show the project, as they do with the default theme standing in when other themes are installed.
 */
export const NO_THEME: ThemePack = Object.freeze({
  id: '',
  name: 'No theme',
  version: '0.0.0',
  license: '',
  description: '',
  tokens: [],
  baseCss: '',
  fonts: [],
  components: [],
  aiProfile: { guidance: [] }
});

/**
 * The pack with this ID, or the default theme when it is not installed here: the empty NO_THEME when no theme is
 * installed at all. Making a project asks for defaultTheme(), which never stands in with NO_THEME.
 */
export function getTheme(id: string): ThemePack {
  return byId.get(id) ?? registry.find((p) => !p.devOnly) ?? registry[0] ?? NO_THEME;
}

export function listThemes(): ThemePack[] {
  return registry;
}

/** A pack's default layout for an article's page: the one its defaults name, else its first entry layout for articles. */
function entryLayoutOf(pack: ThemePack | undefined): CollectionLayout | undefined {
  const layouts = (pack?.collectionLayouts ?? []).filter((l) => l.target === 'entry');
  const named = pack?.defaults?.entryLayout;
  return (named ? layouts.find((l) => l.id === named) : undefined) ?? layouts.find((l) => !l.kind || l.kind === 'editorial');
}

/**
 * The layout a new collection's entries start with under this theme (by ID, or a project's, from the release it adopted),
 * and the pack it comes from: the pack's own, or (for a pack without one) the first loaded pack's that has one. Undefined
 * only when no loaded pack has any.
 */
export function entryLayoutFor(theme: string | OnTheme): { pack: ThemePack; layout: CollectionLayout } | undefined {
  const pack = typeof theme === 'string' ? findTheme(theme) : findSiteTheme(theme);
  const mine = entryLayoutOf(pack);
  if (pack && mine) return { pack, layout: mine };
  for (const p of registry) {
    // Never another release of the project's own theme (#5351): what it places is installed from the one it adopted.
    if (pack && p.id === pack.id && p !== pack) continue;
    const layout = entryLayoutOf(p);
    if (layout) return { pack: p, layout };
  }
  return undefined;
}

/**
 * Whether a project made with this release is pinned to it, its theme lock recording the release's digest: an installed
 * release, or one committed to a checkout that SiteOrigin signed (#5459), which is byte for byte the release the theme
 * catalogue publishes, so the project opens wherever that release is, however it came. Not a development release
 * (#3781), rebuilt under the same version, nor an unsigned committed one.
 */
export function pinsRelease(theme: Pick<ThemePack, 'source' | 'signed' | 'digest'>): boolean {
  return !!theme.digest && (theme.source === 'user' || signedCommitted(theme));
}

/**
 * Whether a theme lock's entry names a release some copy of the theme could be matched to: its release version and the
 * digest of its `pack.json`. One that does not is met by no installed release (themePinProblem), so installing or
 * downloading the theme would not open its project (#5459).
 */
export function recordsRelease(lock: { version?: unknown; digest?: unknown } | undefined): boolean {
  return (
    typeof lock?.digest === 'string' &&
    /^[0-9a-f]{64}$/.test(lock.digest) &&
    typeof lock.version === 'string' &&
    PACK_VERSION_RE.test(lock.version)
  );
}

/** A release committed to this repository that SiteOrigin signed (#5459): the catalogue's release, loaded from a checkout. */
const signedCommitted = (theme: Pick<ThemePack, 'source' | 'signed'>): boolean => theme.source === 'bundled' && theme.signed === true;

/**
 * What a project's theme lock records for this pack: a release it is pinned to (pinsRelease) is recorded exactly. A
 * development release (#3781) is not: it is rebuilt under the same version, and a project made with one opens with the
 * release it stands in for once that ships. An unsigned committed release keeps the pin `was` (the lock's entry now)
 * records for it.
 */
export function themeLockEntry(theme: ThemePack, was?: { id: string; digest?: string }): { id: string; version: string; digest?: string } {
  // A pin recorded for this very release stays (#4981): a checkout's committed release opens a project made with the
  // signed release it is, and must leave the project as pinned for the installation it came from.
  const kept = theme.source === 'bundled' && was?.id === theme.id && !!was.digest && was.digest === theme.digest ? was.digest : undefined;
  const digest = pinsRelease(theme) ? theme.digest : kept;
  return { id: theme.id, version: theme.version, ...(digest ? { digest } : {}) };
}

/** What to do about a theme lock that records no release a copy of the theme could be matched to. */
const RESTORE_LOCK = 'Restore siteorigin/theme-lock.json from the copy the site was made with to edit it here.';

/**
 * Why a project cannot be edited with the packs loaded here: its theme is not installed, or (for a release the lock
 * pins: an installed one, or a checkout's committed one SiteOrigin signed, #5459) the release it adopted is not on this
 * computer, kept or loaded (#5350): only an older release, another copy with the same version, or a newer release is. A
 * newer release is the project's to take explicitly (Project health offers it, missing-theme.ts), never one it is
 * switched to by opening it. Generating it would restyle the site from the wrong pack before anyone edited anything.
 *
 * `newer`: a strictly newer release, installed or committed, stands in for the one the lock records when that one is
 * not here, as it did before releases were kept. Only for the command line and an exported site's sync script, which
 * have no way to offer the update, never move the lock, and generate from the release loaded under the ID as the app does.
 */
export function themePinProblem(
  state: {
    site: { themeId: string };
    themeLock?: { theme?: { id: string; version: string; digest?: string } };
  },
  opts: { newer?: boolean } = {}
): string | null {
  const id = state.site.themeId;
  const lock = state.themeLock?.theme?.id === id ? state.themeLock.theme : undefined;
  const pack = findTheme(id);
  // A lock that records no release is met by no installed one (below): installing the theme would not open the project.
  if (!pack)
    return recordsRelease(lock)
      ? `This project uses the theme "${id}" ${lock!.version}, which is not installed. Install it, then open the project again to edit it.`
      : lock?.digest
        ? `This project uses the theme "${id}"${typeof lock.version === 'string' ? ` ${lock.version}` : ''}, which is not installed, and its theme lock does not record a release it can be matched to. ${RESTORE_LOCK}`
        : `This project uses the theme "${id}"${lock ? ` ${lock.version}` : ''}, which is not on this computer, and its theme lock does not record which copy. Open the project in the copy of SiteOrigin Builder it was made with to edit it.`;
  // An installed pack is only used with the exact release the project recorded (theme.apply records it).
  if (pack.source === 'user' && !lock?.digest)
    return `This project uses the installed theme "${id}", but its theme lock does not record which copy. Switch to the theme again in a version of the project that records it, or restore siteorigin/theme-lock.json.`;
  // A development release (#3781) loaded under the ID of the installed theme a project was made with is not that copy.
  if (lock?.digest && pack.source === 'dev')
    return `This project uses the installed theme "${id}" ${lock.version}, but a development release with that ID is loaded in its place. Start SiteOrigin Builder without the development folder that has it, with the theme installed, to edit the project.`;
  // A project made with an installed pack whose ID a release this copy was built with now has: that release is
  // another design under the same name, so it never stands in for the installed one, unless it is that very release
  // (#4981), or another release SiteOrigin signed of the same theme (#5459): a checkout's committed release of a
  // SiteOrigin theme is byte for byte the signed release published from it.
  if (lock?.digest && pack.source !== 'user' && !signedCommitted(pack) && pack.digest !== lock.digest)
    return `This project uses an installed theme "${id}" ${lock.version}, but this copy of SiteOrigin Builder has its own release with that ID, which is a different design. Open the project in the version of SiteOrigin Builder it was made with and switch it to another theme to edit it here.`;
  if (!lock?.digest) return null;
  if (typeof lock.version !== 'string' || !PACK_VERSION_RE.test(lock.version))
    return `This project uses the theme "${id}", but its theme lock records "${lock.version}", which is not a release version. Restore siteorigin/theme-lock.json from the copy the site was made with to edit it here.`;
  // The very release it adopted, loaded under its ID or kept beside a newer one.
  if (themeRelease(id, lock.digest)?.version === lock.version) return null;
  const order = comparePackVersions(pack.version, lock.version);
  // A checkout's committed release takes the theme's ID from any installed one (loader.ts resolvePacks), so installing or
  // downloading another release would not open the project here: only an update to the committed one would.
  if (signedCommitted(pack)) {
    if (!recordsRelease(lock))
      return `This project uses the theme "${id}" ${lock.version}, but its theme lock does not record a release it can be matched to. ${RESTORE_LOCK}`;
    if (order === 0)
      return `This project uses the theme "${id}" ${lock.version}, but the release with that version this copy of SiteOrigin Builder has is a different copy. Open the project where the copy it was made with is installed to edit it.`;
    if (order < 0)
      return `This project needs "${id}" ${lock.version} or newer, but this copy of SiteOrigin Builder has ${pack.version}, an older release. Open the project where ${lock.version} is installed to edit it.`;
    if (opts.newer) return null;
    return `This project uses the theme "${id}" ${lock.version}, which is not on this computer: this copy of SiteOrigin Builder has the newer ${pack.version}. Update the project to ${pack.version} to edit it.`;
  }
  if (order === 0 && pack.digest !== lock.digest)
    return `This project uses the theme "${id}" ${lock.version}, but the installed pack with that version is a different copy. Reinstall the copy the site was made with, or a newer version, then open the project again to edit it.`;
  // An earlier release would restyle the site with an older design than the one it was made with (#1493).
  if (order < 0)
    return `This project needs "${id}" ${lock.version} or newer, but the installed copy is ${pack.version}, an older release. Install ${lock.version} or a newer release, then open the project again to edit it.`;
  if (opts.newer) return null;
  return `This project uses the theme "${id}" ${lock.version}, which is not on this computer: the newer ${pack.version} is installed. Download ${lock.version}, or update the project to ${pack.version}, to edit it.`;
}

/**
 * The installed theme someone needs before they can edit this project in SiteOrigin Builder (#1477): its name, ID
 * and the release the project's theme lock records. Null for a release this copy was built with, or a development
 * release, which no installed release stands in for.
 */
export function installedThemeRequirement(state: OnTheme): { id: string; name: string; version: string } | null {
  // Named as the release the project adopted names itself (#5351), not a newer one installed since.
  const pack = findSiteTheme(state);
  // A development release (#3781) is pinned by no digest, so installing a release of it would not open the project:
  // the README and the export name only installed themes.
  if (pack?.source !== 'user') return null;
  const lock = state.themeLock?.theme?.id === pack.id ? state.themeLock.theme : undefined;
  // On one line, as the README's section reads it back (isGeneratedReadme).
  return { id: pack.id, name: pack.name.replace(/\s+/g, ' ').trim(), version: lock?.version ?? pack.version };
}

/** What the author is told about the installed theme an editable export needs, once it is exported. */
export function installedThemeNote(theme: { id: string; name: string; version: string }): string {
  return `This project uses the installed theme ${theme.name} (${theme.id}) ${theme.version}. Anyone who opens it in SiteOrigin Builder needs that theme installed first, the same copy of ${theme.version}, or the project opens read-only until they download that release or update the project to a newer one: send them a copy of the theme pack with it.`;
}

/** The pack a catalogue lookup reads: the theme with this ID, or a project's theme as the release it adopted (siteTheme). */
const catalogueOf = (theme: string | OnTheme): ThemePack => (typeof theme === 'string' ? getTheme(theme) : siteTheme(theme));

/** The theme's component with this component ID: the theme by its ID, or a project's, from the release it adopted (#5351). */
export function catalogueComponent(theme: string | OnTheme, componentId: string): ComponentDefinition | undefined {
  return catalogueOf(theme).components.find((c) => c.componentId === componentId);
}

export interface CatalogueEntry {
  componentId: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  icon?: string;
  /** Option IDs on each variant axis. */
  axes: Record<string, string[]>;
  /** A block (a feature card, a stat card): it goes inside a layout, not among a page's sections. */
  block?: true;
}

/**
 * The theme's components an author or the assistant can place: its sections and blocks, less the shell. The theme by its
 * ID, or a project's, from the release it adopted (#5351).
 */
export function catalogueEntries(theme: string | OnTheme): CatalogueEntry[] {
  return catalogueOf(theme)
    .components.filter((c) => c.category !== 'shell')
    .map((c) => ({
      componentId: c.componentId,
      name: c.name,
      description: c.description,
      category: c.category,
      tags: c.tags,
      icon: c.icon,
      axes: Object.fromEntries(Object.entries(c.variantAxes ?? {}).map(([axis, a]) => [axis, Object.keys(a.options)])),
      ...(c.insertAs === 'element' ? { block: true as const } : {})
    }));
}

export function searchCatalogue(theme: string | OnTheme, query: string, limit = 10): CatalogueEntry[] {
  const q = query.toLowerCase().trim();
  const entries = catalogueEntries(theme);
  if (!q) return entries.slice(0, limit);
  const words = q.split(/\s+/);
  return entries
    .map((e) => {
      const hay = `${e.name} ${e.description} ${e.tags.join(' ')} ${e.category} ${e.componentId}`.toLowerCase();
      const score = words.reduce((s, w) => s + (hay.includes(w) ? (e.name.toLowerCase().includes(w) ? 3 : 1) : 0), 0);
      return { e, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.e);
}

export const CATEGORY_LABELS: Record<string, string> = {
  hero: 'Heroes & intros',
  content: 'Content',
  'social-proof': 'Social proof',
  conversion: 'Conversion',
  commerce: 'Shop',
  media: 'Media',
  layout: 'Layout',
  custom: 'Project components',
  primitive: 'Basics'
};
