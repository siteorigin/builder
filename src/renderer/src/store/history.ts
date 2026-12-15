/** Undo and Redo, what they say and show once done, and putting back what was selected before a deletion. */
import type { ProjectSnapshot, HistoryExpectation } from '@shared/api';
import type { ApplyResult } from '@shared/ops';
import { refKey, type ElementRef, type OwnerRef, type ProjectState } from '@shared/types';
import { keepSeoSubject } from '../lib/seo-view';
import { authorSnapshot, viewedSnapshot } from '../lib/view-as-snapshot';
import { keepViewValid, refExists, treeFor } from '@shared/model';
import { activeWorkspace } from '../lib/workspace';
import { earlyPending } from '../lib/early-selection';
import { onEditBegun, trackApply, type ApplyOutcome } from '../lib/pending';
import { isRemoteOpening } from '@shared/remote-snapshot';
import type { LayerSet } from '../lib/layer-set';
import type { SlotTarget } from '@shared/slot-target';
import { changedPages, historyNotice, pageInSight } from '../lib/history-notice';
import { historyChangeRefs, SITE_DOC } from '../lib/history-change';
import { templateOwner } from '@shared/template-view';
import { hasRoom, liveFor } from '../lib/live-session';
import { appliedCount, guestUndo } from '../lib/history-steps';
import type { Toast, UndoTarget } from './types';
import type { State } from './state';
import { api } from './api';
import { getState, useStore, setState } from './instance';
import { withdrawConfirm, confirmDialog } from './confirm';
import { toast, errorText, toastWithId, dismissToast } from './toasts';
import { pageOpener } from './openers';
import { sendPicksAhead } from './drafts';
import { switchingIn } from './switching';

/** Send an Undo or Redo (`start`) and follow it like an edit, so Save (and leaving) waits for it and hears if it failed.
 *  One refused before writing anything (nothing left to undo) is no failure. A colour picked before it reaches the
 *  project first (lib/pick-gate), so an Undo right after a drag takes back the whole drag. `press`: a press of Undo or
 *  Redo (projectHistory), which is no change the author started; `guarded` when it waited behind another, so the
 *  project refusing it once History has moved on (STALE_REVISION) is no failure either. */
export function trackHistory<T extends ApplyResult | null | undefined>(start: () => Promise<T>, press?: { guarded: boolean }): Promise<T> {
  sendPicksAhead();
  const run = start();
  trackApply(
    run.then((r) => ({
      ok: !r || r.ok || r.error?.code === 'INVALID_ARGUMENT' || (!!press?.guarded && r.error?.code === 'STALE_REVISION'),
      message: r?.error?.message
    })),
    !press
  );
  return run;
}

/** How long a saved Undo or Redo waits for the editor to show it before asking for the whole project again (projectHistory). */
const HISTORY_SHOWN_MS = 3000;
/** An Undo or Redo is on its way (projectHistory): sent, and not shown yet, or a guest's change is being asked about. */
let historyBusy = false;
/**
 * Separate presses of Undo and Redo made while a step is on its way (#4058), in the order they were made, sent in turn
 * once the editor shows the step before them: those made the same way in a row together, as one step (#5305). Null
 * while presses are dropped instead: no step is on its way, or a guest's change is being asked about.
 */
let historyQueue: Array<'undo' | 'redo'> | null = null;
/**
 * Presses sent together (#5305) that may come back: the project takes as many steps as it can in one go and says how
 * many (ApplyResult.historySteps), and the presses it did not take wait again, first in line. Let go of with the presses
 * waiting, so a reply never brings back presses dropped meanwhile.
 */
let pressesSent: { count: number } | null = null;
/** Lands the presses waiting, followed as a change on its way (lib/pending) so Save and leaving wait for them too. */
let pressesLanded: (() => void) | null = null;

/** The presses waiting are let go of, unsent, with those sent together that could come back: Save and leaving no longer wait for them. */
function dropPresses() {
  if (historyQueue) historyQueue.length = 0;
  pressesSent = null;
  landPresses();
}

/** Save and leaving stop waiting for presses once none waits and none sent together can come back. */
function landPresses() {
  if (historyQueue?.length || pressesSent) return;
  pressesLanded?.();
  pressesLanded = null;
}

/** Counts interruptHistory: a press made before a count moved (one still saving the writer's typing first) is dropped. */
let interruptions = 0;
export const historyInterruptions = () => interruptions;

/**
 * The author started a change (an edit on its way, text typed, a control changed), or the project is being left: the
 * presses waiting are dropped, and so are presses made until the step on its way is done, so none made before the
 * change is taken after it (#4058). The next press after that step starts from History as it then stands.
 */
export function interruptHistory() {
  interruptions++;
  dropPresses();
  historyQueue = null;
}
onEditBegun(interruptHistory);

