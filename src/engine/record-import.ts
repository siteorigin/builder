/**
 * Records from a spreadsheet or JSON file, into a collection (#1917), and a collection's entries out to a spreadsheet.
 *
 * The author maps each of the file's columns to an entry's title, slug or excerpt, or to one of the collection's custom
 * fields that holds text a spreadsheet can carry (text, a number, a yes or no, a choice, a date, a link, formatted text
 * written in Markdown); pictures, galleries and other entries are chosen in the editor. A record whose slug cell names
 * an entry the collection has is that entry, left as it is or updated with the cells mapped (a blank cell clears what
 * it maps to, a cell the record leaves out leaves it); any other record is a new entry, a draft, at its slug when it
 * gives one and otherwise at one made from its title. Nothing else identifies an entry: a title alone never updates one.
 *
 * The import is planned against the project as it is and lands as one change, undone in one step, or not at all: any
 * problem (a cell its field can't hold, a slug another address has, two records with one slug) stops it, named by
 * record and column, before anything changes.
 */
import type { Collection, CollectionFieldSchema, EntryDoc, LinkValue, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import { archiveRouteOwner, isSyncedCollection, orderedEntries, pagesPrefix, routeOwners } from '@shared/collections';
import { addressSlug, normalizeRoute, numberedSlug, validateSegment } from '@shared/routes';
import { DOCUMENT_LINK_PREFIX, ENTRY_LINK_PREFIX, entryTarget, linkToTarget, richTextToMarkdown } from '@shared/richtext';
import { isArticleDate } from '@shared/articles';
import { columnName, recordName, type RecordTable } from '@shared/record-table';
import { applyOperations } from './apply';
import { fieldValue } from './collections';

/** The custom fields a file's cells can fill, as text a spreadsheet holds. */
export const RECORD_FIELD_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'boolean', 'enum', 'date', 'link', 'richtext']);

/** Where a column's cells go: an entry's title, slug or excerpt, or one of its custom fields by name. */
export type RecordTarget = 'title' | 'slug' | 'excerpt' | `field:${string}`;
/** Each column's target, by its place in the file; null leaves the column out. */
export type RecordMapping = Array<RecordTarget | null>;
/** What an import does with a record whose slug names an entry already here: leaves the entry as it is, or updates it. */
export type ExistingRecords = 'skip' | 'update';

const TITLE_MAX = 200;
const EXCERPT_MAX = 320;

const own = <T>(rec: Record<string, T>, key: string): T | undefined => (Object.hasOwn(rec, key) ? rec[key] : undefined);
const lower = (s: string) => s.toLowerCase();

/** The custom fields of `collection` a file can fill, by name, in the order its settings list them. */
export function recordFields(collection: Pick<Collection, 'settings'>): Array<[string, CollectionFieldSchema]> {
  return Object.entries(collection.settings.fields ?? {}).filter(([, f]) => RECORD_FIELD_TYPES.has(f.type));
}

/** The labels of the fields a file can't fill (pictures, galleries, other entries), which the review names. */
export function fieldsLeftOut(collection: Pick<Collection, 'settings'>): string[] {
  return Object.values(collection.settings.fields ?? {})
    .filter((f) => !RECORD_FIELD_TYPES.has(f.type))
    .map((f) => f.label);
}

/** What a target is called in the review: "Title", or a field's own label. */
export function targetLabel(collection: Pick<Collection, 'settings'>, target: RecordTarget): string {
  if (target === 'title') return 'Title';
  if (target === 'slug') return 'Slug';
  if (target === 'excerpt') return 'Excerpt';
  return own(collection.settings.fields ?? {}, target.slice(6))?.label ?? target.slice(6);
}

/** Every target a column can be mapped to, in the order the review offers them. */
export function recordTargets(collection: Pick<Collection, 'settings'>): RecordTarget[] {
  return ['title', 'slug', 'excerpt', ...recordFields(collection).map(([name]) => `field:${name}` as RecordTarget)];
}

/** The column name a collection's spreadsheet gives a target: a custom field named as a built-in one is written `field.<name>`. */
function exportHeader(target: RecordTarget): string {
  if (!target.startsWith('field:')) return target;
  const name = target.slice(6);
  return ['title', 'slug', 'excerpt'].includes(lower(name)) ? `field.${name}` : name;
}

