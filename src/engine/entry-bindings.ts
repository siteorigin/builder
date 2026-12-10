/**
 * What the elements of a collection's layout read from its entries (`{ $entry }`), checked where validation reports it
 * and where a theme update asks whether its new version would break one (theme-updates.ts).
 */
import type { Collection, GraphNode, ProjectState } from '@shared/types';
import { conditionRef, isBindingRef, isComparison, isEntryBinding } from '@shared/types';
import { ENTRY_CONTENT_FIELDS, entryChoiceProblem, entryComparisonProblem, entryFieldSchema, isEntryDateField } from '@shared/entry-fields';
import { galleryFitProblem } from '@shared/gallery-field';
import { entryListField, isListMap, listBindingProblem, mappedListProp, storedListMap } from '@shared/entry-list-binding';
import { acceptedTypes, bindingProblem, bindingSlots } from './schema';

/** A plain binding names exactly one property, item field or UI state variable; anything else in it would be silently ignored. */
export const plainBinding = (v: unknown) => {
  if (!isBindingRef(v)) return false;
  const r = v as Record<string, unknown>;
  const keys = Object.keys(v);
  // `{ $item }`, `{ $prop }`, or `{ $prop, field }` for one field of an object property.
  if (keys.length === 2 && typeof r.$prop === 'string' && typeof r.field === 'string') return true;
  return keys.length === 1 && typeof r[keys[0]] === 'string';
};

/**
 * What is wrong with the entry fields one element of a collection's layout reads: each a message that follows the
 * element's name, with the place that reads it (`field:prop`). A field the collection does not have, of a type the
 * place cannot show, or compared with a value of another type.
 */
export function entryBindingProblems(
  state: ProjectState,
  collection: Collection,
  n: GraphNode
): Array<{ place: string; message: string }> {
  const found: Array<{ place: string; message: string }> = [];
  for (const slot of bindingSlots(n)) {
    const out = { push: (message: string) => found.push({ place: `${slot.field}:${slot.prop ?? ''}`, message }) };
    const condition = slot.field === 'when' || slot.field === 'unless';
    const b = condition ? conditionRef(slot.value) : isBindingRef(slot.value) ? slot.value : undefined;
    if (!b || !isEntryBinding(b)) continue;
    // What a repeat repeats of the entry (its list field's rows) is checked with it (see ./collection-sources).
    if (slot.field === 'list' && n.kind === 'repeat') continue;
    // A placed section's list showing a list field's rows also names the cell filling each item field.
    const rows = slot.field === 'prop' && n.kind === 'instance' ? entryListField(collection, b.$entry) : undefined;
    const mapped = !condition && Object.hasOwn(b, 'fields');
    if (mapped && !rows) {
      out.push(
        `names the cells that fill its ${slot.field === 'prop' ? `"${slot.prop}"` : slot.field} from "${String(b.$entry).slice(0, 60)}", which is no list field: only a list showing a list field's rows names them.`
      );
      continue;
    }
    // `{ $entry, fields }` and nothing else, its map judged with the rest of the binding below.
    if (condition ? !conditionShapeValid(slot.value) : mapped ? Object.keys(b).length !== 2 : !plainBinding(b)) {
      out.push(
        `reads the entry field "${String(b.$entry).slice(0, 60)}" together with something else as its ${slot.field}; read one of them.`
      );
      continue;
    }
    const schema = entryFieldSchema(collection, b.$entry);
    if (!schema) {
      out.push(`shows "${String(b.$entry).slice(0, 60)}", which entries of ${collection.settings.name} do not have.`);
      continue;
    }
    // A choice field without its options is reported with the collection's settings; nothing more is read from it.
    if (schema.type === 'enum' && !Array.isArray((schema as { options?: unknown }).options)) continue;
    if (!ENTRY_CONTENT_FIELDS.has(slot.field)) {
      out.push(
        `takes its ${slot.field === 'variant' ? 'variant' : slot.field} from "${schema.label}"; that is the layout's own, the same for every entry. Only content can show an entry's field.`
      );
      continue;
    }
    if (slot.field === 'datetime' && !isEntryDateField(collection, b.$entry)) {
      out.push(`states "${schema.label}" as its date, which is not a date.`);
      continue;
    }
    const nested = slot.field === 'prop' && n.kind === 'instance' ? state.components[n.definitionId]?.properties : undefined;
    if (slot.field === 'prop' && !(nested && slot.prop !== undefined && Object.hasOwn(nested, slot.prop))) {
      out.push(`shows "${schema.label}" in "${slot.prop}", which the placed component does not have.`);
      continue;
    }
    const ok = acceptedTypes(n, slot.field, nested?.[slot.prop!]);
    if (ok && !ok.includes(schema.type)) {
      out.push(
        `shows "${schema.label}" (${schema.type === 'string' ? 'text' : schema.type}) as its ${slot.field === 'prop' ? `"${slot.prop}"` : slot.field}, which needs ${ok.map((t) => (t === 'string' ? 'text' : t)).join(' or ')}.`
      );
      continue;
    }
    const choice = slot.field === 'prop' ? entryChoiceProblem(schema, nested?.[slot.prop!]) : null;
    if (choice) {
      out.push(`shows "${schema.label}" in "${slot.prop}", but it ${choice}`);
      continue;
    }
    // A list field's rows fill a list through its map, and a gallery's photos a list of pictures (see
    // shared/entry-list-binding.ts and shared/gallery-field.ts), not one a collection fills.
    const map = rows ? storedListMap(rows, nested?.[slot.prop!], b) : undefined;
    const fit =
      slot.field === 'prop' && schema.type === 'list'
        ? rows
          ? listBindingProblem(rows, nested?.[slot.prop!], map)
          : galleryFitProblem(schema, nested?.[slot.prop!])
        : null;
    if (fit) {
      out.push(`shows "${schema.label}" in "${slot.prop}", but ${fit}`);
      continue;
    }
    if (
      slot.field === 'prop' &&
      schema.type === 'list' &&
      n.kind === 'instance' &&
      n.listSources &&
      Object.hasOwn(n.listSources, slot.prop!)
    ) {
      out.push(`shows "${schema.label}" in "${slot.prop}", which also shows entries of a collection.`);
      continue;
    }
    const comparison = condition && isComparison(slot.value) ? slot.value : undefined;
    const compared = comparison ? entryComparisonProblem(collection, b.$entry) : null;
    if (compared) {
      out.push(`compares ${compared}`);
      continue;
    }
    const problem = bindingProblem(
      state,
      { node: n, field: slot.field, prop: slot.prop, comparison },
      rows && isListMap(map) ? mappedListProp(rows, nested?.[slot.prop!], map) : schema
    );
    if (problem) out.push(problem);
  }
  return found;
}

/** A condition is a plain binding (or UI state), or one (`ref`) compared with one string, number or yes/no value. */
export function conditionShapeValid(v: unknown): boolean {
  if (plainBinding(v)) return true;
  if (!isComparison(v) || !plainBinding(v.ref)) return false;
  const keys = Object.keys(v);
  const value = 'eq' in v ? v.eq : v.ne;
  return (
    keys.length === 2 && (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
  );
}
