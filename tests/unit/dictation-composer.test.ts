// Dictation in the AI chat's composer (#4536): the microphone's hold-to-talk and hands-free gestures, the model it waits
// for, previews that are only shown, spoken commands, "scratch that" taking back only dictated words, and every problem
// said as a toast. The controller runs against a stand-in for the composer and the dictation session.
import { describe, expect, it } from 'vitest';
import type { DictationEvent, DictationModelChange, DictationStatus, DictationTier } from '@shared/dictation';
import { joinDictated, parseDictation } from '../../src/renderer/src/lib/dictation/commands';
import { ComposerDictation, HOLD_MS, type ComposerDictationHost, type DictatedRange } from '../../src/renderer/src/lib/dictation/composer';
import type { DictationHandlers, DictationStarted } from '../../src/renderer/src/lib/dictation/types';
import type { DictationWords } from '../../src/renderer/src/lib/dictation/vocabulary';

describe('spoken commands', () => {
  it('finds a command said on its own, whatever punctuation Whisper gives it', () => {
    expect(parseDictation('New line.')).toEqual([{ kind: 'command', command: 'newline' }]);
    expect(parseDictation('new paragraph')).toEqual([{ kind: 'command', command: 'newline' }]);
    expect(parseDictation('Scratch that!')).toEqual([{ kind: 'command', command: 'scratch' }]);
    expect(parseDictation('Send.')).toEqual([{ kind: 'command', command: 'send' }]);
    expect(parseDictation(' Send it. ')).toEqual([{ kind: 'command', command: 'send' }]);
  });

  it('keeps the words around a command in the order they were said, without the pause’s comma', () => {
    expect(parseDictation('Make the heading blue. New line. Add a button.')).toEqual([
      { kind: 'text', text: 'Make the heading blue.' },
      { kind: 'command', command: 'newline' },
      { kind: 'text', text: 'Add a button.' }
    ]);
    expect(parseDictation('New line, make it blue.')).toEqual([
      { kind: 'command', command: 'newline' },
      { kind: 'text', text: 'make it blue.' }
    ]);
    expect(parseDictation('Make it blue. Send.')).toEqual([
      { kind: 'text', text: 'Make it blue.' },
      { kind: 'command', command: 'send' }
    ]);
    expect(parseDictation('Make it blue. Next line. Scratch that.')).toEqual([
      { kind: 'text', text: 'Make it blue.' },
      { kind: 'command', command: 'newline' },
      { kind: 'command', command: 'scratch' }
    ]);
  });

  it('sends only for “send” said last and apart, never dropping words said with it', () => {
    // Words after it, or a label it ends: it is words.
    expect(parseDictation('Use the label: Send. Keep it blue.')).toEqual([{ kind: 'text', text: 'Use the label: Send. Keep it blue.' }]);
    expect(parseDictation('Use the label: Send.')).toEqual([{ kind: 'text', text: 'Use the label: Send.' }]);
    expect(parseDictation('Make it blue, send.')).toEqual([{ kind: 'text', text: 'Make it blue, send.' }]);
    expect(parseDictation('Send. Make it blue.')).toEqual([{ kind: 'text', text: 'Send. Make it blue.' }]);
    expect(parseDictation('Use the label e.g. Send.')).toEqual([{ kind: 'text', text: 'Use the label e.g. Send.' }]);
    expect(parseDictation('Make it blue; send.')).toEqual([{ kind: 'text', text: 'Make it blue; send.' }]);
    expect(parseDictation('Is it blue? Send!')).toEqual([
      { kind: 'text', text: 'Is it blue?' },
      { kind: 'command', command: 'send' }
    ]);
  });

  it('keeps the words between commands exactly as written: decimals, addresses and spacing', () => {
    expect(parseDictation('Set opacity to 0.5 and link to example.com.')).toEqual([
      { kind: 'text', text: 'Set opacity to 0.5 and link to example.com.' }
    ]);
    expect(parseDictation('Make it blue.  Then, add a button. New line.')).toEqual([
      { kind: 'text', text: 'Make it blue.  Then, add a button.' },
      { kind: 'command', command: 'newline' }
    ]);
  });

  it('leaves a command word that is part of a sentence as words', () => {
    for (const said of ['Send the form to the client.', 'Add a new line of text under the hero.', 'Scratch that idea, keep the photo.'])
      expect(parseDictation(said), said).toEqual(parseDictation(said).filter((p) => p.kind === 'text'));
    expect(parseDictation('Send the form to the client.')).toEqual([{ kind: 'text', text: 'Send the form to the client.' }]);
  });

  it('spaces dictated words from what is beside them, and capitalises where a sentence begins', () => {
    expect(joinDictated('', 'make it blue.')).toBe('Make it blue.');
    expect(joinDictated('Hello.', 'make it blue.')).toBe(' Make it blue.');
    expect(joinDictated('Make the', 'heading bigger')).toBe(' heading bigger');
    expect(joinDictated('Make the ', 'heading')).toBe('heading');
    expect(joinDictated('First\n\n', 'add a button')).toBe('Add a button');
    expect(joinDictated('Call it (', 'the hero')).toBe('the hero');
    expect(joinDictated('Call it “', 'the hero')).toBe('the hero');
    expect(joinDictated('Call it ‘', 'the hero')).toBe('the hero');
    expect(joinDictated("Call it ('", 'the hero')).toBe('the hero');
    expect(joinDictated("It's", 'blue')).toBe(' blue');
    expect(joinDictated('Make the', 'heading', 'bigger')).toBe(' heading ');
    expect(joinDictated('Make the', 'heading', '.')).toBe(' heading');
    // A snippet's line breaks at its ends are kept, with no space put before or after them (#4537).
    expect(joinDictated('Hi', '\n\nThanks,\nThe team\n\n', 'P.S.', true)).toBe('\n\nThanks,\nThe team\n\n');
    expect(joinDictated('', '   ')).toBe('');
  });
});

