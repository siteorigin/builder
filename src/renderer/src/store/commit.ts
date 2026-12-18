/** How an edit of the author's is made: checked against what they saw, sent, and held or refused when it can't be saved. */
import { typedText as readAsTyped } from '@shared/typed-text';
import type { ProjectSnapshot } from '@shared/api';
import type { ApplyResult, EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { activeWorkspace } from '../lib/workspace';
import type { RenameLabel } from '../lib/page-navigation';
import { trackApply, type ApplyOutcome } from '../lib/pending';
import { picksSoFar } from '../lib/pick-gate';
import {
  checkHeld,
  fieldKey,
  publisherOnlyChange,
  readFields,
  sameValue,
  savedRowName,
  shownField,
  tableRowNameEdit,
  tableStep,
  whereOf
} from '@shared/held';
import { liveDelivery } from '@shared/remote-snapshot';
import type { PendingRename, KeptDraftRef, RenameOffer } from './types';
import { api } from './api';
import { getState, setState, useStore } from './instance';
import { inPageEditor } from './workspace';
import {
  toastMark,
  fieldOf,
  copyTextAction,
  saidElsewhere,
  toastHere,
  toast,
  refusedEditText,
  refusesValue,
  isOneField,
  toastRefusal,
  refusalFieldOf,
  retireCopyOffers,
  retireRefusals,
  errorText
} from './toasts';
import { checked, refusalSink, draft, type CheckedCommit, type CheckedOutcome } from './drafts';
import {
  inTurn,
  sendEdit,
  recordOwnRevision,
  forgetOwnRevisions,
  ownGestures,
  saveKind,
  heldNote,
  keptOnLeave,
  latestOwnSave,
  ownSaves,
  ownSince,
  ownSending,
  STALE_TRIES,
  refusalNote
} from './sending';
import { stopAiRun } from './conversations';
import {
  nextCommitSeq,
  newestCommit,
  holdEdit,
  applyHeld,
  heldById,
  HELD_MESSAGE,
  unshownTyped,
  uncertainFields,
  keepUnwritten,
  applyEdits,
  savedRename
} from './held';

/** Edits a change needs first, saved in the same batch: a section's new ID before the link that jumps to it. */
export interface PendingEdit {
  operations: EditOperation[];
  /** The project revision the edits were planned against: the batch is refused if the project has moved on. */
  expectedRevision?: number;
  /** Its own undo step, never joined to the field's last edit: a formatting command, as opposed to typing. */
  separate?: boolean;
}

/**
 * Apply operations through the shared command service. Returns per-op results or null on failure. With
 * `expectedRevision`, the batch applies only to the project as it was at that revision.
 */
export async function applyOps(
  operations: EditOperation[],
  label: string,
  coalesceKey?: string,
  expectedRevision?: number
): Promise<Array<Record<string, unknown>> | null> {
  const r = await commitOps(operations, label, coalesceKey, expectedRevision);
  return r ? (r.results ?? []) : null;
}

/**
 * Like `applyOps`, but returns the whole result: with the history entry the change made, for an Undo beside it.
 * `replanStale`: an edit planned against `expectedRevision` that finds the project has moved on is answered quietly,
 * with the refusal itself (`ok: false`), for the caller to plan again against the project's own copy.
 */
export async function commitOps(
  operations: EditOperation[],
  label: string,
  coalesceKey?: string,
  expectedRevision?: number,
  opts: { replanStale?: boolean; steps?: string[] } = {}
): Promise<(ApplyResult & { workspaceKey: string; from?: number }) | null> {
  // Asked for earlier and checked before it is applied (commitIfUnchanged), whose caller follows it until it lands.
  // Only such an edit is saved as steps (`steps`, one History step per operation: BuilderApi.project.apply).
  if (checked) return applyChecked(checked, operations, label, opts.steps ? { steps: opts.steps } : { coalesceKey }, expectedRevision);
  // Followed until it lands, so saving and leaving the project wait for it and hear if it failed.
  let landed!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((r) => (landed = r)));
  // Notices said before this edit was asked for (see retireCopyOffers).
  const asked = toastMark();
  const sink = refusalSink;
  const s = getState();
  // Where the choice was made: a refusal to choose again is said there (toastHere).
  const at = activeWorkspace(s);
  // A rename being committed goes with its typed edit, so whichever way that edit is held (now, when main answers
  // that the AI has just started, or because the title changed elsewhere) it carries the rename's offer.
  const typed = draft
    ? {
        base: draft.base ?? s.snapshot,
        text: draft.text,
        seq: nextCommitSeq(),
        check: !!draft.check,
        shown: draft.shown,
        review: !!draft.review,
        rename: renaming,
        control: draft.control,
        refused: draft.refused,
        saved: draft.saved,
        tentative: !!draft.tentative,
        kept: draft.kept,
        picks: picksSoFar()
      }
    : null;
  // This commit's place among the edits (see retireRefusals).
  const order = typed?.seq ?? nextCommitSeq();
  coalesceKey ??= draft?.coalesce;
  if (typed) newestCommit.set(fieldOf(typed.base?.workspaceKey, operations), typed.seq);
  // A tentative edit that cannot be written cleanly waits for the field to be left.
  const drop = () => {
    typed?.refused?.();
    landed({ ok: true });
    return null;
  };
  if (s.snapshot?.aiBusy) {
    if (typed?.tentative) return drop();
    landed({ ok: false, message: refuseWhileAiBusy(typed, operations, label) });
    return null;
  }
  // Typed while the AI ran: checked against what the author saw before it is applied, never blindly.
  if (typed?.check && typed.base) {
    const held = holdEdit(typed.base, operations, label, { text: typed.text, seq: typed.seq, rename: typed.rename, kept: typed.kept });
    if (held) {
      const id = held.id;
      if (id === null) landed({ ok: true });
      // A row left whose save reopening finishes loses nothing by leaving (#1435).
      else
        void applyHeld(id).then(() => {
          const left = heldById(id);
          landed(left && left.save !== 'unfinished' ? { ok: false, message: HELD_MESSAGE } : { ok: true });
        });
      return null;
    }
  }
  // A typed edit is written only while each field it writes holds what it held when typing began.
  const guard = typed && !opts.replanStale ? typedGuard(typed.base, operations) : null;
  const workspaceKey = s.snapshot?.workspaceKey ?? '';
  // Read by withTypedSaves until the window shows it. Those it shows by now, and a closed project's, are dropped.
  const unshown = typed ? { opening: workspaceKey, operations, revision: undefined as number | undefined } : null;
  if (unshown) {
    const shown = s.snapshot?.revision ?? 0;
    for (const e of unshownTyped)
      if (e.opening !== workspaceKey || (e.revision !== undefined && e.revision <= shown)) unshownTyped.delete(e);
    unshownTyped.add(unshown);
  }
  setState({ pendingSave: s.pendingSave + 1 });
  try {
    let r: ApplyResult;
    if (guard && typed) {
      const kept = await inTurn(
        guard.base.workspaceKey,
        () => writeTyped(guard, typed, operations, label, coalesceKey, expectedRevision),
        typed.text?.trim() ? { key: fieldKey(operations), label, text: typed.text } : null
      );
      if (kept.held) {
        if (typed.tentative) return drop();
        landed(kept.outcome);
        return null;
      }
      r = kept.result;
    }
    // Named by the opening of its project, so a change sent just as that project closes never lands in the next.
    else {
      const sent = sendEdit(
        expectedRevision === undefined ? { operations } : { operations, expectedRevision },
        { label, coalesceKey, opening: s.snapshot?.workspaceKey },
        typed?.text
      );
      // A choice of the author's (not typed) is followed until it is answered, so a field typed meanwhile can tell
      // the change it made from one made elsewhere (see writeTyped).
      const gesture = typed
        ? null
        : sent.then(
            (a) => {
              if (a.ok && workspaceKey) recordSaveAnswer(workspaceKey, a.revision);
            },
            () => undefined
          );
      // Only a choice of who publishes the site is waited for: no other save can explain a publisher changed meanwhile.
      const publishing = operations.some((op) => op.type === 'site.update' && op.identity !== undefined);
      const gestures = gesture && publishing && workspaceKey ? (ownGestures.get(workspaceKey) ?? new Set<Promise<unknown>>()) : null;
      if (gesture && gestures) {
        ownGestures.set(workspaceKey, gestures.add(gesture));
        void gesture.then(() => {
          gestures.delete(gesture);
          if (!gestures.size && ownGestures.get(workspaceKey) === gestures) ownGestures.delete(workspaceKey);
        });
      }
      r = await sent;
    }
    if (!r.ok && opts.replanStale && r.error?.code === 'STALE_REVISION') {
      landed({ ok: true });
      return { ...r, workspaceKey };
    }
    const delivery = r.ok ? null : liveDelivery(r.error);
    const field = fieldOf(workspaceKey, operations);
    // A save of the field that may have reached the host (#4650): whatever is held of the field until one lands may
    // repeat it, so it is never sent again on its own.
    if (delivery === 'uncertain') uncertainFields.add(field);
    else if (r.ok) uncertainFields.delete(field);
    if (!r.ok && typed?.tentative) return drop();
    // Refused because a live session's connection let it down (#4650): a typed field edit is held, to send once the
    // connection is back, rather than offered only to copy.
    if (delivery && typed?.base) {
      const held = holdEdit(typed.base, operations, label, {
        text: typed.text,
        seq: typed.seq,
        cause: 'offline',
        rename: typed.rename,
        kept: typed.kept,
        uncertain: uncertainFields.has(field)
      });
      if (held) {
        landed(held.id === null ? { ok: true } : { ok: false, message: HELD_MESSAGE });
        return null;
      }
    }
    if (!r.ok) {
      // The AI started between the last snapshot and this edit.
      const message =
        r.error?.code === 'BUSY'
          ? refuseWhileAiBusy(typed, operations, label)
          : r.error?.code === 'STALE_REVISION'
            ? 'The project changed while you were choosing. Choose again.'
            : (r.error?.message ?? 'That change could not be applied.');
      // The field the edit was made in may say why itself (see claimRefusals).
      const claimed =
        !!r.error &&
        r.error.code !== 'BUSY' &&
        r.error.code !== 'STALE_REVISION' &&
        !!sink?.({ code: r.error.code, message, details: r.error.details });
      // Refused by a live session's host or its pause (#1318): what was typed is offered back to copy, never only dropped.
      const copy =
        r.error?.code === 'CANCELLED' && typed?.text?.trim()
          ? copyTextAction(typed.text, label, { operations, opening: workspaceKey })
          : undefined;
      if (r.error?.code !== 'BUSY' && !claimed && !saidElsewhere(r.error)) {
        if (r.error?.code === 'STALE_REVISION') toastHere(message, at);
        // Named, since it stays until dismissed: once the field has moved on, it still says which edit it was (#5819).
        else if (copy) toast(refusedEditText(label, message), 'error', copy);
        else if (refusesValue(r.error) && typed?.base && isOneField(typed.base, operations))
          toastRefusal(message, refusalFieldOf(workspaceKey, operations), typed.seq);
        else toast(message, 'error');
      }
      // Not written to the project's folder: what was typed is kept, to copy (or try again), never only put back. One
      // whose documents landed is on the page already.
      const save = saveKind(r.error);
      const kept = save && save !== 'landed' && typed?.base ? keepUnwritten(typed, operations, label, heldNote(r.error, save), save) : null;
      // Leaving loses nothing of one reopening finishes (or whose documents landed), so a leave waiting on it never says
      // it would, and the field it was typed in keeps nothing of it.
      const lost = !keptOnLeave(r);
      if (r.error?.code !== 'BUSY' && lost) typed?.refused?.();
      landed(lost ? (kept ?? { ok: false, message }) : { ok: true });
      return null;
    }
    if (unshown) unshown.revision = r.revision;
    landed({ ok: true });
    // An edit refused before, made now: nothing of it is left to copy (#5819).
    retireCopyOffers(workspaceKey, operations, asked);
    retireRefusals(workspaceKey, operations, order);
    typed?.saved?.(r.revision);
    return { ...r, workspaceKey };
  } catch (e) {
    if (typed?.tentative) return drop();
    // Main did not answer with the save's fate: what was typed is kept all the same, in case it never landed.
    const why = errorText(e);
    const message = `That change could not be saved${why ? `: ${why}` : '.'}`;
    toast(message, 'error');
    const kept = keepUnwritten(typed, operations, label, message);
    typed?.refused?.();
    landed(kept.ok ? kept : { ok: false, message });
    return null;
  } finally {
    // Refused, held or dropped: the project never took it.
    if (unshown && unshown.revision === undefined) unshownTyped.delete(unshown);
    setState({ pendingSave: Math.max(0, getState().pendingSave - 1) });
  }
}
/** The latest typed save of this window's own, with the project as it was written to (sent on its revision): what it left
 *  in its field is read from that only when a later edit of the field needs it (savedFields). Only the latest is kept. */
