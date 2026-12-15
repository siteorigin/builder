/**
 * Which theme definitions are exactly what a first-party release ships (ThemePack.firstParty, #4981: committed to this
 * repository, or installed with SiteOrigin's signature, #4984), and what each such section declares about its code
 * (docs/themes.md): the copy it offers a live session's Copy Editor (#1344, #3805), how it paints its text for the
 * contrast check (`paint`, #3809) and which of its pictures sit in a clipping frame (`clippedPictures`). A code section
 * is code, so nothing in a design shows what its properties do: the theme says instead, in its manifest's
 * `copyFields`, which top-level properties, and as `list.field` which fields of a list's items (#2191), its markup
 * shows only as words, an `SoImage` picture or `SoRichText` text, and otherwise only tests for being set. Never a
 * heading level, an accessible name of its own, a list's rows, or a setting. tests/unit/shipped-copy.test.ts reads
 * every committed release's Svelte source to hold each declaration to that, with the few uses someone has read and
 * found to be copy all the same named there, so a release SiteOrigin ships never grants what its code does not show as
 * copy; tests/unit/section-paint.test.ts does the same for `paint` and `clippedPictures`.
 *
 * A declaration counts for nothing on a definition that is not exactly a first-party one (bundledAsIs, or
 * bundledRendering for what visitors are shown): a copy made unique, one from an unsigned installed release or a
 * development build, or one changed from what its release ships, decides in its own code what it does with its
 * properties, whatever it declares. The release's signature alone grants nothing: the definition must be the one it
 * ships. The `bundled` names below are kept from when the app's own releases were the only first-party ones.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { PaintNode } from '@shared/section-paint';
import { definitionHash } from '@shared/definition-hash';
import { orderlessJson as orderless } from '@shared/orderless-json';
import { ofFrozen } from '@shared/frozen';
import { findTheme, keptReleases, packsGeneration, type ThemePack } from '@catalogue/index';

/**
 * The packs whose sections the rest of the app reads by Foundation's own component IDs (their markup, slots and
 * outlines): Foundation, and its development fixture, which ships the same sections.
 */
const PACKS = ['foundation', 'foundation-alt'];

/** Whether `def` says it comes from one of Foundation's packs (PACKS); only what it says, not that it is that code. */
export const fromFoundation = (def: ComponentDefinition): boolean => !!def.provenance?.pack && PACKS.includes(def.provenance.pack);

/** A first-party release's own copy of a definition, with the release that ships it. */
export interface Shipped {
  release: ThemePack;
  def: ComponentDefinition;
}

/**
 * The first-party releases of each theme on this computer (ThemePack.firstParty, #4981), in the order a definition is
 * looked up in them: the one loaded under the theme's ID, then the earlier ones kept for the projects that adopted them
 * (#5350), newest first. Worked out again whenever the loaded packs are replaced (packsGeneration).
 */
let releasesOf: { generation: number; byId: Map<string, readonly ThemePack[]> } | null = null;
function firstPartyReleases(id: string): readonly ThemePack[] {
  const generation = packsGeneration();
  if (releasesOf?.generation !== generation) releasesOf = { generation, byId: new Map() };
  let found = releasesOf.byId.get(id);
  if (!found) {
    const loaded = findTheme(id);
    found = [...(loaded ? [loaded] : []), ...keptReleases(id)].filter((p) => p.firstParty === true);
    releasesOf.byId.set(id, found);
  }
  return found;
}

/**
 * The first-party definitions `def` may be, each its release's own copy (#5352): in every first-party release of the
 * theme its provenance names that is on this computer, loaded under the theme's ID or kept beside a newer one for the
 * projects that use it (#5350), and only in those, so a definition is never read as another theme's that shares its
 * component ID. Those of the release its provenance names by version come first, the loaded one before a kept one.
 * Its provenance alone is only what the project says of it: what counts is whether `def` is one of these.
 */
