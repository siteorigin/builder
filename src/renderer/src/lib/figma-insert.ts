/**
 * Insert's Import from Figma (#5377): the author chooses a Figma frame's saved JSON, and it goes in where a section
 * goes now, as editable Stacks, Rows, headings and paragraphs, in one change with one Undo. What it left out is said
 * beside the Undo, by layer name.
 */
import type { ElementRef } from '@shared/types';
import { figmaFeedback, figmaImportOps } from '@shared/figma-import';
import { placeRefusal } from '@shared/insert-at';
import { api, commitOps, getState, setState, toast, undoAction } from '../store';
import { followChange, insertionPoint } from './actions';
import { markArrival } from './arrival';
import { placeWords } from './edit-label';
import { placedPanel } from './right-rail';

/** Said when the design open has no place a section could go (a component whose one element holds only text, say). */
export const FIGMA_NO_PLACE = 'There’s nowhere here for a frame to go. Select a section or a container, then import it.';

let importing = false;

/** Where a section goes now, in the project as this window has it. */
const placeNow = () => {
  const s = getState();
  return insertionPoint('section', s.selection, s.snapshot, undefined, s.slotTarget);
};

/** Choose a Figma frame's JSON and insert it where a section goes now. Resolves to the history entry it made, if any. */
export async function importFigma(): Promise<string | undefined> {
  if (importing) return;
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return;
  // Nowhere to put it: said before a file is chosen, rather than after.
  if (!placeNow()) return void toast(FIGMA_NO_PLACE, 'info');
  importing = true;
  try {
    const chosen = await api.dialogs
      .chooseFigmaFile()
      .catch((e: Error) => ({ ok: false as const, message: `The file couldn’t be read: ${e.message}` }));
    // Chosen for the project open when Import was clicked: another opened meanwhile takes nothing.
    if (getState().snapshot?.workspaceKey !== opening) return;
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
    const snap = getState().snapshot!;
    const at = placeNow();
    if (!at) return void toast(FIGMA_NO_PLACE, 'info');
    const refused = placeRefusal(snap.state, at, { primitive: 'stack' });
    if (refused) return void toast(refused, 'error');
    const plan = figmaImportOps(json, at);
    if (!plan.ok) return void toast(plan.message, 'error');
    // What the author picks, or where they go, while it is saved stays theirs (as a pattern's insert keeps it).
    const watch = followChange(opening);
    const done = await commitOps(
      plan.ops,
      `Import ${plan.name} from Figma ${placeWords(snap.state, at.owner)}`,
      undefined,
      snap.revision
    ).finally(watch.stop);
    if (!done?.ok || getState().snapshot?.workspaceKey !== done.workspaceKey) return done?.entryId;
    const { notes } = plan;
    // Anything left out or changed stays said until it is read and dismissed.
    const changed = Object.values(notes).some((list) => list.length > 0);
    toast(figmaFeedback(plan), 'info', undoAction(done), changed);
    if (!watch.still()) return done.entryId;
    const ref: ElementRef = { owner: at.owner, instancePath: [], nodeId: plan.rootId };
    const now = getState();
    if (now.mode === 'edit') markArrival(ref);
    setState({ selection: ref, ...placedPanel(now) });
    return done.entryId;
  } finally {
    importing = false;
  }
}
