// Every image the site shows and what it says to a screen reader (#4143), as the alt text list shows them: grouped by
// the page, shared part, layout or entry it is in, in Find's reading order. Plain functions, tested without a renderer.
import { contentFields, fieldHeld, placeKey, type ContentField } from '@shared/find-content';
import { treeFor } from '@shared/model';
import { shellReachWords } from '@shared/page-shell';
import type { ProjectState } from '@shared/types';

/** One image's alt text as the list shows it. */
export interface AltRow {
  /** The field's key (see ContentField): the same image in any revision of the project. */
  key: string;
  field: ContentField;
  /** The library picture it shows, for its thumbnail. */
  assetId: string | null;
  /** The image as Find names it, without " › Alt text": "Image", "People › Hannah Wells › Portrait". */
  label: string;
  /** Its words, trimmed: the library's suggestion where an entry's picture has none of its own. */
  words: string;
  /** Whether a screen reader reads words for it, passes over it (decorative), or has nothing to read (none). */
  status: 'described' | 'none' | 'decorative';
  /** Why its words can't be changed from the list (it can still be opened): a theme's part, a synced entry. */
  held?: string;
}

/** The images of one page, shared part, collection layout or entry. */
interface AltGroup {
  key: string;
  where: string;
  /** Who sees it, in words: "This page only", "Shared header on 4 pages", "Blog entry (draft)". */
  reach: string;
  rows: AltRow[];
}

/** Said of an image in a theme component's design, as the Assets panel's alt text check says it. */
export const THEME_HELD = 'Part of the theme: its alt text can’t be changed here.';

/** Where a field is shown, in words (as Find and Replace groups its matches). */
function reach(f: ContentField): string {
  if (f.entry) {
    const state = [f.entry.draft && 'draft', f.entry.synced && 'synced'].filter(Boolean).join(', ');
    return `${f.section} entry${state ? ` (${state})` : ''}`;
  }
  if (f.owner.kind === 'template') return 'Every entry’s page';
  if (f.owner.kind === 'archive') return 'Index and category pages';
  if (f.sharedPages === undefined) return 'This page only';
  return `Shared ${f.owner.id} on ${shellReachWords(f.sharedPages, f.sharedCollections)}`;
}

/** Whether an image is fixed in a theme component's design: the placement showing it is of one. */
function inThemeDesign(state: ProjectState, f: ContentField): boolean {
  if (f.source || f.entry || f.owner.kind === 'entry' || f.owner.kind === 'site') return false;
  const tree = treeFor(state, f.owner);
  const node = tree && Object.hasOwn(tree.nodes, f.nodeId) ? tree.nodes[f.nodeId] : undefined;
  if (node?.kind !== 'instance') return false;
  return (Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined)?.owner === 'theme';
}

/** One image's row. */
function altRow(state: ProjectState, f: ContentField): AltRow {
  const words = typeof f.value === 'string' ? f.value.trim() : '';
  const status = f.alt?.decorative ? 'decorative' : words ? 'described' : 'none';
  const held = inThemeDesign(state, f) ? THEME_HELD : fieldHeld(state, f);
  return {
    key: f.key,
    field: f,
    assetId: typeof f.alt?.image?.assetId === 'string' ? f.alt.image.assetId : null,
    label: f.label.replace(/ › Alt text$/, ''),
    words,
    status,
    ...(held ? { held } : {})
  };
}

/** Every image the site shows, with its alt text: decorative ones and those without words too. */
export function altRows(state: ProjectState, { wholeText = false }: { wholeText?: boolean } = {}): AltRow[] {
  // `wholeText`: a live session's copy editor changes a picture in an entry's text with the text (contentFields).
  return contentFields(state, { alts: 'all', wholeText }).flatMap((f) => (f.alt ? [altRow(state, f)] : []));
}

/**
 * The rows in groups by where they are, in the order the site reads; `missing` keeps only those with no alt text, and
 * those in `kept` (described in this review, #5908), so a description just saved stays where it was to be checked.
 */
