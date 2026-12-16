/**
 * The Table view of a collection's entries in the Content workspace (#5202), beside its List: a column for the title,
 * the publish status, the date and each of the collection's fields, sorted by any of them, with the scalar ones
 * (a line of text, a number, a yes/no, a choice, a date, the status) changed in place. Plain functions over the
 * collection, tested without a renderer: what each cell says, how a column orders the rows, who may change which
 * cell (as the entry's own editor and the live session's grants have it), and the `entry.update` a typed value makes.
 */
import type { EditOperation } from '@shared/ops';
import type { Collection, CollectionFieldSchema, EntryDoc, ProjectState } from '@shared/types';
import type { GuestRole } from '@shared/live/limits';
import { isArticleCollection, isReadOnlyCollection, pluralNoun } from '@shared/content';
import { entryFieldPresent, entryFieldValue, entryTermLabels, type EntryReadContext } from '@shared/entry-fields';
import { entryByline } from '@shared/authors';
import { formatScheduledTime, isCalendarDate, isDateFieldValue } from '@shared/dates';
import { isScheduledEntry } from '@shared/generation-day';
import { copyEditableField } from '@shared/live/copy-editor';
import { richTextToPlain } from '@shared/richtext';
import type { RichText } from '@shared/types';
import { DEFAULT_TEXT_MAX } from '@engine/values';
import { MAX_POST_TITLE, type PostRow } from './posts';
import { readNumberDraft } from './number-draft';

/** How a collection's entries are shown: a row each with its picture and facts, or a table of their fields. */
export type EntryView = 'list' | 'table';

export const ENTRY_VIEWS: ReadonlyArray<{ value: EntryView; label: string }> = [
  { value: 'list', label: 'List' },
  { value: 'table', label: 'Table' }
];

const VIEW_KEY = (projectId: string, collectionId: string) => `siteorigin.entries.view.${projectId}.${collectionId}`;

/**
 * The view a collection's entries were last shown in, for this viewer and project; List when none was kept. A
 * convenience, so it may be lost.
 */
export function rememberedEntryView(projectId: string | undefined, collectionId: string): EntryView {
  if (!projectId) return 'list';
  try {
    return globalThis.localStorage?.getItem(VIEW_KEY(projectId, collectionId)) === 'table' ? 'table' : 'list';
  } catch {
    return 'list';
  }
}

/** Keep the view a collection's entries are shown in, for the next time it is listed. */
export function rememberEntryView(projectId: string | undefined, collectionId: string, view: EntryView): void {
  if (!projectId) return;
  try {
    if (view === 'list') globalThis.localStorage?.removeItem(VIEW_KEY(projectId, collectionId));
    else globalThis.localStorage?.setItem(VIEW_KEY(projectId, collectionId), view);
  } catch {
    // Not kept: the collection is listed next time.
  }
}

/** How a cell is changed in place, or null for one only read here (opened in the entry's editor to change). */
export type CellEditor = 'text' | 'multiline' | 'number' | 'boolean' | 'date' | 'datetime' | 'select' | 'status';

/** One column of the table. */
export interface EntryColumn {
  /** `title`, `status`, `date`, `author`, `terms.<taxonomy>`, or `field.<name>`. */
  key: string;
  label: string;
  kind: 'title' | 'status' | 'date' | 'author' | 'terms' | 'field';
  /** The custom field's name, for a field's column. */
  field?: string;
  /** The grouping's ID, for a grouping's column (its categories, its tags). */
  taxonomy?: string;
  schema?: CollectionFieldSchema;
  editor: CellEditor | null;
  /** The choices a select cell offers, in the field's order. */
  options?: ReadonlyArray<{ value: string; label: string }>;
  /** Its cells line up at the end, as numbers read. */
  numeric?: boolean;
}

const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.hasOwn(o, k) ? o[k] : undefined);

/** How a custom field's cell is changed in place: a line of text, a number, a yes/no, a choice or a date; else not. */
export function fieldEditor(schema: CollectionFieldSchema | undefined): CellEditor | null {
  if (!schema || typeof schema !== 'object') return null;
  switch (schema.type) {
    case 'string':
      // A passage keeps its lines: Shift+Enter starts a new one.
      return schema.format === 'date' ? 'date' : schema.multiline ? 'multiline' : 'text';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'enum':
      return Array.isArray(schema.options) && schema.options.length ? 'select' : null;
    case 'date':
      return schema.time ? 'datetime' : 'date';
    default:
      return null;
  }
}

