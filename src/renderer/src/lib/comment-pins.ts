/**
 * Comment pin mode on the canvas (#4547, shared/comment-pins). While it is on, a click on the page drops a numbered pin
 * on the element under the pointer (the page's bridge reports the click as `commentPoint` instead of selecting), takes
 * a crop of the canvas around the element (lib/canvas-capture) and opens the pin's editor beside it. The pins of the
 * open project are the store's `commentPins`, saved in its workspace state as they change. Send hands the included pins
 * of the page to the AI chat as one message (the store's `chatRequest`). Once it is sent they stay on the page, read-only,
 * with the status of the request they went with (#4548), until they are cleared or reopened as drafts.
 *
 * The editing rules: what the editor holds is the pin's `draft` until it is kept. Clicking outside the editor (or Done)
 * keeps a draft that says something; one that says nothing leaves the pin as it was, and takes away a pin never kept.
 * Escape puts back what was kept, and takes away a pin never kept.
 */
import { aiFeaturesOn } from './ai-features';
import type { BridgeDesc } from '@shared/model';
import { descOf, refExists } from '@shared/model';
import { isRemoteOpening } from '@shared/remote-snapshot';
import {
  MAX_COMMENT_PINS,
  MAX_SHOWN_PINS,
  pinBreakpoint,
  pinRunLive,
  type CommentPin,
  type PinRun,
  type PinStatus
} from '@shared/comment-pins';
import type { AiEvent } from '@shared/api';
import { scopeForWidth } from '@shared/styles';
import { newId } from '@shared/ids';
import { api, getOverlay, getState, openRunThread, setState, toast, type State } from '../store';
import { activeWorkspace } from './workspace';
import { captureCanvasRect, canvasFrame, frameSettled } from './canvas-capture';
import { addNoteAt } from './notes';
import { showProjectNotes } from './project-tasks';
import {
  type PageRect,
  pinKey,
  sameAnchor,
  withNewPin,
  withPinOpened,
  keepPin,
  discardPinEdits,
  withPinCrop,
  withPinMoved,
  pagePins,
  sendablePins,
  afterSendPins,
  withDraftsKept,
  pinBatch,
  pinPlace,
  liveStatus,
  endedStatus,
  withRunStatus,
  withPinReopened,
  withoutDonePins,
  withoutPin,
  pinNoteDraft
} from './comment-pin-state';

export * from './comment-pin-state';

// ---------------------------------------------------------------------------
// The mode
// ---------------------------------------------------------------------------

/** Why Comment pin mode can't be on now, or null when it can: as a screenshot, a pin's crop needs the AI and a project of the author's own. */
export function commentModeRefusal(s: State = getState()): string | null {
  if (!s.snapshot || !aiFeaturesOn(s)) return 'AI features are off.';
  if (isRemoteOpening(s.snapshot.workspaceKey)) return 'Comment pins can be added in your own projects only.';
  if (s.snapshot.readOnly) return 'This project is open read-only, so comment pins can’t be kept with it.';
  // Viewing the editor as another role (#5206), whose AI requests wait for Author view.
  if (s.viewAs?.opening === s.snapshot.workspaceKey) return 'Comment pins wait for Author view.';
  if (s.mode !== 'edit' || s.templateMode || s.definitionMode || activeWorkspace(s) || !s.pageId)
    return 'Comment pins go on a page being edited on the canvas.';
  return null;
}

/**
 * The pins being saved as notes (#5313): each holds still until main has kept its note or refused it, so nothing
 * opens, moves or sends it meanwhile, and a second press waits for the first.
 */
const savingNotes = new Set<string>();

/** Whether Comment pin mode is on in the open project. */
export const commentModeOn = (s: Pick<State, 'commentMode' | 'snapshot'>): boolean =>
  !!s.commentMode && s.commentMode.workspaceKey === s.snapshot?.workspaceKey;

