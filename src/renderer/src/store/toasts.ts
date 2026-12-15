/** The notices over the editor, and the text of a live session that ended before it was sent. */
import type { ProjectSnapshot } from '@shared/api';
import type { ApplyResult, EditOperation } from '@shared/ops';
import { isBinding } from '@shared/types';
import { activeWorkspace, type Workspace } from '../lib/workspace';
import { fieldKey, readFields } from '@shared/held';
import type { Toast } from './types';
import { getState, setState } from './instance';

/** A refusal's details when it has already been explained some other way (a live session's ending kept the text, with
 *  why, #1462): nothing more is said about it. */
export const SAID_ELSEWHERE = { said: 'elsewhere' } as const;
export const saidElsewhere = (e: ApplyResult['error']) => (e?.details as { said?: string } | undefined)?.said === SAID_ELSEWHERE.said;

/**
 * An edit as a whole, every value included: two are the same only when they make the same change. A field's key alone
 * (fieldKey) is not enough, since one field can hold several values typed apart (an element's data attributes).
 */
const editSignature = (operations: EditOperation[]) => JSON.stringify(operations);

/**
 * A notice's Copy text for words that were not saved, carrying them as well as copying them: a live session that ends
 * meanwhile clears the notice, and keeps the words to copy instead (#1462). `label` names the edit as History would;
 * `refused`, the edit the words were for and the opening it was refused in.
 */
export function copyTextAction(
  text: string,
  label: string,
  refused?: { operations: EditOperation[]; opening: string }
): NonNullable<Toast['action']> {
  return {
    label: 'Copy text',
    run: () => void navigator.clipboard?.writeText(text).catch(() => undefined),
    copies: { label, text, ...(refused ? { edit: editSignature(refused.operations), opening: refused.opening } : {}) }
  };
}

/** A notice of an edit a live session's host refused, naming the edit, since the notice stays after it (#5819). */
export const refusedEditText = (label: string, message: string) => `“${label}” was not saved. ${message}`;

/**
 * Retire every notice offering to copy the words of an edit refused in `opening`, once that same edit has been made
 * there (#5819): the project holds them, so the notice is no longer their only copy and would say an edit that was
 * made was not. Any other edit, of other words or of another field, keeps its notice, and so does one refused after
 * the edit made was sent (`sentAt`, the toastMark then): the project may hold something else there by now.
 */
export function retireCopyOffers(opening: string, operations: EditOperation[], sentAt: number): void {
  const toasts = getState().toasts;
  if (!toasts.some((t) => t.id <= sentAt && t.action?.copies?.edit !== undefined)) return;
  const made = editSignature(operations);
  const left = toasts.filter((t) => {
    const c = t.action?.copies;
    return !(t.id <= sentAt && c && c.opening === opening && c.edit === made);
  });
  if (left.length !== toasts.length) setState({ toasts: left });
}

/**
 * The error of a typed value the project refused, which a later save of that field (`field`, as fieldOf names it)
 * makes out of date (#6471). Said of two fields in the same words, it is one notice, and stays until both have saved.
 * Words already said about something else stay until dismissed.
 */
export function toastRefusal(text: string, field: string, seq: number): void {
  const said = getState().toasts.find((t) => t.kind === 'error' && t.text === text && !t.action);
  const id = toastWithId(text, 'error');
  if (said && !said.refused) return;
  setState({ toasts: getState().toasts.map((t) => (t.id === id ? { ...t, refused: { ...said?.refused, [field]: seq } } : t)) });
}

/**
 * Retire what refusals of the fields `operations` write said before the save `seq` of them, each operation's field
 * too: a batch can save one (a link picker naming a section with no ID). One of a commit made after it stays.
 */
export function retireRefusals(opening: string, operations: EditOperation[], seq: number): void {
  const toasts = getState().toasts;
  const fields = new Set([operations, ...operations.map((op) => [op])].map((ops) => refusalFieldOf(opening, ops)));
  const older = (t: Toast) => Object.entries(t.refused ?? {}).some(([f, at]) => fields.has(f) && at < seq);
  if (!toasts.some(older)) return;
  setState({
    toasts: toasts.flatMap((t) => {
      if (!older(t)) return [t];
      const rest = Object.fromEntries(Object.entries(t.refused!).filter(([f, at]) => !fields.has(f) || at >= seq));
      return Object.keys(rest).length ? [{ ...t, refused: rest }] : [];
    })
  });
}

/** Whether main refused the value itself: the engine's refusal of the edit, or of the project it would leave. */
export const refusesValue = (error: ApplyResult['error']) => error?.code === 'INVALID_ARGUMENT' || error?.code === 'VALIDATION_FAILED';

/**
 * Whether a typed batch writes one field a later save of it answers for. A gesture's key leaves out what it chose, and
 * data attributes are several values typed apart under one key (see editSignature).
 */
export const isOneField = (base: ProjectSnapshot, operations: EditOperation[]) =>
  readFields(base.state, operations) !== null && !operations.some((op) => 'field' in op && op.field === 'dataAttributes');

