import { treeFor } from '@shared/model';
import type { ProjectSnapshot } from '@shared/api';
import type { ElementRef } from '@shared/types';
import { getState, toast, undoAction } from '../store';

/** The words of the notice an insert from Insert or Components gives: "Pricing added". */
export const addedText = (name: string) => `${name} added`;

/**
 * Whether an insert landed: the selection moved, in the same project, to a node that exists now and did not before.
 * `before` and `prior`: the selection and snapshot as the insert began; `after` and `now`: as it ended.
 */
export function landedAt(
  before: ElementRef | null,
  prior: ProjectSnapshot | null,
  after: ElementRef | null,
  now: ProjectSnapshot | null
): ElementRef | null {
  if (!after || after === before || !now || now.workspaceKey !== prior?.workspaceKey) return null;
  if (!treeFor(now.state, after.owner)?.nodes[after.nodeId]) return null;
  if (prior && treeFor(prior.state, after.owner)?.nodes[after.nodeId]) return null;
  return after;
}

/**
 * Run an insert (Insert's or a Components card's) and, once it has landed selected, say so with an Undo for its
 * history entry. A saved component lands under a name of its own beside another of the same name (#3468): the notice
 * calls it what the project calls it. Resolves to where it landed and its entry, or null when it didn't land selected
 * (the insert said why, or the author moved on, and a saved one that landed elsewhere said so itself).
 */
export async function addWithNotice(
  name: string,
  run: () => Promise<string | undefined>
): Promise<{ at: ElementRef; entryId?: string } | null> {
  const before = getState().selection;
  const prior = getState().snapshot;
  const entryId = await run();
  const s = getState();
  const at = landedAt(before, prior, s.selection, s.snapshot);
  if (!at || !s.snapshot) return null;
  const placed = treeFor(s.snapshot.state, at.owner)?.nodes[at.nodeId];
  const called =
    placed?.kind === 'instance' && Object.hasOwn(s.snapshot.state.components, placed.definitionId)
      ? s.snapshot.state.components[placed.definitionId].name
      : name;
  toast(
    addedText(called),
    'info',
    entryId ? undoAction({ entryId, revision: s.snapshot.revision, workspaceKey: s.snapshot.workspaceKey }) : undefined
  );
  return { at, entryId };
}