let lastTypedSave: { field: string; revision: number; from: ProjectState; operations: EditOperation[] } | null = null;

/** Ignore late answers from a previous opening. A typed or checked save may be ahead of the screen. */
function recordSaveAnswer(opening: string, revision: number, ahead = false): boolean {
  if (getState().snapshot?.workspaceKey !== opening) return false;
  if (ahead) latestOwnSave.set(opening, Math.max(revision, latestOwnSave.get(opening) ?? -1));
  recordOwnRevision(opening, revision);
  return true;
}

// These answers are useful only in the opening that sent them. In particular, lastTypedSave owns a
// whole copy of the project. Saves still on their way keep their place in the queue until they settle.
useStore.subscribe((next, before) => {
  if (!before.snapshot || before.snapshot.workspaceKey === next.snapshot?.workspaceKey) return;
  newestCommit.clear();
  unshownTyped.clear();
  lastTypedSave = null;
  forgetOwnRevisions();
});

/** Whether every field read holds what a save left in it (savedFields). */
const sameFields = (current: unknown[], saved: unknown[] | null) =>
  !!saved && saved.length === current.length && current.every((v, i) => sameValue(v, saved[i]));

/**
 * What the latest typed save of this window's own (lastTypedSave) left in the fields `operations` write, when it is the
 * save of that field that made `revision`: read from the project it was written to with its operations applied, as main
 * applies them. Null when that cannot be told: a later edit of the field is then never taken as written over only the
 * author's own.
 */
