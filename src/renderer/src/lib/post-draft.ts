/**
 * The text of the post open in the writer, between what was typed and what the project has: typing marks it
 * unsaved at once and saves it after a pause, leaving the text, another post, the panel or the project saves it at
 * once, and nothing typed is ever dropped. One save is on its way at a time; text typed while it is goes in the next.
 *
 * The writer's own DOM is the draft: the controller never writes to it, so a save landing, a project change elsewhere
 * or a composition (IME) in progress never moves the caret or loses a character. It reads the DOM only when it saves,
 * and never in the middle of a composition.
 *
 * Steps ended while a save is on its way (formatting commands, each one undo step before and one after) wait for it,
 * and then go together in one save with the text as it is now, each still a step of its own (#2222).
 */
import type { RichText } from '@shared/types';
import type { PostRef } from './posts';

/** How a save ended, as the checked write reports it (store.ts commitIfUnchanged), or `failed` with why. */
export type DraftSaveOutcome =
  | { kind: 'applied' | 'unchanged' }
  | { kind: 'busy'; message?: string }
  | { kind: 'changed' }
  | { kind: 'gone' }
  | { kind: 'closed' }
  /**
   * `refused`: the text itself was turned down (not valid), before any of it was saved. `sent`: given for a save left for
   * Project health to finish, the text as it was sent to the project (its last step), which the project holds once that
   * save is finished (see recovered). `journal`: the save stopped with the journal of that revision on disk, which
   * reopening the project finishes (#6489).
   */
  | { kind: 'failed'; message?: string; refused?: boolean; sent?: RichText; journal?: number };

/** What stops the text from being saved, until it is dealt with. */
export type DraftProblem =
  /** The AI is changing the site: saved once it stops. */
  | { kind: 'busy'; message?: string }
  /** The post's saved text changed elsewhere after the writer showed it: the author chooses which to keep. */
  | { kind: 'changed' }
  /** The post is no longer in the project. */
  | { kind: 'gone' }
  /** Refused (too long, a picture no longer in the library): saved again on the next change or save. */
  | { kind: 'failed'; message?: string };

export interface PostDraftDeps {
  /** The text as the writer shows it now. */
  read: () => RichText;
  /**
   * Save `steps` to the post in order, in one go, checked against what the writer last had from the project: all of them
   * or none. Each `step` names the undo step its body belongs to: bodies of the same step join one step of the project's
   * history, as saves of it do, and a new step starts another.
   */
  save: (steps: Array<{ body: RichText; step: number }>) => Promise<DraftSaveOutcome>;
  /** Hears when the text becomes unsaved or saved, and every change of problem. */
  onChange?: (state: { dirty: boolean; saving: boolean; problem: DraftProblem | null }) => void;
  /** How long typing pauses before the text is saved. */
  delayMs?: number;
  /** The longest unsaved text waits while typing never pauses that long (#1451). */
  maxWaitMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

export const POST_SAVE_DELAY = 600;
/** The most saves left unfinished a draft remembers (see recovered), the newest. */
const UNSURE_KEPT = 4;
/** Steady typing is saved at least this often, so a crash loses seconds of text rather than the whole stretch. */
export const POST_SAVE_MAX_WAIT = 3000;

export class PostDraft {
  /** Bumped by every change to the text; `saved` is the last one the project has. */
  private gen = 0;
  private saved = 0;
  private timer: unknown = null;
  /** Set by the first change after a save, not restarted by later ones: the longest the text goes unsaved. */
  private maxTimer: unknown = null;
  private composing = false;
  private draining: Promise<boolean> | null = null;
  private closed = false;
  private problemNow: DraftProblem | null = null;
  private savingNow = false;
  /** The undo step typing goes into now. */
  private stepNow = 0;
  /** Text read at a step's end (a formatting command), saved in order before the text as it is now. */
  private queued: Array<{ body: RichText; step: number; gen: number }> = [];
  /** A save of several steps was refused: they go one at a time until one lands, so those before the refused one do. */
  private single = false;
  /** Bumped by reset: a save that was on its way before it answers for text the writer no longer shows. */
  private epoch = 0;
  /** The post is not in the project (see markGone): whatever a save on its way answers, that is the problem. */
  private absent = false;
  /**
   * Saves left for Project health to finish since the last one that landed, oldest first, each with the text it sent and
   * the change it covered: one lands once Project health finishes it (#6352).
   */
  private unsure: Array<{ body: RichText; gen: number }> = [];
  /** Bumped by recovered: a save checked before it may answer `changed` for the writer's own recovered text. */
  private recoveries = 0;
  /** Recovered while a save was on its way, which may already have stopped on the problem recovered clears: save again. */
  private rerun = false;
  /** A save of this text that stopped with its journal on disk (#6489): that journal's revision, and the text it held. */
  private journaledNow: { revision: number; gen: number } | null = null;

