/**
 * An entry's custom fields (#675), each with the control its kind takes: the Inspector's own editors for text, rich
 * text, numbers, yes or no, choices, images and links, a date picker, and the entries of another collection to name.
 * Each change is one entry.update of that field's value, so it is one undo step. Every field keeps the house Field
 * anatomy (label, control, hint or error), so a reference reads like its neighbours, and what a reference names is
 * said by name, with drafts, entries of one title and entries that have gone told apart.
 */
import { entryByline } from '@shared/authors';
import './PostTerms.css';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type {
  Collection,
  CollectionFieldSchema,
  DateFieldSchema,
  EntryDoc,
  GalleryFieldSchema,
  ListFieldSchema,
  ListItem,
  ProjectState,
  ReferenceFieldSchema,
  ScalarPropSchema
} from '@shared/types';
import { MAX_LIST_FIELD_ROWS } from '@shared/types';
import { isDraftEntry, orderedEntries } from '@shared/collections';
import { formatCalendarDate, formatDateFieldValue, isCalendarDate, isCalendarDateTime } from '@shared/dates';
import { MAX_REFERENCES } from '@engine/collections';
import { Tooltip, untruncated } from '../components/Tooltip';
import { AutosaveFields, DraftInput, Field, LockedFields } from '../components/ui';
import { PropField, ScalarField, type ListOp } from './PropEditors';
import { galleryListProp, galleryRows } from '@shared/gallery-field';
import { listFieldProp, listFieldRows } from '@shared/list-field';
import { editGallery, nextBase, type GalleryEdit, type GallerySending } from '../lib/gallery-value';
import { changeList, type ListEdit } from '../lib/list-value';
import { getState, type PendingEdit } from '../store';
import { inSentence } from '@shared/content';

/** The value an entry shows for a field: its own, else the field's default. */
export function entryValue(entry: EntryDoc, name: string, schema: CollectionFieldSchema): unknown {
  return entry.values && Object.hasOwn(entry.values, name) ? entry.values[name] : schema.default;
}

/** A field whose value is a word, a number or a date: in a record's form, two sit side by side. */
function shortField(schema: CollectionFieldSchema): boolean {
  return (schema.type === 'string' && !schema.multiline) || schema.type === 'number' || schema.type === 'date';
}

/**
 * Every custom field of the entry's collection. `set` sends one field's new value (null: back to its default) and says
 * whether it was saved; `refuse` counts a value the form itself would not send (a date that is not one). `writable`
 * leaves a field it refuses locked: a live session's copy editor writes only fields of words (#2187).
 */
export function EntryValueFields({
  state,
  collection,
  entry,
  readOnly,
  writable,
  set,
  refuse
}: {
  state: ProjectState;
  collection: Collection;
  entry: EntryDoc;
  readOnly?: boolean;
  writable?: (schema: CollectionFieldSchema) => boolean;
  set: (name: string, value: unknown, label: string, edit?: PendingEdit) => unknown;
  refuse: () => boolean;
}) {
  const fields = Object.entries(collection.settings.fields ?? {});
  if (!fields.length) return null;
  // A field's value as the project holds it now (an edit that waited for the one before builds on it); undefined once
  // the entry is gone.
  const readValue = (name: string): unknown => {
    const c = getState().snapshot?.state.collections;
    const e =
      c && Object.hasOwn(c, collection.settings.id) && Object.hasOwn(c[collection.settings.id].entries, entry.id)
        ? c[collection.settings.id].entries[entry.id]
        : undefined;
    return e ? (e.values && Object.hasOwn(e.values, name) ? e.values[name] : []) : undefined;
  };
  return (
    <fieldset className="entry-values" disabled={readOnly} data-testid="entry-values">
      {fields.map(([name, schema]) => {
        const locked = !!readOnly || (!!writable && !writable(schema));
        return (
          <div key={name} data-entry-value={name} className="entry-value" data-short={shortField(schema) || undefined}>
            <fieldset disabled={locked} style={{ display: 'contents' }}>
              <LockedFields value={locked}>
                <EntryValueField
                  state={state}
                  name={name}
                  schema={schema}
                  value={entryValue(entry, name, schema)}
                  given={!!entry.values && Object.hasOwn(entry.values, name)}
                  self={entry.id}
                  readOnly={locked}
                  set={set}
                  refuse={refuse}
                  readValue={readValue}
                />
              </LockedFields>
            </fieldset>
          </div>
        );
      })}
    </fieldset>
  );
}

