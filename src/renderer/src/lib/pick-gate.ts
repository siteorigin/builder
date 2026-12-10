/**
 * A native colour picker reports every step of a drag, and each save takes a while: the site is generated again and
 * written durably, a second or more on a large project. Sent one by one, a drag's steps queue dozens of saves that the
 * page then shows one after another, long after the pointer has stopped (#970). A gate, one per swatch, sends a pick at
 * once when none of its own is being saved, and otherwise holds only the newest, sent as soon as the save before it
 * has been answered: never more than one of a swatch's saves waits in the main process, and the last colour picked is
 * the one that lands.
 *
 * A held pick goes where it was picked for (its `send` was made then), even once its swatch has gone: the picker closed
 * mid-drag, the panel changed. Anything else on its way to the project (an edit made elsewhere, an Undo, a request to
 * the AI) sends every held pick first (sendHeldPicks), so the main process takes them in the order the author made
 * them, as it did when every step was sent. Held picks always go in the order they were picked: one whose save before
 * it is answered first sends any picked before it on other swatches. A settle (Save, Close Project) waits for a
 * swatch's picks until the last of them has been answered.
 *
 * The same gate keeps any control that saves at each step (an arrow key held on a style's field, a handle nudged, a font
 * axis tapped) to one save of its own on its way at a time (sendInLane, #4596). Such a control's steps come as a burst,
 * so its gate also waits for the burst to pause (`quiet`) before it sends the step held: a burst saves its first step
 * and the value it ends on, and a long one also as often as `most` allows, so the page keeps up and the saves stay one
 * Undo step.
 *
 * Plain module state with no DOM or store import, so the rules are tested on their own.
 */
import { trackApply } from './pending';

/** Saves the pick and returns what its save returns (a promise), for the gate to wait on. */
export type PickSend = () => unknown;

export interface PickGate {
  /**
   * Take a pick: sent now, or held in place of a pick held before it, which is let go (its `dropped` is called). One
   * taken with `keep` (a drag let go, its own Undo step) is never let go: a pick taken after it is held behind it, and
   * both are sent, in order, when the held pick goes.
   */
  pick(send: PickSend, dropped?: () => void, keep?: boolean): void;
}

/** How a gate paces a burst of picks (see pickGate). */
export interface PickPace {
  /** A pick taken within this many milliseconds of the one before it is held, and sent only once the picks pause so long. */
  quiet?: number;
  /** A held pick is sent once this many milliseconds have passed since the gate last sent one, even while the picks go on. */
  most?: number;
}

/** Every gate's held pick, by the function that sends it at once, with the order it was picked in. */
const held = new Map<() => void, number>();
let picked = 0;
/** Held picks are being sent: one whose save sends an edit of its own (and so asks for them again) sends no other out of turn. */
let sending = false;

/** Send the held picks picked no later than `upTo`, oldest first. */
function sendHeld(upTo = Infinity): void {
  if (sending) return;
  sending = true;
  try {
    for (const [flush, at] of [...held].sort((a, b) => a[1] - b[1])) if (at <= upTo) flush();
  } finally {
    sending = false;
  }
}

/**
 * Send every held pick now, oldest first, ahead of what is about to reach the project. `upTo` (picksSoFar when that
 * was made) sends only those picked before it: a step held since, behind a save of its own lane, is no edit's to send.
 */
export function sendHeldPicks(upTo = Infinity): void {
  sendHeld(upTo);
}

/** Where the picks have got to, for an edit made now to send only those picked before it (sendHeldPicks). */
export const picksSoFar = (): number => picked;

/** Whether held picks are being sent now, ahead of a newer edit (see sendHeldPicks): what that edit shows stays. */
export const sendingHeldPicks = (): boolean => sending;

/** A pick's save started now, in its turn, its failure kept to its own promise. */
function sendNow(send: PickSend): Promise<unknown> {
  try {
    return Promise.resolve(send());
  } catch (e) {
    return Promise.reject(e);
  }
}