  constructor(private readonly deps: PostDraftDeps) {}

  get dirty(): boolean {
    return this.gen !== this.saved;
  }
  /** Counts every change to the text: one made after a moment read here is a change made since then. */
  get changes(): number {
    return this.gen;
  }
  get problem(): DraftProblem | null {
    return this.problemNow;
  }
  /**
   * The save of this text that stopped with its journal on disk, which reopening the project finishes (#6489), until a
   * later save lands: that journal's revision, and whether anything was typed after the text it holds.
   */
  get journaled(): { revision: number; later: boolean } | null {
    const j = this.journaledNow;
    return j ? { revision: j.revision, later: this.gen !== j.gen } : null;
  }
  get isComposing(): boolean {
    return this.composing;
  }

  /** What is typed from now on is an undo step of its own (the writer was left and came back, an Undo ran). */
  newStep(): void {
    if (this.dirty) this.checkpoint(false);
    else this.stepNow++;
  }

  /**
   * End the undo step here: the text as it is now is saved as that step, before anything typed after it, which starts
   * the next. A formatting command calls it before it changes the text (`changed` false: the typing so far) and after
   * (`changed` true: the command's own step). Never in the middle of a composition. `flush` false leaves the step to
   * be saved with the next (the command's own step, a moment later): the two go in one save.
   */
  checkpoint(changed: boolean, flush = true): void {
    if (this.closed || this.composing) return;
    // A command that corrects refused text (a picture removed) replaces the refused steps, as typing does.
    if (changed && this.problemNow?.kind === 'failed') this.dropQueued();
    if (changed) this.gen++;
    if (this.gen !== this.saved && !this.queued.some((q) => q.gen === this.gen))
      this.queued.push({ body: this.deps.read(), step: this.stepNow, gen: this.gen });
    this.stepNow++;
    if (this.problemNow?.kind === 'failed') this.problemNow = null;
    this.emit();
    if (flush && this.queued.length) void this.flush();
  }

  /** The author changed the text: unsaved now, saved after a pause (never while composing). */
  input(): void {
    if (this.closed) return;
    this.gen++;
    // A refusal is answered by the next change: the text is tried again (a description shortened, a picture removed).
    // Steps ended before it hold the refused text, so the corrected text takes their place.
    if (this.problemNow?.kind === 'failed') {
      this.problemNow = null;
      this.dropQueued();
    }
    this.emit();
    if (!this.composing) this.schedule();
  }