function savedFields(field: string, revision: number, operations: EditOperation[]): unknown[] | null {
  const save = lastTypedSave;
  if (!save || save.field !== field || save.revision !== revision) return null;
  // The engine comes with the editor (editor-entry.ts), which a save from an open project has loaded.
  if (!applyEdits) return null;
  try {
    const reads = readFields(applyEdits(save.from, save.operations).state, operations);
    return reads && reads.every((r) => r.found) ? reads.map((r) => (r.found ? r.value : undefined)) : null;
  } catch {
    return null;
  }
}

/** A typed edit's fields as they were when typing began: what it is checked against before it is written. */
function typedGuard(base: ProjectSnapshot | null, operations: EditOperation[]): { base: ProjectSnapshot; before: unknown[] } | null {
  if (!base) return null;
  const reads = readFields(base.state, operations);
  // Not an edit of fields that can be read back: written as it is.
  if (!reads || reads.some((r) => !r.found)) return null;
  return { base, before: reads.map((r) => (r.found ? r.value : undefined)) };
}

/**
 * Write a typed edit only while every field it writes still holds what it held when the author began typing
 * (`guard.base`). The project may have moved on meanwhile (a file saved outside the app, say): a change to other
 * fields stays and the edit is written beside it, but a field that changed is never written over. The edit is
 * held instead, beside the newer value, for the author to replace it or not. Checked on this window's copy of the
 * project first, and on the project's own once that copy proves to be behind (the write is refused as stale, or the
 * file was saved outside the app before the app read it).
 */
