/**
 * The Components tab (#3469): the component library (component-library.ts) as the tab lists it. Four groups (the
 * author's own with their fork families, the header and footer, the theme's components, and the personal library),
 * each card's one badge and reach line, and the search and filters that narrow them.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { CATEGORY_LABELS } from '@catalogue/index';
import { matchesWords } from './page-switch';
import { forkFamilies, type LibraryEntry, type LibraryRow } from './component-library';
import { mixesThemes, themeToName } from './theme-source';
import { isRemoteOpening } from './remote-snapshot';

/**
 * Whether the tab offers what makes or changes a component's definition (#3472): creating one, and the card actions
 * to come (Copy, Edit with AI, Make an editable copy, rename, delete). Only over this computer's own project: a live
 * session's guest browses the host's components read-only, whatever its role, and each action still answers to the
 * project's own state (a read-only project).
 */
export const definitionActionsOffered = (snapshot: { workspaceKey: string } | null | undefined): boolean => !!snapshot && !isRemoteOpening(snapshot.workspaceKey);

/** The tab's groups, in its order. The theme's group holds both its installed components and the rest of its catalogue. */
export type ComponentsGroupId = 'own' | 'shell' | 'theme' | 'saved';

export const COMPONENTS_GROUPS: readonly { id: ComponentsGroupId; label: string }[] = [
  { id: 'own', label: 'Your components' },
  { id: 'shell', label: 'Header and footer' },
  { id: 'theme', label: 'Theme components' },
  { id: 'saved', label: 'Saved across projects' }
];

const groupOf = (e: LibraryEntry): ComponentsGroupId => (e.source === 'catalog' ? 'theme' : e.source);

/** What the filters keep: everything, what this site uses, what it doesn't, what the AI made, or code (Developer mode only). */
export type ComponentsFilter = 'all' | 'used' | 'unused' | 'ai' | 'code';

/** The filters offered, in order: Code only in Developer mode. */
export const componentsFilters = (developerMode: boolean): readonly { id: ComponentsFilter; label: string }[] => [
  { id: 'all', label: 'All' },
  { id: 'used', label: 'In use' },
  { id: 'unused', label: 'Unused' },
  { id: 'ai', label: 'Made with AI' },
  ...(developerMode ? [{ id: 'code' as const, label: 'Code' }] : [])
];

/**
 * Whether this site uses a component: placed somewhere, or needed by code that is. The theme's catalogue and the
 * personal library are placed nowhere here until they are installed.
 */
export const inUse = (e: LibraryEntry): boolean => 'usage' in e && e.usage.status !== 'unused';

/** Whether a component passes a filter. Code outside Developer mode is no filter at all: the menu doesn't offer it. */
export function passesFilter(e: LibraryEntry, f: ComponentsFilter, developerMode: boolean): boolean {
  switch (f) {
    case 'used':
      return inUse(e);
    case 'unused':
      return !inUse(e);
    case 'ai':
      return !!e.lineage.ai;
    case 'code':
      return !developerMode || e.kind === 'code';
    default:
      return true;
  }
}

/** The words a component is found by: its name, its description, its tags and its category, by its key and its label. */
export function searchText(e: LibraryEntry): string {
  const def = e.source === 'saved' ? undefined : e.def;
  // A project's documents are read as they are stored (a hand edit can leave anything here): only words are searched.
  const word = (v: unknown) => (typeof v === 'string' ? v : '');
  const category = word(def?.category ?? (e.source === 'saved' ? e.saved.category : undefined));
  const tags: unknown = def?.tags ?? (e.source === 'saved' ? e.saved.tags : undefined);
  const words = Array.isArray(tags) ? tags.map(word) : [];
  return [word(e.name), word(e.description), ...words, category, category && Object.hasOwn(CATEGORY_LABELS, category) ? CATEGORY_LABELS[category] : ''].join(' ');
}

/** A card's one badge, and the tone it is drawn in. */
export interface ComponentBadge {
  kind: 'update' | 'ai' | 'code' | 'theme-copy' | 'unused';
  label: string;
  tone: 'accent' | 'plum' | 'neutral' | 'amber';
}

/**
 * The one badge a card shows, the first that holds. A theme component (its header and footer among them) says only
 * that the theme has an update for it.
 * One of the author's own says that the AI made it, that it is code, that it is a copy of one of the theme's designs,
 * or that it is placed nowhere; a saved one only the first two, and the header and footer only the third. Most
 * cards have none.
 */
export function badgeOf(e: LibraryEntry): ComponentBadge | null {
  // The theme's own header and footer are offered its updates too.
  if ('update' in e && e.update?.status === 'available') return { kind: 'update', label: 'Update available', tone: 'accent' };
  if (e.source === 'theme' || e.source === 'catalog') return null;
  const mine = e.source === 'own' || e.source === 'saved';
  if (mine && e.lineage.ai) return { kind: 'ai', label: 'Made with AI', tone: 'plum' };
  if (mine && e.kind === 'code') return { kind: 'code', label: 'Code', tone: 'neutral' };
  const from = e.lineage.copyOf;
  if (e.source !== 'saved' && from?.owner === 'theme' && from.name) return { kind: 'theme-copy', label: `Copy of the theme’s ${from.name}`, tone: 'neutral' };
  if (e.source === 'own' && !inUse(e)) return { kind: 'unused', label: 'Unused', tone: 'amber' };
  return null;
}