  compositionStart(): void {
    if (this.closed) return;
    this.composing = true;
    // Only the pause: the longest wait keeps counting, so composed text is still saved on time.
    if (this.timer !== null) (this.deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
  }

  /** A composition ended: what it typed arrives as input, saved after the usual pause. */
  compositionEnd(): void {
    if (this.closed) return;
    this.composing = false;
    if (this.dirty) this.schedule();
  }

  /**
   * Save now, and resolve once the text the writer shows is in the project (true), or could not be saved (false: a
   * composition still in progress, or a problem that waits for the author). A second call while saving joins it.
   */
  flush(): Promise<boolean> {
    this.cancelTimer();
    if (this.closed) return Promise.resolve(!this.dirty);
    if (this.composing) return Promise.resolve(false);
    if (!this.dirty && !this.draining) return Promise.resolve(true);
    this.draining ??= this.drain()
      .finally(() => (this.draining = null))
      .then((ok) => {
        const again = !ok && this.rerun;
        this.rerun = false;
        return again ? this.flush() : ok;
      });
    return this.draining;
  }

  /**
   * The author chose their text over the one saved elsewhere (or the reason it waited has gone): try again. The caller
   * has moved the check's starting point to the project as it is now.
   */
  retry(): Promise<boolean> {
    if (this.problemNow?.kind !== 'gone') this.problemNow = null;
    this.emit();
    return this.flush();
  }

  /** The post is no longer in the project: nothing is saved, and the problem says so, whatever it said before. */
  markGone(): void {
    this.cancelTimer();
    this.absent = true;
    this.problemNow = { kind: 'gone' };
    this.emit();
  }

  /** The post is back (an Undo of its removal), or a save said it had gone when it had not: saved again as usual. */
  back(): Promise<boolean> {
    this.absent = false;
    if (this.problemNow?.kind === 'gone') this.problemNow = null;
    this.emit();
    return this.flush();
  }

  /**
   * The writer shows the project's text again (another post, an Undo, the saved version chosen): nothing it holds is
   * unsaved. Text typed meanwhile was read into the DOM already, so the caller only does this when it is clean or the
   * author chose to drop it.
   */
  reset(): void {
    this.cancelTimer();
    this.epoch++;
    this.dropQueued();
    this.unsure = [];
    this.rerun = false;
    this.stepNow++;
    this.saved = this.gen;
    this.problemNow = null;
    this.emit();
  }

  /**
   * The project now holds the text a save left unfinished had sent (Project health finished it, #6352): `match` says
   * whether it is that text. What that save covered is saved, its failure (or a
   * conflict a check raised against the text from before it) no longer stands, and anything typed after it stays unsaved,
   * to be saved as usual once the caller has moved the check's starting point to the project's text and flushes. False
   * when none of them matches.
   */
  recovered(match: (body: RichText) => boolean): boolean {
    if (this.closed) return false;
    // Only the newest can be left unfinished: one before it was finished already, or the newer one was refused.
    const found = this.unsure.findLast((u) => match(u.body));
    if (!found) return false;
    this.unsure = [];
    this.recoveries++;
    if (this.draining) this.rerun = true;
    this.saved = Math.max(this.saved, found.gen);
    this.queued = this.queued.filter((q) => q.gen > this.saved);
    if (!this.queued.length) this.single = false;
    if (this.problemNow?.kind === 'failed' || this.problemNow?.kind === 'changed') this.problemNow = null;
    if (!this.dirty) this.cancelTimer();
    this.emit();
    return true;
  }

  /** Stop: no timer runs and nothing more is saved (the writer went away after its last flush). */
  close(): void {
    this.closed = true;
    this.cancelTimer();
  }

  private async drain(): Promise<boolean> {
    while (this.dirty && !this.closed) {
      if (this.problemNow && this.problemNow.kind !== 'failed' && this.problemNow.kind !== 'busy') return false;
      // The steps ended earlier go first, each as it was read then, then the text as it is now when anything was typed
      // after them (never in the middle of a composition): all in one save. After a refusal, one at a time.
      const items = this.single ? this.queued.slice(0, 1) : [...this.queued];
      const last = items.at(-1);
      const live = (!this.single || !items.length) && !this.composing && this.gen !== (last?.gen ?? this.saved);
      // Only text being composed is left: saved once the composition ends, together again, and nothing is saving now.
      if (!items.length && !live) {
        this.single = false;
        this.emit();
        return false;
      }
      const steps = items.map(({ body, step }) => ({ body, step }));
      if (live) steps.push({ body: this.deps.read(), step: this.stepNow });
      const gen = live ? this.gen : last!.gen;
      const epoch = this.epoch;
      const recoveries = this.recoveries;
      let outcome: DraftSaveOutcome;
      this.savingNow = true;
      this.emit();
      try {
        outcome = await this.deps.save(steps);
      } catch (e) {
        outcome = { kind: 'failed', message: e instanceof Error ? e.message : undefined };
      } finally {
        this.savingNow = false;
      }
      // Gone meanwhile, or the writer showed the project's text again: this answer is about text it no longer holds.
      if (this.closed) return false;
      if (epoch !== this.epoch) continue;
      if (outcome.kind === 'applied' || outcome.kind === 'unchanged') {
        // Nothing unfinished is left once a save lands: no save that failed before it is still to finish.
        this.unsure = [];
        // Only what was read is saved: text typed while it was on its way goes in the next turn of the loop. A step ended
        // while this was on its way, with nothing typed since it was read, is what was saved.
        this.saved = Math.max(this.saved, gen);
        // A save that lands comes after the one that stopped was finished (Retry): it holds nothing reopening finishes.
        this.journaledNow = null;
        this.queued = this.queued.filter((q) => !items.includes(q) && q.gen > this.saved);
        // One at a time until the steps refused together are through.
        if (!this.queued.length) this.single = false;
        this.problemNow = null;
        this.emit();
        continue;
      }
      if (outcome.kind === 'closed') {
        this.close();
        return false;
      }
      // Checked against the text from before a save of the writer's own that landed meanwhile (recovered): checked again
      // from the project's text now. What it covered, if anything is left, goes again.
      if (outcome.kind === 'changed' && recoveries !== this.recoveries) continue;
      // Left for Project health to finish: recovered says when it has.
      if (outcome.kind === 'failed' && outcome.sent && !outcome.refused)
        this.unsure = [...this.unsure, { body: outcome.sent, gen }].slice(-UNSURE_KEPT);
      // Stopped with its journal on disk: reopening the project finishes it with the text it held (#6489).
      if (outcome.kind === 'failed' && outcome.journal !== undefined) this.journaledNow = { revision: outcome.journal, gen };
      // Several steps refused together, none of them saved: each goes alone, so the ones before the refused one are saved
      // as they were. A save that failed otherwise may have landed after all, and is never sent again in pieces.
      if (outcome.kind === 'failed' && outcome.refused && steps.length > 1) {
        this.single = true;
        continue;
      }
      // Refused, with newer text behind it (typed while it was on its way): that text is what goes now.
      if (outcome.kind === 'failed' && last && !live && this.queued[0] === last && this.gen !== last.gen) {
        this.queued.shift();
        continue;
      }
      this.problemNow = this.absent
        ? { kind: 'gone' }
        : outcome.kind === 'failed'
          ? { kind: 'failed', message: outcome.message }
          : (outcome as DraftProblem);
      this.emit();
      return false;
    }
    // Nothing is unsaved: a deadline left over from the typing just saved must not shorten the next stretch's.
    if (!this.dirty) this.cancelTimer();
    this.emit();
    return !this.dirty;
  }

  /** The steps ended and not saved are dropped (the text they held is replaced): what is saved next goes together. */
  private dropQueued(): void {
    this.queued = [];
    this.single = false;
  }

  private schedule(): void {
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clear = this.deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    if (this.timer !== null) clear(this.timer);
    this.timer = set(() => {
      this.timer = null;
      void this.flush();
    }, this.deps.delayMs ?? POST_SAVE_DELAY);
    this.maxTimer ??= set(() => {
      this.maxTimer = null;
      // A save on its way takes the newer text next; the pause timer stays as the retry if that save fails.
      if (!this.draining) void this.flush();
    }, this.deps.maxWaitMs ?? POST_SAVE_MAX_WAIT);
  }

  private cancelTimer(): void {
    const clear = this.deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    if (this.timer !== null) clear(this.timer);
    if (this.maxTimer !== null) clear(this.maxTimer);
    this.timer = null;
    this.maxTimer = null;
  }

  private emit(): void {
    this.deps.onChange?.({ dirty: this.dirty, saving: this.savingNow, problem: this.problemNow });
  }
}

/**
 * How the writer on screen saves its post now: its text, and (`all`) its fields too, and which post that is. Set while a
 * post is open in it. `follow` takes a change to that post's fields made somewhere else (the SEO view), for the writer to
 * follow as one of its own. `start` takes the author into the post just made, with what they typed while it was (#1394).
 */
let openWriter: {
  flush: () => Promise<boolean>;
  all?: () => Promise<boolean>;
  post?: PostRef;
  follow?: (change: Promise<unknown>) => void;
  start?: (typed: string) => boolean;
} | null = null;

/**
 * The writer registers how its open post is saved, which post it holds, how it follows a change to that post's fields
 * made elsewhere, and how it is started on once made; returns the unregister.
 */
export function setOpenWriter(
  flush: () => Promise<boolean>,
  all?: () => Promise<boolean>,
  post?: PostRef,
  follow?: (change: Promise<unknown>) => void,
  start?: (typed: string) => boolean
): () => void {
  const mine = { flush, all, post, follow, start };
  openWriter = mine;
  return () => {
    if (openWriter === mine) openWriter = null;
  };
}

/** Whether the writer holds `post` now, and said so. */
const holds = (w: typeof openWriter, post: PostRef): w is NonNullable<typeof openWriter> & { post: PostRef } =>
  !!w?.post && w.post.collectionId === post.collectionId && w.post.entryId === post.entryId;

/**
 * A change to `post`'s fields made outside the writer (the SEO view), on its way: when the writer holds that same post,
 * it follows the change as one of its own, so its Publish and Save draft wait for it and hear when it is refused. A
 * writer holding another post (or not saying which) is left alone.
 */
export function followPostChange(post: PostRef, change: Promise<unknown>): void {
  const w = openWriter;
  if (holds(w, post)) w.follow?.(change);
}

/**
 * A post just made and opened (#1394): the writer holding it takes focus to its text, or a record's first field, and
 * types there what was typed while it was made. Null when no writer holds `post`; else whether `typed` went in.
 */
export function startOpenPost(post: PostRef, typed: string): boolean | null {
  const w = openWriter;
  return holds(w, post) && w.start ? w.start(typed) : null;
}

/** The post the writer holds now, while one is open in it and it said which (it stays mounted while hidden). */
export function openWriterPost(): PostRef | null {
  return openWriter?.post ?? null;
}

/**
 * Save everything the open post holds before it is shown somewhere (the toolbar's Preview): its text and the field
 * being typed in. False when any of it could not be saved, which the writer says beside it.
 */
export function saveOpenPost(): Promise<boolean> {
  return openWriter ? (openWriter.all ?? openWriter.flush)() : Promise.resolve(true);
}

/**
 * Save everything the writer holds of `post`, and only of it: a writer holding another post (or not saying which) is
 * left alone, and there is nothing of `post` unsaved (true). False when what it holds could not be saved.
 */
export function savePostIfOpen(post: PostRef): Promise<boolean> {
  const w = openWriter;
  if (!holds(w, post)) return Promise.resolve(true);
  return (w.all ?? w.flush)();
}

/**
 * Save the post open in the writer before something else replaces it (another post, a new one, a duplicate). Resolves
 * true when it is saved; false when it could not be yet, in which case the writer keeps it and says why.
 */
export function flushOpenPost(): Promise<boolean> {
  return openWriter ? openWriter.flush() : Promise.resolve(true);
}

/** Undo and Redo as the writer runs them: its unsaved text first, then the project's history. `repeat` as projectHistory's. */
let writerHistory: ((action: 'undo' | 'redo', repeat?: boolean) => void) | null = null;
/** Whether the writer's text holds typing not saved yet, which its Undo saves and then undoes. */
let writerTyping: (() => boolean) | null = null;

/** The writer registers its Undo and Redo while it is open (the app header's run them while it is in front); returns the unregister. */
export function setWriterHistory(run: (action: 'undo' | 'redo', repeat?: boolean) => void, typing?: () => boolean): () => void {
  writerHistory = run;
  writerTyping = typing ?? null;
  // A writer starts with nothing of its own to take back.
  setWriterShownStep(null);
  return () => {
    if (writerHistory === run) {
      writerHistory = null;
      writerTyping = null;
      setWriterShownStep(null);
    }
  };
}

/**
 * The writer's own step of what its text shows but the post does not keep (#6301): a table with nothing typed in it
 * yet is no change of the post's text, so no step of the project's History, and the writer's Undo takes it back first
 * while it `stands`, that is while no step of the project's has been taken since it was. Named as Undo names it.
 */
export interface WriterShownStep {
  label: string;
  stands: () => boolean;
}
let shownStep: WriterShownStep | null = null;
const shownWatchers = new Set<() => void>();

/** The writer in front says what its Undo takes back before the project's; null while there is none. */
export function setWriterShownStep(step: WriterShownStep | null): void {
  if (shownStep === step) return;
  shownStep = step;
  for (const w of shownWatchers) w();
}

/** The writer's step its Undo takes before the project's (useSyncExternalStore's snapshot): ask it whether it stands. */
export const writerShownStep = (): WriterShownStep | null => shownStep;

/** Hear when the writer's step its Undo takes first changes; returns the stop. */
export function watchWriterShownStep(watch: () => void): () => void {
  shownWatchers.add(watch);
  return () => void shownWatchers.delete(watch);
}

/**
 * Undo from anywhere in the editor (a key pressed on the writer's toolbar, the Edit menu): the writer's while its step
 * of what its text shows stands, being newer than anything of the project's. False when it has none.
 */
export function runWriterShownUndo(repeat = false): boolean {
  return !!shownStep?.stands() && runWriterHistory('undo', repeat);
}

/** Whether the open writer's text has typing its Undo would save first (so Undo has something to undo). */
export const writerHasTyping = () => !!writerTyping?.();

/**
 * Edit → Undo or Redo while the writer's text has focus: the writer's own, never the browser's text history (which
 * would undo something else and save that as a new change). False when no writer takes it.
 */
export function runWriterHistory(action: 'undo' | 'redo', repeat = false): boolean {
  if (!writerHistory) return false;
  writerHistory(action, repeat);
  return true;
}
