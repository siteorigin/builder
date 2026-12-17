/**
 * In a collection's layout: what an element, or a section placed there, shows of each entry. Each place that can show
 * an entry's field (a text's words, an image, a button's link and label, a section's property) offers the fields that
 * fit it, or its own value, which is then the same on every entry's page; and the element can be shown only on the
 * entries whose field has a value (a featured image, an author), has none, or is (or is not) one value (a choice, a
 * yes/no field, a number). A layout's container can also hide when everything inside it is hidden.
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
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
import { loopMembers, loopScope, holdsRowLoop } from '@engine/collection-sources';
import { formDestinationLookup } from '@engine/form-destinations';
import { getTree } from '@engine/tree';
import { applyOps, useStore } from '../store';
import { contentMode } from '../lib/content-mode';
import { entryNounLower, pluralNoun } from '@shared/content';
import { isAre, withField } from '../lib/layout-parts';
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

/** What one of the things a reader reads is called: a list's item, or the collection's own noun ("post", "project"). */
function rowNoun(reader: Reader): string {
  return reader.list ? reader.list.itemLabel.toLowerCase() : entryNounLower(reader.collection);
}

/**
 * One place of a basic element in a collection's layout, chosen where it is edited (#5922): what it shows of each entry,
 * or its own value, whose editor (`children`, with no label of its own) shows under the choice. A link has no value of
 * its own until one is set, so "No link" is a choice of its own and "A link set here" opens the editor. Outside a
 * layout, or for a place that cannot show an entry's field, the editor shows as it always does (`fallback`).
 */
export function EntrySource({
  state,
  owner,
  node,
  field,
  label,
  children,
  fallback
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: GraphNode;
  field: 'text' | 'link' | 'image' | 'label';
  label: string;
  children: ReactNode;
  fallback: ReactNode;
}) {
  const reader = readerFor(state, owner, node);
  // Which part a link was asked for here: kept to that part, so another selected in its place starts without one.
  const [setHereFor, setSetHere] = useState<string | null>(null);
  const setHere = setHereFor === `${node.id}:${field}`;
  const place = reader ? placesOf(state, reader.collection, node, reader.fields).find((p) => p.field === field) : undefined;
  if (!reader || !place) return <>{fallback}</>;
  const { collection, key } = reader;
  const row = rowNoun(reader);
  const options = fitting(collection, reader.fields, node, place);
  const current = entryRead(place.value, key);
  const id = `entry-field-${node.id}-${field}`;
  const link = field === 'link';
  const r = node as unknown as Record<string, unknown>;
  const linked = link && !current && !!r.link && (r.link as { type?: unknown }).type !== 'none';
  const value = current || (link ? (linked || setHere ? 'here' : '') : '');
  const own = { text: 'Text typed here', image: 'An image chosen here', label: 'A label typed here', link: 'A link set here' }[field];
  const labelOf = (f: string) => (Object.hasOwn(reader.fields, f) ? reader.fields[f].label : entryFieldLabel(collection, f));
  const choose = (v: string) => {
    if (v === 'here' || (v === '' && !link)) {
      setSetHere(v === 'here' ? `${node.id}:${field}` : null);
      if (current) unbind();
      return;
    }
    setSetHere(null);
    if (v === '') {
      // No link: unbound, and with none of its own.
      const ops: EditOperation[] = [];
      if (current) ops.push({ type: 'node.setBinding', owner, nodeId: node.id, field: 'link', binding: null });
      ops.push({ type: 'node.setContent', owner, nodeId: node.id, field: 'link', value: { type: 'none', target: '' } });
      void applyOps(ops, 'No link');
      return;
    }
    const ops: EditOperation[] = [
      { type: 'node.setBinding', owner, nodeId: node.id, field, binding: key === '$entry' ? { $entry: v } : { $item: v } }
    ];
    // A text showing a date states it for machines too (a <time>); showing anything else, it states none.
    if (node.kind === 'text' && !node.rich && field === 'text') {
      if (!reader.list && isEntryDateField(collection, v))
        ops.push({
          type: 'node.setBinding',
          owner,
          nodeId: node.id,
          field: 'datetime',
          binding: key === '$entry' ? { $entry: v } : { $item: v }
        });
      else if (entryRead(node.datetime, key))
        ops.push({ type: 'node.setBinding', owner, nodeId: node.id, field: 'datetime', binding: null });
    }
    void applyOps(ops, `Show each ${row}’s ${labelOf(v).toLowerCase()}`);
  };
  const unbind = () => {
    const ops: EditOperation[] = [{ type: 'node.setBinding', owner, nodeId: node.id, field, binding: null }];
    if (node.kind === 'text' && field === 'text' && entryRead(node.datetime, key))
      ops.push({ type: 'node.setBinding', owner, nodeId: node.id, field: 'datetime', binding: null });
    void applyOps(ops, `Use ${label.toLowerCase()} set here`);
  };
  return (
    <div className="field insp-entry-source" data-field={field}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="select" value={value} data-testid={`entry-field-${field}`} onChange={(e) => choose(e.target.value)}>
        {link && <option value="">No link</option>}
        <option value={link ? 'here' : ''}>
          {own}, the same on every {row}
        </option>
        {current && !options.includes(current) && <option value={current}>{labelOf(current)} (does not fit)</option>}
        {options.map((f) => (
          <option key={f} value={f}>
            Each {row}’s {labelOf(f).toLowerCase()}
          </option>
        ))}
      </select>
      {!current && (!link || value === 'here') && <div className="insp-entry-source-own">{children}</div>}
    </div>
  );
}

