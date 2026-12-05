/**
 * Every component a project has or can use, in one list (#3460): the author's own, the shared header and footer, the
 * theme components the site has installed, the rest of its theme's catalogue, and the personal library. For each, its
 * kind, where it came from, where it is used and how far that reaches, and (for a theme's) whether the theme has a newer
 * version it can take. Insert's Your components and its saved components read their lists from here.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { SavedComponent } from '@shared/api';
import type { ThemeUpdates } from '@engine/theme-updates';
import { placesOf } from '@engine/tree';
import { dependentsOf } from '@engine/definitions';
import { getTheme } from '@catalogue/index';
import { reachOf } from './component-reach';

/**
 * Where a component comes from: the author's own (`own`, the assistant's included), the shared header and footer
 * (`shell`, the theme's and the project's own copies), the theme components the site has installed (`theme`), the rest
 * of the active theme's catalogue (`catalogue`), and the personal library, saved across projects (`saved`).
 */
export type LibrarySource = 'own' | 'shell' | 'theme' | 'catalogue' | 'saved';

/** The groups, in the order the library lists them. */
export const LIBRARY_SOURCES: readonly LibrarySource[] = ['own', 'shell', 'theme', 'catalogue', 'saved'];

/** How often a component is placed, in the Inspector's words: "once", "3 times". */
export const usedTimes = (n: number) => (n === 1 ? 'once' : `${n} times`);

/** Where a component is used, as Insert says it: the row's one line, the menu's heading, and the preview's list. */
export interface ComponentUsage {
  count: number;
  /** "Used 2 times", "Not used", "Needed by code". */
  short: string;
  /** Where, compactly: "Home, About", "Shared footer", "4 places". */
  where: string;
  status: 'used' | 'needed' | 'unused';
  /** Each place, in site order, for the preview: "Home", "About (2)", "Shared footer". */
  places: string[];
}

/** Where a component the project has is used: its placements, or the code that needs it when it has none. */
export function usageOf(st: ProjectState, definitionId: string, places = placesOf(st, definitionId)): ComponentUsage {
  const count = places.reduce((n, p) => n + p.nodeIds.length, 0);
  const named = places.map((p) => (p.owner.kind === 'shell' ? `Shared ${p.label.toLowerCase()}` : p.owner.kind === 'component' ? `In ${p.label}` : p.label));
  // The row's version is short and never cut mid-list: "Footer", "Home +1".
  const brief = places.map((p, i) => (p.owner.kind === 'shell' ? p.label : named[i]));
  const where = brief.length > 1 ? `${brief[0]} +${brief.length - 1}` : (brief[0] ?? '');
  const listed = named.map((n, i) => (places[i].nodeIds.length > 1 ? `${n} (${places[i].nodeIds.length})` : n));
  if (count) return { count, short: `Used ${usedTimes(count)}`, where, status: 'used', places: listed };
  if (dependentsOf(st, definitionId).length) return { count, short: 'Needed by code', where: '', status: 'needed', places: [] };
  return { count, short: 'Not used', where: '', status: 'unused', places: [] };
}

/** Where a component came from, as far as the project knows. More than one can hold: an imported copy the assistant made. */
export interface ComponentLineage {
  /** The component it is a separate copy of (Make unique, Duplicate, a theme design edited everywhere), while the project still has it. */
  copyOf?: { id: string; name: string; owner: ComponentDefinition['owner'] };
  /** Brought in from a component package (or the personal library): the ID it had in the project it came from. */
  importedFrom?: string;
  /** Made by the assistant. */
  ai?: true;
}

/** Where a definition came from, read from its provenance. */
export function lineageOf(st: ProjectState, def: ComponentDefinition): ComponentLineage {
  const p = def.provenance;
  const from = p?.forkedFrom && Object.hasOwn(st.components, p.forkedFrom) ? st.components[p.forkedFrom] : undefined;
  return {
    ...(from ? { copyOf: { id: from.id, name: from.name, owner: from.owner } } : {}),
    ...(p?.importedFrom ? { importedFrom: p.importedFrom } : {}),
    ...(p?.createdBy === 'ai' ? { ai: true as const } : {})
  };
}

/**
 * Whether the theme has a newer version of an installed theme component: one it can take (`available`), one held back
 * and why (`kept`, see themeUpdates), or none (`current`).
 */
export type ComponentUpdate = { status: 'available' } | { status: 'kept'; reason: string } | { status: 'current' };

