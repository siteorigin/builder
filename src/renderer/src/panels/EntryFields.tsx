/**
 * In a collection's layout: what an element, or a section placed there, shows of each entry. Each place that can show
 * an entry's field (a text's words, an image, a button's link and label, a section's property) offers the fields that
 * fit it, or its own value, which is then the same on every entry's page; and the element can be shown only on the
 * entries whose field has a value (a featured image, an author), has none, or is (or is not) one value (a choice, a
 * yes/no field, a number). A layout's container can also hide when everything inside it is hidden.
 */
import { Fragment, useEffect, useRef } from 'react';
import type {
  Collection,
  ConditionValue,
  EntryBinding,
  GraphNode,
  ListFieldSchema,
  OwnerRef,
  ProjectState,
  PropSchema
} from '@shared/types';
import { isBinding, isEntryBinding } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import {
  customFieldName,
  entryChoiceProblem,
  entryComparisonProblem,
  entryFieldLabel,
  entryFieldSchemas,
  entryRowsBindingProblem,
  isEntryDateField
} from '@shared/entry-fields';
import { rowFieldSchemas } from '@shared/collection-rows';
import { galleryFitProblem } from '@shared/gallery-field';
import {
  cellFills,
  cellFitProblem,
  defaultListMap,
  entryListField,
  listBindingMap,
  listBindingProblem,
  nextListMap,
  storedListMap
} from '@shared/entry-list-binding';
import { acceptedTypes, type BindField } from '@engine/schema';
import { loopMembers, loopScope } from '@engine/collection-sources';
import { formDestinationLookup } from '@engine/form-destinations';
import { getTree } from '@engine/tree';
import { applyOps } from '../store';
import { Field, Section, SwitchRow } from '../components/ui';
import { comparisonInput, shownLiteral, startValue, type ConditionSource } from '../lib/conditions';
import { entryRead, entryRuleOps, readEntryRule, type EntryRule, type EntryTest } from '../lib/entry-conditions';
import { ConditionValueInput } from './ConditionControls';

interface Place {
  /** A field node.setBinding sets: a filter's switch is set with the rest of its design. */
  field: Exclude<BindField, 'filter'>;
  prop?: string;
  label: string;
  nested?: PropSchema;
  value: unknown;
}

/** Whether a list property can show a field of the collection: a list field's rows, or a gallery's photos. */
function listFits(collection: Collection, field: string, schema: PropSchema, to: PropSchema | undefined): boolean {
  if (schema.type !== 'list') return false;
  const rows = entryListField(collection, field);
  return rows ? !listBindingProblem(rows, to, defaultListMap(rows, to)) : !galleryFitProblem(schema, to);
}

/** The places of a node that can show an entry's field, of those `fields` (the ones it reads entries through). */
function placesOf(state: ProjectState, collection: Collection, node: GraphNode, fields: Record<string, PropSchema>): Place[] {
  const r = node as unknown as Record<string, unknown>;
  switch (node.kind) {
    case 'text':
      // Plain words can also lead to a page as a whole (an entry's linked title, #5040).
      return node.rich
        ? [{ field: 'text', label: 'Rich text', value: r.text }]
        : [
            { field: 'text', label: 'Text', value: r.text },
            { field: 'link', label: 'Link', value: r.link }
          ];
    case 'image':
      return [{ field: 'image', label: 'Image', value: r.image }];
    case 'element':
      // A container's name is offered only where it has one to change or clear, and on a `nav`, which wants one.
      return node.tag === 'nav' || isBinding(node.ariaLabel) ? [{ field: 'ariaLabel', label: 'Accessible name', value: r.ariaLabel }] : [];
    case 'link':
      return [
        { field: 'label', label: 'Label', value: r.label },
        { field: 'link', label: 'Link', value: r.link }
      ];
    case 'instance': {
      const def = state.components[node.definitionId];
      if (!def) return [];
      const kinds = new Set(['string', 'richtext', 'number', 'boolean', 'enum', 'image', 'link', 'audio']);
      // Where a contact form sends is never an entry's (#1127): its settings are not offered, unless one already reads
      // an entry (written by hand), so it can be set back to its own value.
      const destination = formDestinationLookup(state);
      const bound = (prop: string) => Object.hasOwn(node.props, prop) && isBinding(node.props[prop]);
      // A list can show a list field's rows, and a list of pictures (a Gallery's images, a Carousel's slides) a gallery
      // field's photos, while it is not showing a collection's entries instead.
      const photos = (prop: string, s: PropSchema) =>
        s.type === 'list' &&
        !Object.hasOwn(node.listSources ?? {}, prop) &&
        Object.entries(fields).some(([f, schema]) => listFits(collection, f, schema, s));
      return Object.entries(def.properties)
        .filter(
          ([prop, s]) =>
            (kinds.has(s.type) || photos(prop, s) || (s.type === 'list' && bound(prop))) && (bound(prop) || !destination(def.id, prop))
        )
        .map(([prop, s]) => ({
          field: 'prop' as const,
          prop,
          label: s.label,
          nested: s,
          value: Object.hasOwn(node.props, prop) ? node.props[prop] : undefined
        }));
    }
    default:
      return [];
  }
}

