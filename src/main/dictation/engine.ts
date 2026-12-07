/**
 * The dictation engine (#4535), run in its own utility process (worker.ts): audio in, words out. Each frame of a
 * session's 16 kHz audio goes to Silero's voice activity detection; each stretch of speech it finds is checked again
 * (guards.ts) and only then decoded by Whisper, one at a time and in order. The first decode of a session is timed: one
 * slower than SLOW_REAL_TIME_FACTOR times real time on a tier other than Fast says so, for the editor to offer Fast.
 *
 * A session started with `previews` (the chat's composer, #4536) also hears what the stretch being spoken says so far:
 * about once a second of speech, while no stretch waits to be decoded, the stretch until then is decoded and said as a
 * `partial`, which its final words replace. Only one decode runs at once, a final one waiting for a preview under way, and
 * previews stop for a session on a computer too slow for them.
 *
 * The recognizer stays loaded between sessions of the same tier and language, so a second dictation starts at once; the
 * process itself is ended once it has been idle a while (process.ts), which gives its memory back.
 *
 * sherpa-onnx is passed in (SherpaLike), so this is tested with a stand-in.
 */
import {
  DICTATION_SAMPLE_RATE,
  SLOW_REAL_TIME_FACTOR,
  type DictationEvent,
  type DictationFile,
  type DictationTier
} from '@shared/dictation';
import {
  cleanTranscript,
  CONTINUATION_FRAMES,
  FRAME,
  frameLevel,
  NoiseFloor,
  SEGMENT_MAX_FRAMES,
  SEGMENT_MERGE_MAX_SAMPLES,
  speechGate,
  VAD_CONFIG
} from './guards';

/** The audio before Silero says speech has begun (it says so late), which a preview starts with. */
const PREROLL_FRAMES = Math.ceil((0.5 * DICTATION_SAMPLE_RATE) / FRAME);
/** Speech heard between one preview of a stretch and the next: about a second. */
const PREVIEW_EVERY_FRAMES = Math.round(DICTATION_SAMPLE_RATE / FRAME);
/** A preview that takes longer than this ends previews for the session: they would only fall behind and slow the rest. */
export const PREVIEW_BUDGET_MS = 1500;

/** The pause a stretch of speech ends with, which the VAD leaves out of it. */
const TRIMMED_SAMPLES = VAD_CONFIG.minSilenceDuration * DICTATION_SAMPLE_RATE;

/** The parts of sherpa-onnx-node used here. */
export interface VadLike {
  acceptWaveform(samples: Float32Array): void;
  isEmpty(): boolean;
  isDetected(): boolean;
  /** `false`: a copy, never an external buffer, which Electron's V8 refuses. */
  front(enableExternalBuffer: false): { samples: Float32Array; start: number };
  pop(): void;
  flush(): void;
  reset(): void;
}
export interface StreamLike {
  acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void;
}
export interface RecognizerLike {
  createStream(): StreamLike;
  decodeAsync(stream: StreamLike): Promise<{ text: string; ys_log_probs?: number[] }>;
}
export interface SherpaLike {
  Vad: new (config: object, bufferSizeInSeconds: number) => VadLike;
  OfflineRecognizer: new (config: object) => RecognizerLike;
}

export interface SessionStart {
  session: number;
  tier: DictationTier;
  /** '' detects the language. */
  language: string;
  paths: Record<DictationFile['role'], string>;
  threads: number;
  /** Say what the stretch being spoken says so far (`partial`). */
  previews?: boolean;
}

/** What the main process sends the engine's process. */
export type EngineRequest =
  | ({ type: 'start' } & SessionStart)
  | { type: 'audio'; session: number; samples: Float32Array }
  /** Stop listening: what was said is decoded, then the session ends. */
  | { type: 'finish'; session: number }
  /** Stop at once: nothing more is decoded or said. */
  | { type: 'discard'; session: number };

/** What the engine's process sends back: its own state, or a session's events. */
export type EngineReply = { type: 'ready' } | { type: 'failed'; message: string } | { type: 'event'; event: DictationEvent };