interface EntryBase {
  /** Unique across the library: `def:` and the definition ID for one the project has, `theme:` and the theme's for one it hasn't installed, `saved:` and the library's ID. */
  key: string;
  name: string;
  description: string;
  kind: ComponentDefinition['kind'];
  lineage: ComponentLineage;
}

/** A component the project has: its own, the header and footer, or an installed theme component. */
export interface InstalledEntry extends EntryBase {
  source: 'own' | 'shell' | 'theme';
  def: ComponentDefinition;
  /** Where it is placed. Worked out when first read. */
  readonly usage: ComponentUsage;
  /** How far its placements reach (reachOf). Worked out when first read. */
  readonly reach: ReturnType<typeof reachOf>;
  /** A theme component's update, when the project's theme updates were given (a read-only project has none). */
  update?: ComponentUpdate;
}

/** A component of the active theme the project has not installed: placed nowhere yet. */
export interface CatalogueEntry extends EntryBase {
  source: 'catalogue';
  /** The theme's own definition. */
  def: ComponentDefinition;
}

/** A component in the personal library, as listed for this project. Its kind is its own (the one it was saved as). */
export interface SavedEntry extends EntryBase {
  source: 'saved';
  saved: SavedComponent;
}

/** One component in the library. */
export type LibraryEntry = InstalledEntry | CatalogueEntry | SavedEntry;

