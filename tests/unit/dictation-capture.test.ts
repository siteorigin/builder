// The editor's side of a dictation (#4535): the audio worklet that brings the microphone to mono 16 kHz in batches,
// the session that opens the microphone only once the main process has reserved a session and lets go of it on every
// ending, and the toast that says a model's download failed wherever the author is, with Retry.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DictationEvent, DictationModelChange, DictationStart } from '@shared/dictation';

// Imported by a path held in a variable: the Node type-check project does not take in the renderer's store or the DOM.
const WORKLET = '../../src/renderer/src/lib/dictation/capture-worklet';
const SESSION = '../../src/renderer/src/lib/dictation/session';
const FAILURES = '../../src/renderer/src/lib/dictation/failures';
type Handlers = { onEvent: (e: DictationEvent) => void; onLevel?: (level: number) => void };
type Started =
  { ok: true; session: { id: number; stop(mode?: 'finish' | 'discard'): Promise<void> } } | { ok: false; reason: string; message: string };
type SessionModule = { startDictation(handlers: Handlers, signal?: AbortSignal): Promise<Started> };
type Constraints = { audio: unknown };

const h = vi.hoisted(() => ({
  start: null as null | (() => Promise<DictationStart>),
  stops: [] as Array<[number, string]>,
  audio: [] as Array<[number, number]>,
  downloads: [] as string[],
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
  toasts: [] as Array<{ id: number; text: string; kind: string; action?: { label: string; run: () => void } }>,
  dismissed: [] as number[],
  /** What the main process kept of downloads that failed before the window started. */
  keptFailures: {} as Record<string, string>
}));

vi.mock('../../src/renderer/src/lib/dictation/capture-worklet.ts?worker&url', () => ({ default: 'capture-worklet.js' }));
vi.mock('../../src/renderer/src/store', () => {
  let ids = 0;
  return {
    api: {
      on: (channel: string, cb: (payload: unknown) => void) => {
        const set = h.listeners.get(channel) ?? new Set();
        h.listeners.set(channel, set);
        set.add(cb);
        return () => set.delete(cb);
      },
      dictation: {
        start: () => h.start!(),
        stop: async (session: number, mode: string) => void h.stops.push([session, mode]),
        audio: (session: number, samples: Float32Array) => void h.audio.push([session, samples.length]),
        download: async (tier: string) => void h.downloads.push(tier),
        status: async () => ({ failed: h.keptFailures })
      }
    },
    toastWithId: (text: string, kind: string, action?: { label: string; run: () => void }) => {
      const id = ++ids;
      h.toasts.push({ id, text, kind, action });
      return id;
    },
    dismissToast: (id: number) => void h.dismissed.push(id)
  };
});

const emit = (channel: string, payload: unknown) => {
  for (const cb of [...(h.listeners.get(channel) ?? [])]) cb(payload);
};
const listening = (channel: string) => h.listeners.get(channel)?.size ?? 0;