interface Session {
  id: number;
  tier: DictationTier;
  /** The recognizer it started with: a later session's never decodes this one's speech. */
  recognizer: RecognizerLike;
  /** Samples short of a whole frame, kept for the next audio. */
  pending: Float32Array;
  floor: NoiseFloor;
  /** Frames of the stretch of speech the VAD is in now, to end one that runs on at SEGMENT_MAX_FRAMES. */
  speaking: number;
  /**
   * A stretch ended at SEGMENT_MAX_FRAMES, held to be decoded with the speech that carries straight on from it, and the
   * quiet frames since: after CONTINUATION_FRAMES of them nothing can, and it is decoded alone.
   */
  held: { start: number; samples: Float32Array; floorDb: number } | null;
  heldQuiet: number;
  /** Frames heard since the split: once what carries on from it could no longer fit beside it, it is decoded alone. */
  heldFrames: number;
  decoded: boolean;
  queue: Promise<void>;
  live: boolean;
  /** Previews are said (asked for at the start, and the computer keeps up with them). */
  previews: boolean;
  /** The last frames before speech, and the stretch being spoken with them, while previews are said. */
  preroll: Float32Array[];
  open: Float32Array[] | null;
  /** Frames of the open stretch since its last preview. */
  sincePreview: number;
  /** Stretches ended so far: a preview of one that has ended since says nothing. */
  sealed: number;
  /** Final decodes queued and not done: previews wait until there are none. */
  finals: number;
  /** The preview being decoded, which a final decode waits for. */
  previewing: Promise<void> | null;
  /** A preview was said and no words have replaced it: a stretch that says nothing takes it away. */
  previewShown: boolean;
}

export class DictationEngine {
  private recognizer: { key: string; r: RecognizerLike } | null = null;
  /**
   * Decodes run one at a time, a session's after the one before it ended too: a discarded session's decode still
   * running in the native module finishes before the next starts.
   */
  private decoding: Promise<unknown> = Promise.resolve();
  private decodes = 0;
  private vad: { model: string; v: VadLike } | null = null;
  private session: Session | null = null;
  /** Sessions finishing: what they said is still being decoded, and a discard stops it. */
  private finishing = new Map<number, Session>();

  constructor(
    private readonly sherpa: SherpaLike,
    private readonly emit: (event: DictationEvent) => void,
    private readonly now: () => number = () => performance.now()
  ) {}

  /** Begin a session, loading the tier's model when another (or none) is loaded. Any session before it is discarded. */
  start(s: SessionStart): void {
    if (this.session) this.discard(this.session.id);
    try {
      const key = JSON.stringify([s.paths.encoder, s.paths.decoder, s.paths.tokens, s.language, s.threads]);
      if (this.recognizer?.key !== key) {
        this.recognizer = null;
        this.recognizer = {
          key,
          r: new this.sherpa.OfflineRecognizer({
            featConfig: { sampleRate: DICTATION_SAMPLE_RATE, featureDim: 80 },
            modelConfig: {
              whisper: { encoder: s.paths.encoder, decoder: s.paths.decoder, language: s.language, task: 'transcribe', tailPaddings: -1 },
              tokens: s.paths.tokens,
              numThreads: s.threads,
              provider: 'cpu',
              debug: 0
            }
          })
        };
      }
      if (this.vad?.model !== s.paths.vad) {
        this.vad = null;
        this.vad = {
          model: s.paths.vad,
          v: new this.sherpa.Vad(
            {
              sileroVad: { model: s.paths.vad, ...VAD_CONFIG },
              sampleRate: DICTATION_SAMPLE_RATE,
              numThreads: 1,
              provider: 'cpu',
              debug: 0
            },
            30
          )
        };
      }
      this.vad.v.reset();
    } catch (e) {
      this.emit({ session: s.session, type: 'ended', error: `The dictation model couldn’t be loaded: ${(e as Error)?.message ?? e}` });
      return;
    }
    this.session = {
      id: s.session,
      tier: s.tier,
      recognizer: this.recognizer.r,
      pending: new Float32Array(0),
      floor: new NoiseFloor(),
      speaking: 0,
      held: null,
      heldQuiet: 0,
      heldFrames: 0,
      decoded: false,
      queue: Promise.resolve(),
      live: true,
      previews: !!s.previews,
      preroll: [],
      open: null,
      sincePreview: 0,
      sealed: 0,
      finals: 0,
      previewing: null,
      previewShown: false
    };
    this.emit({ session: s.session, type: 'listening' });
  }

  audio(session: number, samples: Float32Array): void {
    const s = this.session;
    const vad = this.vad?.v;
    if (!s || s.id !== session || !vad) return;
    let all = samples;
    if (s.pending.length) {
      all = new Float32Array(s.pending.length + samples.length);
      all.set(s.pending);
      all.set(samples, s.pending.length);
    }
    let at = 0;
    for (; at + FRAME <= all.length; at += FRAME) {
      const frame = all.subarray(at, at + FRAME);
      // Every frame, speech too: the floor is the quietest of the last few seconds (NoiseFloor).
      s.floor.add(frameLevel(frame).db);
      vad.acceptWaveform(frame.slice());
      const detected = vad.isDetected();
      // Whisper hears 30 s at most, and Silero alone never ends a stretch that runs on: it is ended here.
      s.speaking = detected ? s.speaking + 1 : 0;
      const split = s.speaking >= SEGMENT_MAX_FRAMES;
      if (split) {
        vad.flush();
        s.speaking = 0;
      }
      this.drain(s, vad, split);
      if (s.held && !split) {
        s.heldQuiet = vad.isDetected() ? 0 : s.heldQuiet + 1;
        // What carries on has grown too long to fit beside it, even once the VAD trims the pause it ends with.
        const tooLong = ++s.heldFrames * FRAME - TRIMMED_SAMPLES > SEGMENT_MERGE_MAX_SAMPLES - s.held.samples.length;
        if (s.heldQuiet > CONTINUATION_FRAMES || tooLong) this.release(s);
      }
      if (s.previews) this.follow(s, frame, detected && !split, split);
    }
    s.pending = all.slice(at);
  }