/** The author typed into a field or changed a control (an `input` event they made: one the editor dispatches itself,
 *  filling a search box, is none). */
export function noteInput(e?: Event) {
  if (e && !e.isTrusted) return;
  interruptHistory();
}

/** Nothing is on its way any more: the next press is sent at once. */
function releaseHistory() {
  dropPresses();
  historyQueue = null;
  historyBusy = false;
}

/**
 * Undo or redo the project, from any button, shortcut or menu. A failure is said at once. One whose change is not on
 * the page shown says what it changed and where, and offers that page (#903): the author sees nothing happen otherwise.
 *
 * One step goes at a time, until the editor shows it (#1452). Held down, the key repeats far faster than a step is
 * saved and shown: a repeat made meanwhile (`repeat`: a held key's, or a press that may be one), in either direction,
 * is dropped, never kept for later, so letting go stops within a step of what the editor shows instead of undoing on
 * for seconds. A separate press made meanwhile (a key pressed again, a click, a menu choice) is not dropped (#4058):
 * the presses wait their turn and each takes one step, in the order made. They go once the step before them is saved
 * and shown, and only while History is just as that step left it: a change the author starts meanwhile drops the
 * presses still waiting, so nothing pressed before an edit is taken after it, and the project refuses one sent after
 * a change it has not shown yet (a guest's, say), changing nothing. Presses waiting that go the same way in a row go
 * together, as one step through as many of History's steps (#5305): a quick run of presses is one save and one
 * update of the editor, not one for each, and lands where the presses one at a time would.
 *
 * An Undo that would take back a live-session guest's change (#2192) asks first, naming it, and sends nothing unless
 * the author confirms; it then takes back only that step as it was shown, and the project refuses it once History has
 * moved on. A press waiting that reaches a guest's change asks the same, and the presses after it are dropped, as
 * are presses made while the question is open.
 */
export function projectHistory(action: 'undo' | 'redo', repeat = false) {
  // Nor a step through History while main opens another conversation (#5403): it would take one the editor doesn't show.
  if (switchingIn(getState().snapshot?.workspaceKey)) {
    if (!repeat)
      toast(
        `Nothing was ${action === 'undo' ? 'undone' : 'redone'}, because another conversation is being opened. Try again once it shows.`,
        'info'
      );
    return;
  }
  if (historyBusy) {
    if (repeat || !historyQueue) return;
    // Followed until they land, once however many wait: presses sent together may come back while none waits.
    if (!pressesLanded) trackApply(new Promise<ApplyOutcome>((r) => (pressesLanded = () => r({ ok: true }))), false);
    historyQueue.push(action);
    return;
  }
  startHistory(action, getState().snapshot);
}

/**
 * Take a step from History as `shown` shows it (projectHistory), asking first when it is a guest's change (#2192).
 * `expected`: the press waited behind another, and goes only while the project is as `shown` shows it.
 */
function startHistory(action: 'undo' | 'redo', shown: ProjectSnapshot | null, expected?: HistoryExpectation) {
  const guest =
    action === 'undo' && shown ? guestUndo(shown.history?.entries ?? [], hasRoom(liveFor(getState().live, shown.workspaceKey))) : null;
  if (!guest) return sendHistory(action, shown, undefined, expected);
  const workspaceKey = shown!.workspaceKey;
  // The question takes no presses: those waiting go, and those made while it is open are dropped.
  dropPresses();
  historyQueue = null;
  historyBusy = true;
  // The project it was asked about closing takes the question with it.
  const stop = useStore.subscribe((s) => void (s.snapshot?.workspaceKey !== workspaceKey && withdrawConfirm(GUEST_UNDO_KEY)));
  const answered = (ok: boolean | null) => {
    stop();
    historyBusy = false;
    const now = getState().snapshot;
    // Answered for the project it was asked in, or not at all.
    if (ok !== true || now?.workspaceKey !== workspaceKey) return;
    sendHistory('undo', now, { workspaceKey, entryId: guest.entryId, revision: guest.revision, label: guest.label });
  };
  // A question that could not be asked sends nothing, and never holds Undo and Redo back.
  void confirmDialog({
    title: guest.title,
    body: guest.body,
    subject: guest.label,
    confirmLabel: 'Undo their change',
    cancelLabel: 'Keep it',
    tone: 'caution',
    icon: 'revert',
    key: GUEST_UNDO_KEY
  }).then(answered, () => answered(null));
}

/** Names the question an Undo of a guest's change asks (projectHistory). */
const GUEST_UNDO_KEY = 'guest-undo';

/**
 * Send an Undo or Redo (projectHistory), followed until the editor shows it. A guest's change taken back as confirmed
 * is said even when nothing on the page shown changes (an SEO title, say), as long as no notice says so already.
 * `expected`: a press that waited behind another (#4058), which the project takes only while History is as the editor
 * showed it; refused once it has moved on, it is dropped unsaid, as a press made too late. With a `count`, presses made
 * the same way in a row, sent together (#5305).
 */
