/**
 * Switching placements from a theme component to a design of the author's own made from it (#3479): the design
 * Make it my own rebuilt (#3478), or any other version of theme's original (an editable copy, #3463). Each placement
 * of the original the author can change is a row, with what `instance.swapComponent` would carry over and drop there
 * and, when it can't switch, why. The author picks the rows; the switch is one batch of those swaps, so one Undo puts
 * every one back. Nothing here removes the original: it stays installed while anything still places it, and after.
 * Reads the project and changes nothing.
 */
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { isVersionOf } from '@shared/component-lineage';
import { getTree, instancesOf } from '@engine/tree';
import { planSwap, type SwapPlan } from '@engine/swap';
import { applyOperations } from './apply';

/** One placement of the original: where it is, what the switch would do there, and why it can't, when it can't. */
export interface SwitchRow {
  /** `owner kind:owner id:node id`, the same for the same placement however often it is read. */
  key: string;
  owner: OwnerRef;
  nodeId: string;
  /** Where it is: a page's title, a collection's layout ("Posts layout"), or inside a design of the author's own. */
  where: string;
  /** What it is called there: its own name, else the original's. */
  name: string;
  /** What the swap would keep, drop and leave behind. */
  plan: SwapPlan;
  /** Why it can't switch (the swap's own refusal), or null when it can. */
  refusal: string | null;
}

/** The key of a placement, as SwitchRow has it. */
export const placementKey = (owner: OwnerRef, nodeId: string) => `${owner.kind}:${owner.id}:${nodeId}`;

/** A definition by its ID, only when the project has one of its own under that key. */
const defOf = (state: ProjectState, id: string): ComponentDefinition | undefined =>
  Object.hasOwn(state.components, id) ? state.components[id] : undefined;

/**
 * Why the placements of `fromId` can't be switched to `toId`, or null when they can: the original must be a theme's
 * component in the project, and `toId` a component of the author's own made from it.
 */
export function switchProblem(state: ProjectState, fromId: string, toId: string): string | null {
  const from = defOf(state, fromId);
  const to = defOf(state, toId);
  if (!from || from.owner === 'project') return 'The theme component is no longer in this site.';
  if (!to) return 'Your design is no longer in this site.';
  if (!isVersionOf(state.components, to, fromId)) return `“${to.name}” is no longer recorded as made from “${from.name}”.`;
  return null;
}

/** The swap that switches one placement, letting go of what it would drop only when the author has seen that. */
export function switchOperation(row: Pick<SwitchRow, 'owner' | 'nodeId' | 'plan'>, toId: string): EditOperation {
  return {
    type: 'instance.swapComponent',
    owner: row.owner,
    nodeId: row.nodeId,
    definitionId: toId,
    ...(row.plan.dropped.length ? { allowDrops: true } : {})
  };
}

/** What the engine says when a batch is refused, without the step of the batch it came from. */
const refusalOf = (e: unknown, fallback: string) => (e instanceof Error ? e.message.replace(/^Operation \d+ \([\w.]+\): /, '') : fallback);

/**
 * The placements of `fromId` the author can switch to `toId`, in the order the project lists its pages, layouts and
 * designs: on pages, in collection layouts, and inside designs of the author's own (shown wherever those are placed).
 * Those inside the theme's own designs belong to the theme and are not listed, as Edit everywhere leaves them too; one
 * in the shared header or footer is listed with why it stays. A refusal the swap's plan can't see (a lock, a slot that
 * takes only the original) is said before anything is sent: every row is tried on one copy of the project together,
 * and only when that is refused is each tried on its own, so a large site is tried once, not once per placement.
 * Empty when switchProblem has a problem.
 */
export function switchRows(state: ProjectState, fromId: string, toId: string): SwitchRow[] {
  if (switchProblem(state, fromId, toId)) return [];
  const from = state.components[fromId];
  const to = state.components[toId];
  const rows: SwitchRow[] = [];
  for (const { owner, node, label } of instancesOf(state, fromId)) {
    if (owner.kind === 'component' && defOf(state, owner.id)?.owner !== 'project') continue;
    const plan = planSwap(state, owner, getTree(state, owner), node, to);
    rows.push({
      key: placementKey(owner, node.id),
      owner,
      nodeId: node.id,
      where: owner.kind === 'component' ? `Inside ${label}` : label,
      name: node.name ?? from.name,
      plan,
      refusal: plan.problems[0] ?? null
    });
  }
  const tried = rows.filter((r) => !r.refusal);
  if (
    tried.length &&
    tryOps(
      state,
      tried.map((r) => switchOperation(r, toId))
    )
  )
    for (const r of tried) r.refusal = tryOps(state, [switchOperation(r, toId)]) ?? null;
  return rows;
}

/** Why the project refuses `operations` on a copy of it, or undefined when it takes them. */
function tryOps(state: ProjectState, operations: EditOperation[]): string | undefined {
  try {
    applyOperations(state, operations);
    return undefined;
  } catch (e) {
    return refusalOf(e, operations.length > 1 ? 'These placements can’t be switched together.' : 'It can’t be switched.');
  }
}

/**
 * The swaps that switch `rows` (each one the author can switch), and why the project would refuse them together, when
 * it would: rows that each switch on their own can still clash as one batch.
 */
export function switchBatch(
  state: ProjectState,
  rows: readonly SwitchRow[],
  toId: string
): { operations: EditOperation[]; refusal: string | null } {
  const operations = rows.filter((r) => !r.refusal).map((r) => switchOperation(r, toId));
  return { operations, refusal: operations.length ? (tryOps(state, operations) ?? null) : null };
}

/** What switching a row loses, as a key: a choice stands only while what it would drop and leave behind stays the same. */
export const lossesOf = (row: Pick<SwitchRow, 'plan'>) => JSON.stringify([row.plan.dropped, row.plan.restyled]);
