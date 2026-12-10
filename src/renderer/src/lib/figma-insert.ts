/**
 * Insert's Import from Figma (#5377, #5378): a frame from a saved JSON export the author chooses, or fetched from Figma
 * by its link with the author's saved access token, goes in where a section goes now, as editable Stacks, Rows,
 * headings and paragraphs, in one change with one Undo. What it left out is said beside the Undo, by layer name.
 */
import type { ElementRef } from '@shared/types';
import type { FigmaFetchProblem } from '@shared/api';
import { figmaFeedback, figmaImportOps, type FigmaSource } from '@shared/figma-import';
import { placeRefusal } from '@shared/insert-at';
import { api, commitOps, getState, setState, toast, undoAction } from '../store';
import { followChange, insertionPoint } from './actions';
import { markArrival } from './arrival';
import { placeWords } from './edit-label';
import { placedPanel } from './right-rail';

/** Said when the design open has no place a section could go (a component whose one element holds only text, say). */
export const FIGMA_NO_PLACE = 'There’s nowhere here for a frame to go. Select a section or a container, then import it.';
/** Said when an import is asked for while another is still under way. */
export const FIGMA_BUSY = 'A frame is still being imported. Try again once it’s in.';

let importing = false;

/** Where a section goes now, in the project as this window has it. */
const placeNow = () => {
  const s = getState();
  return insertionPoint('section', s.selection, s.snapshot, undefined, s.slotTarget);
};

/** Why no frame can go in now, with how it is said (nowhere at all is news, a refusing place an error), or null. */
function placeProblem(): { message: string; kind: 'info' | 'error' } | null {
  const at = placeNow();
  if (!at) return { message: FIGMA_NO_PLACE, kind: 'info' };
  const snap = getState().snapshot;
  // A place that takes no container (a slot for text, or one that is full) says why.
  const refused = snap && placeRefusal(snap.state, at, { primitive: 'stack' });
  return refused ? { message: refused, kind: 'error' } : null;
}

/**
 * Plan `json`'s frame where a section goes now, as things stand (the author may have selected something else while it
 * was chosen or fetched), and commit it once against the revision it was planned on. Refused with why, inserting
 * nothing, when there is no place or the frame can't be imported. `ready` runs once it is planned, before the commit.
 */
async function insertFrame(
  json: unknown,
  opening: string,
  from: FigmaSource,
  ready?: () => void
): Promise<{ ok: true; entryId?: string } | { ok: false; message: string; kind: 'info' | 'error'; place: boolean }> {
  const problem = placeProblem();
  if (problem) return { ok: false, ...problem, place: true };
  const snap = getState().snapshot!;
  const at = placeNow()!;
  const plan = figmaImportOps(json, at, from);
  if (!plan.ok) return { ok: false, message: plan.message, kind: 'error', place: false };
  ready?.();
  // What the author picks, or where they go, while it is saved stays theirs (as a pattern's insert keeps it), down to
  // the collection layout and the entry it is shown on, which followChange reads only by collection.
  const before = getState();
  const watch = followChange(opening);
  const done = await commitOps(
    plan.ops,
    `Import ${plan.name} from Figma ${placeWords(snap.state, at.owner)}`,
    undefined,
    snap.revision
  ).finally(watch.stop);
  if (!done?.ok || getState().snapshot?.workspaceKey !== done.workspaceKey) return { ok: true, entryId: done?.entryId };
  const { notes } = plan;
  // Anything left out or changed stays said until it is read and dismissed.
  const changed = Object.values(notes).some((list) => list.length > 0);
  toast(figmaFeedback(plan), 'info', undoAction(done), changed);
  const now = getState();
  const moved = now.pageId !== before.pageId || now.templateMode !== before.templateMode || now.definitionMode !== before.definitionMode;
  if (!watch.still() || moved) return { ok: true, entryId: done.entryId };
  const ref: ElementRef = { owner: at.owner, instancePath: [], nodeId: plan.rootId };
  if (now.mode === 'edit') markArrival(ref);
  setState({ selection: ref, ...placedPanel(now) });
  return { ok: true, entryId: done.entryId };
}

/** Choose a Figma frame's JSON and insert it where a section goes now. Resolves to the history entry it made, if any. */
export async function importFigma(): Promise<string | undefined> {
  if (importing) return;
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return;
  // Nowhere to put it: said before a file is chosen, rather than after.
  const early = placeProblem();
  if (early) return void toast(early.message, early.kind);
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
    const done = await insertFrame(json, opening, 'file');
    if (!done.ok) return void toast(done.message, done.kind);
    return done.entryId;
  } finally {
    importing = false;
  }
}

/** Why a frame by link didn't go in, for the Import from Figma dialog to say beside what the author fixes. */
export type FigmaLinkRefusal = { ok: false; problem: FigmaFetchProblem | 'place'; message: string };

/**
 * Fetch the frame `link` names from Figma with the saved token, and insert it where a section goes now. Where it can't
 * go is said before Figma is asked (a read Figma may count against a monthly limit). `current` says whether the dialog
 * that asked still wants the answer: a reply to one closed, or to a project no longer open, inserts nothing. `ready`
 * runs once the frame is planned, before it is committed: the dialog closes there, and what the commit says is toasted
 * as for a file.
 */
export async function importFigmaLink(
  link: string,
  { current, ready }: { current: () => boolean; ready: () => void }
): Promise<{ ok: true; entryId?: string } | FigmaLinkRefusal | { ok: false; problem: 'gone' }> {
  if (importing) return { ok: false, problem: 'busy', message: FIGMA_BUSY };
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return { ok: false, problem: 'gone' };
  const early = placeProblem();
  if (early) return { ok: false, problem: 'place', message: early.message };
  importing = true;
  try {
    const got = await api.figma
      .fetchFrame(link)
      .catch(() => ({ ok: false as const, problem: 'network' as const, message: 'Figma couldn’t be reached. Try again.' }));
    if (!current() || getState().snapshot?.workspaceKey !== opening) return { ok: false, problem: 'gone' };
    if (!got.ok) return got;
    const done = await insertFrame(got.node, opening, 'link', ready);
    return done.ok ? done : { ok: false, problem: done.place ? 'place' : 'frame', message: done.message };
  } finally {
    importing = false;
  }
}
