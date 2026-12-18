/**
 * Showing a collection in a list (#677), in the inspector: a placed section's list property switches between its own
 * items and a collection's entries (which collection, which of its entries, in what order, how many, and which entry
 * field fills each item field), and a collection loop's query is chosen the same way. Every change is one edit.
 *
 * What the query finds leads, right under the collection, so a change to a filter below is checked at a glance. Each
 * filter is a row that reads as a sentence ("Office is one of London, Leeds"), with "and" between rows, and opens, one
 * at a time, to its field, test and value, as a list's items open to their fields. A value is picked wherever the
 * editor knows the choices: a choice's options, a grouping's terms, a reference's entries, Yes or No, and a date or
 * "today", the date the list is shown on (#2266). Each field offers only the tests that mean something for its kind.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Library, Plus, Trash2 } from 'lucide-react';
import type {
  Collection,
  ElementRef,
  GraphNode,
  InstanceNode,
  ListConnection,
  ListProp,
  OwnerRef,
  ProjectState,
  RepeatNode
} from '@shared/types';
import { isCollectionLoop } from '@shared/types';
import {
  CURRENT_COLLECTION,
  ENTRY_ORDER_FIELD,
  TODAY,
  TODAY_OPERATORS,
  normalizeCollectionQuery,
  queryEntries,
  type CollectionQuery,
  type QueryClause,
  type QueryOperator
} from '@shared/collection-query';
import {
  ENTRY_LINK_FIELD,
  fieldFitProblem,
  normalizeConnection,
  rowFieldSchema,
  rowFieldSchemas,
  titleFills
} from '@shared/collection-rows';
import { requiredGap, requiredKindFits } from '@shared/required';
import { entryFieldLabel, isEntryDateField, isShownOnly } from '@shared/entry-fields';
import { archiveDatesOf } from '@shared/archive-sort';
import { hasArchivePages, hasDetailPages } from '@shared/collections';
import { useScheduleTick } from '../lib/schedule-tick';
import { formatDateFieldValue, isCalendarDateTime, todayDate } from '@shared/dates';
import { connectionProblem, loopCollection, loopProblem, queryCollectionOf } from '@engine/collection-sources';
import { collectionBrowse } from '@shared/collection-browse';
import { TEXT_LIMITS } from '@shared/text-limits';
import { getTree } from '@engine/tree';
import { applyOps, toast, useStore } from '../store';
import { Tooltip } from '../components/Tooltip';
import { ChoiceField, DisclosureMark, DraftInput, Field, RequiredMark, Section, Segmented, SwitchRow } from '../components/ui';
import { CollectionBrowsing } from './CollectionBrowsing';
import { CollectionSchemaDialog } from './CollectionSchemaDialog';
import { collectionDesignOffered } from '../lib/actions';
import {
  contentJumpsOffered,
  entryAddOffered,
  entryJumpLabel,
  entryTitle,
  openEntryFrom,
  openSourceCollection
} from '../lib/collection-jumps';
import { jumpSection, sectionSources, shownEntryAt, shownFieldOf } from '../lib/entry-source';
import { SORT_DIRECTION_WORDS, type SortWordsKind } from '../lib/sort-words';
import { entryNounLower, isReadOnlyCollection, pluralNoun } from '@shared/content';
import './PropEditors.css';
import './CollectionListControls.css';
import { AUTHORS_FIELD } from '@shared/authors';

/** A filter's test: a query operator, or "is empty" (a presence test that wants none). */
type Test = QueryOperator | 'empty';
/** What kind of value a field holds, which decides the tests it offers and how its value is picked. */
type FilterKind = 'text' | 'number' | 'date' | 'yesno' | 'choice' | 'presence';
type Choice = { value: string; label: string };
/** A field a filter or the order can read: its name, its kind, and the values it can be compared with, when known. */
interface FilterField {
  label: string;
  kind: FilterKind;
  options?: Choice[];
  /** Whether entries sort by it the way its values read: a text, number, date or yes/no, never an ID behind a label. */
  sortable: boolean;
  /** A grouping: an entry has several of its terms, so a test is whether they include one, not whether it is one. */
  many?: boolean;
}

const TEST_WORDS: Record<Test, string> = {
  eq: 'is',
  ne: 'is not',
  in: 'is one of',
  contains: 'contains',
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  exists: 'is set',
  empty: 'is empty'
};
/** A comparison said the way the field's kind reads it: a date is after or before, a number more or less. */
const DATE_WORDS: Partial<Record<Test, string>> = {
  gt: 'is after',
  gte: 'is on or after',
  lt: 'is before',
  lte: 'is on or before'
};
/** A grouping's terms are several (Departments include Design): its tests say so. */
const MANY_WORDS: Partial<Record<Test, string>> = {
  eq: 'include',
  ne: 'don’t include',
  in: 'include any of',
  exists: 'are set',
  empty: 'are empty'
};
const testWord = (t: Test, field: Pick<FilterField, 'kind' | 'many'> | undefined) =>
  (field?.many && MANY_WORDS[t]) || (field?.kind === 'date' && DATE_WORDS[t]) || TEST_WORDS[t];
/**
 * The tests each kind of field offers, in the order a sentence would reach for them. A number is never "contains", a
 * text never "more than" (which would compare it letter by letter), and a picture or a link is only there or not.
 */
const KIND_TESTS: Record<FilterKind, readonly Test[]> = {
  text: ['eq', 'ne', 'contains', 'in', 'exists', 'empty'],
  number: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'exists', 'empty'],
  date: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'exists', 'empty'],
  yesno: ['eq', 'ne', 'exists'],
  choice: ['eq', 'ne', 'in', 'exists', 'empty'],
  presence: ['exists', 'empty']
};
const PRESENCE_TYPES = new Set(['image', 'link', 'gallery', 'audio', 'video', 'list']);
const testOf = (c: QueryClause): Test => (c.op === 'exists' && c.value === false ? 'empty' : c.op);

/** The collections a query in `owner`'s tree can name: the project's, and in a layout its own as "this collection". */
function collectionChoices(state: ProjectState, owner: OwnerRef): Array<{ value: string; label: string }> {
  const out = Object.values(state.collections ?? {})
    .map((c) => ({ value: c.settings.id, label: c.settings.name }))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (owner.kind === 'template' || owner.kind === 'archive')
    out.unshift({ value: CURRENT_COLLECTION, label: `This collection (${state.collections[owner.id]?.settings.name ?? owner.id})` });
  return out;
}

/**
 * The fields of `collection` a filter or the order can read, each with its kind and, where the editor knows them, the
 * values it holds: a choice's options, a grouping's terms, a reference's entries by title. A reference's linked form is
 * what a rich text shows (the reference itself filters and sorts), and a list field's rows are no value to read.
 */
function filterFields(state: ProjectState, collection: Collection | undefined): Array<[string, FilterField]> {
  if (!collection) return [];
  const own = collection.settings.fields ?? {};
  const out: Array<[string, FilterField]> = [];
  for (const [f, sch] of Object.entries(rowFieldSchemas(collection))) {
    // A card's picture is worked out from several fields, no value to read.
    if (f === 'entryLink' || f === 'cardImage' || isShownOnly(f)) continue;
    const custom = f.startsWith('field.') && Object.hasOwn(own, f.slice(6)) ? own[f.slice(6)] : undefined;
    if (custom?.type === 'list') continue;
    const taxonomy = f === 'categories' ? 'categories' : f.startsWith('terms.') ? f.slice(6) : undefined;
    const terms = taxonomy ? collection.settings.taxonomies?.[taxonomy]?.terms : undefined;
    const target = custom?.type === 'reference' ? (custom as { collection?: unknown }).collection : undefined;
    const referenced = typeof target === 'string' && Object.hasOwn(state.collections ?? {}, target) ? state.collections[target] : undefined;
    const options: Choice[] | undefined =
      (sch as { options?: Choice[] }).options ??
      (terms && typeof terms === 'object'
        ? Object.entries(terms).map(([value, t]) => ({ value, label: typeof t?.label === 'string' && t.label ? t.label : value }))
        : undefined) ??
      (referenced
        ? Object.values(referenced.entries ?? {})
            .filter((e) => e && typeof e.id === 'string')
            .map((e) => ({ value: e.id, label: entryTitle({ collection: referenced, entry: e }) }))
            .sort((a, b) => a.label.localeCompare(b.label))
        : undefined);
    const kind: FilterKind =
      sch.type === 'boolean'
        ? 'yesno'
        : isEntryDateField(collection, f)
          ? 'date'
          : sch.type === 'number'
            ? 'number'
            : options
              ? 'choice'
              : PRESENCE_TYPES.has(sch.type) || PRESENCE_TYPES.has(String(custom?.type))
                ? 'presence'
                : 'text';
    // A choice, grouping or reference sorts by the IDs behind its labels, and rich text by its markup: neither reads
    // in the order it shows. The same fields the collection's Index settings sort by.
    const sortable =
      kind !== 'choice' &&
      kind !== 'presence' &&
      (sch.type === 'string' || sch.type === 'number' || sch.type === 'boolean' || kind === 'date');
    out.push([f, { label: sch.label, kind, sortable, ...(taxonomy ? { many: true } : {}), ...(options ? { options } : {}) }]);
  }
  return out;
}

