/** The typed edit being committed, and the commits that only go ahead while what they read is unchanged. */
import type { ProjectSnapshot } from '@shared/api';
import type { UnsentText } from '../lib/pending';
import { sendHeldPicks, sendInLane } from '../lib/pick-gate';
import type { KeptDraftRef } from './types';
import { errorText } from './toasts';

/** Options for a typed edit (see commitDraft). */
interface DraftOptions {
  check?: boolean;
  shown?: string;
  review?: boolean;
  /** The control it was typed in, for as long as it is on screen (see writeTyped). */
  control?: object;
  /** Hears that the project refused the edit once it was sent (it turned read-only when its folder moved, say): the field
   *  it was typed in can keep the text instead of putting the saved value back. */
  refused?: () => void;
  /** Joins the edit to the field's last one in History (see applyOps' `coalesceKey`): a field that saves as the author
   *  pauses makes one undo step of what was typed in one go. */
  coalesce?: string;
  /** Hears the revision the edit made once it is written (see DraftField's idle save). */
  saved?: (revision: number) => void;
  /** Saved before the author has left the field (as they pause): anything but a clean write is dropped without a word,
   *  never held, toasted or counted as refused, and `refused` hears it. The field still holds the text, and sends it as
   *  it is left, when a conflict or a refusal is answered as usual. */
  tentative?: boolean;
  /** The draft of the text kept on this computer (lib/canvas-drafts): an edit held carries it, so it is kept until the
   *  edit is saved or discarded. */
  kept?: KeptDraftRef;
}

/**
 * The project as the author saw it when they began typing the edit being committed (see commitDraft), or null outside
 * one: what a control that writes a whole value from one typed part builds the rest of that value on, so it writes
 * exactly what the typed guard checks.
 */
export const typedBase = (): ProjectSnapshot | null => draft?.base ?? null;

/** Whether the typed edit being committed is a tentative one (see DraftOptions.tentative): its refusal is no refusal. */
export const tentativeCommit = () => !!draft?.tentative;

/** The typed edit being committed (see commitDraft). */
export let draft: ({ base: ProjectSnapshot | null; text: string | null } & DraftOptions) | null = null;

/**
 * Commit a typed edit: `commit` calls applyOps. `base` is the project as the author saw it when editing
 * began and `text` what was typed. Only edits committed this way are held while the AI works (gestures
 * are not): one held is checked against `base` before it is applied. `check` says the AI ran while the
 * author typed: the edit is then never applied blindly, but held and checked, at once when the AI is idle.
 * Otherwise it is written only while each field it writes still holds what it held in `base` (see
 * writeTyped). `review` says the author typed over something other than `base` holds (the page had not
 * caught up), so the edit waits for them to look at the field, unless it holds just `shown`, the text
 * they typed over. `control` names the control it was typed in, when another control can edit the same field (a
 * post's search title, in the post writer and in the SEO view): only that control's own save is written over unseen.
 */
export function commitDraft<T>(base: ProjectSnapshot | null, commit: () => T, text: string | null = null, opts: DraftOptions = {}): T {
  const prev = draft;
  draft = { base, text, ...opts, check: !!opts.check };
  try {
    return commit();
  } finally {
    draft = prev;
  }
}

/**
 * A refusal the control that made an edit answers itself, beside the field, instead of an error toast: it returns
 * true when it has said so (see claimRefusals).
 */
export type RefusalSink = (error: { code: string; message: string; details?: unknown }) => boolean;

/** The control committing an edit, which hears whether it was refused (see claimRefusals). */
export let refusalSink: RefusalSink | null = null;

/**
 * Commit edits from `commit` (it calls applyOps) whose refusal `sink` may answer at the field they were made in: a
 * value a component requires that the edit would have emptied, say. A refusal it does not take is a toast, as usual.
 */
export function claimRefusals<T>(sink: RefusalSink, commit: () => T): T {
  const prev = refusalSink;
  refusalSink = sink;
  try {
    return commit();
  } finally {
    refusalSink = prev;
  }
}

/**
 * Send a control's save through its lane (lib/pick-gate, sendInLane): while a save of the same lane is on its way, or
 * its steps come as a burst, only the newest waits, and goes once that save has been answered. A save held goes as the
 * commit it was made in (its typed draft, the field that hears its refusal), never as whatever is being committed then.
 * One that cannot wait is sent at once: checked before it is applied (commitIfUnchanged), or typed while the AI ran.
 */
