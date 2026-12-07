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
import { cleanTranscript, FRAME, frameLevel, NoiseFloor, SEGMENT_MAX_FRAMES, speechGate, VAD_CONFIG } from './guards';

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
      if (s.speaking >= SEGMENT_MAX_FRAMES) {
        vad.flush();
        s.speaking = 0;
      }
      this.drain(s, vad);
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

  /** Every stretch of speech the VAD has finished, queued for decoding in order. */
  private drain(s: Session, vad: VadLike): void {
    while (!vad.isEmpty()) {
      const { samples } = vad.front(false);
      vad.pop();
      const speech = Float32Array.from(samples);
      // The room as it was when the stretch ended, not when its turn to be decoded comes.
      const floorDb = s.floor.db;
      s.queue = s.queue.then(() => this.decode(s, speech, floorDb));
    }
  }

  private async decode(s: Session, speech: Float32Array, floorDb: number): Promise<void> {
    const recognizer = s.recognizer;
    if (!s.live) return;
    const gate = speechGate(speech, floorDb);
    if (!gate.pass) return;
    const durationMs = (speech.length / DICTATION_SAMPLE_RATE) * 1000;
    let result: { text: string; ys_log_probs?: number[] };
    const started = this.now();
    try {
      const stream = recognizer.createStream();
      stream.acceptWaveform({ samples: speech, sampleRate: DICTATION_SAMPLE_RATE });
      result = await recognizer.decodeAsync(stream);
    } catch {
      // One stretch that could not be decoded is lost; the session carries on with the next.
      return;
    }
    if (!s.live) return;
    if (!s.decoded) {
      s.decoded = true;
      const realTimeFactor = (this.now() - started) / durationMs;
      if (realTimeFactor > SLOW_REAL_TIME_FACTOR && s.tier !== 'fast')
        this.emit({ session: s.id, type: 'slow', tier: s.tier, realTimeFactor: Math.round(realTimeFactor * 100) / 100 });
    }
    const text = cleanTranscript(result.text ?? '', gate.qualifyingMs, durationMs, result.ys_log_probs);
    if (text) this.emit({ session: s.id, type: 'text', text });
  }
}
