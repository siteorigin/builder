import {
  appliesLanded,
  leavingEnded,
  refusedTarget,
  retainRefused,
  savesInFlight,
  settle,
  type Refocusable,
  type Settled
} from './pending';
import {
  api,
  confirmDialog,
  copyTextAction,
  editRunStatus,
  getConfirm,
  getState,
  interruptHistory,
  keepUnsentAnswer,
  markDraft,
  pendingConfirms,
  setState,
  toast,
  useStore
} from '../store';
import { clearKeptDrafts, goneNotice, keptDraftKey, pruneKeptDrafts } from './kept-drafts';
import { discardDraftCopies, dropDraftCopy, resumeDraftCopies, unparkDraftCopies, writeDraftCopiesNow } from './draft-copies';

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Wait (half a second at most) for the editor to take input again: a dialog closing, or a leave's hold ending, gives it
 *  back over the next renders, and focus cannot land in an inert editor. Whether it does: another dialog still open
 *  (an export over the leave question) keeps it. */
async function editorTakesInput(): Promise<boolean> {
  const inert = () => !!document.getElementById('root')?.inert || !!document.querySelector<HTMLElement>('.editor')?.inert;
  for (let i = 0; i < 50 && inert(); i++) await wait(10);
  return !inert();
}

/**
 * Go to text a field refused and keeps, not saved: the field, its panel shown and its section opened when they are
 * closed, or its place once the field has gone. `target` is the one a settle found (an export it stopped); by default, the
 * first that can be gone back to (the toolbar's Not saved). Once the dialog it was chosen in has let the editor go, and
 * not at all while another dialog keeps it: nothing behind that dialog is opened or closed.
 */
export async function goToRefused(target?: Refocusable | null): Promise<void> {
  if (!refusedTarget(target)) return;
  if (!(await editorTakesInput())) return;
  refusedTarget(target)?.focus();
}

/** Settle edits against the real page: a field being typed in commits by losing focus, as it always has on an
 *  explicit save. Focus anywhere else (a Layers row, a button) stays put; an inline edit on the canvas is
 *  handed back by message instead. `hold` stops new input once that is done; `barrier` is waited for last.
 *  `leaving`: the settle is for leaving the project (see isLeaving). */
export function settleEdits(hold?: () => void, barrier?: () => Promise<boolean>, leaving = false): Promise<Settled> {
  return settle({
    leaving,
    blur: () => {
      const el = document.activeElement;
      if (el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) el.blur();
    },
    hold,
    wait,
    barrier
  });
}

/** Cmd/Ctrl+S: commit the field being typed in, wait for every change to land, then for the project's queued
 *  writes to reach the disk. The notice only describes that moment, in the project it was asked in: a change
 *  that failed (already explained), a new edit started meanwhile, another project open by then, or AI changes
 *  still being made (Stop takes them back) means no notice. */
export async function saveNow() {
  const opening = getState().snapshot?.workspaceKey;
  const { problems, finish } = await settleEdits(undefined, () => api.project.flush(opening));
  finish();
  const s = getState();
  // A save that failed earlier still stands (the toolbar shows it): this one saved nothing to make it untrue.
  if (s.snapshot?.saveFailure && s.snapshot.workspaceKey === opening) {
    if (!problems.length)
      toast(
        s.snapshot.saveFailure.kind === 'unfinished'
          ? 'A save did not finish. Choose Retry in Project health to finish it.'
          : 'A change could not be saved. Project health says what to do.',
        'error'
      );
    return;
  }
  if (!problems.length && !s.drafting && !s.leaving && !savesInFlight() && !editRunStatus(s) && s.snapshot?.workspaceKey === opening)
    toast('All changes are saved on this computer.', 'success');
}

let holdTimer: ReturnType<typeof setTimeout> | null = null;
/** From the moment leaving starts until the project has gone (stopping the preview can take a few seconds),
 *  the editor takes no input and shortcuts do nothing: an edit made then could escape the save, or be lost.
 *  Keep editing ends the hold, and so do the project closing and a close that failed. */
function holdEditing() {
  if (holdTimer) clearTimeout(holdTimer);
  holdTimer = null;
  if (!getState().leaving) setState({ leaving: true });
}
/** Leaving was agreed: the project closes next. A long timeout ends the hold in case it never does. */
function leaveAgreed() {
  keepUnsentAnswer();
  if (holdTimer) clearTimeout(holdTimer);
  holdTimer = setTimeout(() => {
    // The project has not gone yet (a switch that stopped short, or a quit still waiting on other work): what was
    // discarded stays so, and what is typed from now on is kept again.
    unparkDraftCopies();
    setState({ leaving: false });
  }, 60000);
}
export function endEditingHold() {
  if (holdTimer) clearTimeout(holdTimer);
  holdTimer = null;
  // Leaving was called off (Keep editing, or the close failed): fields keep copies of what they hold again.
  resumeDraftCopies();
  if (getState().leaving) setState({ leaving: false });
}

const LEAVE_QUESTION = 'Leave without your last change?';

/** Bumped when the project closes: a leave still settling for it no longer holds input or asks anything. */
let closedCount = 0;
export function projectClosed() {
  closedCount++;
  leavingEnded();
  endEditingHold();
  forgetKeptDrafts();
  // A question about the project that just went away has nothing left to decide.
  for (const q of [...pendingConfirms()]) if (q.title === LEAVE_QUESTION) q.resolve(null);
}

/** Text kept for being too long belongs to the opening it was typed in: once that has gone (leaving it was agreed,
 *  or another opening replaced it), the text goes, and so does what it held open. */