function sendHistory(
  action: 'undo' | 'redo',
  before: ProjectSnapshot | null,
  confirmed?: { workspaceKey: string; entryId: string; revision: number; label: string },
  expected?: HistoryExpectation
) {
  const run = trackHistory(
    () =>
      action === 'redo'
        ? expected
          ? api.project.redo(expected)
          : api.project.redo()
        : expected
          ? api.project.undo(undefined, expected)
          : confirmed
            ? api.project.undo({ workspaceKey: confirmed.workspaceKey, entryId: confirmed.entryId, revision: confirmed.revision })
            : api.project.undo(),
    { guarded: !!expected }
  );
  // An Undo of a deletion made here selects what it brings back (#4199); a Redo of one lets it go, as any change does.
  // Several sent together select what each brings back in turn, so the last of them stays selected.
  if (action === 'undo')
    followRestore(
      before,
      confirmed ? [confirmed.entryId] : before ? historyEntries('undo', authorSnapshot(before), expected?.count ?? 1) : [],
      run
    );
  const sentFrom = placeSent();
  historyBusy = true;
  historyQueue ??= [];
  const together = (expected?.count ?? 1) > 1 ? (pressesSent = { count: expected!.count! }) : null;
  /** Presses sent together that all went, or none: none of them comes back to wait again. */
  const settled = (r: ApplyResult | null | undefined) => {
    if (!together || pressesSent !== together || (r?.ok && (r.historySteps ?? 0) < together.count)) return;
    pressesSent = null;
    landPresses();
  };
  void run.then(
    (r) => {
      settled(r);
      if (expected && r?.error?.code === 'STALE_REVISION') return;
      if (r && !r.ok && r.error) toast(r.error.message, 'error');
      else if (r?.ok && before) {
        void noticeElsewhere(action, r, before).then((said) => {
          if (!said && confirmed && getState().snapshot?.workspaceKey === confirmed.workspaceKey)
            historyToast(`Undid “${confirmed.label}”.`);
        });
        void showHistoryChange(r, before, sentFrom);
      }
    },
    (e: unknown) => (settled(null), toast(errorText(e), 'error'))
  );
  const viewing = getState().viewAs?.id;
  // It settles once, and only then can the next go.
  stepShown(
    action,
    before,
    run,
    HISTORY_SHOWN_MS,
    () => !!historyQueue?.length || (!!together && pressesSent === together),
    (r) => takeNext(action, before, r, together, viewing)
  );
}

/**
 * The step `action` took from History as `before` showed it is shown, or let go of (stepShown, with its reply `r` when
 * that came first). The next presses waiting go now, while the editor shows just what the step left: the same opening
 * (and View as preview) at the step's own revision, the next after the one it was sent at, with History's steps as they
 * were and the steps it took taken. Those made the same way in a row go together (#5305); of presses sent `together`,
 * those the project did not take go first. Anything else (another change saved or shown since, a refusal, the project
 * left or being left) drops the presses waiting. History is read as the author's own (a View as preview's shows none
 * of its steps to a copy editor), and the step is sent from what the editor shows.
 */
function takeNext(
  action: 'undo' | 'redo',
  before: ProjectSnapshot | null,
  r: ApplyResult | null,
  together: { count: number } | null,
  viewing: string | undefined
) {
  const s = getState();
  const now = s.snapshot;
  // A live-session guest's Undo and Redo take only its own edits (#4648), which its History does not list: what the
  // host offers it next says whether there is another to take. Its presses go one at a time.
  const guest = !!before && isRemoteOpening(before.workspaceKey);
  // How many steps it took: one, unless it was presses sent together, which the reply says.
  const took = !r?.ok ? 0 : together ? (r.historySteps ?? 0) : 1;
  const exact =
    !!r?.ok &&
    !!now &&
    !s.leaving &&
    s.viewAs?.id === viewing &&
    now.workspaceKey === before?.workspaceKey &&
    // Nothing saved between what the editor showed when the step was sent and the step itself (a setting, say).
    r.revision === before.revision + 1 &&
    now.revision === r.revision &&
    took >= 1 &&
    took <= (together?.count ?? 1) &&
    (guest || historyMoved(authorSnapshot(before), authorSnapshot(now), action, took));
  const mine = !!together && pressesSent === together;
  if (mine) pressesSent = null;
  // Those it did not take wait again, first in line, as pressed.
  if (exact && mine && historyQueue) historyQueue.unshift(...Array.from({ length: together.count - took }, () => action));
  const shown = now && authorSnapshot(now);
  while (exact && shown && historyQueue?.length) {
    const next = historyQueue[0];
    let run = 1;
    while (!guest && historyQueue[run] === next) run++;
    historyQueue.splice(0, run);
    const entryId = guest ? guestStepFor(next, shown) : historyEntryFor(next, shown);
    // Nothing left to take that way: pressed on their own just then, they would change nothing either. Presses beyond
    // what is left would change nothing after it.
    if (entryId === undefined) continue;
    const count = guest ? 1 : Math.min(run, stepsLeft(next, shown));
    startHistory(next, now, { workspaceKey: now.workspaceKey, revision: now.revision, entryId, ...(count > 1 ? { count } : {}) });
    // Followed by the step itself from here on.
    landPresses();
    return;
  }
  releaseHistory();
}