/** Turn Comment pin mode on, or say why it can't be. */
export function startCommentMode(): boolean {
  const s = getState();
  if (commentModeOn(s)) return true;
  const refused = commentModeRefusal(s);
  if (refused) return (toast(refused, 'info'), false);
  // What was selected steps aside: a click now drops a pin, and the selection's controls would take it instead.
  setState({ commentMode: { workspaceKey: s.snapshot!.workspaceKey }, regionCapture: null, selection: null, layerSet: null });
  return true;
}

/** Turn Comment pin mode off: an open pin's editor closes as a click outside it would close it. */
export function exitCommentMode() {
  const s = getState();
  if (!s.commentMode) return;
  setState({
    commentMode: null,
    openPin: null,
    ...(s.openPin ? { commentPins: keepPin(s.commentPins, s.openPin) } : {})
  });
}

export const toggleCommentMode = () => (commentModeOn(getState()) ? exitCommentMode() : startCommentMode());

/**
 * Open a pin's editor, closing another's as a click outside it would. It starts from what the pin kept (or what it
 * held when the editor was last open), so Escape puts back everything changed in it, its crop too.
 */
export function openPin(id: string | null) {
  const s = getState();
  if (s.openPin === id || (id && savingNotes.has(id))) return;
  const pins = withPinOpened(s.commentPins, s.openPin, id);
  setState({ openPin: id && pins.pins.some((p) => p.id === id) ? id : null, commentPins: pins });
}

/** Close the open pin's editor: kept as a click outside it keeps it, or with Escape (`discard`), put back as it was kept. */
export function closePin(discard = false) {
  const s = getState();
  if (!s.openPin) return;
  // A crop its editor was taking goes with what Escape puts back.
  if (discard) stopCrop(s.openPin);
  setState({
    openPin: null,
    commentPins: discard ? discardPinEdits(s.commentPins, s.openPin) : keepPin(s.commentPins, s.openPin)
  });
}

/**
 * Turn the mode off when it can no longer be on: the AI turned off, another project opened, Preview, a layout or a
 * component's design shown, or a workspace over the canvas. The pins stay.
 */
export function settleCommentMode(s: State, prev: State) {
  if (!s.commentMode) return;
  if (s.commentMode.workspaceKey !== s.snapshot?.workspaceKey) return void setState({ commentMode: null, openPin: null });
  if (commentModeRefusal(s)) return exitCommentMode();
  // Something selected to edit (in Layers, or from the canvas's own controls) leaves the mode: a pin's click and the
  // selection's handles never share the page.
  if ((s.selection && s.selection !== prev.selection) || (s.layerSet && s.layerSet !== prev.layerSet)) return exitCommentMode();
  // Another page, or a width where the open pin doesn't show: its editor closes as a click outside it would close it.
  const open = s.openPin ? s.commentPins.pins.find((p) => p.id === s.openPin) : undefined;
  if (s.openPin && (prev.pageId !== s.pageId || !open || pinBreakpoint(open) !== scopeForWidth(s.viewport))) closePin();
}

/** Save the open project's pins to its workspace state as they change, and turn the mode off when it can't stay on. */
export function persistCommentPins(s: State, prev: State) {
  const key = s.snapshot?.workspaceKey;
  // A project opened with pins sent before: where their requests stand now is read once, as they may have ended (or the
  // app closed under them) while it was not open.
  if (key && key !== prev.snapshot?.workspaceKey) reconcileSentPins();
  if (key && s.commentPins !== prev.commentPins && key === prev.snapshot?.workspaceKey && !s.snapshot?.readOnly && !isRemoteOpening(key))
    void api.project.saveLocalState({ commentPins: s.commentPins }, key);
  // After the save: what settling changes is saved after it, by the call its own change makes.
  settleCommentMode(s, prev);
  // Out of the mode, a sent pin's card (#4548) closes once its marker no longer shows (another page, width or project,
  // or its request done) or something is selected to edit, so it never comes back unasked.
  if (!s.commentMode && s.openPin && ((s.selection && s.selection !== prev.selection) || !shownPins(s).some((p) => p.id === s.openPin)))
    setState({ openPin: null });
}

