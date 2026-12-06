/**
 * The Components tab (#3469): the component library (component-library.ts) as the tab lists it. Four groups (the
 * author's own with their fork families, the header and footer, the personal library, and the theme's components, last
 * as the longest), each card's one badge and reach line, and the search and filters that narrow them.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { CATEGORY_LABELS, findTheme } from '@catalogue/index';
import { matchesWords } from './page-switch';
import { forkFamilies, type LibraryEntry, type LibraryRow } from './component-library';
import { mixesThemes, themeToName } from './theme-source';
import { isRemoteOpening } from '@shared/remote-snapshot';

/**
 * Whether the tab offers what makes or changes a component's definition (#3472): creating one, and the card actions
 * to come (Copy, Edit with AI, Make an editable copy, rename, delete). Only over this computer's own project: a live
 * session's guest browses the host's components read-only, whatever its role, and each action still answers to the
 * project's own state (a read-only project).
 */
export const definitionActionsOffered = (snapshot: { workspaceKey: string } | null | undefined): boolean =>
  !!snapshot && !isRemoteOpening(snapshot.workspaceKey);

/**
 * The tab's groups, in its order. The theme's group holds both its installed components and the rest of its catalogue:
 * the longest by far, it comes last, so the author's own library is never below the whole of a theme's catalogue.
 */
export type ComponentsGroupId = 'own' | 'shell' | 'theme' | 'saved';

export const COMPONENTS_GROUPS: readonly { id: ComponentsGroupId; label: string }[] = [
  { id: 'own', label: 'Your components' },
  { id: 'shell', label: 'Header and footer' },
  { id: 'saved', label: 'Saved across projects' },
  { id: 'theme', label: 'Theme components' }
];

const groupOf = (e: LibraryEntry): ComponentsGroupId => (e.source === 'catalog' ? 'theme' : e.source);

/**
 * What the filters keep: everything, what this site uses, what it doesn't, what the AI made, code (Developer mode
 * only), or one kind of component (its category: heroes, social proof, shop…).
 */
export type ComponentsFilter = 'all' | 'used' | 'unused' | 'ai' | 'code' | `kind:${string}`;

/** The filters offered, in order: Code only in Developer mode. Use is this site's, said so. */
export const componentsFilters = (developerMode: boolean): readonly { id: ComponentsFilter; label: string }[] => [
  { id: 'all', label: 'All' },
  { id: 'used', label: 'In use on this site' },
  { id: 'unused', label: 'Unused on this site' },
  { id: 'ai', label: 'Made with AI' },
  ...(developerMode ? [{ id: 'code' as const, label: 'Code' }] : [])
];

/** A component's kind, by its category: the definition's, or the saved component's. */
const kindOf = (e: LibraryEntry): string => {
  const c: unknown = e.source === 'saved' ? e.saved.category : e.def.category;
  return typeof c === 'string' ? c : '';
};

/**
 * The kinds the tab can be narrowed to, to browse by what a component is for rather than its name: each kind among
 * the components listed (the header and footer aside), in the catalogue's order, by its label.
 */
export function componentsKinds(library: readonly LibraryEntry[]): readonly { id: ComponentsFilter; label: string }[] {
  const present = new Set(library.filter((e) => e.source !== 'shell').map(kindOf));
  return Object.entries(CATEGORY_LABELS)
    .filter(([key]) => present.has(key))
    .map(([key, label]) => ({ id: `kind:${key}` as const, label }));
}

/**
 * Whether this site uses a component: placed somewhere, or needed by code that is. The theme's catalogue and the
 * personal library are placed nowhere here until they are installed.
 */
export const inUse = (e: LibraryEntry): boolean => 'usage' in e && e.usage.status !== 'unused';

/**
 * Whether a component passes a filter. Code outside Developer mode is no filter at all: the menu doesn't offer it. Use
 * is this site's: the personal library, saved across projects, is neither used nor unused here, so both leave it out.
 */