/** A name as it is matched: letters and numbers only, in lowercase. */
const loose = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * The target each column is suggested for: one its name gives exactly (as the collection's spreadsheet names it, or a
 * field's name), else one whose name or label it gives in other words ("Tuition (USD)" is not "tuition", but "Course
 * code" is a field labelled "Course code"). A target two columns would both take is left for the author to choose.
 */
export function suggestMapping(collection: Pick<Collection, 'settings'>, columns: readonly string[]): RecordMapping {
  const targets = recordTargets(collection);
  const exact = new Map<string, RecordTarget>();
  const near = new Map<string, RecordTarget | null>();
  const offer = (map: Map<string, RecordTarget | null>, key: string, t: RecordTarget) => {
    if (!key) return;
    // A name two targets answer to is no one's.
    map.set(key, map.has(key) && map.get(key) !== t ? null : t);
  };
  for (const t of targets) {
    exact.set(lower(exportHeader(t)), t);
    if (t.startsWith('field:')) exact.set(lower(`field.${t.slice(6)}`), t);
  }
  for (const t of targets) {
    offer(near, loose(t.startsWith('field:') ? t.slice(6) : t), t);
    offer(near, loose(targetLabel(collection, t)), t);
  }
  const wanted = columns.map((c) => exact.get(lower(c.trim())) ?? near.get(loose(c)) ?? null);
  const counts = new Map<RecordTarget, number>();
  for (const t of wanted) if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
  return wanted.map((t) => (t && counts.get(t) === 1 ? t : null));
}

/** A link as a cell holds it: its address, `entry:` or `document:` and an ID, as the editor's link fields write them. */
function linkText(state: ProjectState, link: LinkValue): string {
  if (link.type === 'none') return '';
  if (link.type === 'document') return `${DOCUMENT_LINK_PREFIX}${link.target}`;
  return linkToTarget(link, state.pages);
}

/** A field's value as a spreadsheet's cell holds it ("" for none), which reading the cell back gives again. */
function cellText(state: ProjectState, schema: CollectionFieldSchema, v: unknown): string {
  if (v === undefined || v === null) return '';
  switch (schema.type) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      return typeof v === 'number' ? String(v) : '';
    case 'link':
      return v && typeof v === 'object' ? linkText(state, v as LinkValue) : '';
    case 'richtext':
      return Array.isArray(v) ? richTextToMarkdown(v, state.pages, schema.plainAs) : '';
    default:
      return typeof v === 'string' ? v : '';
  }
}

/**
 * Collection `collectionId`'s entries as a spreadsheet's rows: a header row (`slug`, `title`, `excerpt`, then each field
 * a file can fill), then one row per entry, drafts too, in the collection's order. A field an entry has no value of its
 * own for is blank, so it keeps showing the field's default once imported back.
 */
export function collectionSheet(state: ProjectState, collectionId: string): string[][] {
  const c = own(state.collections, collectionId);
  if (!c) return [];
  const fields = recordFields(c);
  const header = ['slug', 'title', 'excerpt', ...fields.map(([name]) => exportHeader(`field:${name}`))];
  const rows = orderedEntries(c).map((e) => [e.slug, e.title, e.excerpt ?? '', ...fields.map(([name, schema]) => cellText(state, schema, own(e.values ?? {}, name)))]);
  return [header, ...rows];
}

/** A cell as text, or undefined for one that holds something else (a JSON object or list). */
function textOf(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'boolean') return String(v);
  return undefined;
}

/** Whether a cell is blank: an empty or all-space text, or a JSON null. A cell left out (`undefined`) is not. */
const isBlank = (v: unknown) => v === null || (typeof v === 'string' && !v.trim());

/** A number as a spreadsheet's cell holds one: digits with a point for any fraction ("1200", "-12.5", "3e2"), and nothing else. */
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const YES = /^(true|yes|y|1)$/i;
const NO = /^(false|no|n|0)$/i;
/** A day, alone or with a time after it ("2026-11-18", "2026-11-18T09:00:00Z"). */
const DAY = /^(\d{4}-\d{2}-\d{2})(?:$|[Tt ]\d{2}:\d{2})/;