async function writeTyped(
  guard: { base: ProjectSnapshot; before: unknown[] },
  typed: {
    text: string | null;
    seq: number;
    shown?: string;
    review: boolean;
    rename: PendingRename | null;
    control?: object;
    tentative?: boolean;
    kept?: KeptDraftRef;
    /** Where the picks had got to when it was made (sendEdit sends only those picked before it). */
    picks?: number;
  },
  operations: EditOperation[],
  label: string,
  coalesceKey: string | undefined,
  /** The revision the caller built the edit on (the image focus editor builds on the value it reads then): the edit
   *  applies only there, and a refusal is the caller's to answer. */
  expected?: number
): Promise<{ held: true; outcome: ApplyOutcome } | { held: false; result: ApplyResult }> {
  const { base, before } = guard;
  const hold = (opts: Parameters<typeof holdEdit>[3]): { held: true; outcome: ApplyOutcome } => {
    // A tentative edit is never held: the field still has it, and sends it again as it is left.
    if (typed.tentative) return { held: true, outcome: { ok: true } };
    const held = holdEdit(base, operations, label, {
      text: typed.text,
      seq: typed.seq,
      cause: 'elsewhere',
      rename: typed.rename,
      kept: typed.kept,
      ...opts
    });
    // Nothing to hold: the author has committed the same field again since.
    return { held: true, outcome: held && held.id === null ? { ok: true } : { ok: false, message: HELD_MESSAGE } };
  };
  const field = fieldOf(base.workspaceKey, operations);
  let snap: ProjectSnapshot | null = getState().snapshot;
  // A save of this window's own (the one just ahead in turn) has landed, and the window has not heard of it yet: the
  // fields are checked on the project's own copy, which has it (a table row named by the cell saved ahead).
  if (snap?.workspaceKey === base.workspaceKey && (latestOwnSave.get(base.workspaceKey) ?? -1) > snap.revision) {
    try {
      snap = await api.project.snapshot();
    } catch {
      // Checked on this window's copy: a write it is behind for is refused as stale, and checked again then.
    }
  }
  let waited = 0;
  for (let tries = 0; ; tries++) {
    // The project closed (or another opened): sent as it is, for the project to refuse.
    if (!snap || snap.workspaceKey !== base.workspaceKey)
      return {
        held: false,
        result: await sendEdit({ operations }, { label, coalesceKey, opening: base.workspaceKey }, typed.text, typed.picks)
      };
    if (snap.revision !== base.revision || typed.review) {
      const check = checkHeld(snap.state, operations, before);
      if (check.kind === 'gone') return hold({ phase: 'gone', note: check.what });
      const current =
        check.kind === 'changed' ? check.current : (readFields(snap.state, operations) ?? []).map((r) => (r.found ? r.value : undefined));
      // Changed only by the author's own save of this field, which typing began before this window heard of, and
      // nothing since: nothing they did not see is lost.
      // The only change since the base is that save, so nothing else it reads (a route a link names, say) moved.
      // A save typed in another control of the same field (the SEO view's, while the writer's held text too long to
      // save) is not one the author saw from here: the edit waits for them to choose.
      const save = ownSaves.get(field);
      const own = save && (!save.control || !typed.control || save.control === typed.control) ? save.revision : undefined;
      // Or saved from this control as the author paused, with every save since the base this window's own (the post's text,
      // saved in turn while its excerpt was typed, #3138): written over only while the field holds exactly what that save
      // left there, which is what the author typed and saw.
      const ownOnly =
        own !== undefined &&
        ((own === base.revision + 1 && own === snap.revision) ||
          (check.kind === 'changed' &&
            own > base.revision &&
            own <= snap.revision &&
            ownSince(base.workspaceKey, base.revision, snap.revision) &&
            sameFields(current, savedFields(field, own, operations))));
      // Tab can start the next cell before this window hears that it saved the row's first cell.
      const rowName = check.kind === 'changed' ? tableRowNameEdit(operations, before, current) : null;
      const rowNameSave = rowName ? ownSaves.get(fieldOf(base.workspaceKey, [rowName])) : undefined;
      const ownRowName =
        rowName &&
        rowNameSave &&
        rowNameSave.revision > base.revision &&
        rowNameSave.revision <= snap.revision &&
        savedRowName(rowNameSave.text, rowName, snap.state);
      // Changed only in who publishes the site, by the author's own choice (Published by, chosen just before typing
      // began, #2156): every save since the base is this window's own, and the fields typed still hold what they did.
      const publisherOnly = check.kind === 'changed' && publisherOnlyChange(snap.state, operations, before, current);
      const ownPublisher = publisherOnly && ownSince(base.workspaceKey, base.revision, snap.revision);
      // Typed over text the page showed before it caught up: written only while the field holds just that text.
      // Its lines kept: text typed over other lines (a multiline field, #6329) is typed over other text.
      const words = (t: string) => readAsTyped(t, true);
      const now = operations.length === 1 ? shownField(operations[0], current[0]) : null;
      const asShown = typed.shown !== undefined && typeof now === 'string' && words(now) === words(typed.shown);
      // Changed by a save of this field sent as the author paused, from the same control, that has not been answered yet
      // (its project already here): checked again once it is, when it counts as the author's own. Only those: any other
      // edit is held at once, as it always has been, so a live session that ends meanwhile still finds it.
      const sending = [...(ownSending.get(field) ?? [])].filter((o) => !o.control || !typed.control || o.control === typed.control);
      if (!typed.review && check.kind === 'changed' && !ownOnly && !ownRowName && !ownPublisher && sending.length && waited++ < 3) {
        await Promise.all(sending.map((o) => o.sent));
        snap = getState().snapshot;
        tries--;
        continue;
      }
      // Likewise a publisher changed by a choice of this window's that has not been answered yet (its project already here).
      const gestures = [...(ownGestures.get(base.workspaceKey) ?? [])];
      if (!typed.review && publisherOnly && !ownPublisher && gestures.length && waited++ < 3) {
        await Promise.all(gestures);
        snap = getState().snapshot;
        tries--;
        continue;
      }
      if (typed.review ? !asShown : check.kind === 'changed' && !ownOnly && !ownRowName && !ownPublisher)
        return hold({ phase: 'changed', current });
    }
    // Answered once its answer is recorded (ownSaves), so an edit waiting on it reads that.
    let answered!: () => void;
    const mine = { sent: new Promise<void>((done) => (answered = done)), control: typed.control };
    const all = ownSending.get(field) ?? new Set();
    if (typed.tentative) ownSending.set(field, all.add(mine));
    const settled = () => {
      all.delete(mine);
      if (!all.size && ownSending.get(field) === all) ownSending.delete(field);
      answered();
    };
    let r: ApplyResult;
    try {
      r = await sendEdit(
        { operations, expectedRevision: expected ?? snap.revision },
        { label, coalesceKey, opening: base.workspaceKey },
        typed.text,
        typed.picks
      );
    } catch (e) {
      settled();
      throw e;
    }
    if (r.ok) {
      if (recordSaveAnswer(base.workspaceKey, r.revision, true)) {
        const [op] = operations;
        const text = operations.length === 1 && tableStep(op)?.action === 'setCell' ? typed.text : null;
        ownSaves.set(field, { revision: r.revision, text, control: typed.control });
        // Read again only for a save sent on `snap`'s own revision (never one of the caller's).
        lastTypedSave = expected === undefined ? { field, revision: r.revision, from: snap.state, operations } : null;
      }
      settled();
      return { held: false, result: r };
    }
    settled();
    const code = r.error?.code;
    // Built on a revision of the caller's: its refusal is the caller's to answer.
    if (expected !== undefined || (code !== 'STALE_REVISION' && code !== 'CONFLICT')) return { held: false, result: r };
    // This window's copy is behind (an earlier save of its own it has not heard of yet, a switch flipped meanwhile, a
    // file saved outside the app): read the project's own, check the fields on it again, and send on its revision.
    if (tries < STALE_TRIES && (code === 'STALE_REVISION' || r.error?.recoverable)) {
      // Saved outside the app since the app last read it: read it now, then check again.
      if (code === 'CONFLICT') await api.project.reloadFromDisk().catch(() => undefined);
      try {
        snap = await api.project.snapshot();
      } catch (e) {
        // Never written without the check: kept, with why, for the author to try again.
        return hold({ phase: 'failed', note: `The project could not be read to check your edit: ${errorText(e)}` });
      }
      continue;
    }
    // Refused because an earlier save did not finish (kept to copy, and to save again once Retry finishes that save), or
    // stopped part way through a save Retry or a reopen finishes (kept to copy).
    const save = saveKind(r.error);
    if (save === 'blocked' || save === 'unfinished') return hold({ phase: 'failed', note: heldNote(r.error, save), save });
    // Still refused (a file in conflict, one that cannot be read, a project that kept changing): kept, with why, so
    // nothing typed is lost.
    return hold({ phase: 'failed', note: refusalNote(r.error, 'That change could not be saved.') });
  }
}