/**
 * A clause's value as typed: a number when it reads as one and the field holds numbers, a yes/no for one, today for a
 * date's comparison however it is written, else text.
 */
function typedValue(raw: string, kind: FilterKind | undefined, op: QueryOperator): QueryClause['value'] {
  if (op === 'exists') return undefined;
  if (kind === 'date' && TODAY_OPERATORS.includes(op) && raw.trim().toLowerCase() === TODAY) return TODAY;
  const one = (v: string): string | number | boolean =>
    kind === 'number' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : kind === 'yesno' ? v.trim() === 'true' : v;
  if (op === 'in')
    return raw
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
      .map(one);
  return one(raw);
}

/** The values a clause compares with, as a list (one, or the several of "is one of"). */
const valuesOf = (c: QueryClause): unknown[] => (Array.isArray(c.value) ? c.value : c.value === undefined ? [] : [c.value]);

/** What one filter does on its own: let every entry through, none, or some. */
type Reach = 'all' | 'none' | 'some';

/**
 * What is wrong with a filter as it stands, said under its sentence and on its value; undefined when nothing is. A
 * filter waiting for its value says what it does meanwhile (`reach`), which depends on its test: a blank "contains"
 * lets every entry through, a blank "is" none.
 */
function clauseGap(c: QueryClause, field: FilterField | undefined, reach: Reach): string | undefined {
  if (!field) return 'Its field is gone: choose another, or remove the filter.';
  if (c.op === 'exists') return undefined;
  const values = valuesOf(c).filter((v) => String(v ?? '').trim() !== '');
  const meanwhile = reach === 'all' ? ' Until then it leaves every entry in.' : reach === 'none' ? ' Until then no entry matches.' : '';
  if (!values.length) return (c.op === 'in' && field.options ? 'Tick at least one.' : 'Give it a value.') + meanwhile;
  if (field.kind === 'number' && values.some((v) => typeof v !== 'number')) return 'Type a number.' + meanwhile;
  if (field.options && values.some((v) => !field.options!.some((o) => o.value === v))) return 'Choose one of its values.' + meanwhile;
  return undefined;
}

/**
 * A filter as the sentence its row reads, in parts: "Office" "is one of" "London, Leeds"; "Start date" "is before"
 * "today". The test is the quieter word between the two the author chose.
 */
function sentenceOf(c: QueryClause, field: FilterField | undefined, label: string): { field: string; test: string; value: string } {
  const test = testOf(c);
  const words = { field: label, test: testWord(test, field), value: '' };
  if (test === 'exists' || test === 'empty') return words;
  if (field?.kind === 'yesno') return { ...words, value: c.value === true ? 'Yes' : 'No' };
  const name = (v: unknown): string => {
    const s = String(v ?? '');
    const option = field?.options?.find((o) => o.value === s);
    if (option) return option.label;
    // A value deleted from its field (an office, a department, an entry): said, never its stored key.
    if (field?.options) return 'a value no longer available';
    if (field?.kind === 'date') return s === TODAY ? 'today' : formatDateFieldValue(s, 'en');
    return field?.kind === 'number' ? s : `“${s}”`;
  };
  const values = valuesOf(c).filter((v) => String(v ?? '').trim() !== '');
  return { ...words, value: values.length ? values.map(name).join(', ') : '…' };
}

/** How a field sorts, for the words its two directions take. */
const sortKind = (field: FilterField | undefined): SortWordsKind =>
  field?.kind === 'date' ? 'date' : field?.kind === 'number' ? 'number' : field?.kind === 'yesno' ? 'yesno' : 'text';