// ---------------------------------------------------------------------------
// Dropping, moving and cropping
// ---------------------------------------------------------------------------

/**
 * The pins the canvas shows now: the page's own, at the width they were dropped at. While the mode is on, all of them;
 * otherwise, wherever the mode could be on, its sent pins not done yet (#4548), so a request still working, or one that
 * stopped, failed or needs the author, stays in sight until it is addressed.
 */
export function shownPins(s: State): CommentPin[] {
  const on = commentModeOn(s);
  if (!on && (!s.commentPins.pins.some((p) => p.sent && p.sent.status !== 'done') || commentModeRefusal(s))) return [];
  const here = scopeForWidth(s.viewport);
  return pagePins(s.commentPins, s.pageId).filter((p) => pinBreakpoint(p) === here && (on || (!!p.sent && p.sent.status !== 'done')));
}

/** What the page is asked to track for the pins the canvas shows (`shownPins`). */
export function trackedPins(s: State): Array<{ key: string; desc: BridgeDesc; point: null; nth: number }> {
  const st = s.snapshot?.state;
  if (!st) return [];
  return shownPins(s)
    .slice(0, MAX_SHOWN_PINS)
    .flatMap((p) => {
      try {
        return refExists(st, p.target)
          ? // The copy it is on, and only that one: never another copy in its place.
            [{ key: pinKey(p), desc: descOf(st, p.target), point: null, nth: p.occurrence ?? 0 }]
          : [];
      } catch {
        return [];
      }
    });
}

/** Whether a click on the page drops pins now: the mode is on, and no editor of a pin is open (that click closes it). */
const dropsPins = (s: State) => commentModeOn(s) && !commentModeRefusal(s);

/**
 * A click on the page in Comment pin mode (the bridge's `commentPoint`): with a pin's editor open, it closes that editor
 * as any click outside it does; otherwise a pin is dropped on the element under it, its crop taken, and its editor
 * opened.
 */
export function dropPin(
  chain: BridgeDesc[],
  rects: ReadonlyArray<PageRect | null>,
  at: { x: number; y: number },
  scroll: { x: number; y: number },
  nths: readonly number[] = []
) {
  const s = getState();
  if (!dropsPins(s)) return;
  if (s.openPin) return closePin();
  const st = s.snapshot!.state;
  const place = pinPlace(st, s.pageId!, chain, rects, at, scroll, nths);
  if (!place) return void toast('Pins go on the page’s own elements. Click a heading, a picture or a section.', 'info');
  if (s.commentPins.pins.length >= MAX_COMMENT_PINS)
    return void toast(`A project keeps up to ${MAX_COMMENT_PINS} pins. Clear the done ones or delete some first.`, 'info');
  const here = scopeForWidth(s.viewport);
  if (pagePins(s.commentPins, s.pageId).filter((p) => pinBreakpoint(p) === here).length >= MAX_SHOWN_PINS)
    return void toast(`A page shows up to ${MAX_SHOWN_PINS} pins at one width. Clear the done ones or delete some first.`, 'info');
  const { box, ...where } = place;
  const added = withNewPin(s.commentPins, { pageId: s.pageId!, viewport: s.viewport, ...where });
  setState({ commentPins: added.state, openPin: added.pin.id });
  void cropPin(added.pin.id, box);
}

/**
 * A pin's marker let go over the page at `at` (in the page's pixels): the pin moves onto the element there, and a new
 * crop is taken. False when nothing there can take it, which leaves it where it was.
 */