function EntryValueField({
  state,
  name,
  schema,
  value,
  given,
  self,
  readOnly,
  set,
  refuse,
  readValue
}: {
  state: ProjectState;
  name: string;
  schema: CollectionFieldSchema;
  value: unknown;
  /** Whether the entry holds a value of its own for the field, rather than showing the field's default. */
  given: boolean;
  self: string;
  readOnly?: boolean;
  set: (name: string, value: unknown, label: string, edit?: PendingEdit) => unknown;
  refuse: () => boolean;
  readValue: (name: string) => unknown;
}) {
  const label = `Change ${schema.label.toLowerCase()}`;
  if (schema.type === 'date') return <DateValue schema={schema} value={value} onSet={(v) => set(name, v, label)} refuse={refuse} />;
  if (schema.type === 'reference')
    return (
      <ReferenceValue
        key={schema.collection}
        state={state}
        schema={schema}
        value={value}
        self={self}
        disabled={readOnly}
        onSet={(v) => set(name, v, label)}
      />
    );
  if (schema.type === 'gallery')
    return <GalleryValue state={state} name={name} schema={schema} value={value} read={() => readValue(name)} set={set} />;
  if (schema.type === 'list')
    return (
      <ListValue
        key={self}
        state={state}
        name={name}
        schema={schema}
        value={value}
        locked={!!readOnly}
        read={() => readValue(name)}
        set={set}
      />
    );
  // A link to a section can come with the change that gives the section its anchor (`edit`): sent together.
  // Text saves as the author pauses (see AutosaveFields): its commit never skips a value that looks like the one shown,
  // which can be behind a save still on its way.
  const text = schema.type === 'string' || schema.type === 'richtext';
  // A number the entry never gave, left at a default of zero (or none), which the site does not show, is empty with the
  // zero greyed in: typing 0 gives the entry a zero of its own, which its card and page show (#2227). Emptying one the
  // entry gave takes it back to its default.
  const blank = schema.type === 'number' && !given && (value === 0 || value === undefined || value === null);
  const shown = blank ? '' : value;
  return (
    <ScalarField
      schema={schema as ScalarPropSchema}
      value={shown}
      placeholder={blank ? '0' : undefined}
      clearable={given}
      state={state}
      onChange={(v, edit) =>
        !text && JSON.stringify(v) === JSON.stringify(shown) && !edit?.operations.length ? undefined : set(name, v, label, edit)
      }
    />
  );
}

/**
 * A gallery's photos (#1320), in the list editor a Gallery's images have in the Inspector: Choose images… adds several
 * from Assets at once, in the order chosen, and each photo can be moved, removed, given a caption, or described. Each
 * of those is the gallery's whole new value, one undo step. A photo is only ever added with its picture.
 */
