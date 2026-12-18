/** How an edit reaches the main process, in order, and which revisions are this window's own. */
import type { BuilderApi } from '@shared/api';
import type { ApplyResult, DetailDeparture, EditOperation } from '@shared/ops';
import { registerUnsent, sendTyped, type UnsentText } from '../lib/pending';
import { perfMark, perfOn } from '../lib/perf';
import type { HeldSave } from './types';
import { api } from './api';
import { getState, setState } from './instance';
import { sendPicksAhead } from './drafts';
import { switchingIn, SWITCHING } from './switching';

/** Send an edit to the main process; while timing marks are on, the moment it leaves is marked (src/shared/perf.ts). */
/** Send an edit; `typed` is what the author typed for it, when it was typed (see sendTyped). */
export function sendEdit(
  batch: Parameters<BuilderApi['project']['apply']>[0],
  opts: Parameters<BuilderApi['project']['apply']>[1],
  typed?: string | null,
  picksBefore?: number
): ReturnType<BuilderApi['project']['apply']> {
  // Made while main opens another conversation (#5403): on the design shown, which the site may no longer have.
  const snap = getState().snapshot;
  if (switchingIn(opts?.opening ?? snap?.workspaceKey))
    return Promise.resolve({
      ok: false,
      revision: snap?.revision ?? 0,
      error: { code: 'CANCELLED', message: SWITCHING, recoverable: true }
    });
  // A colour picked before this edit was made reaches the project before it (lib/pick-gate). Only those: an edit sent
  // in turn after others (a typed one) leaves a step held since for its own lane to send.
  sendPicksAhead(picksBefore);
  if (perfOn) perfMark('edit.requested', { operations: batch.operations.length, revision: getState().snapshot?.revision ?? null });
  return sendTyped(typed, () => api.project.apply(batch, opts)).then((r) => {
    if (!r.ok && saveKind(r.error) === 'unfinished') unfinishedSaves.push([opts?.opening ?? snap?.workspaceKey ?? '', batch.operations]);
    noteDepartures(opts?.opening ?? snap?.workspaceKey, r);
    return r;
  });
}

/**
 * Keeps the contact details a save of the author's stopped a place from showing (#6839), for DetailOffers. One already
 * waiting takes the new places in, those of the latest save first: it is their value that is offered. Saves can be
 * answered out of order, so which is the latest is their revision's to say.
 */
export function noteDepartures(opening: string | undefined, saved: ApplyResult): void {
  const { snapshot, detailDepartures } = getState();
  if (!saved.ok || !saved.departed?.length || !opening || snapshot?.workspaceKey !== opening) return;
  let next = detailDepartures;
  for (const d of saved.departed) {
    const fresh = { ...d, opening, revision: saved.revision };
    const open = next.find((x) => x.detail === d.detail && x.opening === opening);
    const [latest, earlier] = open && open.revision > saved.revision ? [open, fresh] : [fresh, open];
    const at = (s: DetailDeparture['spots'][number]) => JSON.stringify([s.owner.kind, s.owner.id, s.nodeId, s.key]);
    const named = new Set(latest.spots.map(at));
    // Places that followed another value (the site's has changed since) have nothing to do with the latest's.
    const older = earlier?.from === latest.from ? earlier.spots.filter((s) => !named.has(at(s))) : [];
    next = [...next.filter((x) => x.detail !== d.detail), { ...latest, spots: [...latest.spots, ...older] }];
  }
  setState({ detailDepartures: next });
}

/** Saves that did not finish, by opening: a Retry that finishes them saves their fields (see retryNow). */
export const unfinishedSaves: Array<[opening: string, operations: EditOperation[]]> = [];
/**
 * What became of a save main could not write (Controller.apply), from its refusal's details, or of one main refused
 * because an earlier save did not finish (`blocked`). `landed`: its documents are in place, so it is not held. Null for
 * any other refusal.
 */
export function saveKind(error: { code: string; details?: unknown } | undefined): HeldSave | 'landed' | null {
  const save = (error?.details as { save?: unknown } | null | undefined)?.save;
  // A refusal until reopening (`blocked`), or a file changed outside the app part way through a save reopening finishes.
  if (error?.code === 'CONFLICT') return save === 'blocked' || save === 'unfinished' ? save : null;
  if (error?.code !== 'SAVE_FAILED') return null;
  return save === 'unfinished' || save === 'landed' || save === 'blocked' ? save : 'failed';
}
/** Said beside an edit main refused until an earlier save is finished (`why`): Retry in Project health, after which the
 *  edit can be saved again from its row (#3840); a reopen never saves it. */
const blockedNote = (why: string | undefined) =>
  `Not saved: ${why ?? 'nothing more is saved until an earlier save is finished.'} This edit can be saved again once it is.`;
