/**
 * A code component's `copyFields` (ComponentDefinition.copyFields, docs/themes.md): each a path to copy its theme
 * offers a live session's Copy Editor, a top-level property (`heading`) or a field of a list's items (`items.title`).
 * Only what a Copy Editor can hold may be named: plain text, rich text the code receives as blocks (which SoRichText
 * shows), or a picture; a field only of a list that stores its own items, never one filled from a collection, and
 * never an item's own `id`. Nor a property a list filled from a collection reads by its name to choose its entries
 * (ENTRY_QUERY_PROPS), which the copy editor never grants whatever the code shows (engine/copy-editor.ts).
 */
import type { ComponentDefinition, PropSchema } from './types';
import { ENTRY_QUERY_PROPS } from './entry-feed';

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.hasOwn(map, key) ? map[key] : undefined);

/** Why one schema is not copy a Copy Editor can hold, or null when it is. */
function copyTypeProblem(schema: PropSchema, what: string): string | null {
  if (schema.type === 'richtext')
    return schema.codeForm === 'blocks' ? null : `${what} is rich text the code receives as paragraphs, not blocks.`;
  return schema.type === 'string' || schema.type === 'image' ? null : `${what} is ${schema.type}, not text, rich text or a picture.`;
}

/** Why `path` is not one a code component with these properties may declare as copy, or null when it is. */
export function copyFieldProblem(properties: ComponentDefinition['properties'], path: string): string | null {
  const [prop, field, ...rest] = path.split('.');
  if (rest.length || !prop) return `“${path.slice(0, 80)}” names neither a property nor a field of a list’s items.`;
  const schema = own(properties, prop);
  if (!schema) return `“${prop.slice(0, 60)}” is not one of the component’s properties.`;
  if (field === undefined) {
    if (schema.type === 'list') return `“${prop}” is a list: name each field of its items as “${prop}.field”.`;
    if (
      (ENTRY_QUERY_PROPS as readonly string[]).includes(prop) &&
      Object.values(properties).some((p) => p.type === 'list' && p.feed === 'entries')
    )
      return `“${prop}” chooses the entries the component’s list shows.`;
    return copyTypeProblem(schema, `“${prop}”`);
  }
  if (schema.type !== 'list') return `“${prop}” is not a list, so it has no “${field.slice(0, 60)}” field.`;
  if (schema.feed) return `“${prop}” is filled from a collection, whose words are changed there.`;
  if (field === 'id') return `“${prop}.id” is what each item is known by, not copy.`;
  const fieldSchema = own(schema.fields, field);
  if (!fieldSchema) return `“${prop}” items have no “${field.slice(0, 60)}” field.`;
  return copyTypeProblem(fieldSchema, `The “${field}” field of “${prop}”`);
}

/** Every problem with a definition's `copyFields`, as written, before anything reads it. */
export function copyFieldsProblems(def: Pick<ComponentDefinition, 'kind' | 'properties'> & { copyFields?: unknown }): string[] {
  const fields = def.copyFields;
  if (fields === undefined) return [];
  if (def.kind !== 'code') return ['only a code component declares copyFields; a managed design marks its properties copyEditable.'];
  if (!Array.isArray(fields) || !fields.every((f) => typeof f === 'string'))
    return ['copyFields must be a list of property names and “list.field” paths.'];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const path of fields as string[]) {
    if (seen.has(path)) out.push(`copyFields names “${path.slice(0, 80)}” twice.`);
    seen.add(path);
    const problem = copyFieldProblem(def.properties, path);
    if (problem) out.push(`copyFields: ${problem}`);
  }
  return out;
}
