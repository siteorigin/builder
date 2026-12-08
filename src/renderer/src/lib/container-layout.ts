import type { ElementRef, ProjectState } from '@shared/types';
import type { ProjectSnapshot } from '@shared/api';
import { CONTAINER_NAMES, layoutActionOps, layoutOffers, type LayoutAction, type LayoutOffers } from '@shared/container-layout';
import { nodeLabel } from '@shared/insert-at';
import { commitOps, getState, toast } from '../store';
import { structuralTarget } from './actions';
import { structuralLockWhy } from './locks';
import { placeWords } from './edit-label';

/**
 * The container a quick restructuring acts on (#4898), with what it offers: the selection itself, where it can be
 * rearranged (not a part of a placed section or a design's own root, nor in Content mode, a read-only project, the
 * shared header and footer, or inside a locked layer), or null.
 */
export function layoutTarget(
  snap: ProjectSnapshot | null | undefined,
  ref: ElementRef | null
): { ref: ElementRef; offers: LayoutOffers } | null {
  if (!snap || snap.readOnly || !ref) return null;
  const t = structuralTarget(ref, { state: snap.state });
  if (!t || t.owner.kind === 'shell' || structuralLockWhy(snap.state, t)) return null;
  const offers = layoutOffers(snap.state, t.owner, t.nodeId);
  return offers ? { ref: t, offers } : null;
}

/** How History names a restructuring: "Switch Features to a Row on Home", "Add a column to Split on Home". */
function actionLabel(st: ProjectState, ref: ElementRef, action: LayoutAction, swapped: number): string {
  const name = nodeLabel(st, ref.owner, ref.nodeId);
  const where = placeWords(st, ref.owner);
  switch (action.kind) {
    case 'switch':
      return `Switch ${name} to a ${CONTAINER_NAMES[action.to]} ${where}`;
    case 'addColumn':
      return `Add a column to ${name} ${where}`;
    case 'removeColumn':
      return `Remove an empty column from ${name} ${where}`;
    case 'swapColumns':
      return `${swapped > 2 ? 'Reverse the columns of' : 'Swap the columns of'} ${name} ${where}`;
  }
}

/**
 * Restructure the container `ref` names, planned again on the project as it is now so a column filled while the menu
 * was open stays, and sent as one change: one Undo takes it all back. What refuses it is said.
 */
export async function restructureContainer(ref: ElementRef, action: LayoutAction): Promise<boolean> {
  const snap = getState().snapshot;
  const target = layoutTarget(snap, ref);
  if (!snap || !target) return false;
  const ops = layoutActionOps(snap.state, target.ref.owner, target.ref.nodeId, action);
  if (typeof ops === 'string') return (toast(ops, 'error'), false);
  const label = actionLabel(snap.state, target.ref, action, target.offers.columns?.swap ?? 0);
  const r = await commitOps(ops, label, undefined, snap.revision);
  return !!r?.ok;
}