function shippedCandidates(def: ComponentDefinition): Shipped[] {
  const pack = def.provenance?.pack;
  if (def.kind !== 'code' || def.owner !== 'theme' || !pack) return [];
  const out: Shipped[] = [];
  for (const release of firstPartyReleases(pack)) {
    const shipped = release.components.find((c) => c.id === def.id && c.componentId === def.componentId);
    if (shipped) out.push({ release, def: shipped });
  }
  const version = def.provenance?.packVersion;
  // A stable sort: the named release first, in the order the releases are looked up in.
  return out.sort((a, b) => Number(b.release.version === version) - Number(a.release.version === version));
}

/**
 * The first-party definition `def` claims to be, when it is the code of a first-party release (ThemePack.firstParty,
 * #4981): one committed to this repository, or one installed with SiteOrigin's signature. The copy of the release its
 * provenance names when that release is on this computer, kept or loaded, else of the release loaded under its theme's
 * ID (shippedCandidates). What a feature grants still needs `def` to be exactly one of them (bundledAsIs,
 * bundledRendering).
 */
export function bundledCode(def: ComponentDefinition): ComponentDefinition | undefined {
  return shippedCandidates(def)[0]?.def;
}

/**
 * Every first-party definition `def` could be, in the order bundledCode looks them up: what any of them declares is all
 * `def` could have, whatever it holds now. A function of its IDs and the releases on this computer alone, never of its
 * content.
 */
export function bundledCodes(def: ComponentDefinition): ComponentDefinition[] {
  return shippedCandidates(def).map((c) => c.def);
}

const shippedJson = new WeakMap<ComponentDefinition, string>();

/**
 * Whether the record at `path` in a definition is one whose members' order is part of what it says: its properties
 * and a list's or object's fields under one (the order the editor offers them in), its parts and each one's variables,
 * slots and UI state, its variant axes and each one's options, and each painted element's rules (a later one's styles
 * win, in both). Found by where it is, never by its name alone: a property may be called `fields` or `options` (#4613).
 * Everything else may be written in any order.
 */
export function definitionKeepsOrder(path: readonly string[]): boolean {
  const [top] = path;
  if (path.length === 1) return ['properties', 'parts', 'slots', 'state', 'variantAxes'].includes(top);
  // A part's variables, in the order the Inspector offers them.
  if (top === 'parts') return path.length === 3 && path[2] === 'variables';
  if (top === 'variantAxes') return path.length === 3 && path[2] === 'options';
  // paint.rules, paint.children.<n>.rules, and so on down.
  if (top === 'paint') {
    if (path.length % 2 === 1 || path[path.length - 1] !== 'rules') return false;
    for (let i = 1; i < path.length - 1; i += 2) if (path[i] !== 'children' || !/^\d+$/.test(path[i + 1])) return false;
    return true;
  }
  // properties.<id>.fields, properties.<id>.fields.<id>.fields, and so on.
  if (top !== 'properties' || path.length % 2 === 0) return false;
  for (let i = 2; i < path.length; i += 2) if (path[i] !== 'fields') return false;
  return true;
}
const projectJson = new WeakMap<ComponentDefinition, string>();
/**
 * A definition as JSON that is the same however its keys were written, but for the order of the records above: once
 * for each definition a session holds (frozen through), as a walk asks of each placement.
 */
const orderlessJson = (def: ComponentDefinition): string => ofFrozen(projectJson, def, (d) => orderless(d, definitionKeepsOrder));

/** Whether `def` is exactly `shipped`, as installing it copies it into a project: its code, properties and everything else. */
function sameAs(def: ComponentDefinition, shipped: ComponentDefinition): boolean {
  if (shipped === def) return true;
  let json = shippedJson.get(shipped);
  if (json === undefined) shippedJson.set(shipped, (json = orderlessJson(shipped)));
  return orderlessJson(def) === json;
}

/**
 * The first-party theme definition `def` is exactly, with its release, when it is one: any first-party theme's code,
 * not only Foundation's, of any of its releases on this computer (shippedCandidates).
 */
function matchAsIs(def: ComponentDefinition): Shipped | undefined {
  return shippedCandidates(def).find((c) => sameAs(def, c.def));
}

/**
 * The first-party release, loaded or kept for a project that uses it (#5350), that `def` is exactly a definition of,
 * with that release's own copy of it (matchAsIs): what Make it my own reads a section's review (#6330) and its original
 * from, so both are always the same release's.
 */
