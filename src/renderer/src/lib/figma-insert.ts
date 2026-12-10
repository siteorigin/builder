/**
 * Insert's Import from Figma (#5377): the author chooses a Figma frame's saved JSON, and it goes in where a section
 * goes now, as editable Stacks, Rows, headings and paragraphs, in one change with one Undo. What it left out is said
 * beside the Undo, by layer name.
 */
import type { ElementRef } from '@shared/types';
import { figmaFeedback, figmaImportOps } from '@shared/figma-import';
import { placeRefusal } from '@shared/insert-at';
import { api, commitOps, getState, setState, toast, undoAction } from '../store';
import { insertionPoint } from './actions';
import { markArrival } from './arrival';
import { placeWords } from './edit-label';
import { placedPanel } from './right-rail';

let importing = false;

/** Choose a Figma frame's JSON and insert it where a section goes now. Resolves to the history entry it made, if any. */
export async function importFigma(): Promise<string | undefined> {
  if (importing) return;
  importing = true;
  try {
    const chosen = await api.dialogs
      .chooseFigmaFile()
      .catch((e: Error) => ({ ok: false as const, message: `The file couldn’t be read: ${e.message}` }));
    if (!chosen.ok) {
      if (chosen.message) toast(chosen.message, 'error');
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(chosen.text);
    } catch {
      return void toast(`${chosen.name} isn’t JSON. Save the frame’s JSON from Figma and choose it.`, 'error');
    }
    // Placed as things stand once the file is chosen: the author may have selected something else meanwhile.
    const from = getState();
    const snap = from.snapshot;
    const at = insertionPoint('section', from.selection, snap, undefined, from.slotTarget);
    if (!snap || !at) return;
    const refused = placeRefusal(snap.state, at, { primitive: 'stack' });
    if (refused) return void toast(refused, 'error');
    const plan = figmaImportOps(json, at);
    if (!plan.ok) return void toast(plan.message, 'error');
    const done = await commitOps(plan.ops, `Import ${plan.name} from Figma ${placeWords(snap.state, at.owner)}`, undefined, snap.revision);
    if (!done?.ok) return;
    const now = getState();
    if (now.snapshot?.workspaceKey !== done.workspaceKey) return done.entryId;
    toast(
      figmaFeedback(plan),
      'info',
      undoAction(done),
      plan.notes.skipped.length + plan.notes.stacked.length + plan.notes.grids.length > 0
    );
    // Selected while the author is still where it went and has chosen nothing else meanwhile.
    if (now.pageId !== from.pageId || now.templateMode !== from.templateMode || now.definitionMode !== from.definitionMode)
      return done.entryId;
    if (now.selection !== from.selection) return done.entryId;
    const ref: ElementRef = { owner: at.owner, instancePath: [], nodeId: plan.rootId };
    if (now.mode === 'edit') markArrival(ref);
    setState({ selection: ref, ...placedPanel(now) });
    return done.entryId;
  } finally {
    importing = false;
  }
}