/**
 * Whether History as `now` shows it is History as `before` showed it moved `took` steps `action`'s way, and nothing
 * else: the same steps, in the same order.
 */
function historyMoved(before: ProjectSnapshot, now: ProjectSnapshot, action: 'undo' | 'redo', took: number): boolean {
  const was = before.history?.entries ?? [];
  const is = now.history?.entries ?? [];
  if (was.length !== is.length || was.some((e, i) => e.id !== is[i].id)) return false;
  return appliedCount(is) === appliedCount(was) + (action === 'redo' ? took : -took);
}

/** How many of History's steps, as `snap` shows it, are left to take `action`'s way. */
function stepsLeft(action: 'undo' | 'redo', snap: ProjectSnapshot): number {
  const entries = snap.history?.entries ?? [];
  const cursor = appliedCount(entries);
  return action === 'undo' ? cursor : entries.length - cursor;
}

/** The `count` History entries Undo takes back, or Redo brings back, next, in that order, by History as `snap` shows it. */
function historyEntries(action: 'undo' | 'redo', snap: ProjectSnapshot, count: number): string[] {
  const entries = snap.history?.entries ?? [];
  const cursor = appliedCount(entries);
  const ahead = action === 'undo' ? entries.slice(Math.max(0, cursor - count), cursor).reverse() : entries.slice(cursor, cursor + count);
  return ahead.map((e) => e.id);
}

/**
 * A live-session guest's own next step, which way `action` goes (#4648): the host takes the one it offered when the
 * press arrives, so any name stands for it here. Undefined when there is none to take.
 */
function guestStepFor(action: 'undo' | 'redo', snap: ProjectSnapshot): string | undefined {
  return (action === 'undo' ? snap.history?.canUndo : snap.history?.canRedo) ? 'guest-step' : undefined;
}

/** The History entry an Undo takes back, or a Redo brings back, by History as `snap` shows it. */
function historyEntryFor(action: 'undo' | 'redo', snap: ProjectSnapshot): string | undefined {
  return historyEntries(action, snap, 1)[0];
}

/**
 * Calls `done` once the editor shows the step `run` takes, that opening is no longer shown, or the step was refused or
 * failed, with the step's reply when it has come. A step shows before its reply comes: the project announces it as
 * soon as its journal is on disk (ProjectSession.persist), while the rest of its save goes on. Until the reply it is
 * known by its History entry changing (another change shown meanwhile, an edit saved ahead of it, says nothing about
 * it); once saved, by its own revision. While presses wait behind it (`holding`), only the reply says where it left
 * the project, so it waits for that too. Saved and still not shown after `ms`, it asks for the whole project again,
 * every `ms` until it shows: an update lost on its way never lets a step go that the editor has not shown, nor holds
 * Undo and Redo back once the editor has caught up.
 */
function stepShown(
  action: 'undo' | 'redo',
  before: ProjectSnapshot | null,
  run: Promise<ApplyResult | null | undefined>,
  ms: number,
  holding: () => boolean,
  done: (r: ApplyResult | null) => void
): void {
  // With no project shown there is nothing to see: the reply is enough.
  if (!before) {
    void run.then(
      (r) => done(r ?? null),
      () => done(null)
    );
    return;
  }
  const { workspaceKey } = before;
  const entry = historyEntryFor(action, before);
  /** The step's own revision, once its reply has come. */
  let saved: number | null = null;
  let reply: ApplyResult | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let over = false;
  const shown = () => {
    const s = getState().snapshot;
    if (!s || s.workspaceKey !== workspaceKey) return true;
    if (saved !== null && s.revision >= saved) return true;
    return !holding() && entry !== undefined && s.history?.entries.find((e) => e.id === entry)?.applied === (action === 'redo');
  };
  const finish = () => {
    // Once: a reply that fails after the step was shown must not let go of the step that came after it.
    if (over) return;
    over = true;
    stop();
    clearInterval(timer);
    done(reply);
  };
  const stop = useStore.subscribe(() => void (shown() && finish()));
  void run.then(
    (r) => {
      if (over) return;
      reply = r ?? null;
      if (!r?.ok) return finish();
      saved = r.revision;
      if (shown()) return finish();
      timer = setInterval(() => {
        // The editor has fallen behind the project: presses waiting would go on from a History it has not shown, and
        // Save would wait on them for as long as it stays behind. They are dropped.
        dropPresses();
        void Promise.resolve()
          .then(() => api.project.resync())
          .catch(() => undefined);
      }, ms);
    },
    () => finish()
  );
}