export function altGroups(rows: readonly AltRow[], missing = false, kept?: ReadonlySet<string>): AltGroup[] {
  const out = new Map<string, AltGroup>();
  for (const r of rows) {
    if (missing && r.status !== 'none' && !kept?.has(r.key)) continue;
    const key = placeKey(r.field);
    const g = out.get(key) ?? { key, where: r.field.where, reach: reach(r.field), rows: [] };
    g.rows.push(r);
    out.set(key, g);
  }
  return [...out.values()];
}

/** What the review shows beside an image being described (#5908): what it is called, what the page says beside it,
 *  the pictures around it, and the other places the same picture is used. */
export interface AltPlace {
  /** The image's own name: a gallery photo's or a person's ("Kitchen, Millbrook", "Hannah Wells"), else the library
   *  picture's ("Kitchen"), else the field ("Image"). */
  name: string;
  /** The words the page shows with it: a photo's caption, a person's name and role. */
  caption?: string;
  /** The heading of the section it is in, as the page shows it ("Recent projects"). */
  heading?: string;
  /** The images of the same section, in page order, this one among them: a gallery's photos, a team's portraits. */
  neighbours: AltRow[];
  /** The same library picture used elsewhere, each use with its own words. */
  others: AltRow[];
}

/** The image's own name, for telling one row from the next without reading its path. */
export function altName(state: ProjectState | undefined, r: Pick<AltRow, 'label' | 'assetId'>): string {
  const parts = r.label.split(' › ');
  // "Images › Kitchen, Millbrook › Image": the list row's name sits between the list and the field.
  if (parts.length >= 3 && parts[parts.length - 2].trim()) return parts[parts.length - 2];
  const a = state && r.assetId && Object.hasOwn(state.assets.assets, r.assetId) ? state.assets.assets[r.assetId] : undefined;
  return a?.name?.trim() || r.label;
}

const words = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The page or part's own props for the placement showing a field, when it is a placement on a page or part. */
function propsOf(state: ProjectState, f: ContentField): Record<string, unknown> | undefined {
  if (f.owner.kind === 'entry' || f.owner.kind === 'site') return undefined;
  const tree = treeFor(state, f.owner);
  const node = tree && Object.hasOwn(tree.nodes, f.nodeId) ? tree.nodes[f.nodeId] : undefined;
  return node?.kind === 'instance' ? (node.props as Record<string, unknown> | undefined) : undefined;
}

/**
 * The words the page shows with a list row's picture, read from its row: a gallery photo's caption, or a person's
 * name and role on a team card. What alt text should add to, not repeat.
 */
function besideOf(props: Record<string, unknown> | undefined, f: ContentField): string | undefined {
  const s = f.source;
  if (s?.kind !== 'prop' || !s.itemId) return undefined;
  const itemId = s.itemId;
  const list = props?.[s.prop];
  if (!Array.isArray(list)) return undefined;
  const row = list.find((x): x is Record<string, unknown> => !!x && typeof x === 'object' && (x as { id?: unknown }).id === itemId);
  if (!row) return undefined;
  const caption = words(row.caption);
  if (caption) return caption;
  const name = words(row.name);
  const role = words(row.role);
  return name && role ? `${name}, ${role}` : (name ?? role);
}

/** An image's place, among every row the site shows (`rows`, as `altRows` lists them). */
export function altPlace(state: ProjectState, r: AltRow, rows: readonly AltRow[]): AltPlace {
  const props = propsOf(state, r.field);
  const caption = besideOf(props, r.field);
  const heading = words(props?.heading);
  const here = placeKey(r.field);
  return {
    name: altName(state, r),
    ...(caption ? { caption } : {}),
    ...(heading ? { heading } : {}),
    neighbours: rows.filter((x) => x.field.nodeId === r.field.nodeId && placeKey(x.field) === here),
    others: r.assetId ? rows.filter((x) => x.key !== r.key && x.assetId === r.assetId) : []
  };
}