/** An event as the session says it, without its session's number. */
type Said = DictationEvent extends infer E ? (E extends DictationEvent ? Omit<E, 'session'> : never) : never;

/** A composer box as text and a caret, with dictation's writes as the host makes them. */
function stand(
  opts: {
    models?: Partial<Record<DictationTier, DictationStatus['models'][DictationTier]>>;
    tier?: DictationTier;
    words?: DictationWords;
  } = {}
) {
  const box = { text: '', caret: 0 };
  const log = {
    toasts: [] as Array<{ text: string; kind: string; action?: string }>,
    submitted: [] as string[],
    downloads: [] as DictationTier[],
    starts: 0,
    stops: [] as string[],
    switched: 0,
    tiers: [] as DictationTier[]
  };
  let handlers: DictationHandlers | null = null;
  let answer: ((r: DictationStarted) => void) | null = null;
  const modelListeners = new Set<(c: DictationModelChange) => void>();
  let t = 0;
  let timers: Array<{ at: number; run: () => void }> = [];
  const insert = (text: string): DictatedRange => {
    const start = box.caret;
    box.text = box.text.slice(0, start) + text + box.text.slice(start);
    box.caret = start + text.length;
    return { start, end: box.caret, text };
  };
  const statusOf = (): DictationStatus => ({
    folder: '/m',
    failed: {},
    microphone: 'granted',
    models: { fast: { state: 'none' }, balanced: { state: 'ready' }, best: { state: 'ready' }, ...opts.models }
  });
  /** The status answers once this settles: held to act while the model is still looked for. */
  let statusGate: Promise<void> = Promise.resolve();
  let answerStatus: () => void = () => {};
  const host: ComposerDictationHost = {
    start: (h, signal, tier) => {
      log.starts++;
      log.tiers.push(tier);
      handlers = h;
      return new Promise<DictationStarted>((resolve) => {
        answer = resolve;
        signal.addEventListener('abort', () => resolve({ ok: false, reason: 'stopped', message: 'Dictation was stopped.' }));
      });
    },
    status: async () => {
      await statusGate;
      return statusOf();
    },
    download: async (tier) => void log.downloads.push(tier),
    onModels: (cb) => {
      modelListeners.add(cb);
      return () => void modelListeners.delete(cb);
    },
    tier: () => opts.tier ?? 'balanced',
    words: () => opts.words ?? { vocabulary: [], snippets: [] },
    write: (words, keepCase) => insert(joinDictated(box.text.slice(0, box.caret), words, box.text.slice(box.caret), keepCase)),
    writeBreak: (text) => insert(text),
    before: () => box.text.slice(0, box.caret),
    erase: (r) => {
      if (box.text.slice(r.start, r.end) !== r.text) return false;
      box.text = box.text.slice(0, r.start) + box.text.slice(r.end);
      box.caret = r.start;
      return true;
    },
    submit: () => void log.submitted.push(box.text),
    toast: (text, kind, action) => void log.toasts.push({ text, kind, action: action?.label }),
    switchToFast: () => void log.switched++,
    now: () => t,
    setTimer: (run, ms) => {
      const timer = { at: t + ms, run };
      timers.push(timer);
      return () => void (timers = timers.filter((x) => x !== timer));
    }
  };
  const d = new ComposerDictation(host);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  let session = 0;
  return {
    d,
    box,
    log,
    settle,
    advance: (ms: number) => {
      t += ms;
      const due = timers.filter((x) => x.at <= t);
      timers = timers.filter((x) => x.at > t);
      for (const x of due) x.run();
    },
    /** The session answers that it is listening. */
    listening: async () => {
      await settle();
      session++;
      answer?.({
        ok: true,
        session: {
          id: session,
          stop: async (mode = 'finish') => void log.stops.push(mode)
        }
      });
      await settle();
      handlers?.onEvent({ session, type: 'listening' });
    },
    /** The start answers that it cannot listen. */
    refuse: async (r: Extract<DictationStarted, { ok: false }>) => {
      await settle();
      answer?.(r);
      await settle();
    },
    say: (e: Said) => handlers?.onEvent({ session, ...e } as DictationEvent),
    level: (l: number) => handlers?.onLevel?.(l),
    model: (change: DictationModelChange) => {
      for (const cb of [...modelListeners]) cb(change);
    },
    modelListeners,
    /** Hold the status until `answerStatus`. */
    holdStatus: () => {
      statusGate = new Promise<void>((resolve) => (answerStatus = resolve));
    },
    answerStatus: () => answerStatus()
  };
}