function GalleryValue({
  state,
  name,
  schema,
  value,
  read,
  set
}: {
  state: ProjectState;
  name: string;
  schema: GalleryFieldSchema;
  value: unknown;
  /** The gallery as the project holds it now; undefined once the entry is gone. */ read: () => unknown;
  set: (name: string, value: unknown, label: string) => unknown;
}) {
  const list = galleryListProp(schema);
  const rows = galleryRows(value);
  const field = schema.label.toLowerCase();
  // Each change builds on the gallery as the project has it now (`read`), so one made elsewhere stays; while the last
  // change sent from here has not landed yet, on the gallery it sent, so two photos removed in quick succession both
  // go. Sent at once, as every other field's change is, so the writer's checks and Save draft see it.
  // `known`: the gallery as it was saved when this run of changes began, and each gallery the run sent since; while the
  // project holds one of them, the run's last is still to land.
  const sent = useRef<GallerySending | null>(null);
  const onList = (op: ListOp) => {
    const edit: GalleryEdit | null =
      op.kind === 'pick'
        ? { kind: 'pick', assetIds: op.assetIds }
        : op.kind === 'remove'
          ? { kind: 'remove', itemId: op.itemId }
          : op.kind === 'move'
            ? { kind: 'move', itemId: op.itemId, index: op.index }
            : op.kind === 'field'
              ? { kind: 'field', itemId: op.itemId, field: op.field, value: op.value }
              : null;
    if (!edit) return undefined;
    const latest = read();
    const saved = latest === undefined ? rows : galleryRows(latest);
    const { base, send } = nextBase(sent.current, saved);
    const next = editGallery(base, edit, getState().snapshot?.state.assets.assets ?? state.assets.assets);
    if (!next) return op.kind === 'pick' ? Promise.resolve(null) : undefined;
    const label =
      op.kind === 'pick'
        ? `Add ${next.added.length === 1 ? 'a photo' : `${next.added.length} photos`} to ${field}`
        : next.rows.length < base.length
          ? `Remove a photo from ${field}`
          : op.kind === 'move'
            ? `Move a photo in ${field}`
            : `Change a photo in ${field}`;
    const mine = send(next.rows);
    sent.current = mine;
    // Once it lands or is refused, the project's gallery is the one to build on again.
    const done = () => {
      if (sent.current === mine) sent.current = null;
    };
    const result = set(name, next.rows, label);
    Promise.resolve(result).then(done, done);
    // Choose images… opens the photos it added once they show.
    return op.kind === 'pick' ? Promise.resolve(result).then((ok) => (ok ? { added: next.added, replaced: 0 } : null)) : result;
  };
  return (
    <div className="entry-gallery" data-testid={`entry-gallery-${name}`}>
      {/* A photo's caption saves as it is left, not as the author pauses: each change is the whole gallery, sent in turn
          (see nextBase), and one sent part way would make another photo's edit look like a change made elsewhere. */}
      <AutosaveFields value={null}>
        <PropField
          name={name}
          schema={list}
          value={rows as unknown as ListItem[]}
          label={schema.label}
          hint={schema.description}
          onChange={() => undefined}
          onList={onList}
          onTable={() => Promise.resolve(false)}
          state={state}
          pickImages="image"
          pickOnly
        />
      </AutosaveFields>
    </div>
  );
}

/**
 * A list field's rows (#2940), in the list editor a component's list has in the Inspector: Add a row, then each row can
 * be moved, removed, or filled in cell by cell (words, numbers, choices, pictures, links, rich text, recordings). Each
 * of those is the list's whole new value, one undo step named for what was done. Rows are found by their own IDs.
 */
