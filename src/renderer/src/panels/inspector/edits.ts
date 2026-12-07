import type { OwnerRef, ListItem } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { TableEdit } from '@engine/table';
import { listEditLabel, moveOperations } from '../../lib/list-editor';
import { getState, toast, applyOps, commitOps, undoAction, applyWith } from '../../store';
import type { ListOp } from '../PropEditors';
import { treeFor } from '@shared/model';
import { pickImagesField, planChoice, pickOperations } from '../../lib/gallery-picks';

function listOps(owner: OwnerRef, nodeId: string, prop: string, op: Exclude<ListOp, { kind: 'pick' | 'move' }>): EditOperation {
  switch (op.kind) {
    case 'insert':
      return {
        type: 'instance.listInsert',
        owner,
        nodeId,
        prop,
        ...(op.item ? { item: op.item } : {}),
        ...(op.index !== undefined ? { index: op.index } : {})
      };
    case 'remove':
      return { type: 'instance.listRemove', owner, nodeId, prop, itemId: op.itemId };
    case 'field':
    case 'repair':
      return { type: 'instance.setProp', owner, nodeId, prop, itemId: op.itemId, field: op.field, value: op.value };
  }
}

/** A move as the engine's operations, on the list's rows as the project holds them now (moveOperations). */
function moveOps(owner: OwnerRef, nodeId: string, prop: string, op: Extract<ListOp, { kind: 'move' }>): EditOperation[] {
  const list = readProp(owner, nodeId, prop)?.value;
  const order = Array.isArray(list) ? (list as Array<ListItem | null>).map((it) => it?.id ?? '') : [];
  return moveOperations(owner, nodeId, prop, order, op);
}

/**
 * Apply a list edit. A field edit joins the same field's last edit (`coalesceKey`); a repair the inspector offered
 * is its own undo step under its own name, on the project revision it was planned against.
 */
/**
 * A placement's value for a property as the project holds it now, with that revision: read when an edit is built,
 * after the edits before it have landed, rather than as the panel last rendered it.
 */
export function readProp(owner: OwnerRef, nodeId: string, prop: string): { value: unknown; revision: number } | undefined {
  const snap = getState().snapshot;
  const node = snap ? treeFor(snap.state, owner)?.nodes[nodeId] : undefined;
  if (!snap || node?.kind !== 'instance') return undefined;
  const schema = snap.state.components[node.definitionId]?.properties[prop];
  return { value: node.props[prop] ?? schema?.default, revision: snap.revision };
}

/** Whether a page, a node, or a list row is still in the project: text kept for a field that belongs to one that
 *  goes is dropped and offered to copy (see DraftInput's keepWhile and FieldHome). */
export const nodeAlive = (owner: OwnerRef, id: string) => () => {
  const s = getState().snapshot?.state;
  return !!s && Object.hasOwn(treeFor(s, owner)?.nodes ?? {}, id);
};

/** A placement's property goes when its component no longer has it. */
export const propAlive = (owner: OwnerRef, nodeId: string, prop: string) => () => {
  const s = getState().snapshot?.state;
  const node = s ? treeFor(s, owner)?.nodes[nodeId] : undefined;
  return node?.kind !== 'instance' || Object.hasOwn(s!.components[node.definitionId]?.properties ?? {}, prop);
};

/** One field of one row of a placement's list goes with the node, the list property, the row, or the field. */
export const rowAlive = (owner: OwnerRef, nodeId: string, prop: string, itemId: string, field: string) => () => {
  const s = getState().snapshot?.state;
  const node = s ? treeFor(s, owner)?.nodes[nodeId] : undefined;
  if (!s || node?.kind !== 'instance') return false;
  const schema = s.components[node.definitionId]?.properties[prop];
  const list = node.props[prop] ?? schema?.default;
  return (
    schema?.type === 'list' &&
    Object.hasOwn(schema.fields, field) &&
    Array.isArray(list) &&
    list.some((x) => (x as ListItem | null)?.id === itemId)
  );
};