/**
 * The table's columns: the title, the status, the date (an article's publication, a record's last revision), an
 * article's byline, one per grouping (an article's
 * categories and tags) under its name, then the collection's own fields in its order, each under its label. The byline
 * and the groupings are read here and changed in the entry's editor.
 */
export function entryColumns(collection: Collection): EntryColumn[] {
  const article = isArticleCollection(collection);
  const cols: EntryColumn[] = [
    { key: 'title', label: 'Title', kind: 'title', editor: 'text' },
    { key: 'status', label: 'Status', kind: 'status', editor: 'status' },
    { key: 'date', label: article ? 'Publication date' : 'Updated', kind: 'date', editor: 'date' }
  ];
  if (article) cols.push({ key: 'author', label: 'Author', kind: 'author', editor: null });
  const taxonomies = collection.settings.taxonomies;
  for (const [id, t] of Object.entries(taxonomies && typeof taxonomies === 'object' ? taxonomies : {})) {
    if (!t || typeof t !== 'object') continue;
    const label = typeof t.label === 'string' && t.label.trim() ? t.label.trim() : id;
    cols.push({ key: `terms.${id}`, label, kind: 'terms', taxonomy: id, editor: null });
  }
  for (const [name, schema] of Object.entries(collection.settings.fields ?? {})) {
    if (!schema || typeof schema !== 'object') continue;
    const editor = fieldEditor(schema);
    cols.push({
      key: `field.${name}`,
      label: typeof schema.label === 'string' && schema.label.trim() ? schema.label.trim() : name,
      kind: 'field',
      field: name,
      schema,
      editor,
      ...(schema.type === 'enum' && Array.isArray(schema.options)
        ? { options: schema.options.filter((o) => o && typeof o.value === 'string') }
        : {}),
      ...(schema.type === 'number' ? { numeric: true } : {})
    });
  }
  return cols;
}

/**
 * Whether an entry's release time is still ahead (#5504), a draft's too: out of drafts, it waits for that time rather
 * than going on the website with the next publish.
 */
export const releaseAhead = (entry: Pick<EntryDoc, 'publishAt'>): boolean => isScheduledEntry({ draft: false, publishAt: entry.publishAt });

/**
 * The Status cell's two choices. Out of drafts is Ready, unless the entry's release time is still ahead: then the
 * choice says the time, and whether choosing it schedules a draft or the entry is scheduled already (#6105).
 */
export function statusChoices(
  entry: Pick<EntryDoc, 'draft' | 'publishAt'>,
  language: string | undefined
): Array<{ value: 'draft' | 'published'; label: string }> {
  let out = 'Ready';
  if (releaseAhead(entry)) {
    // A stored time that names no moment still holds the entry back: said with no time, as its cell says it.
    const time = formatScheduledTime(entry.publishAt, language, true);
    out = entry.draft !== false ? 'Schedule' : 'Scheduled';
    if (time) out += ` for ${time}`;
  }
  return [
    { value: 'draft', label: 'Draft' },
    { value: 'published', label: out }
  ];
}

/** The value a cell holds as stored, for its editor: a field left out holds its default. */
export function cellValue(collection: Collection, entry: EntryDoc, column: EntryColumn): string | number | boolean | unknown {
  if (column.kind === 'title') return typeof entry.title === 'string' ? entry.title : '';
  if (column.kind === 'status') return entry.draft !== false ? 'draft' : 'published';
  if (column.kind === 'date') {
    const d = isArticleCollection(collection) ? entry.publishedAt : entry.updatedAt;
    return typeof d === 'string' ? d : '';
  }
  if (column.kind === 'author') return Array.isArray(entry.authors) ? entry.authors : [];
  if (column.kind === 'terms') return own(entry.terms, column.taxonomy!) ?? [];
  const v = own(entry.values, column.field!);
  return v === undefined || v === null ? column.schema?.default : v;
}

/**
 * What a cell holds as stored, unresolved: a field the entry leaves to its default is undefined, so an explicit value
 * equal to the default still differs from none (a number's 0 shows on the page; an unset one does not).
 */
export function cellStored(collection: Collection, entry: EntryDoc, column: EntryColumn): unknown {
  if (column.kind !== 'field') return cellValue(collection, entry, column);
  const v = own(entry.values, column.field!);
  return v === null ? undefined : v;
}