function ListValue({
  state,
  name,
  schema,
  value,
  locked,
  read,
  set
}: {
  state: ProjectState;
  name: string;
  schema: ListFieldSchema;
  value: unknown;
  /** The field is not the viewer's to change (read-only, or a copy editor's): no row is added, moved or removed. */ locked: boolean;
  /** The list as the project holds it now; undefined once the entry is gone. */ read: () => unknown;
  set: (name: string, value: unknown, label: string, edit?: PendingEdit) => unknown;
}) {
  // The most it holds: the list's own, never past what a field can hold (so Add is not offered at the hard cap).
  const list = { ...listFieldProp(schema), max: Math.min(schema.max ?? MAX_LIST_FIELD_ROWS, MAX_LIST_FIELD_ROWS) };
  const saved = listFieldRows(schema, value);
  const field = schema.label.toLowerCase();
  const item = (typeof schema.itemLabel === 'string' && schema.itemLabel ? schema.itemLabel : 'Item').toLowerCase();
  // Rows added but not saved yet: the engine refuses a row without a cell the list requires, so one waits here, after
  // the others, until it is filled in (see changeList). `waiting` is read when an edit is made, so quick edits all count.
  const [staged, setStaged] = useState<ListItem[]>([]);
  const waiting = useRef<ListItem[]>([]);
  const hold = (rows: ListItem[]) => {
    waiting.current = rows;
    setStaged(rows);
  };
  // As GalleryValue: each change builds on the list as the project has it now, and while the last change sent from here
  // has not landed yet, on the list it sent, so two rows removed in quick succession both go.
  const sent = useRef<GallerySending<ListItem> | null>(null);
  const onList = (op: ListOp) => {
    if (locked) return undefined;
    const edit: ListEdit | null =
      op.kind === 'insert'
        ? { kind: 'insert', item: op.item }
        : op.kind === 'remove'
          ? { kind: 'remove', itemId: op.itemId }
          : op.kind === 'move'
            ? { kind: 'move', itemId: op.itemId, index: op.index }
            : op.kind === 'field'
              ? { kind: 'field', itemId: op.itemId, field: op.field, value: op.value }
              : null;
    if (!edit) return undefined;
    // A link to a section of this page names the canvas's page, not the entry's, so only the link is kept (as PostWriter does for a link field); a link to a section that is given an anchor by the change waits until its row is saved.
    const own = op.kind === 'field' && (op.value as { type?: unknown } | null)?.type !== 'anchor' ? op.edit : undefined;
    if (own?.operations.length && waiting.current.some((r) => r.id === (edit as { itemId?: string }).itemId)) return undefined;
    const latest = read();
    const now = latest === undefined ? saved : listFieldRows(schema, latest);
    const { base, send } = nextBase(sent.current, now);
    const change = changeList(base, waiting.current, edit, schema);
    if (!change) return undefined;
    hold(change.staged);
    if (!change.save) return undefined;
    const promoted = change.kind === 'insert';
    const label =
      change.kind === 'insert'
        ? `Add a ${item} to ${field}`
        : change.kind === 'remove'
          ? `Remove a ${item} from ${field}`
          : change.kind === 'move'
            ? `Move a ${item} in ${field}`
            : `Change a ${item} in ${field}`;
    // The rows this save brings out of waiting, to wait again if it is refused.
    const brought = change.save.filter((r) => !base.some((b) => b.id === r.id));
    const mine = send(change.save);
    sent.current = mine;
    // Once it lands, the list the project now holds is one of the run's own (the engine settles what was sent: rich text
    // into blocks, a link's switch left off); once the run's last lands or is refused, the project's is the one to build on.
    const done = (ok: unknown) => {
      if (ok && sent.current) {
        const landed = read();
        if (landed !== undefined) sent.current.known.add(JSON.stringify(listFieldRows(schema, landed)));
      }
      if (sent.current === mine) sent.current = null;
      // A refused row is not lost: it waits again, as it was filled in (unless the project holds it after all).
      if (!ok && promoted) {
        const held = read();
        const there = new Set(held === undefined ? [] : listFieldRows(schema, held).map((r) => r.id));
        hold([...brought.filter((r) => !there.has(r.id) && !waiting.current.some((w) => w.id === r.id)), ...waiting.current]);
      }
    };
    const result = set(name, change.save, label, own);
    Promise.resolve(result).then(done, () => done(false));
    return result;
  };
  return (
    <div className="entry-list" data-testid={`entry-list-${name}`}>
      {/* A cell saves as it is left, not as the author pauses: each change is the whole list, sent in turn (see nextBase),
          and one sent part way would make another row's edit look like a change made elsewhere. */}
      <AutosaveFields value={null}>
        <PropField
          name={name}
          schema={list}
          value={[...saved, ...staged]}
          label={schema.label}
          hint={schema.description}
          onChange={() => undefined}
          onList={onList}
          onTable={() => Promise.resolve(false)}
          state={state}
          order={locked ? { control: null, locked: 'This list is not yours to change.' } : undefined}
        />
      </AutosaveFields>
    </div>
  );
}

/**
 * Whether the browser's date or time field `input` holds a value typed only in part, which it gives as '' and so would
 * read as clearing the saved one: that is refused and said at the field, and the saved value stays, until it is finished
 * or cleared. Said from the field itself, so it goes as soon as the value is finished, cleared or put back.
 */
function usePartialInput(remount: unknown) {
  const input = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const [partial, setPartial] = useState(false);
  const unfinished = useCallback(() => !!(input.current as HTMLInputElement | null)?.validity?.badInput, []);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const left = () => {
      setPartial(unfinished());
      // The field may put the saved value back once it is left (or on Escape) without an input event: checked again then.
      requestAnimationFrame(() => setPartial(unfinished()));
    };
    const typed = () => !unfinished() && setPartial(false);
    const key = (e: Event) => (e as KeyboardEvent).key === 'Escape' && requestAnimationFrame(() => !unfinished() && setPartial(false));
    el.addEventListener('blur', left);
    el.addEventListener('input', typed);
    el.addEventListener('keydown', key);
    return () => (el.removeEventListener('blur', left), el.removeEventListener('input', typed), el.removeEventListener('keydown', key));
    // Listened to again when the field is drawn anew (a time control added once the field includes one).
  }, [unfinished, remount]);
  // The field putting its saved value back (after a refusal, or Escape) says so here: the error goes with it. Stable,
  // and returning nothing, since the field calls it from an effect.
  const redrawn = useCallback(() => void requestAnimationFrame(() => setPartial((p) => p && unfinished())), [unfinished]);
  return { input, partial, setPartial, unfinished, redrawn };
}

