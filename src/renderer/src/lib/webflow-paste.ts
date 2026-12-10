/**
 * Pasting a section copied in Webflow's Designer through Insert (#5385): read as engine/webflow-paste reads it, put
 * where Insert would put a new Stack now (inside a selected container, beside a selected element, or in a new section
 * on the page), and added as one change, selected, with an Undo and a note of what was left out.
 */
import type { InsertAt, Where } from '@shared/insert-at';
import { placeRefusal, whereFor } from '@shared/insert-at';
import type { InsertSpec } from '@shared/insert-search';
import type { ProjectSnapshot } from '@shared/api';
import { newId } from '@shared/ids';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { LIVE_BATCH_MAX_OPERATIONS } from '@shared/live/capabilities';
import { readWebflow, skippedText, webflowOps } from '@engine/webflow-paste';
import { getState } from '../store';
import { afterEarly, insertMade, insertPlan, waitsForEarly } from './actions';

/** What a pasted section goes in as: a Stack, placed as Insert places one. */
const SPEC: InsertSpec = { primitive: 'stack' };

/** The name the change and its confirmation give a paste. */
export const WEBFLOW_NAME = 'Webflow section';

/** Where a paste would go now, said in words, or why it can't go anywhere from here. */
export function webflowPlace(
  snap: ProjectSnapshot | null = getState().snapshot
): { at: InsertAt; where: NonNullable<Where> } | { at: null; reason: string } {
  const { at } = insertPlan(SPEC, snap);
  const where = snap && at ? whereFor(snap.state, at, 'element') : null;
  if (!snap || !at || !where) return { at: null, reason: 'Open a page, or select where the section goes, to paste it.' };
  const refused = placeRefusal(snap.state, at, SPEC);
  return refused ? { at: null, reason: refused } : { at, where };
}

/**
 * Paste `text`, a Webflow Designer payload, where Insert puts things now, as one change. Resolves to whether it was
 * added, and if not, why, to say beside the paste target: none when the project refused the change, which says why
 * itself.
 */
export async function pasteWebflow(text: string): Promise<{ added: true } | { added: false; error?: string }> {
  const read = readWebflow(text);
  if (!read.ok) return { added: false, error: read.error };
  // Placed by the selection: a new element selected before its save landed is waited for, so this goes where it is.
  if (waitsForEarly() && !(await afterEarly())) return { added: false };
  const snap = getState().snapshot;
  const place = webflowPlace(snap);
  if (!place.at) return { added: false, error: place.reason };
  if (!snap) return { added: false };
  const root = newId('n');
  const ops = webflowOps(snap.state, place.at, read.blocks, root);
  // A collaborator's change in a live session carries at most so many operations.
  if (isRemoteOpening(snap.workspaceKey) && ops.length > LIVE_BATCH_MAX_OPERATIONS)
    return {
      added: false,
      error: 'As a collaborator, you can paste a smaller part of a Webflow page at a time. Copy fewer elements in Webflow.'
    };
  const added = await insertMade(ops, root, root, WEBFLOW_NAME, 'element', place.at, snap, {
    note: skippedText(read.skipped),
    studio: true
  });
  return added ? { added: true } : { added: false };
}