class CellProblem extends Error {}
const refuse = (message: string): never => {
  throw new CellProblem(message);
};

/** A cell as the value its field is given, before the engine checks it; throws CellProblem saying why it can't be. */
function cellValue(schema: CollectionFieldSchema, cell: unknown): unknown {
  if (schema.type === 'link' || schema.type === 'richtext') {
    // Formatted text and links in a JSON file may be given as the project stores them.
    if (cell && typeof cell === 'object') return cell;
  }
  const t = textOf(cell);
  if (t === undefined) return refuse(`it holds a list or an object, where ${schema.label} takes ${schema.type === 'richtext' ? 'text' : 'one value'}`);
  const s = t.trim();
  switch (schema.type) {
    case 'number':
      if (typeof cell === 'number') return cell;
      if (!NUMBER.test(s)) return refuse(`“${s.slice(0, 40)}” is not a number written with digits and a point, such as 1200 or 12.5`);
      return Number(s);
    case 'boolean':
      if (typeof cell === 'boolean') return cell;
      if (YES.test(s)) return true;
      if (NO.test(s)) return false;
      return refuse(`“${s.slice(0, 40)}” is not yes or no (true or false)`);
    case 'enum': {
      const options = schema.options ?? [];
      const found = options.find((o) => o.value === s) ?? options.find((o) => lower(o.label) === lower(s)) ?? options.find((o) => lower(o.value) === lower(s));
      if (!found) return refuse(`“${s.slice(0, 40)}” is not one of its choices (${options.map((o) => o.label).join(', ').slice(0, 200)})`);
      return found.value;
    }
    case 'date': {
      const m = DAY.exec(s);
      if (!m || !isArticleDate(m[1])) return refuse(`“${s.slice(0, 40)}” is not a date written YYYY-MM-DD, such as 2026-11-18`);
      return m[1];
    }
    case 'link':
      // A link to an entry is written as the editor's link fields write it: `entry:` and its ID.
      return s.startsWith(ENTRY_LINK_PREFIX) ? { type: 'entry', ...entryTarget(s.slice(ENTRY_LINK_PREFIX.length)) } : s;
    case 'richtext':
      // Read as Markdown, as the inspector's text form writes it.
      return t;
    default:
      // Text keeps its own spacing, but not the spaces a spreadsheet may leave around it.
      return s;
  }
}

/** One way the import changes the project, with the record it is for. */
export interface PlannedRecord {
  row: number;
  op: EditOperation;
}

/** What importing a table into a collection would do, and what stops it. */
export interface RecordImportPlan {
  /** The operations, each with its record: one change, in the file's order. */
  records: PlannedRecord[];
  /** New entries (drafts), and entries already here updated. */
  creates: number;
  updates: number;
  /** Records naming an entry already here: left as they are while skipping, or updated. */
  existing: number;
  /** Of those, the ones updating would change nothing in. */
  unchanged: number;
  /** What stops the import, each naming its record and column where it has one. */
  problems: string[];
}

/**
 * Why a table can't go into collection `collectionId` at all, or null: one gone, or synced from a source that writes
 * its entries.
 */
export function recordImportTargetProblem(state: ProjectState, collectionId: string): string | null {
  const c = own(state.collections, collectionId);
  if (!c) return 'That collection is no longer in the project.';
  if (isSyncedCollection(c.settings)) return `The ${c.settings.name} collection is synced from an external source, which writes its entries. Detach it to a local collection, then import again.`;
  return null;
}

/**
 * Plans `table` into collection `collectionId` of `state` as `mapping` maps its columns, with the records naming
 * entries already here skipped or updated as `existing` says. Never changes `state`. Unless `check` is false, a plan
 * with no problem is checked as the engine applies it, and what it refuses is named by its record.
 */