/** A typed field edit is held for the author to apply once the AI stops; anything else is refused. Returns
 *  what became of it, for a save or a leave that is waiting on it. */
function refuseWhileAiBusy(
  typed: { base: ProjectSnapshot | null; text: string | null; seq: number; rename: PendingRename | null; kept?: KeptDraftRef } | null,
  operations: EditOperation[],
  label: string
): string {
  if (typed?.base && holdEdit(typed.base, operations, label, { text: typed.text, seq: typed.seq, rename: typed.rename, kept: typed.kept }))
    return HELD_MESSAGE;
  // With AI features off (#3385) the request is already stopping, its changes being undone: nothing to stop.
  const off = getState().settings?.ai?.enabled === false;
  // Stopped already, what it finished being checked and kept (#6943): undoing that is for the chat's own button.
  const keeping = getState().runKeeping;
  const message = off
    ? 'The AI’s last changes are being undone. Edit again in a moment.'
    : keeping
      ? 'The AI is stopping and its changes are being checked. Edit again in a moment.'
      : 'The AI is making changes. To edit manually, stop it and undo them, or wait for it to finish.';
  // The notice outlives the request, so its stop is offered only for a request it can name, never a later one.
  const stops = off || keeping ? undefined : getState().snapshot?.aiRunId;
  toast(message, 'error', stops ? { label: 'Stop and undo', stops, run: () => void stopAiRun(stops) } : undefined);
  return message;
}
/** The rename renamePage is committing, during its call to commitOps, which hands it to the typed edit it makes. */
let renaming: PendingRename | null = null;

