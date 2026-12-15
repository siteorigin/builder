/**
 * Dictation in the AI chat's composer (#4536): the microphone button's gestures, the model it waits for, the session it
 * runs, and what it writes. Held down, it listens until released; tapped, it listens hands-free until pressed again, and
 * hears spoken commands (commands.ts) as well as words. Pressed before the chosen model is on this computer, it downloads
 * it and starts listening hands-free once it is ready.
 *
 * What the stretch being spoken says so far is only shown (`partial`), never written: the composer's text, its Undo and
 * what is sent hold only the words each stretch ends with, each written as one edit. "Scratch that" takes back the last
 * of those still in the box as it was written, and nothing typed by hand: an edit by hand forgets them all.
 *
 * Each stretch's words are written with the author's vocabulary and snippets applied (vocabulary.ts, #4537), after its
 * commands are found in what was said: a snippet's text is never a command.
 *
 * No React or DOM here: the composer gives it a host (panels/chat/useMessageBox.ts), so it is tested with a stand-in.
 */
import {
  DICTATION_TIER_INFO,
  type DictationEvent,
  type DictationModelChange,
  type DictationModelStatus,
  type DictationStatus,
  type DictationTier
} from '@shared/dictation';
import { parseDictation, type DictationPart } from './commands';
import { applyVocabulary, type DictationWords } from './vocabulary';
import type { DictationHandlers, DictationSession, DictationStarted } from './types';

/** A press held at least this long is hold-to-talk; a shorter one is a tap, which latches hands-free. */
export const HOLD_MS = 300;

export type DictationPhase = 'idle' | 'downloading' | 'starting' | 'listening' | 'finishing';

export interface ComposerDictationState {
  phase: DictationPhase;
  /** `hold` while held down, `hands-free` once latched; null while a press is still down and could be either. */
  mode: 'hold' | 'hands-free' | null;
  /** The tier being downloaded, and how much of it is here (0 to 1), while it is. */
  download: { tier: DictationTier; progress: number } | null;
  /** What the stretch being spoken says so far: shown at the caret, never written. */
  partial: string;
}

/** Words dictation wrote into the box, where they are in its text, as they were written (spacing included). */
export interface DictatedRange {
  start: number;
  end: number;
  text: string;
}

export interface ComposerDictationHost {
  /** Start a session with `tier`'s model (the one seen ready), listening with previews. */
  start(handlers: DictationHandlers, signal: AbortSignal, tier: DictationTier): Promise<DictationStarted>;
  status(): Promise<DictationStatus>;
  download(tier: DictationTier): Promise<void>;
  onModels(cb: (change: DictationModelChange) => void): () => void;
  /** The tier dictation uses now (Settings › Dictation). */
  tier(): DictationTier;
  /** The author's vocabulary and snippets now (Settings › Dictation, #4537). */
  words?(): DictationWords;
  /**
   * Write a stretch's words at the caret as one edit: where they went, or null when the box could not take them.
   * `keepCase`: they begin with a word as the author spells it, not to be given a capital.
   */
  write(words: string, keepCase?: boolean): DictatedRange | null;
  /** Write a line break at the caret: where it went, or null. */
  writeBreak(text: string): DictatedRange | null;
  /** What is written before where the next words would go. */
  before(): string;
  /** Take back words written earlier, when the box still holds them where they were written: whether it did. */
  erase(range: DictatedRange): boolean;
  /** Send (or queue) the message as Enter would. */
  submit(): void;
  toast(text: string, kind: 'info' | 'error', action?: { label: string; run: () => void }): void;
  /** Use the Fast tier from the next dictation, downloading it when it is not here. */
  switchToFast(): void;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => () => void;
}

interface Attempt {
  abort: AbortController;
  session: DictationSession | null;
  offModels: (() => void) | null;
  /** The model is still being checked for: a stop now only says whether to listen once it is found ready. */
  checking: boolean;
  /** Stopped (a hold released) while the model was checked for. */
  released: boolean;
  slowSaid: boolean;
}