export const shippedExactly = (def: ComponentDefinition): Shipped | undefined => matchAsIs(def);

/** Whether a first-party release on this computer of the theme `def` names ships the component `def` says it is, whatever `def` holds. */
export const shipsItsComponent = (def: ComponentDefinition): boolean => shippedCandidates(def).length > 0;

/** The first-party theme definition `def` is exactly, when it is one (matchAsIs). */
const bundledAsIs = (def: ComponentDefinition): ComponentDefinition | undefined => matchAsIs(def)?.def;

const lockHashes = new WeakMap<ComponentDefinition, string>();
/**
 * The project's theme definitions that a first-party theme loaded now shipped in another of its releases (#4997), one
 * no longer on this computer: each exactly as that release shipped it (the hash its theme lock recorded when it was
 * installed), from a first-party theme loaded now at another version (an update replaced the release it came from),
 * and not exactly a definition of any first-party release of it here, loaded or kept (#5352). A release an update
 * replaces is kept for the projects that use it (#5350), so these are the sections of one that was not kept or has
 * gone since. Every definition carries its release's version, so even one whose code didn't change between the
 * releases is one of these. None gets what an exact match grants (copy editing, outlines, clipped pictures,
 * Foundation's markup rules) until the project's theme update (themeRefresh) brings it onto the release loaded now,
 * which it does only where themeUpdates finds that safe. A definition the project changed matched no release before,
 * so it is not one of these.
 */
export function otherReleaseDefinitions(state: Pick<ProjectState, 'components' | 'themeLock'>): ComponentDefinition[] {
  return Object.values(state.components).filter((def) => {
    const pack = def.provenance?.pack;
    if (def.kind !== 'code' || def.owner !== 'theme' || !pack) return false;
    const theme = findTheme(pack);
    if (theme?.firstParty !== true || def.provenance?.packVersion === theme.version) return false;
    const lock = Object.hasOwn(state.themeLock.components, def.id) ? state.themeLock.components[def.id] : undefined;
    // Hashed once for each definition a session holds (frozen through): Components asks again after every edit.
    return !!lock && lock.hash === ofFrozen(lockHashes, def, definitionHash) && !bundledAsIs(def);
  });
}

/** Whether `def` is exactly a definition a first-party release of Foundation's packs (PACKS) ships, as installing it copies it into a project. */
export function shippedAsIs(def: ComponentDefinition): boolean {
  return fromFoundation(def) && !!bundledAsIs(def);
}

const bundledHash = new WeakMap<ComponentDefinition, string>();
const hashOfBundled = (shipped: ComponentDefinition): string => {
  let hash = bundledHash.get(shipped);
  if (hash === undefined) bundledHash.set(shipped, (hash = definitionHash(shipped)));
  return hash;
};

/** A first-party release as a live session's host names it to its guests (shared/live/snapshot.ts LiveThemeRelease). */
export interface ShippedRelease {
  version: string;
  digest: string;
  name: string;
}

/**
 * What a live session's guests are told of the project's first-party definitions (#2184, #4995). `hashes`: by ID, the
 * hash of each definition that is exactly one a first-party theme ships (bundledAsIs), since guests are sent
 * definitions without their code, so cannot tell a shipped Section from one the host changed; the hash is of the whole
 * definition, code and all, as its release ships it. `releases`: by theme ID, the exact release (version and manifest
 * digest) those come from, the project's own theme and any theme whose sections it mixes in, so a guest's app without
 * that release can be offered it: the release each is exactly from, kept beside a newer one or loaded (#5352). One
 * release a theme: of a project with sections from two releases of one theme, the one loaded under its ID, else the
 * first's. A release loaded without a digest (a test's pack made in memory) vouches for its definitions all the same,
 * but is named by nothing a catalogue could find.
 */
export function shippedForGuests(state: Pick<ProjectState, 'components'>): {
  hashes: Record<string, string>;
  releases: Record<string, ShippedRelease>;
} {
  const hashes: Record<string, string> = {};
  const releases: Record<string, ShippedRelease> = {};
  for (const [id, def] of Object.entries(state.components)) {
    const match = matchAsIs(def);
    if (!match) continue;
    hashes[id] = hashOfBundled(match.def);
    // Found in a release of the theme its provenance names, and only there. The release loaded under the theme's ID is
    // named before a kept one: a guest without it is offered it, as before a release was kept (#5350).
    const theme = match.release;
    if (theme.digest && (!Object.hasOwn(releases, theme.id) || findTheme(theme.id) === theme))
      releases[theme.id] = { version: theme.version, digest: theme.digest, name: theme.name.replace(/\s+/g, ' ').trim() };
  }
  return { hashes, releases };
}

