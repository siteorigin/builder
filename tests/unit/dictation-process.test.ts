// The dictation engine's process (#4535, main/dictation/process.ts): started when first needed, ended after two
// minutes with nothing to do, one session at a time, the microphone granted only while one listens, and a crash or a
// late answer never leaving a session hanging.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DictationService, type DictationWorker } from '../../src/main/dictation/process';
import type { EngineReply, EngineRequest } from '../../src/main/dictation/engine';
import { DICTATION_IDLE_MS, type DictationEvent } from '@shared/dictation';

class FakeWorker implements DictationWorker {
  sent: EngineRequest[] = [];
  alive = true;
  private listeners: Record<string, Array<(arg: never) => void>> = {};
  postMessage(m: EngineRequest) {
    this.sent.push(m);
  }
  on(event: string, cb: (arg: never) => void) {
    (this.listeners[event] ??= []).push(cb);
    return this;
  }
  reply(m: EngineReply) {
    for (const cb of this.listeners.message ?? []) (cb as (m: EngineReply) => void)(m);
  }
  exit(code = 0) {
    this.alive = false;
    for (const cb of this.listeners.exit ?? []) (cb as (c: number) => void)(code);
  }
  kill() {
    if (!this.alive) return false;
    queueMicrotask(() => this.exit(0));
    return true;
  }
}

const PATHS = { encoder: 'e', decoder: 'd', tokens: 't', vad: 'v' };
let workers: FakeWorker[];
let events: DictationEvent[];
let autoReady: boolean;