/** A refusal's note for a held row: a refusal until reopening says what to do with the text. */
export const heldNote = (error: { code: string; message?: string } | undefined, save: HeldSave) =>
  save === 'blocked' && error?.code === 'CONFLICT' ? blockedNote(error.message) : (error?.message ?? 'That change could not be saved.');
/** Whether nothing of an edit is lost by leaving the project: saved, or left for reopening to finish (#1435). */
export const keptOnLeave = (r: { ok: boolean; error?: { code: string; details?: unknown } }) => {
  const save = r.ok ? null : saveKind(r.error);
  return r.ok || save === 'unfinished' || save === 'landed';
};

/** Said of a typed edit main still refused as stale after it was checked and sent again: never the engine's revisions. */
/** How many times a typed edit refused as stale is checked and sent again before it is held. */
export const STALE_TRIES = 3;
const STALE_NOTE = 'The project kept changing while this edit was saving. Try again.';
/** A refusal's words for the author: a stale revision is said plainly, anything else as main put it. */
export const refusalNote = (error: { code: string; message?: string } | undefined, otherwise: string) =>
  error?.code === 'STALE_REVISION' ? STALE_NOTE : (error?.message ?? otherwise);

/** Each opening's typed saves still to finish: the last one's settling, which the next one waits for (see inTurn). */
const typedTurns = new Map<string, Promise<unknown>>();
/** Resolves once every typed save of `opening` committed so far has been answered and recorded (ownSaves, ownRevisions). */
export const typedLanded = (opening: string): Promise<unknown> => typedTurns.get(opening) ?? Promise.resolve();
/**
 * Run an opening's typed saves one at a time, in the order they were committed (#2177). Fields left one after another
 * (tabbing down a form, across a table's cells) would otherwise all be sent on the revision the window had when the
 * first was left, so each save refuses the rest as stale; in turn, each is checked and sent once the last has landed
 * and recorded what it saved (ownSaves). The first starts at once; one that fails never stops the next. `unsent`, the
 * text one waiting its turn holds, is read as unsent until its turn comes (a live session the host ends meanwhile
 * offers it back to copy), and only while its project is the one open: its field has let it go, and it is not on its way.
 */
export function inTurn<T>(opening: string, job: () => Promise<T>, unsent: UnsentText | null = null): Promise<T> {
  const ahead = typedTurns.get(opening);
  const off = ahead && unsent ? registerUnsent(() => (getState().snapshot?.workspaceKey === opening ? unsent : null)) : null;
  const run = ahead
    ? ahead.then(() => {
        off?.();
        return job();
      })
    : job();
  const settled = run.then(
    () => undefined,
    () => undefined
  );
  typedTurns.set(opening, settled);
  void settled.then(() => {
    if (typedTurns.get(opening) === settled) typedTurns.delete(opening);
  });
  return run;
}

/** The revision this window's latest typed save made, by opening: a copy of the project behind it is read again. */
export const latestOwnSave = new Map<string, number>();

/** The revision each field's latest typed save made, and the control it was typed in, by opening and field (see writeTyped). */
export const ownSaves = new Map<string, { revision: number; text: string | null; control?: object }>();
/** Tentative typed saves on their way (sent as the author paused), by opening and field, with the control each was typed
 *  in: one this window may already show the result of before its answer comes (see writeTyped). */
export const ownSending = new Map<string, Set<{ sent: Promise<unknown>; control?: object }>>();

/** How many of an opening's latest revisions ownRevisions remembers. */
const OWN_REVISIONS = 64;
/** The revisions this window's own saves made lately, typed or not, by opening: a change the author made themselves. */
const ownRevisions = new Map<string, number[]>();
/** This window's own saves of the site's identity that are not typed (Published by, say) still on their way, by opening (see writeTyped). */
export const ownGestures = new Map<string, Set<Promise<unknown>>>();

export function recordOwnRevision(opening: string, revision: number): void {
  const seen = ownRevisions.get(opening) ?? [];
  if (!seen.includes(revision)) seen.push(revision);
  ownRevisions.set(opening, seen.slice(-OWN_REVISIONS));
}

export function forgetOwnRevisions(): void {
  latestOwnSave.clear();
  ownSaves.clear();
  ownRevisions.clear();
}

/** Saves can answer out of order, and before the window receives the project they saved. */
export function latestOwnRevision(opening: string): number {
  return Math.max(0, ...(ownRevisions.get(opening) ?? []));
}

/** Whether every revision after `from`, up to and including `to`, is one of this window's own saves. */
export function ownSince(opening: string, from: number, to: number): boolean {
  const seen = ownRevisions.get(opening);
  if (!seen || to <= from) return false;
  for (let r = from + 1; r <= to; r++) if (!seen.includes(r)) return false;
  return true;
}