/** A scalar cell with nothing in it: no value, or text of spaces alone (a choice's empty option, a date left out). */
const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What a cell says: the value as the entry's page shows it, a passage's text, or how many photos or rows a field holds. */
export function cellText(state: ProjectState, collection: Collection, entry: EntryDoc, column: EntryColumn): string {
  if (column.kind === 'title') return typeof entry.title === 'string' && entry.title ? entry.title : 'Untitled';
  // Ready, as the posts list's filter says it: out of drafts is not the same as on the website, which only the post
  // bar's status can say.
  if (column.kind === 'status') return entry.draft !== false ? 'Draft' : isScheduledEntry(entry) ? 'Scheduled' : 'Ready';
  if (column.kind === 'author') return entryByline(state, entry);
  if (column.kind === 'terms') return entryTermLabels(collection, entry, column.taxonomy!).join(', ');
  const ctx: EntryReadContext = { state, collection, entry, neighbours: {} };
  if (column.kind === 'date') {
    const v = entryFieldValue(ctx, isArticleCollection(collection) ? 'publishedAt' : 'updatedAt');
    return typeof v === 'string' ? v : '';
  }
  const schema = column.schema!;
  const raw = cellValue(collection, entry, column);
  switch (schema.type) {
    case 'boolean':
      return raw === true ? 'Yes' : 'No';
    case 'richtext':
      return Array.isArray(raw)
        ? richTextToPlain(raw as RichText)
            .replace(/\s+/g, ' ')
            .trim()
        : '';
    case 'image': {
      const v = raw as { assetId?: unknown; alt?: unknown } | undefined;
      return v && typeof v.assetId === 'string' && v.assetId ? (typeof v.alt === 'string' && v.alt.trim()) || 'Picture' : '';
    }
    case 'link': {
      const v = raw as { type?: unknown; target?: unknown } | undefined;
      if (!v || typeof v.target !== 'string' || !v.target) return '';
      return v.type === 'url' || v.type === 'email' || v.type === 'tel' ? v.target : 'Link';
    }
    case 'gallery': {
      const n = Array.isArray(raw) ? raw.length : 0;
      return n ? `${n} ${n === 1 ? 'photo' : 'photos'}` : '';
    }
    case 'list': {
      const n = Array.isArray(raw) ? raw.length : 0;
      const item = (schema.itemLabel?.trim() || 'row').toLowerCase();
      return n ? `${n} ${n === 1 ? item : pluralNoun(item)}` : '';
    }
    case 'audio': {
      const v = raw as { assetId?: unknown; url?: unknown } | undefined;
      return v && ((typeof v.assetId === 'string' && v.assetId) || (typeof v.url === 'string' && v.url.trim())) ? 'Recording' : '';
    }
    default: {
      // A number left at its default of zero holds nothing, as on the page and in the list (#2227): an empty cell.
      if (schema.type === 'number' && !entryFieldPresent(ctx, column.key, raw)) return '';
      // A line of text, a number, a choice, a date or the entries it names: as the entry's page shows it.
      const shown = entryFieldValue(ctx, column.key);
      return typeof shown === 'string' ? shown : typeof shown === 'number' ? String(shown) : '';
    }
  }
}

/** The order the table is sorted in: one column, either way; null keeps the list's own order. */
export interface EntrySort {
  column: string;
  dir: 'asc' | 'desc';
}

/** The next sort a column's heading asks for: ascending, then descending, then the list's own order again. */
export function nextSort(sort: EntrySort | null, column: string): EntrySort | null {
  if (!sort || sort.column !== column) return { column, dir: 'asc' };
  return sort.dir === 'asc' ? { column, dir: 'desc' } : null;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/**
 * A cell's sort key: a number for a number, a stored date, a choice's place among its options, or its text; null for an
 * empty cell, which sorts last.
 */
function sortKey(state: ProjectState, collection: Collection, entry: EntryDoc, column: EntryColumn): string | number | null {
  if (column.kind === 'date' || column.schema?.type === 'date' || (column.schema?.type === 'string' && column.schema.format === 'date')) {
    const v = cellValue(collection, entry, column);
    return typeof v === 'string' && v ? v : null;
  }
  if (column.schema?.type === 'number') {
    const v = cellValue(collection, entry, column);
    return typeof v === 'number' && Number.isFinite(v) && entryFieldPresent({ collection, entry }, column.key, v) ? v : null;
  }
  if (column.schema?.type === 'boolean') return cellValue(collection, entry, column) === true ? 1 : 0;
  // A choice sorts in its options' order, as the author set them out ("Small, Medium, Large").
  if (column.schema?.type === 'enum') {
    const at = (column.options ?? []).findIndex((o) => o.value === cellValue(collection, entry, column));
    return at < 0 ? null : at;
  }
  const text = cellText(state, collection, entry, column).trim();
  return text ? text : null;
}

/**
 * The rows in `sort`'s order (`rows` as the find and filter leave them, in the list's own order): empty cells last
 * either way, and rows alike keeping their order, so a sort never shuffles rows on its own.
 */
export function sortEntryRows(
  state: ProjectState,
  collection: Collection,
  rows: readonly PostRow[],
  columns: readonly EntryColumn[],
  sort: EntrySort | null
): PostRow[] {
  const column = sort && columns.find((c) => c.key === sort.column);
  if (!sort || !column) return [...rows];
  const keys = new Map(
    rows.map((r) => {
      const e = own(collection.entries, r.id);
      return [r.id, e ? sortKey(state, collection, e, column) : null] as const;
    })
  );
  const at = new Map(rows.map((r, i) => [r.id, i]));
  const sign = sort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = keys.get(a.id) ?? null;
    const y = keys.get(b.id) ?? null;
    if (x === null || y === null) return x === y ? at.get(a.id)! - at.get(b.id)! : x === null ? 1 : -1;
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : collator.compare(String(x), String(y));
    return c ? c * sign : at.get(a.id)! - at.get(b.id)!;
  });
}