/** By ID, the hash of each of the project's definitions that is exactly one a first-party theme ships (shippedForGuests). */
export const shippedHashes = (state: Pick<ProjectState, 'components'>): Record<string, string> => shippedForGuests(state).hashes;

/**
 * The definitions a guest was sent without their code (shared/live/snapshot.ts), with this app's own first-party
 * definition in place of each the host vouches for as exactly that one (shippedHashes): only when a first-party
 * release here, loaded or kept (#5352), ships one whose whole hash is the host's, so a host on a release this app
 * doesn't have, or one whose copy differs, gains nothing. The same object when none is put back.
 */
export function withShippedCode(
  components: Readonly<Record<string, ComponentDefinition>>,
  hashes: Readonly<Record<string, string>> | undefined
): Readonly<Record<string, ComponentDefinition>> {
  let out: Record<string, ComponentDefinition> | null = null;
  for (const [id, hash] of Object.entries(hashes ?? {})) {
    const sent = Object.hasOwn(components, id) ? components[id] : undefined;
    if (!sent || typeof hash !== 'string') continue;
    const shipped = shippedCandidates(sent).find((c) => c.def.id === id && hashOfBundled(c.def) === hash)?.def;
    if (shipped) (out ??= { ...components })[id] = shipped;
  }
  return out ?? components;
}

/**
 * An editor marker attribute in a code component's markup (shared/code-markers.ts), with the space before it, as the
 * exports take it out (withoutCodeMarkers, src/main/codecheck.ts). Read only from a first-party definition's own code, whose
 * markers and hook are all written this way: tests/unit/shipped-copy.test.ts holds every one to what the exports leave.
 */
const MARKER_ATTRIBUTE = /\s*\bdata-so-(?:part|text)\s*=\s*(?:"[^"]*"|'[^']*'|\{[^{}]*\})/gi;
/** The text hook's line in a bundled definition's $props(), which goes with the markers that called it. */
const TEXT_HOOK_LINE = /^[\t ]*so_text,\r?\n/m;
/** A bundled definition's code as the exports leave it. */
export const unmarkedSource = (source: string): string => source.replace(MARKER_ATTRIBUTE, '').replace(TEXT_HOOK_LINE, '');
const shippedUnmarked = new WeakMap<ComponentDefinition, string>();

/**
 * The definition a first-party theme ships that `def` renders exactly as, with its release, of any first-party theme,
 * not only Foundation's, and of any of its releases on this computer, loaded or kept (shippedCandidates): `def` is
 * that definition (bundledAsIs), or that definition with the editor's markers and text hook taken out of its code and
 * nothing else changed, as a publication carries it (src/main/publication.ts), which shows visitors the same.
 */
function matchRendering(def: ComponentDefinition): Shipped | undefined {
  return renderingMatches(def)[0];
}

/**
 * Every first-party definition `def` renders exactly as (matchRendering), in the order they are looked up in: more than
 * one only when several releases of its theme here ship it alike (an identical section in two releases of one version).
 */
function renderingMatches(def: ComponentDefinition): readonly Shipped[] {
  // Each walk reads every placement's definition: compared once per definition object and the packs loaded.
  const generation = packsGeneration();
  const known = renderings.get(def);
  if (known?.generation === generation && known.source === def.source) return known.matches;
  const matches = shippedCandidates(def).filter((c) => rendersAs(def, c.def));
  renderings.set(def, { generation, source: def.source, matches });
  return matches;
}
const renderings = new WeakMap<ComponentDefinition, { generation: number; source: string | undefined; matches: readonly Shipped[] }>();

/**
 * The definition a first-party theme ships that `def` renders exactly as (matchRendering): its release's own copy, so
 * what it declares is read from there, never from the project's. For reading what a section shows visitors; what the
 * editor may do with one still needs an exact match.
 */