export function pickGate({ quiet = 0, most = Infinity }: PickPace = {}): PickGate {
  /** This gate's picks sent and not answered yet. */
  let running = 0;
  /** The pick held, and the kept picks held before it (see `pick`), sent first. */
  let waiting: { send: PickSend; dropped?: () => void; keep?: boolean; before: PickSend[] } | null = null;
  /** Ends the settle's wait for this gate's picks, once none is held or being saved. */
  let drained: (() => void) | null = null;
  /** When the newest pick was taken, and when the gate last sent one (see PickPace). */
  let pickedAt = -Infinity;
  let sentAt = -Infinity;
  /** Sends the held pick once the burst has paused, or once `most` has passed since the last send. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    const w = waiting;
    if (!w) return;
    waiting = null;
    held.delete(flush);
    run(w.before.length ? () => Promise.allSettled([...w.before, w.send].map(sendNow)) : w.send);
  };
  /** Send the held pick, with every one held on other gates before it, once nothing of this gate's is being saved. */
  const release = () => {
    clearTimeout(timer);
    timer = undefined;
    if (running || !waiting) return;
    const due = Math.min(pickedAt + quiet, sentAt + most) - Date.now();
    if (due > 0) timer = setTimeout(release, due);
    else sendHeld(held.get(flush));
  };
  const run = (send: PickSend) => {
    clearTimeout(timer);
    timer = undefined;
    running++;
    sentAt = Date.now();
    let saved: Promise<unknown>;
    try {
      saved = Promise.resolve(send());
    } catch (e) {
      saved = Promise.reject(e);
    }
    // A save refused or failed has said so itself (commitOps, the swatch): the next pick goes all the same.
    void saved
      .catch(() => undefined)
      .then(() => {
        running--;
        if (running) return;
        if (waiting) return release();
        const done = drained;
        drained = null;
        done?.();
      });
  };
  return {
    pick(send, dropped, keep) {
      if (!drained) trackApply(new Promise((resolve) => (drained = () => resolve({ ok: true }))));
      const now = Date.now();
      const burst = now - pickedAt < quiet;
      pickedAt = now;
      // Taken while held picks are being sent, oldest first (a held colour step whose save goes through here): it goes
      // now, in its turn. A pick this gate holds was taken after it, so it is sent after it, in its own turn.
      if (sending) return run(send);
      if (!running && !burst) return run(send);
      const before = waiting ? (waiting.keep ? [...waiting.before, waiting.send] : waiting.before) : [];
      if (!waiting?.keep) waiting?.dropped?.();
      waiting = { send, dropped, keep, before };
      // Its place is the newest pick's: a pick held on another swatch since then goes first.
      held.delete(flush);
      held.set(flush, ++picked);
      if (!running) release();
    }
  };
}

/** A lane's pace: a burst of steps saves its first and its last, and at most every 1.5s while it goes on. */
export const LANE_PACE: PickPace = { quiet: 300, most: 1500 };

/** Each control lane's gate, while any of its saves is held or on its way and until its steps have paused. */
const lanes = new Map<string, { gate: PickGate; open: number; idle?: ReturnType<typeof setTimeout> }>();

/**
 * Send a control's save through its lane, `key` (one destination: a style of one element at one size, a site style):
 * at once when none of the lane's saves is on its way and its steps have paused, and otherwise held in place of the
 * one held before it (pickGate, paced by LANE_PACE). Resolves to what the save resolves to. A save let go unsent
 * resolves to null at once, as a refused one does: its value is never written, so a control that follows each value it
 * sent until the project shows it (a font axis, a grid track, a clip-path point) lets go of it and shows the newer one.
 */
export function sendInLane(key: string, send: () => unknown, pace: PickPace = LANE_PACE, keep = false): Promise<unknown> {
  let lane = lanes.get(key);
  if (!lane) lanes.set(key, (lane = { gate: pickGate(pace), open: 0 }));
  const mine = lane;
  let answer!: (r: unknown) => void;
  const answered = new Promise<unknown>((resolve) => (answer = resolve));
  clearTimeout(mine.idle);
  mine.open++;
  // Kept while its steps may still be coming, so a step taken just after the last was answered is part of the burst.
  const close = () => {
    if (--mine.open === 0)
      mine.idle = setTimeout(() => {
        if (mine.open === 0 && lanes.get(key) === mine) lanes.delete(key);
      }, pace.quiet ?? 0);
  };
  void answered.then(close, close);
  mine.gate.pick(
    () => {
      let saved: Promise<unknown>;
      try {
        saved = Promise.resolve(send());
      } catch (e) {
        saved = Promise.reject(e);
      }
      answer(saved);
      return saved;
    },
    // Let go for the save taken just now: never written.
    () => answer(null),
    keep
  );
  return answered;
}

/** Whether any lane has a save held or on its way (for tests). */
export const laneCount = (): number => lanes.size;
