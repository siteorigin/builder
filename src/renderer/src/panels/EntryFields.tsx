/**
 * In a collection's layout: what an element, or a section placed there, shows of each entry. Each place that can show
 * an entry's field (a text's words, an image, a button's link and label, a section's property) offers the fields that
 * fit it, or its own value, which is then the same on every entry's page; and the element can be shown only on the
 * entries whose field has a value (a featured image, an author), has none, or is (or is not) one value (a choice, a
 * yes/no field, a number). A layout's container can also hide when everything inside it is hidden.
 */
import { useEffect, useRef } from 'react';
import type { Collection, ConditionValue, GraphNode, OwnerRef, ProjectState, PropSchema } from '@shared/types';
import { isBinding, isEntryBinding } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { customFieldName, entryChoiceProblem, entryComparisonProblem, entryFieldLabel, entryFieldSchemas, entryRowsBindingProblem, isEntryDateField } from '@shared/entry-fields';
import { rowFieldSchemas } from '@shared/collection-rows';
import { galleryFitProblem } from '@shared/gallery-field';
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

/** The places of a node that can show an entry's field, of those `fields` (the ones it reads entries through). */
function placesOf(state: ProjectState, node: GraphNode, fields: Record<string, PropSchema>): Place[] {
  const r = node as unknown as Record<string, unknown>;
  switch (node.kind) {
    case 'text':
      return [{ field: 'text', label: node.rich ? 'Rich text' : 'Text', value: r.text }];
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
      // A list of pictures (a Gallery's images, a Carousel's slides) can show a gallery field's photos, while it is
      // not showing a collection's entries instead.
      const photos = (prop: string, s: PropSchema) => s.type === 'list' && !Object.hasOwn(node.listSources ?? {}, prop) && Object.values(fields).some((f) => f.type === 'list' && !galleryFitProblem(f, s));
      return Object.entries(def.properties)
        .filter(([prop, s]) => (kinds.has(s.type) || photos(prop, s) || (s.type === 'list' && bound(prop))) && (bound(prop) || !destination(def.id, prop)))
        .map(([prop, s]) => ({ field: 'prop' as const, prop, label: s.label, nested: s, value: Object.hasOwn(node.props, prop) ? node.props[prop] : undefined }));
    }
    default:
      return [];
  }
}