/**
 * Add library images to a list in the order chosen, replacing the sample rows the author was shown, as one undo
 * step. It is planned against the project as it is now (see planChoice), and applies only to that revision, so
 * anything that lands in between refuses it and the picker stays open with the choice. Resolves to the rows it
 * added and how many it replaced, or null when nothing changed.
 */
async function applyPicks(
  owner: OwnerRef,
  nodeId: string,
  prop: string,
  op: Extract<ListOp, { kind: 'pick' }>
): Promise<{ added: string[]; replaced: number } | null> {
  const snap = getState().snapshot;
  const node = snap ? treeFor(snap.state, owner)?.nodes[nodeId] : undefined;
  if (!snap || node?.kind !== 'instance') return null;
  const def = snap.state.components[node.definitionId];
  const schema = def?.properties[prop];
  const field = schema ? pickImagesField(def, prop, schema) : null;
  const value = node.props[prop] ?? schema?.default;
  if (schema?.type !== 'list' || !field || !Array.isArray(value)) return null;
  const plan = planChoice(schema, value as ListItem[], field, op.assetIds, op.replace, snap.state.assets.assets);
  if ('error' in plan) {
    toast(plan.error, 'error');
    return null;
  }
  const ops = pickOperations(owner, nodeId, prop, plan.steps);
  const results = await applyOps(ops, plan.label, undefined, snap.revision);
  if (!results) return null;
  const added = ops.flatMap((o, i) =>
    o.type === 'instance.listInsert' && typeof results[i]?.itemId === 'string' ? [results[i].itemId as string] : []
  );
  return { added, replaced: plan.steps.filter((st) => st.kind === 'remove').length };
}

export function applyListOp(
  owner: OwnerRef,
  nodeId: string,
  prop: string,
  op: ListOp,
  label: string,
  coalesceKey?: string,
  everywhere = false
) {
  if (op.kind === 'pick') return applyPicks(owner, nodeId, prop, op);
  if (op.kind === 'repair') return applyOps([listOps(owner, nodeId, prop, op)], op.label, undefined, op.revision);
  // History and Undo name the row and what was done to it; `label` is the fallback when the project can't say.
  const snap = getState().snapshot;
  const named = snap ? listEditLabel(snap.state, owner, nodeId, prop, op, label, everywhere) : label;
  // A removed row is said in a notice with Undo beside it, as removing a style, font or asset is.
  if (op.kind === 'remove')
    return commitOps([listOps(owner, nodeId, prop, op)], named).then((r) => {
      if (r?.ok && op.title) toast(`Removed ${op.title}.`, 'info', undoAction(r));
      return r ? (r.results ?? []) : null;
    });
  // Planned on the rows of one revision (a menu link with its submenu): refused once the project has moved on, so a
  // change that lands first (a link added under it) is never left behind or split off.
  if (op.kind === 'move') return applyOps(moveOps(owner, nodeId, prop, op), named, undefined, op.revision);
  if (op.kind === 'insert' && op.revision !== undefined)
    return applyOps([listOps(owner, nodeId, prop, op)], named, undefined, op.revision);
  return applyWith(
    op.kind === 'field' ? op.edit : undefined,
    [listOps(owner, nodeId, prop, op)],
    named,
    op.kind === 'field' ? coalesceKey : undefined
  );
}

/**
 * Apply one table edit by row and column ID. Typing in one cell (or one column's name) joins that cell's last edit;
 * adding, removing and moving rows or columns are each their own undo step.
 */
export function applyTableEdit(owner: OwnerRef, nodeId: string, prop: string, edit: TableEdit, label: string): Promise<boolean> {
  const at = `${owner.kind}:${owner.id}:${nodeId}:${prop}`;
  const coalesceKey =
    edit.action === 'setCell'
      ? `${at}:${edit.rowId}:${edit.columnId}`
      : edit.action === 'renameColumn'
        ? `${at}:column:${edit.columnId}`
        : undefined;
  return applyOps([{ type: 'instance.editTable', owner, nodeId, prop, ...edit }], label, coalesceKey).then((r) => r !== null);
}