/**
 * Rename a page as the author typed it (from Pages or the inspector; called inside the typed edit's commitDraft), then
 * offer to bring along the labels that still say its old name. `from` is the title the author renamed: when the page
 * was renamed from it moments ago and that offer is still open, the labels still say the name before that one.
 */
export function renamePage(pageId: string, from: string, title: string): Promise<unknown> {
  const opening = getState().snapshot?.workspaceKey ?? '';
  const prev = getState().renameOffer;
  const open = prev && prev.opening === opening && prev.pageId === pageId && prev.to === from ? prev : null;
  const original = open?.from ?? from;
  const route = open?.route ?? getState().snapshot?.state.pages[pageId]?.route ?? '';
  const offer: PendingRename = { opening, pageId, from: original, to: title, route, carried: !!open };
  const operations: EditOperation[] = [{ type: 'page.update', pageId, title }];
  // commitOps takes the rename with its typed edit before it awaits anything: an edit held while the AI works carries
  // the offer, shown once it is saved and dropped with it. A rename the project refused is not held, and offers nothing.
  renaming = original === title ? null : offer;
  let saved: ReturnType<typeof commitOps>;
  try {
    saved = commitOps(operations, `Rename page ${from} to ${title}`);
  } finally {
    renaming = null;
  }
  // Saved once the author has left the page editor (the title field left for Site settings), the offer waits for them
  // there (#4085).
  return saved.then((r) => {
    if (r?.ok && original !== title && r.workspaceKey === opening && getState().snapshot?.workspaceKey === opening)
      setState({ renameOffer: savedRename(offer, r) });
  });
}