const IDLE: ComposerDictationState = { phase: 'idle', mode: null, download: null, partial: '' };

/**
 * Words that lead into what follows them (a colon, an opening quote or bracket): a "send" after them is a word. A
 * straight quote opens only after a space or at the start; after a word it closes.
 */
const opensQuote = (words: string) => /(?:[:“‘([{]|(?:^|[\s([{“‘])["'])[^\S\r\n]*$/u.test(words);

const progressOf = (s: DictationModelStatus) =>
  s.state === 'ready' ? 1 : s.state === 'none' || !s.total ? 0 : Math.min(1, s.received / s.total);

export class ComposerDictation {
  private st: ComposerDictationState = IDLE;
  private attempt: Attempt | null = null;
  /** When the press still down began: its release decides hold or hands-free. */
  private pressedAt: number | null = null;
  /** Says it is hold-to-talk once the press has been held long enough. */
  private holdTimer: (() => void) | null = null;
  /** Words this attempt wrote that are still in the box as written, oldest first: "scratch that" takes the last. */
  private ranges: DictatedRange[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly levelListeners = new Set<(level: number) => void>();

  constructor(private readonly host: ComposerDictationHost) {}

  get state(): ComposerDictationState {
    return this.st;
  }

  /** Whether a dictation is under way (downloading its model, starting, listening or finishing). */
  get active(): boolean {
    return this.st.phase !== 'idle';
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  };

  /** The microphone's level (0 to 1) as it comes, about eight times a second, while listening. */
  onLevel(cb: (level: number) => void): () => void {
    this.levelListeners.add(cb);
    return () => void this.levelListeners.delete(cb);
  }

  /** The button pressed (a pointer down on it). */
  press(): void {
    if (this.pressedAt !== null) return;
    const phase = this.st.phase;
    if (phase === 'idle') {
      this.pressedAt = this.now();
      void this.begin(null);
      const a = this.attempt;
      this.holdTimer = this.timer(() => {
        this.holdTimer = null;
        if (this.attempt === a && this.pressedAt !== null && this.st.mode === null) this.set({ mode: 'hold' });
      }, HOLD_MS);
    } else if (phase === 'downloading') this.cancel();
    else if (phase !== 'finishing') this.stop();
  }

  /** The press let go: a short one latches hands-free, a long one stops (hold-to-talk). */
  release(): void {
    if (this.pressedAt === null) return;
    const held = this.now() - this.pressedAt;
    this.pressedAt = null;
    this.clearHold();
    if (!this.attempt || (this.st.mode !== null && this.st.mode !== 'hold')) return;
    if (held < HOLD_MS && this.st.mode === null) this.set({ mode: 'hands-free' });
    else {
      this.set({ mode: 'hold' });
      // Let go while the model is looked for: a missing one is still downloaded, then listens hands-free.
      if (this.attempt.checking) this.attempt.released = true;
      else this.stop();
    }
  }

  /** The button activated from the keyboard (or by assistive technology): on hands-free, or off. */
  toggle(): void {
    if (this.pressedAt !== null) return;
    const phase = this.st.phase;
    if (phase === 'idle') void this.begin('hands-free');
    else if (phase === 'downloading') this.cancel();
    else if (phase !== 'finishing') this.stop();
  }

  /**
   * Stop listening (pressed again): what was said is still written. Before it listens (the model looked for or
   * downloading, the microphone opening), it is given up on, and never listens later.
   */
  stop(): void {
    const a = this.attempt;
    if (!a) return;
    // Nothing has been heard yet (the model downloading, or the microphone still opening): it is given up on.
    if (!a.session) return this.cancel();
    // The preview shown stays until the stretch's final words replace it.
    this.set({ phase: 'finishing' });
    void a.session.stop('finish');
  }

  /** End at once (Escape, the conversation left, the composer gone): what is still being said is never written. */
  cancel(): void {
    const a = this.attempt;
    this.pressedAt = null;
    this.clearHold();
    if (!a) return;
    this.attempt = null;
    a.offModels?.();
    a.abort.abort();
    void a.session?.stop('discard');
    this.set(IDLE);
  }

  /** The author edited the box by hand: nothing dictated so far can be told from what they typed, so none is scratched. */
  edited(): void {
    this.ranges = [];
  }

  dispose(): void {
    this.cancel();
    this.listeners.clear();
    this.levelListeners.clear();
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  private timer(run: () => void, ms: number): () => void {
    if (this.host.setTimer) return this.host.setTimer(run, ms);
    const t = setTimeout(run, ms);
    return () => clearTimeout(t);
  }

  private clearHold(): void {
    this.holdTimer?.();
    this.holdTimer = null;
  }

  private set(patch: Partial<ComposerDictationState>): void {
    const next = { ...this.st, ...patch };
    if (
      next.phase === this.st.phase &&
      next.mode === this.st.mode &&
      next.partial === this.st.partial &&
      next.download?.tier === this.st.download?.tier &&
      next.download?.progress === this.st.download?.progress
    )
      return;
    this.st = next;
    for (const cb of [...this.listeners]) cb();
  }

  private current(a: Attempt): boolean {
    return this.attempt === a;
  }

  private end(a: Attempt): void {
    if (!this.current(a)) return;
    this.attempt = null;
    a.offModels?.();
    this.set(IDLE);
  }

  private async begin(mode: 'hands-free' | null): Promise<void> {
    const a: Attempt = {
      abort: new AbortController(),
      session: null,
      offModels: null,
      checking: true,
      released: false,
      slowSaid: false
    };
    this.attempt = a;
    this.ranges = [];
    this.set({ phase: 'starting', mode, download: null, partial: '' });
    const tier = this.host.tier();
    /** What a change said of the tier since the status was asked for: newer than the status. */
    let heard: DictationModelStatus | null = null;
    let waiting = false;
    a.offModels = this.host.onModels((change) => {
      if (change.tier !== tier || !this.current(a)) return;
      heard = change.status;
      if (waiting) this.model(a, tier, change);
    });
    let status: DictationStatus;
    try {
      status = await this.host.status();
    } catch (e) {
      if (!this.current(a)) return;
      this.host.toast(`Dictation couldn’t start: ${(e as Error)?.message ?? e}`, 'error');
      return this.end(a);
    }
    if (!this.current(a)) return;
    a.checking = false;
    const model: DictationModelStatus = heard ?? status.models[tier];
    if (model.state === 'ready') {
      a.offModels();
      a.offModels = null;
      // A hold already released: nothing was said into it.
      if (a.released) return this.end(a);
      return this.listen(a, tier);
    }
    // A download that stopped, or a model removed, while it was looked for: nothing to wait for.
    if (heard && model.state !== 'downloading') return this.end(a);
    // Not on this computer yet: downloaded first, then dictation starts hands-free, however long the press was.
    waiting = true;
    this.pressedAt = null;
    this.clearHold();
    this.set({ phase: 'downloading', mode: 'hands-free', download: { tier, progress: progressOf(model) } });
    if (model.state !== 'downloading')
      this.host.download(tier).catch((e: unknown) => {
        if (!this.current(a)) return;
        this.host.toast(
          `The ${DICTATION_TIER_INFO[tier].label} dictation model couldn’t be downloaded: ${(e as Error)?.message ?? e}`,
          'error'
        );
        this.end(a);
      });
  }

  /** A change to the model an attempt waits for. A failed download says so app-wide (failures.ts), with Retry. */
  private model(a: Attempt, tier: DictationTier, change: DictationModelChange): void {
    const s = change.status;
    if (s.state === 'ready') {
      a.offModels?.();
      a.offModels = null;
      void this.listen(a, tier);
    } else if (s.state === 'downloading') this.set({ download: { tier, progress: progressOf(s) } });
    // Failed, cancelled from Settings, or removed: nothing to listen with.
    else this.end(a);
  }

  private async listen(a: Attempt, tier: DictationTier): Promise<void> {
    this.set({ phase: 'starting', download: null });
    const r = await this.host.start(
      {
        onEvent: (e) => this.event(a, e),
        onLevel: (level) => {
          if (!this.current(a)) return;
          for (const cb of [...this.levelListeners]) cb(level);
        }
      },
      a.abort.signal,
      tier
    );
    if (!this.current(a)) {
      if (r.ok) void r.session.stop('discard');
      return;
    }
    if (!r.ok) {
      if (r.reason !== 'stopped') this.host.toast(r.message, 'error');
      return this.end(a);
    }
    a.session = r.session;
  }

  private event(a: Attempt, e: DictationEvent): void {
    if (!this.current(a)) return;
    if (e.type === 'listening') {
      if (this.st.phase === 'starting') this.set({ phase: 'listening' });
    } else if (e.type === 'partial') {
      this.set({ partial: e.text });
    } else if (e.type === 'text') {
      this.set({ partial: '' });
      this.final(a, e.text);
    } else if (e.type === 'slow') {
      if (a.slowSaid) return;
      a.slowSaid = true;
      this.host.toast(
        `The ${DICTATION_TIER_INFO[e.tier].label} dictation model took ${e.realTimeFactor.toFixed(1)}× as long as your speech to understand it. The Fast model keeps up on more computers.`,
        'info',
        { label: 'Switch to Fast', run: () => this.host.switchToFast() }
      );
    } else if (e.type === 'ended') {
      if (e.error) this.host.toast(e.error, 'error');
      this.end(a);
    }
  }

  /** A stretch's final words: written, and in hands-free, its commands carried out in the order they were said. */
  private final(a: Attempt, text: string): void {
    const parts: DictationPart[] = this.st.mode === 'hands-free' ? parseDictation(text) : [{ kind: 'text', text }];
    /** The last part a command: what is before the caret was not said just before the "send". */
    let afterCommand = false;
    for (const p of parts) {
      if (!this.current(a)) return;
      const commandBefore = afterCommand;
      afterCommand = p.kind === 'command';
      if (p.kind === 'text') {
        const r = this.writeOwn(p.text);
        if (r) this.wrote(r, true);
      } else if (p.command === 'newline') {
        const r = this.host.writeBreak('\n\n');
        if (r) this.wrote(r, false);
      } else if (p.command === 'scratch') this.scratch();
      else if (!commandBefore && opensQuote(this.host.before())) {
        // "Send" said just after words that lead into it ("Use the label:", "Call it “"): the word it is. Only a stretch
        // that is "send" alone can be so (after other words in it, a send follows a full stop), so it is all written.
        const r = this.writeOwn(text);
        if (r) this.wrote(r, true);
      } else {
        // "Send": listening ends, whatever is still being said, and the message goes as Enter sends it.
        this.cancel();
        this.host.submit();
        return;
      }
    }
  }

  /** Words said, written with the author's vocabulary and snippets. */
  private writeOwn(text: string): DictatedRange | null {
    const words = this.host.words?.();
    const own = words ? applyVocabulary(text, words) : { text, exactStart: false };
    return this.host.write(own.text, own.exactStart);
  }

  /** Words written at `r.start`: those after it move along, one it landed inside is no longer as written. */
  private wrote(r: DictatedRange, scratchable: boolean): void {
    const n = r.end - r.start;
    this.ranges = this.ranges.flatMap((x) =>
      x.end <= r.start ? [x] : x.start >= r.start ? [{ ...x, start: x.start + n, end: x.end + n }] : []
    );
    if (scratchable) this.ranges.push(r);
  }

  private scratch(): void {
    const last = this.ranges.pop();
    if (!last) return;
    if (!this.host.erase(last)) {
      // No longer as it was written: nothing earlier can be trusted to be either.
      this.ranges = [];
      return;
    }
    const n = last.end - last.start;
    this.ranges = this.ranges.flatMap((x) =>
      x.end <= last.start ? [x] : x.start >= last.end ? [{ ...x, start: x.start - n, end: x.end - n }] : []
    );
  }
}