/** Which of a collection's fields a place can show: those of a type it takes. */
function fitting(collection: Collection, fields: Record<string, PropSchema>, node: GraphNode, place: Place): string[] {
  const ok = acceptedTypes(node, place.field, place.nested);
  // A choice must offer only what the placed section's choice offers; a list field or a gallery, only a list that
  // shows its rows or its photos.
  return Object.keys(fields).filter(
    (f) =>
      (!ok || ok.includes(fields[f].type)) &&
      !entryChoiceProblem(fields[f], place.nested) &&
      (fields[f].type !== 'list' || listFits(collection, f, fields[f], place.nested))
  );
}

/**
 * What an element reads entries through: a collection's layout (`$entry`), or the loop it is in (`$item`): a
 * collection loop's entries, or (`list`) the rows of a list field of the entry shown, whose fields are its cells.
 */
interface Reader {
  key: '$entry' | '$item';
  collection: Collection;
  fields: Record<string, PropSchema>;
  list?: { label: string; itemLabel: string };
}

/** How a node reads entries: inside a collection loop, each row's; in a collection's layout, the page's. */
function readerFor(state: ProjectState, owner: OwnerRef, node: GraphNode): Reader | null {
  let tree;
  try {
    tree = getTree(state, owner);
  } catch {
    return null;
  }
  const loop = loopMembers(tree).get(node.id);
  const scope = loop ? loopScope(state, owner, loop) : undefined;
  if (scope?.collection) return { key: '$item', collection: scope.collection, fields: rowFieldSchemas(scope.collection) };
  if (scope?.list && owner.kind === 'template' && Object.hasOwn(state.collections, owner.id)) {
    const cells = Object.fromEntries(Object.entries(scope.list.fields ?? {}).filter(([, c]) => c && typeof c === 'object')) as Record<
      string,
      PropSchema
    >;
    return {
      key: '$item',
      collection: state.collections[owner.id],
      fields: cells,
      list: { label: scope.list.label, itemLabel: scope.list.itemLabel || 'Item' }
    };
  }
  // In a repeat whose rows cannot be read (a list field since removed), nothing is offered until it repeats one again.
  if (loop) return null;
  if (owner.kind !== 'template' || !Object.hasOwn(state.collections, owner.id)) return null;
  const collection = state.collections[owner.id];
  return { key: '$entry', collection, fields: entryFieldSchemas(collection) };
}