describe('the composer’s microphone', () => {
  it('shows it is starting the moment it is pressed, before anything is answered', () => {
    const s = stand();
    s.d.press();
    expect(s.d.state).toMatchObject({ phase: 'starting', mode: null });
  });

  it('listens hands-free after a quick tap, until it is pressed again', async () => {
    const s = stand();
    s.d.press();
    s.advance(HOLD_MS - 1);
    s.d.release();
    await s.listening();
    expect(s.d.state).toMatchObject({ phase: 'listening', mode: 'hands-free' });
    s.say({ type: 'text', text: 'Make the heading blue.' });
    expect(s.box.text).toBe('Make the heading blue.');
    s.d.press();
    expect(s.d.state.phase).toBe('finishing');
    s.d.release();
    expect(s.log.stops).toEqual(['finish']);
    // The last words still come, then the end.
    s.say({ type: 'text', text: 'Add a button.' });
    s.say({ type: 'ended' });
    expect(s.box.text).toBe('Make the heading blue. Add a button.');
    expect(s.d.state.phase).toBe('idle');
  });

  it('listens while held and finishes when released, hearing commands as words', async () => {
    const s = stand();
    s.d.press();
    await s.listening();
    expect(s.d.state.mode).toBe(null);
    s.advance(HOLD_MS);
    // Held long enough: it says so while still held.
    expect(s.d.state).toMatchObject({ phase: 'listening', mode: 'hold' });
    expect(s.log.tiers).toEqual(['balanced']);
    s.say({ type: 'text', text: 'New line.' });
    s.d.release();
    expect(s.d.state).toMatchObject({ phase: 'finishing', mode: 'hold' });
    expect(s.log.stops).toEqual(['finish']);
    s.say({ type: 'text', text: 'Send.' });
    s.say({ type: 'ended' });
    expect(s.box.text).toBe('New line. Send.');
    expect(s.log.submitted).toEqual([]);
  });

  it('gives up on a hold released before the microphone opened: nothing was heard', async () => {
    const s = stand();
    s.d.press();
    await s.settle();
    s.advance(HOLD_MS + 50);
    s.d.release();
    expect(s.d.state.phase).toBe('idle');
    // The start is given up on (session.ts lets go of what it had), and nothing it says afterwards is heard.
    await s.listening();
    s.say({ type: 'text', text: 'Make it blue.' });
    expect(s.d.state.phase).toBe('idle');
    expect(s.box.text).toBe('');
  });

  it('toggles hands-free from the keyboard', async () => {
    const s = stand();
    s.d.toggle();
    expect(s.d.state).toMatchObject({ phase: 'starting', mode: 'hands-free' });
    await s.listening();
    s.d.toggle();
    expect(s.d.state.phase).toBe('finishing');
  });

  it('passes the microphone’s level on while listening, and not after', async () => {
    const s = stand();
    const levels: number[] = [];
    s.d.onLevel((l) => levels.push(l));
    s.d.toggle();
    await s.listening();
    s.level(0.2);
    s.level(0.4);
    s.d.cancel();
    s.level(0.9);
    expect(levels).toEqual([0.2, 0.4]);
  });
});