export function EntryFieldsSection({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: GraphNode }) {
  // Every choice here changes the design, so Content mode leaves the section out (#6525).
  const locked = useStore((s) => contentMode(s.snapshot));
  const reader = readerFor(state, owner, node);
  if (locked) return null;
  const collapseSwitch = node.kind === 'element' && (owner.kind !== 'template' || reader?.key === '$entry' || node.collapseEmpty) && (
    <SwitchRow
      id={`entry-field-collapse-${node.id}`}
      checked={!!node.collapseEmpty}
      label="Hide when everything inside is hidden"
      hint={
        owner.kind === 'template'
          ? 'Leaves the container out, spacing and background too, on the entries where the rules of everything inside it hide it all. A list of entries inside counts as shown.'
          : 'Hides the container, including its spacing and background, when none of its contents appear.'
      }
      onChange={(v) =>
        void applyOps(
          [{ type: 'node.setContent', owner, nodeId: node.id, field: 'collapseEmpty', value: v }],
          v ? 'Hide empty container' : 'Always show container'
        )
      }
    />
  );
  if (!reader) {
    if (node.kind !== 'element' || owner.kind === 'component' || owner.kind === 'template') return null;
    let tree;
    try {
      tree = getTree(state, owner);
    } catch {
      return null;
    }
    if (!node.collapseEmpty && !holdsRowLoop(tree, node)) return null;
    return (
      <Section title="List visibility" id="entry-fields" level={4}>
        {collapseSwitch}
      </Section>
    );
  }
  const { collection, key, list } = reader;
  // A list field's rows are shown by a section in the entry layout, never one repeated in a collection loop; a list
  // field's own rows offer their cells.
  const fields =
    list || key === '$entry'
      ? reader.fields
      : Object.fromEntries(Object.entries(reader.fields).filter(([f]) => !entryRowsBindingProblem(collection, f)));
  const labelOf = (f: string) => (Object.hasOwn(reader.fields, f) ? reader.fields[f].label : list ? f : entryFieldLabel(collection, f));
  const row = rowNoun(reader);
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
    void applyOps(ops, field ? `Show each ${row}’s ${labelOf(field).toLowerCase()}` : `Use ${place.label.toLowerCase()} set here`);
  };
  return (
    // A part with nothing of the entry to show (a container) has only when it shows here, and is titled for that.
    <Section
      title={list ? `${list.itemLabel} content` : places.length ? `From each ${row}` : `Which ${pluralNoun(row)} show it`}
      id="entry-fields"
      level={4}
    >
      {/* A layout's own entry needs no sentence: the scope notice above says every entry shows it (#5922). A row of a
          list or a loop does, as it repeats. */}
      {key === '$item' && (
        <p className="faint insp-note">
          {list
            ? `This repeats once for each ${row} of the ${entryNounLower(collection)}’s “${list.label}”. Choose what it shows of each ${row}.`
            : `This repeats once for each ${row} of ${collection.settings.name} its list shows. Choose what it shows of each ${row}.`}
        </p>
      )}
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
      {collapseSwitch}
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

/** Whether a basic element's places are chosen where they are edited (EntrySource): a text, image or button that reads entries. */
export function entryPlaced(state: ProjectState, owner: OwnerRef, node: GraphNode): boolean {
  return (node.kind === 'text' || node.kind === 'image' || node.kind === 'link') && !!readerFor(state, owner, node);
}

/** The Show choice of a part of a collection's layout (or a loop's row), on its own: where its fields are chosen inline. */
export function EntryShow({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: GraphNode }) {
  const reader = readerFor(state, owner, node);
  return reader ? <EntryShowRule owner={owner} node={node} reader={reader} /> : null;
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
  const row = rowNoun(reader);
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
  const current = rule && rule !== 'other' ? rule : null;
  // One choice says the whole rule (#5922): every entry, entries with a field, without it, or whose field is (or is not)
  // a value, which then asks which.
  const choiceOf = (r: EntryRule | null) => (!r ? '' : r.test === 'set' || r.test === 'unset' ? `${r.test}:${r.field}` : `cmp:${r.field}`);
  const choose = (v: string) => {
    if (!v) return save(null);
    const at = v.indexOf(':');
    const test = v.slice(0, at);
    const f = v.slice(at + 1);
    if (test === 'set' || test === 'unset') return save({ field: f, test });
    const schema = schemaOf(f);
    const value = current && current.field === f && current.value !== undefined ? current.value : schema ? startValue(schema) : undefined;
    if (value === undefined) return;
    save({ field: f, test: current && current.field === f && current.test === 'ne' ? 'ne' : 'eq', value });
  };
  const pickTest = (test: 'eq' | 'ne') => {
    if (!current) return;
    const value = typed.current?.field === current.field ? typed.current.value : current.value;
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
  const words = (f: string, test: EntryTest) => {
    const many = pluralNoun(row);
    const name = fields[f].label.toLowerCase();
    return test === 'set'
      ? `On ${many} with ${withField(name)}`
      : test === 'unset'
        ? `On ${many} without ${withField(name)}`
        : `On ${many} whose ${name}…`;
  };
  // Whether the post on the page shows it, and why not, is said once, in the scope notice at the head of the
  // Inspector (#5922), which stays in view while this choice changes.
  return (
    <Field label="Show" controlId={id}>
      <select
        id={id}
        className="select"
        value={rule === 'other' ? 'other' : choiceOf(current)}
        data-testid="entry-field-when"
        // The scope notice says where it shows now, and why not on the entry on the page: read with the choice.
        aria-describedby={key === '$entry' ? 'insp-template-reach' : undefined}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">{list ? `In every ${row}` : `On every ${row}`}</option>
        {rule === 'other' && (
          <option value="other" disabled>
            Under a condition set by hand
          </option>
        )}
        {current && !schemaOf(current.field) && <option value={choiceOf(current)}>{current.field} (gone)</option>}
        {Object.keys(fields).map((f) => (
          <optgroup key={f} label={fields[f].label}>
            <option value={`set:${f}`}>{words(f, 'set')}</option>
            <option value={`unset:${f}`}>{words(f, 'unset')}</option>
            {(inputOf(f) || (current?.field === f && compared)) && <option value={`cmp:${f}`}>{words(f, 'eq')}</option>}
          </optgroup>
        ))}
      </select>
      {compared && current && (
        <div className="insp-condition-test">
          <select
            className="select"
            aria-label={`Whether its ${nameOf(current.field)} ${isAre(nameOf(current.field))} or ${isAre(nameOf(current.field))} not the value`}
            data-testid="entry-field-when-test"
            value={current.test}
            onChange={(e) => pickTest(e.target.value as 'eq' | 'ne')}
          >
            <option value="eq">{isAre(nameOf(current.field)) === 'are' ? 'Are' : 'Is'}</option>
            <option value="ne">{isAre(nameOf(current.field)) === 'are' ? 'Are not' : 'Is not'}</option>
          </select>
          {input && schema ? (
            <ConditionValueInput
              key={`${node.id}:${current.field}:${current.test}`}
              source={sourceOf(current.field)!}
              value={current.value}
              label={`Value its ${nameOf(current.field)} is compared with`}
              testId="entry-field-when-value"
              onChange={(value) => save({ field: current.field, test: current.test, value })}
            />
          ) : (
            <span className="faint">{JSON.stringify(current.value)}</span>
          )}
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
    <p className="faint insp-note" data-testid="entry-bound-note" tabIndex={-1}>
      {label}: each {'list' in reader && reader.list ? reader.list.itemLabel.toLowerCase() : entryNounLower(reader.collection)}’s{' '}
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