export function movePin(
  id: string,
  chain: BridgeDesc[],
  rects: ReadonlyArray<PageRect | null>,
  at: { x: number; y: number },
  scroll: { x: number; y: number },
  nths: readonly number[] = []
): boolean {
  if (savingNotes.has(id)) return false;
  const s = getState();
  const pin = s.commentPins.pins.find((p) => p.id === id);
  if (!pin || !commentModeOn(s) || !s.snapshot || pin.pageId !== s.pageId) return false;
  const place = pinPlace(s.snapshot.state, pin.pageId, chain, rects, at, scroll, nths);
  if (!place) return (toast('A pin can be moved onto another element of the page.', 'info'), false);
  const { box, ...where } = place;
  setState({ commentPins: withPinMoved(s.commentPins, id, { ...where, viewport: s.viewport }) });
  void cropPin(id, box);
  return true;
}

/** The pins whose crop is being taken: a Send waits for them. */
const cropping = new Map<string, symbol>();
export const isCroppingPins = (): boolean => cropping.size > 0;

/** Stop waiting for a pin's crop: whatever it brings back is let go. */
function stopCrop(id: string) {
  if (!cropping.delete(id)) return;
  const { [id]: _stopped, ...rest } = getState().pinCrops;
  setState({ pinCrops: rest });
}

/**
 * Take a crop of the canvas around a pin's element, where the page measures it once the canvas holds still (`box`, from
 * a click, says it shows before then). Kept with the pin while it is still there and still on that element; a failed one says why.
 */
export async function cropPin(id: string, box?: PageRect | null): Promise<boolean> {
  const s = getState();
  const pin = s.commentPins.pins.find((p) => p.id === id);
  if (!pin || !s.snapshot) return false;
  const opening = s.snapshot.workspaceKey;
  // Measured for where the pin is now: a box the page measured before it moved has another key.
  const key = pinKey(pin);
  const markOf = (): PageRect | null => (Object.hasOwn(getOverlay().marks, key) ? getOverlay().marks[key] : null);
  if (!box && !markOf()) return (toast('The pin’s element doesn’t show on the canvas now, so no crop was taken.', 'info'), false);
  const token = Symbol(id);
  cropping.set(id, token);
  setState({ pinCrops: { ...getState().pinCrops, [id]: true } });
  try {
    // Of the pin's page, at the width it was started at: another page or width shown meanwhile is not its picture.
    const still = () => {
      const now = getState();
      const p = now.commentPins.pins.find((x) => x.id === id);
      return (
        cropping.get(id) === token &&
        now.snapshot?.workspaceKey === opening &&
        now.pageId === pin.pageId &&
        now.viewport === s.viewport &&
        !!p &&
        sameAnchor(p, pin)
      );
    };
    // The canvas settles first (turning the mode on makes room for its bar, and the page lays out again), and the page
    // measures the pin's element as it then is: the crop is of where it shows now, not where a click found it before.
    const settled = await frameSettled(() => !!markOf());
    if (!still()) return false;
    if (!settled) return (toast('The canvas didn’t hold still, so no crop was taken. Take it again from the pin.', 'info'), false);
    const rect = () => {
      const frame = canvasFrame();
      const measured = markOf();
      if (!frame || !measured) return null;
      const f = frame.getBoundingClientRect();
      const zoom = frame.offsetWidth ? f.width / frame.offsetWidth : 1;
      // A little of what is around the element, so the crop shows where it sits.
      const pad = 12;
      return {
        x: f.x + (measured.x - pad) * zoom,
        y: f.y + (measured.y - pad) * zoom,
        width: (measured.width + pad * 2) * zoom,
        height: (measured.height + pad * 2) * zoom
      };
    };
    const r = await captureCanvasRect(rect, still);
    if (!still()) return false;
    if (!r.ok) return (r.message && toast(r.message, 'info'), false);
    // A picture the canvas took of another page (it was going there) is never this pin's.
    if (r.screenshot.page?.id !== pin.pageId) return false;
    setState({ commentPins: withPinCrop(getState().commentPins, id, r.screenshot) });
    return true;
  } finally {
    if (cropping.get(id) === token) {
      cropping.delete(id);
      const { [id]: _done, ...rest } = getState().pinCrops;
      setState({ pinCrops: rest });
    }
  }
}

