/**
 * Dictation's settings (#4535) and the main process's side of a dictation (main/dictation/dictation.ts): the tier and
 * language are kept, a value dictation doesn't have is refused, and a dictation starts only with its model downloaded
 * and the microphone allowed, asking the system once when it has not been asked.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DICTATION_TIER_INFO, DICTATION_LANGUAGES, type DictationModelChange, type MicrophoneAccess } from '@shared/dictation';
import { createDictation } from '../../src/main/dictation/dictation';
import { storedName } from '../../src/main/dictation/models';
import type { DictationWorker } from '../../src/main/dictation/process';
import type { EngineReply, EngineRequest } from '../../src/main/dictation/engine';

const userData = mkdtempSync(join(tmpdir(), 'so-dictation-setting-'));
vi.mock('electron', () => ({ app: { getPath: () => userData, isPackaged: false } }));
afterAll(() => rmSync(userData, { recursive: true, force: true }));

const settingsFile = join(userData, 'settings.json');
async function freshSettings(file: object | null) {
  vi.resetModules();
  if (file) writeFileSync(settingsFile, JSON.stringify(file));
  else rmSync(settingsFile, { force: true });
  return import('../../src/main/settings');
}

const EMPTY = { vocabulary: [], snippets: [] };

describe('dictation’s settings', () => {
  beforeEach(() => rmSync(settingsFile, { force: true }));

  it('are the Balanced model and the language detected, until chosen, and kept across a restart', async () => {
    const { loadSettings, updateSettings } = await freshSettings(null);
    expect((await loadSettings()).settings.dictation).toEqual({ tier: 'balanced', language: '', ...EMPTY });
    expect((await updateSettings({ dictation: { tier: 'best' } })).dictation).toEqual({ tier: 'best', language: '', ...EMPTY });
    expect((await updateSettings({ dictation: { language: 'fr' } })).dictation).toEqual({ tier: 'best', language: 'fr', ...EMPTY });
    const again = await freshSettings(JSON.parse(readFileSync(settingsFile, 'utf8')));
    expect((await again.loadSettings()).settings.dictation).toEqual({ tier: 'best', language: 'fr', ...EMPTY });
  });

  it('refuse a tier or language dictation doesn’t have, keeping the one in use, and read a hand-edited one as the default', async () => {
    const { updateSettings } = await freshSettings({ settings: { dictation: { tier: 'fast', language: 'de' } } });
    for (const patch of [{ tier: 'huge' }, { language: 'klingon' }, { tier: 3 }, { language: null }])
      expect((await updateSettings({ dictation: patch as never })).dictation).toEqual({ tier: 'fast', language: 'de', ...EMPTY });
    for (const odd of [{ tier: 'huge', language: 'xx' }, 'fast', null, { language: 7 }])
      expect((await (await freshSettings({ settings: { dictation: odd } })).loadSettings()).settings.dictation).toEqual({
        tier: 'balanced',
        language: '',
        ...EMPTY
      });
    expect((await (await freshSettings({ settings: { dictation: { language: 'ja' } } })).loadSettings()).settings.dictation).toEqual({
      tier: 'balanced',
      language: 'ja',
      ...EMPTY
    });
  });

  it('keep the vocabulary and snippets as a change sends them whole, leaving out what is malformed, across a restart', async () => {
    const { updateSettings } = await freshSettings(null);
    const vocabulary = [{ word: 'SiteOrigin', heardAs: ['sight origin'] }];
    const snippets = [{ trigger: 'my email', text: 'hello@example.com' }];
    expect((await updateSettings({ dictation: { vocabulary, snippets } })).dictation).toEqual({
      tier: 'balanced',
      language: '',
      vocabulary,
      snippets
    });
    // A list replaces the one saved; anything that is not a list changes nothing.
    const next = await updateSettings({
      dictation: { vocabulary: [{ word: 'Figma', heardAs: [] }, { word: '' }, 'Bad'] as never, snippets: 'nope' as never }
    });
    expect(next.dictation).toMatchObject({ vocabulary: [{ word: 'Figma', heardAs: [] }], snippets });
    const again = await freshSettings(JSON.parse(readFileSync(settingsFile, 'utf8')));
    expect((await again.loadSettings()).settings.dictation).toMatchObject({ vocabulary: [{ word: 'Figma', heardAs: [] }], snippets });
    const odd = await freshSettings({
      settings: { dictation: { vocabulary: [{ word: 7 }, { word: 'Webflow', heardAs: 'web flow' }], snippets: [{}] } }
    });
    expect((await odd.loadSettings()).settings.dictation).toMatchObject({ vocabulary: [{ word: 'Webflow', heardAs: [] }], snippets: [] });
  });

  it('offer Whisper’s languages, by their English names', () => {
    expect(Object.keys(DICTATION_LANGUAGES)).toHaveLength(99);
    expect(DICTATION_LANGUAGES).toMatchObject({ en: 'English', fr: 'French', zh: 'Chinese', haw: 'Hawaiian' });
  });
});

describe('a dictation in the main process', () => {
  class FakeWorker implements DictationWorker {
    sent: EngineRequest[] = [];
    private listeners: Record<string, Array<(arg: never) => void>> = {};
    postMessage(m: EngineRequest) {
      this.sent.push(m);
    }
    on(event: string, cb: (arg: never) => void) {
      (this.listeners[event] ??= []).push(cb);
      if (event === 'message') queueMicrotask(() => (cb as (m: EngineReply) => void)({ type: 'ready' }));
      return this;
    }
    kill() {
      queueMicrotask(() => {
        for (const cb of this.listeners.exit ?? []) (cb as (c: number) => void)(0);
      });
      return true;
    }
  }

  function setUp(microphone: MicrophoneAccess, answer = true) {
    const root = mkdtempSync(join(tmpdir(), 'so-dictation-models-'));
    const workers: FakeWorker[] = [];
    const asked: string[] = [];
    const changes: DictationModelChange[] = [];
    const revealed: string[] = [];
    let mic = microphone;
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    const d = createDictation({
      root,
      fetch,
      spawn: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      threads: 2,
      settings: async () => ({ tier: 'fast', language: 'en' }),
      microphone: {
        status: () => mic,
        ask: async () => {
          asked.push('microphone');
          if (answer) mic = 'granted';
          return answer;
        }
      },
      reveal: (p) => void revealed.push(p),
      send: (_c, change) => void changes.push(change),
      sendEvent: () => {}
    });
    /** The Fast model's files at their sizes, as a finished download leaves them (sparse: nothing is written). */
    const install = () => {
      mkdirSync(d.models.folder('fast'), { recursive: true });
      for (const f of DICTATION_TIER_INFO.fast.files) {
        const path = join(d.models.folder('fast'), storedName(f));
        writeFileSync(path, '');
        truncateSync(path, f.bytes);
      }
    };
    return { d, root, workers, asked, changes, revealed, install, fetch };
  }

  it('says the model is missing before it asks about the microphone', async () => {
    const { d, asked, workers } = setUp('not-determined');
    expect(await d.start()).toEqual({
      ok: false,
      reason: 'model',
      message: expect.stringMatching(/^The Fast dictation model isn’t downloaded yet/)
    });
    expect(asked).toEqual([]);
    expect(workers).toEqual([]);
  });

  it('asks the system about the microphone once it has a model, and starts the engine with the settings’ tier and language', async () => {
    const t = setUp('not-determined');
    vi.spyOn(t.d.models, 'paths').mockResolvedValue({ encoder: 'e', decoder: 'd', tokens: 't', vad: 'v' });
    expect(await t.d.start()).toEqual({ ok: true, session: 1 });
    expect(t.asked).toEqual(['microphone']);
    expect(t.workers[0]!.sent[0]).toMatchObject({ type: 'start', tier: 'fast', language: 'en', threads: 2, previews: false });
    expect(t.d.capturing()).toBe(true);
    // The chat's composer asks for previews (#4536); anything else that is not `true` asks for none.
    expect(await t.d.start({ previews: true })).toEqual({ ok: true, session: 2 });
    expect(t.workers[0]!.sent.findLast((m) => m.type === 'start')).toMatchObject({ session: 2, previews: true });
    expect(await t.d.start({ previews: 'yes' })).toEqual({ ok: true, session: 3 });
    expect(t.workers[0]!.sent.findLast((m) => m.type === 'start')).toMatchObject({ session: 3, previews: false });
    // The composer names the tier it saw ready (#4536): that one is used, whatever Settings says now.
    expect(await t.d.start({ previews: false, tier: 'best' })).toEqual({ ok: true, session: 4 });
    expect(t.workers[0]!.sent.findLast((m) => m.type === 'start')).toMatchObject({ session: 4, tier: 'best', previews: false });
    expect(await t.d.start({ tier: 'loud' })).toEqual({ ok: true, session: 5 });
    expect(t.workers[0]!.sent.findLast((m) => m.type === 'start')).toMatchObject({ session: 5, tier: 'fast' });
    await t.d.dispose();
  });

  it('never starts with the microphone refused, or restricted, saying where to allow it', async () => {
    for (const [mic, answer] of [
      ['denied', true],
      ['restricted', true],
      ['not-determined', false]
    ] as const) {
      const t = setUp(mic, answer);
      vi.spyOn(t.d.models, 'paths').mockResolvedValue({ encoder: 'e', decoder: 'd', tokens: 't', vad: 'v' });
      expect(await t.d.start(), mic).toEqual({ ok: false, reason: 'microphone', message: expect.stringMatching(/microphone/) });
      expect(t.workers, mic).toEqual([]);
      expect(t.d.capturing()).toBe(false);
      // The system is asked only when it has never been.
      expect(t.asked, mic).toEqual(mic === 'not-determined' ? ['microphone'] : []);
    }
  });

  it('answers a download at once and says its failure once, keeping it for a window that opens later, until tried again', async () => {
    const t = setUp('granted');
    expect(t.d.download('fast')).toBeUndefined();
    // Asked again while it runs: the same download, and still one failure said.
    t.d.download('fast');
    await vi.waitFor(() => expect(t.changes.some((c) => c.failed)).toBe(true));
    expect(t.fetch).toHaveBeenCalledTimes(1);
    expect(t.changes.filter((c) => c.failed)).toEqual([{ tier: 'fast', status: { state: 'none' }, failed: expect.stringMatching(/503/) }]);
    expect((await t.d.status()).failed).toEqual({ fast: expect.stringMatching(/503/) });
    // Keep the retry in flight while status reads the model files. An immediate response can beat that read.
    let finish!: (response: Response) => void;
    t.fetch.mockReturnValueOnce(new Promise<Response>((resolve) => (finish = resolve)));
    t.d.download('fast');
    await vi.waitFor(() => expect(t.fetch).toHaveBeenCalledTimes(2));
    expect((await t.d.status()).failed).toEqual({});
    finish(new Response(null, { status: 502 }));
    await vi.waitFor(() => expect(t.changes.filter((c) => c.failed)).toHaveLength(2));
    expect((await t.d.status()).failed).toEqual({ fast: expect.stringMatching(/502/) });
    await t.d.remove('fast');
    expect((await t.d.status()).failed).toEqual({});
    expect(() => t.d.download('huge')).toThrow(/not a dictation model/);
  });

  it('never starts a dictation with a tier removed, a newer start, or for an editor that has gone, while the system asks', async () => {
    const t = setUp('not-determined');
    t.install();
    let answers: Array<(ok: boolean) => void> = [];
    const workers: FakeWorker[] = [];
    const d = createDictation({
      root: t.root,
      fetch: async () => new Response(null, { status: 503 }),
      spawn: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      threads: 1,
      settings: async () => ({ tier: 'fast', language: '' }),
      microphone: { status: () => 'not-determined', ask: () => new Promise<boolean>((r) => answers.push(r)) },
      reveal: () => {},
      send: () => {},
      sendEvent: () => {}
    });
    vi.spyOn(d.models, 'paths').mockResolvedValue({ encoder: 'e', decoder: 'd', tokens: 't', vad: 'v' });
    /** A start, once the system is asking about the microphone (wrapped: awaiting it must not wait for the start). */
    const asking = async () => {
      answers = [];
      const starting = d.start();
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      return { starting };
    };
    // Removed, wholly, while the system asked.
    let { starting } = await asking();
    await d.remove('fast');
    answers[0]!(true);
    expect(await starting).toEqual({ ok: false, reason: 'model', message: expect.stringMatching(/was removed/) });
    // Still being removed.
    ({ starting } = await asking());
    const removing = d.remove('fast');
    answers[0]!(true);
    expect(await starting).toEqual({ ok: false, reason: 'model', message: expect.stringMatching(/was removed/) });
    await removing;
    // The editor that asked has gone.
    ({ starting } = await asking());
    d.release();
    answers[0]!(true);
    expect(await starting).toEqual({ ok: false, reason: 'stopped', message: expect.any(String) });
    // A newer start came: only it goes on.
    const { starting: first } = await asking();
    const firstAnswer = answers[0]!;
    const { starting: second } = await asking();
    answers[0]!(true);
    firstAnswer(true);
    expect(await first).toEqual({ ok: false, reason: 'stopped', message: expect.any(String) });
    expect(await second).toEqual({ ok: true, session: expect.any(Number) });
    expect(workers.flatMap((w) => w.sent.filter((m) => m.type === 'start'))).toHaveLength(1);
    expect(d.capturing()).toBe(true);
  });

  it('removes a tier’s files, and shows the models’ folder, made if it isn’t there yet', async () => {
    const t = setUp('granted');
    t.install();
    expect((await t.d.status()).models.fast).toEqual({ state: 'ready' });
    await t.d.remove('fast');
    expect((await t.d.status()).models.fast).toEqual({ state: 'none' });
    t.d.revealFolder();
    expect(t.revealed).toEqual([t.root]);
  });
});
