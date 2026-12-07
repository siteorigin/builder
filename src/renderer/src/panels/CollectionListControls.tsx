/**
 * Showing a collection in a list (#677), in the inspector: a placed section's list property switches between its own
 * items and a collection's entries (which collection, which of its entries, in what order, how many, and which entry
 * field fills each item field), and a collection loop's query is chosen the same way. Every change is one edit.
 *
 * A filter reads as a sentence: the field and its test on one line, the value and its remove button on the next, and
 * "and" between filters. A yes-or-no field is filtered by Yes or No, never by typing "true". A date compares with a
 * date, or with "today": the date the list is shown on (#2266).
 */
import { Fragment, useId, type ReactNode } from 'react';
import { Library, Plus, Trash2 } from 'lucide-react';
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
  QUERY_OPERATORS,
  TODAY,
  TODAY_OPERATORS,
  normalizeCollectionQuery,
  queryEntries,
  type CollectionQuery,
  type QueryClause,
  type QueryOperator
} from '@shared/collection-query';
import { fieldFitProblem, normalizeConnection, rowFieldSchemas } from '@shared/collection-rows';
import { requiredGap, requiredKindFits } from '@shared/required';
import { isEntryDateField, isLinkedForm } from '@shared/entry-fields';
import { connectionProblem, loopCollection, loopProblem, queryCollectionOf } from '@engine/collection-sources';
import { collectionBrowse } from '@shared/collection-browse';
import { TEXT_LIMITS } from '@shared/text-limits';
import { getTree } from '@engine/tree';
import { applyOps, toast, useStore } from '../store';
import { Tooltip } from '../components/Tooltip';
import { ChoiceField, DraftInput, Field, Section, SwitchRow } from '../components/ui';
import { CollectionBrowsing } from './CollectionBrowsing';
import { contentJumpsOffered, entryAddOffered, entryTitle, openEntryFrom, openSourceCollection, sectionOf } from '../lib/collection-jumps';
import { entryAt, sectionSources } from '../lib/entry-source';
import { entryNounLower, isReadOnlyCollection, pluralNoun } from '@shared/content';
import './CollectionListControls.css';

const OP_WORDS: Record<QueryOperator, string> = {
  eq: 'is',
  ne: 'is not',
  in: 'is one of',
  contains: 'contains',
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  exists: 'is set'
};
/** A comparison said the way the field's kind reads it: a date is after or before, a number more or less. */
const DATE_WORDS: Partial<Record<QueryOperator, string>> = {
  gt: 'is after',
  gte: 'is on or after',
  lt: 'is before',
  lte: 'is on or before'
};
const opWord = (op: QueryOperator, kind: string | undefined) => (kind === 'date' && DATE_WORDS[op]) || OP_WORDS[op];
/** The tests a field of this kind can take: a yes-or-no field is or is not, or is set. */
type PropSchemaLike = { type?: string };
const opsFor = (type: string | undefined): readonly QueryOperator[] =>
  type === 'boolean' ? QUERY_OPERATORS.filter((o) => o === 'eq' || o === 'ne' || o === 'exists') : QUERY_OPERATORS;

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
 * A clause's value as typed: a number when it reads as one and the field holds numbers, a yes/no for one, today for a
 * date's comparison however it is written, else text.
 */
function typedValue(raw: string, type: string | undefined, op: QueryOperator, date = false): QueryClause['value'] {
  if (op === 'exists') return undefined;
  if (date && TODAY_OPERATORS.includes(op) && raw.trim().toLowerCase() === TODAY) return TODAY;
  const one = (v: string): string | number | boolean =>
    type === 'number' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : type === 'boolean' ? v.trim() === 'true' : v;
  if (op === 'in')
    return raw
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
      .map(one);
  return one(raw);
}

