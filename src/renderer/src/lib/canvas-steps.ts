/**
 * Moving the selection from the canvas with the keyboard (#4151), in the order Layers lists what it steps through: ↑
 * and ↓ to the layer before or after among its siblings (across the shared header, the page and the shared footer at
 * the top level), → into it (a placed component's first part, else its first layer) and ← out to what holds it.
 * Slot rows are places to insert, not selections, so they are passed over.
 */
import type { ElementRef, ProjectState } from '@shared/types';
import { refKey } from '@shared/types';
import { isSelectedRow, selectionKeysOf } from '@shared/layers';
import { flattenLayers, isItem, parentKeyOf, type ItemRow, type LayerList } from './layer-rows';

export type CanvasStep = 'previous' | 'next' | 'in' | 'out';

/** The selection a row stands for: a layer, or a part of a placed component. A slot's row stands for none. */
function rowRef(st: ProjectState, r: ItemRow): ElementRef | null {
  if (r.kind === 'layer') return { owner: r.owner, instancePath: [], nodeId: r.id };
  if (r.kind !== 'part') return null;
  const n = r.tree.nodes[r.id];
  const p = n?.kind === 'instance' ? st.components[n.definitionId]?.parts[r.pid] : undefined;
  return p ? { owner: r.owner, instancePath: [r.id], nodeId: p.nodeId, partId: r.pid } : null;
}

/** Whether `r` is the selection's row, as Layers marks it (a repeated item's path aside). */
function isRowOf(st: ProjectState, r: ItemRow, sel: ElementRef, definitionMode: unknown): boolean {
  const ref = rowRef(st, r);
  if (!ref) return false;
  if (r.kind === 'part') return sel.instancePath[0] === r.id && selectionKeysOf(sel).bare === refKey(ref);
  if (sel.nodeId !== r.id) return false;
  const isDefRoot = r.owner.kind === 'component' && st.components[r.owner.id]?.tree?.rootIds[0] === r.id;
  return isSelectedRow(sel, definitionMode, refKey(ref), r.owner, r.id, isDefRoot);
}

/**
 * Where `step` takes the selection from `sel`, through `lists` (layerLists, as Layers shows them now), or null when it
 * goes nowhere: past either end of its siblings, into a layer with nothing inside, or out of a top-level layer. With
 * nothing selected (or a selection no row stands for), ↓ starts at the first top-level layer and ↑ at the last.
 */
export function canvasStep(
  st: ProjectState,
  lists: readonly LayerList[],
  sel: ElementRef | null,
  step: CanvasStep,
  definitionMode: unknown = null
): ElementRef | null {
  // Every branch open, so a layer's children follow it whatever Layers has opened.
  const rows = lists
    .flatMap(({ owner, tree, ids, path }) =>
      tree ? flattenLayers({ state: st, owner, tree, ids, path, isOpen: () => true, size: 'desktop' }) : []
    )
    .filter(isItem)
    .filter((r) => r.kind !== 'slot');
  const at = sel ? rows.findIndex((r) => isRowOf(st, r, sel, definitionMode)) : -1;
  // A selection deeper than Layers lists (a part of a part) steps from the placement holding it.
  const from =
    at >= 0 || !sel
      ? at
      : rows.findIndex(
          (r) =>
            r.kind === 'layer' &&
            r.owner.kind === sel.owner.kind &&
            r.owner.id === sel.owner.id &&
            r.id === (sel.instancePath[0] ?? sel.nodeId)
        );
  const ref = (r: ItemRow | undefined) => (r ? rowRef(st, r) : null);
  if (from < 0) {
    const top = rows.filter((r) => r.depth === 0);
    return step === 'next' ? ref(top[0]) : step === 'previous' ? ref(top[top.length - 1]) : null;
  }
  const row = rows[from];
  if (step === 'out') {
    // Out of a selection deeper than its row: the row itself.
    if (at < 0) return ref(row);
    const parent = parentKeyOf(row);
    return parent ? ref(rows.find((r) => r.key === parent)) : null;
  }
  if (step === 'in') return at < 0 ? null : ref(rows.find((r) => parentKeyOf(r) === row.key));
  const parent = parentKeyOf(row);
  const siblings = rows.filter((r) => parentKeyOf(r) === parent);
  return ref(siblings[siblings.indexOf(row) + (step === 'next' ? 1 : -1)]);
}
