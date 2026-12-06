import type { CopyOnlyGrant, ProjectSnapshot } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { isBinding, type ElementRef, type InstanceNode, type ProjectState, type TableValue } from '@shared/types';
import { copyEditableField, copyEditorOperationProblem } from '@shared/live/copy-editor';
import { isSyncedCollection } from '@shared/collections';
import { shownOnceIn } from '@engine/slots';
import { tableCell } from '@engine/values';
import { TABLE_LIMITS } from '@engine/table';
import { cellSpans } from '@shared/table-cells';
import { sameValue } from '@shared/same';
import type { CodeTextTarget } from '@shared/model';

/**
 * A live session's copy editor (#1318): the host's project is read-only to it but for the words of the text on its
 * pages and the copy and pictures of the components placed there, and of their lists' items, that the host's grant
 * names. This is what its editor
 * offers and lets through to the host; the host checks every edit again, against the project as the edit would leave
 * it (engine/copy-editor.ts), and is the one that decides.
 */

type Snap = Pick<ProjectSnapshot, 'readOnly'> | null | undefined;

/** The copy editor's grant on the project shown, paused or not: null for anyone else. */
export const copyGrant = (snap: Snap): CopyOnlyGrant | null => snap?.readOnly?.copyOnly ?? null;
/** The copy editor's grant while it can edit now: null for anyone else, or while editing is paused. */
export const copyEditing = (snap: Snap): CopyOnlyGrant | null => {
  const grant = copyGrant(snap);
  return grant && !grant.paused ? grant : null;
};

const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

/** An element of a page's own, or of the shared header or footer, placed on it at the top (not inside a placed component), shown once: what a copy editor can reach. */
function pageNode(state: ProjectState, ref: Pick<ElementRef, 'owner' | 'instancePath' | 'nodeId' | 'itemPath' | 'partId' | 'slot'>) {
  if (ref.instancePath.length || ref.itemPath?.length || ref.partId !== undefined || ref.slot !== undefined) return null;
  const page =
    ref.owner.kind === 'page'
      ? own(state.pages, ref.owner.id)
      : ref.owner.kind === 'shell' && (ref.owner.id === 'header' || ref.owner.id === 'footer')
        ? state.site.shell[ref.owner.id]
        : undefined;
  const node = page ? own(page.nodes, ref.nodeId) : undefined;
  return page && node && shownOnceIn(state, page, node.id) ? node : null;
}

/** Whether a copy editor may change the words of this element: a text element of a page's own, with words written in it. */
export function copyEditableText(state: ProjectState, ref: ElementRef): boolean {
  const node = pageNode(state, ref);
  return node?.kind === 'text' && !isBinding(node.text);
}

/**
 * The properties of this placement a copy editor may change, in the design's order: those the grant names for its
 * design, on a component placed on a page, each with a value of its own or its design's default, never one that
 * comes from elsewhere. A granted table is not one: its cells and column names are changed one at a time, never the
 * whole table (copyEditableTablesOf).
 */
export function copyEditablePropsOf(state: ProjectState, grant: CopyOnlyGrant, ref: ElementRef): string[] {
  const node = pageNode(state, ref);
  if (node?.kind !== 'instance') return [];
  const def = own(state.components, node.definitionId);
  const granted = own(grant.props, node.definitionId);
  if (!def || !Array.isArray(granted)) return [];
  return Object.entries(def.properties)
    .filter(([prop, schema]) => schema.type !== 'table' && granted.includes(prop) && !isBinding(own(node.props, prop)))
    .map(([prop]) => prop);
}

/**
 * The tables of this placement whose cell text and column names a copy editor may change (#3458), in the design's
 * order: those the grant names for its design (the host names only a table it holds to, engine/copy-editor.ts
 * copyEditableLookup), each the placement's own or its design's default, never one that comes from elsewhere. Its
 * rows, columns, alignment and links stay the host's.
 */
