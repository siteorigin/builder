/**
 * The selection's actions as the Command menu offers them (#4196): each runs what its shortcut runs (Editor
 * handleShortcut), on the layers selected together in Layers or on the selection alone, and says why when it can't.
 */
import type { State } from '../store';
import {
  deleteLayers,
  deletePart,
  duplicateLayers,
  heldByLock,
  moveLayers,
  planLayers,
  ungroupLayers,
  wrapLayers,
  wrapOffers
} from './actions';
import { componentPreviewShown } from './component-open';
import { contentMode } from './content-mode';
import { moveStepOps } from './layer-set';
import { partDelete } from './part-delete';

export type SelectionCommand = 'duplicate' | 'delete' | 'moveUp' | 'moveDown' | 'wrap' | 'ungroup';

/**
 * Why `command` can't run now, in a few words, or undefined when it can. A view in the canvas's place (the writer, the
 * SEO view, Site settings) is the menu's to say, as it does for Copy and Paste. What only the project can tell (a slot
 * that takes one item, layers picked apart) is said when the action runs, as for its shortcut.
 */
export function selectionRefusal(s: State, command: SelectionCommand): string | undefined {
  const snap = s.snapshot;
  if (!snap) return 'Nothing selected';
  if (s.mode !== 'edit') return 'Edit mode only';
  if (componentPreviewShown(s)) return 'Not while previewing a component';
  if (s.definitionMode?.studio?.board) return 'Not on the board';
  if (snap.readOnly) return 'Read-only';
  if (contentMode(snap)) return 'Locked in Content mode';
  const selection = s.selection;
  if (!selection) return 'Nothing selected';
  if (selection.slot !== undefined) return 'A slot is selected';
  const plan = planLayers(s);
  if (!plan) {
    if (!selection.instancePath.length) return 'The component itself';
    // Delete empties what an optional part of a placed section shows (lib/part-delete).
    if (command !== 'delete') return 'Part of a component';
    const part = partDelete(s, selection);
    return part && 'op' in part ? undefined : 'Can’t be deleted';
  }
  const { group } = plan;
  const moving = command === 'moveUp' || command === 'moveDown';
  // What the shared header and footer hold can be moved among its neighbours, and nothing else.
  if (group.owner.kind === 'shell' && !moving) return 'Not in the header or footer';
  // A copy of a locked layer is the author's; every other action would move or remove it.
  if (command !== 'duplicate' && heldByLock(snap.state, selection, group)) return 'Locked';
  if (moving && !moveStepOps(group, command === 'moveUp' ? -1 : 1)) return command === 'moveUp' ? 'Already first' : 'Already last';
  if (command === 'wrap' && !wrapOffers(plan).wrap) return 'Not for a whole section';
  if (command === 'ungroup' && !wrapOffers(plan).ungroup) return 'Nothing to ungroup';
  return undefined;
}

/**
 * Run `command` on the selection as it is now. `inLayers`: the menu was opened from Layers, where focus goes back to,
 * so it goes on to what the action selects, as from the shortcut there (the menu itself has the focus as this runs).
 */
export function runSelectionCommand(s: State, command: SelectionCommand, inLayers: boolean): void {
  const plan = planLayers(s);
  if (command === 'duplicate') void duplicateLayers(plan, inLayers);
  else if (command === 'delete')
    void (!plan && s.selection?.instancePath.length ? deletePart(s.selection, null, inLayers) : deleteLayers(plan));
  else if (command === 'wrap') void wrapLayers('stack', plan, inLayers);
  else if (command === 'ungroup') void ungroupLayers(plan, inLayers);
  else void moveLayers(command === 'moveUp' ? -1 : 1, plan);
}