export function EntryFieldsSection({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: GraphNode }) {
  const reader = readerFor(state, owner, node);
  if (!reader) return null;
  const { collection, key, list } = reader;
  // A list field's rows are shown by a section in the entry layout, never one repeated in a collection loop; a list
  // field's own rows offer their cells.
  const fields =
    list || key === '$entry'
      ? reader.fields
      : Object.fromEntries(Object.entries(reader.fields).filter(([f]) => !entryRowsBindingProblem(collection, f)));
  const labelOf = (f: string) => (Object.hasOwn(reader.fields, f) ? reader.fields[f].label : list ? f : entryFieldLabel(collection, f));
  const row = list ? list.itemLabel.toLowerCase() : 'entry';
  const shown = (v: unknown) => entryRead(v, key);
  const ref = (field: string) => (key === '$entry' ? { $entry: field } : { $item: field });
  const places = placesOf(state, collection, node, fields);
  const bind = (place: Place, field: string) => {
    const ops: EditOperation[] = [
      {
        type: 'node.setBinding',
        owner,
        nodeId: node.id,
        field: place.field,
        ...(place.prop ? { prop: place.prop } : {}),
        binding: field ? ref(field) : null
      }
    ];
    // A text showing a date states it for machines too (a <time>); showing anything else, it states none.
    if (node.kind === 'text' && !node.rich && place.field === 'text') {
      if (!list && isEntryDateField(collection, field))
        ops.push({ type: 'node.setBinding', owner, nodeId: node.id, field: 'datetime', binding: ref(field) });
      else if (shown(node.datetime)) ops.push({ type: 'node.setBinding', owner, nodeId: node.id, field: 'datetime', binding: null });
    }
    void applyOps(ops, field ? `Show ${labelOf(field)}` : `Unbind ${place.label}`);
  };
  return (
    <Section title={list ? `${list.itemLabel} content` : 'Entry content'} id="entry-fields" level={4}>
      <p className="faint insp-note">
        {list
          ? `This repeats once for each ${row} of the entry’s “${list.label}”. Choose what it shows of each ${row}.`
          : key === '$item'
            ? `This repeats once for each entry of ${collection.settings.name} its list shows. Choose what it shows of each entry.`
            : `Every entry of ${collection.settings.name} is shown with this layout. Choose what this shows of each entry.`}
      </p>
      {places.map((place) => {
        const options = fitting(collection, fields, node, place);
        const current = shown(place.value);
        const id = `entry-field-${node.id}-${place.prop ?? place.field}`;
        const rows = key === '$entry' && place.prop && isEntryBinding(place.value) ? entryListField(collection, current) : undefined;
        return (
          <Fragment key={place.prop ?? place.field}>
            <Field label={place.label} controlId={id}>
              <select
                id={id}
                className="select"
                value={current}
                data-testid={`entry-field-${place.prop ?? place.field}`}
                onChange={(e) => bind(place, e.target.value)}
              >
                <option value="">
                  Its own {place.field === 'image' ? 'image' : place.field === 'link' ? 'link' : 'value'}, the same on every {row}
                </option>
                {current && !options.includes(current) && <option value={current}>{labelOf(current)} (does not fit)</option>}
                {options.map((f) => (
                  <option key={f} value={f}>
                    Each {row}’s {fields[f].label.toLowerCase()}
                  </option>
                ))}
              </select>
            </Field>
            {rows && place.prop && isEntryBinding(place.value) && (
              <ListFieldMap owner={owner} node={node} prop={place.prop} to={place.nested} rows={rows} binding={place.value} />
            )}
          </Fragment>
        );
      })}
      <EntryShowRule owner={owner} node={node} reader={reader} />
      {/* A row's container never collapses; one moved into a row with the switch on can still be turned off. */}
      {node.kind === 'element' && owner.kind === 'template' && (key === '$entry' || !!node.collapseEmpty) && (
        <SwitchRow
          id={`entry-field-collapse-${node.id}`}
          checked={!!node.collapseEmpty}
          label="Hide when everything inside is hidden"
          hint="Leaves the container out, spacing and background too, on the entries where the rules of everything inside it hide it all. A list of entries inside counts as shown."
          onChange={(v) =>
            void applyOps(
              [{ type: 'node.setContent', owner, nodeId: node.id, field: 'collapseEmpty', value: v }],
              v ? 'Hide empty container' : 'Always show container'
            )
          }
        />
      )}
    </Section>
  );
}

