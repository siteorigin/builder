/**
 * A design's default table (#3452): what every placement without a table of its own shows, edited in Component Studio
 * with the placement's table editor. Each step goes to the default by row and column ID (`component.setPropDefault`
 * with `tableEdit`), so a step taken right after typing in a cell never puts back what the cell held before.
 */
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition } from '@shared/types';
import type { TableEdit } from '@engine/table';
import { checkPropName } from '@engine/schema';

/** One step of the table editor's on a design's default table. */
export function tableDefaultOp(definitionId: string, prop: string, edit: TableEdit): EditOperation {
  return { type: 'component.setPropDefault', definitionId, prop, tableEdit: edit } as EditOperation;
}

/**
 * The undo step a table step joins: typing in one cell (or one column's name) joins that cell's last edit; adding,
 * removing and moving rows or columns are each their own step.
 */
export function tableDefaultKey(definitionId: string, prop: string, edit: TableEdit): string | undefined {
  const at = `${definitionId}:default:${prop}`;
  return edit.action === 'setCell'
    ? `${at}:${edit.rowId}:${edit.columnId}`
    : edit.action === 'renameColumn'
      ? `${at}:column:${edit.columnId}`
      : undefined;
}

/** The table schema's own marks an author switches in Component Studio and the code component's property editor. */
export type TableMark = 'sampleDefault' | 'published';

/**
 * The schema change that switches a table property's mark on or off (true when on, left out when off), or null when
 * the property is gone, is not a table, or already is as asked.
 */
export function tableMarkOp(def: ComponentDefinition, prop: string, mark: TableMark, on: boolean): EditOperation | null {
  const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  if (schema?.type !== 'table' || (schema[mark] === true) === on) return null;
  const next: Record<string, unknown> = { ...schema };
  if (on) next[mark] = true;
  else delete next[mark];
  return { type: 'component.setPropSchema', definitionId: def.id, prop, schema: next };
}

/** A copyable start for a code component that shows a table property in full with the site runtime's Table. */
export function tableSnippet(prop: string): string {
  // A name the property cannot have yet (one being typed, a reserved word, the import's own) gives the generic one.
  const name = usableName(prop) ? prop : 'table';
  return `<script>\n  import Table from '../runtime/Table.svelte';\n\n  let { ${name} } = $props();\n</script>\n\n<Table table={${name}} />\n`;
}

/** Whether a property name can be the snippet's prop: one the schema accepts, and never the Table import's name. */
function usableName(prop: string): boolean {
  if (prop === 'Table' || prop === 'prototype') return false;
  try {
    checkPropName(prop);
    return true;
  } catch {
    return false;
  }
}