export function copyEditableTablesOf(state: ProjectState, grant: CopyOnlyGrant, ref: ElementRef): string[] {
  const node = pageNode(state, ref);
  if (node?.kind !== 'instance') return [];
  const def = own(state.components, node.definitionId);
  const granted = own(grant.props, node.definitionId);
  if (!def || !Array.isArray(granted)) return [];
  return Object.entries(def.properties)
    .filter(([prop, schema]) => schema.type === 'table' && granted.includes(prop) && !isBinding(own(node.props, prop)))
    .map(([prop]) => prop);
}

/**
 * The lists of this placement whose items a copy editor may reword (#2191), in the design's order, each with the
 * fields of an item the grant names for its design (`list.field`): a list the placement holds itself, or shows from
 * its design, never one that comes from elsewhere, is filled from a collection or fills itself from one.
 * Its items stay as they are: none is added, removed or moved.
 */
export function copyEditableListsOf(state: ProjectState, grant: CopyOnlyGrant, ref: ElementRef): { prop: string; fields: string[] }[] {
  const node = pageNode(state, ref);
  if (node?.kind !== 'instance') return [];
  const def = own(state.components, node.definitionId);
  const granted = own(grant.props, node.definitionId);
  if (!def || !Array.isArray(granted)) return [];
  return Object.entries(def.properties).flatMap(([prop, schema]) => {
    if (schema.type !== 'list' || schema.feed || isBinding(own(node.props, prop)) || Object.hasOwn(node.listSources ?? {}, prop)) return [];
    const fields = Object.keys(schema.fields).filter((field) => granted.includes(`${prop}.${field}`));
    return fields.length ? [{ prop, fields }] : [];
  });
}

/** Whether a copy editor may reword this field of the items of this placement's list (copyEditableListsOf). */
export const copyEditableItemField = (state: ProjectState, grant: CopyOnlyGrant, ref: ElementRef, prop: string, field: string): boolean =>
  copyEditableListsOf(state, grant, ref).some((l) => l.prop === prop && l.fields.includes(field));

/**
 * Whether a copy editor may type over a code placement's marked text on the page (#2191): a property, or one field of
 * a list's item, its editor offers for that placement; never one field of an object.
 */
export function copyEditableCode(
  state: ProjectState,
  grant: CopyOnlyGrant,
  t: Pick<CodeTextTarget, 'owner' | 'nodeId' | 'prop' | 'field' | 'itemId'>
): boolean {
  const ref: ElementRef = { owner: t.owner, instancePath: [], nodeId: t.nodeId };
  if (t.field === undefined) return copyEditablePropsOf(state, grant, ref).includes(t.prop);
  return t.itemId !== undefined && copyEditableItemField(state, grant, ref, t.prop, t.field);
}

/**
 * Why a copy editor's editor does not send this batch to the host, naming the operation, or null when it goes: every
 * operation must be one the host lets a copy editor make (shared/live/copy-editor.ts), to text or a property this
 * editor offers. What the host checks against the project as the edit would leave it (a link retargeted in rich text,
 * a picture removed) is the host's to refuse. A page's search title and description, and the words and search text of
 * an entry of a collection kept in the project (not synced from elsewhere), or of a draft the batch adds (#2187).
 */