/** The notice for an Undo or Redo that changed a page out of sight (see projectHistory). `label` stands in for a step
 *  the result does not name. */
async function noticeElsewhere(action: 'undo' | 'redo', r: ApplyResult, before: ProjectSnapshot, label?: string): Promise<boolean> {
  if (!changedPages(r.changed).length) return false;
  const opening = before.workspaceKey;
  // Judged once the step is shown: the page as it now stands, and whatever the editor shows by then. A step not shown
  // in time is not judged on a project that has not heard of it.
  if (!(await shownAt(r.revision, opening))) return false;
  const s = getState();
  if (s.snapshot?.workspaceKey !== opening) return false;
  const notice = historyNotice(action, r.label ?? label, r.changed, s, before.state, s.snapshot.state, r.historySteps);
  if (!notice) return false;
  const show = notice.show;
  historyToast(
    notice.text,
    show && {
      label: `Show ${show.title}`,
      opening,
      run: () => {
        const now = getState();
        if (now.snapshot?.workspaceKey !== opening || !now.snapshot.state.pages[show.pageId]) return;
        if (now.modal?.kind === 'history') setState({ modal: null });
        pageOpener?.(show.pageId);
      }
    },
    show && { opening, pageId: show.pageId }
  );
  return true;
}

/** The page the canvas showed, what was selected, and when, as an Undo or Redo was sent (showHistoryChange). */
interface SentFrom {
  pageId: string | null;
  selection: ElementRef | null;
  layerSet: LayerSet | null;
  slotTarget: SlotTarget | null;
  showSelection: number;
  /** Date.now(): the page's own scrolling since then has the last word (the bridge's showChange). */
  at: number;
}
const placeSent = (): SentFrom => {
  const s = getState();
  return {
    pageId: s.pageId,
    selection: s.selection,
    layerSet: s.layerSet,
    slotTarget: s.slotTarget,
    showSelection: s.showSelection,
    at: Date.now()
  };
};

/**
 * Whether the author has picked something else since `sent`: another element, layers or slot, or nothing in place of
 * an element still there. One the step itself took away (its selection let go as the change showed) is no pick.
 */
function pickedSince(s: State, sent: SentFrom, state: ProjectState): boolean {
  // Layers asked to show the selection, also the one selected already.
  if (s.showSelection !== sent.showSelection) return true;
  // The same element leading other layers picked with it, or alone now, is another pick too.
  if (s.selection) return !sent.selection || refKey(s.selection) !== refKey(sent.selection) || s.layerSet !== sent.layerSet;
  if (sent.selection && refExists(state, sent.selection)) return true;
  return (!!s.layerSet && s.layerSet !== sent.layerSet) || (!!s.slotTarget && s.slotTarget !== sent.slotTarget);
}

/**
 * Brings what an Undo or Redo changed on the page the canvas shows into view (#4060), as the step shows: on a long page
 * a change out of sight would look like nothing happened. Asked only while the canvas shows that page, as `sent`
 * found it, with nothing in front of it, and only of the step alone: nothing else saved with it or since, which the
 * elements would be read off too. The author picking something else meanwhile has the last word, and so does what a
 * step selected itself (an Undo of a delete, #4199), which the canvas shows as any selection. A change on a page out of
 * sight is said by its notice (noticeElsewhere).
 */
async function showHistoryChange(r: ApplyResult, before: ProjectSnapshot, sent: SentFrom): Promise<void> {
  const { pageId } = sent;
  const opening = before.workspaceKey;
  if (!pageId || r.revision !== before.revision + 1) return;
  if (!changedPages(r.changed).includes(pageId) && !r.changed?.includes(SITE_DOC)) return;
  if (!(await shownAt(r.revision, opening))) return;
  const s = getState();
  const snap = s.snapshot;
  if (snap?.workspaceKey !== opening || snap.revision !== r.revision || s.mode !== 'edit') return;
  if (s.pageId !== pageId || !pageInSight(s, pageId) || pickedSince(s, sent, snap.state)) return;
  const refs = historyChangeRefs(before.state, snap.state, pageId, r.changed);
  if (!refs.length) return;
  const picked = { selection: s.selection, layerSet: s.layerSet, slotTarget: s.slotTarget, showSelection: s.showSelection };
  setState({ showChange: { workspaceKey: opening, pageId, revision: r.revision, refs, asked: sent.at, picked } });
}

/** The page the latest History notice offers to show, until it is shown. */
let offeredPage: { id: number; opening: string; pageId: string } | null = null;

/**
 * Say what an Undo or Redo did, in the place of what the one before it said (#2742). `offers` is the page its action
 * shows: once that page is on the canvas, however it was opened, the notice has nothing left to offer and goes.
 */