/**
 * A calendar day, or none; for a field that includes a time (#4228), a day and a time of day beside it, the time
 * optional (a day alone while it isn't known). A day or a time typed only in part is refused and said at the field,
 * and the saved value stays. A time needs its day: one typed with no day is refused with why, and clearing the day
 * clears the time with it.
 */
function DateValue({
  schema,
  value,
  onSet,
  refuse
}: {
  schema: DateFieldSchema;
  value: unknown;
  onSet: (v: string) => unknown;
  refuse: () => boolean;
}) {
  const shown = typeof value === 'string' ? value : '';
  const timed = isCalendarDateTime(shown);
  const day = timed ? shown.slice(0, 10) : shown;
  const time = timed ? shown.slice(11) : '';
  const dayField = usePartialInput(schema.time);
  const timeField = usePartialInput(schema.time);
  const [needsDay, setNeedsDay] = useState(false);
  // What was last sent, until the saved value catches up: a time changed then a date changed before the first save is
  // heard of goes with that time, not the one still shown as saved.
  const latest = useRef(shown);
  const saved = useRef(shown);
  useEffect(() => void (latest.current = saved.current = shown), [shown]);
  const sentTime = () => (isCalendarDateTime(latest.current) ? latest.current.slice(11) : '');
  const sentDay = () => (isCalendarDateTime(latest.current) ? latest.current.slice(0, 10) : latest.current);
  // A save refused, now or once it is answered, leaves nothing sent: the next edit goes with the saved value.
  const send = (v: string) => {
    latest.current = v;
    const back = () => void (latest.current === v && (latest.current = saved.current));
    const r = onSet(v);
    if (r === false || r === null) back();
    else if (r instanceof Promise) void r.then((ok) => (ok === false || ok === null ? back() : undefined), back);
    return r;
  };
  const kept = shown ? ` ${formatDateFieldValue(shown, undefined)} is still saved.` : '';
  const error = dayField.partial
    ? `Finish the date or clear it.${kept}`
    : timeField.partial
      ? `Finish the time or clear it.${kept}`
      : needsDay && !day
        ? 'Choose the date first, then the time.'
        : undefined;
  const dayInput = (
    <DraftInput
      type="date"
      className={`input entry-date${day ? '' : ' empty'}`}
      inputRef={dayField.input}
      onDirty={dayField.redrawn}
      value={day}
      ariaLabel={schema.time ? `${schema.label}: date` : schema.label}
      aria-invalid={dayField.partial || undefined}
      onCommit={(v) => {
        if (dayField.unfinished()) return (dayField.setPartial(true), refuse());
        dayField.setPartial(false);
        if (v === sentDay()) return undefined;
        if (v === '') return send('');
        if (!isCalendarDate(v)) return refuse();
        setNeedsDay(false);
        const t = schema.time ? sentTime() : '';
        return send(t ? `${v}T${t}` : v);
      }}
    />
  );
  if (!schema.time)
    return (
      <Field label={schema.label} hint={schema.description} error={error}>
        {dayInput}
      </Field>
    );
  return (
    <Field label={schema.label} hint={schema.description} error={error}>
      <div className="entry-when">
        {dayInput}
        <DraftInput
          type="time"
          className={`input entry-date${time ? '' : ' empty'}`}
          inputRef={timeField.input}
          onDirty={timeField.redrawn}
          value={time}
          ariaLabel={`${schema.label}: time`}
          // A time refused for want of a date is not kept, so it is guidance, never text left unsaved.
          aria-invalid={timeField.partial || undefined}
          onCommit={(v) => {
            if (timeField.unfinished()) return (timeField.setPartial(true), refuse());
            timeField.setPartial(false);
            const d = sentDay();
            if (v === sentTime()) return undefined;
            if (!d || !isCalendarDate(d)) return v ? (setNeedsDay(true), refuse()) : undefined;
            setNeedsDay(false);
            if (v === '') return send(d);
            return isCalendarDateTime(`${d}T${v}`) ? send(`${d}T${v}`) : refuse();
          }}
        />
      </div>
    </Field>
  );
}