  /** Decode what is left of the session's speech, then end it. */
  finish(session: number): Promise<void> {
    const s = this.session;
    const vad = this.vad?.v;
    if (!s || s.id !== session || !vad) return Promise.resolve();
    if (s.pending.length) {
      // The last part of a frame, made whole with silence.
      const last = new Float32Array(FRAME);
      last.set(s.pending);
      vad.acceptWaveform(last);
      s.pending = new Float32Array(0);
    }
    vad.flush();
    this.seal(s);
    this.drain(s, vad);
    this.release(s);
    this.session = null;
    this.finishing.set(session, s);
    // The detector is reset by the next start, never here: by the time this queue ends, that start may have come.
    return s.queue.then(() => {
      this.finishing.delete(session);
      if (s.live) this.emit({ session, type: 'ended' });
      s.live = false;
    });
  }

  /** End the session at once, a finishing one too: nothing it still holds is decoded or said. */
  discard(session: number): void {
    const current = this.session?.id === session ? this.session : null;
    const s = current ?? this.finishing.get(session);
    if (!s || !s.live) return;
    s.live = false;
    this.finishing.delete(session);
    if (current) {
      this.session = null;
      this.vad?.v.reset();
    }
    this.emit({ session, type: 'ended' });
  }

  /**
   * Every stretch of speech the VAD has finished, queued for decoding in order. One ended by a split (`split`) is held
   * for what carries straight on from it; the next stretch is decoded with it when it starts where the held one ended and
   * the two fit in Whisper's window, and after it otherwise.
   */
  private drain(s: Session, vad: VadLike, split = false): void {
    while (!vad.isEmpty()) {
      const { samples, start } = vad.front(false);
      vad.pop();
      this.seal(s);
      const speech = Float32Array.from(samples);
      // The room as it was when the stretch ended, not when its turn to be decoded comes.
      const floorDb = s.floor.db;
      const held = s.held;
      if (held) {
        s.held = null;
        if (start === held.start + held.samples.length && held.samples.length + speech.length <= SEGMENT_MERGE_MAX_SAMPLES) {
          const whole = new Float32Array(held.samples.length + speech.length);
          whole.set(held.samples);
          whole.set(speech, held.samples.length);
          // Whisper may fail on the two together, or write what cleanTranscript refuses: each is then decoded alone,
          // so the first never goes with the second.
          // A preview shown is taken away only once none of them said anything.
          this.queueFinal(s, async () => {
            if (await this.decode(s, whole, Math.min(held.floorDb, floorDb), false)) return;
            const first = await this.decode(s, held.samples, held.floorDb, false);
            await this.decode(s, speech, floorDb, !first);
          });
          continue;
        }
        this.enqueue(s, held.samples, held.floorDb);
      }
      if (split) {
        s.held = { start, samples: speech, floorDb };
        s.heldQuiet = 0;
        s.heldFrames = 0;
      } else this.enqueue(s, speech, floorDb);
    }
  }

  /** Decode the held stretch alone: nothing carries on from it. */
  private release(s: Session): void {
    if (!s.held) return;
    this.enqueue(s, s.held.samples, s.held.floorDb);
    s.held = null;
  }

  private enqueue(s: Session, speech: Float32Array, floorDb: number): void {
    this.queueFinal(s, async () => void (await this.decode(s, speech, floorDb)));
  }

  /** Queue a final decode, in order, after any preview under way: one decode at a time. */
  private queueFinal(s: Session, work: () => Promise<void>): void {
    s.finals++;
    s.queue = s.queue.then(async () => {
      try {
        if (s.previewing) await s.previewing;
        await work();
      } finally {
        s.finals--;
      }
    });
  }

  /** The stretch being spoken has ended (or been split): a preview of it under way says nothing. */
  private seal(s: Session): void {
    s.sealed++;
    s.open = null;
    s.sincePreview = 0;
  }