export function planRecordImport(state: ProjectState, collectionId: string, table: RecordTable, mapping: RecordMapping, existing: ExistingRecords, { check = true }: { check?: boolean } = {}): RecordImportPlan {
  const plan: RecordImportPlan = { records: [], creates: 0, updates: 0, existing: 0, unchanged: 0, problems: [] };
  const target = recordImportTargetProblem(state, collectionId);
  if (target) return { ...plan, problems: [target] };
  const c = state.collections[collectionId];
  const problems = plan.problems;
  const columnOf = (t: RecordTarget) => mapping.indexOf(t);
  for (const t of new Set(mapping)) if (t && mapping.filter((m) => m === t).length > 1) problems.push(`${targetLabel(c, t)} is chosen for more than one column: choose it for one.`);
  const fields = new Map(recordFields(c));
  for (const t of mapping) if (t?.startsWith('field:') && !fields.has(t.slice(6))) problems.push(`The ${c.settings.name} collection has no field “${t.slice(6).slice(0, 60)}” a file can fill.`);
  if (!mapping.some(Boolean)) problems.push('Choose what at least one column holds.');
  if (problems.length) return plan;
  const titleAt = columnOf('title');
  const slugAt = columnOf('slug');
  const excerptAt = columnOf('excerpt');
  const at = (row: number, column: number) => `${recordName(table, row)}, ${columnName(table, column)}`;
  // Every slug given first: a record's slug names the entry it is, and no slug made from a title may take it.
  const bySlug = new Map<string, EntryDoc>(Object.values(c.entries).flatMap((e) => (typeof e.slug === 'string' ? [[lower(e.slug), e] as const] : [])));
  const prefix = pagesPrefix(c);
  const taken = new Map(routeOwners(state).map((o) => [lower(o.route), o]));
  const planned = new Set<string>();
  const given = new Map<number, string>();
  let untitled = 0;
  const firstWith = new Map<string, number>();
  if (slugAt >= 0)
    table.rows.forEach((cells, row) => {
      const cell = cells[slugAt];
      if (cell === undefined || isBlank(cell)) return;
      const raw = textOf(cell)?.trim() ?? '';
      const slug = raw ? normalizeRoute(raw).slice(1, -1) : '';
      if (!slug || slug.includes('/') || validateSegment(slug)) return void problems.push(`${at(row, slugAt)}: “${raw.slice(0, 80)}” is not a slug. Use up to 60 lowercase letters, numbers and hyphens, starting with a letter or number.`);
      const first = firstWith.get(lower(slug));
      if (first !== undefined) return void problems.push(`${recordName(table, first)} and ${recordName(table, row).toLowerCase()} both have the slug “${slug}”: give each its own.`);
      firstWith.set(lower(slug), row);
      given.set(row, slug);
      if (bySlug.has(lower(slug))) return;
      // A new entry's slug is its address too, while the collection has pages: one nothing else may have.
      if (prefix !== undefined) {
        const route = `${prefix}${slug}/`;
        const holder = taken.get(lower(route)) ?? archiveRouteOwner(state, route);
        if (holder) return void problems.push(`${at(row, slugAt)}: ${route} is already the address of ${holder.label}. Give the entry another slug.`);
      }
      planned.add(lower(slug));
    });
  const free = (slug: string) => {
    if (planned.has(lower(slug)) || bySlug.has(lower(slug))) return false;
    if (prefix === undefined) return true;
    const route = `${prefix}${slug}/`;
    return !taken.has(lower(route)) && !archiveRouteOwner(state, route);
  };
  table.rows.forEach((cells, row) => {
    const slug = given.get(row);
    const entry = slug !== undefined ? bySlug.get(lower(slug)) : undefined;
    if (entry) {
      plan.existing++;
      if (existing === 'skip') return;
    }
    const cell = (column: number) => (column >= 0 ? cells[column] : undefined);
    const op: Record<string, unknown> = { type: entry ? 'entry.update' : 'entry.create', collectionId };
    if (entry) op.entryId = entry.id;
    let bad = false;
    const problem = (column: number, message: string) => {
      bad = true;
      problems.push(column >= 0 ? `${at(row, column)}: ${message}.` : `${recordName(table, row)}: ${message}.`);
    };
    // The title: a new entry needs one; an entry here keeps its own when the record leaves it out.
    const titleCell = cell(titleAt);
    const title = titleCell === undefined || isBlank(titleCell) ? '' : textOf(titleCell)?.replace(/\s+/g, ' ').trim();
    if (title === undefined) problem(titleAt, 'it holds a list or an object, where the title is text');
    else if (title.length > TITLE_MAX) problem(titleAt, `the title is longer than ${TITLE_MAX} characters`);
    else if (title && title !== entry?.title) op.title = title;
    // Without a title column, every new entry lacks one: said once, after the records.
    else if (!title && titleAt < 0 && !entry) {
      bad = true;
      untitled++;
    } else if (!title && (!entry || titleCell !== undefined)) problem(titleAt, 'the title is blank, and an entry needs one');
    const excerptCell = cell(excerptAt);
    if (excerptCell !== undefined) {
      const excerpt = isBlank(excerptCell) ? '' : textOf(excerptCell)?.replace(/\s+/g, ' ').trim();
      if (excerpt === undefined) problem(excerptAt, 'it holds a list or an object, where the excerpt is text');
      else if (excerpt.length > EXCERPT_MAX) problem(excerptAt, `the excerpt is longer than ${EXCERPT_MAX} characters`);
      else if (excerpt !== (entry?.excerpt ?? '')) op.excerpt = excerpt || null;
    }
    const values: Record<string, unknown> = {};
    mapping.forEach((t, column) => {
      if (!t?.startsWith('field:')) return;
      const name = t.slice(6);
      const schema = fields.get(name)!;
      const v = cells[column];
      if (v === undefined) return;
      const stored = entry ? own(entry.values ?? {}, name) : undefined;
      // A blank cell clears the entry's own value, so it shows the field's default; there is nothing to clear on one without.
      if (isBlank(v)) {
        if (stored !== undefined && cellText(state, schema, stored) !== '') values[name] = null;
        return;
      }
      // A value as the collection's spreadsheet wrote it is the one the entry has: unchanged, never read again.
      if (stored !== undefined && typeof v === 'string' && v.trim() === cellText(state, schema, stored).trim()) return;
      try {
        const kept = fieldValue(state, schema, cellValue(schema, v), schema.label, stored);
        if (stored === undefined || JSON.stringify(kept) !== JSON.stringify(stored)) values[name] = kept;
      } catch (e) {
        problem(column, e instanceof CellProblem ? e.message : (e as Error).message.replace(new RegExp(`^${schema.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `), '').replace(/\.$/, ''));
      }
    });
    if (Object.keys(values).length) op.values = values;
    if (bad) return;
    if (entry) {
      if (Object.keys(op).length === 3) return void plan.unchanged++;
      plan.updates++;
    } else {
      let made = slug;
      if (made === undefined) {
        const stem = addressSlug(title ?? '') || 'entry';
        made = stem;
        for (let n = 2; !free(made); n++) made = numberedSlug(stem, n);
        planned.add(lower(made));
      }
      op.slug = made;
      plan.creates++;
    }
    plan.records.push({ row, op: op as EditOperation });
  });
  if (untitled)
    problems.unshift(
      `${untitled === table.rows.length ? (untitled === 1 ? 'The record' : `All ${untitled.toLocaleString('en')} records`) : `${untitled.toLocaleString('en')} of the records`} would be new entries, which need a title: choose the column with each entry’s title.`
    );
  if (!problems.length && check) checkRecordImport(state, table, plan);
  return plan;
}

/** Checks `plan` as the session and the engine take it, naming the record of the first operation either refuses. */
export function checkRecordImport(state: ProjectState, table: RecordTable, plan: RecordImportPlan): void {
  for (const r of plan.records) {
    const v = validateOperation(r.op);
    if (!v.ok) return void plan.problems.push(`${recordName(table, r.row)}: ${v.message}`);
  }
  if (!plan.records.length) return;
  try {
    applyOperations(
      state,
      plan.records.map((r) => r.op)
    );
  } catch (e) {
    const message = (e as Error).message;
    const n = /^Operation (\d+) \([\w.]+\): /.exec(message);
    const r = n ? plan.records[Number(n[1]) - 1] : plan.records.length === 1 ? plan.records[0] : undefined;
    const said = n ? message.slice(n[0].length) : message;
    plan.problems.push(r ? `${recordName(table, r.row)}: ${said}` : said);
  }
}