/** Take a pin's crop away (the editor's remove button): kept with the pin as its editor's other changes are. */
export function removePinCrop(id: string) {
  setState({ commentPins: withPinCrop(getState().commentPins, id, null) });
}

// ---------------------------------------------------------------------------
// Send
// ---------------------------------------------------------------------------

/**
 * Hand the page's included pins to the AI chat as one message, sent as soon as the chat can send it (or held by its
 * composer until the author sends it). They leave the page once it is sent.
 */
export function sendPins(): boolean {
  // The editor open is closed as a click outside it would close it, so what it holds goes too.
  if (getState().openPin) closePin();
  const s = getState();
  const snap = s.snapshot;
  const pageId = s.pageId;
  if (!snap || !pageId) return false;
  if (isCroppingPins()) return (toast('A pin’s crop is still being taken. Send once it shows.', 'info'), false);
  // One request at a time: a second Send would send the same pins again, or put others in place of those waiting.
  if (s.chatRequest) {
    setState({ aiOpen: true });
    return (
      toast(
        s.chatRequest.pins
          ? 'These pins are already waiting in the AI chat. Send or discard them there first.'
          : 'Another request is waiting in the AI chat. Send or discard it first.',
        'info'
      ),
      false
    );
  }
  if (snap.aiBusy) return (toast('The AI is working on another request. Send the pins once it finishes.', 'info'), false);
  // An editor left open when the project last closed (its words came back with it) is kept as a click outside keeps it,
  // so what is sent is what the pin shows.
  const pins = withDraftsKept(s.commentPins, pageId);
  if (pins !== s.commentPins) setState({ commentPins: pins });
  // A pin being saved as a note is that note's.
  const batch = pinBatch(
    snap.state,
    pageId,
    sendablePins(pins, pageId).filter((p) => !savingNotes.has(p.id)),
    s.viewport
  );
  if ('error' in batch) return (toast(batch.error, 'info'), false);
  setState({
    chatRequest: {
      id: newId('req'),
      text: batch.text,
      context: batch.context,
      workspaceKey: snap.workspaceKey,
      pins: batch.sent
    },
    aiOpen: true
  });
  return true;
}

/**
 * Once the chat has sent a request of pins as `run`: they stay on the page with its status, unless changed since. The
 * request may have moved on (or ended) before the chat heard it had started, so where it stands is read once now.
 */
export function pinsSent(sent: ReadonlyArray<{ id: string; key: string }> | undefined, run: Pick<PinRun, 'conversationId' | 'runId'>) {
  if (!sent?.length) return;
  const s = getState();
  const next = afterSendPins(s.commentPins, sent, run);
  if (next === s.commentPins) return;
  // The editor of a pin now sent closes: a sent pin opens read-only.
  const open = s.openPin ? next.pins.find((p) => p.id === s.openPin) : undefined;
  setState({ commentPins: next, ...(s.openPin && (!open || open.sent) ? { openPin: null } : {}) });
  reconcileSentPins(run.conversationId);
}

// ---------------------------------------------------------------------------
// Save as a note (#5313)
// ---------------------------------------------------------------------------

/**
 * Save a pin to Notes & tasks as a note on its element, at its width (lib/comment-pin-state pinNoteDraft), with or
 * without an AI to send it to. Its editor closes as a click outside it would, and the pin holds still where it is (kept
 * with the project) until main answers: once the note is kept the pin leaves the page, its crop with it, and Notes &
 * tasks is offered; a refusal (main's, or why the pin can't be a note yet) leaves it as it was, its editor open again.
 */