/** The field a refusal is about. A definition's layer writes the property it is bound to, which fieldOf leaves out. */
export const refusalFieldOf = (opening: string, operations: EditOperation[]) => {
  const components = getState().snapshot?.state.components;
  const bound = operations.map((op) =>
    op.type === 'node.setContent' && op.owner.kind === 'component'
      ? Object.values(components?.[op.owner.id]?.tree?.nodes[op.nodeId] ?? {}).filter(isBinding)
      : null
  );
  return `${fieldOf(opening, operations)}\n${JSON.stringify(bound)}`;
};

/** The readable part of an error from the main process (Electron prefixes rejected IPC calls). */
export function errorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');
}

/** What a check's warnings say, every one of them: the notice stays until it is dismissed, since a warning cut to the
 *  first, or gone in four seconds, cannot be read or fixed. */
export function warningsToast(done: 'Saved' | 'Created', warnings: string[], key?: string): void {
  const n = warnings.length;
  if (key) clearWarningsToast(key);
  const head = `${done} with ${n} warning${n === 1 ? '' : 's'}.`;
  const id = toastWithId(
    n === 1 ? `${head} ${warnings[0]}` : `${head}\n${warnings.map((w) => `• ${w}`).join('\n')}`,
    'info',
    undefined,
    true
  );
  if (key) warningToasts.set(key, id);
}

/** The warnings notice last shown for `key` (a component), so a later save of it can take it down. */
const warningToasts = new Map<string, number>();

/** A save of `key` that came back clean (or fixed) retires the warnings notice its earlier save left, which stays
 *  until dismissed and would otherwise keep saying what has been fixed. */
export function clearWarningsToast(key: string): void {
  const id = warningToasts.get(key);
  if (id === undefined) return;
  warningToasts.delete(key);
  dismissToast(id);
}

export let toastId = 0;
/** The newest notice so far: one with a larger id came after (see retireCopyOffers). */
export const toastMark = () => toastId;
export function toast(text: string, kind: Toast['kind'] = 'info', action?: Toast['action'], stays = false): void {
  toastWithId(text, kind, action, stays);
}

/** A toast, as `toast` shows it, with the id that dismisses it. */
export function toastWithId(text: string, kind: Toast['kind'] = 'info', action?: Toast['action'], stays = false, history = false): number {
  const id = ++toastId;
  // An error stays until it is dismissed, so one said again takes the earlier one's place instead of stacking. One
  // with an action of its own stays beside it: that action can hold something else (the text for Copy text).
  const repeats = (t: Toast) =>
    (kind === 'error' || stays) &&
    t.kind === kind &&
    t.text === text &&
    (action ? !!action.stops && t.action?.stops === action.stops : !t.action);
  setState({
    toasts: [
      ...getState().toasts.filter((t) => !repeats(t) && !(history && t.history)),
      { id, text, kind, action, ...(history ? { history } : {}) }
    ],
    ...(history ? { historyRetired: id - 1 } : {})
  });
  if (kind !== 'error' && !stays) setTimeout(() => dismissToast(id), 4000);
  return id;
}

/**
 * A notice about a choice made in workspace `at` (an error by default: one the project moved on from, to make again, or
 * what an export left out, #6274): it stays while the author is there, and goes once they leave, never following them
 * into a workspace it says nothing about (#3107). Said once they have left already, it shows only as long as a passing
 * notice does.
 */
export function toastHere(text: string, at: Workspace, kind: Toast['kind'] = 'error', action?: Toast['action']): void {
  const id = toastWithId(text, kind, action, true);
  if (activeWorkspace(getState()) !== at) setTimeout(() => dismissToast(id), 4000);
  else setState({ toasts: getState().toasts.map((t) => (t.id === id ? { ...t, here: true as const } : t)) });
}

export function dismissToast(id: number) {
  setState({ toasts: getState().toasts.filter((t) => t.id !== id) });
}

let unsentSeq = 0;
let unsentBatch = 0;
/** Keep text a live session's ending left unsent, one card each, after any kept from earlier endings. */
export function keepUnsent(texts: Array<{ label: string; text: string; uncertain?: boolean }>, why: string, project: string): void {
  if (!texts.length) return;
  const batch = ++unsentBatch;
  setState({
    unsentTexts: [
      ...getState().unsentTexts,
      ...texts.map((t) => ({
        id: ++unsentSeq,
        label: t.label,
        project,
        why,
        text: t.text,
        ...(t.uncertain ? { uncertain: true } : {}),
        batch
      }))
    ]
  });
}
/** The guest has finished with a kept text: it goes. */
export function discardUnsent(id: number): void {
  setState({ unsentTexts: getState().unsentTexts.filter((u) => u.id !== id) });
}
export const fieldOf = (workspace: string | undefined, operations: EditOperation[]) => `${workspace ?? ''}\n${fieldKey(operations)}`;