function historyToast(text: string, action?: Toast['action'], offers?: { opening: string; pageId: string }) {
  const id = toastWithId(text, 'info', action, false, true);
  offeredPage = offers ? { id, ...offers } : null;
}

const offeredShown = (s: State, o: NonNullable<typeof offeredPage>) => s.snapshot?.workspaceKey === o.opening && pageInSight(s, o.pageId);

/**
 * Step History to an entry chosen in it, `count` changes away (api.project.stepHistory), followed like an Undo. It
 * goes only as far as History stood in `snap`: once History has moved on it is refused, for the author to choose again.
 */
export function stepHistory(entryId: string, direction: 'undo' | 'redo', count: number, snap: ProjectSnapshot): Promise<ApplyResult> {
  return trackHistory(() => api.project.stepHistory(entryId, direction, { revision: snap.revision, count }, snap.workspaceKey));
}

/**
 * Undo an AI turn on its own as reviewed in History (issue 164), followed like an Undo. Refused once the project has
 * moved on from the revision the review was worked out at, for the author to look again.
 */
export function revertAiTurn(
  entryId: string,
  reviewed: { revision: number; history: string },
  snap: ProjectSnapshot,
  items?: string[]
): Promise<ApplyResult> {
  return trackHistory(() => api.project.revertAiTurn(entryId, reviewed, snap.workspaceKey, items));
}

useStore.subscribe((s) => {
  const offered = offeredPage;
  if (!offered || !offeredShown(s, offered)) return;
  // Judged again once the navigation is done: leaving a view for another page puts the view away first (selectPage),
  // which shows the page behind it for a moment.
  queueMicrotask(() => {
    if (offeredPage !== offered || !offeredShown(getState(), offered)) return;
    offeredPage = null;
    setState({ historyRetired: offered.id });
    dismissToast(offered.id);
  });
});

/**
 * The Undo for a notification about one committed change (a `commitOps` result). It undoes that history entry, in
 * the project it was made in, and never whatever happens to be newest: when later edits leave it no way to do that
 * on its own, it says why and opens History at the entry. None when the change made no history entry, or its
 * project is no longer the one open.
 */
/**
 * Resolves once the editor shows the project at `revision` or later (true), or after a moment without it (false): a
 * change made outside an apply (a design just made, a component imported) is shown before anything acts on it. Another
 * project open (or none) never shows it: false at once.
 */
export function shownAt(revision: number, workspaceKey: string, ms = 3000): Promise<boolean> {
  const ok = () => {
    const s = getState().snapshot;
    return !!s && s.workspaceKey === workspaceKey && s.revision >= revision;
  };
  if (ok()) return Promise.resolve(true);
  if (getState().snapshot?.workspaceKey !== workspaceKey) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      stop();
      clearTimeout(timer);
      resolve(v);
    };
    const stop = useStore.subscribe(() => {
      if (ok()) done(true);
      else if (getState().snapshot?.workspaceKey !== workspaceKey) done(false);
    });
    const timer = setTimeout(() => done(ok()), ms);
  });
}

// ---------------------------------------------------------------------------
// An Undo that brings back what Delete took selects it again (#4199), as Delete let it go.
// ---------------------------------------------------------------------------

/**
 * A deletion made in this window: its History entry and the revision it landed at (null while it is on its way), what
 * it took, and what stood for that as selected.
 */
interface Deletion {
  workspaceKey: string;
  entryId: string | null;
  revision: number | null;
  owner: OwnerRef;
  ids: string[];
  selection: ElementRef;
  layerSet: LayerSet | null;
}
/** The deletions an Undo can still take back: those on their way, and those History still holds for the opening shown. */
let deletions: Deletion[] = [];

/**
 * Note a deletion as it is sent (lib/actions deleteSelection, deleteLayers): an Undo of it selects what it brings back,
 * as `selection` and `layerSet` (the layers selected together, the same one leading). It is noted before it lands, since
 * the editor can show it, and the author press Undo, before its reply comes. Call what this returns with its reply once
 * it lands, or with nothing when it does not.
 */
export function noteDeletion(
  workspaceKey: string,
  what: Omit<Deletion, 'workspaceKey' | 'entryId' | 'revision'>
): (landed?: { entryId?: string; revision: number }) => void {
  const mine: Deletion = { workspaceKey, entryId: null, revision: null, ...what };
  deletions.push(mine);
  return (landed) => {
    if (!landed?.entryId) {
      // No Undo takes back what never landed: one following it goes too.
      deletions = deletions.filter((d) => d !== mine);
      restoring = restoring.filter((r) => r.deletion !== mine);
      return;
    }
    mine.entryId = landed.entryId;
    mine.revision = landed.revision;
    // What History has let go of (a redo branch replaced, the oldest past its limit), or another opening's, goes: judged
    // only by a History shown since it landed, which one still catching up has not heard of.
    const snap = getState().snapshot;
    const held = new Set(snap?.history?.entries.map((e) => e.id));
    deletions = deletions.filter(
      (d) =>
        d.workspaceKey === snap?.workspaceKey &&
        (d.entryId === null || d.revision === null || snap.revision < d.revision || held.has(d.entryId))
    );
  };
}

