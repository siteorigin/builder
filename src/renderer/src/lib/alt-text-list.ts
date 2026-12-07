// Every image the site shows and what it says to a screen reader (#4143), as the alt text list shows them: grouped by
// the page, shared part, layout or entry it is in, in Find's reading order. Plain functions, tested without a renderer.
import { contentFields, fieldHeld, placeKey, type ContentField } from '@shared/find-content';
import { treeFor } from '@shared/model';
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
  return `Shared ${f.owner.id} on ${f.sharedPages} page${f.sharedPages === 1 ? '' : 's'}`;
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

/** The rows in groups by where they are, in the order the site reads; `missing` keeps only those with no alt text. */
export function altGroups(rows: readonly AltRow[], missing = false): AltGroup[] {
  const out = new Map<string, AltGroup>();
  for (const r of rows) {
    if (missing && r.status !== 'none') continue;
    const key = placeKey(r.field);
    const g = out.get(key) ?? { key, where: r.field.where, reach: reach(r.field), rows: [] };
    g.rows.push(r);
    out.set(key, g);
  }
  return [...out.values()];
}