/** Which of a collection's fields a place can show: those of a type it takes. */
function fitting(fields: Record<string, PropSchema>, node: GraphNode, place: Place): string[] {
  const ok = acceptedTypes(node, place.field, place.nested);
  // A choice must offer only what the placed section's choice offers; a gallery, only a list that shows its photos.
  return Object.keys(fields).filter((f) => (!ok || ok.includes(fields[f].type)) && !entryChoiceProblem(fields[f], place.nested) && !(fields[f].type === 'list' && galleryFitProblem(fields[f] as Extract<PropSchema, { type: 'list' }>, place.nested)));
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
    const cells = Object.fromEntries(Object.entries(scope.list.fields ?? {}).filter(([, c]) => c && typeof c === 'object')) as Record<string, PropSchema>;
    return { key: '$item', collection: state.collections[owner.id], fields: cells, list: { label: scope.list.label, itemLabel: scope.list.itemLabel || 'Item' } };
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
  // A list field's rows are offered to no placed section until one can show them (#2936).
  const fields = list ? reader.fields : Object.fromEntries(Object.entries(reader.fields).filter(([f]) => !entryRowsBindingProblem(collection, f)));
  const labelOf = (f: string) => (Object.hasOwn(reader.fields, f) ? reader.fields[f].label : list ? f : entryFieldLabel(collection, f));
  const row = list ? list.itemLabel.toLowerCase() : 'entry';
  const shown = (v: unknown) => entryRead(v, key);
  const ref = (field: string) => (key === '$entry' ? { $entry: field } : { $item: field });
  const places = placesOf(state, node, fields);
  const bind = (place: Place, field: string) => {
    const ops: EditOperation[] = [{ type: 'node.setBinding', owner, nodeId: node.id, field: place.field, ...(place.prop ? { prop: place.prop } : {}), binding: field ? ref(field) : null }];
    // A text showing a date states it for machines too (a <time>); showing anything else, it states none.
    if (node.kind === 'text' && !node.rich && place.field === 'text') {
      if (!list && isEntryDateField(collection, field)) ops.push({ type: 'node.setBinding', owner, nodeId: node.id, field: 'datetime', binding: ref(field) });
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
        const options = fitting(fields, node, place);
        const current = shown(place.value);
        const id = `entry-field-${node.id}-${place.prop ?? place.field}`;
        return (
          <Field key={place.prop ?? place.field} label={place.label} controlId={id}>
            <select id={id} className="select" value={current} data-testid={`entry-field-${place.prop ?? place.field}`} onChange={(e) => bind(place, e.target.value)}>
              <option value="">Its own {place.field === 'image' ? 'image' : place.field === 'link' ? 'link' : 'value'}, the same on every {row}</option>
              {current && !options.includes(current) && <option value={current}>{labelOf(current)} (does not fit)</option>}
              {options.map((f) => (
                <option key={f} value={f}>
                  Each {row}’s {fields[f].label.toLowerCase()}
                </option>
              ))}
            </select>
          </Field>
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
          onChange={(v) => void applyOps([{ type: 'node.setContent', owner, nodeId: node.id, field: 'collapseEmpty', value: v }], v ? 'Hide empty container' : 'Always show container')}
        />
      )}
    </Section>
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
    const words = next ? `Show only where ${nameOf(next.field)} ${TEST_WORDS[next.test]}${next.value !== undefined ? ` ${shownLiteral(next.value, sourceOf(next.field))}` : ''}` : `Show on every ${row}`;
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
    const value = current.test === 'eq' || current.test === 'ne' ? (typed.current?.field === current.field ? typed.current.value : current.value) : schema ? startValue(schema) : undefined;
    if (value === undefined) return;
    save({ field: current.field, test, value });
  };
  const id = `entry-when-${node.id}`;
  const compared = current && (current.test === 'eq' || current.test === 'ne');
  const input = current ? inputOf(current.field) : null;
  const schema = current ? schemaOf(current.field) : undefined;
  const terms = (f: string) => f === 'categories' || (f.startsWith('terms.') && !f.endsWith('.links'));
  const hint = !compared || !input || !current ? undefined : !list && isEntryDateField(collection, current.field) ? 'A date is compared as written: YYYY-MM-DD.' : terms(current.field) ? 'Compared with all its names, in the order they were given, separated by commas: “Craft, News”.' : undefined;
  return (
    <Field label="Show" controlId={id}>
      <select id={id} className="select" value={rule === 'other' ? 'other' : (current?.field ?? '')} data-testid="entry-field-when" onChange={(e) => pickField(e.target.value)}>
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
          <select className="select" aria-label="Show test" data-testid="entry-field-when-test" value={current.test} onChange={(e) => pickTest(e.target.value as EntryTest)}>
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
export function EntryBoundNote({ state, owner, value, label, node }: { state: ProjectState; owner: OwnerRef; value: unknown; label: string; node?: GraphNode }) {
  const reader = node ? readerFor(state, owner, node) : owner.kind === 'template' && Object.hasOwn(state.collections, owner.id) ? { key: '$entry' as const, collection: state.collections[owner.id], fields: {} } : null;
  const field = reader ? entryRead(value, reader.key) : '';
  if (!reader || !field) return null;
  return (
    <p className="faint insp-note" data-testid="entry-bound-note">
      {label}: each {'list' in reader && reader.list ? reader.list.itemLabel.toLowerCase() : 'entry'}’s {(reader.fields[field]?.label ?? entryFieldLabel(reader.collection, field)).toLowerCase()}.
    </p>
  );
}