/** Past this many entries to choose from, a reference's list is filtered by what is typed and scrolls (as Categories and tags do). */
const MANY_ENTRIES = 12;

/** An entry as a reference shows it: its title, then what tells it apart (a draft; the date or address of one that shares its title). */
interface Named {
  id: string;
  title: string;
  /** What tells it from another of its title (a date, or an address), or '': quiet words after the title. */
  which: string;
  draft: boolean;
  gone: boolean;
}

/** How each of `entries` is named, telling apart those that share a title by their date (or, sharing that too, their address). */
function namesFor(entries: EntryDoc[], language: string | undefined): Map<string, Named> {
  const key = (e: EntryDoc) => e.title.trim().toLowerCase();
  const byTitle = new Map<string, EntryDoc[]>();
  for (const e of entries) byTitle.set(key(e), [...(byTitle.get(key(e)) ?? []), e]);
  const out = new Map<string, Named>();
  for (const e of entries) {
    const twins = byTitle.get(key(e))!;
    const sameDay = twins.filter((t) => t.publishedAt === e.publishedAt).length > 1;
    const which = twins.length > 1 ? (sameDay ? e.slug : formatCalendarDate(e.publishedAt, language)) : '';
    const draft = isDraftEntry(e);
    out.set(e.id, { id: e.id, title: e.title, which, draft, gone: false });
  }
  return out;
}

const goneEntry = (id: string): Named => ({ id, title: 'Deleted entry', which: '', draft: false, gone: true });
/**
 * A chosen entry's chip, cut short at its end: Draft before the title so the ellipsis never hides it, then what tells
 * it apart in quiet type.
 */
function ChipName({ n }: { n: Named }) {
  return (
    <span className="ellipsis">
      {n.draft && 'Draft: '}
      {n.title}
      {n.which && (
        <>
          <span className="sr-only">,</span>
          <span className="entry-ref-more"> {n.which}</span>
        </>
      )}
    </span>
  );
}

/** An entry's row to choose it by: its title, what tells it apart in quiet type, and a Draft badge. */
function RowName({ n }: { n: Named }) {
  return (
    <span className="entry-ref-name">
      {n.title}
      {n.which && (
        <>
          <span className="sr-only">,</span>
          <span className="entry-ref-more"> {n.which}</span>
        </>
      )}
      {n.draft && (
        <>
          {' '}
          <span className="badge">Draft</span>
        </>
      )}
    </span>
  );
}

/** The one line a select's option or a screen reader gets. */
const plain = (n: Named) => {
  const more = [n.which, n.draft ? 'draft' : ''].filter(Boolean).join(', ');
  return more ? `${n.title} (${more})` : n.title;
};

/**
 * The entries a reference names: one chosen from a list, or with `multiple` any number of them, in the order they were
 * chosen. Several are shown, in that order, as removable chips above their checkboxes; past MANY_ENTRIES the
 * checkboxes are found by typing and scroll in a box. An entry that has gone is named as deleted, never by its ID.
 */