export interface LibraryInput {
  /** The personal library as listed for this project (api.project.savedComponents), kept in its order. */
  saved?: readonly SavedComponent[];
  /** The project's theme updates, as the snapshot carries them. */
  updates?: ThemeUpdates;
  /** Only these groups: what is not asked for is not worked out. */
  sources?: readonly LibrarySource[];
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/** Which group a definition the project has belongs to. */
export function sourceOf(def: ComponentDefinition): InstalledEntry['source'] {
  if (def.category === 'shell') return 'shell';
  return def.owner === 'project' ? 'own' : 'theme';
}

/**
 * What placesOf finds of each definition in one state, and the usage and reach worked out from it, each only once
 * asked for: Insert asks again on every keystroke, and a caller that only lists names never walks the trees.
 */
const placed = new WeakMap<ProjectState, Map<string, { places: ReturnType<typeof placesOf>; usage?: ComponentUsage; reach?: ReturnType<typeof reachOf> }>>();
function placementsOf(st: ProjectState, id: string) {
  let known = placed.get(st);
  if (!known) placed.set(st, (known = new Map()));
  let out = known.get(id);
  if (!out) known.set(id, (out = { places: placesOf(st, id) }));
  return out;
}

function installed(st: ProjectState, def: ComponentDefinition, updates: ThemeUpdates | undefined): InstalledEntry {
  const kept = def.owner === 'theme' ? updates?.kept.find((k) => k.id === def.id) : undefined;
  const update: ComponentUpdate | undefined =
    def.owner !== 'theme' || !updates ? undefined : updates.available.some((u) => u.id === def.id) ? { status: 'available' } : kept ? { status: 'kept', reason: kept.reason } : { status: 'current' };
  return {
    key: `def:${def.id}`,
    source: sourceOf(def),
    name: def.name,
    description: def.description ?? '',
    kind: def.kind,
    def,
    lineage: lineageOf(st, def),
    get usage() {
      const p = placementsOf(st, def.id);
      return (p.usage ??= usageOf(st, def.id, p.places));
    },
    get reach() {
      const p = placementsOf(st, def.id);
      return (p.reach ??= reachOf(st, p.places));
    },
    ...(update ? { update } : {})
  };
}

/**
 * The library of a project: every component the project has, a group at a time and each by name, then the active
 * theme's components it has not installed, by name, then the personal library in the order it was listed. The shared
 * header and footer are listed (though never inserted), and code components whatever Developer mode says:
 * filterLibrary narrows it.
 */
export function componentLibrary(st: ProjectState, input: LibraryInput = {}): LibraryEntry[] {
  const want = new Set(input.sources ?? LIBRARY_SOURCES);
  const defs = Object.values(st.components)
    .filter((d) => want.has(sourceOf(d)))
    .sort(byName);
  const out: LibraryEntry[] = (['own', 'shell', 'theme'] as const).flatMap((source) => defs.filter((d) => sourceOf(d) === source).map((d) => installed(st, d, input.updates)));
  if (want.has('catalogue'))
    for (const def of getTheme(st.site.themeId)
      .components.filter((c) => c.category !== 'shell' && !Object.hasOwn(st.components, c.id))
      .sort(byName))
      out.push({ key: `theme:${def.id}`, source: 'catalogue', name: def.name, description: def.description ?? '', kind: def.kind, def, lineage: {} });
  if (want.has('saved'))
    for (const saved of input.saved ?? []) out.push({ key: `saved:${saved.id}`, source: 'saved', name: saved.name, description: saved.description ?? '', kind: saved.kind, saved, lineage: {} });
  return out;
}

/** A narrower view of the library: some groups, some kinds, some usage. Each one left out narrows nothing. */
export interface LibraryFilter {
  sources?: readonly LibrarySource[];
  kinds?: readonly ComponentDefinition['kind'][];
  /** By usage status. One with no placements here (the theme's catalogue, the personal library) is `unused`. */
  usage?: readonly ComponentUsage['status'][];
}

export function filterLibrary<E extends LibraryEntry>(entries: readonly E[], f: LibraryFilter): E[] {
  return entries.filter((e) => (!f.sources || f.sources.includes(e.source)) && (!f.kinds || f.kinds.includes(e.kind)) && (!f.usage || f.usage.includes('usage' in e ? e.usage.status : 'unused')));
}

/** A row of the library as a list shows it: an entry, and whether it sits one step in, under the one it was copied from. */
export interface LibraryRow<E extends LibraryEntry = LibraryEntry> {
  entry: E;
  depth: 0 | 1;
}

/**
 * The library's fork families, as Insert groups them: a separate copy (Make unique, Duplicate) sits one step in under
 * the nearest component it was copied from, through copies of copies, that is in the same list and the same group.
 * Copies of copies sit one step in too, after their own original. Families keep the groups' order and read by name; a
 * copy whose original is not listed (hidden code, a theme design) starts a family of its own. The family a copy sits in
 * can be further back than the one its lineage names, when that one is not listed.
 */
export function forkFamilies<E extends LibraryEntry>(entries: readonly E[], st: ProjectState): LibraryRow<E>[] {
  const listed = new Map(entries.filter((e) => e.source !== 'catalogue' && e.source !== 'saved').map((e) => [(e as InstalledEntry).def.id, e]));
  const parentOf = (e: E) => {
    if (e.source === 'catalogue' || e.source === 'saved') return undefined;
    const seen = new Set<string>();
    for (let f = (e as InstalledEntry).def.provenance?.forkedFrom; f && !seen.has(f); f = Object.hasOwn(st.components, f) ? st.components[f].provenance?.forkedFrom : undefined) {
      if (listed.get(f)?.source === e.source) return f;
      seen.add(f);
    }
    return undefined;
  };
  const copies = new Map<string, E[]>();
  const roots: E[] = [];
  for (const e of entries) {
    const from = parentOf(e);
    if (from) copies.set(from, [...(copies.get(from) ?? []), e]);
    else roots.push(e);
  }
  const out: LibraryRow<E>[] = [];
  const shown = new Set<E>();
  const visit = (e: E, depth: 0 | 1) => {
    if (shown.has(e)) return;
    shown.add(e);
    out.push({ entry: e, depth });
    const own = e.source === 'catalogue' || e.source === 'saved' ? [] : (copies.get((e as InstalledEntry).def.id) ?? []);
    for (const c of [...own].sort(byName)) visit(c, 1);
  };
  const group = (e: E) => LIBRARY_SOURCES.indexOf(e.source);
  // Roots by group, then by name, except the personal library, which keeps the order it was listed in.
  for (const e of roots.map((e, i) => ({ e, i })).sort((a, b) => group(a.e) - group(b.e) || (a.e.source === 'saved' ? a.i - b.i : byName(a.e, b.e)))) visit(e.e, 0);
  // Copies of each other (a hand edit) have no listed original: each starts a family of its own rather than vanish.
  for (const e of [...entries].sort((a, b) => group(a) - group(b) || byName(a, b))) visit(e, 0);
  return out;
}

/**
 * The project's own components that can be inserted, by name, as Insert, a + on the canvas and the command menu list
 * them (projectInsertDefinitions): not the shared header and footer, and code components only in Developer mode.
 */
export function insertableOwn(st: ProjectState, developerMode: boolean): InstalledEntry[] {
  return filterLibrary(componentLibrary(st, { sources: ['own'] }), { kinds: developerMode ? undefined : ['managed'] }) as InstalledEntry[];
}

/** The personal library's components that can be inserted, in its order: one that would bring code only in Developer mode. */
export function insertableSaved(st: ProjectState, saved: readonly SavedComponent[], developerMode: boolean): SavedEntry[] {
  return (componentLibrary(st, { sources: ['saved'], saved }) as SavedEntry[]).filter((e) => developerMode || !e.saved.code);
}