export async function savePinAsNote(id: string): Promise<boolean> {
  const s = getState();
  const opening = s.snapshot?.workspaceKey;
  const pin = s.commentPins.pins.find((p) => p.id === id);
  if (!opening || !pin || savingNotes.has(id)) return false;
  // Handed to the AI chat and not sent yet: it is that message's until it is sent or discarded there.
  if (s.chatRequest?.pins?.some((p) => p.id === id)) {
    setState({ aiOpen: true });
    return (toast('This pin is waiting in the AI chat. Send or discard it there first.', 'info'), false);
  }
  const draft = pinNoteDraft(pin);
  if ('error' in draft) return (toast(draft.error, 'info'), false);
  if (s.openPin === id) closePin();
  savingNotes.add(id);
  let kept = false;
  try {
    kept = await addNoteAt(opening, draft);
  } finally {
    savingNotes.delete(id);
  }
  const now = getState();
  if (now.snapshot?.workspaceKey !== opening) return kept;
  if (!kept) {
    // Its editor again, where its words can be changed, when it shows here.
    if (commentModeOn(now) && !now.openPin && shownPins(now).some((p) => p.id === id)) openPin(id);
    return false;
  }
  stopCrop(id);
  setState({ commentPins: withoutPin(getState().commentPins, id), ...(getState().openPin === id ? { openPin: null } : {}) });
  toast('Saved to Notes & tasks.', 'info', { label: 'Show notes', run: showProjectNotes, opening });
  return true;
}

// ---------------------------------------------------------------------------
// Sent pins (#4548)
// ---------------------------------------------------------------------------

/** How many events of each sent pin's request were heard: a read of main's copy started before one is older than it. */
const heard = new Map<string, number>();

const setRunStatus = (runId: string, status: Parameters<typeof withRunStatus>[2]) => {
  const pins = getState().commentPins;
  const next = withRunStatus(pins, runId, status);
  if (next !== pins) setState({ commentPins: next });
};

/**
 * An event of an AI request (main's `ai:event`), heard whichever conversation shows: a sent pin's request running or
 * waiting on a question, and the result its turn ends with, which says how it ended (a request can say `completed`
 * and still be unfinished, so the status that ends a run decides nothing).
 */
export function pinRunEvent(e: AiEvent) {
  const s = getState();
  // A request whose project closed while it ended is filed in no conversation (#5167): nothing it says moves this
  // opening's pins, which were read for how it was left.
  if (!e.conversationId) return;
  if (!s.commentPins.pins.some((p) => p.sent?.runId === e.runId)) return;
  if (e.kind === 'status' || e.kind === 'message') heard.set(e.runId, (heard.get(e.runId) ?? 0) + 1);
  if (e.kind === 'status' && e.status && !['completed', 'partial', 'no-changes', 'cancelled', 'failed', 'conflicted'].includes(e.status))
    return setRunStatus(e.runId, liveStatus(e.status));
  const m = e.kind === 'message' ? e.message : undefined;
  if (m?.role === 'assistant' && m.runId === e.runId && m.result) {
    setRunStatus(e.runId, endedStatus(m.result));
    // Ended: nothing it says later moves its pins, so its count is let go (a read under way then defers to the result).
    heard.delete(e.runId);
  }
}

/** Reads of a conversation for its sent pins under way: a later one for the same conversation supersedes it. */
const reading = new Map<string, symbol>();

/**
 * Read where the requests of the open project's sent pins stand that are still going, as main has them now (in
 * `conversationId`, or every conversation): the turn's result once it has one, the request's status while it runs, and
 * interrupted when it is neither (it ended with no result, as when the app closed mid-run). A read that fails leaves
 * them as they are; each stays where Reopen and Clear can reach it.
 */