/**
 * Update the labels the author picked on a rename's offer, against the project they were read from (`revision`). One
 * that has moved on meanwhile (a save landing just before, a field committed by leaving it for the button) is read
 * again, quietly: the picked labels it still has, saying what they said, are updated there, once, while the page
 * still has the name offered. Otherwise the card shows what there is now to choose from. True once they are updated.
 * Answered only in the page editor, where the card shows; an answer on its way finishes if the author leaves meanwhile.
 */
export async function updateRenameLabels(
  offer: RenameOffer,
  picked: ReadonlyArray<Pick<RenameLabel, 'key' | 'text' | 'op'>>,
  revision: number
): Promise<boolean> {
  if (!picked.length || getState().renameOffer !== offer || !inPageEditor(getState())) return false;
  const label = (n: number) => (n === 1 ? 'Update label to match page title' : 'Update labels to match page title');
  // Followed until it is answered, so saving or leaving the project waits for the second try too.
  let done!: (o: ApplyOutcome) => void;
  trackApply(new Promise<ApplyOutcome>((r) => (done = r)));
  try {
    let r = await commitOps(
      picked.map((l) => l.op),
      label(picked.length),
      undefined,
      revision,
      { replanStale: true }
    );
    if (r && !r.ok) {
      const { renameLabels } = await import('../lib/page-navigation');
      const now = await api.project.snapshot().catch(() => null);
      const page =
        now && now.workspaceKey === offer.opening && Object.hasOwn(now.state.pages, offer.pageId)
          ? now.state.pages[offer.pageId]
          : undefined;
      const chose = new Map(picked.map((l) => [l.key, l.text]));
      // Renamed again, or a label rewritten meanwhile: not what the author said yes to.
      const still =
        now && page?.title === offer.to && getState().renameOffer === offer
          ? renameLabels(now.state, offer.pageId, offer.also ? [offer.from, offer.also] : offer.from).filter(
              (l) => chose.get(l.key) === l.text
            )
          : [];
      r = still.length
        ? await commitOps(
            still.map((l) => l.op),
            label(still.length),
            undefined,
            now!.revision,
            { replanStale: true }
          )
        : null;
    }
    if (!r?.ok) return false;
    if (getState().renameOffer === offer) setState({ renameOffer: null });
    return true;
  } finally {
    done({ ok: true });
  }
}

/**
 * Apply `operations` after the edits they need first, as one batch and one undo step, against the revision the
 * edit was planned on. A batch that adds edits of its own is its own undo step, never merged into the last one.
 */
export function applyWith(edit: PendingEdit | undefined, operations: EditOperation[], label: string, coalesceKey?: string) {
  if (!edit) return applyOps(operations, label, coalesceKey);
  return applyOps(
    [...edit.operations, ...operations],
    label,
    edit.operations.length || edit.separate ? undefined : coalesceKey,
    edit.expectedRevision
  );
}

function applyChecked(
  c: CheckedCommit,
  operations: EditOperation[],
  label: string,
  history: { coalesceKey?: string; steps?: string[] },
  expectedRevision?: number
): Promise<(ApplyResult & { workspaceKey: string; from?: number }) | null> {
  // One edit per commit: a second one is never applied, checked or not.
  if (c.outcome) return Promise.resolve(null);
  // With the revision it was applied at (`from`), which the caller did not choose.
  let result: (ApplyResult & { workspaceKey: string; from?: number }) | null = null;
  const run = () =>
    checkAndApply(
      c,
      operations,
      label,
      history,
      expectedRevision,
      (r, from) => (result = { ...r, workspaceKey: c.base.workspaceKey, from })
    );
  // Takes its turn with the opening's typed saves (inTurn): a post's text saved as its fields save as the author pauses
  // would otherwise refuse them, or be refused by them, as stale until the tries run out (#3138). A check waits its turn
  // too, so it reads the project as the edits committed before it left it. Text waiting its turn is offered back to copy
  // if a live session's host ends it meanwhile.
  c.outcome = inTurn(c.base.workspaceKey, run, c.unsent);
  return c.outcome.then(() => result);
}