/** A microphone, an audio context and a worklet node as the browser gives them, recording what is done with them. */
function fakeAudio(opts: { refuse?: string; hold?: boolean; holdModule?: boolean } = {}) {
  const tracks = [
    {
      stopped: false,
      onended: null as null | (() => void),
      stop() {
        this.stopped = true;
      }
    }
  ];
  const asked: Constraints[] = [];
  let release: (() => void) | null = null;
  type Port = {
    onmessage: ((ev: MessageEvent) => void) | null;
    posted: unknown[];
    closed: boolean;
    postMessage(m: unknown): void;
    close(): void;
  };
  const nodes: Array<{ port: Port; onprocessorerror: null | (() => void); connected: boolean }> = [];
  const contexts: Array<{ rate: number; closed: boolean; modules: string[] }> = [];
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async (c: Constraints) => {
        asked.push(c);
        if (opts.hold) await new Promise<void>((r) => (release = r));
        if (opts.refuse) throw Object.assign(new Error(opts.refuse), { name: opts.refuse });
        return { getTracks: () => tracks };
      }
    }
  });
  vi.stubGlobal(
    'AudioContext',
    class {
      state = { rate: 0, closed: false, modules: [] as string[] };
      audioWorklet = {
        addModule: async (url: string) => {
          if (opts.holdModule) await new Promise<void>((r) => (release = r));
          this.state.modules.push(url);
        }
      };
      constructor(o: { sampleRate: number }) {
        this.state.rate = o.sampleRate;
        contexts.push(this.state);
      }
      createMediaStreamSource() {
        return { connect: (n: { connected: boolean }) => void (n.connected = true) };
      }
      async close() {
        this.state.closed = true;
      }
    }
  );
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      connected = false;
      onprocessorerror: null | (() => void) = null;
      port: Port = {
        onmessage: null,
        posted: [],
        closed: false,
        postMessage(m: unknown) {
          this.posted.push(m);
        },
        close() {
          this.closed = true;
        }
      };
      constructor() {
        nodes.push(this);
      }
    }
  );
  return { tracks, asked, nodes, contexts, release: () => release?.() };
}

/** Let the session hand the engine's held events to its caller. */
const settle = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  h.start = async () => ({ ok: true, session: 7 });
  h.stops = [];
  h.audio = [];
  h.downloads = [];
  h.listeners.clear();
  h.toasts = [];
  h.dismissed = [];
  h.keptFailures = {};
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a dictation’s audio on the audio thread', () => {
  async function worklet(rate: number) {
    let Processor: (new () => { process(i: Float32Array[][]): boolean; port: { onmessage: ((ev: unknown) => void) | null } }) | null = null;
    const posted: Array<{ samples: Float32Array; level: number; last: boolean }> = [];
    vi.stubGlobal('sampleRate', rate);
    vi.stubGlobal(
      'AudioWorkletProcessor',
      class {
        port = { onmessage: null, postMessage: (m: { samples: Float32Array; level: number; last: boolean }) => void posted.push(m) };
      }
    );
    vi.stubGlobal('registerProcessor', (name: string, p: typeof Processor) => {
      expect(name).toBe('dictation-capture');
      Processor = p;
    });
    vi.resetModules();
    await import(/* @vite-ignore */ WORKLET);
    return { node: new Processor!(), posted };
  }
  const quantum = (value: number, channels = 1) => Array.from({ length: channels }, () => new Float32Array(128).fill(value));

  it('keeps 16 kHz as it is, mono, posting 2,048 samples at a time with their level, and the rest when stopped', async () => {
    const { node, posted } = await worklet(16_000);
    for (let i = 0; i < 20; i++) node.process([quantum(0.5)]);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.samples).toHaveLength(2048);
    expect(posted[0]!.samples.every((v) => v === 0.5)).toBe(true);
    expect(posted[0]!.level).toBeCloseTo(0.5);
    expect(posted[0]!.last).toBe(false);
    node.port.onmessage!({ data: 'flush' });
    expect(posted[1]!.samples).toHaveLength(20 * 128 - 2048);
    expect(posted[1]!.last).toBe(true);
  });

  it('brings 48 kHz stereo to 16 kHz mono, a third of the samples, averaging each three and both channels', async () => {
    const { node, posted } = await worklet(48_000);
    // Left 0.6, right 0.2: mono 0.4.
    for (let i = 0; i < 48; i++) node.process([[new Float32Array(128).fill(0.6), new Float32Array(128).fill(0.2)]]);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.samples).toHaveLength(2048);
    expect(posted[0]!.samples[100]).toBeCloseTo(0.4);
    node.port.onmessage!({ data: 'flush' });
    expect(posted[0]!.samples.length + posted[1]!.samples.length).toBe((48 * 128) / 3);
  });

  it('brings 44.1 kHz to 16 kHz too, within a sample a second', async () => {
    const { node, posted } = await worklet(44_100);
    const quanta = 345; // A second of 44.1 kHz audio, in Web Audio's 128-sample quanta.
    for (let i = 0; i < quanta; i++) node.process([quantum(0.1)]);
    node.port.onmessage!({ data: 'flush' });
    const total = posted.reduce((n, p) => n + p.samples.length, 0);
    expect(Math.abs(total - (quanta * 128 * 16_000) / 44_100)).toBeLessThanOrEqual(1);
  });

  it('passes a quantum with no input', async () => {
    const { node, posted } = await worklet(16_000);
    expect(node.process([[]])).toBe(true);
    expect(node.process([])).toBe(true);
    expect(posted).toEqual([]);
  });
});