describe('a dictation’s words in the composer', () => {
  it('shows each preview without writing it, and writes only the final words, once', async () => {
    const s = stand();
    s.d.toggle();
    await s.listening();
    s.say({ type: 'partial', text: 'Make the' });
    expect(s.d.state.partial).toBe('Make the');
    s.say({ type: 'partial', text: 'Make the heading' });
    expect(s.d.state.partial).toBe('Make the heading');
    expect(s.box.text).toBe('');
    s.say({ type: 'text', text: 'Make the heading bigger.' });
    expect(s.d.state.partial).toBe('');
    expect(s.box.text).toBe('Make the heading bigger.');
    // A preview the final words refused is taken away.
    s.say({ type: 'partial', text: 'Thanks' });
    s.say({ type: 'partial', text: '' });
    expect(s.d.state.partial).toBe('');
    expect(s.box.text).toBe('Make the heading bigger.');
  });

  it('starts a paragraph for “new line”', async () => {
    const s = stand();
    s.d.toggle();
    await s.listening();
    s.say({ type: 'text', text: 'Make the heading blue.' });
    s.say({ type: 'text', text: 'New line.' });
    s.say({ type: 'text', text: 'add a button.' });
    expect(s.box.text).toBe('Make the heading blue.\n\nAdd a button.');
  });

  it('takes back only the last dictated phrase for “scratch that”, then the one before it', async () => {
    const s = stand();
    s.box.text = 'Typed by hand.';
    s.box.caret = s.box.text.length;
    s.d.toggle();
    await s.listening();
    s.say({ type: 'text', text: 'Make it blue.' });
    s.say({ type: 'text', text: 'Make it red.' });
    s.say({ type: 'text', text: 'Scratch that.' });
    expect(s.box.text).toBe('Typed by hand. Make it blue.');
    s.say({ type: 'text', text: 'Scratch that. Make it green.' });
    expect(s.box.text).toBe('Typed by hand. Make it green.');
    s.say({ type: 'text', text: 'Scratch that.' });
    s.say({ type: 'text', text: 'Scratch that.' });
    // Never the words typed by hand.
    expect(s.box.text).toBe('Typed by hand.');
  });

  it('never scratches words once the author has edited the box by hand', async () => {
    const s = stand();
    s.d.toggle();
    await s.listening();
    s.say({ type: 'text', text: 'Make it blue.' });
    // The author replaces the dictated words with the same words, typed.
    s.d.edited();
    s.say({ type: 'text', text: 'Scratch that.' });
    expect(s.box.text).toBe('Make it blue.');
  });

  it('keeps track of dictated words that later dictation moved, and drops one it landed inside', async () => {
    const s = stand();
    s.d.toggle();
    await s.listening();
    s.say({ type: 'text', text: 'Make it blue.' });
    // The caret moved back to the start (a selection change alone is no edit).
    s.box.caret = 0;
    s.say({ type: 'text', text: 'First,' });
    expect(s.box.text).toBe('First, Make it blue.');
    s.say({ type: 'text', text: 'Scratch that.' });
    expect(s.box.text).toBe('Make it blue.');
    s.say({ type: 'text', text: 'Scratch that.' });
    expect(s.box.text).toBe('');
  });

  it('writes each stretch with the author’s vocabulary and snippets, held or hands-free, a snippet’s “Send.” as words', async () => {
    const words: DictationWords = {
      vocabulary: [
        { word: 'SiteOrigin', heardAs: ['sight origin'] },
        { word: 'iPhone', heardAs: [] }
      ],
      snippets: [
        { trigger: 'sign off', text: 'Send.' },
        { trigger: 'my email', text: 'hello@example.com' }
      ]
    };
    const held = stand({ words });
    held.d.press();
    await held.listening();
    held.advance(HOLD_MS);
    held.say({ type: 'partial', text: 'Open sight origin' });
    expect(held.box.text).toBe('');
    held.say({ type: 'text', text: 'Open sight origin on the iphone.' });
    expect(held.box.text).toBe('Open SiteOrigin on the iPhone.');

    const free = stand({ words });
    free.d.toggle();
    await free.listening();
    // At the start, a word as the author spells it keeps its capitals.
    free.say({ type: 'text', text: 'iphone first.' });
    free.say({ type: 'text', text: 'Sign off.' });
    expect(free.box.text).toBe('iPhone first. Send.');
    expect(free.log.submitted).toEqual([]);
    // A snippet is one dictated phrase: "scratch that" takes all of it back.
    free.say({ type: 'text', text: 'Scratch that. Insert my email.' });
    expect(free.box.text).toBe('iPhone first. hello@example.com');
    // A command said is still a command.
    free.say({ type: 'text', text: 'Send.' });
    expect(free.log.submitted).toEqual(['iPhone first. hello@example.com']);
  });

  it('sends with “send” said on its own: listening stops and the message goes once, with every word before it', async () => {
    const s = stand();
    s.d.toggle();
    await s.listening();
    s.say({ type: 'text', text: 'Make the heading blue.' });
    s.say({ type: 'partial', text: 'and' });
    s.say({ type: 'text', text: 'Add a button. Send.' });
    expect(s.log.submitted).toEqual(['Make the heading blue. Add a button.']);
    expect(s.log.stops).toEqual(['discard']);
    expect(s.d.state).toMatchObject({ phase: 'idle', partial: '' });
    // Nothing more from that session is written or sent.
    s.say({ type: 'text', text: 'Send.' });
    expect(s.log.submitted).toHaveLength(1);
  });

  it('writes “send” as a word after words that lead into it, sending nothing', async () => {
    const s = stand();
    s.d.toggle();
    await s.listening();
    s.say({ type: 'text', text: 'Use the label:' });
    s.say({ type: 'text', text: 'Send.' });
    s.say({ type: 'text', text: 'Keep it blue.' });
    expect(s.log.submitted).toEqual([]);
    expect(s.box.text).toBe('Use the label: Send. Keep it blue.');
    expect(s.d.state.phase).toBe('listening');
  });

  it('sends after words that only look as though they lead into it', async () => {
    const s = stand();
    s.d.toggle();
    await s.listening();
    s.say({ type: 'text', text: 'Use the label:' });
    // Typed after it by hand: the colon is no longer what "send" follows.
    s.box.text += ' Continue.';
    s.box.caret = s.box.text.length;
    s.d.edited();
    s.say({ type: 'text', text: 'Send.' });
    expect(s.log.submitted).toHaveLength(1);
    const quoted = stand();
    quoted.d.toggle();
    await quoted.listening();
    quoted.say({ type: 'text', text: 'Call it "the hero".' });
    quoted.say({ type: 'text', text: 'Send.' });
    expect(quoted.log.submitted).toHaveLength(1);
  });

  it('sends after a command said between, and writes only the “send” when it is words', async () => {
    const s = stand();
    s.d.toggle();
    await s.listening();
    s.say({ type: 'text', text: 'Use the label:' });
    s.say({ type: 'text', text: 'New line. Send.' });
    expect(s.log.submitted).toEqual(['Use the label:\n\n']);
    const scratched = stand();
    scratched.d.toggle();
    await scratched.listening();
    scratched.say({ type: 'text', text: 'Use the label:' });
    scratched.say({ type: 'text', text: 'Blue.' });
    scratched.say({ type: 'text', text: 'Scratch that. Send.' });
    expect(scratched.log.submitted).toEqual(['Use the label:']);
    // After a quote opened inside a bracket, "send" is still a word.
    const bracket = stand();
    bracket.d.toggle();
    await bracket.listening();
    bracket.box.text = 'Use this label ("';
    bracket.box.caret = bracket.box.text.length;
    bracket.say({ type: 'text', text: 'Send.' });
    expect(bracket.log.submitted).toEqual([]);
    expect(bracket.box.text).toBe('Use this label ("Send.');
    // A space after the colon that is not a line break (pasted, say) still leads into it.
    const spaced = stand();
    spaced.d.toggle();
    await spaced.listening();
    spaced.box.text = 'Use the label:\u00a0';
    spaced.box.caret = spaced.box.text.length;
    spaced.say({ type: 'text', text: 'Send.' });
    expect(spaced.log.submitted).toEqual([]);
  });

  it('writes nothing once cancelled, a final still on its way included', async () => {
    const s = stand();
    s.d.toggle();
    await s.listening();
    s.d.cancel();
    s.say({ type: 'text', text: 'Make it blue.' });
    expect(s.box.text).toBe('');
    expect(s.log.stops).toEqual(['discard']);
  });
});