export function saveInLane(key: string, send: () => unknown, keep = false): unknown {
  if (checked || draft?.check) return send();
  const made = { draft, refusalSink };
  // A kept save this one sends ahead of itself (pick-gate) takes the picks held before it along: each is an edit of its
  // own, never one of this commit (see sendPicksAhead). This save, sent now or later, goes as the commit it was made in.
  draft = null;
  refusalSink = null;
  try {
    return sendInLane(
      key,
      () => {
        const now = { draft, refusalSink };
        ({ draft, refusalSink } = made);
        try {
          return send();
        } finally {
          ({ draft, refusalSink } = now);
        }
      },
      undefined,
      keep
    );
  } finally {
    ({ draft, refusalSink } = made);
  }
}

/**
 * Send every colour pick held back while a save of its swatch is on its way (lib/pick-gate), ahead of an edit, an Undo
 * or a request to the AI that is about to reach the project. Each is an edit of its own: never one of the commit being
 * sent (its typed draft, its field's refusals, its check), even when that commit is what asked.
 */
export function sendPicksAhead(picksBefore?: number): void {
  const was = { draft, refusalSink, checked };
  draft = null;
  refusalSink = null;
  checked = null;
  try {
    sendHeldPicks(picksBefore);
  } finally {
    ({ draft, refusalSink, checked } = was);
  }
}

/** What became of an edit committed with commitIfUnchanged. `where` names what it writes ("Split hero on Home"). */
export type CheckedOutcome =
  | { kind: 'applied'; where: string }
  /** Checked only (`checkOnly`): every field it writes still holds what it held, and nothing was written. */
  | { kind: 'unchanged'; where: string }
  /** Something it writes was edited meanwhile: applying it would replace that newer edit. */
  | { kind: 'changed'; where: string }
  /** What it writes was removed meanwhile: `what` says what is missing ("list item", "element", "page"). */
  | { kind: 'gone'; what: string; where: string }
  /** The project is busy: the AI is working on it, or (with `message`) the project said why it is locked. */
  | { kind: 'busy'; message?: string }
  /** The project it was asked for in is no longer open. */
  | { kind: 'closed' }
  /**
   * Not saved. `refused`: the project turned the change itself down (it is not valid), before saving any of it.
   * `finishable`: its save did not finish, and finishing it (Project health's Retry, reopening) puts it in the project.
   * `journal`: its save stopped with this journal on disk, which reopening the project finishes (#6489).
   */
  | { kind: 'failed'; message: string; refused?: true; finishable?: true; journal?: number };

export interface CheckedCommit {
  base: ProjectSnapshot;
  checkOnly: boolean;
  /** What was typed for it, read as unsent while it waits its turn (see inTurn). */
  unsent: UnsentText | null;
  outcome: Promise<CheckedOutcome> | null;
}
/** The commit in progress in commitIfUnchanged: commitOps checks the edit it is handed. */
export let checked: CheckedCommit | null = null;

/**
 * Whether an edit made now is one commitIfUnchanged checks (an import placed as it lands): checked field by field in
 * its turn, it is sent at no revision of its caller's, which its turn may already have moved past.
 */
export const inCheckedCommit = () => checked !== null;

/**
 * Commit an edit the author asked for earlier, once the work it waited on (an import) has finished, wherever the
 * author is by then. `commit` calls the change handler of the field the edit was asked for, kept from that moment,
 * so the edit goes to that field and never to whatever is selected now. `base` is the project as that field's
 * editor showed it then. The edit applies only in the same opening of the project, and only while every field it
 * writes still holds what it held in `base`: it never replaces a newer edit, and never lands on something removed
 * meanwhile. With `checkOnly`, the edit names the field and is checked the same way, but not written (the field
 * already holds what was asked for). One edit per commit. The caller follows the work as a save in flight, from
 * where it began. It takes its turn with the opening's typed saves; `unsent` is what was typed for it, offered back to
 * copy while it waits.
 */
export function commitIfUnchanged(
  base: ProjectSnapshot,
  commit: () => unknown,
  opts: { checkOnly?: boolean; unsent?: UnsentText } = {}
): Promise<CheckedOutcome> {
  const prev = checked;
  const c: CheckedCommit = { base, checkOnly: !!opts.checkOnly, unsent: opts.unsent ?? null, outcome: null };
  checked = c;
  try {
    commit();
  } catch (e) {
    c.outcome ??= Promise.resolve({ kind: 'failed', message: errorText(e) });
  } finally {
    checked = prev;
  }
  return c.outcome ?? Promise.resolve({ kind: 'failed', message: 'That change could not be made.' });
}