async function checkAndApply(
  c: CheckedCommit,
  operations: EditOperation[],
  label: string,
  history: { coalesceKey?: string; steps?: string[] },
  expectedRevision: number | undefined,
  done: (result: ApplyResult, from: number) => void
): Promise<CheckedOutcome> {
  const { base } = c;
  const reads = readFields(base.state, operations);
  if (!reads || reads.some((r) => !r.found)) return { kind: 'failed', message: 'That change could not be checked.' };
  const before = reads.map((r) => (r.found ? r.value : undefined));
  // Checked first against the project as this window has it. That copy can be behind: a refusal is made only
  // after checking the project itself, and a write sent from a copy that was behind is refused and checked again.
  let snap = getState().snapshot;
  let fresh = false;
  // A save of this window's own, ahead in turn, has landed and the window has not heard of it yet: checked on the
  // project's own copy, which has it, so the write is not sent on a revision already behind (see writeTyped).
  if (snap?.workspaceKey === base.workspaceKey && (latestOwnSave.get(base.workspaceKey) ?? -1) > snap.revision) {
    try {
      snap = await api.project.snapshot();
      fresh = true;
    } catch {
      // Checked on this window's copy: a write it is behind for is refused as stale, and checked again then.
    }
  }
  for (let tries = 0; ;) {
    if (!snap || snap.workspaceKey !== base.workspaceKey) return { kind: 'closed' };
    const check = checkHeld(snap.state, operations, before);
    const where = whereOf(check.kind === 'gone' ? base.state : snap.state, operations[0]);
    const refusal: CheckedOutcome | null = snap.aiBusy
      ? { kind: 'busy' }
      : check.kind === 'gone'
        ? { kind: 'gone', what: check.what, where }
        : // Edits planned against a revision (a section's new ID before the link to it) hold only for that revision.
          check.kind === 'changed' || (expectedRevision !== undefined && snap.revision !== expectedRevision)
          ? { kind: 'changed', where }
          : null;
    if (refusal && fresh) return refusal;
    // Nothing is written to refuse a check made on a copy that is behind, so it is made on the project's own.
    if (!refusal && c.checkOnly && fresh) return { kind: 'unchanged', where };
    if (!refusal && !c.checkOnly) {
      // Sent with what was typed for it, which a live session's host ending meanwhile offers back (see sendTyped).
      const r = await sendEdit(
        { operations, expectedRevision: snap.revision },
        { label, ...history, opening: base.workspaceKey },
        c.unsent?.text
      ).catch((e: unknown) => ({ ok: false as const, revision: 0, error: { code: 'FAILED' as const, message: errorText(e) } }));
      if (r.ok) {
        // The author's own save: a typed save in turn after it reads the project's own copy rather than spend a try.
        recordSaveAnswer(base.workspaceKey, r.revision, true);
        done(r, snap.revision);
        return { kind: 'applied', where };
      }
      if (r.error?.code === 'BUSY') return { kind: 'busy', message: r.error.message };
      if (r.error?.code !== 'STALE_REVISION' || ++tries > 2) {
        // What became of a save that failed, as the project says (save-error.ts): left for Project health to finish, or
        // already in the project as its own copy has it.
        const save = r.error && 'details' in r.error ? (r.error.details as { save?: unknown } | undefined)?.save : undefined;
        // A save that stopped with its journal on disk, which reopening finishes (#6489): named for leaving to say so.
        const kind = saveKind(r.error);
        const journal =
          kind === 'unfinished' || kind === 'landed'
            ? (r.error as { details?: { journal?: unknown } } | undefined)?.details?.journal
            : undefined;
        return {
          kind: 'failed',
          message: refusalNote(r.error, 'That change could not be applied.'),
          ...(r.error?.code === 'VALIDATION_FAILED' || r.error?.code === 'INVALID_ARGUMENT' ? { refused: true as const } : {}),
          ...(save === 'unfinished' || save === 'landed' ? { finishable: true as const } : {}),
          ...(typeof journal === 'number' ? { journal } : {})
        };
      }
    }
    try {
      snap = await api.project.snapshot();
      fresh = true;
    } catch (e) {
      return { kind: 'failed', message: errorText(e) };
    }
  }
}