/**
 * An Undo of a deletion on its way: what it brings back is selected in the update that shows it (shownUpdate), unless
 * the author picked something else (or a slot) after it was sent. `picked`: what was selected when it was sent, or
 * what an Undo before it selected since; `sent`: the revision shown then; `revision`: its reply's, once that has come.
 */
interface Restoring {
  deletion: Deletion;
  picked: Pick<State, 'selection' | 'layerSet' | 'slotTarget'>;
  sent: number;
  revision: number | null;
}
/** In the order sent: a notice's Undo can be clicked while a press of Undo is on its way. */
let restoring: Restoring[] = [];

const deletedBack = (d: Deletion, state: ProjectState) => {
  const tree = treeFor(state, d.owner);
  return !!tree && d.ids.every((id) => Object.hasOwn(tree.nodes, id));
};
/** Whether everything `d` took is gone from `state`: only then can an Undo of it bring it back. */
const deletedAll = (d: Deletion, state: ProjectState) => {
  const tree = treeFor(state, d.owner);
  return !tree || !d.ids.some((id) => Object.hasOwn(tree.nodes, id));
};

/**
 * Follow an Undo of History entries `entryIds` (newest first: one, or several sent together, #5305), sent with `before`
 * shown, when it takes back deletions made here: noted with those entries, or else any still on its way with what it
 * took gone from `before` (an Undo pressed as soon as one showed, the newest change). It shows as what was deleted
 * coming back, which can come before its reply: an Undo of an older deletion from its notice puts it back as a new
 * change, which History knows only by its revision. One that brings nothing back (an entry the project did not take
 * after all) is let go once its reply's revision shows.
 */
function followRestore(before: ProjectSnapshot | null, entryIds: readonly string[], run: Promise<ApplyResult | null | undefined>) {
  if (!before) return;
  const here = deletions.filter((d) => d.workspaceKey === before.workspaceKey && deletedAll(d, before.state));
  // Taken back in turn, the newest first, each selecting what it brings back: the oldest stays selected, as when they
  // are pressed one at a time.
  const noted = entryIds.flatMap((id) => here.filter((d) => d.entryId === id));
  // Several on their way are each followed, the newest first: those an Undo brings back together are selected in turn,
  // so the one sent first, which took all of it (a later one asked for what it was already taking), is what stays.
  const followed = noted.length ? noted : here.filter((d) => d.entryId === null).reverse();
  const s = getState();
  for (const deletion of followed) {
    const mine: Restoring = {
      deletion,
      picked: { selection: s.selection, layerSet: s.layerSet, slotTarget: s.slotTarget },
      sent: before.revision,
      revision: null
    };
    restoring.push(mine);
    const drop = () => void (restoring = restoring.filter((r) => r !== mine));
    void run.then((r) => {
      if (!restoring.includes(mine)) return;
      if (!r?.ok) return drop();
      mine.revision = r.revision;
      // Shown already without bringing it back (what came back is selected as it shows), or its project left: done.
      const now = getState().snapshot;
      if (now?.workspaceKey !== deletion.workspaceKey || now.revision >= r.revision) drop();
    }, drop);
  }
}

/**
 * What the Undo followed brings back selected, as `snap` shows it in the editor's `view` (the page shown, kept valid
 * with it), while what is selected (`now`) is still what was when it was sent. Only where the author edits it: its page
 * on the canvas with nothing in front of it, or the component or layout being edited. Null when not, which leaves the
 * selection as it is (one on another page is offered by its notice, #903).
 */
function restoredSelection(
  r: Restoring,
  now: Restoring['picked'],
  view: State,
  snap: ProjectSnapshot
): Pick<State, 'selection' | 'layerSet'> | null {
  const { deletion: d, picked } = r;
  if (now.selection !== picked.selection || now.layerSet !== picked.layerSet || now.slotTarget !== picked.slotTarget) return null;
  if (snap.workspaceKey !== d.workspaceKey || view.mode !== 'edit' || activeWorkspace(view)) return null;
  // A theme component shown over the canvas from the Components tab (#3470), or Component Studio's board, puts what is
  // under it out of reach (lib/component-open, Editor's Escape).
  if (view.componentPreview && view.leftTab === 'components' && view.componentPreview.opening === snap.workspaceKey) return null;
  if (view.definitionMode?.studio?.board) return null;
  const shown = view.definitionMode
    ? { kind: 'component', id: view.definitionMode.definitionId }
    : view.templateMode
      ? templateOwner(view.templateMode)
      : { kind: 'page', id: view.pageId };
  if (shown.kind !== d.owner.kind || shown.id !== d.owner.id) return null;
  if (!deletedBack(d, snap.state) || !refExists(snap.state, d.selection)) return null;
  return { selection: d.selection, layerSet: d.layerSet };
}