function ReferenceValue({
  state,
  schema,
  value,
  self,
  disabled,
  onSet
}: {
  state: ProjectState;
  schema: ReferenceFieldSchema;
  value: unknown;
  self: string;
  disabled?: boolean;
  onSet: (v: string | string[]) => unknown;
}) {
  const uid = useId();
  const [find, setFind] = useState('');
  /** Said once when what was typed is cleared and every entry is back. */
  const [cleared, setCleared] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  const chosen = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  /**
   * The list last sent and not yet back from the project: the next tick builds on it (read from the ref when it
   * happens, so quick ticks all count), and it is drawn at once (from state), so chips, boxes and the caret follow it.
   */
  const sent = useRef<string[] | null>(null);
  const [pending, setPending] = useState<string[] | null>(null);
  const key = JSON.stringify(chosen);
  useEffect(() => {
    if (sent.current && JSON.stringify(sent.current) === key) ((sent.current = null), setPending(null));
  }, [key]);
  const target = Object.hasOwn(state.collections, schema.collection) ? state.collections[schema.collection] : undefined;
  if (!target)
    return (
      <Field
        label={schema.label}
        error={
          disabled
            ? 'The collection this field chooses from has been deleted.'
            : 'The collection this field chooses from has been deleted, so there is nothing to choose. Change the field in this collection’s settings.'
        }
      >
        <span />
      </Field>
    );
  const own = Object.hasOwn(target.entries, self);
  // Not itself, unless it already names itself (which it may), so that can be undone here.
  const options = orderedEntries(target).filter((e) => e.id !== self || chosen.includes(self) || value === self);
  const names = namesFor(options, state.site.language);
  const named = (id: string) => names.get(id) ?? goneEntry(id);
  const noun = target.settings.name;
  const none = own ? `${noun} has no other entries yet.` : `${noun} has no entries yet. Add one in the Content panel.`;

  const many = options.length > MANY_ENTRIES;
  const needle = find.trim().toLowerCase();
  // Found by the words each row shows (its title, and what tells it apart: a date, Draft), and by its address and author.
  const shown =
    many && needle
      ? options.filter((o) =>
          `${o.title} ${named(o.id).which} ${named(o.id).draft ? 'draft' : ''} ${o.publishedAt} ${formatCalendarDate(o.publishedAt, state.site.language)} ${o.slug} ${entryByline(state, o)}`
            .toLowerCase()
            .includes(needle)
        )
      : options;
  const findBox = many && (
    <div className="post-terms-add entry-ref-find">
      <Search className="post-terms-find" aria-hidden="true" />
      <input
        className="input sm with-icon"
        value={find}
        placeholder={`Find in ${noun}`}
        aria-label={`Find in ${noun}`}
        onChange={(e) => (setCleared(!e.target.value.trim() && !!find.trim()), setFind(e.target.value))}
      />
    </div>
  );
  const findStatus = (
    <span className="sr-only" role="status">
      {many && needle ? `${shown.length} of ${options.length} match.` : cleared ? `All ${options.length} shown.` : ''}
    </span>
  );
  const noMatch = many && needle && !shown.length && (
    <li className="post-terms-none" aria-hidden="true">
      No {inSentence(noun)} match “{find.trim()}”.
    </li>
  );

  if (!schema.multiple) {
    const current = typeof value === 'string' ? value : '';
    const gone = !!current && !names.has(current);
    if (many && !disabled) {
      const n = current ? named(current) : undefined;
      return (
        <Field
          label={schema.label}
          hint={schema.description}
          error={gone ? 'The entry this named has been deleted. Choose another, or None.' : undefined}
        >
          <div ref={picker} className="entry-ref-picker" role="radiogroup" aria-label={schema.label}>
            {n && (
              <ol className="post-term-chips entry-ref-chips" aria-label={`${schema.label}, chosen`}>
                <li className={`post-term-chip${n.gone ? ' gone' : ''}`}>
                  <Tooltip label={plain(n)} skip={untruncated}>
                    <ChipName n={n} />
                  </Tooltip>
                  <Tooltip label="Choose None">
                    <button type="button" className="icon-btn sm" aria-label="Choose None" onClick={() => onSet('')}>
                      <X />
                    </button>
                  </Tooltip>
                </li>
              </ol>
            )}
            {findBox}
            {findStatus}
            <ul className="entry-refs many" aria-label={`${noun} to choose from`}>
              {shown.map((o) => {
                const m = named(o.id);
                return (
                  <li key={o.id}>
                    <label>
                      <input type="radio" name={`${uid}-ref`} checked={current === o.id} onChange={() => onSet(o.id)} />
                      <RowName n={m} />
                    </label>
                  </li>
                );
              })}
              {noMatch}
            </ul>
          </div>
        </Field>
      );
    }
    return (
      <Field
        label={schema.label}
        hint={options.length || disabled ? schema.description : none}
        error={
          gone
            ? disabled
              ? 'The entry this named has been deleted.'
              : 'The entry this named has been deleted. Choose another, or None.'
            : undefined
        }
        controlId={`${uid}-ref`}
      >
        <select id={`${uid}-ref`} className="select" value={current} onChange={(e) => onSet(e.target.value)}>
          <option value="">None</option>
          {gone && <option value={current}>Deleted entry</option>}
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {plain(named(o.id))}
            </option>
          ))}
        </select>
      </Field>
    );
  }

  const ticked = pending ?? chosen;
  const missing = ticked.filter((id) => !names.has(id));
  const send = (next: string[]) => {
    sent.current = next;
    setPending(next);
    // Refused: the next change starts from what the project holds.
    void Promise.resolve(onSet(next)).then((r) => {
      if (!r && sent.current === next) ((sent.current = null), setPending(null));
    });
  };
  /** What a change starts from, read when it happens (not when the form last drew), so quick ticks all count. */
  const now = () => sent.current ?? chosen;
  // A list naming an entry that has gone cannot be saved as it is: any change leaves the deleted ones out, as the note says.
  const toggle = (id: string, on: boolean) => {
    const from = now().filter((x) => names.has(x));
    // Full: a quick second tick never asks for more than a field can name.
    if (on && !from.includes(id) && from.length >= MAX_REFERENCES) return;
    send(on ? [...from.filter((x) => x !== id), id] : from.filter((x) => x !== id));
  };
  /** The caret, once what it was on has gone: the chip now in that place, else the find field or the first box. */
  const refocus = (i: number) =>
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const left = picker.current?.querySelectorAll<HTMLButtonElement>('.entry-ref-chips button');
      (left?.length
        ? left[Math.min(i, left.length - 1)]
        : picker.current?.querySelector<HTMLElement>('.entry-ref-find input, .entry-refs input')
      )?.focus();
    });
  const remove = (id: string, i: number) => (send(now().filter((x) => x !== id && names.has(x))), refocus(i));
  const clearGone = () => (send(now().filter((x) => names.has(x))), refocus(0));
  const kept = ticked.length - missing.length;
  const full = kept >= MAX_REFERENCES;
  const count = options.length
    ? full && !disabled
      ? `${kept} of ${options.length} chosen, the most`
      : kept
        ? `${kept} of ${options.length} chosen`
        : 'None chosen'
    : undefined;
  const gone = missing.length === 1 ? 'An entry this named has been deleted.' : `${missing.length} entries this named have been deleted.`;
  const error = missing.length ? (
    disabled ? (
      gone
    ) : (
      <>
        {gone} Any change here removes {missing.length === 1 ? 'it' : 'them'} too.
        <button type="button" className="link-btn field-fix" onClick={clearGone}>
          Remove {missing.length === 1 ? 'the deleted entry' : `${missing.length} deleted entries`}
        </button>
      </>
    )
  ) : undefined;
  const hint =
    full && !disabled
      ? `${MAX_REFERENCES} chosen, the most a field can name. Remove one to choose another.`
      : options.length || disabled
        ? schema.description
        : none;
  const chips = ticked.length > 0 && (
    <ol className="post-term-chips entry-ref-chips" aria-label={`${schema.label}, in order`}>
      {ticked.map((id, i) => {
        const n = named(id);
        return (
          <li key={id} className={`post-term-chip${n.gone ? ' gone' : ''}`}>
            <Tooltip label={plain(n)} skip={untruncated}>
              <ChipName n={n} />
            </Tooltip>
            {/* A deleted one goes with the error's Remove (any change takes every deleted one out). */}
            {!disabled && !n.gone && (
              <Tooltip label="Remove">
                <button type="button" className="icon-btn sm" aria-label={`Remove “${plain(n)}”`} onClick={() => remove(id, i)}>
                  <X />
                </button>
              </Tooltip>
            )}
          </li>
        );
      })}
    </ol>
  );
  const rows = (
    <ul className={`entry-refs${many ? ' many' : ''}`} aria-label={many ? `${noun} to choose from` : undefined}>
      {shown.map((o) => {
        const n = named(o.id);
        const on = ticked.includes(o.id);
        return (
          <li key={o.id}>
            <label>
              <input type="checkbox" checked={on} disabled={full && !on} onChange={(e) => toggle(o.id, e.target.checked)} />
              <RowName n={n} />
            </label>
          </li>
        );
      })}
      {noMatch}
    </ul>
  );
  return (
    <Field label={schema.label} hint={hint} error={error} extra={count && <span className="post-terms-count">{count}</span>}>
      <div ref={picker} className="entry-ref-picker">
        {chips}
        {/* Read-only: what it names, not every entry it could. */}
        {!disabled && options.length > 0 && (
          <>
            {findBox}
            {findStatus}
            {/* Its own region, so it is said once when the field fills, not again with every letter typed. */}
            <span className="sr-only" role="status">
              {full ? `${MAX_REFERENCES} chosen, the most a field can name. Remove one to choose another.` : ''}
            </span>
            {rows}
          </>
        )}
        {disabled && !ticked.length && <span className="entry-ref-empty">None chosen</span>}
      </div>
    </Field>
  );
}