describe('a dictation from the editor', () => {
  const load = async () => {
    vi.resetModules();
    return (await import(/* @vite-ignore */ SESSION)) as SessionModule;
  };
  const batch = (port: { onmessage: ((ev: MessageEvent) => void) | null }, data: { samples: Float32Array; level: number; last: boolean }) =>
    port.onmessage!({ data } as MessageEvent);

  it('opens the microphone alone once the main process has a session, sends its audio, and lets it go when finished', async () => {
    const audio = fakeAudio();
    const { startDictation } = await load();
    const events: DictationEvent[] = [];
    const levels: number[] = [];
    // The engine says it is listening at once, before the microphone is connected.
    h.start = async () => {
      queueMicrotask(() => emit('dictation:event', { session: 7, type: 'listening' }));
      return { ok: true, session: 7 };
    };
    const r = await startDictation({ onEvent: (e) => events.push(e), onLevel: (l) => levels.push(l) });
    if (!r.ok) throw new Error('not started');
    expect(r.session.id).toBe(7);
    expect(audio.asked).toEqual([{ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }]);
    expect(audio.contexts).toEqual([{ rate: 16_000, closed: false, modules: ['capture-worklet.js'] }]);
    expect(audio.nodes[0]!.connected).toBe(true);
    // Heard only once the caller holds the session.
    expect(events).toEqual([]);
    await settle();
    expect(events).toEqual([{ session: 7, type: 'listening' }]);
    const port = audio.nodes[0]!.port;
    batch(port, { samples: Float32Array.of(0.1, 0.2), level: 0.2, last: false });
    expect(h.audio).toEqual([[7, 2]]);
    expect(levels).toEqual([0.2]);
    emit('dictation:event', { session: 8, type: 'text', text: 'not ours' });
    emit('dictation:event', { session: 7, type: 'text', text: 'hello there' });
    // Stop sends what the worklet holds first, then finishes the session.
    const stopping = r.session.stop();
    expect(port.posted).toEqual(['flush']);
    expect(h.stops).toEqual([]);
    batch(port, { samples: new Float32Array(300), level: 0, last: true });
    await stopping;
    expect(h.audio).toEqual([
      [7, 2],
      [7, 300]
    ]);
    expect(h.stops).toEqual([[7, 'finish']]);
    expect(audio.tracks[0]!.stopped).toBe(true);
    emit('dictation:event', { session: 7, type: 'text', text: 'the last words' });
    emit('dictation:event', { session: 7, type: 'ended' });
    emit('dictation:event', { session: 7, type: 'text', text: 'after the end' });
    expect(events.map((e) => (e.type === 'text' ? e.text : e.type))).toEqual(['listening', 'hello there', 'the last words', 'ended']);
    expect(audio.contexts[0]!.closed).toBe(true);
    expect(port.closed).toBe(true);
    expect(listening('dictation:event')).toBe(0);
  });

  it('never asks for the microphone when the main process refuses, or its answer fails, and says why', async () => {
    const audio = fakeAudio();
    h.start = async () => ({ ok: false, reason: 'model', message: 'The Balanced dictation model isn’t downloaded yet.' });
    const { startDictation } = await load();
    expect(await startDictation({ onEvent: () => {} })).toEqual({
      ok: false,
      reason: 'model',
      message: expect.stringMatching(/isn’t downloaded/)
    });
    h.start = async () => {
      throw new Error('IPC gone');
    };
    expect(await startDictation({ onEvent: () => {} })).toEqual({
      ok: false,
      reason: 'engine',
      message: expect.stringMatching(/IPC gone/)
    });
    expect(audio.asked).toEqual([]);
    expect(listening('dictation:event')).toBe(0);
  });

  it('gives back the session when the microphone can’t be opened, saying why in words', async () => {
    fakeAudio({ refuse: 'NotFoundError' });
    const { startDictation } = await load();
    const events: DictationEvent[] = [];
    expect(await startDictation({ onEvent: (e) => events.push(e) })).toEqual({
      ok: false,
      reason: 'microphone',
      message: expect.stringMatching(/^No microphone was found/)
    });
    expect(h.stops).toEqual([[7, 'discard']]);
    expect(events).toEqual([]);
    expect(listening('dictation:event')).toBe(0);
  });

  it('answers with the engine’s reason when it ends the session while the microphone opens, letting the microphone go', async () => {
    for (const held of ['hold', 'holdModule'] as const) {
      h.stops = [];
      const audio = fakeAudio({ [held]: true });
      const { startDictation } = await load();
      const events: DictationEvent[] = [];
      const starting = startDictation({ onEvent: (e) => events.push(e) });
      await vi.waitFor(() => expect(audio.asked).toHaveLength(1));
      if (held === 'holdModule') await vi.waitFor(() => expect(audio.contexts).toHaveLength(1));
      emit('dictation:event', { session: 7, type: 'ended', error: 'Dictation stopped unexpectedly. Try again.' });
      audio.release();
      expect(await starting, held).toEqual({ ok: false, reason: 'engine', message: 'Dictation stopped unexpectedly. Try again.' });
      expect(audio.tracks[0]!.stopped, held).toBe(true);
      expect(audio.nodes, held).toEqual([]);
      expect(events, held).toEqual([]);
      expect(h.stops, held).toEqual([]);
      expect(listening('dictation:event'), held).toBe(0);
    }
  });

  it('gives up a start its surface has left: the session goes, and a microphone that opens late is let go', async () => {
    const audio = fakeAudio({ hold: true });
    const { startDictation } = await load();
    const abort = new AbortController();
    const events: DictationEvent[] = [];
    const starting = startDictation({ onEvent: (e) => events.push(e) }, abort.signal);
    await vi.waitFor(() => expect(audio.asked).toHaveLength(1));
    abort.abort();
    expect(h.stops).toEqual([[7, 'discard']]);
    audio.release();
    expect(await starting).toMatchObject({ ok: false, reason: 'stopped' });
    expect(audio.tracks[0]!.stopped).toBe(true);
    expect(events).toEqual([]);
    // Given up before it began: nothing asked of the main process.
    const before = new AbortController();
    before.abort();
    h.start = async () => {
      throw new Error('never asked');
    };
    expect(await startDictation({ onEvent: () => {} }, before.signal)).toMatchObject({ ok: false, reason: 'stopped' });
  });

  it('gives back a session that was reserved after its start was given up', async () => {
    const audio = fakeAudio();
    let answer: (s: DictationStart) => void = () => {};
    h.start = () => new Promise((r) => (answer = r));
    const { startDictation } = await load();
    const abort = new AbortController();
    const starting = startDictation({ onEvent: () => {} }, abort.signal);
    abort.abort();
    answer({ ok: true, session: 9 });
    expect(await starting).toMatchObject({ ok: false, reason: 'stopped' });
    expect(h.stops).toEqual([[9, 'discard']]);
    expect(audio.asked).toEqual([]);
  });

  it('ends at once on discard, a finishing session too, saying so once, and sends nothing more', async () => {
    const audio = fakeAudio();
    const { startDictation } = await load();
    const events: DictationEvent[] = [];
    const r = await startDictation({ onEvent: (e) => events.push(e) });
    if (!r.ok) throw new Error('not started');
    const port = audio.nodes[0]!.port;
    // Stop pressed, then the surface goes before the worklet answers: discard wins.
    const finishing = r.session.stop('finish');
    await r.session.stop('discard');
    await finishing;
    await r.session.stop('finish');
    expect(h.stops).toEqual([[7, 'discard']]);
    expect(events).toEqual([{ session: 7, type: 'ended' }]);
    expect(audio.tracks[0]!.stopped).toBe(true);
    expect(audio.contexts[0]!.closed).toBe(true);
    expect(port.closed).toBe(true);
    expect(port.onmessage).toBeNull();
    emit('dictation:event', { session: 7, type: 'ended' });
    expect(h.audio).toEqual([]);
    expect(events).toHaveLength(1);
  });

  it('says nothing more once discarded, of words the engine sent before the caller held the session too', async () => {
    fakeAudio();
    const { startDictation } = await load();
    const say = () => {
      emit('dictation:event', { session: 7, type: 'listening' });
      emit('dictation:event', { session: 7, type: 'text', text: 'one' });
      emit('dictation:event', { session: 7, type: 'text', text: 'two' });
    };
    h.start = async () => {
      queueMicrotask(say);
      return { ok: true, session: 7 };
    };
    // Discarded before what was held is given.
    let events: DictationEvent[] = [];
    let r = await startDictation({ onEvent: (e) => events.push(e) });
    if (!r.ok) throw new Error('not started');
    await r.session.stop('discard');
    await settle();
    expect(events).toEqual([{ session: 7, type: 'ended' }]);
    expect(h.stops).toEqual([[7, 'discard']]);
    // Discarded by the caller from inside the first event given: nothing after its end.
    events = [];
    let session: { stop(mode?: 'finish' | 'discard'): Promise<void> } | null = null;
    r = await startDictation({
      onEvent: (e) => {
        events.push(e);
        if (e.type === 'listening') void session?.stop('discard');
      }
    });
    if (!r.ok) throw new Error('not started');
    session = r.session;
    await settle();
    expect(events).toEqual([
      { session: 7, type: 'listening' },
      { session: 7, type: 'ended' }
    ]);
    expect(h.stops).toEqual([
      [7, 'discard'],
      [7, 'discard']
    ]);
  });

  it('answers with the microphone’s reason when it goes away while the audio is set up', async () => {
    const audio = fakeAudio({ holdModule: true });
    const { startDictation } = await load();
    const starting = startDictation({ onEvent: () => {} });
    await vi.waitFor(() => expect(audio.contexts).toHaveLength(1));
    audio.tracks[0]!.onended!();
    audio.release();
    expect(await starting).toEqual({ ok: false, reason: 'microphone', message: expect.stringMatching(/disconnected/) });
    expect(h.stops).toEqual([[7, 'discard']]);
    expect(audio.nodes).toEqual([]);
    expect(audio.contexts[0]!.closed).toBe(true);
  });

  it('ends when the microphone’s audio stops on the audio thread, saying why', async () => {
    const audio = fakeAudio();
    const { startDictation } = await load();
    const events: DictationEvent[] = [];
    const r = await startDictation({ onEvent: (e) => events.push(e) });
    if (!r.ok) throw new Error('not started');
    audio.nodes[0]!.onprocessorerror!();
    expect(events).toEqual([{ session: 7, type: 'ended', error: expect.stringMatching(/audio stopped/) }]);
    expect(h.stops).toEqual([[7, 'discard']]);
    expect(audio.tracks[0]!.stopped).toBe(true);
    expect(audio.nodes[0]!.port.closed).toBe(true);
    expect(audio.contexts[0]!.closed).toBe(true);
  });

  it('ends when the microphone goes away, saying why, and gives the session back', async () => {
    const audio = fakeAudio();
    const { startDictation } = await load();
    const events: DictationEvent[] = [];
    const r = await startDictation({ onEvent: (e) => events.push(e) });
    if (!r.ok) throw new Error('not started');
    emit('dictation:event', { session: 7, type: 'listening' });
    audio.tracks[0]!.onended!();
    expect(events).toEqual([
      { session: 7, type: 'listening' },
      { session: 7, type: 'ended', error: expect.stringMatching(/microphone was disconnected/) }
    ]);
    expect(h.stops).toEqual([[7, 'discard']]);
    expect(listening('dictation:event')).toBe(0);
  });
});