export const bundledRendering = (def: ComponentDefinition): ComponentDefinition | undefined => matchRendering(def)?.def;

/**
 * The first-party releases `def` renders exactly as a definition of (renderingMatches): the release a section a project
 * placed is from, loaded under its theme's ID or kept beside a newer one for the projects that use it (#5350), and any
 * other here that ships it alike. What the plain-HTML check takes the word of (generator/static-pages.ts), and what an
 * exported site's sync is given to read the sections with (main/export.ts). The first is the one its features are read
 * from (bundledRendering).
 */
export const shippedReleases = (def: ComponentDefinition): ThemePack[] => renderingMatches(def).map((m) => m.release);

/** Whether `def` is exactly `shipped`, or `shipped` with the editor's markers and text hook taken out of its code and nothing else changed. */
function rendersAs(def: ComponentDefinition, shipped: ComponentDefinition): boolean {
  if (sameAs(def, shipped)) return true;
  if (typeof shipped.source !== 'string') return false;
  let json = shippedUnmarked.get(shipped);
  if (json === undefined) shippedUnmarked.set(shipped, (json = orderlessJson({ ...shipped, source: unmarkedSource(shipped.source) })));
  return orderlessJson(def) === json;
}

/**
 * Whether `def` renders exactly as a definition a first-party release of Foundation's packs (PACKS) ships:
 * bundledRendering, for the features that read Foundation's markup by its component IDs.
 */
export function rendersAsShipped(def: ComponentDefinition): boolean {
  return fromFoundation(def) && !!bundledRendering(def);
}

/**
 * By component ID, the slots each layout Foundation ships shows once: its markup renders the slot's snippet in one
 * place, inside plain elements, and nowhere else. tests/unit/shipped-copy.test.ts reads each release's Svelte source
 * to hold the list to that. What goes in one shows once wherever the layout does, so the canvas offers to add to it,
 * an empty picture in it takes a drop, and a copy editor may change its words (#1781). The footer's newsletter sign-up
 * shows once too, so its words are a copy editor's as a Signup form's on a page are (#4131).
 */
export const SHIPPED_ONCE_SLOTS: Readonly<Record<string, readonly string[]>> = {
  'layout.section': ['content'],
  'layout.split': ['primary', 'secondary'],
  'shell.footer': ['newsletter']
};
const NONE: readonly string[] = [];

/** The slots `def` shows once (SHIPPED_ONCE_SLOTS), when it is exactly Foundation's layout as it ships (shippedAsIs); none otherwise. */
export function shippedOnceSlots(def: ComponentDefinition): readonly string[] {
  const listed = Object.hasOwn(SHIPPED_ONCE_SLOTS, def.componentId) ? SHIPPED_ONCE_SLOTS[def.componentId] : undefined;
  return listed && shippedAsIs(def) ? listed : NONE;
}

const NO_COPY: readonly string[] = [];

/**
 * The copy a Copy Editor may change on `def`, as its theme declares it (`copyFields`): top-level properties, and
 * `list.field` fields of a list's items. Only for a definition that is exactly one a first-party theme ships
 * (bundledAsIs), read from the loaded release's copy; none otherwise, whatever the project's copy declares. The copy
 * editor still checks each one's type and placement.
 */
export function bundledCopyFields(def: ComponentDefinition): readonly string[] {
  return bundledAsIs(def)?.copyFields ?? NO_COPY;
}

/**
 * How `def` paints its text, as its theme declares it (`paint`, shared/section-paint.ts), when it renders exactly as a
 * section a first-party theme ships (bundledRendering), read from the loaded release's copy; none otherwise.
 */
export const bundledPaint = (def: ComponentDefinition): PaintNode | undefined => bundledRendering(def)?.paint;

/**
 * The picture parts `def` draws in a frame that clips them, as its theme declares them (`clippedPictures`), when it is
 * exactly one a first-party theme ships (bundledAsIs), read from the loaded release's copy; none otherwise.
 */
export function bundledClippedPictures(def: ComponentDefinition): readonly string[] {
  return bundledAsIs(def)?.clippedPictures ?? NO_COPY;
}