export function copyBatchProblem(
  state: ProjectState,
  grant: CopyOnlyGrant,
  operations: readonly EditOperation[]
): { message: string; operationIndex: number } | null {
  const created = new Set<string>();
  for (const [operationIndex, op] of operations.entries()) {
    const shape = copyEditorOperationProblem(op);
    if (shape) return { message: shape, operationIndex };
    if (op.type === 'page.update') {
      if (!own(state.pages, op.pageId)) return { message: 'A copy editor changes only the site’s own pages.', operationIndex };
      continue;
    }
    if (op.type === 'entry.create' || op.type === 'entry.update') {
      const collection = own(state.collections, op.collectionId);
      if (!collection || isSyncedCollection(collection.settings))
        return { message: 'A copy editor writes only the entries of the site’s own collections.', operationIndex };
      const key = `${op.collectionId}\u0000${op.entryId}`;
      if (op.type === 'entry.create') created.add(key);
      else if (!own(collection.entries, op.entryId) && !created.has(key))
        return { message: 'A copy editor changes only entries the collection has.', operationIndex };
      const field = Object.keys(op.values ?? {}).find((name) => !copyEditableField(own(collection.settings.fields, name)));
      if (field !== undefined)
        return {
          message: `Only the host can change “${(own(collection.settings.fields, field)?.label ?? field).slice(0, 60)}”.`,
          operationIndex
        };
      continue;
    }
    // One cell's words or one column's name (the step's shape is checked above), of a table the grant names (#3458).
    if (op.type === 'instance.editTable') {
      const ref: ElementRef = { owner: op.owner, instancePath: [], nodeId: op.nodeId };
      if (!copyEditableTablesOf(state, grant, ref).includes(op.prop)) return { message: 'Only the host can change that.', operationIndex };
      const problem = tableStepProblem(state, pageNode(state, ref) as InstanceNode, op);
      if (problem) return { message: problem, operationIndex };
      continue;
    }
    if (op.type !== 'node.setContent' && op.type !== 'instance.setProp')
      return { message: 'A copy editor changes only text and pictures.', operationIndex };
    const ref: ElementRef = { owner: op.owner, instancePath: [], nodeId: op.nodeId };
    if (op.type === 'node.setContent' && !copyEditableText(state, ref))
      return { message: 'A copy editor changes only the written words of a text element on a page.', operationIndex };
    if (op.type === 'instance.setProp' && op.itemId !== undefined && op.field !== undefined) {
      if (!copyEditableItemField(state, grant, ref, op.prop, op.field))
        return { message: 'Only the host can change that.', operationIndex };
    } else if (op.type === 'instance.setProp' && !copyEditablePropsOf(state, grant, ref).includes(op.prop))
      return { message: 'Only the host can change that.', operationIndex };
  }
  return null;
}

/** A cell's links in order, as the site shows them (engine/copy-editor.ts holds a Copy Editor's cell to the same). */
const cellLinks = (cell: unknown): unknown[] => cellSpans(cell).flatMap((span) => (span.link ? [span.link] : []));

/**
 * Why the host would refuse this step on a granted table, as the table is now (#3458): a column left without a name or
 * with too long a one, a cell the engine can't read (too long, or a link to a page that has gone), or a cell whose
 * words add, remove or change a link. The host checks again against its own project, the one that decides.
 */
function tableStepProblem(
  state: ProjectState,
  node: InstanceNode,
  op: Extract<EditOperation, { type: 'instance.editTable' }>
): string | null {
  if (op.action === 'renameColumn') {
    const name = typeof op.value === 'string' ? op.value.replace(/\s+/g, ' ').trim() : '';
    if (!name) return 'A copy editor renames a table’s columns but does not leave one without a name.';
    return name.length > TABLE_LIMITS.label ? `A column’s name is longer than ${TABLE_LIMITS.label} characters.` : null;
  }
  if (op.action !== 'setCell') return null;
  const schema = own(state.components, node.definitionId)?.properties[op.prop];
  const table = (Object.hasOwn(node.props, op.prop) ? node.props[op.prop] : schema?.default) as Partial<TableValue> | undefined;
  const row = Array.isArray(table?.rows) ? table.rows.find((r) => r?.id === op.rowId) : undefined;
  let next: unknown;
  try {
    next = tableCell(state)(op.value, schema?.label ?? op.prop);
  } catch (e) {
    // The engine's own words, as the host would answer.
    return e instanceof Error ? e.message : String(e);
  }
  return sameValue(cellLinks(row?.cells?.[op.columnId ?? '']), cellLinks(next))
    ? null
    : 'A copy editor rewords a table’s cells but does not add, remove or change its links.';
}