describe('a dictation model’s failed download', () => {
  it('is said in a toast that stays, with Retry, and goes once that model downloads again', async () => {
    vi.resetModules();
    const { followDictationFailures } = (await import(/* @vite-ignore */ FAILURES)) as { followDictationFailures(): () => void };
    const off = followDictationFailures();
    const change = (c: DictationModelChange) => emit('dictation:models', c);
    change({ tier: 'best', status: { state: 'downloading', received: 10, total: 100 } });
    expect(h.toasts).toEqual([]);
    change({ tier: 'best', status: { state: 'paused', received: 10, total: 100 }, failed: 'This computer is out of disk space.' });
    expect(h.toasts).toEqual([
      {
        id: expect.any(Number),
        text: 'The Best dictation model couldn’t be downloaded. This computer is out of disk space.',
        kind: 'error',
        action: { label: 'Retry', run: expect.any(Function) }
      }
    ]);
    // A paused change (Cancel's) leaves it; another tier's says its own.
    change({ tier: 'best', status: { state: 'paused', received: 10, total: 100 } });
    change({ tier: 'fast', status: { state: 'paused', received: 1, total: 9 }, failed: 'The server answered 503.' });
    expect(h.dismissed).toEqual([]);
    h.toasts[0]!.action!.run();
    expect(h.downloads).toEqual(['best']);
    change({ tier: 'best', status: { state: 'downloading', received: 11, total: 100 } });
    expect(h.dismissed).toEqual([h.toasts[0]!.id]);
    // Failing again replaces the fast one's toast, not stacking a second.
    change({ tier: 'fast', status: { state: 'paused', received: 1, total: 9 }, failed: 'The server answered 503.' });
    expect(h.dismissed).toEqual([h.toasts[0]!.id, h.toasts[1]!.id]);
    off();
    expect(listening('dictation:models')).toBe(0);
  });

  it('says a failure the main process kept while no window was open, once, whatever another model says first', async () => {
    h.keptFailures = { balanced: 'The server answered 503.' };
    vi.resetModules();
    const { followDictationFailures } = (await import(/* @vite-ignore */ FAILURES)) as { followDictationFailures(): () => void };
    const off = followDictationFailures();
    // Another model's progress, heard before the status answers: it says nothing of Balanced.
    emit('dictation:models', { tier: 'fast', status: { state: 'downloading', received: 1, total: 9 } });
    await vi.waitFor(() => expect(h.toasts).toHaveLength(1));
    expect(h.toasts[0]).toMatchObject({
      text: 'The Balanced dictation model couldn’t be downloaded. The server answered 503.',
      kind: 'error'
    });
    h.toasts[0]!.action!.run();
    expect(h.downloads).toEqual(['balanced']);
    emit('dictation:models', { tier: 'balanced', status: { state: 'downloading', received: 1, total: 9 } });
    expect(h.dismissed).toEqual([h.toasts[0]!.id]);
    off();
  });

  it('takes a failure’s toast away once that model is ready or removed', async () => {
    vi.resetModules();
    const { followDictationFailures } = (await import(/* @vite-ignore */ FAILURES)) as { followDictationFailures(): () => void };
    const off = followDictationFailures();
    for (const after of [{ state: 'ready' }, { state: 'none' }] as const) {
      h.toasts = [];
      h.dismissed = [];
      emit('dictation:models', { tier: 'best', status: { state: 'paused', received: 1, total: 9 }, failed: 'The server answered 503.' });
      expect(h.toasts).toHaveLength(1);
      emit('dictation:models', { tier: 'best', status: after });
      expect(h.dismissed, after.state).toEqual([h.toasts[0]!.id]);
    }
    off();
  });
});