/** Which entries, in what order and how many: the controls of one collection query. `note` is what it finds. */
export function QueryControls({
  state,
  owner,
  query,
  onChange,
  note,
  fixed,
  max
}: {
  state: ProjectState;
  owner: OwnerRef;
  query: CollectionQuery;
  onChange: (q: CollectionQuery) => void;
  note?: ReactNode;
  /** Its entries are fixed when the site is generated, the same wherever it shows (a form's choices): it names its collection, never compares with today and never leaves out the page's entry. */ fixed?: boolean;
  /** The most entries the list it fills can show (its component's own limit), which Show at most left empty stops at. */
  max?: number;
}) {
  const id = useId();
  /** Whether a date comparison can be with today's date. */
  const todayFor = (op: QueryOperator) => !fixed && TODAY_OPERATORS.includes(op);
  const choices = fixed ? collectionChoices(state, owner).filter((c) => c.value !== CURRENT_COLLECTION) : collectionChoices(state, owner);
  const collectionId =
    query.collectionId === CURRENT_COLLECTION && (owner.kind === 'template' || owner.kind === 'archive') ? owner.id : query.collectionId;
  const collection = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
  const readable = filterFields(state, collection);
  const fieldOf = (f: string) => readable.find(([k]) => k === f)?.[1];
  const set = (patch: Partial<CollectionQuery>) => onChange(normalizeCollectionQuery({ ...query, ...patch }) ?? query);
  const where = query.where ?? [];
  const sort = query.sort?.[0];
  // What a filter does on its own, for one still waiting for its value (read only then).
  const reachOf = (c: QueryClause): Reach => {
    if (!collection) return 'none';
    const n = queryEntries(state, { collectionId: collection.settings.id, where: [c] }).length;
    return n === 0 ? 'none' : n === queryEntries(state, { collectionId: collection.settings.id }).length ? 'all' : 'some';
  };
  const gapOf = (c: QueryClause) => {
    const field = fieldOf(c.field);
    return clauseGap(c, field, field && c.op !== 'exists' ? reachOf(c) : 'some');
  };

  // One filter is open at a time, as one of a list's items is: the first that is not finished, to begin with.
  const [open, setOpen] = useState<number | null>(() => {
    const gap = where.findIndex((c) => gapOf(c));
    return gap >= 0 ? gap : null;
  });
  // Where focus goes once the filter just added or removed is drawn: the new filter's field, the row that took the
  // removed one's place, or Add a filter when none is left. Never the page's body.
  const box = useRef<HTMLDivElement>(null);
  const focusNext = useRef<{ to: 'field' | 'row' | 'add'; index: number; count: number; at: number } | null>(null);
  useEffect(() => {
    const next = focusNext.current;
    if (!next || !box.current) return;
    if (performance.now() - next.at > 5000) return void (focusNext.current = null);
    if (where.length !== next.count) return;
    const target =
      next.to === 'add'
        ? box.current.querySelector<HTMLElement>('.cq-add')
        : box.current.querySelector<HTMLElement>(
            `[data-clause="${next.index}"] ${next.to === 'field' ? '.cq-filter-field' : '.list-editor-head > button.title'}`
          );
    if (!target) return;
    focusNext.current = null;
    target.focus();
  });
  const add = () => {
    focusNext.current = { to: 'field', index: where.length, count: where.length + 1, at: performance.now() };
    setOpen(where.length);
    set({ where: [...where, { field: readable[0]?.[0] ?? 'title', op: 'exists' }] });
  };
  const remove = (i: number) => {
    const left = where.length - 1;
    focusNext.current = left
      ? { to: 'row', index: Math.min(i, left - 1), count: left, at: performance.now() }
      : { to: 'add', index: 0, count: 0, at: performance.now() };
    setOpen((o) => (o === null || o === i ? null : o > i ? o - 1 : o));
    set({ where: where.filter((_, j) => j !== i) });
  };

  const sortField = sort && sort.field !== ENTRY_ORDER_FIELD ? sort.field : '';
  const sortGone = !!sortField && !fieldOf(sortField);
  // Show at most's refusal (a number the list can't show), said on the field while the last good number holds.
  const [limitProblem, setLimitProblem] = useState<string | undefined>(undefined);
  const direction = sort?.direction === 'desc' ? 'desc' : 'asc';
  const words = SORT_DIRECTION_WORDS[sortField ? sortKind(fieldOf(sortField)) : 'order'];
  return (
    <div className="cq" data-query={query.collectionId} ref={box}>
      <Field
        label="Collection"
        controlId={`${id}-c`}
        error={choices.some((c) => c.value === query.collectionId) ? undefined : 'The collection it showed is gone: choose another.'}
      >
        <select
          id={`${id}-c`}
          className="select sm"
          value={query.collectionId}
          // Another collection has other fields, so its filters and order start again; how many it shows stays.
          onChange={(e) => onChange({ collectionId: e.target.value, ...(query.limit !== undefined ? { limit: query.limit } : {}) })}
        >
          {!choices.some((c) => c.value === query.collectionId) && (
            <option value={query.collectionId}>Collection no longer available</option>
          )}
          {choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      {note}
      {where.length > 0 && (
        <div className="cq-filters" role="group" aria-labelledby={`${id}-w`}>
          <div className="field-label" id={`${id}-w`}>
            Only entries where
          </div>
          {where.map((c, i) => {
            const field = fieldOf(c.field);
            const label = field?.label ?? 'A field no longer available';
            const gap = gapOf(c);
            const isOpen = open === i;
            const rowId = `${id}-f${i}`;
            const said = sentenceOf(c, field, label);
            return (
              <div
                className="list-editor-item cq-filter"
                key={i}
                data-clause={i}
                data-open={isOpen || undefined}
                role="group"
                aria-label={`Filter ${i + 1}`}
              >
                <div className="list-editor-head">
                  <button
                    className="title"
                    aria-expanded={isOpen}
                    aria-controls={`${rowId}-body`}
                    // Named by its sentence alone, so a problem under it is read once, as its description.
                    aria-labelledby={`${rowId}-said`}
                    aria-describedby={gap && !isOpen ? `${rowId}-gap` : undefined}
                    onClick={() => setOpen(isOpen ? null : i)}
                  >
                    <DisclosureMark />
                    <span className="list-editor-text">
                      <span className="list-editor-name cq-sentence" id={`${rowId}-said`}>
                        {i > 0 && (
                          <span className="cq-and" aria-hidden="true">
                            and{' '}
                          </span>
                        )}
                        {said.field} <span className="cq-test">{said.test}</span>
                        {said.value && ` ${said.value}`}
                      </span>
                      {gap && !isOpen && (
                        <span className="field-error list-editor-status" id={`${rowId}-gap`}>
                          {gap}
                        </span>
                      )}
                    </span>
                  </button>
                  <Tooltip label={`Remove “${label}” filter`}>
                    <button className="icon-btn sm list-editor-remove" aria-label={`Remove filter ${i + 1}`} onClick={() => remove(i)}>
                      <Trash2 />
                    </button>
                  </Tooltip>
                </div>
                {isOpen && (
                  <FilterEditor
                    id={rowId}
                    index={i}
                    clause={c}
                    field={field}
                    readable={readable}
                    today={todayFor}
                    gap={gap}
                    onChange={(next) => set({ where: where.map((w, j) => (j === i ? next : w)) })}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
      {collection && (
        <button className="btn btn-sm cq-add" onClick={add}>
          <Plus aria-hidden="true" /> Add a filter
        </button>
      )}
      <Field
        label="Sort entries by"
        controlId={`${id}-s`}
        // As Index settings explain their order.
        info={sortField ? 'Entries without a value go last.' : 'The order set in the entries list; newest first if none is set.'}
        error={sortGone ? 'Its field is gone: choose another.' : undefined}
      >
        <select
          id={`${id}-s`}
          className="select sm"
          aria-invalid={sortGone || undefined}
          aria-describedby={[sortGone ? `${id}-s-note` : '', `${id}-s-info`].filter(Boolean).join(' ')}
          value={sortField}
          onChange={(e) =>
            set({
              sort: e.target.value
                ? [{ field: e.target.value, ...(direction === 'desc' ? { direction: 'desc' as const } : {}) }]
                : undefined
            })
          }
        >
          <option value="">Collection order</option>
          {sortGone && <option value={sortField}>Field no longer available</option>}
          {readable
            .filter(([f, s]) => s.sortable || f === sortField)
            .map(([f, s]) => (
              <option key={f} value={f}>
                {s.label}
              </option>
            ))}
        </select>
        <Segmented
          full
          label="Sort direction"
          value={direction}
          options={[
            { value: 'asc', label: words.asc },
            { value: 'desc', label: words.desc }
          ]}
          // The collection's own order runs as its entries list sets it, or the other way: its editorial order reversed.
          onChange={(d) =>
            set({
              sort: sortField
                ? [{ field: sortField, ...(d === 'desc' ? { direction: 'desc' as const } : {}) }]
                : d === 'desc'
                  ? [{ field: ENTRY_ORDER_FIELD, direction: 'desc' }]
                  : undefined
            })
          }
        />
      </Field>
      <div className="cq-inline">
        <Field
          label="Show at most"
          controlId={`${id}-l`}
          error={
            limitProblem &&
            `${limitProblem} ${
              query.limit !== undefined
                ? `Until then it shows at most ${query.limit}.`
                : max === undefined
                  ? 'Until then it shows every entry it finds.'
                  : `Until then it shows up to ${max}.`
            }`
          }
          hint={
            max === undefined ? 'Leave empty to show every entry it finds.' : `Leave empty to show up to ${max}, the most this list holds.`
          }
        >
          {/* Kept when it is left or Enter is pressed, so 12 is one edit, not 1 then 12; a number the list can't show
              is held back with the reason, and the last good one stays. */}
          <DraftInput
            id={`${id}-l`}
            className="input sm cq-limit"
            // Text, not number: a number field reads a half-typed "-" as empty, which would clear the limit.
            type="text"
            placeholder={max === undefined ? 'All' : `Up to ${max}`}
            value={query.limit === undefined ? '' : String(query.limit)}
            check={(v) => {
              const t = v.trim();
              if (t === '') return null;
              const n = Number(t);
              const top = max ?? Infinity;
              return Number.isInteger(n) && n >= 0 && n <= top
                ? null
                : { message: max === undefined ? 'Enter a whole number, 0 or more.' : `Enter a whole number from 0 to ${max}.` };
            }}
            onProblem={(p) => setLimitProblem(p?.message)}
            onCommit={(v) => set({ limit: v.trim() === '' ? undefined : Number(v.trim()) })}
          />
        </Field>
      </div>
      {owner.kind === 'template' && !fixed && (
        <label className="cq-check">
          <input
            type="checkbox"
            checked={!!query.excludeCurrent}
            onChange={(e) => set({ excludeCurrent: e.target.checked || undefined })}
          />{' '}
          Leave out the entry whose page it is on
        </label>
      )}
    </div>
  );
}

/**
 * One filter, open: its field, its test and its value, each labelled, one under another, so none is cut short in a
 * narrow panel. Another field keeps the test and value only while they still mean something for it.
 */
function FilterEditor({
  id,
  index,
  clause: c,
  field,
  readable,
  today,
  gap,
  onChange
}: {
  id: string;
  index: number;
  clause: QueryClause;
  field: FilterField | undefined;
  readable: Array<[string, FilterField]>;
  today: (op: QueryOperator) => boolean;
  gap: string | undefined;
  onChange: (next: QueryClause) => void;
}) {
  const n = index + 1;
  const kind = field?.kind;
  const options = field?.options;
  const test = testOf(c);
  const tests = KIND_TESTS[kind ?? 'text'];
  const typed = Array.isArray(c.value) ? c.value.join(', ') : String(c.value ?? '');
  const chooseField = (f: string) => {
    // A date waiting to be kept belongs to the filter as it was.
    clearTimeout(dateWait.current);
    const next = readable.find(([k]) => k === f)?.[1];
    // A choice's value must be one of the new field's own options, every one of them for "is one of".
    const fits = !next?.options || valuesOf(c).every((v) => next.options!.some((o) => o.value === v));
    if (next && next.kind === kind && KIND_TESTS[next.kind].includes(test) && fits) return onChange({ ...c, field: f });
    // Otherwise it starts on a finished filter that already says something: a choice is its first value, a yes-or-no is
    // Yes, and anything else is set.
    const first = next?.options?.[0]?.value;
    onChange(
      first !== undefined
        ? { field: f, op: 'eq', value: first }
        : next?.kind === 'yesno'
          ? { field: f, op: 'eq', value: true }
          : { field: f, op: 'exists' }
    );
  };
  const chooseTest = (t: Test) => {
    clearTimeout(dateWait.current);
    if (t === 'exists') return onChange({ field: c.field, op: 'exists' });
    if (t === 'empty') return onChange({ field: c.field, op: 'exists', value: false });
    const op = t;
    // A choice leaving "is one of" keeps one of its chosen options, never them joined as one; a choice entering it keeps
    // the one it had.
    if (options && op !== 'in') {
      const first = valuesOf(c)
        .map(String)
        .find((v) => options.some((o) => o.value === v));
      return onChange({ field: c.field, op, value: first ?? options[0]?.value ?? '' });
    }
    if (options) {
      // Entering "is one of" from a test with no value, the first option is ticked, so the filter still finds something.
      const kept = valuesOf(c)
        .map(String)
        .filter((v) => options.some((o) => o.value === v));
      return onChange({ field: c.field, op, value: kept.length || !options.length ? kept : [options[0].value] });
    }
    if (kind === 'yesno') return onChange({ field: c.field, op, value: c.value !== false });
    // A date starts at today where it can compare with today, and at today's date where it cannot.
    if (kind === 'date' && !typed.trim()) return onChange({ field: c.field, op, value: today(op) ? TODAY : todayDate() });
    if (kind === 'date' && typed === TODAY && !today(op)) return onChange({ field: c.field, op, value: todayDate() });
    onChange({ field: c.field, op, value: typedValue(typed, kind, op) });
  };
  const value = (v: QueryClause['value']) => onChange({ field: c.field, op: c.op, value: v });
  // A date picked from the calendar is kept as it is picked, without waiting for the field to be left; one typed is
  // kept once the author pauses on a whole date, so each digit of a year is not an edit of its own.
  const dateWait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dateInput = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  useEffect(() => () => clearTimeout(dateWait.current), []);
  const liveDate = (v: string) => {
    clearTimeout(dateWait.current);
    if (/^\d{4}-\d{2}-\d{2}$/.test(v) && Number(v.slice(0, 4)) >= 1000 && v !== typed)
      dateWait.current = setTimeout(() => value(typedValue(v, kind, c.op)), 600);
  };
  const hintId = `${id}-hint`;

  const hint =
    gap ??
    (c.op === 'in' && !options && kind !== 'yesno' ? 'Separate the values with commas.' : undefined) ??
    (kind === 'date' && c.value === TODAY ? 'The day each visitor sees the list.' : undefined);

  // What is wrong is said on the control that puts it right: the field when it is gone, otherwise the value.
  const described = hint && field ? hintId : undefined;
  const invalid = (!!field && !!gap) || undefined;
  // Ticked values its field no longer offers.
  const stale = options
    ? valuesOf(c)
        .map(String)
        .filter((v) => v.trim() && !options.some((o) => o.value === v))
    : [];
  let control: ReactNode = null;
  if (test === 'exists' || test === 'empty') control = null;
  else if (kind === 'yesno')
    control = (
      <Segmented
        full
        label={`Filter ${n} value`}
        describedBy={described}
        value={c.value === true ? 'true' : 'false'}
        options={[
          { value: 'true', label: 'Yes' },
          { value: 'false', label: 'No' }
        ]}
        onChange={(v) => value(v === 'true')}
      />
    );
  else if (options && c.op === 'in')
    control = (
      // "is one of" a choice's options: each option, ticked, by the words the author gave it.
      <div className="cq-options" role="group" aria-label={`Filter ${n} values`} aria-describedby={described} data-invalid={invalid}>
        {stale.length > 0 && (
          // Values deleted from the field stay ticked, under a name, until the author unticks them: repaired in place.
          <label className="cq-check">
            <input
              type="checkbox"
              aria-invalid={invalid}
              checked
              onChange={() =>
                value(
                  valuesOf(c)
                    .map(String)
                    .filter((v) => !stale.includes(v))
                )
              }
            />{' '}
            {stale.length === 1 ? 'A value no longer available' : `${stale.length} values no longer available`}
          </label>
        )}
        {options.map((o) => {
          const chosen = valuesOf(c).map(String);
          return (
            <label key={o.value} className="cq-check">
              <input
                type="checkbox"
                aria-invalid={invalid}
                checked={chosen.includes(o.value)}
                onChange={(e) => value(e.target.checked ? [...chosen, o.value] : chosen.filter((v) => v !== o.value))}
              />{' '}
              {o.label}
            </label>
          );
        })}
      </div>
    );
  else if (options)
    control = (
      <select
        className="select sm"
        aria-label={`Filter ${n} value`}
        aria-describedby={described}
        aria-invalid={invalid}
        value={String(c.value ?? '')}
        onChange={(e) => value(e.target.value)}
      >
        {!options.some((o) => o.value === c.value) && (
          <option value={String(c.value ?? '')}>{String(c.value ?? '') ? 'Value no longer available' : 'Choose…'}</option>
        )}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  else if (kind === 'date')
    control = (
      <div className="cq-date">
        {today(c.op) && (
          <Segmented
            full
            label={`Filter ${n} compares with`}
            describedBy={described}
            value={c.value === TODAY ? 'today' : 'date'}
            options={[
              { value: 'today', label: 'Today' },
              { value: 'date', label: 'A date' }
            ]}
            onChange={(v) => value(v === 'today' ? TODAY : todayDate())}
          />
        )}
        {c.value !== TODAY && (
          <DraftInput
            className="input sm"
            // A date and time the filter already compares with (one the assistant wrote) is shown, and kept, to the minute.
            type={isCalendarDateTime(typed) ? 'datetime-local' : 'date'}
            ariaLabel={`Filter ${n} value`}
            aria-describedby={described}
            aria-invalid={invalid}
            value={typed}
            onLive={liveDate}
            // Put back (Escape) or kept, nothing is left waiting.
            onDirty={(dirty) => {
              if (!dirty) clearTimeout(dateWait.current);
            }}
            inputRef={dateInput}
            onCommit={(v) => {
              clearTimeout(dateWait.current);
              // A date or time half cleared reads as blank: it is unfinished, never a filter on no date.
              if (v === '' && dateInput.current instanceof HTMLInputElement && dateInput.current.validity.badInput) return false;
              value(typedValue(v, kind, c.op));
            }}
          />
        )}
      </div>
    );
  else
    control = (
      // Kept as typed until it is committed: a list's trailing comma, or a number half typed, is never read back over it.
      <DraftInput
        className="input sm"
        ariaLabel={`Filter ${n} value`}
        aria-describedby={described}
        aria-invalid={invalid}
        value={typed}
        onCommit={(v) => value(typedValue(v, kind, c.op))}
      />
    );

  return (
    <div className="list-editor-body cq-filter-body" id={`${id}-body`}>
      <label className="cq-filter-label" htmlFor={`${id}-field`}>
        Field
      </label>
      <select
        id={`${id}-field`}
        className="select sm cq-filter-field"
        aria-label={`Filter ${n} field`}
        aria-invalid={!field || undefined}
        aria-describedby={!field && hint ? hintId : undefined}
        value={c.field}
        onChange={(e) => chooseField(e.target.value)}
      >
        {!field && <option value={c.field}>Field no longer available</option>}
        {readable.map(([f, s]) => (
          <option key={f} value={f}>
            {s.label}
          </option>
        ))}
      </select>
      <label className="cq-filter-label" htmlFor={`${id}-test`}>
        Test
      </label>
      <select
        id={`${id}-test`}
        className="select sm"
        aria-label={`Filter ${n} test`}
        value={test}
        onChange={(e) => chooseTest(e.target.value as Test)}
      >
        {/* A test the field does not offer (set by hand or by the AI) stays listed, so the filter says what it does. */}
        {(tests.includes(test) ? tests : [...tests, test]).map((t) => (
          <option key={t} value={t}>
            {testWord(t, field)}
          </option>
        ))}
      </select>
      {control && (
        <>
          <span className="cq-filter-label" aria-hidden="true">
            Value
          </span>
          {control}
        </>
      )}
      {hint && (
        <div className={gap ? 'field-error cq-filter-note' : 'field-hint cq-filter-note'} id={hintId}>
          {hint}
        </div>
      )}
    </div>
  );
}

/**
 * What a query finds here, at most `max`, at the head of its controls: how many, of how many it matches when a limit
 * holds it back, the titles of the first few, and how many drafts and scheduled entries it leaves out. Where the editor
 * offers the way to Content (#3018), each title opens its entry and those left out can be reviewed there; `jumps` (the collection
 * and its Add) close it. The count is said as a status when the query changes; the links sit outside it, so nothing is
 * said twice. Finding none, it says why, the cause the author would fix first: a field the query reads that the
 * collection no longer has, a limit of 0, a collection with no entries, then the filters.
 *
 * `held`: the count is held at the top of the Inspector while the card has scrolled away and the query's controls
 * are still in view, so a filter changed far down still shows what it finds. `problem`: what each item shows needs
 * fixing, said in the card too, since a count alone would read as all well.
 */
function FoundEntries({
  state,
  owner,
  query,
  max,
  from,
  jumps,
  held,
  problem
}: {
  state: ProjectState;
  owner: OwnerRef;
  query: CollectionQuery;
  max?: number;
  from: ElementRef;
  jumps?: ReactNode;
  held?: boolean;
  problem?: string;
}) {
  // In a collection's layout, the entry the canvas shows it on is the current one.
  const sample = useStore((s) =>
    s.templateMode && !s.templateMode.archive && owner.kind === 'template' && s.templateMode.collectionId === owner.id
      ? s.templateMode.entryId
      : null
  );
  const collection = queryCollectionOf(state, owner, query);
  const offered = useStore(contentJumpsOffered) && !!collection;
  // Drawn again as a scheduled entry's time comes, so what is said left out, and why, stays so (#6487).
  useScheduleTick();
  const place = owner.kind === 'template' || owner.kind === 'archive' ? { entry: { collectionId: owner.id, entryId: sample ?? '' } } : {};
  const all = queryEntries(state, query, place);
  const found = max === undefined ? all : all.slice(0, max);
  // How many it matches before its limit (and the list's own cap) holds it back.
  const matched =
    query.limit === undefined && found.length === all.length
      ? found.length
      : queryEntries(state, { ...query, limit: undefined }, place).length;
  // What it matches but the website leaves out: drafts, and entries waiting for their time (#6487), each under its own
  // status in Content.
  const leftOut = collection ? queryEntries(state, query, place, { drafts: true }) : [];
  // Read from the entry itself: one left out that is no draft is waiting, whatever the clock has done since.
  const drafts = leftOut.filter((e) => e.draft !== false).length;
  const scheduled = leftOut.length - drafts;
  // None found only because the entry whose page it is on is left out.
  const onlySelf =
    !found.length && !!query.excludeCurrent && queryEntries(state, { ...query, excludeCurrent: undefined }, place).length > 0;
  const name = collection?.settings.name ?? '';
  const noun = entryNounLower(collection);
  const empty = !!collection && !Object.keys(collection.entries ?? {}).length;
  // A field the query filters or sorts by that the collection no longer has: the query finds nothing until it is changed.
  const fields = collection ? rowFieldSchemas(collection) : {};
  const gone = collection
    ? [...(query.where ?? []).map((c) => c.field), ...(query.sort ?? []).map((k) => k.field)].find(
        (f) => f !== ENTRY_ORDER_FIELD && !Object.hasOwn(fields, f)
      )
    : undefined;
  // A synced collection is changed at its source: its entries are viewed in Content, never edited there.
  const verb = isReadOnlyCollection(collection) ? 'View' : 'Open';
  const some = (n: number) => (n === 1 ? `one ${noun}` : `${n} ${pluralNoun(noun)}`);
  const count = found.length
    ? found.length < matched
      ? `Shows ${found.length} of ${matched} matching ${pluralNoun(noun)}`
      : `Shows ${some(found.length)}`
    : undefined;
  // The headline is the step that stops it first; what it finds follows when that step is not the finding.
  const [headline, next] = !collection
    ? ['Choose a collection: the one it showed is gone.', undefined]
    : problem
      ? [problem, found.length ? `It finds ${some(found.length)}.` : undefined]
      : count
        ? [count, undefined]
        : gone
          ? [`Shows nothing: a field it filters or sorts by is gone from ${name}.`, 'Change or remove what uses it below.']
          : query.limit === 0
            ? ['Shows nothing: Show at most is 0.', 'Change it below.']
            : onlySelf
              ? [
                  'Shows nothing: its only match is the entry whose page it is on.',
                  'Untick Leave out the entry whose page it is on, below.'
                ]
              : empty
                ? [`${name} has no ${pluralNoun(noun)} yet.`, undefined]
                : query.where?.length
                  ? [`No published ${pluralNoun(noun)} match these filters.`, 'Change or remove a filter below.']
                  : [`No published ${pluralNoun(noun)} yet.`, undefined];
  const shown = found.slice(0, 3);
  const more = found.length - shown.length;
  const titles = collection ? shown.map((e) => entryTitle({ collection, entry: e })) : [];
  const first = titles[0];
  const card = useRef<HTMLDivElement>(null);
  return (
    <>
      <div className="cq-found" data-none={found.length ? undefined : true} ref={card}>
        {/* One status, kept while what it says changes (none found, then some), so the change is heard: with the first
            title, so a change in who it finds is heard even when how many is not. */}
        {/* Focusable from code only: where the held headline below returns to. */}
        <p className={problem || !collection ? 'cq-found-count field-error' : 'cq-found-count'} tabIndex={-1}>
          <span role="status">
            {headline}
            {titles.length > 0 &&
              (headline === count ? (
                <span className="sr-only">: {titles.join(', ')}</span>
              ) : (
                // A step stops it first, and what it finds is still heard as it changes.
                <span className="sr-only">
                  {' '}
                  {count}: {titles.join(', ')}.
                </span>
              ))}
          </span>
        </p>
        {next && <p className="cq-found-next">{next}</p>}
        {shown.length > 0 && (
          <ul className="cq-found-list">
            {shown.map((e) => (
              <li key={e.id}>
                {offered ? (
                  <button
                    type="button"
                    className="link-btn"
                    aria-label={`${verb} ${entryTitle({ collection: collection!, entry: e })} in ${name}`}
                    onClick={() => void openEntryFrom({ collection: collection!, entry: e }, { section: from })}
                  >
                    {entryTitle({ collection: collection!, entry: e })}
                  </button>
                ) : (
                  entryTitle({ collection: collection!, entry: e })
                )}
              </li>
            ))}
            {more > 0 && <li className="cq-found-more">and {more} more</li>}
          </ul>
        )}
        {(
          [
            { status: 'drafts', label: 'Drafts', n: drafts, one: 'draft', many: 'drafts' },
            { status: 'scheduled', label: 'Scheduled', n: scheduled, one: `scheduled ${noun}`, many: `scheduled ${pluralNoun(noun)}` }
          ] as const
        ).map(
          ({ status, label, n, one, many }) =>
            n > 0 && (
              <p key={status} className="cq-found-drafts">
                {n === 1 ? `One matching ${one} is left out.` : `${n} matching ${many} are left out.`}
                {offered && (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="link-btn"
                      aria-label={`Review ${n === 1 ? 'it' : 'them'} in Content, under ${label}`}
                      onClick={() => void openSourceCollection(collection!.settings.id, { section: from }, status)}
                    >
                      Review {n === 1 ? 'it' : 'them'} in Content
                    </button>
                  </>
                )}
              </p>
            )
        )}
        {jumps}
      </div>
      {held && (
        // The headline again while the card is scrolled away (shown only then), with the first title, and the way back
        // to the card.
        <div className="cq-held">
          <button
            type="button"
            className="cq-held-btn"
            onClick={() => {
              card.current?.scrollIntoView({ block: 'nearest' });
              card.current?.querySelector<HTMLElement>('.cq-found-count')?.focus({ preventScroll: true });
            }}
          >
            <span className="cq-held-text">
              <span className="cq-held-what" data-alone={!(first && headline === count) || undefined}>
                {headline}
              </span>
              {first && headline === count && <span className="cq-held-first">{first}</span>}
            </span>
            {/* Says where it goes: up, to the card. */}
            <ArrowUp className="cq-held-go" aria-hidden="true" />
            <span className="sr-only">: back to what it finds</span>
          </button>
        </div>
      )}
    </>
  );
}

/** How many of a list's items its component shows at most (#1931): its schema's limit, and its top level's for a menu. */
function listCap(schema: { max?: unknown; maxTopLevel?: unknown }, connection: { fields?: { sub?: unknown } } | null): number | undefined {
  const cap = Math.min(
    typeof schema.max === 'number' ? schema.max : Infinity,
    typeof schema.maxTopLevel === 'number' && !connection?.fields?.sub ? schema.maxTopLevel : Infinity
  );
  return Number.isFinite(cap) ? cap : undefined;
}

/**
 * The way from a list or loop that shows a collection to that collection in Content (#3018): Open ‹Collection› (View,
 * for one synced from a source) and Add ‹entry›, which opens its new-entry form ready to type in. None for a list whose
 * collection is gone (its source problem says so), nor for a live session's viewer, who has no Content.
 */
function SourceJumps({ collection, from, footer }: { collection: Collection | undefined; from: ElementRef; footer?: boolean }) {
  const offered = useStore(contentJumpsOffered);
  const canAdd = useStore((s) => entryAddOffered(s, collection));
  if (!collection || !offered) return null;
  const { id, name } = collection.settings;
  // Closing what a query finds, they are its card's quiet footer; on their own (an archive's loop, a copy editor's
  // Shows) they are bordered buttons.
  const btn = footer ? 'btn btn-sm btn-ghost' : 'btn btn-sm';
  return (
    <div className="cq-jumps" role="group" aria-label={`${name} in Content`}>
      <button type="button" className={btn} onClick={() => void openSourceCollection(id, { section: from })}>
        <Library aria-hidden="true" /> {isReadOnlyCollection(collection) ? 'View' : 'Open'} {name}
      </button>
      {canAdd && (
        <button type="button" className={btn} onClick={() => void openSourceCollection(id, { section: from }, 'add')}>
          <Plus aria-hidden="true" /> Add {entryNounLower(collection)}
        </button>
      )}
    </div>
  );
}

/**
 * What a list says in its place on the site while its query finds no published entry (#2870): the author's own words,
 * kept for this one list, so each language's page says it in its own. Empty, the list shows nothing then.
 */
function EmptyMessageField({ value, onCommit }: { value: string; onCommit: (text: string) => void }) {
  const id = useId();
  return (
    <Field
      label="When nothing matches, show"
      controlId={`${id}-e`}
      hint="Shown on the site in the list’s place. Leave empty to show nothing."
    >
      <DraftInput
        id={`${id}-e`}
        className="input sm"
        limit={TEXT_LIMITS.listEmpty}
        quietCount
        // An example, never a default: left empty, the list shows nothing.
        placeholder="e.g. No entries match yet."
        value={value}
        onCommit={(v) => onCommit(v)}
      />
    </Field>
  );
}

/** A source's empty-state message as an edit sends it: trimmed, and left out when blank or not text (damaged by hand). */
const withEmpty = (text: unknown): { empty?: string } => (typeof text === 'string' && text.trim() ? { empty: text.trim() } : {});

/**
 * Whether visitors can search, filter and sort what a list shows (`what`: its items, its entries), only that and in
 * their own browser, and while they can, what the collection lets them use, which its index and every list of it that
 * browses share: set under the switch, as part of it.
 */
function ListBrowsing({
  collection,
  on,
  what,
  onChange
}: {
  collection: Collection;
  on: boolean;
  what: string;
  onChange: (on: boolean) => void;
}) {
  const { id, name } = collection.settings;
  const offers = !!collectionBrowse(collection.settings);
  // Named as they are: the index only when the collection has one.
  const shared = hasArchivePages(collection.settings)
    ? `Changes apply to the ${name} index and every ${name} list with browsing on.`
    : `Changes apply to every ${name} list with browsing on.`;
  return (
    <div className="cq-browse">
      <SwitchRow
        checked={on}
        label="Let visitors browse this list"
        hint={
          on
            ? `They browse only the ${what} this list shows, with what is chosen below.`
            : `Visitors search, filter and sort only the ${what} this list shows, with ${name}’s browsing choices.`
        }
        onChange={onChange}
      />
      {on && (
        <div className="cq-browse-choices">
          <CollectionBrowsing
            collectionId={id}
            name={name}
            settings={collection.settings}
            heading
            legend="What visitors can use"
            searchScope={`the ${what} the list shows`}
            note={offers ? shared : `Choose at least one: until then the ${what} show no controls. ${shared}`}
          />
        </div>
      )}
    </div>
  );
}

/**
 * A first connection for a list: the first collection (by name) whose entry fields can fill every field an item needs,
 * each item field filled by the entry field of the same kind it best fits. Null when no collection can.
 */
function startConnection(state: ProjectState, owner: OwnerRef, node: InstanceNode, prop: string, schema: ListProp): ListConnection | null {
  for (const c of Object.values(state.collections ?? {}).sort((a, b) => a.settings.name.localeCompare(b.settings.name))) {
    const start = connectionFor(c, schema);
    if (start && !connectionProblem(state, owner, node, prop, start)) return start;
  }
  return null;
}

function connectionFor(first: ProjectState['collections'][string], schema: ListProp): ListConnection | null {
  const fields = rowFieldSchemas(first);
  const pick = (target: ListProp['fields'][string], name: string): string | undefined => {
    // A field an item needs comes from one every entry has.
    const fits = Object.entries(fields).filter(
      ([, s]) => !fieldFitProblem(s, target) && !(target.required && (!requiredKindFits(s.type, target.type) || requiredGap(s, target)))
    );
    // A field named like the item field first ("role" from field.role), then a title or picture for a name or a portrait:
    // a record's card picture, which falls back to its own picture field, else the featured image.
    return (
      fits.find(([f]) => f === `field.${name}` || f === name)?.[0] ??
      (target.type === 'image'
        ? (fits.find(([f]) => f === 'cardImage') ?? fits.find(([f]) => f === 'featuredImage'))?.[0]
        : target.type === 'link'
          ? fits.find(([f]) => f === 'entryLink')?.[0]
          : target.required || name === schema.titleField
            ? fits.find(([f]) => f === 'title')?.[0]
            : undefined) ??
      // A field an item needs takes any that fits, of its own kind first.
      (target.required ? (fits.find(([, s]) => s.type === target.type) ?? fits[0])?.[0] : undefined)
    );
  };
  const map: Record<string, string> = {};
  for (const [name, target] of Object.entries(schema.fields)) {
    const source = pick(target, name);
    if (source) map[name] = source;
  }
  return { query: { collectionId: first.settings.id }, fields: map };
}

/**
 * What an item field left unfilled shows: its default words, or nothing. Words that are only sample copy never show:
 * the item's title field shows the entry's title instead, any other nothing (see connectedItems).
 */
function unfilled(target: ListProp['fields'][string], title: boolean): string {
  if (target.required) return 'Choose a field';
  if (target.sampleDefault) return title ? 'Its title' : 'Nothing';
  const d = target.default;
  if (typeof d === 'string' && d.trim()) {
    const words = d.trim();
    return `Its default, “${words.length > 24 ? `${words.slice(0, 23)}…` : words}”`;
  }
  return 'Nothing';
}

/**
 * A placed section's list: its own items or a collection's entries. Connected, it says which entries show and which
 * entry field fills each item field, in place of the list's item editor (`manual`), which shows while it is not.
 *
 * In reading order: where the items come from; which entries (what they find leads, the filters, order and how many
 * follow); what each item shows of an entry, with what is wrong with that under it; what shows when none match; and
 * whether visitors can browse them. A rule between each part.
 */
export function ListSourceSwitch({
  state,
  owner,
  node,
  prop,
  schema,
  manual
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: InstanceNode;
  prop: string;
  schema: ListProp;
  manual: ReactNode;
}) {
  const id = useId();
  const designOffered = useStore(collectionDesignOffered);
  /** The collection whose settings are open from here, to turn its entry pages back on. */
  const [settings, setSettings] = useState<{ collectionId: string; opener: HTMLElement } | null>(null);
  const connection = node.listSources && Object.hasOwn(node.listSources, prop) ? node.listSources[prop] : undefined;
  const hasCollections = Object.keys(state.collections ?? {}).length > 0;
  if (!hasCollections && !connection) return <>{manual}</>;
  const label = schema.label.toLowerCase();
  const item = schema.itemLabel.toLowerCase();
  const send = (source: ListConnection | null, words: string) =>
    void applyOps(
      [
        {
          type: 'instance.setListSource',
          owner,
          nodeId: node.id,
          prop,
          source: source as { query: Record<string, unknown>; fields: Record<string, string>; browse?: true; empty?: string } | null
        }
      ],
      words
    );
  const mode = connection ? 'collection' : 'own';
  const toggle = (
    <ChoiceField
      label={`Show ${label} from`}
      hint={connection ? `Its own ${label} are kept, and show again when you switch back.` : undefined}
      value={mode}
      options={[
        { value: 'own', label: 'Its own items' },
        { value: 'collection', label: 'A collection' }
      ]}
      onChange={(v) => {
        if (v === mode) return;
        if (v === 'own') return send(null, `Show the ${label} from its own items`);
        const start = startConnection(state, owner, node, prop, schema);
        if (start) send(start, `Show a collection in the ${label}`);
        else
          toast(
            `No collection has fields that can fill every ${item}'s ${
              Object.values(schema.fields)
                .filter((f) => f.required)
                .map((f) => f.label.toLowerCase())
                .join(' and ') || 'fields'
            }. Give one a field of that kind first.`,
            'info'
          );
      }}
    />
  );
  // Settings closed by the list's switch to its own items, or by a role that may not change them, stay closed.
  if (settings && (!connection || !designOffered)) setSettings(null);
  if (!connection)
    return (
      <div className="cq-source" data-list-source={prop}>
        {toggle}
        {manual}
      </div>
    );
  const query = normalizeCollectionQuery(connection.query) ?? {
    collectionId: String((connection.query as { collectionId?: unknown })?.collectionId ?? '')
  };
  const collectionId =
    query.collectionId === CURRENT_COLLECTION && (owner.kind === 'template' || owner.kind === 'archive') ? owner.id : query.collectionId;
  const collection = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
  const sources = collection ? Object.entries(rowFieldSchemas(collection)) : [];
  const problem = connectionProblem(state, owner, node, prop, connection);
  /** Where a jump to Content from this list returns to (#3018). */
  const section: ElementRef = { owner, instancePath: [], nodeId: node.id };
  // A menu whose entries all show at its top level shows no more of them than it takes there (#1931).
  const shown = listCap(schema, connection);
  /**
   * The map as another collection takes it: one without entry pages is not newly given Link to its page (#3165), except
   * in an item field that must be filled.
   */
  const keptFields = (next: string): Record<string, string> => {
    const to = Object.hasOwn(state.collections ?? {}, next) ? state.collections[next] : undefined;
    if (next === query.collectionId || !to || hasDetailPages(to.settings)) return connection.fields;
    return Object.fromEntries(
      Object.entries(connection.fields).filter(([name, f]) => f !== ENTRY_LINK_FIELD || schema.fields[name]?.required)
    );
  };
  /**
   * What an item field can read: the fields offered, and the one it reads already when the collection still has it,
   * though a new choice of it is not offered. Link to its page is one, while entry pages are off (#6924).
   */
  const readable = (name: string) => {
    const chosen = connection.fields[name];
    if (!collection || !chosen || sources.some(([f]) => f === chosen)) return sources;
    const kept = rowFieldSchema(collection, chosen);
    return kept ? [...sources, [chosen, kept] as (typeof sources)[number]] : sources;
  };
  /** Whether an item field's entry field is wrong: one it needs and lacks, or one that no longer fits it. */
  const broken = (name: string, target: ListProp['fields'][string]) => {
    const chosen = connection.fields[name];
    if (!chosen) return !!target.required;
    const s = readable(name).find(([f]) => f === chosen)?.[1];
    return (
      !s || !!fieldFitProblem(s, target) || (!!target.required && (!requiredKindFits(s.type, target.type) || !!requiredGap(s, target)))
    );
  };
  return (
    <div className="cq-source cq-connected" data-list-source={prop}>
      {toggle}
      <QueryControls
        state={state}
        owner={owner}
        query={query}
        onChange={(q) => send({ ...connection, fields: keptFields(q.collectionId), query: q }, `Choose which entries the ${label} show`)}
        max={shown}
        note={
          <FoundEntries
            state={state}
            owner={owner}
            query={query}
            max={shown}
            from={section}
            held
            problem={problem ? `Fix what each ${item} shows, below: until then the ${label} can’t show.` : undefined}
            jumps={<SourceJumps collection={collection} from={section} footer />}
          />
        }
      />
      <div className="cq-part cq-map" role="group" aria-labelledby={`${id}-map`} aria-describedby={problem ? `${id}-problem` : undefined}>
        <h5 className="cq-head" id={`${id}-map`}>
          Each {item} shows
        </h5>
        {Object.entries(schema.fields).map(([name, target]) => {
          const options = readable(name);
          const unlinked = !!collection && connection.fields[name] === ENTRY_LINK_FIELD && !hasDetailPages(collection.settings);
          const described = [unlinked && `${id}-${name}-unlinked`, broken(name, target) && problem && `${id}-problem`]
            .filter(Boolean)
            .join(' ');
          return (
            <div className="cq-map-row" key={name}>
              <label htmlFor={`${id}-${name}`}>
                {target.label}
                {target.required && <RequiredMark />}
              </label>
              <select
                id={`${id}-${name}`}
                // A field left unfilled reads as a default, quieter than a field that fills it.
                className={!connection.fields[name] && !broken(name, target) ? 'select sm inherit' : 'select sm'}
                value={connection.fields[name] ?? ''}
                aria-invalid={broken(name, target) || undefined}
                aria-describedby={described || undefined}
                onChange={(e) => {
                  const fields = { ...connection.fields };
                  if (e.target.value) fields[name] = e.target.value;
                  else delete fields[name];
                  send({ ...connection, fields }, `Choose what the ${label} show as ${target.label.toLowerCase()}`);
                }}
              >
                <option value="">{unfilled(target, name === schema.titleField && !!collection && titleFills(collection, target))}</option>
                {/* A field it read that the collection no longer has: said, rather than a blank select. */}
                {connection.fields[name] && !options.some(([f]) => f === connection.fields[name]) && (
                  <option value={connection.fields[name]}>Field no longer available</option>
                )}
                {options
                  // The one chosen stays listed, so a connection that no longer fits still says what it reads.
                  .filter(
                    ([f, s]) =>
                      f === connection.fields[name] ||
                      (!fieldFitProblem(s, target) &&
                        !(target.required && (!requiredKindFits(s.type, target.type) || requiredGap(s, target))))
                  )
                  .map(([f, s]) => (
                    <option key={f} value={f}>
                      {s.label}
                    </option>
                  ))}
              </select>
              {unlinked && (
                <p className="field-hint cq-map-note">
                  <span id={`${id}-${name}-unlinked`}>
                    Each {item} shows unlinked: {collection.settings.name} has no entry pages.
                  </span>
                  {designOffered && (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="link-btn"
                        aria-label={`Collection settings of ${collection.settings.name}`}
                        onClick={(e) => setSettings({ collectionId: collection.settings.id, opener: e.currentTarget })}
                      >
                        Collection settings
                      </button>
                    </>
                  )}
                </p>
              )}
            </div>
          );
        })}
        {problem && (
          <p className="field-error cq-problem" id={`${id}-problem`}>
            {problem}
          </p>
        )}
      </div>
      <div className="cq-part">
        <EmptyMessageField
          value={typeof connection.empty === 'string' ? connection.empty : ''}
          onCommit={(text) =>
            send(
              {
                query: connection.query,
                fields: connection.fields,
                ...(connection.browse === true ? { browse: true as const } : {}),
                ...withEmpty(text)
              },
              `Change what the ${label} say when nothing matches`
            )
          }
        />
      </div>
      {collection && (
        <ListBrowsing
          collection={collection}
          on={connection.browse === true}
          what={label}
          onChange={(on) =>
            send(
              {
                query: connection.query,
                fields: connection.fields,
                ...(on ? { browse: true as const } : {}),
                ...withEmpty(connection.empty)
              },
              on ? `Let visitors search, filter and sort the ${label}` : `Stop letting visitors search, filter and sort the ${label}`
            )
          }
        />
      )}
      {/* Outside the note that opens it, which goes once entry pages are saved on. */}
      {settings && (
        <CollectionSchemaDialog
          collectionId={settings.collectionId}
          at="pages"
          opener={settings.opener}
          onClose={() => setSettings(null)}
        />
      )}
    </div>
  );
}

/**
 * In a collection's layout, what a repeat repeats: the entries a query finds, or the rows of one of the entry's list
 * fields (#2937). Elsewhere a repeat shows a query's entries alone, and this is not shown.
 */
function RepeatKindField({ state, owner, node, error }: { state: ProjectState; owner: OwnerRef; node: RepeatNode; error?: string }) {
  const id = useId();
  const collection = owner.kind === 'template' && Object.hasOwn(state.collections, owner.id) ? state.collections[owner.id] : undefined;
  // With nothing to choose from here, what is wrong is still said.
  if (!collection) return error ? <p className="field-error cq-problem">{error}</p> : null;
  const lists = Object.entries(collection.settings.fields ?? {}).filter(([, f]) => f && typeof f === 'object' && f.type === 'list');
  const read = (node.list as { $entry?: unknown }).$entry;
  const current = typeof read === 'string' ? read : '';
  const choose = (value: string) => {
    if (value === current) return;
    const name = value === AUTHORS_FIELD ? 'the authors' : value ? lists.find(([n]) => `field.${n}` === value)?.[1].label : undefined;
    void applyOps(
      [
        {
          type: 'node.setRepeatSource',
          owner,
          nodeId: node.id,
          source: value ? { $entry: value } : { $query: { collectionId: collection.settings.id } }
        }
      ],
      value ? `Repeat each row of ${name ?? 'the list'}` : 'Repeat the entries a query finds'
    );
  };
  return (
    <Field label="Repeats" controlId={id} error={error}>
      <select id={id} className="select sm" value={current} data-testid="repeat-source-kind" onChange={(e) => choose(e.target.value)}>
        <option value="">Entries of a collection</option>
        {current && current !== AUTHORS_FIELD && !lists.some(([n]) => `field.${n}` === current) && (
          <option value={current}>A list no longer available</option>
        )}
        <option value={AUTHORS_FIELD}>Each author the entry credits</option>
        {lists.map(([n, f]) => (
          <option key={n} value={`field.${n}`}>
            Each row of the entry’s {f.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** A collection loop's entries, or an entry's list rows: what it repeats, for a loop selected on the canvas. */
export function LoopSourceControls({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: RepeatNode }) {
  const list = node.list as { $query?: unknown; $archive?: unknown; $entry?: unknown; empty?: unknown };
  if (Object.hasOwn(list, '$entry')) {
    const problem = loopProblem(state, owner, getTree(state, owner), node);
    return (
      <>
        <RepeatKindField state={state} owner={owner} node={node} error={problem ?? undefined} />
        <p className="insp-note faint">
          Repeats once for each row the entry shown holds, in its order, and shows nothing for an entry with none. Each element inside shows
          a field of each row: bind it in its content.
        </p>
      </>
    );
  }
  /** Where a jump to Content from this loop returns to (#3018). */
  const section: ElementRef = { owner, instancePath: [], nodeId: node.id };
  if (list.$archive === true) {
    const collection = loopCollection(state, owner, node);
    // Which entries the index lists by date (#4227) is the index's own setting, so every layout it shows lists the same.
    const dates = collection ? archiveDatesOf(collection.settings) : undefined;
    return (
      <>
        <p className="insp-note field-hint">
          Repeats once for each entry the archive page shown lists: its share of the collection’s entries, page by page. Bind the elements
          inside to the entry’s fields.
        </p>
        <p className="insp-note faint">
          {collection && dates
            ? `Only entries whose “${entryFieldLabel(collection, dates.field)}” is ${dates.show === 'upcoming' ? 'today or later' : 'before today'} on the day the site is published, as Show in its Index settings in Pages says.`
            : 'Which entries it lists, and in what order, are set in its Index settings in Pages.'}
        </p>
        <SourceJumps collection={collection} from={section} />
      </>
    );
  }
  const query = normalizeCollectionQuery(list.$query) ?? { collectionId: '' };
  const tree = getTree(state, owner);
  const problem = loopProblem(state, owner, tree, node);
  const browse = (list as { browse?: unknown }).browse === true;
  const empty = typeof list.empty === 'string' ? list.empty : '';
  // Browsing and the message go with the query, which keeps them as it changes.
  const send = (q: CollectionQuery, on: boolean, words: string, text = empty) =>
    void applyOps(
      [
        {
          type: 'node.setRepeatSource',
          owner,
          nodeId: node.id,
          source: { $query: q as unknown as Record<string, unknown>, ...(on ? { browse: true as const } : {}), ...withEmpty(text) }
        }
      ],
      words
    );
  const collection = loopCollection(state, owner, node);
  // The same parts, in the same order, as a list shown from a collection: what it finds and its query, then what shows
  // when none match, then browsing.
  return (
    <div className="cq-source cq-connected">
      <RepeatKindField state={state} owner={owner} node={node} />
      <QueryControls
        state={state}
        owner={owner}
        query={query}
        onChange={(q) => send(q, browse, 'Choose which entries the list shows')}
        note={
          <FoundEntries
            state={state}
            owner={owner}
            query={query}
            from={section}
            held
            jumps={<SourceJumps collection={collection} from={section} footer />}
          />
        }
      />
      {/* Where a list chooses what each item shows, a loop's elements are bound one by one. */}
      <div className="cq-part">
        <h5 className="cq-head">Each entry shows</h5>
        <p className="insp-note field-hint cq-part-note">
          Each element inside shows a field of each entry: select it and bind the field under its Entry content.
        </p>
        {problem && <p className="field-error cq-problem">{problem}</p>}
      </div>
      <div className="cq-part">
        <EmptyMessageField value={empty} onCommit={(text) => send(query, browse, 'Change what the list says when nothing matches', text)} />
      </div>
      {collection && (
        <ListBrowsing
          collection={collection}
          on={browse}
          what="entries"
          onChange={(on) =>
            send(query, on, on ? 'Let visitors search, filter and sort the list' : 'Stop letting visitors search, filter and sort the list')
          }
        />
      )}
    </div>
  );
}

/**
 * Where a selected item comes from when it shows one entry of a collection (#3018): a card of a connected list, a row
 * of a collection loop. It names the entry and its collection, with Edit ‹entry› (View, for a collection synced from a
 * source), which opens the entry in Content's writer: the entry is changed only there, never on the canvas or here.
 */
export function EntrySourceNote({ state, selection }: { state: ProjectState; selection: ElementRef }) {
  const sample = useStore((s) => (s.templateMode && !s.templateMode.archive ? s.templateMode.entryId : null));
  const offered = useStore(contentJumpsOffered);
  const at = shownEntryAt(state, selection, sample);
  if (!at) return null;
  const { name } = at.collection.settings;
  const title = entryTitle(at);
  const synced = isReadOnlyCollection(at.collection);
  // A part that shows one field of the entry (its picture, its excerpt) opens the writer at it (#6933).
  const field = shownFieldOf(state, selection, at, sample);
  return (
    <div className="cq-entry" data-entry={at.entry.id}>
      <p className="muted insp-note">
        From “{title}” in {name}.{' '}
        {synced
          ? `${name} is synced from its source, so the entry is changed there.`
          : 'Its words and pictures are changed in the entry, and every list showing it follows.'}
      </p>
      {offered && (
        <button
          type="button"
          className="btn btn-sm insp-inline-btn"
          onClick={() => void openEntryFrom(at, { section: jumpSection(state, selection), item: selection }, field)}
        >
          {entryJumpLabel(at, field)}
        </button>
      )}
    </div>
  );
}

/**
 * What a selected section shows of Content, for a live session's copy editor, whose Inspector has no list controls
 * (#3018): for each of a placement's lists connected to a collection, and for a collection loop, what it finds, each
 * entry a way to it, and the way to the collection.
 */
export function SectionSources({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: GraphNode }) {
  const section: ElementRef = { owner, instancePath: [], nodeId: node.id };
  const shows: Array<{ key: string; collection: Collection; query?: CollectionQuery; max?: number }> = [];
  if (node.kind === 'repeat' && isCollectionLoop(node)) {
    const collection = loopCollection(state, owner, node);
    const list = node.list as Record<string, unknown>;
    if (collection)
      shows.push({ key: node.id, collection, ...(Object.hasOwn(list, '$query') ? { query: list.$query as CollectionQuery } : {}) });
  } else if (node.kind === 'instance') {
    const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    for (const { prop, collection } of sectionSources(state, owner, node)) {
      const connection = normalizeConnection(node.listSources![prop]);
      const schema = def?.properties[prop];
      shows.push({
        key: prop,
        collection,
        ...(connection ? { query: connection.query, max: schema?.type === 'list' ? listCap(schema, connection) : undefined } : {})
      });
    }
  }
  if (!shows.length) return null;
  return (
    <Section title="Shows" id="copy-sources" level={4}>
      {shows.map(({ key, collection, query, max }) => (
        <div key={key} className="cq-source">
          {query ? (
            <FoundEntries
              state={state}
              owner={owner}
              query={query}
              max={max}
              from={section}
              jumps={<SourceJumps collection={collection} from={section} footer />}
            />
          ) : (
            <SourceJumps collection={collection} from={section} />
          )}
        </div>
      ))}
    </Section>
  );
}