/**
 * The editor's update for a project update of the opening it shows (App's `project:changed`): the snapshot, with the
 * current page, the one editing everywhere returns to, and the selection kept valid in the same update, so nothing is
 * ever shown or sent for what has gone. A selection whose page, element, part or list item went (an Undo took it away)
 * goes with it, so a Redo that brings it back never leaves it selected, and acted on, while the author has moved on; a
 * component edited everywhere that went ends that mode (#196). What an Undo of a deletion made here brings back is
 * selected in that same update (#4199), so a key pressed as soon as it shows acts on it.
 */
export function shownUpdate(raw: ProjectSnapshot, s: State = getState()): Partial<State> {
  // As the role the author views the editor as shows it (#5206): their own snapshot otherwise.
  const snap = viewedSnapshot(raw, s.viewAs);
  const view = keepViewValid(snap.state, s);
  // A new element selected as the canvas shows it, its save still on its way (lib/stand-ins): an update that does not
  // have it yet (another change landing first) keeps it, on the page it was made on.
  if (
    view.selection === null &&
    earlyPending(s.selection) &&
    view.pageId === s.pageId &&
    view.definitionMode === s.definitionMode &&
    (!('templateMode' in view) || view.templateMode === s.templateMode)
  )
    delete view.selection;
  let update: Partial<State> = { snapshot: snap, runtime: snap.runtime, ...view, ...keepSeoSubject(snap.state, s.seoSubject) };
  if (!restoring.length) return update;
  let now: Restoring['picked'] = { selection: s.selection, layerSet: s.layerSet, slotTarget: s.slotTarget };
  for (const r of restoring) {
    const back = snap.workspaceKey === r.deletion.workspaceKey && snap.revision > r.sent && deletedBack(r.deletion, snap.state);
    // Not shown yet; or shown (by its reply's revision) without bringing it back; or its project left.
    if (!back && snap.workspaceKey === r.deletion.workspaceKey && (r.revision === null || snap.revision < r.revision)) continue;
    restoring = restoring.filter((x) => x !== r);
    const sel = back ? restoredSelection(r, now, { ...s, ...update }, snap) : null;
    if (!sel) continue;
    update = { ...update, ...sel };
    // What it selected is no choice of the author's: an Undo still on its way goes on from it.
    const after = { selection: sel.selection, layerSet: sel.layerSet, slotTarget: null };
    const was = now;
    for (const o of restoring)
      if (o.picked.selection === was.selection && o.picked.layerSet === was.layerSet && o.picked.slotTarget === was.slotTarget)
        o.picked = after;
    now = after;
  }
  return update;
}

export function undoAction(r: { entryId?: string; revision: number; workspaceKey: string }): Toast['action'] {
  const { entryId, workspaceKey } = r;
  if (!entryId || !workspaceKey || getState().snapshot?.workspaceKey !== workspaceKey) return undefined;
  // History opens at the entry only while its project is still the one open.
  const history = {
    label: 'History',
    opening: workspaceKey,
    run: () => {
      if (getState().snapshot?.workspaceKey === workspaceKey) setState({ modal: { kind: 'history', entryId } });
    }
  };
  return {
    label: 'Undo',
    undoes: { entryId, workspaceKey, revision: r.revision },
    run: () => {
      const before = getState().snapshot;
      const sentFrom = placeSent();
      const run = trackHistory(() => api.project.undoEntry(entryId, workspaceKey));
      // A deletion's notice brings back what it took selected (#4199), as Undo does.
      if (before?.workspaceKey === workspaceKey) followRestore(before, [entryId], run);
      void run.then(
        (res) => {
          if (!res.ok)
            toast(res.error?.message ?? 'That change could not be undone.', 'error', res.error?.code === 'CONFLICT' ? history : undefined);
          // Its notice has gone with the click: one on another page by now says where it was undone (#903).
          else if (before?.workspaceKey === workspaceKey) {
            void noticeElsewhere('undo', res, before, before.history?.entries.find((e) => e.id === entryId)?.label);
            void showHistoryChange(res, before, sentFrom);
          }
        },
        () => toast('That change could not be undone.', 'error', history)
      );
    }
  };
}

/** Whether a notification's Undo still has its change to undo: same project, and the entry is still applied. */
export function undoAvailable(t: UndoTarget, snap: ProjectSnapshot | null): boolean {
  if (!snap || snap.workspaceKey !== t.workspaceKey) return false;
  if (snap.revision < t.revision) return true;
  return snap.history.entries.some((e) => e.id === t.entryId && e.applied);
}