describe('a dictation’s model and problems', () => {
  it('downloads a model that is not here, shows its progress, and listens hands-free once it is ready', async () => {
    const s = stand({ models: { balanced: { state: 'none' } } });
    s.d.press();
    await s.settle();
    expect(s.log.downloads).toEqual(['balanced']);
    expect(s.d.state).toMatchObject({ phase: 'downloading', mode: 'hands-free', download: { tier: 'balanced', progress: 0 } });
    // However long the press was, it is not hold-to-talk.
    s.advance(HOLD_MS * 3);
    s.d.release();
    expect(s.d.state.phase).toBe('downloading');
    s.model({ tier: 'balanced', status: { state: 'downloading', received: 40, total: 100 } });
    expect(s.d.state.download).toEqual({ tier: 'balanced', progress: 0.4 });
    // Another tier's progress is not this one's.
    s.model({ tier: 'best', status: { state: 'downloading', received: 90, total: 100 } });
    expect(s.d.state.download?.progress).toBe(0.4);
    expect(s.log.starts).toBe(0);
    s.model({ tier: 'balanced', status: { state: 'ready' } });
    expect(s.log.starts).toBe(1);
    expect(s.modelListeners.size).toBe(0);
    await s.listening();
    expect(s.d.state).toMatchObject({ phase: 'listening', mode: 'hands-free', download: null });
  });

  it('carries on with a paused download, and follows one already running without starting another', async () => {
    const paused = stand({ models: { balanced: { state: 'paused', received: 50, total: 100 } } });
    paused.d.toggle();
    await paused.settle();
    expect(paused.log.downloads).toEqual(['balanced']);
    expect(paused.d.state.download?.progress).toBe(0.5);
    const running = stand({ models: { balanced: { state: 'downloading', received: 10, total: 100 } } });
    running.d.toggle();
    await running.settle();
    expect(running.log.downloads).toEqual([]);
  });

  it('stops waiting for a download when pressed again, and never starts once it is ready', async () => {
    const s = stand({ models: { balanced: { state: 'none' } } });
    s.d.toggle();
    await s.settle();
    s.d.press();
    s.d.release();
    expect(s.d.state.phase).toBe('idle');
    s.model({ tier: 'balanced', status: { state: 'ready' } });
    expect(s.log.starts).toBe(0);
  });

  it('stops waiting when the download fails or is cancelled, leaving the app-wide toast to say why', async () => {
    const s = stand({ models: { balanced: { state: 'none' } } });
    s.d.toggle();
    await s.settle();
    s.model({ tier: 'balanced', status: { state: 'paused', received: 5, total: 100 }, failed: 'The connection was lost.' });
    expect(s.d.state.phase).toBe('idle');
    expect(s.log.toasts).toEqual([]);
  });

  it('says why it could not start, and why it ended, as toasts, and nothing for a start given up on', async () => {
    const given = stand();
    given.d.toggle();
    await given.settle();
    given.d.cancel();
    expect(given.log.toasts).toEqual([]);
    const denied = stand();
    denied.d.toggle();
    await denied.refuse({ ok: false, reason: 'microphone', message: 'SiteOrigin Builder isn’t allowed to use the microphone.' });
    expect(denied.log.toasts).toEqual([{ text: 'SiteOrigin Builder isn’t allowed to use the microphone.', kind: 'error' }]);
    expect(denied.d.state.phase).toBe('idle');
    const ended = stand();
    ended.d.toggle();
    await ended.listening();
    ended.say({ type: 'ended', error: 'The microphone was disconnected. Connect it again, then try again.' });
    expect(ended.log.toasts).toEqual([{ text: 'The microphone was disconnected. Connect it again, then try again.', kind: 'error' }]);
    expect(ended.d.state.phase).toBe('idle');
  });

  it('downloads a missing model even when the press was released while it was looked for', async () => {
    const s = stand({ models: { balanced: { state: 'none' } } });
    s.d.press();
    s.advance(HOLD_MS + 100);
    s.d.release();
    await s.settle();
    expect(s.log.downloads).toEqual(['balanced']);
    expect(s.d.state).toMatchObject({ phase: 'downloading', mode: 'hands-free' });
    // A ready model is not listened with after a hold already released: nothing was said into it.
    const ready = stand();
    ready.d.press();
    ready.advance(HOLD_MS + 100);
    ready.d.release();
    await ready.settle();
    expect(ready.d.state.phase).toBe('idle');
    expect(ready.log.starts).toBe(0);
  });

  it('never starts a download again that stopped while the model was being looked for', async () => {
    const s = stand({ models: { balanced: { state: 'downloading', received: 10, total: 100 } } });
    s.d.toggle();
    // Cancelled from Settings before the status came back.
    s.model({ tier: 'balanced', status: { state: 'paused', received: 12, total: 100 } });
    await s.settle();
    expect(s.log.downloads).toEqual([]);
    expect(s.d.state.phase).toBe('idle');
  });

  it('never listens later once pressed again while the model was looked for', async () => {
    for (const models of [{ balanced: { state: 'none' as const } }, {}]) {
      const s = stand({ models });
      s.holdStatus();
      s.d.press();
      s.d.release();
      // A second tap, then the keyboard, before the status answers.
      s.d.press();
      s.d.release();
      expect(s.d.state.phase).toBe('idle');
      s.answerStatus();
      await s.settle();
      s.model({ tier: 'balanced', status: { state: 'ready' } });
      await s.settle();
      expect(s.log.starts).toBe(0);
      expect(s.log.downloads).toEqual([]);
      expect(s.modelListeners.size).toBe(0);
    }
  });

  it('listens with the tier it saw ready, once a hold released while it was looked for has downloaded it', async () => {
    const s = stand({ tier: 'best', models: { best: { state: 'none' } } });
    s.holdStatus();
    s.d.press();
    s.advance(HOLD_MS + 50);
    s.d.release();
    s.answerStatus();
    await s.settle();
    expect(s.log.downloads).toEqual(['best']);
    s.model({ tier: 'best', status: { state: 'ready' } });
    await s.listening();
    expect(s.log.tiers).toEqual(['best']);
    expect(s.d.state).toMatchObject({ phase: 'listening', mode: 'hands-free' });
  });

  it('stops waiting when the model is removed while it was looked for', async () => {
    const s = stand({ models: { balanced: { state: 'downloading', received: 1, total: 100 } } });
    s.holdStatus();
    s.d.toggle();
    s.model({ tier: 'balanced', status: { state: 'none' } });
    s.answerStatus();
    await s.settle();
    expect(s.d.state.phase).toBe('idle');
    expect(s.log.downloads).toEqual([]);
  });

  it('offers the Fast model once when decoding is slow, as a toast', async () => {
    const s = stand();
    s.d.toggle();
    await s.listening();
    s.say({ type: 'slow', tier: 'balanced', realTimeFactor: 2.25 });
    s.say({ type: 'slow', tier: 'balanced', realTimeFactor: 2.5 });
    expect(s.log.toasts).toHaveLength(1);
    expect(s.log.toasts[0]).toMatchObject({ kind: 'info', action: 'Switch to Fast' });
    expect(s.log.toasts[0]!.text).toContain('The Balanced dictation model took 2.3× as long');
  });
});
