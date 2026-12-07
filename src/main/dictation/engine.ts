/**
 * The dictation engine (#4535), run in its own utility process (worker.ts): audio in, words out. Each frame of a
 * session's 16 kHz audio goes to Silero's voice activity detection; each stretch of speech it finds is checked again
 * (guards.ts) and only then decoded by Whisper, one at a time and in order. The first decode of a session is timed: one
 * slower than SLOW_REAL_TIME_FACTOR times real time on a tier other than Fast says so, for the editor to offer Fast.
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
}

export class DictationEngine {
  private recognizer: { key: string; r: RecognizerLike } | null = null;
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
      live: true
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
      // Whisper hears 30 s at most, and Silero alone never ends a stretch that runs on: it is ended here.
      s.speaking = vad.isDetected() ? s.speaking + 1 : 0;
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
          s.queue = s.queue.then(async () => {
            if (await this.decode(s, whole, Math.min(held.floorDb, floorDb))) return;
            await this.decode(s, held.samples, held.floorDb);
            await this.decode(s, speech, floorDb);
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
    s.queue = s.queue.then(async () => void (await this.decode(s, speech, floorDb)));
  }

  /** Decode one stretch, and say its words when they are to be believed: whether it said any. */
  private async decode(s: Session, speech: Float32Array, floorDb: number): Promise<boolean> {
    const recognizer = s.recognizer;
    if (!s.live) return false;
    const gate = speechGate(speech, floorDb);
    if (!gate.pass) return false;
    const durationMs = (speech.length / DICTATION_SAMPLE_RATE) * 1000;
    let result: { text: string; ys_log_probs?: number[] };
    const started = this.now();
    try {
      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples: speech, sampleRate: DICTATION_SAMPLE_RATE });
      result = await recognizer.decodeAsync(stream);
    } catch {
      // One stretch that could not be decoded is lost; the session carries on with the next.
      return false;
    }
    if (!s.live) return false;
    if (!s.decoded) {
      s.decoded = true;
      const realTimeFactor = (this.now() - started) / durationMs;
      if (realTimeFactor > SLOW_REAL_TIME_FACTOR && s.tier !== 'fast')
        this.emit({ session: s.id, type: 'slow', tier: s.tier, realTimeFactor: Math.round(realTimeFactor * 100) / 100 });
    }
    const text = cleanTranscript(result.text ?? '', gate.qualifyingMs, durationMs, result.ys_log_probs);
    if (text) this.emit({ session: s.id, type: 'text', text });
    return !!text;
  }
}