export function forgetKeptDrafts() {
  for (const field of clearKeptDrafts()) {
    markDraft(keptDraftKey(field), false);
    retainRefused(keptDraftKey(field), null);
  }
}

// Text kept for a page, image or row the project no longer has (removed here, by the AI, or by an Undo) goes, and
// is offered to copy: no field can show it again, so nothing should stay open for it. Not while the AI runs: what
// it removes comes back if it is stopped, so the check waits for the run to end.
useStore.subscribe((s, prev) => {
  if (!s.snapshot || s.snapshot.aiBusy) return;
  if (s.snapshot.state === prev.snapshot?.state && !prev.snapshot?.aiBusy) return;
  for (const [field, draft] of pruneKeptDrafts()) {
    markDraft(keptDraftKey(field), false);
    // Offered to copy now, so its copy kept for a crash goes with it (the key is the field's place; see keptField).
    const opening = `${s.snapshot.workspaceKey ?? ''}|`;
    if (field.startsWith(opening)) dropDraftCopy(`field:${field.slice(opening.length)}`);
    retainRefused(keptDraftKey(field), null);
    // Nothing typed (a refused empty or blank draft) is nothing lost, so nothing is reported or offered to copy.
    const gone = goneNotice(draft.name ?? '', draft.text);
    if (gone) toast(gone, 'error', copyTextAction(draft.text, draft.name ? `Edit ${draft.name}` : 'Something you typed'));
  }
});

/** Close the project from the editor (Close Project, New project, a project to trust). The main process asks
 *  prepareToLeave first. A close that fails gives the editor back, and says why. */
export function closeProject(): Promise<{ ok: boolean }> {
  return api.projects.close().then(
    (r) => {
      if (!r.ok) endEditingHold();
      return r;
    },
    (e: unknown) => {
      endEditingHold();
      toast(`The project could not be closed${e instanceof Error && e.message ? `: ${e.message}` : '.'}`, 'error');
      return { ok: false };
    }
  );
}

/**
 * The canvas's kept drafts (lib/canvas-drafts, #3839), handed over when the editor loads that module: Welcome, which
 * never has any, never evaluates the editing it checks them with (#958).
 */
let canvasDrafts: { refusalMark: () => number; dropUnsaved: (since: number) => void } | null = null;
export const provideCanvasDrafts = (drafts: NonNullable<typeof canvasDrafts>): void => void (canvasDrafts = drafts);

/**
 * The app is about to leave the project (Close Project, another project, closing the window, quitting). Save
 * what is being typed, as an explicit save does. If something cannot be saved, ask: keep editing (the field
 * comes back with its text) or leave without it. Resolves whether the project may be left. `asking` is called
 * before the question, so the app waits for the author rather than for the page.
 */
export async function prepareToLeave(asking: () => void): Promise<boolean> {
  // Undo and Redo pressed and not sent yet are not taken on the way out (#4058).
  interruptHistory();
  const active = document.activeElement;
  const before = active instanceof HTMLElement && active !== document.body ? active : null;
  // Everything here belongs to this project: once it has closed (the app stopped waiting for this page), a
  // late settle takes no hold and asks nothing, so the next project is never frozen by it.
  const closedAt = closedCount;
  const current = () => closedCount === closedAt;
  const mark = canvasDrafts?.refusalMark() ?? 0;
  const { problems, refused, finish } = await settleEdits(() => current() && holdEditing(), undefined, true);
  if (!current()) {
    finish();
    return false;
  }
  if (!problems.length) {
    leaveAgreed();
    // Nothing a field counts as unsaved is left. What the page still holds that no field counts (code in a dialog that
    // keeps its form for its next opening) is written as it is, for the next opening of the project; saved text's copies
    // go as their saves land, first.
    await appliesLanded();
    await wait(0);
    await writeDraftCopiesNow();
    finish();
    return true;
  }
  // One question at a time: with another one open, the project stays open until that is answered.
  if (getConfirm()) {
    endEditingHold();
    finish();
    toast('Answer the open question first, then try again.', 'error');
    return false;
  }
  asking();
  const choice = await confirmDialog({
    title: LEAVE_QUESTION,
    body: problems.join(' '),
    details: [
      { kind: 'keep', text: 'Everything else you changed is saved.' },
      { kind: 'final', text: 'Leaving now discards that text for good.' }
    ],
    confirmLabel: 'Leave without it',
    cancelLabel: 'Keep editing',
    tone: 'caution',
    icon: 'leave'
  });
  if (!current()) {
    finish();
    return false;
  }
  if (choice === true) {
    // Discarded for good, as the question says: text typed on the canvas and kept through a crash goes with it.
    canvasDrafts?.dropUnsaved(mark);
    leaveAgreed();
    // Left without it: what was not saved is discarded for good, on disk too, so a quit right after never brings it back.
    await discardDraftCopies();
    finish();
    return true;
  }
  // Back to the field that refused its text (or where focus was), once the dialog and the hold have gone
  // (focus cannot land in an inert editor), and before the dialog puts focus anywhere else.
  endEditingHold();
  // The refused field is gone back to only once the editor takes input (another dialog still open, an export, keeps it,
  // and nothing behind that is opened); where focus was is returned to, in that dialog only while nothing there has it.
  const ready = await editorTakesInput();
  const free = ready || !document.activeElement || document.activeElement === document.body;
  const back = (ready ? refusedTarget(refused) : null) ?? (free && before?.isConnected ? before : null);
  back?.focus();
  finish();
  return false;
}