/**
 * Which cell of each row fills each item field of a list showing a list field's rows: one choice for each item field,
 * of the cells that can fill it, or its own default where an item need not have it. A cell that no longer fills it
 * (removed, or of another kind) stays shown until another is chosen.
 */
function ListFieldMap({
  owner,
  node,
  prop,
  to,
  rows,
  binding
}: {
  owner: OwnerRef;
  node: GraphNode;
  prop: string;
  to: PropSchema | undefined;
  rows: ListFieldSchema;
  binding: EntryBinding;
}) {
  // A choice made while the one before is still being saved builds on that one, not on the map shown a moment ago:
  // only the last map sent is kept, until the project holds it or refuses it.
  const pending = useRef<{ seq: number; key: string; map: Record<string, string> } | null>(null);
  const seq = useRef(0);
  const saved = JSON.stringify(binding.fields ?? null);
  useEffect(() => {
    if (pending.current?.key === saved) pending.current = null;
  }, [saved]);
  if (!to || to.type !== 'list' || !to.fields || typeof to.fields !== 'object') return null;
  const list = to;
  const items = to.fields;
  const map = listBindingMap(rows, to, binding);
  const cells = rows.fields && typeof rows.fields === 'object' ? rows.fields : {};
  const problem = listBindingProblem(rows, to, storedListMap(rows, to, binding));
  const pick = (item: string, cell: string) => {
    // Pairs that no longer work go with the choice, so either of two broken ones can be mended first.
    const next = nextListMap(rows, list, pending.current?.map ?? map, item, cell);
    const sent = { seq: ++seq.current, key: JSON.stringify(next), map: next };
    pending.current = sent;
    const label = (Object.hasOwn(items, item) ? items[item].label : item).toLowerCase();
    const words = cell
      ? `Fill ${label} from ${(Object.hasOwn(cells, cell) ? cells[cell].label : cell).toLowerCase()}`
      : `Show the default ${label}`;
    void applyOps(
      [{ type: 'node.setBinding', owner, nodeId: node.id, field: 'prop', prop, binding: { $entry: binding.$entry, fields: next } }],
      words
    ).then((r) => {
      // The last choice refused: the next builds on what the project holds. An earlier one refused changes nothing,
      // as the choices after it were sent whole.
      if (!r && pending.current?.seq === sent.seq) pending.current = null;
    });
  };
  return (
    <div className="insp-list-map" role="group" aria-label={`What fills each item of ${to.label}`} data-testid={`entry-list-map-${prop}`}>
      <p className="faint insp-note">Each of the entry’s rows shows as one item. Choose what fills each part of it.</p>
      {Object.entries(items).map(([item, target]) => {
        const id = `entry-list-map-${node.id}-${prop}-${item}`;
        const current = Object.hasOwn(map, item) ? map[item] : '';
        const options = Object.entries(cells).filter(([, c]) => (target.required ? cellFills(c, target) : !cellFitProblem(c, target)));
        const fits = !current || options.some(([c]) => c === current);
        return (
          <Field key={item} label={target.label} controlId={id}>
            <select
              id={id}
              className="select"
              value={current}
              data-testid={`entry-list-map-${prop}-${item}`}
              onChange={(e) => pick(item, e.target.value)}
            >
              {(!target.required || !current) && (
                <option value="">{target.required ? 'Choose what fills it' : 'Its default, the same on every item'}</option>
              )}
              {!fits && (
                <option value={current}>
                  {Object.hasOwn(cells, current) ? `${cells[current].label} (does not fit)` : `${current} (gone)`}
                </option>
              )}
              {options.map(([c, cell]) => (
                <option key={c} value={c}>
                  Each row’s {cell.label.toLowerCase()}
                </option>
              ))}
            </select>
          </Field>
        );
      })}
      {problem && (
        <p className="field-error" role="alert" data-testid={`entry-list-map-${prop}-problem`}>
          {problem}
        </p>
      )}
    </div>
  );
}