export function passesFilter(e: LibraryEntry, f: ComponentsFilter, developerMode: boolean): boolean {
  switch (f) {
    case 'used':
      return inUse(e);
    case 'unused':
      // What the site has and places nowhere: a list to clean up, never the theme's uninstalled catalogue.
      return 'usage' in e && !inUse(e);
    case 'ai':
      return !!e.lineage.ai;
    case 'code':
      return !developerMode || e.kind === 'code';
    case 'all':
      return true;
    default:
      return kindOf(e) === f.slice('kind:'.length);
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
  return [
    word(e.name),
    word(e.description),
    ...words,
    category,
    category && Object.hasOwn(CATEGORY_LABELS, category) ? CATEGORY_LABELS[category] : ''
  ].join(' ');
}

/** A card's one badge, and the tone it is drawn in. */
export interface ComponentBadge {
  kind: 'update' | 'ai' | 'code' | 'theme-copy';
  label: string;
  tone: 'amber' | 'neutral';
}

/**
 * The one badge a card shows, the first that holds. A theme component (its header and footer among them) says only
 * that the theme has an update for it, the one badge that asks for something, in amber (as Needs review does: the
 * accent is selection and focus).
 * One of the author's own says that the AI made it, that it is code, or that it is a copy of one of the theme's designs;
 * a saved one only the first two, and the header and footer only the third. Those say what a component is, so they are
 * the neutral badge (tokens.css: AI has no hue of its own). One placed nowhere says so on its reach line. Most cards
 * have none.
 */
export function badgeOf(e: LibraryEntry, developerMode = true): ComponentBadge | null {
  // The theme's own header and footer are offered its updates too.
  if ('update' in e && e.update?.status === 'available') return { kind: 'update', label: 'Update available', tone: 'amber' };
  if (e.source === 'theme' || e.source === 'catalog') return null;
  const mine = e.source === 'own' || e.source === 'saved';
  if (mine && e.lineage.ai) return { kind: 'ai', label: 'Made with AI', tone: 'neutral' };
  // That a component is code is Developer mode's to say: outside it, a code component reads as any other.
  if (mine && e.kind === 'code' && developerMode) return { kind: 'code', label: 'Code', tone: 'neutral' };
  const from = e.lineage.copyOf;
  if (e.source !== 'saved' && from?.owner === 'theme' && from.name)
    return { kind: 'theme-copy', label: `Copy of the theme’s ${from.name}`, tone: 'neutral' };
  return null;
}

/** The theme a theme component came from, named only where two themes could be confused or its theme is gone (#3802). */
export function themeNote(e: LibraryEntry, st: ProjectState): string | undefined {
  if (e.source === 'saved' || e.source === 'own') return undefined;
  const src = themeToName(st, e.def);
  return src ? (src.removed ? `${src.name} (theme not installed)` : src.name) : undefined;
}

/**
 * A card's reach line: how far its placements reach, or where it stands when it has none, short enough to keep its
 * line whole beside the card's actions at the rail's default width. One placed once on each page it is on says only
 * the pages ("On 2 pages"); the placements are said when there are more of them ("3 placements on 2 pages"). One in
 * the shared header or footer says only that it shows on every page (and how many placements, past one). A theme
 * component placed nowhere reads the same whether or not the project holds a copy of its definition yet: to the author,
 * either way it is not on the site.
 */
export function reachLine(e: LibraryEntry): string {
  // One the site doesn't have yet, listed under the theme's other components: what it is, its description's opening.
  if (e.source === 'catalog') return firstClause(e.description) || 'Not on this site yet';
  if (e.source === 'theme' && e.usage.status === 'unused') return 'Not on this site yet';
  // Under its group's heading, which says it is saved: where from.
  if (e.source === 'saved') return e.saved.from ? `From ${e.saved.from}` : 'In your library';
  if (e.usage.status === 'needed') return e.usage.short;
  const r = e.reach;
  if (r.everyPage) return r.placements > 1 ? `${r.placements} placements, on every page` : 'On every page';
  if (!r.placements) return 'Not used yet';
  if (r.placements === r.pages && r.appears === r.placements) return `On ${r.pages} ${r.pages === 1 ? 'page' : 'pages'}`;
  return r.text;
}

/** A description's opening clause, the part a one-line card has room for: "A type-only introduction". */
function firstClause(text: string): string {
  const t = text.trim();
  const cut = t.search(/[:.;]/);
  return (cut > 0 ? t.slice(0, cut) : t).trim();
}

export interface ComponentsQuery {
  /** What is typed in the search. */
  query: string;
  filter: ComponentsFilter;
  developerMode: boolean;
}

/**
 * One part of the theme group: the theme components the site uses (`site`), then the rest of the theme's catalogue a
 * category at a time, in Insert's order and words. One the project holds but places nowhere (installed by an editable
 * copy, or left by a removal) is with its category: to the author it is not on the site.
 */
export interface ComponentsSection {
  id: string;
  label: string;
  rows: LibraryRow[];
}

export interface ComponentsGroup {
  id: ComponentsGroupId;
  label: string;
  rows: LibraryRow[];
  /** How many components the group has before the search and filters narrow it. */
  total: number;
  /** The theme group's parts, its rows in the same order; undefined for the other groups. */
  sections?: ComponentsSection[];
}

/** The catalogue's categories in the order Insert offers them; any other category after these, by name. */
const CATEGORY_ORDER = ['hero', 'content', 'media', 'social-proof', 'conversion', 'commerce', 'layout'];
const categoryRank = (c: string) => {
  const i = CATEGORY_ORDER.indexOf(c);
  return i < 0 ? CATEGORY_ORDER.length : i;
};
const categoryLabel = (c: string) =>
  Object.hasOwn(CATEGORY_LABELS, c) ? CATEGORY_LABELS[c] : c ? c.charAt(0).toUpperCase() + c.slice(1).replace(/-/g, ' ') : 'Other';

/**
 * The theme group's parts: what the site uses first, then the rest by category. Empty parts are left out. While
 * something is searched for, the parts holding a component of that name come first, each keeping its place among them.
 */
function themeSections(rows: readonly LibraryRow[], named?: (e: LibraryEntry) => boolean): ComponentsSection[] {
  const onSite = (r: LibraryRow) => r.entry.source === 'theme' && inUse(r.entry);
  const site = rows.filter(onSite);
  const byCategory = new Map<string, LibraryRow[]>();
  for (const r of rows) {
    if (onSite(r)) continue;
    const c = kindOf(r.entry);
    byCategory.set(c, [...(byCategory.get(c) ?? []), r]);
  }
  const categories = [...byCategory.keys()].sort(
    (a, b) => categoryRank(a) - categoryRank(b) || categoryLabel(a).localeCompare(categoryLabel(b))
  );
  const parts = [
    ...(site.length ? [{ id: 'site', label: 'On this site', rows: site }] : []),
    ...categories.map((c) => ({ id: `category:${c || 'other'}`, label: categoryLabel(c), rows: byCategory.get(c)! }))
  ];
  if (!named) return parts;
  const hit = (sec: ComponentsSection) => sec.rows.some((r) => named(r.entry));
  return [...parts.filter(hit), ...parts.filter((sec) => !hit(sec))];
}

/**
 * The tab's groups, each narrowed by the search and filters, in their order. Your components keep their fork families
 * (a copy one step in under its original, or a family of its own when its original is narrowed out); the theme's
 * installed components come first, then the rest of its catalogue by category, each part by name; the personal library
 * keeps its order. A theme's component is found by its theme's name too, which the tab shows over its group. While something is searched for, a group's components whose names match come first, then those found by their
 * description, tags or category, each part in the group's own order (a family moves with its original).
 */
export function componentsView(library: readonly LibraryEntry[], st: ProjectState, q: ComponentsQuery): ComponentsGroup[] {
  const siteTheme = findTheme(st.site.themeId)?.name ?? '';
  const themeWords = (e: LibraryEntry) => themeNote(e, st) ?? (e.source === 'theme' || e.source === 'catalog' ? siteTheme : '');
  const kept = library.filter(
    (e) => passesFilter(e, q.filter, q.developerMode) && matchesWords(q.query, `${searchText(e)} ${themeWords(e)}`)
  );
  const mixed = mixesThemes(st);
  const notes = new Map(library.map((e) => [e, themeNote(e, st)]));
  const named = (e: LibraryEntry) => matchesWords(q.query, e.name);
  // By name; on a site that mixes themes, by theme first, so each theme's components read together.
  const inOrder = (a: LibraryEntry, b: LibraryEntry) =>
    (mixed ? (notes.get(a) ?? '').localeCompare(notes.get(b) ?? '') : 0) ||
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  return COMPONENTS_GROUPS.map(({ id, label }) => {
    const here = kept.filter((e) => groupOf(e) === id);
    const ordered: LibraryRow[] =
      id === 'own'
        ? forkFamilies(here, st)
        : id === 'theme'
          ? [...here].sort(inOrder).map((entry) => ({ entry, depth: 0 as const }))
          : here.map((entry) => ({ entry, depth: 0 as const }));
    const rows = q.query.trim() ? nameMatchesFirst(ordered, named) : ordered;
    const total = library.filter((e) => groupOf(e) === id).length;
    if (id !== 'theme') return { id, label, rows, total };
    const sections = themeSections(rows, q.query.trim() ? named : undefined);
    return { id, label, rows: sections.flatMap((sec) => sec.rows), total, sections };
  });
}

/** Rows whose family's name matches first, keeping the order within each part; a copy stays under its original. */
function nameMatchesFirst(rows: readonly LibraryRow[], named: (e: LibraryEntry) => boolean): LibraryRow[] {
  const families: LibraryRow[][] = [];
  for (const r of rows) {
    if (r.depth === 0 || !families.length) families.push([r]);
    else families[families.length - 1].push(r);
  }
  const hit = (f: LibraryRow[]) => f.some((r) => named(r.entry));
  return [...families.filter(hit), ...families.filter((f) => !hit(f))].flat();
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
export type CardCopy =
  | { kind: 'copy'; target: CopyTarget }
  | { kind: 'choose'; original: CopyTarget; versions: CopyTarget[] }
  | { kind: 'refused'; reason: string };

export function cardCopy(e: LibraryEntry, versions: ReadonlyMap<string, readonly ComponentDefinition[]>): CardCopy {
  if (e.source === 'saved')
    return { kind: 'refused', reason: 'Saved components are copied once they are on this site. Insert it from Insert first.' };
  if (e.source === 'shell')
    return { kind: 'refused', reason: 'The header and footer are shared by every page that shows them, so they aren’t copied.' };
  const target = { definitionId: e.def.id, name: e.name };
  const own = e.source === 'own' ? [] : (versions.get(e.def.id) ?? []);
  return own.length
    ? { kind: 'choose', original: target, versions: own.map((d) => ({ definitionId: d.id, name: d.name })) }
    : { kind: 'copy', target };
}

/**
 * What a theme component's card says when the author has a version of their own of it (#3473), in the words Copy's
 * choice uses: its name when it has one of its own, how many otherwise. Null for any other card.
 */
export function editedNote(e: LibraryEntry, versions: ReadonlyMap<string, readonly ComponentDefinition[]>): string | null {
  if (e.source !== 'theme' && e.source !== 'catalog') return null;
  const own = versions.get(e.def.id) ?? [];
  if (!own.length) return null;
  if (own.length > 1) return `You have ${own.length} edited copies`;
  return own[0].name === e.name ? 'You have an edited copy' : `Your edited copy: ${own[0].name}`;
}