/** The theme a theme component came from, named only where two themes could be confused or its theme is gone (#3802). */
export function themeNote(e: LibraryEntry, st: ProjectState): string | undefined {
  if (e.source === 'saved' || e.source === 'own') return undefined;
  const src = themeToName(st, e.def);
  return src ? (src.removed ? `${src.name} (theme not installed)` : src.name) : undefined;
}

/** A card's reach line: how far its placements reach ("3 placements on 2 pages"), or where it stands when it has none. */
export function reachLine(e: LibraryEntry): string {
  if (e.source === 'catalog') return 'Not on this site yet';
  if (e.source === 'saved') return e.saved.from ? `Saved from ${e.saved.from}` : 'In your library';
  if (e.usage.status === 'needed') return e.usage.short;
  return e.reach.text;
}

export interface ComponentsQuery {
  /** What is typed in the search. */
  query: string;
  filter: ComponentsFilter;
  /** The theme group's own In use toggle: only the theme components this site uses. */
  themeInUse: boolean;
  developerMode: boolean;
}

export interface ComponentsGroup {
  id: ComponentsGroupId;
  label: string;
  rows: LibraryRow[];
  /** How many components the group has before the search and filters narrow it. */
  total: number;
}

/**
 * The tab's groups, each narrowed by the search and filters, in their order. Your components keep their fork families
 * (a copy one step in under its original, or a family of its own when its original is narrowed out); the theme's
 * installed components and the rest of its catalogue read as one list, by name; the personal library keeps its order.
 */
export function componentsView(library: readonly LibraryEntry[], st: ProjectState, q: ComponentsQuery): ComponentsGroup[] {
  const kept = library.filter((e) => passesFilter(e, q.filter, q.developerMode) && matchesWords(q.query, `${searchText(e)} ${themeNote(e, st) ?? ''}`) && (!q.themeInUse || groupOf(e) !== 'theme' || inUse(e)));
  const mixed = mixesThemes(st);
  const notes = new Map(library.map((e) => [e, themeNote(e, st)]));
  return COMPONENTS_GROUPS.map(({ id, label }) => {
    const here = kept.filter((e) => groupOf(e) === id);
    const rows: LibraryRow[] =
      id === 'own'
        ? forkFamilies(here, st)
        : id === 'theme'
          ? [...here].sort((a, b) => (mixed ? (notes.get(a) ?? '').localeCompare(notes.get(b) ?? '') : 0) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })).map((entry) => ({ entry, depth: 0 as const }))
          : here.map((entry) => ({ entry, depth: 0 as const }));
    return { id, label, rows, total: library.filter((e) => groupOf(e) === id).length };
  });
}

/** One component a card's Copy can copy: its definition ID (a theme's not installed yet included) and its name. */
export interface CopyTarget {
  definitionId: string;
  name: string;
}

/**
 * What a card's Copy does (#3473): copies its component, or asks which to copy when the author has a version of their
 * own of a theme's component (an editable copy, or a design rebuilt from it): the theme's original, or theirs. Or why
 * it copies nothing: the header and footer are shared by the pages that show them, and a saved component is not on
 * this site until it is inserted.
 */
export type CardCopy = { kind: 'copy'; target: CopyTarget } | { kind: 'choose'; original: CopyTarget; versions: CopyTarget[] } | { kind: 'refused'; reason: string };

export function cardCopy(e: LibraryEntry, versions: ReadonlyMap<string, readonly ComponentDefinition[]>): CardCopy {
  if (e.source === 'saved') return { kind: 'refused', reason: 'Saved components are copied once they are on this site. Insert it from Insert first.' };
  if (e.source === 'shell') return { kind: 'refused', reason: 'The header and footer are shared by every page that shows them, so they aren’t copied.' };
  const target = { definitionId: e.def.id, name: e.name };
  const own = e.source === 'own' ? [] : (versions.get(e.def.id) ?? []);
  return own.length ? { kind: 'choose', original: target, versions: own.map((d) => ({ definitionId: d.id, name: d.name })) } : { kind: 'copy', target };
}

/**
 * What a theme component's card says when the author has a version of their own of it (#3473): its name when there is
 * one, how many otherwise. Null for any other card.
 */
export function editedNote(e: LibraryEntry, versions: ReadonlyMap<string, readonly ComponentDefinition[]>): string | null {
  if (e.source !== 'theme' && e.source !== 'catalog') return null;
  const own = versions.get(e.def.id) ?? [];
  if (!own.length) return null;
  return own.length === 1 ? `You have an edited version: ${own[0].name}` : `You have ${own.length} edited versions`;
}