const TEST_WORDS: Record<EntryTest, string> = { set: 'has a value', unset: 'has no value', eq: 'is', ne: 'is not' };

/**
 * Which entries an element shows on: every one, or only those whose field has a value, has none, or is (or is not)
 * one value. A condition this cannot show as one of those (a hand edit) shows as set elsewhere, untouched until the
 * author chooses another.
 */
function EntryShowRule({ owner, node, reader }: { owner: OwnerRef; node: GraphNode; reader: Reader }) {
  const { collection, fields, key, list } = reader;
  const rule = readEntryRule(node, key);
  const row = list ? list.itemLabel.toLowerCase() : 'entry';
  // A value just typed is committed as its field loses focus, which choosing "is" or "is not" makes it do, before the
  // project has answered: that choice keeps the value typed, not the one shown a moment before (as ConditionControls).
  const typed = useRef<{ field: string; value: ConditionValue } | null>(null);
  const inFlight = useRef(0);
  const saved = JSON.stringify([node.when ?? null, node.unless ?? null]);
  useEffect(() => {
    if (!inFlight.current) typed.current = null;
  }, [saved]);
  const schemaOf = (f: string): PropSchema | undefined => (Object.hasOwn(fields, f) ? fields[f] : undefined);
  const nameOf = (f: string) => (schemaOf(f)?.label ?? entryFieldLabel(collection, f)).toLowerCase();
  const sourceOf = (f: string): ConditionSource | undefined => {
    const schema = schemaOf(f);
    return schema ? { key: f, binding: key === '$entry' ? { $entry: f } : { $item: f }, schema, label: schema.label } : undefined;
  };
  // A reference holds the ID of the entry it names, never its title: compared with typed text it would never match,
  // so it is only tested for naming one (a comparison made by hand still shows).
  const reference = (f: string) => {
    const name = customFieldName(f);
    return !list && name !== undefined && collection.settings.fields?.[name]?.type === 'reference';
  };
  const inputOf = (f: string) => {
    const schema = schemaOf(f);
    return schema && !reference(f) && !(list ? null : entryComparisonProblem(collection, f)) ? comparisonInput(schema) : null;
  };
  const save = (next: EntryRule | null) => {
    typed.current = next && next.value !== undefined ? { field: next.field, value: next.value } : null;
    const words = next
      ? `Show only where ${nameOf(next.field)} ${TEST_WORDS[next.test]}${next.value !== undefined ? ` ${shownLiteral(next.value, sourceOf(next.field))}` : ''}`
      : `Show on every ${row}`;
    inFlight.current++;
    void applyOps(entryRuleOps(owner, node, key, next), words).then((r) => {
      inFlight.current--;
      if (!r) typed.current = null;
    });
  };
  const pickField = (f: string) => {
    if (!f) return save(null);
    // Another field keeps a has/has-no-value test; a value compared with one field rarely fits another.
    save({ field: f, test: rule && rule !== 'other' && rule.test === 'unset' ? 'unset' : 'set' });
  };
  const current = rule && rule !== 'other' ? rule : null;
  const pickTest = (test: EntryTest) => {
    if (!current) return;
    if (test === 'set' || test === 'unset') return save({ field: current.field, test });
    // "Is" and "is not" swap keeping the value; a has-a-value test starts from the field's default.
    const schema = schemaOf(current.field);
    const value =
      current.test === 'eq' || current.test === 'ne'
        ? typed.current?.field === current.field
          ? typed.current.value
          : current.value
        : schema
          ? startValue(schema)
          : undefined;
    if (value === undefined) return;
    save({ field: current.field, test, value });
  };
  const id = `entry-when-${node.id}`;
  const compared = current && (current.test === 'eq' || current.test === 'ne');
  const input = current ? inputOf(current.field) : null;
  const schema = current ? schemaOf(current.field) : undefined;
  const terms = (f: string) => f === 'categories' || (f.startsWith('terms.') && !f.endsWith('.links'));
  const hint =
    !compared || !input || !current
      ? undefined
      : !list && isEntryDateField(collection, current.field)
        ? timedField(collection, current.field)
          ? 'A date is compared as written: YYYY-MM-DD, or YYYY-MM-DDTHH:MM with its time.'
          : 'A date is compared as written: YYYY-MM-DD.'
        : terms(current.field)
          ? 'Compared with all its names, in the order they were given, separated by commas: “Craft, News”.'
          : undefined;
  return (
    <Field label="Show" controlId={id}>
      <select
        id={id}
        className="select"
        value={rule === 'other' ? 'other' : (current?.field ?? '')}
        data-testid="entry-field-when"
        onChange={(e) => pickField(e.target.value)}
      >
        <option value="">{list ? `In every ${row}` : 'On every entry'}</option>
        {rule === 'other' && (
          <option value="other" disabled>
            Under a condition set elsewhere
          </option>
        )}
        {current && !schemaOf(current.field) && <option value={current.field}>{current.field} (gone)</option>}
        {Object.keys(fields).map((f) => (
          <option key={f} value={f}>
            Only where {fields[f].label.toLowerCase()}…
          </option>
        ))}
      </select>
      {current && (
        <div className="insp-condition-test">
          <select
            className="select"
            aria-label="Show test"
            data-testid="entry-field-when-test"
            value={current.test}
            onChange={(e) => pickTest(e.target.value as EntryTest)}
          >
            <option value="set">{TEST_WORDS.set}</option>
            <option value="unset">{TEST_WORDS.unset}</option>
            {(input || current.test === 'eq') && <option value="eq">{TEST_WORDS.eq}</option>}
            {(input || current.test === 'ne') && <option value="ne">{TEST_WORDS.ne}</option>}
          </select>
          {compared &&
            (input && schema ? (
              <ConditionValueInput
                key={`${node.id}:${current.field}:${current.test}`}
                source={sourceOf(current.field)!}
                value={current.value}
                label="Show value"
                testId="entry-field-when-value"
                onChange={(value) => save({ field: current.field, test: current.test, value })}
              />
            ) : (
              <span className="faint">{JSON.stringify(current.value)}</span>
            ))}
          {hint && <div className="field-hint">{hint}</div>}
        </div>
      )}
    </Field>
  );
}

