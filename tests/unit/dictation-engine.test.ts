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
    // A short "yes": 256 ms (8 frames) is enough, 224 ms is not.
    expect(speechGate(tone(300, -20), -55).pass).toBe(true);
    expect(speechGate(tone(256, -20), -55).pass).toBe(true);
    expect(speechGate(tone(224, -20), -55).pass).toBe(false);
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
    // Runs of three are clicks too; one run of four among them is a syllable.
    const threes = (n: number) => Array.from({ length: n }, () => join(frame(-20), frame(-20), frame(-20), frame(-70)));
    expect(speechGate(join(...threes(4)), -55).pass).toBe(false);
    expect(speechGate(join(...threes(3), frame(-20), frame(-20), frame(-20), frame(-20)), -55).pass).toBe(true);
  });

  it('measures the room as the quietest tenth of what it heard last, speech included, starting from a quiet room', () => {
    const floor = new NoiseFloor(30);
    expect(floor.db).toBe(-55);
    // Speech with its pauses: the pauses are the room. One click of silence quieter still is not.
    for (let i = 0; i < 30; i++) floor.add(i === 0 ? -90 : i % 10 < 3 ? -60 : -20);
    expect(floor.db).toBe(-60);
    // The tenth, not the quietest nor the fifth: 30 levels a decibel apart.
    const spread = new NoiseFloor(30);
    for (let i = 0; i < 30; i++) spread.add(-100 + i);
    expect(spread.db).toBe(-98);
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
      'Keep the video (no music on mobile).',
      'Add a link to Amara.org in the footer.',
      'Subtitles by default should be on.',
      'Put (human resources) in the menu.',
      'Add a (background) image.',
      'Show *all* products.',
      'Add a sign that says (no talking).',
      'Add the label (door 2 opens).'
    ])
      expect(cleanTranscript(said, 2000, 3000), said).toBe(said);
    for (const [caption, left] of [
      ['(soft music playing) Make the hero bigger.', 'Make the hero bigger.'],
      ['♫ ♬ Make it blue. ♪', 'Make it blue.'],
      ['(dog barking)', ''],
      ['(speaking foreign language)', ''],
      ['*clears throat* Add a button.', '*clears throat* Add a button.']
    ])
      expect(cleanTranscript(caption, 2000, 3000), caption).toBe(left);
    expect(cleanTranscript('[Music] Make it blue.', 1200, 1500)).toBe('Make it blue.');
  });

  it('believes a stock phrase only over enough real speech', () => {
    expect(cleanTranscript('Thank you.', 300, 900)).toBe('');
    expect(cleanTranscript('Thank you.', 383, 900)).toBe('');
    expect(cleanTranscript('Thank you.', 384, 900)).toBe('Thank you.');
    expect(cleanTranscript('Goodbye.', 300, 900)).toBe('');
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
  /** Each finished stretch, and where it started among every sample heard (as sherpa-onnx counts them). */
  segments: Array<{ samples: Float32Array; start: number }> = [];
  private current: number[] = [];
  private seen = 0;
  private begin = 0;
  private frames = 0;
  private quiet = 0;
  resets = 0;
  flushes = 0;
  acceptWaveform(samples: Float32Array) {
    const loud = frameLevel(samples).db > -35;
    if (!this.current.length) this.begin = this.seen;
    this.seen += samples.length;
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
    return this.segments[0]!;
  };
  pop = () => void this.segments.shift();
  private end() {
    if (this.current.length) this.segments.push({ samples: Float32Array.from(this.current), start: this.begin });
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

function fakeSherpa(
  opts: {
    text?: (samples: Float32Array) => string;
    decodeMs?: number | ((samples: Float32Array) => number);
    clock?: { t: number };
    /** Holds a decode until it settles. */
    hold?: (samples: Float32Array) => Promise<void> | undefined;
  } = {}
) {
  const made = { recognizers: [] as object[], vads: [] as FakeVad[], decoded: [] as number[], running: 0, mostAtOnce: 0 };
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
        made.mostAtOnce = Math.max(made.mostAtOnce, ++made.running);
        try {
          await opts.hold?.(stream.samples);
          const ms = typeof opts.decodeMs === 'function' ? opts.decodeMs(stream.samples) : (opts.decodeMs ?? 0);
          if (opts.clock) opts.clock.t += ms;
          return { text: opts.text?.(stream.samples) ?? 'Make the heading bigger.', ys_log_probs: [] };
        } finally {
          made.running--;
        }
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

  it('ends a stretch of speech that runs on past 20 seconds, decoding it with what carries straight on, so nothing is lost', async () => {
    const S = RATE;
    // 23 s: split at 20 s, and the 3 s after it are decoded with it, as one, ending where the speech did.
    {
      const { sherpa, made } = fakeSherpa();
      const engine = new DictationEngine(sherpa, () => {});
      start(engine, 1);
      const talk = speech(23_000);
      feed(engine, 1, join(talk, tone(600, -80)));
      await engine.finish(1);
      expect(made.vads[0]!.flushes).toBe(2);
      expect(made.decoded).toHaveLength(1);
      expect(made.decoded[0]!).toBeGreaterThanOrEqual(talk.length - 0.12 * S);
      expect(made.decoded[0]!).toBeLessThanOrEqual(talk.length + 0.3 * S);
    }
    // 45 s: split at 20 s and 40 s; the first 20 s alone (with the next 20 they would not fit), the rest with the last 5.
    {
      const { sherpa, made } = fakeSherpa();
      const engine = new DictationEngine(sherpa, () => {});
      start(engine, 1);
      const talk = speech(45_000);
      feed(engine, 1, talk);
      await engine.finish(1);
      expect(made.decoded).toHaveLength(2);
      expect(made.decoded[0]).toBe(625 * 512);
      expect(made.decoded[0]! + made.decoded[1]!).toBe(talk.length);
    }
  });

  it('decodes a split stretch alone, without waiting, once what carries on from it can no longer fit beside it', async () => {
    const { sherpa, made } = fakeSherpa();
    const engine = new DictationEngine(sherpa, () => {});
    start(engine, 1);
    // 8.6 s more after the split at 20 s: past 27 s together, so the first 20 s goes as soon as that is sure.
    feed(engine, 1, speech(28_500));
    await new Promise((r) => setTimeout(r, 0));
    expect(made.decoded).toEqual([625 * 512]);
    await engine.finish(1);
    expect(made.decoded).toHaveLength(2);
  });

  it('decodes a split stretch apart from speech that starts after a pause, however short', async () => {
    const { sherpa, made } = fakeSherpa();
    const engine = new DictationEngine(sherpa, () => {});
    start(engine, 1);
    // Speech pausing as it is split at 20 s, for 160 ms (5 frames), then more.
    feed(engine, 1, join(speech(20_000), tone(40, -80), speech(1000), tone(600, -80)));
    await engine.finish(1);
    expect(made.decoded[0]).toBe(625 * 512);
    expect(made.decoded).toHaveLength(2);
  });

  it('decodes a split stretch and what carried on from it each alone when Whisper’s words for the two together are refused', async () => {
    // Whisper loops on the two together (as it can): each part's words are kept instead.
    const { sherpa, made } = fakeSherpa({ text: (samples) => (samples.length > 20.5 * RATE ? 'okay okay okay okay okay' : 'Part.') });
    const events: DictationEvent[] = [];
    const engine = new DictationEngine(sherpa, (e) => events.push(e));
    start(engine, 1);
    feed(engine, 1, join(speech(23_000), tone(600, -80)));
    await engine.finish(1);
    expect(made.decoded).toHaveLength(3);
    expect(made.decoded[1]).toBe(625 * 512);
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text)).toEqual(['Part.', 'Part.']);
  });

  it('decodes a split stretch alone, without waiting for Stop, once the pause after it is too long to carry on from', async () => {
    const { sherpa, made } = fakeSherpa();
    const engine = new DictationEngine(sherpa, () => {});
    start(engine, 1);
    // Speech that pauses just as it is split at 20 s.
    feed(engine, 1, join(speech(20_000), tone(1500, -80)));
    await new Promise((r) => setTimeout(r, 0));
    expect(made.decoded).toEqual([625 * 512]);
    feed(engine, 1, join(speech(1000), tone(600, -80)));
    await engine.finish(1);
    expect(made.decoded).toHaveLength(2);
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
    // The same files with more threads, or other tokens.
    engine.discard(4);
    engine.start({ session: 5, tier: 'best', language: 'fr', paths: { ...PATHS, encoder: '/b/enc', decoder: '/b/dec' }, threads: 3 });
    expect(made.recognizers).toHaveLength(4);
    engine.discard(5);
    engine.start({
      session: 6,
      tier: 'best',
      language: 'fr',
      paths: { ...PATHS, encoder: '/b/enc', decoder: '/b/dec', tokens: '/b/tok' },
      threads: 3
    });
    expect(made.recognizers).toHaveLength(5);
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

describe('previews of the stretch being spoken (#4536)', () => {
  const previewing = (engine: DictationEngine, session: number) =>
    engine.start({ session, tier: 'balanced', language: '', paths: PATHS, threads: 2, previews: true });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('says what a long stretch says so far about once a second, then its final words, and nothing of it after', async () => {
    const { sherpa } = fakeSherpa({ text: (samples) => `${Math.round(samples.length / RATE)} s heard.` });
    const events: DictationEvent[] = [];
    const engine = new DictationEngine(sherpa, (e) => events.push(e));
    previewing(engine, 1);
    // Fed a second at a time, as the editor sends it, so each preview is decoded before the next is due.
    const said = join(tone(300, -70), speech(3500), tone(600, -80));
    for (let at = 0; at < said.length; at += RATE) {
      feed(engine, 1, said.slice(at, at + RATE));
      await settle();
    }
    await engine.finish(1);
    const kinds = events.map((e) => e.type);
    const partials = events.filter((e) => e.type === 'partial');
    expect(partials.length).toBeGreaterThanOrEqual(2);
    // Each preview is of the stretch so far, longer each time, and its pre-roll included.
    const seconds = partials.map((e) => Number((e as { text: string }).text.split(' ')[0]));
    expect(seconds).toEqual([...seconds].sort((a, b) => a - b));
    expect(kinds.lastIndexOf('partial')).toBeLessThan(kinds.indexOf('text'));
    expect(events.filter((e) => e.type === 'text')).toHaveLength(1);
    expect(kinds.at(-1)).toBe('ended');
  });

  it('says no previews for a session that did not ask for them', async () => {
    const { sherpa, made } = fakeSherpa();
    const events: DictationEvent[] = [];
    const engine = new DictationEngine(sherpa, (e) => events.push(e));
    start(engine, 1);
    const said = join(speech(3500), tone(600, -80));
    for (let at = 0; at < said.length; at += RATE) {
      feed(engine, 1, said.slice(at, at + RATE));
      await settle();
    }
    await engine.finish(1);
    expect(events.map((e) => e.type)).toEqual(['listening', 'text', 'ended']);
    // Nor decodes any: Whisper hears the stretch once, whole.
    expect(made.decoded).toHaveLength(1);
  });

  it('decodes one thing at a time: the final words wait for a preview under way, which then says nothing', async () => {
    let release: () => void = () => {};
    const first = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    const { sherpa, made } = fakeSherpa({
      text: (samples) => (samples.length < 2 * RATE ? 'Make the' : 'Make the heading bigger.'),
      // The first preview is held until the stretch has ended.
      hold: () => (held ? undefined : ((held = true), first))
    });
    const events: DictationEvent[] = [];
    const engine = new DictationEngine(sherpa, (e) => events.push(e));
    previewing(engine, 1);
    feed(engine, 1, join(speech(2500), tone(600, -80)));
    await settle();
    // The stretch has ended and its final decode is queued behind the preview.
    expect(made.decoded).toHaveLength(1);
    release();
    await engine.finish(1);
    expect(made.mostAtOnce).toBe(1);
    expect(events.filter((e) => e.type === 'partial')).toEqual([]);
    expect(events.filter((e) => e.type === 'text')).toEqual([{ session: 1, type: 'text', text: 'Make the heading bigger.' }]);
  });

  it('takes a preview away when its stretch’s final words are refused', async () => {
    const { sherpa } = fakeSherpa({
      // The stretch whole, with the pause that ends it, is longer than any preview of it.
      text: (samples) => (samples.length <= 2 * RATE ? 'Make the heading' : 'Thanks for watching!')
    });
    const events: DictationEvent[] = [];
    const engine = new DictationEngine(sherpa, (e) => events.push(e));
    previewing(engine, 1);
    const said = join(speech(2000), tone(600, -80));
    for (let at = 0; at < said.length; at += RATE / 2) {
      feed(engine, 1, said.slice(at, at + RATE / 2));
      await settle();
    }
    await engine.finish(1);
    const partials = events.filter((e) => e.type === 'partial').map((e) => (e as { text: string }).text);
    expect(partials[0]).toBe('Make the heading');
    expect(partials.at(-1)).toBe('');
    expect(events.filter((e) => e.type === 'text')).toEqual([]);
  });

  it('stops previews for a session on a computer too slow for them, its final words still said', async () => {
    const clock = { t: 0 };
    const { sherpa, made } = fakeSherpa({ clock, decodeMs: () => 2000 });
    const events: DictationEvent[] = [];
    const engine = new DictationEngine(
      sherpa,
      (e) => events.push(e),
      () => clock.t
    );
    previewing(engine, 1);
    const said = join(speech(5000), tone(600, -80));
    for (let at = 0; at < said.length; at += RATE / 2) {
      feed(engine, 1, said.slice(at, at + RATE / 2));
      await settle();
    }
    await engine.finish(1);
    // One preview, which took too long, then only the final decode.
    expect(made.decoded).toHaveLength(2);
    expect(events.filter((e) => e.type === 'text')).toHaveLength(1);
  });

  it('never decodes two things at once, a discarded session’s decode still running included', async () => {
    let release: () => void = () => {};
    const first = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    const { sherpa, made } = fakeSherpa({ hold: () => (held ? undefined : ((held = true), first)) });
    const events: DictationEvent[] = [];
    const engine = new DictationEngine(sherpa, (e) => events.push(e));
    previewing(engine, 1);
    feed(engine, 1, join(speech(1500), tone(600, -80)));
    await settle();
    // Session 1's decode is still running when it is discarded and session 2 starts and hears a stretch.
    engine.discard(1);
    previewing(engine, 2);
    feed(engine, 2, join(speech(1500), tone(600, -80)));
    const finishing = engine.finish(2);
    await settle();
    expect(made.mostAtOnce).toBe(1);
    release();
    await finishing;
    expect(made.mostAtOnce).toBe(1);
    expect(events.filter((e) => e.session === 1 && e.type !== 'listening' && e.type !== 'ended')).toEqual([]);
    expect(events.filter((e) => e.session === 2 && e.type === 'text')).toHaveLength(1);
  });

  it('stops previews after one that failed slowly', async () => {
    const clock = { t: 0 };
    let decodes = 0;
    const { sherpa, made } = fakeSherpa({ clock, decodeMs: 2000 });
    const failing = sherpa.OfflineRecognizer;
    sherpa.OfflineRecognizer = class extends (failing as unknown as new (c: object) => { decodeAsync(s: unknown): Promise<unknown> }) {
      override async decodeAsync(stream: unknown) {
        const r = await super.decodeAsync(stream);
        if (decodes++ === 0) throw new Error('decode failed');
        return r;
      }
    } as unknown as SherpaLike['OfflineRecognizer'];
    const engine = new DictationEngine(
      sherpa,
      () => {},
      () => clock.t
    );
    previewing(engine, 1);
    const said = join(speech(5000), tone(600, -80));
    for (let at = 0; at < said.length; at += RATE / 2) {
      feed(engine, 1, said.slice(at, at + RATE / 2));
      await settle();
    }
    await engine.finish(1);
    // The failed preview, then only the final decode.
    expect(made.decoded).toHaveLength(2);
  });
});
