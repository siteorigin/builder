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
let generation = 0;

/** How many times the packs have been replaced: what anything worked out from them was worked out under. */
export function packsGeneration(): number {
  return generation;
}

/** Replace the loaded packs. The first pack that is not a development fixture is the default theme. */
export function registerPacks(packs: ThemePack[]): void {
  const ids = new Set<string>();
  for (const p of packs) {
    if (ids.has(p.id)) throw new Error(`Two packs have the ID "${p.id}".`);
    ids.add(p.id);
  }
  registry = [...packs];
  byId = new Map(registry.map((p) => [p.id, p]));
  generation++;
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
 * The layout a new collection's entries start with under this theme, and the pack it comes from: the pack's own, or
 * (for a pack without one) the first loaded pack's that has one. Undefined only when no loaded pack has any.
 */
export function entryLayoutFor(themeId: string): { pack: ThemePack; layout: CollectionLayout } | undefined {
  const pack = findTheme(themeId);
  const mine = entryLayoutOf(pack);
  if (pack && mine) return { pack, layout: mine };
  for (const p of registry) {
    const layout = entryLayoutOf(p);
    if (layout) return { pack: p, layout };
  }
  return undefined;
}

/**
 * What a project's theme lock records for this pack: an installed pack is pinned to its exact release. A development
 * release (#3781) is not: it is rebuilt under the same version, and a project made with one opens with the release it
 * stands in for once that ships. A committed release keeps the pin `was` (the lock's entry now) records for it.
 */
export function themeLockEntry(theme: ThemePack, was?: { id: string; digest?: string }): { id: string; version: string; digest?: string } {
  // A pin recorded for this very release stays (#4981): a checkout's committed release opens a project made with the
  // signed release it is, and must leave the project as pinned for the installation it came from.
  const kept = theme.source === 'bundled' && was?.id === theme.id && !!was.digest && was.digest === theme.digest ? was.digest : undefined;
  const digest = theme.source === 'user' && theme.digest ? theme.digest : kept;
  return { id: theme.id, version: theme.version, ...(digest ? { digest } : {}) };
}

/**
 * Why a project cannot be edited with the packs loaded here: its theme is not installed, or (for an installed
 * pack, which the lock pins) the installed copy is an older release, or another copy with the same version.
 * Generating it would restyle the site from the wrong pack before anyone edited anything.
 */
export function themePinProblem(state: {
  site: { themeId: string };
  themeLock?: { theme?: { id: string; version: string; digest?: string } };
}): string | null {
  const id = state.site.themeId;
  const lock = state.themeLock?.theme?.id === id ? state.themeLock.theme : undefined;
  const pack = findTheme(id);
  if (!pack)
    return `This project uses the theme "${id}"${lock ? ` ${lock.version}` : ''}, which is not installed. Install it, then open the project again to edit it.`;
  // An installed pack is only used with the exact release the project recorded (theme.apply records it).
  if (pack.source === 'user' && !lock?.digest)
    return `This project uses the installed theme "${id}", but its theme lock does not record which copy. Switch to the theme again in a version of the project that records it, or restore siteorigin/theme-lock.json.`;
  // A development release (#3781) loaded under the ID of the installed theme a project was made with is not that copy.
  if (lock?.digest && pack.source === 'dev')
    return `This project uses the installed theme "${id}" ${lock.version}, but a development release with that ID is loaded in its place. Start SiteOrigin Builder without the development folder that has it, with the theme installed, to edit the project.`;
  // A project made with an installed pack whose ID a release this copy was built with now has: that release is
  // another design under the same name, so it never stands in for the installed one, unless it is that very release
  // (#4981): a checkout's committed release of a SiteOrigin theme is byte for byte the signed release published from it.
  if (lock?.digest && pack.source !== 'user' && pack.digest !== lock.digest)
    return `This project uses an installed theme "${id}" ${lock.version}, but this copy of SiteOrigin Builder has its own release with that ID, which is a different design. Open the project in the version of SiteOrigin Builder it was made with and switch it to another theme to edit it here.`;
  if (!lock?.digest) return null;
  if (typeof lock.version !== 'string' || !PACK_VERSION_RE.test(lock.version))
    return `This project uses the theme "${id}", but its theme lock records "${lock.version}", which is not a release version. Restore siteorigin/theme-lock.json from the copy the site was made with to edit it here.`;
  const order = comparePackVersions(pack.version, lock.version);
  if (order === 0 && pack.digest !== lock.digest)
    return `This project uses the theme "${id}" ${lock.version}, but the installed pack with that version is a different copy. Reinstall the copy the site was made with, or a newer version, then open the project again to edit it.`;
  // An earlier release would restyle the site with an older design than the one it was made with (#1493).
  if (order < 0)
    return `This project needs "${id}" ${lock.version} or newer, but the installed copy is ${pack.version}, an older release. Install ${lock.version} or a newer release, then open the project again to edit it.`;
  return null;
}

/**
 * The installed theme someone needs before they can edit this project in SiteOrigin Builder (#1477): its name, ID
 * and the release the project's theme lock records. Null for a release this copy was built with, or a development
 * release, which no installed release stands in for.
 */
export function installedThemeRequirement(state: {
  site: { themeId: string };
  themeLock?: { theme?: { id: string; version: string } };
}): { id: string; name: string; version: string } | null {
  const pack = findTheme(state.site.themeId);
  // A development release (#3781) is pinned by no digest, so installing a release of it would not open the project:
  // the README and the export name only installed themes.
  if (pack?.source !== 'user') return null;
  const lock = state.themeLock?.theme?.id === pack.id ? state.themeLock.theme : undefined;
  // On one line, as the README's section reads it back (isGeneratedReadme).
  return { id: pack.id, name: pack.name.replace(/\s+/g, ' ').trim(), version: lock?.version ?? pack.version };
}

/** What the author is told about the installed theme an editable export needs, once it is exported. */
export function installedThemeNote(theme: { id: string; name: string; version: string }): string {
  return `This project uses the installed theme ${theme.name} (${theme.id}) ${theme.version}. Anyone who opens it in SiteOrigin Builder needs that theme installed first, the same copy of ${theme.version} or a newer release, or the project opens read-only: send them a copy of the theme pack with it.`;
}

export function catalogueComponent(themeId: string, componentId: string): ComponentDefinition | undefined {
  return getTheme(themeId).components.find((c) => c.componentId === componentId);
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

/** The theme's components an author or the assistant can place: its sections and blocks, less the shell. */
export function catalogueEntries(themeId: string): CatalogueEntry[] {
  return getTheme(themeId)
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

export function searchCatalogue(themeId: string, query: string, limit = 10): CatalogueEntry[] {
  const q = query.toLowerCase().trim();
  const entries = catalogueEntries(themeId);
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