  /**
   * Keep the open stretch's audio for previews (the frames just before it too), and preview it once enough more of it
   * has been heard, when nothing else is being decoded and no split stretch waits for what carries on from it.
   */
  private follow(s: Session, frame: Float32Array, speaking: boolean, split: boolean): void {
    if (!speaking) {
      if (s.open) this.seal(s);
      // The frame a stretch was split at is that stretch's: what carries on from it never starts with it.
      if (split) return void (s.preroll = []);
      s.preroll.push(frame.slice());
      if (s.preroll.length > PREROLL_FRAMES) s.preroll.shift();
      return;
    }
    if (!s.open) {
      s.open = s.preroll.splice(0);
      s.sincePreview = 0;
    }
    s.open.push(frame.slice());
    if (++s.sincePreview < PREVIEW_EVERY_FRAMES || s.previewing || s.finals > 0 || s.held || this.decodes > 0) return;
    s.sincePreview = 0;
    const speech = new Float32Array(s.open.length * FRAME);
    s.open.forEach((f, i) => speech.set(f, i * FRAME));
    this.preview(s, speech, s.floor.db, s.sealed);
  }

  private preview(s: Session, speech: Float32Array, floorDb: number, sealed: number): void {
    s.previewing = (async () => {
      const gate = speechGate(speech, floorDb);
      if (!gate.pass) return;
      let result: { text: string; ys_log_probs?: number[] };
      const started = this.now();
      try {
        result = (await this.native(s.recognizer, speech)).result;
      } catch {
        return;
      } finally {
        // A slow preview ends previews for the session, one that failed too.
        if (this.now() - started > PREVIEW_BUDGET_MS) s.previews = false;
      }
      // Ended, or its stretch finished, while it was decoded: its final words are on their way.
      if (!s.live || s.sealed !== sealed) return;
      const durationMs = (speech.length / DICTATION_SAMPLE_RATE) * 1000;
      const text = cleanTranscript(result.text ?? '', gate.qualifyingMs, durationMs, result.ys_log_probs);
      if (!text) return;
      s.previewShown = true;
      this.emit({ session: s.id, type: 'partial', text });
    })().finally(() => {
      s.previewing = null;
    });
  }

  /**
   * One decode in the native module, after any still running (another session's too), timed from when it starts. With
   * `still`, it is skipped (rejected) when the session has ended by the time its turn comes.
   */
  private native(
    recognizer: RecognizerLike,
    samples: Float32Array,
    still: () => boolean = () => true
  ): Promise<{ result: { text: string; ys_log_probs?: number[] }; tookMs: number }> {
    this.decodes++;
    const run = this.decoding.then(async () => {
      if (!still()) throw new Error('ended');
      const started = this.now();
      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples, sampleRate: DICTATION_SAMPLE_RATE });
      const result = await recognizer.decodeAsync(stream);
      return { result, tookMs: this.now() - started };
    });
    this.decoding = run.catch(() => {}).finally(() => this.decodes--);
    return run;
  }

  /**
   * Decode one stretch, and say its words when they are to be believed: whether it said any. A preview still shown
   * that this stretch's words do not replace is taken away.
   */
  private async decode(s: Session, speech: Float32Array, floorDb: number, clear = true): Promise<boolean> {
    const said = await this.decodeOnce(s, speech, floorDb);
    if (!said && clear && s.live && s.previewShown) {
      s.previewShown = false;
      this.emit({ session: s.id, type: 'partial', text: '' });
    }
    return said;
  }

  private async decodeOnce(s: Session, speech: Float32Array, floorDb: number): Promise<boolean> {
    const recognizer = s.recognizer;
    if (!s.live) return false;
    const gate = speechGate(speech, floorDb);
    if (!gate.pass) return false;
    const durationMs = (speech.length / DICTATION_SAMPLE_RATE) * 1000;
    let result: { text: string; ys_log_probs?: number[] };
    let tookMs: number;
    try {
      ({ result, tookMs } = await this.native(recognizer, speech, () => s.live));
    } catch {
      // One stretch that could not be decoded is lost; the session carries on with the next.
      return false;
    }
    if (!s.live) return false;
    if (!s.decoded) {
      s.decoded = true;
      const realTimeFactor = tookMs / durationMs;
      // Too slow for its final words: too slow for previews as well, the Fast tier's too.
      if (realTimeFactor > SLOW_REAL_TIME_FACTOR) s.previews = false;
      if (realTimeFactor > SLOW_REAL_TIME_FACTOR && s.tier !== 'fast')
        this.emit({ session: s.id, type: 'slow', tier: s.tier, realTimeFactor: Math.round(realTimeFactor * 100) / 100 });
    }
    const text = cleanTranscript(result.text ?? '', gate.qualifyingMs, durationMs, result.ys_log_probs);
    if (text) {
      s.previewShown = false;
      this.emit({ session: s.id, type: 'text', text });
    }
    return !!text;
  }
}
