// The dictation engine (#4535, main/dictation/engine.ts and guards.ts): what reaches Whisper, what it writes that is
// kept, the slow first decode, and sessions that end or are replaced, with a stand-in for sherpa-onnx.
import { describe, expect, it } from 'vitest';
import { DictationEngine, type SherpaLike, type VadLike } from '../../src/main/dictation/engine';
import { cleanTranscript, frameLevel, loops, NoiseFloor, speechGate } from '../../src/main/dictation/guards';
import type { DictationEvent } from '@shared/dictation';

const RATE = 16_000;

/** A tone at `db` dBFS for `ms`: steady, voice-like energy. */
function tone(ms: number, db: number, hz = 220): Float32Array {
  const amp = Math.SQRT2 * 10 ** (db / 20);
  return Float32Array.from({ length: Math.round((ms / 1000) * RATE) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE));
}

/** Key clicks: short, sharp spikes over silence, `count` of them in `ms`. */
function clicks(ms: number, count: number): Float32Array {
  const out = new Float32Array(Math.round((ms / 1000) * RATE));
  for (let k = 0; k < count; k++) {
    const at = Math.floor(((k + 0.5) / count) * (out.length - 200));
    for (let j = 0; j < 60; j++) out[at + j] = 0.8 * Math.exp(-j / 8) * (j % 2 ? -1 : 1);
  }
  return out;
}

/** Speech as a level meter sees it: syllables at `db` with short dips between them, never one steady level. */
function speech(ms: number, db = -20): Float32Array {
  const parts: Float32Array[] = [];
  for (let at = 0; at < ms; at += 320) parts.push(tone(Math.min(200, ms - at), db, 180 + (at % 3) * 40), tone(120, db - 28));
  return join(...parts);
}

/** A fan: broadband noise at `db` dBFS, steady from start to end (a fixed seed, so every run hears the same fan). */
function fan(ms: number, db: number): Float32Array {
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * 2 - 1;
  const raw = Float32Array.from({ length: Math.round((ms / 1000) * RATE) }, () => random() + random() + random());
  const rms = Math.sqrt(raw.reduce((n, v) => n + v * v, 0) / raw.length);
  const scale = 10 ** (db / 20) / rms;
  return raw.map((v) => v * scale);
}