/**
 * Who may change cells here: the host over a project open to change; a live session's collaborator or copy editor, its
 * drafts only and within its grant; no one else (a viewer, a paused guest, a project open read-only), and no one over a
 * collection whose entries come from a source (synced, or connected before its first sync).
 */
export type TableAccess = 'none' | 'host' | 'collaborator' | 'copy-editor';

export function tableAccess({
  role,
  readOnly,
  paused,
  fromSource
}: {
  role: GuestRole | null;
  /** The project is open read-only (not a copy editor's grant). */
  readOnly: boolean;
  paused: boolean;
  fromSource: boolean;
}): TableAccess {
  if (fromSource || paused) return 'none';
  if (role === null) return readOnly ? 'none' : 'host';
  return role === 'collaborator' || role === 'copy-editor' ? role : 'none';
}

/**
 * Whether a cell is changed in place: one of a scalar kind, for someone who may change the entry. A writing guest
 * changes only drafts (a published entry is the host's: #4323), never the status or the dates, and a copy editor only
 * words (copyEditableField), as the entry's own editor allows.
 */
export function cellEditable(access: TableAccess, column: EntryColumn, entry: EntryDoc): boolean {
  if (access === 'none' || !column.editor) return false;
  if (access === 'host') return true;
  if (entry.draft === false || column.kind === 'status' || column.kind === 'date') return false;
  if (column.kind === 'title') return true;
  return access === 'collaborator' || copyEditableField(column.schema);
}

/** What changing a cell comes to: the change to send (none when the value is the same), or why none can be made. */
/**
 * A change to an entry as History names it: what was done, then which entry, by the title it had before the change, as
 * page settings name their page (see pageUpdate). Without it, a list of the same field's changes can't be told apart.
 */
export function entryStep(label: string, title: unknown): string {
  return `${label} (${(typeof title === 'string' && title.trim()) || 'Untitled'})`;
}

export type CellPlan =
  { ok: true; ops: EditOperation[]; label: string } | { ok: false; reason: string; gone?: boolean; conflict?: { now: unknown } };

/**
 * The `entry.update` that sets one cell of one entry to `input` (what its editor holds: text, a yes/no, a choice's
 * value, `draft` or `published`), checked as the operation checks it so a value it would refuse is said beside the
 * cell. An entry or collection gone, or one whose entries now come from a source, is `gone`. `expected` is what the cell
 * held (cellStored) when its editing began: changed meanwhile (a collaborator, an Undo, the AI), the change is refused
 * as a `conflict` rather than written over theirs, with what it holds `now`.
 */
