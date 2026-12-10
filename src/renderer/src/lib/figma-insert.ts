/**
 * Insert's Import from Figma (#5377, #5378): a frame from a saved JSON export the author chooses, or fetched from Figma
 * by its link with the author's saved access token, goes in where a section goes now, as editable Stacks, Rows,
 * headings, paragraphs and, for a frame fetched by its link, its pictures as Images and background pictures (#5383),
 * in one change with one Undo that takes those pictures out of Assets again. What it left out is said beside the
 * Undo, by layer name.
 */
import { refuseLocked } from '@engine/locks';
import type { ElementRef } from '@shared/types';
import type { FigmaFetchProblem } from '@shared/api';
import { figmaFeedback, figmaImportOps, type FigmaImages, type FigmaSource } from '@shared/figma-import';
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
/** Said when the AI is changing the project, which takes no other edit until it stops. */
export const FIGMA_AI_BUSY = 'The AI is making changes. Stop it, then import the frame.';

let importing = false;

/** Where a section goes now, in the project as this window has it. */
const placeNow = () => {
  const s = getState();
  return insertionPoint('section', s.selection, s.snapshot, undefined, s.slotTarget);
};

/**
 * Why no frame can go in now, with how it is said (nowhere at all is news, a refusing place an error), or null: asked
 * before a file is chosen or Figma is asked, and again before the frame is committed.
 */
function placeProblem(): { message: string; kind: 'info' | 'error' } | null {
  const at = placeNow();
  if (!at) return { message: FIGMA_NO_PLACE, kind: 'info' };
  const snap = getState().snapshot;
  if (!snap) return { message: FIGMA_NO_PLACE, kind: 'info' };
  if (snap.aiRunId) return { message: FIGMA_AI_BUSY, kind: 'error' };
  // A place that takes no container (a slot for text, or one that is full) says why.
  const refused = placeRefusal(snap.state, at, { primitive: 'stack' });
  if (refused) return { message: refused, kind: 'error' };
  // As does one that is locked, as the engine would refuse the frame's first insert there.
  try {
    refuseLocked(snap.state, {
      type: 'node.insert',
      newNodeId: 'figma-frame',
      owner: at.owner,
      parentId: at.parentId,
      ...(at.slot !== undefined ? { slot: at.slot } : {}),
      ...(at.index !== undefined ? { index: at.index } : {}),
      primitive: 'stack'
    });
  } catch (e) {
    return { message: (e as Error).message, kind: 'error' };
  }
  return null;
}

/**
 * Plan `json`'s frame where a section goes now, as things stand (the author may have selected something else while it
 * was chosen or fetched), and commit it once against the revision it was planned on. Refused with why, inserting
 * nothing, when there is no place or the frame can't be imported. `ready` runs once it is planned, before the commit.
 * `images` are the Assets its pictures were downloaded into, whose records the main process adds in the same change.
 */
async function insertFrame(
  json: unknown,
  opening: string,
  from: FigmaSource,
  ready?: () => void,
  images?: FigmaImages
): Promise<{ ok: true; entryId?: string } | { ok: false; message: string; kind: 'info' | 'error'; place: boolean }> {
  const problem = placeProblem();
  if (problem) return { ok: false, ...problem, place: true };
  const snap = getState().snapshot!;
  const at = placeNow()!;
  const plan = figmaImportOps(json, at, from, images);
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

/**
 * Why a frame by link didn't go in, for the Import from Figma dialog to say beside what the author fixes. `kept`: a token
 * typed for it is now the saved one.
 */
export type FigmaLinkRefusal = { ok: false; problem: FigmaFetchProblem | 'place'; message: string; kept?: boolean };

/**
 * Fetch the frame `link` names from Figma, with `token` when one was just typed or else the saved one, and insert it
 * where a section goes now. Where it can't go (nowhere, a locked place, the AI at work) is said before Figma is asked: a
 * read Figma may count against a monthly limit. `signal` is the dialog that asked giving up (it closed, or asked
 * again): the fetch is called off, nothing is inserted, and another import may start at once. A reply for a project no
 * longer open inserts nothing either. `ready` runs once the frame is planned and its place checked again, just before it
 * is committed: the dialog closes there, and what the commit says is toasted as for a file.
 */
export async function importFigmaLink(
  link: string,
  { token, signal, ready }: { token: string | null; signal: AbortSignal; ready: () => void }
): Promise<{ ok: true; entryId?: string } | FigmaLinkRefusal | { ok: false; problem: 'gone' }> {
  if (importing) return { ok: false, problem: 'busy', message: FIGMA_BUSY };
  const opening = getState().snapshot?.workspaceKey;
  if (!opening || signal.aborted) return { ok: false, problem: 'gone' };
  const early = placeProblem();
  if (early) return { ok: false, problem: 'place', message: early.message };
  importing = true;
  // Given up while Figma is asked: the request is called off there too, so the next may start at once.
  let fetching = true;
  const gone = new Promise<null>((resolve) =>
    signal.addEventListener(
      'abort',
      () => {
        if (fetching) void api.figma.cancelFetch().catch(() => undefined);
        resolve(null);
      },
      { once: true }
    )
  );
  try {
    const got = await Promise.race([
      api.figma
        .fetchFrame(link, token, opening)
        .catch(() => ({ ok: false as const, problem: 'network' as const, message: 'Figma couldn’t be reached. Try again.' })),
      gone
    ]);
    fetching = false;
    if (!got || signal.aborted || getState().snapshot?.workspaceKey !== opening) return { ok: false, problem: 'gone' };
    if (!got.ok) return got;
    const done = await insertFrame(got.node, opening, 'link', ready, got.images);
    return done.ok
      ? done
      : { ok: false, problem: done.place ? 'place' : 'frame', message: done.message, ...(got.kept ? { kept: true } : {}) };
  } finally {
    importing = false;
  }
}
