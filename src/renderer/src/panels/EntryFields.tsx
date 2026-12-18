/**
 * In a collection's layout: what an element, or a section placed there, shows of each entry. Each place that can show
 * an entry's field (a text's words, an image, a button's link and label, a section's property) offers the fields that
 * fit it, or its own value, which is then the same on every entry's page; and the element can be shown only on the
 * entries whose field has a value (a featured image, an author), has none, or is (or is not) one value (a choice, a
 * yes/no field, a number). A layout's container can also hide when everything inside it is hidden.
 */
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type {
  Collection,
  ConditionValue,
  EntryBinding,
  EntryDoc,
  GraphNode,
  ListFieldSchema,
  OwnerRef,
  ProjectState,
  PropSchema
} from '@shared/types';
import { isBinding, isCollectionLoop, isEntryBinding } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import {
  customFieldName,
  entryChoiceProblem,
  entryComparisonProblem,
  entryFieldLabel,
  entryFieldSchemas,
  entryFieldPresent,
  entryFieldValue,
  entryRowsBindingProblem,
  entryValuePresent,
  isEntryDateField,
  isLinkedForm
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
import { applyOps, setState, showLayer, useStore } from '../store';
import { contentMode } from '../lib/content-mode';
import { entryNounLower, pluralNoun } from '@shared/content';
import {
  entryContext,
  entryValueWords,
  hiddenBecause,
  isAre,
  partCount,
  partVaries,
  partVisibility,
  rowListOf,
  shownBecause,
  withField,
  type PartRow,
  type PartVisibility
} from '../lib/layout-parts';
import { withArticle } from '@shared/collections';
import { sampleEntries } from '@shared/template-view';
import { nodeLabel } from '@shared/insert-at';
import { Disclosure, Field, Section, SwitchRow, type DraftProblem } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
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
          {own}, the same {reader.list ? 'in' : 'on'} every {row}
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

/** Leave a container out when everything inside it is hidden, or keep it. */
function setCollapse(owner: OwnerRef, node: GraphNode, on: boolean) {
  void applyOps(
    [{ type: 'node.setContent', owner, nodeId: node.id, field: 'collapseEmpty', value: on }],
    on ? 'Hide empty container' : 'Keep empty container'
  );
}

export function EntryFieldsSection({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: GraphNode }) {
  // Every choice here changes the design, so Content mode leaves the section out (#6525).
  const locked = useStore((s) => contentMode(s.snapshot));
  const reader = readerFor(state, owner, node);
  if (locked) return null;
  // A container can also be left out when everything inside it is hidden: said with which entries show it, where a
  // layout or a loop reads entries; on its own, as List visibility, on a page.
  const collapse = node.kind === 'element' && (owner.kind !== 'template' || reader?.key === '$entry' || !!node.collapseEmpty);
  const collapseSwitch = collapse && (
    <SwitchRow
      id={`entry-field-collapse-${node.id}`}
      checked={!!node.collapseEmpty}
      label="Hide when everything inside is hidden"
      hint="Hides the container, including its spacing and background, when none of its contents appear."
      onChange={(v) => setCollapse(owner, node, v)}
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
  // A layout's own entry needs no sentence: the scope notice above says every entry shows it (#5922). A row of a list
  // or a loop does, as it repeats: with what it shows of each row, or with which rows show it when it shows nothing.
  const repeats = key === '$item' && (
    <p className="faint insp-note">
      {list
        ? `This repeats once for each ${row} of the ${entryNounLower(collection)}’s “${list.label}”.${places.length ? ` Choose what it shows of each ${row}.` : ''}`
        : `This repeats once for each ${row} of ${collection.settings.name} its list shows.${places.length ? ` Choose what it shows of each ${row}.` : ''}`}
    </p>
  );
  // Which entries show it comes first, the same section for every part of a layout (#6854); what it shows of each
  // entry follows, for a part with places of its own.
  const rule = (
    <EntryRuleSection state={state} owner={owner} node={node} reader={reader} note={places.length ? null : repeats} collapse={collapse} />
  );
  if (!places.length) return rule;
  return (
    <>
      {rule}
      <Section title={list ? `${list.itemLabel} content` : `From each ${row}`} id="entry-fields" level={4}>
        {repeats}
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
                    Its own {place.field === 'image' ? 'image' : place.field === 'link' ? 'link' : 'value'}, the same {list ? 'in' : 'on'}{' '}
                    every {row}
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
      </Section>
    </>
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

/** Which entries a text, image or button of a collection's layout (or a loop's row) shows on: its own section. */
export function EntryShow({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: GraphNode }) {
  // Every choice here changes the design, so Content mode leaves the section out (#6525).
  const locked = useStore((s) => contentMode(s.snapshot));
  const reader = readerFor(state, owner, node);
  return reader && !locked ? <EntryRuleSection state={state} owner={owner} node={node} reader={reader} collapse={false} /> : null;
}

/** How a test reads after the field's name: "has a value", "are exactly" for a name said in the plural. */
function testWords(name: string, test: EntryTest, yesNo = false): string {
  const plural = isAre(name) === 'are';
  switch (test) {
    // A yes/no field has a value only while it is on (off is no value): said as on and off.
    case 'set':
      return yesNo ? 'is on' : plural ? 'have a value' : 'has a value';
    case 'unset':
      return yesNo ? 'is off' : plural ? 'have no value' : 'has no value';
    case 'eq':
      return plural ? 'are exactly' : 'is';
    case 'ne':
      return plural ? 'are not exactly' : 'is not';
  }
}

/** A sentence's first letter in capitals. */
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The fields a rule can test, in the groups they are offered in: the entry's own, its author's, its custom fields and
 * its neighbours'. A field's linked form tests nothing its plain form does not, and a grouping read twice
 * (`terms.categories` beside `categories`) is offered once: either stays offered while the rule tests it.
 */
function ruleFieldGroups(reader: Reader, current: string | undefined): Array<{ label: string; fields: string[] }> {
  const keys = Object.keys(reader.fields).filter(
    (f) => f === current || (!isLinkedForm(f) && !(f.startsWith('terms.') && Object.hasOwn(reader.fields, f.slice(6))))
  );
  if (reader.key === '$item' && reader.list) return [{ label: `Each ${rowNoun(reader)}`, fields: keys }];
  const noun = entryNounLower(reader.collection);
  const groups: Array<{ label: string; fields: string[] }> = [
    { label: sentence(noun), fields: [] },
    { label: 'Author', fields: [] },
    { label: 'Custom fields', fields: [] },
    { label: 'Previous and next', fields: [] }
  ];
  for (const f of keys) {
    const at = f.startsWith('author') ? 1 : f.startsWith('field.') ? 2 : /^(prevEntry|nextEntry|entryNavLabel)/.test(f) ? 3 : 0;
    groups[at].fields.push(f);
  }
  return groups.filter((g) => g.fields.length);
}

/** The values a field has across the collection's entries (or their rows of a list field), for a comparison to offer. */
function knownValues(state: ProjectState, reader: Reader, field: string, listField: string | null): string[] {
  const out = new Set<string>();
  for (const entry of Object.values(reader.collection.entries)) {
    const ctx = entryContext(state, reader.collection, entry);
    const values = listField
      ? ((v) => (Array.isArray(v) ? (v as Array<Record<string, unknown>>).map((row) => row[field]) : []))(
          entryFieldValue(ctx, listField, 'raw')
        )
      : [entryFieldValue(ctx, field, 'raw')];
    for (const v of values) if (typeof v === 'string' && v.trim()) out.add(v);
    if (out.size >= 40) break;
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

/**
 * Which entries a part of a collection's layout (or a loop's row) shows on (#6854), the same section for every part:
 * the rule, read as one statement (Show when, the field, its test and the value, with how the value is written under
 * it), then what it means for the entry the layout is shown with (shown or hidden there, and why, in that entry's own
 * values), how many entries show it, and a way to an entry that shows it, or one that doesn't, to test it on. A
 * container can also be left out when everything inside it is hidden (`collapse`), last. A condition this cannot show
 * as one rule (a hand edit) shows as set elsewhere, untouched until the author chooses another.
 */
function EntryRuleSection({
  state,
  owner,
  node,
  reader,
  note,
  collapse
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: GraphNode;
  reader: Reader;
  note?: ReactNode;
  collapse: boolean;
}) {
  const { collection, fields, key, list } = reader;
  const rule = readEntryRule(node, key);
  const row = rowNoun(reader);
  const many = pluralNoun(row);
  const template = useStore((s) => (owner.kind === 'template' && s.templateMode?.collectionId === owner.id ? s.templateMode : null));
  const sampleId = template?.entryId ?? null;
  // The entry the layout was shown with before this one: the first offered to go back to, to compare the two.
  const previous = useRef<{ now: string | null; before: string | null }>({ now: sampleId, before: null });
  if (previous.current.now !== sampleId) previous.current = { now: sampleId, before: previous.current.now };
  // A value just typed is committed as its field loses focus, which choosing "is" or "is not" makes it do, before the
  // project has answered: that choice keeps the value typed, not the one shown a moment before (as ConditionControls).
  const typed = useRef<{ field: string; value: ConditionValue } | null>(null);
  const inFlight = useRef(0);
  // A comparison chosen with nothing to start it from: its test shows, waiting for a value, and nothing is saved until
  // one is typed, so no rule ever compares with an empty value the author never chose.
  const [pending, setPending] = useState<{ field: string; test: EntryTest } | null>(null);
  // Why the value typed was refused (an emptied comparison), kept beside it until it is corrected.
  const [problem, setProblem] = useState<DraftProblem | null>(null);

  const saved = JSON.stringify([node.when ?? null, node.unless ?? null]);
  useEffect(() => {
    if (!inFlight.current) typed.current = null;
    setPending(null);
    setProblem(null);
  }, [saved, node.id]);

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
      ? `Show only where ${nameOf(next.field)} ${testWords(nameOf(next.field), next.test)}${next.value !== undefined ? ` ${shownLiteral(next.value, sourceOf(next.field))}` : ''}`
      : `Show on every ${row}`;
    inFlight.current++;
    void applyOps(entryRuleOps(owner, node, key, next), words).then((r) => {
      inFlight.current--;
      if (!r) typed.current = null;
    });
  };
  const current = rule && rule !== 'other' ? rule : null;
  const waiting = pending && current && pending.field === current.field ? pending : null;
  const test = waiting?.test ?? current?.test;
  const compared = test === 'eq' || test === 'ne';
  const sample = sampleId && Object.hasOwn(collection.entries, sampleId) ? collection.entries[sampleId] : undefined;
  const rows = owner.kind === 'template' && list ? rowListOf(state, owner.id, node.id) : null;
  // What the entry shown has in a field (its first row's, for a row's cell), to start a comparison from: the value
  // that shows the part on the entry on the page, written as the website compares it.
  const sampleValue = (f: string): ConditionValue | undefined => {
    if (!sample) return undefined;
    const ctx = entryContext(state, collection, sample);
    const raw = rows
      ? ((v) => (Array.isArray(v) && v.length ? (v[0] as Record<string, unknown>)[f] : undefined))(entryFieldValue(ctx, rows.field, 'raw'))
      : entryFieldValue(ctx, f, 'raw');
    const input = inputOf(f);
    if (!input) return undefined;
    if (input.kind === 'text') return typeof raw === 'string' && raw.trim() ? raw : undefined;
    if (input.kind === 'number') return typeof raw === 'number' ? raw : undefined;
    if (input.kind === 'boolean') return typeof raw === 'boolean' ? raw : undefined;
    return typeof raw === 'string' && input.options.some((o) => o.value === raw) ? raw : undefined;
  };
  // One field chosen tests whether it has a value (#6854): a simple check is one choice; its test and value follow.
  const chooseField = (f: string) => {
    setPending(null);
    setProblem(null);
    if (!f) return save(null);
    if (current?.field === f) return;
    save({ field: f, test: 'set' });
  };
  const pickTest = (next: EntryTest) => {
    if (!current || next === test) return;
    setPending(null);
    setProblem(null);
    if (next === 'set' || next === 'unset') return next === current.test ? undefined : save({ field: current.field, test: next });
    const schema = schemaOf(current.field);
    const kept = typed.current?.field === current.field ? typed.current.value : current.value;
    const kind = inputOf(current.field)?.kind;
    // Text and numbers start from the entry's own value, else wait for one; a choice or a yes/no starts from its first.
    const value =
      (current.test === 'eq' || current.test === 'ne') && kept !== undefined
        ? kept
        : (sampleValue(current.field) ?? (kind === 'text' || kind === 'number' || !schema ? undefined : startValue(schema)));
    if (value === undefined) return setPending({ field: current.field, test: next });
    save({ field: current.field, test: next, value });
  };
  const setValue = (value: ConditionValue) => {
    if (!current || !test || (test !== 'eq' && test !== 'ne')) return;
    // An empty value is no value to compare with: the field goes back to the one saved.
    if (typeof value === 'string' && !value.trim()) return;
    setPending(null);
    save({ field: current.field, test, value });
  };
  const id = `entry-when-${node.id}`;
  const headId = `entry-rule-head-${node.id}`;
  const valueId = `entry-when-value-${node.id}`;
  const hintId = `${valueId}-hint`;
  const listId = `${valueId}-known`;
  const problemId = `${valueId}-problem`;
  const input = current ? inputOf(current.field) : null;
  const schema = current ? schemaOf(current.field) : undefined;
  const name = current ? nameOf(current.field) : '';
  const terms = (f: string) => f === 'categories' || (f.startsWith('terms.') && !f.endsWith('.links'));
  // How the value is written, said under it whichever way it is tested: a comparison is exact, a grouping's names all
  // of them, in order.
  const example = (f: string) => {
    const t = collection.settings.taxonomies?.[f === 'categories' ? 'categories' : f.slice(6)];
    const labels = Object.values(t?.terms ?? {})
      .map((term) => term?.label)
      .filter((l): l is string => typeof l === 'string' && !!l.trim());
    return labels.length >= 2 ? `${labels[0]}, ${labels[1]}` : 'Craft, News';
  };
  const hint =
    !compared || !input || !current
      ? undefined
      : !list && isEntryDateField(collection, current.field)
        ? timedField(collection, current.field)
          ? 'A date is compared as written: YYYY-MM-DD, or YYYY-MM-DDTHH:MM with its time.'
          : 'A date is compared as written: YYYY-MM-DD.'
        : !list && terms(current.field)
          ? `Write all of ${withArticle(entryNounLower(collection))}’s ${name} in order, with a comma and a space between them: “${example(current.field)}”.`
          : input.kind === 'text' && !list && current.field.startsWith('author.')
            ? // An entry can credit several authors: the author's fields read the first.
              `The first author’s whole ${name.replace(/^author’s /, '')} is compared, capitals included.`
            : input.kind === 'text'
              ? `The whole ${name} is compared, capitals included.`
              : undefined;
  // A grouping's value lists every term in order, and a long saved value is read whole: the value takes its own line.
  const wide =
    compared && !!current && ((!list && !!terms(current.field)) || (typeof current.value === 'string' && current.value.length > 18));
  const known = compared && input?.kind === 'text' && current ? knownValues(state, reader, current.field, rows?.field ?? null) : [];
  const groups = ruleFieldGroups(reader, current?.field);
  const gone = !!current && !schemaOf(current.field);
  const yesNo = !!current && schemaOf(current.field)?.type === 'boolean';
  // What the rule means for the entry on the page, as the website decides it.
  const layout = owner.kind === 'template' && template && sample ? owner.id : null;
  const varies = !!layout && partVaries(state, layout, node.id);
  const here = layout && sample ? partVisibility(state, layout, node.id, sample) : null;
  // A condition set by hand in both slots; the nearest part it is inside with a rule of its own, for a part with none.
  const byHandBoth = node.when !== undefined && node.unless !== undefined;
  const decider = !rule ? here?.ruled?.at(-1) : undefined;
  // A value as the rule's own controls say it: a choice's label, on or off.
  const format = (f: string) => (v: string | number | boolean) =>
    key === '$entry' || Object.hasOwn(fields, f) ? shownLiteral(v, sourceOf(f)) : shownLiteral(v, undefined);
  // A list of posts inside a container counts as shown when the rest of it is hidden: said only where there is one.
  const holdsLoop = (() => {
    if (node.kind !== 'element') return false;
    let tree;
    try {
      tree = getTree(state, owner);
    } catch {
      return false;
    }
    const stack = [...node.children];
    for (let i = 0; i < stack.length && i < 2000; i++) {
      const n = Object.hasOwn(tree.nodes, stack[i]) ? tree.nodes[stack[i]] : undefined;
      if (!n) continue;
      if (isCollectionLoop(n)) return true;
      if (n.kind === 'element') stack.push(...n.children);
    }
    return false;
  })();
  const outcome =
    layout && sample && here && varies
      ? ruleOutcome({
          state,
          collectionId: layout,
          node,
          sample,
          here,
          format,
          cell: nameOf,
          compared: !!current && (current.test === 'eq' || current.test === 'ne'),
          previous: previous.current.before,
          rows: rows ? { field: rows.field, item: rows.item } : null
        })
      : null;
  // What screen readers hear when the result changes: kept outside the section, so it is there while the section is
  // closed too, and said once (the box itself is no live region).
  const spoken = layout
    ? outcome
      ? [
          `${outcome.status}.`,
          ...(outcome.rows?.listed.map((r) => `${r.shown ? 'Shown' : 'Hidden'} for ${r.title}.`) ?? []),
          ...outcome.why,
          outcome.counted
        ].join(' ')
      : `Shown on every ${entryNounLower(collection)}.`
    : '';
  // Said when it changes for the part already selected (its rule, or the entry the layout is shown with), never on
  // selecting a part, whose section is read as the author moves through it.
  const [announce, setAnnounce] = useState('');
  const heard = useRef({ node: node.id, spoken });
  useEffect(() => {
    const was = heard.current;
    heard.current = { node: node.id, spoken };
    if (was.node !== node.id) setAnnounce('');
    else if (was.spoken !== spoken) setAnnounce(spoken);
  }, [node.id, spoken]);
  return (
    <>
      <Section
        title={`Which ${many} show it`}
        keepMounted
        id="entry-rule"
        headId={headId}
        level={4}
        closedScope={varies && here ? (here.shown ? 'Shown here' : 'Hidden here') : undefined}
      >
        {note}
        {/* One statement, named as one: Show when, the field, its test and the value (WCAG H71/ARIA17). */}
        <div className="insp-rule" role="group" aria-label="Rule" data-testid="entry-rule">
          <Field
            label="Show when"
            controlId={id}
            hint={
              rule === 'other'
                ? `Choosing a field replaces ${byHandBoth ? 'both conditions' : 'the condition'} set by hand.`
                : decider
                  ? `It is inside “${nodeLabel(state, owner, decider)}”, so it shows only where that does.`
                  : undefined
            }
            error={
              gone && current
                ? `This tests “${customFieldName(current.field) ?? current.field}”, which ${list ? `a ${row}` : `the ${collection.settings.name} collection`} no longer has. Choose another field, or show it always.`
                : undefined
            }
          >
            <select
              id={id}
              className="select"
              value={rule === 'other' ? 'other' : (current?.field ?? '')}
              data-testid="entry-field-when"
              onChange={(e) => chooseField(e.target.value)}
            >
              <option value="">{list ? `Always, in every ${row}` : `Always, on every ${row}`}</option>
              {rule === 'other' && (
                <option value="other" disabled>
                  {byHandBoth ? 'Under conditions set by hand' : 'Under a condition set by hand'}
                </option>
              )}
              {gone && current && <option value={current.field}>Missing field “{customFieldName(current.field) ?? current.field}”</option>}
              {groups.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.fields.map((f) => (
                    <option key={f} value={f}>
                      {fields[f].label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
          {current && !gone && test && (
            <div className={`insp-rule-test${wide ? ' wide' : ''}`}>
              <select
                className="select"
                aria-label={`Test for ${name}`}
                data-testid="entry-field-when-test"
                value={test}
                onChange={(e) => pickTest(e.target.value as EntryTest)}
              >
                <option value="set">{testWords(name, 'set', yesNo)}</option>
                <option value="unset">{testWords(name, 'unset', yesNo)}</option>
                {(input || compared) && <option value="eq">{testWords(name, 'eq')}</option>}
                {(input || compared) && <option value="ne">{testWords(name, 'ne')}</option>}
              </select>
              {compared &&
                (input && schema ? (
                  <ConditionValueInput
                    key={`${node.id}:${current.field}:${test}:${waiting ? 'waiting' : 'saved'}`}
                    id={valueId}
                    describedBy={[problem ? problemId : '', hint || waiting ? hintId : ''].filter(Boolean).join(' ') || undefined}
                    list={known.length ? listId : undefined}
                    source={sourceOf(current.field)!}
                    value={waiting ? undefined : current.value}
                    label={`${sentence(name)} to compare`}
                    testId="entry-field-when-value"
                    check={(v) =>
                      v.trim()
                        ? null
                        : {
                            message: `Type the ${name} to compare with${
                              !waiting && current.value !== undefined
                                ? `: the rule still uses ${format(current.field)(current.value)} until then`
                                : ''
                            }. To drop the rule, choose “Always, ${list ? 'in' : 'on'} every ${row}”.`
                          }
                    }
                    onProblem={setProblem}
                    invalid={!!problem}
                    onChange={setValue}
                  />
                ) : (
                  <span className="faint">{JSON.stringify(current.value)}</span>
                ))}
            </div>
          )}
          {problem && (
            <p className="field-error" role="alert" id={problemId}>
              {problem.message}
            </p>
          )}
          {(hint || waiting) && (
            <p className="field-hint" id={hintId} data-testid={waiting ? 'entry-rule-waiting' : undefined}>
              {waiting && current
                ? `Type the ${name} to compare with. Until then it shows where ${withArticle(row)}’s ${name} ${testWords(name, current.test, yesNo)}.`
                : null}
              {waiting && hint ? ' ' : null}
              {hint}
            </p>
          )}
          {known.length > 0 && (
            <datalist id={listId}>
              {known.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          )}
        </div>
        {outcome && (
          <RuleBox
            outcome={outcome}
            noun={entryNounLower(collection)}
            collectionId={layout!}

            onShow={(entryId) => setState({ templateMode: { ...template!, entryId } })}
          />
        )}
        {collapse && node.kind === 'element' && (
          <SwitchRow
            id={`entry-field-collapse-${node.id}`}
            checked={!!node.collapseEmpty}
            label={rule ? 'Also hide when empty' : 'Hide when empty'}
            hint={`Leaves out its spacing and background too, where everything inside is hidden.${holdsLoop ? ` A list of ${owner.kind === 'template' ? pluralNoun(entryNounLower(collection)) : 'entries'} inside counts as shown.` : ''}`}
            onChange={(v) => setCollapse(owner, node, v)}
          />
        )}
      </Section>
      {layout && (
        <div role="status" className="sr-only" data-testid="entry-rule-status">
          {announce}
        </div>
      )}
    </>
  );
}

/** A row of a list's rows as the result lists it: its title, its tested cell, and the part that hides it there. */
interface RowWords {
  title: string;
  cell?: string;
  by?: string;
  shown: boolean;
}

/** What a part's rule means for the entry the layout is shown with, worked out once for the box and the status region. */
interface RuleOutcome {
  shown: boolean;
  /** The state in a few words: "Hidden on this post", "Shown in 1 of this post’s 2 workshops". */
  status: string;
  /** Why, a sentence each, the part's own reason first. */
  why: string[];
  /** For a part in a list's rows: each row it lists, in order, and how many there are. */
  rows?: { listed: RowWords[]; more: RowWords[]; item: string };
  counted: string;
  /** An entry that gives the other answer, to test it on. */
  go?: EntryDoc;
  /** The part it is inside, when that decides it here. */
  outer?: { id: string; label: string };
  /** A comparison, whose reason is a line longer one way than the other: its box keeps its height. */
  steady: boolean;
}

/**
 * What a part's rule means for the entry the layout is shown with (#6854): shown or hidden there and why, in that entry's
 * own values (with the part it is inside, when that hides it too or decides it), in which of its rows for a part of a
 * list's rows, how many entries show it, and an entry that gives the other answer to test it on. Every sentence says
 * "this post" for the entry, so "it" is always the part. Null for a part every entry shows.
 */
function ruleOutcome({
  state,
  collectionId,
  node,
  sample,
  here,
  format,
  cell,
  compared,
  previous,
  rows
}: {
  state: ProjectState;
  collectionId: string;
  node: GraphNode;
  sample: EntryDoc;
  here: PartVisibility;
  format: (field: string) => (v: string | number | boolean) => string;
  cell: (field: string) => string;
  compared: boolean;
  previous: string | null;
  rows: { field: string; item: string } | null;
}): RuleOutcome {
  const collection = state.collections[collectionId];
  const noun = entryNounLower(collection);
  const posts = pluralNoun(noun);
  const count = partCount(state, collectionId, node.id) ?? { shown: 0, of: 0 };
  const owner: OwnerRef = { kind: 'template', id: collectionId };
  let tree: ReturnType<typeof getTree> | null = null;
  try {
    tree = getTree(state, owner);
  } catch {
    tree = null;
  }
  const label = (id: string) => nodeLabel(state, owner, id);
  const ruleOf = (id: string) => (tree && Object.hasOwn(tree.nodes, id) ? readEntryRule(tree.nodes[id], '$entry') : null);
  const ofThis = (s: string) => s.replace(/^its /, `this ${noun}’s `).replace(/^it /, `this ${noun} `);
  const asked = (r: EntryRule) => (r.value !== undefined ? format(r.field)(r.value) : undefined);
  const actual = (r: EntryRule) => entryValueWords(state, collection, sample, r.field, format(r.field));
  const failed = (r: EntryRule) => ofThis(hiddenBecause(collection, r, asked(r), actual(r)));
  // Shown for having a list field's rows: how many it has says more than that it has some.
  const passed = (r: EntryRule) => {
    const listOf = r.test === 'set' ? entryListField(collection, r.field) : undefined;
    const value = listOf ? entryFieldValue(entryContext(state, collection, sample), r.field, 'raw') : undefined;
    if (listOf && Array.isArray(value) && value.length) {
      const item = (listOf.itemLabel || 'item').toLowerCase();
      return `this ${noun} has ${value.length} ${value.length === 1 ? item : pluralNoun(item)}`;
    }
    return ofThis(shownBecause(collection, r, actual(r), asked(r)));
  };
  const reason = here.reason;
  const mine = !reason || reason.nodeId === node.id;
  const handWritten = readEntryRule(node, '$entry') === 'other';
  // Whether this post passes one rule, as the website decides it (conditionHolds).
  const ctx = entryContext(state, collection, sample);
  const holdsHere = (r: EntryRule) => {
    const raw = entryFieldValue(ctx, r.field, 'raw');
    const present = entryFieldPresent(ctx, r.field, raw);
    return r.test === 'set' ? present : r.test === 'unset' ? !present : r.test === 'eq' ? raw === r.value : raw !== r.value;
  };
  // A condition set by hand, said in this post's values when its "when" and "unless" each read as a rule of their own.
  const handWords = (shown: boolean): string | null => {
    if (!handWritten) return null;
    const rules = (['when', 'unless'] as const)
      .filter((k) => node[k] !== undefined)
      .map((k) =>
        readEntryRule(
          { ...node, when: k === 'when' ? node.when : undefined, unless: k === 'unless' ? node.unless : undefined } as GraphNode,
          '$entry'
        )
      );
    if (!rules.length || rules.some((r) => !r || r === 'other')) return null;
    const said = shown ? (rules as EntryRule[]).map(passed) : (rules as EntryRule[]).filter((r) => !holdsHere(r)).map(failed);
    if (!said.length) return null;
    const rest = said.slice(1).map((w) => w.replace(`this ${noun}’s `, 'its ').replace(`this ${noun} `, ''));
    return `${sentence([said[0], ...rest].join(', and '))}.`;
  };
  const why: string[] = [];
  const own = here.own;
  // Its own rule, said first when a part it is inside hides it: failing too (showing that part alone would not show
  // it), or passing (that part alone hides it).
  if (!mine && own) why.push(`${sentence(own.holds ? passed(own.rule) : failed(own.rule))}.`);
  const also = !mine && own && !own.holds ? 'also ' : '';
  const inside = (because: string) => `It is ${also}inside “${label(reason!.nodeId)}”, hidden here because ${because}.`;
  if (reason?.kind === 'rule') why.push(mine ? `${sentence(failed(reason.rule))}.` : inside(failed(reason.rule)));
  else if (reason?.kind === 'other')
    why.push(mine ? (handWords(false) ?? 'A condition set by hand hides it here.') : inside('a condition set by hand hides it'));
  else if (reason?.kind === 'empty')
    why.push(
      mine
        ? own?.holds
          ? `${sentence(passed(own.rule))}, but everything inside it is hidden here.`
          : 'Everything inside it is hidden here.'
        : inside('everything inside it is hidden')
    );
  else if (reason?.kind === 'rows') {
    const listOf = entryListField(collection, reason.field);
    const none = `this ${noun} has no ${listOf ? pluralNoun((listOf.itemLabel || 'item').toLowerCase()) : (customFieldName(reason.field) ?? reason.field)}`;
    why.push(mine ? `${sentence(none)}.` : inside(none));
  } else {
    const ownSaid = !here.rows && (!!own || handWritten);
    if (!here.rows && own) why.push(`${sentence(passed(own.rule))}.`);
    else if (!here.rows && handWritten) why.push(handWords(true) ?? 'A condition set by hand shows it here.');
    // Each part it is inside with a rule of its own decides where it shows too: said with that part's own reason, as
    // this one's is (the two nearest, among them the one "Select" goes to; a third is rare enough to find by selecting).
    const ruled = here.ruled ?? [];
    ruled.slice(-2).forEach((id, i) => {
      const r = ruleOf(id);
      const lead = `It is ${ownSaid || i > 0 ? 'also ' : ''}inside “${label(id)}”`;
      why.push(
        r === 'other'
          ? `${lead}, which a condition set by hand shows here.`
          : r
            ? `${lead}, shown here because ${passed(r)}.`
            : `${lead}, which this ${noun} shows.`
      );
    });
    if (!ruled.length && here.outer && here.shown && !here.rows)
      why.push(`It is ${ownSaid ? 'also ' : ''}inside “${label(here.outer)}”, which this ${noun} shows.`);
  }
  // In which of the entry's rows: each row, whether it shows it, and its value in the cell the rule tests.
  const inRows = !reason && here.rows && rows ? here.rows : null;
  const item = rows?.item ?? 'item';
  const items = (n: number) => (n === 1 ? item : pluralNoun(item));
  const across = (n: number) =>
    n === 1 ? `this ${noun}’s only ${item}` : n === 2 ? `both of this ${noun}’s ${items(2)}` : `all ${n} of this ${noun}’s ${items(n)}`;
  const status = inRows
    ? inRows.shown === inRows.of
      ? `Shown in ${across(inRows.of)}`
      : inRows.shown === 0
        ? `Hidden in ${across(inRows.of)}`
        : `Shown in ${inRows.shown} of this ${noun}’s ${inRows.of} ${items(inRows.of)}`
    : here.shown
      ? `Shown on this ${noun}`
      : `Hidden on this ${noun}`;
  // A row's tested cell, judged present as the rule judged it.
  const cellWords = (v: unknown): string | undefined => {
    const tested = inRows?.rule;
    if (!tested) return undefined;
    const name = cell(tested.field);
    if (tested.test === 'set' || tested.test === 'unset') return entryValuePresent(v) ? `Has ${withField(name)}` : `No ${name}`;
    const words = typeof v === 'boolean' || typeof v === 'number' || (typeof v === 'string' && v.trim()) ? format(tested.field)(v) : '';
    return words ? `${sentence(name)} ${isAre(name)} ${words}` : `No ${name}`;
  };
  // A row where a part between the list and this one hides it, whatever this one's own cell says: that part and why.
  const byWords = (by: NonNullable<PartRow['by']>): string => {
    const r = by.rule;
    const lead = `Inside “${label(by.nodeId)}”, hidden`;
    if (!r) return `${lead} by a condition set by hand`;
    const name = cell(r.field);
    const v = by.value;
    const words = typeof v === 'boolean' || typeof v === 'number' || (typeof v === 'string' && v.trim()) ? format(r.field)(v) : '';
    const asked = r.value !== undefined ? format(r.field)(r.value) : '';
    const because =
      r.test === 'set'
        ? `this ${item} has no ${name}`
        : r.test === 'unset'
          ? `this ${item} has ${withField(name)}`
          : r.test === 'eq'
            ? words
              ? `this ${item}’s ${name} ${isAre(name)} ${words}, not ${asked}`
              : `this ${item} has no ${name}`
            : `this ${item}’s ${name} ${isAre(name)} ${asked}`;
    return `${lead} because ${because}`;
  };
  let rowList: RuleOutcome['rows'];
  if (inRows) {
    const all = inRows.rows.map((r, i) => ({ ...r, i }));
    // A long list shows three, in their own order: every row of the rarer answer when they fit beside one of the other
    // (which rows show it, at a glance), else the first row each way and the next in order.
    const keep = new Set<number>();
    if (all.length <= 4) all.forEach((r) => keep.add(r.i));
    else {
      const shownRows = all.filter((r) => r.shown);
      const hiddenRows = all.filter((r) => !r.shown);
      const [rare, common] = shownRows.length <= hiddenRows.length ? [shownRows, hiddenRows] : [hiddenRows, shownRows];
      if (rare.length && rare.length <= 2) {
        rare.forEach((r) => keep.add(r.i));
        if (common[0]) keep.add(common[0].i);
      } else {
        if (shownRows[0]) keep.add(shownRows[0].i);
        if (hiddenRows[0]) keep.add(hiddenRows[0].i);
      }
      for (const r of all) if (keep.size < 3) keep.add(r.i);
    }
    const said = (r: (typeof all)[number]): RowWords => ({
      title: r.title || `${sentence(item)} ${r.i + 1}`,
      ...((c) => (c ? { cell: c } : {}))(cellWords(r.value)),
      ...(r.by && !r.shown ? { by: byWords(r.by) } : {}),
      shown: r.shown
    });
    rowList = {
      listed: all.filter((r) => keep.has(r.i)).map(said),
      more: all.filter((r) => !keep.has(r.i)).map(said),
      item
    };
  }
  // A part of a list's rows is counted in posts with a row that shows it, whatever this post has.
  const counted = rows
    ? count.shown === 0
      ? `None of the ${count.of} ${posts} has ${withArticle(item)} that shows it.`
      : count.shown === count.of
        ? `${count.of === 1 ? `Its 1 ${noun} has` : `All ${count.of} ${posts} have`} ${withArticle(item)} that shows it.`
        : `${count.shown} of the ${count.of} ${posts} ${count.shown === 1 ? 'has' : 'have'} ${withArticle(item)} that shows it.`
    : count.shown === 0
      ? `None of the ${count.of} ${count.of === 1 ? noun : posts} shows it.`
      : count.shown === count.of
        ? count.of === 1
          ? `Its 1 ${noun} shows it.`
          : `All ${count.of} ${posts} show it.`
        : `${count.shown} of the ${count.of} ${posts} ${count.shown === 1 ? 'shows' : 'show'} it.`;
  // An entry to test it on that gives the other answer: for a part of a list's rows, one whose rows give it (the row
  // rule at work) before one that never reaches them; the one shown before, before the first.
  const offered = sampleEntries(state, collectionId).filter((e) => e.id !== sample.id);
  const seen = new Map(offered.map((e) => [e.id, partVisibility(state, collectionId, node.id, e)]));
  const other = (e: EntryDoc) => seen.get(e.id)?.shown === !here.shown;
  const viaRows = (e: EntryDoc) => other(e) && !seen.get(e.id)?.reason && !!seen.get(e.id)?.rows?.of;
  const go =
    (rows ? (offered.find((e) => e.id === previous && viaRows(e)) ?? offered.find(viaRows)) : undefined) ??
    offered.find((e) => e.id === previous && other(e)) ??
    offered.find(other);
  // The part it is inside that decides it here, to select: the one that hides it; else the nearest with a rule of its
  // own, one that hides it in a row, or the outermost that only some posts show.
  const outerId =
    !mine && reason
      ? reason.nodeId
      : !reason
        ? (inRows?.rows.find((r) => r.by && !r.shown)?.by?.nodeId ??
          here.ruled?.at(-1) ??
          (here.shown && !inRows ? here.outer : undefined) ??
          null)
        : null;
  return {
    shown: here.shown,
    status,
    why,
    ...(rowList ? { rows: rowList } : {}),
    counted,
    ...(go ? { go } : {}),
    ...(outerId ? { outer: { id: outerId, label: label(outerId) } } : {}),
    steady: compared && !rows
  };
}

/** The result box under a part's rule (ruleOutcome): its state, why, its rows, the count, and the ways to test it. */
function RuleBox({
  outcome,
  noun,
  collectionId,
  onShow
}: {
  outcome: RuleOutcome;
  noun: string;
  collectionId: string;
  onShow: (entryId: string) => void;
}) {
  const { shown, status, why, rows, counted, go, outer, steady } = outcome;
  const list = (items: RowWords[]) => (
    <ul className="insp-rule-rows">
      {items.map((r, i) => (
        <li key={i} className={r.shown ? 'shown' : 'hidden'}>
          {r.shown ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
          <span className="insp-rule-row">
            <span className="sr-only">{r.shown ? 'Shows it: ' : 'Hides it: '}</span>
            <span className="insp-rule-row-title">{r.title}</span>
            {r.cell && <span className="insp-rule-row-cell">{r.cell}</span>}
            {r.by && <span className="insp-rule-row-cell">{r.by}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
  const reasons = why.length > 0 && (
    <span className="insp-rule-why">
      {why.map((w) => (
        <span key={w}>{w}</span>
      ))}
    </span>
  );
  // The rest of a long list, folded: how many, and how many of them show it.
  const more = rows?.more.length ? rows.more : null;
  const moreShown = more?.filter((r) => r.shown).length ?? 0;
  const moreSummary = more
    ? `${more.length} more ${more.length === 1 ? rows!.item : pluralNoun(rows!.item)}, ${
        moreShown === 0
          ? more.length === 1
            ? 'which hides it'
            : 'none of them shows it'
          : moreShown === more.length
            ? more.length === 1
              ? 'which shows it'
              : 'all of them show it'
            : `${moreShown} of them ${moreShown === 1 ? 'shows' : 'show'} it`
      }`
    : '';
  return (
    <div className={`insp-rule-result ${shown ? 'shown' : 'hidden'}${steady && go ? ' steady' : ''}`} data-testid="entry-rule-result">
      <div className="insp-rule-status">
        <strong className="insp-rule-state">
          {shown ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
          {status}
        </strong>
        {/* A part of a list's rows: the rows answer "which?" under the state, then why they are reached at all. */}
        {!rows && reasons}
        {rows && rows.listed.length > 0 && list(rows.listed)}
        {more && (
          <Disclosure className="insp-rule-more" summary={moreSummary}>
            {list(more)}
          </Disclosure>
        )}
        {rows && reasons}
        <span className="insp-rule-count">{counted}</span>
      </div>
      {(go || outer) && (
        <div className="insp-rule-actions">
          {go && (
            <button type="button" className="btn btn-sm" data-testid="entry-rule-show" onClick={() => onShow(go.id)}>
              {shown ? `Show a ${noun} without it` : `Show a ${noun} with it`}
            </button>
          )}
          {outer && (
            // A long name is cut to the box: said whole in a tooltip while it is cut.
            <Tooltip label={`Select “${outer.label}”`} clipped>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="entry-rule-select-outer"
                onClick={() => showLayer({ owner: { kind: 'template', id: collectionId }, instancePath: [], nodeId: outer.id })}
              >
                Select “{outer.label}”
              </button>
            </Tooltip>
          )}
        </div>
      )}
    </div>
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
