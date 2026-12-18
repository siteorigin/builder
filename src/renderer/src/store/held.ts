/** Typed edits that could not be saved as they were made (see HeldEdit): held, applied later or discarded. */
import type { ProjectSnapshot, RetrySaveResult, RunStatus } from '@shared/api';
import type { ApplyResult, EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { trackApply, type ApplyOutcome } from '../lib/pending';
import { checkHeld, fieldKey, placeOf, readFields, shownField, typedText } from '@shared/held';
import { liveDelivery } from '@shared/remote-snapshot';
import type { PendingRename, RenameOffer, KeptDraftRef, HeldSave, HeldEdit, AiOutcome } from './types';
import type { State } from './state';
import { api } from './api';
import { getState, setState } from './instance';
import { fieldOf, errorText, retireRefusals, toast, retireCopyOffers, toastMark } from './toasts';
import { sendPicksAhead } from './drafts';
import { noteDepartures, unfinishedSaves, sendEdit, keptOnLeave, refusalNote, saveKind, heldNote } from './sending';
import { stopAiRun } from './conversations';

/**
 * The offer a saved rename makes. The address is the one the save reports: an AI request undone before a held rename
 * was saved may have had the page somewhere else when it was typed. A live session's guest is told none.
 */
export function savedRename({ carried, ...rename }: PendingRename, saved: ApplyResult): RenameOffer {
  const route = saved.results?.[0]?.route;
  return { ...rename, revision: saved.revision, ...(!carried && typeof route === 'string' ? { route } : {}) };
}

/** Orders commits, so a late reply for an older one never replaces a newer edit of the same field. */
let commitSeq = 0;
export const nextCommitSeq = () => ++commitSeq;
/** The newest commit of each field, by opening and field key, held or not, discarded or not. */
export const newestCommit = new Map<string, number>();
/** Fields a save of which may have reached a live session's host without its answer (#4650), until one lands. */
export const uncertainFields = new Set<string>();

/** Typed edits on their way that this window may not show yet, with the revision each made once it was answered. */
export const unshownTyped = new Set<{ opening: string; operations: EditOperation[]; revision?: number }>();

/**
 * `snap`'s project with the typed saves it does not show yet. A field saves as it loses focus, so the click that left it
 * can move or remove a list row this window still holds under its old title: that History step is worded from this
 * (#6018). For wording only, never written.
 */
export function withTypedSaves(snap: ProjectSnapshot): ProjectState {
  let state = snap.state;
  for (const edit of unshownTyped) {
    if (edit.opening !== snap.workspaceKey || !applyEdits) continue;
    if (edit.revision !== undefined && edit.revision <= snap.revision) continue;
    try {
      state = applyEdits(state, edit.operations).state;
    } catch {
      // One that no longer applies here says nothing: the project's words stand.
    }
  }
  return state;
}

export const HELD_MESSAGE = 'An edit you made has not been saved yet.';

/**
 * Keep a typed edit whose save did not reach the project's folder as a held edit, with `note` saying why, so the text
 * can be copied (and tried again, unless the save is `unfinished`). Anything that is not a typed field edit is not kept.
 */
export function keepUnwritten(
  typed: { base: ProjectSnapshot | null; text: string | null; seq: number; rename: PendingRename | null; kept?: KeptDraftRef } | null,
  operations: EditOperation[],
  label: string,
  note: string,
  save?: HeldSave
): ApplyOutcome {
  const held = typed?.base
    ? holdEdit(typed.base, operations, label, {
        text: typed.text,
        seq: typed.seq,
        cause: 'elsewhere',
        phase: 'failed',
        note,
        rename: typed.rename,
        kept: typed.kept,
        ...(save ? { save } : {})
      })
    : null;
  // The author has committed the same field since: that commit says what became of the field, not this one.
  return held && held.id === null ? { ok: true } : { ok: false, message: note };
}

type ApplyOperations = typeof import('@pipeline/apply').applyOperations;
export let applyEdits: ApplyOperations | null = null;

/**
 * The engine's editing, handed over by the editor when it loads (editor-entry.ts), so that Welcome's launch never
 * evaluates the engine (#958) while an open project's saves can still be read back (savedFields).
 */
export function provideEditing(apply: ApplyOperations): void {
  applyEdits = apply;
}

let heldSeq = 0;
let attemptSeq = 0;

/**
 * Hold a typed edit made against `base`. Returns null when it is not a field edit that can be checked
 * later, otherwise the held edit's ID, or null as the ID when there is nothing to hold: its project has
 * closed, or the author has committed the same fields since (`seq` orders commits), even if that newer
 * edit was saved or discarded meanwhile.
 */
export function holdEdit(
  base: ProjectSnapshot,
  operations: EditOperation[],
  label: string,
  opts: {
    text?: string | null;
    seq?: number;
    cause?: HeldEdit['cause'];
    phase?: 'changed' | 'gone' | 'failed';
    current?: unknown[];
    note?: string;
    rename?: PendingRename | null;
    save?: HeldSave;
    kept?: KeptDraftRef;
    uncertain?: boolean;
  } = {}
): { id: number | null } | null {
  // A reply that arrives after its project closed has nothing to be held in.
  if (getState().snapshot?.workspaceKey !== base.workspaceKey) return { id: null };
  const reads = readFields(base.state, operations);
  if (!reads || reads.some((r) => !r.found)) return null;
  const key = fieldKey(operations);
  const seq = opts.seq ?? ++commitSeq;
  if ((newestCommit.get(fieldOf(base.workspaceKey, operations)) ?? -1) > seq) return { id: null };
  const held = getState().heldEdits;
  const edit: HeldEdit = {
    id: ++heldSeq,
    seq,
    key,
    workspace: base.workspaceKey,
    operations,
    label,
    base: reads.map((r) => (r.found ? r.value : undefined)),
    place: placeOf(base.state, operations[0]),
    text: opts.text !== undefined && opts.text !== null ? opts.text : typedText(operations[0]),
    phase: opts.phase ?? 'waiting',
    ...(opts.cause ? { cause: opts.cause } : {}),
    ...(opts.cause === 'offline' ? { revision: base.revision, ...(opts.uncertain ? { uncertain: true } : {}) } : {}),
    ...(opts.current ? { current: opts.current, currentText: shownField(operations[0], opts.current[0]) } : {}),
    ...(opts.note !== undefined ? { note: opts.note } : {}),
    ...(opts.save ? { save: opts.save } : {}),
    ...(isRenameOf(operations, opts.rename) ? { rename: opts.rename } : {}),
    ...(opts.kept ? { kept: opts.kept } : {})
  };
  // A newer edit of the same fields replaces the older one (and any handoff still running for it).
  // One already being written cannot be called back: it stays until its save answers.
  setState({ heldEdits: [...held.filter((h) => h.key !== key || h.workspace !== base.workspaceKey || h.writing), edit] });
  return { id: edit.id };
}

/** Whether the edit is exactly that page's rename, so a held edit carries the rename's offer only when it is one. */
function isRenameOf(operations: EditOperation[], rename: PendingRename | null | undefined): rename is PendingRename {
  const op = operations.length === 1 ? operations[0] : null;
  return !!rename && op?.type === 'page.update' && op.pageId === rename.pageId && op.title === rename.to && Object.keys(op).length === 3;
}

export const heldById = (id: number) => getState().heldEdits.find((h) => h.id === id);
function patchHeld(id: number, patch: Partial<HeldEdit>, extra: Partial<State> = {}) {
  setState({ heldEdits: getState().heldEdits.map((h) => (h.id === id ? { ...h, ...patch } : h)), ...extra });
}
const removeHeld = (id: number) => getState().heldEdits.filter((h) => h.id !== id);

/** Whether two values are the same throughout: a key missing in one is the same as one left undefined in the other. */
function sameThroughout(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameThroughout(x, b[i]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return Object.is(a, b);
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  return [...new Set([...Object.keys(ao), ...Object.keys(bo)])].every((k) => sameThroughout(ao[k], bo[k]));
}

/**
 * Whether `state` already holds everything a held edit writes: applied to it, the edit would leave the project exactly
 * as it is (an override it would set where the value is inherited, or formatting, is a change). False when that cannot
 * be told (the engine is not loaded, or the edit no longer applies). The engine copies only what an edit changes, so
 * what it leaves is compared by identity.
 */
function heldInProject(state: ProjectState, h: Pick<HeldEdit, 'operations'>): boolean {
  if (!applyEdits) return false;
  try {
    return sameThroughout(applyEdits(state, h.operations).state, state);
  } catch {
    return false;
  }
}

/** Each opening's Retry still on its way (retryUnfinishedSave): pressing Retry again meanwhile waits for it. */
const retries = new Map<string, Promise<RetrySaveResult>>();

/**
 * Retry, in Project health, of a save that did not finish (#3840): main finishes it as reopening the project would, and
 * saving goes on. An edit held because of it (whose save stopped, or one refused meanwhile) is let go once the project
 * holds all it writes (where a file was changed outside the app meanwhile, as SiteOrigin Studio's version Project health
 * holds); any other can be saved again from its row, never on its own. What finishing it found to tell is told, as
 * reopening tells of it, in the project it was asked in.
 */
export function retryUnfinishedSave(): Promise<RetrySaveResult> {
  const opening = getState().snapshot?.workspaceKey;
  if (!opening) return Promise.resolve({ ok: false, message: 'No project is open.' });
  const running = retries.get(opening);
  if (running) return running;
  const done = retryNow(opening).finally(() => retries.delete(opening));
  retries.set(opening, done);
  return done;
}

async function retryNow(opening: string): Promise<RetrySaveResult> {
  const asked = ++commitSeq;
  // Only what had failed by now: a save that fails behind this Retry waits for the next.
  const recorded = unfinishedSaves.length;
  const r: RetrySaveResult = await api.project.retrySave(opening).catch((e: unknown) => ({ ok: false as const, message: errorText(e) }));
  if (!r.ok) return r;
  const snap = await api.project.snapshot().catch(() => null);
  if (getState().snapshot?.workspaceKey !== opening) return r;
  // The project as the Retry left it, when it can be read: without it, no held edit is taken for saved, and each can
  // still be saved again from its row, which checks it against the project first.
  const project = snap?.workspaceKey === opening ? snap.state : null;
  const kept = (h: HeldEdit) => h.workspace === opening && h.phase === 'failed' && (h.save === 'unfinished' || h.save === 'blocked');
  setState({
    heldEdits: getState().heldEdits.flatMap((h) =>
      !kept(h)
        ? [h]
        : project && heldInProject(project, h)
          ? []
          : [{ ...h, save: 'failed' as const, note: 'Not saved yet: saving can go on again now, so this edit can be saved again.' }]
    )
  });
  for (const [at, operations] of unfinishedSaves.splice(0, recorded))
    if (at === opening && project && heldInProject(project, { operations })) retireRefusals(at, operations, asked);
  for (const note of r.notes) toast(note);
  return r;
}

/** Discard a held edit. One whose save is already on its way cannot be called back. */
export function discardHeld(id: number) {
  if (heldById(id)?.writing) return;
  // Nothing was saved: the toolbar must not announce an earlier save as this one's.
  const outcome = getState().aiOutcome;
  setState({ heldEdits: removeHeld(id), aiOutcome: outcome ? { run: outcome.run, runId: outcome.runId } : null });
}

/**
 * Apply a held edit: "Undo the AI’s changes and apply my edit" (`stopRunId`: the request the author chose to stop),
 * "Apply my edit" after the AI ended, or with `replace`, the author's choice to replace what a changed
 * field holds now. Only the named request is stopped, and the edit applies after its changes are rolled
 * back, and only while every field it writes still holds what the author edited (or, with `replace`,
 * what the author reviewed).
 */
export async function applyHeld(id: number, opts: { replace?: boolean; stopRunId?: string } = {}): Promise<void> {
  const held = heldById(id);
  // Main refuses every save until Retry (retryUnfinishedSave) or a reopen finishes one that did not finish.
  if (
    !held ||
    held.phase === 'applying' ||
    held.save === 'unfinished' ||
    held.save === 'blocked' ||
    (opts.replace && (held.phase !== 'changed' || held.cause === 'offline'))
  )
    return;
  const attempt = ++attemptSeq;
  const expected = opts.replace ? held.current! : held.base;
  patchHeld(id, { phase: 'applying', attempt, stopping: !!opts.stopRunId, writing: false, note: undefined, save: undefined });
  const live = () => {
    const h = heldById(id);
    return h && h.attempt === attempt ? h : null;
  };
  const settle = (patch: Partial<HeldEdit>, extra: Partial<State> = {}) =>
    patchHeld(id, { attempt: undefined, stopping: false, writing: false, ...patch }, extra);
  // How the request this stopped ended; null when it stopped none.
  let run: RunStatus | null = null;
  if (opts.stopRunId) {
    // Resolves once that request has ended and its changes are rolled back. Another request is left alone.
    let stopped: Awaited<ReturnType<typeof api.ai.stop>> | null = null;
    try {
      stopped = await stopAiRun(opts.stopRunId);
    } catch {
      /* The snapshot below says whether it ended. */
    }
    if (stopped?.stopped) run = stopped.status ?? 'cancelled';
    else {
      // It had already ended on its own: that is how it ended, if its last status was for that request.
      const last = getState().aiOutcome;
      run = last?.runId === opts.stopRunId ? last.run : null;
    }
    if (!live()) return;
    // Only a request that ended cleanly (rolled back, or finished before the stop reached it) leaves a
    // project the edit can be checked against. One whose rollback failed or kept changes for review does not.
    if (run !== null && run !== 'cancelled' && run !== 'completed' && run !== 'partial' && run !== 'no-changes')
      return settle(
        { phase: 'failed', note: 'The AI request did not end cleanly, so your edit was not applied. Check the page, then try again.' },
        { aiOutcome: { run, edit: 'held' } }
      );
    patchHeld(id, { stopping: false });
  }
  // The toolbar tells how an AI request ended and what became of an edit held for it. An edit held because its
  // field changed somewhere else has nothing to do with the AI: it leaves that alone.
  const aiHeld = !held.cause;
  const outcome = (edit: AiOutcome['edit']): Partial<State> =>
    aiHeld ? { aiOutcome: { run, ...(run && opts.stopRunId ? { runId: opts.stopRunId } : {}), edit } } : {};
  for (let tries = 0; ; tries++) {
    let snap: ProjectSnapshot | null;
    try {
      snap = await api.project.snapshot();
    } catch (e) {
      if (live()) settle({ phase: 'failed', note: (e as Error).message });
      return;
    }
    const h = live();
    // Discarded, replaced by a newer edit, or the project closed meanwhile.
    if (!h) return;
    // The edit belongs to a project that is no longer open.
    if (!snap || snap.workspaceKey !== h.workspace) return setState({ heldEdits: removeHeld(id) });
    if (snap.aiBusy) return settle({ phase: 'waiting', note: 'The AI is working on another request.' });
    const check = checkHeld(snap.state, h.operations, expected);
    if (check.kind === 'gone') return settle({ phase: 'gone', note: check.what }, outcome('held'));
    if (check.kind === 'changed')
      return settle(
        { phase: 'changed', current: check.current, currentText: shownField(h.operations[0], check.current[0]) },
        outcome('held')
      );
    patchHeld(id, { stopping: false, writing: true });
    setState({ pendingSave: getState().pendingSave + 1 });
    const sent = ++commitSeq;
    const writing = sendEdit(
      { operations: h.operations, expectedRevision: snap.revision },
      { label: h.label, opening: h.workspace },
      h.text
    ).catch((e: unknown) => ({ ok: false as const, revision: 0, error: { code: 'FAILED', message: errorText(e), details: undefined } }));
    // Followed like any change on its way, so saving or leaving the project waits for it.
    trackApply(
      writing.then((x) => ({
        ok: keptOnLeave(x),
        message: x.error ? refusalNote(x.error, 'That change could not be applied.') : undefined
      }))
    );
    const r = await writing;
    const pendingSave = Math.max(0, getState().pendingSave - 1);
    // The project closed while the save was on its way.
    if (!live()) return setState({ pendingSave });
    // In one update, so the toolbar goes straight from the AI to "your edit was saved".
    if (r.ok) {
      setState({
        pendingSave,
        heldEdits: removeHeld(id),
        ...outcome('saved'),
        ...landedRename(id, r, shownField(h.operations[0], expected[0]))
      });
      return retireRefusals(h.workspace, h.operations, sent);
    }
    setState({ pendingSave });
    // The live session's connection let it down (#4650): it waits for the connection again, and one that may have reached
    // the host is never sent again.
    const delivery = liveDelivery(r.error);
    if (delivery)
      return settle({ phase: 'waiting', cause: 'offline', uncertain: h.uncertain || delivery === 'uncertain', note: undefined });
    // Something else changed the project between the check and the write: check again.
    if (r.error?.code === 'STALE_REVISION' && tries < 2) {
      patchHeld(id, { writing: false });
      continue;
    }
    if (r.error?.code === 'BUSY')
      return getState().snapshot?.aiBusy
        ? settle({ phase: 'waiting', note: 'The AI is working on another request.' })
        : settle(
            {
              phase: 'failed',
              note: 'The project is still locked by an AI request that did not end cleanly. Reopen the project, then try again.'
            },
            outcome('held')
          );
    const save = saveKind(r.error);
    // Its documents are in place: nothing is left to hold, though saving did not finish, which is said.
    if (save === 'landed') {
      setState({ heldEdits: removeHeld(id) });
      return toast(r.error!.message, 'error');
    }
    if (save) return settle({ phase: 'failed', note: heldNote(r.error, save), save }, outcome('held'));
    return settle({ phase: 'failed', note: refusalNote(r.error, 'That change could not be applied.') }, outcome('held'));
  }
}

/** The edits typed in `opening` while a live session's connection was down (#4650), still waiting for it. */
export const offlineHeld = (s: Pick<State, 'heldEdits'>, opening: string | undefined): HeldEdit[] =>
  opening ? s.heldEdits.filter((h) => h.workspace === opening && h.cause === 'offline' && h.phase === 'waiting') : [];

/**
 * Put back edits typed in `opening` while a live session's connection was down (#4650), as the main process kept them
 * for the join (the editor was loaded again meanwhile): each one the editor holds no edit of the same fields for, as it
 * stood, but waiting again where it was being sent.
 */
export function restoreOfflineHeld(opening: string, edits: Array<Omit<HeldEdit, 'id' | 'workspace'>>): void {
  const s = getState();
  if (s.snapshot?.workspaceKey !== opening) return;
  // Ordered again among this editor's own commits, which count from the start once it is loaded again.
  const fresh = edits
    .filter((e) => !s.heldEdits.some((h) => h.workspace === opening && h.key === e.key))
    .map((e): HeldEdit => ({
      ...e,
      id: ++heldSeq,
      seq: ++commitSeq,
      workspace: opening,
      cause: 'offline',
      ...(e.phase === 'applying' ? { phase: 'waiting' } : {})
    }));
  if (fresh.length) setState({ heldEdits: [...s.heldEdits, ...fresh] });
}

/**
 * Send the edits typed in `opening` while a live session's connection was down, once it is back (#4650), one at a time
 * and against the host's project as just read: each whose fields still hold what they did when typing began is sent,
 * and goes; any other is kept to copy or discard, never written over what the host has there now. One that was on its
 * way as the connection dropped is never sent again: it goes if the host's project already holds all it writes, and
 * otherwise it too is kept to copy or discard.
 */
export async function replayOfflineHeld(opening: string, go: () => boolean = () => true): Promise<void> {
  for (const { id } of offlineHeld(getState(), opening)) {
    // The connection dropped again, or editing paused, part way through: the rest wait for it.
    if (!go()) return;
    const h = heldById(id);
    if (!h || h.phase !== 'waiting' || h.cause !== 'offline' || getState().snapshot?.workspaceKey !== opening) continue;
    // The author has committed the same fields since, which may yet land or not: this one is never sent over it, and
    // stays to copy or discard.
    if ((newestCommit.get(fieldOf(opening, h.operations)) ?? -1) > h.seq) {
      const current = (readFields(getState().snapshot!.state, h.operations) ?? []).map((r) => (r.found ? r.value : undefined));
      patchHeld(id, { phase: 'changed', current, currentText: shownField(h.operations[0], current[0]) });
      continue;
    }
    if (!h.uncertain) {
      await applyHeld(id);
      continue;
    }
    const snap = await api.project.snapshot().catch(() => null);
    if (heldById(id) !== h) continue;
    if (snap?.workspaceKey !== opening) return;
    if (heldInProject(snap.state, h)) {
      setState({ heldEdits: removeHeld(id) });
      retireCopyOffers(opening, h.operations, toastMark());
      retireRefusals(opening, h.operations, h.seq);
      continue;
    }
    const check = checkHeld(snap.state, h.operations, h.base);
    if (check.kind === 'gone') patchHeld(id, { phase: 'gone', note: check.what });
    else {
      const current = (readFields(snap.state, h.operations) ?? []).map((r) => (r.found ? r.value : undefined));
      patchHeld(id, { phase: 'changed', current, currentText: shownField(h.operations[0], current[0]) });
    }
  }
}

/**
 * Save a held edit now, while the AI waits for the author's answer, without stopping it (#1281). It lands only while
 * every field it writes holds what the author edited, both in the project and where the request started: refused, the
 * edit stays held, saying why, and one the request changed waits for it to end.
 */
export async function saveHeldNow(id: number): Promise<void> {
  const held = heldById(id);
  const s = getState();
  const runId = s.activeRunId;
  if (!held || held.phase !== 'waiting' || held.cause || held.waitsForEnd || !runId || !s.runSaveable) return;
  const attempt = ++attemptSeq;
  patchHeld(id, { phase: 'applying', attempt, stopping: false, writing: true, note: undefined });
  const live = () => {
    const h = heldById(id);
    return h && h.attempt === attempt ? h : null;
  };
  setState({ pendingSave: getState().pendingSave + 1 });
  // Sent as the author made it, with what its fields held then: main checks it against both versions of the project.
  sendPicksAhead();
  const sent = ++commitSeq;
  const writing = api.project
    .saveWhileAsking({ operations: held.operations }, { runId, base: held.base, label: held.label, opening: held.workspace })
    .catch((e: unknown) => ({ ok: false as const, revision: 0, error: { code: 'FAILED', message: errorText(e), details: undefined } }));
  // Followed like any change on its way, so saving or leaving the project waits for it.
  trackApply(
    writing.then((x) => ({ ok: keptOnLeave(x), message: x.error ? refusalNote(x.error, 'That change could not be applied.') : undefined }))
  );
  const r = await writing;
  const pendingSave = Math.max(0, getState().pendingSave - 1);
  // The project closed while the save was on its way.
  if (!live()) return setState({ pendingSave });
  if (r.ok) {
    setState({ pendingSave, heldEdits: removeHeld(id), ...landedRename(id, r, shownField(held.operations[0], held.base[0])) });
    noteDepartures(held.workspace, r);
    retireRefusals(held.workspace, held.operations, sent);
    // Answered while it was saved, the AI is on its way again: only a question still waiting is said to be.
    toast(getState().runSaveable ? 'Your edit is saved. The AI is still waiting for your answer.' : 'Your edit is saved.', 'success');
    return;
  }
  setState({ pendingSave });
  // Not written to the project's folder, or refused until the project is reopened: kept, saying why, to try again (or
  // to copy) like any edit whose save failed. One whose documents landed is saved.
  const save = saveKind(r.error);
  if (save === 'landed') {
    setState({ heldEdits: removeHeld(id) });
    return toast(r.error!.message, 'error');
  }
  if (save === 'unfinished') unfinishedSaves.push([held.workspace, held.operations]);
  if (save) return patchHeld(id, { phase: 'failed', attempt: undefined, writing: false, note: heldNote(r.error, save), save });
  // The request changed what the edit writes, or made what it is for: saved now, stopping the request would lose its
  // changes to it, so the edit waits for the request to end. Answered or stopped meanwhile, it just waits again.
  const why = ((r.error as { details?: unknown } | undefined)?.details as { held?: unknown } | undefined)?.held;
  patchHeld(id, {
    phase: 'waiting',
    attempt: undefined,
    writing: false,
    ...(why
      ? { waitsForEnd: true, note: r.error?.message }
      : r.error?.code === 'BUSY' || r.error?.code === 'CANCELLED'
        ? {}
        : { note: r.error?.message })
  });
}

/**
 * A rename held while the AI worked is saved now: its offer is made, shown in the page editor (saved once the author
 * has left it, it waits for them there).
 */
function landedRename(heldId: number, saved: ApplyResult, replaced: unknown): Partial<State> {
  const rename = heldById(heldId)?.rename;
  if (!rename) return {};
  // Replacing a title changed elsewhere meanwhile: labels with that title are as old as the ones with the author's.
  const also = typeof replaced === 'string' && replaced && replaced !== rename.from && replaced !== rename.to ? { also: replaced } : {};
  return { renameOffer: { ...savedRename(rename, saved), ...also } };
}