export function cellPlan(
  state: ProjectState,
  collectionId: string,
  entryId: string,
  columnKey: string,
  input: string | boolean,
  expected?: { value: unknown }
): CellPlan {
  const collection = own(state.collections, collectionId);
  if (!collection) return { ok: false, gone: true, reason: 'The collection is no longer in the project, so nothing was changed.' };
  if (isReadOnlyCollection(collection))
    return { ok: false, gone: true, reason: 'Its entries come from a synced source, so nothing was changed here.' };
  const entry = own(collection.entries, entryId);
  if (!entry || typeof entry !== 'object')
    return { ok: false, gone: true, reason: 'The entry was deleted meanwhile, so nothing was changed.' };
  const column = entryColumns(collection).find((c) => c.key === columnKey);
  if (!column?.editor) return { ok: false, gone: true, reason: 'That column is no longer one changed here.' };
  const before = cellStored(collection, entry, column);
  if (expected && !sameValue(before, expected.value)) {
    const shown = cellText(state, collection, entry, column);
    return {
      ok: false,
      conflict: { now: before },
      reason: `${column.label} changed meanwhile${shown ? ` to “${shown}”` : ''}. Save again to replace it, or press Escape to keep it.`
    };
  }
  const base = { type: 'entry.update' as const, collectionId, entryId };
  const done = (change: Record<string, unknown>, same: boolean, verb = `Change ${column.label}`): CellPlan => ({
    ok: true,
    ops: same ? [] : [{ ...base, ...change } as EditOperation],
    label: entryStep(verb, entry.title)
  });
  const text = typeof input === 'string' ? input : '';
  switch (column.kind) {
    case 'title': {
      const t = text.trim();
      if (!t) return { ok: false, reason: 'A title can’t be empty.' };
      // Counted as the operation counts it: in UTF-16 code units, so an emoji is two.
      if (t.length > MAX_POST_TITLE) return { ok: false, reason: `Keep the title to ${MAX_POST_TITLE} characters.` };
      return done({ title: t }, t === before);
    }
    case 'status': {
      if (input !== 'draft' && input !== 'published') return { ok: false, reason: 'Choose Draft or Ready.' };
      const draft = input === 'draft';
      const verb = draft ? 'Move to drafts' : releaseAhead(entry) ? 'Schedule' : 'Add to next publish';
      return done({ draft }, (entry.draft !== false) === draft, verb);
    }
    case 'date': {
      const d = text.trim();
      if (isArticleCollection(collection)) {
        if (!isCalendarDate(d)) return { ok: false, reason: 'Enter the date as a real day, such as 2026-12-31.' };
        return done({ publishedAt: d }, d === before);
      }
      if (d && !isCalendarDate(d)) return { ok: false, reason: 'Enter the date as a real day, such as 2026-12-31, or leave it empty.' };
      return done({ updatedAt: d || null }, d === before);
    }
    case 'author':
    case 'terms':
      return { ok: false, reason: 'That column is changed in the entry’s editor.' };
    case 'field':
      break;
  }
  const schema = column.schema!;
  const name = column.field!;
  const set = (v: unknown) => {
    // A required field emptied is refused, as the engine refuses it (one already empty may stay so).
    if (schema.required && blank(v) && !blank(cellValue(collection, entry, column)))
      return { ok: false as const, reason: `${column.label} can’t be empty.` };
    return done({ values: { [name]: v } }, before !== undefined && sameValue(v, before));
  };
  switch (schema.type) {
    case 'string': {
      if (schema.format === 'date') {
        const d = text.trim();
        if (d && !isCalendarDate(d)) return { ok: false, reason: 'Enter the date as a real day, such as 2026-12-31, or leave it empty.' };
        return set(d);
      }
      const max = typeof schema.maxLength === 'number' ? schema.maxLength : DEFAULT_TEXT_MAX;
      if (text.length > max) return { ok: false, reason: `Keep ${column.label} to ${max} characters.` };
      // One line: a line break pasted in is a space, as the entry's own field has it. A passage keeps its lines.
      return set(schema.multiline ? text.replace(/\r\n?/g, '\n') : text.replace(/[\r\n]+/g, ' '));
    }
    case 'number': {
      // Read as a number field reads it: "1,5" or "12px" is refused, never saved as a number not written.
      const n = readNumberDraft(text, { min: schema.min, max: schema.max });
      // Left empty: back to the field's default, as the entry's own field has it.
      if ('empty' in n) return done({ values: { [name]: null } }, before === undefined);
      if ('problem' in n) return { ok: false, reason: n.problem };
      return set(n.value);
    }
    case 'boolean':
      if (typeof input !== 'boolean') return { ok: false, reason: `${column.label} is yes or no.` };
      return set(input);
    case 'enum':
      if (!column.options?.some((o) => o.value === input)) return { ok: false, reason: `Choose one of ${column.label}’s options.` };
      return set(input);
    case 'date': {
      // A time may be written after a space, as it reads ("2026-12-31 18:30").
      const d = text.trim().replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})$/, '$1T$2');
      if (d && !isDateFieldValue(d, schema.time))
        return {
          ok: false,
          reason: schema.time
            ? 'Enter a real day, such as 2026-12-31, with a time if it has one, or leave it empty.'
            : 'Enter the date as a real day, such as 2026-12-31, or leave it empty.'
        };
      return set(d);
    }
    default:
      return { ok: false, reason: 'That column is changed in the entry’s editor.' };
  }
}