function service() {
  return new DictationService({
    spawn: () => {
      const w = new FakeWorker();
      workers.push(w);
      if (autoReady) queueMicrotask(() => w.reply({ type: 'ready' }));
      return w;
    },
    emit: (e) => events.push(e),
    threads: 2,
    readyMs: 5000
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  workers = [];
  events = [];
  autoReady = true;
});
afterEach(() => vi.useRealTimers());

describe('the engine’s process', () => {
  it('starts for the first session, takes its audio, and is ended after two idle minutes, not before', async () => {
    const s = service();
    expect(s.loaded()).toBe(false);
    const r = await s.start({ tier: 'balanced', language: 'en', paths: PATHS });
    expect(r).toEqual({ ok: true, session: 1 });
    const w = workers[0]!;
    expect(w.sent[0]).toEqual({ type: 'start', session: 1, tier: 'balanced', language: 'en', paths: PATHS, threads: 2, previews: false });
    expect(s.capturing()).toBe(true);
    s.audio(1, new Float32Array(1600));
    s.audio(2, new Float32Array(1600));
    s.audio(1, new Float32Array(16_000 * 3));
    s.audio(1, [1, 2, 3]);
    expect(w.sent.filter((m) => m.type === 'audio')).toHaveLength(1);
    s.stop(1, 'finish');
    expect(s.capturing()).toBe(false);
    expect(w.sent.at(-1)).toEqual({ type: 'finish', session: 1 });
    // Still decoding what was said: no idle clock yet.
    await vi.advanceTimersByTimeAsync(DICTATION_IDLE_MS * 2);
    expect(s.loaded()).toBe(true);
    w.reply({ type: 'event', event: { session: 1, type: 'ended' } });
    expect(events.at(-1)).toEqual({ session: 1, type: 'ended' });
    await vi.advanceTimersByTimeAsync(DICTATION_IDLE_MS - 1000);
    expect(s.loaded()).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.loaded()).toBe(false);
    expect(w.alive).toBe(false);
    // The next session starts another.
    expect(await s.start({ tier: 'fast', language: '', paths: PATHS, previews: true })).toEqual({ ok: true, session: 2 });
    // The chat's composer asks for previews of what is being said (#4536): the engine is told.
    expect(workers.at(-1)!.sent.findLast((m) => m.type === 'start')).toMatchObject({ session: 2, previews: true });
    expect(workers).toHaveLength(2);
  });

  it('keeps the process while sessions follow one another within the idle time', async () => {
    const s = service();
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    s.stop(1, 'discard');
    await vi.advanceTimersByTimeAsync(DICTATION_IDLE_MS - 1000);
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    await vi.advanceTimersByTimeAsync(DICTATION_IDLE_MS * 2);
    expect(s.loaded()).toBe(true);
    expect(workers).toHaveLength(1);
  });

  it('grants the microphone only to the session listening now: a second start ends the first', async () => {
    const s = service();
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    expect(workers[0]!.sent.map((m) => m.type)).toEqual(['start', 'discard', 'start']);
    s.stop(1, 'finish');
    expect(s.capturing()).toBe(true);
    s.stop(2, 'discard');
    expect(s.capturing()).toBe(false);
  });

  it('answers a start stopped while the engine loaded with no session, and never starts it', async () => {
    autoReady = false;
    const s = service();
    const starting = s.start({ tier: 'fast', language: '', paths: PATHS });
    expect(s.capturing()).toBe(true);
    s.stop(1, 'discard');
    expect(s.capturing()).toBe(false);
    workers[0]!.reply({ type: 'ready' });
    expect(await starting).toEqual({ ok: false, message: 'Dictation was stopped.' });
    expect(workers[0]!.sent.filter((m) => m.type === 'start')).toEqual([]);
  });

  it('ends a session whose process crashes, saying so, and starts afresh next time', async () => {
    const s = service();
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    workers[0]!.exit(1);
    expect(events.at(-1)).toEqual({ session: 1, type: 'ended', error: expect.stringMatching(/stopped unexpectedly/) });
    expect(s.capturing()).toBe(false);
    expect(s.loaded()).toBe(false);
    expect(await s.start({ tier: 'fast', language: '', paths: PATHS })).toMatchObject({ ok: true });
    expect(workers).toHaveLength(2);
  });

  it('says once and for all when the engine cannot run on this computer', async () => {
    autoReady = false;
    const s = service();
    const check = s.check();
    workers[0]!.reply({ type: 'failed', message: 'libonnxruntime missing' });
    expect(await check).toEqual({ ok: false, message: expect.stringMatching(/can’t run on this computer: libonnxruntime missing/) });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loaded()).toBe(false);
    expect(await s.start({ tier: 'fast', language: '', paths: PATHS })).toMatchObject({ ok: false });
    expect(workers).toHaveLength(1);
    expect(s.capturing()).toBe(false);
  });

  it('gives up on a process that never says it is ready', async () => {
    autoReady = false;
    const s = service();
    const starting = s.start({ tier: 'fast', language: '', paths: PATHS });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await starting).toEqual({ ok: false, message: expect.stringMatching(/took too long/) });
    expect(workers[0]!.alive).toBe(false);
  });

  it('a check alone leaves the process to the idle time', async () => {
    const s = service();
    expect(await s.check()).toEqual({ ok: true });
    expect(s.loaded()).toBe(true);
    await vi.advanceTimersByTimeAsync(DICTATION_IDLE_MS);
    expect(s.loaded()).toBe(false);
  });

  it('unloads before a tier’s files go only when that tier is loaded, ending its session, and waits for the exit', async () => {
    const s = service();
    await s.start({ tier: 'best', language: '', paths: PATHS });
    await s.unload('fast');
    expect(s.loaded()).toBe(true);
    await s.unload('best');
    expect(s.loaded()).toBe(false);
    expect(workers[0]!.alive).toBe(false);
    expect(events.at(-1)).toEqual({ session: 1, type: 'ended' });
    expect(s.capturing()).toBe(false);
  });

  it('says a replaced session’s end at once, once, and nothing its process says of it afterwards', async () => {
    const s = service();
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    expect(events).toEqual([{ session: 1, type: 'ended' }]);
    expect(workers[0]!.sent.map((m) => [m.type, 'session' in m ? m.session : null])).toEqual([
      ['start', 1],
      ['discard', 1],
      ['start', 2]
    ]);
    // The engine's own word on the first comes late: dropped. Its process then dies: only the second hears it.
    workers[0]!.reply({ type: 'event', event: { session: 1, type: 'text', text: 'late' } });
    workers[0]!.reply({ type: 'event', event: { session: 1, type: 'ended' } });
    workers[0]!.exit(1);
    expect(events).toEqual([
      { session: 1, type: 'ended' },
      { session: 2, type: 'ended', error: expect.stringMatching(/stopped unexpectedly/) }
    ]);
  });

  it('ends every session when the editor goes: one listening, one finishing, and one still starting', async () => {
    const s = service();
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    s.stop(1, 'finish');
    // A start replaces the finishing one, which ends at once.
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    s.release();
    expect(s.capturing()).toBe(false);
    expect(events).toEqual([
      { session: 1, type: 'ended' },
      { session: 2, type: 'ended' }
    ]);
    workers[0]!.reply({ type: 'event', event: { session: 2, type: 'ended' } });
    expect(events).toHaveLength(2);
    // The process is left to its idle time.
    await vi.advanceTimersByTimeAsync(DICTATION_IDLE_MS);
    expect(s.loaded()).toBe(false);

    autoReady = false;
    const starting = s.start({ tier: 'fast', language: '', paths: PATHS });
    expect(s.capturing()).toBe(true);
    s.release();
    expect(s.capturing()).toBe(false);
    workers[1]!.reply({ type: 'ready' });
    expect(await starting).toEqual({ ok: false, message: 'Dictation was stopped.' });
    expect(workers[1]!.sent.filter((m) => m.type === 'start')).toEqual([]);
  });

  it('ends a finishing session too when the editor goes, and lets a removed tier’s process go', async () => {
    const s = service();
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    s.stop(1, 'finish');
    s.release();
    expect(events).toEqual([{ session: 1, type: 'ended' }]);
    expect(workers[0]!.sent.map((m) => m.type)).toEqual(['start', 'finish', 'discard']);
    // Another tier's removal leaves the process; this tier's ends it.
    await s.releaseTier('best');
    expect(s.loaded()).toBe(true);
    await s.releaseTier('fast');
    expect(s.loaded()).toBe(false);
  });

  it('ends a dictation still starting with a tier’s files before they are removed', async () => {
    autoReady = false;
    const s = service();
    const starting = s.start({ tier: 'best', language: '', paths: PATHS });
    const releasing = s.releaseTier('best');
    expect(s.capturing()).toBe(false);
    workers[0]!.reply({ type: 'ready' });
    await releasing;
    expect(await starting).toEqual({ ok: false, message: 'Dictation was stopped.' });
    expect(workers[0]!.sent).toEqual([]);
    // Another tier's start is left alone.
    autoReady = true;
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    await s.releaseTier('best');
    expect(s.capturing()).toBe(true);
  });

  it('gives the microphone back when its process can’t even be started', async () => {
    const s = new DictationService({
      spawn: () => {
        throw new Error('spawn EACCES');
      },
      emit: (e) => events.push(e),
      threads: 1
    });
    expect(await s.start({ tier: 'fast', language: '', paths: PATHS })).toEqual({
      ok: false,
      message: expect.stringMatching(/spawn EACCES/)
    });
    expect(s.capturing()).toBe(false);
    expect(await s.check()).toEqual({ ok: false, message: expect.stringMatching(/spawn EACCES/) });
  });

  it('says a session’s end once when its process reports an error and then exits', async () => {
    const s = service();
    await s.start({ tier: 'fast', language: '', paths: PATHS });
    const w = workers[0]!;
    (w as unknown as { listeners: Record<string, Array<() => void>> }).listeners.error!.forEach((cb) => cb());
    // Said on the error, before the exit comes.
    expect(events).toEqual([{ session: 1, type: 'ended', error: expect.stringMatching(/stopped unexpectedly/) }]);
    w.exit(1);
    expect(events).toEqual([{ session: 1, type: 'ended', error: expect.stringMatching(/stopped unexpectedly/) }]);
  });

  it('drops events of a process it has replaced', async () => {
    const s = service();
    await s.start({ tier: 'best', language: '', paths: PATHS });
    const old = workers[0]!;
    await s.unload();
    const before = events.length;
    old.reply({ type: 'event', event: { session: 1, type: 'text', text: 'late' } });
    expect(events).toHaveLength(before);
  });
});