function join(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe('the speech gate', () => {
  it('passes steady speech-loud audio, and nothing quieter than the room or made of key clicks', () => {
    expect(speechGate(tone(800, -20), -55)).toMatchObject({ pass: true });
    expect(speechGate(tone(800, -20), -55).qualifyingMs).toBeGreaterThan(700);
    // Under the absolute floor.
    expect(speechGate(tone(800, -53), -70).pass).toBe(false);
    // A short "yes": 300 ms is enough.
    expect(speechGate(tone(300, -20), -55).pass).toBe(true);
    // A fan at -30 dBFS: the same level as the room is not speech.
    expect(speechGate(tone(2000, -30, 120), -30).pass).toBe(false);
    // Loud, but all spikes: fast typing too, a key every 100 ms.
    expect(speechGate(clicks(2000, 20), -55).pass).toBe(false);
    expect(speechGate(clicks(2000, 20), -55).qualifyingMs).toBe(0);
    expect(speechGate(clicks(3000, 30), -55).pass).toBe(false);
    // Too short to be a word.
    expect(speechGate(tone(200, -20), -55).pass).toBe(false);
    // Loud frames that never follow one another (a frame on, a frame off): no syllable is that short.
    const frame = (db: number) => tone(32, db);
    const scattered = join(...Array.from({ length: 16 }, () => join(frame(-20), frame(-70))));
    expect(speechGate(scattered, -55)).toEqual({ qualifyingMs: 16 * 32, pass: false });
  });

  it('measures the room as the quietest tenth of what it heard last, speech included, starting from a quiet room', () => {
    const floor = new NoiseFloor(30);
    expect(floor.db).toBe(-55);
    // Speech with its pauses: the pauses are the room.
    for (let i = 0; i < 30; i++) floor.add(i % 10 < 3 ? -60 : -20);
    expect(floor.db).toBe(-60);
    // A fan, all the time, is its own floor; and what was heard before the last 30 frames no longer counts.
    for (let i = 0; i < 30; i++) floor.add(-30 + (i % 3));
    expect(floor.db).toBe(-30);
    expect(frameLevel(tone(32, -20)).db).toBeCloseTo(-20, 0);
    expect(frameLevel(clicks(32, 1)).crest).toBeGreaterThan(10);
  });
});

describe('what Whisper writes that is kept', () => {
  it('drops captions for sounds, credits and sign-offs, keeping what a website’s author would say', () => {
    for (const made of [
      '[Music]',
      '(keyboard clicking)',
      '♪♪',
      '*sigh*',
      ' ',
      '...',
      'Subtitles by the Amara.org community',
      'Amara.org',
      'Captions by GetTranscribed.com',
      'Thanks for watching!',
      'Thank you for watching the video.'
    ])
      expect(cleanTranscript(made, 2000, 2000), made).toBe('');
    for (const said of [
      'Add a subscribe button under the hero.',
      'Link it to example.com.',
      'Make the heading bigger.',
      'Make the heading red (only on mobile).',
      'Add a link to Amara.org in the footer.',
      'Subtitles by default should be on.',
      'Put (human resources) in the menu.'
    ])
      expect(cleanTranscript(said, 2000, 3000), said).toBe(said);
    expect(cleanTranscript('[Music] Make it blue.', 1200, 1500)).toBe('Make it blue.');
  });

  it('believes a stock phrase only over enough real speech', () => {
    expect(cleanTranscript('Thank you.', 300, 900)).toBe('');
    expect(cleanTranscript('you', 352, 600)).toBe('');
    // A real, short "thanks" (about half a second of speech) is kept.
    expect(cleanTranscript('Thanks.', 448, 600)).toBe('Thanks.');
  });

  it('drops a loop, more text than the audio could hold, and an unsure decode', () => {
    expect(loops('the the the the'.split(' '))).toBe(true);
    expect(loops('make it blue make it blue make it blue'.split(' '))).toBe(true);
    expect(loops('make it blue and make it bold'.split(' '))).toBe(false);
    expect(cleanTranscript('Okay okay okay okay', 2000, 2000)).toBe('');
    expect(cleanTranscript('x'.repeat(80), 900, 1000)).toBe('');
    expect(cleanTranscript('Make it blue.', 900, 1000, [-2, -1.5, -1.8])).toBe('');
    expect(cleanTranscript('Make it blue.', 900, 1000, [-0.1, -0.3])).toBe('Make it blue.');
  });
});

/**
 * A stand-in for Silero: speech is any frame louder than -35 dBFS, a segment ends after 8 quiet frames. Like Silero, it
 * says it has detected speech only `onset` frames in (12: 384 ms), and the segment then starts from the first of them.
 */
class FakeVad implements VadLike {
  static onset = 1;
  segments: Float32Array[] = [];
  private current: number[] = [];
  private frames = 0;
  private quiet = 0;
  resets = 0;
  flushes = 0;
  acceptWaveform(samples: Float32Array) {
    const loud = frameLevel(samples).db > -35;
    if (loud) {
      this.current.push(...samples);
      this.frames++;
      this.quiet = 0;
    } else if (this.current.length) {
      this.current.push(...samples);
      this.frames++;
      if (++this.quiet >= 8) this.end();
    }
  }
  isEmpty = () => !this.segments.length;
  isDetected = () => this.frames >= FakeVad.onset;
  front = (external: false) => {
    expect(external).toBe(false);
    return { samples: this.segments[0]!, start: 0 };
  };
  pop = () => void this.segments.shift();
  private end() {
    if (this.current.length) this.segments.push(Float32Array.from(this.current));
    this.current = [];
    this.frames = 0;
    this.quiet = 0;
  }
  flush = () => {
    this.flushes++;
    this.end();
  };
  reset = () => {
    this.resets++;
    this.current = [];
    this.frames = 0;
    this.segments = [];
  };
}

function fakeSherpa(opts: { text?: (samples: Float32Array) => string; decodeMs?: number; clock?: { t: number } } = {}) {
  const made = { recognizers: [] as object[], vads: [] as FakeVad[], decoded: [] as number[] };
  const sherpa: SherpaLike = {
    Vad: class {
      constructor() {
        const v = new FakeVad();
        made.vads.push(v);
        return v;
      }
    } as unknown as SherpaLike['Vad'],
    OfflineRecognizer: class {
      constructor(config: object) {
        made.recognizers.push(config);
      }
      createStream() {
        let samples: Float32Array = new Float32Array(0);
        return {
          acceptWaveform: (w: { samples: Float32Array }) => void (samples = w.samples),
          get samples() {
            return samples;
          }
        };
      }
      async decodeAsync(stream: { samples: Float32Array }) {
        made.decoded.push(stream.samples.length);
        if (opts.clock) opts.clock.t += opts.decodeMs ?? 0;
        return { text: opts.text?.(stream.samples) ?? 'Make the heading bigger.', ys_log_probs: [] };
      }
    } as unknown as SherpaLike['OfflineRecognizer']
  };
  return { sherpa, made };
}

const PATHS = { encoder: '/m/enc', decoder: '/m/dec', tokens: '/m/tok', vad: '/m/vad' };
const start = (engine: DictationEngine, session: number, tier: 'fast' | 'balanced' | 'best' = 'balanced', language = '') =>
  engine.start({ session, tier, language, paths: PATHS, threads: 2 });

/** Send `samples` in uneven batches, as the editor's audio arrives. */
function feed(engine: DictationEngine, session: number, samples: Float32Array) {
  for (let at = 0; at < samples.length; at += 1700) engine.audio(session, samples.slice(at, at + 1700));
}

describe('a dictation session', () => {
  it('hears speech, decodes each stretch once, and says its words, then ends', async () => {
    const { sherpa, made } = fakeSherpa();
    const events: DictationEvent[] = [];
    const engine = new DictationEngine(sherpa, (e) => events.push(e));
    start(engine, 1, 'balanced', 'en');
    expect(made.recognizers[0]).toMatchObject({
      modelConfig: { whisper: { encoder: '/m/enc', decoder: '/m/dec', language: 'en', task: 'transcribe' }, tokens: '/m/tok' }
    });
    feed(engine, 1, join(tone(500, -70), tone(900, -18), tone(500, -70)));
    await engine.finish(1);
    expect(made.decoded).toHaveLength(1);
    expect(events).toEqual([
      { session: 1, type: 'listening' },
      { session: 1, type: 'text', text: 'Make the heading bigger.' },
      { session: 1, type: 'ended' }
    ]);
  });

  it('writes nothing for silence, room noise, a fan or key clicks, and never hands them to Whisper', async () => {
    for (const [name, noise] of [
      ['silence', new Float32Array(3 * RATE)],
      ['a quiet room', fan(3000, -62)],
      // Loud enough for the stand-in detector to call it speech from its first frame to its last.
      ['a fan', fan(4000, -30)],
      ['a fan with a whine', join(fan(4000, -30).map((v, i) => v + 0.02 * Math.sin((2 * Math.PI * 900 * i) / RATE)))],
      ['typing', clicks(3000, 30)]
    ] as const) {
      const { sherpa, made } = fakeSherpa({ text: () => 'Thank you.' });
      const events: DictationEvent[] = [];
      const engine = new DictationEngine(sherpa, (e) => events.push(e));
      start(engine, 1);
      feed(engine, 1, noise);
      await engine.finish(1);
      expect(made.vads[0]!.flushes, name).toBe(1);
      expect(
        events.filter((e) => e.type === 'text'),
        name
      ).toEqual([]);
      expect(made.decoded, name).toEqual([]);
    }
  });

  it('hears speech that starts with the first frame, before the detector has said so, over a fan too', async () => {
    FakeVad.onset = 12;
    try {
      const under = fan(1600, -40);
      for (const [name, audio] of [
        ['at once', join(speech(1600), tone(600, -80))],
        [
          'over a fan',
          join(
            fan(1500, -40),
            speech(1600).map((v, i) => v + (under[i] ?? 0)),
            fan(600, -40)
          )
        ]
      ] as const) {
        const { sherpa, made } = fakeSherpa();
        const events: DictationEvent[] = [];
        const engine = new DictationEngine(sherpa, (e) => events.push(e));
        start(engine, 1);
        feed(engine, 1, audio);
        await engine.finish(1);
        expect(made.decoded, name).toHaveLength(1);
        expect(
          events.filter((e) => e.type === 'text'),
          name
        ).toHaveLength(1);
      }
    } finally {
      FakeVad.onset = 1;
    }
  });

  it('ends a stretch of speech that runs on past 20 seconds, so Whisper hears all of it', async () => {
    const { sherpa, made } = fakeSherpa();
    const engine = new DictationEngine(sherpa, () => {});
    start(engine, 1);
    feed(engine, 1, speech(26_000));
    await engine.finish(1);
    // One stretch ended at 20 s, the rest at the finish.
    expect(made.vads[0]!.flushes).toBe(2);
    expect(made.decoded).toHaveLength(2);
    expect(made.decoded[0]! / RATE).toBeCloseTo(20, 0);
  });

  it('says a slow first decode on a tier other than Fast, once, and never on Fast', async () => {
    for (const [tier, decodeMs, slow] of [
      ['best', 2000, true],
      ['best', 1000, false],
      ['fast', 5000, false]
    ] as const) {
      const clock = { t: 0 };
      const { sherpa } = fakeSherpa({ clock, decodeMs });
      const events: DictationEvent[] = [];
      const engine = new DictationEngine(
        sherpa,
        (e) => events.push(e),
        () => clock.t
      );
      start(engine, 7, tier);
      // Two stretches of about 0.9 s and 0.8 s of speech each (the stand-in detector keeps 8 quiet frames after them).
      feed(engine, 7, join(tone(900, -18), tone(300, -70), tone(800, -18), tone(300, -70)));
      await engine.finish(7);
      const notices = events.filter((e) => e.type === 'slow');
      expect(notices, `${tier} at ${decodeMs} ms`).toHaveLength(slow ? 1 : 0);
      if (slow) expect(notices[0]).toMatchObject({ session: 7, tier: 'best', realTimeFactor: expect.any(Number) });
      if (slow) expect((notices[0] as { realTimeFactor: number }).realTimeFactor).toBeGreaterThan(1.5);
    }
  });

  it('discards a finishing session: what it was still decoding is never said', async () => {
    const { sherpa, made } = fakeSherpa();
    const events: DictationEvent[] = [];
    const engine = new DictationEngine(sherpa, (e) => events.push(e));
    start(engine, 1);
    feed(engine, 1, join(tone(500, -70), tone(900, -18)));
    const finishing = engine.finish(1);
    engine.discard(1);
    await finishing;
    expect(made.decoded).toEqual([]);
    expect(events).toEqual([
      { session: 1, type: 'listening' },
      { session: 1, type: 'ended' }
    ]);
  });

  it('discards a session at once: nothing it still held is said, and a new one starts clean', async () => {
    const { sherpa, made } = fakeSherpa();
    const events: DictationEvent[] = [];
    const engine = new DictationEngine(sherpa, (e) => events.push(e));
    start(engine, 1);
    feed(engine, 1, join(tone(900, -18), tone(300, -70)));
    engine.discard(1);
    start(engine, 2);
    feed(engine, 1, tone(900, -18));
    await engine.finish(2);
    expect(events.filter((e) => e.session === 1)).toEqual([
      { session: 1, type: 'listening' },
      { session: 1, type: 'ended' }
    ]);
    expect(events.filter((e) => e.session === 2)).toEqual([
      { session: 2, type: 'listening' },
      { session: 2, type: 'ended' }
    ]);
    // The same model stayed loaded for the second session.
    expect(made.recognizers).toHaveLength(1);
    expect(made.vads).toHaveLength(1);
  });

  it('loads the model again only for another tier or language', () => {
    const { sherpa, made } = fakeSherpa();
    const engine = new DictationEngine(sherpa, () => {});
    start(engine, 1, 'balanced', '');
    engine.discard(1);
    start(engine, 2, 'balanced', '');
    engine.discard(2);
    start(engine, 3, 'balanced', 'fr');
    expect(made.recognizers).toHaveLength(2);
    // Another tier's files, in the same language.
    engine.discard(3);
    engine.start({ session: 4, tier: 'best', language: 'fr', paths: { ...PATHS, encoder: '/b/enc', decoder: '/b/dec' }, threads: 2 });
    expect(made.recognizers).toHaveLength(3);
    expect(made.recognizers[2]).toMatchObject({ modelConfig: { whisper: { encoder: '/b/enc', decoder: '/b/dec', language: 'fr' } } });
  });

  it('ends a session it cannot load the model for, saying why', () => {
    const sherpa: SherpaLike = {
      Vad: class {} as unknown as SherpaLike['Vad'],
      OfflineRecognizer: class {
        constructor() {
          throw new Error('bad model');
        }
      } as unknown as SherpaLike['OfflineRecognizer']
    };
    const events: DictationEvent[] = [];
    start(new DictationEngine(sherpa, (e) => events.push(e)), 4);
    expect(events).toEqual([{ session: 4, type: 'ended', error: expect.stringMatching(/couldn’t be loaded: bad model/) }]);
  });
});