export function reconcileSentPins(conversationId?: string) {
  const s = getState();
  const opening = s.snapshot?.workspaceKey;
  if (!opening) return;
  const ids = new Set(
    s.commentPins.pins.flatMap((p) =>
      p.sent && pinRunLive(p.sent.status) && (!conversationId || p.sent.conversationId === conversationId) ? [p.sent.conversationId] : []
    )
  );
  for (const id of ids) {
    const token = Symbol(id);
    reading.set(id, token);
    // What each request's events had said when the read started: one heard since is newer than main's copy read here.
    const seen = new Map(heard);
    const quiet = (runId: string) => (heard.get(runId) ?? 0) === (seen.get(runId) ?? 0);
    const current = () => reading.get(id) === token && getState().snapshot?.workspaceKey === opening;
    /** The live pins of the conversation, each request's set by `status` (or left alone where it gives none). */
    const settle = (status: (runId: string) => PinStatus | null) => {
      reading.delete(id);
      let pins = getState().commentPins;
      const runs = new Set(pins.pins.flatMap((p) => (p.sent?.conversationId === id && pinRunLive(p.sent.status) ? [p.sent.runId] : [])));
      for (const runId of runs) {
        const next = status(runId);
        if (next) pins = withRunStatus(pins, runId, next);
      }
      if (pins !== getState().commentPins) setState({ commentPins: pins });
    };
    void Promise.resolve()
      .then(() => api.ai.readConversation(id, opening))
      .then(
        (read) => {
          if (!current()) return;
          settle((runId) => {
            const turn = read.conversation.messages.find((m) => m.role === 'assistant' && m.runId === runId);
            // A result is how the request ended, whenever it was read.
            if (turn?.result) return endedStatus(turn.result);
            if (!quiet(runId)) return null;
            // A request whose project closed while it ended (filed in no conversation) is no pin's of this opening.
            const going = read.runs.find((r) => r.runId === runId && r.conversationId);
            return going ? liveStatus(going.status) : 'interrupted';
          });
        },
        (e: unknown) => {
          if (!current()) return;
          // Its conversation is gone (deleted, or never saved, as when the app closed before the request's first turn was
          // kept): the request has no turn to end in. Any other failure leaves them as they are, read again next time.
          if (e instanceof Error && /Unknown conversation|conversation was deleted/.test(e.message))
            settle((runId) => (quiet(runId) ? 'interrupted' : null));
          else reading.delete(id);
        }
      );
  }
}

/**
 * Make a sent pin a draft again (Reopen): its words, images and crop kept, its editor open, and taken by the next Send.
 * Comment pin mode turns on for it, or says why it can't.
 */
export function reopenPin(id: string): boolean {
  const pin = getState().commentPins.pins.find((p) => p.id === id);
  if (!pin?.sent) return false;
  if (!commentModeOn(getState()) && !startCommentMode()) return false;
  const s = getState();
  setState({ commentPins: withPinReopened(s.commentPins, id), openPin: null });
  openPin(id);
  return true;
}

/** Take away the page's sent pins whose request is done. */
export function clearDonePins() {
  const s = getState();
  const next = withoutDonePins(s.commentPins, s.pageId);
  if (next === s.commentPins) return;
  const open = s.openPin ? next.pins.find((p) => p.id === s.openPin) : undefined;
  setState({ commentPins: next, ...(s.openPin && !open ? { openPin: null } : {}) });
}

/**
 * Show the turn a sent pin went with in the AI chat, its card closed. Its conversation is opened even when it shows, so
 * a switch to another one already under way never takes its place afterwards.
 */
export function showPinTurn(pin: Pick<CommentPin, 'id' | 'sent'>) {
  const s = getState();
  const run = pin.sent;
  if (!run || !s.snapshot) return;
  setState({
    aiOpen: true,
    ...(s.openPin === pin.id ? { openPin: null } : {}),
    chatReveal: { conversationId: run.conversationId, runId: run.runId, workspaceKey: s.snapshot.workspaceKey, at: Date.now() }
  });
  const reveal = getState().chatReveal;
  void openRunThread(run.conversationId).then((shown) => {
    // A conversation that could not be opened (deleted since) has no turn to show.
    if (!shown && getState().chatReveal === reveal) setState({ chatReveal: null });
  });
}