/** A note in place of a field that shows each entry's own value: it is changed in the entry, not here. */
export function EntryBoundNote({
  state,
  owner,
  value,
  label,
  node
}: {
  state: ProjectState;
  owner: OwnerRef;
  value: unknown;
  label: string;
  node?: GraphNode;
}) {
  const reader = node
    ? readerFor(state, owner, node)
    : owner.kind === 'template' && Object.hasOwn(state.collections, owner.id)
      ? { key: '$entry' as const, collection: state.collections[owner.id], fields: {} }
      : null;
  const field = reader ? entryRead(value, reader.key) : '';
  if (!reader || !field) return null;
  return (
    <p className="faint insp-note" data-testid="entry-bound-note">
      {label}: each {'list' in reader && reader.list ? reader.list.itemLabel.toLowerCase() : 'entry'}’s{' '}
      {(reader.fields[field]?.label ?? entryFieldLabel(reader.collection, field)).toLowerCase()}.
    </p>
  );
}

/** Whether a binding reads a custom date field that includes a time (#4228). */
function timedField(collection: { settings: { fields?: Record<string, unknown> } }, field: string): boolean {
  if (!field.startsWith('field.')) return false;
  const fields = collection.settings.fields ?? {};
  const f = Object.hasOwn(fields, field.slice(6)) ? (fields[field.slice(6)] as { type?: unknown; time?: unknown }) : undefined;
  return f?.type === 'date' && f.time === true;
}