/** Which entries, in what order and how many: the controls of one collection query. */
export function QueryControls({
  state,
  owner,
  query,
  onChange,
  note,
  fixed
}: {
  state: ProjectState;
  owner: OwnerRef;
  query: CollectionQuery;
  onChange: (q: CollectionQuery) => void;
  note?: ReactNode;
  /** Its entries are fixed when the site is generated, the same wherever it shows (a form's choices): it names its collection, never compares with today and never leaves out the page's entry. */ fixed?: boolean;
}) {
  const id = useId();
  /** Whether a date comparison can be with today's date. */
  const todayFor = (op: QueryOperator) => !fixed && TODAY_OPERATORS.includes(op);
  const choices = fixed ? collectionChoices(state, owner).filter((c) => c.value !== CURRENT_COLLECTION) : collectionChoices(state, owner);
  const collectionId =
    query.collectionId === CURRENT_COLLECTION && (owner.kind === 'template' || owner.kind === 'archive') ? owner.id : query.collectionId;
  const collection = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
  const fields = collection ? rowFieldSchemas(collection) : {};
  // A reference's linked form is what a rich text shows: the reference itself filters and sorts.
  // A list field's rows are no value to filter or sort by, nor is a card's picture, worked out from several fields.
  const readable = Object.entries(fields).filter(
    ([f]) =>
      f !== 'entryLink' &&
      f !== 'cardImage' &&
      !isLinkedForm(f) &&
      !(
        f.startsWith('field.') &&
        !!collection &&
        Object.hasOwn(collection.settings.fields ?? {}, f.slice(6)) &&
        collection.settings.fields[f.slice(6)]?.type === 'list'
      )
  );
  const set = (patch: Partial<CollectionQuery>) => onChange(normalizeCollectionQuery({ ...query, ...patch }) ?? query);
  /** The first term of the grouping a field reads, for a filter by it to start with. */
  const firstTerm = (field: string): string | undefined => {
    const taxonomy = field === 'categories' ? 'categories' : field.startsWith('terms.') ? field.slice(6) : undefined;
    const terms = taxonomy && collection ? collection.settings.taxonomies?.[taxonomy]?.terms : undefined;
    return terms ? Object.keys(terms)[0] : undefined;
  };
  const where = query.where ?? [];
  const sort = query.sort?.[0];
  return (
    <div className="cq" data-query={query.collectionId}>
      <Field label="Collection" controlId={`${id}-c`}>
        <select
          id={`${id}-c`}
          className="select sm"
          value={query.collectionId}
          onChange={(e) => onChange({ collectionId: e.target.value })}
        >
          {!choices.some((c) => c.value === query.collectionId) && (
            <option value={query.collectionId}>{query.collectionId} (missing)</option>
          )}
          {choices.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </Field>
      {where.length > 0 && (
        <div className="cq-filters" role="group" aria-labelledby={`${id}-w`}>
          <div className="field-label" id={`${id}-w`}>
            Only entries where
          </div>
          {where.map((c, i) => {
            const type = fields[c.field]?.type;
            /** How its tests are worded: a date's are after and before. */
            const kind = collection && isEntryDateField(collection, c.field) ? 'date' : type;
            const options = (fields[c.field] as { options?: Array<{ value: string; label: string }> } | undefined)?.options;
            const replace = (next: QueryClause) => set({ where: where.map((w, j) => (j === i ? next : w)) });
            const typed = Array.isArray(c.value) ? c.value.join(', ') : String(c.value ?? '');
            return (
              <div className="cq-clause" key={i} role="group" aria-label={`Filter ${i + 1}`}>
                {i > 0 && (
                  <span className="cq-and" aria-hidden="true">
                    and
                  </span>
                )}
                {i === 0 && (
                  <div className="cq-caption" aria-hidden="true">
                    Field
                  </div>
                )}
                {/* Another field keeps the test and value only when they still mean something for it; else it starts at "is set". */}
                <select
                  className="select sm"
                  aria-label={`Filter ${i + 1} field`}
                  value={c.field}
                  onChange={(e) => {
                    const field = e.target.value;
                    const next = fields[field] as (PropSchemaLike & { options?: Array<{ value: string }> }) | undefined;
                    // A choice's value must be one of the new field's own options, every one of them for "is one of".
                    const fits =
                      !next?.options ||
                      (Array.isArray(c.value) ? c.value : [c.value]).every((v) => next.options!.some((o) => o.value === v));
                    replace(next?.type === type && opsFor(next?.type).includes(c.op) && fits ? { ...c, field } : { field, op: 'exists' });
                  }}
                >
                  {readable.map(([f, sch]) => (
                    <option key={f} value={f}>
                      {sch.label}
                    </option>
                  ))}
                </select>
                {i === 0 && (
                  <div className="cq-clause-line cq-caption" aria-hidden="true">
                    <span>Test</span>
                    <span>
                      {where.some(
                        (w) => w.op !== 'exists' && !(w.op === 'in' && (fields[w.field] as { options?: unknown } | undefined)?.options)
                      )
                        ? 'Value'
                        : ''}
                    </span>
                    <span />
                  </div>
                )}
                <div className="cq-clause-line">
                  <select
                    className="select sm"
                    aria-label={`Filter ${i + 1} test`}
                    value={c.op}
                    onChange={(e) => {
                      const op = e.target.value as QueryOperator;
                      // A grouping's filter starts with one of its terms, never a blank one it does not have; a yes-or-no one with Yes.
                      const start = typed.trim() ? typed : type === 'boolean' ? 'true' : (firstTerm(c.field) ?? options?.[0]?.value ?? '');
                      // A choice leaving "is one of" keeps one of its chosen options, never them joined as one.
                      if (options && Array.isArray(c.value) && op !== 'in' && op !== 'exists')
                        return replace({ field: c.field, op, value: String(c.value[0] ?? options[0]?.value ?? '') });
                      replace({ field: c.field, op, ...(op === 'exists' ? {} : { value: typedValue(start, type, op, kind === 'date') }) });
                    }}
                  >
                    {opsFor(type).map((op) => (
                      <option key={op} value={op}>
                        {opWord(op, kind)}
                      </option>
                    ))}
                  </select>
                  {c.op === 'exists' ? (
                    <span />
                  ) : type === 'boolean' ? (
                    <select
                      className="select sm"
                      aria-label={`Filter ${i + 1} value`}
                      value={c.value === true ? 'true' : 'false'}
                      onChange={(e) => replace({ field: c.field, op: c.op, value: e.target.value === 'true' })}
                    >
                      <option value="true">Yes</option>
                      <option value="false">No</option>
                    </select>
                  ) : options && c.op === 'in' ? (
                    <span />
                  ) : options ? (
                    <select
                      className="select sm"
                      aria-label={`Filter ${i + 1} value`}
                      value={String(c.value ?? '')}
                      onChange={(e) => replace({ field: c.field, op: c.op, value: e.target.value })}
                    >
                      {!options.some((o) => o.value === c.value) && (
                        <option value={String(c.value ?? '')}>{String(c.value ?? '') || 'Choose…'}</option>
                      )}
                      {options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    // Kept as typed until it is committed: a list's trailing comma, or a number half typed, is never read back over it.
                    <DraftInput
                      className="input sm"
                      ariaLabel={`Filter ${i + 1} value`}
                      aria-describedby={c.op === 'in' || kind === 'date' ? `${id}-hint-${i}` : undefined}
                      placeholder={kind === 'date' ? (todayFor(c.op) ? 'YYYY-MM-DD or today' : 'YYYY-MM-DD') : undefined}
                      value={typed}
                      onCommit={(v) => replace({ field: c.field, op: c.op, value: typedValue(v, type, c.op, kind === 'date') })}
                    />
                  )}
                  <Tooltip label="Remove filter">
                    <button
                      className="icon-btn md"
                      aria-label={`Remove filter ${i + 1}`}
                      onClick={() => set({ where: where.filter((_, j) => j !== i) })}
                    >
                      <Trash2 />
                    </button>
                  </Tooltip>
                </div>
                {/* "is one of" a choice's options: each option, ticked, by the words the author gave it. */}
                {options && c.op === 'in' && (
                  <div
                    className="cq-options"
                    role="group"
                    aria-label={`Filter ${i + 1} values`}
                    aria-describedby={Array.isArray(c.value) && c.value.length ? undefined : `${id}-hint-${i}`}
                  >
                    {options.map((o) => {
                      const chosen = Array.isArray(c.value) ? c.value.map(String) : [];
                      return (
                        <label key={o.value} className="cq-check">
                          <input
                            type="checkbox"
                            checked={chosen.includes(o.value)}
                            onChange={(e) =>
                              replace({
                                field: c.field,
                                op: c.op,
                                value: e.target.checked ? [...chosen, o.value] : chosen.filter((v) => v !== o.value)
                              })
                            }
                          />{' '}
                          {o.label}
                        </label>
                      );
                    })}
                  </div>
                )}
                {options && c.op === 'in' && !(Array.isArray(c.value) && c.value.length) ? (
                  <div className="field-hint" id={`${id}-hint-${i}`}>
                    Tick at least one, or no entry matches.
                  </div>
                ) : c.op === 'in' && type !== 'boolean' && !options ? (
                  <div className="field-hint" id={`${id}-hint-${i}`}>
                    Separate the values with commas.
                  </div>
                ) : kind === 'date' && c.op !== 'exists' ? (
                  <div className="field-hint" id={`${id}-hint-${i}`}>
                    {todayFor(c.op)
                      ? 'A date written as 2026-05-01, or today for the date the list is seen on.'
                      : 'A date written as 2026-05-01.'}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
      {collection && (
        <button
          className="btn btn-sm btn-ghost cq-add"
          onClick={() => set({ where: [...where, { field: readable[0]?.[0] ?? 'title', op: 'exists' }] })}
        >
          <Plus aria-hidden="true" /> Add a filter
        </button>
      )}
      <Field label="Order by" controlId={`${id}-s`}>
        <select
          id={`${id}-s`}
          className="select sm"
          value={sort?.field ?? ''}
          onChange={(e) =>
            set({
              sort: e.target.value
                ? [{ field: e.target.value, ...(sort?.direction === 'desc' ? { direction: 'desc' as const } : {}) }]
                : undefined
            })
          }
        >
          <option value="">The collection’s own order</option>
          <option value={ENTRY_ORDER_FIELD}>Editorial order</option>
          {readable.map(([f, s]) => (
            <option key={f} value={f}>
              {s.label}
            </option>
          ))}
        </select>
      </Field>
      {sort && (
        <ChoiceField
          label="Direction"
          value={sort.direction ?? 'asc'}
          options={[
            { value: 'asc', label: 'Ascending' },
            { value: 'desc', label: 'Descending' }
          ]}
          onChange={(d) => set({ sort: [{ field: sort.field, ...(d === 'desc' ? { direction: 'desc' as const } : {}) }] })}
        />
      )}
      <Field label="Show at most" controlId={`${id}-l`} hint="Leave empty to show every entry it finds.">
        <input
          id={`${id}-l`}
          className="input sm cq-limit"
          type="number"
          min={0}
          placeholder="All"
          value={query.limit ?? ''}
          onChange={(e) => set({ limit: e.target.value === '' ? undefined : Math.max(0, Math.floor(Number(e.target.value))) })}
        />
      </Field>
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
      {note}
    </div>
  );
}

/**
 * A preview of what a query finds here, at most `max`: the titles of its first few entries, and how many drafts it
 * leaves out. Where the editor offers the way to Content (#3018), each title opens its entry, the rest open the
 * collection, a list finding nothing offers to add its first entry, and the drafts left out can be reviewed there. The
 * count is said as a status when the query changes; the links sit outside it, so nothing is said twice.
 */
function FoundEntries({
  state,
  owner,
  query,
  max,
  from
}: {
  state: ProjectState;
  owner: OwnerRef;
  query: CollectionQuery;
  max?: number;
  from: ElementRef;
}) {
  // In a collection's layout, the entry the canvas shows it on is the current one.
  const sample = useStore((s) =>
    s.templateMode && !s.templateMode.archive && owner.kind === 'template' && s.templateMode.collectionId === owner.id
      ? s.templateMode.entryId
      : null
  );
  const collection = queryCollectionOf(state, owner, query);
  const offered = useStore(contentJumpsOffered) && !!collection;
  const canAdd = useStore((s) => entryAddOffered(s, collection));
  const place = owner.kind === 'template' || owner.kind === 'archive' ? { entry: { collectionId: owner.id, entryId: sample ?? '' } } : {};
  const all = queryEntries(state, query, place);
  const found = max === undefined ? all : all.slice(0, max);
  const drafts = collection ? queryEntries(state, query, place, { drafts: true }).length : 0;
  const name = collection?.settings.name ?? '';
  const noun = entryNounLower(collection);
  // A synced collection is changed at its source: its entries are viewed in Content, never edited there.
  const verb = isReadOnlyCollection(collection) ? 'View' : 'Open';
  const left = drafts ? `${drafts === 1 ? 'One matching draft is' : `${drafts} matching drafts are`} left out.` : 'Drafts are left out.';
  const review = offered && drafts > 0 && (
    <>
      {' '}
      <button
        type="button"
        className="link-btn"
        onClick={() => void openSourceCollection(collection!.settings.id, { section: from }, 'drafts')}
      >
        Review {drafts === 1 ? 'it' : 'them'} in Content
      </button>
    </>
  );
  const shown = found.slice(0, 4);
  const more = found.length - shown.length;
  // One status, kept while what it says changes (none found, then some), so the change is heard.
  return (
    <div className="cq-found">
      <p>
        <span role="status">
          {found.length ? (
            <strong>Shows {found.length === 1 ? 'one entry' : `${found.length} entries`}:</strong>
          ) : (
            <>
              <strong>No published entries match yet.</strong> {left}
            </>
          )}
        </span>
        {found.length > 0 && (
          <>
            {' '}
            {shown.map((e, i) => (
              <Fragment key={e.id}>
                {i > 0 ? ', ' : ''}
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
                  e.title
                )}
              </Fragment>
            ))}
            {more > 0 ? (
              offered ? (
                <>
                  ,{' '}
                  <button
                    type="button"
                    className="link-btn"
                    aria-label={`${verb} all ${found.length} ${pluralNoun(noun)} in ${name}`}
                    onClick={() => void openSourceCollection(collection!.settings.id, { section: from })}
                  >
                    and {more} more
                  </button>
                </>
              ) : (
                '…'
              )
            ) : null}
            . {left}
            {review}
          </>
        )}
      </p>
      {!found.length && (review || (offered && canAdd)) && (
        <p className="cq-found-actions">
          {offered && canAdd && (
            <button
              type="button"
              className="link-btn"
              onClick={() => void openSourceCollection(collection!.settings.id, { section: from }, 'add')}
            >
              Add the first {noun}
            </button>
          )}
          {review}
        </p>
      )}
    </div>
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
function SourceJumps({ collection, from }: { collection: Collection | undefined; from: ElementRef }) {
  const offered = useStore(contentJumpsOffered);
  const canAdd = useStore((s) => entryAddOffered(s, collection));
  if (!collection || !offered) return null;
  const { id, name } = collection.settings;
  return (
    <div className="cq-jumps" role="group" aria-label={`${name} in Content`}>
      <button type="button" className="btn btn-sm" onClick={() => void openSourceCollection(id, { section: from })}>
        <Library aria-hidden="true" /> {isReadOnlyCollection(collection) ? 'View' : 'Open'} {name}
      </button>
      {canAdd && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => void openSourceCollection(id, { section: from }, 'add')}>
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
        placeholder="No entries match yet."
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
 * browses share.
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
  return (
    <div className="cq-browse">
      <SwitchRow
        checked={on}
        label="Visitors can search, filter and sort"
        hint={`Only the ${what} shown here, as the query chooses them.`}
        onChange={onChange}
      />
      {on && (
        <CollectionBrowsing
          collectionId={id}
          name={name}
          settings={collection.settings}
          legend={`What visitors can use`}
          note={
            offers
              ? `Set for ${name}: its index, and every list of it that browses, offers the same.`
              : `Choose at least one: until then the ${what} show no controls. Set for ${name}, its index and every list of it that browses.`
          }
        />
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
 * A placed section's list: its own items or a collection's entries. Connected, it says which entries show and which
 * entry field fills each item field, in place of the list's item editor (`manual`), which shows while it is not.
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
  const connection = node.listSources && Object.hasOwn(node.listSources, prop) ? node.listSources[prop] : undefined;
  const hasCollections = Object.keys(state.collections ?? {}).length > 0;
  if (!hasCollections && !connection) return <>{manual}</>;
  const label = schema.label.toLowerCase();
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
            `No collection has fields that can fill every ${schema.itemLabel.toLowerCase()}'s ${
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
  return (
    <div className="cq-source cq-connected" data-list-source={prop}>
      {toggle}
      <QueryControls
        state={state}
        owner={owner}
        query={query}
        onChange={(q) => send({ ...connection, query: q }, `Choose which entries the ${label} show`)}
        note={
          <>
            <FoundEntries state={state} owner={owner} query={query} max={shown} from={section} />
            <SourceJumps collection={collection} from={section} />
          </>
        }
      />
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
      <div className="cq-map" role="group" aria-labelledby={`${id}-map`}>
        <div className="field-label" id={`${id}-map`}>
          Each {schema.itemLabel.toLowerCase()} shows
        </div>
        {Object.entries(schema.fields).map(([name, target]) => (
          <div className="cq-map-row" key={name}>
            <label htmlFor={`${id}-${name}`}>{target.label}</label>
            <select
              id={`${id}-${name}`}
              className="select sm"
              value={connection.fields[name] ?? ''}
              onChange={(e) => {
                const fields = { ...connection.fields };
                if (e.target.value) fields[name] = e.target.value;
                else delete fields[name];
                send({ ...connection, fields }, `Choose what the ${label} show as ${target.label.toLowerCase()}`);
              }}
            >
              <option value="">{target.required ? 'Choose a field' : 'None (its default)'}</option>
              {sources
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
          </div>
        ))}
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
      {problem && <p className="insp-note error">{problem}</p>}
      <p className="insp-note faint">Its own {label} are kept: they show again when it shows its own items.</p>
    </div>
  );
}

/**
 * In a collection's layout, what a repeat repeats: the entries a query finds, or the rows of one of the entry's list
 * fields (#2937). Elsewhere a repeat shows a query's entries alone, and this is not shown.
 */
function RepeatKindField({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: RepeatNode }) {
  const id = useId();
  const collection = owner.kind === 'template' && Object.hasOwn(state.collections, owner.id) ? state.collections[owner.id] : undefined;
  if (!collection) return null;
  const lists = Object.entries(collection.settings.fields ?? {}).filter(([, f]) => f && typeof f === 'object' && f.type === 'list');
  const read = (node.list as { $entry?: unknown }).$entry;
  const current = typeof read === 'string' ? read : '';
  // A repeat already showing the entries of a query has no list field to offer when the collection has none.
  if (!lists.length && !current) return null;
  const choose = (value: string) => {
    if (value === current) return;
    const name = value ? lists.find(([n]) => `field.${n}` === value)?.[1].label : undefined;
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
    <Field label="Repeats" controlId={id}>
      <select id={id} className="select" value={current} data-testid="repeat-source-kind" onChange={(e) => choose(e.target.value)}>
        <option value="">Entries a query finds</option>
        {current && !lists.some(([n]) => `field.${n}` === current) && <option value={current}>{current} (gone)</option>}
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
        <RepeatKindField state={state} owner={owner} node={node} />
        {problem && <p className="insp-note error">{problem}</p>}
        <p className="insp-note faint">
          Repeats once for each row the entry shown holds, in its order, and shows nothing for an entry with none. Each element inside shows
          a field of each row: bind it in its content.
        </p>
      </>
    );
  }
  /** Where a jump to Content from this loop returns to (#3018). */
  const section: ElementRef = { owner, instancePath: [], nodeId: node.id };
  if (list.$archive === true)
    return (
      <>
        <p className="insp-note field-hint">
          Repeats once for each entry the archive page shown lists: its share of the collection’s entries, page by page. Bind the elements
          inside to the entry’s fields.
        </p>
        <SourceJumps collection={loopCollection(state, owner, node)} from={section} />
      </>
    );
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
  return (
    <>
      <RepeatKindField state={state} owner={owner} node={node} />
      <QueryControls
        state={state}
        owner={owner}
        query={query}
        onChange={(q) => send(q, browse, 'Choose which entries the list shows')}
        note={
          <>
            <FoundEntries state={state} owner={owner} query={query} from={section} />
            <SourceJumps collection={collection} from={section} />
          </>
        }
      />
      <EmptyMessageField value={empty} onCommit={(text) => send(query, browse, 'Change what the list says when nothing matches', text)} />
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
      {problem && <p className="insp-note error">{problem}</p>}
      <p className="insp-note faint">Each element inside shows a field of each entry: bind it in its Entry content.</p>
    </>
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
  const at = entryAt(state, selection, sample);
  if (!at) return null;
  const { name } = at.collection.settings;
  const title = entryTitle(at);
  const synced = isReadOnlyCollection(at.collection);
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
          onClick={() => void openEntryFrom(at, { section: sectionOf(state, selection), item: selection })}
        >
          {synced ? 'View' : 'Edit'} {title}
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
          {query && <FoundEntries state={state} owner={owner} query={query} max={max} from={section} />}
          <SourceJumps collection={collection} from={section} />
        </div>
      ))}
    </Section>
  );
}
